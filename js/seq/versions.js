// Your own versions of a song (docs/sharing.md): kept in this browser as you work, so you can get
// back to any of them. Not the shared versions (song.shared, made when you share), and never put in
// a share or a file. One list per song, by its id, in IndexedDB (core/kv.js: 'song.versions.<id>'),
// newest last:
//   { at: ISO time (UTC, with its Z), why: 'saved' | 'working' | 'shared' | 'before', name, doc: the song as JSON,
//     n?, label? (the shared version it was, when it was one) }
// why: saved = you saved it; working = kept every 10 minutes of unsaved work; shared = you shared
// it; before = what you had when a newer shared version was opened over it.
// The list logic has no DOM (tools/seqtest.mjs); load/keep use IndexedDB.
import { kv } from '../core/kv.js';

export const MAX_VERSIONS = 100;
export const WORKING_MS = 10 * 60 * 1000;
const key = id => `song.versions.${id}`;

// The list with a new entry. The same song as the newest entry isn't kept twice (that entry takes
// the new reason when it says more: a save, a share). Over MAX_VERSIONS, the oldest 'working' entry
// goes first, then the oldest of any.
export function withVersion(list, entry, max = MAX_VERSIONS) {
  const out = [...list], last = out.at(-1);
  if (last && last.doc === entry.doc) {
    if (entry.why !== 'working') out[out.length - 1] = { ...last, ...entry, at: last.at, why: rank(entry.why) >= rank(last.why) ? entry.why : last.why };
    return out;
  }
  out.push(entry);
  while (out.length > max) {
    const i = out.findIndex(v => v.why === 'working');
    out.splice(i >= 0 && i < out.length - 1 ? i : 0, 1);
  }
  return out;
}
const rank = why => ({ working: 0, before: 1, saved: 2, shared: 3 }[why] ?? 0);

export const WHY_TEXT = { saved: 'Saved', working: 'Kept while you worked', shared: 'Shared', before: 'Yours, before a newer version was opened' };
export function versionTitle(v) {
  return v.why === 'shared' ? `Shared as version ${v.n}${v.label ? ` “${v.label}”` : ''}` : WHY_TEXT[v.why] || 'Kept';
}

export async function loadVersions(id) {
  if (!id) return [];
  const list = await kv.get(key(id), []);
  return Array.isArray(list) ? list.filter(v => v && typeof v.doc === 'string' && typeof v.at === 'string') : [];
}
// Keeps the song (an object with an id) as a version; returns the list. One at a time, so a save
// and a share together don't lose either.
let queue = Promise.resolve();
export function keepVersion(song, why, extra = {}) {
  if (!song?.id) return Promise.resolve([]);
  const entry = { at: new Date().toISOString(), why, name: song.name, doc: JSON.stringify(song), ...extra };
  queue = queue.then(async () => {
    const list = withVersion(await loadVersions(song.id), entry);
    await kv.set(key(song.id), list);
    return list;
  }).catch(() => []);
  return queue;
}
