// DOT-64: nix-darwin/scripts/ci-runner-start.sh starts the CI runner on the
// Mac at login, when the Mac has a tailnet address and the forge answers.
// These tests run the script with stubs for limactl, tailscale, curl and
// ci-on. Each stub writes its call to a log.
import { test, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";

const SCRIPT = join(ROOT, "nix-darwin/scripts/ci-runner-start.sh");
const FLAKE = join(ROOT, "nix-darwin/flake.nix");

let home, bin, log;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ci-runner-start-"));
  bin = join(home, "stubs");
  log = join(home, "log");
  mkdirSync(bin);
  mkdirSync(join(home, "bin"));
  stub(bin, "limactl", 'printf "%s\\n" "${STUB_NAMES-ci}"');
  stub(bin, "tailscale", 'printf "%s\\n" "${STUB_TS-192.0.2.1}"');
  stub(bin, "curl", 'exit "${STUB_CURL_RC:-0}"');
  stub(join(home, "bin"), "ci-on", 'exit "${STUB_CI_ON_RC:-0}"');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function stub(dir, name, body) {
  writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "$STUB_LOG"\n${body}\n`, { mode: 0o755 });
}

// The wait is 0 seconds, so a test of a failed wait ends at once.
function run(env = {}) {
  const r = spawnSync("bash", [SCRIPT], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, STUB_LOG: log, CI_WAIT_SECONDS: "0", CI_STEP_SECONDS: "0", ...env },
    encoding: "utf8",
  });
  return { ...r, calls: existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [] };
}

test("with a tailnet address and a forge that answers, it runs ci-on", () => {
  const r = run();
  expect(r.status, r.stderr).toBe(0);
  expect(r.calls.at(-1)).toBe("ci-on ");
  expect(r.calls).toContain("tailscale ip -4");
  expect(r.calls.some((c) => c.startsWith("curl ") && c.endsWith("https://git.bck.dev/api/healthz"))).toBe(true);
});

test("with no tailnet address it exits 1 for a retry, and ci-on does not run", () => {
  for (const text of ["", "Tailscale is stopped."]) {
    rmSync(log, { force: true });
    const r = run({ STUB_TS: text });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no tailnet address");
    expect(r.calls.some((c) => c.startsWith("ci-on"))).toBe(false);
    // It does not ask the forge before the tailnet is up.
    expect(r.calls.some((c) => c.startsWith("curl"))).toBe(false);
  }
});

test("when the forge does not answer it exits 1 for a retry, and ci-on does not run", () => {
  const r = run({ STUB_CURL_RC: "7" });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("the forge does not answer");
  expect(r.calls.some((c) => c.startsWith("ci-on"))).toBe(false);
});

test("a failed ci-on gives its exit code to launchd, so launchd tries again", () => {
  expect(run({ STUB_CI_ON_RC: "3" }).status).toBe(3);
});

test("with no Lima instance it exits 0 and waits for nothing", () => {
  const r = run({ STUB_NAMES: "other" });
  expect(r.status).toBe(0);
  expect(r.stderr).toContain("nothing to start");
  expect(r.calls).toEqual(["limactl list --quiet"]);
});

test("without limactl it exits 0", () => {
  rmSync(join(bin, "limactl"));
  // Keep the real Homebrew limactl of a Mac out of the test.
  const body = readFileSync(SCRIPT, "utf8").replace(':/opt/homebrew/bin:/usr/local/bin"', '"');
  const copy = join(home, "copy.sh");
  writeFileSync(copy, body);
  const r = spawnSync("bash", [copy], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, STUB_LOG: log }, encoding: "utf8" });
  expect(r.status).toBe(0);
  expect(r.stderr).toContain("limactl is not on PATH");
});

test("without ci-on it exits 0", () => {
  rmSync(join(home, "bin", "ci-on"));
  const r = run();
  expect(r.status).toBe(0);
  expect(r.stderr).toContain("no ci-on at");
});

test("the script holds no address, stops nothing and builds nothing", () => {
  // The code only: a comment names ci-off to say that nothing runs it.
  const body = readFileSync(SCRIPT, "utf8").split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  expect(body).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  expect(body).not.toMatch(/ci-off|limactl (create|delete|edit|stop)\b|systemctl/);
});

test("the launchd agent runs the script at login and again only after a failure", () => {
  const flake = readFileSync(FLAKE, "utf8");
  const start = flake.indexOf("launchd.user.agents.ci-runner = {");
  expect(start).toBeGreaterThan(-1);
  const agent = flake.slice(start, flake.indexOf("\n      };\n", start));
  expect(agent).toContain('"${./scripts/ci-runner-start.sh}"');
  expect(agent).toContain("RunAtLoad = true;");
  expect(agent).toContain("KeepAlive.SuccessfulExit = false;");
  // The VM must continue after the script exits.
  expect(agent).toContain("AbandonProcessGroup = true;");
  expect(agent).not.toMatch(/KeepAlive = true|StartInterval|WatchPaths/);
});
