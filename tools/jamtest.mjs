// Offline checks for the Jam tab's loop logic and clock: node tools/jamtest.mjs (also run by selftest.mjs)
import assert from 'node:assert/strict';
import * as J from '../js/jam/model.js';
import { JamEngine, LOOKAHEAD } from '../js/jam/engine.js';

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
  assert.ok(Math.abs(J.fitLength(beats, 2090) - 2000) < 6, `late press: ${J.fitLength(beats, 2090)}`);
  assert.ok(Math.abs(J.fitLength(beats, 1925) - 2000) < 6, `early press: ${J.fitLength(beats, 1925)}`);
  assert.equal(J.fitLength(beats, 2000), 2000);
  assert.equal(J.fitLength([0, 700], 2090), 2090, 'two notes say too little');
  assert.equal(J.fitLength([0, 310, 835, 1190, 1777], 2090), 2090, 'free playing is left as it is');
  // Slightly loose playing still finds it.
  assert.ok(Math.abs(J.fitLength([0, 512, 990, 1262, 1495, 1760], 2070) - 2000) < 25);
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
// The clock: notes on time, once each; a loop made mid-flight; mute; a change at the next bar; tempo.
{
  let now = 0;
  const out = [], clicks = [];
  const jam = J.cleanJam({ bpm: 120, click: true, layers: [{ sound: snd('a'), loops: [{ offset: 0, length: BAR, notes: [{ pos: 0, len: 24, note: 60, vel: 100 }, { pos: TPB * 2, len: 24, note: 62, vel: 100 }] }] }, { sound: snd('b') }] });
  const e = new JamEngine({ now: () => now, note: (li, note, vel, at, dur) => out.push({ li, note, at: Math.round(at), dur: Math.round(dur) }), click: (at, accent) => clicks.push([Math.round(at), accent]) });
  e.jam = jam;
  e.play(0);
  const run = until => { for (; now < until; now += 25) e.pump(); };
  run(4000); // two bars at 120
  assert.deepEqual(out.filter(n => n.at < 4000).map(n => [n.at, n.note]), [[0, 60], [1000, 62], [2000, 60], [3000, 62]]);
  assert.equal(out[0].dur, 125);
  assert.deepEqual(clicks.slice(0, 5), [[0, true], [500, false], [1000, false], [1500, false], [2000, true]]);
  // A loop added now (bar 3, a little late) plays from here on, including what's inside the look-ahead.
  now = 4010;
  const tick = e.tickAt(now);
  jam.layers[1].loops.push({ offset: 0, length: BAR, notes: [{ pos: Math.ceil(tick - BAR * 2) + 2, len: 12, note: 40, vel: 90 }, { pos: TPB * 3, len: 12, note: 41, vel: 90 }] });
  out.length = 0;
  run(6000);
  assert.deepEqual(out.filter(n => n.li === 1 && n.at < 6000).map(n => n.note), [40, 41], 'the new loop is heard in the bar it was made');
  // Muted layers are silent and come back in place.
  jam.layers[0].muted = true;
  out.length = 0;
  run(8000);
  assert.ok(out.every(n => n.li === 1));
  jam.layers[0].muted = false;
  out.length = 0;
  run(10000);
  assert.deepEqual(out.filter(n => n.li === 0 && n.at >= 8000 + LOOKAHEAD && n.at < 10000).map(n => n.at), [9000], 'no pile of missed notes after unmuting');
  // A change queued for the next bar: old loops up to the line, new ones from it.
  now = 10300;
  const at = e.atNextBar(() => { jam.layers[0].loops = [{ offset: 0, length: BAR, notes: [{ pos: 0, len: 24, note: 72, vel: 100 }] }]; });
  assert.equal(at, BAR * 6);
  out.length = 0;
  run(14000);
  const l0 = out.filter(n => n.li === 0);
  assert.deepEqual(l0.filter(n => n.at < 14000).map(n => [n.at, n.note]), [[11000, 62], [12000, 72]]);
  // Tempo: the clock carries on from where it is.
  now = 14000;
  e.setBpm(60);
  assert.ok(Math.abs(e.tickAt(now) - BAR * 7) < 0.01);
  assert.ok(Math.abs(e.tickAt(now + 4000) - BAR * 8) < 0.01);
  e.stop();
  out.length = 0;
  run(15000);
  assert.equal(out.length, 0);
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
  assert.deepEqual(s.song.map(x => [x.name, x.bars, x.play]), [['Moment 1', 1, ['A', null]], ['Moment 2', 2, [null, 'A']], ['Now', 4, ['B', 'B']]], 'a section per moment, then what is looping now');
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
console.log('ok — Jam loops, clock and songs');
