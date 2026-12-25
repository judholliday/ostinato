// Track sounds: Sound Lab instruments and effect racks on computer tracks, XL sounds and Program Changes, trying XL sounds.
import * as M from '../model.js';
import * as synth from '../testsynth.js';
import { Mixer } from '../mixer.js';
import { portLabel } from '../../core/midiports.js';
import { soundReporter } from '../../core/sounding.js';
import { openSoundPicker, closeSoundPicker } from '../../core/soundpicker.js';
import { refreshPicker } from '../../core/picker.js';
import { commonType } from '../../core/catalog.js';
import { deviceForOut } from '../../core/devices.js';
import { storage } from '../../core/storage.js';
import { QWERTY } from '../../core/qwerty.js';
import { FxChain, LabSynth } from '../../lab/engine.js';
import { rackOf, MODULES } from '../../lab/patch.js';
import { keysIn } from '../../core/settings.js';
import { FACTORY_RACKS } from '../../lab/racks.js';
import { editSound } from '../../core/editsound.js';
import { changed, engine, gainOf, onQwerty, onScreen, outPort, outputs, send, sendPan, sendVolume, song, sounding, sysexOk, thruOnly, view, views } from '../ui.js';
import { esc, toast } from './common.js';
import { isDrums } from './editor.js';
import { audition, auditionLab, onRecorderMessage } from './recorder.js';
import { renderMixer } from './mixer.js';
import { renderTrack, renderTracks } from './timeline.js';
import { saved } from './files.js';
import { syncFrozen } from './freeze.js';

// ---- Lab instruments: Computer tracks can play an instrument built in the Lab ----
let instruments = []; // saved in data/instruments/: [{ file, name, patch }]
let racks = []; // the built-in effect racks and the Sound Lab's saved ones (instruments with kind 'rack'): [{ file, name, rack, factory? }]
const factoryRacks = FACTORY_RACKS.map(r => ({ file: `factory:${r.name}`, name: r.name, rack: r.rack, about: r.about, factory: true }));
export const labSynths = new Map(); // track index -> { synth, json }

export async function refreshInstruments() {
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
export let mixer = null;
export function mixerOf() {
  if (!mixer) { mixer = new Mixer(synth.wake(), synth.output()); mixer.setMix(song.mix, song.bpm); mixer.setBuses(song.buses, song.bpm); }
  return mixer;
}
// The engine's time (performance.now() ms) on the test synth's audio clock.
export const audioTime = at => { const ac = synth.context(); return ac.currentTime + Math.max(0, at - performance.now()) / 1000; };
// A note from the side-chain source ducks the others: on a drum track only its kicks.
export const ducksAt = (t, note) => t.sidechain && (!isDrums(t) || note === 35 || note === 36);
// Where a Computer track's sound goes: its effects (straight through when none), then the master.
export function fxFor(ti) {
  let f = trackFx.get(ti);
  if (!f) { f = { chain: new FxChain(synth.wake()), json: null }; f.chain.tempo = song.bpm; f.chain.output.connect(mixerOf().strip(ti).input); mixer.setTrack(ti, song.tracks[ti]); trackFx.set(ti, f); }
  const fx = song.tracks[ti]?.fx || null, json = JSON.stringify(fx);
  if (json !== f.json) { f.chain.set(fx); f.json = json; }
  return f.chain.input;
}
// After edits, undo and loading: the effects that exist follow the song (new ones wait for a note).
export function syncFx() {
  synth.setMasterFx(song.masterFx);
  for (const ti of trackFx.keys()) fxFor(ti);
  // Tempo-synced LFOs, delays and tremolos follow the song's tempo.
  synth.setTempo(song.bpm);
  for (const f of trackFx.values()) f.chain.setTempo(song.bpm);
  for (const l of labSynths.values()) l.synth.setTempo(song.bpm);
  if (mixer) { mixer.setMix(song.mix, song.bpm); mixer.setBuses(song.buses, song.bpm); song.tracks.forEach((t, ti) => { if (t.out === M.COMPUTER) mixer.setTrack(ti, t); else if (mixer.strips.has(ti)) mixer.setTrack(ti, { duck: 0 }); }); }
  syncFrozen(); // frozen tracks' levels, and their recordings made again when their sound changed (ui/freeze.js)
}
const rackFx = (r, was) => M.cleanFx({ name: r.name, rack: r.rack, mix: was?.mix ?? 1 });
const sameRack = (fx, r) => !!r && JSON.stringify(fx.rack.modules) === JSON.stringify(r.rack.modules);
// The FX menu's options: none, your racks, and this copy when it's no longer (or not quite) saved.
export function fxOptions(fx) {
  const saved = fx && racks.find(r => r.name === fx.name);
  const opt = r => `<option value="${esc(r.file)}"${saved === r && sameRack(fx, r) ? ' selected' : ''} title="${esc(r.about || r.rack.modules.map(e => MODULES[e.type]?.label).join(' → '))}">${esc(r.name)}${saved === r && !sameRack(fx, r) ? ` (${r.factory ? 'built-in' : 'saved'} version)` : ''}</option>`;
  const mine = racks.filter(r => !r.factory);
  return `<option value="">none</option>${mine.length ? `<optgroup label="Your racks">${mine.map(opt).join('')}</optgroup>` : ''}<optgroup label="Built in">${factoryRacks.map(opt).join('')}</optgroup>${
    fx && !(saved && sameRack(fx, saved)) ? `<option value="__copy" selected>${esc(fx.name)} (${saved ? 'this song\'s copy' : 'kept in this song'})</option>` : ''}`;
}
// Menu, bypass and mix for one rack slot; `act` prefixes the data-act names.
export function fxHTML(fx, act, what, label = 'FX') {
  return `<label class="field" title="An effect rack from the Sound Lab on ${what} (save one there with Save effects as rack…). The song keeps its own copy.">${label} <select data-act="${act}">${fxOptions(fx)}</select></label>${fx
    ? `<button class="small ${fx.off ? 'ghost fx-off' : 'on'}" data-act="${act}-off" title="${fx.off ? 'Bypassed: click to hear the effects again' : 'On: click to bypass the effects'}">${fx.off ? 'Bypassed' : 'On'}</button>
       <label class="field" title="How much of the sound goes through the effects (the rest stays dry)">Mix <input type="range" class="fx-mix" data-act="${act}-mix" min="0" max="100" value="${Math.round(fx.mix * 100)}"></label>` : ''}`;
}
// A change in an FX menu: the picked rack, or none. Returns the new value.
export function pickFx(value, was) {
  if (value === '__copy') return was;
  const r = racks.find(x => x.file === value);
  return r ? rackFx(r, was) : null;
}

// The Lab synth for a track, kept in step with the track's patch and volume.
export function labFor(ti) {
  const t = song.tracks[ti];
  if (!t?.inst) return null;
  synth.wake(); // every note on a Sound Lab instrument comes through here: wakes the sound if it slept
  let l = labSynths.get(ti);
  if (!l) { l = { synth: new LabSynth(synth.wake(), fxFor(ti)), json: '' }; l.synth.tempo = song.bpm; labSynths.set(ti, l); }
  fxFor(ti);
  const json = JSON.stringify(t.inst.patch);
  if (json !== l.json) { l.synth.setPatch(t.inst.patch); l.json = json; }
  l.synth.setGain(gainOf(t));
  return l.synth;
}

// Plays one note on a track's output at a time in ms (performance.now() clock).
export function playNote(ti, note, vel, at, dur) {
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
export function noteNow(ti, note, vel) {
  const t = song.tracks[ti];
  if (t.out === M.COMPUTER && t.inst) { const l = labFor(ti); l.noteOn(note, vel); return () => l.noteOff(note); }
  if (t.out === M.COMPUTER) return synth.hold(t.voice, note, vel, gainOf(t), fxFor(ti));
  const port = outPort(t.out);
  if (!port) return () => {};
  const ch = t.ch - 1;
  send(port, [0x90 | ch, note, vel]);
  return () => send(port, [0x80 | ch, note, 0]);
}
export function preview(ti, note) {
  const off = noteNow(ti, note, 100);
  setTimeout(off, 250);
}

// ---- Sounds: each XL track remembers its sound; other gear gets a Program Change ----

// The device (core/devices.js, e.g. the XL) a track's output plays, if it's one we know in depth:
// such tracks carry a whole sound, sent when playback starts. (Still called "XL tracks" here.)
const deviceOf = name => (name === M.COMPUTER ? null : deviceForOut(outPort(name), name));
export const isXLOut = name => !!deviceOf(name);
// Sends a device sound ({ data }) to a track's output.
function sendDeviceSound(t, data) {
  const dev = deviceOf(t.out), port = outPort(t.out);
  if (dev && port && (!dev.needsSysex || sysexOk)) send(port, dev.soundMessage(t.ch - 1, data));
}

// The editor runs alongside (index.html) and tells us what sound it holds; we send it sounds to edit.
export const soundChannel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
export let editorSound = null; // { name, data } in the microKORG XL editor now
export const reportSound = soundReporter(soundChannel, 'sequencer');

// A track's sound as the Recorder keeps it with takes (core/sounding.js).
export function soundOfTrack(ti) {
  const t = song.tracks[ti];
  if (!t) return null;
  if (t.out === M.COMPUTER) return t.inst ? { kind: 'lab', name: t.inst.name, patch: t.inst.patch } : { kind: 'voice', name: `${t.voice} (test voice)`, voice: t.voice };
  if (isXLOut(t.out)) { const x = t.sound || editorSound; return x ? { kind: 'xl', name: x.name, data: x.data } : null; }
  const port = outPort(t.out);
  return { kind: 'midi', name: `${port ? portLabel(port) : t.out} ch ${t.ch}${t.program !== null ? ` program ${t.program + 1}` : ''}`, out: t.out, ch: t.ch, program: t.program };
}
export let liveSound = null; // the track whose sound is on the XL now: edits in the editor are saved to it
const sameSound = (a, b) => !!a && !!b && a.data.length === b.data.length && a.data.every((x, i) => x === b.data[i]);

// ✎ Edit on a Computer track: its sound opens in the Sound Lab linked to this track (core/editsound.js).
let trackLink = null, linkCount = 0; // { id, ti, name }
export function editTrackSound(ti) {
  const t = song.tracks[ti];
  if (!t?.inst) return;
  trackLink = { id: `seq:${++linkCount}`, ti, name: t.name };
  editSound(soundChannel, { link: trackLink.id, from: 'sequencer', title: t.name, sound: { kind: 'lab', name: t.inst.name, patch: t.inst.patch } });
}

// Sends a track's sound to the XL and shows it in the editor; it becomes the live sound.
export function sendSound(ti, { show = true } = {}) {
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
export function prepareSounds() {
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

// ---- Sound browser: try XL sounds on a track while it plays ----
// Clicking a sound sends it straight to the XL (nothing is saved); Use keeps it for the track;
// closing the browser puts the track's own sound back.

export const newSnd = () => ({ open: false, trying: null });
// The sound library of a track's device (its sound types, bank names...).
const libOf = ti => deviceOf(song.tracks[ti].out)?.sounds || { ROLE_TYPES: {}, bankLabel: b => b, MY_BANK: '', load: async () => [] };

// An XL track's sound, from the picker: each click sends that sound to the track's XL (so it's heard
// with the song) without keeping it; Use keeps it, Back or closing puts the track's own sound back.
export function openSounds(ti, from = 'snd') {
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

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initSounds() {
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
}

// For the other parts of the page, which change these.
export function setLiveSound(v) { return (liveSound = v); }
