// Builds the 1978 Prophet-5 factory programs as Ostinato Synth sounds, from the same patch sheets
// as the XL bank (tools/prophet/factory-1978.json):
//   node tools/prophet/tolab.mjs   -> js/lab/prophet5.js (generated; don't hand-edit)
//
// The Prophet side's ranges are the ones convert.mjs uses (envelope times, cutoff, LFO rate, the
// dial's pitches), several of them ASSUMED there. Here the voice is built the way the Prophet
// wires it: Osc A and Osc B into a mixer, a 4-pole filter with its envelope, an amp envelope,
// one LFO for all voices (a free-running LFO) whose depth the mod wheel sets, and Poly-Mod (the
// filter envelope and Osc B, at audio rate or slow, moving Osc A's pitch or width, or the cutoff).
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r = (v, d = 3) => +v.toFixed(d);

// ---- Prophet-5 units (see convert.mjs) ----
const P5_ATTACK = k => clamp(0.001 * 25000 ** (k / 10), 0.001, 10);
const P5_FADE = k => clamp(Math.max(0.02, 0.003 * 15000 ** (k / 10)), 0.001, 10);
const P5_CUTOFF = k => 10 * 850 ** (k / 10); // at the lowest key (C2)
const P5_KEY_AT_C4 = 4; // keyboard tracking on: two octaves higher at middle C
const P5_ENV_CENTS = k => 960 * k; // 0.8 octave a step: 8 octaves at 10
const DIAL = [[0, 0], [2.5, 12], [4.5, 24], [6, 36], [8, 48], [10, 60]];
const P5_SEMIS = k => {
  for (let i = 1; i < DIAL.length; i++) {
    const [k0, s0] = DIAL[i - 1], [k1, s1] = DIAL[i];
    if (k <= k1) return Math.round(s0 + (s1 - s0) * (k - k0) / (k1 - k0));
  }
  return 60;
};
const P5_LFO_HZ = k => 5 * (27 / 5) ** ((k - 6.5) / 3.5);
const P5_GLIDE = k => clamp(0.005 * 2 ** (k * 0.9), 0.005, 2);
// Wheel at full: vibrato +/-100 cents, full pulse-width sweep, 2 octaves of filter.
const WHEEL_CENTS = 100, WHEEL_PW = 0.4, WHEEL_FILTER = 2400;
// Poly-Mod at 10: filter env -> Osc A pitch 30 semitones; Osc B (audio) -> Osc A an FM index of
// 3.5, -> the cutoff 2.5 octaves; Osc B slow -> Osc A pitch 12 semitones, -> the cutoff 6 octaves.
const PM_ENV_CENTS = k => 300 * k, PM_PW = k => Math.min(0.45, 0.09 * k);
const PM_FM = k => 0.35 * k, PM_B_FILTER = k => 300 * k;
const PM_LFO_CENTS = k => 120 * k, PM_LFO_FILTER = k => 720 * k, PM_LFO_PW = k => 0.045 * k;
const on = k => k > 0.3; // the sheets draw "off" knobs at 0.25

// Names (the sheets' own, after "P5"), types, and where the notes say the wheel must be up for
// the sound to work (that much of the LFO is built in; the wheel adds the rest).
const INFO = {
  '1-1': ['Brass', 'Brass'], '1-2': ['Low Strings', 'Strings', 0.3], '1-3': ['Muted Clav', 'Keys'],
  '1-4': ['Percussive E-Piano', 'Keys'], '1-5': ['Flutes', 'Lead'], '1-6': ['Harpsichord', 'Keys'],
  '1-7': ['Sync I', 'Lead'], '1-8': ['Percussive Organ', 'Organ'], '2-1': ['Unison Glide Lead', 'Lead'],
  '2-2': ['Harmonium', 'Organ'], '2-3': ['Organ With Resonance', 'Organ'], '2-4': ['Toy Piano', 'Keys'],
  '2-5': ['Trumpet Flute', 'Brass'], '2-6': ['Filter Mod', 'Other'], '2-7': ['Reed Organ', 'Organ'],
  '2-8': ['Brass In Fifths', 'Brass'], '3-1': ['Pipe Organ Flutes', 'Organ'], '3-2': ['Sync II', 'Lead'],
  '3-3': ['Electric Piano', 'Keys'], '3-4': ['High Strings', 'Strings', 0.4], '3-5': ['Octave Sawteeth', 'Organ'],
  '3-6': ['Release-Repeat', 'FX'], '3-7': ['Delayed Harmonic', 'Pad'], '3-8': ['Echo-Repeat', 'FX'],
  '4-1': ['Pulse-Width Mod', 'Pad'], '4-2': ['Slow Sync Sweep', 'Pad'], '4-3': ['Fourths With Resonance', 'Pad'],
  '4-4': ['Sweeping Harmonics', 'Pad'], '4-5': ['Slow Sync', 'Pad'], '4-6': ['Random Arpeggiator', 'FX'],
  '4-7': ['Sawtooth Arpeggiator', 'FX'], '4-8': ['Clangorous Bells', 'Bell'], '5-1': ['Alien', 'FX', 1],
  '5-2': ['Noise Sweep', 'FX'], '5-3': ['Descending Bells', 'Bell'], '5-4': ['Descending Pulse Wave Mod', 'FX'],
  '5-5': ['Helicopter', 'FX', 0.6], '5-6': ['Resonance Bells', 'Bell'],
};
// Level in dB from volume 0.7, set by rendering each on a chord and a melody against the other
// factory sounds of its type (about -16 dB, peaky ones held to a peak of 1.4), and slow-starting
// ones (Alien, Helicopter) also on a held chord.
const GAIN = {"Brass":6.8,"Low Strings":-1.8,"Muted Clav":-0.9,"Percussive E-Piano":-1.9,"Flutes":5.9,"Harpsichord":3,"Sync I":7.7,"Percussive Organ":2.5,"Unison Glide Lead":9.4,"Harmonium":4.6,"Organ With Resonance":0,"Toy Piano":5.2,"Trumpet Flute":-4.1,"Filter Mod":1.8,"Reed Organ":5.5,"Brass In Fifths":1.8,"Pipe Organ Flutes":4.8,"Sync II":3.4,"Electric Piano":0.7,"High Strings":-2.5,"Octave Sawteeth":6,"Release-Repeat":-4.2,"Delayed Harmonic":-1.5,"Echo-Repeat":8,"Pulse-Width Mod":-3.5,"Slow Sync Sweep":1.4,"Fourths With Resonance":-0.3,"Sweeping Harmonics":1.6,"Slow Sync":-1.9,"Random Arpeggiator":3.9,"Sawtooth Arpeggiator":-3.2,"Clangorous Bells":-1.5,"Alien":6,"Noise Sweep":12.6,"Descending Bells":-7.7,"Descending Pulse Wave Mod":-1.3,"Helicopter":-5,"Resonance Bells":-0.5};

const split = sem => { const o = clamp(Math.trunc(sem / 12), -3, 3); return { octave: o, semi: clamp(sem - 12 * o, -12, 12) }; };

export function toLab(s) {
  const [title, type, rest = 0] = INFO[s.program];
  const { polyMod: pm, oscA: A, oscB: B, wheelMod: wm, mixer: mx, filter: F } = s;
  const pmOn = pm.freqA || pm.pwA || pm.filter;
  const envPM = pmOn && on(pm.filtEnv) ? pm.filtEnv : 0, bPM = pmOn && on(pm.oscB) ? pm.oscB : 0;
  const semA = (s.xl?.aSemi ?? P5_SEMIS(A.freq)) - 24;
  const semB = B.loFreq ? 0 : (s.xl?.bSemi ?? P5_SEMIS(B.freq)) - 24;
  const fineB = B.loFreq ? 0 : Math.round(9.5 * B.fine);
  const unison = s.unison, notes = [];
  const modules = [], audio = [], mods = [];
  const add = (type, id, params) => { modules.push({ id, type, params }); return id; };
  const pwOf = k => r(clamp(k / 10, 0.05, 0.95), 2);
  const uni = unison ? { unison: 5, spread: 7 } : {};

  // Osc A: saw and/or pulse.
  const aIds = [];
  for (const w of ['saw', 'pulse']) if (A[w] && on(mx.oscA)) {
    aIds.push(add('osc', aIds.length ? 'a2' : 'a', { wave: w, ...split(semA), ...(w === 'pulse' ? { pw: pwOf(A.pw) } : {}),
      ...(A.sync ? { sync: 'on', master: semB } : {}), level: r(0.5 * mx.oscA / 10), ...uni }));
  }
  const aPulse = aIds.filter(id => modules.find(m => m.id === id).params.wave === 'pulse');
  // Osc B heard: saw, triangle and/or pulse.
  const bIds = [], bWaves = ['saw', 'tri', 'pulse'].filter(w => B[w]).map(w => (w === 'tri' ? 'triangle' : w));
  if (!B.loFreq && on(mx.oscB)) for (const w of bWaves)
    bIds.push(add('osc', `b${bIds.length || ''}`, { wave: w, ...split(semB), fine: fineB, ...(w === 'pulse' ? { pw: pwOf(B.pw) } : {}), level: r(0.5 * mx.oscB / 10), ...uni }));
  const bPulse = bIds.filter(id => modules.find(m => m.id === id).params.wave === 'pulse');
  // Osc B as a Poly-Mod source at audio rate: a copy at full level, not heard.
  let bm = null;
  if (!B.loFreq && bPM && bWaves.length) {
    bm = add('osc', 'bmod', { wave: bWaves.includes('triangle') ? 'triangle' : bWaves[0], ...split(semB), fine: fineB, pw: pwOf(B.pw), level: 1 });
  }
  // Osc B slow (LO FREQ): a per-voice LFO.
  let bl = null;
  if (B.loFreq && bPM) {
    bl = add('lfo', 'blfo', { wave: B.saw ? 'saw' : B.tri ? 'triangle' : 'square', rate: r(P5_LFO_HZ(B.freq), 2) });
    if (B.keyboard) notes.push('Osc B\'s slow speed doesn\'t follow the keys here');
  }
  let ring = mx.oscA + mx.oscB + mx.noise < 0.5;

  // The filter. A self-oscillating one (nothing in the mixer) is tuned to the nearest note, since
  // it is the sound; the ladder sings about 40 cents sharp of its cutoff.
  let cutoff = P5_CUTOFF(F.cutoff) * (F.keyboard ? P5_KEY_AT_C4 : 1), res = F.resonance;
  if (ring) { const n = Math.round(12 * Math.log2(cutoff / 440)); cutoff = 440 * 2 ** (n / 12) / 2 ** (40 / 1200); }
  // A ringing filter that Osc B shakes at audio rate near its own pitch (Resonance Bells): the
  // ladder loses its note when its cutoff moves that fast, so the ring is a sine at its pitch, bent
  // by Osc B: the same FM bell, the filter left open.
  let sine = null;
  if (ring && F.keyboard && bm && pm.filter) {
    const sem = Math.round(12 * Math.log2(cutoff * 2 ** (40 / 1200) / 261.63));
    sine = add('osc', 'ring', { wave: 'sine', ...split(sem), fm: r(0.5 * PM_FM(bPM), 2), level: 0.5 });
    audio.push({ from: bm, to: sine });
    cutoff = 12000; res = 0; ring = false;
    notes.push('the ringing filter is a sine at its pitch, bent by Osc B');
  }
  if (on(mx.noise) || ring) add('noise', 'noise', { color: 'white', level: ring ? 0.004 : r(0.5 * mx.noise / 10) });
  const level = (aIds.length ? mx.oscA : 0) + (bIds.length ? mx.oscB : 0) + mx.noise;
  add('filter', 'vcf', { type: 'lowpass', slope: '24', character: 'analog', cutoff: r(clamp(cutoff, 20, 20000), 1),
    resonance: r(clamp(res * 1.9, 0, 19.5), 2), drive: r(clamp((level - 8) * 0.04, 0, 0.5), 2), keytrack: F.keyboard ? 1 : 0 });
  for (const id of [...aIds, ...bIds, ...(sine ? [sine] : []), ...(on(mx.noise) || ring ? ['noise'] : [])]) audio.push({ from: id, to: 'vcf' });

  // Envelopes. The release switch off = both release at once (20 ms).
  const env = (e, extra) => ({ attack: r(P5_ATTACK(e.attack), 4), decay: r(P5_FADE(e.decay), 3), sustain: r(e.sustain / 10),
    release: r(s.releaseSwitch ? P5_FADE(e.release) : 0.02, 3), shape: 'analog', ...extra });
  const envCents = P5_ENV_CENTS(F.envAmount) + (pm.filter ? P5_ENV_CENTS(envPM) : 0);
  // Always there, even at 0, so the panel's Env amount knob has something to turn up.
  add('env', 'fenv', env(s.filterEnv));
  mods.push({ from: 'fenv', to: 'vcf.cutoff', amount: Math.min(9600, envCents) });
  // The amp's shortest decay is 150 ms here (20 ms on the filter): at the Prophet's few ms, 1-3
  // Muted Clav (the one sheet it changes) was a tick with its tone 22 dB under it.
  const ampEnv = env(s.ampEnv, { velocity: 0.2 });
  ampEnv.decay = Math.max(0.15, ampEnv.decay);
  add('amp', 'vca', { ...ampEnv, level: 0.8 });
  audio.push({ from: 'vcf', to: 'vca' });

  // Poly-Mod.
  if (pm.freqA && envPM) for (const id of aIds) mods.push({ from: 'fenv', to: `${id}.pitch`, amount: PM_ENV_CENTS(envPM) });
  if (pm.pwA && envPM) for (const id of aPulse) {
    const pw = modules.find(m => m.id === id).params.pw, amt = PM_PW(envPM);
    mods.push({ from: 'fenv', to: `${id}.pw`, amount: r(amt) });
    // Pushed past the end, the Prophet's pulse goes silent; ours stops at 95%, so it also fades
    // (silent where the envelope takes it from 75% to the end: 3-6 and 3-7 depend on it).
    const past = clamp((pw + amt - 0.75) / 0.2, 0, 1);
    if (past > 0) mods.push({ from: 'fenv', to: `${id}.level`, amount: r(-modules.find(m => m.id === id).params.level * past) });
  }
  if (bm) {
    if (pm.freqA) for (const id of aIds) { audio.push({ from: bm, to: id }); modules.find(m => m.id === id).params.fm = r(PM_FM(bPM), 2); }
    if (pm.pwA) for (const id of aPulse) mods.push({ from: bm, to: `${id}.pw`, amount: r(PM_LFO_PW(bPM)) });
    if (pm.filter && !sine) mods.push({ from: bm, to: 'vcf.cutoff', amount: PM_B_FILTER(bPM) });
  }
  if (bl) {
    if (pm.freqA) for (const id of aIds) mods.push({ from: bl, to: `${id}.pitch`, amount: PM_LFO_CENTS(bPM) });
    if (pm.pwA) for (const id of aPulse) mods.push({ from: bl, to: `${id}.pw`, amount: r(PM_LFO_PW(bPM)) });
    if (pm.filter) mods.push({ from: bl, to: 'vcf.cutoff', amount: PM_LFO_FILTER(bPM) });
  }
  // Osc B with its keyboard switch off stays on one pitch (the one it has at middle C).
  if (!B.loFreq && B.keyboard === false && !A.sync) for (const id of [...bIds, ...(bm ? [bm] : [])]) mods.push({ from: 'key', to: `${id}.pitch`, amount: -4800 });
  if (!B.loFreq && B.keyboard === false && A.sync) notes.push('Osc B follows the keys here (on the Prophet it stays on one pitch)');

  // The LFO: one for the whole synth (free-running), its depth from the mod wheel.
  const wheelUse = wm.freqA || wm.freqB || wm.pwA || wm.pwB || wm.filter;
  if (wheelUse) {
    const noise = wm.sourceMix >= 7, sh = s.lfo.square ? 'square' : s.lfo.saw ? 'saw' : 'triangle';
    add('lfo', 'lfo', { wave: noise ? 'random' : sh, rate: r(noise ? 30 : P5_LFO_HZ(s.lfo.freq), 2), depth: rest, restart: 'free' });
    mods.push({ from: 'wheel', to: 'lfo.depth', amount: 1 });
    const pitch = (ids, master) => ids.forEach(id => mods.push({ from: 'lfo', to: `${id}.${master ? 'master' : 'pitch'}`, amount: WHEEL_CENTS }));
    if (wm.freqA) pitch(aIds);
    if (wm.freqB) {
      pitch([...bIds, ...(bm ? [bm] : [])]);
      if (A.sync) pitch(aIds, true); // Osc B is what restarts A: moving it moves the note
      if (bl) mods.push({ from: 'lfo', to: 'blfo.rate', amount: r(0.8 * P5_LFO_HZ(B.freq), 2) });
    }
    if (wm.pwA) aPulse.forEach(id => mods.push({ from: 'lfo', to: `${id}.pw`, amount: WHEEL_PW }));
    if (wm.pwB) bPulse.forEach(id => mods.push({ from: 'lfo', to: `${id}.pw`, amount: WHEEL_PW }));
    if (wm.filter) mods.push({ from: 'lfo', to: 'vcf.cutoff', amount: WHEEL_FILTER });
  }

  // Level: the volume, and past full volume a compressor at ratio 1 as plain gain.
  const v = 0.7 * 10 ** ((GAIN[title] ?? 0) / 20), lift = v > 1 ? r(20 * Math.log10(v), 1) : 0;
  let last = 'vca';
  if (lift) { add('compressor', 'lift', { threshold: 0, ratio: 1, gain: lift }); audio.push({ from: 'vca', to: 'lift' }); last = 'lift'; }
  // A little room, which the Prophet didn't have.
  add('reverb', 'room', { type: 'plate', size: 1.6, mix: type === 'Pad' || type === 'Strings' || type === 'Bell' ? 0.2 : 0.12 });
  audio.push({ from: last, to: 'room' }, { from: 'room', to: 'out' });

  // The panel: the Prophet's most-played knobs on the eight panel knobs (core/knobs.js), in its
  // own ranges, so a knob turned all the way is the Prophet's knob at 10.
  const has = id => modules.some(m => m.id === id);
  const knob = (label, ...targets) => ({ label, targets: targets.filter(t => t && (t.to.includes('>') ? mods.some(c => `${c.from}>${c.to}` === t.to) : has(t.to.split('.')[0]))) });
  const pmTargets = [];
  const pmK = envPM || bPM;
  if (pmOn && envPM) {
    if (pm.freqA) aIds.forEach(id => pmTargets.push({ to: `fenv>${id}.pitch`, lo: 0, hi: PM_ENV_CENTS(10) }));
    if (pm.pwA) aPulse.forEach(id => pmTargets.push({ to: `fenv>${id}.pw`, lo: 0, hi: 0.9 }));
  }
  if (bm) {
    if (pm.freqA) aIds.forEach(id => pmTargets.push({ to: `${id}.fm`, lo: 0, hi: PM_FM(10) }));
    if (pm.pwA) aPulse.forEach(id => pmTargets.push({ to: `${bm}>${id}.pw`, lo: 0, hi: PM_LFO_PW(10) }));
    if (pm.filter && !sine) pmTargets.push({ to: `${bm}>vcf.cutoff`, lo: 0, hi: PM_B_FILTER(10) });
    if (sine) pmTargets.push({ to: `${sine}.fm`, lo: 0, hi: 0.5 * PM_FM(10) });
  }
  if (bl) {
    if (pm.freqA) aIds.forEach(id => pmTargets.push({ to: `${bl}>${id}.pitch`, lo: 0, hi: PM_LFO_CENTS(10) }));
    if (pm.pwA) aPulse.forEach(id => pmTargets.push({ to: `${bl}>${id}.pw`, lo: 0, hi: PM_LFO_PW(10) }));
    if (pm.filter) pmTargets.push({ to: `${bl}>vcf.cutoff`, lo: 0, hi: PM_LFO_FILTER(10) });
  }
  // The knob's position comes from its first target: put first one driven by the source whose
  // amount the sheet sets (the filter envelope's or Osc B's).
  if (!envPM) pmTargets.sort((x, y) => (x.to.startsWith('fenv>') ? 1 : 0) - (y.to.startsWith('fenv>') ? 1 : 0));
  const bFine = [...bIds, ...(bm ? [bm] : [])].map(id => ({ to: `${id}.fine`, lo: -50, hi: 50 }));
  const lfoRate = has('lfo') ? { to: 'lfo.rate', lo: r(P5_LFO_HZ(0), 2), hi: r(P5_LFO_HZ(10), 1) } : null;
  const k7 = bFine.length ? knob('Osc B fine', ...bFine) : lfoRate ? knob('LFO rate', lfoRate) : null;
  const k8 = pmK && pmTargets.length ? knob('Poly-Mod', ...pmTargets.slice(0, 6)) : lfoRate && k7?.label !== 'LFO rate' ? knob('LFO rate', lfoRate) : null;
  const panel = [
    knob('Cutoff', { to: 'vcf.cutoff', lo: 30, hi: 16000 }),
    knob('Resonance', { to: 'vcf.resonance', lo: 0, hi: 19 }),
    knob('Env amount', { to: 'fenv>vcf.cutoff', lo: 0, hi: P5_ENV_CENTS(10) }),
    knob('Env decay', { to: 'fenv.decay', lo: 0.02, hi: 10 }),
    knob('Attack', { to: 'vca.attack', lo: 0.001, hi: 10 }),
    knob('Release', { to: 'vca.release', lo: 0.02, hi: 10 }),
    k7, k8,
  ].map(k => (k?.targets.length ? k : null));

  const wheelSays = [wm.freqA || wm.freqB ? 'vibrato' : '', wm.pwA || wm.pwB ? 'moving pulse width' : '', wm.filter ? 'a wobbling filter' : '']
    .filter(Boolean).join(' and ');
  const first = s.notes.summary.split(/(?<=\.)\s/)[0].replace(/ \([^)]*\)/g, '');
  const about = `${first} From the 1978 Prophet-5 factory patch sheet (${s.program}).`
    + (wheelSays ? ` The mod wheel adds ${wheelSays}${rest ? `; some is built in, as the sheet says to push it ${rest === 1 ? 'all the way' : 'up'}` : ''}.` : '')
    + (notes.length ? ` ${notes.join('; ')}.` : '');
  return {
    name: `P5 ${title}`, type, voices: unison ? 1 : 8, ...(unison ? { play: 'mono', glide: r(P5_GLIDE(s.glide)) } : {}),
    volume: r(Math.min(1, v), 2), drift: 0.3, about, modules, audio, mod: mods, panel,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sheets = JSON.parse(readFileSync(new URL('tools/prophet/factory-1978.json', root), 'utf8'));
  const out = sheets.map(toLab);
  writeFileSync(new URL('js/lab/prophet5.js', root), '// Generated by tools/prophet/tolab.mjs from tools/prophet/factory-1978.json. Don\'t edit by hand.\n'
    + '// The 1978 Prophet-5 factory programs as Ostinato Synth sounds (module settings beyond the defaults).\n'
    + `export const PROPHET5 = ${JSON.stringify(out, null, 0).replace(/\},\{"name"/g, '},\n{"name"')};\n`);
  console.log(`${out.length} sounds -> js/lab/prophet5.js`);
}
