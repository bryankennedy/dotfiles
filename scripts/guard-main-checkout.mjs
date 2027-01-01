#!/usr/bin/env node
// PreToolUse hook for Claude Code (DOT-60). It refuses an Edit, Write or
// NotebookEdit call whose target is in the main checkout of this repository.
// Stow links the main checkout into $HOME, and AGENTS.md tells each agent to
// work in a worktree. A worktree of the same repository passes, and so does a
// path outside the repository.
//
// The tracked .claude/settings.json runs this file. Claude Code gives the call
// as JSON on stdin. Exit 0 lets the call continue. Exit 2 refuses it, and
// Claude Code shows stderr to the agent.
//
// The owner can start a session with DOTFILES_EDIT_MAIN=1 to turn the hook
// off for that session. The hook reads the variable from the environment of
// Claude Code, not from the tool call.
// The native realpath gives the case on disk, so a path in another case on a
// case-insensitive volume compares equal.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readlinkSync, realpathSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const OVERRIDE = "DOTFILES_EDIT_MAIN";
// The files that make the hook. The hook refuses an edit of them in each
// checkout, because a worktree session runs its own copy.
const OWN_FILES = [join("scripts", "guard-main-checkout.mjs"), join(".claude", "settings.json"), join(".claude", "settings.local.json")];
const HERE = dirname(fileURLToPath(import.meta.url));

/** The nearest ancestor of `p` that exists, with its symlinks resolved. */
function nearestDir(p) {
  let dir = p;
  while (!existsSync(dir)) {
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return realpathSync.native(dir);
}

/**
 * The git directory and the common directory of the checkout that holds
 * `dir`, or null when `dir` is not in a repository. The two are the same
 * path in a main checkout, and differ in a linked worktree.
 */
export function gitDirs(dir) {
  // A GIT_DIR in the environment would answer for each folder, so drop it.
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES"]) delete env[k];
  try {
    const out = execFileSync(
      "git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env },
    );
    const [gitDir, common] = out.trim().split("\n").map((p) => realpathSync.native(p));
    return { gitDir, common };
  } catch {
    return null;
  }
}

/**
 * Decide one tool call. `input` is the hook's JSON, `env` the environment,
 * and `repoDir` a folder in the repository that the hook guards. Returns
 * null to let the call continue, or the reason to refuse it.
 */
export function decide(input, env = process.env, repoDir = HERE) {
  if (env[OVERRIDE] === "1") return null;
  const target = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (typeof target !== "string" || target === "") return null;

  const own = gitDirs(repoDir);
  if (!own) return "git gave no answer for the repository of the hook, so the hook cannot decide.";

  // A stow link in $HOME leads to a file in the main checkout, so follow it,
  // also when the file at its end does not exist yet.
  const home = target === "~" || target.startsWith("~/") ? join(env.HOME || homedir(), target.slice(1)) : target;
  let abs = resolve(typeof input.cwd === "string" ? input.cwd : process.cwd(), home);
  for (let i = 0; i < 40 && lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink(); i++) {
    abs = resolve(dirname(abs), readlinkSync(abs));
  }
  if (existsSync(abs)) abs = realpathSync.native(abs);
  const dir = nearestDir(dirname(abs));
  if (!dir) return null;
  const at = gitDirs(dir);
  if (!at || at.common !== own.common) return null;
  if (OWN_FILES.some((f) => abs.toLowerCase().endsWith(sep + f.toLowerCase()))) {
    return `${abs} is a part of the hook that guards the main checkout. Only a session with ${OVERRIDE}=1 can change it.`;
  }

  // A linked worktree has its own git directory under the common one. The
  // common directory itself belongs to the main checkout.
  const inCommon = dir === own.common || dir.startsWith(own.common + sep);
  if (at.gitDir !== at.common && !inCommon) return null;
  return `${abs} is in the main checkout of this repository. Stow links that checkout into $HOME, `
    + `so an edit there is live before a review. Work in a worktree: see "Work in a worktree" in AGENTS.md.`;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === join(HERE, "guard-main-checkout.mjs")) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    console.error("guard-main-checkout: could not read the tool call, so the call is refused");
    process.exit(2);
  }
  let reason;
  try {
    reason = decide(input);
  } catch (e) {
    reason = `the check failed, so the call is refused: ${e.message}`;
  }
  if (reason) {
    console.error(`guard-main-checkout: ${reason}`);
    process.exit(2);
  }
}
