### DOT-62 — Start the local Rex server at login

**Decision.** `nix-darwin/flake.nix` defines a launchd user agent, `rex-server`. At each login it runs `nix-darwin/scripts/rex-server-start.sh`, which runs `rex server start`.

**What prompted it.** On 2026-12-28 the Mac restarted, and the Rex app opened with no Mac sessions. The local server did not run. The app tried to connect for about 11 seconds, and then it stopped. The first `rex` command in a shell started the server, and the server restored all its sessions. The log of the app does not show why the app did not start the server.

**Why not `rex server install`.** In Rex 1.0.1 that command supports a local install on Linux and Windows only.

**Why the agent does not run the server itself.** `rex server start` gives the server to launchd as a job with a name that Rex chooses. The app and the `rex` command manage that same job. A second job from this repository, with `rex server run` and its own options, would compete with it.

**Why `KeepAlive` has `SuccessfulExit = false`.** launchd runs the script again only after a failed start. After a good start, the script does not run again before the next login or the next activation that loads the agent. So a server that the owner stops stays stopped.

**What this does not cover.** If the server stops while the owner is logged in, the agent does not start it. If the app stops its connection attempts before the server is up, quit the app and open it again.

**To go back.** Remove the agent, the script and its test. Run `darwin-rebuild switch`. The Rex server continues to run.
