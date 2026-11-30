// The Versions dialog (Song's file bar): your own versions of the open song (seq/versions.js),
// newest first, each with what changed since the one before it, and Open.
import { normalizeSong } from './model.js';
import { songChanges, changeSummary } from './songdiff.js';
import { versionTitle } from './versions.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function when(at) {
  const d = new Date(at), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today ${hm}`;
  if (new Date(now - 864e5).toDateString() === d.toDateString()) return `yesterday ${hm}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })} ${hm}`;
}

let dlg = null;
// song: what's open; list: its versions (oldest first); open(entry): opens one.
export function openVersions({ song, list, open }) {
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'xfer-dialog versions-dialog';
    document.body.append(dlg);
    dlg.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
  }
  const songs = list.map(v => { try { return normalizeSong(JSON.parse(v.doc)); } catch { return null; } });
  const since = (i, now) => (i < 0 || !songs[i] || !now ? '' : changeSummary(songChanges(songs[i], now)));
  const rows = list.map((v, i) => ({ v, i, what: i ? since(i - 1, songs[i]) : 'the first one kept' })).filter(r => songs[r.i]).reverse();
  const nowWhat = list.length ? since(list.length - 1, song) : '';
  dlg.innerHTML = `<h3>Versions of “${esc(song.name)}”</h3>
    <p class="tip">Kept in this browser as you work: each save, each share, and every 10 minutes of unsaved changes. Open one to go back to it (what you have now stays one Undo away). They stay here: a share or a file carries only the song.</p>
    <div class="ver-list">
      <div class="ver-row now"><span class="ver-when">now</span><span class="ver-why">What's open</span><span class="ver-what">${esc(nowWhat && nowWhat !== 'no changes' ? `since the last: ${nowWhat}` : list.length ? 'the same as the last one kept' : '')}</span><span></span></div>
      ${rows.map(({ v, i, what }) => `<div class="ver-row"><span class="ver-when" title="${esc(v.at)}">${esc(when(v.at))}</span><span class="ver-why">${esc(versionTitle(v))}${v.name !== song.name ? ` <i>(“${esc(v.name)}”)</i>` : ''}</span><span class="ver-what" title="${esc(what)}">${esc(what)}</span><button class="ghost small" data-i="${i}">Open</button></div>`).join('')}
      ${list.length ? '' : '<p class="hint">None yet. Save the song, or keep working: a version is kept every 10 minutes while there are unsaved changes.</p>'}
    </div>
    <div class="xfer-row"><span class="hint">${list.length} kept (up to 100)</span><span class="spacer"></span><button class="ghost" data-x="close">Close</button></div>`;
  dlg.onclick = e => {
    if (e.target === dlg || e.target.closest('[data-x="close"]')) { dlg.close(); return; }
    const b = e.target.closest('[data-i]');
    if (b) { dlg.close(); open(list[+b.dataset.i]); }
  };
  dlg.showModal();
}
