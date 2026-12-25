// Breeding toward a recording: a short search from the open sound for ones that measure closer to it
// (docs/sound-match-design.md §3). Each try is a targeted nudge (nudge.js) or a small mutation
// (breed.js) of one of the best sounds so far; `score` plays and measures it (match.js). No DOM or
// audio here, so the tests can run it with a made-up score (tools/matchtest.mjs).
import { mutateSound, rngOf } from './breed.js';
import { nudgesFor } from './nudge.js';
import { PART_WEIGHTS } from '../core/soundprint.js';

export const TRIES = 36;

// score(patch) → { match, parts, print } or null (silent, or it wouldn't play).
// Returns { parent, found }: the parent scored, and every sound tried that measured closer, best first,
// each { patch, match, notes }. A sound another found one was made from is left out (its child beat it).
export async function searchToward({ patch, target, score, wild = false, seed = 1, tries = TRIES, stop = () => false, onTry = () => {} }) {
  const rng = rngOf(`t:${seed}`), first = await score(patch);
  if (!first || stop()) return { parent: first, found: [] };
  const entry = (p, s, notes, from) => {
    const need = Object.fromEntries(s.parts.map(x => [x.key, (100 - x.score) * PART_WEIGHTS[x.key]]));
    // The nudges for the parts that cost the most go first ("together" before them all).
    const todo = nudgesFor(p, target, s.print).sort((a, b) => (b.key === 'together') - (a.key === 'together') || (need[b.part] || 0) - (need[a.part] || 0));
    return { patch: p, match: s.match, parts: s.parts, notes, from, todo };
  };
  const pool = [entry(patch, first, [], null)], seen = new Set([JSON.stringify(patch)]);
  for (let k = 0; k < tries && !stop(); k++) {
    pool.sort((a, b) => b.match - a.match);
    // Mostly from the best so far, now and then from the next two, so it doesn't stick at the first hill.
    const base = pool[Math.min(pool.length - 1, rng.weighted([[0, 6], [1, 2], [2, 1]]))];
    let made = null;
    if (base.todo.length && rng() < 0.7) { const n = base.todo.shift(); made = { patch: n.patch, notes: [n.note] }; }
    else made = mutateSound(base.patch, { amount: wild ? rng.range(0.15, 0.55) : rng.range(0.05, 0.18), seed: `${seed}:${k}` });
    const json = JSON.stringify(made.patch);
    if (!seen.has(json)) {
      seen.add(json);
      const s = await score(made.patch);
      if (stop()) break;
      // A new best is played once more: the same sound measures differently each time (Drift, beating
      // oscillators), and one lucky render would lead the rest of the search astray.
      if (s && s.match > pool[0].match) { const b = await score(made.patch); if (b) s.match = (s.match + b.match) / 2; }
      if (stop()) break;
      if (s) pool.push(entry(made.patch, s, [...base.notes, ...made.notes], base));
    }
    onTry(k + 1, Math.round(Math.max(...pool.map(e => e.match))));
  }
  const better = pool.filter(e => e.from && e.match > first.match).sort((a, b) => b.match - a.match);
  const beaten = new Set();
  for (const e of better) for (let a = e.from; a; a = a.from) if (e.match >= a.match) beaten.add(a);
  return { parent: first, found: [...better.filter(e => !beaten.has(e)), ...better.filter(e => beaten.has(e))].map(({ patch: p, match, notes }) => ({ patch: p, match, notes })) };
}
