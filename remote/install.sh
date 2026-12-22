#!/usr/bin/env bash
# remote/install.sh — Bootstrap dotfiles on a remote Linux VM
#
# Usage:
#   git clone https://github.com/bryankennedy/dotfiles ~/.dotfiles && ~/.dotfiles/remote/install.sh
#
# Or one-liner:
#   bash <(curl -sL https://raw.githubusercontent.com/bryankennedy/dotfiles/main/remote/install.sh)
#
# What it does:
#   1. Clones the repo (if not already present)
#   2. Symlinks vim, neovim, tmux, and bash configs into ~
#   3. Ensures the tmux-256color terminfo entry exists (ncurses-term)
#   4. Installs a lightweight .bashrc that sources core aliases
#   5. Generates ~/.gitconfig.dotfiles from the shared git/.gitconfig, stripping
#      personal identity and adding [include] for local overrides, and makes
#      ~/.gitconfig include it. Everything else in ~/.gitconfig is left alone
#
# Safe to re-run — backs up existing files before overwriting.

set -euo pipefail

DOTFILES_DIR="${DOTFILES_DIR:-$HOME/.dotfiles}"
BACKUP_DIR="$HOME/.dotfiles-backup/$(date +%Y%m%d-%H%M%S)"
REPO_URL="https://github.com/bryankennedy/dotfiles.git"

# --- Colors ---------------------------------------------------------------
red()   { printf '\033[0;31m%s\033[0m\n' "$*"; }
green() { printf '\033[0;32m%s\033[0m\n' "$*"; }
dim()   { printf '\033[0;37m%s\033[0m\n' "$*"; }

# --- Linux only -------------------------------------------------------------
# The Mac gets its dotfiles from stow in nix-darwin/flake.nix. A run of this
# script there links $HOME into a second clone and writes a real ~/.gitconfig,
# so the next stow aborts for every package (DOT-58). Stop before any change.
if [ "$(uname -s)" = Darwin ]; then
  red "remote/install.sh is for Linux VMs. It changed nothing on this Mac." >&2
  red "On the Mac, run compy: nix-darwin stows the dotfiles." >&2
  exit 1
fi

# --- Clone if needed ------------------------------------------------------
if [ ! -d "$DOTFILES_DIR" ]; then
  green "Cloning dotfiles into $DOTFILES_DIR..."
  git clone "$REPO_URL" "$DOTFILES_DIR"
else
  dim "Dotfiles already present at $DOTFILES_DIR"
fi

# --- Helpers --------------------------------------------------------------
backup_and_link() {
  local src="$1" dst="$2"
  # Already correct? Do nothing. Without this the installer moved every symlink
  # aside and recreated it on every run, minting a fresh ~/.dotfiles-backup/
  # directory each time — one host had eight of them, growing without bound — and
  # churning files that had not changed since the day they were linked.
  if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ]; then
    dim "  $(basename "$dst") already linked"
    return
  fi
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    mkdir -p "$BACKUP_DIR"
    mv "$dst" "$BACKUP_DIR/$(basename "$dst")"
    dim "  backed up $(basename "$dst") -> $BACKUP_DIR/"
  fi
  ln -sf "$src" "$dst"
  green "  linked $(basename "$dst")"
}

backup_and_write() {
  local dst="$1"
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    mkdir -p "$BACKUP_DIR"
    mv "$dst" "$BACKUP_DIR/$(basename "$dst")"
    dim "  backed up $(basename "$dst") -> $BACKUP_DIR/"
  fi
  # Content comes from stdin
  cat > "$dst"
  green "  generated $(basename "$dst")"
}

# --- Vim ------------------------------------------------------------------
green "\nVim"
backup_and_link "$DOTFILES_DIR/vim/.vimrc" "$HOME/.vimrc"
mkdir -p "$HOME/.vim/colors"
ln -sf "$DOTFILES_DIR/vim/.vim/colors/Tomorrow-Night.vim" "$HOME/.vim/colors/Tomorrow-Night.vim"
dim "  linked color scheme"

# --- Neovim ---------------------------------------------------------------
# `vi` and `vim` on these VMs are both Neovim (Ubuntu's alternatives point
# there), and Neovim never reads ~/.vimrc — so without this the editor that
# actually opens runs with no config at all. Shares nvim/.config/nvim/init.lua
# with the Mac, which stow links to the same path.
green "\nNeovim"
mkdir -p "$HOME/.config/nvim"
backup_and_link "$DOTFILES_DIR/nvim/.config/nvim/init.lua" "$HOME/.config/nvim/init.lua"

# --- Tmux -----------------------------------------------------------------
green "\nTmux"
backup_and_link "$DOTFILES_DIR/tmux/.tmux.conf" "$HOME/.tmux.conf"

# --- Rex ------------------------------------------------------------------
# The Rex server of this VM reads ~/.config/rex/init.lua (INFRA-450). The
# file holds the key bindings and the `bootstrap` action, which creates the
# default sessions that are missing. The private infrastructure repository
# installs the server and writes sessions.json beside this link. On a VM with
# no Rex server the link does nothing.
green "\nRex"
mkdir -p "$HOME/.config/rex"
backup_and_link "$DOTFILES_DIR/rex/.config/rex/init.lua" "$HOME/.config/rex/init.lua"

# --- Terminfo -------------------------------------------------------------
# tmux sets default-terminal to tmux-256color, which propagates as TERM into
# this VM over SSH. If the entry is missing, programs error with "unknown
# terminal". It ships in ncurses-term; install via whatever package manager
# is available (best-effort — non-fatal if we can't).
green "\nTerminfo"
if infocmp tmux-256color >/dev/null 2>&1; then
  dim "  tmux-256color already present"
else
  green "  installing tmux-256color (ncurses-term)..."
  if   command -v apt-get &>/dev/null; then sudo apt-get update -qq && sudo apt-get install -y ncurses-term
  elif command -v dnf     &>/dev/null; then sudo dnf install -y ncurses-term
  elif command -v yum     &>/dev/null; then sudo yum install -y ncurses-term
  elif command -v apk     &>/dev/null; then sudo apk add ncurses-terminfo
  elif command -v zypper  &>/dev/null; then sudo zypper install -y ncurses-term
  else red "  no known package manager found — install ncurses-term manually"; fi
  if infocmp tmux-256color >/dev/null 2>&1; then
    green "  tmux-256color installed"
  else
    red "  tmux-256color still missing — apps may report 'unknown terminal'"
  fi
fi

# --- Git ------------------------------------------------------------------
# Generate ~/.gitconfig.dotfiles from the shared git/.gitconfig, stripping the
# [user] block (contains personal identity) and appending [include] for local
# overrides. ~/.gitconfig itself only has to [include] that file.
#
# The script used to own ~/.gitconfig outright and compare it, [user] stripped,
# against the managed text. Everything else that writes there goes through
# `git config --global` (configuration management sets the identity and a
# credential helper that way), so the file grew sections the comparison did not
# know about, it never matched again, and every run regenerated the file without
# them (docs/decisions/DOT-28.md). Two files, one owner each: this script
# overwrites ~/.gitconfig.dotfiles freely and never rewrites a ~/.gitconfig that
# already includes it, whatever else that file holds.
green "\nGit"
STRIP_USER='/^\[user\]/,/^\[/{ /^\[user\]/d; /^\[/!d; }'
GITCONFIG_MANAGED="$HOME/.gitconfig.dotfiles"
# Literal on purpose: git expands the leading ~/ itself when it reads the path.
# shellcheck disable=SC2088
GITCONFIG_INCLUDE='~/.gitconfig.dotfiles'
gitconfig_managed=$(
  sed "$STRIP_USER" "$DOTFILES_DIR/git/.gitconfig"
  printf '\n[include]\n\tpath = ~/.gitconfig.local\n'
)
if [ -f "$GITCONFIG_MANAGED" ] && [ "$(cat "$GITCONFIG_MANAGED")" = "$gitconfig_managed" ]; then
  dim "  .gitconfig.dotfiles already current"
else
  # No backup: nothing but this script writes here, and the source is in the repo.
  printf '%s\n' "$gitconfig_managed" > "$GITCONFIG_MANAGED.tmp"
  mv -f "$GITCONFIG_MANAGED.tmp" "$GITCONFIG_MANAGED"
  green "  generated .gitconfig.dotfiles"
fi

if [ -f "$HOME/.gitconfig" ] &&
   git config --file "$HOME/.gitconfig" --get-all include.path 2>/dev/null | grep -Fxq "$GITCONFIG_INCLUDE"; then
  dim "  .gitconfig already includes .gitconfig.dotfiles"
else
  # First run, or a ~/.gitconfig from when this script generated the whole file.
  # Put the include first, so everything already in the file still overrides
  # the managed defaults, and carry the rest across minus the lines the managed
  # file now supplies. Line by line rather than section by section: a key
  # somebody added to [core] by hand is theirs, and survives. Built before
  # backup_and_write runs, because that moves the file this reads.
  gitconfig_kept=""
  if [ -f "$HOME/.gitconfig" ]; then
    gitconfig_kept=$(awk '
      function trim(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
      function flush(   i) {
        if (header == "") return
        if (!dropped) { printf "%s", raw; return }
        if (nkept == 0) return
        print header
        for (i = 1; i <= nkept; i++) print kept[i]
      }
      NR == FNR {
        if ($0 ~ /^[ \t]*\[/) section = trim($0)
        else if (trim($0) != "") managed[section SUBSEP trim($0)] = 1
        next
      }
      /^[ \t]*\[/ {
        flush()
        header = $0; section = trim($0); raw = $0 "\n"; nkept = 0; dropped = 0
        next
      }
      header == "" { if (trim($0) != "") print; next }
      {
        raw = raw $0 "\n"
        if ((section SUBSEP trim($0)) in managed) dropped = 1
        else if (trim($0) != "") kept[++nkept] = $0
      }
      END { flush() }
    ' "$GITCONFIG_MANAGED" "$HOME/.gitconfig")
  fi
  {
    printf '[include]\n\tpath = %s\n' "$GITCONFIG_INCLUDE"
    if [ -n "$gitconfig_kept" ]; then printf '%s\n' "$gitconfig_kept"; fi
  } | backup_and_write "$HOME/.gitconfig"
fi
backup_and_link "$DOTFILES_DIR/git/.gitignore_global" "$HOME/.gitignore_global"

# --- Bash -----------------------------------------------------------------
green "\nBash"
backup_and_link "$DOTFILES_DIR/remote/bashrc" "$HOME/.bashrc"

# Source it in .bash_profile too (login shells)
if [ ! -f "$HOME/.bash_profile" ] || ! grep -q '.bashrc' "$HOME/.bash_profile" 2>/dev/null; then
  echo '[ -f ~/.bashrc ] && source ~/.bashrc' >> "$HOME/.bash_profile"
  dim "  added .bashrc source to .bash_profile"
fi

# --- clip -----------------------------------------------------------------
# The copy step at the end of each block that the owner runs and pastes back
# (_agent/rules/global.md, section 9, DOT-48). remote/bashrc puts ~/bin on
# PATH. Stow links the same file on the Mac.
green "\nclip"
mkdir -p "$HOME/bin"
backup_and_link "$DOTFILES_DIR/bin/bin/clip" "$HOME/bin/clip"

# --- agent-notify ---------------------------------------------------------
# Phone push when Claude Code or Codex needs the owner or ends a turn
# (INFRA-471). The hooks go in with the Claude Code settings below. The topic
# is not in the repo: run `agent-notify --setup` one time on the VM.
green "\nagent-notify"
backup_and_link "$DOTFILES_DIR/bin/bin/agent-notify" "$HOME/bin/agent-notify"

# --- Claude Code ----------------------------------------------------------
# Symlink global rules and commands into ~/.claude/ so Claude Code picks
# them up. Uses the same _agent/ source files as the macOS stow setup.
green "\nClaude Code"
mkdir -p "$HOME/.claude/commands"

# Global rules (CLAUDE.md)
# Only link if there isn't already a non-dotfiles CLAUDE.md (e.g. from Shelley)
if [ -L "$HOME/.claude/CLAUDE.md" ] || [ ! -e "$HOME/.claude/CLAUDE.md" ]; then
  ln -sf "$DOTFILES_DIR/_agent/rules/global.md" "$HOME/.claude/CLAUDE.md"
  green "  linked CLAUDE.md"
else
  dim "  skipped CLAUDE.md (existing non-symlink file)"
fi

# Commands (symlink each skill)
for skill in "$DOTFILES_DIR"/_agent/skills/*.md; do
  name=$(basename "$skill")
  ln -sf "$skill" "$HOME/.claude/commands/$name"
  green "  linked command: $name"
done

# Status line: the same script that stow links on the Mac. The settings merge
# below points statusLine at this path.
ln -sf "$DOTFILES_DIR/claude/.claude/statusline.mjs" "$HOME/.claude/statusline.mjs"
green "  linked statusline.mjs"

# --- Zoxide ---------------------------------------------------------------
green "\nZoxide"
if command -v zoxide &> /dev/null; then
  dim "  zoxide already installed"
else
  green "  installing zoxide..."
  # Pinned to a reviewed installer commit, not the moving `main` branch. zoxide's
  # installer has no version flag — it always fetches the latest release from the
  # GitHub API — so this cannot pin the binary version; what it pins is the *code
  # we pipe into a shell*, which is the part that could turn hostile between runs.
  # Bump the sha after reading the diff at github.com/ajeetdsouza/zoxide/commits/main/install.sh.
  curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/ce469159012efac2c4e005c6023e7f730ba65047/install.sh | sh 2>&1
  green "  installed zoxide"
fi

# --- Bun ------------------------------------------------------------------
green "\nBun"
# The bun CI installs (INFRA-154): the same release zip, checked against a
# literal digest the way .forgejo/ci/install-tools.sh checks it, rather than
# the bun.sh installer, which checks nothing. BUN_VERSION and the x64 digest
# must equal BUN_VERSION and BUN_SHA256 in install-tools.sh; infrastructure's
# runtime-pins check compares them. `herdr --remote` does not gate bun, so
# unlike herdr this version is the one the VM keeps. To bump: change all four
# lines, after hashing each zip yourself and comparing with the release's
# SHASUMS256.txt.
BUN_VERSION=1.4.4
BUN_SHA256_X64=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
BUN_SHA256_X64_BASELINE=e0446eb55995772eb9894bebae9a6be368d985a8b9271ee124486f9946eedd76
BUN_SHA256_AARCH64=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e
# This script owns ~/.bun/bin/bun and replaces it when it is not BUN_VERSION,
# so a pin bump reaches a running VM on its next play, not only a fresh one
# (INFRA-260). A binary that fails, prints nothing, or takes more than 10
# seconds to print its version reads as "unrunnable" and is replaced too. A
# bun off the pin that this script cannot replace fails the play. A bun
# elsewhere on PATH, with none in ~/.bun/bin, belongs to something else and
# is left alone.
bun_have=""
bun_probe=("$HOME/.bun/bin/bun" --version)
if command -v timeout &> /dev/null; then
  bun_probe=(timeout 10 "${bun_probe[@]}")
fi
if [ -x "$HOME/.bun/bin/bun" ]; then
  bun_have="$("${bun_probe[@]}" 2>/dev/null </dev/null)" || bun_have=""
  bun_have="${bun_have:-unrunnable}"
fi
if [ "$bun_have" = "$BUN_VERSION" ]; then
  export PATH="$HOME/.bun/bin:$PATH"
  dim "  bun $BUN_VERSION already installed"
elif [ -z "$bun_have" ] && command -v bun &> /dev/null; then
  dim "  bun already installed at $(command -v bun), outside ~/.bun/bin"
elif ! command -v unzip &> /dev/null; then
  # The bun installer needs unzip to unpack the binary
  red "  skipped bun: 'unzip' not found (install it, then re-run)"
  if [ -n "$bun_have" ]; then
    exit 1
  fi
else
  if [ -n "$bun_have" ]; then
    green "  replacing bun $bun_have with $BUN_VERSION..."
  else
    green "  installing bun..."
  fi
  # The build the bun.sh installer would pick: baseline x64 on a CPU without
  # AVX2. Nothing on musl (Alpine): this pins no musl build, so it says so.
  bun_build=""
  bun_sha256=""
  if [ -f /etc/alpine-release ]; then
    :
  elif [ "$(uname -m)" = x86_64 ]; then
    if grep -qw avx2 /proc/cpuinfo 2>/dev/null; then
      bun_build=x64
      bun_sha256=$BUN_SHA256_X64
    else
      bun_build=x64-baseline
      bun_sha256=$BUN_SHA256_X64_BASELINE
    fi
  elif [ "$(uname -m)" = aarch64 ] || [ "$(uname -m)" = arm64 ]; then
    bun_build=aarch64
    bun_sha256=$BUN_SHA256_AARCH64
  fi
  if [ -z "$bun_build" ]; then
    red "  skipped bun: no pinned build for $(uname -m) on this libc"
    if [ -n "$bun_have" ]; then
      exit 1
    fi
  else
    # Under ~/.bun, not /tmp: --version runs the binary before it is
    # installed, and a noexec /tmp would fail that check on a good binary.
    mkdir -p "$HOME/.bun"
    bun_tmp="$(mktemp -d "$HOME/.bun/.install.XXXXXX")"
    # --version before install: a binary this CPU cannot run never lands where
    # the "already installed" check above would keep it. The rename is the
    # install: bun_tmp is under ~/.bun, so mv is one rename on one filesystem,
    # and a job that is running the old bun keeps its open copy.
    if curl -fsSL --retry 3 -o "$bun_tmp/bun.zip" \
         "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${bun_build}.zip" \
       && echo "${bun_sha256}  $bun_tmp/bun.zip" | sha256sum -c --quiet - \
       && unzip -q -o "$bun_tmp/bun.zip" -d "$bun_tmp" \
       && "$bun_tmp/bun-linux-${bun_build}/bun" --version >/dev/null \
       && mkdir -p "$HOME/.bun/bin" \
       && chmod 0755 "$bun_tmp/bun-linux-${bun_build}/bun" \
       && mv -f "$bun_tmp/bun-linux-${bun_build}/bun" "$HOME/.bun/bin/bun" \
       && ln -sf bun "$HOME/.bun/bin/bunx"; then
      # On PATH for the steps below; remote/bashrc puts it there for later shells.
      export PATH="$HOME/.bun/bin:$PATH"
      green "  installed bun $BUN_VERSION ($bun_build)"
      rm -rf "$bun_tmp"
    else
      # Fatal, as the old installer pipe was under pipefail: a VM left
      # without bun, or on a bun the pin no longer allows, fails later steps
      # in ways that are harder to read. A failed replace keeps the old bun.
      rm -rf "$bun_tmp"
      red "  bun install failed: download, digest or run check (bun-v$BUN_VERSION, $bun_build)"
      exit 1
    fi
  fi
fi

# --- Node -----------------------------------------------------------------
green "\nNode"
# Node LTS on PATH, so `bunx wrangler` runs wrangler under Node, as its node
# shebang asks. With no node on PATH, bunx falls back to Bun's runtime, which
# wrangler does not support (INFRA-160, INFRA-230). This step installs the
# nodejs.org tarball and checks it against a literal digest, as for bun. The major of
# NODE_VERSION must equal the major of the Mac's pkgs.nodejs_NN in
# nix-darwin/flake.nix; infrastructure's runtime-pins check compares them.
# To bump: change all three lines. Hash each tarball yourself, compare it
# with the release's SHASUMS256.txt, and check the signature of that file
# with a key from github.com/nodejs/release-keys.
NODE_VERSION=26.15.1
NODE_SHA256_X64=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd
NODE_SHA256_ARM64=445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5
# This script owns ~/.local/bin/node, a link into ~/.local/share/node, and
# replaces it when it is not NODE_VERSION, as with bun (INFRA-260). A
# ~/.local/bin/node that is not a link into ~/.local/share/node belongs to
# something else: it goes to the backup directory before the link replaces
# it. remote/bashrc puts ~/.local/bin on PATH before the system directories,
# in every shell, so this node wins over a distribution one. Only node is
# linked: npm, npx and corepack stay off PATH. bunx is the one package runner.
node_root="$HOME/.local/share/node"
node_link="$HOME/.local/bin/node"
node_have=""
node_probe=("$node_link" --version)
if command -v timeout &> /dev/null; then
  node_probe=(timeout 10 "${node_probe[@]}")
fi
if [ -e "$node_link" ] || [ -L "$node_link" ]; then
  node_have="$("${node_probe[@]}" 2>/dev/null </dev/null)" || node_have=""
  node_have="${node_have#v}"
  node_have="${node_have:-unrunnable}"
fi
if [ "$node_have" = "$NODE_VERSION" ]; then
  export PATH="$HOME/.local/bin:$PATH"
  dim "  node $NODE_VERSION already installed"
else
  if [ -n "$node_have" ]; then
    green "  replacing node $node_have with $NODE_VERSION..."
  else
    green "  installing node..."
  fi
  # nodejs.org builds for glibc only, so nothing on musl (Alpine).
  node_build=""
  node_sha256=""
  if [ -f /etc/alpine-release ]; then
    :
  elif [ "$(uname -m)" = x86_64 ]; then
    node_build=x64
    node_sha256=$NODE_SHA256_X64
  elif [ "$(uname -m)" = aarch64 ] || [ "$(uname -m)" = arm64 ]; then
    node_build=arm64
    node_sha256=$NODE_SHA256_ARM64
  fi
  if [ -z "$node_build" ]; then
    red "  skipped node: no pinned build for $(uname -m) on this libc"
    if [ -n "$node_have" ]; then
      exit 1
    fi
  else
    node_name="node-v${NODE_VERSION}-linux-${node_build}"
    mkdir -p "$node_root" "$HOME/.local/bin"
    # A run that was stopped during the download leaves its install
    # directory. Nothing else writes .install.* here.
    rm -rf "$node_root"/.install.*
    node_foreign=""
    if { [ -e "$node_link" ] || [ -L "$node_link" ]; } \
       && [[ "$(readlink "$node_link" 2>/dev/null)" != "$node_root/"* ]]; then
      node_foreign=1
    fi
    # Under node_root, not /tmp, for the same reason as bun: --version runs
    # the new binary before the link moves, and /tmp can be noexec. The tree
    # moves into place with one rename, and the link moves with a second.
    # A process that runs the old node keeps its open copy.
    node_tmp="$(mktemp -d "$node_root/.install.XXXXXX")"
    if curl -fsSL --retry 3 -o "$node_tmp/node.tar.gz" \
         "https://nodejs.org/dist/v${NODE_VERSION}/${node_name}.tar.gz" \
       && echo "${node_sha256}  $node_tmp/node.tar.gz" | sha256sum -c --quiet - \
       && tar -xzf "$node_tmp/node.tar.gz" -C "$node_tmp" \
       && [ "$("$node_tmp/$node_name/bin/node" --version </dev/null)" = "v$NODE_VERSION" ] \
       && rm -rf "${node_root:?}/$node_name" \
       && mv "$node_tmp/$node_name" "$node_root/$node_name" \
       && ln -s "$node_root/$node_name/bin/node" "$node_tmp/node" \
       && { [ -z "$node_foreign" ] || { mkdir -p "$BACKUP_DIR" && mv "$node_link" "$BACKUP_DIR/node"; }; } \
       && mv -Tf "$node_tmp/node" "$node_link"; then
      export PATH="$HOME/.local/bin:$PATH"
      green "  installed node $NODE_VERSION ($node_build)"
      if [ -n "$node_foreign" ]; then
        dim "  moved the earlier ~/.local/bin/node to $BACKUP_DIR/node"
      fi
      rm -rf "$node_tmp"
      # Earlier versions: nothing links to them now.
      for node_old in "$node_root"/node-v*; do
        if [ -d "$node_old" ] && [ "$node_old" != "$node_root/$node_name" ]; then
          rm -rf "$node_old"
        fi
      done
    else
      # Fatal, as for bun: with no node, wrangler runs on Bun's runtime with
      # no error. A failed replace keeps the old node and its link.
      rm -rf "$node_tmp"
      red "  node install failed: download, digest or run check (v$NODE_VERSION, $node_build)"
      exit 1
    fi
  fi
fi

# --- Claude Code settings --------------------------------------------------
# Enable standard plugins and set fleet-wide preferences by merging into
# ~/.claude/settings.json. Runs after Bun and Node so a JS runtime is
# available. It prefers node, and falls back to the bun installed above.
# Idempotent — only sets the keys it manages.
green "\nClaude Code settings"
CLAUDE_JS_RUNTIME=""
if   command -v node &>/dev/null;        then CLAUDE_JS_RUNTIME="node"
elif command -v bun  &>/dev/null;        then CLAUDE_JS_RUNTIME="bun"
elif [ -x "$HOME/.bun/bin/bun" ];        then CLAUDE_JS_RUNTIME="$HOME/.bun/bin/bun"
fi
if [ -n "$CLAUDE_JS_RUNTIME" ]; then
  DOTFILES_DIR="$DOTFILES_DIR" "$CLAUDE_JS_RUNTIME" -e "
    const { readFileSync, writeFileSync, mkdirSync } = require('fs');
    const dir = process.env.HOME + '/.claude';
    const file = dir + '/settings.json';
    let cfg = {};
    try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch (_) {}
    // Plugins come from this repo's own marketplace (_agent/marketplace),
    // which pins each one to an upstream commit; scripts/audit-pins.mjs
    // watches the pin (DOT-36). The unpinned copy earlier runs enabled is
    // removed. A change here fails tests/invariants/plugin-sources.test.js.
    cfg.extraKnownMarketplaces = cfg.extraKnownMarketplaces || {};
    cfg.extraKnownMarketplaces['dotfiles'] = { source: { source: 'directory', path: process.env.DOTFILES_DIR + '/_agent/marketplace' } };
    cfg.enabledPlugins = cfg.enabledPlugins || {};
    delete cfg.enabledPlugins['frontend-design@claude-plugins-official'];
    cfg.enabledPlugins['frontend-design@dotfiles'] = true;
    // Concise output style fleet-wide, so remote agents match the local default.
    cfg.outputStyle = 'Concise';
    // No telemetry and no error reports. Other env entries stay.
    // nix-darwin/flake.nix sets the same two on the Mac.
    // CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is not set, because it also
    // stops the updater of the native install, which keeps Claude Code current.
    // A run of PR #150 wrote it, so the merge removes it.
    cfg.env = Object.assign(cfg.env || {}, {
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
    });
    delete cfg.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
    // Status line: the statusline.mjs linked above, which shows the context
    // window use. nix-darwin/flake.nix sets the same value;
    // tests/claude/statusline.test.js fails when the two differ.
    cfg.statusLine = { type: 'command', command: 'bun ~/.claude/statusline.mjs' };
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  "
  green "  enabled frontend-design@dotfiles (pinned)"
  green "  set outputStyle=Concise"
  green "  turned off telemetry and error reports"
  green "  set statusLine"
  # The phone push hooks of the agent-notify script linked above (INFRA-471).
  # The Mac's activation runs the same command. The script needs Bun, not
  # node: it uses import.meta.main and has no .mjs name.
  AGENT_NOTIFY_BUN="$HOME/.bun/bin/bun"
  [ -x "$AGENT_NOTIFY_BUN" ] || AGENT_NOTIFY_BUN="bun"
  if "$AGENT_NOTIFY_BUN" "$HOME/bin/agent-notify" --install-hooks; then
    green "  set the agent-notify hooks"
  else
    red "  agent-notify could not set its hooks"
  fi
else
  red "  skipped: no node/bun runtime found to update settings.json"
fi

# --- Summary --------------------------------------------------------------
echo ""
green "Done! Restart your shell or run: source ~/.bashrc"
if [ -d "$BACKUP_DIR" ]; then
  dim "Backups saved to $BACKUP_DIR"
fi
echo ""
