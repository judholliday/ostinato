// The picker: one popover for every "choose a …" (phase 2 step 5 of the simplification plan),
// over the Library (core/library.js). Down the left, what to show: everything, ♥ Liked,
// Recent, yours, the caller's own groups, each kind (when it offers several), each type (a tile
// with a picture and a count) and each collection. On the right, those things in a grid. Search
// looks through everything offered, whatever is chosen on the left. ☆ on a row makes it a
// favourite; every pick goes into Recent. Esc, ✕ or a click outside closes it. Sort (in the head;
// setPickerSort) changes the order for every picker; the default is as before.
//
//   openPicker({ anchor, title, kinds, where, instruments, outputs, extra, current, isCurrent,
//                side, typeLabel, closeOnPick, wide, rowNote, rowExtra, rowActions, onRowAction,
//                foot, onFoot, onPick, onClose })
//     kinds        which kinds of entry to offer (library.js KINDS; default ['sound'])
//     where(e)     a further filter on entries
//     everyInstrument  for sounds: start on every instrument's sounds, connected or not (Sounds, to edit)
//     instruments  for sounds: which instruments (ids; default all), with Playable now when a
//                  device isn't connected (outputs(): the page's MIDI outputs)
//     extra        [{ label, items: [{ key, name, note?, ... }] }]: the caller's own groups
//     current      the key in use, or isCurrent(entry) to find it
//     side         what to open on: 'all', 'fav', 'recent', 'mine', 'kind:<k>', 'type:<t>',
//                  'coll:<title>' (default: the type of the thing in use)
//     closeOnPick  close after a pick (Open…); otherwise it stays open so ↑ ↓ ← → step through
//                  and each pick is heard
//     wide         one entry a row (rowExtra draws something across it)
//     rowNote(e) / rowExtra(e) / rowActions(e) → [{ act, label, title }]: the caller's additions
//     foot()       HTML under the list (buttons with data-foot="…" call onFoot(name))
//     onPick(entry) a library entry ({ key, kind, name, type, item, ... }) or an extra item
//     onClose()    after it closes, whichever way
import { loadLibrary, onLibraryChange, searchLibrary, familiarFirst, familiarRank, libraryState, setFavourite, markUsed, recentOf, kindLabel, SORTS, cleanSort, sortEntries } from './library.js';
import { availability, typeRank, instrumentName, INSTRUMENTS } from './catalog.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_ROWS = 300;
// A small picture per type or kind (24 × 24, drawn as lines), like the Sound Lab's module picker.
const ICONS = {
  all: 'M4 4 H10 V10 H4 Z M14 4 H20 V10 H14 Z M4 14 H10 V20 H4 Z M14 14 H20 V20 H14 Z',
  mine: 'M12 3 L14.6 9 L21 9.6 L16.2 13.9 L17.6 20.3 L12 17 L6.4 20.3 L7.8 13.9 L3 9.6 L9.4 9 Z',
  fav: 'M12 20 C4 14 3 10 3 8 A4.5 4.5 0 0 1 12 6 A4.5 4.5 0 0 1 21 8 C21 10 20 14 12 20 Z',
  recent: 'M12 4 A8 8 0 1 0 20 12 M12 8 V12 L15 14',
  extra: 'M12 4 A8 8 0 1 0 20 12 M12 8 V12 L15 14',
  coll: 'M3 7 H10 L12 9 H21 V19 H3 Z',
  song: 'M9 18 A3 3 0 1 1 9 17.9 V5 L20 3 V15 M20 15 A3 3 0 1 1 20 14.9',
  sound: 'M2 12 H5 L8 5 L12 19 L16 8 L19 12 H22',
  rack: 'M3 5 H21 V10 H3 Z M3 14 H21 V19 H3 Z M7 7.5 H7.1 M7 16.5 H7.1',
  pattern: 'M3 6 H6 V9 H3 Z M10 6 H13 V9 H10 Z M17 11 H20 V14 H17 Z M3 15 H6 V18 H3 Z M10 15 H13 V18 H10 Z',
  clip: 'M3 6 H21 V18 H3 Z M3 10 H21 M7 6 V10 M12 6 V10 M17 6 V10',
  recording: 'M3 12 H5 M7 8 V16 M10 5 V19 M13 9 V15 M16 6 V18 M19 10 V14 M21 12 H22',
  jam: 'M12 4 A8 8 0 1 0 20 12 M12 4 V8 M20 12 H16',
  collection: 'M3 7 H10 L12 9 H21 V19 H3 Z',
  Bass: 'M2 12 Q7 -2 12 12 T22 12',
  Lead: 'M2 18 L9 6 V18 L16 6 V18 L22 8',
  Pad: 'M2 20 C8 20 7 6 12 6 S16 20 22 20',
  Keys: 'M3 5 H21 V19 H3 Z M9 13 V19 M15 13 V19 M7.5 5 V13 H10.5 V5 M13.5 5 V13 H16.5 V5',
  Pluck: 'M2 20 L4 4 Q7 18 22 20',
  Bell: 'M6 17 Q6 6 12 5 Q18 6 18 17 Z M4 17 H20 M12 17 V20',
  Strings: 'M5 3 V21 M10 3 V21 M15 3 V21 M20 3 V21 M2 15 L23 9',
  Brass: 'M3 10 H12 L20 5 V19 L12 14 H3 Z',
  Organ: 'M5 3 V12 M10 3 V19 M15 3 V8 M20 3 V15 M3.5 12 H6.5 M8.5 19 H11.5 M13.5 8 H16.5 M18.5 15 H21.5',
  Synth: 'M2 16 V8 H8 V16 H14 V8 H20 V16 H22',
  Arp: 'M2 20 H6 V15 H10 V10 H14 V5 H18 V20 H22',
  Drums: 'M4 8 A8 3 0 1 0 20 8 A8 3 0 1 0 4 8 M4 8 V16 A8 3 0 0 0 20 16 V8',
  FX: 'M2 12 L6 6 L10 18 L14 4 L18 16 L22 12',
  Vocoder: 'M12 3 A3 3 0 0 1 15 6 V11 A3 3 0 0 1 9 11 V6 A3 3 0 0 1 12 3 M6 11 A6 6 0 0 0 18 11 M12 17 V21',
  Other: 'M4 12 A8 8 0 1 0 20 12 A8 8 0 1 0 4 12 M12 9 V12.5 M12 15.5 V15.6',
  drums: 'M4 8 A8 3 0 1 0 20 8 A8 3 0 1 0 4 8 M4 8 V16 A8 3 0 0 0 20 16 V8',
  bass: 'M2 12 Q7 -2 12 12 T22 12', lead: 'M2 18 L9 6 V18 L16 6 V18 L22 8', pad: 'M2 20 C8 20 7 6 12 6 S16 20 22 20',
  chords: 'M3 5 H21 V19 H3 Z M9 13 V19 M15 13 V19 M7.5 5 V13 H10.5 V5 M13.5 5 V13 H16.5 V5', arp: 'M2 20 H6 V15 H10 V10 H14 V5 H18 V20 H22',
};
export const typeIcon = k => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[k] || ICONS.Other}"/></svg>`;

const DATED = new Set(['song', 'clip', 'recording', 'jam']);
// The Sort menu in the head (one choice for every picker, per browser). As listed = the usual order
// (by type, yours first); any other order is one list without the type headings.
const SORT_KEY = 'mkxl.picker.sort';
export const pickerSort = () => { try { return cleanSort(localStorage.getItem(SORT_KEY)); } catch { return 'listed'; } };
export function setPickerSort(order) {
  try { localStorage.setItem(SORT_KEY, cleanSort(order)); } catch { /* storage unavailable */ }
  if (open) { render(); open.el.querySelector('.sp-list').scrollTop = 0; }
}
let open = null; // { el, opts, all, inst, side, q, current, unsub }

export function closePicker() {
  if (!open) return;
  const { el, opts, unsub } = open;
  el.remove();
  unsub();
  removeEventListener('pointerdown', outside, true);
  open = null;
  opts.onClose?.();
}
export const pickerOpen = () => !!open;
const outside = e => { if (open && !open.el.contains(e.target) && !open.opts.anchor?.contains(e.target)) closePicker(); };

// The entries this picker offers, from the whole library.
function offered(lib, opts) {
  const kinds = opts.kinds || ['sound'], ids = opts.instruments;
  return lib.filter(e => kinds.includes(e.kind) && (e.kind !== 'sound' || !ids || ids.includes(e.instrument)) && (!opts.where || opts.where(e)));
}

export async function openPicker(opts) {
  if (opts.anchor && open?.opts.anchor === opts.anchor) { closePicker(); return; }
  closePicker();
  opts.anchor?.scrollIntoView({ block: 'nearest' });
  const el = document.createElement('div');
  // Songs, jams, clips and recordings read best one a row, with their dates; lists to open from are only as tall as they need.
  const wide = opts.wide ?? (opts.kinds || ['sound']).every(k => DATED.has(k));
  el.className = `sound-picker${wide ? ' wide' : ''}${opts.closeOnPick ? ' fit' : ''}`;
  el.setAttribute('role', 'dialog');
  document.body.append(el);
  const kinds = opts.kinds || ['sound'];
  const noun = opts.noun || (kinds.length === 1 ? kindLabel(kinds[0]).toLowerCase() : 'things');
  open = { el, opts, all: null, inst: opts.everyInstrument ? 'all' : 'playable', side: opts.side || 'all', q: '', current: opts.current, noun, unsub: () => {} };
  addEventListener('pointerdown', outside, true);
  el.innerHTML = `
    <div class="sp-head"><b>${esc(opts.title || `Choose from ${noun}`)}</b>
      <input class="sp-search" type="search" placeholder="Search ${esc(noun)}" spellcheck="false" autocomplete="off">
      <select class="sp-sort" aria-label="Sort" title="The order of the list (As listed = by type, the usual order)">${SORTS.map(([v, l]) => `<option value="${v}">Sort: ${esc(l)}</option>`).join('')}</select>
      <button class="ghost small" data-close title="Close (Esc)">✕</button></div>
    <div class="sp-insts"></div>
    <div class="sp-body"><div class="sp-side"></div><div class="sp-list" tabindex="0"></div></div>
    <div class="sp-foot"></div>`;
  place();
  render();
  const load = async reload => {
    const lib = await loadLibrary({ reload });
    if (!open || open.el !== el) return;
    open.all = offered(lib, opts);
    render();
  };
  await load(false);
  if (!open || open.el !== el) return;
  open.unsub = onLibraryChange(() => load(false));
  if (opts.isCurrent && !itemOf(open.current)) open.current = open.all.find(opts.isCurrent)?.key ?? open.current;
  // Opens on the type of the thing in use, so its neighbours are what you see first.
  const cur = open.all.find(e => e.key === open.current);
  if (!opts.side && cur && kinds.length === 1) open.side = `type:${cur.type}`;
  render();
  place();
  el.querySelector('.sp-search')?.focus();
}

function place() {
  const { el, opts } = open, r = opts.anchor?.getBoundingClientRect() || { left: innerWidth / 2 - 380, top: 60, bottom: 60 };
  const w = Math.min(el.classList.contains('wide') ? (opts.closeOnPick ? 640 : 860) : 760, innerWidth - 16), h = Math.min(580, innerHeight - 16);
  el.style.width = `${w}px`;
  if (opts.closeOnPick) el.style.maxHeight = `${h}px`; else el.style.height = `${h}px`;
  el.classList.toggle('narrow', w < 560);
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  const hh = opts.closeOnPick ? Math.min(h, el.offsetHeight || h) : h; // a list to open from is as tall as it needs
  el.style.top = `${r.bottom + 6 + hh <= innerHeight ? r.bottom + 6 : Math.max(8, Math.min(r.top - 6 - hh, innerHeight - hh - 8))}px`;
}

const rankType = (a, b) => typeRank(a) - typeRank(b) || String(a).localeCompare(String(b));
const newest = (a, b) => String(b.modified || '').localeCompare(String(a.modified || '')) || a.name.localeCompare(b.name);
// Things with dates (songs, clips, recordings, jams) newest first; the rest by type, yours first, then name.
const order = (a, b) => (DATED.has(a.kind) && a.kind === b.kind ? (a.source === b.source ? newest(a, b) : a.source === 'mine' ? -1 : 1)
  : rankType(a.type, b.type) || (a.source === 'mine' ? 0 : 1) - (b.source === 'mine' ? 0 : 1) || a.name.localeCompare(b.name));

function render() {
  const { el, opts } = open, on = availability(opts.outputs?.() || []), q = open.q.trim();
  const state = libraryState(), fav = new Set(state.fav);
  const all = open.all || [];
  const ids = [...new Set(all.filter(e => e.kind === 'sound').map(e => e.instrument))];
  const many = ids.length > 1;
  const showInsts = all.some(e => e.kind === 'sound') && (many || ids.some(id => !on[id]));
  // What the instrument choice leaves; the left side counts these.
  const base = all.filter(e => e.kind !== 'sound' || !showInsts || (open.inst === 'all' || (open.inst === 'playable' ? on[e.instrument] : e.instrument === open.inst)));
  const extras = opts.extra || [];
  const kinds = [...new Set(base.map(e => e.kind))];
  const counts = new Map();
  for (const e of base) counts.set(e.type, (counts.get(e.type) || 0) + 1);
  // A type that is all of one kind (clips are all 'Clip') is already that kind's tile.
  const sameAsKind = t => kinds.length > 1 && kinds.some(k => base.every(e => (e.kind === k) === (e.type === t)));
  const types = [...counts.keys()].filter(t => !sameAsKind(t)).sort(rankType);
  // From (where sounds come from), Style (collections) and Character, each A–Z (Yours first).
  const az = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const tally = (get, order = az) => { const m = new Map(); for (const e of base) for (const v of get(e)) m.set(v, (m.get(v) || 0) + 1); return [...m].map(([t, n]) => ({ t, n })).sort((a, b) => order(a.t, b.t)); };
  const colls = tally(e => e.collections);
  const froms = tally(e => (e.from ? [e.from] : []), (a, b) => (b === 'Yours') - (a === 'Yours') || az(a, b));
  const chars = tally(e => e.character || []);
  const favs = base.filter(e => fav.has(e.key)), recent = recentOf(base, state, 24), mineN = base.filter(e => e.source === 'mine').length;
  const useFrom = froms.length > 1;
  const sides = ['all', 'fav', 'recent', 'mine', 'factory', ...extras.map((g, i) => `extra:${i}`), ...kinds.map(k => `kind:${k}`), ...types.map(t => `type:${t}`),
    ...colls.map(c => `coll:${c.t}`), ...froms.map(c => `from:${c.t}`), ...chars.map(c => `char:${c.t}`)];
  if (open.all && !sides.includes(open.side)) open.side = 'all';
  if (open.all && ((open.side === 'fav' && !favs.length) || (open.side === 'recent' && !recent.length) || (open.side === 'mine' && !mineN) || (open.side === 'factory' && mineN === base.length))) open.side = 'all';
  const side = q ? null : open.side;

  el.querySelector('.sp-insts').innerHTML = showInsts ? `
    ${opts.everyInstrument ? `<button class="chip${open.inst === 'all' ? ' on' : ''}" data-inst="all">Every instrument</button>`
      : `<button class="chip${open.inst === 'playable' ? ' on' : ''}" data-inst="playable">Playable now</button>`}
    ${ids.map(id => `<button class="chip${open.inst === id ? ' on' : ''}" data-inst="${id}">${esc(instrumentName(id))}${on[id] ? '' : ' · not connected'}</button>`).join('')}` : '';
  el.classList.toggle('mixed', many || ids.some(id => id !== 'synth')); // wider cells: device sounds show their bank
  el.querySelector('.sp-insts').hidden = !showInsts;

  const tile = (key, pic, label, n) => `<button class="sp-tile${side === key ? ' on' : ''}" data-side="${esc(key)}" title="${esc(label)}">${typeIcon(pic)}<b>${esc(label)}</b>${n === undefined ? '' : `<span>${n}</span>`}</button>`;
  el.querySelector('.sp-side').innerHTML = `
    ${tile('all', 'all', `All ${open.noun}`, base.length)}
    ${favs.length ? tile('fav', 'fav', 'Liked', favs.length) : ''}
    ${recent.length ? tile('recent', 'recent', 'Recent', recent.length) : ''}
    ${!useFrom && mineN && mineN < base.length ? tile('mine', 'mine', 'Yours', mineN) + tile('factory', 'all', 'Factory', base.length - mineN) : ''}
    ${extras.map((g, i) => tile(`extra:${i}`, 'extra', g.label, g.items.length)).join('')}
    ${kinds.length > 1 ? `<h4>Kinds</h4>${kinds.map(k => tile(`kind:${k}`, k, kindLabel(k), base.filter(e => e.kind === k).length)).join('')}` : ''}
    ${types.length > 1 ? `<h4>${esc(opts.typeLabel || 'Types')}</h4>${types.map(t => tile(`type:${t}`, t, opts.typeName?.(t) || t, counts.get(t))).join('')}` : ''}
    ${useFrom ? `<h4>From</h4>${froms.map(c => tile(`from:${c.t}`, c.t === 'Yours' ? 'mine' : 'coll', c.t, c.n)).join('')}` : ''}
    ${colls.length ? `<h4>${useFrom ? 'Style' : 'Collections'}</h4>${colls.map(c => tile(`coll:${c.t}`, 'coll', c.t, c.n)).join('')}` : ''}
    ${chars.length ? `<h4>Character</h4>${chars.map(c => tile(`char:${c.t}`, 'coll', c.t, c.n)).join('')}` : ''}`;

  // The list: search looks through everything offered; otherwise what the left side chose.
  const list = q ? searchLibrary(base, q)
    : open.side === 'fav' ? favs : open.side === 'recent' ? recent : open.side === 'mine' ? base.filter(e => e.source === 'mine') : open.side === 'factory' ? base.filter(e => e.source !== 'mine')
      : open.side.startsWith('kind:') ? base.filter(e => e.kind === open.side.slice(5)) : open.side.startsWith('type:') ? base.filter(e => e.type === open.side.slice(5))
        : open.side.startsWith('coll:') ? base.filter(e => e.collections.includes(open.side.slice(5)))
          : open.side.startsWith('from:') ? base.filter(e => e.from === open.side.slice(5)) : open.side.startsWith('char:') ? base.filter(e => (e.character || []).includes(open.side.slice(5)))
            : open.side === 'all' ? base : [];
  const sortBy = pickerSort();
  el.querySelector('.sp-sort').value = sortBy;
  const sorted = sortBy !== 'listed' ? sortEntries([...list].sort(order), sortBy) : open.side === 'recent' && !q ? list : [...list].sort(q ? familiarFirst(order) : order);
  const groups = (q ? extras.map(g => ({ ...g, items: g.items.filter(x => `${x.name} ${x.note || ''}`.toLowerCase().includes(q.toLowerCase())) }))
    : open.side === 'all' ? extras : open.side.startsWith('extra:') ? [extras[+open.side.slice(6)]] : []).filter(g => g?.items.length);
  const row = (e, note, cls = '', tip = '') => {
    const acts = e.kind ? (opts.rowActions?.(e) || []) : [];
    return `<div class="sp-row${e.key === open.current ? ' on' : ''}${cls}" role="button" tabindex="-1" data-key="${esc(e.key)}" title="${esc(tip || `${e.name}${note ? ` · ${note}` : ''}${e.about ? `\n${e.about}` : ''}`)}">
      ${e.kind ? `<span class="sp-star${fav.has(e.key) ? ' on' : ''}" data-fav title="${fav.has(e.key) ? 'Liked: click to take it back' : 'Like it'}">${fav.has(e.key) ? '♥' : '♡'}</span>` : ''}
      <span class="nm">${esc(e.name)}</span>${note ? `<span class="note">${esc(note)}</span>` : ''}
      ${e.kind && opts.rowExtra ? `<span class="sp-extra">${opts.rowExtra(e) || ''}</span>` : ''}
      ${acts.map(a => `<span class="sp-act" data-row-act="${esc(a.act)}" title="${esc(a.title || '')}">${a.label}</span>`).join('')}</div>`;
  };
  // Beside a name: what the caller says, else a device sound's bank, "Synth" where instruments are mixed, a date.
  const noteOf = e => opts.rowNote?.(e) ?? [e.source === 'mine' && !DATED.has(e.kind) && e.kind !== 'sound' ? 'yours' : '',
    e.kind === 'sound' ? (e.instrument === 'synth' ? (many ? 'Synth' : '') : e.item?.bank) : '',
    e.version ? `v${e.version}` : '', // a shared song's version (docs/sharing.md)
    DATED.has(e.kind) && e.modified ? String(e.modified).slice(0, 10) : e.source === 'factory' && DATED.has(e.kind) ? 'factory' : '',
    e.kind === 'recording' ? e.tags[0] : '', e.kind === 'jam' && opts.kinds?.includes('song') ? 'jam, opens as a song' : ''].filter(Boolean).join(' · ');
  // Grouped by type (or kind, when several), except in Recent and a single type.
  const groupBy = kinds.length > 1 ? (e => kindLabel(e.kind)) : types.length > 1 ? (e => opts.typeName?.(e.type) || e.type) : () => '';
  const flat = sortBy !== 'listed' || (!q && (open.side === 'recent' || open.side.startsWith('type:'))) || !groupBy(sorted[0] || {});
  const byGroup = new Map();
  for (const e of sorted.slice(0, MAX_ROWS)) { const g = flat ? '' : q && kinds.length === 1 && e.kind === 'sound' && familiarRank(e.name) < Infinity ? 'Best matches' : groupBy(e); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(e); }
  el.querySelector('.sp-list').innerHTML = `
    ${groups.map(g => `<div class="sp-group">${esc(g.label)}</div><div class="sp-grid">${g.items.map(x => row(x, x.note)).join('')}</div>`).join('')}
    ${open.all === null ? `<div class="hint sp-empty">Loading ${esc(open.noun)}…</div>` : [...byGroup].map(([g, items]) =>
      `${g ? `<div class="sp-group">${esc(g)} <span>${items.length}</span></div>` : ''}<div class="sp-grid">${items.map(e => {
        const silent = e.kind === 'sound' && !on[e.instrument];
        return row(e, noteOf(e), silent ? ' silent' : '', e.kind === 'sound' ? `${e.name} · ${instrumentName(e.instrument)}${e.item?.bank ? ` · ${e.item.bank}` : ''}${silent ? ' · not connected' : ''}${e.about ? `\n${e.about}` : ''}` : '');
      }).join('')}</div>`).join('')}
    ${list.length > MAX_ROWS ? `<div class="hint sp-empty">${list.length - MAX_ROWS} more: search or pick a type.</div>` : ''}
    ${open.all && !list.length && !groups.length ? `<div class="hint sp-empty">${q ? `Nothing matches “${esc(q)}”.` : 'Nothing here.'}</div>` : ''}`;
  renderFoot(q ? list.length : null);
  el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
  el.querySelector('.sp-tile.on')?.scrollIntoView({ block: 'nearest' });
}

function renderFoot(found = null) {
  const { el, opts } = open;
  const own = opts.foot?.() || '';
  const step = opts.closeOnPick ? 'Click one to open it.' : 'Click one to use it; the arrow keys step through.';
  el.querySelector('.sp-foot').innerHTML = `${own ? `<div class="sp-actions">${own}</div>` : ''}<span class="hint">${found !== null ? `${found} found. ` : ''}${step} ♡ likes it.</span>`;
}

function itemOf(key) {
  for (const g of open.opts.extra || []) { const x = g.items.find(i => i.key === key); if (x) return x; }
  return open.all?.find(e => e.key === key) || null;
}
function pick(key) {
  const item = itemOf(key);
  if (!item) return;
  open.current = key;
  if (item.kind) markUsed(key);
  const { opts } = open;
  if (opts.closeOnPick) { closePicker(); opts.onPick(item); return; }
  opts.onPick(item);
  if (!open) return; // onPick closed it
  open.el.querySelectorAll('.sp-row').forEach(r => r.classList.toggle('on', r.dataset.key === key));
  open.el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
  renderFoot();
}
// Re-draw after the caller changed something the rows or foot show.
export const refreshPicker = () => { if (open) render(); };

// The row next to the one in use, in the direction of an arrow key (the grid has several columns).
function neighbour(dir) {
  const rows = [...open.el.querySelectorAll('.sp-row')];
  if (!rows.length) return null;
  const at = rows.findIndex(r => r.classList.contains('on'));
  if (at < 0) return rows[0];
  if (dir === 'left' || dir === 'right') return rows[Math.max(0, Math.min(rows.length - 1, at + (dir === 'right' ? 1 : -1)))];
  const here = rows[at].getBoundingClientRect(), sign = dir === 'down' ? 1 : -1;
  let best = null, bestScore = Infinity;
  for (const r of rows) {
    const b = r.getBoundingClientRect(), dy = (b.top - here.top) * sign;
    if (dy < 2) continue;
    const score = dy * 1000 + Math.abs(b.left - here.left);
    if (score < bestScore) { best = r; bestScore = score; }
  }
  return best || rows[at];
}

addEventListener('click', e => {
  if (!open || !open.el.contains(e.target)) return;
  const fav = e.target.closest('[data-fav]'), act = e.target.closest('[data-row-act]'), rowEl = e.target.closest('.sp-row');
  if (fav && rowEl) { const k = rowEl.dataset.key; setFavourite(k, !libraryState().fav.includes(k)); render(); return; }
  if (act && rowEl) { const x = itemOf(rowEl.dataset.key); if (x) open.opts.onRowAction?.(act.dataset.rowAct, x); return; }
  if (rowEl) { pick(rowEl.dataset.key); return; }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.close !== undefined) closePicker();
  else if (b.dataset.foot) open.opts.onFoot?.(b.dataset.foot);
  else if (b.dataset.inst) { open.inst = b.dataset.inst; render(); }
  else if (b.dataset.side) {
    // Choosing on the left ends a search: it shows that group.
    open.side = b.dataset.side;
    open.q = '';
    open.el.querySelector('.sp-search').value = '';
    render();
    open.el.querySelector('.sp-list').scrollTop = 0;
    open.el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
  }
});
addEventListener('change', e => {
  if (open && e.target.matches('.sound-picker .sp-sort')) { setPickerSort(e.target.value); open?.el.querySelector('.sp-search')?.focus(); }
});
addEventListener('input', e => {
  if (!open || !e.target.matches('.sound-picker .sp-search')) return;
  open.q = e.target.value;
  render();
});
addEventListener('keydown', e => {
  if (!open) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); return; }
  if (!open.el.contains(e.target)) return;
  if (e.key === 'Enter' && open.opts.closeOnPick) {
    const r = open.el.querySelector('.sp-row.on') || open.el.querySelector('.sp-row');
    if (r) { e.preventDefault(); pick(r.dataset.key); }
    return;
  }
  const dir = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
  if (!dir) return;
  if ((dir === 'left' || dir === 'right') && e.target.matches('.sp-search') && e.target.value) return; // moving in the text
  e.preventDefault();
  const r = neighbour(dir);
  if (!r) return;
  // Opening something (closeOnPick) only moves the highlight; Enter or a click opens it.
  if (open.opts.closeOnPick) { open.el.querySelectorAll('.sp-row').forEach(x => x.classList.toggle('on', x === r)); r.scrollIntoView({ block: 'nearest' }); }
  else pick(r.dataset.key);
}, true);
addEventListener('resize', () => { if (open) place(); });
