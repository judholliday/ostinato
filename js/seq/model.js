// Sequencer data model: songs, tracks, patterns and steps, and the pure helpers shared by the
// engine, the page and the tests. No DOM or MIDI here.
//
// A song file (data/sequences/<name>.json) looks like:
//   { format: 'mkxl-seq', version: 1, name, bpm, swing, scale: { root, type } | null,
//     tracks: [{ name, out, ch, voice, inst, fx, mode, rate, pattern, mute, solo, vol, sound, program,
//                pool: { notes, order, latch },
//                patterns: { A: { length, steps: [{ i, notes, vel, gate, len, prob?, rat?, nv?, nl?, off?, no? }],
//                                 cc?: [{ cc, glide, steps: [{ i, v }] }], beats?, laneLen? }, B, C, D } }],
//     meter: '4/4', song: [{ bars, play: ['A', null, ...], meter?, name?, fill?, clip? }], masterFx }   // a section's meter overrides the song's   // play[] has one entry per track; null = silent
//
// Steps are stored sparsely: only steps that play a note, each with its start index `i`, the MIDI
// notes it plays (several = a chord; empty on note-pool tracks), velocity 1-127, gate (% of its
// last step that the note sounds for) and len (how many steps the note is held across). Optional:
// prob (1-99: the % chance the step plays; absent = always) and rat (2-8: the note repeats that
// many times across its length, a ratchet; absent = once), nv ({ note: velocity } for notes that
// play at their own velocity, e.g. a ghost snare under a hat; absent = all at `vel`) and nl ({ note:
// steps } for notes held for their own length, set in the piano roll; absent = all `len`). A step's
// `len` never reaches past the next step, but a note's `nl` may: in the piano roll a held note can
// carry on under the next ones.
// Timing (microtiming, e.g. a groove taken from a record): `off` (-0.5 … 0.5) moves the step that
// fraction of one step late (negative = early), on top of swing and the track's feel; `no` ({ note:
// off }) gives notes their own offset (a laid-back snare under a hat on the grid). Absent = on the
// grid. A negative offset on step 0 plays just before the pattern starts again (the engine looks
// that far ahead), except on the very first beat after Play, which it can't come before.
//
// `beats` (1-16): the pattern's steps are spread evenly over that many beats instead of each being
// one `rate` long, so 5 steps in 4 beats plays five against the other tracks' four (a polyrhythm).
// `laneLen` ({ note: steps }): that drum loops on its own shorter length (its hits in steps below
// it), counting on across the pattern's loops, so a 7-step hat drifts against a 16-step kick
// (polymeter). Hits past a lane's length are kept but don't play.
//
// `asPlayed` (true): the notes are the ones played (made from a take), so a track that follows the
// chords plays this pattern as written instead of moving its notes again.
//
// `cc` lanes send a MIDI Control Change from steps that set a value (0-127), e.g. a filter sweep.
// With `glide`, the value moves smoothly from each set step to the next (wrapping round).
//
// `inst` is a Lab instrument ({ name, patch }, see lab/patch.js) a Computer track plays instead of
// its test voice.
// `fx` (Computer tracks) and the song's `masterFx` are effect racks from the Sound Lab, copied in:
// { name, rack: { name, modules }, mix (0-1), off? (bypassed) }, or null for none.
// `sound` is the XL sound a track uses ({ name, data: the program's bytes }), sent to the XL when
// playback starts. `program` (0-127) is a Program Change sent to other gear when playback starts.
// `vol` (0-127, 100 = normal) scales the computer sound, and is sent to MIDI gear as CC 7.
// The mix (the Sequencer's Mixer): a track's `pan` (-1 left … 1 right; CC 10 to MIDI gear),
// `reverb` and `delay` (0-1: how much it sends to the song's shared reverb and delay), `duck` (0-1:
// how far it's pushed down each time the side-chain source plays) and `sidechain` (true on the one
// track whose notes do the pushing, e.g. the drums; on a drum track only its kicks do). The song's
// `mix`: { reverb: { size, damping }, delay: { sync, feedback, tone }, release (s: how long ducked
// tracks take to come back) }. Sends, ducking and meters are for computer sounds only.
// `strip` (computer tracks; absent = flat): the channel strip before the level ride and pan,
// { hp (Hz, a 12 dB high-pass; ≤ 20 = off), low (dB, a shelf at 120 Hz), mid (dB) at midHz (a
// peak), high (dB, a shelf at 8 kHz), comp (0-1: Squeeze, a compressor whose threshold and ratio
// rise together; its own make-up gain is taken back off) } (`cleanStrip`, mixer.js).
// `master`: { target } (LUFS, one of LOUD_TARGETS, or null): Render song brings the mix to that
// loudness (seq/songrender.js). Absent = no target.
// Automation (song mode, across the whole song): `auto` = [{ ti, target: 'level' | 'filter' | 'cc',
// cc (for 'cc'), points: [{ at: song bars from the top (fractional), v: 0-1 }] }]. Between points the
// value moves in a straight line; before the first and after the last it holds. Level is a ride on
// the track's level (1 = as set), Filter a low-pass from closed (0) to open (1); hardware gets CC 7,
// CC 74 or the lane's CC.
// The chord track (chords.js): the song's `chords` (a progression typed like a lead sheet, "Am | F |
// C G"; '' = none), and a track's `follow` ('move' | 'fit'; absent = plays as written).

import { normalizePatch, cleanRack, SYNC, MODULES } from '../lab/patch.js';
import { cleanLoops } from '../jam/model.js';
import { cleanTakes } from './takes.js';
import { LOUD_TARGETS } from '../core/loudness.js';

export const FORMAT = 'mkxl-seq';
export const VERSION = 1;
export const MAX_STEPS = 256; // 16 bars of sixteenths (64 until Nov 2026)
export const MAX_TRACKS = 8;
export const MAX_CC_LANES = 4;
export const PROBS = [100, 87, 75, 62, 50, 37, 25, 12];
// Every track has patterns A-D; more can be added (E … Z, then AA, AB … like spreadsheet columns),
// up to MAX_PATTERNS, so a long part (a whole song's beat) can be built from many short loops that
// the song's sections put in order. A track's patterns object holds A-D plus the extra ones it has.
export const PATTERNS = ['A', 'B', 'C', 'D'];
export const MAX_PATTERNS = 64;
export const patternName = k => (k < 26 ? String.fromCharCode(65 + k) : patternName(Math.floor(k / 26) - 1) + String.fromCharCode(65 + (k % 26)));
export const PATTERN_NAMES = Array.from({ length: MAX_PATTERNS }, (_, k) => patternName(k)); // A … Z, AA … BL
export const isPatternName = p => PATTERN_NAMES.includes(p);
// Whether a track has a pattern of that name.
export const hasPattern = (t, p) => isPatternName(p) && !!t?.patterns?.[p];
// A track's patterns in order (A-D, then any extra ones).
export const patternNames = t => PATTERN_NAMES.filter(n => t.patterns[n]);
// Adds the next free pattern to a track: a copy of `copy`, else empty and `length` steps. Returns its
// name, or null when the track has MAX_PATTERNS.
export function addPattern(t, { copy = null, length = 16 } = {}) {
  const name = PATTERN_NAMES.find(n => !t.patterns[n]);
  if (!name) return null;
  t.patterns[name] = copy ? copyPattern(copy) : newPattern(length);
  return name;
}
// Where a track's pattern is used: { sections: [indexes playing it], fills: [indexes filling with it] }.
export function patternUses(song, ti, name) {
  const sections = [], fills = [];
  song.song.forEach((sec, i) => { if (sec.play[ti] === name) sections.push(i); if (sec.fill?.[ti] === name) fills.push(i); });
  return { sections, fills };
}
// Removes an extra pattern (never A-D). Refuses (returns false) while a section or fill uses it.
export function removePattern(song, ti, name) {
  const t = song.tracks[ti], u = patternUses(song, ti, name);
  if (PATTERNS.includes(name) || !t?.patterns[name] || u.sections.length || u.fills.length) return false;
  delete t.patterns[name];
  if (t.pattern === name) t.pattern = 'A';
  return true;
}
export const MAX_SECTIONS = 256;
export const MAX_SECTION_BARS = 64;
export const TICKS_PER_BEAT = 96;
export const TICKS_PER_BAR = TICKS_PER_BEAT * 4; // a 4/4 bar (Capture's take editor still counts these)

// Time signatures: beats per bar / the note a beat is. A bar's length in ticks follows from them.
export const METERS = ['2/4', '3/4', '4/4', '5/4', '6/4', '7/4', '5/8', '6/8', '7/8', '9/8', '10/8', '11/8', '12/8', '13/8', '15/8'];
export const meterParts = m => { const [n, d] = String(m || '4/4').split('/').map(Number); return { n: n || 4, d: d || 4 }; };
export const barTicks = m => { const { n, d } = meterParts(m); return n * TICKS_PER_BEAT * 4 / d; };
// The meter in force in a song section (its own, else the song's).
export const meterAt = (song, si) => song.song[si]?.meter || song.meter || '4/4';
// The song's length in ticks, section by section.
export const songTicks = song => song.song.reduce((n, sec, si) => n + sec.bars * barTicks(meterAt(song, si)), 0);
// Steps of a rate in one bar of a meter (e.g. 14 sixteenths in 7/8), or null if it isn't whole.
export const stepsPerBar = (m, rateTicks) => { const s = barTicks(m) / rateTicks; return Number.isInteger(s) ? s : null; };
export const CLOCK_TICKS = TICKS_PER_BEAT / 24; // MIDI clock is 24 pulses per quarter note
export const RATES = { '1/32': 12, '1/16T': 16, '1/16': 24, '1/8T': 32, '1/8': 48, '1/4': 96 };
export const SWUNG_RATES = new Set(['1/16', '1/8']);
export const ORDERS = { played: 'As played', up: 'Up', down: 'Down', updown: 'Up-down', random: 'Random' };
export const VOICES = ['Bass', 'Pluck', 'Pad', 'Keys', 'Drums'];
export const COMPUTER = 'computer'; // track output that plays the built-in test synth
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'minor pentatonic': [0, 3, 5, 7, 10],
  'major pentatonic': [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
};
export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);
// Short names for General MIDI drum notes, shown on drum tracks.
const DRUM_NAMES = { 35: 'Kick', 36: 'Kick', 37: 'Rim', 38: 'Snare', 39: 'Clap', 40: 'Snare', 41: 'Tom', 42: 'Hat', 43: 'Tom',
  44: 'Pedal', 45: 'Tom', 46: 'Open', 47: 'Tom', 48: 'Tom', 49: 'Crash', 50: 'Tom', 51: 'Ride', 56: 'Bell', 57: 'Crash',
  59: 'Ride', 60: 'Bongo', 61: 'Bongo', 62: 'Conga', 63: 'Conga', 64: 'Conga', 69: 'Cabasa', 70: 'Shaker' };
export const drumName = n => DRUM_NAMES[n] || noteName(n);

const clamp = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
// The same without rounding (mix levels, times), kept to 3 decimals.
const clampF = (v, lo, hi, fallback) => {
  const n = v === null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(hi, Math.max(lo, n)) * 1000) / 1000 : fallback;
};

export const newPattern = (length = 16) => ({ length, steps: [] });

export function newTrack(index = 0, fields = {}) {
  const t = {
    name: `Track ${index + 1}`, out: COMPUTER, ch: 2, voice: VOICES[index % VOICES.length],
    mode: 'steps', rate: '1/16', pattern: 'A', mute: false, solo: false, vol: 100, pan: 0, reverb: 0, delay: 0, duck: 0, sidechain: false,
    sound: null, program: null, inst: null, fx: null, strip: null, feel: null, follow: null,
    pool: { notes: [], order: 'up', latch: true },
    patterns: Object.fromEntries(PATTERNS.map(p => [p, newPattern()])),
    ...fields,
  };
  if (!ROLES[t.role]) t.role = guessRole(t);
  return t;
}

export function newSong() {
  return {
    format: FORMAT, version: VERSION, name: 'Untitled', bpm: 120, swing: 50, scale: null, meter: '4/4', chords: '',
    tracks: [newTrack(0, { name: 'Bass', voice: 'Bass' })],
    song: [{ bars: 4, play: ['A'] }],
    masterFx: null, mix: cleanMix(null), auto: [],
  };
}

// Nothing in it to hear yet: no steps in any pattern, no recorded take.
export const isBlank = song => song.tracks.every(t => !t.takes?.length && Object.values(t.patterns).every(p => !p.steps.length));

// The song's mix settings (see the top of this file), with defaults.
// The shared reverb's types: the Sound Lab's Reverb module's, plus its Shimmer. The shared delay's
// modes: 'echo' (Song's own: a feedback line whose echoes sit a little right, the delay songs had
// before there was a choice) and the Lab Delay's ping-pong and tape.
export const SHARED_REVERBS = ['hall', 'room', 'plate', 'ambience', 'lush', 'spring', 'shimmer', 'file'];
export const SHARED_DELAYS = ['echo', 'ping-pong', 'tape'];
// The Sound Lab module (type, params without mix) a shared reverb or delay is built as; null for
// the echo, which mixer.js builds itself.
export function sharedModule(which, x) {
  if (which === 'reverb') {
    if (x.type === 'shimmer') { const { type, ...rest } = x; return { type: 'shimmer', params: rest }; }
    return { type: 'reverb', params: { predelay: 20, ...x } };
  }
  if (x.mode === 'echo') return null;
  return { type: 'delay', params: { ...x } };
}
// Only the settings the type shows are kept (and always size and damping, or sync, feedback, tone).
function cleanSharedFx(which, raw, base) {
  const m = sharedModule(which, { ...base, ...raw, ...(which === 'reverb' ? { type: base.type } : { mode: base.mode }) });
  if (!m) return base;
  const [mod] = cleanRack({ modules: [m] }).modules, out = which === 'reverb' ? { type: base.type } : { mode: base.mode };
  for (const p of MODULES[m.type].params) if (p.key !== 'mix' && p.key !== 'type' && p.key !== 'mode' && (!p.showIf || p.showIf(mod.params))) out[p.key] = mod.params[p.key];
  return out;
}
export function cleanMix(m) {
  const syncs = SYNC.filter(v => v !== 'off');
  const rType = SHARED_REVERBS.includes(m?.reverb?.type) ? m.reverb.type : 'hall', dMode = SHARED_DELAYS.includes(m?.delay?.mode) ? m.delay.mode : 'echo';
  const reverb = { type: rType, size: clampF(m?.reverb?.size, 0.3, 12, 2.5), damping: clampF(m?.reverb?.damping, 0, 1, 0.5) };
  const delay = { mode: dMode, sync: syncs.includes(m?.delay?.sync) ? m.delay.sync : '1/8.', feedback: clampF(m?.delay?.feedback, 0, 0.9, 0.35), tone: clamp(m?.delay?.tone, 500, 16000, 4000) };
  return {
    reverb: cleanSharedFx("reverb", m?.reverb, reverb),
    delay: dMode === 'echo' ? delay : (d => ({ ...d, feedback: Math.min(0.9, d.feedback) }))(cleanSharedFx('delay', m?.delay, delay)),
    release: clampF(m?.release, 0.03, 1, 0.18),
  };
}

// Checks and repairs a song from a file, localStorage or the AI. Unknown fields are dropped,
// numbers are clamped, and missing parts get defaults. Throws only if it isn't a song at all.
// "Moment 1", "Moment 2"…: names old jams' sections got when opened as songs (Nov 2026). They're
// dropped, so those sections are numbered like every other unnamed one.
const OLD_NAME = /^Moment \d+$/;
export function normalizeSong(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tracks)) throw new Error('not a sequencer song');
  const scale = raw.scale && SCALES[raw.scale.type] ? { root: clamp(raw.scale.root, 0, 11, 0), type: raw.scale.type } : null;
  const tracks = oneSidechain(raw.tracks.slice(0, MAX_TRACKS).map((t, ti) => normalizeTrack(t, ti)));
  if (!tracks.length) tracks.push(newTrack(0));
  const song = (Array.isArray(raw.song) ? raw.song : []).slice(0, MAX_SECTIONS).map(sec => ({
    bars: clamp(sec?.bars, 1, MAX_SECTION_BARS, 4),
    play: tracks.map((t, ti) => {
      const p = Array.isArray(sec?.play) ? sec.play[ti] : 'A';
      return p === null ? null : hasPattern(t, p) ? p : 'A';
    }),
    ...(METERS.includes(sec?.meter) ? { meter: sec.meter } : {}),
    ...(typeof sec?.name === 'string' && sec.name.trim() && !OLD_NAME.test(sec.name.trim()) ? { name: sec.name.trim().slice(0, 24) } : {}),
    ...cleanFill(sec?.fill, tracks.length, tracks),
    ...cleanClip(sec?.clip, tracks.length, clamp(sec?.bars, 1, MAX_SECTION_BARS, 4) * barTicks(METERS.includes(sec?.meter) ? sec.meter : METERS.includes(raw.meter) ? raw.meter : '4/4')),
    ...(sec?.fit === true ? { fit: true } : sec?.fixed === true ? { fixed: true } : {}), // its bars follow its longest pattern (sections made by jamming), or are set in the Jam view's Length and loops made there are exactly that long
  }));
  if (!song.length) song.push({ bars: 4, play: tracks.map(() => 'A') });
  return {
    format: FORMAT, version: VERSION,
    name: String(raw.name ?? 'Untitled').slice(0, 60) || 'Untitled',
    bpm: raw.bpm != null && raw.bpm !== '' && Number.isFinite(+raw.bpm) ? Math.min(300, Math.max(20, Math.round(+raw.bpm * 10) / 10)) : 120, // tenths: a first loop in the Jam view sets it from your playing
    swing: clamp(raw.swing, 50, 75, 50),
    scale, meter: METERS.includes(raw.meter) ? raw.meter : '4/4', chords: cleanChords(raw.chords), ...(cleanChords(raw.written) ? { written: cleanChords(raw.written) } : {}), tracks, song, auto: cleanAuto(raw.auto, tracks.length),
    masterFx: cleanFx(raw.masterFx), mix: cleanMix(raw.mix), ...busesOf(raw.buses, tracks),
    ...(LOUD_TARGETS.includes(raw.master?.target) ? { master: { target: raw.master.target } } : {}),
    ...cleanShared(raw), // shared versions (docs/sharing.md)
    ...cleanLoopRegion(raw.loop, song, raw.meter),
  };
}

// The loop region (docs/recording-design.md): { from, to } in song ticks from the top, on beats of
// where they fall, inside the song; absent = the song plays through. Kept with the song.
export function cleanLoopRegion(loop, sections, meter) {
  if (!loop || !Number.isFinite(+loop.from) || !Number.isFinite(+loop.to)) return {};
  const total = sections.reduce((n, sec) => n + sec.bars * barTicks(sec.meter || (METERS.includes(meter) ? meter : '4/4')), 0);
  const from = Math.max(0, Math.round(+loop.from)), to = Math.min(total, Math.round(+loop.to));
  return to > from ? { loop: { from, to } } : {};
}

// Shared versions (docs/sharing.md): a song gets an id the first time it's shared, and one entry per
// share, { n, at, label? }, newest last. Absent until then.
export const MAX_SHARED = 50;
export function cleanShared(raw) {
  const id = typeof raw?.id === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(raw.id) ? raw.id : null;
  if (!id) return {};
  const shared = (Array.isArray(raw.shared) ? raw.shared : []).filter(v => Number.isInteger(v?.n) && v.n > 0 && typeof v.at === 'string')
    .map(v => ({ n: v.n, at: v.at.slice(0, 24), ...(typeof v.label === 'string' && v.label.trim() ? { label: v.label.trim().slice(0, 60) } : {}) }))
    .slice(-MAX_SHARED);
  return { id, shared };
}
export const sharedVersion = song => song?.shared?.at(-1)?.n ?? 0;
export const newSongId = (rand = Math.random) => Array.from({ length: 12 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(rand() * 36)]).join('');
// How an incoming song stands against yours (same id): 'newer' (it continues your latest shared
// version), 'same', 'older', or 'both' (each has versions the other lacks); with the newest version
// you both have (`common`, 0 for none).
export function compareShared(mine, theirs) {
  const a = mine?.shared || [], b = theirs?.shared || [];
  const same = (x, y) => x && y && x.n === y.n && x.at === y.at;
  let k = 0;
  while (k < a.length && k < b.length && same(a[k], b[k])) k++;
  // Lists are capped, so the oldest entries may be gone: line them up by the first entry of the shorter.
  if (k === 0 && a.length && b.length && a[0].n !== b[0].n) {
    const off = b.findIndex(v => same(v, a[0])), off2 = a.findIndex(v => same(v, b[0]));
    if (off > 0) { while (k < a.length && off + k < b.length && same(a[k], b[off + k])) k++; return result(a.length - k, b.length - off - k, a[k - 1]); }
    if (off2 > 0) { while (off2 + k < a.length && k < b.length && same(a[off2 + k], b[k])) k++; return result(a.length - off2 - k, b.length - k, b[k - 1]); }
  }
  return result(a.length - k, b.length - k, a[k - 1]);
  function result(onlyMine, onlyTheirs, last) {
    const common = last?.n ?? 0;
    return { state: onlyMine && onlyTheirs ? 'both' : onlyTheirs ? 'newer' : onlyMine ? 'older' : 'same', common };
  }
}

// Buses: `buses` = [{ name, vol, pan, strip, fx, mute }] (≤ MAX_BUSES, names unique; absent when
// none). A computer track's `bus` (a bus's name) sends its strip there instead of to the master;
// the bus has its own channel strip, rack, level, pan and mute. Sends stay per track. A track whose
// bus isn't there plays to the master (its `bus` is dropped).
export const MAX_BUSES = 4;
export function cleanBus(b) {
  return { name: String(b?.name ?? 'Bus').trim().slice(0, 24) || 'Bus', vol: clamp(b?.vol, 0, 127, 100), pan: clampF(b?.pan, -1, 1, 0), strip: cleanStrip(b?.strip), fx: cleanFx(b?.fx), mute: !!b?.mute };
}
function busesOf(raw, tracks) {
  const buses = [];
  for (const b of Array.isArray(raw) ? raw : []) {
    const c = cleanBus(b);
    if (buses.length < MAX_BUSES && !buses.some(x => x.name === c.name)) buses.push(c);
  }
  for (const t of tracks) if (t.bus && (t.out !== COMPUTER || !buses.some(b => b.name === t.bus))) delete t.bus;
  return buses.length ? { buses } : {};
}
// A name for a new bus that no other has.
export const newBusName = song => { for (let n = 1; ; n++) if (!(song.buses || []).some(b => b.name === `Bus ${n}`)) return `Bus ${n}`; };

export const AUTO_TARGETS = { level: 'Level', filter: 'Filter', pan: 'Pan', reverb: 'Reverb send', delay: 'Delay send', cc: 'CC' };
// The controller a lane sends to hardware (and writes in the .mid), or null (the sends).
export const autoCC = lane => ({ level: 7, filter: 74, pan: 10, cc: lane.cc }[lane.target] ?? null);
// Which targets a track can have: sends are for computer sounds, a CC for hardware.
export const autoTargetOk = (t, target) => (target === 'cc' ? t?.out !== COMPUTER : target === 'reverb' || target === 'delay' ? t?.out === COMPUTER : !!AUTO_TARGETS[target]);

// The channel strip: flat settings, and the cleaned strip (null when it does nothing).
export const STRIP_FLAT = { hp: 20, low: 0, mid: 0, midHz: 1000, high: 0, comp: 0 };
export function cleanStrip(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = { hp: clampF(raw.hp, 20, 500, 20), low: clampF(raw.low, -12, 12, 0), mid: clampF(raw.mid, -12, 12, 0), midHz: clampF(raw.midHz, 200, 5000, 1000), high: clampF(raw.high, -12, 12, 0), comp: clampF(raw.comp, 0, 1, 0) };
  return s.hp > 20 || s.low || s.mid || s.high || s.comp ? s : null;
}
export const MAX_AUTO = 8;
export function cleanAuto(raw, n) {
  const lanes = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    const ti = Number.isInteger(l?.ti) && l.ti >= 0 && l.ti < n ? l.ti : -1, target = AUTO_TARGETS[l?.target] ? l.target : null;
    const cc = target === 'cc' ? clamp(l.cc, 1, 119, -1) : null;
    if (ti < 0 || !target || cc === -1 || lanes.length >= MAX_AUTO) continue;
    if (lanes.some(x => x.ti === ti && x.target === target && (x.cc ?? null) === cc)) continue;
    const points = (Array.isArray(l.points) ? l.points : []).map(p => ({ at: clampF(p?.at, 0, 1024, -1), v: clampF(p?.v, 0, 1, -1) }))
      .filter(p => p.at >= 0 && p.v >= 0).sort((a, b) => a.at - b.at).slice(0, 256);
    lanes.push({ ti, target, ...(target === 'cc' ? { cc } : {}), points });
  }
  return lanes;
}
// An automation lane's value at a song position (bars from the top), or null with no points.
export function autoValue(points, at) {
  if (!points.length) return null;
  if (at <= points[0].at) return points[0].v;
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1], b = points[k];
    if (at <= b.at) return b.at === a.at ? b.v : a.v + (b.v - a.v) * (at - a.at) / (b.at - a.at);
  }
  return points.at(-1).v;
}

// A section's fills: `fill` has one entry per track, the pattern that track plays in the section's
// last bar instead (a drum fill into the next section; also when the track is silent in the
// section), or null. Absent when no track has one.
function cleanFill(raw, n, tracks = []) {
  const fill = Array.from({ length: n }, (_, ti) => (Array.isArray(raw) && hasPattern(tracks[ti], raw[ti]) ? raw[ti] : null));
  return fill.some(Boolean) ? { fill } : {};
}

// A section's boxes cropped or moved on the timeline: `clip` has one entry per track, null (the whole
// section, the pattern from its start) or { from, to, shift } in ticks from the section's start:
// the track is heard only in [from, to), and its pattern's passes start at shift (+ = later), so
// cropping an edge doesn't move the notes and moving the box moves them with it. Absent when no
// track has one. `len` = the section's length in ticks.
export function clipOf(sec, ti, len) {
  const c = sec?.clip?.[ti];
  // A box cropped to bars the section no longer has (it was shortened) plays the whole section.
  return c && c.from < len ? { from: c.from, to: Math.min(c.to, len), shift: c.shift } : null;
}
export function cleanClip(raw, n, len) {
  const one = c => {
    if (!c || typeof c !== 'object') return null;
    const from = Math.round(+c.from), to = Math.round(+c.to), shift = Math.round(+c.shift || 0);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    const f = Math.max(0, Math.min(len - 1, from)), t = Math.max(f + 1, Math.min(len, to)), sh = Math.max(-len * 4, Math.min(len * 4, shift));
    return f === 0 && t === len && sh === 0 ? null : { from: f, to: t, shift: sh };
  };
  const clip = Array.from({ length: n }, (_, ti) => (Array.isArray(raw) ? one(raw[ti]) : null));
  return clip.some(Boolean) ? { clip } : {};
}
// Sets (or with null clears) one box's crop; tidies the section. → the clip kept (or null).
export function setClip(song, si, ti, c) {
  const sec = song.song[si];
  if (!sec) return null;
  const len = sec.bars * barTicks(meterAt(song, si));
  const all = (sec.clip || song.tracks.map(() => null)).slice();
  all[ti] = c;
  const out = cleanClip(all, song.tracks.length, len);
  if (out.clip) sec.clip = out.clip; else delete sec.clip;
  return sec.clip?.[ti] || null;
}

// A chord progression's text (chords.js parses it), tidied: one line, at most 400 characters.
export const cleanChords = c => (typeof c === 'string' ? c.replace(/\s+/g, ' ').trim().slice(0, 400) : '');
export const FOLLOWS = ['move', 'fit', 'keep']; // 'keep': written over song `written` (chords.js rechord)

// Only one track can be the side-chain source: the first that says so.
const oneSidechain = tracks => { let seen = false; for (const t of tracks) { if (t.sidechain && seen) t.sidechain = false; seen ||= t.sidechain; } return tracks; };

const midiNotes = list => (Array.isArray(list) ? list : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 127);

// Checks and repairs one pattern. With `onlyBelow`, steps at or past that index are dropped
// (used for AI answers, which must fit the pattern's length).
export function cleanPattern(p, { length, onlyBelow = MAX_STEPS } = {}) {
  length = clamp(length ?? p?.length, 1, MAX_STEPS, 16);
  const steps = [];
  for (const s of Array.isArray(p?.steps) ? p.steps : []) {
    const i = clamp(s?.i, 0, MAX_STEPS - 1, -1);
    if (i < 0 || i >= onlyBelow || steps.some(x => x.i === i)) continue;
    const step = { i, notes: [...new Set(midiNotes(s.notes))].sort((a, b) => a - b).slice(0, 8),
      vel: clamp(s.vel, 1, 127, 100), gate: clamp(s.gate, 1, 100, 60), len: clamp(s.len, 1, MAX_STEPS, 1) };
    const prob = clamp(s.prob, 1, 100, 100), rat = clamp(s.rat, 1, 8, 1);
    if (prob < 100) step.prob = prob;
    if (rat > 1) step.rat = rat;
    const nv = {};
    if (s.nv && typeof s.nv === 'object') for (const n of step.notes) { const x = clamp(s.nv[n], 1, 127, step.vel); if (x !== step.vel) nv[n] = x; }
    if (Object.keys(nv).length) step.nv = nv;
    const nl = {}; // all given for now (even ones equal to len): they matter if len is cut below
    if (s.nl && typeof s.nl === 'object') for (const n of step.notes) if (s.nl[n] !== undefined) nl[n] = clamp(s.nl[n], 1, MAX_STEPS, step.len);
    if (Object.keys(nl).length) step.nl = nl;
    const off = cleanOff(s.off);
    if (off) step.off = off;
    const no = {};
    if (s.no && typeof s.no === 'object') for (const n of step.notes) if (s.no[n] !== undefined) { const x = cleanOff(s.no[n]); if (x !== off) no[n] = x; }
    if (Object.keys(no).length) step.no = no;
    steps.push(step);
  }
  steps.sort((a, b) => a.i - b.i);
  // A step's length can't hold over the next one; notes given their own length (nl) still can.
  steps.forEach((s, k) => {
    const gap = steps[k + 1] ? steps[k + 1].i - s.i : Infinity;
    if (s.len > gap && s.nl) for (const n of s.notes) if (s.nl[n] === undefined) s.nl[n] = s.len;
    s.len = Math.min(s.len, gap);
    if (s.nl) { for (const n of Object.keys(s.nl)) if (s.nl[n] === s.len) delete s.nl[n]; if (!Object.keys(s.nl).length) delete s.nl; }
  });
  const cc = cleanLanes(p?.cc, onlyBelow);
  const out = cc.length ? { length, steps, cc } : { length, steps };
  if (p?.beats) out.beats = clamp(Math.round(p.beats), 1, 16, 4);
  const laneLen = {};
  if (p?.laneLen && typeof p.laneLen === 'object') for (const [n, v] of Object.entries(p.laneLen)) {
    const note = Number(n), len = Number(v);
    if (Number.isInteger(note) && note >= 0 && note <= 127 && Number.isInteger(len) && len >= 1 && len <= MAX_STEPS) laneLen[note] = len;
  }
  if (Object.keys(laneLen).length) out.laneLen = laneLen;
  if (p?.asPlayed === true) out.asPlayed = true; // its notes stay as they are on a track that follows the chords
  // A pattern made of loops played in (js/seq/loops.js): its steps are worked out from them.
  const loops = p?.loops ? cleanLoops(p.loops) : [];
  if (loops.length) out.loops = loops;
  return out;
}

function cleanLanes(raw, onlyBelow = MAX_STEPS) {
  const lanes = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    const cc = Number.isInteger(l?.cc) && l.cc >= 0 && l.cc <= 119 ? l.cc : -1;
    if (cc < 0 || lanes.some(x => x.cc === cc) || lanes.length >= MAX_CC_LANES) continue;
    const steps = [];
    for (const s of Array.isArray(l.steps) ? l.steps : []) {
      const i = clamp(s?.i, 0, MAX_STEPS - 1, -1);
      if (i < 0 || i >= onlyBelow || steps.some(x => x.i === i)) continue;
      steps.push({ i, v: clamp(s.v, 0, 127, 64) });
    }
    lanes.push({ cc, glide: !!l.glide, steps: steps.sort((a, b) => a.i - b.i) });
  }
  return lanes;
}

// A lane's value at a (fractional) step position, or null where it sends nothing: without glide,
// only at steps that set a value; with glide, everywhere once it has a value, moving in a straight
// line from each set step to the next (and from the last round to the first).
export function laneValue(lane, pos, length) {
  const pts = lane.steps.filter(s => s.i < length);
  if (!pts.length) return null;
  if (!lane.glide) return pts.find(s => s.i === pos)?.v ?? null;
  const prev = pts.filter(s => s.i <= pos).at(-1) || pts.at(-1); // the last set step at or before pos
  const next = pts.find(s => s.i > pos) || pts[0]; //                 the first one after it
  const from = prev.i <= pos ? prev.i : prev.i - length;
  const to = next.i > pos ? next.i : next.i + length;
  if (prev === next && pts.length === 1) return prev.v;
  return Math.round(prev.v + (next.v - prev.v) * (pos - from) / (to - from));
}

// An XL program as stored with a track: its name and raw bytes (346 for the XL).
export function cleanSound(s) {
  const data = s?.data;
  if (!Array.isArray(data) || data.length < 300 || data.length > 400 || !data.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) return null;
  return { name: String(s.name ?? '').slice(0, 16), data: [...data] };
}

// An effect rack stored with a track or the song (null when it holds no effects).
export function cleanFx(x) {
  if (!x || typeof x !== 'object') return null;
  const rack = cleanRack(x.rack);
  if (!rack.modules.length) return null;
  const mix = Number(x.mix);
  return { name: String(x.name ?? rack.name).slice(0, 40) || rack.name, rack, mix: Number.isFinite(mix) ? Math.min(1, Math.max(0, mix)) : 1, ...(x.off ? { off: true } : {}) };
}

// A track's feel (humanise), or null for none: notes moved early or late and played softer or
// harder at random, plus a fixed shift for the whole track and for single drums.
//   { time: ±ms at random (0-40), vel: ± velocity at random (0-40), shift: ms (-60…60, + = late),
//     push: { note: ms } (-60…60), preset?: the preset's name while unchanged }
export const FEEL_PRESETS = {
  Tight: null,
  Loose: { time: 8, vel: 10, shift: 0, push: {} },
  'Laid back': { time: 5, vel: 8, shift: 0, push: { 38: 22, 39: 22, 42: 10, 44: 10, 46: 10 } },
  'Drunk (Dilla)': { time: 12, vel: 14, shift: 0, push: { 36: -6, 38: 30, 39: 30, 42: 16, 44: 16, 46: 16, 37: 20 } },
  'Pushed hats': { time: 4, vel: 8, shift: 0, push: { 42: -12, 44: -12, 46: -12, 51: -12 } },
  'Behind the beat': { time: 6, vel: 6, shift: 18, push: {} },
};
export function cleanFeel(f) {
  if (!f || typeof f !== 'object') return null;
  const push = {};
  for (const [n, v] of Object.entries(f.push && typeof f.push === 'object' ? f.push : {})) {
    const note = Number(n), ms = Number(v);
    if (Number.isInteger(note) && note >= 0 && note <= 127 && Number.isFinite(ms) && ms) push[note] = Math.max(-60, Math.min(60, Math.round(ms)));
  }
  const out = { time: clamp(Math.round(f.time), 0, 40, 0), vel: clamp(Math.round(f.vel), 0, 40, 0), shift: clamp(Math.round(f.shift), -60, 60, 0), push };
  if (!out.time && !out.vel && !out.shift && !Object.keys(push).length) return null;
  if (typeof f.preset === 'string' && FEEL_PRESETS[f.preset]) out.preset = f.preset;
  return out;
}
// One note's timing offset (ms) and velocity under a feel; rng() is the engine's (seeded in renders).
export function feelNote(feel, note, vel, rng = Math.random) {
  if (!feel) return { dt: 0, vel };
  const dt = feel.shift + (feel.push[note] || 0) + (feel.time ? (rng() * 2 - 1) * feel.time : 0);
  const v = feel.vel ? Math.round(vel + (rng() * 2 - 1) * feel.vel) : vel;
  return { dt, vel: Math.max(1, Math.min(127, v)) };
}

// A Lab instrument stored with a track: its name and patch.
export function cleanInst(x) {
  if (!x || typeof x !== 'object') return null;
  try {
    const { patch } = normalizePatch(x.patch);
    return { name: String(x.name ?? patch.name).slice(0, 40), patch };
  } catch { return null; }
}

function normalizeTrack(t, ti) {
  const d = newTrack(ti);
  const notes = midiNotes;
  const patterns = {};
  // A-D always; extra patterns the file has (by name, in order).
  for (const name of PATTERN_NAMES) if (PATTERNS.includes(name) || (t?.patterns?.[name] && typeof t.patterns[name] === 'object')) patterns[name] = cleanPattern(t?.patterns?.[name]);
  return {
    name: String(t?.name ?? d.name).slice(0, 24) || d.name,
    // What the track is for (its editor, ideas and sound suggestions). Songs saved before tracks
    // had one get the old guess from the name.
    role: ROLES[t?.role] ? t.role : guessRole({ name: String(t?.name ?? d.name), mode: t?.mode, voice: t?.voice }),
    out: typeof t?.out === 'string' && t.out ? t.out.slice(0, 120) : COMPUTER,
    ch: clamp(t?.ch, 1, 16, 2),
    voice: VOICES.includes(t?.voice) ? t.voice : d.voice,
    mode: t?.mode === 'pool' ? 'pool' : 'steps',
    rate: RATES[t?.rate] ? t.rate : '1/16',
    pattern: hasPattern({ patterns }, t?.pattern) ? t.pattern : 'A',
    mute: !!t?.mute, solo: !!t?.solo,
    vol: clamp(t?.vol, 0, 127, 100),
    pan: clampF(t?.pan, -1, 1, 0), reverb: clampF(t?.reverb, 0, 1, 0), delay: clampF(t?.delay, 0, 1, 0), duck: clampF(t?.duck, 0, 1, 0),
    sidechain: !!t?.sidechain,
    sound: cleanSound(t?.sound),
    inst: cleanInst(t?.inst),
    fx: cleanFx(t?.fx),
    strip: cleanStrip(t?.strip),
    ...(typeof t?.bus === 'string' && t.bus ? { bus: t.bus.slice(0, 24) } : {}),
    // Freeze (ui/freeze.js): in song mode the track plays a recording of itself made in this browser
    // (sound and FX rack), not its notes. Only computer tracks; stored only when on.
    ...(t?.frozen === true && (t?.out ?? COMPUTER) === COMPUTER ? { frozen: true } : {}),
    feel: cleanFeel(t?.feel),
    follow: FOLLOWS.includes(t?.follow) ? t.follow : null,
    program: Number.isInteger(t?.program) && t.program >= 0 && t.program <= 127 ? t.program : null,
    pool: {
      // Tracks used to start with C3 Eb3 G3 in their pool; on a Steps track nobody chose them.
      notes: t?.mode !== 'pool' && poolUnchosen(notes(t?.pool?.notes)) ? [] : notes(t?.pool?.notes).slice(0, 16),
      order: ORDERS[t?.pool?.order] ? t.pool.order : 'up',
      latch: t?.pool?.latch !== false,
    },
    patterns,
    // Takes recorded over this track (seq/takes.js; docs/recording-design.md): kept with the song,
    // left out of share links.
    ...(cleanTakes(t?.takes).length ? { takes: cleanTakes(t.takes) } : {}),
  };
}

// ---- patterns ----

export const stepAt = (pattern, i) => pattern.steps.find(s => s.i === i) || null;

// For each step index, the index of the note sounding there (starting or held), or -1.
export function coverMap(pattern) {
  const cover = new Array(pattern.length).fill(-1);
  for (const s of pattern.steps) {
    for (let k = s.i; k < Math.min(s.i + s.len, pattern.length); k++) cover[k] = s.i;
  }
  return cover;
}

// The longest a note starting at i may be: up to the next note or the pattern's end.
export function maxLen(pattern, i) {
  const next = pattern.steps.find(s => s.i > i);
  return Math.max(1, (next ? next.i : pattern.length) - i);
}

// Adds or updates the step starting at i. A step placed inside a held note shortens that note.
export function putStep(pattern, i, fields) {
  const holder = pattern.steps.find(s => s.i < i && s.i + s.len > i);
  if (holder) holder.len = i - holder.i;
  let s = stepAt(pattern, i);
  if (!s) {
    s = { i, notes: [], vel: 100, gate: 60, len: 1 };
    pattern.steps.push(s);
    pattern.steps.sort((a, b) => a.i - b.i);
  }
  Object.assign(s, fields);
  s.len = Math.min(Math.max(1, s.len), maxLen(pattern, i));
  return s;
}

export function removeStep(pattern, i) {
  pattern.steps = pattern.steps.filter(s => s.i !== i);
}

// How long a step's note sounds, in steps: all but its last held step, plus the gate of the last.
// With `note`, that note's own length (nl) if it has one.
export function noteSteps(step, patternLength, note) {
  const held = Math.max(1, Math.min(note === undefined ? step.len : lenOf(step, note), patternLength - step.i));
  return held - 1 + step.gate / 100;
}
export const lenOf = (s, n) => s.nl?.[n] ?? s.len;

// ---- timing offsets (off / no) ----
export const MAX_OFF = 0.5;
// An offset tidied: a number of steps within ±MAX_OFF, to 1/1000 of a step; 0 when missing.
export function cleanOff(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.max(-MAX_OFF, Math.min(MAX_OFF, v)) * 1000) / 1000 || 0;
}
// A note's timing offset in a step (its own, else the step's), in steps.
export const offOf = (s, n) => (n !== undefined && s.no?.[n] !== undefined ? s.no[n] : s.off || 0);
// Sets a step's offsets from { note: off }: the step's `off` is the value most of its notes share
// (the first note's on a tie), the others go in `no`. Notes not listed keep the step's.
export function setOffsets(s, offs) {
  const vals = s.notes.map(n => cleanOff(offs[n] ?? offOf(s, n)));
  const count = new Map();
  for (const v of vals) count.set(v, (count.get(v) || 0) + 1);
  let off = vals.length ? vals[0] : cleanOff(s.off);
  for (const [v, k] of count) if (k > count.get(off)) off = v;
  delete s.off; delete s.no;
  if (off) s.off = off;
  const no = {};
  s.notes.forEach((n, k) => { if (vals[k] !== off) no[n] = vals[k]; });
  if (Object.keys(no).length) s.no = no;
  return s;
}
// Whether any step in a pattern is off the grid.
export const hasOffsets = pat => pat.steps.some(s => s.off || s.no);
// Puts every step back on the grid. Returns how many steps moved.
export function quantizeTiming(pat) {
  let k = 0;
  for (const s of pat.steps) if (s.off || s.no) { delete s.off; delete s.no; k++; }
  return k;
}
// How far before its grid position a pattern's earliest note plays, in steps (0 if none is early).
export function earliest(pat) {
  let e = 0;
  for (const s of pat.steps) {
    if (s.off < e) e = s.off;
    if (s.no) for (const v of Object.values(s.no)) if (v < e) e = v;
  }
  return -e;
}

// ---- the piano roll: a pattern as separate notes ----

// Every note that starts in the pattern: [{ i, note, len, vel }] (len in steps, to the pattern's end
// at most).
export function rollNotes(pat) {
  return pat.steps.filter(s => s.i < pat.length).flatMap(s => s.notes.map(note => ({ i: s.i, note, len: Math.min(lenOf(s, note), pat.length - s.i), vel: velOf(s, note), ...(offOf(s, note) ? { off: offOf(s, note) } : {}) })));
}

// Rebuilds a pattern's notes from a list like rollNotes() returns. Notes starting together share a
// step (the loudest sets its velocity and the lowest its length; others keep theirs in nv and nl),
// which keeps its gate, chance and ratchet; new steps get gate 100, so a note sounds as long as it's
// drawn. A note of the same pitch starting under a held one cuts it short. Steps without notes stay.
export function setRollNotes(pat, list) {
  const keep = new Map(pat.steps.map(s => [s.i, s]));
  // A new note takes the gate most of the pattern's notes have (100 in an empty pattern): a fixed 100
  // made a re-added note run into the next one among detached ones, which the roll doesn't show.
  const gates = new Map();
  for (const s of pat.steps) if (s.notes.length) gates.set(s.gate, (gates.get(s.gate) || 0) + 1);
  const usual = [...gates].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 100;
  const byKey = new Map();
  for (const x of list) {
    const i = Math.round(x.i), note = Math.round(x.note);
    if (!(i >= 0 && i < pat.length && note >= 0 && note <= 127)) continue;
    byKey.set(`${i}:${note}`, { i, note, len: Math.max(1, Math.min(Math.round(x.len) || 1, pat.length - i)), vel: Math.max(1, Math.min(127, Math.round(x.vel) || 100)), off: cleanOff(x.off) });
  }
  const notes = [...byKey.values()].sort((a, b) => a.note - b.note || a.i - b.i);
  notes.forEach((x, k) => { const nx = notes[k + 1]; if (nx && nx.note === x.note && nx.i < x.i + x.len) x.len = Math.max(1, nx.i - x.i); });
  const groups = new Map();
  for (const x of notes) { if (!groups.has(x.i)) groups.set(x.i, []); groups.get(x.i).push(x); }
  const empty = pat.steps.filter(s => !s.notes.length && !groups.has(s.i));
  const starts = [...new Set([...groups.keys(), ...empty.map(s => s.i)])].sort((a, b) => a - b);
  pat.steps = starts.map((i, k) => {
    const g = groups.get(i);
    if (!g) return keep.get(i);
    const old = keep.get(i), gap = (starts[k + 1] ?? pat.length) - i, vel = Math.max(...g.map(x => x.vel)), len = Math.min(g[0].len, gap);
    const s = { i, notes: g.map(x => x.note), vel, gate: old?.notes.length ? old.gate : usual, len };
    if (old?.prob) s.prob = old.prob;
    if (old?.rat) s.rat = old.rat;
    const nv = Object.fromEntries(g.filter(x => x.vel !== vel).map(x => [x.note, x.vel]));
    const nl = Object.fromEntries(g.filter(x => x.len !== len).map(x => [x.note, x.len]));
    if (Object.keys(nv).length) s.nv = nv;
    if (Object.keys(nl).length) s.nl = nl;
    if (g.some(x => x.off)) setOffsets(s, Object.fromEntries(g.map(x => [x.note, x.off])));
    return s;
  });
  return pat;
}

// A step's notes moved by fn (e.g. transposed), keeping each note's own velocity and length.
export function mapNotes(s, fn) {
  const moved = s.notes.map(n => [n, fn(n)]), own = key => {
    if (!s[key]) return;
    const m = Object.fromEntries(moved.filter(([n]) => s[key][n] !== undefined).map(([n, to]) => [to, s[key][n]]));
    if (Object.keys(m).length) s[key] = m; else delete s[key];
  };
  own('nv'); own('nl'); own('no');
  s.notes = [...new Set(moved.map(([, to]) => to))].sort((a, b) => a - b);
  return s;
}

// How many ticks one pass of a pattern lasts at a track's rate (its `beats`, if fitted).
export const spanOf = (pat, rate) => (pat.beats ? pat.beats * TICKS_PER_BEAT : pat.length * rate);

// What plays at a pattern position: [{ s: step, notes }], the step at `pos` (minus drums that loop
// on their own length) and, for each such drum, its step at `count` (steps played since the
// pattern started) modulo its length.
export function stepGroups(pat, pos, count) {
  const ll = pat.laneLen, own = n => ll?.[n] > 0 && ll[n] < pat.length;
  const out = [], main = stepAt(pat, pos);
  if (main) {
    const notes = ll ? main.notes.filter(n => !own(n)) : main.notes;
    if (notes.length || !main.notes.length) out.push({ s: main, notes });
  }
  if (ll) {
    const at = new Map();
    for (const [key, len] of Object.entries(ll)) {
      const n = +key;
      if (!own(n)) continue;
      const i = ((count % len) + len) % len, s = stepAt(pat, i);
      if (!s?.notes.includes(n)) continue;
      if (!at.has(i)) at.set(i, { s, notes: [] });
      at.get(i).notes.push(n);
    }
    out.push(...at.values());
  }
  return out;
}

// A note's velocity in a step (its own, else the step's).
export const velOf = (s, n) => s.nv?.[n] ?? s.vel;
// A Computer track's volume as a gain: Vol 100 = 1, quieter by the square below, up to 4× above.
export const trackGain = t => (t.vol <= 100 ? (t.vol / 100) ** 2 : 1 + (t.vol - 100) / 27 * 3);
// A step of drums hitting together, from [note, velocity] pairs: the loudest sets the step's
// velocity, quieter ones keep theirs in nv.
export function drumStep(i, hits, fields = {}) {
  const vel = Math.max(...hits.map(h => h[1])), nv = {};
  for (const [n, v] of hits) if (v !== vel) nv[n] = v;
  return { i, notes: [...new Set(hits.map(h => h[0]))].sort((a, b) => a - b), vel, gate: 30, len: 1, ...fields, ...(Object.keys(nv).length ? { nv } : {}) };
}

export const copyPattern = p => ({ length: p.length, ...(p.asPlayed ? { asPlayed: true } : {}), ...(p.beats ? { beats: p.beats } : {}), ...(p.laneLen ? { laneLen: { ...p.laneLen } } : {}),
  steps: p.steps.map(s => ({ ...s, notes: [...s.notes], ...(s.nv ? { nv: { ...s.nv } } : {}), ...(s.nl ? { nl: { ...s.nl } } : {}), ...(s.no ? { no: { ...s.no } } : {}) })),
  ...(p.cc?.length ? { cc: p.cc.map(l => ({ ...l, steps: l.steps.map(s => ({ ...s })) })) } : {}),
  ...(p.loops?.length ? { loops: JSON.parse(JSON.stringify(p.loops)) } : {}) });

// ---- note pool ----

// The notes in the order the pool walks through them. `played` keeps the order they were pressed.
export function poolOrder(notes, order) {
  const up = [...notes].sort((a, b) => a - b);
  switch (order) {
    case 'up': return up;
    case 'down': return up.reverse();
    case 'updown': return up.length > 2 ? [...up, ...up.slice(1, -1).reverse()] : up;
    default: return [...notes]; // 'played'; 'random' picks from this list
  }
}

// Switching a track between Steps and Note pool keeps its notes. Into a pool: the pool starts as the
// different notes of a pattern, low to high (the steps keep their notes, which a pool track ignores,
// so switching back finds them again). Out of a pool: steps with no notes of their own get the note
// the pool played there, walked through in the pool's order (random as up), per pattern.
const OLD_POOL = [48, 51, 55]; // every new track's until Nov 2026 (C3 Eb3 G3): counts as not chosen yet
export const poolUnchosen = notes => !notes.length || (notes.length === 3 && notes.every((n, k) => n === OLD_POOL[k]));
export function poolFromPattern(pat) {
  return [...new Set((pat?.steps || []).flatMap(s => s.notes))].sort((a, b) => a - b).slice(0, 16);
}
export function writePool(track) {
  const list = poolOrder(track.pool.notes, track.pool.order === 'random' ? 'up' : track.pool.order);
  if (!list.length) return 0;
  let n = 0;
  for (const pat of Object.values(track.patterns)) {
    let k = 0;
    for (const s of [...pat.steps].sort((a, b) => a.i - b.i)) {
      if (s.i >= pat.length) continue;
      const note = list[k++ % list.length];
      if (!s.notes.length) { s.notes = [note]; n++; }
    }
  }
  return n;
}

// ---- scales ----

export function inScale(note, scale) {
  if (!scale) return true;
  return SCALES[scale.type].includes(((note - scale.root) % 12 + 12) % 12);
}

// Nearest note in the scale (ties go down).
export function snapToScale(note, scale) {
  if (!scale) return note;
  for (let d = 0; d < 7; d++) {
    if (inScale(note - d, scale)) return note - d;
    if (inScale(note + d, scale)) return note + d;
  }
  return note;
}

export const scaleLabel = scale => scale ? `${NOTE_NAMES[scale.root]} ${scale.type}` : 'Off';

// ---- song ----

export const audible = (song, ti) => {
  const t = song.tracks[ti];
  return song.tracks.some(x => x.solo) ? t.solo : !t.mute;
};

export function addTrack(song, fields = {}) {
  if (song.tracks.length >= MAX_TRACKS) return null;
  const t = newTrack(song.tracks.length, fields);
  song.tracks.push(t);
  song.song.forEach(sec => { sec.play.push('A'); sec.fill?.push(null); sec.clip?.push(null); });
  return t;
}

// What a track is for. Tracks store theirs (`role`); guessRole() is the old guess from the name and
// test sound, used only for songs saved before tracks had a role.
export const ROLES = { drums: 'Drums', bass: 'Bass', lead: 'Lead / riff', chords: 'Chords', pad: 'Pad', arp: 'Arpeggio' };
export const roleOf = track => (ROLES[track.role] ? track.role : guessRole(track));
// The track your keyboard plays when a song opens: keys before other melodic parts, never the drums
// unless there's nothing else, and one this computer plays before one that needs a synth connected.
const PLAY_ORDER = ['chords', 'pad', 'lead', 'arp', 'bass'];
export function playTrack(song, isDrums = t => roleOf(t) === 'drums') {
  const score = t => (isDrums(t) ? 100 : (PLAY_ORDER.indexOf(roleOf(t)) + 1 || 6) + (t.out === COMPUTER ? 0 : 10));
  let best = 0;
  song.tracks.forEach((t, ti) => { if (score(t) < score(song.tracks[best])) best = ti; });
  return best;
}
// A name not used by another track: "Drums", "Drums 2"…
export function freeTrackName(song, base) {
  const used = new Set(song.tracks.map(t => t.name));
  for (let n = 1; ; n++) { const name = n === 1 ? base : `${base} ${n}`; if (!used.has(name)) return name; }
}
export function guessRole(track) {
  const name = String(track.name || '').toLowerCase();
  const hit = [
    ['drums', /drum|kick|snare|hat|perc|beat/], ['bass', /bass|sub|808/], ['pad', /pad|string|atmo|drone/],
    ['chords', /chord|stab|keys|piano|organ/], ['arp', /arp/], ['lead', /lead|riff|melod|hook|pluck|seq/],
  ].find(([, re]) => re.test(name));
  if (hit) return hit[0];
  if (track.mode === 'pool') return 'arp';
  return { Bass: 'bass', Pad: 'pad', Keys: 'chords', Pluck: 'lead', Drums: 'drums' }[track.voice] || 'lead';
}

export function removeTrack(song, ti) {
  if (song.tracks.length <= 1) return;
  song.tracks.splice(ti, 1);
  song.song.forEach(sec => { sec.play.splice(ti, 1); sec.fill?.splice(ti, 1); if (sec.fill && !sec.fill.some(Boolean)) delete sec.fill; sec.clip?.splice(ti, 1); if (sec.clip && !sec.clip.some(Boolean)) delete sec.clip; });
  if (song.auto) song.auto = song.auto.filter(l => l.ti !== ti).map(l => (l.ti > ti ? { ...l, ti: l.ti - 1 } : l));
}
