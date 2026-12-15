#!/bin/bash
# Double-click this file in Finder to start bayou.
# It installs what bayou needs on the first run, offers to connect Claude Desktop,
# starts bayou and opens the canvas. Close this window to stop bayou.

cd "$(dirname "$0")" || exit 1
ROOT="$(pwd)"
URL="http://127.0.0.1:4100"

say() { printf '\n%s\n' "$*"; }
fail() {
  say "$*"
  say "Press Return to close this window."
  read -r _
  exit 1
}

# 1. Find a Node.js that is new enough (22.18 or later). Older ones are ignored.
NODE=""
for candidate in "$(command -v node 2>/dev/null)" /usr/local/bin/node /opt/homebrew/bin/node; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  if "$candidate" -e 'var v=process.versions.node.split(".").map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=18)?0:1)' 2>/dev/null; then
    NODE="$candidate"
    break
  fi
done
[ -n "$NODE" ] || fail "bayou needs Node.js 22.18 or newer, and this Mac does not have it yet.

Download the installer from https://nodejs.org/dist/latest-v22.x/
(the file whose name ends in .pkg), open it, click through it,
then double-click start-bayou.command again."
export PATH="$(dirname "$NODE"):$PATH"
NPM="$(dirname "$NODE")/npm"

# 2. If bayou is already running, just open the canvas.
if curl -s -o /dev/null --max-time 2 "$URL/api/projects"; then
  say "bayou is already running. Opening the canvas."
  open "$URL"
  exit 0
fi

# 3. Install and build, only when something changed.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  say "Installing what bayou needs. This takes a minute the first time."
  "$NPM" install --no-fund --no-audit || fail "Installing failed. The messages above say why."
fi
if [ ! -f canvas/dist/index.html ] || [ -n "$(find canvas/src canvas/index.html -newer canvas/dist/index.html 2>/dev/null | head -1)" ]; then
  say "Building the canvas."
  "$NPM" run build --silent || fail "Building the canvas failed. The messages above say why."
fi

# 4. Offer to connect Claude Desktop, if it is installed and not connected yet.
CONFIG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"
if [ -d "$HOME/Library/Application Support/Claude" ]; then
  STATE="$("$NODE" core/src/desktop-config.ts check "$CONFIG" "$NODE" "$ROOT")"
  if [ "$STATE" != "connected" ]; then
    say "Claude Desktop is installed. Connect bayou to it? [y/n]"
    read -r answer
    if [ "$answer" = "y" ] || [ "$answer" = "Y" ]; then
      "$NODE" core/src/desktop-config.ts write "$CONFIG" "$NODE" "$ROOT" &&
        say "Done. Quit Claude Desktop completely (Cmd+Q) and open it again to see bayou."
    fi
  fi
fi

# 5. Start bayou and open the canvas once it answers.
say "Starting bayou. Keep this window open; closing it stops bayou."
(
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sleep 1
    curl -s -o /dev/null --max-time 1 "$URL/api/projects" && open "$URL" && exit 0
  done
) &
exec "$NODE" core/src/cli.ts serve
