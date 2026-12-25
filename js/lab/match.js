// Playing a sound offline as a recording's note was played, and measuring how alike they are: used by
// Compare (compare.js) and by Breed toward a recording (breedui.js).
import { heldFor } from '../core/soundprint.js';
import { normalizePatch } from './patch.js';
import { LabSynth } from './engine.js';

const LEAD = 0.01; // the note starts here, as a recording's print starts 10 ms before its onset
let worker = null, nextId = 0, sent = null;
const waiting = new Map();
function measureAway(target, msg) {
  if (!worker) {
    worker = new Worker(new URL('./matchworker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (data.error) w?.rej(new Error(data.error)); else w?.res(data); };
    worker.onerror = e => { for (const w of waiting.values()) w.rej(new Error(e.message || 'the measuring worker stopped')); waiting.clear(); worker = null; sent = null; };
  }
  if (sent !== target) { worker.postMessage({ target: { ...target, pic: null } }); sent = target; }
  return new Promise((res, rej) => { const id = ++nextId; waiting.set(id, { res, rej }); worker.postMessage({ ...msg, id }); });
}

// → { buf, silent (or blown up), print, match, parts }. `pic`: the print keeps its picture (to draw).
export async function playAndMeasure(raw, { target, note, sr = 44100, pic = false }) {
  const secs = target.seconds + LEAD, ctx = new OfflineAudioContext(2, Math.ceil(secs * sr), sr), synth = new LabSynth(ctx, ctx.destination);
  const { patch } = normalizePatch(raw);
  synth.setPatch(patch);
  await synth.ready();
  synth.setPatch(patch);
  synth.play(note, 100, LEAD, heldFor(target));
  const buf = await ctx.startRendering(), chans = [buf.getChannelData(0).slice(), buf.getChannelData(1).slice()];
  let peak = 0, broken = false;
  for (const c of chans) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > peak) peak = v; else if (v !== v) broken = true; }
  const { print, result } = await measureAway(target, { chans, sr, opts: { from: 0, to: secs }, pic });
  return { buf, silent: broken || !(peak > 1e-4 && peak < 1e3), print, match: result.match, parts: result.parts };
}
