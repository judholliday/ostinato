# The Ostinato Synth sound format (`mkxl-inst`)

An Ostinato Synth sound (what the Sound Lab edits and My Sounds saves) is one JSON file. It is plain
data: the Lab, the AI, the engine and anything else that plays it later all read the same thing.
The code that reads it is `normalizePatch()` in `js/lab/patch.js`; this page describes what it
accepts and the rules for changing it without changing sounds people have already saved or shared.

## A sound

```json
{
  "format": "mkxl-inst",
  "version": 1,
  "name": "Porch Light Pluck",
  "type": "Pluck",
  "about": "One line on what it is and how to play it.",
  "author": "Who made it",
  "license": "CC0-1.0",
  "voices": 8,
  "volume": 0.7,
  "play": "mono", "glide": 0.08, "drift": 0.25,
  "arp": { "mode": "up", "rate": "1/16", "octaves": 1, "gate": 0.6 },
  "modules": [{ "id": "osc1", "type": "osc", "params": { "wave": "saw", "level": 0.5 } }],
  "audio": [{ "from": "osc1", "to": "out" }],
  "mod": [{ "from": "env1", "to": "filter1.cutoff", "amount": 3800 }],
  "cc": { "74": "filter1.cutoff" },
  "macros": { "tone": [{ "to": "filter1.cutoff", "lo": 200, "hi": 8000 }] },
  "panel": [{ "label": "Cutoff", "targets": [{ "to": "filter1.cutoff", "lo": 30, "hi": 16000 }] }, null]
}
```

| Field | Meaning |
|---|---|
| `format` | Always `"mkxl-inst"` (the old name; don't change it). |
| `version` | The format version the file was written in (`VERSION` in patch.js, now 1). |
| `name` | Up to 40 characters. Sounds are found by name (songs, collections, drum pads), so a shared sound's name should be its own. |
| `type` | The library's type: Bass, Lead, Pad, Keys, Pluck, Bell, Strings, Brass, Organ, Drums, FX or Other (`TYPES` in sounds.js). Guessed from the name and modules when absent. |
| `about` | Optional, up to 400 characters, shown above the Lab's file bar. |
| `author`, `license` | Optional (required for contributed sounds): who made it (≤ 60) and an SPDX licence id (≤ 40), shown after `about`. |
| `voices` | 1–16 notes at once (default 8). |
| `volume` | 0–1 (default 0.8). |
| `play` | `"mono"` or `"legato"`; absent = poly. |
| `glide` | 0–2 s, how long mono/legato notes slide to the next pitch. Absent = 0. |
| `drift` | 0–1, how much each note differs like an analog synth's (oscillators a few cents apart and wandering, filters and envelope times a little different). Absent = 0. |
| `arp` | The arpeggiator: `mode` (`up` `down` `up-down` `played` `random` `chord`), `rate` (`1/4` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32`), `octaves` 1–4, `gate` 0.05–1, `latch: true`. Absent = off. |
| `modules` | Up to 24: `{ id, type, params, off? }`. `id` is letters, digits and `_` (starting with a letter, ≤ 20, not `out` or a source name); `type` is one of the module types below; `params` holds its settings (missing ones take their defaults, out-of-range ones are clamped); `off: true` bypasses it. A Drum kit also has `pads` (per MIDI note, `js/lab/drums.js`), a multi-sample Sampler `zones` (`[{ file, root, lo, hi, loopStart, loopEnd }]`), an effect rack `rack: { name, modules: [{ type, params, off? }] }`. |
| `audio` | Sound connections `{ from, to }`, module id to module id or to `"out"`. A per-note module may feed an effect, not the other way round; no loops except back through a Feedback module, whose output must go to an effect. |
| `mod` | Modulation `{ from, to: "<id>.<target>", amount }`: from an envelope, LFO, step sequence, chaos, sample & hold, slew or other modulator, from a built-in source (`vel`, `wheel`, `key`, `random`), or from a note's sound module (audio-rate, as long as it makes no loop). Effects can only be moved by global sources (the wheel, Global LFO, Global step sequence, Global envelope, Global chaos, Global sample & hold, Global slew). Amounts are clamped to the target's range (below). |
| `cc` | Knobs learned from a controller: `{ "<CC 0–119>": "<id>.<setting>" }`. |
| `macros` | Tone, Mood and Shape: `{ tone|mood|shape: [{ to: "<id>.<setting>", lo, hi }] }`, up to 4 settings each. A macro the sound doesn't define is chosen automatically by module type. |
| `panel` | Up to 8 knobs the sound lays out itself: `[{ label, targets: [{ to, lo, hi }] } | null]`, up to 6 targets a knob; a target is a setting (`id.key`) or a connection amount (`from>id.key`). |

Racks and collections are saved in the same format with a `kind` (`"rack"`, `"collection"`); they
aren't sounds and lists of sounds skip them.

## Recordings

Settings of kind *file* (the Sampler's and Granular's `file`, a reverb's impulse response, a pad's
`sFile`, a zone's `file`) name a recording:

- `factory/<file>` is one of the samples that come with Ostinato (`samples/` in the repository,
  listed in `FACTORY_SAMPLES` in `js/core/storage.js`). These work for everyone.
- Anything else is one of *your* recordings: `data/audio/<file>` at home, IndexedDB in the travel
  version. Exporting a bundle (⇅ Transfer, or the Library's Export ticked) carries the recordings
  its sounds use; a sound file on its own doesn't, so a shared sound must use factory samples only.

## Keeping saved sounds the same

People's songs and shared sounds outlive the code they were made with. So:

1. **A new setting's default must reproduce the old behaviour.** A file without the setting gets
   the default, so the default is "as before" (Drive's `tone` defaults to 20 kHz, which is no
   filter; the Stutter's `sync` to off).
2. **Never rename or remove a setting or a module without a migration in `normalizePatch`.** An
   unknown setting is dropped and an unknown module is left out, so a rename silently resets
   sounds. The example: the String module's `damping` became `highs` (Oct 2026), and normalizePatch
   turns an old file's `damping` into the `highs` that rings the same at 2 kHz.
3. **When what a setting means changes (or the engine plays the same settings differently), bump
   `VERSION` and migrate older files** in normalizePatch, keyed on the file's `version`, so old
   sounds keep sounding as they did. Changes made before this rule existed, which did change
   saved sounds: the piano got 6.8 dB louder (`PIANO_GAIN`), the Rotary's drive was fixed (B3s
   much cleaner), oscillators with unison or Drift start at random phases, pulse waves became
   band-limited.
4. **Check with the fingerprint test** (`tools/fingerprint.html`, below) after engine work: it
   lists the sounds whose level, peak or spectrum moved.

## Opening a newer file in an older Ostinato

A file whose `version` is above the reader's `VERSION` is still opened: normalizePatch keeps what
it knows, leaves out unknown modules and settings, and says so in its notes (shown under the Sound
Lab's file bar), starting with "Made by a newer Ostinato". Importing a bundle with such sounds
says how many there are before importing. Saving it again writes the older version (what's been
left out is gone).

## Contributed sounds

`sounds/community/<name>.json`, one sound per file, the JSON My Sounds saves, with `author` and
`license` (`CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0` or `MIT`). `node tools/community.mjs` builds them
into `js/lab/community.js`, which the factory library shows as the collection Community.
`tools/labtest.mjs` checks every file: it normalizes with no notes (unknown settings count), has a
type, a name no other sound has, an author and a licence, and uses only factory samples. README.md
says how to send one.

## The fingerprint test

`tools/fingerprints.json` holds, for 19 factory sounds of different kinds (`SOUNDS` in
`tools/fingerprint.js`: pianos, kits, organ, FM, bells, strings, granular, shimmer, step sequence,
arpeggiator, resonator, spectral blur, feedback, sync), the level, peak and octave-band spectrum
of a fixed phrase rendered offline with Drift off, averaged over five renders, and how far the
renders differed (noise, random LFOs and start phases still vary). Open `/tools/fingerprint.html`
on a test server (`editor-test` or `editor-test-2` in `.claude/launch.json`) and click **Render and
compare** (about 20 s): it lists each sound that moved by more than 1 dB beyond that spread (bands
under −40 dB of the whole are ignored). When a change is wanted, **Download as new baseline** and
commit it as `tools/fingerprints.json`, saying in the commit what moved and why. From a script:
`await window.runFingerprints()` returns `{ moved, result }`.

Checked when it was made: a second render matches; raising the piano's gain by 2 dB is reported on
Grand Piano and Melted Piano, though not on Ghost Piano, whose renders differ by almost 2 dB.
Sounds that vary a lot between renders (Ghost Piano, Shimmer Wash, Frozen Piano, Feedback Guitar)
only catch larger changes.

## Modules

What each module type takes. Settings marked "rebuilds" change the node graph; "only used with
some other settings" settings are hidden in the Lab unless another setting asks for them.

<!-- BEGIN MODULES (generated by tools/soundformat.mjs; don't edit by hand) -->

### Sources of modulation that aren't modules

| `from` | What | Per note? |
|---|---|---|
| `vel` | Velocity | yes |
| `wheel` | Mod wheel | no (moves effects too) |
| `key` | Key | yes |
| `random` | Random | yes |

### `osc`: Oscillator

per note, sound in, sound out. A tone at the note's pitch. Audio sent into it bends its pitch (FM: connect another oscillator for growls, clangs and the cross-mod sounds of 70s polysynths). Sync restarts its cycle at the note's own pitch, so moving its pitch (an envelope, an LFO) changes its tone instead: the tearing sync lead.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `wave` | Wave | `saw` `square` `pulse` `triangle` `sine` | `"saw"` | rebuilds the sound when changed. |
| `octave` | Octave | -3 … 3 | `0` |  |
| `semi` | Semitones | -12 … 12 | `0` |  |
| `fine` | Fine | -100 … 100 cents | `0` |  |
| `pw` | Pulse width | 0.05 … 0.95 | `0.5` | only used with some other settings. Only for the pulse wave |
| `unison` | Unison | 1 … 7 | `1` | rebuilds the sound when changed. Copies of the oscillator, detuned against each other and spread across left and right: 1 = one oscillator; 5–7 = a supersaw |
| `spread` | Spread | 0 … 100 cents | `20` | only used with some other settings. How far the outermost copies are detuned |
| `sync` | Sync | `off` `on` | `"off"` | rebuilds the sound when changed. On: restarted at the note's pitch every cycle; its Octave, Semitones and pitch modulation then change the tone, not the note. Set it a fifth or more above and sweep its pitch with an envelope |
| `master` | Restarted by | -36 … 36 semitones | `0` | only used with some other settings. The pitch that restarts it, in semitones from the note: 0 = the note itself; -12 = an octave below (the note you hear is then that lower pitch). Octave and Semitones are still counted from the note |
| `fm` | FM depth | 0 … 10 | `1` | How strongly audio connected to its input bends its pitch (roughly the FM index). Nothing connected: no effect |
| `level` | Level | 0 … 1 | `0.7` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `master` -4800 … 4800 cents, `pw` -0.45 … 0.45, `level` -1 … 1, `fm` -10 … 10.

### `wavetable`: Wavetable

per note, sound in, sound out. A tone made from a table of 64 waves, one after another, like the PPG Wave and its descendants. Position picks the wave; move it with an envelope, an LFO or the mod wheel and the tone changes as it plays: a sine growing into a saw, a pulse narrowing, a voice saying its vowels, a bell gathering its partials. Audio sent into it bends its pitch (FM), as on the Oscillator.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `table` | Table | `harmonics` `pulse` `resonant` `vocal` `sync` `odd-even` `bell` `digital` | `"harmonics"` | rebuilds the sound when changed. Which waves: harmonics = a sine gaining harmonics until it is a saw; pulse = square to a thin needle; resonant = a saw with a peak climbing its harmonics; vocal = A E I O U; sync = a synced saw rising; odd-even = hollow square through saw to octave-y; bell = a pure tone gathering a bell's partials; digital = random 8-bit waves morphing, the PPG kind |
| `position` | Position | 0 … 1 | `0` | Which wave in the table plays: 0 = the first, 1 = the last. Modulate it: that is the point |
| `scan` | Scanning | `smooth` `stepped` | `"smooth"` | rebuilds the sound when changed. Smooth blends between neighbouring waves as Position moves; stepped jumps from wave to wave, the early PPG's audible stepping (each jump softened over 1 ms so it doesn't click) |
| `lofi` | Digital | `clean` `8-bit` `6-bit` | `"clean"` | rebuilds the sound when changed. Clean = the waves as made; 8-bit = each held in 128 steps of 256 levels, as the PPG's 8-bit converters played them: a gritty, glassy edge; 6-bit = 64 steps of 64 levels, rougher still. Never aliases: the grit is in tune with the note |
| `octave` | Octave | -3 … 3 | `0` |  |
| `semi` | Semitones | -12 … 12 | `0` |  |
| `fine` | Fine | -100 … 100 cents | `0` |  |
| `unison` | Unison | 1 … 7 | `1` | rebuilds the sound when changed. Copies, detuned against each other and spread across left and right: 1 = one; 3–7 = thick |
| `spread` | Spread | 0 … 100 cents | `20` | only used with some other settings. How far the outermost copies are detuned |
| `fm` | FM depth | 0 … 10 | `1` | How strongly audio connected to its input bends its pitch (roughly the FM index). Nothing connected: no effect |
| `level` | Level | 0 … 1 | `0.7` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `position` -1 … 1, `level` -1 … 1, `fm` -10 … 10.

### `noise`: Noise

per note, sound out. Noise, for breath, wind, surf and percussion. White is bright and hissy, pink is even across the octaves (rain, wind), brown is deep and rumbling (surf, distant thunder).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `color` | Colour | `white` `pink` `brown` | `"white"` | rebuilds the sound when changed. |
| `level` | Level | 0 … 1 | `0.3` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `level` -1 … 1.

### `sampler`: Sampler

per note, sound out. Plays one of your recordings (data/audio/) across the keyboard: at its own pitch on the root note, higher and lower around it. Keys plays while you hold a key; Loop repeats the loop part while you hold it; One-shot plays to the end whatever you do.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `file` | Sample | a recording (`factory/<file>` or one of yours) | `""` | One of your recordings (Library) or a file you imported |
| `mode` | Mode | `keys` `loop` `one-shot` | `"keys"` |  |
| `root` | Root note | 0 … 127 note | `60` | The key that plays the sample at its own pitch |
| `start` | Start | 0 … 1 | `0` | Where in the sample to start (trim the beginning) |
| `end` | End | 0 … 1 | `1` | only used with some other settings. Where to stop (trim the end) |
| `loopStart` | Loop from | 0 … 1 | `0.3` | only used with some other settings. |
| `loopEnd` | Loop to | 0 … 1 | `0.9` | only used with some other settings. |
| `tune` | Tune | -24 … 24 st | `0` |  |
| `fine` | Fine | -100 … 100 cents | `0` |  |
| `level` | Level | 0 … 1.5 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `level` -1 … 1.

### `granular`: Granular

per note, sound out. Plays a recording as a cloud of tiny overlapping grains: freeze one moment of it into a pad, smear it into a texture, or scan slowly through it. Its settings change sounding notes as you move them.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `file` | Sample | a recording (`factory/<file>` or one of yours) | `""` | One of your recordings (Library) or a file you imported |
| `root` | Root note | 0 … 127 note | `60` | The key that plays the grains at the recording's own pitch |
| `position` | Position | 0 … 1 | `0.3` | Where in the recording the grains come from |
| `spread` | Spread | 0 … 1 | `0.1` | How far around the position each grain is taken from, at random |
| `scan` | Scan | -1 … 1 | `0` | Moves through the recording while a note plays: 1 = at its own speed, 0 = frozen, below 0 = backwards |
| `size` | Grain size | 0.01 … 0.5 s (log) | `0.08` |  |
| `density` | Density | 2 … 100 /s (log) | `25` | Grains per second |
| `jitter` | Pitch spread | 0 … 1200 cents | `0` | Each grain's pitch varies at random by up to this much |
| `width` | Stereo width | 0 … 1 | `0.5` |  |
| `tune` | Tune | -24 … 24 st | `0` |  |
| `level` | Level | 0 … 1.5 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `level` -1 … 1, `position` -1 … 1, `spread` -1 … 1, `size` -0.5 … 0.5 s, `density` -100 … 100 /s, `pitch` -4800 … 4800 cents, `scan` -2 … 2.

### `organ`: Drawbar organ

per note, sound out. A tonewheel organ voice: nine drawbars (0–8) at the classic footages, 16' (an octave below) to 1' (three octaves above), plus percussion (a struck 2nd or 3rd harmonic, which takes over the 1' drawbar as on the organ) and key click. One oscillator per note, however many bars are out. Put a Rotary after it.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `bar1` | 16' | 0 … 8 | `8` |  |
| `bar2` | 5⅓' | 0 … 8 | `8` |  |
| `bar3` | 8' | 0 … 8 | `8` |  |
| `bar4` | 4' | 0 … 8 | `0` |  |
| `bar5` | 2⅔' | 0 … 8 | `0` |  |
| `bar6` | 2' | 0 … 8 | `0` |  |
| `bar7` | 1⅗' | 0 … 8 | `0` |  |
| `bar8` | 1⅓' | 0 … 8 | `0` |  |
| `bar9` | 1' | 0 … 8 | `0` |  |
| `perc` | Percussion | `off` `second` `third` | `"off"` | A struck harmonic at each note's start: second (4') or third (2⅔') |
| `percDecay` | Perc. decay | `fast` `slow` | `"fast"` | Fast fades away in about a second, slow in about four |
| `percTrig` | Perc. on | `first notes` `every note` | `"first notes"` | First notes: like the organ, percussion sounds only on notes played after all keys were up, so a legato line has it only on its first note. Every note: on each one |
| `click` | Key click | 0 … 1 | `0.3` |  |
| `level` | Level | 0 … 1 | `0.7` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `level` -1 … 1.

### `piano`: Piano

per note, sound out. A grand piano rebuilt from recordings of a real one (a Steinway model B, from the University of Iowa's Musical Instrument Samples): each note is the sum of its partials, every one ringing at the pitch, level and rate measured on the recording, plus the recorded strike of the hammer. Thirty notes were measured; the keys between them use their neighbour's. Stereo. Put a Pedal resonance and a reverb after it.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `octave` | Octave | -2 … 2 | `0` |  |
| `strike` | Strike | 0 … 1.5 | `1` | How much of the hammer's recorded strike is added to the ringing partials (1 = as recorded; 0 = the partials alone, softer at the start) |
| `velocity` | Velocity | 0 … 1 | `1` | How much playing harder makes it louder and brighter: 1 = the piano's own range (about 25 dB from soft to loud), 0 = always loud |
| `hardness` | Hammer | 0 … 1 | `1` | How hard the hammers' felt is: 1 = as recorded; lower gives the darker tone of soft playing at the same loudness (a felted or worn-in piano) |
| `detune` | Out of tune | 0 … 30 cents | `0` | Each note as three strings tuned this far apart, more on some keys than others: a few cents shimmers, 10 and up is a honky-tonk |
| `release` | Damper | 0.3 … 4 (log) | `1` | How quickly the damper stops a note when you let go (1 = a grand's: slower in the bass, and none above E6) |
| `level` | Level | 0 … 1 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `level` -1 … 1.

### `string`: String

per note, sound out. A physical model of a string: plucked by a finger, a pick, or struck by a felt piano hammer, ringing at the note's pitch. Damping darkens it as it rings, Stiffness sharpens its upper partials as on a piano, several strings per note beat against each other. For pianos, guitars, harps, harpsichords and clavs. A piano also needs a Soundboard after it.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `excite` | Played by | `pluck` `pick` `hammer` | `"pluck"` |  |
| `octave` | Octave | -2 … 2 | `0` |  |
| `position` | Position | 0.02 … 0.5 | `0.13` | Where it's plucked or struck, from the end (0.5 = the middle: round and hollow; near 0: thin and bright). A piano's hammers strike at about 1/8 (0.125), nearer the end in the top octaves |
| `brightness` | Brightness | 0 … 1 | `0.6` | How hard and sharp the pluck is, or how hard the hammer's felt (0.6 = a grand's) |
| `decay` | Decay | 0.1 … 30 s (log) | `3` | How long the fundamental rings while the key is held (with Coupling: its aftersound) |
| `highs` | Highs | 0.02 … 20 s (log) | `1.5` | How long the highs ring (a partial at 2 kHz; higher ones die sooner still): short = soft and woody, long = bright and ringing. A grand: about 7.6 s at C4, a nylon guitar 0.7 s |
| `keydecay` | Key → decay | 0 … 1 | `0` | Decay and Highs are for C4; at 1 they change across the keyboard as on a grand: about twice as long in the bass, under a second at the top |
| `stiffness` | Stiffness | 0 … 1 | `0` | How far the upper partials run sharp: 0.5 = a concert grand's strings (most in the treble, enough in the bass to give its growl), 0.6 an upright's, 1 = bell-like. Guitars: 0-0.1 |
| `strings` | Strings | 1 … 3 | `1` | Strings per note (a piano has three, tuned slightly apart) |
| `detune` | Detune | 0 … 30 cents | `2` | How far apart the strings are tuned: a little beats, a lot is honky-tonk |
| `coupling` | Coupling | 0 … 1 | `0` | only used with some other settings. How strongly the strings pull on the bridge they share: at 1, as on a piano, their sound first falls fast (the prompt sound) and then rings on (the aftersound) once their slight detuning sets them moving apart. Needs 2-3 strings |
| `phantom` | Phantom partials | 0 … 1 | `0` | The extra partials a string makes as it stretches when struck hard (sums and doubles of its own): the growl of a loud piano bass. Strongest in the bass, at fortissimo |
| `knock` | Knock | 0 … 1 | `0` | only used with some other settings. How much of the hammer's thud goes straight to the soundboard (hammer only; put a Soundboard after the string to hear it as a piano's knock) |
| `release` | Damper | 0.02 … 3 s (log) | `0.15` | How fast it stops when you let go |
| `velocity` | Velocity | 0 … 1 | `0.7` | How much harder playing makes it louder (and, with a hammer, brighter: the hammer moves faster and its felt squeezes harder) |
| `level` | Level | 0 … 1 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `level` -1 … 1.

### `filter`: Filter

per note, sound in, sound out. Shapes the tone. Lowpass makes it darker as the cutoff comes down.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `type` | Type | `lowpass` `highpass` `bandpass` `notch` | `"lowpass"` |  |
| `slope` | Slope | `24` `12` | `"24"` | rebuilds the sound when changed. only used with some other settings. |
| `character` | Character | `clean` `analog` `ms20` | `"clean"` | rebuilds the sound when changed. Clean: exact and neutral. Analog: a transistor ladder like a Moog's or a Prophet's: thicker, rounder, the bass thinning a little as resonance rises, saturating when driven, and singing by itself at the top of Resonance (about 18). No notch. MS-20: the Korg MS-20's gentler 12 dB filter whose resonance saturates inside its loop: the bass stays full, high Resonance screams and growls (more the louder the sound going in) and sings by itself above 18. Always 12 dB. For the MS-20's pair, put a high-pass and a low-pass Filter one after the other |
| `cutoff` | Cutoff | 20 … 20000 Hz (log) | `2000` |  |
| `resonance` | Resonance | 0 … 20 | `1` |  |
| `drive` | Drive | 0 … 1 | `0` | only used with some other settings. How hard the sound hits the filter: warmth, then grit (louder notes and chords saturate more) |
| `keytrack` | Key track | 0 … 1 | `0.5` | 1 = the cutoff follows the keyboard fully (centred on C4) |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `cutoff` -9600 … 9600 cents, `resonance` -20 … 20.

### `drive`: Drive

per note, sound in, sound out. Saturation on each note before the others are added (so chords stay clean, unlike Distortion on the whole sound): soft is warm, hard clips flat, fold folds back (metallic, buzzy), tube is lopsided and warm, rectify flips the bottom half up (an octave-up fuzz). Tone darkens what comes out.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `curve` | Curve | `soft` `hard` `fold` `tube` `rectify` | `"soft"` |  |
| `amount` | Amount | 0 … 1 | `0.3` |  |
| `tone` | Tone | 500 … 20000 Hz (log) | `20000` | A low-pass after the saturation: lower is darker (20 kHz = open) |
| `level` | Level | 0 … 1.5 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `tone` -4800 … 4800 cents, `level` -1 … 1.

### `lpg`: Low-pass gate

per note, sound in, sound out. A gate that gets duller as it closes, the way struck and plucked things do: each note opens it at once and it falls shut by itself, loudness and brightness together, fast at first and then with a soft tail. Use it instead of an Amp for woody, bongo-like plucks from any oscillator.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `mode` | Mode | `both` `gate` `filter` | `"both"` | rebuilds the sound when changed. Both: loudness and brightness close together. Gate: loudness only. Filter: brightness only (add an Amp to end the note) |
| `trigger` | Opens | `struck` `while held` | `"struck"` | rebuilds the sound when changed. Struck: each note is a ping that dies away by itself. While held: it stays open until the key is up, then closes |
| `decay` | Decay | 0.03 … 5 s (log) | `0.35` | How long it takes to close |
| `tail` | Tail | 0 … 1 | `0.4` | How much of the slow last part there is: 0 = a short knock, 1 = a long soft ring-out |
| `open` | Opens to | 200 … 20000 Hz (log) | `7000` | How bright it is when fully open (softer notes open less far) |
| `resonance` | Resonance | 0 … 15 | `1` |  |
| `velocity` | Velocity | 0 … 1 | `0.7` | How much harder playing is louder and brighter |
| `level` | Level | 0 … 1 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `cutoff` -9600 … 9600 cents, `level` -1 … 1.

### `amp`: Amp

per note, sound in, sound out. The note's loudness over time (attack, decay, sustain, release).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `attack` | Attack | 0.001 … 10 s (log) | `0.005` |  |
| `decay` | Decay | 0.001 … 10 s (log) | `0.3` |  |
| `sustain` | Sustain | 0 … 1 | `0.7` |  |
| `release` | Release | 0.001 … 10 s (log) | `0.3` |  |
| `velocity` | Velocity | 0 … 1 | `0.6` | How much harder playing is louder |
| `shape` | Attack shape | `linear` `analog` | `"linear"` | Analog: the attack rises fast and slows near the top, like a capacitor charging (punchier, the way analog envelopes move) |
| `level` | Level | 0 … 1 | `0.8` |  |
| `keytrack` | Key → time | 0 … 1 | `0` | Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4 |
| `veltime` | Velocity → time | -1 … 1 | `0` | Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `level` -1 … 1.

### `env`: Envelope

per note, modulates other modules. A shape over time (0 to 1) to modulate anything, e.g. the filter cutoff. Loop on: while the key is held it keeps going up over Attack and back down to Sustain over Decay, a shaped LFO that starts with the note.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `attack` | Attack | 0.001 … 10 s (log) | `0.005` |  |
| `decay` | Decay | 0.001 … 10 s (log) | `0.4` |  |
| `sustain` | Sustain | 0 … 1 | `0.3` |  |
| `release` | Release | 0.001 … 10 s (log) | `0.4` |  |
| `loop` | Loop | `off` `on` | `"off"` | On: while held, it rises to the top over Attack and falls back to Sustain over Decay, again and again |
| `shape` | Attack shape | `linear` `analog` | `"linear"` | Analog: the attack rises fast and slows near the top, like a capacitor charging (punchier, the way analog envelopes move) |
| `velocity` | Velocity | 0 … 1 | `0` | How much harder playing makes the envelope bigger (e.g. a brighter filter sweep); 0 = always the same |
| `keytrack` | Key → time | 0 … 1 | `0` | Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4 |
| `veltime` | Velocity → time | -1 … 1 | `0` | Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse |

### `lfo`: LFO

per note, modulates other modules. A slow wave (-1 to 1) for vibrato, wobble and movement; random = a new random value each cycle (sample & hold); rise = from the bottom up each cycle, then back down at once (for pumping and ducking). Starts again with each note, unless Restart is free.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `wave` | Wave | `sine` `triangle` `square` `saw` `rise` `random` | `"sine"` | rebuilds the sound when changed. |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock each cycle to the song's tempo (a note length); off = the setting below |
| `rate` | Rate | 0.01 … 30 Hz (log) | `5` | only used with some other settings. |
| `delay` | Fade in | 0 … 5 s | `0` |  |
| `depth` | Depth | 0 … 1 | `1` |  |
| `phase` | Start at | 0 … 1 | `0` | rebuilds the sound when changed. only used with some other settings. Where in its cycle the wave is when a note starts: 0 = the beginning, 0.5 = halfway through. Several LFOs at the same rate with different starts follow each other round |
| `restart` | Restart | `each note` `free` | `"each note"` | Each note: the wave starts again with every note. Free: it keeps running as if it never stopped, so each note of a chord catches it at a different point and they move out of step |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -20 … 20 Hz, `depth` -1 … 1.

### `chaos`: Chaos

per note, modulates other modules. A movement that never repeats (the Lorenz attractor): it circles, speeds up, then jumps to the other side when you least expect it. Each note takes its own path. Slow on a filter or pitch for something alive; fast (Speed 50+) on a level or cutoff for a growl.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rate` | Speed | 0.05 … 200 × (log) | `1` | How fast it wanders: 1 = slow drifting, 20 = restless twitching, above 50 a growl or buzz |
| `wild` | Wildness | 0 … 1 | `0.5` | Low = it circles one side for a long time before jumping; high = it flips about often |
| `output` | Output | `side` `height` | `"side"` | rebuilds the sound when changed. Side swings between -1 and 1, jumping from one side to the other now and then; height pulses more evenly, like breathing |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -100 … 100 ×, `depth` -1 … 1.

### `follow`: Follower

per note, sound in, modulates other modules. Listens to a sound and turns it into a movement: its loudness (an envelope follower), its pitch, or a gate when it gets loud. Connect a note's sound into it (a sample, noise, an oscillator), then drag from its dot to a setting: a drum loop opening a filter, a voice sample leading an oscillator's pitch. Per note; what it listens to needn't be heard itself.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `output` | Follows | `loudness` `pitch` `gate` | `"loudness"` | rebuilds the sound when changed. Loudness: 0 in silence up to 1 when loud (an envelope follower). Pitch: the pitch it hears, in octaves from the note (below); with an amount of 1200 cents on an oscillator's pitch, the oscillator plays what it hears. Gate: 0, then 1 while the sound is louder than the Threshold, rising and falling over Attack and Release |
| `gain` | Gain | 0.25 … 32 × (log) | `2` | only used with some other settings. How much the sound is boosted before it is measured: higher = a quieter sound moves it further (loudness stops at 1) |
| `attack` | Attack | 0.0005 … 1 s (log) | `0.005` | only used with some other settings. How quickly it rises when the sound gets louder: the time to 90% of a sudden step (on a steady tone, whose peaks come and go, about twice that) |
| `release` | Release | 0.005 … 4 s (log) | `0.15` | only used with some other settings. How quickly it falls when the sound gets quieter (the time to 10%): short = it follows every hit, long = a smooth swell |
| `threshold` | Threshold | -70 … 0 dB | `-36` | only used with some other settings. Gate: how loud the sound must be (after Gain) for the gate to open; it closes 6 dB below. Pitch: anything quieter than this is ignored and the last pitch is held |
| `ref` | Counted from | `the note` `C4` | `"the note"` | only used with some other settings. The note: 0 when what it hears is at the note played, so an oscillator moved by it (1200 cents) plays exactly what it hears. C4: counted from middle C, so the oscillator plays along transposed by the key you hold |
| `smooth` | Glide | 0.001 … 1 s (log) | `0.02` | only used with some other settings. How long it takes to move to a new pitch: short = it jumps with the sound, long = it slides |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `driver`: Driver

per note, modulates other modules. A recording you don't hear, played inside every note, whose movement moves other settings: a drum loop that makes a pad talk in rhythm, opens a filter on every kick or pushes a wavetable along; a sung phrase whose pitch an oscillator plays. Pick the recording, choose what it follows (its loudness, a gate when it gets loud, or its pitch), then drag from its dot to the settings it should move. Each note starts the recording; with Timing: to the tempo it keeps in time with the song at any bpm (and its pitch, unheard, moves with the speed, so Follows: pitch reads it shifted).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `file` | Recording | a recording (`factory/<file>` or one of yours) | `""` | The recording it plays (unheard): one of your recordings (Library) or a factory sample. A drum loop gives a rhythm, a voice a contour |
| `loop` | Loop | `on` `off` | `"on"` | On: the recording goes round for as long as the note lasts. Off: it plays once, then the movement rests at 0 |
| `timing` | Timing | `to the tempo` `as recorded` | `"to the tempo"` | To the tempo: the recording is sped up or slowed down to the song's tempo (from its Recording tempo), so its movement stays in time at any bpm. As recorded: it plays at its own speed. Unheard, so the change of pitch doesn't matter, but Follows: pitch then reads it shifted too |
| `bpm` | Recording tempo | 0 … 300 bpm | `0` | only used with some other settings. The tempo the recording was played at. 0 = from its name, e.g. "Drum Loop (100 bpm)"; with neither it plays as recorded |
| `start` | Start at | 0 … 1 | `0` | Where in the recording each note starts it |
| `output` | Follows | `loudness` `pitch` `gate` | `"loudness"` | rebuilds the sound when changed. Loudness: 0 in silence up to 1 when loud (an envelope follower). Pitch: the pitch it hears, in octaves from the note (below); with an amount of 1200 cents on an oscillator's pitch, the oscillator plays what it hears. Gate: 0, then 1 while the sound is louder than the Threshold, rising and falling over Attack and Release |
| `gain` | Gain | 0.25 … 32 × (log) | `2` | only used with some other settings. How much the sound is boosted before it is measured: higher = a quieter sound moves it further (loudness stops at 1) |
| `attack` | Attack | 0.0005 … 1 s (log) | `0.005` | only used with some other settings. How quickly it rises when the sound gets louder: the time to 90% of a sudden step (on a steady tone, whose peaks come and go, about twice that) |
| `release` | Release | 0.005 … 4 s (log) | `0.15` | only used with some other settings. How quickly it falls when the sound gets quieter (the time to 10%): short = it follows every hit, long = a smooth swell |
| `threshold` | Threshold | -70 … 0 dB | `-36` | only used with some other settings. Gate: how loud the sound must be (after Gain) for the gate to open; it closes 6 dB below. Pitch: anything quieter than this is ignored and the last pitch is held |
| `ref` | Counted from | `the note` `C4` | `"the note"` | only used with some other settings. The note: 0 when what it hears is at the note played, so an oscillator moved by it (1200 cents) plays exactly what it hears. C4: counted from middle C, so the oscillator plays along transposed by the key you hold |
| `smooth` | Glide | 0.001 … 1 s (log) | `0.02` | only used with some other settings. How long it takes to move to a new pitch: short = it jumps with the sound, long = it slides |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `seq`: Step sequence

per note, modulates other modules. A row of up to 16 steps that plays round and round in time with the song, starting with each note: a melody (on an oscillator's pitch with an amount of 1200 cents, each unit of a step is a semitone), a rhythm (on a level) or a pattern for a filter. Each step is -12 to 12, a twelfth of the modulation's amount each.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `sync` | Step length | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"1/16"` | How long each step lasts, as a note length at the song's tempo; off = the Rate below |
| `rate` | Rate | 0.1 … 40 steps/s (log) | `8` | only used with some other settings. |
| `length` | Steps | 1 … 16 | `8` | How many steps before it starts again |
| `glide` | Glide | 0 … 1 | `0` | How much of each step is spent sliding to the next: 0 = jumps, 1 = always sliding |
| `depth` | Depth | 0 … 1 | `1` |  |
| `s1` | Step 1 | -12 … 12 | `0` | only used with some other settings. |
| `s2` | Step 2 | -12 … 12 | `12` | only used with some other settings. |
| `s3` | Step 3 | -12 … 12 | `7` | only used with some other settings. |
| `s4` | Step 4 | -12 … 12 | `12` | only used with some other settings. |
| `s5` | Step 5 | -12 … 12 | `0` | only used with some other settings. |
| `s6` | Step 6 | -12 … 12 | `12` | only used with some other settings. |
| `s7` | Step 7 | -12 … 12 | `3` | only used with some other settings. |
| `s8` | Step 8 | -12 … 12 | `7` | only used with some other settings. |
| `s9` | Step 9 | -12 … 12 | `0` | only used with some other settings. |
| `s10` | Step 10 | -12 … 12 | `0` | only used with some other settings. |
| `s11` | Step 11 | -12 … 12 | `0` | only used with some other settings. |
| `s12` | Step 12 | -12 … 12 | `0` | only used with some other settings. |
| `s13` | Step 13 | -12 … 12 | `0` | only used with some other settings. |
| `s14` | Step 14 | -12 … 12 | `0` | only used with some other settings. |
| `s15` | Step 15 | -12 … 12 | `0` | only used with some other settings. |
| `s16` | Step 16 | -12 … 12 | `0` | only used with some other settings. |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `sh`: Sample & hold

per note, modulates other modules. Catches a value and holds it until its clock ticks again, as on the ARP 2600: with nothing connected to its Input it catches white noise, so you get a new random value each tick (the classic burbling computer on pitch or cutoff). Connect an LFO, an envelope, the Key or even an oscillator to Input and it catches that instead: a slow LFO becomes a staircase, an oscillator a pattern that shifts as the two drift apart.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `clock` | Clock | `rate` `each note` | `"rate"` | rebuilds the sound when changed. Rate: it takes a new value on its own clock (Sync or Rate below), from the start of each note. Each note: once, when the note starts, and holds it for the whole note |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"1/16"` | only used with some other settings. Lock the clock to the song's tempo (a note length); off = the setting below |
| `rate` | Rate | 0.1 … 200 Hz (log) | `8` | only used with some other settings. How many times a second it takes a new value: a few = a slow random melody, 8-20 = the classic burbling computer, higher = a buzz |
| `glide` | Glide | 0 … 1 s | `0` | How long each new value takes to slide in: 0 = it jumps |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `input` -1 … 1, `rate` -50 … 50 Hz, `depth` -1 … 1.

### `slew`: Slew

per note, modulates other modules. Smooths a movement, like the ARP 2600's Lag: connect something to its Input (a Sample & hold, a square LFO, a step sequence, the Key) and it follows, taking Rise seconds to climb and Fall seconds to come down, so steps become glides and on-off becomes a swell. Portamento for anything.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rise` | Rise | 0.001 … 10 s (log) | `0.1` | How long it takes to climb to a higher value |
| `fall` | Fall | 0.001 … 10 s (log) | `0.1` | How long it takes to come down to a lower one |
| `shape` | Shape | `smooth` `linear` | `"smooth"` | rebuilds the sound when changed. Smooth: fast at first, easing in (as the 2600's lag does; within 5% of a jump of any size by Rise or Fall). Linear: a steady slide at one speed, so a bigger jump takes longer (Rise or Fall = from the very bottom, -1, to the very top, 1) |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `input` -1 … 1, `rise` -5 … 5 s, `fall` -5 … 5 s, `depth` -1 … 1.

### `fmop`: FM operator

per note, sound in, sound out. A sine at a ratio of the note's pitch, with its own envelope. Audio sent INTO it bends its frequency (FM): connect one operator into another for bells, electric pianos and basses.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `ratio` | Ratio | 0.25 … 16 (log) | `1` | Its frequency as a multiple of the note's (whole numbers sound harmonic, others bell-like) |
| `fine` | Fine | -100 … 100 cents | `0` |  |
| `fm` | FM depth | 0 … 10 | `1` | How strongly audio connected to its input bends it (roughly the FM index) |
| `attack` | Attack | 0.001 … 10 s (log) | `0.002` |  |
| `decay` | Decay | 0.001 … 10 s (log) | `1` |  |
| `sustain` | Sustain | 0 … 1 | `0.5` |  |
| `release` | Release | 0.001 … 10 s (log) | `0.4` |  |
| `velocity` | Velocity | 0 … 1 | `0.6` |  |
| `level` | Level | 0 … 1 | `0.7` |  |
| `keytrack` | Key → time | 0 … 1 | `0` | Higher notes shorter, lower notes longer, like a piano or a plucked string: 1 = half as long each octave above C4 |
| `veltime` | Velocity → time | -1 … 1 | `0` | Above 0: harder notes attack faster and ring longer (up to twice); below 0, the reverse |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `level` -1 … 1, `fm` -10 … 10.

### `vowel`: Vowel filter

per note, sound in, sound out. Makes the sound talk: three resonant peaks at the formants of a sung vowel. Sweep Vowel (0 = A, 1 = E, 2 = I, 3 = O, 4 = U) with an envelope, an LFO or the mod wheel for talkbox and robot voices. Works best on bright sounds (saws, pulses, noise).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `vowel` | Vowel | 0 … 4 | `0` | 0 = A, 1 = E, 2 = I, 3 = O, 4 = U, and everything between |
| `resonance` | Resonance | 2 … 30 | `10` | How sharp the peaks are: higher = more vocal, thinner |
| `shift` | Shift | -12 … 12 st | `0` | Moves the formants: down = a bigger, deeper voice; up = a smaller one |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `vowel` -4 … 4, `mix` -1 … 1.

### `ring`: Ring mod

per note, sound in, sound out. Multiplies the sound by a sine at a ratio of the note's pitch: metallic, bell-like, robotic.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `ratio` | Ratio | 0.25 … 16 (log) | `2.5` |  |
| `fine` | Fine | -100 … 100 cents | `0` |  |
| `mix` | Mix | 0 … 1 | `0.7` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `mix` -1 … 1.

### `resonator`: Resonator

per note, sound in, sound out. A tuned object that rings when struck: a bar, a bell, a glass, a plate, a drum skin, a string or a tube. Strike hits it at the start of each note; whatever you send into it sets it ringing too (short, noisy sounds work best: a noise burst, a drum kit, a piano note), and it answers at its own pitch. Follows the keys, or stays on one note so drums and samples ring a fixed pitch.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `shape` | Shape | `string` `tube` `bar` `bell` `glass` `plate` `drum` | `"bar"` | rebuilds the sound when changed. What rings: string and tube are harmonic (a tube has only the odd partials, hollow); bar, bell, glass, plate and drum have the uneven partials of those things |
| `tune` | Pitch | `keys` `fixed` | `"keys"` | Keys: it rings at the note you play. Fixed: always at the note below, whatever you play (for drum kits and samples) |
| `note` | Fixed note | 24 … 108 note | `60` | only used with some other settings. |
| `octave` | Octave | -3 … 3 | `0` |  |
| `semi` | Semitones | -12 … 12 | `0` |  |
| `strike` | Strike | 0 … 1 | `0.5` | Strikes it at the start of every note, harder and brighter the harder you play, so it sounds with nothing connected: a mallet instrument by itself. 0 = only what you send in sets it ringing |
| `decay` | Decay | 0.05 … 20 s (log) | `2` | How long its lowest partial rings |
| `damping` | Damping | -1 … 1 | `0.3` | How much sooner the higher partials die: 0 = all ring as long (glass, metal), 1 = the highs are gone at once (wood, skin); below 0 the highs outlive the lows, which nothing real does |
| `bright` | Brightness | 0 … 1 | `0.6` | How strongly the higher partials are set off |
| `position` | Position | 0.02 … 0.5 | `0.31` | Where it's struck: near the middle (0.5) every second partial is missing; near the end they all sound |
| `spacing` | Spacing | 0.5 … 2 (log) | `1` | Squeezes the partials together (below 1) or pulls them apart (above): 1 = the shape's own |
| `release` | Release | 0.02 … 20 s (log) | `1` | How long it rings on after you let go (never longer than Decay) |
| `width` | Stereo width | 0 … 1 | `0.5` | Partials alternate left and right by this much |
| `morphTo` | Becomes | `none` `string` `tube` `bar` `bell` `glass` `plate` `drum` | `"none"` | rebuilds the sound when changed. Another shape it can turn into while it rings: Morph (a setting and a modulation target) slides every partial from the first shape's ratio to this one's, so a bell can become a string, a bar a plate, as you hold it. None = it stays what it is |
| `morph` | Morph | 0 … 1 | `0` | only used with some other settings. How far it has become the second shape: 0 = the first, 1 = the second. Move it with an envelope, an LFO, chaos or the wheel and the partials glide while they ring |
| `stiff` | Stiffness | 0 … 1 | `0` | Stretches the higher partials apart, the way a stiff string or wire does (0 = the shape's own). As a target it can go below 0 and squeeze them together instead |
| `split` | Second pitch | -24 … 24 st | `0` | Every second partial belongs to another fundamental this far away: one body with two pitches. 0 = off |
| `just` | Just | 0 … 1 | `0` | Pulls each partial towards the nearest just interval above the note (fifths, thirds, sevenths of small whole-number ratios): at 1 they snap there, so when Morph, Stiffness or Spacing move them they ratchet from interval to interval |
| `mix` | Mix | 0 … 1 | `1` | 1 = only the ringing; lower lets the sound that struck it through too |
| `level` | Level | 0 … 2 | `0.8` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `pitch` -4800 … 4800 cents, `mix` -1 … 1, `level` -2 … 2, `morph` -1 … 1, `decay` -1 … 1, `damping` -2 … 2, `stiff` -1 … 1, `split` -2400 … 2400 cents, `just` -1 … 1, `spacing` -1 … 1.

### `drums`: Drum kit

per note, sound out. A kit of 16 drum pads on the standard drum notes (C1 kick, D1 snare, Eb1 clap, F#1 closed hat, Bb1 open hat, toms, cymbals), each its own little drum synth: edit them in the kit editor below. Tune, Decay and Tone here change every pad. For drum tracks; other notes play a short blip.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `tune` | Tune | -12 … 12 st | `0` |  |
| `decay` | Decay | 0.3 … 3 × (log) | `1` |  |
| `tone` | Tone | 0 … 1 | `0.5` | Darker to brighter |
| `level` | Level | 0 … 1 | `0.8` |  |

### `space`: 3D space

per note, sound in, sound out. Places each note around your head (binaural, for headphones). Spread scatters notes at random; Orbit circles them around you.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `azimuth` | Direction | -180 … 180 ° | `0` | 0 = in front, 90 = right, -90 = left, 180 = behind |
| `elevation` | Height | -60 … 60 ° | `0` |  |
| `distance` | Distance | 0.5 … 10 m (log) | `1.5` |  |
| `spread` | Spread | 0 … 180 ° | `0` | Each note goes somewhere at random within this many degrees of the direction |
| `orbit` | Orbit | 0 … 2 Hz | `0` | Circling speed (0 = still); set before playing |
| `orbits` | Orbit starts | `with each note` `together` | `"with each note"` | only used with some other settings. With each note: every note starts in front of you. Together: all notes share one circle, so each starts wherever the circle has got to (short notes, like drums, land all round you) |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `x` -10 … 10 m.

### `chorus`: Chorus

one for the whole sound (an effect), sound in, sound out. Widens and thickens the sound. Ensemble: three delays moved by a slow and a fast wobble a third of a cycle apart, left, centre and right: the lush shimmer of string machines. BBD: one short delay (about 3.5 ms) swept by a triangle, the echo added on one side and taken away on the other, like the bucket-brigade chorus of early-80s polysynths (wide in stereo, and the echo cancels in mono).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `mode` | Mode | `chorus` `ensemble` `bbd` | `"chorus"` | rebuilds the sound when changed. |
| `rate` | Rate | 0.05 … 5 Hz (log) | `0.6` |  |
| `depth` | Depth | 0 … 1 | `0.5` |  |
| `mix` | Mix | 0 … 1 | `0.4` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -5 … 5 Hz, `depth` -1 … 1, `mix` -1 … 1.

### `delay`: Delay

one for the whole sound (an effect), sound in, sound out. Echoes. Ping-pong bounces them left and right; tape wobbles and darkens them like an old tape echo.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `mode` | Mode | `normal` `ping-pong` `tape` | `"normal"` | rebuilds the sound when changed. |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock the echo time to the song's tempo (a note length); off = the setting below |
| `time` | Time | 0.01 … 2 s (log) | `0.35` | only used with some other settings. |
| `feedback` | Feedback | 0 … 0.95 | `0.35` |  |
| `tone` | Tone | 500 … 16000 Hz (log) | `4500` | How bright the echoes are |
| `wobble` | Wobble | 0 … 1 | `0.3` | only used with some other settings. Tape speed wobble (tape mode) |
| `mix` | Mix | 0 … 1 | `0.25` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `time` -1 … 1 s, `feedback` -0.9 … 0.9, `mix` -1 … 1.

### `soundboard`: Soundboard

one for the whole sound (an effect), sound in, sound out. A piano's soundboard: the wooden board that turns the strings' vibration into sound. Hundreds of resonances give strings the body, bloom and thud of a real instrument. Put it straight after String modules, before any reverb.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `type` | Board | `grand` `upright` | `"grand"` |  |
| `size` | Ring | 0.25 … 3 (log) | `1` | How long the board's resonances ring (1 = a piano's, about 0.4 s for the lowest) |
| `tone` | Tone | 500 … 8000 Hz (log) | `2500` | Where the board starts to roll off the highs (12 dB/octave above it; 2500 Hz matched a measured grand) |
| `width` | Width | 0 … 1 | `0.7` | How differently the two sides hear the board: 0 = mono |
| `mix` | Mix | 0 … 1 | `1` | A real piano is all soundboard (1) |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `mix` -1 … 1.

### `resonance`: Pedal resonance

one for the whole sound (an effect), sound in, sound out. The rest of a piano's strings, which ring along when the sustain pedal lifts their dampers: the shimmering halo of a pedalled piano. Only heard while the sustain pedal (or Caps Lock) is down, unless Strings ring is set to always. Put it after the strings, before the Soundboard, or straight after a Piano module.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `amount` | Amount | 0 … 1 | `0.5` | How much the other strings pick up |
| `ring` | Ring | 0.25 … 3 (log) | `1` | How long they ring (1 = a grand's strings) |
| `open` | Strings ring | `with the pedal` `always` | `"with the pedal"` | Always: as if the sustain pedal were held down for good, so the other strings answer every note without it |
| `direct` | Direct sound | 0 … 1 | `1` | How much of the sound itself passes through beside the strings' ringing: 0 = only the strings you didn't play |

### `reverb`: Reverb

one for the whole sound (an effect), sound in, sound out. A sense of space. Room and hall have early reflections; plate is dense and bright; ambience is short; lush is a big tail that keeps moving (its echoes drift in pitch a little, like a modulated studio reverb): for pads and ambient sounds. Spring is the tank in a guitar amp or an old modular: two or three springs whose echoes come back every few tens of milliseconds as a falling chirp (the drip), dark and metallic, crashing when you drive it hard: for surf guitar, dub and bleeps. File uses one of your recordings as the space (an impulse response).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `type` | Type | `room` `hall` `plate` `ambience` `lush` `spring` `file` | `"hall"` | rebuilds the sound when changed. |
| `file` | Impulse | a recording (`factory/<file>` or one of yours) | `""` | only used with some other settings. A recording of a space or a reverb (a WAV in data/audio/) |
| `size` | Decay | 0.2 … 10 s (log) | `2.5` | only used with some other settings. How long it takes to fade away |
| `predelay` | Pre-delay | 0 … 200 ms | `20` | A gap before the reverb starts: keeps the dry sound clear |
| `damping` | Damping | 0 … 1 | `0.5` | only used with some other settings. How much faster the highs die away than the lows (soft rooms: more) |
| `motion` | Motion | 0 … 1 | `0.5` | only used with some other settings. How much the tail moves: 0 = still, 1 = a seasick chorus |
| `springs` | Springs | `1` `2` `3` | `"3"` | only used with some other settings. How many springs in the tank: one is the plainest and most metallic (the same on both sides), two are left and right, three are the fullest |
| `drip` | Drip | 0 … 1 | `0.5` | only used with some other settings. How far each echo is smeared into a falling chirp (low notes arriving after high ones): more = drippier, more boing |
| `drive` | Drive | 0 … 1 | `0` | only used with some other settings. How hard the springs are pushed: loud hits crash and splash, as when an amp with a spring tank is kicked |
| `mix` | Mix | 0 … 1 | `0.25` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `mix` -1 … 1.

### `shimmer`: Shimmer

one for the whole sound (an effect), sound in, sound out. A reverb that blooms upward: its tail is pitched up (an octave, a fifth or two octaves) and fed back in, so each pass rings higher. The classic ambient wash.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `size` | Decay | 0.5 … 12 s (log) | `5` | How long the reverb takes to fade |
| `interval` | Shift | `octave` `fifth` `2 octaves` | `"octave"` | rebuilds the sound when changed. How far each pass of the tail is pitched up |
| `shimmer` | Shimmer | 0 … 0.9 | `0.5` | How much of the pitched-up tail is fed back: more = a brighter, longer bloom |
| `tone` | Tone | 1000 … 16000 Hz (log) | `6000` | How bright the shimmer is (a low-pass in the loop) |
| `damping` | Damping | 0 … 1 | `0.4` | How much faster the reverb's highs die away |
| `mix` | Mix | 0 … 1 | `0.35` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `mix` -1 … 1, `shimmer` -0.9 … 0.9.

### `phaser`: Phaser

one for the whole sound (an effect), sound in, sound out. A sweeping, swirling notch sound (think classic electric pianos and guitars).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rate` | Rate | 0.02 … 8 Hz (log) | `0.4` |  |
| `depth` | Depth | 0 … 1 | `0.7` |  |
| `feedback` | Feedback | 0 … 0.9 | `0.4` |  |
| `mix` | Mix | 0 … 1 | `0.5` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -5 … 5 Hz, `depth` -1 … 1, `feedback` -0.9 … 0.9.

### `flanger`: Flanger

one for the whole sound (an effect), sound in, sound out. A jet-plane sweep from a very short, moving delay.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rate` | Rate | 0.02 … 5 Hz (log) | `0.25` |  |
| `depth` | Depth | 0 … 1 | `0.6` |  |
| `feedback` | Feedback | -0.9 … 0.9 | `0.5` |  |
| `mix` | Mix | 0 … 1 | `0.5` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -5 … 5 Hz, `depth` -1 … 1, `feedback` -0.9 … 0.9.

### `tremolo`: Tremolo

one for the whole sound (an effect), sound in, sound out. Pulses the volume up and down, or moves the sound left and right (Pan).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock each pulse to the song's tempo (a note length); off = the setting below |
| `rate` | Rate | 0.1 … 20 Hz (log) | `5` | only used with some other settings. |
| `depth` | Depth | 0 … 1 | `0.5` |  |
| `pan` | Pan | 0 … 1 | `0` | 0 = volume (tremolo), 1 = left and right (auto-pan) |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -20 … 20 Hz.

### `tape`: Tape

one for the whole sound (an effect), sound in, sound out. An old tape machine: wow (a slow wobble in pitch), flutter (a fast one), saturation as the tape is pushed, the highs lost to an aged tape, and hiss. For hazy, worn, lo-fi sounds.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `wow` | Wow | 0 … 1 | `0.3` | Slow pitch wobble, about once a second |
| `flutter` | Flutter | 0 … 1 | `0.2` | Fast pitch wobble, a shimmer |
| `saturation` | Saturation | 0 … 1 | `0.3` |  |
| `tone` | Tone | 1000 … 20000 Hz (log) | `9000` | Where the highs start to go |
| `hiss` | Hiss | 0 … 1 | `0.1` |  |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `wow` -1 … 1, `flutter` -1 … 1, `mix` -1 … 1.

### `eq`: EQ

one for the whole sound (an effect), sound in, sound out. Tone shaping: more or less bass, middle and treble.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `low` | Bass | -15 … 15 dB | `0` |  |
| `mid` | Middle | -15 … 15 dB | `0` |  |
| `midfreq` | Middle at | 200 … 5000 Hz (log) | `1000` |  |
| `high` | Treble | -15 … 15 dB | `0` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `low` -24 … 24 dB, `mid` -24 … 24 dB, `high` -24 … 24 dB.

### `compressor`: Compressor

one for the whole sound (an effect), sound in, sound out. Evens out the level: loud parts are turned down, so the whole sound can be louder and punchier.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `threshold` | Threshold | -60 … 0 dB | `-20` |  |
| `ratio` | Ratio | 1 … 20 :1 (log) | `4` |  |
| `attack` | Attack | 0.001 … 0.2 s (log) | `0.01` |  |
| `release` | Release | 0.02 … 1 s (log) | `0.2` |  |
| `gain` | Make-up | -12 … 24 dB | `6` | Level after compressing. The compressor already adds some make-up of its own (more the harder it works), so on a whole mix this is often below 0 |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `threshold` -60 … 60 dB.

### `shaper`: Distortion

one for the whole sound (an effect), sound in, sound out. Bends the wave: soft is warm saturation, hard clips it flat, fold folds it back on itself (metallic, buzzy), tube is lopsided and warm, rectify flips the bottom half up (an octave-up fuzz).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `curve` | Curve | `soft` `hard` `fold` `tube` `rectify` | `"soft"` |  |
| `drive` | Drive | 1 … 40 (log) | `4` |  |
| `tone` | Tone | 500 … 16000 Hz (log) | `8000` | A low-pass after the distortion: lower is darker |
| `mix` | Mix | 0 … 1 | `1` |  |
| `level` | Level | 0 … 1.5 | `0.6` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `tone` -12000 … 12000 Hz, `level` -1.5 … 1.5.

### `crusher`: Bitcrusher

one for the whole sound (an effect), sound in, sound out. Lo-fi: fewer bits makes it grainy and noisy, downsampling makes it gritty and adds metallic whistles (like old samplers and games).

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `bits` | Bits | 1 … 16 | `6` |  |
| `hold` | Downsample | 1 … 40 × | `4` | Each sample is held for this many: 4× = a quarter of the sample rate |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `bits` -15 … 15, `hold` -39 … 39.

### `stutter`: Stutter

one for the whole sound (an effect), sound in, sound out. Every so often repeats the slice that just played a few times, like a DJ's beat-repeat or a glitchy edit. Sync sets the slice to a note length at the song's tempo (else Size: 0.125 s = a 16th at 120 BPM); Reverse plays some repeats backwards, Fade lets them die away.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock the slice length to the song's tempo (a note length); off = the setting below |
| `size` | Size | 0.03 … 0.5 s (log) | `0.125` | only used with some other settings. |
| `chance` | Chance | 0 … 1 | `0.25` | How often a slice is repeated |
| `repeats` | Repeats | 1 … 8 | `3` |  |
| `reverse` | Reverse | 0 … 1 | `0` | How often a repeated slice plays backwards |
| `fade` | Fade | 0 … 1 | `0` | Each repeat quieter than the one before: 0 = all as loud, 1 = gone by the last |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `chance` -1 … 1.

### `freeze`: Freeze

one for the whole sound (an effect), sound in, sound out. Catches the last moment of sound and holds it as an endless drone: click Frozen while something plays, Listen to let the sound through again.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `state` | State | `listen` `frozen` | `"listen"` |  |
| `size` | Size | 0.05 … 2 s (log) | `0.4` | How much of the sound is caught (set before freezing) |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `frozen` 0 … 1.

### `grains`: Grain delay

one for the whole sound (an effect), sound in, sound out. Turns whatever is playing into a cloud: it keeps the last few seconds and replays them as short overlapping grains, each from a little further back, at its own pitch, forwards or backwards. Feedback sends the grains round again (with Pitch, each pass climbs or falls). Hold stops listening and keeps the cloud going on what it has.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock the delay to the song's tempo (a note length); off = the setting below |
| `time` | Delay | 0.02 … 2 s (log) | `0.25` | only used with some other settings. How far back the grains are taken from |
| `scatter` | Scatter | 0 … 1 | `0.3` | How much further back, at random, each grain may come from (1 = anywhere in the last 2 s more): 0 keeps the rhythm, 1 smears it |
| `size` | Grain size | 0.01 … 0.5 s (log) | `0.09` |  |
| `density` | Density | 1 … 80 /s (log) | `20` | Grains per second |
| `pitch` | Pitch | -24 … 24 st | `0` | Every grain shifted by this much |
| `jitter` | Pitch spread | 0 … 1200 cents | `0` | Each grain's pitch varies at random by up to this much |
| `reverse` | Reverse | 0 … 1 | `0` | How many of the grains play backwards |
| `feedback` | Feedback | 0 … 0.9 | `0.3` | How much of the cloud goes back in to be grained again |
| `width` | Stereo width | 0 … 1 | `0.8` |  |
| `hold` | Hold | `off` `on` | `"off"` | On: stops taking in new sound and keeps making grains from what it has |
| `mix` | Mix | 0 … 1 | `0.5` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `time` -2 … 2 s, `pitch` -24 … 24 st, `density` -80 … 80 /s, `feedback` -0.9 … 0.9, `hold` 0 … 1, `mix` -1 … 1.

### `spectral`: Spectral blur

one for the whole sound (an effect), sound in, sound out. Takes the sound apart into its frequencies and lets each one fade slowly, so notes smear into a wash that keeps their pitches but loses their edges. Frozen holds the wash as it is, as a steady drone with no loop in it, for as long as you like.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `state` | State | `listen` `frozen` | `"listen"` | Frozen: stops listening and holds what it has |
| `blur` | Blur | 0.05 … 30 s (log) | `2` | How long each frequency takes to fade away |
| `soften` | Soften attacks | 0 … 1 | `0.3` | 0 = new sounds appear at once; higher = they swell in, and short sounds (drum hits) hardly register |
| `mix` | Mix | 0 … 1 | `0.6` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `frozen` 0 … 1, `blur` -30 … 30 s, `mix` -1 … 1.

### `shift`: Frequency shifter

one for the whole sound (an effect), sound in, sound out. Moves every frequency in the sound up or down by the same number of Hz (not by an interval, as a pitch shift does), so harmonics stop lining up: a few Hz = a slow, swirling phase; tens of Hz = a clangorous, bell-like or metallic version of the sound; hundreds = something unrecognisable. With Feedback it climbs (or falls) round and round, like a barber-pole.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `shift` | Shift | -1000 … 1000 Hz | `30` | How far every frequency moves: + up, - down. Small amounts (1-10 Hz) swirl; large ones clang |
| `stereo` | Stereo | `same` `opposite` | `"opposite"` | Opposite: the right side moves the other way, so the sound spins between the speakers |
| `feedback` | Feedback | 0 … 0.95 | `0` | Sends the shifted sound back in after the delay, so each echo is moved again: a spiral of echoes climbing or falling |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | only used with some other settings. Lock the echoes to the song's tempo (a note length); off = the setting below |
| `time` | Delay | 0.005 … 2 s (log) | `0.25` | only used with some other settings. How long before each echo comes back, moved again |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `shift` -1000 … 1000 Hz, `time` -1 … 1 s, `feedback` -0.95 … 0.95, `mix` -1 … 1.

### `feedback`: Feedback

one for the whole sound (an effect), sound in, sound out. Sends sound backwards: connect a later effect into it, and connect it to an earlier effect, and what comes out of the chain goes round again (through every effect in between, each time). It is the one module allowed to make a loop. Low amounts thicken and lengthen; near 1 and above, the loop can sing by itself and carry on after you stop, until you turn Amount down or press Silence.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `amount` | Amount | 0 … 1.2 | `0.4` | How much goes round again. What the loop does also depends on the effects in it: a reverb or resonant filter adds its own gain |
| `tune` | Pitch | `free` `follows keys` `fixed note` | `"free"` | rebuilds the sound when changed. Free: the loop sings wherever the effects in it happen to ring. Follows keys: it is tuned to the last note played, so the feedback sings that note. Fixed note: always the same one |
| `note` | Note | 24 … 96 | `57` | only used with some other settings. As a key number: 60 = middle C, 57 = the A below |
| `interval` | Interval | -24 … 24 st | `0` | only used with some other settings. The feedback sings this far above or below the note: 12 = an octave up, 7 = a fifth, 19 = an octave and a fifth (what a guitar amp tends to do) |
| `focus` | Focus | 0 … 1 | `0.7` | only used with some other settings. How firmly the loop is held to that pitch: low = it may jump to another harmonic; high = one pure note |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | only used with some other settings. Lock the delay to the song's tempo (a note length); off = the setting below |
| `time` | Delay | 0.006 … 1 s (log) | `0.006` | only used with some other settings. How long before it comes round: very short = a ringing, metallic tone (6 ms rings at 167 Hz and its multiples; it can't be shorter); longer = repeats |
| `tone` | Tone | 200 … 16000 Hz (log) | `6000` | A low-pass in the loop: each pass is a little duller |
| `lowcut` | Low cut | 20 … 2000 Hz (log) | `60` | A high-pass in the loop: stops the lows building up |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `amount` -1.2 … 1.2, `time` -0.2 … 0.2 s, `tone` -4800 … 4800 cents, `lowcut` -4800 … 4800 cents.

### `scanner`: Organ vibrato

one for the whole sound (an effect), sound in, sound out. The tonewheel organ's scanner vibrato and chorus: a short delay line swept up and back about seven times a second. V1–V3 = vibrato, more each step; C1–C3 = the same mixed with the dry sound (the chorus jazz players leave on). Put it straight after the Drawbar organ, before the Rotary.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `mode` | Mode | `V1` `V2` `V3` `C1` `C2` `C3` | `"C3"` |  |

### `rotary`: Rotary

one for the whole sound (an effect), sound in, sound out. A rotating speaker cabinet (the organ's Leslie): a spinning horn for the highs and a drum for the lows, swirling the sound around. Slow (chorale) or fast (tremolo); it speeds up and slows down gradually (slowing takes longer), the horn quicker than the drum. Mod wheel up switches to fast.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `speed` | Speed | `slow` `fast` | `"slow"` |  |
| `wheel` | Mod wheel | `switches speed` `off` | `"switches speed"` |  |
| `inertia` | Inertia | 0.2 … 4 s (log) | `1` | How long the horn takes to spin up (it coasts down in 1.5× that; the drum takes 4.5× to spin up and 6.5× to slow down) |
| `depth` | Depth | 0 … 1 | `0.7` |  |
| `balance` | Horn / drum | 0 … 1 | `0.5` | 0 = all drum (lows), 1 = all horn (highs) |
| `drive` | Drive | 0 … 1 | `0.15` | The cabinet's amp: 0 = clean, a little rounds off loud chords, up to 1 = overdriven |
| `mix` | Mix | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `speed` -1 … 1.

### `glfo`: Global LFO

one for the whole sound (an effect), modulates other modules. One LFO for the whole sound (not one per note), for moving effects: sweep a delay's mix, a phaser's rate, a bitcrusher's bits… Drag from its dot to an effect's setting.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `wave` | Wave | `sine` `triangle` `square` `saw` | `"sine"` |  |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"off"` | Lock each cycle to the song's tempo (a note length); off = the setting below |
| `rate` | Rate | 0.02 … 20 Hz (log) | `0.5` | only used with some other settings. |
| `depth` | Depth | 0 … 1 | `1` |  |
| `phase` | Start at | 0 … 1 | `0` | rebuilds the sound when changed. Where in its cycle it starts (0.5 = halfway). Global LFOs all start together, so two at the same rate with different starts stay that far apart: three at 0, 0.33 and 0.67 take turns |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -10 … 10 Hz, `depth` -1 … 1.

### `genv`: Global envelope

one for the whole sound (an effect), modulates other modules. One envelope for the whole sound, for moving effects: it rises and falls again every time a note is played (any note). Drag from its dot to an effect's setting; give several different times and they move out of step.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `attack` | Attack | 0.001 … 10 s (log) | `0.01` |  |
| `decay` | Decay | 0.01 … 20 s (log) | `0.6` | How long it takes to fall back |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `gchaos`: Global chaos

one for the whole sound (an effect), modulates other modules. Chaos for the whole sound (not one per note), for moving effects: a delay's time, a feedback loop's amount, a frequency shifter's shift… It never repeats.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rate` | Speed | 0.05 … 200 × (log) | `1` | How fast it wanders: 1 = slow drifting, 20 = restless twitching, above 50 a growl or buzz |
| `wild` | Wildness | 0 … 1 | `0.5` | Low = it circles one side for a long time before jumping; high = it flips about often |
| `output` | Output | `side` `height` | `"side"` | rebuilds the sound when changed. Side swings between -1 and 1, jumping from one side to the other now and then; height pulses more evenly, like breathing |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `rate` -100 … 100 ×, `depth` -1 … 1.

### `gfollow`: Global follower

one for the whole sound (an effect), sound in, modulates other modules. A Follower for the whole sound: it listens to everything sent into it (notes, an effect's output) and moves effects, or notes' settings, with its loudness, pitch or gate. A drum part sent into it can duck a pad, open a delay or gate a reverb.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `output` | Follows | `loudness` `pitch` `gate` | `"loudness"` | rebuilds the sound when changed. Loudness: 0 in silence up to 1 when loud (an envelope follower). Pitch: the pitch it hears, in octaves from the note (below); with an amount of 1200 cents on an oscillator's pitch, the oscillator plays what it hears. Gate: 0, then 1 while the sound is louder than the Threshold, rising and falling over Attack and Release |
| `gain` | Gain | 0.25 … 32 × (log) | `2` | only used with some other settings. How much the sound is boosted before it is measured: higher = a quieter sound moves it further (loudness stops at 1) |
| `attack` | Attack | 0.0005 … 1 s (log) | `0.005` | only used with some other settings. How quickly it rises when the sound gets louder: the time to 90% of a sudden step (on a steady tone, whose peaks come and go, about twice that) |
| `release` | Release | 0.005 … 4 s (log) | `0.15` | only used with some other settings. How quickly it falls when the sound gets quieter (the time to 10%): short = it follows every hit, long = a smooth swell |
| `threshold` | Threshold | -70 … 0 dB | `-36` | only used with some other settings. Gate: how loud the sound must be (after Gain) for the gate to open; it closes 6 dB below. Pitch: anything quieter than this is ignored and the last pitch is held |
| `ref` | Counted from | `last note` `C4` | `"last note"` | only used with some other settings. Last note: 0 when what it hears is at the last key played. C4: 0 when it hears middle C, whatever you play |
| `smooth` | Glide | 0.001 … 1 s (log) | `0.02` | only used with some other settings. How long it takes to move to a new pitch: short = it jumps with the sound, long = it slides |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `gdriver`: Global driver

one for the whole sound (an effect), modulates other modules. A Driver for the whole sound (not one per note), for moving effects: a recording you don't hear, running on by itself (or restarted by every note), whose loudness, gate or pitch moves a delay, a reverb, a filter on everything… A drum loop pumping a pad's reverb in time with the song.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `file` | Recording | a recording (`factory/<file>` or one of yours) | `""` | The recording it plays (unheard): one of your recordings (Library) or a factory sample. A drum loop gives a rhythm, a voice a contour |
| `loop` | Loop | `on` `off` | `"on"` | On: the recording goes round for as long as the note lasts. Off: it plays once, then the movement rests at 0 |
| `timing` | Timing | `to the tempo` `as recorded` | `"to the tempo"` | To the tempo: the recording is sped up or slowed down to the song's tempo (from its Recording tempo), so its movement stays in time at any bpm. As recorded: it plays at its own speed. Unheard, so the change of pitch doesn't matter, but Follows: pitch then reads it shifted too |
| `bpm` | Recording tempo | 0 … 300 bpm | `0` | only used with some other settings. The tempo the recording was played at. 0 = from its name, e.g. "Drum Loop (100 bpm)"; with neither it plays as recorded |
| `start` | Start at | 0 … 1 | `0` | Where in the recording it starts (when the sound is chosen, or on every note with Restart: each note) |
| `restart` | Restart | `free` `each note` | `"free"` | Free: the recording runs on by itself from when the sound is chosen. Each note: it starts again from Start at every time a note is played |
| `output` | Follows | `loudness` `pitch` `gate` | `"loudness"` | rebuilds the sound when changed. Loudness: 0 in silence up to 1 when loud (an envelope follower). Pitch: the pitch it hears, in octaves from the note (below); with an amount of 1200 cents on an oscillator's pitch, the oscillator plays what it hears. Gate: 0, then 1 while the sound is louder than the Threshold, rising and falling over Attack and Release |
| `gain` | Gain | 0.25 … 32 × (log) | `2` | only used with some other settings. How much the sound is boosted before it is measured: higher = a quieter sound moves it further (loudness stops at 1) |
| `attack` | Attack | 0.0005 … 1 s (log) | `0.005` | only used with some other settings. How quickly it rises when the sound gets louder: the time to 90% of a sudden step (on a steady tone, whose peaks come and go, about twice that) |
| `release` | Release | 0.005 … 4 s (log) | `0.15` | only used with some other settings. How quickly it falls when the sound gets quieter (the time to 10%): short = it follows every hit, long = a smooth swell |
| `threshold` | Threshold | -70 … 0 dB | `-36` | only used with some other settings. Gate: how loud the sound must be (after Gain) for the gate to open; it closes 6 dB below. Pitch: anything quieter than this is ignored and the last pitch is held |
| `ref` | Counted from | `last note` `C4` | `"last note"` | only used with some other settings. Last note: 0 when what it hears is at the last key played. C4: 0 when it hears middle C, whatever you play |
| `smooth` | Glide | 0.001 … 1 s (log) | `0.02` | only used with some other settings. How long it takes to move to a new pitch: short = it jumps with the sound, long = it slides |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `gseq`: Global step sequence

one for the whole sound (an effect), modulates other modules. A step sequence for the whole sound (not one per note), for moving effects in a pattern: a bitcrusher's bits, a delay's mix, a grain delay's pitch… It keeps running, so it isn't restarted by notes. Each step is -12 to 12, a twelfth of the modulation's amount each.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `sync` | Step length | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"1/16"` | How long each step lasts, as a note length at the song's tempo; off = the Rate below |
| `rate` | Rate | 0.1 … 40 steps/s (log) | `8` | only used with some other settings. |
| `length` | Steps | 1 … 16 | `8` | How many steps before it starts again |
| `glide` | Glide | 0 … 1 | `0` | How much of each step is spent sliding to the next: 0 = jumps, 1 = always sliding |
| `depth` | Depth | 0 … 1 | `1` |  |
| `s1` | Step 1 | -12 … 12 | `0` | only used with some other settings. |
| `s2` | Step 2 | -12 … 12 | `12` | only used with some other settings. |
| `s3` | Step 3 | -12 … 12 | `7` | only used with some other settings. |
| `s4` | Step 4 | -12 … 12 | `12` | only used with some other settings. |
| `s5` | Step 5 | -12 … 12 | `0` | only used with some other settings. |
| `s6` | Step 6 | -12 … 12 | `12` | only used with some other settings. |
| `s7` | Step 7 | -12 … 12 | `3` | only used with some other settings. |
| `s8` | Step 8 | -12 … 12 | `7` | only used with some other settings. |
| `s9` | Step 9 | -12 … 12 | `0` | only used with some other settings. |
| `s10` | Step 10 | -12 … 12 | `0` | only used with some other settings. |
| `s11` | Step 11 | -12 … 12 | `0` | only used with some other settings. |
| `s12` | Step 12 | -12 … 12 | `0` | only used with some other settings. |
| `s13` | Step 13 | -12 … 12 | `0` | only used with some other settings. |
| `s14` | Step 14 | -12 … 12 | `0` | only used with some other settings. |
| `s15` | Step 15 | -12 … 12 | `0` | only used with some other settings. |
| `s16` | Step 16 | -12 … 12 | `0` | only used with some other settings. |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `depth` -1 … 1.

### `gsh`: Global sample & hold

one for the whole sound (an effect), modulates other modules. A Sample & hold for the whole sound (not one per note), for moving effects: a new random value (or whatever is connected to its Input: the wheel, a Global LFO…) on each tick of its clock or on every note played, held until the next.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `clock` | Clock | `rate` `each note` | `"rate"` | rebuilds the sound when changed. Rate: it takes a new value on its own clock (Sync or Rate below). Each note: every time any note is played |
| `sync` | Sync | `off` `4/1` `2/1` `1/1` `1/2` `1/2.` `1/2t` `1/4` `1/4.` `1/4t` `1/8` `1/8.` `1/8t` `1/16` `1/16.` `1/16t` `1/32` | `"1/16"` | only used with some other settings. Lock the clock to the song's tempo (a note length); off = the setting below |
| `rate` | Rate | 0.1 … 200 Hz (log) | `8` | only used with some other settings. How many times a second it takes a new value: a few = a slow random melody, 8-20 = the classic burbling computer, higher = a buzz |
| `glide` | Glide | 0 … 1 s | `0` | How long each new value takes to slide in: 0 = it jumps |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `input` -1 … 1, `rate` -50 … 50 Hz, `depth` -1 … 1.

### `gslew`: Global slew

one for the whole sound (an effect), modulates other modules. A Slew for the whole sound, for moving effects: follows what is connected to its Input (the wheel, a Global sample & hold, a Global step sequence…) with its own Rise and Fall times.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `rise` | Rise | 0.001 … 10 s (log) | `0.1` | How long it takes to climb to a higher value |
| `fall` | Fall | 0.001 … 10 s (log) | `0.1` | How long it takes to come down to a lower one |
| `shape` | Shape | `smooth` `linear` | `"smooth"` | rebuilds the sound when changed. Smooth: fast at first, easing in (as the 2600's lag does; within 5% of a jump of any size by Rise or Fall). Linear: a steady slide at one speed, so a bigger jump takes longer (Rise or Fall = from the very bottom, -1, to the very top, 1) |
| `depth` | Depth | 0 … 1 | `1` |  |

Modulation targets (`mod` `to: "<id>.<target>"`, amount range): `input` -1 … 1, `rise` -5 … 5 s, `fall` -5 … 5 s, `depth` -1 … 1.

### `rack`: Effect rack

one for the whole sound (an effect), sound in, sound out. A chain of effects you saved as a rack, as one module: its effects run in order, then Mix blends the result with the dry sound. Edit them in the card; Unpack turns them back into separate modules.

| Setting | Name | Values | Default | Notes |
|---|---|---|---|---|
| `mix` | Mix | 0 … 1 | `1` |  |
| `level` | Level | 0 … 2 | `1` |  |

<!-- END MODULES -->
