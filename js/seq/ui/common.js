// Small helpers every part of the Song page uses.

export const $ = sel => document.querySelector(sel);
// The selected-thing panel shows track and section controls outside #tracks and #song, so their
// handlers listen there too (the track part sits in a data-t element, like a track).
// The track's controls: the editor, its settings, and a track's FX in its Mixer strip (all inside data-t).
export function onTracks(type, fn) { for (const id of ['#tracks', '#mixer']) $(id).addEventListener(type, fn); }
export function onSong(type, fn) { $('#song').addEventListener(type, fn); $('#insp-sec').addEventListener(type, fn); }
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const COLORS = ['#ff6a2b', '#4fc28a', '#6aa9ff', '#c38bff', '#f3b33d', '#ff5fa2', '#3fd0d4', '#b5c94a'];

export const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('mkxl.seq.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('mkxl.seq.' + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

export function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}
