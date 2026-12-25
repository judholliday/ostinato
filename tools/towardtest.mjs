// Breed toward a recording, for real, in headless Chrome: node tools/towardtest.mjs [--quick | --bench] [--shot file.png]
//
// Starts its own serve.py with an empty data folder. First a benchmark with known answers: a factory
// sound is rendered as the recording, a wild mutant of it is the start, and the search (js/lab/toward.js)
// has to get closer. Then the Breed bar's Toward… is clicked through with a factory sample. Fails when a
// search finds nothing closer, on a wrong Breed bar, or on any page error. The two halves can
// run at the same time: --quick is the clicking only, --bench the benchmark only. Not part of selftest.mjs, which runs in plain Node.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname, QUICK = process.argv.includes('--quick'), BENCH = process.argv.includes('--bench');
const shot = process.argv.includes('--shot') ? process.argv[process.argv.indexOf('--shot') + 1] : null;
const chromePath = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p));
if (!chromePath) { console.log('skipped: no Chrome found (set CHROME to its path)'); process.exit(0); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-towardtest-')), data = path.join(tmp, 'data');
fs.mkdirSync(path.join(data, 'ai-designs'), { recursive: true });
fs.writeFileSync(path.join(data, 'ai-designs', '.imported'), '');
const port = await freePort(), debug = await freePort();
const server = spawn('python3', ['serve.py'], { cwd: ROOT, env: { ...process.env, MKXL_PORT: String(port), MKXL_DATA: data }, stdio: 'ignore' });
let chrome = null;
const problems = [];
try {
  for (let k = 0; ; k++) { try { if ((await fetch(`http://localhost:${port}/lab.html`)).ok) break; } catch { /* starting */ } if (k > 100) throw new Error('serve.py did not start'); await sleep(100); }
  chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${debug}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--window-size=1500,1100', '--autoplay-policy=no-user-gesture-required', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let t = null;
  for (let k = 0; !t; k++) { try { t = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find(x => x.type === 'page'); } catch { /* starting */ } if (k > 100) throw new Error('Chrome did not start'); if (!t) await sleep(100); }
  const ws = new WebSocket(t.webSocketDebuggerUrl), pending = new Map();
  await new Promise(r => { ws.onopen = r; });
  let id = 0;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') problems.push(`uncaught: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`console.error: ${m.params.args.map(a => a.value ?? a.description).join(' ')}`);
  };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const run = async (fn, ...args) => {
    const { result: r } = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: `http://localhost:${port}/?sim#lab` });
  await sleep(4000);

  if (!QUICK) {
    const known = [['String Ensemble', 48], ['Glassy FM Bass', 36], ['FM Bell', 72], ['Soft Pad', 60], ['Finger Bass', 36], ['Mini Cello', 48]];
    let sum = 0, n = 0;
    // Three sounds at a time: renders have threads of their own.
    const results = [], queue = [...known.entries()];
    await Promise.all(Array.from({ length: 3 }, async () => { for (let job; (job = queue.shift());) { const [i, [name, note]] = job; results[i] = await bench(name, note); } }));
    async function bench(name, note) {
      return run(async (name, note) => {
        const [{ FACTORY }, { renderSound }, { mutateSound }, { searchToward }, { playAndMeasure }, { soundPrint }] = await Promise.all(['/js/lab/sounds.js', '/js/lab/engine.js', '/js/lab/breed.js', '/js/lab/toward.js', '/js/lab/match.js', '/js/core/soundprint.js'].map(u => import(u)));
        const sound = FACTORY.find(p => p.name === name);
        if (!sound) return null;
        const buf = await renderSound(sound, note, 1.5, 44100, 1), lead = 441, chans = [0, 1].map(c => { const d = new Float32Array(buf.length + lead); d.set(buf.getChannelData(c), lead); return d; });
        const target = soundPrint(chans, 44100), score = async p => { try { const m = await playAndMeasure(p, { target, note }); return m.silent ? null : m; } catch { return null; } };
        const self = await score(sound), out = [];
        for (const seed of [1, 2]) {
          const t0 = performance.now(), r = await searchToward({ patch: mutateSound(sound, { amount: 0.55, seed: `bench:${seed}` }).patch, target, score, seed });
          const best = r.found[0], more = best && (await score(best.patch))?.match;
          out.push({ from: r.parent?.match, to: best?.match, again: more, secs: (performance.now() - t0) / 1000, notes: best?.notes });
        }
        return { self: self?.match, out };
      }, name, note);
    }
    for (const [i, [name]] of known.entries()) {
      const r = results[i];
      if (!r) { console.log(`${name}: not in the factory sounds, skipped`); continue; }
      for (const o of r.out) {
        console.log(`${name} (itself ${r.self}%): mutant ${o.from}% → ${o.to ?? '-'}% (played again ${o.again ?? '-'}%) in ${o.secs.toFixed(0)} s · ${(o.notes || []).join(' ').slice(0, 170)}`);
        if (o.from == null) continue;
        if (o.to == null && o.from < r.self - 10) problems.push(`${name}: nothing closer than ${o.from}%`);
        sum += (o.again ?? o.from) - o.from; n++;
      }
    }
    console.log(`on average ${(sum / n).toFixed(1)} points closer`);
    if (sum / n < 5) problems.push('the search hardly gets closer');
  }

  if (!BENCH) {
  // The Breed bar: Toward… with a remembered recording, then a child, More like this, Stop, Original.
  await run(() => localStorage.setItem('mkxl.compare', JSON.stringify({ file: 'factory/Bowed Note (C3).wav' })));
  await send('Page.navigate', { url: `http://localhost:${port}/?sim&again#lab` });
  await sleep(4000);
  const r = await run(async () => {
    const w = document.querySelector('iframe#lab, iframe[src*="lab.html"]').contentWindow, d = w.document, q = s => d.querySelector(s), out = [], bad = [];
    const wait = ms => new Promise(r => setTimeout(r, ms)), until = async (f, ms) => { for (let t = 0; t < ms; t += 100) { if (f()) return true; await wait(100); } return false; };
    const kids = () => [...d.querySelectorAll('.br-kid[data-kid]')].map(b => b.textContent.trim()), busy = () => !!q('[data-br="stop"]');
    const name0 = q('#inst-name').value;
    q('#breed').click(); q('[data-br="toward"]').click();
    if (!await until(busy, 8000)) bad.push('Toward… did not start');
    if (q('#compare-bar').hidden) bad.push('the Compare bar did not open');
    let gap = 0, last = performance.now();
    const beat = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last); last = n; }, 5);
    const t0 = performance.now();
    if (!await until(() => !busy(), 180000)) bad.push('the search did not end');
    clearInterval(beat);
    out.push(`children of ${name0}: ${kids().join(', ')} · ${q('.br-from').textContent} · ${((performance.now() - t0) / 1000).toFixed(0)} s, page held up for at most ${gap.toFixed(0)} ms`);
    const pct = kids().map(k => +/(\d+)%/.exec(k)?.[1]);
    if (!pct.length || pct.some((p, i) => !(p > 0) || (i && p > pct[i - 1]))) bad.push(`children aren't in order of match (${pct})`);
    q('.br-kid[data-kid]').click(); await wait(300);
    if (!/mutant/.test(q('#inst-name').value)) bad.push('a child does not open');
    await until(() => /% match/.test(q('.cmp-match')?.textContent || ''), 15000); await wait(2500);
    out.push(`opened ${q('#inst-name').value}: Compare says ${q('.cmp-match').textContent}; ${q('#about').textContent.slice(0, 200)}`);
    window.__stage = 'child';
    q('[data-br="more"]').click();
    if (!await until(busy, 5000)) bad.push('More like this did not go on searching');
    await wait(4000); q('[data-br="stop"]')?.click();
    if (!await until(() => !busy(), 60000)) bad.push('Stop did not stop');
    out.push(`stopped early: ${kids().join(', ') || 'none closer'} · ${q('.br-from').textContent}`);
    q('[data-br="original"]').click(); await wait(300);
    if (q('#inst-name').value !== name0) bad.push('Original does not go back');
    q('[data-br="mutate"]').click();
    if (!await until(() => kids().length === 6, 60000)) bad.push('Mutate no longer makes six');
    if (/%/.test(kids().join(''))) bad.push('plain children show a match');
    return { out, bad };
  });
  for (const line of r.out) console.log(line);
  problems.push(...r.bad);
  if (shot) {
    await run(async () => { const d = document.querySelector('iframe#lab, iframe[src*="lab.html"]').contentDocument; d.querySelector('[data-br="toward"]').click(); for (let k = 0; k < 900; k++) { await new Promise(r => setTimeout(r, 200)); if (!d.querySelector('[data-br="stop"]')) break; } d.querySelector('.br-kid[data-kid]')?.click(); await new Promise(r => setTimeout(r, 4000)); });
    fs.writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
  }
} catch (err) { problems.push(err.stack); }
chrome?.kill(); server.kill();
await sleep(500);
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
if (problems.length) { console.log(`FAIL\n${problems.join('\n')}`); process.exit(1); }
console.log('towardtest: ok');
process.exit(0);
