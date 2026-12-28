// bin/bin/rexgrep searches the text of every Rex pane. These tests run the
// script with a stub in place of the rex command, and a stub in place of fzf.
// The stub refuses a pane when the call does not name its session, as Rex
// 1.0.1 does inside a pane. It records each call, so a test can show that a
// search only reads.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT } from "../lib/repo.js";

const SCRIPT = join(ROOT, "bin/bin/rexgrep");
const NODE_DIR = dirname(Bun.which("node") ?? "/usr/bin/node");

const REX = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = process.env.STUB_DIR;
const { sessions, down, remoteControl } = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
const argv = process.argv.slice(2);
if (argv.shift() !== "--autostart=false") throw new Error("a search must not start a server");
argv.splice(0, 2); // --timeout 30s
appendFileSync(join(dir, "calls.log"), argv.join(" ") + "\\n");
const fail = (m, code = 3) => { console.error("Error: " + m + "\\n\\nUsage:"); process.exit(code); };
const out = (v) => console.log(JSON.stringify(v));
const opt = (name) => argv[argv.indexOf(name) + 1];
if (down) fail("no Rex server is running", 4);
if (argv[0] === "-C") argv.splice(0, 2);
const cmd = argv.slice(0, 2).join(" ");
const session = (id) => sessions.find((s) => s.id === id) ?? fail("session not found");
const block = () => session(opt("-s")).blocks.find((b) => argv.includes(b.id)) ?? fail("block target not found");
if (cmd === "session ls") out({ sessions: sessions.map((s) => ({ session_id: s.id, label: s.label })) });
else if (cmd === "session inspect") out({ windows: session(argv[2]).blocks.map((b) => ({ window_id: "w-" + b.id, label: "tab-" + b.id })) });
else if (cmd === "block ls") {
  if (session(opt("-s")).broken) fail("list failed");
  out({ blocks: session(opt("-s")).blocks.map((b) => ({ block_id: b.id, label: "shell", window_id: "w-" + b.id, owner: "client:app", creator_name: b.creator ?? "com.superlogical.terminal" })) });
} else if (cmd === "block call") { block(); out({ foreground: { cwd: "/work" } }); }
else if (cmd === "block focus") block();
else if (cmd === "do session.select") { if (!remoteControl) fail("Remote Control is off"); }
else if (argv[0] === "capture") block().text === null ? fail("capture failed") : console.log(block().text);
else fail("the stub does not know: " + argv.join(" "));
`;

// Picks the item that FZF_PICK names. "esc" stands for the Esc key.
const FZF = `#!/usr/bin/env node
const items = require("node:fs").readFileSync(0, "utf8").split("\\0");
if (process.env.FZF_PICK === "esc") process.exit(130);
console.log(items.find((i) => i.includes(process.env.FZF_PICK)));
`;

let dir;
let n = 0;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rexgrep-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TWO = [
  { id: "s1", label: "one", blocks: [{ id: "b1", text: "the query Needle" }, { id: "b2", text: "a needle\nhay" }] },
  { id: "s2", label: "two", blocks: [{ id: "b3", text: "--flag a.b*c\n1 needle\n2 needle\n3 needle" }] },
];

function run(args, { sessions = TWO, down = false, remoteControl = true, stubs = { rex: REX, fzf: FZF }, env = {} } = {}) {
  const c = join(dir, String(n++));
  mkdirSync(join(c, "bin"), { recursive: true });
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(c, "bin", name), body);
    chmodSync(join(c, "bin", name), 0o755);
  }
  writeFileSync(join(c, "state.json"), JSON.stringify({ sessions, down, remoteControl }));
  const r = spawnSync(join(NODE_DIR, "node"), [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: `${join(c, "bin")}:/usr/bin:/bin:${env.NO_NODE ? "" : NODE_DIR}`, HOME: c, STUB_DIR: c, REX_BLOCK: "b1", ...env },
  });
  const log = join(c, "calls.log");
  return { ...r, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

describe("search", () => {
  test("finds a match in each session, and skips the current pane", () => {
    const r = run(["NEEDLE"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("== one > tab 2 (tab-b2) > shell  /work  b2\na needle\n");
    expect(r.stdout).toContain("== two > tab 1 (tab-b3) > shell  /work  b3\n");
    expect(r.stdout).not.toContain("the query");
  });

  test("only reads", () => {
    const read = /^(session ls|session inspect|block ls|block call .* process$|capture) ?/;
    expect(run(["needle"]).calls.filter((c) => !read.test(c))).toEqual([]);
  });

  test("-c includes the current pane", () => {
    expect(run(["-c", "query"]).stdout).toContain("the query Needle");
  });

  test("-s matches the case", () => {
    expect(run(["-s", "NEEDLE"]).status).toBe(1);
    expect(run(["-s", "needle"]).status).toBe(0);
  });

  test("-n keeps the last matches and gives the total", () => {
    const r = run(["-n", "2", "needle"]);
    expect(r.stdout).toContain("(last 2 of 3 matches)\n2 needle\n3 needle\n");
    expect(r.stdout).not.toContain("1 needle");
  });

  test("a query is literal, and -E makes it a regular expression", () => {
    expect(run(["a.b*c"]).status).toBe(0);
    expect(run(["n..dle"]).status).toBe(1);
    expect(run(["-E", "^\\d n..dle$"]).status).toBe(0);
  });

  test("-- lets the query start with a dash", () => {
    expect(run(["--", "--flag"]).stdout).toContain("--flag a.b*c");
  });

  test("control characters do not reach the terminal", () => {
    const sessions = [{ id: "s1", label: "o\x1b[31mne", blocks: [{ id: "b2", text: "x\x1b]0;needle" }] }];
    expect(run(["needle"], { sessions }).stdout).not.toContain("\x1b");
  });
});

describe("exit status and errors", () => {
  test("1 and a message on no match", () => {
    const r = run(["absent"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("rexgrep: no matches\n");
  });

  const broken = [{ id: "s1", label: "one", blocks: [{ id: "b2", text: null }, { id: "b4", text: "needle" }] }];
  test("a pane that cannot be read gives a warning, and the search continues", () => {
    const r = run(["needle"], { sessions: broken });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("b2: capture failed");
  });

  test("no match is an error when a pane or a session could not be read", () => {
    for (const sessions of [broken, [...TWO, { id: "s3", label: "three", broken: true, blocks: [] }]]) {
      const r = run(["absent"], { sessions });
      expect(r.status).toBe(2);
      expect(r.stderr).not.toContain("no matches");
      expect(r.stderr).toContain("not complete");
    }
  });

  test("2 when the server is down or rex is missing", () => {
    const down = run(["needle"], { down: true });
    expect([down.status, down.stderr]).toEqual([2, "rexgrep: no Rex server is running\n"]);
    const missing = run(["needle"], { stubs: {}, env: { NO_NODE: "1" } });
    expect([missing.status, missing.stderr]).toEqual([2, "rexgrep: no rex command on PATH or in the Rex app\n"]);
  });

  test("2 on a bad command line", () => {
    for (const args of [[], [""], ["a", "b"], ["-n", "0", "a"], ["-E", "("], ["-E", "[[:digit:]]"], ["--nope", "a"]]) {
      expect(run(args).status, args.join(" ")).toBe(2);
    }
  });

  test("--help gives the two limits of the search", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("other machines");
    expect(r.stdout).toContain("Claude Code transcripts");
  });
});

describe("-j", () => {
  test("focuses the pane, then shows its session and tab in the app of the current pane", () => {
    const r = run(["-j", "needle"], { env: { FZF_PICK: "b3" } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.slice(-2)).toEqual([
      "block focus -s s2 b3",
      "-C client:app do session.select session_id=s2 window_id=w-b3",
    ]);
  });

  test("changes nothing on Esc", () => {
    const r = run(["-j", "needle"], { env: { FZF_PICK: "esc" } });
    expect(r.status).toBe(0);
    expect(r.calls.join("\n")).not.toContain("focus");
  });

  test("2 and the message of the app when it refuses", () => {
    const r = run(["-j", "needle"], { env: { FZF_PICK: "b3" }, remoteControl: false });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Remote Control is off");
  });
});
