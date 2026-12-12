#!/bin/sh
set -e
# The image starts as root only to hand /tmp, often a volume mounted root-owned, to node; the API itself always runs as node. Started as another user, it runs as that user.
if [ "$(id -u)" = 0 ]; then
  chown node:node /tmp
  find /tmp -mindepth 1 ! -user node -exec chown -h node:node {} +
  # setpriv keeps the environment, and git warns on stderr about an unreadable /root, which turns a merge conflict into a failure.
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
