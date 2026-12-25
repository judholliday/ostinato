// The Sequencer's ⤓ Render song: the whole song (its sections once through) as audio, rendered
// offline (faster than playing it, nothing heard). The notes come from midifile.js renderSong (the
// real engine on a fake clock, so swing, feel, chance and pools are as when it plays); computer
// tracks play them through the same chain as live: the track's sound (an Ostinato Synth sound or a
// test voice), its effects, its strip in the mix (mixer.js: pan, sends, ducking), then the master
// effects and the limiter. Hardware tracks (the XL, MIDI gear) can't be rendered: they're listed in
// `missing` (Capture's Print stems records them through an audio input).
import * as M from './model.js';
import { renderSong } from './midifile.js';
import { Mixer } from './mixer.js';
import { renderVoice } from './testsynth.js';
import { LabSynth, FxChain } from '../lab/engine.js';
import { ensureFx } from '../lab/fxworklet.js';
import { loudness, LimiterCore } from '../core/loudness.js';
import { fullestSection } from './balance.js';

const LEAD = 0.05; // seconds of silence before bar 1
const FEED_S = 2; // notes are given to an offline render this far ahead, a step at a time (renderTracks)

// Renders `tis` (track indexes) of the song with the full mix up to the limiter; returns [left,
// right] at sampleRate. limit() then does what the master limiter does.
async function renderTracks(song, notes, tis, { seconds, sampleRate, heard, autos, master: withMaster = true }) {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  await ensureFx(ctx);
  const master = ctx.createGain();
  master.gain.value = 0.9; // as testsynth.js
  const mfx = new FxChain(ctx);
  mfx.tempo = song.bpm;
  mfx.set(withMaster ? song.masterFx : null); // stems "before the master": no master rack
  master.connect(mfx.input);
  mfx.output.connect(ctx.destination);
  const mixer = new Mixer(ctx, master);
  mixer.setMix(song.mix, song.bpm);
  mixer.setBuses(song.buses, song.bpm);
  const tickS = 60 / (song.bpm * M.TICKS_PER_BEAT), at = tick => LEAD + tick * tickS;
  const synths = [], jobs = []; // jobs: [time, play()] for every note, given to the render as it goes (below)
  for (const ti of tis) {
    const t = song.tracks[ti], fx = new FxChain(ctx);
    fx.tempo = song.bpm;
    fx.set(t.fx);
    fx.output.connect(mixer.strip(ti).input);
    mixer.setTrack(ti, t);
    if (t.inst) {
      const s = new LabSynth(ctx, fx.input);
      s.tempo = song.bpm;
      s.setPatch(t.inst.patch);
      s.out.gain.cancelScheduledValues(0);
      s.out.gain.value = s.patch.volume * M.trackGain(t);
      synths.push({ s, ti });
    } else for (const n of notes[ti]) jobs.push([at(n.tick), () => renderVoice(ctx, fx.input, t.voice, n.note, n.vel, at(n.tick), Math.max(0.02, n.dur * tickS), M.trackGain(t))]);
  }
  // Ducking at the side-chain source's notes (a drum track's kicks), also in the other tracks' stems
  // (as in the mix), but not when the source is muted (as when playing).
  const src = song.tracks.findIndex(t => t.sidechain);
  if (src >= 0 && heard[src]) {
    const drums = song.tracks[src].mode === 'steps' && M.roleOf(song.tracks[src]) === 'drums';
    for (const n of notes[src]) if (!drums || n.note === 35 || n.note === 36) mixer.duckAt(at(n.tick));
  }
  for (const a of autos) if (tis.includes(a.ti)) mixer.automate(a.ti, a.target, a.v, at(a.tick));
  await Promise.all(synths.map(({ s }) => s.ready()));
  for (const { s, ti } of synths) for (const n of notes[ti]) jobs.push([at(n.tick), () => s.play(n.note, n.vel, at(n.tick), Math.max(0.02, n.dur * tickS))]);
  // Notes are given a few seconds ahead of the render rather than all before it starts: each note's
  // nodes exist from when it's given, and Chrome processes every connected node on every block,
  // so a whole song given at once cost far more than its length (Night Drive, 90 s: 21 minutes in
  // headless Chrome; fed like this, under a minute). The render pauses every FEED_S (suspend) to
  // give the next ones; it stays one render, so effects, ducking and automation run on unbroken.
  return feedAndRender(ctx, jobs, synths.map(x => x.s), seconds);
}
// Renders `ctx`, giving it jobs ([time, play()]) FEED_S ahead as it goes (see above); `synths` are
// the LabSynths, whose arpeggiators and granular voices are pumped at each step. → [left, right].
async function feedAndRender(ctx, jobs, synths, seconds) {
  jobs.sort((a, b) => a[0] - b[0]);
  let next = 0;
  const feed = until => {
    while (next < jobs.length && jobs[next][0] < until) jobs[next++][1]();
    for (const s of synths) {
      if (s.patch?.arp) s.arpPump(until); // offline the arpeggiator steps only when asked
      s.offlinePumps.splice(0).forEach(f => f()); // granular voices given since the last feed
    }
  };
  feed(FEED_S * 1.5);
  for (let t = FEED_S; t < seconds - FEED_S / 2; t += FEED_S) ctx.suspend(t).then(() => { feed(t + FEED_S * 1.5); ctx.resume(); });
  const buf = await ctx.startRendering();
  return [buf.getChannelData(0), buf.getChannelData(1)];
}

// ---- Freeze (ui/freeze.js) ----
// One computer track's sound and effects (its FX rack) over song ticks [fromTick, toTick), before
// its mixer strip and at level 1: what Freeze plays in place of its notes, the strip (level, pan,
// sends, ducking, automation) staying live. Notes are the song's (renderSong, as heard in song
// mode), none started before fromTick. → { chans: [L, R], sampleRate, lead } (bar 1 at `lead` s).
export async function renderTrackDry(song, ti, { sampleRate = 48000, tail = 4, fromTick = 0, toTick = null, notes = null } = {}) {
  const t = song.tracks[ti];
  const all = notes || renderSong(song).tracks[ti].notes;
  const end = toTick ?? rangeTicks(song).toTick;
  const mine = sliceNotes(all, fromTick, end);
  const tickS = 60 / (song.bpm * M.TICKS_PER_BEAT), at = tick => LEAD + tick * tickS;
  const seconds = LEAD + (end - fromTick) * tickS + tail;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  await ensureFx(ctx);
  const fx = new FxChain(ctx);
  fx.tempo = song.bpm;
  fx.set(t.fx);
  fx.output.connect(ctx.destination);
  const jobs = [], synths = [];
  if (t.inst) {
    const s = new LabSynth(ctx, fx.input);
    s.tempo = song.bpm;
    s.setPatch(t.inst.patch);
    s.out.gain.cancelScheduledValues(0);
    s.out.gain.value = s.patch.volume; // level 1: the track's level is applied as it plays
    await s.ready();
    synths.push(s);
    for (const n of mine) jobs.push([at(n.tick), () => s.play(n.note, n.vel, at(n.tick), Math.max(0.02, n.dur * tickS))]);
  } else for (const n of mine) jobs.push([at(n.tick), () => renderVoice(ctx, fx.input, t.voice, n.note, n.vel, at(n.tick), Math.max(0.02, n.dur * tickS), 1)]);
  const chans = await feedAndRender(ctx, jobs, synths, seconds);
  return { chans, sampleRate, lead: LEAD };
}

// How hard a track is to play live: the seconds it takes to render its busiest 4 bars (sound and
// effects) divided by their length: about the share of one core it needs on the audio thread (0.25 =
// a quarter). Measured on this computer, so it's what matters here. null when it plays nothing.
export async function trackCost(song, ti, { bars = 4, sampleRate = 48000 } = {}) {
  const t = song.tracks[ti];
  if (t.out !== M.COMPUTER) return null;
  const { tracks } = renderSong(song);
  const notes = tracks[ti].notes;
  if (!notes.length) return null;
  // The 4 bars of this track with the most notes starting in them.
  const bar = M.barTicks(song.meter || '4/4'), total = rangeTicks(song).toTick, span = bars * bar;
  let best = 0, bestN = -1;
  for (let a = 0; a < total; a += bar) { const n = notes.filter(x => x.tick >= a && x.tick < a + span).length; if (n > bestN) { best = a; bestN = n; } }
  const t0 = performance.now();
  await renderTrackDry(song, ti, { sampleRate, tail: 1, fromTick: best, toTick: Math.min(total, best + span), notes });
  const secs = Math.min(total - best, span) * 60 / (song.bpm * M.TICKS_PER_BEAT) + 1;
  return (performance.now() - t0) / 1000 / secs;
}

// Where sections start and end, in ticks: { fromTick, toTick } for sections from … to−1.
export function rangeTicks(song, from = 0, to = song.song.length) {
  let tick = 0, fromTick = 0, toTick = 0;
  song.song.forEach((sec, si) => {
    if (si === from) fromTick = tick;
    tick += sec.bars * M.barTicks(M.meterAt(song, si));
    if (si === to - 1) toTick = tick;
  });
  return { fromTick, toTick: Math.max(fromTick, toTick) };
}
// The notes (or controller moves) of [fromTick, toTick), moved to start at 0. Notes started earlier
// aren't heard: a render of part of a song starts clean (no echoes or long notes from before).
export const sliceNotes = (notes, fromTick, toTick) => notes.filter(n => n.tick >= fromTick && n.tick < toTick).map(n => ({ ...n, tick: n.tick - fromTick }));
// Automation in the range, with each lane's value at the start (its last move before it) at 0.
export function sliceAutos(autos, fromTick, toTick) {
  const before = new Map();
  for (const a of autos) if (a.tick <= fromTick) before.set(`${a.ti}:${a.target}`, a);
  return [...[...before.values()].map(a => ({ ...a, tick: 0 })), ...sliceNotes(autos.filter(a => a.tick > fromTick), fromTick, toTick)];
}
// Ending 'loop': `len` frames from `start`, with what rings on after them added back in at the
// beginning, so the file repeats seamlessly (as the section does when it's looped).
export function wrapTail(chans, start, len) {
  return chans.map(d => {
    const out = d.slice(start, start + len);
    for (let i = start + len, j = 0; i < d.length; i++, j = (j + 1) % len) out[j] += d[i];
    return out;
  });
}

// The song as audio: { mix: [L, R] | null, stems: [{ ti, name, chans }], missing: [track names],
// sampleRate, seconds, length, loud }. Muted tracks are left out (solo works as when playing).
// from / to: sections [from, to) (default the whole song). ending: 'ring' (until silent, cut by
// finish() later: `length` null), 'cut' (exactly at the end of the last section) or 'loop' (that
// long, the tail wrapped onto the start); cut and loop start exactly on the first beat, ring 50 ms
// before it (as it always has). stemsMaster: false = stems before the master (no master rack, no
// limiter, no loudness gain: they add up to what goes into the master; may peak over full scale).
// `target` (LUFS, default the song's master.target): see below.
// loud = { from (LUFS as mixed), to (as rendered), moved (dB), truePeak (dBTP), target }.
export async function renderSongAudio(song, { mix = true, stems = false, sampleRate = 48000, tail = 4, onProgress, target = song.master?.target ?? null,
  from = 0, to = song.song.length, fromTick: atTick = null, toTick: endTick = null, ending = 'ring', stemsMaster = true, stemsBy = 'track' } = {}) {
  const { tracks, autos: allAutos } = renderSong(song);
  // fromTick/toTick (song ticks; the loop region) instead of the sections from … to−1.
  const { fromTick, toTick } = Number.isFinite(atTick) && Number.isFinite(endTick) && endTick > atTick ? { fromTick: atTick, toTick: endTick } : rangeTicks(song, from, to);
  const notes = tracks.map(t => sliceNotes(t.notes, fromTick, toTick)), autos = sliceAutos(allAutos, fromTick, toTick);
  const heard = song.tracks.map((_, ti) => M.audible(song, ti));
  const computer = song.tracks.map((t, ti) => ti).filter(ti => heard[ti] && song.tracks[ti].out === M.COMPUTER && notes[ti].length);
  const missing = song.tracks.filter((t, ti) => heard[ti] && t.out !== M.COMPUTER && notes[ti].length).map(t => t.name);
  const span = (toTick - fromTick) * 60 / (song.bpm * M.TICKS_PER_BEAT);
  const seconds = LEAD + span + (ending === 'cut' ? 0.1 : tail);
  const lead = Math.round(LEAD * sampleRate), len = Math.round(span * sampleRate);
  const out = { mix: null, stems: [], missing, sampleRate, seconds, length: ending === 'ring' ? null : len };
  if (!computer.length) return out;
  const shape = chans => (ending === 'loop' ? wrapTail(chans, lead, len) : ending === 'cut' ? chans.map(d => d.slice(lead, lead + len)) : chans);
  const opts = { seconds, sampleRate, heard, autos };
  // The mix is rendered once up to the limiter; bringing it to a target is then only gain into the
  // limiter (core/loudness.js LimiterCore, the same code the live limiter runs), tried until it's
  // within 0.3 LU (the limiter holds the loudest moments back as it gets louder).
  let moved = 0;
  if (mix || target != null) {
    onProgress?.('the mix');
    const pre = shape(await renderTracks(song, notes, computer, opts));
    out.mix = limit(pre, 1, sampleRate);
    let L = loudness(out.mix, sampleRate);
    const first = L.integrated;
    if (target != null && Number.isFinite(first)) {
      for (let n = 0; n < 4 && Math.abs(L.integrated - target) > 0.3; n++) {
        moved = Math.max(-30, Math.min(24, moved + target - L.integrated));
        out.mix = limit(pre, 10 ** (moved / 20), sampleRate);
        L = loudness(out.mix, sampleRate);
      }
    }
    out.loud = { from: first, to: L.integrated, moved, truePeak: L.truePeak, target };
    if (!mix) out.mix = null;
  }
  // Stems: one per track, or (stemsBy 'bus') one per bus with its tracks and one for the tracks on
  // no bus ("Other tracks"); `ti` is the track, or null for a bus stem.
  const groups = stemsBy === 'bus'
    ? [...(song.buses || []).map(b => ({ name: b.name, tis: computer.filter(ti => song.tracks[ti].bus === b.name) })), { name: 'Other tracks', tis: computer.filter(ti => !song.tracks[ti].bus) }].filter(g => g.tis.length)
    : computer.map(ti => ({ ti, name: song.tracks[ti].name, tis: [ti] }));
  if (stems) for (const g of groups) {
    onProgress?.(g.name);
    const pre = shape(await renderTracks(song, notes, g.tis, { ...opts, master: stemsMaster }));
    out.stems.push({ ti: g.ti ?? null, name: g.name, chans: stemsMaster ? limit(pre, 10 ** (moved / 20), sampleRate) : pre });
  }
  return out;
}

// For the Mixer's Balance…: each audible computer track with notes there, rendered alone over the
// fullest section (its first `bars` bars at most; with its effects, strip, sends and bus, without the
// master rack or limiter), and its loudness (integrated LUFS). Returns { si, bars, measured: [{ti,
// lufs}], missing: names of hardware tracks (not measured) }.
export async function measureBalance(song, { bars = 8, sampleRate = 48000, onProgress } = {}) {
  const { tracks, autos: allAutos } = renderSong(song);
  const si = fullestSection(song, tracks.map(t => t.notes));
  const { fromTick } = rangeTicks(song, si, si + 1);
  const n = Math.min(bars, song.song[si].bars), toTick = fromTick + n * M.barTicks(M.meterAt(song, si));
  const notes = tracks.map(t => sliceNotes(t.notes, fromTick, toTick)), autos = sliceAutos(allAutos, fromTick, toTick);
  const heard = song.tracks.map((_, ti) => M.audible(song, ti));
  const tis = song.tracks.map((t, ti) => ti).filter(ti => heard[ti] && notes[ti].length);
  const seconds = LEAD + (toTick - fromTick) * 60 / (song.bpm * M.TICKS_PER_BEAT) + 1;
  const measured = [], missing = [];
  for (const ti of tis) {
    const t = song.tracks[ti];
    if (t.out !== M.COMPUTER) { missing.push(t.name); continue; }
    onProgress?.(t.name);
    const chans = await renderTracks(song, notes, [ti], { seconds, sampleRate, heard, autos, master: false });
    measured.push({ ti, lufs: loudness(chans, sampleRate).integrated });
  }
  return { si, bars: n, measured, missing };
}

// The master limiter on a rendered mix, after `gain`, without its delay (so bar 1 stays at LEAD).
export function limit(chans, gain, sampleRate) {
  const lim = new LimiterCore(sampleRate), n = chans[0].length, d = lim.latency;
  const src = chans.map(c => { const x = new Float32Array(n + d); for (let i = 0; i < n; i++) x[i] = c[i] * gain; return x; });
  const dst = [new Float32Array(n + d), new Float32Array(n + d)];
  for (let i = 0; i < n + d; i += 128) lim.process(src.map(x => x.subarray(i, i + 128)), dst.map(y => y.subarray(i, i + 128)));
  return dst.map(y => y.slice(d));
}

// The length that keeps everything up to the last sound, plus 50 ms.
export function soundLength(chans, sampleRate) {
  let end = 0;
  for (const d of chans) for (let i = d.length - 1; i > end; i--) if (Math.abs(d[i]) > 1e-4) { end = i; break; }
  return Math.min(chans[0].length, end + Math.round(0.05 * sampleRate));
}
// Cuts to `len` frames (stems all get the mix's length, so they line up), fades the last 20 ms
// (not for a loop) and scales by `scale`, else so peaks stay under 0.99.
export function finish(chans, sampleRate, len = soundLength(chans, sampleRate), { fade: fades = true, scale = null } = {}) {
  len = Math.min(len, chans[0].length);
  const fade = fades ? Math.min(len, Math.round(0.02 * sampleRate)) : 0;
  const out = chans.map(d => d.slice(0, len));
  let peak = 0;
  for (const d of out) for (const x of d) peak = Math.max(peak, Math.abs(x));
  const k = scale ?? (peak > 0.99 ? 0.99 / peak : 1);
  for (const d of out) { for (let i = 0; i < len; i++) d[i] *= k; for (let i = 0; i < fade; i++) d[len - 1 - i] *= i / fade; }
  return out;
}
