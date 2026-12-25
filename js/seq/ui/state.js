// The Song page's shared state: the song, what's selected, per-track view state, the armed track.
import { PAD_MODES } from '../perfpad.js';
import { store } from './common.js';

// ---------------------------------------------------------------------------------------------
// State

export const prefs = { songOpen: true, chordsOpen: false, mixOpen: false, mode: 'song', follow: true, soundFollows: true, thru: true, clockOut: [], click: 'rec', countIn: true, clickVol: 60, ...store.get('prefs', {}) };

// The performance pad's state (perfStrip below).
export const xy = { mode: PAD_MODES.includes(prefs.perfMode) ? prefs.perfMode : 'filter', hold: false, down: false, on: false, x: 0.5, y: 0.5 };
export const savePrefs = () => store.set('prefs', prefs);

export let sel = { t: 0, i: 0, open: false };
export let clipboard = null;
// The armed track (or null): only it takes notes from the keyboard (steps when stopped, the note
// pool when latched). Not saved: every session starts unarmed, so playing never overwrites by accident.
export let armed = null;

export const live = { pos: [], pattern: [], silent: [], poolNote: [], section: 0, bar: 0, bars: 0, barAt: 0 };

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initState() {
  // Arrange always plays the song (Nov 2026): the Loop patterns switch, where each track repeated a pattern of its
  // own and the sections were ignored, is gone; the loop region (song.loop) repeats any part, the Jam view switches live.
  prefs.mode = 'song';
}

// For the other parts of the page, which change these.
export function setArmed(v) { return (armed = v); }
export function setClipboard(v) { return (clipboard = v); }
export function setSel(v) { return (sel = v); }
