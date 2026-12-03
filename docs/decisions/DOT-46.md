### DOT-46 — The DOT-45 control gets a public check and an expiry condition

**Decision.** The DOT-45 paragraph of the auto-mode entry in `docs/security-baseline.md` now holds a `node -e` check. The check prints the permission mode of the main checkout's local settings. The entry's re-verify list now expires the acceptance when that check prints `auto`, `bypassPermissions` or `none`.

**What prompted it.** A nightly review on 2026-11-17 asked for a check of the DOT-45 control that a reader of this repo can run. The paragraph pointed only to the private findings file for its check.

**Why the check is public.** The command describes the mechanism that it checks (DOT-35). It prints only the mode, so its output holds no other content of the local settings file.

**What does not change.** The assessment stays in the private findings file (DOT-1).
