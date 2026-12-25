// Targeted nudges for Breed toward a recording (docs/sound-match-design.md §3): from the prints of a
// recording and of a sound (core/soundprint.js), small changes to the sound's settings that should
// bring one part of it closer: too bright → the filter down, attack too slow → the attack shortened,
// no vibrato → an LFO on the pitch at the recording's rate. No DOM or audio (tools/matchtest.mjs); whether
// a nudge helped is for the search (toward.js) to measure.
//
//   nudgesFor(patch, T, C) → [{ key, part, patch, note }]   T, C: the recording's and the sound's prints
//
// Each is a whole patch, clean by normalizePatch and still with something to hear; `part` is the
// comparePrints part it's meant to move, `note` says what changed.
import { MODULES, normalizePatch, copyPatch, defaultParams, newId, paramOf, MAX_MODULES } from './patch.js';
import { heardModules } from './patchview.js';
import { soundMakers } from './breed.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const has = (m, key) => !!paramOf(m.type, key) && typeof m.params[key] === 'number';
const setP = (m, key, v) => { const p = paramOf(m.type, key); m.params[key] = clamp(p.step ? Math.round(v / p.step) * p.step : +v.toPrecision(4), p.min, p.max); };
const db = v => 10 ** (v / 20);
const sec = s => (s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(1)} s`);

// ---- What differs, in numbers ----
// Mean difference (sound − recording) over the recording's frames between two times, louder frames counting more.
function meanDiff(T, C, from, to, of) {
  let d = 0, w = 0;
  for (const f of T.frames) {
    if (f.t < from || f.t >= to || f.level <= -50) continue;
    const g = C.frames[clamp(Math.round((f.t - C.frames[0].t) / C.hop), 0, C.frames.length - 1)], x = of(g, f), k = (f.level + 50) / 50;
    if (!Number.isFinite(x)) continue;
    d += x * k; w += k;
  }
  return w ? d / w : 0;
}
const octaves = (g, f) => (g.centroid > 0 && f.centroid > 0 ? Math.log2(g.centroid / f.centroid) : NaN);
const bandDiff = (a, b) => (g, f) => { let s = 0; for (let j = a; j < b; j++) s += g.bands[j] - f.bands[j]; return s / (b - a); };
// How long a print takes to fall 40 dB, judged from its slope if it hadn't by the end (Infinity: it holds).
export function ringTime(p) {
  if (p.rings != null) return Math.max(0.02, p.rings);
  if (p.sustain != null) return Infinity;
  const tail = p.env.slice(-20), end = -tail.reduce((s, v) => s + v, 0) / Math.max(1, tail.length);
  return end < 3 ? Infinity : Math.max(0.02, (p.seconds - p.peakAt) * 40 / end);
}
export function gaps(T, C) {
  return {
    bright: meanDiff(T, C, 0, Infinity, octaves), start: meanDiff(T, C, 0, 0.1, octaves), later: meanDiff(T, C, 0.4, Infinity, octaves),
    low: meanDiff(T, C, 0, Infinity, bandDiff(0, 7)), mid: meanDiff(T, C, 0, Infinity, bandDiff(7, 18)), high: meanDiff(T, C, 0, Infinity, bandDiff(18, 24)),
    semis: T.pitched && C.pitched ? Math.round(12 * Math.log2(C.hz / T.hz)) : 0,
    ringT: ringTime(T), ringC: ringTime(C),
    noiseStart: Math.log10(Math.max(1e-4, C.noise.attack) / Math.max(1e-4, T.noise.attack)), noiseBody: Math.log10(Math.max(1e-4, C.noise.body) / Math.max(1e-4, T.noise.body)),
  };
}

// ---- The parts of a patch a nudge works on ----
function partsOf(p) {
  const heard = heardModules(p), on = p.modules.filter(m => heard.has(m.id) && !m.off), byId = id => p.modules.find(m => m.id === id);
  const makers = soundMakers(p);
  const intoFm = m => { const to = p.audio.filter(c => c.from === m.id).map(c => byId(c.to)); return to.length > 0 && to.every(x => x?.type === 'fmop'); };
  const amps = on.filter(m => m.type === 'amp'), carriers = on.filter(m => m.type === 'fmop' && !intoFm(m));
  return { on, byId, makers, amps, carriers, shapers: amps.length ? amps : carriers,
    pitched: on.filter(m => MODULES[m.type].targets.pitch && !intoFm(m) && ['osc', 'wavetable', 'fmop', 'string', 'resonator'].includes(m.type)),
    lowpass: on.filter(m => m.type === 'filter' && m.params.type === 'lowpass'), of: t => on.filter(m => m.type === t) };
}
const room = (p, n = 1) => p.modules.length + n <= MAX_MODULES;
function add(p, type, params, id = newId(p, type)) {
  const m = { id, type, params: { ...defaultParams(type), ...params } };
  p.modules.push(m);
  return m;
}
// Puts a new effect last, just before the output.
function addLast(p, type, params) {
  const m = add(p, type, params);
  p.audio = [...p.audio.map(c => (c.to === 'out' ? { ...c, to: m.id } : c)), { from: m.id, to: 'out' }];
  return m;
}

// ---- The table: [key, part, (q, x) → note, or null when it doesn't apply] ----
// q: a copy of the patch to change; x: { T, C, g (gaps), ...partsOf(q) }.
const brightBy = k => (q, { g, lowpass, of, on }) => {
  if (Math.abs(g.bright) < 0.12) return null;
  const d = clamp(-g.bright * k, -2.5, 2.5), word = d > 0 ? 'brighter' : 'darker';
  if (lowpass.length) { for (const m of lowpass) setP(m, 'cutoff', Math.max(80, m.params.cutoff * 2 ** d)); return `Filter ${d > 0 ? 'opened' : 'closed'} to be ${word}.`; }
  const fm = on.filter(m => m.type === 'fmop' && q.audio.some(c => c.to === m.id));
  if (fm.length) { for (const m of fm) setP(m, 'fm', m.params.fm * 2 ** d); return `FM depth changed to be ${word}.`; }
  const body = on.filter(m => has(m, m.type === 'string' ? 'brightness' : 'bright'));
  if (body.length) { for (const m of body) { const key = m.type === 'string' ? 'brightness' : 'bright'; setP(m, key, m.params[key] + d * 0.2); } return `${MODULES[body[0].type].label} made ${word}.`; }
  const eq = of('eq')[0] || (room(q) ? addLast(q, 'eq', {}) : null);
  if (!eq) return null;
  setP(eq, 'high', eq.params.high + d * 5);
  return `Treble ${d > 0 ? 'up' : 'down'}.`;
};
const wave = w => (q, { on, T, C }) => {
  const osc = on.filter(m => m.type === 'osc');
  if (!osc.length || !T.pitched || !C.pitched) return null;
  const m = osc.reduce((a, b) => (b.params.level > a.params.level ? b : a));
  if (m.params.wave === w) return null;
  m.params.wave = w;
  return `${osc.length > 1 ? 'The loudest oscillator' : 'The oscillator'} is now a ${w}.`;
};
const TABLE = [
  ['octave', 'bands', (q, { g, pitched }) => {
    const oct = -Math.round(g.semis / 12);
    if (!oct || Math.abs(g.semis - -oct * 12) > 1 || !pitched.length) return null;
    for (const m of pitched) {
      if (has(m, 'octave')) { if (Math.abs(m.params.octave + oct) > paramOf(m.type, 'octave').max) return null; setP(m, 'octave', m.params.octave + oct); }
      else if (!has(m, 'ratio')) return null;
    }
    for (const m of q.modules) if (m.type === 'fmop') { const r = m.params.ratio * 2 ** oct; if (r < 0.25 || r > 16) return null; setP(m, 'ratio', r); }
    return `Moved ${Math.abs(oct)} octave${Math.abs(oct) > 1 ? 's' : ''} ${oct > 0 ? 'up' : 'down'}, to the recording's.`;
  }],
  ['bright', 'brightness', brightBy(1)],
  ['bright-half', 'brightness', brightBy(0.5)],
  ['sweep', 'brightness', (q, { g, lowpass, on }) => {
    const d = g.later - g.start; // positive: the recording starts brighter, against its later part, than the sound does
    if (Math.abs(d) < 0.3 || !lowpass.length) return null;
    const f = lowpass[0], c = q.mod.find(x => x.to === `${f.id}.cutoff` && on.some(m => m.id === x.from && m.type === 'env'));
    if (c) { c.amount = Math.round(clamp(c.amount + d * 1200, -9600, 9600)); return `The filter's envelope moves it ${d > 0 ? 'more' : 'less'}.`; }
    if (!room(q)) return null;
    const e = add(q, 'env', { attack: 0.002, decay: 0.4, sustain: 0, release: 0.4 });
    q.mod.push({ from: e.id, to: `${f.id}.cutoff`, amount: Math.round(clamp(d * 1200, -4800, 4800)) });
    return `A new envelope ${d > 0 ? 'opens' : 'closes'} the filter at the start of each note.`;
  }],
  ['attack', 'loudness', (q, { T, C, shapers }) => {
    if (!shapers.length || Math.abs(T.attack - C.attack) <= 0.01 || (C.attack < T.attack * 1.4 && C.attack > T.attack / 1.4)) return null;
    for (const m of shapers) setP(m, 'attack', Math.max(0.001, T.attack <= 0.01 ? 0.001 : T.attack));
    return `Attack ${T.attack > C.attack ? 'slower' : 'faster'} (about ${sec(Math.max(0.001, T.attack))}).`;
  }],
  ['hold', 'loudness', (q, { T, C, shapers }) => {
    if (T.sustain == null || (C.sustain != null && Math.abs(C.sustain - T.sustain) < 2)) return null;
    if (!shapers.length) return null;
    for (const m of shapers) setP(m, 'sustain', clamp(db(T.sustain), 0.05, 1));
    return 'Holds at the recording\'s level while the key is down.';
  }],
  ['ring', 'loudness', (q, { g, T, shapers, on }) => {
    if (T.sustain != null || !Number.isFinite(g.ringT)) return null;
    const ratio = Number.isFinite(g.ringC) ? g.ringT / g.ringC : 0;
    if (ratio > 0.8 && ratio < 1.25) return null;
    const bodies = on.filter(m => (m.type === 'string' || m.type === 'resonator') && has(m, 'decay'));
    if (!shapers.length && !bodies.length) return null;
    // An envelope falls 40 dB in 1.15 × its decay; one that already dies away is scaled instead.
    for (const m of shapers) { const dying = m.params.sustain < 0.02 && ratio; setP(m, 'decay', dying ? m.params.decay * clamp(ratio, 0.2, 5) : g.ringT / 1.15); setP(m, 'sustain', 0); }
    if (ratio) for (const m of bodies) setP(m, 'decay', m.params.decay * clamp(ratio, 0.2, 5));
    return `Dies away ${ratio > 1 ? 'more slowly' : 'sooner'}, as the recording does (${sec(g.ringT)}).`;
  }],
  ['tail', 'loudness', (q, { g, of }) => {
    const fx = [...of('reverb'), ...of('shimmer'), ...of('delay')].filter(m => has(m, 'mix') && m.params.mix > 0.02);
    if (!fx.length || !(g.ringC > g.ringT * 1.2)) return null;
    for (const m of fx) setP(m, 'mix', m.params.mix * 0.4);
    return 'Less reverb and echo.';
  }],
  ['tone', 'bands', (q, { g, of }) => {
    const m0 = (g.low + g.mid + g.high) / 3, d = [g.low, g.mid, g.high].map(v => -(v - m0 * 0.5) * 0.7);
    if (Math.max(...d.map(Math.abs)) < 2) return null;
    const eq = of('eq')[0] || (room(q) ? addLast(q, 'eq', {}) : null);
    if (!eq) return null;
    ['low', 'mid', 'high'].forEach((k, i) => setP(eq, k, eq.params[k] + d[i]));
    return `EQ: ${['low', 'mid', 'high'].map((k, i) => `${k} ${d[i] >= 0 ? '+' : '−'}${Math.abs(d[i]).toFixed(0)}`).join(', ')} dB.`;
  }],
  ['vibrato', 'movement', (q, { T, C, pitched, byId }) => {
    const t = T.vibrato, c = C.vibrato;
    if (Math.abs(t.depth - c.depth) < 6 && Math.abs(t.rate - c.rate) < 0.75) return null;
    const cables = q.mod.filter(x => /\.(pitch|master)$/.test(x.to) && ['lfo', 'glfo'].includes(byId(x.from)?.type) && byId(x.from).params.depth > 0.05);
    if (!t.depth) { if (!cables.length) return null; for (const x of cables) x.amount = +(x.amount * 0.2).toFixed(2); return 'Vibrato almost gone.'; }
    if (cables.length) {
      for (const x of cables) { const l = byId(x.from); l.params.sync = 'off'; setP(l, 'rate', t.rate); x.amount = +(Math.sign(x.amount || 1) * t.depth / 2 / l.params.depth).toFixed(2); }
    } else {
      if (!pitched.length || !room(q)) return null;
      const l = add(q, 'lfo', { wave: 'sine', sync: 'off', rate: t.rate, depth: 1 });
      for (const m of pitched) q.mod.push({ from: l.id, to: `${m.id}.pitch`, amount: +(t.depth / 2).toFixed(2) });
    }
    return `Vibrato at the recording's ${t.rate} Hz.`;
  }],
  ['tremolo', 'movement', (q, { T, C, shapers, byId }) => {
    const t = T.tremolo, c = C.tremolo;
    if (Math.abs(t.depth - c.depth) < 1) return null;
    const cables = q.mod.filter(x => /\.level$/.test(x.to) && ['lfo', 'glfo'].includes(byId(x.from)?.type)), fx = q.modules.filter(m => m.type === 'tremolo' && !m.off);
    if (t.depth < c.depth) {
      if (!cables.length && !fx.length) return null;
      for (const x of cables) x.amount = +(x.amount * 0.3).toFixed(3);
      for (const m of fx) if (has(m, 'depth')) setP(m, 'depth', m.params.depth * 0.3);
      return 'Less tremolo.';
    }
    if (!shapers.length || !room(q) || cables.length) return null;
    const l = add(q, 'lfo', { wave: 'sine', sync: 'off', rate: t.rate, depth: 1 });
    for (const m of shapers) q.mod.push({ from: l.id, to: `${m.id}.level`, amount: +clamp((db(t.depth / 2) - 1) * m.params.level, 0.01, 0.4).toFixed(3) });
    return `Tremolo at the recording's ${t.rate} Hz.`;
  }],
  ['noise', 'noise', (q, { g, of, shapers, makers }) => {
    const d = g.noiseBody;
    if (Math.abs(d) < 0.25) return null;
    const have = of('noise');
    if (d > 0) {
      const dirt = of('drive').filter(m => m.params.amount > 0.02);
      if (!have.length && !dirt.length) return null;
      for (const m of have) setP(m, 'level', m.params.level * 0.4);
      for (const m of dirt) setP(m, 'amount', m.params.amount * 0.6);
      return 'Less noise and grit.';
    }
    if (have.length) { for (const m of have) setP(m, 'level', Math.max(0.01, m.params.level * 2)); return 'More noise.'; }
    // Into whatever the first sound source feeds, so it's shaped with the rest.
    const into = shapers[0]?.type === 'amp' && q.audio.find(c => c.from === makers[0]?.id)?.to;
    if (!into || into === 'out' || !room(q)) return null;
    q.audio.push({ from: add(q, 'noise', { color: 'pink', level: 0.04 }).id, to: into });
    return 'A little noise mixed in.';
  }],
  ['breath', 'noise', (q, { g, shapers }) => {
    if (g.noiseStart > -0.35) return null;
    const to = q.audio.find(c => c.from === shapers[0]?.id)?.to;
    if (!to || !room(q, 2) || q.modules.some(m => m.id === 'tick')) return null;
    const n = add(q, 'noise', { color: 'white', level: 0.15 }), a = add(q, 'amp', { attack: 0.001, decay: 0.06, sustain: 0, release: 0.05 }, 'tick');
    q.audio.push({ from: n.id, to: a.id }, { from: a.id, to });
    return 'A short burst of noise at the start.';
  }],
  ['width', 'width', (q, { T, C, on }) => {
    const d = C.width - T.width, fx = on.filter(m => ['chorus', 'reverb', 'phaser', 'flanger'].includes(m.type) && has(m, 'mix'));
    if (Math.abs(d) < 5) return null;
    if (d > 0) { const wide = fx.filter(m => m.params.mix > 0.02); if (!wide.length) return null; for (const m of wide) setP(m, 'mix', m.params.mix * 0.4); return 'Narrower: less chorus and reverb.'; }
    const ch = fx.find(m => m.type === 'chorus');
    if (ch) setP(ch, 'mix', ch.params.mix + 0.2); else if (room(q)) addLast(q, 'chorus', { mix: 0.3 }); else return null;
    return 'Wider: more chorus.';
  }],
  ['wave-saw', 'harmonics', wave('saw')], ['wave-square', 'harmonics', wave('square')], ['wave-triangle', 'harmonics', wave('triangle')], ['wave-sine', 'harmonics', wave('sine')],
];
export const NUDGES = TABLE.map(([key, part]) => ({ key, part }));

function run(p, T, C, keys) {
  const q = copyPatch(p), g = gaps(T, C), said = [];
  for (const key of keys) { const n = TABLE.find(t => t[0] === key)[2](q, { T, C, g, ...partsOf(q) }); if (n) said.push(n); else if (keys.length === 1) return null; }
  if (!said.length) return null;
  const n = normalizePatch(q);
  if (n.notes.length || !soundMakers(n.patch).length || JSON.stringify(n.patch) === JSON.stringify(p)) return null;
  return { patch: n.patch, note: said.join(' '), count: said.length };
}

// One change of each kind that applies, and first of all the main ones together.
export function nudgesFor(raw, T, C) {
  const p = normalizePatch(raw).patch, out = [];
  const all = run(p, T, C, ['octave', 'attack', 'hold', 'ring', 'bright', 'vibrato']);
  if (all && all.count > 1) out.push({ key: 'together', part: 'loudness', patch: all.patch, note: all.note });
  for (const { key, part } of NUDGES) { const r = run(p, T, C, [key]); if (r) out.push({ key, part, patch: r.patch, note: r.note }); }
  return out;
}
