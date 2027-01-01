### INFRA-534 — Commands for the CI runner on the Mac

**Decision.** The Mac can run a CI runner for the forge, in a Lima VM. The
private infrastructure repository builds the VM and holds its configuration.
This repository holds only what the Mac needs to use it: the `lima` package
in `nix-darwin/flake.nix`, and three commands in `bin/bin`.

| Command | What it does |
|---|---|
| `ci-on` | Starts the VM if it is stopped. Starts the network rules of the VM and checks them. Then starts the runner. |
| `ci-off` | Stops the runner and waits for it. The runner lets each running job finish first. Then stops the VM. |
| `ci-status` | Shows the VM state, the check of the network rules, the runner state and the job containers. |

**Rules that the commands keep.**

- Each one is safe to run again. `ci-on` leaves a part that already runs
  alone. `ci-off` exits 0 when there is nothing to stop.
- The unit in the VM cannot be enabled, and there is no automation for a
  dock. At first nothing started the runner by itself: the owner asked for
  no start at login (2026-12-29). DOT-64 changed that part on 2027-01-01. A
  launchd agent now runs `ci-on` at login, when the Mac is on the tailnet
  and the forge answers (`docs/decisions/DOT-64.md`).
- `ci-off` never stops the VM while the runner still runs. If the stop of
  the runner fails, the command stops there and the VM stays up.
- `ci-on` does not build anything. With no VM, or with a VM that has no runner
  config, it stops and names the command that builds it.
- The commands hold no address and no credential. `CI_VM` names another Lima
  instance, for a test.

**Shell, not bun.** Each command is a short list of `limactl` calls with no
logic to share, the same kind of file as `forge-ssh`.

**Tests.** `tests/bin/ci.test.js` runs each command against a stub `limactl`
and checks the calls and their order.
