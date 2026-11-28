// Lab instruments ("patches"): modules, the audio connections between them, and modulation routes.
// A patch is plain data, so the Lab's controls, the AI and the sound engine all work on the same
// thing, and another engine could play the same patches later. No DOM or audio here.
//
// A patch file (data/instruments/<name>.json):
//   { format: 'mkxl-inst', version: 1, name, type?, voices, volume,   // type: 'Bass', 'Pad'… (sounds.js)
//     modules: [{ id, type, params: {...}, off?, pads?, zones? }],  // off: bypassed; pads: a Drum kit's (drums.js);
//                                                                   // zones: a multi-sample Sampler's (cleanZones)
//     audio: [{ from, to }],                            // module id -> module id, or to 'out'
//     mod: [{ from, to: '<id>.<target>', amount }],     // from an env/lfo id, or 'vel' / 'wheel'
//     cc: { <controller number>: '<id>.<param>' },      // knobs learned from a MIDI controller
//     play?, glide?, arp?: { mode, rate, octaves, gate } }  // mono/legato, glide time, the arpeggiator (cleanArp)
//
// Modules play once per note ('voice') or once for the whole instrument ('global', the effects).
// Voice modules can feed global ones; not the other way round.

import { cleanPads } from './drums.js';

export const FORMAT = 'mkxl-inst';
export const VERSION = 1;
export const MAX_MODULES = 24;
export const MAX_VOICES = 16;
export const PLAY_MODES = ['poly', 'mono', 'legato'];
// The arpeggiator: held keys are played one at a time, in time with the song. A patch's `arp` is
// { mode, rate (a note length from SYNC), octaves (1-4: the pattern again an octave up, and so on),
//   gate (how much of each step the note lasts), latch? (keys keep playing after you let go, until
//   you play something else or switch it off) }; absent = off.
export const ARP_MODES = ['up', 'down', 'up-down', 'played', 'random', 'chord'];
export const ARP_RATES = ['1/4', '1/8', '1/8.', '1/8t', '1/16', '1/16.', '1/16t', '1/32'];
export function cleanArp(raw) {
  if (!raw || typeof raw !== 'object' || !ARP_MODES.includes(raw.mode)) return null;
  const n = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  return { mode: raw.mode, rate: ARP_RATES.includes(raw.rate) ? raw.rate : '1/16', octaves: Math.round(n(raw.octaves, 1, 4, 1)), gate: Math.round(n(raw.gate, 0.05, 1, 0.6) * 100) / 100, ...(raw.latch === true ? { latch: true } : {}) };
}
// The notes an arpeggiator plays, in order, from the keys held ([{ note, vel, seq }], seq = the order
// they were pressed): one per step, going round (random picks any; chord plays them all each step).
export function arpOrder(held, arp) {
  const keys = [...held].sort(arp.mode === 'played' ? (a, b) => a.seq - b.seq : (a, b) => a.note - b.note || a.seq - b.seq);
  const up = [];
  for (let o = 0; o < arp.octaves; o++) for (const k of keys) if (k.note + 12 * o <= 127) up.push({ note: k.note + 12 * o, vel: k.vel });
  if (arp.mode === 'down') return up.reverse();
  if (arp.mode === 'up-down') return [...up, ...up.slice(1, -1).reverse()];
  return up;
}
// The organ's drawbars, as footages: 16' sounds an octave below the key, 8' at it, 1' three octaves up.
export const DRAWBAR_FEET = ["16'", "5⅓'", "8'", "4'", "2⅔'", "2'", "1⅗'", "1⅓'", "1'"];
// Each drawbar's harmonic of the 16' tone.
export const DRAWBAR_HARMONIC = [1, 3, 2, 4, 6, 8, 10, 12, 16];

const num = (key, label, min, max, def, extra = {}) => ({ key, label, kind: 'num', min, max, def, ...extra });
// A file from your recordings (data/audio/), e.g. a reverb's impulse response. '' = none.
const file = (key, label, extra = {}) => ({ key, label, kind: 'file', def: '', ...extra });
const choice = (key, label, choices, def, extra = {}) => ({ key, label, kind: 'choice', choices, def: def ?? choices[0], ...extra });
const time = (key, label, def) => num(key, label, 0.001, 10, def, { unit: 's', curve: 'log' });

// Tempo sync: note lengths an LFO's cycle or a delay's time can lock to ('.' dotted, 't' triplet),
// in beats. The engine gets the tempo from the page (LabSynth.setTempo: the Sequencer's).
export const SYNC = ['off', '4/1', '2/1', '1/1', '1/2', '1/2.', '1/2t', '1/4', '1/4.', '1/4t', '1/8', '1/8.', '1/8t', '1/16', '1/16.', '1/16t', '1/32'];
export function syncBeats(v) {
  const m = /^(\d+)\/(\d+)([.t]?)$/.exec(v || '');
  if (!m) return 0;
  const beats = 4 * m[1] / m[2];
  return m[3] === '.' ? beats * 1.5 : m[3] === 't' ? beats * 2 / 3 : beats;
}
const sync = (what, extra = {}) => choice('sync', 'Sync', SYNC, 'off', { help: `Lock ${what} to the song's tempo (a note length); off = the setting below`, ...extra });
const unsynced = p => !p.sync || p.sync === 'off';
// The vowel filter's formants (Hz) for A E I O U, a low male voice (after the common Csound
// vocal-formant table), and how loud each formant is.
export const VOWELS = [[800, 1150, 2900], [400, 1600, 2700], [350, 2300, 3000], [450, 800, 2830], [325, 700, 2530]];
export const FORMANT_GAINS = [1, 0.63, 0.32];

// The Resonator's shapes: each rings at these multiples of its pitch (its partials). String and
// tube are harmonic (a tube closed at one end has only the odd ones); the others are the modes
// of the thing named: a bar free at both ends (1 : 2.757 : 5.404 : 8.933…, Euler-Bernoulli), a church bell
// (hum, prime, tierce, quint, nominal…, the prime at the pitch), a wine glass (measured sets run
// about 1 : 2.3 : 4.3 : 6.6 : 9.4; higher ones continued the same way, an estimate), a square
// plate held at its edges ((m² + n²)/2) and a drum skin (zeros of the Bessel functions).
export const RES_SHAPES = ['string', 'tube', 'bar', 'bell', 'glass', 'plate', 'drum'];
const RES_TABLES = {
  bell: [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796, 8.215],
  glass: [1, 2.32, 4.25, 6.63, 9.38, 12.5, 15.9, 19.6, 23.6, 27.9, 32.5],
  drum: [1, 1.593, 2.136, 2.296, 2.653, 2.917, 3.155, 3.5, 3.598, 3.647, 4.059, 4.131, 4.23, 4.601, 4.61, 4.832, 4.903, 5.083, 5.131],
};
export function resonatorRatios(shape, n = 24) {
  if (RES_TABLES[shape]) return RES_TABLES[shape].slice(0, n);
  if (shape === 'plate') {
    const set = new Set();
    for (let a = 1; a <= 9; a++) for (let b = a; b <= 9; b++) set.add((a * a + b * b) / 2);
    return [...set].sort((x, y) => x - y).slice(0, n);
  }
  const beam = i => [4.73004, 7.85320, 10.99561][i] ?? (2 * i + 3) * Math.PI / 2; // roots of cos(b)cosh(b) = 1
  return Array.from({ length: n }, (_, i) => (shape === 'tube' ? 2 * i + 1 : shape === 'bar' ? (beam(i) / beam(0)) ** 2 : i + 1));
}

// Step sequences (the `seq` and `gseq` modules): up to 16 steps, each -12 to 12 (a twelfth of the
// modulation's amount each, so an amount of 1200 cents on a pitch makes them semitones).
export const SEQ_STEPS = 16;
// One cycle of a step sequence as a curve of `per` points a step, -1 to 1: each step holds its
// value, and over the last `glide` of it slides to the next one's (the last to the first's).
export function stepCurve(p, per = 64) {
  const L = Math.max(1, Math.min(SEQ_STEPS, Math.round(p.length) || 1)), g = Math.min(1, Math.max(0, +p.glide || 0));
  const v = k => (+p[`s${(k % L) + 1}`] || 0) / 12, c = new Float32Array(L * per);
  for (let k = 0; k < L; k++) for (let j = 0; j < per; j++) {
    const f = j / per, t = g > 0 && f > 1 - g ? (f - (1 - g)) / g : 0;
    c[k * per + j] = v(k) + (v(k + 1) - v(k)) * t;
  }
  return c;
}
const seqParams = () => [
  choice('sync', 'Step length', SYNC, '1/16', { help: 'How long each step lasts, as a note length at the song\'s tempo; off = the Rate below' }),
  num('rate', 'Rate', 0.1, 40, 8, { unit: 'steps/s', curve: 'log', showIf: unsynced }),
  num('length', 'Steps', 1, SEQ_STEPS, 8, { step: 1, help: 'How many steps before it starts again' }),
  num('glide', 'Glide', 0, 1, 0, { help: 'How much of each step is spent sliding to the next: 0 = jumps, 1 = always sliding' }),
  num('depth', 'Depth', 0, 1, 1),
  ...Array.from({ length: SEQ_STEPS }, (_, k) => num(`s${k + 1}`, `Step ${k + 1}`, -12, 12, [0, 12, 7, 12, 0, 12, 3, 7][k] ?? 0, { step: 1, showIf: p => p.length > k })),
];

// Every module type: what it's called, whether it runs per note, its connections, its settings,
// and which settings can be modulated (with the units and range of a modulation amount).
export const MODULES = {
  osc: {
    label: 'Oscillator', scope: 'voice', audioOut: true,
    help: 'A tone at the note\'s pitch.',
    params: [
      choice('wave', 'Wave', ['saw', 'square', 'pulse', 'triangle', 'sine'], 'saw', { rebuild: true }),
      num('octave', 'Octave', -3, 3, 0, { step: 1 }),
      num('semi', 'Semitones', -12, 12, 0, { step: 1 }),
      num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }),
      num('pw', 'Pulse width', 0.05, 0.95, 0.5, { help: 'Only for the pulse wave', showIf: p => p.wave === 'pulse' }),
      num('unison', 'Unison', 1, 7, 1, { step: 1, rebuild: true, help: 'Copies of the oscillator, detuned against each other and spread across left and right: 1 = one oscillator; 5–7 = a supersaw' }),
      num('spread', 'Spread', 0, 100, 20, { unit: 'cents', step: 1, help: 'How far the outermost copies are detuned', showIf: p => p.unison > 1 }),
      num('level', 'Level', 0, 1, 0.7),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, pw: { min: -0.45, max: 0.45 }, level: { min: -1, max: 1 } },
  },
  noise: {
    label: 'Noise', scope: 'voice', audioOut: true,
    help: 'White noise, for breath, wind and percussion.',
    params: [num('level', 'Level', 0, 1, 0.3)],
    targets: { level: { min: -1, max: 1 } },
  },
  sampler: {
    label: 'Sampler', scope: 'voice', audioOut: true,
    help: 'Plays one of your recordings (data/audio/) across the keyboard: at its own pitch on the root note, higher and lower around it. Keys plays while you hold a key; Loop repeats the loop part while you hold it; One-shot plays to the end whatever you do.',
    params: [
      file('file', 'Sample', { help: 'One of your recordings (Library) or a file you imported' }),
      choice('mode', 'Mode', ['keys', 'loop', 'one-shot'], 'keys'),
      num('root', 'Root note', 0, 127, 60, { step: 1, unit: 'note', help: 'The key that plays the sample at its own pitch' }),
      num('start', 'Start', 0, 1, 0, { help: 'Where in the sample to start (trim the beginning)' }),
      num('end', 'End', 0, 1, 1, { help: 'Where to stop (trim the end)', showIf: p => p.mode !== 'loop' }),
      num('loopStart', 'Loop from', 0, 1, 0.3, { showIf: p => p.mode === 'loop' }),
      num('loopEnd', 'Loop to', 0, 1, 0.9, { showIf: p => p.mode === 'loop' }),
      num('tune', 'Tune', -24, 24, 0, { unit: 'st', step: 1 }),
      num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }),
      num('level', 'Level', 0, 1.5, 0.8),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, level: { min: -1, max: 1 } },
  },
  granular: {
    label: 'Granular', scope: 'voice', audioOut: true,
    help: 'Plays a recording as a cloud of tiny overlapping grains: freeze one moment of it into a pad, smear it into a texture, or scan slowly through it. Its settings change sounding notes as you move them.',
    params: [
      file('file', 'Sample', { help: 'One of your recordings (Library) or a file you imported' }),
      num('root', 'Root note', 0, 127, 60, { step: 1, unit: 'note', help: 'The key that plays the grains at the recording\'s own pitch' }),
      num('position', 'Position', 0, 1, 0.3, { help: 'Where in the recording the grains come from' }),
      num('spread', 'Spread', 0, 1, 0.1, { help: 'How far around the position each grain is taken from, at random' }),
      num('scan', 'Scan', -1, 1, 0, { help: 'Moves through the recording while a note plays: 1 = at its own speed, 0 = frozen, below 0 = backwards' }),
      num('size', 'Grain size', 0.01, 0.5, 0.08, { unit: 's', curve: 'log' }),
      num('density', 'Density', 2, 100, 25, { unit: '/s', curve: 'log', help: 'Grains per second' }),
      num('jitter', 'Pitch spread', 0, 1200, 0, { unit: 'cents', step: 1, help: 'Each grain\'s pitch varies at random by up to this much' }),
      num('width', 'Stereo width', 0, 1, 0.5),
      num('tune', 'Tune', -24, 24, 0, { unit: 'st', step: 1 }),
      num('level', 'Level', 0, 1.5, 0.8),
    ],
    targets: { level: { min: -1, max: 1 } },
  },
  organ: {
    label: 'Drawbar organ', scope: 'voice', audioOut: true,
    help: 'A tonewheel organ voice: nine drawbars (0–8) at the classic footages, 16\' (an octave below) to 1\' (three octaves above), plus percussion (a struck 2nd or 3rd harmonic, which takes over the 1\' drawbar as on the organ) and key click. One oscillator per note, however many bars are out. Put a Rotary after it.',
    params: [
      ...DRAWBAR_FEET.map((f, k) => num(`bar${k + 1}`, f, 0, 8, [8, 8, 8, 0, 0, 0, 0, 0, 0][k], { step: 1 })),
      choice('perc', 'Percussion', ['off', 'second', 'third'], 'off', { help: 'A struck harmonic at each note\'s start: second (4\') or third (2⅔\')' }),
      choice('percDecay', 'Perc. decay', ['fast', 'slow'], 'fast', { help: 'Fast fades away in about a second, slow in about four' }),
      choice('percTrig', 'Perc. on', ['first notes', 'every note'], 'first notes', { help: 'First notes: like the organ, percussion sounds only on notes played after all keys were up, so a legato line has it only on its first note. Every note: on each one' }),
      num('click', 'Key click', 0, 1, 0.3),
      num('level', 'Level', 0, 1, 0.7),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, level: { min: -1, max: 1 } },
  },
  piano: {
    label: 'Piano', scope: 'voice', audioOut: true,
    help: 'A grand piano rebuilt from recordings of a real one (a Steinway model B, from the University of Iowa\'s Musical Instrument Samples): each note is the sum of its partials, every one ringing at the pitch, level and rate measured on the recording, plus the recorded strike of the hammer. Thirty notes were measured; the keys between them use their neighbour\'s. Stereo. Put a Pedal resonance and a reverb after it.',
    params: [
      num('octave', 'Octave', -2, 2, 0, { step: 1 }),
      num('strike', 'Strike', 0, 1.5, 1, { help: 'How much of the hammer\'s recorded strike is added to the ringing partials (1 = as recorded; 0 = the partials alone, softer at the start)' }),
      num('velocity', 'Velocity', 0, 1, 1, { help: 'How much playing harder makes it louder and brighter: 1 = the piano\'s own range (about 25 dB from soft to loud), 0 = always loud' }),
      num('hardness', 'Hammer', 0, 1, 1, { help: 'How hard the hammers\' felt is: 1 = as recorded; lower gives the darker tone of soft playing at the same loudness (a felted or worn-in piano)' }),
      num('detune', 'Out of tune', 0, 30, 0, { unit: 'cents', help: 'Each note as three strings tuned this far apart, more on some keys than others: a few cents shimmers, 10 and up is a honky-tonk' }),
      num('release', 'Damper', 0.3, 4, 1, { curve: 'log', help: 'How quickly the damper stops a note when you let go (1 = a grand\'s: slower in the bass, and none above E6)' }),
      num('level', 'Level', 0, 1, 0.8)],
    targets: { level: { min: -1, max: 1 } },
  },
  string: {
    label: 'String', scope: 'voice', audioOut: true,
    help: 'A physical model of a string: plucked by a finger, a pick, or struck by a felt piano hammer, ringing at the note\'s pitch. Damping darkens it as it rings, Stiffness sharpens its upper partials as on a piano, several strings per note beat against each other. For pianos, guitars, harps, harpsichords and clavs. A piano also needs a Soundboard after it.',
    params: [
      choice('excite', 'Played by', ['pluck', 'pick', 'hammer'], 'pluck'),
      num('octave', 'Octave', -2, 2, 0, { step: 1 }),
      num('position', 'Position', 0.02, 0.5, 0.13, { help: 'Where it\'s plucked or struck, from the end (0.5 = the middle: round and hollow; near 0: thin and bright). A piano\'s hammers strike at about 1/8 (0.125), nearer the end in the top octaves' }),
      num('brightness', 'Brightness', 0, 1, 0.6, { help: 'How hard and sharp the pluck is, or how hard the hammer\'s felt (0.6 = a grand\'s)' }),
      num('decay', 'Decay', 0.1, 30, 3, { unit: 's', curve: 'log', help: 'How long the fundamental rings while the key is held (with Coupling: its aftersound)' }),
      num('highs', 'Highs', 0.02, 20, 1.5, { unit: 's', curve: 'log', help: 'How long the highs ring (a partial at 2 kHz; higher ones die sooner still): short = soft and woody, long = bright and ringing. A grand: about 7.6 s at C4, a nylon guitar 0.7 s' }),
      num('keydecay', 'Key → decay', 0, 1, 0, { help: 'Decay and Highs are for C4; at 1 they change across the keyboard as on a grand: about twice as long in the bass, under a second at the top' }),
      num('stiffness', 'Stiffness', 0, 1, 0, { help: 'How far the upper partials run sharp: 0.5 = a concert grand\'s strings (most in the treble, enough in the bass to give its growl), 0.6 an upright\'s, 1 = bell-like. Guitars: 0-0.1' }),
      num('strings', 'Strings', 1, 3, 1, { step: 1, help: 'Strings per note (a piano has three, tuned slightly apart)' }),
      num('detune', 'Detune', 0, 30, 2, { unit: 'cents', step: 0.5, help: 'How far apart the strings are tuned: a little beats, a lot is honky-tonk' }),
      num('coupling', 'Coupling', 0, 1, 0, { help: 'How strongly the strings pull on the bridge they share: at 1, as on a piano, their sound first falls fast (the prompt sound) and then rings on (the aftersound) once their slight detuning sets them moving apart. Needs 2-3 strings', showIf: p => p.strings > 1 }),
      num('phantom', 'Phantom partials', 0, 1, 0, { help: 'The extra partials a string makes as it stretches when struck hard (sums and doubles of its own): the growl of a loud piano bass. Strongest in the bass, at fortissimo' }),
      num('knock', 'Knock', 0, 1, 0, { help: 'How much of the hammer\'s thud goes straight to the soundboard (hammer only; put a Soundboard after the string to hear it as a piano\'s knock)', showIf: p => p.excite === 'hammer' }),
      num('release', 'Damper', 0.02, 3, 0.15, { unit: 's', curve: 'log', help: 'How fast it stops when you let go' }),
      num('velocity', 'Velocity', 0, 1, 0.7, { help: 'How much harder playing makes it louder (and, with a hammer, brighter: the hammer moves faster and its felt squeezes harder)' }),
      num('level', 'Level', 0, 1, 0.8),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, level: { min: -1, max: 1 } },
  },
  filter: {
    label: 'Filter', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Shapes the tone. Lowpass makes it darker as the cutoff comes down.',
    params: [
      choice('type', 'Type', ['lowpass', 'highpass', 'bandpass', 'notch']),
      choice('slope', 'Slope', ['24', '12'], '24', { rebuild: true }),
      num('cutoff', 'Cutoff', 20, 20000, 2000, { unit: 'Hz', curve: 'log' }),
      num('resonance', 'Resonance', 0, 20, 1),
      num('keytrack', 'Key track', 0, 1, 0.5, { help: '1 = the cutoff follows the keyboard fully (centred on C4)' }),
    ],
    targets: { cutoff: { unit: 'cents', min: -9600, max: 9600 }, resonance: { min: -20, max: 20 } },
  },
  drive: {
    label: 'Drive', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Soft saturation: warmth at low settings, distortion at high ones.',
    params: [num('amount', 'Amount', 0, 1, 0.3)],
    targets: {},
  },
  lpg: {
    label: 'Low-pass gate', scope: 'voice', audioIn: true, audioOut: true,
    help: 'A gate that gets duller as it closes, the way struck and plucked things do: each note opens it at once and it falls shut by itself, loudness and brightness together, fast at first and then with a soft tail. Use it instead of an Amp for woody, bongo-like plucks from any oscillator.',
    params: [choice('mode', 'Mode', ['both', 'gate', 'filter'], 'both', { rebuild: true, help: 'Both: loudness and brightness close together. Gate: loudness only. Filter: brightness only (add an Amp to end the note)' }),
      choice('trigger', 'Opens', ['struck', 'while held'], 'struck', { rebuild: true, help: 'Struck: each note is a ping that dies away by itself. While held: it stays open until the key is up, then closes' }),
      num('decay', 'Decay', 0.03, 5, 0.35, { unit: 's', curve: 'log', help: 'How long it takes to close' }),
      num('tail', 'Tail', 0, 1, 0.4, { help: 'How much of the slow last part there is: 0 = a short knock, 1 = a long soft ring-out' }),
      num('open', 'Opens to', 200, 20000, 7000, { unit: 'Hz', curve: 'log', help: 'How bright it is when fully open (softer notes open less far)' }),
      num('resonance', 'Resonance', 0, 15, 1), num('velocity', 'Velocity', 0, 1, 0.7, { help: 'How much harder playing is louder and brighter' }),
      num('level', 'Level', 0, 1, 0.8)],
    targets: { cutoff: { unit: 'cents', min: -9600, max: 9600 }, level: { min: -1, max: 1 } },
  },
  amp: {
    label: 'Amp', scope: 'voice', audioIn: true, audioOut: true,
    help: 'The note\'s loudness over time (attack, decay, sustain, release).',
    params: [time('attack', 'Attack', 0.005), time('decay', 'Decay', 0.3), num('sustain', 'Sustain', 0, 1, 0.7),
      time('release', 'Release', 0.3), num('velocity', 'Velocity', 0, 1, 0.6, { help: 'How much harder playing is louder' }),
      num('level', 'Level', 0, 1, 0.8), num('keytrack', 'Key → time', 0, 1, 0, { help: 'Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4' }), num('veltime', 'Velocity → time', -1, 1, 0, { help: 'Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse' })],
    targets: { level: { min: -1, max: 1 } },
  },
  env: {
    label: 'Envelope', scope: 'voice', modOut: true,
    help: 'A shape over time (0 to 1) to modulate anything, e.g. the filter cutoff.',
    params: [time('attack', 'Attack', 0.005), time('decay', 'Decay', 0.4), num('sustain', 'Sustain', 0, 1, 0.3), time('release', 'Release', 0.4),
      num('velocity', 'Velocity', 0, 1, 0, { help: 'How much harder playing makes the envelope bigger (e.g. a brighter filter sweep); 0 = always the same' }), num('keytrack', 'Key → time', 0, 1, 0, { help: 'Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4' }), num('veltime', 'Velocity → time', -1, 1, 0, { help: 'Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse' })],
    targets: {},
  },
  lfo: {
    label: 'LFO', scope: 'voice', modOut: true,
    help: 'A slow wave (-1 to 1) for vibrato, wobble and movement; random = a new random value each cycle (sample & hold); rise = from the bottom up each cycle, then back down at once (for pumping and ducking). Starts with each note.',
    params: [choice('wave', 'Wave', ['sine', 'triangle', 'square', 'saw', 'rise', 'random'], 'sine', { rebuild: true }), sync('each cycle'),
      num('rate', 'Rate', 0.01, 30, 5, { unit: 'Hz', curve: 'log', showIf: unsynced }),
      num('delay', 'Fade in', 0, 5, 0, { unit: 's' }), num('depth', 'Depth', 0, 1, 1),
      num('phase', 'Start at', 0, 1, 0, { rebuild: true, showIf: p => p.wave !== 'random', help: 'Where in its cycle the wave is when a note starts: 0 = the beginning, 0.5 = halfway through. Several LFOs at the same rate with different starts follow each other round' })],
    targets: { rate: { unit: 'Hz', min: -20, max: 20 }, depth: { min: -1, max: 1 } },
  },
  seq: {
    label: 'Step sequence', scope: 'voice', modOut: true,
    help: 'A row of up to 16 steps that plays round and round in time with the song, starting with each note: a melody (on an oscillator\'s pitch with an amount of 1200 cents, each unit of a step is a semitone), a rhythm (on a level) or a pattern for a filter. Each step is -12 to 12, a twelfth of the modulation\'s amount each.',
    params: seqParams(),
    targets: { depth: { min: -1, max: 1 } },
  },
  fmop: {
    label: 'FM operator', scope: 'voice', audioIn: true, audioOut: true,
    help: 'A sine at a ratio of the note\'s pitch, with its own envelope. Audio sent INTO it bends its frequency (FM): connect one operator into another for bells, electric pianos and basses.',
    params: [
      num('ratio', 'Ratio', 0.25, 16, 1, { curve: 'log', help: 'Its frequency as a multiple of the note\'s (whole numbers sound harmonic, others bell-like)' }),
      num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }),
      num('fm', 'FM depth', 0, 10, 1, { help: 'How strongly audio connected to its input bends it (roughly the FM index)' }),
      time('attack', 'Attack', 0.002), time('decay', 'Decay', 1), num('sustain', 'Sustain', 0, 1, 0.5), time('release', 'Release', 0.4),
      num('velocity', 'Velocity', 0, 1, 0.6), num('level', 'Level', 0, 1, 0.7), num('keytrack', 'Key → time', 0, 1, 0, { help: 'Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4' }), num('veltime', 'Velocity → time', -1, 1, 0, { help: 'Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse' }),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, level: { min: -1, max: 1 }, fm: { min: -10, max: 10 } },
  },
  vowel: {
    label: 'Vowel filter', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Makes the sound talk: three resonant peaks at the formants of a sung vowel. Sweep Vowel (0 = A, 1 = E, 2 = I, 3 = O, 4 = U) with an envelope, an LFO or the mod wheel for talkbox and robot voices. Works best on bright sounds (saws, pulses, noise).',
    params: [num('vowel', 'Vowel', 0, 4, 0, { step: 0.01, help: '0 = A, 1 = E, 2 = I, 3 = O, 4 = U, and everything between' }),
      num('resonance', 'Resonance', 2, 30, 10, { help: 'How sharp the peaks are: higher = more vocal, thinner' }),
      num('shift', 'Shift', -12, 12, 0, { unit: 'st', step: 0.5, help: 'Moves the formants: down = a bigger, deeper voice; up = a smaller one' }),
      num('mix', 'Mix', 0, 1, 1)],
    targets: { vowel: { min: -4, max: 4 }, mix: { min: -1, max: 1 } },
  },
  ring: {
    label: 'Ring mod', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Multiplies the sound by a sine at a ratio of the note\'s pitch: metallic, bell-like, robotic.',
    params: [num('ratio', 'Ratio', 0.25, 16, 2.5, { curve: 'log' }), num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }), num('mix', 'Mix', 0, 1, 0.7)],
    targets: { mix: { min: -1, max: 1 } },
  },
  resonator: {
    label: 'Resonator', scope: 'voice', audioIn: true, audioOut: true,
    help: 'A tuned object that rings when struck: a bar, a bell, a glass, a plate, a drum skin, a string or a tube. Strike hits it at the start of each note; whatever you send into it sets it ringing too (short, noisy sounds work best: a noise burst, a drum kit, a piano note), and it answers at its own pitch. Follows the keys, or stays on one note so drums and samples ring a fixed pitch.',
    params: [
      choice('shape', 'Shape', RES_SHAPES, 'bar', { rebuild: true, help: 'What rings: string and tube are harmonic (a tube has only the odd partials, hollow); bar, bell, glass, plate and drum have the uneven partials of those things' }),
      choice('tune', 'Pitch', ['keys', 'fixed'], 'keys', { help: 'Keys: it rings at the note you play. Fixed: always at the note below, whatever you play (for drum kits and samples)' }),
      num('note', 'Fixed note', 24, 108, 60, { step: 1, unit: 'note', showIf: p => p.tune === 'fixed' }),
      num('octave', 'Octave', -3, 3, 0, { step: 1 }),
      num('semi', 'Semitones', -12, 12, 0, { step: 1 }),
      num('strike', 'Strike', 0, 1, 0.5, { help: 'Strikes it at the start of every note, harder and brighter the harder you play, so it sounds with nothing connected: a mallet instrument by itself. 0 = only what you send in sets it ringing' }),
      num('decay', 'Decay', 0.05, 20, 2, { unit: 's', curve: 'log', help: 'How long its lowest partial rings' }),
      num('damping', 'Damping', 0, 1, 0.3, { help: 'How much sooner the higher partials die: 0 = all ring as long (glass, metal), 1 = the highs are gone at once (wood, skin)' }),
      num('bright', 'Brightness', 0, 1, 0.6, { help: 'How strongly the higher partials are set off' }),
      num('position', 'Position', 0.02, 0.5, 0.31, { help: 'Where it\'s struck: near the middle (0.5) every second partial is missing; near the end they all sound' }),
      num('spacing', 'Spacing', 0.5, 2, 1, { curve: 'log', help: 'Squeezes the partials together (below 1) or pulls them apart (above): 1 = the shape\'s own' }),
      num('release', 'Release', 0.02, 20, 1, { unit: 's', curve: 'log', help: 'How long it rings on after you let go (never longer than Decay)' }),
      num('width', 'Stereo width', 0, 1, 0.5, { help: 'Partials alternate left and right by this much' }),
      num('mix', 'Mix', 0, 1, 1, { help: '1 = only the ringing; lower lets the sound that struck it through too' }),
      num('level', 'Level', 0, 2, 0.8),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, mix: { min: -1, max: 1 }, level: { min: -2, max: 2 } },
  },
  drums: {
    label: 'Drum kit', scope: 'voice', audioOut: true,
    help: 'A kit of 16 drum pads on the standard drum notes (C1 kick, D1 snare, Eb1 clap, F#1 closed hat, Bb1 open hat, toms, cymbals), each its own little drum synth: edit them in the kit editor below. Tune, Decay and Tone here change every pad. For drum tracks; other notes play a short blip.',
    params: [num('tune', 'Tune', -12, 12, 0, { unit: 'st', step: 1 }), num('decay', 'Decay', 0.3, 3, 1, { unit: '×', curve: 'log' }),
      num('tone', 'Tone', 0, 1, 0.5, { help: 'Darker to brighter' }), num('level', 'Level', 0, 1, 0.8)],
    targets: {},
  },
  space: {
    label: '3D space', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Places each note around your head (binaural, for headphones). Spread scatters notes at random; Orbit circles them around you.',
    params: [num('azimuth', 'Direction', -180, 180, 0, { unit: '°', step: 1, help: '0 = in front, 90 = right, -90 = left, 180 = behind' }),
      num('elevation', 'Height', -60, 60, 0, { unit: '°', step: 1 }), num('distance', 'Distance', 0.5, 10, 1.5, { unit: 'm', curve: 'log' }),
      num('spread', 'Spread', 0, 180, 0, { unit: '°', step: 1, help: 'Each note goes somewhere at random within this many degrees of the direction' }),
      num('orbit', 'Orbit', 0, 2, 0, { unit: 'Hz', help: 'Circling speed (0 = still); set before playing' }),
      choice('orbits', 'Orbit starts', ['with each note', 'together'], 'with each note', { showIf: p => p.orbit > 0, help: 'With each note: every note starts in front of you. Together: all notes share one circle, so each starts wherever the circle has got to (short notes, like drums, land all round you)' })],
    targets: { x: { unit: 'm', min: -10, max: 10 } },
  },
  chorus: {
    label: 'Chorus', scope: 'global', audioIn: true, audioOut: true,
    help: 'Widens and thickens the sound.',
    params: [num('rate', 'Rate', 0.05, 5, 0.6, { unit: 'Hz', curve: 'log' }), num('depth', 'Depth', 0, 1, 0.5), num('mix', 'Mix', 0, 1, 0.4)],
    targets: { rate: { unit: 'Hz', min: -5, max: 5 }, depth: { min: -1, max: 1 }, mix: { min: -1, max: 1 } },
  },
  delay: {
    label: 'Delay', scope: 'global', audioIn: true, audioOut: true,
    help: 'Echoes. Ping-pong bounces them left and right; tape wobbles and darkens them like an old tape echo.',
    params: [choice('mode', 'Mode', ['normal', 'ping-pong', 'tape'], 'normal', { rebuild: true }),
      sync('the echo time'), num('time', 'Time', 0.01, 2, 0.35, { unit: 's', curve: 'log', showIf: unsynced }), num('feedback', 'Feedback', 0, 0.95, 0.35),
      num('tone', 'Tone', 500, 16000, 4500, { unit: 'Hz', curve: 'log', help: 'How bright the echoes are' }),
      num('wobble', 'Wobble', 0, 1, 0.3, { help: 'Tape speed wobble (tape mode)', showIf: p => p.mode === 'tape' }),
      num('mix', 'Mix', 0, 1, 0.25)],
    targets: { time: { unit: 's', min: -1, max: 1 }, feedback: { min: -0.9, max: 0.9 }, mix: { min: -1, max: 1 } },
  },
  soundboard: {
    label: 'Soundboard', scope: 'global', audioIn: true, audioOut: true,
    help: 'A piano\'s soundboard: the wooden board that turns the strings\' vibration into sound. Hundreds of resonances give strings the body, bloom and thud of a real instrument. Put it straight after String modules, before any reverb.',
    params: [choice('type', 'Board', ['grand', 'upright'], 'grand'),
      num('size', 'Ring', 0.25, 3, 1, { curve: 'log', help: 'How long the board\'s resonances ring (1 = a piano\'s, about 0.4 s for the lowest)' }),
      num('tone', 'Tone', 500, 8000, 2500, { unit: 'Hz', curve: 'log', help: 'Where the board starts to roll off the highs (12 dB/octave above it; 2500 Hz matched a measured grand)' }),
      num('width', 'Width', 0, 1, 0.7, { help: 'How differently the two sides hear the board: 0 = mono' }),
      num('mix', 'Mix', 0, 1, 1, { help: 'A real piano is all soundboard (1)' })],
    targets: { mix: { min: -1, max: 1 } },
  },
  resonance: {
    label: 'Pedal resonance', scope: 'global', audioIn: true, audioOut: true,
    help: 'The rest of a piano\'s strings, which ring along when the sustain pedal lifts their dampers: the shimmering halo of a pedalled piano. Only heard while the sustain pedal (or Caps Lock) is down, unless Strings ring is set to always. Put it after the strings, before the Soundboard, or straight after a Piano module.',
    params: [num('amount', 'Amount', 0, 1, 0.5, { help: 'How much the other strings pick up' }),
      num('ring', 'Ring', 0.25, 3, 1, { curve: 'log', help: 'How long they ring (1 = a grand\'s strings)' }),
      choice('open', 'Strings ring', ['with the pedal', 'always'], 'with the pedal', { help: 'Always: as if the sustain pedal were held down for good, so the other strings answer every note without it' }),
      num('direct', 'Direct sound', 0, 1, 1, { help: 'How much of the sound itself passes through beside the strings\' ringing: 0 = only the strings you didn\'t play' })],
    targets: {},
  },
  reverb: {
    label: 'Reverb', scope: 'global', audioIn: true, audioOut: true,
    help: 'A sense of space. Room and hall have early reflections; plate is dense and bright; ambience is short. File uses one of your recordings as the space (an impulse response).',
    params: [choice('type', 'Type', ['room', 'hall', 'plate', 'ambience', 'file'], 'hall'),
      file('file', 'Impulse', { help: 'A recording of a space or a reverb (a WAV in data/audio/)', showIf: p => p.type === 'file' }),
      num('size', 'Decay', 0.2, 10, 2.5, { unit: 's', curve: 'log', help: 'How long it takes to fade away', showIf: p => p.type !== 'file' }),
      num('predelay', 'Pre-delay', 0, 200, 20, { unit: 'ms', step: 1, help: 'A gap before the reverb starts: keeps the dry sound clear' }),
      num('damping', 'Damping', 0, 1, 0.5, { help: 'How much faster the highs die away than the lows (soft rooms: more)', showIf: p => p.type !== 'file' }),
      num('mix', 'Mix', 0, 1, 0.25)],
    targets: { mix: { min: -1, max: 1 } },
  },
  shimmer: {
    label: 'Shimmer', scope: 'global', audioIn: true, audioOut: true,
    help: 'A reverb that blooms upward: its tail is pitched up (an octave, a fifth or two octaves) and fed back in, so each pass rings higher. The classic ambient wash.',
    params: [num('size', 'Decay', 0.5, 12, 5, { unit: 's', curve: 'log', help: 'How long the reverb takes to fade' }),
      choice('interval', 'Shift', ['octave', 'fifth', '2 octaves'], 'octave', { rebuild: true, help: 'How far each pass of the tail is pitched up' }),
      num('shimmer', 'Shimmer', 0, 0.9, 0.5, { help: 'How much of the pitched-up tail is fed back: more = a brighter, longer bloom' }),
      num('tone', 'Tone', 1000, 16000, 6000, { unit: 'Hz', curve: 'log', help: 'How bright the shimmer is (a low-pass in the loop)' }),
      num('damping', 'Damping', 0, 1, 0.4, { help: 'How much faster the reverb\'s highs die away' }),
      num('mix', 'Mix', 0, 1, 0.35)],
    targets: { mix: { min: -1, max: 1 }, shimmer: { min: -0.9, max: 0.9 } },
  },
  phaser: {
    label: 'Phaser', scope: 'global', audioIn: true, audioOut: true,
    help: 'A sweeping, swirling notch sound (think classic electric pianos and guitars).',
    params: [num('rate', 'Rate', 0.02, 8, 0.4, { unit: 'Hz', curve: 'log' }), num('depth', 'Depth', 0, 1, 0.7),
      num('feedback', 'Feedback', 0, 0.9, 0.4), num('mix', 'Mix', 0, 1, 0.5)],
    targets: { rate: { unit: 'Hz', min: -5, max: 5 }, depth: { min: -1, max: 1 }, feedback: { min: -0.9, max: 0.9 } },
  },
  flanger: {
    label: 'Flanger', scope: 'global', audioIn: true, audioOut: true,
    help: 'A jet-plane sweep from a very short, moving delay.',
    params: [num('rate', 'Rate', 0.02, 5, 0.25, { unit: 'Hz', curve: 'log' }), num('depth', 'Depth', 0, 1, 0.6),
      num('feedback', 'Feedback', -0.9, 0.9, 0.5), num('mix', 'Mix', 0, 1, 0.5)],
    targets: { rate: { unit: 'Hz', min: -5, max: 5 }, depth: { min: -1, max: 1 }, feedback: { min: -0.9, max: 0.9 } },
  },
  tremolo: {
    label: 'Tremolo', scope: 'global', audioIn: true, audioOut: true,
    help: 'Pulses the volume up and down, or moves the sound left and right (Pan).',
    params: [sync('each pulse'), num('rate', 'Rate', 0.1, 20, 5, { unit: 'Hz', curve: 'log', showIf: unsynced }), num('depth', 'Depth', 0, 1, 0.5),
      num('pan', 'Pan', 0, 1, 0, { help: '0 = volume (tremolo), 1 = left and right (auto-pan)' })],
    targets: { rate: { unit: 'Hz', min: -20, max: 20 } },
  },
  eq: {
    label: 'EQ', scope: 'global', audioIn: true, audioOut: true,
    help: 'Tone shaping: more or less bass, middle and treble.',
    params: [num('low', 'Bass', -15, 15, 0, { unit: 'dB', step: 0.5 }), num('mid', 'Middle', -15, 15, 0, { unit: 'dB', step: 0.5 }),
      num('midfreq', 'Middle at', 200, 5000, 1000, { unit: 'Hz', curve: 'log' }), num('high', 'Treble', -15, 15, 0, { unit: 'dB', step: 0.5 })],
    targets: { low: { unit: 'dB', min: -24, max: 24 }, mid: { unit: 'dB', min: -24, max: 24 }, high: { unit: 'dB', min: -24, max: 24 } },
  },
  compressor: {
    label: 'Compressor', scope: 'global', audioIn: true, audioOut: true,
    help: 'Evens out the level: loud parts are turned down, so the whole sound can be louder and punchier.',
    params: [num('threshold', 'Threshold', -60, 0, -20, { unit: 'dB', step: 1 }), num('ratio', 'Ratio', 1, 20, 4, { unit: ':1', curve: 'log' }),
      num('attack', 'Attack', 0.001, 0.2, 0.01, { unit: 's', curve: 'log' }), num('release', 'Release', 0.02, 1, 0.2, { unit: 's', curve: 'log' }),
      num('gain', 'Make-up', -12, 24, 6, { unit: 'dB', step: 0.5, help: 'Level after compressing. The compressor already adds some make-up of its own (more the harder it works), so on a whole mix this is often below 0' })],
    targets: { threshold: { unit: 'dB', min: -60, max: 60 } },
  },
  shaper: {
    label: 'Distortion', scope: 'global', audioIn: true, audioOut: true,
    help: 'Bends the wave: soft is warm saturation, hard clips it flat, fold folds it back on itself (metallic, buzzy), tube is lopsided and warm, rectify flips the bottom half up (an octave-up fuzz).',
    params: [choice('curve', 'Curve', ['soft', 'hard', 'fold', 'tube', 'rectify'], 'soft'), num('drive', 'Drive', 1, 40, 4, { curve: 'log' }),
      num('tone', 'Tone', 500, 16000, 8000, { unit: 'Hz', curve: 'log', help: 'A low-pass after the distortion: lower is darker' }),
      num('mix', 'Mix', 0, 1, 1), num('level', 'Level', 0, 1.5, 0.6)],
    targets: { tone: { unit: 'Hz', min: -12000, max: 12000 }, level: { min: -1.5, max: 1.5 } },
  },
  crusher: {
    label: 'Bitcrusher', scope: 'global', audioIn: true, audioOut: true,
    help: 'Lo-fi: fewer bits makes it grainy and noisy, downsampling makes it gritty and adds metallic whistles (like old samplers and games).',
    params: [num('bits', 'Bits', 1, 16, 6, { step: 1 }), num('hold', 'Downsample', 1, 40, 4, { step: 1, unit: '×', help: 'Each sample is held for this many: 4× = a quarter of the sample rate' }),
      num('mix', 'Mix', 0, 1, 1)],
    targets: { bits: { min: -15, max: 15 }, hold: { min: -39, max: 39 } },
  },
  stutter: {
    label: 'Stutter', scope: 'global', audioIn: true, audioOut: true,
    help: 'Every so often repeats the slice that just played a few times, like a DJ\'s beat-repeat or a glitchy edit. Size is the slice length (0.125 s = a 16th at 120 BPM).',
    params: [num('size', 'Size', 0.03, 0.5, 0.125, { unit: 's', curve: 'log' }), num('chance', 'Chance', 0, 1, 0.25, { help: 'How often a slice is repeated' }),
      num('repeats', 'Repeats', 1, 8, 3, { step: 1 }), num('mix', 'Mix', 0, 1, 1)],
    targets: { chance: { min: -1, max: 1 } },
  },
  freeze: {
    label: 'Freeze', scope: 'global', audioIn: true, audioOut: true,
    help: 'Catches the last moment of sound and holds it as an endless drone: click Frozen while something plays, Listen to let the sound through again.',
    params: [choice('state', 'State', ['listen', 'frozen'], 'listen'), num('size', 'Size', 0.05, 2, 0.4, { unit: 's', curve: 'log', help: 'How much of the sound is caught (set before freezing)' }),
      num('mix', 'Mix', 0, 1, 1)],
    targets: { frozen: { min: 0, max: 1 } },
  },
  grains: {
    label: 'Grain delay', scope: 'global', audioIn: true, audioOut: true,
    help: 'Turns whatever is playing into a cloud: it keeps the last few seconds and replays them as short overlapping grains, each from a little further back, at its own pitch, forwards or backwards. Feedback sends the grains round again (with Pitch, each pass climbs or falls). Hold stops listening and keeps the cloud going on what it has.',
    params: [
      sync('the delay'), num('time', 'Delay', 0.02, 2, 0.25, { unit: 's', curve: 'log', showIf: unsynced, help: 'How far back the grains are taken from' }),
      num('scatter', 'Scatter', 0, 1, 0.3, { help: 'How much further back, at random, each grain may come from (1 = anywhere in the last 2 s more): 0 keeps the rhythm, 1 smears it' }),
      num('size', 'Grain size', 0.01, 0.5, 0.09, { unit: 's', curve: 'log' }),
      num('density', 'Density', 1, 80, 20, { unit: '/s', curve: 'log', help: 'Grains per second' }),
      num('pitch', 'Pitch', -24, 24, 0, { unit: 'st', step: 1, help: 'Every grain shifted by this much' }),
      num('jitter', 'Pitch spread', 0, 1200, 0, { unit: 'cents', step: 1, help: 'Each grain\'s pitch varies at random by up to this much' }),
      num('reverse', 'Reverse', 0, 1, 0, { help: 'How many of the grains play backwards' }),
      num('feedback', 'Feedback', 0, 0.9, 0.3, { help: 'How much of the cloud goes back in to be grained again' }),
      num('width', 'Stereo width', 0, 1, 0.8),
      choice('hold', 'Hold', ['off', 'on'], 'off', { help: 'On: stops taking in new sound and keeps making grains from what it has' }),
      num('mix', 'Mix', 0, 1, 0.5)],
    targets: { time: { unit: 's', min: -2, max: 2 }, pitch: { unit: 'st', min: -24, max: 24 }, density: { unit: '/s', min: -80, max: 80 }, feedback: { min: -0.9, max: 0.9 }, hold: { min: 0, max: 1 }, mix: { min: -1, max: 1 } },
  },
  spectral: {
    label: 'Spectral blur', scope: 'global', audioIn: true, audioOut: true,
    help: 'Takes the sound apart into its frequencies and lets each one fade slowly, so notes smear into a wash that keeps their pitches but loses their edges. Frozen holds the wash as it is, as a steady drone with no loop in it, for as long as you like.',
    params: [choice('state', 'State', ['listen', 'frozen'], 'listen', { help: 'Frozen: stops listening and holds what it has' }),
      num('blur', 'Blur', 0.05, 30, 2, { unit: 's', curve: 'log', help: 'How long each frequency takes to fade away' }),
      num('soften', 'Soften attacks', 0, 1, 0.3, { help: '0 = new sounds appear at once; higher = they swell in, and short sounds (drum hits) hardly register' }),
      num('mix', 'Mix', 0, 1, 0.6)],
    targets: { frozen: { min: 0, max: 1 }, blur: { unit: 's', min: -30, max: 30 }, mix: { min: -1, max: 1 } },
  },
  feedback: {
    label: 'Feedback', scope: 'global', audioIn: true, audioOut: true,
    help: 'Sends sound backwards: connect a later effect into it, and connect it to an earlier effect, and what comes out of the chain goes round again (through every effect in between, each time). It is the one module allowed to make a loop. Low amounts thicken and lengthen; near 1 and above, the loop can sing by itself and carry on after you stop, until you turn Amount down or press Silence.',
    params: [num('amount', 'Amount', 0, 1.2, 0.4, { help: 'How much goes round again. What the loop does also depends on the effects in it: a reverb or resonant filter adds its own gain' }),
      choice('tune', 'Pitch', ['free', 'follows keys', 'fixed note'], 'free', { rebuild: true, help: 'Free: the loop sings wherever the effects in it happen to ring. Follows keys: it is tuned to the last note played, so the feedback sings that note. Fixed note: always the same one' }),
      num('note', 'Note', 24, 96, 57, { step: 1, showIf: p => p.tune === 'fixed note', help: 'As a key number: 60 = middle C, 57 = the A below' }),
      num('interval', 'Interval', -24, 24, 0, { unit: 'st', step: 1, showIf: p => p.tune !== 'free', help: 'The feedback sings this far above or below the note: 12 = an octave up, 7 = a fifth, 19 = an octave and a fifth (what a guitar amp tends to do)' }),
      num('focus', 'Focus', 0, 1, 0.7, { showIf: p => p.tune !== 'free', help: 'How firmly the loop is held to that pitch: low = it may jump to another harmonic; high = one pure note' }),
      sync('the delay', { showIf: p => p.tune === 'free' }), num('time', 'Delay', 0.006, 1, 0.006, { unit: 's', curve: 'log', showIf: p => p.tune === 'free' && unsynced(p), help: 'How long before it comes round: very short = a ringing, metallic tone (6 ms rings at 167 Hz and its multiples; it can\'t be shorter); longer = repeats' }),
      num('tone', 'Tone', 200, 16000, 6000, { unit: 'Hz', curve: 'log', help: 'A low-pass in the loop: each pass is a little duller' }),
      num('lowcut', 'Low cut', 20, 2000, 60, { unit: 'Hz', curve: 'log', help: 'A high-pass in the loop: stops the lows building up' })],
    targets: { amount: { min: -1.2, max: 1.2 }, time: { unit: 's', min: -0.2, max: 0.2 }, tone: { unit: 'cents', min: -4800, max: 4800 }, lowcut: { unit: 'cents', min: -4800, max: 4800 } },
  },
  scanner: {
    label: 'Organ vibrato', scope: 'global', audioIn: true, audioOut: true,
    help: 'The tonewheel organ\'s scanner vibrato and chorus: a short delay line swept up and back about seven times a second. V1–V3 = vibrato, more each step; C1–C3 = the same mixed with the dry sound (the chorus jazz players leave on). Put it straight after the Drawbar organ, before the Rotary.',
    params: [choice('mode', 'Mode', ['V1', 'V2', 'V3', 'C1', 'C2', 'C3'], 'C3')],
    targets: {},
  },
  rotary: {
    label: 'Rotary', scope: 'global', audioIn: true, audioOut: true,
    help: 'A rotating speaker cabinet (the organ\'s Leslie): a spinning horn for the highs and a drum for the lows, swirling the sound around. Slow (chorale) or fast (tremolo); it speeds up and slows down gradually (slowing takes longer), the horn quicker than the drum. Mod wheel up switches to fast.',
    params: [choice('speed', 'Speed', ['slow', 'fast'], 'slow'), choice('wheel', 'Mod wheel', ['switches speed', 'off'], 'switches speed'),
      num('inertia', 'Inertia', 0.2, 4, 1, { unit: 's', curve: 'log', help: 'How long the horn takes to spin up (it coasts down in 1.5× that; the drum takes 4.5× to spin up and 6.5× to slow down)' }),
      num('depth', 'Depth', 0, 1, 0.7), num('balance', 'Horn / drum', 0, 1, 0.5, { help: '0 = all drum (lows), 1 = all horn (highs)' }),
      num('drive', 'Drive', 0, 1, 0.15, { help: 'The cabinet\'s amp: 0 = clean, a little rounds off loud chords, up to 1 = overdriven' }), num('mix', 'Mix', 0, 1, 1)],
    targets: { speed: { min: -1, max: 1 } },
  },
  glfo: {
    label: 'Global LFO', scope: 'global', modOut: true,
    help: 'One LFO for the whole sound (not one per note), for moving effects: sweep a delay\'s mix, a phaser\'s rate, a bitcrusher\'s bits… Drag from its dot to an effect\'s setting.',
    params: [choice('wave', 'Wave', ['sine', 'triangle', 'square', 'saw'], 'sine'), sync('each cycle'), num('rate', 'Rate', 0.02, 20, 0.5, { unit: 'Hz', curve: 'log', showIf: unsynced }), num('depth', 'Depth', 0, 1, 1),
      num('phase', 'Start at', 0, 1, 0, { rebuild: true, help: 'Where in its cycle it starts (0.5 = halfway). Global LFOs all start together, so two at the same rate with different starts stay that far apart: three at 0, 0.33 and 0.67 take turns' })],
    targets: { rate: { unit: 'Hz', min: -10, max: 10 }, depth: { min: -1, max: 1 } },
  },
  genv: {
    label: 'Global envelope', scope: 'global', modOut: true,
    help: 'One envelope for the whole sound, for moving effects: it rises and falls again every time a note is played (any note). Drag from its dot to an effect\'s setting; give several different times and they move out of step.',
    params: [num('attack', 'Attack', 0.001, 10, 0.01, { unit: 's', curve: 'log' }), num('decay', 'Decay', 0.01, 20, 0.6, { unit: 's', curve: 'log', help: 'How long it takes to fall back' }), num('depth', 'Depth', 0, 1, 1)],
    targets: { depth: { min: -1, max: 1 } },
  },
  gseq: {
    label: 'Global step sequence', scope: 'global', modOut: true,
    help: 'A step sequence for the whole sound (not one per note), for moving effects in a pattern: a bitcrusher\'s bits, a delay\'s mix, a grain delay\'s pitch… It keeps running, so it isn\'t restarted by notes. Each step is -12 to 12, a twelfth of the modulation\'s amount each.',
    params: seqParams(),
    targets: { depth: { min: -1, max: 1 } },
  },
  rack: {
    label: 'Effect rack', scope: 'global', audioIn: true, audioOut: true,
    help: 'A chain of effects you saved as a rack, as one module: its effects run in order, then Mix blends the result with the dry sound. Edit them in the card; Unpack turns them back into separate modules.',
    params: [num('mix', 'Mix', 0, 1, 1), num('level', 'Level', 0, 2, 1)],
    targets: {},
  },
};
// The effects a rack can hold: every global effect but a rack and Feedback (which needs the diagram's connections).
export const RACK_EFFECTS = Object.keys(MODULES).filter(t => MODULES[t].scope === 'global' && t !== 'rack' && t !== 'feedback' && !MODULES[t].modOut);
export const MAX_RACK = 8;
// A rack's contents: { name, modules: [{ type, params, off? }] } (effects in signal order).
export function cleanRack(raw) {
  const modules = (Array.isArray(raw?.modules) ? raw.modules : []).filter(x => RACK_EFFECTS.includes(x?.type)).slice(0, MAX_RACK)
    .map(x => ({ type: x.type, params: Object.fromEntries(MODULES[x.type].params.map(p => [p.key, cleanValue(p, x.params?.[p.key] ?? p.def)])), ...(x.off ? { off: true } : {}) }));
  return { name: String(raw?.name || 'Rack').trim().slice(0, 40) || 'Rack', modules };
}

// A saved rack (a patch with kind 'rack') as a rack's contents: its effects in the order they're chained.
export function rackOf(p) {
  const n = normalizePatch(p).patch, order = [];
  let at = n.audio.find(c => !n.audio.some(x => x.to === c.from))?.from;
  while (at && !order.includes(at)) { order.push(at); at = n.audio.find(c => c.from === at)?.to; }
  const mods = [...order.map(id => n.modules.find(m => m.id === id)).filter(Boolean), ...n.modules.filter(m => !order.includes(m.id))];
  return cleanRack({ name: n.name, modules: mods });
}

// The settings a module shows (some only matter in one mode, like a pulse wave's width).
export const visibleParams = m => MODULES[m.type].params.filter(p => !p.showIf || p.showIf(m.params) );

// Modulation sources that aren't modules: how hard the key was played, and the mod wheel (CC 1;
// the MPK mini's joystick pushed up).
export const SOURCES = { vel: { label: 'Velocity', scope: 'voice' }, wheel: { label: 'Mod wheel', scope: 'global' } };

export const paramOf = (type, key) => MODULES[type]?.params.find(p => p.key === key) || null;

// The setting a modulation dropped on a module most likely means (marked in the patch diagram).
const DEFAULT_TARGET = { sampler: 'pitch', osc: 'pitch', noise: 'level', filter: 'cutoff', amp: 'level', lfo: 'depth', fmop: 'fm', ring: 'mix', space: 'x', resonator: 'pitch', grains: 'mix', lpg: 'cutoff', spectral: 'mix', feedback: 'amount' };
export const defaultTarget = type => (MODULES[type]?.targets[DEFAULT_TARGET[type]] ? DEFAULT_TARGET[type] : Object.keys(MODULES[type]?.targets || {})[0] || null);
// What a bypassed module does: effects and shapers pass the sound through; sources and
// modulators go quiet.
export const isSource = type => ['osc', 'noise', 'fmop', 'drums', 'sampler', 'granular', 'string', 'piano', 'organ'].includes(type);

function cleanValue(spec, v) {
  if (spec.kind === 'choice') return spec.choices.includes(String(v)) ? String(v) : spec.def;
  if (spec.kind === 'file') return typeof v === 'string' ? v.slice(0, 200) : '';
  const n = Number(v);
  if (!Number.isFinite(n)) return spec.def;
  const c = Math.min(spec.max, Math.max(spec.min, n));
  return spec.step ? Math.round(c / spec.step) * spec.step : c;
}

// A multi-sample Sampler's zones: each a recording played on the keys lo–hi, at its own pitch on
// `root`, with its own loop (fractions of the recording; 0/0 = use the module's). Sorted by key.
export function cleanZones(raw) {
  const note = (v, d) => (Number.isInteger(+v) && +v >= 0 && +v <= 127 ? +v : d);
  const frac = v => Math.min(1, Math.max(0, Number(v) || 0));
  return raw.filter(z => z && typeof z.file === 'string' && z.file).slice(0, 64).map(z => {
    const root = note(z.root, 60), lo = note(z.lo, root), hi = Math.max(lo, note(z.hi, root));
    return { file: z.file.slice(0, 200), root, lo, hi, loopStart: frac(z.loopStart), loopEnd: frac(z.loopEnd) };
  }).sort((a, b) => a.lo - b.lo);
}
// The zone that plays a note: the one covering it, else the nearest.
export const zoneFor = (zones, note) => zones.find(z => note >= z.lo && note <= z.hi)
  || zones.reduce((best, z) => (Math.abs(z.root - note) < Math.abs(best.root - note) ? z : best), zones[0]);

export function defaultParams(type) {
  return Object.fromEntries(MODULES[type].params.map(p => [p.key, p.def]));
}

// A new module id like "osc2", unused in the patch.
export function newId(patch, type) {
  for (let n = 1; ; n++) if (!patch.modules.some(m => m.id === `${type}${n}`)) return `${type}${n}`;
}

// Checks and repairs a patch from a file, the page or the AI: unknown modules and broken
// connections are dropped, values clamped, missing settings filled in. Throws only if it isn't a
// patch at all. Problems found are listed in `notes` (returned beside the patch, never saved).
// `nested`: a sound inside a drum pad, whose own pads can't hold sounds (no endless nesting).
export function normalizePatch(raw, { nested = false } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.modules)) throw new Error('not a Lab instrument');
  const notes = [];
  const modules = [];
  for (const m of raw.modules) {
    const spec = MODULES[m?.type];
    if (!spec) { notes.push(`Unknown module type "${m?.type}" left out.`); continue; }
    let id = typeof m.id === 'string' && /^[a-z][a-z0-9_]{0,19}$/i.test(m.id) ? m.id : '';
    if (!id || id === 'out' || SOURCES[id] || modules.some(x => x.id === id)) id = newId({ modules }, m.type);
    const params = {};
    const given = m.type === 'string' && m.params && m.params.highs == null && m.params.damping != null
      ? { ...m.params, highs: (+m.params.decay || 3) / (1 + 30 * (+m.params.damping || 0)) } // saved before Highs replaced Damping: the same ring at 2 kHz
      : m.params;
    for (const p of spec.params) params[p.key] = cleanValue(p, given?.[p.key] ?? p.def);
    modules.push({ id, type: m.type, params, ...(m.type === 'drums' ? { pads: cleanPads(m.pads, nested ? null : p => normalizePatch(p, { nested: true }).patch) } : {}),
      ...(m.type === 'rack' ? { rack: cleanRack(m.rack) } : {}),
      ...(m.type === 'sampler' && Array.isArray(m.zones) && m.zones.length ? { zones: cleanZones(m.zones) } : {}), ...(m.off ? { off: true } : {}) });
    if (modules.length >= MAX_MODULES) break;
  }
  const byId = new Map(modules.map(m => [m.id, m]));

  // Audio: from a module with an output to one with an input (or 'out'); voice -> global is fine,
  // global -> voice isn't; no loops (Web Audio can't run them without a delay inside).
  const audio = [];
  // A Feedback module's own output is the exception: it goes back to an earlier effect (it has a
  // delay inside), so its connections aren't followed when looking for loops.
  const loops = id => byId.get(id)?.type === 'feedback';
  const reaches = (from, to) => from === to || audio.some(c => c.from === from && !loops(c.from) && reaches(c.to, to));
  for (const c of Array.isArray(raw.audio) ? raw.audio : []) {
    const a = byId.get(c?.from), b = c?.to === 'out' ? 'out' : byId.get(c?.to);
    const ok = a && b && MODULES[a.type].audioOut && (b === 'out' || (MODULES[b.type].audioIn && b !== a
      && !(MODULES[a.type].scope === 'global' && MODULES[b.type].scope === 'voice')));
    const back = a?.type === 'feedback'; // goes to an effect only (never straight to the output), loop or not
    if (!ok || (back && b === 'out') || audio.some(x => x.from === c.from && x.to === c.to) || (b !== 'out' && !back && reaches(b.id, a.id))) {
      notes.push(`Audio connection ${c?.from} → ${c?.to} left out.`);
      continue;
    }
    audio.push({ from: a.id, to: b === 'out' ? 'out' : b.id });
  }

  // Modulation: from an env, an lfo or a built-in source to a voice module's modulatable setting.
  const mod = [];
  for (const c of Array.isArray(raw.mod) ? raw.mod : []) {
    const src = SOURCES[c?.from] ? c.from : byId.get(c?.from)?.type && MODULES[byId.get(c.from).type].modOut ? c.from : null;
    const [tid, tkey] = String(c?.to ?? '').split('.');
    const t = byId.get(tid), target = t && MODULES[t.type].targets[tkey];
    // An effect (one for all notes) can only be moved by something global: the wheel or a Global LFO.
    const srcScope = SOURCES[src]?.scope || (src && MODULES[byId.get(src).type].scope);
    const crossed = t && MODULES[t.type].scope === 'global' && srcScope !== 'global';
    if (!src || !target || src === tid || crossed || mod.some(x => x.from === src && x.to === c.to)) {
      notes.push(`Modulation ${c?.from} → ${c?.to} left out.`);
      continue;
    }
    const amount = Number.isFinite(Number(c.amount)) ? Math.min(target.max, Math.max(target.min, Number(c.amount))) : 0;
    mod.push({ from: src, to: `${tid}.${tkey}`, amount });
  }

  const cc = {};
  for (const [k, v] of Object.entries(raw.cc && typeof raw.cc === 'object' ? raw.cc : {})) {
    const n = Number(k), [id, key] = String(v).split('.');
    if (Number.isInteger(n) && n >= 0 && n <= 119 && byId.has(id) && paramOf(byId.get(id).type, key)?.kind === 'num') cc[n] = `${id}.${key}`;
  }
  const macros = cleanMacros(raw.macros, byId);
  const clampN = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const patch = {
    format: FORMAT, version: VERSION,
    name: String(raw.name ?? 'Untitled').trim().slice(0, 40) || 'Untitled',
    ...(typeof raw.type === 'string' && raw.type.trim() ? { type: raw.type.trim().slice(0, 24) } : {}),
    ...(raw.kind === 'rack' ? { kind: 'rack' } : {}), // a saved effect rack, not a sound
    ...(typeof raw.about === 'string' && raw.about.trim() ? { about: raw.about.trim().slice(0, 400) } : {}), // a line about the sound (how to play it)
    voices: Math.round(clampN(raw.voices, 1, MAX_VOICES, 8)),
    // How notes overlap: poly (chords), mono (one note; each restarts the envelopes) or legato (one
    // note; notes played while another is held slide to it without restarting). Glide: seconds a
    // mono or legato note takes to slide to the next pitch.
    ...(PLAY_MODES.includes(raw.play) && raw.play !== 'poly' ? { play: raw.play } : {}),
    ...(clampN(raw.glide, 0, 2, 0) > 0 ? { glide: clampN(raw.glide, 0, 2, 0) } : {}),
    ...(cleanArp(raw.arp) ? { arp: cleanArp(raw.arp) } : {}),
    volume: clampN(raw.volume, 0, 1, 0.8),
    modules, audio, mod, cc,
    ...(macros ? { macros } : {}),
  };
  if (!audio.some(c => c.to === 'out')) notes.push('Nothing is connected to the output, so it makes no sound.');
  return { patch, notes };
}

export const cleanPatch = raw => normalizePatch(raw).patch;
// Saved instruments that aren't sounds: effect racks (kind 'rack') and collections ('collection',
// lab/sounds.js). Lists of sounds use isSoundFile.
export const isSoundFile = p => !p?.kind;
export const copyPatch = p => JSON.parse(JSON.stringify(p));

// A modulation amount as text ("+1.0 oct", "+25 c", "+0.30"), for a target of a module type.
export function formatAmount(type, key, v) {
  const t = MODULES[type]?.targets[key];
  if (t?.unit === 'cents') return Math.abs(v) >= 1200 ? `${v > 0 ? '+' : ''}${(v / 1200).toFixed(1)} oct` : `${v > 0 ? '+' : ''}${Math.round(v)} c`;
  if (t?.unit === 'Hz') return `${v > 0 ? '+' : ''}${v.toFixed(1)} Hz`;
  if (t?.unit === 'm') return `${v > 0 ? '+' : ''}${v.toFixed(1)} m`;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
}

// A setting's value as text, for the controls.
export function formatValue(spec, v) {
  if (spec.kind === 'choice' || spec.kind === 'file') return v;
  if (spec.unit === 'Hz') return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${v >= 100 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} Hz`;
  if (spec.unit === 's') return v >= 1 ? `${v.toFixed(2)} s` : `${Math.round(v * 1000)} ms`;
  if (spec.unit === 'cents') return `${v > 0 ? '+' : ''}${Math.round(v)} c`;
  const sign = v > 0 && spec.min < 0 ? '+' : '';
  if (spec.unit === '×') return `×${v.toFixed(2)}`;
  if (spec.unit === '°') return `${sign}${Math.round(v)}°`;
  if (spec.unit === 'dB') return `${sign}${v.toFixed(1)} dB`;
  if (spec.unit === 'st') return `${sign}${+v.toFixed(1)} st`;
  if (spec.unit === 'note') return `${['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][v % 12]}${Math.floor(v / 12) - 1}`;
  if (spec.unit === ':1') return `${v.toFixed(1)}:1`;
  if (spec.unit === '/s') return `${v < 10 ? v.toFixed(1) : Math.round(v)} /s`;
  const unit = spec.unit ? ` ${spec.unit}` : '';
  if (spec.step === 1) return `${sign}${v}${unit}`;
  return `${v.toFixed(2)}${unit}`;
}

// A slider position (0-1) and a value, both ways; log settings get a log slider.
export const toSlider = (spec, v) => (spec.curve === 'log'
  ? Math.log(v / spec.min) / Math.log(spec.max / spec.min) : (v - spec.min) / (spec.max - spec.min));
export const fromSlider = (spec, x) => cleanValue(spec, spec.curve === 'log'
  ? spec.min * (spec.max / spec.min) ** x : spec.min + x * (spec.max - spec.min));

// ---- macros: Tone, Mood and Shape ----
//
// Three knobs every sound has, so a controller's knobs can be set up once (core/knobs.js) and do
// something sensible on whatever sound is playing. A macro moves up to four settings, each between
// its own low and high value:
//
//   patch.macros = { tone: [{ to: '<id>.<param>', lo, hi }], mood: [...], shape: [...] }
//
// A macro the patch doesn't define is automatic (autoMacros): Tone = brightness (the filter's
// cutoff two octaves either way, a piano's hammer, FM depth…), Mood = how much of its reverb or
// other space, Shape = how slowly it starts (or, where there's no attack to speak of, how long it
// rings or how far out of tune). A macro's position isn't stored: it is wherever its first
// setting is between low and high, so it is always true to the sound.
export const MACROS = [['tone', 'Tone'], ['mood', 'Mood'], ['shape', 'Shape']];
export const MAX_MACRO_TARGETS = 4;
const macroSpec = (byId, to) => { const [id, key] = String(to).split('.'), m = byId.get(id), spec = m && paramOf(m.type, key); return spec?.kind === 'num' && !spec.rebuild ? { m, spec } : null; };

function cleanMacros(raw, byId) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [name] of MACROS) {
    if (!Array.isArray(raw[name])) continue;
    const list = [];
    for (const t of raw[name]) {
      const f = macroSpec(byId, t?.to);
      if (!f || list.length >= MAX_MACRO_TARGETS || list.some(x => x.to === t.to)) continue;
      const v = x => (Number.isFinite(Number(x)) ? Math.min(f.spec.max, Math.max(f.spec.min, Number(x))) : null);
      const lo = v(t.lo), hi = v(t.hi);
      if (lo === null || hi === null || lo === hi) continue;
      list.push({ to: t.to, lo, hi });
    }
    out[name] = list;
  }
  return Object.keys(out).length ? out : null;
}

// Ranges don't depend on where the settings are now, so an automatic macro stays the same macro
// as it's turned.
export function autoMacros(patch) {
  const on = patch.modules.filter(m => !m.off), all = type => on.filter(m => m.type === type);
  const t = (m, key, lo, hi) => { const spec = paramOf(m.type, key), c = (v, d) => Math.min(spec.max, Math.max(spec.min, v ?? d)); return { to: `${m.id}.${key}`, lo: c(lo, spec.min), hi: c(hi, spec.max) }; };
  const first = (...tries) => { for (const [type, make] of tries) { const ms = all(type).flatMap(make).filter(Boolean); if (ms.length) return ms.slice(0, MAX_MACRO_TARGETS); } return []; };
  // An FM operator is a carrier when it doesn't feed another operator.
  const carrier = m => !patch.audio.some(c => c.from === m.id && on.some(x => x.id === c.to && x.type === 'fmop'));
  const fed = m => patch.audio.some(c => c.to === m.id && on.some(x => x.id === c.from && x.type === 'fmop')); // another operator modulates it
  return {
    // Brightness, wherever the sound keeps it; failing that, what colours it most.
    tone: first(['filter', m => (m.params.type === 'lowpass' ? t(m, 'cutoff', 60, 18000) : null)], ['piano', m => t(m, 'hardness', 0.2, 1)], ['string', m => t(m, 'brightness')],
      ['lpg', m => t(m, 'open')], ['fmop', m => (fed(m) ? t(m, 'fm', 0, 6) : null)], ['resonator', m => t(m, 'bright')], ['drums', m => t(m, 'tone')],
      ['filter', m => t(m, 'cutoff', 60, 18000)], ['vowel', m => t(m, 'vowel')], ['organ', m => [t(m, 'bar7'), t(m, 'bar8'), t(m, 'bar9')]],
      ['shaper', m => t(m, 'drive', 1, 20)], ['drive', m => t(m, 'amount')], ['eq', m => t(m, 'high', -12, 12)], ['crusher', m => t(m, 'bits', 16, 3)], ['ring', m => t(m, 'mix')],
      ['delay', m => t(m, 'tone')], ['shimmer', m => t(m, 'tone')], ['reverb', m => t(m, 'damping', 1, 0)]),
    // Space: how much of its reverb or other effect; a dry sound gets its most characterful setting.
    mood: first(...['reverb', 'shimmer', 'delay', 'spectral', 'grains', 'chorus', 'phaser', 'flanger', 'soundboard'].map(type => [type, m => t(m, 'mix', 0, type === 'delay' ? 0.6 : 0.8)]),
      ['tremolo', m => t(m, 'depth')], ['filter', m => t(m, 'resonance', 0, 14)], ['vowel', m => t(m, 'resonance')], ['drums', m => t(m, 'tune', -7, 7)],
      ['granular', m => t(m, 'spread')], ['string', m => t(m, 'position')], ['fmop', m => (carrier(m) ? t(m, 'release', 0.02, 4) : null)], ['amp', m => t(m, 'release', 0.02, 4)]),
    // How it starts: slow attack; where there's none to slow, how long it rings or how far out of tune.
    shape: first(['amp', m => t(m, 'attack', 0.001, 2)], ['lpg', m => t(m, 'decay')], ['piano', m => t(m, 'detune', 0, 20)], ['string', m => t(m, 'decay', 0.3, 12)],
      ['resonator', m => t(m, 'decay', 0.1, 10)], ['drums', m => t(m, 'decay')], ['fmop', m => (carrier(m) ? t(m, 'attack', 0.001, 2) : null)], ['granular', m => t(m, 'size')], ['organ', m => t(m, 'click')]),
  };
}
// A patch's three macros: its own where it defines them, automatic otherwise.
export function macrosOf(patch) {
  const auto = autoMacros(patch);
  return Object.fromEntries(MACROS.map(([name]) => [name, patch.macros?.[name] ?? auto[name]]));
}
const byIdOf = patch => new Map(patch.modules.map(m => [m.id, m]));
// Where a macro is, 0–1 (null: it moves nothing).
export function macroValue(patch, list) {
  const f = list?.length ? macroSpec(byIdOf(patch), list[0].to) : null;
  if (!f) return null;
  const a = toSlider(f.spec, list[0].lo), b = toSlider(f.spec, list[0].hi);
  return Math.min(1, Math.max(0, (toSlider(f.spec, f.m.params[f.spec.key]) - a) / (b - a)));
}
// Moves a macro to x (0–1): sets its settings in the patch and returns them as [[id, key, value]]
// for the synth (setParam).
export function setMacro(patch, name, x) {
  const byId = byIdOf(patch), out = [];
  for (const t of macrosOf(patch)[name] || []) {
    const f = macroSpec(byId, t.to);
    if (!f) continue;
    const a = toSlider(f.spec, t.lo), b = toSlider(f.spec, t.hi);
    f.m.params[f.spec.key] = fromSlider(f.spec, a + Math.min(1, Math.max(0, x)) * (b - a));
    out.push([f.m.id, f.spec.key, f.m.params[f.spec.key]]);
  }
  return out;
}
// A controller knob (CC) turned while this sound plays: the macro the knob is set to (macroOf(cc),
// from core/knobs.js), else a setting the sound itself learned (patch.cc). Returns the changes
// as setMacro does, or null when the knob does nothing here.
export function turnKnob(patch, cc, v, macroOf) {
  const name = macroOf?.(cc);
  if (name) { const out = setMacro(patch, name, v / 127); return out.length ? out : null; }
  const f = patch.cc?.[cc] ? macroSpec(byIdOf(patch), patch.cc[cc]) : null;
  if (!f) return null;
  f.m.params[f.spec.key] = fromSlider(f.spec, v / 127);
  return [[f.m.id, f.spec.key, f.m.params[f.spec.key]]];
}

// ---- starting points ----

const mod = (type, id, params = {}) => ({ id, type, params: { ...defaultParams(type), ...params } });

export const STARTERS = [
  cleanPatch({
    name: 'Init', type: 'Other', voices: 8,
    modules: [mod('osc', 'osc1', { wave: 'saw' }), mod('filter', 'filter1', { cutoff: 4000 }), mod('amp', 'amp1')],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'filter1', to: 'amp1' }, { from: 'amp1', to: 'out' }],
  }),
  cleanPatch({
    name: 'Analog Brass', type: 'Brass', voices: 8,
    modules: [mod('osc', 'osc1', { wave: 'saw', level: 0.6 }), mod('osc', 'osc2', { wave: 'saw', fine: 8, level: 0.6 }),
      mod('filter', 'filter1', { cutoff: 700, resonance: 2 }), mod('env', 'env1', { attack: 0.06, decay: 0.5, sustain: 0.45, release: 0.3 }),
      mod('amp', 'amp1', { attack: 0.03, sustain: 0.85, release: 0.25 }), mod('chorus', 'chorus1', { mix: 0.3 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'chorus1' }, { from: 'chorus1', to: 'out' }],
    mod: [{ from: 'env1', to: 'filter1.cutoff', amount: 3600 }, { from: 'vel', to: 'filter1.cutoff', amount: 1200 }],
  }),
  cleanPatch({
    name: 'Square Bass', type: 'Bass', voices: 4,
    modules: [mod('osc', 'osc1', { wave: 'square', octave: -1, level: 0.7 }), mod('osc', 'osc2', { wave: 'saw', octave: -2, level: 0.5 }),
      mod('filter', 'filter1', { cutoff: 220, resonance: 5, keytrack: 0.3 }), mod('env', 'env1', { attack: 0.002, decay: 0.25, sustain: 0.1, release: 0.15 }),
      mod('drive', 'drive1', { amount: 0.25 }), mod('amp', 'amp1', { attack: 0.002, decay: 0.4, sustain: 0.8, release: 0.08 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'drive1' },
      { from: 'drive1', to: 'amp1' }, { from: 'amp1', to: 'out' }],
    mod: [{ from: 'env1', to: 'filter1.cutoff', amount: 4200 }, { from: 'vel', to: 'filter1.cutoff', amount: 1500 }],
  }),
  cleanPatch({
    name: 'Soft Pad', type: 'Pad', voices: 10, volume: 0.7,
    modules: [mod('osc', 'osc1', { wave: 'saw', fine: -9, level: 0.5 }), mod('osc', 'osc2', { wave: 'saw', fine: 9, level: 0.5 }),
      mod('filter', 'filter1', { slope: '12', cutoff: 1100, resonance: 1.5 }), mod('lfo', 'lfo1', { rate: 0.3 }),
      mod('lfo', 'lfo2', { rate: 5.5, depth: 0 }), mod('amp', 'amp1', { attack: 1.2, decay: 1, sustain: 0.85, release: 1.8 }),
      mod('chorus', 'chorus1', { mix: 0.45 }), mod('reverb', 'reverb1', { size: 4, mix: 0.35 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'chorus1' }, { from: 'chorus1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'filter1.cutoff', amount: 700 }, { from: 'lfo2', to: 'osc1.pitch', amount: 25 },
      { from: 'wheel', to: 'lfo2.depth', amount: 1 }, { from: 'lfo2', to: 'osc2.pitch', amount: 25 }],
  }),
  cleanPatch({
    name: 'PWM Strings', type: 'Strings', voices: 8, volume: 0.7,
    modules: [mod('osc', 'osc1', { wave: 'pulse', pw: 0.5, level: 0.6 }), mod('lfo', 'lfo1', { wave: 'triangle', rate: 0.8 }),
      mod('filter', 'filter1', { cutoff: 2600, resonance: 0.7 }), mod('amp', 'amp1', { attack: 0.35, decay: 0.5, sustain: 0.9, release: 0.9 }),
      mod('reverb', 'reverb1', { size: 3, mix: 0.3 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'filter1', to: 'amp1' }, { from: 'amp1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'osc1.pw', amount: 0.35 }],
  }),
  cleanPatch({
    name: 'FM Electric Piano', type: 'Keys', voices: 10,
    modules: [mod('fmop', 'op1', { ratio: 1, fm: 1.2, attack: 0.002, decay: 2.2, sustain: 0.25, release: 0.5, level: 0.7 }),
      mod('fmop', 'op2', { ratio: 1, decay: 1.4, sustain: 0.2, release: 0.5, velocity: 0.9, level: 0.6 }),
      mod('fmop', 'op3', { ratio: 14, decay: 0.12, sustain: 0, release: 0.1, velocity: 1, level: 0.35 }),
      mod('chorus', 'chorus1', { rate: 0.5, mix: 0.35 })],
    audio: [{ from: 'op2', to: 'op1' }, { from: 'op3', to: 'op1' }, { from: 'op1', to: 'chorus1' }, { from: 'chorus1', to: 'out' }],
  }),
  cleanPatch({
    name: 'FM Bell', type: 'Bell', voices: 10, volume: 0.7,
    modules: [mod('fmop', 'op1', { ratio: 1, fm: 2.5, attack: 0.001, decay: 4, sustain: 0, release: 3, level: 0.7 }),
      mod('fmop', 'op2', { ratio: 3.5, attack: 0.001, decay: 3, sustain: 0, release: 2, level: 0.8 }),
      mod('reverb', 'reverb1', { size: 4, mix: 0.3 })],
    audio: [{ from: 'op2', to: 'op1' }, { from: 'op1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
  }),
  cleanPatch({
    name: 'Drum Kit', type: 'Drums', voices: 16,
    modules: [mod('drums', 'drums1'), mod('reverb', 'reverb1', { size: 0.8, mix: 0.12 })],
    audio: [{ from: 'drums1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
  }),
  cleanPatch({
    name: 'Space Pad', type: 'Pad', voices: 10, volume: 0.75,
    modules: [mod('osc', 'osc1', { wave: 'saw', fine: -7, level: 0.5 }), mod('osc', 'osc2', { wave: 'triangle', octave: 1, level: 0.35 }),
      mod('filter', 'filter1', { slope: '12', cutoff: 1500, resonance: 1 }), mod('lfo', 'lfo1', { wave: 'random', rate: 2, depth: 1 }),
      mod('amp', 'amp1', { attack: 0.8, decay: 1, sustain: 0.8, release: 2.5 }),
      mod('space', 'space1', { spread: 150, distance: 2 }), mod('reverb', 'reverb1', { size: 5, mix: 0.35 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'space1' }, { from: 'space1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'filter1.cutoff', amount: 600 }],
  }),
  cleanPatch({
    name: 'Ring Bells', type: 'Bell', voices: 8, volume: 0.7,
    modules: [mod('osc', 'osc1', { wave: 'triangle', level: 0.8 }), mod('ring', 'ring1', { ratio: 2.76, mix: 0.8 }),
      mod('amp', 'amp1', { attack: 0.001, decay: 1.5, sustain: 0, release: 1.2 }), mod('delay', 'delay1', { time: 0.42, feedback: 0.35, mix: 0.25 })],
    audio: [{ from: 'osc1', to: 'ring1' }, { from: 'ring1', to: 'amp1' }, { from: 'amp1', to: 'delay1' }, { from: 'delay1', to: 'out' }],
  }),
  cleanPatch({
    name: 'Pluck Echo', type: 'Pluck', voices: 8,
    modules: [mod('osc', 'osc1', { wave: 'triangle', level: 0.6 }), mod('osc', 'osc2', { wave: 'square', octave: 1, level: 0.25 }),
      mod('filter', 'filter1', { cutoff: 600, resonance: 3 }), mod('env', 'env1', { attack: 0.001, decay: 0.18, sustain: 0, release: 0.15 }),
      mod('amp', 'amp1', { attack: 0.001, decay: 0.5, sustain: 0, release: 0.3 }), mod('delay', 'delay1', { time: 0.375, feedback: 0.4, mix: 0.3 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'delay1' }, { from: 'delay1', to: 'out' }],
    mod: [{ from: 'env1', to: 'filter1.cutoff', amount: 4800 }],
  }),
];
