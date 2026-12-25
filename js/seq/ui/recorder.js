// The link with Recent playing (recorder.html): what each run played over, takes it sends back, recording our own sound.
import * as M from '../model.js';
import { LOOKAHEAD_MS } from '../engine.js';
import * as synth from '../testsynth.js';
import { demoSong } from '../demo.js';
import { openNewSong } from '../newsongui.js';
import { starterSong } from '../starter.js';
import { trackSound, putClip } from '../putclip.js';
import { looksLikeSynthOut } from '../../core/midiports.js';
import { deviceForOut } from '../../core/devices.js';
import { storage, placeOf } from '../../core/storage.js';
import { LabSynth, FxChain } from '../../lab/engine.js';
import { jamToSong } from '../../jam/tosong.js';
import { cleanJam, isJamFile } from '../../jam/model.js';
import { Tap, encodeWav } from '../../rec/audio.js';
import { changed, dirty, engine, fileName, gainOf, load, outPort, outputs, play, r1, renderTop, restore, send, showView, song, stop, sysexOk, views } from '../ui.js';
import { toast } from './common.js';
import { armed, prefs, savePrefs, sel, setSel } from './state.js';
import { isDrums, syncViews } from './editor.js';
import { isXLOut, labSynths, liveSound, playNote, setLiveSound, soundChannel, soundOfTrack } from './sounds.js';
import { rec, setRec } from './record.js';
import { onRackEdit } from './mixer.js';
import { paintSong, renderSong, renderTrack, renderTracks } from './timeline.js';
import { loadClips, loadMine } from './ideas.js';
import { newSongEnv, refreshOpenList, saved } from './files.js';

// ---- Backing: what each playback run played, for Capture (a take keeps what it was played over) ----
// Each track gets an id for the run (`tid`), kept when tracks are added, removed or brought back by
// undo while playing (matched by name), so notes stay with their track. Messages:
//   run-start { run, song, tids }       at play: the song (a copy) and each track's id
//   run-song { run, song, tids }        tracks added or removed while playing
//   run-track { run, tid, tick, track } a track's sound, effects or volume changed while playing
//   run-notes { run, notes: [{ tid, tick, note, vel, len }], ccs: [{ tid, tick, cc, v }] }  every second
//            meters: [{ tick, meter }]: the bar lines where the meter changed (the first bar too), so
//            Capture counts a take's bars as the song did where it was played
// Notes are what the engine actually played (after mute, chance, pools, feel, live edits); ticks are
// on the same timeline as `transport`. XL tracks carry the sound they play.
export const backing = { notes: [], ccs: [], meters: [], meter: null, timer: null, tids: [], names: [], keys: [], nextTid: 1 };
function trackCopy(ti) {
  const t = JSON.parse(JSON.stringify(song.tracks[ti]));
  if (isXLOut(t.out) && !t.sound) { const x = soundOfTrack(ti); if (x) t.sound = { name: x.name, data: x.data }; }
  delete t.patterns; // the notes played are logged; the patterns aren't needed
  return t;
}
function backingSong() {
  const s = JSON.parse(JSON.stringify({ ...song, tracks: [] }));
  s.tracks = song.tracks.map((_, ti) => trackCopy(ti));
  return s;
}
// What makes a track sound the way it does (a change while playing is reported).
const soundKey = ti => { const t = song.tracks[ti], x = isXLOut(t.out) ? soundOfTrack(ti) : null; return JSON.stringify([t.out, t.ch, t.voice, t.vol, t.inst, t.fx, x?.data, t.program]); };
export function logBacking(kind, e) {
  if (!engine.playing || !run) return;
  e.tid = backing.tids[e.ti];
  delete e.ti;
  if (e.tid) backing[kind].push(e);
}
export function startBacking() {
  backing.notes = []; backing.ccs = []; backing.meters = []; backing.meter = null;
  backing.tids = song.tracks.map(() => backing.nextTid++);
  backing.names = song.tracks.map(t => t.name);
  backing.keys = song.tracks.map((_, ti) => soundKey(ti));
  soundChannel?.postMessage({ type: 'run-start', run, song: backingSong(), tids: backing.tids });
  clearInterval(backing.timer);
  backing.timer = setInterval(flushBacking, 1000);
}
// After every change (and undo): new track ids if tracks came or went, and sound changes.
export function syncBacking() {
  if (!backing.timer || !engine.playing) return;
  if (song.tracks.length !== backing.names.length) {
    flushBacking(); // notes so far belong to the old layout
    const old = backing.names.map((n, i) => ({ n, id: backing.tids[i], key: backing.keys[i] }));
    const kept = song.tracks.map(t => { const k = old.findIndex(o => o.n === t.name); return k >= 0 ? old.splice(k, 1)[0] : null; });
    backing.tids = kept.map(o => o?.id ?? backing.nextTid++);
    backing.keys = kept.map((o, ti) => o?.key ?? soundKey(ti));
    soundChannel?.postMessage({ type: 'run-song', run, song: backingSong(), tids: backing.tids });
  }
  backing.names = song.tracks.map(t => t.name);
  checkSounds();
}
// Sound, effects or volume changed (edits, undo, the XL editor, the Sound Lab): reported with the
// tick from which notes use it (notes before were already sent with the old sound).
function checkSounds() {
  if (!backing.timer || !engine.playing || song.tracks.length !== backing.keys.length) return;
  const tick = r1(engine.tickAt(performance.now() + LOOKAHEAD_MS));
  song.tracks.forEach((_, ti) => {
    const key = soundKey(ti);
    if (key === backing.keys[ti]) return;
    backing.keys[ti] = key;
    soundChannel?.postMessage({ type: 'run-track', run, tid: backing.tids[ti], tick, track: trackCopy(ti) });
  });
}
function flushBacking() {
  checkSounds();
  if (!backing.notes.length && !backing.ccs.length && !backing.meters.length) return;
  soundChannel?.postMessage({ type: 'run-notes', run, notes: backing.notes, ccs: backing.ccs, meters: backing.meters });
  backing.notes = []; backing.ccs = []; backing.meters = [];
}
export function endBacking() { clearInterval(backing.timer); backing.timer = null; flushBacking(); }

export const later = (at, fn) => setTimeout(() => { if (engine.playing) fn(); }, Math.max(0, at - performance.now()));

// ---------------------------------------------------------------------------------------------
// The Recorder panel (recorder.html) keeps what you play; it learns the tempo and position from
// us, and asks us to play takes, put them into tracks and record performances (see js/rec/ui.js).

export let run = 0; // which playback run notes belong to
export let sentAnchor = null, perf = null, stem = null, seqStateTimer = null, lastSeqState = '';

// The end of a recorded run: no new notes, but the last ones ring out for `tail` ms before Stop.
function endRun(run, tail) {
  if (!engine.playing) return;
  engine.halt();
  run.endWall = Date.now();
  run.timer = setTimeout(stop, tail);
}

export function postTransport() {
  sentAnchor = engine.anchor;
  const a = engine.anchor;
  soundChannel?.postMessage({ type: 'transport', playing: engine.playing, rec: rec.on, run,
    anchor: a ? { wall: performance.timeOrigin + a.ms, tick: a.tick, bpm: a.bpm } : null });
}
// What the Recorder needs to show its "→ track" buttons; sent when it changes.
export function postSeqState(force = false) {
  clearTimeout(seqStateTimer);
  seqStateTimer = setTimeout(() => {
    const t = song.tracks[sel.t], v = views[sel.t];
    if (!t || !v) return;
    const state = { type: 'seq-state', bpm: song.bpm, mode: prefs.mode, songBars: song.song.reduce((n, x) => n + x.bars, 0), songName: song.name,
      file: fileName, dirty, xlOut: xlOutName(),
      track: { name: t.name, pattern: v.pat, rate: t.rate, mode: t.mode, ch: t.ch, drums: isDrums(t) },
      xlTrack: liveSound !== null ? song.tracks[liveSound]?.name || null : null, armed: armed !== null ? song.tracks[armed]?.name || null : null,
      xlTracks: song.tracks.map((x, ti) => ({ ti, name: x.name, ch: x.ch })).filter(x => isXLOut(song.tracks[x.ti].out)),
      // Every track, for the Recorder's sound menu and "put into a track".
      tracks: song.tracks.map((x, ti) => ({ ti, name: x.name, mode: x.mode, rate: x.rate, pattern: views[ti]?.pat || 'A', patterns: M.patternNames(x), ch: x.ch,
        out: x.out === M.COMPUTER ? 'computer' : isXLOut(x.out) ? 'xl' : 'midi', soundName: soundOfTrack(ti)?.name || '' })) };
    const json = JSON.stringify(state);
    if (force || json !== lastSeqState) { lastSeqState = json; soundChannel?.postMessage(state); }
  }, force ? 0 : 150);
}

// Playing a take for the Recorder: on a track (`sound: { kind: 'track', ti }`, or the selected
// track when there's no sound) or on a sound kept with the take (core/sounding.js). Notes are
// scheduled in chunks so it can be stopped; `loopMs` repeats it. `at` is the wall-clock start.
export let audition = null, auditionLab = null, auditionTempo = 120;
const backingLabs = new Map(), backingFx = new Map(); // backing track index -> LabSynth / FxChain, reused (they can't be disposed)
// Stopping cuts everything at once, including notes already scheduled a little ahead: Lab and test
// sounds are faded out now (with their echoes and reverb); MIDI can't be unscheduled, so All Notes Off goes now and again just
// after the last note that was already on its way.
export function stopAudition() {
  if (!audition) return;
  clearInterval(audition.timer);
  auditionLab?.silence();
  for (const l of backingLabs.values()) l.silence();
  if (audition.ti !== undefined && !engine.playing) { labSynths.get(audition.ti)?.synth.silence(); synth.stopAll(); }
  if (audition.voice && !engine.playing) synth.stopAll();
  for (const { port, ch } of audition.ports) { send(port, [0xb0 | ch, 123, 0]); setTimeout(() => send(port, [0xb0 | ch, 123, 0]), 260); }
  audition = null;
}
// The XL port and channel to audition an XL sound on: an XL track's, else any XL output.
function auditionXL() {
  const t = song.tracks.find(x => isXLOut(x.out) && outPort(x.out));
  if (t) return { port: outPort(t.out), ch: t.ch - 1 };
  const port = outputs().find(looksLikeSynthOut);
  return port ? { port, ch: 1 } : null; // the XL's global channel is 2 here
}
function auditionPlayer(sound) {
  if (!sound || sound.kind === 'track') {
    const ti = song.tracks[sound?.ti] ? sound.ti : sel.t, t = song.tracks[ti], port = t.out === M.COMPUTER ? null : outPort(t.out);
    return { ti, port, ch: t.ch - 1, play: (n, v, at, dur) => playNote(ti, n, v, at, dur) };
  }
  if (sound.kind === 'lab') {
    auditionLab ||= new LabSynth(synth.wake(), synth.output());
    auditionLab.setTempo(auditionTempo);
    auditionLab.setPatch(sound.patch);
    return { play: (n, v, at, dur) => auditionLab.play(n, v, auditionLab.atTime(at), dur / 1000) };
  }
  if (sound.kind === 'voice') return { voice: true, play: (n, v, at, dur) => synth.play(sound.voice, n, v, at, dur, 1) };
  const dest = sound.kind === 'xl' ? auditionXL() : outPort(sound.out) && { port: outPort(sound.out), ch: (sound.ch || 1) - 1 };
  if (!dest) return null;
  if (sound.kind === 'xl') {
    const dev = deviceForOut(dest.port, dest.port.name);
    if (!dev || (dev.needsSysex && !sysexOk)) return null;
    send(dest.port, dev.soundMessage(dest.ch, sound.data));
    // The XL now holds this sound, not the live track's: the track's goes back at the next play.
    if (liveSound !== null) { const prev = liveSound; setLiveSound(null); renderTrack(prev); }
  } else if (sound.program !== null && sound.program !== undefined) send(dest.port, [0xc0 | dest.ch, sound.program]);
  return { port: dest.port, ch: dest.ch, play: (n, v, at, dur) => { send(dest.port, [0x90 | dest.ch, n, v], at); send(dest.port, [0x80 | dest.ch, n, 0], at + dur); } };
}
// A backing track (Capture: what the sequencer played under a take) as an audition player, from the
// track as it was then: its sound, effects and volume. A track whose sound changed while playing comes
// as several versions; a later version's `fromMs` is when it took over (an XL sound is sent then).
// Only one sound plays on the XL: if the take's own sound is an XL sound, backing XL tracks play
// their notes on it. `xl` tracks what was sent: { sent, own }.
function backingPlayer(t, k, xl) {
  const sound = trackSound(t);
  if (!sound) return null;
  if (t.out === M.COMPUTER) {
    if (!backingFx.has(k)) { const f = new FxChain(synth.wake()); f.tempo = auditionTempo; f.output.connect(synth.output()); backingFx.set(k, f); }
    const fx = backingFx.get(k);
    fx.set(t.fx || null);
    if (sound.kind === 'lab') {
      if (!backingLabs.has(k)) backingLabs.set(k, new LabSynth(synth.wake(), fx.input));
      const l = backingLabs.get(k);
      l.setTempo(auditionTempo);
      l.setPatch(sound.patch);
      l.setGain(gainOf(t));
      return { play: (n, v, at, dur) => l.play(n, v, l.atTime(at), dur / 1000) };
    }
    return { voice: true, play: (n, v, at, dur) => synth.play(sound.voice, n, v, at, dur, gainOf(t), fx.input) };
  }
  const dest = sound.kind === 'xl' ? auditionXL() : outPort(sound.out) && { port: outPort(sound.out) };
  if (!dest) return null;
  const ch = (t.ch || 1) - 1, port = dest.port;
  const p = { port, ch, play: (n, v, at, dur) => { send(port, [0x90 | ch, n, v], at); send(port, [0x80 | ch, n, 0], at + dur); },
    cc: (cc, v, at) => send(port, [0xb0 | ch, cc, v], at) };
  const load = at => {
    if (sound.kind === 'xl') {
      const dev = deviceForOut(port, port.name);
      if (xl.own || !dev || (dev.needsSysex && !sysexOk)) return;
      send(port, dev.soundMessage(ch, sound.data), at);
      xl.sent = true;
      if (liveSound !== null) { const prev = liveSound; setLiveSound(null); renderTrack(prev); }
    } else if (sound.program !== null && sound.program !== undefined) send(port, [0xc0 | ch, sound.program], at);
    send(port, [0xb0 | ch, 7, t.vol], at); // the track's volume
  };
  if (t.fromMs > 0) p.change = load; // takes over later: loaded then (and back at each loop)
  else { load(); p.wrap = load; }
  return p;
}
function auditionTake({ notes = [], sound = null, at = null, loopMs = 0, link = null, backing = null, bpm = null }) {
  stopAudition();
  synth.wake();
  // Tempo-synced settings follow the take's tempo.
  const tempo = auditionTempo = bpm || song.bpm;
  auditionLab?.setTempo(tempo);
  for (const l of backingLabs.values()) l.setTempo(tempo);
  for (const f of backingFx.values()) f.setTempo(tempo);
  const player = auditionPlayer(sound);
  if (!player) { soundChannel?.postMessage({ type: 'take-result', text: sound?.kind === 'xl' ? 'The microKORG XL isn\'t connected (or SysEx isn\'t allowed), so its sound can\'t be played.' : `${sound?.name || 'That sound'} isn't connected.` }); return; }
  const list = notes.map(n => ({ ...n, p: player }));
  const ports = player.port ? [{ port: player.port, ch: player.ch }] : [];
  let voice = player.voice, xlDelay = sound?.kind === 'xl';
  const wraps = [];
  if (backing?.notes?.length) {
    const xl = { sent: false, own: sound?.kind === 'xl' };
    const players = backing.tracks.map((t, ti) => (backing.notes.some(n => n.ti === ti) ? backingPlayer(t, ti, xl) : null));
    for (const n of backing.notes) if (players[n.ti]) list.push({ ...n, p: players[n.ti] });
    for (const c of backing.ccs || []) if (players[c.ti]?.cc) list.push({ ...c, dur: 0, p: players[c.ti] });
    players.forEach((p, ti) => {
      if (!p) return;
      if (p.port) ports.push({ port: p.port, ch: p.ch });
      if (p.voice) voice = true;
      if (p.change) list.push({ dt: Math.max(0, backing.tracks[ti].fromMs - 5), dur: 0, change: true, p });
      // Back to the first sound at each loop, if a later version of this track changed it.
      const t = backing.tracks[ti];
      if (p.wrap && backing.tracks.some(o => o !== t && o._part !== undefined && o._part === t._part && o.fromMs > 0)) wraps.push(p);
    });
    xlDelay ||= xl.sent;
  }
  list.sort((a, b) => a.dt - b.dt);
  // A sound sent to the XL needs a moment to load before the first note (150 ms wasn't enough).
  let base = Math.max(performance.now() + (xlDelay ? 400 : 60), at ? at - performance.timeOrigin : 0), k = 0;
  const pump = () => {
    const horizon = performance.now() + 200;
    for (;;) {
      if (k >= list.length) {
        if (!loopMs) { if (performance.now() > base + (list.at(-1)?.dt ?? 0) + (list.at(-1)?.dur ?? 0)) stopAudition(); return; }
        base += loopMs; k = 0;
        for (const p of wraps) p.wrap(base - 5); // sounds that changed during the loop go back
      }
      if (base + list[k].dt >= horizon) return;
      const n = list[k++];
      if (loopMs && n.dt >= loopMs) continue;
      if (n.change) n.p.change(base + n.dt);
      else if (n.cc !== undefined) n.p.cc(n.cc, n.v, base + n.dt);
      else n.p.play(n.note, n.vel, base + n.dt, loopMs ? Math.min(n.dur, loopMs - n.dt) : n.dur);
    }
  };
  audition = { timer: setInterval(pump, 50), ports, ti: player.ti, voice, link };
  if (!list.length) { stopAudition(); return; }
  pump();
}

// A take or clip into a pattern: the track and pattern the Recorder chose (else the selected
// ones), or a new track (`newRole`), optionally giving the track the clip's sound too. One undo step.
function takeToTrack({ items, fromBar = 0, bpm, synced, ti = sel.t, newRole = null, name = null, pattern = null, sound = null, meter = null }) {
  const reply = (text, ok = false) => soundChannel?.postMessage({ type: 'take-result', text, ok });
  const r = putClip(song, { items, fromBar, ti, newRole, name, pattern: pattern || views[ti]?.pat, sound, xlOut: xlOutName(), meter });
  if (r.error) { reply(r.error); return; }
  if (r.added) syncViews();
  if (sound?.kind === 'xl' && r.gave && liveSound === r.ti) setLiveSound(null);
  // Show where it went.
  setSel({ t: r.ti, i: 0, open: true });
  views[r.ti].pat = r.pattern;
  views[r.ti].page = 0;
  changed();
  if (r.added) renderSong();
  renderTracks();
  postSeqState();
  reply(`Put ${r.bars} bar${r.bars > 1 ? 's' : ''} into ${r.added ? 'a new track, ' : ''}${r.track.name} pattern ${r.pattern}${r.gave}.`
    + (!synced && bpm !== song.bpm ? ` It was played at ${bpm} BPM; the song is at ${song.bpm}.` : '') + (r.note || ''), true);
}
// The Sound Lab's "New song from these" (a collection): a new song with a track for each sound (up
// to MAX_TRACKS), each on the computer with that sound, in the role its type suggests. Refused while
// this song has unsaved changes.
const ROLE_OF_TYPE = { Drums: 'drums', Bass: 'bass', Pad: 'pad', Strings: 'pad', Keys: 'chords', Organ: 'chords', Brass: 'chords' };
function songFromSounds({ title, sounds = [], parts = false }) {
  const reply = (text, ok = false) => soundChannel?.postMessage({ type: 'song-made', text, ok });
  if (parts) { // with a first part for every sound (seq/starter.js)
    if (!sounds.length) { reply('No sounds to make tracks from.'); return; }
    const made = starterSong({ title, sounds });
    load(made.song, null, true);
    prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); paintSong(); // so Play runs the sections
    parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
    reply(`Started "${made.song.name}" with a first part on each of its ${made.song.tracks.length} tracks: ${made.song.bpm} bpm, ${made.key}, chords ${made.chords}.${made.left.length ? ` Left out (a song has ${M.MAX_TRACKS} tracks): ${made.left.join(', ')}.` : ''} Every part is yours to change: each track's Ideas offers others.`, true);
    return;
  }
  const s = M.newSong();
  s.name = String(title || 'Untitled').slice(0, 60);
  s.tracks = [];
  s.song = [{ bars: 4, play: [] }];
  // Drums first, then bass, then the rest, as tracks are usually laid out.
  const order = { drums: 0, bass: 1, chords: 2, pad: 3, lead: 4 };
  const list = sounds.map(x => ({ ...x, role: ROLE_OF_TYPE[x.type] || 'lead' })).sort((a, b) => order[a.role] - order[b.role]).slice(0, M.MAX_TRACKS);
  for (const x of list) M.addTrack(s, { role: x.role, name: M.freeTrackName(s, x.name.slice(0, 24)), mode: 'steps', inst: M.cleanInst({ name: x.name, patch: x.patch }) });
  if (!s.tracks.length) { reply('No sounds to make tracks from.'); return; }
  load(s, null, true);
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
  reply(`Started "${s.name}" with ${s.tracks.length} tracks${sounds.length > list.length ? ` (the first ${list.length} sounds; a song has ${M.MAX_TRACKS} tracks at most)` : ''}.`, true);
}

// A jam saved before the Jam became a view of the song (an instrument file of kind 'jam'): opened as
// an unsaved song, a track per layer and a section per moment, its loops kept (jam/tosong.js), in
// the Jam view. The old file stays where it is.
export function openJam(raw, file) {
  const clean = x => (x?.kind === 'lab' && x.patch ? x : null);
  const made = jamToSong(cleanJam(raw, clean));
  if (!made) { toast(`Nothing was looping in ${file ? `"${raw?.name || file}"` : 'that jam'}, so there's nothing to open.`, 'err'); return false; }
  load(made.song, null, true);
  showView('jam');
  toast(`"${song.name}" opens as a song: ${song.tracks.length} track${song.tracks.length === 1 ? '' : 's'} and ${song.song.length} section${song.song.length === 1 ? '' : 's'}, its loops kept.${made.notes.map(t => ` ${t}`).join('')} Save it to keep it as a song.`, 'ok');
  return true;
}
async function openJamFile(file) {
  try {
    const p = await storage.get('instruments', file);
    if (!isJamFile(p)) throw new Error('not a jam');
    openJam(p.jam, file);
  } catch (err) { toast(`Couldn't open that jam: ${err.message}`, 'err'); }
}

// Capture put a clip into a saved song and asks to see it: opened unless that would lose changes.
async function openSongFor(file) {
  const reply = (text, ok = false) => soundChannel?.postMessage({ type: 'take-result', text, ok });
  try { load(await storage.get('sequences', file), file); } catch (err) { reply(`Couldn't open ${file}: ${err.message}`); return; }
  refreshOpenList();
  reply(`Opened "${song.name}" in Song.`, true);
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
}
// The XL's output port name, for new tracks given an XL sound.
const xlOutName = () => song.tracks.find(x => isXLOut(x.out))?.out || outputs().find(looksLikeSynthOut)?.name || null;

// ---- Recording our own sound: the Recorder's Audio in "Ostinato (what it plays)" ----
// Everything this page plays (tracks, Lab instruments, keys played through), after the limiter;
// the metronome isn't in it. Saved as WAV like the Recorder's other recordings.
export let ownTap = null, ownMonitor = false, ownPeak = 0, ownLevelAt = 0;
function ownAudio() {
  ownTap ||= new Tap(synth.wake(), synth.mixOutput(), { onLevel: p => {
    ownPeak = Math.max(ownPeak, p);
    const now = performance.now();
    if (ownMonitor && now - ownLevelAt > 80) { soundChannel?.postMessage({ type: 'own-level', peak: ownPeak }); ownPeak = 0; ownLevelAt = now; }
  } });
  return ownTap.start().then(() => ownTap);
}
export const stamp = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
export async function saveOwn(chans, name) {
  const reply = (text, ok) => soundChannel?.postMessage({ type: 'take-result', text, ok });
  if (!chans?.[0]?.length) { reply('Nothing was recorded.'); return; }
  try {
    const file = await storage.save('audio', encodeWav(chans, ownTap.sampleRate), name);
    soundChannel?.postMessage({ type: 'recordings-changed' });
    reply(`Saved ${placeOf('audio', file)}`, true);
  } catch (err) { reply(`Couldn't save the recording: ${err.message}`); }
}
async function onOwnAudio(m) {
  if (m.cmd === 'monitor') { ownMonitor = !!m.on; if (ownMonitor) ownAudio(); }
  else if (m.cmd === 'start') { (await ownAudio()).record(); }
  else if (m.cmd === 'stop' && ownTap?.recording) { const name = `Recording ${stamp(Date.now())} (Ostinato)`; saveOwn((await ownTap.finish())?.chans, name); }
}

// A performance: count in, play, and stop after `bars` (or the song; null = until stopped).
// With ownAudio, our own sound is recorded too, from bar 1 to the end of the last notes.
async function recordPerformance({ bars, countIn, ownAudio: own }) {
  if (engine.playing) stop();
  if (own) (await ownAudio()).record();
  if (bars === 'song') {
    prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); paintSong();
    bars = song.song.reduce((n, x) => n + x.bars, 0);
  }
  perf = { timer: null, own: !!own };
  const started = play({ countIn });
  if (!started) return;
  const { t0, countIn: ci } = started;
  perf.t0 = t0;
  soundChannel?.postMessage({ type: 'performance', state: 'start', wall: performance.timeOrigin + t0 - ci - 250 });
  if (bars) perf.timer = setTimeout(() => endRun(perf, 1500), t0 - performance.now() + bars * M.barTicks(song.meter) * 60000 / (song.bpm * M.TICKS_PER_BEAT) + 30);
}

// A stem: one XL track of the song, solo, from bar 1 to the end, then `tail` seconds to ring out.
// Solo and mute are put back afterwards (and never become an undo step).
function printStem({ ti, tail = 2 }) {
  if (engine.playing) stop();
  if (!song.tracks[ti]) { soundChannel?.postMessage({ type: 'stem', state: 'end' }); return; }
  const saved = song.tracks.map(t => [t.mute, t.solo]), savedMode = prefs.mode;
  song.tracks.forEach((t, k) => { t.solo = k === ti; t.mute = false; });
  prefs.mode = 'song';
  engine.setMode('song');
  stem = { restore() {
    song.tracks.forEach((t, k) => { [t.mute, t.solo] = saved[k] || [t.mute, t.solo]; });
    prefs.mode = savedMode;
    engine.setMode(savedMode);
    renderTop(); renderTracks(); paintSong();
  } };
  renderTracks();
  // Half a second before bar 1, so the XL has loaded the track's sound.
  const started = play({ countIn: false, delay: 500 });
  if (!started) return;
  const ms = M.songTicks(song) * 60000 / (song.bpm * M.TICKS_PER_BEAT);
  soundChannel?.postMessage({ type: 'stem', state: 'start', wall: performance.timeOrigin + started.t0, ms, ti });
  stem.timer = setTimeout(() => endRun(stem, tail * 1000), started.t0 - performance.now() + ms + 30);
}

export function onRecorderMessage(m) {
  switch (m.type) {
    case 'get-seq-state': postSeqState(true); postTransport(); return true;
    case 'audition-take': auditionTake(m); return true;
    case 'open-jam': openJamFile(m.file); return true; // the Library's Open on a saved jam
    case 'stop-audition': stopAudition(); return true;
    case 'take-to-track': takeToTrack(m); return true;
    case 'open-song': if (m.demo) { load(demoSong(m.demo === true ? null : m.demo), null); parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin); } else openSongFor(m.file); return true;
    case 'sequences-changed': refreshOpenList(); return true;
    case 'new-song-from-sounds': songFromSounds(m); return true;
    case 'new-song-dialog': openNewSong(newSongEnv()); return true; // the ⌘K palette's New song…
    // Capture making an audio file: the master effects, and a track's settings if it plays on one.
    case 'rack-edit': onRackEdit(m); return true;
    case 'get-mix': soundChannel?.postMessage({ type: 'mix', masterFx: song.masterFx || null, track: song.tracks[m.ti] ? trackCopy(m.ti) : null }); return true;
    case 'clips-changed': loadClips(); return true;
    case 'patterns-changed': loadMine(); return true; // saved, renamed or removed in the Library
    case 'set-tempo': song.bpm = Math.max(20, Math.min(300, Math.round(m.bpm))); changed(); renderTop(); postSeqState(); return true;
    case 'record-performance': recordPerformance(m); return true;
    case 'stop-sequencer': stop(); return true;
    // The transport in the other tabs' top bars.
    case 'transport-cmd':
      if (m.cmd === 'play' && !engine.playing) { synth.wake(); play(); } else if (m.cmd === 'stop') stop(); else if (m.cmd === 'rec') setRec(!rec.on);
      return true;
    case 'print-stem': printStem(m); return true;
    case 'own-audio': onOwnAudio(m); return true;
    case 'library-changed': refreshOpenList(); loadMine(); loadClips(); return true; // after an import
  }
  return false;
}

// For the other parts of the page, which change these.
export function setStem(v) { return (stem = v); }
export function setPerf(v) { return (perf = v); }
export function setRun(v) { return (run = v); }
