// Song files: saving and opening, shared songs, the first-run welcome.
import * as M from '../model.js';
import { openNewSong } from '../newsongui.js';
import { openPicker } from '../../core/picker.js';
import { storage, placeOf } from '../../core/storage.js';
import { STATIC } from '../../core/mode.js';
import { openShareDialog, recordingsIn, decodeShare, openChangesDialog } from '../../core/share.js';
import { songChanges } from '../songdiff.js';
import { keepVersion } from '../versions.js';
import { exportBundle } from '../../core/transfer.js';
import { changed, dirty, engine, fileName, jamSection, load, play, redo, renderFileBar, renderTop, saveWorking, setDirty, setFileName, setKeptAt, setSnapshot, showView, snapshot, song, stop, undo } from '../ui.js';
import { $, toast } from './common.js';
import { prefs, savePrefs } from './state.js';
import { openJam } from './recorder.js';
import { soundChannel } from './sounds.js';
import { paintSong } from './timeline.js';
import { aiAvailable, aiProblem } from './ideas.js';

// ---------------------------------------------------------------------------------------------
// Files: data/sequences/<name>.json at home, or this browser in the travel version (core/storage.js)

export let saved = [];
export async function refreshOpenList() {
  try { saved = await storage.list('sequences'); } catch { saved = []; }
}

export async function save() {
  let name = song.name.trim();
  if (!name || name === 'Untitled') {
    name = (prompt('Name this song:', '') || '').trim();
    if (!name) return;
    song.name = name;
  }
  await refreshOpenList();
  // Saving replaces a saved song of the same name (another name never: serve.py's own_file).
  const other = saved.find(f => f.name === name && f.file !== fileName);
  if (other && !confirm(`A saved song is already called "${name}". Replace it?`)) return;
  try {
    if (!song.id) { song.id = M.newSongId(); setSnapshot(JSON.stringify(song)); } // its versions are kept by it
    const sent = JSON.stringify(song), file = await storage.save('sequences', song);
    setFileName(file);
    setDirty(JSON.stringify(song) !== sent); // an edit made while it saved is still unsaved
    saveWorking();
    renderFileBar();
    refreshOpenList();
    setKeptAt(Date.now());
    keepVersion(song, 'saved');
    soundChannel?.postMessage({ type: 'sequences-changed' });
    toast(`Saved to ${placeOf('sequences', file)}`, 'ok');
  } catch (err) {
    toast(`Couldn't save: ${err.message}.${STATIC ? '' : ' Is serve.py running?'}`, 'err');
  }
}

// A song from a share link: opened unsaved, as any other song is (what you had stays one Undo away).
// When it's a shared version of a song you have (the same id; docs/sharing.md): a newer one opens
// over yours (Save replaces yours, Revert brings it back) and says what changed; an older one, or
// the same, opens as a separate copy.
export async function openSharedSong(text) {
  let data;
  try { data = M.normalizeSong((await decodeShare(text, 'song')).data); } catch (err) { toast(`Couldn't open the shared song: ${err.message}.`, 'err'); return; }
  const mine = data.id ? await songWithId(data.id, data.name) : null;
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
  const v = data.shared?.at(-1), vName = x => `version ${x.n}${x.label ? ` (“${x.label}”)` : ''}`;
  if (!mine) {
    load(data, null, true); // says when what you had is one Undo away
    toast(`Opened "${song.name}"${v ? `, ${vName(v)},` : ''} from a link. It's your copy to change: Save keeps it, Share sends yours back.`, 'ok');
    return;
  }
  const cmp = M.compareShared(mine.song, data), yours = M.sharedVersion(mine.song);
  if (cmp.state === 'same' || cmp.state === 'older') {
    load(data, null, true);
    toast(`Opened ${v ? vName(v) : 'a copy'} of "${data.name}" as a separate copy: ${cmp.state === 'same' ? 'you have this version already' : `your "${mine.song.name}" is at version ${yours}, later than this`}.`, 'ok');
    return;
  }
  const changes = songChanges(mine.song, data);
  keepVersion(mine.song, 'before'); // yours stays in Versions too
  load(data, mine.file, true);
  const both = cmp.state === 'both';
  toast(`Opened ${vName(v)} of "${data.name}" over yours${mine.file ? ': Save keeps it, Revert brings yours back' : ''}.`, 'ok');
  openChangesDialog({
    title: `What changed in ${vName(v)}`,
    intro: both
      ? `You both changed it since version ${cmp.common || 'the first'}: this is their version, compared with yours. What you changed since then is in ${mine.file ? `your saved "${mine.song.name}" (Revert brings it back)` : 'what you had (Undo brings it back)'}.`
      : `Compared with your version ${yours}${mine.file ? '' : ' (what you had open)'}.`,
    changes,
  });
}
// Your song with this id: the open one, else a saved one (the same name first, then the newest).
async function songWithId(id, name) {
  if (song.id === id) return { song: M.normalizeSong(JSON.parse(snapshot)), file: fileName };
  try {
    const list = await storage.list('sequences');
    const known = list.some(r => 'id' in r);
    let rows = known ? list.filter(r => r.id === id) : list;
    rows = [...rows.filter(r => r.name === name), ...rows.filter(r => r.name !== name)];
    for (const r of rows) {
      const s = M.normalizeSong(await storage.get('sequences', r.file));
      if (s.id === id) return { song: s, file: r.file };
    }
  } catch { /* no saved songs to compare with */ }
  return null;
}

// New: the New song dialog (seq/newsongui.js). What it makes opens as a new, unsaved song in Play
// song mode, so Play runs its sections.
export const newSongEnv = () => ({
  dirty: () => dirty, songName: () => song.name, save, toast,
  ai: () => ({ available: aiAvailable, problem: aiProblem }),
  empty: () => load(M.newSong(), null),
  load(made) {
    stop();
    load(made, null, true);
    prefs.mode = 'song'; savePrefs(); engine.setMode('song'); renderTop(); paintSong();
  },
});

// First run (nothing kept in this browser yet): the welcome, a kind of music, and the song it makes
// opens in the Jam view, playing its first section, ready to play along and loop.
export function welcome() {
  localStorage.setItem('mkxl.welcomed', '1');
  parent.postMessage({ type: 'switch-view', view: 'sequencer' }, location.origin);
  const env = newSongEnv(), made = env.load;
  openNewSong({
    ...env, welcome: true,
    load(s) {
      made(s);
      // The fullest section (the most tracks playing), so the whole groove is heard, not the intro.
      const plays = song.song.map(x => x.play.filter(Boolean).length), si = plays.indexOf(Math.max(...plays));
      showView('jam');
      jamSection(si);
      play({ from: si });
      setTimeout(() => toast(`${song.name}, ${song.bpm} bpm, is playing. Pick a track (1–8), play along, then press Loop (Enter): what you played repeats. Sections (⇧1–9) are the parts of the song; Arrange shows it all.`, 'ok'), 400);
    },
  });
}

// Wiring, run by ui.js where this part used to be, so start-up happens in the same order.
export function initFiles() {
  // Revert: the saved version again (what you had stays one Undo away).
  $('#revert').onclick = async () => {
    if (!fileName) return;
    try { load(await storage.get('sequences', fileName), fileName); } catch (err) { toast(`Couldn't open ${fileName}: ${err.message}`, 'err'); }
  };

  $('#save').onclick = save;

  // Share… (core/share.js): the song in a link, every track's sound with it. Recordings don't fit, so a
  // song that plays some is offered as a file too (a ⇅ Transfer bundle with them in it).
  $('#share').onclick = async () => {
    const files = (await storage.list('audio').catch(() => [])).map(r => r.file);
    const hw = song.tracks.filter(t => t.out && t.out !== 'computer');
    // The link is the next shared version (docs/sharing.md); it goes into the song once shared.
    const id = song.id || M.newSongId(), base = song.shared || [], n = M.sharedVersion(song) + 1, at = new Date().toISOString().slice(0, 19);
    const withVersion = label => ({ ...song, id, shared: [...base, { n, at, ...(label ? { label } : {}) }].slice(-M.MAX_SHARED) });
    let recorded = false;
    const version = { n, make: withVersion, record(label) {
      const v = withVersion(label);
      song.id = v.id;
      song.shared = v.shared;
      changed({ coalesce: recorded });
      recorded = true;
      keepVersion(song, 'shared', { n, ...(label ? { label } : {}) });
    } };
    openShareDialog({
      kind: 'song', name: song.name, data: song, recordings: recordingsIn(song, files), version,
      notes: hw.length ? [`${hw.map(t => t.name).join(', ')} play${hw.length === 1 ? 's' : ''} on MIDI gear (the microKORG XL or another), heard only where that's connected.`] : [],
      fileText: 'Download as a file',
      onFile: async label => {
        const { name } = await exportBundle({ only: { sequences: [], instruments: [], patterns: [], clips: [], audio: [] }, add: { sequences: [withVersion(label)] }, name: song.name });
        return `Downloaded "${name}". They open it with Transfer → Import (or, with Ostinato installed, open the file with it), and it's in their songs.`;
      },
    });
  };

  $('#new').onclick = () => openNewSong(newSongEnv());

  // Open…: the picker over your songs and the demo songs (core/picker.js).
  $('#open').onclick = e => openPicker({
    anchor: e.currentTarget, title: 'Open a song', kinds: ['song', 'jam'], closeOnPick: true, current: fileName ? `song:m:${fileName}` : null,
    async onPick(x) {
      if (x.kind === 'jam') { openJam(x.item.patch.jam, x.file); return; } // an old jam, as a song
      if (x.source === 'factory') { load(x.item.song, null); return; }
      try { load(await storage.get('sequences', x.file), x.file); } catch (err) { toast(`Couldn't open ${x.file}: ${err.message}`, 'err'); }
    },
  });
  $('#delete').onclick = async () => {
    if (!fileName || !confirm(`${STATIC ? 'Delete' : 'Move'} "${song.name}"${STATIC ? '' : ' to data/sequences/deleted/'}? It stays open here, unsaved.`)) return;
    try {
      await storage.remove('sequences', fileName);
      soundChannel?.postMessage({ type: 'sequences-changed' });
      setFileName(null);
      setDirty(true);
      saveWorking();
      renderFileBar();
      refreshOpenList();
    } catch (err) {
      toast(`Couldn't delete: ${err.message}`, 'err');
    }
  };
  $('#song-name').addEventListener('change', e => {
    song.name = e.target.value.trim().slice(0, 60) || 'Untitled';
    changed();
  });
  $('#undo').onclick = undo;
  $('#redo').onclick = redo;
}
