// The Jam tab's data and loop logic (no page, no sound; tools/jamtest.mjs).
//
// A jam is a few layers, each a sound with a stack of loops on it. You play, press Loop, and what
// you just played on that layer becomes a loop; play something else and Loop again puts another on
// top. Loops can be different lengths and all run against one clock (ticks, 96 to a beat, 4/4):
//
//   jam    { name, bpm, click, quantize, fit: 'longest' | 'played', layers: [layer], moments: [moment] }
//   layer  { name, sound: { kind: 'lab', name, patch }, level: 0–1, muted, loops: [loop] }
//   loop   { offset, length, q?, notes: [{ pos, raw?, len, note, vel, mute? }] }   ticks; newest loop last (q, raw: see timing)
//   moment { name?, layers: [{ loops, muted }] }  a saved state of every layer's loops, to come back to
//                                              (name: from a song's section, or given in the page)
//
// A loop's note sounds at clock ticks offset + pos + k·length, so loops recorded at different times
// keep the phase they were played in, also after Stop and Play (the clock starts again at 0).

export const TPB = 96, BAR = TPB * 4, STEP = TPB / 4;
export const MAX_LAYERS = 8, MAX_LOOPS = 12, MAX_MOMENTS = 24, MAX_BARS = 64;
// Timing help: a note this close to a sixteenth is put on it; anything further off is taken as
// meant and left alone. Just under a third of a step, so triplets (8 ticks from the nearest
// sixteenth) stay triplets.
export const NEAR = 7;
const MIN_LEN = 6;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const copy = v => JSON.parse(JSON.stringify(v));

// ---- making a loop from what was played ----

// A first loop played with nothing running sets the tempo: its length in ms is taken as 1, 2, 4,
// 8… beats, whichever puts the tempo between 75 and 150 (exactly one does, from 0.4 s up).
export function fitTempo(ms) {
  let beats = 1;
  while (beats * 60000 / ms < 75 && beats < MAX_BARS * 4) beats *= 2;
  return { bpm: Math.round(beats * 60000 / ms * 10) / 10, beats };
}

// A first loop's length, from the playing as a whole. It sets the tempo and the grid everything
// after is measured against. The first note is the one, exactly (the user's rule: nothing comes
// before it, so it can't be early or late); the notes after it and the press say how long the loop
// is. The press alone doesn't: a little late or early it sets a tempo the notes don't sit on, and
// straight after the last hit it is an eighth early (12% out). So this looks for the grid, starting
// at the first note, that the other notes sit on: every length from 16% shorter than
// first-note-to-press to 16% longer, taking the one they fit best, leaning towards the press. The
// grid is sixteenths and eighth triplets. times: note starts in ms from the first (so times[0] is
// 0); ms: first note to the press. Returns the length in ms; free playing (nothing fits well)
// keeps ms.
export function fitFirst(times, ms) {
  if (times.length < 3) return ms;
  // How far a time is from the line it most likely belongs to, in sixteenths (signed), and what
  // that line costs: playing falls on beats and eighths far more often than on the sixteenths
  // between or on triplets, and without this a wrong length whose sixteenths happen to pass under
  // the notes (four kicks as steps 0, 5, 10, 15 of a loop a fifth too short) fits as well as the right one.
  const line = x => {
    const n = Math.round(x), a = x - n, costA = n % 4 === 0 ? 0 : n % 2 === 0 ? 0.03 : 0.09;
    const t = x * 0.75, m = Math.round(t), b = (t - m) / 0.75, costB = m % 3 === 0 ? 0 : 0.11;
    return Math.abs(a) + costA <= Math.abs(b) + costB ? [a, costA] : [b, costB];
  };
  const off = x => line(x)[0];
  const score = d => {
    const step = d / (fitTempo(d).beats * 4);
    let err = 0, cost = 0;
    for (const t of times) { const [o, c] = line(t / step); err += Math.abs(o); cost += c; }
    return { err: err / times.length, weak: cost / times.length };
  };
  // Near the press (6% either way) a fair fit is enough. Further out (to 16%: a press straight
  // after the last hit is an eighth early) the notes must say so plainly: six or more of them, a
  // close fit, and a much better one than anything near the press. Freely played notes sit about
  // as well on any grid, and a phrase must not lose its end to one found by chance.
  let near = null, far = null;
  for (let k = -80; k <= 80; k++) {
    const d = ms * (1 + k * 0.002);
    if (d < 400) continue;
    const s = score(d), c = { ...s, dur: d, cost: s.err + s.weak + Math.abs(k) * 0.001 }; // the press pulls: a tenth out costs as much as notes a tenth of a step off
    if (Math.abs(k) <= 30) { if (!near || c.cost < near.cost) near = c; } else if (!far || c.cost < far.cost) far = c;
  }
  const best = far && times.length >= 6 && far.err < 0.12 && near && far.err + far.weak < 0.55 * (near.err + near.weak) ? far : near && near.err < 0.16 ? near : null;
  if (!best) return ms;
  // Settle the length on those lines. One note well off its line (often the first) would tilt a
  // least-squares fit, so the step is the middle one of every pair of notes' own answers
  // (Theil-Sen). The press is one more sighting of the grid (the loop's end), used when it's near
  // where the notes put the end.
  const beats = fitTempo(best.dur).beats, median = v => { v.sort((x, y) => x - y); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
  let step = best.dur / (beats * 4);
  for (let pass = 0; pass < 2; pass++) {
    const pts = times.map(t => { const x = t / step; return [x - off(x), t]; });
    if (Math.abs(ms / step - beats * 4) < 0.6) pts.push([beats * 4, ms]);
    const slopes = [];
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) if (pts[b][0] - pts[a][0] >= 2) slopes.push((pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]));
    if (!slopes.length) break;
    const slope = median(slopes);
    if (!(Math.abs(slope / step - 1) < 0.05)) break;
    step = slope;
  }
  return step * beats * 4;
}

// With the clock running, a loop covers whole bars: from the bar line nearest its first note to the
// bar line nearest the Loop press (so a press a little late or early still gives what was meant).
export function barSpan(first, press) {
  let start = Math.round(first / BAR) * BAR;
  const end = Math.max(start + BAR, Math.round(press / BAR) * BAR);
  start = Math.max(start, end - MAX_BARS * BAR);
  return { start, length: end - start };
}

// What Loop takes, with the clock running: the phrase just played, not everything touched on the
// layer since its last loop (a key tried minutes ago made a 16-bar loop with the phrase at its end).
// That is everything in the last `window` ticks before the press, and, going back from there,
// whatever was played without a silence of `gap` or more, so playing on for longer than the window
// still gives a longer loop. played: in the order played. Returns the notes to keep.
export function phrase(played, press, window, gap = BAR) {
  let k = played.findIndex(p => p.t >= press - window);
  if (k < 0) k = played.length - 1;
  while (k > 0 && played[k].t - Math.max(played[k - 1].t, Math.min(played[k - 1].off ?? press, played[k].t)) < gap) k--;
  return played.slice(k);
}

// The longest loop in the jam (null when there's none), which new loops sit within.
export function longestLoop(jam) {
  let best = null;
  for (const l of jam.layers) for (const loop of l.loops) if (!best || loop.length > best.length) best = loop;
  return best;
}
// A new loop that sits within the longest one (`ref`): it gets the same length (twice, three
// times… if you played for longer than that) and the same starting point on the clock, so what
// you played comes back exactly where it fell against the longest loop, with the rest of the
// time silent. Start part-way through and carry on past the loop point, and the end wraps round
// to the beginning. Returns null when the longest loop isn't whole bars (then: barSpan).
export function fitSpan(first, press, ref) {
  if (!ref || ref.length % BAR) return null;
  const { start: from, length: played } = barSpan(first, press);
  const length = Math.min(Math.floor(MAX_BARS * BAR / ref.length) || 1, Math.ceil(played / ref.length)) * ref.length;
  const start = from - ((((from - ref.offset) % ref.length) + ref.length) % ref.length); // the longest loop's start at or before your first bar
  // Everything up to the press is kept: the bar lines only decide the length. (Cutting at the last
  // bar line lost notes played between it and a press part-way through a bar.)
  return { start, length, from, to: Math.max(press, from + played), wrap: true };
}

// ---- timing: each loop keeps what was played and how tightly it's put on the grid ----
//
// A note keeps `raw`, where it was played, beside `pos`, where it sounds; the loop's `q` says how
// one becomes the other: { mode: 'off' (as played) | 'light' (a note close to a grid line goes
// onto it, the rest stay: triplets and pushed notes survive) | 'tight' (every note onto the
// nearest line), grid: ticks }. So a loop's timing can be changed, and changed back, at any time
// (requantize). Two notes of one key that land on the same spot: the later is marked `mute`.
export const GRIDS = [['1/16', 24], ['1/8', 48], ['1/16 triplets', 16], ['1/8 triplets', 32], ['1/32', 12]];
export const Q_MODES = ['off', 'light', 'tight'];
export const cleanQ = q => ({ mode: Q_MODES.includes(q?.mode) ? q.mode : 'off', grid: GRIDS.some(g => g[1] === q?.grid) ? q.grid : STEP });
export function snap(pos, q) {
  if (q.mode === 'off') return pos;
  const g = Math.round(pos / q.grid) * q.grid;
  return q.mode === 'tight' || Math.abs(pos - g) <= Math.round(q.grid * NEAR / STEP) ? g : pos;
}
export const nearGrid = pos => snap(pos, { mode: 'light', grid: STEP });
// Sets a loop's timing: every note's `pos` again from where it was played. A loop from before
// loops kept that (no `raw`) starts from where its notes are now.
export function requantize(loop, q) {
  loop.q = cleanQ(q);
  const seen = new Set();
  for (const n of [...loop.notes].sort((a, b) => (a.raw ?? a.pos) - (b.raw ?? b.pos))) {
    n.raw ??= n.pos;
    n.pos = ((snap(n.raw, loop.q) % loop.length) + loop.length) % loop.length;
    const key = `${n.pos}:${n.note}`;
    if (seen.has(key)) n.mute = true; else { delete n.mute; seen.add(key); }
  }
  loop.notes.sort((a, b) => a.pos - b.pos || a.note - b.note);
  return loop;
}
const asQ = quantize => (typeof quantize === 'object' && quantize ? cleanQ(quantize) : { mode: quantize ? 'light' : 'off', grid: STEP });

// played: [{ t, off (null = still held), note, vel }] in clock ticks; press: when Loop was pressed.
// start, length: the loop's span on the clock. Notes from before the span (but for a pickup just
// ahead of it, which wraps to the loop's end) and from after it are left out; a held note ends at
// the press. Returns null when nothing is left. quantize: true (light), false, or a `q`.
// With wrap (fitSpan), the notes kept are those played from `from` to `to`, and positions past the
// loop's end come round to its beginning.
// tail: where the press is the loop point (a first loop), a note started this many ticks or fewer
// before it was played with the press, as the next pass's first note, and is left out.
export function makeLoop(played, { start, length, press = start + length, quantize = false, wrap = false, from = start, to = start + length, tail = 0 }) {
  const q = asQ(quantize), snapped = q.mode !== 'off', notes = [];
  const mod = v => ((v % length) + length) % length;
  for (const p of played) {
    if (tail && p.t > press - tail) continue;
    const raw = Math.round(p.t - start), pos = snap(raw, q), at = start + pos;
    if (at < from - BAR / 2 || at > to || (at === to && !snapped && !wrap)) continue; // a note snapped onto the end is the next one
    if (!wrap && at !== to && pos >= length) continue;
    if (notes.some(n => n.note === p.note && Math.abs(n.raw - mod(raw)) <= 2)) continue; // one press, seen twice
    const len = clamp(Math.round((p.off ?? press) - p.t), MIN_LEN, length);
    notes.push({ pos: mod(pos), raw: mod(raw), len, note: p.note, vel: clamp(Math.round(p.vel), 1, 127) });
  }
  if (!notes.length) return null;
  return requantize({ offset: ((start % length) + length) % length, length, notes }, q);
}

// A loop's notes that start in [from, to) on the clock: [{ tick, len, note, vel }].
export function notesBetween(loop, from, to) {
  const out = [];
  if (!(loop.length > 0)) return out;
  for (const n of loop.notes) {
    if (n.mute) continue;
    const base = loop.offset + n.pos;
    for (let k = Math.ceil((from - base) / loop.length); base + k * loop.length < to; k++) out.push({ tick: base + k * loop.length, len: n.len, note: n.note, vel: n.vel });
  }
  return out.sort((a, b) => a.tick - b.tick);
}

// Where a loop is in its pass at a clock tick, 0–1.
export const loopPhase = (loop, tick) => ((((tick - loop.offset) % loop.length) + loop.length) % loop.length) / loop.length;
export const loopBars = loop => { const b = loop.length / BAR; return Number.isInteger(b) ? `${b} bar${b === 1 ? '' : 's'}` : `${loop.length / TPB} beat${loop.length === TPB ? '' : 's'}`; };

// ---- moments ----

export const snapshot = jam => ({ layers: jam.layers.map(l => ({ loops: copy(l.loops), muted: !!l.muted })) });
// The same loops and mutes (a moment's name doesn't count).
export const sameMoment = (a, b) => JSON.stringify(a.layers) === JSON.stringify(b.layers);
// Which saved moment the jam is in now (-1: none, i.e. changed since).
export const momentIndex = jam => { const now = snapshot(jam); return jam.moments.findIndex(m => sameMoment(m, now)); };
export function applyMoment(jam, m) {
  jam.layers.forEach((l, i) => { l.loops = copy(m.layers[i]?.loops || []); l.muted = !!m.layers[i]?.muted; });
}
export const isEmpty = jam => jam.layers.every(l => !l.loops.length);

// ---- the jam itself ----

export function addLayer(jam, name, sound) {
  if (jam.layers.length >= MAX_LAYERS) return null;
  const layer = { name: String(name || 'Layer').slice(0, 24), sound, level: 0.8, muted: false, loops: [] };
  jam.layers.push(layer);
  for (const m of jam.moments) m.layers.push({ loops: [], muted: false });
  return layer;
}
export function removeLayer(jam, i) {
  if (jam.layers.length <= 1 || !jam.layers[i]) return false;
  jam.layers.splice(i, 1);
  for (const m of jam.moments) m.layers.splice(i, 1);
  return true;
}

const cleanLoop = raw => {
  const length = clamp(Math.round(num(raw?.length, 0)), 0, MAX_BARS * BAR);
  if (length < MIN_LEN) return null;
  const notes = (Array.isArray(raw.notes) ? raw.notes : []).map(n => {
    const r = Math.round(num(n?.raw, -1));
    return { pos: Math.round(num(n?.pos, -1)), ...(r >= 0 && r < length ? { raw: r } : {}), len: clamp(Math.round(num(n?.len, MIN_LEN)), 1, length),
      note: Math.round(num(n?.note, -1)), vel: clamp(Math.round(num(n?.vel, 100)), 1, 127) };
  }).filter(n => n.pos >= 0 && n.pos < length && n.note >= 0 && n.note <= 127);
  if (!notes.length) return null;
  const loop = { offset: ((Math.round(num(raw.offset, 0)) % length) + length) % length, length, notes };
  return raw.q ? requantize(loop, raw.q) : loop; // loops from before timing was kept stay as they are
};
export const cleanLoops = raw => (Array.isArray(raw) ? raw : []).map(cleanLoop).filter(Boolean).slice(-MAX_LOOPS);

// A jam from anything saved (or nothing). cleanSound(sound) → a playable sound or null (the page
// passes the Sound Lab's patch cleaner); layers without one are dropped.
export function cleanJam(raw, cleanSound = s => (s?.kind === 'lab' && s.patch ? s : null)) {
  const jam = { name: String(raw?.name || 'Untitled jam').slice(0, 40), bpm: clamp(Math.round(num(raw?.bpm, 100) * 10) / 10, 40, 240),
    click: !!raw?.click, quantize: raw?.quantize !== false, fit: raw?.fit === 'played' ? 'played' : 'longest', layers: [], moments: [] };
  const kept = [];
  (Array.isArray(raw?.layers) ? raw.layers : []).forEach((l, i) => {
    const sound = cleanSound(l?.sound);
    if (!sound || jam.layers.length >= MAX_LAYERS) return;
    kept.push(i);
    jam.layers.push({ name: String(l.name || sound.name || 'Layer').slice(0, 24), sound, level: clamp(num(l.level, 0.8), 0, 1), muted: !!l.muted, loops: cleanLoops(l.loops) });
  });
  for (const m of (Array.isArray(raw?.moments) ? raw.moments : []).slice(0, MAX_MOMENTS)) {
    const name = String(m?.name || '').trim().slice(0, 24);
    const mom = { ...(name ? { name } : {}), layers: kept.map(i => ({ loops: cleanLoops(m?.layers?.[i]?.loops), muted: !!m?.layers?.[i]?.muted })) };
    if (!jam.moments.some(x => sameMoment(x, mom))) jam.moments.push(mom);
  }
  return jam;
}

// Jams are saved beside your sounds, as an instrument file of kind 'jam' (like collections and
// effect racks), so they're backed up and transferred with everything else and need no storage of
// their own. Lists of sounds skip anything with a kind.
export const isJamFile = p => p?.kind === 'jam' && !!p.jam;
export const jamFile = jam => ({ format: 'mkxl-inst', version: 1, kind: 'jam', name: `Jam: ${jam.name}`, title: jam.name, jam: copy(jam), modules: [], audio: [], mod: [] });
