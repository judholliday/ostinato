# Make a sound from a recording

**Proposed 15 Dec 2026; the user answered §9 the same day** (one choice still open: §9.4's default). This is PLAN.md's
"Audio matching" idea, worked out.

Why: making a sound you have in your head, or one you heard on a record, takes knowing which of the
Sound Lab's modules make which part of it. Ask AI starts from words, and words lose most of a sound.
A recording keeps all of it. The aim: give Ostinato a recording of a sound, and get back an Ostinato
Synth sound that plays like it across the keyboard. You can then edit it, breed it and use it in
songs like any other sound.

This turns how we already work on imitations (research the target, render, measure, compare, A/B) into
a button: Ostinato proposes, renders, measures how far off it is, corrects and tries again.

## 1. What it's like to use

1. **Pick a recording.** In the Sound Lab, ✦ Ask AI gets a third choice next to New sound and Change:
   **From a recording**. Its picker shows your recordings, Recent playing's audio and factory samples.
   You can also drop in an audio file. The Library's recording rows and the spectrogram editor get
   **Make a sound from this…**, which opens the same panel with the recording filled in. This adds no
   new panel: it's one more way into the panel Ask AI already has.
2. **Pick the stretch.** The recording is drawn as a waveform with its spectrogram behind it. Ostinato
   chooses the first clear note (an onset, then a steady pitch or a decay) and marks it. You can drag
   to choose another stretch. It shows what it heard: "C3, 130.8 Hz · plucked · rings 2.4 s · a little
   vibrato". If several notes are found, you can tick up to three at different pitches (§6).
3. **Say what matters (optional).** One line: "the bark at the start matters more than the tail",
   "make it playable as a pad". This goes to the AI with the measurements.
4. **Make.** Rounds run with the panel open. Each round shows its candidates, each with a **match**
   figure and the main ways it differs, in plain words: "attack 92% · brightness 71% (too dark after
   0.3 s) · decay 85% · pitch movement 60% (no vibrato)". A row of round dots shows progress, and
   **Stop** keeps the best so far.
5. **Compare and choose.** For any candidate, **▶ Recording** and **▶ This** play the same note one
   after the other (⌥ toggles A/B on the same key). Its spectrogram sits beside the recording's, at the
   same scale. **Open** opens it unsaved, like Ask AI results (what was open is one Undo away).
   **Keep refining** runs more rounds starting from that candidate.

Nothing is saved, and no sound is changed, until you save it. The new sound's description says
"Made from <recording name>", and the Library shows that under From.

## 2. The sound print

This is a new file, `js/core/soundprint.js`, with no DOM, tested in `tools/matchtest.mjs`. It holds
the measurements of one note: the recording's stretch, or a candidate rendered playing the same note.
It is built on `core/spectral.js` (stft) and `core/loudness.js`.

| Part | What | Measured how |
|---|---|---|
| Pitch | fundamental, its drift and vibrato (rate, depth in cents), pitched or unpitched | autocorrelation per 20 ms frame (labrender's `pitch()`, made per frame), confidence per frame |
| Loudness shape | attack time, peak, decay to sustain, sustain level, release, how far it rings | RMS envelope in dB per 10 ms; the stretch's end = the note's release when there's a gap |
| Brightness over time | spectral centroid and roll-off per frame | stft, 2048 / hop 512 |
| Bands | the level of 24 log-spaced bands, 40 Hz–16 kHz, per frame | stft frames summed into bands; this carries the most information |
| Harmonics | the first 16 partials' levels relative to the fundamental, at the attack, 0.3 s and 1 s; how far they sit from exact multiples (bells, pianos) | peak search near n·f0 |
| Noise | how much is tone and how much is noise, at the attack and while it sustains | the share of energy within ±1 bin of the partials |
| Movement | tremolo and filter movement (rate, depth) | modulation spectrum of the loudness and centroid curves |
| Space | stereo width, and a reverb tail estimate (the decay slope once the note has stopped) | side/mid ratio; the slope of the band levels after the release |

The print also makes a **text summary** for the AI (about 40 lines: numbers in a few small tables,
not raw frames) and a **picture** (the spectrogram over its bands, made with `heat()`).

**Comparing two prints** (`comparePrints(target, candidate)`) gives a 0–100 **match** and a part score
for each row above. Each part score comes with the plain-word difference that the panel shows and the
AI reads ("brightness: 2.1 kHz vs 3.4 kHz at 0.3 s, candidate too bright"). Prints are lined up on
their onsets and compared on the recording's length. The overall match is a weighted average. Bands
and loudness shape weigh most, because they are what the ear notices first. The weights are tuned in
§7 so that the scores agree with listening.

**The pitch is set before comparing.** A candidate is always rendered at the recording's note, with the
cents left over going into the patch's tuning. Timbre is compared at the same pitch. This keeps the
rule that the perceived pitch stays steady while the timbre moves.

## 3. The loop

Each round:

1. **Propose.** The first round asks the AI for three candidates. It reads the print's text summary,
   the picture where the provider accepts images (§9.3), the user's line, the liked sounds (as Ask AI
   does), and the module reference Ask AI already uses (`build_lab_prompt.mjs`). Later rounds send the
   best candidate so far (with `compact()`), its print and the comparison's differences, and ask for
   three revisions: "fix the biggest differences, change no more than you need to".
2. **Render and measure.** Each candidate is played offline at the recording's note and length plus
   1.5 s (`OfflineAudioContext` + `LabSynth`, as `makeOffspring` does). It is levelled to the
   recording's loudness, then printed and compared. Candidates that are silent, blow up or keep growing
   are refused, with the checks Breed uses (`checkChild`).
3. **Refine locally, no AI.** The best candidate gets a short search: about 40 small changes, each
   rendered and compared, keeping whatever scores better. The changes are Breed's `mutateSound` at a
   low amount, plus **targeted nudges** that follow from the comparison: too bright → lower the
   cutoff or the envelope amount; attack too slow → shorten the attack; no vibrato → add a pitch LFO at
   the measured rate and depth. The nudges come from a small table that maps each part of the print to
   the settings that move it. That table is written by hand from `MODULES`, and the tests check that
   each nudge moves its part in the right direction. This takes about a minute and finds the fine
   values that the AI is bad at guessing.
4. **Stop** after 3 AI rounds (a setting: 1–6), when the match stops improving by more than 2 points,
   or on Stop.

Running time is about 2 minutes per AI round (what Ask AI takes now) plus the refinement, so 6–10
minutes for a full run. The panel says so before it starts.

**One main thread.** Renders run on the audio thread, but measuring runs on the page. The page yields
between renders (one render and one print, then `await` a frame), so the other tabs' notes don't wait.
The stft for one 3 s note is about 260 frames, a few ms. If this turns out too slow, the print can
move into a Worker.

**What a match may not do:** put the recording itself into a sampler, granular or Driver. Doing that
would match perfectly, and it would only be Sample, which exists already. Those modules may use
factory samples (breath, bowed metal…), which is how some real instruments are best made. The AI's
instructions say so, and `fromAnswer` refuses a patch that points at the target file.

## 4. Where it's kept

- At home, each run is one JSON in `data/lab-designs/`, with `mode: 'match'`. It has the recording's
  name and stretch, the target print, the user's line, and each round's candidates with their patch,
  print and scores. The same files already hold Ask AI's requests. The panel's recent list shows these
  runs too, so you can reopen one and Keep refining.
- The sound, once saved, is an ordinary sound. Its `about` note says what it was made from and the
  final match. The recording isn't part of the sound, so sharing the sound shares no audio.

## 5. The travel version

Ask AI needs serve.py, so the AI rounds are home only (as Ask AI is today). In the travel version,
everything that doesn't use the AI still works:
- the print, Compare and its A/B and spectrograms, which work with any sound and any recording,
- and **Breed toward a recording** (§8, step 2), which is step 3's local search started from the open
  sound.

## 6. One note first; the keyboard later

The user's answer (§9.2): match **what was recorded**, at the note it was recorded at. Only once
matches have been confirmed by listening and feedback do we extend to the rest of the keyboard.
Until then the sound uses the usual key tracking for its kind of instrument, and its description says
which note it was matched at.

Later (step 4): if the recording has notes at two or three pitches, the user ticks them, each is
rendered and compared, and the match is their average, so the sound learns key tracking (filter and
envelope follow the key) from the recording rather than from a guess.

## 6b. Sounds from records

Records are what the user expects to match most (§9.1). On a record, the sound is rarely alone: other
instruments, the mix's reverb and the mastering sit on top of it. The print would measure all of that.
In order:

1. **Find a moment where it's alone.** The stretch picker looks for this: an intro, a break, a held last
   note. It checks how steady the pitch is and how much of the energy sits outside the note's partials,
   and warns when the stretch looks crowded ("other instruments are playing here: the match will be
   rough"). This is enough for many records.
2. **Separate it (later, needs the user's OK first).** A stem splitter can pull out bass, drums, vocals
   and "other" from a mix. Demucs (MIT licence) runs locally from serve.py. It's a large download (a
   model of a few hundred MB), it takes about a minute per song on the Mac, and it leaves artefacts that
   the match would copy. So it's an option on the stretch picker, not the default. It's home only.

**Grit from records** (§9.5): copy what belongs to the sound, and not what belongs to the record.
- Copied: what moves with the note (pitch drift, breath, saturation, noise that starts and stops with
  the note).
- Left out: what is there before the note starts (hiss, hum, vinyl crackle, the room). The print
  measures that from the stretch just before the onset and takes it away.
- The panel says what it left out ("vinyl crackle and hiss not copied") with a switch to copy it too.

## 7. How we know it works

- **Self-matching** (`matchtest`, in selftest, no AI): render a factory sound as the target, start
  from a mutated copy (Breed, wild), and run the local search. The match must rise, and the distance
  in settings must shrink for the settings the nudges own. A print compared with itself must give 100,
  and two takes of the same sound with Drift on must give over 95.
- **Agreement with the ear:** 10 pairs of sounds that the user ranks by how alike they sound (in the
  listening queue), compared with the scores. The weights are tuned until the order agrees.
- **A benchmark of real targets:** the Iowa piano notes already in `recordings/piano/` (not shared),
  factory samples, and five recordings the user picks (§9.1). Each is run in full with the AI, and the
  final match, time taken and candidates go in a table in `docs/notes/sound-lab.md`, with .m4a demos
  of recording → result, as usual for sound work.
- **The XL as a known answer** (Mac only, later): play an XL program into the Scarlett, match it, and
  compare against the XL's own settings. The XL editor already knows what its program does, so this
  shows whether the matcher finds the right kind of sound or only something that sounds alike.

## 8. Order

Each step is useful on its own:

1. ✓ **Compare** ☁︎ (built 15 Dec 2026; `docs/notes/sound-lab.md`, Compare): `soundprint.js`, the comparison, and a Compare view in the Sound Lab (the open
   sound vs a recording: A/B, the two spectrograms, part scores in words). On its own, this already
   answers "how close is this sound?" while you edit by hand.
2. ✓ **Breed toward a recording** ☁︎ (built 21 Dec 2026; same notes): Breed's bar gets **Toward…** (pick a recording). The six children
   are made as usual, ordered by match, with the figure on each. **More like this** keeps searching
   from the chosen one. This adds the targeted nudges table. It works in the travel version.
3. **From a recording in Ask AI** (home): the AI rounds, the panel of §1, `data/lab-designs/` runs.
4. **Several notes** (§6) and **Keep refining**.
5. **Later:** match drum hits into a kit's pad; and, with the Mac, target the XL instead of the Ostinato
   Synth (an XL program dumped, played and recorded through the Scarlett each round: slower, but it
   gives XL sounds from recordings).

Steps 1–2 need no AI and can be built in a cloud session. Step 3 needs the AI settings on the Mac
to be tried for real.

## 9. The user's answers (15 Dec 2026)

1. **What first:** probably records. Hence §6b (finding a stretch where the sound is alone, stem
   splitting later) and a benchmark made mostly of short record excerpts the user picks (they stay in
   `recordings/`, not shared).
2. **What a match aims for:** what was recorded, at its note. Extend to the keyboard only after
   matches are confirmed by listening and feedback (§6).
3. **Spectrogram pictures to the AI:** yes. The picture helps the AI tell what kind of sound it is
   (pluck or pad, harmonic or bell-like, noisy attack, how the brightness moves), which the numbers
   don't make obvious. The numbers stay, for precision. Claude Code (`claude -p`, no tools) needs the
   picture passed as an image in its input (`--input-format stream-json`) or a Read allowed on that one
   file: to be checked when building step 3. The Anthropic and OpenAI providers take images directly.
4. **Time:** undecided; it depends on quality against cost. Where the time goes: rendering and
   measuring take seconds. Each AI round takes about 2 minutes, because the instructions are long (the
   module reference and example sounds, about 100 kB, roughly 26,000 tokens) and the AI writes three
   whole sounds. Ways to make it cheaper and faster: the instructions are the same every round, so
   providers that cache them (Anthropic, OpenAI) charge much less for them after the first round, and
   start answering sooner; later rounds send only the best sound and its differences; and the local
   search (free, about a minute) does the fine tuning. **Proposed default:** one AI round plus the local
   search (about 3 minutes), then **Keep refining** for another round when the result is close but not
   there. The panel shows each run's time and tokens, and step 3's benchmark measures how much a
   second and third round gain, so the default can be decided from numbers.
5. **Grit:** probably copy it, depending on the source: §6b.
