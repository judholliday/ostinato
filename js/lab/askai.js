// Ask AI in the Sound Lab: describe a sound and the AI builds it as an Ostinato Synth patch
// (serve.py /api/lab-design, instructions from tools/build_lab_prompt.mjs), or changes the sound
// that's open. The same panel sends a request for a microKORG XL sound to the XL editor's AI
// Designer (the other half of the Sounds tab), so there's one place to ask.
//
// Each result is checked (js/lab/aidesign.js: settings repaired and reported), played once offline
// to even out its loudness, and opened like any other sound: what was open stays one Undo away.
import { LabSynth } from './engine.js';
import { fromAnswer, compact, levelVolume, loudestDb } from './aidesign.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EXAMPLES = ['a warm pad that slowly opens up, with a little shimmer', 'a punchy rubbery bass for house', 'glassy bells with a long echo', 'a wobbly tape-worn electric piano', 'an 80s arpeggio that plays itself'];

// env: { button, getPatch(), open(patch, {about}), toast(text, kind), testNotes(patch) → [[note, vel, at, len]], channel }
export function attachAskAi(env) {
  const st = { open: false, message: '', mode: 'new', options: 2, busy: false, steps: [], started: 0, ctrl: null, results: null, error: '', recent: null, showRecent: false, status: null };
  const histories = new Map(); // sound name → the requests that made it (for changes)
  const el = Object.assign(document.createElement('div'), { className: 'ask-ai', hidden: true });
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Ask AI for a sound');
  document.body.append(el);
  let tick = null;

  async function checkStatus() {
    try { const r = await (await fetch('api/status')).json(); st.status = { ready: !!r.ai, problem: r.problem, provider: r.provider }; }
    catch { st.status = { ready: false, problem: 'The AI needs Ostinato\'s server (it isn\'t running, or this is the travel version).' }; }
    render();
  }
  async function loadRecent() {
    try { st.recent = await (await fetch('api/lab-designs')).json(); } catch { st.recent = []; }
    render();
  }

  function render() {
    env.button.classList.toggle('on', st.open);
    el.hidden = !st.open;
    if (!st.open) return;
    const p = env.getPatch(), change = st.mode === 'change';
    const s = st.status;
    // Redrawn when the status or recent designs arrive: keep typing where it was.
    const typing = document.activeElement?.matches?.('.ai-text') && el.contains(document.activeElement)
      ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    el.innerHTML = `
      <div class="ai-head"><b>✦ Ask AI for a sound</b><span class="spacer"></span><button class="ghost small" data-ai="close" title="Close (Esc)">✕</button></div>
      <div class="ai-row"><span class="hint">For</span><span class="seg-btn"><button class="on" aria-pressed="true">Ostinato Synth</button><button data-ai="xl" title="A sound for the microKORG XL: opens its AI Designer with this request">microKORG XL</button></span>
        <span class="spacer"></span>${st.status?.provider ? `<span class="hint">${esc(st.status.provider)}</span>` : ''}<button class="ghost small" data-ai="settings" title="Which AI to use (shared by every AI in Ostinato): Claude Code, the Anthropic API or an OpenAI-compatible service">⚙ AI settings</button></div>
      ${s && !s.ready ? `<p class="ai-err">${esc(s.problem || 'The AI isn\'t set up.')}</p>` : ''}
      <div class="ai-row"><span class="seg-btn"><button data-ai="new"${change ? '' : ' class="on"'}>New sound</button><button data-ai="change"${change ? ' class="on"' : ''} title="Change the sound that's open">Change “${esc(p.name)}”</button></span></div>
      <textarea class="ai-text" rows="3" placeholder="${change ? 'What to change, e.g. darker, with a slower attack' : 'Describe the sound you want'}"${st.busy ? ' disabled' : ''}>${esc(st.message)}</textarea>
      ${!change && !st.message && !st.results ? `<div class="ai-examples">${EXAMPLES.map(x => `<button class="chip" data-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}
      <div class="ai-row">
        ${st.busy ? `<span class="spinner"></span><span>${esc(st.steps[st.steps.length - 1] || 'Working')}… <span class="ai-secs">${Math.round((performance.now() - st.started) / 1000)}s</span></span><span class="spacer"></span><button class="ghost small" data-ai="stop">Stop</button>`
          : `<button class="accent" data-ai="go"${s && !s.ready ? ' disabled' : ''}>${change ? 'Change it' : 'Design it'}</button>
             <label class="hint">Options <select data-ai="options">${[1, 2, 3].map(n => `<option${n === st.options ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
             <span class="spacer"></span><span class="hint">⌘↩</span>`}
      </div>
      ${st.busy ? '<p class="hint tip">Usually one to three minutes. You can keep playing; the panel can be closed and opened again.</p>' : ''}
      ${st.error ? `<p class="ai-err">${esc(st.error)}</p>` : ''}
      ${st.results ? `<div class="ai-results">${st.results.map((r, i) => `
        <div class="ai-result${r.opened ? ' opened' : ''}">
          <div class="ai-r-head"><b>${esc(r.patch.name)}</b><span class="hint">${esc(r.patch.type || '')} · ${r.patch.modules.length} modules</span><span class="spacer"></span>
            <button class="${r.opened ? 'ghost' : 'accent'} small" data-open="${i}">${r.opened ? 'Open again' : 'Open'}</button></div>
          ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
          ${r.notes.length ? `<p class="hint ai-notes">Fixed: ${esc(r.notes.join(' '))}</p>` : ''}
        </div>`).join('')}</div>` : ''}
      <div class="ai-row"><button class="ghost small" data-ai="recent">${st.showRecent ? '▾' : '▸'} Recent designs</button></div>
      ${st.showRecent ? `<div class="ai-recent">${st.recent == null ? '<p class="hint">Loading…</p>' : !st.recent.length ? '<p class="hint">None yet.</p>'
        : st.recent.map((d, i) => `<button class="ai-rec" data-rec="${i}" ${d.status !== 'done' ? 'disabled' : ''}><span>${esc(d.request)}</span><span class="hint">${esc((d.time || '').replace('T', ' ').slice(0, 16))}${d.mode === 'change' ? ` · change of ${esc(d.base || '')}` : ''}${d.status === 'error' ? ' · failed' : d.status === 'running' ? ' · running' : ` · ${(d.results || []).length}`}</span></button>`).join('')}</div>` : ''}`;
    const box = el.querySelector('.ai-text');
    box.oninput = () => { st.message = box.value; };
    box.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } e.stopPropagation(); };
    box.onkeyup = e => e.stopPropagation();
    if (typing && !box.disabled) { box.focus(); box.setSelectionRange(...typing); }
  }

  // Each option: repaired, then played once offline so its loudness matches the factory sounds.
  async function prepare(options, requests) {
    const out = [];
    for (const o of options) {
      const r = fromAnswer(o);
      try {
        const db = await renderLevel(r.patch, env.testNotes(r.patch));
        const { volume, note } = levelVolume(r.patch.volume, db);
        r.patch.volume = volume;
        if (note) r.notes.push(note);
      } catch (err) { r.notes.push(`Couldn't play it to check its level (${err.message}).`); }
      out.push({ ...r, requests });
    }
    return out;
  }

  async function go() {
    const message = st.message.trim();
    if (!message || st.busy) return;
    const p = env.getPatch(), change = st.mode === 'change';
    const history = change ? histories.get(p.name) || [] : [];
    Object.assign(st, { busy: true, error: '', steps: [], started: performance.now(), ctrl: new AbortController() });
    render();
    tick = setInterval(() => { const s = el.querySelector('.ai-secs'); if (s) s.textContent = `${Math.round((performance.now() - st.started) / 1000)}s`; }, 500);
    try {
      const r = await fetch('api/lab-design', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: st.ctrl.signal,
        body: JSON.stringify({ message, options: st.options, ...(change ? { current: compact(p), history } : {}) }) });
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
          if (ev.type === 'step' && ev.text) { st.steps.push(ev.text); render(); }
          if (ev.type === 'result') out = ev.output;
        }
      }
      const options = out?.options || [];
      if (!options.length) throw new Error('No sound came back.');
      st.steps.push('Checking how loud it is');
      render();
      st.results = await prepare(options, [...history, message]);
      st.message = '';
      st.recent = null;
      if (st.showRecent) loadRecent();
      // One option: open it straight away.
      if (st.results.length === 1) openResult(0);
    } catch (err) {
      st.error = err.name === 'AbortError' ? '' : `The AI couldn't make it: ${err.message}`;
    }
    clearInterval(tick);
    Object.assign(st, { busy: false, ctrl: null });
    render();
  }

  function openResult(i) {
    const r = st.results?.[i];
    if (!r) return;
    histories.set(r.patch.name, r.requests);
    env.open(JSON.parse(JSON.stringify(r.patch)));
    for (const x of st.results) x.opened = x === r;
    st.mode = 'change'; // the next request changes what was just opened
    render();
  }

  el.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.ai;
    if (a === 'close') toggle(false);
    else if (a === 'new' || a === 'change') { st.mode = a; render(); }
    else if (a === 'go') go();
    else if (a === 'stop') st.ctrl?.abort();
    else if (a === 'xl') {
      env.channel?.postMessage({ type: 'xl-ask-ai', message: st.message.trim() });
      parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
    } else if (a === 'settings') {
      env.channel?.postMessage({ type: 'xl-ask-ai', settings: true });
      parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
    } else if (a === 'recent') { st.showRecent = !st.showRecent; if (st.showRecent && st.recent == null) loadRecent(); render(); }
    else if (b.dataset.ex) { st.message = b.dataset.ex; render(); el.querySelector('.ai-text')?.focus(); }
    else if (b.dataset.open != null) openResult(+b.dataset.open);
    else if (b.dataset.rec != null) {
      const d = st.recent?.[+b.dataset.rec];
      if (!d?.results?.length) return;
      st.results = await prepare(d.results, [d.request]);
      render();
    }
  });
  el.addEventListener('change', e => { if (e.target.dataset.ai === 'options') st.options = +e.target.value; });
  el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); toggle(false); } });

  function toggle(on = !st.open) {
    st.open = on;
    if (on && !st.status) checkStatus();
    render();
    if (on) el.querySelector('.ai-text')?.focus();
  }
  env.button.addEventListener('click', () => toggle());
  // From the XL editor's AI Designer (its "Ostinato Synth" choice): open with that request.
  env.channel?.addEventListener('message', e => {
    if (e.data?.type !== 'lab-ask-ai') return;
    if (e.data.message) { st.message = e.data.message; st.mode = 'new'; }
    toggle(true);
  });
  return { toggle };
}

// Plays the patch's test notes offline and returns the loudest half-second (RMS dB, both channels).
async function renderLevel(patch, notes) {
  const rate = 44100, secs = Math.max(2.5, ...notes.map(([, , t, d]) => t + d + 1));
  const ac = new OfflineAudioContext(2, Math.round(rate * secs), rate), synth = new LabSynth(ac);
  synth.setPatch(patch);
  await synth.ready();
  synth.setPatch(patch);
  for (const [n, v, t, d] of notes) synth.play(n, v, t, d);
  const buf = await ac.startRendering();
  return Math.max(loudestDb(buf.getChannelData(0), rate), loudestDb(buf.getChannelData(1), rate));
}
