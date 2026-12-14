#!/usr/bin/env node
// Puts the stow link for karabiner.json back when Karabiner replaced it.
// Run during nix-darwin postActivation as the user (sudo -Hu bk), before stow:
//
//   bun karabiner-relink.mjs
//   bun karabiner-relink.mjs --dry-run
//   bun karabiner-relink.mjs --live PATH --tracked PATH
//
// Karabiner-Elements writes ~/.config/karabiner/karabiner.json again when a
// setting changes in its window. It writes a new file and renames it over
// the old one, so the stow link becomes a real file. Stow then finds a
// conflict in the karabiner package. Stow links all packages or none, so
// that one file stops each other package too, and no new tracked file
// reaches $HOME.
//
// This script looks at the live file before stow runs:
//
//   a link, or no file        it does nothing. Stow handles these.
//   a real file, same content it puts the link back.
//   a real file, other content it changes nothing, says so, and exits 1.
//
// "Same content" means the same JSON value. Karabiner writes the keys of an
// object in its own order, so the bytes differ when the settings do not. The
// order of a list has a meaning in Karabiner, so the script keeps it.
//
// The script makes the link under a second name and renames it over the
// real file. Karabiner watches the directory, and it never sees a moment
// with no karabiner.json. The link is the relative link that stow makes, so
// the restow that follows takes it as its own.
import { lstatSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const HOME = homedir();
export const LIVE = join(HOME, '.config/karabiner/karabiner.json');
export const TRACKED = join(HOME, 'src/dotfiles/karabiner/.config/karabiner/karabiner.json');

/** JSON text with the keys of each object in order. A list keeps its order. */
export const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]]))
      : x,
  );

/** True when the two texts hold the same JSON value. Bad JSON is never the same. */
export function sameSettings(liveText, trackedText) {
  try {
    return canonical(JSON.parse(liveText)) === canonical(JSON.parse(trackedText));
  } catch {
    return false;
  }
}

/** The kind of the file at `path`: 'missing', 'link', 'file' or 'other'. */
export function kindOf(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    throw err;
  }
  if (stat.isSymbolicLink()) return 'link';
  return stat.isFile() ? 'file' : 'other';
}

/**
 * Decides what to do, and changes nothing.
 * Returns { action, why }. The action is 'none', 'relink' or 'differs'.
 */
export function plan(live, tracked) {
  const kind = kindOf(live);
  if (kind === 'missing') return { action: 'none', why: 'no live file' };
  if (kind === 'link') return { action: 'none', why: 'the live file is a link' };
  if (kind !== 'file') return { action: 'differs', why: 'the live path is not a file' };
  if (kindOf(tracked) !== 'file') return { action: 'differs', why: 'the tracked file is missing' };
  return sameSettings(readFileSync(live, 'utf8'), readFileSync(tracked, 'utf8'))
    ? { action: 'relink', why: 'a real file with the tracked settings' }
    : { action: 'differs', why: 'a real file with other settings' };
}

/** Replaces the real file with the relative link to the tracked file, in one rename. */
export function relink(live, tracked) {
  const next = `${live}.relink`;
  rmSync(next, { force: true });
  symlinkSync(relative(dirname(live), tracked), next);
  renameSync(next, live);
}

export function parseArgs(argv) {
  const opts = { live: LIVE, tracked: TRACKED, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--live' || arg === '--tracked') {
      const value = argv[i + 1];
      if (!value) throw new Error(`${arg} needs a path`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

export function main(argv) {
  const { live, tracked, dryRun } = parseArgs(argv);
  const { action, why } = plan(live, tracked);
  if (action === 'none') return 0;
  if (action === 'relink') {
    if (dryRun) {
      console.log(`karabiner-relink: would link ${live} again (${why})`);
      return 0;
    }
    relink(live, tracked);
    console.log(`karabiner-relink: linked ${live} again (${why})`);
    return 0;
  }
  console.error(
    [
      `karabiner-relink: ${live} is not the stow link (${why}).`,
      'Stow links no package until this is fixed.',
      `To keep the live settings, copy the file over ${tracked} and commit it. Then remove the live file.`,
      'To drop the live settings, remove the live file.',
      'Then run the switch again.',
    ].join('\n'),
  );
  return 1;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`karabiner-relink: ${err.message}`);
    process.exit(2);
  }
}
