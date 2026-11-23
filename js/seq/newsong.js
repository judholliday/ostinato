// The New song dialog's thinking, with no DOM (tests run it): genres with a usual line-up, picking
// sounds for a line-up, the request sent to the AI (serve.py /api/song) and turning its answer
// into a song. Without the AI, the dialog uses seq/starter.js on the same line-up.
import * as M from './model.js';
import { parseProgression } from './chords.js';
import { soundTraits, MIX } from './starter.js';

// Which sound types suit a track's role, best first.
export const ROLE_TYPES = { drums: ['Drums'], bass: ['Bass'], lead: ['Lead'], chords: ['Keys', 'Organ', 'Brass'], pad: ['Pad', 'Strings'], arp: ['Pluck', 'Bell'] };
export const roleOfType = type => Object.keys(ROLE_TYPES).find(r => ROLE_TYPES[r].includes(type)) || 'lead';

// A genre: tempo and feel (a mood for starter.js; `style` is a drum style from seq/styles.js or the
// generator's own four / boombap / half), the usual tracks, the collections its sounds come from
// first, and a line for the AI. They describe kinds of music, never particular records.
const g = (id, name, bpm, swing, style, density, scales, tracks, from, hint) =>
  ({ id, name, tracks, from, hint, mood: { name: id, bpm, swing: [swing, swing], style, density, scales } });
export const GENRES = [
  g('house', 'House', [120, 126], 54, 'four', 'medium', ['minor', 'dorian'], ['drums', 'bass', 'chords', 'pad', 'lead'], ['French House'],
    'four-on-the-floor kick, offbeat open hats, a syncopated bass, chord stabs that leave room, a filtered pad'),
  g('techno', 'Techno', [128, 136], 50, 'four', 'medium', ['minor', 'phrygian'], ['drums', 'bass', 'arp', 'pad'], ['Electro', 'Berlin School'],
    'a driving kick on every beat, a short repeating bass figure, one hypnotic sequence, long tension, few chord changes'),
  g('synthpop', 'Synth-pop', [108, 124], 50, 'four', 'medium', ['major', 'minor'], ['drums', 'bass', 'chords', 'arp', 'lead'], ['New Wave'],
    'a steady drum machine, an eighth-note sequencer bass, bright chords, a picked figure and a singable lead melody'),
  g('postpunk', 'Post-punk', [132, 150], 50, 'motorik', 'medium', ['minor', 'dorian'], ['drums', 'bass', 'lead', 'pad'], ['Post-Punk'],
    'a tight, dry beat, a bass that carries the melody high on the neck, cold strings, a sparse guitar-like line'),
  g('dancepunk', 'Dance-punk', [112, 124], 52, 'four', 'busy', ['minor', 'mixolydian'], ['drums', 'bass', 'chords', 'lead', 'arp'], ['Disco Punk'],
    'disco hats and a cowbell over a punchy kick, an octave-jumping bass, stabbing chords, a blunt repeated synth line'),
  g('electro', 'Electro', [122, 130], 50, 'four', 'medium', ['minor', 'phrygian'], ['drums', 'bass', 'lead', 'pad'], ['Electro'],
    'hard drum-machine hits, a distorted bass riff, a big saw lead, a pumping pad'),
  g('hiphop', 'Hip-hop & lo-fi', [82, 94], 58, 'boombap', 'medium', ['minor', 'dorian'], ['drums', 'bass', 'chords', 'lead'], ['Hip-Hop & Lo-Fi', 'Hazy Nostalgia'],
    'a laid-back swung beat with ghost notes, a round sub bass, dusty jazz-tinged keys, a short melodic hook'),
  g('dnb', 'Drum & bass', [166, 174], 50, 'jungle', 'busy', ['minor'], ['drums', 'bass', 'pad', 'lead'], ['Electro'],
    'a fast two-step break with ghost snares, a long sub bass moving at half speed, an airy pad, a sparse lead'),
  g('garage', 'UK garage', [130, 136], 62, 'twostep', 'medium', ['minor', 'dorian'], ['drums', 'bass', 'chords', 'lead'], ['Indie Electronic'],
    'a shuffled 2-step beat with the kick off the third beat, a bouncing bass, organ or piano chord stabs'),
  g('indie', 'Indie electronic', [96, 116], 54, 'skitter', 'medium', ['minor', 'major', 'dorian'], ['drums', 'bass', 'arp', 'pad', 'lead'], ['Indie Electronic'],
    'a broken, skittering beat, a warm bass, a plucked figure, a soft pad and a small melody'),
  g('berlin', 'Berlin school', [100, 118], 50, 'half', 'sparse', ['minor', 'dorian'], ['arp', 'bass', 'pad', 'lead'], ['Berlin School'],
    'no beat or almost none: interlocking sequencer lines that shift slowly, a drone bass, a wide pad, a slow lead'),
  g('ambient', 'Ambient', [68, 86], 50, 'half', 'sparse', ['major', 'dorian', 'minor'], ['pad', 'pad', 'arp', 'lead'], ['Ambient & Textures', 'Grain Clouds'],
    'no drums: slow overlapping pads, a few ringing notes, a great deal of space'),
  g('cinematic', 'Cinematic', [78, 100], 50, 'halftime', 'sparse', ['minor', 'harmonic minor'], ['drums', 'bass', 'pad', 'arp', 'lead'], ['Cinematic Synths'],
    'a slow half-time pulse, a deep bass, swelling strings and pads, a repeating figure that builds'),
];
export const genreById = id => GENRES.find(x => x.id === id) || null;

const pickFrom = (list, rng) => list[Math.floor(rng() * list.length)];
// A sound for a role: of a type that suits it, from the genre's collections first, not one already
// taken. `sounds`: [{ name, type, patch, mine }]; `collections`: [{ title, sounds: [{ name }] }].
export function soundFor(role, { sounds, collections = [], genre = null, taken = [], rng = Math.random }) {
  const types = ROLE_TYPES[role] || ROLE_TYPES.lead, free = sounds.filter(s => types.includes(s.type) && !taken.includes(s.name));
  if (!free.length) return sounds.find(s => types.includes(s.type)) || null;
  const names = new Set((genre?.from || []).flatMap(t => collections.find(c => c.title === t)?.sounds.map(x => x.name) || []));
  const liked = free.filter(s => names.has(s.name));
  // Mostly the genre's own sounds, sometimes any of the right kind, so a genre isn't always the same band.
  const pool = liked.length && rng() < 0.8 ? liked : free.filter(s => !s.mine).length ? free.filter(s => !s.mine) : free;
  // The first type listed suits best (a pad before strings): prefer it two times in three.
  const best = pool.filter(s => s.type === types[0]);
  return pickFrom(best.length && rng() < 0.67 ? best : pool, rng);
}
// A line-up for a genre: [{ role, sound }].
export function lineUp(genre, opts) {
  const rows = [];
  for (const role of genre.tracks) {
    const sound = soundFor(role, { ...opts, genre, taken: rows.map(r => r.sound?.name) });
    if (sound) rows.push({ role, sound });
  }
  return rows;
}

// ---- the AI ----
// What the page sends to /api/song.
export function songRequest({ message, genre, rows, sounds }) {
  const byType = {};
  for (const s of sounds) (byType[s.type] ||= []).push(s.name);
  return {
    message: String(message || '').slice(0, 2000),
    plan: {
      ...(genre ? { genre: genre.name, usually: genre.hint, tempo: `${genre.mood.bpm[0]}-${genre.mood.bpm[1]} bpm`, swing: `${genre.mood.swing[0]}%` } : {}),
      tracks: rows.map(r => ({ role: M.ROLES[r.role], sound: r.sound.name, soundType: r.sound.type })),
    },
    sounds: byType,
  };
}

const ROLE_BY_LABEL = Object.fromEntries(Object.entries(M.ROLES).map(([k, v]) => [v.toLowerCase(), k]));
const roleFrom = x => (M.ROLES[x] ? x : ROLE_BY_LABEL[String(x || '').toLowerCase()] || Object.keys(M.ROLES).find(k => String(x || '').toLowerCase().startsWith(k)) || null);
const JOB = { drums: 'beat', bass: 'bass', lead: 'lead', chords: 'chords', pad: 'pad', arp: 'arp' };

// The AI's answer as a song. `sounds`: every sound it could name. Everything is checked: unknown
// sounds get one of the right kind, patterns go through cleanPattern, sections only play patterns
// that were written. Returns { song, notes, summary }.
export function songFromAnswer(answer, { sounds, rng = Math.random }) {
  const a = answer || {}, notes = [];
  const song = M.newSong();
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, Math.round(+v))) : d);
  Object.assign(song, { name: String(a.title || 'Untitled').trim().slice(0, 60) || 'Untitled', bpm: num(a.bpm, 40, 220, 120), swing: num(a.swing, 50, 70, 50), tracks: [], song: [] });
  const root = M.NOTE_NAMES.findIndex(n => n.toLowerCase() === String(a.key || '').trim().toLowerCase().replace('db', 'c#').replace('d#', 'eb').replace('gb', 'f#').replace('g#', 'ab').replace('a#', 'bb'));
  if (root >= 0 && M.SCALES[a.scale]) song.scale = { root, type: a.scale };
  const prog = parseProgression(a.chords);
  if (prog.bars.length && !prog.errors.length) song.chords = String(a.chords).trim().slice(0, 400);
  else if (a.chords) notes.push('The chords it gave couldn\'t be read, so there is no chord track.');

  const written = [], from = []; // per track: the pattern names it has, and which of the answer's tracks it was
  for (const [k, t] of (Array.isArray(a.tracks) ? a.tracks : []).slice(0, M.MAX_TRACKS).entries()) {
    const role = roleFrom(t?.role) || 'lead';
    let sound = sounds.find(s => s.name === t?.sound) || sounds.find(s => s.name.toLowerCase() === String(t?.sound || '').trim().toLowerCase());
    if (!sound || (role === 'drums') !== (sound.type === 'Drums')) {
      const other = soundFor(role, { sounds, taken: song.tracks.map(x => x.inst?.name), rng });
      if (other) { notes.push(`${t?.name || role}: “${t?.sound || 'no sound'}” ${sound ? 'doesn\'t suit the part' : 'isn\'t a sound here'}, so it plays ${other.name}.`); sound = other; }
    }
    if (!sound) continue;
    const traits = soundTraits(sound.patch, sound.type), mix = MIX[JOB[role]], nth = song.tracks.filter(x => x.role === role).length;
    const track = M.addTrack(song, { role, name: M.freeTrackName(song, String(t.name || sound.name).trim().slice(0, 24) || sound.name), mode: 'steps',
      inst: M.cleanInst({ name: sound.name, patch: sound.patch }), vol: mix.vol, reverb: mix.reverb || 0, delay: mix.delay || 0, duck: mix.duck || 0,
      sidechain: role === 'drums' && !song.tracks.some(x => x.sidechain), pan: nth ? (nth % 2 ? 0.25 : -0.25) : 0,
      follow: role !== 'drums' && song.chords && ['move', 'fit'].includes(t.follow) ? t.follow : null });
    if (!track) break;
    const names = [];
    for (const p of Array.isArray(t.patterns) ? t.patterns : []) {
      if (!M.PATTERNS.includes(p?.name) || names.includes(p.name)) continue;
      const length = [16, 32, 64].includes(p.length) ? p.length : 16;
      // Per-drum velocities come back as `vels` beside `notes`; pitches are written as they should
      // sound, so a sound whose oscillators sit an octave down is played an octave up.
      let steps = (Array.isArray(p.steps) ? p.steps : []).map(x => (Array.isArray(x?.vels) && Array.isArray(x.notes) && x.vels.length === x.notes.length && new Set(x.vels).size > 1
        ? { ...x, nv: Object.fromEntries(x.notes.map((n, k) => [n, x.vels[k]])) } : x)).map(({ vels, ...x }) => (x.prob === 100 ? (({ prob, ...y }) => y)(x) : x)).map(x => (x.rat === 1 ? (({ rat, ...y }) => y)(x) : x));
      let pattern = M.cleanPattern({ steps }, { length, onlyBelow: length });
      if (role !== 'drums' && traits.octave) pattern = { ...pattern, steps: pattern.steps.map(s => M.mapNotes(s, n => Math.max(0, Math.min(127, n - 12 * traits.octave)))) };
      if (!pattern.steps.length) continue;
      track.patterns[p.name] = pattern;
      names.push(p.name);
    }
    if (!names.length) { song.tracks.pop(); notes.push(`${track.name}: nothing was written for it, so it was left out.`); continue; }
    written.push(names);
    from.push(k);
  }
  if (!song.tracks.length) throw new Error('The answer had no tracks with notes.');

  for (const s of (Array.isArray(a.sections) ? a.sections : []).slice(0, 16)) {
    const plays = Array.isArray(s?.plays) ? s.plays : [];
    // `plays` lines up with the answer's tracks (some may have been left out above).
    const play = song.tracks.map((_, ti) => (written[ti].includes(plays[from[ti]]) ? plays[from[ti]] : null));
    if (play.some(Boolean)) song.song.push({ name: String(s.name || '').trim().slice(0, 24), bars: num(s.bars, 1, 16, 4), play });
  }
  if (!song.song.length) song.song = [{ name: 'A', bars: 8, play: written.map(n => n[0]) }];
  return { song: M.normalizeSong(song), notes, summary: String(a.summary || '').slice(0, 400) };
}
