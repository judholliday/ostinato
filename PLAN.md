# Ostinato: planned work

Agreed with the user, not built yet. Move an item into the notes for its area (`docs/notes/`) once it's built; older "see CLAUDE.md, …" references below now point to those files. ☁︎ = can be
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
16. ~~**Takes as lanes**~~ (done 30 Nov 2026, with 18, as `docs/recording-design.md`: a loop region of any beats, one ● Rec, takes saved in the song; notes in docs/notes/song.md): while recording over the loop region, each pass is a thin lane under the
    track's row, lined up with the bars; picking one puts it in the cell (today's takes, shown where
    they happen). Original and Keep stay.
17. ~~**Loop patterns goes**~~ (built Nov 2026; the user found the switch irrelevant): Arrange always plays the song
    (or the section on ⟳ Loop it, ⌥L); switching live is the Jam view's job. The pattern buttons went with it.
18. ~~**● Rec is the one way to record in Arrange**~~ (done 30 Nov 2026; see `docs/recording-design.md`): over the loop region it makes takes; otherwise it
    writes into the cell under the playhead as now. Arm says which track.

## Simple enough for a pianist who isn't good at computers (review Dec 2026)

For the user's dad (79, a good pianist). Built Dec 2026: keys as played, a keys track first, Click to turn the sound on, sound on the Library, piano first in searches, the welcome page. Proposed, not agreed yet:

- **A Piano view** on one page: the piano lighting up, large Record, Stop and Listen buttons, about eight sounds as tiles, My recordings in plain words (more than 50 takes; a 4 s pause shouldn't split a piece), gentle backings to play along with, and opening there every time. Sketch it for the user first.
- Fewer buttons on Song's first screen (Export, Versions, Delete, Transfer, Swing and Scale into one menu); a Large text size; plain words for MIDI, CC and Sound out; a shorter Setup with the rest under Advanced; hide the XL tools online.

## Richer factory sounds (agreed Nov 2026)

The user found many factory sounds plain (two oscillators, filter, amp, reverb; the strings especially) and wants richer ones, more granular, stutter and ambient sounds, better kits, and the best ones easy to find. Order chosen: granular and ambient first.
1. ✓ Granular and ambient: Granular modulation, Stutter sync/reverse/fade, the Grains in Motion collection (10 sounds). Next here: more factory samples to make clouds from (bowed metal, breath, choir, crowd, rain), playable ambient sounds with the macros set to Freeze, Scatter and Blur.
2. Modules first (the user, Nov 2026: improve the modules before making new sounds). ✓ Drift, oscillator FM input (poly-mod), Sync, the analog ladder filter with drive. ✓ The rest of the review (the user: "All of the list"): the lush reverb (a modulated feedback-delay network), LFO Restart free, the Key and Random sources, oscillators starting at a random point (with Drift or unison), noise colours, Envelope Loop and Attack shape (also on the Amp), the Tape effect, Ensemble on the chorus, curves, Tone and Level on the voice Drive, and audio-rate modulation (a note's sound moving a cutoff, a pitch or a level). Demo WAVs in `recordings/modules2-2026-11-28/`; the user hasn't heard them yet.
   ✓ Then the plain strings, pads and brass rebuilt as families (Nov 2026): the nine plain ones rebuilt under their own names (so songs, collections and the Demo keep them) plus six new variations, in the new collection Strings, Pads & Brass. A/B files in `recordings/families-2026-11-28/`; not judged by ear yet.
3. Kits: ✓ a Ring layer on drum pads (struck modes: drum head, bar, plate, bell, glass, tube, string) and Vary (each hit a little different, softer hits darker); ✓ two modelled rock kits (Rock Kit, Garage Kit) and four found-object kits (Workshop, Toy Box, Bathroom, Scrap Metal), collection Kits: Rock and Found Objects. Demos in `recordings/kits-2026-11-28/`; not judged by ear yet. Still to do: the rock kit from freely licensed samples (needs a licence-checked source; CC0 or CC-BY, downloaded only with the user's OK), to compare with the modelled one.
   ✓ Analog Life (Nov 2026): 13 sounds built on the new modules (sync, poly-mod, audio-rate modulation, clean PWM, looping envelopes, free LFOs, fold, tape). Demos in `recordings/analog-life-2026-11-28/`.
   ✓ Leads & Keys with Character (Nov 2026): 12 leads and keys. Demos in `recordings/leads-keys-2026-11-28/`.
   ✓ Further Out (Nov 2026; the user wanted strange sounds over standard ones): a Frequency shifter effect and a Chaos source (per note and global), and 16 sounds built on them and on what the other collections don't do. Demos in `recordings/further-out-2026-11-28/`. Not heard by the user yet.
   ✓ Prophet-5, 1978 (Nov 2026): the 38 factory programs from the patch sheets as Ostinato Synth sounds (`tools/prophet/tolab.mjs`), the user wanting musical sounds over strange ones. Demos in `recordings/prophet5-2026-11-28/`. ✓ Panel knobs: eight controller knobs laid out like the Prophet's panel (cutoff, resonance, env amount, env decay, attack, release, Osc B fine, Poly-Mod), learned once in Setup. Later: a Prophet-style panel view in the Lab. ✓ Juno-60 (56), Juno-106 (128, private), Polysix (64) and Minimoog (49, private) built the same way, each with its panel. ✓ Library reorganised into From, Style and Character, each A–Z (the day-named collections became Character tags; your own tags in the Lab's ☆ Collections). Later: editing tags in the Library tab.
4. Finding them: a Showcase collection at the top, plain sounds pruned or hidden once replaced, macros set by hand on showcase sounds.

## Sharing (agreed 2026-11-29: take turns)

The user confirmed on 2026-11-29: people work together by **taking turns** (send a song or sound,
the other person changes it and sends it back), not by playing live. Collaborators use the online
(travel) version only. Details and the step 3 proposal: `docs/sharing.md`.
1. **Installable app** (built Nov 2026): `manifest.webmanifest` beside `sw.js` with the app icon, so
   Chrome offers Install (own window, Dock icon); installed, it's offered for opening `.json` files
   (Transfer exports, songs and sounds), which go to the Transfer dialog. Not done: a **folder of
   your own** via the File System Access API (songs and sounds saved as files in a folder you pick,
   e.g. one in Dropbox or iCloud), remembered by an installed app. ☁︎
2. **Share links** (built Nov 2026): **Share…** in Song and the Sound Lab puts the song (every
   track's sound included) or sound in the link's fragment (after `#`, never sent to the web
   server), opened unsaved with what you had one Undo away. Measured: the Demo 4.9 kB, songs made
   from collections 6–7.4 kB, single sounds 0.4–2.4 kB (median 1.2). Recordings don't fit: the
   dialog names them and offers a file (a Transfer bundle) instead. Checked in the travel version in the browser; not tried by the user yet.
3. **Versions that come back** (decided 2026-11-29, see `docs/sharing.md`): a shared version is the
   "official" one, separate from your own versions as you work; no names of people, an optional name
   for the version; opening a newer one shows what changed and you take it. **Built Nov 2026:** song
   `id` and `shared` versions, the Share dialog's version and name, a newer version opening over your
   song with a What changed list, "v3" on Library rows, and **your own versions** (Song's Versions
   list: each save, share and 10 minutes of unsaved work, in this browser). **Not built:** versions
   of sounds; merging pieces and a branching model (ideas for later). ☁︎
4. **A shared sound library**: needs somewhere common to store sounds. Start with share links for
   single sounds and a curated library read from a public repo (sounds are 0.4–7 kB each); a hosted
   service (sign-in, upload, browse) once people use it. That same service could host songs (a link
   that always opens the latest version, history, comments, audio of hardware parts).
   **Started Nov 2026 (the user chose pull requests to the public repo over a sharing site):**
   `sounds/community/` loaded as the collection Community, with a check in labtest, a download
   (now in the Sound Lab's Share dialog) and README's Contributing a sound; the format is written down in
   `docs/sound-format.md`, newer files say so, and `tools/fingerprint.html` catches engine changes
   that change saved sounds. Share links for single sounds came with step 2. Not done: a way to see a contributed
   sound's credit outside the Lab (Library rows don't show the author).

## Mixing and output (agreed 2026-11-29; steps 1–4 built)

Song's mixer today: level, pan, reverb and delay sends, ducking per track; one shared hall and one
delay; a master rack, the Perform pad and a DynamicsCompressor "limiter" (−3 dB, 20:1, which also
adds make-up gain); the XL gets level and pan as CC 7 / CC 10 only; Render song keeps peaks ≤ 0.99
and writes 24-bit WAV. Order below: each step builds on the one before (1 → 6 uses 1's loudness
measure, 4's buses and 5's XL strip use 3's channel strip). Steps 1–4 and 6 are ☁︎ except where
they touch the XL; 5 needs the Mac, the XL and the Scarlett.

1. ~~**Loudness you can see and aim for**~~ (built Nov 2026: see CLAUDE.md, Output: limiter and
   loudness). A true-peak limiter at −1 dBTP everywhere the old compressor-limiter was, the Output
   strip (short-term LUFS, song so far, true peak, limiter reduction) and Render's loudness target.
   The open questions about it were answered by default: the target starts off (as mixed); songs that
   hit the limiter render about 1 dB quieter than before (the Demo −9.8 → −11.1 LUFS).

2. ~~**Render options**~~ (built Nov 2026: see CLAUDE.md, ⤓ Render song). Sections from … to,
   ending (ring out / cut / loop), stems as heard or before the master, WAV 24/16-bit into
   recordings or a downloaded .m4a, 48 / 44.1 kHz. Not done: .m4a files in the Library (recordings
   are WAV only), rendering hardware tracks (step 5).

3. ~~**A channel strip on every computer track**~~ (built Nov 2026: see CLAUDE.md, Channel strip).
   Low cut, low / mid / high EQ and Squeeze in each Mixer strip, folded to one line; pan and the
   two sends as automation targets; "Move into the strip" for racks that are only EQ and
   compression. Changed from the plan: Squeeze sits after the panner (it made mono sounds 3 dB
   louder before it) and its threshold goes to −40 dB (−30 left most tracks untouched below 50%).
   The factory racks stay: they are for the master, which has no strip.

4. ~~**More choice in shared effects, and buses**~~ (built Nov 2026: see CLAUDE.md, Shared effects
   and buses). The shared reverb is any Lab reverb type or Shimmer, the delay Echo (as before),
   Ping-pong or Tape; old songs sound the same (checked against the old mixer). Up to four buses
   with a channel strip, rack, level, pan and mute; stems per bus. Not done: a third send.

5. **The XL in the mix** (Mac only: the XL into the Scarlett's input 2)
   - Setup's microKORG XL section: "Its sound comes in on" (audio input and channel; Scarlett input 2
     = channel 2), and the delay measured as Recent playing does now (move `latency` into
     core/settings.js so both use one figure). index.html's Song frame gets `allow="midi; microphone"`.
   - Song opens the input (`AudioIn`, no processing) when a song has an XL track and the setting is
     on, and puts it through **one XL strip** in the Mixer (the XL plays one sound at a time, so one
     strip, named with the XL tracks it carries): channel strip, rack, pan, sends, ducking, bus,
     meter; level stays CC 7 so the XL's own level isn't doubled. **Monitor through Ostinato** on
     that strip: on, the Scarlett's direct monitoring must be off (Setup says so) and you hear the XL
     a few ms later (measure the round trip: Chrome's input + output buffers at 48 kHz); off, the
     strip only meters and records.
   - Render song with XL tracks: a live pass first (the song plays in real time, the XL recorded,
     cut at the measured delay, as Capture's .wav export and Print stems do), then the recording
     goes through the XL strip in the offline render so the mix has everything. Stems of several XL
     tracks need a pass each (solo). Print stems in Recent playing then becomes redundant for XL
     tracks: remove it there once this works.
   - Test with `tools/listen.py` and the real synth: alignment within 1 ms of the computer tracks,
     no doubling, levels.

6. ~~**Help with balance, and a mono check**~~ (built Nov 2026 for computer tracks: `js/seq/balance.js`, the Output strip's Stereo meter, Mono and Balance…; the level is anchored on the median of where tracks already are rather than on the drums, so a quiet drum track doesn't pull everything down; offsets not yet tuned on the starter songs; the XL's strip waits for 5) ☁︎ (hardware once 5 is in)
   - **Balance…** on the Mixer: renders each audible computer track offline over the song's fullest
     section (8 bars at most, so it takes seconds), measures short-term loudness, and proposes levels
     from role offsets (drums the reference, bass about −1 dB, lead −3, chords −5, arp −6, pad −8,
     spot effects −10; the numbers to be tuned on the factory collections' starter songs). Shows a
     list "Bass 100 → 86 (−2.1 dB)" with Apply (one undo step) and Cancel; never applied by itself.
     The XL's strip is measured from a short live pass once 5 exists.
   - Master: a correlation meter (+1 mono … −1 out of phase) and a **Mono** key that sums the mix
     to mono while lit (a listening check, not saved), so wide sounds that vanish on a phone show up.

Open question before step 5: whether hearing the XL through Ostinato a few ms late is acceptable or
the strip should only record and meter.

## More ideas, not ordered

- ~~**The Library, reworked**~~ (Nov 2026, `docs/library-review.md`: opens on Yours, short left side with your collections, sound menus Type / From / Style / Character, the XL's factory sounds hidden behind a switch, one button and ⋯ per row, choose several, Remove with Undo, collections made and filled here). Possible next: hear a sound or pattern from its row; your own tags edited here.
- **A ⌘K palette** (the user's idea, Nov 2026): a first version is built beside the picker (`js/core/palette.js`, docs/command-palette.md): search over songs, sounds, patterns, clips, recordings, your collections and commands, recent things first; the XL's sounds only while it's connected. Next, once the user has used it: replace the Song tab's Open… and the two Browse… buttons with it, and maybe the Library's search; keep the pickers that choose *for* a place (track sound, pattern library, samples, + Add module). Not yet: hearing a sound from its row, Use on the selected track, searching inside a song.
- Chord and key detection of Capture takes ("what did I play?"), and turning them into a chord track.
- Scenes: launch a row of patterns across tracks at once, mapped to MPK mini pads.
- ~~A performance effects pad~~ (built Nov 2026: see CLAUDE.md, Perform pad). Possible next: record
  pad moves as automation lanes, play it from the MPK mini's joystick or knobs, more pad effects
  (tape stop, gate, flanger). ☁︎
- Chop to pads: slice a recording at its hits onto a drum kit's pads. ☁︎
- A vocoder in the Sound Lab using the microphone.
- **AI bandmate** (design `docs/bandmate-design.md`, proposed 21 Dec 2026, questions open): Suggest a part… for a track and a stretch of the song: three parts written to what plays there, as lanes to try like takes; replaces the pattern menu's Ask the AI…. Step 1, takes used on tracks that follow the chords keep their notes, fixed 23 Dec 2026.
- **Make a sound from a recording** (audio matching; design `docs/sound-match-design.md`, answered 15 Dec 2026 (records first, one note first; the default length of a run still open). Step 1, **Compare**, built 15 Dec 2026; step 2, **Breed toward a recording**, 21 Dec 2026; step 3, From a recording in Ask AI, is paused for the AI bandmate): a sound print (pitch, loudness shape, bands, harmonics, noise, movement) and a match score; Compare and Breed toward a recording (no AI, ☁︎); then From a recording in Ask AI, rounds of propose → render → measure → refine; later several notes, drum hits, and the XL as the target.

## Left over from earlier work

- Free-time takes (sequencer stopped) have no backing (by design).
- Capture's take editor and backing chunks count 4/4 bars.
- The ⤓ .wav live pass (XL parts recorded through the audio input) hasn't been tried on hardware.
