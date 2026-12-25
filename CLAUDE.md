# Ostinato — notes for Claude

Ostinato: a browser-based workstation for building sounds, recording them and sequencing them (tabs: Song (two views, Arrange and Jam), Sounds (the Sound Lab and the microKORG XL editor), Library; Recent playing is a drawer). Hardware lives under Instruments; the first is the user's Korg microKORG XL, supported in depth as a device module (`js/xl/`). The user wants the app framed around sounds and music, with the XL as one instrument among future ones, not the centre. The Sound Lab tab is still `lab.html` / `js/lab/`, Capture is still `recorder.html` / `js/rec/` ("Recorder" in code comments). It began as a replacement for Korg's old Sound Editor, which doesn't run on current macOS. Internal identifiers keep the old `mkxl` prefix (file formats `mkxl-seq` / `mkxl-inst` / `mkxl-bundle`, localStorage keys, the `mkxl` BroadcastChannel, `MKXL_*` environment variables): don't rename them, saved work depends on them. The user-facing overview is in `README.md`. This file holds the rules that apply everywhere and a map of the code; the detailed notes for each area are in `docs/notes/` (list at the end): read the one for the area you work in before changing it.

## Working in the public repo (cloud sessions)

If this checkout is judholliday/ostinato (no `presets/MKXL_FactoryPreset.mkxl_all`, no `data/`), you're in the public repo, probably in a cloud session while the user's Mac is off:
- There is no user data, no Korg banks or MIDI spec, no Minimoog/Juno-106 data and no MIDI hardware. Tests skip what needs the banks ("0 presets round-trip" is expected). Use `?sim` (simulated XL) and `?static` (travel version), and run serve.py with `MKXL_DATA=test-data` if anything saves.
- Good work here: Sound Lab modules and sounds (check by rendering offline), sequencer logic (seqtest), styles and stock patterns, UI testable with `?sim`, tests and docs. Leave anything needing the XL, the Scarlett or the user's songs and sounds for the Mac.
- Work on a branch and open a pull request; keep CLAUDE.md and PLAN.md up to date in it as usual. Don't run `tools/publish.sh` or `tools/pull-public.sh` here: they belong to the user's Mac, which brings merged PRs in with pull-public.

## Words used in the app (phase 5, Nov 2026)

One word for each thing, in every label, tooltip and toast (code keeps its old names: `sequencer`, `layer`, `moment`, `capture`…):
- **Song** (the tab; sequencer.html), with two views, **Arrange** and **Jam** (never "the Sequencer", "the Jam tab").
- **Sounds** (the tab): the **Sound Lab** edits **Ostinato Synth** sounds; the **microKORG XL** editor edits the XL's. **My Sounds** = the sounds you saved (the Library's "Yours").
- **Library** (the tab): songs, sounds, patterns, clips, recordings, collections, effect racks.
- **Recent playing** (the drawer; never "Capture"): your **takes**; keep one as a **clip**. Audio files are **recordings**, kept in the Library. **● Rec** in a song also makes **takes** (kept with the song, in lanes under the track); the song's **loop** is the stretch of the song that repeats (the band on the ruler).
- **Freeze** (❄ on a track's row): the track plays a recording of itself, kept in the browser, so a heavy sound costs almost nothing live.
- In a song: **tracks** (never layers), **sections** (never moments), **patterns** A, B…, **loops** (made in the Jam view), **steps**, **notes**; a **sound** plays a track. Arrange is the song **timeline** and, under it, the **editor** for the box clicked.
- **Setup** (the top-bar button): your keyboard, knobs, the sound (**Smooth playback**, **Light mode**) and the XL's connection.

## Run and test

- **Start:** `uv run serve.py`, then http://localhost:8765 in **Chrome** (Safari has no Web MIDI). `?sim` = a simulated XL (`tools/fakesynth.js`; `fakeSynth.key(note, vel)`, `.cc(n, v)`, `.pedal(down)`), `?static` = the travel version. Keep `serve.py` and `ai_providers.py` Python 3.9-compatible, SDKs imported lazily.
- **Tests:** `node tools/selftest.mjs` (runs seqtest, jamtest, labtest, metertest, loudtest, rendertest, spectest…) after any change to models, engines, params or sounds; `python3 tools/providertest.py` for the AI providers. `node tools/clicktest.mjs` (`--verbose`) clicks through the Song page in headless Chrome with its own serve.py and an empty data folder (every button, menus, a recorded take, undo, Jam view, Render, Save; fails on any page error): run it after changing the Song page's code (about 20 s). `node tools/towardtest.mjs` does the same for the Lab's Compare and Breed toward a recording: run it after changing sound prints, nudges or breeding.
- **Test server:** the `editor-test` / `editor-test-2` launch configs run serve.py with `MKXL_DATA=test-data`. Use one whenever a test saves anything; never test against the user's `data/`.
- **Restarting the user's server:** first check no AI design is running (`pgrep -f "claude -p --output-format stream-json"`), then kill only that PID. Never `pkill -f serve.py`: it once killed the user's server mid-design.
- **Commits:** commit after each feature with a descriptive message; the user relies on git history. Other sessions may be editing the same checkout uncommitted: stage only your own files or hunks.
- Commands that create Python environments, use MIDI or record audio need the sandbox disabled. Start scripts, Ostinato.app and the Python setup: `docs/notes/run-and-test.md`.

## Map of the code

Every file in detail: `docs/notes/architecture.md`.

| Where | What |
|---|---|
| `index.html` | Host page: one iframe per tab (`sequencer`, `lab`, `library`, `instruments` = editor.html) plus the Recent playing drawer (recorder.html). All frames stay loaded, so playback never stops. Pages switch with `parent.postMessage({type: 'switch-view', view})`. |
| `serve.py`, `ai_providers.py` | Static files and the `/api/*` routes (localhost only); AI requests for every provider. |
| `js/core/` | Shared by every page: storage (serve.py at home, IndexedDB in the travel version), top bar, Setup and settings, the Library model and the one picker, ⌘K palette, history (one way of saving), share links, tips, knobs, loudness and limiter, spectral tools. |
| `sequencer.html`, `js/seq/` | Song: model (`model.js`), engine (`engine.js`, 96 ticks a beat, 120 ms look-ahead), page (`ui.js`, its parts in `js/seq/ui/`: timeline, editor, record, mixer, sounds, edit, actions…), Jam view (`jamview.js`, `loops.js`), mixer, chords, takes, render, put-clip. Notes: `docs/notes/song.md`. |
| `lab.html`, `js/lab/` | The Sound Lab: patch format and module registry (`patch.js`), Web Audio engine (`engine.js`), AudioWorklets (`fxworklet.js`), factory sounds (`sounds.js` and generated libraries), diagram, breeding, Ask AI. Notes: `docs/notes/sound-lab.md`, converted libraries in `docs/notes/sound-libraries.md`. |
| `library.html`, `js/library/` | The Library tab. |
| `recorder.html`, `js/rec/` | Recent playing: always-on capture of what you play (IndexedDB), takes, clips, audio input and recordings. |
| `editor.html`, `js/xl/` | The microKORG XL editor and device module (SysEx, params, AI Designer). Notes: `docs/notes/xl-and-ai.md`. |
| `theme.css` | The Front panel look, loaded last on every page; layout lives in each page's CSS. |
| `tools/` | Tests, converters (`tools/<synth>/tolab.mjs`), generators, render and listening tools. |

**User data lives in `data/`, its own git repo** (the app repo ignores it; `MKXL_DATA` can point elsewhere; `DATA` is defined in `ai_providers.py`). `init_data()` creates it with `git init` on first start. The server **auto-commits** it ~2 s after every save (`commit_data()`; uses the user's git identity, or a fallback), then `push_data()` pushes it in the background if the data repo has an `origin` remote (the user's: private git@github.com:judholliday/microkorg-xl-data.git). Pushes never prompt (BatchMode SSH); failures are logged and retried after the next save and at server start. Its `.gitignore` excludes `deleted/` folders and `settings.local.json` (API keys).
- `data/my-sounds/`: one `.syx` plus a `.json` note per sound. Removed sounds go to `deleted/`.
- `data/sequences/`: sequencer songs, one `.json` each (`/api/sequences`).
- `data/my-patterns/`: patterns saved with ★ (`/api/patterns`): `{name, role, tags, bpm, rate, mode, key, length, steps, pool?}`.
- `data/clips/`: the Recorder's clips (`/api/clips`; saving with `file` overwrites it): `{format: 'mkxl-clip', name, bpm, length, notes: [{pos, len, note, vel}] (ticks), sound, source}`.
- `data/ai-designs/`: one JSON per AI request (see below). `data/lab-designs/`: the same for Ostinato Synth sounds (`{time, request, mode: new|change, base, status, error, results}`). `data/sound-types.json`: the user's sound types. `data/ratings.json`: likes and not-for-me marks (`/api/ratings`, core/library.js): **read it to learn the user's taste before designing sounds**. `data/recovered/`: old recovered `.syx`.
- `data/settings.local.json`: AI provider settings and keys (git-ignored).
- The page fetches `/my-sounds/<file>` and `/sequences/<file>`, which serve.py maps to `data/`. It refuses to serve `data/`, `ai/`, `.venv/`, `settings.local.json` and any dot-path (`.git`, `.claude`).
- The data repo was split out of the app repo on 2026-10-04 with `git filter-branch`, keeping its history. **The app repo's old commits still contain the user's data**, so before publishing the app, publish fresh history (or rewrite it) rather than pushing this repo's history.

**Travel version (GitHub Pages):** the public repo's files served as a static site; no serve.py. `index.html` drops the XL editor frame and registers `sw.js` when STATIC; pages use `core/storage.js` for every file operation (never `fetch('/api/...')` directly, and only relative paths: Pages serves under `/<repo>/`). New page assets must be added to `sw.js` ASSETS. Test locally with a plain static server over a copy of the repo (e.g. `python3 -m http.server` in a folder containing the copy), opening `/<copy>/?static`.

**Publishing (public GitHub, MIT):** `tools/publish.sh` pushes HEAD minus its `EXCLUDE` list to the `github` remote (git@github.com:judholliday/ostinato.git) as a separate history, one commit per run; this repo's history stays local. Excluded: Korg's `.mkxl_all` banks and MIDI spec, the Minimoog charts (personal-use permission) and the Juno-106 data (from a GPL project). Add new not-shareable files to `EXCLUDE`. **Two-way with the public repo (Oct 2026):** work can also happen in the public repo (cloud sessions while the Mac is off, as pull requests). `tools/pull-public.sh` brings it here as one commit: the diff from the public commit last published or pulled (local ref `refs/published/github`) to the public repo's newest, applied three-way (a conflict stops with the files marked; fix, commit, then `git update-ref` as it prints). `publish.sh` refuses while the public repo has commits it hasn't seen, since publishing builds the tree from this repo and would undo them. Run pull-public before local work after merging PRs, and always before publishing. **Private backup of the whole app repo** (full history, Korg files, Juno-106/Minimoog): remote `private` = the data repo, branch `app` (`git push private main:app`). It isn't automatic; the user runs it (or asks for it) after work they want backed up. Tests skip sound-type corrections for banks that aren't installed.

**App data, tracked in the app repo:** `presets/`: Korg's factory banks (XL, plus Korg's conversions of the microKORG and MS2000 banks). For open source, these (and `docs/`, Korg's MIDI spec) should be downloaded by users from Korg instead.

## Rules learned the hard way

**Working with the user**
- One word for each thing (above). Fewer places and controls after every change: remove what a change makes redundant. No hidden automatic changes: state is visible and reversible (Arm, unconnected new modules, bypass, Undo in toasts).
- Sliders over knobs for settings. Buttons use `js/core/icons.js`, not emoji. A sentence explaining how something works gets the class `tip` (status text and empty-state messages don't).
- Plain letters are computer-keyboard note keys on every page (core/qwerty.js): shortcuts use ⌥ or ⌘, never plain letters.
- Sounds: research a real instrument before imitating it (targets, measurements, A/B renders); recreations need grit and movement, not polish; names and descriptions never mention bands, records or people. Group sounds only by **From** (the instrument it comes from), **Style** (a genre) or **Character** (`characterOf` tags, adjectives) or the user's own collections: never a collection named after a batch, module or date. When timbre moves, keep the perceived pitch steady. The user's likes are in `data/ratings.json`.
- Send sound demos as .m4a with SendUserFile (the user often listens on their phone). The user often listens without replying: don't take silence as "not heard".

**Code**
- Pages read and write files only through `core/storage.js`, with relative paths. A new page asset goes in `sw.js` ASSETS (selftest checks). A file that isn't shareable goes in `tools/publish.sh` EXCLUDE.
- Song model: run notes through `mapNotes()` when they move (keeps per-note velocity and length); optional step and pattern fields are stored only when not default; `normalizeSong` must keep every new field.
- Sound format (`docs/sound-format.md`): a new setting's default reproduces the old sound; never rename or remove a setting or module without a migration in `normalizePatch`; bump `VERSION` when meaning changes. After changing modules rerun `node tools/soundformat.mjs`; after committing factory sounds rerun `node tools/sounddates.mjs`; after engine work run `tools/fingerprint.html`.
- A new Lab module needs: `MODULES` (patch.js), `buildVoice` / `buildGlobals`, `PICKER_GROUPS` / `ICONS` / `BLURBS` (ui.js), the `WORKLET_FX` / `WORKLET_VOICES` lists if it runs in the worklet, `shapePath()` for a modulator, lab.css, and `characterOf` rules for what's distinctive about its sounds.
- Every tab is a same-origin iframe on **one main thread**: work done on every tick or every few hundred ms in one tab delays key presses in all of them. Each iframe has its own `performance.timeOrigin`: send times between frames as wall-clock ms.
- A `<select>` keeps focus after a choice and swallows note keys: apply menus on `change`, never `click` (qwerty.js blurs them).
- Class names that collide: `.capture` and `.editor` (sequencer.css is loaded in the drawer), `.bar` (the top bar), `.roll` (the takes' note picture; the piano roll is `.piano-roll`).
- Generated files are never hand-edited: `js/xl/fxdata.js`, `js/lab/prophet5.js`, `juno*.js`, `polysix.js`, `minimoog.js`, `arp2600.js`, `community.js`, `sound-dates*.js`.

**Web Audio and Chrome**
- Biquad low/high-pass Q is in dB: Butterworth = −3.01. `DynamicsCompressor` adds its own make-up gain and upmixes mono to full level on both sides. Square, saw and rise LFOs reach ±0.848, not ±1. An oscillator's Semitones stop at ±12.
- Chrome stops filters it thinks are silent: feed band-passes a ConstantSource at 1e-6. A worklet feedback loop arrives one render block (128 samples) later than its DelayNode says. Offline renders finish before port messages arrive: use AudioParams for anything timed. Worklet processors must keep running on an empty input until their tails die.
- Each page's AudioContext sleeps (suspends) while nothing sounds (`core/audiosleep.js`; a running one costs CPU on silence): anything that makes a sound calls the page's wake first (Song: `synth.wake()`, which `labFor` does for every note; Lab: `wake()`), and anything that must keep sounding with no notes goes in its `busy` check.
- Make a page's AudioContext with `makeAudio()` (`core/audioout.js`: Smooth playback, Light mode's half rate), and turn performance.now() times into its time with `audioTimeAt()` (`core/audioclock.js`): `currentTime` jumps by a whole buffer. Never assume 44.1 or 48 kHz.
- Offline renders give notes a few seconds ahead as the render goes (`ctx.suspend`, songrender.js `FEED_S`), never all before it starts: every note's nodes cost from when they're made (a 90 s song given at once took 21 minutes to render).
- Any gain above 1 anywhere inside a feedback loop makes it run on by itself: check loop sounds 15–20 s past the last note. With Drift on, one render isn't a measurement: average several. Automatic ranges (macros) must not depend on settings' current values.
- Chrome with an update pending drops incoming SysEx silently (relaunch). The built-in browser pane has no Web MIDI and ignores `confirm()`.

**Testing in the page**
- Check sound by rendering offline (`OfflineAudioContext` + `LabSynth`; helpers in `tools/labrender.js`), from a page at the site root (samples and piano data load relative to it).
- Keys: dispatch `KeyboardEvent`s with `code` on the iframe's `document.body`, after a real click to start audio. To see what plays, wrap `LabSynth.prototype` from inside the iframe (`contentWindow.eval("import('/js/lab/engine.js')")`).
- Stale code: reload with a changed query (`/?r=2#lab`; a hash change alone doesn't reload); module imports carry no `?v=`, so fetch changed files with `{cache: 'reload'}`, and unregister any service worker left on the origin by a `?static` test.
- XL auditions start 400 ms after the program dump; trying a sound must not post `show-program`. Calibration runs under `caffeinate` (the XL drops off USB when the Mac sleeps).

## Detailed notes (docs/notes/)

- `architecture.md`: every file and module, what it does and how the pages talk (BroadcastChannel `mkxl` messages).
- `song.md`: Sequencer notes (timing, recording, takes, capture and backing, meters, chords, mixer, channel strip, buses, output and render, timeline, piano roll, drums) and Jam notes.
- `sound-lab.md`: macros and knobs, the engine, every module's design and measurements, drum kits, pianos, the factory sound batches and their levels, spectrograms.
- `sound-libraries.md`: the Prophet-5, Juno, Polysix, Minimoog, MS-20 and ARP 2600 conversions (XL banks and Ostinato Synth sounds), and loudness of converted libraries.
- `xl-and-ai.md`: AI providers and designs, hardware facts measured on the user's XL, quirks in Korg's data.
- `run-and-test.md`: start and stop scripts, Ostinato.app, Python on this Mac.

Agreed plans that aren't built yet are in `PLAN.md`. When something is built, write it up in the notes file for its area (and here only if it's a rule for everywhere).
