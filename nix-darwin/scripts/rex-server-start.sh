#!/usr/bin/env bash
# Launched at login by launchd.user.agents.rex-server (nix-darwin/flake.nix).
#
# Starts the local Rex server, which restores its saved sessions. The Rex app
# can fail to start the server after a restart of the Mac, and then it stops
# its connection attempts after some seconds (docs/decisions/DOT-62.md).
#
# `rex server start` starts the server as a launchd job of its own and then
# exits, so the server does not need this script to stay alive. When a server
# runs already, the command changes nothing.
#
# The path is the copy of the CLI that the Rex app installs and updates. The
# app starts the server from the same path.
set -euo pipefail

BIN="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"

# Rex.app is a manual install. On a Mac without it, a retry cannot help, so
# exit 0 and launchd does not run the script again before the next login.
if [[ ! -x "$BIN" ]]; then
  echo "rex-server-start: no Rex server at $BIN; open Rex.app one time to install it" >&2
  exit 0
fi

exec "$BIN" server start
