# Ostinato: planned work

Agreed with the user, not built yet. Move an item into CLAUDE.md's notes once it's built. ☁︎ = can be
built in a cloud session on the public repo (no hardware or user data needed).

## Order agreed (Oct 2026)

1. ~~Mixing~~ (built Oct 2026: see CLAUDE.md, Mixer and Render song).
2. ~~Chord track~~ (built Oct 2026: see CLAUDE.md, Chord track).
3. ~~Piano roll~~ and the **arrangement timeline** with fills and automation lanes (built Oct 2026:
   see CLAUDE.md). Possible next: chords per section on the timeline, more automation targets
   (sends, pan, effect settings). ☁︎

## Jam tab: next (agreed Nov 2026, after the first version)

- ~~→ Sequencer~~ (built Nov 2026: see CLAUDE.md, Jam notes).
- ~~Sequencer → Jam~~ (built Nov 2026: sections ↔ moments, see CLAUDE.md). Possible next: the Jam on the Sequencer's clock, playing along with a song instead of a copy of it.
- ~~Macro knobs~~ (built Nov 2026: see CLAUDE.md, Macros). Possible next: hand-written macros for the
  factory sounds that deserve better than the automatic ones, macro sliders on Sequencer tracks, a
  fourth knob for level, macros as automation targets. ☁︎
- ~~Loop, Clear, layers and moments from the controller~~ (built Nov 2026: Pads). Possible next: moments on keys, layers 5–8 and moments 5+ as pad actions, pads that light up.
- Loop the last 1 / 2 / 4 / 8 bars (the clock running), for when you played longer than you meant.
- Other time signatures; XL and MIDI gear as a layer's sound; audio of a jam (render or record).

## Simplifying the app (agreed Nov 2026)

The app grew one feature at a time, so the same idea now lives in several places: two song models
(Sequencer, Jam) with their own clocks and saving; three ways to record what you play (● Rec, Loop,
Capture); four ways to find a sound; saved things spread over menus and tabs; a MIDI in menu, undo
and save model per page. The aim is **three places instead of five tabs**, plus a top bar shared by
all of them:

- **Song**: one song, two views: **Arrange** (today's Sequencer) and **Jam** (today's Jam working on
  the same song: layers = tracks, loops = patterns, moments = sections).
- **Sounds**: the Sound Lab and Instruments together; the XL is one more source of sounds.
- **Library**: everything saved, browsed and picked the same way everywhere.
- **Top bar**: transport, one setup (MIDI, audio, knobs, pads), and a Recent playing drawer (takes).

Each phase is useful on its own and later ones build on it. Check with the user at the end of each
phase before starting the next; phase 4 needs a written design agreed first.

### Phase 1: one setup, one way of saving, quieter pages ☁︎
1. ~~**Setup in the top bar**~~ (built Nov 2026: the keyboard you play, the computer keyboard's octave and the knobs; see CLAUDE.md, `core/settings.js`. Still to move there: audio in, outputs and clock, the sound-out delay, the Jam's pads.) (`core/settings.js`, localStorage + the `mkxl` channel): keys in, XL and
   other outputs, audio in, the sound-out delay, computer keyboard, Tone/Mood/Shape knobs, Jam pads.
   Pages read it; the per-page MIDI in menus go (Capture keeps its own "from" only if it needs it).
2. ~~**One save model**~~ (built Nov 2026: Sequencer, Jam, Sound Lab; see CLAUDE.md, `core/history.js`; Capture and the XL editor have no documents of this kind). every document (song, jam, sound) keeps its working copy automatically, the
   name shows whether it's saved, Save names and keeps it, Revert goes back to the saved one. Same
   keys and undo depth everywhere. Old working copies keep loading.
3. ~~**Quieter pages**~~ (built Nov 2026: Setup → Show tips; see CLAUDE.md, `core/tips.js`): the instruction sentences on panels move into ? popovers; a Show tips setting
   (on for a first visit, for people trying the online version). Every tab audited.

### Phase 2: the Library ☁︎
4. ~~**One list of everything**~~ (built Nov 2026: `core/library.js`, see CLAUDE.md; favourites and recent are per browser for now) (`core/library.js`): songs, sounds (Lab, XL presets, racks), patterns
   and clips, recordings, jams, with type, tags, collection, source (factory / mine / shared later),
   favourites and recently used. Builds on `core/catalog.js` and the sound picker.
5. ~~**One picker**~~ (built Nov 2026, `core/picker.js`: sounds everywhere, XL Browse, Open in the Sequencer and Jam, recordings, the pattern library; the Sound Lab's sidebar library stays, the user's choice for now) for every "choose a …": the sound picker made general. It replaces the Sound Lab's
   sidebar library, the XL Browse panel on Sequencer tracks, the track library's sources, the Open
   menus and the sample menus.
6. ~~**Library view**~~ (built Nov 2026: the Library tab, `library.html`, and Recent playing, the old Capture page as a drawer from every tab; still to come: editing tags and collections in the Library, and moving Print stems, audio recording and Sample the XL out of the drawer with phases 3 and 4) for managing (rename, delete, tags, collections, export). **Recent playing**:
   Capture's takes in a drawer reachable from every tab (Keep, Open, Put into a song). What's left of
   Capture moves where it's used: Print stems and audio recording to Song, Sample the XL to Sounds;
   then the Capture tab goes.

### Phase 3: Sounds = Sound Lab + Instruments
7. ~~**One Sounds view**~~ (built Nov 2026: Sounds = the Sound Lab and the XL editor with a switch, Browse across both, the XL's connection in Setup, ✦ Ask AI for Ostinato Synth sounds beside the XL's AI Designer; see CLAUDE.md): the sound being edited, whatever plays it; an XL sound opens the XL editor
   inside it; connection status lives in the setup. One place to ask the AI for a sound.
8. ~~**Edit a track's sound in place**~~ (built Nov 2026: ✎ Edit on Sequencer tracks and Jam layers, `core/editsound.js`): Edit sound on any track or layer opens Sounds linked to it (the
   link bar that exists), the same from every page.

### Phase 4: Song = Sequencer + Jam (design first)
9. ~~**Design**~~ (agreed Nov 2026: `docs/song-design.md`): how the song model takes what the Jam needs (loops of their own lengths and starting
   points, several loops stacked on a track, Loop after the fact), and what the Jam view looks like
   on a song. Agreed with the user before building.
10. ~~**Jam view on the song**~~ (built Nov 2026: Arrange | Jam in the Sequencer page, `js/seq/jamview.js`, `js/seq/loops.js`; see CLAUDE.md, Jam notes): Loop writes into the current section; moments are the sections; one
    clock (the sequencer's engine); → Jam / → Sequencer are no longer needed.
11. ~~**Old jams** open as songs (jamToSong); new jams are saved as songs~~ (built Nov 2026; the Jam tab is gone).
12. ~~**Selected-thing panel in Arrange**~~ (built Nov 2026: see CLAUDE.md, Track header and the selected-thing panel; the pattern buttons stayed on the track, for switching while playing): select a track, section, pattern or note and its settings
    show in one side panel; track headers shrink to name, mute, solo and sound.

### Phase 5: names and first steps ☁︎
13. ~~Tabs **Song / Sounds / Library**; views Arrange / Jam; one list of terms (in CLAUDE.md) used in
    every label and tooltip~~ (built Nov 2026: CLAUDE.md, Words used in the app; README updated).
14. ~~A short first-run path for newcomers: pick a kind of music → a song → jam over it~~ (built Nov 2026: CLAUDE.md, First run).

### Phase 6: Arrange as one song timeline with one editor (agreed Nov 2026)
Why: recording takes over a section, the user couldn't see where they were in the song. Arrange mixes
a loop view (each track's stack of grids showing its lit pattern, the pattern buttons, Loop patterns)
with a song view (the timeline), and the grids don't know about the song: they show "pattern B,
steps 1–32", not "Chorus, bar 6 of 8". Like Ableton, the loop way of working belongs in the Jam view
and Arrange should be the song. The user edits mostly one track at a time, so one editor replaces the
stack.

15. ~~**The timeline as the main view, one editor below it.**~~ (built Nov 2026: see CLAUDE.md, Arrange = the timeline and one editor. The selected-thing panel went too, at the user's word: the track's settings are a column in the editor, a section's show in its place. Not yet: dragging a loop region of any bars; the loop is still ⟳ Loop it on one section, drawn as a band on the ruler.)
    - A row per track, a column per section; each cell draws its notes small (enough to see every
      part at a glance).
    - Each row starts with the track's controls: name, sound, ✎, Arm, M, S (the header rows go).
    - A playhead across the whole song; dragging on the bar ruler sets a loop region (whole bars,
      not tied to one section; ⟳ Loop it on a section sets the region to it).
    - Clicking a cell opens it in **one editor** under the timeline (drum lanes, piano roll or
      blocks, as now), headed with track, section, pattern and bar ("Bass · Chorus · pattern B ·
      bar 3 of 8"). Its playhead is the song's. It stays on the cell clicked; a Follow switch moves it
      with what plays on that track.
    - A pattern played by several sections stays shared: the editor says where else it plays ("also
      in Verse 2") and offers **Just this section** (a copy).
    - The selected-thing panel stays on the right, showing the clicked cell's track and section.
    - The Tracks stack goes. Check with the user after this step before the rest.
15b. **No settings column** (agreed Nov 2026 after a fresh UX review; the user found the column confusing on either side, a popover for track settings arbitrary, and three stacked rows crowded). Each control goes on the thing it changes, in small steps:
    1. ~~What leaves Arrange~~ (built Nov 2026): Keys play the track, Send clock and XL sound follows → Setup; Vol and track FX → the Mixer; Follow → the editor's heading. (Loop patterns → the Jam view is step 17.)
    2. Out/channel/program into the sound picker: the row's sound chip is the one sound control.
    3. ~~Drop the Blocks view~~ (built Nov 2026; the user doesn't use it): melodic tracks always show the piano roll, drums the lanes, note pools keep blocks; the step editor's keyboard and kit went (the pool's keyboard is in the pool panel). The picked step's settings show in a strip above the grid (Esc or ✕ puts it away) until step 4's pattern line exists to replace.
    3b. (built Nov 2026, after the user found the column and the roll's scroll-trapping confusing, and couldn't find + Section): the column went into two menus in the editor's heading, **Track ▾** and **Pattern ▾** (labelled rows, not icons); **+ Section** and **Duplicate** under the timeline; right-click menus on boxes, section names and track rows; ⌘C / ⌘V box copy and paste (a silent or shared box gets a new pattern), ⌘D / ⇧⌘D, M; the roll takes the wheel only with ⌥ and has a bar/beat ruler and clearer notes. Steps 4 and 5 below are mostly covered by this; revisit after the user tries it.
    4. A pattern line above the grid: Length, Fit, one Ideas… button for 🎲 / mutate / AI / library / save, Quantize timing only when needed; Copy/Paste/Clear in a small ⋯ and as keys; takes in the editor's heading.
    5. Clicking a track's name opens a thin strip under its row: name, role, Rate, Feel, Steps/Note pool, Remove. The column goes. Check with the user: does it feel like another stacked row?
    6. A section's settings as a thin bar on the ruler (name, bars, time, duplicate, move, remove); the Plays and Fill lists go (a box's Plays menu gets Fill); click/drag on the ruler for play-from and the loop region.
16. **Takes as lanes**: while recording over the loop region, each pass is a thin lane under the
    track's row, lined up with the bars; picking one puts it in the cell (today's takes, shown where
    they happen). Original and Keep stay.
17. ~~**Loop patterns goes**~~ (built Nov 2026; the user found the switch irrelevant): Arrange always plays the song
    (or the section on ⟳ Loop it, ⌥L); switching live is the Jam view's job. The pattern buttons went with it.
18. **● Rec is the one way to record in Arrange**: over the loop region it makes takes; otherwise it
    writes into the cell under the playhead as now. Arm says which track.

## Sharing (discussed Nov 2026, not agreed yet)

Assumed: collaborators use the online (travel) version only. Proposed order:
1. **Installable app**: a web app manifest beside the existing `sw.js`, so Chrome offers Install
   (own window, Dock icon). With it, **file handlers** (double-click a `.ostinato` file to open it)
   and a **folder of your own** via the File System Access API (songs and sounds saved as files in a
   folder you pick, e.g. one in Dropbox or iCloud), remembered by an installed app. ☁︎
2. **Share links**: the song compressed into the link's fragment (after `#`, never sent to the web
   server). Measured: the Demo is 3.5–4.3 kB in a link, the user's songs 1.1–5.2 kB, including every
   track's sound. Recordings and samples don't fit; those songs go as a file. ☁︎
3. **Versions that come back**: a song id and a list of versions with who made them; opening a newer
   version of a song you have shows what changed by track and section, to take or leave. ☁︎
4. **A shared sound library**: needs somewhere common to store sounds. Start with share links for
   single sounds and a curated library read from a public repo (sounds are 0.4–7 kB each); a hosted
   service (sign-in, upload, browse) once people use it. That same service could host songs (a link
   that always opens the latest version, history, comments, audio of hardware parts).

## More ideas, not ordered

- Chord and key detection of Capture takes ("what did I play?"), and turning them into a chord track.
- Scenes: launch a row of patterns across tracks at once, mapped to MPK mini pads.
- ~~A performance effects pad~~ (built Nov 2026: see CLAUDE.md, Perform pad). Possible next: record
  pad moves as automation lanes, play it from the MPK mini's joystick or knobs, more pad effects
  (tape stop, gate, flanger). ☁︎
- Chop to pads: slice a recording at its hits onto a drum kit's pads. ☁︎
- A vocoder in the Sound Lab using the microphone.

## Left over from earlier work

- Free-time takes (sequencer stopped) have no backing (by design).
- Capture's take editor and backing chunks count 4/4 bars.
- The ⤓ .wav live pass (XL parts recorded through the audio input) hasn't been tried on hardware.
