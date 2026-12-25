// Freeze (Dec 2026, after P5 Electric Piano stabs overloaded the audio thread): a computer track
// plays a recording of itself instead of synthesising its notes live, so a heavy sound costs
// almost nothing while the song plays. And a warning when a song looks too heavy to play live.
//
// What's frozen: the track's sound and FX rack over the whole song (songrender.js renderTrackDry),
// at level 1. Its mixer strip stays live (level, pan, sends, ducking, automation, mute and solo), so
// mixing never needs a new freeze. The recording is kept in this browser (IndexedDB, core/kv.js),
// not in data/ (it's made again from the song whenever needed, and data/ is a git repo), under a
// fingerprint of everything that shapes the sound (`keyOf`): an edit that changes the sound means
// another fingerprint, so the track plays live until the new recording is made (1.5 s after the
// edits stop). The song file only says the track is frozen (`frozen: true`).
//
// It plays in song mode (Arrange playing the song, a section or the loop region): the engine says
// where the song is at each section and each jump (sink.place), and the recording starts there;
// sections that follow on carry on without a restart. While patterns loop (loop mode, the Jam
// view), or while a take is tried on the track, it plays its notes as usual.
//
// Heavy: when stopped, each computer track's busiest 4 bars are rendered and timed
// (songrender.js trackCost: about the share of a core it needs live), kept per fingerprint. A
// track over HEAVY shows it on its ❄ button; a song whose live tracks add up to more than TOO_MUCH
// says so once, with a button that freezes the heaviest.
import * as M from '../model.js';
import * as synth from '../testsynth.js';
import { kv } from '../../core/kv.js';
import { icon } from '../../core/icons.js';
import { lightNow } from '../../core/audioout.js';
import { renderTrackDry, trackCost } from '../songrender.js';
import { changed, engine, song } from '../ui.js';
import { audioTime, fxFor, mixerOf } from './sounds.js';
import { toast } from './common.js';
import { timelineSoon } from './timeline.js';

const HEAVY = 0.2, TOO_MUCH = 0.6; // shares of a core (trackCost)
const KEEP = 12; // recordings kept in this browser (the oldest used goes first)
const SETTLE_MS = 1500; // edits stop this long before a frozen track is recorded again

const cache = new Map(); // fingerprint -> { buf: AudioBuffer, lead }
const working = new Map(); // fingerprint -> Promise (being made or read)
const failed = new Map(); // fingerprint -> message
const playing = new Map(); // track index -> { src, gain, key, atMs, pos0 }
// Measured at 48 kHz; Light mode makes the sound at half that, for about half the work.
const costOf = key => (costs.has(key) ? costs.get(key) * (lightNow() ? 0.5 : 1) : null);
const costs = new Map(Object.entries(JSON.parse(localStorage.getItem('mkxl.seq.costs') || '{}'))); // fingerprint -> share of a core
let timer = null, measuring = false, warned = '';

// ---- fingerprints ----

// A 64-bit FNV-1a of a string, as hex (two 32-bit lanes).
function hash(str) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
// Everything that shapes what track ti sounds like before its strip: the track (not its level,
// pan, sends, mute, solo, name, bus or takes), the sections (what they play), and the song's tempo,
// swing, meter, key and chords.
let keys = [], keysOf = null; // keyOf for the song as it is, until the next edit (syncFrozen)
export function keyOf(ti, s = song) {
  if (s === song && keysOf === song && keys[ti] !== undefined) return keys[ti];
  if (s === song && keysOf !== song) { keys = []; keysOf = song; }
  const k = fingerprint(ti, s);
  if (s === song) keys[ti] = k;
  return k;
}
function fingerprint(ti, s) {
  const t = s.tracks[ti];
  if (!t) return null;
  const { name, vol, pan, reverb, delay, duck, sidechain, mute, solo, strip, bus, takes, frozen, ...rest } = t;
  return hash(JSON.stringify([rest, s.song, s.bpm, s.swing, s.meter, s.scale, s.chords, ti]));
}
const canFreeze = t => !!t && t.out === M.COMPUTER;

// ---- the recordings ----

async function stored(key) {
  const v = await kv.get(`freeze:${key}`, null);
  if (!v) return null;
  const ac = synth.context() || synth.wake();
  const buf = ac.createBuffer(2, v.length, v.sampleRate);
  for (const [c, d] of [v.l, v.r].entries()) { const f = buf.getChannelData(c); for (let i = 0; i < d.length; i++) f[i] = d[i] / 32767 * v.scale; }
  return { buf, lead: v.lead };
}
async function keep(key, { chans, sampleRate, lead }) {
  let peak = 1e-9;
  for (const d of chans) for (let i = 0; i < d.length; i++) { const x = Math.abs(d[i]); if (x > peak) peak = x; }
  const toInt = d => { const o = new Int16Array(d.length); for (let i = 0; i < d.length; i++) o[i] = Math.round(d[i] / peak * 32767); return o; };
  await kv.set(`freeze:${key}`, { sampleRate, lead, length: chans[0].length, scale: peak, l: toInt(chans[0]), r: toInt(chans[1]) });
  const index = (await kv.get('freeze:index', [])).filter(e => e.key !== key);
  index.push({ key, used: Date.now() });
  index.sort((a, b) => a.used - b.used);
  while (index.length > KEEP) await kv.del(`freeze:${index.shift().key}`);
  await kv.set('freeze:index', index);
}
async function touch(key) {
  const index = await kv.get('freeze:index', []), e = index.find(x => x.key === key);
  if (e) { e.used = Date.now(); await kv.set('freeze:index', index); }
}

// Makes (or reads) the recording for track ti as it is now.
function ensure(ti) {
  const key = keyOf(ti);
  if (!key || cache.has(key) || working.has(key)) return working.get(key) || Promise.resolve();
  failed.delete(key);
  const snap = JSON.parse(JSON.stringify(song)); // the song as it was asked for: edits meanwhile make another fingerprint
  const job = (async () => {
    let got = await stored(key);
    if (got) touch(key);
    else {
      const ac = synth.context();
      const r = await renderTrackDry(snap, ti, { sampleRate: lightNow() ? 48000 : ac?.sampleRate || 48000 });
      await keep(key, r);
      const a = ac || synth.wake(), buf = a.createBuffer(2, r.chans[0].length, r.sampleRate);
      buf.copyToChannel(r.chans[0], 0); buf.copyToChannel(r.chans[1], 1);
      got = { buf, lead: r.lead };
    }
    cache.set(key, got);
    while (cache.size > 6) cache.delete(cache.keys().next().value); // in memory: a few minutes of stereo each
  })().catch(err => { failed.set(key, err.message || String(err)); console.warn('freeze', err); })
    .finally(() => { working.delete(key); timelineSoon(); if (keyOf(ti) === key) startNow(ti); });
  working.set(key, job);
  timelineSoon();
  return job;
}

// ---- playing ----

const level = ti => (M.audible(song, ti) ? M.trackGain(song.tracks[ti]) : 0);
const active = () => engine.playing && engine.mode === 'song';
const trying = ti => engine.trial?.ti === ti;

function startAt(ti, pos, atMs) {
  const t = song.tracks[ti], key = keyOf(ti), rec = cache.get(key);
  if (!t?.frozen || !rec || trying(ti)) return;
  const tickS = 60 / (song.bpm * M.TICKS_PER_BEAT), offset = rec.lead + pos * tickS;
  stopOne(ti, atMs);
  if (offset >= rec.buf.duration) return;
  fxFor(ti); // makes the track's strip if it isn't there yet
  const ac = synth.context(), at = audioTime(atMs);
  const src = ac.createBufferSource(), gain = ac.createGain();
  src.buffer = rec.buf;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level(ti), at + 0.005);
  src.connect(gain).connect(mixerOf().strip(ti).input);
  src.start(at, offset);
  playing.set(ti, { src, gain, key, atMs, pos0: pos });
}
function stopOne(ti, atMs = performance.now()) {
  const p = playing.get(ti);
  if (!p) return;
  playing.delete(ti);
  const at = audioTime(atMs);
  try { p.gain.gain.cancelScheduledValues(at); p.gain.gain.setTargetAtTime(0, at, 0.004); p.src.stop(at + 0.03); } catch { /* already stopped */ }
}
// A recording ready while the song plays starts at once (its notes stop from then on).
function startNow(ti) {
  if (!active() || playing.has(ti)) return;
  const atMs = performance.now() + 150, pos = engine.songPos(engine.tickAt(atMs));
  if (pos !== null) startAt(ti, pos, atMs);
}

// The engine: the song is at `pos` (ticks from the top) at atMs, at a section or a jump.
export function placeFrozen(pos, atMs) {
  if (engine.mode !== 'song') return;
  const tickMs = 60000 / (song.bpm * M.TICKS_PER_BEAT);
  song.tracks.forEach((t, ti) => {
    if (!t.frozen) return;
    const p = playing.get(ti);
    if (p && p.key === keyOf(ti) && Math.abs(p.pos0 + (atMs - p.atMs) / tickMs - pos) < 2) return; // carrying on
    startAt(ti, pos, atMs);
  });
}
// Whether a note of track ti due at atMs is left out because its recording plays instead.
export function frozenPlays(ti, atMs) {
  if (!playing.size) return false;
  if (!active()) { stopFrozen(); return false; }
  const p = playing.get(ti);
  if (!p) return false;
  if (trying(ti) || p.key !== keyOf(ti)) { stopOne(ti); return false; }
  return atMs >= p.atMs - 1;
}
export function stopFrozen() { for (const ti of [...playing.keys()]) stopOne(ti); }

// After every edit (sounds.js syncFx): levels follow the strip's track settings; a frozen track
// whose sound changed plays live and is recorded again once the edits stop; heaviness is measured
// again when stopped.
export function syncFrozen() {
  keys = []; keysOf = null;
  for (const [ti, p] of playing) {
    if (!song.tracks[ti]?.frozen || p.key !== keyOf(ti)) { stopOne(ti); continue; }
    const ac = synth.context();
    p.gain.gain.setTargetAtTime(level(ti), ac.currentTime, 0.01);
  }
  clearTimeout(timer);
  timer = setTimeout(() => {
    song.tracks.forEach((t, ti) => { if (t.frozen && canFreeze(t)) ensure(ti); });
    measureSoon();
  }, SETTLE_MS);
}

// ---- the ❄ button ----

export function toggleFreeze(ti) {
  const t = song.tracks[ti];
  if (!canFreeze(t)) return;
  if (t.frozen) { delete t.frozen; stopOne(ti); toast(`${t.name} plays its notes again.`); }
  else { t.frozen = true; toast(`Freezing ${t.name}: it will play as a recording of itself (made in this browser), its strip still live.`); ensure(ti); }
  changed();
  timelineSoon();
}
// What the button shows: { can, frozen, state: 'ready' | 'working' | 'failed' | null, cost, title }.
export function freezeInfo(ti) {
  const t = song.tracks[ti];
  if (!canFreeze(t)) return { can: false };
  const key = keyOf(ti), cost = costOf(key), heavy = cost != null && cost >= HEAVY;
  const state = !t.frozen ? null : cache.has(key) ? 'ready' : working.has(key) ? 'working' : failed.has(key) ? 'failed' : 'working';
  const pct = cost != null ? ` It needs about ${Math.round(cost * 100)}% of the computer's audio work to play live.` : '';
  const title = !t.frozen ? `Freeze: play this track as a recording of itself, so it costs almost nothing to play (its level, pan and sends stay live; any change to its sound records it again).${heavy ? ' This one is heavy:' : ''}${pct}`
    : state === 'ready' ? 'Frozen: in the song it plays as a recording of itself (while patterns loop, its notes). Click to play its notes again.'
      : state === 'failed' ? `Frozen, but the recording failed (${failed.get(key)}): it plays its notes. Click to unfreeze.`
        : 'Frozen: making its recording (it plays its notes until then). Click to unfreeze.';
  return { can: true, frozen: !!t.frozen, state, cost, heavy, title };
}
export function freezeButton(ti) {
  const f = freezeInfo(ti);
  if (!f.can) return '';
  const cls = [f.frozen ? 'fz-on' : '', f.state === 'working' ? 'fz-work' : '', f.state === 'failed' ? 'fz-fail' : '', !f.frozen && f.heavy ? 'fz-heavy' : ''].filter(Boolean).join(' ');
  return `<button data-act="tl-freeze" data-t="${ti}" class="${cls}" title="${f.title.replace(/"/g, '&quot;')}">${icon('freeze')}</button>`;
}

// ---- heavy ----

let measureTimer = null;
function measureSoon() { clearTimeout(measureTimer); measureTimer = setTimeout(measure, 1500); }
async function measure() {
  if (measuring) return;
  measuring = true;
  try {
    for (let ti = 0; ti < song.tracks.length; ti++) {
      const t = song.tracks[ti];
      if (!canFreeze(t) || !t.inst) continue;
      const key = keyOf(ti);
      if (costs.has(key)) continue;
      if (engine.playing) { measureSoon(); return; } // never while playing: it would take from the sound
      const c = await trackCost(JSON.parse(JSON.stringify(song)), ti).catch(() => null);
      if (c == null) continue;
      costs.set(key, Math.round(c * 1000) / 1000);
      while (costs.size > 300) costs.delete(costs.keys().next().value);
      try { localStorage.setItem('mkxl.seq.costs', JSON.stringify(Object.fromEntries(costs))); } catch { /* full */ }
      timelineSoon();
    }
  } finally { measuring = false; }
  warnIfHeavy();
}
// Once per song (and again after it got heavier): too much to play live.
function warnIfHeavy() {
  const live = song.tracks.map((t, ti) => ({ t, ti, c: t.frozen || !M.audible(song, ti) ? 0 : costOf(keyOf(ti)) || 0 }));
  const total = live.reduce((a, x) => a + x.c, 0);
  if (total < TOO_MUCH) return;
  const sig = `${song.name}:${Math.round(total * 10)}`;
  if (warned === sig) return;
  warned = sig;
  // The heaviest, until what's left is comfortable.
  const pick = [];
  let left = total;
  for (const x of [...live].sort((a, b) => b.c - a.c)) { if (left < TOO_MUCH * 0.75 || x.c < HEAVY / 2) break; pick.push(x); left -= x.c; }
  const names = pick.map(x => x.t.name).join(', ');
  const el = Object.assign(document.createElement('div'), { className: 'toast err' });
  el.textContent = `This song may be too much to play live here (its tracks need about ${Math.round(total * 100)}% of the computer's audio work): it may crackle. Freezing ${names} would make it light${lightNow() ? '' : ', and so would Light mode (Setup, Sound)'}. `;
  const b = Object.assign(document.createElement('button'), { className: 'ghost small', textContent: `Freeze ${pick.length > 1 ? 'them' : 'it'}` });
  b.onclick = () => { el.remove(); for (const x of pick) if (!x.t.frozen) { x.t.frozen = true; ensure(x.ti); } changed(); timelineSoon(); };
  el.append(b);
  document.querySelector('#toasts').append(el);
  setTimeout(() => el.remove(), 15000);
}
