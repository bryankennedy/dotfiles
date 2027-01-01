// INFRA-534: bin/bin/ci-on, ci-off and ci-status drive the CI runner VM on
// the Mac through limactl. These tests run each command against a stub
// limactl on PATH. The stub writes each call to a log and answers from the
// environment, so a test reads the calls and their order.
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";

const BIN = join(ROOT, "bin/bin");
const COMMANDS = ["ci-on", "ci-off", "ci-status"];

// One line for each call: its arguments. For `shell … sh -s`, the script on
// stdin follows on lines that start with "| ".
const STUB = `#!/bin/sh
printf '%s\\n' "$*" >> "$STUB_LOG"
case "$1" in
  list)
    case "$2" in
      --quiet) [ -z "\${STUB_NAMES-ci}" ] || printf '%s\\n' "\${STUB_NAMES-ci}" ;;
      --format) printf '%s\\n' "\${STUB_STATUS-Running}" ;;
    esac
    ;;
  start) exit "\${STUB_START_RC:-0}" ;;
  stop) exit "\${STUB_STOP_RC:-0}" ;;
  shell)
    case "$*" in
      *"sh -s") sed 's/^/| /' >> "$STUB_LOG"; exit "\${STUB_GUEST_RC:-0}" ;;
      *"test -f "*) exit "\${STUB_CONFIG_RC:-0}" ;;
      *"forgejo-ci-fence check") exit "\${STUB_FENCE_RC:-0}" ;;
      *"systemctl is-active "*) echo active ;;
      *"systemctl start forgejo-runner.service") exit "\${STUB_RUNNER_START_RC:-0}" ;;
    esac
    ;;
esac
`;

let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ci-cmd-"));
  writeFileSync(join(dir, "limactl"), STUB);
  chmodSync(join(dir, "limactl"), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(cmd, env = {}) {
  const log = join(dir, `${cmd}-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync(join(BIN, cmd), [], { env: { PATH: `${dir}:/usr/bin:/bin`, STUB_LOG: log, ...env }, encoding: "utf8" });
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { ...r, calls: lines.filter((l) => !l.startsWith("| ")), stdin: lines.filter((l) => l.startsWith("| ")).map((l) => l.slice(2)).join("\n") };
}
const SHELL = "shell --workdir / ci sudo";

describe("the three commands", () => {
  for (const cmd of COMMANDS) {
    test(`${cmd} is an executable sh script with valid syntax`, () => {
      expect(statSync(join(BIN, cmd)).mode & 0o111).not.toBe(0);
      expect(readFileSync(join(BIN, cmd), "utf8").startsWith("#!/bin/sh\n")).toBe(true);
      const r = spawnSync("sh", ["-n", join(BIN, cmd)], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    });

    test(`${cmd} without limactl fails and names darwin-rebuild`, () => {
      const empty = mkdtempSync(join(tmpdir(), "no-lima-"));
      try {
        const r = spawnSync(join(BIN, cmd), [], { env: { PATH: empty }, encoding: "utf8" });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("limactl is not on PATH");
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });

    test(`${cmd} holds no address and builds nothing`, () => {
      const body = readFileSync(join(BIN, cmd), "utf8");
      expect(body).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
      expect(body).not.toMatch(/limactl (create|delete|edit)\b/);
      expect(body).not.toMatch(/systemctl enable/);
    });
  }

  // DOT-64: a launchd agent starts the runner at login, through a script that
  // runs ci-on. tests/nix-darwin/ci-runner-start.test.js covers the script.
  test("the flake runs none of them directly, and nothing runs ci-off", () => {
    const flake = readFileSync(join(ROOT, "nix-darwin", "flake.nix"), "utf8");
    expect(flake).not.toMatch(/bin\/ci-(on|off|status)"/);
    expect(flake).not.toMatch(/ci-off(?! stopped| and)/);
    expect(flake).toContain('"lima"');
  });
});

describe("ci-on", () => {
  test("with a running VM: rules, check, then the runner, and no start of the VM", () => {
    const r = run("ci-on");
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual([
      "list --quiet",
      "list --format {{.Status}} ci",
      `${SHELL} test -f /etc/forgejo-runner/config.yml`,
      `${SHELL} systemctl start forgejo-ci-fence.service`,
      `${SHELL} /usr/local/sbin/forgejo-ci-fence check`,
      `${SHELL} systemctl start forgejo-runner.service`,
      `${SHELL} systemctl is-active forgejo-runner.service`,
    ]);
    expect(r.stdout).toContain("the runner is active");
  });

  test("a second run makes the same calls: it is safe to run again", () => {
    expect(run("ci-on").calls).toEqual(run("ci-on").calls);
  });

  test("with a stopped VM it starts the VM first, with no terminal question", () => {
    const r = run("ci-on", { STUB_STATUS: "Stopped" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.slice(0, 3)).toEqual(["list --quiet", "list --format {{.Status}} ci", "start --tty=false ci"]);
    expect(r.calls.at(-2)).toBe(`${SHELL} systemctl start forgejo-runner.service`);
  });

  test("with no VM it fails, names the command that builds it, and starts nothing", () => {
    const r = run("ci-on", { STUB_NAMES: "other" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("make mac-ci");
    expect(r.calls).toEqual(["list --quiet"]);
  });

  test("with no runner config it fails before any start", () => {
    const r = run("ci-on", { STUB_CONFIG_RC: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("make mac-ci");
    expect(r.calls.some((c) => c.includes("systemctl start"))).toBe(false);
  });

  test("when the check of the network rules fails, the runner does not start", () => {
    const r = run("ci-on", { STUB_FENCE_RC: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("The runner stays stopped");
    expect(r.calls).not.toContain(`${SHELL} systemctl start forgejo-runner.service`);
  });

  test("a failed start of the VM stops the command", () => {
    const r = run("ci-on", { STUB_STATUS: "Stopped", STUB_START_RC: "1" });
    expect(r.status).not.toBe(0);
    expect(r.calls.some((c) => c.startsWith("shell"))).toBe(false);
  });
});

describe("ci-off", () => {
  test("it stops the runner in the guest, waits, then stops the VM", () => {
    const r = run("ci-off");
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual(["list --quiet", "list --format {{.Status}} ci", `${SHELL} sh -s`, "stop ci"]);
    expect(r.stdin).toContain("systemctl stop forgejo-runner.service");
    // A plain stop: the unit's own time limit decides how long jobs get.
    expect(r.stdin).not.toMatch(/systemctl (kill|stop --no-block)|--force|kill -9/);
    expect(readFileSync(join(BIN, "ci-off"), "utf8")).not.toMatch(/limactl stop (-f|--force)/);
  });

  test("when the stop of the runner fails, the VM stays up", () => {
    const r = run("ci-off", { STUB_GUEST_RC: "1" });
    expect(r.status).not.toBe(0);
    expect(r.calls).not.toContain("stop ci");
  });

  test("with a stopped VM it does nothing and exits 0", () => {
    const r = run("ci-off", { STUB_STATUS: "Stopped" });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["list --quiet", "list --format {{.Status}} ci"]);
    expect(r.stdout).toContain("nothing to stop");
  });

  test("with no VM it does nothing and exits 0", () => {
    const r = run("ci-off", { STUB_NAMES: "" });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["list --quiet"]);
  });
});

describe("ci-status", () => {
  test("with a running VM it reads the guest once and changes nothing", () => {
    const r = run("ci-status");
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual(["list --quiet", "list --format {{.Status}} ci", `${SHELL} sh -s`]);
    expect(r.stdout).toContain("vm:      Running");
    for (const part of ["forgejo-ci-fence check", "systemctl is-active forgejo-runner.service", "docker ps"]) expect(r.stdin).toContain(part);
    expect(r.stdin).not.toMatch(/systemctl (start|stop|restart|enable)|docker (rm|kill|stop)|forgejo-ci-fence (up|down)/);
  });

  test("the guest part exits 1 only for an active runner with no rules", () => {
    // Run the guest script itself, with stub commands for the guest.
    const body = readFileSync(join(BIN, "ci-status"), "utf8");
    const guest = body.slice(body.indexOf("<<'GUEST'\n") + 10, body.lastIndexOf("\nGUEST"));
    const g = mkdtempSync(join(tmpdir(), "ci-guest-"));
    try {
      writeFileSync(join(g, "systemctl"), '#!/bin/sh\necho "$G_RUNNER"\n');
      writeFileSync(join(g, "docker"), '#!/bin/sh\nprintf "%s" "$G_JOBS"\n');
      writeFileSync(join(g, "fence"), '#!/bin/sh\nexit "$G_FENCE_RC"\n');
      for (const f of ["systemctl", "docker", "fence"]) chmodSync(join(g, f), 0o755);
      const script = guest.replace("/usr/local/sbin/forgejo-ci-fence", join(g, "fence"));
      const go = (env) => spawnSync("sh", ["-s"], { input: script, env: { PATH: `${g}:/usr/bin:/bin`, G_JOBS: "", ...env }, encoding: "utf8" });
      const ok = go({ G_RUNNER: "active", G_FENCE_RC: "0", G_JOBS: "job-a  Up 2 minutes\njob-b  Up 1 minute\n" });
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("fence:   ok");
      expect(ok.stdout).toContain("runner:  active");
      expect(ok.stdout).toContain("jobs:    2 container(s)");
      expect(go({ G_RUNNER: "active", G_FENCE_RC: "1" }).status).toBe(1);
      const idle = go({ G_RUNNER: "inactive", G_FENCE_RC: "1" });
      expect(idle.status).toBe(0);
      expect(idle.stdout).toContain("fence:   NOT in place");
      expect(idle.stdout).toContain("jobs:    none");
    } finally {
      rmSync(g, { recursive: true, force: true });
    }
  });

  test("with a stopped VM, and with no VM, it says so and exits 0", () => {
    const stopped = run("ci-status", { STUB_STATUS: "Stopped" });
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toContain("vm:      Stopped");
    expect(stopped.calls.some((c) => c.startsWith("shell"))).toBe(false);
    const none = run("ci-status", { STUB_NAMES: "" });
    expect(none.status).toBe(0);
    expect(none.stdout).toContain("not built");
  });
});
