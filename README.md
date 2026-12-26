# Ostinato

Build sounds, record them and sequence them, in the browser. Three tabs: **Song** (build a song up by playing and looping in its **Jam** view, or write and arrange patterns in its **Arrange** view, with AI ideas, chance, ratchets and controller lanes), **Sounds** (design sounds in the **Sound Lab**, or edit the microKORG XL's) and **Library** (everything you've kept, with the factory sounds, patterns and three demo songs: ▶ hears any of them right there). **Recent playing**, a drawer on every tab, keeps everything you play, with the sound you played it on, so you can pick out the parts worth keeping as clips. Audio comes in from an interface such as a Focusrite Scarlett, or straight from Ostinato itself. It runs on this Mac with a small local server, or as a [travel version](#travel-version-no-server-works-offline) on any computer with Chrome or Edge.

Hardware synths are instruments of their own under **Sounds**. The first is the **microKORG XL** (Ostinato began as a replacement for Korg's old Sound Editor, which no longer runs on current macOS), supported in depth: a full sound editor, an AI sound designer, factory and converted preset libraries, and XL tracks in the sequencer. It talks to the synth over USB using the SysEx protocol in Korg's official *microKORG XL MIDI Implementation*.

## Start it

0. Install [uv](https://docs.astral.sh/uv/) once (`brew install uv`). It fetches the right Python and the AI packages automatically the first time the editor starts. Without it, the editor still runs on the Mac's own Python, with Claude Code as the only AI option.
1. Connect the microKORG XL by USB.
2. Double-click **`Start Ostinato.command`**. It serves the page on `http://localhost:8765` and opens it in Chrome (or Edge). Closing its Terminal window (or Ctrl-C) stops the editor. If an editor is already running, even an older version left behind, it's replaced, so starting again is always safe. **`Stop Ostinato.command`** stops it without the window.
   - **Without a Terminal window (Mac):** run `tools/make-app.sh` once. It makes **`Ostinato.app`** in this folder, which you can double-click or drag to the Dock or Applications. It starts Ostinato in the background and stays in the Dock while it runs; quitting it stops Ostinato, and a click on its Dock icon shows the page again. Messages go to `~/Library/Logs/Ostinato.log`. The app remembers where this folder is, so make it again if the folder moves.
   - From Terminal instead: `uv run serve.py` (or `python3 serve.py`) in the project folder, then open http://localhost:8765; Ctrl-C stops it. `MKXL_PORT` picks another port and `MKXL_DATA` another data folder.
   - If macOS blocks it the first time, right-click the file, choose **Open**, then confirm.
   - Safari isn't supported because it has no Web MIDI.
3. Allow MIDI/SysEx access when the browser asks.
4. On the synth, set **GLOBAL › MIDI Filter › SystemEx** to Enable. Also enable **ProgChg** if you want the editor to follow program changes made on the synth.

**Korg's factory sounds** aren't included in the public copy of this project, since they're Korg's to share. Download Korg's microKORG XL software (the Sound Editor/Librarian package) from Korg's website and copy its factory preset files (`.mkxl_all`) into the `presets/` folder; they then appear in the Presets tab. Converted libraries made by this project (Prophet-5, Juno-60, Polysix) are included. Korg's *MIDI Implementation* document, used only to regenerate `js/xl/fxdata.js`, is also on Korg's site.

The editor finds the synth automatically and loads the current program. The XL appears as four MIDI ports: **KBD/KNOB** and **SOUND** are the synth; **MIDI IN/OUT** are just its 5-pin sockets. **Find synth** picks the right pair for you. The **Help** tab inside the app covers the rest.

**Synth not found?** Quit and reopen Chrome with the synth plugged in. Chrome can silently stop passing SysEx to web pages, notably while it has an update waiting, even though notes still arrive.

## What it does

- Edits every program parameter: both timbres (oscillators, filters, amp, drive, 3 EGs, 2 LFOs, 6 virtual patches, EQ, panel knob assignments), both effects (all 17 types), the arpeggiator, scale and voice mode, and the 16-band vocoder.
- Updates the synth live as you edit. Nothing is stored until you **Write to slot**.
- Follows the synth: turning a knob on the synth, or changing programs on it, updates the editor.
- **Presets:** browse, search and audition everything in the `presets/` folder: the 512 sounds from Korg's original software (XL factory sounds, plus Korg's conversions of the microKORG and MS2000 banks), and classic synths' factory patches converted for the XL: the 1978 Prophet-5 (38), Roland Juno-60 (56) and Juno-106 (128), Korg Polysix (64) and Moog's Minimoog Sound Charts (49). The Juno-106 and Minimoog libraries aren't in the public copy: their sources allow personal use only, or require the GPL. Drop in more `.mkxl_all` or `.syx` files and they appear after a reload.
- **AI Designer:** describe a sound ("squelchy acid bass", "warm pad with slow attack") and the AI builds it, using the presets as references (and the web, where the provider can search), then sends it to the synth. Pick 1–4 variations per request. Click a sound in Recent designs to load it; your next request then modifies it ("brighter", "less echo") until you choose Start a new sound. It may only look up presets and search the web; it can't change files or run anything. Typically 10–60 seconds with a cloud model.
- **AI settings** (⚙ in the AI Designer tab) choose the AI provider for both the AI Designer and the sequencer's AI patterns:
  - **Claude Code**: uses the `claude` command with your own Claude login. No API key.
  - **Anthropic API**: an API key from [console.anthropic.com](https://console.anthropic.com/settings/keys). Default model Claude Opus 5.5.
  - **OpenAI-compatible**: OpenAI, Google Gemini, OpenRouter, or a model on your own computer with [Ollama](https://ollama.com) or LM Studio (free, but slow; choose a model that fits in memory, and in Ollama's Settings raise **Context length** to 16k or more for sound design). Web search isn't available through these.
  
  Keys are saved in `data/settings.local.json` on this computer, which is never committed; environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) work too.
- **Poly / Mono:** a badge next to the sound's name (and on every preset tile) shows whether it plays chords (**Poly**), one note at a time (**Mono**), or both (**Mono+Poly**: a Layer, Split or Multi sound with one timbre of each). Hover it for which timbre does what. The **Voices** filter in Presets shows just one kind.
- **Organizing presets:** group by type, bank or category, sort by name, and filter by type, category or bank. Types are guessed from each sound's name and settings; change any with ✎ (or Option-click a tile), including your own new types. Your choices are saved in `data/sound-types.json`.
- **My Sounds:** **Add to My Sounds** keeps any sound (an AI design or your own tweak) in a collection on this computer (`data/my-sounds/`, one `.syx` per sound). It shows as the first bank in Presets, the AI can use it as a reference, and removed sounds go to `data/my-sounds/deleted/`. **Export My Sounds as .syx** saves the whole collection as one file; **Import .syx into My Sounds** adds every sound from a file.
- **Recent designs:** every AI request and its results are saved in `data/ai-designs/` (one `.json` per request), even if the page is closed while it runs. The AI tab lists the latest; click one to load it. **✕** removes one from the list (marked in its file); **Removed** at the bottom brings it back. **Add to My Sounds** puts a sound in Presets.
- **Library:** reads all 128 programs, saves them as a single `.syx` backup, and can write a bank back.
- Opens `.syx` files and files from Korg's Sound Editor (`.mkxl_all`), and saves `.syx`, with or without the synth connected. Patches for the original microKORG use a different engine and can't be loaded.
- Lets you audition sounds with an on-screen keyboard, or with the computer keys `A`–`K`.

## Song

Switch between **Song**, **Sounds** and **Library** at the top of any page. All stay running, so the song keeps playing while you edit sounds, and Recent playing keeps everything you play. A song plays to the XL, your other MIDI gear, or sounds on the computer.

The first time you open Ostinato, a welcome page shows what it does and where things are, with a piano to try at once on your keyboard, the mouse or the computer's letter keys. Click the **Ostinato** name at the top left to see it again. **New song…** starts a song of the kind of music you choose.

Song starts empty, on one track that plays the sound open in Sounds; until you change the song, choosing another sound there changes it here too. A strip says how to begin, or plays a demo song. To take a sound into a song you're working on, press **Use in song** in the Sound Lab (saved or not), or pick it from **+ Add track** or a track's sound list, where it comes first. Your first recording on a silent part of a track goes straight into the song; over something already there, takes wait under the track for you to choose.

A song opens with your keyboard on a keys track, not the drums. On the Library your keyboard keeps playing the sound you were on last.

**Arrange** shows the song on a timeline: a row per track (its name and sound, ❄ Freeze, Arm, M and S), a column per section, and in each box the notes that track plays there, drawn small. **❄ Freeze** makes a track play a recording of itself (made in the browser, remade whenever its sound changes), so a heavy sound costs almost nothing while the song plays; its level, pan and sends stay live. A ❄ outlined in amber marks a track that's heavy to play live on this computer, and a song that's too much to play live says so, offering to freeze the heaviest tracks. On a slow computer, **Light mode** (Setup, Sound) halves the work every sound needs, at the cost of the very highest frequencies. A red playhead runs across the whole song. Click a box and it opens in the **editor** under the timeline, headed with the track, the section and where the playhead is in it ("bar 3 of 8"): the pattern fills it (a piano roll for melodic tracks, a drum grid for drums, steps for a note pool). Two menus in its heading hold the rest: **Track ▾** (name, role, sound and output, rate, feel, Steps or Note pool, Remove) and **Pattern ▾** (length, fit, new ideas, the AI, the library, copy, paste, clear). Click a note or a step and its settings (velocity, gate, chance, ratchet, timing) show in a strip above the grid; Esc or ✕ puts it away. **plays** chooses what the section plays (a pattern, silence, a new one or a copy); when other sections play the same pattern the heading says so, and clicking that makes it this section's own. With **Follow** on, the editor moves with the song. **+ Section** (under the timeline) adds an empty section at the end; **Duplicate** copies the selected one. Right-click a box (what it plays, copy, paste, make it its own, clear, duplicate the section), a section's name (play from here, loop it, rename, duplicate, move, remove) or a track (sound, rename, mute, solo, arm, remove). Keys: ⌘C and ⌘V copy the open box's pattern and paste it into another box (a silent or shared box gets a new pattern, so only that box changes), ⌘D duplicates the selected section, ⇧⌘D adds an empty one after it, M mutes the track. Scrolling over the piano roll scrolls the page; ⌥-scroll moves it up and down the notes. Click a section's name for its settings: length, what each track plays there and its fills. Chords, mixer and export are below.

- **Tracks** (up to 8): each has its own output and MIDI channel, four patterns (A–D), a step rate (1/32 to 1/4, including triplets), mute (M) and solo (S), and a **Vol** slider. For the computer sound it sets the track's loudness (100 is normal; above that boosts up to 4×); for MIDI gear it sends MIDI Volume (CC 7) when you move it, and at Play if it isn't at the default 100. Choose **Computer (test sound)** as the output to hear a track without any instruments connected; its **Sound** can be Bass, Pluck, Pad, Keys or **Drums** (a synthesised kit on the standard General MIDI drum notes, so library drum patterns play on it). Drum tracks show drum names (Kick, Snare, Hat…) on their steps.
- **Drum tracks** (named like "Drums", or using the Drums sound) show a drum-machine grid instead: one row per drum, one column per step. Click or drag along a row to add or remove hits, ⇧-click a hit to accent it, click a drum's name to hear it, and **+ Add a drum** for more rows. Click a step number for that step's settings. Drums hitting on the same step share its velocity.
- **Sounds:** a track playing the XL (its SOUND port) remembers an XL sound, shown on its **🎛** button. When playback starts, a track with no sound yet takes the one in the microKORG XL editor, and its sound is sent to the XL. Click 🎛 to send the sound and open it in the microKORG XL editor; edits you make there (or sounds you pick from Presets, or programs you change on the synth) are remembered for that track, and saved with the song. The XL plays one sound at a time, so with several XL tracks the one you last sent wins. With **Selecting an XL track in Song sends its sound to the XL** (under Setup, on by default), selecting a track (click it, or press 1–8) switches the XL to that track's sound, for quick switching while playing. Tracks on other gear have a **Prog** menu: a Program Change sent when playback starts and when you change it.
- **Browse** (next to an XL track's 🎛 button): try other XL sounds on the track while the song plays. It lists the sounds that suit the track's role (bass sounds for a bass track, and so on; choose Type: All for everything) from My Sounds and every bank in `presets/`. Click a sound, or step through the list with ↑ ↓, and it's sent to the XL at once. Nothing changes until **Use for …**; closing the browser or **Back** puts the track's own sound back.
- **Steps:** any pattern length from 1 to 64. Up to 32 steps fit on one page; longer patterns page in 32s. Each note has its own notes (several make a chord), velocity, gate, and how many steps it's held for. Drag a note's right edge to hold it longer.
- **Chance and ratchet** (in the step's settings): **Chance** below 100% leaves a step out at random, so a loop changes a little each time round; such notes have a dashed outline. **Ratchet** repeats the note 2–4 times across its length, for rolls and stutters. Both show as small badges on the note.
- **Controller lanes** (**+ Controller lane** under the selected track's steps, up to 4 per pattern): send a MIDI controller from the steps, e.g. a filter sweep. Click or drag in the lane to set values, ⌥-drag to clear. **Glide** moves smoothly between the values you set, instead of jumping. Choose the controller from the list, or click **Learn** and turn a knob on your keyboard to use whatever it sends (the XL's knobs send the controllers set in its Global settings; if Learn hears nothing, set them to send Control Changes). With **Rec** on, turning a knob while playing records it into a lane. Lanes go into exported .mid files as automation; the computer test sound ignores them.
- **Note pool:** instead of fixed notes, the steps set the rhythm and each one that fires plays the next note from the pool. Click a step to turn it on (click it again, once it's selected, to turn it off). To set the pool from your keyboard, **arm** the track (✎, or the ✎ Arm button in the pool), then play a chord, also while it plays; or click notes on the pool's keyboard. Choose the order (as played, up, down, up-down, random). With **Latch** off, it plays only while you hold keys.
- **Song:** a grid of sections. Each section has a length in bars and a pattern (or silence) for each track. Play runs the sections in order. **The loop:** drag along the bar ruler above the sections to loop any part of the song, from any beat to any beat, even across sections; **Loop it** (right-click a section's name, or ⌥L) loops a section, **Loop this box** (right-click a box) a box's bars, and **✕** on the band lets the song play through. The loop is saved with the song. To switch parts live while it plays, use the Jam view.
- **MIDI in:** notes from your keyboard (chosen under **Setup**, whose button lights green on its notes, or amber when notes arrive from another keyboard) go to the selected track. **Arm** a track (its Arm button, or double-click its header) to put notes into it: with the song stopped they fill in the selected step (hold several for a chord) and move to the next one; on a latched note-pool track they set the pool. Unarmed, playing only lets you hear the track's sound, so trying sounds never overwrites anything. Only one track is armed at a time, and arming isn't saved. **The keys you play sound on the selected track** (under **Setup**) also plays them on the track's output; turn it off if your keyboard makes its own sound (the XL does unless its Local Control is off).
- **● Rec and takes** (or press R): turn on ● Rec and press Play (Rec arms the selected track if none is). What you play on the armed track is kept as a **take**, one each time the loop comes round (or one for the whole stretch you played with no loop), in lanes under the track, where you played it. Nothing in the song changes while you record. **Click a take** to try it: it plays in place of what's there until you click it again or press Esc. **Right-click** it: **Use in** (the section it covers plays it, only over the bars it covers), **Use everywhere** (the pattern itself changes, in every section that plays it), **Add to** (on top of what's there), **Put back what was there**, **Save as pattern** (a pattern of its own to pick from Plays; ⇧-click several takes to save them all), **Split at**, **Loop these bars**, **Delete**. Drag a take's ends to crop it. Takes are saved with the song (not in share links). Knob turns with Rec on go into the playing pattern's controller lanes.
- **Click** (next to the transport): a metronome on the computer, off, while recording (the default) or always, with its own volume. **Count in one bar when recording** makes Play wait four clicks before starting when Rec is on.
- **Everything you play**, recorded or not, is also kept in **Recent playing** (see below).
- **Export .mid** (next to Delete) downloads the song as a MIDI file: its sections played once through, one MIDI track per sequencer track (muted tracks too), with swing and note pools as they sound. Drag it into Ableton Live's Arrangement view to arrange, mix and add audio there.
- **Track effects** are in the **Mixer**: each computer track's strip has its level, pan, an **FX** menu (an effect rack from the Sound Lab, with On/Bypassed and Mix) and its sends.
- **Perform** (the last strip in the Mixer): an XY pad that bends the whole mix while you hold it, then lets go. **Filter** closes a low-pass to the left and opens a high-pass to the right (up = more resonance); **Roll** repeats the beat you press on, from 1/2 at the left to 1/32 at the right, starting on the beat even if your click is a little late; **Echo throw** sends the mix into a tempo-synced echo that rings on after you let go. **Hold** keeps it on. Computer sounds only; it's heard live and in Capture's recordings of what Ostinato plays, not in Render song.
- **Send clock** (under **Setup**): sends MIDI clock and start/stop to the outputs you tick, so other gear follows the tempo. Set the XL's Clock to Auto or Ext-USB to sync its arpeggiator.
- **Scale:** dims notes outside the scale. Your keyboard plays the notes you press; with **Snap keys** on, a note outside the scale moves to the nearest one in it.
- **✨ AI** (in each track's header): Claude writes patterns for that track. Describe what you want (or leave it blank), then choose the role (bass, lead, chords, pad, arpeggio, drums), density, register, whether to start from scratch or vary the current pattern, whether to fill just this pattern or all four (A main, B variation, C fill, D breakdown), and whether it should fit the other tracks. Ask for up to 3 options. **🎲 Surprise me** in the panel asks for three varied ideas without needing a description.
- **🎲** (in the track header): an instant random pattern, no AI and no wait. It follows the song's scale and the role, density and register set in the ✨ AI panel (Auto by default). Each roll picks a rhythm feel (eighths, offbeat, 3-3-2, syncopated, galloping, driving 16ths…), builds it bar by bar with a varied last bar, and for basslines a line style (root pedal, root–fifth, octaves, walking, riff) over a chord progression; the summary says which. Click again for another: a roll never repeats the previous rhythm.
- **📚 Library** (in the track header): stock patterns for common styles (house, techno, disco, boom bap, trap, breakbeat, drum & bass, reggaeton, funk, bossa nova, dub… drums, basslines, chord progressions and pads, arpeggios, riffs, and note-pool rhythms), plus your own. It shows patterns for the track's role (choose All to see everything); search by name or style. Click one to hear it in the pattern on screen; it's moved to the song's key. **★** saves the pattern on screen to your library (`data/my-patterns/`, one `.json` each); 🗑 moves one to `data/my-patterns/deleted/`.
- **Ideas:** everything 🎲, the AI and the library come up with lands in the track's list of ideas (up to 12) and plays at once. Click a number to hear an idea, even while playing; **Original** goes back to what you had. **✓ Keep** keeps what's in the pattern and clears the list; **Put in** copies the idea you're hearing into another pattern (A–D), so you can keep several. It uses the song's tempo, swing and scale, typically takes 15–40 seconds, and runs through your Claude Code login with no tools (it only sees the song).
- **Save** keeps songs in `data/sequences/` (one `.json` per song); **Delete** moves them to `data/sequences/deleted/`. The song you're working on is also kept in the browser, so a reload doesn't lose it. Undo with ⌘Z.

Keys: Space play/stop, R ● Rec (takes), ← → move between steps, ↑ ↓ transpose (⇧ for an octave), Enter add a note, ⌫ delete, Esc put the step's settings away.

## Computer keyboard

No MIDI keyboard? **Setup** offers **Computer keyboard (A–K)**, and picks it by itself when there's no MIDI device (the Lab's keys work the same way):

| Keys | Do |
|---|---|
| **A S D F G H J K L ; '** | White keys (C up to F, an octave and a half) |
| **W E T Y U O P ]** | Black keys |
| **Z / X** | Octave down / up (shared by every page) |
| **Caps Lock** | Sustain pedal, following the Caps Lock light: on = notes keep sounding after you let go |
| **Tab** | Chord mode on/off: **A W S E D F T G** (C to G) each play a chord an octave lower, in the song's **Scale** (major chords if none is set); the keys to their right stay single notes, for a melody over the chords |
 It does everything a MIDI keyboard does: it plays the selected track's sound (with **Thru**), fills steps, records with **● Rec**, and Recent playing keeps it. To play over a sequence and keep it: **Capture → Record with the sequencer**, then play.

On a drum kit (a kit open in the Sound Lab, or a drum track selected in Song) the same keys play the kit's 16 pads in order instead of notes: **A** kick, **W** rim, **S** snare, **E** clap, then the toms, hats and cymbals up to **P**. The octave keys don't change that.

## Travel version (no server, works offline)

The same app runs as a plain website (e.g. on GitHub Pages) in Chrome or Edge, with nothing to install: **Song**, the **Sound Lab**, the **Library** and **Recent playing** (takes, clips and audio, e.g. from the laptop's microphone). It's what you get anywhere but this Mac's own server; at home, add `?static` to the address to try it. Without the server:

- **Your work is kept in that browser.** Songs, Lab instruments, patterns and recordings are saved there (IndexedDB). Clearing the browser's site data erases them, so export now and then.
- **⇅ Transfer** (top bar, on every page, home or travel) moves songs, Lab instruments, saved patterns and clips: **Export** where you've been working, **Import** the file where you're going. Songs and instruments replace ones with the same name; patterns and clips already there aren't added twice. Recordings travel separately: download them (⬇).
- **It works offline** once it has been opened online once (for a plane), and picks up changes when you're back online.
- **Not available:** the XL Sound Editor (it needs the synth) and the AI features (they need the server). A MIDI keyboard such as the MPK mini works if the computer allows USB MIDI.

## Jam view

The **Jam** view (beside Arrange, above the song) is a looper you play: no arming, no count-in. It's the same song, with the same Save and Undo.

- **Tracks** are the rows: each has its sound (click to choose one, ✎ to edit it) and level. Click a track, or press **1**–**8**, and your keyboard plays it.
- **Sections** are the song's parts. The one lit is where you are: it repeats, and what you loop goes into it. Click another (or **⇧1**–**⇧9**, **←** **→**) to go there on the next bar. **+ Section** starts a new one as a copy of this one, to build on or drop things out of; **Remove** takes this one out (Undo brings it back). Double-click a section to name it.
- **Loop** (the yellow key, or **Enter**): what you just played on the track starts repeating in this section. With nothing to play along to (an empty song, or nothing sounding here), your first hit is the one; on an empty song your first loop also sets the tempo.
- **New loops sit in the longest one:** a new loop is as long as the longest pattern playing in the section, and what you played comes back exactly where it fell against it. Play for longer and yours is twice as long. Switch **New loops** to **As long as played** for a loop from the bar you started in to the bar where you pressed.
- **Stack:** play again on the same track and press Loop to put another loop on top. **✕** on a loop removes it.
- **Clear** (orange, or **Backspace**): forgets what's waiting; with nothing waiting, removes the track's newest loop here. **M** mutes a track. **⌘Z** undoes anything.
- **Timing:** every loop remembers exactly what you played. Click a loop and choose **As played**, **Light** or **Tight**, and the grid; **Q** steps through them. **Timing help** sets what new loops start with.
- **Merge:** ⇧-click two or more loops on a track, then **Merge** (in the loop timing strip): they become one loop that sounds the same, so the row is tidier.
- **● Rec** in the Jam view keeps one long take of what you play on the selected track until you stop (Loop still works as usual). In Arrange it lies under the track, from where you began; right-click it to **Make a section from it** (a new section after this one, where the track plays your take and the others what they play here), **Cut into passes** (a take each time round), save it as a pattern, split or crop it.
- **Pads:** set pads or buttons on your controller to Loop, Clear, Play / stop, Mute, tracks, sections, Click and Undo.
- **Arrange** shows the same loops as patterns; editing one there by hand makes it an ordinary pattern.

**Tone**, **Mood** and **Shape** above the tracks change the selected track's sound (see Macros, below). Loops are 4/4.

## Macros: Tone, Mood and Shape

Every Ostinato Synth sound has three macros, so the same three knobs on your controller do something useful on whatever is playing: **Tone** (brighter or darker), **Mood** (more or less of its reverb or other space) and **Shape** (how slowly it starts, or how long it rings).

- **Knobs:** each macro shows the controller knob that turns it (CC 1, 2 and 3 to begin with, the MPK mini 3's first three knobs; the eight panel knobs start on CC 1–8). Click that button and turn a knob to change it, or click twice for none. It's set once, for every sound and every tab.
- **Where they work:** the sound open in the **Sound Lab**, and the selected Computer track in **Song** (Arrange or Jam) (there the change is to that song's copy of the sound).
- **What they move:** worked out from each sound ("automatic"), and shown in the Sound Lab's **Macros** strip. To make a macro your own, **+ Setting** then click any setting's slider; **⇤ now** and **now ⇥** set where the macro starts and ends from the setting's value now; **✕** takes a setting out; **Make automatic** goes back. Your macros are saved with the sound.
- Other knobs still turn settings a sound learned with **Learn knob**, now also on tracks in Song.

## Recent playing

**Recent playing** (the button in the top bar, or ⌥R) is a drawer over any tab that keeps everything you play: the keyboard chosen under **Setup**, the computer keyboard and the Sound Lab's on-screen keys. A number on its button shows new takes made while you were elsewhere. Clips and recordings you keep are in the **Library**.

- **Takes:** everything you play is kept for an hour, in any view, whether or not anything is recording. Playing is split into takes wherever you stopped for 4 seconds. Each take remembers the **sound** you played it on (🔊): the sequencer track's XL sound, Lab instrument or test voice, or the instrument open in the Sound Lab. **▶** plays it on that sound, **.mid** downloads it as you played it, **✎ Open** (or a click on its piano roll) opens it in the editor. Takes are kept in this browser only: keep the good parts as clips.
- **The editor** shows a take or clip on a timeline with bars and beats. Drag across it to select a stretch (snapping to bars, beats or 16ths, or not at all), or click a bar number for that bar. **▶** (or Space) loops the selection, or plays it all. **Sound** opens the sound picker: as recorded, any sequencer track's sound, or any sound from the library (Ostinato Synth or the XL), searchable and by type. Each click is heard straight away (the loop restarts on it, or the start of the take plays); ↑ ↓ step through. **✎ Edit sound** opens the sound for editing (an Ostinato Synth sound in the Sound Lab, with a banner linking it to the take; an XL sound in the XL's editor under Instruments): the loop keeps playing and plays your changes as you make them, and a clip saved afterwards keeps the edited sound. In the Sound Lab, **Save** / **Save to My Sounds** keeps it in your library too (rename it to keep it as a new sound); **■ Stop loop**, **← Capture** and **Unlink** are in the banner. A take played along with the sequencer lands on the bars it was played in; one played freely starts on its first note at a guessed **Tempo** (changing it moves the bar lines, not the notes; **Song to …** sets the song to it). Click notes to pick them and Delete removes them (⌘Z undoes).
- **Clips:** **Save selection as clip** keeps that part exactly as played, with its tempo and the sound chosen, in `data/clips/`. Clips are listed under the takes: ▶ plays one on its sound, ✎ Open edits it (rename, trim, change its sound, **Save**, or save part of it as a new clip).
- **→ Put into a track…** puts the selection (or all of it) into the track and pattern you choose, quantized to the track's steps, and can give the track the sound too. Undo in the sequencer brings back what was there.
- **Audio:** choose your interface under **Audio in** (the first time, pick *Allow audio input…* and let Chrome use the microphone; it then picks the Scarlett) and the **Input** the XL is on (2 by default). The meter shows the level; keep it out of the red (turn the Scarlett's gain down if it says *too loud*). Recordings are 24-bit WAV files in `data/audio/`, listed under **Recordings** to play, download (⬇, or drag into Ableton) or remove. They're kept out of git and the GitHub backup, because audio is too big for it.
  - **Ostinato (what it plays)** records the app's own sound directly, with no microphone: the sequencer's tracks, Lab instruments, and what you play through them (not the metronome). It's the choice in the travel version. With it, **● Record audio** and **Record audio too** save that sound (a performance's file starts at bar 1).
  - **Any input macOS sees works:** the Mac's built-in microphone, a headset mic in a MacBook's headphone jack (the jack is otherwise output only, so it's no line input for the XL), AirPods or a USB mic. One-channel inputs record that channel; wear headphones so the mic doesn't pick up what the Mac plays. The Input choice and the measured delay are remembered per device.
  - **● Record audio** records until you press it again.
  - **Record audio too** (next to Record with the sequencer) saves the performance's audio as well, starting exactly at bar 1.
  - **Measure delay** plays one short note on the XL and times how long its sound takes to come back through the Scarlett (a few milliseconds); recordings are lined up by that much. Do it once with a sound that starts quickly, and again if you change the audio setup.
  - **🎹 Sample the XL** turns the XL's current sound into an Ostinato Synth sound you can play without it. Choose the range (e.g. C2 to C6), how many semitones apart to record (fewer = more recordings, each stretched less), the velocity, how long to hold each note and how long to let it ring. It plays each note on the XL, records it from the audio input, keeps the notes' levels relative to each other, finds a smooth loop in each note's sustain (so notes can be held longer than they were recorded), saves every note as a WAV in your recordings, and makes a multi-sample sound in the Sound Lab's My Sounds, which opens when it's done. Turn the XL's arpeggiator off first, and check the meter on a loud note.
  - **Print stems** plays the song once for each XL track, on its own, and saves `Song - Track.wav` for each, all starting at bar 1 with 2 seconds for the last notes to fade. In Ableton, set the tempo to the song's, then drop them all at bar 1.
- **Record with the sequencer:** choose a length (the song, 4–32 bars, or until you stop) and whether to count in, then **● Record**. The sequencer counts in, plays, and stops at the end; everything you play over it becomes one take (marked with a red edge), however long the rests. The click follows the sequencer's Click setting.

## Sound Lab

Build your own sounds for **Ostinato Synth**, the synth built into Ostinato, and play them from your keyboard or any track in Song. Choose **Sounds** at the top of any page, then **Ostinato Synth**.

- **The sound library** (on the left; ⟨ hides it, ☰ Sounds brings it back): Ostinato Synth's sounds, 29 factory ones plus your own (**★ Mine**), grouped by type (Bass, Lead, Pad, Keys, Pluck, Bell, Strings, Brass, Organ, Drums, FX). Search, show All, Mine or Factory, and filter by type. (The XL's sounds live with the XL, in its editor under **Instruments**; the sound picker, used for takes, clips and tracks, is where both instruments' sounds appear together.)
- **Arp** (beside Play, above the patch): an arpeggiator for any sound. Hold a chord and it plays the notes one at a time in time with the song: **Up**, **Down**, **Up-down**, **Played** (the order you pressed them), **Random**, or **Chord** (all of them, repeated). Then choose the step length, how many octaves it runs over and **Gate** (how short the notes are). It starts when the first key goes down, so press on the beat; **Latch** keeps it playing after you let go, until you play a new chord or switch Latch off (the sustain pedal or Caps Lock does the same while it's down). It's saved with the sound and works on Sequencer tracks too: write long chords and the sound arpeggiates them. The **Self-Playing** collection has sounds that use it.
- **Saving:** a factory sound you've changed is saved as your own with **Save to My Sounds** (give it a new name first to keep the original's name free); your own sounds have **Save** and **Delete**. **Type** (next to the name) sets where it's listed.

- **An instrument is a set of modules:** oscillators, noise, filters, drive, an amp with its envelope, extra envelopes and LFOs (including a random, sample-and-hold wave), FM operators, a ring modulator, a drum kit, 3D space, and effects:
  - **Reverb:** room, hall, plate or ambience (made up: early reflections, then a tail whose highs fade faster than its lows), with Decay, **Pre-delay** (a gap that keeps the dry sound clear), **Damping** (how much darker it gets as it fades) and Mix. **File** uses one of your recordings (`data/audio/`) as the space: an impulse response, e.g. a recorded hall or a classic reverb unit's response.
  - **Delay:** normal, **ping-pong** (echoes bounce left and right) or **tape** (wobbling, saturating echoes), with **Tone** for how dark the echoes are.
  - **Chorus, Phaser, Flanger, Tremolo** (volume pulsing, or left-right auto-pan), **EQ** (bass, middle, treble) and **Compressor** (evens out the level, with make-up gain).
  - **FM operator:** a sine at a ratio of the note's pitch with its own envelope; audio connected *into* it bends its frequency. Connect one operator into another for bells, electric pianos and basses (try the FM Electric Piano and FM Bell starting points).
  - **Drum kit:** 16 pads on the standard drum notes (C1 kick, D1 snare, Eb1 clap, F#1 closed hat, Bb1 open hat, toms, cymbals, cowbell), each its own little drum synth, with the kit's Tune, Decay and Tone on top. Its card is a **kit editor**: click a pad to hear and edit it. Each pad has two tone layers (sine to *metal*, the 808's six-oscillator cymbal sound, each swept down from a higher pitch), a noise layer (filtered, in bursts for claps), a click, drive, pan, level and a **choke group** (pads in one group cut each other off, like open and closed hats). The pad's sound is drawn as you change it. **🎲 Vary** / **🎲 Wild** make random variations (⌘Z undoes), **↺ Reset** goes back to the original pad, **Copy**/**Paste** move pads around, and **From another kit…** takes a pad from any factory kit or one of yours. Factory kits: Drum Kit (the original), 909 Kit and Lo-Fi Kit. On a sequencer drum track, the lanes show your pad names.
  - **Sampler:** plays one of your recordings across the keyboard: at its own pitch on the **Root note**, higher and lower around it. **Keys** plays while you hold a key (trim it with Start and End), **Loop** repeats the part between Loop from and Loop to while you hold it, **One-shot** plays to the end whatever you do. Its card draws the sample with what plays and what loops. Put an Amp after it to shape it. Samples come from Capture's recordings, or **Import…** any WAV, AIFF or MP3 from your computer (it's added to your recordings as a WAV, `data/audio/`).
  - **Granular:** plays a recording as a cloud of tiny overlapping grains. **Position** is where in the recording they come from and **Spread** how far around it; **Scan** moves through the recording while a note plays (0 freezes one moment into a sustained pad, 1 plays through at its own speed, below 0 goes backwards). **Grain size**, **Density** (grains per second), **Pitch spread** (each grain detuned at random), **Stereo width**, Tune and Level; all of them change sounding notes as you move them. Its card shows the recording with the position and spread marked.
  - **Multi-sample:** a Sampler can hold several recordings, each playing the keys nearest it (Sample the XL makes these), so no note is stretched far from where it was recorded. Its card says how many recordings and their range, and draws the one for the last note played; **Use one sample instead** goes back to a single recording.
  - **Root note** (Sampler and Granular) is set for you when you pick a recording: from its name if it says, like "Brass (C3)", else from its pitch. Change it if it sounds wrong.
  - **Sample pads:** every drum pad has a **Sample** layer too (tune, start, decay), on its own or on top of the synth layers: a real snare under a synthesized one, a hit you recorded.
  - **3D space:** places notes around your head on headphones (binaural). Spread scatters each note somewhere at random; Orbit circles them around you.
  - **Ring mod:** multiplies the sound by a sine for metallic, bell-like tones. Each module is a card of settings. **Audio to** sets where a module's sound goes next (finally the Output); **Modulates** lets envelopes, LFOs, velocity and the mod wheel move other settings, with an amount slider (centre = none). **+ Add module** wires a new module into the obvious place.
- **Patch diagram** (above the cards): modules as boxes, audio as solid cables flowing into the Output, FM as orange cables, modulation as dashed blue ones. Each box shows where it connects: its audio **output** on the right (or, for envelopes, LFOs, velocity and the wheel, a modulation output on top), its audio **input** on the left (*FM in* on an FM operator), and along its bottom a labelled dot for each setting that can be modulated (*pitch · pw · level*, *cutoff · res*…), filled when something is connected, with the amount beside it. Hover a dot to see what it is and what's connected. Drag from an output: everything it can connect to lights up; drop on a dot to connect exactly there, or on the box to use its usual setting (the ringed dot: cutoff on a filter, pitch on an oscillator). Click a cable to change its amount or remove it (✕, or Delete). **Click a module** to open its panel: everything it's connected to (audio in and out, what it modulates, what modulates it), each with ✕ to disconnect, menus to connect it to more, plus ⏻ bypass, **Settings ↓** (its card) and **Remove**. New modules (**+ Add module**) start unconnected, with their panel open.
- **⏻ Bypass** (on each box and card): switch a module off without deleting it, to hear what it adds. Bypassed filters, drive, amp and effects pass the sound straight through; bypassed oscillators, noise, drums, envelopes and LFOs go quiet. Saved with the instrument.
- **Cards** follow the sound: the **Sound** group in signal order (sources, shaping, amp, effects), then **Movement** (envelopes, LFOs, velocity and the mod wheel).
- **Play it** from the keyboard chosen under **MIDI in** (it picks an Akai MPK mini automatically), the on-screen keys, or the computer keyboard (A–K, with W E T Y U for black keys, Z/X for octaves). Pitch bend, the mod wheel (CC 1, the MPK's joystick pushed up) and the sustain pedal work. The first click on the page starts the sound.
- **🎛 Learn knob:** click it, click a setting's slider, then turn a knob on your controller. That knob now moves the setting (shown as a small CC tag; click the tag while learning to forget it). Knob mappings are saved with the instrument.
- **My Sounds** are kept in `data/instruments/` (one `.json` each); **Delete** moves one to `data/instruments/deleted/`. Undo with ⌘Z.
- **In a song:** set a track's Out to **Computer** and click its **Sound** (🎹) to pick any Ostinato Synth sound (or a simple test voice) from the sound picker. It plays with as many voices as the instrument allows, alongside the XL. The song keeps its own copy of the instrument; while you edit an instrument of the same name in the Lab, tracks using it follow your changes.

## Before you edit

Back up first: go to **Library › Read all from synth › Save bank .syx**.

## Files

| Path | Purpose |
|---|---|
| `Start Ostinato.command`, `Stop Ostinato.command`, `serve.py` | Launcher, stopper and local server (static files, saving to `data/`, preset list, AI bridge) |
| `tools/make-app.sh`, `tools/app/` | Builds `Ostinato.app` (start without a Terminal window): its AppleScript, icon drawing and icon |
| `index.html` | Hosts the pages together as tabs (Song, Sounds, Library) and the Recent playing drawer, so switching between them never stops playback |
| `sequencer.html`, `sequencer.css`, `js/seq/` | Song (Arrange and the Jam view): data model, timing engine, test synth, capture logic, MIDI files and page |
| `lab.html`, `lab.css`, `js/lab/` | The Sound Lab: instrument format, Web Audio engine, patch diagram and page |
| `recorder.html`, `recorder.css`, `js/rec/` | Recent playing: takes, the take editor, clips and audio recording |
| `js/core/` | Shared by every page: home/travel mode, storage, Transfer, top-bar buttons, devices, MIDI port names |
| `sw.js` | Offline support for the travel version |
| `editor.html`, `style.css`, `js/xl/` | The microKORG XL device: its editor page and everything XL-specific |
| `js/xl/sysex.js`, `js/xl/params.js`, `js/xl/fxdata.js` | XL SysEx messages, parameter map, and effect definitions (generated from the spec by `tools/gen_fxdata.py`) |
| `js/xl/korgfile.js`, `js/xl/aiparams.js` | Reading Korg Sound Editor files (`.mkxl_all`); readable XL parameter values for the AI |
| `tools/build_ai_reference.mjs` | Builds `ai/` (AI instructions, preset index, preset settings); `serve.py` reruns it when presets change |
| `ai_providers.py` | The AI providers (Claude Code, Anthropic API, OpenAI-compatible), AI settings and the preset tools |
| `tools/pattern_prompt.md` | The AI's instructions for sequencer patterns (sound design's are generated into `ai/system.md`) |
| `tools/selftest.mjs` | Offline checks (runs the sequencer, Lab and Recorder checks too): `node tools/selftest.mjs`; `python3 tools/providertest.py` for the AI providers |
| `tools/fakesynth.js` | Simulated synth for testing without hardware: open `http://localhost:8765/?sim` |
| `tools/publish.sh` | Publishes the app to the public GitHub repo (without files that aren't ours to share) |

## Known unknowns

These parts were checked against the spec and a simulated synth but not yet against real hardware:

- **Send: Parameter mode** (one message per change). The spec is ambiguous about byte order and how signed values are encoded. The editor calibrates itself the first time you turn a bipolar knob on the synth. If parameter mode misbehaves, switch to **Send: Whole program**, which uses only the full-program dump format that the spec documents unambiguously.
- The spec gives the program dump size as both 342 and 346 bytes. The editor always sends back data at the length the synth sent it.
- Two quirks found in Korg's own preset data: Chorus "LFO Spread" is often stored as 146, outside the documented range (shown as +180°), and the Time Ratio table repeats 100% five times. The editor leaves such values untouched unless you change them.
- PCM/DWGS waveforms are shown by number, because their names are listed in the owner's manual, not the MIDI spec.

## Where your sounds are kept

| What | Where | Survives restarting? |
|---|---|---|
| The sound you're editing | Only in the editor and the synth's edit buffer | No, until you save it |
| Programs on the synth | The synth's 128 slots (**Write to slot**) | Yes, on the keyboard |
| My Sounds | `data/my-sounds/`, one `.syx` per sound | Yes, on this Mac |
| Your sound types | `data/sound-types.json` | Yes |
| AI designs | `data/ai-designs/`, one `.json` per request with all its variations | Yes |
| Songs | `data/sequences/`, one `.json` per song (the open song is also kept in the browser) | Yes |
| Lab instruments | `data/instruments/`, one `.json` per instrument (also saved inside songs that use them) | Yes |
| Saved patterns (★) | `data/my-patterns/`, one `.json` per pattern | Yes |
| Captured takes | In the browser, for an hour | Only in this browser; keep parts as clips, patterns or .mid |
| Clips | `data/clips/`, one `.json` per clip (notes as played, tempo, sound) | Yes |
| Audio recordings | `data/audio/`, one `.wav` each (removed ones in `data/audio/deleted/`) | Yes, but not in git or the GitHub backup |
| AI settings and API keys | `data/settings.local.json` (never committed) | Yes |
| Backups | Any `.syx` you save: one sound, a bank of 128 (Library › Save bank), or all of My Sounds (Export) | Yes, wherever you save it |

A `.syx` file can hold one sound or many.

**Automatic history and backup:** `data/` is its own git repository. The editor commits it a couple of seconds after every save, so earlier versions of your sounds can always be recovered. To back it up as well, point it at a **private** repository of your own; the editor then pushes there after each save (quietly retrying later when offline):

```bash
git -C data remote add origin git@github.com:YOUR-NAME/YOUR-PRIVATE-REPO.git
```

It needs git to be able to reach that repository without a password prompt, e.g. with an SSH key added to GitHub. API keys (`settings.local.json`) and removed items (`deleted/`) are never committed.

**Your `data/` folder is its own git repository**, separate from the app's. The editor creates it on first start and **commits automatically** a moment after every save, so there's a history of every sound, song and pattern (`git -C data log` to see it). Nothing is pushed anywhere; to back it up online, add a private remote of your own (e.g. a private GitHub repository) and push to it. Removed items go to `deleted/` folders, and API keys, which are never committed. Set `MKXL_DATA` to keep the data somewhere else.

## Contributing a sound

Made an Ostinato Synth sound you'd like others to have? Send it as a pull request:

1. In the Sound Lab, open the sound and click **Share…** (beside Save), then **Download as a file**. You get its file, `<name>.json`.
2. Open it in a text editor and add two lines near the top: `"author": "your name or handle",` and `"license": "CC0-1.0",` (or `CC-BY-4.0`, `CC-BY-SA-4.0`, `MIT`). Check it has a `"type"` (Bass, Lead, Pad, Keys, Pluck, Bell, Strings, Brass, Organ, Drums, FX or Other) and a name no factory sound has.
3. Put it in `sounds/community/`, run `node tools/community.mjs` (it rebuilds `js/lab/community.js`) and `node tools/selftest.mjs` (it checks every contributed sound), and open a pull request on github.com/judholliday/ostinato.

A shared sound can use the factory samples (`factory/…`) but not your own recordings, which aren't in the file. It then appears for everyone in the library's **Community** collection, with your name. The format, and how it's kept working as Ostinato changes, is in `docs/sound-format.md`.

## License

MIT (see `LICENSE`). Korg's factory sounds and documents, and the original patch charts the converted libraries come from, belong to their owners. The Grand Piano is built from measurements of the University of Iowa Electronic Music Studios' Musical Instrument Samples (a Steinway model B; theremin.music.uiowa.edu/MIS.html), which are free to use without restrictions.
