// The Song page: loads and saves the song, undo, MIDI in and out, play and stop, the Jam view's
// hookup and start-up. No framework. `song` is what gets saved; `views` and `sel` (ui/state.js) are
// view state. The rest of the page is in js/seq/ui/, one file per part; each part's wiring runs from
// its init…() call below, where that code used to be, so start-up happens in the same order. State
// that several parts change has a setter in the file that owns it (setSel, setLoopSec…); reads use
// the live imported binding.
import * as M from './model.js';
import { Engine } from './engine.js';
import * as synth from './testsynth.js';
import { sampleClock } from '../core/audioclock.js';
import { renderSong as songToMidi, writeMidi } from './midifile.js';
import { portLabel } from '../core/midiports.js';
import { attachQwerty, QWERTY, qwertyRange, setQwertyScale } from '../core/qwerty.js';
import { attachJamView } from './jamview.js';
import * as LP from './loops.js';
import { clockOuts, keysIn, thruOn, snapKeysOn, resolveKeysIn } from '../core/settings.js';
import { needSound } from '../core/soundblocked.js';
import { pushEdit, step, pushSwitch, unsavedText } from '../core/history.js';
import { takeShared, onShared } from '../core/share.js';
import { WORKING_MS, keepVersion, loadVersions } from './versions.js';
import { openVersions } from './versionsui.js';
import { cut } from '../rec/audio.js';
import { $, COLORS, store, toast } from './ui/common.js';
import { armed, initState, live, prefs, savePrefs, sel, setArmed, setSel } from './ui/state.js';
import { hasRoll, initEditor, isDrums, pageSize, paintPlayhead, rollKeys, setPicks, syncViews, viewPattern, warnEmptyPools } from './ui/editor.js';
import { audition, backing, endBacking, later, logBacking, openJam, ownMonitor, ownTap, perf, postSeqState, postTransport, run, saveOwn, sentAnchor, setPerf, setRun, setStem, stamp, startBacking, stem, stopAudition, syncBacking } from './ui/recorder.js';
import { audioTime, ducksAt, editTrackSound, fxFor, initSounds, isXLOut, labFor, labSynths, liveSound, mixer, mixerOf, noteNow, openSounds, playNote, prepareSounds, preview, refreshInstruments, reportSound, setLiveSound, soundChannel, soundOfTrack, syncFx } from './ui/sounds.js';
import { endJamTake, endTaking, forgetTakes, held, initRecord, noteOfKey, onKeys, poolNotes, rec, releaseKey, setRec, setSustain, setTrying, sustain, sustained, syncTrial, takeUses, thru, trying } from './ui/record.js';
import { initChords, renderChords } from './ui/chords.js';
import { initMixer, padStop, renderMixer } from './ui/mixer.js';
import { edSec, initTimeline, loopSec, moveHead, paintSong, pickTrackSound, region, renderSong, renderTrack, renderTracks, setLoopSec, setSongSel, songOffs, songSel, syncLoop } from './ui/timeline.js';
import { initIdeas, loadClips, loadMine } from './ui/ideas.js';
import { addNoteAt, addTrackOf, addTrackMenuHTML, edit, initEdit, select } from './ui/edit.js';
import { emptySong, followSounds, initStart, renderStart } from './ui/start.js';
import { initFiles, openSharedSong, refreshOpenList, save } from './ui/files.js';
import { addSection, copyBox, dupSection, initActions, pasteBox, remapTakes, toggleLoop } from './ui/actions.js';
import { frozenPlays, placeFrozen, stopFrozen, syncFrozen } from './ui/freeze.js';

// helpers: ui/common.js

initState(); // the page's state (ui/state.js)

export let song;
export let fileName = null; // the file in data/sequences/ this song was loaded from or saved to
export let dirty = false;

export let views = []; // per track: { pat (pattern shown), page, kbdLow, lastNote, … }

export let jv = null; // the Jam view (jamview.js), made once the page is ready

let midi = null;
export let sysexOk = false; // SysEx is needed to send XL sounds

initEditor(); // the editor's grids (ui/editor.js)

// ---- undo, autosave ----
const undoStack = [], redoStack = [];
export let snapshot = null, lastPush = 0, saveTimer = null;

// Patterns made of loops (the Jam view, loops.js): a track's new step size re-works them out; steps
// edited by hand make one an ordinary pattern (what you hear stays; Undo brings the loops back).
let lastRates = [];
function settleLoops() {
  if (!song.tracks.some(t => M.patternNames(t).some(n => t.patterns[n].loops))) { lastRates = song.tracks.map(t => t.rate); return; }
  song.tracks.forEach((t, ti) => { if (lastRates[ti] && lastRates[ti] !== t.rate) LP.deriveTrack(t, { keepRate: true }); });
  lastRates = song.tracks.map(t => t.rate);
  const dropped = LP.settleLoops(song);
  if (dropped.length) toast(`${dropped.map(d => `Pattern ${d.name} on ${song.tracks[d.ti].name}`).join(', ')} ${dropped.length === 1 ? 'is an ordinary pattern' : 'are ordinary patterns'} now: you changed its steps, so the loops it was made of went. What you hear stays; Undo brings the loops back.`);
}

// Call after every edit. Quick repeated edits (dragging a slider) share one undo step, and so do
// all the notes recorded in one run (coalesce: 'rec').
export function changed({ coalesce = false } = {}) {
  settleLoops();
  const now = performance.now();
  if (coalesce === 'rec' ? !rec.pushed : !coalesce || now - lastPush > 800) {
    if (coalesce === 'rec') rec.pushed = true;
    pushEdit(undoStack, redoStack, snapshot);
    lastPush = now;
  }
  snapshot = JSON.stringify(song);
  dirty = true;
  syncBacking();
  saveWorking();
  renderFileBar();
  postSeqState();
  syncFx();
  cutMuted();
}

// A track muted (or another soloed) while playing goes quiet at once: its sounding notes are let go,
// long pads and releases included. Before, only its next notes were left out, so a held chord rang on.
let wasAudible = [];
function cutMuted() {
  const now = song.tracks.map((t, ti) => M.audible(song, ti));
  if (engine.playing) now.forEach((on, ti) => {
    if (on || wasAudible[ti] === false) return;
    labSynths.get(ti)?.synth.allOff(true);
    const t = song.tracks[ti], port = t.out !== M.COMPUTER && outPort(t.out), at = performance.now();
    if (port) for (const n of sounding) if (n.ti === ti && n.off > at) { send(port, [0x80 | n.ch, n.note, 0]); n.off = at; }
  });
  wasAudible = now;
}

// entry: the song before an edit (a string), or another song from before a switch ({ doc, meta };
// core/history.js), which comes back with its file name and saved state.
export function restore(entry) {
  const json = typeof entry === 'string' ? entry : entry.doc;
  if (engine.playing && typeof entry !== 'string') stop();
  const shape = `${song.tracks.length}/${song.song.length}`;
  song = M.normalizeSong(JSON.parse(json));
  snapshot = json;
  if (typeof entry === 'string') {
    dirty = true;
    // Takes live in the song, so Undo brings back or takes away its takes too. A recording under way
    // stops if the tracks moved under it.
    if (shape !== `${song.tracks.length}/${song.song.length}`) forgetTakes();
    takeUses.clear(); // Put back belongs to before the undo: Undo is the way back now
    syncTrial();
    if (armed !== null && armed >= song.tracks.length) setArmed(null);
    if (liveSound !== null && liveSound >= song.tracks.length) setLiveSound(null);
  }
  else { fileName = entry.meta.fileName; dirty = entry.meta.dirty; views = []; setSel({ t: M.playTrack(song, isDrums), i: 0, open: false }); setLiveSound(null); setArmed(null); }
  syncViews();
  syncBacking();
  saveWorking();
  renderAll();
  syncFrozen();
}
export const current = () => ({ doc: snapshot, meta: { fileName, dirty } });
export function undo() { const e = step(undoStack, redoStack, current()); if (e) restore(e); }
export function redo() { const e = step(redoStack, undoStack, current()); if (e) restore(e); }

// The song being edited is kept in this browser, so a reload never loses work.
export function saveWorking() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set('working', { song, fileName, dirty }), 300);
}

// Opens a song in place of this one. With unsaved changes, this one stays one Undo away (and a
// toast says so); returns that.
export function load(raw, file, isDirty = false) {
  if (engine.playing) stop();
  const was = song?.name, kept = snapshot !== null && pushSwitch(undoStack, redoStack, { ...current(), unsaved: dirty });
  song = M.normalizeSong(raw);
  jv?.tracksChanged();
  fileName = file;
  dirty = isDirty;
  views = [];
  setSel({ t: M.playTrack(song, isDrums), i: 0, open: false });
  // Another song starts from its top: no section looping (the Jam view sets its own when shown).
  setSongSel(0);
  setLoopSec(prefs.view === 'jam' && (jv?.repeat() ?? true) ? 0 : null);
  engine.loopSection = loopSec;
  syncLoop();
  syncViews();
  snapshot = JSON.stringify(song);
  setLiveSound(null);
  setArmed(null);
  forgetTakes();
  saveWorking();
  renderAll();
  syncFrozen();
  keptAt = Date.now();
  if (kept) toast(`Undo brings back "${was}" with its unsaved changes.`);
  return kept;
}

// Your own versions (seq/versions.js): each save and share, and every 10 minutes of unsaved work.
let keptAt = Date.now();
setInterval(() => {
  if (!dirty || Date.now() - keptAt < WORKING_MS) return;
  keptAt = Date.now();
  if (!song.id) { song.id = M.newSongId(); snapshot = JSON.stringify(song); saveWorking(); }
  keepVersion(song, 'working');
}, 60000);
$('#versions').onclick = async () => {
  openVersions({ song, list: await loadVersions(song.id), open: v => {
    load(JSON.parse(v.doc), fileName, true); // over the open song: Save makes it the current one
    toast(`Opened the version from ${new Date(v.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}: Save keeps it as "${song.name}"${fileName ? ', Revert goes back to the saved one' : ''}.`, 'ok');
  } });
};

// ---------------------------------------------------------------------------------------------
// MIDI and sound output

export const outputs = () => midi ? [...midi.outputs.values()].filter(p => p.state !== 'disconnected') : [];
const inputs = () => midi ? [...midi.inputs.values()].filter(p => p.state !== 'disconnected') : [];
export const outPort = name => outputs().find(p => p.name === name) || null;
let clockTargets = [];
export const updateClockTargets = () => { clockTargets = outputs().filter(p => clockOuts().includes(p.name)); };

export function send(port, data, at) {
  try { port.send(data, at); } catch (e) { console.warn('MIDI send failed', port.name, e); }
}

export const sounding = []; // MIDI notes the engine has started, so Stop can silence them
// Track volume → computer-sound gain: 0-100 fades in (100 = normal), 100-127 boosts up to 4×.
export const gainOf = M.trackGain;
export const sendVolume = (t, port = outPort(t.out)) => { if (port) send(port, [0xb0 | (t.ch - 1), 7, t.vol]); };
// A hardware track's pan, as CC 10 (64 = centre).
export const sendPan = (t, port = outPort(t.out)) => { if (port) send(port, [0xb0 | (t.ch - 1), 10, Math.round(64 + (t.pan || 0) * 63)]); };

// The metronome rides on the engine's MIDI clock (24 pulses a quarter note), counted from each
// bar's start: a click per beat of the bar's meter (quarters in x/4, eighths in x/8), the first one
// accented.
let pulses = 0, barMeter = '4/4';
const beatMs = meter => 60000 / song.bpm * 4 / M.meterParts(meter).d;
const clickOn = () => prefs.click === 'on' || (prefs.click === 'rec' && (rec.on || !!perf));
let barSeq = 0, relabelled = null; // the sink's bar updates, and a relabel of the latest (engine.backdate)
const sink = {
  start(at) { pulses = 0; for (const p of clockTargets) send(p, [0xfa], at); },
  clock(at) {
    if (pulses % (96 / M.meterParts(barMeter).d) === 0 && clickOn()) synth.click(at, pulses === 0, prefs.clickVol / 100);
    pulses++;
    for (const p of clockTargets) send(p, [0xf8], at);
  },
  stop() {
    const now = performance.now();
    for (const p of clockTargets) send(p, [0xfc]);
    const channels = new Map();
    for (const s of sounding) {
      if (s.off > now) send(s.port, [0x80 | s.ch, s.note, 0]);
      channels.set(`${s.port.id}:${s.ch}`, s);
    }
    for (const s of channels.values()) send(s.port, [0xb0 | s.ch, 123, 0]); // All Notes Off
    sounding.length = 0;
    synth.stopAll();
    stopFrozen();
    for (const l of labSynths.values()) l.synth.allOff(true);
    mixer?.reset();
  },
  // Song automation: computer tracks through their mixer strip; hardware as CC 7, CC 74 or the lane's CC.
  auto(ti, lane, v, at) {
    const t = song.tracks[ti];
    if (!t) return;
    if (t.out === M.COMPUTER) { if (lane.target !== 'cc') { fxFor(ti); mixerOf().automate(ti, lane.target, v, audioTime(at)); } return; }
    const port = outPort(t.out), cc = M.autoCC(lane);
    if (port && cc != null) send(port, [0xb0 | (t.ch - 1), cc, lane.target === 'level' ? Math.round(Math.min(127, t.vol) * v) : Math.round(v * 127)], at);
  },
  cc(ti, cc, value, at) {
    const t = song.tracks[ti], port = t.out === M.COMPUTER ? null : outPort(t.out);
    if (port) send(port, [0xb0 | (t.ch - 1), cc, value], at);
    logBacking('ccs', { ti, tick: r1(engine.tickAt(at)), cc, v: value });
  },
  note(ti, note, vel, at, dur) {
    if (mixer && ducksAt(song.tracks[ti], note)) mixer.duckAt(audioTime(at));
    if (!frozenPlays(ti, at)) playNote(ti, note, vel, at, dur); // a frozen track's recording plays instead (ui/freeze.js)
    logBacking('notes', { ti, tick: r1(engine.tickAt(at)), note, vel, len: r1(dur / engine.tickMs) });
  },
  place(pos, at) { placeFrozen(pos, at); }, // song mode: where the song is, at each section and jump
  // Visual updates happen when the sound does, not when it's scheduled.
  step(ti, pos, pattern, at, silent, notes) { later(at, () => showStep(ti, pos, pattern, silent, notes)); },
  bar(section, bar, at) {
    const meter = engine.meterNow(song);
    pulses = 0;
    barMeter = meter;
    // For Capture: where the meter changes (see "Backing" below).
    if (run && meter !== backing.meter) { backing.meter = meter; backing.meters.push({ tick: Math.round(engine.tickAt(at)), meter }); }
    const seq = ++barSeq;
    later(at, () => {
      const r = relabelled?.seq === seq ? relabelled : { section, bar };
      Object.assign(live, { section: r.section, bar: r.bar, barAt: performance.now(), meter }); live.bars++; paintSong();
    });
  },
  // The bar playing now is counted as another (engine.backdate: the section grew under it), also
  // when its own update, scheduled ahead, hasn't been shown yet.
  relabel(section, bar) { relabelled = { seq: barSeq, section, bar }; Object.assign(live, { section, bar }); paintSong(); },
  // The loop region came round (or Play started) part way into a bar: `into` ticks into bar `bar` of
  // `section`. The click carries on from that beat; the display counts the bar from where it began.
  wrap(section, bar, into, at) {
    const meter = engine.meterNow(song);
    pulses = Math.round(into / M.CLOCK_TICKS);
    barMeter = meter;
    const seq = ++barSeq, began = at - into * engine.tickMs;
    later(at, () => { if (barSeq === seq) { Object.assign(live, { section, bar, barAt: began, meter }); paintSong(); } });
  },
};
export const r1 = v => Math.round(v * 10) / 10;

// Recent playing: ui/recorder.js

initSounds(); // track sounds (ui/sounds.js)

export const engine = new Engine({ song: () => song, now: () => performance.now(), pool: ti => poolNotes(ti), sink });
// The sound sleeps while nothing sounds (core/audiosleep.js, testsynth.js); these keep it awake.
synth.keepAwakeWhile(() => engine.playing || held.length > 0 || sustained.size > 0 || !!audition || !!ownTap?.recording || ownMonitor
  || [...labSynths.values()].some(l => l.synth.holding()));

// A worker keeps time even when the tab is in the background (page timers get slowed there).
const ticker = new Worker(URL.createObjectURL(new Blob(
  ['let id; onmessage = e => { clearInterval(id); if (e.data) id = setInterval(() => postMessage(0), e.data); };'],
  { type: 'text/javascript' })));
ticker.onmessage = () => { if (synth.context()) sampleClock(synth.context()); engine.pump(); if (engine.anchor !== sentAnchor) postTransport(); };

// `countIn` (true/false) overrides the Rec count-in setting (the Recorder's performances).
export function play({ countIn: force, delay = 0, from, at = null } = {}) {
  if (engine.playing) return null;
  engine.from = from ?? loopSec ?? 0;
  engine.loopSection = loopSec;
  syncLoop();
  engine.startTick = from == null && region() ? region().from : null; // Play starts at the loop region
  engine.jumpTo = null;
  synth.wake();
  synth.resetLoudness(); // the Output strip's "song so far" starts again
  updateClockTargets();
  engine.mode = prefs.mode;
  prepareSounds();
  setRun(Date.now());
  rec.pushed = false;
  startBacking();
  // Count-in: with Rec on, one bar of clicks (in the first bar's meter) before the first beat.
  const first = engine.mode === 'song' ? M.meterAt(song, engine.from) : song.meter, beats = M.meterParts(first).n, bm = beatMs(first);
  const countIn = at === null && (typeof force === 'boolean' ? force : rec.on && prefs.countIn) ? beats * bm : 0;
  const t0 = engine.play({ delay: countIn + delay, at });
  for (let k = 0; countIn && k < beats; k++) synth.click(t0 - countIn + k * bm, k === 0, prefs.clickVol / 100);
  Object.assign(live, { pos: [], pattern: [], silent: [], poolNote: [], section: 0, bar: 0, bars: 0, barAt: t0, startAt: t0, meter: first, countBeats: beats, countMs: bm });
  ticker.postMessage(25);
  warnEmptyPools();
  $('#play').classList.add('playing');
  requestAnimationFrame(showPosition);
  postTransport();
  return { t0, countIn };
}

// Automation undone: strips back to their settings, hardware levels back to the track's (Stop, or
// leaving song mode, where automation doesn't play).
export function resetAuto() {
  mixer?.reset();
  for (const l of song.auto || []) { const t = song.tracks[l.ti]; if (l.target === 'level' && t && t.out !== M.COMPUTER) sendVolume(t); }
}
export function stop() {
  endTaking();
  endJamTake();
  engine.stop();
  resetAuto();
  endBacking();
  ticker.postMessage(0);
  stopAudition();
  padStop();
  if (perf) {
    clearTimeout(perf.timer);
    soundChannel?.postMessage({ type: 'performance', state: 'end', wall: perf.endWall ?? Date.now() });
    if (perf.own && ownTap?.recording) {
      // The file starts exactly at bar 1 (the count-in isn't in it).
      const t0 = perf.t0, name = `Performance ${stamp(Date.now())} (Ostinato)`;
      ownTap.finish().then(r => {
        const from = ownTap.frameAt(t0);
        if (r) saveOwn(cut(r, from, r.frame + r.chans[0].length - from), name); else saveOwn(null);
      });
    }
    setPerf(null);
  }
  if (stem) { clearTimeout(stem.timer); stem.restore(); soundChannel?.postMessage({ type: 'stem', state: 'end' }); setStem(null); }
  postTransport();
  $('#play').classList.remove('playing');
  $('#pos').textContent = '—';
  postPos('—');
  renderTracks();
  paintSong();
}

// The position for the other tabs' top bars (core/topbar.js), when it changes.
let lastPos = '';
function postPos(text) { if (text !== lastPos) { lastPos = text; soundChannel?.postMessage({ type: 'pos', text }); } }

function showPosition() {
  if (!engine.playing) return;
  if (performance.now() < live.startAt) {
    $('#pos').textContent = `count-in ${live.countBeats - Math.floor((live.startAt - performance.now()) / live.countMs)}`;
    requestAnimationFrame(showPosition);
    return;
  }
  const beat = Math.min(M.meterParts(live.meter).n, Math.floor((performance.now() - live.barAt) / beatMs(live.meter)) + 1);
  $('#pos').textContent = engine.mode === 'song'
    ? `§${live.section + 1} · bar ${live.bar + 1} · ${beat}`
    : `bar ${Math.max(1, live.bars)} · ${beat}`;
  postPos($('#pos').textContent);
  moveHead();
  requestAnimationFrame(showPosition);
}

function showStep(ti, pos, pattern, silent, notes) {
  const v = views[ti];
  if (!v) return;
  const switched = pattern !== live.pattern[ti] || silent !== live.silent[ti];
  live.pos[ti] = pos;
  live.pattern[ti] = pattern;
  live.silent[ti] = silent;
  if (notes.length && song.tracks[ti].mode === 'pool') live.poolNote[ti] = notes[0];
  let redraw = switched; // pattern buttons show which pattern is playing
  if (switched && !silent && (prefs.follow || engine.mode === 'loop') && v.pat !== pattern) { v.pat = pattern; v.page = 0; }
  if (prefs.follow && v.pat === pattern) {
    const page = Math.floor(pos / pageSize(ti));
    if (page !== v.page) { v.page = page; redraw = true; }
  }
  if (redraw) renderTrack(ti); else paintPlayhead(ti);
}

initRecord(); // keys in, takes and Rec (ui/record.js)

async function initMidi() {
  if (new URLSearchParams(location.search).has('sim')) await import('../../tools/fakesynth.js');
  if (!navigator.requestMIDIAccess) { status('No Web MIDI · computer sound only', 'warn'); renderPorts(); return; }
  try {
    midi = await navigator.requestMIDIAccess({ sysex: true });
    sysexOk = true;
  } catch {
    try { midi = await navigator.requestMIDIAccess(); } catch { /* blocked entirely */ }
    if (!midi) {
      status('MIDI blocked · computer sound only', 'err');
      renderPorts();
      toast('MIDI access was blocked. Allow MIDI for this page in Chrome\'s site settings and reload. The computer test sound still works.', 'err');
      return;
    }
    toast('SysEx is blocked, so XL sounds can\'t be sent with tracks. Notes still play.', 'err');
  }
  midi.onstatechange = () => { wireInputs(); renderPorts(); renderTracks(); };
  wireInputs();
  renderPorts();
  renderTracks();
}

const wired = new WeakSet();
function wireInputs() {
  for (const input of inputs()) {
    if (wired.has(input)) continue;
    wired.add(input);
    input.addEventListener('midimessage', e => {
      const d = e.data;
      if (input.name !== keysIn()) return;
      // Only while the sequencer is on screen: keys played while auditioning in the microKORG XL editor
      // shouldn't fill in steps behind your back. On the Library they still play the selected track (when
      // Song is where you came from), but only sound. A key let go after leaving always ends its note.
      const type = d[0] & 0xf0, up = type === 0x80 || (type === 0x90 && !d[2]) || (type === 0xb0 && d[1] === 64 && d[2] < 64);
      if (keysHere() && type === 0x90 && d[2]) needSound(synth.wake());
      if (onScreen() && keysHere()) { if (!jv?.padMessage(d, e.timeStamp)) onKeys(d, e.timeStamp); }
      else if (up && held.length) onKeys(d, e.timeStamp);
      else if (keysHere() || up) thruOnly(d, e.timeStamp);
    });
    input.open?.().catch(() => {});
  }
}

export const onScreen = () => !window.frameElement || !window.frameElement.hidden;
// Which view index.html shows, and whose sound your keyboard plays (`keys`: Song's or the Sound Lab's;
// the Library has none, so there it's the one you were on last). Off screen, keys play through the
// selected track (so what you play is heard, and captured with its sound) but don't change any pattern.
export let view = 'sequencer';
let keysFor = null;
const keysHere = () => (keysFor ? keysFor === 'sequencer' : onScreen());
addEventListener('message', e => {
  if (e.origin !== location.origin) return;
  if (e.data?.type === 'view') {
    const came = e.data.view === 'sequencer' && view !== 'sequencer';
    view = e.data.view; keysFor = e.data.keys || null;
    if (came || e.data.welcome === false) followSounds();
  }
  if (e.data?.type === 'song-view') showView(e.data.view); // the host was asked for the Jam (an old link)
});
parent.postMessage({ type: 'view-hello' }, location.origin);
export function thruOnly(data, at) {
  const type = data[0] & 0xf0, key = data[1];
  if (type === 0xb0 && key === 64) setSustain(data[2] >= 64, at);
  else if (type === 0xb0 && key === 67) for (const l of labSynths.values()) l.synth.setPedal('soft', data[2] >= 64);
  else if (type === 0x90 && data[2] > 0) {
    if (sustained.delete(key)) releaseKey(key, at);
    if (!thruOn()) return;
    thru.get(key)?.();
    thru.set(key, noteNow(sel.t, noteOfKey(key), data[2]));
    reportSound(soundOfTrack(sel.t));
  } else if (type === 0x80 || type === 0x90) { if (sustain) sustained.add(key); else releaseKey(key, at); }
}

// The computer keyboard as MIDI in (core/qwerty.js): typed here, or on the Capture tab.
export const onQwerty = (d, ts) => onKeys(d, ts);
attachQwerty({ active: () => (keysIn() === QWERTY || !!jv?.on) && onScreen(), onMessage: onQwerty, channel: soundChannel, from: 'sequencer', drums: () => !!song.tracks[sel.t] && isDrums(song.tracks[sel.t]),
  onOctave: () => { renderPorts(); toast(`Computer keyboard: ${qwertyRange()}`); }, onMode: text => toast(text) });

function status(text, kind = '') {
  const el = $('#midi-status');
  el.textContent = text;
  el.className = `status-pill ${kind}`;
}

export function renderPorts() {
  const ins = inputs(), outs = outputs();
  resolveKeysIn(ins); // the keyboard you play: chosen under Setup, for every tab (core/settings.js)
  updateClockTargets();
  if (midi) status(`MIDI: ${outs.length} output${outs.length === 1 ? '' : 's'}, ${ins.length} input${ins.length === 1 ? '' : 's'}`, outs.length ? 'ok' : 'warn');
}

// ---------------------------------------------------------------------------------------------
// Rendering

function renderAll() {
  renderTop();
  renderFileBar();
  renderSong();
  renderChords();
  renderMixer();
  renderTracks();
  jv?.render();
}

initChords(); // the chord track (ui/chords.js)

initMixer(); // the Mixer and Render (ui/mixer.js)

export function renderTop() {
  postSeqState();
  setQwertyScale(song.scale); // chord mode builds chords in the song's scale
  const setVal = (el, v) => { if (document.activeElement !== el) el.value = v; };
  setVal($('#bpm'), song.bpm);
  $('#meter').value = song.meter;
  setVal($('#swing'), song.swing);
  $('#swing-val').textContent = `${song.swing}%`;
  $('#scale-type').value = song.scale ? song.scale.type : '';
  $('#scale-root').value = song.scale ? song.scale.root : 0;
  $('#scale-root').disabled = !song.scale;
  $('#snap-keys').hidden = !song.scale;
  $('#snap-keys').classList.toggle('on', snapKeysOn());
  $('#snap-keys').setAttribute('aria-pressed', snapKeysOn());
  syncFx();
}

export function renderFileBar() {
  const name = $('#song-name');
  if (document.activeElement !== name) name.value = song.name;
  $('#dirty').hidden = !dirty;
  $('#dirty').textContent = unsavedText(!!fileName);
  $('#revert').hidden = !(dirty && fileName);
  $('#delete').disabled = !fileName;
  $('#undo').disabled = !undoStack.length;
  $('#redo').disabled = !redoStack.length;
  document.title = `${song.name}${dirty ? ' •' : ''} · Ostinato`;
  renderStart();
  postSeqState();
}

initTimeline(); // the timeline (ui/timeline.js)

initIdeas(); // ideas, the pattern library and AI patterns (ui/ideas.js)

// ---------------------------------------------------------------------------------------------
// Files to download

export function download(bytes, name, type = 'audio/midi') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const midName = name => `${name.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'song'}.mid`;
$('#export').onclick = () => {
  const r = songToMidi(song);
  if (!r.tracks.some(t => t.notes.length)) { toast('The song has no notes to export.'); return; }
  download(writeMidi(r), midName(song.name));
  toast(`Exported ${r.bars} bars at ${r.bpm} BPM, one MIDI track per sequencer track. Drag the file into Ableton's Arrangement view.`, 'ok');
};

initEdit(); // editing (ui/edit.js)

initFiles(); // song files (ui/files.js)

initActions(); // box, section and track actions (ui/actions.js)

// ---------------------------------------------------------------------------------------------
// Keyboard shortcuts

document.addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
  if (e.target.closest('input, select, textarea')) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && !e.altKey && prefs.view !== 'jam') {
    const k = e.key.toLowerCase();
    if (k === 'c' && !String(getSelection())) { e.preventDefault(); copyBox(sel.t, edSec); return; }
    if (k === 'v') { e.preventDefault(); pasteBox(sel.t, edSec); return; }
    if (k === 'a' && hasRoll(sel.t) && !e.shiftKey) { const notes = M.rollNotes(viewPattern(sel.t)); if (notes.length) { e.preventDefault(); setPicks(sel.t, notes); renderTrack(sel.t); return; } }
    if (k === 'd') { e.preventDefault(); if (e.shiftKey) addSection(songSel); else dupSection(songSel); return; }
  }
  // ⌥L: L alone is a note key when the computer keyboard plays (core/qwerty.js), which takes it first.
  if (e.altKey && !mod && e.code === 'KeyL' && prefs.view !== 'jam') { e.preventDefault(); toggleLoop(songSel); return; }
  if (mod || e.altKey) return;
  const ti = sel.t, t = song.tracks[ti], pat = viewPattern(ti), s = M.stepAt(pat, sel.i);
  if (rollKeys(e, ti)) return;
  const cover = M.coverMap(pat);
  const go = i => {
    i = (i + pat.length) % pat.length;
    i = cover[i] >= 0 ? cover[i] : i;
    views[ti].page = Math.floor(i / pageSize(ti));
    select(ti, i, sel.open);
  };
  switch (e.key) {
    case ' ': e.preventDefault(); if (engine.playing) stop(); else play(); break;
    case 'r': case 'R': setRec(!rec.on); break;
    case 'm': case 'M': if (prefs.view !== 'jam' && t) { t.mute = !t.mute; changed(); renderTracks(); toast(`${t.name} ${t.mute ? 'muted' : 'back on'}.`); } break;
    case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': {
      const n = +e.key - 1;
      if (song.tracks[n] && n !== ti) select(n, Math.min(sel.i, M.coverMap(viewPattern(n)).length - 1), sel.open);
      break;
    }
    case 'ArrowRight': e.preventDefault(); go(s ? s.i + s.len : sel.i + 1); break;
    case 'ArrowLeft': e.preventDefault(); go(sel.i - 1); break;
    case 'ArrowUp': case 'ArrowDown': {
      if (!s || t.mode === 'pool' || !s.notes.length) break;
      e.preventDefault();
      const d = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1);
      if (s.notes.every(n => n + d >= 0 && n + d <= 127)) {
        edit(ti, () => { M.mapNotes(s, n => n + d); }, { coalesce: true });
        views[ti].lastNote = s.notes[0];
        preview(ti, s.notes.at(-1));
      }
      break;
    }
    case 'Enter': if (!s) { e.preventDefault(); sel.open = true; edit(ti, () => addNoteAt(ti, sel.i)); } break;
    case 'Backspace': case 'Delete': if (s) { e.preventDefault(); edit(ti, () => M.removeStep(pat, sel.i)); } break;
    case 'Escape': if (trying) { setTrying(null); syncTrial(); renderSong(); } else if (sel.open) { sel.open = false; renderTrack(ti); } break;
  }
});

// ---------------------------------------------------------------------------------------------
// Two ways to work on the song: Arrange (all of the above) and Jam (jamview.js), which plays the
// section you're in over and over and puts what you loop into it.

export const latencyMs = () => { const ac = synth.context(); return ac ? ((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000 : 0; };
// Take section i out of the song (never the last one). While playing, sections after it move up
// one, and if it's the one playing, the song goes to what's now in its place on the next bar.
export function removeSection(i) {
  if (song.song.length <= 1 || !song.song[i]) return false;
  const was = songOffs();
  song.song.splice(i, 1);
  remapTakes(was, k => (k === i ? null : k > i ? k - 1 : k));
  forgetTakes();
  const last = song.song.length - 1, fix = k => (k === null || k === undefined ? k : k > i ? k - 1 : Math.min(k, last));
  if (loopSec === i) setLoopSec(prefs.view === 'jam' ? Math.min(i, last) : null); else setLoopSec(fix(loopSec));
  setSongSel(prefs.view === 'jam' ? Math.min(i, last) : Math.max(0, i - 1));
  if (engine.playing) {
    const was = engine.section;
    engine.section = fix(was);
    engine.loopSection = loopSec;
    if (engine.jumpTo !== null) engine.jumpTo = engine.jumpTo === i ? null : fix(engine.jumpTo);
    if (was === i) engine.jumpTo = engine.section;
    if (engine.from !== undefined && engine.from !== null) engine.from = fix(engine.from);
  }
  return true;
}
// The Jam view plays the song's sections: with Repeat section on (the default) the one you're in
// over and over, off the song straight through from it.
export function jamSection(i) {
  const repeat = jv?.repeat() ?? true;
  setSongSel(i);
  setLoopSec(repeat ? i : null);
  engine.loopSection = loopSec;
  if (prefs.mode !== 'song') { prefs.mode = 'song'; savePrefs(); if (engine.playing) { engine.from = i; engine.setMode('song'); } }
  else if (engine.playing && engine.section !== i) engine.jumpTo = i;
}
jv = attachJamView({
  engine, toast, colors: COLORS,
  song: () => song,
  changed: o => changed(o),
  renderArrange: () => renderAll(), // and the Jam view
  section: () => (engine.playing && engine.mode === 'song' ? engine.section : Math.min(songSel, song.song.length - 1)),
  goSection: i => { jamSection(i); renderSong(); },
  removeSection: i => removeSection(i),
  selTrack: () => Math.min(sel.t, song.tracks.length - 1),
  selectTrack: ti => select(ti, 0, sel.open),
  latencyMs, onScreen,
  setBpm: v => { song.bpm = v; renderTop(); },
  play: ({ at, from }) => { jamSection(from); play({ at, from }); },
  // Start the section again from a loop just made (nothing was heard there, so nothing is cut off).
  restart: ({ at, from }) => { if (perf || stem) return; stop(); jamSection(from); play({ at, from }); },
  clicking: () => engine.playing && clickOn(),
  playStop: () => { if (engine.playing) stop(); else { jamSection(songSel); play({ from: songSel }); } },
  allOff: ti => labSynths.get(ti)?.synth.allOff(),
  labFor,
  undo,
  soundName: ti => { const t = song.tracks[ti]; return t.out === M.COMPUTER ? (t.inst ? t.inst.name : `${t.voice} (test voice)`) : isXLOut(t.out) ? (t.sound?.name || 'XL sound') : `${portLabel(outPort(t.out) || { name: t.out })} ch ${t.ch}`; },
  canEdit: ti => { const t = song.tracks[ti]; return t.out === M.COMPUTER && !!t.inst; },
  editSound: ti => editTrackSound(ti),
  pickSound: (ti, anchor) => {
    const t = song.tracks[ti];
    if (t.out === M.COMPUTER) pickTrackSound(ti, anchor);
    else if (isXLOut(t.out)) openSounds(ti, 'plays');
    else toast(`${t.name} plays ${portLabel(outPort(t.out) || { name: t.out })}: choose its program in Arrange.`);
  },
  volumeChanged: ti => { const t = song.tracks[ti]; if (t.out !== M.COMPUTER) sendVolume(t); else if (t.inst) labFor(ti); },
  addTrackMenu: () => { $('#jam-add-menu').innerHTML = addTrackMenuHTML(); $('#jam-add-menu').hidden = !$('#jam-add-menu').hidden; },
});
$('#jam-add-menu').onclick = e => { const b = e.target.closest('[data-role]'); if (!b) return; $('#jam-add-menu').hidden = true; addTrackOf(b.dataset.role); jv.tracksChanged(); jv.render(); };
document.addEventListener('pointerdown', e => { if (!e.target.closest('.add-track-wrap')) $('#jam-add-menu').hidden = true; });
export function showView(v) {
  prefs.view = v === 'jam' ? 'jam' : 'arrange';
  savePrefs();
  const jam = prefs.view === 'jam';
  $('#arrange').hidden = jam;
  $('#jam-view').hidden = !jam;
  document.querySelectorAll('#views button').forEach(b => b.classList.toggle('on', b.dataset.v === prefs.view));
  document.body.classList.toggle('jamming', jam);
  if (jam) jamSection(engine.playing && engine.mode === 'song' ? engine.section : Math.min(songSel, song.song.length - 1));
  // The Jam view repeats the section you're in; Arrange plays the song through unless you Loop it.
  else if (loopSec !== null) { setLoopSec(null); engine.loopSection = null; }
  syncLoop(); // Arrange loops the song's region; the Jam view repeats its section instead
  jv.show(jam);
  renderTop();
  if (!jam) renderSong();
}
$('#views').onclick = e => { const v = e.target.closest('[data-v]')?.dataset.v; if (v) showView(v); };
// While playing, the Jam view's playheads need the page's 'playing' look.
setInterval(() => document.body.classList.toggle('playing', engine.playing), 200);

// ---------------------------------------------------------------------------------------------
// Start

{
  const w = store.get('working', null);
  const sharedText = takeShared('song'); // opened from a share link (index.html holds it)
  let ok = false;
  // An unchanged, unsaved song kept from before Song started empty is only the demo that used to open by itself.
  let old = false;
  try { old = !!window.top.welcomeHost?.first && !w?.dirty && !w?.fileName; } catch { /* on its own */ }
  if (w?.song && !old) {
    try { load(w.song, w.fileName || null, !!w.dirty); ok = true; } catch { /* start an empty one */ }
  }
  if (!ok) load(emptySong(), null);
  initStart(soundChannel);
  refreshOpenList();
  refreshInstruments();
  loadMine();
  loadClips();
  initMidi();
  soundChannel?.postMessage({ type: 'get-program' });
  showView(prefs.view);
  // The Jam tab's unsaved jam, from before the Jam was a view of the song: opened once as an unsaved
  // song (the song you had stays one Undo away), then forgotten.
  try {
    const old = JSON.parse(localStorage.getItem('mkxl.jam.working') || 'null');
    localStorage.removeItem('mkxl.jam.working');
    if (old?.dirty && old.jam) openJam(old.jam, null);
  } catch { /* nothing to bring over */ }
  if (sharedText) openSharedSong(sharedText);
  onShared('song', openSharedSong);
}

// For the other parts of the page, which change these.
export function setWasAudible(v) { return (wasAudible = v); }
export function setDirty(v) { return (dirty = v); }
export function setFileName(v) { return (fileName = v); }
export function setKeptAt(v) { return (keptAt = v); }
export function setSnapshot(v) { return (snapshot = v); }
