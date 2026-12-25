// The Sound Lab's Breed bar: Mutate (Subtle / Wild) and Cross with… make about six children of the
// open sound (js/lab/breed.js), each played offline to check it sounds and to level it
// (js/lab/offspring.js). A child opens unsaved like any sound (core/history.js: an untouched child
// isn't kept on the undo stack, an edited one is); Original reopens the sound breeding started from;
// More like this breeds the next generation from the open child. Toward… (docs/sound-match-design.md)
// searches from the open sound for ones that measure closer to the recording in the Compare bar
// (toward.js, nudge.js, match.js): up to six, closest first, each with its match; More like this
// then goes on searching from the open one.
import { mutateSound, crossSounds, SUBTLE, WILD, mutantName, rootName, crossName, bredAbout } from './breed.js';
import { makeOffspring, checkChild, parentLoudness } from './offspring.js';
import { searchToward, TRIES } from './toward.js';
import { playAndMeasure } from './match.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COUNT = 6;

// env: { button, bar, getPatch(), current() → { doc, meta }, isBred(), open(patch), reopen({ doc, meta }),
//        pickMate(anchor, onPick(patch)), withTarget(anchor, cb({ target, note, name })) (compare.js), testNotes(patch), toast(text, kind) }
export function attachBreed(env) {
  const st = { open: false, wild: false, origin: null, parent: null, mate: null, kids: [], sel: -1, busy: false, gen: 0, run: 0, toward: null, tried: 0, best: 0, halt: false };
  const numbers = new Map(); // root name → the last mutant number given
  const nextNumber = name => { const r = rootName(name), n = (numbers.get(r) || 0) + 1; numbers.set(r, n); return n; };

  function render() {
    env.button.classList.toggle('on', st.open);
    env.bar.hidden = !st.open;
    if (!st.open) return;
    const searching = st.busy && st.toward, kid = st.kids[st.sel], from = st.parent?.name;
    env.bar.innerHTML = `
      <b>Breed</b>
      <span class="seg-btn" title="How far children move from their parent"><button data-br="subtle" class="${st.wild ? '' : 'on'}">Subtle</button><button data-br="wild" class="${st.wild ? 'on' : ''}">Wild</button></span>
      <button class="accent small" data-br="mutate"${st.busy ? ' disabled' : ''} title="Six children of ${esc(from || env.getPatch().name)}, each changed at random">Mutate</button>
      <button class="small" data-br="cross"${st.busy ? ' disabled' : ''} title="Six children of this sound and another you choose: one's wiring, both their settings, the other's movement and effects">Cross with…</button>
      ${searching ? '<button class="small" data-br="stop" title="Stop searching and keep the closest so far">Stop</button>'
        : `<button class="small" data-br="toward"${st.busy ? ' disabled' : ''} title="Search from this sound for ones closer to a recording (the one in Compare): changes are tried, played and measured, and the closest kept">Toward…</button>`}
      <span class="br-kids" aria-label="Children">${st.kids.map((k, i) => `<button class="br-kid${i === st.sel ? ' on' : ''}" data-kid="${i}" title="${esc(`${k.patch.name}: ${k.notes.join(' ')}`)}">${i + 1}${k.match != null ? ` <small>${k.match}%</small>` : ''}</button>`).join('')}${searching ? `<span class="hint">${st.tried < TRIES && !st.halt ? `Tried ${st.tried} of ${TRIES}, closest ${st.best}%` : 'Checking the closest…'}</span>` : st.busy ? Array.from({ length: COUNT - st.kids.length }, () => '<span class="br-kid wait">…</span>').join('') : ''}</span>
      ${st.origin ? `<button class="ghost small" data-br="original" title="Back to ${esc(st.origin.name)}">Original</button>` : ''}
      ${kid ? `<button class="ghost small" data-br="more"${st.busy ? ' disabled' : ''} title="${st.toward ? `Go on searching from ${esc(kid.patch.name)}` : `Six children of ${esc(kid.patch.name)}`}">More like this</button>` : ''}
      <span class="br-from hint">${st.parent ? `${st.gen > 1 ? `Generation ${st.gen}, ` : ''}from ${esc(st.parent.name)}${st.mate ? ` × ${esc(st.mate.name)}` : ''}${st.toward ? `${st.toward.from != null ? ` (${st.toward.from}%)` : ''} toward ${esc(st.toward.name)}` : ''}` : ''}</span>
      <span class="spacer"></span><button class="ghost small" data-br="close" title="Close">✕</button>
      <p class="hint tip br-tip">Each child is the open sound changed at random, or mixed with a second sound. Click one to hear it as you play; More like this breeds from it, Original goes back. Toward… looks for sounds closer to a recording. Children aren't saved until you Save one.</p>`;
  }

  // The sound children come from: the open one, unless it is this breeding's parent or one of its
  // children (then the parent stays, and Mutate makes new brothers and sisters).
  function startFrom() {
    if (st.origin && env.isBred()) return;
    const cur = env.current(), p = env.getPatch();
    st.origin = { ...cur, name: p.name };
    st.parent = { patch: JSON.parse(JSON.stringify(p)), name: p.name };
    st.gen = 1;
    st.kids = []; st.sel = -1;
  }

  async function breed(kind) {
    const run = ++st.run, seed0 = Math.floor(Math.random() * 1e9), amount = st.wild ? WILD : SUBTLE;
    const parent = st.parent.patch, mate = kind === 'cross' ? st.mate.patch : null;
    Object.assign(st, { kids: [], sel: -1, busy: true, toward: null });
    if (kind !== 'cross') st.mate = null;
    render();
    const make = (k, a) => {
      const seed = `${seed0}:${k}:${a}`;
      if (!mate) {
        const r = mutateSound(parent, { amount, seed });
        return { patch: { ...r.patch, name: mutantName(parent.name, 0), about: bredAbout([parent.name], r.notes) }, notes: r.notes };
      }
      // Four with this sound's wiring, two with the other's; each nudged a little afterwards.
      const flip = k >= 4, [a1, b1] = flip ? [mate, parent] : [parent, mate];
      const x = crossSounds(a1, b1, { seed, mix: 0.35 + 0.3 * ((k % 4) / 3) });
      const m = mutateSound(x.patch, { amount: st.wild ? 0.3 : 0.08, seed: `${seed}:m` });
      const notes = [...x.notes, ...m.notes];
      return { patch: { ...m.patch, name: x.patch.name, about: bredAbout([a1.name, b1.name], notes) }, notes };
    };
    await makeOffspring({ count: COUNT, make, testNotes: env.testNotes, parent, stop: () => run !== st.run,
      onChild(child) {
        const pre = child.patch.name.split(' × ');
        child.patch.name = mate ? crossName(pre[0], pre[1], nextNumber(child.patch.name)) : mutantName(parent.name, nextNumber(parent.name));
        st.kids.push(child);
        render();
      } });
    if (run !== st.run) return;
    st.busy = false;
    if (!st.kids.length) env.toast('No child made a sound this time; try again, or Subtle.', 'err');
    render();
  }

  // Searches from the parent for sounds closer to the recording. One render isn't a measurement
  // (Drift, noise): the closest are played twice more and ordered by the average.
  async function breedToward({ target, note, name }) {
    const run = ++st.run, parent = st.parent.patch, gone = () => run !== st.run;
    Object.assign(st, { kids: [], sel: -1, busy: true, mate: null, toward: { target, note, name, from: null }, tried: 0, best: 0, halt: false });
    render();
    const score = async p => { try { const m = await playAndMeasure(p, { target, note }); return m.silent ? null : m; } catch { return null; } };
    const again = async (p, first) => { const s = [first, (await score(p))?.match, (await score(p))?.match].filter(v => v != null); return Math.round(s.reduce((a, b) => a + b, 0) / s.length); };
    const { parent: was, found } = await searchToward({ patch: parent, target, score, wild: st.wild, seed: Math.floor(Math.random() * 1e9),
      stop: () => gone() || st.halt, onTry(k, best) { if (gone()) return; st.tried = k; st.best = best; render(); } });
    if (gone()) return;
    st.halt = true; // from here on it's checking
    render();
    if (!was) { Object.assign(st, { busy: false, toward: null }); env.toast('This sound makes no sound at the recording\'s note, so there is nothing to start from.', 'err'); render(); return; }
    const from = await again(parent, was.match), kids = [], ref = await parentLoudness(parent, env.testNotes(parent));
    for (const f of found) {
      if (gone()) return;
      if (kids.length === COUNT) break;
      const match = await again(f.patch, f.match);
      if (match <= from) continue;
      const r = await checkChild(f.patch, env.testNotes(f.patch), { ref });
      if (r.ok) kids.push({ patch: r.patch, notes: f.notes, match });
    }
    if (gone()) return;
    kids.sort((a, b) => b.match - a.match);
    for (const k of kids) k.patch = { ...k.patch, name: mutantName(parent.name, nextNumber(parent.name)), about: bredAbout([parent.name], [`Bred toward the recording "${name}".`, ...k.notes]) };
    st.toward.from = from;
    st.kids = kids;
    st.busy = false;
    if (!kids.length) env.toast(`Nothing closer than ${from}% this time: try again, or Wild, or start from another sound.`);
    render();
  }

  function openKid(i) {
    const k = st.kids[i];
    if (!k) return;
    st.sel = i;
    env.open(JSON.parse(JSON.stringify(k.patch)));
    render();
  }

  env.bar.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.br;
    if (b.dataset.kid != null) openKid(+b.dataset.kid);
    else if (a === 'subtle' || a === 'wild') { st.wild = a === 'wild'; render(); }
    else if (a === 'mutate') { startFrom(); breed('mutate'); }
    else if (a === 'cross') {
      env.pickMate(b, patch => { startFrom(); st.mate = { patch, name: patch.name }; breed('cross'); });
    } else if (a === 'toward') env.withTarget(b, t => { startFrom(); breedToward(t); });
    else if (a === 'stop') { st.halt = true; render(); }
    else if (a === 'more') {
      const p = env.getPatch();
      st.parent = { patch: JSON.parse(JSON.stringify(p)), name: p.name };
      st.gen++;
      if (st.toward) env.withTarget(b, breedToward); else breed('mutate');
    } else if (a === 'original') {
      st.run++; st.busy = false; st.toward = null; st.sel = -1;
      st.parent = { patch: JSON.parse(st.origin.doc), name: st.origin.name };
      st.gen = 1;
      env.reopen(st.origin);
      render();
    }
    else if (a === 'close') toggle(false);
  });
  function toggle(on = !st.open) {
    st.open = on;
    if (!on && st.busy && st.toward) { st.run++; st.busy = false; } // a search nobody sees stops
    render();
  }
  env.button.addEventListener('click', () => toggle());
  return { toggle, render };
}
