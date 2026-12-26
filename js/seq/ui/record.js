// Playing in: keys fill steps or play through, ● Rec keeps takes (docs/recording-design.md).
import * as M from '../model.js';
import * as LP from '../loops.js';
import * as TK from '../takes.js';
import { thruOn, keysIn, snapKeysOn } from '../../core/settings.js';
import { cut } from '../../rec/audio.js';
import { changed, engine, jv, latencyMs, song, stop, views } from '../ui.js';
import { $, COLORS, esc, toast } from './common.js';
import { armed, live, sel, setArmed } from './state.js';
import { onCC, pageSize, viewPattern } from './editor.js';
import { perf, postTransport, stem } from './recorder.js';
import { labSynths, noteNow, reportSound, soundOfTrack } from './sounds.js';
import { TL_LABEL, loopSec, renderSong, renderTrack, renderTracks, setEdSec, setLoopSec, setRegion, setSongSel, songBarPos, songOffs, tickAtX, tickPx } from './timeline.js';
import { saved } from './files.js';
import { ctxMenu, remapEngineSections, remapTakes } from './actions.js';

// ---- keys in: fill steps, set the note pool, play through ----
export const held = []; // notes held on the keyboard (as they sound), in the order pressed
// The note a key plays: itself, or with Snap keys on (beside Scale) the nearest note in the song's scale.
export const noteOfKey = key => (snapKeysOn() ? M.snapToScale(key, song.scale) : key);
const pressed = new Map(); // key -> the note it started, so letting go ends that one even if Snap keys or the scale changed
export const thru = new Map(); // key -> function that stops it
let entered = false; // notes were entered into a step since all keys were last released

// The sustain pedal (CC 64, or Caps Lock on the computer keyboard): released keys keep sounding
// (and recording) until it comes up.
export let sustain = false;
export const sustained = new Set();
export function setSustain(on, at) {
  sustain = on;
  jv?.setSustain(on, at);
  for (const l of labSynths.values()) l.synth.setPedal('sustain', on); // Pedal resonance hears it
  if (!on) { for (const key of sustained) releaseKey(key, at); sustained.clear(); }
}
export function releaseKey(key, at) {
  thru.get(key)?.();
  thru.delete(key);
}

export function onKeys(data, at = performance.now()) {
  const type = data[0] & 0xf0;
  if (type === 0xb0 && data[1] === 64) { setSustain(data[2] >= 64, at); return; }
  if (type === 0xb0 && data[1] === 67) { for (const l of labSynths.values()) l.synth.setPedal('soft', data[2] >= 64); return; } // una corda
  if (type === 0xb0) { onCC(data[1], data[2], at); return; }
  if (type === 0x90 && data[2] > 0) keyDown(data[1], data[2], at);
  else if (type === 0x80 || type === 0x90) keyUp(data[1], at);
}

let poolHinted = false; // told once per session that the pool needs the track armed
function keyDown(key, vel, at) {
  if (sustained.delete(key)) releaseKey(key, at); // the same key again while sustained
  const n = noteOfKey(key);
  pressed.set(key, n);
  const fresh = held.length === 0;
  if (!held.includes(n)) held.push(n);
  const ti = sel.t, t = song.tracks[ti], v = views[ti];
  if (thruOn() && !(t.mode === 'pool' && engine.playing)) { thru.get(key)?.(); thru.set(key, noteNow(ti, n, vel)); reportSound(soundOfTrack(ti)); }
  if (jv?.on) { jamDown(n, vel, at); jv.noteOn(n, vel, at); return; } // the Jam view keeps it for Loop (and ● Rec, a long take)
  if (takeDown(n, vel, at)) return; // ● Rec: a take
  if (t.mode === 'pool') {
    if (t.pool.latch && armed === ti) {
      t.pool.notes = fresh ? [n] : [...t.pool.notes.filter(x => x !== n), n];
      changed({ coalesce: !fresh });
    } else if (t.pool.latch && !poolHinted) {
      poolHinted = true;
      toast(`To set ${t.name}'s note pool from your keyboard, arm the track first (the Arm button on its row in the timeline, or Arm in the pool panel).`);
    }
    renderTrack(ti);
  } else if (!engine.playing && sel.open && armed === ti) {
    const pat = viewPattern(ti), s = M.stepAt(pat, sel.i);
    const notes = fresh || !s ? [n] : [...new Set([...s.notes, n])].sort((a, b) => a - b);
    M.putStep(pat, sel.i, { notes, vel });
    v.lastNote = n;
    entered = true;
    changed({ coalesce: !fresh });
    renderTrack(ti);
  }
}

function keyUp(key, at) {
  const n = pressed.get(key) ?? noteOfKey(key);
  pressed.delete(key);
  const k = held.indexOf(n);
  if (k >= 0) held.splice(k, 1);
  if (sustain) sustained.add(key); else releaseKey(key, at);
  if (jv?.on) { jamUp(n, at); jv.noteOff(n, at); return; }
  takeUp(n, at);
  if (held.length) return;
  const t = song.tracks[sel.t];
  if (entered) {
    // Step entry: once all keys are up, move on to the step after this note.
    entered = false;
    const pat = viewPattern(sel.t), s = M.stepAt(pat, sel.i);
    sel.i = (sel.i + (s ? s.len : 1)) % pat.length;
    const v = views[sel.t];
    v.page = Math.floor(sel.i / pageSize(sel.t));
    renderTrack(sel.t);
  } else if (t.mode === 'pool' && !t.pool.latch) renderTrack(sel.t);
}

// ---- takes (docs/recording-design.md §3–4): with ● Rec on and a track armed, what you play while
// Arrange plays is recorded in song time (as heard) and cut each time the loop region comes round, a
// take per pass; with no region, one take of everything played. Takes are kept with the track
// (track.takes, seq/takes.js) and shown in lanes under it on the timeline. Nothing in the song changes
// until you use one; clicking a lane tries it (it plays in place of what's there).
let taking = null; // { ti, notes: [{ tick, pos, pass, off, note, vel, ref }], open: Map(note → entry), passes: Map(pass → { start, end }), count }
export let trying = null; // { ti, id }: the take being tried
let takeHinted = false;
const takeOn = () => rec.on && engine.playing && engine.mode === 'song' && !jv?.on && armed !== null
  && !perf && !stem && song.tracks[armed]?.mode === 'steps';
const heardTick = (ms = performance.now()) => engine.tickAt(ms - latencyMs());
const beatUnit = () => 384 / M.meterParts(song.meter).d;
const newTaking = () => ({ ti: armed, notes: [], open: new Map(), passes: new Map(), count: 0, kept: [] });
function seePass(pass, pos) {
  const e = taking.passes.get(pass);
  if (!e) taking.passes.set(pass, { start: pos, end: pos });
  else { e.start = Math.min(e.start, pos); e.end = Math.max(e.end, pos); }
}
function takeDown(n, vel, at) {
  if (!takeOn()) return false;
  const h = heardTick(at);
  if (h < 0) return true; // the count-in
  if (taking && taking.ti !== armed) endTaking();
  taking ||= newTaking();
  const m = engine.heardPos(h, TK.EARLY);
  if (!m) return true;
  const p = { tick: h, pos: m.pos, pass: m.pass, off: null, note: n, vel, ref: null };
  taking.notes.push(p);
  taking.open.set(n, p);
  seePass(m.pass, Math.max(m.pos, taking.passes.get(m.pass)?.start ?? m.pos));
  renderSong(); // the live lane
  return true;
}
function takeUp(n, at) {
  const p = taking?.open.get(n);
  if (!p) return;
  p.off = heardTick(at);
  taking.open.delete(n);
  // Held across the cut: its take is kept already, and the note gets its whole length.
  if (p.ref) { p.ref.len = Math.max(6, Math.round(p.off - p.tick)); changed({ coalesce: 'rec' }); }
  renderSong();
}
// A pass ends once the next has been heard for EARLY ticks (the engine is up to 120 ms ahead of
// what you hear, and a note just ahead of the loop's downbeat belongs to the next pass).
function takeTick() {
  if (taking && (!takeOn() || taking.ti !== armed)) endTaking();
  if (!takeOn()) return;
  taking ||= newTaking();
  const h = heardTick();
  if (h < 0) return;
  const m = engine.heardPos(h);
  if (!m) return;
  seePass(m.pass, m.pos);
  const cur = engine.heardPos(h - TK.EARLY)?.pass ?? m.pass;
  for (const pass of [...taking.passes.keys()]) if (pass < cur) closePass(pass, engine.passEnd(pass));
}

// The Jam view: ● Rec keeps one long take of the selected track, from your first note until you
// stop (Rec off, Stop, another track, or leaving the Jam view), in the time you played it however
// often the section came round (Return still makes loops as before). Arrange shows it from where you
// began, running on past the section; there you crop it, cut it into passes or make a section of it.
let jamTaking = null; // { ti, t0, pos0, notes: [{ tick, off, note, vel }], open: Map }
const jamTakeOn = () => rec.on && engine.playing && engine.mode === 'song' && !!jv?.on && !perf && !stem && song.tracks[sel.t]?.mode === 'steps';
function jamDown(n, vel, at) {
  if (jamTaking && (!jamTakeOn() || jamTaking.ti !== sel.t)) endJamTake();
  if (!jamTakeOn()) return;
  const h = heardTick(at);
  if (h < 0) return;
  if (!jamTaking) {
    const m = engine.heardPos(h, TK.EARLY);
    if (!m) return;
    jamTaking = { ti: sel.t, t0: h, pos0: m.pos, notes: [], open: new Map() };
  }
  const p = { tick: h, off: null, note: n, vel };
  jamTaking.notes.push(p);
  jamTaking.open.set(n, p);
}
function jamUp(n, at) {
  const p = jamTaking?.open.get(n);
  if (p) { p.off = heardTick(at); jamTaking.open.delete(n); }
}
export function endJamTake() {
  const j = jamTaking;
  jamTaking = null;
  const t = j && song.tracks[j.ti];
  if (!t || !j.notes.length) return;
  const u = beatUnit(), offs = songOffs(), h = heardTick();
  let si = 0;
  while (si < song.song.length - 1 && offs[si + 1] <= j.pos0) si++;
  const from = Math.max(offs[si], Math.floor(j.pos0 / u) * u), lead = j.pos0 - from;
  const notes = j.notes.map(p => ({ t: Math.max(-TK.EARLY, Math.round(p.tick - j.t0 + lead)), len: Math.max(6, Math.round((p.off ?? h) - p.tick)), note: p.note, vel: p.vel }));
  const end = Math.max(...notes.map(n => n.t + Math.min(n.len, 96)));
  const kept = TK.addTake(t, { from, to: from + Math.max(u, Math.ceil(end / u) * u), notes, made: Date.now(), long: offs[si + 1] - offs[si], at: offs[si] });
  changed({ coalesce: 'rec' });
  const bars = Math.round((kept.to - kept.from) / M.barTicks(M.meterAt(song, si)) * 10) / 10;
  toast(`Take ${kept.n} kept on ${t.name}: ${bars} bar${bars === 1 ? '' : 's'}, under the track in Arrange. There you can crop it, cut it into passes or make a section from it.`, 'ok');
}

function closePass(pass, end) {
  const tk = taking, e = tk.passes.get(pass);
  tk.passes.delete(pass);
  const notes = tk.notes.filter(p => p.pass === pass);
  tk.notes = tk.notes.filter(p => p.pass !== pass);
  const t = song.tracks[tk.ti];
  if (!notes.length || !t || !e) return;
  const stop = end ?? e.end, r = engine.loop, h = heardTick();
  const inR = !!r && e.start >= r.from - TK.EARLY && stop <= r.to + 1;
  const take = TK.passTake(notes.map(p => ({ pos: p.pos, len: (p.off ?? h) - p.tick, note: p.note, vel: p.vel })), e.start, stop, beatUnit(), inR ? r : null);
  if (!take) return;
  const kept = TK.addTake(t, { ...take, made: Date.now(), ...(inR ? { pass: ++tk.count } : {}) });
  for (const p of notes) if (p.off === null) p.ref = kept.notes.find(k => k.note === p.note && k.t === Math.max(-TK.EARLY, Math.round(p.pos - kept.from))) || null;
  tk.kept.push(kept);
  changed({ coalesce: 'rec' });
  if (!takeHinted && !overSilence(tk.ti, kept)) { takeHinted = true; toast(`Take ${kept.n} kept under ${t.name}${inR ? ' (a take each time round the loop)' : ''}. Click a take to try it; right-click to use or save it.`); }
  renderSong();
}
export function endTaking() {
  const tk = taking;
  if (!tk) return;
  for (const pass of [...tk.passes.keys()]) closePass(pass, null);
  taking = null;
  renderSong();
  // Recorded where the track had nothing: the take (the fullest, of several passes) goes straight into
  // the song, or Play would be silent after your first recording. Anywhere else, using a take is your choice.
  const best = tk.kept.reduce((a, b) => (a && a.notes.length > b.notes.length ? a : b), null);
  if (best && takeOf(tk.ti, best.id) && overSilence(tk.ti, best)) useTake(tk.ti, best.id, 'here',
    `What you played is in the song. ${rec.on ? 'Click Rec to turn it off, then Play' : 'Press Play'} to hear it. Undo takes it out.`);
}
// Whether the track plays nothing anywhere the take covers.
const overSilence = (ti, x) => TK.takeBoxes(x, songOffs()).every(p => !song.tracks[ti].patterns[song.song[p.si].play[ti]]?.steps.length);
// Stops trying, and drops a recording under way (the song changed shape: another song, tracks moved).
export function forgetTakes() { taking = null; jamTaking = null; trying = null; engine.setTrial(null); takeUses.clear(); }
const takeOf = (ti, id) => song.tracks[ti]?.takes?.find(x => x.id === id) || null;
// Trying: the take plays in place of its track over its bars, from Play or while playing.
export function syncTrial() {
  const x = trying && takeOf(trying.ti, trying.id);
  if (!x) trying = null;
  const want = x ? { ti: trying.ti, from: x.from, to: x.to, notes: x.notes } : null;
  if (JSON.stringify(want) !== JSON.stringify(engine.trial && { ti: engine.trial.ti, from: engine.trial.from, to: engine.trial.to, notes: x?.notes })) engine.setTrial(want);
}
function toggleTry(ti, id) {
  const x = takeOf(ti, id);
  trying = !x || (trying?.ti === ti && trying.id === id) ? null : { ti, id };
  syncTrial();
  renderSong();
  if (trying) toast(`Trying take ${x.n} in ${takeWhere(x)}. Nothing changes; click it again or press Esc to stop.`);
}
// Using a take (docs/recording-design.md §5): over the bars it covers, the track plays the take's notes
// instead of what was there ('here': each box it covers gets its own pattern, copied first when other
// sections play it; the rest of the box stays as it was), on top of it ('add'), or as the pattern
// itself, so every section playing that pattern changes ('everywhere', for a take inside one section).
// Each use is one undo step, and Put back (takeUses) undoes it later, leaving what you changed since.
export const takeUses = new Map(); // take id → { ti, before, after } (this session)
const takeSnap = ti => JSON.parse(JSON.stringify({ plays: song.song.map(x => x.play[ti] ?? null), clips: song.song.map(x => x.clip?.[ti] ?? null),
  bars: song.song.map(x => x.bars), patterns: song.tracks[ti].patterns, rate: song.tracks[ti].rate, pattern: song.tracks[ti].pattern }));
const sameJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const PATTERN_CAP = M.MAX_STEPS * M.RATES['1/16']; // 16 bars of sixteenths
// The pattern a take could replace everywhere: the one its section plays, when it covers one section
// that plays one. → { si, name } or null.
function takeEverywhere(ti, x) {
  const pieces = TK.takeBoxes(x, songOffs());
  if (pieces.length !== 1) return null;
  const name = song.song[pieces[0].si].play[ti];
  return name && song.tracks[ti].patterns[name] ? { si: pieces[0].si, name } : null;
}
const markPlayed = (t, name) => { if (t.follow) t.patterns[name].asPlayed = true; };
function useTake(ti, id, mode, say = null) {
  const t = song.tracks[ti], x = takeOf(ti, id);
  if (!x) return;
  const pieces = TK.takeBoxes(x, songOffs());
  if (!pieces.length) { toast('This take is past the end of the song.', 'err'); return; }
  if (pieces.some(p => p.len > PATTERN_CAP)) { toast('A take can go into sections of up to 16 bars for now.', 'err'); return; }
  const before = takeSnap(ti), every = mode === 'everywhere' ? takeEverywhere(ti, x) : null;
  if (mode === 'everywhere' && !every) return;
  for (const p of pieces) {
    const sec = song.song[p.si], pat = t.patterns[sec.play[ti]];
    const lp = pat ? LP.loopFromPattern(pat, t.rate, song.swing) : null;
    // On a track that follows the chords, a take's notes are already the ones to hear: the pattern is
    // marked to play as written, and what's kept of the box goes in at the pitches it sounded at.
    const box = TK.boxNotes(lp, p.len, every ? null : M.clipOf(sec, ti, p.len));
    const loop = TK.boxLoop(pat?.asPlayed ? box : TK.heardNotes(song, ti, p.si, box), p, mode === 'add' ? 'add' : 'replace');
    if (every) { t.patterns[every.name] = LP.stepsFromLoops([loop], t.rate, pat); markPlayed(t, every.name); LP.deriveTrack(t); continue; }
    if (!LP.setLoops(song, p.si, ti, [loop])) { toast(`${t.name} has ${M.MAX_PATTERNS} patterns already.`, 'err'); break; }
    markPlayed(t, sec.play[ti]);
    if (sec.clip) sec.clip[ti] = null; // the crop is in the new pattern's notes now
  }
  takeUses.set(id, { ti, before, after: takeSnap(ti) });
  if (trying?.id === id) { trying = null; engine.setTrial(null); }
  takeUsed(ti, pieces[0].si);
  const where = every ? `wherever ${every.name} plays` : takeWhere(x);
  toast(say || (mode === 'add' ? `Take ${x.n} added to ${t.name} in ${where}.` : `${t.name} plays take ${x.n} ${every ? where : `in ${where}`} now.`), 'ok');
}
function takeUsed(ti, si) {
  changed();
  const sec = song.song[engine.section];
  if (engine.playing && sec) engine.follow(ti, sec.play[ti], engine.secStart);
  views[ti] && (views[ti].pat = song.song[si]?.play[ti] || views[ti].pat);
  renderTracks();
  renderSong();
}
// Put back: what the use replaced comes back, except what you've changed since (said in a toast).
function putBack(ti, id) {
  const u = takeUses.get(id), t = song.tracks[ti];
  if (!u || u.ti !== ti || !t) return;
  const b = u.before, a = u.after, now = takeSnap(ti);
  let kept = 0;
  const back = (key, set) => { if (sameJSON(now[key], a[key])) set(b[key]); else if (!sameJSON(a[key], b[key])) kept++; };
  back('rate', v => { t.rate = v; });
  back('pattern', v => { t.pattern = v; });
  song.song.forEach((sec, si) => {
    if (si >= b.plays.length) return;
    if (now.plays[si] === a.plays[si]) sec.play[ti] = b.plays[si]; else if (a.plays[si] !== b.plays[si]) kept++;
    if (sameJSON(now.clips[si], a.clips[si])) { if (b.clips[si]) { sec.clip ||= song.tracks.map(() => null); sec.clip[ti] = b.clips[si]; } else if (sec.clip) sec.clip[ti] = null; }
    if (now.bars[si] === a.bars[si]) sec.bars = b.bars[si]; else if (a.bars[si] !== b.bars[si]) kept++;
  });
  for (const name of new Set([...Object.keys(a.patterns), ...Object.keys(b.patterns)])) {
    if (!sameJSON(now.patterns[name], a.patterns[name])) { if (!sameJSON(a.patterns[name], b.patterns[name])) kept++; continue; }
    if (b.patterns[name]) t.patterns[name] = b.patterns[name];
    else { const use = M.patternUses(song, ti, name); if (!use.sections.length && !use.fills.length) M.removePattern(song, ti, name); }
  }
  takeUses.delete(id);
  takeUsed(ti, 0);
  toast(kept ? 'Put back what the take replaced; changes you made since were kept.' : 'Put back what was there.');
}
// Crop (drag a lane's end) and Split here: the take's bars change, its notes stay where they were played.
function cropTakeTo(ti, id, from, to) {
  const t = song.tracks[ti], x = takeOf(ti, id);
  if (!x || to <= from || (from === x.from && to === x.to)) { renderSong(); return; }
  const c = TK.cropTake(x, from, to);
  if (!c.notes.length) { toast('No notes left in that part: the take is as it was.', 'err'); renderSong(); return; }
  Object.assign(x, c);
  syncTrial();
  changed();
  renderSong();
}
function splitTakeAt(ti, id, at) {
  const t = song.tracks[ti], x = takeOf(ti, id), parts = x && TK.splitTake(x, at);
  if (!parts) return;
  if (!parts[0].notes.length || !parts[1].notes.length) { cropTakeTo(ti, id, parts[0].notes.length ? x.from : at, parts[0].notes.length ? at : x.to); return; }
  Object.assign(x, parts[0]);
  const b = TK.addTake(t, { ...parts[1], made: Date.now() });
  t.takes.splice(t.takes.indexOf(b), 1);
  t.takes.splice(t.takes.indexOf(x) + 1, 0, b); // beside the first part
  syncTrial();
  changed();
  renderSong();
  toast(`Take ${x.n} split in two at bar ${songBarPos(at)}: ${x.n} and ${b.n}.`);
}
// A long take cut at each time round its section: a take per pass, over the section, in its place.
function cutIntoPasses(ti, id) {
  const t = song.tracks[ti], x = takeOf(ti, id), parts = x ? TK.longPasses(x) : [];
  if (!parts.length) return;
  const k = t.takes.indexOf(x), made = parts.map(p => TK.addTake(t, { ...p, made: Date.now() }));
  t.takes = t.takes.filter(y => y !== x && !made.includes(y));
  t.takes.splice(Math.min(k, t.takes.length), 0, ...made);
  syncTrial();
  changed();
  renderSong();
  toast(`Take ${x.n} is ${made.length} take${made.length === 1 ? '' : 's'} now, one each time round ${secName(songOffs().findIndex(o => o === x.at))}: ${made.map(m => m.n).join(', ')}.`);
}
// Make a section from it: a new section after the one it was played over, as long as the take (up to
// 16 bars), where this track plays the take and the others play what they play in that section.
function sectionFromTake(ti, id) {
  const t = song.tracks[ti], x = takeOf(ti, id);
  if (!x?.long) return;
  if (song.song.length >= M.MAX_SECTIONS) { toast(`A song has at most ${M.MAX_SECTIONS} sections.`); return; }
  const offs = songOffs(), si = offs.indexOf(x.at);
  if (si < 0 || si >= song.song.length) { toast('The section this take was played over has changed: cut it into passes instead.', 'err'); return; }
  const { loop, bars } = TK.longSectionLoop(x, M.barTicks(M.meterAt(song, si)), PATTERN_CAP);
  const name = LP.freePattern(song, ti);
  if (!name) { toast(`${t.name} has ${M.MAX_PATTERNS} patterns already.`, 'err'); return; }
  t.patterns[name] = LP.stepsFromLoops([loop], t.rate);
  markPlayed(t, name);
  LP.deriveTrack(t);
  const sec = JSON.parse(JSON.stringify(song.song[si]));
  delete sec.fit; delete sec.fixed;
  sec.name = `${t.name} take ${x.n}`.slice(0, 24);
  sec.bars = bars;
  sec.play[ti] = name;
  if (sec.fill) sec.fill[ti] = null;
  if (sec.clip) sec.clip[ti] = null;
  const was = songOffs();
  song.song.splice(si + 1, 0, sec);
  remapTakes(was, k => (k > si ? k + 1 : k));
  if (loopSec !== null && loopSec > si) setLoopSec(loopSec + 1);
  remapEngineSections(k => (k > si ? k + 1 : k));
  x.saved = name;
  setSongSel(setEdSec(si + 1));
  changed(); renderSong(); renderTracks();
  toast(`New section "${sec.name}" after ${secName(si)}: ${bars} bar${bars === 1 ? '' : 's'}, ${t.name} plays take ${x.n} (pattern ${name}) and the other tracks play what they play in ${secName(si)}.${x.to - x.from > PATTERN_CAP ? ' The take is longer than 16 bars, so the section has its first 16.' : ''}`, 'ok');
}
function deleteTakes(ti, ids) {
  const t = song.tracks[ti];
  if (!t?.takes) return;
  t.takes = t.takes.filter(x => !ids.includes(x.id));
  if (!t.takes.length) delete t.takes;
  takeSel.ids.clear();
  syncTrial();
  changed();
  renderSong();
}
// Save as pattern: each take becomes a pattern of its own on the track (as long as the take, up to 16
// bars), put nowhere yet: it's in the editor's Plays menu for any box. The take remembers it (→ E).
function saveTakes(ti, ids) {
  const t = song.tracks[ti], made = [];
  for (const id of ids) {
    const x = takeOf(ti, id), loop = x && TK.takeAsLoop(x, M.MAX_STEPS * M.RATES['1/16']);
    if (!loop) continue;
    const name = LP.freePattern(song, ti);
    if (!name) { toast(`${t.name} has ${M.MAX_PATTERNS} patterns already.`, 'err'); break; }
    t.patterns[name] = LP.stepsFromLoops([loop], t.rate);
    markPlayed(t, name);
    x.saved = name;
    made.push(name);
  }
  if (!made.length) return;
  LP.deriveTrack(t);
  takeSel.ids.clear();
  changed();
  renderTracks();
  renderSong();
  toast(`Saved as pattern${made.length > 1 ? 's' : ''} ${made.join(', ')} on ${t.name}. Pick ${made.length > 1 ? 'one' : 'it'} from Plays in the editor to use it in a section.`, 'ok');
}
// The sections a take covers, for the menu: "Verse", "Verse and Chorus", or "bars 5–9".
function takeWhere(x) {
  const o = songOffs(), names = song.song.map((_, si) => si).filter(si => x.from < o[si + 1] && x.to > o[si]).map(secName);
  return names.length === 1 ? names[0] : names.length === 2 ? names.join(' and ') : `bars ${songBarPos(x.from)}–${songBarPos(x.to)}`;
}
const takeSel = { ti: null, ids: new Set() }; // takes chosen with ⇧-click
export const secName = si => song.song[si]?.name || `Section ${si + 1}`;
// The take lanes under a track on the timeline (the armed track always has the row): each take where
// it was played, passes over the same bars stacked; the pass being played as a red lane.
const LANE = 19;
export function takesRowHTML(ti, bw) {
  const t = song.tracks[ti];
  if (!t || t.mode !== 'steps') return '';
  const list = t.takes || [], live = taking?.ti === ti && taking.notes.length;
  if (!list.length && !live && armed !== ti) return '';
  const label = `<div class="tl-label tl-takes-label" title="Takes: what you played over ${esc(t.name)} with ● Rec on"><span class="dot" style="background:${COLORS[ti]}"></span>Takes</div>`;
  if (!list.length && !live) return `${label}<div class="tl-takes-hint hint" style="grid-column:2 / -1">Turn on ● Rec and press Play: what you play becomes a take here, one each time the loop comes round.</div>`;
  const px = tk => tickPx(tk, bw) - TL_LABEL, lanes = TK.takeLanes(list);
  let rows = list.length ? Math.max(...lanes) + 1 : 0;
  const items = list.map((x, i) => {
    const end = Math.min(x.to, songOffs().at(-1)), l = px(x.from), w = Math.max(8, px(end) - l), on = trying?.ti === ti && trying.id === x.id;
    // A long take: a faint line each time the section came round.
    const lines = x.long ? (() => { const pw = px(x.at + x.long) - px(x.at), o = ((x.from - x.at) % x.long + x.long) % x.long; return `;--pw:${pw}px;--po:${-(o / x.long) * pw}px`; })() : '';
    const chosen = takeSel.ti === ti && takeSel.ids.has(x.id), saved = x.saved && t.patterns[x.saved] ? x.saved : null;
    return `<button class="tl-take${on ? ' on' : ''}${chosen ? ' chosen' : ''}${x.long ? ' long' : ''}" data-take="try" data-ti="${ti}" data-id="${esc(x.id)}" style="left:${l}px;width:${w}px;top:${lanes[i] * LANE}px${lines}"
      title="Take ${x.n}${x.long ? `, a long take from the Jam view (${Math.round((x.to - x.from) / M.barTicks(song.meter))} bars)${x.to > end ? ', running past the song\'s end' : ''}` : ''}${saved ? `, saved as pattern ${saved}` : ''}. ${x.long ? 'Right-click to crop it, cut it into passes or make a section from it' : `${on ? 'Click to stop trying it' : 'Click to try it'}; ⇧-click to choose several; right-click for more`}"><b>${x.n}${saved ? ` → ${saved}` : ''}</b>${takeNotesSVG(x.notes, x.to - x.from)}<i class="tl-take-end l" data-end="from" title="Drag to crop the take"></i><i class="tl-take-end r" data-end="to" title="Drag to crop the take"></i></button>`;
  });
  if (live) {
    const pass = Math.max(...taking.passes.keys()), e = taking.passes.get(pass), h = heardTick();
    const ns = taking.notes.filter(p => p.pass === pass);
    if (e && ns.length) {
      const from = Math.floor(e.start / beatUnit()) * beatUnit(), end = Math.max(e.end, ...ns.map(p => p.pos)) + 1, l = px(from);
      items.push(`<div class="tl-take live" style="left:${l}px;width:${Math.max(8, px(end) - l)}px;top:${rows * LANE}px" title="Being recorded: kept as a take when the loop comes round or you stop"><b>●</b>${takeNotesSVG(ns.map(p => ({ t: p.pos - from, len: (p.off ?? h) - p.tick, note: p.note })), Math.max(1, end - from))}</div>`);
      rows++;
    }
  }
  return `${label}<div class="tl-takes" style="grid-column:2 / -1;height:${rows * LANE}px;--c:${COLORS[ti]}">${items.join('')}</div>`;
}
function takeNotesSVG(notes, len) {
  if (!notes.length) return '';
  const ps = notes.map(n => n.note);
  let lo = Math.min(...ps), hi = Math.max(...ps);
  if (hi - lo < 12) { const m = (lo + hi) / 2; lo = m - 6; hi = m + 6; }
  const r = v => Math.round(v * 10) / 10;
  return `<svg viewBox="0 0 ${len} 100" preserveAspectRatio="none" aria-hidden="true">${notes.map(n => { const x = Math.max(0, n.t); return `<rect x="${r(x)}" y="${r(6 + (hi - n.note) / (hi - lo) * 70)}" width="${r(Math.max(len / 200, Math.min(n.len, len - x)))}" height="18"/>`; }).join('')}</svg>`;
}

// ---- ● Rec: while playing, the armed track's notes become takes (above); knob turns go into the
// playing pattern's controller lanes (onCC).
export const rec = { on: false, pushed: false };

export function setRec(on) {
  if (!on) { endTaking(); endJamTake(); }
  rec.on = on;
  rec.pushed = false;
  $('#rec').classList.toggle('rec-on', on);
  postTransport();
  const t = song.tracks[sel.t];
  if (on && jv?.on) toast(t.mode === 'steps' ? `● Rec: what you play on ${t.name} is kept as one long take until you stop. Return still makes loops.` : 'Takes are recorded on Steps tracks.');
  else if (on && armed === null && t.mode === 'steps') {
    // Rec picks the selected track when none is armed.
    setArmed(sel.t);
    renderTrack(sel.t);
    renderSong();
    toast(`Recording takes on ${t.name} (armed now). ${engine.playing ? 'Play' : 'Press Play and play'} your keyboard: each time round the loop is a take.`);
  } else if (on && t.mode === 'pool' && armed === null) toast('Takes are recorded on Steps tracks. On a note-pool track, the keys you hold set the pool.');
  else if (on && !keysIn()) toast('Choose your keyboard under Setup (top bar) to record.');
  else if (on && !engine.playing) toast(`Rec is on: press Play and play your keyboard to record takes on ${song.tracks[armed]?.name || t.name}.`);
}

// Without latch, the selected pool track plays only the keys being held.
export function poolNotes(ti) {
  const t = song.tracks[ti];
  return !t.pool.latch && ti === sel.t ? held : t.pool.notes;
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initRecord() {
  setInterval(takeTick, 50);

  setInterval(() => { if (jamTaking && (!jamTakeOn() || jamTaking.ti !== sel.t)) endJamTake(); }, 200);

  document.addEventListener('contextmenu', e => {
    const b = e.target.closest('.tl-take[data-id]');
    if (!b) return;
    const ti = +b.dataset.ti, id = b.dataset.id, t = song.tracks[ti], x = takeOf(ti, id);
    if (!x) return;
    // Several chosen (⇧-click): what can be done to all of them at once.
    if (takeSel.ti === ti && takeSel.ids.has(id) && takeSel.ids.size > 1) {
      const ids = [...takeSel.ids];
      ctxMenu(e, `${ids.length} takes`, [
        { label: 'Save as patterns', run: () => saveTakes(ti, ids) },
        { label: 'Delete', run: () => deleteTakes(ti, ids) },
      ]);
      return;
    }
    const on = trying?.ti === ti && trying.id === id, same = t.takes.filter(k => k.from === x.from && k.to === x.to && !(k.saved && t.patterns[k.saved]));
    const every = takeEverywhere(ti, x), uses = every ? M.patternUses(song, ti, every.name).sections.length : 0, where = takeWhere(x);
    const tl = b.closest('.timeline'), bw = parseFloat(tl?.style.getPropertyValue('--bw')) || 40, cut = tl ? tickAtX(e.clientX, tl, bw, e.altKey) : null;
    if (x.long) {
      ctxMenu(e, `Take ${x.n}`, [
        { label: 'Make a section from it', run: () => sectionFromTake(ti, id) },
        { label: 'Cut into passes', run: () => cutIntoPasses(ti, id) },
        x.saved && t.patterns[x.saved] ? { label: `Saved as pattern ${x.saved}`, disabled: true } : { label: 'Save as pattern', run: () => saveTakes(ti, [id]) },
        '-',
        cut > x.from && cut < x.to && { label: `Split at bar ${songBarPos(cut)}`, run: () => splitTakeAt(ti, id, cut) },
        { label: 'Delete', run: () => deleteTakes(ti, [id]) },
      ]);
      return;
    }
    ctxMenu(e, `Take ${x.n}`, [
      { label: on ? 'Stop trying' : 'Try', run: () => toggleTry(ti, id) },
      '-',
      { label: `Use in ${where}`, run: () => useTake(ti, id, 'here') },
      uses > 1 && { label: `Use everywhere ${every.name} plays (${uses} sections)`, run: () => useTake(ti, id, 'everywhere') },
      { label: `Add to ${where}`, run: () => useTake(ti, id, 'add') },
      takeUses.get(id)?.ti === ti && { label: 'Put back what was there', run: () => putBack(ti, id) },
      '-',
      x.saved && t.patterns[x.saved] ? { label: `Saved as pattern ${x.saved}`, disabled: true } : { label: 'Save as pattern', run: () => saveTakes(ti, [id]) },
      same.length > 1 && { label: `Save all ${same.length} as patterns`, run: () => saveTakes(ti, same.map(k => k.id)) },
      '-',
      cut > x.from && cut < x.to && { label: `Split at bar ${songBarPos(cut)}`, run: () => splitTakeAt(ti, id, cut) },
      { label: 'Loop these bars', run: () => setRegion({ from: x.from, to: x.to }, { say: true }) },
      { label: 'Delete', run: () => deleteTakes(ti, [id]) },
    ]);
  });
  // Cropping: drag either end of a lane (snaps like the ruler: the Snap menu, ⌥ = beats).
  document.addEventListener('pointerdown', e => {
    const h = e.target.closest('.tl-take-end'), b = h?.closest('.tl-take[data-id]');
    if (!b || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ti = +b.dataset.ti, id = b.dataset.id, x = takeOf(ti, id), tl = b.closest('.timeline');
    if (!x || !tl) return;
    const bw = parseFloat(tl.style.getPropertyValue('--bw')) || 40, end = h.dataset.end;
    let from = x.from, to = x.to;
    const move = ev => {
      const tk = tickAtX(ev.clientX, tl, bw, ev.altKey);
      if (end === 'from') from = Math.min(tk, x.to - 24); else to = Math.max(tk, x.from + 24);
      const l = tickPx(from, bw) - TL_LABEL;
      b.style.left = `${l}px`;
      b.style.width = `${Math.max(8, tickPx(to, bw) - TL_LABEL - l)}px`;
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      b.dataset.cropped = '1'; // the click that follows isn't a Try
      setTimeout(() => cropTakeTo(ti, id, from, to));
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-take="try"]');
    if (!b || e.target.closest('.tl-take-end') || b.dataset.cropped) return;
    const ti = +b.dataset.ti, id = b.dataset.id;
    if (e.shiftKey) {
      if (takeSel.ti !== ti) { takeSel.ti = ti; takeSel.ids.clear(); }
      if (!takeSel.ids.delete(id)) takeSel.ids.add(id);
      renderSong();
      return;
    }
    if (takeSel.ids.size) { takeSel.ids.clear(); }
    if (takeOf(ti, id)?.long) { toast('A long take from the Jam view: right-click it to cut it into passes or make a section from it.'); return; }
    toggleTry(ti, id);
  });
}

// For the other parts of the page, which change these.
export function setTrying(v) { return (trying = v); }
