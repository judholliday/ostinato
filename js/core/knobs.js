// Which controller knob (CC number) turns which macro: Tone, Mood and Shape (lab/patch.js MACROS).
// Set once and shared by every page (localStorage), so the same three knobs work on whatever sound
// is playing: the Sound Lab's open sound, the Jam's selected layer, the Sequencer's selected track.
// Starts as CC 70, 71 and 72, the first three knobs of an Akai MPK mini as it comes.
const KEY = 'mkxl.knobs';
const DEFAULT = { tone: 70, mood: 71, shape: 72 };

export function knobMap() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (v && typeof v === 'object') return { ...DEFAULT, ...v }; } catch { /* storage unavailable */ }
  return { ...DEFAULT };
}
// cc: a number, or null for no knob. A knob turns one macro at a time.
export function setKnob(name, cc) {
  const map = knobMap();
  if (cc !== null) for (const k of Object.keys(map)) if (map[k] === cc) map[k] = null;
  map[name] = cc;
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch { /* storage unavailable */ }
  return map;
}
export const macroForCC = cc => Object.entries(knobMap()).find(([, v]) => v === cc)?.[0] || null;
// Pedals, bank select and channel-mode messages are never knobs. CC 1 (the mod wheel) can be one:
// some controllers' first knob sends it (the user's MPK mini 3). Set to a macro, it turns that
// macro and no longer works as the wheel.
export const knobCC = cc => cc >= 1 && cc < 120 && cc !== 32 && cc !== 64 && cc !== 66 && cc !== 67;
// What to say when a knob turns nothing: which CC it sends and where the macros' knobs are set,
// so a controller whose knobs send other numbers than the defaults isn't just silent. Said once
// per knob every few seconds (a turn is dozens of messages). Null when nothing needs saying.
const hinted = new Map();
export function unusedKnobHint(cc, where) {
  if (!knobCC(cc)) return null;
  const now = Date.now();
  if (now - (hinted.get(cc) || 0) < 8000) return null;
  hinted.set(cc, now);
  const map = knobMap(), set = ['tone', 'mood', 'shape'].map(k => map[k]).filter(v => v != null);
  return `Knob CC ${cc} isn't set to anything${set.length ? ` (Tone, Mood and Shape are on ${set.map(v => `CC ${v}`).join(', ')})` : ''}. To use it, click a macro's CC button ${where}, then turn the knob.`;
}
