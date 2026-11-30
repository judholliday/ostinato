// Offline checks for Lab patches: node tools/labtest.mjs (also run by tools/selftest.mjs)
import assert from 'node:assert/strict';
import { normalizePatch, cleanPatch, STARTERS, MODULES, toSlider, fromSlider, paramOf, formatValue, newId, SYNC, syncBeats, VOWELS } from '../js/lab/patch.js';
import { FACTORY, TYPES, typeOf, addedOf } from '../js/lab/sounds.js';
import { heardModules } from '../js/lab/patchview.js';

for (const s of FACTORY) {
  assert.deepEqual(normalizePatch(s).notes, [], `${s.name} is clean`);
  const heard = heardModules(s);
  for (const m of s.modules) assert.ok(heard.has(m.id), `${s.name}: ${m.id} can be heard (nothing dropped, e.g. an effect wired into a per-note module)`);
  assert.ok(TYPES.includes(s.type), `${s.name} has a library type`);
}
assert.equal(new Set(FACTORY.map(s => s.name)).size, FACTORY.length, 'factory sound names are unique');
{ // Every factory sound has the day it was added (js/lab/sound-dates.js); a new one needs tools/sounddates.mjs rerun (after committing it).
  const undated = FACTORY.filter(s => !addedOf(s.name)).map(s => s.name);
  if (undated.length) console.log(`   warning: ${undated.length} factory sounds have no date (commit them, then run node tools/sounddates.mjs): ${undated.slice(0, 6).join(', ')}${undated.length > 6 ? '…' : ''}`);
}
assert.equal(typeOf({ name: 'Wobble Bass', modules: [] }), 'Bass', 'type guessed from the name');
assert.equal(typeOf({ name: 'Thing', modules: [{ type: 'drums' }] }), 'Drums', 'type guessed from the modules');
assert.equal(normalizePatch({ ...STARTERS[0], type: ' Pad ' }).patch.type, 'Pad', 'type kept');
assert.deepEqual(cleanPatch(STARTERS[1]), STARTERS[1], 'normalizing twice changes nothing');

{
  const { patch, notes } = normalizePatch({
    name: '  Test  ', voices: 99, volume: 3,
    modules: [
      { id: 'osc1', type: 'osc', params: { wave: 'zigzag', octave: 9, fine: 12.4 } },
      { id: 'osc1', type: 'osc' }, // duplicate id: renamed
      { id: 'x', type: 'theremin' },
      { id: 'f', type: 'filter', params: { cutoff: 5 } },
      { id: 'amp1', type: 'amp' },
      { id: 'rev', type: 'reverb' },
      { id: 'e', type: 'env' },
    ],
    audio: [{ from: 'osc1', to: 'f' }, { from: 'f', to: 'amp1' }, { from: 'amp1', to: 'f' }, // loop
      { from: 'amp1', to: 'rev' }, { from: 'rev', to: 'f' }, // global -> voice
      { from: 'e', to: 'out' }, { from: 'rev', to: 'out' }],
    mod: [{ from: 'e', to: 'f.cutoff', amount: 99999 }, { from: 'vel', to: 'amp1.level', amount: 0.5 },
      { from: 'osc1', to: 'f.cutoff' }, { from: 'e', to: 'f.type' }, // a sound moving a cutoff (audio rate) is fine
      { from: 'amp1', to: 'osc1.level' }, { from: 'osc1', to: 'rev.mix' }], // ... but not in a loop, nor an effect
    cc: { 74: 'f.cutoff', 75: 'f.type', 300: 'f.cutoff' },
  });
  assert.equal(patch.name, 'Test');
  assert.equal(patch.voices, 16);
  assert.equal(patch.volume, 1);
  assert.deepEqual(patch.modules.map(m => m.id), ['osc1', 'osc2', 'f', 'amp1', 'rev', 'e']);
  assert.deepEqual([patch.modules[0].params.wave, patch.modules[0].params.octave, patch.modules[0].params.fine], ['saw', 3, 12]);
  assert.equal(patch.modules[2].params.cutoff, 20);
  assert.deepEqual(patch.audio, [{ from: 'osc1', to: 'f' }, { from: 'f', to: 'amp1' }, { from: 'amp1', to: 'rev' }, { from: 'rev', to: 'out' }]);
  assert.deepEqual(patch.mod, [{ from: 'e', to: 'f.cutoff', amount: 9600 }, { from: 'vel', to: 'amp1.level', amount: 0.5 }, { from: 'osc1', to: 'f.cutoff', amount: 0 }]);
  assert.deepEqual(patch.cc, { 74: 'f.cutoff' });
  assert.ok(notes.some(n => n.includes('theremin')) && notes.some(n => n.includes('amp1 → f')));
  assert.throws(() => normalizePatch({ name: 'x' }));
  assert.ok(normalizePatch({ modules: [{ type: 'osc' }] }).notes.some(n => n.includes('output')));
}

// Sliders: log settings map evenly in octaves, and round-trip.
{
  const cutoff = paramOf('filter', 'cutoff');
  assert.ok(Math.abs(toSlider(cutoff, 632.5) - 0.5) < 0.01, 'log midpoint');
  for (const x of [0, 0.25, 0.8, 1]) assert.ok(Math.abs(toSlider(cutoff, fromSlider(cutoff, x)) - x) < 1e-9);
  assert.equal(fromSlider(paramOf('osc', 'octave'), 0.6), 1, 'stepped');
  assert.equal(formatValue(cutoff, 2400), '2.40 kHz');
  assert.equal(formatValue(paramOf('amp', 'attack'), 0.005), '5 ms');
  assert.equal(newId({ modules: [{ id: 'osc1' }, { id: 'osc3' }] }, 'osc'), 'osc2');
}
{
  // The arpeggiator: settings cleaned, and the order of notes for each mode.
  const { cleanArp, arpOrder } = await import('../js/lab/patch.js');
  assert.equal(cleanArp({ mode: 'sideways' }), null, 'unknown mode = off');
  assert.deepEqual(cleanArp({ mode: 'up', rate: '1/3', octaves: 9, gate: 7 }), { mode: 'up', rate: '1/16', octaves: 4, gate: 1 });
  assert.equal(normalizePatch({ ...STARTERS[0], arp: { mode: 'off' } }).patch.arp, undefined, 'off is not stored');
  assert.deepEqual(normalizePatch({ ...STARTERS[0], arp: { mode: 'down' } }).patch.arp, { mode: 'down', rate: '1/16', octaves: 1, gate: 0.6 });
  assert.equal(cleanArp({ mode: 'up', latch: true }).latch, true, 'latch kept');
  assert.ok(!('latch' in cleanArp({ mode: 'up', latch: 'yes' })), 'latch only when true');
  const held = [{ note: 64, vel: 90, seq: 0 }, { note: 60, vel: 100, seq: 1 }, { note: 67, vel: 80, seq: 2 }];
  const notes = (mode, octaves = 1) => arpOrder(held, { mode, octaves }).map(n => n.note);
  assert.deepEqual(notes('up'), [60, 64, 67]);
  assert.deepEqual(notes('down'), [67, 64, 60]);
  assert.deepEqual(notes('up-down'), [60, 64, 67, 64], 'the top and bottom notes aren\'t repeated');
  assert.deepEqual(notes('played'), [64, 60, 67]);
  assert.deepEqual(notes('up', 2), [60, 64, 67, 72, 76, 79]);
  assert.deepEqual(notes('up-down', 2), [60, 64, 67, 72, 76, 79, 76, 72, 67, 64]);
  assert.deepEqual(arpOrder([{ note: 120, vel: 1, seq: 0 }], { mode: 'up', octaves: 3 }).map(n => n.note), [120], 'no notes above 127');
  assert.equal(arpOrder(held, { mode: 'up', octaves: 1 })[0].vel, 100, 'each note keeps its velocity');
}
for (const [type, spec] of Object.entries(MODULES)) {
  for (const p of spec.params) assert.ok(p.kind === 'choice' ? p.choices.includes(p.def) : p.kind === 'file' ? p.def === '' || p.def.startsWith('factory/') : p.def >= p.min && p.def <= p.max, `${type}.${p.key} default in range`);
}
{
  // Drum kits: every pad note filled in, values clamped, variations stay in range.
  const { cleanPads, cleanPad, varyPad, KIT_NOTES, PAD_PARAMS, DEFAULT_PADS } = await import('../js/lab/drums.js');
  assert.equal(KIT_NOTES.length, 16, '16 pads');
  assert.deepEqual(Object.keys(cleanPads({})).map(Number).sort(), [...KIT_NOTES].sort(), 'a kit has every pad');
  assert.deepEqual(cleanPads(DEFAULT_PADS), cleanPads(cleanPads(DEFAULT_PADS)), 'cleaning a kit twice changes nothing');
  assert.equal(cleanPad({ t1Pitch: 1e9, nBursts: 2.6, t1Wave: 'kazoo' }, 36).t1Pitch, 5000, 'pitch clamped');
  assert.equal(cleanPad({ nBursts: 2.6 }, 39).nBursts, 3, 'bursts are whole');
  assert.equal(cleanPad({ t1Wave: 'kazoo' }, 36).t1Wave, DEFAULT_PADS[36].t1Wave, 'unknown wave → the pad\'s own');
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const n of KIT_NOTES) for (const amt of [0.15, 0.5]) {
    const v = varyPad(DEFAULT_PADS[n], amt, rnd);
    for (const p of PAD_PARAMS) if (p.kind === 'num') assert.ok(v[p.key] >= p.min && v[p.key] <= p.max, `${n} ${p.key} in range after varying`);
    for (const k of ['t1Level', 't2Level', 'nLevel']) if (DEFAULT_PADS[n][k] === 0) assert.equal(v[k], 0, 'layers that are off stay off');
  }
  const kits = FACTORY.filter(s => s.modules.some(m => m.type === 'drums'));
  assert.ok(kits.length >= 3 && kits.every(k => Object.keys(k.modules.find(m => m.type === 'drums').pads).length === 16), 'factory kits have their pads');
}
{
  // Multi-sample zones: cleaned, sorted, and the right one picked for each note.
  const { cleanZones, zoneFor } = await import('../js/lab/patch.js');
  const z = cleanZones([{ file: 'b.wav', root: 60, lo: 58, hi: 63 }, { file: 'a.wav', root: 48, lo: 0, hi: 57, loopStart: 0.4, loopEnd: 2 }, { file: '' }, null]);
  assert.deepEqual(z.map(x => x.file), ['a.wav', 'b.wav'], 'zones sorted, junk dropped');
  assert.equal(z[0].loopEnd, 1, 'loop points clamped');
  assert.equal(zoneFor(z, 50).file, 'a.wav');
  assert.equal(zoneFor(z, 60).file, 'b.wav');
  assert.equal(zoneFor(z, 100).file, 'b.wav', 'past the last zone: the nearest');
  const { patch } = normalizePatch({ modules: [{ id: 'smp1', type: 'sampler', params: {}, zones: z }], audio: [{ from: 'smp1', to: 'out' }] });
  assert.equal(patch.modules[0].zones.length, 2, 'zones kept by normalizePatch');
}
{
  // A pad's sound: a cleaned copy of another patch; a sound inside it can't carry pad sounds of its own.
  const inner = { name: 'Inner', modules: [{ id: 'd', type: 'drums', params: {}, pads: { 36: { lSound: { name: 'X', patch: STARTERS[0] } } } }], audio: [{ from: 'd', to: 'out' }] };
  const { patch } = normalizePatch({ modules: [{ id: 'd', type: 'drums', params: {}, pads: { 38: { lSound: { name: 'Inner', patch: inner }, lNote: 200 } } }], audio: [{ from: 'd', to: 'out' }] });
  const pad = patch.modules[0].pads[38];
  assert.equal(pad.lSound.name, 'Inner', 'pad sound kept');
  assert.equal(pad.lNote, 96, 'pad note clamped');
  assert.equal(pad.lSound.patch.modules[0].pads[36].lSound, null, 'no sounds inside a pad sound');
  assert.equal(patch.modules[0].pads[36].lSound, null, 'pads without a sound have none');
  assert.equal(normalizePatch({ modules: [{ type: 'drums', pads: { 38: { lSound: { patch: 'junk' } } } }] }).patch.modules[0].pads[38].lSound, null, 'a broken pad sound is dropped');
}
{
  // Effect racks: only effects inside (no racks in racks), cleaned settings, and a saved rack keeps its kind.
  const { cleanRack, MAX_RACK } = await import('../js/lab/patch.js');
  const r = cleanRack({ name: ' Space ', modules: [{ type: 'delay', params: { time: 99 } }, { type: 'osc' }, { type: 'rack' }, { type: 'reverb', off: 1 }] });
  assert.deepEqual(r.modules.map(m => m.type), ['delay', 'reverb']);
  assert.equal(r.name, 'Space');
  assert.equal(r.modules[0].params.time, 2, 'settings clamped');
  assert.equal(r.modules[1].off, true);
  assert.equal(cleanRack({ modules: Array(20).fill({ type: 'eq' }) }).modules.length, MAX_RACK);
  const { patch } = normalizePatch({ name: 'R', kind: 'rack', modules: [{ id: 'rack1', type: 'rack', params: { mix: 3 }, rack: r }], audio: [{ from: 'rack1', to: 'out' }] });
  assert.equal(patch.kind, 'rack');
  assert.equal(patch.modules[0].params.mix, 1);
  assert.equal(patch.modules[0].rack.modules.length, 2);
}
{
  // Play modes and glide; envelope key tracking and velocity settings.
  const base = { modules: [{ id: 'o', type: 'osc' }, { id: 'a', type: 'amp' }, { id: 'e', type: 'env' }], audio: [{ from: 'o', to: 'a' }, { from: 'a', to: 'out' }] };
  assert.deepEqual([normalizePatch({ ...base, play: 'legato', glide: 9 }).patch.play, normalizePatch({ ...base, play: 'legato', glide: 9 }).patch.glide], ['legato', 2]);
  const plain = normalizePatch({ ...base, play: 'poly', glide: 0 }).patch;
  assert.ok(!('play' in plain) && !('glide' in plain), 'poly and no glide are left out');
  assert.equal(normalizePatch({ ...base, play: 'nope' }).patch.play, undefined);
  const { patch } = normalizePatch(base);
  assert.deepEqual([patch.modules[1].params.keytrack, patch.modules[1].params.veltime, patch.modules[2].params.velocity], [0, 0, 0], 'new settings default to off');
  assert.ok(FACTORY.some(s => s.play === 'legato' && s.glide > 0) && FACTORY.some(s => s.modules.some(m => m.params.keytrack > 0 && m.type === 'amp')), 'factory sounds use them');
}
{
  // Effects can be modulated only from global sources (the wheel, a Global LFO).
  const raw = { modules: [{ id: 'o', type: 'organ' }, { id: 'r', type: 'rotary' }, { id: 'g', type: 'glfo' }, { id: 'l', type: 'lfo' }, { id: 'd', type: 'delay' }],
    audio: [{ from: 'o', to: 'r' }, { from: 'r', to: 'd' }, { from: 'd', to: 'out' }],
    mod: [{ from: 'g', to: 'd.mix', amount: 0.5 }, { from: 'wheel', to: 'r.speed', amount: 1 }, { from: 'l', to: 'd.mix', amount: 0.5 }, { from: 'l', to: 'o.pitch', amount: 20 }] };
  const { patch, notes } = normalizePatch(raw);
  assert.deepEqual(patch.mod.map(m => `${m.from}>${m.to}`), ['g>d.mix', 'wheel>r.speed', 'l>o.pitch']);
  assert.equal(notes.length, 1, 'the per-note LFO into an effect is left out, with a note');
  assert.deepEqual(['bar1', 'bar3', 'bar4', 'perc'].map(k => patch.modules[0].params[k]), [8, 8, 0, 'off'], 'organ defaults: 888000000');
  const { RACK_EFFECTS } = await import('../js/lab/patch.js');
  assert.ok(RACK_EFFECTS.includes('rotary') && !RACK_EFFECTS.includes('glfo'), 'the rotary can go in racks; the Global LFO can\'t');
}
{
  // Resonator shapes, step sequences and the Grain delay.
  const { resonatorRatios, RES_SHAPES, stepCurve, RACK_EFFECTS } = await import('../js/lab/patch.js');
  for (const s of RES_SHAPES) {
    const r = resonatorRatios(s);
    assert.ok(r.length >= 10 && r.every((v, i) => v > 0 && (!i || v > r[i - 1])), `${s}: partials rise`);
  }
  assert.deepEqual(resonatorRatios('tube', 3), [1, 3, 5]);
  assert.ok(Math.abs(resonatorRatios('bar', 2)[1] - 2.757) < 0.002, 'a free bar\'s second partial');
  assert.deepEqual([...stepCurve({ length: 2, glide: 0.5, s1: 12, s2: -12, s3: 5 }, 4)], [1, 1, 1, 0, -1, -1, -1, 0], 'steps hold, then slide to the next (the last to the first)');
  assert.equal(stepCurve({ length: 99, glide: 0 }, 2).length, 32, 'at most 16 steps');
  const raw = { modules: [{ id: 'n', type: 'noise' }, { id: 'r', type: 'resonator', params: { shape: 'gong', note: 500 } }, { id: 's', type: 'seq', params: { s1: 40, length: 3.4 } },
    { id: 'gs', type: 'gseq' }, { id: 'g', type: 'grains', params: { hold: 'maybe' } }],
    audio: [{ from: 'n', to: 'r' }, { from: 'r', to: 'g' }, { from: 'g', to: 'out' }],
    mod: [{ from: 's', to: 'r.pitch', amount: 1200 }, { from: 'gs', to: 'g.pitch', amount: 12 }, { from: 's', to: 'g.pitch', amount: 12 }, { from: 'gs', to: 'r.pitch', amount: 100 }] };
  const { patch, notes } = normalizePatch(raw);
  assert.deepEqual([patch.modules[1].params.shape, patch.modules[1].params.note, patch.modules[2].params.s1, patch.modules[2].params.length, patch.modules[4].params.hold], ['bar', 108, 12, 3, 'off']);
  assert.deepEqual(patch.mod.map(m => `${m.from}>${m.to}`), ['s>r.pitch', 'gs>g.pitch', 'gs>r.pitch'], 'a per-note step sequence can\'t move an effect; a global one can move anything');
  assert.equal(notes.length, 1);
  assert.ok(RACK_EFFECTS.includes('grains') && !RACK_EFFECTS.includes('gseq') && !RACK_EFFECTS.includes('resonator'));
}
{
  // Feedback is the one module whose output may go back to an earlier effect; it can't go
  // straight to the output or into a note's own modules, and no other connection may loop.
  const raw = { modules: [{ id: 'o', type: 'osc' }, { id: 'g', type: 'lpg', params: { mode: 'sideways', decay: 99 } }, { id: 'e', type: 'eq' }, { id: 'd', type: 'delay' },
    { id: 'sp', type: 'spectral', params: { state: 'melted' } }, { id: 'fb', type: 'feedback', params: { amount: 5 } }],
    audio: [{ from: 'o', to: 'g' }, { from: 'g', to: 'e' }, { from: 'e', to: 'd' }, { from: 'd', to: 'sp' }, { from: 'sp', to: 'out' },
      { from: 'd', to: 'e' }, { from: 'sp', to: 'fb' }, { from: 'fb', to: 'e' }, { from: 'fb', to: 'out' }, { from: 'fb', to: 'g' }, { from: 'fb', to: 'fb' }],
    mod: [{ from: 'wheel', to: 'sp.frozen', amount: 1 }, { from: 'wheel', to: 'fb.amount', amount: 0.5 }, { from: 'vel', to: 'g.cutoff', amount: 1200 }] };
  const { RACK_EFFECTS } = await import('../js/lab/patch.js');
  const { patch, notes } = normalizePatch(raw);
  assert.deepEqual(patch.audio.map(c => `${c.from}>${c.to}`), ['o>g', 'g>e', 'e>d', 'd>sp', 'sp>out', 'sp>fb', 'fb>e']);
  assert.equal(notes.length, 4, 'the plain loop, feedback to the output, into a note\'s module and into itself are left out');
  assert.equal(patch.mod.length, 3);
  const by = Object.fromEntries(patch.modules.map(m => [m.id, m.params]));
  assert.deepEqual([by.g.mode, by.g.decay, by.sp.state, by.fb.amount], ['both', 5, 'listen', 1.2]);
  assert.ok(heardModules(patch).has('fb'), 'a Feedback module in a loop counts as heard');
  assert.equal(normalizePatch(patch).notes.length, 0, 'a patch with a loop in it normalises again without complaint');
  assert.ok(RACK_EFFECTS.includes('spectral') && !RACK_EFFECTS.includes('feedback') && !RACK_EFFECTS.includes('lpg'));
}
{
  // The Follower listens (audio in) and modulates: it can't move anything that feeds what it hears
  // (directly, through a filter, or through a modulator it moves), its input can come from notes
  // into the Global follower, and what feeds it is heard only when its movement reaches something heard.
  const raw = { modules: [{ id: 'o', type: 'osc' }, { id: 'f', type: 'filter' }, { id: 'l', type: 'lfo' }, { id: 's', type: 'sampler' }, { id: 'n', type: 'noise' },
    { id: 'fo', type: 'follow', params: { output: 'pitch', ref: 'nonsense', gain: 99 } }, { id: 'fs', type: 'follow' }, { id: 'gf', type: 'gfollow', params: { ref: 'the note' } },
    { id: 'dl', type: 'delay' }],
    audio: [{ from: 'o', to: 'f' }, { from: 'f', to: 'out' }, { from: 'f', to: 'fo' }, { from: 's', to: 'fs' }, { from: 'n', to: 'fs' }, { from: 'o', to: 'gf' }, { from: 'f', to: 'dl' }, { from: 'dl', to: 'out' },
      { from: 'fo', to: 'out' }],
    mod: [{ from: 'l', to: 'o.pitch', amount: 10 }, { from: 'fo', to: 'o.pitch', amount: 1200 }, { from: 'fo', to: 'f.cutoff', amount: 1200 }, { from: 'fo', to: 'l.depth', amount: 0.5 },
      { from: 'fs', to: 'f.cutoff', amount: 2400 }, { from: 'gf', to: 'dl.mix', amount: 0.5 }, { from: 'gf', to: 'o.level', amount: -0.5 }, { from: 'fo', to: 'dl.mix', amount: 0.3 }] };
  const { patch, notes } = normalizePatch(raw);
  assert.deepEqual(patch.audio.map(c => `${c.from}>${c.to}`), ['o>f', 'f>out', 'f>fo', 's>fs', 'n>fs', 'o>gf', 'f>dl', 'dl>out'], 'a Follower has no audio out');
  assert.deepEqual(patch.mod.map(c => `${c.from}>${c.to}`), ['l>o.pitch', 'fs>f.cutoff', 'gf>dl.mix'],
    'no loops (fo hears f, fed by o and l; gf hears o), and a per-note Follower can\'t move an effect');
  assert.equal(notes.length, 6);
  const by = Object.fromEntries(patch.modules.map(m => [m.id, m.params]));
  assert.deepEqual([by.fo.ref, by.fo.gain, by.gf.ref], ['the note', 32, 'last note']);
  const heard = heardModules(patch);
  assert.ok(heard.has('fs') && heard.has('s') && heard.has('n'), 'what a Follower hears is heard through it');
  assert.ok(!heard.has('fo'), 'a Follower that moves nothing is not heard');
  assert.ok(!(await import('../js/lab/patch.js')).RACK_EFFECTS.includes('gfollow'));
}
{
  // The Driver: no audio in or out, a modulator heard through what it moves; per-note ones can't
  // move effects, global ones can; its recording's tempo from the setting or the file's name.
  const P = await import('../js/lab/patch.js');
  const raw = { modules: [{ id: 'o', type: 'osc' }, { id: 'f', type: 'filter' }, { id: 'dl', type: 'delay' }, { id: 'd', type: 'driver', params: { timing: 'sometimes' } }, { id: 'gd', type: 'gdriver' }, { id: 'idle', type: 'driver' }],
    audio: [{ from: 'o', to: 'f' }, { from: 'f', to: 'dl' }, { from: 'dl', to: 'out' }, { from: 'o', to: 'd' }, { from: 'd', to: 'out' }],
    mod: [{ from: 'd', to: 'f.cutoff', amount: 2400 }, { from: 'd', to: 'dl.mix', amount: 0.5 }, { from: 'gd', to: 'dl.mix', amount: 0.3 }, { from: 'gd', to: 'o.level', amount: -0.2 }] };
  const { patch } = normalizePatch(raw);
  assert.deepEqual(patch.audio.map(c => `${c.from}>${c.to}`), ['o>f', 'f>dl', 'dl>out'], 'a Driver has no audio in or out');
  assert.deepEqual(patch.mod.map(c => `${c.from}>${c.to}`), ['d>f.cutoff', 'gd>dl.mix', 'gd>o.level'], 'a per-note Driver can\'t move an effect');
  const by = Object.fromEntries(patch.modules.map(m => [m.id, m.params]));
  assert.equal(by.d.timing, 'to the tempo');
  assert.equal(by.d.file, 'factory/Drum Loop (100 bpm).wav', 'the Drum Loop by default');
  assert.equal(by.gd.restart, 'free');
  const heard = heardModules(patch);
  assert.ok(heard.has('d') && heard.has('gd') && !heard.has('idle'), 'a Driver is heard through what it moves');
  assert.equal(P.recordingTempo({ file: 'factory/Drum Loop (100 bpm).wav', bpm: 0 }), 100);
  assert.equal(P.recordingTempo({ file: 'x (92.5 BPM).wav', bpm: 0 }), 92.5);
  assert.equal(P.recordingTempo({ file: 'x (100 bpm).wav', bpm: 120 }), 120, 'the setting wins');
  assert.equal(P.recordingTempo({ file: 'x.wav', bpm: 0 }), 0);
  assert.ok(!P.RACK_EFFECTS.includes('gdriver'));
  for (const n of ['Talking Chord', 'Drum-Struck Keys']) {
    const s = FACTORY.find(x => x.name === n);
    assert.ok(s.modules.some(m => m.type === 'driver' && m.params.timing === 'to the tempo') && !s.modules.some(m => m.type === 'sampler'), `${n} uses a Driver`);
  }
}
{
  // Feedback's pitch settings and what can move it: global sources only (a Global envelope and
  // LFO among them), on its amount, delay, tone and low cut.
  const raw = { modules: [{ id: 'o', type: 'osc' }, { id: 'e', type: 'eq' }, { id: 'fb', type: 'feedback', params: { tune: 'by ear', interval: 40, time: 0.001 } },
    { id: 'ge', type: 'genv', params: { decay: 99 } }, { id: 'gl', type: 'glfo', params: { phase: 2 } }, { id: 'en', type: 'env' }],
    audio: [{ from: 'o', to: 'e' }, { from: 'e', to: 'out' }, { from: 'e', to: 'fb' }, { from: 'fb', to: 'e' }],
    mod: [{ from: 'ge', to: 'fb.time', amount: 5 }, { from: 'gl', to: 'fb.tone', amount: 1200 }, { from: 'wheel', to: 'fb.lowcut', amount: 1200 }, { from: 'wheel', to: 'ge.depth', amount: 1 }, { from: 'en', to: 'fb.tone', amount: 100 }] };
  const { patch, notes } = normalizePatch(raw);
  const by = Object.fromEntries(patch.modules.map(m => [m.id, m.params]));
  assert.deepEqual([by.fb.tune, by.fb.interval, by.fb.time, by.ge.decay, by.gl.phase], ['free', 24, 0.006, 20, 1]);
  assert.deepEqual(patch.mod.map(m => `${m.from}>${m.to}:${m.amount}`), ['ge>fb.time:0.2', 'gl>fb.tone:1200', 'wheel>fb.lowcut:1200', 'wheel>ge.depth:1']);
  assert.equal(notes.length, 1, 'a per-note envelope can\'t move the Feedback module');
}
{
  // The soundboard: finite, wide above 300 Hz, and its sides cancel in mono (left = mid + side,
  // right = mid − side).
  const { soundboardImpulse } = await import('../js/lab/engine.js');
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const [L, R] = soundboardImpulse(44100, { type: 'grand', width: 0.7 }, null, rnd);
  assert.ok(L.every(Number.isFinite) && R.every(Number.isFinite) && L.length === R.length, 'soundboard response is finite');
  let mid = 0, side = 0;
  for (let i = 0; i < L.length; i++) { mid += ((L[i] + R[i]) / 2) ** 2; side += ((L[i] - R[i]) / 2) ** 2; }
  assert.ok(side > 0.05 * mid && side < mid, 'the soundboard is wide but mostly in the middle');
}
{
  // The string worklet (run here with stand-ins for the AudioWorklet globals): the dispersion
  // filter puts a grand's partials where its inharmonicity says, and the hammer gets shorter and
  // stronger the harder it's played.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/lab/fxworklet.js', import.meta.url), 'utf8');
  const code = src.slice(src.indexOf('`') + 1, src.indexOf('`;'));
  const g = { sampleRate: 44100 };
  new Function('sampleRate', 'AudioWorkletProcessor', 'registerProcessor', 'out', code + '\nObject.assign(out, { dispersion, pianoB, hammerForce });')(44100, class { constructor() { this.port = {}; } }, (n, c) => { g[n] = c; }, g);
  for (const note of [36, 48, 60, 72, 84]) {
    const d = g.dispersion(440 * 2 ** ((note - 69) / 12), g.pianoB(note));
    assert.ok(d.M > 0 && d.e < 5, `note ${note}: partials within 5 cents rms of a grand's (${d.e.toFixed(2)}, ${d.M} stages)`);
  }
  const soft = g.hammerForce(261.6, 0.3, { strings: 3, velocity: 0.85 }), hard = g.hammerForce(261.6, 1, { strings: 3, velocity: 0.85 });
  assert.ok(hard.contact < soft.contact && hard.peak > 3 * soft.peak, 'harder hammer blows are shorter and stronger');
  assert.ok(soft.contact > 0.0012 && soft.contact < 0.003, 'C4 hammer contact about 1.5-2 ms');
  // Coupled strings: a fast prompt sound, then an aftersound decaying at the Decay setting's rate.
  const level = (opts, secs = 6) => {
    globalThis.currentFrame = 0;
    const v = new g['ost-string']({ processorOptions: { excite: 'hammer', position: 0.125, decay: 13.5, highs: 7.6, keydecay: 1, stiffness: 0.5, strings: 3, detune: 1, velocity: 0.85, freq: 261.6, start: 0, vel: 0.6, ...opts } });
    const out = [], ch = new Float32Array(128);
    for (let f = 0; f < 44100 * secs; f += 128) { globalThis.currentFrame = f; v.process([], [[ch]], { detune: [0], damp: [0] }); out.push(ch.reduce((a, x) => a + x * x, 0)); }
    const db = t => { const i = Math.round(t * 44100 / 128); let e = 0; for (let k = i; k < i + 34; k++) e += out[k]; return 10 * Math.log10(e); };
    return { early: db(0.05) - db(1), late: (db(3) - db(5.5)) / 2.5 };
  };
  // (Detuning and strike times are random per note: seeded here, and averaged over three notes.)
  const random = Math.random;
  let seed = 3; Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const avg = opts => { const r = [0, 1, 2].map(() => level(opts)); return { early: r.reduce((a, x) => a + x.early, 0) / 3, late: r.reduce((a, x) => a + x.late, 0) / 3 }; };
  const loose = avg({ coupling: 0 }), coupled = avg({ coupling: 1 });
  // The damper stops the note: 30+ dB down 0.3 s after the key is let go (Damper 0.22 s).
  {
    globalThis.currentFrame = 0;
    const v = new g['ost-string']({ processorOptions: { excite: 'hammer', position: 0.125, decay: 13.5, highs: 7.6, stiffness: 0.5, strings: 3, detune: 1, coupling: 1, release: 0.22, velocity: 0.85, freq: 261.6, start: 0, vel: 0.6 } });
    const e = [], ch = new Float32Array(128);
    for (let f = 0; f < 44100 * 1.4; f += 128) { globalThis.currentFrame = f; v.process([], [[ch]], { detune: [0], damp: [f >= 44100 ? 1 : 0] }); e.push(ch.reduce((a, x) => a + x * x, 0)); }
    const db = t => 10 * Math.log10(e.slice(Math.round(t * 344.5), Math.round(t * 344.5) + 17).reduce((a, x) => a + x, 0));
    assert.ok(db(0.95) - db(1.3) > 30, `the damper stops the note (${(db(0.95) - db(1.3)).toFixed(1)} dB in 0.3 s)`);
  }
  // Una corda: a little quieter, not silent (the string that isn't struck picks up the others).
  {
    const peak = unacorda => { globalThis.currentFrame = 0; const v = new g['ost-string']({ processorOptions: { excite: 'hammer', decay: 13.5, strings: 3, detune: 1, coupling: 1, freq: 261.6, start: 0, vel: 0.6, unacorda } }); let m = 0; const ch = new Float32Array(128); for (let f = 0; f < 44100; f += 128) { globalThis.currentFrame = f; v.process([], [[ch]], { detune: [0], damp: [0] }); for (const x of ch) m = Math.max(m, Math.abs(x)); } return m; };
    const ratio = 20 * Math.log10(peak(true) / peak(false));
    assert.ok(ratio < 0.5 && ratio > -6, `una corda is a little quieter (${ratio.toFixed(1)} dB)`);
  }
  Math.random = random;
  // Pedal resonance: silent with the pedal up, ringing on after the input stops with it down.
  {
    const R = g['ost-resonance'];
    const run = (pedal, held = 0, open = 0) => {
      const r = new R();
      const tone = Float32Array.from({ length: 128 }, (_, i) => Math.sin(2 * Math.PI * 261.6 * i / 44100) * 0.3), quiet = new Float32Array(128);
      const o0 = new Float32Array(128), o1 = new Float32Array(128); let after = 0;
      const prm = { amount: [0.5], ring: [1], pedal: [pedal], open: [open], held0: [held], held1: [held], held2: [held], held3: [held] };
      for (let b = 0; b < 700; b++) { r.process([[b < 344 ? tone : quiet]], [[o0, o1]], prm); if (b > 400) after += o0.reduce((a, x) => a + x * x, 0); }
      return after;
    };
    assert.equal(run(0), 0, 'pedal up: the other strings are damped');
    assert.equal(run(1, 2 ** 22 - 1), 0, 'strings of notes that are sounding are left out (held bits)');
    assert.ok(run(1) > 0, 'pedal down: they ring on after the note');
    assert.ok(run(0, 0, 1) > 0, 'Strings ring = always: they ring without the pedal');
  }
  assert.ok(coupled.early > loose.early + 2, `coupling makes the prompt sound fall faster (${coupled.early.toFixed(1)} vs ${loose.early.toFixed(1)} dB in 1 s)`);
  assert.ok(coupled.late > 2.5 && coupled.late < 9, `the aftersound decays near 60/13.5 = 4.4 dB/s (${coupled.late.toFixed(1)})`);
}
// Tempo sync note lengths (beats), and every choice parses; the vowel table is complete.
assert.deepEqual(['1/1', '1/4', '1/8.', '1/8t', '1/16', '4/1'].map(syncBeats), [4, 1, 0.75, 1 / 3, 0.25, 16]);
assert.ok(SYNC.every(v => v === 'off' || syncBeats(v) > 0) && syncBeats('off') === 0);
assert.ok(VOWELS.length === 5 && VOWELS.every(f => f.length === 3 && f[0] < f[1] && f[1] < f[2]));
// Old patches get the new settings' defaults (no unison, no sync).
{
  const p = cleanPatch({ name: 'Old', modules: [{ id: 'o', type: 'osc', params: { wave: 'saw' } }, { id: 'l', type: 'lfo', params: { rate: 3 } }], audio: [{ from: 'o', to: 'out' }], mod: [] });
  assert.deepEqual([p.modules[0].params.unison, p.modules[1].params.sync, p.modules[1].params.rate], [1, 'off', 3]);
}
{
  // The Piano module: its data (pianos/, made by tools/piano) is whole, a key press takes the nearest
  // fitted note at most a semitone and a half away, softer playing is quieter and duller, and the
  // worklet's resonators ring at the frequency, level and decay they're given.
  const { readFileSync, statSync } = await import('node:fs');
  const data = JSON.parse(readFileSync(new URL('../pianos/steinway-b.json', import.meta.url), 'utf8'));
  const frames = statSync(new URL('../pianos/steinway-b.strikes', import.meta.url)).size / 4;
  assert.equal(data.notes.length, 30);
  for (const d of data.notes) {
    assert.ok(d.modes.length % 7 === 0 && d.modes.length > 0 && d.modes.every(Number.isFinite), `piano note ${d.note}: modes`);
    assert.ok(Math.abs(1200 * Math.log2(d.f0 / (440 * 2 ** ((d.note - 69) / 12)))) < 60, `piano note ${d.note}: in tune`);
    for (const s of [d.ff, d.pp]) if (s) assert.ok(s[0] >= 0 && s[0] + s[1] <= frames && s[2] > 0, `piano note ${d.note}: strike inside the file`);
    assert.ok(d.ff && d.soft < -10 && d.soft > -40, `piano note ${d.note}: a loud strike, and soft is 10-40 dB quieter`);
  }
  const { pianoNote } = await import('../js/lab/engine.js');
  const piano = { notes: data.notes.map(d => ({ ...d, cents: 1200 * Math.log2(d.f0 / (440 * 2 ** ((d.note - 69) / 12))), count: d.modes.length / 7 })), strikes: new Map(data.notes.map(d => [d.note, { ff: {}, pp: d.pp ? {} : null }])) };
  const energy = v => { let e = 0, hi = 0; for (let i = 0; i < v.modes.length; i += 6) { const a = v.modes[i + 2] ** 2 + v.modes[i + 4] ** 2; e += a; if (v.modes[i] > 2000) hi += a; } return [e, hi / e]; };
  for (let note = 21; note <= 108; note++) {
    const v = pianoNote(piano, note, 100);
    assert.ok(Math.abs(Math.log2(v.ratio)) < 1.6 / 12, `key ${note}: moved ${(12 * Math.log2(v.ratio)).toFixed(2)} semitones`);
  }
  const loud = energy(pianoNote(piano, 60, 120)), soft = energy(pianoNote(piano, 60, 30));
  assert.ok(10 * Math.log10(loud[0] / soft[0]) > 15 && soft[1] < loud[1], 'played softly, middle C is over 15 dB quieter and has less above 2 kHz');
  assert.ok(pianoNote(piano, 60, 64).damper > 0 && pianoNote(piano, 96, 64).damper === 0, 'dampers up to E6, none in the top octaves');
  const felt = energy(pianoNote(piano, 60, 120, { hardness: 0.2 }));
  assert.ok(Math.abs(10 * Math.log10(felt[0] / loud[0])) < 6 && felt[1] < loud[1] / 2, 'a soft hammer: about as loud, under half as much above 2 kHz');
  const honky = pianoNote(piano, 60, 100, { detune: 14 }), plain = pianoNote(piano, 60, 100);
  assert.equal(honky.modes.length, plain.modes.length * 3, 'out of tune: three strings');
  assert.ok(Math.abs(1200 * Math.log2(honky.modes[0] / plain.modes[0])) > 5 && Math.abs(1200 * Math.log2(honky.modes[0] / plain.modes[0])) < 25, 'tuned 5-25 cents off');
  const src = readFileSync(new URL('../js/lab/fxworklet.js', import.meta.url), 'utf8');
  const g = {};
  globalThis.currentFrame = 0;
  new Function('sampleRate', 'AudioWorkletProcessor', 'registerProcessor', src.slice(src.indexOf('`') + 1, src.indexOf('`;')))(44100, class { constructor() { this.port = {}; } }, (n, c) => { g[n] = c; });
  const v = new g['ost-piano']({ processorOptions: { modes: new Float64Array([441, 3, 0.25, 0, 0.125, 0]), start: 0, ramp: 0, damper: 0.2 } });
  const L = new Float32Array(44100), R = new Float32Array(44100);
  const run = (from, to, damp) => { for (let f = from; f < to; f += 128) { globalThis.currentFrame = f; const l = new Float32Array(128), r = new Float32Array(128); v.process([], [[l, r]], { damp: [damp] }); L.set(l.subarray(0, Math.min(128, 44100 - f)), f); R.set(r.subarray(0, Math.min(128, 44100 - f)), f); } };
  run(0, 22016, 0); run(22016, 44100, 1);
  assert.ok(Math.abs(L[0] - 0.5) < 1e-6 && Math.abs(R[0] - 0.25) < 1e-6, 'a mode starts at twice its amplitude (cosine), per channel');
  assert.ok(Math.abs(L[4410] - 0.5 * Math.exp(-0.3) * Math.cos(2 * Math.PI * 441 * 0.1)) < 1e-4, 'and rings at its frequency and decay rate');
  let late = 0; for (let i = 39000; i < 44100; i++) late = Math.max(late, Math.abs(L[i]));
  assert.ok(late < 1e-4, 'the damper stops it (60 dB in its time)');
}
// Macros (Tone, Mood, Shape): automatic ones point at real settings and move them between low and
// high; a patch's own are kept by the cleaner; knobs turn the macro they're set to, else a learned setting.
{
  const P = await import('../js/lab/patch.js');
  const none = { tone: [], mood: [], shape: [] };
  for (const raw of FACTORY) {
    const p = cleanPatch(raw), ms = P.macrosOf(p);
    for (const [name] of P.MACROS) {
      if (!ms[name].length) { none[name].push(p.name); continue; }
      assert.ok(ms[name].length <= P.MAX_MACRO_TARGETS);
      for (const x of [0, 0.37, 1]) {
        const out = P.setMacro(p, name, x);
        assert.equal(out.length, ms[name].length, `${p.name} ${name}`);
        // Stepped settings land on a step, so the position comes back within a step of what was asked.
        const [id, key] = ms[name][0].to.split('.'), spec = paramOf(p.modules.find(m => m.id === id).type, key);
        assert.ok(Math.abs(P.macroValue(p, ms[name]) - x) < (spec.step ? 0.2 : 0.02), `${p.name} ${name} at ${x}: ${P.macroValue(p, ms[name])}`);
      }
      assert.deepEqual(cleanPatch(p), p, `${p.name}: still clean after ${name}`);
    }
  }
  assert.ok(none.tone.length < FACTORY.length * 0.15 && none.shape.length < FACTORY.length * 0.1, `too many sounds without a macro: tone ${none.tone.length}, mood ${none.mood.length}, shape ${none.shape.length}`);
  const p = cleanPatch({ ...STARTERS[0], cc: { 20: `${STARTERS[0].modules[0].id}.level` },
    macros: { tone: [{ to: `${STARTERS[0].modules[0].id}.level`, lo: 0.2, hi: 0.6 }, { to: 'nope.level', lo: 0, hi: 1 }, { to: `${STARTERS[0].modules[0].id}.wave`, lo: 0, hi: 1 }], mood: [], junk: [] } });
  const id = p.modules[0].id;
  assert.deepEqual(p.macros, { tone: [{ to: `${id}.level`, lo: 0.2, hi: 0.6 }], mood: [] }, 'own macros: bad targets dropped, an empty one kept (it means none)');
  assert.deepEqual(P.macrosOf(p).mood, []);
  assert.deepEqual(P.setMacro(p, 'tone', 0.5), [[id, 'level', 0.4]]);
  assert.ok(Math.abs(P.macroValue(p, p.macros.tone) - 0.5) < 1e-9);
  // Knobs start from the setting: the first message after a pause only notes where the knob is.
  const tone = cc => (cc === 70 ? 'tone' : null);
  assert.deepEqual(P.turnKnob(p, 70, 30, tone, null, 0), [], 'the first turn moves nothing');
  assert.ok(Math.abs(P.macroValue(p, p.macros.tone) - 0.5) < 1e-9);
  P.turnKnob(p, 70, 40, tone, null, 10);
  assert.ok(Math.abs(P.macroValue(p, p.macros.tone) - (0.5 + 10 * 0.5 / 97)) < 1e-9, 'then it moves from where the setting was');
  assert.deepEqual(P.turnKnob(p, 70, 127, tone, null, 20), [[id, 'level', 0.6]], 'and reaches the end with the knob');
  P.turnKnob(p, 70, 0, tone, null, 30); assert.ok(Math.abs(P.macroValue(p, p.macros.tone)) < 1e-9, 'and the other end');
  P.turnKnob(p, 70, 64, tone, null, 5000); assert.ok(Math.abs(P.macroValue(p, p.macros.tone)) < 1e-9, 'after a pause the knob is noted afresh');
  assert.equal(P.knobPickup(0.8, 20, 127), 1); assert.equal(P.knobPickup(0.8, 20, 0), 0); assert.equal(P.knobPickup(0.8, 20, 20), 0.8);
  P.turnKnob(p, 20, 64, () => null, null, 0);
  assert.equal(P.turnKnob(p, 20, 0, () => null, null, 10)[0][2], 0, 'a knob the sound learned');
  assert.equal(P.turnKnob(p, 21, 64, () => null), null);
  console.log(`   macros: no Tone on ${none.tone.length}, no Mood on ${none.mood.length}, no Shape on ${none.shape.length} of ${FACTORY.length}`);
  if (process.env.MACROS) console.log(none);
}
// The panel: knobs that move settings and connection amounts; positions read from the patch.
{
  const P = await import('../js/lab/patch.js');
  const raw = { name: 'Panel test', modules: [{ id: 'o', type: 'osc' }, { id: 'f', type: 'filter' }, { id: 'e', type: 'env' }, { id: 'a', type: 'amp' }],
    audio: [{ from: 'o', to: 'f' }, { from: 'f', to: 'a' }, { from: 'a', to: 'out' }], mod: [{ from: 'e', to: 'f.cutoff', amount: 2400 }],
    panel: [{ label: 'Env', targets: [{ to: 'e>f.cutoff', lo: 0, hi: 9600 }, { to: 'nope>f.cutoff', lo: 0, hi: 1 }] }, null, { label: 'Cut', targets: [{ to: 'f.cutoff', lo: 30, hi: 16000 }] }] };
  const p = P.normalizePatch(raw).patch;
  assert.equal(p.panel.length, 3);
  assert.equal(p.panel[0].targets.length, 1, 'a connection that isn\'t there is left out');
  assert.equal(p.panel[1], null);
  assert.equal(P.panelValue(p, 0), 0.25);
  P.turnKnob(p, 70, 64, () => 'tone', cc => (cc === 70 ? 0 : null), 1e6);
  assert.equal(p.mod[0].amount, 2400, 'a panel knob starts from where it is');
  assert.deepEqual(P.turnKnob(p, 70, 127, () => 'tone', cc => (cc === 70 ? 0 : null), 1e6 + 10), [['mod', 0, 9600]], 'a panel knob before a macro');
  assert.equal(p.mod[0].amount, 9600);
  assert.equal(P.turnKnob(p, 71, 127, () => null, cc => (cc === 71 ? 1 : null)), null, 'nothing on that knob here');
  P.setPanel(p, 2, 0); assert.equal(p.modules.find(m => m.id === 'f').params.cutoff, 30);
  const { PROPHET5 } = await import('../js/lab/prophet5.js');
  for (const s of PROPHET5) {
    const f = FACTORY.find(x => x.name === s.name);
    assert.deepEqual(f.panel.map(k => k?.targets.length || 0), s.panel.map(k => k?.targets.length || 0), `${s.name}: its panel kept`);
    assert.ok(f.panel.slice(0, 6).every(Boolean), `${s.name}: knobs 1-6 all there`);
  }
  console.log('   panel: knobs move settings and connections; every P5 sound has its panel');
}
// Ask AI: a factory sound written as the AI answers (compact, settings as {key, value}) comes back the same.
{
  const A = await import('../js/lab/aidesign.js');
  const asAnswer = s => { const c = A.compact(s);
    return { ...c, summary: 'x', arp: s.arp ? { ...s.arp, latch: !!s.arp.latch } : { mode: 'off' },
      modules: c.modules.map(m => ({ ...m, params: Object.entries(m.params).map(([key, value]) => ({ key, value })) })),
      audio: s.audio, mod: s.mod }; };
  for (const s of FACTORY.filter(x => !x.modules.some(m => m.type === 'drums' || m.type === 'rack'))) {
    const { patch, notes } = A.fromAnswer(asAnswer(s));
    assert.deepEqual(notes, [], `${s.name}: read back cleanly`);
    const strip = p => JSON.stringify({ ...p, cc: {}, macros: undefined, panel: undefined, author: undefined, license: undefined, modules: p.modules.map(m => ({ ...m, params: Object.fromEntries(Object.entries(m.params).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1000) / 1000 : v])) })) });
    assert.equal(strip(patch), strip(s), `${s.name}: the same sound after the AI's format`);
  }
  const bad = A.fromAnswer({ name: 'X', type: 'Pad', modules: [{ id: 'osc1', type: 'osc', params: [{ key: 'colour', value: 1 }] }, { id: 'lfo1', type: 'lfo', params: [] }],
    audio: [{ from: 'osc1', to: 'out' }], mod: [], arp: { mode: 'off' } });
  assert.ok(bad.notes.some(n => /colour/.test(n)) && bad.notes.some(n => /Not heard/.test(n)), 'unknown settings and unheard modules are reported');
  assert.equal(A.levelVolume(0.8, -17).volume, 0.8);
  assert.equal(A.levelVolume(0.8, -12).volume, 0.4);
  assert.match(A.levelVolume(0.8, -90).note, /no sound/);
  assert.match(A.levelVolume(0.5, -40).note, /Quiet/);
}
// Contributed sounds (sounds/community/): clean, typed, named once, credited and licensed, using
// only factory samples, and js/lab/community.js built from exactly these files.
{
  const C = await import('./community.mjs');
  const { readFileSync, readdirSync } = await import('node:fs');
  const { COMMUNITY } = await import('../js/lab/community.js');
  const list = C.readCommunity();
  const others = new Set(FACTORY.map(s => s.name).filter(n => !COMMUNITY.some(c => c.name === n)));
  const problems = C.communityProblems(list, { normalizePatch, types: TYPES, factoryNames: others, samples: readdirSync(new URL('../samples/', import.meta.url)) });
  assert.deepEqual(problems, [], 'contributed sounds are fine');
  assert.equal(readFileSync(new URL('../js/lab/community.js', import.meta.url), 'utf8'), C.communityModule(list), 'js/lab/community.js is up to date (run: node tools/community.mjs)');
  for (const c of COMMUNITY) assert.ok(FACTORY.some(s => s.name === c.name && s.author === c.author), `${c.name} is in the factory library with its author`);
  // what the check catches
  const bad = C.communityProblems([{ file: 'x.json', sound: { ...list[0].sound, name: 'Init', license: 'free', author: '',
    modules: [...list[0].sound.modules, { id: 'smp', type: 'sampler', params: { file: 'My Take.wav', colour: 1 } }] } }],
    { normalizePatch, types: TYPES, factoryNames: others, samples: [] });
  for (const re of [/already taken/, /needs an author/, /needs a license/, /My Take\.wav/, /unknown setting colour/]) assert.ok(bad.some(n => re.test(n)), `the community check reports ${re}`);
  console.log(`   community: ${list.length} contributed sound${list.length === 1 ? '' : 's'} checked`);
}
// docs/sound-format.md's module reference is generated from MODULES.
{
  const F = await import('./soundformat.mjs');
  assert.equal(F.docText(), F.withReference(F.docText()), 'docs/sound-format.md lists the modules as they are (run: node tools/soundformat.mjs)');
}
// The fingerprint baseline (tools/fingerprint.html) names factory sounds.
{
  const { readFileSync } = await import('node:fs');
  const fp = JSON.parse(readFileSync(new URL('./fingerprints.json', import.meta.url), 'utf8'));
  const src = readFileSync(new URL('./fingerprint.js', import.meta.url), 'utf8');
  const names = JSON.parse(src.match(/export const SOUNDS = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"'));
  for (const n of names) assert.ok(FACTORY.some(s => s.name === n) && fp.sounds[n], `fingerprint sound ${n} is a factory sound in the baseline`);
}
// The format's version: a file from a newer Ostinato says so, and lists what it left out.
{
  const { VERSION } = await import('../js/lab/patch.js');
  const newer = normalizePatch({ ...STARTERS[0], version: VERSION + 1, modules: [...STARTERS[0].modules.map(m => m.id === 'osc1' ? { ...m, params: { ...m.params, shimmer: 1 } } : m), { id: 'q', type: 'quantum' }] });
  assert.ok(newer.notes.some(n => /newer Ostinato/.test(n)), 'a newer file is noted');
  assert.ok(newer.notes.some(n => /shimmer/.test(n)) && newer.notes.some(n => /quantum/.test(n)), 'its unknown settings and modules are listed');
  assert.deepEqual(normalizePatch({ ...STARTERS[0], version: VERSION, modules: STARTERS[0].modules.map(m => ({ ...m, params: { ...m.params, shimmer: 1 } })) }).notes, [], 'unknown settings in a current file are dropped quietly (old saved sounds)');
  assert.equal(normalizePatch({ ...STARTERS[0], author: ' A ', license: 'CC0-1.0' }).patch.author, 'A', 'author kept');
}
{
  // The Wavetable module's tables: 64 waves each, never past full level, no harmonic at or above
  // half a level's cycle length (so each level is band-limited), and the worklet code parses.
  const W = await import('../js/lab/wavetables.js');
  for (const name of W.WT_TABLES) {
    const t = W.wtBuild(name, name === 'vocal' ? '6-bit' : 'clean');
    for (const l of t.levels) {
      assert.equal(l.data.length, W.WT_WAVES * (l.N + 1));
      assert.ok(l.N >= 4 * l.H, `${name}: ${l.N} points hold ${l.H} harmonics`);
      let pk = 0; for (const v of l.data) pk = Math.max(pk, Math.abs(v));
      assert.ok((l.H < 16 || pk > 0.02) && pk < 1.2, `${name} (H ${l.H}): peak ${pk.toFixed(2)}`);
    }
  }
  const s = W.wtSpectrum('harmonics', 0);
  assert.ok(Math.abs(s.b[1] - 1) < 1e-9 && s.b[2] === 0, 'position 0 of the harmonics table is a sine');
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentTime', 'currentFrame', W.WAVETABLE_WORKLET)(class {}, () => {}, 44100, 0, 0);
}
{
  // Sound breeding (js/lab/breed.js): every factory sound mutated subtly and wildly stays clean and
  // playable, the same seed gives the same sound, tuning only moves on purpose, and crosses keep A's
  // sources while carrying something of B.
  const B = await import('../js/lab/breed.js');
  const { isSource } = await import('../js/lab/patch.js');
  const sources = B.soundMakers;
  for (const s of FACTORY) for (const amount of [B.SUBTLE, B.WILD]) {
    const r = B.mutateSound(s, { amount, seed: s.name });
    assert.deepEqual(normalizePatch(r.patch).notes, [], `${s.name} mutant is clean`);
    assert.ok(sources(r.patch).length && r.patch.audio.some(c => c.to === 'out'), `${s.name} mutant can be heard`);
    assert.ok(r.notes.length, `${s.name} mutant says what changed`);
    assert.notEqual(JSON.stringify([r.patch.modules, r.patch.mod]), JSON.stringify([normalizePatch(s).patch.modules, normalizePatch(s).patch.mod]), `${s.name} mutant differs`);
    if (amount === B.SUBTLE) for (const m of s.modules) {
      const n = r.patch.modules.find(x => x.id === m.id);
      if (n && isSource(m.type)) for (const k of ['octave', 'semi', 'root', 'tune']) if (k in (n.params || {})) assert.equal(n.params[k], normalizePatch(s).patch.modules.find(x => x.id === m.id).params[k], `${s.name}: a subtle mutant keeps ${m.id}.${k}`);
    }
  }
  const g = n => FACTORY.find(s => s.name === n);
  assert.deepEqual(B.mutateSound(g('Glass Bell'), { amount: B.WILD, seed: 4 }), B.mutateSound(g('Glass Bell'), { amount: B.WILD, seed: 4 }), 'mutation is seeded');
  assert.notDeepEqual(B.mutateSound(g('Glass Bell'), { seed: 4 }).patch, B.mutateSound(g('Glass Bell'), { seed: 5 }).patch, 'another seed, another mutant');
  const pairs = [['Glass Bell', 'Beat Shredder'], ['808 Kit', 'Soft Pad'], ['Grand Piano', 'Acid Steps'], ['B3 Jazz', 'Melted Piano'], ['Soft Pad', '808 Kit'], ['Saw Lead', 'Frozen Piano']];
  for (const [a, b] of pairs) for (const seed of [1, 2, 3]) {
    const r = B.crossSounds(g(a), g(b), { seed });
    assert.deepEqual(normalizePatch(r.patch).notes, [], `${a} × ${b} is clean`);
    assert.ok(sources(r.patch).length, `${a} × ${b} can be heard`);
    const have = sources(r.patch).map(m => m.type);
    assert.ok(sources(normalizePatch(g(a)).patch).every(m => have.includes(m.type)), `${a} × ${b} keeps A's sources`);
    assert.ok(r.fromB > 0 && r.notes[0].includes(b), `${a} × ${b} carries something of B (${r.notes.join(' ')})`);
    assert.equal(r.patch.name, B.crossName(a, b));
  }
  assert.deepEqual(B.crossSounds(g('Glass Bell'), g('Soft Pad'), { seed: 9 }), B.crossSounds(g('Glass Bell'), g('Soft Pad'), { seed: 9 }), 'crossing is seeded');
  assert.equal(B.mutantName('Glass Bell mutant 3', 4), 'Glass Bell mutant 4', 'a mutant of a mutant keeps the first name');
  assert.ok(B.crossName('A very long sound name here', 'Another long sound name').length <= 40);
}
console.log(`ok — Lab patches (${FACTORY.length} factory sounds)`);
