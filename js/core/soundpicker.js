// The sound picker: a popover for choosing a sound from every instrument (core/catalog.js). Down
// the left, what to show: everything, My Sounds, the caller's own groups, each type (a tile with a
// picture and a count) and each collection. On the right, those sounds in a grid. Search looks
// through everything, whatever is chosen on the left. Clicking a sound picks it but leaves the
// picker open, so you can step through sounds (arrow keys) and hear each one; Esc, ✕ or a click
// outside closes it.
//
//   openSoundPicker({ anchor, title, current, isCurrent, extra, instruments, outputs, type, onPick })
//     current: the key of the sound in use, or isCurrent(entry) to find it among the sounds
//     extra: [{ label, items: [{ key, name, note?, sound }] }]   the caller's own groups (e.g. "Recorded")
//     instruments: which instruments to offer (ids; default all)
//     outputs(): the page's MIDI outputs, to tell which instruments can be heard
//     type: the type to open on (default: the type of the sound in use)
//     onPick(item): item is an extra item or a catalog entry ({ key, name, type, sound, ... })
import { synthSounds, deviceSounds, soundCollections, availability, typeRank, instrumentName, INSTRUMENTS } from './catalog.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_ROWS = 300;
// A small picture per type (24 × 24, drawn as lines), like the Sound Lab's module picker.
const ICONS = {
  all: 'M4 4 H10 V10 H4 Z M14 4 H20 V10 H14 Z M4 14 H10 V20 H4 Z M14 14 H20 V20 H14 Z',
  mine: 'M12 3 L14.6 9 L21 9.6 L16.2 13.9 L17.6 20.3 L12 17 L6.4 20.3 L7.8 13.9 L3 9.6 L9.4 9 Z',
  extra: 'M12 4 A8 8 0 1 0 20 12 M12 8 V12 L15 14',
  coll: 'M3 7 H10 L12 9 H21 V19 H3 Z',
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
};
export const typeIcon = k => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[k] || ICONS.Other}"/></svg>`;
let open = null; // { el, opts, entries, colls, inst, side, q, current }

export function closeSoundPicker() {
  if (!open) return;
  open.el.remove();
  removeEventListener('pointerdown', outside, true);
  open = null;
}
const outside = e => { if (open && !open.el.contains(e.target) && !open.opts.anchor.contains(e.target)) closeSoundPicker(); };

export async function openSoundPicker(opts) {
  if (open?.opts.anchor === opts.anchor) { closeSoundPicker(); return; }
  closeSoundPicker();
  opts.anchor.scrollIntoView({ block: 'nearest' });
  const el = document.createElement('div');
  el.className = 'sound-picker';
  el.setAttribute('role', 'dialog');
  document.body.append(el);
  open = { el, opts, entries: null, colls: [], inst: 'playable', side: opts.type ? `type:${opts.type}` : 'all', q: '', current: opts.current };
  addEventListener('pointerdown', outside, true);
  el.innerHTML = `
    <div class="sp-head"><b>${esc(opts.title || 'Choose a sound')}</b>
      <input class="sp-search" type="search" placeholder="Search all sounds" spellcheck="false" autocomplete="off">
      <button class="ghost small" data-close title="Close (Esc)">✕</button></div>
    <div class="sp-insts"></div>
    <div class="sp-body"><div class="sp-side"></div><div class="sp-list" tabindex="0"></div></div>
    <div class="hint sp-foot"></div>`;
  place();
  render();
  const ids = opts.instruments || INSTRUMENTS.map(i => i.id);
  const [lists, colls] = await Promise.all([Promise.all(ids.map(id => (id === 'synth' ? synthSounds() : deviceSounds(id)))),
    ids.includes('synth') ? soundCollections() : []]);
  if (!open || open.el !== el) return;
  open.entries = lists.flat();
  open.colls = colls;
  if (opts.isCurrent && !itemOf(open.current)) open.current = open.entries.find(opts.isCurrent)?.key ?? open.current;
  // Opens on the type of the sound in use, so its neighbours are what you see first.
  const cur = open.entries.find(e => e.key === open.current);
  if (!opts.type && cur) open.side = `type:${cur.type}`;
  render();
  el.querySelector('.sp-search')?.focus();
}

function place() {
  const { el, opts } = open, r = opts.anchor.getBoundingClientRect();
  const w = Math.min(760, innerWidth - 16), h = Math.min(580, innerHeight - 16);
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.classList.toggle('narrow', w < 560);
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  el.style.top = `${r.bottom + 6 + h <= innerHeight ? r.bottom + 6 : Math.max(8, Math.min(r.top - 6 - h, innerHeight - h - 8))}px`;
}

const bySide = (e, side) => side === 'all' || (side === 'mine' ? e.mine : side.startsWith('type:') ? e.type === side.slice(5)
  : side.startsWith('coll:') ? !!open.colls.find(c => c.key === side.slice(5))?.has(e) : false);

function render() {
  const { el, opts } = open, on = availability(opts.outputs?.() || []), q = open.q.trim().toLowerCase();
  const ids = [...new Set((open.entries || []).map(e => e.instrument))];
  const many = ids.length > 1;
  // What the instrument choice leaves; the left side counts these.
  const base = (open.entries || []).filter(e => (open.inst === 'playable' ? on[e.instrument] : e.instrument === open.inst));
  const extras = opts.extra || [];
  const counts = new Map();
  for (const e of base) counts.set(e.type, (counts.get(e.type) || 0) + 1);
  const types = [...counts.keys()].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b));
  const colls = open.colls.map(c => ({ ...c, n: base.filter(c.has).length })).filter(c => c.n);
  const sides = ['all', 'mine', ...extras.map((g, i) => `extra:${i}`), ...types.map(t => `type:${t}`), ...colls.map(c => `coll:${c.key}`)];
  if (open.entries && !sides.includes(open.side)) open.side = 'all';
  const side = q ? null : open.side;

  el.querySelector('.sp-insts').innerHTML = many || ids.some(id => !on[id]) ? `
    <button class="chip${open.inst === 'playable' ? ' on' : ''}" data-inst="playable">Playable now</button>
    ${ids.map(id => `<button class="chip${open.inst === id ? ' on' : ''}" data-inst="${id}">${esc(instrumentName(id))}${on[id] ? '' : ' · not connected'}</button>`).join('')}` : '';
  el.classList.toggle('mixed', many);
  el.querySelector('.sp-insts').hidden = !(many || ids.some(id => !on[id]));

  const tile = (key, pic, label, n) => `<button class="sp-tile${side === key ? ' on' : ''}" data-side="${esc(key)}" title="${esc(label)}">${typeIcon(pic)}<b>${esc(label)}</b>${n === undefined ? '' : `<span>${n}</span>`}</button>`;
  const mineN = base.filter(e => e.mine).length;
  el.querySelector('.sp-side').innerHTML = `
    ${tile('all', 'all', 'All sounds', base.length)}
    ${mineN ? tile('mine', 'mine', 'My Sounds', mineN) : ''}
    ${extras.map((g, i) => tile(`extra:${i}`, 'extra', g.label, g.items.length)).join('')}
    ${types.length ? `<h4>Types</h4>${types.map(t => tile(`type:${t}`, t, t, counts.get(t))).join('')}` : ''}
    ${colls.length ? `<h4>Collections</h4>${colls.map(c => tile(`coll:${c.key}`, c.mine ? 'mine' : 'coll', c.title, c.n)).join('')}` : ''}`;

  // The sounds: search looks through everything; otherwise what the left side chose.
  const list = base.filter(e => (q ? `${e.name} ${e.type} ${e.bank}`.toLowerCase().includes(q) : bySide(e, open.side)));
  const sorted = [...list].sort((a, b) => typeRank(a.type) - typeRank(b.type) || a.type.localeCompare(b.type) || (b.mine - a.mine) || a.name.localeCompare(b.name));
  const groups = (q ? extras.map(g => ({ ...g, items: g.items.filter(x => `${x.name} ${x.note || ''}`.toLowerCase().includes(q)) }))
    : open.side === 'all' ? extras : open.side.startsWith('extra:') ? [extras[+open.side.slice(6)]] : []).filter(g => g?.items.length);
  const row = (key, name, note, cls = '', tip = '') => `<button class="sp-row${key === open.current ? ' on' : ''}${cls}" data-key="${esc(key)}" title="${esc(tip || `${name}${note ? ` · ${note}` : ''}`)}"><span class="nm">${esc(name)}</span>${note ? `<span class="note">${esc(note)}</span>` : ''}</button>`;
  // Beside a name: ★ for yours, a device sound's bank, and "Synth" where instruments are mixed.
  const noteOf = e => [e.mine ? '★' : '', e.instrument === 'synth' ? (many ? 'Synth' : '') : e.bank].filter(Boolean).join(' ');
  const byType = new Map();
  for (const e of sorted.slice(0, MAX_ROWS)) { if (!byType.has(e.type)) byType.set(e.type, []); byType.get(e.type).push(e); }
  const oneType = !q && open.side.startsWith('type:');
  el.querySelector('.sp-list').innerHTML = `
    ${groups.map(g => `<div class="sp-group">${esc(g.label)}</div><div class="sp-grid">${g.items.map(x => row(x.key, x.name, x.note)).join('')}</div>`).join('')}
    ${open.entries === null ? '<div class="hint sp-empty">Loading sounds…</div>' : [...byType].map(([t, items]) =>
      `${oneType ? '' : `<div class="sp-group">${esc(t)} <span>${items.length}</span></div>`}<div class="sp-grid">${items.map(e => row(e.key, e.name, noteOf(e), on[e.instrument] ? '' : ' silent', `${e.name} · ${instrumentName(e.instrument)} · ${e.bank}${on[e.instrument] ? '' : ' · not connected'}`)).join('')}</div>`).join('')}
    ${list.length > MAX_ROWS ? `<div class="hint sp-empty">${list.length - MAX_ROWS} more: search or pick a type.</div>` : ''}
    ${open.entries && !list.length && !groups.length ? `<div class="hint sp-empty">${q ? `No sounds match “${esc(open.q.trim())}”.` : 'No sounds here.'}</div>` : ''}`;
  el.querySelector('.sp-foot').textContent = `${q ? `${list.length} found in all sounds. ` : ''}Click a sound to use it; the arrow keys step through.${
    Object.entries(on).some(([id, v]) => !v && ids.includes(id)) ? ' Instruments that aren\'t connected are hidden under Playable now.' : ''}`;
  el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
  el.querySelector('.sp-tile.on')?.scrollIntoView({ block: 'nearest' });
}

function itemOf(key) {
  for (const g of open.opts.extra || []) { const x = g.items.find(i => i.key === key); if (x) return x; }
  return open.entries?.find(e => e.key === key) || null;
}
function pick(key) {
  const item = itemOf(key);
  if (!item) return;
  open.current = key;
  open.opts.onPick(item);
  if (!open) return; // onPick closed it
  open.el.querySelectorAll('.sp-row').forEach(r => r.classList.toggle('on', r.dataset.key === key));
  open.el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
}
// The sound next to the one in use, in the direction of an arrow key (the grid has several columns).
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
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.close !== undefined) closeSoundPicker();
  else if (b.dataset.inst) { open.inst = b.dataset.inst; render(); }
  else if (b.dataset.side) {
    // Choosing on the left ends a search: it shows that group.
    open.side = b.dataset.side;
    open.q = '';
    open.el.querySelector('.sp-search').value = '';
    render();
    open.el.querySelector('.sp-list').scrollTop = 0;
    open.el.querySelector('.sp-row.on')?.scrollIntoView({ block: 'nearest' });
  } else if (b.dataset.key) pick(b.dataset.key);
});
addEventListener('input', e => {
  if (!open || !e.target.matches('.sound-picker .sp-search')) return;
  open.q = e.target.value;
  render();
});
addEventListener('keydown', e => {
  if (!open) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSoundPicker(); return; }
  const dir = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
  if (!dir || !open.el.contains(e.target)) return;
  if ((dir === 'left' || dir === 'right') && e.target.matches('.sp-search') && e.target.value) return; // moving in the text
  e.preventDefault();
  const r = neighbour(dir);
  if (r) pick(r.dataset.key);
}, true);
addEventListener('resize', () => { if (open) place(); });
