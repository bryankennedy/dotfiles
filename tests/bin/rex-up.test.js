// INFRA-450: bin/bin/rex-up creates the default Rex sessions that are
// missing, on this machine and on each registered Rex host. These tests run
// the script with a stub in place of the rex command. The stub keeps its
// sessions and hosts in JSON files, and it records each call that changes
// something, so a test can show that a second run changes nothing.
// Host names here are examples, and addresses are from 192.0.2.0/24.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, read } from "../lib/repo.js";
import {
  hostPlan,
  list,
  missingLabels,
  parseArgs,
  registeredHosts,
  sessionLabels,
  uniqueMachines,
} from "../../bin/bin/rex-up";

const SCRIPT = join(ROOT, "bin/bin/rex-up");

// The stub rex. REX_STUB_DIR names its folder. state.json there holds what
// the test set: the hosts, the expected sessions and the machines that are
// down. The stub writes the sessions of each machine to a file of their own,
// because rex-up asks the machines at the same time.
const STUB = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.REX_STUB_DIR;
const readJson = (name, or) => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), "utf8")) : or);
const state = readJson("state.json");
let args = process.argv.slice(2);
let target = "local";
if (args[0] === "-S") { target = args[1]; args = args.slice(2); }
if (args[0] === "--timeout") args = args.slice(2);
args = args.filter((a) => a !== "--json");
const out = (v) => { console.log(JSON.stringify(v)); process.exit(0); };
const fail = (m) => { console.error("Error: " + m); process.exit(1); };
const call = (text) => appendFileSync(join(dir, "calls.log"), text + "\\n");
if (state.down.includes(target)) fail("could not reach " + target);
const cmd = args.join(" ");
const hosts = readJson("hosts.json", state.hosts);
if (cmd === "hosts list") out({ hosts: hosts.map((h) => ({ host: { label: h.label, endpoints: [h.endpoint] } })) });
if (args[0] === "hosts" && args[1] === "add") {
  hosts.push({ label: args[2], endpoint: args[3] });
  writeFileSync(join(dir, "hosts.json"), JSON.stringify(hosts));
  call(cmd); process.exit(0);
}
const file = "sessions-" + target + ".json";
const have = readJson(file, state.sessions[target] ?? []);
const expected = state.expected[target] ?? [];
const missing = expected.filter((l) => !have.includes(l));
if (cmd === "ls") out(have.map((label, i) => ({ session_id: "session:" + i, label })));
// Rex writes an empty Lua list as {}.
const lua = (a) => (a.length ? a : {});
if (cmd === "do bootstrap dry_run=true") out({ expected, missing: lua(missing), created: {} });
if (cmd === "do bootstrap") {
  writeFileSync(join(dir, file), JSON.stringify([...have, ...missing]));
  call(target + ": " + cmd);
  out({ expected, missing: lua(missing), created: lua(missing) });
}
fail("the stub does not know: " + cmd);
`;

let dir;
let fleetPath;

const readJson = (name, or) => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), "utf8")) : or);
const setState = (s) =>
  writeFileSync(join(dir, "state.json"), JSON.stringify({ hosts: [], sessions: {}, expected: {}, down: [], ...s }));
// What the stub holds now: { hosts, sessions: { machine: [labels] }, calls }.
const getState = () => {
  const state = readJson("state.json");
  const sessions = { ...state.sessions };
  for (const f of readdirSync(dir)) {
    const m = /^sessions-(.+)\.json$/.exec(f);
    if (m) sessions[m[1]] = readJson(f);
  }
  const calls = existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").sort() : [];
  return { hosts: readJson("hosts.json", state.hosts), sessions, calls };
};
const run = (...args) => {
  const r = spawnSync("bun", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, REX_UP_REX: join(dir, "rex"), REX_STUB_DIR: dir, REX_UP_FLEET: fleetPath },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rex-up-"));
  fleetPath = join(dir, "fleet.json");
  writeFileSync(join(dir, "rex"), STUB);
  chmodSync(join(dir, "rex"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const HOST = { label: "vm-a", endpoint: "ssh://user@192.0.2.10" };

describe("rex-up", () => {
  test("creates the sessions that are missing, here and on each host", () => {
    setState({
      hosts: [HOST],
      expected: { local: ["scratch"], "vm-a": ["agent", "ops"] },
      sessions: { "vm-a": ["ops"] },
    });
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("local: created scratch");
    expect(r.out).toContain("vm-a: created agent");
    expect(getState().sessions).toEqual({ local: ["scratch"], "vm-a": ["ops", "agent"] });
  });

  test("changes nothing on a second run", () => {
    setState({ hosts: [HOST], expected: { local: ["scratch"], "vm-a": ["agent", "ops"] } });
    expect(run().code).toBe(0);
    const after = getState();
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("local: ok (1 sessions)");
    expect(r.out).toContain("vm-a: ok (2 sessions)");
    expect(getState()).toEqual(after);
  });

  test("does not run the action when no session is missing", () => {
    setState({ expected: { local: ["scratch"] }, sessions: { local: ["scratch", "other"] } });
    expect(run().code).toBe(0);
    expect(getState().calls).toEqual([]);
  });

  test("changes nothing with --dry-run", () => {
    writeFileSync(fleetPath, JSON.stringify({ hosts: [HOST] }));
    setState({ expected: { local: ["scratch"] } });
    const before = getState();
    const r = run("--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("vm-a: would register the host");
    expect(r.out).toContain("local: would create scratch");
    expect(getState()).toEqual(before);
  });

  test("registers a host of fleet.json one time", () => {
    writeFileSync(fleetPath, JSON.stringify({ hosts: [HOST] }));
    setState({ expected: { "vm-a": ["ops"] } });
    expect(run().out).toContain("vm-a: registered the host");
    expect(getState().hosts).toEqual([HOST]);
    expect(getState().sessions["vm-a"]).toEqual(["ops"]);
    const calls = getState().calls.length;
    expect(run().out).not.toContain("registered");
    expect(getState().calls.length).toBe(calls);
  });

  test("leaves a registered host whose endpoint is different", () => {
    writeFileSync(fleetPath, JSON.stringify({ hosts: [{ ...HOST, endpoint: "ssh://user@192.0.2.99" }] }));
    setState({ hosts: [HOST] });
    const r = run();
    expect(r.err).toContain("vm-a: the registered endpoint is not the one in fleet.json");
    expect(getState().hosts).toEqual([HOST]);
  });

  test("does not read fleet.json with --no-hosts", () => {
    writeFileSync(fleetPath, JSON.stringify({ hosts: [HOST] }));
    setState({});
    expect(run("--no-hosts").code).toBe(0);
    expect(getState().hosts).toEqual([]);
  });

  test("goes on to the next machine when one cannot be reached, and exits 1", () => {
    setState({ hosts: [HOST], expected: { local: ["scratch"] }, down: ["vm-a"] });
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain("vm-a: failed: Error: could not reach vm-a");
    expect(getState().sessions.local).toEqual(["scratch"]);
  });

  test("uses only the machines that --only names", () => {
    setState({ hosts: [HOST], expected: { local: ["scratch"], "vm-a": ["ops"] } });
    const r = run("--only", "vm-a");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("local:");
    expect(getState().sessions).toEqual({ "vm-a": ["ops"] });
  });

  test("refuses a name that is not a registered host", () => {
    setState({});
    const r = run("--only", "nope");
    expect(r.code).toBe(2);
    expect(r.err).toContain("not a registered host: nope");
  });
});

describe("the pure parts", () => {
  test("list takes the {} that Rex writes for an empty list", () => {
    expect(list({})).toEqual([]);
    expect(list(undefined)).toEqual([]);
    expect(list(["a"])).toEqual(["a"]);
  });

  test("missingLabels keeps the expected order", () => {
    expect(missingLabels(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
    expect(missingLabels({}, ["b"])).toEqual([]);
  });

  test("sessionLabels reads a list and an object with a list", () => {
    expect(sessionLabels([{ label: "a" }])).toEqual(["a"]);
    expect(sessionLabels({ sessions: [{ label: "b" }] })).toEqual(["b"]);
    expect(sessionLabels({})).toEqual([]);
  });

  test("registeredHosts reads the labels and the endpoints", () => {
    const json = { hosts: [{ host: { label: "vm-a", endpoints: ["ssh://user@192.0.2.10"] } }] };
    expect(registeredHosts(json)).toEqual([{ label: "vm-a", endpoints: ["ssh://user@192.0.2.10"] }]);
    expect(registeredHosts({})).toEqual([]);
  });

  test("hostPlan compares labels without case", () => {
    const registered = [{ label: "VM-A", endpoints: [HOST.endpoint] }];
    expect(hostPlan({ hosts: [HOST] }, registered)).toEqual({ add: [], differ: [] });
  });

  // The Rex app registers a host that the owner adds there, with the name
  // that the owner gave it. That host must not get a second entry.
  test("hostPlan takes a host as registered when Rex has its endpoint under another label", () => {
    const registered = [{ label: "my-name", endpoints: [HOST.endpoint] }];
    expect(hostPlan({ hosts: [HOST] }, registered)).toEqual({ add: [], differ: [] });
  });

  test("hostPlan reports a label that Rex has with another endpoint", () => {
    const registered = [{ label: "vm-a", endpoints: ["ssh://user@192.0.2.99"] }];
    expect(hostPlan({ hosts: [HOST] }, registered)).toEqual({ add: [], differ: ["vm-a"] });
  });

  test("uniqueMachines keeps the first of two hosts with one endpoint", () => {
    const registered = [
      { label: "my-name", endpoints: [HOST.endpoint] },
      { label: "vm-a", endpoints: [HOST.endpoint] },
      { label: "vm-b", endpoints: ["ssh://user@192.0.2.11"] },
      { label: "no-endpoint", endpoints: [] },
    ];
    expect(uniqueMachines(registered).map((h) => h.label)).toEqual(["my-name", "vm-b", "no-endpoint"]);
  });

  test("hostPlan refuses a host with no endpoint", () => {
    expect(() => hostPlan({ hosts: [{ label: "vm-a" }] }, [])).toThrow("needs a `label` and an `endpoint`");
  });

  test("parseArgs refuses a flag that it does not know", () => {
    expect(() => parseArgs(["--prune"])).toThrow("unknown argument --prune");
    expect(parseArgs(["--only", "a, b", "--dry-run"])).toEqual({
      dryRun: true,
      only: ["a", "b"],
      hosts: true,
      help: false,
    });
  });
});

describe("the repository holds no host of the fleet", () => {
  // The list of hosts and the session list of each host are private. They
  // come from fleet.json and sessions.json, which are not tracked here.
  test("rex-up and init.lua name no endpoint", () => {
    for (const file of ["bin/bin/rex-up", "rex/.config/rex/init.lua"]) {
      const text = read(join(ROOT, file));
      expect(text).not.toMatch(/\.ts\.net|\.exe\.xyz/);
      expect(text.match(/ssh:\/\/[^\s"`]+/g) ?? []).toEqual(
        file === "bin/bin/rex-up" ? ["ssh://user@host"] : [],
      );
    }
  });

  test("init.lua defines the bootstrap action that rex-up runs", () => {
    const lua = read(join(ROOT, "rex/.config/rex/init.lua"));
    expect(lua).toMatch(/name = "bootstrap"/);
    expect(lua).toMatch(/dry_run = "boolean\?"/);
    expect(read(SCRIPT)).toContain('"do", "bootstrap", "dry_run=true"');
  });
});
