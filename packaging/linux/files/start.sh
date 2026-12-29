#!/bin/sh
# Starts @TITLE@. Everything it saves is in the person's own folder, readable only for them.
dir=/opt/@NAME@
: "${TORIKBOT_HOME:=${XDG_DATA_HOME:-$HOME/.local/share}/@DATA@}"
export TORIKBOT_HOME
umask 077
case "$1" in
  --server) exec "$dir/runtime/node" "$dir/window/resources/app/server.js" ;;
  --quit) exec "$dir/runtime/node" "$dir/window/resources/app/stop.js" ;;
  --version) echo "@TITLE@ @VERSION@"; exit 0 ;;
  --help | -h)
    cat <<EOF
@NAME@            open @TITLE@ in its window
@NAME@ --server   run without a window; the dashboard is at http://localhost:3000
@NAME@ --quit     stop it; the bots leave the server first
@NAME@ --version  show the version

Your bots and settings: $TORIKBOT_HOME
More: /usr/share/doc/@NAME@/README
EOF
    exit 0 ;;
esac
if [ -z "$DISPLAY$WAYLAND_DISPLAY" ]; then
  echo "There is no desktop here to open a window on. Run it without one: @NAME@ --server" >&2
  exit 1
fi
if [ "$(id -u)" = 0 ]; then
  echo "Start @TITLE@ as a normal user, without sudo." >&2
  exit 1
fi
exec "$dir/window/@NAME@" "$@"
