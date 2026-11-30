// Sound breeding (the Sound Lab's Breed): new sounds from ones you have, to find what nobody would
// patch by hand. Pure functions, no DOM or audio (tools/labtest.mjs); the page renders each child
// offline to check it sounds and to level it (js/lab/offspring.js).
//
// mutateSound(patch, { amount, seed }): settings moved within their ranges (in slider space, so log
// settings move evenly), more of them and further as amount grows (0.15 subtle, 0.55 wild); now and
// then a choice changed (a wave, a filter's type or character, a reverb type), a modulation added,
// removed or moved to another setting, and, wild, an effect added or swapped or a module put into
// the sound's path. Tuning stays put except small detunes and, wild, an oscillator moved by a
// consonant interval; nothing is pushed to the very ends of its range, levels move little, and
// filters, attacks and feedback are held back from where the sound would vanish or run away.
//
// crossSounds(a, b, { seed, mix }): a's structure (its modules and how they're wired), with modules
// both have blended or given b's settings, b's effects in place of a's (an instrument's own body,
// a soundboard or rotary, stays), and b's movement (its LFOs, envelopes… with their connections
// moved onto the equivalent settings of a). mix (0-1) = how much of b.
//
// Both go through normalizePatch, are seeded (the same seed gives the same sound), and return
// { patch, notes }: notes say what changed ("LFO 2 now moves Filter cutoff", "took Glass Smear's effects").
// The registry (MODULES) is read when called, so new module types are bred too.
import { MODULES, normalizePatch, paramOf, visibleParams, toSlider, fromSlider, newId, defaultParams, isSource, copyPatch, MAX_MODULES } from './patch.js';
import { heardModules } from './patchview.js';

export const SUBTLE = 0.15, WILD = 0.55;

// ---- randomness ----
function hashSeed(seed) {
  let h = 2166136261 >>> 0;
  for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rngOf(seed) {
  let s = hashSeed(seed);
  const next = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = () => next();
  r.pick = list => list[Math.floor(next() * list.length)];
  r.gauss = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  r.range = (a, b) => a + (b - a) * next();
  r.log = (a, b) => a * (b / a) ** next();
  r.weighted = items => { const tot = items.reduce((s, [, w]) => s + w, 0); let x = next() * tot; for (const [v, w] of items) { x -= w; if (x <= 0) return v; } return items[items.length - 1]?.[0]; };
  return r;
}

// ---- what can change ----
const TUNING = new Set(['octave', 'semi', 'fine', 'master', 'tune', 'root', 'note', 'interval', 'bpm']); // bpm: a Driver's recording tempo (keeps it in time)
// An instrument's own body: kept with it when effects are swapped in a cross.
const BODY = new Set(['soundboard', 'resonance', 'scanner', 'rotary']);
// Choices left alone: ones that would stop the sound, hold it for ever, or need something connected.
const NO_CHOICE = new Set(['sampler.mode', 'freeze.state', 'spectral.state', 'grains.hold', 'sh.clock', 'gsh.clock', 'follow.output', 'gfollow.output', 'follow.ref', 'gfollow.ref',
  'driver.output', 'gdriver.output', 'driver.ref', 'gdriver.ref', 'driver.loop', 'gdriver.loop', 'driver.timing', 'gdriver.timing',
  'resonator.tune', 'feedback.tune', 'rotary.wheel', 'resonance.open', 'lpg.mode', 'organ.percTrig', 'reverb.springs']);
const NO_VALUE = new Set(['file']); // a reverb type that needs a recording
// Targets a new movement never goes to: runaway (feedback), stuck (hold, freeze) or silent (threshold, bits).
const NO_TARGET = new Set(['feedback', 'amount', 'shimmer', 'hold', 'frozen', 'input', 'threshold', 'resonance', 'bits', 'rise', 'fall']);
const ADD_FX_SKIP = new Set(['rack', 'feedback', 'freeze', 'soundboard', 'resonance', 'eq', 'compressor']);
const INSERT_SKIP = new Set(['amp', 'lpg']);
const PENTA = [-12, -9, -7, -5, -2, 0, 0, 3, 5, 7, 7, 10, 12];
const NICE_RATIOS = [0.5, 1, 1.5, 2, 3, 3.5, 4, 5, 7];
const SYNCS = ['1/16', '1/8', '1/8', '1/4', '1/2', '1/1', '1/8t', '1/4.'];

const spec = t => MODULES[t];
const isMod = m => !!spec(m.type)?.modOut;
const isFx = m => { const s = spec(m.type); return !!s && s.scope === 'global' && s.audioIn && s.audioOut && !s.modOut; };
const scopeOf = m => spec(m.type)?.scope;
const stepKey = (m, key) => (m.type === 'seq' || m.type === 'gseq') && /^s\d+$/.test(key);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// Movement modules a breed may add: ones that move something without needing a sound or an input.
const modTypes = scope => Object.keys(MODULES).filter(t => { const s = MODULES[t]; return s.modOut && !s.audioIn && s.scope === scope && !(s.targets.input && !s.params.some(p => p.key === 'clock')); });
const fxTypes = () => Object.keys(MODULES).filter(t => isFx({ type: t }) && !ADD_FX_SKIP.has(t));
const insertTypes = () => Object.keys(MODULES).filter(t => { const s = MODULES[t]; return s.scope === 'voice' && s.audioIn && s.audioOut && !s.modOut && !isSource(t) && !INSERT_SKIP.has(t); });

// Names in notes: "Filter", "LFO 2" (the id's number when there are several of a type).
function labelOf(p, id) {
  const m = p.modules.find(x => x.id === id);
  if (!m) return { vel: 'Velocity', wheel: 'The mod wheel', key: 'The key', random: 'Random' }[id] || id;
  const label = spec(m.type).label, n = /(\d+)$/.exec(id)?.[1];
  return p.modules.filter(x => x.type === m.type).length > 1 && n ? `${label} ${n}` : label;
}
// Targets whose setting's name says something else (an Oscillator's "Restarted by" setting; its
// 'master' target moves the whole note).
const TARGET_WORDS = { master: 'note pitch', pw: 'pulse width' };
function targetLabel(p, to) {
  const [id, key] = to.split('.'), m = p.modules.find(x => x.id === id);
  const word = TARGET_WORDS[key] || (m && paramOf(m.type, key)?.label) || key;
  return `${labelOf(p, id)} ${lc(word)}`;
}
// "Cutoff" → "cutoff", but "FM depth" stays.
const lc = s => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// ---- checks ----
// What makes the sound: modules you hear that start a sound (nothing goes into them: an oscillator,
// a kit, a Resonator striking itself).
export function soundMakers(p) {
  const heard = heardModules(p);
  return p.modules.filter(m => heard.has(m.id) && !m.off && spec(m.type).audioOut && !spec(m.type).modOut && (isSource(m.type) || !p.audio.some(c => c.to === m.id)));
}
function playable(p) {
  return p.audio.some(c => c.to === 'out') && soundMakers(p).length > 0;
}
// Runs fn on a copy; keeps the result only if it is still clean (nothing dropped by normalizePatch)
// and still makes sound. fn returns a note (or notes), or null when it found nothing to do.
function attempt(p, fn) {
  const q = copyPatch(p), note = fn(q);
  if (note == null) return null;
  const n = normalizePatch(q);
  if (n.notes.length || !playable(n.patch)) return null;
  Object.assign(p, n.patch);
  return note;
}
// Movement modules left with nothing to move (after a removal) go too, unless they were idle before.
function dropIdle(p, idle) {
  const busy = new Set(p.mod.map(c => c.from));
  const gone = p.modules.filter(m => isMod(m) && !busy.has(m.id) && !idle.has(m.id) && !spec(m.type).audioIn).map(m => m.id);
  if (!gone.length) return;
  p.modules = p.modules.filter(m => !gone.includes(m.id));
  p.mod = p.mod.filter(c => !gone.includes(c.to.split('.')[0]));
}
const idleOf = p => new Set(p.modules.filter(m => isMod(m) && !p.mod.some(c => c.from === m.id)).map(m => m.id));

// A value kept away from where the sound would vanish, run away or blow up.
function guard(m, key, v, orig) {
  const t = m.type, P = m.params;
  if (t === 'filter' && key === 'cutoff') {
    if (P.type === 'lowpass') return Math.max(v, Math.min(orig, 180));
    if (P.type === 'highpass') return Math.min(v, Math.max(orig, 2500));
  }
  if (t === 'lpg' && key === 'open') return Math.max(v, Math.min(orig, 500));
  if (key === 'resonance' && t === 'filter') return Math.min(v, Math.max(orig, 15));
  if (key === 'feedback') return Math.min(v, Math.max(orig, 0.8 * (paramOf(t, key)?.max ?? 1)));
  if (t === 'feedback' && key === 'amount') return Math.min(v, orig);
  if (t === 'shimmer' && key === 'shimmer') return Math.min(v, Math.max(orig, 0.8));
  if (t === 'amp' && key === 'attack') return Math.min(v, Math.max(orig, 1.2));
  if ((t === 'amp' || t === 'env') && key === 'release') return Math.min(v, Math.max(orig, 4));
  if (t === 'reverb' && key === 'size') return Math.min(v, Math.max(orig, 6));
  if (t === 'compressor' && key === 'gain') return Math.min(v, Math.max(orig, 6));
  if (t === 'compressor' && key === 'threshold') return Math.max(v, Math.min(orig, -30));
  if (t === 'eq' && ['low', 'mid', 'high'].includes(key)) return clamp(v, Math.min(orig, -9), Math.max(orig, 9));
  if (t === 'shift' && key === 'shift') return clamp(v, Math.min(orig, -150), Math.max(orig, 150));
  if (t === 'crusher' && key === 'bits') return Math.max(v, Math.min(orig, 4));
  if (key === 'level' || key === 'volume' || key === 'gain') return Math.max(v, 0.4 * orig);
  if (key === 'mix' && isFx(m)) return Math.min(v, Math.max(orig, 0.85)); // a little of the dry sound stays
  if (key === 'depth' && isMod(m)) return Math.max(v, 0.3 * orig);
  if (key === 'density') return Math.max(v, Math.min(orig, 6));
  return v;
}

// A slider move of about sd, kept off the very ends (unless it started there).
function moveX(rng, x0, sd) {
  const lo = Math.min(0.04, x0), hi = Math.max(0.96, x0);
  let x = x0 + rng.gauss() * sd;
  if (x > hi) x = hi - (x - hi) * 0.5;
  if (x < lo) x = lo + (lo - x) * 0.5;
  return clamp(x, 0, 1);
}

// A sensible amount for a new movement of a setting, by what it is.
function amountFor(rng, p, to, srcType, wild) {
  const [id, key] = to.split('.'), m = p.modules.find(x => x.id === id), t = spec(m.type).targets[key];
  const sign = srcType === 'env' || srcType === 'genv' ? (rng() < 0.8 ? 1 : -1) : (rng() < 0.5 ? 1 : -1);
  const steps = srcType === 'seq' || srcType === 'gseq';
  let a;
  if (key === 'pitch' || key === 'master') a = steps ? 1200 : sign * rng.range(6, wild ? 45 : 20);
  else if (t.unit === 'cents') a = sign * rng.range(600, wild ? 3600 : 2000);
  else if (key === 'level') a = sign * rng.range(0.15, 0.4);
  else if (key === 'mix') a = rng.range(0.15, 0.4);
  else if (key === 'pw') a = sign * rng.range(0.1, 0.3);
  else if (key === 'fm') a = rng.range(0.8, wild ? 5 : 2.5);
  else if (key === 'position' || key === 'spread' || key === 'scan') a = sign * rng.range(0.15, 0.5);
  else if (key === 'depth') a = -rng.range(0.3, 0.8);
  else a = sign * Math.max(Math.abs(t.min), Math.abs(t.max)) * rng.range(0.12, 0.35);
  return clamp(a, t.min, t.max);
}

// Every setting a new movement could go to: [to, module], on modules you hear.
function targetsOf(p, heard) {
  const out = [];
  for (const m of p.modules) {
    if (!heard.has(m.id) || m.off) continue;
    for (const key of Object.keys(spec(m.type).targets)) if (!NO_TARGET.has(key)) out.push([`${m.id}.${key}`, m]);
  }
  return out;
}

// A new movement module of `type`, with settings that suit breeding (not every default is lively).
function newModulator(rng, p, type, wild, forPitch) {
  const params = defaultParams(type), has = k => k in params, choices = k => paramOf(type, k)?.choices || [];
  if (has('rate')) params.rate = clamp(rng.log(0.15, wild ? 9 : 5), paramOf(type, 'rate').min, paramOf(type, 'rate').max);
  if (has('sync') && choices('sync').includes('1/8')) params.sync = type.endsWith('seq') || type.endsWith('sh') ? rng.pick(['1/16', '1/8', '1/8', '1/4']) : rng() < 0.4 ? rng.pick(SYNCS) : 'off';
  if (has('wave') && type.endsWith('lfo')) params.wave = rng.pick(choices('wave'));
  if (has('attack')) params.attack = rng.log(0.002, wild ? 2 : 0.8);
  if (has('decay')) params.decay = rng.log(0.08, 3);
  if (has('sustain')) params.sustain = rng.range(0, 0.8);
  if (has('release') && type === 'env') params.release = rng.log(0.05, 1.5);
  if (has('length') && type.endsWith('seq')) {
    params.length = rng.pick([4, 8, 8, 16]);
    for (let k = 1; k <= 16; k++) if (has(`s${k}`)) params[`s${k}`] = forPitch ? rng.pick(PENTA) : Math.round(rng.range(-12, 12));
  }
  for (const k of Object.keys(params)) params[k] = clampParam(type, k, params[k]);
  return { id: newId(p, type), type, params };
}
function clampParam(type, key, v) {
  const s = paramOf(type, key);
  if (!s || s.kind !== 'num') return v;
  const c = clamp(v, s.min, s.max);
  return s.step ? Math.round(c / s.step) * s.step : c;
}

// ---- mutation steps ----
function moveSettings(p, rng, amount, heard) {
  const cands = [];
  for (const m of p.modules) {
    if (!heard.has(m.id) || m.off) continue;
    for (const s of visibleParams(m)) if (s.kind === 'num' && !TUNING.has(s.key) && !stepKey(m, s.key) && !(['fmop', 'ring'].includes(m.type) && s.key === 'ratio') && !(m.type === 'grains' && s.key === 'pitch')) cands.push([m, s]);
  }
  if (!cands.length) return null;
  const n = clamp(Math.round(cands.length * (0.06 + amount * 0.45)), amount >= 0.4 ? 2 : 1, cands.length);
  const moved = [], sd = 0.06 + amount * 0.5;
  for (let k = 0; k < n && cands.length; k++) {
    const w = cands.map(([m, s]) => weightOf(m, s.key)), tot = w.reduce((a, b) => a + b, 0);
    let r = rng() * tot, at = 0;
    while (at < cands.length - 1 && (r -= w[at]) > 0) at++;
    const [m, s] = cands.splice(at, 1)[0];
    const v0 = m.params[s.key], x0 = toSlider(s, v0);
    if (!Number.isFinite(x0)) continue;
    const small = ['level', 'volume', 'gain'].includes(s.key);
    const x = small ? clamp(x0 + rng.gauss() * Math.min(sd, 0.12), 0, 1) : moveX(rng, x0, sd);
    const v = clampParam(m.type, s.key, guard(m, s.key, fromSlider(s, x), v0));
    if (v === v0 || !Number.isFinite(v)) continue;
    m.params[s.key] = v;
    moved.push({ m, s, by: Math.abs(toSlider(s, v) - x0), up: v > v0 });
  }
  if (!moved.length) return null;
  moved.sort((a, b) => b.by - a.by);
  const top = moved.slice(0, 3).map(({ m, s, up }) => `${labelOf(p, m.id)} ${lc(s.label)} ${up ? 'up' : 'down'}`);
  return `Moved ${moved.length} setting${moved.length > 1 ? 's' : ''}: ${top.join(', ')}${moved.length > 3 ? '…' : '.'}`;
}

// How much a setting is heard on its own: what shapes the tone and its movement is picked far more
// often than what only matters at other velocities or keys.
const LOUD = new Set(['cutoff', 'resonance', 'decay', 'attack', 'release', 'sustain', 'mix', 'rate', 'depth', 'fm', 'size', 'position', 'density', 'spread', 'scan',
  'drive', 'amount', 'tone', 'pw', 'time', 'feedback', 'blur', 'shift', 'wow', 'flutter', 'saturation', 'vowel', 'bright', 'damping', 'stiffness', 'strike', 'hardness', 'jitter', 'chance', 'scatter', 'open', 'tail', 'glide', 'wild', 'orbit', 'unison']);
const QUIET = new Set(['keytrack', 'veltime', 'velocity', 'predelay', 'knee', 'width', 'phase', 'delay', 'release_c']);
const weightOf = (m, key) => (m.type === 'compressor' ? 0.4 : LOUD.has(key) ? 3 : QUIET.has(key) ? 0.4 : key === 'level' ? 0.6 : 1);
// Choices that change a sound a lot: only in wild mutations.
const BIG_CHOICE = new Set(['filter.type', 'osc.wave', 'wavetable.table', 'string.excite', 'resonator.shape', 'osc.sync', 'chaos.output', 'lfo.restart']);
function changeChoice(p, rng, heard, wild = true) {
  const cands = [];
  for (const m of p.modules) {
    if (!heard.has(m.id) || m.off) continue;
    for (const s of visibleParams(m)) if (s.kind === 'choice' && !NO_CHOICE.has(`${m.type}.${s.key}`) && (wild || !BIG_CHOICE.has(`${m.type}.${s.key}`)) && s.choices.filter(c => !NO_VALUE.has(c)).length > 1) cands.push([m, s]);
  }
  if (!cands.length) return null;
  const [m, s] = rng.pick(cands), old = m.params[s.key];
  const opts = s.choices.filter(c => c !== old && !NO_VALUE.has(c) && !(s.key === 'type' && m.type === 'filter' && c === 'notch' && m.params.character === 'analog'));
  if (!opts.length) return null;
  m.params[s.key] = s.key === 'sync' ? rng.pick(opts.filter(c => SYNCS.includes(c) || c === 'off').length ? opts.filter(c => SYNCS.includes(c) || c === 'off') : opts) : rng.pick(opts);
  return `${labelOf(p, m.id)} ${lc(s.label)}: ${old} → ${m.params[s.key]}${/\.$/.test(m.params[s.key]) ? '' : '.'}`;
}

// Small detunes; wild, an oscillator after the first moved by a consonant interval; step sequences
// re-written on a pentatonic scale; FM and ring ratios to nearby simple ones.
function retune(p, rng, amount, heard) {
  const pitched = p.modules.filter(m => heard.has(m.id) && 'fine' in m.params && !m.off);
  const ops = [];
  if (pitched.length) ops.push(['fine', 1]);
  const extra = pitched.filter(m => ['osc', 'wavetable'].includes(m.type) && 'semi' in m.params).slice(1);
  if (amount >= 0.4 && extra.length) ops.push(['interval', 0.6]);
  const seqs = p.modules.filter(m => (m.type === 'seq' || m.type === 'gseq') && heard.has(m.id));
  if (seqs.length) ops.push(['steps', 1]);
  const ratios = p.modules.filter(m => heard.has(m.id) && 'ratio' in m.params && (m.type === 'ring' || (m.type === 'fmop' && p.audio.some(c => c.from === m.id && p.modules.find(x => x.id === c.to)?.type === 'fmop'))));
  if (ratios.length) ops.push(['ratio', 0.8]);
  const grains = p.modules.filter(m => m.type === 'grains' && heard.has(m.id));
  if (grains.length && amount >= 0.4) ops.push(['grains', 0.4]);
  if (!ops.length) return null;
  const op = rng.weighted(ops);
  if (op === 'fine') {
    const m = rng.pick(pitched), s = paramOf(m.type, 'fine'), v0 = m.params.fine;
    const v = clampParam(m.type, 'fine', clamp(v0 + rng.gauss() * (3 + amount * 12), Math.min(v0, -25), Math.max(v0, 25)));
    if (v === v0) return null;
    m.params.fine = v;
    return `${labelOf(p, m.id)} detuned ${v > v0 ? 'up' : 'down'} (${s.label.toLowerCase()} ${Math.round(v)} c).`;
  }
  if (op === 'interval') {
    const m = rng.pick(extra), [semi, oct, word] = rng.pick([[7, 0, 'a fifth up'], [0, 1, 'an octave up'], [0, -1, 'an octave down'], [-5, 0, 'a fourth down'], [7, 1, 'an octave and a fifth up'], [5, 0, 'a fourth up']]);
    if (m.params.semi === semi && m.params.octave === clamp((m.params.octave || 0) + oct, -3, 3)) return null;
    m.params.semi = semi;
    m.params.octave = clamp((m.params.octave || 0) + oct, -3, 3);
    return `${labelOf(p, m.id)} now ${word}.`;
  }
  if (op === 'steps') {
    const m = rng.pick(seqs), pitch = p.mod.some(c => c.from === m.id && /\.(pitch|master)$/.test(c.to)), len = m.params.length;
    const n = 1 + Math.floor(rng() * Math.min(4, len));
    for (let k = 0; k < n; k++) m.params[`s${1 + Math.floor(rng() * len)}`] = pitch ? rng.pick(PENTA) : Math.round(rng.range(-12, 12));
    return `${labelOf(p, m.id)}: ${n} step${n > 1 ? 's' : ''} rewritten.`;
  }
  if (op === 'ratio') {
    const m = rng.pick(ratios), v0 = m.params.ratio, near = NICE_RATIOS.filter(r => r !== v0 && Math.abs(Math.log2(r / v0)) < 1.6);
    if (!near.length) return null;
    m.params.ratio = rng.pick(near);
    return `${labelOf(p, m.id)} ratio ${v0} → ${m.params.ratio}.`;
  }
  const m = rng.pick(grains), v0 = m.params.pitch, v = rng.pick([-12, -5, 0, 7, 12].filter(x => x !== v0));
  m.params.pitch = v;
  return `${labelOf(p, m.id)} pitch ${v > 0 ? '+' : ''}${v} semitones.`;
}

function addMod(p, rng, amount, heard) {
  const wild = amount >= 0.4, targets = targetsOf(p, heard).filter(([to]) => !p.mod.some(c => c.to === to && c.from !== 'vel'));
  if (!targets.length) return null;
  const [to, tm] = rng.weighted(targets.map(t => [t, isMod(t[1]) ? 0.5 : isFx(t[1]) ? 1 : 2]));
  const tScope = scopeOf(tm), key = to.split('.')[1], forPitch = key === 'pitch' || key === 'master';
  // An existing movement that could, else a new one (an effect can only be moved by a global one).
  const have = p.modules.filter(m => isMod(m) && !spec(m.type).audioIn && m.id !== tm.id && (tScope === 'voice' || scopeOf(m) === 'global') && !p.mod.some(c => c.from === m.id && c.to === to));
  let src, fresh = null;
  if (have.length && rng() < 0.45) src = rng.pick(have);
  else {
    if (p.modules.length >= MAX_MODULES) return null;
    const scope = tScope === 'global' ? 'global' : rng() < 0.85 ? 'voice' : 'global';
    let types = modTypes(scope);
    if (!forPitch) types = types.filter(t => !t.endsWith('seq') || rng() < 0.5);
    if (!types.length) return null;
    fresh = newModulator(rng, p, rng.pick(types), wild, forPitch);
    p.modules.push(fresh);
    src = fresh;
  }
  if (forPitch && !src.type.endsWith('seq') && !['lfo', 'glfo', 'chaos', 'gchaos', 'env', 'genv'].includes(src.type) && !wild) return null;
  p.mod.push({ from: src.id, to, amount: amountFor(rng, p, to, src.type, wild) });
  return `${fresh ? `A new ${spec(src.type).label}` : labelOf(p, src.id)} now moves ${targetLabel(p, to)}.`;
}

// Removing and moving only touch connections the parent had (not one this mutation just added).
const hadMod = (base, c) => base.mod.some(x => x.from === c.from && x.to === c.to);
function removeMod(p, rng, base) {
  const cands = p.mod.filter(c => hadMod(base, c) && p.modules.some(m => m.id === c.from && isMod(m)));
  if (!cands.length) return null;
  const c = rng.pick(cands), what = `${labelOf(p, c.from)} no longer moves ${targetLabel(p, c.to)}.`;
  p.mod = p.mod.filter(x => x !== c);
  return what;
}

function retargetMod(p, rng, amount, heard, base) {
  const cands = p.mod.filter(c => hadMod(base, c) && p.modules.some(m => m.id === c.from && isMod(m) && !spec(m.type).audioIn));
  if (!cands.length) return null;
  const c = rng.pick(cands), src = p.modules.find(m => m.id === c.from);
  const targets = targetsOf(p, heard).filter(([to, m]) => to !== c.to && m.id !== src.id && (scopeOf(src) === 'global' || scopeOf(m) === 'voice') && !p.mod.some(x => x.from === c.from && x.to === to)
    && (!/\.(pitch|master)$/.test(to) || src.type.endsWith('seq') || ['lfo', 'glfo', 'chaos', 'gchaos', 'env', 'genv'].includes(src.type)));
  if (!targets.length) return null;
  const [to] = rng.pick(targets), was = targetLabel(p, c.to);
  c.to = to;
  c.amount = amountFor(rng, p, to, src.type, amount >= 0.4);
  return `${labelOf(p, src.id)} now moves ${targetLabel(p, to)} (was ${was}).`;
}

// A new effect's settings: defaults, a little moved, and not too much of it.
function freshEffect(rng, p, type) {
  const m = { id: newId(p, type), type, params: defaultParams(type) };
  for (const s of MODULES[type].params) {
    if (s.kind !== 'num' || TUNING.has(s.key) || s.key === 'mix' || s.key === 'level' || s.key === 'feedback') continue;
    if (rng() < 0.5) m.params[s.key] = clampParam(type, s.key, guard(m, s.key, fromSlider(s, moveX(rng, toSlider(s, m.params[s.key]), 0.18)), m.params[s.key]));
  }
  if ('mix' in m.params) m.params.mix = Math.round(rng.range(0.22, 0.5) * 100) / 100;
  if (type === 'shift') m.params.shift = Math.round(rng.range(3, 40) * (rng() < 0.5 ? -1 : 1));
  if (type === 'grains' && 'pitch' in m.params) m.params.pitch = rng.pick([0, 0, 12, -12, 7]);
  return m;
}

// An effect added at the start or the end of the effects, or one swapped for another kind.
function addEffect(p, rng) {
  if (p.modules.length >= MAX_MODULES) return null;
  const have = new Set(p.modules.map(m => m.type)), pool = fxTypes().filter(t => !have.has(t));
  if (!pool.length) return null;
  const e = freshEffect(rng, p, rng.pick(pool));
  p.modules.push(e);
  const isG = id => id === 'out' || scopeOf(p.modules.find(m => m.id === id) || {}) === 'global';
  const atStart = rng() < 0.5, into = atStart
    ? p.audio.filter(c => !isG(c.from) && isG(c.to) && c.to !== e.id)
    : p.audio.filter(c => c.to === 'out');
  if (!into.length) return null;
  const dests = [...new Set(into.map(c => c.to))];
  p.audio = p.audio.filter(c => !into.includes(c));
  for (const from of new Set(into.map(c => c.from))) p.audio.push({ from, to: e.id });
  for (const to of dests) p.audio.push({ from: e.id, to });
  return `Added a ${spec(e.type).label}${atStart && dests.some(d => d !== 'out') ? ' before the other effects' : ''}.`;
}
function swapEffect(p, rng) {
  const olds = p.modules.filter(m => isFx(m) && !ADD_FX_SKIP.has(m.type) && !BODY.has(m.type));
  if (!olds.length) return null;
  const old = rng.pick(olds), have = new Set(p.modules.map(m => m.type)), pool = fxTypes().filter(t => !have.has(t));
  if (!pool.length) return null;
  const was = labelOf(p, old.id), e = freshEffect(rng, { modules: p.modules.filter(m => m !== old) }, rng.pick(pool));
  p.modules = p.modules.map(m => (m === old ? e : m));
  p.audio = p.audio.map(c => ({ from: c.from === old.id ? e.id : c.from, to: c.to === old.id ? e.id : c.to }));
  p.mod = p.mod.flatMap(c => {
    if (c.to.split('.')[0] !== old.id) return [c];
    const key = c.to.split('.')[1], t = spec(e.type).targets[key];
    return t ? [{ ...c, to: `${e.id}.${key}`, amount: clamp(c.amount, t.min, t.max) }] : [];
  });
  return `Swapped the ${was} for a ${spec(e.type).label}.`;
}
// A module put into a note's sound: between a sound and what it went to.
function insertVoice(p, rng, heard) {
  if (p.modules.length >= MAX_MODULES) return null;
  const byId = id => p.modules.find(m => m.id === id);
  const conns = p.audio.filter(c => { const a = byId(c.from); return a && heard.has(a.id) && scopeOf(a) === 'voice' && !isMod(a) && !(c.to !== 'out' && byId(c.to)?.type === 'fmop'); });
  const pool = insertTypes();
  if (!conns.length || !pool.length) return null;
  const c = rng.weighted(conns.map(x => [x, isSource(byId(x.from).type) ? 2 : 1])), type = rng.pick(pool);
  const m = { id: newId(p, type), type, params: defaultParams(type) }, P = m.params, has = k => k in P;
  if (type === 'filter') { P.type = rng.pick(['lowpass', 'lowpass', 'bandpass', 'highpass']); P.cutoff = P.type === 'highpass' ? rng.log(150, 1200) : rng.log(400, 6000); P.resonance = rng.range(1, 9); P.keytrack = 0.5; }
  else if (type === 'ring') { P.ratio = rng.pick(NICE_RATIOS); if (has('mix')) P.mix = rng.range(0.25, 0.5); }
  else if (type === 'resonator') { if (has('shape')) P.shape = rng.pick(paramOf(type, 'shape').choices); if (has('mix')) P.mix = rng.range(0.25, 0.5); if (has('strike')) P.strike = rng.range(0, 0.2); }
  else if (type === 'drive') { if (has('amount')) P.amount = rng.range(0.15, 0.55); }
  else if (has('mix')) P.mix = rng.range(0.35, 0.8);
  for (const k of Object.keys(P)) P[k] = clampParam(type, k, P[k]);
  p.modules.push(m);
  p.audio = p.audio.filter(x => x !== c);
  p.audio.push({ from: c.from, to: m.id }, { from: m.id, to: c.to });
  return `Put a ${spec(type).label} after the ${labelOf(p, c.from)}.`;
}

// ---- mutate ----
export function mutateSound(raw, { amount = SUBTLE, seed = 1 } = {}) {
  const rng = rngOf(`m:${seed}`), base = normalizePatch(raw).patch, p = copyPatch(base), notes = [], idle = idleOf(base);
  const wild = amount >= 0.4;
  const heardNow = () => heardModules(p);
  const step = fn => { const n = attempt(p, q => { const r = fn(q); if (r != null) dropIdle(q, idle); return r; }); if (n) notes.push(n); return n; };
  if (playable(p)) {
    step(q => moveSettings(q, rng, amount, heardNow()));
    if (rng() < amount * 1.25) step(q => changeChoice(q, rng, heardNow(), wild));
    if (wild && rng() < 0.4) step(q => changeChoice(q, rng, heardNow()));
    if (rng() < 0.2 + amount * 0.7) step(q => retune(q, rng, amount, heardNow()));
    if (rng() < 0.25 + amount * 0.6) step(q => addMod(q, rng, amount, heardNow()));
    if (rng() < amount * 0.35) step(q => removeMod(q, rng, base));
    if (rng() < amount * 0.5) step(q => retargetMod(q, rng, amount, heardNow(), base));
    if (amount >= 0.3) {
      if (rng() < (amount - 0.2) * 0.9) step(q => (rng() < 0.55 ? addEffect(q, rng) : swapEffect(q, rng) ?? addEffect(q, rng)));
      if (rng() < (amount - 0.25) * 0.8) step(q => insertVoice(q, rng, heardNow()));
    }
    // Something always changes.
    for (let k = 0; k < 6 && JSON.stringify(p.modules) === JSON.stringify(base.modules) && JSON.stringify(p.mod) === JSON.stringify(base.mod); k++) step(q => moveSettings(q, rng, Math.max(amount, 0.25), heardNow()));
  }
  delete p.author; delete p.license; delete p.tags;
  return { patch: normalizePatch(p).patch, notes };
}

// ---- cross ----
const poss = name => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const family = t => (isSource(t) ? 'source' : ['filter', 'lpg', 'vowel'].includes(t) ? 'tone' : t);

export function crossSounds(a, b, { seed = 1, mix = 0.5 } = {}) {
  const A = normalizePatch(a).patch, B = normalizePatch(b).patch;
  const first = crossOnce(A, B, rngOf(`x:${seed}`), mix, false);
  // Nothing of B came across (its movement had nothing here to move): then at least its effects.
  if (first.fromB) return first;
  const forced = crossOnce(A, B, rngOf(`x:${seed}:f`), mix, true);
  return forced.fromB ? forced : layer(A, B, forced);
}
// The last resort, when B is only a sound with nothing to move or add (a plain kit): B's note-by-note
// part played beside A's, into A's effects, a little quieter.
function layer(A, B, fallback) {
  const voice = B.modules.filter(m => scopeOf(m) === 'voice');
  const p = copyPatch(A);
  if (!voice.length || p.modules.length + voice.length > MAX_MODULES) return fallback;
  const map = new Map();
  for (const m of voice) { const id = newId(p, m.type); map.set(m.id, id); p.modules.push({ ...copyPatch(m), id }); }
  for (const c of B.audio) if (map.has(c.from) && map.has(c.to)) p.audio.push({ from: map.get(c.from), to: map.get(c.to) });
  for (const c of B.mod) { const [t, k] = c.to.split('.'); if (map.has(t) && (map.has(c.from) || ['vel', 'wheel', 'key', 'random'].includes(c.from))) p.mod.push({ from: map.get(c.from) || c.from, to: `${map.get(t)}.${k}`, amount: c.amount }); }
  const isVoiceA = id => scopeOf(A.modules.find(m => m.id === id) || {}) === 'voice';
  const dests = [...new Set(A.audio.filter(c => isVoiceA(c.from) && (c.to === 'out' || !isVoiceA(c.to))).map(c => c.to))];
  const ends = B.audio.filter(c => map.has(c.from) && !map.has(c.to)).map(c => map.get(c.from));
  for (const from of new Set(ends)) for (const to of dests.length ? dests : ['out']) p.audio.push({ from, to });
  for (const m of p.modules) if (map.has(m.id) === false && [...map.values()].includes(m.id) && 'level' in m.params && ends.includes(m.id)) m.params.level = Math.round(m.params.level * 0.7 * 100) / 100;
  const n = normalizePatch(p);
  if (n.notes.length || !playable(n.patch)) return fallback;
  const out = n.patch;
  delete out.author; delete out.license; delete out.tags;
  out.name = crossName(A.name, B.name);
  return { patch: out, notes: [`Layered ${poss(B.name)} ${voice.filter(m => isSource(m.type)).map(m => labelOf(B, m.id)).join(', ') || 'sound'} beside ${poss(A.name)}.`, ...fallback.notes], fromB: 1 };
}
function crossOnce(A, B, rng, mix, force) {
  let p = copyPatch(A);
  const notes = [], fromB = [];
  const byB = id => B.modules.find(m => m.id === id);
  const room = () => MAX_MODULES - p.modules.length;
  const bFx = B.modules.filter(m => isFx(m) && !BODY.has(m.type));
  const aFx = p.modules.filter(m => isFx(m) && !BODY.has(m.type));
  const map = new Map(); // B's ids → the result's, for what was copied or matched

  // 1. B's effects in place of A's (A's body, a soundboard or rotary, stays).
  if (bFx.length && (force || !aFx.length || rng() < 0.45 + mix * 0.6) && bFx.length - aFx.length <= room()) {
    const gone = new Set(aFx.map(m => m.id));
    const outs = [...new Set(p.audio.filter(c => !gone.has(c.from) && (c.to === 'out' || gone.has(c.to))).map(c => c.from))];
    p.modules = p.modules.filter(m => !gone.has(m.id));
    p.audio = p.audio.filter(c => !gone.has(c.from) && !gone.has(c.to) && c.to !== 'out');
    p.mod = p.mod.filter(c => !gone.has(c.to.split('.')[0]));
    for (const m of bFx) { const id = newId(p, m.type); map.set(m.id, id); p.modules.push({ ...copyPatch(m), id }); }
    for (const c of B.audio) if (map.has(c.from) && (c.to === 'out' || map.has(c.to))) p.audio.push({ from: map.get(c.from), to: c.to === 'out' ? 'out' : map.get(c.to) });
    const entries = [...new Set(B.audio.filter(c => !map.has(c.from) && map.has(c.to) && !BODY.has(byB(c.from)?.type)).map(c => map.get(c.to)))];
    const dry = B.audio.some(c => c.to === 'out' && !map.has(c.from));
    for (const from of outs) {
      for (const to of entries) p.audio.push({ from, to });
      if (dry || !entries.length) p.audio.push({ from, to: 'out' });
    }
    fromB.push(`took ${poss(B.name)} effects: ${bFx.map(m => spec(m.type).label).join(', ')}${aFx.length ? ` (in place of ${aFx.map(m => spec(m.type).label).join(', ')})` : ''}`);
  }

  // 2. Modules both have: blended, or given B's settings.
  const used = new Set(), blended = [], tookB = [];
  for (const m of p.modules) {
    if ([...map.values()].includes(m.id)) continue;
    const mb = B.modules.find(x => x.type === m.type && !used.has(x.id) && !map.has(x.id));
    if (!mb) continue;
    used.add(mb.id);
    map.set(mb.id, m.id);
    const take = rng() < 0.25 + mix * 0.3 || (force && !bFx.length);
    const t = clamp(mix + rng.gauss() * 0.15, 0.15, 0.85);
    let changedAny = false;
    for (const s of MODULES[m.type].params) {
      const va = m.params[s.key], vb = mb.params[s.key];
      if (s.kind === 'file' || TUNING.has(s.key) || va === vb) continue;
      if (s.kind === 'choice') { if (!NO_CHOICE.has(`${m.type}.${s.key}`) && (take || rng() < mix)) { m.params[s.key] = vb; changedAny = true; } continue; }
      const v = take ? vb : fromSlider(s, toSlider(s, va) + (toSlider(s, vb) - toSlider(s, va)) * t);
      if (v !== va) { m.params[s.key] = v; changedAny = true; }
    }
    if (m.type === 'drums' && mb.pads && take) { m.pads = copyPatch(mb.pads); changedAny = true; }
    if (changedAny) (take ? tookB : blended).push(labelOf(p, m.id));
  }
  if (tookB.length) fromB.push(`${poss(B.name)} settings for ${tookB.join(', ')}`);
  if (blended.length) notes.push(`Blended ${blended.join(', ')} between both.`);

  // 3. B's movement: its modulators, onto the equivalent settings here.
  const heard = heardModules(p);
  const mapTarget = (to, modScope) => {
    const [bid, key] = to.split('.'), bm = byB(bid);
    if (!bm) return null;
    const scopeOk = m => modScope === 'global' || scopeOf(m) === 'voice';
    if (map.has(bid)) { const m = p.modules.find(x => x.id === map.get(bid)); return m && spec(m.type).targets[key] && scopeOk(m) ? `${m.id}.${key}` : null; }
    const cands = p.modules.filter(m => heard.has(m.id) && spec(m.type).targets[key] && !isMod(m) && scopeOk(m) && scopeOf(m) === scopeOf(bm));
    const same = cands.filter(m => family(m.type) === family(bm.type));
    const pick = (same.length ? same : cands)[0];
    return pick ? `${pick.id}.${key}` : null;
  };
  const movers = B.modules.filter(m => isMod(m) && !spec(m.type).audioIn && B.mod.some(c => c.from === m.id));
  const want = Math.min(movers.length, 1 + (rng() < mix ? 1 : 0) + (rng() < 0.3 ? 1 : 0));
  const order = movers.map(m => [m, rng()]).sort((x, y) => x[1] - y[1]).map(x => x[0]);
  const took = [];
  for (const bm of order) {
    if (took.length >= want || room() <= 0) break;
    let conns = B.mod.filter(c => c.from === bm.id).map(c => ({ c, to: mapTarget(c.to, scopeOf(bm)) }))
      .filter(x => x.to && (!NO_TARGET.has(x.to.split('.')[1]) || map.has(x.c.to.split('.')[0])));
    // Nothing here like what it moved in B (a granular's position on a sound with no granular): it
    // moves a setting of the same kind (pitch for pitch, a level for a level), else any it may.
    if (!conns.length) {
      const c = B.mod.find(x => x.from === bm.id), bt = spec(byB(c.to.split('.')[0])?.type)?.targets[c.to.split('.')[1]];
      const fits = targetsOf(p, heard).filter(([to, m]) => (scopeOf(bm) === 'global' || scopeOf(m) === 'voice') && !isMod(m) && !p.mod.some(x => x.to === to)
        && (!/\.(pitch|master)$/.test(to) || bm.type.endsWith('seq') || ['lfo', 'glfo', 'chaos', 'gchaos', 'env', 'genv'].includes(bm.type)));
      const same = fits.filter(([to, m]) => (spec(m.type).targets[to.split('.')[1]].unit === 'cents') === (bt?.unit === 'cents'));
      const [to] = (same.length ? rng.pick(same) : fits.length ? rng.pick(fits) : []) || [];
      if (to) conns = [{ c: { ...c, amount: amountFor(rng, p, to, bm.type, false) }, to }];
    }
    if (!conns.length) continue;
    const id = newId(p, bm.type);
    map.set(bm.id, id);
    p.modules.push({ ...copyPatch(bm), id });
    for (const { c, to } of conns) if (!p.mod.some(x => x.from === id && x.to === to)) p.mod.push({ from: id, to, amount: c.amount });
    took.push([bm, id, conns.map(x => x.to)]);
  }
  // Movements of the copied modulators (an LFO's rate moved by another) and of B's effects by the wheel.
  for (const c of B.mod) {
    const [tid, key] = c.to.split('.');
    if (!map.has(tid) || p.mod.some(x => x.to === `${map.get(tid)}.${key}` && x.from === (map.get(c.from) || c.from))) continue;
    const from = map.has(c.from) ? map.get(c.from) : ['wheel', 'vel'].includes(c.from) ? c.from : null;
    const tm = p.modules.find(m => m.id === map.get(tid));
    if (!from || !tm || !spec(tm.type).targets[key] || (from === c.from && !bFx.some(m => m.id === tid) && !took.some(([bm]) => bm.id === tid))) continue;
    p.mod.push({ from, to: `${map.get(tid)}.${key}`, amount: c.amount });
  }
  for (const [bm, , tos] of took) fromB.push(`${poss(B.name)} ${labelOf(B, bm.id)} now moves ${[...new Set(tos.map(t => targetLabel(p, t)))].join(' and ')}`);

  // 4. The arpeggiator and drift.
  if (B.arp && !A.arp && rng() < mix + 0.2) { p.arp = copyPatch(B.arp); fromB.push(`took ${poss(B.name)} arpeggiator`); }
  if (A.drift || B.drift) p.drift = Math.round(((A.drift || 0) * (1 - mix) + (B.drift || 0) * mix) * 100) / 100;

  let n = normalizePatch(p);
  if (!playable(n.patch)) { // whatever went wrong, fall back to A with B's settings blended in
    n = normalizePatch(A);
    fromB.length = 0;
  }
  if (n.notes.length) notes.push(...n.notes);
  const out = n.patch;
  delete out.author; delete out.license; delete out.tags;
  if (fromB.length) notes.unshift(`${fromB.join('; ').replace(/^\S/, c => c.toUpperCase())}.`.replace(/\.\.$/, '.'));
  out.name = crossName(A.name, B.name);
  return { patch: out, notes, fromB: fromB.length };
}

// ---- names and descriptions ----
// "Glass Bell mutant 3": the first parent's own name (a mutant of a mutant keeps it).
export const rootName = name => String(name || 'Sound').replace(/( mutant \d+)+$/, '').trim() || 'Sound';
export function mutantName(parent, n) {
  const tail = ` mutant ${n}`;
  return rootName(parent).slice(0, 40 - tail.length).trim() + tail;
}
// "Glass Bell × Soft Pad", with a number when there are several ("… 2").
export const crossRoot = name => String(name || '').replace(/ \d+$/, '');
export function crossName(a, b, n = 0) {
  const cut = (s, k) => (s.length > k ? `${s.slice(0, k - 1).trim()}…` : s);
  const x = rootName(a), y = rootName(b), tail = n ? ` ${n}` : '', room = 40 - tail.length;
  return (x.length + y.length + 3 <= room ? `${x} × ${y}` : `${cut(x, Math.floor((room - 3) / 2))} × ${cut(y, Math.ceil((room - 3) / 2))}`) + tail;
}
// The `about` of a bred sound: its parents and what changed (≤ 400 characters).
export function bredAbout(parents, notes) {
  const head = parents.length > 1 ? `Bred from "${parents[0]}" (A, whose wiring it has) and "${parents[1]}" (B).` : `A mutant of "${parents[0]}".`;
  return `${head} ${notes.join(' ')}`.slice(0, 400);
}
