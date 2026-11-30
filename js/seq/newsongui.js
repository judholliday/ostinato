// The New song dialog (the Sequencer's New button): choose a kind of music, which sets a usual
// line-up of tracks and sounds; change the tracks; optionally describe the song for the AI. Then
// Make it (written at once by rules, seq/starter.js), Write it with AI (serve.py /api/song, about a
// minute), I'm feeling lucky (a random genre and line-up, made at once) or an empty song.
//
//   openNewSong({ dirty(), songName(), save(), load(song), empty(), toast(text, kind), ai(), welcome? })
//     ai(): { available, problem }      load(song): opens it as a new, unsaved song
//     welcome: the first-run version (someone new): only the kinds of music, and a click makes the
//     song at once; Look around first closes it.
import * as M from './model.js';
import { synthSounds } from '../core/catalog.js';
import { COLLECTIONS } from '../lab/sounds.js';
import { openSoundPicker, closeSoundPicker, typeIcon } from '../core/soundpicker.js';
import { starterSong } from './starter.js';
import { GENRES, genreById, lineUp, soundFor, songRequest, songFromAnswer, ROLE_TYPES, roleOfType } from './newsong.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE_ICON = { drums: 'Drums', bass: 'Bass', lead: 'Lead', chords: 'Keys', pad: 'Pad', arp: 'Pluck' };
const ANY_TRACKS = ['drums', 'bass', 'chords', 'lead'];
const EXAMPLES = ['a slow, sad song with a music box and a deep bass, no drums until halfway', 'fast and nervous, lots of hi-hats, one note bass, a siren-like lead',
  'warm 70s electric piano chords over a lazy beat, a walking bass', 'something for the end credits: big strings, a simple piano tune, a slow build'];
let st = null; // { el, env, sounds, genre, rows, message, busy, started, ctrl, error, tick }

export function closeNewSong() {
  if (!st) return;
  st.ctrl?.abort();
  clearInterval(st.tick);
  closeSoundPicker();
  st.el.remove();
  st = null;
}

export async function openNewSong(env) {
  closeNewSong();
  const el = document.createElement('div');
  el.className = 'ns-back';
  document.body.append(el);
  st = { el, env, welcome: !!env.welcome, sounds: null, genre: null, rows: [], message: '', busy: false, error: '', example: EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)] };
  render();
  const entries = await synthSounds();
  if (!st || st.el !== el) return;
  st.sounds = entries.map(e => ({ name: e.name, type: e.type, patch: e.sound.patch, mine: e.mine }));
  setGenre(null);
}

const pickOpts = () => ({ sounds: st.sounds, collections: COLLECTIONS });
function setGenre(id) {
  st.genre = genreById(id);
  st.rows = lineUp(st.genre || { tracks: ANY_TRACKS, from: [] }, pickOpts());
  render();
}

// First run: what Ostinato is in a line, then the kinds of music; one click makes a song.
function renderWelcome() {
  const loading = !st.sounds;
  st.el.innerHTML = `<div class="ns ns-welcome" role="dialog" aria-label="Welcome">
    <div class="ns-head"><b>Welcome to Ostinato</b><span class="spacer"></span><button class="ghost small" data-ns="close" title="Close (Esc)">✕</button></div>
    <p class="ns-lead">Make music by playing: pick a kind of music and a song starts playing. Play along on your keyboard (or the computer's, A–K), press <b>Loop</b>, and what you played repeats. Build it up from there.</p>
    <h4>What kind of music?</h4>
    <div class="ns-genres">
      ${GENRES.map(x => `<button class="ns-genre" data-genre="${x.id}" ${loading ? 'disabled' : ''} title="${esc(x.hint)}"><b>${esc(x.name)}</b><span>${x.mood.bpm[0]}–${x.mood.bpm[1]} bpm</span></button>`).join('')}
      <button class="ns-genre" data-ns="lucky" ${loading ? 'disabled' : ''} title="Any kind of music, chosen for you"><b>Surprise me</b><span>any</span></button>
    </div>
    <div class="ns-foot"><span class="hint">${loading ? 'Loading sounds…' : 'You can change everything afterwards, or start another with New song….'}</span><span class="spacer"></span>
      <button class="ghost" data-ns="close" title="Close this and look at the Demo song">Look around first</button></div>
  </div>`;
}

function render() {
  if (st.welcome) { renderWelcome(); return; }
  const { el, env } = st, g = st.genre, ai = env.ai(), loading = !st.sounds;
  const keep = el.querySelector('#ns-text'), had = keep && document.activeElement === keep ? keep.selectionStart : null;
  el.innerHTML = `<div class="ns" role="dialog" aria-label="New song">
    <div class="ns-head"><b>New song</b><span class="spacer"></span><button class="ghost small" data-ns="close" title="Close (Esc)">✕</button></div>
    ${env.dirty() ? `<div class="ns-warn"><span><b>${esc(env.songName())}</b> has unsaved changes. A new song takes its place; Undo brings it back.</span><button class="small" data-ns="save">Save it first</button></div>` : ''}
    <h4>1 · What kind of music</h4>
    <div class="ns-genres">
      <button class="ns-genre${g ? '' : ' on'}" data-genre="" title="No genre: drums, bass, chords and a lead, and a feel chosen from the sounds"><b>Any</b><span>you choose</span></button>
      ${GENRES.map(x => `<button class="ns-genre${g?.id === x.id ? ' on' : ''}" data-genre="${x.id}" title="${esc(x.hint)}"><b>${esc(x.name)}</b><span>${x.mood.bpm[0]}–${x.mood.bpm[1]} bpm</span></button>`).join('')}
    </div>
    <h4>2 · Tracks <span class="hint">${loading ? '' : `${st.rows.length} of ${M.MAX_TRACKS}`}</span></h4>
    <div class="ns-rows">
      ${loading ? '<div class="hint">Loading sounds…</div>' : st.rows.map((r, i) => `<div class="ns-row" data-i="${i}">
        ${typeIcon(ROLE_ICON[r.role])}
        <select data-ns="role" title="What this track does in the song. Changing it picks a sound of that kind">${Object.entries(M.ROLES).map(([k, v]) => `<option value="${k}" ${k === r.role ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <button class="ns-sound" data-ns="sound" title="Choose the sound">${esc(r.sound.name)} ▾</button>
        <button class="ghost small" data-ns="reroll" title="Another sound of this kind">Another</button>
        <button class="ghost small" data-ns="del" title="Remove this track">✕</button></div>`).join('')}
      ${!loading && st.rows.length < M.MAX_TRACKS ? `<label class="field ns-add">+ Add a track <select data-ns="add"><option value="">…</option>${Object.entries(M.ROLES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>` : ''}
    </div>
    <h4>3 · Describe it <span class="hint">optional; only the AI reads this, and it may change the tracks to suit</span></h4>
    <textarea id="ns-text" rows="2" maxlength="2000" spellcheck="true" placeholder="e.g. ${esc(st.example)}" ${st.busy ? 'disabled' : ''}>${esc(st.message)}</textarea>
    ${st.error ? `<div class="ns-error">${esc(st.error)}</div>` : ''}
    <div class="ns-foot">
      ${st.busy ? `<span class="ns-status">The AI is writing the song… <b id="ns-secs">0s</b> (usually a minute or two)</span><span class="spacer"></span><button data-ns="cancel">Cancel</button>`
      : `<button data-ns="lucky" ${loading ? 'disabled' : ''} title="A random kind of music and line-up, made at once">I'm feeling lucky</button>
        <span class="spacer"></span>
        <button class="ghost" data-ns="empty" title="A song with nothing in it">Empty song</button>
        <button data-ns="make" ${loading || !st.rows.length ? 'disabled' : ''} title="Made at once: a first part for each track, written by rules for what each sound is, all in one key over one set of chords">Make it</button>
        <button class="accent" data-ns="ai" ${loading || !ai.available ? 'disabled' : ''} title="${esc(ai.available ? 'The AI writes every part and the arrangement, from your description, the kind of music and these tracks. A minute or two.' : ai.problem)}">Write it with AI</button>`}
    </div>
    ${st.busy ? '' : `<p class="hint ns-note">Make it is instant and uses exactly these tracks. Write it with AI takes a minute or two${ai.available ? '' : ` (not available: ${esc(ai.problem)})`}.</p>`}
  </div>`;
  if (had !== null) { const t = el.querySelector('#ns-text'); t.focus(); t.setSelectionRange(had, had); }
}

const titleFor = () => `${st.genre ? st.genre.name : 'New'} sketch`;
function makeNow() {
  const made = starterSong({ title: titleFor(), mood: st.genre?.mood || null, sounds: st.rows.map(r => ({ name: r.sound.name, type: r.sound.type, patch: r.sound.patch, role: r.role })) });
  const { env, welcome } = st, kind = st.genre ? `${st.genre.name}: ` : '';
  closeNewSong();
  env.load(made.song);
  if (!welcome) env.toast(`${kind}${made.song.tracks.length} tracks, ${made.song.bpm} bpm, ${made.key}, chords ${made.chords}. Play runs the sections; every part can be changed.`, 'ok');
}

async function makeWithAi() {
  const mine = st, req = songRequest({ message: st.message, genre: st.genre, rows: st.rows, sounds: st.sounds });
  Object.assign(st, { busy: true, error: '', started: performance.now(), ctrl: new AbortController() });
  render();
  st.tick = setInterval(() => { const s = st?.el.querySelector('#ns-secs'); if (s) s.textContent = `${Math.round((performance.now() - st.started) / 1000)}s`; }, 500);
  try {
    const r = await fetch('api/song', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: st.ctrl.signal, body: JSON.stringify(req) });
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
    if (st !== mine) return;
    if (!out) throw new Error('No song came back.');
    const made = songFromAnswer(out, { sounds: st.sounds });
    const { env } = st;
    closeNewSong();
    env.load(made.song);
    env.toast(`✨ ${made.song.name}: ${made.summary || `${made.song.tracks.length} tracks, ${made.song.bpm} bpm`}${made.notes.length ? ` (${made.notes.join(' ')})` : ''}`, 'ok');
  } catch (err) {
    if (st !== mine) return;
    clearInterval(st.tick);
    Object.assign(st, { busy: false, ctrl: null, error: err.name === 'AbortError' ? '' : `The AI couldn't write it: ${err.message}` });
    render();
  }
}

function pickSound(i, anchor) {
  const r = st.rows[i];
  openSoundPicker({ anchor, title: `Sound for the ${M.ROLES[r.role].toLowerCase()} track`, instruments: ['synth'], type: r.sound.type,
    isCurrent: e => e.name === r.sound.name && e.mine === !!r.sound.mine,
    onPick(item) {
      if (!st || !st.rows[i]) return;
      st.rows[i].sound = { name: item.name, type: item.type, patch: item.sound.patch, mine: item.mine };
      const b = st.el.querySelector(`.ns-row[data-i="${i}"] .ns-sound`);
      if (b) b.textContent = `${item.name} ▾`;
    } });
}

addEventListener('click', async e => {
  if (!st || !st.el.contains(e.target)) return;
  if (e.target === st.el && !st.busy) { closeNewSong(); return; } // the dimmed page round the dialog
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.genre !== undefined) {
    if (st.busy || !st.sounds) return;
    setGenre(b.dataset.genre);
    if (st.welcome) makeNow(); // first run: the kind of music is all it asks
    return;
  }
  const i = +b.closest('.ns-row')?.dataset.i, taken = st.rows.map(r => r.sound.name);
  switch (b.dataset.ns) {
    case 'close': closeNewSong(); break;
    case 'cancel': st.ctrl?.abort(); clearInterval(st.tick); Object.assign(st, { busy: false, ctrl: null }); render(); break;
    case 'save': await st.env.save(); if (st) render(); break;
    case 'sound': pickSound(i, b); break;
    case 'reroll': { const s = soundFor(st.rows[i].role, { ...pickOpts(), genre: st.genre, taken }); if (s) { st.rows[i].sound = s; render(); } break; }
    case 'del': st.rows.splice(i, 1); render(); break;
    case 'empty': { const { env } = st; closeNewSong(); env.empty(); break; }
    case 'make': makeNow(); break;
    case 'ai': makeWithAi(); break;
    case 'lucky': {
      st.genre = GENRES[Math.floor(Math.random() * GENRES.length)];
      st.rows = lineUp(st.genre, pickOpts());
      makeNow();
      break;
    }
  }
});
addEventListener('change', e => {
  if (!st || !st.el.contains(e.target)) return;
  const el = e.target, taken = st.rows.map(r => r.sound.name);
  if (el.dataset.ns === 'role') {
    // A sound that already suits the new role stays; otherwise one of that kind is picked.
    const r = st.rows[+el.closest('.ns-row').dataset.i];
    r.role = el.value;
    if (roleOfType(r.sound.type) !== r.role && !ROLE_TYPES[r.role].includes(r.sound.type)) r.sound = soundFor(r.role, { ...pickOpts(), genre: st.genre, taken }) || r.sound;
    render();
  } else if (el.dataset.ns === 'add' && el.value) {
    const sound = soundFor(el.value, { ...pickOpts(), genre: st.genre, taken });
    if (sound && st.rows.length < M.MAX_TRACKS) st.rows.push({ role: el.value, sound });
    render();
  }
});
addEventListener('input', e => { if (st && e.target.id === 'ns-text') st.message = e.target.value; });
// Keys typed in the dialog stay in it (Space and Enter would otherwise start the song, R record…).
addEventListener('keydown', e => {
  if (!st) return;
  if (e.key === 'Escape' && !document.querySelector('.sound-picker')) { e.preventDefault(); e.stopPropagation(); if (!st.busy) closeNewSong(); return; }
  // Also when nothing has focus: clicking a tile redraws the dialog and focus falls to the page.
  if (st.el.contains(e.target) || e.target === document.body || e.target === document.documentElement) e.stopPropagation();
}, true);
