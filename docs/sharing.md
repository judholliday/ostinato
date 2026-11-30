# Sharing: taking turns on a song

**Decided (the user, 2026-11-29):** people work together by **taking turns**, not by playing live.
You send a song or a sound, the other person changes it and sends it back. Collaborators use the
online version (GitHub Pages); there is no server of ours, so links and files must work without one.

The plan has four steps (`PLAN.md`, Sharing). This file records what was built for steps 1 and 2,
and a design for step 3 that is **proposed, not agreed yet**.

## Built (Nov 2026)

### Share links (step 2)

- **Share…** in Song's file bar and in the Sound Lab's file bar (where Download was; Download is now
  in the Share dialog). The dialog shows the link with **Copy link**, how long it is, and a file to
  download instead.
- The link is `https://<online version>/#song=<text>` or `#sound=<text>`. The text is
  `{format: 'mkxl-share', version: 1, kind, data}` as JSON, compressed with `CompressionStream`
  (`deflate-raw`) and written in base64url. Everything after `#` stays in the browser: the web server
  never sees the song. `data` is the song or sound exactly as it is saved, so a link opens in any
  later Ostinato the way a saved file does (`docs/sound-format.md`).
- Links made at home (localhost) point at the online version, `PUBLIC_URL` in `js/core/share.js`;
  made in the online version, they point at the address it's running from.
- Opening one: `index.html` holds the text (`window.takeShared(kind)`), shows Song or the Sound Lab,
  and puts the tab's own name back in the address (a reload doesn't open the link again). The page
  takes it when it starts, or when told `{type: 'shared'}` if it was already open (a link pasted
  into the address bar). It opens **unsaved** ("not saved yet"), the way any other song or sound
  opens: what you had stays one Undo away (`core/history.js`). Save keeps it; Share sends yours back.
- **Recordings don't fit** (a second of audio is about 250 kB). The dialog names the recordings the
  song or sound uses and says that, opened from the link, what plays them is silent; its file button
  then downloads a ⇅ Transfer bundle with them in it. Factory samples come with the app and always
  work. Tracks on MIDI gear (the XL) are named too: they sound only where that's connected.
- **Files:** Transfer → Import now also takes a single song or sound file (not only bundles), so the
  Sound Lab's downloaded `.json` can be opened by whoever receives it.

**Measured link lengths** (whole link, Nov 2026):

| What | Song as JSON | Link |
|---|---|---|
| The Demo (6 tracks) | 24.4 kB | 4.9 kB |
| New song from a collection: French House (8 tracks) | 31.1 kB | 6.1 kB |
| Electro (7) | 37.6 kB | 6.0 kB |
| Disco Punk (8) | 40.2 kB | 7.0 kB |
| Post-Punk (8) | 42.4 kB | 7.4 kB |
| New Wave (8) | 42.7 kB | 7.3 kB |
| Indie Electronic (6) | 28.1 kB | 6.1 kB |
| One sound (730 factory sounds) | | median 1.2 kB, 0.4 (FM Bass) to 2.4 kB (Latin Percussion) |

Chrome takes links of up to 2 MB. Email and most messengers carry 5–8 kB links whole; the dialog
warns above 30 kB that some apps cut long links short (a cut link says it's incomplete).

### Installable app (step 1)

- `manifest.webmanifest` (name, `standalone`, the app icon as `icons/icon.svg` plus 192 and 512 px
  PNGs made from `tools/app/icon.svg` with `sips`), linked from `index.html`; with `sw.js` already
  there, Chrome offers Install in the online version (own window, Dock icon). All of it is in sw.js
  `ASSETS`.
- **File handler:** installed, Ostinato is offered for opening `.json` files (Open with… in the
  Finder; Chrome doesn't make it the default). The file goes to the Library tab's Transfer dialog,
  which asks before importing, as Import… does. `launch_handler: focus-existing`, so it opens in the
  window you have.
- Not done: a folder of your own (File System Access API).

## Step 3, versions that come back

**Decided (the user, 2026-11-29), answering the proposal's four questions:**
1. Two kinds of version. **Your own versions** are saved as you work, so you can get back to any of
   them: like undo, and there may be many. A **shared version** is the "official" one, made when you
   share. Whoever receives it doesn't see your own versions from before the share.
2. **No names of people.** At most a name for the version itself ("added a bridge"), optional.
3. Opening a newer version shows **what changed**, and you **take it** (then change whatever you
   like afterwards); no take-or-leave per change. Choosing pieces to merge, like code diffs, and a
   **branching** model for how a song takes shape are interesting ideas for later.
4. **Library rows show the version.** Not who it came from. The Library as a whole needs a UX review
   and update (a separate task).

**Built (Nov 2026), shared versions:**
- A song gets an `id` (random, 12 characters) the first time it's shared, and `shared`: `[{n, at,
  label?}]`, newest last, at most 50, one entry per share. Both are optional; normalizeSong keeps
  them; older songs and older Ostinatos are unaffected (an older Ostinato drops them on save).
- The Share dialog says which version the link is ("Version 3") and has **Name this version**
  (optional). The link carries the song with that entry; the entry goes into your song (one Undo
  step) when you Copy the link (or copy it from the box) or download the file. Save keeps it.
- Opening a song from a link whose `id` matches the open song or a saved one: it is
  compared by its `shared` list with yours:
  - **newer** (it continues your latest version): it opens **over your song**, unsaved: Save replaces
    yours with it; Revert (or Undo) brings yours back. A **What changed** dialog lists the changes,
    by song (tempo, key, chords…), by track (added, removed, sound, patterns, mix) and by section
    (added, removed, bars, what plays).
  - **both changed** since a version you both have: the same, and it says what you changed since then
    is in your saved song (Revert brings it back).
  - **the same or older**: it opens as a separate unsaved copy, saying which version you have.
- Library rows (the Library tab and Open…) show a shared song's version ("v3"); serve.py's and the
  browser's song lists carry `id` and `version` so a song can be found without opening every file.
- Code: `cleanShared`, `sharedVersion`, `newSongId`, `compareShared` in seq/model.js; `songChanges`
  in seq/songdiff.js (tests in seqtest); the dialogs in core/share.js; `openSharedSong` and
  `songWithId` in seq/ui.js. Checked in the travel version in the browser (share v1 with a name,
  save; a changed v2 opened while another song was open: over the saved song with its changes
  listed; Revert; the same v1 again opens as a copy; Library shows v1).
- Not done: a Transfer file of a song you have is still imported by name (it replaces a saved song of
  the same name, asking first), not compared like a link; sounds have no versions.

**Your own versions (built Nov 2026, the user said yes to the design).** A **Versions** button in
Song's file bar, beside Revert, lists your versions of the open song, newest first: when, why
(Saved; Shared as version N “name”; Kept while you worked; Yours, before a newer version was
opened), and what changed since the one before (`changeSummary` of `songChanges`), with Open. Open
loads it over the open song, unsaved (Save makes it the current one, Revert goes back to the saved
one, Undo to what you had). Kept in this browser (IndexedDB, `core/kv.js` key
`song.versions.<id>`) by the song's id (a song gets one at its first save or first kept version), up
to 100 a song (the oldest "working" ones go first; the same song isn't kept twice in a row). Kept:
each Save, each share (when the link is copied or the file downloaded), every 10 minutes while there
are unsaved changes (a one-minute check), and yours before a newer shared version is opened over it.
Never in a share or a file. Code: `js/seq/versions.js` (`withVersion` tested in seqtest,
`keepVersion`, `loadVersions`), `js/seq/versionsui.js`. Checked in the travel version: two saves and
an edit listed with their changes, Open and Undo, a working version after moving the page's clock
on 11 minutes. Not done: versions for sounds in the Sound Lab; a song saved under two names (or
an older shared version opened as a copy, then saved) shares one id, so their versions are listed
together.
