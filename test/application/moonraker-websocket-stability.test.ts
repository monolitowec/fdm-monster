import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { MoonrakerWebsocketAdapter } from "@/services/moonraker/moonraker-websocket.adapter";
import { WebsocketRpcExtendedAdapter } from "@/shared/websocket-rpc-extended.adapter";
import { SOCKET_STATE } from "@/shared/dtos/socket-state.type";
import { API_STATE } from "@/shared/dtos/api-state.type";
import type { JsonRpcEventDto } from "@/services/moonraker/dto/websocket/json-rpc-event.dto";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import EventEmitter2 from "eventemitter2";

function createLoggerFactory(): ILoggerFactory {
  const logger = {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  return (() => logger) as unknown as ILoggerFactory;
}

function createMoonrakerAdapter(overrides?: {
  moonrakerClient?: Partial<{
    getApiVersion: ReturnType<typeof vi.fn>;
    getPrinterObjectsQuery: ReturnType<typeof vi.fn>;
    postSubscribePrinterObjects: ReturnType<typeof vi.fn>;
  }>;
}) {
  const moonrakerClient = {
    getApiVersion: vi.fn().mockResolvedValue({ data: { result: {} } }),
    getPrinterObjectsQuery: vi.fn().mockResolvedValue({
      data: { result: { eventtime: 1, status: { webhooks: { state: "ready" } } } },
    }),
    postSubscribePrinterObjects: vi.fn().mockResolvedValue({
      data: { result: { eventtime: 1, status: { webhooks: { state: "ready" }, print_stats: { state: "standby" } } } },
    }),
    ...overrides?.moonrakerClient,
  };

  const configService = {
    get: vi.fn().mockReturnValue("false"),
  };

  const adapter = new MoonrakerWebsocketAdapter(
    createLoggerFactory(),
    moonrakerClient as any,
    new EventEmitter2(),
    configService as any,
    "test-version",
  );

  adapter.registerCredentials({
    printerId: 42,
    loginDto: {
      printerURL: "http://moonraker.local",
      apiKey: "",
      username: "",
      password: "",
      printerType: 1,
    },
  });

  return { adapter, moonrakerClient };
}

describe("MoonrakerWebsocketAdapter connection stability", () => {
  it("needsReopen returns true for closed/error sockets when API is responding", () => {
    const { adapter } = createMoonrakerAdapter();

    adapter.apiState = API_STATE.responding;
    adapter.socketState = SOCKET_STATE.closed;
    expect(adapter.needsReopen()).toBe(true);

    adapter.socketState = SOCKET_STATE.error;
    expect(adapter.needsReopen()).toBe(true);

    adapter.socketState = SOCKET_STATE.authenticated;
    expect(adapter.needsReopen()).toBe(false);

    adapter.socketState = SOCKET_STATE.closed;
    adapter.apiState = API_STATE.noResponse;
    expect(adapter.needsReopen()).toBe(false);
  });

  it("needsSetup only for unopened sockets", () => {
    const { adapter } = createMoonrakerAdapter();
    expect(adapter.needsSetup()).toBe(true);

    adapter.socketState = SOCKET_STATE.closed;
    expect(adapter.needsSetup()).toBe(false);
  });

  it("setupSocketSession does not reset socket state while websocket is open", async () => {
    const { adapter } = createMoonrakerAdapter();

    adapter.socketState = SOCKET_STATE.authenticated;
    adapter.apiState = API_STATE.responding;
    Object.defineProperty(adapter, "isOpened", { get: () => true });

    await adapter.setupSocketSession();

    expect(adapter.socketState).toBe(SOCKET_STATE.authenticated);
    expect(adapter.apiState).toBe(API_STATE.responding);

    adapter.close();
  });

  it("reload on klippy ready re-subscribes without resetting socket state", async () => {
    const { adapter, moonrakerClient } = createMoonrakerAdapter();

    adapter.socketState = SOCKET_STATE.authenticated;
    adapter.apiState = API_STATE.responding;
    (adapter as any).connectionId = 99;
    Object.defineProperty(adapter, "isOpened", { get: () => true });

    await (adapter as any).onEventMessage({
      jsonrpc: "2.0",
      method: "notify_klippy_ready",
    } as JsonRpcEventDto);

    expect(adapter.socketState).toBe(SOCKET_STATE.authenticated);
    expect(moonrakerClient.postSubscribePrinterObjects).toHaveBeenCalledWith(expect.anything(), 99, expect.any(Object));
  });

  it("ignores notify_status_update when printer objects are not loaded yet", async () => {
    const { adapter } = createMoonrakerAdapter();
    adapter.printerObjects = { eventtime: null, status: null };

    await expect(
      (adapter as any).onEventMessage({
        jsonrpc: "2.0",
        method: "notify_status_update",
        params: [{ extruder: { temperature: 200 } }, 1.23],
      }),
    ).resolves.toBeUndefined();
  });
});

describe("WebsocketRpcExtendedAdapter request handling", () => {
  class TestRpcAdapter extends WebsocketRpcExtendedAdapter {
    constructor() {
      super(createLoggerFactory());
    }

    protected async onEventMessage(): Promise<void> {}
    protected async afterOpened(): Promise<void> {}
    protected async afterClosed(): Promise<void> {}
    protected async onError(): Promise<void> {}

    exposeSendRequest<R>(request: any, options?: { timeout: number }) {
      return this.sendRequest<R>(request, options);
    }

    getRequestMapSize() {
      return (this as any).requestMap.size;
    }
  }

  let adapter: TestRpcAdapter;

  beforeEach(() => {
    adapter = new TestRpcAdapter();
    (adapter as any).socket = {
      send: vi.fn(),
    };
  });

  afterEach(() => {
    adapter.close();
    vi.useRealTimers();
  });

  it("assigns monotonically increasing request ids", async () => {
    const p1 = adapter.exposeSendRequest({ jsonrpc: "2.0", method: "a", id: 1 });
    const p2 = adapter.exposeSendRequest({ jsonrpc: "2.0", method: "b", id: 1 });

    const send = (adapter as any).socket.send as ReturnType<typeof vi.fn>;
    const first = JSON.parse(send.mock.calls[0][0]);
    const second = JSON.parse(send.mock.calls[1][0]);

    expect(first.id).toBe(1);
    expect(second.id).toBe(2);
    expect(first.id).not.toBe(second.id);

    // Clean pending requests
    await (adapter as any).onMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
    await (adapter as any).onMessage(JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }));
    await Promise.all([p1, p2]);
  });

  it("honors configured RPC timeout instead of forcing 3s", async () => {
    vi.useFakeTimers();
    const pending = adapter.exposeSendRequest({ jsonrpc: "2.0", method: "slow", id: 1 }, { timeout: 8000 });
    const expectation = expect(pending).rejects.toThrow(/timed out/);

    await vi.advanceTimersByTimeAsync(3000);
    expect(adapter.getRequestMapSize()).toBe(1);

    await vi.advanceTimersByTimeAsync(5000);
    await expectation;
    expect(adapter.getRequestMapSize()).toBe(0);
  });
});
