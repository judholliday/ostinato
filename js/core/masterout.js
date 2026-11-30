// The end of every mix (Song, the Sound Lab, renders and bounces): the master limiter, and the
// loudness meter beside it. The sums are in loudness.js; these are the Web Audio nodes around them.
import { ensureFx, fxReady } from '../lab/fxworklet.js';

export const CEILING = -1; // dBTP: nothing the limiter lets out goes past this

// { input, output, reduction() (dB, ≤ 0, the most since the last call), latency (samples) }.
// The worklet limiter once it has loaded; until then (live pages, a moment after start) Web Audio's
// compressor set as the old limiter (−3 dB, 20:1), then swapped in place. Offline, call
// `await ensureFx(ctx)` first so the worklet is used from the start.
export function makeLimiter(ac, { ceiling = CEILING } = {}) {
  const input = ac.createGain(), output = ac.createGain();
  const lim = { input, output, node: null, red: 0, latency: 0, reduction() { const r = this.red; this.red = 0; return r; } };
  const worklet = () => {
    const n = new AudioWorkletNode(ac, 'ost-limit', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ceiling } });
    n.port.onmessage = e => { if (e.data.reduction < lim.red) lim.red = e.data.reduction; };
    lim.latency = Math.round(0.003 * ac.sampleRate) + 5;
    return n;
  };
  if (fxReady(ac)) lim.node = worklet();
  else {
    const c = ac.createDynamicsCompressor();
    c.threshold.value = -3; c.knee.value = 0; c.ratio.value = 20; c.attack.value = 0.002; c.release.value = 0.1;
    lim.node = c;
    ensureFx(ac).then(ok => {
      if (!ok) return;
      const n = worklet();
      input.disconnect(); c.disconnect();
      input.connect(n).connect(output);
      lim.node = n;
    });
  }
  input.connect(lim.node).connect(output);
  return lim;
}

// A loudness meter on `source` (connected to it, heard by nobody): onRead({momentary, short,
// integrated, truePeak, truePeakNow}) 10 times a second; reset() starts integrated and the true
// peak again (at Play). Nothing until the worklet has loaded.
export function makeLoudMeter(ac, source, onRead) {
  const m = { node: null, reset() { m.node?.port.postMessage('reset'); } };
  ensureFx(ac).then(ok => {
    if (!ok) return;
    m.node = new AudioWorkletNode(ac, 'ost-loud', { numberOfInputs: 1, numberOfOutputs: 0 });
    m.node.port.onmessage = e => onRead(e.data);
    source.connect(m.node);
  });
  return m;
}
