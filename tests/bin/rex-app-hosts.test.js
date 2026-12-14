// bin/bin/rex-app-hosts adds each registered Rex host to the host list of
// the Rex app. These tests run the script with stubs in place of the rex,
// defaults, ps and open commands. The stub of defaults keeps the stored value
// in a file, so a test can show what the script wrote, and that a second run
// writes nothing.
// Host names and ids here are examples, and addresses are from 192.0.2.0/24.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, read } from "../lib/repo.js";
import {
  DOMAIN,
  KEY,
  appId,
  appRuns,
  parseArgs,
  parseStore,
  plan,
  plistValue,
  record,
  registeredHosts,
} from "../../bin/bin/rex-app-hosts";

const SCRIPT = join(ROOT, "bin/bin/rex-app-hosts");
const APP = "/Applications/Rex.app/Contents/MacOS/Rex";
const SERVER = "/Users/x/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex";

const VM_A = { id: "host:00000000-0000-4000-8000-00000000000a", label: "vm-a", endpoints: ["ssh://user@192.0.2.10"] };
const VM_B = { id: "host:00000000-0000-4000-8000-00000000000b", label: "vm-b", endpoints: ["ssh://user@192.0.2.11"] };
// A record as the app writes it for a host that the owner added by hand.
const BY_HAND = {
  acceptsAnonymousClients: false,
  icon: "cloud",
  id: "11111111-1111-4111-8111-11111111111A",
  lastHostID: "22222222-2222-4222-8222-222222222222",
  lastInstanceID: "33333333-3333-4333-8333-333333333333",
  locators: ["ssh://user@192.0.2.10"],
  name: "my-name",
};
const base64 = (v) => Buffer.from(JSON.stringify(v), "utf8").toString("base64");

// The stub commands. STUB_DIR names their folder.
const STUB_HEAD = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.STUB_DIR;
const args = process.argv.slice(2);
const call = (text) => appendFileSync(join(dir, "calls.log"), text + "\\n");
`;
const STUBS = {
  // hosts.json holds the output of \`rex hosts list --json\`. A host whose
  // label is in down.json does not answer.
  rex: `
if (args[0] === "hosts") { console.log(readFileSync(join(dir, "hosts.json"), "utf8")); process.exit(0); }
if (args[0] === "-S" && args.slice(2).join(" ") === "--timeout 30s api call server.status") {
  const down = existsSync(join(dir, "down.json")) ? JSON.parse(readFileSync(join(dir, "down.json"), "utf8")) : [];
  if (down.includes(args[1])) { console.error("ssh: no route to " + args[1]); process.exit(1); }
  console.log(JSON.stringify({ host_id: "hid-" + args[1], instance_id: "iid-" + args[1], pid: 1 }));
  process.exit(0);
}
console.error("stub rex: " + args.join(" ")); process.exit(64);
`,
  // store.b64 holds the data value of the key. No file: the key is not set.
  defaults: `
const store = join(dir, "store.b64");
if (args[0] === "export") {
  const data = existsSync(store) ? "<key>${KEY}</key>\\n<data>\\n" + readFileSync(store, "utf8") + "\\n</data>" : "";
  console.log('<?xml version="1.0"?><plist version="1.0"><dict>' + data + "</dict></plist>");
  process.exit(0);
}
if (args[0] === "write" && args[1] === "${DOMAIN}" && args[2] === "${KEY}" && args[3] === "-data") {
  if (existsSync(join(dir, "app-running"))) { console.error("stub defaults: the app runs"); process.exit(70); }
  writeFileSync(store, Buffer.from(args[4], "hex").toString("base64"));
  call("defaults write");
  process.exit(0);
}
console.error("stub defaults: " + args.join(" ")); process.exit(64);
`,
  // The app runs while app-running is there. quit-after holds the number of
  // calls that still see the app: the owner quits it after that many.
  ps: `
const flag = join(dir, "app-running");
const left = join(dir, "quit-after");
if (existsSync(flag) && existsSync(left)) {
  const n = Number(readFileSync(left, "utf8"));
  if (n <= 0) rmSync(flag); else writeFileSync(left, String(n - 1));
}
console.log(["/sbin/launchd", "${SERVER}", existsSync(flag) ? "${APP}" : "/bin/zsh"].join("\\n"));
`,
  open: `
call("open " + args.join(" "));
`,
};

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rex-app-hosts-"));
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(dir, name), STUB_HEAD + body);
    chmodSync(join(dir, name), 0o755);
  }
  setHosts([VM_A, VM_B]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const setHosts = (hosts) =>
  writeFileSync(join(dir, "hosts.json"), JSON.stringify({ hosts: hosts.map((host) => ({ host, from: "home" })) }));
const setStore = (value) => writeFileSync(join(dir, "store.b64"), base64(value));
const store = () => JSON.parse(Buffer.from(readFileSync(join(dir, "store.b64"), "utf8"), "base64").toString("utf8"));
const calls = () =>
  existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n") : [];
const run = (...args) => {
  const r = spawnSync("bun", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      STUB_DIR: dir,
      REX_UP_REX: join(dir, "rex"),
      REX_APP_HOSTS_DEFAULTS: join(dir, "defaults"),
      REX_APP_HOSTS_PS: join(dir, "ps"),
      REX_APP_HOSTS_OPEN: join(dir, "open"),
      REX_APP_HOSTS_BACKUP: join(dir, "backup.json"),
      REX_APP_HOSTS_WAIT: "20",
    },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

describe("rex-app-hosts", () => {
  test("adds each host that the app does not have, with the id of the host", () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(store()).toEqual({
      formatVersion: 1,
      records: [
        {
          acceptsAnonymousClients: false,
          icon: "cloud",
          id: "00000000-0000-4000-8000-00000000000A",
          lastHostID: "hid-vm-a",
          lastInstanceID: "iid-vm-a",
          locators: ["ssh://user@192.0.2.10"],
          name: "vm-a",
        },
        {
          acceptsAnonymousClients: false,
          icon: "cloud",
          id: "00000000-0000-4000-8000-00000000000B",
          lastHostID: "hid-vm-b",
          lastInstanceID: "iid-vm-b",
          locators: ["ssh://user@192.0.2.11"],
          name: "vm-b",
        },
      ],
    });
    expect(calls()).toEqual(["defaults write", "open -a Rex"]);
  });

  test("a second run writes nothing", () => {
    expect(run().code).toBe(0);
    const before = readFileSync(join(dir, "store.b64"), "utf8");
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("the app has each host (2 in its list)");
    expect(readFileSync(join(dir, "store.b64"), "utf8")).toBe(before);
    expect(calls()).toEqual(["defaults write", "open -a Rex"]);
  });

  test("keeps a record of the app as it is, and does not add its host again", () => {
    setStore({ formatVersion: 1, records: [BY_HAND] });
    expect(run().code).toBe(0);
    const { records } = store();
    expect(records[0]).toEqual(BY_HAND);
    expect(records.map((r) => r.name)).toEqual(["my-name", "vm-b"]);
  });

  test("saves the list from before the change, readable by the owner only", () => {
    setStore({ formatVersion: 1, records: [BY_HAND] });
    expect(run().code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "backup.json"), "utf8"))).toEqual({ formatVersion: 1, records: [BY_HAND] });
    expect(statSync(join(dir, "backup.json")).mode & 0o777).toBe(0o600);
  });

  test("changes nothing with --dry-run", () => {
    const r = run("--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("+ vm-a: would add the host to the app");
    expect(existsSync(join(dir, "store.b64"))).toBe(false);
    expect(calls()).toEqual([]);
  });

  test("prints the records with --dry-run --json", () => {
    const r = run("--dry-run", "--json");
    expect(JSON.parse(r.out).map((x) => x.name)).toEqual(["vm-a", "vm-b"]);
  });

  test("leaves a host that does not answer for a later run, and exits 1", () => {
    writeFileSync(join(dir, "down.json"), JSON.stringify(["vm-b"]));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain("! vm-b: not added, because it did not answer");
    expect(store().records.map((x) => x.name)).toEqual(["vm-a"]);
  });

  test("refuses a stored format that it does not know, and writes nothing", () => {
    setStore({ formatVersion: 2, records: [] });
    const before = readFileSync(join(dir, "store.b64"), "utf8");
    const r = run();
    expect(r.code).toBe(2);
    expect(r.err).toContain("format version 2");
    expect(readFileSync(join(dir, "store.b64"), "utf8")).toBe(before);
    expect(calls()).toEqual([]);
  });

  test("with --no-wait, stops with exit 3 while the app runs", () => {
    writeFileSync(join(dir, "app-running"), "");
    const r = run("--no-wait");
    expect(r.code).toBe(3);
    expect(existsSync(join(dir, "store.b64"))).toBe(false);
    expect(calls()).toEqual([]);
  });

  test("waits for the owner to quit the app, then writes and opens the app", () => {
    writeFileSync(join(dir, "app-running"), "");
    writeFileSync(join(dir, "quit-after"), "2");
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("quit the Rex app now");
    expect(store().records.map((x) => x.name)).toEqual(["vm-a", "vm-b"]);
    expect(calls()).toEqual(["defaults write", "open -a Rex"]);
  });

  test("does not open the app with --no-open", () => {
    expect(run("--no-open").code).toBe(0);
    expect(calls()).toEqual(["defaults write"]);
  });
});

describe("the pure parts", () => {
  test("appId gives the uuid of the host in upper case", () => {
    expect(appId("host:11111111-1111-4111-8111-11111111111a")).toBe("11111111-1111-4111-8111-11111111111A");
    expect(appId("something-else", () => "aaaa")).toBe("AAAA");
    expect(appId(undefined, () => "bbbb")).toBe("BBBB");
  });

  test("plan finds a host of the app by its id, without case", () => {
    const stored = { formatVersion: 1, records: [{ ...BY_HAND, id: "00000000-0000-4000-8000-00000000000A", locators: [] }] };
    expect(plan([VM_A, VM_B], stored).add.map((h) => h.label)).toEqual(["vm-b"]);
  });

  test("plan gives one record for two hosts with one address", () => {
    const twin = { ...VM_A, id: "host:00000000-0000-4000-8000-00000000000c", label: "twin" };
    expect(plan([VM_A, twin], { formatVersion: 1, records: [] }).add.map((h) => h.label)).toEqual(["vm-a"]);
  });

  test("plan skips a host with no address that the app takes", () => {
    const local = { id: "host:x", label: "sock", endpoints: ["unix:///tmp/rex.sock"] };
    expect(plan([local], { formatVersion: 1, records: [] })).toEqual({
      add: [],
      skip: [{ label: "sock", why: "it has no ssh, http or https address" }],
    });
  });

  test("record has the fields of a record that the app wrote", () => {
    const made = record(VM_A, { host_id: "h", instance_id: "i" });
    expect(Object.keys(made).sort()).toEqual(Object.keys(BY_HAND).sort());
  });

  test("parseStore gives an empty list when the key is not set", () => {
    expect(parseStore(null)).toEqual({ formatVersion: 1, records: [] });
  });

  test("parseStore reads the base64 that defaults export prints over several lines", () => {
    const text = base64({ formatVersion: 1, records: [BY_HAND] });
    const wrapped = `\n\t${text.slice(0, 20)}\n\t${text.slice(20)}\n\t`;
    expect(parseStore(wrapped).records).toEqual([BY_HAND]);
  });

  test("parseStore refuses a value that is not the known format", () => {
    expect(() => parseStore(base64([]))).toThrow("is not an object");
    expect(() => parseStore(base64({ formatVersion: 1 }))).toThrow("has no list of records");
    expect(() => parseStore(base64({ records: [] }))).toThrow("format version");
  });

  test("plistValue reads the data value of the key", () => {
    const xml = `<dict><key>Other</key><data>AAAA</data><key>${KEY}</key>\n<data>\nBBBB\n</data></dict>`;
    expect(plistValue(xml, KEY, "data").trim()).toBe("BBBB");
    expect(plistValue("<dict></dict>", KEY, "data")).toBe(null);
  });

  test("appRuns sees the app, and not the Rex server", () => {
    expect(appRuns(`/sbin/launchd\n${APP}\n`)).toBe(true);
    expect(appRuns(`/sbin/launchd\n${SERVER}\n`)).toBe(false);
  });

  test("registeredHosts reads the id, the label and the endpoints", () => {
    expect(registeredHosts({ hosts: [{ host: VM_A, from: "home" }] })).toEqual([VM_A]);
    expect(registeredHosts({})).toEqual([]);
  });

  test("parseArgs refuses a flag that it does not know", () => {
    expect(() => parseArgs(["--remove"])).toThrow("unknown argument --remove");
    expect(() => parseArgs(["--json"])).toThrow("--json needs --dry-run");
    expect(parseArgs(["--no-wait", "--no-open"])).toEqual({
      dryRun: false,
      json: false,
      wait: false,
      open: false,
      help: false,
    });
  });
});

describe("the repository holds no host of the fleet", () => {
  test("rex-app-hosts names no endpoint", () => {
    const text = read(SCRIPT);
    expect(text).not.toMatch(/\.ts\.net|\.exe\.xyz/);
    expect(text.match(/(ssh|https?):\/\/[^\s"`|)]+/g) ?? []).toEqual([]);
  });

  test("the script only adds: it has no path that removes a record", () => {
    const text = read(SCRIPT);
    expect(text).not.toMatch(/defaults", \["delete"/);
    expect(text).toContain("records: [...store.records, ...fresh]");
  });
});
