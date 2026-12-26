// Offline checks for the sequencer model and timing engine: node tools/seqtest.mjs
// (also run by tools/selftest.mjs)
import assert from 'node:assert/strict';
import { autoValue, normalizeSong, newSong, newTrack, putStep, removeStep, stepAt, coverMap, maxLen, noteSteps, rollNotes, setRollNotes, mapNotes,
  poolOrder, poolFromPattern, writePool, inScale, snapToScale, addTrack, removeTrack, copyPattern, cleanPattern, guessRole, MAX_STEPS, laneValue } from '../js/seq/model.js';
import { Engine } from '../js/seq/engine.js';
import { cleanStrip, autoTargetOk, autoCC, COMPUTER } from '../js/seq/model.js';
import { squeeze, stripFilters } from '../js/seq/mixer.js';
import { PATTERN_NAMES, MAX_PATTERNS, MAX_SECTIONS, MAX_SECTION_BARS, patternNames, addPattern, removePattern, patternUses, hasPattern } from '../js/seq/model.js';
import { cleanOff, offOf, setOffsets, quantizeTiming, hasOffsets, earliest } from '../js/seq/model.js';
import { cross, mutate } from '../js/seq/breed.js';
import * as TK from '../js/seq/takes.js';
import * as BM from '../js/seq/bandmate.js';
import * as LP from '../js/seq/loops.js';
import { parseProgression, commonProgressions } from '../js/seq/chords.js';
import { randomIdea, euclid, seeded } from '../js/seq/generate.js';
import { STOCK } from '../js/seq/stock.js';
import { writeMidi, readMidi, renderSong } from '../js/seq/midifile.js';
import { padValues, PerfPad } from '../js/seq/perfpad.js';
import { volForGain, fullestSection, proposeLevels } from '../js/seq/balance.js';
import { trackGain } from '../js/seq/model.js';
import { notesOf, splitTakes, estimateTempo, takeTicks, takeToPattern, takeMidiNotes, barsPerPattern } from '../js/seq/capture.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} vs ${b}`);

// ---- model ----
{
  const p = { length: 16, steps: [] };
  putStep(p, 4, { notes: [48], len: 8 });
  putStep(p, 0, { notes: [36], len: 10 }); // clipped so it doesn't hold over step 4
  assert.equal(stepAt(p, 0).len, 4);
  putStep(p, 6, { notes: [50] }); // inside the held note at 4: shortens it
  assert.equal(stepAt(p, 4).len, 2);
  assert.deepEqual(coverMap(p).slice(0, 8), [0, 0, 0, 0, 4, 4, 6, -1]);
  assert.equal(maxLen(p, 6), 10);
  assert.equal(maxLen(p, 2), 2);
  removeStep(p, 4);
  assert.equal(stepAt(p, 4), null);
  near(noteSteps({ i: 14, len: 4, gate: 50 }, 16), 1.5, 'note clipped at pattern end');
  const c = copyPattern(p);
  c.steps[0].notes.push(99);
  assert.deepEqual(stepAt(p, 0).notes, [36], 'copy is deep');
}
assert.deepEqual(poolOrder([64, 60, 67], 'played'), [64, 60, 67]);
assert.deepEqual(poolOrder([64, 60, 67], 'up'), [60, 64, 67]);
assert.deepEqual(poolOrder([64, 60, 67], 'down'), [67, 64, 60]);
assert.deepEqual(poolOrder([64, 60, 67, 72], 'updown'), [60, 64, 67, 72, 67, 64]);
const cMinor = { root: 0, type: 'minor' };
assert.ok(inScale(63, cMinor) && !inScale(64, cMinor));
assert.equal(snapToScale(64, cMinor), 63);
assert.equal(snapToScale(66, cMinor), 65);
assert.equal(snapToScale(61, { root: 2, type: 'major' }), 61); // C# is in D major

// normalizeSong repairs junk and keeps good data.
{
  const n = normalizeSong({
    name: 'x'.repeat(100), bpm: 999, swing: 10, scale: { root: 14, type: 'minor' },
    tracks: [{ name: 'B', ch: 40, rate: 'weird', mode: 'pool', patterns: { A: { length: 300, steps: [
      { i: 0, notes: [36, 36, 300, 40], vel: 0, gate: 500, len: 99 }, { i: 0, notes: [1] }, { i: 3, notes: [38] }, { i: -2 }] } } }],
    song: [{ bars: 0, play: ['Z'] }, { play: [null] }],
  });
  assert.equal(n.name.length, 60);
  assert.equal(n.bpm, 300); assert.equal(n.swing, 50); assert.equal(n.scale.root, 11);
  const t = n.tracks[0];
  assert.equal(t.ch, 16); assert.equal(t.rate, '1/16'); assert.equal(t.mode, 'pool');
  assert.equal(t.patterns.A.length, MAX_STEPS);
  assert.equal(t.patterns.A.steps.length, 2);
  assert.deepEqual(t.patterns.A.steps[0], { i: 0, notes: [36, 40], vel: 1, gate: 100, len: 3 });
  assert.deepEqual(t.patterns.B, { length: 16, steps: [] });
  assert.deepEqual(n.song, [{ bars: 1, play: ['A'] }, { bars: 4, play: [null] }]);
  assert.throws(() => normalizeSong({}));
  const withSound = normalizeSong({ tracks: [{ sound: { name: 'WARMBASS', data: Array(346).fill(7) }, program: 12 }, { sound: { data: [1, 2] }, program: 200 }] });
  assert.equal(withSound.tracks[0].sound.data.length, 346);
  assert.equal(withSound.tracks[0].program, 12);
  assert.equal(withSound.tracks[1].sound, null);
  assert.equal(withSound.tracks[1].program, null);
  // Effect racks on tracks and the master: copies kept, junk dropped, empty racks are none.
  const withFx = normalizeSong({ masterFx: { name: 'Glue', rack: { name: 'Glue', modules: [{ type: 'delay', params: {} }, { type: 'nope' }] }, mix: 3 },
    tracks: [{ fx: { name: 'Wide', rack: { modules: [{ type: 'chorus', params: { rate: 0.5 } }] }, off: true } }, { fx: { rack: { modules: [] } } }] });
  assert.equal(withFx.masterFx.rack.modules.length, 1);
  assert.equal(withFx.masterFx.mix, 1);
  assert.equal(withFx.tracks[0].fx.off, true);
  assert.equal(withFx.tracks[0].fx.rack.modules[0].params.rate, 0.5);
  assert.equal(withFx.tracks[1].fx, null);
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(withFx))), withFx, 'effect racks survive a round trip');
  const fresh = newSong();
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(fresh))), fresh, 'a new song survives a round trip');
  addTrack(fresh);
  assert.equal(fresh.song[0].play.length, 2);
  removeTrack(fresh, 0);
  assert.equal(fresh.tracks.length, 1); assert.equal(fresh.song[0].play.length, 1);
}

// AI answers: steps must fit the pattern's length; junk is dropped.
{
  const p = cleanPattern({ steps: [{ i: 2, notes: [40], vel: 90, gate: 50, len: 9 }, { i: 6, notes: [43] }, { i: 12, notes: [45] }, { i: 'x' }] },
    { length: 12, onlyBelow: 12 });
  assert.equal(p.length, 12);
  assert.deepEqual(p.steps.map(s => [s.i, s.len]), [[2, 4], [6, 1]]);
  assert.equal(guessRole(newTrack(0, { name: 'Kick + hats' })), 'drums');
  assert.equal(guessRole(newTrack(0, { name: 'Track 3', voice: 'Pad' })), 'pad');
  assert.equal(guessRole(newTrack(0, { name: 'Thing', mode: 'pool' })), 'arp');
}

// 🎲 ideas: every role, many lengths and seeds; valid steps, in the scale, inside the pattern.
assert.equal(euclid(3, 8).map(x => (x ? 'x' : '.')).join(''), 'x..x..x.');
for (const role of ['bass', 'lead', 'chords', 'pad', 'arp', 'drums']) {
  for (const [length, seed] of [[16, 1], [7, 2], [12, 3], [32, 4], [64, 5], [1, 6], [16, 7], [24, 8]]) {
    for (const density of ['sparse', 'medium', 'busy']) {
      for (const scale of [{ root: 9, type: 'dorian' }, { root: 2, type: 'minor pentatonic' }, null]) {
        const { pattern, summary } = randomIdea({ role, length, density, scale, rng: seeded(seed * 31 + length) });
        assert.ok(summary.startsWith('🎲'));
        assert.deepEqual(cleanPattern(pattern, { length, onlyBelow: length }), pattern, `${role} ${length} is already clean`);
        if (length >= 4 && role !== 'drums') assert.ok(pattern.steps.length > 0, `${role} ${length} ${density} has notes`);
        const notesOk = role === 'drums' || role === 'chords' || role === 'pad' || role === 'arp'
          ? true // chords and arps use the parent 7-note scale of a pentatonic
          : pattern.steps.every(s => s.notes.every(n => inScale(n, scale || { root: 0, type: 'minor' })));
        assert.ok(notesOk, `${role} notes in scale`);
      }
    }
  }
}
assert.ok(randomIdea({ role: 'bass', pool: true, length: 16, rng: seeded(1) }).pattern.steps.every(s => s.notes.length === 0));

// Stock library patterns: whole bars, valid, in their stated key, unique names.
assert.ok(STOCK.length >= 40);
assert.equal(new Set(STOCK.map(p => p.id)).size, STOCK.length);
for (const p of STOCK) {
  assert.ok([16, 32, 64].includes(p.length), `${p.name}: length ${p.length}`);
  assert.deepEqual(cleanPattern(p, { length: p.length, onlyBelow: p.length }).steps, p.steps, `${p.name} is clean`);
  assert.ok(p.steps.length > 0, p.name);
  if (p.key) assert.ok(p.steps.every(s => s.notes.every(n => inScale(n, p.key))), `${p.name}: notes outside ${p.key.type}`);
  if (p.mode === 'pool') assert.ok(p.steps.every(s => !s.notes.length), p.name);
}

// ---- engine ----
// Runs the engine against a fake clock and records what it sends.
function run(song, { ms, mode = 'loop', pool = () => [] } = {}) {
  let t = 1000;
  const out = { notes: [], clocks: [], steps: [], bars: [] };
  const e = new Engine({
    song: () => song, now: () => t, pool, rng: () => 0,
    sink: {
      note: (ti, note, vel, at, dur) => out.notes.push({ ti, note, vel, at: at - 1040, dur }),
      clock: at => out.clocks.push(at - 1040),
      step: (ti, pos, pattern, at, silent) => out.steps.push({ ti, pos, pattern, silent }),
      bar: (section, bar) => out.bars.push([section, bar]),
    },
  });
  e.mode = mode;
  e.play();
  for (; t < 1000 + ms; t += 25) e.pump();
  e.stop();
  return out;
}

{
  // 120 BPM: a 16th is 125 ms; clock pulses every 125/6 ms.
  const song = newSong();
  const A = song.tracks[0].patterns.A;
  putStep(A, 0, { notes: [36], vel: 100, gate: 50, len: 1 });
  putStep(A, 4, { notes: [48, 51], vel: 90, gate: 100, len: 2 });
  const r = run(song, { ms: 2000 });
  const firstBar = r.notes.filter(n => n.at < 2000);
  assert.deepEqual(firstBar.map(n => [n.note, Math.round(n.at)]), [[36, 0], [48, 500], [51, 500]]);
  near(firstBar[0].dur, 62.5 - 2, '50% gate');
  near(firstBar[1].dur, 250 - 2, 'held two steps at 100%');
  assert.ok(r.notes.some(n => n.note === 36 && Math.round(n.at) === 2000), 'pattern loops after 16 steps');
  near(r.clocks[1] - r.clocks[0], 125 / 6, 'clock spacing');
  // Nothing is scheduled more than the look-ahead past the last pump.
  assert.ok(Math.max(...r.notes.map(n => n.at)) <= 2000 + 120 + 40);
}

{
  // Swing 75% pushes every second 16th by half a step.
  const song = newSong();
  song.swing = 75;
  const A = song.tracks[0].patterns.A;
  for (let i = 0; i < 4; i++) putStep(A, i, { notes: [60 + i] });
  const r = run(song, { ms: 600 });
  assert.deepEqual(r.notes.slice(0, 4).map(n => Math.round(n.at)), [0, 188, 250, 438]);
}

{
  // Odd lengths loop on their own; rates change step spacing.
  const song = newSong();
  addTrack(song);
  song.tracks[0].patterns.A = { length: 3, steps: [{ i: 0, notes: [40], vel: 100, gate: 50, len: 1 }] };
  song.tracks[1].rate = '1/8';
  putStep(song.tracks[1].patterns.A, 1, { notes: [70] });
  const r = run(song, { ms: 1100 });
  const times = ti => r.notes.filter(n => n.ti === ti && n.at < 1000).map(n => Math.round(n.at));
  assert.deepEqual(times(0), [0, 375, 750]);
  assert.deepEqual(times(1), [250]);
}

{
  // Song mode: sections switch patterns per track at bar lines, and null tracks stay silent.
  const song = newSong();
  addTrack(song);
  const [t0, t1] = song.tracks;
  putStep(t0.patterns.A, 0, { notes: [36] });
  putStep(t0.patterns.B, 0, { notes: [38] });
  putStep(t1.patterns.A, 0, { notes: [60] });
  song.song = [{ bars: 1, play: ['A', null] }, { bars: 2, play: ['B', 'A'] }];
  const r = run(song, { ms: 8100, mode: 'song' });
  const at = (ti) => r.notes.filter(n => n.ti === ti).map(n => [n.note, Math.round(n.at / 2000)]);
  assert.deepEqual(at(0), [[36, 0], [38, 1], [38, 2], [36, 3], [38, 4]]);
  assert.deepEqual(at(1), [[60, 1], [60, 2], [60, 4]]);
  assert.deepEqual(r.bars.slice(0, 4), [[0, 0], [1, 0], [1, 1], [0, 0]]);
}

{
  // Loop mode: a queued pattern switches at the next bar, not immediately.
  const song = newSong();
  const t = song.tracks[0];
  putStep(t.patterns.A, 0, { notes: [36] });
  putStep(t.patterns.A, 8, { notes: [36] });
  putStep(t.patterns.B, 0, { notes: [50] });
  let queued = false;
  const out = [];
  let now = 1000;
  const e = new Engine({ song: () => song, now: () => now, sink: { note: (ti, n, v, at) => out.push([n, Math.round(at - 1040)]) } });
  e.play();
  for (; now < 5100; now += 25) {
    if (!queued && now > 1600) { e.queue(0, 'B'); queued = true; }
    e.pump();
  }
  assert.deepEqual(out, [[36, 0], [36, 1000], [50, 2000], [50, 4000]]);
}

{
  // Note pool: each step that fires takes the next note; muted tracks send nothing.
  const song = newSong();
  const t = song.tracks[0];
  t.mode = 'pool';
  t.pool.order = 'up';
  for (const i of [0, 2, 3, 6]) putStep(t.patterns.A, i, { notes: [] });
  const r = run(song, { ms: 1000, pool: () => [67, 60, 63] });
  assert.deepEqual(r.notes.map(n => n.note), [60, 63, 67, 60]);
  t.mute = true;
  assert.equal(run(song, { ms: 1000, pool: () => [60] }).notes.length, 0);
  t.mute = false;
  assert.equal(run(song, { ms: 1000, pool: () => [] }).notes.length, 0, 'empty pool plays nothing');
}

{
  // Tempo changes apply from the next unscheduled note, without a jump.
  const song = newSong();
  for (let i = 0; i < 16; i++) putStep(song.tracks[0].patterns.A, i, { notes: [60] });
  let t = 1000;
  const at = [];
  const e = new Engine({ song: () => song, now: () => t, sink: { note: (ti, n, v, a) => at.push(a) } });
  e.play();
  for (; t < 1500; t += 25) e.pump();
  song.bpm = 60;
  for (; t < 3000; t += 25) e.pump();
  const gaps = at.slice(1).map((a, k) => Math.round(a - at[k]));
  assert.ok(gaps.slice(0, 3).every(g => g === 125), gaps.join());
  assert.ok(gaps.slice(-3).every(g => g === 250), gaps.join());
  // The change lands on the next clock pulse, so at most one gap is part old tempo, part new.
  assert.ok(gaps.filter(g => g !== 125 && g !== 250).length <= 1 && gaps.every(g => g >= 125 && g <= 250), gaps.join());
}


{
  // positionAt: which step a key press at a given moment belongs to.
  const song = newSong();
  let t = 1000;
  const e = new Engine({ song: () => song, now: () => t });
  e.play(); // first step at 1040 ms; a 1/16 step at 120 BPM is 125 ms
  for (; t < 2000; t += 25) e.pump();
  const p = e.positionAt(0, 1040 + 125 * 5 + 30);
  assert.equal(p.pattern, 'A');
  near(p.step, 5.24, 'step at a time');
  near(e.positionAt(0, 1040 + 125 * 16 - 20).step, 15.84, 'wraps to the pattern');
  near(e.tickAt(1040 + 500), 96, 'tick at a time');
}


// ---- chance, ratchets, controller lanes ----
{
  const p = cleanPattern({ length: 8, steps: [{ i: 0, notes: [60], prob: 50, rat: 3 }, { i: 2, notes: [62], prob: 100, rat: 1 }, { i: 4, notes: [64], prob: 0, rat: 9 }],
    cc: [{ cc: 74, glide: 1, steps: [{ i: 0, v: 0 }, { i: 4, v: 200 }, { i: 9, v: 5 }] }, { cc: 74 }, { cc: 300 }] });
  assert.deepEqual(p.steps[0], { i: 0, notes: [60], vel: 100, gate: 60, len: 1, prob: 50, rat: 3 });
  assert.deepEqual(p.steps[1], { i: 2, notes: [62], vel: 100, gate: 60, len: 1 }, 'defaults are left out');
  assert.deepEqual([p.steps[2].prob, p.steps[2].rat], [1, 8]);
  assert.deepEqual(p.cc, [{ cc: 74, glide: true, steps: [{ i: 0, v: 0 }, { i: 4, v: 127 }, { i: 9, v: 5 }] }]);
  assert.equal(cleanPattern({ steps: [] }).cc, undefined);
  const c = copyPattern(p);
  c.cc[0].steps[0].v = 99;
  assert.equal(p.cc[0].steps[0].v, 0, 'copy is deep');

  const lane = { cc: 74, glide: false, steps: [{ i: 0, v: 0 }, { i: 4, v: 100 }] };
  assert.equal(laneValue(lane, 4, 8), 100);
  assert.equal(laneValue(lane, 2, 8), null, 'without glide, only set steps send');
  lane.glide = true;
  assert.equal(laneValue(lane, 2, 8), 50, 'halfway up');
  assert.equal(laneValue(lane, 6, 8), 50, 'and back down, wrapping to step 0');
  assert.equal(laneValue(lane, 7.5, 8), 13);
  assert.equal(laneValue({ cc: 1, glide: true, steps: [{ i: 3, v: 40 }] }, 0, 8), 40, 'one point holds');
  assert.equal(laneValue({ cc: 1, glide: true, steps: [{ i: 12, v: 40 }] }, 0, 8), null, 'points past the end are ignored');
}
{
  // Engine: a 50% step plays about half the time; ratchets split the note; lanes send CCs.
  const song = newSong();
  const t = song.tracks[0];
  t.patterns.A.length = 4;
  putStep(t.patterns.A, 0, { notes: [60], prob: 50 });
  putStep(t.patterns.A, 2, { notes: [62], len: 2, gate: 50, rat: 4 });
  t.patterns.A.cc = [{ cc: 74, glide: true, steps: [{ i: 0, v: 0 }, { i: 2, v: 80 }] }];
  let now = 0, rng = 0;
  const notes = [], ccs = [];
  const e = new Engine({ song: () => song, now: () => now, rng: () => (rng = (rng + 0.37) % 1),
    sink: { note: (ti, n, v, at, dur) => notes.push({ n, at: at - 40, dur }), cc: (ti, c, v, at) => ccs.push([c, v, at - 40]) } });
  e.play();
  for (; now < 8000; now += 25) e.pump(); // 16 loops of the 4-step pattern (500 ms each at 120 BPM)
  const c4 = notes.filter(x => x.n === 60).length;
  assert.ok(c4 >= 5 && c4 <= 11, `50% step played ${c4} of 16 times`);
  const rolls = notes.filter(x => x.n === 62 && x.at < 500).map(x => Math.round(x.at));
  assert.deepEqual(rolls, [250, 313, 375, 438], 'four repeats across two steps');
  near(notes.find(x => x.n === 62).dur, 62.5 * 0.5 - 2, 'gate applies to each repeat');
  const first = ccs.filter(x => x[2] < 500);
  assert.deepEqual(first.map(x => x[1]), [0, 10, 20, 30, 40, 50, 60, 70, 80, 70, 60, 50, 40, 30, 20, 10], 'glides up and back');
  assert.ok(first.every(x => x[0] === 74));
}

{
  // halt(): no new notes, but stop() afterwards still tells the sink.
  const song = newSong();
  for (let i = 0; i < 16; i++) putStep(song.tracks[0].patterns.A, i, { notes: [60] });
  let t = 0, notes = 0, stops = 0;
  const e = new Engine({ song: () => song, now: () => t, sink: { note: () => notes++, stop: () => stops++ } });
  e.play();
  for (; t < 500; t += 25) e.pump();
  e.halt();
  const n = notes;
  for (; t < 1500; t += 25) e.pump();
  assert.equal(notes, n, 'no notes after halt');
  e.stop();
  assert.equal(stops, 1, 'stop after halt still stops');
}

// ---- computer keyboard chords ----
{
  const { chordOn } = await import('../js/core/qwerty.js');
  assert.deepEqual(chordOn(48, null), [48, 52, 55], 'no scale: major');
  assert.deepEqual(chordOn(50, { root: 0, type: 'major' }), [50, 53, 57], 'D minor in C major');
  assert.deepEqual(chordOn(59, { root: 0, type: 'major' }), [59, 62, 65], 'B diminished, wrapping the octave');
  assert.deepEqual(chordOn(51, { root: 0, type: 'minor' }), [51, 55, 58], 'Eb major in C minor');
  assert.deepEqual(chordOn(49, { root: 0, type: 'major' }), [49, 53, 56], 'not in the scale: major');
}

// ---- MIDI files ----
{
  const bytes = writeMidi({ name: 'Test', bpm: 125, tracks: [
    { name: 'Bass', ch: 2, program: 5, notes: [{ tick: 0, dur: 48, note: 36, vel: 100 }, { tick: 48, dur: 48, note: 36, vel: 90 }] },
    { name: 'Lead', ch: 3, notes: [{ tick: 96, dur: 200, note: 72, vel: 127 }] }] });
  const m = readMidi(bytes);
  assert.equal(m.division, 96);
  assert.equal(m.tempo, 480000);
  assert.deepEqual(m.tracks.map(x => x.name), ['Test', 'Bass', 'Lead']);
  assert.deepEqual(m.tracks[1].notes, [{ tick: 0, note: 36, vel: 100, ch: 2, dur: 48 }, { tick: 48, note: 36, vel: 90, ch: 2, dur: 48 }],
    'a repeated note is not cut short');
  assert.equal(m.tracks[2].notes[0].dur, 200);
}
{
  // renderSong follows the sections, swing and note pools, and ignores mute.
  const song = newSong();
  song.swing = 75;
  const t = song.tracks[0];
  t.patterns.A.length = t.patterns.B.length = 4;
  putStep(t.patterns.A, 0, { notes: [36], len: 2, gate: 50 });
  putStep(t.patterns.A, 1, { notes: [38] });
  putStep(t.patterns.B, 0, { notes: [40] });
  t.mute = true;
  addTrack(song);
  const p = song.tracks[1];
  p.mode = 'pool'; p.pool.notes = [60, 64]; p.pool.order = 'up';
  putStep(p.patterns.A, 0, { notes: [] }); putStep(p.patterns.A, 8, { notes: [] });
  song.song = [{ bars: 1, play: ['A', 'A'] }, { bars: 1, play: ['B', null] }];
  const r = renderSong(song);
  assert.equal(r.bars, 2);
  const bass = r.tracks[0].notes;
  assert.equal(bass.filter(n => n.note === 36).length, 4, 'pattern A loops through bar 1');
  assert.deepEqual(bass.slice(0, 2).map(n => [n.tick, n.note]), [[0, 36], [36, 38]], 'swung 16th at 75%');
  assert.equal(bass[0].dur, 12, 'gate 50% of a step (step 1 cut the hold short)');
  assert.deepEqual(bass.filter(n => n.note === 40).map(n => n.tick), [384, 480, 576, 672], 'section 2 plays B');
  assert.deepEqual(r.tracks[1].notes.map(n => [n.tick, n.note]), [[0, 60], [192, 64]], 'pool walks up, silent in section 2');
  const back = readMidi(writeMidi(r));
  assert.equal(back.tracks.length, 3);
  // Controller lanes go into the file too.
  t.patterns.A.cc = [{ cc: 74, glide: false, steps: [{ i: 0, v: 10 }] }];
  const withCC = readMidi(writeMidi(renderSong(song)));
  assert.deepEqual(withCC.tracks[1].ccs.map(c => [c.tick, c.cc, c.v]), [[0, 74, 10], [96, 74, 10], [192, 74, 10], [288, 74, 10]]);
  assert.equal(back.tracks[1].notes.length, bass.length);
}

// ---- capture ----
{
  const ev = (t, type, n, v = 100, extra = {}) => ({ t, type, n, v, ...extra });
  // Pedal holds released notes; a take ends after 4 s of silence.
  const events = [
    ev(0, 'on', 60), ev(100, 'ped', 1), ev(200, 'off', 60), ev(300, 'on', 64), ev(400, 'off', 64), ev(1000, 'ped', 0),
    ev(1200, 'on', 67), ev(1500, 'off', 67),
    ev(6000, 'on', 72), // second take, still held
  ];
  const notes = notesOf(events, 6500);
  assert.deepEqual(notes.map(n => [n.note, n.t, n.dur]), [[60, 0, 1000], [64, 300, 700], [67, 1200, 300], [72, 6000, 1]]);
  assert.ok(notes[3].open);
  const takes = splitTakes(notes);
  assert.equal(takes.length, 2);
  assert.equal(takes[0].end, 1500);
  assert.ok(!takes[0].synced && takes[1].open);

  // Free playing: tempo from the note starts, first note on beat 1.
  const bpm = 96, beat = 60000 / bpm;
  const riff = [0, 0.5, 1, 1.75, 2, 3, 3.5, 4, 4.5, 5, 5.75, 6, 7].map((b, k) => ev(b * beat + (k % 3) * 6, 'on', 48 + k % 5));
  const offs = riff.map(e => ev(e.t + beat * 0.4, 'off', e.n));
  const free = splitTakes(notesOf([...riff, ...offs].sort((a, b) => a.t - b.t)))[0];
  assert.equal(estimateTempo(free.notes, 120), 96);
  const items = takeTicks(free, 96);
  const pat = takeToPattern(items, 24);
  assert.equal(pat.length, 32, 'two bars of 16ths');
  assert.deepEqual(pat.steps.map(s => s.i), [0, 2, 4, 7, 8, 12, 14, 16, 18, 20, 23, 24, 28]);
  assert.deepEqual(pat.steps[0], { i: 0, notes: [48], vel: 100, gate: 60, len: 2 }, '0.4 beat = 1.6 steps');
  assert.equal(takeToPattern(items, 48, { fromBar: 1 }).steps[0].i, 0, 'from bar 2');
  assert.equal(barsPerPattern(24), 16);
  assert.equal(barsPerPattern(12), 8);

  // Played along with the sequencer: placed by its ticks, in the bar it was played in.
  const sync = (t, type, n, tick) => ev(t, type, n, 100, { tick, run: 1, bpm: 120 });
  const along = splitTakes(notesOf([sync(0, 'on', 60, 384 + 95), sync(100, 'off', 60, 384 + 120), sync(500, 'on', 62, 384 + 192), sync(600, 'off', 62, 384 + 216)]))[0];
  assert.ok(along.synced);
  assert.deepEqual(takeToPattern(takeTicks(along), 24).steps.map(s => [s.i, s.notes[0], s.len]), [[4, 60, 1], [8, 62, 1]]);
  assert.deepEqual(takeMidiNotes(along).map(n => n.tick), [95, 192]);
  // A performance range keeps a long rest inside one take.
  const perf = splitTakes(notesOf([ev(0, 'on', 60), ev(100, 'off', 60), ev(9000, 'on', 62), ev(9100, 'off', 62), ev(20000, 'on', 64), ev(20100, 'off', 64)]),
    4000, [{ start: -10, end: 9500, kind: 'performance' }]);
  assert.deepEqual(perf.map(t => [t.notes.length, t.kind]), [[2, 'performance'], [1, undefined]]);
  assert.equal(perf[0].id, -10);
  // Played across two runs: not synced.
  assert.ok(!splitTakes(notesOf([sync(0, 'on', 60, 10), { ...sync(50, 'on', 62, 10), run: 2 }]))[0].synced);
}

{
  // Drum styles: templates fit their length, every style makes clean patterns at any length and
  // density, and ghost notes keep their own velocity beside louder drums on the same step.
  const { STYLES, DRUM_NOTES } = await import('../js/seq/styles.js');
  const { cleanPattern, drumStep, velOf, copyPattern } = await import('../js/seq/model.js');
  const kit = new Set(Object.values(DRUM_NOTES));
  for (const st of STYLES) {
    for (const [lane, list] of Object.entries(st.lanes)) {
      assert.ok(DRUM_NOTES[lane], `${st.id}: ${lane} is a drum`);
      if (Array.isArray(list)) for (const t of list) assert.equal(t.length, st.steps, `${st.id} ${lane} template is ${st.steps} steps`);
    }
    for (const length of [12, 16, 20, 32, 64]) for (const density of ['sparse', 'medium', 'busy']) {
      const idea = randomIdea({ role: 'drums', style: st.id, length, density, rng: seeded(length * 7 + density.length) });
      assert.deepEqual(cleanPattern(idea.pattern), idea.pattern, `${st.id} at ${length} is clean`);
      assert.ok(idea.pattern.steps.length && idea.pattern.steps.every(x => x.i < length && x.notes.every(n => kit.has(n))), `${st.id} at ${length} fits`);
    }
  }
  assert.ok(randomIdea({ role: 'drums', style: 'any', rng: seeded(3) }).summary.startsWith('🎲 Drums:'), 'any style');
  const s = drumStep(4, [[42, 90], [38, 45]]);
  assert.deepEqual(s, { i: 4, notes: [38, 42], vel: 90, gate: 30, len: 1, nv: { 38: 45 } });
  assert.equal(velOf(s, 38), 45);
  assert.equal(velOf(s, 42), 90);
  assert.equal(drumStep(0, [[36, 100], [42, 100]]).nv, undefined, 'no nv when all agree');
  assert.deepEqual(cleanPattern({ steps: [{ i: 0, notes: [36, 42], vel: 100, nv: { 36: 100, 42: 300, 50: 20 } }] }).steps[0].nv, { 42: 127 }, 'nv cleaned');
  const copy = copyPattern({ length: 16, steps: [s] });
  copy.steps[0].nv[38] = 1;
  assert.equal(s.nv[38], 45, 'copies own their nv');
  // The engine plays each drum at its own velocity.
  const song = newSong();
  song.tracks[0].patterns.A = { length: 16, steps: [s] };
  const played = [];
  let now = 0;
  const eng = new Engine({ song: () => song, now: () => now, sink: { note: (ti, n, vel) => played.push([n, vel]) } });
  eng.play();
  now = 2000; eng.pump();
  assert.deepEqual(played.slice(0, 2).sort((a, b) => a[0] - b[0]), [[38, 45], [42, 90]], 'engine uses nv');
}

{
  // Breeding: mutations change something and stay clean; crosses take from both parents.
  const { mutate, cross } = await import('../js/seq/breed.js');
  const { cleanPattern, velOf } = await import('../js/seq/model.js');
  const a = randomIdea({ role: 'drums', style: 'breaks', rng: seeded(1) }).pattern, b = randomIdea({ role: 'drums', style: 'skitter', rng: seeded(2) }).pattern;
  for (let k = 0; k < 40; k++) {
    const rng = seeded(100 + k);
    const m = mutate(a, { drums: true, amount: 0.2, rng });
    assert.deepEqual(cleanPattern(m.pattern), m.pattern, 'mutation is clean');
    assert.notDeepEqual(m.pattern, a, `mutation ${k} changes something (${m.what})`);
    assert.ok(m.pattern.steps.some(s => s.i === 0 && s.notes.includes(36)), 'kick on 1 kept');
    const x = cross(a, b, { drums: true, rng });
    assert.deepEqual(cleanPattern(x.pattern), x.pattern, 'cross is clean');
    assert.match(x.what, /[1-9] lanes? from the first, [1-9] from the second/, `cross ${k} uses both (${x.what})`);
    const key = (p, i, n) => { const s = p.steps.find(z => z.i === i); return s?.notes.includes(n) ? velOf(s, n) : null; };
    for (const s of x.pattern.steps) for (const n of s.notes) assert.ok(key(a, s.i, n) === velOf(s, n) || key(b, s.i, n) === velOf(s, n), 'hits come from a parent');
  }
  const scale = { root: 0, type: 'minor' }, inScale = n => [0, 2, 3, 5, 7, 8, 10].includes(n % 12);
  const m1 = randomIdea({ role: 'bass', scale, rng: seeded(5) }).pattern, m2 = randomIdea({ role: 'bass', scale, rng: seeded(6) }).pattern;
  for (let k = 0; k < 20; k++) {
    const m = mutate(m1, { amount: 0.3, scale, rng: seeded(k) });
    assert.ok(m.pattern.steps.every(s => s.notes.every(inScale)), 'melodic mutations stay in the scale');
    const x = cross(m1, m2, { rng: seeded(k) });
    assert.deepEqual(cleanPattern(x.pattern), x.pattern);
  }
}

{
  // Polyrhythm: a pattern fitted into some beats spreads its steps evenly; a drum with its own
  // lane length keeps counting across the pattern's loops.
  const { cleanPattern, stepGroups, spanOf } = await import('../js/seq/model.js');
  assert.deepEqual(cleanPattern({ length: 5, beats: 4, laneLen: { 42: 3, x: 2, 36: 0 }, steps: [] }), { length: 5, steps: [], beats: 4, laneLen: { 42: 3 } });
  assert.equal(cleanPattern({ length: 5, beats: 40, steps: [] }).beats, 16);
  assert.equal(spanOf({ length: 5, beats: 4 }, 24), 384);
  assert.equal(spanOf({ length: 5 }, 24), 120);
  const pat = { length: 8, laneLen: { 42: 3 }, steps: [{ i: 0, notes: [36, 42], vel: 100, gate: 30, len: 1 }, { i: 4, notes: [38], vel: 100, gate: 30, len: 1 }] };
  const at = count => stepGroups(pat, count % 8, count).flatMap(g => g.notes).sort((a, b) => a - b);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(at), [[36, 42], [], [], [42], [38], [], [42], [], [36], [42]], 'hat every 3 steps, across the loop');

  const song = newSong();
  song.bpm = 120;
  song.tracks[0].rate = '1/16';
  song.tracks[0].patterns.A = { length: 5, beats: 4, steps: [0, 1, 2, 3, 4].map(i => ({ i, notes: [60 + i], vel: 100, gate: 50, len: 1 })) };
  const times = [];
  let now = 0;
  const eng = new Engine({ song: () => song, now: () => now, sink: { note: (ti, n, vel, t) => { if (ti === 0) times.push([n, t]); } } });
  eng.play();
  for (now = 0; now < 4200; now += 25) eng.pump();
  const t0 = times[0][1], beat = 500;
  const got = times.slice(0, 11).map(([n, t]) => [n, Math.round((t - t0) / beat * 96)]);
  assert.deepEqual(got, [[60, 0], [61, 77], [62, 154], [63, 230], [64, 307], [60, 384], [61, 461], [62, 538], [63, 614], [64, 691], [60, 768]], '5 in 4 beats');
}

{
  // Feel: cleaned (empty = null), presets valid, and the engine moves notes by it.
  const { cleanFeel, feelNote, FEEL_PRESETS } = await import('../js/seq/model.js');
  assert.equal(cleanFeel({ time: 0, vel: 0, shift: 0, push: { 38: 0 } }), null);
  assert.deepEqual(cleanFeel({ time: 99, vel: -3, shift: 70, push: { 38: 25.4, x: 3, 42: 0 }, preset: 'nope' }), { time: 40, vel: 0, shift: 60, push: { 38: 25 } });
  for (const [name, p] of Object.entries(FEEL_PRESETS)) if (p) assert.equal(cleanFeel({ ...p, preset: name }).preset, name, `${name} is clean`);
  assert.deepEqual(feelNote({ time: 0, vel: 0, shift: 10, push: { 38: 20 } }, 38, 100), { dt: 30, vel: 100 });
  for (let k = 0; k < 50; k++) { const f = feelNote({ time: 10, vel: 10, shift: 0, push: {} }, 36, 120); assert.ok(Math.abs(f.dt) <= 10 && f.vel >= 110 && f.vel <= 127); }
  const song = newSong();
  song.bpm = 120;
  song.tracks[0].feel = cleanFeel({ shift: 0, push: { 38: 25 } });
  song.tracks[0].patterns.A = { length: 16, steps: [{ i: 0, notes: [36, 38], vel: 100, gate: 30, len: 1 }] };
  const got = [];
  let now = 0;
  const eng = new Engine({ song: () => song, now: () => now, sink: { note: (ti, n, vel, t) => { if (ti === 0) got.push([n, t]); } } });
  eng.play();
  for (now = 0; now < 500; now += 25) eng.pump();
  const t36 = got.find(x => x[0] === 36)[1], t38 = got.find(x => x[0] === 38)[1];
  assert.equal(Math.round(t38 - t36), 25, 'the snare plays 25 ms late');
}

{
  // Time signatures: bar lengths, sections with their own meter, and the .mid file's events.
  const { barTicks, meterAt, songTicks, stepsPerBar, normalizeSong: norm } = await import('../js/seq/model.js');
  assert.equal(barTicks('4/4'), 384);
  assert.equal(barTicks('7/8'), 336);
  assert.equal(stepsPerBar('7/8', 24), 14);
  assert.equal(stepsPerBar('5/8', 48), 5);
  assert.equal(stepsPerBar('7/8', 96), null);
  const song = norm({ ...newSong(), meter: '7/8', song: [{ bars: 2, play: ['A'] }, { bars: 1, play: ['A'], meter: '4/4' }, { bars: 1, play: ['A'], meter: 'bogus' }] });
  assert.equal(song.meter, '7/8');
  assert.deepEqual(song.song.map((x, i) => meterAt(song, i)), ['7/8', '4/4', '7/8']);
  assert.equal(songTicks(song), 2 * 336 + 384 + 336);
  assert.equal(norm({ ...newSong(), meter: '9/7' }).meter, '4/4');
  // The engine's bars follow the meter (loop mode: the song's; song mode: each section's).
  song.bpm = 120;
  const bars = [];
  let now = 0;
  const eng = new Engine({ song: () => song, now: () => now, sink: { bar: (sec, bar, at) => bars.push(at) } });
  eng.mode = 'song';
  eng.play();
  for (now = 0; now < 9000; now += 25) eng.pump();
  const gaps = bars.slice(1, 5).map((t, k) => Math.round(t - bars[k]));
  assert.deepEqual(gaps, [1750, 1750, 2000, 1750], 'bars of 7/8, 7/8, 4/4, 7/8 at 120 BPM');
  // .mid export: a time signature at each change.
  const r = renderSong(song);
  assert.deepEqual(r.meters, [{ tick: 0, meter: '7/8' }, { tick: 672, meter: '4/4' }, { tick: 1056, meter: '7/8' }]);
  const bytes = writeMidi(r);
  const ts = [];
  for (let i = 0; i < bytes.length - 6; i++) if (bytes[i] === 0xff && bytes[i + 1] === 0x58 && bytes[i + 2] === 4) ts.push([bytes[i + 3], bytes[i + 4]]);
  assert.deepEqual(ts, [[7, 3], [4, 2], [7, 3]]);
}

{
  // Track roles: stored; songs without them get the old guess; renaming doesn't change a role.
  const { roleOf, freeTrackName, normalizeSong: norm, addTrack: add } = await import('../js/seq/model.js');
  const old = norm({ ...newSong(), tracks: [{ name: 'Kick + hats' }, { name: 'Thing', voice: 'Pad' }, { name: 'Lead', role: 'chords' }] });
  assert.deepEqual(old.tracks.map(t => t.role), ['drums', 'pad', 'chords']);
  old.tracks[0].name = 'Bass line';
  assert.equal(roleOf(old.tracks[0]), 'drums', 'renaming keeps the role');
  assert.equal(norm({ ...newSong(), tracks: [{ name: 'x', role: 'nope' }] }).tracks[0].role, 'lead');
  const song = newSong();
  assert.equal(freeTrackName(song, 'Bass'), 'Bass 2');
  const t = add(song, { role: 'arp', name: 'Arp', mode: 'pool' });
  assert.deepEqual([t.role, t.mode, song.song[0].play.length], ['arp', 'pool', 2]);
}

// A clip into a song: an existing track, a new track, a new song.
{
  const { putClip, songWithClip, guessClipRole } = await import('../js/seq/putclip.js');
  const items = [0, 96, 192, 288].map((pos, k) => ({ note: 60 + k, vel: 100, pos, len: 48 }));
  const song = normalizeSong(newSong());
  let r = putClip(song, { items, ti: 0, pattern: 'B' });
  assert.equal(r.error, undefined);
  assert.deepEqual([r.ti, r.pattern, r.added, song.tracks[0].patterns.B.steps.length], [0, 'B', false, 4]);
  r = putClip(song, { items, newRole: 'lead', name: 'Hook', sound: { kind: 'voice', name: 'Pad', voice: 'Pad' } });
  assert.deepEqual([r.ti, r.added, r.track.name, r.track.role, r.track.voice, r.track.inst, song.song[0].play.length], [1, true, 'Hook', 'lead', 'Pad', null, 2]);
  r = putClip(song, { items: [], newRole: 'bass' });
  assert.ok(r.error && song.tracks.length === 2, 'no notes: no track added');
  const n = songWithClip('Sketch', 97, { items, newRole: 'chords', sound: { kind: 'xl', name: 'X', data: [1] } });
  assert.deepEqual([n.song.name, n.song.bpm, n.song.tracks.length, n.song.song[0].play, n.song.song[0].bars], ['Sketch', 97, 1, ['A'], 1]);
  assert.equal(n.song.tracks[0].out, 'computer', 'no XL port: the starter sound on the computer');
  assert.ok(normalizeSong(JSON.parse(JSON.stringify(n.song))).tracks[0].patterns.A.steps.length === 4);
  assert.equal(guessClipRole([36, 38, 40].map((note, k) => ({ note, vel: 90, pos: k * 96, len: 48 }))), 'bass');
  assert.equal(guessClipRole([60, 64, 67, 62, 65, 69].map((note, k) => ({ note, vel: 90, pos: (k >> 1 >> 0) * 0 + (k < 3 ? 0 : 384), len: 96 }))), 'chords');
}

// Backing: slicing what the sequencer played, and a new song recreating it.
{
  const { backingSlice, songFromBacking, backingTracks } = await import('../js/seq/putclip.js');
  const base = normalizeSong(newSong());
  base.tracks[0].name = 'Bass';
  base.tracks.push(normalizeSong(newSong()).tracks[0]); base.tracks[1].name = 'Hats'; base.song[0].play.push('A');
  base.tracks.push(normalizeSong(newSong()).tracks[0]); base.tracks[2].name = 'Silent'; base.song[0].play.push('A');
  // A one-bar bass riff and hats on every 8th, looped for 8 bars from tick 384 (bar 2).
  const notes = [];
  for (let bar = 0; bar < 8; bar++) {
    const t0 = 384 + bar * 384;
    [0, 96, 192, 288].forEach((d, k) => notes.push({ ti: 0, pos: t0 + d, note: [36, 39, 43, 41][k], vel: 100, len: 48 }));
    for (let e = 0; e < 8; e++) notes.push({ ti: 1, pos: t0 + e * 48, note: 42, vel: 80, len: 12 });
  }
  notes.push({ ti: 0, pos: 300, note: 30, vel: 90, len: 30 }); // before the slice, short: dropped
  notes.push({ ti: 0, pos: 200, note: 31, vel: 90, len: 400 }); // before the slice, held: kept from 0
  const b = backingSlice({ song: base, notes, ccs: [{ ti: 0, pos: 100, cc: 74, v: 50 }, { ti: 0, pos: 500, cc: 74, v: 60 }] }, 384, 384 + 8 * 384);
  assert.equal(b.notes.filter(n => n.ti === 0 && n.note === 30).length, 0, 'short note before the slice dropped');
  const held = b.notes.find(n => n.note === 31);
  assert.deepEqual([held.pos, held.len], [0, 216], 'held note cut to start at 0');
  assert.deepEqual(b.ccs.map(c => [c.pos, c.v]), [[0, 50], [116, 60]], 'the controller value in force is kept');
  assert.deepEqual(backingTracks(b), ['Bass', 'Hats']);
  b.notes = b.notes.filter(n => n.note !== 31);
  const mine = [{ note: 72, vel: 100, pos: 0, len: 96 }, { note: 74, vel: 100, pos: 7 * 384, len: 96 }];
  const r = songFromBacking(b, { name: 'Jam', bpm: 110, length: 8 * 384, items: mine, newRole: 'lead', trackName: 'Me' });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.song.tracks.map(t => t.name), ['Bass', 'Hats', 'Me'], 'silent tracks left out, yours added');
  assert.equal(r.song.bpm, 110);
  // Two 4-bar chunks: the backing repeats (pattern A both times), the new part differs (A, B).
  assert.deepEqual(r.song.song.map(sec => [sec.bars, ...sec.play]), [[4, 'A', 'A', 'A'], [4, 'A', 'A', 'B']]);
  assert.equal(r.song.tracks[0].patterns.A.steps.length, 16, 'bass riff 4 bars');
  assert.equal(r.song.tracks[1].patterns.A.length, 64);
  assert.deepEqual(r.lost, []);
}

// Backing from a run: track ids, a sound change mid-run, overflow onto extra tracks, per-drum velocity.
{
  const { runBacking, backingSlice, songFromBacking, backingTracks } = await import('../js/seq/putclip.js');
  const t = (name, voice) => ({ ...normalizeSong(newSong()).tracks[0], name, voice });
  const r = { base: { name: 'Jam', bpm: 120, meter: '4/4' }, order: [7, 9],
    parts: { 7: [{ pos: 0, track: t('Keys', 'Keys') }, { pos: 768, track: t('Keys', 'Pad') }], 9: [{ pos: 0, track: t('Drums', 'Drums') }] },
    notes: [], ccs: [] };
  for (let bar = 0; bar < 4; bar++) r.notes.push({ tid: 7, pos: bar * 384, note: 60 + bar, vel: 100, len: 96 });
  r.notes.push({ tid: 9, pos: 0, note: 36, vel: 120, len: 10 }, { tid: 9, pos: 0, note: 42, vel: 50, len: 10 });
  const b = runBacking(r, 0, 4 * 384);
  assert.deepEqual(b.song.tracks.map(x => [x.name, x.voice, x._from]), [['Keys', 'Keys', 0], ['Keys', 'Pad', 768], ['Drums', 'Drums', 0]]);
  assert.deepEqual(backingTracks(b), ['Keys', 'Drums'], 'versions named once');
  assert.deepEqual(b.notes.filter(n => n.ti === 1).map(n => n.note), [62, 63], 'notes after the change use the new version');
  const late = backingSlice(b, 768, 4 * 384);
  assert.deepEqual(late.song.tracks.map(x => [x.voice, x._from]), [['Pad', 0]], 'a slice after the change has only the new sound');
  const s = songFromBacking(b, { name: 'X', bpm: 120, length: 4 * 384, items: [{ note: 72, vel: 90, pos: 0, len: 96 }], newRole: 'lead' });
  assert.deepEqual(s.song.tracks.map(x => x.name), ['Keys', 'Drums', 'Lead']);
  assert.deepEqual(s.soundChanges, ['Keys']);
  const kick = s.song.tracks[1].patterns.A.steps[0];
  assert.deepEqual([kick.vel, kick.nv], [120, { 42: 50 }], 'the quieter hat keeps its velocity');
  // Six different 4-bar chunks of bass: patterns A-F on Bass.
  const long = { base: r.base, order: [1], parts: { 1: [{ pos: 0, track: t('Bass', 'Bass') }] }, notes: [], ccs: [] };
  for (let k = 0; k < 6; k++) long.notes.push({ tid: 1, pos: k * 4 * 384, note: 36 + k, vel: 100, len: 96 });
  const L = songFromBacking(runBacking(long, 0, 24 * 384), { name: 'L', bpm: 120, length: 24 * 384, items: [{ note: 72, vel: 90, pos: 0, len: 96 }], newRole: 'lead' });
  assert.deepEqual(L.song.tracks.map(x => x.name), ['Bass', 'Lead']);
  assert.deepEqual(L.song.song.map(sec => sec.play[0]), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(Object.keys(L.song.tracks[0].patterns), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(L.lost, []);
}

// SysEx (an XL sound) survives writing and reading a .mid.
{
  const dump = [0xf0, 0x42, 0x31, 0x7e, 0x40, 1, 2, 3, 0xf7];
  const back = readMidi(writeMidi({ name: 'S', bpm: 120, tracks: [{ name: 'XL', ch: 2, sysex: [{ tick: 0, data: dump }], notes: [{ tick: 0, dur: 96, note: 60, vel: 100 }] }] }));
  assert.deepEqual(back.tracks[1].sysex, [{ tick: 0, data: dump }]);
  assert.equal(back.tracks[1].notes.length, 1);
}

// The mix: per-track settings with decimals kept, one side-chain source, song mix defaults.
{
  const m = normalizeSong({ tracks: [{ pan: -0.35, reverb: 0.4, delay: 2, duck: 0.6, sidechain: true }, { sidechain: true }], mix: { reverb: { size: 4.25 }, delay: { sync: '1/4', feedback: 0.5 }, release: 0.3 } });
  assert.deepEqual([m.tracks[0].pan, m.tracks[0].reverb, m.tracks[0].delay, m.tracks[0].duck], [-0.35, 0.4, 1, 0.6]);
  assert.deepEqual(m.tracks.map(t => t.sidechain), [true, false], 'one side-chain source');
  assert.deepEqual(m.mix, { reverb: { type: 'hall', size: 4.25, predelay: 20, damping: 0.5 }, delay: { mode: 'echo', sync: '1/4', feedback: 0.5, tone: 4000 }, release: 0.3 });
  // Shared effects of other types keep only the settings their type shows; buses and a track's bus.
  const sp = normalizeSong({ tracks: [{}], mix: { reverb: { type: 'spring', drip: 0.8, motion: 0.9 }, delay: { mode: 'tape', wobble: 0.6, feedback: 0.95 } } }).mix;
  assert.equal(sp.reverb.drip, 0.8); assert.equal(sp.reverb.motion, undefined);
  assert.deepEqual([sp.delay.wobble, sp.delay.feedback], [0.6, 0.9]);
  assert.equal(normalizeSong({ tracks: [{}], mix: { reverb: { type: 'nope' } } }).mix.reverb.type, 'hall');
  const bs = normalizeSong({ tracks: [{ name: 'A', bus: 'Drums' }, { name: 'B', bus: 'Gone' }, { name: 'C', bus: 'Drums', out: 'XL' }], buses: [{ name: 'Drums', vol: 90 }, { name: 'Drums' }, ...Array(6).fill(0).map((_, i) => ({ name: `B${i}` }))] });
  assert.deepEqual(bs.tracks.map(t => t.bus), ['Drums', undefined, undefined], 'unknown buses and hardware tracks play to the master');
  assert.equal(bs.buses.length, 4, 'at most four buses, names unique');
  assert.equal(normalizeSong({ tracks: [{}] }).buses, undefined);
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(bs))), bs, 'buses survive a round trip');
  assert.deepEqual(normalizeSong({ tracks: [{}] }).mix.delay.sync, '1/8.', 'defaults');
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(m))), m, 'mix survives a round trip');
}

// The chord track: tracks that follow it move, fit or arpeggiate; others play as written.
{
  const bar = (notes, len = 4) => ({ length: 16, steps: notes.map((n, k) => ({ i: k * len, notes: [].concat(n), vel: 100, gate: 80, len })) });
  const s = normalizeSong({
    bpm: 120, scale: { root: 0, type: 'major' }, chords: 'Am | F | C G | Zz',
    tracks: [
      { name: 'Bass', role: 'bass', follow: 'move', patterns: { A: bar([36, 36, 43, 36]) } },
      { name: 'Keys', role: 'chords', follow: 'fit', patterns: { A: { length: 16, steps: [{ i: 0, notes: [48, 52, 55], vel: 100, gate: 90, len: 16 }] } } },
      { name: 'Arp', mode: 'pool', follow: 'move', pool: { notes: [60, 64, 67], order: 'up' }, patterns: { A: bar([[], [], [], []]) } },
      { name: 'Lead', patterns: { A: bar([60]) } },
    ],
    song: [{ bars: 4, play: ['A', 'A', 'A', 'A'] }],
  });
  assert.deepEqual(parseProgression(s.chords).errors, ['Zz']);
  const r = renderSong(s), at = (ti, tick) => r.tracks[ti].notes.filter(n => n.tick === tick).map(n => n.note).sort((a, b) => a - b);
  assert.deepEqual([0, 96, 192, 384, 768, 960].map(t => at(0, t)), [[33], [33], [40], [41], [36], [38]], 'bass moves by scale steps (the shorter way): A, F, then C and G (its G moves to D)');
  assert.deepEqual([at(1, 0), at(1, 384), at(1, 768)], [[48, 52, 57], [48, 53, 57], [48, 52, 55]], 'keys fit to Am, F, C');
  assert.deepEqual([0, 96, 192, 288, 384].map(t => at(2, t)), [[57], [60], [64], [57], [69]], 'the pool arpeggiates the chord (Am from A3, then F from F4, carrying on its walk)');
  assert.deepEqual(at(3, 384), [60], 'tracks that don\'t follow play as written');
  // In song mode one progression runs across the sections, counted in bars (a 3/4 section gets one
  // chord per bar too), and starts again when the song does.
  const t = normalizeSong({ ...s, chords: 'Am | F | C | G', song: [{ bars: 2, play: ['A', null, null, null] }, { bars: 1, meter: '3/4', play: ['A', null, null, null] }] });
  const tn = renderSong(t).tracks[0].notes, bass = tick => tn.filter(n => n.tick === tick).map(n => n.note);
  assert.deepEqual([bass(0), bass(384), bass(768)], [[33], [41], [36]], 'Am, F, then C in section 2');
  assert.equal(normalizeSong({ ...t, song: [{ bars: 1, play: ['A'], chords: 'D' }] }).song[0].chords, undefined, 'sections have no chords of their own');
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(t))), t, 'chords survive a round trip');
  assert.equal(commonProgressions({ root: 9, type: 'minor' })[0].text, 'Am | F | C | G');
}

// A take used on a track that follows the chords plays the notes that were played: its pattern is
// marked asPlayed, and what's kept of the box goes in at the pitches it was heard at.
{
  const notesAt = (s, ti = 0) => renderSong(s).tracks[ti].notes.map(n => [Math.round(n.tick / 96) * 96, n.note]);
  for (const follow of ['move', 'fit', 'keep']) {
    const s = normalizeSong({ bpm: 120, scale: { root: 9, type: 'minor' }, chords: 'Am | F | C | G', written: follow === 'keep' ? 'Am | Am | Am | Am' : undefined,
      tracks: [{ name: 'Bass', role: 'bass', follow, patterns: { A: { length: 16, steps: [{ i: 0, notes: [45, 50], vel: 100, gate: 80, len: 4 }] } } }],
      song: [{ bars: 1, play: ['A'] }, { bars: 4, play: ['A'] }] });
    const t = s.tracks[0], heard = notesAt(s), box = TK.boxNotes(LP.loopFromPattern(t.patterns.A, t.rate, s.swing), 1536);
    assert.deepEqual(TK.heardNotes(s, 0, 1, box).map(n => [n.pos + 384, n.note]).sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      heard.filter(n => n[0] >= 384).sort((a, b) => a[0] - b[0] || a[1] - b[1]), `${follow}: a box's notes as the engine plays them`);
    // Bars 2 and 3 of the second section replaced by a take with notes outside the chords.
    const take = { from: 768, to: 1536, notes: [{ t: 0, len: 96, note: 42, vel: 100 }, { t: 384, len: 96, note: 49, vel: 100 }] };
    const piece = TK.takeBoxes(take, [0, 384, 1920])[0];
    const here = LP.setLoops(s, 1, 0, [TK.boxLoop(TK.heardNotes(s, 0, 1, box), piece)]);
    t.patterns[here.name].asPlayed = true;
    const want = [...heard.filter(n => n[0] < 768 || n[0] >= 1536), [768, 42], [1152, 49]].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(notesAt(s).sort((a, b) => a[0] - b[0] || a[1] - b[1]), want, `${follow}: the take as played, the other bars as they were`);
    assert.deepEqual(notesAt(normalizeSong(JSON.parse(JSON.stringify(s)))).sort((a, b) => a[0] - b[0] || a[1] - b[1]), want, 'and after saving');
    assert.equal(mutate(t.patterns[here.name], { scale: s.scale, amount: 0.2 }).pattern.asPlayed, true, 'a variation keeps the mark');
    assert.equal(t.patterns.A.asPlayed, undefined, 'the pattern the other section plays is untouched');
  }
}

// The bandmate: what the AI is told about a stretch, and its answer checked.
{
  const s = normalizeSong({ bpm: 100, swing: 62, scale: { root: 9, type: 'minor' }, chords: 'Am | F C',
    tracks: [{ name: 'Beat', role: 'drums', patterns: { A: { length: 16, steps: [{ i: 0, notes: [36], vel: 120, gate: 30, len: 1 }, { i: 7, notes: [38], vel: 40, gate: 30, len: 1 }] } } },
      { name: 'Bass', role: 'bass', follow: 'move', patterns: { A: { length: 16, steps: [{ i: 0, notes: [45], vel: 100, gate: 100, len: 4 }] } } },
      { name: 'Tune', role: 'lead', patterns: { A: { length: 16, steps: [{ i: 4, notes: [72], vel: 90, gate: 100, len: 4 }] } } }],
    song: [{ name: 'One', bars: 2, play: ['A', 'A', null] }, { name: 'Two', bars: 4, play: ['A', 'A', 'A'] }] });
  const from = 768, to = 1536, c = BM.contextFor(s, { ti: 1, from, to });
  assert.deepEqual([c.place.section, c.place.bars, c.place.next], ['Two', 2, 'Two goes on']);
  assert.equal(BM.contextFor(s, { ti: 1, from, to: 2304 }).place.next, 'the end');
  assert.deepEqual(c.chords.map(x => x.chords), ['Am = A C E', 'F = F A C; from sixteenth 8: C = C E G']);
  assert.equal(c.others[0].plays[0].plays, 'kick (36): X... .... .... .... / snare (38): .... ...o .... ....', 'drums as lanes, off-beats on the straight grid');
  assert.match(c.playsHereNow[1].plays, /^0:F2\(41\)/, 'its own part as heard under F');
  assert.deepEqual([c.kickOn[0].sixteenths, c.leadLeavesFree[0].sixteenths], [[0], [0, 1, 2, 3, 8, 9, 10, 11, 12, 13, 14, 15]]);
  const n = (bar, at, note, len = 2) => ({ bar, at, note, len, vel: 90 });
  const { parts, dropped } = BM.cleanParts(s, { ti: 1, from, to, answer: { parts: [
    { idea: 'risk', risky: true, notes: [n(1, 0, 40)] }, { idea: 'off', risky: false, notes: [n(1, 0, 46), n(1, 4, 45)] },
    { idea: 'high', risky: false, notes: [n(1, 1, 81), n(2, 15, 81, 9), n(3, 0, 81), n(1, 16, 81)] }, { idea: 'none', notes: [] },
    { idea: 'same', notes: [n(1, 0, 45), n(2, 0, 41)] }, { idea: 'twice', notes: [n(1, 0, 40)] }] } });
  assert.deepEqual(parts.map(p => p.idea), ['high', 'off', 'risk'], 'best fit first, the risky one last');
  assert.deepEqual(parts[0].notes, [{ t: 30, len: 48, note: 45, vel: 90 }, { t: 750, len: 24, note: 45, vel: 90 }], 'swung, down into range, cut at the end');
  assert.equal(parts[0].mended.length, 3);
  assert.deepEqual(dropped.map(d => d.why), ['no notes', 'the same as what\'s there', 'the same as another']);
  assert.equal(parts[1].marks.offChord, 0.5);
}

// The piano roll: notes as a list, each its own length, held notes carrying on under later ones.
{
  const pat = { length: 16, steps: [{ i: 0, notes: [], vel: 100, gate: 60, len: 1 }, { i: 4, notes: [60], vel: 90, gate: 50, len: 2, prob: 50 }] };
  { // a note added in the roll takes the gate most notes have (a re-added note mustn't run on among detached ones)
    const p = { length: 8, steps: [0, 1, 2, 3, 5, 6].map(i => ({ i, notes: [45], vel: 100, gate: 60, len: 1 })) };
    setRollNotes(p, [...rollNotes(p), { i: 4, note: 45, len: 1, vel: 100 }]);
    assert.equal(p.steps.find(x => x.i === 4).gate, 60);
    assert.equal(setRollNotes({ length: 4, steps: [] }, [{ i: 0, note: 60, len: 1, vel: 100 }]).steps[0].gate, 100);
  }
  setRollNotes(pat, [{ i: 0, note: 48, len: 16, vel: 100 }, { i: 0, note: 60, len: 2, vel: 70 }, { i: 4, note: 62, len: 2, vel: 90 }, { i: 8, note: 64, len: 4, vel: 110 },
    { i: 10, note: 64, len: 2, vel: 100 }, { i: 15, note: 67, len: 9, vel: 100 }]);
  assert.deepEqual(pat.steps[0], { i: 0, notes: [48, 60], vel: 100, gate: 50, len: 4, nv: { 60: 70 }, nl: { 48: 16, 60: 2 } }, 'a step for notes starting together; the lowest note\'s length is cut to the next step, kept in nl');
  assert.deepEqual(pat.steps[1], { i: 4, notes: [62], vel: 90, gate: 50, len: 2, prob: 50 }, 'an existing step keeps its gate and chance');
  assert.deepEqual(rollNotes(pat).map(x => [x.i, x.note, x.len]), [[0, 48, 16], [0, 60, 2], [4, 62, 2], [8, 64, 2], [10, 64, 2], [15, 67, 1]], 'same pitch cut short; lengths end at the pattern');
  assert.deepEqual(cleanPattern(JSON.parse(JSON.stringify(pat))), pat, 'survives cleaning');
  const s = normalizeSong({ bpm: 120, tracks: [{ name: 'Keys', patterns: { A: pat } }], song: [{ bars: 1, play: ['A'] }] });
  const notes = renderSong(s).tracks[0].notes;
  assert.deepEqual(notes.filter(n => n.tick === 0).map(n => [n.note, n.dur]).sort(), [[48, 372], [60, 36]], 'the held note sounds its whole length under the others (less half its last step: the gate of 50 it took from the pattern)');
  // A take: a held note with others starting under it keeps sounding.
  const tp = takeToPattern([{ pos: 0, len: 384, note: 48, vel: 100 }, { pos: 96, len: 48, note: 60, vel: 100 }, { pos: 192, len: 48, note: 62, vel: 100 }], 24);
  assert.deepEqual(rollNotes(tp).map(x => [x.i, x.note, x.len]), [[0, 48, 16], [4, 60, 2], [8, 62, 2]], 'a take keeps each note\'s length');
  const st = { i: 0, notes: [48, 60], vel: 100, len: 4, nv: { 60: 70 }, nl: { 48: 16 } };
  assert.deepEqual(mapNotes(st, n => n + 2), { i: 0, notes: [50, 62], vel: 100, len: 4, nv: { 62: 70 }, nl: { 50: 16 } }, 'transposing keeps per-note velocity and length');
}

// Song mode: start at a section, loop one, jump at the next bar; the chord track counts song bars.
{
  const one = n => ({ length: 16, steps: [{ i: 0, notes: [n], vel: 100, gate: 50, len: 1 }] });
  const song = normalizeSong({ bpm: 120, chords: 'C | D | E | F', tracks: [{ name: 'Lead', patterns: { A: one(60), B: one(62), C: one(64) } }],
    song: [{ bars: 1, play: ['A'], name: 'Intro' }, { bars: 2, play: ['B'] }, { bars: 1, play: ['C'] }] });
  assert.equal(song.song[0].name, 'Intro');
  const go = (setup, ms, act) => {
    let t = 1000;
    const out = [];
    const e = new Engine({ song: () => song, now: () => t, sink: { note: (ti, n, v, at) => out.push(n), bar: (sec) => out.push(`§${sec}`) } });
    e.mode = 'song';
    setup(e);
    e.play();
    for (; t < 1000 + ms; t += 25) { act?.(e, t); e.pump(); }
    return { out, e };
  };
  // Bars last 2 s at 120 BPM; a note on each bar's first step.
  assert.deepEqual(go(e => { e.from = 1; }, 7900).out.filter(x => typeof x === 'number'), [62, 62, 64, 60], 'from section 2: B, B, C, then the top');
  assert.deepEqual(go(e => { e.from = 1; e.loopSection = 1; }, 7900).out.filter(x => typeof x === 'number'), [62, 62, 62, 62], 'looping section 2');
  const j = go(() => {}, 5900, (e, t) => { if (t === 1500) e.jumpTo = 2; });
  assert.deepEqual(j.out.filter(x => typeof x === 'number'), [60, 64, 60], 'a jump waits for the next bar');
  const c = go(e => { e.from = 2; }, 1900);
  assert.equal(c.e.chordFor(song, 0).chord.name, 'F', 'starting at section 3 (bar 4) plays bar 4\'s chord');
}

// A loop region: any beat to any beat in song ticks (engine.loop), mid-bar and across section lines.
{
  const beats = (base, n) => ({ length: 16 * n, steps: Array.from({ length: 4 * n }, (_, k) => ({ i: k * 4, notes: [base + k], vel: 100, gate: 50, len: 1 })) });
  const song = normalizeSong({ bpm: 120, chords: 'C | D | E | F', tracks: [{ name: 'Lead', patterns: { A: beats(70, 1), B: beats(60, 2) } }],
    song: [{ bars: 1, play: ['A'] }, { bars: 2, play: ['B'] }, { bars: 1, play: [null] }] });
  const go = (setup, ms, act) => {
    let t = 1000;
    const out = [], wraps = [];
    const e = new Engine({ song: () => song, now: () => t, sink: { note: (ti, n, v, at) => out.push([n, Math.round(at - 1040)]), wrap: (si, b, r) => wraps.push([si, b, r]) } });
    e.mode = 'song';
    setup(e);
    e.play();
    for (; t < 1000 + ms; t += 25) { act?.(e, t); e.pump(); }
    return { notes: out.map(x => x[0]), times: out.map(x => x[1]), wraps, e };
  };
  // A beat is 500 ms. Inside section 2: from its bar 1 beat 2 to its bar 2 beat 2 (one bar long).
  const a = go(e => { e.setLoop({ from: 384 + 96, to: 384 + 384 + 96 }); e.startTick = 384 + 96; }, 3900);
  assert.deepEqual(a.notes, [61, 62, 63, 64, 61, 62, 63, 64], 'a bar-long region from beat 2 comes round');
  assert.deepEqual(a.times, [0, 500, 1000, 1500, 2000, 2500, 3000, 3500], 'in time across the loop point');
  assert.deepEqual(a.wraps[0], [1, 0, 96], 'the sink hears where in the bar it starts');
  // Across a section line: section 1 beat 3 to section 2 beat 2.
  const b = go(e => { e.setLoop({ from: 192, to: 384 + 96 }); e.startTick = 192; }, 2900);
  assert.deepEqual(b.notes, [72, 73, 60, 72, 73, 60], 'across sections: A\'s last two beats and B\'s first');
  // Playing from the top: the song plays into the region, then repeats it.
  const c = go(e => { e.setLoop({ from: 384, to: 768 }); }, 5900);
  assert.deepEqual(c.notes, [70, 71, 72, 73, 60, 61, 62, 63, 60, 61, 62, 63], 'from the top into the region, then round it');
  // Set while playing, then cleared: the song goes on from where it is.
  const d = go(() => {}, 7900, (e, t) => { if (t === 1200) e.setLoop({ from: 0, to: 384 }); if (t === 4200) e.setLoop(null); });
  assert.deepEqual(d.notes, [70, 71, 72, 73, 70, 71, 72, 73, 60, 61, 62, 63, 64, 65, 66, 67], 'set while playing, then cleared');
  // The chord track counts song bars: starting mid-bar in bar 3 of the song plays bar 3's chord.
  const ch = go(e => { e.setLoop({ from: 768 + 192, to: 1152 }); e.startTick = 768 + 192; }, 400);
  assert.equal(ch.e.chordFor(song, 0).chord.name, 'E', 'mid-bar start: the chord of that bar');
  // A region ending at the song's end, and one inside a silent section, still come round.
  const s = go(e => { e.setLoop({ from: 1152 + 192, to: 1536 }); e.startTick = 1152 + 192; }, 2900);
  assert.deepEqual(s.notes, [], 'a silent region plays nothing');
  assert.ok(s.e.songPos(s.e.frontier()) >= 1152 + 192 && s.e.songPos(s.e.frontier()) < 1536, 'and stays in it');
}

// Takes (docs/recording-design.md step 2): the engine's marks give the song position and pass of a
// heard tick; a take being tried plays in place of its track over its bars.
{
  const TK = await import('../js/seq/takes.js');
  const beats = (base, n) => ({ length: 16 * n, steps: Array.from({ length: 4 * n }, (_, k) => ({ i: k * 4, notes: [base + k], vel: 100, gate: 50, len: 1 })) });
  const song = normalizeSong({ bpm: 120, tracks: [{ name: 'Lead', patterns: { A: beats(70, 1), B: beats(60, 2) } }],
    song: [{ bars: 1, play: ['A'] }, { bars: 2, play: ['B'] }] });
  const go = (setup, ms, act) => {
    let t = 1000;
    const out = [];
    const e = new Engine({ song: () => song, now: () => t, sink: { note: (ti, n, v, at) => out.push([n, Math.round(at - 1040)]) } });
    e.mode = 'song';
    setup(e);
    e.play();
    for (; t < 1000 + ms; t += 25) { act?.(e, t); e.pump(); }
    return { notes: out.map(x => x[0]), times: out.map(x => x[1]), e };
  };
  // A region from bar 2 beat 2 (480) to bar 3 beat 2 (864): passes 0, 1, 2… each time round.
  const a = go(e => { e.setLoop({ from: 480, to: 864 }); e.startTick = 480; }, 4500);
  assert.deepEqual(a.e.heardPos(100), { pos: 580, pass: 0 }, 'a heard tick in the first pass');
  assert.deepEqual(a.e.heardPos(384 + 10), { pos: 480 + 10, pass: 1 }, 'the second time round');
  assert.deepEqual(a.e.heardPos(384 - 5, TK.EARLY), { pos: 480 - 5, pass: 1 }, 'just ahead of the loop point: the next pass, a little early');
  assert.deepEqual(a.e.heardPos(384 - 5), { pos: 864 - 5, pass: 0 }, 'without the allowance, the end of the first');
  assert.equal(a.e.passEnd(0), 864, 'where the first pass ended');
  // Playing through from the top: one pass while the positions run on across sections.
  const b = go(() => {}, 2900);
  assert.deepEqual([b.e.heardPos(500), b.e.heardPos(1000)], [{ pos: 500, pass: 0 }, { pos: 1000, pass: 0 }], 'sections entered in order are one pass');
  // Trying a take over bar 2 beats 1–2 (384 to 576): the track's own notes there are hushed.
  const take = { ti: 0, from: 384, to: 576, notes: [{ t: 0, len: 48, note: 90, vel: 90 }, { t: 48, len: 48, note: 91, vel: 90 }, { t: 300, len: 48, note: 99, vel: 90 }] };
  const c = go(e => e.setTrial(take), 4900);
  assert.deepEqual(c.notes, [70, 71, 72, 73, 90, 91, 62, 63, 64, 65], 'the take plays instead of B\'s first two beats; a note past its end is left out');
  assert.deepEqual(c.times.slice(4, 7), [2000, 2250, 3000], 'in time');
  // Tried while the loop comes round: it plays every pass.
  const d = go(e => { e.setLoop({ from: 384, to: 768 }); e.startTick = 384; e.setTrial(take); }, 3900);
  assert.deepEqual(d.notes, [90, 91, 62, 63, 90, 91, 62, 63], 'each pass');
  // Set part way through: from the next note due.
  const f = go(() => {}, 4900, (e, t) => { if (t === 3100) e.setTrial(take); });
  assert.deepEqual(f.notes, [70, 71, 72, 73, 60, 91, 62, 63, 64, 65], 'set after its first note: from the next');

  // passTake: a pass rounded out to beats, inside the region; notes from its start.
  const played = [{ pos: 475, len: 40, note: 60, vel: 100 }, { pos: 600, len: 500, note: 62, vel: 80 }, { pos: 900, len: 10, note: 64, vel: 80 }];
  const p = TK.passTake(played, 480, 864, 96, { from: 480, to: 864 });
  assert.deepEqual([p.from, p.to], [480, 864]);
  assert.deepEqual(p.notes.map(n => [n.t, n.len, n.note]), [[-5, 40, 60], [120, 500, 62]], 'early by 5 ticks; held past the cut keeps its length; after the end left out');
  const q = TK.passTake([{ pos: 1000, len: 20, note: 60, vel: 100 }], 950, 1300, 96);
  assert.deepEqual([q.from, q.to], [864, 1344], 'no region: out to whole beats');
  assert.equal(TK.passTake([], 0, 96), null);
  // A whole take as one loop for a pattern of its own: from its start, at most `max` ticks.
  const whole = TK.takeAsLoop({ from: 384, to: 1152, notes: [{ t: -4, len: 30, note: 60, vel: 90 }, { t: 400, len: 30, note: 62, vel: 90 }, { t: 700, len: 30, note: 64, vel: 90 }] }, 600, { mode: 'off', grid: 24 });
  assert.deepEqual([whole.length, whole.notes.map(n => [n.pos, n.note])], [600, [[0, 60], [400, 62]]]);
  // Lanes: passes over the same bars stack; a take of later bars shares the first lane.
  assert.deepEqual(TK.takeLanes([{ n: 1, from: 0, to: 384 }, { n: 2, from: 0, to: 384 }, { n: 3, from: 384, to: 768 }]), [0, 1, 0]);
  // Boxes: a take across a section line is cut there, each piece from its section's top.
  const tk = { from: 288, to: 480, notes: [{ t: -3, len: 48, note: 60, vel: 90 }, { t: 96, len: 48, note: 62, vel: 90 }] };
  const pieces = TK.takeBoxes(tk, [0, 384, 1152], { mode: 'off', grid: 24 });
  assert.deepEqual(pieces.map(b => [b.si, b.len, b.from, b.to, b.notes.map(n => [n.pos, n.note])]), [[0, 384, 288, 384, [[288, 60]]], [1, 768, 0, 96, [[0, 62]]]]);
  // A box's notes over its section: a 1-bar pattern repeating in a 2-bar section, cropped and shifted.
  const loop1 = { length: 384, notes: [{ pos: 0, len: 48, note: 40, vel: 100 }, { pos: 192, len: 48, note: 43, vel: 100 }] };
  assert.deepEqual(TK.boxNotes(loop1, 768).map(n => n.pos), [0, 192, 384, 576]);
  assert.deepEqual(TK.boxNotes(loop1, 768, { from: 96, to: 600, shift: 96 }).map(n => n.pos), [96, 288, 480], 'shifted a beat, heard from beat 2 to before 600');
  // Replace only the bars the take covers; or add on top.
  const box = TK.boxNotes(loop1, 768), piece = { si: 1, len: 768, from: 384, to: 768, notes: [{ pos: 400, len: 30, note: 50, vel: 90 }] };
  assert.deepEqual(TK.boxLoop(box, piece).notes.map(n => [n.pos, n.note]), [[0, 40], [192, 43], [400, 50]], 'the first bar kept, the second the take\'s');
  assert.equal(TK.boxLoop(box, piece, 'add').notes.length, 5, 'added to what\'s there');
  // Split and crop.
  const sp = TK.splitTake({ from: 0, to: 768, notes: [{ t: 0, len: 500, note: 60, vel: 90 }, { t: 400, len: 30, note: 62, vel: 90 }] }, 384);
  assert.deepEqual(sp.map(p => [p.from, p.to, p.notes.map(n => [n.t, n.len])]), [[0, 384, [[0, 500]]], [384, 768, [[16, 30]]]]);
  assert.equal(TK.splitTake({ from: 0, to: 96, notes: [] }, 96), null);
  const cr = TK.cropTake({ from: 0, to: 768, notes: [{ t: 0, len: 30, note: 60, vel: 90 }, { t: 190, len: 30, note: 61, vel: 90 }, { t: 500, len: 30, note: 62, vel: 90 }] }, 192, 480);
  assert.deepEqual([cr.from, cr.to, cr.notes.map(n => n.t)], [192, 480, [-2]], 'a note 2 ticks early stays; outside goes');
  // Long takes (the Jam view): over a 2-bar section at 384 (768 long), started at its beat 3.
  const long = { from: 576, to: 576 + 1536, long: 768, at: 384, notes: [{ t: 0, len: 40, note: 60, vel: 90 }, { t: 573, len: 40, note: 61, vel: 90 }, { t: 600, len: 40, note: 62, vel: 90 }, { t: 1400, len: 40, note: 63, vel: 90 }] };
  const passes = TK.longPasses(long);
  assert.deepEqual(passes.map(p => [p.from, p.to, p.pass, p.notes.map(n => [n.t, n.note])]), [[576, 1152, 1, [[0, 60]]], [384, 1152, 2, [[-3, 61], [24, 62]]], [384, 576, 3, [[56, 63]]]],
    'cut each time round, a note 3 ticks early in the next pass, each placed over the section');
  const ls = TK.longSectionLoop(long, 384);
  assert.deepEqual([ls.bars, ls.loop.length, ls.loop.notes[0].raw], [5, 1920, 192], 'a section from the bar it began in: the first note on beat 3');
  assert.equal(TK.longSectionLoop(long, 384, 768).bars, 2, 'at most the cap');
  assert.deepEqual(TK.cleanTakes([long])[0].long, 768, 'kept with the song');
  // Kept with the track, cleaned, at most MAX_SONG_TAKES, and left out of share links.
  const t = { name: 'x' };
  for (let k = 0; k < TK.MAX_SONG_TAKES + 3; k++) TK.addTake(t, { from: 0, to: 96, notes: [{ t: 0, len: 10, note: 60, vel: 90 }] });
  assert.equal(t.takes.length, TK.MAX_SONG_TAKES);
  assert.equal(t.takes.at(-1).n, TK.MAX_SONG_TAKES + 3, 'numbered on');
  const s2 = normalizeSong({ tracks: [{ name: 'a', takes: [...t.takes, { from: 5, to: 2, notes: [] }, { from: 0, to: 96, notes: [{ t: 0, len: 10, note: 300, vel: 9 }] }] }], song: [{ bars: 1, play: ['A'] }] });
  assert.equal(s2.tracks[0].takes.length, TK.MAX_SONG_TAKES, 'broken takes dropped');
  assert.equal(normalizeSong({ tracks: [{ name: 'a' }], song: [{ bars: 1, play: ['A'] }] }).tracks[0].takes, undefined, 'none: not written');
  const SL = await import('../js/core/sharelink.js');
  if (typeof CompressionStream !== 'undefined') {
    const back = await SL.decodeShare(await SL.encodeShare('song', s2), 'song');
    assert.equal(back.data.tracks[0].takes, undefined, 'takes stay out of share links');
  }
}

// Fills: a track plays another pattern in its section's last bar, then the next section as usual.
{
  const one = n => ({ length: 16, steps: [{ i: 0, notes: [n], vel: 100, gate: 50, len: 1 }, { i: 8, notes: [n], vel: 100, gate: 50, len: 1 }] });
  const song = normalizeSong({ bpm: 120, tracks: [{ name: 'Drums', patterns: { A: one(36), C: one(38) } }, { name: 'Bass', patterns: { A: one(40), C: one(41) } }],
    song: [{ bars: 2, play: ['A', 'A'], fill: ['C', null] }, { bars: 1, play: ['A', null], fill: [null, 'C'] }, { bars: 1, play: ['A', 'A'], fill: 'x' }] });
  assert.deepEqual(song.song.map(s => s.fill), [['C', null], [null, 'C'], undefined]);
  const r = renderSong(song);
  assert.deepEqual(r.tracks[0].notes.map(n => n.note), [36, 36, 38, 38, 36, 36, 36, 36], 'the drums fill bar 2, then go on with A');
  assert.deepEqual(r.tracks[1].notes.map(n => n.note), [40, 40, 40, 40, 41, 41, 40, 40], 'a track silent in its section still plays its fill');
  const s2 = JSON.parse(JSON.stringify(song));
  s2.tracks.push(s2.tracks[0]); s2.song.forEach(s => { s.play.push('A'); s.fill?.push(null); });
  assert.deepEqual(normalizeSong(s2).song[0].fill, ['C', null, null], 'one entry per track');
}

// Automation: lanes across the song, sent every sixteenth when the value changes, as CCs in the .mid.
{
  const one = n => ({ length: 16, steps: [{ i: 0, notes: [n], vel: 100, gate: 50, len: 1 }] });
  const song = normalizeSong({ bpm: 120, tracks: [{ name: 'Pad', vol: 100, patterns: { A: one(60) } }, { name: 'Bass', patterns: { A: one(36) } }],
    song: [{ bars: 2, play: ['A', 'A'] }, { bars: 1, play: ['A', 'A'] }],
    auto: [{ ti: 0, target: 'filter', points: [{ at: 2, v: 1 }, { at: 0, v: 0 }] }, { ti: 0, target: 'level', points: [{ at: 0, v: 0.5 }] },
      { ti: 1, target: 'cc', cc: 1, points: [{ at: 1, v: 1 }] }, { ti: 5, target: 'level', points: [] }, { ti: 1, target: 'cc', cc: 'x', points: [] }] });
  assert.equal(song.auto.length, 3, 'lanes for missing tracks or bad CCs are dropped');
  assert.deepEqual(song.auto[0].points.map(p => p.at), [0, 2], 'points in order');
  assert.equal(autoValue(song.auto[0].points, 1), 0.5);
  assert.equal(autoValue(song.auto[0].points, 3), 1, 'holds after the last point');
  const r = renderSong(song), f = r.autos.filter(a => a.target === 'filter');
  assert.deepEqual([f[0].tick, f[0].v], [0, 0]);
  assert.ok(f.some(a => a.tick === 384 && Math.abs(a.v - 0.5) < 0.01), 'halfway at bar 2');
  assert.equal(f.at(-1).tick, 768, 'stops sending once it holds');
  assert.deepEqual(r.tracks[0].ccs.filter(c => c.cc === 7), [{ tick: 0, cc: 7, v: 50 }], 'level as CC 7 (× the track\'s level)');
  assert.ok(r.tracks[1].ccs.some(c => c.cc === 1 && c.v === 127), 'a CC lane');
  const s2 = JSON.parse(JSON.stringify(song));
  removeTrack(s2, 0);
  assert.deepEqual(s2.auto.map(l => [l.ti, l.target]), [[0, 'cc']], 'removing a track removes its lanes and renumbers the rest');
}

// Timing offsets (microtiming): step `off` and per-note `no`, fractions of a step (±0.5).
{
  const raw = { length: 16, steps: [
    { i: 0, notes: [36], vel: 100, gate: 30, len: 1, off: -0.2 },
    { i: 4, notes: [38], vel: 100, gate: 30, len: 1, off: 0.3 },
    { i: 8, notes: [36, 38], vel: 100, gate: 30, len: 1, off: 0, no: { 38: 0.1, 36: 0, 50: 0.2 } },
    { i: 12, notes: [42], vel: 100, gate: 30, len: 1, off: 0.9 },
    { i: 14, notes: [42], vel: 100, gate: 30, len: 1, off: 'x' }] };
  const pat = cleanPattern(raw);
  assert.deepEqual(pat.steps.map(s => [s.off, s.no]), [[-0.2, undefined], [0.3, undefined], [undefined, { 38: 0.1 }], [0.5, undefined], [undefined, undefined]],
    'offsets clamped to ±0.5, 0 and bad values left out, per-note offsets only for the step\'s notes and where they differ');
  assert.equal(cleanOff(0.12345), 0.123);
  assert.deepEqual([offOf(pat.steps[2], 38), offOf(pat.steps[2], 36), offOf(pat.steps[0], 36)], [0.1, 0, -0.2]);
  assert.equal(earliest(pat), 0.2);
  const plain = { length: 16, steps: [{ i: 0, notes: [36], vel: 100, gate: 30, len: 1 }] };
  assert.deepEqual(cleanPattern(plain), plain, 'old patterns load unchanged');
  assert.equal(JSON.stringify(cleanPattern(plain)).includes('off'), false);
  assert.deepEqual(cleanPattern(JSON.parse(JSON.stringify(pat))), pat, 'round trip through JSON');
  const c = copyPattern(pat); c.steps[2].no[38] = 0.4;
  assert.equal(pat.steps[2].no[38], 0.1, 'copies own their no');
  assert.deepEqual(mapNotes({ ...pat.steps[2], notes: [36, 38] }, n => n + 1).no, { 39: 0.1 }, 'transposing keeps per-note offsets');
  assert.deepEqual(setOffsets({ i: 0, notes: [36, 38, 42], vel: 100 }, { 36: 0.1, 38: 0.2, 42: 0.1 }), { i: 0, notes: [36, 38, 42], vel: 100, off: 0.1, no: { 38: 0.2 } });
  // The piano roll and breeding keep them.
  const mel = cleanPattern({ length: 8, steps: [{ i: 0, notes: [60, 64], vel: 100, gate: 100, len: 2, off: 0.25, no: { 64: -0.1 } }] });
  assert.deepEqual(setRollNotes(copyPattern(mel), rollNotes(mel)).steps[0], { i: 0, notes: [60, 64], vel: 100, gate: 100, len: 2, off: 0.25, no: { 64: -0.1 } });
  const child = cross(pat, pat, { drums: true, rng: seeded(3) }).pattern;
  for (const s of child.steps) for (const n of s.notes) assert.equal(offOf(s, n), offOf(stepAt(pat, s.i), n), 'crossing drums keeps each hit\'s timing');
  assert.ok(hasOffsets(mutate(pat, { drums: true, rng: seeded(4) }).pattern), 'mutating keeps timing');
  const q = copyPattern(pat);
  assert.equal(quantizeTiming(q), 4);
  assert.equal(hasOffsets(q), false);

  // The engine: 120 bpm, 1/16 = 125 ms a step. Step 0's −20% is held to the first beat on the
  // first pass, then plays 25 ms before each new pass (scheduled ahead, never late).
  const song = normalizeSong({ bpm: 120, swing: 50, tracks: [{ name: 'Drums', patterns: { A: pat } }], song: [{ bars: 1, play: ['A'] }] });
  const out = [];
  let now = 1000, late = 0;
  const e = new Engine({ song: () => song, now: () => now, sink: { note: (ti, n, v, at) => { if (at < now) late++; out.push([n, Math.round((at - 1040) * 10) / 10]); } } });
  e.play();
  for (; now < 1000 + 40 + 2100; now += 25) e.pump();
  const first = out.filter(([, t]) => t < 1900);
  assert.deepEqual(first, [[36, 0], [38, 537.5], [36, 1000], [38, 1012.5], [42, 1562.5], [42, 1750]]);
  assert.deepEqual(out.filter(([, t]) => t >= 1900)[0], [36, 1975], 'step 0 early on the next pass');
  assert.equal(late, 0, 'nothing scheduled in the past');
  // Swing and offsets add up: a swung step 1 at 66% is 1/3 step late, plus its own 10%.
  const sw = normalizeSong({ bpm: 120, swing: 66, tracks: [{ name: 'Hat', patterns: { A: { length: 2, steps: [{ i: 1, notes: [42], vel: 100, gate: 30, len: 1, off: 0.1 }] } } }] });
  const swOut = [];
  now = 1000;
  const e2 = new Engine({ song: () => sw, now: () => now, sink: { note: (ti, n, v, at) => swOut.push(Math.round(at - 1040)) } });
  e2.play(); for (; now < 1400; now += 25) e2.pump();
  assert.equal(swOut[0], Math.round(125 + 0.32 * 125 + 12.5));

  // Render and .mid: ticks (24 a step) keep the offsets; the early step 0 of the song starting over isn't kept.
  const r = renderSong(song);
  assert.deepEqual(r.tracks[0].notes.map(n => [n.note, n.tick]), [[36, 0], [38, 103], [36, 192], [38, 194], [42, 300], [42, 336]]);
  const back = readMidi(writeMidi(r));
  assert.deepEqual(back.tracks[1].notes.map(n => n.tick), [0, 103, 192, 194, 300, 336], '.mid keeps the shifted timing');
}

// More than four patterns: extra slots E … Z, AA … BL, sequenced by up to 256 sections.
{
  assert.equal(PATTERN_NAMES.length, MAX_PATTERNS);
  assert.deepEqual([PATTERN_NAMES[4], PATTERN_NAMES[25], PATTERN_NAMES[26], PATTERN_NAMES[63]], ['E', 'Z', 'AA', 'BL']);
  const old = normalizeSong({ tracks: [{ name: 'Drums', patterns: { A: { length: 16, steps: [] } } }], song: [{ bars: 4, play: ['A'] }] });
  assert.deepEqual(Object.keys(old.tracks[0].patterns), ['A', 'B', 'C', 'D'], 'old songs keep just A-D');
  const bar = n => ({ length: 16, steps: [{ i: 0, notes: [36], vel: 100, gate: 30, len: 1 }, { i: n, notes: [38], vel: 100, gate: 30, len: 1 }] });
  const patterns = {};
  for (let k = 0; k < 40; k++) patterns[PATTERN_NAMES[k]] = bar(1 + (k % 15));
  patterns.constructor = bar(2); patterns.ZZZ = bar(3);
  // 120 one-bar sections, each playing one of the 40 patterns.
  const sections = Array.from({ length: 120 }, (_, k) => ({ bars: 1, play: [PATTERN_NAMES[k % 40]] }));
  sections.push({ bars: 1, play: ['constructor'] }, { bars: 2, play: ['AP'], fill: ['AN'] });
  const song = normalizeSong({ bpm: 120, tracks: [{ name: 'Drums', pattern: 'AF', patterns }], song: sections });
  const t = song.tracks[0];
  assert.equal(patternNames(t).length, 40, 'extra patterns kept, in order; unknown names dropped');
  assert.equal(patternNames(t)[39], 'AN');
  assert.equal(t.pattern, 'AF');
  assert.equal(hasPattern(t, 'constructor'), false);
  assert.equal(song.song.length, 122);
  assert.deepEqual(song.song.slice(118).map(x => x.play[0]), ['AM', 'AN', 'A', 'A'], 'a section naming a pattern the track lacks plays A');
  assert.deepEqual(song.song.at(-1).fill, ['AN']);
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(song))), song, 'round trip');
  // Limits.
  const many = normalizeSong({ tracks: [{}], song: Array.from({ length: 300 }, () => ({ bars: 100, play: ['A'] })) });
  assert.deepEqual([many.song.length, many.song[0].bars], [MAX_SECTIONS, MAX_SECTION_BARS]);
  // The engine and the .mid follow the sections through all the patterns.
  const r = renderSong(song);
  const snares = r.tracks[0].notes.filter(n => n.note === 38).map(n => n.tick);
  assert.equal(snares.length, 120 + 1 + 2, "plus A, then A and its fill");
  assert.deepEqual(snares.slice(0, 3), [24, 384 + 48, 768 + 72]);
  assert.equal(snares[39], 39 * 384 + 10 * 24, 'pattern AN in bar 40');
  assert.equal(snares[40], 40 * 384 + 24, 'A again in bar 41');
  assert.equal(readMidi(writeMidi(r)).tracks[1].notes.length, r.tracks[0].notes.length);
  // Adding and removing patterns.
  const s2 = normalizeSong({ tracks: [{}], song: [{ bars: 1, play: ['A'] }] });
  assert.equal(addPattern(s2.tracks[0], { length: 32 }), 'E');
  assert.equal(s2.tracks[0].patterns.E.length, 32);
  s2.song[0].play[0] = 'E';
  assert.deepEqual(patternUses(s2, 0, 'E'), { sections: [0], fills: [] });
  assert.equal(removePattern(s2, 0, 'E'), false, 'not while a section plays it');
  s2.song[0].play[0] = 'A';
  assert.equal(removePattern(s2, 0, 'E'), true);
  assert.equal(removePattern(s2, 0, 'B'), false, 'A-D stay');
  for (let k = 4; k < MAX_PATTERNS; k++) addPattern(s2.tracks[0]);
  assert.equal(addPattern(s2.tracks[0]), null, 'full at MAX_PATTERNS');
}

// Long patterns: up to 256 steps (16 bars of sixteenths).
{
  assert.equal(MAX_STEPS, 256);
  const long = cleanPattern({ length: 256, steps: [{ i: 0, notes: [36], vel: 100, gate: 30, len: 1 }, { i: 255, notes: [38], vel: 100, gate: 30, len: 4, off: -0.1 }, { i: 256, notes: [42] }] });
  assert.deepEqual([long.length, long.steps.length], [256, 2], 'step 256 is past the end');
  const song = normalizeSong({ bpm: 120, tracks: [{ name: 'Drums', patterns: { A: long } }], song: [{ bars: 32, play: ['A'] }] });
  assert.equal(song.tracks[0].patterns.A.length, 256);
  const r = renderSong(song);
  assert.deepEqual(r.tracks[0].notes.map(n => [n.note, n.tick]), [[36, 0], [38, 255 * 24 - 2], [36, 16 * 384], [38, 16 * 384 + 255 * 24 - 2]], 'a 16-bar pattern plays twice in 32 bars');
}

// The performance pad: what each spot does, and which grid line a roll snaps to.
{
  assert.equal(padValues('filter', 0.5, 1).text, 'Open', 'the middle of the filter is open, whatever the height');
  assert.equal(padValues('filter', 0, 0).lp, 120);
  assert.ok(Math.abs(padValues('filter', 1, 0).hp - 6000) < 1e-6);
  assert.ok(padValues('filter', 0.3, 0).lp < padValues('filter', 0.4, 0).lp, 'the low-pass opens towards the middle');
  assert.ok(padValues('filter', 0.2, 1).res > padValues('filter', 0.2, 0).res);
  assert.deepEqual([0, 0.2, 0.4, 0.55, 0.75, 1].map(x => padValues('roll', x, 1).beats), [2, 1, 0.5, 0.25, 1 / 6, 0.125], '1/2 … 1/32');
  assert.equal(padValues('echo', 0.4, 0).beats, 0.5);
  assert.ok(Math.abs(padValues('echo', 0.4, 1).fb - 0.8) < 1e-9, 'feedback at most 80%');
  const g = (heard, now) => +PerfPad.prototype.gridBack('roll', 0.55, 1, heard, now, 0.01).back.toFixed(4);
  assert.equal(g(100, 108), 0.12, 'heard a little after the line at 96: back to it');
  assert.equal(g(118, 126), 0.06, 'heard just before the line at 120: that line (still 6 ticks back on the audio clock)');
  assert.equal(g(118, 118), -0.02, 'a line still to come: negative (the roll waits for it)');
  assert.equal(PerfPad.prototype.gridBack('filter', 0.5, 0.5, 10, 10, 0.01), null);
}


{
  // The song starter (New song on a Sound Lab collection): what each sound is, and a song where
  // every sound has a part, in one key, with nobody left out and same-kind sounds taking turns.
  const { starterSong, soundTraits } = await import('../js/seq/starter.js');
  const { FACTORY, COLLECTIONS } = await import('../js/lab/sounds.js');
  const { SCALES } = await import('../js/seq/model.js');
  const traits = name => { const p = FACTORY.find(x => x.name === name); return soundTraits(p, p.type); };
  assert.equal(traits('808 Kit').role, 'drums');
  assert.equal(traits('Saw Arp').self, 'chord', 'an arpeggiated sound wants a held chord');
  assert.equal(traits('Pocket Sequencer').self, 'note', 'a step-sequenced sound wants one held key');
  assert.equal(traits('Talk Box Bass').octave, -1, 'it sounds an octave below the key played');
  assert.ok(traits('Slow Swell Drone').slow && traits('Glass Harp').tail && !traits('Nylon Pluck').tail && traits('Glide Mono Lead').mono);
  for (const c of COLLECTIONS) for (const seed of [1, 2, 3]) {
    const sounds = c.sounds.map(s => FACTORY.find(p => p.name === s.name)).filter(Boolean).map(p => ({ name: p.name, type: p.type, patch: p }));
    const { song, notes, left } = starterSong({ title: c.title, sounds, seed });
    const where = `${c.title} (seed ${seed})`;
    assert.equal(song.tracks.length, Math.min(8, sounds.length), where);
    assert.equal(left.length, sounds.length - song.tracks.length);
    assert.equal(notes.length, song.tracks.length);
    assert.deepEqual(normalizeSong(song), song, `${where}: already clean`);
    assert.ok(song.chords && song.scale && song.song.length === 5, where);
    const inKey = n => SCALES[song.scale.type].includes(((n - song.scale.root) % 12 + 12) % 12);
    song.tracks.forEach((t, ti) => {
      assert.ok(t.patterns.A.steps.length, `${where}: ${t.name} has a part`);
      assert.ok(song.song.some(sec => sec.play[ti]), `${where}: ${t.name} plays somewhere`);
      assert.ok(t.inst?.patch, `${where}: ${t.name} has its sound`);
      if (t.role !== 'drums') for (const p of [t.patterns.A, t.patterns.B]) for (const s of p.steps) assert.ok(s.notes.every(inKey), `${where}: ${t.name} is in ${song.scale.type}`);
    });
    // No more than three sounds with the same job in a section (they take turns).
    for (const sec of song.song) for (const role of ['pad', 'chords', 'arp', 'lead', 'bass']) {
      assert.ok(song.tracks.filter((t, ti) => t.role === role && sec.play[ti]).length <= 4, `${where}: ${sec.name} isn't crowded with ${role}`);
    }
    assert.ok(song.tracks.filter(t => t.sidechain).length <= 1);
  }
  const same = seed => JSON.stringify(starterSong({ title: 'x', sounds: [{ name: 'Sub Bass', type: 'Bass', patch: FACTORY.find(p => p.name === 'Sub Bass') }], seed }).song);
  assert.equal(same(4), same(4), 'the same seed gives the same song');
}

{
  // The New song dialog's thinking (seq/newsong.js) and the demo song.
  const { GENRES, lineUp, soundFor, songRequest, songFromAnswer, ROLE_TYPES } = await import('../js/seq/newsong.js');
  const { starterSong } = await import('../js/seq/starter.js');
  const { demoSong } = await import('../js/seq/demo.js');
  const { FACTORY, COLLECTIONS, typeOf } = await import('../js/lab/sounds.js');
  const { ROLES, SCALES } = await import('../js/seq/model.js');
  const { STYLES } = await import('../js/seq/styles.js');
  const { renderSong } = await import('../js/seq/midifile.js');
  const sounds = FACTORY.map(p => ({ name: p.name, type: typeOf(p), patch: p, mine: false }));
  let seed = 7;
  const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const g of GENRES) {
    assert.ok(g.tracks.length >= 3 && g.tracks.every(r => ROLES[r]), `${g.name}: its tracks are roles`);
    assert.ok(g.mood.scales.every(t => SCALES[t]) && g.mood.bpm[0] <= g.mood.bpm[1], g.name);
    assert.ok(['four', 'boombap', 'half', ''].includes(g.mood.style) || STYLES.some(x => x.id === g.mood.style), `${g.name}: ${g.mood.style} is a drum style`);
    assert.ok(g.from.every(t => COLLECTIONS.some(c => c.title === t)), `${g.name}: its collections exist`);
    for (let k = 0; k < 4; k++) {
      const rows = lineUp(g, { sounds, collections: COLLECTIONS, rng });
      assert.equal(rows.length, g.tracks.length, `${g.name}: a sound for every track`);
      assert.ok(rows.every(r => ROLE_TYPES[r.role].includes(r.sound.type)), `${g.name}: each sound suits its role`);
      assert.equal(new Set(rows.map(r => r.sound.name)).size, rows.length, `${g.name}: no sound twice`);
      const { song } = starterSong({ title: g.name, mood: g.mood, seed: k + 1, sounds: rows.map(r => ({ name: r.sound.name, type: r.sound.type, patch: r.sound.patch, role: r.role })) });
      assert.equal(song.tracks.length, rows.length);
      assert.ok(song.bpm >= g.mood.bpm[0] && song.bpm <= g.mood.bpm[1], `${g.name}: its tempo`);
      assert.ok(song.tracks.every(t => t.patterns.A.steps.length), `${g.name}: every track has a part`);
      assert.deepEqual(normalizeSong(song), song);
    }
  }
  assert.equal(soundFor('bass', { sounds, rng }).type, 'Bass');
  const req = songRequest({ message: 'x', genre: GENRES[0], rows: lineUp(GENRES[0], { sounds, collections: COLLECTIONS, rng }), sounds });
  assert.ok(req.sounds.Bass.includes('Sub Bass') && req.plan.tracks.length === GENRES[0].tracks.length && req.plan.genre === 'House');

  // An answer from the AI, with things wrong in it: a sound that doesn't exist, a kit on a bass
  // track, a step past the pattern's end, a section naming a pattern that wasn't written, a track
  // with nothing in it.
  const step = (i, notes, len = 1) => ({ i, notes, vel: 100, gate: 60, len });
  const answer = {
    title: 'Paper Lanterns', summary: 'A test.', bpm: 300, swing: 55, key: 'Bb', scale: 'dorian', chords: 'Bbm | Eb | Ab | Bbm',
    tracks: [
      { name: 'Beat', role: 'drums', sound: '909 Kit', follow: 'fit', patterns: [{ name: 'A', length: 16, steps: [{ i: 0, notes: [36, 42], vels: [120, 60], vel: 120, gate: 30, len: 1 }, step(4, [38]), step(40, [36])] }] },
      { name: 'Low', role: 'bass', sound: '808 Kit', follow: 'move', patterns: [{ name: 'A', length: 16, steps: [step(0, [34], 2), step(8, [41])] }, { name: 'B', length: 32, steps: [step(0, [34], 4)] }] },
      { name: 'Nothing', role: 'pad', sound: 'Soft Pad', follow: 'fit', patterns: [{ name: 'A', length: 16, steps: [] }] },
      { name: 'Tune', role: 'lead', sound: 'No Such Sound', follow: 'none', patterns: [{ name: 'A', length: 64, steps: [step(0, [70], 4), step(8, [73], 4)] }] },
      { name: 'Deep', role: 'bass', sound: 'Talk Box Bass', follow: 'move', patterns: [{ name: 'A', length: 16, steps: [step(0, [34])] }] },
    ],
    sections: [{ name: 'Intro', bars: 4, plays: ['A', '-', 'A', '-', '-'] }, { name: 'Main', bars: 8, plays: ['A', 'B', 'A', 'A', 'A'] }, { name: 'Odd', bars: 99, plays: ['C', 'C', '-', 'B', '-'] }],
  };
  const made = songFromAnswer(answer, { sounds, rng });
  const t = made.song.tracks;
  assert.deepEqual(t.map(x => x.name), ['Beat', 'Low', 'Tune', 'Deep'], 'the track with nothing written is left out');
  assert.equal(made.song.bpm, 220);
  assert.deepEqual(made.song.scale, { root: 10, type: 'dorian' });
  assert.equal(made.song.chords, 'Bbm | Eb | Ab | Bbm');
  assert.equal(t[0].inst.name, '909 Kit');
  assert.equal(t[0].follow ?? null, null, 'drums never follow the chords');
  assert.deepEqual(t[0].patterns.A.steps.map(s => s.i), [0, 4], 'a step past the end is dropped');
  assert.deepEqual(t[0].patterns.A.steps[0].nv, { 42: 60 }, 'per-drum velocities are kept');
  assert.equal(typeOf(t[1].inst.patch), 'Bass', 'a kit on a bass track is replaced by a bass');
  assert.equal(t[1].follow, 'move');
  assert.ok(t[2].inst && typeOf(t[2].inst.patch) === 'Lead', 'an unknown sound is replaced by one of the right kind');
  assert.deepEqual(t[3].patterns.A.steps[0].notes, [46], 'a sound set an octave down is written an octave up, to sound as asked');
  assert.equal(made.notes.length, 3);
  assert.deepEqual(made.song.song.map(s => [s.name, s.bars, s.play]), [['Intro', 4, ['A', null, null, null]], ['Main', 8, ['A', 'B', 'A', 'A']]],
    'sections line up with the tracks that were kept, and one that plays nothing is dropped');
  assert.deepEqual(normalizeSong(made.song), made.song);
  assert.throws(() => songFromAnswer({ tracks: [] }, { sounds }));

  // Freeze: kept only on computer tracks, and only when on.
  {
    const f = normalizeSong({ ...demoSong(), tracks: demoSong().tracks.map((t, k) => ({ ...t, frozen: k < 2, ...(k === 1 ? { out: 'Some Synth' } : {}) })) });
    assert.equal(f.tracks[0].frozen, true, 'a frozen computer track stays frozen');
    assert.ok(!('frozen' in f.tracks[1]), 'a hardware track is never frozen');
    assert.ok(!('frozen' in f.tracks[2]), 'not stored when off');
  }
  // The demo songs: clean, every track has its sound and plays somewhere, pitched parts are in key
  // (a melody that doesn't follow the chords may borrow a note from them, like C# over A7).
  const { DEMOS } = await import('../js/seq/demo.js');
  const { parseChord } = await import('../js/seq/chords.js');
  assert.equal(demoSong().name, DEMOS[0].name, 'the first demo opens first');
  assert.equal(demoSong('warehouse').name, 'Warehouse', 'a demo by id');
  assert.equal(new Set(DEMOS.map(d => d.id)).size, DEMOS.length, 'demo ids are distinct');
  for (const d of DEMOS) {
    const demo = d.make();
    assert.deepEqual(normalizeSong(demo), demo, `${d.name} is already clean`);
    assert.ok(demo.tracks.length >= 4, `${d.name} has its tracks`);
    const chordPcs = new Set(demo.chords.split(/[|\s]+/).filter(Boolean).flatMap(c => parseChord(c)?.pcs || []));
    const inKey = (n, borrow) => SCALES[demo.scale.type].includes(((n - demo.scale.root) % 12 + 12) % 12) || borrow && chordPcs.has(n % 12);
    demo.tracks.forEach((x, ti) => {
      assert.ok(x.inst?.patch, `${d.name}: ${x.name} has its sound`);
      assert.ok(demo.song.some(sec => sec.play[ti]), `${d.name}: ${x.name} plays somewhere`);
      if (x.role !== 'drums') for (const p of Object.values(x.patterns)) for (const s of p.steps) assert.ok(s.notes.every(n => inKey(n, !x.follow)), `${d.name}: ${x.name} is in key`);
    });
    const played = renderSong(demo).tracks.map(x => x.notes.length);
    assert.ok(played.every(k => k > 10) && played.reduce((x, y) => x + y) > 400, `${d.name} plays (${played})`);
  }

}
// Switching sections: a pattern both play carries on where it was; the same section again starts
// from the top; a pattern joining mid-section (the Jam view's Loop) comes in step with the section.
{
  const two = () => {
    const song = newSong();
    song.tracks[0].patterns.A = { length: 32, steps: [{ i: 0, notes: [36], vel: 100, gate: 50, len: 1 }, { i: 16, notes: [38], vel: 100, gate: 50, len: 1 }] };
    song.song = [{ bars: 1, play: ['A'] }, { bars: 1, play: ['A'] }];
    return song;
  };
  const hits = r => r.notes.filter(n => n.at < 5900).map(n => [n.note, Math.round(n.at)]);
  assert.deepEqual(hits(run(two(), { ms: 7000, mode: 'song' })), [[36, 0], [38, 2000], [36, 4000]], 'a shared 2-bar pattern carries on over 1-bar sections');
  let t = 1000;
  const out = [];
  const song = two();
  const e = new Engine({ song: () => song, now: () => t, rng: () => 0, sink: { note: (ti, note, vel, at) => out.push([ti, note, Math.round(at - 1040)]) } });
  e.mode = 'song';
  e.loopSection = 0;
  e.play();
  for (; t < 6000; t += 25) e.pump();
  e.stop();
  assert.deepEqual(out.filter(x => x[2] < 5900).map(x => [x[1], x[2]]), [[36, 0], [36, 2000], [36, 4000]], 'a section repeating starts from its top');
  // follow(): a silent track gets a pattern a bar and a quarter into a 4-bar section.
  const s2 = newSong();
  s2.tracks.push(newTrack(1));
  s2.tracks[1].patterns.A = { length: 16, steps: [0, 4, 8, 12].map((i, k) => ({ i, notes: [60 + k], vel: 100, gate: 50, len: 1 })) };
  s2.song = [{ bars: 4, play: ['A', null] }];
  const o2 = [];
  t = 1000;
  const e2 = new Engine({ song: () => s2, now: () => t, rng: () => 0, sink: { note: (ti, note, vel, at) => o2.push([ti, note, Math.round(at - 1040)]) } });
  e2.mode = 'song';
  e2.play();
  for (; t < 3500; t += 25) e2.pump();
  e2.follow(1, 'A');
  for (; t < 6000; t += 25) e2.pump();
  e2.stop();
  const joined = o2.filter(x => x[0] === 1);
  assert.ok(joined.length >= 4);
  for (const [, note, at] of joined) assert.equal(note, 60 + Math.round((at % 2000) / 500), `in step with the section at ${at} ms`);
  assert.ok(e2.patternStart(0) === null, 'not playing');
}
// Shared versions and what changed between two versions (docs/sharing.md).
{
  const M = await import('../js/seq/model.js');
  const { songChanges } = await import('../js/seq/songdiff.js');
  const { demoSong } = await import('../js/seq/demo.js');
  const v = (n, at, label) => ({ n, at, ...(label ? { label } : {}) });
  const kept = M.normalizeSong({ ...demoSong(), id: 'abc123def456', shared: [v(1, 't1', 'first'), { n: 0, at: 'x' }, v(2, 't2')] });
  assert.equal(kept.id, 'abc123def456');
  assert.deepEqual(kept.shared, [v(1, 't1', 'first'), v(2, 't2')], 'bad entries dropped');
  assert.equal(M.sharedVersion(kept), 2);
  assert.ok(!('id' in M.normalizeSong(demoSong())), 'nothing added to songs never shared');
  assert.ok(!('id' in M.normalizeSong({ ...demoSong(), id: 'x/y' })), 'a bad id is dropped');
  assert.match(M.newSongId(), /^[0-9a-z]{12}$/);
  const C = (a, b) => M.compareShared({ shared: a }, { shared: b });
  assert.deepEqual(C([v(1, 'a')], [v(1, 'a'), v(2, 'b')]), { state: 'newer', common: 1 });
  assert.deepEqual(C([v(1, 'a'), v(2, 'b')], [v(1, 'a')]), { state: 'older', common: 1 });
  assert.deepEqual(C([v(1, 'a'), v(2, 'b')], [v(1, 'a'), v(2, 'b')]), { state: 'same', common: 2 });
  assert.deepEqual(C([v(1, 'a'), v(2, 'b')], [v(1, 'a'), v(2, 'c')]), { state: 'both', common: 1 });
  assert.deepEqual(C([], [v(1, 'a')]), { state: 'newer', common: 0 });
  assert.deepEqual(C([v(4, 'd'), v(5, 'e')], [v(5, 'e'), v(6, 'f')]), { state: 'newer', common: 5 }, 'capped lists line up');
  const a = M.normalizeSong(demoSong()), b = JSON.parse(JSON.stringify(a));
  assert.equal(songChanges(a, b).count, 0, 'no changes');
  b.bpm = 120; b.tracks[1].name = 'Sub'; b.tracks[1].vol = 90; b.tracks[0].patterns.A.steps = [];
  b.song[2].bars = a.song[2].bars + 1; b.song[0].play[1] = 'B' in b.tracks[1].patterns ? 'B' : null;
  b.tracks.splice(3, 1); b.song.forEach(s => s.play.splice(3, 1));
  b.song.push({ bars: 2, play: b.tracks.map(() => 'A') });
  const ch = songChanges(a, b), flat = JSON.stringify(ch);
  assert.ok(ch.song.includes(`tempo ${a.bpm} → 120 BPM`), flat);
  assert.ok(ch.tracks.some(t => t.name === 'Sub' && t.changes.includes('renamed from “Bass”') && t.changes.includes(`level ${a.tracks[1].vol} → 90`)), flat);
  assert.ok(ch.tracks.some(t => t.name === a.tracks[0].name && t.changes.includes('pattern A changed')), flat);
  assert.ok(ch.tracks.some(t => t.name === a.tracks[3].name && t.changes[0] === 'removed'), 'a removed track: ' + flat);
  assert.ok(ch.sections.some(s => s.changes.includes(`${a.song[2].bars} → ${a.song[2].bars + 1} bars`)), flat);
  assert.ok(ch.sections.some(s => s.changes[0] === 'added, 2 bars'), flat);
  assert.ok(!flat.includes('gone'), 'a removed track is said once');
  const { changeSummary } = await import('../js/seq/songdiff.js');
  assert.match(changeSummary(ch), new RegExp(`^tempo ${a.bpm} → 120 BPM; .+; \\d+ more$`));
  assert.equal(changeSummary(songChanges(a, a)), 'no changes');
  // Your own versions (seq/versions.js): no repeats, a save outranks working, working goes first when full.
  const V = await import('../js/seq/versions.js');
  const e = (doc, why) => ({ at: doc, why, name: 'x', doc });
  let list = V.withVersion([], e('1', 'working'));
  list = V.withVersion(list, e('1', 'saved'));
  assert.deepEqual(list.map(x => x.why), ['saved'], 'the same song isn\'t kept twice; the save is said');
  list = V.withVersion(list, e('1', 'working'));
  assert.equal(list[0].why, 'saved', 'a later working copy of it says no more');
  for (let i = 2; i <= 6; i++) list = V.withVersion(list, e(String(i), i % 2 ? 'saved' : 'working'), 4);
  assert.deepEqual(list.map(x => x.doc), ['1', '3', '5', '6'], 'over the limit, working copies go first');
  assert.equal(V.versionTitle({ why: 'shared', n: 2, label: 'faster' }), 'Shared as version 2 “faster”');
}
// A box cropped and moved on the timeline (section clip): heard only in [from, to), its pattern's
// passes starting at shift, notes cut at the box's end; cleaned on load, kept aligned with tracks.
{
  const M = await import('../js/seq/model.js');
  const song = newSong();
  song.swing = 50;
  const t = song.tracks[0];
  t.patterns.A.length = 16;
  putStep(t.patterns.A, 0, { notes: [36] });
  putStep(t.patterns.A, 8, { notes: [38], len: 8, gate: 100 });
  song.song = [{ bars: 4, play: ['A'], clip: [{ from: 384, to: 1104, shift: 96 }] }];
  const r = renderSong(song);
  assert.deepEqual(r.tracks[0].notes.map(n => [n.tick, n.note]), [[480, 36], [672, 38], [864, 36], [1056, 38]], 'heard inside the box, passes from the shift');
  assert.ok(r.tracks[0].notes.at(-1).dur <= 48, 'the last note ends at the box');
  const back = normalizeSong(JSON.parse(JSON.stringify(song)));
  assert.deepEqual(back.song[0].clip, [{ from: 384, to: 1104, shift: 96 }]);
  M.setClip(back, 0, 0, { from: 0, to: 1536, shift: 0 });
  assert.equal(back.song[0].clip, undefined, 'the whole section again: no clip');
  M.setClip(back, 0, 0, { from: 0, to: 768, shift: 0 });
  addTrack(back);
  assert.deepEqual(back.song[0].clip, [{ from: 0, to: 768, shift: 0 }, null]);
  M.removeTrack(back, 0);
  assert.equal(back.song[0].clip, undefined);
}
// The channel strip: flat is absent, values held to their ranges, kept through a song's round trip.
{
  assert.equal(cleanStrip({ hp: 20, low: 0, mid: 0, high: 0, comp: 0, midHz: 300 }), null);
  assert.deepEqual(cleanStrip({ hp: 9999, low: -40, mid: 3, high: 2, comp: 2 }), { hp: 500, low: -12, mid: 3, midHz: 1000, high: 2, comp: 1 });
  const sg = normalizeSong({ tracks: [{ name: 'A', strip: { low: 3, comp: 0.4 } }, { name: 'B', strip: { low: 0 } }] });
  assert.deepEqual(sg.tracks[0].strip, { hp: 20, low: 3, mid: 0, midHz: 1000, high: 0, comp: 0.4 });
  assert.equal(sg.tracks[1].strip, null);
  assert.equal(stripFilters({ hp: 20, low: 0, mid: 0, midHz: 1000, high: 0 })[0][1], 0); // high-pass off = 0 Hz
  // Squeeze's make-up correction: 0 = none; at full, threshold −40 dB and 6:1 give +20 dB to take back.
  assert.equal(squeeze(0).makeup, 1);
  assert.ok(Math.abs(20 * Math.log10(squeeze(1).makeup) + 0.6 * 40 * (1 - 1 / 6)) < 1e-9);
  // Automation targets: sends for computer sounds, CC for hardware, pan for both.
  assert.ok(autoTargetOk({ out: COMPUTER }, 'reverb') && !autoTargetOk({ out: 'XL' }, 'reverb'));
  assert.ok(autoTargetOk({ out: 'XL' }, 'cc') && !autoTargetOk({ out: COMPUTER }, 'cc'));
  assert.ok(autoTargetOk({ out: 'XL' }, 'pan') && autoTargetOk({ out: COMPUTER }, 'pan'));
  assert.deepEqual(['level', 'filter', 'pan', 'reverb', 'cc'].map(t => autoCC({ target: t, cc: 20 })), [7, 74, 10, null, 20]);
  assert.deepEqual(normalizeSong({ tracks: [{ name: 'A' }], auto: [{ ti: 0, target: 'pan', points: [{ at: 0, v: 0.2 }] }] }).auto[0].target, 'pan');
}
// Balance…: levels proposed against the drums by role; volForGain undoes trackGain.
{
  for (const v of [0, 10, 64, 100, 113, 127]) assert.equal(volForGain(trackGain({ vol: v })), v);
  const sg = normalizeSong({ tracks: [{ name: 'D', role: 'drums' }, { name: 'B', role: 'bass' }, { name: 'P', role: 'pad' }, { name: 'H', role: 'drums' }],
    song: [{ bars: 4 }, { bars: 4 }] });
  const bar = 4 * 96;
  // Section 2 has three tracks playing, section 1 one.
  assert.equal(fullestSection(sg, [[{ tick: 0 }, { tick: 5 * bar }], [{ tick: 4 * bar }], [{ tick: 6 * bar }], []]), 1);
  // Measured where the offsets want them except the bass (6 dB low): only the bass moves.
  const { rows } = proposeLevels(sg, [{ ti: 0, lufs: -14 }, { ti: 1, lufs: -21 }, { ti: 2, lufs: -22 }, { ti: 3, lufs: -18 }, { ti: 9, lufs: -Infinity }]);
  const by = Object.fromEntries(rows.map(r => [r.ti, r]));
  assert.equal(rows.length, 4);
  assert.ok([0, 2, 3].every(ti => by[ti].to === by[ti].from), 'the others stay');
  assert.ok(Math.abs(by[1].dB - 6) < 0.3, `bass ${by[1].dB}`);
  // Everything 10 dB quiet but in balance: nothing moves (the median keeps the level).
  assert.ok(proposeLevels(sg, [{ ti: 0, lufs: -24 }, { ti: 1, lufs: -25 }, { ti: 2, lufs: -32 }]).rows.every(r => r.dB === 0));
}
// Steps ⇄ Note pool keeps the notes: a pool from a pattern's notes; written back into empty steps.
{
  const t = newTrack('Keys');
  t.patterns.A.steps = [{ i: 0, notes: [67], vel: 100, gate: 100, len: 1 }, { i: 4, notes: [60, 64], vel: 100, gate: 100, len: 1 }, { i: 8, notes: [67], vel: 100, gate: 100, len: 1 }];
  assert.deepEqual(poolFromPattern(t.patterns.A), [60, 64, 67]);
  t.pool.notes = [60, 64, 67]; t.pool.order = 'down';
  t.patterns.B.steps = [{ i: 0, notes: [], vel: 100, gate: 100, len: 1 }, { i: 2, notes: [], vel: 100, gate: 100, len: 1 }, { i: 4, notes: [], vel: 100, gate: 100, len: 1 }, { i: 6, notes: [], vel: 100, gate: 100, len: 1 }];
  assert.equal(writePool(t), 4, 'only the empty steps');
  assert.deepEqual(t.patterns.B.steps.map(s => s.notes[0]), [67, 64, 60, 67]);
  assert.deepEqual(t.patterns.A.steps[1].notes, [60, 64], 'written notes stay');
  assert.deepEqual(newTrack('Pad').pool.notes, [], 'a new pool starts empty');
  const old = normalizeSong({ tracks: [{ mode: 'steps', pool: { notes: [48, 51, 55] } }, { mode: 'pool', pool: { notes: [48, 51, 55] } }] });
  assert.deepEqual(old.tracks.map(x => x.pool.notes), [[], [48, 51, 55]], 'the old default goes from Steps tracks only');
}
// Chords: finding them in notes, suggestions, and 'keep' tracks following a changed progression.
{
  const C = await import('../js/seq/chords.js'), T = await import('../js/seq/chordtools.js'), { renderSong } = await import('../js/seq/midifile.js');
  const st = (i, notes, len = 16) => ({ i, notes, vel: 100, gate: 100, len });
  const song = normalizeSong({ bpm: 120, scale: { root: 0, type: 'major' }, tracks: [
    { name: 'Keys', role: 'chords', patterns: { A: { length: 64, steps: [st(0, [60, 64, 67]), st(16, [59, 62, 67]), st(32, [60, 64, 69]), st(48, [60, 65, 69])] } } },
    { name: 'Bass', role: 'bass', patterns: { A: { length: 64, steps: [st(0, [36], 8), st(8, [43], 8), st(16, [43]), st(32, [45]), st(48, [41])] } } },
  ], song: [{ bars: 8, play: ['A', 'A'] }] });
  const found = T.findSongChords(song);
  assert.equal(found.text, 'C | G | Am | F', 'the chords a part and its bass outline');
  assert.equal(found.period, 4);
  assert.ok(found.sure > 0.6, `sure ${found.sure}`);
  // A melody's passing notes stay with their chord; chord tones go to the same tone of the new chord.
  const am = C.parseChord('Am'), f = C.parseChord('F'), g7 = C.parseChord('G7');
  assert.deepEqual([57, 60, 64, 62, 69].map(n => C.rechord(n, am, f, { root: 9, type: 'minor' })), [53, 57, 60, 59, 65]);
  assert.equal(C.rechord(65, g7, C.parseChord('C')), 67, 'a seventh the new chord lacks goes to its nearest tone');
  assert.equal(C.rechord(64, C.parseChord('C'), C.parseChord('C')), 64, 'same chord, same note');
  // 'keep': written over C | G, played over Am | F.
  song.written = 'C | G | Am | F'; song.chords = 'Am | F | C | G'; song.tracks[0].follow = 'keep';
  const heard = renderSong(song).tracks[0].notes.filter(n => n.tick < 4 * 384).map(n => n.note);
  assert.deepEqual(heard.slice(0, 3).sort((a, b) => a - b), [57, 60, 64], 'C E G over C, played over Am');
  assert.equal(normalizeSong(JSON.parse(JSON.stringify(song))).written, 'C | G | Am | F');
  // Suggestions: different, in the key, made of real chords; ranked by fit to what's written.
  const sug = C.suggestProgressions({ root: 9, type: 'minor' }, { count: 8, seed: 5 });
  assert.equal(new Set(sug.map(p => p.text)).size, 8);
  assert.ok(sug.every(p => !C.parseProgression(p.text).errors.length && p.feel));
  song.written = undefined; song.chords = ''; song.tracks[0].follow = null;
  const ranked = T.rankByFit(song, [{ text: 'Dm | E | F | Bb' }, { text: 'C | G | Am | F' }, { text: 'Am | F | C | G' }]);
  assert.equal(ranked[0].text, 'C | G | Am | F', 'what the parts outline fits best');
}
{
  const { lightRate } = await import('../js/core/audioout.js');
  assert.deepEqual([44100, 48000, 88200, 96000, 192000].map(lightRate), [22050, 24000, 22050, 24000, 24000], 'Light mode: an even part of the output\'s rate');
}
// ---- the audio clock (core/audioclock.js): a clock that jumps by a buffer still places notes evenly ----
{
  const { SteadyClock } = await import('../js/core/audioclock.js');
  const BUF = 23, clock = (ms, lost = 0) => Math.floor(ms / BUF) * BUF - lost; // currentTime, in jumps
  const c = new SteadyClock(), line = [], old = [];
  for (let ms = 0; ms < 6000; ms += 25) {
    c.sample(clock(ms), ms, BUF * 2 + 10);
    if (ms > 500) { line.push(c.at(ms + 100) - ms); old.push(clock(ms) - ms); }
  }
  const range = a => Math.max(...a) - Math.min(...a);
  assert.ok(range(old) > 20, 'placed from currentTime, notes move by nearly a buffer');
  assert.ok(range(line) <= 3, `on the line they don't (${range(line)} ms)`);
  // The sound slept (or broke up) for 2 s: the old line is dropped at once, not kept for a while.
  c.sample(clock(6025, 2000), 6025, BUF * 2 + 10);
  assert.ok(c.at(6125) <= clock(6025, 2000) + 100 + BUF, 'after a sleep, notes aren\'t late by its length');
}
console.log('ok — sequencer model and engine');

// The track the keyboard plays when a song opens: keys, never the drums, and one this computer plays first.
{
  const { playTrack, COMPUTER } = await import('../js/seq/model.js');
  const at = (...roles) => playTrack({ tracks: roles.map(([role, out = COMPUTER]) => ({ name: role, role, out, mode: 'steps' })) });
  const got = [at(['drums'], ['bass'], ['chords'], ['lead']), at(['drums'], ['bass']), at(['drums']), at(['chords', 'SOUND'], ['drums'], ['lead'])];
  if (got.join() !== '2,1,0,2') throw new Error(`playTrack: ${got}`);
  console.log('ok — a song opens with the keyboard on a keys track');
}

// An empty song on a sound from Sounds, and Use in song's new track.
{
  const { isBlank, normalizeSong } = await import('../js/seq/model.js');
  const { songWithSound, addSoundTrack } = await import('../js/seq/putclip.js');
  const { FACTORY } = await import('../js/lab/sounds.js'), { demoSong } = await import('../js/seq/demo.js');
  const sound = name => ({ name, patch: FACTORY.find(p => p.name === name) });
  const song = normalizeSong(songWithSound(sound('Grand Piano')));
  assert.ok(isBlank(song) && song.tracks.length === 1 && song.tracks[0].inst.name === 'Grand Piano' && song.tracks[0].role === 'chords', 'an empty song on the Grand Piano');
  assert.equal(addSoundTrack(song, sound('Drum Kit')).role, 'drums', 'a kit makes a drum track');
  assert.ok(song.song.every(x => x.play.length === 2) && isBlank(song), 'still empty');
  assert.ok(!isBlank(normalizeSong(demoSong())), 'the demo isn\'t');
  console.log('ok — an empty song starts on the sound from Sounds');
}
