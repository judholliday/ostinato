// Always-on capture: everything played on the keyboard is kept, split into takes at silences, and
// can be turned into a pattern or a .mid file afterwards. No DOM here.
//
// Raw events: { t: wall-clock ms, type: 'on' | 'off' | 'ped', n (note, or 1/0 for the pedal), v,
//   tick?, run?, bpm? }. tick/run/bpm are set when the sequencer was playing: the engine's tick at
// that moment, which playback run it was, and its tempo. A take played entirely along with one run
// is "synced": its notes land exactly on the sequencer's bars.
import { TICKS_PER_BEAT, TICKS_PER_BAR, MAX_STEPS, cleanPattern, barTicks, meterParts } from './model.js';

export const GAP_MS = 4000; // this much silence ends a take

// Pairs note-ons with note-offs. The sustain pedal holds released notes until it comes up.
// Notes still held at the end last until `now`.
export function notesOf(events, now = Infinity) {
  const open = new Map(), sustained = [], notes = [];
  let pedal = false;
  const close = (n, e) => {
    n.dur = Math.max(1, e.t - n.t);
    if (n.tick !== undefined && e.tick !== undefined && e.run === n.run) n.dticks = Math.max(1, e.tick - n.tick);
    notes.push(n);
  };
  for (const e of events) {
    if (e.type === 'on') {
      if (open.has(e.n)) close(open.get(e.n), e); // same key again without a release
      const i = sustained.findIndex(n => n.note === e.n);
      if (i >= 0) close(sustained.splice(i, 1)[0], e);
      open.set(e.n, { t: e.t, note: e.n, vel: e.v, tick: e.tick, run: e.run, bpm: e.bpm });
    } else if (e.type === 'off') {
      const n = open.get(e.n);
      if (!n) continue;
      open.delete(e.n);
      if (pedal) sustained.push(n); else close(n, e);
    } else if (e.type === 'ped') {
      pedal = !!e.n;
      if (!pedal) for (const n of sustained.splice(0)) close(n, e);
    }
  }
  const end = { t: Math.min(now, events.at(-1)?.t ?? 0) };
  for (const n of [...open.values(), ...sustained]) { n.open = true; close(n, end); }
  return notes.sort((a, b) => a.t - b.t || a.note - b.note);
}

// Groups notes into takes separated by at least `gap` ms of silence (nothing sounding). Notes
// starting inside one of `ranges` ([{ start, end, kind }], e.g. a performance recorded with the
// sequencer) form one take however long their rests.
export function splitTakes(notes, gap = GAP_MS, ranges = []) {
  const takes = [];
  let cur = null, end = -Infinity, curRange = null;
  for (const n of notes) {
    const range = ranges.find(r => n.t >= r.start && n.t <= r.end) || null;
    if (!cur || range !== curRange || (!range && n.t > end + gap)) {
      cur = { notes: [], range }; takes.push(cur); end = -Infinity; curRange = range;
    }
    cur.notes.push(n);
    end = Math.max(end, n.t + n.dur);
  }
  for (const take of takes) {
    const ns = take.notes, first = ns[0];
    take.id = first.t;
    take.start = first.t;
    take.end = Math.max(...ns.map(n => n.t + n.dur));
    take.open = ns.some(n => n.open);
    take.synced = ns.every(n => n.tick !== undefined && n.run === first.run);
    if (take.range) { take.kind = take.range.kind; take.id = take.range.start; take.open ||= !take.range.end || take.range.end === Infinity; }
    delete take.range;
    if (take.synced) take.bpm = first.bpm;
  }
  return takes;
}

// Note starts closer together than this are one chord.
const CHORD_MS = 50;

// A best guess at the tempo of a take played without the sequencer, and the meter that goes with
// it, taking the first note as a downbeat. Tried: every tempo (60-180) whose 16th-note grid the note
// starts fit nearly as well as the best (within GRID_MS; twice or half as fast, or ¾ as fast when the
// notes fall on quarters, fit as well). Each is scored by how well the grid fits, how clearly a
// meter repeats at it (guessMeter's score: a wrong tempo makes the bars come round unevenly), a cost
// for notes off the beats and eighths (a tempo that puts plain quarter notes on dotted eighths is
// unlikely), and closeness to `prefer` (e.g. the song's tempo). Returns { bpm, meter: guessMeter's
// result at that tempo }, or null with too few notes to tell. Measured on generated takes (tools/
// metertest.mjs): the meter right 98% of the time, up from 69% when the tempo was guessed alone.
const GRID_MS = 22; // how far off a sixteenth a note may be and still count as on it (a Gaussian's width)
const TEMPO_WEIGHTS = { meter: 1, offBeat: 0.5, prefer: 0.3 };
export function guessTempo(notes, prefer = 110) {
  const onsets = [];
  for (const n of notes) if (!onsets.length || n.t - onsets.at(-1) > CHORD_MS) onsets.push(n.t);
  if (onsets.length < 4) return null;
  const t0 = onsets[0], rel = onsets.slice(1).map(t => t - t0);
  const fit = bpm => {
    const sixteenth = 60000 / bpm / 4;
    let s = 0;
    for (const t of rel) { const e = t / sixteenth % 1, d = Math.min(e, 1 - e) * sixteenth; s += Math.exp(-(d * d) / (2 * GRID_MS * GRID_MS)); }
    return s / rel.length;
  };
  const scores = [];
  for (let bpm = 60; bpm <= 180; bpm += 0.5) scores.push([bpm, fit(bpm)]);
  const best = Math.max(...scores.map(s => s[1]));
  // Local peaks that fit nearly as well as the best one.
  const peaks = scores.filter(([, s], k) => s >= best * 0.9 && s >= (scores[k - 1]?.[1] ?? 0) && s >= (scores[k + 1]?.[1] ?? 0));
  const take = { notes, synced: false };
  let out = null;
  for (const [bpm, f] of peaks) {
    const meter = guessMeter(takeTicks(take, bpm));
    const sixteenth = 60000 / bpm / 4;
    let off = 0;
    for (const t of rel) { const k = ((Math.round(t / sixteenth) % 4) + 4) % 4; off += k === 0 ? 0 : k === 2 ? 0.3 : 1; }
    const score = f / best + TEMPO_WEIGHTS.meter * (meter.scores[meter.meter] ?? 0) - TEMPO_WEIGHTS.offBeat * off / rel.length
      - TEMPO_WEIGHTS.prefer * Math.abs(Math.log2(bpm / prefer));
    if (!out || score > out.score) out = { score, bpm: Math.round(bpm), at: bpm, meter };
  }
  // The meter again at the rounded tempo (what the take is shown at).
  if (out.bpm !== out.at) out.meter = guessMeter(takeTicks(take, out.bpm));
  return { bpm: out.bpm, meter: out.meter };
}
export const estimateTempo = (notes, prefer = 110) => guessTempo(notes, prefer)?.bpm ?? null;

// Each note's start and length in ticks from the take's first bar. Synced takes use the engine's
// ticks, bar 1 being the bar the first note was played in: `bar0` (the tick that bar starts at, from
// barAt() over the run's meters), else counted in 4/4 from the run's start. Others put the first note
// `lead` ticks into bar 1 (0: on beat 1; a pickup when guessMeter found the downbeat later) at `bpm`.
export function takeTicks(take, bpm, { bar0 = null, lead = 0 } = {}) {
  if (take.synced) {
    const b0 = bar0 ?? Math.floor(take.notes[0].tick / TICKS_PER_BAR) * TICKS_PER_BAR;
    const perMs = take.bpm * TICKS_PER_BEAT / 60000;
    return take.notes.map(n => ({ note: n.note, vel: n.vel, pos: n.tick - b0, len: n.dticks ?? n.dur * perMs }));
  }
  const perMs = bpm * TICKS_PER_BEAT / 60000;
  const t0 = take.notes[0].t;
  return take.notes.map(n => ({ note: n.note, vel: n.vel, pos: (n.t - t0) * perMs + lead, len: n.dur * perMs }));
}

// The meter in force at a tick of a playback run, and where the bar holding that tick starts.
// `meters` = [{ tick, meter }] in time order, each a bar line where the meter changed (the sequencer
// logs them with the run's backing). Before the first entry, its meter is counted back.
export function barAt(meters, tick) {
  const list = meters?.length ? meters : [{ tick: 0, meter: '4/4' }];
  let e = list[0];
  for (const x of list) { if (x.tick <= tick + 0.5) e = x; else break; }
  const len = barTicks(e.meter);
  return { meter: e.meter, start: e.tick + Math.floor((tick - e.tick + 0.5) / len) * len };
}

// How many bars a take spans in a meter, and how many fit in one pattern at a step rate (ticks per step).
export function takeBars(items, meter = '4/4') {
  return Math.max(1, Math.ceil((Math.max(...items.map(x => x.pos)) + 1) / barTicks(meter)));
}
export const barsPerPattern = (rate, meter = '4/4') => Math.max(1, Math.floor(MAX_STEPS * rate / barTicks(meter)));

// ---- Guessing the meter of a take played in free time ----
// The candidates: a bar length on a sixteenth grid (SIX ticks a slot), and the groupings (in
// sixteenths) that tell meters of one length apart (3/4 and 6/8 are both 12 sixteenths).
const SIX = TICKS_PER_BEAT / 4;
export const GUESS_METERS = {
  '4/4': { len: 16, groups: [[4, 4, 4, 4]] },
  '3/4': { len: 12, groups: [[4, 4, 4]] },
  '6/8': { len: 12, groups: [[6, 6]] },
  '5/4': { len: 20, groups: [[4, 4, 4, 4, 4], [4, 4, 4, 8], [4, 4, 8, 4]] },
  '5/8': { len: 10, groups: [[4, 6], [6, 4]] },
  '7/8': { len: 14, groups: [[4, 4, 6], [6, 4, 4], [4, 6, 4]] },
};
export const METER_MARGIN = 0.12; // how much better than 4/4 another meter must score to be chosen
const MIN_ONSETS = 8;

// The accent of each sixteenth of a take (items: { pos, len, note, vel } in ticks, first note at 0):
// a note counts for its velocity, much more when it's low in the take's range (bass, kick), a little
// more when it's long; a slot is its strongest note plus a little for each other note starting with
// it (a chord is a bit more of an accent, but three high notes don't outweigh one bass note).
export function accentSignal(items) {
  if (!items.length) return [];
  const notes = items.map(x => x.note), lo = Math.min(...notes), hi = Math.max(...notes), span = hi - lo;
  const N = Math.round(Math.max(...items.map(x => x.pos)) / SIX) + 1;
  const best = new Float64Array(N), count = new Float64Array(N);
  for (const x of items) {
    const k = Math.round(x.pos / SIX);
    if (k < 0 || k >= N) continue;
    const low = span >= 5 ? (hi - x.note) / span : 0.5;
    const long = Math.min(1, x.len / TICKS_PER_BEAT);
    const w = (x.vel / 127) * (0.35 + 1.65 * low * low) * (0.75 + 0.25 * long);
    best[k] = Math.max(best[k], w);
    count[k]++;
  }
  return [...best].map((b, k) => (count[k] ? b + 0.08 * Math.min(4, count[k] - 1) : 0));
}

// How alike the signal is with itself `lag` slots later (Pearson correlation over the overlap);
// null when the overlap is shorter than the lag (fewer than two bars).
function selfMatch(a, lag) {
  const n = a.length - lag;
  if (n < lag || n < 4) return null;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += a[i]; sy += a[i + lag]; }
  const mx = sx / n, my = sy / n;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - mx, y = a[i + lag] - my; xy += x * y; xx += x * x; yy += y * y; }
  return xx > 1e-9 && yy > 1e-9 ? xy / Math.sqrt(xx * yy) : 0;
}

// How well a bar length repeats: the average self-match at one, two, three… bars (as many as the take
// holds), so a length the music only repeats at every other multiple of scores lower.
function repeatScore(a, len) {
  const r = [];
  for (let k = 1; ; k++) { const m = selfMatch(a, k * len); if (m === null) break; r.push(m); }
  return r.length ? r.reduce((s, x) => s + x, 0) / r.length : null;
}

// The take folded onto one bar from a phase (in slots): the average accent at each slot of the bar.
const fold = (a, len, phase) => {
  const sum = new Float64Array(len), n = new Float64Array(len);
  a.forEach((v, i) => { const j = ((i - phase) % len + len) % len; sum[j] += v; n[j]++; });
  return [...sum].map((s, j) => (n[j] ? s / n[j] : 0));
};
// A grouping's accents: 3 on the downbeat, 2 on each group's start, then 1 on the other quarter beats
// (x/4) or 0.5 on the other eighths (x/8: in 6/8 the quarters aren't beats).
function template(len, groups, eighths) {
  const t = new Array(len).fill(0);
  for (let j = 0; j < len; j += eighths ? 2 : 4) t[j] = eighths ? 0.5 : 1;
  let at = 0;
  for (const g of groups) { t[at] = 2; at += g; }
  t[0] = 3;
  return t;
}
const pearson = (x, y) => {
  const n = x.length, mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < n; i++) { xy += (x[i] - mx) * (y[i] - my); xx += (x[i] - mx) ** 2; yy += (y[i] - my) ** 2; }
  return xx > 1e-9 && yy > 1e-9 ? xy / Math.sqrt(xx * yy) : 0;
};
const PHASE_COST = 0.1; // a downbeat other than the first note must fit this much better
// The grouping and phase of a bar length that the take folded onto one bar matches best. Phases are
// tried on the beats (eighths in x/8).
function bestFit(a, len, groups, eighths) {
  let best = null;
  for (let phase = 0; phase < len; phase += eighths ? 2 : 4) {
    const f = fold(a, len, phase);
    for (const g of groups) {
      const fit = pearson(f, template(len, g, eighths)) - (phase ? PHASE_COST : 0);
      if (!best || fit > best.fit) best = { fit, phase, groups: g };
    }
  }
  return best;
}

// A guess at the meter of a take played in free time, from items in ticks (C.takeTicks at its
// tempo: 96 a beat, the first note at 0). First the bar length: each candidate length is scored by
// how well the take's accents (accentSignal) repeat at it (repeatScore); 4/4's length is kept unless
// another repeats METER_MARGIN better (most playing is in 4), and with fewer than MIN_ONSETS notes
// or under two bars. Then, of the meters with that length (3/4 and 6/8), the one whose grouping fits
// the take folded onto one bar best (bestFit), which also finds bar 1. With `meter` given, only its
// phase is found. Returns { meter, confidence (0-1: the smaller of its lead over the next bar length
// and over the next grouping), phase (ticks from the first note to the first downbeat), groups
// (sixteenths), scores: { meter: repeat score + 0.15 × fit, for showing } }.
export function guessMeter(items, { meter = null } = {}) {
  const a = accentSignal(items);
  const onsets = a.filter(v => v > 0).length;
  const fitOf = m => { const c = GUESS_METERS[m]; return c && onsets >= MIN_ONSETS ? bestFit(a, c.len, c.groups, meterParts(m).d === 8) : null; };
  const result = (m, confidence, fit, scores = {}) => ({ meter: m, confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
    phase: fit ? fit.phase * SIX : 0, groups: fit?.groups || null, scores });
  if (meter) return result(meter, 1, fitOf(meter));
  if (onsets < MIN_ONSETS) return result('4/4', 0, null);
  // First the bar length (how well it repeats), then, of the meters with that length, the grouping.
  const scores = {}, fits = {}, byLen = new Map();
  for (const [m, c] of Object.entries(GUESS_METERS)) {
    if (!byLen.has(c.len)) byLen.set(c.len, repeatScore(a, c.len));
    const r = byLen.get(c.len);
    if (r === null) continue;
    fits[m] = bestFit(a, c.len, c.groups, meterParts(m).d === 8);
    scores[m] = Math.round((r + 0.15 * Math.max(0, fits[m].fit)) * 1000) / 1000;
  }
  if (!('4/4' in scores)) return result('4/4', 0, fitOf('4/4'), scores);
  const lens = [...byLen].filter(([, r]) => r !== null).sort((x, y) => y[1] - x[1]);
  const len44 = GUESS_METERS['4/4'].len, r44 = byLen.get(len44);
  let [len, r] = lens[0];
  if (len !== len44 && (r < r44 + METER_MARGIN || r < 0.3)) [len, r] = [len44, r44];
  // A 5/8 bar that repeats also repeats every 5/4 bar: the shorter one is meant.
  if (len === 20 && byLen.get(10) !== null && byLen.get(10) > r - 0.05) [len, r] = [10, byLen.get(10)];
  const same = Object.keys(fits).filter(m => GUESS_METERS[m].len === len).sort((x, y) => fits[y].fit - fits[x].fit);
  const pick = same[0];
  // Confidence: the lead over the next bar length, and over the next grouping of this length.
  const nextLen = Math.max(-1, ...lens.filter(([l]) => l !== len).map(([, x]) => x));
  const nextFit = same[1] ? fits[pick].fit - fits[same[1]].fit : 1;
  return result(pick, Math.min(r - nextLen, nextFit), fits[pick], scores);
}

// Quantizes a take into a pattern at a step rate, starting at bar `fromBar` (0-based) of `meter`,
// as many whole bars of it as hold the notes. Notes
// starting on the same step become a chord, each keeping its velocity and length (a note held on
// under later ones keeps sounding, as in the piano roll).
export function takeToPattern(items, rate, { fromBar = 0, meter = '4/4' } = {}) {
  const bar = barTicks(meter);
  const bars = Math.min(barsPerPattern(rate, meter), takeBars(items, meter) - fromBar);
  const length = Math.min(MAX_STEPS, Math.ceil(Math.max(1, bars) * bar / rate));
  const offset = fromBar * bar;
  const byStep = new Map();
  for (const x of items) {
    const i = Math.round((x.pos - offset) / rate);
    if (i < 0 || i >= length) continue;
    const s = byStep.get(i) || { i, notes: [], vels: {}, lens: {}, vel: 0, d: 0 };
    if (!s.notes.includes(x.note)) s.notes.push(x.note);
    s.vels[x.note] = Math.max(s.vels[x.note] || 0, x.vel);
    s.vel = Math.max(s.vel, x.vel);
    s.d = Math.max(s.d, x.len / rate);
    s.lens[x.note] = Math.max(s.lens[x.note] || 1, Math.round(x.len / rate));
    byStep.set(i, s);
  }
  // Notes quieter than the loudest on their step keep their own velocity (nv: ghost notes, accents).
  // Each note's own length goes in nl; cleanPattern() keeps only those that differ from the step's.
  const steps = [...byStep.values()].map(({ i, notes, vels, lens, vel, d }) => {
    const len = Math.max(1, Math.round(d)), nv = {};
    for (const n of notes) if (vels[n] !== vel) nv[n] = vels[n];
    return { i, notes, vel, len, gate: Math.round(Math.min(1, Math.max(0.1, d - (len - 1))) * 100), ...(Object.keys(nv).length ? { nv } : {}), nl: lens };
  });
  return cleanPattern({ length, steps });
}

// A take as notes for writeMidi, unquantized. Synced takes keep their place in the bar.
export function takeMidiNotes(take, bpm) {
  return takeTicks(take, bpm).map(x => ({ tick: x.pos, dur: x.len, note: x.note, vel: x.vel }));
}
