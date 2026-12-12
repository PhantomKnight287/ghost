#!/bin/sh
set -e
# Started as root only to take over a volume mounted root-owned (Railway's RAILWAY_RUN_UID=0); the API itself always runs as node.
if [ "$(id -u)" = 0 ]; then
  chown node:node /tmp
  find /tmp -mindepth 1 ! -user node -exec chown -h node:node {} +
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
