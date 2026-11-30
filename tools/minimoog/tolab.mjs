// Builds Moog's 1974 Minimoog Sound Charts as Ostinato Synth sounds, from the same transcription
// as the XL bank (tools/minimoog/charts.json):
//   node tools/minimoog/tolab.mjs   -> js/lab/minimoog.js (generated; don't hand-edit)
// The charts are for personal use (see charts.json's source), so js/lab/minimoog.js stays out of
// the public repo with them.
//
// Built the way the Minimoog wires its one voice: three oscillators (oscillator 3 can instead be a
// slow modulator, LO range, or have keyboard control off) and noise into a mixer that overdrives
// when its levels add up, the ladder filter with its own contour (attack, decay, sustain; the
// DECAY switch makes release equal decay, otherwise notes stop at once), a loudness contour, glide,
// and a modulation mix (oscillator 3 and/or noise, at whatever rate they run, audio rate included)
// that the mod wheel sends to oscillators 1 and 2's pitch and/or the filter.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r = (v, d = 3) => +v.toFixed(d);
const n = v => (typeof v === 'number' ? v : 0);

// ---- Minimoog units (convert.mjs's, several ASSUMED there) ----
// Cutoff -5..+5: one octave a unit around 500 Hz at the lowest key (F, 19 semitones below middle
// C); keyboard control 1 and 2 add 1/3 and 2/3 tracking, so at middle C it is that much higher.
const M_CUTOFF = k => 500 * 2 ** k;
const LOW_F = -19; // semitones from middle C to the keyboard's lowest key
// Amount of contour 0..10: ASSUMED 0.8 octave a unit (as the Prophet-5 here); convert.mjs took
// 0.5, which left the brass charts (cutoff -2 to -3, no keyboard tracking) peaking near 400 Hz.
const M_CONTOUR = k => 960 * k;
// Contour times are printed in ms: attack to the top; decay about 1.5x to fade (convert.mjs).
const M_ATTACK = ms => clamp(n(ms) / 1000, 0.001, 10);
const M_FADE = ms => clamp(1.5 * n(ms) / 1000, 0.02, 10);
// Oscillator 3 in LO range: ASSUMED about 3 Hz with its frequency knob at 0, the knob's semitones
// scaling that.
const LO_HZ = f => 3 * 2 ** (n(f) / 12);
// Mod wheel at full: ASSUMED +/-600 cents to the oscillators (Hindemoog's chart wants a perfect
// fifth between the two pitches of a square wave at about half wheel) and 2 octaves to the filter.
const WHEEL_CENTS = 600, WHEEL_FILTER = 2400;
const M_GLIDE = k => clamp(0.005 * 2 ** (0.9 * k), 0.005, 2);
const RANGE = { "32'": -24, "16'": -12, "8'": 0, "4'": 12, "2'": 24 };
// Waves: the triangle-saw ("shark tooth") and the reverse saw play as a saw; the pulses' widths
// ASSUMED about 30% and 12%.
const WAVE = { triangle: ['triangle'], trisaw: ['saw'], saw: ['saw'], revsaw: ['saw'], square: ['square'], widepulse: ['pulse', 0.3], narrowpulse: ['pulse', 0.12] };
// Oscillator 3 as a slow modulator: its saw rises, the reverse saw falls; pulses play as squares.
// Square and saw LFOs reach +/-0.848 (CLAUDE.md), so they get 1/0.848 more.
const LO_WAVE = { triangle: ['triangle', 1], saw: ['rise', 1 / 0.848], revsaw: ['saw', 1 / 0.848], square: ['square', 1 / 0.848], widepulse: ['square', 1 / 0.848], narrowpulse: ['square', 1 / 0.848] };

// Name (never a band or a record: the charts named after them get a plain one), type, how much
// modulation is built in where the chart draws the mod wheel up (the wheel adds the rest), and a
// line about it.
const INFO = [
  ['Balalaika', 'Pluck', 1, 'Tremolo picking: oscillator 3, slow, flutters the filter on a narrow pulse.'],
  ['Electric Bass Guitar', 'Bass', 0, 'A saw and a narrow pulse two octaves down in unison, plucked by the filter and dying away slowly.'],
  ['Harpsichord', 'Keys', 0, 'A saw and a narrow pulse in unison through a bright, resonant filter, with a short decay.'],
  ['Shamisen', 'Pluck', 0, 'Two saws in unison, plucked by the filter: a twangy, nasal pluck for the middle of the keyboard.'],
  ['Violin', 'Strings', 0, 'A saw and a narrow pulse in unison, the filter and loudness swelling in; bring vibrato in with the mod wheel on held notes.'],
  ['Electric Piano', 'Keys', 0, 'A single triangle through a resonant filter that tracks the keys, struck and decaying.'],
  ['Cello', 'Strings', 0, 'A triangle and a saw an octave down, bowed in slowly; vibrato on the mod wheel.'],
  ['Viola', 'Strings', 0, 'A single saw, bowed in slowly; vibrato on the mod wheel.'],
  ['Plucked Double Bass', 'Bass', 0, 'A low saw plucked by the filter; the mod wheel adds a slow wobble to the filter.'],
  ['Bowed Double Bass', 'Strings', 0, 'A low saw and triangle in unison, bowed in slowly; a little vibrato on the mod wheel.'],
  ['Flute', 'Lead', 0, 'A triangle with a touch of breath noise, the filter puffing open; the mod wheel adds vibrato and filter wobble.'],
  ['Piccolo', 'Lead', 0, 'A high triangle with a whisper of breath; the mod wheel adds vibrato.'],
  ['Clarinet', 'Lead', 0, 'A square wave (the clarinet\'s odd harmonics) with a little breath, through a resonant filter.'],
  ['Recorder', 'Lead', 0, 'A high triangle with breath noise and a resonant, filter-opened start; the mod wheel adds vibrato.'],
  ['Bassoon', 'Lead', 0.1, 'A wide pulse an octave down through a resonant filter: reedy and nasal. Keep the mod wheel low.'],
  ['Oboe', 'Lead', 0.1, 'A wide pulse through a resonant filter that opens at the start; a gentle vibrato built in.'],
  ['Horn', 'Brass', 0, 'A saw whose filter opens slowly at the start of each note, like a horn speaking.'],
  ['Trumpet', 'Brass', 0, 'Three saws in unison, the filter opening as the note starts: a fat, ensemble-like brass.'],
  ['Tuba', 'Brass', 0.1, 'A saw two octaves down, its filter opening with each note; play it staccato.'],
  ['Trombone', 'Brass', 0, 'A saw with a slow filter opening; scoop into notes with the pitch wheel and add vibrato with the mod wheel.'],
  ['Temple Blocks', 'Drums', 0, 'Two triangles a little apart, a click of a note: play rhythms on the black keys.'],
  ['Xylophone', 'Bell', 0, 'A high triangle struck by the filter and loudness together, short and bright.'],
  ['Bass Drum', 'Drums', 0, 'Three low saws a few semitones apart, the filter snapping shut: play and hold a note in the bottom octave.'],
  ['Drum Roll', 'Drums', 1, 'Noise with its filter swept over and over by a low reverse saw: hold a key for a roll.'],
  ['Fourths and Fifths', 'Lead', 0, 'Three saws on a root, fourth and fifth through a resonant filter that tracks the keys: one key plays a chord.'],
  ['Tinkling Bells', 'Bell', 0.5, 'Two high triangles a fifth apart, trilled by a slow pulse from oscillator 3; vary it with the mod wheel.'],
  ['Fat Bass', 'Bass', 0.15, 'Three saws at full level (one an octave down) overdriving the filter; a little audio-rate filter movement from oscillator 3.'],
  ['Square Glide Lead', 'Lead', 0, 'Three squares (two low, the loudest two octaves up) gliding between notes through a resonant filter.'],
  ['Octave Saw Lead', 'Lead', 0, 'Two saws an octave apart through a resonant filter that tracks the keys, plucked and fading.'],
  ['Clang Drum', 'Bell', 1, 'Two saws in unison with their filter shaken at audio rate by oscillator 3, which doesn\'t follow the keys: every key sounds different.'],
  ['Goom', 'Bass', 0, 'Three squares in unison, the filter opening on each note: a round, woody tone.'],
  ['Good Sound', 'Lead', 0, 'Three oscillators on a saw, a square and a saw, a third and a fifth apart: a chord on one key.'],
  ['T.L.R. Sound', 'Lead', 1, 'Two wide pulses three octaves apart with noise, the filter chopped by a slow reverse saw: play quick chords and figures.'],
  ['Resonant Fifths', 'Lead', 0.4, 'A saw and a square a fifth apart through a resonant filter that opens slowly, with gentle filter movement from oscillator 3.'],
  ['Hopping Fifths', 'Lead', 0.5, 'Two saws a fifth apart, their pitch hopped up and down by a slow pulse from oscillator 3, with glide.'],
  ['Moon Chord', 'Pad', 0, 'A square and a saw in unison with a square a tritone up through a resonant filter that swells gently.'],
  ['Ring Mod Effects', 'FX', 0.5, 'A square bent at audio rate by a low square from oscillator 3: clangorous, ring-modulator-like tones. Turn the mod wheel.'],
  ['Augmented Swirl', 'FX', 1, 'Three triangles on an augmented triad, each bending the others at audio rate, with glide.'],
  ['Running Rhythm', 'Bass', 1, 'Two low triangles switched between two pitches by a slow square, smoothed by glide: a running bass figure from one key.'],
  ['Vree Oo Bleep-Bleep', 'FX', 0.5, 'The filter ringing on its own, swept by its contour and jumped between two pitches by a slow square: hold a key.'],
  ['Jet Plane', 'FX', 0.15, 'Pink noise with the filter opening very slowly: hold a key, then let go.'],
  ['Night Creatures', 'FX', 0.8, 'Two triangles a semitone apart, swept in pitch and filter by a slow saw: play all over the keyboard.'],
  ['Thunder', 'FX', 0.3, 'Pink noise whose filter glides down when you play a high key then a low one.'],
  ['Surf', 'FX', 0.4, 'Pink noise whose filter glides up slowly like a wave breaking: press the lowest key, then the highest, and let go.'],
  ['Exploding Bomb', 'FX', 0, 'Two very low triangles and pink noise, the filter flung open and closing slowly: hit a low key.'],
  ['Wind', 'FX', 0.6, 'Noise through a resonant filter that glides with the keys and is swayed by noise and a slow oscillator: gusts of wind.'],
  ['Whistlers', 'FX', 0.2, 'The filter ringing on its own, following the keys with glide and wobbled by noise: whistles.'],
  ['Siren', 'FX', 0, 'The filter ringing on its own as a sine, its slow contour sweeping it up and down: hold a key.'],
  ['Steel Drum', 'Bell', 0.8, 'Two triangles bent at audio rate by a low triangle from oscillator 3: a steel-pan clang that changes across the keys.'],
];

// Level in dB from volume 0.7, set by rendering each (three renders averaged, for Drift) on a
// melody around middle C (basses a line an octave down; effects, drums and the slow ones a note held
// 3 s): leads, keys, strings, brass and pads about -16 dB, basses -11.5, bells -18, drums -14,
// effects -17, none peaking above 1.4.
const GAIN = {"Balalaika": 11.8, "Electric Bass Guitar": 7.6, "Harpsichord": 14.7, "Shamisen": 12.3, "Violin": 14.3, "Electric Piano": 11.7, "Cello": 13.2, "Viola": 17.4, "Plucked Double Bass": 16.8, "Bowed Double Bass": 11.4, "Flute": 10.7, "Piccolo": 20.9, "Clarinet": 9.6, "Recorder": 10.6, "Bassoon": 4.1, "Oboe": 9.3, "Horn": 16.8, "Trumpet": 9, "Tuba": 12.8, "Trombone": 17.3, "Temple Blocks": 16.4, "Xylophone": 14.3, "Bass Drum": 10.8, "Drum Roll": 20.6, "Fourths and Fifths": 6.2, "Tinkling Bells": 19.7, "Fat Bass": 7, "Square Glide Lead": -1, "Octave Saw Lead": 10.9, "Clang Drum": 9.8, "Goom": 2.8, "Good Sound": 8.2, "T.L.R. Sound": 1.1, "Resonant Fifths": 2.8, "Hopping Fifths": 15.7, "Moon Chord": 3.7, "Ring Mod Effects": 4.2, "Augmented Swirl": 7.1, "Running Rhythm": 8.4, "Vree Oo Bleep-Bleep": 3.8, "Jet Plane": 9.3, "Night Creatures": 9.2, "Thunder": 11, "Surf": 9.4, "Exploding Bomb": 7.3, "Wind": 15.8, "Whistlers": 1.6, "Siren": 2.7, "Steel Drum": 11};

const split = sem => {
  const whole = Math.round(sem), fine = Math.round((sem - whole) * 100);
  const o = clamp(Math.trunc(whole / 12), -3, 3);
  return { octave: o, semi: clamp(whole - 12 * o, -12, 12), ...(fine ? { fine } : {}) };
};

export function toLab(s, index) {
  const [title, type, rest = 0, line] = INFO[index];
  const modules = [], audio = [], mods = [], notes = [];
  const add = (t, id, params) => { modules.push({ id, type: t, params }); return id; };
  const f = s.filter || {}, L = s.loudness || {}, mx = s.mixer || {};

  // The oscillators: 1 has no frequency knob; 2 and 3 are tuned in (about) semitones.
  const oscs = [1, 2, 3].map(i => {
    const o = s[`osc${i}`] || {}, level = n(mx[`osc${i}`]);
    const semis = RANGE[o.range] == null ? null : RANGE[o.range] + (i > 1 ? n(o.freq) : 0);
    return { i, ...o, level, semis, heard: !!mx[`osc${i}On`] && level > 0 && semis != null, kbd: o.kbdControl !== false };
  });
  // Pitch where an oscillator with keyboard control off sits: the lowest key's.
  const offKbd = o => (o.kbd ? 0 : LOW_F);
  const heard = oscs.filter(o => o.heard);
  const seen = new Map();
  const oscIds = [];
  for (const o of heard) {
    const [wave, pw] = WAVE[o.waveform] || ['saw'];
    let sem = o.semis + offKbd(o);
    // Oscillators "in unison" beat slowly against each other, as tuned by ear.
    const same = seen.get(sem) || 0;
    seen.set(sem, same + 1);
    sem += [0, 0.04, -0.05][same];
    const id = add('osc', `o${o.i}`, { wave, ...split(sem), ...(pw ? { pw } : {}), level: r(0.5 * o.level / 10) });
    oscIds.push(id);
    if (!o.kbd) mods.push({ from: 'key', to: `${id}.pitch`, amount: -4800 });
    if (o.waveform === 'trisaw') notes.push('the triangle-saw wave plays as a saw');
  }
  const noise = mx.noiseOn ? n(mx.noise) : 0;
  const sum = heard.reduce((a, o) => a + o.level, 0) + noise;
  const ring = !heard.length && !noise && n(f.emphasis) >= 8;
  if (noise || ring) add('noise', 'noise', { color: mx.noiseColor === 'pink' ? 'pink' : 'white', level: ring ? 0.004 : r(0.5 * noise / 10) });

  // The ladder. Keyboard control 1 and 2: a third and two thirds of the keys' pitch.
  const track = (f.kbd1 ? 1 / 3 : 0) + (f.kbd2 ? 2 / 3 : 0);
  let cutoff = M_CUTOFF(n(f.cutoff)) * 2 ** (-LOW_F / 12 * track);
  // Where the filter would sit more than an octave under the oscillators' fundamental at middle C
  // (held at its sustain level, or at its peak for a pluck), almost nothing gets through: the
  // cutoff comes up to the fundamental (convert.mjs does the same for the XL; Recorder, Ring Mod Effects, Augmented Swirl and Night Creatures).
  if (heard.length && !ring) {
    const fund = 261.63 * 2 ** (Math.min(...heard.map(o => o.semis + offKbd(o))) / 12);
    const sus = n(f.sustain) / 10, at = n(f.contour) * 0.8 * (sus >= 0.3 ? sus : 1);
    const reach = cutoff * 2 ** at;
    if (reach < fund / 2) { cutoff *= fund / reach; notes.push(`the cutoff is raised ${Math.round(12 * Math.log2(fund / reach))} semitones (at the chart's setting almost nothing got through)`); }
  }
  // A ringing filter is the sound: tuned to a note (the ladder sings about 40 cents sharp).
  if (ring) { const k = Math.round(12 * Math.log2(cutoff / 440)); cutoff = 440 * 2 ** (k / 12) / 2 ** (40 / 1200); }
  add('filter', 'vcf', { type: 'lowpass', slope: '24', character: 'analog', cutoff: r(clamp(cutoff, 20, 20000), 1),
    resonance: r(clamp(n(f.emphasis) * 1.95, 0, 19.6), 2), drive: r(clamp((sum - 8) * 0.03, 0, 0.6), 2), keytrack: r(track, 3) });
  for (const id of [...oscIds, ...(noise || ring ? ['noise'] : [])]) audio.push({ from: id, to: 'vcf' });

  // The contours. DECAY switch on: release = decay; off: notes stop at once.
  const contour = (c, extra) => ({ attack: r(M_ATTACK(c.attack), 4), decay: r(c.decay == null ? 10 : M_FADE(c.decay), 3),
    sustain: r(c.decay == null && c.sustain == null ? 1 : n(c.sustain) / 10, 2), release: r(s.decaySwitch ? (c.decay == null ? 0.3 : M_FADE(c.decay)) : 0.02, 3), shape: 'analog', ...extra });
  add('env', 'fenv', contour(f));
  mods.push({ from: 'fenv', to: 'vcf.cutoff', amount: Math.min(9600, M_CONTOUR(n(f.contour))) });
  add('amp', 'vca', { ...contour(L, { velocity: 0.2 }), level: 0.8 });
  audio.push({ from: 'vcf', to: 'vca' });

  // Modulation: oscillator 3 and noise, mixed by the mod mix, scaled by the wheel.
  const o3 = oscs[2], mm = n(s.modMix) / 10, srcs = [];
  if (s.oscMod || f.filterMod) {
    if (mm < 1 && o3.range) {
      if (o3.range === 'LO') {
        const [wave, k] = LO_WAVE[o3.waveform] || ['triangle', 1];
        add('lfo', 'o3lfo', { wave, rate: r(LO_HZ(o3.freq), 2), depth: rest, restart: 'free' });
        mods.push({ from: 'wheel', to: 'o3lfo.depth', amount: 1 });
        srcs.push(['o3lfo', (1 - mm) * k]);
        if (/pulse/.test(o3.waveform)) notes.push('oscillator 3\'s uneven pulse is an even square here');
      } else {
        // At audio rate: an unheard copy of oscillator 3, its level the modulation amount.
        const [wave, pw] = WAVE[o3.waveform] || ['saw'];
        add('osc', 'o3mod', { wave, ...split(o3.semis + offKbd(o3)), ...(pw ? { pw } : {}), level: rest });
        if (!o3.kbd) mods.push({ from: 'key', to: 'o3mod.pitch', amount: -4800 });
        mods.push({ from: 'wheel', to: 'o3mod.level', amount: 1 });
        srcs.push(['o3mod', 1 - mm]);
      }
    }
    if (mm > 0) {
      add('noise', 'nmod', { color: 'pink', level: rest });
      mods.push({ from: 'wheel', to: 'nmod.level', amount: 1 });
      srcs.push(['nmod', mm]);
    }
    for (const [src, w] of srcs) {
      if (s.oscMod) for (const id of oscIds.filter(id => id !== 'o3')) mods.push({ from: src, to: `${id}.pitch`, amount: Math.round(WHEEL_CENTS * w) });
      if (f.filterMod) mods.push({ from: src, to: 'vcf.cutoff', amount: Math.round(WHEEL_FILTER * w) });
    }
  }

  // Level, a little room (the Minimoog had none).
  const v = 0.7 * 10 ** ((GAIN[title] ?? 0) / 20), lift = v > 1 ? r(20 * Math.log10(v), 1) : 0;
  let last = 'vca';
  if (lift) { add('compressor', 'lift', { threshold: 0, ratio: 1, gain: lift }); audio.push({ from: 'vca', to: 'lift' }); last = 'lift'; }
  add('reverb', 'room', { type: 'plate', size: 1.6, mix: type === 'Pad' || type === 'Strings' ? 0.18 : 0.1 });
  audio.push({ from: last, to: 'room' }, { from: 'room', to: 'out' });

  // The panel: the Minimoog's front panel on the eight knobs, in its own ranges (a knob at the top
  // = its knob at 10, or at +5 for the cutoff).
  const has = id => modules.some(m => m.id === id);
  const knob = (label, ...targets) => {
    const ts = targets.filter(t => t && (t.to.includes('>') ? mods.some(c => `${c.from}>${c.to}` === t.to) : has(t.to.split('.')[0])));
    return ts.length ? { label, targets: ts } : null;
  };
  const kf = 2 ** (-LOW_F / 12 * track);
  const o2 = oscIds.includes('o2') ? 'o2' : null;
  const panel = [
    knob('Cutoff', { to: 'vcf.cutoff', lo: r(clamp(M_CUTOFF(-5) * kf, 20, 20000), 1), hi: r(clamp(M_CUTOFF(5) * kf, 20, 20000), 1) }),
    knob('Emphasis', { to: 'vcf.resonance', lo: 0, hi: 19.5 }),
    knob('Contour amount', { to: 'fenv>vcf.cutoff', lo: 0, hi: M_CONTOUR(10) }),
    knob('Filter decay', { to: 'fenv.decay', lo: 0.02, hi: 10 }, ...(s.decaySwitch ? [{ to: 'fenv.release', lo: 0.02, hi: 10 }] : [])),
    knob('Filter attack', { to: 'fenv.attack', lo: 0.001, hi: 10 }),
    knob('Loudness decay', { to: 'vca.decay', lo: 0.02, hi: 10 }, ...(s.decaySwitch ? [{ to: 'vca.release', lo: 0.02, hi: 10 }] : [])),
    o2 ? knob('Osc 2 detune', { to: 'o2.fine', lo: -50, hi: 50 }) : knob('Filter sustain', { to: 'fenv.sustain', lo: 0, hi: 1 }),
    has('o3lfo') ? knob('Osc 3 rate', { to: 'o3lfo.rate', lo: r(LO_HZ(-7), 2), hi: r(LO_HZ(7), 2) })
      : has('o3mod') ? knob('Osc 3 tune', { to: 'o3mod.fine', lo: -100, hi: 100 })
      : has('o3') ? knob('Osc 3 detune', { to: 'o3.fine', lo: -50, hi: 50 })
      : ring ? null : knob('Noise', { to: 'noise.level', lo: 0, hi: 0.5 }),
  ];

  const glide = s.glideSwitch && n(s.glide) > 0 ? r(M_GLIDE(n(s.glide))) : 0;
  // Sustained sounds slur (a new key while one is held doesn't restart the contours, as on the
  // Minimoog); plucks and hits restart on every note, so a song's repeated notes all sound.
  const held = n(L.sustain) >= 5 || L.decay == null;
  const wheelSays = srcs.length ? [s.oscMod ? 'pitch' : '', f.filterMod ? 'filter' : ''].filter(Boolean).join(' and ') : '';
  const about = `${line} From the 1974 Minimoog Sound Charts.`
    + (wheelSays && !/mod wheel/.test(line) ? ` The mod wheel moves its ${wheelSays}${rest ? ' (some is built in, as the chart draws the wheel up)' : ''}.` : '')
    + (notes.length ? ` Here ${[...new Set(notes)].join('; ')}.` : '');
  return {
    name: `Mini ${title}`, type, voices: 1, play: held ? 'legato' : 'mono', ...(glide ? { glide } : {}),
    volume: r(Math.min(1, v), 2), drift: 0.3, about, modules, audio, mod: mods, panel,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { charts } = JSON.parse(readFileSync(new URL('tools/minimoog/charts.json', root), 'utf8'));
  if (charts.length !== INFO.length) throw new Error(`${charts.length} charts, ${INFO.length} names`);
  const out = charts.map(toLab);
  writeFileSync(new URL('js/lab/minimoog.js', root), '// Generated by tools/minimoog/tolab.mjs from tools/minimoog/charts.json. Don\'t edit by hand.\n'
    + '// The 1974 Minimoog Sound Charts as Ostinato Synth sounds (module settings beyond the defaults).\n'
    + '// Personal use only, like the charts: not published (tools/publish.sh EXCLUDE).\n'
    + `export const MINIMOOG = ${JSON.stringify(out, null, 0).replace(/\},\{"name"/g, '},\n{"name"')};\n`);
  console.log(`${out.length} sounds -> js/lab/minimoog.js`);
}
