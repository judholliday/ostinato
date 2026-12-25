// The Sound Lab's Compare bar: the open sound against a recording (docs/sound-match-design.md, step
// 1). Pick a recording and a stretch of it (the first clear note is chosen for you); the sound is
// played offline at the note the recording plays, held as long, and both are measured
// (core/soundprint.js). The bar shows a match figure, what differs in words, both spectrograms, and
// plays one then the other at the same loudness. It measures again a moment after each edit while
// it's open. It changes nothing: the sound is only read.
import { soundPrint, findNote, describePrint, noteName, PRINT_LIMITS } from '../core/soundprint.js';
import { audioBlob } from '../core/storage.js';
import { heat } from '../core/spectral.js';
import { playAndMeasure } from './match.js';
import { icon } from '../core/icons.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = 'mkxl.compare';
const MAX_FILE_SECONDS = 600, RANGE = 72;
const nameOf = f => String(f).replace(/^factory\//, '').replace(/\.[a-z0-9]+$/i, '');

// env: { button, bar, ac, out, wake(), getPatch(), toast(text, kind), pickRecording(anchor, current, onPick(file)),
//        importAudio(File) → file name or null, fallbackNote(patch) }
export function attachCompare(env) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const st = { open: false, file: saved.file || null, from: saved.from ?? null, to: saved.to ?? null, rec: null, target: null, cand: null, result: null,
    busy: false, measured: null, timer: 0, run: 0, player: [], error: '' };
  const remember = () => { try { localStorage.setItem(KEY, JSON.stringify({ file: st.file, from: st.from, to: st.to })); } catch {} };

  function render() {
    env.button.classList.toggle('on', st.open);
    env.bar.hidden = !st.open;
    if (!st.open) return;
    const r = st.result, T = st.target;
    env.bar.innerHTML = `
      <div class="cmp-row">
        <b>Compare</b>
        <button class="small" data-cmp="pick" title="The recording to compare this sound with">${st.file ? esc(nameOf(st.file)) : 'Choose a recording…'}</button>
        <button class="ghost small" data-cmp="import" title="Bring an audio file from your computer into your recordings, and compare with it">Import…</button>
        ${T ? `<button class="small" data-cmp="play-rec" title="Play the stretch of the recording">${icon('play')} Recording</button>
        <button class="small" data-cmp="play-cand"${st.cand ? '' : ' disabled'} title="Play this sound at the recording's note, held as long, at the same loudness">${icon('play')} This sound</button>
        <button class="small" data-cmp="play-ab"${st.cand ? '' : ' disabled'} title="The recording, then this sound">A then B</button>` : ''}
        <span class="cmp-match${r ? '' : ' none'}" title="How alike they measure, from the parts below (100 = the same)">${r ? `${r.match}<small>% match</small>` : st.busy ? 'Measuring…' : ''}</span>
        <span class="spacer"></span><button class="ghost small" data-cmp="close" title="Close">✕</button>
      </div>
      ${st.error ? `<p class="cmp-err">${esc(st.error)}</p>` : ''}
      ${st.rec ? `<div class="cmp-wave-wrap"><canvas class="cmp-wave" height="56"></canvas></div>
      <p class="hint cmp-heard">${T ? `Heard: ${esc(describePrint(T))}${T.pitched ? '' : ` · this sound plays ${noteName(st.note)}`}` : 'No clear note in this stretch: drag across one.'}</p>` : ''}
      ${T ? `<div class="cmp-body">
        <figure><figcaption>Recording</figcaption><canvas class="cmp-spec" data-spec="target"></canvas></figure>
        <figure><figcaption>This sound</figcaption><canvas class="cmp-spec" data-spec="cand"></canvas></figure>
        <ul class="cmp-parts">${r ? r.parts.map(p => `<li class="${p.score >= 85 ? 'good' : p.score >= 60 ? 'mid' : 'far'}"><span class="cmp-label">${esc(p.label)}</span><span class="cmp-bar"><i style="width:${p.score}%"></i></span><span class="cmp-score">${p.score}</span><span class="cmp-says">${esc(p.says)}</span></li>`).join('') : ''}</ul>
      </div>` : ''}
      <p class="hint tip cmp-tip">Drag across the recording to choose the stretch; double-click a note to choose it. The sound is played at the recording's note and measured again after each change. Nothing is changed or saved.</p>`;
    drawWave();
    drawSpec('target', st.target);
    drawSpec('cand', st.cand);
  }

  // The whole recording as a waveform, the stretch lit.
  function drawWave() {
    const c = env.bar.querySelector('.cmp-wave');
    if (!c || !st.rec) return;
    const w = c.clientWidth || 600, h = c.height, dpr = devicePixelRatio || 1;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const g = c.getContext('2d'), d = st.rec.chans[0], secs = st.rec.secs, css = getComputedStyle(env.bar);
    g.scale(dpr, dpr);
    if (st.from != null && st.to != null) {
      g.fillStyle = css.getPropertyValue('--accent-soft') || 'rgba(255,160,60,.2)';
      g.fillRect(st.from / secs * w, 0, (st.to - st.from) / secs * w, h);
    }
    g.fillStyle = css.getPropertyValue('--muted') || '#888';
    const per = d.length / w;
    for (let x = 0; x < w; x++) {
      let lo = 0, hi = 0;
      for (let i = Math.floor(x * per), e = Math.floor((x + 1) * per); i < e; i++) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
      g.fillRect(x, h / 2 - hi * h / 2, 1, Math.max(1, (hi - lo) * h / 2));
    }
  }

  // A print's picture: time across (the recording's length for both), low notes at the bottom,
  // each coloured from its own loudest cell down 72 dB.
  function drawSpec(which, p) {
    const c = env.bar.querySelector(`[data-spec="${which}"]`);
    if (!c) return;
    const cols = p?.pic.cols || [], rows = PRINT_LIMITS.picRows, n = st.target ? Math.max(1, st.target.pic.cols.length) : 1;
    c.width = n; c.height = rows;
    const g = c.getContext('2d'), img = g.createImageData(n, rows);
    for (let x = 0; x < n; x++) for (let y = 0; y < rows; y++) {
      const v = cols[x] ? (cols[x][y] - (p.pic.top - RANGE)) / RANGE : 0, [r, gg, b] = heat(v), i = (y * n + x) * 4;
      img.data[i] = r; img.data[i + 1] = gg; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }

  // `then` runs once the recording's note is measured (Breed's Toward…), unless there's no note in it.
  async function loadRecording(file, then = null) {
    const run = ++st.run;
    st.then = then;
    Object.assign(st, { rec: null, target: null, cand: null, result: null, error: '', busy: true });
    render();
    try {
      const blob = await audioBlob(file);
      const buf = await env.ac.decodeAudioData(await blob.arrayBuffer());
      if (run !== st.run) return;
      const len = Math.min(buf.length, MAX_FILE_SECONDS * buf.sampleRate);
      st.rec = { buf, sr: buf.sampleRate, secs: len / buf.sampleRate, chans: Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c).subarray(0, len)) };
      if (st.from == null || st.to == null || st.to > st.rec.secs) choose(findNote(st.rec.chans, st.rec.sr));
      else measureTarget();
    } catch (err) {
      if (run !== st.run) return;
      st.error = `Couldn't read ${nameOf(file)}: ${err.message || 'not an audio file this browser can read'}.`;
      st.busy = false;
      render();
    }
  }

  function choose(stretch) {
    if (!stretch) { st.then = null; st.from = st.to = null; st.target = null; st.busy = false; remember(); render(); return; }
    st.from = stretch.from; st.to = stretch.to;
    remember();
    measureTarget();
  }

  // The stretch's note, measured from its onset (so the sound, played at LEAD, lines up): the first
  // note found in the whole recording from the stretch's start, if it starts inside the stretch.
  function measureTarget() {
    const { chans, sr } = st.rec, note = findNote(chans, sr, st.from);
    st.cand = null; st.result = null; st.measured = null;
    const from = note && note.from < st.to - 0.05 ? Math.max(st.from, note.from) : st.from, to = Math.min(st.to, from + PRINT_LIMITS.maxSeconds);
    const T = soundPrint(chans, sr, { from, to });
    if (!(T.env.some(v => v > -40) && T.frames.length > 4)) { st.then = null; st.target = null; st.busy = false; render(); return; }
    st.target = T;
    st.clip = { from, to };
    st.note = T.note ?? env.fallbackNote(env.getPatch());
    render();
    measureSound();
    const then = st.then;
    st.then = null;
    then?.();
  }

  // Plays the open sound offline at the recording's note and measures it.
  async function measureSound() {
    if (!st.target) return;
    const run = ++st.run, json = JSON.stringify(env.getPatch()), T = st.target;
    st.busy = true; render();
    try {
      const m = await playAndMeasure(JSON.parse(json), { target: T, note: st.note, sr: env.ac.sampleRate, pic: true });
      if (run !== st.run) return;
      st.candBuf = m.buf;
      st.cand = m.print;
      st.result = m.silent ? null : { match: m.match, parts: m.parts };
      st.measured = json;
      st.error = m.silent ? 'This sound made no sound at that note.' : '';
    } catch (err) {
      if (run !== st.run) return;
      st.error = `Couldn't play this sound offline: ${err.message}`;
    }
    st.busy = false;
    render();
  }

  // ---- Playing: both at the same loudness (each one's loudest 300 ms brought to −18 dB).
  function stop() { for (const s of st.player) try { s.stop(); } catch {} st.player = []; }
  function loudGain(chans, sr) {
    const win = Math.round(sr * 0.3);
    let best = 0;
    for (let a = 0; a + win <= chans[0].length; a += win >> 1) {
      let s = 0;
      for (const c of chans) for (let i = a; i < a + win; i++) s += c[i] * c[i];
      best = Math.max(best, s / (win * chans.length));
    }
    return best ? Math.min(8, 10 ** (-18 / 20) / Math.sqrt(best)) : 1;
  }
  function play(which, at = 0) {
    const sr = which === 'rec' ? st.rec.sr : env.ac.sampleRate;
    let buffer, gain;
    if (which === 'rec') {
      const a = Math.round(st.clip.from * sr), b = Math.round(st.clip.to * sr);
      const chans = st.rec.chans.map(c => c.subarray(a, b));
      buffer = new AudioBuffer({ length: b - a, numberOfChannels: chans.length, sampleRate: sr });
      chans.forEach((c, i) => buffer.copyToChannel(c, i));
      gain = loudGain(chans, sr);
    } else {
      buffer = st.candBuf;
      gain = loudGain([buffer.getChannelData(0), buffer.getChannelData(1)], sr);
    }
    const src = new AudioBufferSourceNode(env.ac, { buffer }), g = new GainNode(env.ac, { gain });
    src.connect(g).connect(env.out);
    src.start(env.ac.currentTime + 0.05 + at);
    st.player.push(src);
    return buffer.duration;
  }

  // ---- Choosing the stretch on the waveform.
  let drag = null;
  const timeAt = e => { const c = e.target.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - c.left) / c.width)) * st.rec.secs; };
  env.bar.addEventListener('pointerdown', e => {
    if (!e.target.classList.contains('cmp-wave') || !st.rec) return;
    drag = { a: timeAt(e), moved: false };
    e.target.setPointerCapture(e.pointerId);
  });
  env.bar.addEventListener('pointermove', e => {
    if (!drag) return;
    const t = timeAt(e);
    if (Math.abs(t - drag.a) * (e.target.clientWidth / st.rec.secs) < 3 && !drag.moved) return;
    drag.moved = true;
    st.from = Math.min(drag.a, t); st.to = Math.max(drag.a, t);
    drawWave();
  });
  env.bar.addEventListener('pointerup', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved && st.to - st.from > 0.05) choose({ from: st.from, to: Math.min(st.to, st.from + PRINT_LIMITS.maxSeconds) });
  });
  env.bar.addEventListener('dblclick', e => {
    if (!e.target.classList.contains('cmp-wave') || !st.rec) return;
    choose(findNote(st.rec.chans, st.rec.sr, Math.max(0, timeAt(e) - 0.15)));
  });

  env.bar.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.cmp;
    if (a === 'close') toggle(false);
    else if (a === 'pick') env.pickRecording(b, st.file, file => { st.file = file; st.from = st.to = null; remember(); loadRecording(file); });
    else if (a === 'import') fileInput.click();
    else if (a?.startsWith('play')) {
      env.wake(); stop();
      if (a === 'play-rec') play('rec');
      else if (a === 'play-cand') play('cand');
      else play('cand', play('rec') + 0.4);
    }
  });
  const fileInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*,.wav,.aif,.aiff,.mp3,.m4a,.flac,.ogg', hidden: true });
  document.body.append(fileInput);
  fileInput.onchange = async () => {
    const f = fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    const file = await env.importAudio(f);
    if (!file) return;
    st.file = file; st.from = st.to = null; remember();
    loadRecording(file);
  };

  function toggle(on = !st.open) {
    st.open = on;
    if (!on) { stop(); st.run++; st.busy = false; }
    render();
    if (on && st.file && !st.rec) loadRecording(st.file);
    else if (on && st.target && st.measured !== JSON.stringify(env.getPatch())) measureSound();
  }
  env.button.addEventListener('click', () => toggle());
  addEventListener('resize', () => { if (st.open) drawWave(); });

  return {
    toggle,
    // For Breed's Toward…: opens the bar and calls cb({ target, note, name }) with the stretch chosen
    // here, asking for a recording first if there's none.
    withTarget(anchor, cb) {
      const give = () => cb({ target: st.target, note: st.note, name: nameOf(st.file) });
      if (st.target && st.open) { give(); return; }
      if (!st.open) { st.open = true; render(); }
      if (st.target) { measureSound(); give(); }
      else if (st.file && !st.rec) loadRecording(st.file, give);
      else if (st.file) env.toast('There\'s no clear note in that stretch of the recording: drag across one in Compare.', 'err');
      else env.pickRecording(anchor, null, file => { st.file = file; st.from = st.to = null; remember(); loadRecording(file, give); });
    },
    // The sound was edited or another opened: measure again once edits pause.
    soundChanged() {
      if (!st.open || !st.target) return;
      clearTimeout(st.timer);
      st.timer = setTimeout(() => { if (st.measured !== JSON.stringify(env.getPatch())) measureSound(); }, 700);
    },
  };
}
