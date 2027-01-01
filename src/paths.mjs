// Is one path really below another? For the photos in the data folder, and for the scripts that .cmd files on Windows lead to.
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** Where a path really leads, spelled the way the system spells it. What is not there yet counts from the nearest folder that is. null: cannot be told. */
function canonical(full) {
  for (let at = full, rest = []; ; at = path.dirname(at)) {
    try { return path.join(realpathSync.native(at), ...rest); } catch (e) {
      if (e.code !== 'ENOENT' || at === path.dirname(at) || lstatSync(at, { throwIfNoEntry: false })) return null; // the last one: a link to nowhere, which a write would follow
    }
    rest.unshift(path.basename(at));
  }
}
/** The names a full path is made of. Only the letter of a Windows drive is the same either way: a folder there can tell "Job" and "job" apart. Elsewhere "\" is part of a name. */
export const segments = (full, platform = process.platform) => (platform === 'win32' ? full.replace(/^[a-z]:/, (drive) => drive.toUpperCase()).replace(/[\\/]+$/, '').split(/[\\/]/) : full.replace(/\/+$/, '').split('/'));
/** Is full below root, name by name and exactly as written? Not path.relative: on Windows that one does not look at capitals. */
export const isBelow = (root, full, platform) => { const above = segments(root, platform), all = segments(full, platform); return all.length > above.length && above.every((name, i) => name === all[i]); };
/** Is this path strictly inside dir, also after following links? One with ".." in it never is: what that means depends on who follows it. */
export function inside(dir, target) {
  if (typeof target !== 'string' || !target || target.includes('\0') || target.split(/[\\/]/).includes('..')) return false;
  try { const root = canonical(path.resolve(dir)), full = canonical(path.resolve(dir, target)); return !!root && !!full && isBelow(root, full); } catch { return false; }
}
