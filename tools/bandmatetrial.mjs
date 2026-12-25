// The bandmate's listening trial (docs/bandmate-design.md, step 2):
//   node tools/bandmatetrial.mjs ask <folder>     asks the AI for parts (the bandmate, and today's Ask the AI… for the same place)
//   node tools/bandmatetrial.mjs render <folder> [name]  (name: only trials starting with it) checks them and renders each in its song (headless Chrome)
// Reads copies of songs from data/sequences and never writes there. `ask` sends their notes and their
// sound and section names to the AI provider set in the app. Each .wav: the song as it is, the
// bandmate's three parts, then Ask the AI's two, the same bars each time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as M from '../js/seq/model.js';
import * as B from '../js/seq/bandmate.js';
import * as CH from '../js/seq/chords.js';
import * as LP from '../js/seq/loops.js';
import { FACTORY } from '../js/lab/sounds.js';

const ROOT = new URL('../', import.meta.url).pathname, [mode, dir, only = ''] = process.argv.slice(2), BARS = 4;
if (!['ask', 'render'].includes(mode) || !dir) { console.log('usage: node tools/bandmatetrial.mjs ask|render <folder> [name]'); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
// [song, section, track name or a new track { name, role, sound }, kind]
const TRIALS = [
  ['Rainy Window', 2, 'Bass', 'new'], ['Rainy Window', 2, { name: 'Counter-melody', role: 'lead', sound: 'Celesta' }, 'new'], ['Rainy Window', 2, 'Drums', 'vary'],
  ['Badabada 1', 3, 'Bass', 'new'], ['Badabada 1', 3, { name: 'Melody', role: 'lead', sound: 'Nylon Pluck' }, 'new'], ['Badabada 1', 3, 'Drums', 'vary'],
].filter(([file, , track]) => `${file} - ${track.name || track}`.startsWith(only)).map(([file, si, track, kind]) => {
  const song = M.normalizeSong(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/sequences', `${file}.json`), 'utf8')));
  let ti = song.tracks.findIndex(t => t.name === track);
  if (typeof track === 'object') {
    M.addTrack(song, { role: track.role, name: track.name, inst: M.cleanInst({ name: track.sound, patch: FACTORY.find(p => p.name === track.sound) }) });
    ti = song.tracks.length - 1;
  }
  const from = B.sectionStarts(song)[si];
  return { id: `${file} - ${typeof track === 'object' ? track.name : track}`, song, si, ti, kind, from, to: from + BARS * M.barTicks(M.meterAt(song, si)), heard: B.heardParts(song) };
});

// What the pattern menu's Ask the AI… sends with its settings left alone (js/seq/ui/ideas.js generate()).
function askTheAi({ song, si, ti, kind }) {
  const t = song.tracks[ti], name = song.song[si].play[ti] || 'A', role = M.roleOf(t), follows = t.follow && song.chords;
  const see = (o, n, steps) => ({ name: o.name, role: M.ROLES[M.roleOf(o)], mode: 'steps', rate: o.rate, sound: `computer test sound (${o.voice})`,
    patterns: { [n]: { length: o.patterns[n].length, ...(steps ? { steps: o.patterns[n].steps } : {}) } } });
  const task = [kind === 'vary' ? 'Vary the current pattern (shown in the context), keeping its identity.' : `Write new pattern for the track "${t.name}".`,
    `Role: ${M.ROLES[role]}.`, 'Density: medium.', 'Register: auto.',
    role === 'drums' ? 'Style: unconventional rather than stock rock or house: draw on IDM, trip-hop, krautrock, post-rock, footwork, broken beat, Afrobeat or odd meters. Say which in the summary.' : '',
    'Fit with the other tracks shown.'].filter(Boolean).join(' ');
  const context = { bpm: song.bpm, swing: `${song.swing}%`, scale: song.scale ? M.scaleLabel(song.scale) : 'none set: choose a key that suits', timeSignature: song.meter, stepsPerBar: 16,
    track: see(t, name, kind === 'vary'),
    ...(song.chords && role !== 'drums' ? { chords: { progression: song.chords, bars: CH.parseProgression(song.chords).bars.length,
      track: !follows ? 'plays as written' : t.follow === 'fit' ? 'fits to the chords' : 'moves with the chords',
      ...(follows && t.follow === 'move' ? { writeOver: song.scale ? `${M.NOTE_NAMES[CH.referenceRoot(song, song.chords)]}${['minor', 'dorian', 'phrygian'].includes(song.scale.type) ? 'm' : ''}` : '' } : {}) } } : {}),
    otherTracks: song.tracks.flatMap((o, oi) => (oi === ti ? [] : [see(o, song.song[si].play[oi] || 'A', true)])) };
  return { system: 'pattern_prompt.md', pattern: { n: 2, names: [name] },
    prompt: `<request>\n(no description: use the settings below)\n</request>\n\nTask: ${task}\nGive 2 options, each filling pattern ${name}.\n\nContext:\n${JSON.stringify(context)}\n` };
}

if (mode === 'ask') {
  const jobs = TRIALS.flatMap(x => [
    { id: `${x.id}|bandmate`, system: 'bandmate_prompt.md', schema: B.partsSchema(BARS, 16),
      prompt: `${B.taskFor({ kind: x.kind, bars: BARS })} Give 3 parts.\n\nContext:\n${JSON.stringify(B.contextFor(x.song, x))}\n` },
    { id: `${x.id}|now`, ...askTheAi(x) }]);
  fs.writeFileSync(path.join(dir, 'requests.json'), JSON.stringify(jobs, null, 1));
  const p = spawn('python3', [path.join(ROOT, 'tools/bandmateask.py')], { stdio: ['pipe', 'pipe', 'inherit'] });
  let got = '';
  p.stdout.on('data', d => { got += d; });
  p.stdin.end(JSON.stringify(jobs));
  const code = await new Promise(r => p.on('close', r));
  if (code) process.exit(code);
  // Asking for some of them again keeps the other answers.
  const old = path.join(dir, 'answers.json'), before = only && fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')) : {};
  fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify({ ...before, ...JSON.parse(got) }, null, 1));
  process.exit(0);
}

// ---- render ----
const answers = JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8')), jobs = [];
// The song cut to the bars asked about (its chords start there too: these stretches start a round).
// Solo is let go: with another track soloed, the new parts would be silent (the first Badabada 1 clips were).
const cut = (song, si) => { const s = JSON.parse(JSON.stringify(song)), sec = s.song[si]; delete sec.fill; delete sec.clip; delete sec.fit; sec.bars = BARS; s.song = [sec]; s.auto = []; delete s.loop; for (const t of s.tracks) t.solo = false; return M.normalizeSong(s); };
for (const x of TRIALS) {
  const bm = answers[`${x.id}|bandmate`], ask = answers[`${x.id}|now`], versions = [['as it is', cut(x.song, x.si)]];
  const { parts, dropped } = B.cleanParts(x.song, { ...x, answer: bm.out });
  console.log(`\n== ${x.id}: bandmate ${bm.seconds} s, Ask the AI ${ask.seconds} s${bm.error || ask.error ? ` ERRORS ${bm.error || ''} ${ask.error || ''}` : ''}`);
  for (const d of dropped) console.log(`  dropped (${d.why}): ${d.idea}`);
  parts.forEach((p, k) => {
    const s = cut(x.song, x.si), t = s.tracks[x.ti], L = x.to - x.from;
    LP.setLoops(s, 0, x.ti, [{ offset: 0, length: L, notes: p.notes.map(n => ({ pos: n.t, raw: n.t, len: n.len, note: n.note, vel: n.vel })), q: { mode: 'off', grid: 24 } }]);
    t.patterns[s.song[0].play[x.ti]].asPlayed = true;
    s.song[0].bars = BARS;
    versions.push([`bandmate ${k + 1}`, s]);
    console.log(`  bandmate ${k + 1}${p.risky ? ' (risky)' : ''}: ${p.notes.length} notes${p.marks ? `, ${Math.round(p.marks.offChord * 100)}% off the chord on beats, ${Math.round(p.marks.clashes * 100)}% clash` : ''}${p.mended.length ? `, mended: ${p.mended.join('; ')}` : ''}. ${p.idea}`);
  });
  (ask.out?.options || []).forEach((o, k) => {
    const s = cut(x.song, x.si), t = s.tracks[x.ti], name = s.song[0].play[x.ti] ||= 'A', length = t.patterns[name].length;
    const steps = o.patterns[0].steps.map(st => (Array.isArray(st.vels) ? { ...st, nv: Object.fromEntries(st.notes.map((n, i) => [n, st.vels[i]]).filter(([, v]) => v)) } : st));
    t.patterns[name] = M.cleanPattern({ steps }, { length, onlyBelow: length });
    versions.push([`Ask the AI ${k + 1}`, s]);
    console.log(`  Ask the AI ${k + 1}: ${t.patterns[name].steps.length} steps in ${length}. ${o.summary}`);
  });
  for (const [what, s] of versions) if (!M.audible(s, x.ti)) throw new Error(`${x.id}, ${what}: the track the part is for can't be heard`);
  jobs.push({ id: x.id, ti: x.ti, songs: versions.map(v => v[1]) });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const chromePath = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-bandmate-')), port = await freePort(), debug = await freePort();
fs.mkdirSync(path.join(tmp, 'data/ai-designs'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data/ai-designs/.imported'), '');
const server = spawn('python3', ['serve.py'], { cwd: ROOT, env: { ...process.env, MKXL_PORT: String(port), MKXL_DATA: path.join(tmp, 'data') }, stdio: 'ignore' });
let chrome = null;
try {
  for (let k = 0; ; k++) { try { if ((await fetch(`http://localhost:${port}/lab.html`)).ok) break; } catch { /* starting */ } if (k > 100) throw new Error('serve.py did not start'); await sleep(100); }
  chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${debug}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let t = null;
  for (let k = 0; !t; k++) { try { t = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find(p => p.type === 'page'); } catch { /* starting */ } if (k > 100) throw new Error('Chrome did not start'); if (!t) await sleep(100); }
  const ws = new WebSocket(t.webSocketDebuggerUrl), pending = new Map();
  await new Promise(r => { ws.onopen = r; });
  let id = 0;
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable');
  await send('Page.navigate', { url: `http://localhost:${port}/lab.html` }); // a page at the site's root: samples load relative to it
  await sleep(2500);
  const queue = [...jobs];
  await Promise.all([0, 1].map(async () => { for (let job; (job = queue.shift());) {
    const { result: r } = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(${async (songs, ti) => {
      const [{ renderSongAudio }, { encodeWav }] = await Promise.all(['/js/seq/songrender.js', '/js/rec/audio.js'].map(u => import(u)));
      const SR = 44100, gap = SR, clips = [], loud = [], under = [];
      for (const s of songs) { const r = await renderSongAudio(s, { sampleRate: SR, ending: 'loop', target: -16 }); clips.push(r.mix); loud.push(+r.loud.to.toFixed(1));
        // How loud the part is beside everything else: each rendered without the other.
        const only = async keep => { const c = JSON.parse(JSON.stringify(s)); c.tracks.forEach((t, k) => { if (!keep(k)) t.mute = true; }); return (await renderSongAudio(c, { sampleRate: SR, ending: 'loop', target: null })).loud?.from; };
        const [part, rest] = [await only(k => k === ti), await only(k => k !== ti)];
        under.push(Number.isFinite(part) ? +(part - rest).toFixed(1) : 'silent'); }
      const len = clips.reduce((n, c) => n + c[0].length + gap, 0), out = [new Float32Array(len), new Float32Array(len)], starts = [];
      let at = 0;
      for (const c of clips) { starts.push(at / SR); out[0].set(c[0], at); out[1].set(c[1], at); at += c[0].length + gap; }
      const by = new Uint8Array(await new Blob([encodeWav(out, SR)]).arrayBuffer());
      let b = '';
      for (let i = 0; i < by.length; i += 8192) b += String.fromCharCode(...by.subarray(i, i + 8192));
      return { wav: btoa(b), starts, loud, under };
    }})(${JSON.stringify(job.songs)}, ${job.ti})` });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    fs.writeFileSync(path.join(dir, `${job.id}.wav`), Buffer.from(r.result.value.wav, 'base64'));
    console.log(`rendered ${job.id}: starts ${r.result.value.starts.map(s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`).join(' ')}, LUFS ${r.result.value.loud.join(' ')}, the part beside the rest (LU) ${r.result.value.under.join(' ')}`);
  } }));
  ws.close();
} finally {
  chrome?.kill(); server.kill();
  await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
