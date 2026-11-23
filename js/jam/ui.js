// The Jam tab: play, press Loop, and what you just played repeats; pick another layer (another
// sound) and build on it. Loops stack on a layer, can be different lengths, and saved "moments"
// (every layer's loops at one point) can be stepped between like sections. The loop logic is in
// model.js and the clock in engine.js; this is the page: sound (one LabSynth per layer), the
// keyboard and MIDI in, and the controls.
import { LabSynth } from '../lab/engine.js';
import { cleanPatch, copyPatch, MACROS, macrosOf, macroValue, setMacro, turnKnob } from '../lab/patch.js';
import { knobMap, setKnob, macroForCC, knobCC } from '../core/knobs.js';
import { FACTORY } from '../lab/sounds.js';
import { storage, placeOf } from '../core/storage.js';
import { STATIC } from '../core/mode.js';
import { attachQwerty } from '../core/qwerty.js';
import { portLabel } from '../core/midiports.js';
import { soundReporter } from '../core/sounding.js';
import { showAudioDelay } from '../core/audiodelay.js';
import { openSoundPicker } from '../core/soundpicker.js';
import * as J from './model.js';
import { JamEngine } from './engine.js';
import { jamToSong } from './tosong.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`mkxl.jam.${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`mkxl.jam.${key}`, JSON.stringify(value)); } catch { /* storage full or unavailable */ } },
};
function toast(text, kind = '') {
  const el = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: text });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}
const prefs = { keysIn: null, ...store.get('prefs', {}) };
const savePrefs = () => store.set('prefs', prefs);
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
const reportSound = soundReporter(channel, 'jam');
const onScreen = () => !window.frameElement || !window.frameElement.hidden;
const COLOURS = ['var(--g0)', 'var(--g1)', 'var(--g2)', '#4f9d8f', '#5b7fc7', '#a56cc1', '#c75b8a', '#8a9a4b'];

// ---------------------------------------------------------------------------------------------
// The jam

// The layers a new jam starts with: a kit, a bass and two for everything else.
const STARTERS = [['Drums', '909 Kit'], ['Bass', 'Finger Bass'], ['Keys', 'Grand Piano'], ['Lead', 'Nylon Pluck']];
const factorySound = name => { const p = FACTORY.find(x => x.name === name) || FACTORY[0]; return { kind: 'lab', name: p.name, patch: cleanPatch(p) }; };
const cleanSound = s => {
  if (s?.kind !== 'lab' || !s.patch) return null;
  try { return { kind: 'lab', name: String(s.name || s.patch.name || 'Sound').slice(0, 40), patch: cleanPatch(s.patch) }; } catch { return null; }
};
function newJam() {
  const jam = J.cleanJam({ name: 'Untitled jam' });
  for (const [name, sound] of STARTERS) J.addLayer(jam, name, factorySound(sound));
  return jam;
}

let jam = null, cur = 0, fileName = null, dirty = false;
let pending = []; // per layer: what was played since its last Loop or Clear, [{ ms, off, note, vel }]
let queued = null; // the moment waiting for the next bar
let selLoop = null; // the loop whose timing the strip under the macros shows (a loop object in the jam)
const undo = [], redo = [];
let lastTag = null, saveTimer = null;

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set('working', { jam, fileName, dirty }), 300);
}
// Every change to the jam goes through here: fn makes it, and ⌘Z takes it back. Changes with the
// same tag in a row (a slider being dragged, sounds being tried) are one undo step.
function commit(fn, { tag = null, render = true } = {}) {
  if (!(tag && tag === lastTag)) { undo.push(JSON.stringify(jam)); if (undo.length > 40) undo.shift(); redo.length = 0; }
  lastTag = tag;
  fn();
  touched(render);
}
function touched(render = true) {
  dirty = true;
  persist();
  syncSynths();
  if (render) renderAll();
}
function restore(json) {
  jam = J.cleanJam(JSON.parse(json), cleanSound);
  if (!jam.layers.length) jam = newJam();
  engine.jam = jam;
  engine.adopt();
  pending = jam.layers.map(() => []);
  cur = Math.min(cur, jam.layers.length - 1);
  queued = null;
  lastTag = null;
  selLoop = null;
}
function stepUndo(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(jam));
  restore(from.pop());
  touched();
}

// ---------------------------------------------------------------------------------------------
// Sound: every layer has its own synth, all through one limiter

const ac = new AudioContext({ latencyHint: 'interactive' });
const limiter = ac.createDynamicsCompressor();
limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
limiter.connect(ac.destination);
const synths = []; // by layer: { synth, json }

function wake() { if (ac.state !== 'running') ac.resume().then(showAudio); }
const showAudio = () => { $('#audio-status').hidden = ac.state === 'running'; };
addEventListener('pointerdown', wake, true);
addEventListener('keydown', wake, true);
ac.onstatechange = showAudio;
showAudioDelay($('#audio-delay'), ac);
const latencyMs = () => ((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000;
const atTime = ms => Math.max(ac.currentTime, ac.currentTime + (ms - performance.now()) / 1000);

function syncSynths() {
  while (synths.length > jam.layers.length) synths.pop().synth.silence();
  jam.layers.forEach((layer, i) => {
    const s = synths[i] ||= { synth: new LabSynth(ac, limiter), json: '' };
    const json = JSON.stringify(layer.sound.patch);
    if (json !== s.json) { s.synth.setPatch(layer.sound.patch); s.json = json; }
    s.synth.setGain(layer.level * 1.25);
    if (s.synth.tempo !== jam.bpm) s.synth.setTempo(jam.bpm);
  });
}
const synthOf = i => synths[i]?.synth;
const isKit = layer => !!layer?.sound.patch.modules?.some(m => m.type === 'drums' && !m.off);

function clickAt(ms, accent) {
  const t = atTime(ms), o = ac.createOscillator(), g = ac.createGain();
  o.type = 'square';
  o.frequency.value = accent ? 1600 : 1100;
  g.gain.setValueAtTime(accent ? 0.22 : 0.14, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
  o.connect(g).connect(ac.destination); // around the limiter, so the click doesn't duck the music
  o.start(t);
  o.stop(t + 0.05);
}

const engine = new JamEngine({
  note: (li, note, vel, at, dur) => { const s = synthOf(li); if (s) s.play(note, vel, s.atTime(at), dur / 1000); },
  click: clickAt,
});
// The clock is driven from a Worker: page timers slow to a crawl in a background tab.
let ticker = null;
try {
  ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25);'], { type: 'text/javascript' })));
  ticker.onmessage = () => engine.pump();
} catch { setInterval(() => engine.pump(), 25); }

function play(atMs) {
  wake();
  channel?.postMessage({ type: 'stop-sequencer' }); // one clock at a time
  engine.play(atMs);
  renderTop();
}
function stop() {
  if (!engine.playing) return;
  engine.stop();
  for (const s of synths) s.synth.allOff();
  renderAll();
}
// The sequencer started: the jam gives way.
channel?.addEventListener('message', e => { if (e.data?.type === 'transport' && e.data.playing && engine.playing) { stop(); toast('The Sequencer started, so the jam stopped.'); } });

// ---------------------------------------------------------------------------------------------
// Playing, and remembering what was played

const held = new Map(); // note -> { li, rec }
let sustain = false;
const sustained = []; // keys let go while the pedal is down: [{ li, rec }]

function noteOn(note, vel, ms = performance.now()) {
  wake();
  if (held.has(note)) noteOff(note, ms);
  const layer = jam.layers[cur], p = pending[cur], s = synthOf(cur);
  if (!layer || !s) return;
  // With the clock stopped, a pause of a few seconds means a new start (as Capture splits takes).
  if (!engine.playing && p.length) {
    const last = Math.max(...p.map(r => r.off ?? Infinity));
    if (ms - last > 4000) p.length = 0;
  }
  if (p.length > 4000) p.splice(0, 1000);
  const rec = { ms, off: null, note, vel };
  const was = p.length;
  p.push(rec);
  held.set(note, { li: cur, rec });
  s.noteOn(note, vel, ac.currentTime);
  reportSound(layer.sound);
  if (!was) renderWaiting();
  else $('#loop-what').textContent = waitingText();
}
function noteOff(note, ms = performance.now()) {
  const h = held.get(note);
  if (!h) return;
  held.delete(note);
  if (sustain) { sustained.push(h); return; }
  h.rec.off = ms;
  synthOf(h.li)?.noteOff(note, ac.currentTime);
}
function setSustain(on, ms = performance.now()) {
  sustain = on;
  for (const s of synths) s.synth.setPedal('sustain', on);
  if (on) return;
  for (const h of sustained.splice(0)) if (held.get(h.rec.note)?.rec !== h.rec) { h.rec.off = ms; if (!held.has(h.rec.note)) synthOf(h.li)?.noteOff(h.rec.note, ac.currentTime); }
}
// Tone, Mood and Shape of the selected layer's sound (lab/patch.js): from the sliders, or from
// the controller knobs set to them (core/knobs.js, shared with the Sound Lab and the Sequencer).
// Any other knob turns a setting the sound itself learned in the Sound Lab.
let knobLearn = null; // the macro waiting for a knob to be turned
function knob(cc, v) {
  if (knobLearn && knobCC(cc)) {
    setKnob(knobLearn, cc);
    toast(`Knob CC ${cc} now turns ${MACROS.find(m => m[0] === knobLearn)[1]}, on every sound.`, 'ok');
    knobLearn = null;
    renderMacros();
    return;
  }
  const layer = jam.layers[cur];
  if (!layer) return;
  const before = JSON.stringify(jam), list = turnKnob(layer.sound.patch, cc, v, macroForCC);
  if (!list) return;
  if (lastTag !== `knob${cur}.${cc}`) { undo.push(before); if (undo.length > 40) undo.shift(); redo.length = 0; lastTag = `knob${cur}.${cc}`; }
  for (const [id, key, val] of list) synthOf(cur)?.setParam(id, key, val);
  synths[cur].json = JSON.stringify(layer.sound.patch);
  dirty = true;
  persist();
  syncMacros();
  renderTop();
}
function onMessage(d, ms) {
  const type = d[0] & 0xf0;
  if (type === 0x90 && d[2] > 0) noteOn(d[1], d[2], ms);
  else if (type === 0x80 || type === 0x90) noteOff(d[1], ms);
  else if (type === 0xe0) synthOf(cur)?.setBend((((d[2] << 7) | d[1]) - 8192) / 8192);
  else if (type === 0xb0) {
    if (d[1] === 64) setSustain(d[2] >= 64, ms);
    else if (d[1] === 67) synthOf(cur)?.setPedal('soft', d[2] >= 64);
    else { if (d[1] === 1) synthOf(cur)?.setWheel(d[2] / 127); knob(d[1], d[2]); }
  }
}

// Loop: what was played on this layer becomes a loop.
function loopNow(ms = performance.now()) {
  const layer = jam.layers[cur], p = pending[cur];
  if (!p.length) { toast('Play something first: Loop repeats what you just played on this layer.'); return; }
  if (layer.loops.length >= J.MAX_LOOPS) { toast(`A layer holds ${J.MAX_LOOPS} loops. Clear one first.`, 'err'); return; }
  let loop = null, starts = false, said = '';
  if (engine.playing) {
    // The clock is running: the loop is cut to whole bars. You play to what you hear, which comes
    // out a little after the clock (the output's delay), so your times are moved back by that.
    const tk = m => engine.tickAt(m - latencyMs());
    const all = p.map(r => ({ t: tk(r.ms), off: r.off === null ? null : tk(r.off), note: r.note, vel: r.vel }));
    const press = tk(ms), ref = jam.fit === 'longest' ? J.longestLoop(jam) : null;
    // Only the phrase just played: one pass of the longest loop back from the press (as played: two
    // bars), and further only where the playing ran on without a break.
    const played = ref ? J.phrase(all, press, ref.length, J.BAR) : J.phrase(all, press, J.BAR * 2, J.BAR * 2);
    // It sits within the longest loop (same length, same place), unless that's switched off.
    const fit = ref ? J.fitSpan(played[0].t, press, ref) : null;
    loop = J.makeLoop(played, { ...(fit || J.barSpan(played[0].t, press)), press, quantize: jam.quantize });
  } else {
    const first = p[0].ms, empty = J.isEmpty(jam);
    // A first loop's length is corrected by the notes themselves (with timing help on): the press
    // alone, a little early or late, would set a tempo and a grid the notes don't sit on.
    const dur = empty && jam.quantize ? J.fitLength(p.map(r => r.ms - first), ms - first) : ms - first;
    if (dur < 400) { toast('That was too short to loop. Play a phrase, then press Loop where it should start again.'); return; }
    let length;
    if (empty) {
      // Nothing to keep time with: this loop sets the tempo.
      const fit = J.fitTempo(dur);
      jam.bpm = fit.bpm;
      length = fit.beats * J.TPB;
      said = ` at ${fit.bpm} BPM`;
    } else {
      length = Math.max(1, Math.min(J.MAX_BARS, Math.round(dur / (engine.msPerTick * J.BAR)))) * J.BAR;
      const ref = J.longestLoop(jam);
      if (jam.fit === 'longest' && ref.length % J.BAR === 0) length = Math.min(Math.floor(J.MAX_BARS * J.BAR / ref.length) || 1, Math.ceil(length / ref.length)) * ref.length;
    }
    const per = empty ? dur / length : engine.msPerTick, tk = m => (m - first) / per;
    // A key that went down with the press (within a thirty-second before it) is the next pass's
    // first note, not part of this loop.
    loop = J.makeLoop(p.map(r => ({ t: tk(r.ms), off: r.off === null ? null : tk(r.off), note: r.note, vel: r.vel })), { start: 0, length, press: tk(ms), quantize: jam.quantize, tail: 12 });
    starts = empty ? first + dur : ms; // the loop point, which a corrected length may put just before or after the press
  }
  if (!loop) { toast('Nothing of that fell inside the loop. Try again.'); return; }
  commit(() => { layer.loops.push(loop); p.length = 0; selLoop = loop; }); // selected, so its timing can be changed straight away
  if (starts) play(starts);
  toast(`${layer.name}: looping ${J.loopBars(loop)}${said}.`, 'ok');
}
// Clear: first what's waiting, then the newest loop.
function clearNow() {
  const layer = jam.layers[cur], p = pending[cur];
  if (p.length) { p.length = 0; renderWaiting(); return; }
  if (!layer.loops.length) return;
  commit(() => layer.loops.pop());
  synthOf(cur)?.allOff();
}
function toggleMute(li) {
  commit(() => { jam.layers[li].muted = !jam.layers[li].muted; });
  if (jam.layers[li].muted) synthOf(li)?.allOff();
}
function selectLayer(li) {
  if (!jam.layers[li] || li === cur) return;
  cur = li;
  renderAll();
}

// Moments
function saveMoment() {
  if (J.isEmpty(jam)) { toast('Nothing is looping yet.'); return; }
  const at = J.momentIndex(jam);
  if (at >= 0) { toast(`That's already moment ${at + 1}.`); return; }
  if (jam.moments.length >= J.MAX_MOMENTS) { toast(`A jam holds ${J.MAX_MOMENTS} moments.`, 'err'); return; }
  commit(() => jam.moments.push(J.snapshot(jam)));
  toast(`Saved as moment ${jam.moments.length}.`, 'ok');
}
function goMoment(i) {
  const m = jam.moments[i];
  if (!m) return;
  queued = i;
  const at = engine.atNextBar(() => { queued = null; commit(() => J.applyMoment(jam, m)); });
  if (at !== null) renderPanel();
}
const stepMoment = d => {
  if (!jam.moments.length) return;
  const at = queued ?? J.momentIndex(jam);
  goMoment(at < 0 ? (d > 0 ? 0 : jam.moments.length - 1) : Math.max(0, Math.min(jam.moments.length - 1, at + d)));
};

// ---------------------------------------------------------------------------------------------
// The page

const waitingText = () => { const n = pending[cur]?.length || 0; return n ? `${n} note${n === 1 ? '' : 's'} waiting` : 'play, then press'; };
function renderWaiting() {
  $('#loop').classList.toggle('waiting', !!pending[cur]?.length);
  $('#loop-what').textContent = waitingText();
  $('#clear-what').textContent = pending[cur]?.length ? 'what you played' : jam.layers[cur]?.loops.length ? 'newest loop' : '';
  document.querySelectorAll('.layer').forEach(el => el.classList.toggle('waiting', !!pending[+el.dataset.li]?.length));
}
function renderTop() {
  $('#play').classList.toggle('playing', engine.playing);
  document.body.classList.toggle('playing', engine.playing);
  if (document.activeElement !== $('#bpm')) $('#bpm').value = Math.round(jam.bpm);
  $('#click').classList.toggle('on', jam.click);
  $('#quant').classList.toggle('on', jam.quantize);
  document.querySelectorAll('#fit button').forEach(b => b.classList.toggle('on', b.dataset.fit === jam.fit));
  if (document.activeElement !== $('#jam-name')) $('#jam-name').value = jam.name;
  $('#dirty').hidden = !dirty;
  $('#delete').hidden = !fileName;
  $('#undo').disabled = !undo.length;
  $('#redo').disabled = !redo.length;
  if (!engine.playing) $('#pos').textContent = '—';
  document.title = `${dirty ? '• ' : ''}${jam.name} · Jam · Ostinato`;
}
function renderPanel() {
  const at = J.momentIndex(jam);
  $('#moments').innerHTML = jam.moments.map((m, i) => `<button class="moment${i === at ? ' on' : ''}${i === queued ? ' next' : ''}" data-m="${i}" title="Moment ${i + 1}${i < 9 ? ` (⇧${i + 1})` : ''}: ${m.layers.reduce((n, l) => n + l.loops.length, 0)} loops. Click to go to it${engine.playing ? ' on the next bar' : ''}">${i + 1}</button>`).join('');
  $('#moment-del').disabled = at < 0;
  renderWaiting();
}
function loopHTML(loop, li, k) {
  const lo = Math.min(...loop.notes.map(n => n.note)), hi = Math.max(...loop.notes.map(n => n.note)), span = Math.max(11, hi - lo), h = 100 / (span + 1);
  const w = Math.max(56, Math.min(448, loop.length / J.BAR * 56)), min = loop.length / w * 5;
  const timing = loop.q?.mode === 'tight' ? ' · tight' : loop.q?.mode === 'light' ? ' · light' : '';
  return `<div class="jloop${loop === selLoop ? ' sel' : ''}" data-li="${li}" data-k="${k}" style="width:${w}px" title="${J.loopBars(loop)}, ${loop.notes.length} notes. Click to change its timing">
    <svg viewBox="0 0 ${loop.length} 100" preserveAspectRatio="none">${loop.notes.filter(n => !n.mute).map(n => `<rect x="${n.pos}" y="${((hi - n.note + (span - (hi - lo)) / 2) * h).toFixed(1)}" width="${Math.max(min, Math.min(n.len, loop.length - n.pos))}" height="${Math.max(6, h).toFixed(1)}" opacity="${(0.45 + n.vel / 127 * 0.55).toFixed(2)}"/>`).join('')}</svg>
    <i class="ph"></i><span class="len">${J.loopBars(loop)}${timing}</span><button class="x" data-act="unloop" title="Remove this loop">✕</button></div>`;
}
function renderLayers() {
  const typing = document.activeElement?.matches?.('.layer-name') ? document.activeElement.closest('.layer')?.dataset.li : null;
  if (typing !== null && typing !== undefined) return; // don't rebuild the row being renamed
  $('#layers').innerHTML = jam.layers.map((l, i) => `<div class="layer${i === cur ? ' on' : ''}${l.muted ? ' muted' : ''}${pending[i]?.length ? ' waiting' : ''}" data-li="${i}" style="--lc:${COLOURS[i % COLOURS.length]}">
    <div class="layer-num" title="Layer ${i + 1} (press ${i + 1}). The light is on when something you played is waiting to be looped"><i class="led"></i>${i + 1}</div>
    <div class="layer-id">
      <input class="layer-name" value="${esc(l.name)}" maxlength="24" spellcheck="false" autocomplete="off" aria-label="Layer name">
      <div class="layer-ctl">
        <button class="small layer-sound" data-act="sound" title="Choose this layer's sound">${esc(l.sound.name)}</button>
        <input type="range" data-act="level" min="0" max="100" value="${Math.round(l.level * 100)}" title="Level" aria-label="Level">
        <button class="small mute${l.muted ? ' on' : ''}" data-act="mute" title="Mute this layer's loops (M). You can still play it">M</button>
        ${jam.layers.length > 1 ? '<button class="small ghost layer-x" data-act="remove" title="Remove this layer and its loops">✕</button>' : ''}
      </div>
    </div>
    <div class="layer-loops">${l.loops.length ? l.loops.map((loop, k) => loopHTML(loop, i, k)).join('') : `<span class="layer-empty">${i === cur ? 'No loops yet: play, then press Loop.' : 'No loops yet.'}</span>`}</div>
  </div>`).join('');
  $('#add-layer').hidden = jam.layers.length >= J.MAX_LAYERS;
}
function renderMacros() {
  const layer = jam.layers[cur], ms = layer ? macrosOf(layer.sound.patch) : {}, map = knobMap();
  $('#macros').innerHTML = `<span class="jam-h" title="Three controls every sound has. Here they change the selected layer's sound, in this jam only">${esc(layer?.name || '')}</span>` + MACROS.map(([name, label]) => {
    const v = layer ? macroValue(layer.sound.patch, ms[name]) : null;
    return `<label class="jam-macro" data-macro="${name}" title="${label}: ${name === 'tone' ? 'brighter or darker' : name === 'mood' ? 'more or less of its space or character' : 'how it starts or rings'}. What it moves is set in the Sound Lab">${label}
      <input type="range" min="0" max="1000" step="1" value="${v === null ? 0 : Math.round(v * 1000)}"${v === null ? ' disabled' : ''}>
      <button class="small macro-cc${knobLearn === name ? ' learning' : ''}" data-knob="${name}" title="The controller knob that turns ${label}, on every sound and in every tab. Click, then turn a knob, to change it; click twice for no knob">${knobLearn === name ? 'turn a knob…' : map[name] != null ? `CC ${map[name]}` : 'no knob'}</button></label>`;
  }).join('');
}
function syncMacros() {
  const layer = jam.layers[cur];
  if (!layer) return;
  const ms = macrosOf(layer.sound.patch);
  for (const el of document.querySelectorAll('#macros .jam-macro')) {
    const inp = el.querySelector('input'), v = macroValue(layer.sound.patch, ms[el.dataset.macro]);
    if (inp !== document.activeElement && v !== null) inp.value = Math.round(v * 1000);
  }
}
// The selected loop's timing: as played, light or tight, and the grid.
const Q_LABELS = { off: ['As played', 'Every note exactly where you played it'], light: ['Light', 'Notes close to a grid line go onto it; the rest stay where you played them, so triplets and pushed notes survive'], tight: ['Tight', 'Every note goes onto the nearest grid line'] };
function loopPlace(loop) {
  for (const [li, l] of jam.layers.entries()) { const k = l.loops.indexOf(loop); if (k >= 0) return { li, k }; }
  return null;
}
function renderLoopTools() {
  const at = selLoop && loopPlace(selLoop);
  if (!at) selLoop = null;
  const el = $('#loop-tools');
  if (!selLoop) { el.innerHTML = '<span class="jam-h">Loop timing</span><span class="hint">Click a loop below to tighten or loosen its timing. The one you just made is selected for you.</span>'; return; }
  const q = J.cleanQ(selLoop.q), kept = selLoop.notes.some(n => n.raw !== undefined);
  el.innerHTML = `<span class="jam-h" title="The selected loop (outlined below). Press Q to step through its timing">${esc(jam.layers[at.li].name)} · loop ${at.k + 1} · ${J.loopBars(selLoop)}</span>
    <span class="seg-btn">${J.Q_MODES.map(m => `<button data-qmode="${m}" class="${q.mode === m ? 'on' : ''}" title="${Q_LABELS[m][1]}">${Q_LABELS[m][0]}</button>`).join('')}</span>
    <label class="field" title="The grid notes are moved to">Grid <select id="loop-grid"${q.mode === 'off' ? ' disabled' : ''}>${J.GRIDS.map(([label, g]) => `<option value="${g}"${g === q.grid ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    <span class="hint">${kept ? 'Nothing is lost: As played always brings back exactly what you played.' : 'This loop was made before timing was kept, so As played is how it is now.'}</span>`;
}
function setLoopQ(q) {
  if (!selLoop) return;
  const loop = selLoop;
  commit(() => J.requantize(loop, { ...J.cleanQ(loop.q), ...q }));
}
function renderAll() { renderTop(); renderPanel(); renderLayers(); renderMacros(); renderLoopTools(); }

// The position and every loop's playhead, while playing and on screen.
setInterval(() => {
  if (!engine.playing || !onScreen()) return;
  const tick = Math.max(0, engine.tickAt(performance.now() - latencyMs()));
  $('#pos').textContent = `BAR ${Math.floor(tick / J.BAR) + 1}.${Math.floor(tick % J.BAR / J.TPB) + 1}`;
  for (const el of document.querySelectorAll('.jloop')) {
    const loop = jam.layers[+el.dataset.li]?.loops[+el.dataset.k];
    if (loop) el.querySelector('.ph').style.left = `${J.loopPhase(loop, tick) * 100}%`;
  }
}, 50);

$('#play').onclick = () => (engine.playing ? stop() : play());
$('#stop').onclick = stop;
$('#loop').onclick = e => loopNow(e.timeStamp);
$('#clear').onclick = clearNow;
$('#click').onclick = () => { jam.click = !jam.click; touched(); if (jam.click && !engine.playing) play(); };
$('#quant').onclick = () => { jam.quantize = !jam.quantize; touched(); toast(jam.quantize ? 'Timing help on: notes near a sixteenth are put on it.' : 'Timing help off: loops play back exactly as you played them.'); };
$('#fit').onclick = e => { const v = e.target.closest('[data-fit]')?.dataset.fit; if (v && v !== jam.fit) { jam.fit = v; touched(); } };
$('#bpm').onchange = e => {
  const v = Math.max(40, Math.min(240, +e.target.value || jam.bpm));
  commit(() => engine.setBpm(v), { tag: 'bpm' });
};
$('#panic').onclick = () => { for (const s of synths) s.synth.silence(); held.clear(); sustained.length = 0; };
$('#undo').onclick = () => stepUndo(undo, redo);
$('#redo').onclick = () => stepUndo(redo, undo);
$('#moment-save').onclick = saveMoment;
$('#moment-prev').onclick = () => stepMoment(-1);
$('#moment-next').onclick = () => stepMoment(1);
$('#moment-del').onclick = () => { const at = J.momentIndex(jam); if (at >= 0) commit(() => jam.moments.splice(at, 1)); };
$('#moments').onclick = e => { const b = e.target.closest('[data-m]'); if (b) goMoment(+b.dataset.m); };
$('#add-layer').onclick = () => {
  commit(() => { J.addLayer(jam, `Layer ${jam.layers.length + 1}`, factorySound('Nylon Pluck')); pending.push([]); cur = jam.layers.length - 1; });
};
$('#jam-name').oninput = e => { jam.name = e.target.value.trim().slice(0, 40) || 'Untitled jam'; dirty = true; persist(); renderTop(); };

$('#macros').addEventListener('input', e => {
  const name = e.target.closest('.jam-macro')?.dataset.macro, layer = jam.layers[cur];
  if (!name || !layer) return;
  const before = JSON.stringify(jam), list = setMacro(layer.sound.patch, name, e.target.value / 1000), tag = `macro${cur}.${name}`;
  if (lastTag !== tag) { undo.push(before); if (undo.length > 40) undo.shift(); redo.length = 0; lastTag = tag; }
  for (const [id, key, val] of list) synthOf(cur)?.setParam(id, key, val);
  synths[cur].json = JSON.stringify(layer.sound.patch);
  dirty = true;
  persist();
  renderTop();
});
$('#macros').addEventListener('click', e => {
  const name = e.target.closest('[data-knob]')?.dataset.knob;
  if (!name) return;
  e.preventDefault();
  if (knobLearn === name) { setKnob(name, null); knobLearn = null; toast(`No knob turns ${name} now.`); } else { knobLearn = name; toast('Turn the knob on your controller.'); }
  renderMacros();
});
addEventListener('storage', e => { if (e.key === 'mkxl.knobs') renderMacros(); });
$('#loop-tools').addEventListener('click', e => { const m = e.target.closest('[data-qmode]')?.dataset.qmode; if (m) setLoopQ({ mode: m }); });
$('#loop-tools').addEventListener('change', e => { if (e.target.id === 'loop-grid') setLoopQ({ grid: +e.target.value }); });
$('#layers').addEventListener('click', e => {
  const row = e.target.closest('.layer');
  if (!row) return;
  const li = +row.dataset.li, act = e.target.closest('[data-act]')?.dataset.act;
  const jl = e.target.closest('.jloop');
  if (jl && act !== 'unloop') { // a loop: select it (again: let it go), and its layer
    const loop = jam.layers[li].loops[+jl.dataset.k];
    selLoop = selLoop === loop ? null : loop;
    cur = li;
    renderAll();
    return;
  }
  if (act === 'mute') { toggleMute(li); return; }
  if (act === 'remove') {
    commit(() => { J.removeLayer(jam, li); pending.splice(li, 1); synths.splice(li, 1)[0]?.synth.silence(); cur = Math.min(cur > li ? cur - 1 : cur, jam.layers.length - 1); });
    return;
  }
  if (act === 'unloop') { const k = +e.target.closest('.jloop').dataset.k; commit(() => jam.layers[li].loops.splice(k, 1)); synthOf(li)?.allOff(); return; }
  if (li !== cur && !e.target.matches('input')) selectLayer(li); else if (li !== cur) { cur = li; renderTop(); renderPanel(); renderMacros(); document.querySelectorAll('.layer').forEach(el => el.classList.toggle('on', +el.dataset.li === cur)); }
  if (act === 'sound') {
    const layer = jam.layers[li], anchor = document.querySelector(`.layer[data-li="${li}"] .layer-sound`);
    openSoundPicker({ anchor, title: `Sound for ${layer.name}`, instruments: ['synth'], isCurrent: x => x.name === layer.sound.name,
      onPick: item => {
        commit(() => { layer.sound = { kind: 'lab', name: item.sound.name, patch: cleanPatch(item.sound.patch) }; }, { tag: `sound${li}`, render: false });
        renderMacros();
        const b = document.querySelector(`.layer[data-li="${li}"] .layer-sound`);
        if (b) b.textContent = layer.sound.name;
        // Hear it: a short note, unless its loops are already playing it.
        if (!(engine.playing && layer.loops.length && !layer.muted)) { const s = synthOf(li); s.ready().then(() => s.play(isKit(layer) ? 36 : 60, 96, ac.currentTime + 0.03, 0.4)); }
      } });
  }
});
$('#layers').addEventListener('input', e => {
  const row = e.target.closest('.layer');
  if (!row) return;
  const li = +row.dataset.li;
  if (e.target.dataset.act === 'level') commit(() => { jam.layers[li].level = e.target.value / 100; }, { tag: `level${li}`, render: false });
  else if (e.target.matches('.layer-name')) commit(() => { jam.layers[li].name = e.target.value.slice(0, 24) || `Layer ${li + 1}`; }, { tag: `name${li}`, render: false });
});
$('#layers').addEventListener('focusout', e => { if (e.target.matches('.layer-name')) setTimeout(renderLayers, 0); });
// A button keeps the keyboard after a click, and Enter or Space would press it again.
document.addEventListener('click', e => e.target.closest('button')?.blur());

document.addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
  if (e.target.closest?.('input:not([type=range]), select, textarea')) { if (e.key === 'Enter') e.target.blur(); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) stepUndo(redo, undo); else stepUndo(undo, redo); return; }
  if (mod || e.altKey || e.repeat) return;
  const digit = /^Digit[1-9]$/.test(e.code) ? +e.code.slice(5) - 1 : -1;
  if (digit >= 0) { e.preventDefault(); if (e.shiftKey) goMoment(digit); else selectLayer(digit); return; }
  switch (e.code) {
    case 'Space': e.preventDefault(); if (engine.playing) stop(); else play(); break;
    case 'Enter': e.preventDefault(); loopNow(e.timeStamp); break;
    case 'Backspace': case 'Delete': e.preventDefault(); clearNow(); break;
    case 'KeyM': toggleMute(cur); break;
    case 'KeyQ': if (selLoop) { const m = J.cleanQ(selLoop.q).mode; setLoopQ({ mode: J.Q_MODES[(J.Q_MODES.indexOf(m) + 1) % J.Q_MODES.length] }); } break;
    case 'Escape': if (selLoop) { selLoop = null; renderAll(); } break;
    case 'ArrowLeft': e.preventDefault(); stepMoment(-1); break;
    case 'ArrowRight': e.preventDefault(); stepMoment(1); break;
    case 'ArrowUp': e.preventDefault(); selectLayer(Math.max(0, cur - 1)); break;
    case 'ArrowDown': e.preventDefault(); selectLayer(Math.min(jam.layers.length - 1, cur + 1)); break;
    default:
  }
});

// ---------------------------------------------------------------------------------------------
// Files: jams are kept with your sounds (model.js jamFile)

let saved = [];
async function refreshSaved() {
  try { saved = (await storage.list('instruments')).filter(x => J.isJamFile(x.patch)); } catch { saved = []; }
  $('#open').innerHTML = `<option value="">${saved.length ? 'Open…' : 'No saved jams'}</option>${saved.map(x => `<option value="${esc(x.file)}">${esc(x.patch.title || x.name)}</option>`).join('')}`;
  $('#open').disabled = !saved.length;
}
async function save() {
  await refreshSaved();
  const file = J.jamFile(jam), clash = saved.find(x => x.name === file.name);
  if (clash && clash.file !== fileName) { toast(`Another jam is already called "${jam.name}". Give this one a different name.`, 'err'); return; }
  try {
    const old = fileName;
    fileName = await storage.save('instruments', file);
    if (old && old !== fileName) await storage.remove('instruments', old).catch(() => {}); // renamed
    dirty = false;
    persist();
    renderTop();
    await refreshSaved();
    channel?.postMessage({ type: 'instruments-changed' });
    toast(`Saved (${placeOf('instruments', fileName)}).`, 'ok');
  } catch (err) { toast(`Couldn't save: ${err.message}.${STATIC ? '' : ' Is serve.py running?'}`, 'err'); }
}
// Opening or starting another jam never asks: the one you had is one Undo away.
function open(next, file) {
  stop();
  undo.push(JSON.stringify(jam));
  redo.length = 0;
  restore(JSON.stringify(next));
  fileName = file;
  cur = 0;
  syncSynths();
  dirty = false;
  persist();
  renderAll();
}
$('#save').onclick = save;
// → Sequencer: the jam as a new song there (tosong.js). The Sequencer answers with 'song-made'.
$('#to-seq').onclick = () => {
  const made = jamToSong(jam);
  if (!made) { toast('Nothing is looping yet, so there is nothing to send.'); return; }
  stop();
  channel?.postMessage({ type: 'song-from-jam', song: made.song, notes: made.notes });
};
channel?.addEventListener('message', e => { if (e.data?.type === 'song-made' && onScreen()) toast(e.data.text, e.data.ok ? 'ok' : 'err'); });
$('#new').onclick = () => { open(newJam(), null); toast('A new jam. Undo brings the last one back.'); };
$('#open').onchange = e => {
  const x = saved.find(s => s.file === e.target.value);
  e.target.value = '';
  if (x) open(x.patch.jam, x.file);
};
$('#delete').onclick = async () => {
  if (!fileName) return;
  try {
    await storage.remove('instruments', fileName);
    toast(STATIC ? 'Removed from your saved jams. It stays open here, unsaved.' : 'Moved to data/instruments/deleted/. It stays open here, unsaved.');
    fileName = null;
    dirty = true;
    persist();
    renderTop();
    refreshSaved();
    channel?.postMessage({ type: 'instruments-changed' });
  } catch (err) { toast(`Couldn't delete: ${err.message}`, 'err'); }
};
channel?.addEventListener('message', e => { if (e.data?.type === 'instruments-changed') refreshSaved(); });

// ---------------------------------------------------------------------------------------------
// MIDI in and the computer keyboard

// ---- pads: Loop, Clear and the rest from the controller ----
//
// Any pad or button that sends a note, a controller (CC) or a program change can be set to a jam
// action (the Pads panel). It's matched with its MIDI channel, so a pad's note 36 on channel 10
// isn't the keyboard's note 36 on channel 1; a matched note doesn't play the layer.
const ACTIONS = [['loop', 'Loop'], ['clear', 'Clear'], ['play', 'Play / stop'], ['mute', 'Mute layer'], ['layerPrev', 'Layer up'], ['layerNext', 'Layer down'],
  ...Array.from({ length: 4 }, (_, i) => [`layer${i}`, `Layer ${i + 1}`]), ['momentSave', 'Save moment'], ['momentPrev', 'Moment ◀'], ['momentNext', 'Moment ▶'],
  ...Array.from({ length: 4 }, (_, i) => [`moment${i}`, `Moment ${i + 1}`]), ['click', 'Click'], ['undo', 'Undo']];
let controls = store.get('controls', {}); // action -> 'n<ch>.<note>' | 'c<ch>.<cc>' | 'p<ch>.<program>'
let padLearn = null; // the action waiting for a pad
function runAction(a, ms) {
  if (a === 'loop') loopNow(ms);
  else if (a === 'clear') clearNow();
  else if (a === 'play') { if (engine.playing) stop(); else play(); }
  else if (a === 'mute') toggleMute(cur);
  else if (a === 'layerPrev') selectLayer(Math.max(0, cur - 1));
  else if (a === 'layerNext') selectLayer(Math.min(jam.layers.length - 1, cur + 1));
  else if (a === 'momentSave') saveMoment();
  else if (a === 'momentPrev') stepMoment(-1);
  else if (a === 'momentNext') stepMoment(1);
  else if (a === 'click') $('#click').click();
  else if (a === 'undo') stepUndo(undo, redo);
  else if (a.startsWith('layer')) selectLayer(+a.slice(5));
  else if (a.startsWith('moment')) goMoment(+a.slice(6));
}
// What a message is as a pad: its name and whether it's the press (not the release).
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
  const pad = padOf(d);
  if (!pad) return false;
  if (padLearn) {
    // Notes and program changes are taken as they come; a CC only if no macro knob uses it.
    if (!pad.press || (pad.key[0] === 'c' && macroForCC(d[1]))) return pad.key[0] === 'n';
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
function renderPads() {
  const n = Object.keys(controls).length;
  $('#pads-btn').classList.toggle('on', !$('#pads').hidden);
  $('#pads-sum').textContent = n ? ` ${n}` : '';
  $('#pads-list').innerHTML = ACTIONS.map(([a, label]) => `<button class="pad-act${padLearn === a ? ' learning' : ''}${controls[a] ? ' set' : ''}" data-pad="${a}" title="${controls[a] ? 'Click, then press another pad to change it; click twice to clear it' : 'Click, then press the pad or button on your controller'}"><b>${label}</b><span>${padLearn === a ? 'press a pad…' : controls[a] ? padLabel(controls[a]) : '—'}</span></button>`).join('');
}
$('#pads-btn').onclick = () => { $('#pads').hidden = !$('#pads').hidden; padLearn = null; renderPads(); };
$('#pads-list').onclick = e => {
  const a = e.target.closest('[data-pad]')?.dataset.pad;
  if (!a) return;
  if (padLearn === a) { delete controls[a]; store.set('controls', controls); padLearn = null; } else padLearn = a;
  renderPads();
};

let midi = null, ledTimer = null;
function onMidi(e) {
  const type = e.data[0] & 0xf0;
  if (type === 0x90 && e.data[2] > 0) {
    $('#keys-led').className = 'keys-led ok';
    clearTimeout(ledTimer);
    ledTimer = setTimeout(() => { $('#keys-led').className = 'keys-led'; }, 300);
  }
  if (!onScreen()) return; // keys played in the other views aren't for the jam
  if (!padMessage(e.data, e.timeStamp)) onMessage(e.data, e.timeStamp);
}
const inputs = () => (midi ? [...midi.inputs.values()].filter(p => p.state !== 'disconnected') : []);
function wireMidi() {
  const ins = inputs();
  if (!prefs.keysIn || !ins.some(p => p.name === prefs.keysIn)) {
    const guess = ins.find(p => /mpk|akai/i.test(p.name)) || ins.find(p => !/microKORG|SOUND|KBD|MIDI (IN|OUT)$/i.test(p.name)) || ins[0];
    if (guess) { prefs.keysIn = guess.name; savePrefs(); }
  }
  for (const p of ins) { p.onmidimessage = p.name === prefs.keysIn ? onMidi : null; if (p.name === prefs.keysIn) p.open?.().catch(() => {}); }
  $('#keys-in').innerHTML = `<option value="">— none —</option>${ins.map(p => `<option value="${esc(p.name)}">${esc(portLabel(p))}</option>`).join('')}`;
  $('#keys-in').value = prefs.keysIn || '';
}
async function initMidi() {
  if (new URLSearchParams(location.search).has('sim')) await import('../../tools/fakesynth.js');
  const blocked = why => { $('#keys-in').innerHTML = `<option value="">${why}</option>`; };
  if (!navigator.requestMIDIAccess) { blocked('No Web MIDI (use Chrome)'); return; }
  try { midi = await navigator.requestMIDIAccess({ sysex: true }); } catch {
    try { midi = await navigator.requestMIDIAccess(); } catch { blocked('MIDI blocked'); return; }
  }
  midi.onstatechange = wireMidi;
  wireMidi();
}
$('#keys-in').onchange = e => { prefs.keysIn = e.target.value || null; savePrefs(); wireMidi(); };

attachQwerty({ active: onScreen, onMessage, channel, from: 'jam', onMode: text => toast(text), drums: () => isKit(jam.layers[cur]) });

// ---------------------------------------------------------------------------------------------
// Start

{
  const w = store.get('working', null);
  try { if (w?.jam) { restore(JSON.stringify(w.jam)); fileName = w.fileName || null; dirty = !!w.dirty; } } catch { jam = null; }
  if (!jam) { jam = newJam(); engine.jam = jam; pending = jam.layers.map(() => []); }
  syncSynths();
  renderAll();
  renderPads();
  showAudio();
  refreshSaved();
  initMidi();
}
