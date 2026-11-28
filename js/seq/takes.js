// Takes (no page; tools/seqtest.mjs): while a section repeats in Arrange (⟳ Loop it) and a track is
// armed, what you play over each pass is kept as a take of that section on that track. Nothing in
// the song changes until you pick one (the panel beside Arrange); a picked take becomes the section's
// pattern on that track, as a loop (js/jam/model.js format), so its timing is kept and can be
// tightened like any loop. Recent playing records everything too, so takes not used aren't lost.
import { requantize, STEP } from '../jam/model.js';

export const MAX_TAKES = 12; // per section and track; the oldest go first
export const EARLY = 12; // ticks: a note this close before a pass starts was played on its downbeat
const MIN_LEN = 6;

// The notes of one pass ([start, start + length) on the clock, moved EARLY ticks earlier), from
// what was played ([{ t, off (null = still held), note, vel }] in ticks): [{ raw, len, note, vel }],
// raw from the pass's start (a note played just ahead of the downbeat is a little negative).
export function passNotes(played, start, length) {
  return played.filter(p => p.t >= start - EARLY && p.t < start + length - EARLY).map(p => ({
    raw: Math.round(p.t - start),
    len: Math.max(MIN_LEN, Math.min(length, Math.round((p.off ?? start + length) - p.t))),
    note: p.note,
    vel: Math.max(1, Math.min(127, Math.round(p.vel))),
  }));
}

// A take as a loop for loops.js (from the pattern's start), its timing helped onto sixteenths
// like a Jam loop made with Timing help: notes close to the grid go onto it, others stay.
export function takeLoop(take, q = { mode: 'light', grid: STEP }) {
  const L = take.length, mod = v => ((v % L) + L) % L;
  const notes = take.notes.map(n => ({ pos: mod(n.raw), raw: mod(n.raw), len: n.len, note: n.note, vel: n.vel }));
  return requantize({ offset: 0, length: L, notes }, q);
}

// Keeps a take in a list (newest last), dropping the oldest past MAX_TAKES but never `keep` (the one
// in use). → the list.
export function keepTake(list, take, keep = null) {
  list.push(take);
  while (list.length > MAX_TAKES) {
    const k = list.findIndex(x => x.n !== keep);
    list.splice(k, 1);
  }
  return list;
}
