// DOT-63: bin/bin/bookmark-sync copies the Chrome bookmarks into Safari. These
// tests build both bookmark files in a throwaway folder. They never read the
// real bookmarks, and they never open Safari.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/repo.js";
import {
  conflictsHtml,
  main,
  MOBILE_TITLE,
  ownHiddenSafari,
  parseBplist,
  PlistDate,
  readChrome,
  Real,
  reconcile,
  safariRuns,
  serializeBplist,
  sync,
  syncDataReady,
  takeLock,
  Uid,
  withoutServerId,
} from "../../bin/bin/bookmark-sync";

const SCRIPT = join(ROOT, "bin/bin/bookmark-sync");
const LIST = "WebBookmarkTypeList";
const LEAF = "WebBookmarkTypeLeaf";

// --- Fixtures ----------------------------------------------------------------

const sLeaf = (id, title, url, server = true) => ({
  ...(server ? { Sync: { Data: Buffer.from(`data-${id}`), ServerID: `S-${id}` } } : {}),
  URIDictionary: { title },
  URLString: url,
  WebBookmarkType: LEAF,
  WebBookmarkUUID: id,
});
const sFolder = (id, title, children = [], server = true) => ({
  Children: children,
  ...(server ? { Sync: { Data: Buffer.from(`data-${id}`), ServerID: `S-${id}` } } : {}),
  Title: title,
  WebBookmarkType: LIST,
  WebBookmarkUUID: id,
});
const safari = (extra = [], { icloud = true, bar = [] } = {}) => ({
  Children: [
    { Title: "History", WebBookmarkIdentifier: "History", WebBookmarkType: "WebBookmarkTypeProxy", WebBookmarkUUID: "HIST" },
    sFolder("BAR", "BookmarksBar", bar),
    sFolder("MENU", "BookmarksMenu"),
    sFolder("RL", "com.apple.ReadingList", [sLeaf("RL1", "Read later", "https://read.example/")]),
    ...extra,
  ],
  ...(icloud ? { Sync: { CloudKitMigrationState: 3, ServerData: Buffer.from("server") } } : {}),
  Title: "",
  WebBookmarkFileVersion: 1,
  WebBookmarkType: LIST,
  WebBookmarkUUID: "ROOT",
});

const cUrl = (guid, name, url = `https://${guid}.example/`) => ({ type: "url", guid, name, url });
const cDir = (guid, name, children = []) => ({ type: "folder", guid, name, children });
const chrome = ({ bar = [], other = [], mobile = [] } = {}) =>
  readChrome({ roots: { bookmark_bar: { guid: "r-bar", children: bar }, other: { guid: "r-other", children: other }, synced: { guid: "r-mobile", children: mobile } } });

// Each call gives a generator with a prefix of its own, as two runs never make the same UUID.
let generators = 0;
const counter = () => { const k = ++generators; let n = 0; return () => `NEW-${k}-${++n}`; };
const titles = (node) => (node.Children ?? []).map((c) => c.Title ?? c.URIDictionary?.title);
const child = (node, title) => node.Children.find((c) => (c.Title ?? c.URIDictionary?.title) === title);
const barOf = (root) => child(root, "BookmarksBar");

/** What the sync agent does after an upload: give each new item a record, and clear the entries. */
function uploaded(root) {
  (function walk(n) {
    for (const c of n.Children ?? []) {
      if (!c.Sync && c.WebBookmarkType !== "WebBookmarkTypeProxy") c.Sync = { Data: Buffer.from(`data-${c.WebBookmarkUUID}`), ServerID: `S-${c.WebBookmarkUUID}` };
      walk(c);
    }
  })(root);
  delete root.Sync.Changes;
  return root;
}

// --- Binary property list ----------------------------------------------------

describe("the binary property list reader and writer", () => {
  const tree = {
    ascii: "plain",
    unicode: "❝ ❞ 🗺️ é",
    empty: "",
    long: "x".repeat(300),
    ints: [0, 1, 255, 256, 65535, 65536, 4294967295, 4294967296, -1, -4294967297, 9007199254740993n],
    reals: [new Real(1.5, 4), new Real(Math.PI, 8)],
    date: new PlistDate(788918400.123456),
    data: Buffer.from(Array.from({ length: 40 }, (_, i) => i)),
    small: Buffer.from([1, 2]),
    flags: [true, false, null],
    uid: new Uid(Buffer.from([7])),
    wide: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, [i, `v${i}`]])),
    nested: { a: [{ b: [{ c: "deep" }] }] },
  };

  test("a round trip keeps each value and its type", () => {
    const back = parseBplist(serializeBplist(tree));
    expect(back).toEqual(tree);
    expect(back.reals[0]).toBeInstanceOf(Real);
    expect(back.reals[0].size).toBe(4);
    expect(back.date.seconds).toBe(788918400.123456);
    expect(Object.keys(back)).toEqual(Object.keys(tree));
  });

  test("the output is the same bytes on a second round trip", () => {
    const first = serializeBplist(tree);
    expect(serializeBplist(parseBplist(first)).equals(first)).toBe(true);
  });

  test("a file with more than 255 objects reads back", () => {
    const big = { items: Array.from({ length: 70000 }, (_, i) => `item ${i}`) };
    expect(parseBplist(serializeBplist(big))).toEqual(big);
  });

  test("a file that is not a binary property list is refused", () => {
    expect(() => parseBplist(Buffer.from("<?xml version=\"1.0\"?><plist></plist>".padEnd(64)))).toThrow("not a binary property list");
    expect(() => parseBplist(Buffer.from("bplist00"))).toThrow();
  });

  test("a number that is not an integer must be a Real", () => {
    expect(() => serializeBplist({ n: 1.5 })).toThrow("Real");
  });
});

// --- Chrome ------------------------------------------------------------------

describe("readChrome", () => {
  test("it reads the three roots and counts the bookmarks", () => {
    const c = chrome({ bar: [cUrl("a", "A")], other: [cDir("f", "F", [cUrl("b", "B")])], mobile: [cUrl("m", "M")] });
    expect(c.bar).toEqual([{ guid: "a", title: "A", url: "https://a.example/" }]);
    expect(c.other[0].children[0].guid).toBe("b");
    expect(c.mobile).toEqual([{ guid: "r-mobile", title: MOBILE_TITLE, children: [{ guid: "m", title: "M", url: "https://m.example/" }] }]);
    expect(c.leaves).toBe(3);
  });

  test("it skips the pages that only Chrome can open", () => {
    const c = chrome({ bar: [cUrl("a", "Settings", "chrome://settings/"), cUrl("b", "Tool", "javascript:void(0)")] });
    expect(c.bar.map((n) => n.guid)).toEqual(["b"]);
    expect(c.skipped).toBe(1);
  });

  test("it refuses a file without the roots", () => {
    expect(() => readChrome({})).toThrow("bookmark_bar");
  });
});

// --- reconcile ---------------------------------------------------------------

describe("reconcile", () => {
  test("the bookmarks bar goes to Favorites, the other bookmarks to the top level, the mobile ones to a folder", () => {
    const root = safari();
    const c = chrome({
      bar: [cUrl("a", "A"), cDir("f", "Tools", [cUrl("b", "B")])],
      other: [cDir("g", "Maps", [cDir("h", "Deep", [cUrl("d", "D")])]), cUrl("e", "E")],
      mobile: [cUrl("m", "M")],
    });
    const r = reconcile(root, c, {}, { uuid: counter() });
    expect(titles(barOf(root))).toEqual(["A", "Tools"]);
    expect(titles(child(barOf(root), "Tools"))).toEqual(["B"]);
    expect(titles(root)).toEqual(["History", "BookmarksBar", "BookmarksMenu", "com.apple.ReadingList", "Maps", "E", MOBILE_TITLE]);
    expect(titles(child(child(root, "Maps"), "Deep"))).toEqual(["D"]);
    expect(r.stats).toMatchObject({ added: 9, removed: 0, resolved: 0 });
    expect(r.mutated).toBe(true);
    expect(r.conflicts).toEqual([]);
  });

  test("each new item gets an Add entry, a folder before what it holds, and no Sync dict", () => {
    const root = safari();
    reconcile(root, chrome({ other: [cDir("g", "Maps", [cUrl("d", "D")])] }), {}, { uuid: counter() });
    const maps = child(root, "Maps");
    expect(maps.Sync).toBeUndefined();
    expect(maps.Children[0].Sync).toBeUndefined();
    const entries = root.Sync.Changes;
    expect(entries.map((e) => [e.Type, e.BookmarkType, e.BookmarkUUID])).toEqual([
      ["Add", "Folder", maps.WebBookmarkUUID],
      ["Add", "Leaf", maps.Children[0].WebBookmarkUUID],
    ]);
    expect(new Set(entries.map((e) => e.Token)).size).toBe(2);
    expect(entries.every((e) => !("BookmarkServerID" in e))).toBe(true);
  });

  test("a second run with the saved state changes nothing", () => {
    const root = safari();
    const c = chrome({ bar: [cUrl("a", "A")], other: [cDir("g", "Maps", [cUrl("d", "D")])] });
    const first = reconcile(root, c, {}, { uuid: counter() });
    uploaded(root);
    const before = serializeBplist(root);
    const second = reconcile(root, c, { managed: first.managed }, { uuid: counter() });
    expect(second.mutated).toBe(false);
    expect(second.stats).toMatchObject({ added: 0, removed: 0, kept: 3 });
    expect(serializeBplist(root).equals(before)).toBe(true);
    expect(second.managed).toEqual(first.managed);
  });

  test("a bookmark that Chrome deletes leaves Safari, with a Delete entry that names the iCloud record", () => {
    const root = safari();
    const first = reconcile(root, chrome({ other: [cUrl("a", "A"), cUrl("b", "B")] }), {}, { uuid: counter() });
    uploaded(root);
    const gone = child(root, "B");
    const r = reconcile(root, chrome({ other: [cUrl("a", "A")] }), { managed: first.managed }, { uuid: counter() });
    expect(titles(root)).not.toContain("B");
    expect(r.stats.removed).toBe(1);
    expect(root.Sync.Changes).toEqual([{
      Token: expect.any(String), Type: "Delete", BookmarkType: "Leaf", BookmarkUUID: gone.WebBookmarkUUID,
      BookmarkServerID: gone.Sync.ServerID, DeletedBookmarkSyncData: gone.Sync.Data,
    }]);
    expect(Object.keys(r.managed)).toHaveLength(1);
  });

  test("a deleted folder gets an entry for each item in it, the items first", () => {
    const root = safari();
    const first = reconcile(root, chrome({ other: [cDir("g", "Maps", [cUrl("d", "D"), cUrl("e", "E")])] }), {}, { uuid: counter() });
    uploaded(root);
    reconcile(root, chrome({ other: [cUrl("z", "Z")] }), { managed: first.managed }, { uuid: counter() });
    expect(root.Sync.Changes.map((e) => [e.Type, e.BookmarkType])).toEqual([
      ["Delete", "Leaf"], ["Delete", "Leaf"], ["Delete", "Folder"], ["Add", "Leaf"],
    ]);
  });

  test("an item that never reached iCloud only loses its waiting Add entry", () => {
    const root = safari();
    const first = reconcile(root, chrome({ other: [cUrl("a", "A"), cUrl("b", "B")] }), {}, { uuid: counter() });
    expect(root.Sync.Changes).toHaveLength(2);
    const keep = child(root, "A").WebBookmarkUUID;
    reconcile(root, chrome({ other: [cUrl("a", "A")] }), { managed: first.managed }, { uuid: counter() });
    expect(root.Sync.Changes.map((e) => [e.Type, e.BookmarkUUID])).toEqual([["Add", keep]]);
  });

  test("a rename in Chrome replaces the Safari bookmark", () => {
    const root = safari();
    const first = reconcile(root, chrome({ other: [cUrl("a", "Old")] }), {}, { uuid: counter() });
    uploaded(root);
    const r = reconcile(root, chrome({ other: [cUrl("a", "New")] }), { managed: first.managed }, { uuid: counter() });
    expect(titles(root).slice(4)).toEqual(["New"]);
    expect(r.stats).toMatchObject({ added: 1, removed: 1 });
    expect(root.Sync.Changes.map((e) => e.Type)).toEqual(["Delete", "Add"]);
  });

  test("a move in Chrome moves the Safari bookmark", () => {
    const root = safari();
    const first = reconcile(root, chrome({ bar: [cUrl("a", "A")], other: [cDir("g", "Maps")] }), {}, { uuid: counter() });
    uploaded(root);
    reconcile(root, chrome({ other: [cDir("g", "Maps", [cUrl("a", "A")])] }), { managed: first.managed }, { uuid: counter() });
    expect(titles(barOf(root))).toEqual([]);
    expect(titles(child(root, "Maps"))).toEqual(["A"]);
  });

  describe("a bookmark that is only in Safari", () => {
    const mine = () => [sLeaf("X1", "Mine", "https://mine.example/"), sFolder("XF", "My folder", [sLeaf("X2", "Inner", "https://inner.example/")])];

    test("it stays where it is, and it is a conflict", () => {
      const root = safari(mine(), { bar: [sLeaf("X3", "In the bar", "https://bar.example/")] });
      const before = serializeBplist(root);
      const r = reconcile(root, chrome(), {}, { uuid: counter() });
      expect(r.mutated).toBe(false);
      expect(serializeBplist(root).equals(before)).toBe(true);
      expect(r.conflicts).toEqual([
        { uuid: "X3", title: "In the bar", url: "https://bar.example/", path: ["Favorites"] },
        { uuid: "X1", title: "Mine", url: "https://mine.example/", path: [] },
        { uuid: "X2", title: "Inner", url: "https://inner.example/", path: ["My folder"] },
      ]);
    });

    test("the Reading List is not a conflict, and nothing in it changes", () => {
      const root = safari();
      const r = reconcile(root, chrome({ other: [cUrl("r", "Read later", "https://read.example/")] }), {}, { uuid: counter() });
      expect(r.conflicts).toEqual([]);
      expect(titles(child(root, "com.apple.ReadingList"))).toEqual(["Read later"]);
      expect(r.stats.resolved).toBe(0);
    });

    test("it survives each later run, with and without the saved state", () => {
      const root = safari(mine());
      const c = chrome({ other: [cUrl("a", "A")] });
      const first = reconcile(root, c, {}, { uuid: counter() });
      uploaded(root);
      for (const state of [{ managed: first.managed }, {}]) {
        const r = reconcile(root, c, state, { uuid: counter() });
        expect(r.mutated).toBe(false);
        expect(r.conflicts.map((x) => x.uuid)).toEqual(["X1", "X2"]);
      }
    });

    test("when Chrome gets the same address, the Safari copy goes and the folder it emptied goes too", () => {
      const root = safari(mine());
      const c = chrome({ bar: [cUrl("a", "Inner, filed", "https://inner.example")] });
      const r = reconcile(root, c, {}, { uuid: counter() });
      expect(titles(root).slice(4)).toEqual(["Mine"]);
      expect(titles(barOf(root))).toEqual(["Inner, filed"]);
      expect(r.stats).toMatchObject({ added: 1, resolved: 1 });
      expect(r.conflicts.map((x) => x.uuid)).toEqual(["X1"]);
      expect(root.Sync.Changes.map((e) => [e.Type, e.BookmarkUUID])).toEqual([["Delete", "X2"], ["Delete", "XF"], ["Add", barOf(root).Children[0].WebBookmarkUUID]]);
    });

    test("an empty folder that the owner made in Safari stays", () => {
      const root = safari([sFolder("XE", "Empty")]);
      const r = reconcile(root, chrome({ other: [cUrl("a", "A")] }), {}, { uuid: counter() });
      expect(titles(root)).toContain("Empty");
      expect(r.stats.removed).toBe(0);
    });

    test("a folder that Chrome deletes stays while it holds a conflict", () => {
      const root = safari();
      const first = reconcile(root, chrome({ other: [cDir("g", "Maps", [cUrl("d", "D")])] }), {}, { uuid: counter() });
      uploaded(root);
      child(root, "Maps").Children.push(sLeaf("X9", "Added in Safari", "https://added.example/"));
      const r = reconcile(root, chrome({ other: [cUrl("z", "Z")] }), { managed: first.managed }, { uuid: counter() });
      expect(titles(child(root, "Maps"))).toEqual(["Added in Safari"]);
      expect(r.conflicts).toEqual([{ uuid: "X9", title: "Added in Safari", url: "https://added.example/", path: ["Maps"] }]);
      expect(Object.values(r.managed).map((m) => m.guid)).toEqual(["z"]);
    });
  });

  test("with the state lost, it takes over the items that match and makes no copy", () => {
    const root = safari();
    const c = chrome({ bar: [cUrl("a", "A")], other: [cDir("g", "Maps", [cUrl("d", "D")])] });
    const first = reconcile(root, c, {}, { uuid: counter() });
    uploaded(root);
    const before = serializeBplist(root);
    const r = reconcile(root, c, {}, { uuid: counter() });
    expect(r.mutated).toBe(false);
    expect(r.stats).toMatchObject({ added: 0, adopted: 3 });
    expect(serializeBplist(root).equals(before)).toBe(true);
    expect(r.managed).toEqual(first.managed);
  });

  test("two Chrome bookmarks with the same name and address in one folder give two Safari bookmarks", () => {
    const root = safari();
    const c = chrome({ other: [cUrl("a", "Same", "https://same.example/"), cUrl("b", "Same", "https://same.example/")] });
    const first = reconcile(root, c, {}, { uuid: counter() });
    expect(titles(root).slice(4)).toEqual(["Same", "Same"]);
    uploaded(root);
    expect(reconcile(root, c, { managed: first.managed }, { uuid: counter() }).mutated).toBe(false);
    expect(reconcile(root, c, {}, { uuid: counter() }).mutated).toBe(false);
  });

  test("a change that the owner makes in Safari to a synced bookmark goes back to the Chrome form", () => {
    const root = safari();
    const c = chrome({ other: [cUrl("a", "A")] });
    const first = reconcile(root, c, {}, { uuid: counter() });
    uploaded(root);
    child(root, "A").URIDictionary.title = "Renamed in Safari";
    const r = reconcile(root, c, { managed: first.managed }, { uuid: counter() });
    expect(titles(root).slice(4)).toEqual(["A"]);
    expect(r.stats).toMatchObject({ added: 1, removed: 1 });
  });

  test("when Safari keeps a form of its own, the script rewrites the item once and then stops", () => {
    const root = safari();
    const c = chrome({ other: [cUrl("a", "A")] });
    let state = { managed: reconcile(root, c, {}, { uuid: counter() }).managed };
    const safariChanges = () => { uploaded(root); root.Children.at(-1).URIDictionary.title = "A (as Safari stores it)"; };
    safariChanges();
    const second = reconcile(root, c, state, { uuid: counter() });
    expect(second.stats).toMatchObject({ added: 1, removed: 1 });
    safariChanges();
    const third = reconcile(root, c, { managed: second.managed }, { uuid: counter() });
    expect(third.mutated).toBe(false);
    expect(third.conflicts).toEqual([]);
    state = { managed: third.managed };
    expect(reconcile(root, c, state, { uuid: counter() }).mutated).toBe(false);
  });

  test("with iCloud bookmarks off, it writes no change entries", () => {
    const root = safari([], { icloud: false });
    const r = reconcile(root, chrome({ other: [cUrl("a", "A")] }), {}, { uuid: counter() });
    expect(r.mutated).toBe(true);
    expect(r.icloud).toBe(false);
    expect(root.Sync).toBeUndefined();
  });

  test("a Chrome folder with the name of a Safari system folder does not take it over", () => {
    const root = safari();
    reconcile(root, chrome({ other: [cDir("g", "BookmarksMenu", [cUrl("a", "A")])] }), {}, { uuid: counter() });
    expect(root.Children.filter((c) => c.Title === "BookmarksMenu")).toHaveLength(2);
    expect(root.Children[2].Children).toEqual([]);
  });

  test("it refuses a Safari file without the Favorites folder", () => {
    expect(() => reconcile({ Children: [] }, chrome(), {})).toThrow("Favorites");
  });
});

describe("the iCloud sync data checks", () => {
  test("syncDataReady wants migration state 3 and the server data", () => {
    expect(syncDataReady(safari())).toBe(true);
    expect(syncDataReady({ Sync: { CloudKitMigrationState: 3 } })).toBe(false);
    expect(syncDataReady({ Sync: { CloudKitMigrationState: 0, ServerData: Buffer.from("x") } })).toBe(false);
    expect(syncDataReady({})).toBe(false);
  });

  test("withoutServerId names the new items that got no record", () => {
    const root = safari([sLeaf("N1", "one", "https://1.example/"), sLeaf("N2", "two", "https://2.example/", false)]);
    expect(withoutServerId(root, ["N1", "N2", "GONE"])).toEqual(["N2"]);
  });
});

test("only a pgrep exit of 1 means that Safari does not run", () => {
  if (process.platform !== "darwin") return;
  expect(safariRuns(() => ({ status: 1 }))).toBe(false);
  for (const status of [0, 2, 3, null]) expect(safariRuns(() => ({ status }))).toBe(true);
});

test("only a Safari that is still hidden is quit", () => {
  expect(ownHiddenSafari('"Safari" ASN:0x0-0x149149: (hidden) \n    bundleID="com.apple.Safari"')).toBe(true);
  expect(ownHiddenSafari('"Safari" ASN:0x0-0x149149: \n    bundleID="com.apple.Safari"')).toBe(false);
  expect(ownHiddenSafari("")).toBe(false);
});

test("conflictsHtml escapes the text and links only web addresses", () => {
  const html = conflictsHtml([
    { uuid: "1", title: "<b>\"x\"</b>", url: "https://a.example/?q=1&r=2", path: ["F & G"] },
    { uuid: "2", title: "Tool", url: "javascript:alert(1)", path: [] },
  ], new Date(0));
  expect(html).toContain("<h2>F &#38; G</h2>");
  expect(html).toContain('<a href="https://a.example/?q=1&#38;r=2">&#60;b&#62;&#34;x&#34;&#60;/b&#62;</a>');
  expect(html).not.toContain('href="javascript:');
  expect(html).toContain("<code>javascript:alert(1)</code>");
});

// --- The launcher --------------------------------------------------------------

describe("the launcher that holds the grant", () => {
  const flake = readFileSync(join(ROOT, "nix-darwin/flake.nix"), "utf8");
  const source = readFileSync(join(ROOT, "nix-darwin/scripts/bookmark-sync-launcher.c"), "utf8");

  test("launchd starts the launcher and gives it no argument", () => {
    const agent = flake.slice(flake.indexOf("launchd.user.agents.bookmark-sync"));
    expect(agent.slice(0, agent.indexOf("};"))).toContain('ProgramArguments = [ "${bookmark-sync-launcher}/bin/bookmark-sync-launcher" ];');
  });

  test("the script that the launcher runs is the copy that nix-darwin links in /etc", () => {
    expect(flake).toContain('environment.etc."bookmark-sync/bookmark-sync".source = ../bin/bin/bookmark-sync;');
    expect(source).toContain('#define SCRIPT "/etc/bookmark-sync/bookmark-sync"');
    expect(source).toContain('#define NODE "/run/current-system/sw/bin/node"');
  });

  test("the flake builds the launcher with the paths of the source, and with no other", () => {
    const build = flake.slice(flake.indexOf('bookmark-sync-launcher = pkgs.runCommandCC'));
    const command = build.slice(0, build.indexOf("'';"));
    expect(command).toContain("-Wall -Wextra -Werror");
    expect(command).not.toContain("-D");
  });

  test("the launcher takes no argument, and it does not replace itself with node", () => {
    expect(source).toContain("int main(void)");
    expect(source).toContain("posix_spawn(&pid, NODE, NULL, NULL, argv, envp)");
    expect(source).not.toMatch(/\bexec[lv]p?e?\(/);
    expect(source).not.toMatch(/\benviron\b/);
    expect(source).not.toContain("getenv");
  });

  const cc = Bun.which("cc");
  test.skipIf(process.platform !== "darwin" || !cc)("it runs node with a clean environment and returns the exit status", () => {
    const work = mkdtempSync(join(tmpdir(), "bookmark-sync-launcher-"));
    try {
      const stub = join(work, "node-stub");
      const out = join(work, "out.txt");
      writeFileSync(stub, `#!/bin/sh\n{ echo "ARGS:$*"; /usr/bin/env; } > '${out}'\nexit 7\n`, { mode: 0o755 });
      const bin = join(work, "launcher");
      const built = spawnSync(cc, ["-Wall", "-Wextra", "-Werror", `-DNODE="${stub}"`, '-DSCRIPT="/the/script"', "-o", bin, join(ROOT, "nix-darwin/scripts/bookmark-sync-launcher.c")], { encoding: "utf8" });
      expect(built.stderr).toBe("");
      const r = spawnSync(bin, ["--force", "conflicts"], { env: { NODE_OPTIONS: "--require /evil.js", HOME: "/elsewhere", BOOKMARK_SYNC_SAFARI_DIR: "/elsewhere", PATH: "/evil" }, encoding: "utf8" });
      expect(r.status).toBe(7);
      const lines = readFileSync(out, "utf8").trim().split("\n");
      expect(lines[0]).toBe("ARGS:/the/script --scheduled");
      const env = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      for (const key of ["_", "PWD", "SHLVL", "OLDPWD"]) delete env[key];
      expect(Object.keys(env).sort()).toEqual(["BOOKMARK_SYNC_GRANT_TO", "HOME", "PATH", "USER"]);
      expect(env.HOME).not.toBe("/elsewhere");
      expect(env.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
      expect(env.BOOKMARK_SYNC_GRANT_TO).toEndWith("/launcher");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

test("without access to the Safari folder, the error names the program that needs the grant", () => {
  if (process.getuid?.() === 0) return;
  const base = mkdtempSync(join(tmpdir(), "bookmark-sync-eperm-"));
  try {
    const env = { HOME: base, BOOKMARK_SYNC_SAFARI_DIR: join(base, "Safari"), BOOKMARK_SYNC_STATE_DIR: join(base, "state"), BOOKMARK_SYNC_CHROME: join(base, "c"), BOOKMARK_SYNC_NO_NOTIFY: "1", BOOKMARK_SYNC_GRANT_TO: "/the/launcher" };
    mkdirSync(env.BOOKMARK_SYNC_SAFARI_DIR);
    writeFileSync(join(env.BOOKMARK_SYNC_SAFARI_DIR, "Bookmarks.plist"), "x", { mode: 0o000 });
    expect(() => sync({ env, log: () => {}, safariOpen: () => false })).toThrow(`give /the/launcher access to ${env.BOOKMARK_SYNC_SAFARI_DIR} under Files & Folders`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// --- Files -------------------------------------------------------------------

describe("on disk", () => {
  let dir;
  let n = 0;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "bookmark-sync-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function setup(root, chromeRoots) {
    const base = join(dir, `case-${++n}`);
    const env = {
      HOME: base,
      BOOKMARK_SYNC_SAFARI_DIR: join(base, "Safari"),
      BOOKMARK_SYNC_STATE_DIR: join(base, "state"),
      BOOKMARK_SYNC_CHROME: join(base, "Chrome-Bookmarks"),
      BOOKMARK_SYNC_NO_LAUNCH: "1",
      BOOKMARK_SYNC_NO_NOTIFY: "1",
    };
    mkdirSync(env.BOOKMARK_SYNC_SAFARI_DIR, { recursive: true });
    const plist = join(env.BOOKMARK_SYNC_SAFARI_DIR, "Bookmarks.plist");
    writeFileSync(plist, serializeBplist(root));
    const setChrome = (roots) => writeFileSync(env.BOOKMARK_SYNC_CHROME, JSON.stringify({
      roots: { bookmark_bar: { children: roots.bar ?? [] }, other: { children: roots.other ?? [] }, synced: { children: [] } },
    }));
    setChrome(chromeRoots);
    const lines = [];
    const go = (opts = {}) => sync({ env, log: (m) => lines.push(m), safariOpen: () => false, ...opts });
    return { env, plist, lines, go, setChrome, read: () => parseBplist(readFileSync(plist)) };
  }
  const many = (count) => Array.from({ length: count }, (_, i) => cUrl(`g${i}`, `B${i}`));

  test("a sync writes the file, keeps a copy of the old one, and saves its state and the conflict list", () => {
    const t = setup(safari([sLeaf("X1", "Mine", "https://mine.example/")]), { bar: [cUrl("a", "A")] });
    const old = readFileSync(t.plist);
    expect(t.go()).toBe(0);
    expect(titles(barOf(t.read()))).toEqual(["A"]);
    expect(t.read().Sync.Changes).toHaveLength(1);
    const backups = readdirSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "backups"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "backups", backups[0])).equals(old)).toBe(true);
    const state = JSON.parse(readFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "state.json"), "utf8"));
    expect(Object.values(state.managed).map((m) => m.guid)).toEqual(["a"]);
    expect(state.conflicts).toEqual(["X1"]);
    expect(readFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "conflicts.html"), "utf8")).toContain("https://mine.example/");
    expect(t.lines.at(-1)).toBe("bookmark-sync: 1 added, 0 removed, 0 resolved, 1 conflicts (1 new)");
    expect(existsSync(join(t.env.BOOKMARK_SYNC_SAFARI_DIR, "lock"))).toBe(false);
    expect(readdirSync(t.env.BOOKMARK_SYNC_SAFARI_DIR)).toEqual(["Bookmarks.plist"]);
  });

  test("a second sync writes nothing and reports no new conflict", () => {
    const t = setup(safari([sLeaf("X1", "Mine", "https://mine.example/")]), { bar: [cUrl("a", "A")] });
    t.go();
    const after = readFileSync(t.plist);
    t.go();
    expect(readFileSync(t.plist).equals(after)).toBe(true);
    expect(readdirSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "backups"))).toHaveLength(1);
    expect(t.lines.at(-1)).toContain("1 conflicts (0 new)");
  });

  test("a dry run changes nothing", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    const before = readFileSync(t.plist);
    expect(t.go({ dryRun: true })).toBe(0);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(existsSync(t.env.BOOKMARK_SYNC_STATE_DIR)).toBe(false);
    expect(t.lines.at(-1)).toContain("dry run: 1 added");
  });

  const stateOf = (t) => JSON.parse(readFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "state.json"), "utf8"));

  test("while Safari is open, a sync leaves the file, but it records the conflicts", () => {
    const t = setup(safari([sLeaf("X1", "Mine", "https://mine.example/")]), { bar: [cUrl("a", "A")] });
    const before = readFileSync(t.plist);
    expect(t.go({ safariOpen: () => true })).toBe(0);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(stateOf(t)).toMatchObject({ managed: {}, conflicts: ["X1"], chromeLeaves: 1 });
    expect(readFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "conflicts.html"), "utf8")).toContain("https://mine.example/");
    expect(t.lines.at(-1)).toContain("Safari is open");
    expect(t.go()).toBe(0);
    expect(titles(barOf(t.read()))).toEqual(["A"]);
    expect(t.lines.at(-1)).toContain("1 added, 0 removed, 0 resolved, 1 conflicts (0 new)");
  });

  test("--force holds when Safari is open at that moment", () => {
    const t = setup(safari(), { other: many(30) });
    t.go();
    t.setChrome({ other: many(5) });
    expect(t.go({ force: true, safariOpen: () => true })).toBe(0);
    expect(stateOf(t).chromeLeaves).toBe(5);
    expect(Object.keys(stateOf(t).managed)).toHaveLength(30);
    expect(t.go()).toBe(0);
    expect(titles(t.read()).slice(4)).toHaveLength(5);
  });

  test("a lock that another program holds leaves the file, and the log names the lock", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    takeLock(join(t.env.BOOKMARK_SYNC_SAFARI_DIR, "lock"), { LockFileHostname: "other-mac", LockFileProcessID: 1 });
    const before = readFileSync(t.plist);
    expect(t.go()).toBe(0);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(t.lines.at(-1)).toContain("holds the lock");
    expect(readdirSync(t.env.BOOKMARK_SYNC_SAFARI_DIR).sort()).toEqual(["Bookmarks.plist", "lock"]);
  }, 15000);

  test("a lock folder with no details is taken over only when it is old", () => {
    const lock = join(dir, "bare-lock");
    mkdirSync(lock);
    expect(takeLock(lock, { LockFileHostname: "this-mac", LockFileProcessID: process.pid }, { waitMs: 150 })).toBeNull();
    const old = new Date(Date.now() - 120000);
    utimesSync(lock, old, old);
    expect(takeLock(lock, { LockFileHostname: "this-mac", LockFileProcessID: process.pid }, { waitMs: 150 })).toBeFunction();
  });

  test("a scheduled run that fails records the error, and a good run clears it", () => {
    const t = setup(safari(), { other: [] });
    writeFileSync(join(mkdirSync(t.env.BOOKMARK_SYNC_STATE_DIR, { recursive: true }) ?? t.env.BOOKMARK_SYNC_STATE_DIR, "state.json"), JSON.stringify({ managed: {} }));
    const quiet = (fn) => { const { log, error } = console; console.log = console.error = () => {}; try { return fn(); } finally { console.log = log; console.error = error; } };
    const last = join(t.env.BOOKMARK_SYNC_STATE_DIR, "last-error");
    expect(quiet(() => main(["--scheduled"], t.env))).toBe(1);
    expect(readFileSync(last, "utf8")).toContain("Chrome has 0 bookmarks");
    t.setChrome({ other: [cUrl("a", "A")] });
    expect(quiet(() => main(["--scheduled", "--dry-run"], t.env))).toBe(0);
    expect(existsSync(last)).toBe(false);
  });

  test("when Safari opens between the check and the write, the file stays", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    const before = readFileSync(t.plist);
    let calls = 0;
    expect(t.go({ safariOpen: () => ++calls > 1 })).toBe(0);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    // The last look is just before the new file takes the place of the old one.
    calls = 0;
    expect(t.go({ safariOpen: () => ++calls > 2 })).toBe(0);
    expect(calls).toBe(3);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(stateOf(t).managed).toEqual({});
  });

  test("a file whose iCloud sync data is not in the known form gets no write", () => {
    const root = safari();
    delete root.Sync.ServerData;
    const t = setup(root, { bar: [cUrl("a", "A")] });
    const before = readFileSync(t.plist);
    expect(() => t.go()).toThrow("iCloud sync data");
    expect(readFileSync(t.plist).equals(before)).toBe(true);
  });

  test("a lock that another live program holds stops the write, and the lock stays", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    const lock = join(t.env.BOOKMARK_SYNC_SAFARI_DIR, "lock");
    expect(takeLock(lock, { LockFileHostname: "other-mac", LockFileProcessID: 1, LockFileProcessName: "Safari" })).toBeFunction();
    const before = readFileSync(t.plist);
    expect(takeLock(lock, { LockFileHostname: "this-mac", LockFileProcessID: process.pid }, { waitMs: 150 })).toBeNull();
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(existsSync(join(lock, "details.plist"))).toBe(true);
  });

  test("a lock whose holder no longer runs on this Mac is taken over", () => {
    const lock = join(dir, "stale-lock");
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
    takeLock(lock, { LockFileHostname: "this-mac", LockFileProcessID: dead, LockFileProcessName: "Safari" });
    const release = takeLock(lock, { LockFileHostname: "this-mac", LockFileProcessID: process.pid }, { waitMs: 150 });
    expect(release).toBeFunction();
    expect(parseBplist(readFileSync(join(lock, "details.plist"))).LockFileProcessID).toBe(process.pid);
    release();
    expect(existsSync(lock)).toBe(false);
  });

  test("when Chrome loses a large part of its bookmarks, the sync stops until --force", () => {
    const t = setup(safari(), { other: many(30) });
    t.go();
    t.setChrome({ other: many(5) });
    const before = readFileSync(t.plist);
    expect(() => t.go()).toThrow("down from 30");
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(t.go({ force: true })).toBe(0);
    expect(titles(t.read()).slice(4)).toHaveLength(5);
  });

  describe("a link in the state folder", () => {
    // A scheduled run can reach files that its caller cannot. A link must not point its writes there.
    const victim = (t, name) => { const f = join(t.env.HOME, name); writeFileSync(f, "protected"); return f; };

    test("a state folder that is a link gets no write, and the Safari file stays", () => {
      const t = setup(safari(), { bar: [cUrl("a", "A")] });
      const elsewhere = join(t.env.HOME, "elsewhere");
      mkdirSync(elsewhere);
      symlinkSync(elsewhere, t.env.BOOKMARK_SYNC_STATE_DIR);
      const before = readFileSync(t.plist);
      expect(() => t.go()).toThrow("is a link");
      expect(readFileSync(t.plist).equals(before)).toBe(true);
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(readdirSync(t.env.BOOKMARK_SYNC_SAFARI_DIR)).toEqual(["Bookmarks.plist"]);
    });

    test("a backups folder that is a link gets no copy, and the Safari file stays", () => {
      const t = setup(safari(), { bar: [cUrl("a", "A")] });
      const elsewhere = join(t.env.HOME, "elsewhere");
      mkdirSync(elsewhere);
      mkdirSync(t.env.BOOKMARK_SYNC_STATE_DIR);
      symlinkSync(elsewhere, join(t.env.BOOKMARK_SYNC_STATE_DIR, "backups"));
      const before = readFileSync(t.plist);
      expect(() => t.go()).toThrow("is a link");
      expect(readFileSync(t.plist).equals(before)).toBe(true);
      expect(readdirSync(elsewhere)).toEqual([]);
    });

    test("a file that is a link is replaced, and the file it points at stays", () => {
      const t = setup(safari([sLeaf("X1", "Mine", "https://mine.example/")]), { bar: [cUrl("a", "A")] });
      mkdirSync(t.env.BOOKMARK_SYNC_STATE_DIR);
      const targets = ["conflicts.html", "state.json", `state.json.${process.pid}.tmp`].map((name) => {
        const target = victim(t, `victim-${name}`);
        symlinkSync(target, join(t.env.BOOKMARK_SYNC_STATE_DIR, name));
        return target;
      });
      expect(t.go()).toBe(0);
      for (const target of targets) expect(readFileSync(target, "utf8")).toBe("protected");
      for (const name of ["conflicts.html", "state.json"]) expect(lstatSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, name)).isFile()).toBe(true);
      expect(stateOf(t).conflicts).toEqual(["X1"]);
    });

    test("the error file of a scheduled run does not follow a link", () => {
      const t = setup(safari(), { other: [] });
      mkdirSync(t.env.BOOKMARK_SYNC_STATE_DIR);
      writeFileSync(join(t.env.BOOKMARK_SYNC_STATE_DIR, "state.json"), JSON.stringify({ managed: {} }));
      const target = victim(t, "victim-last-error");
      symlinkSync(target, join(t.env.BOOKMARK_SYNC_STATE_DIR, "last-error"));
      const { log, error } = console;
      console.log = console.error = () => {};
      try { expect(main(["--scheduled"], t.env)).toBe(1); } finally { console.log = log; console.error = error; }
      expect(readFileSync(target, "utf8")).toBe("protected");
    });
  });

  test("a scheduled run does nothing before the first run by hand", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    const before = readFileSync(t.plist);
    expect(t.go({ scheduled: true })).toBe(0);
    expect(readFileSync(t.plist).equals(before)).toBe(true);
    expect(t.lines.at(-1)).toContain("no sync ran by hand yet");
    t.go();
    t.setChrome({ bar: [cUrl("a", "A"), cUrl("b", "B")] });
    t.go({ scheduled: true });
    expect(titles(barOf(t.read()))).toEqual(["A", "B"]);
  });

  test("an empty Chrome file never empties Safari without --force", () => {
    const t = setup(safari(), { other: [] });
    expect(() => t.go()).toThrow("Chrome has 0 bookmarks");
  });

  test("the command line refuses an option that it does not know, and prints the usage", () => {
    const t = setup(safari(), { bar: [cUrl("a", "A")] });
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...t.env }, encoding: "utf8" });
    const bad = run("--delete-all");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("usage: bookmark-sync");
    expect(run("--help").stdout).toContain("--dry-run");
    const dry = run("--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("dry run: 1 added, 0 removed, 0 resolved, 0 conflicts (0 new)");
    const list = run("conflicts");
    expect(list.status).toBe(0);
    expect(list.stdout).toContain("0 Safari bookmarks are not in Chrome");
  });
});
