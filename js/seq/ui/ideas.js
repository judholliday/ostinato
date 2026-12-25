// Patterns to audition before keeping: ideas (🎲, breeding), the pattern library and AI patterns.
import { icon } from '../../core/icons.js';
import * as M from '../model.js';
import * as synth from '../testsynth.js';
import { randomIdea } from '../generate.js';
import { styleById, STYLES } from '../styles.js';
import { mutate, cross } from '../breed.js';
import * as C from '../capture.js';
import * as CH from '../chords.js';
import { keepLanes, guessClipRole, patternMeter } from '../putclip.js';
import { STOCK } from '../stock.js';
import { openPicker } from '../../core/picker.js';
import { storage, placeOf } from '../../core/storage.js';
import { STATIC } from '../../core/mode.js';
import { changed, song, views } from '../ui.js';
import { esc, toast } from './common.js';
import { isDrums, viewPattern } from './editor.js';
import { soundChannel } from './sounds.js';
import { options, renderSong, renderTrack, renderTracks } from './timeline.js';

// ---------------------------------------------------------------------------------------------
// Ideas: patterns offered by 🎲, the AI or the library, to audition before keeping.
//
// Each track has one list. Adding to it plays the new idea at once; clicking a number swaps ideas
// (each swap is an undo step); Original puts back what was there before the first idea; Keep
// clears the list and leaves the pattern as it is; Put in copies the idea to another pattern.

const MAX_IDEAS = 12;
export const newIdeas = () => ({ list: [], applied: -1, before: null, target: '' });

// `names`: the patterns these ideas fill. Ideas for the same patterns are added to the list;
// ideas for different ones start a new list.
function addIdeas(ti, names, fresh) {
  const t = song.tracks[ti], id = views[ti].ideas;
  const target = `${names.join()}|${t.mode}`;
  if (id.target === target && id.list.length) {
    const all = [...id.list, ...fresh], drop = Math.max(0, all.length - MAX_IDEAS);
    id.list = all.slice(drop);
    id.applied = id.applied >= drop ? id.applied - drop : -1;
  } else {
    id.list = fresh;
    id.before = { patterns: Object.fromEntries(names.map(n => [n, M.copyPattern(t.patterns[n])])), pool: [...t.pool.notes], rate: t.rate };
    id.applied = -1;
  }
  id.target = target;
  applyIdea(ti, id.list.length - fresh.length);
}

export function applyIdea(ti, k) {
  const t = song.tracks[ti], v = views[ti], o = v.ideas.list[k];
  if (!o) return;
  // Lanes, fit and lane lengths come from the pattern as it was before the ideas, not from the idea heard last.
  for (const [name, p] of Object.entries(o.patterns)) t.patterns[name] = keepLanes(v.ideas.before?.patterns[name] || t.patterns[name], M.copyPattern(p));
  if (o.pool?.length && t.mode === 'pool') t.pool.notes = [...o.pool];
  t.rate = o.rate || v.ideas.before.rate;
  const names = Object.keys(o.patterns);
  if (names.length === 1 && v.pat !== names[0]) { v.pat = names[0]; v.page = 0; }
  v.ideas.applied = k;
  changed();
  renderTrack(ti);
}

export function originalIdea(ti) {
  const t = song.tracks[ti], id = views[ti].ideas;
  if (!id.before || id.applied < 0) return;
  for (const [name, p] of Object.entries(id.before.patterns)) t.patterns[name] = M.copyPattern(p);
  t.pool.notes = [...id.before.pool];
  t.rate = id.before.rate;
  id.applied = -1;
  changed();
  renderTrack(ti);
}

export function keepIdea(ti) {
  views[ti].ideas = newIdeas();
  renderTrack(ti);
}

// Copies the chosen idea into another pattern of this track (so several ideas can be kept).
export function putIdea(ti, dest) {
  const t = song.tracks[ti], id = views[ti].ideas, o = id.list[id.applied];
  const src = o && Object.values(o.patterns);
  if (!src || src.length !== 1) return;
  if (dest === '__new') { dest = M.addPattern(t, { copy: src[0] }); if (!dest) return; renderSong(); }
  else t.patterns[dest] = M.copyPattern(src[0]);
  changed();
  renderTrack(ti);
  toast(`Idea ${id.applied + 1} copied to pattern ${dest}. Pick another idea for this pattern, or Keep.`, 'ok');
}

// 🧬: a variation of the pattern on screen, added as an idea (so Original and the other ideas stay).
function isDrumTrack(ti) { return isDrums(song.tracks[ti]); }
export function mutateIdea(ti) {
  const t = song.tracks[ti], v = views[ti], name = v.pat, id = v.ideas;
  const from = id.target === `${name}|${t.mode}` && id.applied >= 0 ? `idea ${id.applied + 1}` : 'the pattern';
  const out = mutate(t.patterns[name], { drums: isDrumTrack(ti), scale: song.scale, amount: 0.18 });
  synth.wake();
  addIdeas(ti, [name], [{ summary: `🧬 From ${from}: ${out.what}.`, patterns: { [name]: out.pattern }, pool: null }]);
}
// ⚭: a child of the pattern on screen and another idea (k = -1: the original).
export function crossIdea(ti, k) {
  const t = song.tracks[ti], v = views[ti], name = v.pat, id = v.ideas;
  const other = k < 0 ? id.before?.patterns[name] : id.list[k]?.patterns[name];
  if (!other) return;
  const out = cross(t.patterns[name], other, { drums: isDrumTrack(ti) });
  synth.wake();
  addIdeas(ti, [name], [{ summary: `⚭ Idea ${id.applied + 1} × ${k < 0 ? 'the original' : `idea ${k + 1}`}: ${out.what}.`, patterns: { [name]: out.pattern }, pool: null }]);
}

// 🎲: an instant random idea for the pattern on screen (no AI), using the AI panel's role,
// density and register.
export function rollDice(ti) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  const role = ai.role === 'auto' ? M.roleOf(t) : ai.role;
  const idea = randomIdea({ role, length: viewPattern(ti).length, scale: song.scale, density: ai.density,
    register: ai.register, pool: t.mode === 'pool', style: ai.style, avoid: v.lastRhythm });
  v.lastRhythm = idea.rhythm; // the next roll won't repeat this rhythm
  synth.wake();
  addIdeas(ti, [v.pat], [{ summary: idea.summary, patterns: { [v.pat]: idea.pattern }, pool: null }]);
}

export function ideasHTML(ti) {
  const v = views[ti], id = v.ideas;
  const names = id.target.split('|')[0].split(',');
  const single = names.length === 1;
  const cur = id.list[id.applied];
  return `<div class="ideas">
    <div class="ai-row">
      <span class="field">Ideas for ${single ? `pattern ${names[0]}` : `patterns ${names.join('–')}`}</span>
      <span class="picks">
        <button class="ai-pick${id.applied < 0 ? ' on' : ''}" data-act="idea-original" title="The pattern from before the first idea">Original</button>
        ${id.list.map((o, k) => `<button class="ai-pick${id.applied === k ? ' on' : ''}${o.summary.startsWith('🎲') ? ' dice' : ''}" data-act="idea-pick" data-k="${k}"
          title="${esc(o.summary)}">${k + 1}</button>`).join('')}
      </span>
      <span class="spacer"></span>
      ${single ? `<button class="ghost small" data-act="mutate" title="A variation of what you're hearing: a few hits or notes changed. Pick the ones you like and mutate again.">${icon('mutate')} Mutate</button>
        <label class="field" title="A child of what you're hearing and another idea: ${song.tracks[ti] && isDrumTrack(ti) ? 'each drum from one or the other' : 'half bars from each'}">${icon('cross')} Cross with
        <select data-act="idea-cross"><option value="">…</option>${id.applied >= 0 ? '<option value="-1">Original</option>' : ''}${id.list.map((o, k) => (k === id.applied ? '' : `<option value="${k}">Idea ${k + 1}</option>`)).join('')}</select></label>` : ''}
      ${single ? `<label class="field" title="Copy the idea you're hearing into another pattern of this track">Put in
        <select data-act="idea-put" ${cur ? '' : 'disabled'}><option value="">…</option>${M.patternNames(song.tracks[ti]).filter(p => p !== names[0]).map(p => `<option>${p}</option>`).join('')}${M.patternNames(song.tracks[ti]).length < M.MAX_PATTERNS ? '<option value="__new">+ New pattern</option>' : ''}</select></label>` : ''}
      <button class="accent small" data-act="idea-keep" title="Keep what's in the pattern now and clear this list">✓ Keep</button>
    </div>
    <div class="ai-summary">${cur ? `<b>Idea ${id.applied + 1}:</b> ${esc(cur.summary)}` : 'Hearing the original pattern. Click a number to hear an idea.'}</div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------
// Library: stock patterns (js/seq/stock.js), the user's saved ones (data/my-patterns/ via serve.py)
// and Capture's clips (data/clips/), quantized to the track's step rate when used.

let myPatterns = [], clipItems = [];
export async function loadClips() {
  try {
    clipItems = (await storage.list('clips')).filter(c => c.notes?.length).map(c => {
      const pattern = C.takeToPattern(c.notes, M.RATES['1/16'], { meter: c.meter || '4/4' });
      return { ...pattern, id: `clip:${c.file}`, file: c.file, name: c.name, source: 'clip', role: guessClipRole(c.notes), mode: 'steps',
        tags: [c.sound?.name ? `played on ${c.sound.name}` : 'clip'], key: null, bpm: c.bpm, rate: '1/16', clip: c };
    });
  } catch { clipItems = []; }
}
export async function loadMine() {
  try {
    myPatterns = (await storage.list('patterns')).map(p => ({
      ...p, ...M.cleanPattern(p), role: M.ROLES[p.role] ? p.role : 'lead', tags: Array.isArray(p.tags) ? p.tags : [],
      key: p.key && M.SCALES[p.key.type] ? p.key : null, rate: M.RATES[p.rate] ? p.rate : '1/16', mode: p.mode === 'pool' ? 'pool' : 'steps',
    }));
  } catch { myPatterns = []; }
}

// The pattern library is the picker (core/picker.js) over patterns and clips. A pick goes into the
// ideas of the pattern on screen, so Original goes back; the picker stays open to try others.
const libPattern = e => (e.kind === 'clip' ? clipItems.find(c => c.file === e.file)
  : e.source === 'mine' ? myPatterns.find(p => p.file === e.file) : STOCK.find(p => p.name === e.name));
export function openPatternLibrary(ti, anchor) {
  const t = song.tracks[ti], v = views[ti], pool = t.mode === 'pool';
  openPicker({
    anchor, title: `Patterns for ${t.name}, into pattern ${v.pat}`, kinds: pool ? ['pattern'] : ['pattern', 'clip'], noun: 'patterns', wide: true,
    // A note-pool track takes rhythms; a steps track everything else, and clips with notes.
    where: e => { const p = libPattern(e); return !!p && (pool ? p.mode === 'pool' : p.mode !== 'pool'); },
    side: pool ? 'all' : `type:${M.roleOf(t)}`, typeLabel: 'Roles', typeName: r => M.ROLES[r] || r,
    rowNote: e => { const p = libPattern(e); if (!p) return ''; return [e.kind === 'clip' ? (p.clip.sound?.name ? `played on ${p.clip.sound.name}` : '') : p.tags.join(', '),
      `${p.length} steps`, p.key ? M.scaleLabel(p.key) : '', p.bpm ? `~${p.bpm} BPM` : ''].filter(Boolean).join(' · '); },
    rowExtra: e => { const p = libPattern(e); return p ? miniHTML(p) : ''; },
    rowActions: e => (e.kind === 'pattern' && e.source === 'mine' ? [{ act: 'del', label: '🗑', title: 'Remove from your library' }] : []),
    onRowAction: (act, e) => { if (act === 'del') deleteMine(e.file); },
    onPick: e => { const p = libPattern(e); if (p) useLibrary(ti, p.id); },
    foot: () => `<span class="hint">Each click tries it in pattern ${v.pat} (it joins the ideas, so Original goes back). Notes are moved to the song's key${song.scale ? ` (${M.scaleLabel(song.scale)})` : ''}; clips play as recorded. ★ in the track header saves a pattern here.</span>`,
  });
}

// A thin strip showing where the notes are: dark where one starts, light where it's held.
function miniHTML(p) {
  const cover = M.coverMap(p);
  return `<span class="mini" style="grid-template-columns:repeat(${p.length}, 1fr)">${cover.map((c, i) =>
    `<i class="${c === i ? 'on' : c >= 0 ? 'held' : ''}"></i>`).join('')}</span>`;
}

// Puts a library pattern into the ideas list, moved to the song's key.
export function useLibrary(ti, id) {
  const p = [...clipItems, ...myPatterns, ...STOCK].find(x => x.id === id);
  if (!p) return;
  const t = song.tracks[ti], v = views[ti];
  if (p.source === 'clip') {
    // Quantized at the track's own step rate; the notes stay as played.
    const pattern = C.takeToPattern(p.clip.notes, M.RATES[t.rate], { meter: patternMeter(song, ti, v.pat) }); // bars as the song counts them
    synth.wake();
    addIdeas(ti, [v.pat], [{ summary: `🎞 ${p.name} (clip, ${p.clip.bpm} BPM)`, patterns: { [v.pat]: pattern }, pool: null, rate: t.rate }]);
    return;
  }
  const pattern = M.copyPattern(p);
  let note = '';
  if (p.key && song.scale && p.role !== 'drums') {
    const shift = ((song.scale.root - p.key.root) % 12 + 18) % 12 - 6; // nearest way up or down
    const snap = song.scale.type !== p.key.type;
    for (const s of pattern.steps) {
      M.mapNotes(s, n => { const m = Math.max(0, Math.min(127, n + shift)); return snap ? M.snapToScale(m, song.scale) : m; });
    }
    if (shift || snap) note = ` (moved from ${M.scaleLabel(p.key)} to ${M.scaleLabel(song.scale)})`;
  }
  // A rhythm on a steps track gets the track's last-used note so it isn't silent.
  if (t.mode === 'steps' && p.mode === 'pool') pattern.steps.forEach(s => { s.notes = [v.lastNote]; });
  synth.wake();
  addIdeas(ti, [v.pat], [{ summary: `📚 ${p.name}${note}`, patterns: { [v.pat]: pattern }, pool: p.pool || null, rate: p.rate }]);
}

export async function starPattern(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  const steps = pat.steps.filter(s => s.i < pat.length);
  if (!steps.length) { toast('This pattern is empty.'); return; }
  const name = (prompt('Save this pattern to your library as:', `${t.name} ${v.pat}`) || '').trim();
  if (!name) return;
  const role = v.ai.role === 'auto' ? M.roleOf(t) : v.ai.role;
  const pattern = { name, role, tags: [song.name].filter(n => n && n !== 'Untitled'), bpm: song.bpm, rate: t.rate, mode: t.mode,
    key: role === 'drums' ? null : song.scale, length: pat.length, steps, ...(t.mode === 'pool' ? { pool: t.pool.notes } : {}),
    ...(pat.beats ? { beats: pat.beats } : {}), ...(pat.laneLen ? { laneLen: pat.laneLen } : {}) };
  try {
    const file = await storage.save('patterns', pattern);
    toast(`★ Saved to your library (${placeOf('patterns', file)})`, 'ok');
    soundChannel?.postMessage({ type: 'patterns-changed' });
    await loadMine();
  } catch (err) {
    toast(`Couldn't save: ${err.message}`, 'err');
  }
}

export async function deleteMine(file) {
  const p = myPatterns.find(x => x.file === file);
  if (!p || !confirm(`Remove "${p.name}" from your library?${STATIC ? '' : ' (It\'s moved to data/my-patterns/deleted/.)'}`)) return;
  try { await storage.remove('patterns', file); } catch (err) { toast(`Couldn't remove: ${err.message}`, 'err'); }
  soundChannel?.postMessage({ type: 'patterns-changed' });
  await loadMine();
}

// ---------------------------------------------------------------------------------------------
// AI patterns: Claude writes patterns for one track (serve.py /api/pattern)

export let aiAvailable = false, aiProblem = 'Checking the AI provider…';
export function checkAiStatus() {
  if (STATIC) { aiProblem = 'The AI isn\'t available in the travel version: it needs the editor\'s server at home.'; return; }
  fetch('api/status').then(r => r.json()).then(j => {
    aiAvailable = !!j.ai;
    aiProblem = j.ai ? '' : `${j.problem} (AI settings are in the microKORG XL editor's AI Designer tab.)`;
    renderTracks();
  }).catch(() => { aiProblem = 'The editor’s server isn’t running.'; });
}

export function newAi() {
  return { open: false, message: '', role: 'auto', density: 'medium', register: 'auto', style: 'any', from: 'new', scope: 'one',
    fit: true, n: 2, busy: false, started: 0, error: '', ctrl: null };
}

const AI_EXAMPLES = {
  bass: 'rolling acid bassline', lead: 'catchy 80s synth riff', chords: 'house piano stabs',
  pad: 'slow, dark pad progression', arp: 'driving trance arpeggio', drums: 'four-on-the-floor with offbeat hats',
};

// What the AI sees of a track: its settings and (when asked) its steps.
function trackForAi(t, names, withSteps) {
  return {
    name: t.name, role: M.ROLES[M.roleOf(t)], mode: t.mode === 'pool' ? 'note pool' : 'steps', rate: t.rate,
    sound: t.out === M.COMPUTER ? `computer test sound (${t.voice})` : t.out,
    ...(t.mode === 'pool' ? { pool: t.pool.notes, poolOrder: t.pool.order } : {}),
    patterns: Object.fromEntries(names.map(n => {
      const p = t.patterns[n], shape = { length: p.length, ...(p.beats ? { fittedIntoBeats: p.beats } : {}),
        ...(p.laneLen ? { drumsLoopingOnTheirOwnLength: p.laneLen } : {}) };
      return [n, withSteps ? { ...shape, steps: p.steps.filter(s => s.i < p.length) } : shape];
    })),
  };
}

// The chord track as the AI sees it (tools/pattern_prompt.md says what to do with each).
function chordsForAi(t) {
  const bars = CH.parseProgression(song.chords).bars.length, follows = t.follow && song.chords;
  const ref = CH.referenceRoot(song, song.chords), minor = song.scale && ['minor', 'dorian', 'phrygian', 'harmonic minor', 'minor pentatonic', 'blues'].includes(song.scale.type);
  return {
    progression: song.chords, bars,
    track: !follows ? 'plays as written' : t.mode === 'pool' ? 'plays the chords (its pool notes only set the register)' : t.follow === 'fit' ? 'fits to the chords' : 'moves with the chords',
    ...(follows && t.follow === 'move' && t.mode !== 'pool' ? { writeOver: song.scale ? `${M.NOTE_NAMES[ref]}${minor ? 'm' : ''}` : CH.parseProgression(song.chords).bars.flat().find(Boolean)?.name } : {}),
  };
}

// `surprise`: the AI panel's 🎲. Three varied ideas for the pattern on screen, ignoring the
// description, for when there's no particular idea in mind.
export async function generate(ti, { surprise = false } = {}) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  if (ai.busy) return;
  ai.open = true;
  const names = surprise || ai.scope !== 'all' ? [v.pat] : [...M.PATTERNS];
  const from = surprise ? 'new' : ai.from, n = surprise ? 3 : ai.n;
  const listed = v.ideas.target === `${names.join()}|${t.mode}` ? v.ideas.list : [];
  const role = ai.role === 'auto' ? M.roleOf(t) : ai.role;
  const many = names.length > 1;
  const task = [
    from === 'vary' ? `Vary the current pattern${many ? 's' : ''} (shown in the context), keeping ${many ? 'their' : 'its'} identity.`
      : `Write new pattern${many ? 's' : ''} for the track "${t.name}".`,
    `Role: ${M.ROLES[role]}.`, `Density: ${ai.density}.`, `Register: ${ai.register}.`,
    role === 'drums' ? styleTask(ai.style, surprise) : '',
    t.mode === 'pool' ? 'This is a note-pool track: steps set only the rhythm (notes: []); also return the pool notes.' : '',
    many ? 'Fill all four: A main groove, B a variation of A, C a fill or build back to A, D a breakdown.' : '',
    ai.fit && song.tracks.length > 1 ? 'Fit with the other tracks shown.' : '',
    surprise ? 'These are quick ideas to audition: make the options clearly different from each other (rhythmic feel, contour, register or style) while still suiting the role.' : '',
    listed.length ? `Already suggested (do something different from these): ${listed.map(o => o.summary).join(' | ')}` : '',
  ].filter(Boolean).join(' ');
  const context = {
    bpm: song.bpm, swing: `${song.swing}%`,
    scale: song.scale ? M.scaleLabel(song.scale) : 'none set: choose a key that suits',
    timeSignature: song.meter, ...(M.stepsPerBar(song.meter, M.RATES[t.rate]) ? { stepsPerBar: M.stepsPerBar(song.meter, M.RATES[t.rate]) } : {}),
    track: trackForAi(t, names, from === 'vary'),
    ...(song.chords && role !== 'drums' ? { chords: chordsForAi(t) } : {}),
    ...(ai.fit ? { otherTracks: song.tracks.flatMap((o, oi) => oi === ti ? [] : [trackForAi(o, [views[oi].pat], true)]) } : {}),
  };
  Object.assign(ai, { busy: true, error: '', started: performance.now(), ctrl: new AbortController() });
  renderTrack(ti);
  const tick = setInterval(() => {
    const el = document.querySelector(`#trk-${ti} .ai-status`);
    if (el) el.textContent = `Writing… ${Math.round((performance.now() - ai.started) / 1000)}s`;
  }, 500);
  try {
    const r = await fetch('api/pattern', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ai.ctrl.signal,
      body: JSON.stringify({ message: surprise ? '' : ai.message, task, context, patterns: names, options: n, pool: t.mode === 'pool' }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    let out = null, buf = '';
    const reader = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'error') throw new Error(ev.text);
        if (ev.type === 'result') out = ev.output;
      }
    }
    if (!out?.options?.length) throw new Error('No pattern came back.');
    // Each option is checked with the same rules as a loaded song, and must fit the pattern lengths.
    addIdeas(ti, names, out.options.map(o => ({
      summary: `✨ ${String(o.summary || '').slice(0, 300)}`,
      patterns: Object.fromEntries((o.patterns || []).filter(p => names.includes(p.name)).map(p => {
        const length = t.patterns[p.name].length;
        // Per-drum velocities come back as `vels` beside `notes`.
        const steps = (Array.isArray(p.steps) ? p.steps : []).map(x => (Array.isArray(x?.vels) && Array.isArray(x.notes)
          ? { ...x, nv: Object.fromEntries(x.notes.map((n, k) => [n, x.vels[k]]).filter(([, vv]) => vv)) } : x));
        return [p.name, M.cleanPattern({ steps }, { length, onlyBelow: length })];
      })),
      pool: Array.isArray(o.pool) ? o.pool.filter(n => Number.isInteger(n) && n >= 0 && n <= 127).slice(0, 8) : null,
    })));
  } catch (err) {
    if (err.name !== 'AbortError') ai.error = err.message;
  } finally {
    clearInterval(tick);
    Object.assign(ai, { busy: false, ctrl: null });
    renderTrack(ti);
  }
}

// What the AI is told about the drum style chosen in the panel.
function styleTask(id, surprise) {
  const st = styleById(id);
  if (st) return `Style: ${st.name}, in the spirit of ${st.like} (don't copy any record): ${st.about}${st.meter ? ` Meter ${st.meter}.` : ''}`;
  if (id === 'any') return `Style: unconventional rather than stock rock or house: draw on IDM, trip-hop, krautrock, post-rock, footwork, broken beat, Afrobeat or odd meters${surprise ? ', a different one per option' : ''}. Say which in the summary.`;
  return '';
}
const STYLE_OPTIONS = [['any', 'Any unusual style'], ['', 'Basic (rock, house, boom-bap)'], ...STYLES.map(st => [st.id, `${st.name}${st.meter ? ` (${st.meter})` : ''}`])];

export function aiHTML(ti) {
  const t = song.tracks[ti], v = views[ti], ai = v.ai;
  const auto = M.roleOf(t), role = ai.role === 'auto' ? auto : ai.role;
  const seg = (key, list) => `<span class="seg-btn">${list.map(([val, label]) =>
    `<button data-act="ai-set" data-key="${key}" data-val="${val}" class="${ai[key] === val ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const off = aiAvailable ? '' : `disabled title="${esc(aiProblem)}"`;
  return `<div class="ai-panel">
    <div class="ai-row">
      <span class="ai-mark">${icon('ai')} AI</span>
      <input class="ai-msg" data-act="ai-msg" value="${esc(ai.message)}" maxlength="400" spellcheck="true"
        placeholder="Describe it, e.g. “${AI_EXAMPLES[role]}”" ${ai.busy ? 'disabled' : ''}>
      ${ai.busy
        ? `<span class="hint ai-status">Writing…</span><button class="ghost" data-act="ai-cancel">Cancel</button>`
        : `<button class="accent" data-act="ai-go" ${off}>Generate</button>
           <button data-act="ai-surprise" ${off || 'title="No idea in mind? Three varied AI ideas for this pattern, ignoring the description"'}>${icon('generate')} Surprise me</button>`}
      <button class="ghost small x" data-act="ai" title="Close">✕</button>
    </div>
    <div class="ai-row">
      <span class="field" title="Set in the track header">For a <b>${esc(M.ROLES[auto])}</b> track</span>
      <span class="field">Density ${seg('density', [['sparse', 'Sparse'], ['medium', 'Medium'], ['busy', 'Busy']])}</span>
      ${role === 'drums' ? `<label class="field" title="${esc(styleById(ai.style) ? `${styleById(ai.style).about} In the spirit of ${styleById(ai.style).like}.` : 'The kind of beat the AI and the 🎲 button make')}">Style <select data-act="ai-style">${options(STYLE_OPTIONS, ai.style)}</select></label>`
        : `<label class="field">Register <select data-act="ai-register">${options([['auto', 'Auto'], ['low', 'Low'], ['mid', 'Mid'], ['high', 'High']], ai.register)}</select></label>`}
      <span class="field">Start from ${seg('from', [['new', 'Scratch'], ['vary', 'Current pattern']])}</span>
      <span class="field">Fill ${seg('scope', [['one', `Pattern ${v.pat}`], ['all', 'A–D']])}</span>
      <label class="field" title="Show the AI the other tracks so this one fits with them"><input type="checkbox" data-act="ai-fit" ${ai.fit ? 'checked' : ''}> Fit other tracks</label>
      <label class="field">Options <select data-act="ai-n">${options([[1, 1], [2, 2], [3, 3]], ai.n)}</select></label>
    </div>
    <div class="hint">The track's role, the density and ${role === 'drums' ? 'style' : 'register'} also shape the instant 🎲 button in the track header.</div>
    ${role === 'drums' ? `<div class="hint tip">Drums use General MIDI note numbers (36 kick, 38 snare, 42 hat…): point this track at a drum machine, usually on channel 10.</div>` : ''}
    ${!aiAvailable ? `<div class="ai-error">${esc(aiProblem)}</div>` : ''}
    ${ai.error ? `<div class="ai-error">${esc(ai.error)}</div>` : ''}
  </div>`;
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initIdeas() {
  checkAiStatus();
}
