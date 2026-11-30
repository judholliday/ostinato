// The Wavetable module's tables (no DOM, no audio: runs in node for the tests and, as source
// text, inside the AudioWorklet, fxworklet.js 'ost-wavetable'). Every table is made here from
// a recipe (no recorded or copied wave data): 64 waves, each a spectrum (cosine and sine amount
// per harmonic), turned into band-limited copies for playback: one per half octave of pitch
// ("levels"), each holding only the harmonics that stay under half the sample rate at the top of
// its range, so high notes don't alias (as Serum and Vital do it: mipmaps made by inverse FFT).
//
// After the PPG Wave: 64 waves to a table, the in-between waves of some tables made by
// interpolating a few key waves (the PPG stored only every 8th wave or so and filled in the rest),
// waves point-symmetric (sine phases only), and 'Digital' 8-bit / 6-bit versions: the wave held
// in 128 (or 64) steps of 256 (or 64) levels, as the PPG's 8-bit converters played it. Those
// steps add harmonics (all whole multiples of the note, since the wave repeats exactly) and the
// band-limiting keeps the ones under half the sample rate, so it is gritty but never inharmonic.

export const WT_TABLES = ['harmonics', 'pulse', 'resonant', 'vocal', 'sync', 'odd-even', 'bell', 'digital'];
export const WT_LOFI = ['clean', '8-bit', '6-bit'];
export const WT_WAVES = 64;
export const WT_MAXH = 512; // harmonics kept for the lowest notes (an A0 then reaches 14 kHz)
// The harmonic heard as the note: 1, except the bell, whose partials are whole multiples of a
// pitch four octaves under it (so they can sit at a bell's uneven ratios).
export const WT_BASE = { bell: 16 };

// In-place radix-2 FFT (inverse = true: e^{+i}, unscaled).
export function wtFft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// One cycle (2048 points) → its spectrum {a: cosine, b: sine}, harmonics 0..WT_MAXH, DC dropped.
export function wtAnalyse(x) {
  const N = x.length, re = Float64Array.from(x), im = new Float64Array(N);
  wtFft(re, im, false);
  const a = new Float64Array(WT_MAXH + 1), b = new Float64Array(WT_MAXH + 1);
  for (let k = 1; k <= WT_MAXH && k < N / 2; k++) { a[k] = 2 * re[k] / N; b[k] = -2 * im[k] / N; }
  return { a, b };
}

// A spectrum → one cycle of N points with harmonics up to H.
export function wtSynth(s, N, H) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let k = 1; k <= H && k < N / 2; k++) {
    re[k] = s.a[k] / 2; im[k] = -s.b[k] / 2;
    re[N - k] = s.a[k] / 2; im[N - k] = s.b[k] / 2;
  }
  wtFft(re, im, true);
  return re;
}

// A small seeded random generator, so the 'digital' table is the same every time.
export function wtRandom(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// The recipe: wave w (0..63) of a table as a spectrum.
export function wtSpectrum(name, w) {
  const H = WT_MAXH, a = new Float64Array(H + 1), b = new Float64Array(H + 1), u = w / (WT_WAVES - 1);
  const fromWave = f => { const x = new Float64Array(2048); for (let i = 0; i < 2048; i++) x[i] = f(i / 2048); return wtAnalyse(x); };
  switch (name) {
    case 'pulse': { // a pulse from square (50%) to a thin 3% needle, DC taken out
      const d = 0.5 * Math.pow(0.06, u);
      return fromWave(t => (t < d ? 1 : -1));
    }
    case 'resonant': { // a saw with a resonant peak climbing from the 1st harmonic to the 64th
      const c = Math.pow(2, 6 * u);
      for (let k = 1; k <= H; k++) b[k] = (1 + 7 * Math.exp(-Math.pow(Math.log2(k / c), 2) / (2 * 0.18 * 0.18))) / k;
      break;
    }
    case 'vocal': { // a buzz through the formants of A E I O U in turn (fixed to the harmonics, as C3 would sing them)
      const V = [[800, 1150, 2900], [400, 1600, 2700], [350, 2300, 3000], [450, 800, 2830], [325, 700, 2530]], G = [1, 0.5, 0.25], BW = [80, 90, 120];
      const x = u * 4, i = Math.min(3, Math.floor(x)), f = x - i;
      const F = [0, 1, 2].map(j => V[i][j] + (V[i + 1][j] - V[i][j]) * f);
      for (let k = 1; k <= H; k++) {
        const hz = k * 130.81;
        let e = 0.03;
        for (let j = 0; j < 3; j++) e += G[j] / (1 + Math.pow((hz - F[j]) / (BW[j] / 2), 2));
        b[k] = e / Math.sqrt(k);
      }
      break;
    }
    case 'sync': { // a saw restarted every cycle, its own pitch rising from the note to three octaves up
      const r = Math.pow(8, u);
      return fromWave(t => 2 * ((r * t) % 1) - 1);
    }
    case 'odd-even': { // hollow odd harmonics (a square), through all of them (a saw), to the octave-y even ones
      const odd = Math.min(1, 2 - 2 * u), even = Math.min(1, 2 * u);
      for (let k = 1; k <= H; k++) b[k] = (k === 1 ? 1 : k % 2 ? odd : even) / k;
      break;
    }
    case 'bell': { // a pure tone gaining a bell's partials one by one (hum, tierce, quint, nominal…), at their uneven ratios
      const R = [1, 0.5, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796, 8.215], A = [1, 0.6, 0.5, 0.45, 0.5, 0.35, 0.3, 0.3, 0.25, 0.2, 0.15, 0.12];
      R.forEach((r, i) => { const g = i ? Math.min(1, Math.max(0, u * 11.5 - (i - 1))) : 1; b[Math.round(16 * r)] += A[i] * g; });
      break;
    }
    case 'digital': { // eight random key waves (harmonics 1-48), the waves between them interpolated, as the PPG built its tables
      const key = j => { const rnd = wtRandom(9001 + j), s = new Float64Array(H + 1); for (let k = 1; k <= 48; k++) s[k] = (rnd() < 0.55 ? Math.pow(rnd(), 2) : 0) / Math.sqrt(k) * (rnd() < 0.5 ? 1 : -1); s[1] = Math.max(Math.abs(s[1]), 0.5); return s; };
      const x = u * 7, j = Math.min(6, Math.floor(x)), f = x - j, s0 = key(j), s1 = key(j + 1);
      for (let k = 1; k <= H; k++) b[k] = s0[k] + (s1[k] - s0[k]) * f;
      break;
    }
    default: { // 'harmonics': a sine gaining harmonics one at a time (each 1/k) until it is a bright saw (256 of them)
      const K = Math.pow(256, u);
      for (let k = 1; k <= H && k < K + 1; k++) b[k] = Math.min(1, K - k + 1) / k;
    }
  }
  return { a, b };
}

// The playback levels: harmonics allowed H (half-octave steps from WT_MAXH down to 1) and the
// cycle's length N (≥ 32 points per cycle of the top harmonic up to 2048, so linear interpolation's
// images stay about 60 dB down).
export function wtLevels() {
  const out = [];
  for (let j = 0; ; j++) {
    const H = Math.max(1, Math.floor(WT_MAXH * Math.pow(2, -j / 2)));
    if (out.length && out[out.length - 1].H === H) { if (H === 1) break; continue; }
    let N = 64;
    while (N < 32 * H && N < 2048) N *= 2;
    out.push({ H, N });
    if (H === 1) break;
  }
  return out;
}

// A whole table, ready to play: { base, levels: [{H, N, data: Float32Array(64 × (N + 1))}] }
// (each wave's cycle with its first point repeated at the end). Every wave is scaled to a saw's
// loudness (RMS 1/√3), or less when that would take its peak past 1. 'lofi': '8-bit' holds the
// wave in 128 steps of 256 levels, '6-bit' in 64 steps of 64 levels (the 'digital' table is
// always at least 8-bit).
export function wtBuild(name, lofi) {
  const levels = wtLevels().map(l => ({ ...l, data: new Float32Array(WT_WAVES * (l.N + 1)) }));
  if (name === 'digital' && lofi !== '6-bit') lofi = '8-bit';
  const steps = lofi === '8-bit' ? 128 : lofi === '6-bit' ? 64 : 0, q = lofi === '8-bit' ? 127.5 : 31.5;
  for (let w = 0; w < WT_WAVES; w++) {
    let s = wtSpectrum(name, w);
    const full = wtSynth(s, 2048, WT_MAXH);
    let rms = 0, pk = 0;
    for (const v of full) { rms += v * v; if (Math.abs(v) > pk) pk = Math.abs(v); }
    rms = Math.sqrt(rms / 2048);
    let g = Math.min(1 / Math.sqrt(3) / (rms || 1), 1 / (pk || 1));
    if (steps) {
      // Hold each of `steps` points, rounded to the converter's levels, then analyse that.
      const x = new Float64Array(2048), per = 2048 / steps;
      for (let i = 0; i < 2048; i++) { const v = full[Math.floor(i / per) * per] * g; x[i] = Math.round(v * q) / q; }
      s = wtAnalyse(x); g = 1;
    }
    for (const l of levels) {
      const c = wtSynth(s, l.N, l.H), o = w * (l.N + 1);
      for (let i = 0; i < l.N; i++) l.data[o + i] = c[i] * g;
      l.data[o + l.N] = l.data[o];
    }
  }
  return { base: WT_BASE[name] || 1, levels };
}

// The worklet processor (source text, put into fxworklet.js's code with the functions above).
const PROCESSOR = String.raw`
const wtCache = new Map();
function wtGet(name, lofi) {
  const key = name + '|' + lofi;
  if (!wtCache.has(key)) wtCache.set(key, wtBuild(name, lofi));
  return wtCache.get(key);
}
// The Wavetable module, one node per note (engine.js buildVoice): 'freq' Hz moved by 'detune'
// cents (bend, glide, pitch modulation), 'position' 0-1 through the table's 64 waves, smooth
// (the two nearest waves crossfaded) or stepped (the nearest, switched with a 1 ms crossfade).
// Unison copies inside (each its own detune, drift, start and place left to right). Input = FM (Hz).
class WavetableVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'freq', defaultValue: 261.63, automationRate: 'k-rate' }, { name: 'detune', defaultValue: 0 },
      { name: 'position', defaultValue: 0 }, { name: 'spread', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.t = wtGet(q.table || 'harmonics', q.lofi || 'clean');
    this.warm = !!q.warm; // only made to build the table ahead of the first note
    this.start = Math.round((q.start || 0) * sampleRate);
    this.stepped = q.scan === 'stepped';
    const n = this.n = Math.max(1, q.n || 1);
    this.ph = Float64Array.from({ length: n }, (_, k) => (q.phases && q.phases[k]) || 0);
    this.off = Float64Array.from({ length: n }, (_, k) => (n === 1 ? 0 : k / (n - 1) * 2 - 1));
    this.tilt = Float64Array.from({ length: n }, (_, k) => (q.tilt && q.tilt[k]) || 0);
    this.gl = new Float64Array(n); this.gr = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      if (n === 1) { this.gl[k] = this.gr[k] = 1; continue; }
      const pan = (k / (n - 1) * 2 - 1) * 0.8 * (k % 2 ? -1 : 1), th = (pan + 1) * Math.PI / 4, g = Math.sqrt(2 / n);
      this.gl[k] = g * Math.cos(th); this.gr[k] = g * Math.sin(th);
    }
    // Drift's slow wander, per copy: ±4 cents × drift, eased between random points 0.6 s apart.
    this.drift = q.drift || 0;
    this.wa = Float64Array.from({ length: n }, () => Math.random() * 2 - 1);
    this.wb = Float64Array.from({ length: n }, () => Math.random() * 2 - 1);
    this.wt = Float64Array.from({ length: n }, () => Math.random());
    this.cur = Int32Array.from({ length: n }, () => -1); this.prev = new Int32Array(n); this.xf = new Float64Array(n);
    this.inc = new Float64Array(n);
  }
  process([inp], [out], p) {
    if (this.warm || currentTime > p.stopAt[0]) return false;
    const L = out[0], R = out[1] || out[0], len = L.length, n = this.n, t = this.t, W = 64;
    const fm = inp && inp[0], det = p.detune, pos = p.position, f0 = p.freq[0] / t.base, sp = p.spread[0];
    const dStill = det.length === 1;
    let dMax = det[0];
    if (!dStill) for (let i = 1; i < len; i++) if (det[i] > dMax) dMax = det[i];
    const blk = len / sampleRate;
    for (let i = 0; i < len; i++) { L[i] = 0; R[i] = 0; }
    for (let k = 0; k < n; k++) {
      if (this.drift > 0) { this.wt[k] += blk / 0.6; if (this.wt[k] >= 1) { this.wt[k] -= 1; this.wa[k] = this.wb[k]; this.wb[k] = Math.random() * 2 - 1; } }
      const e = (1 - Math.cos(Math.PI * this.wt[k])) / 2, cents = sp * this.off[k] + this.tilt[k] + 4 * this.drift * (this.wa[k] + (this.wb[k] - this.wa[k]) * e);
      const fk = f0 * Math.pow(2, cents / 1200);
      // The level: the most harmonics that stay under half the sample rate at this block's highest pitch.
      const top = Math.abs(fk * Math.pow(2, dMax / 1200)), hMax = 0.5 * sampleRate / Math.max(top, 1e-6);
      if (hMax < 1) continue;
      let lv = t.levels[t.levels.length - 1];
      for (const l of t.levels) if (l.H <= hMax) { lv = l; break; }
      const N = lv.N, d = lv.data, S = N + 1, gl = this.gl[k], gr = this.gr[k];
      let ph = this.ph[k], inc = fk / sampleRate * (dStill ? Math.pow(2, det[0] / 1200) : 1);
      for (let i = 0; i < len; i++) {
        if (currentFrame + i < this.start) continue;
        let step = dStill ? inc : fk * Math.pow(2, det[i] / 1200) / sampleRate;
        if (fm) step += fm[i] / t.base / sampleRate;
        ph += step; ph -= Math.floor(ph);
        const x = ph * N, j = x | 0, fx = x - j;
        const P = Math.min(1, Math.max(0, pos.length > 1 ? pos[i] : pos[0])) * (W - 1);
        let v;
        if (this.stepped) {
          const w = Math.round(P);
          if (this.cur[k] < 0) this.cur[k] = w;
          else if (w !== this.cur[k]) { this.prev[k] = this.cur[k]; this.cur[k] = w; this.xf[k] = 1; }
          let o = this.cur[k] * S;
          v = d[o + j] + fx * (d[o + j + 1] - d[o + j]);
          if (this.xf[k] > 0) {
            o = this.prev[k] * S;
            const u = d[o + j] + fx * (d[o + j + 1] - d[o + j]), x2 = this.xf[k];
            v = v * (1 - x2) + u * x2; this.xf[k] = Math.max(0, x2 - 1 / 48);
          }
        } else {
          const w0 = Math.min(W - 2, P | 0), fw = P - w0, o0 = w0 * S, o1 = o0 + S;
          const a = d[o0 + j] + fx * (d[o0 + j + 1] - d[o0 + j]), b = d[o1 + j] + fx * (d[o1 + j + 1] - d[o1 + j]);
          v = a + (b - a) * fw;
        }
        L[i] += v * gl; R[i] += v * gr;
      }
      this.ph[k] = ph;
    }
    return true;
  }
}
registerProcessor('ost-wavetable', WavetableVoice);
`;
export const WAVETABLE_WORKLET = [wtFft, wtAnalyse, wtSynth, wtRandom, wtSpectrum, wtLevels, wtBuild].map(f => f.toString()).join('\n')
  + `\nconst WT_MAXH = ${WT_MAXH}, WT_WAVES = ${WT_WAVES}, WT_BASE = ${JSON.stringify(WT_BASE)};\n` + PROCESSOR;
