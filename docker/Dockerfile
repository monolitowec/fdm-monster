FROM node:24-bookworm-slim AS build
WORKDIR /build

COPY .yarn/releases ./.yarn/releases
COPY vite.config.ts tsconfig.json package.json yarn.lock .yarnrc.yml ./

# Hack: allows immutable lock check without limited yarn workspaces command
COPY packages ./packages
RUN yarn install --immutable

COPY src/ ./src/

RUN yarn run build

FROM node:24-bookworm-slim AS production
WORKDIR /app

RUN apt update && apt install -y ca-certificates curl &&  \
    apt clean && rm -rf /var/lib/apt/lists/*

RUN yarn global add pm2
COPY .yarn/releases ./.yarn/releases

COPY vite.config.ts tsconfig.json package.json yarn.lock .yarnrc.yml ./
RUN yarn workspaces focus --production

COPY .env.template \
    README.md \
    LICENSE \
    CODE_OF_CONDUCT.md \
    CONTRIBUTING.md \
    SECURITY.md \
    .dockerignore ./
COPY --from=build /build/dist/ ./dist/

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# Declares the HTTP listen port for Hub/Portainer/Unraid UI and `docker inspect`.
# Publishing still requires `-p 4000:4000` or compose `ports:`.
ENV SERVER_PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=5 \
  CMD curl -f "http://127.0.0.1:${SERVER_PORT}/api/v2/auth/login-required" || exit 1

ENTRYPOINT ["bash", "/usr/local/bin/entrypoint.sh"]
