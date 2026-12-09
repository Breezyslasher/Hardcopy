#!/bin/sh
# Make the mounted data volume writable, then run the server as an unprivileged
# user. This keeps bind mounts working whoever owns the host folder, which is the
# usual cause of "unable to open database file" on first start.
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
DATA_DIR="${HARDCOPY_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  # Default path: started as root. Fix ownership of the data dir, then drop to
  # PUID:PGID (override in compose if the host folder is owned by another user).
  mkdir -p "$DATA_DIR"
  if ! chown -R "$PUID:$PGID" "$DATA_DIR" 2>/dev/null; then
    echo "hardcopy: warning: could not change ownership of $DATA_DIR; relying on existing permissions" >&2
  fi
  exec gosu "$PUID:$PGID" "$@"
fi

# Started as a fixed user (compose `user:` override): run directly. The data
# folder must already be writable by that user.
exec "$@"
