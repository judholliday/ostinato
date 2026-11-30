// Loudness meter and master limiter (js/core/loudness.js): node tools/loudtest.mjs (also run by selftest).
// Cases from EBU Tech 3341 (loudness) and 3342 (loudness range), made here as sines.
import assert from 'node:assert/strict';
import { loudness, kCoefs, LimiterCore, LoudCore } from '../js/core/loudness.js';

const FS = 48000;
const sine = (secs, dbfs, hz = 997, ch = 2, fs = FS, phase = 0) => {
  const n = Math.round(secs * fs), a = 10 ** (dbfs / 20), d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = a * Math.sin(2 * Math.PI * hz * i / fs + phase);
  return Array.from({ length: ch }, () => d.slice());
};
const join = (...parts) => parts[0].map((_, c) => { const out = new Float32Array(parts.reduce((s, p) => s + p[c].length, 0)); let o = 0; for (const p of parts) { out.set(p[c], o); o += p[c].length; } return out; });
const near = (v, want, tol, what) => assert.ok(Math.abs(v - want) <= tol, `${what}: ${v.toFixed(3)}, want ${want} ± ${tol}`);

// The K filter at 48 kHz: BS.1770's printed coefficients.
{
  const [s, h] = kCoefs(48000);
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585].forEach((v, i) => near(s[i], v, 1e-8, `shelf ${i}`));
  [1, -2, 1, -1.99004745483398, 0.99007225036621].forEach((v, i) => near(h[i], v, 1e-8, `high-pass ${i}`));
}
// Tech 3341 case 1 and 2: a stereo 1 kHz sine at −23 and −33 dBFS reads −23 and −33 LUFS.
near(loudness(sine(20, -23), FS).integrated, -23, 0.1, 'case 1');
near(loudness(sine(20, -33), FS).integrated, -33, 0.1, 'case 2');
near(loudness(sine(20, -23, 997, 2, 44100), 44100).integrated, -23, 0.1, 'case 1 at 44.1 kHz');
// Case 3 and 4: gating (−36 / −23 / −36 dBFS, and −72 / −36 / −23 / −36 / −72).
near(loudness(join(sine(10, -36), sine(60, -23), sine(10, -36)), FS).integrated, -23, 0.1, 'case 3');
near(loudness(join(sine(10, -72), sine(10, -36), sine(60, -23), sine(10, -36), sine(10, -72)), FS).integrated, -23, 0.1, 'case 4');
// Case 5: −26 / −20 / −26 dBFS → −23.
near(loudness(join(sine(20, -26), sine(20.1, -20), sine(20, -26)), FS).integrated, -23, 0.1, 'case 5');
// Momentary and short-term of a steady tone are the tone's level.
{ const r = loudness(sine(10, -18), FS); near(r.momentaryMax, -18, 0.1, 'momentary'); near(r.shortMax, -18, 0.1, 'short-term'); }
// Tech 3342 case 1 and 2: −20 then −30 dBFS → LRA 10; −20 then −15 → 5.
near(loudness(join(sine(20, -20), sine(20, -30)), FS).range, 10, 1, 'LRA case 1');
near(loudness(join(sine(20, -20), sine(20, -15)), FS).range, 5, 1, 'LRA case 2');
// Silence: no loudness.
assert.equal(loudness([new Float32Array(FS * 2), new Float32Array(FS * 2)], FS).integrated, -Infinity);
// True peak: a sine at a quarter of the sample rate, 45° off the samples, has samples at −3 dB
// of its peak; the true peak finds the peak (within 0.5 dB), the sample peak doesn't.
{
  const r = loudness(sine(1, 0, FS / 4, 2, FS, Math.PI / 4), FS);
  near(r.samplePeak, -3.01, 0.05, 'sample peak');
  near(r.truePeak, 0, 0.5, 'true peak');
}

// The limiter: quiet sound passes unchanged (only delayed by `latency`).
{
  const lim = new LimiterCore(FS), x = sine(0.5, -12, 440), y = [new Float32Array(x[0].length), new Float32Array(x[0].length)];
  lim.process(x, y);
  let err = 0;
  for (let i = lim.latency; i < y[0].length; i++) err = Math.max(err, Math.abs(y[0][i] - x[0][i - lim.latency]));
  assert.ok(err < 1e-6, `quiet sound changed by ${err}`);
  assert.equal(lim.latency, Math.round(0.003 * FS) + 5);
}
// Loud sound (noise bursts and a bass, 12 dB over full scale, in blocks of 128 like a worklet):
// nothing comes out above the ceiling in true peak (a little allowance for the gain moving), and
// it gives back the level once the burst ends.
{
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1;
  const n = FS * 3, x = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const burst = i % 24000 < 3000 ? 4 * rnd() : 0, bass = 2 * Math.sin(2 * Math.PI * 55 * i / FS);
    x[0][i] = i < 2 * FS ? burst + bass : 0.1 * Math.sin(2 * Math.PI * 440 * i / FS);
    x[1][i] = i < 2 * FS ? burst * 0.7 - bass : x[0][i];
  }
  const lim = new LimiterCore(FS, { ceiling: -1 }), y = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i += 128) lim.process(x.map(d => d.subarray(i, i + 128)), y.map(d => d.subarray(i, i + 128)));
  const r = loudness(y.map(d => d.subarray(0, 2 * FS + 1000)), FS);
  assert.ok(r.samplePeak <= -1 + 1e-6, `sample peak ${r.samplePeak}`);
  assert.ok(r.truePeak <= -0.7, `true peak ${r.truePeak.toFixed(2)} dBTP over a −1 dB ceiling`);
  const tail = loudness(y.map(d => d.subarray(n - FS / 2)), FS).samplePeak;
  near(tail, -20, 0.1, 'level given back after the burst');
}
// The meter in pieces gives what it gives at once.
{
  const x = join(sine(5, -30), sine(5, -14)), m = new LoudCore(FS);
  for (let i = 0; i < x[0].length; i += 128) m.feed(x.map(d => d.subarray(i, i + 128)));
  near(m.read().integrated, loudness(x, FS).integrated, 0.01, 'streamed integrated');
}
console.log('loudness and limiter: ok');
