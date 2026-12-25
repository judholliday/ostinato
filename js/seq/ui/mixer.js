// The Mixer, the performance pad, meters and the Render song dialog (mixer.js does the sound).
import * as M from '../model.js';
import { LOUD_TARGETS } from '../../core/loudness.js';
import { m4aSupported, encodeM4a } from '../../core/m4a.js';
import * as synth from '../testsynth.js';
import { stripFilters } from '../mixer.js';
import { measureBalance, renderSongAudio, soundLength, finish as finishRender } from '../songrender.js';
import { proposeLevels } from '../balance.js';
import { padValues, PAD_MODES, PAD_LABELS, PAD_HELP } from '../perfpad.js';
import { storage, FACTORY_SAMPLES, stemOf } from '../../core/storage.js';
import { MODULES, SYNC } from '../../lab/patch.js';
import { step } from '../../core/history.js';
import { encodeWav } from '../../rec/audio.js';
import { changed, download, engine, onScreen, sendPan, sendVolume, song, stop } from '../ui.js';
import { $, COLORS, esc, toast } from './common.js';
import { prefs, savePrefs, sel, xy } from './state.js';
import { stamp } from './recorder.js';
import { fxHTML, fxOptions, labFor, mixer, pickFx, soundChannel, syncFx } from './sounds.js';
import { secName } from './record.js';
import { region, renderTracks, songBarPos } from './timeline.js';
import { edit } from './edit.js';
import { save, saved } from './files.js';

// ---- the Mixer (mixer.js does the sound) ----
// One strip per track: level, pan, sends to the shared reverb and delay, how far it ducks when the
// side-chain source plays, which track that source is, mute and solo, and a meter. Hardware tracks
// get level and pan as CC 7 and CC 10; sends, ducking and meters are for computer sounds only.
// A master strip holds the shared reverb and delay and the duck release.
export const pct = v => `${Math.round(v * 100)}%`;
export const panText = v => (Math.abs(v) < 0.02 ? 'C' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? 'L' : 'R'}`);
function mixSlider(ti, key, label, v, min, max, step, text, help, disabled = false) {
  return `<label class="mx-row${disabled ? ' off' : ''}" title="${esc(help)}"><span>${label}</span>
    <input type="range" min="${min}" max="${max}" step="${step}" value="${v}" data-mix="${key}" data-t="${ti}" ${disabled ? 'disabled' : ''}><b>${esc(text)}</b></label>`;
}
// The channel strip (model.js `strip`, mixer.js): one line saying what it does, opened (per track,
// for this visit) to a curve of the EQ and its sliders.
const stripOpen = new Set(); // track indexes and bus keys ('b0'…)
const keyOf = v => (String(v)[0] === 'b' ? String(v) : +v);
const stripOwner = k => (String(k)[0] === 'b' ? song.buses?.[+String(k).slice(1)] : song.tracks[k]);
const dB = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}`;
const hzText = v => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v)));
function stripSum(st) {
  if (!st) return 'flat';
  return [st.hp > 20 && `HP ${hzText(st.hp)}`, st.low && `${dB(st.low)} low`, st.mid && `${dB(st.mid)} at ${hzText(st.midHz)}`, st.high && `${dB(st.high)} high`, st.comp && `Squeeze ${pct(st.comp)}`].filter(Boolean).join(' · ');
}
const STRIP_ROWS = [
  ['hp', 'Low cut', 20, 500, 1, v => (v > 20 ? `${hzText(v)} Hz` : 'off'), 'A high-pass: takes away rumble and low end below this (all the way left = off)'],
  ['low', 'Low', -12, 12, 0.5, dB, 'More or less bass (a shelf at 120 Hz)'],
  ['mid', 'Mid', -12, 12, 0.5, dB, 'More or less of the middle, around Mid at'],
  ['midHz', 'Mid at', 200, 5000, 10, v => `${hzText(v)}`, 'Where Mid is centred (Hz)'],
  ['high', 'High', -12, 12, 0.5, dB, 'More or less treble (a shelf at 8 kHz)'],
  ['comp', 'Squeeze', 0, 1, 0.01, pct, 'Compression: evens out loud and soft notes. Its level stays where it is; only the dynamics change'],
];
const LOG_ROWS = new Set(['hp', 'midHz']); // sliders that move evenly in octaves
function stripHTML(t, ti) { // ti: a track index, or a bus key
  const st = { ...M.STRIP_FLAT, ...t.strip }, open = stripOpen.has(ti);
  return `<div class="mx-strip${open ? ' open' : ''}">
    <button class="mx-strip-head" data-act="strip-open" data-k="${ti}" title="The channel strip: EQ and compression"><span>${open ? '▾' : '▸'} EQ</span><i data-strip-sum="${ti}">${esc(stripSum(t.strip))}</i></button>
    ${open ? `<canvas class="eq-curve" data-eq="${ti}" width="300" height="80"></canvas>
      ${STRIP_ROWS.map(([k, label, min, max, step, fmt, help]) => `<label class="mx-row" title="${esc(help)}"><span>${label}</span>
        ${LOG_ROWS.has(k) ? `<input type="range" min="0" max="1" step="0.001" value="${Math.log(st[k] / min) / Math.log(max / min)}" data-strip="${k}" data-k="${ti}">`
          : `<input type="range" min="${min}" max="${max}" step="${step}" value="${st[k]}" data-strip="${k}" data-k="${ti}">`}<b>${esc(fmt(st[k]))}</b></label>`).join('')}
      <div class="mx-btns"><span class="hint" data-squeezed="${ti}"></span><button class="small" data-act="strip-flat" data-k="${ti}" ${t.strip ? '' : 'disabled'}>Flat</button></div>` : ''}
  </div>`;
}
// The EQ's response, drawn from the same filters the strip uses (on a context that never plays).
let eqCtx = null;
function drawEq(ti) {
  const cv = document.querySelector(`#mixer [data-eq="${ti}"]`);
  if (!cv) return;
  eqCtx ||= new OfflineAudioContext(1, 128, 48000);
  const N = 120, hz = new Float32Array(N).map((_, i) => 20 * 1000 ** (i / (N - 1))), mag = new Float32Array(N), ph = new Float32Array(N), tot = new Float32Array(N).fill(1);
  for (const [type, f, g, q] of stripFilters({ ...M.STRIP_FLAT, ...stripOwner(ti)?.strip })) {
    const b = eqCtx.createBiquadFilter();
    b.type = type; b.frequency.value = f; b.gain.value = g; if (q) b.Q.value = q;
    b.getFrequencyResponse(hz, mag, ph);
    for (let i = 0; i < N; i++) tot[i] *= mag[i];
  }
  const c = cv.getContext('2d'), W = cv.width, H = cv.height, y = db => H / 2 - db / 15 * (H / 2 - 4);
  const css = getComputedStyle(cv);
  c.clearRect(0, 0, W, H);
  c.strokeStyle = css.getPropertyValue('--line') || '#888'; c.lineWidth = 1;
  c.beginPath(); c.moveTo(0, y(0)); c.lineTo(W, y(0));
  for (const f of [100, 1000, 10000]) { const x = Math.log(f / 20) / Math.log(1000) * W; c.moveTo(x, 0); c.lineTo(x, H); }
  c.stroke();
  c.strokeStyle = typeof ti === 'number' ? COLORS[ti] : (css.getPropertyValue('--pri').trim() || '#e80'); c.lineWidth = 2; c.beginPath();
  for (let i = 0; i < N; i++) { const x = i / (N - 1) * W, v = y(Math.max(-15, Math.min(15, 20 * Math.log10(tot[i] || 1e-9)))); i ? c.lineTo(x, v) : c.moveTo(x, v); }
  c.stroke();
}
// A track's rack that's nothing but an EQ and/or a compressor (one of each at most) can become its strip.
const movableRack = fx => !!fx && fx.rack.modules.length > 0 && fx.rack.modules.every(e => e.type === 'eq' || e.type === 'compressor')
  && fx.rack.modules.filter(e => e.type === 'eq').length <= 1 && fx.rack.modules.filter(e => e.type === 'compressor').length <= 1;
function rackToStrip(ti) {
  const t = song.tracks[ti], st = { ...M.STRIP_FLAT, ...t.strip };
  for (const e of t.fx.rack.modules) {
    if (e.off) continue;
    const p = e.params;
    if (e.type === 'eq') Object.assign(st, { low: p.low ?? 0, mid: p.mid ?? 0, midHz: p.midfreq ?? 1000, high: p.high ?? 0 });
    else st.comp = Math.max(0, Math.min(1, (-(p.threshold ?? -20) / 40 + ((p.ratio ?? 4) - 1) / 5) / 2));
  }
  edit(ti, () => { t.strip = M.cleanStrip(st); t.fx = null; });
  syncFx(); renderMixer();
  toast(`${t.name}: the rack is now its channel strip (compression is close, not exact). Undo puts it back.`);
}

// The shared reverb's and delay's own settings, drawn from the Sound Lab module they're built as
// (model.js sharedModule): sliders (log ones move evenly), menus, and a recording for a file reverb.
const REVERB_NAMES = { hall: 'Hall', room: 'Room', plate: 'Plate', ambience: 'Ambience', lush: 'Lush (moving)', spring: 'Spring', shimmer: 'Shimmer', file: 'A recording' };
const DELAY_NAMES = { echo: 'Echo', 'ping-pong': 'Ping-pong', tape: 'Tape' };
const SKIP_SHARED = new Set(['type', 'mode', 'mix', 'sync', 'time', 'feedback', 'tone']);
let recFiles = null; // recordings, for a file reverb (loaded when first needed)
function paramText(p, v) {
  if (p.unit === 's') return `${v < 1 ? v.toFixed(2) : v.toFixed(1)} s`;
  if (p.unit === 'ms') return `${Math.round(v)} ms`;
  if (p.unit === 'Hz') return `${hzText(v)} Hz`;
  return p.max <= 1 ? pct(v) : String(Math.round(v * 10) / 10);
}
function sharedRows(which, only) {
  const mod = M.sharedModule(which, song.mix[which]);
  if (!mod) return '';
  const params = { ...Object.fromEntries(MODULES[mod.type].params.map(p => [p.key, p.def])), ...mod.params };
  return MODULES[mod.type].params.filter(p => (only ? only.includes(p.key) : !SKIP_SHARED.has(p.key) || (which === 'reverb' && p.key === 'tone')) && (!p.showIf || p.showIf(params))).map(p => {
    const v = params[p.key], attrs = `data-shared="${which}" data-k="${p.key}"`;
    if (p.kind === 'choice') return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><select ${attrs}>${p.choices.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (p.kind === 'file') {
      if (!recFiles) { recFiles = []; storage.list('audio').then(l => { recFiles = l.map(r => r.file); renderMixer(); }).catch(() => {}); }
      const files = [...recFiles, ...FACTORY_SAMPLES.map(f => `factory/${f}`)];
      return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><select ${attrs}><option value="">(choose)</option>${files.map(f => `<option value="${esc(f)}" ${f === v ? 'selected' : ''}>${esc(f.replace(/^factory\//, ''))}</option>`).join('')}</select></label>`;
    }
    const log = p.curve === 'log', pos = log ? Math.log(v / p.min) / Math.log(p.max / p.min) : v;
    return `<label class="mx-row" title="${esc(p.help || '')}"><span>${esc(p.label)}</span><input type="range" ${log ? 'min="0" max="1" step="0.001"' : `min="${p.min}" max="${p.max}" step="${p.step || (p.max - p.min) / 200}"`} value="${pos}" ${attrs}${log ? ' data-log' : ''}><b>${esc(paramText(p, v))}</b></label>`;
  }).join('');
}
function setShared(el) {
  const which = el.dataset.shared, key = el.dataset.k, mod = M.sharedModule(which, song.mix[which]), p = MODULES[mod.type].params.find(x => x.key === key);
  let v = el.value;
  if (el.type === 'range') v = el.dataset.log ? p.min * (p.max / p.min) ** +el.value : +el.value;
  song.mix = M.cleanMix({ ...song.mix, [which]: { ...song.mix[which], [key]: v } });
  if (el.type === 'range') el.closest('label').querySelector('b').textContent = paramText(p, song.mix[which][key] ?? v);
  changed({ coalesce: el.type === 'range' });
  syncFx();
  if (el.type !== 'range') renderMixer(); // a menu can show or hide settings
}

// Buses (model.js buses): a strip each between the tracks and the shared effects, with its tracks
// named, a level, pan, channel strip, rack and mute; + Bus adds one (up to MAX_BUSES).
function busStrips() {
  const buses = song.buses || [];
  return buses.map((b, i) => {
    const on = song.tracks.filter(t => t.bus === b.name).map(t => t.name);
    return `<div class="strip bus${b.mute ? ' muted' : ''}" data-b="${i}">
      <div class="strip-name"><input class="bus-name" data-bus="name" value="${esc(b.name)}" maxlength="24" title="The bus's name"><button class="ghost small x" data-act="bus-del" title="Remove this bus (its tracks go back to the master)">✕</button></div>
      <div class="meter" title="Level (peak)"><i data-meter="b${i}"></i></div>
      <div class="hint bus-tracks">${on.length ? esc(on.join(', ')) : 'No tracks yet: choose this bus in a track\'s Bus menu'}</div>
      <label class="mx-row" title="The bus's level (100 = as it comes in)"><span>Level</span><input type="range" min="0" max="127" step="1" value="${b.vol}" data-bus="vol"><b>${b.vol}</b></label>
      <label class="mx-row" title="Left to right"><span>Pan</span><input type="range" min="-1" max="1" step="0.01" value="${b.pan}" data-bus="pan"><b>${panText(b.pan)}</b></label>
      ${stripHTML(b, `b${i}`)}
      <div class="mx-fx">${fxHTML(b.fx, 'bfx', 'this bus')}</div>
      <div class="mx-btns"><button class="small${b.mute ? ' on' : ''}" data-bus="mute">M</button></div>
    </div>`;
  }).join('') + (buses.length < M.MAX_BUSES ? `<div class="strip add-bus"><button class="small" data-act="bus-add" title="A bus: several tracks through one channel strip and rack, with one level (drums together, say)">+ Bus</button></div>` : '');
}
function busOf(el) { const i = +el.closest('[data-b]').dataset.b; return { i, b: song.buses[i] }; }
function setBus(el) {
  const { b } = busOf(el), k = el.dataset.bus;
  if (k === 'name') {
    const name = el.value.trim().slice(0, 24);
    if (!name || song.buses.some(x => x !== b && x.name === name)) { el.value = b.name; return; }
    for (const t of song.tracks) if (t.bus === b.name) t.bus = name;
    b.name = name;
    changed(); renderMixer(); return;
  }
  if (k === 'mute') { b.mute = !b.mute; changed(); syncFx(); renderMixer(); return; }
  b[k] = +el.value;
  el.closest('label').querySelector('b').textContent = k === 'pan' ? panText(b.pan) : String(b.vol);
  changed({ coalesce: true });
  syncFx();
}

export function renderMixer() {
  const el = $('#mixer');
  el.hidden = !prefs.mixOpen;
  $('#mix-col').textContent = prefs.mixOpen ? '▾' : '▸';
  const sc = song.tracks.find(t => t.sidechain);
  const mf = song.masterFx;
  $('#mix-sum').textContent = prefs.mixOpen ? '' : [sc && `${sc.name} ducks ${song.tracks.filter(t => t.duck > 0 && !t.sidechain).length} track(s)`, mf && `Master FX: ${mf.name}${mf.off ? ' (bypassed)' : ''}`].filter(Boolean).join(' · ');
  if (!prefs.mixOpen) return;
  if (el.contains(document.activeElement) && document.activeElement.type === 'range') return; // don't rebuild under a drag
  if (xy.down) return; // nor under a finger on the pad
  const m = song.mix;
  el.innerHTML = song.tracks.map((t, ti) => {
    const pc = t.out === M.COMPUTER, why = 'Computer sounds only: hardware plays through its own outputs';
    return `<div class="strip${t.mute ? ' muted' : ''}" data-t="${ti}">
      <div class="strip-name"><span class="dot" style="background:${COLORS[ti]}"></span>${esc(t.name)}</div>
      <div class="meter" title="${pc ? 'Level (peak)' : 'No meter for hardware'}"><i data-meter="${ti}"></i></div>
      ${mixSlider(ti, 'vol', 'Level', t.vol, 0, 127, 1, String(t.vol), 'Level (100 = as the sound was made); sent to hardware as CC 7')}
      ${mixSlider(ti, 'pan', 'Pan', t.pan, -1, 1, 0.01, panText(t.pan), 'Left to right; sent to hardware as CC 10')}
      ${pc && song.buses?.length ? `<label class="mx-row" title="Where this track's sound goes: straight to the master, or into a bus (its sends still go to the shared effects)"><span>Bus</span><select data-mix="bus" data-t="${ti}"><option value="">Master</option>${song.buses.map(b => `<option ${b.name === t.bus ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>` : ''}
      ${pc ? stripHTML(t, ti) : ''}
      ${pc ? `<div class="mx-fx">${fxHTML(t.fx, 'fx', 'this track')}${movableRack(t.fx) ? `<button class="small" data-act="strip-take" data-t="${ti}" title="This rack is only EQ and compression: put them in the channel strip instead">Move into the strip</button>` : ''}</div>` : ''}
      ${mixSlider(ti, 'reverb', 'Reverb', t.reverb, 0, 1, 0.01, pct(t.reverb), pc ? 'How much goes to the shared reverb' : why, !pc)}
      ${mixSlider(ti, 'delay', 'Delay', t.delay, 0, 1, 0.01, pct(t.delay), pc ? 'How much goes to the shared delay' : why, !pc)}
      ${mixSlider(ti, 'duck', 'Duck', t.duck, 0, 1, 0.01, pct(t.duck), pc ? 'How far this track dips each time the side-chain source plays (its kicks, if it\'s a drum track)' : why, !pc || t.sidechain)}
      <div class="mx-btns">
        <label title="This track's notes duck the others (a drum track: its kicks only)"><input type="checkbox" data-mix="sidechain" data-t="${ti}" ${t.sidechain ? 'checked' : ''} ${pc ? '' : 'disabled'}> Side-chain</label>
        <button class="small${t.mute ? ' on' : ''}" data-mix="mute" data-t="${ti}">M</button><button class="small${t.solo ? ' on' : ''}" data-mix="solo" data-t="${ti}">S</button>
      </div>
    </div>`;
  }).join('') + busStrips() + `<div class="strip master">
      <div class="strip-name">Shared effects</div>
      <label class="mx-row" title="The shared reverb: the Sound Lab's reverb types, and Shimmer (a tail that rings an octave or a fifth higher each pass)"><span>Reverb</span><select data-mix="revType" data-t="m">${M.SHARED_REVERBS.map(x => `<option value="${x}" ${x === m.reverb.type ? 'selected' : ''}>${REVERB_NAMES[x]}</option>`).join('')}</select></label>
      ${sharedRows('reverb')}
      <label class="mx-row" title="The shared delay: Echo (Song's own), Ping-pong (bounces left and right) or Tape (wobbling, darkening repeats)"><span>Delay</span><select data-mix="dlyMode" data-t="m">${M.SHARED_DELAYS.map(x => `<option value="${x}" ${x === m.delay.mode ? 'selected' : ''}>${DELAY_NAMES[x]}</option>`).join('')}</select></label>
      <label class="mx-row" title="The shared delay's echo time, locked to the tempo"><span>Time</span><select data-mix="dlySync" data-t="m">${SYNC.filter(x => x !== 'off').map(x => `<option ${x === m.delay.sync ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      ${mixSlider('m', 'dlyFb', 'Echoes', m.delay.feedback, 0, 0.9, 0.01, pct(m.delay.feedback), 'How much each echo feeds the next')}
      ${mixSlider('m', 'dlyTone', 'Tone', m.delay.tone, 500, 16000, 100, `${Math.round(m.delay.tone / 100) / 10} kHz`, 'How bright the echoes are')}
      ${m.delay.mode === 'tape' ? sharedRows('delay', ['wobble']) : ''}
      ${mixSlider('m', 'release', 'Release', m.release, 0.03, 1, 0.01, `${Math.round(m.release * 1000)} ms`, 'How long ducked tracks take to come back')}
    </div>${masterStrip()}${perfStrip()}${outputStrip()}`;
  startMeters();
  paintOutput();
  for (const ti of stripOpen) drawEq(ti);
}
// The last strip: Master FX, an effect rack on everything the computer plays (after the tracks, their
// sends and the shared effects; before the limiter). MIDI instruments play through their own outputs.
function masterStrip() {
  const fx = song.masterFx, chain = fx?.rack.modules.map(e => `<span class="${e.off ? 'off' : ''}">${esc(MODULES[e.type]?.label || e.type)}</span>`).join(' → ');
  return `<div class="strip master master-fx">
    <div class="strip-name" title="The end of the chain: every computer track, the shared reverb and delay, then these effects, then the limiter">Master FX</div>
    <label class="mx-row" title="An effect rack on the whole mix: a built-in one, or one you saved in the Sound Lab"><span>Rack</span><select data-act="mfx">${fxOptions(fx)}</select></label>
    ${fx ? `<div class="mfx-chain hint">${chain}</div>
    <label class="mx-row" title="How much of the mix goes through the rack (the rest stays dry)"><span>Mix</span><input type="range" data-act="mfx-mix" min="0" max="100" value="${Math.round(fx.mix * 100)}"><b>${Math.round(fx.mix * 100)}%</b></label>` : '<p class="hint">None. Pick a built-in rack, or build one in the Sound Lab.</p>'}
    <div class="mx-btns">
      ${fx ? `<button class="small ${fx.off ? 'ghost' : 'on'}" data-act="mfx-off" title="${fx.off ? 'Bypassed: click to hear the effects again' : 'On: click to bypass, to compare'}">${fx.off ? 'Bypassed' : 'On'}</button>` : ''}
      <button class="small" data-act="mfx-edit" title="Open these effects in the Sound Lab to change them, add or remove effects; the song plays your changes as you make them">${fx ? 'Edit' : 'Build'} in Sound Lab</button>
    </div>
  </div>`;
}
// The Output strip: the end of the computer's mix, the limiter (true peaks over −1 dB are held
// back, nothing else changed) and the loudness meter after it (core/loudness.js, EBU R128): short-term
// loudness (the last 3 s) large, the song so far (integrated since Play) and its highest true peak,
// and how much the limiter is taking off. Render to: the loudness Render song brings the mix to.
const TARGET_NAMES = { '-9': 'loud', '-14': 'streaming', '-16': 'quieter streaming', '-23': 'broadcast' };
const fmtDb = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '–');
function outputStrip() {
  const tgt = song.master?.target ?? null;
  return `<div class="strip master output">
    <div class="strip-name" title="The end of the chain: the limiter, then what you hear and what Render song saves">Output</div>
    <div class="out-lcd lcd" title="Loudness of the last 3 seconds (LUFS, as streaming services measure it)"><b id="out-short">–</b><span>LUFS</span></div>
    <div class="out-read hint" id="out-song" title="Since Play: the whole song's loudness so far, and its highest peak (true peak, between the samples too)">Song so far –</div>
    <div class="out-gr" title="How much the limiter is turning the mix down to keep its peaks under −1 dB. A little is fine; more than about 3 dB squashes the loudest moments: turn something down instead.">
      <span>Limiter</span><span class="out-gr-bar"><i id="out-gr"></i></span><b id="out-gr-db">0</b></div>
    <label class="mx-row" title="Render song measures the mix and brings it to this loudness (louder through the limiter, quieter by turning it down); stems get the same change"><span>Render</span><select data-act="loud-target">
      <option value="" ${tgt == null ? 'selected' : ''}>as mixed</option>
      ${LOUD_TARGETS.map(t => `<option value="${t}" ${t === tgt ? 'selected' : ''}>${fmtDb(t, 0)} LUFS (${TARGET_NAMES[t]})</option>`).join('')}</select></label>
    <div class="out-read hint" id="out-to"></div>
    <div class="out-corr" title="Left against right: +1 = the same on both sides (mono), 0 = wide, below 0 = out of phase (those parts get quieter or vanish on a phone or a mono speaker)">
      <span>Stereo</span><span class="out-corr-bar"><i class="mid"></i><i id="out-corr"></i></span><b id="out-corr-v">–</b></div>
    <div class="mx-btns">
      <button class="small${synth.monoOn() ? ' on' : ''}" data-act="mono" title="Hear the mix in mono, as a phone or one speaker plays it (only while lit; not saved, not in Render song)">Mono</button>
      <button class="small" data-act="balance" title="Measure each computer track over the song's fullest section and suggest levels (drums as the reference, bass just under, pads well under). Nothing changes until you click Apply.">Balance…</button>
    </div>
  </div>`;
}
// Balance…: measures each computer track alone over the fullest section (songrender.js
// measureBalance) and lists the levels balance.js suggests; ticked rows are set on Apply (one undo
// step). Nothing changes otherwise.
let balancing = false;
async function openBalance() {
  if (balancing) return;
  balancing = true;
  const back = Object.assign(document.createElement('div'), { className: 'ns-back' });
  back.innerHTML = `<div class="ns balance" role="dialog" aria-label="Balance"><div class="ns-head"><b>Balance</b><span class="spacer"></span><button class="small" data-b="cancel">Cancel</button></div>
    <div class="hint" id="bal-body">Measuring…</div></div>`;
  document.body.append(back);
  let stop = false;
  const close = () => { stop = true; back.remove(); balancing = false; };
  back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-b="cancel"]')) close(); });
  back.addEventListener('keydown', e => { if (e.key === 'Escape') close(); e.stopPropagation(); });
  const body = back.querySelector('#bal-body');
  const doc = JSON.parse(JSON.stringify(song)); // measured as it is now
  let r;
  try {
    r = await measureBalance(doc, { onProgress: name => { body.textContent = `Measuring ${name}…`; } });
  } catch (err) { if (!stop) body.textContent = `Couldn't measure: ${err.message}`; balancing = false; return; }
  if (stop) return;
  const { rows } = proposeLevels(doc, r.measured);
  const sec = doc.song[r.si], secName = sec.name || `section ${r.si + 1}`;
  const lufs = new Map(r.measured.map(m => [m.ti, m.lufs]));
  if (!rows.length) { body.textContent = 'No computer tracks play in the song yet.'; balancing = false; return; }
  body.className = '';
  body.innerHTML = `<p class="hint">Each track was played alone over ${esc(secName)} (${r.bars} bar${r.bars > 1 ? 's' : ''}, the most tracks playing) and measured. These levels put the drums loudest, the bass just under, leads, then chords and arpeggios, and pads well under, keeping the mix about as loud as it is. A starting point: trust your ears.</p>
    <div class="bal-rows">${rows.map(x => {
      const t = doc.tracks[x.ti], same = x.to === x.from;
      return `<label class="bal-row"><input type="checkbox" data-ti="${x.ti}" ${same ? 'disabled' : 'checked'}>
        <span class="dot" style="background:${COLORS[x.ti]}"></span><b>${esc(t.name)}</b><span class="hint">${esc(M.ROLES[M.roleOf(t)])} · ${fmtDb(lufs.get(x.ti))} LUFS</span>
        <span>${same ? `${x.from} (keeps its level)` : `${x.from} → <b>${x.to}</b> (${x.dB > 0 ? '+' : '−'}${Math.abs(x.dB).toFixed(1)} dB)`}</span></label>`;
    }).join('')}</div>
    ${r.missing.length ? `<p class="hint">Not measured (hardware, its sound isn't rendered): ${esc(r.missing.join(', '))}.</p>` : ''}
    ${r.measured.filter(m => !Number.isFinite(m.lufs)).map(m => `<p class="hint">${esc(doc.tracks[m.ti].name)} made no sound there.</p>`).join('')}
    <div class="mx-btns"><span class="spacer"></span><button data-b="apply" class="primary">Apply</button></div>`;
  balancing = false;
  body.querySelector('[data-b="apply"]').addEventListener('click', () => {
    let n = 0;
    for (const box of body.querySelectorAll('input[data-ti]:checked')) {
      const x = rows.find(q => q.ti === +box.dataset.ti), t = song.tracks[x.ti];
      if (t && t.name === doc.tracks[x.ti].name) { t.vol = x.to; n++; }
    }
    close();
    if (!n) return;
    changed(); syncFx(); renderMixer();
    toast(`Set ${n} track level${n > 1 ? 's' : ''}. Undo puts them back.`);
  });
}
let grShown = 0;
function paintOutput() {
  const short = $('#out-short');
  if (!short) return;
  const { loud, reduction } = synth.awake() ? synth.masterMeters() : { loud: null, reduction: 0 };
  grShown = Math.min(reduction, grShown * 0.85); // falls back slowly so a short dip can be seen
  short.textContent = loud && Number.isFinite(loud.short) ? fmtDb(loud.short) : '–';
  $('#out-song').textContent = loud && Number.isFinite(loud.integrated) ? `Song so far ${fmtDb(loud.integrated)} LUFS · peak ${fmtDb(loud.truePeak)} dBTP` : 'Song so far –';
  const gr = -grShown;
  $('#out-gr').style.width = `${Math.min(100, gr / 12 * 100)}%`;
  $('#out-gr').classList.toggle('hot', gr > 3);
  $('#out-gr-db').textContent = gr < 0.05 ? '0' : fmtDb(-gr);
  const c = synth.awake() ? synth.correlation() : null, ci = $('#out-corr');
  if (ci) {
    ci.style.left = c == null ? '50%' : `${Math.min(50, 50 + c * 50)}%`;
    ci.style.width = c == null ? '0' : `${Math.abs(c) * 50}%`;
    ci.classList.toggle('hot', c != null && c < 0);
    $('#out-corr-v').textContent = c == null ? '–' : (c >= 0 ? '+' : '−') + Math.abs(c).toFixed(2);
  }
  const tgt = song.master?.target;
  $('#out-to').textContent = tgt != null && loud && Number.isFinite(loud.integrated)
    ? (Math.abs(tgt - loud.integrated) < 0.5 ? 'Already at the target' : `Render song will ${tgt > loud.integrated ? 'raise' : 'lower'} it ${fmtDb(Math.abs(tgt - loud.integrated))} dB`)
    : '';
}
// The Perform strip: the performance pad (perfpad.js) at the end of the computer's mix. It bends
// everything while you hold it and lets go when you do; Hold keeps it on until you click Hold again.
// Not saved in the song (what you play on it is heard live and in recordings of what Ostinato plays).
function perfStrip() {
  const v = padValues(xy.mode, xy.x, xy.y);
  return `<div class="strip master perform">
    <div class="strip-name" title="A pad that bends the whole mix while you hold it: after Master FX, before the limiter. Computer sounds only (hardware plays through its own outputs).">Perform</div>
    <div class="seg-btn perf-modes">${PAD_MODES.map(m => `<button class="small${m === xy.mode ? ' on' : ''}" data-perf-mode="${m}">${PAD_LABELS[m]}</button>`).join('')}</div>
    <div class="perf-pad${xy.on ? ' on' : ''}" id="perf-pad" title="${esc(PAD_HELP[xy.mode])}" style="--px:${xy.x};--py:${xy.y}">
      ${xy.mode === 'filter' ? '<i class="perf-mid"></i>' : ''}<i class="perf-dot"></i>
    </div>
    <div class="perf-read hint" id="perf-read">${xy.on ? esc(v.text) : esc(PAD_HELP[xy.mode])}</div>
    <div class="mx-btns"><button class="small${xy.hold ? ' on' : ''}" data-act="perf-hold" title="Keep the effect on when you let go of the pad (click again to let go)">Hold</button></div>
  </div>`;
}
function perfAt(e) {
  const pad = $('#perf-pad'), r = pad.getBoundingClientRect();
  xy.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  xy.y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
  const pp = synth.perfPad();
  let grid = null;
  if (!xy.on && engine.playing) {
    const ac = synth.context(), now = performance.now(), late = ((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000;
    grid = pp.gridBack(xy.mode, xy.x, xy.y, engine.tickAt(now - late), engine.tickAt(now), engine.tickMs / 1000);
  }
  const v = pp.set(xy.mode, xy.x, xy.y, grid);
  xy.on = true;
  pad.style.setProperty('--px', xy.x); pad.style.setProperty('--py', xy.y);
  pad.classList.add('on');
  $('#perf-read').textContent = v.text;
}
function perfOff() {
  xy.on = false;
  if (synth.awake()) synth.perfPad().release();
  $('#perf-pad')?.classList.remove('on');
  const r = $('#perf-read');
  if (r) r.textContent = PAD_HELP[xy.mode];
}
// Stop lets go of the pad (Hold stays as it is) and fades out its echoes.
export function padStop() {
  if (!synth.awake()) return;
  synth.perfPad().stop();
  if (xy.on) perfOff();
}

const perfUp = () => { if (!xy.down) return; xy.down = false; if (!xy.hold) perfOff(); };

function setMix(el) {
  const k = el.dataset.mix, v = el.type === 'range' ? +el.value : el.value, m = song.mix;
  if (el.dataset.t === 'm') {
    if (k === 'revType') song.mix = M.cleanMix({ ...m, reverb: { type: v, size: m.reverb.size, damping: m.reverb.damping, predelay: m.reverb.predelay } });
    else if (k === 'dlyMode') song.mix = M.cleanMix({ ...m, delay: { ...m.delay, mode: v } });
    else if (k === 'dlySync') m.delay.sync = v; else if (k === 'dlyFb') m.delay.feedback = v;
    else if (k === 'dlyTone') m.delay.tone = v; else if (k === 'release') m.release = v;
  } else {
    const ti = +el.dataset.t, t = song.tracks[ti];
    if (k === 'sidechain') song.tracks.forEach((x, i) => { x.sidechain = i === ti && el.checked; });
    else if (k === 'bus') { if (v) t.bus = v; else delete t.bus; }
    else t[k] = v;
    if (k === 'vol') { if (t.out === M.COMPUTER) labFor(ti); else sendVolume(t); }
    if (k === 'pan' && t.out !== M.COMPUTER) sendPan(t);
  }
  changed({ coalesce: true });
  syncFx();
  const b = el.closest('label')?.querySelector('b');
  if (b) b.textContent = k === 'pan' ? panText(v) : k === 'vol' ? String(v) : k === 'revSize' ? `${v.toFixed(1)} s` : k === 'dlyTone' ? `${Math.round(v / 100) / 10} kHz` : k === 'release' ? `${Math.round(v * 1000)} ms` : pct(v);
  if (k === 'sidechain' || k === 'bus' || k === 'revType' || k === 'dlyMode') renderMixer();
}
function setStripValue(el) {
  const ti = keyOf(el.dataset.k), t = stripOwner(ti), k = el.dataset.strip, row = STRIP_ROWS.find(r => r[0] === k);
  const v = LOG_ROWS.has(k) ? Math.round(row[2] * (row[3] / row[2]) ** +el.value / row[4]) * row[4] : +el.value;
  t.strip = M.cleanStrip({ ...M.STRIP_FLAT, ...t.strip, [k]: v });
  el.closest('label').querySelector('b').textContent = row[5](v);
  const sum = document.querySelector(`#mixer [data-strip-sum="${ti}"]`);
  if (sum) sum.textContent = stripSum(t.strip);
  const flat = el.closest('.mx-strip').querySelector('[data-act="strip-flat"]');
  if (flat) flat.disabled = !t.strip;
  changed({ coalesce: true });
  syncFx();
  drawEq(ti);
}

// Edit in Sound Lab: the Lab opens the master rack (or an empty one) linked to this song; every change
// there comes back as `rack-edit` and is heard at once, so you can tweak it while the song plays.
function editMasterFx() {
  const fx = song.masterFx;
  soundChannel?.postMessage({ type: 'edit-rack', link: 'master', song: song.name, name: fx?.name || `${song.name} master`, rack: fx?.rack || { name: 'Master', modules: [] } });
  parent.postMessage({ type: 'switch-view', view: 'lab' }, location.origin);
}
export function onRackEdit(m) {
  if (m.link !== 'master') return;
  const was = song.masterFx;
  song.masterFx = M.cleanFx({ name: m.name, rack: { ...m.rack, name: m.name }, mix: was?.mix ?? 1, off: was?.off });
  changed({ coalesce: true });
  renderMixer();
}
// ⤓ Render song: the song (or some of its sections) offline (songrender.js), as one mix and, if
// asked, one file per computer track (stems: each with its own sends and ducking). The bar is a small
// form whose choices are remembered (prefs.render; the sections are not: they start as the whole
// song, or the ⟳ looped section). WAV goes to your recordings in the Library; .m4a is downloaded
// (recordings are WAV only), for listening on a phone or sending.
let rendering = false, m4aOk = null;
const RENDER_DEFAULTS = { stems: false, stemsBy: 'track', stemsMaster: true, ending: 'ring', format: 'wav24', rate: 48000 };
const ro = () => ({ ...RENDER_DEFAULTS, ...prefs.render });
const renderRange = { from: 0, to: 1, ticks: null }; // ticks: the loop region ({ from, to } song ticks) instead of sections
function renderBar(html) { const el = $('#render-bar'); el.hidden = !html; el.innerHTML = html || ''; }
const segOf = (key, value, opts) => `<span class="seg-btn">${opts.map(([v, label, tip]) => `<button type="button" class="small${String(v) === String(value) ? ' on' : ''}" data-ro="${key}" data-v="${v}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</button>`).join('')}</span>`;
function renderForm() {
  const o = ro(), n = song.tracks.filter((t, ti) => t.out === M.COMPUTER && M.audible(song, ti)).length;
  if (!n) { renderBar(`<span>Nothing to render: only computer sounds can be rendered (hardware: Print stems in Recent playing).</span> <button class="ghost small" data-render="cancel">OK</button>`); return; }
  const secOpts = sel => song.song.map((_, si) => `<option value="${si}" ${si === sel ? 'selected' : ''}>${si + 1}. ${esc(secName(si))}</option>`).join('');
  const whole = !renderRange.ticks && renderRange.from === 0 && renderRange.to === song.song.length, rg = region();
  const tgt = song.master?.target;
  renderBar(`<div class="ro-rows">
    <div class="ro-row"><span class="ro-l">Sections</span>
      ${renderRange.ticks ? `<span>⟳ the loop region, bar ${songBarPos(renderRange.ticks.from)} to ${songBarPos(renderRange.ticks.to)}</span>` : `<select data-ro-range="from" title="The first section to render">${secOpts(renderRange.from)}</select> to
      <select data-ro-range="to" title="The last section to render">${secOpts(renderRange.to - 1)}</select>`}
      ${whole ? '<span class="hint">the whole song</span>' : `<button type="button" class="ghost small" data-render="whole">Whole song</button>`}
      ${rg && !renderRange.ticks ? `<button type="button" class="ghost small" data-render="looped">⟳ The loop region</button>` : ''}</div>
    <div class="ro-row"><span class="ro-l">Files</span>${segOf('stems', o.stems, [[false, 'Mix'], [true, `Mix + stems (${n})`, 'Also one file per computer track, each with its own sends and ducking']])}
      ${o.stems && song.buses?.length ? segOf('stemsBy', o.stemsBy, [['track', 'A stem per track'], ['bus', 'A stem per bus', 'One file per bus (its tracks together), and one for the tracks on no bus']]) : ''}
      ${o.stems ? segOf('stemsMaster', o.stems && o.stemsMaster, [[true, 'Stems as heard', 'Each stem through the master effects and the limiter, as in the mix. They won\'t add up to the mix exactly.'], [false, 'Before the master', 'No master effects, limiter or loudness change: added together they are exactly what goes into the master. They may peak over full scale, so all of them are turned down together if needed.']]) : ''}</div>
    <div class="ro-row"><span class="ro-l">Ending</span>${segOf('ending', o.ending, [['ring', 'Ring out', 'Keep going until the last echo dies away'], ['cut', 'Cut at the end', 'Stop exactly at the end of the last section (a short fade)'], ['loop', 'Loop', 'Exactly as long as the sections, with what rings on after the end added back in at the start: the file repeats seamlessly, like the section looping']])}</div>
    <div class="ro-row"><span class="ro-l">Format</span>${segOf('format', o.format, [['wav24', 'WAV 24-bit', 'Into your recordings'], ['wav16', 'WAV 16-bit', 'Into your recordings; CD quality, with dither'], ...(m4aOk ? [['m4a', '.m4a', 'Downloaded (AAC 256 kbit/s): small, for a phone or sending']] : [])])}
      ${segOf('rate', o.rate, [[48000, '48 kHz'], [44100, '44.1 kHz']])}</div>
    <div class="ro-row"><span class="ro-l">Loudness</span><span class="hint">${tgt == null ? 'as mixed' : `brought to ${fmtDb(tgt, 0)} LUFS`} (set in the Mixer's Output strip)</span></div>
    <div class="ro-row"><button type="button" class="small" data-render="go">Render</button><button type="button" class="ghost small" data-render="cancel">Cancel</button></div>
  </div>`);
}

// Meters: peak level in dB (-48 … 0), about 20 times a second while the mixer is open. (A timer, not
// animation frames: frames started while this tab's frame was hidden never came.)
let meterTimer = null, meterTick = 0;
function startMeters() {
  if (meterTimer) return;
  meterTimer = setInterval(() => {
    if (!prefs.mixOpen) { clearInterval(meterTimer); meterTimer = null; return; }
    if (++meterTick % 2 === 0 && onScreen()) paintOutput();
    if (!mixer || !onScreen()) return; // (no mixer until the first computer note)
    for (const [ti, pk] of mixer.levels()) {
      const i = document.querySelector(`#mixer [data-meter="${ti}"]`);
      if (!i) continue;
      const db = pk > 0 ? 20 * Math.log10(pk) : -99;
      i.style.width = `${Math.max(0, Math.min(100, (db + 48) / 48 * 100))}%`;
      i.classList.toggle('hot', db > -1);
    }
    for (const ti of stripOpen) {
      const el = document.querySelector(`#mixer [data-squeezed="${ti}"]`), r = mixer.squeezed(ti);
      if (el) el.textContent = r == null ? '' : `squeezing ${Math.abs(r).toFixed(1)} dB`;
    }
  }, 50);
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initMixer() {
  $('#mixer').addEventListener('pointerdown', e => {
    if (!e.target.closest('#perf-pad') || e.button !== 0) return;
    e.preventDefault();
    xy.down = true;
    try { e.target.closest('#perf-pad').setPointerCapture(e.pointerId); } catch { /* a pen or test without a live pointer */ }
    perfAt(e);
  });
  $('#mixer').addEventListener('pointermove', e => { if (xy.down) perfAt(e); });

  $('#mixer').addEventListener('pointerup', perfUp);
  $('#mixer').addEventListener('pointercancel', perfUp);
  $('#mixer').addEventListener('click', e => {
    const m = e.target.closest('[data-perf-mode]')?.dataset.perfMode;
    if (m) { if (xy.on) perfOff(); xy.mode = prefs.perfMode = m; savePrefs(); renderMixer(); return; }
    if (e.target.closest('[data-act="perf-hold"]')) { xy.hold = !xy.hold; if (!xy.hold && xy.on) perfOff(); renderMixer(); }
  });

  $('#mixer').addEventListener('input', e => {
    if (e.target.dataset.shared) { if (e.target.type === 'range') setShared(e.target); }
    else if (e.target.dataset.bus && e.target.type === 'range') setBus(e.target);
    else if (e.target.dataset.act === 'bfx-mix') { const { b } = busOf(e.target); if (b.fx) { b.fx.mix = +e.target.value / 100; changed({ coalesce: true }); syncFx(); } }
    else if (e.target.dataset.strip) setStripValue(e.target);
    else if (e.target.dataset.mix) setMix(e.target);
    else if (e.target.dataset.act === 'mfx-mix' && song.masterFx) {
      song.masterFx.mix = +e.target.value / 100;
      e.target.closest('label').querySelector('b').textContent = `${e.target.value}%`;
      changed({ coalesce: true });
    }
  });
  $('#mixer').addEventListener('change', e => {
    if (e.target.dataset.shared && e.target.type !== 'range') setShared(e.target);
    else if (e.target.dataset.bus === 'name') setBus(e.target);
    else if (e.target.dataset.act === 'bfx') { const { b } = busOf(e.target); b.fx = pickFx(e.target.value, b.fx); changed(); syncFx(); renderMixer(); }
    else if (e.target.dataset.mix && e.target.type !== 'range') setMix(e.target);
    else if (e.target.dataset.act === 'mfx') { song.masterFx = pickFx(e.target.value, song.masterFx); changed(); renderMixer(); }
    else if (e.target.dataset.act === 'loud-target') {
      if (e.target.value === '') delete song.master; else song.master = { target: +e.target.value };
      changed(); paintOutput(); e.target.blur();
    }
  });
  $('#mixer').addEventListener('click', e => {
    const act = e.target.closest('button[data-act]')?.dataset.act;
    if (act === 'mfx-off' && song.masterFx) { if (song.masterFx.off) delete song.masterFx.off; else song.masterFx.off = true; changed(); renderMixer(); return; }
    if (act === 'mfx-edit') { editMasterFx(); return; }
    if (act === 'strip-open') { const ti = keyOf(e.target.closest('[data-k]').dataset.k); if (!stripOpen.delete(ti)) stripOpen.add(ti); renderMixer(); return; }
    if (act === 'strip-flat') { const ti = keyOf(e.target.closest('[data-k]').dataset.k); stripOwner(ti).strip = null; changed(); syncFx(); renderMixer(); return; }
    if (act === 'bus-add') {
      song.buses = [...(song.buses || []), M.cleanBus({ name: M.newBusName(song) })];
      changed(); syncFx(); renderMixer(); return;
    }
    if (act === 'bus-del') {
      const { i, b } = busOf(e.target);
      for (const t of song.tracks) if (t.bus === b.name) delete t.bus;
      song.buses.splice(i, 1);
      if (!song.buses.length) delete song.buses;
      stripOpen.clear();
      changed(); syncFx(); renderMixer();
      toast(`Removed ${b.name}. Undo brings it back.`);
      return;
    }
    if (act === 'bfx-off') { const { b } = busOf(e.target); if (b.fx) { if (b.fx.off) delete b.fx.off; else b.fx.off = true; changed(); syncFx(); renderMixer(); } return; }
    if (e.target.closest('button[data-bus="mute"]')) { setBus(e.target.closest('button')); return; }
    if (act === 'mono') { synth.setMono(!synth.monoOn()); e.target.closest('button').classList.toggle('on', synth.monoOn()); return; }
    if (act === 'balance') { openBalance(); return; }
    if (act === 'strip-take') { rackToStrip(+e.target.closest('[data-t]').dataset.t); return; }
    const b = e.target.closest('button[data-mix]');
    if (!b) return;
    const t = song.tracks[+b.dataset.t];
    if (b.dataset.mix === 'mute') edit(+b.dataset.t, () => { t.mute = !t.mute; });
    else { t.solo = !t.solo; changed(); }
    renderMixer(); renderTracks();
  });
  $('#mix-col').onclick = () => { prefs.mixOpen = !prefs.mixOpen; savePrefs(); renderMixer(); };

  $('#render-song').onclick = async () => {
    if (rendering) return;
    if (!$('#render-bar').hidden && $('#render-bar .ro-rows')) { renderBar(''); return; }
    Object.assign(renderRange, { from: 0, to: song.song.length, ticks: region() ? { ...region() } : null });
    if (m4aOk === null) m4aOk = await m4aSupported(48000) && await m4aSupported(44100);
    renderForm();
  };
  $('#render-bar').addEventListener('change', e => {
    const k = e.target.dataset.roRange;
    if (!k) return;
    const v = +e.target.value;
    renderRange.ticks = null;
    if (k === 'from') { renderRange.from = v; renderRange.to = Math.max(renderRange.to, v + 1); } else { renderRange.to = v + 1; renderRange.from = Math.min(renderRange.from, v); }
    renderForm();
  });
  $('#render-bar').addEventListener('click', async e => {
    const opt = e.target.closest('[data-ro]');
    if (opt) {
      const raw = opt.dataset.v, v = raw === 'true' ? true : raw === 'false' ? false : /^\d+$/.test(raw) ? +raw : raw;
      prefs.render = { ...ro(), [opt.dataset.ro]: v };
      savePrefs();
      renderForm();
      return;
    }
    const k = e.target.closest('[data-render]')?.dataset.render;
    if (!k) return;
    if (k === 'cancel') { renderBar(''); return; }
    if (k === 'whole') { Object.assign(renderRange, { from: 0, to: song.song.length, ticks: null }); renderForm(); return; }
    if (k === 'looped') { if (region()) renderRange.ticks = { ...region() }; renderForm(); return; }
    if (k !== 'go') return;
    const o = ro();
    rendering = true;
    const t0 = performance.now(), whole = !renderRange.ticks && renderRange.from === 0 && renderRange.to === song.song.length;
    const part = whole ? '' : renderRange.ticks ? ` bars ${songBarPos(renderRange.ticks.from)}-${songBarPos(renderRange.ticks.to)}` : renderRange.to - renderRange.from === 1 ? ` ${secName(renderRange.from)}` : ` ${secName(renderRange.from)} to ${secName(renderRange.to - 1)}`;
    const base = `${stemOf(song.name)}${stemOf(part) ? ` ${stemOf(part)}` : ''} ${stamp(Date.now())}`;
    try {
      const r = await renderSongAudio(song, { stems: o.stems, stemsBy: song.buses?.length ? o.stemsBy : 'track', stemsMaster: o.stemsMaster, ending: o.ending, sampleRate: o.rate, from: renderRange.from, to: renderRange.to, ...(renderRange.ticks ? { fromTick: renderRange.ticks.from, toTick: renderRange.ticks.to } : {}),
        onProgress: what => renderBar(`<span>Rendering ${esc(what)}…</span>`) });
      renderBar('<span>Saving…</span>');
      const saved = [];
      // Stems the mix's length, so they line up; a loop exactly its sections, with no fade.
      const len = r.length ?? (r.mix && soundLength(r.mix, r.sampleRate)) ?? undefined;
      // Stems before the master may go over full scale: all of them down by the same amount.
      let stemScale = null;
      if (o.stems && !o.stemsMaster) {
        let pk = 0;
        for (const st of r.stems) for (const d of st.chans) for (const x of d) pk = Math.max(pk, Math.abs(x));
        stemScale = pk > 0.99 ? 0.99 / pk : 1;
      }
      const save = async (chans, name, scale = null) => {
        const c = finishRender(chans, r.sampleRate, len || undefined, { fade: o.ending !== 'loop', scale });
        if (o.format === 'm4a') { download(await encodeM4a(c, r.sampleRate), `${name}.m4a`, 'audio/mp4'); saved.push(`${name}.m4a`); }
        else saved.push(await storage.save('audio', encodeWav(c, r.sampleRate, o.format === 'wav16' ? 16 : 24), name));
      };
      if (r.mix) await save(r.mix, `${base} (mix)`);
      for (const st of r.stems) await save(st.chans, `${base} (${stemOf(st.name)})`, stemScale);
      if (o.format !== 'm4a') soundChannel?.postMessage({ type: 'recordings-changed' });
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      const lo = r.loud, level = !lo || !Number.isFinite(lo.to) ? ''
        : ` The mix is ${fmtDb(lo.to)} LUFS, peak ${fmtDb(lo.truePeak)} dBTP${lo.target != null && Math.abs(lo.moved) >= 0.05 ? ` (as mixed ${fmtDb(lo.from)} LUFS: ${lo.moved > 0 ? 'raised' : 'lowered'} ${fmtDb(Math.abs(lo.moved))} dB for the ${fmtDb(lo.target, 0)} target${lo.target - lo.to > 0.5 ? '; the limiter held it back from getting all the way there' : ''})` : ''}.`;
      const where = o.format === 'm4a' ? 'downloaded' : 'saved to your recordings in the Library';
      const scaled = stemScale !== null && stemScale < 1 ? ` The stems peaked over full scale, so all of them were turned down ${fmtDb(-20 * Math.log10(stemScale))} dB together.` : '';
      renderBar(`<span>${saved.length} file${saved.length === 1 ? '' : 's'} ${where} (${Math.round(len ? len / r.sampleRate : r.seconds)} s, made in ${secs} s).${level}${scaled}${
        r.missing.length ? ` Not included (hardware): ${esc(r.missing.join(', '))}; Print stems in Recent playing records those.` : ''}</span>
        <button class="ghost small" data-render="cancel">OK</button>`);
    } catch (err) {
      renderBar(`<span>Couldn't render: ${esc(err.message)}</span> <button class="ghost small" data-render="cancel">OK</button>`);
    } finally { rendering = false; }
  });
}
