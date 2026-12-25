// The chord track: a progression the song's tracks can follow. No DOM or MIDI here.
//
// A progression is typed like a lead sheet: bars separated by "|", chords in a bar by spaces (they
// share the bar equally), "-" continues the chord before it, "%" repeats the bar before, "N.C."
// (no chord) lets following tracks play as written. "Am | F | C G | E7" is four bars, the third
// half C, half G. The song's `chords` (one progression for the whole song) plays from bar 1 and
// loops: from where playback starts in loop mode, from the top of the song in song mode, carrying
// on across sections. It's counted in bars, so sections in other meters get one bar per bar.
//
// A track's `follow` says how it follows (absent = it doesn't):
//   'move'  the pattern moves with each chord's root, by scale steps when the song has a scale (a
//           bassline or riff written over the key's tonic chord keeps its shape on every chord)
//   'fit'   each step's notes go to the nearest notes of the chord, keeping their register (chords
//           and pads written as any chord become the current one, a melody stays on chord tones)
// Note-pool tracks that follow play the current chord's notes instead of their pool.
import { NOTE_NAMES, SCALES } from './model.js';

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Chord qualities: intervals above the root (stacked, not folded into an octave).
const QUALITIES = {
  '': [0, 4, 7], maj: [0, 4, 7], M: [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7], '-': [0, 3, 7], 5: [0, 7],
  6: [0, 4, 7, 9], m6: [0, 3, 7, 9], 7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], M7: [0, 4, 7, 11], 'Δ': [0, 4, 7, 11], 'Δ7': [0, 4, 7, 11],
  m7: [0, 3, 7, 10], min7: [0, 3, 7, 10], '-7': [0, 3, 7, 10], mmaj7: [0, 3, 7, 11], 'm(maj7)': [0, 3, 7, 11],
  dim: [0, 3, 6], o: [0, 3, 6], dim7: [0, 3, 6, 9], o7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], 'ø': [0, 3, 6, 10], 'ø7': [0, 3, 6, 10],
  aug: [0, 4, 8], '+': [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], sus: [0, 5, 7], '7sus4': [0, 5, 7, 10], '7sus': [0, 5, 7, 10],
  9: [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14],
  11: [0, 4, 7, 10, 14, 17], m11: [0, 3, 7, 10, 14, 17], 13: [0, 4, 7, 10, 14, 21],
};
const pcOf = (letter, acc) => (PC[letter] + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0) + 12) % 12;
const mod12 = n => ((n % 12) + 12) % 12;

// "C#m7/G#" → { name, root (0-11), bass (0-11), ints: [0, 3, 7, 10], pcs: [1, 4, 8, 11] }, or null.
export function parseChord(text) {
  const m = /^([A-Ga-g])([#b♯♭]?)([^/]*)(?:\/([A-Ga-g])([#b♯♭]?))?$/.exec(String(text).trim());
  if (!m) return null;
  const ints = QUALITIES[m[3]];
  if (!ints) return null;
  const root = pcOf(m[1].toUpperCase(), m[2]);
  const bass = m[4] ? pcOf(m[4].toUpperCase(), m[5]) : root;
  return { name: String(text).trim(), root, bass, ints, pcs: [...new Set(ints.map(i => (root + i) % 12))] };
}

// The progression's bars: [[chord | null, …], …] (null = no chord). Returns { bars, errors }.
export function parseProgression(text) {
  const bars = [], errors = [];
  let last = null;
  for (const raw of String(text || '').split('|')) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    if (tokens.length === 1 && tokens[0] === '%') { if (bars.length) bars.push([...bars[bars.length - 1]]); continue; }
    const bar = [];
    for (const tk of tokens) {
      if (tk === '-' || tk === '/') { bar.push(last); continue; }
      if (/^n\.?c\.?$/i.test(tk)) { last = null; bar.push(null); continue; }
      const c = parseChord(tk);
      if (!c) { errors.push(tk); continue; }
      bar.push(c); last = c;
    }
    if (bar.length) bars.push(bar.slice(0, 8));
  }
  return { bars: bars.slice(0, 64), errors };
}

const parsed = new Map(); // text -> { bars, errors }, so the engine doesn't parse on every step
export function progression(text) {
  let p = parsed.get(text);
  if (!p) { p = parseProgression(text); if (parsed.size > 200) parsed.clear(); parsed.set(text, p); }
  return p;
}

// The chord in bar `n` (counted from 0 where the progression started; it loops), `frac` (0-1) of the
// way through that bar: { chord | null, bar (in the progression), slot } or null without one.
export function chordAt(text, n, frac = 0) {
  const { bars } = progression(text);
  if (!bars.length) return null;
  const bar = ((n % bars.length) + bars.length) % bars.length, slots = bars[bar];
  const slot = Math.min(slots.length - 1, Math.max(0, Math.floor(frac * slots.length)));
  return { chord: slots[slot], bar, slot };
}

// The note a 'move' track's patterns are written over: the scale's tonic, else the first chord's root.
export function referenceRoot(song, text) {
  if (song.scale) return song.scale.root;
  return progression(text).bars.flat().find(Boolean)?.root ?? 0;
}

// 'move': the note shifted from the reference root to the chord's root (its bass, for a slash chord:
// a bassline under C/E starts on E). With a scale and both roots
// in it, by scale steps (C E G over C becomes D F A over Dm in C major); otherwise by semitones.
// Shifts go the shorter way (at most half an octave), so the line stays in its register.
export function moveNote(note, chord, ref, scale) {
  const deg = scale && SCALES[scale.type], idx = pc => deg ? deg.indexOf(mod12(pc - scale.root)) : -1;
  const target = chord.bass, a = idx(ref), b = idx(target), n = deg?.length;
  if (deg && a >= 0 && b >= 0 && idx(note) >= 0) {
    let steps = b - a;
    if (steps > n / 2) steps -= n; else if (steps < -n / 2) steps += n;
    const i = idx(note), k = i + steps;
    return note - deg[i] + deg[((k % n) + n) % n] + 12 * Math.floor(k / n);
  }
  let d = mod12(target - ref);
  if (d > 6) d -= 12;
  return note + d;
}

// 'fit': the step's notes moved to the chord, each (from the lowest) to the nearest chord note not
// already taken, so a written chord becomes the nearest voicing of the current one.
export function fitNotes(notes, chord) {
  const sorted = [...notes].sort((a, b) => a - b), used = new Set(), out = new Map();
  const nearest = (n, pcs) => {
    let best = null;
    for (let d = 0; d <= 12 && best === null; d++) for (const c of [n - d, n + d]) if (best === null && pcs.includes(mod12(c)) && !used.has(c)) best = c;
    return best ?? n;
  };
  sorted.forEach(n => {
    const m = nearest(n, chord.pcs);
    used.add(m);
    out.set(n, m);
  });
  return out;
}

// Where a track that follows the chords plays these notes (sounding together) under a chord, as a Map
// of written note → note played, or null when they stay as written. `at` = { chord, from, text }: the
// chord there, the chord the parts were written over (song `written`) and the progression's text.
export function followNotes(song, track, notes, at) {
  if (!track.follow || track.mode === 'pool' || !at?.chord) return null;
  return track.follow === 'fit' ? fitNotes(notes, at.chord)
    : track.follow === 'keep' ? new Map(notes.map(n => [n, at.from ? rechord(n, at.from, at.chord, song.scale) : n]))
      : new Map(notes.map(n => [n, moveNote(n, at.chord, referenceRoot(song, at.text), song.scale)]));
}

// A following note-pool track's notes: the chord from the root nearest the pool's lowest note (so
// it stays in the pool's register), over two octaves when the pool spans more than one.
export function chordPool(chord, pool) {
  const lo = pool.length ? Math.min(...pool) : 48, span = pool.length ? Math.max(...pool) - lo : 0;
  let d = mod12(chord.root - lo);
  if (d > 6) d -= 12;
  const root = lo + d;
  const one = chord.ints.map(i => root + i);
  if (chord.bass !== chord.root) one.unshift(root - mod12(chord.root - chord.bass));
  return span > 12 ? [...one, ...chord.ints.map(i => root + 12 + i)] : one;
}

// ---- progressions in a key ----

// Triads (or sevenths) on each degree of a seven-note scale; five- and six-note scales use their
// parent (minor pentatonic and blues → minor, major pentatonic → major).
const PARENT = { 'minor pentatonic': 'minor', 'major pentatonic': 'major', blues: 'minor' };
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
function diatonic(scale, degree, sevenths = false) {
  // Harmonic minor: natural minor's chords, but a major V (the raised seventh is its point).
  const type = scale.type === 'harmonic minor' && degree !== 4 ? 'minor' : PARENT[scale.type] || scale.type, deg = SCALES[type];
  const at = k => deg[(degree + k) % 7] + 12 * Math.floor((degree + k) / 7);
  const ints = [0, 2, 4, ...(sevenths ? [6] : [])].map(k => at(k) - at(0));
  const name = Object.entries(QUALITIES).find(([q, v]) => ['', 'm', 'dim', 'aug', '7', 'maj7', 'm7', 'm7b5', 'mmaj7'].includes(q) && v.join() === ints.join())?.[0];
  return `${NOTE_NAMES[(scale.root + deg[degree]) % 12]}${name ?? ''}`;
}
// Common progressions as scale degrees (0 = the tonic), for major-like and minor-like keys.
const BLUES = ['12-bar blues', [0, 0, 0, 0, 5, 5, 0, 0, 7, 5, 0, 7]]; // semitones, dominant sevenths
const COMMON = {
  dorian: [['Dorian vamp', [0, 3]], ['Dorian walk', [0, 1, 2, 1]], ['Dorian rise', [0, 6, 3, 3]], ['Minor loop', [0, 3, 6, 2]], BLUES],
  mixolydian: [['Mixolydian rock', [0, 6, 3, 0]], ['Mixolydian vamp', [0, 6]], ['Rock', [0, 3, 0, 4]], BLUES],
  phrygian: [['Phrygian vamp', [0, 1]], ['Phrygian descent', [0, 1, 6, 1]], ['Dark loop', [0, 5, 1, 0]]],
  major: [['Pop', [0, 4, 5, 3]], ['Fifties', [0, 5, 3, 4]], ['Sensitive', [5, 3, 0, 4]], ['Jazz ii–V–I', [1, 4, 0, 0], true], ['Rock', [0, 3, 0, 4]], ['Canon', [0, 4, 5, 2, 3, 0, 3, 4]], ['Two-chord', [0, 3]], BLUES],
  minor: [['Epic', [0, 5, 2, 6]], ['Andalusian', [0, 6, 5, 4]], ['Dark pop', [0, 5, 3, 4]], ['Minor loop', [0, 3, 6, 2]], ['Moody', [0, 0, 5, 5]], ['House', [0, 6, 5, 6], true], ['Two-chord', [0, 6]], BLUES],
};
const MINORISH = new Set(['minor', 'dorian', 'phrygian', 'harmonic minor', 'minor pentatonic', 'blues']);
// [{ name, text, numerals }] for the scale (C major when there's none).
export function commonProgressions(scale) {
  const sc = scale && SCALES[scale.type] ? scale : { root: 0, type: 'major' };
  const list = COMMON[sc.type] || COMMON[MINORISH.has(sc.type) ? 'minor' : 'major'];
  return list.map(([name, degs, sev]) => name === BLUES[0] ? {
    name, text: degs.map(d => `${NOTE_NAMES[(sc.root + d) % 12]}7`).join(' | '), numerals: 'I7–IV7–V7',
  } : {
    name, text: degs.map(d => diatonic(sc, d, sev)).join(' | '),
    numerals: degs.map(d => { const c = parseChord(diatonic(sc, d)); const r = ROMAN[d]; return c && c.ints[1] === 3 ? r.toLowerCase() + (c.ints[2] === 6 ? '°' : '') : r; }).join('–'),
  });
}

// ---- changing the chords under parts written over other chords ----

// A note written over chord `from` as it should sound over chord `to`: a chord tone becomes the same
// tone of the new chord (root to root, third to third, a seventh the new chord lacks to its nearest
// tone), other notes move with the root (by scale steps, as 'move' does), each the nearest way. When
// a song's parts are written over found chords (song `written`), following tracks use this, so a
// melody keeps its passing notes and a bassline its shape while the progression changes.
export function rechord(note, from, to, scale) {
  if (!from || !to) return note;
  const rel = mod12(note - from.root), k = from.ints.findIndex(i => mod12(i) === rel);
  let d = mod12(to.root - from.root);
  if (d > 6) d -= 12;
  if (k < 0) return moveNote(note, { bass: to.root }, from.root, scale);
  const want = to.ints[Math.min(k, to.ints.length - 1)];
  const pc = mod12(to.root + want), aim = note + d;
  return aim + ((mod12(pc - aim) + 6) % 12) - 6;
}

// ---- finding chords in notes ----

// Chord shapes tried when finding chords, with a small cost for the less plain ones.
const FIND = [['', 0], ['m', 0], ['7', 0.05], ['m7', 0.05], ['maj7', 0.06], ['dim', 0.1], ['sus4', 0.1], ['sus2', 0.12], ['m7b5', 0.12]];
const scalePcs = scale => scale && SCALES[scale.type] ? SCALES[scale.type].map(d => (scale.root + d) % 12) : null;

// How much each pitch class sounds in [from, to): duration heard, the lowest notes counted half again
// (a chord is heard from its bass up). notes: [{ tick, dur, note }]. → { w: [12], bass: [12], total }
export function pitchWeights(notes, from, to) {
  const w = new Array(12).fill(0), bass = new Array(12).fill(0);
  const here = notes.filter(n => n.tick < to && n.tick + n.dur > from);
  if (!here.length) return { w, bass, total: 0 };
  const lo = Math.min(...here.map(n => n.note));
  for (const n of here) {
    const d = Math.min(to, n.tick + n.dur) - Math.max(from, n.tick), pc = mod12(n.note);
    w[pc] += d;
    if (n.note <= lo + 4) { w[pc] += d * 0.5; bass[pc] += d; }
  }
  return { w, bass, total: w.reduce((a, b) => a + b, 0) };
}

// How well a chord explains those weights, about −1 … 1 (higher is better): its notes heard, others
// counted against it, its tones missing cost a little, in the key and over its own bass help.
export function chordScore(c, { w, bass, total }, keyPcs = null) {
  if (!c || !total) return 0;
  let s = 0;
  for (let pc = 0; pc < 12; pc++) s += c.pcs.includes(pc) ? w[pc] : -0.7 * w[pc];
  s /= total;
  s -= 0.12 * c.pcs.filter(pc => !w[pc]).length;
  if (keyPcs && c.pcs.every(pc => keyPcs.includes(pc))) s += 0.08;
  const bassTotal = bass.reduce((a, b) => a + b, 0);
  if (bassTotal) s += 0.15 * (bass[c.root] / bassTotal);
  return s;
}

function bestChord(weights, keyPcs) {
  let best = null;
  for (let r = 0; r < 12; r++) for (const [q, cost] of FIND) {
    const c = parseChord(NOTE_NAMES[r] + q), s = chordScore(c, weights, keyPcs) - cost;
    if (!best || s > best.score) best = { chord: c, score: s };
  }
  return best;
}

// The chords a song's notes outline, bar by bar. notes: [{ tick, dur, note }] (drums left out);
// bars: [{ tick, len }] every bar of the song in order. A bar gets two chords when its halves are
// clearly different; a bar with nothing sounding keeps the chord before. The result is shortened to
// the shortest repeating length (1, 2, 4, 8 or 16 bars) that matches 85% of the song's bars.
// → { text, bars: [names per bar], period, sure (0-1: how much of what's heard the chords explain) }
export function findChords(notes, bars, scale = null) {
  const keyPcs = scalePcs(scale), names = [], scores = [];
  let last = null;
  for (const b of bars) {
    const all = pitchWeights(notes, b.tick, b.tick + b.len);
    if (!all.total) { names.push(last ? last.name : 'N.C.'); continue; }
    const whole = bestChord(all, keyPcs);
    const h = b.len / 2, w1 = pitchWeights(notes, b.tick, b.tick + h), w2 = pitchWeights(notes, b.tick + h, b.tick + b.len);
    const a = w1.total && bestChord(w1, keyPcs), c = w2.total && bestChord(w2, keyPcs);
    if (a && c && a.chord.name !== c.chord.name && (a.score + c.score) / 2 > whole.score + 0.2) {
      names.push(`${a.chord.name} ${c.chord.name}`);
      scores.push((a.score + c.score) / 2);
      last = c.chord;
    } else {
      names.push(whole.chord.name);
      scores.push(whole.score);
      last = whole.chord;
    }
  }
  if (!names.length) return { text: '', bars: [], period: 0, sure: 0 };
  let period = names.length;
  for (const p of [1, 2, 4, 8, 16]) {
    if (p >= names.length) break;
    const hits = names.filter((n, i) => n === names[i % p]).length;
    if (hits / names.length >= 0.85) { period = p; break; }
  }
  // Each place in the repeat takes the chord heard there most often.
  const out = Array.from({ length: Math.min(period, 64) }, (_, k) => {
    const count = new Map();
    for (let i = k; i < names.length; i += period) count.set(names[i], (count.get(names[i]) || 0) + 1);
    return [...count].sort((x, y) => y[1] - x[1])[0][0];
  });
  const sure = scores.length ? Math.max(0, Math.min(1, scores.reduce((a, b) => a + b, 0) / scores.length)) : 0;
  return { text: out.join(' | '), bars: names, period, sure };
}

// How well a progression fits notes already written (the same score, bar by bar, as the progression
// loops over the song's bars), or null when there's nothing to fit.
export function progressionFit(text, notes, bars, scale = null) {
  const keyPcs = scalePcs(scale), p = parseProgression(text).bars;
  if (!p.length) return null;
  let sum = 0, n = 0;
  bars.forEach((b, i) => {
    const slots = p[i % p.length], len = b.len / slots.length;
    slots.forEach((c, k) => {
      const wt = pitchWeights(notes, b.tick + k * len, b.tick + (k + 1) * len);
      if (wt.total && c) { sum += chordScore(c, wt, keyPcs); n++; }
    });
  });
  return n ? sum / n : null;
}

// ---- suggestions ----

// Progressions made up in a key: a walk from home through chords that lead away (IV, ii) and back
// (V, vii), as most songs move, with a few borrowed turns. Each with words for how it feels.
// → [{ text, numerals, feel }], `count` of them, different from each other and from `avoid` (texts).
// Repeats in a list make a chord likelier (diminished chords rarely: few songs lean on them).
const ROLE_MAJOR = { home: [0, 0, 5, 5, 2], away: [3, 3, 3, 1, 1], back: [4, 4, 4, 4, 6] };
const ROLE_MINOR = { home: [0, 0, 2, 5, 5], away: [3, 3, 3, 3, 1], back: [4, 4, 6, 6, 6] };
const NEXT = { home: [['away', 0.45], ['back', 0.3], ['home', 0.25]], away: [['back', 0.5], ['home', 0.3], ['away', 0.2]], back: [['home', 0.75], ['away', 0.25]] };
export function suggestProgressions(scale, { count = 6, seed = 1, avoid = [] } = {}) {
  const sc = scale && SCALES[scale.type] ? scale : { root: 0, type: 'major' };
  const minor = MINORISH.has(sc.type), roles = minor ? ROLE_MINOR : ROLE_MAJOR;
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2 ** 32; };
  const pick = list => list[Math.floor(rnd() * list.length)];
  const weighted = list => { let r = rnd(); for (const [v, p] of list) { if ((r -= p) <= 0) return v; } return list[0][0]; };
  const roleOf = d => Object.keys(roles).find(k => roles[k].includes(d)) || 'home';
  const seen = new Set(avoid), out = [];
  for (let tries = 0; out.length < count && tries < count * 40; tries++) {
    const len = rnd() < 0.25 ? 8 : 4, sev = rnd() < 0.25;
    const degs = [rnd() < 0.75 ? 0 : pick([...roles.home, ...roles.away])];
    while (degs.length < len) {
      const role = weighted(NEXT[roleOf(degs.at(-1))]);
      let d = pick(roles[role]);
      for (let k = 0; k < 4 && d === degs.at(-1) && (rnd() < 0.8 || d === degs.at(-2)); k++) d = pick(roles[role]);
      if (d === degs.at(-1) && d === degs.at(-2)) continue; // never three of one chord running
      degs.push(d);
    }
    // A loop has to want to come round: not the same chord at its end and start, nor all one chord.
    if (degs.at(-1) === degs[0] && len === 4) degs[3] = pick(roles.back);
    if (new Set(degs).size < 2) continue;
    const text = degs.map(d => diatonic(sc, d, sev)).join(' | ');
    if (seen.has(text)) continue;
    seen.add(text);
    const numerals = degs.map(d => { const c = parseChord(diatonic(sc, d)); const r = ROMAN[d]; return c && c.ints[1] === 3 ? r.toLowerCase() + (c.ints[2] === 6 ? '°' : '') : r; }).join('–');
    out.push({ text, numerals, feel: feelOf(degs, minor, sev) });
  }
  return out;
}
// A few words for how a progression in degrees feels.
function feelOf(degs, minor, sev) {
  const words = [];
  const last = degs.at(-1), has = d => degs.includes(d);
  words.push(minor ? (has(5) || has(2) ? 'moody' : 'dark') : (has(5) ? 'bittersweet' : 'bright'));
  if (last === 4 || last === 6) words.push('pulls back round');
  else if (last === 0) words.push('restful');
  if (minor && has(6) && has(5)) words.push('epic');
  if (!minor && has(3) && !has(4)) words.push('open');
  if (sev) words.push('jazzy');
  if (degs.length === 8) words.push('long');
  return words.join(', ');
}
