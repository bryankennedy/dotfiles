// nix-darwin/scripts/karabiner-relink.mjs puts the stow link for
// karabiner.json back when Karabiner replaced it with a real file. These
// tests run the script on files in a temporary directory, and they check
// that activation runs it before stow.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  canonical,
  kindOf,
  main,
  parseArgs,
  plan,
  sameSettings,
} from "../../nix-darwin/scripts/karabiner-relink.mjs";

const ROOT = resolve(import.meta.dir, "../..");
const TRACKED_SETTINGS = {
  profiles: [{ name: "Default profile", selected: true, simple_modifications: [{ from: "a", to: "b" }] }],
  global: { show_in_menu_bar: false },
};
// The same value as Karabiner writes it: other key order, other spaces.
const REORDERED = JSON.stringify({
  global: { show_in_menu_bar: false },
  profiles: [{ simple_modifications: [{ to: "b", from: "a" }], selected: true, name: "Default profile" }],
});

let dir, live, tracked;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "karabiner-relink-"));
  live = join(dir, "home/.config/karabiner/karabiner.json");
  tracked = join(dir, "home/src/dotfiles/karabiner/.config/karabiner/karabiner.json");
  mkdirSync(dirname(live), { recursive: true });
  mkdirSync(dirname(tracked), { recursive: true });
  writeFileSync(tracked, JSON.stringify(TRACKED_SETTINGS, null, 4));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (...extra) => main(["--live", live, "--tracked", tracked, ...extra]);

describe("sameSettings", () => {
  test("ignores the order of the keys of an object", () => {
    expect(sameSettings(REORDERED, JSON.stringify(TRACKED_SETTINGS))).toBe(true);
  });

  test("keeps the order of a list", () => {
    expect(sameSettings("[1,2]", "[2,1]")).toBe(false);
    expect(canonical({ b: [2, 1], a: 1 })).toBe('{"a":1,"b":[2,1]}');
  });

  test("sees a changed value", () => {
    const other = structuredClone(TRACKED_SETTINGS);
    other.global.show_in_menu_bar = true;
    expect(sameSettings(JSON.stringify(other), JSON.stringify(TRACKED_SETTINGS))).toBe(false);
  });

  test("says that text which is not JSON is not the same", () => {
    expect(sameSettings("not json", "not json")).toBe(false);
  });
});

describe("plan", () => {
  test("does nothing when there is no live file", () => {
    expect(plan(live, tracked).action).toBe("none");
  });

  test("does nothing when the live file is a link, to any target", () => {
    symlinkSync("/nonexistent/elsewhere.json", live);
    expect(kindOf(live)).toBe("link");
    expect(plan(live, tracked).action).toBe("none");
  });

  test("links again when a real file holds the tracked settings", () => {
    writeFileSync(live, REORDERED);
    expect(plan(live, tracked).action).toBe("relink");
  });

  test("stops when a real file holds other settings", () => {
    writeFileSync(live, JSON.stringify({ profiles: [] }));
    expect(plan(live, tracked).action).toBe("differs");
  });

  test("stops when the tracked file is missing", () => {
    writeFileSync(live, REORDERED);
    rmSync(tracked);
    expect(plan(live, tracked).action).toBe("differs");
  });

  test("stops when the live path is a directory", () => {
    mkdirSync(live);
    expect(plan(live, tracked).action).toBe("differs");
  });
});

describe("main", () => {
  test("replaces the real file with the relative link that stow makes", () => {
    writeFileSync(live, REORDERED);
    expect(run()).toBe(0);
    expect(lstatSync(live).isSymbolicLink()).toBe(true);
    expect(readlinkSync(live)).toBe("../../src/dotfiles/karabiner/.config/karabiner/karabiner.json");
    expect(JSON.parse(readFileSync(live, "utf8"))).toEqual(TRACKED_SETTINGS);
    expect(existsSync(`${live}.relink`)).toBe(false);
  });

  test("changes nothing on a second run", () => {
    writeFileSync(live, REORDERED);
    expect(run()).toBe(0);
    const before = lstatSync(live).ino;
    expect(run()).toBe(0);
    expect(lstatSync(live).ino).toBe(before);
  });

  test("changes nothing with --dry-run", () => {
    writeFileSync(live, REORDERED);
    expect(run("--dry-run")).toBe(0);
    expect(lstatSync(live).isSymbolicLink()).toBe(false);
    expect(readFileSync(live, "utf8")).toBe(REORDERED);
  });

  test("keeps a real file with other settings, and exits 1", () => {
    const text = JSON.stringify({ profiles: [] });
    writeFileSync(live, text);
    expect(run()).toBe(1);
    expect(lstatSync(live).isSymbolicLink()).toBe(false);
    expect(readFileSync(live, "utf8")).toBe(text);
    expect(readFileSync(tracked, "utf8")).toBe(JSON.stringify(TRACKED_SETTINGS, null, 4));
  });

  test("replaces a link that an earlier run left under the second name", () => {
    writeFileSync(live, REORDERED);
    symlinkSync("/nonexistent/old", `${live}.relink`);
    expect(run()).toBe(0);
    expect(readlinkSync(live)).toBe("../../src/dotfiles/karabiner/.config/karabiner/karabiner.json");
  });
});

describe("parseArgs", () => {
  test("has the paths of the Mac as defaults", () => {
    const opts = parseArgs([]);
    expect(opts.live.endsWith("/.config/karabiner/karabiner.json")).toBe(true);
    expect(opts.tracked.endsWith("/src/dotfiles/karabiner/.config/karabiner/karabiner.json")).toBe(true);
    expect(opts.dryRun).toBe(false);
  });

  test("refuses an argument that it does not know", () => {
    expect(() => parseArgs(["--force"])).toThrow("unknown argument");
    expect(() => parseArgs(["--live"])).toThrow("needs a path");
  });
});

describe("activation", () => {
  const flake = readFileSync(join(ROOT, "nix-darwin/flake.nix"), "utf8");
  const line = flake.split("\n").find((l) => l.includes("${./scripts/karabiner-relink.mjs}"));

  test("runs the script as the login user, before stow", () => {
    expect(line).toBeDefined();
    expect(line).toContain("/usr/bin/sudo -Hu bk ${bun}/bin/bun");
    const stow = flake.indexOf("${pkgs.stow}/bin/stow -R --no-folding");
    expect(stow).toBeGreaterThan(-1);
    expect(flake.indexOf(line)).toBeLessThan(stow);
  });

  test("puts a failure in the switch log", () => {
    expect(line).toContain('|| echo "postActivation: ');
    expect(line).toContain(">&2");
    expect(line).not.toContain("|| true");
  });

  test("the tracked file that the script compares with is in the repo", () => {
    expect(existsSync(join(ROOT, "karabiner/.config/karabiner/karabiner.json"))).toBe(true);
  });
});
