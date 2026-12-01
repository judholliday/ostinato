// The sequencer page: draws the song, handles editing, and connects the engine to MIDI outputs
// and the test synth. No framework. `song` is what gets saved; `views` and `sel` are view state.
import { icon } from '../core/icons.js';
import * as M from './model.js';
import { LOUD_TARGETS } from '../core/loudness.js';
import { encodeM4a, m4aSupported } from '../core/m4a.js';
import { Engine, LOOKAHEAD_MS } from './engine.js';
import * as synth from './testsynth.js';
import { demoSong } from './demo.js';
import { openNewSong } from './newsongui.js';
import { randomIdea } from './generate.js';
import { starterSong } from './starter.js';
import { FACTORY, typeOf } from '../lab/sounds.js';
import { STYLES, styleById } from './styles.js';
import { mutate, cross } from './breed.js';
import { writeMidi, renderSong as songToMidi } from './midifile.js';
import * as C from './capture.js';
import * as CH from './chords.js';
import * as CT from './chordtools.js';
import { STARTER_TRACKS, addStarterTrack, keepLanes, putClip, patternMeter, guessClipRole, trackSound } from './putclip.js';
import { Mixer, stripFilters } from './mixer.js';
import { renderSongAudio, finish as finishRender, soundLength, measureBalance } from './songrender.js';
import { proposeLevels } from './balance.js';
import { PAD_MODES, PAD_LABELS, PAD_HELP, padValues } from './perfpad.js';
import { STOCK } from './stock.js';
import { portLabel, looksLikeSynthIn, looksLikeSynthOut } from '../core/midiports.js';
import { soundReporter } from '../core/sounding.js';
import { showAudioDelay } from '../core/audiodelay.js';
import { openSoundPicker, closeSoundPicker } from '../core/soundpicker.js';
import { refreshPicker, openPicker } from '../core/picker.js';
import { commonType } from '../core/catalog.js';
import { deviceForOut } from '../core/devices.js';
import { storage, placeOf, stemOf, FACTORY_SAMPLES } from '../core/storage.js';
import { STATIC } from '../core/mode.js';
import { QWERTY, attachQwerty, qwertyRange, setQwertyScale } from '../core/qwerty.js';
import { LabSynth, FxChain } from '../lab/engine.js';
import { rackOf, SYNC, MODULES, turnKnob, sendChanges } from '../lab/patch.js';
import { macroForCC, panelForCC } from '../core/knobs.js';
import { attachJamView } from './jamview.js';
import * as LP from './loops.js';
import * as TK from './takes.js';
import { jamToSong } from '../jam/tosong.js';
import { cleanJam, isJamFile } from '../jam/model.js';
import { keysIn, resolveKeysIn, onSetting, setting, setSettings, thruOn, clockOuts, soundFollowsOn } from '../core/settings.js';
import { pushEdit, pushSwitch, step, unsavedText } from '../core/history.js';
import { openShareDialog, openChangesDialog, recordingsIn, takeShared, onShared, decodeShare } from '../core/share.js';
import { songChanges } from './songdiff.js';
import { keepVersion, loadVersions, WORKING_MS } from './versions.js';
import { openVersions } from './versionsui.js';
import { exportBundle } from '../core/transfer.js';
import { FACTORY_RACKS } from '../lab/racks.js';
import { editSound } from '../core/editsound.js';
import { Tap, cut, encodeWav } from '../rec/audio.js';

const $ = sel => document.querySelector(sel);
// The selected-thing panel shows track and section controls outside #tracks and #song, so their
// handlers listen there too (the track part sits in a data-t element, like a track).
// The track's controls: the editor, its settings, and a track's FX in its Mixer strip (all inside data-t).
function onTracks(type, fn) { for (const id of ['#tracks', '#mixer']) $(id).addEventListener(type, fn); }
function onSong(type, fn) { $('#song').addEventListener(type, fn); $('#insp-sec').addEventListener(type, fn); }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff6a2b', '#4fc28a', '#6aa9ff', '#c38bff', '#f3b33d', '#ff5fa2', '#3fd0d4', '#b5c94a'];

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('mkxl.seq.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('mkxl.seq.' + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}

// ---------------------------------------------------------------------------------------------
// State

let song;
let fileName = null; // the file in data/sequences/ this song was loaded from or saved to
let dirty = false;
const prefs = { songOpen: true, chordsOpen: false, mixOpen: false, mode: 'song', follow: true, soundFollows: true, thru: true, clockOut: [], click: 'rec', countIn: true, clickVol: 60, ...store.get('prefs', {}) };
// Arrange always plays the song (Nov 2026): the Loop patterns switch, where each track repeated a pattern of its
// own and the sections were ignored, is gone; ⟳ Loop it (L) repeats a section, the Jam view switches live.
prefs.mode = 'song';
// The performance pad's state (perfStrip below).
const xy = { mode: PAD_MODES.includes(prefs.perfMode) ? prefs.perfMode : 'filter', hold: false, down: false, on: false, x: 0.5, y: 0.5 };
const savePrefs = () => store.set('prefs', prefs);
let views = []; // per track: { pat (pattern shown), page, kbdLow, lastNote, … }
let sel = { t: 0, i: 0, open: false };
let clipboard = null;
// The armed track (or null): only it takes notes from the keyboard (steps when stopped, the note
// pool when latched). Not saved: every session starts unarmed, so playing never overwrites by accident.
let armed = null;
let jv = null; // the Jam view (jamview.js), made once the page is ready
const live = { pos: [], pattern: [], silent: [], poolNote: [], section: 0, bar: 0, bars: 0, barAt: 0 };
let midi = null;
let sysexOk = false; // SysEx is needed to send XL sounds

function syncViews() {
  while (views.length < song.tracks.length) {
    const ti = views.length;
    views.push({ pat: song.tracks[ti].pattern, page: 0, rollTop: null, rows: null, fitRows: null, span: null, rollLen: 2, rollSel: null, kbdLow: 36, lastNote: 48, ai: newAi(), ideas: newIdeas(), snd: newSnd(), feelOpen: false });
  }
  views.length = song.tracks.length;
  views.forEach((v, ti) => { v.page = Math.min(v.page, pages(ti) - 1); });
  if (sel.t >= song.tracks.length) sel = { t: 0, i: 0, open: sel.open };
}

// The pattern shown for a track (back to A if the one shown has gone, e.g. undone).
const viewPattern = ti => { const t = song.tracks[ti], v = views[ti]; if (!M.hasPattern(t, v.pat)) v.pat = 'A'; return t.patterns[v.pat]; };
// How many steps the grid shows at once: the track's zoom (`v.span`), else the whole pattern (the
// piano roll, up to MAX_STEPS) or up to 64 steps (drum lanes and the other grids, whose cells need
// room to click). Zoomed in, the rest is on pages.
const FIT_LANES = 64;
const fitSpan = ti => { const len = viewPattern(ti).length; return hasRoll(ti) ? len : len <= 16 ? 16 : Math.min(len, FIT_LANES); };
const pageSize = ti => { const v = views[ti], fit = fitSpan(ti); return v.span && v.span < fit ? v.span : fit; };
const pages = ti => Math.ceil(viewPattern(ti).length / pageSize(ti));
// Zoom steps across: halving or doubling what's shown, in whole bars where a bar is whole steps.
const SPANS = [4, 8, 16, 32, 64, 128, 256];
function zoomX(ti, d) {
  const v = views[ti], PS = pageSize(ti), fit = fitSpan(ti), first = v.page * PS;
  const next = d > 0 ? [...SPANS].reverse().find(s => s < PS) : SPANS.find(s => s > PS);
  if (!next && d > 0) return;
  v.span = !next || next >= fit ? null : next;
  v.page = Math.min(Math.floor(first / pageSize(ti)), pages(ti) - 1);
  refreshGrid(ti);
}
// Zoom pitches: fewer rows, each taller (in), or more rows (out), keeping the middle where it is.
function zoomY(ti, d) {
  const v = views[ti], rows = rollRows(ti), mid = rollTop(ti) - rows / 2;
  const n = Math.max(ROLL_MIN, Math.min(ROLL_MAX, d > 0 ? rows - Math.max(4, Math.round(rows / 4)) : rows + Math.max(6, Math.round(rows / 3))));
  if (n === rows) return;
  v.rows = n;
  v.rollTop = Math.max(n - 1, Math.min(127, Math.round(mid + n / 2)));
  refreshGrid(ti);
}
function zoomFit(ti) { const v = views[ti]; v.span = null; v.rows = null; v.fitRows = null; v.rollTop = null; v.page = 0; refreshGrid(ti); }
// Above every grid: its pages (when zoomed in or long) and the zoom keys.
function gridBarHTML(ti) {
  const v = views[ti], roll = hasRoll(ti), PS = pageSize(ti), spb = M.stepsPerBar(song.meter, M.RATES[song.tracks[ti].rate]);
  const shown = spb && PS % spb === 0 ? `${PS / spb} bar${PS / spb > 1 ? 's' : ''}` : `${PS} steps`;
  return `<div class="grid-bar">${pagerHTML(ti)}<span class="spacer"></span>
    <span class="zoom" title="Zoom: how much of the pattern you see at once (⌘-scroll over the roll zooms across, ⌥-scroll moves up and down)">
      <span class="dim">Showing ${shown}</span>
      <span class="seg-btn"><button data-act="zoom-x" data-d="-1" title="Zoom out: see more steps"${PS >= fitSpan(ti) ? ' disabled' : ''}>⟷ −</button><button data-act="zoom-x" data-d="1" title="Zoom in: fewer steps, wider"${PS <= SPANS[0] ? ' disabled' : ''}>+</button></span>
      ${roll ? `<span class="seg-btn"><button data-act="zoom-y" data-d="-1" title="Zoom out: more notes up and down"${rollRows(ti) >= ROLL_MAX ? ' disabled' : ''}>↕ −</button><button data-act="zoom-y" data-d="1" title="Zoom in: fewer notes, taller"${rollRows(ti) <= ROLL_MIN ? ' disabled' : ''}>+</button></span>` : ''}
      <button class="ghost small" data-act="zoom-fit" title="Show the whole pattern${roll ? ' and every note in it' : ''}"${!v.span && (!roll || v.rows === null) ? ' disabled' : ''}>Fit</button>
    </span></div>`;
}
// The page buttons above a long pattern's grid: labelled in bars when a page is whole bars (else
// steps), a dot on pages with notes, ◀ ▶ to step through them. The playhead turns pages itself
// while Follow is on.
function pagerHTML(ti) {
  const v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), n = pages(ti);
  if (n <= 1) return '';
  const spb = M.stepsPerBar(song.meter, M.RATES[song.tracks[ti].rate]);
  const byBar = spb && PS % spb === 0, used = new Set(pat.steps.filter(s => s.i < pat.length).map(s => Math.floor(s.i / PS)));
  const label = k => {
    const a = k * PS, b = Math.min(a + PS, pat.length);
    if (!byBar) return `${a + 1}–${b}`;
    const b0 = a / spb + 1, b1 = Math.ceil(b / spb);
    return b1 > b0 ? `${b0}–${b1}` : `${b0}`;
  };
  return `<div class="pages">${byBar ? 'Bars' : 'Steps'}
    <button class="ghost" data-act="page" data-pg="${Math.max(0, v.page - 1)}" ${v.page ? '' : 'disabled'} title="Previous page">◀</button>
    ${Array.from({ length: n }, (_, k) => `<button data-act="page" data-pg="${k}" class="${v.page === k ? 'on' : ''}${used.has(k) ? ' has-notes' : ''}"
      title="Steps ${k * PS + 1}–${Math.min(k * PS + PS, pat.length)}${used.has(k) ? '' : ' (empty)'}">${label(k)}</button>`).join('')}
    <button class="ghost" data-act="page" data-pg="${Math.min(n - 1, v.page + 1)}" ${v.page < n - 1 ? '' : 'disabled'} title="Next page">▶</button></div>`;
}

// ---- undo, autosave ----
const undoStack = [], redoStack = [];
let snapshot = null, lastPush = 0, saveTimer = null;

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
function changed({ coalesce = false } = {}) {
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
function restore(entry) {
  const json = typeof entry === 'string' ? entry : entry.doc;
  if (engine.playing && typeof entry !== 'string') stop();
  const shape = `${song.tracks.length}/${song.song.length}`;
  song = M.normalizeSong(JSON.parse(json));
  snapshot = json;
  if (typeof entry === 'string') {
    dirty = true;
    // Takes are kept by track and section number: if those moved, they no longer fit. Otherwise
    // they stay, but Original (what was there before a pick) belongs to before the undo: Undo
    // itself is now the way back.
    if (shape !== `${song.tracks.length}/${song.song.length}`) forgetTakes();
    else for (const e of takes.values()) { e.before = e.after = e.using = null; }
    if (armed !== null && armed >= song.tracks.length) armed = null;
    if (liveSound !== null && liveSound >= song.tracks.length) liveSound = null;
  }
  else { fileName = entry.meta.fileName; dirty = entry.meta.dirty; views = []; sel = { t: 0, i: 0, open: false }; liveSound = null; armed = null; }
  syncViews();
  syncBacking();
  saveWorking();
  renderAll();
}
const current = () => ({ doc: snapshot, meta: { fileName, dirty } });
function undo() { const e = step(undoStack, redoStack, current()); if (e) restore(e); }
function redo() { const e = step(redoStack, undoStack, current()); if (e) restore(e); }

// The song being edited is kept in this browser, so a reload never loses work.
function saveWorking() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set('working', { song, fileName, dirty }), 300);
}

// Opens a song in place of this one. With unsaved changes, this one stays one Undo away (and a
// toast says so); returns that.
function load(raw, file, isDirty = false) {
  if (engine.playing) stop();
  const was = song?.name, kept = snapshot !== null && pushSwitch(undoStack, redoStack, { ...current(), unsaved: dirty });
  song = M.normalizeSong(raw);
  jv?.tracksChanged();
  fileName = file;
  dirty = isDirty;
  views = [];
  sel = { t: 0, i: 0, open: false };
  // Another song starts from its top: no section looping (the Jam view sets its own when shown).
  songSel = 0;
  loopSec = prefs.view === 'jam' && (jv?.repeat() ?? true) ? 0 : null;
  engine.loopSection = loopSec;
  syncViews();
  snapshot = JSON.stringify(song);
  liveSound = null;
  armed = null;
  forgetTakes();
  saveWorking();
  renderAll();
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

const outputs = () => midi ? [...midi.outputs.values()].filter(p => p.state !== 'disconnected') : [];
const inputs = () => midi ? [...midi.inputs.values()].filter(p => p.state !== 'disconnected') : [];
const outPort = name => outputs().find(p => p.name === name) || null;
let clockTargets = [];
const updateClockTargets = () => { clockTargets = outputs().filter(p => clockOuts().includes(p.name)); };

function send(port, data, at) {
  try { port.send(data, at); } catch (e) { console.warn('MIDI send failed', port.name, e); }
}

const sounding = []; // MIDI notes the engine has started, so Stop can silence them
// Track volume → computer-sound gain: 0-100 fades in (100 = normal), 100-127 boosts up to 4×.
const gainOf = M.trackGain;
const sendVolume = (t, port = outPort(t.out)) => { if (port) send(port, [0xb0 | (t.ch - 1), 7, t.vol]); };
// A hardware track's pan, as CC 10 (64 = centre).
const sendPan = (t, port = outPort(t.out)) => { if (port) send(port, [0xb0 | (t.ch - 1), 10, Math.round(64 + (t.pan || 0) * 63)]); };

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
    if (skipRecorded(ti, note, at)) return;
    if (mixer && ducksAt(song.tracks[ti], note)) mixer.duckAt(audioTime(at));
    playNote(ti, note, vel, at, dur);
    logBacking('notes', { ti, tick: r1(engine.tickAt(at)), note, vel, len: r1(dur / engine.tickMs) });
  },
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
};
const r1 = v => Math.round(v * 10) / 10;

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
const backing = { notes: [], ccs: [], meters: [], meter: null, timer: null, tids: [], names: [], keys: [], nextTid: 1 };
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
function logBacking(kind, e) {
  if (!engine.playing || !run) return;
  e.tid = backing.tids[e.ti];
  delete e.ti;
  if (e.tid) backing[kind].push(e);
}
function startBacking() {
  backing.notes = []; backing.ccs = []; backing.meters = []; backing.meter = null;
  backing.tids = song.tracks.map(() => backing.nextTid++);
  backing.names = song.tracks.map(t => t.name);
  backing.keys = song.tracks.map((_, ti) => soundKey(ti));
  soundChannel?.postMessage({ type: 'run-start', run, song: backingSong(), tids: backing.tids });
  clearInterval(backing.timer);
  backing.timer = setInterval(flushBacking, 1000);
}
// After every change (and undo): new track ids if tracks came or went, and sound changes.
function syncBacking() {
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
function endBacking() { clearInterval(backing.timer); backing.timer = null; flushBacking(); }

const later = (at, fn) => setTimeout(() => { if (engine.playing) fn(); }, Math.max(0, at - performance.now()));

// ---- Lab instruments: Computer tracks can play an instrument built in the Lab ----
let instruments = []; // saved in data/instruments/: [{ file, name, patch }]
let racks = []; // the built-in effect racks and the Sound Lab's saved ones (instruments with kind 'rack'): [{ file, name, rack, factory? }]
const factoryRacks = FACTORY_RACKS.map(r => ({ file: `factory:${r.name}`, name: r.name, rack: r.rack, about: r.about, factory: true }));
const labSynths = new Map(); // track index -> { synth, json }

async function refreshInstruments() {
  let all = [];
  try { all = await storage.list('instruments'); } catch { /* none */ }
  instruments = all.filter(x => !x.patch?.kind); // not racks or collections
  racks = [...all.filter(x => x.patch?.kind === 'rack').map(x => ({ file: x.file, name: x.name, rack: rackOf(x.patch) })).filter(x => x.rack.modules.length), ...factoryRacks];
  renderTracks();
  renderMixer();
}

// ---- Effect racks from the Sound Lab: an insert on a Computer track, and the song's master ----
// Each holds a copy of the rack (picking it again takes the saved version). Nothing is added for you.
const trackFx = new Map(); // track index -> { chain, json }
// The mix (mixer.js): each computer track's effects feed its strip (pan, duck, sends, meter).
let mixer = null;
function mixerOf() {
  if (!mixer) { mixer = new Mixer(synth.wake(), synth.output()); mixer.setMix(song.mix, song.bpm); mixer.setBuses(song.buses, song.bpm); }
  return mixer;
}
// The engine's time (performance.now() ms) on the test synth's audio clock.
const audioTime = at => { const ac = synth.context(); return ac.currentTime + Math.max(0, at - performance.now()) / 1000; };
// A note from the side-chain source ducks the others: on a drum track only its kicks.
const ducksAt = (t, note) => t.sidechain && (!isDrums(t) || note === 35 || note === 36);
// Where a Computer track's sound goes: its effects (straight through when none), then the master.
function fxFor(ti) {
  let f = trackFx.get(ti);
  if (!f) { f = { chain: new FxChain(synth.wake()), json: null }; f.chain.tempo = song.bpm; f.chain.output.connect(mixerOf().strip(ti).input); mixer.setTrack(ti, song.tracks[ti]); trackFx.set(ti, f); }
  const fx = song.tracks[ti]?.fx || null, json = JSON.stringify(fx);
  if (json !== f.json) { f.chain.set(fx); f.json = json; }
  return f.chain.input;
}
// After edits, undo and loading: the effects that exist follow the song (new ones wait for a note).
function syncFx() {
  synth.setMasterFx(song.masterFx);
  for (const ti of trackFx.keys()) fxFor(ti);
  // Tempo-synced LFOs, delays and tremolos follow the song's tempo.
  synth.setTempo(song.bpm);
  for (const f of trackFx.values()) f.chain.setTempo(song.bpm);
  for (const l of labSynths.values()) l.synth.setTempo(song.bpm);
  if (mixer) { mixer.setMix(song.mix, song.bpm); mixer.setBuses(song.buses, song.bpm); song.tracks.forEach((t, ti) => { if (t.out === M.COMPUTER) mixer.setTrack(ti, t); else if (mixer.strips.has(ti)) mixer.setTrack(ti, { duck: 0 }); }); }
}
const rackFx = (r, was) => M.cleanFx({ name: r.name, rack: r.rack, mix: was?.mix ?? 1 });
const sameRack = (fx, r) => !!r && JSON.stringify(fx.rack.modules) === JSON.stringify(r.rack.modules);
// The FX menu's options: none, your racks, and this copy when it's no longer (or not quite) saved.
function fxOptions(fx) {
  const saved = fx && racks.find(r => r.name === fx.name);
  const opt = r => `<option value="${esc(r.file)}"${saved === r && sameRack(fx, r) ? ' selected' : ''} title="${esc(r.about || r.rack.modules.map(e => MODULES[e.type]?.label).join(' → '))}">${esc(r.name)}${saved === r && !sameRack(fx, r) ? ` (${r.factory ? 'built-in' : 'saved'} version)` : ''}</option>`;
  const mine = racks.filter(r => !r.factory);
  return `<option value="">none</option>${mine.length ? `<optgroup label="Your racks">${mine.map(opt).join('')}</optgroup>` : ''}<optgroup label="Built in">${factoryRacks.map(opt).join('')}</optgroup>${
    fx && !(saved && sameRack(fx, saved)) ? `<option value="__copy" selected>${esc(fx.name)} (${saved ? 'this song\'s copy' : 'kept in this song'})</option>` : ''}`;
}
// Menu, bypass and mix for one rack slot; `act` prefixes the data-act names.
function fxHTML(fx, act, what, label = 'FX') {
  return `<label class="field" title="An effect rack from the Sound Lab on ${what} (save one there with Save effects as rack…). The song keeps its own copy.">${label} <select data-act="${act}">${fxOptions(fx)}</select></label>${fx
    ? `<button class="small ${fx.off ? 'ghost fx-off' : 'on'}" data-act="${act}-off" title="${fx.off ? 'Bypassed: click to hear the effects again' : 'On: click to bypass the effects'}">${fx.off ? 'Bypassed' : 'On'}</button>
       <label class="field" title="How much of the sound goes through the effects (the rest stays dry)">Mix <input type="range" class="fx-mix" data-act="${act}-mix" min="0" max="100" value="${Math.round(fx.mix * 100)}"></label>` : ''}`;
}
// A change in an FX menu: the picked rack, or none. Returns the new value.
function pickFx(value, was) {
  if (value === '__copy') return was;
  const r = racks.find(x => x.file === value);
  return r ? rackFx(r, was) : null;
}

// The Lab synth for a track, kept in step with the track's patch and volume.
function labFor(ti) {
  const t = song.tracks[ti];
  if (!t?.inst) return null;
  let l = labSynths.get(ti);
  if (!l) { l = { synth: new LabSynth(synth.wake(), fxFor(ti)), json: '' }; l.synth.tempo = song.bpm; labSynths.set(ti, l); }
  fxFor(ti);
  const json = JSON.stringify(t.inst.patch);
  if (json !== l.json) { l.synth.setPatch(t.inst.patch); l.json = json; }
  l.synth.setGain(gainOf(t));
  return l.synth;
}

// Plays one note on a track's output at a time in ms (performance.now() clock).
function playNote(ti, note, vel, at, dur) {
  const t = song.tracks[ti];
  if (t.out === M.COMPUTER && t.inst) { const l = labFor(ti); l.play(note, vel, l.atTime(at), dur / 1000); return; }
  if (t.out === M.COMPUTER) { synth.play(t.voice, note, vel, at, dur, gainOf(t), fxFor(ti)); return; }
  const port = outPort(t.out);
  if (!port) return;
  const ch = t.ch - 1;
  send(port, [0x90 | ch, note, vel], at);
  send(port, [0x80 | ch, note, 0], at + dur);
  const now = performance.now();
  while (sounding.length && sounding[0].off < now) sounding.shift();
  sounding.push({ ti, port, ch, note, off: at + dur });
}

// Plays a key through the selected track's output; returns a function that stops it.
function noteNow(ti, note, vel) {
  const t = song.tracks[ti];
  if (t.out === M.COMPUTER && t.inst) { const l = labFor(ti); l.noteOn(note, vel); return () => l.noteOff(note); }
  if (t.out === M.COMPUTER) return synth.hold(t.voice, note, vel, gainOf(t), fxFor(ti));
  const port = outPort(t.out);
  if (!port) return () => {};
  const ch = t.ch - 1;
  send(port, [0x90 | ch, note, vel]);
  return () => send(port, [0x80 | ch, note, 0]);
}
function preview(ti, note) {
  const off = noteNow(ti, note, 100);
  setTimeout(off, 250);
}

// ---- Sounds: each XL track remembers its sound; other gear gets a Program Change ----

// The device (core/devices.js, e.g. the XL) a track's output plays, if it's one we know in depth:
// such tracks carry a whole sound, sent when playback starts. (Still called "XL tracks" here.)
const deviceOf = name => (name === M.COMPUTER ? null : deviceForOut(outPort(name), name));
const isXLOut = name => !!deviceOf(name);
// Sends a device sound ({ data }) to a track's output.
function sendDeviceSound(t, data) {
  const dev = deviceOf(t.out), port = outPort(t.out);
  if (dev && port && (!dev.needsSysex || sysexOk)) send(port, dev.soundMessage(t.ch - 1, data));
}

// The editor runs alongside (index.html) and tells us what sound it holds; we send it sounds to edit.
const soundChannel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
let editorSound = null; // { name, data } in the microKORG XL editor now
const reportSound = soundReporter(soundChannel, 'sequencer');

// A track's sound as the Recorder keeps it with takes (core/sounding.js).
function soundOfTrack(ti) {
  const t = song.tracks[ti];
  if (!t) return null;
  if (t.out === M.COMPUTER) return t.inst ? { kind: 'lab', name: t.inst.name, patch: t.inst.patch } : { kind: 'voice', name: `${t.voice} (test voice)`, voice: t.voice };
  if (isXLOut(t.out)) { const x = t.sound || editorSound; return x ? { kind: 'xl', name: x.name, data: x.data } : null; }
  const port = outPort(t.out);
  return { kind: 'midi', name: `${port ? portLabel(port) : t.out} ch ${t.ch}${t.program !== null ? ` program ${t.program + 1}` : ''}`, out: t.out, ch: t.ch, program: t.program };
}
let liveSound = null; // the track whose sound is on the XL now: edits in the editor are saved to it
const sameSound = (a, b) => !!a && !!b && a.data.length === b.data.length && a.data.every((x, i) => x === b.data[i]);

if (soundChannel) soundChannel.onmessage = e => {
  if (e.data?.type === 'qwerty') {
    if (e.data.from === 'recorder' && keysIn() === QWERTY && (onScreen() || view === 'capture')) {
      if (onScreen()) onQwerty(e.data.data, e.data.wall - performance.timeOrigin); else thruOnly(e.data.data, e.data.wall - performance.timeOrigin);
    }
    return;
  }
  if (onRecorderMessage(e.data || {})) return;
  if (e.data?.type === 'instruments-changed') { refreshInstruments(); return; }
  if (e.data?.type === 'edit-ended' && trackLink?.id === e.data.link) { trackLink = null; return; }
  if (e.data?.type === 'instrument') {
    // A take's sound being edited in the Sound Lab (linked from Capture): its loop follows along.
    if (e.data.link && audition?.link === e.data.link && auditionLab) auditionLab.setPatch(e.data.patch);
    // A track's sound being edited (✎ Edit): that track takes it, even if it's renamed there.
    if (e.data.link && trackLink?.id === e.data.link) {
      const t = song.tracks[trackLink.ti]?.name === trackLink.name ? song.tracks[trackLink.ti] : song.tracks.find(x => x.name === trackLink.name);
      const inst = M.cleanInst({ name: e.data.name, patch: e.data.patch });
      if (t && inst && JSON.stringify(t.inst) !== JSON.stringify(inst)) { t.inst = inst; changed({ coalesce: true }); renderTrack(song.tracks.indexOf(t)); }
      return;
    }
    // An instrument being edited in the Lab: tracks using it (by name) follow along.
    const inst = M.cleanInst({ name: e.data.name, patch: e.data.patch });
    if (!inst) return;
    let any = false;
    song.tracks.forEach(t => { if (t.inst?.name === inst?.name && JSON.stringify(t.inst.patch) !== JSON.stringify(inst.patch)) { t.inst = inst; any = true; } });
    if (any) changed({ coalesce: true });
    return;
  }
  if (e.data?.type !== 'program') return;
  const sound = M.cleanSound(e.data);
  if (!sound) return;
  const first = !editorSound;
  editorSound = sound;
  const t = song.tracks[liveSound];
  if (t && isXLOut(t.out)) {
    if (!sameSound(t.sound, sound)) { t.sound = sound; changed({ coalesce: true }); renderTrack(liveSound); }
  } else if (first || song.tracks.some(x => isXLOut(x.out) && !x.sound)) renderTracks(); // "Use editor sound (NAME)"
};

// ✎ Edit on a Computer track: its sound opens in the Sound Lab linked to this track (core/editsound.js).
let trackLink = null, linkCount = 0; // { id, ti, name }
function editTrackSound(ti) {
  const t = song.tracks[ti];
  if (!t?.inst) return;
  trackLink = { id: `seq:${++linkCount}`, ti, name: t.name };
  editSound(soundChannel, { link: trackLink.id, from: 'sequencer', title: t.name, sound: { kind: 'lab', name: t.inst.name, patch: t.inst.patch } });
}

// Sends a track's sound to the XL and shows it in the editor; it becomes the live sound.
function sendSound(ti, { show = true } = {}) {
  const t = song.tracks[ti], port = outPort(t.out);
  if (!t.sound) return;
  sendDeviceSound(t, t.sound.data);
  if (show) soundChannel?.postMessage({ type: 'show-program', name: t.sound.name, data: t.sound.data });
  editorSound = t.sound;
  const prev = liveSound;
  liveSound = ti;
  if (prev !== null && prev !== ti && song.tracks[prev]) renderTrack(prev);
  renderTrack(ti);
}

// At play: each XL gets one track's sound (it plays one at a time: the live track's, else the
// first audible XL track's). A track with no sound yet remembers the one the editor has.
// Other gear gets each track's Program Change.
function prepareSounds() {
  const done = new Set();
  const order = [liveSound, ...song.tracks.keys()].filter(i => i !== null && song.tracks[i]);
  for (const ti of order) {
    const t = song.tracks[ti];
    if (!isXLOut(t.out) || done.has(t.out) || !M.audible(song, ti)) continue;
    if (!t.sound && editorSound) { t.sound = { ...editorSound }; changed(); }
    if (!t.sound) continue;
    done.add(t.out);
    sendSound(ti);
  }
  for (const t of song.tracks) {
    if (t.out === M.COMPUTER) continue;
    if (t.vol !== 100) sendVolume(t); // left at 100, the instrument's own level is kept
    if (t.pan) sendPan(t);
    const port = outPort(t.out);
    if (port && t.program !== null && !isXLOut(t.out)) send(port, [0xc0 | (t.ch - 1), t.program]);
  }
}

const engine = new Engine({ song: () => song, now: () => performance.now(), pool: ti => poolNotes(ti), sink });

// A worker keeps time even when the tab is in the background (page timers get slowed there).
const ticker = new Worker(URL.createObjectURL(new Blob(
  ['let id; onmessage = e => { clearInterval(id); if (e.data) id = setInterval(() => postMessage(0), e.data); };'],
  { type: 'text/javascript' })));
ticker.onmessage = () => { engine.pump(); if (engine.anchor !== sentAnchor) postTransport(); };

// `countIn` (true/false) overrides the Rec count-in setting (the Recorder's performances).
function play({ countIn: force, delay = 0, from, at = null } = {}) {
  if (engine.playing) return null;
  engine.from = from ?? loopSec ?? 0;
  engine.loopSection = loopSec;
  engine.jumpTo = null;
  synth.wake();
  synth.resetLoudness(); // the Output strip's "song so far" starts again
  updateClockTargets();
  engine.mode = prefs.mode;
  prepareSounds();
  run = Date.now();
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
function resetAuto() {
  mixer?.reset();
  for (const l of song.auto || []) { const t = song.tracks[l.ti]; if (l.target === 'level' && t && t.out !== M.COMPUTER) sendVolume(t); }
}
function stop() {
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
    perf = null;
  }
  if (stem) { clearTimeout(stem.timer); stem.restore(); soundChannel?.postMessage({ type: 'stem', state: 'end' }); stem = null; }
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

// ---- keys in: fill steps, set the note pool, play through ----
const held = []; // notes held on the keyboard (snapped to the scale), in the order pressed
const thru = new Map(); // key -> function that stops it
let entered = false; // notes were entered into a step since all keys were last released

// The sustain pedal (CC 64, or Caps Lock on the computer keyboard): released keys keep sounding
// (and recording) until it comes up.
let sustain = false;
const sustained = new Set();
function setSustain(on, at) {
  sustain = on;
  jv?.setSustain(on, at);
  for (const l of labSynths.values()) l.synth.setPedal('sustain', on); // Pedal resonance hears it
  if (!on) { for (const key of sustained) releaseKey(key, at); sustained.clear(); }
}
function releaseKey(key, at) {
  thru.get(key)?.();
  thru.delete(key);
  if (rec.down.has(key)) recordUp(key, at);
}

function onKeys(data, at = performance.now()) {
  const type = data[0] & 0xf0;
  if (type === 0xb0 && data[1] === 64) { setSustain(data[2] >= 64, at); return; }
  if (type === 0xb0 && data[1] === 67) { for (const l of labSynths.values()) l.synth.setPedal('soft', data[2] >= 64); return; } // una corda
  if (type === 0xb0) { onCC(data[1], data[2], at); return; }
  if (type === 0x90 && data[2] > 0) keyDown(data[1], data[2], at);
  else if (type === 0x80 || type === 0x90) keyUp(data[1], at);
}

let poolHinted = false; // told once per session that the pool needs the track armed
function keyDown(key, vel, at) {
  if (sustained.delete(key)) releaseKey(key, at); // the same key again while sustained
  const n = M.snapToScale(key, song.scale);
  const fresh = held.length === 0;
  if (!held.includes(n)) held.push(n);
  const ti = sel.t, t = song.tracks[ti], v = views[ti];
  if (thruOn() && !(t.mode === 'pool' && engine.playing)) { thru.get(key)?.(); thru.set(key, noteNow(ti, n, vel)); reportSound(soundOfTrack(ti)); }
  if (jv?.on) { jv.noteOn(n, vel, at); return; } // the Jam view keeps it for Loop
  if (takeDown(n, vel, at)) return; // a take of the section repeating
  if (t.mode === 'pool') {
    if (t.pool.latch && armed === ti) {
      t.pool.notes = fresh ? [n] : [...t.pool.notes.filter(x => x !== n), n];
      changed({ coalesce: !fresh });
    } else if (t.pool.latch && !poolHinted) {
      poolHinted = true;
      toast(`To set ${t.name}'s note pool from your keyboard, arm the track first (the Arm button on its row in the timeline, or Arm in the pool panel).`);
    }
    renderTrack(ti);
  } else if (rec.on && engine.playing) {
    recordDown(key, n, vel, at);
  } else if (!engine.playing && sel.open && armed === ti) {
    const pat = viewPattern(ti), s = M.stepAt(pat, sel.i);
    const notes = fresh || !s ? [n] : [...new Set([...s.notes, n])].sort((a, b) => a - b);
    M.putStep(pat, sel.i, { notes, vel });
    v.lastNote = n;
    entered = true;
    changed({ coalesce: !fresh });
    renderTrack(ti);
  }
}

function keyUp(key, at) {
  const n = M.snapToScale(key, song.scale);
  const k = held.indexOf(n);
  if (k >= 0) held.splice(k, 1);
  if (sustain) sustained.add(key); else releaseKey(key, at);
  if (jv?.on) { jv.noteOff(n, at); return; }
  takeUp(n, at);
  if (held.length) return;
  const t = song.tracks[sel.t];
  if (entered) {
    // Step entry: once all keys are up, move on to the step after this note.
    entered = false;
    const pat = viewPattern(sel.t), s = M.stepAt(pat, sel.i);
    sel.i = (sel.i + (s ? s.len : 1)) % pat.length;
    const v = views[sel.t];
    v.page = Math.floor(sel.i / pageSize(sel.t));
    renderTrack(sel.t);
  } else if (t.mode === 'pool' && !t.pool.latch) renderTrack(sel.t);
}


// ---- takes: while Arrange plays and a track is armed, each pass of a section you play over is kept
// as a take of that section (js/seq/takes.js): looping one section gives a take per time round,
// playing the song through a take per section. They show as lanes under the track on the timeline;
// clicking one puts it in that section (Original puts back what was there). Kept for this session.
const takes = new Map(); // `${si}:${ti}` -> { list: [{ n, notes, length }], count, before, after, using }
let taking = null; // the pass being played: { si, ti, start, length, played: [{ t, off, note, vel }], open: Map }
const takeKey = (si, ti) => `${si}:${ti}`;
const takeOn = () => engine.playing && engine.mode === 'song' && !jv?.on
  && armed !== null && armed === sel.t && !rec.on && !perf && !stem && song.tracks[armed]?.mode === 'steps';
const heardTick = (ms = performance.now()) => engine.tickAt(ms - latencyMs());
const secTicks = si => song.song[si].bars * M.barTicks(M.meterAt(song, si)); // in the section's own meter
function takeDown(n, vel, at) {
  if (!takeOn()) return false;
  if (!taking) takeTick();
  if (!taking) return false;
  const p = { t: heardTick(at), off: null, note: n, vel };
  taking.played.push(p);
  taking.open.set(n, p);
  renderSong(); // the live lane
  return true;
}
function takeUp(n, at) {
  const p = taking?.open.get(n);
  if (p) { p.off = heardTick(at); taking.open.delete(n); renderSong(); }
}
function closePass(start, length, partial = false) {
  const tk = taking, notes = TK.passNotes(tk.played, start, length);
  tk.played = tk.played.filter(p => p.t >= start + length - TK.EARLY);
  if (!notes.length) return;
  const key = takeKey(tk.si, tk.ti), e = takes.get(key) || { list: [], count: 0, before: null, using: null };
  takes.set(key, e);
  e.count++;
  TK.keepTake(e.list, { n: e.count, notes, length, partial }, e.using);
  if (!takeHinted) { takeHinted = true; toast(`Take ${e.count} of ${secName(tk.si)} kept, in the lanes under ${song.tracks[tk.ti].name} on the timeline. Click a take to put it in the song; Original puts back what was there.`); }
  renderSong();
}
let takeHinted = false;
function endTaking() {
  const tk = taking;
  if (tk && tk.played.some(p => p.t >= tk.start - TK.EARLY)) closePass(tk.start, tk.length, true);
  taking = null;
  renderSong();
}
// A pass ends once the next section (or the same one again) has been heard for EARLY ticks: the
// engine enters it up to 120 ms ahead of what you hear.
function takeTick() {
  if (!takeOn()) { if (taking) endTaking(); return; }
  const h = heardTick(), si = engine.section, start = engine.secStart;
  if (start === undefined || !song.song[si]) return;
  if (taking && taking.ti !== armed) endTaking();
  if (!taking) {
    if (h < start) return; // the section before is still being heard
    taking = { si, ti: armed, start, length: secTicks(si), played: [], open: new Map() };
    renderSong();
    return;
  }
  if (start > taking.start && h >= start + TK.EARLY) {
    const got = start - taking.start; // shorter when a jump left the section early
    closePass(taking.start, Math.min(taking.length, got), got < taking.length);
    Object.assign(taking, { si, start, length: secTicks(si) });
    renderSong();
  }
}
setInterval(takeTick, 50);
const secName = si => song.song[si]?.name || `Section ${si + 1}`;
// Picking a take: it becomes what the track plays in the section (one undo step). The first pick
// keeps what was there (`before`), and each pick what it left (`after`), so Original puts back only
// what picking changed and you haven't changed since. Keep forgets `before`.
const takeSnap = (si, ti) => JSON.parse(JSON.stringify({ play: song.song[si].play[ti] ?? null, patterns: song.tracks[ti].patterns,
  rate: song.tracks[ti].rate, pattern: song.tracks[ti].pattern, bars: song.song.map(x => x.bars),
  plays: song.song.map(x => [x.play[ti] ?? null, x.fill?.[ti] ?? null]) }));
const sameJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function useTake(si, ti, n) {
  const e = takes.get(takeKey(si, ti)), take = e?.list.find(x => x.n === n), t = song.tracks[ti];
  if (!take || !t || !song.song[si]) return;
  const was = takeSnap(si, ti);
  if (!LP.setLoops(song, si, ti, [TK.takeLoop(take)])) { toast(`${t.name} has ${M.MAX_PATTERNS} patterns already.`, 'err'); return; }
  if (!e.before) e.before = was;
  e.after = takeSnap(si, ti);
  e.using = n;
  takeChanged(si, ti);
}
function originalTake(si, ti) {
  const e = takes.get(takeKey(si, ti)), t = song.tracks[ti];
  if (!e?.before || !e.after || !t || !song.song[si]) return;
  const b = e.before, a = e.after, now = takeSnap(si, ti);
  let kept = 0;
  const back = (key, set) => { if (sameJSON(now[key], a[key])) set(b[key]); else if (!sameJSON(a[key], b[key])) kept++; };
  back('play', v => { song.song[si].play[ti] = v; });
  back('rate', v => { t.rate = v; });
  back('pattern', v => { t.pattern = v; });
  if (b.bars.length === song.song.length) b.bars.forEach((v, i) => {
    if (now.bars[i] === a.bars[i]) song.song[i].bars = v; else if (a.bars[i] !== v) kept++;
  });
  for (const name of new Set([...Object.keys(a.patterns), ...Object.keys(b.patterns)])) {
    // A pattern changed since, or now played somewhere else too, is left as it is.
    const elsewhere = sn => sn.plays.filter((pf, i) => i !== si && pf.includes(name)).length;
    if (!sameJSON(now.patterns[name], a.patterns[name]) || elsewhere(now) !== elsewhere(a)) { if (!sameJSON(a.patterns[name], b.patterns[name])) kept++; continue; }
    if (b.patterns[name]) t.patterns[name] = b.patterns[name];
    else { const u = M.patternUses(song, ti, name); if (!u.sections.length && !u.fills.length) M.removePattern(song, ti, name); }
  }
  e.before = e.after = e.using = null;
  takeChanged(si, ti);
  if (kept) toast('Original put back what the take replaced; changes you made since were kept.');
}
function takeChanged(si, ti) {
  changed();
  if (engine.playing && engine.section === si) engine.follow(ti, song.song[si].play[ti], engine.secStart);
  views[ti] && (views[ti].pat = song.song[si].play[ti] || views[ti].pat);
  renderTracks();
  renderSong();
}
function forgetTakes() { takes.clear(); taking = null; }
// The take lanes under a track on the timeline: one row per track that has takes or is armed, a cell
// per section holding a lane per take (its notes drawn small; the one in use lit), the pass being
// played as a red lane, and Original once a take is in.
function takesRowHTML(ti, col, starts) {
  const t = song.tracks[ti];
  if (!t || t.mode !== 'steps') return '';
  const any = taking?.ti === ti || song.song.some((x, si) => takes.get(takeKey(si, ti))?.list.length);
  if (!any && armed !== ti) return '';
  const label = `<div class="tl-label tl-takes-label" title="Takes: what you played over each section while ${esc(t.name)} was armed"><span class="dot" style="background:${COLORS[ti]}"></span>Takes</div>`;
  if (!any) return `${label}<div class="tl-takes-hint hint" style="grid-column:2 / -1">Press Play and play along: each section you play over becomes a take here (loop a section to play it several times).</div>`;
  return label + song.song.map((x, si) => takesCellHTML(ti, si, col(starts[si]))).join('');
}
function takesCellHTML(ti, si, column) {
  const e = takes.get(takeKey(si, ti)), len = secTicks(si), t = song.tracks[ti];
  const lanes = (e?.list || []).map(x => `<button class="tl-take${e.using === x.n ? ' on' : ''}" data-take="use" data-si="${si}" data-ti="${ti}" data-n="${x.n}"
    title="Take ${x.n}${x.partial ? ' (stopped part-way)' : ''}: ${x.notes.length} note${x.notes.length === 1 ? '' : 's'}. Click to play it in ${esc(secName(si))}; right-click for more"><b>${x.n}${x.partial ? '…' : ''}</b>${takeNotesSVG(x.notes, len)}</button>`);
  if (taking && taking.ti === ti && taking.si === si) {
    const h = heardTick(), notes = taking.played.filter(p => p.t >= taking.start - TK.EARLY)
      .map(p => ({ raw: p.t - taking.start, len: Math.max(6, (p.off ?? h) - p.t), note: p.note }));
    lanes.push(`<div class="tl-take live" title="Being played: kept as take ${(e?.count || 0) + 1} when ${esc(secName(si))} ends"><b>●</b>${takeNotesSVG(notes, len)}</div>`);
  }
  const orig = e?.before ? `<button class="tl-take-orig" data-take="original" data-si="${si}" data-ti="${ti}" title="Put back what ${esc(t.name)} played here before you picked a take">↺ Original</button>` : '';
  return `<div class="tl-takes" style="grid-column:${column} / span ${song.song[si].bars};--c:${COLORS[ti]}">${lanes.join('')}${orig}</div>`;
}
function takeNotesSVG(notes, len) {
  if (!notes.length) return '';
  const ps = notes.map(n => n.note);
  let lo = Math.min(...ps), hi = Math.max(...ps);
  if (hi - lo < 12) { const m = (lo + hi) / 2; lo = m - 6; hi = m + 6; }
  const r = v => Math.round(v * 10) / 10;
  return `<svg viewBox="0 0 ${len} 100" preserveAspectRatio="none" aria-hidden="true">${notes.map(n => `<rect x="${r(Math.max(0, n.raw))}" y="${r(6 + (hi - n.note) / (hi - lo) * 70)}" width="${r(Math.max(len / 200, Math.min(n.len, len - n.raw)))}" height="18"/>`).join('')}</svg>`;
}
document.addEventListener('contextmenu', e => {
  const b = e.target.closest('.tl-take[data-n]');
  if (!b) return;
  const si = +b.dataset.si, ti = +b.dataset.ti, n = +b.dataset.n, x = takes.get(takeKey(si, ti));
  ctxMenu(e, `Take ${n} · ${secName(si)}`, [
    { label: `Play take ${n} here`, run: () => useTake(si, ti, n) },
    ...(x?.before ? [{ label: 'Original (what was here before)', run: () => originalTake(si, ti) },
      { label: 'Keep this (forget what was here)', run: () => { x.before = x.after = null; renderSong(); } }] : []),
    { label: `Forget these takes`, run: () => { takes.delete(takeKey(si, ti)); renderSong(); } },
  ]);
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-take]');
  if (!b) return;
  const si = +b.dataset.si, ti = +b.dataset.ti;
  if (b.dataset.take === 'use') useTake(si, ti, +b.dataset.n);
  else if (b.dataset.take === 'original') originalTake(si, ti);
});

// ---- recording: while playing with Rec on, keys played go into the selected track ----
// Notes are added to what's there (overdub), at the nearest step, held for as long as the key was.
const rec = { on: false, pushed: false, down: new Map(), longest: new Map(), skip: [] };

function setRec(on) {
  rec.on = on;
  rec.pushed = false;
  rec.down.clear();
  rec.longest.clear();
  $('#rec').classList.toggle('rec-on', on);
  postTransport();
  const t = song.tracks[sel.t];
  if (on && t.mode === 'pool') toast('Recording fills in Steps tracks. On a note-pool track, the keys you hold set the pool.');
  else if (on && !keysIn()) toast('Choose your keyboard under Setup (top bar) to record.');
  else if (on && !engine.playing) toast(`Rec is on: press Play and play your keyboard to record into ${t.name}.`);
}

function recordDown(key, n, vel, at) {
  const ti = sel.t, t = song.tracks[ti];
  if (t.mode !== 'steps') return;
  const p = engine.positionAt(ti, at);
  if (!p || engine.tickAt(at) < -M.RATES[t.rate] / 2) return; // during the count-in
  const pat = t.patterns[p.pattern], near = Math.round(p.step);
  const i = near % pat.length, s = M.stepAt(pat, i);
  M.putStep(pat, i, { notes: s ? [...new Set([...s.notes, n])].sort((a, b) => a - b) : [n],
    vel: s ? Math.max(s.vel, vel) : vel, gate: s ? s.gate : 90 });
  // Played just ahead of its step: if the engine hasn't scheduled that step yet it would play the
  // note again right after you did, so skip it this once.
  if (near > p.step) rec.skip.push({ ti, note: n, at: at + (near - p.step) * p.stepMs, within: p.stepMs * 0.6 });
  rec.down.set(key, { ti, pattern: p.pattern, i, n, at, stepMs: p.stepMs });
  views[ti].lastNote = n;
  changed({ coalesce: 'rec' });
  renderTrack(ti);
}

function recordUp(key, at) {
  const r = rec.down.get(key);
  rec.down.delete(key);
  const t = song.tracks[r.ti], pat = t?.patterns[r.pattern], s = pat && M.stepAt(pat, r.i);
  if (!s || !s.notes.includes(r.n)) return;
  // A chord's step is held as long as its longest key.
  const id = `${r.ti}:${r.pattern}:${r.i}:${s.notes.join()}`;
  const d = Math.max((at - r.at) / r.stepMs, rec.longest.get(id) || 0);
  rec.longest.set(id, d);
  const len = Math.max(1, Math.round(d));
  M.putStep(pat, r.i, { len, gate: Math.round(Math.min(1, Math.max(0.1, d - (len - 1))) * 100) });
  changed({ coalesce: 'rec' });
  renderTrack(r.ti);
}

function skipRecorded(ti, note, at) {
  const now = performance.now();
  rec.skip = rec.skip.filter(x => x.at > now - 1000);
  const k = rec.skip.findIndex(x => x.ti === ti && x.note === note && Math.abs(x.at - at) < x.within);
  if (k < 0) return false;
  rec.skip.splice(k, 1);
  return true;
}

// Without latch, the selected pool track plays only the keys being held.
function poolNotes(ti) {
  const t = song.tracks[ti];
  return !t.pool.latch && ti === sel.t ? held : t.pool.notes;
}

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
      // shouldn't fill in steps behind your back. On Capture they only sound.
      if (onScreen()) { if (!jv?.padMessage(d, e.timeStamp)) onKeys(d, e.timeStamp); }
      else if (view === 'capture') thruOnly(d, e.timeStamp);
    });
    input.open?.().catch(() => {});
  }
}

const onScreen = () => !window.frameElement || !window.frameElement.hidden;
// Which view index.html shows. While it's Capture, keys play through the selected track (so what
// you play is heard, and captured with its sound) but don't change any pattern.
let view = 'sequencer';
addEventListener('message', e => {
  if (e.origin !== location.origin) return;
  if (e.data?.type === 'view') view = e.data.view;
  if (e.data?.type === 'song-view') showView(e.data.view); // the host was asked for the Jam (an old link)
});
parent.postMessage({ type: 'view-hello' }, location.origin);
function thruOnly(data, at) {
  const type = data[0] & 0xf0, key = data[1];
  if (type === 0xb0 && key === 64) setSustain(data[2] >= 64, at);
  else if (type === 0xb0 && key === 67) for (const l of labSynths.values()) l.synth.setPedal('soft', data[2] >= 64);
  else if (type === 0x90 && data[2] > 0) {
    if (sustained.delete(key)) releaseKey(key, at);
    if (!thruOn()) return;
    thru.get(key)?.();
    thru.set(key, noteNow(sel.t, M.snapToScale(key, song.scale), data[2]));
    reportSound(soundOfTrack(sel.t));
  } else if (type === 0x80 || type === 0x90) { if (sustain) sustained.add(key); else releaseKey(key, at); }
}

// The computer keyboard as MIDI in (core/qwerty.js): typed here, or on the Capture tab.
const onQwerty = (d, ts) => onKeys(d, ts);
attachQwerty({ active: () => (keysIn() === QWERTY || !!jv?.on) && onScreen(), onMessage: onQwerty, channel: soundChannel, from: 'sequencer', drums: () => !!song.tracks[sel.t] && isDrums(song.tracks[sel.t]),
  onOctave: () => { renderPorts(); toast(`Computer keyboard: ${qwertyRange()}`); }, onMode: text => toast(text) });

function status(text, kind = '') {
  const el = $('#midi-status');
  el.textContent = text;
  el.className = `status-pill ${kind}`;
}

function renderPorts() {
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

// ---- the chord track (chords.js does the music) ----
// The song's progression, typed or picked from common ones in the song's key, shown bar by bar
// (the chord playing now lit), and how each track follows it. Nothing follows until you say so.
const FOLLOW_OPTS = [['', 'Plays as written'], ['move', 'Moves with the chords'], ['fit', 'Fits to the chords'], ['keep', 'Keeps its line']];
const POOL_FOLLOW = [['', 'Plays its pool'], ['move', 'Plays the chords']];
const followText = t => (t.mode === 'pool' ? 'plays the chords' : t.follow === 'fit' ? 'fits to the chords' : 'moves with the chords');
function chordBarsHTML(text = song.chords) {
  const { bars, errors } = CH.parseProgression(text);
  // Every bar is the same width and its chords share it, so a bar with two chords looks split.
  const beats = M.meterParts(song.meter).n, len = n => { const b = beats / n; return Number.isInteger(b) ? `${b} beat${b === 1 ? '' : 's'}` : `1/${n} bar`; };
  return (bars.length ? `<div class="chord-bars">${bars.map((b, bi) => `<div class="cbar${b.length > 1 ? ' split' : ''}"><span class="cbar-n">${bi + 1}</span>${b.map((c, si) =>
    `<button class="chord${c ? '' : ' nc'}" data-bar="${bi}" data-slot="${si}" title="${c ? `${esc(c.name)}: ${c.pcs.map(p => M.NOTE_NAMES[p]).join(' ')}` : 'No chord: following tracks play as written'}, ${len(b.length)}${c ? '. Click to hear it' : ''}">${c ? esc(c.name) : 'N.C.'}${b.length > 1 ? `<small>${len(b.length)}</small>` : ''}</button>`).join('')}</div>`).join('')}</div>
    <p class="hint">${bars.length} bar${bars.length === 1 ? '' : 's'} from bar 1, then round again (the same in Loop and Song mode).${bars.some(b => b.length > 1) ? ' Chords in one bar share it; put | before a chord to give it a bar of its own.' : ''}</p>`
    : '<p class="hint">No chords yet. Type a progression, or pick a common one.</p>')
    + (errors.length ? `<p class="hint warn">Not chords: ${errors.map(esc).join(', ')} (skipped). Try names like Am, F#m7, Bbmaj7, Csus4, D/F#.</p>` : '');
}
// The Chords panel: the progression (typed, or picked from ideas), finding the chords the song's
// notes outline, and how each track follows. `chordUI` holds what's open in it (not saved).
const chordUI = { ideas: null, seed: 1, found: null, hear: [] };
function renderChords() {
  const el = $('#chords'), following = song.tracks.filter(t => t.follow && !isDrums(t));
  el.hidden = !prefs.chordsOpen;
  $('#chords-col').textContent = prefs.chordsOpen ? '▾' : '▸';
  $('#chords-sum').textContent = prefs.chordsOpen ? '' : song.chords ? `${song.chords} · ${following.length ? following.map(t => t.name).join(', ') : 'no track'} follow${following.length === 1 ? 's' : ''}` : 'none';
  if (!prefs.chordsOpen) return;
  if (document.activeElement?.id === 'chord-text') return; // don't replace the box being typed in
  const key = song.scale ? M.scaleLabel(song.scale) : 'C major', ref = M.NOTE_NAMES[CH.referenceRoot(song, song.chords)];
  const opts = t => (t.mode === 'pool' ? POOL_FOLLOW : FOLLOW_OPTS.filter(([v]) => v !== 'keep' || song.written || t.follow === 'keep'));
  const tracks = song.tracks.map((t, ti) => isDrums(t) ? '' : `<label class="cfollow"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}
    <select data-act="follow" data-t="${ti}">${opts(t).map(([v, l]) => `<option value="${v}" ${(t.mode === 'pool' ? (t.follow ? 'move' : '') : t.follow || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`).join('');
  const hearBtn = (text, label = '▶') => `<button class="ghost small" data-act="ch-hear" data-text="${esc(text)}" title="Hear it, a chord a bar at the song's tempo">${label}</button>`;
  // Ideas: the common progressions in the key and some made up, best fit to what's written first.
  const ideas = chordUI.ideas ? `<div class="chord-ideas"><div class="ch-head"><b>Ideas in ${esc(key)}</b>${chordUI.ideas.some(p => p.fit !== null) ? `<span class="hint">those that fit ${esc(song.tracks.filter(t => !isDrums(t) && (!t.follow || t.follow === 'keep')).map(t => t.name).join(', '))} best first (tracks that follow fit any)</span>` : ''}
      <span class="spacer"></span><button class="ghost small" data-act="ch-more">More ideas</button><button class="ghost small" data-act="ch-close" title="Close the ideas">✕</button></div>
      ${chordUI.ideas.map(p => `<div class="csug">${hearBtn(p.text)}<span class="ctext">${esc(p.text)}</span>
        <span class="dim">${esc(p.numerals)}${p.name ? ` · ${esc(p.name)}` : ''}${p.feel ? ` · ${esc(p.feel)}` : ''}</span>
        ${p.fit !== null ? `<span class="cfit" title="How well it fits the notes already in the song">${fitWords(p.fit)}</span>` : ''}
        <button class="small" data-act="ch-use" data-text="${esc(p.text)}">Use</button></div>`).join('')}</div>` : '';
  const f = chordUI.found;
  const found = !f ? '' : !f.text ? `<div class="chord-found"><p class="hint">No notes to find chords in: only drum tracks have notes. <button class="ghost small" data-act="ch-found-close">OK</button></p></div>`
    : `<div class="chord-found"><div class="ch-head"><b>Found in ${esc(f.used.map(ti => song.tracks[ti]?.name).filter(Boolean).join(', '))}</b>
        <span class="hint">${f.period < f.bars.length ? `repeats every ${f.period} bar${f.period > 1 ? 's' : ''}` : `${f.bars.length} bars`} · ${fitWords(f.sure)} fit</span>
        <span class="spacer"></span><button class="ghost small" data-act="ch-found-close" title="Close">✕</button></div>
      <div class="csug">${hearBtn(f.text)}<span class="ctext">${esc(f.text)}</span></div>
      <div class="insp-row"><button class="small" data-act="ch-found-use" title="Set these as the song's chords and let ${esc(f.used.filter(ti => !song.tracks[ti]?.follow).map(ti => song.tracks[ti]?.name).join(', ') || 'the tracks')} keep their lines when you change them">Use these, and let the parts follow</button>
        <button class="ghost small" data-act="ch-found-show" title="Set these as the song's chords; no track changes how it plays">Just show them</button></div></div>`;
  const written = song.written ? `<div class="chord-written"><span>Your parts are written over <b>${esc(song.written)}</b>.${song.written === song.chords ? ' Change the chords above, and tracks that keep their lines move with them.' : ' Tracks that keep their lines move from these to the chords above.'}</span>
      ${song.written !== song.chords ? `<button class="ghost small" data-act="ch-back" title="Make the song's chords these again">Back to these</button>` : ''}
      <button class="ghost small" data-act="ch-forget" title="Forget which chords the parts were written over (tracks that kept their lines play as written)">Forget</button></div>` : '';
  el.innerHTML = `<p class="hint tip">The chords under the song, a bar each, round and round. Tracks set to follow change with them, so you can try another progression without rewriting your parts.</p>
    <div class="chord-edit">
      <input id="chord-text" data-act="chords" spellcheck="false" autocomplete="off" placeholder="e.g. Am | F | C | G  (| between bars)" value="${esc(song.chords)}"
        title="Bars separated by | ; chords in a bar share it (Am F = half a bar each); - holds the chord before; % repeats the bar before; N.C. = no chord">
      <button class="small" data-act="ch-ideas" title="Progressions in ${esc(key)} to hear and pick from">Ideas…</button>
      <button class="small" data-act="ch-find" title="Work out the chords the notes in the song outline">Find in the song</button>
      ${song.chords ? `${hearBtn(song.chords, '▶ Hear')}<button class="ghost small" data-act="chords-clear">Clear</button>` : ''}
    </div>
    <div class="chord-show">${chordBarsHTML()}</div>
    ${found}${ideas}${written}
    <div class="chord-follow"><b>Tracks</b>${tracks || '<span class="hint">Only drum tracks: they never follow chords.</span>'}</div>
    <p class="hint"><b>Moves</b>: written in ${esc(ref)}, it follows each chord's root (basslines, riffs). <b>Fits</b>: its notes go to the nearest chord note (chords, pads).${song.written ? ' <b>Keeps its line</b>: written over your own chords; chord notes go to the same notes of the new chord and the rest move with it (melodies, parts already written).' : ''}${
      song.chords && !following.length ? ' <b>No track follows yet.</b>' : ''}</p>`;
  paintChords();
}
const fitWords = v => (v >= 0.75 ? 'close' : v >= 0.5 ? 'good' : v >= 0.25 ? 'loose' : 'poor');
// The ideas list: common progressions in the key, then made-up ones, ranked by fit when anything's written.
function chordIdeas() {
  const common = CH.commonProgressions(song.scale);
  const made = CH.suggestProgressions(song.scale, { count: 8, seed: chordUI.seed, avoid: common.map(p => p.text) });
  const list = chordUI.seed === 1 ? [...common, ...made] : made;
  chordUI.ideas = CT.rankByFit(song, list).slice(0, 10);
}
// Plays a progression once, a chord a bar, on the selected track (or the first that isn't drums).
function hearProgression(text) {
  const playing = chordUI.hear.length;
  stopHearing();
  if (playing) return; // the same button again stops it
  const ti = !isDrums(song.tracks[sel.t]) ? sel.t : song.tracks.findIndex(t => !isDrums(t));
  if (ti < 0) { toast('Chords need a track that isn\'t drums to play them on.'); return; }
  const slots = CH.parseProgression(text).bars.flatMap(b => b.map(c => ({ c, len: 1 / b.length })));
  const barMs = 60000 / song.bpm * M.meterParts(song.meter).n * (4 / M.meterParts(song.meter).d);
  let at = 0;
  for (const { c, len } of slots) {
    const ms = len * barMs;
    if (c) chordUI.hear.push(setTimeout(() => { const stops = CH.chordPool(c, [55]).map(n => noteNow(ti, n, 85)); chordUI.hear.push(setTimeout(() => stops.forEach(f => f?.()), ms * 0.92)); }, at));
    at += ms;
  }
  chordUI.hear.push(setTimeout(stopHearing, at + 50));
}
function stopHearing() { chordUI.hear.forEach(clearTimeout); chordUI.hear = []; }
function setChords(text, said) {
  song.chords = M.cleanChords(text);
  changed();
  renderChords();
  renderSong();
  if (said) toast(said);
}
// Lights the chord playing now (about four times a second).
function paintChords() {
  const now = engine.playing && song.chords ? engine.chordFor(song, engine.tickAt(performance.now())) : null;
  $('#chord-now').textContent = now ? (now.chord ? now.chord.name : 'N.C.') : '';
  document.querySelectorAll('#chords .chord').forEach(b => b.classList.toggle('now', !!now && +b.dataset.bar === now.bar && +b.dataset.slot === now.slot));
}
setInterval(paintChords, 120);
// A chord clicked: heard on the selected track (or the first that isn't drums), around middle C.
function hearChord(c) {
  const ti = !isDrums(song.tracks[sel.t]) ? sel.t : song.tracks.findIndex(t => !isDrums(t));
  if (ti < 0 || !c) return;
  const stops = CH.chordPool(c, [60]).map(n => noteNow(ti, n, 90));
  setTimeout(() => stops.forEach(f => f?.()), 900);
}
$('#chords-col').onclick = () => { prefs.chordsOpen = !prefs.chordsOpen; savePrefs(); renderChords(); };
$('#chords').addEventListener('change', e => {
  const act = e.target.dataset.act;
  if (act === 'chords') { song.chords = M.cleanChords(e.target.value); changed(); e.target.blur(); renderChords(); renderSong(); }
  else if (act === 'follow') { const ti = +e.target.dataset.t; if (!song.tracks[ti]) { renderChords(); return; } song.tracks[ti].follow = e.target.value || null; changed(); renderChords(); renderTrack(ti); }
});
$('#chords').addEventListener('keydown', e => { if (e.target.id === 'chord-text' && e.key === 'Enter') e.target.blur(); });
// While typing, the bars show what you've typed (the song changes when you press Enter or leave the box).
$('#chords').addEventListener('input', e => { if (e.target.id === 'chord-text') $('#chords .chord-show').innerHTML = chordBarsHTML(M.cleanChords(e.target.value)); });
$('#chords').addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act, text = e.target.closest('[data-text]')?.dataset.text;
  if (act === 'chords-clear') { setChords(''); return; }
  if (act === 'ch-hear') { hearProgression(text); return; }
  if (act === 'ch-ideas' || act === 'ch-more') { if (act === 'ch-more') chordUI.seed++; chordIdeas(); renderChords(); return; }
  if (act === 'ch-close') { chordUI.ideas = null; chordUI.seed = 1; renderChords(); return; }
  if (act === 'ch-use') { stopHearing(); setChords(text, song.tracks.some(t => t.follow && !isDrums(t)) ? '' : 'Chords set. No track follows them yet: choose how each one follows under Tracks.'); return; }
  if (act === 'ch-find') { chordUI.found = CT.findSongChords(song); renderChords(); return; }
  if (act === 'ch-found-close') { chordUI.found = null; renderChords(); return; }
  if (act === 'ch-found-use' || act === 'ch-found-show') {
    const f = chordUI.found;
    if (!f?.text) return;
    let keep = [];
    if (act === 'ch-found-use') {
      song.written = f.text;
      keep = f.used.filter(ti => song.tracks[ti] && !song.tracks[ti].follow && song.tracks[ti].mode === 'steps');
      keep.forEach(ti => { song.tracks[ti].follow = 'keep'; });
    }
    chordUI.found = null;
    setChords(f.text, keep.length ? `Chords set. ${keep.map(ti => song.tracks[ti].name).join(', ')} keep${keep.length === 1 ? 's' : ''} its line: change the chords and ${keep.length === 1 ? 'it moves' : 'they move'} with them.` : '');
    return;
  }
  if (act === 'ch-back') { setChords(song.written); return; }
  if (act === 'ch-forget') { delete song.written; song.tracks.forEach(t => { if (t.follow === 'keep') t.follow = null; }); setChords(song.chords); return; }
  const b = e.target.closest('button.chord');
  if (b) hearChord(CH.parseProgression(song.chords).bars[+b.dataset.bar]?.[+b.dataset.slot]);
});

// ---- the Mixer (mixer.js does the sound) ----
// One strip per track: level, pan, sends to the shared reverb and delay, how far it ducks when the
// side-chain source plays, which track that source is, mute and solo, and a meter. Hardware tracks
// get level and pan as CC 7 and CC 10; sends, ducking and meters are for computer sounds only.
// A master strip holds the shared reverb and delay and the duck release.
const pct = v => `${Math.round(v * 100)}%`;
const panText = v => (Math.abs(v) < 0.02 ? 'C' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? 'L' : 'R'}`);
function mixSlider(ti, key, label, v, min, max, step, text, help, disabled = false) {
  return `<label class="mx-row${disabled ? ' off' : ''}" title="${esc(help)}"><span>${label}</span>
    <input type="range" min="${min}" max="${max}" step="${step}" value="${v}" data-mix="${key}" data-t="${ti}" ${disabled ? 'disabled' : ''}><b>${esc(text)}</b></label>`;
}
// The channel strip (model.js `strip`, mixer.js): one line saying what it does, opened (per track,
// for this visit) to a curve of the EQ and its sliders.
const stripOpen = new Set(); // track indexes and bus keys ('b0'…)
const keyOf = v => (String(v)[0] === 'b' ? String(v) : +v);
const stripOwner = k => (String(k)[0] === 'b' ? song.buses?.[+String(k).slice(1)] : song.tracks[k]);
const dB = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}`;
const hzText = v => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v)));
function stripSum(st) {
  if (!st) return 'flat';
  return [st.hp > 20 && `HP ${hzText(st.hp)}`, st.low && `${dB(st.low)} low`, st.mid && `${dB(st.mid)} at ${hzText(st.midHz)}`, st.high && `${dB(st.high)} high`, st.comp && `Squeeze ${pct(st.comp)}`].filter(Boolean).join(' · ');
}
const STRIP_ROWS = [
  ['hp', 'Low cut', 20, 500, 1, v => (v > 20 ? `${hzText(v)} Hz` : 'off'), 'A high-pass: takes away rumble and low end below this (all the way left = off)'],
  ['low', 'Low', -12, 12, 0.5, dB, 'More or less bass (a shelf at 120 Hz)'],
  ['mid', 'Mid', -12, 12, 0.5, dB, 'More or less of the middle, around Mid at'],
  ['midHz', 'Mid at', 200, 5000, 10, v => `${hzText(v)}`, 'Where Mid is centred (Hz)'],
  ['high', 'High', -12, 12, 0.5, dB, 'More or less treble (a shelf at 8 kHz)'],
  ['comp', 'Squeeze', 0, 1, 0.01, pct, 'Compression: evens out loud and soft notes. Its level stays where it is; only the dynamics change'],
];
const LOG_ROWS = new Set(['hp', 'midHz']); // sliders that move evenly in octaves
function stripHTML(t, ti) { // ti: a track index, or a bus key
  const st = { ...M.STRIP_FLAT, ...t.strip }, open = stripOpen.has(ti);
  return `<div class="mx-strip${open ? ' open' : ''}">
    <button class="mx-strip-head" data-act="strip-open" data-k="${ti}" title="The channel strip: EQ and compression"><span>${open ? '▾' : '▸'} EQ</span><i data-strip-sum="${ti}">${esc(stripSum(t.strip))}</i></button>
    ${open ? `<canvas class="eq-curve" data-eq="${ti}" width="300" height="80"></canvas>
      ${STRIP_ROWS.map(([k, label, min, max, step, fmt, help]) => `<label class="mx-row" title="${esc(help)}"><span>${label}</span>
        ${LOG_ROWS.has(k) ? `<input type="range" min="0" max="1" step="0.001" value="${Math.log(st[k] / min) / Math.log(max / min)}" data-strip="${k}" data-k="${ti}">`
          : `<input type="range" min="${min}" max="${max}" step="${step}" value="${st[k]}" data-strip="${k}" data-k="${ti}">`}<b>${esc(fmt(st[k]))}</b></label>`).join('')}
      <div class="mx-btns"><span class="hint" data-squeezed="${ti}"></span><button class="small" data-act="strip-flat" data-k="${ti}" ${t.strip ? '' : 'disabled'}>Flat</button></div>` : ''}
  </div>`;
}
// The EQ's response, drawn from the same filters the strip uses (on a context that never plays).
let eqCtx = null;
function drawEq(ti) {
  const cv = document.querySelector(`#mixer [data-eq="${ti}"]`);
  if (!cv) return;
  eqCtx ||= new OfflineAudioContext(1, 128, 48000);
  const N = 120, hz = new Float32Array(N).map((_, i) => 20 * 1000 ** (i / (N - 1))), mag = new Float32Array(N), ph = new Float32Array(N), tot = new Float32Array(N).fill(1);
  for (const [type, f, g, q] of stripFilters({ ...M.STRIP_FLAT, ...stripOwner(ti)?.strip })) {
    const b = eqCtx.createBiquadFilter();
    b.type = type; b.frequency.value = f; b.gain.value = g; if (q) b.Q.value = q;
    b.getFrequencyResponse(hz, mag, ph);
    for (let i = 0; i < N; i++) tot[i] *= mag[i];
  }
  const c = cv.getContext('2d'), W = cv.width, H = cv.height, y = db => H / 2 - db / 15 * (H / 2 - 4);
  const css = getComputedStyle(cv);
  c.clearRect(0, 0, W, H);
  c.strokeStyle = css.getPropertyValue('--line') || '#888'; c.lineWidth = 1;
  c.beginPath(); c.moveTo(0, y(0)); c.lineTo(W, y(0));
  for (const f of [100, 1000, 10000]) { const x = Math.log(f / 20) / Math.log(1000) * W; c.moveTo(x, 0); c.lineTo(x, H); }
  c.stroke();
  c.strokeStyle = typeof ti === 'number' ? COLORS[ti] : (css.getPropertyValue('--pri').trim() || '#e80'); c.lineWidth = 2; c.beginPath();
  for (let i = 0; i < N; i++) { const x = i / (N - 1) * W, v = y(Math.max(-15, Math.min(15, 20 * Math.log10(tot[i] || 1e-9)))); i ? c.lineTo(x, v) : c.moveTo(x, v); }
  c.stroke();
}
// A track's rack that's nothing but an EQ and/or a compressor (one of each at most) can become its strip.
const movableRack = fx => !!fx && fx.rack.modules.length > 0 && fx.rack.modules.every(e => e.type === 'eq' || e.type === 'compressor')
  && fx.rack.modules.filter(e => e.type === 'eq').length <= 1 && fx.rack.modules.filter(e => e.type === 'compressor').length <= 1;
function rackToStrip(ti) {
  const t = song.tracks[ti], st = { ...M.STRIP_FLAT, ...t.strip };
  for (const e of t.fx.rack.modules) {
    if (e.off) continue;
    const p = e.params;
    if (e.type === 'eq') Object.assign(st, { low: p.low ?? 0, mid: p.mid ?? 0, midHz: p.midfreq ?? 1000, high: p.high ?? 0 });
    else st.comp = Math.max(0, Math.min(1, (-(p.threshold ?? -20) / 40 + ((p.ratio ?? 4) - 1) / 5) / 2));
  }
  edit(ti, () => { t.strip = M.cleanStrip(st); t.fx = null; });
  syncFx(); renderMixer();
  toast(`${t.name}: the rack is now its channel strip (compression is close, not exact). Undo puts it back.`);
}

// The shared reverb's and delay's own settings, drawn from the Sound Lab module they're built as
// (model.js sharedModule): sliders (log ones move evenly), menus, and a recording for a file reverb.
const REVERB_NAMES = { hall: 'Hall', room: 'Room', plate: 'Plate', ambience: 'Ambience', lush: 'Lush (moving)', spring: 'Spring', shimmer: 'Shimmer', file: 'A recording' };
const DELAY_NAMES = { echo: 'Echo', 'ping-pong': 'Ping-pong', tape: 'Tape' };
const SKIP_SHARED = new Set(['type', 'mode', 'mix', 'sync', 'time', 'feedback', 'tone']);
let recFiles = null; // recordings, for a file reverb (loaded when first needed)
function paramText(p, v) {
  if (p.unit === 's') return `${v < 1 ? v.toFixed(2) : v.toFixed(1)} s`;
  if (p.unit === 'ms') return `${Math.round(v)} ms`;
  if (p.unit === 'Hz') return `${hzText(v)} Hz`;
  return p.max <= 1 ? pct(v) : String(Math.round(v * 10) / 10);
}
function sharedRows(which, only) {
  const mod = M.sharedModule(which, song.mix[which]);
  if (!mod) return '';
  const params = { ...Object.fromEntries(MODULES[mod.type].params.map(p => [p.key, p.def])), ...mod.params };
  return MODULES[mod.type].params.filter(p => (only ? only.includes(p.key) : !SKIP_SHARED.has(p.key) || (which === 'reverb' && p.key === 'tone')) && (!p.showIf || p.showIf(params))).map(p => {
    const v = params[p.key], attrs = `data-shared="${which}" data-k="${p.key}"`;
    if (p.kind === 'choice') return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><select ${attrs}>${p.choices.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (p.kind === 'file') {
      if (!recFiles) { recFiles = []; storage.list('audio').then(l => { recFiles = l.map(r => r.file); renderMixer(); }).catch(() => {}); }
      const files = [...recFiles, ...FACTORY_SAMPLES.map(f => `factory/${f}`)];
      return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><select ${attrs}><option value="">(choose)</option>${files.map(f => `<option value="${esc(f)}" ${f === v ? 'selected' : ''}>${esc(f.replace(/^factory\//, ''))}</option>`).join('')}</select></label>`;
    }
    const log = p.curve === 'log', pos = log ? Math.log(v / p.min) / Math.log(p.max / p.min) : v;
    return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><input type="range" ${log ? 'min="0" max="1" step="0.001"' : `min="${p.min}" max="${p.max}" step="${p.step || (p.max - p.min) / 200}"`} value="${pos}" ${attrs}${log ? ' data-log' : ''}><b>${esc(paramText(p, v))}</b></label>`;
  }).join('');
}
function setShared(el) {
  const which = el.dataset.shared, key = el.dataset.k, mod = M.sharedModule(which, song.mix[which]), p = MODULES[mod.type].params.find(x => x.key === key);
  let v = el.value;
  if (el.type === 'range') v = el.dataset.log ? p.min * (p.max / p.min) ** +el.value : +el.value;
  song.mix = M.cleanMix({ ...song.mix, [which]: { ...song.mix[which], [key]: v } });
  if (el.type === 'range') el.closest('label').querySelector('b').textContent = paramText(p, song.mix[which][key] ?? v);
  changed({ coalesce: el.type === 'range' });
  syncFx();
  if (el.type !== 'range') renderMixer(); // a menu can show or hide settings
}

// Buses (model.js buses): a strip each between the tracks and the shared effects, with its tracks
// named, a level, pan, channel strip, rack and mute; + Bus adds one (up to MAX_BUSES).
function busStrips() {
  const buses = song.buses || [];
  return buses.map((b, i) => {
    const on = song.tracks.filter(t => t.bus === b.name).map(t => t.name);
    return `<div class="strip bus${b.mute ? ' muted' : ''}" data-b="${i}">
      <div class="strip-name"><input class="bus-name" data-bus="name" value="${esc(b.name)}" maxlength="24" title="The bus's name"><button class="ghost small x" data-act="bus-del" title="Remove this bus (its tracks go back to the master)">✕</button></div>
      <div class="meter" title="Level (peak)"><i data-meter="b${i}"></i></div>
      <div class="hint bus-tracks">${on.length ? esc(on.join(', ')) : 'No tracks yet: choose this bus in a track\'s Bus menu'}</div>
      <label class="mx-row" title="The bus's level (100 = as it comes in)"><span>Level</span><input type="range" min="0" max="127" step="1" value="${b.vol}" data-bus="vol"><b>${b.vol}</b></label>
      <label class="mx-row" title="Left to right"><span>Pan</span><input type="range" min="-1" max="1" step="0.01" value="${b.pan}" data-bus="pan"><b>${panText(b.pan)}</b></label>
      ${stripHTML(b, `b${i}`)}
      <div class="mx-fx">${fxHTML(b.fx, 'bfx', 'this bus')}</div>
      <div class="mx-btns"><button class="small${b.mute ? ' on' : ''}" data-bus="mute">M</button></div>
    </div>`;
  }).join('') + (buses.length < M.MAX_BUSES ? `<div class="strip add-bus"><button class="small" data-act="bus-add" title="A bus: several tracks through one channel strip and rack, with one level (drums together, say)">+ Bus</button></div>` : '');
}
function busOf(el) { const i = +el.closest('[data-b]').dataset.b; return { i, b: song.buses[i] }; }
function setBus(el) {
  const { b } = busOf(el), k = el.dataset.bus;
  if (k === 'name') {
    const name = el.value.trim().slice(0, 24);
    if (!name || song.buses.some(x => x !== b && x.name === name)) { el.value = b.name; return; }
    for (const t of song.tracks) if (t.bus === b.name) t.bus = name;
    b.name = name;
    changed(); renderMixer(); return;
  }
  if (k === 'mute') { b.mute = !b.mute; changed(); syncFx(); renderMixer(); return; }
  b[k] = +el.value;
  el.closest('label').querySelector('b').textContent = k === 'pan' ? panText(b.pan) : String(b.vol);
  changed({ coalesce: true });
  syncFx();
}

function renderMixer() {
  const el = $('#mixer');
  el.hidden = !prefs.mixOpen;
  $('#mix-col').textContent = prefs.mixOpen ? '▾' : '▸';
  const sc = song.tracks.find(t => t.sidechain);
  const mf = song.masterFx;
  $('#mix-sum').textContent = prefs.mixOpen ? '' : [sc && `${sc.name} ducks ${song.tracks.filter(t => t.duck > 0 && !t.sidechain).length} track(s)`, mf && `Master FX: ${mf.name}${mf.off ? ' (bypassed)' : ''}`].filter(Boolean).join(' · ');
  if (!prefs.mixOpen) return;
  if (el.contains(document.activeElement) && document.activeElement.type === 'range') return; // don't rebuild under a drag
  if (xy.down) return; // nor under a finger on the pad
  const m = song.mix;
  el.innerHTML = song.tracks.map((t, ti) => {
    const pc = t.out === M.COMPUTER, why = 'Computer sounds only: hardware plays through its own outputs';
    return `<div class="strip${t.mute ? ' muted' : ''}" data-t="${ti}">
      <div class="strip-name"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}</div>
      <div class="meter" title="${pc ? 'Level (peak)' : 'No meter for hardware'}"><i data-meter="${ti}"></i></div>
      ${mixSlider(ti, 'vol', 'Level', t.vol, 0, 127, 1, String(t.vol), 'Level (100 = as the sound was made); sent to hardware as CC 7')}
      ${mixSlider(ti, 'pan', 'Pan', t.pan, -1, 1, 0.01, panText(t.pan), 'Left to right; sent to hardware as CC 10')}
      ${pc && song.buses?.length ? `<label class="mx-row" title="Where this track's sound goes: straight to the master, or into a bus (its sends still go to the shared effects)"><span>Bus</span><select data-mix="bus" data-t="${ti}"><option value="">Master</option>${song.buses.map(b => `<option ${b.name === t.bus ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>` : ''}
      ${pc ? stripHTML(t, ti) : ''}
      ${pc ? `<div class="mx-fx">${fxHTML(t.fx, 'fx', 'this track')}${movableRack(t.fx) ? `<button class="small" data-act="strip-take" data-t="${ti}" title="This rack is only EQ and compression: put them in the channel strip instead">Move into the strip</button>` : ''}</div>` : ''}
      ${mixSlider(ti, 'reverb', 'Reverb', t.reverb, 0, 1, 0.01, pct(t.reverb), pc ? 'How much goes to the shared reverb' : why, !pc)}
      ${mixSlider(ti, 'delay', 'Delay', t.delay, 0, 1, 0.01, pct(t.delay), pc ? 'How much goes to the shared delay' : why, !pc)}
      ${mixSlider(ti, 'duck', 'Duck', t.duck, 0, 1, 0.01, pct(t.duck), pc ? 'How far this track dips each time the side-chain source plays (its kicks, if it\'s a drum track)' : why, !pc || t.sidechain)}
      <div class="mx-btns">
        <label title="This track's notes duck the others (a drum track: its kicks only)"><input type="checkbox" data-mix="sidechain" data-t="${ti}" ${t.sidechain ? 'checked' : ''} ${pc ? '' : 'disabled'}> Side-chain</label>
        <button class="small${t.mute ? ' on' : ''}" data-mix="mute" data-t="${ti}">M</button><button class="small${t.solo ? ' on' : ''}" data-mix="solo" data-t="${ti}">S</button>
      </div>
    </div>`;
  }).join('') + busStrips() + `<div class="strip master">
      <div class="strip-name">Shared effects</div>
      <label class="mx-row" title="The shared reverb: the Sound Lab's reverb types, and Shimmer (a tail that rings an octave or a fifth higher each pass)"><span>Reverb</span><select data-mix="revType" data-t="m">${M.SHARED_REVERBS.map(x => `<option value="${x}" ${x === m.reverb.type ? 'selected' : ''}>${REVERB_NAMES[x]}</option>`).join('')}</select></label>
      ${sharedRows('reverb')}
      <label class="mx-row" title="The shared delay: Echo (Song's own), Ping-pong (bounces left and right) or Tape (wobbling, darkening repeats)"><span>Delay</span><select data-mix="dlyMode" data-t="m">${M.SHARED_DELAYS.map(x => `<option value="${x}" ${x === m.delay.mode ? 'selected' : ''}>${DELAY_NAMES[x]}</option>`).join('')}</select></label>
      <label class="mx-row" title="The shared delay's echo time, locked to the tempo"><span>Time</span><select data-mix="dlySync" data-t="m">${SYNC.filter(x => x !== 'off').map(x => `<option ${x === m.delay.sync ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      ${mixSlider('m', 'dlyFb', 'Echoes', m.delay.feedback, 0, 0.9, 0.01, pct(m.delay.feedback), 'How much each echo feeds the next')}
      ${mixSlider('m', 'dlyTone', 'Tone', m.delay.tone, 500, 16000, 100, `${Math.round(m.delay.tone / 100) / 10} kHz`, 'How bright the echoes are')}
      ${m.delay.mode === 'tape' ? sharedRows('delay', ['wobble']) : ''}
      ${mixSlider('m', 'release', 'Release', m.release, 0.03, 1, 0.01, `${Math.round(m.release * 1000)} ms`, 'How long ducked tracks take to come back')}
    </div>${masterStrip()}${perfStrip()}${outputStrip()}`;
  startMeters();
  paintOutput();
  for (const ti of stripOpen) drawEq(ti);
}
// The last strip: Master FX, an effect rack on everything the computer plays (after the tracks, their
// sends and the shared effects; before the limiter). MIDI instruments play through their own outputs.
function masterStrip() {
  const fx = song.masterFx, chain = fx?.rack.modules.map(e => `<span class="${e.off ? 'off' : ''}">${esc(MODULES[e.type]?.label || e.type)}</span>`).join(' → ');
  return `<div class="strip master master-fx">
    <div class="strip-name" title="The end of the chain: every computer track, the shared reverb and delay, then these effects, then the limiter">Master FX</div>
    <label class="mx-row" title="An effect rack on the whole mix: a built-in one, or one you saved in the Sound Lab"><span>Rack</span><select data-act="mfx">${fxOptions(fx)}</select></label>
    ${fx ? `<div class="mfx-chain hint">${chain}</div>
    <label class="mx-row" title="How much of the mix goes through the rack (the rest stays dry)"><span>Mix</span><input type="range" data-act="mfx-mix" min="0" max="100" value="${Math.round(fx.mix * 100)}"><b>${Math.round(fx.mix * 100)}%</b></label>` : '<p class="hint">None. Pick a built-in rack, or build one in the Sound Lab.</p>'}
    <div class="mx-btns">
      ${fx ? `<button class="small ${fx.off ? 'ghost' : 'on'}" data-act="mfx-off" title="${fx.off ? 'Bypassed: click to hear the effects again' : 'On: click to bypass, to compare'}">${fx.off ? 'Bypassed' : 'On'}</button>` : ''}
      <button class="small" data-act="mfx-edit" title="Open these effects in the Sound Lab to change them, add or remove effects; the song plays your changes as you make them">${fx ? 'Edit' : 'Build'} in Sound Lab</button>
    </div>
  </div>`;
}
// The Output strip: the end of the computer's mix, the limiter (true peaks over −1 dB are held
// back, nothing else changed) and the loudness meter after it (core/loudness.js, EBU R128): short-term
// loudness (the last 3 s) large, the song so far (integrated since Play) and its highest true peak,
// and how much the limiter is taking off. Render to: the loudness Render song brings the mix to.
const TARGET_NAMES = { '-9': 'loud', '-14': 'streaming', '-16': 'quieter streaming', '-23': 'broadcast' };
const fmtDb = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '–');
function outputStrip() {
  const tgt = song.master?.target ?? null;
  return `<div class="strip master output">
    <div class="strip-name" title="The end of the chain: the limiter, then what you hear and what Render song saves">Output</div>
    <div class="out-lcd lcd" title="Loudness of the last 3 seconds (LUFS, as streaming services measure it)"><b id="out-short">–</b><span>LUFS</span></div>
    <div class="out-read hint" id="out-song" title="Since Play: the whole song's loudness so far, and its highest peak (true peak, between the samples too)">Song so far –</div>
    <div class="out-gr" title="How much the limiter is turning the mix down to keep its peaks under −1 dB. A little is fine; more than about 3 dB squashes the loudest moments: turn something down instead.">
      <span>Limiter</span><span class="out-gr-bar"><i id="out-gr"></i></span><b id="out-gr-db">0</b></div>
    <label class="mx-row" title="Render song measures the mix and brings it to this loudness (louder through the limiter, quieter by turning it down); stems get the same change"><span>Render</span><select data-act="loud-target">
      <option value="" ${tgt == null ? 'selected' : ''}>as mixed</option>
      ${LOUD_TARGETS.map(t => `<option value="${t}" ${t === tgt ? 'selected' : ''}>${fmtDb(t, 0)} LUFS (${TARGET_NAMES[t]})</option>`).join('')}</select></label>
    <div class="out-read hint" id="out-to"></div>
    <div class="out-corr" title="Left against right: +1 = the same on both sides (mono), 0 = wide, below 0 = out of phase (those parts get quieter or vanish on a phone or a mono speaker)">
      <span>Stereo</span><span class="out-corr-bar"><i class="mid"></i><i id="out-corr"></i></span><b id="out-corr-v">–</b></div>
    <div class="mx-btns">
      <button class="small${synth.monoOn() ? ' on' : ''}" data-act="mono" title="Hear the mix in mono, as a phone or one speaker plays it (only while lit; not saved, not in Render song)">Mono</button>
      <button class="small" data-act="balance" title="Measure each computer track over the song's fullest section and suggest levels (drums as the reference, bass just under, pads well under). Nothing changes until you click Apply.">Balance…</button>
    </div>
  </div>`;
}
// Balance…: measures each computer track alone over the fullest section (songrender.js
// measureBalance) and lists the levels balance.js suggests; ticked rows are set on Apply (one undo
// step). Nothing changes otherwise.
let balancing = false;
async function openBalance() {
  if (balancing) return;
  balancing = true;
  const back = Object.assign(document.createElement('div'), { className: 'ns-back' });
  back.innerHTML = `<div class="ns balance" role="dialog" aria-label="Balance"><div class="ns-head"><b>Balance</b><span class="spacer"></span><button class="small" data-b="cancel">Cancel</button></div>
    <div class="hint" id="bal-body">Measuring…</div></div>`;
  document.body.append(back);
  let stop = false;
  const close = () => { stop = true; back.remove(); balancing = false; };
  back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-b="cancel"]')) close(); });
  back.addEventListener('keydown', e => { if (e.key === 'Escape') close(); e.stopPropagation(); });
  const body = back.querySelector('#bal-body');
  const doc = JSON.parse(JSON.stringify(song)); // measured as it is now
  let r;
  try {
    r = await measureBalance(doc, { onProgress: name => { body.textContent = `Measuring ${name}…`; } });
  } catch (err) { if (!stop) body.textContent = `Couldn't measure: ${err.message}`; balancing = false; return; }
  if (stop) return;
  const { rows } = proposeLevels(doc, r.measured);
  const sec = doc.song[r.si], secName = sec.name || `section ${r.si + 1}`;
  const lufs = new Map(r.measured.map(m => [m.ti, m.lufs]));
  if (!rows.length) { body.textContent = 'No computer tracks play in the song yet.'; balancing = false; return; }
  body.className = '';
  body.innerHTML = `<p class="hint">Each track was played alone over ${esc(secName)} (${r.bars} bar${r.bars > 1 ? 's' : ''}, the most tracks playing) and measured. These levels put the drums loudest, the bass just under, leads, then chords and arpeggios, and pads well under, keeping the mix about as loud as it is. A starting point: trust your ears.</p>
    <div class="bal-rows">${rows.map(x => {
      const t = doc.tracks[x.ti], same = x.to === x.from;
      return `<label class="bal-row"><input type="checkbox" data-ti="${x.ti}" ${same ? 'disabled' : 'checked'}>
        <span class="dot" style="background:${COLORS[x.ti]}"></span><b>${esc(t.name)}</b><span class="hint">${esc(M.ROLES[M.roleOf(t)])} · ${fmtDb(lufs.get(x.ti))} LUFS</span>
        <span>${same ? `${x.from} (keeps its level)` : `${x.from} → <b>${x.to}</b> (${x.dB > 0 ? '+' : '−'}${Math.abs(x.dB).toFixed(1)} dB)`}</span></label>`;
    }).join('')}</div>
    ${r.missing.length ? `<p class="hint">Not measured (hardware, its sound isn't rendered): ${esc(r.missing.join(', '))}.</p>` : ''}
    ${r.measured.filter(m => !Number.isFinite(m.lufs)).map(m => `<p class="hint">${esc(doc.tracks[m.ti].name)} made no sound there.</p>`).join('')}
    <div class="mx-btns"><span class="spacer"></span><button data-b="apply" class="primary">Apply</button></div>`;
  balancing = false;
  body.querySelector('[data-b="apply"]').addEventListener('click', () => {
    let n = 0;
    for (const box of body.querySelectorAll('input[data-ti]:checked')) {
      const x = rows.find(q => q.ti === +box.dataset.ti), t = song.tracks[x.ti];
      if (t && t.name === doc.tracks[x.ti].name) { t.vol = x.to; n++; }
    }
    close();
    if (!n) return;
    changed(); syncFx(); renderMixer();
    toast(`Set ${n} track level${n > 1 ? 's' : ''}. Undo puts them back.`);
  });
}
let grShown = 0;
function paintOutput() {
  const short = $('#out-short');
  if (!short) return;
  const { loud, reduction } = synth.awake() ? synth.masterMeters() : { loud: null, reduction: 0 };
  grShown = Math.min(reduction, grShown * 0.85); // falls back slowly so a short dip can be seen
  short.textContent = loud && Number.isFinite(loud.short) ? fmtDb(loud.short) : '–';
  $('#out-song').textContent = loud && Number.isFinite(loud.integrated) ? `Song so far ${fmtDb(loud.integrated)} LUFS · peak ${fmtDb(loud.truePeak)} dBTP` : 'Song so far –';
  const gr = -grShown;
  $('#out-gr').style.width = `${Math.min(100, gr / 12 * 100)}%`;
  $('#out-gr').classList.toggle('hot', gr > 3);
  $('#out-gr-db').textContent = gr < 0.05 ? '0' : fmtDb(-gr);
  const c = synth.awake() ? synth.correlation() : null, ci = $('#out-corr');
  if (ci) {
    ci.style.left = c == null ? '50%' : `${Math.min(50, 50 + c * 50)}%`;
    ci.style.width = c == null ? '0' : `${Math.abs(c) * 50}%`;
    ci.classList.toggle('hot', c != null && c < 0);
    $('#out-corr-v').textContent = c == null ? '–' : (c >= 0 ? '+' : '−') + Math.abs(c).toFixed(2);
  }
  const tgt = song.master?.target;
  $('#out-to').textContent = tgt != null && loud && Number.isFinite(loud.integrated)
    ? (Math.abs(tgt - loud.integrated) < 0.5 ? 'Already at the target' : `Render song will ${tgt > loud.integrated ? 'raise' : 'lower'} it ${fmtDb(Math.abs(tgt - loud.integrated))} dB`)
    : '';
}
// The Perform strip: the performance pad (perfpad.js) at the end of the computer's mix. It bends
// everything while you hold it and lets go when you do; Hold keeps it on until you click Hold again.
// Not saved in the song (what you play on it is heard live and in recordings of what Ostinato plays).
function perfStrip() {
  const v = padValues(xy.mode, xy.x, xy.y);
  return `<div class="strip master perform">
    <div class="strip-name" title="A pad that bends the whole mix while you hold it: after Master FX, before the limiter. Computer sounds only (hardware plays through its own outputs).">Perform</div>
    <div class="seg-btn perf-modes">${PAD_MODES.map(m => `<button class="small${m === xy.mode ? ' on' : ''}" data-perf-mode="${m}">${PAD_LABELS[m]}</button>`).join('')}</div>
    <div class="perf-pad${xy.on ? ' on' : ''}" id="perf-pad" title="${esc(PAD_HELP[xy.mode])}" style="--px:${xy.x};--py:${xy.y}">
      ${xy.mode === 'filter' ? '<i class="perf-mid"></i>' : ''}<i class="perf-dot"></i>
    </div>
    <div class="perf-read hint" id="perf-read">${xy.on ? esc(v.text) : esc(PAD_HELP[xy.mode])}</div>
    <div class="mx-btns"><button class="small${xy.hold ? ' on' : ''}" data-act="perf-hold" title="Keep the effect on when you let go of the pad (click again to let go)">Hold</button></div>
  </div>`;
}
function perfAt(e) {
  const pad = $('#perf-pad'), r = pad.getBoundingClientRect();
  xy.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  xy.y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
  const pp = synth.perfPad();
  let grid = null;
  if (!xy.on && engine.playing) {
    const ac = synth.context(), now = performance.now(), late = ((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000;
    grid = pp.gridBack(xy.mode, xy.x, xy.y, engine.tickAt(now - late), engine.tickAt(now), engine.tickMs / 1000);
  }
  const v = pp.set(xy.mode, xy.x, xy.y, grid);
  xy.on = true;
  pad.style.setProperty('--px', xy.x); pad.style.setProperty('--py', xy.y);
  pad.classList.add('on');
  $('#perf-read').textContent = v.text;
}
function perfOff() {
  xy.on = false;
  if (synth.awake()) synth.perfPad().release();
  $('#perf-pad')?.classList.remove('on');
  const r = $('#perf-read');
  if (r) r.textContent = PAD_HELP[xy.mode];
}
// Stop lets go of the pad (Hold stays as it is) and fades out its echoes.
function padStop() {
  if (!synth.awake()) return;
  synth.perfPad().stop();
  if (xy.on) perfOff();
}
$('#mixer').addEventListener('pointerdown', e => {
  if (!e.target.closest('#perf-pad') || e.button !== 0) return;
  e.preventDefault();
  xy.down = true;
  try { e.target.closest('#perf-pad').setPointerCapture(e.pointerId); } catch { /* a pen or test without a live pointer */ }
  perfAt(e);
});
$('#mixer').addEventListener('pointermove', e => { if (xy.down) perfAt(e); });
const perfUp = () => { if (!xy.down) return; xy.down = false; if (!xy.hold) perfOff(); };
$('#mixer').addEventListener('pointerup', perfUp);
$('#mixer').addEventListener('pointercancel', perfUp);
$('#mixer').addEventListener('click', e => {
  const m = e.target.closest('[data-perf-mode]')?.dataset.perfMode;
  if (m) { if (xy.on) perfOff(); xy.mode = prefs.perfMode = m; savePrefs(); renderMixer(); return; }
  if (e.target.closest('[data-act="perf-hold"]')) { xy.hold = !xy.hold; if (!xy.hold && xy.on) perfOff(); renderMixer(); }
});

function setMix(el) {
  const k = el.dataset.mix, v = el.type === 'range' ? +el.value : el.value, m = song.mix;
  if (el.dataset.t === 'm') {
    if (k === 'revType') song.mix = M.cleanMix({ ...m, reverb: { type: v, size: m.reverb.size, damping: m.reverb.damping, predelay: m.reverb.predelay } });
    else if (k === 'dlyMode') song.mix = M.cleanMix({ ...m, delay: { ...m.delay, mode: v } });
    else if (k === 'dlySync') m.delay.sync = v; else if (k === 'dlyFb') m.delay.feedback = v;
    else if (k === 'dlyTone') m.delay.tone = v; else if (k === 'release') m.release = v;
  } else {
    const ti = +el.dataset.t, t = song.tracks[ti];
    if (k === 'sidechain') song.tracks.forEach((x, i) => { x.sidechain = i === ti && el.checked; });
    else if (k === 'bus') { if (v) t.bus = v; else delete t.bus; }
    else t[k] = v;
    if (k === 'vol') { if (t.out === M.COMPUTER) labFor(ti); else sendVolume(t); }
    if (k === 'pan' && t.out !== M.COMPUTER) sendPan(t);
  }
  changed({ coalesce: true });
  syncFx();
  const b = el.closest('label')?.querySelector('b');
  if (b) b.textContent = k === 'pan' ? panText(v) : k === 'vol' ? String(v) : k === 'revSize' ? `${v.toFixed(1)} s` : k === 'dlyTone' ? `${Math.round(v / 100) / 10} kHz` : k === 'release' ? `${Math.round(v * 1000)} ms` : pct(v);
  if (k === 'sidechain' || k === 'bus' || k === 'revType' || k === 'dlyMode') renderMixer();
}
function setStripValue(el) {
  const ti = keyOf(el.dataset.k), t = stripOwner(ti), k = el.dataset.strip, row = STRIP_ROWS.find(r => r[0] === k);
  const v = LOG_ROWS.has(k) ? Math.round(row[2] * (row[3] / row[2]) ** +el.value / row[4]) * row[4] : +el.value;
  t.strip = M.cleanStrip({ ...M.STRIP_FLAT, ...t.strip, [k]: v });
  el.closest('label').querySelector('b').textContent = row[5](v);
  const sum = document.querySelector(`#mixer [data-strip-sum="${ti}"]`);
  if (sum) sum.textContent = stripSum(t.strip);
  const flat = el.closest('.mx-strip').querySelector('[data-act="strip-flat"]');
  if (flat) flat.disabled = !t.strip;
  changed({ coalesce: true });
  syncFx();
  drawEq(ti);
}
$('#mixer').addEventListener('input', e => {
  if (e.target.dataset.shared) { if (e.target.type === 'range') setShared(e.target); }
  else if (e.target.dataset.bus && e.target.type === 'range') setBus(e.target);
  else if (e.target.dataset.act === 'bfx-mix') { const { b } = busOf(e.target); if (b.fx) { b.fx.mix = +e.target.value / 100; changed({ coalesce: true }); syncFx(); } }
  else if (e.target.dataset.strip) setStripValue(e.target);
  else if (e.target.dataset.mix) setMix(e.target);
  else if (e.target.dataset.act === 'mfx-mix' && song.masterFx) {
    song.masterFx.mix = +e.target.value / 100;
    e.target.closest('label').querySelector('b').textContent = `${e.target.value}%`;
    changed({ coalesce: true });
  }
});
$('#mixer').addEventListener('change', e => {
  if (e.target.dataset.shared && e.target.type !== 'range') setShared(e.target);
  else if (e.target.dataset.bus === 'name') setBus(e.target);
  else if (e.target.dataset.act === 'bfx') { const { b } = busOf(e.target); b.fx = pickFx(e.target.value, b.fx); changed(); syncFx(); renderMixer(); }
  else if (e.target.dataset.mix && e.target.type !== 'range') setMix(e.target);
  else if (e.target.dataset.act === 'mfx') { song.masterFx = pickFx(e.target.value, song.masterFx); changed(); renderMixer(); }
  else if (e.target.dataset.act === 'loud-target') {
    if (e.target.value === '') delete song.master; else song.master = { target: +e.target.value };
    changed(); paintOutput(); e.target.blur();
  }
});
$('#mixer').addEventListener('click', e => {
  const act = e.target.closest('button[data-act]')?.dataset.act;
  if (act === 'mfx-off' && song.masterFx) { if (song.masterFx.off) delete song.masterFx.off; else song.masterFx.off = true; changed(); renderMixer(); return; }
  if (act === 'mfx-edit') { editMasterFx(); return; }
  if (act === 'strip-open') { const ti = keyOf(e.target.closest('[data-k]').dataset.k); if (!stripOpen.delete(ti)) stripOpen.add(ti); renderMixer(); return; }
  if (act === 'strip-flat') { const ti = keyOf(e.target.closest('[data-k]').dataset.k); stripOwner(ti).strip = null; changed(); syncFx(); renderMixer(); return; }
  if (act === 'bus-add') {
    song.buses = [...(song.buses || []), M.cleanBus({ name: M.newBusName(song) })];
    changed(); syncFx(); renderMixer(); return;
  }
  if (act === 'bus-del') {
    const { i, b } = busOf(e.target);
    for (const t of song.tracks) if (t.bus === b.name) delete t.bus;
    song.buses.splice(i, 1);
    if (!song.buses.length) delete song.buses;
    stripOpen.clear();
    changed(); syncFx(); renderMixer();
    toast(`Removed ${b.name}. Undo brings it back.`);
    return;
  }
  if (act === 'bfx-off') { const { b } = busOf(e.target); if (b.fx) { if (b.fx.off) delete b.fx.off; else b.fx.off = true; changed(); syncFx(); renderMixer(); } return; }
  if (e.target.closest('button[data-bus="mute"]')) { setBus(e.target.closest('button')); return; }
  if (act === 'mono') { synth.setMono(!synth.monoOn()); e.target.closest('button').classList.toggle('on', synth.monoOn()); return; }
  if (act === 'balance') { openBalance(); return; }
  if (act === 'strip-take') { rackToStrip(+e.target.closest('[data-t]').dataset.t); return; }
  const b = e.target.closest('button[data-mix]');
  if (!b) return;
  const t = song.tracks[+b.dataset.t];
  if (b.dataset.mix === 'mute') edit(+b.dataset.t, () => { t.mute = !t.mute; });
  else { t.solo = !t.solo; changed(); }
  renderMixer(); renderTracks();
});
$('#mix-col').onclick = () => { prefs.mixOpen = !prefs.mixOpen; savePrefs(); renderMixer(); };
// Edit in Sound Lab: the Lab opens the master rack (or an empty one) linked to this song; every change
// there comes back as `rack-edit` and is heard at once, so you can tweak it while the song plays.
function editMasterFx() {
  const fx = song.masterFx;
  soundChannel?.postMessage({ type: 'edit-rack', link: 'master', song: song.name, name: fx?.name || `${song.name} master`, rack: fx?.rack || { name: 'Master', modules: [] } });
  parent.postMessage({ type: 'switch-view', view: 'lab' }, location.origin);
}
function onRackEdit(m) {
  if (m.link !== 'master') return;
  const was = song.masterFx;
  song.masterFx = M.cleanFx({ name: m.name, rack: { ...m.rack, name: m.name }, mix: was?.mix ?? 1, off: was?.off });
  changed({ coalesce: true });
  renderMixer();
}
// ⤓ Render song: the song (or some of its sections) offline (songrender.js), as one mix and, if
// asked, one file per computer track (stems: each with its own sends and ducking). The bar is a small
// form whose choices are remembered (prefs.render; the sections are not: they start as the whole
// song, or the ⟳ looped section). WAV goes to your recordings in the Library; .m4a is downloaded
// (recordings are WAV only), for listening on a phone or sending.
let rendering = false, m4aOk = null;
const RENDER_DEFAULTS = { stems: false, stemsBy: 'track', stemsMaster: true, ending: 'ring', format: 'wav24', rate: 48000 };
const ro = () => ({ ...RENDER_DEFAULTS, ...prefs.render });
const renderRange = { from: 0, to: 1 };
function renderBar(html) { const el = $('#render-bar'); el.hidden = !html; el.innerHTML = html || ''; }
const segOf = (key, value, opts) => `<span class="seg-btn">${opts.map(([v, label, tip]) => `<button type="button" class="small${String(v) === String(value) ? ' on' : ''}" data-ro="${key}" data-v="${v}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</button>`).join('')}</span>`;
function renderForm() {
  const o = ro(), n = song.tracks.filter((t, ti) => t.out === M.COMPUTER && M.audible(song, ti)).length;
  if (!n) { renderBar(`<span>Nothing to render: only computer sounds can be rendered (hardware: Print stems in Recent playing).</span> <button class="ghost small" data-render="cancel">OK</button>`); return; }
  const secOpts = sel => song.song.map((_, si) => `<option value="${si}" ${si === sel ? 'selected' : ''}>${si + 1}. ${esc(secName(si))}</option>`).join('');
  const whole = renderRange.from === 0 && renderRange.to === song.song.length;
  const tgt = song.master?.target;
  renderBar(`<div class="ro-rows">
    <div class="ro-row"><span class="ro-l">Sections</span>
      <select data-ro-range="from" title="The first section to render">${secOpts(renderRange.from)}</select> to
      <select data-ro-range="to" title="The last section to render">${secOpts(renderRange.to - 1)}</select>
      ${whole ? '<span class="hint">the whole song</span>' : `<button type="button" class="ghost small" data-render="whole">Whole song</button>`}
      ${loopSec !== null && !(renderRange.from === loopSec && renderRange.to === loopSec + 1) ? `<button type="button" class="ghost small" data-render="looped">⟳ ${esc(secName(loopSec))}</button>` : ''}</div>
    <div class="ro-row"><span class="ro-l">Files</span>${segOf('stems', o.stems, [[false, 'Mix'], [true, `Mix + stems (${n})`, 'Also one file per computer track, each with its own sends and ducking']])}
      ${o.stems && song.buses?.length ? segOf('stemsBy', o.stemsBy, [['track', 'A stem per track'], ['bus', 'A stem per bus', 'One file per bus (its tracks together), and one for the tracks on no bus']]) : ''}
      ${o.stems ? segOf('stemsMaster', o.stems && o.stemsMaster, [[true, 'Stems as heard', 'Each stem through the master effects and the limiter, as in the mix. They won\'t add up to the mix exactly.'], [false, 'Before the master', 'No master effects, limiter or loudness change: added together they are exactly what goes into the master. They may peak over full scale, so all of them are turned down together if needed.']]) : ''}</div>
    <div class="ro-row"><span class="ro-l">Ending</span>${segOf('ending', o.ending, [['ring', 'Ring out', 'Keep going until the last echo dies away'], ['cut', 'Cut at the end', 'Stop exactly at the end of the last section (a short fade)'], ['loop', 'Loop', 'Exactly as long as the sections, with what rings on after the end added back in at the start: the file repeats seamlessly, like the section looping']])}</div>
    <div class="ro-row"><span class="ro-l">Format</span>${segOf('format', o.format, [['wav24', 'WAV 24-bit', 'Into your recordings'], ['wav16', 'WAV 16-bit', 'Into your recordings; CD quality, with dither'], ...(m4aOk ? [['m4a', '.m4a', 'Downloaded (AAC 256 kbit/s): small, for a phone or sending']] : [])])}
      ${segOf('rate', o.rate, [[48000, '48 kHz'], [44100, '44.1 kHz']])}</div>
    <div class="ro-row"><span class="ro-l">Loudness</span><span class="hint">${tgt == null ? 'as mixed' : `brought to ${fmtDb(tgt, 0)} LUFS`} (set in the Mixer's Output strip)</span></div>
    <div class="ro-row"><button type="button" class="small" data-render="go">Render</button><button type="button" class="ghost small" data-render="cancel">Cancel</button></div>
  </div>`);
}
$('#render-song').onclick = async () => {
  if (rendering) return;
  if (!$('#render-bar').hidden && $('#render-bar .ro-rows')) { renderBar(''); return; }
  Object.assign(renderRange, loopSec !== null ? { from: loopSec, to: loopSec + 1 } : { from: 0, to: song.song.length });
  if (m4aOk === null) m4aOk = await m4aSupported(48000) && await m4aSupported(44100);
  renderForm();
};
$('#render-bar').addEventListener('change', e => {
  const k = e.target.dataset.roRange;
  if (!k) return;
  const v = +e.target.value;
  if (k === 'from') { renderRange.from = v; renderRange.to = Math.max(renderRange.to, v + 1); } else { renderRange.to = v + 1; renderRange.from = Math.min(renderRange.from, v); }
  renderForm();
});
$('#render-bar').addEventListener('click', async e => {
  const opt = e.target.closest('[data-ro]');
  if (opt) {
    const raw = opt.dataset.v, v = raw === 'true' ? true : raw === 'false' ? false : /^\d+$/.test(raw) ? +raw : raw;
    prefs.render = { ...ro(), [opt.dataset.ro]: v };
    savePrefs();
    renderForm();
    return;
  }
  const k = e.target.closest('[data-render]')?.dataset.render;
  if (!k) return;
  if (k === 'cancel') { renderBar(''); return; }
  if (k === 'whole') { Object.assign(renderRange, { from: 0, to: song.song.length }); renderForm(); return; }
  if (k === 'looped') { Object.assign(renderRange, { from: loopSec, to: loopSec + 1 }); renderForm(); return; }
  if (k !== 'go') return;
  const o = ro();
  rendering = true;
  const t0 = performance.now(), whole = renderRange.from === 0 && renderRange.to === song.song.length;
  const part = whole ? '' : renderRange.to - renderRange.from === 1 ? ` ${secName(renderRange.from)}` : ` ${secName(renderRange.from)} to ${secName(renderRange.to - 1)}`;
  const base = `${stemOf(song.name)}${stemOf(part) ? ` ${stemOf(part)}` : ''} ${stamp(Date.now())}`;
  try {
    const r = await renderSongAudio(song, { stems: o.stems, stemsBy: song.buses?.length ? o.stemsBy : 'track', stemsMaster: o.stemsMaster, ending: o.ending, sampleRate: o.rate, from: renderRange.from, to: renderRange.to,
      onProgress: what => renderBar(`<span>Rendering ${esc(what)}…</span>`) });
    renderBar('<span>Saving…</span>');
    const saved = [];
    // Stems the mix's length, so they line up; a loop exactly its sections, with no fade.
    const len = r.length ?? (r.mix && soundLength(r.mix, r.sampleRate)) ?? undefined;
    // Stems before the master may go over full scale: all of them down by the same amount.
    let stemScale = null;
    if (o.stems && !o.stemsMaster) {
      let pk = 0;
      for (const st of r.stems) for (const d of st.chans) for (const x of d) pk = Math.max(pk, Math.abs(x));
      stemScale = pk > 0.99 ? 0.99 / pk : 1;
    }
    const save = async (chans, name, scale = null) => {
      const c = finishRender(chans, r.sampleRate, len || undefined, { fade: o.ending !== 'loop', scale });
      if (o.format === 'm4a') { download(await encodeM4a(c, r.sampleRate), `${name}.m4a`, 'audio/mp4'); saved.push(`${name}.m4a`); }
      else saved.push(await storage.save('audio', encodeWav(c, r.sampleRate, o.format === 'wav16' ? 16 : 24), name));
    };
    if (r.mix) await save(r.mix, `${base} (mix)`);
    for (const st of r.stems) await save(st.chans, `${base} (${stemOf(st.name)})`, stemScale);
    if (o.format !== 'm4a') soundChannel?.postMessage({ type: 'recordings-changed' });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const lo = r.loud, level = !lo || !Number.isFinite(lo.to) ? ''
      : ` The mix is ${fmtDb(lo.to)} LUFS, peak ${fmtDb(lo.truePeak)} dBTP${lo.target != null && Math.abs(lo.moved) >= 0.05 ? ` (as mixed ${fmtDb(lo.from)} LUFS: ${lo.moved > 0 ? 'raised' : 'lowered'} ${fmtDb(Math.abs(lo.moved))} dB for the ${fmtDb(lo.target, 0)} target${lo.target - lo.to > 0.5 ? '; the limiter held it back from getting all the way there' : ''})` : ''}.`;
    const where = o.format === 'm4a' ? 'downloaded' : 'saved to your recordings in the Library';
    const scaled = stemScale !== null && stemScale < 1 ? ` The stems peaked over full scale, so all of them were turned down ${fmtDb(-20 * Math.log10(stemScale))} dB together.` : '';
    renderBar(`<span>${saved.length} file${saved.length === 1 ? '' : 's'} ${where} (${Math.round(len ? len / r.sampleRate : r.seconds)} s, made in ${secs} s).${level}${scaled}${
      r.missing.length ? ` Not included (hardware): ${esc(r.missing.join(', '))}; Print stems in Recent playing records those.` : ''}</span>
      <button class="ghost small" data-render="cancel">OK</button>`);
  } catch (err) {
    renderBar(`<span>Couldn't render: ${esc(err.message)}</span> <button class="ghost small" data-render="cancel">OK</button>`);
  } finally { rendering = false; }
});
// Meters: peak level in dB (-48 … 0), about 20 times a second while the mixer is open. (A timer, not
// animation frames: frames started while this tab's frame was hidden never came.)
let meterTimer = null, meterTick = 0;
function startMeters() {
  if (meterTimer) return;
  meterTimer = setInterval(() => {
    if (!prefs.mixOpen) { clearInterval(meterTimer); meterTimer = null; return; }
    if (++meterTick % 2 === 0 && onScreen()) paintOutput();
    if (!mixer || !onScreen()) return; // (no mixer until the first computer note)
    for (const [ti, pk] of mixer.levels()) {
      const i = document.querySelector(`#mixer [data-meter="${ti}"]`);
      if (!i) continue;
      const db = pk > 0 ? 20 * Math.log10(pk) : -99;
      i.style.width = `${Math.max(0, Math.min(100, (db + 48) / 48 * 100))}%`;
      i.classList.toggle('hot', db > -1);
    }
    for (const ti of stripOpen) {
      const el = document.querySelector(`#mixer [data-squeezed="${ti}"]`), r = mixer.squeezed(ti);
      if (el) el.textContent = r == null ? '' : `squeezing ${Math.abs(r).toFixed(1)} dB`;
    }
  }, 50);
}

function renderTop() {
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
  syncFx();
}

function renderFileBar() {
  const name = $('#song-name');
  if (document.activeElement !== name) name.value = song.name;
  $('#dirty').hidden = !dirty;
  $('#dirty').textContent = unsavedText(!!fileName);
  $('#revert').hidden = !(dirty && fileName);
  $('#delete').disabled = !fileName;
  $('#undo').disabled = !undoStack.length;
  $('#redo').disabled = !redoStack.length;
  document.title = `${song.name}${dirty ? ' •' : ''} · Ostinato`;
  postSeqState();
}

// ---- the arrangement timeline: the song's sections left to right, each as wide as its bars ----
// Rows: the sections (click one to edit it in the bar above), bar numbers, the chord on each bar
// (when there's a chord track), and each track's pattern per section (click to change it; faint
// marks show where a shorter pattern starts again). While the song plays a line shows where it is.
let songSel = 0; // the section whose settings show when a section's name is clicked
let edSec = 0; // the section of the box open in the editor (with sel.t, the track)
const TL_LABEL = 196; // the timeline's first column: track names and their controls
let loopSec = null; // a section played over and over (Loop it), or null
const secStarts = () => { let a = 0; return song.song.map(s => { const at = a; a += s.bars; return at; }); };
function renderSong() {
  const el = $('#song');
  el.hidden = !prefs.songOpen;
  $('#song-col').textContent = prefs.songOpen ? '▾' : '▸';
  songSel = Math.min(songSel, song.song.length - 1);
  edSec = Math.min(edSec, song.song.length - 1); // also while the timeline is folded (the editor uses it)
  if (loopSec !== null && loopSec >= song.song.length) loopSec = null;
  engine.loopSection = loopSec;
  if (!prefs.songOpen) { paintSong(); return; }
  const starts = secStarts(), total = starts.at(-1) + song.song.at(-1).bars, sec = song.song[songSel];
  const bw = Math.max(26, Math.min(90, Math.floor(((el.clientWidth || 900) - TL_LABEL - 20) / total)));
  const col = b => b + 2, prog = song.chords ? CH.progression(song.chords).bars : [];
  const barOpts = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].concat(sec.bars).filter((n, k, a) => a.indexOf(n) === k).sort((a, b) => a - b);
  const secRow = song.song.map((x, i) => `<button class="tl-sec${i === songSel ? ' sel' : ''}${loopSec === i ? ' looping' : ''}" data-act="sec-pick" data-sec="${i}" style="grid-column:${col(starts[i])} / span ${x.bars}"
      title="${esc(x.name || `Section ${i + 1}`)}: ${x.bars} bar${x.bars > 1 ? 's' : ''}${x.meter ? ` of ${x.meter}` : ''}">${loopSec === i ? '⟳ ' : ''}${esc(x.name || `Section ${i + 1}`)}${x.meter ? ` <small>${x.meter}</small>` : ''}</button>`).join('');
  const inLoop = b => loopSec !== null && song.song[loopSec] && b >= starts[loopSec] && b < starts[loopSec] + song.song[loopSec].bars;
  const barRow = Array.from({ length: total }, (_, b) => `<div class="tl-bar${starts.includes(b) ? ' first' : ''}${inLoop(b) ? ' loop' : ''}" style="grid-column:${col(b)}">${b + 1}</div>`).join('');
  const chordRow = prog.length ? `<button class="tl-label" data-act="open-chords" title="The chord track (open it to change it)">Chords</button>` + Array.from({ length: total }, (_, b) => {
    const cs = prog[b % prog.length].map(c => (c ? c.name : 'N.C.'));
    return `<div class="tl-chord${starts.includes(b) ? ' first' : ''}" style="grid-column:${col(b)}" title="Bar ${b + 1}: ${esc(cs.join(' '))}">${esc(cs.join(' '))}</div>`;
  }).join('') : '';
  const trackRows = song.tracks.map((t, ti) => tlRowHTML(ti) + song.song.map((x, i) => cellHTML(ti, i, col(starts[i]))).join('') + takesRowHTML(ti, col, starts)).join('');
  const loopBand = loopSec !== null && song.song[loopSec] ? `<div class="tl-loop" style="left:${TL_LABEL + starts[loopSec] * bw}px;width:${song.song[loopSec].bars * bw}px" title="Looping ${esc(secName(loopSec))}"></div>` : '';
  const html = `<div class="timeline-wrap"><div class="timeline" style="grid-template-columns:${TL_LABEL}px repeat(${total}, ${bw}px);--bw:${bw}px">
      <div class="tl-label">Sections</div>${secRow}<div class="tl-label hint">Bar</div>${barRow}${chordRow}${trackRows}${autoHTML(total, bw)}
      ${loopBand}<div class="tl-head" id="tl-head" hidden></div></div></div>
    <div class="hint tip">Click a track's box to open it in the editor below (– = silent there), or a section's name for its settings. Patterns shorter than their section repeat within it (⟳ where each pass starts). Drag a box's ends to crop it and its middle to move it, within its section. A bar is ${barWords(song.meter)}${song.song.some(x => x.meter) ? ', or as its section says' : ''}. The song repeats from the top.</div>`;
  // Only when something changed: tracks redraw while playing (page turns), and a redraw would close
  // a menu open in the timeline and reset its scroll.
  if (html !== el._html) {
    const sx = el.querySelector('.timeline-wrap')?.scrollLeft || 0;
    el.innerHTML = html;
    el._html = html;
    const w = el.querySelector('.timeline-wrap');
    if (w) w.scrollLeft = sx;
  }
  paintSong();
  const dup = $('#tl-dup-sec');
  if (dup) { dup.textContent = `Duplicate “${secName(songSel)}”`; dup.disabled = song.song.length >= M.MAX_SECTIONS; }
  if (insp === 'section') renderInspector();
}

// A track's box in a section: the part of the section it's heard in (`.tl-box`, its edges dragged
// to crop it, its middle to move it; M.clipOf), the notes drawn small, a mark (⟳) where the pattern
// starts again, and the fill in the last bar.
function cellHTML(ti, i, column) {
  const t = song.tracks[ti], x = song.song[i], p = x.play[ti], f = x.fill?.[ti], open = edSec === i && sel.t === ti && insp === 'track';
  const len = x.bars * M.barTicks(M.meterAt(song, i)), c = p ? M.clipOf(x, ti, len) : null, from = c?.from ?? 0, to = c?.to ?? len, shift = c?.shift ?? 0;
  const pct = v => `${Math.round(v / len * 10000) / 100}%`;
  const pat = p && t.patterns[p], span = pat && pat.length ? M.spanOf(pat, M.RATES[t.rate]) : 0;
  let reps = '';
  if (span && span < to - from) {
    for (let a = shift + Math.ceil((from - shift) / span) * span; a < to && reps.length < 20000; a += span) if (a > from) reps += `<i class="tl-rep" style="left:${pct(a)}"></i>`;
  }
  const where = c ? `, heard from bar ${barPos(from, i)} to ${barPos(to, i)}${shift ? `, its notes moved ${barLen(shift, i)} ${shift > 0 ? 'later' : 'earlier'}` : ''}` : '';
  return `<button class="tl-cell${p ? ' has-box' : ' rest'}${c ? ' clipped' : ''}${f ? ' has-fill' : ''}${open ? ' open' : ''}" data-act="cell" data-sec="${i}" data-t="${ti}" style="grid-column:${column} / span ${x.bars};--c:${COLORS[ti]}"
    title="${esc(t.name)} in ${esc(x.name || `section ${i + 1}`)}: ${p ? `pattern ${p}${where}` : 'silent'}${f ? `, then fill ${f} in the last bar` : ''}. Click to open it in the editor${p ? '; drag its ends to crop it, its middle to move it (⌥ = no snapping)' : ''}">${p ? `<div class="tl-box" style="left:${pct(from)};width:${pct(to - from)}"><b class="tl-h l"></b><b class="tl-h r"></b></div>` : ''}${p || f ? cellNotesSVG(ti, i) : ''}${reps}<span style="${p ? `margin-left:${pct(from)}` : ''}">${p || '–'}</span>${f ? `<b class="tl-fill" style="left:${((x.bars - 1) / x.bars) * 100}%">${f} fill</b>` : ''}</button>`;
}
// A position in a section (ticks) as a bar number with beats ("3", "2.3"), and a length in words.
function barPos(tk, si) {
  const bar = M.barTicks(M.meterAt(song, si)), beat = bar / +M.meterAt(song, si).split('/')[0], b = Math.floor(tk / bar), r = tk - b * bar;
  return r ? `${b + 1}.${Math.round(r / beat * 100) / 100 + 1}` : `${b + 1}`;
}
function barLen(tk, si) {
  const bar = M.barTicks(M.meterAt(song, si)), beat = bar / +M.meterAt(song, si).split('/')[0], a = Math.abs(tk);
  return a % bar === 0 ? `${a / bar} bar${a / bar > 1 ? 's' : ''}` : a % beat === 0 ? `${a / beat} beat${a / beat > 1 ? 's' : ''}` : `${a} ticks`;
}

// A track's row on the timeline: its name and sound (click: open it in the editor; the sound: choose
// another), Arm, Mute and Solo.
function tlRowHTML(ti) {
  const t = song.tracks[ti], muted = !M.audible(song, ti);
  const missing = t.out !== M.COMPUTER && !outputs().some(p => p.name === t.out);
  const snd = t.out === M.COMPUTER ? (t.inst ? t.inst.name : `${t.voice} (test voice)`)
    : isXLOut(t.out) ? (t.sound?.name || 'XL: no sound kept') : `${t.out}${missing ? ' (not connected)' : ''} · ch ${t.ch}${t.program != null ? ` · program ${t.program + 1}` : ''}`;
  return `<div class="tl-label tl-track${sel.t === ti ? ' sel' : ''}${muted ? ' muted' : ''}${armed === ti ? ' armed' : ''}">
    <span class="tl-id"><button class="tl-nm" data-act="tl-track" data-t="${ti}" title="Open ${esc(t.name)} in the editor"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}</button>
      <button class="tl-snd${missing ? ' missing' : ''}" data-act="tl-sound" data-t="${ti}" data-tsound="${ti}" title="${esc(t.name)} plays ${esc(snd)}. Click to choose another sound">${esc(snd)}</button></span>
    <span class="ms">
      <button data-act="tl-arm" data-t="${ti}" class="${armed === ti ? 'arm-on' : ''}" title="${armed === ti ? 'Armed: notes you play go into this track. Click to disarm.' : 'Arm: notes you play on your keyboard go into this track (steps when stopped, the note pool when latched, takes of each section while playing)'}">${icon('arm')}</button>
      <button data-act="tl-mute" data-t="${ti}" class="${t.mute ? 'm-on' : ''}" title="Mute: silence this track">M</button>
      <button data-act="tl-solo" data-t="${ti}" class="${t.solo ? 's-on' : ''}" title="Solo: hear only soloed tracks">S</button>
    </span></div>`;
}

// The notes a track plays in a section, drawn small in its box: the pattern repeated across the
// section (and the fill in its last bar). Drums one row per drum, other tracks by pitch.
function cellNotesSVG(ti, si) {
  const t = song.tracks[ti], x = song.song[si], bar = M.barTicks(M.meterAt(song, si)), len = x.bars * bar;
  const f = x.fill?.[ti] && t.patterns[x.fill[ti]], body = f ? len - bar : len, parts = [];
  const draw = (pat, from, to, base = from) => {
    const span = pat && M.spanOf(pat, M.RATES[t.rate]);
    if (!span || !pat.length) return;
    const st = span / pat.length;
    const notes = t.mode === 'pool' ? pat.steps.filter(s => s.i < pat.length).map(s => ({ i: s.i, len: s.len || 1, note: null, off: s.off }))
      : M.rollNotes(pat);
    for (let k = base + Math.floor((from - base) / span) * span; k < to && parts.length < 3000; k += span) {
      for (const n of notes) {
        const a = k + (n.i + (n.off || 0)) * st;
        if (a >= to || a < from) continue;
        parts.push({ a, w: Math.max(st * 0.5, Math.min(n.len * st - st * 0.15, to - a)), note: n.note });
      }
    }
  };
  const c = x.play[ti] ? M.clipOf(x, ti, len) : null;
  draw(x.play[ti] && t.patterns[x.play[ti]], c ? c.from : 0, Math.min(body, c ? c.to : len), c ? c.shift : 0);
  if (f) draw(f, body, len);
  if (!parts.length) return '';
  const pitched = parts.filter(q => q.note !== null).map(q => q.note);
  let y, h;
  if (isDrums(t)) {
    const rows = [...new Set(pitched)].sort((a, b) => a - b), rh = 88 / Math.max(rows.length, 4);
    h = Math.min(18, rh * 0.85);
    y = n => 94 - (rows.indexOf(n) + 1) * rh;
  } else {
    let lo = Math.min(...pitched), hi = Math.max(...pitched);
    if (hi - lo < 12) { const mid = (lo + hi) / 2; lo = mid - 6; hi = mid + 6; }
    h = 14;
    y = n => (n === null ? 43 : 4 + (hi - n) / (hi - lo) * 78);
  }
  const r = v => Math.round(v * 10) / 10;
  return `<svg class="tl-notes" viewBox="0 0 ${len} 100" preserveAspectRatio="none" aria-hidden="true">${parts.map(q => `<rect x="${r(q.a)}" y="${r(y(q.note))}" width="${r(q.w)}" height="${h}"/>`).join('')}</svg>`;
}

// The editor's heading: which track and section it shows, the pattern the section plays (a menu,
// with a new or copied one), where the playhead is in it, and whether other sections play the same
// pattern (Just this section makes it a copy). In Loop patterns mode: the pattern buttons.
let edFill = false; // the editor shows the section's fill (last bar) instead of its pattern
function edWhere() {
  const x = song.song[edSec];
  if (!x) return '';
  return engine.playing && engine.mode === 'song' && live.section === edSec ? `bar ${live.bar + 1} of ${x.bars}` : `${x.bars} bar${x.bars > 1 ? 's' : ''}`;
}
function edMenusHTML(ti) {
  return `<span class="ed-menus">
    <button class="ghost small${edMenu === 'track' ? ' on' : ''}" data-act="ed-menu" data-m="track" aria-haspopup="true" title="This track's name, role, sound, rate and feel">Track ▾</button>
    <button class="ghost small${edMenu === 'pattern' ? ' on' : ''}" data-act="ed-menu" data-m="pattern" aria-haspopup="true" title="Pattern ${views[ti].pat}: length, ideas, copy and paste">Pattern ▾</button>
    ${edMenu === 'track' ? trackMenuHTML(ti) : edMenu === 'pattern' ? patMenuHTML(ti) : ''}</span>`;
}
// Sections other than si that play the same pattern as si for this track (names), or null.
function boxShared(ti, si) {
  const x = song.song[si], p = x?.play[ti];
  if (!p) return null;
  const u = M.patternUses(song, ti, p);
  const others = [...u.sections.filter(k => k !== si).map(secName), ...u.fills.map(k => `${secName(k)} (fill)`)];
  return others.length ? others : null;
}
function edHeadHTML(ti) {
  const t = song.tracks[ti];
  const who = `<span class="dot" style="background:${COLORS[ti]}"></span><b>${esc(t.name)}</b>`;
  const si = edSec, x = song.song[si], p = x.play[ti], fill = x.fill?.[ti];
  const others = boxShared(ti, si);
  const names = M.patternNames(t);
  return `<div class="ed-head">${who}<span class="dim">in</span><b>${esc(secName(si))}</b>
    <label class="field" title="The pattern ${esc(t.name)} plays in ${esc(secName(si))}">plays <select data-act="ed-plays">
      ${options([['', 'silent'], ...names.map(n => [n, `pattern ${n}`]), ['__new', '+ New pattern'], ...(p ? [['__copy', `+ Copy of ${p}`]] : [])], p || '')}</select></label>
    ${fill ? `<span class="seg-btn" title="This section plays another pattern in its last bar"><button data-act="ed-fill" data-f="0" class="${edFill ? '' : 'on'}"${p ? '' : ' disabled'}>${p ? `Pattern ${p}` : 'silent'}</button><button data-act="ed-fill" data-f="1" class="${edFill ? 'on' : ''}">Fill ${fill}</button></span>` : ''}
    ${others && !edFill ? `<button class="ghost small shared" data-act="ed-own" title="Pattern ${p} also plays in ${esc(others.join(', '))}, so changes here change it there too. Click to give ${esc(secName(si))} its own copy">also in ${esc(others.length > 2 ? `${others.length} sections` : others.join(', '))} · make it this section's own</button>` : ''}
    ${lengthHTML(ti)}
    ${isDrums(t) ? '' : `<span class="seg-btn" title="Steps: each step plays the notes written in it. Note pool: the steps are only the rhythm, and each one plays the next note of a set of notes you choose (Order: up, down, up-down, as played, random)">
      <button data-act="mode" data-m="steps" class="${t.mode === 'steps' ? 'on' : ''}">Steps</button><button data-act="mode" data-m="pool" class="${t.mode === 'pool' ? 'on' : ''}">Note pool</button></span>`}
    <span class="ed-where" id="ed-where">${edWhere()}</span>
    <span class="spacer"></span>
    <label class="field" title="While playing, the editor moves to the section that's playing (and turns long patterns' pages)"><input type="checkbox" data-act="ed-follow"${prefs.follow ? ' checked' : ''}> Follow</label>
    ${edMenusHTML(ti)}
  </div>`;
}

// The shown pattern's length, in bars, in the editor's heading (exact steps stay in Pattern ▾).
// Says when the pattern repeats in the section or is longer than it.
function lengthHTML(ti) {
  const t = song.tracks[ti], x = song.song[edSec], p = x && (edFill && x.fill?.[ti] ? x.fill[ti] : x.play[ti]);
  if (!p || !M.hasPattern(t, p)) return '';
  const pat = t.patterns[p], spb = M.stepsPerBar(x.meter || song.meter, M.RATES[t.rate]);
  if (!spb) return '';
  const secBars = x.bars;
  const bars = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, secBars].filter((n, k, a) => a.indexOf(n) === k && n * spb <= M.MAX_STEPS).sort((a, b) => a - b);
  const list = bars.map(n => [n * spb, `${n} bar${n > 1 ? 's' : ''}${n === secBars ? ' (the section)' : ''}`]);
  if (pat.length % spb) list.push([pat.length, `${pat.length} steps`]);
  const patBars = pat.length / spb, note = edFill ? ''
    : patBars < secBars ? `<span class="dim" title="A pattern shorter than its section starts again until the section ends">plays ${Number.isInteger(secBars / patBars) ? `${secBars / patBars}×` : 'again and again'}</span>`
    : patBars > secBars ? `<span class="warn-text" title="The section ends before the pattern does, so its last part isn't heard here. Make the pattern shorter, or the section longer (click its name on the timeline).">longer than the section: only ${secBars} bar${secBars > 1 ? 's' : ''} heard</span>` : '';
  return `<label class="field" title="How long pattern ${p} is (Pattern ▾ has the exact number of steps)">Length <select data-act="len">${options(list, pat.length)}</select></label>${note}`;
}

// The panel's section part: the section picked on the timeline (songSel). Inside #insp-sec, which
// the song's own handlers (onSong) listen to.
function secPanelHTML() {
  const sec = song.song[songSel];
  const barOpts = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].concat(sec.bars).filter((n, k, a) => a.indexOf(n) === k).sort((a, b) => a - b);
  return `<div class="sec-tools">
      <b>Section ${songSel + 1}</b>
      <input data-act="sec-name" maxlength="24" spellcheck="false" placeholder="Name it (Intro, Verse…)" value="${esc(sec.name || '')}">
      <label class="field">Bars <select data-act="bars" data-sec="${songSel}">${barOpts.map(n => `<option ${n === sec.bars ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="field" title="This section's time signature, or the song's">Time <select data-act="sec-meter" data-sec="${songSel}" class="${sec.meter ? 'own' : ''}">
        <option value="">${esc(song.meter)}</option>${M.METERS.filter(m => m !== song.meter).map(m => `<option ${m === sec.meter ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <button class="small" data-act="sec-play" title="Play the song from this section (while playing: go there at the next bar)">▶ Play from here</button>
      <button class="small${loopSec === songSel ? ' on' : ''}" data-act="sec-loop" title="Play this section over and over, e.g. while working on it (⌥L)">⟳ Loop it</button>
      <button class="ghost small" data-act="sec-dup" title="Put a copy of this section after it">Duplicate</button>
      <button class="ghost small" data-act="sec-move" data-d="-1" ${songSel ? '' : 'disabled'} title="Move it earlier">◀</button><button class="ghost small" data-act="sec-move" data-d="1" ${songSel < song.song.length - 1 ? '' : 'disabled'} title="Move it later">▶</button>
      <button class="ghost small" data-act="del-sec" ${song.song.length > 1 ? '' : 'disabled'}>Remove</button>
      <span class="spacer"></span><button class="small" data-act="add-sec" ${song.song.length >= M.MAX_SECTIONS ? 'disabled' : ''} title="Add a section at the end (a copy of the last one)">+ Section</button>
      <div class="sec-fills"><span class="hl" title="The pattern each track plays in this section (click a track's bar on the timeline to step through them)">Plays</span>
        ${song.tracks.map((t, ti) => `<label class="field"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)} <select data-act="sec-play-pat" data-t="${ti}">${options([['', 'silent'], ...M.patternNames(t).map(p => [p, p])], sec.play[ti] || '')}</select></label>`).join('')}</div>
      <div class="sec-fills"><span class="hl" title="A track can play another pattern in this section's last bar, e.g. a drum fill into the next section (also when it's silent in the section)">Fill in the last bar</span>
        ${song.tracks.map((t, ti) => `<label class="field"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)} <select data-act="sec-fill" data-t="${ti}">${options([['', '—'], ...M.patternNames(t).map(p => [p, p])], sec.fill?.[ti] || '')}</select></label>`).join('')}</div>
    </div>`;
}

// One panel beside Arrange for what's selected: a track (its settings, its shown pattern, the open
// step) or a section. `insp` says which; selecting a track or step shows the track, picking a
// section on the timeline shows the section.
let insp = 'track';
const shownHTML = {};
function renderInspector() {
  const sp = $('#insp-sec');
  const showSec = insp === 'section' && song.song[songSel];
  $('#ed-body').hidden = !!showSec;
  sp.hidden = !showSec;
  if (!showSec) return;
  // Keep the cursor in a text box being typed in (redraws happen while playing).
  const a = document.activeElement, focused = sp.contains(a) && a.matches('input[type=text], input:not([type])') ? { act: a.dataset.act, start: a.selectionStart, end: a.selectionEnd } : null;
  // Only when something in it changed: a redraw would close a menu open in it.
  const html = secPanelHTML();
  if (html === shownHTML[sp.id]) return;
  sp.innerHTML = html;
  shownHTML[sp.id] = html;
  if (focused) {
    const input = sp.querySelector(`[data-act="${focused.act}"]`);
    if (input) { input.focus(); input.setSelectionRange(focused.start, focused.end); }
  }
}

// Automation lanes: one row each, a line through its points across the whole song. Click to add a
// point (snapped to a quarter bar; ⇧ for anywhere), drag one to move it, right-click or ⌥-click to
// remove it. The add row picks a track and what to automate.
const AUTO_H = 44;
const autoPick = { ti: 0, target: 'filter', cc: 1 }; // what + Lane adds
const autoName = l => (l.target === 'cc' ? `CC ${l.cc}` : M.AUTO_TARGETS[l.target]);
const autoText = (l, v) => (l.target === 'filter' ? `${Math.round(60 * (20000 / 60) ** v)} Hz` : l.target === 'pan' ? panText(v * 2 - 1)
  : ['level', 'reverb', 'delay'].includes(l.target) ? `${Math.round(v * 100)}%` : String(Math.round(v * 127)));
function autoHTML(total, bw) {
  const w = total * bw, rows = (song.auto || []).map((l, k) => {
    const t = song.tracks[l.ti], y = v => (1 - v) * (AUTO_H - 8) + 4, pts = l.points;
    const line = pts.length ? [[0, pts[0].v], ...pts.map(p => [p.at * bw, p.v]), [w, pts.at(-1).v]].map(([x, v]) => `${x.toFixed(1)},${y(v).toFixed(1)}`).join(' ') : '';
    return `<div class="tl-label auto-label" title="${esc(t.name)}: ${autoName(l)}"><span class="dot" style="background:${COLORS[l.ti]}"></span>${esc(t.name)} · ${autoName(l)}
        <button class="ghost small x" data-act="auto-del" data-k="${k}" title="Remove this lane">✕</button></div>
      <div class="tl-auto" data-k="${k}" style="grid-column:2 / span ${total};--c:${COLORS[l.ti]};height:${AUTO_H}px">
        <svg width="${w}" height="${AUTO_H}"><polyline points="${line}"/></svg>
        ${pts.map((p, j) => `<i class="ap" data-p="${j}" style="left:${p.at * bw}px;top:${y(p.v)}px" title="Bar ${Math.floor(p.at) + 1}${p.at % 1 ? ` + ${Math.round((p.at % 1) * 100)}%` : ''}: ${autoText(l, p.v)}"></i>`).join('')}
        ${pts.length ? '' : '<span class="hint">Click to add a point</span>'}
      </div>`;
  }).join('');
  const hw = ti => song.tracks[ti]?.out !== M.COMPUTER;
  const at = Math.min(song.tracks.length - 1, Math.max(0, autoPick.ti));
  return `${rows}<div class="tl-label">Automation</div><div class="auto-add" style="grid-column:2 / -1">
    <select data-act="auto-ti">${song.tracks.map((t, ti) => `<option value="${ti}" ${ti === at ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
    <select data-act="auto-target">${Object.entries(M.AUTO_TARGETS).filter(([k]) => M.autoTargetOk(song.tracks[at], k)).map(([k, l]) => `<option value="${k}" ${k === autoPick.target ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${hw(at) && autoPick.target === 'cc' ? `<label class="field">CC <input type="number" data-act="auto-cc" min="1" max="119" value="${autoPick.cc}"></label>` : ''}
    <button class="small" data-act="auto-add" ${(song.auto || []).length >= M.MAX_AUTO ? 'disabled' : ''}>+ Lane</button>
    <span class="hint tip">Level rides the track's level; Filter sweeps a low-pass from closed to open; Pan moves it left to right (hardware: CC 7, CC 74, CC 10). Reverb and delay sends are for computer sounds.</span></div>`;
}
// Lights the playing section and moves the playhead (also called on every bar).
function paintSong() {
  const now = engine.playing && engine.mode === 'song' ? live.section : -1;
  // Follow playhead: the editor moves to the section playing.
  if (now >= 0 && prefs.follow && insp === 'track' && now !== edSec && song.song[now]) {
    edSec = now; edFill = false;
    renderTracks();
  }
  const where = document.getElementById('ed-where');
  if (where) where.textContent = edWhere();
  document.querySelectorAll('#song .tl-sec').forEach(e => e.classList.toggle('now', +e.dataset.sec === now));
  const bars = song.song.reduce((n, x) => n + x.bars, 0);
  $('#song-sum').textContent = prefs.songOpen ? '' : `${song.song.length} sections · ${bars} bars`
    + (now >= 0 ? ` · playing ${song.song[now]?.name || `section ${now + 1}`}, bar ${live.bar + 1}/${song.song[now]?.bars}` : '');
  moveHead();
}
function moveHead() {
  const head = document.getElementById('tl-head');
  if (!head) return;
  const on = engine.playing && engine.mode === 'song' && performance.now() >= (live.startAt || 0) && song.song[live.section];
  head.hidden = !on;
  if (!on) return;
  const bw = parseFloat(head.parentElement.style.getPropertyValue('--bw')) || 40;
  const barMs = engine.tickMs * M.barTicks(live.meter || song.meter), into = Math.min(0.999, Math.max(0, (performance.now() - live.barAt) / barMs));
  head.style.left = `${TL_LABEL + (secStarts()[live.section] + live.bar + into) * bw}px`;
}

// Drawing automation: click to add a point and drag it; drag a point to move it; right-click or
// ⌥-click one to remove it. One undo step per gesture.
onSong('pointerdown', e => {
  const lane = e.target.closest('.tl-auto');
  if (!lane || e.button !== 0) return;
  e.preventDefault();
  const l = song.auto[+lane.dataset.k], r = lane.getBoundingClientRect();
  const bw = parseFloat(lane.closest('.timeline').style.getPropertyValue('--bw')) || 40, total = r.width / bw;
  const pos = ev => {
    let at = Math.max(0, Math.min(total, (ev.clientX - r.left) / bw));
    if (!ev.shiftKey) at = Math.round(at * 4) / 4;
    return { at, v: Math.round(Math.max(0, Math.min(1, 1 - (ev.clientY - r.top - 4) / (AUTO_H - 8))) * 1000) / 1000 };
  };
  const hit = e.target.closest('.ap');
  let p = hit && l.points[+hit.dataset.p];
  if (p && e.altKey) { l.points.splice(l.points.indexOf(p), 1); changed(); renderSong(); return; }
  if (!p) { p = pos(e); l.points.push(p); l.points.sort((a, b) => a.at - b.at); renderSong(); }
  const move = ev => { Object.assign(p, pos(ev)); l.points.sort((a, b) => a.at - b.at); renderSong(); };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); changed(); renderSong(); };
  dragUntilUp(move, up);
});
onSong('contextmenu', e => {
  const hit = e.target.closest('.tl-auto .ap');
  if (!hit) return;
  e.preventDefault();
  song.auto[+hit.closest('.tl-auto').dataset.k].points.splice(+hit.dataset.p, 1);
  changed();
  renderSong();
});

// Shows a track in the editor (in the section edSec), with its settings beside it.
function openEditor(ti) {
  const was = insp;
  insp = 'track';
  if (sel.t !== ti) select(ti, 0, sel.open);
  else { if (was !== 'track') renderInspector(); renderTracks(); }
  renderSong();
}

// Play from a section in song mode (while playing: go there at the next bar).
function playFrom(i) {
  if (prefs.mode !== 'song') { prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); }
  if (engine.playing) engine.jumpTo = i;
  else play({ from: i });
}

function renderTracks() {
  postSeqState();
  syncViews();
  $('#tracks').innerHTML = song.tracks[sel.t] ? trackHTML(sel.t) : '';
  paintPlayhead(sel.t);
  timelineSoon();
  $('#add-track').disabled = song.tracks.length >= M.MAX_TRACKS;
  renderMixer(); // names, mutes and tracks added or removed
  renderChords(); // its list of tracks and what each does
  if (insp === 'track') renderInspector();
}

// The timeline shows every track's notes, mutes and arming, so it's redrawn after a track changes
// (once, after the changes in hand; renderSong leaves it alone when nothing in it changed).
let tlTimer = null;
function timelineSoon() { if (!tlTimer) tlTimer = setTimeout(() => { tlTimer = null; renderSong(); }); }

// The editor shows one track (sel.t): any other track only needs its row on the timeline redrawn.
function renderTrack(ti) {
  timelineSoon();
  if (ti !== sel.t) return;
  postSeqState();
  const el = document.getElementById(`trk-${ti}`);
  if (!el) return renderTracks();
  // Keep the cursor in a text box that's being typed in (redraws happen while playing).
  const focused = el.contains(document.activeElement) && document.activeElement.matches('input[type=text], input:not([type])')
    ? { act: document.activeElement.dataset.act, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
  el.outerHTML = trackHTML(ti);
  paintPlayhead(ti);
  if (ti === sel.t && insp === 'track') renderInspector();
  setTimeout(postSeqState); // the top bar's LCD shows the XL's track and the armed one (deduplicated; later, as this can run while the page loads)
  if (focused) {
    const input = document.querySelector(`#trk-${ti} [data-act="${focused.act}"]`);
    if (input && !input.disabled) { input.focus(); input.setSelectionRange(focused.start, focused.end); }
  }
}

function refreshGrid(ti) {
  const el = document.querySelector(`#trk-${ti} .grid-wrap`);
  if (el) { el.innerHTML = gridHTML(ti) + ccHTML(ti); paintPlayhead(ti); }
}

function trackHTML(ti) {
  edSec = Math.max(0, Math.min(edSec, song.song.length - 1)); // sections removed by an undo or the Jam view
  const t = song.tracks[ti], v = views[ti];
  const muted = !M.audible(song, ti), x = song.song[edSec];
  // In Play song mode the editor shows what the section plays (or its fill).
  let silent = false;
  if (x) {
    const fill = x.fill?.[ti], p = edFill && fill ? fill : x.play[ti];
    if (edFill && !fill) edFill = false;
    if (p && M.hasPattern(t, p)) { if (v.pat !== p) { v.pat = p; v.page = 0; v.fitRows = null; if (!v.rows) v.rollTop = null; } } else silent = true;
  }
  return `<section class="track selected${muted ? ' muted' : ''}${armed === ti ? ' armed' : ''}" id="trk-${ti}" data-t="${ti}">
    ${edHeadHTML(ti)}
    ${silent ? `<p class="ed-silent">${esc(t.name)} is silent in ${esc(secName(edSec))}. Choose a pattern in Plays to hear it here (+ New pattern for an empty one).</p>` : `
    ${v.feelOpen ? feelHTML(ti) : ''}
    ${v.ai.open ? aiHTML(ti) : ''}
    ${v.ideas.list.length ? ideasHTML(ti) : ''}
    ${stepOpen(ti) ? editorHTML(ti) : ''}
    <div class="grid-wrap">${gridHTML(ti)}${ccHTML(ti)}</div>
    ${t.mode === 'pool' ? poolHTML(ti) : ''}`}
  </section>`;
}

// A Computer track's sound, from the sound picker: an Ostinato Synth sound (factory or yours) or a
// test voice. Each pick is heard at once; picks while the picker is open are one undo step.
function pickTrackSound(ti, anchor) {
  const t = song.tracks[ti];
  openSoundPicker({
    anchor, title: `Sound for ${t.name}`, instruments: ['synth'], outputs, type: t.inst ? typeOf(t.inst.patch) : undefined,
    current: t.inst ? `inst:${t.inst.name}` : `voice:${t.voice}`,
    isCurrent: e => t.inst && e.name === t.inst.name && JSON.stringify(e.sound.patch) === JSON.stringify(t.inst.patch),
    extra: [{ label: 'Test voices', items: M.VOICES.map(v => ({ key: `voice:${v}`, name: v, note: 'test sound', sound: { kind: 'voice', voice: v } })) }],
    onPick(item) {
      const s = item.sound;
      edit(ti, () => { if (s.kind === 'voice') { t.voice = s.voice; t.inst = null; } else t.inst = M.cleanInst({ name: s.name, patch: s.patch }); }, { coalesce: true });
      synth.wake();
      preview(ti, !t.inst && t.voice === 'Drums' ? 36 : 48);
    },
  });
}

const options = (list, current) => list.map(([value, label]) =>
  `<option value="${esc(value)}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`).join('');

// The editor's two menus (Track ▾ and Pattern ▾ in its heading), drawn inside the track's section
// (data-t), so the tracks' own handlers (onTracks) work on them. One is open at a time (edMenu);
// a click outside, Esc, or any button in it closes it.
let edMenu = null;
function trackMenuHTML(ti) {
  const t = song.tracks[ti], v = views[ti];
  const outs = outputs();
  const outList = [[M.COMPUTER, 'Computer (Ostinato sounds)'], ...outs.map(p => [p.name, portLabel(p)])];
  const missing = t.out !== M.COMPUTER && !outs.some(p => p.name === t.out);
  if (missing) outList.push([t.out, `${t.out} (not connected)`]);
  return `<div class="ed-menu trk-menu" role="menu" aria-label="${esc(t.name)}'s settings">
    <div class="insp-title"><span class="dot" style="background:${COLORS[ti]}"></span><input data-act="name" value="${esc(t.name)}" maxlength="24" spellcheck="false" aria-label="Track name">
      <select class="role-pick" data-act="role" title="What this track is for: Drums gets the drum-lane editor; the role also sets the ideas (🎲, AI, library) and the sounds it's offered">${options(Object.entries(M.ROLES), M.roleOf(t))}</select></div>
    <div class="insp-group"><h4>Sound</h4>
      <label class="field">Out <select data-act="out" class="${missing ? 'missing' : ''}">${options(outList, t.out)}</select></label>
      ${t.out === M.COMPUTER
        ? `<button class="sound-btn-pick" data-act="pick-sound" title="An Ostinato Synth sound, or a simple test voice">${icon('keys')} ${esc(t.inst ? t.inst.name : `${t.voice} (test voice)`)} ▾</button>`
        : `<label class="field">Ch <select data-act="ch">${options(Array.from({ length: 16 }, (_, c) => [c + 1, c + 1]), t.ch)}</select></label>`}
      ${isXLOut(t.out) ? `<button class="ghost sound-btn${liveSound === ti ? ' live' : ''}" data-act="sound" title="${t.sound
          ? 'This track\'s XL sound, sent to the XL when playback starts. Click to send it now and edit it in the microKORG XL editor; your edits there are remembered.'
          : `Remember the sound the microKORG XL editor has now${editorSound ? ` (${esc(editorSound.name)})` : ''}`}">${icon('knob')} ${t.sound ? esc(t.sound.name || 'Sound') : `Use ${editorSound ? `“${esc(editorSound.name)}”` : 'editor sound'}`}</button>
        <button class="ghost small" data-act="snd" title="Try other XL sounds on this track while it plays">Browse</button>`
        : t.out !== M.COMPUTER ? `<label class="field" title="Program Change sent to this instrument when playback starts (and when you change it)">Prog
          <select data-act="prog"><option value="">—</option>${Array.from({ length: 128 }, (_, n) => `<option value="${n}" ${t.program === n ? 'selected' : ''}>${n + 1}</option>`).join('')}</select></label>` : ''}
      ${t.follow && !isDrums(t) && song.chords ? `<span class="badge follow" title="This track follows the chord track (Chords, below)">♪ ${followText(t)}</span>` : ''}
      <span class="hint">Level, pan and effects: Mixer</span>
    </div>
    <div class="insp-group"><h4>Playing</h4>
      <label class="field" title="How long each step is">Rate <select data-act="rate">${options(Object.keys(M.RATES).map(r => [r, r]), t.rate)}</select></label>
      <label class="field${t.feel ? ' fit-on' : ''}" title="Humanise: move notes a little early or late and vary how hard they're played, at random or by drum (e.g. a lazy snare)">Feel <select data-act="feel">
        ${options([['Tight', 'tight'], ...Object.keys(M.FEEL_PRESETS).filter(k => k !== 'Tight').map(k => [k, k.toLowerCase()]), ...(t.feel && !t.feel.preset ? [['__custom', 'custom']] : [])], t.feel ? t.feel.preset || '__custom' : 'Tight')}</select></label>
      <button class="ghost small" data-act="feel-edit" title="Adjust the feel: timing, velocity, and how early or late each drum plays">${v.feelOpen ? 'Hide feel' : 'Adjust feel…'}</button>
    </div>
    <div class="menu-list"><button data-act="del-track" class="danger">Remove track…</button></div>
  </div>`;
}
// The track's patterns past A-D that nothing plays (+ New pattern and copies leave them behind).
function unusedPatterns(ti) {
  const t = song.tracks[ti];
  return M.patternNames(t).filter(n => !M.PATTERNS.includes(n) && n !== t.pattern && (u => !u.sections.length && !u.fills.length)(M.patternUses(song, ti, n)));
}
function patMenuHTML(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti), shared = boxShared(ti, edSec);
  return `<div class="ed-menu pat-menu" role="menu" aria-label="Pattern ${v.pat}">
    <div class="insp-group"><h4>Pattern ${v.pat}${shared ? ` <span class="dim">(also plays in ${esc(shared.join(', '))})</span>` : ''}</h4>
      <label class="field" title="Any length from 1 to ${M.MAX_STEPS} steps${M.stepsPerBar(song.meter, M.RATES[t.rate]) ? ` (one bar of ${song.meter} = ${M.stepsPerBar(song.meter, M.RATES[t.rate])})` : ''}">Exact length <input type="number" data-act="len" min="1" max="${M.MAX_STEPS}" value="${pat.length}"> steps</label>
      <label class="field${pat.beats ? ' fit-on' : ''}" title="Spread the steps evenly over this many beats instead of one ${t.rate} each: 5 steps in 4 beats plays five against the other tracks' four (a polyrhythm); 3 in 2 is a triplet feel">Fit <select data-act="fit">
        <option value="">off</option>${Array.from({ length: 16 }, (_, k) => k + 1).map(b => `<option value="${b}"${pat.beats === b ? ' selected' : ''}>in ${b} beat${b > 1 ? 's' : ''}</option>`).join('')}</select></label>
    </div>
    <div class="menu-list">
      <button data-act="dice">${icon('generate')} New idea <small>no AI, again for another</small></button>
      <button data-act="mutate">${icon('mutate')} Variation of this <small>no AI</small></button>
      <button data-act="ai">${icon('ai')} Ask the AI…</button>
      <button data-act="lib">${icon('library')} From the library…</button>
      <button data-act="star">${icon('save')} Save to the library</button>
      <hr>
      <button data-act="copy">Copy pattern <kbd>⌘C</kbd></button>
      <button data-act="paste" ${clipboard ? '' : 'disabled'}>Paste here <kbd>⌘V</kbd></button>
      <button data-act="clear">Clear the notes</button>
      ${unusedPatterns(ti).length ? `<button data-act="pat-prune" title="Patterns past D that no section or fill plays: ${unusedPatterns(ti).join(', ')}">Remove unused patterns (${unusedPatterns(ti).length})</button>` : ''}
      ${M.hasOffsets(pat) ? `<button data-act="quantize" title="Put every step of this pattern back on the grid (clears the timing offsets)">Quantize timing</button>` : ''}
    </div>
  </div>`;
}

// ---- Feel (humanise): a panel of sliders for the track's feel (model.js cleanFeel/feelNote) ----

function feelHTML(ti) {
  const t = song.tracks[ti], f = t.feel || { time: 0, vel: 0, shift: 0, push: {} };
  const row = (key, label, min, max, v, help, unit = 'ms') => `<label class="field feel-row" title="${esc(help)}">${label}
    <input type="range" data-act="feel-set" data-k="${key}" min="${min}" max="${max}" value="${v}"><span class="val">${v > 0 && min < 0 ? '+' : ''}${v}${unit ? ` ${unit}` : ''}</span></label>`;
  const drums = isDrums(t) ? lanesOf(ti) : [];
  return `<div class="ai-panel feel-panel">
    <div class="ai-row"><span class="ai-mark">Feel</span><span class="hint tip">Notes are moved and varied as they play; the pattern itself doesn't change. + is late, − is early.</span>
      <span class="spacer"></span><button class="ghost small x" data-act="feel-edit" title="Close">✕</button></div>
    <div class="ai-row feel-rows">
      ${row('time', 'Timing', 0, 40, f.time, 'Each note up to this much early or late, at random')}
      ${row('vel', 'Velocity', 0, 40, f.vel, 'Each note up to this much softer or harder, at random', '')}
      ${row('shift', 'Whole track', -60, 60, f.shift, 'Every note of this track this much early (−) or late (+): behind or ahead of the beat')}
    </div>
    ${drums.length ? `<div class="ai-row feel-rows">${drums.map(n => row(`push:${n}`, esc(laneName(ti, n)), -60, 60, f.push[n] || 0, `${laneName(ti, n)} always this much early (−) or late (+): a lazy snare, pushed hats…`)).join('')}</div>` : ''}
  </div>`;
}
function setFeel(ti, key, value) {
  const t = song.tracks[ti], f = t.feel ? { ...t.feel, push: { ...t.feel.push } } : { time: 0, vel: 0, shift: 0, push: {} };
  delete f.preset; // changed by hand: "custom"
  if (key.startsWith('push:')) f.push[key.slice(5)] = value; else f[key] = value;
  t.feel = M.cleanFeel(f);
}

// ---- Sound browser: try XL sounds on a track while it plays ----
// Clicking a sound sends it straight to the XL (nothing is saved); Use keeps it for the track;
// closing the browser puts the track's own sound back.

const newSnd = () => ({ open: false, trying: null });
// The sound library of a track's device (its sound types, bank names...).
const libOf = ti => deviceOf(song.tracks[ti].out)?.sounds || { ROLE_TYPES: {}, bankLabel: b => b, MY_BANK: '', load: async () => [] };

// An XL track's sound, from the picker: each click sends that sound to the track's XL (so it's heard
// with the song) without keeping it; Use keeps it, Back or closing puts the track's own sound back.
function openSounds(ti, from = 'snd') {
  const t = song.tracks[ti], v = views[ti];
  let tried = null;
  v.snd.open = true;
  renderTrack(ti);
  const suits = libOf(ti).ROLE_TYPES[M.roleOf(t)]?.[0];
  openSoundPicker({
    anchor: document.querySelector(`#trk-${ti} [data-act="${from}"]`) || document.querySelector(`#song [data-tsound="${ti}"]`), // drawn again by renderTrack
    title: `XL sounds for ${t.name}`, instruments: [deviceOf(t.out)?.id || 'xl'], outputs,
    type: suits ? commonType(suits) : undefined, isCurrent: e => !!t.sound && e.name === t.sound.name?.trim(),
    onPick(x) { tried = x; trySound(ti, x.sound); },
    foot: () => `${tried ? `<span>Trying <b>${esc(tried.name)}</b></span>
        <button class="accent small" data-foot="use">Use for ${esc(t.name)}</button>
        <button class="ghost small" data-foot="back">Back to ${esc(t.sound?.name || 'the track\'s sound')}</button>` : ''}
      <span class="hint">${!sysexOk ? 'SysEx is blocked, so sounds can\'t be sent to the XL. ' : ''}A click plays it on the XL${engine.playing ? '' : ' (press Play to hear it with the song)'}. Nothing changes until you click Use.</span>`,
    onFoot(what) {
      if (what === 'back') { endTrying(ti); tried = null; refreshPicker(); return; }
      if (what !== 'use' || !tried) return;
      t.sound = { name: tried.name.trim(), data: [...tried.sound.data] };
      v.snd.trying = null;
      closeSoundPicker();
      changed();
      sendSound(ti); // also shows it in the microKORG XL editor, where edits are kept for this track
      toast(`${t.name} now uses ${t.sound.name}.`, 'ok');
    },
    onClose() { endTrying(ti); v.snd.open = false; renderTrack(ti); },
  });
}

// Sends sound data to a track's XL without keeping it.
function trySound(ti, x) {
  sendDeviceSound(song.tracks[ti], x.data);
  views[ti].snd.trying = x.name;
}

// Puts the track's own sound back on the XL (closing the browser, or Back).
function endTrying(ti) {
  const f = views[ti].snd;
  if (!f.trying) return;
  f.trying = null;
  if (song.tracks[ti].sound) sendSound(ti, { show: false });
}

// ---- Controller lanes: a MIDI Control Change value per step, e.g. a filter sweep ----

// Common controller names. The XL's knobs send whatever its Global settings assign, so Learn
// (turn a knob on the synth) is the sure way to find one.
const CC_NAMES = { 1: 'Mod wheel', 2: 'Breath', 5: 'Portamento time', 7: 'Volume', 10: 'Pan', 11: 'Expression',
  71: 'Resonance', 72: 'Release', 73: 'Attack', 74: 'Cutoff', 75: 'Decay', 76: 'Vibrato rate', 77: 'Vibrato depth' };
const ccName = n => CC_NAMES[n] ? `CC ${n} · ${CC_NAMES[n]}` : `CC ${n}`;
const CC_LIST = [...Object.keys(CC_NAMES).map(Number), ...Array.from({ length: 120 }, (_, n) => n).filter(n => !CC_NAMES[n] && n !== 64 && n !== 0 && n !== 32)];
let learning = null; // { ti, l }: the lane waiting for a knob to be turned

function ccHTML(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti), lanes = pat.cc || [];
  const PS = pageSize(ti), start = v.page * PS, drums = isDrums(t);
  const cols = drums ? `76px repeat(${PS}, minmax(${PS > 16 ? 12 : 20}px, 1fr))` : `repeat(${PS}, minmax(${PS > 16 ? 18 : 30}px, 1fr))`;
  const rows = lanes.map((lane, l) => {
    const cells = Array.from({ length: PS }, (_, k) => {
      const i = start + k, set = lane.steps.find(x => x.i === i), shown = set ? set.v : lane.glide ? M.laneValue(lane, i, pat.length) : null;
      const cls = `cc-cell${i % 4 === 0 ? ' beat' : ''}${i >= pat.length ? ' beyond' : ''}${set ? ' set' : ''}`;
      return `<div class="${cls}" data-act="cc-cell" data-l="${l}" data-s="${i}" title="Step ${i + 1}${shown !== null ? `: ${shown}` : ''}">${
        shown !== null ? `<i style="height:${Math.round(shown / 127 * 100)}%"></i>` : ''}</div>`;
    }).join('');
    const isLearning = learning?.ti === ti && learning.l === l;
    return `<div class="cc-head">
        <select data-act="cc-num" data-l="${l}" title="Which controller this lane sends">${options(CC_LIST.map(n => [n, ccName(n)]), lane.cc)}</select>
        <button class="small ${isLearning ? 'on' : 'ghost'}" data-act="cc-learn" data-l="${l}" title="Turn a knob on your keyboard to use the controller it sends">${isLearning ? 'Turn a knob…' : 'Learn'}</button>
        <label class="field" title="Move smoothly from each value you set to the next, instead of jumping"><input type="checkbox" data-act="cc-glide" data-l="${l}" ${lane.glide ? 'checked' : ''}> Glide</label>
        <button class="ghost small" data-act="cc-del" data-l="${l}" title="Remove this lane">✕</button>
      </div>
      <div class="cc-row" style="grid-template-columns:${cols}">${drums ? '<div></div>' : ''}${cells}</div>`;
  }).join('');
  const room = lanes.length < M.MAX_CC_LANES;
  if (!lanes.length && sel.t !== ti) return '';
  return `<div class="cc-lanes">${rows}
    <div class="cc-tools">
      ${room ? `<button class="ghost small" data-act="cc-add" title="Send a MIDI controller (e.g. filter cutoff) from this pattern's steps">+ Controller lane</button>` : ''}
      ${lanes.length ? `<span class="hint tip">Click or drag in a lane to set values (higher = more); ⌥-drag to clear.${t.out === M.COMPUTER
        ? ' Lanes go to MIDI instruments; the computer sound ignores them.' : ''} With Rec on, turning a knob while playing records it.</span>` : ''}
    </div>
  </div>`;
}

// Sets or clears one lane value from a pointer position in a cell.
function setCC(ti, l, cell, y, clear) {
  const lane = viewPattern(ti).cc?.[l], i = +cell.dataset.s;
  if (!lane) return;
  lane.steps = lane.steps.filter(x => x.i !== i);
  if (!clear) {
    const r = cell.getBoundingClientRect();
    lane.steps.push({ i, v: Math.max(0, Math.min(127, Math.round((1 - (y - r.top) / r.height) * 127))) });
    lane.steps.sort((a, b) => a.i - b.i);
  }
}

// Knob turns from MIDI in: Learn picks up the controller; while recording they go into a lane.
let knobTimer = null;
function onCC(cc, value, at) {
  if (cc === 64 || cc === 0 || cc === 32 || cc >= 120) return; // pedal, bank select, channel modes
  if (jv?.knobMessage(cc)) return;
  if (learning) {
    const { ti, l } = learning, pat = viewPattern(ti), lane = pat.cc?.[l];
    learning = null;
    if (lane && !pat.cc.some(x => x !== lane && x.cc === cc)) { lane.cc = cc; changed(); toast(`Lane set to ${ccName(cc)}.`, 'ok'); }
    renderTrack(ti);
    return;
  }
  // A computer track's sound: its panel knob, the knob's macro (Tone, Mood, Shape; core/knobs.js), or a setting the
  // sound learned in the Sound Lab. It changes this song's copy of the sound, heard at once; the
  // song itself is updated a moment after the knob stops (every message would be a lot of work).
  const kt = song.tracks[sel.t];
  if (kt?.out === M.COMPUTER && kt.inst) {
    const list = turnKnob(kt.inst.patch, cc, value, macroForCC, panelForCC);
    if (list) {
      const l = labSynths.get(sel.t);
      if (l) { sendChanges(l.synth, list); l.json = JSON.stringify(kt.inst.patch); }
      clearTimeout(knobTimer);
      knobTimer = setTimeout(() => changed({ coalesce: true }), 200);
      return;
    }
  }
  if (!rec.on || !engine.playing) return;
  const ti = sel.t, t = song.tracks[ti], p = engine.positionAt(ti, at);
  if (!p || engine.tickAt(at) < -M.RATES[t.rate] / 2) return;
  const pat = t.patterns[p.pattern];
  let lane = pat.cc?.find(x => x.cc === cc);
  if (!lane) {
    if ((pat.cc?.length || 0) >= M.MAX_CC_LANES) return;
    lane = { cc, glide: true, steps: [] };
    pat.cc = [...(pat.cc || []), lane];
  }
  const i = Math.round(p.step) % pat.length;
  lane.steps = [...lane.steps.filter(x => x.i !== i), { i, v: value }].sort((a, b) => a.i - b.i);
  changed({ coalesce: 'rec' });
  renderTrack(ti);
}

// ---- Drum tracks: a drum-machine grid (one row per drum) and a kit of pads in the step editor ----

const KIT = [[36, 'Kick'], [37, 'Rim'], [38, 'Snare'], [39, 'Clap'], [41, 'Low tom'], [45, 'Mid tom'], [48, 'High tom'],
  [42, 'Closed hat'], [44, 'Pedal hat'], [46, 'Open hat'], [49, 'Crash'], [51, 'Ride'], [56, 'Cowbell'], [70, 'Shaker'],
  [63, 'Conga'], [60, 'Bongo']];
const KIT_NAME = new Map(KIT);
const KIT_ORDER = KIT.map(([n]) => n);
const kitName = n => KIT_NAME.get(n) || M.drumName(n);
// A lane's name: the pad's own name when the track plays an Ostinato Synth kit (lab/drums.js).
const laneName = (ti, n) => song.tracks[ti]?.inst?.patch?.modules?.find(m => m.pads)?.pads?.[n]?.name || kitName(n);
const isDrums = t => t.mode === 'steps' && M.roleOf(t) === 'drums';

// Rows: the basic kit, every drum the pattern uses, and any the user added.
function lanesOf(ti) {
  const pat = viewPattern(ti), rows = new Set([36, 38, 39, 42, 46, ...(views[ti].lanes || [])]);
  for (const s of pat.steps) if (s.i < pat.length) s.notes.forEach(n => rows.add(n));
  const rank = n => (KIT_ORDER.includes(n) ? KIT_ORDER.indexOf(n) : 1000 + n);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

const LANE_LEN_MAX = 64; // the lane-length menu offers 2 … 64 (polymeter lanes are short)
function lanesHTML(ti) {
  const v = views[ti], pat = viewPattern(ti);
  const PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const at = new Map(pat.steps.map(s => [s.i, s]));
  const cols = Array.from({ length: PS }, (_, k) => start + k);
  const numbers = `<div></div>${cols.map(i => `<div class="lane-num${sel.open && sel.t === ti && sel.i === i ? ' sel' : ''}${i >= pat.length ? ' beyond' : ''}"
    data-act="cell" data-s="${i}" title="Edit step ${i + 1}">${i + 1}</div>`).join('')}`;
  const own = note => (pat.laneLen?.[note] < pat.length ? pat.laneLen[note] : 0);
  const rows = lanesOf(ti).map(note => `<div class="lane-name" data-act="lane-name" data-n="${note}" title="Click to hear it"><span>${esc(laneName(ti, note))}</span>
      <select class="lane-len${own(note) ? ' on' : ''}" data-act="lane-len" data-n="${note}" title="Loop this drum on its own length, so it drifts against the rest (e.g. 7 against 16)">
        <option value="">${pat.length}</option>${Array.from({ length: Math.max(0, Math.min(pat.length, LANE_LEN_MAX + 1) - 2) }, (_, k) => k + 2).concat(own(note) > LANE_LEN_MAX ? [own(note)] : []).reverse().map(n => `<option value="${n}"${own(note) === n ? ' selected' : ''}>${n}</option>`).join('')}</select></div>`
    + cols.map(i => {
      const s = at.get(i), on = !!s && s.notes.includes(note), vel = on ? M.velOf(s, note) : 0;
      const cls = `lane-cell${i % 4 === 0 ? ' beat' : ''}${i >= pat.length || (own(note) && i >= own(note)) ? ' beyond' : ''}${on ? ' on' : ''}${vel >= 110 ? ' accent' : ''}${on && vel < 70 ? ' soft' : ''}${on && s.prob ? ' chance' : ''}`;
      const off = on ? M.offOf(s, note) : 0, pc = Math.round(off * 100);
      const tip = on ? [s.prob && `${s.prob}% chance`, s.rat && `ratchet ×${s.rat}`, pc && `${Math.abs(pc)}% ${pc > 0 ? 'late' : 'early'}`].filter(Boolean).join(', ') : '';
      return `<div class="${cls}${off ? ' shifted' : ''}" data-act="lane" data-n="${note}" data-s="${i}"${off ? ` style="--off:${off}"` : ''}${tip ? ` title="${tip}"` : ''}>${on && s.rat ? s.rat : ''}${offMark(off)}</div>`;
    }).join('')).join('');
  const shown = lanesOf(ti);
  return `${gridBarHTML(ti)}<div class="lanes" style="grid-template-columns:114px repeat(${PS}, minmax(${PS > 16 ? 12 : 20}px, 1fr))">${numbers}${rows}</div>
    <div class="lane-tools">
      <select data-act="lane-add">${options([['', '+ Add a drum…'], ...KIT.filter(([k]) => !shown.includes(k))], '')}</select>
      ${M.hasOffsets(pat) ? `<button class="small" data-act="quantize" title="Put every hit of this pattern back on the grid (clears the timing offsets)">Quantize timing</button>` : ''}
      <span class="hint tip">Click or drag across cells to add or remove hits. ⇧-click a hit for an accent. Click a step number to edit that step (velocity, gate, timing).</span>
    </div>`;
}

// Adds or removes one drum at one step. Steps hold all the drums that hit together.
function setHit(ti, i, note, on) {
  const pat = viewPattern(ti);
  if (i >= pat.length) return;
  const s = M.stepAt(pat, i);
  if (on) {
    if (!s) M.putStep(pat, i, { notes: [note], vel: 100, gate: 30 });
    else if (!s.notes.includes(note)) s.notes = [...s.notes, note].sort((a, b) => a - b);
  } else if (s) {
    s.notes = s.notes.filter(x => x !== note);
    if (!s.notes.length) M.removeStep(pat, i);
  }
}


function gridHTML(ti) {
  if (isDrums(song.tracks[ti])) return lanesHTML(ti);
  if (hasRoll(ti)) return rollHTML(ti); // melodic Steps tracks: always the piano roll (Blocks went, Nov 2026)
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  const PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const cover = M.coverMap(pat);
  let cells = '', blocks = '';
  for (let i = start; i < end; i++) {
    const cls = `cell-bg${i % 4 === 0 ? ' beat' : ''}${i >= pat.length ? ' beyond' : ''}${sel.t === ti && sel.i === i && cover[i] < 0 ? ' sel' : ''}`;
    cells += `<div class="${cls}" style="grid-column:${i - start + 1}" data-act="cell" data-s="${i}"><span class="num">${i + 1}</span></div>`;
  }
  for (let i = start; i < Math.min(end, pat.length); i++) {
    const c = cover[i];
    if (c < 0 || (c !== i && i !== start)) continue; // empty, or drawn by the block it belongs to
    const s = M.stepAt(pat, c);
    const fullEnd = Math.min(c + s.len, pat.length), stop = Math.min(fullEnd, end), span = stop - i;
    const drums = M.roleOf(t) === 'drums';
    const label = t.mode === 'pool' ? '♪' : s.notes.length ? [...new Set(s.notes.map(drums ? M.drumName : M.noteName))].join(span > 1 ? ' ' : '<br>') : '—';
    blocks += `<div class="blk${c !== i ? ' cont' : ''}${span === 1 ? ' single' : ''}${s.prob ? ' chance' : ''}${sel.t === ti && sel.i === c ? ' sel' : ''}"
      style="grid-column:${i - start + 1} / span ${span}" data-act="blk" data-s="${c}">
      <span class="num">${c + 1}${s.len > 1 ? ` · ${s.len} steps` : ''}</span>
      ${s.prob || s.rat ? `<span class="badges">${s.prob ? `${s.prob}%` : ''}${s.prob && s.rat ? ' ' : ''}${s.rat ? `×${s.rat}` : ''}</span>` : ''}
      <span class="note"${s.notes.length > 1 && span === 1 && t.mode !== 'pool' ? ' style="font-size:10px;top:15px"' : ''}>${label}</span>
      <div class="vel" style="height:${Math.round(s.vel / 127 * 24)}px"></div>${c === i ? offMark(s.off || 0, span) : ''}
      ${stop === fullEnd ? `<div class="gate" style="left:${(span - 1) / span * 100}%;width:${s.gate / span}%"></div>
        <div class="handle" title="Drag to hold the note longer or shorter"></div>` : ''}
    </div>`;
  }
  return `${gridBarHTML(ti)}<div class="steps${PS > 16 ? ' dense' : ''}" style="grid-template-columns:repeat(${PS}, minmax(${PS > 16 ? 18 : 30}px, 1fr))">${cells}${blocks}</div>`;
}

// ---- the piano roll (melodic Steps tracks) ----
// The pattern as separate notes (model.js rollNotes / setRollNotes): pitch up the side, steps across.
// Click empty space to add a note (drag to draw its length), drag a note to move it, drag its right
// edge to change its length, right-click or ⌥-click to remove it; the lane below sets velocity.
// With a note selected: ↑ ↓ move it a semitone (⇧ an octave), ← → a step, Delete removes it.
// Rows: the zoom you chose (`v.rows`), else fitted once to the pattern's notes (`v.fitRows`, made
// again when another pattern is shown or Fit is pressed), 25 at least. Row height follows, so the
// roll stays about the same height (ROLL_PX).
const ROLL_MIN = 12, ROLL_MAX = 88, ROLL_PX = 420;
const hasRoll = ti => { const t = song.tracks[ti]; return t.mode === 'steps' && !isDrums(t); };
const rollSpan = ti => { const ns = M.rollNotes(viewPattern(ti)).map(x => x.note); return ns.length ? [Math.min(...ns), Math.max(...ns)] : null; };
function rollRows(ti) {
  const v = views[ti];
  if (v.rows) return v.rows;
  if (!v.fitRows) { const r = rollSpan(ti); v.fitRows = Math.max(25, Math.min(61, r ? r[1] - r[0] + 9 : 25)); }
  return v.fitRows;
}
const rollRowPx = ti => Math.max(6, Math.min(24, Math.round(ROLL_PX / rollRows(ti))));
function rollTop(ti) {
  const v = views[ti], R = rollRows(ti);
  if (v.rollTop === null) {
    const r = rollSpan(ti), mid = r ? Math.round((r[0] + r[1]) / 2) : v.lastNote || 60;
    v.rollTop = Math.max(R - 1, Math.min(127, mid + Math.floor(R / 2)));
  }
  return Math.max(R - 1, v.rollTop);
}
function rollHTML(ti) {
  const v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const R = rollRows(ti), rh = rollRowPx(ti), top = rollTop(ti), bottom = top - R + 1, notes = M.rollNotes(pat);
  const rows = Array.from({ length: R }, (_, k) => top - k), black = m => [1, 3, 6, 8, 10].includes(m % 12);
  const above = notes.filter(x => x.note > top).length, below = notes.filter(x => x.note < bottom).length;
  const pct = x => `${(x / PS) * 100}%`, picked = new Set(picksOf(v).map(noteKey)), isSel = x => picked.has(noteKey(x));
  const shown = notes.filter(x => x.i < end && x.i + x.len > start && x.note <= top && x.note >= bottom);
  const keys = rows.map(m => `<div class="rk${black(m) ? ' b' : ''}${M.inScale(m, song.scale) ? '' : ' out'}" data-act="roll-key" data-n="${m}" title="${M.noteName(m)}: click to hear it">${m % 12 === 0 || !black(m) && m === top ? M.noteName(m) : ''}</div>`).join('');
  const lanes = rows.map((m, k) => `<div class="rrow${black(m) ? ' b' : ''}${M.inScale(m, song.scale) ? '' : ' out'}${m % 12 === 0 ? ' c' : ''}" style="top:${(k / R) * 100}%"></div>`).join('');
  const t = song.tracks[ti], rt = M.RATES[t.rate], perBar = M.stepsPerBar(song.meter, rt) || 0;
  const perBeat = Number.isInteger((song.meter.endsWith('/8') ? 48 : 96) / rt) ? (song.meter.endsWith('/8') ? 48 : 96) / rt : 0;
  const lineOf = i => (perBar && i % perBar === 0 ? ' rbar' : perBeat && i % perBeat === 0 ? ' rbeat' : '');
  // Labels only where there's room: beats while up to 24 are shown, bars every 2nd or 4th when many.
  const beatLabels = perBeat && PS / perBeat <= 24, barEvery = perBar ? (PS / perBar > 32 ? 4 : PS / perBar > 16 ? 2 : 1) : 1;
  const label = i => (lineOf(i) === ' rbar' ? (Math.floor(i / perBar) % barEvery ? '' : Math.floor(i / perBar) + 1) : perBar && beatLabels ? `${Math.floor(i / perBar) + 1}.${Math.floor((i % perBar) / perBeat) + 1}` : '');
  const ruler = Array.from({ length: PS }, (_, k) => start + k).filter(i => lineOf(i) && (lineOf(i) === ' rbar' || beatLabels)).map(i =>
    `<span class="${lineOf(i).trim()}" style="left:${pct(i - start)}">${label(i)}</span>`).join('');
  const cols = Array.from({ length: PS }, (_, k) => start + k).map((i, k) => `<div class="rcol${lineOf(i)}${i >= pat.length ? ' beyond' : ''}${sel.open && sel.t === ti && sel.i === i ? ' cursor' : ''}" data-s="${i}" style="left:${pct(k)};width:${pct(1)}"></div>`).join('');
  const blocks = shown.map(x => {
    const a = Math.max(x.i, start), b = Math.min(x.i + x.len, end, pat.length);
    const gate = pat.steps.find(st => st.i === x.i)?.gate ?? 100;
    return `<div class="rn${isSel(x) ? ' sel' : ''}${x.i < start ? ' cont' : ''}" data-i="${x.i}" data-n="${x.note}" title="${M.noteName(x.note)}, step ${x.i + 1}, ${x.len} step${x.len > 1 ? 's' : ''}, velocity ${x.vel}, gate ${gate}%"
      style="left:${pct(a - start)};width:${pct(b - a)};top:${((top - x.note) / R) * 100}%;height:${100 / R}%;--v:${Math.round(45 + 55 * x.vel / 127)}%">${b - a >= 2 && rh >= 12 && PS <= 64 ? `<span>${M.noteName(x.note)}</span>` : ''}${x.i + x.len <= end ? '<i class="rh"></i>' : ''}</div>`;
  }).join('');
  const vels = notes.filter(x => x.i >= start && x.i < end).sort((a, b) => isSel(a) - isSel(b)).map(x =>
    `<div class="rv${isSel(x) ? ' sel' : ''}" style="left:${pct(x.i - start)};width:${pct(1)};height:${(x.vel / 127) * 100}%"><i></i></div>`).join('');
  return `${gridBarHTML(ti)}<div class="piano-roll${rh < 11 ? ' tight' : ''}" style="--c:${COLORS[ti]};--rh:${rh}px">
    <div class="roll-side"><button class="ghost small" data-act="roll-scroll" data-d="${Math.max(6, Math.round(R / 2))}" title="Show higher notes (or ⌥-scroll over the roll)">▲${above ? ` ${above}` : ''}</button>
      <div class="roll-keys" style="--rows:${R}">${keys}</div>
      <button class="ghost small" data-act="roll-scroll" data-d="-${Math.max(6, Math.round(R / 2))}" title="Show lower notes">▼${below ? ` ${below}` : ''}</button></div>
    <div class="roll-main">
      <div class="roll-ruler" aria-hidden="true">${ruler}</div>
      <div class="roll-grid" style="--rows:${R}">${lanes}${cols}${blocks}</div>
      <div class="roll-vel" title="How hard each note is played (velocity): drag a stem up or down, or drag across to draw several. White ones are selected notes (click a note above to select it, ⇧-click or ⇧-drag a box for several, Esc to let go): with notes selected, only they change; otherwise every note starting at that step does."><span class="rv-label">Velocity${picked.size > 1 ? ` · ${picked.size} selected notes` : picked.size ? ' · selected note' : ''}</span>${vels}</div>
    </div>
  </div>
  <div class="lane-tools"><label class="field" title="How long a new note is when you click (drag to draw it longer)">New notes <select data-act="roll-len">${options([1, 2, 3, 4, 6, 8, 12, 16].map(k => [k, `${k} step${k > 1 ? 's' : ''}`]), v.rollLen)}</select></label>
    ${rollVelHTML(ti, notes)}
    <span class="hint tip">Click to add a note (drag to draw it longer), drag a note to move it, drag its end to change its length, right-click to remove it. ⇧-click notes or ⇧-drag a box to select several, ⌘A all; selected notes move, change and delete together (↑ ↓ ← →, Delete, Velocity, Gate).</span></div>`;
}
// The Velocity and Gate boxes under the roll: for the selected notes, else every note in the pattern
// (blank with their range when they differ), each with Make even (all to their average) when they
// differ. Gate is a step's: how much of its last step a note sounds for.
function rollVelHTML(ti, notes) {
  if (!notes.length) return '';
  const v = views[ti], pat = viewPattern(ti), chosen = pickedIn(v, notes), set = chosen.length ? chosen : notes;
  const who = chosen.length > 1 ? `${chosen.length} selected notes` : chosen.length ? 'selected note' : 'all notes';
  const box = (act, label, vals, help) => {
    const lo = Math.min(...vals), hi = Math.max(...vals), avg = Math.round(vals.reduce((x, y) => x + y, 0) / vals.length), unit = act === 'roll-gate' ? '%' : '';
    return `<label class="field" title="${help}">${label}, ${who} <input type="number" data-act="${act}" min="1" max="${act === 'roll-gate' ? 100 : 127}" value="${lo === hi ? lo : ''}" placeholder="${lo}–${hi}${unit}">${unit}</label>
      ${lo === hi ? '' : `<button class="ghost small" data-act="${act}-even" data-v="${avg}" title="Set them all to ${avg}${unit}, their average">Make even (${avg}${unit})</button>`}`;
  };
  const gateOf = x => pat.steps.find(st => st.i === x.i)?.gate ?? 100;
  return box('roll-vel', 'Velocity', set.map(x => x.vel), 'How hard the notes are played, 1-127: type a number to set them all (select notes to set only those)')
    + box('roll-gate', 'Gate', set.map(gateOf), 'How much of its last step each note sounds for, 1-100%: lower is shorter and more detached (select notes to set only those)');
}
// Sets the velocity, or the gate, of the selected notes, else of every note in the pattern. One undo step.
function setRollVel(ti, vel) {
  vel = Math.max(1, Math.min(127, Math.round(vel)));
  const v = views[ti], pat = viewPattern(ti), notes = M.rollNotes(pat), chosen = pickedIn(v, notes);
  for (const x of chosen.length ? chosen : notes) x.vel = vel;
  M.setRollNotes(pat, notes);
  rollCommit(ti);
}
function setRollGate(ti, gate) {
  gate = Math.max(1, Math.min(100, Math.round(gate)));
  const v = views[ti], pat = viewPattern(ti), chosen = pickedIn(v, M.rollNotes(pat)), at = new Set(chosen.map(x => x.i));
  for (const st of pat.steps) if (st.notes.length && (!chosen.length || at.has(st.i))) st.gate = gate;
  rollCommit(ti);
}
// A finished piano-roll gesture: one undo step, and redraw.
// The piano roll's selection: v.rollPick lists every selected note ({i, note}); v.rollSel is the last
// one picked, whose step the strip above the grid shows. ⇧/⌘-click adds or takes away a note,
// ⇧-drag on an empty spot selects the notes in a box, ⌘A all of them; moving, arrows, Delete, the
// velocity lane and the Velocity and Gate boxes act on all selected notes.
const picksOf = v => (v.rollSel ? (v.rollPick?.length ? v.rollPick : [v.rollSel]) : []); // no rollSel = nothing selected
const noteKey = x => `${x.i}:${x.note}`;
function setPicks(ti, list) {
  const v = views[ti];
  v.rollPick = list.map(x => ({ i: x.i, note: x.note }));
  v.rollSel = v.rollPick.at(-1) || null;
  if (v.rollSel) { sel = { t: ti, i: v.rollSel.i, open: true }; } else sel.open = false;
}
// The selected notes among a list from M.rollNotes.
const pickedIn = (v, notes) => { const k = new Set(picksOf(v).map(noteKey)); return notes.filter(x => k.has(noteKey(x))); };
// Follows a drag until the button comes up. Listening for pointerup alone missed a button let go
// outside this frame (over the top bar, another panel, outside the window): the drag went on, and
// the next time the mouse crossed the piano roll it carried the note along with it (a bass note
// moved seven steps that way). So a move with no button down, a cancelled pointer or the window
// losing focus also ends it.
function dragUntilUp(move, up, kind = 'pointermove') {
  const end = ev => {
    removeEventListener(kind, follow); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('blur', end);
    up(ev);
  };
  const follow = ev => (ev.buttons === 0 ? end(ev) : move(ev));
  addEventListener(kind, follow); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('blur', end);
}
function rollCommit(ti) { changed(); renderTrack(ti); }
onTracks('pointerdown', e => {
  const grid = e.target.closest('.roll-grid');
  if (!grid || e.button !== 0) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), start = v.page * PS, top = rollTop(ti), R = rollRows(ti);
  const r = grid.getBoundingClientRect(), at = ev => ({ col: Math.floor((ev.clientX - r.left) / (r.width / PS)), row: Math.floor((ev.clientY - r.top) / (r.height / R)) });
  const notes = M.rollNotes(pat), el = e.target.closest('.rn'), p0 = at(e), adding = e.shiftKey || e.metaKey || e.ctrlKey;
  let target = el && notes.find(x => x.i === +el.dataset.i && x.note === +el.dataset.n), mode = target ? (e.target.classList.contains('rh') ? 'resize' : 'move') : 'draw';
  if (target && e.altKey) { notes.splice(notes.indexOf(target), 1); M.setRollNotes(pat, notes); v.rollSel = null; rollCommit(ti); return; }
  // ⇧/⌘-click a note: in or out of the selection.
  if (target && adding) {
    const list = picksOf(v).filter(x => noteKey(x) !== noteKey(target));
    setPicks(ti, list.length < picksOf(v).length ? list : [...list, target]);
    if (v.rollSel) preview(ti, target.note);
    renderTrack(ti);
    return;
  }
  // ⇧/⌘-drag on an empty spot: a box; the notes it touches join the selection.
  if (!target && adding) {
    const band = document.createElement('div');
    band.className = 'roll-band';
    grid.append(band);
    const before = picksOf(v);
    let box = null;
    const show = ev => {
      const p = at(ev), c0 = Math.min(p0.col, p.col), c1 = Math.max(p0.col, p.col), r0 = Math.min(p0.row, p.row), r1 = Math.max(p0.row, p.row);
      box = { i0: start + c0, i1: start + c1, hi: top - r0, lo: top - r1 };
      Object.assign(band.style, { left: `${(c0 / PS) * 100}%`, width: `${((c1 - c0 + 1) / PS) * 100}%`, top: `${(r0 / R) * 100}%`, height: `${((r1 - r0 + 1) / R) * 100}%` });
    };
    show(e);
    dragUntilUp(show, () => {
      band.remove();
      const inBox = notes.filter(x => x.i <= box.i1 && x.i + x.len > box.i0 && x.note <= box.hi && x.note >= box.lo);
      const have = new Set(before.map(noteKey));
      setPicks(ti, [...before, ...inBox.filter(x => !have.has(noteKey(x)))]);
      renderTrack(ti);
    });
    return;
  }
  if (!target) {
    const i = start + p0.col, note = top - p0.row;
    if (i >= pat.length || note < 0 || note > 127) return;
    target = { i, note, len: Math.min(v.rollLen, pat.length - i), vel: 100 };
    notes.push(target);
    M.setRollNotes(pat, notes);
  }
  // Pressing a selected note keeps the selection (to move them all); any other note is selected alone.
  const group = mode === 'move' && picksOf(v).length > 1 && picksOf(v).some(x => noteKey(x) === noteKey(target)) ? pickedIn(v, notes) : [target];
  if (group.length > 1) { v.rollPick = [...picksOf(v).filter(x => noteKey(x) !== noteKey(target)), { i: target.i, note: target.note }]; v.rollSel = v.rollPick.at(-1); sel = { t: ti, i: target.i, open: true }; }
  else setPicks(ti, [target]);
  const orig = { ...target }, origs = group.map(x => ({ ...x }));
  let moved = mode === 'draw';
  v.lastNote = target.note;
  preview(ti, target.note);
  refreshGrid(ti);
  const move = ev => {
    const p = at(ev);
    if (mode === 'move') {
      // The whole group moves by the same steps and semitones, held inside the pattern and the keyboard.
      const lo = Math.min(...origs.map(o => o.i)), hi = Math.max(...origs.map(o => o.i)), nlo = Math.min(...origs.map(o => o.note)), nhi = Math.max(...origs.map(o => o.note));
      const di = Math.max(-lo, Math.min(pat.length - 1 - hi, p.col - p0.col)), dn = Math.max(-nlo, Math.min(127 - nhi, p0.row - p.row));
      if (orig.i + di === target.i && orig.note + dn === target.note) return;
      if (orig.note + dn !== target.note) preview(ti, orig.note + dn);
      group.forEach((x, k) => { const o = origs[k]; Object.assign(x, { i: o.i + di, note: o.note + dn, len: Math.min(o.len, pat.length - o.i - di) }); });
      v.rollPick = group.filter(x => x !== target).concat(target).map(x => ({ i: x.i, note: x.note }));
    } else {
      const len = Math.max(1, Math.min(start + p.col - target.i + 1, pat.length - target.i));
      if (len === target.len) return;
      target.len = len;
      v.rollPick = [{ i: target.i, note: target.note }];
    }
    moved = true;
    v.rollSel = { i: target.i, note: target.note };
    sel.i = target.i;
    M.setRollNotes(pat, notes);
    refreshGrid(ti);
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    if (mode !== 'move' && moved) v.rollLen = target.len;
    if (moved) rollCommit(ti); else renderTrack(ti);
  };
  dragUntilUp(move, up);
});
onTracks('contextmenu', e => {
  const el = e.target.closest('.roll-grid .rn');
  if (!el) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, pat = viewPattern(ti);
  M.setRollNotes(pat, M.rollNotes(pat).filter(x => !(x.i === +el.dataset.i && x.note === +el.dataset.n)));
  views[ti].rollSel = null;
  rollCommit(ti);
});
// Velocity: drag over the lane; the notes of the stem nearest the pointer (or just the selected note,
// drawn white) follow it. Stems stand where their notes start, on a step's left edge, so the nearest
// stem is taken, not the step the pointer is over (that picked the stem to the left of the one pointed at).
onTracks('pointerdown', e => {
  const lane = e.target.closest('.roll-vel');
  if (!lane) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), start = v.page * PS, r = lane.getBoundingClientRect();
  const set = ev => {
    const i = start + Math.max(0, Math.min(PS - 1, Math.round((ev.clientX - r.left) / (r.width / PS)))), vel = Math.max(1, Math.min(127, Math.round((1 - (ev.clientY - r.top) / r.height) * 127)));
    const notes = M.rollNotes(pat), here = notes.filter(x => x.i === i), chosen = pickedIn(v, notes);
    // With notes selected only those change; others at that step are left alone.
    const these = chosen.length ? here.filter(x => chosen.includes(x)) : here;
    if (!these.length) return;
    for (const x of these) x.vel = vel;
    M.setRollNotes(pat, notes);
    refreshGrid(ti);
  };
  set(e);
  const up = () => { removeEventListener('pointermove', set); removeEventListener('pointerup', up); rollCommit(ti); };
  dragUntilUp(set, up);
});
onTracks('wheel', e => {
  // Only with ⌥ (move up and down) or ⌘/Ctrl (zoom across; a trackpad pinch comes as Ctrl): a plain
  // scroll over the roll scrolls the page (it used to be caught here).
  const over = (e.altKey || e.metaKey || e.ctrlKey) && e.target.closest('.roll-grid, .roll-keys, .roll-ruler');
  if (!over || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, v = views[ti];
  if (e.metaKey || e.ctrlKey) {
    v.zoomAcc = (v.zoomAcc || 0) + e.deltaY;
    if (Math.abs(v.zoomAcc) < 40) return;
    zoomX(ti, v.zoomAcc < 0 ? 1 : -1);
    v.zoomAcc = 0;
    return;
  }
  v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, rollTop(ti) + (e.deltaY < 0 ? 2 : -2)));
  refreshGrid(ti);
}, { passive: false });
onTracks('change', e => {
  if (e.target.dataset.act === 'roll-vel') { const n = +e.target.value; if (e.target.value !== '' && n >= 1) setRollVel(+trackEl(e).dataset.t, n); return; }
  if (e.target.dataset.act === 'roll-gate') { const n = +e.target.value; if (e.target.value !== '' && n >= 1) setRollGate(+trackEl(e).dataset.t, n); return; }
  if (e.target.dataset.act !== 'roll-len') return;
  views[+trackEl(e).dataset.t].rollLen = +e.target.value;
});
// Keys for the selected note in the piano roll. Returns true when it handled the key.
function rollKeys(e, ti) {
  const v = views[ti], pat = viewPattern(ti);
  if (!hasRoll(ti) || !v.rollSel) return false;
  const notes = M.rollNotes(pat), group = pickedIn(v, notes), x = group.find(n => n.i === v.rollSel.i && n.note === v.rollSel.note) || group.at(-1);
  if (!x) return false;
  const d = { ArrowUp: [0, e.shiftKey ? 12 : 1], ArrowDown: [0, e.shiftKey ? -12 : -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  if (e.key === 'Delete' || e.key === 'Backspace') { for (const n of group) notes.splice(notes.indexOf(n), 1); v.rollSel = null; }
  else if (e.key === 'Escape') { v.rollSel = null; sel.open = false; renderTrack(ti); return true; }
  else if (d) {
    // The selected notes move together, unless one would leave the pattern or the keyboard.
    if (group.some(n => n.i + d[0] < 0 || n.i + d[0] >= pat.length || n.note + d[1] < 0 || n.note + d[1] > 127)) return true;
    for (const n of group) Object.assign(n, { i: n.i + d[0], note: n.note + d[1], len: Math.min(n.len, pat.length - n.i - d[0]) });
    v.rollPick = group.filter(n => n !== x).concat(x).map(n => ({ i: n.i, note: n.note }));
    v.rollSel = { i: x.i, note: x.note };
    sel.i = x.i;
    if (d[1]) preview(ti, x.note);
    if (x.note > rollTop(ti) || x.note < rollTop(ti) - rollRows(ti) + 1) v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, x.note + Math.floor(rollRows(ti) / 4)));
    if (x.i < v.page * pageSize(ti) || x.i >= (v.page + 1) * pageSize(ti)) v.page = Math.floor(x.i / pageSize(ti));
  } else return false;
  e.preventDefault();
  M.setRollNotes(pat, notes);
  changed({ coalesce: true });
  renderTrack(ti);
  return true;
}

function keyboardHTML(ti, isOn, act) {
  const v = views[ti], keys = [];
  let white = 0;
  for (let n = v.kbdLow; n <= v.kbdLow + 36; n++) {
    const black = [1, 3, 6, 8, 10].includes(n % 12);
    const cls = `${black ? 'b' : 'w'}${isOn(n) ? ' on' : ''}${M.inScale(n, song.scale) ? '' : ' out'}`;
    if (black) keys.push(`<div class="${cls}" data-act="${act}" data-n="${n}" style="left:${white * 18 - 6}px" title="${M.noteName(n)}"></div>`);
    else { keys.push(`<div class="${cls}" data-act="${act}" data-n="${n}" title="${M.noteName(n)}">${n % 12 === 0 ? `<span class="lbl">${M.noteName(n)}</span>` : ''}</div>`); white++; }
  }
  return `<div class="kbd-row">
    <div class="oct"><button class="small" data-act="oct" data-d="12">Oct +</button><button class="small" data-act="oct" data-d="-12">Oct −</button></div>
    <div class="kbd">${keys.join('')}</div>
    <span class="hint">${act === 'pool-key' ? 'Click keys to choose the pool notes,<br>or play them on your keyboard.' : ''}</span>
  </div>`;
}

// A step's timing offset as text: "12% late", "8% early", "on grid" (+ "per drum" when notes differ).
function offText(s) {
  const pc = Math.round((s.off || 0) * 100);
  return `${pc > 0 ? `${pc}% late` : pc < 0 ? `${-pc}% early` : 'on grid'}${s.no ? ' · own per note' : ''}`;
}
// A small mark inside a cell showing where its hit falls off the grid (nothing when on it).
function offMark(off, span = 1) { return off ? `<i class="off-mark" style="--off:${off};--span:${span}" aria-hidden="true"></i>` : ''; }

// The step strip above the grid: the step you picked (a drum step's number, a note in the piano roll,
// a step of a note pool), only while one is picked; Esc or ✕ closes it. Notes themselves are placed in
// the grid (the piano roll, the drum lanes) and the pool's keyboard, so it has no keyboard of its own.
const stepOpen = ti => sel.open && sel.t === ti && (!hasRoll(ti) || !!views[ti].rollSel);
function editorHTML(ti) {
  const t = song.tracks[ti], pat = viewPattern(ti), s = M.stepAt(pat, sel.i), pool = t.mode === 'pool', drums = isDrums(t), roll = hasRoll(ti);
  const what = s && !pool ? s.notes.map(n => (drums ? laneName(ti, n) : M.noteName(n))).join(' ') : '';
  const all = roll && s?.notes.length > 1 ? ` title="These apply to every note starting on this step (${esc(what)})"` : '';
  return `<div class="editor step-strip">
    <span class="title">Step ${sel.i + 1}</span>${what ? `<span class="hint">${esc(what)}</span>` : ''}
    ${pool ? `<label class="field"><input type="checkbox" data-act="e-on" ${s ? 'checked' : ''}> On</label>` : ''}
    ${s ? `
      ${pool ? `<label class="field" title="How many steps the note is held across">Hold <input type="number" data-act="e-len" min="1" max="${M.maxLen(pat, sel.i)}" value="${s.len}"> steps</label>` : ''}
      ${roll ? '' : `<label class="field">Velocity <input type="range" data-act="e-vel" min="1" max="127" value="${s.vel}"> <span class="e-vel">${s.vel}</span></label>`}
      ${drums ? '' : `<label class="field"${all} title="How much of its last step the note sounds for">Gate <input type="range" data-act="e-gate" min="1" max="100" value="${s.gate}"> <span class="e-gate">${s.gate}%</span></label>`}
      <label class="field"${all || ' title="How often this step plays: below 100%, it\'s left out at random"'}>Chance <select data-act="e-prob">${options(M.PROBS.map(p => [p, `${p}%`]), s.prob || 100)}</select></label>
      <label class="field"${all || ' title="Repeat the note this many times across its length (a roll or stutter)"'}>Ratchet <select data-act="e-rat">${options([[1, 'off'], [2, '×2'], [3, '×3'], [4, '×4'], [5, '×5'], [6, '×6'], [8, '×8']], s.rat || 1)}</select></label>
      <label class="field" title="Play this step a little early or late (% of a step), on top of swing: a groove's feel. Double-click to put it back on the grid.">Timing <input type="range" class="e-off-range" data-act="e-off" min="-50" max="50" step="1" value="${Math.round((s.off || 0) * 100)}"> <span class="e-off">${offText(s)}</span></label>`
    : `<span class="hint">Empty step. ${pool ? 'Tick On (or click the step) to make it fire.' : 'Click in a drum\'s row to add a hit.'}</span>`}
    <button class="ghost small x" data-act="e-close" title="Close the step (Esc)">✕</button>
  </div>`;
}

function poolHTML(ti) {
  const t = song.tracks[ti];
  const notes = poolNotes(ti);
  const shown = notes.length ? M.poolOrder(notes, t.pool.order === 'random' ? 'up' : t.pool.order) : [];
  return `<div class="pool">
    <b>Note pool</b>
    <span class="chips">${shown.length ? [...new Set(shown)].map(n => `<span class="chip" data-n="${n}">${M.noteName(n)}</span>`).join('') : '<span class="pool-empty">No notes yet: this track plays nothing</span>'}</span>
    <label class="field">Order <select data-act="p-order">${options(Object.entries(M.ORDERS), t.pool.order)}</select></label>
    <label class="field" title="Keep playing the last notes after you let go"><input type="checkbox" data-act="p-latch" ${t.pool.latch ? 'checked' : ''}> Latch</label>
    <button class="ghost small" data-act="p-clear">Clear</button>
    <span class="hint">${armed === ti
      ? (t.pool.latch ? '<b>Armed:</b> play notes on your keyboard to set the pool (a new chord replaces it; keys added while holding join it).' : 'The pool is the keys you\'re holding (Latch keeps them after you let go).')
      : `<button class="small" data-act="arm" title="Notes you play on your keyboard go into this track">${icon('arm')} Arm</button> to set the pool from your keyboard, or click notes on the keyboard below.`}
      Steps set the rhythm: click a step to turn it on; each one that fires plays the next pool note.</span>
    ${keyboardHTML(ti, n => t.pool.notes.includes(n), 'pool-key')}
  </div>`;
}

// A note-pool track with steps but no notes in its pool plays nothing: say so when playing starts.
function warnEmptyPools() {
  const quiet = song.tracks.map((t, ti) => ti).filter(ti => {
    const t = song.tracks[ti];
    return t.mode === 'pool' && !t.pool.notes.length && M.audible(song, ti)
      && M.patternNames(t).some(n => t.patterns[n].steps.length);
  });
  if (quiet.length) toast(`${quiet.map(ti => song.tracks[ti].name).join(', ')} ${quiet.length > 1 ? 'have' : 'has'} no notes in ${quiet.length > 1 ? 'their' : 'its'} note pool, so ${quiet.length > 1 ? 'they play' : 'it plays'} nothing.`);
}

// Moves the playhead highlight without redrawing.
function paintPlayhead(ti) {
  const el = document.getElementById(`trk-${ti}`);
  if (!el) return;
  el.querySelectorAll('.play, .playing, .cur').forEach(e => e.classList.remove('play', 'playing', 'cur'));
  if (!engine.playing || live.pos[ti] === undefined || live.silent[ti]) return;
  if (live.poolNote[ti] !== undefined) el.querySelector(`.chip[data-n="${live.poolNote[ti]}"]`)?.classList.add('cur');
  if (views[ti].pat !== live.pattern[ti]) return;
  const pos = live.pos[ti], cover = M.coverMap(viewPattern(ti));
  el.querySelectorAll(`.lane-cell[data-s="${pos}"], .lane-num[data-s="${pos}"], .rcol[data-s="${pos}"]`).forEach(c => c.classList.add('play'));
  if (cover[pos] >= 0) el.querySelector(`.blk[data-s="${cover[pos]}"]`)?.classList.add('playing');
  else el.querySelector(`.cell-bg[data-s="${pos}"]`)?.classList.add('play');
}

// ---------------------------------------------------------------------------------------------
// Ideas: patterns offered by 🎲, the AI or the library, to audition before keeping.
//
// Each track has one list. Adding to it plays the new idea at once; clicking a number swaps ideas
// (each swap is an undo step); Original puts back what was there before the first idea; Keep
// clears the list and leaves the pattern as it is; Put in copies the idea to another pattern.

const MAX_IDEAS = 12;
const newIdeas = () => ({ list: [], applied: -1, before: null, target: '' });

// `names`: the patterns these ideas fill. Ideas for the same patterns are added to the list;
// ideas for different ones start a new list.
function addIdeas(ti, names, fresh) {
  const t = song.tracks[ti], id = views[ti].ideas;
  const target = `${names.join()}|${t.mode}`;
  if (id.target === target && id.list.length) {
    const all = [...id.list, ...fresh], drop = Math.max(0, all.length - MAX_IDEAS);
    id.list = all.slice(drop);
    id.applied = id.applied >= drop ? id.applied - drop : -1;
  } else {
    id.list = fresh;
    id.before = { patterns: Object.fromEntries(names.map(n => [n, M.copyPattern(t.patterns[n])])), pool: [...t.pool.notes], rate: t.rate };
    id.applied = -1;
  }
  id.target = target;
  applyIdea(ti, id.list.length - fresh.length);
}

function applyIdea(ti, k) {
  const t = song.tracks[ti], v = views[ti], o = v.ideas.list[k];
  if (!o) return;
  // Lanes, fit and lane lengths come from the pattern as it was before the ideas, not from the idea heard last.
  for (const [name, p] of Object.entries(o.patterns)) t.patterns[name] = keepLanes(v.ideas.before?.patterns[name] || t.patterns[name], M.copyPattern(p));
  if (o.pool?.length && t.mode === 'pool') t.pool.notes = [...o.pool];
  t.rate = o.rate || v.ideas.before.rate;
  const names = Object.keys(o.patterns);
  if (names.length === 1 && v.pat !== names[0]) { v.pat = names[0]; v.page = 0; }
  v.ideas.applied = k;
  changed();
  renderTrack(ti);
}

function originalIdea(ti) {
  const t = song.tracks[ti], id = views[ti].ideas;
  if (!id.before || id.applied < 0) return;
  for (const [name, p] of Object.entries(id.before.patterns)) t.patterns[name] = M.copyPattern(p);
  t.pool.notes = [...id.before.pool];
  t.rate = id.before.rate;
  id.applied = -1;
  changed();
  renderTrack(ti);
}

function keepIdea(ti) {
  views[ti].ideas = newIdeas();
  renderTrack(ti);
}

// Copies the chosen idea into another pattern of this track (so several ideas can be kept).
function putIdea(ti, dest) {
  const t = song.tracks[ti], id = views[ti].ideas, o = id.list[id.applied];
  const src = o && Object.values(o.patterns);
  if (!src || src.length !== 1) return;
  if (dest === '__new') { dest = M.addPattern(t, { copy: src[0] }); if (!dest) return; renderSong(); }
  else t.patterns[dest] = M.copyPattern(src[0]);
  changed();
  renderTrack(ti);
  toast(`Idea ${id.applied + 1} copied to pattern ${dest}. Pick another idea for this pattern, or Keep.`, 'ok');
}

// 🧬: a variation of the pattern on screen, added as an idea (so Original and the other ideas stay).
function isDrumTrack(ti) { return isDrums(song.tracks[ti]); }
function mutateIdea(ti) {
  const t = song.tracks[ti], v = views[ti], name = v.pat, id = v.ideas;
  const from = id.target === `${name}|${t.mode}` && id.applied >= 0 ? `idea ${id.applied + 1}` : 'the pattern';
  const out = mutate(t.patterns[name], { drums: isDrumTrack(ti), scale: song.scale, amount: 0.18 });
  synth.wake();
  addIdeas(ti, [name], [{ summary: `🧬 From ${from}: ${out.what}.`, patterns: { [name]: out.pattern }, pool: null }]);
}
// ⚭: a child of the pattern on screen and another idea (k = -1: the original).
function crossIdea(ti, k) {
  const t = song.tracks[ti], v = views[ti], name = v.pat, id = v.ideas;
  const other = k < 0 ? id.before?.patterns[name] : id.list[k]?.patterns[name];
  if (!other) return;
  const out = cross(t.patterns[name], other, { drums: isDrumTrack(ti) });
  synth.wake();
  addIdeas(ti, [name], [{ summary: `⚭ Idea ${id.applied + 1} × ${k < 0 ? 'the original' : `idea ${k + 1}`}: ${out.what}.`, patterns: { [name]: out.pattern }, pool: null }]);
}

// 🎲: an instant random idea for the pattern on screen (no AI), using the AI panel's role,
// density and register.
function rollDice(ti) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  const role = ai.role === 'auto' ? M.roleOf(t) : ai.role;
  const idea = randomIdea({ role, length: viewPattern(ti).length, scale: song.scale, density: ai.density,
    register: ai.register, pool: t.mode === 'pool', style: ai.style, avoid: v.lastRhythm });
  v.lastRhythm = idea.rhythm; // the next roll won't repeat this rhythm
  synth.wake();
  addIdeas(ti, [v.pat], [{ summary: idea.summary, patterns: { [v.pat]: idea.pattern }, pool: null }]);
}

function ideasHTML(ti) {
  const v = views[ti], id = v.ideas;
  const names = id.target.split('|')[0].split(',');
  const single = names.length === 1;
  const cur = id.list[id.applied];
  return `<div class="ideas">
    <div class="ai-row">
      <span class="field">Ideas for ${single ? `pattern ${names[0]}` : `patterns ${names.join('–')}`}</span>
      <span class="picks">
        <button class="ai-pick${id.applied < 0 ? ' on' : ''}" data-act="idea-original" title="The pattern from before the first idea">Original</button>
        ${id.list.map((o, k) => `<button class="ai-pick${id.applied === k ? ' on' : ''}${o.summary.startsWith('🎲') ? ' dice' : ''}" data-act="idea-pick" data-k="${k}"
          title="${esc(o.summary)}">${k + 1}</button>`).join('')}
      </span>
      <span class="spacer"></span>
      ${single ? `<button class="ghost small" data-act="mutate" title="A variation of what you're hearing: a few hits or notes changed. Pick the ones you like and mutate again.">${icon('mutate')} Mutate</button>
        <label class="field" title="A child of what you're hearing and another idea: ${song.tracks[ti] && isDrumTrack(ti) ? 'each drum from one or the other' : 'half bars from each'}">${icon('cross')} Cross with
        <select data-act="idea-cross"><option value="">…</option>${id.applied >= 0 ? '<option value="-1">Original</option>' : ''}${id.list.map((o, k) => (k === id.applied ? '' : `<option value="${k}">Idea ${k + 1}</option>`)).join('')}</select></label>` : ''}
      ${single ? `<label class="field" title="Copy the idea you're hearing into another pattern of this track">Put in
        <select data-act="idea-put" ${cur ? '' : 'disabled'}><option value="">…</option>${M.patternNames(song.tracks[ti]).filter(p => p !== names[0]).map(p => `<option>${p}</option>`).join('')}${M.patternNames(song.tracks[ti]).length < M.MAX_PATTERNS ? '<option value="__new">+ New pattern</option>' : ''}</select></label>` : ''}
      <button class="accent small" data-act="idea-keep" title="Keep what's in the pattern now and clear this list">✓ Keep</button>
    </div>
    <div class="ai-summary">${cur ? `<b>Idea ${id.applied + 1}:</b> ${esc(cur.summary)}` : 'Hearing the original pattern. Click a number to hear an idea.'}</div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------
// Library: stock patterns (js/seq/stock.js), the user's saved ones (data/my-patterns/ via serve.py)
// and Capture's clips (data/clips/), quantized to the track's step rate when used.

let myPatterns = [], clipItems = [];
async function loadClips() {
  try {
    clipItems = (await storage.list('clips')).filter(c => c.notes?.length).map(c => {
      const pattern = C.takeToPattern(c.notes, M.RATES['1/16'], { meter: c.meter || '4/4' });
      return { ...pattern, id: `clip:${c.file}`, file: c.file, name: c.name, source: 'clip', role: guessClipRole(c.notes), mode: 'steps',
        tags: [c.sound?.name ? `played on ${c.sound.name}` : 'clip'], key: null, bpm: c.bpm, rate: '1/16', clip: c };
    });
  } catch { clipItems = []; }
}
async function loadMine() {
  try {
    myPatterns = (await storage.list('patterns')).map(p => ({
      ...p, ...M.cleanPattern(p), role: M.ROLES[p.role] ? p.role : 'lead', tags: Array.isArray(p.tags) ? p.tags : [],
      key: p.key && M.SCALES[p.key.type] ? p.key : null, rate: M.RATES[p.rate] ? p.rate : '1/16', mode: p.mode === 'pool' ? 'pool' : 'steps',
    }));
  } catch { myPatterns = []; }
}

// The pattern library is the picker (core/picker.js) over patterns and clips. A pick goes into the
// ideas of the pattern on screen, so Original goes back; the picker stays open to try others.
const libPattern = e => (e.kind === 'clip' ? clipItems.find(c => c.file === e.file)
  : e.source === 'mine' ? myPatterns.find(p => p.file === e.file) : STOCK.find(p => p.name === e.name));
function openPatternLibrary(ti, anchor) {
  const t = song.tracks[ti], v = views[ti], pool = t.mode === 'pool';
  openPicker({
    anchor, title: `Patterns for ${t.name}, into pattern ${v.pat}`, kinds: pool ? ['pattern'] : ['pattern', 'clip'], noun: 'patterns', wide: true,
    // A note-pool track takes rhythms; a steps track everything else, and clips with notes.
    where: e => { const p = libPattern(e); return !!p && (pool ? p.mode === 'pool' : p.mode !== 'pool'); },
    side: pool ? 'all' : `type:${M.roleOf(t)}`, typeLabel: 'Roles', typeName: r => M.ROLES[r] || r,
    rowNote: e => { const p = libPattern(e); if (!p) return ''; return [e.kind === 'clip' ? (p.clip.sound?.name ? `played on ${p.clip.sound.name}` : '') : p.tags.join(', '),
      `${p.length} steps`, p.key ? M.scaleLabel(p.key) : '', p.bpm ? `~${p.bpm} BPM` : ''].filter(Boolean).join(' · '); },
    rowExtra: e => { const p = libPattern(e); return p ? miniHTML(p) : ''; },
    rowActions: e => (e.kind === 'pattern' && e.source === 'mine' ? [{ act: 'del', label: '🗑', title: 'Remove from your library' }] : []),
    onRowAction: (act, e) => { if (act === 'del') deleteMine(e.file); },
    onPick: e => { const p = libPattern(e); if (p) useLibrary(ti, p.id); },
    foot: () => `<span class="hint">Each click tries it in pattern ${v.pat} (it joins the ideas, so Original goes back). Notes are moved to the song's key${song.scale ? ` (${M.scaleLabel(song.scale)})` : ''}; clips play as recorded. ★ in the track header saves a pattern here.</span>`,
  });
}

// A thin strip showing where the notes are: dark where one starts, light where it's held.
function miniHTML(p) {
  const cover = M.coverMap(p);
  return `<span class="mini" style="grid-template-columns:repeat(${p.length}, 1fr)">${cover.map((c, i) =>
    `<i class="${c === i ? 'on' : c >= 0 ? 'held' : ''}"></i>`).join('')}</span>`;
}

// Puts a library pattern into the ideas list, moved to the song's key.
function useLibrary(ti, id) {
  const p = [...clipItems, ...myPatterns, ...STOCK].find(x => x.id === id);
  if (!p) return;
  const t = song.tracks[ti], v = views[ti];
  if (p.source === 'clip') {
    // Quantized at the track's own step rate; the notes stay as played.
    const pattern = C.takeToPattern(p.clip.notes, M.RATES[t.rate], { meter: patternMeter(song, ti, v.pat) }); // bars as the song counts them
    synth.wake();
    addIdeas(ti, [v.pat], [{ summary: `🎞 ${p.name} (clip, ${p.clip.bpm} BPM)`, patterns: { [v.pat]: pattern }, pool: null, rate: t.rate }]);
    return;
  }
  const pattern = M.copyPattern(p);
  let note = '';
  if (p.key && song.scale && p.role !== 'drums') {
    const shift = ((song.scale.root - p.key.root) % 12 + 18) % 12 - 6; // nearest way up or down
    const snap = song.scale.type !== p.key.type;
    for (const s of pattern.steps) {
      M.mapNotes(s, n => { const m = Math.max(0, Math.min(127, n + shift)); return snap ? M.snapToScale(m, song.scale) : m; });
    }
    if (shift || snap) note = ` (moved from ${M.scaleLabel(p.key)} to ${M.scaleLabel(song.scale)})`;
  }
  // A rhythm on a steps track gets the track's last-used note so it isn't silent.
  if (t.mode === 'steps' && p.mode === 'pool') pattern.steps.forEach(s => { s.notes = [v.lastNote]; });
  synth.wake();
  addIdeas(ti, [v.pat], [{ summary: `📚 ${p.name}${note}`, patterns: { [v.pat]: pattern }, pool: p.pool || null, rate: p.rate }]);
}

async function starPattern(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  const steps = pat.steps.filter(s => s.i < pat.length);
  if (!steps.length) { toast('This pattern is empty.'); return; }
  const name = (prompt('Save this pattern to your library as:', `${t.name} ${v.pat}`) || '').trim();
  if (!name) return;
  const role = v.ai.role === 'auto' ? M.roleOf(t) : v.ai.role;
  const pattern = { name, role, tags: [song.name].filter(n => n && n !== 'Untitled'), bpm: song.bpm, rate: t.rate, mode: t.mode,
    key: role === 'drums' ? null : song.scale, length: pat.length, steps, ...(t.mode === 'pool' ? { pool: t.pool.notes } : {}),
    ...(pat.beats ? { beats: pat.beats } : {}), ...(pat.laneLen ? { laneLen: pat.laneLen } : {}) };
  try {
    const file = await storage.save('patterns', pattern);
    toast(`★ Saved to your library (${placeOf('patterns', file)})`, 'ok');
    soundChannel?.postMessage({ type: 'patterns-changed' });
    await loadMine();
  } catch (err) {
    toast(`Couldn't save: ${err.message}`, 'err');
  }
}

async function deleteMine(file) {
  const p = myPatterns.find(x => x.file === file);
  if (!p || !confirm(`Remove "${p.name}" from your library?${STATIC ? '' : ' (It\'s moved to data/my-patterns/deleted/.)'}`)) return;
  try { await storage.remove('patterns', file); } catch (err) { toast(`Couldn't remove: ${err.message}`, 'err'); }
  soundChannel?.postMessage({ type: 'patterns-changed' });
  await loadMine();
}

// ---------------------------------------------------------------------------------------------
// AI patterns: Claude writes patterns for one track (serve.py /api/pattern)

let aiAvailable = false, aiProblem = 'Checking the AI provider…';
function checkAiStatus() {
  if (STATIC) { aiProblem = 'The AI isn\'t available in the travel version: it needs the editor\'s server at home.'; return; }
  fetch('api/status').then(r => r.json()).then(j => {
    aiAvailable = !!j.ai;
    aiProblem = j.ai ? '' : `${j.problem} (AI settings are in the microKORG XL editor's AI Designer tab.)`;
    renderTracks();
  }).catch(() => { aiProblem = 'The editor’s server isn’t running.'; });
}
checkAiStatus();

function newAi() {
  return { open: false, message: '', role: 'auto', density: 'medium', register: 'auto', style: 'any', from: 'new', scope: 'one',
    fit: true, n: 2, busy: false, started: 0, error: '', ctrl: null };
}

const AI_EXAMPLES = {
  bass: 'rolling acid bassline', lead: 'catchy 80s synth riff', chords: 'house piano stabs',
  pad: 'slow, dark pad progression', arp: 'driving trance arpeggio', drums: 'four-on-the-floor with offbeat hats',
};

// What the AI sees of a track: its settings and (when asked) its steps.
function trackForAi(t, names, withSteps) {
  return {
    name: t.name, role: M.ROLES[M.roleOf(t)], mode: t.mode === 'pool' ? 'note pool' : 'steps', rate: t.rate,
    sound: t.out === M.COMPUTER ? `computer test sound (${t.voice})` : t.out,
    ...(t.mode === 'pool' ? { pool: t.pool.notes, poolOrder: t.pool.order } : {}),
    patterns: Object.fromEntries(names.map(n => {
      const p = t.patterns[n], shape = { length: p.length, ...(p.beats ? { fittedIntoBeats: p.beats } : {}),
        ...(p.laneLen ? { drumsLoopingOnTheirOwnLength: p.laneLen } : {}) };
      return [n, withSteps ? { ...shape, steps: p.steps.filter(s => s.i < p.length) } : shape];
    })),
  };
}

// The chord track as the AI sees it (tools/pattern_prompt.md says what to do with each).
function chordsForAi(t) {
  const bars = CH.parseProgression(song.chords).bars.length, follows = t.follow && song.chords;
  const ref = CH.referenceRoot(song, song.chords), minor = song.scale && ['minor', 'dorian', 'phrygian', 'harmonic minor', 'minor pentatonic', 'blues'].includes(song.scale.type);
  return {
    progression: song.chords, bars,
    track: !follows ? 'plays as written' : t.mode === 'pool' ? 'plays the chords (its pool notes only set the register)' : t.follow === 'fit' ? 'fits to the chords' : 'moves with the chords',
    ...(follows && t.follow === 'move' && t.mode !== 'pool' ? { writeOver: song.scale ? `${M.NOTE_NAMES[ref]}${minor ? 'm' : ''}` : CH.parseProgression(song.chords).bars.flat().find(Boolean)?.name } : {}),
  };
}

// `surprise`: the AI panel's 🎲. Three varied ideas for the pattern on screen, ignoring the
// description, for when there's no particular idea in mind.
async function generate(ti, { surprise = false } = {}) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  if (ai.busy) return;
  ai.open = true;
  const names = surprise || ai.scope !== 'all' ? [v.pat] : [...M.PATTERNS];
  const from = surprise ? 'new' : ai.from, n = surprise ? 3 : ai.n;
  const listed = v.ideas.target === `${names.join()}|${t.mode}` ? v.ideas.list : [];
  const role = ai.role === 'auto' ? M.roleOf(t) : ai.role;
  const many = names.length > 1;
  const task = [
    from === 'vary' ? `Vary the current pattern${many ? 's' : ''} (shown in the context), keeping ${many ? 'their' : 'its'} identity.`
      : `Write new pattern${many ? 's' : ''} for the track "${t.name}".`,
    `Role: ${M.ROLES[role]}.`, `Density: ${ai.density}.`, `Register: ${ai.register}.`,
    role === 'drums' ? styleTask(ai.style, surprise) : '',
    t.mode === 'pool' ? 'This is a note-pool track: steps set only the rhythm (notes: []); also return the pool notes.' : '',
    many ? 'Fill all four: A main groove, B a variation of A, C a fill or build back to A, D a breakdown.' : '',
    ai.fit && song.tracks.length > 1 ? 'Fit with the other tracks shown.' : '',
    surprise ? 'These are quick ideas to audition: make the options clearly different from each other (rhythmic feel, contour, register or style) while still suiting the role.' : '',
    listed.length ? `Already suggested (do something different from these): ${listed.map(o => o.summary).join(' | ')}` : '',
  ].filter(Boolean).join(' ');
  const context = {
    bpm: song.bpm, swing: `${song.swing}%`,
    scale: song.scale ? M.scaleLabel(song.scale) : 'none set: choose a key that suits',
    timeSignature: song.meter, ...(M.stepsPerBar(song.meter, M.RATES[t.rate]) ? { stepsPerBar: M.stepsPerBar(song.meter, M.RATES[t.rate]) } : {}),
    track: trackForAi(t, names, from === 'vary'),
    ...(song.chords && role !== 'drums' ? { chords: chordsForAi(t) } : {}),
    ...(ai.fit ? { otherTracks: song.tracks.flatMap((o, oi) => oi === ti ? [] : [trackForAi(o, [views[oi].pat], true)]) } : {}),
  };
  Object.assign(ai, { busy: true, error: '', started: performance.now(), ctrl: new AbortController() });
  renderTrack(ti);
  const tick = setInterval(() => {
    const el = document.querySelector(`#trk-${ti} .ai-status`);
    if (el) el.textContent = `Writing… ${Math.round((performance.now() - ai.started) / 1000)}s`;
  }, 500);
  try {
    const r = await fetch('api/pattern', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ai.ctrl.signal,
      body: JSON.stringify({ message: surprise ? '' : ai.message, task, context, patterns: names, options: n, pool: t.mode === 'pool' }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    let out = null, buf = '';
    const reader = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'error') throw new Error(ev.text);
        if (ev.type === 'result') out = ev.output;
      }
    }
    if (!out?.options?.length) throw new Error('No pattern came back.');
    // Each option is checked with the same rules as a loaded song, and must fit the pattern lengths.
    addIdeas(ti, names, out.options.map(o => ({
      summary: `✨ ${String(o.summary || '').slice(0, 300)}`,
      patterns: Object.fromEntries((o.patterns || []).filter(p => names.includes(p.name)).map(p => {
        const length = t.patterns[p.name].length;
        // Per-drum velocities come back as `vels` beside `notes`.
        const steps = (Array.isArray(p.steps) ? p.steps : []).map(x => (Array.isArray(x?.vels) && Array.isArray(x.notes)
          ? { ...x, nv: Object.fromEntries(x.notes.map((n, k) => [n, x.vels[k]]).filter(([, vv]) => vv)) } : x));
        return [p.name, M.cleanPattern({ steps }, { length, onlyBelow: length })];
      })),
      pool: Array.isArray(o.pool) ? o.pool.filter(n => Number.isInteger(n) && n >= 0 && n <= 127).slice(0, 8) : null,
    })));
  } catch (err) {
    if (err.name !== 'AbortError') ai.error = err.message;
  } finally {
    clearInterval(tick);
    Object.assign(ai, { busy: false, ctrl: null });
    renderTrack(ti);
  }
}

// What the AI is told about the drum style chosen in the panel.
function styleTask(id, surprise) {
  const st = styleById(id);
  if (st) return `Style: ${st.name}, in the spirit of ${st.like} (don't copy any record): ${st.about}${st.meter ? ` Meter ${st.meter}.` : ''}`;
  if (id === 'any') return `Style: unconventional rather than stock rock or house: draw on IDM, trip-hop, krautrock, post-rock, footwork, broken beat, Afrobeat or odd meters${surprise ? ', a different one per option' : ''}. Say which in the summary.`;
  return '';
}
const STYLE_OPTIONS = [['any', 'Any unusual style'], ['', 'Basic (rock, house, boom-bap)'], ...STYLES.map(st => [st.id, `${st.name}${st.meter ? ` (${st.meter})` : ''}`])];

function aiHTML(ti) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  const auto = M.roleOf(t), role = ai.role === 'auto' ? auto : ai.role;
  const seg = (key, list) => `<span class="seg-btn">${list.map(([val, label]) =>
    `<button data-act="ai-set" data-key="${key}" data-val="${val}" class="${ai[key] === val ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const off = aiAvailable ? '' : `disabled title="${esc(aiProblem)}"`;
  return `<div class="ai-panel">
    <div class="ai-row">
      <span class="ai-mark">${icon('ai')} AI</span>
      <input class="ai-msg" data-act="ai-msg" value="${esc(ai.message)}" maxlength="400" spellcheck="true"
        placeholder="Describe it, e.g. “${AI_EXAMPLES[role]}”" ${ai.busy ? 'disabled' : ''}>
      ${ai.busy
        ? `<span class="hint ai-status">Writing…</span><button class="ghost" data-act="ai-cancel">Cancel</button>`
        : `<button class="accent" data-act="ai-go" ${off}>Generate</button>
           <button data-act="ai-surprise" ${off || 'title="No idea in mind? Three varied AI ideas for this pattern, ignoring the description"'}>${icon('generate')} Surprise me</button>`}
      <button class="ghost small x" data-act="ai" title="Close">✕</button>
    </div>
    <div class="ai-row">
      <span class="field" title="Set in the track header">For a <b>${esc(M.ROLES[auto])}</b> track</span>
      <span class="field">Density ${seg('density', [['sparse', 'Sparse'], ['medium', 'Medium'], ['busy', 'Busy']])}</span>
      ${role === 'drums' ? `<label class="field" title="${esc(styleById(ai.style) ? `${styleById(ai.style).about} In the spirit of ${styleById(ai.style).like}.` : 'The kind of beat the AI and the 🎲 button make')}">Style <select data-act="ai-style">${options(STYLE_OPTIONS, ai.style)}</select></label>`
        : `<label class="field">Register <select data-act="ai-register">${options([['auto', 'Auto'], ['low', 'Low'], ['mid', 'Mid'], ['high', 'High']], ai.register)}</select></label>`}
      <span class="field">Start from ${seg('from', [['new', 'Scratch'], ['vary', 'Current pattern']])}</span>
      <span class="field">Fill ${seg('scope', [['one', `Pattern ${v.pat}`], ['all', 'A–D']])}</span>
      <label class="field" title="Show the AI the other tracks so this one fits with them"><input type="checkbox" data-act="ai-fit" ${ai.fit ? 'checked' : ''}> Fit other tracks</label>
      <label class="field">Options <select data-act="ai-n">${options([[1, 1], [2, 2], [3, 3]], ai.n)}</select></label>
    </div>
    <div class="hint">The track's role, the density and ${role === 'drums' ? 'style' : 'register'} also shape the instant 🎲 button in the track header.</div>
    ${role === 'drums' ? `<div class="hint tip">Drums use General MIDI note numbers (36 kick, 38 snare, 42 hat…): point this track at a drum machine, usually on channel 10.</div>` : ''}
    ${!aiAvailable ? `<div class="ai-error">${esc(aiProblem)}</div>` : ''}
    ${ai.error ? `<div class="ai-error">${esc(ai.error)}</div>` : ''}
  </div>`;
}


// ---------------------------------------------------------------------------------------------
// The Recorder panel (recorder.html) keeps what you play; it learns the tempo and position from
// us, and asks us to play takes, put them into tracks and record performances (see js/rec/ui.js).

let run = 0; // which playback run notes belong to
let sentAnchor = null, perf = null, stem = null, seqStateTimer = null, lastSeqState = '';

// The end of a recorded run: no new notes, but the last ones ring out for `tail` ms before Stop.
function endRun(run, tail) {
  if (!engine.playing) return;
  engine.halt();
  run.endWall = Date.now();
  run.timer = setTimeout(stop, tail);
}

function postTransport() {
  sentAnchor = engine.anchor;
  const a = engine.anchor;
  soundChannel?.postMessage({ type: 'transport', playing: engine.playing, rec: rec.on, run,
    anchor: a ? { wall: performance.timeOrigin + a.ms, tick: a.tick, bpm: a.bpm } : null });
}
// What the Recorder needs to show its "→ track" buttons; sent when it changes.
function postSeqState(force = false) {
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
let audition = null, auditionLab = null, auditionTempo = 120;
const backingLabs = new Map(), backingFx = new Map(); // backing track index -> LabSynth / FxChain, reused (they can't be disposed)
// Stopping cuts everything at once, including notes already scheduled a little ahead: Lab and test
// sounds are faded out now (with their echoes and reverb); MIDI can't be unscheduled, so All Notes Off goes now and again just
// after the last note that was already on its way.
function stopAudition() {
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
    if (liveSound !== null) { const prev = liveSound; liveSound = null; renderTrack(prev); }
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
      if (liveSound !== null) { const prev = liveSound; liveSound = null; renderTrack(prev); }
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
  if (sound?.kind === 'xl' && r.gave && liveSound === r.ti) liveSound = null;
  // Show where it went.
  sel = { t: r.ti, i: 0, open: true };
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
function openJam(raw, file) {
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
let ownTap = null, ownMonitor = false, ownPeak = 0, ownLevelAt = 0;
function ownAudio() {
  ownTap ||= new Tap(synth.wake(), synth.mixOutput(), { onLevel: p => {
    ownPeak = Math.max(ownPeak, p);
    const now = performance.now();
    if (ownMonitor && now - ownLevelAt > 80) { soundChannel?.postMessage({ type: 'own-level', peak: ownPeak }); ownPeak = 0; ownLevelAt = now; }
  } });
  return ownTap.start().then(() => ownTap);
}
const stamp = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
async function saveOwn(chans, name) {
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

function onRecorderMessage(m) {
  switch (m.type) {
    case 'get-seq-state': postSeqState(true); postTransport(); return true;
    case 'audition-take': auditionTake(m); return true;
    case 'open-jam': openJamFile(m.file); return true; // the Library's Open on a saved jam
    case 'stop-audition': stopAudition(); return true;
    case 'take-to-track': takeToTrack(m); return true;
    case 'open-song': if (m.demo) { load(demoSong(), null); parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin); } else openSongFor(m.file); return true;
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

// ---------------------------------------------------------------------------------------------
// Files to download

function download(bytes, name, type = 'audio/midi') {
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

// ---------------------------------------------------------------------------------------------
// Editing

// Steps ⇄ Note pool keeps what the track plays: a pool not chosen yet starts as the shown pattern's notes;
// back to Steps, steps the pool filled get the notes it played there (model.js writePool). One undo step.
function setMode(ti, mode) {
  const t = song.tracks[ti];
  let said = '';
  edit(ti, () => {
    if (mode === 'pool' && M.poolUnchosen(t.pool.notes) && M.poolFromPattern(viewPattern(ti)).length) {
      t.pool.notes = M.poolFromPattern(viewPattern(ti));
      if (t.pool.notes.length) said = `The pool starts with pattern ${views[ti].pat}'s notes (${t.pool.notes.map(M.noteName).join(' ')}). Each step now plays the next one.`;
    }
    if (mode === 'pool' && !t.pool.notes.length) said = 'The pool is empty, so this track plays nothing yet: Arm it and play notes, or click keys on the keyboard under the steps.';
    if (mode === 'steps') { const n = M.writePool(t); if (n) said = `${n} step${n > 1 ? 's' : ''} got the note the pool played there.`; }
    t.mode = mode;
  });
  if (said) toast(said);
}
// A note-pool track's steps are only rhythm: clicking an empty step turns it on; clicking a step
// that's on selects it (to change its length, velocity…), and clicking it again turns it off.
function poolStep(ti, i, on) {
  const wasSel = sel.t === ti && sel.i === i;
  select(ti, i, sel.open || sel.t !== ti);
  if (!on) edit(ti, () => addNoteAt(ti, i));
  else if (wasSel) edit(ti, () => M.removeStep(viewPattern(ti), i));
}

function select(ti, i, open = true) {
  const prev = sel.t;
  sel = { t: ti, i, open };
  if (insp !== 'track') { insp = 'track'; renderInspector(); }
  if (prev !== ti) { postSeqState(); edFill = false; renderTracks(); } // the editor shows the new track
  else renderTrack(ti);
  // Live switching: the XL plays the selected track's sound.
  const t = song.tracks[ti];
  if (prev !== ti && soundFollowsOn() && t.sound && isXLOut(t.out) && liveSound !== ti) sendSound(ti);
}

function edit(ti, fn, opts) {
  fn();
  changed(opts);
  renderTrack(ti);
}

function addNoteAt(ti, i) {
  const t = song.tracks[ti], v = views[ti];
  M.putStep(viewPattern(ti), i, { notes: t.mode === 'pool' ? [] : [v.lastNote] });
}

const trackEl = e => e.target.closest('[data-t]');

onTracks('click', e => {
  const el = e.target.closest('[data-act]'), tEl = trackEl(e);
  if (!el || !tEl) return;
  const ti = +tEl.dataset.t, t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  const s = M.stepAt(pat, sel.i);
  if (el.dataset.act === 'ed-menu') { edMenu = edMenu === el.dataset.m ? null : el.dataset.m; renderTrack(ti); return; }
  // A button in a menu does its thing and closes the menu (Steps / Note pool stay open to show the change).
  if (edMenu && el.tagName === 'BUTTON' && el.closest('.ed-menu') && el.dataset.act !== 'mode') edMenu = null;
  switch (el.dataset.act) {
    case 'feel-edit': v.feelOpen = !v.feelOpen; renderTrack(ti); break;
    case 'ed-fill': edFill = el.dataset.f === '1'; renderTrack(ti); break;
    case 'ed-own': ownBox(ti, edSec); break;
    case 'pat-prune': {
      const gone = unusedPatterns(ti);
      if (!gone.length) break;
      edit(ti, () => { for (const name of gone) M.removePattern(song, ti, name); });
      renderSong();
      toast(`Removed pattern${gone.length > 1 ? 's' : ''} ${gone.join(', ')}. ⌘Z brings ${gone.length > 1 ? 'them' : 'it'} back.`);
      break;
    }
    case 'copy': copyBox(ti, edSec); break;
    case 'paste': pasteBox(ti, edSec); break;
    case 'clear': clearBox(ti, edSec); break;
    case 'mode': if (t.mode !== el.dataset.m) setMode(ti, el.dataset.m); break;
    case 'roll-key': preview(ti, +el.dataset.n); break;
    case 'roll-vel-even': setRollVel(ti, +el.dataset.v); break;
    case 'roll-gate-even': setRollGate(ti, +el.dataset.v); break;
    case 'roll-scroll': v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, rollTop(ti) + +el.dataset.d)); refreshGrid(ti); break;
    case 'zoom-x': zoomX(ti, +el.dataset.d); break;
    case 'zoom-y': zoomY(ti, +el.dataset.d); break;
    case 'zoom-fit': zoomFit(ti); break;
    case 'mute': edit(ti, () => { t.mute = !t.mute; }); break;
    case 'fx-off': if (t.fx) { edit(ti, () => { if (t.fx.off) delete t.fx.off; else t.fx.off = true; }); renderMixer(); } break;
    case 'arm': toggleArm(ti); break;
    case 'solo': t.solo = !t.solo; changed(); renderTracks(); break;
    case 'del-track': removeTrack(ti); break;
    case 'page': v.page = +el.dataset.pg; renderTrack(ti); break;
    case 'cell': case 'blk':
      if (e.target.classList.contains('handle')) break;
      if (t.mode === 'pool') { poolStep(ti, +el.dataset.s, el.dataset.act === 'blk'); break; }
      select(ti, +el.dataset.s);
      break;
    case 'e-on':
      edit(ti, () => { if (el.checked) addNoteAt(ti, sel.i); else M.removeStep(pat, sel.i); });
      break;
    case 'e-close': sel.open = false; v.rollSel = null; renderTrack(ti); break;
    case 'quantize': {
      let k = 0;
      edit(ti, () => { k = M.quantizeTiming(pat); });
      toast(`${k} step${k === 1 ? '' : 's'} put back on the grid. ⌘Z brings the feel back.`);
      break;
    }
    case 'oct': v.kbdLow = Math.max(0, Math.min(84, v.kbdLow + +el.dataset.d)); renderTrack(ti); break;
    case 'pool-key': {
      const n = +el.dataset.n, has = t.pool.notes.includes(n);
      edit(ti, () => { t.pool.notes = has ? t.pool.notes.filter(x => x !== n) : [...t.pool.notes, n]; });
      if (!has) preview(ti, n);
      break;
    }
    case 'p-clear': edit(ti, () => { t.pool.notes = []; }); break;
    case 'ai':
      v.ai.open = !v.ai.open;
      if (v.ai.open) checkAiStatus(); // the provider may have changed in the microKORG XL editor
      renderTrack(ti);
      if (v.ai.open) document.querySelector(`#trk-${ti} .ai-msg`)?.focus();
      break;
    case 'ai-set': v.ai[el.dataset.key] = el.dataset.val; renderTrack(ti); break;
    case 'ai-go': synth.wake(); generate(ti); break;
    case 'ai-surprise': synth.wake(); generate(ti, { surprise: true }); break;
    case 'dice': rollDice(ti); break;
    case 'mutate': mutateIdea(ti); break;
    case 'lane-name': preview(ti, +el.dataset.n); break;
    case 'sound':
      if (t.sound) {
        sendSound(ti);
        if (top !== self) parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
      } else if (editorSound) {
        t.sound = { ...editorSound };
        liveSound = ti;
        changed();
        renderTracks();
        toast(`${t.name} now uses ${t.sound.name || 'this sound'}. Changes you make in the microKORG XL editor are remembered for this track.`, 'ok');
      } else toast('Open a sound in the microKORG XL editor first.');
      break;
    case 'lib': openPatternLibrary(ti, el); break;
    case 'pick-sound': pickTrackSound(ti, el); break;
    case 'edit-sound': editTrackSound(ti); break;
    case 'snd':
      if (v.snd.open) closeSoundPicker(); else openSounds(ti);
      break;
    case 'lib-use': if (!e.target.closest('[data-act="lib-del"]')) useLibrary(ti, el.dataset.id); break;
    case 'lib-del': deleteMine(el.dataset.file); break;
    case 'star': starPattern(ti); break;
    case 'idea-pick': applyIdea(ti, +el.dataset.k); break;
    case 'idea-original': originalIdea(ti); break;
    case 'idea-keep': keepIdea(ti); break;
    case 'ai-cancel': v.ai.ctrl?.abort(); break;
    case 'cc-add': {
      const used = new Set((pat.cc || []).map(x => x.cc));
      const cc = [74, 71, 1, 11, 7, 10].find(n => !used.has(n)) ?? CC_LIST.find(n => !used.has(n));
      edit(ti, () => { pat.cc = [...(pat.cc || []), { cc, glide: false, steps: [] }]; });
      break;
    }
    case 'cc-del': edit(ti, () => { pat.cc.splice(+el.dataset.l, 1); if (!pat.cc.length) delete pat.cc; }); learning = null; break;
    case 'cc-learn': {
      const l = +el.dataset.l;
      learning = learning?.ti === ti && learning.l === l ? null : { ti, l };
      if (learning && !keysIn()) toast('Choose your keyboard under Setup (top bar) first.');
      renderTrack(ti);
      break;
    }
  }
});

onTracks('keydown', e => {
  if (e.target.dataset.act === 'ai-msg' && e.key === 'Enter') {
    e.preventDefault();
    const ti = +trackEl(e).dataset.t;
    synth.wake();
    generate(ti);
  }
});

function toggleArm(ti) {
  const prev = armed;
  armed = armed === ti ? null : ti;
  if (armed !== null && sel.t !== ti) select(ti, 0, true);
  else { if (armed !== null) sel.open = true; renderTrack(ti); }
  if (prev !== null && prev !== ti && song.tracks[prev]) renderTrack(prev);
  if (armed !== null) toast(`${song.tracks[ti].name} is armed: notes you play go into it.`);
}

onTracks('dblclick', e => {
  // Double-clicking the Timing slider puts the step back on the grid.
  if (e.target.dataset?.act === 'e-off') {
    const ti = +trackEl(e).dataset.t, s = M.stepAt(viewPattern(ti), sel.i);
    if (s && (s.off || s.no)) edit(ti, () => { delete s.off; delete s.no; });
    return;
  }
  // Double-clicking the header (not a control in it) arms or disarms the track.
  const head = e.target.closest('.track-head');
  if (head && !e.target.closest('button, input, select, label, .pats')) { toggleArm(+trackEl(e).dataset.t); return; }
  const el = e.target.closest('[data-act="cell"], [data-act="blk"]'), tEl = trackEl(e);
  if (!el || !tEl || e.target.classList.contains('handle') || el.classList.contains('lane-num')) return;
  const ti = +tEl.dataset.t, i = +el.dataset.s;
  if (song.tracks[ti].mode === 'pool') return; // single clicks turn its steps on and off
  sel = { t: ti, i, open: sel.open || sel.t !== ti };
  edit(ti, () => { if (el.dataset.act === 'cell') addNoteAt(ti, i); else M.removeStep(viewPattern(ti), i); });
  if (el.dataset.act === 'cell' && song.tracks[ti].mode === 'steps') preview(ti, views[ti].lastNote);
});

// Inputs: 'input' for live sliders, 'change' for everything else.
onTracks('input', e => {
  const el = e.target, tEl = trackEl(e);
  if (tEl && el.dataset.act === 'ai-msg') { views[+tEl.dataset.t].ai.message = el.value; return; }
  if (tEl && el.dataset.act === 'vol') {
    const t = song.tracks[+tEl.dataset.t];
    t.vol = +el.value;
    if (t.out !== M.COMPUTER) sendVolume(t);
    changed({ coalesce: true });
    return;
  }
  if (tEl && el.dataset.act === 'feel-set') {
    const ti = +tEl.dataset.t;
    setFeel(ti, el.dataset.k, +el.value);
    const v = +el.value;
    el.parentElement.querySelector('.val').textContent = `${v > 0 && +el.min < 0 ? '+' : ''}${v}${el.dataset.k === 'vel' ? '' : ' ms'}`;
    changed({ coalesce: true });
    const sel = tEl.querySelector('[data-act="feel"]');
    if (sel && !sel.querySelector('[value="__custom"]')) sel.insertAdjacentHTML('beforeend', '<option value="__custom">custom</option>');
    if (sel) sel.value = song.tracks[ti].feel ? '__custom' : 'Tight';
    return;
  }
  if (tEl && el.dataset.act === 'fx-mix') {
    const t = song.tracks[+tEl.dataset.t];
    if (t.fx) { t.fx.mix = +el.value / 100; changed({ coalesce: true }); }
    return;
  }
  if (!tEl || !['e-vel', 'e-gate', 'e-off'].includes(el.dataset.act)) return;
  const ti = +tEl.dataset.t, s = M.stepAt(viewPattern(ti), sel.i);
  if (!s) return;
  if (el.dataset.act === 'e-off') {
    // Sets the whole step's timing (notes' own offsets give way, like velocity's).
    const off = M.cleanOff(+el.value / 100);
    delete s.no;
    if (off) s.off = off; else delete s.off;
    tEl.querySelector('.e-off').textContent = offText(s);
  } else if (el.dataset.act === 'e-vel') { s.vel = +el.value; delete s.nv; tEl.querySelector('.e-vel').textContent = s.vel; }
  else { s.gate = +el.value; tEl.querySelector('.e-gate').textContent = `${s.gate}%`; }
  changed({ coalesce: true });
  refreshGrid(ti);
});

onTracks('change', e => {
  const el = e.target, tEl = trackEl(e);
  if (!tEl || !el.dataset.act || !/^\d+$/.test(tEl.dataset.t)) return; // (the Mixer's menus have their own handlers)
  const ti = +tEl.dataset.t, t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  switch (el.dataset.act) {
    case 'name': t.name = el.value.trim().slice(0, 24) || `Track ${ti + 1}`; changed(); renderSong(); renderTrack(ti); renderChords(); break;
    case 'ed-follow': prefs.follow = el.checked; savePrefs(); break;
    case 'ed-plays': {
      // What the section in the editor plays: a pattern, silence, a new one or a copy.
      const x = song.song[edSec];
      let p = el.value || null;
      if (p === '__new') {
        const unused = n => { const u = M.patternUses(song, ti, n); return !u.sections.length && !u.fills.length && !t.patterns[n].steps.length && !t.patterns[n].loops; };
        p = M.patternNames(t).find(unused) || M.addPattern(t, { length: secSteps(ti) || pat.length });
        if (p && !t.patterns[p].steps.length && secSteps(ti)) t.patterns[p].length = secSteps(ti);
      } else if (p === '__copy') p = M.addPattern(t, { copy: t.patterns[x.play[ti]] });
      if (p === undefined || p === '__new' || p === '__copy') p = null;
      if (el.value && !p) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); renderTrack(ti); break; }
      x.play[ti] = p;
      edFill = false;
      if (p) { v.pat = p; v.page = 0; }
      changed();
      renderTrack(ti);
      break;
    }
    case 'len': edit(ti, () => {
      pat.length = Math.max(1, Math.min(M.MAX_STEPS, Math.round(+el.value) || 1));
      // Notes past the end are kept (hidden), so making a pattern longer again brings them back.
      v.page = Math.min(v.page, pages(ti) - 1);
      if (sel.t === ti) sel.i = Math.min(sel.i, pat.length - 1);
    }); break;
    case 'role': edit(ti, () => { t.role = el.value; }); renderChords(); break;
    case 'feel': if (el.value !== '__custom') edit(ti, () => { const p = M.FEEL_PRESETS[el.value]; t.feel = p ? M.cleanFeel({ ...p, preset: el.value }) : null; }); break;
    case 'fit': edit(ti, () => { if (el.value) pat.beats = +el.value; else delete pat.beats; }); break;
    case 'lane-len': edit(ti, () => {
      const n = +el.dataset.n, ll = { ...pat.laneLen };
      if (el.value) ll[n] = +el.value; else delete ll[n];
      if (Object.keys(ll).length) pat.laneLen = ll; else delete pat.laneLen;
    }); break;
    case 'out': edit(ti, () => { t.out = el.value; }); if (liveSound === ti && !isXLOut(t.out)) liveSound = null; break;
    case 'ch': edit(ti, () => { t.ch = +el.value; }); break;
    case 'fx': edit(ti, () => { t.fx = pickFx(el.value, t.fx); }); renderMixer(); break;
    case 'prog': {
      edit(ti, () => { t.program = el.value === '' ? null : +el.value; });
      const port = outPort(t.out);
      if (port && t.program !== null) send(port, [0xc0 | (t.ch - 1), t.program]); // hear it right away
      break;
    }
    case 'rate': edit(ti, () => { t.rate = el.value; }); break;
    case 'e-len': {
      const s = M.stepAt(pat, sel.i);
      if (s) edit(ti, () => { s.len = Math.max(1, Math.min(M.maxLen(pat, sel.i), Math.round(+el.value) || 1)); });
      break;
    }
    case 'e-prob': case 'e-rat': {
      const s = M.stepAt(pat, sel.i), key = el.dataset.act === 'e-prob' ? 'prob' : 'rat', val = +el.value;
      if (s) edit(ti, () => { if (val === (key === 'prob' ? 100 : 1)) delete s[key]; else s[key] = val; });
      break;
    }
    case 'cc-num': {
      const lane = pat.cc?.[+el.dataset.l], n = +el.value;
      if (!lane) break;
      if (pat.cc.some(x => x !== lane && x.cc === n)) { toast(`This pattern already has a lane for ${ccName(n)}.`); renderTrack(ti); break; }
      edit(ti, () => { lane.cc = n; });
      break;
    }
    case 'cc-glide': { const lane = pat.cc?.[+el.dataset.l]; if (lane) edit(ti, () => { lane.glide = el.checked; }); break; }
    case 'p-order': edit(ti, () => { t.pool.order = el.value; }); break;
    case 'ai-role': v.ai.role = el.value; renderTrack(ti); break;
    case 'ai-register': v.ai.register = el.value; break;
    case 'ai-style': v.ai.style = el.value; renderTrack(ti); break;
    case 'ai-fit': v.ai.fit = el.checked; break;
    case 'ai-n': v.ai.n = +el.value; break;
    case 'idea-put': if (el.value) putIdea(ti, el.value); break;
    case 'idea-cross': if (el.value !== '') crossIdea(ti, +el.value); break;
    case 'lane-add': if (el.value) { v.lanes = [...(v.lanes || []), +el.value]; preview(ti, +el.value); renderTrack(ti); } break;
    case 'p-latch': edit(ti, () => { t.pool.latch = el.checked; }); break;
  }
});

// Drum grid: click or drag along a row to paint hits (or erase, if the first cell was on).
onTracks('pointerdown', e => {
  const cell = e.target.closest('.lane-cell');
  if (!cell) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, note = +cell.dataset.n, i = +cell.dataset.s;
  const s = M.stepAt(viewPattern(ti), i), on = !!s && s.notes.includes(note);
  if (e.shiftKey && on) { // accent (or not) this drum only
    const nv = { ...s.nv, [note]: M.velOf(s, note) >= 110 ? 100 : 120 };
    const next = M.drumStep(i, s.notes.map(n => [n, nv[n] ?? s.vel]));
    delete s.nv;
    Object.assign(s, { vel: next.vel, ...(next.nv ? { nv: next.nv } : {}) });
    changed(); refreshGrid(ti); return;
  }
  setHit(ti, i, note, !on);
  if (!on) preview(ti, note);
  refreshGrid(ti);
  const over = ev => {
    const c = ev.target.closest?.('.lane-cell');
    if (!c || +c.dataset.n !== note || +c.closest('[data-t]').dataset.t !== ti) return;
    const cs = M.stepAt(viewPattern(ti), +c.dataset.s);
    if ((!!cs && cs.notes.includes(note)) === !on) return;
    setHit(ti, +c.dataset.s, note, !on);
    refreshGrid(ti);
  };
  const up = () => {
    removeEventListener('pointerover', over);
    removeEventListener('pointerup', up);
    changed();
    renderTrack(ti);
  };
  dragUntilUp(over, up, 'pointerover');
});

// Controller lanes: click or drag to draw values; ⌥ (Alt) clears.
onTracks('pointerdown', e => {
  const cell = e.target.closest('.cc-cell');
  if (!cell) return;
  e.preventDefault();
  const ti = +trackEl(e).dataset.t, l = +cell.dataset.l, clear = e.altKey;
  setCC(ti, l, cell, e.clientY, clear);
  refreshGrid(ti);
  const move = ev => {
    const c = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.cc-cell');
    if (!c || +c.dataset.l !== l || +c.closest('[data-t]').dataset.t !== ti) return;
    setCC(ti, l, c, ev.clientY, clear);
    refreshGrid(ti);
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    changed();
    renderTrack(ti);
  };
  dragUntilUp(move, up);
});

// Drag a note's right edge to change how long it's held.
onTracks('pointerdown', e => {
  if (!e.target.classList.contains('handle')) return;
  e.preventDefault();
  const blk = e.target.closest('.blk'), ti = +trackEl(e).dataset.t, si = +blk.dataset.s;
  const pat = viewPattern(ti), s = M.stepAt(pat, si), v = views[ti];
  const grid = blk.parentElement.getBoundingClientRect(), PS = pageSize(ti), limit = M.maxLen(pat, si);
  const before = s.len;
  sel = { t: ti, i: si, open: sel.open };
  const move = ev => {
    const col = Math.max(0, Math.min(PS - 1, Math.floor((ev.clientX - grid.left) / (grid.width / PS))));
    const len = Math.max(1, Math.min(v.page * PS + col - si + 1, limit));
    if (len !== s.len) { s.len = len; refreshGrid(ti); }
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    if (s.len !== before) changed();
    renderTrack(ti);
  };
  dragUntilUp(move, up);
});

// Boxes on the timeline: drag an end to crop (the notes stay where they are in time), the middle to
// move the box and its notes; both stay inside the section. Snaps to the Snap menu's grid (⌥ = none);
// one undo step per drag. While the section plays, the engine takes the change at once.
let boxDragged = false;
const SNAPS = { bar: 'bar', beat: 'beat', '1/16': '1/16', off: 'off' };
function snapTicks(si) {
  const m = M.meterAt(song, si), bar = M.barTicks(m);
  return { bar, beat: bar / +m.split('/')[0], '1/16': 24, off: 1 }[prefs.snap || 'beat'] || 1;
}
function clipToEngine(si, ti) {
  const ts = engine.tracks?.[ti];
  if (!engine.playing || engine.mode !== 'song' || engine.section !== si || !ts || engine.secStart === undefined) return;
  const x = song.song[si], p = x.play[ti];
  if (!p || ts.pattern !== p || (ts.clip === null && x.fill?.[ti] && engine.secBar === x.bars - 1)) return;
  const c = M.clipOf(x, ti, x.bars * M.barTicks(M.meterAt(song, si))) || { from: 0, to: Infinity, shift: 0 };
  const moved = (ts.clip?.shift ?? 0) !== c.shift;
  ts.clip = { ...c, at: engine.secStart };
  if (moved) engine.place(song, ti, ts, ts.next, engine.secStart + c.shift);
}
onSong('pointerdown', e => {
  const box = e.button === 0 && e.target.closest('#song .tl-box');
  if (!box) return;
  const cell = box.closest('.tl-cell'), ti = +cell.dataset.t, si = +cell.dataset.sec, x = song.song[si];
  const len = x.bars * M.barTicks(M.meterAt(song, si)), w = cell.getBoundingClientRect().width, tpx = len / w;
  const c0 = M.clipOf(x, ti, len) || { from: 0, to: len, shift: 0 };
  const mode = e.target.closest('.tl-h.l') ? 'l' : e.target.closest('.tl-h.r') ? 'r' : 'move', x0 = e.clientX;
  let dragging = false;
  const move = ev => {
    const dx = ev.clientX - x0;
    if (!dragging && Math.abs(dx) < 4) return;
    dragging = true;
    const unit = ev.altKey ? 1 : snapTicks(si), snap = v => Math.round(v / unit) * unit, d = dx * tpx, min = Math.min(unit, len);
    let c;
    if (mode === 'l') c = { ...c0, from: Math.max(0, Math.min(c0.to - min, snap(c0.from + d))) };
    else if (mode === 'r') c = { ...c0, to: Math.min(len, Math.max(c0.from + min, snap(c0.to + d))) };
    else {
      // Moved past the section's edge, the part outside is cropped off (a box filling its section
      // can still be moved later or earlier).
      const dd = Math.max(min - c0.to, Math.min(len - min - c0.from, snap(d)));
      c = { from: Math.max(0, c0.from + dd), to: Math.min(len, c0.to + dd), shift: c0.shift + dd };
    }
    M.setClip(song, si, ti, c);
    const el = document.querySelector(`#song .tl-cell[data-sec="${si}"][data-t="${ti}"]`);
    if (el) el.outerHTML = cellHTML(ti, si, el.style.gridColumnStart || el.style.gridColumn.split('/')[0].trim());
    clipToEngine(si, ti);
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    if (!dragging) return;
    boxDragged = true;
    setTimeout(() => { boxDragged = false; }, 0); // the click comes straight after, if at all
    changed();
    edSec = si; songSel = si;
    renderSong();
    if (sel.t === ti) renderTrack(ti);
  };
  dragUntilUp(move, up);
});
$('#tl-snap').value = prefs.snap || 'beat';
$('#tl-snap').onchange = e => { prefs.snap = e.target.value; savePrefs(); };

// Song grid
onSong('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const i = +el.dataset.sec, n = song.song.length;
  switch (el.dataset.act) {
    case 'cell': case 'tl-track': {
      if (el.dataset.act === 'cell' && boxDragged) { boxDragged = false; return; } // the end of a drag
      // A box opens that track in that section in the editor; a track's name opens it in the section
      // already open.
      const ti = +el.dataset.t;
      if (el.dataset.act === 'cell') { edSec = i; songSel = i; edFill = false; }
      openEditor(ti);
      return;
    }
    case 'tl-sound': chooseSound(+el.dataset.t); return;
    case 'tl-arm': toggleArm(+el.dataset.t); timelineSoon(); return;
    case 'tl-mute': case 'tl-solo': {
      const t = song.tracks[+el.dataset.t];
      if (el.dataset.act === 'tl-mute') t.mute = !t.mute; else t.solo = !t.solo;
      changed();
      renderTracks();
      return;
    }
    case 'sec-pick':
      songSel = i; insp = 'section';
      // While a section loops, picking another moves the loop there (on the next bar when playing).
      if (loopSec !== null && loopSec !== i) {
        loopSec = i;
        engine.loopSection = i;
        if (engine.playing && prefs.mode === 'song') engine.jumpTo = i;
      }
      renderSong();
      return;
    case 'sec-play': playFrom(songSel); return;
    case 'sec-loop': toggleLoop(songSel); return;
    case 'auto-add': {
      autoPick.ti = Math.max(0, Math.min(song.tracks.length - 1, autoPick.ti));
      const t = song.tracks[autoPick.ti], target = M.autoTargetOk(t, autoPick.target) ? autoPick.target : 'filter';
      const lane = { ti: autoPick.ti, target, ...(target === 'cc' ? { cc: autoPick.cc } : {}), points: [] };
      song.auto ||= [];
      if (song.auto.some(l => l.ti === lane.ti && l.target === lane.target && l.cc === lane.cc)) { toast(`${t.name} already has a ${autoName(lane)} lane.`); return; }
      song.auto.push(lane);
      break;
    }
    case 'auto-del': song.auto.splice(+el.dataset.k, 1); resetAuto(); break;
    case 'open-chords': prefs.chordsOpen = true; savePrefs(); renderChords(); $('#chords').scrollIntoView({ block: 'center', behavior: 'smooth' }); return;
    case 'add-sec': addSection(); return;
    case 'sec-dup': dupSection(songSel); return;
    case 'sec-move': moveSection(songSel, +el.dataset.d); return;
    case 'del-sec': if (removeSection(songSel)) { changed(); renderSong(); renderTracks(); } return;
    default: return;
  }
  changed();
  renderSong();
});
onSong('change', e => {
  const a = e.target.dataset.act;
  if (a === 'auto-ti' || a === 'auto-target' || a === 'auto-cc') {
    if (a === 'auto-ti') autoPick.ti = +e.target.value;
    else if (a === 'auto-target') autoPick.target = e.target.value;
    else autoPick.cc = Math.max(1, Math.min(119, Math.round(+e.target.value) || 1));
    renderSong();
    return;
  }
  if (e.target.dataset.act === 'sec-play-pat') {
    song.song[songSel].play[+e.target.dataset.t] = e.target.value || null;
    changed();
    renderSong();
    return;
  }
  if (e.target.dataset.act === 'sec-fill') {
    const sec = song.song[songSel], ti = +e.target.dataset.t;
    sec.fill ||= song.tracks.map(() => null);
    sec.fill[ti] = e.target.value || null;
    if (!sec.fill.some(Boolean)) delete sec.fill;
    changed();
    renderSong();
    return;
  }
  if (e.target.dataset.act === 'sec-name') {
    const sec = song.song[songSel], name = e.target.value.trim().slice(0, 24);
    if (name) sec.name = name; else delete sec.name;
    changed();
    renderSong();
    return;
  }
  if (e.target.dataset.act === 'sec-meter') {
    const sec = song.song[+e.target.dataset.sec];
    if (e.target.value) sec.meter = e.target.value; else delete sec.meter;
    changed();
    renderSong();
    return;
  }
  if (e.target.dataset.act !== 'bars') return;
  song.song[+e.target.dataset.sec].bars = +e.target.value;
  delete song.song[+e.target.dataset.sec].fit; // set by hand: it no longer grows with its patterns
  changed();
  renderSong();
});

// Top bar
$('#meter').innerHTML = M.METERS.map(m => `<option>${m}</option>`).join('');
$('#meter').addEventListener('change', e => {
  song.meter = e.target.value;
  // Sections that had the new song meter as their own don't need it any more.
  song.song.forEach(s => { if (s.meter === song.meter) delete s.meter; });
  changed();
  renderTop();
  renderSong();
  renderTracks();
  const t = song.tracks[sel.t], steps = M.stepsPerBar(song.meter, M.RATES[t.rate]);
  if (song.meter !== '4/4' && steps) toast(`A bar of ${song.meter} is ${steps} steps at ${t.rate}. Patterns keep their length: set Length to ${steps} (or a multiple) to fit the bar, or leave them to drift against it.`);
});
// "four beats", "seven eighth notes"
function barWords(m) {
  const { n, d } = M.meterParts(m), words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
  return d === 4 ? `${words[n]} beat${n === 1 ? '' : 's'}` : `${words[n]} eighth notes`;
}
$('#play').onclick = () => play();
$('#stop').onclick = stop;
$('#rec').onclick = () => setRec(!rec.on);
$('#bpm').addEventListener('input', e => {
  const v = Math.round(+e.target.value);
  if (v >= 20 && v <= 300) { song.bpm = v; changed({ coalesce: true }); }
});
$('#bpm').addEventListener('change', () => renderTop());
$('#swing').addEventListener('input', e => { song.swing = +e.target.value; $('#swing-val').textContent = `${song.swing}%`; changed({ coalesce: true }); });
$('#scale-root').innerHTML = options(M.NOTE_NAMES.map((n, i) => [i, n]), 0);
$('#scale-type').innerHTML = options([['', 'Off'], ...Object.keys(M.SCALES).map(s => [s, s])], '');
const setScale = () => {
  const type = $('#scale-type').value;
  song.scale = type ? { root: +$('#scale-root').value, type } : null;
  changed();
  renderTop();
  renderTracks();
};
$('#scale-root').onchange = setScale;
$('#scale-type').onchange = setScale;
$('#song-col').onclick = () => { prefs.songOpen = !prefs.songOpen; savePrefs(); renderSong(); };
onSong('keydown', e => { if (e.target.dataset.act === 'sec-name' && e.key === 'Enter') e.target.blur(); });
let songResize = null; // bar widths follow the window
addEventListener('resize', () => { clearTimeout(songResize); songResize = setTimeout(renderSong, 150); });
// + Add track: pick what it's for (STARTER_TRACKS in putclip.js).
// Steps in the editor's section at track ti's rate (0 when a bar isn't whole steps).
function secSteps(ti, si = edSec) {
  const x = song.song[si], spb = M.stepsPerBar(x?.meter || song.meter, M.RATES[song.tracks[ti].rate]);
  return x && spb ? Math.min(M.MAX_STEPS, x.bars * spb) : 0;
}
function addTrackOf(role) {
  const s = STARTER_TRACKS[role], t = addStarterTrack(song, role);
  if (!t) { toast(`Up to ${M.MAX_TRACKS} tracks.`); return; }
  syncViews();
  // Its patterns as long as the section in the editor, so what you see is what plays there.
  const ti = song.tracks.length - 1, len = secSteps(ti);
  if (len) for (const n of M.patternNames(t)) t.patterns[n].length = len;
  sel = { t: ti, i: 0, open: false };
  changed();
  renderSong(); renderTracks();
  toast(`Added ${t.name}, playing ${s.sound} on the computer${len ? `, ${song.song[edSec].bars} bar${song.song[edSec].bars > 1 ? 's' : ''} long like ${secName(edSec)}` : ''}. It's open in the editor.`);
}
$('#add-track-menu').innerHTML = Object.entries(STARTER_TRACKS).map(([role, s]) =>
  `<button role="menuitem" data-role="${role}"><b>${esc(M.ROLES[role])}</b><span>${esc(s.blurb)} · starts with ${esc(s.sound)}</span></button>`).join('');
$('#add-track').onclick = () => { $('#add-track-menu').hidden = !$('#add-track-menu').hidden; };
$('#add-track-menu').onclick = e => { const b = e.target.closest('[data-role]'); if (!b) return; $('#add-track-menu').hidden = true; addTrackOf(b.dataset.role); };
document.addEventListener('pointerdown', e => { if (!e.target.closest('.add-track-wrap')) $('#add-track-menu').hidden = true; });
onSetting(name => { if (name === 'keysIn') { held.length = 0; renderPorts(); } if (name === 'clockOut') updateClockTargets(); });
// Keys play the track, Send clock and XL sound follows moved to Setup (shared settings, Nov 2026).
if (setting('thru') === undefined) setSettings({ thru: prefs.thru !== false, clockOut: prefs.clockOut || [], soundFollows: prefs.soundFollows !== false });
showAudioDelay($('#audio-delay'), synth.context);
document.addEventListener('click', e => {
  if (!e.target.closest('#click-menu')) $('#click-menu').open = false;
});

// Metronome menu
const renderClick = () => {
  document.querySelectorAll('input[name=click]').forEach(r => { r.checked = r.value === prefs.click; });
  $('#count-in').checked = prefs.countIn;
  $('#click-vol').value = prefs.clickVol;
  $('#click-sum').textContent = { off: 'off', rec: 'rec', on: 'on' }[prefs.click];
  $('#click-menu summary').title = `Metronome: ${{ off: 'off', rec: 'clicks while recording', on: 'always clicks' }[prefs.click]}. Click for its settings.`;
  $('#click-menu').classList.toggle('on', prefs.click !== 'off');
};
$('#click-menu').addEventListener('change', e => {
  if (e.target.name === 'click') prefs.click = e.target.value;
  else if (e.target.id === 'count-in') prefs.countIn = e.target.checked;
  savePrefs();
  renderClick();
});
$('#click-vol').addEventListener('input', e => { prefs.clickVol = +e.target.value; savePrefs(); });
$('#click-vol').addEventListener('change', () => synth.click(performance.now() + 30, true, prefs.clickVol / 100));
renderClick();

// ---------------------------------------------------------------------------------------------
// Files: data/sequences/<name>.json at home, or this browser in the travel version (core/storage.js)

let saved = [];
async function refreshOpenList() {
  try { saved = await storage.list('sequences'); } catch { saved = []; }
}


async function save() {
  let name = song.name.trim();
  if (!name || name === 'Untitled') {
    name = (prompt('Name this song:', '') || '').trim();
    if (!name) return;
    song.name = name;
  }
  await refreshOpenList();
  // Saving replaces a saved song of the same name (another name never: serve.py's own_file).
  const other = saved.find(f => f.name === name && f.file !== fileName);
  if (other && !confirm(`A saved song is already called "${name}". Replace it?`)) return;
  try {
    if (!song.id) { song.id = M.newSongId(); snapshot = JSON.stringify(song); } // its versions are kept by it
    const sent = JSON.stringify(song), file = await storage.save('sequences', song);
    fileName = file;
    dirty = JSON.stringify(song) !== sent; // an edit made while it saved is still unsaved
    saveWorking();
    renderFileBar();
    refreshOpenList();
    keptAt = Date.now();
    keepVersion(song, 'saved');
    soundChannel?.postMessage({ type: 'sequences-changed' });
    toast(`Saved to ${placeOf('sequences', file)}`, 'ok');
  } catch (err) {
    toast(`Couldn't save: ${err.message}.${STATIC ? '' : ' Is serve.py running?'}`, 'err');
  }
}

// Revert: the saved version again (what you had stays one Undo away).
$('#revert').onclick = async () => {
  if (!fileName) return;
  try { load(await storage.get('sequences', fileName), fileName); } catch (err) { toast(`Couldn't open ${fileName}: ${err.message}`, 'err'); }
};

$('#save').onclick = save;

// Share… (core/share.js): the song in a link, every track's sound with it. Recordings don't fit, so a
// song that plays some is offered as a file too (a ⇅ Transfer bundle with them in it).
$('#share').onclick = async () => {
  const files = (await storage.list('audio').catch(() => [])).map(r => r.file);
  const hw = song.tracks.filter(t => t.out && t.out !== 'computer');
  // The link is the next shared version (docs/sharing.md); it goes into the song once shared.
  const id = song.id || M.newSongId(), base = song.shared || [], n = M.sharedVersion(song) + 1, at = new Date().toISOString().slice(0, 19);
  const withVersion = label => ({ ...song, id, shared: [...base, { n, at, ...(label ? { label } : {}) }].slice(-M.MAX_SHARED) });
  let recorded = false;
  const version = { n, make: withVersion, record(label) {
    const v = withVersion(label);
    song.id = v.id;
    song.shared = v.shared;
    changed({ coalesce: recorded });
    recorded = true;
    keepVersion(song, 'shared', { n, ...(label ? { label } : {}) });
  } };
  openShareDialog({
    kind: 'song', name: song.name, data: song, recordings: recordingsIn(song, files), version,
    notes: hw.length ? [`${hw.map(t => t.name).join(', ')} play${hw.length === 1 ? 's' : ''} on MIDI gear (the microKORG XL or another), heard only where that's connected.`] : [],
    fileText: 'Download as a file',
    onFile: async label => {
      const { name } = await exportBundle({ only: { sequences: [], instruments: [], patterns: [], clips: [], audio: [] }, add: { sequences: [withVersion(label)] }, name: song.name });
      return `Downloaded "${name}". They open it with Transfer → Import (or, with Ostinato installed, open the file with it), and it's in their songs.`;
    },
  });
};
// A song from a share link: opened unsaved, as any other song is (what you had stays one Undo away).
// When it's a shared version of a song you have (the same id; docs/sharing.md): a newer one opens
// over yours (Save replaces yours, Revert brings it back) and says what changed; an older one, or
// the same, opens as a separate copy.
async function openSharedSong(text) {
  let data;
  try { data = M.normalizeSong((await decodeShare(text, 'song')).data); } catch (err) { toast(`Couldn't open the shared song: ${err.message}.`, 'err'); return; }
  const mine = data.id ? await songWithId(data.id, data.name) : null;
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
  const v = data.shared?.at(-1), vName = x => `version ${x.n}${x.label ? ` (“${x.label}”)` : ''}`;
  if (!mine) {
    load(data, null, true); // says when what you had is one Undo away
    toast(`Opened "${song.name}"${v ? `, ${vName(v)},` : ''} from a link. It's your copy to change: Save keeps it, Share sends yours back.`, 'ok');
    return;
  }
  const cmp = M.compareShared(mine.song, data), yours = M.sharedVersion(mine.song);
  if (cmp.state === 'same' || cmp.state === 'older') {
    load(data, null, true);
    toast(`Opened ${v ? vName(v) : 'a copy'} of "${data.name}" as a separate copy: ${cmp.state === 'same' ? 'you have this version already' : `your "${mine.song.name}" is at version ${yours}, later than this`}.`, 'ok');
    return;
  }
  const changes = songChanges(mine.song, data);
  keepVersion(mine.song, 'before'); // yours stays in Versions too
  load(data, mine.file, true);
  const both = cmp.state === 'both';
  toast(`Opened ${vName(v)} of "${data.name}" over yours${mine.file ? ': Save keeps it, Revert brings yours back' : ''}.`, 'ok');
  openChangesDialog({
    title: `What changed in ${vName(v)}`,
    intro: both
      ? `You both changed it since version ${cmp.common || 'the first'}: this is their version, compared with yours. What you changed since then is in ${mine.file ? `your saved "${mine.song.name}" (Revert brings it back)` : 'what you had (Undo brings it back)'}.`
      : `Compared with your version ${yours}${mine.file ? '' : ' (what you had open)'}.`,
    changes,
  });
}
// Your song with this id: the open one, else a saved one (the same name first, then the newest).
async function songWithId(id, name) {
  if (song.id === id) return { song: M.normalizeSong(JSON.parse(snapshot)), file: fileName };
  try {
    const list = await storage.list('sequences');
    const known = list.some(r => 'id' in r);
    let rows = known ? list.filter(r => r.id === id) : list;
    rows = [...rows.filter(r => r.name === name), ...rows.filter(r => r.name !== name)];
    for (const r of rows) {
      const s = M.normalizeSong(await storage.get('sequences', r.file));
      if (s.id === id) return { song: s, file: r.file };
    }
  } catch { /* no saved songs to compare with */ }
  return null;
}

// New: the New song dialog (seq/newsongui.js). What it makes opens as a new, unsaved song in Play
// song mode, so Play runs its sections.
const newSongEnv = () => ({
  dirty: () => dirty, songName: () => song.name, save, toast,
  ai: () => ({ available: aiAvailable, problem: aiProblem }),
  empty: () => load(M.newSong(), null),
  load(made) {
    stop();
    load(made, null, true);
    prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); paintSong();
  },
});
$('#new').onclick = () => openNewSong(newSongEnv());
// First run (nothing kept in this browser yet): the welcome, a kind of music, and the song it makes
// opens in the Jam view, playing its first section, ready to play along and loop.
function welcome() {
  localStorage.setItem('mkxl.welcomed', '1');
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
  const env = newSongEnv(), made = env.load;
  openNewSong({
    ...env, welcome: true,
    load(s) {
      made(s);
      // The fullest section (the most tracks playing), so the whole groove is heard, not the intro.
      const plays = song.song.map(x => x.play.filter(Boolean).length), si = plays.indexOf(Math.max(...plays));
      showView('jam');
      jamSection(si);
      play({ from: si });
      setTimeout(() => toast(`${song.name}, ${song.bpm} bpm, is playing. Pick a track (1–8), play along, then press Loop (Enter): what you played repeats. Sections (⇧1–9) are the parts of the song; Arrange shows it all.`, 'ok'), 400);
    },
  });
}
// Open…: the picker over your songs and the Demo (core/picker.js).
$('#open').onclick = e => openPicker({
  anchor: e.currentTarget, title: 'Open a song', kinds: ['song', 'jam'], closeOnPick: true, current: fileName ? `song:m:${fileName}` : null,
  async onPick(x) {
    if (x.kind === 'jam') { openJam(x.item.patch.jam, x.file); return; } // an old jam, as a song
    if (x.source === 'factory') { load(x.item.song, null); return; }
    try { load(await storage.get('sequences', x.file), x.file); } catch (err) { toast(`Couldn't open ${x.file}: ${err.message}`, 'err'); }
  },
});
$('#delete').onclick = async () => {
  if (!fileName || !confirm(`${STATIC ? 'Delete' : 'Move'} "${song.name}"${STATIC ? '' : ' to data/sequences/deleted/'}? It stays open here, unsaved.`)) return;
  try {
    await storage.remove('sequences', fileName);
    soundChannel?.postMessage({ type: 'sequences-changed' });
    fileName = null;
    dirty = true;
    saveWorking();
    renderFileBar();
    refreshOpenList();
  } catch (err) {
    toast(`Couldn't delete: ${err.message}`, 'err');
  }
};
$('#song-name').addEventListener('change', e => {
  song.name = e.target.value.trim().slice(0, 60) || 'Untitled';
  changed();
});
$('#undo').onclick = undo;
$('#redo').onclick = redo;

// ---------------------------------------------------------------------------------------------
// What a box, a section or a track can do: shared by the buttons, the right-click menus and the keys.

// The pattern a box shows: in Play song mode the section's (or its fill, when the editor shows it),
// in Loop patterns the one lit on the track's buttons.
function boxPatName(ti, si) {
  const x = song.song[si];
  return (edFill && si === edSec && ti === sel.t && x?.fill?.[ti]) || x?.play[ti] || null;
}
let clipFrom = '';
function copyBox(ti, si) {
  const t = song.tracks[ti], p = boxPatName(ti, si);
  if (!t) return;
  if (!p || !t.patterns[p]) { toast(`${t.name} is silent in ${secName(si)}: nothing to copy.`); return; }
  clipboard = M.copyPattern(t.patterns[p]);
  clipFrom = `${t.name} in ${secName(si)}`;
  toast(`Copied ${clipFrom}. Click another box and press ⌘V (or right-click it) to paste it there.`, 'ok');
  if (edMenu) renderTrack(sel.t);
}
// Pasting into a box changes only that box: a silent box, or one whose pattern other sections also
// play, gets a new pattern; otherwise its pattern is replaced.
function pasteBox(ti, si) {
  const t = song.tracks[ti], v = views[ti];
  if (!t) return;
  if (!clipboard) { toast('Nothing copied yet: open a box and press ⌘C (or right-click it).'); return; }
  const x = song.song[si], p = x.play[ti];
  let name = p;
  if (!p || boxShared(ti, si)) {
    name = M.addPattern(t, { copy: clipboard });
    if (!name) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); return; }
    x.play[ti] = name;
  } else t.patterns[p] = M.copyPattern(clipboard);
  if (sel.t === ti && edSec === si) { v.pat = name; v.page = 0; edFill = false; }
  changed(); renderTrack(ti);
  toast(`Pasted ${clipFrom} into ${t.name} in ${secName(si)}${name !== p ? ` (as pattern ${name}${p ? `; the other sections still play ${p}` : ''})` : ''}. ⌘Z undoes it.`, 'ok');
}
function clearBox(ti, si) {
  const t = song.tracks[ti], p = boxPatName(ti, si);
  if (!p || !t.patterns[p]) return;
  const shared = boxShared(ti, si);
  t.patterns[p].steps = [];
  changed(); renderTrack(ti);
  toast(`Cleared ${t.name}'s pattern ${p}${shared ? `, here and in ${shared.join(', ')}` : ''}. ⌘Z brings it back.`);
}
function setBoxPlays(ti, si, p) {
  song.song[si].play[ti] = p;
  if (sel.t === ti && edSec === si) { edFill = false; if (p) { views[ti].pat = p; views[ti].page = 0; } }
  changed(); renderTrack(ti);
}
// The section gets its own copy of the pattern it shares with others.
function ownBox(ti, si) {
  const t = song.tracks[ti], x = song.song[si], p = x.play[ti], name = p && M.addPattern(t, { copy: t.patterns[p] });
  if (!p) return;
  if (!name) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); return; }
  x.play[ti] = name;
  if (sel.t === ti && edSec === si) { views[ti].pat = name; views[ti].page = 0; }
  changed(); renderTrack(ti);
  toast(`${secName(si)} plays its own pattern ${name} now (a copy of ${p}); the other sections still play ${p}.`, 'ok');
}
// A new, empty section (silent on every track, as long as the one before it) after section `after`
// (the end of the song by default); the editor goes there.
// While playing, the engine keeps sections by number: after sections are added or moved, the
// section playing, the one to jump to and where playing started follow (`map`: old number -> new).
function remapEngineSections(map) {
  engine.loopSection = loopSec;
  if (!engine.playing) return;
  const f = k => (k === null || k === undefined ? k : map(k));
  engine.section = f(engine.section);
  if (engine.jumpTo !== null) engine.jumpTo = f(engine.jumpTo);
  if (engine.from !== undefined && engine.from !== null) engine.from = f(engine.from);
}
function addSection(after = song.song.length - 1) {
  if (song.song.length >= M.MAX_SECTIONS) { toast(`A song has at most ${M.MAX_SECTIONS} sections.`); return; }
  forgetTakes();
  const x = JSON.parse(JSON.stringify(song.song[after] || song.song.at(-1)));
  x.play = x.play.map(() => null);
  delete x.fill; delete x.name; delete x.fit;
  song.song.splice(after + 1, 0, x);
  if (loopSec !== null && loopSec > after) loopSec++;
  remapEngineSections(k => (k > after ? k + 1 : k));
  songSel = edSec = after + 1;
  edFill = false;
  changed(); renderSong(); renderTracks();
  toast(`${secName(songSel)} added, silent for now: click a box in it and choose what it plays, or paste into it (⌘V).`, 'ok');
}
function dupSection(i) {
  if (!song.song[i]) return;
  if (song.song.length >= M.MAX_SECTIONS) { toast(`A song has at most ${M.MAX_SECTIONS} sections.`); return; }
  forgetTakes();
  song.song.splice(i + 1, 0, JSON.parse(JSON.stringify(song.song[i])));
  if (loopSec !== null && loopSec > i) loopSec++;
  remapEngineSections(k => (k > i ? k + 1 : k));
  songSel = edSec = i + 1;
  changed(); renderSong(); renderTracks();
  toast(`${secName(i)} duplicated: the copy (${secName(i + 1)}) plays the same patterns, so editing one edits both until you make a box its own.`, 'ok');
}
// ⟳ Loop it: section i plays over and over (starting it if stopped); again, the song plays through.
function toggleLoop(i) {
  loopSec = loopSec === i ? null : i;
  engine.loopSection = loopSec;
  if (loopSec !== null) playFrom(i);
  renderSong();
  if (insp === 'section') renderInspector();
  toast(loopSec !== null ? `Looping ${secName(i)} (⌥L again to play the song through).` : 'The song plays through its sections again.');
}
function moveSection(i, d) {
  const to = i + d;
  if (to < 0 || to >= song.song.length) return;
  forgetTakes();
  [song.song[i], song.song[to]] = [song.song[to], song.song[i]];
  if (loopSec === i) loopSec = to; else if (loopSec === to) loopSec = i;
  remapEngineSections(k => (k === i ? to : k === to ? i : k));
  if (songSel === i) songSel = to;
  if (edSec === i) edSec = to; else if (edSec === to) edSec = i;
  changed(); renderSong(); renderTracks();
}
function removeTrack(ti) {
  const t = song.tracks[ti];
  if (song.tracks.length <= 1) { toast('A song needs at least one track.'); return; }
  if (!confirm(`Remove the track "${t.name}"? (Undo can bring it back.)`)) return;
  M.removeTrack(song, ti);
  engine.removeTrack(ti); // while playing, the tracks after it keep their own place
  // Sounds are kept by track number, so the tracks after it take over the next one's synth: let
  // what they were playing go (a held pad would otherwise ring on under another track).
  for (const [k, l] of labSynths) if (k >= ti) l.synth.allOff(true);
  wasAudible = [];
  autoPick.ti = Math.min(autoPick.ti, song.tracks.length - 1);
  forgetTakes(); // takes are kept by track and section number
  views.splice(ti, 1);
  liveSound = null;
  armed = armed === ti ? null : armed > ti ? armed - 1 : armed;
  if (sel.t >= ti && sel.t > 0) sel.t--;
  edMenu = null;
  changed();
  renderSong(); renderTracks();
}
// A track's sound, chosen from its row: the sound picker (computer), the XL's sounds, or the track
// menu's Out and program for other gear.
function chooseSound(ti) {
  const t = song.tracks[ti];
  openEditor(ti);
  const at = document.querySelector(`#song [data-tsound="${ti}"]`);
  if (t.out === M.COMPUTER) pickTrackSound(ti, at);
  else if (isXLOut(t.out)) { if (!views[ti].snd.open) openSounds(ti, 'plays'); }
  else { edMenu = 'track'; renderTrack(ti); document.querySelector(`#trk-${ti} [data-act="${outPort(t.out) ? 'prog' : 'out'}"]`)?.focus(); }
}
function openTrackMenu(ti, focus) {
  openEditor(ti);
  edMenu = 'track';
  renderTrack(ti);
  const box = document.querySelector(`#trk-${ti} .ed-menu`);
  box?.scrollIntoView({ block: 'nearest' });
  if (focus) { const i = box?.querySelector(`[data-act="${focus}"]`); i?.focus(); i?.select?.(); }
}

// Right-click menus: one at a time, closed by a pick, a click elsewhere, Esc or scrolling.
let ctxEl = null;
function closeCtx() { ctxEl?.remove(); ctxEl = null; }
function ctxMenu(e, title, items) {
  e.preventDefault();
  closeCtx();
  const m = document.createElement('div');
  m.className = 'ctx-menu';
  m.setAttribute('role', 'menu');
  if (title) m.insertAdjacentHTML('beforeend', `<div class="ctx-title">${esc(title)}</div>`);
  for (const it of items.filter(Boolean)) {
    if (it === '-') { m.append(document.createElement('hr')); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    if (it.on) b.classList.add('on');
    b.innerHTML = `<span>${it.on ? '✓ ' : ''}${esc(it.label)}</span>${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}`;
    b.onclick = () => { closeCtx(); it.run(); };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - r.height - 4))}px`;
  ctxEl = m;
  m.querySelector('button:not(:disabled)')?.focus();
}
addEventListener('pointerdown', e => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); }, true);
addEventListener('scroll', e => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); }, true);
addEventListener('blur', closeCtx);
addEventListener('keydown', e => {
  if (ctxEl) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeCtx(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      const bs = [...ctxEl.querySelectorAll('button:not(:disabled)')], k = bs.indexOf(document.activeElement);
      bs[(k + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
    }
    return;
  }
  // Esc closes the editor's menu, also from a box inside it.
  if (e.key === 'Escape' && edMenu) { e.preventDefault(); e.stopImmediatePropagation(); edMenu = null; renderTrack(sel.t); }
}, true);
// A click outside the editor's menu (and its button) closes it.
document.addEventListener('pointerdown', e => {
  if (!edMenu || e.target.closest('.ed-menu, [data-act="ed-menu"], .sound-picker, .sp-pop, .picker')) return;
  edMenu = null;
  setTimeout(() => renderTrack(sel.t)); // after this click has been handled
});

$('#song').addEventListener('contextmenu', e => {
  const cell = e.target.closest('.tl-cell'), sec = e.target.closest('.tl-sec'), row = e.target.closest('.tl-track');
  if (cell) {
    const ti = +cell.dataset.t, si = +cell.dataset.sec, t = song.tracks[ti], x = song.song[si], p = x.play[ti];
    edSec = si; songSel = si; edFill = false; openEditor(ti);
    const shared = boxShared(ti, si);
    ctxMenu(e, `${t.name} in ${secName(si)}`, [
      { label: 'Silent here', on: !p, run: () => setBoxPlays(ti, si, null) },
      ...M.patternNames(t).slice(0, 12).map(n => ({ label: `Plays pattern ${n}`, on: p === n, run: () => setBoxPlays(ti, si, n) })),
      '-',
      { label: 'Copy', key: '⌘C', disabled: !p, run: () => copyBox(ti, si) },
      { label: clipboard ? `Paste ${clipFrom}` : 'Paste', key: '⌘V', disabled: !clipboard, run: () => pasteBox(ti, si) },
      shared && { label: `Make it this section's own (it's shared with ${shared.length > 2 ? `${shared.length} sections` : shared.join(', ')})`, run: () => ownBox(ti, si) },
      p && { label: 'Clear the notes', run: () => clearBox(ti, si) },
      x.clip?.[ti] && { label: 'The whole section again (uncrop)', run: () => { M.setClip(song, si, ti, null); clipToEngine(si, ti); changed(); renderSong(); } },
      '-',
      { label: 'Duplicate section', key: '⌘D', run: () => dupSection(si) },
      { label: 'New empty section after', key: '⇧⌘D', run: () => addSection(si) },
    ]);
    return;
  }
  if (sec) {
    const si = +sec.dataset.sec, n = song.song.length;
    songSel = si; renderSong();
    ctxMenu(e, secName(si), [
      { label: 'Play from here', run: () => playFrom(si) },
      { label: 'Loop it', key: '⌥L', on: loopSec === si, run: () => toggleLoop(si) },
      { label: 'Rename, length, fills…', run: () => { songSel = si; insp = 'section'; renderSong(); renderInspector(); const i = $('#insp-sec [data-act="sec-name"]'); i?.focus(); i?.select(); } },
      '-',
      { label: 'Duplicate', key: '⌘D', run: () => dupSection(si) },
      { label: 'New empty section after', key: '⇧⌘D', run: () => addSection(si) },
      { label: 'Move earlier', disabled: si === 0, run: () => moveSection(si, -1) },
      { label: 'Move later', disabled: si >= n - 1, run: () => moveSection(si, 1) },
      '-',
      { label: 'Remove section', disabled: n <= 1, run: () => { if (removeSection(si)) { changed(); renderSong(); renderTracks(); toast(`Section removed. ⌘Z brings it back.`); } } },
    ]);
    return;
  }
  if (row) {
    const ti = +row.querySelector('[data-t]').dataset.t, t = song.tracks[ti];
    ctxMenu(e, t.name, [
      { label: 'Open in the editor', run: () => openEditor(ti) },
      { label: 'Choose its sound…', run: () => chooseSound(ti) },
      { label: 'Rename…', run: () => openTrackMenu(ti, 'name') },
      { label: 'Settings (role, rate, feel)…', run: () => openTrackMenu(ti) },
      '-',
      { label: 'Mute', key: 'M', on: !!t.mute, run: () => { t.mute = !t.mute; changed(); renderTracks(); } },
      { label: 'Solo', on: !!t.solo, run: () => { t.solo = !t.solo; changed(); renderTracks(); } },
      { label: 'Arm (your keys play into it)', on: armed === ti, run: () => { toggleArm(ti); timelineSoon(); } },
      '-',
      { label: 'Remove track…', run: () => removeTrack(ti) },
    ]);
  }
});
$('#tl-add-sec').onclick = () => addSection();
$('#tl-dup-sec').onclick = () => dupSection(songSel);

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
    case 'Escape': if (sel.open) { sel.open = false; renderTrack(ti); } break;
  }
});

// ---------------------------------------------------------------------------------------------
// Two ways to work on the song: Arrange (all of the above) and Jam (jamview.js), which plays the
// section you're in over and over and puts what you loop into it.

const latencyMs = () => { const ac = synth.context(); return ac ? ((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000 : 0; };
// Take section i out of the song (never the last one). While playing, sections after it move up
// one, and if it's the one playing, the song goes to what's now in its place on the next bar.
function removeSection(i) {
  if (song.song.length <= 1 || !song.song[i]) return false;
  song.song.splice(i, 1);
  forgetTakes();
  const last = song.song.length - 1, fix = k => (k === null || k === undefined ? k : k > i ? k - 1 : Math.min(k, last));
  if (loopSec === i) loopSec = prefs.view === 'jam' ? Math.min(i, last) : null; else loopSec = fix(loopSec);
  songSel = prefs.view === 'jam' ? Math.min(i, last) : Math.max(0, i - 1);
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
function jamSection(i) {
  const repeat = jv?.repeat() ?? true;
  songSel = i;
  loopSec = repeat ? i : null;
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
  addTrackMenu: () => { $('#jam-add-menu').hidden = !$('#jam-add-menu').hidden; },
});
$('#jam-add-menu').innerHTML = $('#add-track-menu').innerHTML;
$('#jam-add-menu').onclick = e => { const b = e.target.closest('[data-role]'); if (!b) return; $('#jam-add-menu').hidden = true; addTrackOf(b.dataset.role); jv.tracksChanged(); jv.render(); };
document.addEventListener('pointerdown', e => { if (!e.target.closest('.add-track-wrap')) $('#jam-add-menu').hidden = true; });
function showView(v) {
  prefs.view = v === 'jam' ? 'jam' : 'arrange';
  savePrefs();
  const jam = prefs.view === 'jam';
  $('#arrange').hidden = jam;
  $('#jam-view').hidden = !jam;
  document.querySelectorAll('#views button').forEach(b => b.classList.toggle('on', b.dataset.v === prefs.view));
  document.body.classList.toggle('jamming', jam);
  if (jam) jamSection(engine.playing && engine.mode === 'song' ? engine.section : Math.min(songSel, song.song.length - 1));
  // The Jam view repeats the section you're in; Arrange plays the song through unless you Loop it.
  else if (loopSec !== null) { loopSec = null; engine.loopSection = null; }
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
  if (w?.song) {
    try { load(w.song, w.fileName || null, !!w.dirty); ok = true; } catch { /* fall back to the demo */ }
  }
  if (!ok) load(demoSong(), null);
  if (!ok && !sharedText && !localStorage.getItem('mkxl.welcomed')) setTimeout(welcome, 300);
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
