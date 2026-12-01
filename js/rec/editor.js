// Capture's take editor: a take or a saved clip on a timeline (a piano roll with bars and
// beats). Select a stretch (snapped to bars, beats or 16ths) and loop it on the sound it was played
// with or another one, pick and delete stray notes, then save it as a clip or put it into a
// sequencer track. The sequencer does the playing (audition-take); this page makes no sound.
//
// A clip (data/clips/<name>.json):
//   { format: 'mkxl-clip', version: 1, name, bpm, meter, length, notes: [{ pos, len, note, vel }],
//     sound, source: { take }, created, modified }
// pos/len in ticks (96 a beat) from the clip's start; sound as in core/sounding.js (or null).
import * as C from '../seq/capture.js';
import { TICKS_PER_BEAT, PATTERNS, MAX_PATTERNS, RATES, ROLES, METERS, barTicks, meterParts, normalizeSong, patternNames } from '../seq/model.js';
import { putClip, songWithClip, soundFits, outKind, guessClipRole, roleName, backingSlice, backingTracks, backingToPlay, songFromBacking, trackSound } from '../seq/putclip.js';
import { DEVICES } from '../core/devices.js';
import { writeMidi } from '../seq/midifile.js';
import { storage, placeOf } from '../core/storage.js';
import { openSoundPicker, closeSoundPicker } from '../core/soundpicker.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
// What selections snap to; a bar and a beat are the open take's (a beat is an eighth in x/8).
const SNAPS = { bar: () => barLen(), beat: () => beatLen(), '1/16': () => TICKS_PER_BEAT / 4, off: () => 1 };
const ROW_H = 8, RULER_H = 20;
const r2 = v => Math.round(v * 100) / 100;

// env (from ui.js): { channel, toast, seq(), outputs(), takeBpm(take), setTakeBpm(id, bpm), takeMeter(take),
//   setTakeMeter(id, meter, lead), takeItems(take),
//   takeSound(take), takeBacking(take), exportAudio(spec), download(bytes, name), clipsChanged() }
let env = null;
let ed = null; // what's open (see openTake / openClip)
export const editing = () => ed;
export function initEditor(e) { env = e; }

// ---- opening and closing ----

export function openTake(take) {
  const bpm = env.takeBpm(take), f = env.takeMeter(take);
  const d = new Date(take.start), p = n => String(n).padStart(2, '0');
  start({
    src: { kind: 'take', id: take.id }, name: `Take ${p(d.getHours())}${p(d.getMinutes())}`, bpm,
    meter: f.meter, lead: f.lead || 0, meterGuessed: f.guessed,
    free: !take.synced, notes: env.takeItems(take).map(x => ({ ...x })), sound: env.takeSound(take), backing: env.takeBacking(take),
    about: take.synced ? `played along at ${bpm} BPM` : 'played in free time',
  });
}
export function openClip(clip) {
  start({
    src: { kind: 'clip', file: clip.file }, name: clip.name, bpm: clip.bpm || 120, meter: METERS.includes(clip.meter) ? clip.meter : '4/4', free: false,
    notes: clip.notes.map(n => ({ ...n })), sound: clip.sound || null, length: clip.length,
    source: clip.source, created: clip.created, about: 'saved clip', backing: clip.backing || null,
  });
}
// A clip with the "Put into a song" form open.
export function openClipToPut(clip) { openClip(clip); openPut(); }
const endLink = () => { if (ed?.link) env.channel.postMessage({ type: 'edit-ended', link: ed.link }); };
function start(o) {
  stop();
  endLink();
  closeSoundPicker();
  ed = { ...o, pick: null, sel: null, picked: new Set(), undo: [], snap: 'beat', zoom: null, playing: null, put: false, withBacking: !!o.backing };
  render();
  $('#editor').scrollIntoView({ block: 'start' });
}
export function closeEditor() {
  stop();
  endLink();
  closeSoundPicker();
  ed = null;
  $('#editor').hidden = true;
  $('#editor').innerHTML = '';
}

// ---- the parts of it ----

const barLen = () => barTicks(ed.meter), beatLen = () => TICKS_PER_BEAT * 4 / meterParts(ed.meter).d;
const total = () => { const B = barLen(); return Math.max(B, Math.ceil(Math.max(ed.length || 0, ...ed.notes.map(n => n.pos + n.len)) / B) * B); };
const range = () => (ed.sel ? [ed.sel.a, ed.sel.b] : [0, total()]);
const inRange = ([a, b]) => ed.notes.filter(n => n.pos >= a && n.pos < b);
const msPerTick = () => 60000 / (ed.bpm * TICKS_PER_BEAT);
const barsText = ticks => { const bars = ticks / barLen(); return `${r2(bars)} bar${bars === 1 ? '' : 's'}`; };
const describeRange = ([a, b]) => {
  const B = barLen(), b1 = beatLen(), at = t => `${Math.floor(t / B) + 1}.${Math.floor((t % B) / b1) + 1}${t % b1 ? `+${r2(t % b1)}` : ''}`;
  if (a % B === 0 && b % B === 0) return b - a === B ? `bar ${a / B + 1}` : `bars ${a / B + 1}–${b / B}`;
  return `from ${at(a)} to ${at(b)} (bar.beat)`;
};

// The sound to play it on (core/sounding.js): what was played (null: the sequencer's selected
// track), a sequencer track's sound, or any sound from the picker. `ed.pick` is the picker's item.
function chosenSound() {
  const p = ed.pick;
  if (!p || p.key === 'rec') return ed.sound;
  if (p.key.startsWith('track:')) return env.seq()?.tracks?.find(t => t.ti === +p.key.slice(6))?.sound || { kind: 'track', ti: +p.key.slice(6) };
  return p.sound;
}
const soundLabel = s => (!s ? 'not known' : s.kind === 'xl' ? `${s.name} (microKORG XL)` : s.kind === 'lab' ? `${s.name} (Ostinato Synth)` : s.name);
const choiceLabel = () => (!ed.pick || ed.pick.key === 'rec' ? `As played: ${ed.sound ? soundLabel(ed.sound) : 'the selected track'}`
  : `${soundLabel(chosenSound())}${ed.pick.key === 'edited' ? ', edited' : ''}`);
const editable = s => s?.kind === 'lab' || s?.kind === 'xl';

function pickSound(anchor) {
  const tracks = env.seq()?.tracks || [];
  openSoundPicker({
    anchor, title: 'Play it on…', current: ed.pick?.key || 'rec', outputs: env.outputs,
    extra: [{ label: 'Recorded', items: [{ key: 'rec', name: ed.sound ? `As played: ${ed.sound.name}` : 'As played (sound not known)', note: ed.sound ? soundLabel(ed.sound).replace(/^.*\(|\)$/g, '') : 'plays on the selected track' },
      ...(ed.edited ? [{ key: 'edited', name: `Edited: ${ed.edited.name}`, note: 'your changes in the Sound Lab', sound: ed.edited }] : [])] },
      ...(tracks.length ? [{ label: 'Tracks of the song', items: tracks.map(t => ({ key: `track:${t.ti}`, name: t.name, note: t.soundName })) }] : [])],
    onPick(item) {
      if (!ed) return;
      ed.pick = item;
      ed.giveSound = undefined;
      const btn = document.querySelector('#ed-sound');
      if (btn) { btn.textContent = `🔊 ${choiceLabel()} ▾`; btn.title = choiceLabel(); }
      // Heard at once: the loop restarts on it, or the first moments of the take play.
      if (ed.playing?.loop) restart(); else play({ upTo: 2500 });
    },
  });
}

function render() {
  const el = $('#editor');
  el.hidden = false;
  const scroll = el.querySelector('.ed-roll')?.scrollLeft || 0;
  const r = range(), notes = inRange(r), song = env.seq();
  const playLabel = ed.playing ? '■ Stop' : ed.sel ? '▶ Loop selection' : '▶ Play all';
  el.innerHTML = `
    <div class="ed-head">
      <input id="ed-name" value="${esc(ed.name)}" maxlength="60" spellcheck="false" aria-label="Name" title="The name it's saved under">
      <span class="hint">${esc(ed.about)} · ${ed.notes.length} notes · ${barsText(total())} of ${ed.meter}</span>
      <span class="spacer"></span>
      <button class="ghost small" data-ed="close" title="Close the editor">✕ Close</button>
    </div>
    <div class="ed-tools">
      <button class="rec-play${ed.playing ? ' on' : ''}" data-ed="play" title="Space">${playLabel}</button>
      <label class="field">Sound <button id="ed-sound" class="sound-btn-pick" data-ed="sound" title="${esc(choiceLabel())}. Saving a clip keeps the sound chosen here.">🔊 ${esc(choiceLabel())} ▾</button></label>
      <button class="ghost small" data-ed="edit-sound" ${editable(chosenSound()) ? '' : 'disabled'} title="${editable(chosenSound()) ? 'Change this sound while it loops (in Sounds: an Ostinato Synth sound in the Sound Lab, an XL sound in the XL editor); the loop plays your changes, and a clip saved afterwards keeps them' : 'Pick an Ostinato Synth or XL sound to edit it'}">✎ Edit sound</button>
      ${ed.backing ? `<label class="field" title="What the song was playing while you played this (${esc(backingTracks(ed.backing).join(', '))}): heard with it, kept with clips saved from it, and used by Put into a song → New song from its backing"><input type="checkbox" id="ed-backing" ${ed.withBacking ? 'checked' : ''}> With backing</label>` : ''}
      <label class="field" title="${ed.free ? 'A guess from your playing. Changing it moves the bar lines, not the notes.' : ed.src.kind === 'take' ? 'The sequencer\'s tempo when you played it' : 'The clip\'s tempo'}">Tempo
        <input type="number" id="ed-bpm" min="40" max="240" value="${ed.bpm}" ${ed.src.kind === 'take' && !ed.free ? 'disabled' : ''}></label>
      ${song && song.bpm !== ed.bpm ? `<button class="ghost small" data-ed="tempo" title="Set the song's tempo to ${ed.bpm} BPM">Song to ${ed.bpm}</button>` : ''}
      <label class="field" title="${ed.meterGuessed ? 'A guess from your playing' : ed.src.kind === 'take' && !ed.free ? 'The song\'s meter where you played it' : ed.src.kind === 'clip' ? 'The clip\'s meter' : 'The meter you chose'}. Changing it moves the bar lines, not the notes; a clip saved from it keeps it.">Meter
        <select id="ed-meter">${METERS.map(m => `<option ${m === ed.meter ? 'selected' : ''}>${m}</option>`).join('')}</select>${ed.meterGuessed ? '<span class="hint" title="A guess from your playing">?</span>' : ''}</label>
      <label class="field" title="What selections snap to (a beat is an eighth in x/8)">Snap <select id="ed-snap">${Object.keys(SNAPS).map(k => `<option ${k === ed.snap ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <span class="spacer"></span>
      <span class="zoom"><button class="ghost small" data-ed="zoom-out" title="Zoom out">−</button><button class="ghost small" data-ed="fit" title="Fit it all in">Fit</button><button class="ghost small" data-ed="zoom-in" title="Zoom in">+</button></span>
    </div>
    <div class="ed-roll"></div>
    <div class="ed-status hint">${ed.sel ? `Selected ${describeRange(r)} (${barsText(r[1] - r[0])}, ${notes.length} notes).` : 'Drag across the timeline to select a stretch; click a bar number to select that bar.'}
      ${ed.picked.size ? ` <b>${ed.picked.size} note${ed.picked.size > 1 ? 's' : ''} picked</b>: Delete removes ${ed.picked.size > 1 ? 'them' : 'it'}.` : ' Click notes to pick them.'}
      ${ed.undo.length ? '<button class="ghost small" data-ed="undo" title="⌘Z">↶ Undo</button>' : ''}
      ${ed.sel ? '<button class="ghost small" data-ed="all" title="Select nothing: everything is used">Clear selection</button>' : ''}</div>
    <div class="ed-actions">
      ${ed.src.kind === 'clip' ? `<button class="accent" data-ed="save" title="Save the whole clip (name, sound, tempo, removed notes)">Save</button>
        <button data-ed="save-new" title="Save ${ed.sel ? 'the selection' : 'it'} as another clip">Save ${ed.sel ? 'selection' : ''} as new clip</button>`
        : `<button class="accent" data-ed="save-new" title="Keep ${ed.sel ? 'the selection' : 'the whole take'} as a clip, with its sound">Save ${ed.sel ? 'selection' : 'take'} as clip</button>`}
      <button data-ed="put" class="${ed.put ? 'on' : ''}" title="Into a track of the open song, a new track, another saved song or a new song">→ Put into a song…</button>
      <button class="ghost" data-ed="wav" ${ed.exporting ? 'disabled' : ''} title="Make ${ed.sel ? 'the selection' : 'it'}${ed.backing && ed.withBacking ? ' and its backing' : ''} into an audio file (Recordings tab), with the sounds chosen here: Ostinato Synth sounds are rendered at once; XL parts are played and recorded through your audio input">${ed.exporting ? 'Making audio…' : '⤓ .wav'}</button>
      <button class="ghost" data-ed="mid" title="Download ${ed.sel ? 'the selection' : 'it'}${ed.backing && ed.withBacking ? ' and its backing' : ''} as a MIDI file. Tracks are named with their sounds; XL sounds go in as SysEx, so a DAW that passes SysEx on can restore them">.mid</button>
    </div>
    ${ed.put ? putForm(r) : ''}
    ${ed.putDone ? `<div class="ed-put done"><span>${esc(ed.putDone.text)}</span>
      ${ed.putDone.file ? '<button class="accent" data-ed="put-open">Open the song</button>' : '<button class="ghost small" data-ed="put-show">Show the song</button>'}
      <button class="ghost small" data-ed="put-ok">OK</button></div>` : ''}`;
  const roll = el.querySelector('.ed-roll');
  if (ed.zoom === null) ed.zoom = Math.max(8, Math.min(120, (roll.clientWidth - 16) / (total() / TICKS_PER_BEAT)));
  renderRoll();
  roll.scrollLeft = scroll;
}

// "Put into a song": which song (the one open in the Sequencer, another saved one, or a new one),
// which track (or a new one, with a role), which pattern, and whether the track gets the sound too.
// The open song is changed by the sequencer (one undo step there); saved songs are changed in
// their files here, so the song you're working on stays as it is.
let songList = [];
async function openPut() {
  ed.put = true;
  ed.putDone = null;
  ed.putRole ||= guessClipRole(inRange(range()));
  try { songList = await storage.list('sequences'); } catch { songList = []; }
  render();
}
// The song the form is putting into: { tracks, name, current } (tracks as in seq-state).
function putTarget() {
  if (!ed.putTo) {
    const s = env.seq();
    return s?.tracks?.length ? { tracks: s.tracks, name: s.songName || 'Untitled', current: true } : null;
  }
  if (ed.putTo === '__new' || ed.putTo === '__backing') return { tracks: [], name: ed.putName || '', isNew: true, fromBacking: ed.putTo === '__backing' };
  const song = ed.putSong?.file === ed.putTo ? ed.putSong.song : null;
  return song && { name: song.name, tracks: song.tracks.map((t, ti) => ({ ti, name: t.name, mode: t.mode, rate: t.rate, pattern: t.pattern, patterns: patternNames(t), out: outKind(t.out), soundName: t.inst?.name || t.sound?.name || '' })) };
}
async function chooseSong(v) {
  ed.putTo = v;
  ed.putTi = null;
  ed.putPat = null;
  ed.giveSound = undefined;
  if (v && !v.startsWith('__') && ed.putSong?.file !== v) {
    ed.putSong = null;
    render();
    try { ed.putSong = { file: v, song: normalizeSong(await storage.get('sequences', v)) }; }
    catch (err) { env.toast(`Couldn't open that song: ${err.message}`, 'err'); ed.putTo = ''; }
  }
  if (v.startsWith('__') && !ed.putName) ed.putName = $('#ed-name')?.value.trim() || ed.name;
  render();
}
function putForm([a, b]) {
  const seq = env.seq(), target = putTarget();
  const others = songList.filter(f => f.file !== seq?.file);
  const songMenu = `<label class="field">Song <select id="put-song">
      ${seq?.tracks?.length ? `<option value="" ${!ed.putTo ? 'selected' : ''}>${esc(seq.songName || 'Untitled')} (open now)</option>` : ''}
      ${others.length ? `<optgroup label="Saved songs">${others.map(f => `<option value="${esc(f.file)}" ${f.file === ed.putTo ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</optgroup>` : ''}
      <option value="__new" ${ed.putTo === '__new' ? 'selected' : ''}>+ New song</option>
      ${ed.backing ? `<option value="__backing" ${ed.putTo === '__backing' ? 'selected' : ''}>+ New song from its backing</option>` : ''}</select></label>`;
  if (!seq?.tracks?.length && !ed.putTo) { ed.putTo = '__new'; ed.putName ||= ed.name; return putForm([a, b]); }
  if (!target) return `<div class="ed-put">${songMenu}<span class="hint">Opening the song…</span><button class="ghost small" data-ed="put-cancel">Cancel</button></div>`;
  const tracks = target.tracks;
  if (target.isNew || (ed.putTi !== 'new' && !tracks.some(t => t.ti === ed.putTi))) ed.putTi = target.isNew ? 'new' : tracks.find(t => t.mode !== 'pool')?.ti ?? 'new';
  const isNew = ed.putTi === 'new', t = tracks.find(x => x.ti === ed.putTi);
  const rate = isNew ? '1/16' : t.rate;
  const pats = isNew ? PATTERNS : t.patterns || PATTERNS; // the track's patterns (A-D and any more), or "+ New pattern"
  if (!pats.includes(ed.putPat) && ed.putPat !== '__new') ed.putPat = isNew ? 'A' : t.pattern;
  const s = chosenSound(), fits = C.barsPerPattern(RATES[rate] || 24, ed.meter), bars = Math.ceil((b - a) / barLen());
  // A new track takes an XL sound only if the XL is connected (it plays on the XL's port).
  const ok = isNew ? !!s && (s.kind === 'xl' ? !!seq?.xlOut : soundFits(s, 'computer'))
    : !!s && ((s.kind === 'xl' && t.out === 'xl') || ((s.kind === 'lab' || s.kind === 'voice') && t.out === 'computer'));
  if (ed.giveSound === undefined || !ok) ed.giveSound = ok;
  const trackName = isNew ? 'the new track' : t.name;
  const why = ok ? (isNew ? '' : `${esc(t.name)} plays ${esc(t.soundName || 'its own sound')} now`)
    : s?.kind === 'xl' && isNew ? 'The XL isn\'t connected, so a new track can\'t play its sound'
    : 'Only an XL sound can go on an XL track, and an Ostinato Synth sound or test voice on a Computer track';
  const roles = Object.keys(ROLES).filter(r => r !== 'arp');
  return `<div class="ed-put">
    ${songMenu}
    ${target.isNew ? `<label class="field">Name <input id="put-name" value="${esc(ed.putName || '')}" maxlength="60" spellcheck="false"></label>` : ''}
    <label class="field">Track <select id="put-track">${tracks.map(x => `<option value="${x.ti}" ${x.ti === ed.putTi ? 'selected' : ''} ${x.mode === 'pool' ? 'disabled' : ''}>${esc(x.name)}${x.mode === 'pool' ? ' (note pool)' : ''}</option>`).join('')}
      <option value="new" ${isNew ? 'selected' : ''}>+ New track</option></select></label>
    ${isNew ? `<label class="field" title="What the new track is for: it sets its editor and the ideas it's offered">As <select id="put-role">${roles.map(r => `<option value="${r}" ${r === ed.putRole ? 'selected' : ''}>${esc(roleName(r))}</option>`).join('')}</select></label>` : ''}
    <label class="field" ${target.fromBacking ? 'hidden' : ''}>Pattern <select id="put-pat">${pats.map(p => `<option ${p === ed.putPat ? 'selected' : ''}>${p}</option>`).join('')}${!isNew && pats.length < MAX_PATTERNS ? `<option value="__new" ${ed.putPat === '__new' ? 'selected' : ''}>+ New pattern</option>` : ''}</select></label>
    <label class="field" title="${why}">
      <input type="checkbox" id="put-sound" ${ed.giveSound ? 'checked' : ''} ${ok ? '' : 'disabled'}> Give ${esc(trackName)} this sound${s ? ` (${esc(s.name)})` : ''}</label>
    <span class="hint">${barsText(b - a)} at ${rate} steps${bars > fits ? `; a pattern holds ${fits} bars, so only the first ${fits} go in` : ''}.
      ${target.fromBacking ? `A new song at ${ed.bpm} BPM recreating what the song was playing (${esc(backingTracks(ed.backing).join(', '))}), plus yours on a new ${esc(roleName(ed.putRole).toLowerCase())} track.`
        : isNew ? `A new ${esc(roleName(ed.putRole).toLowerCase())} track${ed.giveSound ? '' : ' with its starter sound'}${target.isNew ? ` in a new song at ${ed.bpm} BPM` : ''}.`
        : ed.putPat === '__new' ? `Goes into a new pattern of ${esc(trackName)}.` : `Replaces pattern ${ed.putPat}${target.current ? '; Undo in the sequencer brings it back' : ` in the saved song "${esc(target.name)}"`}.`}</span>
    <button class="accent" data-ed="put-go">Put in</button><button class="ghost small" data-ed="put-cancel">Cancel</button>
  </div>`;
}

function renderRoll() {
  const roll = $('#editor .ed-roll');
  if (!roll) return;
  const T = total(), px = ed.zoom / TICKS_PER_BEAT, W = Math.ceil(T * px) + 1;
  const ns = ed.notes.map(n => n.note);
  let lo = (ns.length ? Math.min(...ns) : 60) - 2, hi = (ns.length ? Math.max(...ns) : 60) + 2;
  while (hi - lo + 1 < 24) { hi++; if (hi - lo + 1 < 24) lo--; }
  const H = RULER_H + (hi - lo + 1) * ROW_H, y = n => RULER_H + (hi - n) * ROW_H;
  const parts = [];
  for (let n = lo; n <= hi; n++) {
    if ([1, 3, 6, 8, 10].includes(n % 12)) parts.push(`<rect class="blackkey" x="0" y="${y(n)}" width="${W}" height="${ROW_H}"/>`);
    if (n % 12 === 0) parts.push(`<line class="cline" x1="0" x2="${W}" y1="${y(n) + ROW_H}" y2="${y(n) + ROW_H}"/>`);
  }
  const fine = TICKS_PER_BEAT / 4 * px >= 7;
  const B = barLen(), b1 = beatLen(), six = TICKS_PER_BEAT / 4;
  for (let t = 0; t <= T; t += fine ? six : b1) {
    const x = Math.round(t * px) + 0.5, cls = t % B === 0 ? 'barline' : t % b1 === 0 ? 'beatline' : 'sixline';
    parts.push(`<line class="${cls}" x1="${x}" x2="${x}" y1="${cls === 'barline' ? 0 : RULER_H}" y2="${H}"/>`);
    if (t % B === 0 && t < T) parts.push(`<text class="barnum" x="${x + 4}" y="14">${t / B + 1}</text>`);
  }
  if (ed.sel) parts.push(`<rect class="selection" x="${ed.sel.a * px}" y="0" width="${(ed.sel.b - ed.sel.a) * px}" height="${H}"/>`);
  ed.notes.forEach((n, i) => {
    const out = ed.sel && (n.pos < ed.sel.a || n.pos >= ed.sel.b);
    parts.push(`<rect class="nt${ed.picked.has(n) ? ' picked' : ''}${out ? ' out' : ''}" data-i="${i}" x="${(n.pos * px).toFixed(1)}" y="${y(n.note) + 1}" width="${Math.max(3, n.len * px).toFixed(1)}" height="${ROW_H - 1}" rx="1.5" style="opacity:${(0.45 + 0.55 * n.vel / 127).toFixed(2)}"><title>${NOTE_NAMES[n.note % 12]}${Math.floor(n.note / 12) - 1} · velocity ${n.vel}</title></rect>`);
  });
  for (let n = lo; n <= hi; n++) if (n % 12 === 0) parts.push(`<text class="cname" x="3" y="${y(n) + ROW_H - 1}">C${n / 12 - 1}</text>`);
  parts.push(`<line id="ed-head" class="head" x1="-10" x2="-10" y1="0" y2="${H}"/>`);
  roll.innerHTML = `<svg width="${W}" height="${H}" data-px="${px}">${parts.join('')}</svg>`;
}

// ---- editing its sound in the Sound Lab ----
// The Sound Lab opens the sound as a working copy and tags every change with `link`; a loop
// playing now follows them (the sequencer matches the link), and here the edited sound becomes
// the one used (ed.edited, picked as 'edited'), so a clip saved afterwards keeps it.
function editSound() {
  const sound = chosenSound();
  if (!editable(sound)) return;
  ed.link = `capture-${Date.now()}`;
  ed.linkKind = sound.kind;
  if (sound.kind === 'xl') {
    // In the XL's own editor (Instruments): it loads the sound onto the XL; its changes come back
    // here as 'program' messages.
    env.channel.postMessage({ type: 'open-program', name: sound.name, data: sound.data });
    parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
  } else {
    env.channel.postMessage({ type: 'edit-sound', link: ed.link, sound, title: ed.name });
    parent.postMessage({ type: 'switch-view', view: 'lab' }, location.origin);
  }
  if (ed.playing) play(); // so the loop carries the link
}
// Messages from the other pages that concern the open editor.
export function editorMessage(m) {
  if (!ed) return;
  const take = sound => {
    ed.edited = sound;
    ed.pick = { key: 'edited', sound };
    const btn = document.querySelector('#ed-sound');
    if (btn) { btn.textContent = `🔊 ${choiceLabel()} ▾`; btn.title = choiceLabel(); }
  };
  if (m.type === 'instrument' && ed.link && m.link === ed.link) take({ kind: 'lab', name: m.name, patch: m.patch });
  else if (m.type === 'program' && ed.link && ed.linkKind === 'xl' && Array.isArray(m.data)) take({ kind: 'xl', name: m.name, data: m.data });
  else if (m.type === 'edit-ended' && m.link === ed.link) ed.link = null;
  else if (m.type === 'stop-audition' && ed.playing) { ed.playing = null; render(); } // stopped from the Sound Lab
  else if (m.type === 'take-result' && ed.putDone && !ed.putDone.file && ed.putDone.text === 'Sent to the song.') {
    // The sequencer's answer to "put into the open song".
    if (m.ok) ed.putDone.text = m.text; else ed.putDone = null;
    render();
  } else if (m.type === 'take-result' && m.ok && ed.putDone?.file && /^Opened /.test(m.text)) { ed.putDone = null; render(); }
}

// ---- playing (on the sequencer page) ----

// `upTo` (ms): play only the start, once (a quick listen to a sound just picked).
function play({ upTo = 0 } = {}) {
  stop();
  const [a, full] = range(), ms = msPerTick(), b = upTo ? Math.min(full, a + upTo / ms) : full;
  const notes = inRange([a, b]).map(n => ({ dt: (n.pos - a) * ms, dur: Math.max(20, Math.min(n.len, b - n.pos) * ms), note: n.note, vel: n.vel }));
  const backing = ed.withBacking ? backingToPlay(ed.backing, ms, a, b) : null;
  if (!notes.length && !backing?.notes.length) { env.toast('No notes there to play.'); return; }
  const at = performance.timeOrigin + performance.now() + 150;
  const loop = !!ed.sel && !upTo;
  env.channel.postMessage({ type: 'audition-take', notes, sound: chosenSound(), at, loopMs: loop ? (b - a) * ms : 0, link: ed.link || null, backing, bpm: ed.bpm });
  ed.playing = { at, a, b, ms, loop };
  requestAnimationFrame(head);
  render();
}
export function stop() {
  if (!ed?.playing) return;
  env.channel.postMessage({ type: 'stop-audition' });
  ed.playing = null;
  render();
}
function head() {
  const p = ed?.playing, line = document.getElementById('ed-head');
  if (!p || !line) return;
  let t = (performance.timeOrigin + performance.now() - p.at) / p.ms;
  if (p.loop) t = ((t % (p.b - p.a)) + (p.b - p.a)) % (p.b - p.a);
  else if (t > p.b - p.a) { stop(); return; }
  const x = (p.a + Math.max(0, t)) * +line.ownerSVGElement.dataset.px;
  line.setAttribute('x1', x); line.setAttribute('x2', x);
  requestAnimationFrame(head);
}
const restart = () => { if (ed.playing) play(); };

// ---- editing ----

function removePicked() {
  if (!ed.picked.size) return;
  ed.undo.push(ed.notes.map(n => n));
  ed.notes = ed.notes.filter(n => !ed.picked.has(n));
  ed.picked.clear();
  render();
  restart();
}
function undo() {
  if (!ed.undo.length) return;
  ed.notes = ed.undo.pop();
  ed.picked.clear();
  render();
  restart();
}

// The notes of the range as a clip ([a, b] → its own bar 1).
function clipOf([a, b], name) {
  const notes = inRange([a, b]).map(n => ({ pos: r2(n.pos - a), len: r2(Math.min(n.len, b - n.pos)), note: n.note, vel: n.vel }));
  const sound = chosenSound();
  return { format: 'mkxl-clip', version: 1, name, bpm: ed.bpm, meter: ed.meter, length: b - a, notes, sound: sound?.kind === 'track' ? null : sound,
    source: ed.src.kind === 'take' ? { take: ed.src.id } : ed.source || null, ...(ed.created ? { created: ed.created } : {}),
    ...(ed.backing ? { backing: backingSlice(ed.backing, a, b) } : {}) };
}
async function save(asNew) {
  const name = $('#ed-name').value.trim().slice(0, 60) || 'Clip';
  const whole = !asNew; // Save (a clip) keeps all of it; "as new" takes the selection
  const clip = clipOf(whole ? [0, total()] : range(), name);
  if (!clip.notes.length) { env.toast('No notes there to save.'); return; }
  if (whole && ed.src.kind === 'clip') clip.file = ed.src.file;
  else delete clip.created;
  try {
    const file = await storage.save('clips', clip);
    env.toast(`Saved the clip "${name}" (${placeOf('clips', file)}; listed in the Library). "→ Put into a song" puts it into a track.`, 'ok');
    if (whole && ed.src.kind === 'clip') { ed.src.file = file; ed.name = name; }
    env.clipsChanged();
    render();
  } catch (err) { env.toast(`Couldn't save: ${err.message}`, 'err'); }
}

async function putIn() {
  const [a, b] = range(), bEnd = b;
  const items = inRange([a, b]).map(n => ({ note: n.note, vel: n.vel, pos: n.pos - a, len: Math.min(n.len, b - n.pos) }));
  if (!items.length) { env.toast('No notes there.'); return; }
  const isNew = ed.putTi === 'new' || ed.putTo === '__backing', clipName = $('#ed-name')?.value.trim() || ed.name;
  const opts = { items, ti: isNew ? undefined : ed.putTi, newRole: isNew ? ed.putRole : null, pattern: ed.putPat,
    name: isNew && !/^Take \d+$/.test(clipName) ? clipName.slice(0, 24) : null,
    sound: ed.giveSound ? chosenSound() : null, xlOut: env.seq()?.xlOut || null, meter: ed.meter };
  if (!ed.putTo) {
    // The song open in the Sequencer: it does the change (one undo step) and answers with take-result.
    env.channel.postMessage({ type: 'take-to-track', ...opts, fromBar: 0, bpm: ed.bpm, synced: false });
    ed.put = false;
    ed.putDone = { text: 'Sent to the song.', file: null };
    render();
    return;
  }
  let song, r;
  const fresh = ed.putTo === '__new' || ed.putTo === '__backing';
  if (fresh) {
    let name = (ed.putName || '').trim() || 'Untitled';
    const taken = new Set(songList.map(f => f.name));
    for (let n = 2; taken.has(name); n++) name = `${(ed.putName || '').trim() || 'Untitled'} ${n}`;
    if (ed.putTo === '__backing') {
      const b = backingSlice(ed.backing, a, bEnd);
      if (!b) { env.toast('The song played nothing in that stretch.', 'err'); return; }
      r = songFromBacking(b, { name, bpm: ed.bpm, meter: ed.meter, length: bEnd - a, items, newRole: ed.putRole, trackName: opts.name, sound: opts.sound, xlOut: opts.xlOut });
      if (!r.error) r.text = `Made the song "${name}": ${r.backingTracks} track${r.backingTracks === 1 ? '' : 's'} from the backing plus yours on ${r.track.name}${r.gave}.`
        + (r.lost.length ? ` Didn't fit (8 tracks at most): ${r.lost.join(', ')}.` : '')
        + (r.soundChanges.length ? ` ${r.soundChanges.join(', ')} changed sound while playing; the song keeps the sound each had at the start.` : '');
    } else r = songWithClip(name, ed.bpm, opts);
    song = r.song;
  } else {
    song = ed.putSong.song;
    r = putClip(song, opts);
  }
  if (r.error) { env.toast(r.error, 'err'); return; }
  try {
    const file = await storage.save('sequences', song);
    const bpmNote = !fresh && song.bpm !== ed.bpm ? ` It was played at ${ed.bpm} BPM; that song is at ${song.bpm}.` : '';
    const text = r.text ? `${r.text} (${placeOf('sequences', file)})` : `Put ${r.bars} bar${r.bars > 1 ? 's' : ''} into ${r.added ? 'a new track, ' : ''}${r.track.name} pattern ${r.pattern}${r.gave}, in ${fresh ? 'the new song' : 'the saved song'} "${song.name}" (${placeOf('sequences', file)}).${bpmNote}${r.note || ''}`;
    env.toast(text, 'ok');
    ed.put = false;
    ed.putDone = { text, file };
    ed.putTo = file;
    ed.putSong = { file, song };
    try { songList = await storage.list('sequences'); } catch { /* keep the old list */ }
    env.channel.postMessage({ type: 'sequences-changed' });
  } catch (err) {
    env.toast(`Couldn't save the song: ${err.message}`, 'err');
    if (!fresh) ed.putSong = null; // reloaded from its file next time
  }
  render();
}

// The stretch a..c as a MIDI file: your part, plus (With backing) one track per backing track. Each
// track is named with its sound. XL sounds go in as SysEx (the program dump) where they start, so a
// DAW that passes SysEx on restores them; MIDI gear gets its Program Change. Ostinato Synth sounds
// can't travel in MIDI: the clip (and Recordings' audio) keeps them.
function midiOf([a, c], name) {
  const label = s => (!s ? '' : s.kind === 'lab' ? `${s.name} (Ostinato Synth)` : s.kind === 'xl' ? `${s.name} (microKORG XL)` : s.name);
  const dev = DEVICES.find(d => d.soundMessage);
  const dump = (s, ch, tick) => (s?.kind === 'xl' && dev ? [{ tick, data: [...dev.soundMessage(ch - 1, s.data)] }] : []);
  const mine = chosenSound(), mineCh = mine?.kind === 'xl' ? 2 : 1;
  const tracks = [{ name: mine && mine.kind !== 'track' ? `${name} - ${label(mine)}` : name, ch: mineCh, sysex: dump(mine, mineCh, 0),
    notes: inRange([a, c]).map(n => ({ tick: n.pos - a, dur: Math.min(n.len, c - n.pos), note: n.note, vel: n.vel })) }];
  const b = ed.withBacking && backingSlice(ed.backing, a, c);
  if (b) {
    const used = new Set([mineCh]), parts = new Map();
    b.song.tracks.forEach((t, ti) => { const k = t._part ?? ti; if (!parts.has(k)) parts.set(k, []); parts.get(k).push(ti); });
    for (const tis of parts.values()) {
      const t = b.song.tracks[tis[0]], kind = outKind(t.out);
      const notes = b.notes.filter(n => tis.includes(n.ti)).map(n => ({ tick: n.pos, dur: n.len, note: n.note, vel: n.vel }));
      if (!notes.length) continue;
      // Hardware keeps its channel; computer tracks take the next free one.
      let ch = kind === 'computer' ? 1 : t.ch || 1;
      if (kind === 'computer') while (used.has(ch) && ch < 16) ch++;
      used.add(ch);
      tracks.push({ name: `${t.name} - ${label(trackSound(t))}`, ch, notes, program: kind === 'midi' && Number.isInteger(t.program) ? t.program : undefined,
        sysex: tis.flatMap(ti => dump(trackSound(b.song.tracks[ti]), ch, b.song.tracks[ti]._from || 0)) });
    }
  }
  return writeMidi({ name, bpm: ed.bpm, tracks });
}

// ---- events (wired once by ui.js) ----

export function wireEditor() {
  const el = $('#editor');
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-ed]');
    if (!b || !ed) return;
    const zoomBy = k => { const roll = el.querySelector('.ed-roll'), mid = (roll.scrollLeft + roll.clientWidth / 2) / ed.zoom; ed.zoom = Math.max(4, Math.min(400, ed.zoom * k)); render(); roll.scrollLeft = mid * ed.zoom - roll.clientWidth / 2; };
    switch (b.dataset.ed) {
      case 'close': closeEditor(); break;
      case 'sound': pickSound(b); break;
      case 'edit-sound': editSound(); break;
      case 'play': if (ed.playing) stop(); else play(); break;
      case 'tempo': env.channel.postMessage({ type: 'set-tempo', bpm: ed.bpm }); break;
      case 'zoom-in': zoomBy(1.5); break;
      case 'zoom-out': zoomBy(1 / 1.5); break;
      case 'fit': ed.zoom = null; render(); break;
      case 'undo': undo(); break;
      case 'all': ed.sel = null; render(); restart(); break;
      case 'save': save(false); break;
      case 'save-new': save(true); break;
      case 'put': if (ed.put) { ed.put = false; render(); } else openPut(); break;
      case 'put-cancel': ed.put = false; render(); break;
      case 'put-go': putIn(); break;
      case 'put-ok': ed.putDone = null; render(); break;
      case 'put-open': env.channel.postMessage({ type: 'open-song', file: ed.putDone.file }); break; // the bar stays if the Sequencer says no
      case 'put-show': parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin); ed.putDone = null; render(); break;
      case 'mid': {
        const [a, c] = range(), name = $('#ed-name').value.trim() || 'Clip';
        env.download(midiOf([a, c], name), `${name}.mid`);
        break;
      }
      case 'wav': {
        const [a, c] = range(), name = $('#ed-name').value.trim() || 'Clip';
        const items = inRange([a, c]).map(n => ({ pos: n.pos - a, len: Math.min(n.len, c - n.pos), note: n.note, vel: n.vel }));
        ed.exporting = true;
        render();
        const done = () => { if (ed) { ed.exporting = false; render(); } };
        env.exportAudio({ name, bpm: ed.bpm, items, sound: chosenSound(), backing: ed.withBacking ? backingSlice(ed.backing, a, c) : null, length: c - a }).then(done, err => { env.toast(`Couldn't make the audio: ${err.message}`, 'err'); done(); });
        break;
      }
    }
  });
  el.addEventListener('change', e => {
    if (!ed) return;
    const t = e.target;
    if (t.id === 'ed-name') ed.name = t.value.trim().slice(0, 60) || ed.name;
    else if (t.id === 'ed-snap') { ed.snap = t.value; render(); }
    else if (t.id === 'ed-meter') {
      // Only the bar lines move; the notes stay where they are. Kept with the take (and any clip saved).
      ed.meter = t.value;
      ed.meterGuessed = false;
      ed.sel = null;
      if (ed.src.kind === 'take') env.setTakeMeter(ed.src.id, ed.meter, ed.lead || 0);
      render();
      restart();
    }
    else if (t.id === 'ed-bpm') {
      const v = Math.round(+t.value);
      if (!(v >= 40 && v <= 240) || v === ed.bpm) { render(); return; }
      if (ed.free) {
        // Played in free time: the notes stay where they were in time; the bar lines move.
        const k = v / ed.bpm;
        for (const n of new Set([...ed.notes, ...ed.undo.flat()])) { n.pos *= k; n.len *= k; }
        ed.lead = (ed.lead || 0) * k;
        ed.sel = null;
        if (ed.src.kind === 'take') env.setTakeBpm(ed.src.id, v);
        if (ed.src.kind === 'take' && !ed.meterGuessed) env.setTakeMeter(ed.src.id, ed.meter, ed.lead);
      }
      ed.bpm = v;
      render();
      restart();
    } else if (t.id === 'put-song') chooseSong(t.value);
    else if (t.id === 'put-name') ed.putName = t.value.trim().slice(0, 60);
    else if (t.id === 'put-role') { ed.putRole = t.value; render(); }
    else if (t.id === 'put-track') { ed.putTi = t.value === 'new' ? 'new' : +t.value; ed.putPat = null; ed.giveSound = undefined; render(); }
    else if (t.id === 'put-pat') { ed.putPat = t.value; render(); }
    else if (t.id === 'put-sound') ed.giveSound = t.checked;
    else if (t.id === 'ed-backing') { ed.withBacking = t.checked; if (ed.playing) restart(); }
  });
  // The timeline: drag to select (snapped), click a bar number for that bar, click notes to pick them.
  el.addEventListener('pointerdown', e => {
    const svg = e.target.closest('.ed-roll svg');
    if (!svg || !ed || e.button !== 0) return;
    const px = +svg.dataset.px, box = svg.getBoundingClientRect(), T = total();
    const tickAt = x => Math.max(0, Math.min(T, (x - box.left) / px));
    const unit = SNAPS[ed.snap]();
    const snap = t => Math.max(0, Math.min(T, Math.round(t / unit) * unit));
    const noteEl = e.target.closest('[data-i]');
    if (noteEl) {
      const n = ed.notes[+noteEl.dataset.i];
      if (e.shiftKey || e.metaKey) { if (ed.picked.has(n)) ed.picked.delete(n); else ed.picked.add(n); }
      else if (ed.picked.has(n) && ed.picked.size === 1) ed.picked.clear();
      else ed.picked = new Set([n]);
      render();
      return;
    }
    e.preventDefault();
    const x0 = e.clientX, t0 = tickAt(e.clientX), onRuler = e.clientY - box.top < RULER_H;
    let moved = false;
    const move = ev => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      moved = true;
      let a = snap(Math.min(t0, tickAt(ev.clientX))), b = snap(Math.max(t0, tickAt(ev.clientX)));
      if (b <= a) b = Math.min(T, a + unit);
      ed.sel = { a, b };
      renderRoll();
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (!moved) {
        if (onRuler) { const B = barLen(), bar = Math.floor(t0 / B) * B; ed.sel = { a: bar, b: Math.min(T, bar + B) }; }
        else { ed.sel = null; ed.picked.clear(); }
      }
      render();
      restart();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
}

// Keys while the editor is open; true if used.
export function editorKey(e) {
  if (!ed || e.target.closest?.('input, select, textarea')) return false;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { undo(); return true; }
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === ' ') { if (ed.playing) stop(); else play(); return true; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && ed.picked.size) { removePicked(); return true; }
  if (e.key === 'Escape' && (ed.sel || ed.picked.size)) { ed.sel = null; ed.picked.clear(); render(); restart(); return true; }
  return false;
}

// The seq-state or instrument list changed: refresh the menus (not while typing in them).
export function refreshEditor() {
  if (ed && !$('#editor').contains(document.activeElement)) render();
}
