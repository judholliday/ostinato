// Builds Korg's Polysix setting charts (two series of 32) as Ostinato Synth sounds, from the same
// transcribed charts as the XL bank (tools/polysix/charts.json):
//   node tools/polysix/tolab.mjs   -> js/lab/polysix.js (generated; don't hand-edit)
//
// Built the way the Polysix wires a voice: one VCO (saw, a fixed pulse width, or pulse-width
// modulation with its own speed) and a square sub-oscillator 1 or 2 octaves down -> a 4-pole
// resonant low-pass (here the analog ladder) -> VCA, one ADSR for filter and VCA (or the VCA
// gated on and off), one MG (modulation generator) with delay sent to the VCO, VCF or VCA, and
// the chorus / phase / ensemble effect after it all. The Polysix's ranges are the ones
// convert.mjs uses, several ASSUMED there, with the changes marked CHANGED below.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r = (v, d = 3) => +v.toFixed(d);
const num = v => (typeof v === 'number' ? v : 0);

// ---- Polysix units (knobs 0..10; see convert.mjs) ----
const P_ATTACK = k => clamp(0.0015 * 2000 ** (k / 10), 0.001, 10); // ASSUMED 1.5 ms .. 3 s
const P_FADE = k => clamp(Math.max(0.02, 0.0015 * 8000 ** (k / 10)), 0.001, 10); // ASSUMED 20 ms .. 12 s (10 s here)
const P_CUTOFF = k => 50 * 400 ** (k / 10); // ASSUMED 50 Hz .. 20 kHz at C4
const P_EG_CENTS = k => 1200 * k; // ASSUMED an octave per step of EG INTENSITY (-10 .. +10)
// CHANGED from convert.mjs: the MG from 0.2 to 30 Hz (6, the charts' usual setting, is 4 Hz, a
// vibrato's speed; convert's 0.1-20 Hz put it at 2.4 Hz), and its depth on the VCO 3 cents x
// level squared (level 2 = 12 c, 4 = 48 c, 10 = 3 semitones; convert's 12 c x level squared gave
// the Saxophone's level 4 a vibrato of two semitones).
const P_MG_HZ = k => 0.2 * 150 ** (k / 10);
const P_MG_DELAY = k => clamp(0.3 * k, 0, 5);
const P_MG_CENTS = k => 3 * k * k;
const P_MG_FILTER = k => 480 * k; // 0.4 octave a step (convert.mjs)
const P_MG_AMP = k => Math.min(0.7, 0.07 * k); // tremolo depth on the VCA's level
const P_PWM_HZ = k => 0.1 * 100 ** (k / 10); // ASSUMED 0.1 .. 10 Hz
// The pulse width: 0 = square, up to 10, where the pulse is so narrow the VCO is silent (the
// charts with no octave set use that: the sound is the filter ringing by itself).
const PW_SPAN = 0.45;
const pwOf = k => r(0.5 - PW_SPAN * clamp(k, 0, 10) / 10);
const OCTAVE = { "16'": -1, "8'": 0, "4'": 1 };
const WHEEL_CENTS = 50; // the mod wheel's vibrato at full

// Types: the ones the XL bank's programs were given (js/xl/sound-types.js notes each chart).
const TYPES = {};
for (const m of readFileSync(new URL('js/xl/sound-types.js', root), 'utf8').matchAll(/'Polysix_Charts\/[^']*': '([^']+)', \/\/ series (\d) (\S+)/g)) TYPES[`${m[2]} ${m[3]}`] = m[1];

// Level in dB from volume 0.7, set by rendering each on a four-note chord and an eight-note melody
// (an octave lower for basses) and matching the median of the factory sounds of its type on the
// same phrase (Bass -11.1 dB, Lead -14.8, Organ -14.2, Strings -15.8, Bell -15.2, Brass -16.5,
// Keys -17.2, Pad -17.7, FX -18.3, Pluck -19.2), peaks held to 1.4.
const GAIN = {"Brass":1,"Strings":-6.9,"Electric Piano 1":-4.2,"Clavi I":-6.3,"Acoustic Piano":-1.4,"Organ 1":-0.4,"Moon Sound":-9.9,"Vibes":3.3,"Synthe Organ":-3.3,"High Strings":3.6,"Fat Solo Sound":1.2,"Saxophone":-9.1,"Flute I":2.9,"Trombone":3.2,"Guitar":-5.3,"Honky Tonk Piano":1.4,"Lead Sound":-6.9,"Fat Bass":2.4,"Reggae Sound":-7.3,"Banjo":1.5,"Electric Piano 2":-3.3,"Filtered Clavi":-7.3,"New Wave Organ":-4.1,"Jazz Guitar":-5.7,"Unison Solo Low":-0.5,"Unison Solo High":-6.1,"Organ 2":2.8,"Chime with Chord Memory":-9.9,"Sound Fall":-5.2,"Thin Sound":-2.1,"Touch Sound":3.2,"Phased Synth Lead":-4.3,"Brass Ensemble":5.9,"Mellow Brass":4.2,"Oboe":1.5,"Flute II":5.9,"Strings Orchestra":0.7,"Solo Violin":9.9,"Bowing Strings":5.1,"Koto":0,"Electric Piano":-4.8,"Organ (Slow)":-3.3,"Organ (Fast)":-2.8,"Harpsichord":-2,"Clavi II":-3.8,"Chorus (Female)":-0.6,"Chorus (Male)":1.5,"Steam Pipe Organ":2.8,"Synthe 1":-6.9,"Synthe 2":-5.9,"Synthe 3":-1.5,"Slow Attack Wah-Wah":0.9,"Synthe Bass":6.2,"Synthe 4":-7.8,"Oriental Sound":-4.3,"Synthe Harp":-5.3,"Whistle":2.4,"Sound Effect 1":-1.3,"Gambang":-3.8,"Sound Effect 2":-0.7,"Sound Effect 3":2,"Cave Echo":0.7,"Sound Effect 4":0.8,"Sound Effect 5":7.5};

// Names: the charts' own after "PS6"; both series have a Clavi, a Flute and an Electric Piano.
// Sound names never name a person or a record: D-8 is named after a singer on the chart.
const RENAME = { "Kim Carne's Sound": 'Phased Synth Lead' };
const nameOf = (s, all) => {
  const base = RENAME[s.name] || s.name.replace(/"/g, '');
  const twice = all.filter(x => x.name === s.name).length > 1;
  return `PS6 ${base}${twice ? ` ${s.series === 1 ? 'I' : 'II'}` : ''}`;
};

export function toLab(s, all) {
  const name = nameOf(s, all), title = name.slice(4);
  // The XL's types in the Sound Lab's words; its catch-all Synth by how the chart plays.
  const xlType = TYPES[`${s.series} ${s.code}`] || 'Other';
  const type = { 'Bells & Mallets': 'Bell', 'Pluck & Stab': 'Pluck', 'FX & Noise': 'FX' }[xlType]
    || (xlType === 'Synth' ? (num(s.attack) >= 3 ? 'Pad' : num(s.sustain) === 0 ? 'Pluck' : 'Lead') : xlType);
  const modules = [], audio = [], mods = [], notes = [];
  const add = (type, id, params) => { modules.push({ id, type, params }); return id; };
  const unison = /unison/i.test(s.name);
  const uni = unison ? { unison: 6, spread: 12 } : {};

  // The VCO and the sub-oscillator.
  const pw = num(s.pw), wave = s.waveform, silent = wave === 'pw' && pw >= 9.9;
  const oct = OCTAVE[s.octave] ?? 0;
  if (!silent) {
    const p = wave === 'saw' ? { wave: 'saw' } : wave === 'pw' ? { wave: 'pulse', pw: pwOf(pw) } : { wave: 'pulse', pw: r(0.5 - PW_SPAN / 2 * pw / 10) };
    add('osc', 'vco', { ...p, octave: oct, level: 0.5, ...uni });
  }
  if (s.subOsc && s.subOsc !== 'off') add('osc', 'sub', { wave: 'square', octave: clamp(oct - (s.subOsc === '2oct' ? 2 : 1), -3, 3), level: 0.4, ...uni });
  if (wave === 'pwm' && !silent) {
    add('lfo', 'pwm', { wave: 'triangle', rate: r(P_PWM_HZ(num(s.pwmSpeed)), 2), depth: 1, restart: 'free' });
    mods.push({ from: 'pwm', to: 'vco.pw', amount: r(PW_SPAN / 2 * pw / 10) });
  }
  const sources = modules.filter(m => m.type === 'osc').map(m => m.id);

  // The filter. Resonance 10 sings; with nothing else in it, a whisper of noise starts it.
  const res = num(s.resonance), kbd = num(s.kbdTrack) / 10;
  let cutoff = P_CUTOFF(num(s.cutoff)), keytrack = kbd;
  // A filter that sings as the sound (resonance at the top, tracking the keys at all well) is tuned
  // to the nearest note and follows the keys fully, so it plays in tune (CHANGED: on the Polysix it
  // follows as far as KBD TRACK says, which leaves Whistle and Steam Pipe Organ between notes).
  const sings = res >= 9.9 && kbd >= 0.5;
  if (sings) {
    // Where it sings while the key is held: the cutoff plus the EG at its sustain level.
    const held = P_EG_CENTS(num(s.egIntensity)) * num(s.sustain) / 10;
    // To the nearest octave of the key played, so it plays the note pressed (the chart's cutoff
    // would put Steam Pipe Organ a minor sixth above it).
    const n = 12 * Math.round(Math.log2(cutoff * 2 ** (held / 1200) / 261.63));
    cutoff = 261.63 * 2 ** (n / 12) / 2 ** (held / 1200); // measured: it sings at its cutoff (within 10 cents)
    keytrack = 1;
    notes.push('the singing filter follows the keys fully and is tuned to the note played (an octave or two up)');
    // Drift moves a filter's cutoff by up to 0.2 octave x drift: at 0.25 the note would be up to
    // 60 cents out; at 0.05, 12.
  }
  if (!sources.length) add('noise', 'seed', { color: 'white', level: 0.004 });
  add('filter', 'vcf', { type: 'lowpass', slope: '24', character: 'analog', cutoff: r(clamp(cutoff, 20, 20000), 1),
    resonance: r(clamp(res * 1.95, 0, 19.5), 2), drive: 0.1, keytrack: r(keytrack, 2) });
  for (const id of [...sources, ...(sources.length ? [] : ['seed'])]) audio.push({ from: id, to: 'vcf' });

  // The EG, on the filter and (unless the VCA is gated) the VCA.
  const eg = { attack: r(P_ATTACK(num(s.attack)), 4), decay: r(P_FADE(num(s.decay)), 3), sustain: r(num(s.sustain) / 10), release: r(P_FADE(num(s.release)), 3), shape: 'analog' };
  add('env', 'eg', eg);
  mods.push({ from: 'eg', to: 'vcf.cutoff', amount: clamp(P_EG_CENTS(num(s.egIntensity)), -9600, 9600) });
  const gate = s.vcaMode === 'gate';
  add('amp', 'vca', gate ? { attack: 0.002, decay: 0.3, sustain: 1, release: 0.02, shape: 'analog', velocity: 0.2, level: 0.8 }
    : { ...eg, decay: Math.max(0.02, eg.decay), velocity: 0.2, level: 0.8 });
  audio.push({ from: 'vcf', to: 'vca' });

  // The MG: one for the whole synth (free-running), faded in by its delay, at its level to the VCO,
  // VCF or VCA. Always there (at 0 where the chart has none) so the panel's MG level can bring it in.
  const mgLevel = num(s.mgLevel), dest = s.mgMod || 'vco', rate = r(P_MG_HZ(s.mgFrequency ?? 6), 2);
  const mgTo = dest === 'vco' ? sources.map(id => [`${id}.pitch`, P_MG_CENTS]) : dest === 'vcf' ? [['vcf.cutoff', P_MG_FILTER]] : [['vca.level', P_MG_AMP]];
  if (mgTo.length) add('lfo', 'mg', { wave: 'triangle', rate, delay: r(P_MG_DELAY(num(s.mgDelay)), 2), depth: 1, restart: 'free' });
  for (const [to, f] of mgTo) mods.push({ from: 'mg', to, amount: r(f(mgLevel), 2) });
  // The mod wheel: vibrato from the MG's speed.
  if (sources.length) {
    add('lfo', 'vib', { wave: 'triangle', rate, depth: 0, restart: 'free' });
    mods.push({ from: 'wheel', to: 'vib.depth', amount: 1 });
    for (const id of sources) mods.push({ from: 'vib', to: `${id}.pitch`, amount: WHEEL_CENTS });
  }

  // Level: the volume, and past full volume a compressor at ratio 1 as plain gain.
  const v = 0.7 * 10 ** ((GAIN[title] ?? 0) / 20), lift = v > 1 ? r(20 * Math.log10(v), 1) : 0;
  let last = 'vca';
  if (lift) { add('compressor', 'lift', { threshold: 0, ratio: 1, gain: lift }); audio.push({ from: last, to: 'lift' }); last = 'lift'; }

  // The effect. One knob: speed for chorus and phase, intensity for the ensemble (convert.mjs).
  const fxk = num(s.effectSpeed);
  if (s.effect === 'chorus') { add('chorus', 'fx', { mode: 'chorus', rate: r(0.25 * 16 ** (fxk / 10), 2), depth: 0.5, mix: 0.5 }); audio.push({ from: last, to: 'fx' }); last = 'fx'; }
  if (s.effect === 'ensemble') { add('chorus', 'fx', { mode: 'ensemble', rate: 0.6, depth: r(Math.min(1, 0.35 + 0.065 * fxk), 2), mix: 0.55 }); audio.push({ from: last, to: 'fx' }); last = 'fx'; }
  if (s.effect === 'phase') { add('phaser', 'fx', { rate: r(0.05 * 120 ** (fxk / 10), 2), depth: 0.8, feedback: 0.4, mix: 0.5 }); audio.push({ from: last, to: 'fx' }); last = 'fx'; }
  // A little room, which the Polysix didn't have.
  add('reverb', 'room', { type: 'plate', size: 1.6, mix: /Pad|Strings|Bell/.test(type) ? 0.18 : 0.1 });
  audio.push({ from: last, to: 'room' }, { from: 'room', to: 'out' });

  if (/chord memory/i.test(s.name)) notes.push('play the chord yourself (the Polysix held one under a single key)');

  // The panel, like the Polysix's own knobs in its ranges (a knob at the top = 10 there). Attack,
  // Decay and Release move the one EG: the filter's and, unless the VCA is gated, the VCA's.
  const both = key => [{ to: `eg.${key}`, ...(key === 'attack' ? { lo: P_ATTACK(0), hi: P_ATTACK(10) } : { lo: P_FADE(0), hi: P_FADE(10) }) },
    ...(gate ? [] : [{ to: `vca.${key}`, ...(key === 'attack' ? { lo: P_ATTACK(0), hi: P_ATTACK(10) } : { lo: P_FADE(0), hi: P_FADE(10) }) }])];
  const panel = [
    { label: 'Cutoff', targets: [{ to: 'vcf.cutoff', lo: P_CUTOFF(0), hi: 20000 }] },
    { label: 'Resonance', targets: [{ to: 'vcf.resonance', lo: 0, hi: 19.5 }] },
    { label: 'EG intensity', targets: [{ to: 'eg>vcf.cutoff', lo: -9600, hi: 9600 }] },
    { label: 'Decay', targets: both('decay') },
    { label: 'Attack', targets: both('attack') },
    { label: 'Release', targets: both('release') },
    { label: 'MG frequency', targets: mgTo.length ? [{ to: 'mg.rate', lo: P_MG_HZ(0), hi: P_MG_HZ(10) }, ...(sources.length ? [{ to: 'vib.rate', lo: P_MG_HZ(0), hi: P_MG_HZ(10) }] : [])] : [] },
    { label: 'MG level', targets: mgTo.map(([to, f]) => ({ to: `mg>${to}`, lo: 0, hi: r(f(10), 2) })) },
  ].map(k => (k.targets.length ? { ...k, targets: k.targets.map(t => ({ ...t, lo: r(t.lo, 4), hi: r(t.hi, 4) })) } : null));

  const mgSays = mgLevel > 0 ? ` The MG adds ${dest === 'vco' ? 'vibrato' : dest === 'vcf' ? 'a wobbling filter' : 'tremolo'}${num(s.mgDelay) > 0.25 ? ' that fades in' : ''}.` : '';
  const fxSays = { chorus: ' With its chorus.', phase: ' With its phaser.', ensemble: ' With its ensemble.' }[s.effect] || '';
  const about = `From Korg's Polysix setting chart (${s.series === 1 ? 'series 1' : 'series 2'}, ${s.code}).${mgSays}${fxSays}`
    + (sources.length ? ' The mod wheel adds vibrato.' : '') + (notes.length ? ` Here ${notes.join('; ')}.` : '');
  return {
    name, type, voices: unison ? 1 : 6, ...(unison ? { play: 'mono' } : {}),
    volume: r(Math.min(1, v), 2), drift: sings ? 0.05 : 0.25, about, modules, audio, mod: mods, panel,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const charts = JSON.parse(readFileSync(new URL('tools/polysix/charts.json', root), 'utf8')).charts;
  const out = charts.map(s => toLab(s, charts));
  writeFileSync(new URL('js/lab/polysix.js', root), '// Generated by tools/polysix/tolab.mjs from tools/polysix/charts.json. Don\'t edit by hand.\n'
    + '// Korg\'s Polysix setting charts as Ostinato Synth sounds (module settings beyond the defaults).\n'
    + `export const POLYSIX = ${JSON.stringify(out, null, 0).replace(/\},\{"name"/g, '},\n{"name"')};\n`);
  console.log(`${out.length} sounds -> js/lab/polysix.js`);
}
