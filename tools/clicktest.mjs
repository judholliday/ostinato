// Click-through test of the Song page in headless Chrome: node tools/clicktest.mjs [--verbose]
//
// Starts its own serve.py (a fresh, empty data folder in the temp directory, ?sim for a simulated XL),
// opens the app in headless Chrome and drives the Song tab like a person would: clicks every button it
// can find, opens the panels and right-click menus, records a take with the simulated keys, undoes and
// redoes, visits the Jam view, Render and Versions, and saves. It fails on any uncaught error or
// console error in any frame, and on any check below that doesn't hold.
// Needs Chrome (or Chromium; set CHROME to its path if it isn't found) and python3. Not part of
// selftest.mjs, which runs in plain Node.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;
const VERBOSE = process.argv.includes('--verbose');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

function findChrome() {
  const tries = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try { tries.push(execSync(`command -v ${name}`, { encoding: 'utf8' }).trim()); } catch { /* not installed */ }
  }
  return tries.find(p => p && fs.existsSync(p));
}

const chromePath = findChrome();
if (!chromePath) { console.log('skipped: no Chrome or Chromium found (set CHROME to its path)'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-clicktest-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(path.join(dataDir, 'ai-designs'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'ai-designs', '.imported'), ''); // don't copy AI designs out of Claude Code's sessions
const port = await freePort(), debugPort = await freePort();
const server = spawn('python3', ['serve.py'], { cwd: ROOT, env: { ...process.env, MKXL_PORT: String(port), MKXL_DATA: dataDir }, stdio: VERBOSE ? 'inherit' : 'ignore' });
let chrome = null;
const cleanup = async () => {
  chrome?.kill(); server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
};
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

const base = `http://localhost:${port}/`;
for (let k = 0; ; k++) {
  try { if ((await fetch(base + 'sequencer.html')).ok) break; } catch { /* not up yet */ }
  if (k > 100) { console.log('FAIL: serve.py did not start'); await cleanup(); process.exit(1); }
  await sleep(100);
}

chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
  '--window-size=1500,1000', '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
let target;
for (let k = 0; !target; k++) {
  try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find(t => t.type === 'page'); } catch { /* starting */ }
  if (k > 100) { console.log('FAIL: Chrome did not start'); await cleanup(); process.exit(1); }
  if (!target) await sleep(100);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let nextId = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++nextId; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const problems = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
  if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true, promptText: 'Click test' }); return; }
  if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails; problems.push(`uncaught: ${d.exception?.description || d.text} (${d.url || ''}:${d.lineNumber + 1})`); }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`console.error: ${m.params.args.map(a => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) problems.push(`log: ${m.params.entry.text} ${m.params.entry.url || ''}`);
});
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
// The same "random" choices every run (🎲 ideas, breeding), so a failure can be repeated.
await send('Page.addScriptToEvaluateOnNewDocument', { source: '{ let s = 12345; Math.random = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }' });
await send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
await send('Page.navigate', { url: `${base}?sim#sequencer` });

// ---- the session, run inside the page (the host page; the Song tab is the #sequencer frame) ----
async function session(VERBOSE) {
  const out = [], fails = [];
  const log = (...a) => { if (VERBOSE) out.push(a.join(' ')); };
  const check = (ok, what) => { if (!ok) fails.push(what); log(ok ? 'ok  ' : 'FAIL', what); return ok; };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const frame = document.querySelector('iframe#sequencer');
  for (let k = 0; k < 150 && !frame.contentDocument?.querySelector('[data-act="cell"]'); k++) await wait(100);
  await wait(3000); // MIDI access, the simulated XL and the sounds come up after the first drawing
  // A new browser starts on the welcome page (core/welcome.js), whose piano the Sound Lab plays.
  {
    const w = document.querySelector('.welcome');
    check(w && !w.hidden, 'the welcome page shows in a new browser');
    check(document.querySelector('.wl-sound')?.textContent === 'Grand Piano', 'its piano is the Grand Piano');
    document.getElementById('lab').contentWindow.fakeSynth.key(60, 90); await wait(200);
    check(!!w.querySelector('[data-n="60"].on'), 'a key played on the keyboard lights up on it');
    w.querySelector('[data-go="close"]').click(); await wait(200);
    check(w.hidden, 'Close puts the welcome away');
    const pick = frame.contentDocument.querySelector('.lcd-status')?.textContent || '';
    check(!/drum/i.test(pick), `the keyboard doesn't start on the drums (${pick.replace(/\s+/g, ' ')})`);
  }
  const seq = frame.contentWindow, d = seq.document;
  const q = s => d.querySelector(s), qa = s => [...d.querySelectorAll(s)];
  const visible = el => el.getClientRects().length > 0;
  const esc = () => d.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  const click = async (sel, ms = 150) => { const b = typeof sel === 'string' ? q(sel) : sel; if (!check(!!b, `there is ${typeof sel === 'string' ? sel : 'the button'}`)) return; b.click(); await wait(ms); };
  const tracks = () => qa('[data-act="tl-track"]').length;
  const sections = () => qa('[data-act="sec-pick"]').length;
  const menu = () => qa('.ctx-menu button, #ctx button, .ctx button').filter(visible).map(b => b.textContent.trim());
  const rightClick = async el => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 4, clientY: r.y + 4 })); await wait(80); return menu(); };

  check(!!q('[data-act="cell"]'), 'the Song page draws the timeline');
  // Song starts empty, on the sound open in Sounds, and follows it until it's touched; Use in song adds a track.
  {
    const lab = document.getElementById('lab').contentDocument, row = () => q('[data-act="tl-track"]')?.closest('.tl-label, .tl-row, div')?.textContent || '';
    const go = async view => { [...document.querySelectorAll('iframe')].find(f => !f.hidden).contentDocument.querySelector(`[data-view="${view}"]`).click(); await wait(300); };
    const choose = async name => { [...lab.querySelectorAll('#lib-list .lib-row')].find(b => b.querySelector('.nm').textContent === name).click(); await wait(300); };
    check(tracks() === 1 && visible(q('#start-here')) && /Grand Piano/.test(q('#start-here').textContent), 'Song starts empty, playing the Grand Piano');
    await go('sounds'); await choose('Church Organ'); await go('sequencer');
    check(tracks() === 1 && /Church Organ/.test(q('#start-here').textContent), 'an empty song takes the sound chosen in Sounds');
    // A first recording goes straight into the empty song; Undo takes it out again.
    await click('#rec'); await click('#play', 2700); // past the count-in
    seq.fakeSynth.key(60, 90); await wait(300); await click('#stop', 400);
    const steps = () => { const t = JSON.parse(localStorage.getItem('mkxl.seq.working')).song.tracks[0]; return Object.values(t.patterns).reduce((n, p) => n + p.steps.length, 0); };
    await wait(400); check(steps() > 0, 'a first recording is in the song at once');
    await click('#rec'); await click('#undo'); await wait(400); check(steps() === 0, 'Undo takes it out');
    await click('#tl-add-sec');
    await go('sounds'); await choose('Felt Piano'); lab.querySelector('#use-in-song').click(); await wait(500);
    check(tracks() === 2 && /Felt Piano/.test(q('#song').textContent) && /Church Organ/.test(q('#song').textContent), 'Use in song adds a track with the sound');
    check(!frame.hidden, 'Use in song goes to Song');
    await click('#add-track');
    check(/Felt Piano/.test(q('#add-track-menu button')?.textContent || ''), '+ Add track offers the sound open in Sounds first');
    await click('#add-track');
    await click('[data-start="demo"]', 400);
    check(!visible(q('#start-here')), 'the demo song puts the strip away');
    await click('#stop');
  }
  check(tracks() >= 4 && sections() >= 4, `the demo song has its tracks and sections (${tracks()} tracks, ${sections()} sections)`);

  // Every button, menu and slider it can find, a few of each kind (not the AI, recording audio, or other pages).
  const SKIP = /^(ai|ai-go|ai-surprise|ai-register|ai-set|print-stem|record-performance|own-audio|new-song-from-sounds|new-song-dialog|open-song|open-jam|transport-cmd|get-seq-state|get-mix|stop-sequencer|clips-changed|library-changed|patterns-changed|sequences-changed|edit-sound|rack-edit|mfx-edit|feel-edit|lib|del-track)$/;
  const seen = new Set(), perAct = new Map();
  const sig = el => `${el.dataset.act}|${Object.entries(el.dataset).filter(([k]) => k !== 'act').map(([k, v]) => k + '=' + v).join(',')}|${el.tagName}`;
  async function everything(label, max) {
    let n = 0;
    while (n < max) {
      const el = qa('[data-act]').find(e => visible(e) && !seen.has(sig(e)) && !SKIP.test(e.dataset.act) && (perAct.get(e.dataset.act) || 0) < 4);
      if (!el) break;
      seen.add(sig(el)); perAct.set(el.dataset.act, (perAct.get(el.dataset.act) || 0) + 1);
      try {
        if (el.tagName === 'SELECT') { if (el.options.length < 2) continue; el.selectedIndex = (el.selectedIndex + 1) % el.options.length; el.dispatchEvent(new Event('change', { bubbles: true })); }
        else if (el.tagName === 'INPUT' && el.type === 'range') { el.value = (+el.min + +el.max) / 2; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
        else if (el.tagName === 'INPUT' && el.type === 'checkbox') el.click();
        else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') continue;
        else { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); el.click(); }
      } catch (e) { check(false, `${sig(el)} threw ${e.message}`); }
      n++;
      await wait(40);
      if (n % 12 === 0) esc();
    }
    log('    ', label, n, 'controls tried');
    return n;
  }
  check(await everything('arrange', 250) > 50, 'clicked through Arrange');

  await click('#chords-col'); await click('#mix-col', 300);
  check((q('#mixer')?.innerText || '').length > 100, 'the Mixer opens');
  check(await everything('panels', 150) > 10, 'clicked through the chord track and the Mixer');

  const t0 = tracks();
  await click('#add-track'); const role = qa('#add-track-menu [data-role]')[0]; role?.click(); await wait(200);
  check(tracks() === t0 + 1, '+ Add track adds a track');
  const s0 = sections();
  await click('#tl-add-sec'); check(sections() === s0 + 1, '+ Section adds a section');
  await click('#tl-dup-sec'); check(sections() === s0 + 2, 'Duplicate section adds a section');

  const cellMenu = await rightClick(qa('[data-act="cell"][data-sec]').find(visible)); esc();
  check(cellMenu.includes('Loop this box') && cellMenu.some(x => x.startsWith('Copy')), `a box's right-click menu (${cellMenu.join(' | ')})`);
  const secMenu = await rightClick(qa('[data-act="sec-pick"]').find(visible)); esc();
  check(secMenu.includes('Play from here') && secMenu.includes('Remove section'), `a section's right-click menu`);
  const trackMenu = await rightClick(qa('[data-act="tl-track"]').find(visible)); esc();
  check(trackMenu.includes('Open in the editor'), `a track's right-click menu`);

  // Record: arm the second track, ● Rec, Play, four notes on the simulated keys, Stop.
  check(!!seq.fakeSynth, 'the simulated XL is there (?sim)');
  qa('[data-act="tl-arm"]')[1]?.click(); await wait(100);
  await click('#rec'); await click('#play', 2600); // a bar of count-in first
  for (const n of [48, 52, 55, 60]) { seq.fakeSynth?.key(n, 100); await wait(150); seq.fakeSynth?.key(n, 0); await wait(150); }
  await wait(2500);
  await click('#stop', 400); await click('#rec');
  log('    toasts:', q('#toasts')?.innerText.replace(/\n/g, ' / '), '| armed rows:', qa('.armed, .on[data-act="tl-arm"]').length, '| dialogs:', qa('dialog[open]').map(x => x.className).join(','));
  const lanes = qa('.tl-take');
  check(lanes.length >= 1, `recording made takes (${lanes.length})`);
  if (lanes.length) {
    const takeMenu = await rightClick(lanes[0]); esc();
    check(takeMenu.includes('Try') && takeMenu.includes('Save as pattern'), `a take's right-click menu (${takeMenu.join(' | ')})`);
  }

  // Using a take on a track that moves with the chords plays the notes that were played.
  if (lanes.length) {
    const { song } = await seq.eval("import('/js/seq/ui.js')"), { renderSong } = await seq.eval("import('/js/seq/midifile.js')");
    const ti = song.tracks.findIndex(t => t.takes?.length), t = song.tracks[ti], x = t?.takes[0];
    check(!!x, 'the take is in the song');
    if (x) {
      const was = [t.follow, song.chords];
      t.follow = 'move'; song.chords = 'Am | F | C | G';
      await rightClick(qa(`.tl-take[data-id="${x.id}"]`)[0]);
      const use = qa('[role="menu"] button, .ctx-menu button').find(b => /^Use in/.test(b.innerText.trim()));
      use?.click(); await wait(200);
      const played = [...new Set(renderSong(song).tracks[ti].notes.filter(n => n.tick >= x.from - 30 && n.tick < x.to).map(n => n.note))].sort().join();
      check(!!use && played === [...new Set(x.notes.map(n => n.note))].sort().join(), `a used take isn't moved again by the chords (${played})`);
      [t.follow, song.chords] = was;
    }
  }

  // Undo five times and redo five times: back where it was.
  const songText = () => q('#song').innerText + q('#tracks').innerText; // not the meters, which move
  const before = songText();
  for (let i = 0; i < 5; i++) q('#undo').click();
  check(songText() !== before, 'Undo changes the song');
  for (let i = 0; i < 5; i++) q('#redo').click();
  const after = songText();
  if (!check(after === before, 'Redo brings it all back')) { const a = before.split('\n'), b = after.split('\n'); log('    differs:', a.filter((x, i) => x !== b[i]).slice(0, 5).join(' / '), '→', b.filter((x, i) => x !== a[i]).slice(0, 5).join(' / ')); }

  // Shortcuts: ⌥L loops the section, Space plays and stops.
  for (const [key, code, mods] of [['l', 'KeyL', { altKey: true }], [' ', 'Space', {}], [' ', 'Space', {}]]) { d.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, ...mods })); await wait(200); }
  await click('#stop');

  // The Jam view and back.
  qa('button').find(b => b.textContent.trim() === 'Jam')?.click(); await wait(300);
  check(!q('#jam-view').hidden && q('#arrange').hidden, 'the Jam view shows');
  check(await everything('jam', 120) > 1, 'clicked through the Jam view');
  for (const id of ['jam-section-add', 'jam-section-next', 'jam-section-prev', 'jam-repeat', 'jam-pads-btn', 'jam-quant']) await click('#' + id);
  qa('button').find(b => b.textContent.trim() === 'Arrange')?.click(); await wait(300);
  check(!q('#arrange').hidden, 'back to Arrange');

  await click('#render-song', 300); await everything('render', 30); esc();
  await click('#versions', 300); esc();
  await click('#save', 1000);
  const saved = await (await fetch('/api/sequences')).json().catch(() => []);
  check(Array.isArray(saved) && saved.length >= 1, `Save writes the song (${JSON.stringify(saved).slice(0, 80)})`);
  return { out, fails };
}

const res = await send('Runtime.evaluate', { expression: `(${session})(${VERBOSE})`, awaitPromise: true, returnByValue: true, userGesture: true });
await sleep(500);
// An error partway through is a failure (its result is an empty object, not nothing).
const { out = [], fails = [] } = (!res.exceptionDetails && res.result?.value) || { fails: [`the session itself failed: ${res.exceptionDetails?.exception?.description || JSON.stringify(res.exceptionDetails)}`] };
if (VERBOSE) console.log(out.join('\n'));
ws.close();
await cleanup();
const bad = [...fails.map(f => `FAIL: ${f}`), ...[...new Set(problems)]];
if (bad.length) { console.log(bad.join('\n')); console.log(`click test: ${bad.length} problem${bad.length > 1 ? 's' : ''}`); process.exit(1); }
console.log('ok — click-through of the Song page (Arrange, panels, menus, a recorded take, undo, Jam view, Render, Save)');
process.exit(0);
