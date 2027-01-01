#!/usr/bin/env bash
# Launched at login by launchd.user.agents.ci-runner (nix-darwin/flake.nix).
#
# Starts the CI runner on this Mac when the Mac can take work from the forge
# (docs/decisions/DOT-64.md). It waits for two things: the Mac has a tailnet
# address, and the forge answers. Then it runs `ci-on`, which starts the Lima
# VM and the runner in it (docs/decisions/INFRA-534.md).
#
# A login can come before the tailnet is up. So when the wait ends with no
# tailnet or no forge, the script exits 1, and launchd runs it again. After a
# good start it exits 0, and launchd does not run it again before the next
# login. So a runner that the owner stops with `ci-off` stays stopped.
#
# The script holds no address and no credential. The tailnet address is only
# tested for its form, and the health URL of the forge is public.
set -euo pipefail

# launchd gives a short PATH. Homebrew holds limactl, and /usr/local/bin holds
# the tailscale CLI. They go last, so a test can put a stub first.
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH

VM=${CI_VM:-ci}
CI_ON=${CI_ON:-$HOME/bin/ci-on}
FORGE_HEALTH=${CI_FORGE_HEALTH:-https://git.bck.dev/api/healthz}
WAIT_SECONDS=${CI_WAIT_SECONDS:-60}
STEP_SECONDS=${CI_STEP_SECONDS:-5}

# On a Mac without the VM, a retry cannot help. Exit 0, and launchd does not
# run the script again before the next login.
if ! command -v limactl >/dev/null 2>&1; then
  echo "ci-runner-start: limactl is not on PATH; nothing to start" >&2
  exit 0
fi
if ! limactl list --quiet | grep -qx "$VM"; then
  echo "ci-runner-start: there is no Lima instance \"$VM\"; nothing to start" >&2
  exit 0
fi
if [[ ! -x "$CI_ON" ]]; then
  echo "ci-runner-start: no ci-on at $CI_ON; nothing to start" >&2
  exit 0
fi

# Only a dotted IPv4 counts. Other text from the CLI, such as a notice that
# Tailscale is stopped, is not an address.
on_tailnet() { tailscale ip -4 2>/dev/null | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; }
forge_up() { curl -fsS -o /dev/null --max-time 5 "$FORGE_HEALTH" 2>/dev/null; }

waited=0
until on_tailnet && forge_up; do
  if [[ "$waited" -ge "$WAIT_SECONDS" ]]; then
    if on_tailnet; then why="the forge does not answer"; else why="the Mac has no tailnet address"; fi
    echo "ci-runner-start: $why after ${WAIT_SECONDS}s; exiting so launchd tries again" >&2
    exit 1
  fi
  sleep "$STEP_SECONDS"
  waited=$((waited + STEP_SECONDS))
done

# A failed ci-on gives its exit code to launchd, so launchd tries again.
exec "$CI_ON"
