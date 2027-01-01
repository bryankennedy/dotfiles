### DOT-60 — A tracked hook refuses a file-tool edit in the main checkout

**Decision.** The repo tracks `.claude/settings.json` again. It holds one `PreToolUse` hook for the `Edit`, `Write` and `NotebookEdit` tools, and no mode and no permission rule. The hook runs `scripts/guard-main-checkout.mjs`. The script refuses a call whose target is in the main checkout of this repository. The auto-mode entry in `docs/security-baseline.md` now requires this hook as the second part of its third control.

**What prompted it.** The nightly review of 2026-12-19 rated the entry MEDIUM. Since DOT-59, the third control was the worktree rule in `AGENTS.md` alone. The review asked for a guard that a tool enforces, or for the return of the stricter mode.

**How the script decides.**
- It resolves the target path, and it follows a link. A stow link in `$HOME` thus counts as the file that it leads to.
- It asks git for the git directory and the common directory of the target's folder. The two are the same path in a main checkout. They differ in a linked worktree.
- It refuses the call when the target is in the same repository as the script and is not in a linked worktree. A path in the common git directory counts as the main checkout.
- It lets each other call continue: a worktree, a different repository, a path outside any repository.
- It refuses an edit of its own files in each checkout: the script, and the project settings files. A worktree session runs the copy of the script in that worktree.
- It refuses the call when it cannot decide: the JSON from Claude Code does not parse, git gives no answer for the script's repository, or the check fails.

**Why a tracked file does not undo DOT-44.** DOT-44 deleted the tracked settings because a tracked mode applies on each machine and in each checkout. This file sets no mode. The hook decides by the target path, so one file is correct in the main checkout and in each worktree, on the Mac and on the VMs.

**The override.** A session that starts with `DOTFILES_EDIT_MAIN=1` in its environment skips the check. The owner sets it for work that must happen in the main checkout. The script reads the variable from the environment of Claude Code, not from the tool call.

**Scope.** The worktree rule stays a part of the third control. The assessment of the hook's scope is in the private findings file (DOT-1).

**Options not taken.**
- The stricter mode for the main checkout, which reverses DOT-59. The owner removed that mode because the owner changed almost every session by hand. This option stays open to the owner: close the pull request, and set `permissions.defaultMode` to `default` in the main checkout's local settings.
- A permission rule for the stowed paths. DOT-45 did not take it, and the reason holds.
- A hook that activation merges into `~/.claude/settings.json`. It applies to each project on the Mac, and the tracked file applies only where the path exists.

**Why this is the owner's call, and how it is put to them.** The change adds a hook and changes a baseline entry. `AGENTS.md` marks both for the owner's review. An agent wrote this change from the nightly review's action. It ships as a pull request that CODEOWNERS routes to the owner.

**Verification.** `bun test tests/scripts/guard-main-checkout.test.js` runs the script against a throwaway repository with one linked worktree. On 2027-01-01 a Claude Code session in a worktree of this repo called `Write` two times. The hook refused the path in the main checkout, and the path in the worktree was written.

**To go back.** Delete `.claude/settings.json`, `scripts/guard-main-checkout.mjs` and its test, and revert this record's change to the baseline.
