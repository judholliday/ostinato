// What a box, a section or a track can do, shared by the buttons, the right-click menus and the keys.
import * as M from '../model.js';
import { changed, engine, outPort, play, removeSection, setWasAudible, song, views } from '../ui.js';
import { $, esc, toast } from './common.js';
import { armed, clipboard, prefs, sel, setArmed, setClipboard } from './state.js';
import { isXLOut, labSynths, openSounds, setLiveSound } from './sounds.js';
import { forgetTakes, secName } from './record.js';
import { autoPick, boxShared, edFill, edMenu, edSec, insp, loopSec, openEditor, pickTrackSound, playFrom, region, regionIsSection, renderInspector, renderSong, renderTrack, renderTracks, secRange, setEdFill, setEdMenu, setEdSec, setInsp, setLoopSec, setRegion, setSongSel, songOffs, songSel, timelineSoon } from './timeline.js';
import { clipToEngine, toggleArm } from './edit.js';

// ---------------------------------------------------------------------------------------------
// What a box, a section or a track can do: shared by the buttons, the right-click menus and the keys.

// The pattern a box shows: in Play song mode the section's (or its fill, when the editor shows it),
// in Loop patterns the one lit on the track's buttons.
function boxPatName(ti, si) {
  const x = song.song[si];
  return (edFill && si === edSec && ti === sel.t && x?.fill?.[ti]) || x?.play[ti] || null;
}
let clipFrom = '';
export function copyBox(ti, si) {
  const t = song.tracks[ti], p = boxPatName(ti, si);
  if (!t) return;
  if (!p || !t.patterns[p]) { toast(`${t.name} is silent in ${secName(si)}: nothing to copy.`); return; }
  setClipboard(M.copyPattern(t.patterns[p]));
  clipFrom = `${t.name} in ${secName(si)}`;
  toast(`Copied ${clipFrom}. Click another box and press ⌘V (or right-click it) to paste it there.`, 'ok');
  if (edMenu) renderTrack(sel.t);
}
// Pasting into a box changes only that box: a silent box, or one whose pattern other sections also
// play, gets a new pattern; otherwise its pattern is replaced.
export function pasteBox(ti, si) {
  const t = song.tracks[ti], v = views[ti];
  if (!t) return;
  if (!clipboard) { toast('Nothing copied yet: open a box and press ⌘C (or right-click it).'); return; }
  const x = song.song[si], p = x.play[ti];
  let name = p;
  if (!p || boxShared(ti, si)) {
    name = M.addPattern(t, { copy: clipboard });
    if (!name) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); return; }
    x.play[ti] = name;
  } else t.patterns[p] = M.copyPattern(clipboard);
  if (sel.t === ti && edSec === si) { v.pat = name; v.page = 0; setEdFill(false); }
  changed(); renderTrack(ti);
  toast(`Pasted ${clipFrom} into ${t.name} in ${secName(si)}${name !== p ? ` (as pattern ${name}${p ? `; the other sections still play ${p}` : ''})` : ''}. ⌘Z undoes it.`, 'ok');
}
export function clearBox(ti, si) {
  const t = song.tracks[ti], p = boxPatName(ti, si);
  if (!p || !t.patterns[p]) return;
  const shared = boxShared(ti, si);
  t.patterns[p].steps = [];
  changed(); renderTrack(ti);
  toast(`Cleared ${t.name}'s pattern ${p}${shared ? `, here and in ${shared.join(', ')}` : ''}. ⌘Z brings it back.`);
}
function setBoxPlays(ti, si, p) {
  song.song[si].play[ti] = p;
  if (sel.t === ti && edSec === si) { setEdFill(false); if (p) { views[ti].pat = p; views[ti].page = 0; } }
  changed(); renderTrack(ti);
}
// The section gets its own copy of the pattern it shares with others.
export function ownBox(ti, si) {
  const t = song.tracks[ti], x = song.song[si], p = x.play[ti], name = p && M.addPattern(t, { copy: t.patterns[p] });
  if (!p) return;
  if (!name) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); return; }
  x.play[ti] = name;
  if (sel.t === ti && edSec === si) { views[ti].pat = name; views[ti].page = 0; }
  changed(); renderTrack(ti);
  toast(`${secName(si)} plays its own pattern ${name} now (a copy of ${p}); the other sections still play ${p}.`, 'ok');
}
// A new, empty section (silent on every track, as long as the one before it) after section `after`
// (the end of the song by default); the editor goes there.
// While playing, the engine keeps sections by number: after sections are added or moved, the
// section playing, the one to jump to and where playing started follow (`map`: old number -> new).
export function remapEngineSections(map) {
  engine.loopSection = loopSec;
  if (!engine.playing) return;
  const f = k => (k === null || k === undefined ? k : map(k));
  engine.section = f(engine.section);
  if (engine.jumpTo !== null) engine.jumpTo = f(engine.jumpTo);
  if (engine.from !== undefined && engine.from !== null) engine.from = f(engine.from);
}
// Takes stay over the bars they were played on when sections come, go or move: `was` = where the
// sections started before, `map` = a section's new index (null: it went, and so do takes starting in it).
export function remapTakes(was, map) {
  const now = songOffs();
  for (const t of song.tracks) {
    if (!t.takes) continue;
    t.takes = t.takes.flatMap(x => {
      let si = 0;
      while (si < was.length - 2 && was[si + 1] <= x.from) si++;
      const ni = map(si);
      if (ni === null || ni === undefined || now[ni] === undefined) return [];
      const d = now[ni] - was[si];
      return [{ ...x, from: x.from + d, to: x.to + d }];
    });
    if (!t.takes.length) delete t.takes;
  }
}
export function addSection(after = song.song.length - 1) {
  if (song.song.length >= M.MAX_SECTIONS) { toast(`A song has at most ${M.MAX_SECTIONS} sections.`); return; }
  forgetTakes();
  const x = JSON.parse(JSON.stringify(song.song[after] || song.song.at(-1)));
  x.play = x.play.map(() => null);
  delete x.fill; delete x.name; delete x.fit;
  const was = songOffs();
  song.song.splice(after + 1, 0, x);
  remapTakes(was, k => (k > after ? k + 1 : k));
  if (loopSec !== null && loopSec > after) setLoopSec(loopSec + 1);
  remapEngineSections(k => (k > after ? k + 1 : k));
  setSongSel(setEdSec(after + 1));
  setEdFill(false);
  changed(); renderSong(); renderTracks();
  toast(`${secName(songSel)} added, silent for now: click a box in it and choose what it plays, or paste into it (⌘V).`, 'ok');
}
export function dupSection(i) {
  if (!song.song[i]) return;
  if (song.song.length >= M.MAX_SECTIONS) { toast(`A song has at most ${M.MAX_SECTIONS} sections.`); return; }
  forgetTakes();
  const was = songOffs();
  song.song.splice(i + 1, 0, JSON.parse(JSON.stringify(song.song[i])));
  remapTakes(was, k => (k > i ? k + 1 : k));
  if (loopSec !== null && loopSec > i) setLoopSec(loopSec + 1);
  remapEngineSections(k => (k > i ? k + 1 : k));
  setSongSel(setEdSec(i + 1));
  changed(); renderSong(); renderTracks();
  toast(`${secName(i)} duplicated: the copy (${secName(i + 1)}) plays the same patterns, so editing one edits both until you make a box its own.`, 'ok');
}
// Loop this box: the loop region becomes the box's span (a cropped box's part, out to whole beats).
function loopBox(ti, si) {
  const x = song.song[si], bar = M.barTicks(M.meterAt(song, si)), beat = bar / +M.meterAt(song, si).split('/')[0], len = x.bars * bar;
  const c = M.clipOf(x, ti, len) || { from: 0, to: len }, o = songOffs()[si];
  setRegion({ from: o + Math.floor(c.from / beat) * beat, to: o + Math.min(len, Math.ceil(c.to / beat) * beat) });
  if (!engine.playing) play();
}
// ⟳ Loop it: section i plays over and over (starting it if stopped); again, the song plays through.
export function toggleLoop(i) {
  if (prefs.view !== 'jam') {
    // Arrange: the loop region becomes the section (again: no loop; with another region, ⌥L clears it).
    const was = region();
    setRegion(was ? null : secRange(i));
    if (!was) playFrom(i);
    return;
  }
  setLoopSec(loopSec === i ? null : i);
  engine.loopSection = loopSec;
  if (loopSec !== null) playFrom(i);
  renderSong();
  if (insp === 'section') renderInspector();
  toast(loopSec !== null ? `Looping ${secName(i)} (⌥L again to play the song through).` : 'The song plays through its sections again.');
}
export function moveSection(i, d) {
  const to = i + d;
  if (to < 0 || to >= song.song.length) return;
  forgetTakes();
  const was = songOffs();
  [song.song[i], song.song[to]] = [song.song[to], song.song[i]];
  remapTakes(was, k => (k === i ? to : k === to ? i : k));
  if (loopSec === i) setLoopSec(to); else if (loopSec === to) setLoopSec(i);
  remapEngineSections(k => (k === i ? to : k === to ? i : k));
  if (songSel === i) setSongSel(to);
  if (edSec === i) setEdSec(to); else if (edSec === to) setEdSec(i);
  changed(); renderSong(); renderTracks();
}
export function removeTrack(ti) {
  const t = song.tracks[ti];
  if (song.tracks.length <= 1) { toast('A song needs at least one track.'); return; }
  if (!confirm(`Remove the track "${t.name}"? (Undo can bring it back.)`)) return;
  M.removeTrack(song, ti);
  trackRemoved(ti);
}
// After a track has gone from the song: the engine, sounds and the page catch up.
function trackRemoved(ti) {
  engine.removeTrack(ti); // while playing, the tracks after it keep their own place
  // Sounds are kept by track number, so the tracks after it take over the next one's synth: let
  // what they were playing go (a held pad would otherwise ring on under another track).
  for (const [k, l] of labSynths) if (k >= ti) l.synth.allOff(true);
  setWasAudible([]);
  autoPick.ti = Math.min(autoPick.ti, song.tracks.length - 1);
  forgetTakes(); // a recording or a take being tried belongs to a track number
  views.splice(ti, 1);
  setLiveSound(null);
  setArmed(armed === ti ? null : armed > ti ? armed - 1 : armed);
  if (sel.t >= ti && sel.t > 0) sel.t--;
  setEdMenu(null);
  changed();
  renderSong(); renderTracks();
}
// A track's sound, chosen from its row: the sound picker (computer), the XL's sounds, or the track
// menu's Out and program for other gear.
export function chooseSound(ti) {
  const t = song.tracks[ti];
  openEditor(ti);
  const at = document.querySelector(`#song [data-tsound="${ti}"]`);
  if (t.out === M.COMPUTER) pickTrackSound(ti, at);
  else if (isXLOut(t.out)) { if (!views[ti].snd.open) openSounds(ti, 'plays'); }
  else { setEdMenu('track'); renderTrack(ti); document.querySelector(`#trk-${ti} [data-act="${outPort(t.out) ? 'prog' : 'out'}"]`)?.focus(); }
}
function openTrackMenu(ti, focus) {
  openEditor(ti);
  setEdMenu('track');
  renderTrack(ti);
  const box = document.querySelector(`#trk-${ti} .ed-menu`);
  box?.scrollIntoView({ block: 'nearest' });
  if (focus) { const i = box?.querySelector(`[data-act="${focus}"]`); i?.focus(); i?.select?.(); }
}

// Right-click menus: one at a time, closed by a pick, a click elsewhere, Esc or scrolling.
let ctxEl = null;
function closeCtx() { ctxEl?.remove(); ctxEl = null; }
export function ctxMenu(e, title, items) {
  e.preventDefault();
  closeCtx();
  const m = document.createElement('div');
  m.className = 'ctx-menu';
  m.setAttribute('role', 'menu');
  if (title) m.insertAdjacentHTML('beforeend', `<div class="ctx-title">${esc(title)}</div>`);
  for (const it of items.filter(Boolean)) {
    if (it === '-') { m.append(document.createElement('hr')); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    if (it.on) b.classList.add('on');
    b.innerHTML = `<span>${it.on ? '✓ ' : ''}${esc(it.label)}</span>${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}`;
    b.onclick = () => { closeCtx(); it.run(); };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - r.height - 4))}px`;
  ctxEl = m;
  m.querySelector('button:not(:disabled)')?.focus();
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initActions() {
  addEventListener('pointerdown', e => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); }, true);
  addEventListener('scroll', e => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); }, true);
  addEventListener('blur', closeCtx);
  addEventListener('keydown', e => {
    if (ctxEl) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeCtx(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopImmediatePropagation();
        const bs = [...ctxEl.querySelectorAll('button:not(:disabled)')], k = bs.indexOf(document.activeElement);
        bs[(k + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
      }
      return;
    }
    // Esc closes the editor's menu, also from a box inside it.
    if (e.key === 'Escape' && edMenu) { e.preventDefault(); e.stopImmediatePropagation(); setEdMenu(null); renderTrack(sel.t); }
  }, true);
  // A click outside the editor's menu (and its button) closes it.
  document.addEventListener('pointerdown', e => {
    if (!edMenu || e.target.closest('.ed-menu, [data-act="ed-menu"], .sound-picker, .sp-pop, .picker')) return;
    setEdMenu(null);
    setTimeout(() => renderTrack(sel.t)); // after this click has been handled
  });

  $('#song').addEventListener('contextmenu', e => {
    const cell = e.target.closest('.tl-cell'), sec = e.target.closest('.tl-sec'), row = e.target.closest('.tl-track');
    if (cell) {
      const ti = +cell.dataset.t, si = +cell.dataset.sec, t = song.tracks[ti], x = song.song[si], p = x.play[ti];
      setEdSec(si); setSongSel(si); setEdFill(false); openEditor(ti);
      const shared = boxShared(ti, si);
      ctxMenu(e, `${t.name} in ${secName(si)}`, [
        { label: 'Silent here', on: !p, run: () => setBoxPlays(ti, si, null) },
        ...M.patternNames(t).slice(0, 12).map(n => ({ label: `Plays pattern ${n}`, on: p === n, run: () => setBoxPlays(ti, si, n) })),
        '-',
        { label: 'Copy', key: '⌘C', disabled: !p, run: () => copyBox(ti, si) },
        { label: clipboard ? `Paste ${clipFrom}` : 'Paste', key: '⌘V', disabled: !clipboard, run: () => pasteBox(ti, si) },
        shared && { label: `Make it this section's own (it's shared with ${shared.length > 2 ? `${shared.length} sections` : shared.join(', ')})`, run: () => ownBox(ti, si) },
        p && { label: 'Clear the notes', run: () => clearBox(ti, si) },
        x.clip?.[ti] && { label: 'The whole section again (uncrop)', run: () => { M.setClip(song, si, ti, null); clipToEngine(si, ti); changed(); renderSong(); } },
        { label: 'Loop this box', run: () => loopBox(ti, si) },
        '-',
        { label: 'Duplicate section', key: '⌘D', run: () => dupSection(si) },
        { label: 'New empty section after', key: '⇧⌘D', run: () => addSection(si) },
      ]);
      return;
    }
    if (sec) {
      const si = +sec.dataset.sec, n = song.song.length;
      setSongSel(si); renderSong();
      ctxMenu(e, secName(si), [
        { label: 'Play from here', run: () => playFrom(si) },
        { label: 'Loop it', key: '⌥L', on: regionIsSection(si), run: () => { if (region() && !regionIsSection(si)) setRegion(secRange(si)); else toggleLoop(si); } },
        { label: 'Rename, length, fills…', run: () => { setSongSel(si); setInsp('section'); renderSong(); renderInspector(); const i = $('#insp-sec [data-act="sec-name"]'); i?.focus(); i?.select(); } },
        '-',
        { label: 'Duplicate', key: '⌘D', run: () => dupSection(si) },
        { label: 'New empty section after', key: '⇧⌘D', run: () => addSection(si) },
        { label: 'Move earlier', disabled: si === 0, run: () => moveSection(si, -1) },
        { label: 'Move later', disabled: si >= n - 1, run: () => moveSection(si, 1) },
        '-',
        { label: 'Remove section', disabled: n <= 1, run: () => { if (removeSection(si)) { changed(); renderSong(); renderTracks(); toast(`Section removed. ⌘Z brings it back.`); } } },
      ]);
      return;
    }
    if (row) {
      const ti = +row.querySelector('[data-t]').dataset.t, t = song.tracks[ti];
      ctxMenu(e, t.name, [
        { label: 'Open in the editor', run: () => openEditor(ti) },
        { label: 'Choose its sound…', run: () => chooseSound(ti) },
        { label: 'Rename…', run: () => openTrackMenu(ti, 'name') },
        { label: 'Settings (role, rate, feel)…', run: () => openTrackMenu(ti) },
        '-',
        { label: 'Mute', key: 'M', on: !!t.mute, run: () => { t.mute = !t.mute; changed(); renderTracks(); } },
        { label: 'Solo', on: !!t.solo, run: () => { t.solo = !t.solo; changed(); renderTracks(); } },
        { label: 'Arm (your keys play into it)', on: armed === ti, run: () => { toggleArm(ti); timelineSoon(); } },
        '-',
        { label: 'Remove track…', run: () => removeTrack(ti) },
      ]);
    }
  });
  $('#tl-add-sec').onclick = () => addSection();
  $('#tl-dup-sec').onclick = () => dupSection(songSel);
}
