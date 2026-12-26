// The welcome page (host page, over every tab): what Ostinato is and where things are, for someone new.
// It shows once in each browser, and again whenever the Ostinato name at the top left is clicked.
// It asks for nothing. At the top is a piano that works at once (the Sound Lab plays it, so Recent
// playing keeps it like anything else), with whether a music keyboard is connected; below are the four
// places, each with a button that goes there. (Until Dec 2026 a new visitor was asked for a kind of music.)
//
// Also "Click to turn the sound on", for a MIDI key played before any click (core/soundblocked.js).
// Both live on the host page because a click here lets every tab's page make sound; a click inside one
// tab's page only counts for that one.
import { attachQwerty, QWERTY, qwertyBase } from './qwerty.js';
import { keysIn, onSetting } from './settings.js';
import { portLabel } from './midiports.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOW = 48, HIGH = 84; // the keys drawn: C3 to C6
const LETTERS = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P'];
const PLACES = [
  { go: 'sounds', title: 'Choose a sound', where: 'Sounds', text: 'Pianos, organs, strings, guitars, drums and synths. Pick one and play it, or change it to make your own.', button: 'Look through the sounds',
    pic: '<path d="M6 34V14l28-6v20"/><circle cx="11" cy="34" r="5"/><circle cx="29" cy="28" r="5"/>' },
  { go: 'recent', title: 'Hear what you played', where: 'Recent', text: 'Your latest playing is kept for you, even when you didn\'t press Record. Listen back, and keep the good ones.', button: 'See what you\'ve played',
    pic: '<path d="M8 20a14 14 0 1 1 4 10"/><path d="M4 13l4 8 8-3"/><path d="M21 13v9l6 3"/>' },
  { go: 'song', title: 'Build a song', where: 'Song', text: 'Start with the sound you\'re playing, then add drums, a bass line and more, one part at a time.', button: 'Start a song',
    pic: '<rect x="4" y="7" width="20" height="7" rx="2"/><rect x="14" y="17" width="24" height="7" rx="2"/><rect x="4" y="27" width="14" height="7" rx="2"/><rect x="22" y="27" width="16" height="7" rx="2"/>' },
  { go: 'library', title: 'Find your things', where: 'Library', text: 'The songs, sounds and recordings you save are here, beside the ones that come with Ostinato.', button: 'Open the Library',
    pic: '<rect x="5" y="7" width="7" height="27" rx="1"/><rect x="15" y="7" width="7" height="27" rx="1"/><path d="M26 9l7-2 6 26-7 2z"/>' },
];

// host: { show(view), openDrawer(), lab(message), setWelcome(open), wake() } from index.html.
// first: this browser hasn't shown it yet.
export function attachWelcome(host, { first = false } = {}) {
  const el = Object.assign(document.createElement('div'), { className: 'welcome', hidden: true });
  const blocked = Object.assign(document.createElement('button'), { className: 'sound-on', type: 'button', hidden: true,
    innerHTML: '<b>Click to turn the sound on</b><span>Your browser keeps this page silent until you click it.</span>' });
  document.body.append(el, blocked);
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
  let open = false, sound = '', permission = null;

  function status() {
    if (permission === 'denied') return ['warn', 'Chrome is blocking your music keyboard.', 'Click the icon at the left of the address bar, allow MIDI devices, then reload the page.'];
    const k = keysIn();
    if (k && k !== QWERTY) return ['ok', 'Your keyboard is connected. Play something!', portLabel({ name: k })];
    if (!navigator.requestMIDIAccess) return ['', 'Click the keys, or type the letters on them.', 'To play a music keyboard here, open Ostinato in Chrome.'];
    if (permission === 'prompt') return ['warn', 'Have a music keyboard? Choose Allow when Chrome asks about MIDI devices.', 'That lets Ostinato hear what you play.'];
    return ['', 'Click the keys, or type the letters on them.', 'Have a music keyboard? Plug it into this computer and switch it on.'];
  }
  function renderStatus() {
    if (!open) return;
    const [kind, main, more] = status(), box = el.querySelector('.wl-status');
    box.className = `wl-status ${kind}`;
    box.innerHTML = `<b>${esc(main)}</b> <span>${esc(more)}</span>`;
    el.querySelector('.wl-sound').textContent = sound;
  }
  function renderKeys() {
    const base = qwertyBase();
    let white = 0;
    const count = [...Array(HIGH - LOW + 1).keys()].filter(i => ![1, 3, 6, 8, 10].includes(i % 12)).length;
    el.querySelector('.wl-keys').innerHTML = [...Array(HIGH - LOW + 1).keys()].map(i => {
      const n = LOW + i, black = [1, 3, 6, 8, 10].includes(n % 12), letter = LETTERS[n - base] || '';
      const at = black ? `left:${(white / count) * 100}%` : `left:${(white++ / count) * 100}%;width:${100 / count}%`;
      return `<i class="${black ? 'b' : 'w'}" data-n="${n}" style="${at}"><span>${letter}</span></i>`;
    }).join('');
  }
  function render() {
    el.innerHTML = `<div class="wl" role="dialog" aria-modal="true" aria-labelledby="wl-title">
      <header><h1 id="wl-title">Welcome to Ostinato</h1><button type="button" class="wl-close" data-go="close">Close</button></header>
      <p class="wl-lead">Play instruments, record yourself, and build songs a part at a time. Try the piano now:</p>
      <div class="wl-piano"><div class="wl-keys" aria-label="Piano keys"></div>
        <div class="wl-under"><p class="wl-status" aria-live="polite"></p><p class="wl-now">Sound: <b class="wl-sound"></b></p></div></div>
      <h2>What you can do here</h2>
      <div class="wl-places">${PLACES.map(p => `<section><svg viewBox="0 0 42 42" aria-hidden="true">${p.pic}</svg>
        <h3>${esc(p.title)}</h3><p>${esc(p.text)}</p><button type="button" data-go="${p.go}">${esc(p.button)}</button><small>It's under <b>${esc(p.where)}</b> at the top</small></section>`).join('')}</div>
      <p class="wl-foot">Feel free to try anything: <b>Undo</b> takes back a change to a song or a sound. To see this page again, click <b>Ostinato</b> at the top left.</p>
    </div>`;
    renderKeys();
    renderStatus();
  }

  function setOpen(on) {
    if (on === open) return;
    open = on;
    el.hidden = !on;
    if (on) { render(); window.focus(); } else allUp();
    host.setWelcome(on);
  }
  const play = (data, click = false) => host.lab({ type: 'lab-play', data: [...data], click });
  let held = null; // the key under the mouse
  function allUp() { if (held !== null) { play([0x80, held, 0], true); held = null; } }
  const press = n => { if (n === held) return; allUp(); if (n !== null) { held = n; play([0x90, n, 90], true); } };
  const keyAt = e => { const k = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.wl-keys [data-n]'); return k ? +k.dataset.n : null; };
  el.addEventListener('pointerdown', e => { if (e.target.closest('.wl-keys')) { e.preventDefault(); e.target.releasePointerCapture?.(e.pointerId); press(keyAt(e)); } });
  el.addEventListener('pointermove', e => { if (held !== null && e.buttons) press(keyAt(e)); });
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, allUp);

  el.addEventListener('click', e => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (!go) return;
    setOpen(false);
    if (go === 'sounds') { host.show('lab'); host.lab({ type: 'lab-browse' }); }
    else if (go === 'recent') host.openDrawer();
    else if (go === 'library') host.show('library');
    else if (go === 'song') host.show('arrange');
  });
  addEventListener('keydown', e => {
    if (!open) return;
    if (e.key === 'Escape') setOpen(false);
    if (e.code === 'Tab') e.stopImmediatePropagation(); // Tab moves between the buttons here, not chord mode
  }, true);
  attachQwerty({ active: () => open, onMessage: d => play(d), channel, from: 'welcome', onOctave: () => { if (open) renderKeys(); } });

  blocked.onclick = () => { blocked.hidden = true; host.wake(); };
  addEventListener('message', e => {
    if (e.origin !== location.origin) return;
    const m = e.data;
    if (m?.type === 'welcome') setOpen(true);
    else if (m?.type === 'sound-blocked') { blocked.hidden = false; blocked.focus(); }
    else if (m?.type === 'lab-note') el.querySelector(`[data-n="${m.note}"]`)?.classList.toggle('on', m.on);
    else if (m?.type === 'lab-sound') { sound = m.name; renderStatus(); }
  });
  onSetting(name => { if (name === 'keysIn') renderStatus(); });
  // Whether Chrome lets this page use MIDI: not asked yet, allowed or blocked.
  navigator.permissions?.query({ name: 'midi', sysex: true }).then(p => {
    const set = () => { permission = p.state; renderStatus(); };
    p.onchange = set;
    set();
  }, () => { /* a browser that can't say */ });

  if (first) setOpen(true);
}
