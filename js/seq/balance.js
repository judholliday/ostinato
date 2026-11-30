// The Mixer's Balance…: suggested track levels. Each computer track is rendered alone over the
// song's fullest section (songrender.js measureBalance) and its loudness measured; the levels
// proposed put the tracks where a mix usually has them against each other (drums loudest, bass
// just under, pads well under). Only a suggestion: the page lists it and applies it on Apply.
// No DOM, no Web Audio (tested in seqtest).
import * as M from './model.js';

// dB against the first drum track. A second drum track (percussion) sits lower.
export const BALANCE_OFFSETS = { drums: 0, bass: -1, lead: -3, chords: -5, arp: -6, pad: -8 };
export const EXTRA_DRUMS = -4;
const MAX_MOVE = 18; // dB: a track measured far off (nearly silent in the section) isn't pushed to 127

// The inverse of M.trackGain: the level (0–127) that gives gain g.
export function volForGain(g) {
  if (!(g > 0)) return 0;
  const v = g <= 1 ? 100 * Math.sqrt(g) : 100 + (g - 1) / 3 * 27;
  return Math.max(0, Math.min(127, Math.round(v)));
}

// The section most tracks play in (audible tracks with notes there), first on a tie; trackNotes[ti]
// = that track's notes with song ticks (renderSong's tracks[ti].notes).
export function fullestSection(song, trackNotes) {
  let tick = 0, best = 0, bestN = -1;
  song.song.forEach((sec, si) => {
    const len = sec.bars * M.barTicks(M.meterAt(song, si));
    const n = song.tracks.filter((t, ti) => M.audible(song, ti) && trackNotes[ti]?.some(x => x.tick >= tick && x.tick < tick + len)).length;
    if (n > bestN) { best = si; bestN = n; }
    tick += len;
  });
  return best;
}

// Each measured track's offset: its role's, extra drum tracks lower.
function offsets(song, tis) {
  let drums = 0;
  return new Map(tis.map(ti => {
    const role = M.roleOf(song.tracks[ti]);
    const off = role === 'drums' ? (drums++ ? EXTRA_DRUMS : 0) : (BALANCE_OFFSETS[role] ?? -3);
    return [ti, off];
  }));
}

// measured: [{ti, lufs}] (finite LUFS of the track alone, at its level now). Returns
// { rows: [{ti, from, to, dB}] }: the tracks' levels against each other follow BALANCE_OFFSETS,
// and where the whole sits is the median of where each track already is, so the mix keeps about its
// loudness and as little as possible moves (a quiet drum track doesn't pull everything down).
// dB = the change (after rounding to a level); tracks within 0.5 dB keep theirs.
export function proposeLevels(song, measured) {
  const ok = measured.filter(m => Number.isFinite(m.lufs));
  if (!ok.length) return { rows: [] };
  const off = offsets(song, ok.map(m => m.ti));
  const at = median(ok.map(m => m.lufs - off.get(m.ti))); // where a 0 dB track would sit
  const rows = ok.map(m => {
    const t = song.tracks[m.ti], from = t.vol;
    const want = Math.max(-MAX_MOVE, Math.min(MAX_MOVE, at + off.get(m.ti) - m.lufs));
    const to = Math.abs(want) < 0.5 ? from : volForGain(M.trackGain(t) * 10 ** (want / 20));
    const dB = to === from ? 0 : 20 * Math.log10(M.trackGain({ vol: to }) / M.trackGain(t));
    return { ti: m.ti, from, to, dB };
  });
  return { rows };
}
function median(xs) {
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
