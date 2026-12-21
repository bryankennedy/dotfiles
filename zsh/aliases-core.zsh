# Core Aliases — portable across macOS and Linux VMs
# Sourced by both zsh (local mac) and bash (remote VMs)

# -------------------------------------------------------------------
# Shorthand
# -------------------------------------------------------------------
# Clear the screen and keep the scrollback (DOT-61).
# `clear` on macOS sends \e[3J first, and that sequence erases the scrollback.
# The newlines move the screen content into the scrollback. Then \e[H\e[2J
# clears the screen.
# The unalias removes the old `c` alias from a shell that sources this file
# again. With the alias in place, zsh stops at a parse error, and bash defines
# `clear`, not `c`.
unalias c 2>/dev/null
c() {
  local rows i
  rows="${LINES:-$(tput lines 2>/dev/null || echo 24)}"
  for ((i = 1; i < rows; i++)); do printf '\n'; done
  printf '\033[H\033[2J'
}
alias g='grep'
alias xx='exit'

# Ask before doing anything dangerous
alias cp='cp -i'
alias mv='mv -i'
alias rm='rm -i'

# Readable path
alias path='echo -e ${PATH//:/\\n}'

# -------------------------------------------------------------------
# Listing (eza with fallback to ls)
# -------------------------------------------------------------------
if command -v eza &> /dev/null; then
  alias l='eza -lh --icons=auto --group-directories-first --time-style=long-iso'
  alias ll='eza -lAh --icons=auto --group-directories-first --time-style=long-iso'
  alias lw='eza -lAhd --icons=auto --group-directories-first --time-style=long-iso'
  alias lld='eza -lAh --icons=auto --group-directories-first --time-style=long-iso --sort=modified'
else
  alias l='ls -lh --color=auto'
  alias ll='ls -lAh --color=auto'
  alias lw='ls -lAhd --color=auto'
  alias lld='ls -lAht --color=auto'
fi

# -------------------------------------------------------------------
# Searching
# -------------------------------------------------------------------
findin() {
  find . -exec grep -q "$1" '{}' \; -print
}

# -------------------------------------------------------------------
# Navigation
# -------------------------------------------------------------------
alias ..='cd ..'
alias ...='cd ../..'
alias ....='cd ../../..'
alias .....='cd ../../../..'

# Compress the cd, ls -l series of commands.
cl() {
   if [ $# = 0 ]; then
      cd && l
   else
      cd "$*" && l
   fi
}
alias lc='cl'

# Compress the mkdir > cd into it series of commands
mc() {
  mkdir -p "$*" && cd "$*" && pwd
}

# -------------------------------------------------------------------
# Extracting
# -------------------------------------------------------------------
extract() {
    if [ -f $1 ] ; then
        case $1 in
            *.tar.bz2)   tar xvjf $1    ;;
            *.tar.gz)    tar xvzf $1    ;;
            *.tgz)       tar xvzf $1    ;;
            *.bz2)       bunzip2 $1     ;;
            *.rar)       unrar x $1     ;;
            *.gz)        gunzip $1      ;;
            *.tar)       tar xvf $1     ;;
            *.tbz2)      tar xvjf $1    ;;
            *.zip)       unzip $1       ;;
            *.Z)         uncompress $1  ;;
            *.7z)        7z x $1        ;;
            *)           echo "'$1' cannot be extracted via >extract<" ;;
        esac
    else
        echo "'$1' is not a valid file"
    fi
}

# -------------------------------------------------------------------
# Git
# -------------------------------------------------------------------
alias gs='git status -s -b'
alias gc='git commit -v'
alias ga='git add'
alias gaa='git add -A'
alias gap='git add -p'
alias gco='git checkout'
alias gba='git branch -a'
alias gl='git log --oneline --decorate --color=always | less -R'
alias gd='git diff'
alias gps='git push'
alias gpsm='git push origin main'
alias gpsd='git push origin develop'
alias gpl='git pull'
alias gplm='git pull origin main'
alias gpld='git pull origin develop'

# Open the current repo on GitHub (works on macOS and Linux)
github() {
  local git_url=$(git remote get-url origin 2>/dev/null)
  if [ -z "$git_url" ]; then
    echo "Not a git repository or no 'origin' remote found."
    return 1
  fi

  # Convert SSH URL to HTTPS
  local url=${git_url/git@github.com:/https:\/\/github.com\/}
  url=${url%.git}

  echo "Opening $url..."
  if command -v xdg-open &>/dev/null; then
    xdg-open "$url"
  elif command -v open &>/dev/null; then
    open "$url"
  else
    echo "$url"
  fi
}

# -------------------------------------------------------------------
# herdr (agent multiplexer)
# -------------------------------------------------------------------
# Keep herdr's saved SSH machines equal to the fleet: one machine per VM, so
# every VM's workspaces and agents sit in the local sidebar (preview channel;
# nothing to re-run after a reboot). Source of truth is the ansible inventory
# -> ~/.config/herdr/fleet.json (see docs/herdr-fleet.md). `hf --prune` drops
# machines whose VM left the inventory.
alias hf='herdr-fleet'
# Regenerate the SSH aliases + fleet.json after editing the inventory.
# A function, not an alias: this was `(cd <dir> && ansible-playbook ...)`, and
# when the ansible repo moved into the infrastructure monorepo the `cd` failed,
# the `&&` swallowed the run, and a bare "no such file or directory" was easy to
# miss — so the generated fleet.json silently went a month out of date. Say what
# broke and what to do about it. HERDR_FLEET_ANSIBLE_DIR (also read by `hf`)
# overrides the path if it moves again.
#
# The unalias is the upgrade path, not decoration. hf-sync was an alias until
# this change, and zsh expands aliases while parsing a function definition of
# the same name: re-sourcing this file from a shell that still has the old
# alias fails with "defining function based on alias" + "parse error near ()",
# leaves the broken alias in place, and makes `reload` look like it worked.
unalias hf-sync 2>/dev/null
hf-sync() {
  local dir=${HERDR_FLEET_ANSIBLE_DIR:-~/src/infrastructure/ansible}
  if [[ ! -d $dir ]]; then
    print -u2 "hf-sync: no ansible repo at $dir"
    print -u2 "  fleet.json and ~/.ssh/config.d/vms-herdr.conf are generated from"
    print -u2 "  its inventory; without it they cannot be refreshed and 'hf' will"
    print -u2 "  refuse to run. If the repo moved, set HERDR_FLEET_ANSIBLE_DIR or"
    print -u2 "  update this function in ~/src/dotfiles/zsh/aliases-core.zsh."
    return 1
  fi
  (cd "$dir" && ansible-playbook playbooks/herdr-fleet.yml) || {
    print -u2 "hf-sync: the playbook failed; fleet.json was NOT refreshed."
    return 1
  }
}

# -------------------------------------------------------------------
# Editor
# -------------------------------------------------------------------
alias vi='vim'

# -------------------------------------------------------------------
# Reload (shell-aware)
# -------------------------------------------------------------------
if [ -n "${ZSH_VERSION:-}" ]; then
  alias reload='source ${ZDOTDIR:-$HOME}/.zshrc'
elif [ -n "${BASH_VERSION:-}" ]; then
  alias reload='source ~/.bashrc'
fi
