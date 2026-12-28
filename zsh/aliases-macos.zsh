# macOS-only aliases — fat-client tools, GUI apps, platform-specific utils
# Only sourced on macOS (Darwin)

[[ $(uname) != "Darwin" ]] && return

# -------------------------------------------------------------------
# Antigravity
# -------------------------------------------------------------------
alias a='antigravity'

# -------------------------------------------------------------------
# Codex
# -------------------------------------------------------------------

# The ChatGPT app holds the Codex CLI, but does not put it on PATH. A codex
# that is on PATH, such as the Homebrew cask, wins over this alias.
_codex_app=/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
if [[ -x "$_codex_app" ]] && (( ! $+commands[codex] )); then
  alias codex="$_codex_app"
fi
unset _codex_app

# -------------------------------------------------------------------
# Nix-Darwin
# -------------------------------------------------------------------

# Rebuild nix-darwin from this dotfiles repo.
# Prepend the nix-darwin bin dir so this works from non-login shells too
# (login-only profile.zsh isn't guaranteed to have put it on PATH).
# The cd runs in a subshell so it doesn't move the calling shell.
compy() {
  (
    cd ~/src/dotfiles/nix-darwin &&
      sudo env PATH="/run/current-system/sw/bin:$PATH" darwin-rebuild switch --flake .#simple
  )
}

# -------------------------------------------------------------------
# Homebrew
# -------------------------------------------------------------------

# After a command that can download a cask, remove the quarantine flag from
# the casks that launchd runs. A tool with the flag gets a Gatekeeper check
# on its first launch, and launchd cannot click through the dialog. The
# script decides which files are safe (bin/bin/unquarantine-casks). The
# wrapper returns the exit status of brew. `command brew` skips this.
brew() {
  command brew "$@"
  local rc=$?
  case $1 in
    upgrade|install|reinstall)
      [[ -x "$HOME/bin/unquarantine-casks" ]] && "$HOME/bin/unquarantine-casks"
      ;;
  esac
  return $rc
}

# -------------------------------------------------------------------
# ssh with the FIDO touch dialog (INFRA-381)
# -------------------------------------------------------------------

# A login to a host that takes only a FIDO key gets the same sound and dialog
# as a git push to the forge. fido-ssh decides per host, and runs ssh with no
# change when the dialog is not safe to add. `command ssh` skips this.
# fido-ssh runs the nix OpenSSH by its full path, so both must exist.
if [[ -x "$HOME/bin/fido-ssh" && -x /run/current-system/sw/bin/ssh ]]; then
  ssh() { FIDO_SSH_MODE=shell "$HOME/bin/fido-ssh" "$@"; }
fi

# -------------------------------------------------------------------
# herdr — agent multiplexer (trial). Persistent remote agent workspaces.
# -------------------------------------------------------------------

# Jump into the persistent herdr session on the exe.dev progress hosts. These
# use the clean `*-herdr` ssh aliases (no RemoteCommand) so herdr can run its
# own server on the remote. First run auto-installs herdr there; the workspace
# and any running agents persist across detaches/SSH drops, so reconnecting
# drops you back exactly where you left off. Replaces the tmux `prefix + P`
# progress panes.
alias progress-space='herdr --remote progress-herdr'
alias progress2-space='herdr --remote progress2-herdr'

# Open a Ghostty window with a plain zsh and no herdr. The Ghostty config sets
# `command` to herdr, so each new window starts in it. `-n` starts a separate
# instance, and `--command` replaces the config value for that instance only.
alias ghostty-plain='open -na Ghostty --args --command=/bin/zsh'

# One-time setup for the progress host. herdr installs itself on the remote
# only when you first attach with `herdr --remote` (version-matched to the
# local client), and its CLI/integration commands need herdr on PATH + a
# running server — neither is true over a plain non-interactive ssh. So this
# helper checks whether herdr exists remotely and guides the correct order:
# attach first, then run the three one-time commands inside the session.
# Idempotent — safe to re-run.
progress-space-init() {
  local host="${1:-progress-herdr}"
  if ssh "$host" 'command -v herdr >/dev/null 2>&1 || [ -x "$HOME/.local/bin/herdr" ]'; then
    cat <<'EOF'
herdr is installed on the remote. Run `progress-space` to attach, then once
inside the session run these three commands one time to wire up the tracked
workspace (they need the running server, so run them INSIDE herdr):

  herdr integration install claude
  herdr workspace create --cwd ~/progress --label progress --focus
  herdr agent start claude --cwd ~/progress -- claude

The workspace + Claude then persist on the remote across detaches/SSH drops.
EOF
  else
    cat <<'EOF'
herdr isn't on the remote yet — attaching installs it (version-matched).
Run `progress-space` first; it will auto-install herdr and start its server.
Then run these three commands once, INSIDE the session:

  herdr integration install claude
  herdr workspace create --cwd ~/progress --label progress --focus
  herdr agent start claude --cwd ~/progress -- claude

(Re-running `progress-space-init` after attaching will confirm the install.)
EOF
  fi
}

# -------------------------------------------------------------------
# macOS CLI tools
# -------------------------------------------------------------------

# Replicate the tree function on macOS if not installed
if ! command -v tree &> /dev/null; then
  alias tree="find . -print | sed -e 's;[^/]*/;|____;g;s;____|; |;g'"
fi

# Quicker smaller top
alias topp='top -ocpu -R -F -s 2 -n30'

# gdu is installed as gdu-go to avoid coreutils conflict
alias gdu='gdu-go'

# Display images in the terminal
alias imgcat='chafa'

# Copy current directory to clipboard
alias cpwd='pwd|xargs echo -n|pbcopy'

# Dump man pages to Preview
pman() {
  man -t "${1}" | open -f -a /Applications/Preview.app/
}

# Vim - prefer standard vim or mvim if available
if command -v mvim &> /dev/null; then
  alias vi='mvim'
fi

# -------------------------------------------------------------------
# Eza Colors (Crispy Theme)
# -------------------------------------------------------------------
export EZA_COLORS="da=37:ur=32:uw=31:ux=34:gr=32:gw=31:gx=34:tr=32:tw=31:tx=34:sn=33:sb=33:uu=37:gu=37"

# -------------------------------------------------------------------
# Claude Code
# -------------------------------------------------------------------

# Start a Claude Code session in a new worktree, in auto mode (DOT-45b).
# A -w worktree reads the main checkout's local settings, so it gets the main
# checkout's mode. The flag makes the mode auto whatever those settings say.
cw() {
  if [[ -z $1 ]]; then
    echo "usage: cw <name> [claude args]" >&2
    return 1
  fi
  claude -w "$1" --permission-mode auto "${@:2}"
}
