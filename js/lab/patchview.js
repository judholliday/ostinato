// The Lab's patch diagram: modules as boxes, audio as solid cables flowing left to right into the
// output, modulation as dashed cables from envelopes, LFOs, velocity and the mod wheel below.
// Every box shows where it connects:
//   ● on the right    its audio output              ● on top     its modulation output (env, LFO)
//   ● on the left     its audio input (FM in, on an FM operator)
//   ● along the bottom the settings that can be modulated, labelled; the ringed one is where a
//                      modulation dropped on the box goes
// and a ⏻ that bypasses it. Laid out automatically (nothing about positions is saved). Returns
// SVG text; the page (ui.js) handles clicks and drags through the data- attributes.
import { MODULES, SOURCES, defaultTarget, formatAmount, paramOf, stepCurve, syncBeats } from './patch.js';

export const BOX_W = 140, BOX_H = 84;
// The trace area inside a box: the live waveform of a module's output (drawn by the page), or the
// shape of an envelope or LFO.
export const WAVE = { x: 10, y: 39, w: BOX_W - 20, h: 26 };
const COL_W = BOX_W + 72, ROW_H = BOX_H + 34, PAD = 20;
const SHORT = { resonance: 'res', keytrack: 'key', position: 'pos', density: 'dens', feedback: 'fdbk' };

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function layout(patch) {
  const byId = new Map(patch.modules.map(m => [m.id, m]));
  const isAudio = m => !MODULES[m.type].modOut && (MODULES[m.type].audioOut || MODULES[m.type].audioIn); // a Follower sits with the modulators
  // Columns from the right: how many audio steps a module is from the output (the longest way).
  const dist = new Map([['out', 0]]);
  const far = (id, seen = new Set()) => {
    if (dist.has(id)) return dist.get(id);
    if (seen.has(id)) return -1;
    seen.add(id);
    let best = -1;
    for (const c of patch.audio) if (c.from === id) { const d = far(c.to, seen); if (d >= 0) best = Math.max(best, d + 1); }
    dist.set(id, best);
    return best;
  };
  const audio = patch.modules.filter(isAudio);
  audio.forEach(m => far(m.id));
  const maxD = Math.max(1, ...audio.map(m => dist.get(m.id)));
  const pos = new Map(), colRows = new Map();
  const place = (id, col) => {
    const row = colRows.get(col) || 0;
    colRows.set(col, row + 1);
    pos.set(id, { x: PAD + col * COL_W, y: PAD + row * ROW_H });
  };
  for (const m of audio) place(m.id, dist.get(m.id) < 0 ? 0 : maxD - dist.get(m.id)); // unconnected ones on the left
  place('out', maxD);
  const rows = Math.max(...colRows.values());
  // Modulation sources in a band underneath, in the order they appear.
  const sources = [...patch.modules.filter(m => MODULES[m.type].modOut).map(m => m.id),
    ...Object.keys(SOURCES).filter(s => patch.mod.some(c => c.from === s))];
  const modY = PAD + rows * ROW_H + 30;
  sources.forEach((id, k) => pos.set(id, { x: PAD + k * (BOX_W + 20), y: modY }));
  const width = Math.max(PAD * 2 + (maxD + 1) * COL_W - 72, PAD * 2 + sources.length * (BOX_W + 20));
  const height = sources.length ? modY + BOX_H + PAD + 40 : PAD + rows * ROW_H + PAD;
  // Where each modulation target's dot is.
  const dots = new Map();
  for (const m of patch.modules) {
    const p = pos.get(m.id), keys = Object.keys(MODULES[m.type].targets);
    if (p) keys.forEach((k, i) => dots.set(`${m.id}.${k}`, { x: p.x + BOX_W * (i + 1) / (keys.length + 1), y: p.y + BOX_H }));
  }
  return { pos, width, height, byId, dots, sources: new Set(sources) };
}

// The shape of an envelope (attack, decay, sustain, release; times on a squashed scale so short
// and long ones both show) or two cycles of an LFO, as a path in the trace area.
export function shapePath(m) {
  const { x, y, w, h } = WAVE, p = m.params, pts = [];
  if (m.type === 'env') {
    const len = t => Math.log10(1 + t * 40);
    const a = len(p.attack), d = len(p.decay), r = len(p.release), hold = (a + d + r) * 0.35 + 0.2, k = w / (a + d + hold + r);
    let t = x;
    const Y = v => y + h - v * h;
    pts.push([t, Y(0)], [t += a * k, Y(1)], [t += d * k, Y(p.sustain)], [t += hold * k, Y(p.sustain)], [t + r * k, Y(0)]);
  } else if (m.type === 'genv') {
    const len = t => Math.log10(1 + t * 40), a = len(p.attack), d = len(p.decay) * 1.6, k = w / (a + d);
    const Y = v => y + h - v * p.depth * h;
    pts.push([x, Y(0)], [x + a * k, Y(1)]);
    for (let i = 1; i <= 24; i++) pts.push([x + (a + d * i / 24) * k, Y(Math.exp(-4 * i / 24))]);
  } else if (m.type === 'lfo' || m.type === 'glfo') {
    const steps = [0.3, -0.8, 0.9, -0.2, 0.6, -0.5, 0.1, -0.9];
    const wave = ph => ({ sine: Math.sin(2 * Math.PI * ph), triangle: 1 - 4 * Math.abs(((ph + 0.25) % 1) - 0.5), square: ph % 1 < 0.5 ? 1 : -1,
      saw: 1 - 2 * (ph % 1), random: steps[Math.floor(ph * 4) % steps.length] }[p.wave] ?? 0);
    for (let i = 0; i <= 120; i++) {
      const ph = i / 60, fade = p.delay > 0 ? Math.min(1, ph / Math.min(2, p.delay * 2)) : 1;
      pts.push([x + (i / 120) * w, y + h / 2 - wave(ph + (p.phase || 0)) * fade * p.depth * (h / 2)]);
    }
  } else if (m.type === 'chaos' || m.type === 'gchaos') {
    // A stretch of the attractor's path (the same one each time, from a fixed start).
    let a = 1, b = 1, c = 20;
    const r = 24 + 22 * p.wild, dt = 0.004 * Math.max(0.3, Math.min(3, Math.sqrt(p.rate)));
    for (let i = 0; i < 400; i++) { const da = 10 * (b - a), db = a * (r - c) - b, dc = a * b - 8 / 3 * c; a += da * 0.01; b += db * 0.01; c += dc * 0.01; }
    for (let i = 0; i <= 160; i++) {
      for (let k = 0; k < 8; k++) { const da = 10 * (b - a), db = a * (r - c) - b, dc = a * b - 8 / 3 * c; a += da * dt; b += db * dt; c += dc * dt; }
      const v = Math.max(-1, Math.min(1, p.output === 'height' ? (c - 25) / 15 : a / 18));
      pts.push([x + (i / 160) * w, y + h / 2 - v * p.depth * (h / 2)]);
    }
  } else if (m.type === 'sh' || m.type === 'gsh') {
    // Held steps (a fixed set of 'random' values), each sliding in over its Glide.
    const steps = [0.2, -0.7, 0.85, -0.15, 0.5, -0.9, 0.35, 0.7, -0.4], n = p.clock === 'each note' ? 3 : 8;
    const g = p.clock === 'each note' ? 0 : Math.min(1, p.glide * (syncBeats(p.sync) ? 2 / syncBeats(p.sync) : p.rate)); // a step's share of Glide, at 120 bpm
    for (let k = 0; k < n; k++) {
      const x0 = x + (k / n) * w, x1 = x + ((k + 1) / n) * w, Y = v => y + h / 2 - v * p.depth * (h / 2);
      const a = k ? steps[k - 1] : steps[0], b = steps[k];
      if (k) pts.push([x0, Y(a)]);
      pts.push([x0 + g * (x1 - x0), Y(b)], [x1, Y(b)]);
    }
  } else if (m.type === 'slew' || m.type === 'gslew') {
    // What it makes of a jump up and back down (times on a squashed scale, as the envelope's).
    const len = t => Math.log10(1 + t * 40), r = len(p.rise), f = len(p.fall), hold = Math.max(r, f) * 1.2 + 0.2, k = w / (0.15 + r + hold + f);
    const Y = v => y + h - (v * p.depth * 0.9 + 0.05) * h, lin = p.shape === 'linear', ease = u => (lin ? u : (1 - Math.exp(-3 * u)) / (1 - Math.exp(-3)));
    pts.push([x, Y(0)], [x + 0.15 * k, Y(0)]);
    for (let i = 1; i <= 20; i++) pts.push([x + (0.15 + r * i / 20) * k, Y(ease(i / 20))]);
    pts.push([x + (0.15 + r + hold) * k, Y(1)]);
    for (let i = 1; i <= 20; i++) pts.push([x + (0.15 + r + hold + f * i / 20) * k, Y(1 - ease(i / 20))]);
  } else if (['follow', 'gfollow', 'driver', 'gdriver'].includes(m.type)) {
    // What it might make of four hits (loudness, gate) or a short phrase (pitch), with its times.
    if (p.output === 'pitch') {
      const notes = [0, 0.4, 0.25, 0.7, 0.1, 0.55], tau = Math.min(0.5, p.smooth * 2);
      let v = notes[0];
      for (let i = 0; i <= 120; i++) { const to = notes[Math.floor(i / 20.01)]; v = to + (v - to) * Math.exp(-1 / (tau * 40 + 0.01)); pts.push([x + (i / 120) * w, y + h / 2 - (v * 2 - 0.7) * p.depth * (h / 2)]); }
    } else {
      const k = 1 / 120, up = Math.exp(-2.3 * k / Math.max(0.002, p.attack)), down = Math.exp(-2.3 * k / Math.max(0.002, p.release));
      let v = 0;
      for (let i = 0; i <= 120; i++) {
        const hit = i % 30 < (p.output === 'gate' ? 10 : 2) ? (p.output === 'gate' ? 1 : Math.min(1, 0.45 * p.gain)) : 0;
        v = hit + (v - hit) * (hit > v ? up : down);
        pts.push([x + (i / 120) * w, y + h - v * p.depth * h]);
      }
    }
  } else if (m.type === 'seq' || m.type === 'gseq') {
    // One cycle of the steps.
    const c = stepCurve(p, 16);
    for (let i = 0; i < c.length; i++) pts.push([x + (i / (c.length - 1)) * w, y + h / 2 - c[i] * p.depth * (h / 2)]);
  } else return '';
  return pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
}

// Selected: { kind: 'audio' | 'mod', from, to } or null.
// The modules you can hear: those with an audio path to the Output, and modulators that move a
// setting of one of those (or of another such modulator).
export function heardModules(patch) {
  const heard = new Set(), reaches = new Map();
  const toOut = (id, seen = new Set()) => {
    if (reaches.has(id)) return reaches.get(id);
    if (seen.has(id)) return false;
    seen.add(id);
    const r = patch.audio.some(c => c.from === id && (c.to === 'out' || toOut(c.to, seen)));
    reaches.set(id, r);
    return r;
  };
  for (const m of patch.modules) if (toOut(m.id)) heard.add(m.id);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of patch.mod) if (!heard.has(c.from) && heard.has(c.to.split('.')[0])) { heard.add(c.from); grew = true; }
    // What feeds a module that is only heard through its modulation (an oscillator moving a cutoff).
    for (const c of patch.audio) if (!heard.has(c.from) && heard.has(c.to)) { heard.add(c.from); grew = true; }
  }
  return heard;
}

export function patchSVG(patch, { selected = null } = {}) {
  const { pos, width, height, byId, dots, sources } = layout(patch);
  const label = id => (id === 'out' ? 'Output' : SOURCES[id]?.label || MODULES[byId.get(id)?.type]?.label || id);
  const cables = [];
  for (const c of patch.audio) {
    const a = pos.get(c.from), b = pos.get(c.to);
    if (!a || !b) continue;
    const x1 = a.x + BOX_W, y1 = a.y + BOX_H / 2, x2 = b.x, y2 = b.y + BOX_H / 2, dx = Math.max(30, (x2 - x1) / 2);
    const fm = byId.get(c.to)?.type === 'fmop', off = byId.get(c.from)?.off;
    const sel = selected?.kind === 'audio' && selected.from === c.from && selected.to === c.to;
    const d = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
    cables.push(`<g class="cable audio${fm ? ' fm' : ''}${sel ? ' sel' : ''}${off ? ' off' : ''}" data-kind="audio" data-from="${c.from}" data-to="${c.to}">
      <path class="hit" d="${d}"/><path class="line" d="${d}"/>${fm ? `<text x="${x2 - 22}" y="${y2 - 6}" class="clabel">FM</text>` : ''}</g>`);
  }
  const perDot = new Map(); // how many labels are already under a dot
  patch.mod.forEach(c => {
    const [tid, key] = c.to.split('.'), a = pos.get(c.from), t = dots.get(c.to);
    if (!a || !t) return;
    const sel = selected?.kind === 'mod' && selected.from === c.from && selected.to === c.to;
    let d;
    if (sources.has(tid) && pos.get(tid).y === a.y) {
      // Between two boxes in the bottom row (the mod wheel opening an LFO): an arc underneath.
      const x1 = a.x + BOX_W / 2, y = a.y + BOX_H;
      d = `M${x1},${y} C${x1},${y + 40} ${t.x},${y + 40} ${t.x},${t.y}`;
    } else {
      const x1 = a.x + BOX_W / 2, y1 = a.y;
      d = `M${x1},${y1} C${x1},${y1 - 50} ${t.x},${t.y + 50} ${t.x},${t.y}`;
    }
    const n = perDot.get(c.to) || 0;
    perDot.set(c.to, n + 1);
    const off = byId.get(c.from)?.off || byId.get(tid)?.off;
    cables.push(`<g class="cable mod${sel ? ' sel' : ''}${c.amount === 0 || off ? ' off' : ''}" data-kind="mod" data-from="${c.from}" data-to="${c.to}">
      <path class="hit" d="${d}"/><path class="line" d="${d}"/>
      <text x="${t.x + 6}" y="${t.y + 14 + n * 11}" class="clabel amt">${esc(formatAmount(byId.get(tid).type, key, c.amount))}</text></g>`);
  });
  const heard = heardModules(patch);
  const boxes = [...pos].map(([id, p]) => {
    const m = byId.get(id), spec = m && MODULES[m.type];
    const kind = id === 'out' ? 'out' : SOURCES[id] || spec?.modOut ? 'src' : spec.scope === 'global' ? 'fx' : 'voice';
    const parts = [`<rect width="${BOX_W}" height="${BOX_H}" rx="8"/>`,
      `<text x="10" y="19" class="bname">${esc(label(id))}</text>`];
    // The trace area: a live waveform for anything that makes or passes sound, a shape for env/LFO.
    if (id === 'out' || spec?.audioOut) {
      parts.push(`<line class="wave-zero" x1="${WAVE.x}" x2="${WAVE.x + WAVE.w}" y1="${WAVE.y + WAVE.h / 2}" y2="${WAVE.y + WAVE.h / 2}"/><path class="wave" data-wave="${id}" d=""/>`);
    } else if (m && spec.modOut) parts.push(`<path class="shape" d="${shapePath(m)}"/>`);
    const deaf = m && !heard.has(id);
    if (m) {
      parts.push(deaf ? `<text x="10" y="33" class="bid">${esc(id)} <tspan class="unheard-t">· not heard</tspan><title>Not heard: nothing connects it${spec.modOut ? ' to a module you can hear' : ' to the Output'}</title></text>`
        : `<text x="10" y="33" class="bid">${esc(id)}</text>`);
      parts.push(`<g class="power${m.off ? ' is-off' : ''}" data-power="${id}"><circle cx="${BOX_W - 14}" cy="14" r="9"/><text x="${BOX_W - 14}" y="18" text-anchor="middle">⏻</text>
        <title>${m.off ? 'Bypassed: click to switch it back on' : 'Click to bypass (switch off without deleting)'}</title></g>`);
    }
    // Audio in (left), audio out (right), modulation out (top).
    if (id === 'out' || spec?.audioIn) {
      const what = id === 'out' ? 'Output' : m.type === 'fmop' ? 'FM in: audio sent here bends this operator\'s pitch' : spec.modOut ? 'Audio in: the sound it follows' : 'Audio in';
      const from = patch.audio.filter(c => c.to === id).map(c => c.from);
      parts.push(`<circle class="in-port" data-in="${id}" cx="0" cy="${BOX_H / 2}" r="6"><title>${esc(what)}${from.length ? `\n← ${from.join(', ')}` : ''}</title></circle>`);
    }
    if (spec?.audioOut) parts.push(`<circle class="port audio" data-port="${id}" cx="${BOX_W}" cy="${BOX_H / 2}" r="6"><title>Audio out: drag to a module's audio in</title></circle>`);
    if (kind === 'src') parts.push(`<circle class="port mod" data-port="${id}" cx="${BOX_W / 2}" cy="0" r="6"><title>Modulation out: drag to a setting (a dot along a module's bottom)</title></circle>`);
    // Modulatable settings along the bottom.
    if (m) {
      const keys = Object.keys(spec.targets), def = defaultTarget(m.type);
      keys.forEach((k, i) => {
        const x = BOX_W * (i + 1) / (keys.length + 1), to = `${id}.${k}`;
        const ins = patch.mod.filter(c => c.to === to).map(c => `\n← ${c.from}: ${formatAmount(m.type, k, c.amount)}`).join('');
        const name = paramOf(m.type, k)?.label || k;
        // Many settings: labels take turns between two rows, so neighbours don't run into each other.
        parts.push(`<text x="${x}" y="${BOX_H - (keys.length > 4 && i % 2 ? 17 : 7)}" class="tlabel" text-anchor="middle">${esc(SHORT[k] || k)}</text>
          <circle class="tdot${k === def ? ' default' : ''}${ins ? ' used' : ''}" data-target="${to}" cx="${x}" cy="${BOX_H}" r="5">
          <title>${esc(name)}${k === def ? ' (where modulation dropped on this module goes)' : ''}${ins || '\nnothing connected: drag an envelope, LFO, velocity or the wheel here'}</title></circle>`);
      });
    }
    const picked = selected?.kind === 'module' && selected.id === id;
    return `<g class="box ${kind}${m?.off ? ' is-off' : ''}${deaf ? ' unheard' : ''}${picked ? ' is-selected' : ''}" data-box="${id}" transform="translate(${p.x},${p.y})">${parts.join('')}</g>`;
  }).join('');
  return `<svg class="patch-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Patch diagram">
    <g class="cables">${cables.join('')}</g>${boxes}<path class="drag-line" d=""/></svg>`;
}
