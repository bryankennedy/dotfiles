// Tests for scripts/guard-main-checkout.mjs, the PreToolUse hook that refuses
// a file-tool call in the main checkout (DOT-60). Each test builds a throwaway
// repository with one linked worktree, so nothing touches this checkout.
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";
import { decide, OVERRIDE } from "../../scripts/guard-main-checkout.mjs";

const SCRIPT = join(ROOT, "scripts", "guard-main-checkout.mjs");
let base, main, tree, other;

const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "guard-main-")));
  main = join(base, "main");
  tree = join(base, "tree");
  other = join(base, "other");
  for (const d of [main, other]) {
    mkdirSync(d);
    git(d, "init", "-q", "-b", "main");
    git(d, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
  }
  mkdirSync(join(main, "zsh"));
  writeFileSync(join(main, "zsh", ".zshrc"), "");
  git(main, "worktree", "add", "-q", tree, "-b", "act/x");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const call = (file_path, extra = {}) => ({ tool_name: "Edit", cwd: tree, tool_input: { file_path }, ...extra });

describe("decide", () => {
  test("refuses a file in the main checkout, from a session in the main checkout", () => {
    expect(decide(call(join(main, "zsh", ".zshrc"), { cwd: main }), {}, main)).toMatch(/main checkout/);
  });
  test("refuses a file in the main checkout, from a session in a worktree", () => {
    expect(decide(call(join(main, "zsh", ".zshrc")), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a new file in a new folder of the main checkout", () => {
    expect(decide(call(join(main, "new", "deep", "file")), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a relative path that the session folder puts in the main checkout", () => {
    expect(decide(call("zsh/.zshrc", { cwd: main }), {}, main)).toMatch(/main checkout/);
    expect(decide(call("../main/zsh/.zshrc"), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a file in the git directory, and in a worktree's own part of it", () => {
    expect(decide(call(join(main, ".git", "config")), {}, tree)).toMatch(/main checkout/);
    expect(decide(call(join(main, ".git", "worktrees", "tree", "HEAD")), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a link outside the repository that leads into the main checkout", () => {
    const link = join(base, "home-zshrc");
    symlinkSync(join(main, "zsh", ".zshrc"), link);
    expect(decide(call(link), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a link whose file in the main checkout does not exist yet", () => {
    const link = join(tree, "dangling");
    symlinkSync(join(main, "zsh", "not-yet"), link);
    expect(decide(call(link), {}, tree)).toMatch(/main checkout/);
  });
  test("expands ~ to the home folder", () => {
    expect(decide(call("~/main/zsh/.zshrc"), { HOME: base }, tree)).toMatch(/main checkout/);
    expect(decide(call("~/tree/zsh/.zshrc"), { HOME: base }, tree)).toBeNull();
  });
  test("ignores a GIT_DIR in the environment", () => {
    const old = process.env.GIT_DIR;
    process.env.GIT_DIR = join(main, ".git", "worktrees", "tree");
    try {
      expect(decide(call(join(main, "zsh", ".zshrc")), {}, tree)).toMatch(/main checkout/);
    } finally {
      if (old === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = old;
    }
  });
  test("refuses an edit of the hook's own files in a worktree", () => {
    for (const f of ["scripts/guard-main-checkout.mjs", ".claude/settings.json", ".claude/settings.local.json"]) {
      expect(decide(call(join(tree, f)), {}, tree)).toMatch(/part of the hook/);
      expect(decide(call(join(tree, f)), { [OVERRIDE]: "1" }, tree)).toBeNull();
    }
    expect(decide(call(join(tree, ".Claude", "Settings.json")), {}, tree)).toMatch(/part of the hook/);
    expect(decide(call(join(other, "scripts", "guard-main-checkout.mjs")), {}, tree)).toBeNull();
  });
  test("refuses each call when git gives no answer for the hook's repository", () => {
    expect(decide(call(join(tree, "file")), {}, base)).toMatch(/cannot decide/);
  });
  test("refuses a path in another case on a case-insensitive volume", () => {
    const upper = join(base, "MAIN", "ZSH", ".zshrc");
    if (!existsSync(upper)) return; // a case-sensitive volume: the path is another file
    expect(decide(call(upper), {}, tree)).toMatch(/main checkout/);
    expect(decide(call(join(base, "MAIN", "ZSH", "new")), {}, tree)).toMatch(/main checkout/);
  });
  test("refuses a notebook path too", () => {
    const input = { tool_name: "NotebookEdit", cwd: tree, tool_input: { notebook_path: join(main, "a.ipynb") } };
    expect(decide(input, {}, tree)).toMatch(/main checkout/);
  });
  test("lets an edit in a linked worktree continue", () => {
    expect(decide(call(join(tree, "zsh", ".zshrc")), {}, tree)).toBeNull();
    expect(decide(call(join(tree, "zsh", ".zshrc"), { cwd: main }), {}, main)).toBeNull();
    expect(decide(call("new/file"), {}, tree)).toBeNull();
  });
  test("lets an edit in another repository or outside any repository continue", () => {
    expect(decide(call(join(other, "file")), {}, tree)).toBeNull();
    expect(decide(call(join(base, "file")), {}, tree)).toBeNull();
  });
  test("lets a call with no file path continue", () => {
    expect(decide({ tool_name: "Bash", cwd: main, tool_input: { command: "true" } }, {}, main)).toBeNull();
  });
  test(`${OVERRIDE}=1 turns the hook off, and no other value does`, () => {
    const input = call(join(main, "zsh", ".zshrc"));
    expect(decide(input, { [OVERRIDE]: "1" }, tree)).toBeNull();
    expect(decide(input, { [OVERRIDE]: "0" }, tree)).toMatch(/main checkout/);
    expect(decide(input, { [OVERRIDE]: "" }, tree)).toMatch(/main checkout/);
  });
});

describe("the hook as Claude Code runs it", () => {
  // The script guards the repository that holds it, so copy it into each tree.
  const run = (dir, stdin) => {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    const copy = join(dir, "scripts", "guard-main-checkout.mjs");
    writeFileSync(copy, readFileSync(SCRIPT));
    const env = { PATH: process.env.PATH };
    return spawnSync("node", [copy], { input: stdin, encoding: "utf8", env });
  };
  test("exit 2 and a reason on stderr for the main checkout", () => {
    const r = run(tree, JSON.stringify(call(join(main, "zsh", ".zshrc"))));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/guard-main-checkout: .*AGENTS\.md/);
    expect(r.stdout).toBe("");
  });
  test("exit 0 and no output for a worktree", () => {
    const r = run(tree, JSON.stringify(call(join(tree, "zsh", ".zshrc"))));
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe("");
  });
  test("exit 2 when the input is not JSON", () => {
    expect(run(tree, "not json").status).toBe(2);
  });
  test("exit 2 when the check throws", () => {
    const r = run(tree, JSON.stringify(call("a\0b")));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/the check failed/);
  });
});

describe("the tracked project settings", () => {
  const settings = JSON.parse(readFileSync(join(ROOT, ".claude", "settings.json"), "utf8"));
  test("hold the guard hook and nothing else", () => {
    expect(settings).toEqual({
      hooks: {
        PreToolUse: [{
          matcher: "Edit|Write|NotebookEdit",
          hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/scripts/guard-main-checkout.mjs"', timeout: 10 }],
        }],
      },
    });
  });
});
