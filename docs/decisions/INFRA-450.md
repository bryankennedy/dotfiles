### INFRA-450 — One Rex action creates the default sessions of each machine

**Decision.** `rex/.config/rex/init.lua` defines a server action, `bootstrap`. It creates each default session that the Rex server does not have. `bin/bin/rex-up` runs the action on the Mac and on each registered host. `remote/install.sh` links the same `init.lua` on a VM.

**What prompted it.** The owner moves from Ghostty and herdr to Rex. Each machine must have a known set of sessions, and one command must put back a session that is missing.

**Why the session list is not in this repository.** The list is different on each machine, and it names project directories. This repository is public. So the action reads `~/.config/rex/sessions.json`, and the private infrastructure repository writes that file on each VM. A machine with no file gets one session, `scratch`. That is the correct list for the Mac, so the Mac needs no file.

**Why the host list is not in this repository.** `rex-up` reads `~/.config/rex/fleet.json` and registers each host that Rex does not have. The file holds an address for each host, so the infrastructure repository writes it from its inventory. A test fails if `rex-up` or `init.lua` holds an address.

**Why a server action, and not a script on the client.** `rex do <name>` runs a server action with no Rex app in the path. A client action needs Remote Control in the app, and that switch has no tracked setting. A unit on a VM can also run the action when the VM starts, with no client.

**How a second run creates nothing.** The action finds a session by its label. `rex-up` first asks the action for the missing labels with `dry_run=true`, and compares the answer with `rex ls`. It runs the action for real only where a label is missing. It never removes a session or a host.

**What the action does not do.**
- It passes no environment and no secret to a terminal. Rex saves the command line of a program that it can resume as plain text, so the only command that the action types is `claude`.
- It adds no resume rule. The rule that ships with Rex covers Claude Code.
- It does not run `rex skill setup`. That command adds a hook to the agent settings, and the owner decides that for each machine.

**Session restore.** Rex saves its sessions and restores them when the server starts. No other tool is needed for that. The action only fills in what the server did not restore.

**The Rex app has its own host list.** Rex 1.0.0 has two host lists. The `rex` command keeps one, and `rex-up` fills it. The app keeps the other, in Settings > Remote Hosts, and it shows the sessions of those hosts only. The app copies a host that it adds into the list of the command. It does not read that list. So the hosts that `rex-up` registered did not show in the app. This was found on 2026-12-14, after the first rollout.

`bin/bin/rex-app-hosts` copies in the other direction. It adds each host of `rex hosts list` that the app does not have.

- **Where the app keeps the list.** The preferences domain `com.superlogical.rex`, key `RexSync.servers`: a JSON object as data, with a format version and a list of records. Rex does not document it. The record form was read from a host that the owner added by hand. The script refuses to write when the format version is not 1.
- **Why the app must not run.** The app writes the key again each time it connects to a host, so a write beside a running app is lost. The script asks the owner to quit the app, waits, writes, and opens the app again. The Rex server keeps each session while the app is closed.
- **One host, not two.** A new record gets the id that the host has in `rex hosts`. The app then sees the host of the command as its own. A host is in the app already when a record has its id or one of its addresses, so a host that the owner added by hand, with any name, stays as it is.
- **Only add.** The script never changes or removes a record. Before a write, it saves the old list to `~/.config/rex/app-hosts.backup.json`.
- **A host must answer.** A record holds two ids that the host reports. A host that does not answer is left for a later run.

For the same reason, `rex-up` now takes a host of `fleet.json` as registered when Rex has its label or its endpoint, and it checks a machine one time when two hosts have one endpoint.
