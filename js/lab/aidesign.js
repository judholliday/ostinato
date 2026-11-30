// The Sound Lab's Ask AI, the parts without a page (tools/labtest.mjs): turning the AI's answer into
// a patch, writing a patch the way the AI reads and answers (only settings that differ from their
// defaults; tools/build_lab_prompt.mjs uses it for the examples), and the loudness target.
import { normalizePatch, defaultParams, MODULES } from './patch.js';
import { heardModules } from './patchview.js';

const round = v => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v);

// A patch as the AI sees it: settings only where they differ from the defaults, connections as words.
export function compact(patch) {
  return {
    name: patch.name, type: patch.type, ...(patch.about ? { about: patch.about } : {}), voices: patch.voices, volume: patch.volume,
    ...(patch.play ? { play: patch.play } : {}), ...(patch.glide ? { glide: patch.glide } : {}), ...(patch.drift ? { drift: patch.drift } : {}), ...(patch.arp ? { arp: patch.arp } : {}),
    modules: patch.modules.map(m => {
      const d = defaultParams(m.type);
      return { id: m.id, type: m.type, params: Object.fromEntries(Object.entries(m.params).filter(([k, v]) => d[k] !== v).map(([k, v]) => [k, round(v)])) };
    }),
    audio: patch.audio.map(c => `${c.from} → ${c.to}`), mod: patch.mod.map(c => `${c.from} → ${c.to} × ${round(c.amount)}`),
  };
}

// One option of the AI's answer → { patch, notes, summary }: settings come as [{key, value}], the
// arpeggiator as mode 'off' when there's none. normalizePatch repairs what doesn't fit and says so;
// unknown settings, and modules nothing hears, are reported too.
export function fromAnswer(o) {
  const notes = [];
  const modules = (Array.isArray(o?.modules) ? o.modules : []).map(m => {
    const spec = MODULES[m?.type], params = {};
    for (const p of Array.isArray(m?.params) ? m.params : (m?.params && typeof m.params === 'object' ? Object.entries(m.params).map(([key, value]) => ({ key, value })) : [])) {
      if (!spec) break;
      const s = spec.params.find(x => x.key === p?.key);
      if (!s) { notes.push(`${m.id}: no setting "${p?.key}"`); continue; }
      params[p.key] = s.kind === 'num' ? Number(p.value) : String(p.value);
    }
    return { id: m?.id, type: m?.type, params };
  });
  const arp = o?.arp && o.arp.mode && o.arp.mode !== 'off' ? { mode: o.arp.mode, rate: o.arp.rate, octaves: o.arp.octaves, gate: o.arp.gate, ...(o.arp.latch ? { latch: true } : {}) } : null;
  const raw = {
    name: o?.name, type: o?.type, about: o?.about, voices: o?.voices, volume: o?.volume,
    ...(o?.play && o.play !== 'poly' ? { play: o.play } : {}), ...(o?.glide > 0 ? { glide: o.glide } : {}), ...(o?.drift > 0 ? { drift: o.drift } : {}), ...(arp ? { arp } : {}),
    modules, audio: o?.audio || [], mod: o?.mod || [],
  };
  const { patch, notes: fixed } = normalizePatch(raw);
  notes.push(...fixed);
  const heard = heardModules(patch), unheard = patch.modules.filter(m => !heard.has(m.id)).map(m => m.id);
  if (unheard.length) notes.push(`Not heard (not connected to the output): ${unheard.join(', ')}.`);
  return { patch, notes, summary: String(o?.summary || '').trim() };
}

// Loudness: the loudest half-second of a rendered test note, as RMS dB, brought to TARGET_DB by the
// sound's volume when it's more than 2 dB off (factory pads and strings measure −18 to −21 dB on one
// C4). The volume stays 0.05–1; a sound that's still too quiet at 1 is left there and said so.
export const TARGET_DB = -18;
export const SILENT_DB = -70;
export function levelVolume(volume, measuredDb) {
  if (!(measuredDb > SILENT_DB)) return { volume, note: 'It made no sound on a test note.' };
  if (Math.abs(measuredDb - TARGET_DB) <= 2) return { volume, note: '' };
  const want = volume * 10 ** ((TARGET_DB - measuredDb) / 20), v = Math.min(1, Math.max(0.05, want));
  return { volume: Math.round(v * 100) / 100, note: want > 1.4 ? `Quiet even at full volume (${Math.round(measuredDb + 20 * Math.log10(1 / volume))} dB).` : '' };
}
// The loudest `win` seconds of a channel, RMS in dB.
export function loudestDb(x, rate, win = 0.5) {
  const n = Math.max(1, Math.round(win * rate)), hop = Math.max(1, n >> 2);
  let best = -Infinity;
  for (let a = 0; a + n <= x.length; a += hop) {
    let s = 0;
    for (let i = a; i < a + n; i++) s += x[i] * x[i];
    best = Math.max(best, s / n);
  }
  return 10 * Math.log10(best + 1e-20);
}
