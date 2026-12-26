// Arrange's timeline: sections left to right, a row per track, the ruler and the loop region, and the editor's head.
import { icon } from '../../core/icons.js';
import { openSound } from './start.js';
import * as M from '../model.js';
import * as synth from '../testsynth.js';
import { typeOf } from '../../lab/sounds.js';
import * as CH from '../chords.js';
import { portLabel } from '../../core/midiports.js';
import { openSoundPicker } from '../../core/soundpicker.js';
import { changed, current, engine, outputs, play, renderTop, song, views } from '../ui.js';
import { $, COLORS, esc, onSong, toast } from './common.js';
import { armed, clipboard, live, prefs, savePrefs, sel } from './state.js';
import { ccHTML, dragUntilUp, editorHTML, feelHTML, gridHTML, isDrums, paintPlayhead, poolHTML, stepOpen, syncViews, viewPattern } from './editor.js';
import { postSeqState } from './recorder.js';
import { editorSound, isXLOut, liveSound, preview } from './sounds.js';
import { secName, takesRowHTML } from './record.js';
import { followText, renderChords } from './chords.js';
import { panText, pct, renderMixer } from './mixer.js';
import { aiHTML, ideasHTML } from './ideas.js';
import { barWords, edit, select } from './edit.js';
import { freezeButton } from './freeze.js';

// ---- the arrangement timeline: the song's sections left to right, each as wide as its bars ----
// Rows: the sections (click one to edit it in the bar above), bar numbers, the chord on each bar
// (when there's a chord track), and each track's pattern per section (click to change it; faint
// marks show where a shorter pattern starts again). While the song plays a line shows where it is.
export let songSel = 0; // the section whose settings show when a section's name is clicked
export let edSec = 0; // the section of the box open in the editor (with sel.t, the track)
export const TL_LABEL = 196; // the timeline's first column: track names and their controls
export let loopSec = null; // the Jam view: the section it repeats (engine.loopSection), or null; Arrange uses the loop region
// The loop region (song.loop, docs/recording-design.md): any beat to any beat of the song, in song
// ticks, played over and over in Arrange. Set by dragging on the bar ruler, ⟳ Loop it / ⌥L on a
// section, or Loop this box on a box's right-click; ✕ on its band (or ⌥L again) clears it.
export const songOffs = () => engine.secOffsets(song);
export const region = () => (prefs.view === 'jam' ? null : song.loop || null);
export const syncLoop = () => engine.setLoop(region());
export const secRange = si => { const o = songOffs(); return { from: o[si], to: o[si + 1] }; };
const sameRange = (a, b) => !!a && !!b && a.from === b.from && a.to === b.to;
export const regionIsSection = si => sameRange(region(), secRange(si));
// A song tick as "bar.beat" from the top of the song ("5", "5.3").
export function songBarPos(tick) {
  const o = songOffs();
  let si = 0;
  while (si < song.song.length - 1 && o[si + 1] <= tick) si++;
  const before = secStarts()[si];
  return barPos(tick - o[si], si).replace(/^(\d+)/, m => String(+m + before));
}
export function setRegion(r, { say = true } = {}) {
  const next = r ? M.cleanLoopRegion(r, song.song, song.meter).loop || null : null;
  if (sameRange(next, song.loop) || (!next && !song.loop)) return;
  if (next) song.loop = next; else delete song.loop;
  syncLoop();
  changed();
  renderSong();
  if (insp === 'section') renderInspector();
  if (say) toast(next ? `Looping bar ${songBarPos(next.from)} to ${songBarPos(next.to)} (✕ on the band, or ⌥L, to play the song through).` : 'The song plays through again.');
}
const secStarts = () => { let a = 0; return song.song.map(s => { const at = a; a += s.bars; return at; }); };
export function renderSong() {
  const el = $('#song');
  el.hidden = !prefs.songOpen;
  $('#song-col').textContent = prefs.songOpen ? '▾' : '▸';
  songSel = Math.min(songSel, song.song.length - 1);
  edSec = Math.min(edSec, song.song.length - 1); // also while the timeline is folded (the editor uses it)
  if (loopSec !== null && loopSec >= song.song.length) loopSec = null;
  engine.loopSection = loopSec;
  if (song.loop) { const c = M.cleanLoopRegion(song.loop, song.song, song.meter).loop; if (!c) delete song.loop; else song.loop = c; } // sections changed under it
  syncLoop();
  if (!prefs.songOpen) { paintSong(); return; }
  const starts = secStarts(), total = starts.at(-1) + song.song.at(-1).bars, sec = song.song[songSel];
  const bw = Math.max(26, Math.min(90, Math.floor(((el.clientWidth || 900) - TL_LABEL - 20) / total)));
  const col = b => b + 2, prog = song.chords ? CH.progression(song.chords).bars : [];
  const barOpts = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].concat(sec.bars).filter((n, k, a) => a.indexOf(n) === k).sort((a, b) => a - b);
  const secRow = song.song.map((x, i) => `<button class="tl-sec${i === songSel ? ' sel' : ''}${regionIsSection(i) ? ' looping' : ''}" data-act="sec-pick" data-sec="${i}" style="grid-column:${col(starts[i])} / span ${x.bars}"
      title="${esc(x.name || `Section ${i + 1}`)}: ${x.bars} bar${x.bars > 1 ? 's' : ''}${x.meter ? ` of ${x.meter}` : ''}">${regionIsSection(i) ? '⟳ ' : ''}${esc(x.name || `Section ${i + 1}`)}${x.meter ? ` <small>${x.meter}</small>` : ''}</button>`).join('');
  const r = region(), offs = songOffs(), barOf = b => { let si = 0; while (si < song.song.length - 1 && starts[si + 1] <= b) si++; return offs[si] + (b - starts[si]) * M.barTicks(M.meterAt(song, si)); };
  const inLoop = b => !!r && barOf(b) < r.to && barOf(b + 1) > r.from;
  const beatsIn = b => { let si = 0; while (si < song.song.length - 1 && starts[si + 1] <= b) si++; return +M.meterAt(song, si).split('/')[0]; };
  const barRow = Array.from({ length: total }, (_, b) => `<div class="tl-bar${starts.includes(b) ? ' first' : ''}${inLoop(b) ? ' loop' : ''}" style="grid-column:${col(b)};--beats:${beatsIn(b)}" title="Drag along the bar numbers to loop that part of the song (snaps to the Snap menu: bars or beats; ⌥ = beats)">${b + 1}</div>`).join('');
  const chordRow = prog.length ? `<button class="tl-label" data-act="open-chords" title="The chord track (open it to change it)">Chords</button>` + Array.from({ length: total }, (_, b) => {
    const cs = prog[b % prog.length].map(c => (c ? c.name : 'N.C.'));
    return `<div class="tl-chord${starts.includes(b) ? ' first' : ''}" style="grid-column:${col(b)}" title="Bar ${b + 1}: ${esc(cs.join(' '))}">${esc(cs.join(' '))}</div>`;
  }).join('') : '';
  const trackRows = song.tracks.map((t, ti) => tlRowHTML(ti) + song.song.map((x, i) => cellHTML(ti, i, col(starts[i]))).join('') + takesRowHTML(ti, bw)).join('');
  const loopBand = loopBandHTML(r, bw);
  const html = `<div class="timeline-wrap"><div class="timeline" style="grid-template-columns:${TL_LABEL}px repeat(${total}, ${bw}px);--bw:${bw}px">
      <div class="tl-label tl-ruler-label" title="Drag along the ruler to loop that part of the song">${r ? 'Loop' : 'Drag to loop ⟷'}</div>${barRow}<div class="tl-label">Sections</div>${secRow}${chordRow}${trackRows}${autoHTML(total, bw)}
      ${loopBand}<div class="tl-head" id="tl-head" hidden></div></div></div>
    <div class="hint tip">Click a track's box to open it in the editor below (– = silent there), or a section's name for its settings. Drag along the bar numbers to loop any part of the song. Patterns shorter than their section repeat within it (⟳ where each pass starts). Drag a box's ends to crop it and its middle to move it, within its section. A bar is ${barWords(song.meter)}${song.song.some(x => x.meter) ? ', or as its section says' : ''}. The song repeats from the top.</div>`;
  // Only when something changed: tracks redraw while playing (page turns), and a redraw would close
  // a menu open in the timeline and reset its scroll.
  if (html !== el._html) {
    const sx = el.querySelector('.timeline-wrap')?.scrollLeft || 0;
    el.innerHTML = html;
    el._html = html;
    const w = el.querySelector('.timeline-wrap');
    if (w) w.scrollLeft = sx;
  }
  paintSong();
  const dup = $('#tl-dup-sec');
  if (dup) { dup.textContent = `Duplicate “${secName(songSel)}”`; dup.disabled = song.song.length >= M.MAX_SECTIONS; }
  if (insp === 'section') renderInspector();
}

// A track's box in a section: the part of the section it's heard in (`.tl-box`, its edges dragged
// to crop it, its middle to move it; M.clipOf), the notes drawn small, a mark (⟳) where the pattern
// starts again, and the fill in the last bar.
export function cellHTML(ti, i, column) {
  const t = song.tracks[ti], x = song.song[i], p = x.play[ti], f = x.fill?.[ti], open = edSec === i && sel.t === ti && insp === 'track';
  const len = x.bars * M.barTicks(M.meterAt(song, i)), c = p ? M.clipOf(x, ti, len) : null, from = c?.from ?? 0, to = c?.to ?? len, shift = c?.shift ?? 0;
  const pct = v => `${Math.round(v / len * 10000) / 100}%`;
  const pat = p && t.patterns[p], span = pat && pat.length ? M.spanOf(pat, M.RATES[t.rate]) : 0;
  let reps = '';
  if (span && span < to - from) {
    for (let a = shift + Math.ceil((from - shift) / span) * span; a < to && reps.length < 20000; a += span) if (a > from) reps += `<i class="tl-rep" style="left:${pct(a)}"></i>`;
  }
  const where = c ? `, heard from bar ${barPos(from, i)} to ${barPos(to, i)}${shift ? `, its notes moved ${barLen(shift, i)} ${shift > 0 ? 'later' : 'earlier'}` : ''}` : '';
  return `<button class="tl-cell${p ? ' has-box' : ' rest'}${c ? ' clipped' : ''}${f ? ' has-fill' : ''}${open ? ' open' : ''}" data-act="cell" data-sec="${i}" data-t="${ti}" style="grid-column:${column} / span ${x.bars};--c:${COLORS[ti]}"
    title="${esc(t.name)} in ${esc(x.name || `section ${i + 1}`)}: ${p ? `pattern ${p}${where}` : 'silent'}${f ? `, then fill ${f} in the last bar` : ''}. Click to open it in the editor${p ? '; drag its ends to crop it, its middle to move it (⌥ = no snapping)' : ''}">${p ? `<div class="tl-box" style="left:${pct(from)};width:${pct(to - from)}"><b class="tl-h l"></b><b class="tl-h r"></b></div>` : ''}${p || f ? cellNotesSVG(ti, i) : ''}${reps}<span style="${p ? `margin-left:${pct(from)}` : ''}">${p || '–'}</span>${f ? `<b class="tl-fill" style="left:${((x.bars - 1) / x.bars) * 100}%">${f} fill</b>` : ''}</button>`;
}
// A position in a section (ticks) as a bar number with beats ("3", "2.3"), and a length in words.
function barPos(tk, si) {
  const bar = M.barTicks(M.meterAt(song, si)), beat = bar / +M.meterAt(song, si).split('/')[0], b = Math.floor(tk / bar), r = tk - b * bar;
  return r ? `${b + 1}.${Math.round(r / beat * 100) / 100 + 1}` : `${b + 1}`;
}
function barLen(tk, si) {
  const bar = M.barTicks(M.meterAt(song, si)), beat = bar / +M.meterAt(song, si).split('/')[0], a = Math.abs(tk);
  return a % bar === 0 ? `${a / bar} bar${a / bar > 1 ? 's' : ''}` : a % beat === 0 ? `${a / beat} beat${a / beat > 1 ? 's' : ''}` : `${a} ticks`;
}

// The loop region's band over the timeline (a ✕ at its top right clears it).
export function tickPx(tick, bw) {
  const o = songOffs(), starts = secStarts();
  let si = 0;
  while (si < song.song.length - 1 && o[si + 1] <= tick) si++;
  return TL_LABEL + (starts[si] + (tick - o[si]) / M.barTicks(M.meterAt(song, si))) * bw;
}
function loopBandHTML(r, bw) {
  if (!r) return '';
  const l = tickPx(r.from, bw), w = Math.max(4, tickPx(r.to, bw) - l);
  return `<div class="tl-loop" style="left:${l}px;width:${w}px" title="Looping bar ${songBarPos(r.from)} to ${songBarPos(r.to)}"><button class="tl-loop-x" data-act="loop-clear" title="Stop looping: the song plays through (⌥L)">✕</button></div>`;
}
// A song tick under the pointer on the timeline, snapped to bars or beats (the Snap menu; ⌥ = beats).
export function tickAtX(clientX, timeline, bw, alt) {
  const bf = Math.max(0, (clientX - timeline.getBoundingClientRect().left - TL_LABEL) / bw), starts = secStarts(), o = songOffs();
  let si = 0;
  while (si < song.song.length - 1 && starts[si + 1] <= bf) si++;
  const bar = M.barTicks(M.meterAt(song, si)), unit = !alt && (prefs.snap || 'beat') === 'bar' ? bar : bar / +M.meterAt(song, si).split('/')[0];
  const within = Math.max(0, Math.min(song.song[si].bars * bar, Math.round((bf - starts[si]) * bar / unit) * unit));
  return Math.min(o.at(-1), o[si] + within);
}

// A track's row on the timeline: its name and sound (click: open it in the editor; the sound: choose
// another), Arm, Mute and Solo.
function tlRowHTML(ti) {
  const t = song.tracks[ti], muted = !M.audible(song, ti);
  const missing = t.out !== M.COMPUTER && !outputs().some(p => p.name === t.out);
  const snd = t.out === M.COMPUTER ? (t.inst ? t.inst.name : `${t.voice} (test voice)`)
    : isXLOut(t.out) ? (t.sound?.name || 'XL: no sound kept') : `${t.out}${missing ? ' (not connected)' : ''} · ch ${t.ch}${t.program != null ? ` · program ${t.program + 1}` : ''}`;
  return `<div class="tl-label tl-track${sel.t === ti ? ' sel' : ''}${muted ? ' muted' : ''}${armed === ti ? ' armed' : ''}">
    <span class="tl-id"><button class="tl-nm" data-act="tl-track" data-t="${ti}" title="Open ${esc(t.name)} in the editor"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}</button>
      <button class="tl-snd${missing ? ' missing' : ''}" data-act="tl-sound" data-t="${ti}" data-tsound="${ti}" title="${esc(t.name)} plays ${esc(snd)}. Click to choose another sound">${esc(snd)}</button></span>
    <span class="ms">${freezeButton(ti)}
      <button data-act="tl-arm" data-t="${ti}" class="${armed === ti ? 'arm-on' : ''}" title="${armed === ti ? 'Armed: notes you play go into this track. Click to disarm.' : 'Arm: notes you play on your keyboard go into this track (steps when stopped, the note pool when latched, takes with ● Rec while playing)'}">${icon('arm')}</button>
      <button data-act="tl-mute" data-t="${ti}" class="${t.mute ? 'm-on' : ''}" title="Mute: silence this track">M</button>
      <button data-act="tl-solo" data-t="${ti}" class="${t.solo ? 's-on' : ''}" title="Solo: hear only soloed tracks">S</button>
    </span></div>`;
}

// The notes a track plays in a section, drawn small in its box: the pattern repeated across the
// section (and the fill in its last bar). Drums one row per drum, other tracks by pitch.
function cellNotesSVG(ti, si) {
  const t = song.tracks[ti], x = song.song[si], bar = M.barTicks(M.meterAt(song, si)), len = x.bars * bar;
  const f = x.fill?.[ti] && t.patterns[x.fill[ti]], body = f ? len - bar : len, parts = [];
  const draw = (pat, from, to, base = from) => {
    const span = pat && M.spanOf(pat, M.RATES[t.rate]);
    if (!span || !pat.length) return;
    const st = span / pat.length;
    const notes = t.mode === 'pool' ? pat.steps.filter(s => s.i < pat.length).map(s => ({ i: s.i, len: s.len || 1, note: null, off: s.off }))
      : M.rollNotes(pat);
    for (let k = base + Math.floor((from - base) / span) * span; k < to && parts.length < 3000; k += span) {
      for (const n of notes) {
        const a = k + (n.i + (n.off || 0)) * st;
        if (a >= to || a < from) continue;
        parts.push({ a, w: Math.max(st * 0.5, Math.min(n.len * st - st * 0.15, to - a)), note: n.note });
      }
    }
  };
  const c = x.play[ti] ? M.clipOf(x, ti, len) : null;
  draw(x.play[ti] && t.patterns[x.play[ti]], c ? c.from : 0, Math.min(body, c ? c.to : len), c ? c.shift : 0);
  if (f) draw(f, body, len);
  if (!parts.length) return '';
  const pitched = parts.filter(q => q.note !== null).map(q => q.note);
  let y, h;
  if (isDrums(t)) {
    const rows = [...new Set(pitched)].sort((a, b) => a - b), rh = 88 / Math.max(rows.length, 4);
    h = Math.min(18, rh * 0.85);
    y = n => 94 - (rows.indexOf(n) + 1) * rh;
  } else {
    let lo = Math.min(...pitched), hi = Math.max(...pitched);
    if (hi - lo < 12) { const mid = (lo + hi) / 2; lo = mid - 6; hi = mid + 6; }
    h = 14;
    y = n => (n === null ? 43 : 4 + (hi - n) / (hi - lo) * 78);
  }
  const r = v => Math.round(v * 10) / 10;
  return `<svg class="tl-notes" viewBox="0 0 ${len} 100" preserveAspectRatio="none" aria-hidden="true">${parts.map(q => `<rect x="${r(q.a)}" y="${r(y(q.note))}" width="${r(q.w)}" height="${h}"/>`).join('')}</svg>`;
}

// The editor's heading: which track and section it shows, the pattern the section plays (a menu,
// with a new or copied one), where the playhead is in it, and whether other sections play the same
// pattern (Just this section makes it a copy). In Loop patterns mode: the pattern buttons.
export let edFill = false; // the editor shows the section's fill (last bar) instead of its pattern
function edWhere() {
  const x = song.song[edSec];
  if (!x) return '';
  return engine.playing && engine.mode === 'song' && live.section === edSec ? `bar ${live.bar + 1} of ${x.bars}` : `${x.bars} bar${x.bars > 1 ? 's' : ''}`;
}
function edMenusHTML(ti) {
  return `<span class="ed-menus">
    <button class="ghost small${edMenu === 'track' ? ' on' : ''}" data-act="ed-menu" data-m="track" aria-haspopup="true" title="This track's name, role, sound, rate and feel">Track ▾</button>
    <button class="ghost small${edMenu === 'pattern' ? ' on' : ''}" data-act="ed-menu" data-m="pattern" aria-haspopup="true" title="Pattern ${views[ti].pat}: length, ideas, copy and paste">Pattern ▾</button>
    ${edMenu === 'track' ? trackMenuHTML(ti) : edMenu === 'pattern' ? patMenuHTML(ti) : ''}</span>`;
}
// Sections other than si that play the same pattern as si for this track (names), or null.
export function boxShared(ti, si) {
  const x = song.song[si], p = x?.play[ti];
  if (!p) return null;
  const u = M.patternUses(song, ti, p);
  const others = [...u.sections.filter(k => k !== si).map(secName), ...u.fills.map(k => `${secName(k)} (fill)`)];
  return others.length ? others : null;
}
function edHeadHTML(ti) {
  const t = song.tracks[ti];
  const who = `<span class="dot" style="background:${COLORS[ti]}"></span><b>${esc(t.name)}</b>`;
  const si = edSec, x = song.song[si], p = x.play[ti], fill = x.fill?.[ti];
  const others = boxShared(ti, si);
  const names = M.patternNames(t);
  return `<div class="ed-head">${who}<span class="dim">in</span><b>${esc(secName(si))}</b>
    <label class="field" title="The pattern ${esc(t.name)} plays in ${esc(secName(si))}">plays <select data-act="ed-plays">
      ${options([['', 'silent'], ...names.map(n => [n, `pattern ${n}`]), ['__new', '+ New pattern'], ...(p ? [['__copy', `+ Copy of ${p}`]] : [])], p || '')}</select></label>
    ${fill ? `<span class="seg-btn" title="This section plays another pattern in its last bar"><button data-act="ed-fill" data-f="0" class="${edFill ? '' : 'on'}"${p ? '' : ' disabled'}>${p ? `Pattern ${p}` : 'silent'}</button><button data-act="ed-fill" data-f="1" class="${edFill ? 'on' : ''}">Fill ${fill}</button></span>` : ''}
    ${others && !edFill ? `<button class="ghost small shared" data-act="ed-own" title="Pattern ${p} also plays in ${esc(others.join(', '))}, so changes here change it there too. Click to give ${esc(secName(si))} its own copy">also in ${esc(others.length > 2 ? `${others.length} sections` : others.join(', '))} · make it this section's own</button>` : ''}
    ${lengthHTML(ti)}
    ${isDrums(t) ? '' : `<span class="seg-btn" title="Steps: each step plays the notes written in it. Note pool: the steps are only the rhythm, and each one plays the next note of a set of notes you choose (Order: up, down, up-down, as played, random)">
      <button data-act="mode" data-m="steps" class="${t.mode === 'steps' ? 'on' : ''}">Steps</button><button data-act="mode" data-m="pool" class="${t.mode === 'pool' ? 'on' : ''}">Note pool</button></span>`}
    <span class="ed-where" id="ed-where">${edWhere()}</span>
    <span class="spacer"></span>
    <label class="field" title="While playing, the editor moves to the section that's playing (and turns long patterns' pages)"><input type="checkbox" data-act="ed-follow"${prefs.follow ? ' checked' : ''}> Follow</label>
    ${edMenusHTML(ti)}
  </div>`;
}

// The shown pattern's length, in bars, in the editor's heading (exact steps stay in Pattern ▾).
// Says when the pattern repeats in the section or is longer than it.
function lengthHTML(ti) {
  const t = song.tracks[ti], x = song.song[edSec], p = x && (edFill && x.fill?.[ti] ? x.fill[ti] : x.play[ti]);
  if (!p || !M.hasPattern(t, p)) return '';
  const pat = t.patterns[p], spb = M.stepsPerBar(x.meter || song.meter, M.RATES[t.rate]);
  if (!spb) return '';
  const secBars = x.bars;
  const bars = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, secBars].filter((n, k, a) => a.indexOf(n) === k && n * spb <= M.MAX_STEPS).sort((a, b) => a - b);
  const list = bars.map(n => [n * spb, `${n} bar${n > 1 ? 's' : ''}${n === secBars ? ' (the section)' : ''}`]);
  if (pat.length % spb) list.push([pat.length, `${pat.length} steps`]);
  const patBars = pat.length / spb, note = edFill ? ''
    : patBars < secBars ? `<span class="dim" title="A pattern shorter than its section starts again until the section ends">plays ${Number.isInteger(secBars / patBars) ? `${secBars / patBars}×` : 'again and again'}</span>`
    : patBars > secBars ? `<span class="warn-text" title="The section ends before the pattern does, so its last part isn't heard here. Make the pattern shorter, or the section longer (click its name on the timeline).">longer than the section: only ${secBars} bar${secBars > 1 ? 's' : ''} heard</span>` : '';
  return `<label class="field" title="How long pattern ${p} is (Pattern ▾ has the exact number of steps)">Length <select data-act="len">${options(list, pat.length)}</select></label>${note}`;
}

// The panel's section part: the section picked on the timeline (songSel). Inside #insp-sec, which
// the song's own handlers (onSong) listen to.
function secPanelHTML() {
  const sec = song.song[songSel];
  const barOpts = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].concat(sec.bars).filter((n, k, a) => a.indexOf(n) === k).sort((a, b) => a - b);
  return `<div class="sec-tools">
      <b>Section ${songSel + 1}</b>
      <input data-act="sec-name" maxlength="24" spellcheck="false" placeholder="Name it (Intro, Verse…)" value="${esc(sec.name || '')}">
      <label class="field">Bars <select data-act="bars" data-sec="${songSel}">${barOpts.map(n => `<option ${n === sec.bars ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="field" title="This section's time signature, or the song's">Time <select data-act="sec-meter" data-sec="${songSel}" class="${sec.meter ? 'own' : ''}">
        <option value="">${esc(song.meter)}</option>${M.METERS.filter(m => m !== song.meter).map(m => `<option ${m === sec.meter ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <button class="small" data-act="sec-play" title="Play the song from this section (while playing: go there at the next bar)">▶ Play from here</button>
      <button class="small${regionIsSection(songSel) ? ' on' : ''}" data-act="sec-loop" title="Play this section over and over, e.g. while working on it (⌥L)">⟳ Loop it</button>
      <button class="ghost small" data-act="sec-dup" title="Put a copy of this section after it">Duplicate</button>
      <button class="ghost small" data-act="sec-move" data-d="-1" ${songSel ? '' : 'disabled'} title="Move it earlier">◀</button><button class="ghost small" data-act="sec-move" data-d="1" ${songSel < song.song.length - 1 ? '' : 'disabled'} title="Move it later">▶</button>
      <button class="ghost small" data-act="del-sec" ${song.song.length > 1 ? '' : 'disabled'}>Remove</button>
      <span class="spacer"></span><button class="small" data-act="add-sec" ${song.song.length >= M.MAX_SECTIONS ? 'disabled' : ''} title="Add a section at the end (a copy of the last one)">+ Section</button>
      <div class="sec-fills"><span class="hl" title="The pattern each track plays in this section (click a track's bar on the timeline to step through them)">Plays</span>
        ${song.tracks.map((t, ti) => `<label class="field"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)} <select data-act="sec-play-pat" data-t="${ti}">${options([['', 'silent'], ...M.patternNames(t).map(p => [p, p])], sec.play[ti] || '')}</select></label>`).join('')}</div>
      <div class="sec-fills"><span class="hl" title="A track can play another pattern in this section's last bar, e.g. a drum fill into the next section (also when it's silent in the section)">Fill in the last bar</span>
        ${song.tracks.map((t, ti) => `<label class="field"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)} <select data-act="sec-fill" data-t="${ti}">${options([['', '—'], ...M.patternNames(t).map(p => [p, p])], sec.fill?.[ti] || '')}</select></label>`).join('')}</div>
    </div>`;
}

// One panel beside Arrange for what's selected: a track (its settings, its shown pattern, the open
// step) or a section. `insp` says which; selecting a track or step shows the track, picking a
// section on the timeline shows the section.
export let insp = 'track';
const shownHTML = {};
export function renderInspector() {
  const sp = $('#insp-sec');
  const showSec = insp === 'section' && song.song[songSel];
  $('#ed-body').hidden = !!showSec;
  sp.hidden = !showSec;
  if (!showSec) return;
  // Keep the cursor in a text box being typed in (redraws happen while playing).
  const a = document.activeElement, focused = sp.contains(a) && a.matches('input[type=text], input:not([type])') ? { act: a.dataset.act, start: a.selectionStart, end: a.selectionEnd } : null;
  // Only when something in it changed: a redraw would close a menu open in it.
  const html = secPanelHTML();
  if (html === shownHTML[sp.id]) return;
  sp.innerHTML = html;
  shownHTML[sp.id] = html;
  if (focused) {
    const input = sp.querySelector(`[data-act="${focused.act}"]`);
    if (input) { input.focus(); input.setSelectionRange(focused.start, focused.end); }
  }
}

// Automation lanes: one row each, a line through its points across the whole song. Click to add a
// point (snapped to a quarter bar; ⇧ for anywhere), drag one to move it, right-click or ⌥-click to
// remove it. The add row picks a track and what to automate.
const AUTO_H = 44;
export const autoPick = { ti: 0, target: 'filter', cc: 1 }; // what + Lane adds
export const autoName = l => (l.target === 'cc' ? `CC ${l.cc}` : M.AUTO_TARGETS[l.target]);
const autoText = (l, v) => (l.target === 'filter' ? `${Math.round(60 * (20000 / 60) ** v)} Hz` : l.target === 'pan' ? panText(v * 2 - 1)
  : ['level', 'reverb', 'delay'].includes(l.target) ? `${Math.round(v * 100)}%` : String(Math.round(v * 127)));
function autoHTML(total, bw) {
  const w = total * bw, rows = (song.auto || []).map((l, k) => {
    const t = song.tracks[l.ti], y = v => (1 - v) * (AUTO_H - 8) + 4, pts = l.points;
    const line = pts.length ? [[0, pts[0].v], ...pts.map(p => [p.at * bw, p.v]), [w, pts.at(-1).v]].map(([x, v]) => `${x.toFixed(1)},${y(v).toFixed(1)}`).join(' ') : '';
    return `<div class="tl-label auto-label" title="${esc(t.name)}: ${autoName(l)}"><span class="dot" style="background:${COLORS[l.ti]}"></span>${esc(t.name)} · ${autoName(l)}
        <button class="ghost small x" data-act="auto-del" data-k="${k}" title="Remove this lane">✕</button></div>
      <div class="tl-auto" data-k="${k}" style="grid-column:2 / span ${total};--c:${COLORS[l.ti]};height:${AUTO_H}px">
        <svg width="${w}" height="${AUTO_H}"><polyline points="${line}"/></svg>
        ${pts.map((p, j) => `<i class="ap" data-p="${j}" style="left:${p.at * bw}px;top:${y(p.v)}px" title="Bar ${Math.floor(p.at) + 1}${p.at % 1 ? ` + ${Math.round((p.at % 1) * 100)}%` : ''}: ${autoText(l, p.v)}"></i>`).join('')}
        ${pts.length ? '' : '<span class="hint">Click to add a point</span>'}
      </div>`;
  }).join('');
  const hw = ti => song.tracks[ti]?.out !== M.COMPUTER;
  const at = Math.min(song.tracks.length - 1, Math.max(0, autoPick.ti));
  return `${rows}<div class="tl-label">Automation</div><div class="auto-add" style="grid-column:2 / -1">
    <select data-act="auto-ti">${song.tracks.map((t, ti) => `<option value="${ti}" ${ti === at ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
    <select data-act="auto-target">${Object.entries(M.AUTO_TARGETS).filter(([k]) => M.autoTargetOk(song.tracks[at], k)).map(([k, l]) => `<option value="${k}" ${k === autoPick.target ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${hw(at) && autoPick.target === 'cc' ? `<label class="field">CC <input type="number" data-act="auto-cc" min="1" max="119" value="${autoPick.cc}"></label>` : ''}
    <button class="small" data-act="auto-add" ${(song.auto || []).length >= M.MAX_AUTO ? 'disabled' : ''}>+ Lane</button>
    <span class="hint tip">Level rides the track's level; Filter sweeps a low-pass from closed to open; Pan moves it left to right (hardware: CC 7, CC 74, CC 10). Reverb and delay sends are for computer sounds.</span></div>`;
}
// Lights the playing section and moves the playhead (also called on every bar).
export function paintSong() {
  const now = engine.playing && engine.mode === 'song' ? live.section : -1;
  // Follow playhead: the editor moves to the section playing.
  if (now >= 0 && prefs.follow && insp === 'track' && now !== edSec && song.song[now]) {
    edSec = now; edFill = false;
    renderTracks();
  }
  const where = document.getElementById('ed-where');
  if (where) where.textContent = edWhere();
  document.querySelectorAll('#song .tl-sec').forEach(e => e.classList.toggle('now', +e.dataset.sec === now));
  const bars = song.song.reduce((n, x) => n + x.bars, 0);
  $('#song-sum').textContent = prefs.songOpen ? '' : `${song.song.length} sections · ${bars} bars`
    + (now >= 0 ? ` · playing ${song.song[now]?.name || `section ${now + 1}`}, bar ${live.bar + 1}/${song.song[now]?.bars}` : '');
  moveHead();
}
export function moveHead() {
  const head = document.getElementById('tl-head');
  if (!head) return;
  const on = engine.playing && engine.mode === 'song' && performance.now() >= (live.startAt || 0) && song.song[live.section];
  head.hidden = !on;
  if (!on) return;
  const bw = parseFloat(head.parentElement.style.getPropertyValue('--bw')) || 40;
  const barMs = engine.tickMs * M.barTicks(live.meter || song.meter), into = Math.min(0.999, Math.max(0, (performance.now() - live.barAt) / barMs));
  head.style.left = `${TL_LABEL + (secStarts()[live.section] + live.bar + into) * bw}px`;
}

// Shows a track in the editor (in the section edSec), with its settings beside it.
export function openEditor(ti) {
  const was = insp;
  insp = 'track';
  if (sel.t !== ti) select(ti, 0, sel.open);
  else { if (was !== 'track') renderInspector(); renderTracks(); }
  renderSong();
}

// Play from a section in song mode (while playing: go there at the next bar).
export function playFrom(i) {
  if (prefs.mode !== 'song') { prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); }
  if (engine.playing) engine.jumpTo = i;
  else play({ from: i });
}

export function renderTracks() {
  postSeqState();
  syncViews();
  $('#tracks').innerHTML = song.tracks[sel.t] ? trackHTML(sel.t) : '';
  paintPlayhead(sel.t);
  timelineSoon();
  $('#add-track').disabled = song.tracks.length >= M.MAX_TRACKS;
  renderMixer(); // names, mutes and tracks added or removed
  renderChords(); // its list of tracks and what each does
  if (insp === 'track') renderInspector();
}

// The timeline shows every track's notes, mutes and arming, so it's redrawn after a track changes
// (once, after the changes in hand; renderSong leaves it alone when nothing in it changed).
let tlTimer = null;
export function timelineSoon() { if (!tlTimer) tlTimer = setTimeout(() => { tlTimer = null; renderSong(); }); }

// The editor shows one track (sel.t): any other track only needs its row on the timeline redrawn.
export function renderTrack(ti) {
  timelineSoon();
  if (ti !== sel.t) return;
  postSeqState();
  const el = document.getElementById(`trk-${ti}`);
  if (!el) return renderTracks();
  // Keep the cursor in a text box that's being typed in (redraws happen while playing).
  const focused = el.contains(document.activeElement) && document.activeElement.matches('input[type=text], input:not([type])')
    ? { act: document.activeElement.dataset.act, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
  el.outerHTML = trackHTML(ti);
  paintPlayhead(ti);
  if (ti === sel.t && insp === 'track') renderInspector();
  setTimeout(postSeqState); // the top bar's LCD shows the XL's track and the armed one (deduplicated; later, as this can run while the page loads)
  if (focused) {
    const input = document.querySelector(`#trk-${ti} [data-act="${focused.act}"]`);
    if (input && !input.disabled) { input.focus(); input.setSelectionRange(focused.start, focused.end); }
  }
}

export function refreshGrid(ti) {
  const el = document.querySelector(`#trk-${ti} .grid-wrap`);
  if (el) { el.innerHTML = gridHTML(ti) + ccHTML(ti); paintPlayhead(ti); }
}

function trackHTML(ti) {
  edSec = Math.max(0, Math.min(edSec, song.song.length - 1)); // sections removed by an undo or the Jam view
  const t = song.tracks[ti], v = views[ti];
  const muted = !M.audible(song, ti), x = song.song[edSec];
  // In Play song mode the editor shows what the section plays (or its fill).
  let silent = false;
  if (x) {
    const fill = x.fill?.[ti], p = edFill && fill ? fill : x.play[ti];
    if (edFill && !fill) edFill = false;
    if (p && M.hasPattern(t, p)) { if (v.pat !== p) { v.pat = p; v.page = 0; v.fitRows = null; if (!v.rows) v.rollTop = null; } } else silent = true;
  }
  return `<section class="track selected${muted ? ' muted' : ''}${armed === ti ? ' armed' : ''}" id="trk-${ti}" data-t="${ti}">
    ${edHeadHTML(ti)}
    ${silent ? `<p class="ed-silent">${esc(t.name)} is silent in ${esc(secName(edSec))}. Choose a pattern in Plays to hear it here (+ New pattern for an empty one).</p>` : `
    ${v.feelOpen ? feelHTML(ti) : ''}
    ${v.ai.open ? aiHTML(ti) : ''}
    ${v.ideas.list.length ? ideasHTML(ti) : ''}
    ${stepOpen(ti) ? editorHTML(ti) : ''}
    <div class="grid-wrap">${gridHTML(ti)}${ccHTML(ti)}</div>
    ${t.mode === 'pool' ? poolHTML(ti) : ''}`}
  </section>`;
}

// A Computer track's sound, from the sound picker: an Ostinato Synth sound (factory or yours) or a
// test voice. Each pick is heard at once; picks while the picker is open are one undo step.
export function pickTrackSound(ti, anchor) {
  const t = song.tracks[ti], now = openSound();
  openSoundPicker({
    anchor, title: `Sound for ${t.name}`, instruments: ['synth'], outputs, type: t.inst ? typeOf(t.inst.patch) : undefined,
    current: t.inst ? `inst:${t.inst.name}` : `voice:${t.voice}`,
    isCurrent: e => t.inst && e.name === t.inst.name && JSON.stringify(e.sound.patch) === JSON.stringify(t.inst.patch),
    extra: [{ label: 'Open in Sounds', items: [{ key: 'open-sound', name: now.name, note: now.changed ? 'with your changes' : '', sound: { kind: 'lab', name: now.name, patch: now.patch } }] },
      { label: 'Test voices', items: M.VOICES.map(v => ({ key: `voice:${v}`, name: v, note: 'test sound', sound: { kind: 'voice', voice: v } })) }],
    onPick(item) {
      const s = item.sound;
      edit(ti, () => { if (s.kind === 'voice') { t.voice = s.voice; t.inst = null; } else t.inst = M.cleanInst({ name: s.name, patch: s.patch }); }, { coalesce: true });
      synth.wake();
      preview(ti, !t.inst && t.voice === 'Drums' ? 36 : 48);
    },
  });
}

export const options = (list, current) => list.map(([value, label]) =>
  `<option value="${esc(value)}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`).join('');

// The editor's two menus (Track ▾ and Pattern ▾ in its heading), drawn inside the track's section
// (data-t), so the tracks' own handlers (onTracks) work on them. One is open at a time (edMenu);
// a click outside, Esc, or any button in it closes it.
export let edMenu = null;
function trackMenuHTML(ti) {
  const t = song.tracks[ti], v = views[ti];
  const outs = outputs();
  const outList = [[M.COMPUTER, 'Computer (Ostinato sounds)'], ...outs.map(p => [p.name, portLabel(p)])];
  const missing = t.out !== M.COMPUTER && !outs.some(p => p.name === t.out);
  if (missing) outList.push([t.out, `${t.out} (not connected)`]);
  return `<div class="ed-menu trk-menu" role="menu" aria-label="${esc(t.name)}'s settings">
    <div class="insp-title"><span class="dot" style="background:${COLORS[ti]}"></span><input data-act="name" value="${esc(t.name)}" maxlength="24" spellcheck="false" aria-label="Track name">
      <select class="role-pick" data-act="role" title="What this track is for: Drums gets the drum-lane editor; the role also sets the ideas (🎲, AI, library) and the sounds it's offered">${options(Object.entries(M.ROLES), M.roleOf(t))}</select></div>
    <div class="insp-group"><h4>Sound</h4>
      <label class="field">Out <select data-act="out" class="${missing ? 'missing' : ''}">${options(outList, t.out)}</select></label>
      ${t.out === M.COMPUTER
        ? `<button class="sound-btn-pick" data-act="pick-sound" title="An Ostinato Synth sound, or a simple test voice">${icon('keys')} ${esc(t.inst ? t.inst.name : `${t.voice} (test voice)`)} ▾</button>`
        : `<label class="field">Ch <select data-act="ch">${options(Array.from({ length: 16 }, (_, c) => [c + 1, c + 1]), t.ch)}</select></label>`}
      ${isXLOut(t.out) ? `<button class="ghost sound-btn${liveSound === ti ? ' live' : ''}" data-act="sound" title="${t.sound
          ? 'This track\'s XL sound, sent to the XL when playback starts. Click to send it now and edit it in the microKORG XL editor; your edits there are remembered.'
          : `Remember the sound the microKORG XL editor has now${editorSound ? ` (${esc(editorSound.name)})` : ''}`}">${icon('knob')} ${t.sound ? esc(t.sound.name || 'Sound') : `Use ${editorSound ? `“${esc(editorSound.name)}”` : 'editor sound'}`}</button>
        <button class="ghost small" data-act="snd" title="Try other XL sounds on this track while it plays">Browse</button>`
        : t.out !== M.COMPUTER ? `<label class="field" title="Program Change sent to this instrument when playback starts (and when you change it)">Prog
          <select data-act="prog"><option value="">—</option>${Array.from({ length: 128 }, (_, n) => `<option value="${n}" ${t.program === n ? 'selected' : ''}>${n + 1}</option>`).join('')}</select></label>` : ''}
      ${t.follow && !isDrums(t) && song.chords ? `<span class="badge follow" title="This track follows the chord track (Chords, below)">♪ ${viewPattern(ti).asPlayed && t.mode !== 'pool' ? `pattern ${v.pat} plays as written` : followText(t)}</span>` : ''}
      <span class="hint">Level, pan and effects: Mixer</span>
    </div>
    <div class="insp-group"><h4>Playing</h4>
      <label class="field" title="How long each step is">Rate <select data-act="rate">${options(Object.keys(M.RATES).map(r => [r, r]), t.rate)}</select></label>
      <label class="field${t.feel ? ' fit-on' : ''}" title="Humanise: move notes a little early or late and vary how hard they're played, at random or by drum (e.g. a lazy snare)">Feel <select data-act="feel">
        ${options([['Tight', 'tight'], ...Object.keys(M.FEEL_PRESETS).filter(k => k !== 'Tight').map(k => [k, k.toLowerCase()]), ...(t.feel && !t.feel.preset ? [['__custom', 'custom']] : [])], t.feel ? t.feel.preset || '__custom' : 'Tight')}</select></label>
      <button class="ghost small" data-act="feel-edit" title="Adjust the feel: timing, velocity, and how early or late each drum plays">${v.feelOpen ? 'Hide feel' : 'Adjust feel…'}</button>
    </div>
    <div class="menu-list"><button data-act="del-track" class="danger">Remove track…</button></div>
  </div>`;
}
// The track's patterns past A-D that nothing plays (+ New pattern and copies leave them behind).
export function unusedPatterns(ti) {
  const t = song.tracks[ti];
  return M.patternNames(t).filter(n => !M.PATTERNS.includes(n) && n !== t.pattern && (u => !u.sections.length && !u.fills.length)(M.patternUses(song, ti, n)));
}
function patMenuHTML(ti) {
  const t = song.tracks[ti], v = views[ti], pat = viewPattern(ti), shared = boxShared(ti, edSec);
  return `<div class="ed-menu pat-menu" role="menu" aria-label="Pattern ${v.pat}">
    <div class="insp-group"><h4>Pattern ${v.pat}${shared ? ` <span class="dim">(also plays in ${esc(shared.join(', '))})</span>` : ''}</h4>
      <label class="field" title="Any length from 1 to ${M.MAX_STEPS} steps${M.stepsPerBar(song.meter, M.RATES[t.rate]) ? ` (one bar of ${song.meter} = ${M.stepsPerBar(song.meter, M.RATES[t.rate])})` : ''}">Exact length <input type="number" data-act="len" min="1" max="${M.MAX_STEPS}" value="${pat.length}"> steps</label>
      <label class="field${pat.beats ? ' fit-on' : ''}" title="Spread the steps evenly over this many beats instead of one ${t.rate} each: 5 steps in 4 beats plays five against the other tracks' four (a polyrhythm); 3 in 2 is a triplet feel">Fit <select data-act="fit">
        <option value="">off</option>${Array.from({ length: 16 }, (_, k) => k + 1).map(b => `<option value="${b}"${pat.beats === b ? ' selected' : ''}>in ${b} beat${b > 1 ? 's' : ''}</option>`).join('')}</select></label>
      ${t.follow && t.mode !== 'pool' && song.chords && !isDrums(t) ? `<label class="field" title="On: this pattern's notes stay as written. Off: they change with the chords, like the track's other patterns."><input type="checkbox" data-act="as-played"${pat.asPlayed ? ' checked' : ''}> Keep the notes as played</label>` : ''}
    </div>
    <div class="menu-list">
      <button data-act="dice">${icon('generate')} New idea <small>no AI, again for another</small></button>
      <button data-act="mutate">${icon('mutate')} Variation of this <small>no AI</small></button>
      <button data-act="ai">${icon('ai')} Ask the AI…</button>
      <button data-act="lib">${icon('library')} From the library…</button>
      <button data-act="star">${icon('save')} Save to the library</button>
      <hr>
      <button data-act="copy">Copy pattern <kbd>⌘C</kbd></button>
      <button data-act="paste" ${clipboard ? '' : 'disabled'}>Paste here <kbd>⌘V</kbd></button>
      <button data-act="clear">Clear the notes</button>
      ${unusedPatterns(ti).length ? `<button data-act="pat-prune" title="Patterns past D that no section or fill plays: ${unusedPatterns(ti).join(', ')}">Remove unused patterns (${unusedPatterns(ti).length})</button>` : ''}
      ${M.hasOffsets(pat) ? `<button data-act="quantize" title="Put every step of this pattern back on the grid (clears the timing offsets)">Quantize timing</button>` : ''}
    </div>
  </div>`;
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initTimeline() {
  onSong('pointerdown', e => {
    const cell = e.button === 0 && e.target.closest('#song .tl-bar');
    if (!cell) return;
    const tl = cell.closest('.timeline'), bw = parseFloat(tl.style.getPropertyValue('--bw')) || 40, x0 = e.clientX;
    const a = tickAtX(x0, tl, bw, e.altKey);
    let dragging = false, r = null;
    const move = ev => {
      if (!dragging && Math.abs(ev.clientX - x0) < 4) return;
      dragging = true;
      const b = tickAtX(ev.clientX, tl, bw, ev.altKey);
      r = b === a ? null : { from: Math.min(a, b), to: Math.max(a, b) };
      tl.querySelector('.tl-loop')?.remove();
      if (r) tl.insertAdjacentHTML('beforeend', loopBandHTML(r, bw));
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (dragging && r) setRegion(r); else renderSong();
    };
    dragUntilUp(move, up);
  });

  // Drawing automation: click to add a point and drag it; drag a point to move it; right-click or
  // ⌥-click one to remove it. One undo step per gesture.
  onSong('pointerdown', e => {
    const lane = e.target.closest('.tl-auto');
    if (!lane || e.button !== 0) return;
    e.preventDefault();
    const l = song.auto[+lane.dataset.k], r = lane.getBoundingClientRect();
    const bw = parseFloat(lane.closest('.timeline').style.getPropertyValue('--bw')) || 40, total = r.width / bw;
    const pos = ev => {
      let at = Math.max(0, Math.min(total, (ev.clientX - r.left) / bw));
      if (!ev.shiftKey) at = Math.round(at * 4) / 4;
      return { at, v: Math.round(Math.max(0, Math.min(1, 1 - (ev.clientY - r.top - 4) / (AUTO_H - 8))) * 1000) / 1000 };
    };
    const hit = e.target.closest('.ap');
    let p = hit && l.points[+hit.dataset.p];
    if (p && e.altKey) { l.points.splice(l.points.indexOf(p), 1); changed(); renderSong(); return; }
    if (!p) { p = pos(e); l.points.push(p); l.points.sort((a, b) => a.at - b.at); renderSong(); }
    const move = ev => { Object.assign(p, pos(ev)); l.points.sort((a, b) => a.at - b.at); renderSong(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); changed(); renderSong(); };
    dragUntilUp(move, up);
  });
  onSong('contextmenu', e => {
    const hit = e.target.closest('.tl-auto .ap');
    if (!hit) return;
    e.preventDefault();
    song.auto[+hit.closest('.tl-auto').dataset.k].points.splice(+hit.dataset.p, 1);
    changed();
    renderSong();
  });
}

// For the other parts of the page, which change these.
export function setLoopSec(v) { return (loopSec = v); }
export function setSongSel(v) { return (songSel = v); }
export function setInsp(v) { return (insp = v); }
export function setEdFill(v) { return (edFill = v); }
export function setEdSec(v) { return (edSec = v); }
export function setEdMenu(v) { return (edMenu = v); }
