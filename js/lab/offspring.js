// Checking bred sounds (js/lab/breed.js) by ear, offline: each child is played briefly; a silent one,
// one that blows up (not a number, or far past full level) or one that keeps growing after its notes
// end is thrown away and another made in its place, and the rest are brought to their parent's loudness
// (else the factory sounds', aidesign.js levelVolume). Used by the Sound Lab's Breed (breedui.js) and tools/breeddemo.html.
import { LabSynth } from './engine.js';
import { levelVolume, loudestDb, SILENT_DB } from './aidesign.js';

export const RATE = 44100;
export async function renderPatch(patch, notes, secs, { tempo = 120, rate = RATE } = {}) {
  const ac = new OfflineAudioContext(2, Math.round(rate * secs), rate), synth = new LabSynth(ac);
  synth.setTempo?.(tempo);
  synth.setPatch(patch);
  await synth.ready();
  synth.setPatch(patch);
  for (const [n, v, t, d] of notes) synth.play(n, v, t, d);
  const buf = await ac.startRendering();
  return [buf.getChannelData(0), buf.getChannelData(1)];
}
const rmsDb = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return 10 * Math.log10(s / Math.max(1, b - a) + 1e-20); };

// How loud a render sounds: the loudest 0.3 s and the whole phrase (first note to 0.3 s past the
// last) averaged in dB, so a child with a loud attack and a thin body isn't judged by its attack
// alone (the user heard such a child come out soft beside its parent, Nov 2026).
function loudness(L, R, notes) {
  const a = Math.round(Math.min(...notes.map(([, , t]) => t)) * RATE);
  const b = Math.min(L.length, Math.round((Math.max(...notes.map(([, , t, d]) => t + d)) + 0.3) * RATE));
  const peakDb = Math.max(loudestDb(L, RATE, 0.3), loudestDb(R, RATE, 0.3));
  const bodyDb = 10 * Math.log10((10 ** (rmsDb(L, a, b) / 10) + 10 ** (rmsDb(R, a, b) / 10)) / 2 + 1e-20);
  return { peakDb, db: (peakDb + bodyDb) / 2 };
}
const MAX_LIFT = 18;
// Gain past the patch's volume (which stops at 1): a compressor at ratio 1 is plain gain (as the
// factory sounds use it), placed before the output. A child of a lifted child adjusts the same one.
function lifted(patch, dB) {
  const ms = patch.modules || [], have = ms.find(m => m.id === 'lift' && m.type === 'compressor');
  if (have) {
    const gain = Math.max(-12, Math.min(24, (have.params.gain || 0) + dB));
    return { ...patch, modules: ms.map(m => m === have ? { ...m, params: { ...m.params, gain } } : m) };
  }
  if (ms.some(m => m.id === 'lift')) return patch;
  const lift = { id: 'lift', type: 'compressor', params: { threshold: 0, ratio: 1, attack: 0.01, release: 0.2, gain: Math.min(24, dB) } };
  const audio = (patch.audio || []).map(c => c.to === 'out' ? { ...c, to: 'lift' } : c);
  return { ...patch, modules: [...ms, lift], audio: [...audio, { from: 'lift', to: 'out' }] };
}
// The child's volume (and a lift when the volume can't go higher) moved by `dB`.
function moved(patch, dB) {
  const v = (patch.volume ?? 0.8) * 10 ** (dB / 20);
  if (v <= 1) return { ...patch, volume: Math.round(Math.max(0.02, v) * 1000) / 1000 };
  return lifted({ ...patch, volume: 1 }, Math.min(MAX_LIFT, 20 * Math.log10(v)));
}
async function measure(patch, notes) {
  const end = Math.max(...notes.map(([, , t, d]) => t + d)), secs = end + 1.6;
  const [L, R] = await renderPatch(patch, notes, secs);
  return { L, R, ...loudness(L, R, notes) };
}
// The loudness children are brought to: their parent's, measured the same way (else the factory level).
export async function parentLoudness(patch, notes) {
  try { const m = await measure(patch, notes); return m.db > SILENT_DB + 10 ? m.db : null; } catch { return null; }
}

// One child: { ok, patch (levelled), db, why } after a short render of `notes`. `ref` = the loudness
// to match (parentLoudness); without one, aidesign.js's level for new sounds.
export async function checkChild(patch, notes, { ref = null } = {}) {
  let m;
  try { m = await measure(patch, notes); } catch (err) { return { ok: false, why: `it wouldn't play (${err.message})` }; }
  const { L, R } = m;
  let pk = 0;
  for (const x of [L, R]) for (let i = 0; i < x.length; i += 7) { const v = Math.abs(x[i]); if (!(v <= 1e3)) return { ok: false, why: 'it blew up' }; if (v > pk) pk = v; }
  if (!(m.peakDb > SILENT_DB + 10)) return { ok: false, why: 'it was silent' };
  if (pk > 30) return { ok: false, why: 'it was far too loud' };
  const n = Math.round(0.4 * RATE), tail = Math.max(rmsDb(L, L.length - n, L.length), rmsDb(R, R.length - n, R.length));
  if (tail > m.peakDb - 1 && tail > -45) return { ok: false, why: 'it kept on growing after the notes' };
  if (ref == null) { const { volume } = levelVolume(patch.volume, m.peakDb); return { ok: true, patch: { ...patch, volume }, db: m.peakDb }; }
  // Matched to the parent; measured again once, since gain into compressors and drives isn't linear.
  let out = patch, db = m.db;
  for (let pass = 0; pass < 2 && Math.abs(ref - db) > 1; pass++) {
    out = moved(out, ref - db);
    try { db = (await measure(out, notes)).db; } catch { break; }
  }
  return { ok: true, patch: out, db };
}

// `count` children from make(k, attempt) → { patch, notes } (attempt 0, 1… for a new try after a
// rejected one), each matched in loudness to `parent` when given; each accepted child goes to onChild(child, k) as it's ready. `stop()` true ends early.
export async function makeOffspring({ count = 6, tries = 4, make, testNotes, parent = null, onChild = () => {}, stop = () => false }) {
  const kids = [], ref = parent ? await parentLoudness(parent, testNotes(parent)) : null;
  for (let k = 0; k < count; k++) {
    for (let a = 0; a < tries; a++) {
      if (stop()) return kids;
      const made = make(k, a);
      if (!made) break;
      const r = await checkChild(made.patch, testNotes(made.patch), { ref });
      if (stop()) return kids;
      if (!r.ok) continue;
      const child = { ...made, patch: r.patch, db: r.db };
      kids.push(child);
      onChild(child, k);
      break;
    }
  }
  return kids;
}
