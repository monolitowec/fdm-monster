#!/bin/sh
set -eu

SERVER_PORT="${SERVER_PORT:-4000}"
export SERVER_PORT

echo "FDM Monster starting on 0.0.0.0:${SERVER_PORT}"

# Ensure runtime folders exist (volume mounts may be empty on first boot).
mkdir -p media/logs database

export MEDIA_PATH="${MEDIA_PATH:-/app/media}"
export DATABASE_PATH="${DATABASE_PATH:-/app/database}"
mkdir -p "$MEDIA_PATH/logs" "$DATABASE_PATH"

# mDNS support ... starting the avahi-daemon
echo "Starting mDNS support via avahi-daemon..."
avahi-daemon --no-chroot --daemonize -f /etc/avahi/avahi-daemon.conf

exec pm2 start dist/index.js \
  --name FDM \
  --no-daemon \
  -o "${MEDIA_PATH}/logs/pm2.log" \
  -e "${MEDIA_PATH}/logs/pm2.error.log" \
  --time \
  --restart-delay=1000 \
  --exp-backoff-restart-delay=1500
