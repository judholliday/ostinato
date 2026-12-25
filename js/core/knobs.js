// Which controller knob (CC number) turns which macro: Tone, Mood and Shape (lab/patch.js MACROS).
// Set once and shared by every page (localStorage), so the same three knobs work on whatever sound
// is playing: the Sound Lab's open sound, the Jam's selected layer, the Sequencer's selected track.
// Starts as CC 1, 2 and 3: the user's MPK mini 3 sends CC 1–8 from its eight knobs (Nov 2026).
// Also the eight panel knobs (k1…k8, CC 1–8 to start): what each does is up to the sound
// (lab/patch.js `panel`; the Prophet-5 sounds lay them out like its front panel). On a sound with
// a panel, a knob that is both a macro's and a panel knob turns the panel's.
const KEY = 'mkxl.knobs';
export const PANEL = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8'];
const DEFAULT = { tone: 1, mood: 2, shape: 3, ...Object.fromEntries(PANEL.map((k, i) => [k, 1 + i])) };
// The first defaults (CC 70–77, a guess at the MPK as shipped). Saved maps hold every knob, so a
// knob still on its old default moves to the new one; one you learned stays.
const OLD = { tone: 70, mood: 71, shape: 72, ...Object.fromEntries(PANEL.map((k, i) => [k, 70 + i])) };
const isPanel = name => PANEL.includes(name);

export function knobMap() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    if (v && typeof v === 'object') {
      if (!v.v) for (const k of Object.keys(OLD)) if (v[k] === OLD[k]) delete v[k];
      const map = { ...DEFAULT, ...v };
      delete map.v;
      return map;
    }
  } catch { /* storage unavailable */ }
  return { ...DEFAULT };
}
// cc: a number, or null for no knob. A knob turns one macro at a time, and is one panel knob.
export function setKnob(name, cc) {
  const map = knobMap();
  if (cc !== null) for (const k of Object.keys(map)) if (map[k] === cc && isPanel(k) === isPanel(name)) map[k] = null;
  map[name] = cc;
  try { localStorage.setItem(KEY, JSON.stringify({ ...map, v: 2 })); } catch { /* storage unavailable */ }
  return map;
}
export const macroForCC = cc => Object.entries(knobMap()).find(([k, v]) => v === cc && !isPanel(k))?.[0] || null;
// Which panel knob (0–7) a CC is, or null.
export const panelForCC = cc => { const map = knobMap(), i = PANEL.findIndex(k => map[k] === cc); return i < 0 ? null : i; };
// A knob doing something on this sound (so CC 1 then isn't the mod wheel).
export const knobUsed = (patch, cc) => !!macroForCC(cc) || (panelForCC(cc) != null && !!patch?.panel?.[panelForCC(cc)]);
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
  const map = knobMap(), set = ['tone', 'mood', 'shape'].map(k => map[k]).filter(v => v != null), k = panelForCC(cc);
  if (k != null) return `Knob CC ${cc} is panel knob ${k + 1}, which does nothing on this sound (the P5 sounds have panels; see the Panel above Macros in the Sound Lab).`;
  return `Knob CC ${cc} isn't set to anything${set.length ? ` (Tone, Mood and Shape are on ${set.map(v => `CC ${v}`).join(', ')})` : ''}. To use it, click a macro's CC button ${where}, then turn the knob.`;
}
