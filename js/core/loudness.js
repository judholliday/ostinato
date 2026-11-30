// Loudness (ITU-R BS.1770-4 / EBU R128) and the master limiter, as plain JS with no DOM and no
// Web Audio, so the same code is tested in node (tools/loudtest.mjs) and runs in the AudioWorklet
// (fxworklet.js adds LOUDNESS_WORKLET to its code: 'ost-loud' and 'ost-limit').
//
// Loudness: each channel through the K-weighting filter (a high shelf of +4 dB above ~1.7 kHz,
// then a high-pass at ~38 Hz), mean square summed over the channels (left and right weigh 1),
// L = −0.691 + 10·log10(power), in LUFS. Momentary = the last 400 ms, short-term = the last 3 s,
// integrated = 400 ms blocks every 100 ms, gated at −70 LUFS and then 10 LU under the average of
// what's left; loudness range (LRA) = 10th to 95th percentile of short-term values gated at −70
// and 20 LU under. True peak = the highest level of the signal 4× oversampled, in dBTP.
//
// The limiter (LimiterCore): looks ahead `lookahead` seconds, measures the true peak (the same 4×
// interpolation), and turns the gain down just enough, early enough, that nothing passes the
// ceiling; then lets the gain come back with time constant `release`. No make-up gain: below the
// ceiling it changes nothing but the delay (`latency` samples).

export const LOUD_TARGETS = [-9, -14, -16, -23]; // the render targets offered (LUFS)

// The 4× interpolation for true peak: three phases (¼, ½, ¾ of the way from one sample to the
// next) of a Blackman-windowed sinc, 12 taps each (x[m−5] … x[m+6]), each summing to 1.
export function tpPhases() {
  const out = [];
  for (let p = 1; p < 4; p++) {
    const f = p / 4, h = new Float64Array(12);
    let sum = 0;
    for (let j = 0; j < 12; j++) {
      const t = j - 5 - f, w = 0.42 + 0.5 * Math.cos(Math.PI * t / 6.5) + 0.08 * Math.cos(2 * Math.PI * t / 6.5);
      h[j] = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * w;
      sum += h[j];
    }
    for (let j = 0; j < 12; j++) h[j] /= sum;
    out.push(h);
  }
  return out;
}

// The K-weighting filter's two biquads at sample rate `fs` ([b0, b1, b2, a1, a2] each), from the
// standard's analog prototype (at 48 kHz these are the coefficients printed in BS.1770).
export function kCoefs(fs) {
  let K = Math.tan(Math.PI * 1681.974450955533 / fs), Q = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
  K = Math.tan(Math.PI * 38.13547087602444 / fs); Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  const hp = [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
  return [shelf, hp];
}

// Measures as it goes: feed(channels) with blocks of samples; read() gives the meter's numbers.
// The same class is the 'ost-loud' worklet and loudness() below.
export class LoudCore {
  constructor(fs) {
    this.fs = fs;
    this.hop = Math.round(fs / 10); // 100 ms
    this.k = kCoefs(fs);
    this.ph = tpPhases();
    this.reset();
  }
  reset() {
    this.hops = 0; // 100 ms steps measured
    this.z = [0, 1].map(() => new Float64Array(8));
    this.hist = [0, 1].map(() => new Float64Array(12)); // the last 12 samples, for the true peak
    this.hi = 0;
    this.acc = 0; this.n = 0; // power summed over the current 100 ms
    this.subs = []; // the last 30 sub-blocks' summed power (3 s)
    this.blocks = []; // every 400 ms block's mean power (for integrated)
    this.shorts = []; // every short-term value's mean power (for LRA)
    this.tp = 0; this.tpHop = 0; this.tpLast = 0; // true peak since reset, and in the last 100 ms
    this.peak = 0;
  }
  // Two biquads in series on one sample (direct form I; z holds x1 x2 y1 y2 of each stage).
  kf(x, z) {
    const [s, h] = this.k;
    let y = s[0] * x + s[1] * z[0] + s[2] * z[1] - s[3] * z[2] - s[4] * z[3];
    z[1] = z[0]; z[0] = x; z[3] = z[2]; z[2] = y;
    const v = y;
    y = h[0] * v + h[1] * z[4] + h[2] * z[5] - h[3] * z[6] - h[4] * z[7];
    z[5] = z[4]; z[4] = v; z[7] = z[6]; z[6] = y;
    return y;
  }
  feed(chans) {
    const n = chans[0].length, nc = Math.min(2, chans.length), ph = this.ph;
    for (let i = 0; i < n; i++) {
      let p = 0;
      const hi = this.hi;
      for (let c = 0; c < nc; c++) {
        const x = chans[c][i], y = this.kf(x, this.z[c]);
        p += y * y;
        const h = this.hist[c];
        h[hi] = x;
        let a = Math.abs(x);
        // between the samples 6 and 5 back: taps x[m−5] … x[m+6] with m = 6 back
        for (let q = 0; q < 3; q++) {
          const f = ph[q];
          let s = 0;
          for (let j = 0; j < 12; j++) s += f[j] * h[(hi + 1 + j) % 12];
          a = Math.max(a, Math.abs(s));
        }
        if (a > this.tpHop) this.tpHop = a;
        if (Math.abs(x) > this.peak) this.peak = Math.abs(x);
      }
      this.hi = (hi + 1) % 12;
      this.acc += p;
      if (++this.n === this.hop) this.endHop();
    }
  }
  endHop() {
    this.subs.push(this.acc / this.hop);
    if (this.subs.length > 30) this.subs.shift();
    const L = this.subs.length;
    if (L >= 4) this.blocks.push((this.subs[L - 1] + this.subs[L - 2] + this.subs[L - 3] + this.subs[L - 4]) / 4);
    if (L >= 30) this.shorts.push(this.subs.reduce((a, b) => a + b, 0) / 30);
    this.tpLast = this.tpHop;
    if (this.tpHop > this.tp) this.tp = this.tpHop;
    this.tpHop = 0;
    this.acc = 0; this.n = 0;
    this.hops++;
  }
  static lufs(power) { return power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity; }
  // Gated mean of powers: −70 LUFS, then `rel` LU under the mean of what's left.
  static gated(powers, rel) {
    const abs = powers.filter(p => LoudCore.lufs(p) > -70);
    if (!abs.length) return { level: -Infinity, kept: [] };
    const gate = LoudCore.lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - rel;
    const kept = abs.filter(p => LoudCore.lufs(p) > gate);
    return { level: LoudCore.lufs(kept.reduce((a, b) => a + b, 0) / kept.length), kept };
  }
  read() {
    const s = this.subs, L = s.length, sum = k => s.slice(-k).reduce((a, b) => a + b, 0) / k;
    return {
      momentary: L >= 4 ? LoudCore.lufs(sum(4)) : -Infinity,
      short: L >= 30 ? LoudCore.lufs(sum(30)) : L >= 4 ? LoudCore.lufs(sum(L)) : -Infinity,
      integrated: LoudCore.gated(this.blocks, 10).level,
      truePeak: this.tp > 0 ? 20 * Math.log10(this.tp) : -Infinity,
      truePeakNow: this.tpLast > 0 ? 20 * Math.log10(this.tpLast) : -Infinity,
    };
  }
  range() {
    const { kept } = LoudCore.gated(this.shorts, 20);
    if (kept.length < 2) return 0;
    const v = kept.map(LoudCore.lufs).sort((a, b) => a - b), at = q => v[Math.min(v.length - 1, Math.round(q * (v.length - 1)))];
    return at(0.95) - at(0.1);
  }
}

// A whole recording: { integrated, range, shortMax, momentaryMax, truePeak, samplePeak } (LUFS, LU,
// dBTP, dBFS). Silence is padded on at the end so the true peak's last samples are seen.
export function loudness(chans, fs) {
  const m = new LoudCore(fs);
  let shortMax = -Infinity, momMax = -Infinity;
  const step = m.hop;
  for (let i = 0; i < chans[0].length; i += step) {
    m.feed(chans.map(d => d.subarray(i, Math.min(d.length, i + step))));
    const r = m.read();
    if (m.n === 0) { momMax = Math.max(momMax, r.momentary); if (m.subs.length >= 30) shortMax = Math.max(shortMax, r.short); }
  }
  m.feed(chans.map(() => new Float32Array(16)));
  const r = m.read();
  return {
    integrated: r.integrated, range: m.range(), shortMax, momentaryMax: momMax,
    truePeak: m.tp > 0 || m.tpHop > 0 ? 20 * Math.log10(Math.max(m.tp, m.tpHop)) : -Infinity,
    samplePeak: m.peak > 0 ? 20 * Math.log10(m.peak) : -Infinity,
  };
}

// The master limiter. process(inputs, outputs) on blocks of 1 or 2 channels (mono is limited as
// both). Alignment: detection at sample n covers positions n−6 … n (the sample itself, and the
// interpolated points between n−6 and n−5); the gain needed there is held for W = L + 6 samples
// (a sliding minimum), smoothed by an L-sample moving average (so it is all the way down by the
// time those samples come out, D = L + 5 samples later), and let back up with `release`.
export class LimiterCore {
  constructor(fs, { ceiling = -1, lookahead = 0.003, release = 0.12 } = {}) {
    this.L = Math.max(8, Math.round(lookahead * fs));
    this.D = this.L + 5;
    this.W = this.L + 6;
    this.latency = this.D;
    this.ceil = 10 ** (ceiling / 20);
    this.rel = Math.exp(-1 / (release * fs));
    this.ph = tpPhases();
    this.hist = [new Float64Array(12), new Float64Array(12)];
    this.hi = 0;
    this.dl = [new Float32Array(this.D + 1), new Float32Array(this.D + 1)];
    this.di = 0;
    this.qi = new Int32Array(this.W + 1); this.qv = new Float64Array(this.W + 1); // deque of (index, gain)
    this.qh = 0; this.qt = 0; this.t = 0;
    this.env = 1;
    this.box = new Float64Array(this.L).fill(1); this.bi = 0; this.bsum = this.L;
    this.minGain = 1; // lowest gain since last read (for the meter)
  }
  setCeiling(db) { this.ceil = 10 ** (db / 20); }
  // Gain reduction since the last call, in dB (≤ 0).
  takeReduction() { const g = this.minGain; this.minGain = 1; return 20 * Math.log10(g); }
  process(inp, out) {
    const xl = inp[0], xr = inp[1] || inp[0], n = out[0].length, ph = this.ph;
    const W = this.W, cap = W + 1;
    for (let i = 0; i < n; i++) {
      const a = xl ? xl[i] : 0, b = xr ? xr[i] : 0, hi = this.hi;
      this.hist[0][hi] = a; this.hist[1][hi] = b;
      let pk = Math.max(Math.abs(a), Math.abs(b));
      for (let c = 0; c < 2; c++) {
        const h = this.hist[c];
        for (let q = 0; q < 3; q++) {
          const f = ph[q];
          let s = 0;
          for (let j = 0; j < 12; j++) s += f[j] * h[(hi + 1 + j) % 12];
          if (Math.abs(s) > pk) pk = Math.abs(s);
        }
      }
      this.hi = (hi + 1) % 12;
      const need = pk > this.ceil ? this.ceil / pk : 1;
      // sliding minimum over the last W samples
      const t = this.t++;
      while (this.qt !== this.qh && this.qv[(this.qt + cap - 1) % cap] >= need) this.qt = (this.qt + cap - 1) % cap;
      this.qi[this.qt] = t; this.qv[this.qt] = need; this.qt = (this.qt + 1) % cap;
      while (this.qi[this.qh] <= t - W) this.qh = (this.qh + 1) % cap;
      const m = this.qv[this.qh];
      this.env = m < this.env ? m : m + (this.env - m) * this.rel;
      this.bsum += this.env - this.box[this.bi];
      this.box[this.bi] = this.env;
      this.bi = (this.bi + 1) % this.L;
      if (this.bi === 0) { let s = 0; for (const v of this.box) s += v; this.bsum = s; } // no drift
      const g = Math.min(1, this.bsum / this.L);
      if (g < this.minGain) this.minGain = g;
      // the delayed audio out, with that gain
      const di = this.di, j = (di + 1) % (this.D + 1);
      this.dl[0][di] = a; this.dl[1][di] = b;
      out[0][i] = this.dl[0][j] * g;
      if (out[1]) out[1][i] = this.dl[1][j] * g;
      this.di = j;
    }
  }
}

// The worklet processors (registered by fxworklet.js, which adds this text to its module).
const PROCESSORS = `
class LoudProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.m = new LoudCore(sampleRate);
    this.port.onmessage = e => { if (e.data === 'reset') this.m.reset(); };
  }
  process([inp]) {
    const before = this.m.hops;
    this.m.feed(inp && inp.length ? inp : [new Float32Array(128)]);
    if (this.m.hops !== before) this.port.postMessage(this.m.read());
    return true;
  }
}
registerProcessor('ost-loud', LoudProcessor);
class LimitProcessor extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.l = new LimiterCore(sampleRate, o.processorOptions || {});
    this.n = 0;
    this.port.onmessage = e => { if (typeof e.data?.ceiling === 'number') this.l.setCeiling(e.data.ceiling); };
  }
  process(inputs, [out]) {
    const inp = inputs[0] && inputs[0].length ? inputs[0] : [];
    this.l.process(inp, out);
    this.n += out[0].length;
    if (this.n >= sampleRate / 10) { this.n = 0; this.port.postMessage({ reduction: this.l.takeReduction() }); }
    return true;
  }
}
registerProcessor('ost-limit', LimitProcessor);
`;
export const LOUDNESS_WORKLET = [tpPhases, kCoefs, LoudCore, LimiterCore].map(f => f.toString()).join('\n') + PROCESSORS;
