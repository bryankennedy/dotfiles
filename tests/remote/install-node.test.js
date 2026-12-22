// remote/install.sh and ~/.local/bin/node: the script puts NODE_VERSION on
// PATH, so `bunx wrangler` runs wrangler under Node (INFRA-160, INFRA-230). It
// replaces the node it owns when that node is not NODE_VERSION, and a failed
// download or digest check keeps the old node and fails the run.
//
// Same harness as install-bun.test.js: the real installer against a throwaway
// $HOME, with curl and sudo stubbed. The "installs" tests run a copy of the
// script whose NODE_VERSION and digests name a fixture tarball that the curl
// stub serves, so the whole path up to the link runs with no network. Those
// need GNU coreutils (sha256sum, mv -T), so they run on Linux only.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, readlinkSync, existsSync, rmSync, chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";

const SCRIPT = readFileSync(join(ROOT, "remote/install.sh"), "utf8");
const PIN = SCRIPT.match(/^\s*NODE_VERSION=(\S+)\s*$/m)[1];
const BUN_PIN = SCRIPT.match(/^\s*BUN_VERSION=(\S+)\s*$/m)[1];
const GNU = process.platform === "linux" && Boolean(Bun.which("sha256sum"));
const ARCH = { x86_64: "x64", aarch64: "arm64", arm64: "arm64" }[spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim()];

let home, stubs, env;

const script = (path, body) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

const curlFails = 'echo "test stub: install.sh reached for curl" >&2; exit 1';

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dotfiles-install-node-"));
  stubs = join(home, ".stubs");
  mkdirSync(stubs);
  script(join(stubs, "zoxide"), "exit 0");
  script(join(stubs, "infocmp"), "exit 0");
  script(join(stubs, "unzip"), "exit 0");
  script(join(stubs, "curl"), curlFails);
  script(join(stubs, "sudo"), 'echo "test stub: install.sh reached for sudo" >&2; exit 1');
  // The script stops on Darwin (DOT-58). Report Linux, so the suite also runs on the Mac.
  script(join(stubs, "uname"), `[ "$1" = -s ] && { echo Linux; exit 0; }; exec ${Bun.which("uname")} "$@"`);
  // A bun at the pin in ~/.bun/bin, so the bun step passes with no download.
  // Anything but --version runs on the bun that runs this suite.
  mkdirSync(join(home, ".bun", "bin"), { recursive: true });
  script(join(home, ".bun", "bin", "bun"), `[ "$1" = --version ] && { echo ${BUN_PIN}; exit 0; }; exec ${process.execPath} "$@"`);
  env = { HOME: home, DOTFILES_DIR: ROOT, PATH: `${stubs}:${process.env.PATH}` };
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const install = (path = join(ROOT, "remote/install.sh")) => spawnSync("bash", [path], { env, encoding: "utf8" });

const link = () => join(home, ".local", "bin", "node");
const nodeRoot = () => join(home, ".local", "share", "node");

/** A stand-in ~/.local/bin/node whose --version prints `version`, or fails when it is null. */
const ownedNode = (version) => {
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  script(link(), version == null ? "exit 1" : `[ "$1" = --version ] && { echo ${version}; exit 0; }; exec ${process.execPath} "$@"`);
  return link();
};

/**
 * A copy of install.sh whose Node pins name a fixture tarball, and a curl stub
 * that serves it. The fixture's node prints `reports` for --version (default:
 * the fixture version) and runs anything else on bun.
 */
const fixtureRelease = ({ version = "99.0.0", reports, digest } = {}) => {
  const name = `node-v${version}-linux-${ARCH}`;
  const tree = join(home, ".fixture");
  mkdirSync(join(tree, name, "bin"), { recursive: true });
  script(join(tree, name, "bin", "node"), `[ "$1" = --version ] && { echo ${reports ?? `v${version}`}; exit 0; }; exec ${process.execPath} "$@"`);
  const tarball = join(home, ".fixture.tar.gz");
  const t = spawnSync("tar", ["-czf", tarball, "-C", tree, name]);
  expect(t.status, String(t.stderr)).toBe(0);
  const sha = digest ?? createHash("sha256").update(readFileSync(tarball)).digest("hex");
  const copy = join(home, ".install.sh");
  writeFileSync(
    copy,
    SCRIPT.replace(/^NODE_VERSION=.*$/m, `NODE_VERSION=${version}`)
      .replace(/^NODE_SHA256_X64=.*$/m, `NODE_SHA256_X64=${sha}`)
      .replace(/^NODE_SHA256_ARM64=.*$/m, `NODE_SHA256_ARM64=${sha}`),
  );
  // curl -fsSL --retry 3 -o <file> <url>: copy the fixture to <file> when the
  // URL is the one the pin names, and fail for any other URL.
  script(
    join(stubs, "curl"),
    `out=""; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done
[ "$url" = "https://nodejs.org/dist/v${version}/${name}.tar.gz" ] || { echo "test stub: curl for $url" >&2; exit 1; }
cp "${tarball}" "$out"`,
  );
  return { copy, name };
};

describe("remote/install.sh keeps ~/.local/bin/node at NODE_VERSION", () => {
  test("NODE_VERSION is an exact release with a digest for each build", () => {
    expect(PIN).toMatch(/^\d+\.\d+\.\d+$/);
    expect(SCRIPT).toMatch(/^NODE_SHA256_X64=[0-9a-f]{64}$/m);
    expect(SCRIPT).toMatch(/^NODE_SHA256_ARM64=[0-9a-f]{64}$/m);
  });

  test("a node at the pin is kept, with no download", () => {
    const path = ownedNode(`v${PIN}`);
    const before = readFileSync(path, "utf8");
    const r = install();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`node ${PIN} already installed`);
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("no node is installed, and a failed download fails the run", () => {
    const r = install();
    expect(r.stdout).toContain("installing node...");
    expect(r.stderr).toContain("install.sh reached for curl");
    expect(r.status).toBe(1);
    expect(existsSync(link())).toBe(false);
  });

  test("a node off the pin is replaced, and a failed replace keeps it and fails the run", () => {
    const path = ownedNode("v22.23.4");
    const before = readFileSync(path, "utf8");
    const r = install();
    expect(r.stdout).toContain(`replacing node 22.23.4 with ${PIN}`);
    expect(r.stderr).toContain("install.sh reached for curl");
    expect(r.status).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("a node that does not run, or prints nothing, is replaced", () => {
    ownedNode(null);
    let r = install();
    expect(r.stdout).toContain(`replacing node unrunnable with ${PIN}`);
    expect(r.status).toBe(1);
    ownedNode("");
    r = install();
    expect(r.stdout).toContain(`replacing node unrunnable with ${PIN}`);
    expect(r.status).toBe(1);
  });

  test("NODE_VERSION has the major of the Mac's pkgs.nodejs_NN", () => {
    // infrastructure's runtime-pins check holds both to the fleet's major
    // (INFRA-230). This catches a change to one of them in the same PR.
    const flake = readFileSync(join(ROOT, "nix-darwin/flake.nix"), "utf8");
    const majors = [...flake.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n").matchAll(/\bpkgs\.nodejs_(\d+)\b/g)].map((m) => m[1]);
    expect(majors.length).toBeGreaterThan(0);
    expect(new Set(majors)).toEqual(new Set([PIN.split(".")[0]]));
  });

  test("remote/bashrc puts ~/.local/bin on PATH in a non-interactive login shell", () => {
    // `ssh host cmd` and `bash -lc` stop at the interactive guard. The PATH
    // block comes before it, so bunx finds node there too.
    ownedNode(`v${PIN}`);
    spawnSync("ln", ["-s", join(ROOT, "remote/bashrc"), join(home, ".bashrc")]);
    writeFileSync(join(home, ".bash_profile"), "[ -f ~/.bashrc ] && source ~/.bashrc\n");
    const r = spawnSync("bash", ["-lc", "command -v node"], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(link());
  });

  test("a dangling ~/.local/bin/node is replaced", () => {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    spawnSync("ln", ["-s", join(home, "gone", "node"), link()]);
    const r = install();
    expect(r.stdout).toContain(`replacing node unrunnable with ${PIN}`);
    expect(r.status).toBe(1);
  });
});

describe.skipIf(!GNU || !ARCH)("remote/install.sh installs the pinned tarball", () => {
  test("a good tarball is unpacked, linked and put on PATH; an older tree is removed", () => {
    mkdirSync(join(nodeRoot(), "node-v1.0.0-linux-x64", "bin"), { recursive: true });
    ownedNode("v1.0.0");
    const { copy, name } = fixtureRelease();
    const r = install(copy);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`installed node 99.0.0 (${ARCH})`);
    expect(readlinkSync(link())).toBe(join(nodeRoot(), name, "bin", "node"));
    expect(spawnSync(link(), ["--version"], { encoding: "utf8" }).stdout.trim()).toBe("v99.0.0");
    // Only the new tree is left, and no install directory.
    expect(readdirSync(nodeRoot())).toEqual([name]);
    // The earlier ~/.local/bin/node was a file, not a link into the tree: it
    // is in the backup directory, not lost.
    expect(r.stdout).toContain("moved the earlier ~/.local/bin/node");
    const backups = readdirSync(join(home, ".dotfiles-backup"));
    expect(readFileSync(join(home, ".dotfiles-backup", backups[0], "node"), "utf8")).toContain("v1.0.0");
    // A second run keeps it.
    const again = install(copy);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain("node 99.0.0 already installed");
  });

  test("a replace from a link into the tree moves no backup, and a stale install directory goes", () => {
    const old = join(nodeRoot(), "node-v1.0.0-linux-x64", "bin");
    mkdirSync(old, { recursive: true });
    script(join(old, "node"), "echo v1.0.0");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    spawnSync("ln", ["-s", join(old, "node"), link()]);
    mkdirSync(join(nodeRoot(), ".install.stale1"));
    const { copy, name } = fixtureRelease();
    const r = install(copy);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toContain("moved the earlier");
    expect(existsSync(join(home, ".dotfiles-backup"))).toBe(false);
    expect(readdirSync(nodeRoot())).toEqual([name]);
  });

  test("a tarball that fails the digest check changes nothing and fails the run", () => {
    const path = ownedNode("v1.0.0");
    const before = readFileSync(path, "utf8");
    const { copy } = fixtureRelease({ digest: "0".repeat(64) });
    const r = install(copy);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("node install failed");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readdirSync(nodeRoot())).toEqual([]);
  });

  test("a node that reports another version is not linked", () => {
    const { copy } = fixtureRelease({ reports: "v98.0.0" });
    const r = install(copy);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("node install failed");
    expect(existsSync(link())).toBe(false);
    expect(readdirSync(nodeRoot())).toEqual([]);
  });
});
