// What changed between two versions of a song (docs/sharing.md: a newer version that comes back),
// in words, grouped as the song, its tracks and its sections. No DOM (tools/seqtest.mjs).
//
// Tracks are matched by name, then (for the ones left) by position, so a renamed track is "renamed"
// rather than removed and added. Sections are matched by position. Both songs are normalized songs.
import { patternNames, NOTE_NAMES } from './model.js';

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const keyName = sc => (sc ? `${NOTE_NAMES[sc.root] ?? sc.root} ${sc.type}` : 'no scale');
const soundName = t => t.inst?.name || t.sound?.name || (t.out === 'computer' ? t.voice : t.out) || 'none';
const secName = (sec, i) => sec?.name ? `${i + 1} “${sec.name}”` : `${i + 1}`;

// → { song: [text], tracks: [{ name, changes: [text] }], sections: [{ name, changes: [text] }], count }
export function songChanges(before, after) {
  const song = [];
  if (before.name !== after.name) song.push(`renamed “${before.name}” → “${after.name}”`);
  if (before.bpm !== after.bpm) song.push(`tempo ${before.bpm} → ${after.bpm} BPM`);
  if (before.swing !== after.swing) song.push(`swing ${before.swing}% → ${after.swing}%`);
  if (!same(before.scale, after.scale)) song.push(`key ${keyName(before.scale)} → ${keyName(after.scale)}`);
  if (before.meter !== after.meter) song.push(`time ${before.meter} → ${after.meter}`);
  if (before.chords !== after.chords) song.push(!after.chords ? 'chords removed' : after.chords.length <= 48 ? `chords ${after.chords}` : 'chords changed');
  if (!same(before.masterFx, after.masterFx)) song.push(after.masterFx ? `master effects: ${after.masterFx.name || 'changed'}` : 'master effects removed');
  if (!same(before.mix, after.mix)) song.push('shared reverb or delay changed');
  if (!same(before.auto, after.auto)) song.push('automation changed');

  // Tracks: by name, then by position.
  const bt = before.tracks, at = after.tracks, pairOf = new Map(), used = new Set();
  at.forEach((t, i) => { const j = bt.findIndex((b, k) => !used.has(k) && b.name === t.name); if (j >= 0) { pairOf.set(i, j); used.add(j); } });
  at.forEach((t, i) => { if (!pairOf.has(i) && i < bt.length && !used.has(i)) { pairOf.set(i, i); used.add(i); } });
  const tracks = [];
  at.forEach((t, i) => {
    if (!pairOf.has(i)) { tracks.push({ name: t.name, changes: [`added, playing ${soundName(t)}`] }); return; }
    const b = bt[pairOf.get(i)], c = [];
    if (b.name !== t.name) c.push(`renamed from “${b.name}”`);
    if (b.role !== t.role) c.push(`role ${b.role} → ${t.role}`);
    if (b.out !== t.out) c.push(`now plays on ${t.out === 'computer' ? 'the computer' : t.out}`);
    if (!same(b.inst, t.inst) || !same(b.sound, t.sound) || b.voice !== t.voice || b.program !== t.program) {
      c.push(soundName(b) === soundName(t) ? `sound “${soundName(t)}” changed` : `sound ${soundName(b)} → ${soundName(t)}`);
    }
    const names = [...new Set([...patternNames(b), ...patternNames(t)])];
    const added = names.filter(n => !b.patterns[n] && t.patterns[n]), gone = names.filter(n => b.patterns[n] && !t.patterns[n]);
    const edited = names.filter(n => b.patterns[n] && t.patterns[n] && !same(b.patterns[n], t.patterns[n]));
    if (edited.length) c.push(`${edited.length === 1 ? 'pattern' : 'patterns'} ${edited.join(', ')} changed`);
    if (added.length) c.push(`${added.length === 1 ? 'pattern' : 'patterns'} ${added.join(', ')} added`);
    if (gone.length) c.push(`${gone.length === 1 ? 'pattern' : 'patterns'} ${gone.join(', ')} removed`);
    if (b.mode !== t.mode || b.rate !== t.rate || !same(b.pool, t.pool)) c.push('how it plays changed (steps, rate or note pool)');
    if (b.vol !== t.vol) c.push(`level ${b.vol} → ${t.vol}`);
    if (b.pan !== t.pan || b.reverb !== t.reverb || b.delay !== t.delay || b.duck !== t.duck || b.sidechain !== t.sidechain) c.push('mix changed (pan, sends or ducking)');
    if (!same(b.fx, t.fx)) c.push(t.fx ? `effects: ${t.fx.name || 'changed'}` : 'effects removed');
    if (!same(b.feel, t.feel)) c.push('feel changed');
    if (b.follow !== t.follow) c.push(t.follow ? `follows the chords (${t.follow})` : 'no longer follows the chords');
    if (b.mute !== t.mute) c.push(t.mute ? 'muted' : 'unmuted');
    if (c.length) tracks.push({ name: t.name, changes: c });
  });
  bt.forEach((b, j) => { if (![...pairOf.values()].includes(j)) tracks.push({ name: b.name, changes: ['removed'] }); });

  // Sections, by position; what each track plays is named by the track's new name (removed tracks
  // are said once, under tracks).
  const sections = [], bs = before.song, as = after.song;
  as.forEach((sec, i) => {
    const b = bs[i];
    if (!b) { sections.push({ name: secName(sec, i), changes: [`added, ${plural(sec.bars, 'bar')}`] }); return; }
    const c = [];
    if ((b.name || '') !== (sec.name || '')) c.push(sec.name ? `named “${sec.name}”` : 'name removed');
    if (b.bars !== sec.bars) c.push(`${b.bars} → ${plural(sec.bars, 'bar')}`);
    if ((b.meter || '') !== (sec.meter || '')) c.push(`time ${b.meter || 'the song’s'} → ${sec.meter || 'the song’s'}`);
    const plays = [];
    at.forEach((t, ti) => {
      const was = pairOf.has(ti) ? b.play[pairOf.get(ti)] : undefined, now = sec.play[ti];
      if (was === undefined || was === now) return;
      plays.push(`${t.name} ${now === null ? 'silent' : `plays ${now}`}${was === null ? ' (was silent)' : ''}`);
    });
    if (plays.length) c.push(plays.join(', '));
    if (!same(b.fill, sec.fill)) c.push('fills changed');
    if (c.length) sections.push({ name: secName(sec, i), changes: c });
  });
  for (let i = as.length; i < bs.length; i++) sections.push({ name: secName(bs[i], i), changes: ['removed'] });

  return { song, tracks, sections, count: song.length + tracks.length + sections.length };
}

// One line: the first few changes, and how many more ("tempo 116 → 124 BPM; Drums: pattern A changed; 2 more").
export function changeSummary(ch, max = 3) {
  const all = [...ch.song, ...ch.tracks.map(t => `${t.name}: ${t.changes.join(', ')}`), ...ch.sections.map(x => `section ${x.name}: ${x.changes.join(', ')}`)];
  if (!all.length) return 'no changes';
  return all.slice(0, max).join('; ') + (all.length > max ? `; ${all.length - max} more` : '');
}
