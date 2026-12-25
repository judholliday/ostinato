// The AI bandmate (docs/bandmate-design.md): parts suggested for one track over a stretch of the
// song. No DOM and no AI here: what the AI is told (contextFor), and checking what it answers
// (cleanParts). A trial so far (tools/bandmatetrial.mjs); the Song page doesn't use it yet.
//
// Times to and from the AI are bars of the stretch (1, 2…) and sixteenths within the bar (0-15 in
// 4/4), straight: swing is taken out of what it reads and put back into what it writes. Pitches are
// the ones heard, after tracks have followed the chords.
import * as M from './model.js';
import { renderSong } from './midifile.js';
import { chordAt } from './chords.js';

const STEP = M.RATES['1/16'];
const name = n => `${M.NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
const DRUMS = { 35: 'kick', 36: 'kick', 37: 'rim', 38: 'snare', 39: 'clap', 40: 'snare 2', 41: 'low tom', 42: 'closed hat', 43: 'low tom 2', 44: 'pedal hat', 45: 'mid tom', 46: 'open hat', 47: 'mid tom 2', 48: 'high tom', 49: 'crash', 50: 'high tom 2', 51: 'ride', 53: 'ride bell', 54: 'tambourine', 56: 'cowbell', 70: 'shaker' };
// Where each role's notes usually sit: a part whose middle is outside is moved by octaves.
const RANGE = { bass: [28, 52], lead: [55, 84], chords: [48, 76], pad: [45, 76], arp: [52, 86] };

export const sectionStarts = song => song.song.reduce((o, s, si) => [...o, o.at(-1) + s.bars * M.barTicks(M.meterAt(song, si))], [0]);

// The bars of a stretch [from, to) in song ticks: [{ n (the song's bar number, from 0), at, len, si, chords: [{ frac, chord }] }].
export function barsOf(song, from, to) {
  const out = [];
  let at = 0, n = 0;
  song.song.forEach((sec, si) => {
    const len = M.barTicks(M.meterAt(song, si));
    for (let b = 0; b < sec.bars; b++, n++, at += len) {
      if (at < from || at >= to) continue;
      const chords = [];
      for (let k = 0; k < len / STEP; k++) {
        const c = song.chords ? chordAt(song.chords, n, k * STEP / len)?.chord : null;
        if (c && c.name !== chords.at(-1)?.chord.name) chords.push({ step: k, chord: c });
      }
      out.push({ n, at, len, si, chords });
    }
  });
  return out;
}

// What each track is heard playing, on the straight grid: [[{ t (song ticks), step (whole sixteenths), len (sixteenths), note, vel }]].
export function heardParts(song) {
  const plain = { ...song, swing: 50, tracks: song.tracks.map(t => ({ ...t, feel: null })) };
  return renderSong(plain).tracks.map(t => t.notes.map(n => ({ t: n.tick, len: Math.max(0.25, Math.round(n.dur / STEP * 4) / 4), note: n.note, vel: n.vel })));
}
const isDrum = t => t.mode === 'steps' && M.roleOf(t) === 'drums';
const stepIn = (n, b) => Math.max(0, Math.round((n.t - b.at) / STEP * 2) / 2);
const inBar = (notes, b) => notes.filter(n => n.t >= b.at - STEP / 4 && n.t < b.at + b.len - STEP / 4);

// A track's bars as text the AI can read at a glance: drums as lanes, the rest as notes in order.
function barText(notes, b, drums) {
  const ns = inBar(notes, b), steps = b.len / STEP;
  if (!ns.length) return 'silent';
  if (drums) {
    return [...new Set(ns.map(n => n.note))].sort((a, z) => a - z).map(d => {
      const row = Array(steps).fill('.');
      for (const n of ns) if (n.note === d) row[Math.min(steps - 1, Math.floor(stepIn(n, b)))] = n.vel >= 105 ? 'X' : n.vel >= 65 ? 'x' : 'o';
      return `${DRUMS[d] || name(d)} (${d}): ${row.join('').replace(/(.{4})(?=.)/g, '$1 ')}`;
    }).join(' / ');
  }
  const at = new Map();
  for (const n of ns) { const k = stepIn(n, b); at.set(k, [...(at.get(k) || []), n]); }
  return [...at].sort((a, z) => a[0] - z[0]).map(([k, list]) => `${k}:${list.sort((a, z) => a.note - z.note).map(n => `${name(n.note)}(${n.note})`).join('+')} len ${Math.max(...list.map(n => n.len))} vel ${Math.max(...list.map(n => n.vel))}`).join(', ');
}
// Bars that say the same thing are written once.
function barsText(notes, bars, drums) {
  const out = [];
  bars.forEach((b, k) => {
    const text = barText(notes, b, drums), same = out.find(x => x.text === text);
    if (same) same.bars.push(k + 1); else out.push({ bars: [k + 1], text });
  });
  return out.map(x => ({ bars: x.bars.join(', '), plays: x.text }));
}

// What the AI is told. `kind`: 'new' | 'vary' | 'fill'; `text`: the musician's line (may be empty).
export function contextFor(song, { ti, from, to, kind = 'new', heard = heardParts(song) }) {
  const t = song.tracks[ti], bars = barsOf(song, from, to), drums = isDrum(t), offs = sectionStarts(song);
  const secName = si => song.song[si]?.name || `Section ${si + 1}`, si = bars[0].si, last = bars.at(-1).si, more = to < offs[last + 1];
  const others = song.tracks.map((o, oi) => ({ o, oi })).filter(({ o, oi }) => oi !== ti && !o.mute);
  const soundName = o => o.inst?.name || o.sound?.name || o.voice;
  const elsewhere = song.song.map((s, k) => k).filter(k => k !== si && heard[ti].some(n => n.t >= offs[k] && n.t < offs[k + 1]));
  const seen = new Set();
  return {
    tempo: song.bpm, meter: M.meterAt(song, si), sixteenthsPerBar: bars[0].len / STEP, swing: `${song.swing}% (added afterwards: write straight)`,
    key: song.scale ? M.scaleLabel(song.scale) : 'none set: go by the chords and what the others play',
    place: { section: secName(si), bars: bars.length, sectionOrder: song.song.map((_, k) => secName(k)).join(', '), next: more ? `${secName(last)} goes on` : song.song[last + 1] ? secName(last + 1) : 'the end' },
    chords: bars.every(b => !b.chords.length) ? 'none written: go by what the others play'
      : bars.map((b, k) => ({ bar: k + 1, chords: b.chords.map(c => `${c.step ? `from sixteenth ${c.step}: ` : ''}${c.chord.name} = ${c.chord.pcs.map(p => M.NOTE_NAMES[p]).join(' ')}`).join('; ') || 'none' })),
    track: { name: t.name, role: M.ROLES[M.roleOf(t)], sound: soundName(t), usualRange: drums ? 'General MIDI drum notes' : (r => `${name(r[0])}(${r[0]}) to ${name(r[1])}(${r[1]})`)(RANGE[M.roleOf(t)] || RANGE.lead) },
    ...(kind === 'new' ? {} : { playsHereNow: barsText(heard[ti], bars, drums) }),
    ...(kind === 'new' && heard[ti].some(n => n.t >= from && n.t < to) ? { playsHereNow: barsText(heard[ti], bars, drums), note: 'what it plays now is being replaced: write something different' } : {}),
    // This track in up to two other sections, so the new part belongs with them.
    elsewhere: elsewhere.map(k => ({ section: secName(k), plays: barsText(heard[ti], barsOf(song, offs[k], offs[k + 1]).slice(0, 4), drums) }))
      .filter(x => { const key = JSON.stringify(x.plays); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 2),
    others: others.map(({ o, oi }) => ({ track: o.name, role: M.ROLES[M.roleOf(o)], sound: soundName(o), plays: barsText(heard[oi], bars, isDrum(o)) })),
    ...spacesFor(song, ti, bars, heard),
  };
}

// What's worked out from the notes rather than left to the AI to count: where the kick is, and the
// sixteenths where no melody (or, for a melody, no other lead) starts or holds a note.
function spacesFor(song, ti, bars, heard) {
  const out = {}, role = M.roleOf(song.tracks[ti]);
  const kick = song.tracks.findIndex((t, k) => k !== ti && !t.mute && isDrum(t));
  if (kick >= 0 && role !== 'drums') out.kickOn = bars.map((b, k) => ({ bar: k + 1, sixteenths: [...new Set(inBar(heard[kick], b).filter(n => n.note === 35 || n.note === 36).map(n => stepIn(n, b)))] }));
  const leads = song.tracks.map((t, k) => k).filter(k => k !== ti && !song.tracks[k].mute && ['lead', 'arp'].includes(M.roleOf(song.tracks[k])));
  if (leads.length) out.leadLeavesFree = bars.map((b, k) => {
    const busy = new Set();
    for (const l of leads) for (const n of inBar(heard[l], b)) for (let s = Math.floor(stepIn(n, b)); s < stepIn(n, b) + n.len; s++) busy.add(s);
    return { bar: k + 1, sixteenths: Array.from({ length: b.len / STEP }, (_, s) => s).filter(s => !busy.has(s)) };
  });
  return out;
}

export const taskFor = ({ kind = 'new', text = '', bars }) => [
  { new: `Write a part for this track over these ${bars} bars.`, vary: `Write variations of what this track plays now over these ${bars} bars: keep its identity (its rhythm's shape, key notes, register) and change some of it.`,
    fill: `Keep what this track plays now, note for note, except in the last bar, which leads into the next section.` }[kind],
  text ? `The musician says: ${text}` : 'The musician gave no description: go by the song.',
].join(' ');

// The answer format (JSON schema).
export const partsSchema = (bars, steps, n = 3) => ({
  type: 'object', required: ['parts'], properties: { parts: { type: 'array', minItems: n, maxItems: n, items: {
    type: 'object', required: ['idea', 'risky', 'notes'], properties: {
      idea: { type: 'string' }, risky: { type: 'boolean' },
      notes: { type: 'array', maxItems: 400, items: { type: 'object', required: ['bar', 'at', 'note', 'len', 'vel'], properties: {
        bar: { type: 'integer', minimum: 1, maximum: bars }, at: { type: 'number', minimum: 0, maximum: steps - 0.25 },
        note: { type: 'integer', minimum: 0, maximum: 127 }, len: { type: 'number', minimum: 0.25, maximum: bars * steps }, vel: { type: 'integer', minimum: 1, maximum: 127 } } } },
    } } } } });

// The AI's parts, checked: → [{ idea, risky, notes: [{ t (ticks from the stretch's start), len, note, vel }], mended: [..], marks }]
// best fit first (the risky one last), and `dropped` with why. Notes that only sound unusual are
// kept: they're measured (`marks`), never mended.
export function cleanParts(song, { ti, from, to, answer, heard = heardParts(song) }) {
  const t = song.tracks[ti], role = M.roleOf(t), drums = isDrum(t), bars = barsOf(song, from, to), L = to - from;
  const parts = [], dropped = [];
  const swing = k => (Math.floor(k) % 2 === 1 && Number.isInteger(k) ? (song.swing / 100 - 0.5) * 2 * STEP : 0);
  const keyOf = ns => ns.map(n => `${Math.round(n.t / 6)}:${n.note}`).sort().join();
  const now = heard[ti].filter(n => n.t >= from && n.t < to).map(n => ({ t: n.t - from, note: n.note }));
  const seen = new Map(now.length ? [[keyOf(now), 'the same as what\'s there']] : []);
  for (const p of answer?.parts || []) {
    const mended = [], byAt = new Set();
    let notes = [];
    for (const n of Array.isArray(p.notes) ? p.notes : []) {
      const b = bars[n.bar - 1], at = Math.round(n.at * 4) / 4;
      if (!b || !(at >= 0) || at * STEP >= b.len || !Number.isInteger(n.note) || n.note < 0 || n.note > 127 || !(n.len > 0)) { mended.push('a note outside the bars left out'); continue; }
      const straight = b.at - from + at * STEP, k = `${straight}:${n.note}`;
      if (byAt.has(k)) continue;
      byAt.add(k);
      if (straight + n.len * STEP > L + 1) mended.push('a note held past the end cut');
      notes.push({ straight, t: Math.round(straight + swing(at)), len: Math.max(6, Math.round(Math.min(n.len * STEP, L - straight))), note: n.note, vel: Math.max(1, Math.min(127, Math.round(n.vel) || 90)) });
    }
    if (!notes.length) { dropped.push({ idea: p.idea, why: 'no notes' }); continue; }
    if (!drums) {
      // An octave or more outside the role's range: moved back in whole octaves.
      const sorted = notes.map(n => n.note).sort((a, z) => a - z), mid = sorted[sorted.length >> 1], [lo, hi] = RANGE[role] || RANGE.lead;
      const by = mid < lo - 5 ? Math.ceil((lo - mid) / 12) * 12 : mid > hi + 5 ? -Math.ceil((mid - hi) / 12) * 12 : 0;
      if (by) { notes = notes.map(n => ({ ...n, note: Math.max(0, Math.min(127, n.note + by)) })); mended.push(`moved ${Math.abs(by / 12)} octave${Math.abs(by) > 12 ? 's' : ''} ${by > 0 ? 'up' : 'down'}`); }
    }
    notes.sort((a, z) => a.t - z.t || a.note - z.note);
    const key = keyOf(notes.map(n => ({ t: n.straight, note: n.note })));
    if (seen.has(key)) { dropped.push({ idea: p.idea, why: seen.get(key) }); continue; }
    seen.set(key, 'the same as another');
    parts.push({ idea: String(p.idea || '').slice(0, 300), risky: p.risky === true, notes: notes.map(({ straight, ...n }) => n), mended: [...new Set(mended)], marks: drums ? null : marksOf(song, { ti, from, bars, heard, notes }) });
  }
  const cost = p => (p.marks ? p.marks.offChord + p.marks.clashes : 0);
  return { parts: parts.sort((a, z) => a.risky - z.risky || cost(a) - cost(z)), dropped };
}

// How a part sits with the song: the share of its notes on a beat that aren't in the chord there, and
// of its notes a semitone (or its octaves) from one another track sounds at that moment.
function marksOf(song, { ti, from, bars, heard, notes }) {
  let beats = 0, off = 0, clashes = 0;
  const others = song.tracks.flatMap((o, k) => (k === ti || o.mute || isDrum(o) ? [] : heard[k]));
  for (const n of notes) {
    const at = from + n.straight, b = bars.find(x => at >= x.at && at < x.at + x.len), step = (at - b.at) / STEP;
    const c = b.chords.findLast(x => x.step <= step)?.chord;
    if (step % 4 === 0 && c) { beats++; if (!c.pcs.includes(n.note % 12)) off++; }
    if (others.some(o => at >= o.t - 6 && at < o.t + o.len * STEP - 6 && [1, 11].includes(Math.abs(o.note - n.note) % 12))) clashes++;
  }
  return { offChord: beats ? off / beats : 0, clashes: clashes / notes.length };
}
