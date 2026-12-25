// The demo songs (Dec 2026; they replaced the first Demo, which the user didn't like): the song the
// Song tab opens with the first time is the first one; all of them are in the Library (factory
// songs, ▶ to hear them there) and Open → Demo songs. Each is in its own genre and shows what a
// song is made of here: a chord track that the bass, keys and pads follow, a melody written out
// against it, sections that bring parts in and out, a fill at the end of a section, and a mix with
// sends and ducking. Every sound is a factory Sound Lab sound, so they play without any hardware.
// Levels set from each track's loudness alone over 8 bars (songrender.js measureBalance): drums
// near −14 LUFS, bass and lead a few dB under, pads and figures under those.
import { newSong, addTrack, cleanPattern, cleanInst, drumStep, normalizeSong } from './model.js';
import { FACTORY } from '../lab/sounds.js';
import { MIX } from './starter.js';

// Drum notes (the kits' standard pads).
const K = 36, RIM = 37, SN = 38, CL = 39, CH = 42, OH = 46, LT = 45, MT = 47, HT = 48, CR = 49, RD = 51;
const pat = (length, steps) => cleanPattern({ length, steps });
const n = (i, notes, vel = 96, len = 1, gate = 60) => ({ i, notes: [].concat(notes), vel, gate, len });
// A melody from [step, note, length] (gate 90 so the notes join), louder on the beat.
const line = list => list.map(([i, note, len, vel]) => n(i, note, vel ?? (i % 4 ? 84 : 98), len, 90));
// A drum bar from { note: [[step, vel], ...] }.
const kit = (length, lanes) => {
  const at = new Map();
  for (const [note, hits] of Object.entries(lanes)) for (const [i, vel] of hits) (at.get(i) || at.set(i, []).get(i)).push([+note, vel]);
  return pat(length, [...at.keys()].sort((a, b) => a - b).map(i => drumStep(i, at.get(i))));
};
// Hats on every step from `from`, every `every` steps, with an accent pattern.
const hats = (every, vels, from = 0, length = 16) => Array.from({ length: Math.ceil((length - from) / every) }, (_, k) => [from + k * every, vels[k % vels.length]]);

function start(fields) {
  const song = newSong();
  Object.assign(song, { tracks: [], song: [], ...fields });
  const track = (name, role, sound, job, more = {}) => {
    const m = MIX[job], patch = FACTORY.find(p => p.name === sound);
    if (!patch) throw new Error(`demo: no factory sound "${sound}"`);
    return addTrack(song, { name, role, mode: 'steps', inst: cleanInst({ name: sound, patch }),
      vol: m.vol, reverb: m.reverb || 0, delay: m.delay || 0, duck: m.duck || 0, ...more });
  };
  return { song, track };
}

// ---- Rainy Window: lo-fi hip hop ----
// D dorian at 84 with a heavy swing: a dusty boom-bap beat with ghost notes, a round, rubbery bass,
// a cassette-worn electric piano on rootless ninth chords, a synth-sax hook and record crackle.
// (The user disliked Finger Bass and Vibraphone here, Dec 2026.)
function rainyWindow() {
  const { song, track } = start({ name: 'Rainy Window', bpm: 84, swing: 62, scale: { root: 2, type: 'dorian' }, chords: 'Dm9 | G13 | Fmaj7 | Em7 A7' });

  const drums = track('Drums', 'drums', 'Dusty Kit', 'beat', { sidechain: true, vol: 90 });
  drums.patterns.A = kit(16, { [K]: [[0, 112], [7, 74], [10, 104]], [SN]: [[4, 108], [12, 112]], [RIM]: [[14, 38]],
    [CH]: [...hats(2, [72, 50, 64, 50]), [15, 34]] });
  drums.patterns.B = kit(16, { [K]: [[0, 112], [3, 66], [10, 104], [11, 80]], [SN]: [[4, 108], [9, 34], [12, 112]],
    [CH]: hats(2, [72, 50, 64, 50]).filter(([i]) => i !== 14), [OH]: [[14, 62]] });
  drums.patterns.C = kit(16, { [K]: [[0, 112], [10, 100]], [SN]: [[4, 108], [12, 104], [13, 60], [14, 78], [15, 92]], [CH]: hats(2, [70, 48], 0, 12) });

  // Written over D (the tonic): it moves to each chord's root.
  const bass = track('Bass', 'bass', 'Elastic Bass', 'bass', { follow: 'move' });
  bass.patterns.A = pat(16, [n(0, 38, 108, 3, 90), n(6, 38, 70, 1, 70), n(7, 45, 90, 2, 90), n(10, 41, 96, 3, 90), n(14, 36, 78, 2, 80)]);

  // Rootless voicings (F A C E over D): they become each chord's nearest notes.
  const keys = track('Keys', 'chords', 'Cassette Keys', 'chords', { follow: 'fit', pan: -0.15 });
  const v = [53, 57, 60, 64];
  keys.patterns.A = pat(16, [n(0, v, 84, 3, 90), n(6, v, 66, 2, 80), n(11, v, 78, 5, 90)]);
  keys.patterns.B = pat(16, [n(0, v, 76, 16, 100)]);

  // The hook, four bars written against the four chords (it doesn't follow them).
  const vibes = track('Reed', 'lead', 'Reed Lead', 'lead', { pan: 0.2 });
  vibes.patterns.A = pat(64, line([
    [0, 69, 2], [3, 72, 1], [4, 74, 3], [8, 76, 2], [10, 74, 2], [12, 69, 4],
    [16, 71, 2], [19, 74, 1], [20, 77, 4], [24, 76, 2], [26, 74, 6],
    [32, 72, 2], [35, 76, 1], [36, 81, 3], [40, 79, 2], [42, 76, 2], [44, 72, 4],
    [48, 71, 2], [51, 74, 1], [52, 76, 4], [56, 73, 4], [60, 69, 4, 76]]));

  const dust = track('Crackle', 'pad', 'Vinyl Dust', 'held', { vol: 108 });
  dust.patterns.A = pat(16, [n(0, 72, 90, 16, 100)]);

  //            Drums Bass  Keys Reed Crackle
  song.song = [
    { name: 'Intro', bars: 4, play: [null, null, 'B', null, 'A'] },
    { name: 'Verse', bars: 8, play: ['A', 'A', 'A', null, 'A'] },
    { name: 'Hook', bars: 8, play: ['B', 'A', 'A', 'A', 'A'], fill: ['C', null, null, null, null] },
    { name: 'Break', bars: 4, play: [null, null, 'B', 'A', 'A'] },
    { name: 'Hook 2', bars: 8, play: ['B', 'A', 'A', 'A', 'A'], fill: ['C', null, null, null, null] },
    { name: 'Out', bars: 4, play: [null, null, 'B', null, 'A'] },
  ];
  return normalizeSong(song);
}

// ---- Night Drive: synthwave ----
// F# minor at 100, straight: a gritty drum machine with big backbeats, an octave-jumping sequenced
// bass, shimmering pulse-wave strings, a bright sequence bouncing on the dotted eighth and a wide
// supersaw lead.
function nightDrive() {
  const { song, track } = start({ name: 'Night Drive', bpm: 100, swing: 50, scale: { root: 6, type: 'minor' }, chords: 'F#m | D | A | E' });

  const drums = track('Drums', 'drums', 'DMX Kit', 'beat', { sidechain: true, vol: 120 }); // a quiet kit: +10 dB
  drums.patterns.A = kit(16, { [K]: [[0, 118], [8, 112]], [SN]: [[4, 116], [12, 116]], [CL]: [[4, 84], [12, 84]], [CH]: hats(2, [80, 56]) });
  drums.patterns.B = kit(16, { [K]: [[0, 118], [8, 112], [10, 96]], [SN]: [[4, 116], [12, 116]], [CL]: [[4, 84], [12, 84]], [CH]: hats(1, [84, 46, 64, 46]), [OH]: [[14, 70]] });
  drums.patterns.C = kit(16, { [K]: [[0, 118], [8, 110]], [SN]: [[4, 116], [8, 90], [10, 96]], [HT]: [[12, 104], [13, 96]], [MT]: [[14, 100]], [LT]: [[15, 108]] });
  drums.patterns.D = kit(16, { [K]: [[0, 118]], [CR]: [[0, 96]] });

  // Eighths jumping octaves on F#, moved to each chord's root.
  const bass = track('Bass', 'bass', 'Sequenced Octave Bass', 'bass', { follow: 'move' });
  bass.patterns.A = pat(16, Array.from({ length: 8 }, (_, k) => n(k * 2, k % 2 ? 42 : 30, k % 2 ? 84 : 108, 1, 60)));
  bass.patterns.B = pat(16, Array.from({ length: 16 }, (_, k) => n(k, k % 4 === 2 ? 42 : 30, k % 4 ? 80 : 110, 1, 55)));

  const strings = track('Strings', 'pad', 'PWM Strings', 'pad', { follow: 'fit' });
  strings.patterns.A = pat(16, [n(0, [54, 57, 61, 66], 82, 16, 100)]);

  // A broken chord in sixteenths; its echoes fill the gaps.
  const seq = track('Sequence', 'arp', 'Bright Poly Sequence', 'arp', { follow: 'fit', pan: 0.25 });
  seq.patterns.A = pat(16, [66, 69, 73, 69, 78, 73, 69, 73].flatMap((note, k) => [n(k * 2, note, k % 2 ? 68 : 90)]));

  const lead = track('Lead', 'lead', 'Drifting Supersaw', 'lead', { vol: 70 });
  lead.patterns.A = pat(64, line([
    [0, 73, 3], [3, 71, 1], [4, 69, 2], [6, 71, 2], [8, 66, 8],
    [16, 69, 3], [19, 71, 1], [20, 73, 2], [22, 74, 2], [24, 78, 6], [30, 76, 2],
    [32, 76, 3], [35, 73, 1], [36, 69, 4], [40, 73, 2], [42, 76, 2], [44, 81, 4],
    [48, 80, 6], [54, 76, 2], [56, 71, 4], [60, 68, 4, 78]]));

  //            Drums Bass Strings Seq  Lead
  song.song = [
    { name: 'Intro', bars: 4, play: [null, null, 'A', 'A', null] },
    { name: 'Drive', bars: 8, play: ['A', 'A', 'A', 'A', null], fill: ['C', null, null, null, null] },
    { name: 'Theme', bars: 8, play: ['B', 'B', 'A', 'A', 'A'] },
    { name: 'Break', bars: 4, play: ['D', 'A', 'A', null, null], fill: ['C', null, null, null, null] },
    { name: 'Theme 2', bars: 8, play: ['B', 'B', 'A', 'A', 'A'] },
    { name: 'Out', bars: 4, play: ['D', null, 'A', 'A', null] },
  ];
  return normalizeSong(song);
}

// ---- Warehouse: deep house ----
// C minor at 122: a four-on-the-floor 909 with open hats on the off-beats, a round bass that
// leaves the downbeat to the kick, warm minor-ninth stabs, a pad that ducks under the kick and a
// small bell hook with echoes.
function warehouse() {
  const { song, track } = start({ name: 'Warehouse', bpm: 122, swing: 56, scale: { root: 0, type: 'minor' }, chords: 'Cm9 | Cm9 | Fm9 | Gm7' });

  const drums = track('Drums', 'drums', '909 Kit', 'beat', { sidechain: true });
  const four = [[0, 118], [4, 116], [8, 118], [12, 116]];
  drums.patterns.A = kit(16, { [K]: four, [CL]: [[4, 100], [12, 100]], [OH]: [[2, 78], [6, 72], [10, 78], [14, 72]], [CH]: hats(4, [44], 3) });
  drums.patterns.B = kit(16, { [K]: four, [CL]: [[4, 100], [12, 100]], [OH]: [[2, 80], [6, 74], [10, 80], [14, 74]],
    [CH]: hats(2, [46, 38], 1), [RIM]: [[7, 56], [13, 48]], [RD]: hats(4, [52], 0) });
  drums.patterns.C = kit(16, { [K]: four, [SN]: [[8, 50], [9, 56], [10, 62], [11, 68], [12, 76], [13, 84], [14, 94], [15, 104]] });
  drums.patterns.D = kit(16, { [K]: four, [CH]: hats(2, [54, 40], 0) });

  // Off the downbeat, written over C, moved to each chord's root.
  const bass = track('Bass', 'bass', 'Sub Bass', 'bass', { follow: 'move', vol: 104 });
  bass.patterns.A = pat(16, [n(2, 36, 104, 2, 80), n(6, 36, 88, 1, 70), n(7, 48, 78, 1, 60), n(10, 36, 104, 2, 80), n(13, 43, 84, 1, 70), n(14, 46, 92, 2, 80)]);

  // Rootless minor-ninth stabs (Eb G Bb D over C).
  const keys = track('Stabs', 'chords', 'Warm Keys', 'chords', { follow: 'fit', pan: -0.2, vol: 72 });
  const v = [51, 55, 58, 62];
  keys.patterns.A = pat(16, [n(3, v, 92, 2, 60), n(6, v, 76, 1, 50), n(10, v, 96, 3, 60), n(14, v, 70, 1, 50)]);

  const pad = track('Pad', 'pad', 'Soft Pad', 'pad', { follow: 'fit', duck: 0.45 });
  pad.patterns.A = pat(16, [n(0, [48, 55, 58, 63], 74, 16, 100)]);

  const bell = track('Bell', 'arp', 'Steel Pluck', 'arp', { follow: 'fit', pan: 0.3, delay: 0.25 });
  bell.patterns.A = pat(32, [n(0, 75, 92), n(3, 79, 78), n(6, 82, 86), n(10, 79, 74), n(16, 75, 88), n(19, 79, 74), n(22, 84, 90), n(26, 82, 76), n(28, 79, 70)]);

  //            Drums Bass Stabs Pad  Bell
  song.song = [
    { name: 'Intro', bars: 8, play: ['D', null, null, 'A', null] },
    { name: 'Groove', bars: 8, play: ['A', 'A', 'A', null, null] },
    { name: 'Lift', bars: 8, play: ['B', 'A', 'A', 'A', 'A'], fill: ['C', null, null, null, null] },
    { name: 'Break', bars: 8, play: [null, null, 'A', 'A', 'A'], fill: ['C', null, null, null, null] },
    { name: 'Peak', bars: 8, play: ['B', 'A', 'A', 'A', 'A'] },
    { name: 'Out', bars: 8, play: ['D', 'A', null, null, null] },
  ];
  return normalizeSong(song);
}

export const DEMOS = [
  { id: 'rainy-window', name: 'Rainy Window', about: 'Lo-fi hip hop: a dusty swung beat, a round rubbery bass, worn electric piano and a synth-sax hook. D dorian, 84 BPM.', make: rainyWindow },
  { id: 'night-drive', name: 'Night Drive', about: 'Synthwave: big drum-machine backbeats, an octave-jumping bass, pulse-wave strings and a supersaw lead. F# minor, 100 BPM.', make: nightDrive },
  { id: 'warehouse', name: 'Warehouse', about: 'Deep house: a four-on-the-floor 909, a round bass, minor-ninth stabs, a ducking pad and a bell hook. C minor, 122 BPM.', make: warehouse },
];
// A demo song by id (or name); the first one when not found.
export function demoSong(id = null) {
  const d = DEMOS.find(x => x.id === id || x.name === id) || DEMOS[0];
  return d.make();
}
