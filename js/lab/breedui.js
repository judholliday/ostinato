// The Sound Lab's Breed bar: Mutate (Subtle / Wild) and Cross with… make about six children of the
// open sound (js/lab/breed.js), each played offline to check it sounds and to level it
// (js/lab/offspring.js). A child opens unsaved like any sound (core/history.js: an untouched child
// isn't kept on the undo stack, an edited one is); Original reopens the sound breeding started from;
// More like this breeds the next generation from the open child.
import { mutateSound, crossSounds, SUBTLE, WILD, mutantName, rootName, crossName, bredAbout } from './breed.js';
import { makeOffspring } from './offspring.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COUNT = 6;

// env: { button, bar, getPatch(), current() → { doc, meta }, isBred(), open(patch), reopen({ doc, meta }),
//        pickMate(anchor, onPick(patch)), testNotes(patch), toast(text, kind) }
export function attachBreed(env) {
  const st = { open: false, wild: false, origin: null, parent: null, mate: null, kids: [], sel: -1, busy: false, gen: 0, run: 0 };
  const numbers = new Map(); // root name → the last mutant number given
  const nextNumber = name => { const r = rootName(name), n = (numbers.get(r) || 0) + 1; numbers.set(r, n); return n; };

  function render() {
    env.button.classList.toggle('on', st.open);
    env.bar.hidden = !st.open;
    if (!st.open) return;
    const kid = st.kids[st.sel], from = st.parent?.name;
    env.bar.innerHTML = `
      <b>Breed</b>
      <span class="seg-btn" title="How far children move from their parent"><button data-br="subtle" class="${st.wild ? '' : 'on'}">Subtle</button><button data-br="wild" class="${st.wild ? 'on' : ''}">Wild</button></span>
      <button class="accent small" data-br="mutate"${st.busy ? ' disabled' : ''} title="Six children of ${esc(from || env.getPatch().name)}, each changed at random">Mutate</button>
      <button class="small" data-br="cross"${st.busy ? ' disabled' : ''} title="Six children of this sound and another you choose: one's wiring, both their settings, the other's movement and effects">Cross with…</button>
      <span class="br-kids" aria-label="Children">${st.kids.map((k, i) => `<button class="br-kid${i === st.sel ? ' on' : ''}" data-kid="${i}" title="${esc(`${k.patch.name}: ${k.notes.join(' ')}`)}">${i + 1}</button>`).join('')}${st.busy ? Array.from({ length: COUNT - st.kids.length }, () => '<span class="br-kid wait">…</span>').join('') : ''}</span>
      ${st.origin ? `<button class="ghost small" data-br="original" title="Back to ${esc(st.origin.name)}">Original</button>` : ''}
      ${kid ? `<button class="ghost small" data-br="more"${st.busy ? ' disabled' : ''} title="Six children of ${esc(kid.patch.name)}">More like this</button>` : ''}
      <span class="br-from hint">${st.parent ? `${st.gen > 1 ? `Generation ${st.gen}, ` : ''}from ${esc(st.parent.name)}${st.mate ? ` × ${esc(st.mate.name)}` : ''}` : ''}</span>
      <span class="spacer"></span><button class="ghost small" data-br="close" title="Close">✕</button>
      <p class="hint tip br-tip">Each child is the open sound changed at random, or mixed with a second sound. Click one to hear it as you play; More like this breeds from it, Original goes back. Children aren't saved until you Save one.</p>`;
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
    Object.assign(st, { kids: [], sel: -1, busy: true });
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
    } else if (a === 'more') {
      const p = env.getPatch();
      st.parent = { patch: JSON.parse(JSON.stringify(p)), name: p.name };
      st.gen++;
      breed('mutate');
    } else if (a === 'original') {
      st.run++; st.busy = false; st.sel = -1;
      st.parent = { patch: JSON.parse(st.origin.doc), name: st.origin.name };
      st.gen = 1;
      env.reopen(st.origin);
      render();
    }
    else if (a === 'close') toggle(false);
  });
  function toggle(on = !st.open) { st.open = on; render(); }
  env.button.addEventListener('click', () => toggle());
  return { toggle, render };
}
