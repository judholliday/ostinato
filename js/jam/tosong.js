// A jam as a Sequencer song (no page; tools/jamtest.mjs): a track per layer with its sound, a
// section per moment, and for each track one pattern per different set of loops it has across the
// moments. One-way: the jam isn't changed.
//
// A layer's stacked loops become one pattern, long enough for all of them to come round together
// (1 bar + 4 bars = 4 bars; 3 + 4 = 12), up to the longest pattern a track can hold. Each track
// gets the step size its notes sit on best (sixteenths, sixteenth triplets or thirty-seconds),
// and what's still off the grid is kept as each note's timing offset, so loose playing stays loose.
import * as M from '../seq/model.js';
import { typeOf } from '../lab/sounds.js';
import { BAR, notesBetween, snapshot, sameMoment, isEmpty } from './model.js';

const ROLE_OF_TYPE = { Drums: 'drums', Bass: 'bass', Pad: 'pad', Strings: 'pad', Keys: 'chords', Organ: 'chords', Brass: 'chords', Arp: 'arp' };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => a / gcd(a, b) * b;
const CAP = M.MAX_STEPS * M.RATES['1/16']; // the longest pattern: 16 bars of sixteenths

// How long a set of loops takes to come round (ticks), and whether that had to be cut short.
function spanOf(loops) {
  const longest = Math.max(...loops.map(l => l.length));
  const all = loops.reduce((n, l) => (n > CAP ? n : lcm(n, l.length)), 1);
  if (all <= CAP) return { span: all, cut: false };
  return { span: Math.min(CAP, Math.max(longest, Math.floor(CAP / longest) * longest)), cut: true };
}
// Every note of a set of loops over one span, from the top of the jam's clock.
const notesOf = (loops, span) => loops.flatMap(l => notesBetween(l, 0, span));

// The step size a track's notes fit best: sixteenths unless sixteenth triplets are clearly closer
// or the part needs thirty-seconds, and the patterns still fit.
function pickRate(sets) {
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

function patternOf(notes, span, rate) {
  const length = span / rate, byStep = new Map();
  for (const x of notes) {
    const at = Math.round(x.tick / rate), i = at % length;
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

// → { song, notes: [what to know about it] }, or null when nothing is looping in any moment.
export function jamToSong(jam) {
  const now = snapshot(jam), states = jam.moments.map((m, i) => ({ ...m, name: `Moment ${i + 1}` }));
  if (!isEmpty(jam) && !jam.moments.some(m => sameMoment(m, now))) states.push({ ...now, name: jam.moments.length ? 'Now' : '' });
  const used = states.filter(st => st.layers.some(l => l.loops.length));
  if (!used.length) return null;
  const notes = [], song = M.newSong();
  song.name = jam.name.slice(0, 60);
  song.bpm = Math.round(jam.bpm);
  song.tracks = [];
  song.song = used.map(st => ({ bars: 1, play: [], ...(st.name ? { name: st.name } : {}) }));
  let cut = false, merged = false;
  jam.layers.forEach((layer, li) => {
    // The different sets of loops this layer has across the moments: one pattern each.
    const sets = [], plays = used.map(st => {
      const loops = st.layers[li]?.loops || [];
      if (!loops.length) return -1;
      const key = JSON.stringify(loops);
      let k = sets.findIndex(s => s.key === key);
      if (k < 0 && sets.length < M.MAX_PATTERNS) { const sp = spanOf(loops); cut ||= sp.cut; merged ||= loops.length > 1; sets.push({ key, span: sp.span, notes: notesOf(loops, sp.span) }); k = sets.length - 1; }
      return k;
    });
    if (!sets.length) return; // a layer never used
    const rate = pickRate(sets), g = layer.level * 1.25, patch = layer.sound.patch;
    const t = M.newTrack(song.tracks.length, { name: M.freeTrackName(song, layer.name), mode: 'steps', rate,
      role: patch.modules.some(m => m.type === 'drums') ? 'drums' : ROLE_OF_TYPE[typeOf(patch)] || 'lead',
      inst: M.cleanInst({ name: layer.sound.name, patch }), vol: Math.round(g <= 1 ? 100 * Math.sqrt(g) : 100 + (g - 1) * 9), mute: !!layer.muted });
    t.patterns = {};
    sets.forEach((s, k) => { t.patterns[M.PATTERN_NAMES[k]] = patternOf(s.notes, s.span, M.RATES[rate]); });
    for (const name of M.PATTERNS) t.patterns[name] ||= M.newPattern();
    song.tracks.push(t);
    used.forEach((st, si) => {
      const k = plays[si], silent = k < 0 || st.layers[li]?.muted;
      song.song[si].play.push(silent ? null : M.PATTERN_NAMES[k]);
      if (k >= 0) song.song[si].bars = Math.min(M.MAX_SECTION_BARS, Math.max(song.song[si].bars, Math.ceil(sets[k].span / BAR)));
    });
    // The pattern showing on the track: what it plays in the last section it's in.
    const last = [...plays].reverse().find(k => k >= 0);
    t.pattern = M.PATTERN_NAMES[last];
    if (rate !== '1/16') notes.push(`${t.name} is in ${rate === '1/32' ? 'thirty-seconds' : 'sixteenth triplets'}.`);
  });
  if (merged) notes.push('Loops stacked on a layer are one pattern now.');
  if (cut) notes.push('Some loops of different lengths would take more than 16 bars to come round together, so their pattern stops at 16.');
  return { song: M.normalizeSong(song), notes };
}
