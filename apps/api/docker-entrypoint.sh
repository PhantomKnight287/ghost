#!/bin/sh
set -e
# Started as root only to take over a volume mounted root-owned (Railway's RAILWAY_RUN_UID=0); the API itself always runs as node.
if [ "$(id -u)" = 0 ]; then
  chown node:node /tmp
  find /tmp -mindepth 1 ! -user node -exec chown -h node:node {} +
  # setpriv keeps the environment, and git warns on stderr about an unreadable /root, which turns a merge conflict into a failure.
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
