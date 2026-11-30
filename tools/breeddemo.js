// Demos of sound breeding (js/lab/breed.js) without the Sound Lab, for listening away from the Mac:
// tools/breeddemo.html on a test server (MKXL_DATA=test-data), then in its console or the preview's
// JavaScript tool:
//   const D = await import('/tools/breeddemo.js?' + Date.now());
//   await D.lineage('P5 Sync I', { seed: 1 })        // parent, 4 subtle and 4 wild children, 2 of a wild child's
//   await D.cross('Grand Piano', 'Beat Shredder', { seed: 1 })   // both parents and 4 children
// Each file is saved as a recording (POST api/audio, so into test-data/audio/) and listed with what
// changed: the lines of a README. Children are checked and levelled as in the Lab (js/lab/offspring.js).
import { FACTORY } from '../js/lab/sounds.js';
import { normalizePatch } from '../js/lab/patch.js';
import { mutateSound, crossSounds, SUBTLE, WILD, mutantName, crossName, bredAbout } from '../js/lab/breed.js';
import { makeOffspring, renderPatch, checkChild, RATE } from '../js/lab/offspring.js';
import { encodeWav } from '../js/rec/audio.js';

// A chord, a short melody and its tail; drums get a two-bar beat.
const PITCHED = [[48, 90, 0.05, 1.2], [55, 90, 0.05, 1.2], [64, 90, 0.05, 1.2], [60, 110, 1.5, 0.3], [63, 80, 1.85, 0.3], [67, 100, 2.2, 0.3], [70, 90, 2.55, 0.3], [72, 120, 2.9, 0.9]];
const BASS = PITCHED.map(([n, v, t, d]) => [n - 24, v, t, d]);
const DRUMS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].flatMap((t, k) => [[[36, 38, 36, 38][k % 4], 115, t * 0.6 + 0.05, 0.1], [42, 70 + 20 * (k % 2), t * 0.6 + 0.35, 0.08]]);
export const phraseOf = p => (p.type === 'Drums' ? DRUMS : p.type === 'Bass' ? BASS : PITCHED);
const SECS = 7;

const slug = s => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
// A parent at the loudness children are brought to, so they can be compared fairly.
const get = async name => { const p = FACTORY.find(x => x.name === name); if (!p) throw new Error(`no factory sound ${name}`); const n = normalizePatch(p).patch, r = await checkChild(n, phraseOf(n)); return r.ok ? r.patch : n; };

async function save(file, patch) {
  const [L, R] = await renderPatch(patch, phraseOf(patch), SECS);
  let pk = 0;
  for (const x of [L, R]) for (const v of x) pk = Math.max(pk, Math.abs(v));
  const g = pk > 0.98 ? 0.98 / pk : 1; // the Lab's output limiter isn't here: never clip
  if (g < 1) for (const x of [L, R]) for (let i = 0; i < x.length; i++) x[i] *= g;
  const r = await fetch(`api/audio?name=${encodeURIComponent(file.replace(/\.wav$/, ""))}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav([L, R], RATE) });
  if (!r.ok) throw new Error(`saving ${file}: ${r.status}`);
  return { file, peak: Math.round(20 * Math.log10(pk + 1e-9) * 10) / 10 };
}

async function kids(make, count, parent) {
  return makeOffspring({ count, make, testNotes: phraseOf, parent });
}

// One sound: its 4 subtle and 4 wild children, then 2 subtle children of the first wild child.
export async function lineage(name, { seed = 1, prefix = '' } = {}) {
  const parent = await get(name), lines = [], base = `${prefix}${slug(name)}`;
  lines.push({ ...(await save(`${base} 0 parent.wav`, parent)), what: `"${name}" as it is.` });
  let n = 0;
  for (const [label, amount] of [['subtle', SUBTLE], ['wild', WILD]]) {
    const made = await kids((k, a) => { const r = mutateSound(parent, { amount, seed: `${seed}:${label}:${k}:${a}` }); return { patch: { ...r.patch, name: mutantName(name, ++n) }, notes: r.notes }; }, 4, parent);
    for (const [i, c] of made.entries()) lines.push({ ...(await save(`${base} ${label} ${i + 1}.wav`, c.patch)), what: `${label} mutant of "${name}": ${c.notes.join(' ')}`, patch: c.patch });
    if (label === 'wild' && made[0]) {
      const p2 = made[0].patch;
      const gen2 = await kids((k, a) => { const r = mutateSound(p2, { amount: SUBTLE, seed: `${seed}:gen2:${k}:${a}` }); return { patch: { ...r.patch, name: mutantName(name, ++n) }, notes: r.notes }; }, 2, p2);
      for (const [i, c] of gen2.entries()) lines.push({ ...(await save(`${base} wild 1 then subtle ${i + 1}.wav`, c.patch)), what: `subtle mutant of wild 1 (generation 2): ${c.notes.join(' ')}` });
    }
  }
  return lines;
}

// Two sounds: both as they are, then 4 children (3 wired like A, 1 like B), each nudged a little, as Breed's Cross does.
export async function cross(a, b, { seed = 1, prefix = '' } = {}) {
  const A = await get(a), B = await get(b), base = `${prefix}${slug(a)} x ${slug(b)}`, lines = [];
  lines.push({ ...(await save(`${base} 0 A ${slug(a)}.wav`, A)), what: `Parent A, "${a}" as it is.` });
  lines.push({ ...(await save(`${base} 0 B ${slug(b)}.wav`, B)), what: `Parent B, "${b}" as it is.` });
  const made = await kids((k, at) => {
    const s = `${seed}:${k}:${at}`, flip = k === 3, [p, q] = flip ? [B, A] : [A, B];
    const x = crossSounds(p, q, { seed: s, mix: 0.35 + 0.15 * k });
    const m = mutateSound(x.patch, { amount: 0.08, seed: `${s}:m` });
    const notes = [...x.notes, ...m.notes];
    return { patch: { ...m.patch, name: crossName(p.name, q.name, k + 1), about: bredAbout([p.name, q.name], notes) }, notes, flip };
  }, 4, A);
  for (const [i, c] of made.entries()) lines.push({ ...(await save(`${base} child ${i + 1}.wav`, c.patch)), what: `wired like "${c.flip ? b : a}": ${c.notes.join(' ')}` });
  return lines;
}
