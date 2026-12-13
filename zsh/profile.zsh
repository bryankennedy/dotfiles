# Login-shell environment: PATH and exported variables, nothing interactive.
# Sourced by .zprofile for every login shell, and by .zshrc only when no
# ancestor shell has already run it (see DOTFILES_PROFILE_LOADED at the end),
# so a nested shell inherits its environment instead of rebuilding it.
#
# Every block below prepends to PATH. -U makes the array unique (first
# occurrence wins), so re-running this file — a login shell inside a login
# shell, `source ~/.zshrc`, tmux — never duplicates an entry. Before this, a
# fresh shell carried six entries two or three times each.
typeset -U path PATH

# Homebrew Setup
# `brew` is a symlink into /nix/store (nix-homebrew), so it dangles until the
# encrypted /nix volume mounts — which happens seconds after login, sometimes
# after Ghostty/herdr have already spawned their shells. The bin dirs are real
# either way, so fall back to them rather than losing Homebrew from PATH.
if [[ -x /opt/homebrew/bin/brew ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
elif [[ -d /opt/homebrew/bin ]]; then
    export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:$PATH"
fi

# Path Configuration. Each line prepends, so the LAST one wins; the order
# below ends up as: ~/.local/bin, ~/.bun/bin, nix, ~/go/bin, ~/bin, Homebrew.
# In a Rex terminal, the folder of the Rex CLI comes before all of them.
export PATH="$HOME/bin:$PATH"
export PATH="$HOME/go/bin:$PATH"

# Nix-darwin system packages. Like the Homebrew symlinks above, these dirs live
# under /nix and dangle until the encrypted /nix volume mounts a few seconds
# after login — often after Ghostty/herdr/tmux have already spawned their shells.
# Add them UNCONDITIONALLY (no `-d` guard): a missing dir in PATH is harmless and
# skipped at lookup, and keeping the entry means bun/node/etc. resolve the instant
# /nix mounts instead of staying broken until the shell is restarted. The old
# guard evaluated false during that boot race and silently dropped nix off PATH
# for the life of the shell. On a non-nix machine these are just dead entries.
export PATH="/run/current-system/sw/bin:$PATH"
export PATH="$HOME/.nix-profile/bin:$PATH"

# Bun global installs — claude, wrangler, vite (pinned in nix-darwin/flake.nix
# postActivation). Ahead of the nix dirs so the bun-installed claude wins over
# anything nixpkgs might ship under the same name. Completions load in .zshrc.
export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"

# ~/.local/bin goes on last so it is first: herdr's direct preview-channel
# install lives here (nix-darwin/flake.nix postActivation) and must win over
# Homebrew and nix for the same name.
export PATH="$HOME/.local/bin:$PATH"

# Rex CLI. When Rex opens a terminal, it puts the folder of its `rex` binary
# first on PATH and exports REX_BIN_DIR. nix-darwin then sets PATH again from
# a fixed list as the shell starts, so the folder is lost. This block puts it
# back, ahead of every entry above. Rex's agent skill and its SessionStart
# hooks call `rex` by name, and the hooks hide a "command not found" error.
# Outside Rex the variable is empty, and PATH does not change.
if [[ -n "$REX_BIN_DIR" ]]; then
    export PATH="$REX_BIN_DIR:$PATH"
fi

# Default editor (used by git, crontab, etc.)
export EDITOR="vim"
export VISUAL="vim"
export GIT_EDITOR="vim"

# Disable agentsview's PostHog usage-stats ping for any manual/ad-hoc
# invocation. The `agentsview serve` service (nix-darwin/flake.nix,
# launchd.user.agents.agentsview-serve) sets this independently since
# launchd doesn't source shell profiles.
export AGENTSVIEW_TELEMETRY_ENABLED=0

# Turn off Claude Code's telemetry and error reports. nix-darwin/flake.nix
# postActivation also writes these to the env key of ~/.claude/settings.json,
# which reaches a session that no shell started. CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
# is not set, because it also stops Claude Code's own updater.
export DISABLE_TELEMETRY=1
export DISABLE_ERROR_REPORTING=1

# Ansible's ssh on the Mac is bin/fido-ssh (INFRA-320): the same nix OpenSSH,
# with a dialog while a FIDO key waits for a touch. Ansible hides ssh's own
# "Confirm user presence" line, so without it a run that waits for a touch
# looks hung. Only where the wrapper is linked, so a machine without it keeps
# Ansible's default.
if [[ -x "$HOME/bin/fido-ssh" ]]; then
    export ANSIBLE_SSH_EXECUTABLE="$HOME/bin/fido-ssh"
fi

# FNM (Fast Node Manager)
# Basic environment setup for tools (no interactive hooks)
if command -v fnm > /dev/null; then
  eval "$(fnm env)"
fi

# Marks the environment as built so .zshrc can skip this file in shells that
# inherit it. Exported on purpose: the whole point is that children see it.
export DOTFILES_PROFILE_LOADED=1
