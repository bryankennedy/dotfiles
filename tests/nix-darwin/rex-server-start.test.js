// nix-darwin/scripts/rex-server-start.sh starts the local Rex server at
// login. These tests run the script with a stub in place of the rex command.
import { test, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT } from "../lib/repo.js";

const SCRIPT = join(ROOT, "nix-darwin/scripts/rex-server-start.sh");
const REX = "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex";

let home;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "rex-server-start-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const run = () => spawnSync("bash", [SCRIPT], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });

const stub = (exitCode) => {
  const path = join(home, REX);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "$HOME/args"\nexit ${exitCode}\n`, { mode: 0o755 });
};

test("runs `rex server start`", () => {
  stub(0);
  expect(run().status).toBe(0);
  expect(readFileSync(join(home, "args"), "utf8")).toBe("server\nstart\n");
});

test("gives the exit code of a failed start to launchd, so launchd tries again", () => {
  stub(3);
  expect(run().status).toBe(3);
});

test("exits 0 with a message when Rex is not installed", () => {
  const { status, stderr } = run();
  expect(status).toBe(0);
  expect(stderr).toContain("no Rex server at");
  expect(existsSync(join(home, "args"))).toBe(false);
});
