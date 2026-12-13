// nix-darwin/scripts/rex-themes.mjs copies Ghostty themes into the Rex app.
// These tests cover the pure parts: the palette it builds, the merge into the
// stored list, and the read of a key from a `defaults export`. They also hold
// the flake's theme names in step with the Ghostty config.
import { test, expect, describe } from "bun:test";
import { join } from "node:path";
import { ROOT, read } from "../lib/repo.js";
import {
  buildPalette,
  canonical,
  color,
  mergeThemes,
  parseGhosttyTheme,
  plistValue,
  xtermBase,
} from "../../nix-darwin/scripts/rex-themes.mjs";

// A whole theme in the form of a Ghostty theme file. Color n is #0n0n0n.
const THEME = [
  "# a comment",
  ...Array.from({ length: 16 }, (_, n) => `palette = ${n}=#${n.toString(16).padStart(2, "0").repeat(3)}`),
  "background = #faf4ed",
  "foreground = 575279",
  "cursor-color = #112233",
  "cursor-text = #445566",
  "selection-background = #778899",
  "selection-foreground = #aabbcc",
  "",
].join("\n");

describe("color", () => {
  test("reads a hex color with or without the # sign", () => {
    expect(color("#ff0080")).toEqual({ red: 1, green: 0, blue: 128 / 255, alpha: 1, colorSpace: "srgb" });
    expect(color("ff0080")).toEqual(color("#FF0080"));
  });

  test("refuses a value that is not #rrggbb", () => {
    expect(() => color("red")).toThrow("not a color");
  });
});

describe("xtermBase", () => {
  const base = xtermBase();

  test("holds colors 16 to 255", () => {
    expect(Object.keys(base).map(Number)).toEqual(Array.from({ length: 240 }, (_, i) => 16 + i));
  });

  test("gives the standard cube and gray ramp", () => {
    expect(base[16]).toEqual(color("#000000"));
    expect(base[59]).toEqual(color("#5f5f5f"));
    expect(base[196]).toEqual(color("#ff0000"));
    expect(base[231]).toEqual(color("#ffffff"));
    expect(base[232]).toEqual(color("#080808"));
    expect(base[255]).toEqual(color("#eeeeee"));
  });
});

describe("buildPalette", () => {
  test("maps each key of a Ghostty theme to its Rex field", () => {
    const p = buildPalette(THEME);
    expect(p.ansi).toHaveLength(16);
    expect(p.ansi[15]).toEqual(color("#0f0f0f"));
    expect(p.background).toEqual(color("#faf4ed"));
    expect(p.foreground).toEqual(color("#575279"));
    expect(p.cursor).toEqual(color("#112233"));
    expect(p.cursorText).toEqual(color("#445566"));
    expect(p.selectionBackground).toEqual(color("#778899"));
    expect(p.selectionForeground).toEqual(color("#aabbcc"));
    expect(p.paletteBase).toEqual(xtermBase());
    expect(p.paletteGenerate).toBe(false);
    expect(p.paletteHarmonious).toBe(false);
    expect(p.paletteOverrides).toEqual({});
  });

  test("lets the theme replace a color above 15", () => {
    const p = buildPalette(THEME + "palette = 16=#123456\n");
    expect(p.paletteBase[16]).toEqual(color("#123456"));
    expect(p.paletteBase[17]).toEqual(xtermBase()[17]);
  });

  test("names each key that the theme does not set", () => {
    const partial = THEME.split("\n").filter((l) => !/^(palette = 3=|cursor-text)/.test(l)).join("\n");
    expect(() => buildPalette(partial, "Partial")).toThrow("Partial does not set: palette 3, cursor-text");
  });

  test("ignores keys that are not colors", () => {
    expect(parseGhosttyTheme("font-size = 16\nbackground = #000000\n").fields).toEqual({ background: "#000000" });
  });
});

describe("mergeThemes", () => {
  const wanted = [
    { name: "Day", appearance: "light", palette: buildPalette(THEME) },
    { name: "Night", appearance: "dark", palette: buildPalette(THEME) },
  ];
  let n = 0;
  const opts = { newId: () => `custom-ID-${++n}`, now: Date.UTC(2001, 0, 2) };

  test("adds an entry in the form that Rex stores", () => {
    const { themes, ids, changed } = mergeThemes([], wanted, opts);
    expect(changed).toEqual(["Day", "Night"]);
    expect(themes).toHaveLength(2);
    expect(Object.keys(themes[0]).sort()).toEqual(["appearance", "createdAt", "id", "name", "palette", "source"]);
    expect(themes[0].source).toEqual({ ghosttyFile: { fileName: "Day" } });
    // One day after the reference date of a Swift Date.
    expect(themes[0].createdAt).toBe(86400);
    expect(ids).toEqual({ light: themes[0].id, dark: themes[1].id });
  });

  test("changes nothing on a second run, and keeps each id", () => {
    const first = mergeThemes([], wanted, opts);
    const second = mergeThemes(first.themes, wanted, opts);
    expect(second.changed).toEqual([]);
    expect(second.ids).toEqual(first.ids);
    expect(canonical(second.themes)).toBe(canonical(first.themes));
  });

  test("keeps a theme that the owner made in Rex", () => {
    const own = { id: "custom-OWN", name: "Mine", appearance: "dark", createdAt: 1, palette: {} };
    const { themes } = mergeThemes([own], wanted, opts);
    expect(themes[0]).toEqual(own);
    expect(themes).toHaveLength(3);
  });

  test("puts new colors into the entry and keeps its id", () => {
    const first = mergeThemes([], wanted, opts);
    const edited = [{ ...wanted[0], palette: buildPalette(THEME.replace("#faf4ed", "#000000")) }, wanted[1]];
    const second = mergeThemes(first.themes, edited, opts);
    expect(second.changed).toEqual(["Day"]);
    expect(second.ids).toEqual(first.ids);
    expect(second.themes[0].palette.background).toEqual(color("#000000"));
  });

  test("does not match a theme of the other appearance", () => {
    const first = mergeThemes([], [wanted[0]], opts);
    const { themes } = mergeThemes(first.themes, [{ ...wanted[0], appearance: "dark" }], opts);
    expect(themes).toHaveLength(2);
  });
});

describe("plistValue", () => {
  const xml = [
    "<dict>",
    "\t<key>Workspace.customThemesX</key>",
    "\t<data>WFhY</data>",
    "\t<key>Workspace.customThemes</key>",
    "\t<data>",
    "\tW10=",
    "\t</data>",
    "\t<key>Workspace.lightThemeID</key>",
    "\t<string>custom-A</string>",
    "</dict>",
  ].join("\n");

  test("reads the data of a key whose name has dots", () => {
    expect(Buffer.from(plistValue(xml, "Workspace.customThemes", "data"), "base64").toString()).toBe("[]");
  });

  test("reads a string, and gives null for a key that is absent", () => {
    expect(plistValue(xml, "Workspace.lightThemeID", "string")).toBe("custom-A");
    expect(plistValue(xml, "Workspace.darkThemeID", "string")).toBeNull();
  });
});

describe("the theme names in the flake", () => {
  // Uncommented lines only: the Ghostty config keeps old themes as comments.
  const active = (body) => body.split("\n").filter((l) => !/^\s*#/.test(l));

  test("are the names in the theme line of the Ghostty config", () => {
    const ghostty = active(read(join(ROOT, "ghostty/.config/ghostty/config")))
      .map((l) => /^theme\s*=\s*light:([^,]+),dark:(.+?)\s*$/.exec(l))
      .filter(Boolean);
    const flake = active(read(join(ROOT, "nix-darwin/flake.nix")))
      .map((l) => /rex-themes\.mjs\} --light (\S+) --dark (\S+)/.exec(l))
      .filter(Boolean);
    expect(ghostty).toHaveLength(1);
    expect(flake).toHaveLength(1);
    expect(flake[0].slice(1, 3)).toEqual(ghostty[0].slice(1, 3));
  });
});
