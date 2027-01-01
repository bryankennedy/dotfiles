### DOT-64 — Start the CI runner on the Mac at login

**Decision.** `nix-darwin/flake.nix` defines a launchd user agent, `ci-runner`. At each login it runs `nix-darwin/scripts/ci-runner-start.sh`. The script waits until the Mac has a tailnet address and the forge answers. Then it runs `ci-on`, which starts the Lima VM and the runner in it (`docs/decisions/INFRA-534.md`).

**What prompted it.** On 2027-01-01 the forge showed the runner of the Mac as offline. The Mac was on the tailnet, but it had restarted, and INFRA-534 let nothing start the runner at login. The owner asked for a start by itself after a restart, when the Mac is on the tailnet and can take work from the forge. This replaces the INFRA-534 rule of 2026-12-29 for the start at login. The other INFRA-534 rules stay.

**The two conditions.**

| Condition | How the script tests it |
|---|---|
| The Mac is on the tailnet. | `tailscale ip -4` prints a dotted IPv4 address. |
| The forge answers. | `curl` gets a good status from the public health URL of the forge. |

The script tests the conditions each 5 seconds, for 60 seconds. If one still fails, the script exits 1. `KeepAlive` with `SuccessfulExit = false` makes launchd run the script again, and `ThrottleInterval` keeps 60 seconds between two runs. So the runner starts when the Mac joins the tailnet later.

**Why the agent stops after a good start.** After `ci-on` exits 0, launchd does not run the script again before the next login, or the next activation that loads the agent. So a runner that the owner stops with `ci-off` stays stopped. Nothing runs `ci-off`: when the Mac leaves the tailnet, the runner stays up and cannot get work, and it gets work again when the tailnet comes back.

**Why `AbandonProcessGroup`.** `limactl start` leaves a host process that keeps the VM up. Without this key, launchd stops that process when the script exits.

**When a retry cannot help.** With no `limactl`, no Lima instance or no `ci-on`, the script writes a message and exits 0. A failed `ci-on` gives its exit code to launchd, so launchd tries again. The messages go to `~/Library/Logs/ci-runner-stderr.log`.

**Tests.** `tests/nix-darwin/ci-runner-start.test.js` runs the script against stubs and reads the agent in the flake.

**To go back.** Remove the agent, the script and its test. Run `darwin-rebuild switch`. Then `ci-on` and `ci-off` work by hand, as before.
