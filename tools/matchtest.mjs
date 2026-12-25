// Sound prints and comparing them (js/core/soundprint.js), on made-up notes: pitch, shape, the
// words for what differs, and a print compared with itself.
import assert from 'node:assert/strict';
import { nudgesFor } from '../js/lab/nudge.js';
import { searchToward } from '../js/lab/toward.js';
import { normalizePatch } from '../js/lab/patch.js';
import { soundPrint, comparePrints, findNote, describePrint, heldFor, noteName } from '../js/core/soundprint.js';

const sr = 44100;
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
// A note: partials falling as 1/n^tilt, an attack, an exponential decay or a held level with a
// release, optional vibrato, noise and a second channel.
function note({ hz = 220, secs = 2, attack = 0.005, decay = 0.6, hold = 0, release = 0.2, tilt = 1, partials = 20, vib = 0, vibRate = 5.5, noise = 0, start = 0, total, stereo = 0, amp = 0.3, from = 1 } = {}) {
  const n = Math.round((total ?? start + secs) * sr), L = new Float32Array(n), R = new Float32Array(n);
  let ph = 0;
  for (let i = Math.round(start * sr); i < n; i++) {
    const t = i / sr - start;
    if (t > secs) break;
    const f = hz * 2 ** (vib * Math.sin(2 * Math.PI * vibRate * t) / 1200);
    ph += 2 * Math.PI * f / sr;
    let s = 0;
    for (let k = from; k <= partials && k * hz < sr / 2.2; k++) s += Math.sin(k * ph) / k ** tilt;
    let e = Math.min(1, t / attack);
    if (hold) e *= t < hold ? 1 : Math.exp(-(t - hold) / (release / 4.6));
    else e *= Math.exp(-t / decay);
    const v = amp * e * (s * 0.5 + noise * rnd());
    L[i] = v; R[i] = v * (1 - stereo) + stereo * amp * e * rnd() * 0.3;
  }
  return [L, R];
}
const printOf = (c, o = {}) => soundPrint(c, sr, o);

// Pitch, across the range, without octave mistakes.
for (const [hz, want] of [[55, 'A1'], [110, 'A2'], [220, 'A3'], [261.63, 'C4'], [440, 'A4'], [1046.5, 'C6']]) {
  const p = printOf(note({ hz, secs: 1.2, decay: 1 }));
  assert.ok(p.pitched, `${hz} Hz is pitched`);
  assert.equal(noteName(p.note), want, `${hz} Hz reads ${want} (${p.hz.toFixed(1)} Hz)`);
  assert.ok(Math.abs(1200 * Math.log2(p.hz / hz)) < 8, `${hz} Hz within 8 cents (${p.hz.toFixed(2)})`);
}
// A missing fundamental still reads at the fundamental (the ear does).
{
  const c = note({ hz: 220, secs: 1, decay: 1, from: 2, tilt: 0.5 });
  const p = printOf(c);
  assert.equal(noteName(p.note), 'A3');
}
// Noise has no pitch.
{
  const n = Math.round(sr * 1.5), x = Float32Array.from({ length: n }, () => 0.2 * rnd() * Math.exp(-(0) / 1));
  const p = printOf([x, x]);
  assert.ok(!p.pitched, 'noise has no pitch');
  assert.ok(p.noise.body > 0.4, `noise is flat (${p.noise.body.toFixed(2)})`);
}

// Shape: plucked and ringing, held with a release, a slow attack.
const pluck = note({ hz: 220, secs: 2.5, decay: 0.5 });
const P = printOf(pluck);
assert.ok(P.attack < 0.02, `plucked attack (${P.attack})`);
assert.equal(P.sustain, null, 'a pluck has no held level');
assert.ok(P.rings > 1 && P.rings < 2.5, `rings about 40 dB of decay (${P.rings?.toFixed(2)} s; 40 dB at τ 0.5 = 2.3 s)`);
assert.match(describePrint(P), /^A3 .*plucked or struck/);
const held = note({ hz: 220, secs: 2, hold: 1.5, release: 0.3, attack: 0.2 });
const H = printOf(held);
assert.ok(H.sustain != null, 'a held note has a held level');
assert.ok(Math.abs(H.attack - 0.2) < 0.04, `a 200 ms rise reads about 200 ms (${H.attack.toFixed(3)})`);
assert.ok(Math.abs(heldFor(H) - 1.5) < 0.15, `held for about 1.5 s (${heldFor(H).toFixed(2)})`);
// Let go part way: a held note, one that was already dying away, and not just a wobble.
for (const [o, at] of [[{ hold: 1.2, release: 0.8, secs: 2.6 }, 1.2], [{ hold: 0.8, release: 0.4, secs: 2 }, 0.8]]) {
  const p = printOf(note({ hz: 220, attack: 0.05, ...o }));
  assert.ok(p.released != null && Math.abs(p.released - at) < 0.12, `let go at ${at} s (${p.released})`);
  assert.ok(p.sustain != null && Math.abs(heldFor(p) - at) < 0.12, 'and held until then');
}
{
  const damped = note({ hz: 220, secs: 2.5, decay: 0.7 }).map(c => c.map((v, i) => (i / sr < 1 ? v : v * Math.exp(-(i / sr - 1) / 0.05)))), p = printOf(damped);
  assert.ok(p.released != null && Math.abs(p.released - 1) < 0.12 && p.sustain == null, `a damped pluck: let go at 1 s, and dying away before (${p.released}, ${p.sustain})`);
  const wob = note({ hz: 220, secs: 2.5, hold: 2.5 }).map(c => c.map((v, i) => v * (0.7 + 0.3 * Math.sin(2 * Math.PI * 1.5 * i / sr))));
  assert.equal(printOf(wob).released, null, 'tremolo is not letting go');
  assert.equal(P.released, null, 'nor is a plain decay');
}
assert.equal(heldFor(P), P.seconds, 'a pluck is held for the whole stretch');

// A print compared with itself scores 100; a quieter copy or a little noise hardly matters.
{
  const self = comparePrints(P, P);
  assert.equal(self.match, 100);
  assert.ok(self.parts.every(p => p.says === 'close'), self.parts.map(p => p.says).join(' | '));
  const quiet = pluck.map(c => c.map(v => v * 0.3));
  assert.ok(comparePrints(P, printOf(quiet)).match >= 99, 'level doesn\'t matter');
  seed = 7;
  const near = comparePrints(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.52, noise: 0.002 }))).match;
  assert.ok(near > 95, `a near copy scores over 95 (${near})`);
}

// Differences are found and said.
const says = (a, b, key) => { const r = comparePrints(a, b); return { ...r.parts.find(p => p.key === key), match: r.match }; };
{
  const bright = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, tilt: 0.4 })), 'brightness');
  assert.match(bright.says, /too bright/, bright.says);
  assert.ok(bright.match < 90, `brighter scores lower (${bright.match})`);
  const dark = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, tilt: 2 })), 'brightness');
  assert.match(dark.says, /too dark/, dark.says);
  const tone = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, tilt: 0.4 })), 'bands');
  assert.match(tone.says, /too much (upper mids|high end)/, tone.says);
  const slow = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, attack: 0.15 })), 'loudness');
  assert.match(slow.says, /attack too slow/, slow.says);
  const short = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.15 })), 'loudness');
  assert.match(short.says, /dies away too soon/, short.says);
  const holds = says(P, H, 'loudness');
  assert.match(holds.says, /holds where the recording fades/, holds.says);
  const vib = printOf(note({ hz: 220, secs: 2.5, hold: 2.3, release: 0.2, vib: 25, vibRate: 5.5 }));
  assert.ok(vib.vibrato.depth > 30 && Math.abs(vib.vibrato.rate - 5.5) <= 0.5, `vibrato found (${vib.vibrato.rate} Hz, ${vib.vibrato.depth.toFixed(1)} cents peak to peak)`);
  const noVib = printOf(note({ hz: 220, secs: 2.5, hold: 2.3, release: 0.2 }));
  assert.equal(noVib.vibrato.depth, 0, 'no vibrato on a steady note');
  assert.match(says(vib, noVib, 'movement').says, /no vibrato \(the recording: 5\.5 Hz/);
  seed = 3;
  const noisy = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, noise: 0.5 })), 'noise');
  assert.match(noisy.says, /noisier/, noisy.says);
  const wide = says(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, stereo: 0.5 })), 'width');
  assert.match(wide.says, /wider/, wide.says);
  // Each difference costs match: the further, the lower.
  const m = t => comparePrints(P, printOf(note({ hz: 220, secs: 2.5, decay: 0.5, tilt: t }))).match;
  assert.ok(m(1) > m(0.7) && m(0.7) > m(0.4), `brighter and brighter scores lower (${m(1)}, ${m(0.7)}, ${m(0.4)})`);
}

// Finding the note in a longer recording: silence, a note, then another note.
{
  const a = note({ hz: 220, secs: 1.2, decay: 0.3, start: 0.5, total: 3.5 });
  const b = note({ hz: 330, secs: 1.5, decay: 0.3, start: 2, total: 3.5 });
  seed = 11;
  const mix = a.map((c, i) => c.map((v, k) => v + b[i][k] + 0.0005 * rnd()));
  const n1 = findNote(mix, sr);
  assert.ok(Math.abs(n1.from - 0.49) < 0.03, `first note starts at 0.5 s (${n1.from})`);
  assert.ok(n1.to > 1.6 && n1.to <= 2.01, `and ends by the second (${n1.to})`);
  const n2 = findNote(mix, sr, n1.to);
  assert.ok(Math.abs(n2.from - 1.99) < 0.03, `the next note starts at 2 s (${n2.from})`);
  const p2 = printOf(mix, n2);
  assert.equal(noteName(p2.note), 'E4');
  assert.equal(findNote([new Float32Array(sr), new Float32Array(sr)], sr), null, 'silence has no note');
}
// Nudges move the right setting the right way (js/lab/nudge.js).
{
  const base = normalizePatch({ name: 'Plain', voices: 4, volume: 0.7, modules: [
    { id: 'osc1', type: 'osc', params: { wave: 'saw' } }, { id: 'f1', type: 'filter', params: { type: 'lowpass', cutoff: 2000 } }, { id: 'amp1', type: 'amp', params: { attack: 0.02, decay: 0.6, sustain: 0 } }],
    audio: [{ from: 'osc1', to: 'f1' }, { from: 'f1', to: 'amp1' }, { from: 'amp1', to: 'out' }], mod: [] }).patch;
  const pr = o => printOf(note({ hz: 220, secs: 2.5, decay: 0.5, ...o }));
  const get = (T, C, key, from = base) => nudgesFor(from, T, C).find(n => n.key === key);
  const par = (n, id) => n.patch.modules.find(m => m.id === id).params;
  const bright = pr({ tilt: 0.4 });
  assert.ok(par(get(P, bright, 'bright'), 'f1').cutoff < 2000, 'too bright closes the filter');
  assert.ok(par(get(bright, P, 'bright'), 'f1').cutoff > 2000, 'too dark opens it');
  const half = par(get(P, bright, 'bright-half'), 'f1').cutoff;
  assert.ok(half < 2000 && half > par(get(P, bright, 'bright'), 'f1').cutoff, 'half goes half as far');
  const slow = pr({ attack: 0.2 });
  assert.ok(par(get(slow, P, 'attack'), 'amp1').attack > 0.1, 'a slower recording slows the attack');
  assert.ok(par(get(P, slow, 'attack'), 'amp1').attack < 0.02, 'a faster one speeds it up');
  const short = pr({ decay: 0.15 });
  assert.ok(par(get(P, short, 'ring'), 'amp1').decay > 0.6, 'dying too soon lengthens the decay');
  assert.ok(par(get(short, P, 'ring'), 'amp1').decay < 0.6, 'ringing too long shortens it');
  assert.ok(par(get(H, P, 'hold'), 'amp1').sustain > 0.3, 'a held recording holds');
  const oct = get(P, printOf(note({ hz: 110, secs: 2.5, decay: 0.5 })), 'octave');
  assert.equal(par(oct, 'osc1').octave, 1, 'an octave low moves up an octave');
  const steady = pr({ hold: 2.3 }), vib = pr({ hold: 2.3, vib: 25 }), v = get(vib, steady, 'vibrato'), cable = v.patch.mod[0];
  assert.equal(cable.to, 'osc1.pitch');
  assert.ok(Math.abs(par(v, cable.from).rate - 5.5) <= 0.5 && Math.abs(cable.amount - 25) < 8, `vibrato at its rate and depth (${cable.amount})`);
  assert.ok(Math.abs(get(steady, vib, 'vibrato', v.patch).patch.mod[0].amount) < cable.amount / 2, 'and taken away when the recording has none');
  assert.equal(nudgesFor(base, P, P).filter(n => !n.key.startsWith('wave')).length, 0, 'nothing to nudge when they already match');
  for (const [a, b] of [[P, bright], [slow, P], [H, P], [vib, steady]]) for (const n of nudgesFor(base, a, b)) assert.deepEqual(normalizePatch(n.patch).notes, [], `${n.key} is clean`);

  // The search (js/lab/toward.js), with a made-up synth: notes built from the patch's own settings.
  const play = p => { const a = p.modules.find(m => m.id === 'amp1')?.params, f = p.modules.find(m => m.id === 'f1')?.params; if (!a || !f) return null;
    return printOf(note({ hz: 220, secs: 1.5, attack: a.attack, decay: a.decay / 4, tilt: Math.max(0, Math.min(3, 1 - Math.log2(f.cutoff / 2000) / 2)) })); };
  const far = normalizePatch({ ...base, modules: base.modules.map(m => (m.id === 'amp1' ? { ...m, params: { ...m.params, attack: 0.3, decay: 3 } } : m.id === 'f1' ? { ...m, params: { ...m.params, cutoff: 9000 } } : m)) }).patch;
  const target = play(base), score = async p => { const print = play(p); return print && { ...comparePrints(target, print), print }; };
  const r = await searchToward({ patch: far, target, score, seed: 5, tries: 24 });
  assert.ok(r.found.length && r.found[0].match > r.parent.match + 20, `the search gets closer (${r.parent.match} → ${r.found[0]?.match})`);
  assert.ok(r.found.every(f => f.match > r.parent.match && f.notes.length), 'everything found is closer than the start and says what changed');
  const again = await searchToward({ patch: far, target, score, seed: 5, tries: 24 });
  assert.deepEqual(again.found.map(f => f.match), r.found.map(f => f.match), 'the same seed finds the same');
  let n = 0;
  const cut = await searchToward({ patch: far, target, score, seed: 5, tries: 24, stop: () => n >= 4, onTry: () => { n++; } });
  assert.ok(cut.found.length <= 4, 'Stop keeps what was found so far');
  console.log(`matchtest: search ${r.parent.match}% → ${r.found[0].match}%`);
}

// Fast enough for the page: an 8 s note in well under a second.
{
  const c = note({ hz: 110, secs: 8, decay: 3 }), t0 = process.cpuUsage(); // CPU time: other tests may be running beside this one
  printOf(c);
  const { user, system } = process.cpuUsage(t0), ms = (user + system) / 1000;
  assert.ok(ms < 3000, `an 8 s print takes ${ms.toFixed(0)} ms`);
  console.log(`matchtest: an 8 s print in ${ms.toFixed(0)} ms`);
}
console.log('matchtest: ok');
