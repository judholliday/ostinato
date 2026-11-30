// Builds the Roland Juno-60 and Juno-106 factory patches as Ostinato Synth sounds, from the same
// data as the XL banks (tools/juno/juno60-factory.json, juno106-factory.json):
//   node tools/juno/tolab.mjs   -> js/lab/juno60.js (JUNO60), js/lab/juno106.js (JUNO106)
// (generated; don't hand-edit). The Juno-106 file comes from a GPL project's data, so it stays out
// of the public repo, like the XL bank.
//
// The voice is built the way the Juno wires one: a DCO (saw and pulse at once, pulse width moved
// by hand, the LFO or the envelope, a square sub-oscillator an octave down, noise) -> a gentle
// high-pass -> the 4-pole resonant filter (analog ladder) -> the amp, one ADSR shared by filter
// and amp (or the amp as a gate), one LFO for all voices with a fade-in, and the stereo BBD chorus
// (the Chorus module's bbd mode). The Juno side's ranges are convert.mjs's (several ASSUMED there).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { decode106 } from './convert.mjs';

const root = new URL('../../', import.meta.url);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r = (v, d = 3) => +v.toFixed(d);

// ---- Juno units (see convert.mjs) ----
const J_ATTACK = k => clamp(0.0015 * 2000 ** (k / 10), 0.001, 10);
// Decay and release: Roland gives 1.5 ms-12 s; the firmware's slider curve wasn't found. A
// Juno-106 clone project calls those figures time constants, and our envelopes' decay is 4 time
// constants, so the short end is 6 ms here; the long end stays 12 s to silence (as time constants
// the longest releases rang for half a minute). ASSUMED exponential between, as in convert.mjs.
// (Read as plain times, the XL bank's mapping made A48 Synth Bass I a 17 ms click.)
const J_FADE = k => clamp(0.006 * 2000 ** (k / 10), 0.02, 10);
const J_CUTOFF = k => 20 * 1000 ** (k / 10); // at C4 with full key follow
const J_ENV_CENTS = k => 960 * k; // 8 octaves at 10
const J_LFO_VCF_CENTS = k => 360 * k; // 3 octaves at 10
const J_LFO_HZ = k => 0.3 * (20 / 0.3) ** (k / 10);
const J_LFO_DELAY = k => 0.3 * k;
const J_DCO_LFO_CENTS = k => 12 * k * k; // quadratic: 1.5 = 27 c, 3 = a semitone, 10 = an octave
const J_HPF_HZ = [0, 0, 225, 700];
const J_PWM = k => 0.045 * k; // width taken off 50% at 10: down to 5%
// Chorus I and II: a triangle at 0.513 and 0.863 Hz sweeping the BBD between about 1.7 and 5.3 ms.
const CHORUS_HZ = { 1: 0.513, 2: 0.863 };
const CHORUS_DEPTH = 0.46; // ±1.85 ms
const WHEEL_CENTS = 60; // the bender lever's LFO, as vibrato on the mod wheel

// Types: the XL banks' (js/xl/sound-types.js, typed by the Roland names), by program.
function typesOf(bank) {
  const txt = readFileSync(new URL('js/xl/sound-types.js', root), 'utf8'), out = {};
  const lab = { 'Bells & Mallets': 'Bell', 'Pluck & Stab': 'Pluck', 'Drums & Hits': 'Drums', 'FX & Noise': 'FX', 'Arp & Sequence': 'Other' };
  for (const m of txt.matchAll(new RegExp(`'${bank}/[^']*': '([^']+)', // (\\S+) `, 'g'))) out[m[2]] = lab[m[1]] || m[1];
  return out;
}

// Level in dB from volume 0.7, set by rendering each on a chord and a melody against the other
// factory sounds of its type (about -16 dB; basses -10 to -13; peaky ones held to a peak of 1.4).
// Keys are "60:<program>" and "106:<program>".
let GAIN = {};
try { GAIN = JSON.parse(readFileSync(new URL('tools/juno/gain.json', root), 'utf8')); } catch { /* not measured yet */ }

export function toLab(p, { model, type, name, title }) {
  const modules = [], audio = [], mods = [], notes = [];
  const add = (t, id, params) => { modules.push({ id, type: t, params }); return id; };
  const { dco, vcf, env, lfo } = p;
  const manual = lfo.trig === 'M';
  const oct = clamp(Math.round((p.transpose || 0) / 12), -3, 3);
  const ring = vcf.res >= 9.5 && !dco.pulse && !dco.saw && !(dco.sub > 0);

  // The LFO: one for all voices (free-running), faded in by its delay. Juno-60 manual trigger:
  // only while the bender's LFO button is held -> the mod wheel brings it in.
  add('lfo', 'lfo', { wave: 'triangle', rate: r(J_LFO_HZ(lfo.rate), 2), delay: r(J_LFO_DELAY(lfo.delay), 2), depth: manual ? 0 : 1, restart: 'free' });
  if (manual) mods.push({ from: 'wheel', to: 'lfo.depth', amount: 1 });

  // The DCO.
  const oscs = [];
  if (dco.pulse) {
    const k = dco.pwm, pw = dco.pwmMode === 'M' ? 0.5 - J_PWM(k) : dco.pwmMode === 'L' ? 0.5 - J_PWM(k) / 2 : 0.5;
    oscs.push(add('osc', 'pulse', { wave: 'pulse', octave: oct, pw: r(clamp(pw, 0.05, 0.95)), level: 0.4 }));
    if (dco.pwmMode === 'L' && k > 0) mods.push({ from: 'lfo', to: 'pulse.pw', amount: r(J_PWM(k) / 2) });
  }
  if (dco.saw) oscs.push(add('osc', 'saw', { wave: 'saw', octave: oct, level: 0.4 }));
  // The sub-oscillator is always there (at 0 where the patch has none) for the panel's Sub knob.
  add('osc', 'sub', { wave: 'square', octave: clamp(oct - 1, -3, 3), level: r(0.4 * (dco.sub || 0) / 10) });
  oscs.push('sub');
  if (dco.noise > 0) add('noise', 'noise', { color: 'white', level: r(0.4 * dco.noise / 10) });
  if (dco.lfo > 0) for (const id of oscs) mods.push({ from: 'lfo', to: `${id}.pitch`, amount: Math.round(J_DCO_LFO_CENTS(dco.lfo)) });
  // The bender lever's vibrato, on the mod wheel (a second LFO at the same rate).
  if (!manual) {
    add('lfo', 'bend', { wave: 'triangle', rate: r(J_LFO_HZ(lfo.rate), 2), depth: 0, restart: 'free' });
    mods.push({ from: 'wheel', to: 'bend.depth', amount: 1 });
    for (const id of oscs) mods.push({ from: 'bend', to: `${id}.pitch`, amount: WHEEL_CENTS });
  } else for (const id of oscs) if (!(dco.lfo > 0)) mods.push({ from: 'lfo', to: `${id}.pitch`, amount: WHEEL_CENTS });

  // HPF (positions 2 and 3), then the VCF.
  let into = 'vcf';
  if (p.hpf >= 2) { add('filter', 'hpf', { type: 'highpass', slope: '12', character: 'clean', cutoff: J_HPF_HZ[p.hpf], resonance: 0, keytrack: 0 }); into = 'hpf'; }
  for (const id of [...oscs, ...(modules.some(m => m.id === 'noise') ? ['noise'] : [])]) audio.push({ from: id, to: into });
  if (into === 'hpf') audio.push({ from: 'hpf', to: 'vcf' });
  // A ringing filter (nothing but noise in the mixer, resonance full) is the sound. On the Juno it
  // whistles all the time and the amp gates it; our ladder only starts from noise and builds up
  // too slowly for short hits, so (as on the XL) it is a sine at the pitch the filter rings at
  // (the nearest note), moved by the envelope, the LFO and the keys as the cutoff would be.
  const cutoff = J_CUTOFF(vcf.freq), sign = vcf.envPolarity === 'I' ? -1 : 1;
  if (ring) {
    const sem = clamp(Math.round(12 * Math.log2(cutoff / 261.63)), -48, 48), o = clamp(Math.trunc(sem / 12), -3, 3);
    add('osc', 'ring', { wave: 'sine', octave: o, semi: clamp(sem - 12 * o, -12, 12), level: 0.5 });
    audio.push({ from: 'ring', to: 'vca' });
    if (vcf.kybd < 9.95) mods.push({ from: 'key', to: 'ring.pitch', amount: Math.round((vcf.kybd / 10 - 1) * 4800) });
    notes.push('the ringing filter is a sine at the pitch it rings at');
  }
  add('filter', 'vcf', { type: 'lowpass', slope: '24', character: 'analog', cutoff: r(clamp(ring && !(dco.noise > 0) ? 20000 : cutoff, 20, 20000), 1),
    resonance: r(clamp(ring && !(dco.noise > 0) ? 0 : vcf.res * 1.9, 0, 19.5), 2), drive: 0, keytrack: r(vcf.kybd / 10, 2) });

  // One ADSR for filter and amp; the amp as a gate in G mode.
  const adsr = { attack: r(J_ATTACK(env.attack), 4), decay: r(J_FADE(env.decay), 3), sustain: r(env.sustain / 10), release: r(J_FADE(env.release), 3), shape: 'analog' };
  add('env', 'fenv', { ...adsr });
  mods.push({ from: 'fenv', to: 'vcf.cutoff', amount: sign * Math.min(9600, J_ENV_CENTS(vcf.env)) });
  if (vcf.lfo > 0) mods.push({ from: 'lfo', to: 'vcf.cutoff', amount: Math.round(J_LFO_VCF_CENTS(vcf.lfo)) });
  if (ring) {
    mods.push({ from: 'fenv', to: 'ring.pitch', amount: sign * Math.min(4800, J_ENV_CENTS(vcf.env)) });
    if (vcf.lfo > 0) mods.push({ from: 'lfo', to: 'ring.pitch', amount: Math.round(J_LFO_VCF_CENTS(vcf.lfo)) });
  }
  if (dco.pulse && dco.pwmMode === 'E' && dco.pwm > 0) mods.push({ from: 'fenv', to: 'pulse.pw', amount: r(-J_PWM(dco.pwm)) });
  const gate = p.vca.mode === 'G';
  add('amp', 'vca', gate ? { attack: 0.002, decay: 0.2, sustain: 1, release: 0.02, shape: 'analog', velocity: 0.2, level: 0.8 }
    : { ...adsr, velocity: 0.2, level: 0.8 });
  audio.push({ from: 'vcf', to: 'vca' });

  // Level, past full volume a compressor at ratio 1 as plain gain.
  const v = 0.7 * 10 ** ((GAIN[`${model}:${p.program}`] ?? 0) / 20), lift = v > 1 ? r(20 * Math.log10(v), 1) : 0;
  let last = 'vca';
  if (lift) { add('compressor', 'lift', { threshold: 0, ratio: 1, gain: lift }); audio.push({ from: last, to: 'lift' }); last = 'lift'; }
  // Position 0 of the HPF lifts the bass a little.
  if (p.hpf === 0) { add('eq', 'boost', { low: 4, mid: 0, high: 0 }); audio.push({ from: last, to: 'boost' }); last = 'boost'; }
  if (p.chorus) {
    add('chorus', 'chorus', { mode: 'bbd', rate: CHORUS_HZ[p.chorus], depth: CHORUS_DEPTH, mix: 0.6 });
    audio.push({ from: last, to: 'chorus' }); last = 'chorus';
  }
  // A little room, which the Juno didn't have.
  add('reverb', 'room', { type: 'plate', size: 1.6, mix: ['Pad', 'Strings', 'Bell'].includes(type) ? 0.18 : 0.1 });
  audio.push({ from: last, to: 'room' }, { from: 'room', to: 'out' });

  // The panel: the Juno's sliders in its own ranges (a knob at the top = the slider at 10).
  const timeTargets = key => (gate && key !== 'release' ? [`fenv.${key}`] : [`fenv.${key}`, `vca.${key}`]);
  const knob = (label, ...targets) => ({ label, targets });
  const k8 = dco.pulse && dco.pwmMode === 'L' ? knob('PWM', { to: 'pulse.pw', lo: 0.5, hi: 0.275 }, { to: 'lfo>pulse.pw', lo: 0, hi: 0.225 })
    : dco.pulse && dco.pwmMode === 'M' ? knob('Pulse width', { to: 'pulse.pw', lo: 0.5, hi: 0.05 })
    : dco.pulse && dco.pwmMode === 'E' ? knob('PWM', { to: 'fenv>pulse.pw', lo: 0, hi: -0.45 })
    : knob('Sub', { to: 'sub.level', lo: 0, hi: 0.4 });
  const panel = [
    knob('Cutoff', { to: 'vcf.cutoff', lo: 20, hi: 20000 }),
    knob('Resonance', { to: 'vcf.resonance', lo: 0, hi: 19 }),
    knob('Env amount', { to: 'fenv>vcf.cutoff', lo: 0, hi: sign * 9600 }),
    knob('Decay', ...timeTargets('decay').map(to => ({ to, lo: 0.02, hi: 10 }))),
    knob('Attack', ...timeTargets('attack').map(to => ({ to, lo: 0.0015, hi: 3 }))),
    knob('Release', ...timeTargets('release').map(to => ({ to, lo: 0.02, hi: 10 }))),
    knob('LFO rate', { to: 'lfo.rate', lo: 0.3, hi: 20 }, ...(manual ? [] : [{ to: 'bend.rate', lo: 0.3, hi: 20 }])),
    k8,
  ];

  // The LFO when nothing uses it: gone (the panel's LFO rate turns the wheel's vibrato then).
  if (!mods.some(c => c.from === 'lfo')) { modules.splice(modules.findIndex(m => m.id === 'lfo'), 1); panel[6].targets = panel[6].targets.filter(t => t.to !== 'lfo.rate'); }
  for (const k of panel) k.targets = k.targets.filter(t => !t.to.includes('>') || mods.some(c => `${c.from}>${c.to}` === t.to));
  const lfoSays = [dco.lfo > 0 ? 'vibrato' : '', dco.pulse && dco.pwmMode === 'L' && dco.pwm > 0 ? 'moving pulse width' : '', vcf.lfo > 0 ? 'a wobbling filter' : ''].filter(Boolean).join(' and ');
  const src = model === 60 ? `the Juno-60's factory table (${p.program})` : `the Juno-106's factory patches (${p.program})`;
  const about = `${title}, from ${src}.`
    + (manual ? ` The mod wheel brings in the LFO${lfoSays ? ` (${lfoSays})` : ' (vibrato)'}, as the Juno-60's LFO button did.`
      : `${lfoSays ? ` The LFO adds ${lfoSays}${lfo.delay > 0.25 ? ', fading in' : ''}.` : ''} The mod wheel adds vibrato.`)
    + (notes.length ? ` ${notes.join('; ')}.` : '');
  return { name, type, voices: 6, volume: r(Math.min(1, v), 2), drift: 0.25, about, modules, audio, mod: mods, panel };
}

function build(model, patches, file, exportName) {
  const types = typesOf(model === 60 ? 'Juno60_Factory' : 'Juno106_Factory'), seen = new Set();
  const out = patches.map(p => {
    let name = `J${model} ${p.name}`;
    if (seen.has(name)) name = `${name} ${p.program}`;
    seen.add(name);
    return toLab(p, { model, type: types[p.program] || 'Other', name, title: p.name });
  });
  writeFileSync(new URL(`js/lab/${file}`, root), `// Generated by tools/juno/tolab.mjs. Don't edit by hand.\n`
    + `// The Roland Juno-${model} factory patches as Ostinato Synth sounds (module settings beyond the defaults).\n`
    + `export const ${exportName} = ${JSON.stringify(out).replace(/\},\{"name"/g, '},\n{"name"')};\n`);
  console.log(`${out.length} sounds -> js/lab/${file}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const j60 = JSON.parse(readFileSync(new URL('tools/juno/juno60-factory.json', root), 'utf8'));
  build(60, j60.patches.map(p => ({ ...p, model: 60 })), 'juno60.js', 'JUNO60');
  const f106 = new URL('tools/juno/juno106-factory.json', root);
  if (!existsSync(f106)) { console.log('No tools/juno/juno106-factory.json: skipping the Juno-106.'); process.exit(0); }
  const j106 = JSON.parse(readFileSync(f106, 'utf8'));
  build(106, j106.patches.map(p => ({ ...decode106(p.bytes), program: p.program, name: p.name })), 'juno106.js', 'JUNO106');
}
