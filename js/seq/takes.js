// Takes (no page; tools/seqtest.mjs, tools/jamtest.mjs). The Jam view's loops are made from what you
// played over a pass (passNotes, takeLoop). Arrange's takes are kept in the song: with ● Rec on and a
// track armed, what you play is recorded in song time and cut each time the loop region comes round
// (one take per pass); nothing in the song changes until you use one. Recent playing records
// everything too, so takes not used aren't lost.
import { requantize, STEP } from '../jam/model.js';
import { barTicks, meterAt } from './model.js';
import { chordAt, followNotes } from './chords.js';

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

// ---- takes kept in the song (docs/recording-design.md §3–4) ----
// A track's `takes`: [{ id, n, from, to, notes: [{ t, len, note, vel }], made, pass? }]: from/to in
// song ticks (from the top), t from `from` (a little negative for a note played just ahead of the
// downbeat), len in ticks (it may run past `to`: a note held across the cut keeps its length), made =
// when (ms), pass = which time round the loop region (none for a take of the song played through).
export const MAX_SONG_TAKES = 24; // per track; the oldest go first

const int = (v, lo, hi) => Number.isFinite(+v) ? Math.max(lo, Math.min(hi, Math.round(+v))) : null;
export function cleanTakes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    const from = int(x?.from, 0, 1e7), to = int(x?.to, 0, 1e7);
    if (from === null || to === null || to <= from || !Array.isArray(x.notes)) continue;
    const notes = x.notes.map(n => ({ t: int(n?.t, -EARLY, to - from), len: int(n?.len, 1, 1e6), note: int(n?.note, 0, 127), vel: int(n?.vel, 1, 127) }))
      .filter(n => n.t !== null && n.len !== null && n.note !== null && n.vel !== null).slice(0, 4000);
    if (!notes.length) continue;
    out.push({ id: String(x.id || `t${from}-${out.length}`).slice(0, 24), n: int(x.n, 1, 1e6) ?? out.length + 1, from, to, notes,
      made: int(x.made, 0, 1e14) ?? 0, ...(int(x.pass, 1, 1e6) ? { pass: int(x.pass, 1, 1e6) } : {}),
      ...(int(x.long, 1, 1e7) && int(x.at, 0, 1e7) !== null ? { long: int(x.long, 1, 1e7), at: int(x.at, 0, 1e7) } : {}), // a long take (the Jam view)
      ...(typeof x.saved === 'string' && /^[A-Z]{1,2}$/.test(x.saved) ? { saved: x.saved } : {}) }); // the pattern it was saved as
  }
  return out.slice(-MAX_SONG_TAKES);
}

// Adds a take to a track (numbered after the newest), dropping the oldest past MAX_SONG_TAKES. → the take.
export function addTake(track, take) {
  track.takes ||= [];
  const n = Math.max(0, ...track.takes.map(x => x.n)) + 1;
  const t = { id: `t${Date.now().toString(36)}${n}`, n, ...take };
  track.takes.push(t);
  while (track.takes.length > MAX_SONG_TAKES) track.takes.shift();
  return t;
}

// One pass of a recording as a take: `played` = [{ pos, len, note, vel }] (pos in song ticks), the
// pass heard from `start` to `end` (song ticks), rounded out to `unit` (a beat) and kept inside the
// loop region when there is one. → { from, to, notes } or null when nothing was played.
export function passTake(played, start, end, unit = 96, region = null) {
  if (!played.length) return null;
  let from = Math.floor(start / unit) * unit, to = Math.ceil(end / unit) * unit;
  if (region) { from = Math.max(from, region.from); to = Math.min(to, region.to); }
  if (to <= from) to = from + unit;
  const notes = played.map(p => ({ t: Math.max(-EARLY, Math.round(p.pos - from)), len: Math.max(MIN_LEN, Math.round(p.len)), note: p.note, vel: Math.max(1, Math.min(127, Math.round(p.vel))) }))
    .filter(n => n.t < to - from).sort((a, b) => a.t - b.t || a.note - b.note);
  return notes.length ? { from, to, notes } : null;
}

// Stacks takes into lanes: passes over the same bars go under each other, takes of different bars
// can share a lane. → lane index per take (same order).
export function takeLanes(takes) {
  const ends = [], out = new Array(takes.length);
  takes.map((x, i) => [x, i]).sort((a, b) => a[0].from - b[0].from || a[0].n - b[0].n).forEach(([x, i]) => {
    let k = ends.findIndex(e => e <= x.from);
    if (k < 0) { k = ends.length; ends.push(0); }
    ends[k] = x.to;
    out[i] = k;
  });
  return out;
}

// A take cut at the section lines (`offs`: where each section starts, the song's end last): for each
// section it covers, the piece `{ si, len, from, to, notes }`, with from/to (the bars the take covers)
// and the notes' `pos` in ticks from the section's top, timing helped onto sixteenths like a Jam loop.
export function takeBoxes(take, offs, q = { mode: 'light', grid: STEP }) {
  const out = [];
  for (let si = 0; si < offs.length - 1; si++) {
    const a = offs[si], b = offs[si + 1];
    if (take.to <= a || take.from >= b) continue;
    const L = b - a, from = Math.max(a, take.from) - a, to = Math.min(b, take.to) - a;
    const at = n => take.from + Math.max(0, n.t); // a note played just ahead of the downbeat counts on it
    const notes = take.notes.filter(n => at(n) >= a + from && at(n) < a + to)
      .map(n => ({ pos: at(n) - a, raw: at(n) - a, len: Math.min(n.len, L), note: n.note, vel: n.vel }));
    const snapped = notes.length ? requantize({ offset: 0, length: L, notes }, q).notes.filter(n => !n.mute) : [];
    out.push({ si, len: L, from, to, notes: snapped.map(n => ({ pos: n.pos, len: n.len, note: n.note, vel: n.vel })) });
  }
  return out;
}

// What a box plays over its section, as notes from the section's top: its pattern as one loop
// (loops.js loopFromPattern) repeated from the box's shift, heard only inside its crop (`clip`).
export function boxNotes(loop, len, clip = null) {
  if (!loop?.notes?.length) return [];
  const L = loop.length, a = clip ? clip.from : 0, b = clip ? clip.to : len, out = [];
  let start = clip?.shift || 0;
  while (start > 0) start -= L;
  for (; start < len; start += L) for (const n of loop.notes) {
    const p = start + n.pos;
    if (p >= a && p < b) out.push({ pos: p, len: Math.max(1, Math.min(n.len, b - p)), note: n.note, vel: n.vel });
  }
  return out;
}

// A box's notes (boxNotes, from the top of section `si`) at the pitches heard there: moved to the
// chords as the engine does on a track that follows them.
export function heardNotes(song, ti, si, notes) {
  const t = song.tracks[ti], bar = barTicks(meterAt(song, si));
  if (!t.follow || !song.chords) return notes;
  const top = song.song.slice(0, si).reduce((n, s) => n + s.bars, 0), together = new Map();
  for (const n of notes) together.set(n.pos, [...(together.get(n.pos) || []), n]);
  return [...together].flatMap(([pos, ns]) => {
    const k = top + Math.floor(pos / bar), frac = (pos % bar) / bar, at = chordAt(song.chords, k, frac);
    const to = followNotes(song, t, ns.map(n => n.note), at && { chord: at.chord, text: song.chords, from: song.written ? chordAt(song.written, k, frac)?.chord ?? null : null });
    return to ? ns.map(n => ({ ...n, note: to.get(n.note) })) : ns;
  });
}

// A box with a piece of a take in it, as one loop as long as the section: the take's notes in place
// of the box's over the bars the take covers ('replace'), or on top of them ('add').
export function boxLoop(box, piece, mode = 'replace') {
  const keep = mode === 'add' ? box : box.filter(n => n.pos < piece.from || n.pos >= piece.to);
  const notes = [...keep, ...piece.notes].map(n => ({ pos: n.pos, raw: n.pos, len: n.len, note: n.note, vel: n.vel }))
    .sort((x, y) => x.pos - y.pos || x.note - y.note);
  return { offset: 0, length: piece.len, notes, q: { mode: 'off', grid: STEP } };
}

// Splits a take at song tick `at`: → [the part before, the part after] ({ from, to, notes }), or null
// when `at` isn't inside it. A note held across the split stays in the first part with its length.
export function splitTake(take, at) {
  if (!(at > take.from && at < take.to)) return null;
  const d = at - take.from;
  const a = { from: take.from, to: at, notes: take.notes.filter(n => n.t < d) };
  const b = { from: at, to: take.to, notes: take.notes.filter(n => n.t >= d).map(n => ({ ...n, t: n.t - d })) };
  return [a, b];
}

// Crops a take to [from, to) (song ticks): notes outside go; a note just ahead of the new start
// (EARLY) stays on its downbeat. → { from, to, notes } (notes may be empty).
export function cropTake(take, from, to) {
  const d = from - take.from;
  return { from, to, notes: take.notes.map(n => ({ ...n, t: n.t - d })).filter(n => n.t >= -EARLY && n.t < to - from) };
}

// A whole take as one loop (for a pattern of its own): as long as the take, at most `max` ticks,
// from its start, timing helped onto sixteenths like a Jam loop.
export function takeAsLoop(take, max = Infinity, q = { mode: 'light', grid: STEP }) {
  const L = Math.min(take.to - take.from, max);
  const notes = take.notes.filter(n => Math.max(0, n.t) < L)
    .map(n => { const raw = Math.max(0, n.t); return { pos: raw, raw, len: Math.min(n.len, L), note: n.note, vel: n.vel }; });
  return notes.length ? requantize({ offset: 0, length: L, notes }, q) : null;
}

// ---- long takes (the Jam view's ● Rec): one take of everything played while a section repeated.
// `long` = the section's length and `at` = where it starts (song ticks); `from` is where the take
// started in it, and its notes run on in the time they were played (t can pass the section's end).

// A long take cut at each time round the section: → [{ from, to, notes, pass }], each placed over
// the section (like Arrange's takes, one per pass); passes with no notes are left out.
export function longPasses(take) {
  const L = take.long, base = take.from - take.at, out = [];
  if (!L) return out;
  const first = Math.floor(base / L), last = Math.floor((base + take.to - take.from - 1) / L);
  // A note played just ahead of the section's top belongs to the next time round.
  const passOf = n => Math.min(last, Math.max(first, Math.floor((base + n.t + EARLY) / L)));
  for (let k = first; k <= last; k++) {
    const a = Math.max(k * L, base), b = Math.min((k + 1) * L, base + take.to - take.from);
    const notes = take.notes.filter(n => passOf(n) === k).map(n => ({ ...n, t: base + n.t - a }));
    if (notes.length) out.push({ from: take.at + a - k * L, to: take.at + b - k * L, notes, pass: k - first + 1 });
  }
  return out;
}

// A long take as a pattern for a section of its own, from the bar it started in: → { loop, bars }
// with the loop as long as those bars (at most `cap` ticks), notes where they fall in the bar.
export function longSectionLoop(take, bar, cap = Infinity) {
  const lead = take.long ? (((take.from - take.at) % take.long) + take.long) % take.long % bar : 0;
  const bars = Math.max(1, Math.min(Math.floor(cap / bar), Math.ceil((lead + take.to - take.from) / bar)));
  const L = bars * bar;
  const notes = take.notes.map(n => { const raw = lead + Math.max(0, n.t); return { pos: raw, raw, len: Math.min(n.len, L), note: n.note, vel: n.vel }; }).filter(n => n.raw < L);
  return { bars, loop: requantize({ offset: 0, length: L, notes }, { mode: 'light', grid: STEP }) };
}
