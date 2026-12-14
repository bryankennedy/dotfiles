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
