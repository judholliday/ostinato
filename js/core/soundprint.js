// Sound prints: the measurements of one note (a stretch of a recording, or a sound rendered playing
// the same note), and how far apart two of them are. No DOM or audio here, so the tests can run it
// (tools/matchtest.mjs). Design: docs/sound-match-design.md §2.
//
//   findNote(chans, sr, from?)              → { from, to } seconds: the first clear note at or after `from`
//   soundPrint(chans, sr, { from, to })     → a print (pitch, loudness shape, bands, brightness,
//                                             harmonics, noise, movement, width, and a picture)
//   comparePrints(target, candidate)        → { match 0–100, parts: [{ key, label, score, says }] }
//   describePrint(p)                        → "C3 · plucked · rings 2.4 s · vibrato 5.5 Hz"
//   heldFor(p)                              → how long to hold a key to play the note the print heard
//
// Every level is in dB relative to the note's own loudest moment, so a print doesn't depend on how
// loud the recording is. Times are seconds from the note's start (its onset).
import { fft } from './spectral.js';

const FLOOR = -60;           // dB below the note's peak where comparisons stop caring
const ENV_HOP = 0.005;       // the loudness curve: 5 ms steps
const SPEC_HOP = 0.0116;     // spectral frames: about 11.6 ms apart (512 samples at 44.1 kHz)
const BANDS = 24, BAND_LO = 40, BAND_HI = 16000;
const PIC_ROWS = 120, PIC_LO = 30, PIC_HI = 16000;
const PARTIALS = 12, MOMENTS = [0.05, 0.3, 1];
const MAX_SECONDS = 8;
export const PRINT_LIMITS = { maxSeconds: MAX_SECONDS, picLo: PIC_LO, picHi: PIC_HI, picRows: PIC_ROWS };

const dbOf = p => 10 * Math.log10(p + 1e-20);
const clampDb = d => Math.max(FLOOR, d);
const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const noteName = n => `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
export const midiOf = hz => 69 + 12 * Math.log2(hz / 440);
const hzText = hz => (hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`);
const secText = s => (s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(1)} s`);

// Mono (the two sides averaged) between two sample positions.
function monoOf(chans, a, b) {
  const out = new Float32Array(Math.max(0, b - a));
  for (const c of chans) for (let i = 0; i < out.length; i++) out[i] += c[a + i] / chans.length;
  return out;
}

// RMS level in dB every `hop` seconds over the whole signal.
function envelope(x, sr, hop = ENV_HOP) {
  const step = Math.max(1, Math.round(sr * hop)), win = step * 2, n = Math.ceil(x.length / step), out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0, c = 0;
    for (let i = k * step - (step >> 1), e = i + win; i < e; i++) if (i >= 0 && i < x.length) { s += x[i] * x[i]; c++; }
    out[k] = dbOf(s / Math.max(1, c));
  }
  return out;
}

// The first clear note at or after `from` seconds: where the level first rises well above the
// background, to where it has died away, the next note starts, or 8 s later.
export function findNote(chans, sr, from = 0) {
  const x = monoOf(chans, 0, chans[0].length), env = envelope(x, sr, 0.01), n = env.length;
  if (!n) return null;
  const sorted = [...env].sort((a, b) => a - b), floor = sorted[Math.floor(n * 0.1)], peak = sorted[n - 1];
  if (peak < -80) return null;
  const on = Math.min(peak - 10, Math.max(floor + 15, peak - 45)); // a recording that is all note has a high floor
  let k = Math.max(0, Math.floor(from / 0.01));
  while (k < n && env[k] < on) k++;
  if (k >= n) return null;
  // Back to where the rise began (within 50 ms), so the attack is whole.
  let start = k;
  while (start > 0 && k - start < 5 && env[start - 1] < env[start] - 1) start--;
  let top = -Infinity, end = n;
  for (let j = start; j < n; j++) {
    if ((j - start) * 0.01 > MAX_SECONDS) { end = j; break; }
    top = Math.max(top, env[j]);
    if (j > k + 5 && env[j] < Math.max(floor + 6, top - 50)) { end = j; break; }
    // A new note: after dipping, the level jumps 9 dB within 50 ms.
    if (j > k + 10 && env[j] - Math.min(...env.slice(j - 5, j)) > 9 && env[j] > top - 20) { end = j - 2; break; }
  }
  return { from: Math.max(0, start * 0.01 - 0.01), to: Math.min(x.length / sr, end * 0.01) };
}

// The step of a loudness curve where the note is let go: a bend from a gentle slope to a much steeper
// one that it doesn't come back from. null when there's none (it dies away by itself, or is cut off).
function releaseAt(env, from) {
  const back = Math.round(0.25 / ENV_HOP), on = Math.round(0.15 / ENV_HOP), third = Math.round(0.05 / ENV_HOP);
  const near = k => { let s = 0; for (let i = k - third; i <= k; i++) s += env[i]; return s / (third + 1); };
  const rest = new Float32Array(env.length + 1).fill(FLOOR); // the loudest from here on
  for (let i = env.length - 1; i >= 0; i--) rest[i] = Math.max(env[i], rest[i + 1]);
  let best = null, bend = 0, wobbles = 0; // wobbles: the steepest fall it did come back from
  for (let k = from + back + third; k + on < env.length; k++) {
    if (env[k] < -35) break;
    const now = near(k), before = Math.max(0, near(k - back) - now) / back, after = (now - near(k + on)) / on;
    const steeper = (after - before) * on; // dB more in 0.15 s than it was falling
    if (steeper <= 5 || after <= 2.5 * before) { if (best != null && k > best + on) break; continue; }
    if (rest[k + on] >= now - 5) wobbles = Math.max(wobbles, steeper);
    else if (steeper > bend) { bend = steeper; best = k; }
  }
  return bend > 1.5 * wobbles ? best : null;
}

const hann = new Map();
function hannOf(n) {
  if (!hann.has(n)) hann.set(n, Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)));
  return hann.get(n);
}
// The window's own autocorrelation, which every frame's is divided by (so long lags aren't
// penalised for the window's taper, which would favour the octave above).
const winAc = new Map();
function windowAc(n) {
  if (!winAc.has(n)) {
    const w = hannOf(n), re = new Float32Array(2 * n), im = new Float32Array(2 * n);
    re.set(w);
    fft(re, im);
    for (let i = 0; i < 2 * n; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    fft(re, im, true);
    winAc.set(n, re.slice(0, n));
  }
  return winAc.get(n);
}

// Pitch (Hz) and how sure (0–1) from one frame's power spectrum (2n points, zero-padded).
function framePitch(pre, pim, n, sr) {
  const re = Float32Array.from(pre), im = new Float32Array(pre.length);
  for (let i = 0; i < re.length; i++) { re[i] = pre[i] * pre[i] + pim[i] * pim[i]; }
  fft(re, im, true);
  const w = windowAc(n), r0 = re[0] / w[0];
  if (!(r0 > 1e-12)) return { hz: 0, conf: 0 };
  const lo = Math.max(2, Math.floor(sr / 2000)), hi = Math.min(Math.floor(sr / 38), Math.floor(n / 3));
  const r = l => re[l] / w[l] / r0;
  let best = 0;
  for (let l = lo; l <= hi; l++) best = Math.max(best, r(l));
  if (best < 0.3) return { hz: 0, conf: best };
  // The first strong peak, not the strongest (that is often an octave below).
  for (let l = lo + 1; l < hi; l++) {
    const v = r(l);
    if (v >= 0.8 * best && v >= r(l - 1) && v >= r(l + 1)) {
      const a = r(l - 1), c = r(l + 1), d = a - 2 * v + c, shift = d ? 0.5 * (a - c) / d : 0;
      return { hz: sr / (l + shift), conf: v };
    }
  }
  return { hz: 0, conf: best };
}

// The strongest rate (2–12 Hz) and depth of a wobble in a series sampled every `hop` seconds,
// after taking its straight-line trend away.
function wobble(series, hop) {
  const n = series.length;
  if (n * hop < 0.6) return { rate: 0, depth: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += series[i]; sxx += i * i; sxy += i * series[i]; }
  const slope = (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx), icpt = (sy - slope * sx) / n;
  const y = series.map((v, i) => v - (icpt + slope * i));
  let rate = 0, amp = 0;
  for (let f = 2; f <= 12; f += 0.25) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)); re += y[i] * h * Math.cos(2 * Math.PI * f * i * hop); im += y[i] * h * Math.sin(2 * Math.PI * f * i * hop); }
    const a = 4 * Math.hypot(re, im) / n; // a sine of amplitude a reads a (Hann's gain is 1/2)
    if (a > amp) { amp = a; rate = f; }
  }
  return { rate, depth: 2 * amp }; // depth: peak to peak
}

export function soundPrint(chans, sr, { from = 0, to } = {}) {
  const len = chans[0].length;
  const a = Math.max(0, Math.round(from * sr)), b = Math.min(len, Math.round(Math.min(to ?? len / sr, from + MAX_SECONDS) * sr));
  const x = monoOf(chans, a, b), seconds = x.length / sr;

  // Loudness shape.
  const envRaw = envelope(x, sr), peakDb = Math.max(...envRaw);
  const env = Array.from(envRaw, v => clampDb(v - peakDb));
  const peakAt = env.indexOf(0) * ENV_HOP;
  let attackFrom = 0;
  while (attackFrom < env.length && env[attackFrom] < -20) attackFrom++;
  let attackTo = attackFrom;
  while (attackTo < env.length && env[attackTo] < -4) attackTo++;
  // As the length of a straight rise: −20 to −4 dB is 0.53 of one. (Not to the peak itself, which a
  // held note may creep up to seconds later.)
  const attack = Math.max(0, (attackTo - attackFrom) * ENV_HOP / 0.53);
  let ringEnd = env.length - 1;
  while (ringEnd > 0 && env[ringEnd] < -40) ringEnd--;
  const rings = ringEnd >= env.length - 2 ? null : (ringEnd - attackTo) * ENV_HOP; // null: still sounding at the end
  // Where the key was let go, if it shows; then whether it's held or dying away until then: does it
  // stay within a few dB for a while (40–85% of the time the key is down)?
  const released = releaseAt(env, attackTo), down = released ?? env.length;
  const mid = env.slice(Math.floor(down * 0.4), Math.floor(down * (released == null ? 0.7 : 0.85)));
  const midSlope = mid.length > 4 ? (median(mid.slice(-Math.ceil(mid.length / 4))) - median(mid.slice(0, Math.ceil(mid.length / 4)))) / (mid.length * 0.75 * ENV_HOP) : -99;
  const sustain = mid.length > 4 && midSlope > -6 && median(mid) > -30 ? median(mid) : null;

  // Spectral frames: Hann, zero-padded to twice its length (finer bins, and a linear
  // autocorrelation for the pitch).
  const N = 2 ** Math.round(Math.log2(sr * 0.093)), F = 2 * N, hop = Math.max(1, Math.round(sr * SPEC_HOP));
  const w = hannOf(N), binHz = sr / F, scale = 2 / (N / 2);
  const bandEdges = Array.from({ length: BANDS + 1 }, (_, i) => BAND_LO * (BAND_HI / BAND_LO) ** (i / BANDS));
  const picEdges = Array.from({ length: PIC_ROWS + 1 }, (_, i) => PIC_HI * (PIC_LO / PIC_HI) ** (i / PIC_ROWS));
  const frames = [], re = new Float32Array(F), im = new Float32Array(F);
  let loudest = -Infinity;
  for (let at = -N / 2; at < x.length - N / 4; at += hop) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < N; i++) { const k = at + i; if (k >= 0 && k < x.length) re[i] = x[k] * w[i]; }
    fft(re, im);
    const mag = new Float32Array(F / 2);
    let total = 0, cen = 0, logSum = 0, linSum = 0, nf = 0;
    for (let k = 1; k < F / 2; k++) {
      const m = Math.hypot(re[k], im[k]) * scale, hz = k * binHz;
      mag[k] = m;
      if (hz >= BAND_LO && hz <= BAND_HI) { const p = m * m; total += p; cen += p * hz; }
      if (hz >= 100 && hz <= 10000) { logSum += Math.log(m * m + 1e-20); linSum += m * m; nf++; }
    }
    const bands = new Float32Array(BANDS);
    for (let j = 0, k = Math.ceil(BAND_LO / binHz); j < BANDS; j++) {
      let p = 0;
      for (; k * binHz < bandEdges[j + 1] && k < F / 2; k++) p += mag[k] * mag[k];
      bands[j] = dbOf(p);
    }
    const pic = new Float32Array(PIC_ROWS);
    for (let r = 0; r < PIC_ROWS; r++) {
      const k0 = Math.max(1, Math.floor(picEdges[r + 1] / binHz)), k1 = Math.min(F / 2 - 1, Math.max(k0, Math.ceil(picEdges[r] / binHz)));
      let m = 0;
      for (let k = k0; k <= k1; k++) m = Math.max(m, mag[k]);
      pic[r] = 20 * Math.log10(m + 1e-10);
    }
    const t = (at + N / 2) / sr;
    const { hz, conf } = framePitch(re, im, N, sr);
    const level = dbOf(total);
    loudest = Math.max(loudest, level);
    frames.push({ t, level, mag, bands, pic, centroid: total > 0 ? cen / total : 0, flat: nf ? Math.exp(logSum / nf) / (linSum / nf + 1e-20) : 0, hz, conf });
  }
  for (const f of frames) {
    f.level = clampDb(f.level - loudest);
    for (let j = 0; j < BANDS; j++) f.bands[j] = clampDb(f.bands[j] - loudest);
  }
  const picTop = Math.max(...frames.map(f => Math.max(...f.pic)));

  // Pitch: the frames that are sure of it, loud enough, after the first 30 ms.
  const sure = frames.filter(f => f.conf > 0.75 && f.level > -30 && f.t > 0.03 && f.hz > 0);
  const pitched = sure.length >= Math.max(3, frames.filter(f => f.level > -30).length * 0.4);
  const hz = pitched ? median(sure.map(f => f.hz)) : 0;
  const cents = f => 1200 * Math.log2(f.hz / hz);
  const track = pitched ? frames.map(f => (f.conf > 0.75 && f.hz > 0 && Math.abs(1200 * Math.log2(f.hz / hz)) < 300 ? cents(f) : null)) : [];
  const early = track.slice(0, Math.ceil(0.08 / SPEC_HOP)).filter(v => v != null);
  const startCents = pitched && early.length ? median(early) : 0;

  // Harmonics at a few moments: each partial's level relative to the strongest, and how far the
  // partials sit from whole multiples (cents, averaged over 2–8).
  const harmonics = [];
  if (pitched) {
    for (const m of MOMENTS) {
      if (m > seconds - 0.05) break;
      // Averaged over the frames around it (more, later on): two detuned oscillators cancel one
      // partial at one instant and another the next.
      const near = frames.filter(g => Math.abs(g.t - m) <= Math.max(0.02, m * 0.3)), f = { mag: new Float32Array(F / 2) };
      for (const g of near) for (let k = 0; k < F / 2; k++) f.mag[k] += g.mag[k] ** 2 / near.length;
      for (let k = 0; k < F / 2; k++) f.mag[k] = Math.sqrt(f.mag[k]);
      const lv = [], dev = [];
      for (let p = 1; p <= PARTIALS; p++) {
        const want = p * hz, k0 = Math.floor(want * 0.97 / binHz), k1 = Math.ceil(want * 1.03 / binHz);
        let bm = 0, bk = 0;
        for (let k = Math.max(1, k0); k <= Math.min(F / 2 - 1, k1); k++) if (f.mag[k] > bm) { bm = f.mag[k]; bk = k; }
        lv.push(20 * Math.log10(bm + 1e-10));
        if (p >= 2 && p <= 8 && bk) dev.push(1200 * Math.log2(bk * binHz / want));
      }
      const top = Math.max(...lv);
      harmonics.push({ at: m, levels: lv.map(v => Math.max(-50, v - top)), stretch: dev.length ? median(dev) : 0 });
    }
  }

  // Noise: how flat the spectrum is (1 = white noise, near 0 = clear partials) at the attack and after.
  const flatOf = fs => (fs.length ? median(fs.map(f => f.flat)) : 0);
  const noise = { attack: flatOf(frames.filter(f => f.t < 0.06 && f.level > -40)), body: flatOf(frames.filter(f => f.t > 0.15 && f.level > -40)) };

  // Movement over the part that rings: vibrato (cents) and tremolo (dB).
  const bodyFrom = Math.ceil(Math.max(0.15, peakAt + 0.05) / SPEC_HOP);
  const body = frames.slice(bodyFrom).filter(f => f.level > -40);
  const vib = pitched ? wobble(track.slice(bodyFrom).filter(v => v != null), SPEC_HOP) : { rate: 0, depth: 0 };
  const trem = wobble(body.map(f => f.level), SPEC_HOP);

  // Width: the side's energy against the middle's (dB; −40 = mono).
  let width = -40;
  if (chans.length > 1) {
    let m2 = 0, s2 = 0;
    for (let i = a; i < b; i++) { const l = chans[0][i], r = chans[1][i]; m2 += ((l + r) / 2) ** 2; s2 += ((l - r) / 2) ** 2; }
    width = Math.max(-40, Math.min(0, dbOf(s2) - dbOf(m2)));
  }

  return {
    seconds, sr, hop: SPEC_HOP, envHop: ENV_HOP,
    env, attack, rings, sustain, peakAt, released: released == null ? null : released * ENV_HOP,
    frames: frames.map(f => ({ t: f.t, level: f.level, bands: f.bands, centroid: f.centroid, flat: f.flat })),
    pic: { rows: PIC_ROWS, lo: PIC_LO, hi: PIC_HI, top: picTop, cols: frames.map(f => f.pic) },
    pitched, hz, note: pitched ? Math.round(midiOf(hz)) : null, offCents: pitched ? Math.round(100 * (midiOf(hz) - Math.round(midiOf(hz)))) : 0,
    startCents, track, harmonics, noise,
    vibrato: vib.depth >= 6 ? vib : { rate: 0, depth: 0 },
    tremolo: trem.depth >= 1.5 ? trem : { rate: 0, depth: 0 },
    width,
  };
}

// How long to hold a key so a sound plays the note the print heard: until it was let go when that
// shows, or until a held level falls away, or the whole stretch for a sound that dies away by itself.
export function heldFor(p) {
  if (p.released != null) return Math.max(0.05, p.released);
  if (p.sustain == null) return p.seconds;
  let k = p.env.length - 1;
  while (k > 0 && p.env[k] < p.sustain - 10) k--;
  return Math.max(0.05, Math.min(p.seconds, k * p.envHop));
}

export function describePrint(p) {
  const parts = [];
  if (p.pitched) parts.push(`${noteName(p.note)}${Math.abs(p.offCents) >= 10 ? ` ${p.offCents > 0 ? '+' : '−'}${Math.abs(p.offCents)} cents` : ''} (${hzText(p.hz)})`);
  else parts.push('no clear pitch');
  parts.push(p.sustain != null ? (p.attack > 0.15 ? 'swells and holds' : 'held') : p.attack < 0.02 ? 'plucked or struck' : 'swells and fades');
  parts.push(p.rings == null ? `still sounding after ${secText(p.seconds)}` : `rings ${secText(Math.max(0.01, p.rings))}`);
  if (p.vibrato.depth) parts.push(`vibrato ${p.vibrato.rate} Hz`);
  if (p.tremolo.depth) parts.push(`tremolo ${p.tremolo.rate} Hz`);
  if (p.noise.body > 0.3) parts.push('noisy');
  else if (p.noise.attack > 0.3) parts.push('noisy attack');
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Comparing: each part a score 0–100 (100·e^(−error/scale)) and a few words on the biggest
// difference, as "the candidate is …" (the target is the recording).

const PARTS = [
  ['bands', 'Tone', 0.28], ['loudness', 'Loudness shape', 0.24], ['brightness', 'Brightness', 0.14],
  ['harmonics', 'Harmonics', 0.1], ['pitch', 'Pitch movement', 0.1], ['noise', 'Noise', 0.06],
  ['movement', 'Wobble', 0.05], ['width', 'Width', 0.03],
];
export const PART_WEIGHTS = Object.fromEntries(PARTS.map(([key, , w]) => [key, w]));
const score = (err, scale) => Math.round(100 * Math.exp(-Math.max(0, err) / scale));
// The candidate's frame nearest to a time.
const at = (frames, t, hop) => frames[Math.max(0, Math.min(frames.length - 1, Math.round((t - frames[0].t) / hop)))];
const SEGMENTS = [[0, 0.1, 'at the start'], [0.1, 0.5, 'just after the start'], [0.5, Infinity, 'later on']];
const BAND_GROUPS = [[0, 250, 'low end (below 250 Hz)'], [250, 1000, 'low mids (250 Hz–1 kHz)'], [1000, 4000, 'upper mids (1–4 kHz)'], [4000, 20000, 'high end (above 4 kHz)']];

// Both are smoothed over about 50 ms first: the ripple inside a low note's cycles and the beating of
// detuned oscillators land differently every time the same sound is played.
function eased(p) {
  const mean = (get, n, r) => Array.from({ length: n }, (_, k) => { let s = 0, c = 0; for (let i = Math.max(0, k - r); i <= Math.min(n - 1, k + r); i++) { s += 10 ** (get(i) / 10); c++; } return Math.max(FLOOR, 10 * Math.log10(s / c + 1e-12)); });
  const env = mean(i => p.env[i], p.env.length, 4), r = 3, fs = p.frames;
  // The first moments stay sharp, so attacks can still be told apart.
  const frames = fs.map((f, k) => {
    const n = Math.min(r, k), near = fs.slice(k - n, k + n + 1), w = near.map(g => 10 ** (g.level / 10)), tot = w.reduce((a, b) => a + b, 0) || 1;
    return { t: f.t, level: f.level, centroid: near.reduce((s, g, i) => s + g.centroid * w[i], 0) / tot,
      bands: f.bands.map((_, j) => Math.max(FLOOR, 10 * Math.log10(near.reduce((s, g) => s + 10 ** (g.bands[j] / 10), 0) / near.length + 1e-12))) };
  });
  return { ...p, env, frames };
}

export function comparePrints(target, candidate) {
  const T = eased(target), C = eased(candidate), out = [];
  const add = (key, err, scale, says) => out.push({ key, label: PARTS.find(p => p[0] === key)[1], score: score(err, scale), says });
  const frames = T.frames.filter(f => f.level > -50);
  const weight = f => (f.level + 50) / 50;
  const wsum = frames.reduce((s, f) => s + weight(f), 0) || 1;

  // Tone: the 24 bands, frame by frame.
  {
    let err = 0;
    const groupDiff = BAND_GROUPS.map(() => 0);
    const bandHz = j => BAND_LO * (BAND_HI / BAND_LO) ** ((j + 0.5) / BANDS);
    for (const f of frames) {
      const g = at(C.frames, f.t, C.hop), wt = weight(f);
      let e = 0;
      for (let j = 0; j < BANDS; j++) {
        const d = g.bands[j] - f.bands[j];
        e += Math.abs(d);
        const gi = BAND_GROUPS.findIndex(([lo, hi]) => bandHz(j) >= lo && bandHz(j) < hi);
        groupDiff[gi] += d * wt / BANDS * BAND_GROUPS.length;
      }
      err += e / BANDS * wt;
    }
    err /= wsum;
    const g = groupDiff.map(d => d / wsum), worst = g.reduce((bi, d, i) => (Math.abs(d) > Math.abs(g[bi]) ? i : bi), 0);
    add('bands', err, 10, Math.abs(g[worst]) < 2 ? 'close' : `${g[worst] > 0 ? 'too much' : 'too little'} ${BAND_GROUPS[worst][2]}, ${Math.abs(g[worst]).toFixed(0)} dB`);
  }

  // Loudness shape: the 5 ms curves, over the recording's length.
  {
    let err = 0;
    for (let k = 0; k < T.env.length; k++) err += Math.abs(Math.max(-45, T.env[k]) - Math.max(-45, C.env[Math.min(k, C.env.length - 1)] ?? FLOOR));
    err /= T.env.length || 1;
    const says = [];
    if (Math.abs(C.attack - T.attack) > 0.01 && (C.attack > T.attack * 1.6 || C.attack < T.attack / 1.6)) says.push(`attack too ${C.attack > T.attack ? 'slow' : 'fast'} (${secText(C.attack)} vs ${secText(T.attack)})`);
    const ringOf = p => p.rings ?? p.seconds * 2;
    if (Math.abs(ringOf(C) - ringOf(T)) > 0.1 && (ringOf(C) > ringOf(T) * 1.3 || ringOf(C) < ringOf(T) / 1.3))
      says.push(ringOf(C) > ringOf(T) ? `rings too long (${C.rings == null ? 'past the end' : secText(C.rings)} vs ${secText(T.rings)})` : `dies away too soon (${secText(C.rings)} vs ${T.rings == null ? 'still sounding' : secText(T.rings)})`);
    if ((T.sustain == null) !== (C.sustain == null)) says.push(T.sustain != null ? 'fades where the recording holds' : 'holds where the recording fades');
    add('loudness', err, 8, says.join('; ') || 'close');
  }

  // Brightness: the centroid in octaves, and where it differs most.
  {
    let err = 0;
    const seg = SEGMENTS.map(() => ({ d: 0, w: 0, t: 0, c: 0 }));
    for (const f of frames) {
      const g = at(C.frames, f.t, C.hop);
      if (!(f.centroid > 0 && g.centroid > 0)) continue;
      const d = Math.log2(g.centroid / f.centroid), wt = weight(f), s = seg[SEGMENTS.findIndex(([a, b]) => f.t >= a && f.t < b)];
      err += Math.abs(d) * wt;
      s.d += d * wt; s.w += wt; s.t += f.centroid * wt; s.c += g.centroid * wt;
    }
    err /= wsum;
    const worst = seg.reduce((bi, s, i) => (s.w && Math.abs(s.d / s.w) > Math.abs(seg[bi].d / (seg[bi].w || 1)) ? i : bi), 0), s = seg[worst];
    add('brightness', err, 0.7, !s.w || Math.abs(s.d / s.w) < 0.15 ? 'close' : `too ${s.d > 0 ? 'bright' : 'dark'} ${SEGMENTS[worst][2]} (${hzText(s.c / s.w)} vs ${hzText(s.t / s.w)})`);
  }

  // Harmonics: partial levels at the moments both have.
  if (T.pitched || C.pitched) {
    if (T.pitched !== C.pitched) add('harmonics', 30, 10, T.pitched ? 'the recording has a clear pitch, this sound doesn\'t' : 'this sound has a clear pitch, the recording doesn\'t');
    else {
      let err = 0, n = 0, worst = { d: 0 }, stretch = 0;
      for (const h of T.harmonics) {
        const g = C.harmonics.find(x => x.at === h.at);
        if (!g) continue;
        for (let p = 0; p < PARTIALS; p++) {
          const d = g.levels[p] - h.levels[p];
          err += Math.abs(d); n++;
          if (p < 8 && Math.abs(d) > Math.abs(worst.d) && Math.max(g.levels[p], h.levels[p]) > -40) worst = { d, p: p + 1, at: h.at };
        }
        stretch += g.stretch - h.stretch;
      }
      const ord = p => `${p}${p === 1 ? 'st' : p === 2 ? 'nd' : p === 3 ? 'rd' : 'th'}`;
      const says = [];
      if (Math.abs(worst.d) >= 6) says.push(`${worst.p === 1 ? 'the fundamental' : `the ${ord(worst.p)} harmonic`} ${Math.abs(worst.d).toFixed(0)} dB too ${worst.d > 0 ? 'strong' : 'weak'}`);
      if (T.harmonics.length && Math.abs(stretch / T.harmonics.length) > 25) says.push(stretch > 0 ? 'overtones more stretched (more bell-like)' : 'overtones less stretched than the recording\'s');
      add('harmonics', n ? err / n : 0, 10, says.join('; ') || 'close');
    }
  }

  // Pitch movement: how the note starts (a scoop or a fall) and drifts; the recording's tuning
  // against the nearest note is said, not scored.
  if (T.pitched && C.pitched) {
    const diff = Math.abs(C.startCents - T.startCents), err = Math.max(0, diff - 10);
    const says = [];
    const start = c => (Math.abs(c) < 5 ? 'on its note' : `${Math.abs(c).toFixed(0)} cents ${c < 0 ? 'below' : 'above'} it`);
    if (diff > 15) says.push(`starts ${start(C.startCents)} (the recording ${start(T.startCents)})`);
    const off = Math.round(1200 * Math.log2(C.hz / T.hz));
    if (Math.abs(off) >= 10) says.push(`${Math.abs(off)} cents ${off > 0 ? 'sharp' : 'flat'} of the recording`);
    add('pitch', err, 40, says.join('; ') || 'close');
  }

  // Noise: flatness at the attack and while it sounds, in decades.
  {
    const lg = v => Math.log10(Math.max(1e-4, v));
    const da = lg(C.noise.attack) - lg(T.noise.attack), db = lg(C.noise.body) - lg(T.noise.body);
    const big = Math.abs(da) > Math.abs(db) ? ['attack', da] : ['body', db];
    add('noise', (Math.abs(da) + Math.abs(db)) / 2, 0.5, Math.abs(big[1]) < 0.3 ? 'close' : `${big[1] > 0 ? 'noisier' : 'cleaner'} ${big[0] === 'attack' ? 'at the attack' : 'while it sounds'} than the recording`);
  }

  // Wobble: vibrato and tremolo.
  {
    const says = [], v = [T.vibrato, C.vibrato], tr = [T.tremolo, C.tremolo];
    let err = Math.abs(v[1].depth - v[0].depth) / 15 + Math.abs(tr[1].depth - tr[0].depth) / 4;
    if (v[0].depth && v[1].depth) err += Math.abs(v[1].rate - v[0].rate) / 1.5;
    if (tr[0].depth && tr[1].depth) err += Math.abs(tr[1].rate - tr[0].rate) / 4;
    const wob = (name, [t, c], unit) => {
      if (t.depth && !c.depth) says.push(`no ${name} (the recording: ${t.rate} Hz, ${t.depth.toFixed(0)} ${unit})`);
      else if (!t.depth && c.depth) says.push(`${name} the recording doesn't have`);
      else if (t.depth && Math.abs(c.rate - t.rate) > 1) says.push(`${name} ${c.rate > t.rate ? 'faster' : 'slower'} (${c.rate} Hz vs ${t.rate} Hz)`);
    };
    wob('vibrato', v, 'cents'); wob('tremolo', tr, 'dB');
    add('movement', err, 1, says.join('; ') || 'close');
  }

  // Width.
  {
    const d = C.width - T.width;
    add('width', Math.abs(d), 12, Math.abs(d) < 4 ? 'close' : `${d > 0 ? 'wider' : 'narrower'} than the recording`);
  }

  const wsumP = out.reduce((s, p) => s + PARTS.find(x => x[0] === p.key)[2], 0);
  const match = Math.round(out.reduce((s, p) => s + p.score * PARTS.find(x => x[0] === p.key)[2], 0) / wsumP);
  return { match, parts: out };
}
