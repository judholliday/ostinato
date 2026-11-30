// Fingerprints of factory sounds, to catch engine changes that change saved sounds without meaning
// to (docs/sound-format.md). Each sound plays a fixed phrase offline with Drift off; its level, peak
// and octave-band spectrum are averaged over RUNS renders (noise, random LFOs and start phases still
// vary), and the spread between renders is kept, so a sound only counts as moved when it moved by
// more than TOLERANCE dB beyond that. Run by tools/fingerprint.html; the baseline is
// tools/fingerprints.json.
import { render, SR } from './labrender.js';
import { FACTORY } from '../js/lab/sounds.js';
import { fft } from '../js/core/spectral.js';

export const SOUNDS = ['Analog Brass', 'Square Bass', 'Grand Piano', 'Ghost Piano', '808 Kit', 'Rock Kit', 'B3 Jazz', 'FM Tine 80s', 'Glass Bell',
  'String Ensemble', 'Frozen Piano', 'Shimmer Wash', 'Acid Steps', 'Saw Arp', 'Rosewood Bars', 'Melted Piano', 'Feedback Guitar', 'P5 Sync I', 'Nylon Pluck'];
export const RUNS = 5, SECS = 5, TOLERANCE = 1;
export const BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]; // octave centres, Hz

// A chord, then a short melody, then the tail; drums get kick, snare and hats.
const PITCHED = [[48, 90, 0.05, 1], [55, 90, 0.05, 1], [64, 90, 0.05, 1], [60, 110, 1.3, 0.25], [64, 70, 1.6, 0.25], [67, 100, 1.9, 0.25], [72, 120, 2.2, 0.5]];
const DRUMS = [[36, 120, 0.05, 0.1], [42, 80, 0.3, 0.1], [38, 110, 0.55, 0.1], [42, 60, 0.8, 0.1], [36, 100, 1.05, 0.1], [36, 70, 1.3, 0.1], [38, 127, 1.55, 0.1], [46, 90, 1.8, 0.1]];

const dB = p => 10 * Math.log10(p + 1e-20);
const r1 = v => Math.round(v * 10) / 10;
function measure(L, R) {
  let s = 0, pk = 0;
  for (let i = 0; i < L.length; i++) { s += L[i] * L[i] + R[i] * R[i]; pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i])); }
  const N = 4096, bands = BANDS.map(() => 0), re = new Float64Array(N), im = new Float64Array(N);
  for (let at = 0; at + N <= L.length; at += N) for (const x of [L, R]) {
    for (let i = 0; i < N; i++) { re[i] = x[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const f = k * SR / N, b = BANDS.findIndex(c => f >= c / Math.SQRT2 && f < c * Math.SQRT2);
      if (b >= 0) bands[b] += re[k] * re[k] + im[k] * im[k];
    }
  }
  const total = bands.reduce((a, b) => a + b, 0);
  return { level: dB(s / (2 * L.length)), peak: 20 * Math.log10(pk + 1e-10), bands: bands.map(b => dB(b / total)) }; // bands: dB of the whole
}

export async function fingerprint(name) {
  const raw = FACTORY.find(p => p.name === name);
  if (!raw) return { missing: true };
  const patch = { ...raw, drift: 0 }, drums = raw.type === 'Drums';
  const runs = [];
  for (let k = 0; k < RUNS; k++) { const [L, R] = await render(patch, drums ? DRUMS : PITCHED, SECS); runs.push(measure(L, R)); }
  const avg = f => r1(runs.reduce((a, m) => a + f(m), 0) / RUNS), spread = f => r1(Math.max(...runs.map(f)) - Math.min(...runs.map(f)));
  return { level: avg(m => m.level), peak: avg(m => m.peak), bands: BANDS.map((_, b) => avg(m => m.bands[b])),
    spread: { level: spread(m => m.level), peak: spread(m => m.peak), bands: BANDS.map((_, b) => spread(m => m.bands[b])) } };
}

// What moved between a baseline and a new fingerprint: sentences, empty = the same. Bands under
// -40 dB of the whole are ignored (their level is mostly noise).
export function compare(base, now) {
  if (now.missing) return ['no longer a factory sound'];
  if (!base) return ['not in the baseline'];
  const out = [], tol = (a, b) => TOLERANCE + Math.max(a, b);
  const d = (x, y) => r1(y - x), say = v => `${v > 0 ? '+' : ''}${v} dB`;
  if (Math.abs(d(base.level, now.level)) > tol(base.spread.level, now.spread.level)) out.push(`level ${say(d(base.level, now.level))}`);
  if (Math.abs(d(base.peak, now.peak)) > tol(base.spread.peak, now.spread.peak)) out.push(`peak ${say(d(base.peak, now.peak))}`);
  BANDS.forEach((f, b) => {
    if (Math.max(base.bands[b], now.bands[b]) < -40) return;
    const v = d(base.bands[b], now.bands[b]);
    if (Math.abs(v) > tol(base.spread.bands[b], now.spread.bands[b]) + 0.5) out.push(`${f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`} band ${say(v)}`);
  });
  return out;
}
