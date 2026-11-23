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
// Pedals, the wheel, bank select and channel-mode messages are never knobs.
export const knobCC = cc => cc > 1 && cc < 120 && cc !== 32 && cc !== 64 && cc !== 66 && cc !== 67;
