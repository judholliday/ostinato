// The Library: everything Ostinato keeps, in one list (phase 2 of the simplification plan, PLAN.md).
// Songs, sounds (Ostinato Synth and the XL's), effect racks, patterns, clips, recordings, jams and
// collections, factory and yours, each as one entry:
//
//   { key, kind, name, type, tags, collections, source, file?, modified?, about?, instrument?, item }
//
//   key          unique and stable: '<kind>:<f|m>:<file or name>' (sounds keep core/catalog.js's keys)
//   kind         one of KINDS
//   type         what sort it is: a sound's type (Bass, Pad…), a pattern's role, a rack's 'FX'…
//   tags         words to search by (a pattern's tags, a clip's sound, a recording's length…)
//   collections  titles of the collections a sound is in
//   source       'factory' or 'mine' (later 'shared')
//   item         what the page needs to use it: a catalog entry for sounds, the file's value or
//                list row for the rest (songs are only listed: open them with storage.get)
//
// Favourites and recently used are kept per browser (localStorage 'mkxl.library') and shared by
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
//   patterns, clips, audio, factorySamples (file names), songs, factorySongs ([{name, song}]).
export function buildLibrary(raw = {}) {
  const out = [];
  const inst = raw.instruments || [];
  const ofKind = k => inst.filter(x => x.patch?.kind === k);

  // Collections first: sounds name the ones they're in.
  const colls = [
    ...(raw.factoryCollections || []).map(c => ({ key: `collection:f:${c.title}`, title: c.title, about: c.about, sounds: c.sounds || [], source: 'factory', item: c })),
    ...ofKind('collection').map(x => ({ key: `collection:m:${x.file}`, title: x.patch.title || x.name, about: x.patch.about, sounds: x.patch.sounds || [], source: 'mine', file: x.file, modified: x.modified, item: x })),
  ];
  const inColls = (name, mine) => colls.filter(c => c.sounds.some(s => s.name === name && !!s.mine === !!mine)).map(c => c.title);

  for (const s of raw.songs || []) out.push({ key: `song:m:${s.file}`, kind: 'song', name: s.name || s.file.replace(/\.json$/, ''), type: 'Song', source: 'mine', file: s.file, modified: s.modified, item: s });
  for (const s of raw.factorySongs || []) out.push({ key: `song:f:${s.name}`, kind: 'song', name: s.name, type: 'Song', source: 'factory', about: s.about, item: s });

  for (const e of raw.sounds || []) {
    out.push({ key: e.key, kind: 'sound', name: e.name, type: e.type || 'Other', instrument: e.instrument, source: e.mine ? 'mine' : 'factory',
      tags: words([e.bank, e.sound?.patch?.about]), collections: e.instrument === 'synth' ? inColls(e.name, e.mine) : [],
      file: e.file, about: e.sound?.patch?.about, item: e });
  }

  for (const r of raw.factoryRacks || []) out.push({ key: `rack:f:${r.name}`, kind: 'rack', name: r.name, type: 'FX', source: 'factory', about: r.about, tags: words(r.rack?.modules?.map(m => m.type)), item: r });
  for (const x of ofKind('rack')) out.push({ key: `rack:m:${x.file}`, kind: 'rack', name: x.name, type: 'FX', source: 'mine', file: x.file, modified: x.modified, tags: words(x.patch.modules?.map(m => m.type)), item: x });

  for (const p of raw.stock || []) out.push({ key: `pattern:f:${p.name}`, kind: 'pattern', name: p.name, type: p.role, source: 'factory', tags: words([...(p.tags || []), p.bpm && `${p.bpm} bpm`]), item: p });
  for (const p of raw.patterns || []) out.push({ key: `pattern:m:${p.file}`, kind: 'pattern', name: p.name, type: p.role, source: 'mine', file: p.file, modified: p.created || p.modified, tags: words([...(p.tags || []), p.bpm && `${p.bpm} bpm`]), item: p });

  for (const c of raw.clips || []) out.push({ key: `clip:m:${c.file}`, kind: 'clip', name: c.name, type: 'Clip', source: 'mine', file: c.file, modified: c.modified || c.created,
    tags: words([c.sound?.name, c.backing && 'backing', c.bpm && `${c.bpm} bpm`]), item: c });

  for (const a of raw.audio || []) out.push({ key: `recording:m:${a.file}`, kind: 'recording', name: a.name || a.file.replace(/\.wav$/, ''), type: 'Recording', source: 'mine', file: a.file, modified: a.modified,
    tags: words([a.seconds && seconds(a.seconds)]), item: a });
  for (const f of raw.factorySamples || []) { const file = f.replace(/^factory\//, ''); out.push({ key: `recording:f:${file}`, kind: 'recording', name: file.replace(/\.wav$/, ''), type: 'Recording', source: 'factory', file: f, item: { file: f } }); }

  for (const x of ofKind('jam')) out.push({ key: `jam:m:${x.file}`, kind: 'jam', name: x.patch.title || x.name.replace(/^Jam: /, ''), type: 'Jam', source: 'mine', file: x.file, modified: x.modified,
    tags: words(x.patch.jam?.layers?.map(l => l.sound?.name)), item: x });

  for (const c of colls) out.push({ key: c.key, kind: 'collection', name: c.title, type: 'Collection', source: c.source, file: c.file, modified: c.modified, about: c.about,
    tags: words(c.sounds.map(s => s.name)), item: c.item });

  for (const e of out) { e.tags ||= []; e.collections ||= []; }
  return out;
}

// Search: every word must match the name, type, tags, collections or description.
export function searchLibrary(entries, q) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return entries;
  return entries.filter(e => {
    const hay = [e.name, e.type, kindLabel(e.kind), e.about, ...e.tags, ...e.collections].join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  });
}

// Filter by any of: kind, type, source, instrument, collection (a title), fav (with state).
export function filterLibrary(entries, f = {}, state = null) {
  return entries.filter(e => (!f.kind || e.kind === f.kind) && (!f.type || e.type === f.type) && (!f.source || e.source === f.source)
    && (!f.instrument || e.instrument === f.instrument) && (!f.collection || e.collections.includes(f.collection))
    && (!f.fav || state?.fav.includes(e.key)));
}

// ---- favourites and recently used (pure: a state object in, a new one out) ----

export const RECENT_MAX = 50;
export const cleanState = s => ({
  fav: Array.isArray(s?.fav) ? [...new Set(s.fav.filter(k => typeof k === 'string'))] : [],
  recent: Array.isArray(s?.recent) ? s.recent.filter(r => typeof r?.key === 'string' && typeof r.at === 'number').slice(0, RECENT_MAX) : [],
});
export const withFavourite = (s, key, on) => ({ ...s, fav: on ? [...s.fav.filter(k => k !== key), key] : s.fav.filter(k => k !== key) });
export const withUsed = (s, key, at) => ({ ...s, recent: [{ key, at }, ...s.recent.filter(r => r.key !== key)].slice(0, RECENT_MAX) });
// The entries used most recently, newest first (ones that no longer exist are left out).
export function recentOf(entries, s, n = 12) {
  const byKey = new Map(entries.map(e => [e.key, e]));
  return s.recent.map(r => byKey.get(r.key)).filter(Boolean).slice(0, n);
}

// ---- in the page ----

const STATE_KEY = 'mkxl.library';
const readState = () => { try { return cleanState(JSON.parse(localStorage.getItem(STATE_KEY))); } catch { return cleanState(null); } };
const writeState = s => { try { localStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch { /* storage unavailable */ } };
export const libraryState = () => readState();
export const isFavourite = key => readState().fav.includes(key);
export const setFavourite = (key, on) => writeState(withFavourite(readState(), key, on));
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
  const [{ storage, FACTORY_SAMPLES }, catalog, { STOCK }, { FACTORY_RACKS }, { COLLECTIONS }, { demoSong }] = await Promise.all([
    import('./storage.js'), import('./catalog.js'), import('../seq/stock.js'), import('../lab/racks.js'), import('../lab/sounds.js'), import('../seq/demo.js')]);
  const list = kind => storage.list(kind).catch(() => []);
  const [synth, xl, instruments, patterns, clips, audio, songs] = await Promise.all([
    catalog.synthSounds(), catalog.deviceSounds('xl'), list('instruments'), list('patterns'), list('clips'), list('audio'), list('sequences')]);
  return buildLibrary({
    sounds: [...synth, ...xl], instruments, factoryRacks: FACTORY_RACKS, factoryCollections: COLLECTIONS, stock: STOCK, patterns, clips, audio,
    factorySamples: FACTORY_SAMPLES, songs, factorySongs: [{ name: 'Demo', about: 'Six tracks on factory sounds, A minor at 116', get song() { return demoSong(); } }],
  });
}
