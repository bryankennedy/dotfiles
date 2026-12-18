## Table of Contents

- [Dotfiles](#dotfiles)
  - [Setup and usage - Local (macOS)](#setup-and-usage---local-macos)
  - [Remote VM Setup (exe.dev, cloud VMs, etc.)](#remote-vm-setup-exedev-cloud-vms-etc)
  - [Structure](#structure)
- [Considered and rejected tools](#considered-and-rejected-tools)

# Dotfiles

Personal system config files for my local (macOS) development environment and remote virtual machines.

* This repo uses nix-darwin (`nix-darwin/flake.nix`) to manage [Homebrew](https://brew.sh/) and other OS-level system config.
* The nix config links config from this repo into `$HOME` using [GNU Stow](https://www.gnu.org/software/stow/).

## Setup and usage - Local (macOS)

### Everyday usage (already installed)

Once the dotfiles are installed on this machine, the day-to-day loop is just two steps:

1. **Edit the config.** Make your changes — most often in `nix-darwin/flake.nix` (add a Homebrew package, tweak a macOS default, etc.), or in any of the stowed dotfile packages.
2. **Apply it.** Run `compy` from anywhere:

   ```sh
   compy
   ```

   `compy` is a shell function (defined in `zsh/aliases-macos.zsh`) that runs:

   ```sh
   cd ~/src/dotfiles/nix-darwin && sudo env PATH="$PATH" darwin-rebuild switch --flake .#simple
   ```

   The `cd` happens in a subshell, so you stay in whatever directory you invoked `compy` from.

   This rebuilds the system, applies Homebrew/macOS changes, and re-stows your dotfiles into `$HOME`.

> **Note:** Flakes only see Git-tracked files, so `git add` any new or changed `flake.nix`/`flake.lock` before running `compy`, or the rebuild won't see your edits.

### First-time setup (new machine)

Bootstrapping a fresh macOS machine (clone, nix-darwin rebuild, Xcode, verification) lives in **[docs/SETUP.md](docs/SETUP.md)**.

## Remote VM Setup (exe.dev, cloud VMs, etc.)

I use a curated selection of these configs on my remote headless Linux VMs. It bundles vim, tmux, git, and core aliases — no macOS dependencies. See **[docs/REMOTE.md](docs/REMOTE.md)** for the one-line install plus what gets installed, updating, per-VM customization, and alias architecture.

## Phone notifications from agents

`bin/bin/agent-notify` sends a push to the owner's phone through [ntfy.sh](https://ntfy.sh) when Claude Code or Codex needs the owner or ends a turn. It works on the Mac and on each VM, in any terminal. Each push shows the host, the folder name of the repo or worktree, and a short session id. The design is in [docs/decisions/INFRA-471.md](docs/decisions/INFRA-471.md).

| Agent | Event | Push |
|---|---|---|
| Claude Code | `Notification`: a permission prompt, a question or an MCP dialog that waits for you | "Claude needs you", high priority |
| Claude Code | `Stop` | "Claude finished", normal priority |
| Codex | `PermissionRequest` | "Codex needs you", high priority |
| Codex | `Stop` | "Codex finished", normal priority |

Subagents send no push. The Mac's activation and `remote/install.sh` put the hooks in `~/.claude/settings.json` and `~/.codex/hooks.json` with `agent-notify --install-hooks`.

**Set up a machine.** The topic is a secret, and it is not in git. Do these steps one time on each machine:

1. Run `agent-notify --setup op://<vault>/<item>/<field>`. Without `op`, run `agent-notify --setup` and type the topic. The command writes `~/.config/agent-notify/env` (mode 600) and sends a test push.
2. In Codex, run `/hooks` and trust the two agent-notify hooks. Codex skips a hook that is not trusted.
3. Run `agent-notify "test" "hello"` to send a push by hand. Add `-v` to see the HTTP status.

**Mute.** Start a session with `AGENT_NOTIFY_MUTE=1` to mute that session. Run `agent-notify --mute` to mute the whole machine, and `agent-notify --unmute` to undo it. `agent-notify --status` shows the server, the mute state and whether a topic is set. It never shows the topic.

**Rotate the topic.**

1. Run `agent-notify --new-topic` and save the output in the 1Password item.
2. In the ntfy app on the phone, subscribe to the new topic.
3. On each machine, run `agent-notify --setup` again. Each machine sends a test push.
4. In the ntfy app, unsubscribe from the old topic.

## Structure

Repository layout — the full list of stow packages and what each one configures, app setup scripts, shared sources, and manual-stow instructions — lives in **[docs/STRUCTURE.md](docs/STRUCTURE.md)**. Note that this repo is a first pass, not a complete mirror of `$HOME`: some manually-installed apps keep their own configs that aren't tracked here.

---

# Considered and rejected tools
* Zellij - Too heavy for my simple tmux usage. Don't need floating panes.
* Oh my zsh - Too heavy. Used to use, but the terminal started slowing down after a few years.
