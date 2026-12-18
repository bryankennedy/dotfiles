### INFRA-471 — Phone push when an agent needs the owner or ends a turn

**Decision.** One script, `bin/bin/agent-notify`, sends each push through the public ntfy.sh server. Claude Code and Codex call it from their hooks. The owner made the three choices below on 2026-12-16.

| Question | Choice | Reason |
|---|---|---|
| Which ntfy server | ntfy.sh, with a long random topic as the only secret | It works from the Mac and from each VM with no new service. A self-hosted ntfy still needs ntfy.sh as its upstream relay to wake an iPhone. `NTFY_URL` and `NTFY_TOKEN` stay as settings, so a move to a reserved topic or to self-hosting is one change in the config file. |
| How the topic gets to a machine | `agent-notify --setup`, one time on each machine | It reads the topic with `op read` when `op` is signed in, or it prompts for it. Activation runs as root with no 1Password session, so an `op read` there fails on most switches. |
| How Codex calls the script | Codex hooks in `~/.codex/hooks.json` | Codex has one `notify` command, and on the Mac it already runs the Codex Computer Use client. The hooks leave it alone and give the `PermissionRequest` event too. |

**The hooks.** `agent-notify --install-hooks` merges these entries. It removes its own old entries first (a command that ends in `/agent-notify" --hook claude` or `--hook codex`), so a second run changes nothing, and it keeps every other hook.

| File | Event | Push |
|---|---|---|
| `~/.claude/settings.json` | `Notification`, matcher `permission_prompt\|elicitation_dialog\|elicitation_url_dialog\|agent_needs_input` | needs you, priority 4 |
| `~/.claude/settings.json` | `Stop` | finished, priority 3 |
| `~/.codex/hooks.json` | `PermissionRequest` | needs you, priority 4 |
| `~/.codex/hooks.json` | `Stop` | finished, priority 3 |

The Mac's activation runs `--install-hooks` after stow, and `remote/install.sh` runs it after its settings merge. When `~/.codex` does not exist, the script writes no Codex hooks. Run the installer again after you install Codex.

**What is left out, and why.**

- `SubagentStop`. The owner wants a push from the main agent only. Claude Code's `Stop` does not fire for a subagent.
- Claude Code's `idle_prompt`. It fires about 60 seconds after the turn ends, so it repeats the "finished" push.
- Claude Code's `PermissionRequest`. It fires at once, also when the owner sits at the terminal. The `permission_prompt` notification waits about six seconds and stops when the owner types.

**How a hook stays fast.** The hook reads its JSON from stdin, starts a detached child to post, and exits 0. The child has a five-second timeout. Each send path exits 0, also on an error, and writes nothing to stdout. Codex reads plain text from a `Stop` hook as an error. A hook names `/run/current-system/sw/bin/bun` on the Mac and `~/.bun/bin/bun` on a VM. A Bun upgrade does not change those paths, so Codex does not ask to trust the hook again.

**What leaves the machine.** Each push sends the short host name, the folder name of the working directory, the first four characters of the session id, and up to 240 characters of the agent's message to ntfy.sh. For a Codex approval, the push holds the tool's description or the tool name, never the raw command, because a command can hold a token. A host name that should not go to ntfy.sh can be replaced with `AGENT_NOTIFY_HOST`.

The owner accepted this exposure on 2026-12-17, after the review of PR #182 flagged it. ntfy.sh gets the text over HTTPS, but it can read it, because ntfy has no end-to-end encryption. ntfy.sh also keeps each message in its cache for a short time, and anyone with the topic can read the cache. The owner chose the agent text over a fixed text, because the text tells the owner on the phone what the agent asks or did. To narrow the exposure later, set `NTFY_TOKEN` with a reserved ntfy.sh topic, or point `NTFY_URL` at a self-hosted server.

**Hooks in the user settings.** The review criteria in `AGENTS.md` flag hooks that activation or `remote/install.sh` merges into `~/.claude/settings.json`. This change adds such hooks on purpose, as INFRA-471 asks. The hooks run one script from this repo, and the script only posts to the configured ntfy server.

**To go back.** Remove the `--install-hooks` lines from `nix-darwin/flake.nix` and `remote/install.sh`. Then delete the entries that run `agent-notify` from `~/.claude/settings.json` and `~/.codex/hooks.json` on each machine.
