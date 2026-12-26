// The ⌘K palette (Nov 2026, a first version beside the picker; docs/command-palette.md): one search
// box on every tab over everything the Library has, plus commands. Empty, it shows what you used
// recently, a row per kind (choosing one narrows the box to it) and the commands. Enter opens a
// result through the messages the Library's Open sends; patterns, racks, recordings and
// collections open in the Library with their row chosen (`library-show`). The microKORG XL's
// sounds show only while the XL is connected and found (its editor's `xl-status` is 'ok').
//
// topbar.js loads this on the first ⌘K. paletteResults() has no DOM (tools/selftest.mjs).
import { loadLibrary, onLibraryChange, searchLibrary, familiarFirst, libraryState, markUsed, recentOf, kindLabel, SORTS } from './library.js';

const ORDER = ['song', 'jam', 'sound', 'pattern', 'clip', 'recording', 'collection', 'rack'];
const LABEL = k => (k === 'collection' ? 'Your collections' : kindLabel(k));
const az = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
const isXL = e => e.kind === 'sound' && e.instrument && e.instrument !== 'synth';
// What the palette offers at all: no factory collections (they're the Style menu's), no XL
// sounds unless it is connected.
const offered = (e, xl) => (e.kind !== 'collection' || e.source === 'mine') && ORDER.includes(e.kind) && (xl || !isXL(e));

// How well a result matches: yours first, then names with a word starting with what was typed,
// then the rest; its type starting with it ("bass": Bass sounds before a bass drum); Ostinato's own sounds before a device's (the XL's names often are their type:
// "BASS 1"); A–Z within each.
function ranked(list, q) {
  const ql = q.toLowerCase().trim(), first = ql.split(/\s+/)[0];
  const score = e => (e.source === 'mine' ? 0 : 10) + (!ql || e.name.toLowerCase().split(/[\s\-–:()]+/).some(w => w.startsWith(first)) ? 0 : 2) + (isXL(e) ? 1 : 0) + (ql && !String(e.type).toLowerCase().startsWith(first) ? 0.5 : 0);
  return list.map(e => [score(e), e]).sort((a, b) => a[0] - b[0] || (ql ? familiarFirst(() => 0)(a[1], b[1]) : 0) || (!ql && a[1].source === 'mine' ? (b[1].modified || 0) - (a[1].modified || 0) : 0) || az(a[1].name, b[1].name)).map(x => x[1]);
}
const cmdMatches = (c, q) => {
  const hay = `${c.name} ${c.words || ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
};

// entries: loadLibrary()'s; commands: [{ key, name, words?, keys? }]; q: the text typed.
// opts: state (favourites/recent), xl (the XL is connected), scope (a kind the box is narrowed to),
// perKind (rows per heading while typing), expand (a kind shown in full).
// → { groups: [{ id, title, rows: [{ type: 'entry', e } | { type: 'cmd', c } | { type: 'scope', kind, n }], more }], hiddenXL }
export function paletteResults(entries, commands, q = '', { state = { fav: [], recent: [] }, xl = false, scope = null, perKind = 8, expand = null, max = 200 } = {}) {
  const shown = entries.filter(e => offered(e, xl));
  const query = String(q || '').trim();
  const groups = [];
  const take = (id, title, list, n) => { if (list.length) groups.push({ id, title, rows: list.slice(0, n).map(e => ({ type: 'entry', e })), more: Math.max(0, list.length - n) }); };
  if (!query && !scope) {
    take('recent', 'Recently used', recentOf(shown, state, 8), 8);
    const kinds = ORDER.map(k => [k, shown.filter(e => e.kind === k).length]).filter(([, n]) => n);
    groups.push({ id: 'kinds', title: 'Go to', rows: kinds.map(([kind, n]) => ({ type: 'scope', kind, n })), more: 0 });
    if (commands.length) groups.push({ id: 'cmds', title: 'Commands', rows: commands.map(c => ({ type: 'cmd', c })), more: 0 });
    return { groups, hiddenXL: 0 };
  }
  const found = searchLibrary(shown, query);
  if (!scope) {
    const cmds = query ? commands.filter(c => cmdMatches(c, query)) : [];
    if (cmds.length) groups.push({ id: 'cmds', title: 'Commands', rows: cmds.map(c => ({ type: 'cmd', c })), more: 0 });
  }
  for (const k of scope ? [scope] : ORDER) take(k, LABEL(k), ranked(found.filter(e => e.kind === k), query), scope || expand === k ? max : perKind);
  const hiddenXL = query && !xl && (!scope || scope === 'sound') ? searchLibrary(entries.filter(isXL), query).length : 0;
  return { groups, hiddenXL };
}

// ---- in the page ----

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Where Enter takes a row.
const WHERE = { song: 'Song', jam: 'Song (Jam)', clip: 'Recent playing', pattern: 'Library', rack: 'Library', recording: 'Library', collection: 'Library' };
const whereOf = e => (e.kind === 'sound' ? (isXL(e) ? 'XL editor' : 'Sound Lab') : WHERE[e.kind] || 'Library');

const CMD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 H19 M13 6 L19 12 L13 18"/></svg>';
const cap = t => String(t).charAt(0).toUpperCase() + String(t).slice(1);
let ui = null;

export async function openPalette(env) {
  ui ||= build(env);
  ui.open();
}

function build({ STATIC, channel, typeIcon, tipsOn, setTips }) {
  const switchTo = view => parent.postMessage({ type: 'switch-view', view }, location.origin);
  const post = m => channel?.postMessage(m);
  const COMMANDS = [
    { key: 'arrange', name: 'Song: Arrange', words: 'timeline sequencer tracks sections', run: () => switchTo('arrange') },
    { key: 'jam', name: 'Song: Jam', words: 'loops', run: () => switchTo('jam') },
    { key: 'lab', name: 'Sound Lab', words: 'sounds ostinato synth edit', run: () => switchTo('lab') },
    ...(STATIC ? [] : [{ key: 'xl', name: 'microKORG XL editor', words: 'sounds synth edit', run: () => switchTo('instruments') }]),
    { key: 'library', name: 'Library', words: 'songs sounds patterns clips recordings', run: () => switchTo('library') },
    { key: 'recent', name: 'Recent playing', words: 'takes drawer capture', keys: '⌥R', run: () => parent.postMessage({ type: 'open-drawer' }, location.origin) },
    { key: 'new', name: 'New song…', words: 'start make', run: () => { switchTo('sequencer'); post({ type: 'new-song-dialog' }); } },
    { key: 'play', name: 'Play', words: 'start transport', run: () => post({ type: 'transport-cmd', cmd: 'play' }) },
    { key: 'stop', name: 'Stop', words: 'transport', run: () => post({ type: 'transport-cmd', cmd: 'stop' }) },
    { key: 'setup', name: 'Setup', words: 'keyboard knobs midi settings', run: () => document.querySelector('.setup-btn')?.click() },
    { key: 'transfer', name: 'Transfer', words: 'export import travel', run: () => document.querySelector('.xfer-btn')?.click() },
    ...(STATIC ? [] : [{ key: 'xl-find', name: 'Find the microKORG XL', words: 'synth connect midi', run: () => post({ type: 'xl-find' }) }]),
    // Sort: the order of the Library, the sound pickers and the Sound Lab's list together (each also has its own Sort menu).
    ...SORTS.map(([order, label]) => ({ key: `sort-${order}`, name: `Sort sounds and the Library: ${label}`, words: 'order sort date added new old alphabetical list',
      run: () => { post({ type: 'set-sort', place: 'library', order }); post({ type: 'set-sort', place: 'lab', order }); import('./picker.js').then(m => m.setPickerSort(order)); } })),
    { key: 'tips', get name() { return tipsOn() ? 'Hide tips' : 'Show tips'; }, words: 'help explain', run: () => setTips(!tipsOn()) },
  ];

  let entries = [], loaded = false, pending = false, xl = false, scope = null, sel = 0, flat = [], expand = null;
  channel?.addEventListener('message', ev => {
    if (ev.data?.type !== 'xl-status') return;
    const was = xl;
    xl = ev.data.kind === 'ok';
    if (was !== xl && dlg.open) render();
  });
  const load = async reload => {
    try { entries = await loadLibrary({ reload }); } catch { entries = []; }
    loaded = true;
    if (dlg.open) render();
    if (pending && dlg.open) choose(flat[sel]); // Enter pressed while the list was still loading
    pending = false;
  };
  onLibraryChange(() => load(true));

  const dlg = Object.assign(document.createElement('dialog'), { className: 'palette' });
  dlg.setAttribute('aria-label', 'Search everything');
  dlg.innerHTML = `<div class="pal-box"><span class="pal-scope" hidden></span><input type="search" class="pal-q" placeholder="Search songs, sounds, patterns, clips, commands…" autocomplete="off" spellcheck="false"></div>
    <div class="pal-list" role="listbox"></div>
    <p class="pal-foot tip">↑ ↓ to move, Enter to open, Esc to close. Opening something never loses work: what you had stays one Undo away.</p>`;
  document.body.append(dlg);
  const input = dlg.querySelector('.pal-q'), list = dlg.querySelector('.pal-list'), chip = dlg.querySelector('.pal-scope');

  function rowHTML(r, i) {
    const on = i === sel ? ' on' : '';
    if (r.type === 'cmd') return `<div class="pal-row${on}" role="option" data-i="${i}">${CMD_ICON}<span class="nm">${esc(r.c.name)}</span>${r.c.keys ? `<kbd>${esc(r.c.keys)}</kbd>` : ''}<span class="where">Command</span></div>`;
    if (r.type === 'scope') return `<div class="pal-row${on}" role="option" data-i="${i}">${typeIcon(r.kind)}<span class="nm">${esc(LABEL(r.kind))}</span><span class="note">${r.n}</span><span class="where">›</span></div>`;
    if (r.type === 'more') return `<div class="pal-row more${on}" role="option" data-i="${i}"><span class="nm">${r.n} more ${esc(LABEL(r.kind).toLowerCase())}…</span></div>`;
    const e = r.e, note = [e.type && e.type !== kindLabel(e.kind).replace(/s$/, '') ? cap(e.type) : '', e.kind === 'sound' ? e.from : e.source === 'factory' ? 'Factory' : ''].filter(Boolean).join(' · ');
    return `<div class="pal-row${on}" role="option" data-i="${i}">${typeIcon(e.kind === 'sound' ? e.type : e.kind)}<span class="nm">${esc(e.name)}</span><span class="note">${esc(note)}</span><span class="where">${esc(whereOf(e))}</span></div>`;
  }
  function render() {
    chip.hidden = !scope;
    chip.textContent = scope ? LABEL(scope) : '';
    if (!loaded) { list.innerHTML = '<p class="pal-empty">Loading…</p>'; flat = []; return; }
    const { groups, hiddenXL } = paletteResults(entries, COMMANDS, input.value, { state: libraryState(), xl, scope, expand });
    flat = [];
    let html = '';
    for (const g of groups) {
      html += `<div class="pal-head">${esc(g.title)}</div>`;
      for (const r of g.rows) { html += rowHTML(r, flat.length); flat.push(r); }
      if (g.more) { const r = { type: 'more', kind: g.id, n: g.more }; html += rowHTML(r, flat.length); flat.push(r); }
    }
    if (!flat.length) html = `<p class="pal-empty">Nothing matches “${esc(input.value.trim())}”.</p>`;
    if (hiddenXL) html += `<p class="pal-empty">${hiddenXL} microKORG XL sound${hiddenXL > 1 ? 's' : ''} match${hiddenXL > 1 ? '' : 'es'}. They show while the XL is connected${STATIC ? ' (at home)' : ''}.</p>`;
    sel = Math.min(sel, Math.max(0, flat.length - 1));
    list.innerHTML = html;
    list.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' });
  }
  const move = d => {
    if (!flat.length) return;
    sel = (sel + d + flat.length) % flat.length;
    list.querySelectorAll('.pal-row').forEach(el => el.classList.toggle('on', +el.dataset.i === sel));
    list.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' });
  };

  function choose(r) {
    if (!r) return;
    if (r.type === 'scope') { scope = r.kind; expand = null; input.value = ''; sel = 0; render(); input.focus(); return; }
    if (r.type === 'more') { if (scope) return; expand = r.kind; render(); return; }
    dlg.close();
    if (r.type === 'cmd') { r.c.run(); return; }
    const e = r.e;
    markUsed(e.key);
    if (e.kind === 'song') { post(e.source === 'factory' ? { type: 'open-song', demo: e.item.demo || true } : { type: 'open-song', file: e.file }); switchTo('sequencer'); }
    else if (e.kind === 'jam') { post({ type: 'open-jam', file: e.file }); switchTo('sequencer'); }
    else if (e.kind === 'sound' && !isXL(e)) { post({ type: 'open-instrument', key: e.key }); switchTo('lab'); }
    else if (e.kind === 'sound') { post({ type: 'open-program', data: [...e.item.sound.data], preview: { note: 60, ms: 450 } }); switchTo('instruments'); }
    else if (e.kind === 'clip') { parent.postMessage({ type: 'open-drawer' }, location.origin); post({ type: 'capture-open-clip', file: e.file }); }
    else { post({ type: 'library-show', key: e.key }); switchTo('library'); }
  }

  input.addEventListener('input', () => { sel = 0; expand = null; render(); });
  dlg.addEventListener('keydown', ev => {
    ev.stopPropagation(); // the page's own shortcuts stay out of it
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); move(ev.key === 'ArrowDown' ? 1 : -1); }
    else if (ev.key === 'Enter') { ev.preventDefault(); if (loaded) choose(flat[sel]); else pending = true; }
    else if (ev.key === 'Backspace' && scope && !input.value) { ev.preventDefault(); scope = null; sel = 0; render(); }
    else if ((ev.metaKey || ev.ctrlKey) && ev.code === 'KeyK') { ev.preventDefault(); dlg.close(); }
  });
  dlg.addEventListener('keyup', ev => ev.stopPropagation());
  dlg.addEventListener('click', ev => {
    if (ev.target === dlg) { dlg.close(); return; } // the backdrop
    const row = ev.target.closest('.pal-row');
    if (row) choose(flat[+row.dataset.i]);
  });
  dlg.addEventListener('mousemove', ev => {
    const row = ev.target.closest('.pal-row');
    if (row && +row.dataset.i !== sel) { sel = +row.dataset.i; list.querySelectorAll('.pal-row').forEach(el => el.classList.toggle('on', el === row)); }
  });

  if (!STATIC) post({ type: 'get-xl-status' });
  load(false);
  return {
    open() {
      if (dlg.open) { dlg.close(); return; }
      scope = null; expand = null; sel = 0; input.value = ''; pending = false;
      if (!STATIC) post({ type: 'get-xl-status' });
      render();
      dlg.showModal();
      input.focus();
    },
  };
}
