// Lets a page's AudioContext sleep while nothing sounds (Dec 2026). A running context keeps every
// effect, mixer strip and meter working on silence: measured, the Song tab used a quarter of a core
// after playing once and stopping, for as long as the tab stayed open. Asleep (suspended) it uses
// none. It goes to sleep only when all of these hold: `busy()` says nothing needs it (playing, keys
// held, recording), nothing has woken it for IDLE_MS, and the output `tap` has been silent at two
// checks in a row (so reverb tails and drones that hold on by themselves keep it awake). The page
// calls the returned `wake()` before every sound it makes; that resumes it (the first note after a
// sleep starts a few milliseconds late, while the audio device restarts).
const IDLE_MS = 10000, CHECK_MS = 2500, SILENT = 1e-4; // −80 dBFS peak

export function sleepWhenIdle(ac, { tap = null, busy = () => false } = {}) {
  let last = performance.now(), quiet = 0;
  let meter = null, buf = null;
  if (tap) { meter = ac.createAnalyser(); meter.fftSize = 2048; buf = new Float32Array(meter.fftSize); tap.connect(meter); }
  const silent = () => {
    if (!meter) return true;
    meter.getFloatTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
    return peak < SILENT;
  };
  setInterval(() => {
    if (ac.state !== 'running') { quiet = 0; return; }
    if (busy() || performance.now() - last < IDLE_MS || !silent()) { quiet = 0; return; }
    if (++quiet >= 2) { quiet = 0; ac.suspend(); }
  }, CHECK_MS);
  return function wake() {
    last = performance.now();
    if (ac.state === 'suspended') return ac.resume();
    return Promise.resolve();
  };
}
