// The song the sequencer opens with the first time (and Open → Demo song): six tracks on Sound Lab
// sounds, in A minor over Am | F | C | G, arranged in sections. It shows what a song is made of
// here: a chord track that the bass, keys, strings and bells follow, a melody written out against
// it, a drum fill at the end of a section, and a mix with sends and ducking.
import { newSong, addTrack, cleanPattern, cleanInst, drumStep, normalizeSong } from './model.js';
import { FACTORY } from '../lab/sounds.js';
import { MIX } from './starter.js';

const K = 36, SN = 38, CL = 39, CH = 42, OH = 46, CR = 49, LT = 45, HT = 48;
const pat = (length, steps) => cleanPattern({ length, steps });
const n = (i, notes, vel = 96, len = 1, gate = 60) => ({ i, notes: [].concat(notes), vel, gate, len });

export function demoSong() {
  const song = newSong();
  Object.assign(song, { name: 'Demo', bpm: 116, swing: 54, scale: { root: 9, type: 'minor' }, chords: 'Am | F | C | G', tracks: [], song: [] });
  const track = (name, role, sound, job, more = {}) => {
    const m = MIX[job];
    return addTrack(song, { name, role, mode: 'steps', inst: cleanInst({ name: sound, patch: FACTORY.find(p => p.name === sound) }),
      vol: m.vol, reverb: m.reverb || 0, delay: m.delay || 0, duck: m.duck || 0, ...more });
  };

  // Drums. A: kick on every beat, clap on 2 and 4, hats with the off-beats louder. B: the same with
  // an open hat before each backbeat and a ghost snare. C: one bar that builds on the toms and snare.
  const drums = track('Drums', 'drums', '909 Kit', 'beat', { sidechain: true });
  const beat = busy => pat(16, Array.from({ length: 16 }, (_, i) => {
    const hits = [];
    if (i % 4 === 0) hits.push([K, 118]);
    if (i === 4 || i === 12) hits.push([CL, 104]);
    if (busy && (i === 2 || i === 10)) hits.push([OH, 78]); else if (i % 2 === 0) hits.push([CH, i % 4 === 2 ? 92 : 64]); else if (busy || i % 4 === 3) hits.push([CH, 42]);
    if (busy && (i === 7 || i === 15)) hits.push([SN, 46]);
    if (!busy && i === 14) hits.push([K, 84]);
    return hits.length ? drumStep(i, hits) : null;
  }).filter(Boolean));
  drums.patterns.A = beat(false);
  drums.patterns.B = beat(true);
  drums.patterns.C = pat(16, [drumStep(0, [[K, 118], [CR, 96]]), drumStep(4, [[K, 110], [HT, 88]]), drumStep(6, [[HT, 80]]), drumStep(8, [[K, 110], [LT, 92]]), drumStep(10, [[LT, 86]]),
    drumStep(12, [[SN, 96]]), drumStep(13, [[SN, 70]]), drumStep(14, [[SN, 104]]), drumStep(15, [[SN, 112]])]);

  // Bass, written over A: it moves to each chord's root as the song plays.
  const bass = track('Bass', 'bass', 'Machine Bass', 'bass', { follow: 'move' });
  bass.patterns.A = pat(16, [n(0, 33, 110, 2, 70), n(3, 33, 84), n(6, 45, 98), n(8, 33, 106, 2, 70), n(11, 40, 88), n(14, 43, 94)]);
  bass.patterns.B = pat(16, [0, 2, 4, 6, 8, 10, 12, 14].map((i, k) => n(i, [33, 33, 45, 33, 33, 40, 43, 45][k], k % 2 ? 86 : 108, 1, 55)));

  // Keys: off-beat stabs. Strings: one chord held through the bar. Both fit their notes to the chord.
  const keys = track('Keys', 'chords', 'Suitcase Keys', 'chords', { follow: 'fit', pan: -0.2 });
  keys.patterns.A = pat(16, [n(2, [57, 60, 64], 88), n(6, [57, 60, 64], 74), n(11, [60, 64, 69], 92, 2, 80)]);
  keys.patterns.B = pat(16, [n(0, [57, 60, 64], 96, 3, 80), n(6, [60, 64, 69], 78), n(10, [57, 60, 64], 86), n(14, [60, 64, 69], 72)]);
  const strings = track('Strings', 'pad', 'String Ensemble', 'pad', { follow: 'fit' });
  strings.patterns.A = pat(16, [n(0, [45, 52, 57, 60], 80, 16, 100)]);

  // Bells: the chord's notes in eighths, up and back. They fit to the chord too.
  const bells = track('Bells', 'arp', 'Glass Bell', 'arp', { follow: 'fit', pan: 0.25 });
  bells.patterns.A = pat(16, [69, 72, 76, 72, 81, 76, 72, 76].map((note, k) => n(k * 2, note, k % 4 ? 70 : 92)));
  bells.patterns.B = pat(16, [n(0, 81, 94, 1), n(6, 76, 76), n(8, 84, 88), n(14, 76, 70)]);

  // The melody, four bars written against the four chords (it doesn't follow the chord track).
  const lead = track('Lead', 'lead', 'Nostalgic Lead', 'lead');
  lead.patterns.A = pat(64, [
    n(0, 76, 100, 3, 90), n(4, 74, 84, 2, 90), n(6, 72, 88, 2, 90), n(8, 69, 96, 6, 80),
    n(16, 69, 90, 2, 90), n(20, 72, 86, 2, 90), n(22, 74, 90, 2, 90), n(24, 72, 98, 4, 90), n(28, 69, 82, 4, 70),
    n(32, 67, 92, 3, 90), n(36, 72, 86, 2, 90), n(38, 76, 92, 2, 90), n(40, 79, 104, 6, 80),
    n(48, 74, 96, 4, 90), n(52, 71, 86, 4, 90), n(56, 67, 84, 4, 90), n(60, 71, 90, 4, 60)]);

  //            Drums Bass  Keys  Strings Bells Lead
  song.song = [
    { name: 'Intro', bars: 4, play: [null, null, null, 'A', 'A', null] },
    { name: 'A', bars: 8, play: ['A', 'A', null, 'A', 'A', null], fill: ['C', null, null, null, null, null] },
    { name: 'B', bars: 8, play: ['B', 'B', 'A', 'A', null, 'A'] },
    { name: 'Break', bars: 4, play: [null, null, 'B', 'A', 'B', null], fill: ['C', null, null, null, null, null] },
    { name: 'C', bars: 8, play: ['B', 'B', 'A', 'A', 'A', 'A'] },
    { name: 'Out', bars: 4, play: [null, 'A', null, 'A', 'B', null] },
  ];
  return normalizeSong(song);
}
