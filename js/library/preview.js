// The Library's ▶ (Dec 2026, the user's wish: "play or hear things from the library without
// switching pages"): hears a Sound Lab sound, a pattern, a clip or a song right here, on the
// Library's own AudioContext (which sleeps while nothing sounds, core/audiosleep.js).
//   sound    a short phrase that suits its type (a beat on a kit, a riff on a bass, chords on keys
//            and pads, a melody on the rest), played live
//   clip     its notes as played, on the sound it was played with (a starter sound for its part when
//            that was hardware), played live
//   pattern  twice round, on the starter sound for its part, at its own tempo, rendered
//   song     from the top, a section at a time: each section is rendered offline (the full mix, as
//            Render song does: seq/songrender.js) while the one before plays; their tails overlap
// One thing plays at a time; play() again (or stop()) stops it. onPreview(fn): fn(key | null) when
// what's playing changes. play() resolves with { missing: [hardware tracks not heard] } for a song.
import { LabSynth } from '../lab/engine.js';
import { normalizePatch } from '../lab/patch.js';
import { FACTORY } from '../lab/sounds.js';
import { makeLimiter } from '../core/masterout.js';
import { sleepWhenIdle } from '../core/audiosleep.js';
import { makeAudio } from '../core/audioout.js';
import * as M from '../seq/model.js';
import { STARTER_TRACKS, addStarterTrack, guessClipRole } from '../seq/putclip.js';
import { renderSongAudio, rangeTicks } from '../seq/songrender.js';
import { storage } from '../core/storage.js';

const LEAD = 0.05; // songrender.js: the silence before bar 1 of a render
const SONG_SECONDS = 150; // a song plays this long at most (whole sections)

let ac = null, limiter = null, synth = null, resume = null;
let now = null; // { key, timer, feed, sources }
let token = 0, silenced = 0;
let changed = () => {};
export function onPreview(fn) { changed = fn; }
export const previewing = () => now?.key || null;

function audio() {
  if (!ac) {
    ac = makeAudio('Library');
    limiter = makeLimiter(ac);
    limiter.output.connect(ac.destination);
    synth = new LabSynth(ac, limiter.input);
    resume = sleepWhenIdle(ac, { tap: limiter.output, busy: () => !!now });
  }
  return resume();
}

export function stop() {
  token++;
  if (!now) return;
  clearTimeout(now.timer);
  clearInterval(now.feed);
  for (const s of now.sources) { try { s.stop(); } catch { /* not started */ } }
  if (synth) { synth.silence(); silenced = performance.now(); }
  now = null;
  changed(null);
}

// Plays the Library entry `e` (core/library.js); stops it if it's the one playing.
export async function play(e) {
  if (now?.key === e.key) { stop(); return; }
  stop();
  const mine = ++token;
  await audio();
  if (mine !== token) return {};
  now = { key: e.key, sources: [], timer: null, feed: null };
  changed(e.key);
  try {
    if (e.kind === 'sound') await playNotes(soundPhrase(e), patchOf(e), mine);
    else if (e.kind === 'clip') await playClip(e.item, mine);
    else if (e.kind === 'pattern') return await playSong(patternSong(e.item), mine);
    else if (e.kind === 'song') return await playSong(e.source === 'factory' ? e.item.song : await storage.get('sequences', e.file), mine);
  } catch (err) {
    if (mine === token) stop();
    throw err;
  }
  return {};
}
export const canPreview = e => (e.kind === 'sound' && e.instrument === 'synth') || ['pattern', 'clip', 'song'].includes(e.kind);

// ---- live notes (sounds, clips) ----

const patchOf = e => normalizePatch(e.item.sound?.patch || e.item.patch).patch;
// [note, vel, start s, length s] played on `patch`, fed to the synth a second ahead (a long clip
// would otherwise make every note's nodes at once).
async function playNotes(notes, patch, mine) {
  // silence() rebuilds the synth's effects 80 ms later: start after that.
  const wait = 100 - (performance.now() - silenced);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  if (mine !== token) return;
  synth.setPatch(patch);
  await synth.loading;
  if (mine !== token) return;
  const t0 = ac.currentTime + 0.08;
  let next = 0;
  const feed = () => {
    const ahead = ac.currentTime - t0 + 1.2;
    while (next < notes.length && notes[next][2] < ahead) { const [note, vel, at, len] = notes[next++]; synth.play(note, vel, t0 + at, Math.max(0.03, len)); }
  };
  feed();
  now.feed = setInterval(feed, 250);
  const end = notes.reduce((a, n) => Math.max(a, n[2] + n[3]), 0);
  // Done once the last note and its release (and echoes) have had time to ring.
  now.timer = setTimeout(() => { if (mine === token) stop(); }, (end + 2.5) * 1000 + 80);
}

// A phrase that shows what the sound is for, at 100 BPM: [note, vel, beat, beats].
const PHRASES = {
  Drums: [[36, 112, 0, 0.25], [42, 70, 0.5, 0.2], [38, 108, 1, 0.25], [42, 70, 1.5, 0.2], [36, 104, 2, 0.25], [36, 86, 2.5, 0.25], [38, 108, 3, 0.25], [46, 74, 3.5, 0.4],
    [36, 112, 4, 0.25], [42, 70, 4.5, 0.2], [38, 108, 5, 0.25], [42, 64, 5.5, 0.2], [36, 104, 6, 0.25], [45, 90, 6.5, 0.25], [48, 96, 7, 0.25], [49, 100, 7.5, 1]],
  Bass: [[33, 110, 0, 0.7], [33, 84, 0.75, 0.25], [45, 96, 1, 0.45], [33, 100, 1.5, 0.45], [36, 104, 2, 0.7], [38, 90, 3, 0.45], [40, 96, 3.5, 0.45],
    [29, 110, 4, 0.7], [29, 84, 4.75, 0.25], [41, 96, 5, 0.45], [31, 104, 6, 0.7], [43, 92, 7, 0.9]],
  chords: [[[57, 60, 64], 92, 0, 1.75], [[53, 57, 60], 86, 2, 1.75], [[55, 59, 62], 90, 4, 3.5]],
  held: [[[57, 60, 64, 69], 86, 0, 3.8], [[53, 57, 60, 65], 82, 4, 3.8]],
  melody: [[69, 96, 0, 0.45], [72, 84, 0.5, 0.45], [76, 100, 1, 0.9], [74, 86, 2, 0.45], [72, 84, 2.5, 0.45], [69, 96, 3, 1.4], [67, 84, 4.5, 0.45], [69, 100, 5, 2]],
  FX: [[60, 100, 0, 3]],
};
const PHRASE_OF = { Drums: 'Drums', Bass: 'Bass', Keys: 'chords', Organ: 'chords', Brass: 'chords', Pad: 'held', Strings: 'held', FX: 'FX' };
function soundPhrase(e) {
  const kind = PHRASE_OF[e.type] || 'melody', beat = 60 / 100, up = e.type === 'Bell' ? 12 : 0;
  return PHRASES[kind].flatMap(([notes, vel, at, len]) => [].concat(notes).map(note => [note + up, vel, at * beat, len * beat]));
}

function playClip(c, mine) {
  const tick = 60 / ((c.bpm || 120) * M.TICKS_PER_BEAT);
  const notes = (c.notes || []).map(n => [n.note, n.vel, n.pos * tick, n.len * tick]).sort((a, b) => a[2] - b[2]);
  let patch = c.sound?.kind === 'lab' && c.sound.patch;
  if (!patch) { const role = guessClipRole(c.notes || []); patch = FACTORY.find(p => p.name === (STARTER_TRACKS[role] || STARTER_TRACKS.lead).sound); }
  if (!notes.length) throw new Error('it has no notes');
  return playNotes(notes, normalizePatch(patch).patch, mine);
}

// ---- rendered (patterns, songs) ----

// A one-track song holding the pattern, on its part's starter sound: twice round (at least 2 bars).
export function patternSong(p) {
  const song = M.newSong();
  Object.assign(song, { name: p.name, bpm: p.bpm || 110, tracks: [], song: [] });
  if (p.key) song.scale = p.key;
  const t = addStarterTrack(song, STARTER_TRACKS[p.role] ? p.role : 'lead', p.name);
  t.rate = M.RATES[p.rate] ? p.rate : '1/16';
  t.mode = p.mode === 'pool' ? 'pool' : 'steps';
  if (t.mode === 'pool') t.pool = { ...t.pool, notes: p.pool?.length ? p.pool : [57, 60, 64] };
  t.patterns.A = M.cleanPattern({ length: p.length, steps: p.steps });
  const bars = Math.max(1, Math.ceil(p.length * M.RATES[t.rate] / M.barTicks('4/4')));
  song.song = [{ bars: Math.min(16, Math.max(2, bars * 2)), play: ['A'] }];
  return M.normalizeSong(song);
}

async function playSong(song, mine) {
  song = M.normalizeSong(song);
  const tickS = 60 / (song.bpm * M.TICKS_PER_BEAT);
  // Sections in order until SONG_SECONDS, cut into chunks of 4 bars (2 for the first, so the
  // sound starts quickly and the rest is rendered while it plays).
  const chunks = [];
  let total = 0;
  song.song.forEach((sec, si) => {
    const { fromTick, toTick } = rangeTicks(song, si, si + 1), bar = M.barTicks(M.meterAt(song, si));
    for (let a = fromTick; a < toTick && total < SONG_SECONDS;) {
      const b = Math.min(toTick, a + (chunks.length ? 4 : 2) * bar);
      chunks.push([a, b]);
      total += (b - a) * tickS;
      a = b;
    }
  });
  if (!chunks.length) throw new Error('it has no sections');
  let t0 = null, missing = [];
  for (let i = 0; i < chunks.length; i++) {
    const [a, b] = chunks[i];
    const out = await renderSongAudio(song, { fromTick: a, toTick: b, ending: 'ring', tail: 2.5, target: null, sampleRate: ac.sampleRate });
    if (mine !== token) return;
    missing = out.missing;
    if (i === 0) {
      if (!out.mix) throw new Error(missing.length ? `its first part plays on hardware (${missing.join(', ')}): open it in Song` : 'its first part is silent');
      t0 = ac.currentTime + 0.1;
    }
    if (out.mix) {
      const buf = ac.createBuffer(2, out.mix[0].length, out.sampleRate);
      buf.copyToChannel(out.mix[0], 0); buf.copyToChannel(out.mix[1], 1);
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.connect(ac.destination); // already through the limiter (renderSongAudio)
      const at = t0 + (a - chunks[0][0]) * tickS - LEAD;
      src.start(Math.max(ac.currentTime, at), Math.max(0, ac.currentTime - at));
      now.sources.push(src);
    }
    // Render the next one straight away, but no more than 20 s ahead of what's heard.
    const ahead = t0 + (b - chunks[0][0]) * tickS - ac.currentTime;
    if (i + 1 < chunks.length && ahead > 20) await new Promise(r => { now.timer = setTimeout(r, (ahead - 20) * 1000); });
    if (mine !== token) return;
  }
  const end = t0 + (chunks[chunks.length - 1][1] - chunks[0][0]) * tickS + 3;
  now.timer = setTimeout(() => { if (mine === token) stop(); }, Math.max(0, end - ac.currentTime) * 1000);
  return { missing };
}
