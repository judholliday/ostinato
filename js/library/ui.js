// The Library tab (phase 2 step 6 of the simplification plan): everything in core/library.js on one
// page, to find, open, rename, remove and export. Down the left: search, favourites, recent and a
// tile per kind (with types under the chosen kind). Opening sends a thing to the tab that uses it
// (the messages those pages already take); clips open in Recent playing (the drawer, js/rec/).
import { loadLibrary, onLibraryChange, searchLibrary, libraryState, setFavourite, markUsed, recentOf, KINDS, kindLabel } from '../core/library.js';
import { storage, audioBlob } from '../core/storage.js';
import { STATIC } from '../core/mode.js';
import { typeIcon } from '../core/picker.js';
import { typeRank } from '../core/catalog.js';
import { exportBundle } from '../core/transfer.js';
import { ROLES } from '../seq/model.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
const PREFS = 'mkxl.library.prefs';
const prefs = (() => { try { return { side: 'all', source: '', ...JSON.parse(localStorage.getItem(PREFS)) }; } catch { return { side: 'all', source: '' }; } })();
const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* storage unavailable */ } };
function toast(text, kind = '') {
  const el = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: text });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}

let all = [], renaming = null, playing = null;
const ticked = new Set();
const MAX_ROWS = 400;
const typeName = (e, t = e.type) => (e.kind === 'pattern' ? ROLES[t] || t : t);
// Each kind is saved in one storage kind.
const STORE = { song: 'sequences', sound: 'instruments', rack: 'instruments', jam: 'instruments', collection: 'instruments', pattern: 'patterns', clip: 'clips', recording: 'audio' };
const CHANGED = { sequences: 'sequences-changed', instruments: 'instruments-changed', patterns: 'patterns-changed', clips: 'clips-changed', audio: 'recordings-changed' };
const canEdit = e => e.source === 'mine' && !!e.file && !(e.kind === 'sound' && e.instrument !== 'synth');

async function load(reload = false) {
  try { all = await loadLibrary({ reload }); } catch (err) { all = []; toast(`Couldn't read the library: ${err.message}`, 'err'); }
  for (const k of [...ticked]) if (!all.some(e => e.key === k)) ticked.delete(k);
  render();
}

// ---- drawing ----

function sideList() {
  const state = libraryState(), fav = new Set(state.fav);
  const base = prefs.source ? all.filter(e => e.source === prefs.source) : all;
  return { state, base, favs: base.filter(e => fav.has(e.key)), recent: recentOf(base, state, 40) };
}
function shown() {
  const { base, favs, recent } = sideList(), q = $('#q').value.trim(), s = prefs.side;
  if (q) return searchLibrary(base, q);
  if (s === 'fav') return favs;
  if (s === 'recent') return recent;
  if (s.startsWith('kind:')) return base.filter(e => e.kind === s.slice(5));
  if (s.startsWith('type:')) { const [k, t] = s.slice(5).split('|'); return base.filter(e => e.kind === k && e.type === t); }
  if (s.startsWith('coll:')) return base.filter(e => e.collections.includes(s.slice(5)));
  return base;
}
const DATED = new Set(['song', 'clip', 'recording', 'jam']);
const order = (a, b) => KINDS.findIndex(k => k[0] === a.kind) - KINDS.findIndex(k => k[0] === b.kind)
  || (DATED.has(a.kind) ? String(b.modified || '').localeCompare(String(a.modified || '')) : typeRank(a.type) - typeRank(b.type) || String(a.type).localeCompare(String(b.type)))
  || (a.source === b.source ? 0 : a.source === 'mine' ? -1 : 1) || a.name.localeCompare(b.name);

function render() {
  const { base, favs, recent } = sideList(), q = $('#q').value.trim();
  const counts = k => base.filter(e => e.kind === k).length;
  const tile = (key, pic, label, n, sub = false) => `<button class="sp-tile${!q && prefs.side === key ? ' on' : ''}${sub ? ' sub' : ''}" data-side="${esc(key)}">${typeIcon(pic)}<b>${esc(label)}</b><span>${n}</span></button>`;
  // Under the chosen kind, its types (sound types, pattern roles).
  const kindOn = prefs.side.startsWith('kind:') ? prefs.side.slice(5) : prefs.side.startsWith('type:') ? prefs.side.slice(5).split('|')[0] : null;
  const subTypes = k => {
    if (k !== kindOn || !['sound', 'pattern'].includes(k)) return '';
    const ts = [...new Set(base.filter(e => e.kind === k).map(e => e.type))].sort((a, b) => typeRank(a) - typeRank(b) || String(a).localeCompare(String(b)));
    return ts.map(t => tile(`type:${k}|${t}`, t, typeName({ kind: k }, t), base.filter(e => e.kind === k && e.type === t).length, true)).join('');
  };
  $('#sides').innerHTML = `${tile('all', 'all', 'Everything', base.length)}
    ${favs.length ? tile('fav', 'fav', 'Favourites', favs.length) : ''}${recent.length ? tile('recent', 'recent', 'Recently used', recent.length) : ''}
    <h4>Kinds</h4>${KINDS.filter(([k]) => counts(k)).map(([k, label]) => tile(`kind:${k}`, k, label, counts(k)) + subTypes(k)).join('')}`;
  document.querySelectorAll('#source [data-source]').forEach(b => b.classList.toggle('on', b.dataset.source === prefs.source));

  const list = shown(), sorted = prefs.side === 'recent' && !q ? list : [...list].sort(order);
  const side = prefs.side;
  $('#heading').textContent = q ? `Search: ${q}` : side === 'fav' ? 'Favourites' : side === 'recent' ? 'Recently used'
    : side.startsWith('kind:') ? kindLabel(side.slice(5)) : side.startsWith('type:') ? `${kindLabel(side.slice(5).split('|')[0])}: ${typeName({ kind: side.slice(5).split('|')[0] }, side.split('|')[1])}`
      : side.startsWith('coll:') ? `Collection: ${side.slice(5)}` : 'Everything';
  $('#count').textContent = `${list.length}`;
  const mixed = new Set(sorted.map(e => e.kind)).size > 1;
  const fav = new Set(libraryState().fav);
  $('#list').innerHTML = sorted.slice(0, MAX_ROWS).map(e => rowHTML(e, mixed, fav.has(e.key))).join('')
    + (sorted.length > MAX_ROWS ? `<div class="hint lib-more">${sorted.length - MAX_ROWS} more: search, or choose a kind on the left.</div>` : '')
    + (!sorted.length ? `<div class="hint lib-more">${!all.length ? 'Loading…' : q ? `Nothing matches “${esc(q)}”.` : 'Nothing here.'}</div>` : '');
  if (renaming) { const i = $('#list .lib-rename'); i?.focus(); i?.select(); }
  renderSel();
}

function rowHTML(e, mixed, isFav) {
  const date = e.modified ? String(e.modified).slice(0, 10) : '';
  const what = [mixed ? kindLabel(e.kind).replace(/s$/, '') : '', e.kind === 'sound' && e.instrument !== 'synth' ? 'microKORG XL' : '', typeName(e) !== kindLabel(e.kind).replace(/s$/, '') ? typeName(e) : ''].filter(Boolean).join(' · ');
  const detail = [e.collections.length ? e.collections.join(', ') : '', e.about || '', e.kind !== 'collection' ? e.tags.filter(t => t !== e.about).join(', ') : `${e.tags.length} sounds`].filter(Boolean).join(' · ');
  const acts = [];
  if (['song', 'jam', 'sound', 'clip', 'collection'].includes(e.kind)) acts.push(['open', e.kind === 'collection' ? 'Show' : 'Open', openTitle(e)]);
  if (e.kind === 'clip') acts.push(['put', '→ Song…', 'Put it into a track of a song']);
  if (e.kind === 'recording') acts.push(['play', playing === e.key ? '■' : '▶', playing === e.key ? 'Stop' : 'Play it'], ['download', '⬇', 'Download (or drag into another app)'], ['spectro', 'Spectrogram', 'See its frequencies over time and paint on them; saves a new recording']);
  if (canEdit(e) && e.kind !== 'recording') acts.push(['rename', 'Rename', 'Give it a new name']);
  if (canEdit(e)) acts.push(['del', '✕', STATIC ? 'Delete it' : 'Remove it (moved to a deleted/ folder)']);
  const exportable = e.source === 'mine' && e.file && !(e.kind === 'sound' && e.instrument !== 'synth');
  return `<div class="lib-row${ticked.has(e.key) ? ' ticked' : ''}" data-key="${esc(e.key)}">
    <input type="checkbox" data-act="tick" ${ticked.has(e.key) ? 'checked' : ''} ${exportable ? '' : 'disabled title="Only your own things can be exported"'} aria-label="Tick ${esc(e.name)}">
    <button class="lib-star${isFav ? ' on' : ''}" data-act="fav" title="${isFav ? 'A favourite: click to remove' : 'Make it a favourite'}">${isFav ? '★' : '☆'}</button>
    <span class="lib-ic">${typeIcon(e.kind === 'sound' || e.kind === 'pattern' ? e.type : e.kind)}</span>
    ${renaming === e.key ? `<input class="lib-rename" data-act="rename-input" value="${esc(e.name)}" maxlength="40" aria-label="New name">`
      : `<span class="lib-name" title="${esc(e.name)}">${esc(e.name)}${e.source === 'factory' ? '<i class="lib-factory">factory</i>' : ''}</span>`}
    <span class="lib-what">${esc(what)}</span>
    <span class="lib-detail" title="${esc(detail)}">${esc(detail)}</span>
    <span class="lib-date">${esc(date)}</span>
    <span class="lib-acts">${acts.map(([act, label, title]) => `<button class="ghost small" data-act="${act}" title="${esc(title)}">${label}</button>`).join('')}</span>
  </div>`;
}
const openTitle = e => ({ song: 'Open it in Song', jam: 'Open it in Song, as a song in the Jam view', clip: 'Open it in Recent playing: loop it, trim it, save part of it',
  collection: 'Show its sounds here', sound: e.instrument === 'synth' ? 'Open it in Sounds (Ostinato Synth)' : 'Open it in Sounds (the microKORG XL editor)' }[e.kind]);

function renderSel() {
  const n = ticked.size;
  $('#sel').textContent = n ? `${n} ticked` : '';
  $('#export-sel').hidden = $('#clear-sel').hidden = !n;
}

// ---- actions ----

const switchTo = view => parent.postMessage({ type: 'switch-view', view }, location.origin);
async function openEntry(e) {
  markUsed(e.key);
  if (e.kind === 'song') { channel?.postMessage(e.source === 'factory' ? { type: 'open-song', demo: true } : { type: 'open-song', file: e.file }); switchTo('sequencer'); }
  else if (e.kind === 'jam') { channel?.postMessage({ type: 'open-jam', file: e.file }); switchTo('sequencer'); } // as a song, in its Jam view
  else if (e.kind === 'sound' && e.instrument === 'synth') { channel?.postMessage({ type: 'open-instrument', key: e.key }); switchTo('lab'); }
  else if (e.kind === 'sound') {
    if (STATIC) { toast('The microKORG XL editor needs the server at home.', 'err'); return; }
    channel?.postMessage({ type: 'open-program', data: [...e.item.sound.data], preview: { note: 60, ms: 450 } }); switchTo('instruments');
  } else if (e.kind === 'clip') { parent.postMessage({ type: 'open-drawer' }, location.origin); channel?.postMessage({ type: 'capture-open-clip', file: e.file }); }
  else if (e.kind === 'collection') { prefs.side = `coll:${e.name}`; $('#q').value = ''; savePrefs(); render(); }
}

async function play(e) {
  const player = $('#player');
  if (playing === e.key) { player.pause(); playing = null; render(); return; }
  try {
    const url = e.source === 'factory' ? URL.createObjectURL(await audioBlob(e.file)) : await storage.audioUrl(e.file);
    player.src = url;
    await player.play();
    playing = e.key;
    markUsed(e.key);
  } catch (err) { toast(`Couldn't play it: ${err.message}`, 'err'); playing = null; }
  render();
}
$('#player').addEventListener('ended', () => { playing = null; render(); });

async function download(e) {
  const blob = e.source === 'factory' ? await audioBlob(e.file) : await storage.get('audio', e.file);
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: e.file.replace(/^factory\//, '') }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function remove(e) {
  if (!confirm(`${STATIC ? 'Delete' : 'Remove'} "${e.name}"?${STATIC ? '' : ' (It\'s moved to a deleted/ folder in data/.)'}`)) return;
  const kind = STORE[e.kind];
  try {
    await storage.remove(kind, e.file);
    ticked.delete(e.key);
    channel?.postMessage({ type: CHANGED[kind] });
    toast(`Removed "${e.name}".`);
  } catch (err) { toast(`Couldn't remove it: ${err.message}`, 'err'); }
}

// Renaming saves it under the new name and removes the old file (a clip keeps its file). A sound
// renamed is renamed in your collections too, since they list sounds by name.
async function rename(e, name) {
  name = name.trim().slice(0, 40);
  renaming = null;
  if (!name || name === e.name) { render(); return; }
  const kind = STORE[e.kind];
  try {
    const others = await storage.list(kind).catch(() => []);
    if (kind === 'sequences') {
      const song = await storage.get('sequences', e.file);
      if (others.some(x => x.file !== e.file && String(x.name).toLowerCase() === name.toLowerCase())) throw new Error(`a song is already called "${name}"`);
      const file = await storage.save('sequences', { ...song, name });
      if (file !== e.file) await storage.remove('sequences', e.file);
    } else if (kind === 'instruments') {
      const p = structuredClone(e.item.patch);
      if (e.kind === 'jam') { p.title = name; p.name = `Jam: ${name}`; if (p.jam) p.jam.name = name; }
      else if (e.kind === 'collection') { p.title = name; p.name = `Collection: ${name}`; }
      else p.name = name;
      if (others.some(x => x.file !== e.file && x.name === p.name)) throw new Error(`something is already called "${name}"`);
      const file = await storage.save('instruments', p);
      if (file !== e.file) await storage.remove('instruments', e.file);
      if (e.kind === 'sound') {
        for (const c of others.filter(x => x.patch?.kind === 'collection' && x.patch.sounds?.some(s => s.mine && s.name === e.name))) {
          await storage.save('instruments', { ...c.patch, sounds: c.patch.sounds.map(s => (s.mine && s.name === e.name ? { ...s, name } : s)) });
        }
      }
    } else if (kind === 'patterns') {
      const { id, file: f, source, ...p } = e.item;
      const file = await storage.save('patterns', { ...p, name });
      if (file !== e.file) await storage.remove('patterns', e.file);
    } else if (kind === 'clips') {
      await storage.save('clips', { ...e.item, name });
    }
    channel?.postMessage({ type: CHANGED[kind] });
    toast(`Renamed to "${name}".`, 'ok');
  } catch (err) { toast(`Couldn't rename it: ${err.message}`, 'err'); render(); }
}

async function exportTicked() {
  const only = { sequences: [], instruments: [], patterns: [], clips: [], audio: [] };
  for (const e of all.filter(x => ticked.has(x.key))) only[STORE[e.kind]]?.push(e.file);
  try {
    const { name, counts } = await exportBundle({ only });
    toast(`Downloaded "${name}" (${counts.songs + counts.instruments + counts.patterns + counts.clips} things, ${counts.recordings} recordings). Transfer → Import reads it.`, 'ok');
  } catch (err) { toast(`Couldn't export: ${err.message}`, 'err'); }
}

// ---- events ----

$('#sides').addEventListener('click', e => {
  const b = e.target.closest('[data-side]');
  if (!b) return;
  prefs.side = b.dataset.side;
  $('#q').value = '';
  savePrefs();
  render();
  $('#list').scrollTop = 0;
});
$('#source').addEventListener('click', e => { const b = e.target.closest('[data-source]'); if (!b) return; prefs.source = b.dataset.source; savePrefs(); render(); });
$('#q').addEventListener('input', render);
$('#export-sel').onclick = exportTicked;
$('#clear-sel').onclick = () => { ticked.clear(); render(); };
$('#list').addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'), row = ev.target.closest('[data-key]');
  if (!row) return;
  const e = all.find(x => x.key === row.dataset.key);
  if (!e) return;
  const act = b?.dataset.act;
  if (act === 'tick') { if (b.checked) ticked.add(e.key); else ticked.delete(e.key); row.classList.toggle('ticked', b.checked); renderSel(); return; }
  if (act === 'fav') { setFavourite(e.key, !libraryState().fav.includes(e.key)); render(); return; }
  if (act === 'open') openEntry(e);
  else if (act === 'put') { markUsed(e.key); parent.postMessage({ type: 'open-drawer' }, location.origin); channel?.postMessage({ type: 'capture-put-clip', file: e.file }); }
  else if (act === 'play') play(e);
  else if (act === 'download') download(e);
  else if (act === 'spectro') { const { openSpectroEditor } = await import('../core/spectroedit.js'); openSpectroEditor({ file: e.file, onSaved: () => channel?.postMessage({ type: 'recordings-changed' }) }); }
  else if (act === 'rename') { renaming = e.key; render(); }
  else if (act === 'del') remove(e);
});
$('#list').addEventListener('dblclick', ev => {
  const row = ev.target.closest('[data-key]'), e = row && all.find(x => x.key === row.dataset.key);
  if (!e || ev.target.closest('button, input')) return;
  if (ev.target.closest('.lib-name') && canEdit(e) && e.kind !== 'recording') { renaming = e.key; render(); } else openEntry(e);
});
$('#list').addEventListener('keydown', ev => {
  if (!ev.target.matches('.lib-rename')) return;
  const e = all.find(x => x.key === renaming);
  if (ev.key === 'Enter') { ev.preventDefault(); if (e) rename(e, ev.target.value); }
  else if (ev.key === 'Escape') { ev.preventDefault(); renaming = null; render(); }
});
$('#list').addEventListener('focusout', ev => {
  if (!ev.target.matches('.lib-rename') || !renaming) return;
  const e = all.find(x => x.key === renaming);
  if (e) rename(e, ev.target.value);
});

onLibraryChange(() => load());
addEventListener('storage', e => { if (e.key === 'mkxl.library') render(); }); // favourites changed on another tab
render(); // 'Loading…' until the lists are in
load();
