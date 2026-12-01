// Offline checks for guessing the meter of free takes (js/seq/capture.js guessMeter) and for bar
// maths in other meters: node tools/metertest.mjs (also run by selftest.mjs). Takes are made the way
// someone plays them: in ms at a tempo, every note up to ±15 ms off and its velocity ±12.
import assert from 'node:assert/strict';
import * as C from '../js/seq/capture.js';
import * as M from '../js/seq/model.js';
import { putClip, songWithClip } from '../js/seq/putclip.js';

const rng = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
// A take from bars of events { at (eighths from the bar's start), notes, vel, len (eighths) }.
function makeTake(bars, { bpm = 110, eighthsPerBar, seed = 1, repeat = 8, jitter = 15, velNoise = 12, roots = [0, 5, 7, 0] }) {
  const r = rng(seed), eighth = 60000 / bpm / 2, notes = [];
  for (let b = 0; b < repeat; b++) {
    const root = roots[b % roots.length];
    for (const e of bars[b % bars.length]) for (const n of e.notes) {
      const t = 1e6 + (b * eighthsPerBar + e.at) * eighth + (r() * 2 - 1) * jitter;
      notes.push({ t, dur: e.len * eighth * 0.9, note: n + (e.fixed ? 0 : root), vel: Math.max(1, Math.min(127, Math.round(e.vel + (r() * 2 - 1) * velNoise))) });
    }
  }
  notes.sort((a, b) => a.t - b.t);
  const take = { notes, synced: false, start: notes[0].t };
  return { take, items: C.takeTicks(take, bpm), bpm };
}
const chord = [60, 64, 67];
const CASES = {
  // A waltz: the bass on 1, chords on 2 and 3.
  '3/4': [[{ at: 0, notes: [36], vel: 100, len: 2 }, { at: 2, notes: chord, vel: 80, len: 1 }, { at: 4, notes: chord, vel: 80, len: 1 }]],
  // Two groups of three: the bass on 1 and 4, chord tones between.
  '6/8': [[{ at: 0, notes: [36], vel: 100, len: 3 }, { at: 1, notes: [64], vel: 70, len: 1 }, { at: 2, notes: [67], vel: 70, len: 1 },
    { at: 3, notes: [43], vel: 90, len: 3 }, { at: 4, notes: [64], vel: 70, len: 1 }, { at: 5, notes: [67], vel: 70, len: 1 }]],
  // 2+2+3: kick on 1, snares starting the other groups, hats on every eighth.
  '7/8': [[0, 1, 2, 3, 4, 5, 6].map(at => ({ at, notes: [42], vel: 60, len: 0.5, fixed: true })).concat(
    [{ at: 0, notes: [36], vel: 110, len: 1, fixed: true }, { at: 2, notes: [38], vel: 85, len: 1, fixed: true }, { at: 4, notes: [38], vel: 85, len: 1, fixed: true }])],
  // 3+2: the bass on 1 and (softer) 4, chords on the other beats.
  '5/4': [[{ at: 0, notes: [36], vel: 105, len: 2 }, { at: 2, notes: chord, vel: 75, len: 1 }, { at: 4, notes: chord, vel: 75, len: 1 },
    { at: 6, notes: [43], vel: 85, len: 2 }, { at: 8, notes: chord, vel: 75, len: 1 }]],
  // A rock beat: kick on 1 and 3, snare on 2 and 4, hats on eighths.
  '4/4': [[0, 1, 2, 3, 4, 5, 6, 7].map(at => ({ at, notes: [42], vel: 65, len: 0.5, fixed: true })).concat(
    [{ at: 0, notes: [36], vel: 110, len: 1, fixed: true }, { at: 4, notes: [36], vel: 100, len: 1, fixed: true },
      { at: 2, notes: [38], vel: 95, len: 1, fixed: true }, { at: 6, notes: [38], vel: 95, len: 1, fixed: true }])],
};
const EIGHTHS = { '3/4': 6, '6/8': 6, '7/8': 7, '5/4': 10, '4/4': 8 };
// Piano in 4: the bass on 1, chords on 2, 3 and 4.
const PIANO44 = [[{ at: 0, notes: [36], vel: 100, len: 2 }, { at: 2, notes: chord, vel: 80, len: 1 }, { at: 4, notes: chord, vel: 80, len: 1 }, { at: 6, notes: chord, vel: 80, len: 1 }]];

const tally = {};
const check = (label, want, bars, eighthsPerBar, opts = {}) => {
  let right = 0, n = 0;
  for (let seed = 1; seed <= 20; seed++) for (const bpm of [80, 110, 140]) {
    const { items } = makeTake(bars, { bpm, eighthsPerBar, seed, ...opts });
    const g = C.guessMeter(items);
    n++;
    if (g.meter === want) right++;
  }
  tally[label] = `${right}/${n}`;
  return right / n;
};
for (const [m, bars] of Object.entries(CASES)) assert.ok(check(m, m, bars, EIGHTHS[m]) >= 0.9, `${m}: ${tally[m]} guessed right`);
assert.ok(check('4/4 piano', '4/4', PIANO44, 8) >= 0.9, `4/4 piano: ${tally['4/4 piano']}`);
// An even stream of eighths, no accents (random notes in an octave, velocity 90 ± 12): stays 4/4.
{
  const stream = seed => { const r = rng(seed); return [Array.from({ length: 8 }, (_, at) => ({ at, notes: [60 + Math.floor(r() * 12)], vel: 90, len: 1, fixed: true }))]; };
  let right = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed * 7);
    const bars = Array.from({ length: 8 }, (_, b) => stream(seed * 100 + b)[0]);
    const { items } = makeTake(bars, { bpm: 80 + Math.floor(r() * 60), eighthsPerBar: 8, seed });
    if (C.guessMeter(items).meter === '4/4') right++;
  }
  tally['even stream'] = `${right}/60`;
  assert.ok(right >= 57, `even stream stays 4/4: ${right}/60`);
}
// Too few notes: 4/4, no confidence.
assert.deepEqual([C.guessMeter([{ pos: 0, len: 96, note: 60, vel: 100 }]).meter, C.guessMeter([]).confidence], ['4/4', 0]);
// A pickup: a waltz starting on beat 3 finds bar 1 a beat later.
{
  const bars = CASES['3/4'], { take } = makeTake(bars, { bpm: 100, eighthsPerBar: 6, seed: 3 });
  take.notes = take.notes.filter(n => n.t >= take.notes[0].t + 60000 / 100 * 2 - 30); // drop the first two beats
  const items = C.takeTicks(take, 100), g = C.guessMeter(items);
  assert.equal(g.meter, '3/4');
  assert.equal(g.phase, 96, 'the downbeat comes one beat after the first note');
  const lead = M.barTicks('3/4') - g.phase, shifted = C.takeTicks(take, 100, { lead });
  assert.ok(Math.abs(shifted.find(x => x.note < 48).pos % M.barTicks('3/4')) < 10, 'with the lead, the bass lands on beat 1');
  assert.equal(C.guessMeter(items, { meter: '3/4' }).phase, 96, 'a given meter: only its phase');
}
// Through the tempo guess too (guessTempo: tempo and meter together), at tempos 72-160, 4-8 bars,
// with the song's tempo as the hint 110, 120 or near the take's own. 6/8 at 72 can come out 3/4 at
// 144 (the same notes); everything else should be right.
{
  let right = 0, tempo = 0, n = 0;
  const all = { ...CASES, '4/4 piano': PIANO44 };
  for (const [m, bars] of Object.entries(all)) for (let seed = 1; seed <= 6; seed++) for (const bpm of [72, 95, 118, 140, 160]) for (const hint of [110, 120, 0]) {
    const { take } = makeTake(bars, { bpm, eighthsPerBar: EIGHTHS[m] || 8, seed, repeat: 4 + (seed % 5) });
    const g = C.guessTempo(take.notes, hint || Math.round(bpm * (0.8 + (seed % 7) * 0.075)));
    n++;
    if (g.meter.meter === m.split(' ')[0]) right++;
    if (Math.abs(g.bpm - bpm) <= 2) tempo++;
    assert.equal(C.estimateTempo(take.notes, hint || 110) !== null, true);
  }
  tally['with tempo guess'] = `${right}/${n} (tempo ${tempo}/${n})`;
  assert.ok(right / n >= 0.95, `meter through the tempo guess: ${right}/${n}`);
}
console.log('meter guesses:', Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', '));

// barAt: the meter at a tick of a run and where its bar starts.
{
  const meters = [{ tick: 0, meter: '4/4' }, { tick: 384 * 2, meter: '7/8' }, { tick: 384 * 2 + 336 * 3, meter: '3/4' }];
  assert.deepEqual(C.barAt(meters, 100), { meter: '4/4', start: 0 });
  assert.deepEqual(C.barAt(meters, 384 * 2 + 400), { meter: '7/8', start: 384 * 2 + 336 });
  assert.deepEqual(C.barAt(meters, 384 * 2 + 336 * 3 + 300), { meter: '3/4', start: 384 * 2 + 336 * 3 + 288 });
  assert.deepEqual(C.barAt(meters, 384 * 2 - 0.3), { meter: '7/8', start: 768 }, 'a hair before the bar line (rounding) is on it');
  assert.deepEqual(C.barAt(meters, 384 * 2 - 10), { meter: '4/4', start: 384 });
  assert.deepEqual(C.barAt([], 900), { meter: '4/4', start: 768 });
}
// Bars in other meters.
{
  const items = [{ pos: 0, len: 48, note: 60, vel: 100 }, { pos: 336 * 2 + 10, len: 48, note: 62, vel: 100 }];
  assert.equal(C.takeBars(items, '7/8'), 3);
  assert.equal(C.takeBars(items), 2);
  assert.equal(C.barsPerPattern(24, '7/8'), 18); // 256 sixteenths / 14
  const p = C.takeToPattern(items, 24, { meter: '7/8' });
  assert.equal(p.length, 42, 'three bars of 7/8 at 1/16');
  assert.deepEqual(p.steps.map(s => s.i), [0, 28]);
}
// putClip into a song whose section is in 7/8: bars counted in 7/8; a 4/4 clip goes in as played.
{
  const song = M.newSong();
  song.meter = '7/8';
  song.song = [{ bars: 4, play: song.tracks.map(() => 'A') }];
  const ti = song.tracks.findIndex(t => t.mode !== 'pool' && t.rate === '1/16');
  const items = [0, 1, 2, 3, 4, 5, 6].map(k => ({ pos: k * 48 * 2, len: 40, note: 60 + k, vel: 100 })); // 14 eighths
  const r = putClip(song, { items, ti, pattern: 'A', meter: '7/8' });
  assert.equal(r.error, undefined);
  assert.equal(r.bars, 2);
  assert.equal(r.meter, '7/8');
  assert.equal(r.track.patterns.A.length, 28);
  assert.ok(!r.asPlayed);
  const four = putClip(song, { items: [{ pos: 0, len: 40, note: 60, vel: 100 }, { pos: 384 + 96, len: 40, note: 62, vel: 100 }], ti, pattern: 'B', meter: '4/4' });
  assert.equal(four.meter, '7/8');
  assert.ok(four.asPlayed, 'a 4/4 clip in a 7/8 section is said to go in as played');
  assert.deepEqual(four.track.patterns.B.steps.map(s => s.i), [0, 20], 'not stretched: the second note stays 480 ticks in');
  assert.equal(four.bars, 2);
  assert.match(four.note, /4\/4.*7\/8/);
  // A new song from a clip takes the clip's meter.
  const made = songWithClip('Waltz', 100, { items: [{ pos: 0, len: 96, note: 40, vel: 100 }, { pos: 288 * 3, len: 96, note: 40, vel: 100 }], newRole: 'bass', meter: '3/4' });
  assert.equal(made.song.meter, '3/4');
  assert.equal(made.song.song[0].bars, 4);
}
console.log('meter tests passed');
