// INFRA-471: bin/bin/agent-notify sends a phone push through ntfy when Claude
// Code or Codex needs the owner or ends a turn. These tests use a throwaway
// $HOME and a local HTTP server in place of ntfy, so no test reaches the
// network. Topics here are examples.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, read } from "../lib/repo.js";
import {
  buildPayload,
  CLAUDE_NEEDS_YOU,
  contextLine,
  fromHook,
  hookCommand,
  isMuted,
  loadConfig,
  mergeClaude,
  mergeCodex,
  parseArgs,
  parseEnvFile,
  send,
  stableRuntime,
  truncate,
  validTopic,
  writeConfig,
} from "../../bin/bin/agent-notify";

const SCRIPT = join(ROOT, "bin/bin/agent-notify");
const TOPIC = "agent-test-topic-0123456789";

let home, env;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agent-notify-"));
  env = { HOME: home, PATH: process.env.PATH };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = (args, input = "", extra = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...env, ...extra }, input, encoding: "utf8" });

describe("hook events", () => {
  test("a Claude permission prompt is a high-priority 'needs you' push", () => {
    const n = fromHook("claude", {
      hook_event_name: "Notification",
      notification_type: "permission_prompt",
      message: "Claude needs your permission to use Bash",
      cwd: "/home/u/src/repo",
      session_id: "abcd1234",
    });
    expect(n).toMatchObject({ agent: "Claude", title: "needs you", priority: 4, message: "Claude needs your permission to use Bash" });
    expect(n.cwd).toBe("/home/u/src/repo");
  });

  test("each Claude type that waits for the owner maps, and no other type does", () => {
    for (const t of CLAUDE_NEEDS_YOU) expect(fromHook("claude", { hook_event_name: "Notification", notification_type: t })).not.toBeNull();
    for (const t of ["idle_prompt", "auth_success", "elicitation_complete", "agent_completed", undefined])
      expect(fromHook("claude", { hook_event_name: "Notification", notification_type: t })).toBeNull();
  });

  test("a Claude Stop is a normal-priority 'finished' push with the last message", () => {
    const n = fromHook("claude", { hook_event_name: "Stop", last_assistant_message: "All tests pass." });
    expect(n).toMatchObject({ title: "finished", priority: 3, message: "All tests pass." });
  });

  test("subagent and other events send nothing", () => {
    for (const ev of ["SubagentStop", "SessionStart", "PreToolUse", "PermissionRequest"])
      expect(fromHook("claude", { hook_event_name: ev })).toBeNull();
    for (const ev of ["SubagentStop", "SessionStart", "Notification"]) expect(fromHook("codex", { hook_event_name: ev })).toBeNull();
    expect(fromHook("other", { hook_event_name: "Stop" })).toBeNull();
    expect(fromHook("claude", null)).toBeNull();
  });

  test("a Codex approval names the tool but never sends the command, and a Codex Stop is 'finished'", () => {
    const n = fromHook("codex", { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: ["curl", "-H", "x"] } });
    expect(n).toMatchObject({ agent: "Codex", title: "needs you", priority: 4, message: "approve Bash" });
    const d = fromHook("codex", { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "rm x", description: "Remove x" } });
    expect(d.message).toBe("Remove x");
    expect(fromHook("codex", { hook_event_name: "Stop", last_assistant_message: "Done" })).toMatchObject({ title: "finished", message: "Done" });
  });
});

describe("message shape", () => {
  test("the message starts with host, repo and a short session id", () => {
    expect(contextLine({ host: "vm1", cwd: "/home/u/src/dotfiles-INFRA-1", session: "abcdef99" })).toBe("vm1 · dotfiles-INFRA-1 · abcd");
    const p = buildPayload({ topic: TOPIC, agent: "Claude", title: "finished", message: "ok", host: "vm1", cwd: "/r/repo" });
    expect(p).toEqual({ topic: TOPIC, title: "Claude finished", message: "vm1 · repo\nok", priority: 3 });
  });

  test("a long message is cut to a phone-sized line, and the priority stays in 1-5", () => {
    const p = buildPayload({ topic: TOPIC, message: "word\n\n".repeat(200), priority: 9, tags: "a, b" });
    expect(p.message.length).toBeLessThanOrEqual(240);
    expect(p.message.endsWith("…")).toBe(true);
    expect(p.message).not.toContain("\n");
    expect(p.priority).toBe(5);
    expect(p.tags).toEqual(["a", "b"]);
    expect(truncate("  a   b ", 10)).toBe("a b");
  });
});

describe("configuration", () => {
  test("the environment wins over the file, and the server defaults to ntfy.sh", () => {
    expect(parseEnvFile("# c\nNTFY_TOPIC='x'\nexport NTFY_URL=https://n.example/\n\nbad line")).toEqual({
      NTFY_TOPIC: "x",
      NTFY_URL: "https://n.example/",
    });
    writeConfig(TOPIC, env);
    expect(loadConfig(env)).toEqual({ url: "https://ntfy.sh", topic: TOPIC, token: "" });
    expect(loadConfig({ ...env, NTFY_TOPIC: "other", NTFY_URL: "https://n.example/" })).toMatchObject({ topic: "other", url: "https://n.example" });
  });

  test("the config file is mode 600 and a second setup keeps its other settings", () => {
    const file = writeConfig("first", env);
    writeFileSync(file, readFileSync(file, "utf8").replace("https://ntfy.sh", "https://n.example"));
    writeConfig(TOPIC, env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadConfig(env)).toMatchObject({ topic: TOPIC, url: "https://n.example" });
  });

  test("the mute switch is an env var or a file", () => {
    expect(isMuted(env)).toBe(false);
    expect(isMuted({ ...env, AGENT_NOTIFY_MUTE: "1" })).toBe(true);
    expect(isMuted({ ...env, AGENT_NOTIFY_MUTE: "0" })).toBe(false);
    expect(run(["--mute"]).status).toBe(0);
    expect(isMuted(env)).toBe(true);
    expect(run(["--unmute"]).status).toBe(0);
    expect(isMuted(env)).toBe(false);
  });

  test("a topic is 1 to 64 safe characters, and --new-topic makes one", () => {
    expect(validTopic(TOPIC)).toBe(true);
    for (const bad of ["", "a b", "a/b", "x".repeat(65), undefined]) expect(validTopic(bad)).toBe(false);
    const r = run(["--new-topic"]);
    expect(validTopic(r.stdout.trim())).toBe(true);
    expect(r.stdout.trim()).not.toBe(run(["--new-topic"]).stdout.trim());
  });

  test("--status does not print the topic", () => {
    writeConfig(TOPIC, env);
    const r = run(["--status"]);
    expect(r.stdout).toContain("topic:   set");
    expect(r.stdout).not.toContain(TOPIC);
  });
});

describe("sending", () => {
  const fakeFetch = (calls, status = 200) => async (url, init) => {
    calls.push({ url, init });
    return { status };
  };

  test("posts the JSON body to the server with a timeout", async () => {
    writeConfig(TOPIC, env);
    const calls = [];
    const r = await send({ agent: "Claude", title: "finished", message: "ok", cwd: "/r/repo", host: "h" }, env, fakeFetch(calls));
    expect(r).toBe(200);
    expect(calls[0].url).toBe("https://ntfy.sh");
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ topic: TOPIC, title: "Claude finished", message: "h · repo\nok" });
    expect(calls[0].init.signal).toBeDefined();
    expect(calls[0].init.headers.Authorization).toBeUndefined();
  });

  test("sends nothing with no topic or when muted, and a network error does not throw", async () => {
    const calls = [];
    expect(await send({ title: "x" }, env, fakeFetch(calls))).toBe("no topic");
    writeConfig(TOPIC, env);
    expect(await send({ title: "x" }, { ...env, AGENT_NOTIFY_MUTE: "1" }, fakeFetch(calls))).toBe("muted");
    expect(calls).toHaveLength(0);
    const r = await send({ title: "x" }, env, async () => {
      throw new TypeError("fetch failed");
    });
    expect(r).toBe("TypeError");
  });

  test("a hook exits 0 at once and writes nothing to stdout, also on bad input", () => {
    for (const input of ["not json", "", '{"hook_event_name":"Stop"}']) {
      for (const agent of ["claude", "codex"]) {
        const r = run(["--hook", agent], input);
        expect(r.status).toBe(0);
        expect(r.stdout).toBe("");
      }
    }
    expect(run(["title", "msg"]).status).toBe(0);
  });

  test("a hook posts from a detached child to the configured server", async () => {
    const got = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        got.push(await req.json());
        return new Response("{}");
      },
    });
    try {
      writeConfig(TOPIC, env);
      const input = JSON.stringify({ hook_event_name: "Stop", cwd: "/w/dotfiles-X", session_id: "beef0000", last_assistant_message: "Done." });
      const child = spawn(process.execPath, [SCRIPT, "--hook", "claude"], {
        env: { ...env, NTFY_URL: `http://127.0.0.1:${server.port}`, AGENT_NOTIFY_HOST: "testhost" },
      });
      child.stdin.end(input);
      const code = await new Promise((r) => child.on("exit", r));
      expect(code).toBe(0);
      for (let i = 0; i < 50 && !got.length; i++) await Bun.sleep(100);
      expect(got[0]).toEqual({ topic: TOPIC, title: "Claude finished", message: "testhost · dotfiles-X · beef\nDone.", priority: 3, tags: ["white_check_mark"] });
    } finally {
      server.stop(true);
    }
  });
});

describe("hook install", () => {
  const CMD = hookCommand("/usr/bin/bun", "/h/bin/agent-notify", "claude");

  test("the Claude merge adds Notification and Stop, keeps other hooks, and runs twice the same", () => {
    const start = {
      model: "x",
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "rex start" }] }],
        Stop: [{ hooks: [{ type: "command", command: "my-agent-notify-wrapper --loud" }] }],
      },
    };
    const once = mergeClaude(start, CMD);
    expect(mergeClaude(once, CMD)).toEqual(once);
    expect(once.model).toBe("x");
    expect(once.hooks.SessionStart).toEqual(start.hooks.SessionStart);
    expect(once.hooks.Notification).toEqual([{ matcher: CLAUDE_NEEDS_YOU.join("|"), hooks: [{ type: "command", command: CMD, timeout: 10 }] }]);
    // A user hook that only contains the name stays.
    expect(once.hooks.Stop.map((g) => g.hooks[0].command)).toEqual(["my-agent-notify-wrapper --loud", CMD]);
    expect(once.hooks.SubagentStop).toBeUndefined();
  });

  test("the Codex merge adds PermissionRequest and Stop and keeps the Rex hook", () => {
    const start = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "rex x" }] }], Stop: [{ hooks: [{ type: "command", command: "other" }] }] } };
    const once = mergeCodex(start, CMD);
    expect(mergeCodex(once, CMD)).toEqual(once);
    expect(once.hooks.SessionStart).toEqual(start.hooks.SessionStart);
    expect(once.hooks.Stop.map((g) => g.hooks[0].command)).toEqual(["other", CMD]);
    expect(once.hooks.PermissionRequest).toHaveLength(1);
  });

  test("--install-hooks writes both files, skips Codex when it is absent, and leaves bad JSON alone", () => {
    expect(run(["--install-hooks"]).stdout).toContain("no ~/.codex");
    mkdirSync(join(home, ".codex"));
    expect(run(["--install-hooks"]).status).toBe(0);
    const claude = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8"));
    const codex = JSON.parse(readFileSync(join(home, ".codex/hooks.json"), "utf8"));
    expect(claude.hooks.Stop[0].hooks[0].command).toContain(`"${join(home, "bin/agent-notify")}" --hook claude`);
    expect(codex.hooks.Stop[0].hooks[0].command).toContain("--hook codex");
    writeFileSync(join(home, ".codex/hooks.json"), "{ broken");
    const r = run(["--install-hooks"]);
    expect(r.status).toBe(1);
    expect(readFileSync(join(home, ".codex/hooks.json"), "utf8")).toBe("{ broken");
  });

  test("a hook names a runtime path that survives an upgrade when one exists", () => {
    expect(stableRuntime("/h", (p) => p === "/h/.bun/bin/bun")).toBe("/h/.bun/bin/bun");
    expect(stableRuntime("/h", (p) => p.startsWith("/run/"))).toBe("/run/current-system/sw/bin/bun");
    expect(stableRuntime("/h", () => false)).toBe(process.execPath);
  });

  test("the Mac activation and the VM installer both install the hooks", () => {
    const strip = (s) => s.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect(strip(read(join(ROOT, "nix-darwin/flake.nix")))).toContain("/Users/bk/bin/agent-notify --install-hooks");
    const sh = strip(read(join(ROOT, "remote/install.sh")));
    expect(sh).toContain('backup_and_link "$DOTFILES_DIR/bin/bin/agent-notify" "$HOME/bin/agent-notify"');
    expect(sh).toContain('"$HOME/bin/agent-notify" --install-hooks');
  });
});

describe("arguments", () => {
  test("parses the flags", () => {
    expect(parseArgs(["t", "m", "-p", "5", "-t", "a,b", "-a", "Claude"])).toMatchObject({
      positional: ["t", "m"],
      priority: "5",
      tags: ["a", "b"],
      agent: "Claude",
      mode: "send",
    });
    expect(parseArgs(["--setup", "op://v/i/f"])).toMatchObject({ mode: "setup", ref: "op://v/i/f" });
    expect(parseArgs(["--setup"])).toMatchObject({ mode: "setup", ref: "" });
    expect(parseArgs(["--hook", "codex"])).toMatchObject({ mode: "hook", hookAgent: "codex" });
  });
});
