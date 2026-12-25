// The chord track's panel (chords.js does the music).
import * as M from '../model.js';
import * as CH from '../chords.js';
import * as CT from '../chordtools.js';
import { changed, engine, song } from '../ui.js';
import { $, COLORS, esc, toast } from './common.js';
import { prefs, savePrefs, sel } from './state.js';
import { isDrums } from './editor.js';
import { noteNow } from './sounds.js';
import { renderSong, renderTrack } from './timeline.js';

// ---- the chord track (chords.js does the music) ----
// The song's progression, typed or picked from common ones in the song's key, shown bar by bar
// (the chord playing now lit), and how each track follows it. Nothing follows until you say so.
const FOLLOW_OPTS = [['', 'Plays as written'], ['move', 'Moves with the chords'], ['fit', 'Fits to the chords'], ['keep', 'Keeps its line']];
const POOL_FOLLOW = [['', 'Plays its pool'], ['move', 'Plays the chords']];
export const followText = t => (t.mode === 'pool' ? 'plays the chords' : t.follow === 'fit' ? 'fits to the chords' : 'moves with the chords');
function chordBarsHTML(text = song.chords) {
  const { bars, errors } = CH.parseProgression(text);
  // Every bar is the same width and its chords share it, so a bar with two chords looks split.
  const beats = M.meterParts(song.meter).n, len = n => { const b = beats / n; return Number.isInteger(b) ? `${b} beat${b === 1 ? '' : 's'}` : `1/${n} bar`; };
  return (bars.length ? `<div class="chord-bars">${bars.map((b, bi) => `<div class="cbar${b.length > 1 ? ' split' : ''}"><span class="cbar-n">${bi + 1}</span>${b.map((c, si) =>
    `<button class="chord${c ? '' : ' nc'}" data-bar="${bi}" data-slot="${si}" title="${c ? `${esc(c.name)}: ${c.pcs.map(p => M.NOTE_NAMES[p]).join(' ')}` : 'No chord: following tracks play as written'}, ${len(b.length)}${c ? '. Click to hear it' : ''}">${c ? esc(c.name) : 'N.C.'}${b.length > 1 ? `<small>${len(b.length)}</small>` : ''}</button>`).join('')}</div>`).join('')}</div>
    <p class="hint">${bars.length} bar${bars.length === 1 ? '' : 's'} from bar 1, then round again (the same in Loop and Song mode).${bars.some(b => b.length > 1) ? ' Chords in one bar share it; put | before a chord to give it a bar of its own.' : ''}</p>`
    : '<p class="hint">No chords yet. Type a progression, or pick a common one.</p>')
    + (errors.length ? `<p class="hint warn">Not chords: ${errors.map(esc).join(', ')} (skipped). Try names like Am, F#m7, Bbmaj7, Csus4, D/F#.</p>` : '');
}
// The Chords panel: the progression (typed, or picked from ideas), finding the chords the song's
// notes outline, and how each track follows. `chordUI` holds what's open in it (not saved).
const chordUI = { ideas: null, seed: 1, found: null, hear: [] };
export function renderChords() {
  const el = $('#chords'), following = song.tracks.filter(t => t.follow && !isDrums(t));
  el.hidden = !prefs.chordsOpen;
  $('#chords-col').textContent = prefs.chordsOpen ? '▾' : '▸';
  $('#chords-sum').textContent = prefs.chordsOpen ? '' : song.chords ? `${song.chords} · ${following.length ? following.map(t => t.name).join(', ') : 'no track'} follow${following.length === 1 ? 's' : ''}` : 'none';
  if (!prefs.chordsOpen) return;
  if (document.activeElement?.id === 'chord-text') return; // don't replace the box being typed in
  const key = song.scale ? M.scaleLabel(song.scale) : 'C major', ref = M.NOTE_NAMES[CH.referenceRoot(song, song.chords)];
  const opts = t => (t.mode === 'pool' ? POOL_FOLLOW : FOLLOW_OPTS.filter(([v]) => v !== 'keep' || song.written || t.follow === 'keep'));
  const tracks = song.tracks.map((t, ti) => isDrums(t) ? '' : `<label class="cfollow"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}
    <select data-act="follow" data-t="${ti}">${opts(t).map(([v, l]) => `<option value="${v}" ${(t.mode === 'pool' ? (t.follow ? 'move' : '') : t.follow || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`).join('');
  const hearBtn = (text, label = '▶') => `<button class="ghost small" data-act="ch-hear" data-text="${esc(text)}" title="Hear it, a chord a bar at the song's tempo">${label}</button>`;
  // Ideas: the common progressions in the key and some made up, best fit to what's written first.
  const ideas = chordUI.ideas ? `<div class="chord-ideas"><div class="ch-head"><b>Ideas in ${esc(key)}</b>${chordUI.ideas.some(p => p.fit !== null) ? `<span class="hint">those that fit ${esc(song.tracks.filter(t => !isDrums(t) && (!t.follow || t.follow === 'keep')).map(t => t.name).join(', '))} best first (tracks that follow fit any)</span>` : ''}
      <span class="spacer"></span><button class="ghost small" data-act="ch-more">More ideas</button><button class="ghost small" data-act="ch-close" title="Close the ideas">✕</button></div>
      ${chordUI.ideas.map(p => `<div class="csug">${hearBtn(p.text)}<span class="ctext">${esc(p.text)}</span>
        <span class="dim">${esc(p.numerals)}${p.name ? ` · ${esc(p.name)}` : ''}${p.feel ? ` · ${esc(p.feel)}` : ''}</span>
        ${p.fit !== null ? `<span class="cfit" title="How well it fits the notes already in the song">${fitWords(p.fit)}</span>` : ''}
        <button class="small" data-act="ch-use" data-text="${esc(p.text)}">Use</button></div>`).join('')}</div>` : '';
  const f = chordUI.found;
  const found = !f ? '' : !f.text ? `<div class="chord-found"><p class="hint">No notes to find chords in: only drum tracks have notes. <button class="ghost small" data-act="ch-found-close">OK</button></p></div>`
    : `<div class="chord-found"><div class="ch-head"><b>Found in ${esc(f.used.map(ti => song.tracks[ti]?.name).filter(Boolean).join(', '))}</b>
        <span class="hint">${f.period < f.bars.length ? `repeats every ${f.period} bar${f.period > 1 ? 's' : ''}` : `${f.bars.length} bars`} · ${fitWords(f.sure)} fit</span>
        <span class="spacer"></span><button class="ghost small" data-act="ch-found-close" title="Close">✕</button></div>
      <div class="csug">${hearBtn(f.text)}<span class="ctext">${esc(f.text)}</span></div>
      <div class="insp-row"><button class="small" data-act="ch-found-use" title="Set these as the song's chords and let ${esc(f.used.filter(ti => !song.tracks[ti]?.follow).map(ti => song.tracks[ti]?.name).join(', ') || 'the tracks')} keep their lines when you change them">Use these, and let the parts follow</button>
        <button class="ghost small" data-act="ch-found-show" title="Set these as the song's chords; no track changes how it plays">Just show them</button></div></div>`;
  const written = song.written ? `<div class="chord-written"><span>Your parts are written over <b>${esc(song.written)}</b>.${song.written === song.chords ? ' Change the chords above, and tracks that keep their lines move with them.' : ' Tracks that keep their lines move from these to the chords above.'}</span>
      ${song.written !== song.chords ? `<button class="ghost small" data-act="ch-back" title="Make the song's chords these again">Back to these</button>` : ''}
      <button class="ghost small" data-act="ch-forget" title="Forget which chords the parts were written over (tracks that kept their lines play as written)">Forget</button></div>` : '';
  el.innerHTML = `<p class="hint tip">The chords under the song, a bar each, round and round. Tracks set to follow change with them, so you can try another progression without rewriting your parts.</p>
    <div class="chord-edit">
      <input id="chord-text" data-act="chords" spellcheck="false" autocomplete="off" placeholder="e.g. Am | F | C | G  (| between bars)" value="${esc(song.chords)}"
        title="Bars separated by | ; chords in a bar share it (Am F = half a bar each); - holds the chord before; % repeats the bar before; N.C. = no chord">
      <button class="small" data-act="ch-ideas" title="Progressions in ${esc(key)} to hear and pick from">Ideas…</button>
      <button class="small" data-act="ch-find" title="Work out the chords the notes in the song outline">Find in the song</button>
      ${song.chords ? `${hearBtn(song.chords, '▶ Hear')}<button class="ghost small" data-act="chords-clear">Clear</button>` : ''}
    </div>
    <div class="chord-show">${chordBarsHTML()}</div>
    ${found}${ideas}${written}
    <div class="chord-follow"><b>Tracks</b>${tracks || '<span class="hint">Only drum tracks: they never follow chords.</span>'}</div>
    <p class="hint"><b>Moves</b>: written in ${esc(ref)}, it follows each chord's root (basslines, riffs). <b>Fits</b>: its notes go to the nearest chord note (chords, pads).${song.written ? ' <b>Keeps its line</b>: written over your own chords; chord notes go to the same notes of the new chord and the rest move with it (melodies, parts already written).' : ''}${
      song.chords && !following.length ? ' <b>No track follows yet.</b>' : ''}</p>`;
  paintChords();
}
const fitWords = v => (v >= 0.75 ? 'close' : v >= 0.5 ? 'good' : v >= 0.25 ? 'loose' : 'poor');
// The ideas list: common progressions in the key, then made-up ones, ranked by fit when anything's written.
function chordIdeas() {
  const common = CH.commonProgressions(song.scale);
  const made = CH.suggestProgressions(song.scale, { count: 8, seed: chordUI.seed, avoid: common.map(p => p.text) });
  const list = chordUI.seed === 1 ? [...common, ...made] : made;
  chordUI.ideas = CT.rankByFit(song, list).slice(0, 10);
}
// Plays a progression once, a chord a bar, on the selected track (or the first that isn't drums).
function hearProgression(text) {
  const playing = chordUI.hear.length;
  stopHearing();
  if (playing) return; // the same button again stops it
  const ti = !isDrums(song.tracks[sel.t]) ? sel.t : song.tracks.findIndex(t => !isDrums(t));
  if (ti < 0) { toast('Chords need a track that isn\'t drums to play them on.'); return; }
  const slots = CH.parseProgression(text).bars.flatMap(b => b.map(c => ({ c, len: 1 / b.length })));
  const barMs = 60000 / song.bpm * M.meterParts(song.meter).n * (4 / M.meterParts(song.meter).d);
  let at = 0;
  for (const { c, len } of slots) {
    const ms = len * barMs;
    if (c) chordUI.hear.push(setTimeout(() => { const stops = CH.chordPool(c, [55]).map(n => noteNow(ti, n, 85)); chordUI.hear.push(setTimeout(() => stops.forEach(f => f?.()), ms * 0.92)); }, at));
    at += ms;
  }
  chordUI.hear.push(setTimeout(stopHearing, at + 50));
}
function stopHearing() { chordUI.hear.forEach(clearTimeout); chordUI.hear = []; }
function setChords(text, said) {
  song.chords = M.cleanChords(text);
  changed();
  renderChords();
  renderSong();
  if (said) toast(said);
}
// Lights the chord playing now (about four times a second).
function paintChords() {
  const now = engine.playing && song.chords ? engine.chordFor(song, engine.tickAt(performance.now())) : null;
  $('#chord-now').textContent = now ? (now.chord ? now.chord.name : 'N.C.') : '';
  document.querySelectorAll('#chords .chord').forEach(b => b.classList.toggle('now', !!now && +b.dataset.bar === now.bar && +b.dataset.slot === now.slot));
}

// A chord clicked: heard on the selected track (or the first that isn't drums), around middle C.
function hearChord(c) {
  const ti = !isDrums(song.tracks[sel.t]) ? sel.t : song.tracks.findIndex(t => !isDrums(t));
  if (ti < 0 || !c) return;
  const stops = CH.chordPool(c, [60]).map(n => noteNow(ti, n, 90));
  setTimeout(() => stops.forEach(f => f?.()), 900);
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initChords() {
  setInterval(paintChords, 120);

  $('#chords-col').onclick = () => { prefs.chordsOpen = !prefs.chordsOpen; savePrefs(); renderChords(); };
  $('#chords').addEventListener('change', e => {
    const act = e.target.dataset.act;
    if (act === 'chords') { song.chords = M.cleanChords(e.target.value); changed(); e.target.blur(); renderChords(); renderSong(); }
    else if (act === 'follow') { const ti = +e.target.dataset.t; if (!song.tracks[ti]) { renderChords(); return; } song.tracks[ti].follow = e.target.value || null; changed(); renderChords(); renderTrack(ti); }
  });
  $('#chords').addEventListener('keydown', e => { if (e.target.id === 'chord-text' && e.key === 'Enter') e.target.blur(); });
  // While typing, the bars show what you've typed (the song changes when you press Enter or leave the box).
  $('#chords').addEventListener('input', e => { if (e.target.id === 'chord-text') $('#chords .chord-show').innerHTML = chordBarsHTML(M.cleanChords(e.target.value)); });
  $('#chords').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act, text = e.target.closest('[data-text]')?.dataset.text;
    if (act === 'chords-clear') { setChords(''); return; }
    if (act === 'ch-hear') { hearProgression(text); return; }
    if (act === 'ch-ideas' || act === 'ch-more') { if (act === 'ch-more') chordUI.seed++; chordIdeas(); renderChords(); return; }
    if (act === 'ch-close') { chordUI.ideas = null; chordUI.seed = 1; renderChords(); return; }
    if (act === 'ch-use') { stopHearing(); setChords(text, song.tracks.some(t => t.follow && !isDrums(t)) ? '' : 'Chords set. No track follows them yet: choose how each one follows under Tracks.'); return; }
    if (act === 'ch-find') { chordUI.found = CT.findSongChords(song); renderChords(); return; }
    if (act === 'ch-found-close') { chordUI.found = null; renderChords(); return; }
    if (act === 'ch-found-use' || act === 'ch-found-show') {
      const f = chordUI.found;
      if (!f?.text) return;
      let keep = [];
      if (act === 'ch-found-use') {
        song.written = f.text;
        keep = f.used.filter(ti => song.tracks[ti] && !song.tracks[ti].follow && song.tracks[ti].mode === 'steps');
        keep.forEach(ti => { song.tracks[ti].follow = 'keep'; });
      }
      chordUI.found = null;
      setChords(f.text, keep.length ? `Chords set. ${keep.map(ti => song.tracks[ti].name).join(', ')} keep${keep.length === 1 ? 's' : ''} its line: change the chords and ${keep.length === 1 ? 'it moves' : 'they move'} with them.` : '');
      return;
    }
    if (act === 'ch-back') { setChords(song.written); return; }
    if (act === 'ch-forget') { delete song.written; song.tracks.forEach(t => { if (t.follow === 'keep') t.follow = null; }); setChords(song.chords); return; }
    const b = e.target.closest('button.chord');
    if (b) hearChord(CH.parseProgression(song.chords).bars[+b.dataset.bar]?.[+b.dataset.slot]);
  });
}
