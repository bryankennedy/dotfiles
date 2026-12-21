// zsh/aliases-core.zsh: the `c` function clears the screen and keeps the
// scrollback (DOT-61).
//
// zsh on the Mac and bash on each VM source the file, so the test runs the
// function in each shell that is installed. The CI image has no zsh. Set
// DOTFILES_TEST_ZSH to point the test at a zsh binary that is not on PATH.
import { test, expect, describe } from "bun:test";
import { join } from "node:path";
import { ROOT, read } from "../lib/repo.js";

const FILE = join(ROOT, "zsh", "aliases-core.zsh");
const ESC = "\x1b";
const SHELLS = [
  ["zsh", process.env.DOTFILES_TEST_ZSH || Bun.which("zsh")],
  ["bash", Bun.which("bash")],
];

/** Run `script` in `shell` and return stdout. `$1` is the path of the file. */
function run(shell, script, rows) {
  const proc = Bun.spawnSync([shell, "-c", script, shell, FILE], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TERM: "xterm-256color", LINES: String(rows) },
  });
  return proc.stdout.toString();
}

describe("c: clear the screen and keep the scrollback", () => {
  test("the file does not alias c to clear", () => {
    expect(read("zsh/aliases-core.zsh")).not.toMatch(/^\s*alias c=/m);
  });

  for (const [name, shell] of SHELLS) {
    test.skipIf(!shell)(`${name}: c scrolls the screen, then clears it`, () => {
      const out = run(shell, `source "$1" >/dev/null 2>&1; c`, 5);
      expect(out).toBe("\n".repeat(4) + `${ESC}[H${ESC}[2J`);
      expect(out).not.toContain(`${ESC}[3J`);
    });

    test.skipIf(!shell)(`${name}: a second source replaces the old alias`, () => {
      const script = `alias c=clear; source "$1" >/dev/null 2>&1; type clear | head -1; c`;
      const out = run(shell, name === "bash" ? `shopt -s expand_aliases; ${script}` : script, 3);
      expect(out).not.toMatch(/clear is a (shell )?function/);
      expect(out.endsWith("\n".repeat(2) + `${ESC}[H${ESC}[2J`)).toBe(true);
    });
  }
});
