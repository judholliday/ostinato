// The Setup button in every page's top bar, and its panel: the keyboard you play (for every tab,
// core/settings.js), the computer keyboard's octave, and the knobs that turn Tone, Mood and Shape
// (core/knobs.js). The button shows the keyboard and lights up when it plays; when notes arrive from
// a different keyboard, the button says so and one click switches to it.
import { icon } from './icons.js';
import { STATIC } from './mode.js';
import { portLabel } from './midiports.js';
import { QWERTY, QWERTY_LABEL, qwertyBase, setQwertyBase, qwertyRange } from './qwerty.js';
import { keysIn, chooseKeysIn, onSetting, setSetting, thruOn, clockOuts, soundFollowsOn } from './settings.js';
import { knobMap, setKnob, knobCC, PANEL } from './knobs.js';
import { tipsOn, setTips } from './tips.js';
import { smoothOn, lightOn, lightNow, needsReload, audioReport } from './audioout.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MACROS = [['tone', 'Tone', 'brighter or darker'], ['mood', 'Mood', 'more or less of its space or character'], ['shape', 'Shape', 'how it starts or rings']];

export function attachSetup(before) {
  let midi = null, other = null, learning = null, ledTimer = null;
  let xl = { text: 'Not looked for yet', kind: '' }; // from the XL editor's xl-status messages
  const ins = () => (midi ? [...midi.inputs.values()].filter(p => p.state !== 'disconnected') : []);
  const outs = () => (midi ? [...midi.outputs.values()].filter(p => p.state !== 'disconnected') : []);
  const nameOf = v => (v === QWERTY ? QWERTY_LABEL : !v ? 'none' : portLabel(ins().find(p => p.name === v) || { name: v }));

  const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'setup-btn ghost' });
  before.before(btn);
  const dlg = document.createElement('dialog');
  dlg.className = 'setup-dialog';
  document.body.append(dlg);

  function renderBtn() {
    const k = keysIn(), there = k === QWERTY || ins().some(p => p.name === k);
    btn.innerHTML = `${icon('keys')}<span class="setup-keys">${esc(other ? `Play from ${nameOf(other)}?` : nameOf(k))}${k && k !== QWERTY && midi && !there ? ' (not connected)' : ''}</span>${lightNow() ? '<span class="setup-light">Light</span>' : ''}<i class="keys-led"></i>`;
    btn.classList.toggle('fix', !!other);
    btn.title = other ? `Notes are coming from ${nameOf(other)}, but Ostinato is listening to ${nameOf(k)}. Click to play from ${nameOf(other)}.`
      : `Setup: the keyboard you play (${nameOf(k)}), on every tab, the knobs for Tone, Mood, Shape and the panels, how the sound is made, and how Song talks to your gear${lightNow() ? '. Light mode is on' : ''}`;
  }
  // The lights on the button and in the panel: green for the chosen keyboard, amber for another.
  function flash(ok) {
    const leds = [btn, dlg].flatMap(el => [...el.querySelectorAll('.keys-led')]);
    for (const led of leds) led.className = `keys-led ${ok ? 'ok' : 'other'}`;
    clearTimeout(ledTimer);
    ledTimer = setTimeout(() => { for (const led of leds) led.className = 'keys-led'; }, 300);
  }
  function render() {
    renderBtn();
    if (!dlg.open) return;
    const k = keysIn(), list = ins(), map = knobMap();
    const opts = [['', '— none —'], ...list.map(p => [p.name, portLabel(p)]), [QWERTY, QWERTY_LABEL]];
    if (k && k !== QWERTY && !list.some(p => p.name === k)) opts.push([k, `${k} (not connected)`]);
    dlg.innerHTML = `
      <h3>${icon('knob')} Setup</h3>
      <section>
        <h4>Your keyboard</h4>
        <p class="hint">What you play, on every tab: the selected track in Song, or the sound open in the Sound Lab. Recent playing keeps it.</p>
        <div class="setup-row"><select data-s="keys" aria-label="Your keyboard">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === (k || '') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><i class="keys-led"></i></div>
        ${!midi ? `<p class="hint">${navigator.requestMIDIAccess ? 'MIDI isn\'t allowed for this site yet: allow it in Chrome (the icon at the left of the address bar), then reload.' : 'This browser has no Web MIDI: use Chrome for a MIDI keyboard.'}</p>` : ''}
        ${other ? `<p class="setup-other">Notes are coming from <b>${esc(nameOf(other))}</b>. <button class="small" data-s="use-other">Play from it</button></p>` : ''}
      </section>
      <section>
        <h4>Computer keyboard</h4>
        <p class="hint">A–K and W E T Y U O P play notes: always in the Jam view and the Sound Lab, and in Arrange and Recent playing when it's chosen above. Caps Lock holds notes like a sustain pedal; Tab plays chords with A–G.</p>
        <div class="setup-row"><button class="small" data-s="oct-down" title="An octave down (Z)">− Octave</button><span class="setup-range">${esc(qwertyRange())}</span><button class="small" data-s="oct-up" title="An octave up (X)">+ Octave</button></div>
      </section>
      <section>
        <h4>Knobs</h4>
        <p class="hint">Three controls every Sound Lab sound has, turned by the same knobs on every tab. Click one, then turn the knob on your controller; click again for no knob.</p>
        <div class="setup-knobs">${MACROS.map(([name, label, what]) => `<label title="${label}: ${what}">${label}
          <button class="small macro-cc${learning === name ? ' learning' : ''}" data-knob="${name}">${learning === name ? 'turn a knob…' : map[name] != null ? `CC ${map[name]}` : 'no knob'}</button></label>`).join('')}</div>
        <p class="hint">Panel knobs: eight more for sounds that lay out their own front panel (the P5 sounds: cutoff, resonance, envelope amount…). Turned on such a sound, a knob does what its panel says, even if it is also a macro's knob.</p>
        <div class="setup-knobs">${PANEL.map((name, i) => `<label>${i + 1}
          <button class="small macro-cc${learning === name ? ' learning' : ''}" data-knob="${name}">${learning === name ? 'turn a knob…' : map[name] != null ? `CC ${map[name]}` : 'no knob'}</button></label>`).join('')}</div>
      </section>
      <section>
        <h4>Sound</h4>
        <label class="setup-row"><input type="checkbox" data-s="light"${lightOn() ? ' checked' : ''}> Light mode</label>
        <p class="hint">For a slow computer, when songs crackle or drag: sounds need about half the work, and lose their very highest frequencies (above about 11 kHz). Rendered songs and frozen tracks keep full quality.</p>
        <label class="setup-row"><input type="checkbox" data-s="smooth"${smoothOn() ? ' checked' : ''}> Smooth playback</label>
        <p class="hint">For a crackle now and then: evens out short hold-ups, but leaves a longer wait between a key and its sound. It can't help when the computer is too slow all the time; Light mode can.</p>
        ${needsReload() ? '<div class="setup-row setup-other">Reload Ostinato to hear the change. <button class="small" data-s="reload">Reload</button></div>' : ''}
        <p class="hint setup-sound">${soundText()}</p>
      </section>
      <section>
        <h4>Song</h4>
        <label class="setup-row" title="Turn this off if your keyboard makes its own sound too (the XL does, unless its Local Control is off)"><input type="checkbox" data-s="thru"${thruOn() ? ' checked' : ''}> The keys you play sound on the selected track</label>
        <p class="hint">Send clock (MIDI clock and start/stop, so other gear follows Song's tempo) to:</p>
        <div class="setup-clock">${outs().length ? outs().map(p => `<label><input type="checkbox" data-clock="${esc(p.name)}"${clockOuts().includes(p.name) ? ' checked' : ''}> ${esc(portLabel(p))}</label>`).join('') : '<span class="hint">No MIDI outputs.</span>'}</div>
        ${outs().length ? '<p class="hint">Set the XL\'s Clock to Auto or Ext-USB to sync its arpeggiator.</p>' : ''}
      </section>
      <section>
        <h4>Tips</h4>
        <label class="setup-row"><input type="checkbox" data-s="tips"${tipsOn() ? ' checked' : ''}> Show tips on the pages</label>
        <p class="hint">The sentences that explain how things work. Off, each one is a small ? you can point at or click to read it.</p>
      </section>
      ${STATIC ? '' : `<section>
        <h4>microKORG XL</h4>
        <div class="setup-row"><span class="status-pill ${esc(xl.kind)}">${esc(xl.text)}</span><button class="small" data-s="xl-find">Find synth</button><button class="ghost small" data-s="xl-ports" title="Choose the XL's ports and channel yourself, in its editor">Choose ports…</button></div>
        <p class="hint">Ostinato looks for it when it starts and when it's plugged in.</p>
        <label class="setup-row" title="For quick switching while playing"><input type="checkbox" data-s="follows"${soundFollowsOn() ? ' checked' : ''}> Selecting an XL track in Song sends its sound to the XL</label>
      </section>`}
      <p class="hint">Audio in (for recording) is under Recent playing. The Jam's pads are set in the Jam.</p>
      <div class="setup-foot"><button class="ghost" data-s="close">Close</button></div>`;
  }

  // How the sound is doing, kept fresh while Setup is open.
  function soundText() {
    const on = audioReport().filter(r => r.running || r.gaps);
    if (!on.length) return 'Play something to see its delay and whether the sound breaks up.';
    return on.map(r => `<b>${esc(r.name)}</b>: ${r.running ? `sound out ${r.delay} ms after a note` : 'asleep'}${r.gaps === null ? '' : r.gaps ? `; broke up ${r.gaps} time${r.gaps === 1 ? '' : 's'} since it opened (${r.gapMs} ms in all)` : '; no gaps'}`).join('<br>');
  }
  setInterval(() => { if (dlg.open) dlg.querySelector('.setup-sound').innerHTML = soundText(); }, 1000);

  btn.onclick = () => {
    if (other) { chooseKeysIn(other); other = null; render(); return; }
    dlg.showModal();
    render();
  };
  dlg.addEventListener('change', e => {
    if (e.target.dataset.s === 'keys') { chooseKeysIn(e.target.value); other = null; render(); }
    if (e.target.dataset.s === 'tips') setTips(e.target.checked);
    if (e.target.dataset.s === 'smooth') { setSetting('audioSmooth', e.target.checked); render(); }
    if (e.target.dataset.s === 'light') { setSetting('audioLight', e.target.checked); render(); }
    if (e.target.dataset.s === 'thru') setSetting('thru', e.target.checked);
    if (e.target.dataset.s === 'follows') setSetting('soundFollows', e.target.checked);
    if (e.target.dataset.clock !== undefined) setSetting('clockOut', [...dlg.querySelectorAll('[data-clock]:checked')].map(x => x.dataset.clock));
  });
  dlg.addEventListener('click', e => {
    if (e.target === dlg) { dlg.close(); return; }
    const s = e.target.closest('[data-s]')?.dataset.s, knob = e.target.closest('[data-knob]')?.dataset.knob;
    if (s === 'close') dlg.close();
    else if (s === 'use-other' && other) { chooseKeysIn(other); other = null; }
    else if (s === 'reload') { window.top.location.reload(); return; }
    else if (s === 'xl-find') ch?.postMessage({ type: 'xl-find' });
    else if (s === 'xl-ports') { dlg.close(); ch?.postMessage({ type: 'xl-ports' }); parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin); return; }
    else if (s === 'oct-down' || s === 'oct-up') setQwertyBase(Math.max(12, Math.min(96, qwertyBase() + (s === 'oct-up' ? 12 : -12))));
    else if (knob) { if (learning === knob) { setKnob(knob, null); learning = null; } else learning = knob; }
    else return;
    render();
  });
  dlg.addEventListener('close', () => { learning = null; renderBtn(); });
  onSetting(name => { if (name === 'keysIn') { other = null; render(); } });
  addEventListener('storage', e => { if (e.key === 'mkxl.knobs' || e.key === 'mkxl.qwerty.base') render(); });

  // Listening (alongside the page, which does its own playing): the light, notes from another
  // keyboard, and knobs being learned.
  const heard = new WeakSet();
  function listen() {
    for (const p of ins()) {
      if (heard.has(p)) continue;
      heard.add(p);
      p.addEventListener('midimessage', e => {
        const [st, a, b] = e.data, type = st & 0xf0, chosen = p.name === keysIn();
        if (type === 0x90 && b > 0) {
          if (chosen) { if (other) { other = null; render(); } flash(true); } else { if (other !== p.name) { other = p.name; render(); } flash(false); }
        }
        if (type === 0xb0 && learning && knobCC(a)) {
          setKnob(learning, a);
          learning = null;
          render();
        }
      });
      p.open?.().catch(() => {});
    }
  }
  // The computer keyboard's notes, from whichever page played them.
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
  ch?.addEventListener('message', e => {
    if (e.data?.type === 'qwerty' && (e.data.data[0] & 0xf0) === 0x90 && keysIn() === QWERTY) flash(true);
    if (e.data?.type === 'xl-status') { xl = { text: e.data.text, kind: e.data.kind }; if (dlg.open) render(); }
  });
  if (!STATIC) ch?.postMessage({ type: 'get-xl-status' });

  renderBtn();
  (async () => {
    if (new URLSearchParams(location.search).has('sim')) await import('../../tools/fakesynth.js');
    if (!navigator.requestMIDIAccess) return;
    try { midi = await navigator.requestMIDIAccess(); } catch { return; }
    midi.addEventListener?.('statechange', () => { listen(); render(); });
    listen();
    render();
  })();
}
