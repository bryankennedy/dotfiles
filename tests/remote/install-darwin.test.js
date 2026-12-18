// remote/install.sh stops on the Mac before it changes anything (DOT-58).
//
// The Mac gets its dotfiles from stow in nix-darwin/flake.nix. These run the
// real installer against a throwaway $HOME, with a uname stub that reports
// Darwin, and check that it exits 1, says to run compy, and writes nothing.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";

let home, env;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dotfiles-install-darwin-"));
  const stubs = join(home, ".stubs");
  mkdirSync(stubs);
  for (const [name, body] of [
    ["uname", `[ "$1" = -s ] && { echo Darwin; exit 0; }; exec ${Bun.which("uname")} "$@"`],
    ["git", 'echo "test stub: install.sh reached for git" >&2; exit 1'],
    ["curl", 'echo "test stub: install.sh reached for curl" >&2; exit 1'],
  ]) {
    writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(stubs, name), 0o755);
  }
  // DOTFILES_DIR names a folder that does not exist, so a run that gets past
  // the check would reach the clone, and the git stub.
  env = { HOME: home, DOTFILES_DIR: join(home, ".dotfiles"), PATH: `${stubs}:${process.env.PATH}` };
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("remote/install.sh on Darwin", () => {
  test("exits 1, says to run compy, and changes nothing in $HOME", () => {
    const r = spawnSync("bash", [join(ROOT, "remote/install.sh")], { env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("run compy");
    expect(r.stderr).not.toContain("test stub");
    expect(readdirSync(home)).toEqual([".stubs"]);
  });
});
