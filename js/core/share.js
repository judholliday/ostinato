// Share links: a song or a sound carried inside a link, so someone else can open it, change it and
// send it back the same way. Nothing is uploaded: the song is compressed (deflate-raw) and written
// in base64url after the link's # (the fragment, which browsers never send to the web server), as
// #song=… or #sound=…. index.html hands it to its page (takeShared), which opens it unsaved, the way
// any other song or sound is opened (core/history.js: what you had stays one Undo away).
//
// Recordings and samples don't fit in a link (a second of audio is ~250 kB); a song or sound that
// uses some is offered as a file too (core/transfer.js, a bundle with them in it).
//
// The encoding is core/sharelink.js (no DOM; tools/selftest.mjs checks the round trip).
import { STATIC } from './mode.js';
import { icon } from './icons.js';
import { encodeShare } from './sharelink.js';
export { encodeShare, decodeShare, parseShareHash, recordingsIn } from './sharelink.js';

// Links made at home (localhost, which nobody else can open) point at the online version.
export const PUBLIC_URL = 'https://judholliday.github.io/ostinato/';

// Where links point: this page's own address in the online version, else the public one.
export function shareBase(loc = location) {
  if (!STATIC || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(loc.hostname)) return PUBLIC_URL;
  return `${loc.origin}${loc.pathname.replace(/[^/]*$/, '')}`;
}
export async function shareLink(kind, data) {
  return `${shareBase()}#${kind}=${await encodeShare(kind, data)}`;
}

// ---- opening a link (pages) ----

// What index.html is holding for this page (the encoded text), taken once; null when there's none.
export function takeShared(kind) {
  try { return window.parent !== window ? window.parent.takeShared?.(kind) ?? null : null; } catch { return null; }
}
// A link opened while the page is already showing (pasted into the address bar): index.html posts
// { type: 'shared', kind } and the page takes it.
export function onShared(kind, open) {
  addEventListener('message', e => {
    if (e.origin !== location.origin || e.data?.type !== 'shared' || e.data.kind !== kind) return;
    const text = takeShared(kind);
    if (text) open(text);
  });
}

// ---- the Share dialog (Song and the Sound Lab) ----

const kB = n => `${(n / 1000).toFixed(1)} kB`;
let dlg = null;
// kind, name, data: what to share. recordings: the recordings it uses (file names). notes: other
// things to say (e.g. tracks on hardware). onFile(label): downloads it as a file (with its recordings).
// version (songs; docs/sharing.md): { n, make(label) → the data with that version in it,
// record(label) }: the dialog says which version the link is, offers a name for it, and calls
// record once the link has been copied or the file downloaded (that's when it has been shared).
export async function openShareDialog({ kind, name, data, recordings = [], notes = [], onFile, fileText, version = null }) {
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'xfer-dialog share-dialog';
    document.body.append(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    // Typing a version's name mustn't reach the page's shortcuts (Space plays, M mutes…).
    dlg.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
  }
  const what = kind === 'song' ? 'song' : 'sound';
  dlg.innerHTML = `<h3>${icon('transfer')} Share “${esc(name)}”${version ? ` <span class="share-ver">version ${version.n}</span>` : ''}</h3>
    <p class="tip">The ${what} travels inside the link${kind === 'song' ? ', with every track\'s sound' : ''}: nothing is uploaded anywhere. Whoever opens it gets their own copy to change, and can send theirs back the same way.${version ? ' When it comes back, Ostinato knows it\'s this song and shows what changed.' : ''}</p>
    ${version ? `<label class="share-label">Name this version <input class="share-name" maxlength="60" placeholder="optional, e.g. added a bridge" autocomplete="off"></label>` : ''}
    <div class="share-row"><input class="share-url" readonly aria-label="Share link" value="Making the link…"><button class="accent" data-x="copy" disabled>Copy link</button></div>
    <p class="hint share-size"></p>
    ${recordings.length ? `<p class="share-warn">It uses ${recordings.length === 1 ? 'a recording' : `${recordings.length} recordings`} (${recordings.map(esc).join(', ')}), which ${recordings.length === 1 ? 'doesn\'t' : 'don\'t'} fit in a link: opened from the link, what plays ${recordings.length === 1 ? 'it' : 'them'} is silent. To send ${recordings.length === 1 ? 'it' : 'them'} too, download the ${what} as a file and send that.</p>` : ''}
    ${notes.map(n => `<p class="hint">${esc(n)}</p>`).join('')}
    <div class="xfer-row">
      ${onFile ? `<button class="${recordings.length ? 'accent' : 'ghost'}" data-x="file">${esc(fileText || 'Download as a file')}</button>` : ''}
      <span class="spacer"></span>
      <button class="ghost" data-x="close">Close</button>
    </div>
    <p class="xfer-msg"></p>`;
  const msg = (text, cls = '') => { const el = dlg.querySelector('.xfer-msg'); el.textContent = text; el.className = `xfer-msg ${cls}`; };
  const input = dlg.querySelector('.share-url'), copy = dlg.querySelector('[data-x="copy"]'), nameBox = dlg.querySelector('.share-name');
  const label = () => nameBox?.value.trim() || '';
  // Once shared, the version goes into the song (again with a new name, if it's changed since).
  let recorded = null;
  const record = () => { if (version && recorded !== label()) { version.record(label()); recorded = label(); } };
  const said = () => (version ? ` It's version ${version.n} of this song now: Save keeps that.` : '');
  dlg.onclick = async e => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x === 'close') dlg.close();
    else if (x === 'copy') {
      input.select();
      try { await navigator.clipboard.writeText(input.value); record(); msg(`Copied. Paste it into a message or an email.${said()}`, 'ok'); }
      catch { msg('Couldn\'t copy by itself: the link is selected, press ⌘C.', ''); }
    } else if (x === 'file') {
      try { const text = await onFile(label()); record(); msg((text || 'Downloaded.') + said(), 'ok'); } catch (err) { msg(`Couldn't download it: ${err.message}`, 'err'); }
    }
  };
  input.onfocus = () => input.select();
  input.oncopy = () => { record(); setTimeout(() => msg(`Copied.${said()}`, 'ok')); };
  let making = 0;
  const make = async () => {
    const mine = ++making;
    try {
      const doc = version ? version.make(label()) : data;
      const url = await shareLink(kind, doc);
      if (mine !== making) return;
      input.value = url;
      copy.disabled = false;
      dlg.querySelector('.share-size').textContent = `The link is ${kB(url.length)} (the ${what} is ${kB(JSON.stringify(doc).length)} before it's compressed).`
        + (url.length > 30000 ? ' That\'s long: some messengers cut links this long short, so a file may be safer.' : '')
        + (shareBase() === PUBLIC_URL && !STATIC ? ' It opens the online version.' : '');
    } catch (err) { input.value = ''; msg(`Couldn't make a link: ${err.message}`, 'err'); }
  };
  if (nameBox) { let t = 0; nameBox.oninput = () => { copy.disabled = true; clearTimeout(t); t = setTimeout(make, 250); }; }
  dlg.showModal();
  await make();
}
// What changed in a version that came back (seq/songdiff.js's list), to read; it's already taken.
let chDlg = null;
export function openChangesDialog({ title, intro, changes }) {
  if (!chDlg) {
    chDlg = document.createElement('dialog');
    chDlg.className = 'xfer-dialog changes-dialog';
    document.body.append(chDlg);
    chDlg.addEventListener('click', e => { if (e.target === chDlg || e.target.closest('[data-x="close"]')) chDlg.close(); });
  }
  const group = (head, rows) => (rows.length ? `<h4>${head}</h4><ul>${rows.join('')}</ul>` : '');
  const item = (name, list) => `<li><b>${esc(name)}</b>: ${list.map(esc).join('; ')}</li>`;
  chDlg.innerHTML = `<h3>${esc(title)}</h3><p>${esc(intro)}</p>
    ${changes.count ? '' : '<p>Nothing in the song changed.</p>'}
    ${group('Song', changes.song.map(c => `<li>${esc(c)}</li>`))}
    ${group('Tracks', changes.tracks.map(t => item(t.name, t.changes)))}
    ${group('Sections', changes.sections.map(x => item(`Section ${x.name}`, x.changes)))}
    <p class="tip">It's open now, unsaved: change whatever you like, then Save, or Share to send yours back.</p>
    <div class="xfer-row"><span class="spacer"></span><button class="accent" data-x="close">OK</button></div>`;
  chDlg.showModal();
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
