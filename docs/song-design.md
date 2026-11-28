# Phase 4: one song, two ways to work on it

**Agreed and built (Nov 2026).** As built, two things differ from this page: Clear (Backspace) still means what it did in the Jam (what's waiting, else the newest loop, here in this section; with none left the track is silent here), and "Sit in the longest" sits in the longest pattern playing in the section, ordinary ones included. Details are in CLAUDE.md, Jam notes.

PLAN.md, phase 4: the Sequencer and the Jam become two views of **one song**: **Arrange** (today's
Sequencer) and **Jam** (today's Jam, working on that same song). This page says how. Nothing is
built until you've agreed it; the questions for you are collected at the end (§9).

## 1. What it's like to use

You open a song (or start one) and press **Jam**. The screen looks like today's Jam: a row per
track with its sound, level and mute, and the loops it plays. Along the top are the song's
**sections** where the Jam had moments. You play, press **Loop**, and what you just played becomes a
loop on that track in the section you're in, exactly as now (first loop sets the tempo, the first
hit is the one, loops fit within the longest, timing per loop after the fact).

Press **Arrange** and it's the same song in today's Sequencer: the loops you made are patterns, the
sections are on the timeline, and you can edit notes, add chords, automation, mix and export. Go
back to Jam and carry on. One Save, one Undo, one file. No more → Sequencer / → Jam copies.

## 2. What stays from each side

| From the Jam | From the Sequencer |
|---|---|
| Loop after the fact (`fitFirst`, `phrase`, `fitSpan`, `makeLoop`: js/jam/model.js, unchanged) | The song file, tracks, patterns, sections, the timeline |
| Loops of their own length and starting point, several on one track | The engine (Worker clock, 120 ms look-ahead, MIDI out, XL and other gear) |
| Timing per loop, changeable later (raw + quantize mode) | Mixer, effects, chords, automation, piano roll, AI, export, Render song |
| Moments switched on the next bar | Undo and saving (core/history.js) |
| Pads, macros, keys (Enter Loop, Backspace Clear, 1–8 track, ⇧1–9 section) | Recording into steps (● Rec) for those who want it |

What goes: the Jam's own clock (js/jam/engine.js), its own file kind, its working copy, and the
→ Sequencer / Sequencer → Jam conversions.

What comes for free: Jam layers can now play the **XL and other MIDI gear** (they're tracks), the
Jam gets the mixer, effects and chords, and anything you jam can be exported and rendered.

## 3. The song model: what changes

The song keeps its shape. Two additions, both optional (songs without them are unchanged):

### 3a. A pattern can be made of loops

```
pattern = { length, steps, ...as today,
            loops?: [ { offset, length, notes: [{ pos, len, note, vel, raw }], q: { mode, grid } } ] }
```

- `loops` is the Jam's loop list, exactly as a Jam layer keeps it today (ticks, 96 a beat).
- The pattern's **steps are worked out from its loops** (`stepsFromLoops`, the code `jamToSong`
  already uses: the shortest length every loop repeats in, capped at 16 bars; 1/16, 1/16T or 1/32
  by what fits; what's left as each step's timing offset). So the engine, grid, piano roll, AI,
  breeding, .mid and Render song all see an ordinary pattern and need **no changes**. Tested today:
  this plays the Jam's ticks exactly.
- In the Jam view the loops show as separate chips again, so you can still select one, change its
  timing (Q), or remove it, and the steps are worked out afresh.
- **Editing the steps by hand in Arrange** keeps what you hear but drops `loops` (the pattern
  becomes an ordinary one). The page says so once, and Undo brings the loops back. (Asked in §9.)

### 3b. A section can grow with what you play

`section.fit: true` (set on sections made in the Jam): its bars follow its longest pattern, so a
loop of 8 bars makes the section 8 bars. Setting the bars by hand in Arrange turns it off.

Nothing else in the file changes: a layer's level is the track's volume (the mapping → Sequencer
uses today), muting is the track's mute, the layer's sound is the track's sound.

## 4. Sections are the moments

Today a Jam has a live state plus moments (snapshots you go back to). On a song there's no separate
live state: **the section you're in is what you're changing.**

- **Loop** on a track adds the loop to the pattern that track plays in this section. If the track
  is silent here, a new pattern is made (the next free letter). If that pattern is also played in
  another section, it's copied first, so the other section doesn't change behind your back (the
  page says "made pattern C for this section").
- **Clear** takes this track's loops out of this section (its pattern for the section becomes silent).
- **+ Section** (where "+ Moment" was) makes a new section that starts as a copy of this one, and
  goes to it on the next bar. That's how you build up: jam a groove, + Section, add a lead, + Section,
  drop the drums.
- **Clicking a section** (or ⇧1–9, ← →) goes there on the next bar, as moments do now.
- While you're in the Jam view, the section you're in **repeats** until you go to another one
  (the engine's `loopSection`, already there). Arrange's Play song plays them in order.

## 5. One clock

The Jam view uses the Sequencer's engine in song mode with `loopSection` on the current section and
`jumpTo` for going to another at the next bar; both exist and are tested.

Two behaviours to decide (§9):
- **Phase.** Today a jam loop keeps its place against one clock that never restarts, so a 4-bar
  drum loop carries on unbroken when you switch moment on bar 3. In the song, a section starts its
  patterns from the top. Proposed: when you switch sections, **a pattern both sections play carries
  on where it was** instead of restarting (so a shared drum groove never jumps), and patterns that
  change start from their top on the bar line.
- **A loop added while playing** starts at the place in its cycle the clock is at now (as in the
  Jam today), not from its first note.

## 6. Where the code lives

**Recommended: the Jam view moves into the Sequencer page** as a second view
(`js/seq/jamview.js` for the screen, js/jam/model.js for the loop maths, unchanged), sharing the one
song, engine, sounds, undo and Save. The other way (keep jam.html as its own page and have it send
every change to the Sequencer's page) means two copies of the song kept in step by messages, and
keys played on one page sounding through another: more to go wrong, for nothing you'd notice.

The top bar's Sequencer and Jam tabs become one tab with **Arrange | Jam** (named Song in phase 5).

## 7. Old jams

- Opening a saved jam (the Library, Open…) opens it as a song: each layer a track, each moment a
  section, its loops kept as loops (§3a), so nothing is lost and its timing can still be changed.
- Saving writes a song. The old jam file is left where it is (in the Library under Jams until you
  remove it).
- The Jam's unsaved working copy, if there is one, opens once as an unsaved song.

## 8. Building it (each step usable, tests first, a commit each)

1. **Model** (no screen): `loops` on patterns, `stepsFromLoops`, `section.fit`, normalizeSong, and
   seqtest/jamtest cases: a jam round trip plays the same ticks; editing steps drops loops;
   copy-on-write when a pattern is shared.
2. **Engine**: carry on shared patterns across a section change; a loop added mid-cycle starts in
   phase (seqtest with the fake clock).
3. **Jam view** in the Sequencer page: tracks as layers, loops as chips, sections as the moment
   bar, Loop / Clear / Q / keys / pads / macros, playing through the Sequencer's sounds.
4. **Old jams open as songs**; the Jam tab and jam.html go; → Jam / → Sequencer go; Library and
   Open… list jams as songs to open.
5. Check in the browser with the computer keyboard (as the Jam was), then you try it with the MPK
   mini. Notes in CLAUDE.md, PLAN.md updated.

Not in this phase: the selected-thing panel in Arrange (step 12), other meters in the Jam view (it
stays 4/4, as now: a song in 7/8 opens in the Jam view with a note saying so), using Recent
playing's takes as the source for Loop.

## 9. Questions for you

1. **Editing a loop pattern's steps in Arrange**: drop the loops (what you hear stays; Undo brings
   them back), as proposed? Or refuse, and offer "Make it an ordinary pattern" first?
2. **Switching sections**: a pattern both sections play carries on instead of restarting, as
   proposed? (It's what the Jam does now; Arrange's Play song would do the same.)
3. **+ Section copies** the current section (proposed), or starts empty?
4. **One page** (Jam view inside the Sequencer page), as recommended?
5. **Loop into a pattern shared with another section**: copy it for this section (proposed), or
   change it everywhere it's used?
