// Ostinato's setup, shared by every page (no DOM): which keyboard plays, chosen once for every tab.
// Kept in localStorage ('mkxl.settings'); a change made on one page reaches the others through
// the storage event (every tab is a page of the same site), so they rewire themselves.
//
//   keysIn       the MIDI input you play: a port name, QWERTY (the computer keyboard) or null
//   keysInAuto   true when Ostinato chose it for you (then a MIDI keyboard plugged in later takes
//                over from the computer keyboard); false once you chose it yourself
//   thru         the keys you play also sound on the selected track's output in Song (default on)
//   clockOut     MIDI outputs Song sends clock and start/stop to (port names)
//   soundFollows selecting an XL track in Song sends its sound to the XL (default on)
//   snapKeys     notes you play in Song move to the nearest note of the song's Scale (default off: they sound as played)
//   audioSmooth, audioLight  how the sound is made on a slow computer (core/audioout.js; default off)
//   (thru, clockOut and soundFollows were the Sequencer's own until Nov 2026; it moves them here.)
//
// Before this (Nov 2026), the Sequencer, Jam, Sound Lab and Capture each had their own MIDI in
// menu. The first page to load takes the old choice over: the Sequencer's, else Capture's, the
// Jam's or the Sound Lab's.
import { QWERTY } from './qwerty.js';
import { looksLikeSynthIn } from './midiports.js';

const KEY = 'mkxl.settings';
const OLD = [['mkxl.seq.prefs', 'keysIn'], ['mkxl.rec.prefs', 'midiIn'], ['mkxl.jam.prefs', 'keysIn'], ['mkxl.lab.prefs', 'keysIn']];
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };

function load() {
  const s = read(KEY);
  if (s && typeof s === 'object') return s;
  const fresh = { keysIn: null, keysInAuto: true };
  for (const [k, field] of OLD) {
    const p = read(k);
    if (p?.[field]) { fresh.keysIn = p[field]; fresh.keysInAuto = p[`${field}Auto`] !== false && !!p[`${field}Auto`]; break; }
  }
  try { localStorage.setItem(KEY, JSON.stringify(fresh)); } catch { /* storage unavailable */ }
  return fresh;
}
let cache = load();

export const setting = name => cache[name];
export const setSetting = (name, value) => setSettings({ [name]: value });
export function setSettings(patch) {
  cache = { ...load(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* storage unavailable */ }
  for (const [name, value] of Object.entries(patch)) for (const fn of listeners) fn(name, value, true);
}
// fn(name, value, here): after any change, on this page (here) or another.
const listeners = new Set();
export const onSetting = fn => { listeners.add(fn); return () => listeners.delete(fn); };
globalThis.addEventListener?.('storage', e => { // (none in Node, where the tests render songs)
  if (e.key !== KEY) return;
  const before = cache;
  cache = load();
  for (const name of Object.keys(cache)) if (JSON.stringify(before[name]) !== JSON.stringify(cache[name])) for (const fn of listeners) fn(name, cache[name], false);
});

export const keysIn = () => cache.keysIn ?? null;
export const thruOn = () => cache.thru !== false;
export const clockOuts = () => (Array.isArray(cache.clockOut) ? cache.clockOut : []);
export const snapKeysOn = () => cache.snapKeys === true;
export const soundFollowsOn = () => cache.soundFollows !== false;
export const chooseKeysIn = name => setSettings({ keysInAuto: false, keysIn: name || null });

// Which keyboard to play from these inputs. When none was chosen, or the one chosen isn't connected
// (unplugged, or a name saved while testing with ?sim), a guess: an Akai (the MPK mini), else a synth's own keys, else any input but the XL's
// pass-through socket, else the computer keyboard. The computer keyboard chosen for you gives way
// to a MIDI keyboard once one is connected. Returns the name and saves a new guess.
export function resolveKeysIn(ins) {
  const cur = keysIn(), auto = cache.keysInAuto !== false;
  if (cur && (cur === QWERTY ? !(auto && ins.length) : ins.some(p => p.name === cur))) return cur;
  const guess = ins.find(p => /mpk|akai/i.test(p.name)) || ins.find(looksLikeSynthIn) || ins.find(p => !/MIDI (IN|OUT)$/i.test(p.name)) || ins[0];
  const next = guess ? guess.name : QWERTY;
  if (next !== cur) setSettings({ keysInAuto: true, keysIn: next });
  return next;
}
