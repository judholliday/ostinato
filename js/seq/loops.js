// Loops on a song (no page; tools/seqtest.mjs): what the Jam view does to a song when you play and
// press Loop. A pattern can be made of loops (`pattern.loops`, the Jam's loop format from
// js/jam/model.js, in ticks from the pattern's start); its steps are worked out from them, so the
// engine, the grid, the piano roll, export and render see an ordinary pattern.
//
// - stepsFromLoops: the loops over the shortest span they all come round in (capped at 16 bars),
//   at the track's step size, what's off the grid kept as each note's timing offset.
// - The section you're in is what you change: addLoop puts a loop on the pattern this track plays
//   in this section (a new pattern when it's silent here, a copy when another section plays it too).
// - Editing a loop pattern's steps by hand makes it an ordinary pattern (settleLoops drops the
//   loops; what you hear stays, and Undo brings them back).
import * as M from './model.js';
import * as J from '../jam/model.js';
import { notesBetween, MAX_LOOPS, BAR } from '../jam/model.js';

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => a / gcd(a, b) * b;
const CAP = M.MAX_STEPS * M.RATES['1/16']; // the longest pattern: 16 bars of sixteenths
const copy = v => JSON.parse(JSON.stringify(v));

// How long a set of loops takes to come round (ticks), and whether that had to be cut short.
export function spanOf(loops) {
  const longest = Math.max(...loops.map(l => l.length));
  const all = loops.reduce((n, l) => (n > CAP ? n : lcm(n, l.length)), 1);
  if (all <= CAP) return { span: all, cut: false };
  return { span: Math.min(CAP, Math.max(longest, Math.floor(CAP / longest) * longest)), cut: true };
}
// Every note of a set of loops over one span, from the pattern's start.
export const notesOf = (loops, span) => loops.flatMap(l => notesBetween(l, 0, span));

// The step size a track's notes fit best: sixteenths unless sixteenth triplets are clearly closer
// or the part needs thirty-seconds, and the patterns still fit.
export function pickRate(sets) {
  const err = r => sets.reduce((sum, { notes }) => sum + notes.reduce((n, x) => n + Math.abs(x.tick - Math.round(x.tick / r) * r), 0), 0);
  const count = sets.reduce((n, s) => n + s.notes.length, 0) || 1;
  const fits = r => sets.every(s => s.span % r === 0 && s.span / r <= M.MAX_STEPS);
  const clash = r => sets.some(({ notes }) => { const seen = new Set(); return notes.some(x => { const k = `${Math.round(x.tick / r)}:${x.note}`; if (seen.has(k)) return true; seen.add(k); return false; }); });
  const e16 = err(24);
  if (fits(16) && e16 / count > 3 && err(16) < e16 * 0.5 && err(16) <= err(12)) return '1/16T';
  // Thirty-seconds: two hits of one key inside a sixteenth, or many notes right on the lines between
  // sixteenths. (Notes merely played early or late stay in sixteenths: their offsets keep the timing.)
  const between = sets.reduce((n, { notes }) => n + notes.filter(x => Math.abs(((x.tick % 24) + 24) % 24 - 12) <= 2).length, 0);
  if (fits(12) && (clash(24) || between / count >= 0.4)) return '1/32';
  return '1/16';
}

// Notes (ticks from the start) → a pattern `span` ticks long at `rate` ticks a step.
export function patternOf(notes, span, rate) {
  const length = Math.max(1, Math.min(M.MAX_STEPS, Math.round(span / rate))), byStep = new Map();
  for (const x of notes) {
    const at = Math.round(x.tick / rate), i = ((at % length) + length) % length;
    const s = byStep.get(i) || { i, notes: [], vels: {}, lens: {}, offs: {}, vel: 0, d: 0 };
    if (s.notes.includes(x.note)) continue;
    s.notes.push(x.note);
    s.vels[x.note] = x.vel;
    s.vel = Math.max(s.vel, x.vel);
    s.d = Math.max(s.d, x.len / rate);
    s.lens[x.note] = Math.max(1, Math.round(x.len / rate));
    s.offs[x.note] = (x.tick - at * rate) / rate;
    byStep.set(i, s);
  }
  const steps = [...byStep.values()].map(({ i, notes: ns, vels, lens, offs, vel, d }) => {
    const len = Math.max(1, Math.round(d)), nv = {};
    for (const n of ns) if (vels[n] !== vel) nv[n] = vels[n];
    return M.setOffsets({ i, notes: ns, vel, len, gate: Math.round(Math.min(1, Math.max(0.1, d - (len - 1))) * 100), ...(Object.keys(nv).length ? { nv } : {}), nl: lens }, offs);
  });
  return M.cleanPattern({ length, steps });
}

// The span a set of loops gets at a step size: whole steps, and no longer than a pattern can be.
function spanAt(loops, rate) {
  let { span } = spanOf(loops);
  if (span % rate) span = lcm(span, rate) <= rate * M.MAX_STEPS ? lcm(span, rate) : Math.ceil(span / rate) * rate;
  return Math.min(span, rate * M.MAX_STEPS);
}
// A pattern made of loops, at `rate` ('1/16' …). Keeps the old pattern's controller lanes.
export function stepsFromLoops(loops, rate, old = null) {
  const r = M.RATES[rate] || 24, span = spanAt(loops, r), p = patternOf(notesOf(loops, span), span, r);
  if (old?.cc?.length) p.cc = copy(old.cc).map(l => ({ ...l, steps: l.steps.filter(s => s.i < p.length) }));
  if (old?.asPlayed) p.asPlayed = true;
  p.loops = copy(loops);
  return p;
}
export const isLoopPattern = p => !!p?.loops?.length;
const hasNotes = p => !!p?.steps?.length;

// A track's step size, chosen for its loops when nothing else on it has notes; then every loop
// pattern's steps worked out afresh. Returns true when the track's rate changed.
export function deriveTrack(t, { keepRate = false } = {}) {
  const names = M.patternNames(t), loopy = names.filter(n => isLoopPattern(t.patterns[n]));
  let changed = false;
  if (!keepRate && loopy.length && t.mode !== 'pool' && !names.some(n => !isLoopPattern(t.patterns[n]) && hasNotes(t.patterns[n]))) {
    const sets = loopy.map(n => { const ls = t.patterns[n].loops, span = spanOf(ls).span; return { span, notes: notesOf(ls, span) }; });
    const rate = pickRate(sets);
    if (rate !== t.rate) { t.rate = rate; changed = true; }
  }
  for (const n of loopy) t.patterns[n] = stepsFromLoops(t.patterns[n].loops, t.rate, t.patterns[n]);
  return changed;
}

// After any edit: a loop pattern whose steps no longer match its loops was edited by hand, so it
// becomes an ordinary pattern (the loops go; the steps as edited stay). → [{ ti, name }] changed.
// Call deriveTrack first when the edit was to the track's step size, so the loops follow it instead.
export function settleLoops(song) {
  const dropped = [];
  song.tracks.forEach((t, ti) => {
    for (const n of M.patternNames(t)) {
      const p = t.patterns[n];
      if (!isLoopPattern(p)) continue;
      const want = stepsFromLoops(p.loops, t.rate);
      if (t.mode === 'pool' || p.length !== want.length || JSON.stringify(p.steps) !== JSON.stringify(want.steps)) { delete p.loops; dropped.push({ ti, name: n }); }
    }
  });
  return dropped;
}

// A pattern's notes as one loop (so loops can be added on top of what's already there): played
// from the pattern's start, with swing and timing offsets as they sound. Chance and repeats on its
// steps become plain notes. Null for an empty pattern.
export function loopFromPattern(pat, rate, swing = 50) {
  const r = M.RATES[rate] || 24, span = M.spanOf(pat, r), stepT = span / pat.length;
  const notes = M.rollNotes(pat).map(n => {
    const swung = !pat.beats && M.SWUNG_RATES.has(rate) && n.i % 2 === 1 ? (swing / 100 - 0.5) * 2 * stepT : 0;
    const tick = Math.round(n.i * stepT + swung + (n.off || 0) * stepT);
    return { pos: ((tick % span) + span) % span, len: Math.max(1, Math.round(n.len * stepT * (n.len === 1 ? 0.6 : 1))), note: n.note, vel: n.vel };
  });
  return notes.length ? { offset: 0, length: span, notes } : null;
}

// The pattern a track plays in a section, ready to change there: a new pattern when it's silent,
// a copy when another section (or a fill) plays it too. → { name, made: 'new' | 'copy' | null }.
function patternHere(song, si, ti) {
  const t = song.tracks[ti], sec = song.song[si], name = sec.play[ti];
  if (name && t.patterns[name]) {
    const u = M.patternUses(song, ti, name);
    if (u.sections.length <= 1 && !u.fills.length) return { name, made: null };
    const fresh = freePattern(song, ti);
    if (!fresh) return null;
    t.patterns[fresh] = M.copyPattern(t.patterns[name]);
    sec.play[ti] = fresh;
    return { name: fresh, made: 'copy' };
  }
  const fresh = freePattern(song, ti);
  if (!fresh) return null;
  sec.play[ti] = fresh;
  return { name: fresh, made: 'new' };
}
// A pattern nothing plays and nothing is in, else a new one.
export function freePattern(song, ti) {
  const t = song.tracks[ti];
  const unused = M.patternNames(t).find(n => !hasNotes(t.patterns[n]) && !isLoopPattern(t.patterns[n]) && !M.patternUses(song, ti, n).sections.length && !M.patternUses(song, ti, n).fills.length);
  if (unused) { t.patterns[unused] = M.newPattern(); return unused; }
  return M.addPattern(song.tracks[ti]);
}

// The loops a track plays in a section ([] when it's silent or plays an ordinary pattern).
export const loopsAt = (song, si, ti) => { const n = song.song[si]?.play[ti]; return song.tracks[ti]?.patterns[n]?.loops || []; };

// A section's set loop length (the Jam view's Length): bars, or 0 when free. Fixed: exactly that
// long, never fitted or grown. → the section.
export function setLoopLength(song, si, bars) {
  const sec = song.song[si];
  if (!sec) return null;
  if (!bars) { delete sec.fixed; sec.fit = true; fitSections(song); return sec; }
  delete sec.fit;
  sec.fixed = true;
  sec.bars = Math.max(1, Math.min(M.MAX_SECTION_BARS, bars));
  return sec;
}

// Bars of every section set to follow its patterns: the longest pattern playing in it, whole bars.
export function fitSections(song) {
  song.song.forEach((sec, si) => {
    if (!sec.fit) return;
    const bar = M.barTicks(M.meterAt(song, si));
    let ticks = 0;
    sec.play.forEach((n, ti) => { const t = song.tracks[ti], p = t?.patterns[n]; if (p && (hasNotes(p) || isLoopPattern(p))) ticks = Math.max(ticks, M.spanOf(p, M.RATES[t.rate])); });
    sec.bars = Math.max(1, Math.min(M.MAX_SECTION_BARS, Math.ceil(ticks / bar) || 1));
  });
}

// Loop: `loop` (ticks from where the track's pattern starts in this section) goes onto the pattern
// this track plays in section si. → { made: 'new' | 'copy' | null, name, said: [..] } or { error }.
export function addLoop(song, si, ti, loop) {
  const t = song.tracks[ti];
  if (!t || !song.song[si]) return { error: 'No such track or section.' };
  if (t.mode === 'pool') return { error: `${t.name} plays a note pool, so it can't take loops.` };
  // Refused before anything changes (patternHere may copy or assign a pattern).
  const now = t.patterns[song.song[si].play[ti]];
  if (now && (now.loops?.length || (hasNotes(now) ? 1 : 0)) >= MAX_LOOPS) return { error: `A pattern holds ${MAX_LOOPS} loops. Clear one first.` };
  const here = patternHere(song, si, ti);
  if (!here) return { error: `${t.name} has ${M.MAX_PATTERNS} patterns already.` };
  const p = t.patterns[here.name], said = [];
  let loops = p.loops ? copy(p.loops) : [];
  if (!loops.length && hasNotes(p)) {
    // An ordinary pattern: what it plays becomes the first loop, so nothing is lost.
    const base = loopFromPattern(p, t.rate, song.swing);
    if (base) loops.push(base);
    if (p.steps.some(s => s.prob || s.rat)) said.push(`Chance and repeats on ${t.name}'s steps are plain notes now.`);
  }
  if (loops.length >= MAX_LOOPS) return { error: `A pattern holds ${MAX_LOOPS} loops. Clear one first.` };
  loops.push(copy(loop));
  t.patterns[here.name] = { ...stepsFromLoops(loops, t.rate, p), loops };
  deriveTrack(t);
  t.pattern = here.name;
  fitSections(song);
  // A section of set length (made in Arrange) grows to hold the whole loop: kept at its length, a
  // loop longer than it only ever played its first bars (never shrunk back: you set that length).
  const sec = song.song[si];
  let grew = 0;
  if (!sec.fit && !sec.fixed) { // a section with a set loop length (the Jam view's Length) never grows
    const bar = M.barTicks(M.meterAt(song, si)), need = Math.min(M.MAX_SECTION_BARS, Math.ceil(M.spanOf(t.patterns[here.name], M.RATES[t.rate]) / bar));
    if (need > sec.bars) {
      said.push(`${sec.name || `Section ${si + 1}`} is ${need} bars now (it was ${sec.bars}), so all of the loop plays.`);
      grew = need - sec.bars;
      sec.bars = need;
    }
  }
  return { made: here.made, name: here.name, said, grew };
}

// A take: these loops become what this track plays in section si (replacing what was there; a copy
// when another section plays the pattern too). → { name, made } or null.
export function setLoops(song, si, ti, loops) {
  const t = song.tracks[ti];
  if (!t || !song.song[si] || t.mode === 'pool' || !loops.length) return null;
  const here = patternHere(song, si, ti);
  if (!here) return null;
  t.patterns[here.name] = { ...stepsFromLoops(loops, t.rate, t.patterns[here.name]), loops: copy(loops) };
  deriveTrack(t);
  t.pattern = here.name;
  fitSections(song);
  return here;
}

// Clear: takes a loop (the newest, unless `index` says) out of this track's pattern in section si;
// with none left the track is silent here. → true when something was removed.
export function removeLoop(song, si, ti, index = -1) {
  const t = song.tracks[ti], name = song.song[si]?.play[ti], p = t?.patterns[name];
  if (!isLoopPattern(p)) return false;
  const here = patternHere(song, si, ti);
  if (!here) return false;
  const loops = copy(t.patterns[here.name].loops);
  loops.splice(index < 0 ? loops.length + index : index, 1);
  if (loops.length) t.patterns[here.name] = { ...stepsFromLoops(loops, t.rate, p), loops };
  else { song.song[si].play[ti] = null; t.patterns[here.name] = M.newPattern(); }
  deriveTrack(t);
  fitSections(song);
  return true;
}

// Changes one loop in place (its timing, say) on this track's pattern in section si, copying the
// pattern first when another section plays it. fn(loop) → the new loop.
export function changeLoop(song, si, ti, index, fn) {
  const t = song.tracks[ti], name = song.song[si]?.play[ti];
  if (!isLoopPattern(t?.patterns[name])) return false;
  const here = patternHere(song, si, ti);
  if (!here) return false;
  const p = t.patterns[here.name], loops = copy(p.loops);
  if (!loops[index]) return false;
  loops[index] = fn(loops[index]);
  t.patterns[here.name] = { ...stepsFromLoops(loops, t.rate, p), loops };
  deriveTrack(t);
  fitSections(song);
  return true;
}

// + Section: a new section after si that starts as a copy of it (same patterns, so nothing jumps
// when you go to it) and grows with what you play. → its index, or -1 when the song is full.
export function newSectionFrom(song, si) {
  const sec = song.song[si];
  if (!sec || song.song.length >= M.MAX_SECTIONS) return -1;
  const { name, ...rest } = copy(sec);
  song.song.splice(si + 1, 0, rest.fixed ? rest : { ...rest, fit: true }); // a section of set loop length keeps it
  return si + 1;
}

export { BAR };

// Merge loops: loops a track plays in section si (`ks`, their indexes; all of them when null) become
// one loop with all their notes, as long as they take to come round (spanOf), every note where it
// was, in the place of the first. The pattern changes in place, so every section playing it shows
// the merged loop; it sounds the same. → { name, cut } or null.
export function mergeLoops(song, si, ti, ks = null) {
  const t = song.tracks[ti], name = song.song[si]?.play[ti], p = t?.patterns[name];
  if (!isLoopPattern(p)) return null;
  const pick = [...new Set(ks ?? p.loops.map((_, k) => k))].filter(k => p.loops[k]).sort((a, b) => a - b);
  if (pick.length < 2) return null;
  const chosen = pick.map(k => p.loops[k]);
  const { span, cut } = spanOf(chosen), seen = new Set();
  const notes = notesOf(chosen, span).filter(x => { const k = `${x.tick}:${x.note}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map(x => ({ pos: x.tick, raw: x.tick, len: x.len, note: x.note, vel: x.vel })).sort((a, b) => a.pos - b.pos || a.note - b.note);
  const loop = { offset: 0, length: span, notes, q: { mode: 'off', grid: J.STEP } };
  const loops = p.loops.flatMap((l, k) => (k === pick[0] ? [loop] : pick.includes(k) ? [] : [copy(l)]));
  t.patterns[name] = { ...stepsFromLoops(loops, t.rate, p), loops };
  deriveTrack(t);
  return { name, cut, at: pick[0] };
}
