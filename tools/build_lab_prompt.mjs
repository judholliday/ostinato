// Builds the AI's instructions for designing Ostinato Synth (Sound Lab) sounds:
//   ai/lab/system.md   the system prompt: what a sound is, every module with its settings, the rules
//                      normalizePatch applies, and factory sounds as examples
//   ai/lab/enums.json  module types, sound types and arpeggiator values, for serve.py's answer schema
// Generated from js/lab/patch.js and js/lab/sounds.js, so it can't drift from the engine. serve.py
// reruns it when anything in js/lab/ (or this file) is newer than system.md.
//   node tools/build_lab_prompt.mjs
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MODULES, SOURCES, ARP_MODES, ARP_RATES, PLAY_MODES, MAX_MODULES, MAX_VOICES, SYNC, RES_SHAPES, isSource } from '../js/lab/patch.js';
import { FACTORY, TYPES } from '../js/lab/sounds.js';
import { compact } from '../js/lab/aidesign.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = `${ROOT}ai/lab/`;
// core/storage.js needs a browser, so its list of factory samples is read from the source.
const FACTORY_SAMPLES = (() => {
  const src = readFileSync(`${ROOT}js/core/storage.js`, 'utf8'), m = src.match(/FACTORY_SAMPLES = \[([^\]]*)\]/);
  return [...(m?.[1] || '').matchAll(/'([^']+)'/g)].map(x => `factory/${x[1]}`);
})();
// Modules the AI doesn't write: racks hold a saved set of effects (it can use the effects themselves).
const LEFT_OUT = new Set(['rack']);
export const AI_MODULES = Object.keys(MODULES).filter(t => !LEFT_OUT.has(t));

const fmt = v => (typeof v === 'number' ? String(Math.round(v * 10000) / 10000) : JSON.stringify(v));
function paramLine(p) {
  const range = p.kind === 'num' ? `${fmt(p.min)} to ${fmt(p.max)}${p.unit ? ` ${p.unit}` : ''}${p.step === 1 ? ', whole numbers' : ''}${p.curve === 'log' ? ', log scale' : ''}`
    : p.kind === 'choice' ? `one of ${p.choices.map(c => JSON.stringify(c)).join(', ')}`
      : 'a recording: one of the factory samples below, or "" for none';
  return `  - \`${p.key}\` ${p.label}: ${range}; default ${fmt(p.def)}${p.help ? `. ${p.help}` : ''}`;
}
function moduleText(type) {
  const m = MODULES[type];
  const role = m.modOut ? (m.audioIn ? 'modulation source with a sound input (connect audio into it; it follows that sound)' : 'modulation source') : m.audioIn && m.audioOut ? 'audio in → out' : m.audioOut ? 'audio source (out only)' : 'audio in only';
  const own = !m.modOut && m.params.some(p => p.key === 'attack') && m.params.some(p => p.key === 'release') ? '; has its own envelope' : '';
  const targets = Object.entries(m.targets || {}).map(([k, t]) => `\`${k}\` (${fmt(t.min)} to ${fmt(t.max)}${t.unit ? ` ${t.unit}` : ''})`);
  return [`### \`${type}\`: ${m.label} (${m.scope === 'voice' ? 'per note' : 'one for all notes'}; ${role}${own})`,
    m.help || '', ...m.params.map(paramLine),
    targets.length ? `  Modulation targets: ${targets.join(', ')}` : '  No modulation targets.'].filter(Boolean).join('\n');
}

const EXAMPLES = ['Analog Brass', 'Square Bass', 'Soft Pad', 'Acid Bass', 'FM Electric Piano', 'FM Bell', 'Saw Lead', 'Big Supersaw Lead', 'Glass Bell',
  'Nylon Pluck', 'String Ensemble', 'Pump Pad', 'Robot Choir', 'Shimmer Wash', 'Grain Choir', 'Glass Arp', 'Grand Piano', 'Hold That Chord', 'Cold String Machine', '808 Kit'];

export function buildPrompt() {
  const examples = EXAMPLES.map(n => FACTORY.find(s => s.name === n)).filter(Boolean);
  const byType = Object.fromEntries(TYPES.map(t => [t, FACTORY.filter(s => s.type === t).map(s => s.name)]));
  return `You design sounds for the Ostinato Synth, the software synthesizer in Ostinato's Sound Lab. A sound
is a small modular patch: modules (oscillators, filters, envelopes, effects…) joined by audio
connections and modulation connections. It runs in the browser's Web Audio engine and is played
from a keyboard or the sequencer. Answer with the patch, in the JSON form asked for.

# How a sound works
- **Per-note modules** (scope "per note") are built afresh for every note: sources, filters, amps,
  envelopes, LFOs. **Global modules** ("one for all notes") are effects that every note goes
  through, plus global modulators.
- **Audio connections** \`{from, to}\` go from a module with an output to one with an input, or to
  \`"out"\` (the sound's output). Per-note → global is fine; global → per-note is not. No loops,
  except through a \`feedback\` module, whose output may go back to an earlier effect (never to
  \`"out"\`). Something must reach \`"out"\` or the sound is silent.
- **Every note must end.** A per-note chain of plain sources (osc, noise, fmop without its own
  envelope at sustain 0, sampler in keys/loop mode, granular, organ) goes through an \`amp\` (the
  note's volume envelope) on its way out; that's what makes notes start and stop. Modules with
  their own envelope (piano, string, drums, a one-shot sampler, a low-pass gate, a resonator) end by
  themselves.
- **Modulation connections** \`{from, to, amount}\`: \`from\` is an \`env\`, \`lfo\`, \`seq\`, \`chaos\`, \`sh\`, \`slew\`, \`follow\`, \`driver\`, \`glfo\`,
  \`genv\`, \`gseq\`, \`gchaos\`, \`gsh\`, \`gslew\`, \`gfollow\`, \`gdriver\` module or a built-in source (${Object.entries(SOURCES).map(([k, s]) => `\`${k}\` = ${s.label}`).join(', ')});
  \`to\` is \`"<module id>.<target>"\` using the targets listed per module. The amount is in the
  target's units (cents for pitch and filter cutoff: 1200 = an octave; plain numbers for levels).
  A global effect can only be moved by something global: \`wheel\`, \`glfo\`, \`genv\`, \`gseq\`, \`gchaos\`, \`gsh\`, \`gslew\`, \`gfollow\` or \`gdriver\`.
  An env or a per-note lfo/seq/chaos/sh/slew may not move a global effect. A Sample & hold
  (\`sh\`) or Slew (\`slew\`) works on whatever is connected to its own \`input\` target (e.g.
  \`lfo1 → sh1.input\`, \`sh1 → slew1.input\`, then \`slew1 → osc1.pitch\`); a Sample & hold with
  nothing connected catches white noise. No modulation loops (two modulators moving each other).
  \`key\` is where the note is (0 at C4, ±1 four octaves away); \`random\` is a new value −1…1 for
  every note (small amounts on pitch or cutoff make each note a little different).
- **Audio-rate modulation:** a per-note sound module (osc, noise, fmop, …) can also be a
  modulation \`from\`, moving another per-note module's setting at audio rate: an oscillator into a
  filter's cutoff (a growling, metallic filter FM; amounts of 600–2400 cents), or into another
  oscillator's level (ring modulation) or pitch. Not into effects, and never in a loop (the target
  mustn't feed the source). It needn't also go to the output.
- Square, saw and rise LFO waves reach about ±0.848 of the amount (sine and triangle ±1).
- Step sequences (\`seq\`, \`gseq\`): each step −12…12 is a twelfth of the amount, so amount 1200 on
  a pitch makes the steps semitones.
- Tempo sync (\`sync\` on LFOs, delays, tremolo, step sequences) uses the song's tempo: ${SYNC.filter(s => s !== 'off').join(', ')}.
- Any gain above 1 inside a feedback loop makes it run on by itself; keep feedback amounts at or
  below about 0.9 unless the sound is meant to howl.
- Up to ${MAX_MODULES} modules. Keep it as simple as the sound allows: most good sounds use 3–8.
- Module ids: short lowercase words with a number (\`osc1\`, \`filter1\`, \`env2\`); unique.
- Settings you leave out take their defaults (listed below). Give every setting that matters.
- The sound's \`volume\` (0–1) is its overall level; Ostinato measures what you made and evens out
  its loudness against the factory sounds, so aim for a balanced patch rather than a loud one.
- Tone, Mood and Shape knobs are made automatically (brightness, space, attack); don't write them.

# Playing settings
- \`voices\`: 1–${MAX_VOICES} notes at once. \`play\`: ${PLAY_MODES.map(p => JSON.stringify(p)).join(', ')} (mono and legato
  play one note; legato slides without restarting the envelopes). \`glide\`: seconds (0–2) a mono or
  legato note takes to slide to the next. \`drift\`: 0–1, how much each note differs like an analog synth's
  (oscillators a few cents apart and wandering, filter and envelopes slightly different each note):
  0.2–0.5 for warm analog polysynth, pad, string-machine and brass sounds; 0 for digital, FM, sampled and exact sounds.
- \`arp\`: the arpeggiator, or mode "off": mode ${ARP_MODES.map(m => JSON.stringify(m)).join(', ')}; rate ${ARP_RATES.map(r => JSON.stringify(r)).join(', ')};
  octaves 1–4; gate 5–100 (% of each step); latch true/false. Only when the request asks for an
  arpeggio or the sound is meant to play patterns by itself.

# Sound types
${TYPES.join(', ')}.

# Factory samples (for \`sampler\` and \`granular\` \`file\`)
${FACTORY_SAMPLES.map(f => `- \`${f}\``).join('\n')}
Resonator shapes: ${RES_SHAPES.join(', ')}.

# Modules
${AI_MODULES.map(moduleText).join('\n\n')}

# Examples: factory sounds (settings shown only where they differ from the defaults)
${examples.map(s => '```json\n' + JSON.stringify(compact(s)) + '\n```').join('\n')}

# The factory sounds, by type (for reference: names only)
${Object.entries(byType).map(([t, names]) => `- ${t}: ${names.join(', ')}`).join('\n')}

# Your answer
- \`name\` (up to 40 characters, never the name of a band, record, company or person), \`type\`,
  \`about\` (one line on how to play it, shown with the sound), \`summary\` (two or three sentences:
  what you made and why, for the person who asked).
- \`params\` is a list of \`{key, value}\` pairs per module.
- When asked to change a sound, you get its current patch: keep its module ids and what isn't
  asked to change, and answer the whole patch again.
- Each option should be a different take on the request, not small variations of one.
- Sources that play the note's pitch: ${Object.keys(MODULES).filter(t => isSource(t)).join(', ')}.
`;
}

export function buildEnums() {
  return { modules: AI_MODULES, types: TYPES, arpModes: ['off', ...ARP_MODES], arpRates: ARP_RATES, playModes: PLAY_MODES, maxModules: MAX_MODULES, maxVoices: MAX_VOICES };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(OUT, { recursive: true });
  const text = buildPrompt();
  writeFileSync(`${OUT}system.md`, text);
  writeFileSync(`${OUT}enums.json`, JSON.stringify(buildEnums(), null, 1));
  console.log(`ai/lab/system.md: ${Math.round(text.length / 1024)} kB`);
}
