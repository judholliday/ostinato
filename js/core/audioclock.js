// When a note due at a performance.now() time should start on an AudioContext's clock.
// `currentTime` doesn't move evenly: it jumps by a whole buffer each time the audio device asks for
// one (measured Dec 2026: over a 9 ms range with the 'interactive' buffer, 25 ms and more with
// Smooth playback's), so placing each note from it moved notes by up to that much. The jumps all
// touch one straight line, the most currentTime has been ahead of the page's clock lately: notes
// ahead of time are placed on that line, all late by the same part of a buffer.
const WINDOW_MS = 1500, BUCKETS = 6;

// The line itself, no Web Audio (in seqtest): sample(audio ms, page ms) and at(page ms) -> audio ms.
export class SteadyClock {
  constructor() { this.reset(); }
  reset() { this.b = []; }
  // (The first few notes after a start have little to go on, so they can be up to a buffer early.
  // Guessing the line from getOutputTimestamp was tried: 30 ms too late while the device starts.)
  sample(audio, now, slack) {
    const ahead = audio - now;
    // The audio stood still (asleep, or it couldn't keep up): the old line is no good any more.
    if (this.b.length && this.line() > ahead + slack) this.reset();
    const id = Math.floor(now / (WINDOW_MS / BUCKETS));
    this.b = this.b.filter(x => x.id > id - BUCKETS);
    const last = this.b[this.b.length - 1];
    if (last?.id === id) last.v = Math.max(last.v, ahead); else this.b.push({ id, v: ahead });
  }
  line() { return Math.max(...this.b.map(x => x.v)); }
  at(ms) { return ms + this.line(); }
}

const clocks = new WeakMap();
// Call often while playing (the Song page does on every tick), so the line is known.
export function sampleClock(ac) {
  if (ac.state !== 'running') { clocks.get(ac)?.reset(); return null; }
  let c = clocks.get(ac);
  if (!c) clocks.set(ac, c = new SteadyClock());
  c.sample(ac.currentTime * 1000, performance.now(), (ac.baseLatency || 0.01) * 2000 + 10);
  return c;
}
// The AudioContext time (s) for a performance.now() time: now for one that's due or past.
export function audioTimeAt(ac, ms) {
  const now = performance.now();
  if (ms <= now + 1) return ac.currentTime;
  const c = sampleClock(ac);
  return c ? Math.max(ac.currentTime, c.at(ms) / 1000) : ac.currentTime + (ms - now) / 1000;
}
