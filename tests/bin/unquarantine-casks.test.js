// bin/bin/unquarantine-casks removes the quarantine flag from a cask file
// only when spctl accepts it as notarized by the team in ALLOW. Stubs stand
// in for xattr and spctl. CASKROOM points the script at a folder here.
import { test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";

const SCRIPT = join(ROOT, "bin/bin/unquarantine-casks");
const TEAM = "A7TE8F9T82";

let dir, n = 0;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "unq-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A case: one duplicacy-cli file. A file "<file>.q" next to it stands for
// the quarantine flag. The spctl stub prints the text that it is given.
function setup({ quarantined = true, spctl }) {
  const c = join(dir, String(n++));
  const bin = join(c, "bin");
  const cask = join(c, "Caskroom/duplicacy-cli/3.3.1");
  mkdirSync(bin, { recursive: true });
  mkdirSync(cask, { recursive: true });
  const file = join(cask, "duplicacy_osx_arm64_3.3.1");
  writeFileSync(file, "");
  if (quarantined) writeFileSync(`${file}.q`, "");
  const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  stub("xattr", `f=$3\ncase $1 in\n  -p) [ -f "$f.q" ] ;;\n  -d) rm "$f.q" ;;\n  *) exit 2 ;;\nesac`);
  stub("spctl", `cat >&2 <<'EOF'\n${spctl.replaceAll("FILE", file)}\nEOF`);
  return { c, bin, file };
}

function run({ c, bin }) {
  return spawnSync(SCRIPT, [], {
    encoding: "utf8",
    env: { PATH: `${bin}:/usr/bin:/bin`, CASKROOM: join(c, "Caskroom") },
  });
}

const accepted = (team) =>
  `FILE: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Acrosync LLC (${team})`;

test("unquarantine-casks is an executable sh script with valid syntax", () => {
  expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
  const r = spawnSync("sh", ["-n", SCRIPT], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
});

test("removes the flag from a file notarized by the expected team", () => {
  const s = setup({ spctl: accepted(TEAM) });
  const r = run(s);
  expect(r.status, r.stderr).toBe(0);
  expect(existsSync(`${s.file}.q`)).toBe(false);
  expect(r.stderr).toContain("removed the quarantine flag");
});

test("keeps the flag when a different team signed the file", () => {
  const s = setup({ spctl: accepted("ZZZZZZZZZZ") });
  const r = run(s);
  expect(r.status).toBe(1);
  expect(existsSync(`${s.file}.q`)).toBe(true);
});

test("keeps the flag when spctl rejects the file", () => {
  const s = setup({ spctl: `FILE: rejected\nsource=Unnotarized Developer ID\norigin=Developer ID Application: Acrosync LLC (${TEAM})` });
  const r = run(s);
  expect(r.status).toBe(1);
  expect(existsSync(`${s.file}.q`)).toBe(true);
});

test("does nothing to a file with no flag", () => {
  const s = setup({ quarantined: false, spctl: "FILE: rejected" });
  const r = run(s);
  expect(r.status, r.stderr).toBe(0);
  expect(r.stderr).toBe("");
});

test("exits 0 when the cask is not installed", () => {
  const c = join(dir, String(n++));
  mkdirSync(join(c, "bin"), { recursive: true });
  const r = run({ c, bin: join(c, "bin") });
  expect(r.status, r.stderr).toBe(0);
});
