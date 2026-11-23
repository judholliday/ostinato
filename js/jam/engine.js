// The Jam's clock: plays every layer's loops against one tick count, a little ahead of time
// (like the sequencer's engine), and the metronome. No sound of its own: notes go to a sink.
//
//   new JamEngine({ now, note(layerIndex, note, vel, atMs, durMs), click(atMs, accent), bar?(n) })
//   engine.jam = jam;  engine.play();  engine.pump() every ~25 ms;  engine.stop()
//
// Times are performance.now() milliseconds. The jam object is read as it is at each pump, so loops
// added, cleared or muted take effect from then on.
import { TPB, BAR, notesBetween } from './model.js';

export const LOOKAHEAD = 120;

export class JamEngine {
  constructor({ now = () => performance.now(), note, click, bar } = {}) {
    Object.assign(this, { now, sink: { note, click, bar }, jam: null, playing: false, anchor: { ms: 0, tick: 0 }, done: 0, startTick: 0, pending: null });
    this.sched = new WeakMap(); // loop -> the tick it has been played up to
  }
  get msPerTick() { return 60000 / ((this.jam?.bpm || 100) * TPB); }
  tickAt(ms) { return this.anchor.tick + (ms - this.anchor.ms) / this.msPerTick; }
  msAt(tick) { return this.anchor.ms + (tick - this.anchor.tick) * this.msPerTick; }

  // Starts the clock at tick 0 at `atMs`.
  play(atMs = this.now() + 40) {
    this.anchor = { ms: atMs, tick: 0 };
    this.done = this.startTick = 0;
    this.sched = new WeakMap();
    this.pending = null;
    this.playing = true;
    this.pump();
  }
  stop() {
    this.playing = false;
    if (this.pending) { this.pending.fn(); this.pending = null; }
  }
  // A new tempo from now on (what's already been handed to the sink keeps its times).
  setBpm(bpm) {
    const now = this.now(), tick = this.tickAt(now);
    this.jam.bpm = bpm;
    if (this.playing) this.anchor = { ms: now, tick };
  }
  // Runs fn (a change to the jam) at the next bar line, or at once when stopped. One at a time: a
  // second call before the bar replaces the first.
  atNextBar(fn) {
    if (!this.playing) { fn(); return null; }
    const at = Math.ceil((this.tickAt(this.now()) + 1) / BAR) * BAR;
    this.pending = { at, fn };
    return at;
  }

  // After the jam's loops were replaced by copies (undo, opening a jam): carry on from where the
  // clock is, without playing what was already handed to the sink again.
  adopt() {
    if (this.jam) for (const l of this.jam.layers) for (const loop of l.loops) if (!this.sched.has(loop)) this.sched.set(loop, this.done);
  }

  pump() {
    if (!this.playing || !this.jam) return;
    const to = this.tickAt(this.now() + LOOKAHEAD);
    if (this.pending && this.pending.at <= to) {
      const { at, fn } = this.pending;
      this.pending = null;
      this.run(at);
      fn();
      for (const l of this.jam.layers) for (const loop of l.loops) if (!this.sched.has(loop)) this.sched.set(loop, at); // the new state starts on the bar
    }
    this.run(to);
  }

  run(to) {
    if (to <= this.done) return;
    const nowTick = Math.max(this.startTick, this.tickAt(this.now()));
    this.jam.layers.forEach((layer, li) => {
      for (const loop of layer.loops) {
        // A loop just made starts from where the clock is now, not from the end of the look-ahead.
        const from = this.sched.has(loop) ? this.sched.get(loop) : Math.min(nowTick, this.done);
        this.sched.set(loop, to);
        if (layer.muted) continue;
        for (const n of notesBetween(loop, from, to)) this.sink.note?.(li, n.note, n.vel, this.msAt(n.tick), n.len * this.msPerTick);
      }
    });
    for (let b = Math.ceil(this.done / TPB); b * TPB < to; b++) {
      if (this.jam.click) this.sink.click?.(this.msAt(b * TPB), b % 4 === 0);
      if (b % 4 === 0) this.sink.bar?.(b / 4, this.msAt(b * TPB));
    }
    this.done = to;
  }
}
