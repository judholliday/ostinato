// A jam as a Sequencer song (no page; tools/jamtest.mjs): a track per layer with its sound, a
// section per moment, and for each track one pattern per different set of loops it has across the
// moments. One-way: the jam isn't changed.
//
// A layer's stacked loops become one pattern, long enough for all of them to come round together
// (1 bar + 4 bars = 4 bars; 3 + 4 = 12), up to the longest pattern a track can hold. Each track
// gets the step size its notes sit on best (sixteenths, sixteenth triplets or thirty-seconds),
// and what's still off the grid is kept as each note's timing offset, so loose playing stays loose.
import * as M from '../seq/model.js';
import { typeOf } from '../lab/sounds.js';
import { BAR, snapshot, sameMoment, isEmpty } from './model.js';
import { spanOf, notesOf, pickRate, stepsFromLoops } from '../seq/loops.js';

const ROLE_OF_TYPE = { Drums: 'drums', Bass: 'bass', Pad: 'pad', Strings: 'pad', Keys: 'chords', Organ: 'chords', Brass: 'chords', Arp: 'arp' };
// → { song, notes: [what to know about it] }, or null when nothing is looping in any moment.
export function jamToSong(jam) {
  const now = snapshot(jam), states = jam.moments.map(m => ({ ...m, name: m.name || '' }));
  if (!isEmpty(jam) && !jam.moments.some(m => sameMoment(m, now))) states.push({ ...now, name: '' });
  const used = states.filter(st => st.layers.some(l => l.loops.length));
  if (!used.length) return null;
  const notes = [], song = M.newSong();
  song.name = jam.name.slice(0, 60);
  song.bpm = Math.round(jam.bpm);
  song.tracks = [];
  song.song = used.map(st => ({ bars: 1, play: [], fit: true, ...(st.name ? { name: st.name } : {}) }));
  let cut = false, merged = false;
  jam.layers.forEach((layer, li) => {
    // The different sets of loops this layer has across the moments: one pattern each.
    const sets = [], plays = used.map(st => {
      const loops = st.layers[li]?.loops || [];
      if (!loops.length) return -1;
      const key = JSON.stringify(loops);
      let k = sets.findIndex(s => s.key === key);
      if (k < 0 && sets.length < M.MAX_PATTERNS) { const sp = spanOf(loops); cut ||= sp.cut; merged ||= loops.length > 1; sets.push({ key, loops, span: sp.span, notes: notesOf(loops, sp.span) }); k = sets.length - 1; }
      return k;
    });
    if (!sets.length) return; // a layer never used
    const rate = pickRate(sets), g = layer.level * 1.25, patch = layer.sound.patch;
    const t = M.newTrack(song.tracks.length, { name: M.freeTrackName(song, layer.name), mode: 'steps', rate,
      role: patch.modules.some(m => m.type === 'drums') ? 'drums' : ROLE_OF_TYPE[typeOf(patch)] || 'lead',
      inst: M.cleanInst({ name: layer.sound.name, patch }), vol: Math.round(g <= 1 ? 100 * Math.sqrt(g) : 100 + (g - 1) * 9), mute: !!layer.muted });
    t.patterns = {};
    sets.forEach((s, k) => { t.patterns[M.PATTERN_NAMES[k]] = stepsFromLoops(s.loops, rate); }); // the loops kept, so their timing can still be changed
    for (const name of M.PATTERNS) t.patterns[name] ||= M.newPattern();
    song.tracks.push(t);
    used.forEach((st, si) => {
      const k = plays[si], silent = k < 0 || st.layers[li]?.muted;
      song.song[si].play.push(silent ? null : M.PATTERN_NAMES[k]);
      if (k >= 0) song.song[si].bars = Math.min(M.MAX_SECTION_BARS, Math.max(song.song[si].bars, Math.ceil(sets[k].span / BAR)));
    });
    // The pattern showing on the track: what it plays in the last section it's in.
    const last = [...plays].reverse().find(k => k >= 0);
    t.pattern = M.PATTERN_NAMES[last];
    if (rate !== '1/16') notes.push(`${t.name} is in ${rate === '1/32' ? 'thirty-seconds' : 'sixteenth triplets'}.`);
  });
  if (merged) notes.push('Loops stacked on a layer are one pattern now.');
  if (cut) notes.push('Some loops of different lengths would take more than 16 bars to come round together, so their pattern stops at 16.');
  return { song: M.normalizeSong(song), notes };
}
