// The Library: everything Ostinato keeps, in one list (phase 2 of the simplification plan, PLAN.md).
// Songs, sounds (Ostinato Synth and the XL's), effect racks, patterns, clips, recordings, jams and
// collections, factory and yours, each as one entry:
//
//   { key, kind, name, type, tags, collections, source, file?, modified?, added?, about?, instrument?, item }
//
//   key          unique and stable: '<kind>:<f|m>:<file or name>' (sounds keep core/catalog.js's keys)
//   kind         one of KINDS
//   type         what sort it is: a sound's type (Bass, Pad…), a pattern's role, a rack's 'FX'…
//   tags         words to search by (a pattern's tags, a clip's sound, a recording's length…)
//   collections  titles of the collections a sound is in
//   source       'factory' or 'mine' (later 'shared')
//   added        when it was first added or saved (factory sounds: lab/sound-dates.js; yours: created)
//   item         what the page needs to use it: a catalog entry for sounds, the file's value or
//                list row for the rest (songs are only listed: open them with storage.get)
//
// Likes and recently used are kept per browser (localStorage 'mkxl.library'; likes also in data/ratings.json) and shared by
// every tab. buildLibrary() and the favourites helpers have no DOM or storage (tools/selftest.mjs);
// loadLibrary() gathers the lists from storage and the catalog and keeps them until something is
// saved or deleted (the change messages on the 'mkxl' channel).

export const KINDS = [
  ['song', 'Songs'], ['sound', 'Sounds'], ['rack', 'Effect racks'], ['pattern', 'Patterns'],
  ['clip', 'Clips'], ['recording', 'Recordings'], ['jam', 'Jams'], ['collection', 'Collections'],
];
export const kindLabel = k => KINDS.find(x => x[0] === k)?.[1] || k;

const seconds = s => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s * 10) / 10} s`);
const words = list => [...new Set(list.filter(Boolean).map(String))];

// raw: the lists as they come from storage and the catalog (any may be missing):
//   sounds (catalog entries), instruments (storage.list('instruments'): racks, jams and
//   collections are the ones with a kind), factoryRacks, factoryCollections, stock (patterns),
//   patterns, clips, audio, factorySamples (file names), songs, factorySongs ([{name, demo (its id in seq/demo.js), about, song}]).
export function buildLibrary(raw = {}) {
  const out = [];
  const inst = raw.instruments || [];
  const ofKind = k => inst.filter(x => x.patch?.kind === k);

  // Collections first: sounds name the ones they're in.
  const colls = [
    ...(raw.factoryCollections || []).filter(c => c.group !== 'from').map(c => ({ key: `collection:f:${c.title}`, title: c.title, about: c.about, sounds: c.sounds || [], source: 'factory', item: c })),
    ...ofKind('collection').map(x => ({ key: `collection:m:${x.file}`, title: x.patch.title || x.name, about: x.patch.about, sounds: x.patch.sounds || [], source: 'mine', file: x.file, modified: x.modified, item: x })),
  ];
  const inColls = (name, mine) => colls.filter(c => c.sounds.some(s => s.name === name && !!s.mine === !!mine)).map(c => c.title);
  // Where a sound comes from (a synth's charts, Community; lab/sounds.js `fromOf`) and how it behaves
  // (`characterOf`), when the caller passes them; else Yours / the instrument.
  const fromOf = raw.fromOf || ((name, mine) => (mine ? 'Yours' : 'Ostinato originals'));
  const charOf = raw.characterOf || (() => []);

  for (const s of raw.songs || []) out.push({ key: `song:m:${s.file}`, kind: 'song', name: s.name || s.file.replace(/\.json$/, ''), type: 'Song', source: 'mine', file: s.file, modified: s.modified, ...(s.version ? { version: s.version } : {}), item: s });
  for (const s of raw.factorySongs || []) out.push({ key: `song:f:${s.name}`, kind: 'song', name: s.name, type: 'Song', source: 'factory', about: s.about, item: s });

  for (const e of raw.sounds || []) {
    out.push({ key: e.key, kind: 'sound', name: e.name, type: e.type || 'Other', instrument: e.instrument, source: e.mine ? 'mine' : 'factory',
      tags: words([e.bank, e.sound?.patch?.about]), collections: e.instrument === 'synth' ? inColls(e.name, e.mine) : [],
      from: e.instrument === 'synth' ? fromOf(e.name, e.mine) : e.mine ? 'Yours' : 'microKORG XL',
      character: e.instrument === 'synth' && e.sound?.patch ? charOf(e.sound.patch, e.name) : [],
      file: e.file, modified: e.modified, ...(e.added ? { added: e.added } : {}), about: e.sound?.patch?.about, item: e });
  }

  for (const r of raw.factoryRacks || []) out.push({ key: `rack:f:${r.name}`, kind: 'rack', name: r.name, type: 'FX', source: 'factory', about: r.about, tags: words(r.rack?.modules?.map(m => m.type)), item: r });
  for (const x of ofKind('rack')) out.push({ key: `rack:m:${x.file}`, kind: 'rack', name: x.name, type: 'FX', source: 'mine', file: x.file, modified: x.modified, tags: words(x.patch.modules?.map(m => m.type)), item: x });

  for (const p of raw.stock || []) out.push({ key: `pattern:f:${p.name}`, kind: 'pattern', name: p.name, type: p.role, source: 'factory', tags: words([...(p.tags || []), p.bpm && `${p.bpm} bpm`]), item: p });
  for (const p of raw.patterns || []) out.push({ key: `pattern:m:${p.file}`, kind: 'pattern', name: p.name, type: p.role, source: 'mine', file: p.file, modified: p.created || p.modified, ...(p.created ? { added: p.created } : {}), tags: words([...(p.tags || []), p.bpm && `${p.bpm} bpm`]), item: p });

  for (const c of raw.clips || []) out.push({ key: `clip:m:${c.file}`, kind: 'clip', name: c.name, type: 'Clip', source: 'mine', file: c.file, modified: c.modified || c.created, ...(c.created ? { added: c.created } : {}),
    tags: words([c.sound?.name, c.backing && 'backing', c.bpm && `${c.bpm} bpm`]), item: c });

  for (const a of raw.audio || []) out.push({ key: `recording:m:${a.file}`, kind: 'recording', name: a.name || a.file.replace(/\.wav$/, ''), type: 'Recording', source: 'mine', file: a.file, modified: a.modified,
    tags: words([a.seconds && seconds(a.seconds)]), item: a });
  for (const f of raw.factorySamples || []) { const file = f.replace(/^factory\//, ''); out.push({ key: `recording:f:${file}`, kind: 'recording', name: file.replace(/\.wav$/, ''), type: 'Recording', source: 'factory', file: f, item: { file: f } }); }

  for (const x of ofKind('jam')) out.push({ key: `jam:m:${x.file}`, kind: 'jam', name: x.patch.title || x.name.replace(/^Jam: /, ''), type: 'Jam', source: 'mine', file: x.file, modified: x.modified,
    tags: words(x.patch.jam?.layers?.map(l => l.sound?.name)), item: x });

  for (const c of colls) out.push({ key: c.key, kind: 'collection', name: c.title, type: 'Collection', source: c.source, file: c.file, modified: c.modified, about: c.about,
    tags: words(c.sounds.map(s => s.name)), item: c.item });

  for (const e of out) { e.tags ||= []; e.collections ||= []; e.character ||= []; }
  return out;
}

// The instruments most people know by name: a search puts the ones that match before the rest, so
// "piano" starts with the Grand Piano, not with Frozen Piano. familiarRank: its place here, or Infinity.
const FAMILIAR = ['Grand Piano', 'Felt Piano', 'FM Electric Piano', 'Tine Piano', 'Wurly', 'Honky-Tonk', 'Harpsichord', 'Clavinet', 'Celesta', 'Church Organ', 'B3 Jazz', 'Drawbar Organ', 'Accordion',
  'String Ensemble', 'Horn Section', 'Nylon Guitar', 'Steel Guitar', '12-String Guitar', 'Harp', 'Vibraphone', 'Marimba', 'Glockenspiel'];
export const familiarRank = name => { const i = FAMILIAR.indexOf(name); return i < 0 ? Infinity : i; };
// Sort order for a search's results: sounds in FAMILIAR first, then `next`.
export const familiarFirst = next => (a, b) => {
  const x = a.kind === 'sound' ? familiarRank(a.name) : Infinity, y = b.kind === 'sound' ? familiarRank(b.name) : Infinity;
  return x === y ? next(a, b) : x - y;
};

// Search: every word must match the name, type, tags, collections or description.
export function searchLibrary(entries, q) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return entries;
  return entries.filter(e => {
    const hay = [e.name, e.type, kindLabel(e.kind), e.about, e.from, ...e.tags, ...e.collections, ...e.character].join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  });
}

// Filter by any of: kind, type, source, instrument, collection (a title), from, character, fav (with state).
export function filterLibrary(entries, f = {}, state = null) {
  return entries.filter(e => (!f.kind || e.kind === f.kind) && (!f.type || e.type === f.type) && (!f.source || e.source === f.source)
    && (!f.instrument || e.instrument === f.instrument) && (!f.collection || e.collections.includes(f.collection))
    && (!f.from || e.from === f.from) && (!f.character || e.character.includes(f.character))
    && (!f.fav || state?.fav.includes(e.key)));
}

// A device's factory sounds (the XL's 847 presets). The Library and the ⌘K palette now leave out every
// XL sound while the XL isn't found (js/library/ui.js, core/palette.js); this stays for callers that want just the factory ones.
export const deviceFactory = e => e.kind === 'sound' && e.instrument && e.instrument !== 'synth' && e.source === 'factory';

// The sounds a collection entry lists (Ostinato Synth sounds, matched by name and yours/factory), in its order.
export function collectionSounds(entries, coll) {
  const list = coll?.item?.patch?.sounds || coll?.item?.sounds || [];
  const byName = new Map(entries.filter(e => e.kind === 'sound' && e.instrument === 'synth').map(e => [`${e.source === 'mine'}:${e.name}`, e]));
  return list.map(s => byName.get(`${!!s.mine}:${s.name}`)).filter(Boolean);
}

// ---- sort orders (the default, 'listed', keeps the order the caller gave) ----

export const SORTS = [['listed', 'As listed'], ['newest', 'Newest first'], ['oldest', 'Oldest first'], ['az', 'A–Z']];
export const cleanSort = s => (SORTS.some(x => x[0] === s) ? s : 'listed');
// When an entry was added: its own date (a factory sound's first day, when you first saved yours), else modified.
export const addedDate = e => String(e?.added || e?.created || e?.modified || '');
// A sorted copy (stable: ties keep their order). Entries with no date go last, newest or oldest first.
// Works on anything with name and added/created/modified (library entries, catalog entries).
export function sortEntries(list, order) {
  order = cleanSort(order);
  if (order === 'listed') return list.slice();
  const idx = new Map(list.map((e, i) => [e, i]));
  const by = order === 'az' ? (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base', numeric: true })
    : (a, b) => {
      const x = addedDate(a).slice(0, 19), y = addedDate(b).slice(0, 19);
      if (!x || !y) return (!x) - (!y);
      return order === 'newest' ? y.localeCompare(x) : x.localeCompare(y);
    };
  return list.slice().sort((a, b) => by(a, b) || idx.get(a) - idx.get(b));
}

// ---- favourites and recently used (pure: a state object in, a new one out) ----

export const RECENT_MAX = 50;
// Likes (Nov 2026; they replaced favourites, which were the same idea): `rate` = {key: {r, at}},
// r 1 = liked, -1 = not for me, 0 = taken back (kept with its time so two copies merge).
// `fav` is the liked keys, oldest first, for the pickers' and Library's Liked tiles.
const cleanRate = (rate, fav) => {
  const out = {};
  for (const k of fav) out[k] = { r: 1, at: 0 };
  if (rate && typeof rate === 'object') for (const [k, v] of Object.entries(rate))
    if (k && [1, -1, 0].includes(v?.r) && typeof v.at === 'number') out[k] = { r: v.r, at: v.at };
  return out;
};
const likedOf = rate => Object.entries(rate).filter(([, v]) => v.r === 1).sort((a, b) => a[1].at - b[1].at).map(([k]) => k);
export const cleanState = s => {
  const fav = Array.isArray(s?.fav) ? [...new Set(s.fav.filter(k => typeof k === 'string'))] : [];
  const rate = cleanRate(s?.rate, s?.rate ? [] : fav); // an old favourites list becomes likes once
  return {
    fav: likedOf(rate), rate,
    recent: Array.isArray(s?.recent) ? s.recent.filter(r => typeof r?.key === 'string' && typeof r.at === 'number').slice(0, RECENT_MAX) : [],
  };
};
export const withRating = (s, key, r, at = Date.now()) => { const rate = { ...s.rate, [key]: { r, at } }; return { ...s, rate, fav: likedOf(rate) }; };
export const ratingOf = (s, key) => s.rate[key]?.r || 0;
export const withFavourite = (s, key, on) => withRating(s, key, on ? 1 : 0);
// Two rating maps together: the newer word on each key wins.
export function mergeRatings(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) if (!out[k] || v.at > out[k].at) out[k] = v;
  return out;
}
export const withUsed = (s, key, at) => ({ ...s, recent: [{ key, at }, ...s.recent.filter(r => r.key !== key)].slice(0, RECENT_MAX) });
// The entries used most recently, newest first (ones that no longer exist are left out).
export function recentOf(entries, s, n = 12) {
  const byKey = new Map(entries.map(e => [e.key, e]));
  return s.recent.map(r => byKey.get(r.key)).filter(Boolean).slice(0, n);
}

// ---- in the page ----
// The state is in localStorage (read at once by every tab); likes are also saved at home in
// data/ratings.json (serve.py /api/ratings), so they're backed up and Claude can read what you like.

const STATE_KEY = 'mkxl.library';
const readState = () => { try { return cleanState(JSON.parse(localStorage.getItem(STATE_KEY))); } catch { return cleanState(null); } };
const writeState = s => { try { localStorage.setItem(STATE_KEY, JSON.stringify({ rate: s.rate, recent: s.recent })); } catch { /* storage unavailable */ } };
let rateChan = null;
const tellRated = () => {
  try { rateChan ||= new BroadcastChannel('mkxl'); rateChan.postMessage({ type: 'ratings-changed' }); } catch { /* no channel */ }
};
let sendTimer = null;
function sendRatings() {
  if (STATIC_PAGE()) return;
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => fetch('api/ratings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(readState().rate) }).catch(() => {}), 400);
}
const STATIC_PAGE = () => typeof location === 'undefined' || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || new URLSearchParams(location.search).has('static');
// Once per page: take the saved likes from data/ and merge them with this browser's.
let synced = null;
export function syncRatings() {
  if (synced || STATIC_PAGE() || typeof fetch === 'undefined') return synced || Promise.resolve();
  synced = fetch('api/ratings').then(r => (r.ok ? r.json() : {})).then(server => {
    const s = readState(), rate = mergeRatings(s.rate, cleanRate(server, []));
    if (JSON.stringify(rate) !== JSON.stringify(s.rate)) { writeState({ ...s, rate }); tellRated(); }
    if (JSON.stringify(rate) !== JSON.stringify(cleanRate(server, []))) sendRatings();
  }).catch(() => {});
  return synced;
}
export const libraryState = () => readState();
export const isFavourite = key => readState().fav.includes(key);
export const rating = key => ratingOf(readState(), key);
export function setRating(key, r) { writeState(withRating(readState(), key, r)); tellRated(); sendRatings(); }
export const setFavourite = (key, on) => setRating(key, on ? 1 : 0);
export const markUsed = key => writeState(withUsed(readState(), key, Date.now()));

const CHANGES = new Set(['instruments-changed', 'my-sounds-changed', 'sequences-changed', 'clips-changed', 'recordings-changed', 'library-changed', 'patterns-changed']);
let cached = null, chan = null;
const listeners = new Set();
// fn() after anything in the library was saved, deleted or imported, on any tab.
export const onLibraryChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };

export function loadLibrary({ reload = false } = {}) {
  if (!chan && typeof BroadcastChannel !== 'undefined') {
    chan = new BroadcastChannel('mkxl');
    chan.addEventListener('message', e => {
      if (!CHANGES.has(e.data?.type)) return;
      cached = null;
      for (const fn of listeners) fn(e.data.type);
    });
  }
  if (reload) cached = null;
  cached ||= gather().catch(err => { cached = null; throw err; });
  return cached;
}

async function gather() {
  const [{ storage, FACTORY_SAMPLES }, catalog, { STOCK }, { FACTORY_RACKS }, { COLLECTIONS, fromOf, characterOf }, { DEMOS }] = await Promise.all([
    import('./storage.js'), import('./catalog.js'), import('../seq/stock.js'), import('../lab/racks.js'), import('../lab/sounds.js'), import('../seq/demo.js')]);
  const list = kind => storage.list(kind).catch(() => []);
  const [synth, xl, instruments, patterns, clips, audio, songs] = await Promise.all([
    catalog.synthSounds(), catalog.deviceSounds('xl'), list('instruments'), list('patterns'), list('clips'), list('audio'), list('sequences')]);
  return buildLibrary({
    sounds: [...synth, ...xl], instruments, factoryRacks: FACTORY_RACKS, factoryCollections: COLLECTIONS, fromOf, characterOf, stock: STOCK, patterns, clips, audio,
    factorySamples: FACTORY_SAMPLES, songs, factorySongs: DEMOS.map(d => ({ name: d.name, demo: d.id, about: d.about, get song() { return d.make(); } })),
  });
}
