### DOT-59 — The main checkout starts in `auto` mode

**Decision.** The main checkout's untracked local settings now set `permissions.defaultMode` to `auto`. A plain `claude` in the main checkout thus starts in `auto`, as a worktree session does. The owner made this choice on 2026-12-18. It reverses the stricter-mode half of DOT-45.

**What prompted it.** The owner changed almost every main-checkout session to `auto` by hand. DOT-45 listed that as a limit. The stricter mode thus gave little protection in practice.

**What does not change.**
- The worktree rule in `AGENTS.md` stays. Agent sessions still work in a worktree, which stow does not link.
- `cw` stays. It starts a worktree session in `auto` whatever the local settings say.
- The VMs keep Claude Code's own default mode (DOT-44).
- The PR gate and the pinned instruction inputs still carry the baseline entry.

**What changes in the baseline.** The DOT-45 paragraph of the auto-mode entry now counts only the worktree rule as the third control. The DOT-46 check now prints `auto`. The entry now expires if the check prints `bypassPermissions`, or if the worktree rule leaves `AGENTS.md`.

**Limits.** An agent that ignores the worktree rule can edit a stowed file in `auto` mode, and the edit is live before a pull request exists. The assessment is in the private findings file (DOT-1).

**To go back.** Set `permissions.defaultMode` to `default` in the main checkout's `.claude/settings.local.json`, and revert this record's baseline change.
