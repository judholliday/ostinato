// The editor under the timeline: grids and zoom, Feel, controller lanes, drum lanes and the piano roll.
import { icon } from '../../core/icons.js';
import * as M from '../model.js';
import { turnKnob, sendChanges } from '../../lab/patch.js';
import { macroForCC, panelForCC } from '../../core/knobs.js';
import { changed, engine, jv, r1, song, stop, views } from '../ui.js';
import { COLORS, esc, onTracks, toast } from './common.js';
import { armed, live, sel, setSel } from './state.js';
import { labSynths, newSnd, preview } from './sounds.js';
import { poolNotes, rec } from './record.js';
import { pct } from './mixer.js';
import { options, refreshGrid, renderTrack } from './timeline.js';
import { newAi, newIdeas } from './ideas.js';
import { trackEl } from './edit.js';

export function syncViews() {
  while (views.length < song.tracks.length) {
    const ti = views.length;
    views.push({ pat: song.tracks[ti].pattern, page: 0, rollTop: null, rows: null, fitRows: null, span: null, rollLen: 2, rollSel: null, kbdLow: 36, lastNote: 48, ai: newAi(), ideas: newIdeas(), snd: newSnd(), feelOpen: false });
  }
  views.length = song.tracks.length;
  views.forEach((v, ti) => { v.page = Math.min(v.page, pages(ti) - 1); });
  if (sel.t >= song.tracks.length) setSel({ t: 0, i: 0, open: sel.open });
}

// The pattern shown for a track (back to A if the one shown has gone, e.g. undone).
export const viewPattern = ti => { const t = song.tracks[ti], v = views[ti]; if (!M.hasPattern(t, v.pat)) v.pat = 'A'; return t.patterns[v.pat]; };
// How many steps the grid shows at once: the track's zoom (`v.span`), else the whole pattern (the
// piano roll, up to MAX_STEPS) or up to 64 steps (drum lanes and the other grids, whose cells need
// room to click). Zoomed in, the rest is on pages.
const FIT_LANES = 64;
const fitSpan = ti => { const len = viewPattern(ti).length; return hasRoll(ti) ? len : len <= 16 ? 16 : Math.min(len, FIT_LANES); };
export const pageSize = ti => { const v = views[ti], fit = fitSpan(ti); return v.span && v.span < fit ? v.span : fit; };
export const pages = ti => Math.ceil(viewPattern(ti).length / pageSize(ti));
// Zoom steps across: halving or doubling what's shown, in whole bars where a bar is whole steps.
const SPANS = [4, 8, 16, 32, 64, 128, 256];
export function zoomX(ti, d) {
  const v = views[ti], PS = pageSize(ti), fit = fitSpan(ti), first = v.page * PS;
  const next = d > 0 ? [...SPANS].reverse().find(s => s < PS) : SPANS.find(s => s > PS);
  if (!next && d > 0) return;
  v.span = !next || next >= fit ? null : next;
  v.page = Math.min(Math.floor(first / pageSize(ti)), pages(ti) - 1);
  refreshGrid(ti);
}
// Zoom pitches: fewer rows, each taller (in), or more rows (out), keeping the middle where it is.
export function zoomY(ti, d) {
  const v = views[ti], rows = rollRows(ti), mid = rollTop(ti) - rows / 2;
  const n = Math.max(ROLL_MIN, Math.min(ROLL_MAX, d > 0 ? rows - Math.max(4, Math.round(rows / 4)) : rows + Math.max(6, Math.round(rows / 3))));
  if (n === rows) return;
  v.rows = n;
  v.rollTop = Math.max(n - 1, Math.min(127, Math.round(mid + n / 2)));
  refreshGrid(ti);
}
export function zoomFit(ti) { const v = views[ti]; v.span = null; v.rows = null; v.fitRows = null; v.rollTop = null; v.page = 0; refreshGrid(ti); }
// Above every grid: its pages (when zoomed in or long) and the zoom keys.
function gridBarHTML(ti) {
  const v = views[ti], roll = hasRoll(ti), PS = pageSize(ti), spb = M.stepsPerBar(song.meter, M.RATES[song.tracks[ti].rate]);
  const shown = spb && PS % spb === 0 ? `${PS / spb} bar${PS / spb > 1 ? 's' : ''}` : `${PS} steps`;
  return `<div class="grid-bar">${pagerHTML(ti)}<span class="spacer"></span>
    <span class="zoom" title="Zoom: how much of the pattern you see at once (⌘-scroll over the roll zooms across, ⌥-scroll moves up and down)">
      <span class="dim">Showing ${shown}</span>
      <span class="seg-btn"><button data-act="zoom-x" data-d="-1" title="Zoom out: see more steps"${PS >= fitSpan(ti) ? ' disabled' : ''}>⟷ −</button><button data-act="zoom-x" data-d="1" title="Zoom in: fewer steps, wider"${PS <= SPANS[0] ? ' disabled' : ''}>+</button></span>
      ${roll ? `<span class="seg-btn"><button data-act="zoom-y" data-d="-1" title="Zoom out: more notes up and down"${rollRows(ti) >= ROLL_MAX ? ' disabled' : ''}>↕ −</button><button data-act="zoom-y" data-d="1" title="Zoom in: fewer notes, taller"${rollRows(ti) <= ROLL_MIN ? ' disabled' : ''}>+</button></span>` : ''}
      <button class="ghost small" data-act="zoom-fit" title="Show the whole pattern${roll ? ' and every note in it' : ''}"${!v.span && (!roll || v.rows === null) ? ' disabled' : ''}>Fit</button>
    </span></div>`;
}
// The page buttons above a long pattern's grid: labelled in bars when a page is whole bars (else
// steps), a dot on pages with notes, ◀ ▶ to step through them. The playhead turns pages itself
// while Follow is on.
function pagerHTML(ti) {
  const v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), n = pages(ti);
  if (n <= 1) return '';
  const spb = M.stepsPerBar(song.meter, M.RATES[song.tracks[ti].rate]);
  const byBar = spb && PS % spb === 0, used = new Set(pat.steps.filter(s => s.i < pat.length).map(s => Math.floor(s.i / PS)));
  const label = k => {
    const a = k * PS, b = Math.min(a + PS, pat.length);
    if (!byBar) return `${a + 1}–${b}`;
    const b0 = a / spb + 1, b1 = Math.ceil(b / spb);
    return b1 > b0 ? `${b0}–${b1}` : `${b0}`;
  };
  return `<div class="pages">${byBar ? 'Bars' : 'Steps'}
    <button class="ghost" data-act="page" data-pg="${Math.max(0, v.page - 1)}" ${v.page ? '' : 'disabled'} title="Previous page">◀</button>
    ${Array.from({ length: n }, (_, k) => `<button data-act="page" data-pg="${k}" class="${v.page === k ? 'on' : ''}${used.has(k) ? ' has-notes' : ''}"
      title="Steps ${k * PS + 1}–${Math.min(k * PS + PS, pat.length)}${used.has(k) ? '' : ' (empty)'}">${label(k)}</button>`).join('')}
    <button class="ghost" data-act="page" data-pg="${Math.min(n - 1, v.page + 1)}" ${v.page < n - 1 ? '' : 'disabled'} title="Next page">▶</button></div>`;
}

// ---- Feel (humanise): a panel of sliders for the track's feel (model.js cleanFeel/feelNote) ----

export function feelHTML(ti) {
  const t = song.tracks[ti], f = t.feel || { time: 0, vel: 0, shift: 0, push: {} };
  const row = (key, label, min, max, v, help, unit = 'ms') => `<label class="field feel-row" title="${esc(help)}">${label}
    <input type="range" data-act="feel-set" data-k="${key}" min="${min}" max="${max}" value="${v}"><span class="val">${v > 0 && min < 0 ? '+' : ''}${v}${unit ? ` ${unit}` : ''}</span></label>`;
  const drums = isDrums(t) ? lanesOf(ti) : [];
  return `<div class="ai-panel feel-panel">
    <div class="ai-row"><span class="ai-mark">Feel</span><span class="hint tip">Notes are moved and varied as they play; the pattern itself doesn't change. + is late, − is early.</span>
      <span class="spacer"></span><button class="ghost small x" data-act="feel-edit" title="Close">✕</button></div>
    <div class="ai-row feel-rows">
      ${row('time', 'Timing', 0, 40, f.time, 'Each note up to this much early or late, at random')}
      ${row('vel', 'Velocity', 0, 40, f.vel, 'Each note up to this much softer or harder, at random', '')}
      ${row('shift', 'Whole track', -60, 60, f.shift, 'Every note of this track this much early (−) or late (+): behind or ahead of the beat')}
    </div>
    ${drums.length ? `<div class="ai-row feel-rows">${drums.map(n => row(`push:${n}`, esc(laneName(ti, n)), -60, 60, f.push[n] || 0, `${laneName(ti, n)} always this much early (−) or late (+): a lazy snare, pushed hats…`)).join('')}</div>` : ''}
  </div>`;
}
export function setFeel(ti, key, value) {
  const t = song.tracks[ti], f = t.feel ? { ...t.feel, push: { ...t.feel.push } } : { time: 0, vel: 0, shift: 0, push: {} };
  delete f.preset; // changed by hand: "custom"
  if (key.startsWith('push:')) f.push[key.slice(5)] = value; else f[key] = value;
  t.feel = M.cleanFeel(f);
}

// ---- Controller lanes: a MIDI Control Change value per step, e.g. a filter sweep ----

// Common controller names. The XL's knobs send whatever its Global settings assign, so Learn
// (turn a knob on the synth) is the sure way to find one.
const CC_NAMES = { 1: 'Mod wheel', 2: 'Breath', 5: 'Portamento time', 7: 'Volume', 10: 'Pan', 11: 'Expression',
  71: 'Resonance', 72: 'Release', 73: 'Attack', 74: 'Cutoff', 75: 'Decay', 76: 'Vibrato rate', 77: 'Vibrato depth' };
export const ccName = n => CC_NAMES[n] ? `CC ${n} · ${CC_NAMES[n]}` : `CC ${n}`;
export const CC_LIST = [...Object.keys(CC_NAMES).map(Number), ...Array.from({ length: 120 }, (_, n) => n).filter(n => !CC_NAMES[n] && n !== 64 && n !== 0 && n !== 32)];
export let learning = null; // { ti, l }: the lane waiting for a knob to be turned

export function ccHTML(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti), lanes = pat.cc || [];
  const PS = pageSize(ti), start = v.page * PS, drums = isDrums(t);
  const cols = drums ? `76px repeat(${PS}, minmax(${PS > 16 ? 12 : 20}px, 1fr))` : `repeat(${PS}, minmax(${PS > 16 ? 18 : 30}px, 1fr))`;
  const rows = lanes.map((lane, l) => {
    const cells = Array.from({ length: PS }, (_, k) => {
      const i = start + k, set = lane.steps.find(x => x.i === i), shown = set ? set.v : lane.glide ? M.laneValue(lane, i, pat.length) : null;
      const cls = `cc-cell${i % 4 === 0 ? ' beat' : ''}${i >= pat.length ? ' beyond' : ''}${set ? ' set' : ''}`;
      return `<div class="${cls}" data-act="cc-cell" data-l="${l}" data-s="${i}" title="Step ${i + 1}${shown !== null ? `: ${shown}` : ''}">${
        shown !== null ? `<i style="height:${Math.round(shown / 127 * 100)}%"></i>` : ''}</div>`;
    }).join('');
    const isLearning = learning?.ti === ti && learning.l === l;
    return `<div class="cc-head">
        <select data-act="cc-num" data-l="${l}" title="Which controller this lane sends">${options(CC_LIST.map(n => [n, ccName(n)]), lane.cc)}</select>
        <button class="small ${isLearning ? 'on' : 'ghost'}" data-act="cc-learn" data-l="${l}" title="Turn a knob on your keyboard to use the controller it sends">${isLearning ? 'Turn a knob…' : 'Learn'}</button>
        <label class="field" title="Move smoothly from each value you set to the next, instead of jumping"><input type="checkbox" data-act="cc-glide" data-l="${l}" ${lane.glide ? 'checked' : ''}> Glide</label>
        <button class="ghost small" data-act="cc-del" data-l="${l}" title="Remove this lane">✕</button>
      </div>
      <div class="cc-row" style="grid-template-columns:${cols}">${drums ? '<div></div>' : ''}${cells}</div>`;
  }).join('');
  const room = lanes.length < M.MAX_CC_LANES;
  if (!lanes.length && sel.t !== ti) return '';
  return `<div class="cc-lanes">${rows}
    <div class="cc-tools">
      ${room ? `<button class="ghost small" data-act="cc-add" title="Send a MIDI controller (e.g. filter cutoff) from this pattern's steps">+ Controller lane</button>` : ''}
      ${lanes.length ? `<span class="hint tip">Click or drag in a lane to set values (higher = more); ⌥-drag to clear.${t.out === M.COMPUTER
        ? ' Lanes go to MIDI instruments; the computer sound ignores them.' : ''} With Rec on, turning a knob while playing records it.</span>` : ''}
    </div>
  </div>`;
}

// Sets or clears one lane value from a pointer position in a cell.
export function setCC(ti, l, cell, y, clear) {
  const lane = viewPattern(ti).cc?.[l], i = +cell.dataset.s;
  if (!lane) return;
  lane.steps = lane.steps.filter(x => x.i !== i);
  if (!clear) {
    const r = cell.getBoundingClientRect();
    lane.steps.push({ i, v: Math.max(0, Math.min(127, Math.round((1 - (y - r.top) / r.height) * 127))) });
    lane.steps.sort((a, b) => a.i - b.i);
  }
}

// Knob turns from MIDI in: Learn picks up the controller; while recording they go into a lane.
let knobTimer = null;
export function onCC(cc, value, at) {
  if (cc === 64 || cc === 0 || cc === 32 || cc >= 120) return; // pedal, bank select, channel modes
  if (jv?.knobMessage(cc)) return;
  if (learning) {
    const { ti, l } = learning, pat = viewPattern(ti), lane = pat.cc?.[l];
    learning = null;
    if (lane && !pat.cc.some(x => x !== lane && x.cc === cc)) { lane.cc = cc; changed(); toast(`Lane set to ${ccName(cc)}.`, 'ok'); }
    renderTrack(ti);
    return;
  }
  // A computer track's sound: its panel knob, the knob's macro (Tone, Mood, Shape; core/knobs.js), or a setting the
  // sound learned in the Sound Lab. It changes this song's copy of the sound, heard at once; the
  // song itself is updated a moment after the knob stops (every message would be a lot of work).
  const kt = song.tracks[sel.t];
  if (kt?.out === M.COMPUTER && kt.inst) {
    const list = turnKnob(kt.inst.patch, cc, value, macroForCC, panelForCC);
    if (list) {
      const l = labSynths.get(sel.t);
      if (l) { sendChanges(l.synth, list); l.json = JSON.stringify(kt.inst.patch); }
      clearTimeout(knobTimer);
      knobTimer = setTimeout(() => changed({ coalesce: true }), 200);
      return;
    }
  }
  if (!rec.on || !engine.playing) return;
  const ti = sel.t, t = song.tracks[ti], p = engine.positionAt(ti, at);
  if (!p || engine.tickAt(at) < -M.RATES[t.rate] / 2) return;
  const pat = t.patterns[p.pattern];
  let lane = pat.cc?.find(x => x.cc === cc);
  if (!lane) {
    if ((pat.cc?.length || 0) >= M.MAX_CC_LANES) return;
    lane = { cc, glide: true, steps: [] };
    pat.cc = [...(pat.cc || []), lane];
  }
  const i = Math.round(p.step) % pat.length;
  lane.steps = [...lane.steps.filter(x => x.i !== i), { i, v: value }].sort((a, b) => a.i - b.i);
  changed({ coalesce: 'rec' });
  renderTrack(ti);
}

// ---- Drum tracks: a drum-machine grid (one row per drum) and a kit of pads in the step editor ----

const KIT = [[36, 'Kick'], [37, 'Rim'], [38, 'Snare'], [39, 'Clap'], [41, 'Low tom'], [45, 'Mid tom'], [48, 'High tom'],
  [42, 'Closed hat'], [44, 'Pedal hat'], [46, 'Open hat'], [49, 'Crash'], [51, 'Ride'], [56, 'Cowbell'], [70, 'Shaker'],
  [63, 'Conga'], [60, 'Bongo']];
const KIT_NAME = new Map(KIT);
const KIT_ORDER = KIT.map(([n]) => n);
const kitName = n => KIT_NAME.get(n) || M.drumName(n);
// A lane's name: the pad's own name when the track plays an Ostinato Synth kit (lab/drums.js).
const laneName = (ti, n) => song.tracks[ti]?.inst?.patch?.modules?.find(m => m.pads)?.pads?.[n]?.name || kitName(n);
export const isDrums = t => t.mode === 'steps' && M.roleOf(t) === 'drums';

// Rows: the basic kit, every drum the pattern uses, and any the user added.
function lanesOf(ti) {
  const pat = viewPattern(ti), rows = new Set([36, 38, 39, 42, 46, ...(views[ti].lanes || [])]);
  for (const s of pat.steps) if (s.i < pat.length) s.notes.forEach(n => rows.add(n));
  const rank = n => (KIT_ORDER.includes(n) ? KIT_ORDER.indexOf(n) : 1000 + n);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

const LANE_LEN_MAX = 64; // the lane-length menu offers 2 … 64 (polymeter lanes are short)
function lanesHTML(ti) {
  const v = views[ti], pat = viewPattern(ti);
  const PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const at = new Map(pat.steps.map(s => [s.i, s]));
  const cols = Array.from({ length: PS }, (_, k) => start + k);
  const numbers = `<div></div>${cols.map(i => `<div class="lane-num${sel.open && sel.t === ti && sel.i === i ? ' sel' : ''}${i >= pat.length ? ' beyond' : ''}"
    data-act="cell" data-s="${i}" title="Edit step ${i + 1}">${i + 1}</div>`).join('')}`;
  const own = note => (pat.laneLen?.[note] < pat.length ? pat.laneLen[note] : 0);
  const rows = lanesOf(ti).map(note => `<div class="lane-name" data-act="lane-name" data-n="${note}" title="Click to hear it"><span>${esc(laneName(ti, note))}</span>
      <select class="lane-len${own(note) ? ' on' : ''}" data-act="lane-len" data-n="${note}" title="Loop this drum on its own length, so it drifts against the rest (e.g. 7 against 16)">
        <option value="">${pat.length}</option>${Array.from({ length: Math.max(0, Math.min(pat.length, LANE_LEN_MAX + 1) - 2) }, (_, k) => k + 2).concat(own(note) > LANE_LEN_MAX ? [own(note)] : []).reverse().map(n => `<option value="${n}"${own(note) === n ? ' selected' : ''}>${n}</option>`).join('')}</select></div>`
    + cols.map(i => {
      const s = at.get(i), on = !!s && s.notes.includes(note), vel = on ? M.velOf(s, note) : 0;
      const cls = `lane-cell${i % 4 === 0 ? ' beat' : ''}${i >= pat.length || (own(note) && i >= own(note)) ? ' beyond' : ''}${on ? ' on' : ''}${vel >= 110 ? ' accent' : ''}${on && vel < 70 ? ' soft' : ''}${on && s.prob ? ' chance' : ''}`;
      const off = on ? M.offOf(s, note) : 0, pc = Math.round(off * 100);
      const tip = on ? [s.prob && `${s.prob}% chance`, s.rat && `ratchet ×${s.rat}`, pc && `${Math.abs(pc)}% ${pc > 0 ? 'late' : 'early'}`].filter(Boolean).join(', ') : '';
      return `<div class="${cls}${off ? ' shifted' : ''}" data-act="lane" data-n="${note}" data-s="${i}"${off ? ` style="--off:${off}"` : ''}${tip ? ` title="${tip}"` : ''}>${on && s.rat ? s.rat : ''}${offMark(off)}</div>`;
    }).join('')).join('');
  const shown = lanesOf(ti);
  return `${gridBarHTML(ti)}<div class="lanes" style="grid-template-columns:114px repeat(${PS}, minmax(${PS > 16 ? 12 : 20}px, 1fr))">${numbers}${rows}</div>
    <div class="lane-tools">
      <select data-act="lane-add">${options([['', '+ Add a drum…'], ...KIT.filter(([k]) => !shown.includes(k))], '')}</select>
      ${M.hasOffsets(pat) ? `<button class="small" data-act="quantize" title="Put every hit of this pattern back on the grid (clears the timing offsets)">Quantize timing</button>` : ''}
      <span class="hint tip">Click or drag across cells to add or remove hits. ⇧-click a hit for an accent. Click a step number to edit that step (velocity, gate, timing).</span>
    </div>`;
}

// Adds or removes one drum at one step. Steps hold all the drums that hit together.
export function setHit(ti, i, note, on) {
  const pat = viewPattern(ti);
  if (i >= pat.length) return;
  const s = M.stepAt(pat, i);
  if (on) {
    if (!s) M.putStep(pat, i, { notes: [note], vel: 100, gate: 30 });
    else if (!s.notes.includes(note)) s.notes = [...s.notes, note].sort((a, b) => a - b);
  } else if (s) {
    s.notes = s.notes.filter(x => x !== note);
    if (!s.notes.length) M.removeStep(pat, i);
  }
}

export function gridHTML(ti) {
  if (isDrums(song.tracks[ti])) return lanesHTML(ti);
  if (hasRoll(ti)) return rollHTML(ti); // melodic Steps tracks: always the piano roll (Blocks went, Nov 2026)
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti);
  const PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const cover = M.coverMap(pat);
  let cells = '', blocks = '';
  for (let i = start; i < end; i++) {
    const cls = `cell-bg${i % 4 === 0 ? ' beat' : ''}${i >= pat.length ? ' beyond' : ''}${sel.t === ti && sel.i === i && cover[i] < 0 ? ' sel' : ''}`;
    cells += `<div class="${cls}" style="grid-column:${i - start + 1}" data-act="cell" data-s="${i}"><span class="num">${i + 1}</span></div>`;
  }
  for (let i = start; i < Math.min(end, pat.length); i++) {
    const c = cover[i];
    if (c < 0 || (c !== i && i !== start)) continue; // empty, or drawn by the block it belongs to
    const s = M.stepAt(pat, c);
    const fullEnd = Math.min(c + s.len, pat.length), stop = Math.min(fullEnd, end), span = stop - i;
    const drums = M.roleOf(t) === 'drums';
    const label = t.mode === 'pool' ? '♪' : s.notes.length ? [...new Set(s.notes.map(drums ? M.drumName : M.noteName))].join(span > 1 ? ' ' : '<br>') : '—';
    blocks += `<div class="blk${c !== i ? ' cont' : ''}${span === 1 ? ' single' : ''}${s.prob ? ' chance' : ''}${sel.t === ti && sel.i === c ? ' sel' : ''}"
      style="grid-column:${i - start + 1} / span ${span}" data-act="blk" data-s="${c}">
      <span class="num">${c + 1}${s.len > 1 ? ` · ${s.len} steps` : ''}</span>
      ${s.prob || s.rat ? `<span class="badges">${s.prob ? `${s.prob}%` : ''}${s.prob && s.rat ? ' ' : ''}${s.rat ? `×${s.rat}` : ''}</span>` : ''}
      <span class="note"${s.notes.length > 1 && span === 1 && t.mode !== 'pool' ? ' style="font-size:10px;top:15px"' : ''}>${label}</span>
      <div class="vel" style="height:${Math.round(s.vel / 127 * 24)}px"></div>${c === i ? offMark(s.off || 0, span) : ''}
      ${stop === fullEnd ? `<div class="gate" style="left:${(span - 1) / span * 100}%;width:${s.gate / span}%"></div>
        <div class="handle" title="Drag to hold the note longer or shorter"></div>` : ''}
    </div>`;
  }
  return `${gridBarHTML(ti)}<div class="steps${PS > 16 ? ' dense' : ''}" style="grid-template-columns:repeat(${PS}, minmax(${PS > 16 ? 18 : 30}px, 1fr))">${cells}${blocks}</div>`;
}

// ---- the piano roll (melodic Steps tracks) ----
// The pattern as separate notes (model.js rollNotes / setRollNotes): pitch up the side, steps across.
// Click empty space to add a note (drag to draw its length), drag a note to move it, drag its right
// edge to change its length, right-click or ⌥-click to remove it; the lane below sets velocity.
// With a note selected: ↑ ↓ move it a semitone (⇧ an octave), ← → a step, Delete removes it.
// Rows: the zoom you chose (`v.rows`), else fitted once to the pattern's notes (`v.fitRows`, made
// again when another pattern is shown or Fit is pressed), 25 at least. Row height follows, so the
// roll stays about the same height (ROLL_PX).
const ROLL_MIN = 12, ROLL_MAX = 88, ROLL_PX = 420;
export const hasRoll = ti => { const t = song.tracks[ti]; return t.mode === 'steps' && !isDrums(t); };
const rollSpan = ti => { const ns = M.rollNotes(viewPattern(ti)).map(x => x.note); return ns.length ? [Math.min(...ns), Math.max(...ns)] : null; };
export function rollRows(ti) {
  const v = views[ti];
  if (v.rows) return v.rows;
  if (!v.fitRows) { const r = rollSpan(ti); v.fitRows = Math.max(25, Math.min(61, r ? r[1] - r[0] + 9 : 25)); }
  return v.fitRows;
}
const rollRowPx = ti => Math.max(6, Math.min(24, Math.round(ROLL_PX / rollRows(ti))));
export function rollTop(ti) {
  const v = views[ti], R = rollRows(ti);
  if (v.rollTop === null) {
    const r = rollSpan(ti), mid = r ? Math.round((r[0] + r[1]) / 2) : v.lastNote || 60;
    v.rollTop = Math.max(R - 1, Math.min(127, mid + Math.floor(R / 2)));
  }
  return Math.max(R - 1, v.rollTop);
}
function rollHTML(ti) {
  const v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), n = pages(ti), start = v.page * PS, end = start + PS;
  const R = rollRows(ti), rh = rollRowPx(ti), top = rollTop(ti), bottom = top - R + 1, notes = M.rollNotes(pat);
  const rows = Array.from({ length: R }, (_, k) => top - k), black = m => [1, 3, 6, 8, 10].includes(m % 12);
  const above = notes.filter(x => x.note > top).length, below = notes.filter(x => x.note < bottom).length;
  const pct = x => `${(x / PS) * 100}%`, picked = new Set(picksOf(v).map(noteKey)), isSel = x => picked.has(noteKey(x));
  const shown = notes.filter(x => x.i < end && x.i + x.len > start && x.note <= top && x.note >= bottom);
  const keys = rows.map(m => `<div class="rk${black(m) ? ' b' : ''}${M.inScale(m, song.scale) ? '' : ' out'}" data-act="roll-key" data-n="${m}" title="${M.noteName(m)}: click to hear it">${m % 12 === 0 || !black(m) && m === top ? M.noteName(m) : ''}</div>`).join('');
  const lanes = rows.map((m, k) => `<div class="rrow${black(m) ? ' b' : ''}${M.inScale(m, song.scale) ? '' : ' out'}${m % 12 === 0 ? ' c' : ''}" style="top:${(k / R) * 100}%"></div>`).join('');
  const t = song.tracks[ti], rt = M.RATES[t.rate], perBar = M.stepsPerBar(song.meter, rt) || 0;
  const perBeat = Number.isInteger((song.meter.endsWith('/8') ? 48 : 96) / rt) ? (song.meter.endsWith('/8') ? 48 : 96) / rt : 0;
  const lineOf = i => (perBar && i % perBar === 0 ? ' rbar' : perBeat && i % perBeat === 0 ? ' rbeat' : '');
  // Labels only where there's room: beats while up to 24 are shown, bars every 2nd or 4th when many.
  const beatLabels = perBeat && PS / perBeat <= 24, barEvery = perBar ? (PS / perBar > 32 ? 4 : PS / perBar > 16 ? 2 : 1) : 1;
  const label = i => (lineOf(i) === ' rbar' ? (Math.floor(i / perBar) % barEvery ? '' : Math.floor(i / perBar) + 1) : perBar && beatLabels ? `${Math.floor(i / perBar) + 1}.${Math.floor((i % perBar) / perBeat) + 1}` : '');
  const ruler = Array.from({ length: PS }, (_, k) => start + k).filter(i => lineOf(i) && (lineOf(i) === ' rbar' || beatLabels)).map(i =>
    `<span class="${lineOf(i).trim()}" style="left:${pct(i - start)}">${label(i)}</span>`).join('');
  const cols = Array.from({ length: PS }, (_, k) => start + k).map((i, k) => `<div class="rcol${lineOf(i)}${i >= pat.length ? ' beyond' : ''}${sel.open && sel.t === ti && sel.i === i ? ' cursor' : ''}" data-s="${i}" style="left:${pct(k)};width:${pct(1)}"></div>`).join('');
  const blocks = shown.map(x => {
    const a = Math.max(x.i, start), b = Math.min(x.i + x.len, end, pat.length);
    const gate = pat.steps.find(st => st.i === x.i)?.gate ?? 100;
    return `<div class="rn${isSel(x) ? ' sel' : ''}${x.i < start ? ' cont' : ''}" data-i="${x.i}" data-n="${x.note}" title="${M.noteName(x.note)}, step ${x.i + 1}, ${x.len} step${x.len > 1 ? 's' : ''}, velocity ${x.vel}, gate ${gate}%"
      style="left:${pct(a - start)};width:${pct(b - a)};top:${((top - x.note) / R) * 100}%;height:${100 / R}%;--v:${Math.round(45 + 55 * x.vel / 127)}%">${b - a >= 2 && rh >= 12 && PS <= 64 ? `<span>${M.noteName(x.note)}</span>` : ''}${x.i + x.len <= end ? '<i class="rh"></i>' : ''}</div>`;
  }).join('');
  const vels = notes.filter(x => x.i >= start && x.i < end).sort((a, b) => isSel(a) - isSel(b)).map(x =>
    `<div class="rv${isSel(x) ? ' sel' : ''}" style="left:${pct(x.i - start)};width:${pct(1)};height:${(x.vel / 127) * 100}%"><i></i></div>`).join('');
  return `${gridBarHTML(ti)}<div class="piano-roll${rh < 11 ? ' tight' : ''}" style="--c:${COLORS[ti]};--rh:${rh}px">
    <div class="roll-side"><button class="ghost small" data-act="roll-scroll" data-d="${Math.max(6, Math.round(R / 2))}" title="Show higher notes (or ⌥-scroll over the roll)">▲${above ? ` ${above}` : ''}</button>
      <div class="roll-keys" style="--rows:${R}">${keys}</div>
      <button class="ghost small" data-act="roll-scroll" data-d="-${Math.max(6, Math.round(R / 2))}" title="Show lower notes">▼${below ? ` ${below}` : ''}</button></div>
    <div class="roll-main">
      <div class="roll-ruler" aria-hidden="true">${ruler}</div>
      <div class="roll-grid" style="--rows:${R}">${lanes}${cols}${blocks}</div>
      <div class="roll-vel" title="How hard each note is played (velocity): drag a stem up or down, or drag across to draw several. White ones are selected notes (click a note above to select it, ⇧-click or ⇧-drag a box for several, Esc to let go): with notes selected, only they change; otherwise every note starting at that step does."><span class="rv-label">Velocity${picked.size > 1 ? ` · ${picked.size} selected notes` : picked.size ? ' · selected note' : ''}</span>${vels}</div>
    </div>
  </div>
  <div class="lane-tools"><label class="field" title="How long a new note is when you click (drag to draw it longer)">New notes <select data-act="roll-len">${options([1, 2, 3, 4, 6, 8, 12, 16].map(k => [k, `${k} step${k > 1 ? 's' : ''}`]), v.rollLen)}</select></label>
    ${rollVelHTML(ti, notes)}
    <span class="hint tip">Click to add a note (drag to draw it longer), drag a note to move it, drag its end to change its length, right-click to remove it. ⇧-click notes or ⇧-drag a box to select several, ⌘A all; selected notes move, change and delete together (↑ ↓ ← →, Delete, Velocity, Gate).</span></div>`;
}
// The Velocity and Gate boxes under the roll: for the selected notes, else every note in the pattern
// (blank with their range when they differ), each with Make even (all to their average) when they
// differ. Gate is a step's: how much of its last step a note sounds for.
function rollVelHTML(ti, notes) {
  if (!notes.length) return '';
  const v = views[ti], pat = viewPattern(ti), chosen = pickedIn(v, notes), set = chosen.length ? chosen : notes;
  const who = chosen.length > 1 ? `${chosen.length} selected notes` : chosen.length ? 'selected note' : 'all notes';
  const box = (act, label, vals, help) => {
    const lo = Math.min(...vals), hi = Math.max(...vals), avg = Math.round(vals.reduce((x, y) => x + y, 0) / vals.length), unit = act === 'roll-gate' ? '%' : '';
    return `<label class="field" title="${help}">${label}, ${who} <input type="number" data-act="${act}" min="1" max="${act === 'roll-gate' ? 100 : 127}" value="${lo === hi ? lo : ''}" placeholder="${lo}–${hi}${unit}">${unit}</label>
      ${lo === hi ? '' : `<button class="ghost small" data-act="${act}-even" data-v="${avg}" title="Set them all to ${avg}${unit}, their average">Make even (${avg}${unit})</button>`}`;
  };
  const gateOf = x => pat.steps.find(st => st.i === x.i)?.gate ?? 100;
  return box('roll-vel', 'Velocity', set.map(x => x.vel), 'How hard the notes are played, 1-127: type a number to set them all (select notes to set only those)')
    + box('roll-gate', 'Gate', set.map(gateOf), 'How much of its last step each note sounds for, 1-100%: lower is shorter and more detached (select notes to set only those)');
}
// Sets the velocity, or the gate, of the selected notes, else of every note in the pattern. One undo step.
export function setRollVel(ti, vel) {
  vel = Math.max(1, Math.min(127, Math.round(vel)));
  const v = views[ti], pat = viewPattern(ti), notes = M.rollNotes(pat), chosen = pickedIn(v, notes);
  for (const x of chosen.length ? chosen : notes) x.vel = vel;
  M.setRollNotes(pat, notes);
  rollCommit(ti);
}
export function setRollGate(ti, gate) {
  gate = Math.max(1, Math.min(100, Math.round(gate)));
  const v = views[ti], pat = viewPattern(ti), chosen = pickedIn(v, M.rollNotes(pat)), at = new Set(chosen.map(x => x.i));
  for (const st of pat.steps) if (st.notes.length && (!chosen.length || at.has(st.i))) st.gate = gate;
  rollCommit(ti);
}
// A finished piano-roll gesture: one undo step, and redraw.
// The piano roll's selection: v.rollPick lists every selected note ({i, note}); v.rollSel is the last
// one picked, whose step the strip above the grid shows. ⇧/⌘-click adds or takes away a note,
// ⇧-drag on an empty spot selects the notes in a box, ⌘A all of them; moving, arrows, Delete, the
// velocity lane and the Velocity and Gate boxes act on all selected notes.
const picksOf = v => (v.rollSel ? (v.rollPick?.length ? v.rollPick : [v.rollSel]) : []); // no rollSel = nothing selected
const noteKey = x => `${x.i}:${x.note}`;
export function setPicks(ti, list) {
  const v = views[ti];
  v.rollPick = list.map(x => ({ i: x.i, note: x.note }));
  v.rollSel = v.rollPick.at(-1) || null;
  if (v.rollSel) { setSel({ t: ti, i: v.rollSel.i, open: true }); } else sel.open = false;
}
// The selected notes among a list from M.rollNotes.
const pickedIn = (v, notes) => { const k = new Set(picksOf(v).map(noteKey)); return notes.filter(x => k.has(noteKey(x))); };
// Follows a drag until the button comes up. Listening for pointerup alone missed a button let go
// outside this frame (over the top bar, another panel, outside the window): the drag went on, and
// the next time the mouse crossed the piano roll it carried the note along with it (a bass note
// moved seven steps that way). So a move with no button down, a cancelled pointer or the window
// losing focus also ends it.
export function dragUntilUp(move, up, kind = 'pointermove') {
  const end = ev => {
    removeEventListener(kind, follow); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('blur', end);
    up(ev);
  };
  const follow = ev => (ev.buttons === 0 ? end(ev) : move(ev));
  addEventListener(kind, follow); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('blur', end);
}
function rollCommit(ti) { changed(); renderTrack(ti); }

// Keys for the selected note in the piano roll. Returns true when it handled the key.
export function rollKeys(e, ti) {
  const v = views[ti], pat = viewPattern(ti);
  if (!hasRoll(ti) || !v.rollSel) return false;
  const notes = M.rollNotes(pat), group = pickedIn(v, notes), x = group.find(n => n.i === v.rollSel.i && n.note === v.rollSel.note) || group.at(-1);
  if (!x) return false;
  const d = { ArrowUp: [0, e.shiftKey ? 12 : 1], ArrowDown: [0, e.shiftKey ? -12 : -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  if (e.key === 'Delete' || e.key === 'Backspace') { for (const n of group) notes.splice(notes.indexOf(n), 1); v.rollSel = null; }
  else if (e.key === 'Escape') { v.rollSel = null; sel.open = false; renderTrack(ti); return true; }
  else if (d) {
    // The selected notes move together, unless one would leave the pattern or the keyboard.
    if (group.some(n => n.i + d[0] < 0 || n.i + d[0] >= pat.length || n.note + d[1] < 0 || n.note + d[1] > 127)) return true;
    for (const n of group) Object.assign(n, { i: n.i + d[0], note: n.note + d[1], len: Math.min(n.len, pat.length - n.i - d[0]) });
    v.rollPick = group.filter(n => n !== x).concat(x).map(n => ({ i: n.i, note: n.note }));
    v.rollSel = { i: x.i, note: x.note };
    sel.i = x.i;
    if (d[1]) preview(ti, x.note);
    if (x.note > rollTop(ti) || x.note < rollTop(ti) - rollRows(ti) + 1) v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, x.note + Math.floor(rollRows(ti) / 4)));
    if (x.i < v.page * pageSize(ti) || x.i >= (v.page + 1) * pageSize(ti)) v.page = Math.floor(x.i / pageSize(ti));
  } else return false;
  e.preventDefault();
  M.setRollNotes(pat, notes);
  changed({ coalesce: true });
  renderTrack(ti);
  return true;
}

function keyboardHTML(ti, isOn, act) {
  const v = views[ti], keys = [];
  let white = 0;
  for (let n = v.kbdLow; n <= v.kbdLow + 36; n++) {
    const black = [1, 3, 6, 8, 10].includes(n % 12);
    const cls = `${black ? 'b' : 'w'}${isOn(n) ? ' on' : ''}${M.inScale(n, song.scale) ? '' : ' out'}`;
    if (black) keys.push(`<div class="${cls}" data-act="${act}" data-n="${n}" style="left:${white * 18 - 6}px" title="${M.noteName(n)}"></div>`);
    else { keys.push(`<div class="${cls}" data-act="${act}" data-n="${n}" title="${M.noteName(n)}">${n % 12 === 0 ? `<span class="lbl">${M.noteName(n)}</span>` : ''}</div>`); white++; }
  }
  return `<div class="kbd-row">
    <div class="oct"><button class="small" data-act="oct" data-d="12">Oct +</button><button class="small" data-act="oct" data-d="-12">Oct −</button></div>
    <div class="kbd">${keys.join('')}</div>
    <span class="hint">${act === 'pool-key' ? 'Click keys to choose the pool notes,<br>or play them on your keyboard.' : ''}</span>
  </div>`;
}

// A step's timing offset as text: "12% late", "8% early", "on grid" (+ "per drum" when notes differ).
export function offText(s) {
  const pc = Math.round((s.off || 0) * 100);
  return `${pc > 0 ? `${pc}% late` : pc < 0 ? `${-pc}% early` : 'on grid'}${s.no ? ' · own per note' : ''}`;
}
// A small mark inside a cell showing where its hit falls off the grid (nothing when on it).
function offMark(off, span = 1) { return off ? `<i class="off-mark" style="--off:${off};--span:${span}" aria-hidden="true"></i>` : ''; }

// The step strip above the grid: the step you picked (a drum step's number, a note in the piano roll,
// a step of a note pool), only while one is picked; Esc or ✕ closes it. Notes themselves are placed in
// the grid (the piano roll, the drum lanes) and the pool's keyboard, so it has no keyboard of its own.
export const stepOpen = ti => sel.open && sel.t === ti && (!hasRoll(ti) || !!views[ti].rollSel);
export function editorHTML(ti) {
  const t = song.tracks[ti], pat = viewPattern(ti), s = M.stepAt(pat, sel.i), pool = t.mode === 'pool', drums = isDrums(t), roll = hasRoll(ti);
  const what = s && !pool ? s.notes.map(n => (drums ? laneName(ti, n) : M.noteName(n))).join(' ') : '';
  const all = roll && s?.notes.length > 1 ? ` title="These apply to every note starting on this step (${esc(what)})"` : '';
  return `<div class="editor step-strip">
    <span class="title">Step ${sel.i + 1}</span>${what ? `<span class="hint">${esc(what)}</span>` : ''}
    ${pool ? `<label class="field"><input type="checkbox" data-act="e-on" ${s ? 'checked' : ''}> On</label>` : ''}
    ${s ? `
      ${pool ? `<label class="field" title="How many steps the note is held across">Hold <input type="number" data-act="e-len" min="1" max="${M.maxLen(pat, sel.i)}" value="${s.len}"> steps</label>` : ''}
      ${roll ? '' : `<label class="field">Velocity <input type="range" data-act="e-vel" min="1" max="127" value="${s.vel}"> <span class="e-vel">${s.vel}</span></label>`}
      ${drums ? '' : `<label class="field"${all} title="How much of its last step the note sounds for">Gate <input type="range" data-act="e-gate" min="1" max="100" value="${s.gate}"> <span class="e-gate">${s.gate}%</span></label>`}
      <label class="field"${all || ' title="How often this step plays: below 100%, it\'s left out at random"'}>Chance <select data-act="e-prob">${options(M.PROBS.map(p => [p, `${p}%`]), s.prob || 100)}</select></label>
      <label class="field"${all || ' title="Repeat the note this many times across its length (a roll or stutter)"'}>Ratchet <select data-act="e-rat">${options([[1, 'off'], [2, '×2'], [3, '×3'], [4, '×4'], [5, '×5'], [6, '×6'], [8, '×8']], s.rat || 1)}</select></label>
      <label class="field" title="Play this step a little early or late (% of a step), on top of swing: a groove's feel. Double-click to put it back on the grid.">Timing <input type="range" class="e-off-range" data-act="e-off" min="-50" max="50" step="1" value="${Math.round((s.off || 0) * 100)}"> <span class="e-off">${offText(s)}</span></label>`
    : `<span class="hint">Empty step. ${pool ? 'Tick On (or click the step) to make it fire.' : 'Click in a drum\'s row to add a hit.'}</span>`}
    <button class="ghost small x" data-act="e-close" title="Close the step (Esc)">✕</button>
  </div>`;
}

export function poolHTML(ti) {
  const t = song.tracks[ti];
  const notes = poolNotes(ti);
  const shown = notes.length ? M.poolOrder(notes, t.pool.order === 'random' ? 'up' : t.pool.order) : [];
  return `<div class="pool">
    <b>Note pool</b>
    <span class="chips">${shown.length ? [...new Set(shown)].map(n => `<span class="chip" data-n="${n}">${M.noteName(n)}</span>`).join('') : '<span class="pool-empty">No notes yet: this track plays nothing</span>'}</span>
    <label class="field">Order <select data-act="p-order">${options(Object.entries(M.ORDERS), t.pool.order)}</select></label>
    <label class="field" title="Keep playing the last notes after you let go"><input type="checkbox" data-act="p-latch" ${t.pool.latch ? 'checked' : ''}> Latch</label>
    <button class="ghost small" data-act="p-clear">Clear</button>
    <span class="hint">${armed === ti
      ? (t.pool.latch ? '<b>Armed:</b> play notes on your keyboard to set the pool (a new chord replaces it; keys added while holding join it).' : 'The pool is the keys you\'re holding (Latch keeps them after you let go).')
      : `<button class="small" data-act="arm" title="Notes you play on your keyboard go into this track">${icon('arm')} Arm</button> to set the pool from your keyboard, or click notes on the keyboard below.`}
      Steps set the rhythm: click a step to turn it on; each one that fires plays the next pool note.</span>
    ${keyboardHTML(ti, n => t.pool.notes.includes(n), 'pool-key')}
  </div>`;
}

// A note-pool track with steps but no notes in its pool plays nothing: say so when playing starts.
export function warnEmptyPools() {
  const quiet = song.tracks.map((t, ti) => ti).filter(ti => {
    const t = song.tracks[ti];
    return t.mode === 'pool' && !t.pool.notes.length && M.audible(song, ti)
      && M.patternNames(t).some(n => t.patterns[n].steps.length);
  });
  if (quiet.length) toast(`${quiet.map(ti => song.tracks[ti].name).join(', ')} ${quiet.length > 1 ? 'have' : 'has'} no notes in ${quiet.length > 1 ? 'their' : 'its'} note pool, so ${quiet.length > 1 ? 'they play' : 'it plays'} nothing.`);
}

// Moves the playhead highlight without redrawing.
export function paintPlayhead(ti) {
  const el = document.getElementById(`trk-${ti}`);
  if (!el) return;
  el.querySelectorAll('.play, .playing, .cur').forEach(e => e.classList.remove('play', 'playing', 'cur'));
  if (!engine.playing || live.pos[ti] === undefined || live.silent[ti]) return;
  if (live.poolNote[ti] !== undefined) el.querySelector(`.chip[data-n="${live.poolNote[ti]}"]`)?.classList.add('cur');
  if (views[ti].pat !== live.pattern[ti]) return;
  const pos = live.pos[ti], cover = M.coverMap(viewPattern(ti));
  el.querySelectorAll(`.lane-cell[data-s="${pos}"], .lane-num[data-s="${pos}"], .rcol[data-s="${pos}"]`).forEach(c => c.classList.add('play'));
  if (cover[pos] >= 0) el.querySelector(`.blk[data-s="${cover[pos]}"]`)?.classList.add('playing');
  else el.querySelector(`.cell-bg[data-s="${pos}"]`)?.classList.add('play');
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initEditor() {
  onTracks('pointerdown', e => {
    const grid = e.target.closest('.roll-grid');
    if (!grid || e.button !== 0) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), start = v.page * PS, top = rollTop(ti), R = rollRows(ti);
    const r = grid.getBoundingClientRect(), at = ev => ({ col: Math.floor((ev.clientX - r.left) / (r.width / PS)), row: Math.floor((ev.clientY - r.top) / (r.height / R)) });
    const notes = M.rollNotes(pat), el = e.target.closest('.rn'), p0 = at(e), adding = e.shiftKey || e.metaKey || e.ctrlKey;
    let target = el && notes.find(x => x.i === +el.dataset.i && x.note === +el.dataset.n), mode = target ? (e.target.classList.contains('rh') ? 'resize' : 'move') : 'draw';
    if (target && e.altKey) { notes.splice(notes.indexOf(target), 1); M.setRollNotes(pat, notes); v.rollSel = null; rollCommit(ti); return; }
    // ⇧/⌘-click a note: in or out of the selection.
    if (target && adding) {
      const list = picksOf(v).filter(x => noteKey(x) !== noteKey(target));
      setPicks(ti, list.length < picksOf(v).length ? list : [...list, target]);
      if (v.rollSel) preview(ti, target.note);
      renderTrack(ti);
      return;
    }
    // ⇧/⌘-drag on an empty spot: a box; the notes it touches join the selection.
    if (!target && adding) {
      const band = document.createElement('div');
      band.className = 'roll-band';
      grid.append(band);
      const before = picksOf(v);
      let box = null;
      const show = ev => {
        const p = at(ev), c0 = Math.min(p0.col, p.col), c1 = Math.max(p0.col, p.col), r0 = Math.min(p0.row, p.row), r1 = Math.max(p0.row, p.row);
        box = { i0: start + c0, i1: start + c1, hi: top - r0, lo: top - r1 };
        Object.assign(band.style, { left: `${(c0 / PS) * 100}%`, width: `${((c1 - c0 + 1) / PS) * 100}%`, top: `${(r0 / R) * 100}%`, height: `${((r1 - r0 + 1) / R) * 100}%` });
      };
      show(e);
      dragUntilUp(show, () => {
        band.remove();
        const inBox = notes.filter(x => x.i <= box.i1 && x.i + x.len > box.i0 && x.note <= box.hi && x.note >= box.lo);
        const have = new Set(before.map(noteKey));
        setPicks(ti, [...before, ...inBox.filter(x => !have.has(noteKey(x)))]);
        renderTrack(ti);
      });
      return;
    }
    if (!target) {
      const i = start + p0.col, note = top - p0.row;
      if (i >= pat.length || note < 0 || note > 127) return;
      target = { i, note, len: Math.min(v.rollLen, pat.length - i), vel: 100 };
      notes.push(target);
      M.setRollNotes(pat, notes);
    }
    // Pressing a selected note keeps the selection (to move them all); any other note is selected alone.
    const group = mode === 'move' && picksOf(v).length > 1 && picksOf(v).some(x => noteKey(x) === noteKey(target)) ? pickedIn(v, notes) : [target];
    if (group.length > 1) { v.rollPick = [...picksOf(v).filter(x => noteKey(x) !== noteKey(target)), { i: target.i, note: target.note }]; v.rollSel = v.rollPick.at(-1); setSel({ t: ti, i: target.i, open: true }); }
    else setPicks(ti, [target]);
    const orig = { ...target }, origs = group.map(x => ({ ...x }));
    let moved = mode === 'draw';
    v.lastNote = target.note;
    preview(ti, target.note);
    refreshGrid(ti);
    const move = ev => {
      const p = at(ev);
      if (mode === 'move') {
        // The whole group moves by the same steps and semitones, held inside the pattern and the keyboard.
        const lo = Math.min(...origs.map(o => o.i)), hi = Math.max(...origs.map(o => o.i)), nlo = Math.min(...origs.map(o => o.note)), nhi = Math.max(...origs.map(o => o.note));
        const di = Math.max(-lo, Math.min(pat.length - 1 - hi, p.col - p0.col)), dn = Math.max(-nlo, Math.min(127 - nhi, p0.row - p.row));
        if (orig.i + di === target.i && orig.note + dn === target.note) return;
        if (orig.note + dn !== target.note) preview(ti, orig.note + dn);
        group.forEach((x, k) => { const o = origs[k]; Object.assign(x, { i: o.i + di, note: o.note + dn, len: Math.min(o.len, pat.length - o.i - di) }); });
        v.rollPick = group.filter(x => x !== target).concat(target).map(x => ({ i: x.i, note: x.note }));
      } else {
        const len = Math.max(1, Math.min(start + p.col - target.i + 1, pat.length - target.i));
        if (len === target.len) return;
        target.len = len;
        v.rollPick = [{ i: target.i, note: target.note }];
      }
      moved = true;
      v.rollSel = { i: target.i, note: target.note };
      sel.i = target.i;
      M.setRollNotes(pat, notes);
      refreshGrid(ti);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (mode !== 'move' && moved) v.rollLen = target.len;
      if (moved) rollCommit(ti); else renderTrack(ti);
    };
    dragUntilUp(move, up);
  });
  onTracks('contextmenu', e => {
    const el = e.target.closest('.roll-grid .rn');
    if (!el) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, pat = viewPattern(ti);
    M.setRollNotes(pat, M.rollNotes(pat).filter(x => !(x.i === +el.dataset.i && x.note === +el.dataset.n)));
    views[ti].rollSel = null;
    rollCommit(ti);
  });
  // Velocity: drag over the lane; the notes of the stem nearest the pointer (or just the selected note,
  // drawn white) follow it. Stems stand where their notes start, on a step's left edge, so the nearest
  // stem is taken, not the step the pointer is over (that picked the stem to the left of the one pointed at).
  onTracks('pointerdown', e => {
    const lane = e.target.closest('.roll-vel');
    if (!lane) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, v = views[ti], pat = viewPattern(ti), PS = pageSize(ti), start = v.page * PS, r = lane.getBoundingClientRect();
    const set = ev => {
      const i = start + Math.max(0, Math.min(PS - 1, Math.round((ev.clientX - r.left) / (r.width / PS)))), vel = Math.max(1, Math.min(127, Math.round((1 - (ev.clientY - r.top) / r.height) * 127)));
      const notes = M.rollNotes(pat), here = notes.filter(x => x.i === i), chosen = pickedIn(v, notes);
      // With notes selected only those change; others at that step are left alone.
      const these = chosen.length ? here.filter(x => chosen.includes(x)) : here;
      if (!these.length) return;
      for (const x of these) x.vel = vel;
      M.setRollNotes(pat, notes);
      refreshGrid(ti);
    };
    set(e);
    const up = () => { removeEventListener('pointermove', set); removeEventListener('pointerup', up); rollCommit(ti); };
    dragUntilUp(set, up);
  });
  onTracks('wheel', e => {
    // Only with ⌥ (move up and down) or ⌘/Ctrl (zoom across; a trackpad pinch comes as Ctrl): a plain
    // scroll over the roll scrolls the page (it used to be caught here).
    const over = (e.altKey || e.metaKey || e.ctrlKey) && e.target.closest('.roll-grid, .roll-keys, .roll-ruler');
    if (!over || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    const ti = +trackEl(e).dataset.t, v = views[ti];
    if (e.metaKey || e.ctrlKey) {
      v.zoomAcc = (v.zoomAcc || 0) + e.deltaY;
      if (Math.abs(v.zoomAcc) < 40) return;
      zoomX(ti, v.zoomAcc < 0 ? 1 : -1);
      v.zoomAcc = 0;
      return;
    }
    v.rollTop = Math.max(rollRows(ti) - 1, Math.min(127, rollTop(ti) + (e.deltaY < 0 ? 2 : -2)));
    refreshGrid(ti);
  }, { passive: false });
  onTracks('change', e => {
    if (e.target.dataset.act === 'roll-vel') { const n = +e.target.value; if (e.target.value !== '' && n >= 1) setRollVel(+trackEl(e).dataset.t, n); return; }
    if (e.target.dataset.act === 'roll-gate') { const n = +e.target.value; if (e.target.value !== '' && n >= 1) setRollGate(+trackEl(e).dataset.t, n); return; }
    if (e.target.dataset.act !== 'roll-len') return;
    views[+trackEl(e).dataset.t].rollLen = +e.target.value;
  });
}

// For the other parts of the page, which change these.
export function setLearning(v) { return (learning = v); }
