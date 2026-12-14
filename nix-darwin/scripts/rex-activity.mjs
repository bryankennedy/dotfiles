#!/usr/bin/env node
// Sets what the Rex app does when a program reports a status.
// Run during nix-darwin postActivation as the user (sudo -Hu bk):
//
//   bun rex-activity.mjs
//   bun rex-activity.mjs --dry-run
//
// A program in a Rex terminal, such as a coding agent, reports a status:
// working, blocked, error or done. Settings > Notifications > Program
// Activity has one row for each status. Rex keeps the rows in the macOS
// preferences domain com.superlogical.rex, in the key
// Workspace.programActivityStatusPreferences. The value is a JSON object as
// data, which the CustomUserPreferences block of the flake cannot write.
//
// For blocked, error and done, this script turns on the tab mark, the system
// notification, the sound and the Dock badge. Rex does not document this
// format. It was read from the value that Rex 1.0.0 stored after a change of
// each row, so check it again after a major Rex release: change a row by
// hand, and compare the stored value with the output of --dry-run.
//
// The script is safe to run again and again. It keeps the sound that the
// owner chose for a status, and it does not touch the working status. Rex
// reads the key when it starts, so quit Rex and open it again after a change.
import { execFileSync } from 'node:child_process';

export const DOMAIN = 'com.superlogical.rex';
export const KEY = 'Workspace.programActivityStatusPreferences';
const DEFAULTS = '/usr/bin/defaults';

// The statuses that this script sets, each with the sound that Rex itself
// gives it. The sound goes into a new entry only.
export const SOUNDS = { blocked: 'attention', error: 'error', done: 'success' };

// The switches of one row, all on.
export const ON = {
  isEnabled: true,
  showsInTabs: true,
  showsNotification: true,
  playsSound: true,
  badgesDockIcon: true,
};

/** JSON text with the keys in order, to compare two values. */
export const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]]))
      : x,
  );

/**
 * Turns the switches on for each status in `sounds`.
 * Returns { statuses, changed: [names] }. An entry for any other status
 * stays as it is.
 */
export function mergeStatuses(existing, sounds = SOUNDS) {
  const statuses = { ...existing };
  const changed = [];
  for (const [name, sound] of Object.entries(sounds)) {
    const next = { sound, ...existing[name], ...ON };
    if (canonical(existing[name]) !== canonical(next)) changed.push(name);
    statuses[name] = next;
  }
  return { statuses, changed };
}

/** The value of a key in the XML that `defaults export` prints, or null. */
export function plistValue(xml, key, type) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`<key>${esc}</key>\\s*<${type}>([\\s\\S]*?)</${type}>`).exec(xml);
  return m ? m[1] : null;
}

/** The stored object from the base64 text of the data value. */
export function parseStored(base64) {
  if (base64 === null) return {};
  const value = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${KEY} is not an object`);
  }
  return value;
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  // The export is empty when Rex did not write the domain yet.
  const xml = execFileSync(DEFAULTS, ['export', DOMAIN, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  // A value that does not parse stops the script here, before any write, so
  // the choices that the owner made in Rex are not lost.
  const existing = parseStored(plistValue(xml, KEY, 'data'));
  const { statuses, changed } = mergeStatuses(existing);
  if (!changed.length) return;
  const hex = Buffer.from(JSON.stringify(statuses), 'utf8').toString('hex');
  if (!dryRun) execFileSync(DEFAULTS, ['write', DOMAIN, KEY, '-data', hex]);
  console.log(`rex-activity: ${dryRun ? 'would write' : 'wrote'} ${KEY} (${changed.join(', ')})`);
  if (!dryRun) console.log('rex-activity: quit Rex and open it again to see the change');
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`rex-activity: ${err.message}`);
    process.exit(1);
  }
}
