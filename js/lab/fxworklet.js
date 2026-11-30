// Things that work sample by sample, run in an AudioWorklet (one module per AudioContext, loaded
// on demand by ensureFx): the Bitcrusher, Stutter and Freeze effects (buildEffect in the engine)
// and Grain delay, the String, Piano and Resonator voices (buildVoice), plus the Rotary's speed changes.
// The Wavetable voice ('ost-wavetable') is in wavetables.js, added to this code when it loads.
import { WAVETABLE_WORKLET } from './wavetables.js';
import { LOUDNESS_WORKLET } from '../core/loudness.js'; // the master's limiter and loudness meter
const CODE = `
// Bitcrusher: fewer bits (coarser steps) and a lower sample rate (each sample held for 'hold').
class Crush extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'bits', defaultValue: 8, automationRate: 'k-rate' }, { name: 'hold', defaultValue: 1, automationRate: 'k-rate' }]; }
  constructor() { super(); this.n = []; this.v = []; }
  process([inp], [out], p) {
    const step = 2 / 2 ** Math.max(1, p.bits[0]), hold = Math.max(1, Math.round(p.hold[0]));
    for (let c = 0; c < out.length; c++) {
      const x = inp[c] || inp[0], y = out[c];
      if (!x) { y.fill(0); continue; }
      let n = this.n[c] || 0, v = this.v[c] || 0;
      for (let i = 0; i < y.length; i++) {
        if (n <= 0) { v = Math.round(x[i] / step) * step; n = hold; }
        n--;
        y[i] = v;
      }
      this.n[c] = n; this.v[c] = v;
    }
    return true;
  }
}
registerProcessor('ost-crush', Crush);

// A few seconds of the input, kept round and round, for Stutter and Freeze.
class Ring {
  constructor(secs) { this.len = Math.ceil(secs * sampleRate); this.b = [new Float32Array(this.len), new Float32Array(this.len)]; this.w = 0; }
  push(inp, n) {
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) this.b[c][this.w] = (inp[c] || inp[0])?.[i] || 0;
      this.w = (this.w + 1) % this.len;
    }
  }
  // The last 'n' samples written, before position 'back' samples ago.
  last(n, back = 0) {
    return this.b.map(ch => Float32Array.from({ length: n }, (_, i) => ch[((this.w - back - n + i) % this.len + this.len) % this.len]));
  }
}
const FADE = 96; // samples of fade at each join, so slices don't click

// Stutter: time is cut into slices of 'size'; at each slice, with probability 'chance', the slice
// that just played is repeated 'repeats' times instead of the input (a beat-repeat). With chance
// 'reverse' a run of repeats plays backwards; 'fade' makes each repeat quieter than the last.
class Stutter extends AudioWorkletProcessor {
  static get parameterDescriptors() { return ['size:0.125', 'chance:0.25', 'repeats:3', 'reverse:0', 'fade:0'].map(d => { const [name, v] = d.split(':'); return { name, defaultValue: +v, automationRate: 'k-rate' }; }); }
  constructor() { super(); this.ring = new Ring(1.2); this.pos = 0; this.slice = null; this.left = 0; this.back = false; this.gain = 1; this.step = 0; }
  process([inp], [out], p) {
    const n = out[0].length, size = Math.max(64, Math.round(Math.min(1, p.size[0]) * sampleRate));
    for (let i = 0; i < n; i++) {
      if (this.pos >= size) {
        this.pos = 0;
        if (this.left > 0) { this.left--; this.gain *= this.step; }
        else if (Math.random() < p.chance[0]) {
          const r = Math.max(1, Math.round(p.repeats[0]));
          this.slice = this.ring.last(size); this.left = r; this.back = Math.random() < p.reverse[0];
          this.gain = 1; this.step = Math.pow(Math.max(1e-3, 1 - p.fade[0]), 1 / r); // after r repeats: 1 - fade of the level
        } else this.slice = null;
        if (!this.left) this.slice = null;
      }
      for (let c = 0; c < out.length; c++) {
        const x = (inp[c] || inp[0])?.[i] || 0;
        let y = x;
        if (this.slice && this.slice[0].length === size) {
          const s = this.slice[c] || this.slice[0], k = this.pos;
          // Fade the repeat in and out at the slice's ends.
          const g = Math.min(1, k / FADE, (size - k) / FADE);
          y = s[this.back ? size - 1 - k : k] * g * this.gain + x * (1 - g);
        }
        out[c][i] = y;
      }
      this.pos++;
      // Record the input as it is, so repeats are of what was played.
      for (let c = 0; c < 2; c++) this.ring.b[c][this.ring.w] = (inp[c] || inp[0])?.[i] || 0;
      this.ring.w = (this.ring.w + 1) % this.ring.len;
    }
    return true;
  }
}
registerProcessor('ost-stutter', Stutter);

// Roll (the Sequencer's performance pad): while 'on' is 1, the slice that starts where it was
// switched on, 'size' seconds long, repeats until it's switched off. 'back' (seconds, read when it
// switches on) starts the slice that much earlier, from what just played (the page snaps a press a
// little after a beat back to the beat). Until the slice has played once you hear the input itself
// (it's being recorded), so the hit at the slice's start is the one that repeats. Changing 'size'
// while rolling plays the start of what was recorded at the new length. 'mix' 1 = repeats only,
// 0 = repeats under the input at equal level. Fades in and out over FADE samples.
class Roll extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'on', defaultValue: 0, automationRate: 'k-rate' }, { name: 'size', defaultValue: 0.125, automationRate: 'k-rate' }, { name: 'mix', defaultValue: 1, automationRate: 'k-rate' }, { name: 'back', defaultValue: 0, automationRate: 'k-rate' }]; }
  constructor() { super(); this.len = 2 * sampleRate; this.rec = [new Float32Array(this.len), new Float32Array(this.len)]; this.ring = new Ring(0.5); this.t = 0; this.g = 0; this.on = false; }
  process([inp], [out], p) {
    const n = out[0].length, on = p.on[0] > 0.5, size = Math.max(256, Math.min(this.len, Math.round(p.size[0] * sampleRate))), mix = p.mix[0];
    if (on && !this.on) {
      // Start from 'back' ago: what played since then is the start of the slice.
      const b = Math.max(0, Math.min(this.ring.len - 1, Math.round(p.back[0] * sampleRate)));
      const past = this.ring.last(b);
      for (let c = 0; c < 2; c++) this.rec[c].set(past[c]);
      this.t = b;
    }
    this.on = on;
    for (let i = 0; i < n; i++) {
      this.g += ((on ? 1 : 0) - this.g) / FADE; // a short fade in and out of the roll
      let k = 0, rolling = false;
      if (this.g > 1e-4) {
        if (on && this.t < this.len) for (let c = 0; c < 2; c++) this.rec[c][this.t] = (inp[c] || inp[0])?.[i] || 0;
        rolling = this.t >= size;
        k = this.t % size;
        this.t++;
      }
      // The end of each repeat fades out, so the loop doesn't click; the start only fades in over
      // eight samples, which keeps the hit's attack (it's usually right there).
      const w = Math.min(1, k / 8, (size - k) / FADE);
      for (let c = 0; c < out.length; c++) {
        const x = (inp[c] || inp[0])?.[i] || 0;
        if (!rolling) { out[c][i] = x; continue; }
        // At mix 0 the repeats and the input are both at -3 dB.
        const r = (this.rec[c] ? this.rec[c][k] * w : 0) * (1 - 0.29 * (1 - mix)), under = x * 0.71 * (1 - mix);
        out[c][i] = x * (1 - this.g) + this.g * (r + under);
      }
    }
    this.ring.push(inp, n);
    return true;
  }
}
registerProcessor('ost-roll', Roll);

// Freeze: while 'frozen' is 1, the last 'size' seconds before it was switched on loop forever
// (their end crossfaded into their start); while 0, the input passes. 20 ms fades between.
class Freeze extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'frozen', defaultValue: 0, automationRate: 'k-rate' }, { name: 'size', defaultValue: 0.4, automationRate: 'k-rate' }]; }
  constructor() { super(); this.ring = new Ring(2.2); this.loop = null; this.pos = 0; this.g = 0; this.was = 0; }
  capture(size) {
    const n = Math.max(512, Math.round(Math.min(2, size) * sampleRate)), x = Math.round(n * 0.25);
    const raw = this.ring.last(n + x);
    // Equal-power crossfade: the end blends into the start, so the loop has no seam.
    this.loop = raw.map(ch => Float32Array.from({ length: n }, (_, i) => {
      if (i >= x) return ch[i + x];
      const t = i / x;
      return ch[i + x] * Math.sin(t * Math.PI / 2) + ch[i + n] * Math.cos(t * Math.PI / 2);
    }));
    this.pos = 0;
  }
  process([inp], [out], p) {
    const n = out[0].length, frozen = p.frozen[0] > 0.5, step = 1 / (0.02 * sampleRate);
    if (frozen && !this.was) this.capture(p.size[0]);
    this.was = frozen;
    for (let i = 0; i < n; i++) {
      this.g = Math.max(0, Math.min(1, this.g + (frozen ? step : -step)));
      for (let c = 0; c < out.length; c++) {
        const x = (inp[c] || inp[0])?.[i] || 0;
        const l = this.loop ? (this.loop[c] || this.loop[0])[this.pos] : 0;
        out[c][i] = x * (1 - this.g) + l * this.g;
      }
      if (this.loop) this.pos = (this.pos + 1) % this.loop[0].length;
      for (let c = 0; c < 2; c++) this.ring.b[c][this.ring.w] = (inp[c] || inp[0])?.[i] || 0;
      this.ring.w = (this.ring.w + 1) % this.ring.len;
    }
    return true;
  }
}
registerProcessor('ost-freeze', Freeze);

// String: a plucked, picked or struck string (Karplus-Strong waveguide). Per string: a delay line
// one period long; each pass through the loop goes through a fractional-delay allpass (exact
// tuning), up to 24 dispersion allpasses (stiffness: upper partials sharp, as on a piano,
// fitted per note), a one-pole low-pass (highs die first) and a gain that sets the decay time. The
// strings of a note share a bridge that couples them (two-stage decay).
// The excitation (the pluck or the hammer) is fed in at the note's start, with a comb at the
// strike position (striking at 1/n of the length mutes every n-th harmonic). One to three strings
// per note can be detuned against each other (a piano's unison chorus). 'damp' (set to 1 at
// release) brings in the damper: the decay becomes 'release' seconds.
// Options: { freq, start (s), vel (0-1), excite, position, brightness, decay, highs, keydecay, coupling, stiffness, knock,
// strings, detune (cents), release, velocity }. Params: detune (cents: pitch bend, glide), damp.
// A felt piano hammer striking the string, simulated (at twice the sample rate) to get the force
// it puts on the string over time: the hammer (mass M, moving at v0) compresses the felt, which
// pushes back with F = K × compression^p (felt stiffens the harder it's squeezed, so harder blows
// give shorter, sharper, brighter pulses); the force sends waves both ways along the string, and
// the wave reflected back from the near end (the agraffe) meets the hammer again, which is what
// throws it off the string (several bumps in the treble). Hammer masses, felt stiffness and string
// impedances are interpolated across the keyboard from Chaigne & Askenfelt's models of a grand
// (C2, C4, C7); the strike point moves from 1/8 of the string towards 1/14 in the top octaves
// (Conklin). Velocity sets the hammer's speed (about 0.5 m/s pianissimo to 5 m/s fortissimo),
// Brightness the felt's hardness. Returns the force as the velocity wave it sends down the string (in units of 2.5 m/s).
function hammerForce(freq, vel, o) {
  const key = 69 + 12 * Math.log2(freq / 440), at = (vals, lowest = 0) => { // interpolate C2-C4-C7 by note (log values)
    const note = Math.max(lowest, key), [n0, n1, n2] = [36, 60, 96], [a, b, c] = vals.map(Math.log);
    const t = note <= n1 ? (note - n0) / (n1 - n0) : (note - n1) / (n2 - n1);
    return Math.exp(note <= n1 ? a + (b - a) * t : b + (c - b) * t);
  };
  const strings = Math.max(1, Math.min(3, Math.round(o.strings || 1)) - (o.unacorda ? 1 : 0));
  const M = at([4.9e-3, 2.97e-3, 2.2e-3]), p = Math.min(3.5, Math.max(2, at([2.3, 2.5, 3.0])));
  // Una corda (the soft pedal) shifts the action so the hammer strikes one string fewer, with
  // felt that hasn't been packed hard by playing: softer.
  const K = at([4e8, 4.5e9, 1e12]) * 4 ** (2 * ((o.brightness ?? 0.6) - 0.6)) * (o.unacorda ? 0.5 : 1);
  const Z = at([3.0 * 2, 1.62 * 3, 1.47 * 3], 36) * strings / 3; // the strings' impedance, all struck together (a grand has 2 strings at C2, 3 above)
  const beta = Math.max(0.02, Math.min(0.5, (o.position ?? 0.125) * (key > 69 ? 0.57 ** Math.min(1, (key - 69) / 39) : 1)));
  const depth = o.velocity ?? 0.7, v0 = 5 * 10 ** (-VEL_RANGE * depth * (1 - vel));
  const sr2 = 2 * sampleRate, dt = 1 / sr2, P2 = sr2 / freq, Dl = Math.max(1, Math.round(beta * P2)), Dr = Math.max(1, Math.round((1 - beta) * P2));
  const max = Math.round(0.03 * sr2), outL = new Float64Array(max), outR = new Float64Array(max), F = new Float64Array(max);
  // Felt is hysteretic (Stulov): it pushes back harder while being squeezed than while recovering,
  // F = K (c^p + α d(c^p)/dt), so the pulse rises fast and falls slowly, and its spectrum has no
  // deep nulls (a symmetric pulse left a 20 dB hole around 2 kHz at C4).
  const alpha = globalThis.HYSTERESIS != null ? HYSTERESIS : at([3e-4, 3e-4, 1e-5]); // fitted to the Iowa grand (C2, C4; less up to C7)
  let yh = 0, vh = v0, ys = 0, n = 0, cp0 = 0;
  for (; n < max; n++) {
    const comp = yh - ys, cp = comp > 0 ? comp ** p : 0, f = comp > 0 ? Math.max(0, K * (cp + alpha * (cp - cp0) / dt)) : 0;
    cp0 = cp;
    const inL = n >= Dl ? -0.995 * outL[n - Dl] : 0, inR = n >= Dr ? -0.995 * outR[n - Dr] : 0;
    const vs = inL + inR + f / (2 * Z);
    outL[n] = inR + f / (2 * Z); outR[n] = inL + f / (2 * Z);
    F[n] = f;
    vh -= f / M * dt; yh += vh * dt; ys += vs * dt;
    if (n > 8 && f === 0 && yh < ys) break; // the hammer has left the string
  }
  const len = Math.max(2, Math.ceil(n / 2)), out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = (F[2 * i] + (F[2 * i + 1] || 0)) / 2 / (2 * Z) / 2.5;
  return Object.assign(out, { beta, period: Math.round(sampleRate / freq), contact: n / sr2, peak: Math.max(...F), speed: v0 });
}

// Inharmonicity: a stiff string's partials run sharp, f_k = k f0 √(1 + B k²). B for a concert
// grand, by note (Bank; Conklin): about 1e-4 around C2 (a little more in the lowest octave),
// 7.5e-4 at A#4, 1e-2 at the top; Stiffness 0.5 = this, each doubling of Stiffness = 4× B.
const B_POINTS = [[21, -3.6], [36, -4], [70, -3.12], [108, -2]]; // [note, log10 B]
function pianoB(note) {
  const pts = B_POINTS, i = Math.max(0, Math.min(pts.length - 2, pts.findIndex(q => q[0] > note) - 1));
  const [[n0, b0], [n1, b1]] = [pts[i], pts[i + 1]];
  return 10 ** (b0 + (b1 - b0) * Math.max(-0.5, Math.min(1.5, (note - n0) / (n1 - n0))));
}
// A first-order allpass's phase delay (samples) at ω, and a one-pole low-pass's.
const apDelay = (a, w) => 1 - 2 * Math.atan2(a * Math.sin(w), 1 + a * Math.cos(w)) / w;
const lpDelay = (b, w) => Math.atan2(b * Math.sin(w), 1 - b * Math.cos(w)) / w;
// The dispersion filter for a string: M identical first-order allpasses (Van Duyne & Smith), with
// M and their coefficient chosen so the loop's delay at each partial puts it where B says, over
// the partials up to 2.5 kHz (at least 3, at most 40; above that they're weak and short-lived): the error of
// each partial in cents, least squares, the lower partials weighted more (1/k). Uses as few
// stages as get within half a cent of the best (up to 16; 24 in the lowest octave, which still
// comes out up to ~10 cents off). Cached per pitch and B.
const dispCache = new Map();
function dispersion(f0, B) {
  const key = Math.round(f0 * 10) + '|' + B.toPrecision(3);
  if (dispCache.has(key)) return dispCache.get(key);
  const sr = sampleRate, loop = sr / f0, w = k => 2 * Math.PI * k * f0 * Math.sqrt((1 + B * k * k) / (1 + B)) / sr;
  const K = Math.min(40, Math.max(Math.min(3, Math.floor(sr * 0.4 / f0)), Math.floor(2500 / f0)));
  const ws = Array.from({ length: K + 1 }, (_, k) => w(k)), want = ws.map((x, k) => 2 * Math.PI * k / x), weight = ws.map((_, k) => 1 / k);
  let wsum = 0; for (let k = 2; k <= K; k++) wsum += weight[k];
  const maxM = f0 < 50 ? 24 : 16, fits = [{ M: 0, a: 0, e: Infinity }];
  // For each coefficient, one stage's delay at every partial; then every M at once (M stages = M × that).
  const tryA = a => {
    const d = ws.map((x, k) => (k ? apDelay(a, x) : 0));
    for (let M = 0; M <= maxM; M++) {
      if (M * d[1] > loop - 3) break;
      const base = loop - M * d[1]; // the fundamental tuned exactly
      let e = 0;
      for (let k = 2; k <= K; k++) e += weight[k] * (1731 * (base + M * d[k] - want[k]) / want[k]) ** 2; // cents², low partials count more
      e = Math.sqrt(e / (wsum || 1));
      if (!fits[M] || e < fits[M].e) fits[M] = { M, a: M ? a : 0, e };
    }
  };
  if (K >= 2) {
    for (let i = 0; i <= 120; i++) tryA(-0.98 * i / 120);
    for (const f of fits.slice(1)) if (f) for (let j = -8; j <= 8; j++) tryA(Math.max(-0.98, Math.min(0, f.a + j * 0.98 / 120 / 8)));
  } else fits[0].e = 0;
  const best = fits.reduce((x, y) => (y && y.e < x.e ? y : x));
  const pick = fits.find(q => q && q.e <= best.e + 0.5) || best;
  dispCache.set(key, pick);
  return pick;
}

// Decay across a grand's keyboard, as [Hz, value] points, interpolated (and extrapolated) on
// log-log axes by byPitch(). AFTER: how long the fundamental's aftersound rings (T60, s; Martin
// 1947). HIGHS: how long a 2 kHz partial's aftersound rings (T60, s): AFTER plus the loss that
// grows with frequency squared in Bensa et al.'s fits to a Yamaha C6 (2003: decay rate b1 + b3·ω²,
// b3 ≈ 2.9e-9 s at C2, 2.5e-9 at C4, 1.2e-8 at C7). PROMPT: how much faster the
// prompt sound decays than the aftersound (dB/s; Martin): about 3× through the bass and middle,
// the two merging above C5. Coupling 1 couples a note's strings by half of that, since the
// coupling also slows the strings' drift apart (measured: that matches Martin's curves best,
// within ~3 dB over 8 s from C2 to C5).
const AFTER = [[27.5, 22], [65.4, 19], [131, 16], [262, 14], [523, 10], [1047, 6], [2093, 2.5], [4186, 1]];
const HIGHS = [[65.4, 12], [261.6, 7.8], [2093, 1.6]];
const PROMPT = [[33, 2], [65.4, 3], [131, 9], [262, 27], [523, 18], [1047, 8], [2093, 4], [4186, 2]];
function byPitch(pts, f, clamp = false) {
  const x = Math.log(f), i = Math.max(0, Math.min(pts.length - 2, pts.findIndex(q => q[0] > f) - 1));
  const [[f0, v0], [f1, v1]] = [pts[i], pts[i + 1]];
  let t = (x - Math.log(f0)) / (Math.log(f1) - Math.log(f0));
  if (clamp) t = Math.max(0, Math.min(1, t));
  return Math.exp(Math.log(v0) + (Math.log(v1) - Math.log(v0)) * Math.max(-1.5, Math.min(2.5, t)));
}

const COMB_DEPTH = +(globalThis.COMB_DEPTH ?? 0.5); // how deep the strike point's dips are (1 = complete)
const HYSTERESIS = +(globalThis.HYSTERESIS ?? 0); // (an override for measuring; see hammerForce)
const RES_FEED = +(globalThis.RES_FEED ?? 7.5e-5); // Pedal resonance's input at Amount 1 (calibrated: see CLAUDE.md)
const STRIKE_NOISE = +(globalThis.STRIKE_NOISE ?? 0.1);
const VEL_RANGE = 1.7; // hammer speed 5 m/s × 10^(−VEL_RANGE × Velocity × (1 − vel)): fitted so pp → ff spans ~25 dB, as the Iowa recordings do
const PHANTOM = 5e-4; // the square's scale at Phantom 1: measured on C2, phantoms ~11 dB below partial 8 at fortissimo, ~27 dB at piano

class StringVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'detune', defaultValue: 0, automationRate: 'k-rate' }, { name: 'damp', defaultValue: 0, automationRate: 'k-rate' }]; }
  constructor({ processorOptions: o }) {
    super();
    this.o = o;
    // A hammer lands 0-2.5 ms late, at random: the notes of a chord are never struck in the same
    // millisecond on a piano, and struck together their attacks (sharp since the soundboard's
    // direct part) added up to over 4× a single note's peak.
    this.startFrame = Math.round(o.start * sampleRate) + (o.excite === 'hammer' ? Math.round(Math.random() * 0.0025 * sampleRate) : 0);
    this.n = 0; // samples since the start
    this.quiet = 0;
    // Unison strings: tuned apart by Detune, each a little differently (at random), at different
    // strengths and struck a fraction of a millisecond apart, so they beat (the piano's living
    // sustain) without ever cancelling each other out.
    const count = Math.max(1, Math.min(3, Math.round(o.strings || 1)));
    const spread = count === 1 ? [0] : count === 2 ? [-0.5, 0.5] : [-1, 0.15, 1];
    const weight = count === 1 ? [1] : count === 2 ? [1, 0.7] : [1, 0.75, 0.55];
    // Every string of the note gets the same dispersion (they're tuned within a few cents).
    const key = 69 + 12 * Math.log2(o.freq / 440), stiff = Math.max(0, o.stiffness || 0);
    this.disp = stiff > 0 ? dispersion(o.freq, pianoB(key) * (2 * stiff) ** 2) : { M: 0, a: 0 };
    this.strings = spread.map((k, i) => Object.assign(this.makeString(o.freq * 2 ** (k * (o.detune || 0) * (0.7 + 0.6 * Math.random()) / 1200)),
      { weight: weight[i], delay: i ? Math.round(sampleRate * Math.random() * 0.0004) : 0,
        struck: !(o.unacorda && o.excite === 'hammer' && count > 1 && i === count - 1) })); // una corda: the last string only picks up the others' motion through the bridge
    this.wsum = weight.slice(0, count).reduce((a, b) => a + b, 0);
    this.excite = this.makeExcitation();
    this.lastDetune = 0;
    this.lastDamp = -1;
    this.cpl = 0;
    // Phantom partials (see process): the first longitudinal mode 4700 cents above the
    // fundamental (measured 4200-5200), a two-pole resonance with Q 60, only where it's heard (to C5).
    const fl = o.freq * 2 ** (4700 / 1200), r = Math.exp(-Math.PI * fl / 60 / sampleRate);
    this.ph = o.phantom > 0 && fl < sampleRate * 0.45 ? { k: o.phantom * PHANTOM, lk: o.freq < 530 ? 1 : 0, dc: 0, y1: 0, y2: 0,
      a1: -2 * r * Math.cos(2 * Math.PI * fl / sampleRate), a2: r * r, b0: (1 - r * r) * 24 } : null;
  }
  makeString(freq) {
    const size = Math.ceil(sampleRate / 20 * 8 / 7) + 8; // the longest loop, plus the damper's tap beyond it
    return { freq, buf: new Float32Array(size), w: 0, ap: 0, apIn: 0, disp: new Float64Array(24), dispIn: new Float64Array(24), lp: 0 };
  }
  // Loop settings for a string at its current pitch: delay length, allpass coefficients, low-pass
  // and gain. Decay rates are per second, whatever the pitch (a high string goes round its loop
  // many more times a second than a low one, so per-pass losses would make it die far sooner):
  // the fundamental fades 60 dB in Decay seconds, a partial at 2 kHz in Highs seconds, others in
  // between or beyond with the square of their frequency.
  tune(s, cents, damped) {
    const o = this.o, f = s.freq * 2 ** (cents / 1200), k = Math.max(0, Math.min(1, o.keydecay || 0));
    const stages = this.disp.M, c = this.disp.a; // the dispersion allpasses (stiffness)
    // How long the fundamental rings (Decay) and a partial at 2 kHz (Highs), at C4; Key → decay
    // scales both across the keyboard as on a grand (AFTER, HIGHS). The damper sets both to Damper.
    const tAfter = Math.max(0.05, o.decay || 3) * (byPitch(AFTER, f) / byPitch(AFTER, 261.6)) ** k;
    const tHigh = Math.max(0.02, o.highs ?? 1.5) * (byPitch(HIGHS, f) / byPitch(HIGHS, 261.6)) ** k;
    const r0 = 60 / tAfter; // dB per second at the fundamental (the damper is a separate filter: see damperFor)
    const extra = Math.max(0, 60 / tHigh - 60 / tAfter) / 2000 ** 2; // more per Hz², from the rate at 2 kHz
    const rate = F => r0 + extra * Math.max(0, F * F - f * f); // string losses grow with frequency squared (Chaigne & Askenfelt; Bensa); the fundamental's is r0
    const perPass = F => 10 ** (-rate(F) / (20 * f)); // the loop's gain at F for one pass
    const mag = (b, F) => { const w = 2 * Math.PI * F / sampleRate; return (1 - b) / Math.sqrt(1 - 2 * b * Math.cos(w) + b * b); };
    // A one-pole low-pass loses (in dB) about in proportion to frequency squared, like a string;
    // it's fitted to the rate at 3 kHz (or twice the fundamental, if higher): partials below that then
    // come out a little slower than the square law, above it faster (measured: within ~1.5× to 5 kHz).
    const Fr = Math.min(sampleRate * 0.4, Math.max(2 * f, 3000)), want = perPass(Fr) / perPass(f);
    let lo = 0, hi = 0.995;
    for (let i = 0; i < 40; i++) { const b = (lo + hi) / 2; if (mag(b, Fr) / mag(b, f) > want) lo = b; else hi = b; }
    const b = extra > 0 ? (lo + hi) / 2 : 0;
    // The delays inside the loop at the fundamental (low-pass and dispersion stages); the rest is
    // the delay line plus a fractional-delay allpass whose phase delay at f makes up the remainder
    // exactly (its fraction kept within 0.5…1.5, where it's well behaved).
    const w = 2 * Math.PI * f / sampleRate, inner = lpDelay(b, w) + stages * apDelay(c, w);
    const total = Math.max(2.1, sampleRate / f - inner);
    const N = Math.max(2, Math.floor(total - 0.5)), frac = total - N;
    let alo = -0.33, ahi = 0.33; // apDelay falls as the coefficient rises
    for (let k = 0; k < 30; k++) { const a = (alo + ahi) / 2; if (apDelay(a, w) > frac) alo = a; else ahi = a; }
    Object.assign(s, { N, a: (alo + ahi) / 2, stages, c, b, g: Math.min(0.99999, perPass(f) / mag(b, f)), damper: damped ? this.damperFor(f, N) : null });
  }
  // The damper: felt pressed on the string at 1/7 of its length. It stops most partials within
  // Damper seconds, but the ones with a node under it (every 7th) hardly move there and ring on
  // for a while (Bank): in the loop, the centre tap plus two taps D = period/7 either side, a
  // zero-phase filter 1 − α·(β + (1 − β)·sin²(ωD/2)): partials on the nodes keep only β of the
  // loss. α is set so the fundamental fades 60 dB in Damper seconds (most partials go faster);
  // at most 1, since above that the partials between the nodes would flip sign and ring on.
  damperFor(f, N) {
    const beta = 0.15, perPass = 10 ** (-60 / (20 * f * Math.max(0.01, this.o.release || 0.15)));
    const alpha = Math.min(1, (1 - perPass) / (beta + (1 - beta) * Math.sin(Math.PI / 7) ** 2)), D = Math.max(1, Math.min(N - 1, Math.round(sampleRate / f / 7)));
    return { D, c0: 1 - alpha * beta - alpha * (1 - beta) / 2, c1: alpha * (1 - beta) / 4 };
  }
  makeExcitation() {
    const o = this.o, sr = sampleRate, v = o.vel;
    const period = Math.round(sr / o.freq);
    const amp = (1 - (o.velocity ?? 0.7)) + (o.velocity ?? 0.7) * v ** 1.4;
    const bright = Math.min(1, (o.brightness ?? 0.6) * (0.55 + 0.45 * v));
    let ex;
    if (o.excite === 'hammer') {
      ex = hammerForce(o.freq, v, o);
    } else {
      // A pluck (finger: softer) or a pick (brighter): a period of noise through a low-pass.
      const k = o.excite === 'pick' ? 0.15 + 0.8 * bright : 0.05 + 0.5 * bright;
      let y = 0;
      ex = Float32Array.from({ length: period }, () => (y += k * ((Math.random() * 2 - 1) - y)));
      let mean = 0; for (const x of ex) mean += x / ex.length; for (let i = 0; i < ex.length; i++) ex[i] -= mean;
    }
    // The strike position: x[n] − x[n − position × period] (a comb).
    const P = Math.max(1, Math.round((o.excite === 'hammer' ? ex.beta : (o.position ?? 0.13)) * sr / o.freq));
    const out = new Float32Array(ex.length + P + 2 * Math.max(1, Math.round(0.015 * sr / o.freq)));
    // A hammer is a couple of centimetres wide (~3% of the string), so the strike point is a little
    // smeared: three taps around P instead of one. With one, every 8th partial was cut out entirely
    // (at C2 and C4 those fall at 2 and 4 kHz: 15-20 dB short of a real piano there).
    const W = o.excite === 'hammer' ? Math.max(1, Math.round(0.015 * sr / o.freq)) : 0;
    const rho = o.excite === 'hammer' ? COMB_DEPTH : 1;
    for (let i = 0; i < out.length; i++) out[i] = (ex[i] || 0) - rho * (W ? ((ex[i - P + W] || 0) + 2 * (ex[i - P] || 0) + (ex[i - P - W] || 0)) / 4 : (ex[i - P] || 0));
    let peak = 0; for (const x of out) peak = Math.max(peak, Math.abs(x));
    const k = o.excite === 'hammer' ? 1 : amp / (peak || 1); // a hammer's force already follows how hard it was struck
    for (let i = 0; i < out.length; i++) out[i] *= k;
    // The knock: the hammer's force also reaches the soundboard directly, not only through the
    // string (a soundboard turns it into the thud at the start of every piano note).
    this.force = ex.map(x => x * k * (o.knock || 0) * 0.4);
    // ...and the noise of the strike (felt on wire, the action): a few ms of noise above ~1.5 kHz,
    // as loud as the hammer is fast (so it stands out more in soft playing than the strings, whose
    // sound grows faster with speed). Fitted to the Iowa recordings' attacks (C4 pp: 4-8 kHz about
    // 50 dB under the note in its first 20 ms).
    if (o.excite === 'hammer' && o.knock > 0) {
      const len = Math.round(0.012 * sr), f = new Float32Array(Math.max(this.force.length, len)), c = Math.exp(-2 * Math.PI * 1500 / sr);
      f.set(this.force);
      let hp = 0, prev = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1; hp = c * (hp + w - prev); prev = w;
        f[i] += hp * Math.exp(-i / (0.003 * sr)) * ex.speed / 5 * o.knock * STRIKE_NOISE;
      }
      this.force = f;
    }
    return out;
  }
  process(inputs, [out], params) {
    const ch = out[0], frame0 = currentFrame, detune = params.detune[0], damped = params.damp[0] > 0.5;
    if (detune !== this.lastDetune || damped !== this.lastDamp) {
      this.strings.forEach(s => this.tune(s, detune, damped));
      this.lastDetune = detune; this.lastDamp = damped;
      // The bridge coupling: per pass round the loop, strings moving together lose (1 − n × cpl)
      // of their motion, which is Coupling × the prompt sound's extra decay for this note, per second.
      const n = this.strings.length, f = this.o.freq * 2 ** (detune / 1200), extra = (this.o.coupling || 0) * byPitch(PROMPT, f, true);
      this.cpl = n > 1 && !damped ? (1 - 10 ** (-extra / (20 * f))) / n : 0;
    }
    const scale = 1 / Math.sqrt(this.strings.length);
    let energy = 0;
    for (let i = 0; i < ch.length; i++) {
      if (frame0 + i < this.startFrame) { ch[i] = 0; continue; }
      const e = this.n < this.excite.length ? this.excite[this.n] : 0; // (strings struck later read it with their delay)
      this.n++;
      // Each string's loop: fractional delay, stiffness, damping and decay...
      let common = 0;
      for (const s of this.strings) {
        const size = s.buf.length;
        let x = s.buf[(s.w - s.N + size) % size];
        if (s.damper) { const d = s.damper; x = d.c0 * x + d.c1 * (s.buf[(s.w - s.N + d.D + size) % size] + s.buf[(s.w - s.N - d.D + 2 * size) % size]); }
        // fractional delay
        const y = s.a * x + s.apIn - s.a * s.ap; s.apIn = x; s.ap = y; x = y;
        // stiffness
        for (let k = 0; k < s.stages; k++) { const z = s.c * x + s.dispIn[k] - s.c * s.disp[k]; s.dispIn[k] = x; s.disp[k] = z; x = z; }
        // damping and decay
        s.lp = (1 - s.b) * x + s.b * s.lp;
        s.u = s.g * s.lp;
        common += s.u;
      }
      // ...then the bridge they share: it gives way a little under their combined pull and takes
      // that energy away (into the soundboard). Strings moving together lose it fast (the prompt
      // sound); once their slight detuning has moved them apart, little reaches the bridge and they
      // ring on (the aftersound).
      const loss = this.cpl * common;
      // Phantom partials: a string pulled sideways also stretches, and the stretch goes with the
      // square of its motion, so the bridge also gets sums and doubles of the partials (f_j + f_k,
      // 2 f_k), louder the harder it's played (fortissimo bass: ~10 dB below the partials). That
      // square (DC removed) goes out directly and through the string's first lengthwise mode, a
      // sharp resonance about 15 times the fundamental (Bank & Sujbert; Bank & Lehtonen 2010).
      let phantom = 0;
      if (this.ph) {
        const q = common * common, ph = this.ph;
        ph.dc += 0.0005 * (q - ph.dc);
        const x = q - ph.dc, y = ph.b0 * x - ph.a1 * ph.y1 - ph.a2 * ph.y2;
        ph.y2 = ph.y1; ph.y1 = y;
        phantom = ph.k * (x + ph.lk * y);
      }
      let sum = 0;
      for (const s of this.strings) {
        const size = s.buf.length;
        const ex = !s.struck ? 0 : s.delay ? (this.n - 1 >= s.delay ? this.excite[this.n - 1 - s.delay] || 0 : 0) : e;
        const v = s.u - loss + ex;
        s.buf[s.w] = v;
        s.w = (s.w + 1) % size;
        sum += v * s.weight;
      }
      ch[i] = sum / this.wsum * scale * Math.sqrt(this.strings.length) + phantom + (this.n <= this.force.length ? this.force[this.n - 1] : 0);
      energy += ch[i] * ch[i];
    }
    for (let c = 1; c < out.length; c++) out[c].set(ch);
    // Finished: once it has rung out (quiet for half a second after the excitation), let it go.
    if (this.n > this.excite.length + 64) this.quiet = energy / ch.length < 1e-10 ? this.quiet + ch.length : 0;
    return this.quiet < sampleRate * 0.5;
  }
}
registerProcessor('ost-string', StringVoice);

// Sympathetic strings: the rest of a piano's strings, which ring along when the sustain pedal
// lifts their dampers (the pedal's halo). One plain string loop per key from A0 to C8, fed a
// little of everything played (through the soundboard, in the real thing), ringing with a
// piano's decay times (AFTER) × Ring and a gentle loss of highs. With the pedal up their dampers
// are on and they fall silent within 0.1 s. Notes that are sounding are left out (that string is
// the note itself). Params: amount, ring, pedal (0/1), held0-3 (which notes are sounding, as bits:
// 22 notes each from A0; AudioParams, not port messages, which arrived too late in offline renders
// so every note's own string rang along as a bright, harmonic copy). Stereo: bass to the left,
// treble to the right, a little, as a piano is heard from the keyboard.
const DC_K = 2 * Math.PI * 3 / sampleRate;
class Resonance extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'amount', defaultValue: 0.5, automationRate: 'k-rate' }, { name: 'ring', defaultValue: 1, automationRate: 'k-rate' }, { name: 'pedal', defaultValue: 0, automationRate: 'k-rate' }, { name: 'open', defaultValue: 0, automationRate: 'k-rate' }, ...[0, 1, 2, 3].map(i => ({ name: 'held' + i, defaultValue: 0, automationRate: 'k-rate' }))]; }
  constructor() {
    super();
    this.pedal = false;
    this.strings = [];
    for (let note = 21; note <= 108; note++) {
      // The loss low-pass (less of it up the keyboard, where the loop is short) delays the loop a
      // little: taken off the delay line, so each string stays in tune.
      const f = 440 * 2 ** ((note - 69) / 12), c = 0.45 * Math.min(1, 200 / f), w = 2 * Math.PI * f / sampleRate; // duller than a played string: they're heard through the board, not struck
      const len = sampleRate / f - lpDelay(c, w), N = Math.floor(len), mag = (1 - c) / Math.sqrt(1 - 2 * c * Math.cos(w) + c * c);
      this.strings.push({ note, f, N, frac: len - N, c, mag, buf: new Float32Array(N + 2), w: 0, lp: 0, dc: 0, g: 1, energy: 0, pan: (note - 21) / 87 });
    }
    this.lastRing = -1; this.lastPedal = null;
  }
  process([inp], [out], p) {
    const L = out[0], R = out[1] || out[0], n = L.length, x0 = inp[0], x1 = inp[1] || inp[0];
    const amount = p.amount[0] * RES_FEED, ring = p.ring[0];
    this.pedal = p.pedal[0] > 0.5 || p.open[0] > 0.5; // 'open': the dampers are always up (Strings ring = always)
    const held = [p.held0[0], p.held1[0], p.held2[0], p.held3[0]];
    if (ring !== this.lastRing || this.pedal !== this.lastPedal) {
      for (const s of this.strings) {
        const t60 = this.pedal ? byPitch(AFTER, s.f) * ring * 0.3 : 0.1; // shorter than a played string's aftersound, so a held pedal doesn't build a drone
        s.g = Math.min(0.99999, 10 ** (-60 / (20 * s.f * t60)) / s.mag); // per pass, at the fundamental; the low-pass takes more off the highs
      }
      this.lastRing = ring; this.lastPedal = this.pedal;
    }
    L.fill(0); if (R !== L) R.fill(0);
    // With nothing coming in (the last note has ended and its voice is gone, so the input has no
    // channels) the strings still ring on. Stopping here cut the ring off dead, a pop after the
    // last note, and what was left in the strings came back as another pop when the next note's
    // voice appeared, just before the note itself.
    const quiet = !x0;
    for (const s of this.strings) {
      const k = s.note - 21, open = this.pedal && !(Math.floor(held[Math.floor(k / 22)] / 2 ** (k % 22)) % 2);
      if ((!open || quiet) && s.energy < 1e-12) continue; // silent, and nothing to set it ringing
      const feed = open ? amount : 0, size = s.buf.length, gl = 1 - s.pan * 0.6, gr = 0.4 + s.pan * 0.6;
      let e = 0;
      for (let i = 0; i < n; i++) {
        // A delay of N + frac samples: linear interpolation between the two oldest.
        const a = s.buf[(s.w - s.N + size) % size], b = s.buf[(s.w - s.N - 1 + size) % size];
        const y = a + (b - a) * s.frac;
        s.lp = (1 - s.c) * y + s.c * s.lp;
        // A string loop also resonates at 0 Hz (every pass adds what's left of the last), so the
        // slightest offset or rumble in the input built up a DC level that took minutes to go:
        // unheard, but it ate headroom and made any cut in the ring a loud click. \`dc\` follows the
        // loop's slow average (3 Hz) and takes it out again.
        let v = s.g * (open ? s.lp : s.lp * 0.97) + (quiet ? 0 : feed * (x0[i] + x1[i]) * 0.5);
        s.dc += (v - s.dc) * DC_K;
        v -= s.dc;
        s.buf[s.w] = v; s.w = (s.w + 1) % size;
        L[i] += v * gl; R[i] += v * gr;
        e += v * v;
      }
      s.energy = e / n;
    }
    return true;
  }
}
registerProcessor('ost-resonance', Resonance);

// A control signal that follows its input with one time constant going up and another coming
// down: the Rotary's rotor speeds (a Leslie's rotors spin up faster than they coast down). Starts
// at its input's first value, so a rotor is already at speed when the effect is built.
// The Slew modules use it too, with \`param\` (the input is the 'input' AudioParam, where
// modulations arrive), \`start\` (silent until then, a note's start) and 'linear' (then up and down
// are seconds per unit of travel, a constant-speed slide, instead of time constants).
class Slew extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'up', defaultValue: 1, minValue: 0.001, automationRate: 'k-rate' }, { name: 'down', defaultValue: 1, minValue: 0.001, automationRate: 'k-rate' },
      { name: 'input', defaultValue: 0, automationRate: 'a-rate' }, { name: 'linear', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.y = NaN; this.param = !!q.param; this.start = Math.round((q.start || 0) * sampleRate);
  }
  process([inp], [out], p) {
    if (currentTime > p.stopAt[0]) return false;
    const x = this.param ? p.input : inp[0], o = out[0], lin = p.linear[0] > 0.5, wide = x && x.length > 1;
    const ku = lin ? 1 / (p.up[0] * sampleRate) : 1 - Math.exp(-1 / (p.up[0] * sampleRate));
    const kd = lin ? 1 / (p.down[0] * sampleRate) : 1 - Math.exp(-1 / (p.down[0] * sampleRate));
    let y = this.y;
    for (let i = 0; i < o.length; i++) {
      if (currentFrame + i < this.start) { o[i] = 0; continue; }
      const v = x ? x[wide ? i : 0] : (y || 0);
      if (y !== y) y = v;
      if (lin) { const d = v - y, k = d > 0 ? ku : kd; y += d > k ? k : d < -k ? -k : d; } else y += (v - y) * (v > y ? ku : kd);
      o[i] = y;
    }
    this.y = y;
    return true;
  }
}
registerProcessor('ost-slew', Slew);

// A piano note as a sum of decaying sines ("modes") fitted to recordings of a real piano
// (tools/piano; the data is pianos/*.json). Each mode has its own frequency, decay rate, and level
// and phase per channel, and is a two-pole resonator left ringing from its starting state:
// y[n] = 2 r cos(w) y[n-1] - r^2 y[n-2], which is A r^n cos(w n + phase). Two multiplies a sample
// per channel; a mode is dropped once it has fallen below -110 dBFS.
// processorOptions: { modes: Float64Array [f, decay (1/s), ampL, phaseL, ampR, phaseR] * n, start (s),
//   ramp (s the modes take to fade in), damper (s the damper takes to bring the note down 60 dB; 0 = none) }
// The 'damp' parameter is the damper: above 0.5 it is on the strings (the key is up).
class PianoVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'damp', defaultValue: 0, automationRate: 'k-rate' }]; }
  constructor({ processorOptions: p }) {
    super();
    const m = p.modes, n = m.length / 6;
    this.start = Math.round((p.start || 0) * sampleRate);
    this.c1 = new Float64Array(n); this.c2 = new Float64Array(n);
    this.s = new Float64Array(n * 4);            // y[n-1], y[n-2] for left, then right
    this.until = new Float64Array(n);            // samples after which the mode is inaudible
    let k = 0;
    for (let i = 0; i < n; i++) {
      const f = m[i * 6], d = m[i * 6 + 1];
      if (f >= 0.45 * sampleRate || !(d > 0)) continue;
      const w = 2 * Math.PI * f / sampleRate, r = Math.exp(-d / sampleRate);
      this.c1[k] = 2 * r * Math.cos(w); this.c2[k] = r * r;
      for (let ch = 0; ch < 2; ch++) {
        const A = 2 * m[i * 6 + 2 + ch * 2], ph = m[i * 6 + 3 + ch * 2];
        this.s[k * 4 + ch * 2] = A / r * Math.cos(ph - w);               // y[-1]
        this.s[k * 4 + ch * 2 + 1] = A / (r * r) * Math.cos(ph - 2 * w); // y[-2]
      }
      const a = 2 * Math.max(m[i * 6 + 2], m[i * 6 + 4]);
      this.until[k] = a > 3e-6 ? Math.log(a / 3e-6) / d * sampleRate : 0;
      k++;
    }
    this.n = k; this.t = 0;
    this.ramp = Math.round((p.ramp || 0) * sampleRate);
    this.dampK = p.damper > 0 ? Math.exp(-6.908 / (p.damper * sampleRate)) : 1;
    this.env = 1;
  }
  process(_, outputs, params) {
    const L = outputs[0][0], R = outputs[0][1] || L, N = L.length;
    if (currentFrame + N <= this.start) return true;
    const from = currentFrame < this.start ? this.start - currentFrame : 0;
    const { c1, c2, s } = this;
    let live = 0;
    for (let k = 0; k < this.n; k++) {
      if (this.t > this.until[k]) continue;
      live++;
      const a = c1[k], b = c2[k];
      let l1 = s[k * 4], l2 = s[k * 4 + 1], r1 = s[k * 4 + 2], r2 = s[k * 4 + 3];
      for (let i = from; i < N; i++) {
        const l = a * l1 - b * l2; l2 = l1; l1 = l; L[i] += l;
        const r = a * r1 - b * r2; r2 = r1; r1 = r; R[i] += r;
      }
      s[k * 4] = l1; s[k * 4 + 1] = l2; s[k * 4 + 2] = r1; s[k * 4 + 3] = r2;
    }
    if (this.t < this.ramp) for (let i = from, t = this.t; i < N && t < this.ramp; i++, t++) { const g = 0.5 - 0.5 * Math.cos(Math.PI * t / this.ramp); L[i] *= g; R[i] *= g; }
    if (this.env < 1 || (params.damp[0] > 0.5 && this.dampK < 1)) {
      const k = params.damp[0] > 0.5 ? this.dampK : 1;   // the damper lifted again (legato, pedal): what's left rings on
      for (let i = from; i < N; i++) { L[i] *= this.env; R[i] *= this.env; this.env *= k; }
      if (this.env < 1e-5) return false;
    }
    this.t += N - from;
    return live > 0;
  }
}
registerProcessor('ost-piano', PianoVoice);
// Resonator: a bank of two-pole resonators (the "modes" of a bar, a bell, a glass…) set ringing
// by whatever comes in. Mode k rings at freq × ratio[k]^spacing, for decay / (its ratio)^(2 × damping)
// seconds (60 dB), and is set off at (its ratio)^(-2 × (1 - bright)) × |sin(pi (k+1) position)|
// (struck at a node, a mode stays silent). Each is y[n] = 2r cos(w) y[n-1] - r^2 y[n-2] + g (x[n] - x[n-2]):
// the two zeros keep its gain away from the resonance flat whatever its pitch. g = level × (1 - r)^0.25,
// a middle course: a short hit comes out a little quieter as the decay grows, steady noise a little
// louder (each about 8 dB between 0.3 s and 10 s), and a steady tone exactly on a mode much louder,
// which the ceiling at the end catches.
// 'damp' above 0.5 (the key is up) makes the decay 'release' if that's shorter. Modes alternate
// left and right by 'width'. It can also strike itself: at 'start' a pulse of 'strike' × the
// velocity goes in with the input, a raised cosine 0.15 ms wide at full velocity and 1.3 ms at
// none (a softer mallet stays longer, so sets off fewer high partials), of the same area either
// way. A fixed pulse, not one that scales with the note, so every key rings equally loud: a click
// made from an oscillator is shorter the higher the key and lost 31 dB between C2 and C6.
// processorOptions: { ratios: [..], start (s), vel (0-1), strike (0-1) }.
const RES_GAIN = +(globalThis.RES_GAIN ?? 0.35); // a 30 ms noise burst at half level then peaks near 0.25 at Decay 2 s
const RES_CEIL = 0.7;
const RES_STRIKE = +(globalThis.RES_STRIKE ?? 8); // the strike's area in samples at Strike 1, full velocity
// Just intonation for the Resonator's Just setting: log2 of the ratios a partial is pulled towards
// (these within each octave, from 3 octaves under the note to 7 over it).
const JUST = (() => {
  const out = [];
  for (let o = -3; o <= 7; o++) for (const r of [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 7 / 5, 3 / 2, 8 / 5, 5 / 3, 7 / 4, 15 / 8]) out.push(o + Math.log2(r));
  return out;
})();
const nearestJust = l => { let best = JUST[0]; for (const j of JUST) if (Math.abs(j - l) < Math.abs(best - l)) best = j; return best; };
class Resonator extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [['freq', 261.6], ['detune', 0], ['decay', 2], ['damping', 0.3], ['bright', 0.6], ['position', 0.31], ['spacing', 1], ['release', 1], ['width', 0.5], ['damp', 0],
      ['morph', 0], ['melt', 0], ['dmod', 0], ['split', 0], ['stiff', 0], ['just', 0], ['space', 0]]
      .map(([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }));
  }
  constructor({ processorOptions: o }) {
    super();
    // Two sets of ratios: the Shape's, and (when it morphs) the one it becomes. Modes only one of
    // them has fade in or out with Morph; the others glide from one ratio to the other.
    const A = (o && o.ratios) || [1], B = (o && o.ratiosB) || null;
    const n = this.n = B ? Math.max(A.length, B.length) : A.length;
    this.ratios = Float64Array.from({ length: n }, (_, k) => A[k] ?? A[A.length - 1]);
    this.ratiosB = B ? Float64Array.from({ length: n }, (_, k) => B[k] ?? B[B.length - 1]) : null;
    this.inA = Float64Array.from({ length: n }, (_, k) => (k < A.length ? 1 : 0));
    this.inB = Float64Array.from({ length: n }, (_, k) => (!B || k < B.length ? 1 : 0));
    this.w = new Float64Array(n); this.r = new Float64Array(n);
    this.c1 = new Float64Array(n); this.c2 = new Float64Array(n); this.g = new Float64Array(n);
    this.gl = new Float64Array(n); this.gr = new Float64Array(n);
    this.y1 = new Float64Array(n); this.y2 = new Float64Array(n); this.og = new Float64Array(n).fill(1);
    this.d = new Float64Array(128); this.x1 = 0; this.x2 = 0;
    this.key = ''; this.quiet = 0;
    this.pulse = null; this.at = 0; this.start = Math.round(((o && o.start) || 0) * sampleRate);
    const strike = (o && o.strike) || 0, vel = Math.min(1, Math.max(0, (o && o.vel) ?? 1));
    if (strike > 0) {
      const w = Math.max(3, Math.round((0.00015 + 0.00115 * (1 - vel)) * sampleRate)), a = RES_STRIKE * strike * (0.15 + 0.85 * vel ** 1.5);
      this.pulse = Float64Array.from({ length: w }, (_, i) => a / w * (1 - Math.cos(2 * Math.PI * (i + 0.5) / w)));
    }
  }
  // Each mode's frequency, ring time and gain from the settings. Since Nov 2026 these can move while
  // the modes ring (Morph, Melt, Split, Stiffness, Just, Damping and Spacing as modulation targets),
  // so when a mode's frequency or loss changes its ringing is carried over: its two-sample state is
  // read as a phasor (amplitude and phase) under the old coefficients and rewritten under the new,
  // so the partial glides with no jump in level (a plain coefficient change in this form makes one).
  setup(p) {
    const T0 = Math.min(60, p.decay[0] * 8 ** Math.max(-1, Math.min(1, p.melt[0])));
    const f0 = p.freq[0] * 2 ** (p.detune[0] / 1200), damped = p.damp[0] > 0.5, T = damped ? Math.min(T0, p.release[0]) : T0;
    const tilt = 2 * (1 - p.bright[0]), width = p.width[0], damping = Math.max(-1, Math.min(1, p.damping[0] + p.dmod[0]));
    const m = this.ratiosB ? Math.max(0, Math.min(1, p.morph[0])) : 0, f1 = f0 * 2 ** (p.split[0] / 1200);
    const spacing = Math.max(0.25, Math.min(3, p.spacing[0] * 2 ** p.space[0])), st = Math.max(-1, Math.min(1, p.stiff[0])), B = 0.02 * st * st, just = Math.max(0, Math.min(1, p.just[0]));
    const cap = damped ? T : damping < 0 ? 8 * T : 2 * T;
    for (let k = 0; k < this.n; k++) {
      let ratio = this.ratiosB ? this.ratios[k] ** (1 - m) * this.ratiosB[k] ** m : this.ratios[k];
      if (B) ratio *= st > 0 ? Math.sqrt(1 + B * ratio * ratio) : 1 / Math.sqrt(1 + B * ratio * ratio);
      let rel = ratio ** spacing;
      if (just > 0) { const l = Math.log2(rel); rel = 2 ** (l + just * (nearestJust(l) - l)); }
      const f = (k % 2 && p.split[0] ? f1 : f0) * rel, fade = this.ratiosB ? this.inA[k] * (1 - m) + this.inB[k] * m : 1;
      const ok = f > 15 && f < 0.45 * sampleRate;
      const tk = ok ? Math.max(0.005, Math.min(cap, T / rel ** (2 * damping))) : 0.01;
      const r = Math.exp(-6.908 / (tk * sampleRate)), w = 2 * Math.PI * Math.min(Math.max(f, 15), 0.45 * sampleRate) / sampleRate;
      const ow = this.w[k], or = this.r[k];
      if (ow && (ow !== w || or !== r)) { // carry the ringing over (see above)
        const y1 = this.y1[k], y2 = this.y2[k], so = Math.sin(ow);
        if (so > 1e-9) { const a = (y1 * Math.cos(ow) - or * y2) / so; this.y2[k] = (y1 * Math.cos(w) - a * Math.sin(w)) / r; }
      }
      this.w[k] = w; this.r[k] = r;
      this.c1[k] = 2 * r * Math.cos(w); this.c2[k] = r * r;
      this.g[k] = ok ? RES_GAIN * (1 - r) ** 0.25 * Math.max(rel, 0.5) ** -tilt * Math.abs(Math.sin(Math.PI * (k + 1) * p.position[0])) : 0;
      const pan = ((k % 2 ? 1 : -1) * width * 0.8 + 1) * Math.PI / 4;
      this.gl[k] = Math.cos(pan) * Math.SQRT2; this.gr[k] = Math.sin(pan) * Math.SQRT2;
      // A mode that only one of the two shapes has is faded at its output by Morph (what it rings goes on).
      this.og[k] = fade;
    }
  }
  process([inp], [out], p) {
    const L = out[0], R = out[1] || out[0], N = L.length, a = inp[0], b = inp[1] || inp[0];
    const key = [p.freq[0], p.detune[0], p.decay[0], p.damping[0], p.bright[0], p.position[0], p.spacing[0], p.release[0], p.width[0], p.damp[0] > 0.5,
      p.morph[0], p.melt[0], p.dmod[0], p.split[0], p.stiff[0], p.just[0], p.space[0]].join();
    if (key !== this.key) { this.key = key; this.setup(p); }
    let d = this.d, x1 = this.x1, x2 = this.x2, loud = 0;
    if (d.length < N) d = this.d = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let x = a ? (a[i] + b[i]) * 0.5 : 0;
      if (this.pulse && currentFrame + i >= this.start) { x += this.pulse[this.at++]; if (this.at >= this.pulse.length) this.pulse = null; }
      d[i] = x - x2; x2 = x1; x1 = x;
      if (x > 1e-7 || x < -1e-7) loud = 1;
    }
    this.x1 = x1; this.x2 = x2;
    L.fill(0); if (R !== L) R.fill(0);
    if (!loud && this.quiet > 8 && !this.pulse) return false; // nothing coming in, nothing ringing, already struck
    let e = 0;
    for (let k = 0; k < this.n; k++) {
      const g = this.g[k];
      if (!g && !this.y1[k] && !this.y2[k]) continue;
      const c1 = this.c1[k], c2 = this.c2[k], o = this.og[k], gl = this.gl[k] * o, gr = this.gr[k] * o;
      let y1 = this.y1[k], y2 = this.y2[k];
      for (let i = 0; i < N; i++) {
        const y = c1 * y1 - c2 * y2 + g * d[i];
        y2 = y1; y1 = y;
        L[i] += y * gl; if (R !== L) R[i] += y * gr;
      }
      if (y1 < 1e-18 && y1 > -1e-18) { y1 = 0; y2 = 0; }
      this.y1[k] = y1; this.y2[k] = y2;
      e += y1 * y1 + y2 * y2;
    }
    // A ceiling: a steady tone sitting on a mode (or a long, loud drum) would otherwise drive it
    // to many times full level, and it would stay there long after the key was up. When a block
    // peaks above RES_CEIL the ringing itself is turned down to it (every mode's state, with this
    // block's output eased down the same way), so what's heard afterwards decays from the ceiling.
    let peak = 0;
    for (const ch of R !== L ? [L, R] : [L]) for (let i = 0; i < N; i++) { const v = ch[i] < 0 ? -ch[i] : ch[i]; if (v > peak) peak = v; }
    if (peak > RES_CEIL) {
      const s = RES_CEIL / peak;
      for (let k = 0; k < this.n; k++) { this.y1[k] *= s; this.y2[k] *= s; }
      for (const ch of R !== L ? [L, R] : [L]) for (let i = 0; i < N; i++) {
        const v = ch[i] * (1 + (s - 1) * (i + 1) / N);
        ch[i] = v > 1 ? 1 + Math.tanh(v - 1) : v < -1 ? -1 - Math.tanh(-v - 1) : v;
      }
    }
    this.quiet = e < 1e-12 && !loud ? this.quiet + 1 : 0;
    return true;
  }
}
registerProcessor('ost-resonator', Resonator);

// Grain delay: the last 8 seconds of the input are kept, and 'density' times a second a grain
// starts: 'size' seconds of it from 'time' ago (plus up to 2 s × 'scatter' more, at random), under
// a Hann window, at 'pitch' semitones (± 'jitter' cents at random), backwards with probability
// 'reverse', somewhere across the stereo field ('width'). The sum, levelled for how many grains
// overlap (see 'even' below), goes out; their average, × 'feedback', goes back into what's kept. 'hold' above 0.5
// stops taking sound in: the grains go on from what's there. A grain pitched up reads faster than
// the sound arrives, so it starts far enough back never to reach the newest sample.
class Grains extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [['time', 0.25], ['scatter', 0.3], ['size', 0.09], ['density', 20], ['pitch', 0], ['jitter', 0], ['reverse', 0], ['feedback', 0.3], ['width', 0.8], ['hold', 0]]
      .map(([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }));
  }
  constructor() {
    super();
    this.len = Math.ceil(8 * sampleRate);
    this.b = [new Float32Array(this.len), new Float32Array(this.len)];
    this.w = 0; this.next = 0; this.grains = []; this.idle = this.len;
  }
  spawn(p, hold) {
    const len = Math.max(64, Math.round(p.size[0] * sampleRate));
    const rate = 2 ** ((p.pitch[0] + (Math.random() * 2 - 1) * p.jitter[0] / 100) / 12), rev = Math.random() < p.reverse[0];
    let d = (Math.max(0.005, p.time[0]) + Math.random() * p.scatter[0] * 2) * sampleRate;
    const span = len * rate + 4; // how much of what's kept the grain reads
    if (rev) d = Math.min(d, this.len - span - 4);
    else d = Math.min(this.len - 8, Math.max(d, hold ? span : span - len));
    const pan = (Math.random() * 2 - 1) * p.width[0], a = (pan + 1) * Math.PI / 4;
    this.grains.push({ pos: this.w - d, rate: rev ? -rate : rate, t: 0, len, gl: Math.cos(a) * Math.SQRT2, gr: Math.sin(a) * Math.SQRT2 });
  }
  process([inp], [out], p) {
    const L = out[0], R = out[1] || out[0], N = L.length, a = inp[0], b = inp[1] || inp[0];
    const hold = p.hold[0] > 0.5, fb = Math.min(0.95, Math.max(0, p.feedback[0])), every = sampleRate / Math.max(0.5, p.density[0]);
    // Levelling for the grains that overlap (their windows' sum, w): grains from scattered places
    // add up like noise (÷ √w); with no Scatter or Pitch spread they are copies of one moment and
    // add up fully (÷ w; measured +9 dB without this, at 80 a second, half a second long).
    const even = 1 - 0.5 * Math.min(1, p.scatter[0] * 20 + p.jitter[0] / 25), len = this.len, b0 = this.b[0], b1 = this.b[1];
    let loud = false;
    if (a) for (let i = 0; i < N; i += 16) if (a[i] > 1e-7 || a[i] < -1e-7) { loud = true; break; }
    if (loud) this.idle = 0;
    if (!hold && this.idle > len + sampleRate) { L.fill(0); if (R !== L) R.fill(0); this.grains.length = 0; return true; } // nothing kept but silence
    const w2 = 2 * Math.PI;
    for (let i = 0; i < N; i++) {
      if (--this.next <= 0) { this.spawn(p, hold); this.next += every * (0.5 + Math.random()); }
      let l = 0, r = 0, wl = 0, wr = 0;
      for (let k = this.grains.length - 1; k >= 0; k--) {
        const g = this.grains[k];
        let x = g.pos % len; if (x < 0) x += len;
        const j = x | 0, f = x - j, j2 = j + 1 === len ? 0 : j + 1;
        const win = 0.5 - 0.5 * Math.cos(w2 * g.t / g.len);
        l += (b0[j] + (b0[j2] - b0[j]) * f) * win * g.gl;
        r += (b1[j] + (b1[j2] - b1[j]) * f) * win * g.gr;
        wl += win * g.gl; wr += win * g.gr;
        g.pos += g.rate;
        if (++g.t >= g.len) this.grains.splice(k, 1);
      }
      const norm = (0.375 * (wl + wr)) ** -even;
      L[i] = norm < 1 ? l * norm : l; if (R !== L) R[i] = norm < 1 ? r * norm : r;
      if (!hold) {
        // What goes back in is the grains' weighted average, never their sum: grains of a steady
        // tone can line up and add to several times its level, and at high Feedback the cloud then
        // fed itself for ever (measured: +7 dB and still there 6 s after the note). An average
        // can't exceed what was kept, so every pass is quieter by at least Feedback.
        b0[this.w] = (a ? a[i] : 0) + fb * Math.tanh(l / Math.max(1, wl));
        b1[this.w] = (b ? b[i] : 0) + fb * Math.tanh(r / Math.max(1, wr));
        this.w = this.w + 1 === len ? 0 : this.w + 1;
      }
    }
    if (!hold) this.idle += N;
    return true;
  }
}
registerProcessor('ost-grains', Grains);

// Spectral blur: the sound's spectrum, each frequency fading at its own pace (Blur), played back
// with random phases so nothing repeats; frozen, the spectrum is simply kept. Frames of 4096
// samples, a quarter apart (Hann in, Hann out), each channel by itself.
const SPEC_N = 4096, SPEC_H = 1024, SPEC_GAIN = 1;
class Spectral extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [['blur', 2], ['soften', 0.3], ['frozen', 0]].map(([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }));
  }
  constructor() {
    super();
    const N = SPEC_N;
    this.win = new Float32Array(N);
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    this.inb = [new Float32Array(N), new Float32Array(N)];
    this.out = [new Float32Array(N), new Float32Array(N)];
    this.mag = [new Float32Array(N / 2), new Float32Array(N / 2)];
    this.re = new Float32Array(N); this.im = new Float32Array(N);
    this.cos = new Float32Array(N / 2); this.sin = new Float32Array(N / 2);
    for (let i = 0; i < N / 2; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / N); this.sin[i] = Math.sin(2 * Math.PI * i / N); }
    this.rev = new Uint16Array(N);
    for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); this.rev[i] = r; }
    this.w = 0; this.count = 0; this.live = 0; this.heard = 0;
  }
  // In place, forward (re, im in bit-reversed order on entry is handled here).
  fft(re, im) {
    const N = SPEC_N, rev = this.rev, cos = this.cos, sin = this.sin;
    for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let s = 0; s < N; s += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const a = s + k, b = a + half, c = cos[t], d = -sin[t];
          const xr = re[b] * c - im[b] * d, xi = re[b] * d + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
  }
  frame(p) {
    const N = SPEC_N, re = this.re, im = this.im, win = this.win, frozen = p.frozen[0] > 0.5;
    const blur = Math.max(0.02, p.blur[0]), down = Math.exp(-6.91 * SPEC_H / (sampleRate * blur));
    const rise = p.soften[0] ** 2, up = rise > 0 ? Math.exp(-SPEC_H / (sampleRate * rise)) : 0;
    let most = 0;
    for (let c = 0; c < 2; c++) {
      const x = this.inb[c], M = this.mag[c], o = this.out[c];
      if (!frozen) {
        for (let n = 0, j = this.w; n < N; n++) { re[n] = x[j] * win[n]; im[n] = 0; j = j + 1 === N ? 0 : j + 1; }
        this.fft(re, im);
        for (let k = 1; k < N / 2; k++) { const m = Math.hypot(re[k], im[k]); M[k] = m + (M[k] - m) * (m > M[k] ? up : down); }
      }
      re[0] = im[0] = re[N / 2] = im[N / 2] = 0;
      for (let k = 1; k < N / 2; k++) {
        const m = M[k], a = Math.random() * 6.2831853;
        if (m > most) most = m;
        // the inverse transform by the forward one: real and imaginary parts swapped
        im[k] = m * Math.cos(a); re[k] = m * Math.sin(a); im[N - k] = im[k]; re[N - k] = -re[k];
      }
      if (most < 1e-4) continue;
      this.fft(re, im);
      const g = SPEC_GAIN / N;
      for (let n = 0, j = this.w; n < N; n++) { o[j] += im[n] * win[n] * g; j = j + 1 === N ? 0 : j + 1; }
    }
    if (most >= 1e-4) this.live = SPEC_N + SPEC_H;
  }
  process(inputs, outputs, p) {
    const a = inputs[0][0], b = inputs[0][1] || a, L = outputs[0][0], R = outputs[0][1] || L, N = L.length;
    if (a) for (let i = 0; i < N; i++) if (a[i] > 1e-5 || a[i] < -1e-5 || b[i] > 1e-5 || b[i] < -1e-5) { this.heard = SPEC_N + SPEC_H; break; }
    if (this.heard <= 0 && this.live <= 0) return true; // nothing coming in and nothing left ringing
    const i0 = this.inb[0], i1 = this.inb[1], o0 = this.out[0], o1 = this.out[1];
    for (let i = 0; i < N; i++) {
      i0[this.w] = a ? a[i] : 0; i1[this.w] = a ? b[i] : 0;
      L[i] = o0[this.w]; if (R !== L) R[i] = o1[this.w];
      o0[this.w] = 0; o1[this.w] = 0;
      this.w = this.w + 1 === SPEC_N ? 0 : this.w + 1;
      if (++this.count === SPEC_H) { this.count = 0; this.frame(p); }
    }
    this.heard -= N; this.live -= N;
    return true;
  }
}
registerProcessor('ost-spectral', Spectral);

// A hard-synced oscillator (the Oscillator module with Sync on): a master at 'freq' (the note's
// pitch, moved by 'master' cents: bend and glide) restarts the slave's cycle each time it begins
// its own; the slave runs 'detune' cents above it (the oscillator's octave, semitones, fine and
// any pitch modulation), plus the audio at its input (FM, already in Hz). Band-limited with
// polyBLEPs at the slave's own edges and at every restart. Waves: saw, square, pulse ('pw'),
// triangle, sine. Silent before 'start' (notes are scheduled ahead); ends at 'stopAt'.
const blep = (t, dt) => {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
};
class SyncOsc extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'freq', defaultValue: 220, automationRate: 'k-rate' }, { name: 'master', defaultValue: 0 }, { name: 'detune', defaultValue: 0 },
      { name: 'pw', defaultValue: 0.5 }, { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.wave = q.wave || 'saw'; this.start = Math.round((q.start || 0) * sampleRate);
    this.mp = 0; this.sp = q.phase || 0; this.prev = 0;
    this.free = !!q.free; // no master: a plain band-limited oscillator (the pulse wave, whose width can move)
  }
  process([inp], [out], p) {
    const n = out[0].length, f0 = p.freq[0], fm = inp && inp[0];
    if (currentTime > p.stopAt[0]) return false;
    const y = out[0];
    // Pitch once a block unless it moves within it (most of the time it doesn't).
    const still = p.master.length === 1 && p.detune.length === 1;
    const mf0 = f0 * Math.pow(2, p.master[0] / 1200), sf0 = mf0 * Math.pow(2, p.detune[0] / 1200);
    for (let i = 0; i < n; i++) {
      if (currentFrame + i < this.start) { y[i] = 0; continue; }
      const mf = still ? mf0 : f0 * Math.pow(2, (p.master.length > 1 ? p.master[i] : p.master[0]) / 1200);
      let sf = (still ? sf0 : mf * Math.pow(2, (p.detune.length > 1 ? p.detune[i] : p.detune[0]) / 1200)) + (fm ? fm[i] : 0);
      const mdt = Math.min(0.5, mf / sampleRate), sdt = Math.min(0.5, Math.abs(sf) / sampleRate) || 1e-9;
      const pw = Math.min(0.95, Math.max(0.05, p.pw.length > 1 ? p.pw[i] : p.pw[0]));
      const naive = ph => {
        switch (this.wave) {
          case 'sine': return Math.sin(2 * Math.PI * ph);
          case 'triangle': return ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph;
          case 'square': return ph < 0.5 ? 1 : -1;
          case 'pulse': return ph < pw ? 1 : -1;
          default: return 2 * ph - 1;
        }
      };
      // Where the master restarts within this sample, if it does (0..1 of the sample).
      this.mp += mdt;
      let reset = -1;
      if (this.mp >= 1) { this.mp -= 1; if (!this.free) reset = 1 - this.mp / mdt; }
      let v;
      if (reset < 0) {
        this.sp += sdt; if (this.sp >= 1) this.sp -= 1;
        const ph = this.sp;
        v = naive(ph);
        if (this.wave === 'saw') v -= blep(ph, sdt);
        else if (this.wave === 'square' || this.wave === 'pulse') { const w = this.wave === 'pulse' ? pw : 0.5; v += blep(ph, sdt) - blep((ph - w + 1) % 1, sdt); }
      } else {
        // The slave runs to the restart, then starts again from 0: a jump of h, (1 - reset) of a
        // sample before this one. Two-sided polyBLEP: this sample and the one before (held back a
        // sample for this) each get their share of the smoothing.
        let before = this.sp + sdt * reset; before -= Math.floor(before);
        const after = sdt * (1 - reset), t = 1 - reset;
        this.sp = after;
        v = naive(after);
        if (this.wave !== 'sine' && this.wave !== 'triangle') {
          const h = (naive(after) - naive(before)) / 2, x = t - 1;
          v += h * (t + t - t * t - 1);
          this.prev += h * (x * x + x + x + 1);
        }
      }
      y[i] = this.prev; this.prev = v;
    }
    for (let c = 1; c < out.length; c++) out[c].set(y);
    return true;
  }
}
registerProcessor('ost-syncosc', SyncOsc);

// The Filter module with Character 'analog': a four-pole transistor ladder (Zavalishin's
// zero-delay-feedback form) with the input and the feedback going through tanh, so it saturates
// when driven and sings by itself near full resonance. 'cutoff' Hz moved by 'detune' cents;
// 'resonance' as the clean filter's 0-20 (about 18 and above, it oscillates); 'drive' 0-1. The
// other responses are mixes of the stages (the Oberheim Xpander's way). Each channel separately.
const MODES = { 'lowpass24': [0, 0, 0, 0, 1], 'lowpass12': [0, 0, 1, 0, 0], 'highpass24': [1, -4, 6, -4, 1], 'highpass12': [1, -2, 1, 0, 0],
  'bandpass24': [0, 0, 4, -8, 4], 'bandpass12': [0, 2, -2, 0, 0] };
class Ladder extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'cutoff', defaultValue: 1000, automationRate: 'k-rate' }, { name: 'detune', defaultValue: 0 }, { name: 'resonance', defaultValue: 1 },
      { name: 'drive', defaultValue: 0, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.mix = MODES[(q.type || 'lowpass') + (q.slope || '24')] || MODES.lowpass24;
    this.s = [new Float64Array(4), new Float64Array(4)];
    this.had = false; this.idle = 0; this.born = currentTime;
    this.port.onmessage = e => { if (e.data && e.data.type) this.mix = MODES[e.data.type + (e.data.slope || '24')] || this.mix; };
  }
  process([inp], [out], p) {
    const none = !inp || !inp.length;
    if (none) {
      // No input: before the note's sources start, or after the voice has gone. Keeps running on
      // silence for a while (a resonant ring dies away, a self-oscillating one goes on), then stops.
      if (++this.idle > (this.had ? 200 : 4000)) return false;
      if (!this.had) { for (const c of out) c.fill(0); return true; }
    } else { this.had = true; this.idle = 0; }
    // Levels inside are a quarter of the outside's, so ordinary signals stay nearly linear and the
    // feedback can build; Drive pushes them into the tanh (up to 8×).
    const n = out[0].length, base = p.cutoff[0], dr = p.drive[0], pre = 0.25 * (1 + dr * 7), post = 4 / Math.pow(1 + dr * 7, 0.85), mx = this.mix;
    const nyq = sampleRate * 0.45, zero = new Float32Array(n);
    for (let c = 0; c < out.length; c++) {
      const x = none ? zero : (inp[c] || inp[0]), y = out[c], s = this.s[c] || (this.s[c] = new Float64Array(4));
      // Coefficients: once a block when nothing moves them within it, else every sample.
      const moving = p.detune.length > 1 || p.resonance.length > 1;
      let k = 0, G = 0, b = 0;
      const coef = i => {
        const fc = Math.min(nyq, Math.max(20, base * Math.pow(2, (p.detune.length > 1 ? p.detune[i] : p.detune[0]) / 1200)));
        k = 4.4 * Math.min(1.1, Math.max(0, p.resonance.length > 1 ? p.resonance[i] : p.resonance[0]) / 20);
        const g = Math.tan(Math.PI * fc / sampleRate); G = g / (1 + g); b = 1 / (1 + g);
      };
      coef(0);
      for (let i = 0; i < n; i++) {
        if (moving && i) coef(i);
        // The four stages' contributions from their states, then the loop solved for its input.
        const S = G * G * G * b * s[0] + G * G * b * s[1] + G * b * s[2] + b * s[3];
        const G4 = G * G * G * G;
        const xin = x[i] * pre * (1 + 0.45 * k) + 1e-9 * (Math.random() - 0.5); // part of the level the resonance takes from the lows given back; a whisper of noise to start oscillating
        const u = Math.tanh((xin - k * S) / (1 + k * G4));
        const y1 = G * u + b * s[0]; s[0] = 2 * y1 - s[0];
        const y2 = G * y1 + b * s[1]; s[1] = 2 * y2 - s[1];
        const y3 = G * y2 + b * s[2]; s[2] = 2 * y3 - s[2];
        const y4 = G * y3 + b * s[3]; s[3] = 2 * y4 - s[3];
        y[i] = (mx[0] * u + mx[1] * y1 + mx[2] * y2 + mx[3] * y3 + mx[4] * y4) * post;
      }
    }
    return true;
  }
}
registerProcessor('ost-ladder', Ladder);

// The Filter module with Character 'ms20': the Korg MS-20's 2-pole (12 dB/oct) Korg-35
// Sallen-Key filter, in zero-delay-feedback form (Zavalishin, The Art of VA Filter Design; Pirkle's
// Korg35 notes). Two one-pole low-passes in series; the difference of their outputs (a band-pass)
// is fed back by k into the first one's input, so the response is 1 / (s² + (2 - k)s + 1): Q = 1 / (2 - k),
// singing by itself at k = 2. The feedback goes through a saturator (a slightly lopsided tanh:
// the Korg-35's transistors are asymmetric; later MS-20s an OTA), so the peak can't grow past it: hot input fights the clipped resonance, and the filter
// screams and growls instead of just ringing louder. The sum at the first stage's input goes
// through tanh too (the input stage driven). Low-pass = the second output; high-pass = e − 2y1 + y2
// (e·s²/(1+s)², the same loop); band-pass = 2(y1 − y2); notch = high + low. Same parameters as
// the ladder; resonance 0-20 maps to k = 2(1 − (1 − r)²), r = resonance/18, plus 0.12 a step past
// 18 (above 18, it oscillates). Each channel separately.
const K35 = { lowpass: [0, 0, 1], highpass: [1, -2, 1], bandpass: [0, 2, -2], notch: [1, -2, 2] };
const K35_PRE = 0.3, K35_CLIP = 0.6, K35_BIAS = 0.15, K35_TB = Math.tanh(K35_BIAS);
class Korg35 extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'cutoff', defaultValue: 1000, automationRate: 'k-rate' }, { name: 'detune', defaultValue: 0 }, { name: 'resonance', defaultValue: 1 },
      { name: 'drive', defaultValue: 0, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.mix = K35[q.type || 'lowpass'] || K35.lowpass;
    this.s = [new Float64Array(2), new Float64Array(2)];
    this.had = false; this.idle = 0;
    this.port.onmessage = e => { if (e.data && e.data.type) this.mix = K35[e.data.type] || this.mix; };
  }
  process([inp], [out], p) {
    const none = !inp || !inp.length;
    if (none) {
      if (++this.idle > (this.had ? 200 : 4000)) return false;
      if (!this.had) { for (const c of out) c.fill(0); return true; }
    } else { this.had = true; this.idle = 0; }
    const n = out[0].length, base = p.cutoff[0], dr = p.drive[0], pre = K35_PRE * (1 + dr * 7), post = 1 / (K35_PRE * Math.pow(1 + dr * 7, 0.85)), mx = this.mix;
    const nyq = sampleRate * 0.45, zero = new Float32Array(n);
    for (let c = 0; c < out.length; c++) {
      const x = none ? zero : (inp[c] || inp[0]), y = out[c], s = this.s[c] || (this.s[c] = new Float64Array(2));
      const moving = p.detune.length > 1 || p.resonance.length > 1;
      let k = 0, G = 0, B = 0, D = 1;
      const coef = i => {
        const fc = Math.min(nyq, Math.max(20, base * Math.pow(2, (p.detune.length > 1 ? p.detune[i] : p.detune[0]) / 1200)));
        const res = Math.max(0, p.resonance.length > 1 ? p.resonance[i] : p.resonance[0]), r = Math.min(1, res / 18);
        k = 2 * (1 - (1 - r) * (1 - r)) + 0.12 * Math.min(2, Math.max(0, res - 18));
        const g = Math.tan(Math.PI * fc / sampleRate); G = g / (1 + g); B = 1 / (1 + g);
        D = 1 / (1 - k * B * G);
      };
      coef(0);
      let s1 = s[0], s2 = s[1];
      for (let i = 0; i < n; i++) {
        if (moving && i) coef(i);
        const xs = x[i] * pre + 1e-6 * (Math.random() - 0.5); // a whisper (-120 dB) of noise to start oscillating
        // The loop solved as if linear, then its feedback through the diodes and the sum through tanh.
        const fb = (xs + k * B * (B * s1 - s2)) * D - xs;
        const e = Math.tanh(xs + K35_CLIP * (Math.tanh(fb / K35_CLIP + K35_BIAS) - K35_TB));
        const y1 = G * e + B * s1; s1 = 2 * y1 - s1;
        const y2 = G * y1 + B * s2; s2 = 2 * y2 - s2;
        y[i] = (mx[0] * e + mx[1] * y1 + mx[2] * y2) * post;
      }
      s[0] = s1; s[1] = s2;
    }
    return true;
  }
}
registerProcessor('ost-korg35', Korg35);
// A modulated feedback-delay network reverb (the Reverb's 'lush' type): the input diffused by four
// allpasses a side, into eight delay lines mixed back into each other by a Hadamard matrix (lossless,
// so every line feeds every other evenly), each with its own loss for the decay and a one-pole
// low-pass for damping, set per line so the highs die by the same time on every line. Each line's
// length is swung by a slow sine of its own (Motion), so the tail's resonances keep moving instead
// of ringing on one pitch. Even lines come out on the left, odd on the right.
const FDN_LEN = [1031, 1327, 1523, 1801, 2053, 2311, 2591, 2789];
const FDN_AP = [142, 107, 379, 277];
const FDN_RATE = [0.31, 0.43, 0.57, 0.67, 0.79, 0.89, 0.97, 1.09];
class Fdn extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'decay', defaultValue: 2.5, minValue: 0.1, maxValue: 30, automationRate: 'k-rate' },
      { name: 'damping', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'motion', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    const k = sampleRate / 48000 * 1.5;
    this.len = FDN_LEN.map(n => Math.round(n * k));
    this.size = this.len.map(n => n + 128);
    this.buf = this.size.map(n => new Float32Array(n));
    this.wp = new Int32Array(8);
    this.lp = new Float32Array(8);
    this.g = new Float32Array(8); this.a = new Float32Array(8);
    this.ph = FDN_RATE.map(() => Math.random());
    this.ap = [0, 1].map(() => FDN_AP.map(n => ({ b: new Float32Array(Math.round(n * sampleRate / 48000)), i: 0 })));
    this.key = '';
    this.quiet = 0;
  }
  setup(decay, damping) {
    const hi = decay * (1 - 0.9 * damping);
    for (let j = 0; j < 8; j++) {
      const L = this.len[j] / sampleRate;
      this.g[j] = Math.pow(10, -3 * L / decay);
      const r = Math.pow(10, -3 * L * (1 / hi - 1 / decay)); // the extra loss at the top, per pass
      this.a[j] = (1 - r) / (1 + r);
    }
  }
  process(inputs, outputs, params) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], inp = inputs[0], n = L.length;
    const x0 = inp[0], x1 = inp[1] || inp[0];
    const decay = params.decay[0], damping = params.damping[0], motion = params.motion[0];
    const key = decay + ':' + damping;
    if (key !== this.key) { this.key = key; this.setup(decay, damping); }
    let inPeak = 0;
    if (x0) for (let i = 0; i < n; i++) inPeak = Math.max(inPeak, Math.abs(x0[i]), Math.abs(x1[i]));
    if (this.quiet > 8 && inPeak < 1e-7) { L.fill(0); if (R !== L) R.fill(0); return true; }
    const depth = motion * 30 * sampleRate / 48000, buf = this.buf, size = this.size, len = this.len, g = this.g, a = this.a, lp = this.lp;
    const v = new Float32Array(8), y = new Float32Array(8);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      // Input diffusion, a side.
      let s0 = x0 ? x0[i] : 0, s1 = x1 ? x1[i] : 0;
      for (let c = 0; c < 2; c++) {
        let s = c ? s1 : s0;
        for (const d of this.ap[c]) { const z = d.b[d.i], u = s + 0.6 * z; d.b[d.i] = u; s = z - 0.6 * u; d.i = (d.i + 1) % d.b.length; }
        if (c) s1 = s; else s0 = s;
      }
      // Read each line at its swung length.
      for (let j = 0; j < 8; j++) {
        const sw = depth ? depth * (1 + Math.sin(2 * Math.PI * this.ph[j])) : 0;
        let r = this.wp[j] - len[j] - sw;
        if (r < 0) r += size[j];
        const ri = Math.floor(r), f = r - ri, b = buf[j], q = ri + 1 < size[j] ? ri + 1 : 0;
        const z = b[ri] + (b[q] - b[ri]) * f;
        lp[j] = z + a[j] * (lp[j] - z); // one-pole low-pass, unity at DC
        y[j] = lp[j] * g[j];
      }
      // Hadamard (fast Walsh transform), scaled to stay lossless.
      for (let j = 0; j < 8; j++) v[j] = y[j];
      for (let h = 1; h < 8; h <<= 1) for (let j = 0; j < 8; j += h << 1) for (let m = j; m < j + h; m++) { const p = v[m], q = v[m + h]; v[m] = p + q; v[m + h] = p - q; }
      for (let j = 0; j < 8; j++) { buf[j][this.wp[j]] = v[j] * 0.35355339 + (j & 1 ? s1 : s0) * (j & 2 ? -0.5 : 0.5); if (++this.wp[j] >= size[j]) this.wp[j] = 0; }
      const l = y[0] - y[2] + y[4] - y[6], rr = y[1] - y[3] + y[5] - y[7];
      L[i] = l; if (R !== L) R[i] = rr;
      const m = Math.abs(l) + Math.abs(rr);
      if (m > peak) peak = m;
    }
    for (let j = 0; j < 8; j++) { this.ph[j] += FDN_RATE[j] * n / sampleRate; if (this.ph[j] > 1) this.ph[j] -= 1; }
    this.quiet = peak < 1e-6 && inPeak < 1e-7 ? this.quiet + 1 : 0;
    if (this.quiet > 8) for (const b of buf) b.fill(0);
    return true;
  }
}
registerProcessor('ost-fdn', Fdn);

// Spring reverb: the tank of a guitar amp or an ARP 2600 (two or three springs side by side),
// after Välimäki, Parker & Abel, "Parametric spring reverberation effect" (JAES 2010). A spring
// is dispersive: high frequencies travel along it faster than low ones, so every echo arrives as
// a falling chirp (the "drip"), and the echoes repeat at the spring's round trip. Each spring here
// is two one-way passes (a delay, then SPR_STAGES stretched first-order allpasses
// (a + z^-K)/(1 + a z^-K), K = sampleRate / (2 × 4.3 kHz), whose delay is longest at low
// frequencies) in a loop: the input goes in at one end and the output is picked up at the other,
// so the first arrival comes after one pass and the echoes every two. In the loop: a one-pole
// low-pass (Damping: the tail gets darker pass by pass), the loss for Decay, and a slow, tiny swing
// of the delay (a real spring never rings exactly the same twice). The springs differ in length;
// spring 1 goes left, 2 right, 3 both. Drive pushes the transducer that drives the springs (tanh):
// hard hits crash. The band above the transition (~4.3 kHz) is cut by a low-pass after this node.
const SPR_LEN = [0.0128, 0.0147, 0.0169]; // one-way delays, s (plus the allpasses')
const SPR_STAGES = 40, SPR_FC = 4300, SPR_DECAY = 0.87;
class Spring extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'decay', defaultValue: 2.5, minValue: 0.1, maxValue: 30, automationRate: 'k-rate' },
      { name: 'damping', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'drip', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'springs', defaultValue: 3, minValue: 1, maxValue: 3, automationRate: 'k-rate' },
      { name: 'drive', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    const K = this.K = Math.max(1, Math.round(sampleRate / (2 * SPR_FC)));
    this.s = SPR_LEN.map((t, j) => {
      const len = Math.round(t * sampleRate), size = len + 16;
      return { len, size, d: [new Float32Array(size), new Float32Array(size)], wp: 0,
        ap: [new Float32Array(SPR_STAGES * K), new Float32Array(SPR_STAGES * K)], back: 0, lp: 0, h: 0, hx: 0, ph: Math.random(), rate: 0.17 + 0.11 * j, g: 0, c: 0 };
    });
    this.ki = 0;
    this.key = '';
    this.quiet = 0;
    this.hp = Math.exp(-2 * Math.PI * 40 / sampleRate); // the loop's DC blocker
    this.og = this.ot = 1;
  }
  setup(decay, damping, drip) {
    // A tail's energy grows with its length: the same energy at every Decay (as the hall's).
    this.ot = Math.sqrt(2.5 / decay);
    const a = this.a = -(0.45 + 0.3 * drip), K = this.K;
    const tau = f => { const w = 2 * Math.PI * f * K / sampleRate; return K * (1 - a * a) / (1 + 2 * a * Math.cos(w) + a * a); }; // one stage's delay, samples
    // Low notes take longer round the loop, so they ring longer than high ones by themselves; the
    // loss is set at 1 kHz for 0.87 × Decay, which puts the whole tail's T60 at Decay (measured).
    const d1 = SPR_DECAY * decay, w3 = 2 * Math.PI * 3000 / sampleRate, cw = Math.cos(w3);
    for (const sp of this.s) {
      const T = 2 * (sp.len + SPR_STAGES * tau(1000)) / sampleRate, T3 = 2 * (sp.len + SPR_STAGES * tau(3000)) / sampleRate;
      sp.g = Math.pow(10, -3 * T / d1);
      // Damping: 3 kHz rings for (1 − 0.8 × Damping) of what it would by itself; the extra loss
      // per round trip (r) is what a one-pole low-pass gives at 3 kHz: solve |H| = r for its pole.
      const nat = d1 * T3 / T, hi = nat * (1 - 0.8 * damping);
      const r = Math.pow(10, -3 * T3 * (1 / hi - 1 / nat)), r2 = r * r;
      if (r2 > 0.999999) { sp.c = 0; continue; }
      const A = r2 - 1, B = 2 - 2 * r2 * cw; // A c² + B c + A = 0, the root in (0, 1)
      sp.c = (-B + Math.sqrt(B * B - 4 * A * A)) / (2 * A);
    }
  }
  // One one-way pass along spring sp (side 0 = there, 1 = back): the delay, then the allpasses.
  pass(sp, side, x, sw) {
    const d = sp.d[side];
    d[sp.wp] = x;
    let r = sp.wp - sp.len - sw;
    if (r < 0) r += sp.size;
    const ri = Math.floor(r), f = r - ri, q = ri + 1 < sp.size ? ri + 1 : 0;
    let y = d[ri] + (d[q] - d[ri]) * f;
    const b = sp.ap[side], a = this.a, K = this.K;
    for (let k = 0, o = this.ki; k < SPR_STAGES; k++, o += K) {
      const z = b[o], wv = y - a * z;
      b[o] = wv; y = a * wv + z;
    }
    return y;
  }
  process(inputs, outputs, params) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], inp = inputs[0], n = L.length;
    const x0 = inp[0], x1 = inp[1] || inp[0];
    const decay = params.decay[0], damping = params.damping[0], drip = params.drip[0];
    const ns = Math.max(1, Math.min(3, Math.round(params.springs[0]))), drive = params.drive[0];
    const key = decay + ':' + damping + ':' + drip;
    if (key !== this.key) { this.key = key; this.setup(decay, damping, drip); }
    let inPeak = 0;
    if (x0) for (let i = 0; i < n; i++) inPeak = Math.max(inPeak, Math.abs(x0[i]), Math.abs(x1[i]));
    if (this.quiet > 8 && inPeak < 1e-7) { L.fill(0); if (R !== L) R.fill(0); return true; }
    const kd = 1 + 9 * drive, post = 1 / Math.pow(kd, 0.85), K = this.K;
    // Spring 1 left, 2 right, 3 both (opposite polarity); the same energy with fewer springs.
    const WL = ns === 1 ? [1, 0, 0] : ns === 2 ? [1, 0, 0] : [0.85, 0, 0.53];
    const WR = ns === 1 ? [1, 0, 0] : ns === 2 ? [0, 1, 0] : [0, 0.85, -0.53];
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const xin = x0 ? 0.5 * (x0[i] + x1[i]) : 0; // a tank is mono in
      const x = drive > 0 ? Math.tanh(kd * xin) * post : xin;
      let l = 0, rr = 0;
      for (let j = 0; j < ns; j++) {
        const sp = this.s[j], sw = 1.5 * (1 + Math.sin(2 * Math.PI * sp.ph));
        const y = this.pass(sp, 0, x + sp.back, sw); // there: what the pickup hears
        const z = this.pass(sp, 1, y, sw);            // and back to the driver
        sp.lp = z + sp.c * (sp.lp - z);
        // A one-pole high-pass at 40 Hz: without it the loop holds an offset (the allpasses and
        // the low-pass pass DC), which a driven tanh feeds in (measured: 0.6 left after the input).
        sp.h = sp.lp - sp.hx + this.hp * sp.h; sp.hx = sp.lp;
        sp.back = sp.h * sp.g;
        if (++sp.wp >= sp.size) sp.wp = 0;
        l += WL[j] * y; rr += WR[j] * y;
      }
      if (++this.ki >= K) this.ki = 0;
      this.og += (this.ot - this.og) * 0.002;
      l *= this.og; rr *= this.og;
      L[i] = l; if (R !== L) R[i] = rr;
      const m = Math.abs(l) + Math.abs(rr);
      if (m > peak) peak = m;
    }
    for (const sp of this.s) { sp.ph += sp.rate * n / sampleRate; if (sp.ph > 1) sp.ph -= 1; }
    this.quiet = peak < 1e-6 && inPeak < 1e-7 ? this.quiet + 1 : 0;
    if (this.quiet > 8) for (const sp of this.s) { sp.d.forEach(b => b.fill(0)); sp.ap.forEach(b => b.fill(0)); sp.back = sp.lp = sp.h = sp.hx = 0; }
    return true;
  }
}
registerProcessor('ost-spring', Spring);

// Frequency shifter: every frequency moved by 'shift' Hz (single-sideband). A Hilbert pair (two
// chains of four second-order allpasses, Olli Niemitalo's 90-degree phase-difference network,
// within a degree of 90 from 20 Hz to 15 kHz at 44.1 kHz; the first chain one sample later) gives the sound and its 90-degree
// twin; I cos(phi) + Q sin(phi) is the sound moved up. The right side moves by -shift with Stereo
// opposite. Feedback sends the shifted sound back in after Delay (soft-clipped), so each echo is
// moved again: it climbs or falls round and round.
const HIL_A = [0.6923878, 0.9360654322959, 0.9882295226860, 0.9987488452737].map(a => a * a);
const HIL_B = [0.4021921162426, 0.8561710882420, 0.9722909545651, 0.9952884791278].map(a => a * a);
class Hilbert {
  constructor() { this.a = new Float64Array(16); this.b = new Float64Array(16); this.d = 0; }
  // Four sections, each y = c (x + y[n-2]) - x[n-2]; state per section: x1 x2 y1 y2.
  chain(st, cs, x) {
    for (let k = 0; k < 4; k++) {
      const o = k * 4, y = cs[k] * (x + st[o + 3]) - st[o + 1];
      st[o + 1] = st[o]; st[o] = x; st[o + 3] = st[o + 2]; st[o + 2] = y; x = y;
    }
    return x;
  }
  step(x) { const q = this.chain(this.b, HIL_B, x), i = this.d; this.d = this.chain(this.a, HIL_A, x); return [i, q]; }
}
class Shift extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'shift', defaultValue: 0 }, { name: 'feedback', defaultValue: 0, automationRate: 'k-rate' }, { name: 'opposite', defaultValue: 1, automationRate: 'k-rate' }, { name: 'time', defaultValue: 0.25, automationRate: 'k-rate' }];
  }
  constructor() { super(); this.h = [new Hilbert(), new Hilbert()]; this.ph = 0; this.ring = [new Float32Array(1 << 17), new Float32Array(1 << 17)]; this.w = 0; this.hp = [0, 0, 0, 0]; this.lp = [0, 0];
    this.kh = Math.exp(-2 * Math.PI * 30 / sampleRate); this.kl = 1 - Math.exp(-2 * Math.PI * 9000 / sampleRate); }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0], n = out[0].length, fb = Math.min(0.98, p.feedback[0]), opp = p.opposite[0] >= 0.5;
    const a = inp[0], b = inp[1] || a, M = (1 << 17) - 1, d = Math.max(1, Math.min(M - 1, Math.round(p.time[0] * sampleRate)));
    let loud = 0;
    for (let i = 0; i < n; i++) {
      const sh = p.shift.length > 1 ? p.shift[i] : p.shift[0];
      this.ph += 6.283185307179586 * sh / sampleRate;
      if (this.ph > 6.283185307179586) this.ph -= 6.283185307179586; else if (this.ph < -6.283185307179586) this.ph += 6.283185307179586;
      const c = Math.cos(this.ph), s = Math.sin(this.ph);
      for (let ch = 0; ch < 2; ch++) {
        const r = this.ring[ch], x = (a ? (ch ? b[i] : a[i]) : 0) + fb * r[(this.w - d) & M];
        const iq = this.h[ch].step(x);
        const y = ch && opp ? iq[0] * c - iq[1] * s : iq[0] * c + iq[1] * s;
        // In the loop: a 30 Hz high-pass and a 9 kHz low-pass, so what is moved below 0 Hz or up
        // towards the top (where the phase network stops working) dies away instead of building up.
        const hx = this.hp[ch * 2], hy = this.kh * (this.hp[ch * 2 + 1] + y - hx);
        this.hp[ch * 2] = y; this.hp[ch * 2 + 1] = hy;
        this.lp[ch] += this.kl * (hy - this.lp[ch]);
        r[this.w] = Math.tanh(this.lp[ch]);
        if (out[ch]) out[ch][i] = y;
        if (y > loud) loud = y; else if (-y > loud) loud = -y;
      }
      this.w = (this.w + 1) & M;
    }
    // Skip work once nothing comes in and the feedback has died away.
    return true;
  }
}
registerProcessor('ost-shift', Shift);

// Chaos: the Lorenz system (sigma 10, beta 8/3, rho from Wildness: 24 = settles towards one side,
// 46 = flips between the two often), integrated with RK4 once a sample, Speed = Lorenz time units a
// second. Output 'side' = x / 18, 'height' = (z - 25) / 15, both held to -1..1. Each node starts at
// a random point on the attractor, so every note takes its own path.
class Chaos extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'rate', defaultValue: 1, automationRate: 'k-rate' }, { name: 'wild', defaultValue: 0.5, automationRate: 'k-rate' },
      { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.start = Math.round((q.start || 0) * sampleRate); this.height = q.output === 'height';
    this.x = Math.random() * 2 - 1; this.y = Math.random() * 2 - 1; this.z = 20 + Math.random() * 10;
    for (let i = 0; i < 1500 + Math.random() * 3000; i++) this.rk(0.01, 28); // onto the attractor
  }
  f(x, y, z, r) { return [10 * (y - x), x * (r - z) - y, x * y - 2.6666667 * z]; }
  rk(h, r) {
    const { x, y, z } = this;
    const k1 = this.f(x, y, z, r), k2 = this.f(x + h / 2 * k1[0], y + h / 2 * k1[1], z + h / 2 * k1[2], r);
    const k3 = this.f(x + h / 2 * k2[0], y + h / 2 * k2[1], z + h / 2 * k2[2], r), k4 = this.f(x + h * k3[0], y + h * k3[1], z + h * k3[2], r);
    this.x += h / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    this.y += h / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    this.z += h / 6 * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
  }
  process(inputs, [out], p) {
    if (currentTime > p.stopAt[0]) return false;
    const y = out[0], n = y.length, r = 24 + 22 * Math.min(1, Math.max(0, p.wild[0]));
    const steps = Math.max(1, Math.ceil(Math.abs(p.rate[0]) / sampleRate / 0.004)), h = Math.abs(p.rate[0]) / sampleRate / steps;
    for (let i = 0; i < n; i++) {
      if (currentFrame + i < this.start) { y[i] = 0; continue; }
      for (let k = 0; k < steps; k++) this.rk(h, r);
      const v = this.height ? (this.z - 25) / 15 : this.x / 18;
      y[i] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
    return true;
  }
}
registerProcessor('ost-chaos', Chaos);

// Sample & hold (the ARP 2600's): the 'input' AudioParam (modulations sum into it), or its own white
// noise when nothing is connected (\`noise\`), is caught when the clock ticks and held. Clock
// 'timer': at the start frame and then every 1 / rate seconds, counted sample by sample from the
// start (so a synced rate lands on the tempo's grid as a synced LFO does); 'note': once, at the
// start; 'key': at the start and whenever the 'trig' param changes value (the engine steps it at
// each note, sample-accurately). Glide: each new value slides in linearly over that many seconds.
class SampleHold extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'input', defaultValue: 0, automationRate: 'a-rate' }, { name: 'rate', defaultValue: 8, automationRate: 'k-rate' },
      { name: 'trig', defaultValue: 0, automationRate: 'a-rate' }, { name: 'glide', defaultValue: 0, minValue: 0, automationRate: 'k-rate' },
      { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.start = Math.round((q.start || 0) * sampleRate); this.clock = q.clock || 'timer'; this.noise = !!q.noise;
    this.ph = 0; this.on = false; this.from = 0; this.to = 0; this.cur = 0; this.g = 1; this.trig = 0;
  }
  process(inputs, [out], p) {
    if (currentTime > p.stopAt[0]) return false;
    const y = out[0], n = y.length, x = p.input, tr = p.trig, xw = x.length > 1, tw = tr.length > 1;
    const dph = Math.max(0, p.rate[0]) / sampleRate, gl = p.glide[0] * sampleRate, dg = gl > 1 ? 1 / gl : 1;
    for (let i = 0; i < n; i++) {
      if (currentFrame + i < this.start) { y[i] = 0; continue; }
      let fire = false, first = false;
      if (!this.on) { this.on = fire = first = true; this.trig = tr[tw ? i : 0]; }
      else if (this.clock === 'timer') { this.ph += dph; if (this.ph >= 1 - 1e-9) { this.ph -= 1; if (this.ph < 0) this.ph = 0; fire = true; } }
      else if (this.clock === 'key') { const t = tr[tw ? i : 0]; if (t !== this.trig) { this.trig = t; fire = true; } }
      if (fire) {
        this.from = this.cur; this.to = this.noise ? Math.random() * 2 - 1 : x[xw ? i : 0];
        this.g = first ? 1 : 0;
      }
      if (this.g < 1) { this.g += dg; if (this.g > 1) this.g = 1; }
      this.cur = this.from + (this.to - this.from) * this.g;
      y[i] = this.cur;
    }
    return true;
  }
}
registerProcessor('ost-sh', SampleHold);

// Follower: what it hears turned into a movement (the MS-20's External Signal Processor, the ARP
// 2600's envelope follower). Loudness: the channels' average rectified and followed with Attack
// (time to 90%) and Release (time to 10%), times Gain, up to 1. Gate: a fast peak detector
// (0.3 ms up, 20 ms down) opens it above Threshold and closes it 6 dB below; the 0/1 then rises
// over Attack and falls over Release. Pitch: YIN on the sound low-passed and taken down to about
// 11-12 kHz, a 25 ms window looked at every 4 ms for periods of 50 Hz to 1.5 kHz; a median of the
// last three readings; anything quieter than Threshold or not clearly pitched keeps the last
// pitch. Output = octaves from Counted from (the 'ref' note), moved there over Glide.
const FOLLOW_LN10 = 2.302585;
const followCoef = t => Math.exp(-FOLLOW_LN10 / (Math.max(1e-5, t) * sampleRate));
class Follow extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'gain', defaultValue: 2, automationRate: 'k-rate' }, { name: 'attack', defaultValue: 0.005, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.15, automationRate: 'k-rate' }, { name: 'threshold', defaultValue: -36, automationRate: 'k-rate' },
      { name: 'smooth', defaultValue: 0.02, automationRate: 'k-rate' }, { name: 'ref', defaultValue: 60, automationRate: 'k-rate' },
      { name: 'stopAt', defaultValue: 1e9, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const q = (o && o.processorOptions) || {};
    this.mode = q.output === 'pitch' ? 1 : q.output === 'gate' ? 2 : 0;
    this.start = Math.round((q.start || 0) * sampleRate);
    this.env = 0; this.det = 0; this.open = false; this.y = 0;
    this.oct = null; this.hist = []; // the pitch heard, in octaves from A4 (null until something pitched is heard)
    if (this.mode === 1) {
      const D = this.D = Math.max(1, Math.round(sampleRate / 12000)), r = this.rate = sampleRate / D;
      this.W = Math.round(0.025 * r); this.tmax = Math.ceil(r / 50); this.tmin = Math.max(2, Math.floor(r / 1500));
      this.N = this.W + this.tmax + 2; this.buf = new Float32Array(this.N * 2); this.w = 0; this.k = 0; this.filled = 0;
      this.NF = this.N * D; this.full = new Float32Array(this.NF * 2); this.wf = 0; // the same span at the full rate, for the last refinement
      this.hop = Math.max(1, Math.round(0.004 * r)); this.since = 0; this.d = new Float32Array(this.tmax + 2);
      // A 4th-order Butterworth low-pass at 0.3 × the reduced rate, against aliasing.
      this.lp = [0.5412, 1.3066].map(Q => {
        const w0 = 2 * Math.PI * 0.3 * r / sampleRate, cs = Math.cos(w0), al = Math.sin(w0) / (2 * Q), a0 = 1 + al;
        return { b0: (1 - cs) / 2 / a0, b1: (1 - cs) / a0, b2: (1 - cs) / 2 / a0, a1: -2 * cs / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
      });
    }
  }
  analyse(thr) {
    const x = this.buf, W = this.W, s = this.w + this.N - W, tmax = this.tmax, d = this.d;
    let e = 0;
    for (let j = 0; j < W; j++) e += x[s + j] * x[s + j];
    if (Math.sqrt(2 * e / W) < thr || e === 0) return; // too quiet: keep the last pitch
    // YIN: the difference at each lag, divided by its running mean.
    d[0] = 1;
    let run = 0, tau = -1, best = 1, bestTau = -1;
    for (let t = 1; t <= tmax + 1; t++) {
      let sum = 0;
      for (let j = 0; j < W; j++) { const v = x[s + j] - x[s + j - t]; sum += v * v; }
      run += sum;
      d[t] = run > 0 ? sum * t / run : 1;
    }
    // Each dip's depth between the lags (a parabola through it): at the reduced rate a high note's
    // period falls between whole lags, and its dip would look shallower than the one at twice it.
    const depth = t => { const a = d[t - 1], b = d[t], c = d[t + 1], k = a - 2 * b + c; return k > 0 ? b - (a - c) * (a - c) / (8 * k) : b; };
    const dip = t => d[t] <= d[t - 1] && d[t] <= d[t + 1];
    for (let t = this.tmin; t <= tmax; t++) if (dip(t)) { const v = depth(t); if (v < best) { best = v; bestTau = t; } }
    if (best > 0.2) return; // nothing clearly pitched: keep the last pitch
    // The first dip nearly as deep as the deepest (YIN's threshold, made relative): a strong
    // harmonic (a sung vowel's formant) makes a shallower dip at a fraction of the period.
    const accept = Math.min(0.15, best + 0.02);
    for (let t = this.tmin; t <= tmax; t++) if (dip(t) && depth(t) <= accept) { tau = t; break; }
    if (tau < 0) tau = bestTau;
    const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
    const fine = tau + (den > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0);
    // Refined at the full rate: the plain difference at the three whole lags nearest, and a parabola
    // through them (at the reduced rate alone, 1.3 kHz read 10 cents sharp).
    const F = this.full, WF = W * this.D, sf = this.wf + this.NF - WF, L = Math.round(fine * this.D), dl = [0, 0, 0];
    let lag = fine * this.D;
    if (L - 1 >= 1 && L + 1 + WF <= this.NF) {
      for (let k = 0; k < 3; k++) { let sum = 0; for (let j = 0; j < WF; j++) { const v = F[sf + j] - F[sf + j - (L - 1 + k)]; sum += v * v; } dl[k] = sum; }
      const dd = dl[0] - 2 * dl[1] + dl[2];
      if (dd > 0 && dl[1] <= dl[0] && dl[1] <= dl[2]) lag = L + Math.max(-0.5, Math.min(0.5, (dl[0] - dl[2]) / (2 * dd)));
    }
    const oct = Math.log2(sampleRate / lag / 440);
    // The median of the last three readings: one caught on a harmonic is left out.
    const h = this.hist; h.push(oct); if (h.length > 3) h.shift();
    this.oct = h.length < 3 ? oct : [...h].sort((p, q) => p - q)[h.length >> 1];
  }
  process(inputs, [out], p) {
    if (currentTime > p.stopAt[0]) return false;
    const y = out[0], n = y.length, inp = inputs[0] || [], chans = inp.length, g = p.gain[0];
    const thr = Math.pow(10, p.threshold[0] / 20), cA = followCoef(p.attack[0]), cR = followCoef(p.release[0]);
    for (let i = 0; i < n; i++) {
      if (currentFrame + i < this.start) { y[i] = 0; continue; }
      let x = 0;
      for (let c = 0; c < chans; c++) x += inp[c][i];
      if (chans > 1) x /= chans;
      if (this.mode === 0) {
        const a = (x < 0 ? -x : x) * g;
        this.env = a + (this.env - a) * (a > this.env ? cA : cR);
        y[i] = this.env > 1 ? 1 : this.env;
      } else if (this.mode === 2) {
        const a = (x < 0 ? -x : x) * g;
        this.det = a + (this.det - a) * (a > this.det ? this.cFa || (this.cFa = followCoef(0.0003)) : this.cFr || (this.cFr = followCoef(0.02)));
        if (!this.open && this.det > thr) this.open = true; else if (this.open && this.det < thr * 0.5) this.open = false;
        const to = this.open ? 1 : 0;
        this.y = to + (this.y - to) * (to > this.y ? cA : cR);
        y[i] = this.y;
      } else {
        for (const f of this.lp) { const v = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2; f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = v; x = v; }
        this.full[this.wf] = x; this.full[this.wf + this.NF] = x; this.wf = (this.wf + 1) % this.NF;
        if (++this.k >= this.D) {
          this.k = 0;
          this.buf[this.w] = x; this.buf[this.w + this.N] = x; // written twice, so the window is always in one piece
          this.w = (this.w + 1) % this.N;
          if (this.filled < this.N) this.filled++;
          if (++this.since >= this.hop && this.filled >= this.N) { this.since = 0; this.analyse(thr); }
        }
        y[i] = this.y;
      }
    }
    if (this.mode === 1) {
      // Glide to the pitch heard, a block at a time (per sample inside the block).
      const to = this.oct === null ? 0 : this.oct - (p.ref[0] - 69) / 12, cS = followCoef(p.smooth[0]);
      if (this.oct !== null && this.first !== false) { this.y = to; this.first = false; } // the first pitch heard is taken at once
      for (let i = 0; i < n; i++) { if (currentFrame + i < this.start) continue; this.y = to + (this.y - to) * cS; y[i] = this.y; }
    }
    return true;
  }
}
registerProcessor('ost-follow', Follow);
`;

export const WORKLET_FX = ['crusher', 'stutter', 'freeze', 'resonance', 'grains', 'spectral', 'shift', 'gchaos', 'gsh', 'gslew', 'gfollow', 'gdriver'];
export const WORKLET_VOICES = ['string', 'piano', 'resonator', 'chaos', 'sh', 'slew', 'wavetable', 'follow', 'driver']; // voice modules that need the worklet
// Modules that need it only with some settings: a synced Oscillator, an analog Filter.
export const needsWorklet = m => (m.type === 'osc' && (m.params?.sync === 'on' || m.params?.wave === 'pulse')) || (m.type === 'filter' && (m.params?.character === 'analog' || m.params?.character === 'ms20')) || (m.type === 'reverb' && (m.params?.type === 'lush' || m.params?.type === 'spring'));
export const WORKLET_HELPED = ['rotary']; // effects that work without it, better with it (rebuilt once it has loaded)
const loaded = new WeakMap(); // AudioContext -> Promise, then true once ready
export function ensureFx(ac) {
  if (!loaded.has(ac)) {
    const p = ac.audioWorklet.addModule(URL.createObjectURL(new Blob([CODE, WAVETABLE_WORKLET, LOUDNESS_WORKLET], { type: 'text/javascript' })))
      .then(() => { loaded.set(ac, true); return true; }, () => false);
    loaded.set(ac, p);
  }
  const v = loaded.get(ac);
  return v === true ? Promise.resolve(true) : v;
}
export const fxReady = ac => loaded.get(ac) === true;
