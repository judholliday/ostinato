// Starting a song (Dec 2026): Song opens on an empty one with a single track, playing the sound that's
// open in Sounds, and a strip above it says how to begin. Until the empty song is touched, its track
// follows the sound you choose in Sounds. For a song under way, Sounds has Use in song ('use-sound'),
// and that sound is first under + Add track and in every track's sound picker.
import * as M from '../model.js';
import { demoSong } from '../demo.js';
import { addSoundTrack, songWithSound } from '../putclip.js';
import { FACTORY } from '../../lab/sounds.js';
import { changed, dirty, engine, fileName, load, play, song } from '../ui.js';
import { $, esc, toast } from './common.js';
import { sel, setSel } from './state.js';
import { syncViews } from './editor.js';
import { sizeToSection } from './edit.js';
import { renderSong, renderTracks } from './timeline.js';

// The sound open in Sounds, saved or not: { name, patch, changed }. The Grand Piano before Sounds has opened.
export function openSound() {
  let w = null;
  try { w = JSON.parse(localStorage.getItem('mkxl.lab.working') || 'null'); } catch { /* start fresh */ }
  if (w?.patch?.modules && w.patch.kind !== 'rack') return { name: w.patch.name || 'Sound', patch: w.patch, changed: !!w.dirty };
  const patch = FACTORY.find(p => p.name === 'Grand Piano');
  return { name: patch.name, patch, changed: false };
}
export const emptySong = () => songWithSound(openSound());
const untouched = () => M.isBlank(song) && song.tracks.length === 1 && !dirty && !fileName;

// Coming to Song: an empty song nobody has touched plays the sound open in Sounds now.
export function followSounds() {
  if (!untouched() || engine.playing) return;
  const next = M.normalizeSong(emptySong());
  if (JSON.stringify(next.tracks[0].inst) !== JSON.stringify(song.tracks[0].inst)) load(next, null);
}

// Use in song, and + Add track's first choice: a new track with this sound, ready to play.
export function useSound(sound) {
  if (untouched()) { load(songWithSound(sound), null); toast(`Your keyboard plays ${sound.name}, on this new song's first track.`, 'ok'); return; }
  const t = addSoundTrack(song, sound);
  if (!t) { toast(`The song already has ${M.MAX_TRACKS} tracks. Remove one, or give one of them this sound: click the sound's name on its row.`, 'err'); return; }
  syncViews();
  const ti = song.tracks.length - 1;
  sizeToSection(ti);
  setSel({ t: ti, i: 0, open: false });
  changed();
  renderSong(); renderTracks();
  toast(`Added a track playing ${sound.name}. Your keyboard plays it now.`, 'ok');
}

// The strip over an empty song, in both views.
export function renderStart() {
  const el = $('#start-here'), blank = M.isBlank(song);
  el.hidden = !blank;
  if (!blank) return;
  const t = song.tracks[sel.t] || song.tracks[0], sound = t.inst?.name || t.name;
  const html = `<p><b>This song is empty.</b> Your keyboard plays <b>${esc(sound)}</b>. <span class="in-arrange">Press <b>Rec</b>, then <b>Play</b>, and play along to the click.</span><span class="in-jam">Play something, then press <b>Loop</b>: it repeats, and you can play over it.</span></p>
    <button data-start="sound">Choose another sound</button><button data-start="style">Start from a style…</button><button data-start="demo">Hear a demo song</button>`;
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

// Wiring, run by ui.js.
export function initStart(channel) {
  $('#start-here').onclick = e => {
    const what = e.target.closest('[data-start]')?.dataset.start;
    if (what === 'sound') parent.postMessage({ type: 'choose-sound' }, location.origin);
    else if (what === 'style') $('#new').click();
    else if (what === 'demo') { load(demoSong(), null); play(); }
  };
  channel?.addEventListener('message', e => { if (e.data?.type === 'use-sound' && e.data.patch) useSound({ name: e.data.name, patch: e.data.patch }); });
}
