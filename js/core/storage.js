// Saving and loading the user's files: songs, Lab instruments, saved patterns, the Recorder's
// clips and audio recordings. At home they go through serve.py into data/; in the travel version (core/mode.js)
// they're kept in this browser (IndexedDB). Same calls either way:
//
//   list(kind)                → [{ file, name, modified, ... }]   newest first (instruments: by name)
//   get(kind, file)           → the saved value (a song, a patch, a pattern; audio: a Blob)
//   save(kind, value, name?)  → the file name it was saved as     (audio: value = WAV bytes, name;
//                                clips: over value.file when given, else a new file)
//   remove(kind, file)        → moved to deleted/ at home; gone in the browser
//   audioUrl(file)            → a URL an <audio> element can play
//
// kinds: 'sequences', 'instruments', 'patterns', 'clips', 'audio'.
import { STATIC } from './mode.js';

// Same rule as serve.py's safe_stem.
export const stemOf = name => (String(name || '').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'SOUND').slice(0, 32);
const now = () => new Date().toISOString().slice(0, 19);

// ---- at home: serve.py ----

async function call(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const server = {
  list: kind => call(`api/${kind}`),
  async get(kind, file) {
    if (kind === 'sequences') { const r = await fetch(`sequences/${encodeURIComponent(file)}`); if (!r.ok) throw new Error(r.statusText); return r.json(); }
    if (kind === 'audio') return fetch(`audio/${encodeURIComponent(file)}`).then(r => r.blob());
    const item = (await server.list(kind)).find(x => x.file === file);
    if (!item) throw new Error('not found');
    return kind === 'instruments' ? item.patch : item;
  },
  async save(kind, value, name) {
    if (kind === 'audio') {
      const r = await fetch(`api/audio?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: value });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.statusText);
      return j.file;
    }
    const key = { sequences: 'song', instruments: 'patch', patterns: 'pattern', clips: 'clip' }[kind];
    return (await call(`api/${kind}`, { [key]: value })).file;
  },
  remove: (kind, file) => call(`api/${kind}/delete`, { file }),
  audioUrl: async file => `audio/${encodeURIComponent(file)}`,
};

// ---- travel: IndexedDB in this browser ----

const KINDS = ['sequences', 'instruments', 'patterns', 'clips', 'audio'];
let dbp = null;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('mkxl', 2); // 2: clips
    req.onupgradeneeded = () => { for (const k of KINDS) if (!req.result.objectStoreNames.contains(k)) req.result.createObjectStore(k, { keyPath: 'file' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(kind, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(kind, mode), st = t.objectStore(kind), req = fn(st);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('The browser stopped the save (is its storage full?)'));
  });
}
const allOf = kind => tx(kind, 'readonly', st => st.getAll());
// A file name not used yet: "Name.json", "Name 2.json"... (audio: "Name (2).wav", like serve.py).
async function freeName(kind, stem, ext, style) {
  const used = new Set((await allOf(kind)).map(r => r.file));
  for (let n = 1; ; n++) {
    const f = n === 1 ? `${stem}${ext}` : style === 'paren' ? `${stem} (${n})${ext}` : `${stem} ${n}${ext}`;
    if (!used.has(f)) return f;
  }
}
const browser = {
  async list(kind) {
    const rows = await allOf(kind);
    const out = rows.map(r => {
      if (kind === 'audio') return { file: r.file, name: r.name, size: r.size, seconds: r.seconds, modified: r.modified };
      if (kind === 'instruments') return { file: r.file, name: r.name, patch: r.value, modified: r.modified, created: r.value?.created || r.modified };
      if (kind === 'patterns') return { ...r.value, id: `mine:${r.file}`, file: r.file, source: 'mine' };
      if (kind === 'clips') return { ...r.value, file: r.file };
      // songs: their shared id and version too (docs/sharing.md), as serve.py lists them
      return { file: r.file, name: r.name, modified: r.modified, ...(kind === 'sequences' ? { id: r.value?.id ?? null, version: r.value?.shared?.at?.(-1)?.n ?? 0 } : {}) };
    });
    return kind === 'instruments' ? out.sort((a, b) => a.name.localeCompare(b.name))
      : out.sort((a, b) => String(b.modified || b.created).localeCompare(String(a.modified || a.created)));
  },
  async get(kind, file) {
    const r = await tx(kind, 'readonly', st => st.get(file));
    if (!r) throw new Error('not found');
    return kind === 'audio' ? r.blob : r.value;
  },
  async save(kind, value, name) {
    if (kind === 'audio') {
      const stem = String(name || '').replace(/[^A-Za-z0-9 _\-()]/g, '').trim().slice(0, 60) || 'Recording';
      const file = await freeName('audio', stem, '.wav', 'paren'), bytes = value instanceof Blob ? value : new Blob([value], { type: 'audio/wav' });
      const head = new DataView(await bytes.slice(0, 44).arrayBuffer());
      const seconds = head.byteLength >= 44 ? head.getUint32(40, true) / head.getUint32(28, true) : 0;
      await tx('audio', 'readwrite', st => st.put({ file, name: file.replace(/\.wav$/, ''), size: bytes.size, seconds: Math.round(seconds * 100) / 100, modified: now(), blob: bytes }));
      return file;
    }
    if (kind === 'patterns') {
      const p = { ...value, name: String(value.name || 'Pattern').slice(0, 60), created: now() };
      const file = await freeName('patterns', stemOf(p.name), '.json');
      await tx('patterns', 'readwrite', st => st.put({ file, name: p.name, modified: p.created, value: p }));
      return file;
    }
    if (kind === 'clips') {
      const { file: own, ...c } = value;
      c.name = String(c.name || 'Clip').slice(0, 60);
      c.modified = now();
      c.created ||= c.modified;
      const file = own && (await allOf('clips')).some(r => r.file === own) ? own : await freeName('clips', stemOf(c.name), '.json');
      await tx('clips', 'readwrite', st => st.put({ file, name: c.name, modified: c.modified, value: c }));
      return file;
    }
    // Songs and instruments replace a file of the same name, as at home; an instrument keeps the
    // date it was first saved (`created`, as serve.py does).
    // A file holding something of another name (the same stem: "Song 1/2" and "Song 12") isn't
    // replaced: "Name 2.json" and on, as serve.py's own_file.
    const stem = stemOf(value.name || 'Untitled'), rows = new Map((await allOf(kind)).map(r => [r.file, r]));
    let file;
    for (let n = 1; ; n++) {
      file = n === 1 ? `${stem}.json` : `${stem} ${n}.json`;
      if (!rows.has(file) || rows.get(file).name === value.name) break;
    }
    if (kind === 'instruments') {
      const old = await tx(kind, 'readonly', st => st.get(file));
      const own = v => (typeof v === 'string' && v) || '';
      value = { ...value, created: old ? own(old.value?.created) || old.modified || now() : own(value.created) || now() };
    }
    await tx(kind, 'readwrite', st => st.put({ file, name: value.name, modified: now(), value }));
    return file;
  },
  remove: (kind, file) => tx(kind, 'readwrite', st => st.delete(file)),
  async audioUrl(file) { return URL.createObjectURL(await browser.get('audio', file)); },
};

export const storage = STATIC ? browser : server;
export const where = STATIC ? 'this browser' : 'data/';
// Where a kind of file is kept, for messages ("Saved to data/sequences/x.json").
export const placeOf = (kind, file) => (STATIC ? `this browser (${file})` : `data/${kind === 'patterns' ? 'my-patterns' : kind}/${file}`);

// Factory samples: recordings that come with Ostinato (samples/, made by tools/make_samples.html),
// used by factory sounds. They're named "factory/<file>" wherever a recording's name goes, and
// can't be deleted or overwritten.
export const FACTORY_PREFIX = 'factory/';
export const FACTORY_SAMPLES = ['Vowel Ah (C4).wav', 'Glass Bell (C5).wav', 'Wind.wav', 'Music Box Phrase (C5).wav',
  'Piano Chord (C4).wav', 'Bowed Note (C3).wav', 'Vowel Phrase (C3).wav', 'Drum Loop (100 bpm).wav', 'Vinyl Crackle.wav'].map(f => FACTORY_PREFIX + f);
// A recording's audio as a Blob, whether it's yours or a factory sample.
export async function audioBlob(file) {
  if (String(file).startsWith(FACTORY_PREFIX)) {
    const r = await fetch(`samples/${encodeURIComponent(file.slice(FACTORY_PREFIX.length))}`);
    if (!r.ok) throw new Error(`${file}: ${r.statusText}`);
    return r.blob();
  }
  return storage.get('audio', file);
}
