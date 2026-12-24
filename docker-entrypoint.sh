#!/bin/sh
# Start as root only long enough to make the data volume writable, then drop to
# an unprivileged user. Volumes created by earlier versions are owned by root.
set -e
DATA_DIR="$(dirname "${DB_PATH:-/data/travel.db}")"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R travel:travel "$DATA_DIR" 2>/dev/null || echo "warning: could not change ownership of $DATA_DIR" >&2
  exec setpriv --reuid=travel --regid=travel --init-groups "$@"
fi
exec "$@"
