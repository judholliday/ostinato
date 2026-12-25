// Offline checks for the Jam's loop logic (js/jam/model.js), old jams as songs and loops on a song: node tools/jamtest.mjs (also run by selftest.mjs)
import assert from 'node:assert/strict';
import * as J from '../js/jam/model.js';

const { BAR, TPB, STEP } = J;
const snd = name => ({ kind: 'lab', name, patch: { name } });

// fitTempo: one answer between 75 and 150 for any length.
{
  assert.deepEqual(J.fitTempo(2000), { bpm: 120, beats: 4 });
  assert.deepEqual(J.fitTempo(8000), { bpm: 120, beats: 16 });
  assert.deepEqual(J.fitTempo(500), { bpm: 120, beats: 1 });
  for (let ms = 400; ms < 60000; ms += 137) { const { bpm } = J.fitTempo(ms); assert.ok(bpm >= 75 && bpm < 150.05, `${ms} ms → ${bpm}`); }
}
// barSpan: whole bars from the nearest bar lines; a late or early press still gives the bars meant.
{
  assert.deepEqual(J.barSpan(BAR * 4 + 5, BAR * 6 + 40), { start: BAR * 4, length: BAR * 2 }); // pressed late
  assert.deepEqual(J.barSpan(BAR * 4 - 10, BAR * 6 - 30), { start: BAR * 4, length: BAR * 2 }); // first note and press early
  assert.deepEqual(J.barSpan(BAR * 4, BAR * 4 + 20), { start: BAR * 4, length: BAR }); // at least a bar
  assert.equal(J.barSpan(0, BAR * 100).length, J.MAX_BARS * BAR);
}
// makeLoop: positions, timing help, pickups, the loop point, held notes.
{
  const played = [{ t: BAR * 4 + 3, off: BAR * 4 + 90, note: 60, vel: 100 }, { t: BAR * 4 + STEP * 4 + 11, off: BAR * 4 + STEP * 5, note: 64, vel: 80 },
    { t: BAR * 5 - 4, off: null, note: 67, vel: 90 }];
  const span = { start: BAR * 4, length: BAR, press: BAR * 5 + 30 };
  const q = J.makeLoop(played, { ...span, quantize: true });
  assert.deepEqual(q.notes.map(n => [n.pos, n.note]), [[0, 60], [0, 67], [STEP * 4 + 11, 64]], 'near notes snap, far ones stay, the early one lands on the one');
  assert.equal(q.offset, 0);
  const raw = J.makeLoop(played, { ...span, quantize: false });
  assert.deepEqual(raw.notes.map(n => n.pos), [3, STEP * 4 + 11, BAR - 4], 'unquantized: as played');
  assert.equal(raw.notes[2].len, 34, 'a held note ends at the press');
  // A pickup before the bar wraps to the end; notes after the loop are left out.
  const p = J.makeLoop([{ t: BAR * 2 - 48, off: BAR * 2, note: 55, vel: 100 }, { t: BAR * 2, off: BAR * 2 + 24, note: 60, vel: 100 }, { t: BAR * 3 + 50, off: BAR * 3 + 60, note: 62, vel: 100 }],
    { start: BAR * 2, length: BAR });
  assert.deepEqual(p.notes.map(n => [n.pos, n.note]), [[0, 60], [BAR - 48, 55]]);
  // The same key twice on one spot is one note; nothing playable gives null.
  assert.equal(J.makeLoop([{ t: 1, off: 20, note: 60, vel: 100 }, { t: 2, off: 20, note: 60, vel: 90 }], { start: 0, length: BAR, quantize: true }).notes.length, 1);
  assert.equal(J.makeLoop([], { start: 0, length: BAR }), null);
  // A loop that starts on bar 5 of a clock keeps its place against a 2-bar loop: offset.
  assert.equal(J.makeLoop([{ t: BAR * 5, off: BAR * 5 + 10, note: 60, vel: 100 }], { start: BAR * 5, length: BAR * 2 }).offset, BAR);
}
// New loops sit within the longest: same length and place, blanks kept, wrapping past the loop point.
{
  const ref = { offset: 0, length: BAR * 4, notes: [] };
  const mk = (ts, press, r = ref) => { const played = ts.map(t => ({ t, off: t + 20, note: 60, vel: 100 })); const span = J.fitSpan(played[0].t, press, r); return [span, J.makeLoop(played, { ...span, press, quantize: true })]; };
  // Played over bars 3 and 4 of the long loop (clock bars 11–12), pressed a little late: 4 bars, first two blank.
  let [span, loop] = mk([BAR * 10 + 2, BAR * 10 + 96, BAR * 11 + 192], BAR * 12 + 30);
  assert.deepEqual([span.start, span.length], [BAR * 8, BAR * 4]);
  assert.deepEqual([loop.length, loop.offset, loop.notes.map(n => n.pos)], [BAR * 4, 0, [BAR * 2, BAR * 2 + 96, BAR * 3 + 192]]);
  // Started in bar 4 and carried on through bar 1 of the next pass: the end comes round to the start.
  [span, loop] = mk([BAR * 11, BAR * 11 + 96, BAR * 12 + 48, BAR * 12 + 300], BAR * 13);
  assert.deepEqual([loop.length, loop.notes.map(n => n.pos)], [BAR * 4, [48, 300, BAR * 3, BAR * 3 + 96]]);
  // Played for six bars: twice the longest, starting where the longest starts.
  [span, loop] = mk([BAR * 9, BAR * 14 + 96], BAR * 15);
  assert.deepEqual([span.start, loop.length, loop.notes.map(n => n.pos)], [BAR * 8, BAR * 8, [BAR, BAR * 6 + 96]]);
  // The longest loop was itself made on bar 2 of the clock: new loops follow its start, not the clock's.
  [span, loop] = mk([BAR * 3], BAR * 4, { offset: BAR, length: BAR * 2, notes: [] });
  assert.deepEqual([span.start, loop.offset, loop.notes[0].pos], [BAR * 3, BAR, 0]);
  // Notes after the press aren't in it; a longest loop that isn't whole bars doesn't count.
  [span, loop] = mk([BAR * 8, BAR * 9 + 200], BAR * 9);
  assert.deepEqual(loop.notes.map(n => n.pos), [0]);
  assert.equal(J.fitSpan(0, BAR, { offset: 0, length: 192 }), null);
  assert.equal(J.fitSpan(0, BAR, null), null);
  const jam = J.cleanJam({ layers: [{ sound: snd('a'), loops: [{ length: BAR, notes: [{ pos: 0, note: 1 }] }] }, { sound: snd('b'), loops: [{ length: BAR * 4, notes: [{ pos: 0, note: 1 }] }] }] });
  assert.equal(J.longestLoop(jam).length, BAR * 4);
  assert.equal(jam.fit, 'longest');
  assert.equal(J.cleanJam({ fit: 'played' }).fit, 'played');
}
// Found Nov 2026 (the user's "it didn't capture one of the notes and the rhythm got messed up"):
{
  // Loop pressed part-way through a bar: notes after the last bar line are still in the loop.
  for (const quantize of [true, false]) {
    const played = [BAR * 8, BAR * 8 + 96, BAR * 8 + 192, BAR * 9, BAR * 9 + 96].map((t, i) => ({ t, off: t + 20, note: 60 + i, vel: 100 }));
    const press = BAR * 9 + 130, loop = J.makeLoop(played, { ...J.fitSpan(played[0].t, press, { offset: 0, length: BAR * 4 }), press, quantize });
    assert.deepEqual(loop.notes.map(n => n.pos), [0, 96, 192, BAR, BAR + 96], `every note kept (timing help ${quantize})`);
  }
  // A first loop: the key played together with the press is the next pass, not a note on the one or a flam at the end.
  for (const quantize of [true, false]) {
    const played = [0, 96, 192, 288, 380].map((t, i) => ({ t, off: i === 4 ? null : t + 20, note: [60, 64, 67, 64, 62][i], vel: 100 }));
    assert.deepEqual(J.makeLoop(played, { start: 0, length: BAR, press: BAR, quantize, tail: 12 }).notes.map(n => [n.pos, n.note]), [[0, 60], [96, 64], [192, 67], [288, 64]]);
  }
  // …while a real note a sixteenth before the loop point stays.
  assert.equal(J.makeLoop([{ t: 0, off: 9, note: 36, vel: 100 }, { t: BAR - 24, off: BAR - 10, note: 36, vel: 100 }], { start: 0, length: BAR, press: BAR, tail: 12 }).notes.length, 2);
  // A first loop pressed late or early: the notes say where it ends.
  const beats = [0, 500, 1000, 1250, 1500];
  assert.ok(Math.abs(J.fitFirst(beats, 2090) - 2000) < 8, `late press: ${J.fitFirst(beats, 2090)}`);
  assert.ok(Math.abs(J.fitFirst(beats, 1925) - 2000) < 8, `early press: ${J.fitFirst(beats, 1925)}`);
  assert.ok(Math.abs(J.fitFirst(beats, 2000) - 2000) < 1);
  assert.equal(J.fitFirst([0, 700], 2090), 2090, 'two notes say too little');
  // Slightly loose playing still finds it.
  assert.ok(Math.abs(J.fitFirst([0, 512, 990, 1262, 1495, 1760], 2070) - 2000) < 25);
  // Notes played freely: whatever grid is found by chance, the loop stays close to what the press
  // gave (a phrase mustn't lose its end), over many random phrases.
  let seed = 5, big = 0;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 600; k++) {
    const ms = 1500 + rnd() * 3000, n = 5 + Math.floor(rnd() * 8);
    const t = [0, ...Array.from({ length: n - 1 }, () => rnd() * ms * 0.95)].sort((x, y) => x - y);
    if (Math.abs(J.fitFirst(t, ms) / ms - 1) > 0.085) big++;
  }
  assert.ok(big <= 18, `free playing: ${big} of 600 random phrases had their length moved by more than 8.5%`);
  // The first note is the one: a loop made from the fitted length has it at position 0.
  {
    const hits = [0, 262, 508, 741, 1010, 1255, 1493, 1760], press = 2075, dur = J.fitFirst(hits, press), per = dur / BAR;
    const loop = J.makeLoop(hits.map(t => ({ t: t / per, off: t / per + 10, note: 36, vel: 100 })), { start: 0, length: BAR, press: press / per, quantize: true, tail: 12 });
    assert.equal(loop.notes[0].pos, 0);
    assert.equal(loop.notes[0].raw, 0);
    assert.ok(Math.abs(dur - 2010) < 25, `its length: ${dur}`);
  }
  // Loop pressed straight after the last hit, an eighth before the bar line: still one bar.
  const eighths = [0, 250, 500, 750, 1000, 1250, 1500, 1750];
  assert.ok(Math.abs(J.fitFirst(eighths, 1760) - 2000) < 12, `pressed an eighth early: ${J.fitFirst(eighths, 1760)}`);
  // Four kicks could be many things: with so few notes the press is believed (to 6%).
  assert.ok(Math.abs(J.fitFirst([0, 500, 1000, 1500], 1760) - 1760) < 110);
  // Swung eighths (triplet feel) aren't pulled onto sixteenths or to another tempo.
  const swung = [0, 333, 500, 833, 1000, 1333, 1500, 1833];
  assert.ok(Math.abs(J.fitFirst(swung, 2030) - 2000) < 12, `swing: ${J.fitFirst(swung, 2030)}`);
}
// Only the phrase just played is looped (the user's 16-bar loop with the phrase at the end).
{
  const at = ts => ts.map(t => ({ t, off: t + 40, note: 60, vel: 100 }));
  const ref = { offset: 0, length: BAR * 4 };
  const loopOf = (ts, press) => { const played = J.phrase(at(ts), press, ref.length); return J.makeLoop(played, { ...J.fitSpan(played[0].t, press, ref), press, quantize: true }); };
  // A key tried in bar 3, a phrase over bars 13–16: four bars, the phrase where it was played, no stray note.
  let loop = loopOf([BAR * 2 + 50, BAR * 12, BAR * 13, BAR * 14 + 96, BAR * 15 + 192], BAR * 16 + 20);
  assert.deepEqual([loop.length / BAR, loop.notes.map(n => n.pos)], [4, [0, BAR, BAR * 2 + 96, BAR * 3 + 192]]);
  // A rest of two bars inside the last pass is still one phrase.
  loop = loopOf([BAR * 12, BAR * 15], BAR * 16);
  assert.equal(loop.notes.length, 2);
  // Six bars played without a break: eight bars.
  loop = loopOf([10, 11, 12, 13, 14, 15].map(b => BAR * b + 96), BAR * 16);
  assert.deepEqual([loop.length / BAR, loop.notes.length], [8, 6]);
  // …but a break of a bar or more before the last pass ends the phrase there.
  loop = loopOf([BAR * 9, BAR * 10, BAR * 12 + 96, BAR * 14], BAR * 16);
  assert.deepEqual([loop.length / BAR, loop.notes.length], [4, 2]);
  // A note held across the edge of the window joins what came before it.
  assert.equal(J.phrase([{ t: BAR * 10, off: BAR * 12 + 200, note: 1, vel: 1 }, { t: BAR * 12 + 300, off: null, note: 2, vel: 1 }], BAR * 16, BAR * 4).length, 2);
  assert.equal(J.phrase(at([5]), BAR * 40, BAR * 4).length, 1, 'something old is better than nothing');
}
// Timing per loop: what was played is kept, and how tightly it sits on the grid can be changed and changed back.
{
  const played = [3, 34, 96 + 11, 192 - 5, 288 + 2, BAR - 3].map((t, i) => ({ t, off: t + 20, note: 60 + i, vel: 100 }));
  const loop = J.makeLoop(played, { start: 0, length: BAR, quantize: true });
  assert.deepEqual(loop.q, { mode: 'light', grid: 24 });
  const at = () => Object.fromEntries(loop.notes.map(n => [n.note, n.pos]));
  assert.deepEqual(at(), { 60: 0, 61: 34, 62: 107, 63: 192, 64: 288, 65: 0 }, 'light: near ones snap (the last onto the one)');
  J.requantize(loop, { mode: 'tight', grid: 24 });
  assert.deepEqual(at(), { 60: 0, 61: 24, 62: 96, 63: 192, 64: 288, 65: 0 }, 'tight: every note');
  J.requantize(loop, { mode: 'tight', grid: 48 });
  assert.deepEqual(at(), { 60: 0, 61: 48, 62: 96, 63: 192, 64: 288, 65: 0 }, 'eighths');
  J.requantize(loop, { mode: 'off', grid: 24 });
  assert.deepEqual(at(), { 60: 3, 61: 34, 62: 107, 63: 187, 64: 290, 65: BAR - 3 }, 'and back to exactly as played');
  // Two hits of one key that tight timing puts on one spot: one sounds, both come back when loosened.
  const roll = J.makeLoop([0, 9, 24].map(t => ({ t, off: t + 5, note: 38, vel: 100 })), { start: 0, length: BAR, quantize: { mode: 'tight', grid: 24 } });
  assert.deepEqual([roll.notes.length, J.notesBetween(roll, 0, BAR).map(n => n.tick)], [3, [0, 24]]);
  J.requantize(roll, { mode: 'off' });
  assert.deepEqual(J.notesBetween(roll, 0, BAR).map(n => n.tick), [0, 9, 24]);
  // Triplets survive light timing, and sit exactly on a triplet grid.
  const trip = J.makeLoop([0, 32, 64, 96].map(t => ({ t, off: t + 20, note: 60, vel: 100 })), { start: 0, length: BAR, quantize: true });
  assert.deepEqual(trip.notes.map(n => n.pos), [0, 32, 64, 96]);
  // (Loosely played triplets can still be pulled to a sixteenth by light timing; the triplet grid puts them right.)
  const loose = J.makeLoop([0, 32, 64, 96].map(t => ({ t: t + 3, off: t + 20, note: 60, vel: 100 })), { start: 0, length: BAR, quantize: true });
  assert.deepEqual(J.requantize(loose, { mode: 'tight', grid: 32 }).notes.map(n => n.pos), [0, 32, 64, 96]);
  // Saved and opened: the same loop, still adjustable. A loop from before this has no raw and starts from where it is.
  const back = J.cleanJam({ layers: [{ sound: snd('a'), loops: [JSON.parse(JSON.stringify(loop))] }] }).layers[0].loops[0];
  assert.deepEqual(back, loop);
  const old = { offset: 0, length: BAR, notes: [{ pos: 5, len: 9, note: 60, vel: 100 }] };
  assert.deepEqual(J.requantize(old, { mode: 'tight' }).notes[0], { pos: 0, raw: 5, len: 9, note: 60, vel: 100 });
  assert.deepEqual(J.cleanQ({ mode: 'x', grid: 7 }), { mode: 'off', grid: 24 });
}
// notesBetween: each pass once, at offset + pos + k·length.
{
  const loop = { offset: BAR, length: BAR * 2, notes: [{ pos: 0, len: 24, note: 60, vel: 100 }, { pos: BAR + 48, len: 24, note: 62, vel: 100 }] };
  assert.deepEqual(J.notesBetween(loop, 0, BAR * 4).map(n => [n.tick, n.note]), [[48, 62], [BAR, 60], [BAR * 2 + 48, 62], [BAR * 3, 60]]);
  assert.deepEqual(J.notesBetween(loop, BAR, BAR).length, 0);
  let n = 0;
  for (let t = 0; t < BAR * 8; t += 37) n += J.notesBetween(loop, t, Math.min(BAR * 8, t + 37)).length;
  assert.equal(n, 8, 'no note twice or missed across pumps');
  assert.equal(J.loopPhase(loop, BAR * 2), 0.5);
  assert.equal(J.loopBars(loop), '2 bars');
  assert.equal(J.loopBars({ length: TPB * 2 }), '2 beats');
}
// Jams: cleaning, layers, moments.
{
  const jam = J.cleanJam({ name: 'T', bpm: 97.26, layers: [{ name: 'A', sound: snd('a'), loops: [{ offset: 5, length: BAR, notes: [{ pos: 0, len: 9999, note: 60, vel: 300 }, { pos: BAR, note: 61 }] }, { length: 0 }] },
    { name: 'gone', sound: null }, { sound: snd('c') }], moments: [{ layers: [{ loops: [] }, {}, { loops: [{ length: BAR, notes: [{ pos: 1, note: 40 }] }], muted: 1 }] }] });
  assert.equal(jam.bpm, 97.3);
  assert.equal(jam.quantize, true);
  assert.deepEqual(jam.layers.map(l => l.name), ['A', 'c']);
  assert.deepEqual(jam.layers[0].loops, [{ offset: 5, length: BAR, notes: [{ pos: 0, len: BAR, note: 60, vel: 127 }] }]);
  assert.equal(jam.moments[0].layers.length, 2, 'moments follow the layers kept');
  assert.equal(jam.moments[0].layers[1].loops[0].notes[0].note, 40);
  assert.equal(J.cleanJam(null).layers.length, 0);

  assert.equal(J.momentIndex(jam), -1);
  jam.moments.push(J.snapshot(jam));
  assert.equal(J.momentIndex(jam), 1);
  J.applyMoment(jam, jam.moments[0]);
  assert.equal(jam.layers[0].loops.length, 0);
  assert.equal(jam.layers[1].muted, true);
  assert.equal(J.momentIndex(jam), 0);
  jam.layers[1].loops[0].notes[0].note = 41;
  assert.equal(jam.moments[0].layers[1].loops[0].notes[0].note, 40, 'a moment is a copy');
  J.addLayer(jam, 'New', snd('n'));
  assert.equal(jam.moments[1].layers.length, 3);
  assert.ok(J.removeLayer(jam, 0));
  assert.deepEqual([jam.layers.length, jam.moments[0].layers.length], [2, 2]);
  const f = J.jamFile(jam);
  assert.ok(J.isJamFile(f) && f.format === 'mkxl-inst' && Array.isArray(f.modules) && f.name === 'Jam: T');
  assert.deepEqual(J.cleanJam(f.jam), jam, 'a saved jam comes back the same');
}
// A jam as a song: tracks, patterns per different set of loops, sections per moment, timing kept.
{
  const { jamToSong } = await import('../js/jam/tosong.js');
  const M = await import('../js/seq/model.js');
  const { FACTORY } = await import('../js/lab/sounds.js');
  const { cleanPatch } = await import('../js/lab/patch.js');
  const sound = name => ({ kind: 'lab', name, patch: cleanPatch(FACTORY.find(p => p.name === name)) });
  const n = (pos, note, len = 20, vel = 100) => ({ pos, len, note, vel });
  const beat = { offset: 0, length: BAR, notes: [n(0, 36), n(96, 38, 20, 70), n(192, 36), n(288, 38)] };
  const line = { offset: 0, length: BAR * 2, notes: [n(5, 48, 90), n(192, 52, 400), n(BAR + 100, 55, 40)] }; // loose: 5 and 4 ticks late
  const top = { offset: BAR, length: BAR * 4, notes: [n(0, 72, 96), n(0, 76, 300)] };
  const fast = { offset: 0, length: BAR, notes: [0, 12, 24, 36, 48].map(p => n(p, 42, 6)) }; // thirty-seconds
  const jam = J.cleanJam({ name: 'Idea', bpm: 97.4, layers: [{ name: 'Drums', sound: sound('909 Kit'), level: 0.8, loops: [beat, fast] }, { name: 'Bass', sound: sound('Finger Bass'), level: 0.4, loops: [line, top] },
    { name: 'Unused', sound: sound('Nylon Pluck') }] });
  jam.moments.push({ layers: [{ loops: [beat], muted: false }, { loops: [], muted: false }, { loops: [], muted: false }] },
    { layers: [{ loops: [beat], muted: true }, { loops: [line], muted: false }, { loops: [], muted: false }] });
  const made = jamToSong(jam), s = made.song;
  assert.equal(s.bpm, 97);
  assert.deepEqual(s.tracks.map(t => [t.name, t.role, t.rate, t.inst.name]), [['Drums', 'drums', '1/32', '909 Kit'], ['Bass', 'bass', '1/16', 'Finger Bass']], 'a track per layer that has loops');
  assert.deepEqual(s.song.map(x => [x.name, x.bars, x.play]), [[undefined, 1, ['A', null]], [undefined, 2, [null, 'A']], [undefined, 4, ['B', 'B']]], 'a section per moment, then what is looping now');
  assert.equal(s.tracks[1].vol, 71, 'half the level is about -6 dB');
  const [dA, dB] = [s.tracks[0].patterns.A, s.tracks[0].patterns.B];
  assert.equal(dA.length, 32);
  assert.deepEqual(dA.steps.map(x => [x.i, x.notes[0], x.vel]), [[0, 36, 100], [8, 38, 70], [16, 36, 100], [24, 38, 100]]);
  assert.deepEqual(dB.steps.filter(x => x.i < 5).map(x => [x.i, x.notes]), [[0, [36, 42]], [1, [42]], [2, [42]], [3, [42]], [4, [42]]], 'stacked loops are one pattern');
  const bA = s.tracks[1].patterns.A, bB = s.tracks[1].patterns.B;
  assert.equal(bA.length, 32);
  assert.deepEqual(bA.steps.map(x => [x.i, x.off, x.len]), [[0, 0.208, 4], [8, undefined, 12], [20, 0.167, 2]], 'timing off the grid and lengths are kept');
  assert.equal(bB.length, 64, '2 bars and 4 bars come round in 4');
  assert.deepEqual(bB.steps.find(x => x.i === 16).notes, [72, 76], 'a loop made on bar 2 keeps its place');
  assert.equal(bB.steps.filter(x => x.notes.includes(48)).length, 2, 'the short loop repeats inside the long one');
  assert.ok(made.notes.some(t => /thirty-seconds/.test(t)) && made.notes.some(t => /one pattern/.test(t)));
  // The song plays back what the jam held: same notes, within a tick, over the last section.
  const ticks = [];
  for (const st of bB.steps) for (const note of st.notes) ticks.push([Math.round((st.i + M.offOf(st, note)) * 24), note]);
  const want = [...J.notesBetween(line, 0, BAR * 4), ...J.notesBetween(top, 0, BAR * 4)].map(x => [x.tick, x.note]);
  const sort = l => l.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(sort(ticks), sort(want));
  // Triplets get a triplet grid; 3 against 5 against 7 bars can't come round in 16 and says so.
  const trip = J.cleanJam({ layers: [{ sound: sound('Nylon Pluck'), loops: [{ offset: 0, length: BAR, notes: [0, 32, 64, 96, 128, 160].map(p => n(p, 60)) }] }] });
  assert.equal(jamToSong(trip).song.tracks[0].rate, '1/8T' in M.RATES && '1/16T');
  const odd = J.cleanJam({ layers: [{ sound: sound('Nylon Pluck'), loops: [3, 5, 7].map(b => ({ offset: 0, length: BAR * b, notes: [n(0, 60 + b)] })) }] });
  const o = jamToSong(odd);
  assert.equal(o.song.tracks[0].patterns.A.length, 224, '14 bars: twice the longest loop');
  assert.ok(o.notes.some(t => /16 bars/.test(t)));
  assert.equal(jamToSong(J.cleanJam({ layers: [{ sound: sound('Nylon Pluck') }] })), null);
}
// Loops on a song (seq/loops.js): what the Jam view does. Loop goes on this section's pattern (new
// when silent, copied when shared), sections grow with it, a hand edit makes it ordinary.
{
  const L = await import('../js/seq/loops.js');
  const M = await import('../js/seq/model.js');
  const { renderSong } = await import('../js/seq/midifile.js');
  const n = (pos, note, len = 20, vel = 100) => ({ pos, len, note, vel });
  const song = M.newSong();
  song.swing = 62; // loops aren't swung: what was played is what you hear
  song.tracks = [M.newTrack(0, { name: 'Drums', role: 'drums' }), M.newTrack(1, { name: 'Bass', role: 'bass' })];
  song.song = [{ bars: 1, play: [null, null], fit: true }];
  const beat = { offset: 0, length: BAR, notes: [n(0, 36), n(96, 38), n(192, 36), n(290, 38)] };
  let r = L.addLoop(song, 0, 0, beat);
  assert.equal(r.made, 'new');
  assert.equal(song.song[0].play[0], r.name);
  const p = song.tracks[0].patterns[r.name];
  assert.equal(p.loops.length, 1);
  assert.equal(p.length, 16);
  assert.deepEqual(p.steps.map(x => x.i), [0, 4, 8, 12]);
  assert.equal(L.settleLoops(song).length, 0, 'derived steps match their loops');
  // A 2-bar bass makes the section 2 bars.
  r = L.addLoop(song, 0, 1, { offset: 0, length: BAR * 2, notes: [n(0, 36, 90), n(BAR + 48, 43)] });
  assert.equal(song.song[0].bars, 2, 'the section grows with its longest pattern');
  // + Section copies; a loop added there copies the shared pattern, so the first section stays.
  const si = L.newSectionFrom(song, 0);
  assert.equal(si, 1);
  assert.deepEqual(song.song[1].play, song.song[0].play);
  const before = JSON.stringify(song.tracks[0].patterns[song.song[0].play[0]]);
  r = L.addLoop(song, 1, 0, { offset: 0, length: BAR, notes: [0, 48, 96, 144, 192, 240, 288, 336].map(x => n(x, 42, 10, 70)) });
  assert.equal(r.made, 'copy');
  assert.notEqual(song.song[1].play[0], song.song[0].play[0]);
  assert.equal(JSON.stringify(song.tracks[0].patterns[song.song[0].play[0]]), before, 'the other section did not change');
  assert.equal(L.loopsAt(song, 1, 0).length, 2);
  // Clear takes the newest loop out; the last one leaves the track silent here.
  assert.ok(L.removeLoop(song, 1, 0));
  assert.equal(L.loopsAt(song, 1, 0).length, 1);
  assert.ok(L.removeLoop(song, 1, 1) && song.song[1].play[1] === null, 'nothing left: silent in this section');
  assert.ok(song.song[0].play[1], 'and still playing in the first');
  // What plays is the loops' ticks exactly, unswung.
  const played = renderSong(M.normalizeSong(song)).tracks[0].notes.filter(x => x.tick < BAR).map(x => [Math.round(x.tick), x.note]);
  assert.deepEqual(played, [[0, 36], [96, 38], [192, 36], [290, 38]]);
  // A loop on an ordinary pattern keeps what it played as the first loop.
  const s2 = M.newSong();
  s2.swing = 50;
  s2.tracks[0].patterns.A = { length: 16, steps: [{ i: 0, notes: [60], vel: 100, gate: 50, len: 1 }, { i: 8, notes: [67], vel: 90, gate: 50, len: 2 }] };
  s2.song = [{ bars: 1, play: ['A'] }];
  r = L.addLoop(s2, 0, 0, { offset: 0, length: BAR, notes: [n(48, 64)] });
  assert.equal(r.made, null);
  assert.equal(s2.tracks[0].patterns.A.loops.length, 2);
  assert.deepEqual(s2.tracks[0].patterns.A.steps.map(x => [x.i, x.notes]), [[0, [60]], [2, [64]], [8, [67]]]);
  // Editing the steps by hand: what you hear stays, the loops go.
  const pa = s2.tracks[0].patterns.A;
  pa.steps.push({ i: 12, notes: [72], vel: 100, gate: 50, len: 1 });
  assert.deepEqual(L.settleLoops(s2), [{ ti: 0, name: 'A' }]);
  assert.equal(pa.loops, undefined);
  assert.equal(pa.steps.length, 4);
  // Loops survive saving and loading, and a section's fit.
  const back = M.normalizeSong(JSON.parse(JSON.stringify(song)));
  assert.equal(back.tracks[0].patterns[back.song[0].play[0]].loops.length, 1);
  assert.equal(back.song[1].fit, true);
  assert.equal(L.settleLoops(back).length, 0, 'still matching after a round trip');
  // Changing a loop's timing (copying the pattern when shared).
  const tight = L.changeLoop(back, 0, 0, 0, l => J.requantize(l, { mode: 'tight', grid: 24 }));
  assert.ok(tight);
  assert.deepEqual(back.tracks[0].patterns[back.song[0].play[0]].steps.map(x => x.off), [undefined, undefined, undefined, undefined]);
}
// A section's set loop length (the Jam view's Length): exact, never grown, kept by + Section and a round trip.
{
  const L = await import('../js/seq/loops.js'), M = await import('../js/seq/model.js');
  const n = (pos, note) => ({ pos, len: 20, note, vel: 100 });
  const song = M.newSong();
  song.tracks = [M.newTrack(0, { name: 'Bass', role: 'bass' })];
  song.song = [{ bars: 4, play: [null], fit: true }];
  L.setLoopLength(song, 0, 2);
  assert.deepEqual([song.song[0].bars, song.song[0].fixed, song.song[0].fit], [2, true, undefined]);
  const r = L.addLoop(song, 0, 0, { offset: 0, length: BAR * 4, notes: [n(0, 36)] });
  assert.equal(r.grew, 0);
  assert.equal(song.song[0].bars, 2, 'a set length never grows');
  const si = L.newSectionFrom(song, 0);
  assert.deepEqual([song.song[si].bars, song.song[si].fixed, song.song[si].fit], [2, true, undefined], '+ Section keeps it');
  assert.equal(M.normalizeSong(JSON.parse(JSON.stringify(song))).song[0].fixed, true);
  L.setLoopLength(song, 0, 0);
  assert.deepEqual([song.song[0].fixed, song.song[0].fit, song.song[0].bars], [undefined, true, 4], 'Free fits it to its patterns again');
}
// Takes: one pass's notes, a take as a loop, and putting one in a section of set length.
{
  const L = await import('../js/seq/loops.js'), M = await import('../js/seq/model.js'), TK = await import('../js/seq/takes.js');
  const played = [{ t: BAR * 4 - 5, off: BAR * 4 + 40, note: 48, vel: 100 }, { t: BAR * 4 + 98, off: null, note: 50, vel: 90 }, { t: BAR * 8 - 6, off: BAR * 8 + 20, note: 52, vel: 80 }];
  const notes = TK.passNotes(played, BAR * 4, BAR * 4);
  assert.deepEqual(notes.map(x => [x.raw, x.note]), [[-5, 48], [98, 50]], 'a note just ahead of the downbeat is the pass\'s; one just ahead of the next pass is not');
  assert.equal(notes[1].len, BAR * 4 - 98, 'a held note lasts to the end of the pass');
  const loop = TK.takeLoop({ notes, length: BAR * 4 });
  assert.deepEqual(loop.notes.map(x => [x.pos, x.note]), [[0, 48], [96, 50]], 'onto the grid with timing help (the early one on the one)');
  assert.equal(loop.notes[0].raw, BAR * 4 - 5, 'where it was played is kept');
  const song = M.normalizeSong({ bpm: 120, tracks: [{ name: 'Bass' }], song: [{ bars: 4, play: ['A'] }, { bars: 4, play: ['A'] }] });
  song.tracks[0].patterns.A.steps.push({ i: 0, notes: [36], vel: 100, gate: 100, len: 1 });
  const r = L.setLoops(song, 0, 0, [loop]);
  assert.equal(r.made, 'copy', 'another section plays A, so this one gets its own');
  assert.equal(song.song[1].play[0], 'A');
  assert.equal(song.tracks[0].patterns[song.song[0].play[0]].loops.length, 1);
  assert.equal(song.song[0].bars, 4);
}
// A take in a 7/8 section is that section's length: two bars of 7/8 = 28 sixteenths, not 4/4 bars.
{
  const L = await import('../js/seq/loops.js'), M = await import('../js/seq/model.js'), TK = await import('../js/seq/takes.js');
  const song = M.normalizeSong({ meter: '7/8', tracks: [{ name: 'Keys', role: 'lead' }], song: [{ bars: 2, play: ['A'] }] });
  const len = 2 * M.barTicks('7/8'), notes = Array.from({ length: 14 }, (_, k) => ({ raw: k * 48, len: 40, note: 60 + (k % 7), vel: 100 }));
  assert.ok(L.setLoops(song, 0, 0, [TK.takeLoop({ notes, length: len })]));
  const t = song.tracks[0], pat = t.patterns[song.song[0].play[0]];
  assert.deepEqual([t.rate, pat.length, song.song[0].bars], ['1/16', 28, 2]);
  assert.equal(pat.steps.length, 14);
}
// Merge: a track's loops (all, or the ones chosen) into one.
{
  const L = await import('../js/seq/loops.js'), M = await import('../js/seq/model.js');
  const one = (n, at, length) => ({ offset: 0, length, notes: [{ pos: at, raw: at, len: 24, note: n, vel: 100 }] });
  const song = M.normalizeSong({ bpm: 120, tracks: [{ name: 'Keys' }, { name: 'Bass' }, { name: 'Pool', mode: 'pool' }], song: [{ bars: 2, play: [null, null, null] }, { bars: 2, play: [null, null, null] }] });
  L.setLoops(song, 0, 0, [one(60, 0, 384), one(64, 96, 768)]);
  const r = L.mergeLoops(song, 0, 0), p = song.tracks[0].patterns[r.name];
  assert.equal(p.loops.length, 1, 'one loop');
  assert.deepEqual([p.loops[0].length, p.loops[0].notes.map(n => [n.pos, n.note])], [768, [[0, 60], [96, 64], [384, 60]]], 'all their notes over the span');
  assert.equal(L.mergeLoops(song, 0, 0), null, 'one loop: nothing to merge');
  // Chosen loops only: the others stay, the merged one in the first one's place.
  L.setLoops(song, 1, 0, [one(60, 0, 384), one(62, 48, 384), one(64, 96, 768)]);
  const r2 = L.mergeLoops(song, 1, 0, [2, 0]), p2 = song.tracks[0].patterns[r2.name];
  assert.deepEqual(p2.loops.map(l => l.notes.map(n => n.note)), [[60, 64, 60], [62]], 'loops 1 and 3 merged, 2 kept');
}
console.log('ok — Jam loops, old jams as songs, loops on a song, takes');
