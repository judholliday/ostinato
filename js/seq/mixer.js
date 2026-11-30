// The Sequencer's mix for computer sounds (model.js: a track's pan, reverb, delay, duck, sidechain;
// the song's mix). Each track's sound, after its own effects, goes through a strip:
//   input → EQ (high-pass, low shelf, mid peak, high shelf) → ride → filter → pan → Squeeze
//         → duck (side-chain gain) → level (a bus's level and mute) → meter → out (the master, or
//         the track's bus)
// A bus (model.js buses) is a strip of its own, keyed 'b0'…, with an effect rack in front of it:
//   tracks on it → rack → EQ → … → level → out
// Squeeze (a compressor) comes after the panner: a compressor makes a mono sound stereo at full
// level on both sides, where the panner puts it at −3 dB each, so before the panner it was 3 dB
// louder on mono sounds. It's linked across the sides, so panning doesn't change how hard it works.
//                                        ↘ reverb send → the shared reverb ↘
//                                        ↘ delay send  → the shared delay  → out
// The shared reverb and delay are fully wet (the dry sound comes from the strip). Ducking is
// scheduled at the side-chain source's notes (duckAt), not detected from its sound, so it lands
// exactly on the beat. Works on any AudioContext, live or offline (rendering the song). No DOM.
import { FxChain } from '../lab/engine.js';
import { syncBeats } from '../lab/patch.js';
import { sharedModule, trackGain } from './model.js';

const OPEN = ac => Math.min(20000, ac.sampleRate / 2 - 500); // the strip filter when not automated

// Squeeze (0-1) as compressor settings: threshold and ratio rise together; `makeup` is the gain that
// takes back what Web Audio's compressor adds by itself (its automatic make-up, 0.6 × the gain it
// takes off a full-scale signal, for a hard knee), so Squeeze changes the dynamics, not the level.
export function squeeze(c) {
  const threshold = -40 * c, ratio = 1 + 5 * c;
  return { threshold, ratio, attack: 0.01, release: 0.2, makeup: 10 ** (0.6 * threshold * (1 - 1 / ratio) / 20) };
}
// The strip's settings as filters: [type, frequency, gain dB, Q] (frequency 0 = a high-pass that
// passes everything untouched).
export function stripFilters(st) {
  // Web Audio's high-pass Q is in dB: −3.01 = Butterworth, no peak.
  return [['highpass', st.hp > 20 ? st.hp : 0, 0, -3.01], ['lowshelf', 120, st.low, 0], ['peaking', st.midHz, st.mid, 0.9], ['highshelf', 8000, st.high, 0]];
}

// Moves a setting: at once on a strip just made, else gliding (no clicks while playing).
const to = (s, param, v, now, tc = 0.01) => { if (s.fresh) { param.cancelScheduledValues(0); param.value = v; } else param.setTargetAtTime(v, now, tc); };

export class Mixer {
  constructor(ac, out) {
    this.ac = ac;
    this.out = out;
    this.strips = new Map(); // track index -> strip
    this.mix = null;
    this.bpm = 120;
    // Shared reverb: a Sound Lab Reverb (or Shimmer) module, fully wet (model.js sharedModule)
    this.revIn = ac.createGain();
    this.rev = new FxChain(ac);
    this.revIn.connect(this.rev.input);
    this.rev.output.connect(out);
    // Shared delay: Song's echo (a feedback loop with a tone low-pass, the echoes a little to the
    // right), or a Lab Delay (ping-pong, tape) fully wet.
    this.dlyIn = ac.createGain();
    this.echoIn = ac.createGain();
    this.labDly = new FxChain(ac);
    this.labDly.output.connect(out);
    this.dlyIn.connect(this.echoIn);
    this.dlyMode = 'echo';
    this.dl = ac.createDelay(4);
    this.fb = ac.createGain();
    this.tone = ac.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.Q.value = 0.5; // no resonant bump: an echo is never louder than what it echoes
    const pan = ac.createStereoPanner(); // the echoes sit a little to the right of the dry sound
    pan.pan.value = 0.3;
    this.echoIn.connect(this.dl).connect(this.tone).connect(this.fb).connect(this.dl);
    this.tone.connect(pan).connect(out);
    this.buses = []; // { name, strip }
  }

  // The song's shared reverb and delay, and the tempo the delay locks to.
  setMix(mix, bpm = this.bpm) {
    this.mix = mix;
    this.bpm = bpm;
    const now = this.ac.currentTime;
    for (const c of [this.rev, this.labDly]) c.setTempo(bpm);
    const rm = sharedModule('reverb', mix.reverb);
    this.rev.setWet(rm.type, rm.params);
    const dm = sharedModule('delay', mix.delay), mode = dm ? 'lab' : 'echo';
    if (mode !== this.dlyMode) {
      this.dlyIn.disconnect();
      this.dlyIn.connect(mode === 'lab' ? this.labDly.input : this.echoIn);
      this.dlyMode = mode;
    }
    if (dm) this.labDly.setWet(dm.type, dm.params);
    this.dl.delayTime.setTargetAtTime(Math.min(3.9, syncBeats(mix.delay.sync) * 60 / bpm), now, 0.02);
    this.fb.gain.setTargetAtTime(mix.delay.feedback, now, 0.02);
    this.tone.frequency.setTargetAtTime(mix.delay.tone, now, 0.02);
  }

  // Track ti's strip, made on first use. Its `input` is where the track's sound goes.
  strip(ti) {
    let s = this.strips.get(ti);
    if (s) return s;
    const ac = this.ac;
    s = { input: ac.createGain(), ride: ac.createGain(), lp: ac.createBiquadFilter(), pan: ac.createStereoPanner(), duck: ac.createGain(), meter: ac.createAnalyser(), rev: ac.createGain(), dly: ac.createGain(), amount: 0 };
    s.meter.fftSize = 512;
    s.rev.gain.value = 0; s.dly.gain.value = 0;
    s.lp.type = 'lowpass';
    s.lp.Q.value = 0.9;
    s.lp.frequency.value = OPEN(ac);
    s.eq = [0, 1, 2, 3].map(() => ac.createBiquadFilter());
    stripFilters({ hp: 20, low: 0, mid: 0, midHz: 1000, high: 0 }).forEach(([type, f, g, q], k) => { const b = s.eq[k]; b.type = type; b.frequency.value = f; b.gain.value = g; if (q) b.Q.value = q; });
    s.input.connect(s.eq[0]).connect(s.eq[1]).connect(s.eq[2]).connect(s.eq[3]).connect(s.ride);
    s.comp = null; // made when Squeeze goes up (a compressor delays the sound by 6 ms, so only then)
    s.lvl = ac.createGain();
    s.ride.connect(s.lp).connect(s.pan).connect(s.duck).connect(s.lvl).connect(this.out);
    s.dest = this.out;
    s.duck.connect(s.meter);
    s.duck.connect(s.rev).connect(this.revIn);
    s.duck.connect(s.dly).connect(this.dlyIn);
    s.data = new Float32Array(s.meter.fftSize);
    s.fresh = true; // its first settings are set at once (a render starts with them), later ones glide
    this.strips.set(ti, s);
    return s;
  }

  // A track's pan, sends and duck amount (model.js track fields).
  setTrack(ti, t) {
    const s = this.strip(ti), now = this.ac.currentTime;
    const ridden = s.ridden || new Set(); // automated now: edits elsewhere don't pull these back
    const bus = t.bus ? this.buses.find(b => b.name === t.bus) : null, live = bus?.mute ? 0 : 1; // a muted bus mutes its tracks' sends too
    if (!ridden.has('pan')) to(s, s.pan.pan, t.pan || 0, now);
    if (!ridden.has('reverb')) to(s, s.rev.gain, (t.reverb || 0) * live, now);
    if (!ridden.has('delay')) to(s, s.dly.gain, (t.delay || 0) * live, now);
    s.amount = t.duck || 0;
    s.set = { pan: t.pan || 0, reverb: (t.reverb || 0) * live, delay: (t.delay || 0) * live }; // what automation goes back to
    this.setStrip(ti, t.strip);
    this.route(s, bus?.fx.input || this.out);
    s.fresh = false;
  }
  route(s, dest) {
    if (s.dest === dest) return;
    s.lvl.disconnect(s.dest);
    s.lvl.connect(dest);
    s.dest = dest;
  }
  // The song's buses (model.js; [] or absent = none). Call before setTrack, which routes tracks to them.
  setBuses(list = [], bpm = this.bpm) {
    const now = this.ac.currentTime;
    list.forEach((b, i) => {
      const key = `b${i}`;
      let bus = this.buses[i];
      if (!bus) {
        bus = this.buses[i] = { fx: new FxChain(this.ac) };
        bus.fx.output.connect(this.strip(key).input);
      }
      bus.name = b.name;
      bus.mute = !!b.mute;
      bus.fx.setTempo(bpm);
      bus.fx.set(b.fx);
      const s = this.strip(key);
      to(s, s.pan.pan, b.pan || 0, now);
      s.set = { pan: b.pan || 0, reverb: 0, delay: 0 };
      to(s, s.lvl.gain, b.mute ? 0 : trackGain(b), now);
      this.setStrip(key, b.strip);
      s.fresh = false;
    });
    // Buses taken away: their tracks are routed again by setTrack; the strips go.
    for (let i = list.length; i < this.buses.length; i++) {
      const s = this.strips.get(`b${i}`);
      for (const t of this.strips.values()) if (t.dest === this.buses[i].fx.input) this.route(t, this.out);
      this.buses[i].fx.output.disconnect();
      s?.lvl.disconnect();
      this.strips.delete(`b${i}`);
    }
    this.buses.length = list.length;
  }
  // The track's channel strip (model.js `strip`; null = flat).
  setStrip(ti, st) {
    const s = this.strip(ti), now = this.ac.currentTime, ac = this.ac;
    st ||= { hp: 20, low: 0, mid: 0, midHz: 1000, high: 0, comp: 0 };
    stripFilters(st).forEach(([, f, g], k) => {
      const b = s.eq[k];
      if (s.fresh || (k === 0 && (f === 0) !== (b.frequency.value === 0))) { b.frequency.cancelScheduledValues(0); b.frequency.value = f; } // off ↔ on at once
      else b.frequency.setTargetAtTime(f, now, 0.02);
      to(s, b.gain, g, now, 0.02);
    });
    const want = st.comp > 0;
    if (want && !s.comp) {
      s.comp = ac.createDynamicsCompressor();
      s.comp.knee.value = 0;
      s.makeup = ac.createGain();
      s.pan.disconnect();
      s.pan.connect(s.comp).connect(s.makeup).connect(s.duck);
    } else if (!want && s.comp) {
      s.pan.disconnect(); s.comp.disconnect(); s.makeup.disconnect();
      s.pan.connect(s.duck);
      s.comp = s.makeup = null;
    }
    if (s.comp) {
      const q = squeeze(st.comp);
      for (const k of ['threshold', 'ratio', 'attack', 'release']) to(s, s.comp[k], q[k], now, 0.02);
      to(s, s.makeup.gain, q.makeup, now, 0.02);
    }
  }
  // How much the compressor is taking off now (dB, ≤ 0), or null without one.
  squeezed(ti) { const c = this.strips.get(ti)?.comp; return c ? c.reduction : null; }

  // The side-chain source played at audio time `t`: ducked tracks dip by their amount within ~5 ms
  // and come back over the song's release.
  duckAt(t) {
    const rel = this.mix?.release ?? 0.18;
    for (const s of this.strips.values()) {
      if (!(s.amount > 0)) continue;
      const g = s.duck.gain;
      g.cancelAndHoldAtTime(t);
      g.setTargetAtTime(1 - s.amount, t, 0.0015);
      g.setTargetAtTime(1, t + 0.012, rel / 3);
    }
  }
  // Song automation at audio time `t`: 'level' rides the track's level (0-1 × as set), 'filter' sweeps
  // a low-pass from 60 Hz (0) to open (1), 'pan' left (0) to right (1), 'reverb' / 'delay' set the
  // send (0-1, in place of the track's own).
  automate(ti, target, v, t) {
    const s = this.strip(ti);
    (s.ridden ||= new Set()).add(target);
    if (target === 'level') s.ride.gain.setTargetAtTime(v, t, 0.03);
    else if (target === 'filter') s.lp.frequency.setTargetAtTime(Math.min(OPEN(this.ac), 60 * (20000 / 60) ** v), t, 0.03);
    else if (target === 'pan') s.pan.pan.setTargetAtTime(v * 2 - 1, t, 0.03);
    else if (target === 'reverb') s.rev.gain.setTargetAtTime(v, t, 0.03);
    else if (target === 'delay') s.dly.gain.setTargetAtTime(v, t, 0.03);
  }
  // Back to full level at once, and automation undone (Stop, or leaving song mode).
  reset() {
    const now = this.ac.currentTime;
    for (const s of this.strips.values()) {
      s.ridden?.clear();
      const set = s.set || { pan: 0, reverb: 0, delay: 0 };
      for (const [p, v] of [[s.duck.gain, 1], [s.ride.gain, 1], [s.lp.frequency, OPEN(this.ac)], [s.pan.pan, set.pan], [s.rev.gain, set.reverb], [s.dly.gain, set.delay]]) { p.cancelScheduledValues(now); p.setTargetAtTime(v, now, 0.01); }
    }
  }

  // Each strip's peak level now (0-1+), for meters.
  levels() {
    const out = new Map();
    for (const [ti, s] of this.strips) {
      s.meter.getFloatTimeDomainData(s.data);
      let pk = 0;
      for (const x of s.data) pk = Math.max(pk, Math.abs(x));
      out.set(ti, pk);
    }
    return out;
  }
}
