// The Library tab (phase 2 step 6 of the simplification plan; reworked after a review in Nov 2026,
// docs/library-review.md): everything in core/library.js on one page, to find, open, rename, remove,
// export and gather into collections. Down the left: search, Yours (the page opens there),
// Liked, Recently used, a tile per kind and your collections. Sounds add four menus above the
// list (Type, From, Style, Character). The microKORG XL's sounds (factory and yours) show only while
// the XL is connected and found (its editor's xl-status is 'ok'; the user's rule, Nov 2026). A click on a row opens it
// (Nov 2026, the user's wish; patterns, racks and collections, which don't open, are chosen), ⌘ / ⇧-click choose
// several (with a bar to act on them), Enter opens the one chosen, a double-click on your own thing's name renames it;
// ⋯ (or a right-click) holds the rest. Sort (top right) changes the order (setSort; the default stays as listed). Opening
// sends a thing to the tab that uses it (the messages those pages already take); clips open in
// Recent playing (the drawer, js/rec/).
import { syncRatings, loadLibrary, onLibraryChange, searchLibrary, familiarFirst, libraryState, setFavourite, markUsed, recentOf, KINDS, kindLabel, collectionSounds, SORTS, cleanSort, sortEntries } from '../core/library.js';
import { storage, audioBlob } from '../core/storage.js';
import { STATIC } from '../core/mode.js';
import { typeIcon } from '../core/picker.js';
import { typeRank } from '../core/catalog.js';
import { exportBundle } from '../core/transfer.js';
import { ROLES } from '../seq/model.js';
import { collectionFile } from '../lab/sounds.js';
import { icon } from '../core/icons.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
const PREFS = 'mkxl.library.prefs';
const DEFAULTS = { side: 'mine', type: '', from: '', style: '', char: '', sort: 'listed' };
const prefs = (() => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(PREFS)) }; } catch { return { ...DEFAULTS }; } })();
if (prefs.side === 'all' || prefs.side === 'kind:collection' || /^(type|from|char|coll):/.test(prefs.side) && !prefs.side.startsWith('coll:m:')) prefs.side = 'mine'; // the first Library's sides
delete prefs.source; delete prefs.xl; // the first Library's switches
const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* storage unavailable */ } };
function toast(text, kind = '', undo = null) {
  const el = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: text });
  if (undo) {
    const b = Object.assign(document.createElement('button'), { className: 'ghost small', textContent: 'Undo' });
    b.onclick = () => { el.remove(); undo(); };
    el.append(' ', b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : undo ? 8000 : 3500);
}

let all = [], renaming = null, naming = null, playing = null, rows = [];
const picked = new Set();
let anchor = null; // the row a ⇧-click selects from
const MAX_ROWS = 400;
const typeName = (e, t = e.type) => (e.kind === 'pattern' ? ROLES[t] || t : t);
// Each kind is saved in one storage kind.
const STORE = { song: 'sequences', sound: 'instruments', rack: 'instruments', jam: 'instruments', collection: 'instruments', pattern: 'patterns', clip: 'clips', recording: 'audio' };
const CHANGED = { sequences: 'sequences-changed', instruments: 'instruments-changed', patterns: 'patterns-changed', clips: 'clips-changed', audio: 'recordings-changed' };
const canEdit = e => e.source === 'mine' && !!e.file && !(e.kind === 'sound' && e.instrument !== 'synth');
const patchOf = e => (e.kind === 'sound' ? e.item.sound?.patch : e.item.patch); // a sound's item is its catalog entry
const canCollect = e => e.kind === 'sound' && e.instrument === 'synth';
const LISTED = KINDS.map(k => k[0]).filter(k => k !== 'collection'); // collections are on the left (yours) or the Style menu (factory)
const az = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
const myColls = () => all.filter(e => e.kind === 'collection' && e.source === 'mine').sort((a, b) => az(a.name, b.name));
const collOf = side => all.find(e => e.key === `collection:${side.slice(5)}`);

async function load(reload = false) {
  try { all = await loadLibrary({ reload }); } catch (err) { all = []; toast(`Couldn't read the library: ${err.message}`, 'err'); }
  for (const k of [...picked]) if (!all.some(e => e.key === k)) picked.delete(k);
  if (prefs.side.startsWith('coll:') && !collOf(prefs.side) && all.length) { prefs.side = 'mine'; savePrefs(); }
  render();
}

// ---- what's shown ----

// Everything the lists draw from: the XL's factory sounds only with the switch on, collections never.
// The XL's sounds, factory and yours: shown only while the XL is found (the editor answers get-xl-status).
const isXL = e => e.kind === 'sound' && !!e.instrument && e.instrument !== 'synth';
let xlOn = false;
channel?.addEventListener('message', ev => { if (ev.data?.type === 'xl-status' && (ev.data.kind === 'ok') !== xlOn) { xlOn = ev.data.kind === 'ok'; render(); } });
if (!STATIC) channel?.postMessage({ type: 'get-xl-status' });
const shown = e => xlOn || !isXL(e);
const listable = () => all.filter(e => LISTED.includes(e.kind) && shown(e));
const soundFilter = e => (!prefs.type || e.type === prefs.type) && (!prefs.from || e.from === prefs.from)
  && (!prefs.style || e.collections.includes(prefs.style)) && (!prefs.char || e.character.includes(prefs.char));
const isSounds = () => prefs.side === 'kind:sound' && !$('#q').value.trim();

const DATED = new Set(['song', 'clip', 'recording', 'jam']);
const newest = (a, b) => String(b.modified || '').localeCompare(String(a.modified || '')) || az(a.name, b.name);
const byType = (a, b) => typeRank(a.type) - typeRank(b.type) || az(a.type, b.type) || az(a.name, b.name);
const kindIndex = e => KINDS.findIndex(k => k[0] === e.kind);

// The list as groups: [{ title, items }] (one untitled group when headings wouldn't help).
// The Sort menu's order on top of the usual one (As listed changes nothing).
function groups() {
  const gs = listedGroups(), order = cleanSort(prefs.sort);
  return order === 'listed' ? gs : gs.map(g => ({ ...g, items: sortEntries(g.items, order) }));
}
// For a command palette or anything else: change the Library's order ('listed', 'newest', 'oldest', 'az').
export function setSort(order) { prefs.sort = cleanSort(order); savePrefs(); render(); }
channel?.addEventListener('message', ev => { if (ev.data?.type === 'set-sort' && ev.data.place === 'library') setSort(ev.data.order); }); // from any tab
function listedGroups() {
  const q = $('#q').value.trim(), s = prefs.side, base = listable();
  const byKind = (list, sort) => KINDS.filter(([k]) => list.some(e => e.kind === k))
    .map(([k, label]) => ({ title: label, items: list.filter(e => e.kind === k).sort(sort(k)) }));
  const yoursFirst = (list, sort) => {
    const mine = list.filter(e => e.source === 'mine').sort(sort), factory = list.filter(e => e.source !== 'mine').sort(sort);
    return mine.length && factory.length ? [{ title: 'Yours', items: mine }, { title: 'Factory', items: factory }] : [{ title: '', items: [...mine, ...factory] }];
  };
  if (q) return byKind(searchLibrary(base, q), () => (a, b) => (a.source === b.source ? 0 : a.source === 'mine' ? -1 : 1) || (DATED.has(a.kind) ? newest(a, b) : familiarFirst(byType)(a, b)));
  if (s === 'mine') return byKind(base.filter(e => e.source === 'mine'), () => newest);
  if (s === 'fav') { const fav = new Set(libraryState().fav); return byKind(all.filter(e => fav.has(e.key) && e.kind !== 'collection' && shown(e)), k => (DATED.has(k) ? newest : byType)); }
  if (s === 'recent') return [{ title: '', items: recentOf(all.filter(e => e.kind !== 'collection' && shown(e)), libraryState(), 40) }];
  if (s.startsWith('coll:')) return [{ title: '', items: collectionSounds(all, collOf(s)) }];
  if (s.startsWith('kind:')) {
    const k = s.slice(5), list = base.filter(e => e.kind === k && (k !== 'sound' || soundFilter(e)));
    return yoursFirst(list, DATED.has(k) ? newest : byType);
  }
  return [];
}

// ---- drawing ----

function render() {
  const q = $('#q').value.trim(), base = listable(), state = libraryState(), fav = new Set(state.fav);
  const tile = (key, pic, label, n, extra = '') => `<button class="sp-tile${!q && prefs.side === key ? ' on' : ''}" data-side="${esc(key)}"${extra}>${typeIcon(pic)}<b>${esc(label)}</b><span>${n}</span></button>`;
  const mineN = base.filter(e => e.source === 'mine').length;
  const favN = all.filter(e => fav.has(e.key) && e.kind !== 'collection' && shown(e)).length;
  const recN = recentOf(all.filter(e => e.kind !== 'collection' && shown(e)), state, 40).length;
  const kindN = k => base.filter(e => e.kind === k).length;
  const colls = myColls();
  $('#sides').innerHTML = `${tile('mine', 'mine', 'Yours', mineN)}${tile('fav', 'fav', 'Liked', favN)}${tile('recent', 'recent', 'Recently used', recN)}
    <h4>Kinds</h4>${LISTED.filter(k => kindN(k) || k === 'sound').map(k => tile(`kind:${k}`, k, kindLabel(k), kindN(k))).join('')}
    <h4>Your collections</h4>${colls.map(c => tile(`coll:${c.key.slice(11)}`, 'coll', c.name, collectionSounds(all, c).length)).join('')}
    ${naming === 'new' ? `<input class="lib-newcoll" id="new-coll" maxlength="40" placeholder="Name it, then Enter" aria-label="New collection's name">`
      : `<button class="ghost small lib-addcoll" id="add-coll" title="A set of sounds of your own: for a song, or ones you like together">+ New collection</button>`}`;
  if (naming === 'new') $('#new-coll')?.focus();

  // The heading and what's under it: the sound menus, a collection's own buttons.
  const s = prefs.side, coll = !q && s.startsWith('coll:') ? collOf(s) : null;
  const kind = s.startsWith('kind:') ? s.slice(5) : null;
  $('#heading').innerHTML = coll && naming === 'rename-coll' ? `<input class="lib-rename" id="coll-name" value="${esc(coll.name)}" maxlength="40" aria-label="The collection's new name">`
    : esc(q ? `Search: ${q}` : s === 'mine' ? 'Yours' : s === 'fav' ? 'Liked' : s === 'recent' ? 'Recently used' : coll ? coll.name : kind ? kindLabel(kind) : '');
  if (coll && naming === 'rename-coll') { const i = $('#coll-name'); i.focus(); i.select(); }
  const gs = groups(), count = gs.reduce((n, g) => n + g.items.length, 0);
  $('#count').textContent = String(count);
  $('#sort').innerHTML = SORTS.map(([v, label]) => `<option value="${v}"${v === cleanSort(prefs.sort) ? ' selected' : ''}>Sort: ${label}</option>`).join('');
  renderTools(coll, kind, q);

  // The rows.
  rows = gs.flatMap(g => g.items);
  const showHeads = gs.length > 1 || gs[0]?.title === 'Yours';
  const oneKind = !!kind || !!coll || showHeads && !gs.some(g => g.title === 'Yours'); // the kind is in the heading
  let left = MAX_ROWS, html = '';
  for (const g of gs) {
    if (left <= 0) break;
    if (showHeads && g.title) html += `<div class="lib-group">${esc(g.title)}<span>${g.items.length}</span></div>`;
    html += g.items.slice(0, left).map(e => rowHTML(e, fav.has(e.key), coll, oneKind)).join('');
    left -= g.items.length;
  }
  if (count > MAX_ROWS) html += `<div class="hint lib-more">${count - MAX_ROWS} more: search, or narrow it with the menus above.</div>`;
  if (!count) html += `<div class="hint lib-more">${emptyText(q, s, coll, kind)}</div>`;
  $('#list').innerHTML = html;
  if (renaming) { const i = $('#list .lib-rename'); i?.focus(); i?.select(); }
  renderSel();
}

function emptyText(q, s, coll, kind) {
  if (!all.length) return 'Loading…';
  if (q) return `Nothing matches “${esc(q)}”.`;
  if (s === 'mine') return `Nothing of yours yet. Songs you save, sounds you save in the Sound Lab, takes you keep from Recent playing and your recordings all come here. <button class="ghost small" data-side="kind:sound">Browse the sounds</button>`;
  if (s === 'fav') return 'Nothing liked yet: ♡ on any row (here, in a picker, or ♥ beside a sound\'s name in the Sound Lab) likes it. What you like comes first in every picker, and Ask AI leans towards the sounds you like.';
  if (s === 'recent') return 'Nothing opened or chosen yet.';
  if (coll) return 'No sounds in it yet. Choose sounds (⌘-click for several) and use Add to collection, or ⋯ on a sound.';
  if (kind === 'sound' && (prefs.type || prefs.from || prefs.style || prefs.char)) return 'No sound fits all of those. <button class="ghost small" data-clear-filters>Clear the menus</button>';
  return 'Nothing here.';
}

function renderTools(coll, kind, q) {
  const tools = $('#tools');
  // Said, not hidden (status, so not a tip): how many XL sounds are left out (of a search's matches, or of Sounds) and why.
  const xlN = xlOn || STATIC ? 0 : (q ? searchLibrary(all.filter(isXL), q) : all.filter(isXL)).length;
  const xlSwitch = xlN && (kind === 'sound' || q) ? `<span class="hint lib-xl">${xlN} microKORG XL sound${xlN > 1 ? 's' : ''}${q ? ' match' + (xlN > 1 ? '' : 'es') : ''}: they show while the XL is connected.</span>` : '';
  if (coll) {
    tools.innerHTML = `${coll.about ? `<span class="hint lib-about">${esc(coll.about)}</span>` : ''}
      <button class="small" data-coll-act="song" title="Start a new song from these sounds (up to 8), with a first part written for each">♪ New song</button>
      <button class="ghost small" data-coll-act="song-empty" title="Start a new song with a track for each of these sounds (up to 8) and nothing on them">Empty tracks</button>
      <button class="ghost small" data-coll-act="rename">Rename</button>
      <button class="ghost small" data-coll-act="delete" title="${STATIC ? 'Delete it' : 'Remove it (moved to a deleted/ folder)'}; its sounds stay">Remove collection</button>`;
  } else if (kind === 'sound' && !q) {
    const listed = listable().filter(e => e.kind === 'sound');
    // Each menu counts the sounds the other three let through, so its numbers match the list.
    const others = key => listed.filter(e => (key === 'type' || !prefs.type || e.type === prefs.type) && (key === 'from' || !prefs.from || e.from === prefs.from)
      && (key === 'style' || !prefs.style || e.collections.includes(prefs.style)) && (key === 'char' || !prefs.char || e.character.includes(prefs.char)));
    const sounds = listed;
    const menu = (id, label, values, current, n) => `<select id="${id}" aria-label="${label}"><option value="">${label}: any</option>${values.filter(v => v === current || n(v)).map(v => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(v)} (${n(v)})</option>`).join('')}</select>`;
    const uniq = f => [...new Set(sounds.flatMap(f))];
    tools.innerHTML = `${menu('f-type', 'Type', uniq(e => [e.type]).sort((a, b) => typeRank(a) - typeRank(b) || az(a, b)), prefs.type, v => others('type').filter(e => e.type === v).length)}
      ${menu('f-from', 'From', uniq(e => (e.from ? [e.from] : [])).sort((a, b) => (b === 'Yours') - (a === 'Yours') || az(a, b)), prefs.from, v => others('from').filter(e => e.from === v).length)}
      ${menu('f-style', 'Style', uniq(e => e.collections).filter(t => !myColls().some(c => c.name === t)).sort(az), prefs.style, v => others('style').filter(e => e.collections.includes(v)).length)}
      ${menu('f-char', 'Character', uniq(e => e.character).sort(az), prefs.char, v => others('char').filter(e => e.character.includes(v)).length)}
      ${prefs.type || prefs.from || prefs.style || prefs.char ? '<button class="ghost small" data-clear-filters title="Clear the four menus">✕ Clear</button>' : ''}
      <span class="spacer"></span>${xlSwitch}`;
  } else tools.innerHTML = xlSwitch ? `<span class="spacer"></span>${xlSwitch}` : '';
  tools.hidden = !tools.innerHTML.trim();
}

// ▶ on a row: hear it here without leaving the Library (library/preview.js, loaded on first use;
// recordings play in the <audio> element). `hearing` is the row sounding (or being got ready).
const canHear = e => e.kind === 'recording' || (e.kind === 'sound' && e.instrument === 'synth') || ['pattern', 'clip', 'song'].includes(e.kind);
let hearing = null, previewer = null;
const markHearing = key => {
  hearing = key;
  document.querySelectorAll('#list .lib-play').forEach(b => {
    const on = b.closest('.lib-row')?.dataset.key === key;
    b.classList.toggle('on', on);
    b.innerHTML = icon(on ? 'stop' : 'play');
    b.title = on ? 'Stop' : b.dataset.tip;
  });
};
async function hear(e) {
  if (e.kind === 'recording') { previewer?.stop(); play(e); return; }
  if (playing) { $('#player').pause(); playing = null; }
  if (!previewer) { previewer = await import('./preview.js'); previewer.onPreview(markHearing); }
  if (hearing !== e.key) markHearing(e.key); // straight away: a song takes a moment to get ready
  markUsed(e.key);
  try {
    const { missing } = await previewer.play(e);
    if (missing?.length) toast(`Not heard here: ${missing.join(', ')} (hardware). Open it in Song for those.`);
  } catch (err) { toast(`Couldn't play it: ${err.message}`, 'err'); markHearing(null); }
}
function stopPreview() { previewer?.stop(); if (playing) { $('#player').pause(); playing = null; } markHearing(null); }
const hearTip = e => ({ sound: 'Hear it: a short phrase', pattern: 'Hear it: twice round, on a sound for its part', clip: 'Hear it as you played it',
  song: 'Hear it from the top (a demo or your own song) without opening it', recording: 'Play it' }[e.kind] || 'Hear it');

function mainAct(e) {
  if (e.kind === 'song' || e.kind === 'jam') return ['open', 'Open in Song', e.kind === 'jam' ? 'Open it in Song, as a song in the Jam view' : 'Open it in Song'];
  if (e.kind === 'sound') return ['open', 'Edit sound', e.instrument === 'synth' ? 'Open it in the Sound Lab' : 'Open it in the microKORG XL editor'];
  if (e.kind === 'clip') return ['open', 'Open', 'Open it in Recent playing: loop it, trim it, save part of it'];
  return null; // recordings play with ▶; // patterns and racks are used from a track (its Pattern menu, its FX in the Mixer)
}

function rowHTML(e, isFav, coll, oneKind) {
  const date = DATED.has(e.kind) || e.source === 'mine' ? (e.modified ? String(e.modified).slice(0, 10) : '') : '';
  const sub = [oneKind ? '' : kindLabel(e.kind).replace(/s$/, ''), e.kind === 'sound' || e.kind === 'pattern' ? typeName(e) : '', e.kind === 'sound' ? e.from : '', e.source === 'factory' && e.kind !== 'sound' ? 'factory' : '']
    .filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');
  const detail = e.about || (e.kind === 'pattern' || e.kind === 'rack' || e.kind === 'clip' || e.kind === 'jam' ? e.tags.join(', ') : '');
  const main = mainAct(e);
  const tip = main ? `Click: ${main[2].replace(/^./, c => c.toLowerCase())}. ⌘ or ⇧-click to choose several` : 'Click to choose it (⌘ or ⇧ for several); ⋯ for what you can do with it';
  return `<div class="lib-row${picked.has(e.key) ? ' picked' : ''}" data-key="${esc(e.key)}" title="${esc(tip)}">
    <button class="lib-star${isFav ? ' on' : ''}" data-act="fav" title="${isFav ? 'Liked: click to take it back' : 'Like it'}">${isFav ? '♥' : '♡'}</button>
    ${canHear(e) ? `<button class="ghost small lib-play${hearing === e.key ? ' on' : ''}" data-act="hear" data-tip="${esc(hearTip(e))}" title="${esc(hearing === e.key ? 'Stop' : hearTip(e))}" aria-label="Hear ${esc(e.name)}">${icon(hearing === e.key ? 'stop' : 'play')}</button>` : '<span></span>'}
    <span class="lib-ic">${typeIcon(e.kind === 'sound' || e.kind === 'pattern' ? e.type : e.kind)}</span>
    <span class="lib-namecell">${renaming === e.key ? `<input class="lib-rename" data-act="rename-input" value="${esc(e.name)}" maxlength="40" aria-label="New name">`
      : `<span class="lib-name" title="${esc(e.name)}">${esc(e.name)}</span>`}<span class="lib-sub">${esc(sub)}</span></span>
    <span class="lib-detail" title="${esc(detail)}">${esc(detail)}</span>
    <span class="lib-date">${e.version ? `<i class="lib-ver" title="Shared version ${e.version} (docs/sharing.md)">v${e.version}</i> ` : ''}${esc(date)}</span>
    <span class="lib-acts">${main ? `<button class="ghost small" data-act="${main[0]}" title="${esc(main[2])}">${main[1]}</button>` : ''}<button class="ghost small lib-dots" data-act="menu" title="More" aria-label="More for ${esc(e.name)}">⋯</button></span>
  </div>`;
}

function renderSel() {
  const list = all.filter(e => picked.has(e.key)), bar = $('#selbar');
  bar.hidden = list.length < 2;
  if (bar.hidden) return;
  const collect = list.filter(canCollect).length, exp = list.filter(exportable).length, del = list.filter(canEdit).length;
  bar.innerHTML = `<b>${list.length} chosen</b>
    ${collect ? `<button class="ghost small" data-sel="collect">Add to collection…</button>` : ''}
    ${exp ? `<button class="ghost small" data-sel="export" title="Download your own ones among them as one file (Transfer → Import reads it)${exp < list.length ? `; ${list.length - exp} factory or XL ones are left out` : ''}">Export${exp < list.length ? ` ${exp}` : ''}</button>` : ''}
    ${del ? `<button class="ghost small" data-sel="remove" title="${STATIC ? 'Delete' : 'Remove (moved to a deleted/ folder)'} your own ones among them">Remove${del < list.length ? ` ${del}` : ''}</button>` : ''}
    <span class="spacer"></span><button class="ghost small" data-sel="clear" title="Esc">✕</button>`;
}
const exportable = e => e.source === 'mine' && e.file && !(e.kind === 'sound' && e.instrument !== 'synth');

// ---- the ⋯ menu ----

function menuItems(e) {
  const coll = prefs.side.startsWith('coll:') ? collOf(prefs.side) : null;
  const items = [];
  if (canCollect(e)) {
    for (const c of myColls()) if (c !== coll) items.push(['collect', `Add to “${c.name}”`, c.key]);
    items.push(['collect-new', 'Add to a new collection…']);
    if (coll) items.push(['uncollect', `Take out of “${coll.name}”`]);
  }
  if (e.kind === 'clip') items.push(['put', '→ Song…']);
  if (e.kind === 'recording') items.push(['download', 'Download'], ['spectro', 'Spectrogram…']);
  if (canEdit(e) && e.kind !== 'recording') items.push(['rename', 'Rename']);
  if (exportable(e)) items.push(['export', 'Export…']);
  if (canEdit(e)) items.push(['del', STATIC ? 'Delete' : 'Remove']);
  if (!items.length) items.push(['none', e.kind === 'pattern' ? 'Factory patterns are used from a track’s Pattern menu' : e.kind === 'rack' ? 'Racks are used from a track’s FX in the Mixer, or Master FX' : 'Nothing else to do with it']);
  return items;
}
function openMenu(e, x, y) {
  closeMenu();
  const m = Object.assign(document.createElement('div'), { className: 'ctx-menu lib-menu', role: 'menu' });
  m.innerHTML = `<div class="ctx-title">${esc(e.name)}</div>${menuItems(e).map(([act, label, arg]) => `<button role="menuitem" data-menu="${act}" ${arg ? `data-arg="${esc(arg)}"` : ''} ${act === 'none' ? 'disabled' : ''}>${esc(label)}</button>`).join('')}`;
  m.dataset.key = e.key;
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  m.querySelector('button:not([disabled])')?.focus();
}
const closeMenu = () => document.querySelector('.lib-menu')?.remove();

// ---- actions ----

const switchTo = view => parent.postMessage({ type: 'switch-view', view }, location.origin);
async function openEntry(e) {
  markUsed(e.key);
  if (e.kind === 'song') { channel?.postMessage(e.source === 'factory' ? { type: 'open-song', demo: e.item.demo || true } : { type: 'open-song', file: e.file }); switchTo('sequencer'); }
  else if (e.kind === 'jam') { channel?.postMessage({ type: 'open-jam', file: e.file }); switchTo('sequencer'); } // as a song, in its Jam view
  else if (e.kind === 'sound' && e.instrument === 'synth') { channel?.postMessage({ type: 'open-instrument', key: e.key }); switchTo('lab'); }
  else if (e.kind === 'sound') {
    if (STATIC) { toast('The microKORG XL editor needs the server at home.', 'err'); return; }
    channel?.postMessage({ type: 'open-program', data: [...e.item.sound.data], preview: { note: 60, ms: 450 } }); switchTo('instruments');
  } else if (e.kind === 'clip') { parent.postMessage({ type: 'open-drawer' }, location.origin); channel?.postMessage({ type: 'capture-open-clip', file: e.file }); }
  else if (e.kind === 'recording') hear(e);
}

async function play(e) {
  const player = $('#player');
  if (playing === e.key) { player.pause(); playing = null; markHearing(null); return; }
  try {
    const url = e.source === 'factory' ? URL.createObjectURL(await audioBlob(e.file)) : await storage.audioUrl(e.file);
    player.src = url;
    await player.play();
    playing = e.key;
    markUsed(e.key);
    markHearing(e.key);
  } catch (err) { toast(`Couldn't play it: ${err.message}`, 'err'); playing = null; markHearing(null); }
}
$('#player').addEventListener('ended', () => { playing = null; markHearing(null); });

async function download(e) {
  const blob = e.source === 'factory' ? await audioBlob(e.file) : await storage.get('audio', e.file);
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: e.file.replace(/^factory\//, '') }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Removing keeps what's needed to save it again, so the toast's Undo can bring it back.
async function snapshot(e) {
  const kind = STORE[e.kind];
  if (kind === 'sequences') return storage.get('sequences', e.file);
  if (kind === 'instruments') return patchOf(e);
  if (kind === 'audio') return (await storage.get('audio', e.file)).arrayBuffer();
  if (kind === 'patterns') { const { id, file, source, ...p } = e.item; return p; }
  return e.item; // clips
}
async function remove(list) {
  list = list.filter(canEdit);
  if (!list.length) return;
  const kept = [];
  try {
    for (const e of list) {
      const value = await snapshot(e).catch(() => null);
      await storage.remove(STORE[e.kind], e.file);
      kept.push({ e, value });
      picked.delete(e.key);
    }
  } catch (err) { toast(`Couldn't remove it: ${err.message}`, 'err'); }
  for (const k of new Set(kept.map(x => STORE[x.e.kind]))) channel?.postMessage({ type: CHANGED[k] });
  if (!kept.length) return;
  const undoable = kept.filter(x => x.value);
  toast(kept.length === 1 ? `Removed "${kept[0].e.name}".` : `Removed ${kept.length} things.`, '', undoable.length ? async () => {
    try {
      for (const { e, value } of undoable) {
        const kind = STORE[e.kind];
        if (kind === 'audio') await storage.save('audio', value, e.file.replace(/\.wav$/, ''));
        else if (kind === 'clips') { const { file, ...c } = value; await storage.save('clips', c); }
        else await storage.save(kind, value);
      }
      for (const k of new Set(undoable.map(x => STORE[x.e.kind]))) channel?.postMessage({ type: CHANGED[k] });
      toast('Brought back.', 'ok');
    } catch (err) { toast(`Couldn't bring it back: ${err.message}`, 'err'); }
  } : null);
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
      const p = structuredClone(patchOf(e));
      if (e.kind === 'jam') { p.title = name; p.name = `Jam: ${name}`; if (p.jam) p.jam.name = name; }
      else if (e.kind === 'collection') { p.title = name; p.name = `Collection: ${name}`; }
      else p.name = name;
      if (others.some(x => x.file !== e.file && x.name === p.name)) throw new Error(`something is already called "${name}"`);
      const file = await storage.save('instruments', p);
      if (file !== e.file) await storage.remove('instruments', e.file);
      if (e.kind === 'collection' && prefs.side === `coll:${e.key.slice(11)}`) { prefs.side = `coll:m:${file}`; savePrefs(); }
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

async function exportList(list) {
  const only = { sequences: [], instruments: [], patterns: [], clips: [], audio: [] };
  for (const e of list.filter(exportable)) only[STORE[e.kind]]?.push(e.file);
  try {
    const { name, counts } = await exportBundle({ only });
    toast(`Downloaded "${name}" (${counts.songs + counts.instruments + counts.patterns + counts.clips} things, ${counts.recordings} recordings). Transfer → Import reads it.`, 'ok');
  } catch (err) { toast(`Couldn't export: ${err.message}`, 'err'); }
}

// ---- your collections ----

const soundRef = e => ({ name: e.name, mine: e.source === 'mine' });
async function saveColl(title, sounds, about, replaceFile = null) {
  const file = await storage.save('instruments', collectionFile(title, sounds, about));
  if (replaceFile && replaceFile !== file) await storage.remove('instruments', replaceFile).catch(() => {});
  channel?.postMessage({ type: 'instruments-changed' });
  return file;
}
// Add sounds to one of your collections (c), or to a new one called `title`. Undo puts it back as it was.
async function addTo(c, sounds, title = null) {
  sounds = sounds.filter(canCollect);
  if (!sounds.length) return;
  try {
    if (c) {
      const before = c.item.patch, has = before.sounds || [];
      const fresh = sounds.filter(e => !has.some(s => s.name === e.name && !!s.mine === (e.source === 'mine')));
      if (!fresh.length) { toast(`Already in “${c.name}”.`); return; }
      if (has.length + fresh.length > 32) throw new Error('a collection holds 32 sounds');
      await saveColl(c.name, [...has, ...fresh.map(soundRef)], before.about, c.file);
      toast(fresh.length === 1 ? `Added "${fresh[0].name}" to “${c.name}”.` : `Added ${fresh.length} sounds to “${c.name}”.`, 'ok', () => saveColl(before.title || c.name, has, before.about, c.file));
    } else {
      const name = String(title || '').trim().slice(0, 40);
      if (!name) return;
      if (myColls().some(x => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`a collection is already called "${name}"`);
      const file = await saveColl(name, sounds.slice(0, 32).map(soundRef));
      toast(`Made the collection “${name}” with ${Math.min(32, sounds.length)} sound${sounds.length > 1 ? 's' : ''}.`, 'ok', async () => { await storage.remove('instruments', file); channel?.postMessage({ type: 'instruments-changed' }); });
    }
  } catch (err) { toast(`Couldn't add: ${err.message}`, 'err'); }
}
async function takeOut(c, list) {
  const before = c.item.patch, has = before.sounds || [];
  const left = has.filter(s => !list.some(e => e.name === s.name && !!s.mine === (e.source === 'mine')));
  try {
    await saveColl(c.name, left, before.about, c.file);
    for (const e of list) picked.delete(e.key);
    toast(list.length === 1 ? `Took "${list[0].name}" out of “${c.name}”.` : `Took ${list.length} sounds out of “${c.name}”.`, '', () => saveColl(c.name, has, before.about, c.file));
  } catch (err) { toast(`Couldn't change it: ${err.message}`, 'err'); }
}
// Asks for a collection: a small menu of yours plus a new one (the selection bar's Add to collection…).
function chooseCollection(anchorEl, sounds) {
  closeMenu();
  const m = Object.assign(document.createElement('div'), { className: 'ctx-menu lib-menu', role: 'menu' });
  m.innerHTML = `<div class="ctx-title">Add ${sounds.length} sound${sounds.length > 1 ? 's' : ''} to</div>${myColls().map(c => `<button data-menu="collect" data-arg="${esc(c.key)}">${esc(c.name)}</button>`).join('')}<button data-menu="collect-new">A new collection…</button>`;
  m.dataset.many = '1';
  document.body.append(m);
  const r = anchorEl.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, innerWidth - m.offsetWidth - 4)}px`;
  m.style.top = `${r.bottom + 4}px`;
  m.querySelector('button')?.focus();
}
let pendingNew = null; // sounds waiting for a new collection's name
function askNewCollection(sounds) { pendingNew = sounds; naming = 'new'; render(); }

async function collectionAction(act) {
  const c = collOf(prefs.side);
  if (!c) return;
  if (act === 'song' || act === 'song-empty') {
    const { normalizePatch } = await import('../lab/patch.js');
    const sounds = collectionSounds(all, c).map(e => ({ name: e.name, type: e.type, patch: normalizePatch(e.item.sound.patch).patch }));
    if (!sounds.length) { toast('This collection has no sounds yet.'); return; }
    markUsed(c.key);
    channel?.postMessage({ type: 'new-song-from-sounds', title: c.name, sounds, parts: act === 'song' });
    switchTo('sequencer');
  } else if (act === 'rename') { naming = 'rename-coll'; render(); }
  else if (act === 'delete') {
    const patch = c.item.patch;
    try {
      await storage.remove('instruments', c.file);
      prefs.side = 'mine'; savePrefs();
      channel?.postMessage({ type: 'instruments-changed' });
      toast(`Removed the collection “${c.name}” (its sounds stay).`, '', async () => { const f = await saveColl(patch.title || c.name, patch.sounds || [], patch.about); prefs.side = `coll:m:${f}`; savePrefs(); });
    } catch (err) { toast(`Couldn't remove it: ${err.message}`, 'err'); }
  }
}

// ---- choosing rows ----

function choose(e, ev) {
  if (ev.shiftKey && anchor) {
    const a = rows.findIndex(x => x.key === anchor), b = rows.findIndex(x => x.key === e.key);
    if (a >= 0 && b >= 0) { if (!(ev.metaKey || ev.ctrlKey)) picked.clear(); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) picked.add(rows[i].key); }
  } else if (ev.metaKey || ev.ctrlKey) { if (picked.has(e.key)) picked.delete(e.key); else picked.add(e.key); anchor = e.key; }
  else { picked.clear(); picked.add(e.key); anchor = e.key; }
  document.querySelectorAll('#list .lib-row').forEach(r => r.classList.toggle('picked', picked.has(r.dataset.key)));
  renderSel();
}
function step(d) {
  const i = rows.findIndex(x => x.key === anchor), e = rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + d))];
  if (!e) return;
  picked.clear(); picked.add(e.key); anchor = e.key;
  document.querySelectorAll('#list .lib-row').forEach(r => r.classList.toggle('picked', picked.has(r.dataset.key)));
  document.querySelector(`#list .lib-row[data-key="${CSS.escape(e.key)}"]`)?.scrollIntoView({ block: 'nearest' });
  renderSel();
}
const pickedList = () => rows.filter(e => picked.has(e.key));

// ---- events ----

document.addEventListener('click', ev => {
  const side = ev.target.closest('[data-side]');
  if (side) {
    prefs.side = side.dataset.side;
    $('#q').value = ''; picked.clear(); anchor = null; naming = null;
    savePrefs(); render(); $('#list').scrollTop = 0;
    return;
  }
  if (ev.target.closest('[data-clear-filters]')) { prefs.type = prefs.from = prefs.style = prefs.char = ''; savePrefs(); render(); return; }
  const ca = ev.target.closest('[data-coll-act]');
  if (ca) { collectionAction(ca.dataset.collAct); return; }
  if (ev.target.closest('#add-coll')) { askNewCollection([]); return; }
  const sel = ev.target.closest('[data-sel]');
  if (sel) {
    const list = pickedList(), act = sel.dataset.sel;
    if (act === 'clear') { picked.clear(); render(); }
    else if (act === 'export') exportList(list);
    else if (act === 'remove') remove(list);
    else if (act === 'collect') chooseCollection(sel, list.filter(canCollect));
    return;
  }
  const mi = ev.target.closest('.lib-menu [data-menu]');
  if (mi) {
    const m = mi.closest('.lib-menu'), act = mi.dataset.menu, arg = mi.dataset.arg;
    const list = m.dataset.many ? pickedList().filter(canCollect) : [all.find(x => x.key === m.dataset.key)].filter(Boolean);
    closeMenu();
    const e = list[0];
    if (act === 'collect') addTo(all.find(x => x.key === arg), list);
    else if (act === 'collect-new') askNewCollection(list);
    else if (!e) return;
    else if (act === 'uncollect') takeOut(collOf(prefs.side), picked.has(e.key) ? pickedList().filter(canCollect) : [e]);
    else if (act === 'put') { markUsed(e.key); parent.postMessage({ type: 'open-drawer' }, location.origin); channel?.postMessage({ type: 'capture-put-clip', file: e.file }); }
    else if (act === 'download') download(e);
    else if (act === 'spectro') import('../core/spectroedit.js').then(({ openSpectroEditor }) => openSpectroEditor({ file: e.file, onSaved: () => channel?.postMessage({ type: 'recordings-changed' }) }));
    else if (act === 'rename') { renaming = e.key; render(); }
    else if (act === 'export') exportList([e]);
    else if (act === 'del') remove(picked.has(e.key) ? pickedList() : [e]);
    return;
  }
  if (!ev.target.closest('.lib-menu, [data-act="menu"]')) closeMenu();
});
document.addEventListener('contextmenu', ev => {
  const row = ev.target.closest('#list .lib-row'), e = row && all.find(x => x.key === row.dataset.key);
  if (!e || ev.target.closest('input')) return;
  ev.preventDefault();
  if (!picked.has(e.key)) choose(e, {});
  openMenu(e, ev.clientX, ev.clientY);
});
document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.id?.startsWith('f-')) { prefs[t.id.slice(2)] = t.value; savePrefs(); render(); $('#list').scrollTop = 0; t.blur(); }
  else if (t.id === 'sort') { setSort(t.value); $('#list').scrollTop = 0; t.blur(); }
});
$('#q').addEventListener('input', () => { picked.clear(); render(); });
$('#list').addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]'), row = ev.target.closest('[data-key]');
  if (!row) return;
  const e = all.find(x => x.key === row.dataset.key);
  if (!e) return;
  const act = b?.dataset.act;
  if (act === 'fav') { setFavourite(e.key, !libraryState().fav.includes(e.key)); render(); return; }
  if (act === 'open') openEntry(e);
  else if (act === 'hear') { choose(e, {}); hear(e); }
  else if (act === 'menu') { if (!picked.has(e.key)) choose(e, {}); const r = b.getBoundingClientRect(); openMenu(e, r.right - 200, r.bottom + 2); }
  else if (!act && !ev.target.closest('input')) clickRow(e, ev);
});
// A plain click opens the row (as its button does) and chooses it; ⌘ / ⇧ only choose. On the name of
// something you can rename, opening waits a moment so a double-click can rename it instead.
let opening = null;
function clickRow(e, ev) {
  if (ev.metaKey || ev.ctrlKey || ev.shiftKey) { choose(e, ev); return; }
  choose(e, {});
  if (ev.detail > 1) return; // the second click of a double-click
  if (!mainAct(e)) { if (canHear(e)) hear(e); return; } // patterns and recordings don't open: a click hears them
  clearTimeout(opening);
  if (ev.target.closest('.lib-name') && canEdit(e) && e.kind !== 'recording') opening = setTimeout(() => { opening = null; openEntry(e); }, 280);
  else openEntry(e);
}
$('#list').addEventListener('dblclick', ev => {
  const row = ev.target.closest('[data-key]'), e = row && all.find(x => x.key === row.dataset.key);
  if (!e || ev.target.closest('button, input')) return;
  if (ev.target.closest('.lib-name') && canEdit(e) && e.kind !== 'recording') { clearTimeout(opening); opening = null; renaming = e.key; render(); }
});
// Typing a name: a row's new name, a new collection's name, a collection's new name.
document.addEventListener('keydown', ev => {
  const t = ev.target;
  if (t.matches?.('.lib-rename[data-act]')) {
    const e = all.find(x => x.key === renaming);
    if (ev.key === 'Enter') { ev.preventDefault(); if (e) rename(e, t.value); }
    else if (ev.key === 'Escape') { ev.preventDefault(); renaming = null; render(); }
    return;
  }
  if (t.id === 'new-coll' || t.id === 'coll-name') {
    if (ev.key === 'Enter') { ev.preventDefault(); finishNaming(t.value); }
    else if (ev.key === 'Escape') { ev.preventDefault(); naming = null; pendingNew = null; render(); }
    return;
  }
  const menu = document.querySelector('.lib-menu');
  if (menu && ['ArrowDown', 'ArrowUp', 'Escape'].includes(ev.key)) {
    ev.preventDefault();
    if (ev.key === 'Escape') { closeMenu(); return; }
    const bs = [...menu.querySelectorAll('button:not([disabled])')], i = bs.indexOf(document.activeElement);
    bs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
    return;
  }
  if (t.matches?.('input, select, textarea') && t.id !== 'q') return;
  if (t.id === 'q' && !['ArrowDown', 'Enter'].includes(ev.key)) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault(); if (t.id === 'q') $('#list').focus();
    const was = hearing;
    step(ev.key === 'ArrowDown' ? 1 : -1);
    const e = pickedList()[0];
    if (was && e && e.key !== was && canHear(e)) hear(e); // browsing by ear: the next one plays too
  }
  else if (ev.key === ' ' && t.id !== 'q') { const e = pickedList()[0]; if (e && canHear(e)) { ev.preventDefault(); if (hearing === e.key) stopPreview(); else hear(e); } }
  else if (ev.key === 'Enter' && t.id !== 'q') { const list = pickedList(); if (list.length === 1) { ev.preventDefault(); openEntry(list[0]); } }
  else if (ev.key === 'Escape' && hearing) stopPreview();
  else if (ev.key === 'Escape' && picked.size) { picked.clear(); render(); }
});
let finishing = false;
async function finishNaming(value) {
  if (finishing) return;
  finishing = true;
  const what = naming, name = String(value || '').trim();
  naming = null;
  try {
    if (what === 'new' && name) { const sounds = pendingNew || []; pendingNew = null; if (sounds.length) await addTo(null, sounds, name); else await newEmpty(name); }
    else if (what === 'rename-coll') { const c = collOf(prefs.side); if (c && name && name !== c.name) await rename(c, name); }
    pendingNew = null;
  } finally { finishing = false; render(); }
}
async function newEmpty(name) {
  if (myColls().some(x => x.name.toLowerCase() === name.toLowerCase())) { toast(`A collection is already called "${name}".`, 'err'); return; }
  try {
    const file = await saveColl(name.slice(0, 40), []);
    prefs.side = `coll:m:${file}`; savePrefs();
    toast(`Made “${name}”. Choose sounds and use ⋯ → Add to “${name}”.`, 'ok');
  } catch (err) { toast(`Couldn't make it: ${err.message}`, 'err'); }
}
document.addEventListener('focusout', ev => {
  const t = ev.target;
  if (t.matches?.('.lib-rename[data-act]') && renaming) { const e = all.find(x => x.key === renaming); if (e) rename(e, t.value); }
  else if ((t.id === 'new-coll' || t.id === 'coll-name') && naming) finishNaming(t.value);
});

onLibraryChange(() => load());
// The ⌘K palette (core/palette.js) opening a pattern, rack, recording or collection here: show its
// list with that row chosen.
channel?.addEventListener('message', ev => {
  if (ev.data?.type !== 'library-show') return;
  const e = all.find(x => x.key === ev.data.key);
  if (!e) return;
  $('#q').value = '';
  if (e.kind === 'collection') prefs.side = `coll:${e.key.slice(11)}`;
  else {
    prefs.side = `kind:${e.kind}`;
    if (e.kind === 'sound') { Object.assign(prefs, { type: '', from: '', style: '', char: '' }); }
  }
  savePrefs();
  render();
  if (e.kind !== 'collection') { choose(e, {}); document.querySelector(`#list .lib-row[data-key="${CSS.escape(e.key)}"]`)?.scrollIntoView({ block: 'center' }); }
});
addEventListener('storage', e => { if (e.key === 'mkxl.library') render(); }); // likes changed on another tab
syncRatings();
render(); // 'Loading…' until the lists are in
load();
