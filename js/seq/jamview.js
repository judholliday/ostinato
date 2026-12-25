// The Jam view of a song (the Sequencer page's second view, beside Arrange): play, press Loop, and
// what you just played repeats on the selected track, in the section you're in. Tracks are the rows
// (the Jam's layers), the song's sections are where the Jam had moments, and the section you're in
// is what you change. The loop maths is js/jam/model.js (unchanged), the song changes are
// js/seq/loops.js; this is the screen, the keys and the pads. It uses the Sequencer's song, engine,
// sounds, undo and Save through `api` (seq/ui.js), so there's one of each.
import * as J from '../jam/model.js';
import * as L from './loops.js';
import { passNotes, takeLoop } from './takes.js';
import * as M from './model.js';
import { MACROS, macrosOf, macroValue, setMacro } from '../lab/patch.js';
import { knobMap, setKnob, macroForCC, panelForCC, knobCC } from '../core/knobs.js';
import { icon } from '../core/icons.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`mkxl.jam.${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`mkxl.jam.${key}`, JSON.stringify(value)); } catch { /* storage full */ } },
};
const mod = (a, n) => ((a % n) + n) % n;

export function attachJamView(api) {
  const { engine, toast, colors } = api;
  const song = () => api.song();
  const opts = { quantize: true, fit: 'longest', repeat: true, ...store.get('view', {}) }; // how new loops are made (this browser)
  const saveOpts = () => store.set('view', opts);
  let on = false;
  let pending = []; // per track: what was played since its last Loop or Clear, [{ ms, off, note, vel }]
  let selLoop = null; // { si, ti, k }: the loop whose timing the strip shows
  let chosen = null; // { si, ti, ks: Set }: loops chosen with ⇧-click, to merge
  let shown = -1, shownNext = null; // the section and queued section last drawn

  // ---- where we are ----
  const cur = () => api.section();
  const pend = ti => (pending[ti] ||= []);
  const msPerTick = () => 60000 / (song().bpm * J.TPB);
  // Where the pattern a track plays began its pass (ticks), else where the section did.
  const baseOf = ti => engine.patternStart(ti) ?? engine.secStart ?? 0;
  // The longest pattern playing in a section, as a loop new ones sit in: { offset, length } in clock
  // ticks (offset from where it began), or null when nothing plays there.
  function refOf(si) {
    const s = song(), sec = s.song[si];
    let best = null;
    sec?.play.forEach((n, ti) => {
      const t = s.tracks[ti], p = t?.patterns[n];
      if (!p || !(p.steps.length || p.loops)) return;
      let length = M.spanOf(p, M.RATES[t.rate]), offset = engine.playing ? mod(baseOf(ti), length) : 0;
      // A pattern as long as the section or longer starts again with each pass of it: what you hear
      // repeats with the section (a longer one never played in full, and new loops were placed in it).
      const secT = sec.bars * M.barTicks(M.meterAt(s, si));
      if (length >= secT) { length = secT; offset = engine.playing ? mod(engine.secStart ?? 0, length) : 0; }
      if (!best || length > best.length) best = { ti, length, offset };
    });
    return best;
  }
  // Is anything in this section making a sound you could play along to (or the click)?
  const heardIn = si => api.clicking() || (song().song[si]?.play || []).some((n, ti) => {
    const t = song().tracks[ti];
    return t && n && t.patterns[n]?.steps.length && M.audible(song(), ti);
  });
  const songEmpty = () => song().tracks.every(t => M.patternNames(t).every(n => !t.patterns[n].steps.length));

  // ---- playing, and remembering what was played (the Sequencer plays the sound) ----
  const held = new Map(); // note -> rec
  let sustain = false;
  const sustained = [];
  function noteOn(note, vel, ms = performance.now()) {
    const ti = api.selTrack(), p = pend(ti);
    if (held.has(note)) noteOff(note, ms);
    // With the clock stopped, a pause of a few seconds means a new start.
    if (!engine.playing && p.length) { const last = Math.max(...p.map(r => r.off ?? Infinity)); if (ms - last > 4000) p.length = 0; }
    if (p.length > 4000) p.splice(0, 1000);
    const rec = { ms, off: null, note, vel }, was = p.length;
    p.push(rec);
    held.set(note, rec);
    if (!was) renderWaiting(); else $('#loop-what').textContent = waitingText();
  }
  function noteOff(note, ms = performance.now()) {
    const rec = held.get(note);
    if (!rec) return;
    held.delete(note);
    if (sustain) { sustained.push(rec); return; }
    rec.off = ms;
  }
  function setSustain(down, ms = performance.now()) {
    sustain = down;
    if (!down) for (const rec of sustained.splice(0)) if (held.get(rec.note) !== rec) rec.off = ms;
  }

  // Loop: what was played on the selected track becomes a loop on its pattern in this section.
  function loopNow(ms = performance.now()) {
    const s = song(), si = cur(), ti = api.selTrack(), t = s.tracks[ti], p = pend(ti);
    if (!t) return;
    if (!p.length) { toast(`Play something first: Loop repeats what you just played on ${t.name}.`); return; }
    if (t.mode === 'pool') { toast(`${t.name} plays a note pool, so it can't take loops. Pick another track (1–8).`, 'err'); return; }
    let loop = null, startAt = null, said = '', anchor = null;
    const ref = opts.fit === 'longest' ? refOf(si) : null;
    // With nothing to play along to (stopped, or playing a section where nothing makes a sound and
    // there's no click) the first hit is the one, as for a first loop, and the section starts from it.
    const empty = songEmpty(), heard = engine.playing && heardIn(si);
    // A section with a set length (Length): loops are exactly that long.
    const fixed = s.song[si].fixed ? s.song[si].bars * M.barTicks(M.meterAt(s, si)) : 0;
    if (heard && fixed) {
      // The pass you just played: the one ending at the pass line nearest the press (pressed early in
      // a pass, the one before; late in it, this one), cut on the section's bar lines; a note played
      // just ahead of the downbeat belongs to the pass it starts.
      const tk = m => engine.tickAt(m - api.latencyMs());
      const all = p.map(r => ({ t: tk(r.ms), off: r.off === null ? null : tk(r.off), note: r.note, vel: r.vel }));
      const press = tk(ms), sec0 = engine.secStart ?? 0, end = sec0 + Math.round((press - sec0) / fixed) * fixed;
      let start = end - fixed, notes = passNotes(all, start, fixed);
      if (!notes.length && press > end) { start = end; notes = passNotes(all, start, fixed); } // pressed straight after starting a pass
      if (!notes.length) { toast(`Nothing was played on ${t.name} in the last ${J.loopBars({ length: fixed })}. Play over a whole pass, then press Loop.`); return; }
      loop = takeLoop({ length: fixed, notes }, { mode: opts.quantize ? 'light' : 'off', grid: J.STEP });
      const pat = s.song[si].play[ti] && !engine.tracks?.[ti]?.silent && t.patterns[s.song[si].play[ti]];
      anchor = pat ? baseOf(ti) : sec0;
      loop.offset = mod(start - anchor, fixed);
    } else if (heard) {
      // You play to what you hear, which comes out a little after the clock: times move back by that.
      const tk = m => engine.tickAt(m - api.latencyMs());
      const all = p.map(r => ({ t: tk(r.ms), off: r.off === null ? null : tk(r.off), note: r.note, vel: r.vel }));
      const press = tk(ms);
      const played = ref ? J.phrase(all, press, ref.length, J.BAR) : J.phrase(all, press, J.BAR * 2, J.BAR * 2);
      const fit = ref && ref.length % J.BAR === 0 ? J.fitSpan(played[0].t, press, ref) : null;
      const span = fit || J.barSpan(played[0].t, press);
      loop = J.makeLoop(played, { ...span, press, quantize: opts.quantize });
      // Placed against where this track's pattern began (or the section, when it's new here): the
      // pass in which the loop starts, so a loop played over several passes starts at its beginning
      // (against the latest pass, an 8-bar phrase over a 4-bar section began in its second half).
      const pat = s.song[si].play[ti] && !engine.tracks?.[ti]?.silent && t.patterns[s.song[si].play[ti]];
      const base = pat ? baseOf(ti) : (engine.secStart ?? 0);
      const period = pat ? M.spanOf(pat, M.RATES[t.rate]) : s.song[si].bars * M.barTicks(M.meterAt(s, si));
      anchor = loop && loop.length > period && span.start < base && period > 0 ? base - Math.ceil((base - span.start) / period) * period : base;
      if (loop) loop.offset = mod(loop.offset - anchor, loop.length);
    } else {
      // Clock running unheard: the phrase just played (what came before a pause of a bar is left out).
      const tick = m => (m === null ? null : engine.tickAt(m));
      const q = engine.playing ? p.slice(p.length - J.phrase(p.map(r => ({ t: tick(r.ms), off: tick(r.off) })), tick(ms), J.BAR * 2, J.BAR).length) : p;
      const first = q[0].ms;
      // The first note is the one. A first loop's length comes from the notes after it too.
      const dur = opts.quantize ? J.fitFirst(q.map(r => r.ms - first), ms - first) : ms - first;
      if (dur < 400) { toast('That was too short to loop. Play a phrase, then press Loop where it should start again.'); return; }
      let length, per;
      if (fixed) {
        // As long as the section, what was played fitted into it (or, more than 15% out, at the
        // tempo: notes past the end are left out). With nothing else recorded it sets the tempo.
        length = fixed;
        per = dur / length;
        const bpm = Math.round(600000 / (per * J.TPB)) / 10;
        if (empty) { if (bpm >= 40 && bpm <= 240) { api.setBpm(bpm); said = ` at ${bpm} BPM`; } else per = msPerTick(); }
        else if (Math.abs(bpm / song().bpm - 1) > 0.15) per = msPerTick();
        else if (Math.abs(bpm / song().bpm - 1) > 0.03) said = ` (you played at about ${Math.round(bpm)} BPM; it's fitted to the song's ${song().bpm})`;
      } else if (empty) {
        const f = J.fitTempo(dur); // nothing to keep time with: this loop sets the tempo
        api.setBpm(f.bpm);
        length = f.beats * J.TPB;
        per = dur / length;
        said = ` at ${f.bpm} BPM`;
      } else {
        // Whole bars at the song's tempo, what was played fitted into them (said when it's far off;
        // more than 15% out, it plays at the song's tempo in the bars it needs), then as long as the
        // longest pattern here when that's longer.
        const barMs = msPerTick() * J.BAR, bars = Math.max(1, Math.min(J.MAX_BARS, Math.round(dur / barMs)));
        if (Math.abs(dur / (bars * barMs) - 1) <= 0.15) {
          length = bars * J.BAR;
          per = dur / length;
          const bpm = Math.round(60000 / (per * J.TPB)), want = song().bpm;
          if (Math.abs(bpm - want) / want > 0.03) said = ` (you played at about ${bpm} BPM; it's fitted to the song's ${want})`;
        } else {
          per = msPerTick();
          length = Math.max(1, Math.min(J.MAX_BARS, Math.ceil(dur / barMs))) * J.BAR;
        }
        if (ref && ref.length % J.BAR === 0) length = Math.min(Math.floor(J.MAX_BARS * J.BAR / ref.length) || 1, Math.ceil(length / ref.length)) * ref.length;
      }
      const tk = m => (m - first) / per, pressed = tk(ms), tail = Math.abs(pressed - length) <= J.STEP ? 12 : 0;
      loop = J.makeLoop(q.map(r => ({ t: tk(r.ms), off: r.off === null ? null : tk(r.off), note: r.note, vel: r.vel })), { start: 0, length, press: pressed, quantize: opts.quantize, tail });
      startAt = first + dur; // the loop point
    }
    if (!loop) { toast('Nothing of that fell inside the loop. Try again.'); return; }
    const before = JSON.stringify(s.song[si].play), barsBefore = s.song[si].bars;
    const r = L.addLoop(s, si, ti, loop);
    if (r.error) { toast(r.error, 'err'); return; }
    p.length = 0;
    selLoop = { si, ti, k: L.loopsAt(s, si, ti).length - 1 };
    api.changed();
    if (heard) {
      // The section grew to hold the loop: it counts from the pass the loop began in, so the loop and
      // the section carry on from where you are in it.
      if (s.song[si].bars > barsBefore && engine.section === si) engine.backdate(anchor);
      engine.follow(ti, s.song[si].play[ti], anchor);
    }
    api.renderArrange();
    if (startAt !== null) (engine.playing ? api.restart : api.play)({ at: startAt, from: si });
    const others = r.made === 'copy' ? ` Pattern ${r.name} is this section's own now, so the other sections that played ${JSON.parse(before)[ti]} stay as they were.` : '';
    toast(`${t.name}: looping ${J.loopBars(loop)}${said}.${others}${r.said.length ? ` ${r.said.join(' ')}` : ''}`, 'ok');
  }
  // Clear: first what's waiting, then the newest loop on this track in this section.
  function clearNow() {
    const s = song(), si = cur(), ti = api.selTrack(), p = pend(ti);
    if (p.length) { p.length = 0; renderWaiting(); return; }
    if (!L.loopsAt(s, si, ti).length) return;
    removeLoop(si, ti, -1);
  }
  // Merge (docs/recording-design.md §6): loops chosen with ⇧-click on one track become one loop, so
  // the row shows fewer; it sounds the same.
  function mergeChosen() {
    const s = song(), c = chosen;
    if (!c || c.ks.size < 2 || c.si !== cur()) return;
    const r = L.mergeLoops(s, c.si, c.ti, [...c.ks]);
    if (!r) return;
    chosen = null;
    selLoop = { si: c.si, ti: c.ti, k: r.at };
    api.changed();
    if (engine.playing && c.si === engine.section) engine.follow(c.ti, s.song[c.si].play[c.ti]);
    api.renderArrange();
    toast(`${c.ks.size} loops merged into one.${r.cut ? ' Together they took too long to come round, so it is 16 bars.' : ''} ⌘Z undoes it.`, 'ok');
  }
  function removeLoop(si, ti, k) {
    const s = song();
    if (!L.removeLoop(s, si, ti, k)) return;
    selLoop = null;
    chosen = null;
    api.changed();
    if (engine.playing && si === engine.section) engine.follow(ti, s.song[si].play[ti]);
    api.allOff(ti);
    api.renderArrange();
  }
  function toggleMute(ti) {
    const t = song().tracks[ti];
    if (!t) return;
    t.mute = !t.mute;
    api.changed();
    if (t.mute) api.allOff(ti);
    api.renderArrange();
  }
  function selectTrack(ti) {
    if (!song().tracks[ti] || ti === api.selTrack()) return;
    api.selectTrack(ti);
    render();
  }
  // Sections: going to one happens on the next bar while playing.
  function goSection(i) {
    if (!song().song[i]) return;
    api.goSection(i);
    render();
  }
  const stepSection = d => goSection(Math.max(0, Math.min(song().song.length - 1, (engine.playing && engine.jumpTo !== null ? engine.jumpTo : cur()) + d)));
  function addSection() {
    const s = song(), i = L.newSectionFrom(s, cur());
    if (i < 0) { toast(`A song holds ${M.MAX_SECTIONS} sections.`, 'err'); return; }
    api.changed();
    api.renderArrange();
    goSection(i);
    toast(engine.playing ? `Section ${i + 1}, a copy of this one, starts on the next bar. What you loop now goes there.` : `Section ${i + 1}: a copy of this one, to build on.`, 'ok');
  }
  // Take the section you're in out of the song (Undo brings it back).
  function removeSectionNow() {
    const s = song(), si = cur();
    if (s.song.length <= 1) { toast('This is the only section, so it stays. Clear its loops instead.'); return; }
    const name = s.song[si].name || `Section ${si + 1}`;
    if (!api.removeSection(si)) return;
    selLoop = null;
    api.changed();
    api.renderArrange();
    toast(`${name} removed. Undo brings it back.`);
  }
  function setLoopQ(q) {
    if (!selLoop) return;
    const s = song(), { si, ti, k } = selLoop;
    if (!L.changeLoop(s, si, ti, k, l => J.requantize(l, { ...J.cleanQ(l.q), ...q }))) return;
    api.changed({ coalesce: true });
    if (engine.playing && si === engine.section) engine.follow(ti, s.song[si].play[ti]);
    api.renderArrange();
  }

  // ---- the screen ----
  const waitingText = () => { const n = pend(api.selTrack()).length; return n ? `${n} note${n === 1 ? '' : 's'} waiting` : 'play, then press'; };
  function renderWaiting() {
    if (!on) return;
    const ti = api.selTrack();
    $('#loop').classList.toggle('waiting', !!pend(ti).length);
    $('#loop-what').textContent = waitingText();
    $('#clear-what').textContent = pend(ti).length ? 'what you played' : L.loopsAt(song(), cur(), ti).length ? 'newest loop' : '';
    document.querySelectorAll('#jam-layers .layer').forEach(el => el.classList.toggle('waiting', !!pend(+el.dataset.li).length));
  }
  function renderSections() {
    const s = song(), at = cur(), next = engine.playing ? engine.jumpTo : null;
    shown = at; shownNext = next;
    $('#jam-sections').innerHTML = s.song.map((x, i) => `<button class="moment${i === at ? ' on' : ''}${i === next && i !== at ? ' next' : ''}" data-m="${i}"
      title="${esc(x.name || `Section ${i + 1}`)}${i < 9 ? ` (⇧${i + 1})` : ''}, ${x.bars} bar${x.bars === 1 ? '' : 's'}${x.fixed ? ', loops exactly that long' : ''}. Click to go to it${engine.playing ? ' on the next bar' : ''}; double-click to name it">${i + 1}${x.name ? `<span class="moment-name">${esc(x.name)}</span>` : ''}</button>`).join('');
    $('#jam-section-del').disabled = s.song.length <= 1;
    $('#jam-meter').hidden = s.meter === '4/4' && !s.song.some(x => x.meter && x.meter !== '4/4');
  }
  function chipHTML(notes, length, ti, k, label, extra = '') {
    const live = notes.filter(n => !n.mute);
    const lo = Math.min(...live.map(n => n.note)), hi = Math.max(...live.map(n => n.note)), span = Math.max(11, hi - lo), h = 100 / (span + 1);
    const w = Math.max(56, Math.min(448, length / J.BAR * 56)), min = length / w * 5;
    const sel = selLoop && selLoop.ti === ti && selLoop.k === k && selLoop.si === cur();
    const ch = chosen && chosen.ti === ti && chosen.si === cur() && chosen.ks.has(k);
    return `<div class="jloop${sel ? ' sel' : ''}${ch ? ' chosen' : ''}${k < 0 ? ' plain' : ''}" data-li="${ti}" data-k="${k}" data-len="${length}" style="width:${w}px" ${extra}>
      <svg viewBox="0 0 ${length} 100" preserveAspectRatio="none">${live.map(n => `<rect x="${n.pos}" y="${((hi - n.note + (span - (hi - lo)) / 2) * h).toFixed(1)}" width="${Math.max(min, Math.min(n.len, length - n.pos))}" height="${Math.max(6, h).toFixed(1)}" opacity="${(0.45 + n.vel / 127 * 0.55).toFixed(2)}"/>`).join('')}</svg>
      <i class="ph"></i><span class="len">${label}</span>${k >= 0 ? '<button class="x" data-act="unloop" title="Remove this loop">✕</button>' : ''}</div>`;
  }
  function loopsHTML(ti) {
    const s = song(), si = cur(), t = s.tracks[ti], name = s.song[si].play[ti], p = name && t.patterns[name];
    if (p?.loops?.length) return p.loops.map((loop, k) => {
      const timing = loop.q?.mode === 'tight' ? ' · tight' : loop.q?.mode === 'light' ? ' · light' : '';
      return chipHTML(loop.notes, loop.length, ti, k, `${J.loopBars(loop)}${timing}`, `data-off="${loop.offset}" title="${J.loopBars(loop)}, ${loop.notes.length} notes, on pattern ${name}. Click to change its timing"`);
    }).join('');
    if (p?.steps.length) {
      // An ordinary pattern (made in Arrange): Loop adds to it, keeping what it plays.
      const span = M.spanOf(p, M.RATES[t.rate]), st = span / p.length;
      const notes = M.rollNotes(p).map(n => ({ pos: Math.round((n.i + (n.off || 0)) * st), len: Math.max(1, Math.round(n.len * st)), note: n.note, vel: n.vel }));
      return chipHTML(notes, span, ti, -1, `pattern ${name}`, `data-off="0" title="Pattern ${name}, made in Arrange. Loop adds what you play to it, and what it plays now stays"`);
    }
    return `<span class="layer-empty">${ti === api.selTrack() ? 'Nothing here in this section: play, then press Loop.' : 'Silent in this section.'}</span>`;
  }
  function renderLayers() {
    const typing = document.activeElement?.matches?.('#jam-layers .layer-name');
    if (typing) return; // don't rebuild the row being renamed
    const s = song(), selT = api.selTrack();
    $('#jam-layers').innerHTML = s.tracks.map((t, i) => `<div class="layer${i === selT ? ' on' : ''}${t.mute ? ' muted' : ''}${pend(i).length ? ' waiting' : ''}" data-li="${i}" style="--lc:${colors[i % colors.length]}">
      <div class="layer-num" title="Track ${i + 1} (press ${i + 1}). The light is on when something you played is waiting to be looped"><i class="led"></i>${i + 1}</div>
      <div class="layer-id">
        <input class="layer-name" value="${esc(t.name)}" maxlength="24" spellcheck="false" autocomplete="off" aria-label="Track name">
        <div class="layer-ctl">
          <button class="small layer-sound" data-act="sound" title="Choose this track's sound">${esc(api.soundName(i))}</button>
          ${api.canEdit(i) ? '<button class="small ghost" data-act="edit-sound" title="Edit this track\'s sound in Sounds: it plays your changes as you make them">✎</button>' : ''}
          <input type="range" data-act="level" min="0" max="127" value="${t.vol}" title="Level" aria-label="Level">
          <button class="small mute${t.mute ? ' on' : ''}" data-act="mute" title="Mute this track (M). You can still play it">M</button>
        </div>
      </div>
      <div class="layer-loops">${loopsHTML(i)}</div>
    </div>`).join('');
    $('#jam-add').hidden = s.tracks.length >= M.MAX_TRACKS;
  }
  function renderMacros() {
    const ti = api.selTrack(), t = song().tracks[ti], patch = api.canEdit(ti) && t?.inst?.patch, ms = patch ? macrosOf(patch) : {}, map = knobMap();
    $('#jam-macros').innerHTML = `<span class="jam-h" title="Three controls every Sound Lab sound has. Here they change the selected track's sound, in this song">${esc(t?.name || '')}</span>` + MACROS.map(([name, label]) => {
      const v = patch ? macroValue(patch, ms[name]) : null;
      return `<label class="jam-macro" data-macro="${name}" title="${label}: ${name === 'tone' ? 'brighter or darker' : name === 'mood' ? 'more or less of its space or character' : 'how it starts or rings'}. What it moves is set in the Sound Lab">${label}
        <input type="range" min="0" max="1000" step="1" value="${v === null ? 0 : Math.round(v * 1000)}"${v === null ? ' disabled' : ''}>
        <button class="small macro-cc${knobLearn === name ? ' learning' : ''}" data-knob="${name}" title="The controller knob that turns ${label}, on every sound and in every tab. Click, then turn a knob, to change it; click twice for no knob">${knobLearn === name ? 'turn a knob…' : map[name] != null ? `CC ${map[name]}` : 'no knob'}</button></label>`;
    }).join('');
  }
  const Q_LABELS = { off: ['As played', 'Every note exactly where you played it'], light: ['Light', 'Notes close to a grid line go onto it; the rest stay where you played them, so triplets and pushed notes survive'], tight: ['Tight', 'Every note goes onto the nearest grid line'] };
  function renderLoopTools() {
    const el0 = $('#jam-looptools');
    if (chosen && (chosen.si !== cur() || [...chosen.ks].some(k => !L.loopsAt(song(), chosen.si, chosen.ti)[k]))) chosen = null;
    if (chosen && chosen.ks.size) {
      const n = chosen.ks.size;
      el0.innerHTML = `<span class="jam-h">${esc(song().tracks[chosen.ti].name)} · ${n} loop${n === 1 ? '' : 's'} chosen</span>
        <button class="small" id="jam-merge"${n < 2 ? ' disabled' : ''} title="Make the chosen loops one loop (it sounds the same)">${icon('merge')} Merge</button>
        <span class="hint">${n < 2 ? '⇧-click another loop on this track to merge them.' : 'Esc lets them go.'}</span>`;
      return;
    }
    const s = song(), loop = selLoop && selLoop.si === cur() ? L.loopsAt(s, selLoop.si, selLoop.ti)[selLoop.k] : null;
    if (!loop) selLoop = null;
    const el = $('#jam-looptools');
    if (!loop) { el.innerHTML = '<span class="jam-h">Loop timing</span><span class="hint tip">Click a loop below to tighten or loosen its timing (the one you just made is selected for you). ⇧-click two or more loops on a track to merge them into one.</span>'; return; }
    const q = J.cleanQ(loop.q), kept = loop.notes.some(n => n.raw !== undefined);
    el.innerHTML = `<span class="jam-h" title="The selected loop (outlined below). Press Q to step through its timing">${esc(s.tracks[selLoop.ti].name)} · loop ${selLoop.k + 1} · ${J.loopBars(loop)}</span>
      <span class="seg-btn">${J.Q_MODES.map(m => `<button data-qmode="${m}" class="${q.mode === m ? 'on' : ''}" title="${Q_LABELS[m][1]}">${Q_LABELS[m][0]}</button>`).join('')}</span>
      <label class="field" title="The grid notes are moved to">Grid <select id="jam-grid"${q.mode === 'off' ? ' disabled' : ''}>${J.GRIDS.map(([label, g]) => `<option value="${g}"${g === q.grid ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <span class="hint">${kept ? 'Nothing is lost: As played always brings back exactly what you played.' : 'This loop was made before timing was kept, so As played is how it is now.'}</span>`;
  }
  function renderOpts() {
    $('#jam-quant').classList.toggle('on', opts.quantize);
    document.querySelectorAll('#jam-fit button').forEach(b => b.classList.toggle('on', b.dataset.fit === opts.fit));
    $('#jam-repeat').classList.toggle('on', opts.repeat);
    const sec = song().song[cur()], len = sec?.fixed ? sec.bars : sec?.fit ? 0 : -1;
    document.querySelectorAll('#jam-len button').forEach(b => b.classList.toggle('on', +b.dataset.len === len));
    // A set length decides a loop's length, so the New loops choice doesn't apply there.
    document.querySelectorAll('#jam-fit button').forEach(b => { b.disabled = len > 0; });
  }
  // Length: this section's loops free, or exactly so many bars (one undo step).
  function setLength(bars) {
    const s = song(), si = cur(), sec = s.song[si];
    if (!sec || (bars ? sec.fixed && sec.bars === bars : sec.fit)) return;
    L.setLoopLength(s, si, bars);
    api.changed();
    api.renderArrange();
    render();
    const name = sec.name || `Section ${si + 1}`;
    toast(bars ? `${name} is ${bars} bar${bars > 1 ? 's' : ''}: Loop takes the last ${bars === 1 ? 'bar' : `${bars} bars`} you played, cut on its bar lines.${engine.playing ? '' : ' Press Play (with the click on, or over a track already looping) and play over it.'}` : `${name}: loops are as long as you play them again.`, 'ok');
  }
  function render() {
    if (!on) return;
    pending.length = Math.min(pending.length, song().tracks.length);
    renderSections(); renderLayers(); renderMacros(); renderLoopTools(); renderOpts(); renderWaiting();
  }

  // Playheads, and the section bar when the song moves on.
  setInterval(() => {
    if (!on || !api.onScreen()) return;
    if (cur() !== shown || (engine.playing ? engine.jumpTo : null) !== shownNext) { if (cur() !== shown) selLoop = null; render(); }
    if (!engine.playing) return;
    const tick = engine.tickAt(performance.now() - api.latencyMs());
    for (const el of document.querySelectorAll('#jam-layers .jloop')) {
      const ti = +el.dataset.li, len = +el.dataset.len, ph = el.querySelector('.ph');
      const silent = engine.tracks?.[ti]?.silent;
      ph.style.display = silent ? 'none' : '';
      if (!silent) ph.style.left = `${mod(tick - baseOf(ti) - +el.dataset.off, len) / len * 100}%`;
    }
  }, 50);

  // ---- controls ----
  $('#loop').onclick = e => loopNow(e.timeStamp);
  $('#clear').onclick = clearNow;
  $('#jam-quant').onclick = () => { opts.quantize = !opts.quantize; saveOpts(); renderOpts(); toast(opts.quantize ? 'Timing help on: notes near a sixteenth are put on it.' : 'Timing help off: loops play back exactly as you played them.'); };
  // Repeat section: on, the section you're in plays over and over; off, the song plays through
  // its sections and you jam over all of it (Loop goes into whichever section is playing).
  $('#jam-repeat').onclick = () => {
    opts.repeat = !opts.repeat; saveOpts(); renderOpts();
    api.goSection(cur());
    render();
    toast(opts.repeat ? 'Repeat section on: the section you\'re in plays over and over.' : 'Repeat section off: the song plays through its sections, and what you loop goes into the one playing.');
  };
  $('#jam-fit').onclick = e => { const v = e.target.closest('[data-fit]')?.dataset.fit; if (v) { opts.fit = v; saveOpts(); renderOpts(); } };
  $('#jam-section-add').onclick = addSection;
  $('#jam-len').onclick = e => { const b = e.target.closest('[data-len]'); if (b) setLength(+b.dataset.len); };
  $('#jam-section-del').onclick = removeSectionNow;
  $('#jam-section-prev').onclick = () => stepSection(-1);
  $('#jam-section-next').onclick = () => stepSection(1);
  $('#jam-sections').onclick = e => { const b = e.target.closest('[data-m]'); if (b) goSection(+b.dataset.m); };
  // Double-click names a section. Enter keeps it, Esc leaves it as it was, empty = no name.
  $('#jam-sections').ondblclick = e => {
    const b = e.target.closest('[data-m]'), i = +b?.dataset.m, sec = song().song[i];
    if (!sec) return;
    const input = Object.assign(document.createElement('input'), { className: 'moment-edit', value: sec.name || '', maxLength: 24, placeholder: `Section ${i + 1}` });
    b.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = keep => {
      if (done) return;
      done = true;
      const name = input.value.trim().slice(0, 24);
      const target = song().song[i];
      if (keep && target && name !== (target.name || '')) { if (name) target.name = name; else delete target.name; api.changed(); api.renderArrange(); } else renderSections();
    };
    input.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); };
    input.onblur = () => finish(true);
  };
  $('#jam-add').onclick = e => api.addTrackMenu(e.currentTarget);

  let knobLearn = null;
  $('#jam-macros').addEventListener('input', e => {
    const name = e.target.closest('.jam-macro')?.dataset.macro, ti = api.selTrack(), t = song().tracks[ti];
    if (!name || !t?.inst) return;
    const list = setMacro(t.inst.patch, name, e.target.value / 1000);
    for (const [id, key, val] of list) api.labFor(ti)?.setParam(id, key, val);
    api.changed({ coalesce: true });
  });
  $('#jam-macros').addEventListener('click', e => {
    const name = e.target.closest('[data-knob]')?.dataset.knob;
    if (!name) return;
    e.preventDefault();
    if (knobLearn === name) { setKnob(name, null); knobLearn = null; toast(`No knob turns ${name} now.`); } else { knobLearn = name; toast('Turn the knob on your controller.'); }
    renderMacros();
  });
  addEventListener('storage', e => { if (e.key === 'mkxl.knobs' && on) renderMacros(); });
  $('#jam-looptools').addEventListener('click', e => { if (e.target.closest('#jam-merge')) { mergeChosen(); return; } const m = e.target.closest('[data-qmode]')?.dataset.qmode; if (m) setLoopQ({ mode: m }); });
  $('#jam-looptools').addEventListener('change', e => { if (e.target.id === 'jam-grid') setLoopQ({ grid: +e.target.value }); });
  $('#jam-layers').addEventListener('click', e => {
    const row = e.target.closest('.layer');
    if (!row) return;
    const ti = +row.dataset.li, act = e.target.closest('[data-act]')?.dataset.act, chip = e.target.closest('.jloop');
    if (act === 'unloop') { removeLoop(cur(), ti, +chip.dataset.k); return; }
    if (chip && +chip.dataset.k >= 0 && e.shiftKey) { // ⇧-click: choose several loops on one track to merge
      const k = +chip.dataset.k, si = cur();
      if (!chosen || chosen.si !== si || chosen.ti !== ti) chosen = { si, ti, ks: new Set(selLoop && selLoop.si === si && selLoop.ti === ti ? [selLoop.k] : []) };
      if (!chosen.ks.delete(k)) chosen.ks.add(k);
      if (ti !== api.selTrack()) api.selectTrack(ti);
      render();
      return;
    }
    if (chip && +chip.dataset.k >= 0) { // a loop: select it (again: let it go), and its track
      const k = +chip.dataset.k, si = cur();
      chosen = null;
      selLoop = selLoop && selLoop.si === si && selLoop.ti === ti && selLoop.k === k ? null : { si, ti, k };
      if (ti !== api.selTrack()) api.selectTrack(ti);
      render();
      return;
    }
    if (act === 'mute') { toggleMute(ti); return; }
    if (ti !== api.selTrack() && !e.target.matches('input')) selectTrack(ti);
    if (act === 'edit-sound') { api.editSound(ti); return; }
    if (act === 'sound') api.pickSound(ti, row.querySelector('.layer-sound'));
  });
  $('#jam-layers').addEventListener('input', e => {
    const row = e.target.closest('.layer');
    if (!row) return;
    const ti = +row.dataset.li, t = song().tracks[ti];
    if (e.target.dataset.act === 'level') { t.vol = +e.target.value; api.changed({ coalesce: true }); api.volumeChanged(ti); }
    else if (e.target.matches('.layer-name')) { t.name = e.target.value.slice(0, 24) || `Track ${ti + 1}`; api.changed({ coalesce: true }); }
  });
  $('#jam-layers').addEventListener('focusout', e => { if (e.target.matches('.layer-name')) { api.renderArrange(); setTimeout(renderLayers, 0); } });

  // Keys, while the Jam view is on screen (the note keys are the computer keyboard's, taken first).
  document.addEventListener('keydown', e => {
    if (!on) return;
    const modk = e.metaKey || e.ctrlKey;
    if (modk || e.altKey) return; // ⌘S, ⌘Z: the page's
    if (e.target.closest?.('input:not([type=range]), select, textarea')) return;
    e.stopImmediatePropagation(); // Arrange's step-editing keys don't apply here
    if (e.repeat) return;
    const digit = /^Digit[1-9]$/.test(e.code) ? +e.code.slice(5) - 1 : -1;
    if (digit >= 0) { e.preventDefault(); if (e.shiftKey) goSection(digit); else selectTrack(digit); return; }
    switch (e.code) {
      case 'Space': e.preventDefault(); api.playStop(); break;
      case 'Enter': e.preventDefault(); loopNow(e.timeStamp); break;
      case 'Backspace': case 'Delete': e.preventDefault(); clearNow(); break;
      case 'KeyM': toggleMute(api.selTrack()); break;
      case 'KeyQ': { const l = selLoop && L.loopsAt(song(), selLoop.si, selLoop.ti)[selLoop.k]; if (l) { const m = J.cleanQ(l.q).mode; setLoopQ({ mode: J.Q_MODES[(J.Q_MODES.indexOf(m) + 1) % J.Q_MODES.length] }); } break; }
      case 'Escape': if (chosen) { chosen = null; render(); } else if (selLoop) { selLoop = null; render(); } break;
      case 'ArrowLeft': e.preventDefault(); stepSection(-1); break;
      case 'ArrowRight': e.preventDefault(); stepSection(1); break;
      case 'ArrowUp': e.preventDefault(); selectTrack(Math.max(0, api.selTrack() - 1)); break;
      case 'ArrowDown': e.preventDefault(); selectTrack(Math.min(song().tracks.length - 1, api.selTrack() + 1)); break;
      default:
    }
  }, true);
  // A button keeps the keyboard after a click, and Enter or Space would press it again.
  $('#jam-view').addEventListener('click', e => e.target.closest('button')?.blur());

  // ---- pads: Loop, Clear and the rest from the controller ----
  // Any pad or button that sends a note, a CC or a program change can be set to an action (the Pads
  // panel), matched with its MIDI channel; a matched note doesn't play.
  const ACTIONS = [['loop', 'Loop'], ['clear', 'Clear'], ['play', 'Play / stop'], ['mute', 'Mute track'], ['layerPrev', 'Track up'], ['layerNext', 'Track down'],
    ...Array.from({ length: 4 }, (_, i) => [`layer${i}`, `Track ${i + 1}`]), ['momentSave', '+ Section'], ['momentPrev', 'Section ◀'], ['momentNext', 'Section ▶'],
    ...Array.from({ length: 4 }, (_, i) => [`moment${i}`, `Section ${i + 1}`]), ['undo', 'Undo']];
  const controls = store.get('controls', {}); // action -> 'n<ch>.<note>' | 'c<ch>.<cc>' | 'p<ch>.<program>' (kept from the Jam tab)
  let padLearn = null;
  function runAction(a, ms) {
    const ti = api.selTrack();
    if (a === 'loop') loopNow(ms);
    else if (a === 'clear') clearNow();
    else if (a === 'play') api.playStop();
    else if (a === 'mute') toggleMute(ti);
    else if (a === 'layerPrev') selectTrack(Math.max(0, ti - 1));
    else if (a === 'layerNext') selectTrack(Math.min(song().tracks.length - 1, ti + 1));
    else if (a === 'momentSave') addSection();
    else if (a === 'momentPrev') stepSection(-1);
    else if (a === 'momentNext') stepSection(1);
    else if (a === 'undo') api.undo();
    else if (a.startsWith('layer')) selectTrack(+a.slice(5));
    else if (a.startsWith('moment')) goSection(+a.slice(6));
  }
  function padOf(d) {
    const type = d[0] & 0xf0, ch = d[0] & 0x0f;
    if (type === 0x90 || type === 0x80) return { key: `n${ch}.${d[1]}`, press: type === 0x90 && d[2] > 0 };
    if (type === 0xb0 && knobCC(d[1])) return { key: `c${ch}.${d[1]}`, press: d[2] >= 64 };
    if (type === 0xc0) return { key: `p${ch}.${d[1]}`, press: true };
    return null;
  }
  const padLabel = key => { const [, kind, ch, n] = key.match(/^(.)(\d+)\.(\d+)$/); return `${{ n: 'note', c: 'CC', p: 'program' }[kind]} ${n} · ch ${+ch + 1}`; };
  // True when the message was a pad's (learned just now, or set to an action): it goes no further.
  function padMessage(d, ms) {
    if (!on) return false;
    const pad = padOf(d);
    if (!pad) return false;
    if (padLearn) {
      if (!pad.press || (pad.key[0] === 'c' && (macroForCC(d[1]) || panelForCC(d[1]) != null))) return pad.key[0] === 'n';
      for (const a of Object.keys(controls)) if (controls[a] === pad.key) delete controls[a];
      controls[padLearn] = pad.key;
      store.set('controls', controls);
      toast(`${ACTIONS.find(x => x[0] === padLearn)[1]}: ${padLabel(pad.key)}.`, 'ok');
      padLearn = null;
      renderPads();
      return true;
    }
    const action = Object.keys(controls).find(a => controls[a] === pad.key);
    if (!action) return false;
    if (pad.press) runAction(action, ms);
    return true;
  }
  // A knob being learned for a macro takes the next CC.
  function knobMessage(cc) {
    if (!on || !knobLearn || !knobCC(cc)) return false;
    setKnob(knobLearn, cc);
    toast(`Knob CC ${cc} now turns ${MACROS.find(m => m[0] === knobLearn)[1]}, on every sound${cc === 1 ? ' (and no longer works as the mod wheel)' : ''}.`, 'ok');
    knobLearn = null;
    renderMacros();
    return true;
  }
  function renderPads() {
    const n = Object.keys(controls).length;
    $('#jam-pads-btn').classList.toggle('on', !$('#jam-pads').hidden);
    $('#jam-pads-sum').textContent = n ? ` ${n}` : '';
    $('#jam-pads-list').innerHTML = ACTIONS.map(([a, label]) => `<button class="pad-act${padLearn === a ? ' learning' : ''}${controls[a] ? ' set' : ''}" data-pad="${a}" title="${controls[a] ? 'Click, then press another pad to change it; click twice to clear it' : 'Click, then press the pad or button on your controller'}"><b>${label}</b><span>${padLearn === a ? 'press a pad…' : controls[a] ? padLabel(controls[a]) : '—'}</span></button>`).join('');
  }
  $('#jam-pads-btn').onclick = () => { $('#jam-pads').hidden = !$('#jam-pads').hidden; padLearn = null; renderPads(); };
  $('#jam-pads-list').onclick = e => {
    const a = e.target.closest('[data-pad]')?.dataset.pad;
    if (!a) return;
    if (padLearn === a) { delete controls[a]; store.set('controls', controls); padLearn = null; } else padLearn = a;
    renderPads();
  };
  renderPads();

  return {
    get on() { return on; },
    repeat: () => opts.repeat,
    show(v) { on = v; if (on) render(); },
    render,
    noteOn, noteOff, setSustain, padMessage, knobMessage,
    tracksChanged() { pending = []; selLoop = null; chosen = null; },
  };
}
