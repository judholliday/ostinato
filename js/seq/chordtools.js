// The chord track and the song together (no DOM): finding the chords a song's notes outline, and
// ranking suggested progressions by how well they fit what's written. chords.js does the music.
import { renderSong } from './midifile.js';
import { meterAt, barTicks } from './model.js';
import { findChords, progressionFit } from './chords.js';

// Every bar of the song in order: [{ tick, len }] (sections in their own meters).
export function songBars(song) {
  const bars = [];
  let tick = 0;
  song.song.forEach((sec, si) => {
    const len = barTicks(meterAt(song, si));
    for (let b = 0; b < sec.bars; b++) { bars.push({ tick, len }); tick += len; }
  });
  return bars;
}

// The notes heard from the song's pitched tracks (drums and muted tracks left out; chords as they
// are now, so a following track counts where it sounds). → { notes: [{ tick, dur, note }], used: [ti] }
export function songNotes(song, only = null) {
  const r = renderSong(song), notes = [], used = [];
  song.tracks.forEach((t, ti) => {
    if (t.role === 'drums' || t.mute || (only && !only.includes(ti))) return;
    const ns = r.tracks[ti]?.notes || [];
    if (!ns.length) return;
    used.push(ti);
    for (const n of ns) notes.push({ tick: n.tick, dur: Math.max(1, n.dur), note: n.note });
  });
  return { notes, used };
}

// The chords the song's notes outline: findChords' answer plus which tracks it listened to.
export function findSongChords(song, only = null) {
  const { notes, used } = songNotes(song, only);
  return { ...findChords(notes, songBars(song), song.scale), used };
}

// Suggestions with a `fit` each, best first: how well each fits the parts that play as written
// (tracks that follow fit any progression). `fit` is null when no such part has notes.
export function rankByFit(song, list) {
  const fixed = song.tracks.map((t, ti) => ti).filter(ti => !song.tracks[ti].follow || song.tracks[ti].follow === 'keep');
  const { notes } = songNotes(song, fixed.length ? fixed : [-1]), bars = songBars(song);
  const ranked = list.map(p => ({ ...p, fit: notes.length ? progressionFit(p.text, notes, bars, song.scale) : null }));
  return ranked.some(p => p.fit !== null) ? ranked.sort((a, b) => (b.fit ?? -9) - (a.fit ?? -9)) : ranked;
}
