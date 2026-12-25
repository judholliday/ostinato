// Offline checks for the SysEx codec and parameter map: node tools/selftest.mjs
import assert from 'node:assert/strict';
import { encode8to7, decode7to8, msg, parse, splitSysex } from '../js/xl/sysex.js';
import { PROGRAM_SIZE, PROGRAM_PARAMS, timbreParams, vocoderParams, fxParams, arpParams, TABLES,
  getValue, setValue, format, range, initProgram, programName, slotName, voicing } from '../js/xl/params.js';

// 7/8-bit packing round-trips for every length and every byte value.
for (let len = 0; len < 30; len++) {
  const d = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 200) & 0xff);
  assert.deepEqual(decode7to8(encode8to7(d)), d);
}
const full = Uint8Array.from({ length: PROGRAM_SIZE }, (_, i) => (i * 131) & 0xff);
const enc = encode8to7(full);
assert.ok(enc.every(b => b < 0x80));
assert.equal(enc.length, 396); // 49 full groups + 1 partial (346 = 7*49 + 3)

// Messages parse back to what was built.
const cur = parse(msg.currentProgramDump(3, full));
assert.equal(cur.type, 'currentProgram'); assert.equal(cur.channel, 3); assert.deepEqual(cur.data, full);
const pr = parse(msg.programDump(0, 77, full));
assert.equal(pr.program, 77); assert.deepEqual(pr.data, full);
for (const v of [-63, -1, 0, 1, 63, 300, -8192, 8191]) {
  const pc = parse(msg.parameterChange(0, 0x21, 0xa6, v));
  assert.equal(pc.id, 0x21); assert.equal(pc.sub, 0xa6); assert.equal(pc.value, v);
}
assert.deepEqual(msg.currentProgramRequest(0), [0xf0, 0x42, 0x30, 0x7e, 0x10, 0xf7]);
assert.deepEqual(msg.programRequest(1, 5), [0xf0, 0x42, 0x31, 0x7e, 0x1c, 5, 0, 0xf7]);
assert.deepEqual(msg.writeProgram(0, 127), [0xf0, 0x42, 0x30, 0x7e, 0x11, 127, 0, 0xf7]);
const id = parse([0xf0, 0x7e, 0x02, 0x06, 0x02, 0x42, 0x7e, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01, 0x00, 0xf7]);
assert.ok(id.isXL); assert.equal(id.channel, 2); assert.equal(id.version, '1.04');
assert.equal(splitSysex(Uint8Array.from([0xf0, 1, 0xf7, 0x90, 0xf0, 2, 3, 0xf7])).length, 2);

// Parameter map: every param in range of the buffer, bitfields don't collide, IDs unique.
const d = initProgram();
const all = [...PROGRAM_PARAMS, ...timbreParams(0), ...timbreParams(1), ...vocoderParams(), ...fxParams(d, 0), ...fxParams(d, 1), ...arpParams()];
const owned = new Map();
const ids = new Set();
for (const p of all) {
  assert.ok(p.off >= 0 && p.off + (p.word ? 1 : 0) < PROGRAM_SIZE, p.key);
  const [lo, hi] = p.bits || [0, 7];
  for (let b = lo; b <= hi; b++) {
    for (let o = p.off; o <= p.off + (p.word ? 1 : 0); o++) {
      const k = `${o}.${b}`;
      assert.ok(!owned.has(k), `${p.key} overlaps ${owned.get(k)} at byte ${o} bit ${b}`);
      owned.set(k, p.key);
    }
  }
  const key = `${p.id}:${p.sub}`;
  assert.ok(!ids.has(key), `duplicate id ${key} (${p.key})`);
  ids.add(key);
  const [min, max] = range(p.fmt);
  assert.equal(typeof format(p.fmt, min), 'string');
  assert.equal(typeof format(p.fmt, max), 'string');
  assert.ok(!format(p.fmt, max).includes('undefined'), p.key);
}
// setValue on a bitfield leaves neighbouring bits alone.
const t = new Uint8Array(PROGRAM_SIZE).fill(0xff);
const osc1Mod = timbreParams(0).find(p => p.key === 't1.osc1Mod');
setValue(t, osc1Mod, 2);
assert.equal(t[16 + 16], 0b11101111); assert.equal(getValue(t, osc1Mod), 2);
// Every effect type exposes a param set that fits its 20 slots.
for (let type = 0; type < 18; type++) {
  const x = initProgram(); x[286] = type; x[286 + 24] = type;
  for (const s of [0, 1]) assert.ok(fxParams(x, s).length <= 23);
}
assert.equal(TABLES.VIBRATO.length, 128); assert.equal(TABLES.KEY_TRACK.length, 128);
assert.equal(TABLES.EQ_LOW_FREQ.length, 34); assert.equal(TABLES.EQ_HI_FREQ.length, 26);
assert.equal(programName(initProgram()), 'Init');
assert.equal(slotName(0), 'A.11'); assert.equal(slotName(63), 'A.88'); assert.equal(slotName(64), 'B.11');
console.log(`ok — ${all.length} parameters checked`);

// AI value translation: every factory preset survives bytes -> readable -> bytes for every mapped param.
import { readdirSync, readFileSync } from 'node:fs';
import { parseKorgEditorFile } from '../js/xl/korgfile.js';
import { aiParams, programToAi, applyAiChanges, parameterReference, fromAi, toAi } from '../js/xl/aiparams.js';
let presetCount = 0;
for (const f of readdirSync(new URL('../presets/', import.meta.url))) {
  if (!f.endsWith('.mkxl_all')) continue;
  for (const pr of parseKorgEditorFile(new Uint8Array(readFileSync(new URL(`../presets/${f}`, import.meta.url))))) {
    const { name, settings } = programToAi(pr.data);
    const rebuilt = initProgram();
    const { errors } = applyAiChanges(rebuilt, settings, name);
    assert.deepEqual(errors, [], `${f} ${name}`);
    for (const { key, p } of aiParams(pr.data)) {
      // Compare meaning, not bytes: some lookup tables repeat a value (Time Ratio has five 100% steps).
      assert.equal(toAi(p, getValue(rebuilt, p)), toAi(p, getValue(pr.data, p)), `${f} "${name}" ${key}`);
    }
    presetCount++;
  }
}
const ref = parameterReference(initProgram());
assert.ok(ref.includes('t1.f1Cutoff') && ref.includes('#### Tape Echo') && ref.includes('fx1.Feedback'));
const cutoff = timbreParams(0).find(p => p.key === 't1.f1Cutoff');
assert.throws(() => fromAi(cutoff, 'bright'));
assert.equal(fromAi(cutoff, 300), 127);
console.log(`ok — ${presetCount} presets round-trip through the AI value format`);

// Replies captured from the user's real microKORG XL (global channel 2, firmware 1.04).
const realId = parse([0xF0, 0x7E, 0x01, 0x06, 0x02, 0x42, 0x7E, 0x00, 0x00, 0x00, 0x04, 0x01, 0x01, 0x00, 0xF7]);
assert.ok(realId.isXL); assert.equal(realId.channel, 1); assert.equal(realId.version, '1.04');
const realSearch = parse([0xF0, 0x42, 0x50, 0x01, 0x01, 0x11, 0x7E, 0x00, 0x00, 0x00, 0x04, 0x01, 0x01, 0x00, 0xF7]);
assert.equal(realSearch.type, 'search'); assert.ok(realSearch.isXL); assert.equal(realSearch.channel, 1);
assert.equal(realSearch.sysexFiltered, false); assert.equal(realSearch.version, '1.04');
console.log('ok — real device replies parse correctly');

// Sound types: every bundled preset gets a known type, and every reviewed correction matches a real preset.
import { soundType, TYPES } from '../js/xl/soundtype.js';
import { OVERRIDES } from '../js/xl/sound-types.js';
const seen = new Set(), banks = new Set();
for (const f of readdirSync(new URL('../presets/', import.meta.url))) {
  if (!/\.(mkxl_all|syx)$/.test(f)) continue;
  const bank = f.replace(/\..*/, '');
  banks.add(bank);
  const bytes = new Uint8Array(readFileSync(new URL(`../presets/${f}`, import.meta.url)));
  const programs = f.endsWith('.syx')
    ? splitSysex(bytes).map(parse).filter(m => m && /^(program|currentProgram)$/.test(m.type))
    : parseKorgEditorFile(bytes);
  for (const pr of programs) {
    const { name, settings } = programToAi(pr.data);
    const key = `${bank}/${name.trim()}`;
    seen.add(key);
    assert.ok(TYPES.includes(soundType(name, settings, key)), key);
  }
}
// Corrections for banks that aren't installed (e.g. Korg's, which aren't in the public repo) are skipped.
for (const [key, type] of Object.entries(OVERRIDES)) {
  if (!banks.has(key.split('/')[0])) continue;
  assert.ok(seen.has(key), `override for unknown preset ${key}`);
  assert.ok(TYPES.includes(type), `unknown type ${type}`);
}
console.log(`ok — ${seen.size} preset names typed, ${Object.keys(OVERRIDES).length} corrections valid`);

// Poly / Mono labels: the init program is poly; a mono timbre 1 makes a single program mono.
{
  const d = initProgram();
  assert.equal(voicing(d).kind, 'poly');
  setValue(d, timbreParams(0).find(p => p.key === 't1.voiceAssign'), 0);
  assert.equal(voicing(d).kind, 'mono');
  setValue(d, PROGRAM_PARAMS.find(p => p.key === 'voiceMode'), 2); // split: mono T1 + poly T2
  assert.equal(voicing(d).kind, 'mixed');
}

await import('./seqtest.mjs');
await import('./labtest.mjs');
await import('./rectest.mjs');
await import('./jamtest.mjs');
await import('./metertest.mjs');
await import('./spectest.mjs');
await import('./matchtest.mjs');
await import('./loudtest.mjs');
await import('./rendertest.mjs');
// One way of undoing across documents (core/history.js): edits, a switch away from unsaved work, and back.
{
  const H = await import('../js/core/history.js');
  const undo = [], redo = [];
  H.pushEdit(undo, redo, 'a0'); H.pushEdit(undo, redo, 'a1'); // song A edited twice: now 'a2'
  assert.equal(H.pushSwitch(undo, redo, { doc: 'a2', meta: { file: 'A' }, unsaved: true }), true, 'unsaved work is kept');
  H.pushEdit(undo, redo, 'b0'); // song B edited once: now 'b1'
  let e = H.step(undo, redo, { doc: 'b1', meta: { file: 'B' } });
  assert.equal(e, 'b0', 'first an edit of B');
  e = H.step(undo, redo, { doc: 'b0', meta: { file: 'B' } });
  assert.deepEqual(e, { doc: 'a2', meta: { file: 'A' } }, 'then A comes back with its file');
  assert.equal(H.step(undo, redo, { doc: 'a2', meta: { file: 'A' } }), 'a1', 'and its own edits are under it');
  assert.deepEqual(H.step(redo, undo, { doc: 'a1', meta: { file: 'A' } }), 'a2');
  assert.deepEqual(H.step(redo, undo, { doc: 'a2', meta: { file: 'A' } }), { doc: 'b0', meta: { file: 'B' } }, 'redo goes forward into B');
  // A saved (or untouched) document can be opened again: its edits go, nothing is kept.
  const u2 = ['x', { doc: 'old', meta: {} }, 's0', 's1'], r2 = ['z'];
  assert.equal(H.pushSwitch(u2, r2, { doc: 's2', meta: {}, unsaved: false }), false);
  assert.deepEqual(u2, ['x', { doc: 'old', meta: {} }], 'the saved one\'s edits are dropped, older unsaved work stays');
  assert.equal(r2.length, 0);
  for (let i = 0; i < H.UNDO_DEPTH + 10; i++) H.pushEdit(u2, r2, String(i));
  assert.equal(u2.length, H.UNDO_DEPTH);
  console.log('ok — undo across documents');
}

// Share links (core/sharelink.js): a song or sound in a link's fragment, and back exactly.
{
  const S = await import('../js/core/sharelink.js');
  const { demoSong } = await import('../js/seq/demo.js');
  const { normalizeSong } = await import('../js/seq/model.js');
  const { FACTORY } = await import('../js/lab/sounds.js');
  const song = normalizeSong(demoSong());
  const text = await S.encodeShare('song', song);
  assert.match(text, /^[A-Za-z0-9_-]+$/, 'base64url: safe in a link as it is');
  assert.deepEqual((await S.decodeShare(text)).data, song, 'the song comes back exactly');
  const link = `https://example.org/ostinato/#song=${text}`;
  assert.deepEqual(S.parseShareHash(link), { kind: 'song', text });
  assert.deepEqual((await S.decodeShare(link)).data, song, 'a whole link works too');
  assert.ok(link.length < 8000, `the Demo's link is ${link.length} characters`);
  const kit = FACTORY.find(p => p.name === '808 Kit');
  const t2 = await S.encodeShare('sound', kit);
  assert.deepEqual((await S.decodeShare(t2, 'sound')).data, kit);
  await assert.rejects(S.decodeShare(t2, 'song'), /holds a sound/);
  await assert.rejects(S.decodeShare(text.slice(0, text.length >> 1)), /incomplete or damaged/, 'a link cut short says so');
  await assert.rejects(S.decodeShare('abc'), /incomplete or damaged/);
  assert.equal(S.parseShareHash('#sequencer'), null);
  assert.deepEqual(S.recordingsIn({ a: [{ s: 'Take 1.wav' }], b: 'factory/Wind.wav' }, ['Take 1.wav', 'Other.wav']), ['Take 1.wav']);
  console.log(`ok — share links (Demo ${(link.length / 1000).toFixed(1)} kB, 808 Kit ${(t2.length / 1000).toFixed(1)} kB)`);
}

// The Library: one list of everything (js/core/library.js).
{
  const L = await import('../js/core/library.js');
  const { STOCK } = await import('../js/seq/stock.js');
  const { FACTORY_RACKS } = await import('../js/lab/racks.js');
  const { COLLECTIONS, FACTORY, typeOf } = await import('../js/lab/sounds.js');
  const sounds = [
    ...FACTORY.map(p => ({ key: `synth:f:${p.name}`, instrument: 'synth', name: p.name, type: typeOf(p), bank: 'Factory', mine: false, sound: { kind: 'lab', name: p.name, patch: p } })),
    { key: 'synth:m:My Pad.json', instrument: 'synth', name: 'My Pad', type: 'Pad', bank: 'My Sounds', mine: true, file: 'My Pad.json', sound: { kind: 'lab', name: 'My Pad', patch: {} } },
    { key: 'xl:p:0', instrument: 'xl', name: 'SYN DRUM', type: 'Drums', bank: 'A', mine: false, sound: { kind: 'xl', name: 'SYN DRUM' } },
  ];
  const lib = L.buildLibrary({
    sounds, stock: STOCK, factoryRacks: FACTORY_RACKS, factoryCollections: COLLECTIONS,
    instruments: [
      { file: 'R.json', name: 'Big Room', patch: { kind: 'rack', modules: [{ type: 'reverb' }] } },
      { file: 'J.json', name: 'Jam: Late', patch: { kind: 'jam', title: 'Late', jam: { layers: [{ sound: { name: 'My Pad' } }] } } },
      { file: 'C.json', name: 'Collection: Mine', patch: { kind: 'collection', title: 'Mine', sounds: [{ name: 'My Pad', mine: true }, { name: FACTORY[0].name }] } },
    ],
    patterns: [{ file: 'p.json', name: 'Busy hats', role: 'drums', tags: ['hats'], bpm: 120 }],
    clips: [{ file: 'c.json', name: 'Riff', sound: { name: 'Glass Bell' }, bpm: 100 }],
    audio: [{ file: 'Take.wav', name: 'Take', seconds: 75 }], factorySamples: ['factory/Wind.wav'],
    songs: [{ file: 'Tune.json', name: 'Tune', modified: '2026-11-01' }], factorySongs: [{ name: 'Demo' }],
  });
  const keys = lib.map(e => e.key);
  assert.equal(new Set(keys).size, keys.length, 'library keys are unique');
  for (const [k] of L.KINDS) assert.ok(lib.some(e => e.kind === k), `library has ${k}`);
  for (const e of lib) { assert.ok(e.name && e.type && Array.isArray(e.tags) && Array.isArray(e.collections), e.key); assert.ok(['factory', 'mine'].includes(e.source), e.key); }
  assert.equal(lib.filter(e => e.kind === 'sound').length, FACTORY.length + 2);
  assert.equal(lib.filter(e => e.kind === 'pattern').length, STOCK.length + 1);
  assert.deepEqual(lib.find(e => e.key === 'synth:m:My Pad.json').collections, ['Mine']);
  const first = lib.find(e => e.key === `synth:f:${FACTORY[0].name}`);
  assert.ok(first.collections.includes('Mine'));
  for (const c of COLLECTIONS.filter(x => x.group === 'style')) for (const s of c.sounds) if (!s.mine) assert.ok(lib.find(e => e.key === `synth:f:${s.name}`)?.collections.includes(c.title), `${s.name} in ${c.title}`);
  // From and Character: where a sound comes from is its own grouping, not a collection.
  const { fromOf, characterOf } = await import('../js/lab/sounds.js');
  const lib2 = L.buildLibrary({ sounds, factoryCollections: COLLECTIONS, fromOf, characterOf });
  for (const c of COLLECTIONS.filter(x => x.group === 'from')) for (const s of c.sounds) {
    const e = lib2.find(x => x.key === `synth:f:${s.name}`);
    assert.equal(e?.from, c.title, `${s.name} is from ${c.title}`);
    assert.ok(!e.collections.includes(c.title), `${s.name}: ${c.title} isn't a collection`);
  }
  assert.equal(lib2.find(e => e.key === 'synth:m:My Pad.json').from, 'Yours');
  assert.equal(lib2.find(e => e.key === 'xl:p:0').from, 'microKORG XL');
  assert.ok(L.filterLibrary(lib2, { character: 'Self-playing' }).length >= 20, 'self-playing sounds');
  assert.ok(L.searchLibrary(lib2, 'juno-60 strings').length >= 2, 'search finds by where a sound comes from');
  assert.ok(!lib2.some(e => e.kind === 'collection' && e.name === 'Polysix'), 'a From set isn\'t listed as a collection');
  // The XL's factory sounds are left out of the Library's lists unless asked for; a collection lists its sounds.
  assert.deepEqual(lib.filter(L.deviceFactory).map(e => e.key), ['xl:p:0']);
  assert.deepEqual(L.collectionSounds(lib, lib.find(e => e.key === 'collection:m:C.json')).map(e => e.key), ['synth:m:My Pad.json', `synth:f:${FACTORY[0].name}`]);
  const style = COLLECTIONS.find(c => c.group === 'style');
  assert.equal(L.collectionSounds(lib, lib.find(e => e.key === `collection:f:${style.title}`)).length, style.sounds.length, 'a factory collection lists its sounds');
  assert.equal(lib.find(e => e.kind === 'jam').name, 'Late');
  assert.ok(lib.find(e => e.kind === 'recording' && e.source === 'mine').tags.includes('1:15'));
  // Search and filters.
  assert.deepEqual(L.searchLibrary(lib, 'busy HATS').map(e => e.key), ['pattern:m:p.json']);
  assert.ok(L.searchLibrary(lib, 'mine pad').some(e => e.key === 'synth:m:My Pad.json'), 'search finds by collection');
  assert.equal(L.searchLibrary(lib, '').length, lib.length);
  assert.ok(L.filterLibrary(lib, { kind: 'sound', instrument: 'xl' }).every(e => e.key === 'xl:p:0'));
  assert.ok(L.filterLibrary(lib, { kind: 'sound', source: 'mine' }).length === 1);
  // Favourites and recently used.
  let st = L.cleanState(null);
  st = L.withFavourite(st, 'song:m:Tune.json', true); st = L.withFavourite(st, 'song:m:Tune.json', true);
  assert.deepEqual(st.fav, ['song:m:Tune.json']);
  assert.deepEqual(L.filterLibrary(lib, { fav: true }, st).map(e => e.key), ['song:m:Tune.json']);
  st = L.withFavourite(st, 'song:m:Tune.json', false); assert.deepEqual(st.fav, []);
  for (let k = 0; k < 60; k++) st = L.withUsed(st, `x${k}`, k);
  st = L.withUsed(st, 'song:m:Tune.json', 99); st = L.withUsed(st, 'clip:m:c.json', 100); st = L.withUsed(st, 'song:m:Tune.json', 101);
  assert.equal(st.recent.length, L.RECENT_MAX);
  assert.deepEqual(L.recentOf(lib, st).map(e => e.key), ['song:m:Tune.json', 'clip:m:c.json'], 'recent: newest first, gone ones skipped');
  assert.deepEqual(L.cleanState({ fav: ['a', 'a', 3], recent: [{ key: 'b', at: 1 }, { key: 2 }] }), { fav: ['a'], rate: { a: { r: 1, at: 0 } }, recent: [{ key: 'b', at: 1 }] }, 'old favourites become likes');
  // Likes and not-for-me: a rating per key, taken back with 0 (kept with its time), merged by time.
  {
    let r = L.withRating(L.cleanState(null), 'synth:f:Glass Bell', 1, 10);
    r = L.withRating(r, 'synth:f:Saw Lead', -1, 11);
    assert.equal(L.ratingOf(r, 'synth:f:Glass Bell'), 1);
    assert.equal(L.ratingOf(r, 'synth:f:Saw Lead'), -1);
    assert.deepEqual(r.fav, ['synth:f:Glass Bell'], 'only likes are in the Liked list');
    r = L.withRating(r, 'synth:f:Glass Bell', 0, 12);
    assert.equal(L.ratingOf(r, 'synth:f:Glass Bell'), 0);
    assert.deepEqual(r.fav, []);
    assert.deepEqual(L.cleanState(JSON.parse(JSON.stringify({ rate: r.rate }))).rate, r.rate, 'round trip');
    const m = L.mergeRatings({ a: { r: 1, at: 5 }, b: { r: -1, at: 9 } }, { a: { r: 0, at: 7 }, b: { r: 1, at: 2 }, c: { r: 1, at: 1 } });
    assert.deepEqual(m, { a: { r: 0, at: 7 }, b: { r: -1, at: 9 }, c: { r: 1, at: 1 } }, 'the newer word wins');
  }
  // Sort orders: as listed (unchanged), newest / oldest by added (else modified; undated last), A–Z.
  {
    const list = [{ name: 'b', added: '2026-10-11' }, { name: 'C', modified: '2026-11-02T10:00:00' }, { name: 'a' }, { name: 'd', added: '2026-11-02', modified: '2026-12-01' }, { name: 'e', created: '2026-10-11T09:00:00' }];
    const n = o => L.sortEntries(list, o).map(x => x.name).join('');
    assert.equal(n('listed'), 'bCade');
    assert.equal(n('nonsense'), 'bCade', 'an unknown order is as listed');
    assert.equal(n('newest'), 'Cdeba');
    assert.equal(n('oldest'), 'bedCa');
    assert.equal(n('az'), 'abCde');
    assert.equal(L.addedDate({ modified: 'x' }), 'x');
  }
  console.log('ok — the Library');
}

// The ⌘K palette's results (js/core/palette.js).
{
  const L = await import('../js/core/library.js');
  const { paletteResults } = await import('../js/core/palette.js');
  const e = (key, kind, name, source = 'factory', more = {}) => ({ key, kind, name, type: more.type || 'X', source, tags: [], collections: [], character: [], ...more });
  const lib = [
    e('song:m:Bass Night.json', 'song', 'Bass Night', 'mine', { modified: 2 }), e('song:m:Old.json', 'song', 'Old', 'mine', { modified: 1 }), e('song:f:Demo', 'song', 'Demo'),
    e('synth:f:Acid Bass', 'sound', 'Acid Bass', 'factory', { instrument: 'synth', type: 'Bass' }), e('synth:f:Sub Bass', 'sound', 'Sub Bass', 'factory', { instrument: 'synth', type: 'Bass' }),
    e('synth:m:Bassy.json', 'sound', 'My Bassy', 'mine', { instrument: 'synth', type: 'Bass' }),
    e('xl:p:1', 'sound', 'XL Bass', 'factory', { instrument: 'xl', type: 'Bass' }), e('xl:m:1', 'sound', 'My XL Bass', 'mine', { instrument: 'xl', type: 'Bass' }),
    e('collection:f:Disco', 'collection', 'Disco Bass'), e('collection:m:C.json', 'collection', 'Bass picks', 'mine'),
    e('pattern:f:Walk', 'pattern', 'Walking bass'),
  ];
  const cmds = [{ key: 'new', name: 'New song…', words: 'start' }, { key: 'setup', name: 'Setup', words: 'keyboard' }];
  const ids = r => r.groups.map(g => g.id), names = (r, id) => r.groups.find(g => g.id === id)?.rows.map(x => x.e?.name ?? x.c?.name ?? x.kind);
  let st = L.withUsed(L.withUsed(L.cleanState(null), 'song:m:Old.json', 1), 'xl:p:1', 2);
  // Empty: recent (no XL while it isn't connected), the kinds, the commands.
  let r = paletteResults(lib, cmds, '', { state: st });
  assert.deepEqual(ids(r), ['recent', 'kinds', 'cmds']);
  assert.deepEqual(names(r, 'recent'), ['Old']);
  assert.deepEqual(names(r, 'kinds'), ['song', 'sound', 'pattern', 'collection'], 'factory collections and XL sounds aren\'t counted');
  assert.equal(r.groups[1].rows.find(x => x.kind === 'sound').n, 3);
  assert.deepEqual(names(paletteResults(lib, cmds, '', { state: st, xl: true }), 'recent'), ['XL Bass', 'Old'], 'the XL connected: its sounds too');
  // Typed: commands, then each kind; yours first, then names starting with it.
  r = paletteResults(lib, cmds, 'bass', { state: st });
  assert.deepEqual(ids(r), ['song', 'sound', 'pattern', 'collection']);
  assert.deepEqual(names(r, 'sound'), ['My Bassy', 'Acid Bass', 'Sub Bass']);
  assert.deepEqual(names(r, 'collection'), ['Bass picks']);
  assert.equal(r.hiddenXL, 2, 'XL matches are counted, not shown');
  assert.deepEqual(names(paletteResults(lib, cmds, 'bass', { xl: true }), 'sound'), ['My Bassy', 'My XL Bass', 'Acid Bass', 'Sub Bass', 'XL Bass']);
  assert.deepEqual(ids(paletteResults(lib, cmds, 'start')), ['cmds'], 'commands by their words');
  assert.deepEqual(names(paletteResults(lib, cmds, 'su'), 'sound'), ['Sub Bass']);
  // Rows per heading, More, and a scope.
  r = paletteResults(lib, cmds, 'bass', { perKind: 1 });
  assert.equal(r.groups.find(g => g.id === 'sound').more, 2);
  assert.equal(paletteResults(lib, cmds, 'bass', { perKind: 1, expand: 'sound' }).groups.find(g => g.id === 'sound').more, 0);
  assert.deepEqual(names(paletteResults(lib, cmds, '', { scope: 'song' }), 'song'), ['Bass Night', 'Old', 'Demo'], 'a kind: yours newest first, then factory');
  assert.deepEqual(ids(paletteResults(lib, cmds, 'bass', { scope: 'song' })), ['song'], 'a scope leaves out commands and other kinds');
  console.log('ok — the ⌘K palette');
}

// The travel version's offline list (sw.js) has every page, style and script it uses.
{
  const { readdirSync: ls, readFileSync: read, existsSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const listed = [...read(new URL('sw.js', root), 'utf8').match(/const ASSETS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  const wanted = [...ls(root).filter(f => /\.(html|css)$/.test(f) && f !== 'editor.html'),
    ...(function scripts(dir) { return ls(new URL(dir, root)).flatMap(f => f.endsWith('.js') ? [dir + f] : f.includes('.') ? [] : scripts(`${dir}${f}/`)); })('js/').filter(f => f.split('/').length > 2)
  ].filter(f => f !== 'js/xl/app.js' && f !== 'js/lab/minimoog.js' && f !== 'js/lab/juno106.js' && f !== 'js/lab/arp2600.js' && f !== 'js/lab/ms20.js' && f !== 'js/lab/sound-dates-private.js'); // the XL editor isn't in the travel version; those sound sets aren't public
  const missing = wanted.filter(f => !listed.includes(f)), gone = listed.filter(f => f !== './' && !existsSync(new URL(f, root)));
  if (missing.length || gone.length) throw new Error(`sw.js ASSETS: missing ${missing.join(', ') || '-'}; not found ${gone.join(', ') || '-'}`);
  console.log(`ok — travel version's offline list (${listed.length} files)`);
}
