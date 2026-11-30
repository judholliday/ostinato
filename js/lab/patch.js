// Lab instruments ("patches"): modules, the audio connections between them, and modulation routes.
// A patch is plain data, so the Lab's controls, the AI and the sound engine all work on the same
// thing, and another engine could play the same patches later. No DOM or audio here.
//
// A patch file (data/instruments/<name>.json):
// (the full description, and the rules for changing it without changing saved sounds: docs/sound-format.md)
//   { format: 'mkxl-inst', version: 1, name, type?, about?, author?, license?, voices, volume,   // type: 'Bass', 'Pad'… (sounds.js)
//     modules: [{ id, type, params: {...}, off?, pads?, zones? }],  // off: bypassed; pads: a Drum kit's (drums.js);
//                                                                   // zones: a multi-sample Sampler's (cleanZones)
//     audio: [{ from, to }],                            // module id -> module id, or to 'out'
//     mod: [{ from, to: '<id>.<target>', amount }],     // from an env/lfo id, or 'vel' / 'wheel'
//     cc: { <controller number>: '<id>.<param>' },      // knobs learned from a MIDI controller
//     play?, glide?, drift?, arp?: { mode, rate, octaves, gate } }  // mono/legato, glide time, analog drift 0-1, the arpeggiator (cleanArp)
//
// Modules play once per note ('voice') or once for the whole instrument ('global', the effects).
// Voice modules can feed global ones; not the other way round.

import { cleanPads } from './drums.js';
import { WT_TABLES, WT_LOFI } from './wavetables.js';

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
// Sample & hold (the `sh` and `gsh` modules, after the ARP 2600's): what is connected to its Input
// (nothing: its own white noise) is caught each time its clock ticks and held until the next tick.
const shParams = global => [
  choice('clock', 'Clock', ['rate', 'each note'], 'rate', { rebuild: true, help: global
    ? 'Rate: it takes a new value on its own clock (Sync or Rate below). Each note: every time any note is played'
    : 'Rate: it takes a new value on its own clock (Sync or Rate below), from the start of each note. Each note: once, when the note starts, and holds it for the whole note' }),
  sync('the clock', { def: '1/16', showIf: p => p.clock === 'rate' }),
  num('rate', 'Rate', 0.1, 200, 8, { unit: 'Hz', curve: 'log', showIf: p => p.clock === 'rate' && unsynced(p), help: 'How many times a second it takes a new value: a few = a slow random melody, 8-20 = the classic burbling computer, higher = a buzz' }),
  num('glide', 'Glide', 0, 1, 0, { unit: 's', step: 0.001, help: 'How long each new value takes to slide in: 0 = it jumps' }),
  num('depth', 'Depth', 0, 1, 1),
];
// Slew (the `slew` and `gslew` modules, the ARP 2600's Lag): follows what is connected to its Input,
// but takes Rise seconds to climb and Fall seconds to come down, so jumps become slides.
const slewParams = () => [
  num('rise', 'Rise', 0.001, 10, 0.1, { unit: 's', curve: 'log', help: 'How long it takes to climb to a higher value' }),
  num('fall', 'Fall', 0.001, 10, 0.1, { unit: 's', curve: 'log', help: 'How long it takes to come down to a lower one' }),
  choice('shape', 'Shape', ['smooth', 'linear'], 'smooth', { rebuild: true, help: 'Smooth: fast at first, easing in (as the 2600\'s lag does; within 5% of a jump of any size by Rise or Fall). Linear: a steady slide at one speed, so a bigger jump takes longer (Rise or Fall = from the very bottom, -1, to the very top, 1)' }),
  num('depth', 'Depth', 0, 1, 1),
];
// The Follower's settings (voice and global): what it hears turned into a movement, like the MS-20's
// External Signal Processor or the ARP 2600's envelope follower.
const followParams = global => [
  choice('output', 'Follows', ['loudness', 'pitch', 'gate'], 'loudness', { rebuild: true, help: 'Loudness: 0 in silence up to 1 when loud (an envelope follower). Pitch: the pitch it hears, in octaves from the note (below); with an amount of 1200 cents on an oscillator\'s pitch, the oscillator plays what it hears. Gate: 0, then 1 while the sound is louder than the Threshold, rising and falling over Attack and Release' }),
  num('gain', 'Gain', 0.25, 32, 2, { unit: '×', curve: 'log', showIf: p => p.output !== 'pitch', help: 'How much the sound is boosted before it is measured: higher = a quieter sound moves it further (loudness stops at 1)' }),
  num('attack', 'Attack', 0.0005, 1, 0.005, { unit: 's', curve: 'log', showIf: p => p.output !== 'pitch', help: 'How quickly it rises when the sound gets louder: the time to 90% of a sudden step (on a steady tone, whose peaks come and go, about twice that)' }),
  num('release', 'Release', 0.005, 4, 0.15, { unit: 's', curve: 'log', showIf: p => p.output !== 'pitch', help: 'How quickly it falls when the sound gets quieter (the time to 10%): short = it follows every hit, long = a smooth swell' }),
  num('threshold', 'Threshold', -70, 0, -36, { unit: 'dB', step: 1, showIf: p => p.output !== 'loudness', help: 'Gate: how loud the sound must be (after Gain) for the gate to open; it closes 6 dB below. Pitch: anything quieter than this is ignored and the last pitch is held' }),
  choice('ref', 'Counted from', global ? ['last note', 'C4'] : ['the note', 'C4'], global ? 'last note' : 'the note', { showIf: p => p.output === 'pitch', help: global
    ? 'Last note: 0 when what it hears is at the last key played. C4: 0 when it hears middle C, whatever you play'
    : 'The note: 0 when what it hears is at the note played, so an oscillator moved by it (1200 cents) plays exactly what it hears. C4: counted from middle C, so the oscillator plays along transposed by the key you hold' }),
  num('smooth', 'Glide', 0.001, 1, 0.02, { unit: 's', curve: 'log', showIf: p => p.output === 'pitch', help: 'How long it takes to move to a new pitch: short = it jumps with the sound, long = it slides' }),
  num('depth', 'Depth', 0, 1, 1)];
// A Driver's settings (voice and global): a recording you never hear, played inside the sound, and
// the Follower's settings for what of it becomes a movement.
const driverParams = global => [
  file('file', 'Recording', { def: 'factory/Drum Loop (100 bpm).wav', help: 'The recording it plays (unheard): one of your recordings (Library) or a factory sample. A drum loop gives a rhythm, a voice a contour' }),
  choice('loop', 'Loop', ['on', 'off'], 'on', { help: 'On: the recording goes round for as long as the note lasts. Off: it plays once, then the movement rests at 0' }),
  choice('timing', 'Timing', ['to the tempo', 'as recorded'], 'to the tempo', { help: 'To the tempo: the recording is sped up or slowed down to the song\'s tempo (from its Recording tempo), so its movement stays in time at any bpm. As recorded: it plays at its own speed. Unheard, so the change of pitch doesn\'t matter, but Follows: pitch then reads it shifted too' }),
  num('bpm', 'Recording tempo', 0, 300, 0, { unit: 'bpm', showIf: p => p.timing === 'to the tempo', help: 'The tempo the recording was played at. 0 = from its name, e.g. "Drum Loop (100 bpm)"; with neither it plays as recorded' }),
  num('start', 'Start at', 0, 1, 0, { help: global ? 'Where in the recording it starts (when the sound is chosen, or on every note with Restart: each note)' : 'Where in the recording each note starts it' }),
  ...(global ? [choice('restart', 'Restart', ['free', 'each note'], 'free', { help: 'Free: the recording runs on by itself from when the sound is chosen. Each note: it starts again from Start at every time a note is played' })] : []),
  ...followParams(global)];
// The tempo a Driver's recording was played at: its Recording tempo, else "(N bpm)" in the file's name, else 0 (unknown).
export function recordingTempo(p) {
  if (p.bpm > 0) return p.bpm;
  const m = /\((\d+(?:\.\d+)?)\s*bpm\)/i.exec(p.file || '');
  return m ? Number(m[1]) : 0;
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
    label: 'Oscillator', scope: 'voice', audioIn: true, audioOut: true,
    help: 'A tone at the note\'s pitch. Audio sent into it bends its pitch (FM: connect another oscillator for growls, clangs and the cross-mod sounds of 70s polysynths). Sync restarts its cycle at the note\'s own pitch, so moving its pitch (an envelope, an LFO) changes its tone instead: the tearing sync lead.',
    params: [
      choice('wave', 'Wave', ['saw', 'square', 'pulse', 'triangle', 'sine'], 'saw', { rebuild: true }),
      num('octave', 'Octave', -3, 3, 0, { step: 1 }),
      num('semi', 'Semitones', -12, 12, 0, { step: 1 }),
      num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }),
      num('pw', 'Pulse width', 0.05, 0.95, 0.5, { help: 'Only for the pulse wave', showIf: p => p.wave === 'pulse' }),
      num('unison', 'Unison', 1, 7, 1, { step: 1, rebuild: true, help: 'Copies of the oscillator, detuned against each other and spread across left and right: 1 = one oscillator; 5–7 = a supersaw' }),
      num('spread', 'Spread', 0, 100, 20, { unit: 'cents', step: 1, help: 'How far the outermost copies are detuned', showIf: p => p.unison > 1 }),
      choice('sync', 'Sync', ['off', 'on'], 'off', { rebuild: true, help: 'On: restarted at the note\'s pitch every cycle; its Octave, Semitones and pitch modulation then change the tone, not the note. Set it a fifth or more above and sweep its pitch with an envelope' }),
      num('master', 'Restarted by', -36, 36, 0, { unit: 'semitones', step: 1, showIf: p => p.sync === 'on', help: 'The pitch that restarts it, in semitones from the note: 0 = the note itself; -12 = an octave below (the note you hear is then that lower pitch). Octave and Semitones are still counted from the note' }),
      num('fm', 'FM depth', 0, 10, 1, { help: 'How strongly audio connected to its input bends its pitch (roughly the FM index). Nothing connected: no effect' }),
      num('level', 'Level', 0, 1, 0.7),
    ],
    // master: the whole note's pitch, even when synced (where 'pitch' moves only the tone).
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, master: { unit: 'cents', min: -4800, max: 4800 }, pw: { min: -0.45, max: 0.45 }, level: { min: -1, max: 1 }, fm: { min: -10, max: 10 } },
  },
  wavetable: {
    label: 'Wavetable', scope: 'voice', audioIn: true, audioOut: true,
    help: 'A tone made from a table of 64 waves, one after another, like the PPG Wave and its descendants. Position picks the wave; move it with an envelope, an LFO or the mod wheel and the tone changes as it plays: a sine growing into a saw, a pulse narrowing, a voice saying its vowels, a bell gathering its partials. Audio sent into it bends its pitch (FM), as on the Oscillator.',
    params: [
      choice('table', 'Table', WT_TABLES, 'harmonics', { rebuild: true, help: 'Which waves: harmonics = a sine gaining harmonics until it is a saw; pulse = square to a thin needle; resonant = a saw with a peak climbing its harmonics; vocal = A E I O U; sync = a synced saw rising; odd-even = hollow square through saw to octave-y; bell = a pure tone gathering a bell\'s partials; digital = random 8-bit waves morphing, the PPG kind' }),
      num('position', 'Position', 0, 1, 0, { help: 'Which wave in the table plays: 0 = the first, 1 = the last. Modulate it: that is the point' }),
      choice('scan', 'Scanning', ['smooth', 'stepped'], 'smooth', { rebuild: true, help: 'Smooth blends between neighbouring waves as Position moves; stepped jumps from wave to wave, the early PPG\'s audible stepping (each jump softened over 1 ms so it doesn\'t click)' }),
      choice('lofi', 'Digital', WT_LOFI, 'clean', { rebuild: true, help: 'Clean = the waves as made; 8-bit = each held in 128 steps of 256 levels, as the PPG\'s 8-bit converters played them: a gritty, glassy edge; 6-bit = 64 steps of 64 levels, rougher still. Never aliases: the grit is in tune with the note' }),
      num('octave', 'Octave', -3, 3, 0, { step: 1 }),
      num('semi', 'Semitones', -12, 12, 0, { step: 1 }),
      num('fine', 'Fine', -100, 100, 0, { unit: 'cents', step: 1 }),
      num('unison', 'Unison', 1, 7, 1, { step: 1, rebuild: true, help: 'Copies, detuned against each other and spread across left and right: 1 = one; 3–7 = thick' }),
      num('spread', 'Spread', 0, 100, 20, { unit: 'cents', step: 1, help: 'How far the outermost copies are detuned', showIf: p => p.unison > 1 }),
      num('fm', 'FM depth', 0, 10, 1, { help: 'How strongly audio connected to its input bends its pitch (roughly the FM index). Nothing connected: no effect' }),
      num('level', 'Level', 0, 1, 0.7),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, position: { min: -1, max: 1 }, level: { min: -1, max: 1 }, fm: { min: -10, max: 10 } },
  },
  noise: {
    label: 'Noise', scope: 'voice', audioOut: true,
    help: 'Noise, for breath, wind, surf and percussion. White is bright and hissy, pink is even across the octaves (rain, wind), brown is deep and rumbling (surf, distant thunder).',
    params: [choice('color', 'Colour', ['white', 'pink', 'brown'], 'white', { rebuild: true }), num('level', 'Level', 0, 1, 0.3)],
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
    // Grains are made ahead of time in JS, so these are worked out from the sources' settings
    // (engine.js sourceAt), not taken from audio: LFOs, envelopes, step sequences, velocity, the
    // wheel and the global LFO, envelope and step sequence can move them.
    targets: { level: { min: -1, max: 1 }, position: { min: -1, max: 1 }, spread: { min: -1, max: 1 }, size: { unit: 's', min: -0.5, max: 0.5 },
      density: { unit: '/s', min: -100, max: 100 }, pitch: { unit: 'cents', min: -4800, max: 4800 }, scan: { min: -2, max: 2 } },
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
      choice('slope', 'Slope', ['24', '12'], '24', { rebuild: true, showIf: p => p.character !== 'ms20' }),
      choice('character', 'Character', ['clean', 'analog', 'ms20'], 'clean', { rebuild: true, help: 'Clean: exact and neutral. Analog: a transistor ladder like a Moog\'s or a Prophet\'s: thicker, rounder, the bass thinning a little as resonance rises, saturating when driven, and singing by itself at the top of Resonance (about 18). No notch. MS-20: the Korg MS-20\'s gentler 12 dB filter whose resonance saturates inside its loop: the bass stays full, high Resonance screams and growls (more the louder the sound going in) and sings by itself above 18. Always 12 dB. For the MS-20\'s pair, put a high-pass and a low-pass Filter one after the other' }),
      num('cutoff', 'Cutoff', 20, 20000, 2000, { unit: 'Hz', curve: 'log' }),
      num('resonance', 'Resonance', 0, 20, 1),
      num('drive', 'Drive', 0, 1, 0, { showIf: p => p.character === 'analog' || p.character === 'ms20', help: 'How hard the sound hits the filter: warmth, then grit (louder notes and chords saturate more)' }),
      num('keytrack', 'Key track', 0, 1, 0.5, { help: '1 = the cutoff follows the keyboard fully (centred on C4)' }),
    ],
    targets: { cutoff: { unit: 'cents', min: -9600, max: 9600 }, resonance: { min: -20, max: 20 } },
  },
  drive: {
    label: 'Drive', scope: 'voice', audioIn: true, audioOut: true,
    help: 'Saturation on each note before the others are added (so chords stay clean, unlike Distortion on the whole sound): soft is warm, hard clips flat, fold folds back (metallic, buzzy), tube is lopsided and warm, rectify flips the bottom half up (an octave-up fuzz). Tone darkens what comes out.',
    params: [choice('curve', 'Curve', ['soft', 'hard', 'fold', 'tube', 'rectify'], 'soft'), num('amount', 'Amount', 0, 1, 0.3),
      num('tone', 'Tone', 500, 20000, 20000, { unit: 'Hz', curve: 'log', help: 'A low-pass after the saturation: lower is darker (20 kHz = open)' }), num('level', 'Level', 0, 1.5, 1)],
    targets: { tone: { unit: 'cents', min: -4800, max: 4800 }, level: { min: -1, max: 1 } },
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
      choice('shape', 'Attack shape', ['linear', 'analog'], 'linear', { help: 'Analog: the attack rises fast and slows near the top, like a capacitor charging (punchier, the way analog envelopes move)' }),
      num('level', 'Level', 0, 1, 0.8), num('keytrack', 'Key → time', 0, 1, 0, { help: 'Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4' }), num('veltime', 'Velocity → time', -1, 1, 0, { help: 'Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse' })],
    targets: { level: { min: -1, max: 1 } },
  },
  env: {
    label: 'Envelope', scope: 'voice', modOut: true,
    help: 'A shape over time (0 to 1) to modulate anything, e.g. the filter cutoff. Loop on: while the key is held it keeps going up over Attack and back down to Sustain over Decay, a shaped LFO that starts with the note.',
    params: [time('attack', 'Attack', 0.005), time('decay', 'Decay', 0.4), num('sustain', 'Sustain', 0, 1, 0.3), time('release', 'Release', 0.4),
      choice('loop', 'Loop', ['off', 'on'], 'off', { help: 'On: while held, it rises to the top over Attack and falls back to Sustain over Decay, again and again' }),
      choice('shape', 'Attack shape', ['linear', 'analog'], 'linear', { help: 'Analog: the attack rises fast and slows near the top, like a capacitor charging (punchier, the way analog envelopes move)' }),
      num('velocity', 'Velocity', 0, 1, 0, { help: 'How much harder playing makes the envelope bigger (e.g. a brighter filter sweep); 0 = always the same' }), num('keytrack', 'Key → time', 0, 1, 0, { help: 'Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4' }), num('veltime', 'Velocity → time', -1, 1, 0, { help: 'Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse' })],
    targets: {},
  },
  lfo: {
    label: 'LFO', scope: 'voice', modOut: true,
    help: 'A slow wave (-1 to 1) for vibrato, wobble and movement; random = a new random value each cycle (sample & hold); rise = from the bottom up each cycle, then back down at once (for pumping and ducking). Starts again with each note, unless Restart is free.',
    params: [choice('wave', 'Wave', ['sine', 'triangle', 'square', 'saw', 'rise', 'random'], 'sine', { rebuild: true }), sync('each cycle'),
      num('rate', 'Rate', 0.01, 30, 5, { unit: 'Hz', curve: 'log', showIf: unsynced }),
      num('delay', 'Fade in', 0, 5, 0, { unit: 's' }), num('depth', 'Depth', 0, 1, 1),
      num('phase', 'Start at', 0, 1, 0, { rebuild: true, showIf: p => p.wave !== 'random', help: 'Where in its cycle the wave is when a note starts: 0 = the beginning, 0.5 = halfway through. Several LFOs at the same rate with different starts follow each other round' }),
      choice('restart', 'Restart', ['each note', 'free'], 'each note', { help: 'Each note: the wave starts again with every note. Free: it keeps running as if it never stopped, so each note of a chord catches it at a different point and they move out of step' })],
    targets: { rate: { unit: 'Hz', min: -20, max: 20 }, depth: { min: -1, max: 1 } },
  },
  chaos: {
    label: 'Chaos', scope: 'voice', modOut: true,
    help: 'A movement that never repeats (the Lorenz attractor): it circles, speeds up, then jumps to the other side when you least expect it. Each note takes its own path. Slow on a filter or pitch for something alive; fast (Speed 50+) on a level or cutoff for a growl.',
    params: [num('rate', 'Speed', 0.05, 200, 1, { unit: '×', curve: 'log', help: 'How fast it wanders: 1 = slow drifting, 20 = restless twitching, above 50 a growl or buzz' }),
      num('wild', 'Wildness', 0, 1, 0.5, { help: 'Low = it circles one side for a long time before jumping; high = it flips about often' }),
      choice('output', 'Output', ['side', 'height'], 'side', { rebuild: true, help: 'Side swings between -1 and 1, jumping from one side to the other now and then; height pulses more evenly, like breathing' }),
      num('depth', 'Depth', 0, 1, 1)],
    targets: { rate: { unit: '×', min: -100, max: 100 }, depth: { min: -1, max: 1 } },
  },
  follow: {
    label: 'Follower', scope: 'voice', modOut: true, audioIn: true,
    help: 'Listens to a sound and turns it into a movement: its loudness (an envelope follower), its pitch, or a gate when it gets loud. Connect a note\'s sound into it (a sample, noise, an oscillator), then drag from its dot to a setting: a drum loop opening a filter, a voice sample leading an oscillator\'s pitch. Per note; what it listens to needn\'t be heard itself.',
    params: followParams(false),
    targets: { depth: { min: -1, max: 1 } },
  },
  driver: {
    label: 'Driver', scope: 'voice', modOut: true,
    help: 'A recording you don\'t hear, played inside every note, whose movement moves other settings: a drum loop that makes a pad talk in rhythm, opens a filter on every kick or pushes a wavetable along; a sung phrase whose pitch an oscillator plays. Pick the recording, choose what it follows (its loudness, a gate when it gets loud, or its pitch), then drag from its dot to the settings it should move. Each note starts the recording; with Timing: to the tempo it keeps in time with the song at any bpm (and its pitch, unheard, moves with the speed, so Follows: pitch reads it shifted).',
    params: driverParams(false),
    targets: { depth: { min: -1, max: 1 } },
  },
  seq: {
    label: 'Step sequence', scope: 'voice', modOut: true,
    help: 'A row of up to 16 steps that plays round and round in time with the song, starting with each note: a melody (on an oscillator\'s pitch with an amount of 1200 cents, each unit of a step is a semitone), a rhythm (on a level) or a pattern for a filter. Each step is -12 to 12, a twelfth of the modulation\'s amount each.',
    params: seqParams(),
    targets: { depth: { min: -1, max: 1 } },
  },
  sh: {
    label: 'Sample & hold', scope: 'voice', modOut: true,
    help: 'Catches a value and holds it until its clock ticks again, as on the ARP 2600: with nothing connected to its Input it catches white noise, so you get a new random value each tick (the classic burbling computer on pitch or cutoff). Connect an LFO, an envelope, the Key or even an oscillator to Input and it catches that instead: a slow LFO becomes a staircase, an oscillator a pattern that shifts as the two drift apart.',
    params: shParams(false),
    targets: { input: { min: -1, max: 1 }, rate: { unit: 'Hz', min: -50, max: 50 }, depth: { min: -1, max: 1 } },
  },
  slew: {
    label: 'Slew', scope: 'voice', modOut: true,
    help: 'Smooths a movement, like the ARP 2600\'s Lag: connect something to its Input (a Sample & hold, a square LFO, a step sequence, the Key) and it follows, taking Rise seconds to climb and Fall seconds to come down, so steps become glides and on-off becomes a swell. Portamento for anything.',
    params: slewParams(),
    targets: { input: { min: -1, max: 1 }, rise: { unit: 's', min: -5, max: 5 }, fall: { unit: 's', min: -5, max: 5 }, depth: { min: -1, max: 1 } },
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
      num('damping', 'Damping', -1, 1, 0.3, { help: 'How much sooner the higher partials die: 0 = all ring as long (glass, metal), 1 = the highs are gone at once (wood, skin); below 0 the highs outlive the lows, which nothing real does' }),
      num('bright', 'Brightness', 0, 1, 0.6, { help: 'How strongly the higher partials are set off' }),
      num('position', 'Position', 0.02, 0.5, 0.31, { help: 'Where it\'s struck: near the middle (0.5) every second partial is missing; near the end they all sound' }),
      num('spacing', 'Spacing', 0.5, 2, 1, { curve: 'log', help: 'Squeezes the partials together (below 1) or pulls them apart (above): 1 = the shape\'s own' }),
      num('release', 'Release', 0.02, 20, 1, { unit: 's', curve: 'log', help: 'How long it rings on after you let go (never longer than Decay)' }),
      num('width', 'Stereo width', 0, 1, 0.5, { help: 'Partials alternate left and right by this much' }),
      choice('morphTo', 'Becomes', ['none', ...RES_SHAPES], 'none', { rebuild: true, help: 'Another shape it can turn into while it rings: Morph (a setting and a modulation target) slides every partial from the first shape\'s ratio to this one\'s, so a bell can become a string, a bar a plate, as you hold it. None = it stays what it is' }),
      num('morph', 'Morph', 0, 1, 0, { showIf: p => p.morphTo !== 'none', help: 'How far it has become the second shape: 0 = the first, 1 = the second. Move it with an envelope, an LFO, chaos or the wheel and the partials glide while they ring' }),
      num('stiff', 'Stiffness', 0, 1, 0, { help: 'Stretches the higher partials apart, the way a stiff string or wire does (0 = the shape\'s own). As a target it can go below 0 and squeeze them together instead' }),
      num('split', 'Second pitch', -24, 24, 0, { unit: 'st', step: 0.01, help: 'Every second partial belongs to another fundamental this far away: one body with two pitches. 0 = off' }),
      num('just', 'Just', 0, 1, 0, { help: 'Pulls each partial towards the nearest just interval above the note (fifths, thirds, sevenths of small whole-number ratios): at 1 they snap there, so when Morph, Stiffness or Spacing move them they ratchet from interval to interval' }),
      num('mix', 'Mix', 0, 1, 1, { help: '1 = only the ringing; lower lets the sound that struck it through too' }),
      num('level', 'Level', 0, 2, 0.8),
    ],
    targets: { pitch: { unit: 'cents', min: -4800, max: 4800 }, mix: { min: -1, max: 1 }, level: { min: -2, max: 2 },
      morph: { min: -1, max: 1 }, decay: { min: -1, max: 1, help: 'Melts the body: +1 = every partial rings 8 times as long, -1 = an eighth as long' },
      damping: { min: -2, max: 2 }, stiff: { min: -1, max: 1 }, split: { unit: 'cents', min: -2400, max: 2400 }, just: { min: -1, max: 1 },
      spacing: { min: -1, max: 1, help: 'Octaves on Spacing: +1 = twice as far apart' } },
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
    help: 'Widens and thickens the sound. Ensemble: three delays moved by a slow and a fast wobble a third of a cycle apart, left, centre and right: the lush shimmer of string machines. BBD: one short delay (about 3.5 ms) swept by a triangle, the echo added on one side and taken away on the other, like the bucket-brigade chorus of early-80s polysynths (wide in stereo, and the echo cancels in mono).',
    params: [choice('mode', 'Mode', ['chorus', 'ensemble', 'bbd'], 'chorus', { rebuild: true }), num('rate', 'Rate', 0.05, 5, 0.6, { unit: 'Hz', curve: 'log' }), num('depth', 'Depth', 0, 1, 0.5), num('mix', 'Mix', 0, 1, 0.4)],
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
    help: 'A sense of space. Room and hall have early reflections; plate is dense and bright; ambience is short; lush is a big tail that keeps moving (its echoes drift in pitch a little, like a modulated studio reverb): for pads and ambient sounds. Spring is the tank in a guitar amp or an old modular: two or three springs whose echoes come back every few tens of milliseconds as a falling chirp (the drip), dark and metallic, crashing when you drive it hard: for surf guitar, dub and bleeps. File uses one of your recordings as the space (an impulse response).',
    params: [choice('type', 'Type', ['room', 'hall', 'plate', 'ambience', 'lush', 'spring', 'file'], 'hall', { rebuild: true }),
      file('file', 'Impulse', { help: 'A recording of a space or a reverb (a WAV in data/audio/)', showIf: p => p.type === 'file' }),
      num('size', 'Decay', 0.2, 10, 2.5, { unit: 's', curve: 'log', help: 'How long it takes to fade away', showIf: p => p.type !== 'file' }),
      num('predelay', 'Pre-delay', 0, 200, 20, { unit: 'ms', step: 1, help: 'A gap before the reverb starts: keeps the dry sound clear' }),
      num('damping', 'Damping', 0, 1, 0.5, { help: 'How much faster the highs die away than the lows (soft rooms: more)', showIf: p => p.type !== 'file' }),
      num('motion', 'Motion', 0, 1, 0.5, { showIf: p => p.type === 'lush', help: 'How much the tail moves: 0 = still, 1 = a seasick chorus' }),
      choice('springs', 'Springs', ['1', '2', '3'], '3', { showIf: p => p.type === 'spring', help: 'How many springs in the tank: one is the plainest and most metallic (the same on both sides), two are left and right, three are the fullest' }),
      num('drip', 'Drip', 0, 1, 0.5, { showIf: p => p.type === 'spring', help: 'How far each echo is smeared into a falling chirp (low notes arriving after high ones): more = drippier, more boing' }),
      num('drive', 'Drive', 0, 1, 0, { showIf: p => p.type === 'spring', help: 'How hard the springs are pushed: loud hits crash and splash, as when an amp with a spring tank is kicked' }),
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
  tape: {
    label: 'Tape', scope: 'global', audioIn: true, audioOut: true,
    help: 'An old tape machine: wow (a slow wobble in pitch), flutter (a fast one), saturation as the tape is pushed, the highs lost to an aged tape, and hiss. For hazy, worn, lo-fi sounds.',
    params: [num('wow', 'Wow', 0, 1, 0.3, { help: 'Slow pitch wobble, about once a second' }), num('flutter', 'Flutter', 0, 1, 0.2, { help: 'Fast pitch wobble, a shimmer' }),
      num('saturation', 'Saturation', 0, 1, 0.3), num('tone', 'Tone', 1000, 20000, 9000, { unit: 'Hz', curve: 'log', help: 'Where the highs start to go' }),
      num('hiss', 'Hiss', 0, 1, 0.1), num('mix', 'Mix', 0, 1, 1)],
    targets: { wow: { min: -1, max: 1 }, flutter: { min: -1, max: 1 }, mix: { min: -1, max: 1 } },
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
    help: 'Every so often repeats the slice that just played a few times, like a DJ\'s beat-repeat or a glitchy edit. Sync sets the slice to a note length at the song\'s tempo (else Size: 0.125 s = a 16th at 120 BPM); Reverse plays some repeats backwards, Fade lets them die away.',
    params: [sync('the slice length'), num('size', 'Size', 0.03, 0.5, 0.125, { unit: 's', curve: 'log', showIf: unsynced }), num('chance', 'Chance', 0, 1, 0.25, { help: 'How often a slice is repeated' }),
      num('repeats', 'Repeats', 1, 8, 3, { step: 1 }),
      num('reverse', 'Reverse', 0, 1, 0, { help: 'How often a repeated slice plays backwards' }),
      num('fade', 'Fade', 0, 1, 0, { help: 'Each repeat quieter than the one before: 0 = all as loud, 1 = gone by the last' }),
      num('mix', 'Mix', 0, 1, 1)],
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
  shift: {
    label: 'Frequency shifter', scope: 'global', audioIn: true, audioOut: true,
    help: 'Moves every frequency in the sound up or down by the same number of Hz (not by an interval, as a pitch shift does), so harmonics stop lining up: a few Hz = a slow, swirling phase; tens of Hz = a clangorous, bell-like or metallic version of the sound; hundreds = something unrecognisable. With Feedback it climbs (or falls) round and round, like a barber-pole.',
    params: [num('shift', 'Shift', -1000, 1000, 30, { unit: 'Hz', step: 0.1, help: 'How far every frequency moves: + up, - down. Small amounts (1-10 Hz) swirl; large ones clang' }),
      choice('stereo', 'Stereo', ['same', 'opposite'], 'opposite', { help: 'Opposite: the right side moves the other way, so the sound spins between the speakers' }),
      num('feedback', 'Feedback', 0, 0.95, 0, { help: 'Sends the shifted sound back in after the delay, so each echo is moved again: a spiral of echoes climbing or falling' }),
      sync('the echoes', { showIf: p => p.feedback > 0 }), num('time', 'Delay', 0.005, 2, 0.25, { unit: 's', curve: 'log', showIf: p => p.feedback > 0 && unsynced(p), help: 'How long before each echo comes back, moved again' }),
      num('mix', 'Mix', 0, 1, 1)],
    targets: { shift: { unit: 'Hz', min: -1000, max: 1000 }, time: { unit: 's', min: -1, max: 1 }, feedback: { min: -0.95, max: 0.95 }, mix: { min: -1, max: 1 } },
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
  gchaos: {
    label: 'Global chaos', scope: 'global', modOut: true,
    help: 'Chaos for the whole sound (not one per note), for moving effects: a delay\'s time, a feedback loop\'s amount, a frequency shifter\'s shift… It never repeats.',
    params: [num('rate', 'Speed', 0.05, 200, 1, { unit: '×', curve: 'log', help: 'How fast it wanders: 1 = slow drifting, 20 = restless twitching, above 50 a growl or buzz' }),
      num('wild', 'Wildness', 0, 1, 0.5, { help: 'Low = it circles one side for a long time before jumping; high = it flips about often' }),
      choice('output', 'Output', ['side', 'height'], 'side', { rebuild: true, help: 'Side swings between -1 and 1, jumping from one side to the other now and then; height pulses more evenly, like breathing' }),
      num('depth', 'Depth', 0, 1, 1)],
    targets: { rate: { unit: '×', min: -100, max: 100 }, depth: { min: -1, max: 1 } },
  },
  gfollow: {
    label: 'Global follower', scope: 'global', modOut: true, audioIn: true,
    help: 'A Follower for the whole sound: it listens to everything sent into it (notes, an effect\'s output) and moves effects, or notes\' settings, with its loudness, pitch or gate. A drum part sent into it can duck a pad, open a delay or gate a reverb.',
    params: followParams(true),
    targets: { depth: { min: -1, max: 1 } },
  },
  gdriver: {
    label: 'Global driver', scope: 'global', modOut: true,
    help: 'A Driver for the whole sound (not one per note), for moving effects: a recording you don\'t hear, running on by itself (or restarted by every note), whose loudness, gate or pitch moves a delay, a reverb, a filter on everything… A drum loop pumping a pad\'s reverb in time with the song.',
    params: driverParams(true),
    targets: { depth: { min: -1, max: 1 } },
  },
  gseq: {
    label: 'Global step sequence', scope: 'global', modOut: true,
    help: 'A step sequence for the whole sound (not one per note), for moving effects in a pattern: a bitcrusher\'s bits, a delay\'s mix, a grain delay\'s pitch… It keeps running, so it isn\'t restarted by notes. Each step is -12 to 12, a twelfth of the modulation\'s amount each.',
    params: seqParams(),
    targets: { depth: { min: -1, max: 1 } },
  },
  gsh: {
    label: 'Global sample & hold', scope: 'global', modOut: true,
    help: 'A Sample & hold for the whole sound (not one per note), for moving effects: a new random value (or whatever is connected to its Input: the wheel, a Global LFO…) on each tick of its clock or on every note played, held until the next.',
    params: shParams(true),
    targets: { input: { min: -1, max: 1 }, rate: { unit: 'Hz', min: -50, max: 50 }, depth: { min: -1, max: 1 } },
  },
  gslew: {
    label: 'Global slew', scope: 'global', modOut: true,
    help: 'A Slew for the whole sound, for moving effects: follows what is connected to its Input (the wheel, a Global sample & hold, a Global step sequence…) with its own Rise and Fall times.',
    params: slewParams(),
    targets: { input: { min: -1, max: 1 }, rise: { unit: 's', min: -5, max: 5 }, fall: { unit: 's', min: -5, max: 5 }, depth: { min: -1, max: 1 } },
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
export const SOURCES = { vel: { label: 'Velocity', scope: 'voice' }, wheel: { label: 'Mod wheel', scope: 'global' },
  // Where on the keyboard the note is: 0 at C4, -1 at C0, +1 at C8. Random: a new value (-1 to 1) for every note.
  key: { label: 'Key', scope: 'voice' }, random: { label: 'Random', scope: 'voice' } };

export const paramOf = (type, key) => MODULES[type]?.params.find(p => p.key === key) || null;

// The setting a modulation dropped on a module most likely means (marked in the patch diagram).
const DEFAULT_TARGET = { sampler: 'pitch', osc: 'pitch', noise: 'level', filter: 'cutoff', amp: 'level', lfo: 'depth', fmop: 'fm', ring: 'mix', space: 'x', resonator: 'pitch', grains: 'mix', lpg: 'cutoff', spectral: 'mix', feedback: 'amount' };
export const defaultTarget = type => (MODULES[type]?.targets[DEFAULT_TARGET[type]] ? DEFAULT_TARGET[type] : Object.keys(MODULES[type]?.targets || {})[0] || null);
// What a bypassed module does: effects and shapers pass the sound through; sources and
// modulators go quiet.
export const isSource = type => ['osc', 'wavetable', 'noise', 'fmop', 'drums', 'sampler', 'granular', 'string', 'piano', 'organ'].includes(type);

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
// Whether a note's sound (an audio module) can modulate the setting `to` ("<id>.<key>") in this
// patch: a setting of a note's module (not an effect), and not one that feeds the source back.
export function audioModOk(patch, from, to) {
  const byId = new Map(patch.modules.map(m => [m.id, m])), a = byId.get(from), [tid, key] = to.split('.'), t = byId.get(tid);
  if (!a || !t || tid === from || !MODULES[t.type].targets[key]) return false;
  const voiceAudio = m => !!m && !MODULES[m.type].modOut && MODULES[m.type].audioOut && MODULES[m.type].scope === 'voice';
  if (!voiceAudio(a) || MODULES[t.type].scope !== 'voice' || patch.mod.some(c => c.from === from && c.to === to)) return false;
  return !modFeeds(patch.audio, patch.mod, byId, tid, from);
}
// Does module `x` reach module `y`, by sound or by modulation from a note's sound or a modulator
// (a Sample & hold sampling an oscillator whose pitch it moves would be a loop, which Web Audio
// silences)? Built-in sources (the wheel…) never take modulation, so they're never in a loop.
function modFeeds(audio, mod, byId, x, y, seen = new Set()) {
  if (x === y) return true;
  if (seen.has(x)) return false;
  seen.add(x);
  const m = byId.get(x), moves = !!m && (MODULES[m.type].modOut || (MODULES[m.type].audioOut && MODULES[m.type].scope === 'voice'));
  return audio.some(c => c.from === x && modFeeds(audio, mod, byId, c.to, y, seen))
    || (moves && mod.some(c => c.from === x && modFeeds(audio, mod, byId, c.to.split('.')[0], y, seen)));
}
// Whether a modulation from a modulator (`from`, modOut) to `to` ("<id>.<key>") would make a loop: the
// target module moves the modulator back (two Sample & holds or LFOs moving each other).
export const modLoops = (patch, from, to) => modFeeds(patch.audio, patch.mod, new Map(patch.modules.map(m => [m.id, m])), to.split('.')[0], from);
// `strict`: also list settings this Ostinato doesn't know (always done for a file from a newer
// Ostinato); labtest uses it on contributed sounds to catch misspelt settings.
export function normalizePatch(raw, { nested = false, strict = false } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.modules)) throw new Error('not a Lab instrument');
  const notes = [];
  // A file written by a newer Ostinato (docs/sound-format.md): what this one doesn't know is left out.
  const newer = Number(raw.version) > VERSION;
  if (newer) notes.push(`Made by a newer Ostinato (sound format version ${Number(raw.version)}; this one reads version ${VERSION}): anything it doesn't know is left out, so it may sound different here. Update Ostinato to hear it as made.`);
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
    if (newer || strict) {
      const unknown = Object.keys(given && typeof given === 'object' ? given : {}).filter(k => !spec.params.some(p => p.key === k) && !(m.type === 'string' && k === 'damping'));
      if (unknown.length) notes.push(`${m.id}: unknown setting${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} left out.`);
    }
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
  // A note's sound can modulate too (audio rate: an oscillator moving a filter's cutoff, or another
  // oscillator's pitch or level), within the note, as long as it makes no loop: the target mustn't
  // feed the source, by sound or by such modulation.
  const mod = [];
  const isAudioSrc = id => { const m = byId.get(id); return !!m && !MODULES[m.type].modOut && MODULES[m.type].audioOut && MODULES[m.type].scope === 'voice'; };
  const feeds = (from, to) => modFeeds(audio, mod, byId, from, to);
  for (const c of Array.isArray(raw.mod) ? raw.mod : []) {
    const src = SOURCES[c?.from] ? c.from : byId.get(c?.from)?.type && (MODULES[byId.get(c.from).type].modOut || isAudioSrc(c.from)) ? c.from : null;
    const [tid, tkey] = String(c?.to ?? '').split('.');
    const t = byId.get(tid), target = t && MODULES[t.type].targets[tkey];
    // An effect (one for all notes) can only be moved by something global: the wheel or a Global LFO.
    const srcScope = SOURCES[src]?.scope || (src && MODULES[byId.get(src).type].scope);
    const crossed = t && MODULES[t.type].scope === 'global' && srcScope !== 'global';
    // A modulator moved by what it moves (two LFOs or a Sample & hold and a Slew moving each other)
    // is a loop too.
    const looped = src && t && ((isAudioSrc(src) && (MODULES[t.type].scope !== 'voice' || feeds(tid, src))) || (!SOURCES[src] && feeds(tid, src)));
    if (!src || !target || src === tid || crossed || looped || mod.some(x => x.from === src && x.to === c.to)) {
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
  const panel = cleanPanel(raw.panel, byId, mod);
  const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.map(t => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 8) : [];
  const clampN = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const patch = {
    format: FORMAT, version: VERSION,
    name: String(raw.name ?? 'Untitled').trim().slice(0, 40) || 'Untitled',
    ...(typeof raw.type === 'string' && raw.type.trim() ? { type: raw.type.trim().slice(0, 24) } : {}),
    ...(raw.kind === 'rack' ? { kind: 'rack' } : {}), // a saved effect rack, not a sound
    ...(typeof raw.about === 'string' && raw.about.trim() ? { about: raw.about.trim().slice(0, 400) } : {}), // a line about the sound (how to play it)
    // who made it and how others may use it, for shared sounds (sounds/community/, docs/sound-format.md)
    ...(typeof raw.author === 'string' && raw.author.trim() ? { author: raw.author.trim().slice(0, 60) } : {}),
    ...(typeof raw.license === 'string' && raw.license.trim() ? { license: raw.license.trim().slice(0, 40) } : {}),
    voices: Math.round(clampN(raw.voices, 1, MAX_VOICES, 8)),
    // How notes overlap: poly (chords), mono (one note; each restarts the envelopes) or legato (one
    // note; notes played while another is held slide to it without restarting). Glide: seconds a
    // mono or legato note takes to slide to the next pitch.
    ...(PLAY_MODES.includes(raw.play) && raw.play !== 'poly' ? { play: raw.play } : {}),
    ...(clampN(raw.glide, 0, 2, 0) > 0 ? { glide: clampN(raw.glide, 0, 2, 0) } : {}),
    // Drift (0-1): how much each note differs, like an analog synth's: oscillators a few cents
    // apart and wandering, filters and envelopes a little different each note (engine.js driftOf).
    ...(clampN(raw.drift, 0, 1, 0) > 0 ? { drift: clampN(raw.drift, 0, 1, 0) } : {}),
    ...(cleanArp(raw.arp) ? { arp: cleanArp(raw.arp) } : {}),
    volume: clampN(raw.volume, 0, 1, 0.8),
    modules, audio, mod, cc,
    ...(macros ? { macros } : {}),
    ...(panel ? { panel } : {}),
    // Your own words for the sound (the library's Character menu and search; lab/sounds.js characterOf).
    ...(tags.length ? { tags } : {}),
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
  if (spec.unit === 'bpm') return v > 0 ? `${+v.toFixed(1)} bpm` : 'from its name';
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
//
// A knob starts from where the setting is, not where the knob is (Nov 2026; before, the first turn
// jumped the setting to the knob's position). Controller knobs send where they are (0–127), so the
// first message after a pause only notes the knob's place; after that each move takes the setting
// the same share of the way to the end it turns towards (value scaling): from a setting at 0.8 and a
// knob at 20, turning up to 127 reaches 1 and down to 0 reaches 0, smoothly, with no jump.
export const KNOB_PAUSE = 1500; // ms without a message before a knob's place is noted afresh
const knobLast = new Map(); // cc → { v, at }
export function knobPickup(cur, last, v) {
  if (cur == null || last == null || v === last) return cur;
  return v > last ? cur + (v - last) * (1 - cur) / (127 - last) : cur - (last - v) * cur / last;
}
export function turnKnob(patch, cc, v, macroOf, panelOf, now = Date.now()) {
  const prev = knobLast.get(cc), last = prev && now - prev.at < KNOB_PAUSE ? prev.v : null;
  knobLast.set(cc, { v, at: now });
  const k = panelOf?.(cc);
  if (k != null && patch.panel?.[k]) {
    if (last == null) return [];
    const out = setPanel(patch, k, knobPickup(panelValue(patch, k) ?? v / 127, last, v));
    return out.length ? out : null;
  }
  const name = macroOf?.(cc);
  if (name) {
    if (last == null) return macroValue(patch, macrosOf(patch)[name]) == null ? null : [];
    const out = setMacro(patch, name, knobPickup(macroValue(patch, macrosOf(patch)[name]) ?? v / 127, last, v));
    return out.length ? out : null;
  }
  const f = patch.cc?.[cc] ? macroSpec(byIdOf(patch), patch.cc[cc]) : null;
  if (!f) return null;
  if (last == null) return [];
  f.m.params[f.spec.key] = fromSlider(f.spec, knobPickup(toSlider(f.spec, f.m.params[f.spec.key]), last, v));
  return [[f.m.id, f.spec.key, f.m.params[f.spec.key]]];
}

// ---- the panel: eight knobs a sound lays out itself ----
//
// A sound may say what each of the eight panel knobs (core/knobs.js, learned once in Setup) does
// on it: `panel: [{label, targets: [{to, lo, hi}]}]`. A target is a setting ('<id>.<key>') or the
// amount of a connection ('<from>><id>.<key>', e.g. 'fenv>vcf.cutoff'), so a knob can do what a
// synth's front panel does: the Prophet-5 sounds' Filter envelope amount and Poly-Mod are
// connection amounts. Like a macro, a knob's position isn't stored: it is where its first target
// sits between lo and hi (settings in slider space, connection amounts in a straight line).
export const PANEL_KNOBS = 8, MAX_PANEL_TARGETS = 6;
function panelTarget(byId, mod, to) {
  const s = String(to ?? ''), j = s.indexOf('>');
  if (j < 0) {
    const f = macroSpec(byId, s);
    return f && { min: f.spec.min, max: f.spec.max, pos: v => toSlider(f.spec, v), val: x => fromSlider(f.spec, x), get: () => f.m.params[f.spec.key],
      set: v => { f.m.params[f.spec.key] = v; return [f.m.id, f.spec.key, v]; } };
  }
  const from = s.slice(0, j), dest = s.slice(j + 1), i = mod.findIndex(c => c.from === from && c.to === dest);
  if (i < 0) return null;
  const [tid, tkey] = dest.split('.'), t = MODULES[byId.get(tid).type].targets[tkey];
  return { min: t.min, max: t.max, pos: v => v, val: x => (t.unit === 'cents' ? Math.round(x) : Math.round(x * 1000) / 1000), get: () => mod[i].amount,
    set: v => { mod[i].amount = v; return ['mod', i, v]; } };
}
function cleanPanel(raw, byId, mod) {
  if (!Array.isArray(raw)) return null;
  const out = raw.slice(0, PANEL_KNOBS).map(k => {
    const targets = [];
    for (const t of Array.isArray(k?.targets) ? k.targets : []) {
      const f = panelTarget(byId, mod, t?.to);
      if (!f || targets.length >= MAX_PANEL_TARGETS || targets.some(x => x.to === t.to)) continue;
      const v = x => (Number.isFinite(Number(x)) ? Math.min(f.max, Math.max(f.min, Number(x))) : null), lo = v(t.lo), hi = v(t.hi);
      if (lo !== null && hi !== null && lo !== hi) targets.push({ to: String(t.to), lo, hi });
    }
    return targets.length ? { label: String(k.label ?? '').slice(0, 24) || 'Knob', targets } : null;
  });
  return out.some(Boolean) ? out : null;
}
// After a module or connection is removed: panel knobs let go of what's gone (as on reloading).
export function prunePanel(patch) {
  if (!patch.panel) return;
  const panel = cleanPanel(patch.panel, byIdOf(patch), patch.mod);
  if (panel) patch.panel = panel; else delete patch.panel;
}
// Where panel knob k is, 0–1 (null: the sound has nothing on it).
export function panelValue(patch, k) {
  const t = patch.panel?.[k]?.targets[0], f = t && panelTarget(byIdOf(patch), patch.mod, t.to);
  if (!f) return null;
  const a = f.pos(t.lo), b = f.pos(t.hi);
  return Math.min(1, Math.max(0, (f.pos(f.get()) - a) / (b - a)));
}
// Turns panel knob k to x (0–1): changes the patch and returns what changed, as [[id, key, value]]
// for settings and ['mod', index, amount] for connections (sendChanges gives them to a synth).
export function setPanel(patch, k, x) {
  const byId = byIdOf(patch), out = [];
  for (const t of patch.panel?.[k]?.targets || []) {
    const f = panelTarget(byId, patch.mod, t.to);
    if (!f) continue;
    const a = f.pos(t.lo), b = f.pos(t.hi);
    out.push(f.set(f.val(a + Math.min(1, Math.max(0, x)) * (b - a))));
  }
  return out;
}
// Changes from turnKnob, setMacro or setPanel, to a LabSynth.
export function sendChanges(synth, list) {
  for (const [id, key, v] of list) { if (id === 'mod') synth.setMod(key, v); else synth.setParam(id, key, v); }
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
    name: 'Analog Brass', type: 'Brass', voices: 8, volume: 0.66, drift: 0.3,
    about: 'Classic polysynth brass: two saws through a warm ladder filter that opens over the first 70 ms and settles, brighter the harder you play. Each note starts with a quick blip (one saw a little sharp, the other flat). Mod wheel = vibrato.',
    modules: [mod('osc', 'osc1', { wave: 'saw', level: 0.5 }), mod('osc', 'osc2', { wave: 'saw', fine: 7, level: 0.5 }),
      mod('filter', 'filter1', { cutoff: 420, resonance: 1.5, keytrack: 0.5, character: 'analog', drive: 0.2 }),
      mod('env', 'env1', { attack: 0.07, decay: 0.6, sustain: 0.45, release: 0.3, shape: 'analog' }),
      mod('env', 'blip', { attack: 0.001, decay: 0.06, sustain: 0, release: 0.05 }), mod('lfo', 'vib', { rate: 5.5, depth: 0 }),
      mod('amp', 'amp1', { attack: 0.04, decay: 0.4, sustain: 0.85, release: 0.25, velocity: 0.6, shape: 'analog' }),
      mod('chorus', 'chorus1', { rate: 0.5, depth: 0.4, mix: 0.25 }), mod('reverb', 'reverb1', { type: 'hall', size: 1.8, predelay: 15, mix: 0.15 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'chorus1' }, { from: 'chorus1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'env1', to: 'filter1.cutoff', amount: 3600 }, { from: 'vel', to: 'filter1.cutoff', amount: 1500 },
      { from: 'blip', to: 'osc1.pitch', amount: 25 }, { from: 'blip', to: 'osc2.pitch', amount: -25 },
      { from: 'vib', to: 'osc1.pitch', amount: 30 }, { from: 'vib', to: 'osc2.pitch', amount: 30 }, { from: 'wheel', to: 'vib.depth', amount: 1 }],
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
    name: 'Soft Pad', type: 'Pad', voices: 10, volume: 0.8, drift: 0.35,
    about: 'A warm, slowly breathing analog pad: two detuned saws and a triangle an octave down through a ladder filter that a slow free-running LFO moves (so each chord catches it somewhere else), an ensemble and a moving reverb. Mod wheel = vibrato.',
    modules: [mod('osc', 'osc1', { wave: 'saw', fine: -6, level: 0.4 }), mod('osc', 'osc2', { wave: 'saw', fine: 6, level: 0.4 }),
      mod('osc', 'osc3', { wave: 'triangle', octave: -1, level: 0.3 }),
      mod('filter', 'filter1', { cutoff: 1100, resonance: 1.5, keytrack: 0.3, character: 'analog', drive: 0.1 }),
      mod('lfo', 'lfo1', { rate: 0.13, restart: 'free' }), mod('lfo', 'lfo2', { rate: 5.5, depth: 0 }),
      mod('amp', 'amp1', { attack: 1.2, decay: 1, sustain: 0.9, release: 2, shape: 'analog' }),
      mod('chorus', 'chorus1', { mode: 'ensemble', rate: 0.5, depth: 0.6, mix: 0.4 }), mod('reverb', 'reverb1', { type: 'lush', size: 5, motion: 0.5, mix: 0.35 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'osc3', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'chorus1' }, { from: 'chorus1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'filter1.cutoff', amount: 600 }, { from: 'lfo2', to: 'osc1.pitch', amount: 25 },
      { from: 'wheel', to: 'lfo2.depth', amount: 1 }, { from: 'lfo2', to: 'osc2.pitch', amount: 25 }],
  }),
  cleanPatch({
    name: 'PWM Strings', type: 'Strings', voices: 8, volume: 0.19, drift: 0.3,
    about: 'Eighties polysynth strings from pulse waves whose widths are swept by two free-running LFOs at different speeds (the shimmer), a ladder filter that opens a little as each chord swells, and a bright chorus.',
    modules: [mod('osc', 'osc1', { wave: 'pulse', pw: 0.5, level: 0.45 }), mod('osc', 'osc2', { wave: 'pulse', pw: 0.5, fine: -6, level: 0.35 }),
      mod('lfo', 'lfo1', { wave: 'triangle', rate: 0.7, restart: 'free' }), mod('lfo', 'lfo2', { wave: 'triangle', rate: 0.53, phase: 0.5, restart: 'free' }),
      mod('filter', 'filter1', { cutoff: 2000, resonance: 1, keytrack: 0.5, character: 'analog' }),
      mod('env', 'env1', { attack: 0.4, decay: 1.5, sustain: 0.6, release: 1 }),
      mod('amp', 'amp1', { attack: 0.3, decay: 0.5, sustain: 0.95, release: 1 }),
      mod('chorus', 'chorus1', { rate: 0.5, depth: 0.6, mix: 0.5 }), mod('reverb', 'reverb1', { size: 3, mix: 0.25 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'chorus1' }, { from: 'chorus1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'osc1.pw', amount: 0.3 }, { from: 'lfo2', to: 'osc2.pw', amount: 0.3 }, { from: 'env1', to: 'filter1.cutoff', amount: 900 }],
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
    name: 'Space Pad', type: 'Pad', voices: 10, volume: 1, drift: 0.3,
    about: 'A pad that drifts around your head (best on headphones): a saw and a synced saw whose pitch slowly wanders (the tone moves while the note stays), random steps on the filter, each note placed somewhere else, into a long moving reverb.',
    modules: [mod('osc', 'osc1', { wave: 'saw', fine: -7, level: 0.56 }), mod('osc', 'osc2', { wave: 'saw', sync: 'on', semi: 7, level: 0.35 }),
      mod('lfo', 'lfo2', { rate: 0.09, restart: 'free' }),
      mod('filter', 'filter1', { slope: '12', cutoff: 1800, resonance: 1 }), mod('lfo', 'lfo1', { wave: 'random', rate: 2, depth: 1 }),
      mod('amp', 'amp1', { attack: 0.8, decay: 1, sustain: 0.8, release: 3, shape: 'analog' }),
      mod('space', 'space1', { spread: 150, distance: 2 }), mod('reverb', 'reverb1', { type: 'lush', size: 7, motion: 0.8, mix: 0.4 })],
    audio: [{ from: 'osc1', to: 'filter1' }, { from: 'osc2', to: 'filter1' }, { from: 'filter1', to: 'amp1' },
      { from: 'amp1', to: 'space1' }, { from: 'space1', to: 'reverb1' }, { from: 'reverb1', to: 'out' }],
    mod: [{ from: 'lfo1', to: 'filter1.cutoff', amount: 500 }, { from: 'lfo2', to: 'osc2.pitch', amount: 700 }],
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
