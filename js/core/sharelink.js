// Share links, the part with no page (tools/selftest.mjs checks it): a song or a sound as the text
// after a link's # (#song=… or #sound=…): JSON, compressed with deflate-raw, in base64url. The
// fragment is never sent to the web server. core/share.js makes and opens the links.
export const SHARE_FORMAT = 'mkxl-share';
export const SHARE_VERSION = 1;
export const SHARE_KINDS = ['song', 'sound'];

const toB64url = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = text => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
};
// `limit` bytes at most come out (a link of a few kB could otherwise unpack to gigabytes).
async function through(bytes, stream, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((n += value.length) > limit) { reader.cancel(); throw new Error('too big'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// kind 'song' (a song as saved) or 'sound' (a patch as saved) → the text after "#song=" / "#sound=".
export async function encodeShare(kind, data) {
  if (!SHARE_KINDS.includes(kind)) throw new Error(`can't share a ${kind}`);
  // A song's takes stay at home: they'd make the link long.
  if (kind === 'song' && Array.isArray(data?.tracks)) data = { ...data, tracks: data.tracks.map(({ takes, ...t }) => t) };
  const json = JSON.stringify({ format: SHARE_FORMAT, version: SHARE_VERSION, kind, data });
  return toB64url(await through(new TextEncoder().encode(json), new CompressionStream('deflate-raw')));
}
// The text after "#song=" (or a whole link) → { kind, data, version }. Throws with a sentence a
// person can read when it isn't one (cut short by a messenger, mistyped).
export async function decodeShare(text, kind = null) {
  const parsed = parseShareHash(text);
  if (parsed) { kind ??= parsed.kind; text = parsed.text; }
  let doc;
  try {
    const bytes = await through(fromB64url(decodeURIComponent(String(text).trim())), new DecompressionStream('deflate-raw'), 20e6);
    doc = JSON.parse(new TextDecoder().decode(bytes));
  } catch { throw new Error('the link is incomplete or damaged (some apps cut long links short: ask for it as a file instead)'); }
  if (doc?.format !== SHARE_FORMAT || !SHARE_KINDS.includes(doc.kind) || !doc.data || typeof doc.data !== 'object') throw new Error('that isn\'t an Ostinato share link');
  if (kind && doc.kind !== kind) throw new Error(`that link holds a ${doc.kind}, not a ${kind}`);
  return { kind: doc.kind, data: doc.data, version: Number(doc.version) || 1 };
}
// "#song=…", "song=…" or a whole link → { kind, text }, else null.
export function parseShareHash(s) {
  const m = /(?:^|#)(song|sound)=([A-Za-z0-9_%-]+)\s*$/.exec(String(s || ''));
  return m ? { kind: m[1], text: m[2] } : null;
}
// The recordings (file names from storage.list('audio')) a song or sound names anywhere inside it.
// Factory samples ('factory/…') come with the app, so they aren't counted.
export function recordingsIn(doc, files) {
  const have = new Set(files), used = new Set();
  const walk = v => {
    if (typeof v === 'string') { if (have.has(v)) used.add(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(doc);
  return [...used];
}

