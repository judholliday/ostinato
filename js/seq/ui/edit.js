// Editing: selecting, steps and notes, arming, dragging boxes on the timeline, adding tracks.
import * as M from '../model.js';
import * as synth from '../testsynth.js';
import { STARTER_TRACKS, addStarterTrack } from '../putclip.js';
import { showAudioDelay } from '../../core/audiodelay.js';
import { closeSoundPicker } from '../../core/soundpicker.js';
import { soundFollowsOn, snapKeysOn, keysIn, onSetting, setSetting, setting, setSettings } from '../../core/settings.js';
import { changed, engine, outPort, play, removeSection, renderPorts, renderTop, resetAuto, send, sendVolume, song, stop, updateClockTargets, views } from '../ui.js';
import { $, esc, onSong, onTracks, toast } from './common.js';
import { armed, prefs, savePrefs, sel, setArmed, setSel } from './state.js';
import { CC_LIST, ccName, dragUntilUp, learning, offText, pageSize, pages, rollRows, rollTop, setCC, setFeel, setHit, setLearning, setRollGate, setRollVel, syncViews, viewPattern, zoomFit, zoomX, zoomY } from './editor.js';
import { postSeqState } from './recorder.js';
import { editTrackSound, editorSound, isXLOut, liveSound, openSounds, pickFx, preview, sendSound, setLiveSound } from './sounds.js';
import { held, rec, secName, setRec } from './record.js';
import { renderChords } from './chords.js';
import { renderMixer } from './mixer.js';
import { autoName, autoPick, cellHTML, edMenu, edSec, insp, openEditor, options, pickTrackSound, playFrom, refreshGrid, region, regionIsSection, renderInspector, renderSong, renderTrack, renderTracks, secRange, setEdFill, setEdMenu, setEdSec, setInsp, setRegion, setSongSel, songOffs, songSel, timelineSoon, unusedPatterns } from './timeline.js';
import { applyIdea, checkAiStatus, crossIdea, deleteMine, generate, keepIdea, mutateIdea, openPatternLibrary, originalIdea, putIdea, rollDice, starPattern, useLibrary } from './ideas.js';
import { addSection, chooseSound, clearBox, copyBox, dupSection, moveSection, ownBox, pasteBox, remapTakes, removeTrack, toggleLoop } from './actions.js';
import { toggleFreeze } from './freeze.js';
import { openSound, useSound } from './start.js';


// ---------------------------------------------------------------------------------------------
// Editing

// Steps ⇄ Note pool keeps what the track plays: a pool not chosen yet starts as the shown pattern's notes;
// back to Steps, steps the pool filled get the notes it played there (model.js writePool). One undo step.
function setMode(ti, mode) {
  const t = song.tracks[ti];
  let said = '';
  edit(ti, () => {
    if (mode === 'pool' && M.poolUnchosen(t.pool.notes) && M.poolFromPattern(viewPattern(ti)).length) {
      t.pool.notes = M.poolFromPattern(viewPattern(ti));
      if (t.pool.notes.length) said = `The pool starts with pattern ${views[ti].pat}'s notes (${t.pool.notes.map(M.noteName).join(' ')}). Each step now plays the next one.`;
    }
    if (mode === 'pool' && !t.pool.notes.length) said = 'The pool is empty, so this track plays nothing yet: Arm it and play notes, or click keys on the keyboard under the steps.';
    if (mode === 'steps') { const n = M.writePool(t); if (n) said = `${n} step${n > 1 ? 's' : ''} got the note the pool played there.`; }
    t.mode = mode;
  });
  if (said) toast(said);
}
// A note-pool track's steps are only rhythm: clicking an empty step turns it on; clicking a step
// that's on selects it (to change its length, velocity…), and clicking it again turns it off.
function poolStep(ti, i, on) {
  const wasSel = sel.t === ti && sel.i === i;
  select(ti, i, sel.open || sel.t !== ti);
  if (!on) edit(ti, () => addNoteAt(ti, i));
  else if (wasSel) edit(ti, () => M.removeStep(viewPattern(ti), i));
}

export function select(ti, i, open = true) {
  const prev = sel.t;
  setSel({ t: ti, i, open });
  if (insp !== 'track') { setInsp('track'); renderInspector(); }
  if (prev !== ti) { postSeqState(); setEdFill(false); renderTracks(); } // the editor shows the new track
  else renderTrack(ti);
  // Live switching: the XL plays the selected track's sound.
  const t = song.tracks[ti];
  if (prev !== ti && soundFollowsOn() && t.sound && isXLOut(t.out) && liveSound !== ti) sendSound(ti);
}

export function edit(ti, fn, opts) {
  fn();
  changed(opts);
  renderTrack(ti);
}

export function addNoteAt(ti, i) {
  const t = song.tracks[ti], v = views[ti];
  M.putStep(viewPattern(ti), i, { notes: t.mode === 'pool' ? [] : [v.lastNote] });
}

export const trackEl = e => e.target.closest('[data-t]');

export function toggleArm(ti) {
  const prev = armed;
  setArmed(armed === ti ? null : ti);
  if (armed !== null && sel.t !== ti) select(ti, 0, true);
  else { if (armed !== null) sel.open = true; renderTrack(ti); }
  if (prev !== null && prev !== ti && song.tracks[prev]) renderTrack(prev);
  if (armed !== null) toast(`${song.tracks[ti].name} is armed: notes you play go into it.`);
}

// Boxes on the timeline: drag an end to crop (the notes stay where they are in time), the middle to
// move the box and its notes; both stay inside the section. Snaps to the Snap menu's grid (⌥ = none);
// one undo step per drag. While the section plays, the engine takes the change at once.
let boxDragged = false;
const SNAPS = { bar: 'bar', beat: 'beat', '1/16': '1/16', off: 'off' };
function snapTicks(si) {
  const m = M.meterAt(song, si), bar = M.barTicks(m);
  return { bar, beat: bar / +m.split('/')[0], '1/16': 24, off: 1 }[prefs.snap || 'beat'] || 1;
}
export function clipToEngine(si, ti) {
  const ts = engine.tracks?.[ti];
  if (!engine.playing || engine.mode !== 'song' || engine.section !== si || !ts || engine.secStart === undefined) return;
  const x = song.song[si], p = x.play[ti];
  if (!p || ts.pattern !== p || (ts.clip === null && x.fill?.[ti] && engine.secBar === x.bars - 1)) return;
  const c = M.clipOf(x, ti, x.bars * M.barTicks(M.meterAt(song, si))) || { from: 0, to: Infinity, shift: 0 };
  const moved = (ts.clip?.shift ?? 0) !== c.shift;
  ts.clip = { ...c, at: engine.secStart };
  if (moved) engine.place(song, ti, ts, ts.next, engine.secStart + c.shift);
}

// "four beats", "seven eighth notes"
export function barWords(m) {
  const { n, d } = M.meterParts(m), words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
  return d === 4 ? `${words[n]} beat${n === 1 ? '' : 's'}` : `${words[n]} eighth notes`;
}

const setScale = () => {
  const type = $('#scale-type').value;
  song.scale = type ? { root: +$('#scale-root').value, type } : null;
  changed();
  renderTop();
  renderTracks();
};

let songResize = null; // bar widths follow the window

// + Add track: pick what it's for (STARTER_TRACKS in putclip.js).
// Steps in the editor's section at track ti's rate (0 when a bar isn't whole steps).
function secSteps(ti, si = edSec) {
  const x = song.song[si], spb = M.stepsPerBar(x?.meter || song.meter, M.RATES[song.tracks[ti].rate]);
  return x && spb ? Math.min(M.MAX_STEPS, x.bars * spb) : 0;
}
// A new track's patterns as long as the section in the editor, so what you see is what plays there.
export function sizeToSection(ti) {
  const t = song.tracks[ti], len = secSteps(ti);
  if (len) for (const n of M.patternNames(t)) t.patterns[n].length = len;
  return len;
}
export function addTrackOf(role) {
  if (role === 'open-sound') { useSound(openSound()); return; }
  const s = STARTER_TRACKS[role], t = addStarterTrack(song, role);
  if (!t) { toast(`Up to ${M.MAX_TRACKS} tracks.`); return; }
  syncViews();
  const ti = song.tracks.length - 1, len = sizeToSection(ti);
  setSel({ t: ti, i: 0, open: false });
  changed();
  renderSong(); renderTracks();
  toast(`Added ${t.name}, playing ${s.sound} on the computer${len ? `, ${song.song[edSec].bars} bar${song.song[edSec].bars > 1 ? 's' : ''} long like ${secName(edSec)}` : ''}. It's open in the editor.`);
}

// + Add track's choices: the sound open in Sounds, then a track of each kind.
export const addTrackMenuHTML = () => { const s = openSound(); return `<button role="menuitem" data-role="open-sound"><b>${esc(s.name)}</b><span>The sound open in Sounds${s.changed ? ', with your changes' : ''}</span></button>`
  + Object.entries(STARTER_TRACKS).map(([role, x]) => `<button role="menuitem" data-role="${role}"><b>${esc(M.ROLES[role])}</b><span>${esc(x.blurb)} · starts with ${esc(x.sound)}</span></button>`).join(''); };

// Metronome menu
const renderClick = () => {
  document.querySelectorAll('input[name=click]').forEach(r => { r.checked = r.value === prefs.click; });
  $('#count-in').checked = prefs.countIn;
  $('#click-vol').value = prefs.clickVol;
  $('#click-sum').textContent = { off: 'off', rec: 'rec', on: 'on' }[prefs.click];
  $('#click-menu summary').title = `Metronome: ${{ off: 'off', rec: 'clicks while recording', on: 'always clicks' }[prefs.click]}. Click for its settings.`;
  $('#click-menu').classList.toggle('on', prefs.click !== 'off');
};

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initEdit() {
  onTracks('click', e => {
    const el = e.target.closest('[data-act]'), tEl = trackEl(e);
    if (!el || !tEl) return;
    const ti = +tEl.dataset.t, t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
    const s = M.stepAt(pat, sel.i);
    if (el.dataset.act === 'ed-menu') { setEdMenu(edMenu === el.dataset.m ? null : el.dataset.m); renderTrack(ti); return; }
    // A button in a menu does its thing and closes the menu (Steps / Note pool stay open to show the change).
    if (edMenu && el.tagName === 'BUTTON' && el.closest('.ed-menu') && el.dataset.act !== 'mode') setEdMenu(null);
    switch (el.dataset.act) {
      case 'feel-edit': v.feelOpen = !v.feelOpen; renderTrack(ti); break;
      case 'ed-fill': setEdFill(el.dataset.f === '1'); renderTrack(ti); break;
      case 'ed-own': ownBox(ti, edSec); break;
      case 'pat-prune': {
        const gone = unusedPatterns(ti);
        if (!gone.length) break;
        edit(ti, () => { for (const name of gone) M.removePattern(song, ti, name); });
        renderSong();
        toast(`Removed pattern${gone.length > 1 ? 's' : ''} ${gone.join(', ')}. ⌘Z brings ${gone.length > 1 ? 'them' : 'it'} back.`);
        break;
      }
      case 'copy': copyBox(ti, edSec); break;
      case 'paste': pasteBox(ti, edSec); break;
      case 'clear': clearBox(ti, edSec); break;
      case 'mode': if (t.mode !== el.dataset.m) setMode(ti, el.dataset.m); break;
      case 'roll-key': preview(ti, +el.dataset.n); break;
      case 'roll-vel-even': setRollVel(ti, +el.dataset.v); break;
      case 'roll-gate-even': setRollGate(ti, +el.dataset.v); break;
      case 'roll-scroll': v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, rollTop(ti) + +el.dataset.d)); refreshGrid(ti); break;
      case 'zoom-x': zoomX(ti, +el.dataset.d); break;
      case 'zoom-y': zoomY(ti, +el.dataset.d); break;
      case 'zoom-fit': zoomFit(ti); break;
      case 'mute': edit(ti, () => { t.mute = !t.mute; }); break;
      case 'fx-off': if (t.fx) { edit(ti, () => { if (t.fx.off) delete t.fx.off; else t.fx.off = true; }); renderMixer(); } break;
      case 'arm': toggleArm(ti); break;
      case 'solo': t.solo = !t.solo; changed(); renderTracks(); break;
      case 'del-track': removeTrack(ti); break;
      case 'page': v.page = +el.dataset.pg; renderTrack(ti); break;
      case 'cell': case 'blk':
        if (e.target.classList.contains('handle')) break;
        if (t.mode === 'pool') { poolStep(ti, +el.dataset.s, el.dataset.act === 'blk'); break; }
        select(ti, +el.dataset.s);
        break;
      case 'e-on':
        edit(ti, () => { if (el.checked) addNoteAt(ti, sel.i); else M.removeStep(pat, sel.i); });
        break;
      case 'e-close': sel.open = false; v.rollSel = null; renderTrack(ti); break;
      case 'quantize': {
        let k = 0;
        edit(ti, () => { k = M.quantizeTiming(pat); });
        toast(`${k} step${k === 1 ? '' : 's'} put back on the grid. ⌘Z brings the feel back.`);
        break;
      }
      case 'oct': v.kbdLow = Math.max(0, Math.min(84, v.kbdLow + +el.dataset.d)); renderTrack(ti); break;
      case 'pool-key': {
        const n = +el.dataset.n, has = t.pool.notes.includes(n);
        edit(ti, () => { t.pool.notes = has ? t.pool.notes.filter(x => x !== n) : [...t.pool.notes, n]; });
        if (!has) preview(ti, n);
        break;
      }
      case 'p-clear': edit(ti, () => { t.pool.notes = []; }); break;
      case 'ai':
        v.ai.open = !v.ai.open;
        if (v.ai.open) checkAiStatus(); // the provider may have changed in the microKORG XL editor
        renderTrack(ti);
        if (v.ai.open) document.querySelector(`#trk-${ti} .ai-msg`)?.focus();
        break;
      case 'ai-set': v.ai[el.dataset.key] = el.dataset.val; renderTrack(ti); break;
      case 'ai-go': synth.wake(); generate(ti); break;
      case 'ai-surprise': synth.wake(); generate(ti, { surprise: true }); break;
      case 'dice': rollDice(ti); break;
      case 'mutate': mutateIdea(ti); break;
      case 'lane-name': preview(ti, +el.dataset.n); break;
      case 'sound':
        if (t.sound) {
          sendSound(ti);
          if (top !== self) parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
        } else if (editorSound) {
          t.sound = { ...editorSound };
          setLiveSound(ti);
          changed();
          renderTracks();
          toast(`${t.name} now uses ${t.sound.name || 'this sound'}. Changes you make in the microKORG XL editor are remembered for this track.`, 'ok');
        } else toast('Open a sound in the microKORG XL editor first.');
        break;
      case 'lib': openPatternLibrary(ti, el); break;
      case 'pick-sound': pickTrackSound(ti, el); break;
      case 'edit-sound': editTrackSound(ti); break;
      case 'snd':
        if (v.snd.open) closeSoundPicker(); else openSounds(ti);
        break;
      case 'lib-use': if (!e.target.closest('[data-act="lib-del"]')) useLibrary(ti, el.dataset.id); break;
      case 'lib-del': deleteMine(el.dataset.file); break;
      case 'star': starPattern(ti); break;
      case 'idea-pick': applyIdea(ti, +el.dataset.k); break;
      case 'idea-original': originalIdea(ti); break;
      case 'idea-keep': keepIdea(ti); break;
      case 'ai-cancel': v.ai.ctrl?.abort(); break;
      case 'cc-add': {
        const used = new Set((pat.cc || []).map(x => x.cc));
        const cc = [74, 71, 1, 11, 7, 10].find(n => !used.has(n)) ?? CC_LIST.find(n => !used.has(n));
        edit(ti, () => { pat.cc = [...(pat.cc || []), { cc, glide: false, steps: [] }]; });
        break;
      }
      case 'cc-del': edit(ti, () => { pat.cc.splice(+el.dataset.l, 1); if (!pat.cc.length) delete pat.cc; }); setLearning(null); break;
      case 'cc-learn': {
        const l = +el.dataset.l;
        setLearning(learning?.ti === ti && learning.l === l ? null : { ti, l });
        if (learning && !keysIn()) toast('Choose your keyboard under Setup (top bar) first.');
        renderTrack(ti);
        break;
      }
    }
  });

  onTracks('keydown', e => {
    if (e.target.dataset.act === 'ai-msg' && e.key === 'Enter') {
      e.preventDefault();
      const ti = +trackEl(e).dataset.t;
      synth.wake();
      generate(ti);
    }
  });

  onTracks('dblclick', e => {
    // Double-clicking the Timing slider puts the step back on the grid.
    if (e.target.dataset?.act === 'e-off') {
      const ti = +trackEl(e).dataset.t, s = M.stepAt(viewPattern(ti), sel.i);
      if (s && (s.off || s.no)) edit(ti, () => { delete s.off; delete s.no; });
      return;
    }
    // Double-clicking the header (not a control in it) arms or disarms the track.
    const head = e.target.closest('.track-head');
    if (head && !e.target.closest('button, input, select, label, .pats')) { toggleArm(+trackEl(e).dataset.t); return; }
    const el = e.target.closest('[data-act="cell"], [data-act="blk"]'), tEl = trackEl(e);
    if (!el || !tEl || e.target.classList.contains('handle') || el.classList.contains('lane-num')) return;
    const ti = +tEl.dataset.t, i = +el.dataset.s;
    if (song.tracks[ti].mode === 'pool') return; // single clicks turn its steps on and off
    setSel({ t: ti, i, open: sel.open || sel.t !== ti });
    edit(ti, () => { if (el.dataset.act === 'cell') addNoteAt(ti, i); else M.removeStep(viewPattern(ti), i); });
    if (el.dataset.act === 'cell' && song.tracks[ti].mode === 'steps') preview(ti, views[ti].lastNote);
  });

  // Inputs: 'input' for live sliders, 'change' for everything else.
  onTracks('input', e => {
    const el = e.target, tEl = trackEl(e);
    if (tEl && el.dataset.act === 'ai-msg') { views[+tEl.dataset.t].ai.message = el.value; return; }
    if (tEl && el.dataset.act === 'vol') {
      const t = song.tracks[+tEl.dataset.t];
      t.vol = +el.value;
      if (t.out !== M.COMPUTER) sendVolume(t);
      changed({ coalesce: true });
      return;
    }
    if (tEl && el.dataset.act === 'feel-set') {
      const ti = +tEl.dataset.t;
      setFeel(ti, el.dataset.k, +el.value);
      const v = +el.value;
      el.parentElement.querySelector('.val').textContent = `${v > 0 && +el.min < 0 ? '+' : ''}${v}${el.dataset.k === 'vel' ? '' : ' ms'}`;
      changed({ coalesce: true });
      const sel = tEl.querySelector('[data-act="feel"]');
      if (sel && !sel.querySelector('[value="__custom"]')) sel.insertAdjacentHTML('beforeend', '<option value="__custom">custom</option>');
      if (sel) sel.value = song.tracks[ti].feel ? '__custom' : 'Tight';
      return;
    }
    if (tEl && el.dataset.act === 'fx-mix') {
      const t = song.tracks[+tEl.dataset.t];
      if (t.fx) { t.fx.mix = +el.value / 100; changed({ coalesce: true }); }
      return;
    }
    if (!tEl || !['e-vel', 'e-gate', 'e-off'].includes(el.dataset.act)) return;
    const ti = +tEl.dataset.t, s = M.stepAt(viewPattern(ti), sel.i);
    if (!s) return;
    if (el.dataset.act === 'e-off') {
      // Sets the whole step's timing (notes' own offsets give way, like velocity's).
      const off = M.cleanOff(+el.value / 100);
      delete s.no;
      if (off) s.off = off; else delete s.off;
      tEl.querySelector('.e-off').textContent = offText(s);
    } else if (el.dataset.act === 'e-vel') { s.vel = +el.value; delete s.nv; tEl.querySelector('.e-vel').textContent = s.vel; }
    else { s.gate = +el.value; tEl.querySelector('.e-gate').textContent = `${s.gate}%`; }
    changed({ coalesce: true });
    refreshGrid(ti);
  });

  onTracks('change', e => {
    const el = e.target, tEl = trackEl(e);
    if (!tEl || !el.dataset.act || !/^\d+$/.test(tEl.dataset.t)) return; // (the Mixer's menus have their own handlers)
    const ti = +tEl.dataset.t, t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
    switch (el.dataset.act) {
      case 'name': t.name = el.value.trim().slice(0, 24) || `Track ${ti + 1}`; changed(); renderSong(); renderTrack(ti); renderChords(); break;
      case 'ed-follow': prefs.follow = el.checked; savePrefs(); break;
      case 'ed-plays': {
        // What the section in the editor plays: a pattern, silence, a new one or a copy.
        const x = song.song[edSec];
        let p = el.value || null;
        if (p === '__new') {
          const unused = n => { const u = M.patternUses(song, ti, n); return !u.sections.length && !u.fills.length && !t.patterns[n].steps.length && !t.patterns[n].loops; };
          p = M.patternNames(t).find(unused) || M.addPattern(t, { length: secSteps(ti) || pat.length });
          if (p && !t.patterns[p].steps.length && secSteps(ti)) t.patterns[p].length = secSteps(ti);
        } else if (p === '__copy') p = M.addPattern(t, { copy: t.patterns[x.play[ti]] });
        if (p === undefined || p === '__new' || p === '__copy') p = null;
        if (el.value && !p) { toast(`A track has at most ${M.MAX_PATTERNS} patterns.`); renderTrack(ti); break; }
        x.play[ti] = p;
        setEdFill(false);
        if (p) { v.pat = p; v.page = 0; }
        changed();
        renderTrack(ti);
        break;
      }
      case 'len': edit(ti, () => {
        pat.length = Math.max(1, Math.min(M.MAX_STEPS, Math.round(+el.value) || 1));
        // Notes past the end are kept (hidden), so making a pattern longer again brings them back.
        v.page = Math.min(v.page, pages(ti) - 1);
        if (sel.t === ti) sel.i = Math.min(sel.i, pat.length - 1);
      }); break;
      case 'role': edit(ti, () => { t.role = el.value; }); renderChords(); break;
      case 'feel': if (el.value !== '__custom') edit(ti, () => { const p = M.FEEL_PRESETS[el.value]; t.feel = p ? M.cleanFeel({ ...p, preset: el.value }) : null; }); break;
      case 'fit': edit(ti, () => { if (el.value) pat.beats = +el.value; else delete pat.beats; }); break;
      case 'as-played': edit(ti, () => { if (el.checked) pat.asPlayed = true; else delete pat.asPlayed; }); break;
      case 'lane-len': edit(ti, () => {
        const n = +el.dataset.n, ll = { ...pat.laneLen };
        if (el.value) ll[n] = +el.value; else delete ll[n];
        if (Object.keys(ll).length) pat.laneLen = ll; else delete pat.laneLen;
      }); break;
      case 'out': edit(ti, () => { t.out = el.value; }); if (liveSound === ti && !isXLOut(t.out)) setLiveSound(null); break;
      case 'ch': edit(ti, () => { t.ch = +el.value; }); break;
      case 'fx': edit(ti, () => { t.fx = pickFx(el.value, t.fx); }); renderMixer(); break;
      case 'prog': {
        edit(ti, () => { t.program = el.value === '' ? null : +el.value; });
        const port = outPort(t.out);
        if (port && t.program !== null) send(port, [0xc0 | (t.ch - 1), t.program]); // hear it right away
        break;
      }
      case 'rate': edit(ti, () => { t.rate = el.value; }); break;
      case 'e-len': {
        const s = M.stepAt(pat, sel.i);
        if (s) edit(ti, () => { s.len = Math.max(1, Math.min(M.maxLen(pat, sel.i), Math.round(+el.value) || 1)); });
        break;
      }
      case 'e-prob': case 'e-rat': {
        const s = M.stepAt(pat, sel.i), key = el.dataset.act === 'e-prob' ? 'prob' : 'rat', val = +el.value;
        if (s) edit(ti, () => { if (val === (key === 'prob' ? 100 : 1)) delete s[key]; else s[key] = val; });
        break;
      }
      case 'cc-num': {
        const lane = pat.cc?.[+el.dataset.l], n = +el.value;
        if (!lane) break;
        if (pat.cc.some(x => x !== lane && x.cc === n)) { toast(`This pattern already has a lane for ${ccName(n)}.`); renderTrack(ti); break; }
        edit(ti, () => { lane.cc = n; });
        break;
      }
      case 'cc-glide': { const lane = pat.cc?.[+el.dataset.l]; if (lane) edit(ti, () => { lane.glide = el.checked; }); break; }
      case 'p-order': edit(ti, () => { t.pool.order = el.value; }); break;
      case 'ai-role': v.ai.role = el.value; renderTrack(ti); break;
      case 'ai-register': v.ai.register = el.value; break;
      case 'ai-style': v.ai.style = el.value; renderTrack(ti); break;
      case 'ai-fit': v.ai.fit = el.checked; break;
      case 'ai-n': v.ai.n = +el.value; break;
      case 'idea-put': if (el.value) putIdea(ti, el.value); break;
      case 'idea-cross': if (el.value !== '') crossIdea(ti, +el.value); break;
      case 'lane-add': if (el.value) { v.lanes = [...(v.lanes || []), +el.value]; preview(ti, +el.value); renderTrack(ti); } break;
      case 'p-latch': edit(ti, () => { t.pool.latch = el.checked; }); break;
    }
  });

  // Drum grid: click or drag along a row to paint hits (or erase, if the first cell was on).
  onTracks('pointerdown', e => {
    const cell = e.target.closest('.lane-cell');
    if (!cell) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, note = +cell.dataset.n, i = +cell.dataset.s;
    const s = M.stepAt(viewPattern(ti), i), on = !!s && s.notes.includes(note);
    if (e.shiftKey && on) { // accent (or not) this drum only
      const nv = { ...s.nv, [note]: M.velOf(s, note) >= 110 ? 100 : 120 };
      const next = M.drumStep(i, s.notes.map(n => [n, nv[n] ?? s.vel]));
      delete s.nv;
      Object.assign(s, { vel: next.vel, ...(next.nv ? { nv: next.nv } : {}) });
      changed(); refreshGrid(ti); return;
    }
    setHit(ti, i, note, !on);
    if (!on) preview(ti, note);
    refreshGrid(ti);
    const over = ev => {
      const c = ev.target.closest?.('.lane-cell');
      if (!c || +c.dataset.n !== note || +c.closest('[data-t]').dataset.t !== ti) return;
      const cs = M.stepAt(viewPattern(ti), +c.dataset.s);
      if ((!!cs && cs.notes.includes(note)) === !on) return;
      setHit(ti, +c.dataset.s, note, !on);
      refreshGrid(ti);
    };
    const up = () => {
      removeEventListener('pointerover', over);
      removeEventListener('pointerup', up);
      changed();
      renderTrack(ti);
    };
    dragUntilUp(over, up, 'pointerover');
  });

  // Controller lanes: click or drag to draw values; ⌥ (Alt) clears.
  onTracks('pointerdown', e => {
    const cell = e.target.closest('.cc-cell');
    if (!cell) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, l = +cell.dataset.l, clear = e.altKey;
    setCC(ti, l, cell, e.clientY, clear);
    refreshGrid(ti);
    const move = ev => {
      const c = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.cc-cell');
      if (!c || +c.dataset.l !== l || +c.closest('[data-t]').dataset.t !== ti) return;
      setCC(ti, l, c, ev.clientY, clear);
      refreshGrid(ti);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      changed();
      renderTrack(ti);
    };
    dragUntilUp(move, up);
  });

  // Drag a note's right edge to change how long it's held.
  onTracks('pointerdown', e => {
    if (!e.target.classList.contains('handle')) return;
    e.preventDefault();
    const blk = e.target.closest('.blk'), ti = +trackEl(e).dataset.t, si = +blk.dataset.s;
    const pat = viewPattern(ti), s = M.stepAt(pat, si), v = views[ti];
    const grid = blk.parentElement.getBoundingClientRect(), PS = pageSize(ti), limit = M.maxLen(pat, si);
    const before = s.len;
    setSel({ t: ti, i: si, open: sel.open });
    const move = ev => {
      const col = Math.max(0, Math.min(PS - 1, Math.floor((ev.clientX - grid.left) / (grid.width / PS))));
      const len = Math.max(1, Math.min(v.page * PS + col - si + 1, limit));
      if (len !== s.len) { s.len = len; refreshGrid(ti); }
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (s.len !== before) changed();
      renderTrack(ti);
    };
    dragUntilUp(move, up);
  });

  onSong('pointerdown', e => {
    const box = e.button === 0 && e.target.closest('#song .tl-box');
    if (!box) return;
    const cell = box.closest('.tl-cell'), ti = +cell.dataset.t, si = +cell.dataset.sec, x = song.song[si];
    const len = x.bars * M.barTicks(M.meterAt(song, si)), w = cell.getBoundingClientRect().width, tpx = len / w;
    const c0 = M.clipOf(x, ti, len) || { from: 0, to: len, shift: 0 };
    const mode = e.target.closest('.tl-h.l') ? 'l' : e.target.closest('.tl-h.r') ? 'r' : 'move', x0 = e.clientX;
    let dragging = false;
    const move = ev => {
      const dx = ev.clientX - x0;
      if (!dragging && Math.abs(dx) < 4) return;
      dragging = true;
      const unit = ev.altKey ? 1 : snapTicks(si), snap = v => Math.round(v / unit) * unit, d = dx * tpx, min = Math.min(unit, len);
      let c;
      if (mode === 'l') c = { ...c0, from: Math.max(0, Math.min(c0.to - min, snap(c0.from + d))) };
      else if (mode === 'r') c = { ...c0, to: Math.min(len, Math.max(c0.from + min, snap(c0.to + d))) };
      else {
        // Moved past the section's edge, the part outside is cropped off (a box filling its section
        // can still be moved later or earlier).
        const dd = Math.max(min - c0.to, Math.min(len - min - c0.from, snap(d)));
        c = { from: Math.max(0, c0.from + dd), to: Math.min(len, c0.to + dd), shift: c0.shift + dd };
      }
      M.setClip(song, si, ti, c);
      const el = document.querySelector(`#song .tl-cell[data-sec="${si}"][data-t="${ti}"]`);
      if (el) el.outerHTML = cellHTML(ti, si, el.style.gridColumnStart || el.style.gridColumn.split('/')[0].trim());
      clipToEngine(si, ti);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (!dragging) return;
      boxDragged = true;
      setTimeout(() => { boxDragged = false; }, 0); // the click comes straight after, if at all
      changed();
      setEdSec(si); setSongSel(si);
      renderSong();
      if (sel.t === ti) renderTrack(ti);
    };
    dragUntilUp(move, up);
  });
  $('#tl-snap').value = prefs.snap || 'beat';
  $('#tl-snap').onchange = e => { prefs.snap = e.target.value; savePrefs(); };

  // Song grid
  onSong('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const i = +el.dataset.sec, n = song.song.length;
    switch (el.dataset.act) {
      case 'cell': case 'tl-track': {
        if (el.dataset.act === 'cell' && boxDragged) { boxDragged = false; return; } // the end of a drag
        // A box opens that track in that section in the editor; a track's name opens it in the section
        // already open.
        const ti = +el.dataset.t;
        if (el.dataset.act === 'cell') { setEdSec(i); setSongSel(i); setEdFill(false); }
        openEditor(ti);
        return;
      }
      case 'tl-sound': chooseSound(+el.dataset.t); return;
      case 'tl-arm': toggleArm(+el.dataset.t); timelineSoon(); return;
      case 'tl-freeze': toggleFreeze(+el.dataset.t); return;
      case 'tl-mute': case 'tl-solo': {
        const t = song.tracks[+el.dataset.t];
        if (el.dataset.act === 'tl-mute') t.mute = !t.mute; else t.solo = !t.solo;
        changed();
        renderTracks();
        return;
      }
      case 'sec-pick':
        setSongSel(i); setInsp('section');
        // While the loop is a whole section, picking another moves the loop there (on the next bar when playing).
        if (region() && song.song.some((_, k) => regionIsSection(k)) && !regionIsSection(i)) {
          setRegion(secRange(i), { say: false });
          if (engine.playing && prefs.mode === 'song') engine.jumpTo = i;
        }
        renderSong();
        return;
      case 'loop-clear': setRegion(null); return;
      case 'sec-play': playFrom(songSel); return;
      case 'sec-loop': toggleLoop(songSel); return;
      case 'auto-add': {
        autoPick.ti = Math.max(0, Math.min(song.tracks.length - 1, autoPick.ti));
        const t = song.tracks[autoPick.ti], target = M.autoTargetOk(t, autoPick.target) ? autoPick.target : 'filter';
        const lane = { ti: autoPick.ti, target, ...(target === 'cc' ? { cc: autoPick.cc } : {}), points: [] };
        song.auto ||= [];
        if (song.auto.some(l => l.ti === lane.ti && l.target === lane.target && l.cc === lane.cc)) { toast(`${t.name} already has a ${autoName(lane)} lane.`); return; }
        song.auto.push(lane);
        break;
      }
      case 'auto-del': song.auto.splice(+el.dataset.k, 1); resetAuto(); break;
      case 'open-chords': prefs.chordsOpen = true; savePrefs(); renderChords(); $('#chords').scrollIntoView({ block: 'center', behavior: 'smooth' }); return;
      case 'add-sec': addSection(); return;
      case 'sec-dup': dupSection(songSel); return;
      case 'sec-move': moveSection(songSel, +el.dataset.d); return;
      case 'del-sec': if (removeSection(songSel)) { changed(); renderSong(); renderTracks(); } return;
      default: return;
    }
    changed();
    renderSong();
  });
  onSong('change', e => {
    const a = e.target.dataset.act;
    if (a === 'auto-ti' || a === 'auto-target' || a === 'auto-cc') {
      if (a === 'auto-ti') autoPick.ti = +e.target.value;
      else if (a === 'auto-target') autoPick.target = e.target.value;
      else autoPick.cc = Math.max(1, Math.min(119, Math.round(+e.target.value) || 1));
      renderSong();
      return;
    }
    if (e.target.dataset.act === 'sec-play-pat') {
      song.song[songSel].play[+e.target.dataset.t] = e.target.value || null;
      changed();
      renderSong();
      return;
    }
    if (e.target.dataset.act === 'sec-fill') {
      const sec = song.song[songSel], ti = +e.target.dataset.t;
      sec.fill ||= song.tracks.map(() => null);
      sec.fill[ti] = e.target.value || null;
      if (!sec.fill.some(Boolean)) delete sec.fill;
      changed();
      renderSong();
      return;
    }
    if (e.target.dataset.act === 'sec-name') {
      const sec = song.song[songSel], name = e.target.value.trim().slice(0, 24);
      if (name) sec.name = name; else delete sec.name;
      changed();
      renderSong();
      return;
    }
    if (e.target.dataset.act === 'sec-meter') {
      const sec = song.song[+e.target.dataset.sec];
      if (e.target.value) sec.meter = e.target.value; else delete sec.meter;
      changed();
      renderSong();
      return;
    }
    if (e.target.dataset.act !== 'bars') return;
    const was = songOffs();
    song.song[+e.target.dataset.sec].bars = +e.target.value;
    remapTakes(was, k => k);
    delete song.song[+e.target.dataset.sec].fit; // set by hand: it no longer grows with its patterns
    changed();
    renderSong();
  });

  // Top bar
  $('#meter').innerHTML = M.METERS.map(m => `<option>${m}</option>`).join('');
  $('#meter').addEventListener('change', e => {
    song.meter = e.target.value;
    // Sections that had the new song meter as their own don't need it any more.
    song.song.forEach(s => { if (s.meter === song.meter) delete s.meter; });
    changed();
    renderTop();
    renderSong();
    renderTracks();
    const t = song.tracks[sel.t], steps = M.stepsPerBar(song.meter, M.RATES[t.rate]);
    if (song.meter !== '4/4' && steps) toast(`A bar of ${song.meter} is ${steps} steps at ${t.rate}. Patterns keep their length: set Length to ${steps} (or a multiple) to fit the bar, or leave them to drift against it.`);
  });

  $('#play').onclick = () => play();
  $('#stop').onclick = stop;
  $('#rec').onclick = () => setRec(!rec.on);
  $('#bpm').addEventListener('input', e => {
    const v = Math.round(+e.target.value);
    if (v >= 20 && v <= 300) { song.bpm = v; changed({ coalesce: true }); }
  });
  $('#bpm').addEventListener('change', () => renderTop());
  $('#swing').addEventListener('input', e => { song.swing = +e.target.value; $('#swing-val').textContent = `${song.swing}%`; changed({ coalesce: true }); });
  $('#scale-root').innerHTML = options(M.NOTE_NAMES.map((n, i) => [i, n]), 0);
  $('#scale-type').innerHTML = options([['', 'Off'], ...Object.keys(M.SCALES).map(s => [s, s])], '');

  $('#scale-root').onchange = setScale;
  $('#scale-type').onchange = setScale;
  $('#snap-keys').onclick = () => setSetting('snapKeys', !snapKeysOn());
  $('#song-col').onclick = () => { prefs.songOpen = !prefs.songOpen; savePrefs(); renderSong(); };
  onSong('keydown', e => { if (e.target.dataset.act === 'sec-name' && e.key === 'Enter') e.target.blur(); });

  addEventListener('resize', () => { clearTimeout(songResize); songResize = setTimeout(renderSong, 150); });

  $('#add-track').onclick = () => { $('#add-track-menu').innerHTML = addTrackMenuHTML(); $('#add-track-menu').hidden = !$('#add-track-menu').hidden; };
  $('#add-track-menu').onclick = e => { const b = e.target.closest('[data-role]'); if (!b) return; $('#add-track-menu').hidden = true; addTrackOf(b.dataset.role); };
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.add-track-wrap')) $('#add-track-menu').hidden = true; });
  onSetting(name => { if (name === 'keysIn') { held.length = 0; renderPorts(); } if (name === 'clockOut') updateClockTargets(); if (name === 'snapKeys') renderTop(); });
  // Keys play the track, Send clock and XL sound follows moved to Setup (shared settings, Nov 2026).
  if (setting('thru') === undefined) setSettings({ thru: prefs.thru !== false, clockOut: prefs.clockOut || [], soundFollows: prefs.soundFollows !== false });
  showAudioDelay($('#audio-delay'), synth.context);
  document.addEventListener('click', e => {
    if (!e.target.closest('#click-menu')) $('#click-menu').open = false;
  });

  $('#click-menu').addEventListener('change', e => {
    if (e.target.name === 'click') prefs.click = e.target.value;
    else if (e.target.id === 'count-in') prefs.countIn = e.target.checked;
    savePrefs();
    renderClick();
  });
  $('#click-vol').addEventListener('input', e => { prefs.clickVol = +e.target.value; savePrefs(); });
  $('#click-vol').addEventListener('change', () => synth.click(performance.now() + 30, true, prefs.clickVol / 100));
  renderClick();
}
