#!/usr/bin/env node
// Copies Ghostty themes into the Rex app as custom themes, and selects them.
// Run during nix-darwin postActivation as the user (sudo -Hu bk):
//
//   bun rex-themes.mjs --light Dawnfox --dark Nightfox
//   bun rex-themes.mjs --light Dawnfox --dark Nightfox --dry-run
//
// Rex keeps its themes in the macOS preferences domain com.superlogical.rex,
// not in init.lua. The key Workspace.customThemes holds a JSON array as
// data, and Workspace.lightThemeID and Workspace.darkThemeID name the theme
// for each appearance. Rex does not document this format. It was read from
// the values that Rex 1.0.0 stored after Settings > Themes > Import Theme, so
// check it again after a major Rex release: import a theme by hand, and
// compare the stored entry with the output of --dry-run.
//
// The script is safe to run again and again. It finds an entry by the name
// of its Ghostty file and its appearance, and keeps the id of that entry.
// It does not touch any other custom theme. Rex reads the keys when it
// starts, so quit Rex and open it again after a change.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DOMAIN = 'com.superlogical.rex';
const THEMES_KEY = 'Workspace.customThemes';
const ID_KEYS = { light: 'Workspace.lightThemeID', dark: 'Workspace.darkThemeID' };
const DEFAULTS = '/usr/bin/defaults';

// Ghostty looks for a theme in the user's folder first, then in the app.
const themeDirs = () => [
  join(homedir(), '.config/ghostty/themes'),
  '/Applications/Ghostty.app/Contents/Resources/ghostty/themes',
];

// The keys of a Ghostty theme file, and the field of a Rex palette that
// each one fills.
const FIELDS = {
  background: 'background',
  foreground: 'foreground',
  'cursor-color': 'cursor',
  'cursor-text': 'cursorText',
  'selection-background': 'selectionBackground',
  'selection-foreground': 'selectionForeground',
};

/** A Rex color from a hex string such as "#faf4ed" or "faf4ed". */
export function color(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`"${hex}" is not a color of the form #rrggbb`);
  const [red, green, blue] = m.slice(1).map((h) => parseInt(h, 16) / 255);
  return { red, green, blue, alpha: 1, colorSpace: 'srgb' };
}

/** Colors 16 to 255 of the standard xterm palette, as Rex stores them. */
export function xtermBase() {
  const base = {};
  const gray = (v) => color('#' + v.toString(16).padStart(2, '0').repeat(3));
  const levels = [0, 95, 135, 175, 215, 255];
  const hex = (r, g, b) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 216; i++) {
    const [r, g, b] = [Math.floor(i / 36), Math.floor(i / 6) % 6, i % 6].map((n) => levels[n]);
    base[16 + i] = color(hex(r, g, b));
  }
  for (let i = 0; i < 24; i++) base[232 + i] = gray(8 + 10 * i);
  return base;
}

/** The colors of a Ghostty theme file: { palette: {n: hex}, fields: {key: hex} }. */
export function parseGhosttyTheme(text) {
  const palette = {};
  const fields = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === 'palette') {
      const m = /^(\d+)\s*=\s*(\S+)$/.exec(value);
      if (m) palette[Number(m[1])] = m[2];
    } else if (key in FIELDS) {
      fields[key] = value;
    }
  }
  return { palette, fields };
}

/** The palette object that Rex stores for a Ghostty theme file. */
export function buildPalette(text, name = 'the theme') {
  const { palette, fields } = parseGhosttyTheme(text);
  const missing = [
    ...Array.from({ length: 16 }, (_, n) => n).filter((n) => !(n in palette)).map((n) => `palette ${n}`),
    ...Object.keys(FIELDS).filter((k) => !(k in fields)),
  ];
  if (missing.length) throw new Error(`${name} does not set: ${missing.join(', ')}`);
  const out = {
    ansi: Array.from({ length: 16 }, (_, n) => color(palette[n])),
    paletteBase: xtermBase(),
    paletteGenerate: false,
    paletteHarmonious: false,
    paletteOverrides: {},
  };
  // A theme can set colors above 15 too. They replace the xterm values.
  for (const [n, hex] of Object.entries(palette)) {
    if (Number(n) >= 16 && Number(n) <= 255) out.paletteBase[n] = color(hex);
  }
  for (const [key, field] of Object.entries(FIELDS)) out[field] = color(fields[key]);
  return out;
}

/** JSON text with the keys in order, to compare two values. */
export const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]]))
      : x,
  );

/**
 * Puts the wanted themes into the stored list.
 * wanted: [{ name, appearance: 'light' | 'dark', palette }]
 * Returns { themes, ids: { light, dark }, changed: [names] }.
 */
export function mergeThemes(existing, wanted, { newId = () => `custom-${randomUUID().toUpperCase()}`, now = Date.now() } = {}) {
  const themes = existing.map((t) => ({ ...t }));
  const ids = {};
  const changed = [];
  for (const { name, appearance, palette } of wanted) {
    let entry = themes.find((t) => t.source?.ghosttyFile?.fileName === name && t.appearance === appearance);
    if (!entry) {
      entry = {
        id: newId(),
        name,
        appearance,
        // Seconds from 2001-01-01, the reference date of a Swift Date.
        createdAt: now / 1000 - 978307200,
        source: { ghosttyFile: { fileName: name } },
        palette,
      };
      themes.push(entry);
      changed.push(name);
    } else if (canonical(entry.palette) !== canonical(palette)) {
      entry.palette = palette;
      changed.push(name);
    }
    ids[appearance] = entry.id;
  }
  return { themes, ids, changed };
}

/** The value of a key in the XML that `defaults export` prints, or null. */
export function plistValue(xml, key, type) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`<key>${esc}</key>\\s*<${type}>([\\s\\S]*?)</${type}>`).exec(xml);
  return m ? m[1] : null;
}

function findTheme(name) {
  for (const dir of themeDirs()) {
    const file = join(dir, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  throw new Error(`no Ghostty theme named ${name} in ${themeDirs().join(' or ')}`);
}

function main(argv) {
  const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const names = { light: arg('--light'), dark: arg('--dark') };
  const dryRun = argv.includes('--dry-run');
  if (!names.light || !names.dark) {
    throw new Error('usage: rex-themes.mjs --light NAME --dark NAME [--dry-run]');
  }

  const wanted = Object.entries(names).map(([appearance, name]) => ({
    name,
    appearance,
    palette: buildPalette(findTheme(name), name),
  }));

  // The export is empty when Rex did not write the domain yet.
  const xml = execFileSync(DEFAULTS, ['export', DOMAIN, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const stored = plistValue(xml, THEMES_KEY, 'data');
  // A list that does not parse stops the script here, before any write,
  // so the themes that the owner made in Rex are not lost.
  const existing = stored === null ? [] : JSON.parse(Buffer.from(stored, 'base64').toString('utf8'));
  if (!Array.isArray(existing)) throw new Error(`${THEMES_KEY} is not a list`);

  const { themes, ids, changed } = mergeThemes(existing, wanted);
  const writes = [];
  if (changed.length) {
    const hex = Buffer.from(JSON.stringify(themes), 'utf8').toString('hex');
    writes.push([`${THEMES_KEY} (${changed.join(', ')})`, ['write', DOMAIN, THEMES_KEY, '-data', hex]]);
  }
  for (const [appearance, key] of Object.entries(ID_KEYS)) {
    if (plistValue(xml, key, 'string') !== ids[appearance]) {
      writes.push([`${key} = ${names[appearance]}`, ['write', DOMAIN, key, '-string', ids[appearance]]]);
    }
  }

  for (const [label, args] of writes) {
    if (!dryRun) execFileSync(DEFAULTS, args);
    console.log(`rex-themes: ${dryRun ? 'would write' : 'wrote'} ${label}`);
  }
  if (writes.length && !dryRun) console.log('rex-themes: quit Rex and open it again to see the change');
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`rex-themes: ${err.message}`);
    process.exit(1);
  }
}
