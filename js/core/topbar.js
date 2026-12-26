// The top bar every page shares: the view tabs (Sequencer · Jam · Sounds · Library; Sounds is the
// Sound Lab or the microKORG XL editor, with a switch between them on both pages),
// Recent playing (the drawer with your takes, js/rec/; a badge when new ones are waiting; ⌥R), Setup
// (core/setup.js: the keyboard you play on every tab, the knobs), and
// ⇅ Transfer, which exports or imports your songs, Lab instruments, patterns and clips
// (core/transfer.js). The travel version has no XL editor (it needs the server).
import { icon, fillIcons } from './icons.js';
import { STATIC } from './mode.js';
import { exportBundle, readBundle, importBundle } from './transfer.js';
import { attachSetup } from './setup.js';
import { attachTips, tipsOn, setTips } from './tips.js';

export const VIEWS = [['sequencer', 'Song'], ['sounds', 'Sounds'], ['library', 'Library']];
// The Sounds tab's two editors: the page each kind of sound opens in.
export const EDITORS = [['lab', 'Ostinato Synth', 'Sounds made of modules, played by this computer'], ['instruments', 'microKORG XL', 'The synth\'s own sounds, edited on the synth']];

fillIcons(document); // <span data-icon> in the page's own HTML
attachTips(); // the explaining sentences: shown, or a ? each (Setup → Show tips)

// The sticky top bar's height, as --bar-h, so sticky panels below it (the Sound Lab's sound list)
// fit the rest of the window instead of running under the bar or off the bottom.
const bar = document.querySelector('.bar');
if (bar && 'ResizeObserver' in window) new ResizeObserver(() => document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`)).observe(bar);

const nav = document.querySelector('.app-nav');
// The Ostinato name opens the welcome page (core/welcome.js, on the host page).
for (const el of document.querySelectorAll('.brand-mark, .brand-name')) {
  Object.assign(el, { title: 'What Ostinato is, and where things are' });
  el.style.cursor = 'pointer';
  el.addEventListener('click', () => parent.postMessage({ type: 'welcome' }, location.origin));
}
if (nav && top !== self) {
  const here = nav.dataset.page, tab = here === 'lab' || here === 'instruments' ? 'sounds' : here;
  nav.innerHTML = VIEWS.map(([v, label]) =>
    `<a href="index.html#${v}" data-view="${v}"${v === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  // On Sounds: which instrument's editor this is, and the way to the other one.
  let seg = null;
  if (tab === 'sounds' && !STATIC) {
    seg = Object.assign(document.createElement('span'), { className: 'seg-btn editor-seg' });
    seg.setAttribute('aria-label', 'Which instrument\'s sounds');
    seg.innerHTML = EDITORS.map(([v, label, what]) => `<button type="button" data-editor="${v}"${v === here ? ' class="on" aria-pressed="true"' : ''} title="${what}">${label}</button>`).join('');
    seg.addEventListener('click', e => { const b = e.target.closest('[data-editor]'); if (b && b.dataset.editor !== here) parent.postMessage({ type: 'switch-view', view: b.dataset.editor }, location.origin); });
  }
  // Switching views: nothing reloads, so playback (and capture) carry on.
  nav.addEventListener('click', e => {
    const a = e.target.closest('a[data-view]');
    if (!a) return;
    e.preventDefault();
    parent.postMessage({ type: 'switch-view', view: a.dataset.view }, location.origin);
  });
  // ⌘K: the palette (core/palette.js), loaded the first time. Capture phase, so a page's own keys don't see it.
  addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.code !== 'KeyK' || e.repeat) return;
    e.preventDefault(); e.stopPropagation();
    const open = ([p, { typeIcon }]) => p.openPalette({ STATIC, channel: ch, typeIcon, tipsOn, setTips });
    if (palette) open(palette); else fetchPalette().then(open);
  }, true);
  // Fetched while idle, so ⌘K opens at once (in the same key press) and catches what you type straight after.
  let palette = null;
  const fetchPalette = () => Promise.all([import('./palette.js'), import('./picker.js')]).then(m => (palette = m));
  (window.requestIdleCallback || setTimeout)(fetchPalette, { timeout: 4000 });
  addEventListener('keydown', e => {
    if (e.altKey && e.code === 'KeyR') { e.preventDefault(); parent.postMessage({ type: 'switch-view', view: 'capture', toggle: true }, location.origin); }
  });
  // Recent playing: the drawer with everything you played (takes), over any tab. Not on the drawer's own page.
  const recent = here === 'capture' ? null : Object.assign(document.createElement('button'), { className: 'recent-btn ghost', type: 'button',
    innerHTML: `${icon('rec')} Recent<span class="nav-badge" hidden></span>`, title: 'Recent playing: everything you played, kept as takes (⌥R)' });
  if (recent) {
    nav.after(recent);
    recent.onclick = () => parent.postMessage({ type: 'toggle-drawer' }, location.origin);
    addEventListener('message', e => { if (e.origin === location.origin && e.data?.type === 'drawer') recent.classList.toggle('on', !!e.data.open); });
  }
  // New takes since Recent playing was last looked at (posted by js/rec/ui.js).
  const badge = recent?.querySelector('.nav-badge');
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel('mkxl') : null;
  ch?.addEventListener('message', e => {
    if (e.data?.type !== 'capture-news' || !badge) return;
    badge.hidden = !e.data.count;
    badge.textContent = e.data.count;
    badge.title = `${e.data.count} new take${e.data.count > 1 ? 's' : ''}`;
  });

  const xfer = Object.assign(document.createElement('button'), { className: 'xfer-btn ghost', type: 'button', innerHTML: `${icon('transfer')} Transfer`,
    title: 'Move your songs, Lab instruments, patterns and clips between home and the travel version' });
  (recent || nav).after(xfer);
  attachSetup(xfer); // the Setup button, before Transfer: the keyboard you play, the knobs
  if (seg) nav.after(seg); // right after the view tabs

  // The LCD: what the sequencer is doing, which track your keys play, and the XL's sound, from
  // the messages the pages already send each other (asked for once at load).
  const lcd = Object.assign(document.createElement('div'), { className: 'lcd lcd-status', title: 'Playing or stopped, the track your keys go to, and the sound on the microKORG XL' });
  const st = { playing: false, bpm: null, mode: 'loop', track: null, pattern: null, xl: null, xlTrack: null, armed: null };
  const pad = (t, n) => String(t).toUpperCase().slice(0, n).padEnd(n);
  const show = () => {
    const top = `${st.playing ? '▶' : '■'} ${st.playing ? (st.mode === 'song' ? 'SONG' : `LOOP ${st.pattern || ''}`) : 'STOPPED'}`;
    // Keys go to the armed track (notes are added) or else play the selected one.
    const keys = st.armed ? `REC ▸ ${pad(st.armed, 10)}` : st.track ? `KEYS ▸ ${pad(st.track, 9)}` : 'KEYS ▸ –        ';
    const xl = STATIC ? '' : st.xlTrack ? `XL ▸ ${pad(st.xlTrack, 8)}` : st.xl ? `XL ▸ ${pad(st.xl, 8)}` : '';
    lcd.textContent = `${pad(top, 13)} ${st.bpm ? `${st.bpm} BPM` : ''}\n${keys} ${xl}`;
  };
  xfer.before(lcd);
  show();
  // Play, Stop, Rec and the position on every tab but the Sequencer (which has its own): they
  // drive the sequencer, so playback is never more than a click away.
  let tp = null;
  if (here !== 'sequencer' && ch) {
    tp = Object.assign(document.createElement('div'), { className: 'top-transport' });
    tp.innerHTML = `<button class="tkey" data-t="play" title="Play the sequencer"><i class="led"></i>${icon('play')}</button><button class="tkey" data-t="stop" title="Stop"><i class="led"></i>${icon('stop')}</button>
      <button class="tkey" data-t="rec" title="Record what you play on your MIDI keyboard into the sequencer's selected track (while playing)"><i class="led"></i>${icon('rec')}</button><span class="pos lcd-pos">—</span>`;
    tp.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) ch.postMessage({ type: 'transport-cmd', cmd: b.dataset.t }); });
    lcd.before(tp);
  }
  ch?.addEventListener('message', e => {
    const m = e.data;
    if (m?.type === 'transport') {
      st.playing = !!m.playing;
      if (m.anchor?.bpm) st.bpm = m.anchor.bpm;
      tp?.querySelector('[data-t="play"]').classList.toggle('playing', st.playing);
      tp?.querySelector('[data-t="rec"]').classList.toggle('rec-on', !!m.rec);
    } else if (m?.type === 'pos') { if (tp) tp.querySelector('.lcd-pos').textContent = m.text; return; }
    else if (m?.type === 'seq-state') Object.assign(st, { bpm: m.bpm, mode: m.mode, track: m.track?.name, pattern: m.track?.pattern, xlTrack: m.xlTrack, armed: m.armed });
    else if (m?.type === 'program' && m.name) st.xl = m.name;
    else return;
    show();
  });
  ch?.postMessage({ type: 'get-seq-state' });
  if (!STATIC) ch?.postMessage({ type: 'get-program' });

  // The Transfer dialog.
  const dlg = document.createElement('dialog');
  dlg.className = 'xfer-dialog';
  dlg.innerHTML = `
    <h3>${icon('transfer')} Transfer</h3>
    <p>${STATIC
      ? 'This is the travel version: your work is kept in this browser. <b>Export</b> it to a file to bring home, and <b>Import</b> a file exported at home.'
      : 'Take your work with you: <b>Export</b> your songs, Lab instruments, saved patterns and clips (with the recordings they use) to a file and open it in the travel version. Back home, <b>Import</b> the file exported there.'}</p>
    <p class="hint">Songs and sounds replace ones with the same name; patterns, clips and recordings you already have aren't added twice. Your other recordings and XL sounds (My Sounds) aren't included.</p>
    <div class="xfer-row">
      <button class="accent" data-x="export">Export…</button>
      <label class="xfer-import"><input type="file" accept=".json,application/json" hidden> <span class="btn-like">Import…</span></label>
      <span class="spacer"></span>
      <button class="ghost" data-x="close">Close</button>
    </div>
    <p class="xfer-msg"></p>`;
  document.body.append(dlg);
  const msg = (text, kind = '') => { const el = dlg.querySelector('.xfer-msg'); el.textContent = text; el.className = `xfer-msg ${kind}`; };
  xfer.onclick = () => { msg(''); dlg.showModal(); };
  dlg.addEventListener('click', async e => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x === 'close' || e.target === dlg) dlg.close();
    if (x === 'export') {
      try {
        const { name, counts } = await exportBundle();
        const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
        msg(`Downloaded "${name}": ${n(counts.songs, 'song')}, ${n(counts.instruments, 'instrument')}, ${n(counts.patterns, 'pattern')}, ${n(counts.clips, 'clip')}, ${n(counts.recordings, 'recording')} they use.`, 'ok');
      } catch (err) { msg(`Couldn't export: ${err.message}`, 'err'); }
    }
  });
  dlg.querySelector('input[type=file]').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) importFile(file);
  };
  // A file opened with the installed app (index.html's launchQueue): the same import, in this dialog.
  addEventListener('message', e => {
    if (e.origin !== location.origin || e.data?.type !== 'open-files') return;
    msg('');
    dlg.showModal();
    for (const f of e.data.files || []) importFile(f);
  });
  async function importFile(file) {
    try {
      const { bundle, summary: s } = await readBundle(file);
      const parts = [`${s.songs} song${s.songs === 1 ? '' : 's'}${s.songsReplacing ? ` (${s.songsReplacing} replacing ones with the same name)` : ''}`,
        `${s.instruments} instrument${s.instruments === 1 ? '' : 's'}${s.instrumentsReplacing ? ` (${s.instrumentsReplacing} replacing)` : ''}`,
        `${s.patterns} new pattern${s.patterns === 1 ? '' : 's'}${s.patternsSkipped ? ` (${s.patternsSkipped} already here)` : ''}`,
        `${s.clips} new clip${s.clips === 1 ? '' : 's'}${s.clipsSkipped ? ` (${s.clipsSkipped} already here)` : ''}`,
        `${s.recordings} recording${s.recordings === 1 ? '' : 's'}${s.recordingsSkipped ? ` (${s.recordingsSkipped} already here)` : ''}`];
      const newer = s.instrumentsNewer ? `\n\n${s.instrumentsNewer} of the sounds ${s.instrumentsNewer === 1 ? 'was' : 'were'} made by a newer Ostinato: anything this one doesn't know is left out when ${s.instrumentsNewer === 1 ? 'it is' : 'they are'} opened, so ${s.instrumentsNewer === 1 ? 'it' : 'they'} may sound different until you update.` : '';
      const broken = s.broken ? `\n\n${s.broken} song${s.broken === 1 ? ' or sound is' : 's or sounds are'} damaged or not Ostinato files and will be left out.` : '';
      if (!confirm(`Import ${parts.join(', ')}?${newer}${broken}`)) return;
      await importBundle(bundle);
      msg(`Imported ${parts.join(', ')}.`, 'ok');
    } catch (err) { msg(err.message, 'err'); }
  }
}
