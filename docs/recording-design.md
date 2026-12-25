# Recording: a loop region, takes, and one Rec

**Agreed and built 30 Nov 2026** (§8). Worked out with the user in conversation; their answers to the questions are in §9.

Why: today Arrange has two ways to record (● Rec adds notes into the pattern; Arm with Rec off keeps
takes for the session), the loop is always one whole section (⟳ Loop it), and you can't record a
take over the whole song. The user wants to loop any part of the song, record over it, keep every
pass as a take and decide afterwards what to do with each.

## 1. What it's like to use

**Arrange.** Drag across the bar ruler to set a loop region, or click a section's name, or click a
box on a track: the region becomes that stretch, that section or that box's bars. Arm a track, press
● Rec and Play. Each time round the region you play is kept as a **take**, stacked in lanes under the
track, where you played it. With no region, playing the song through makes one take as long as you
played. Nothing in the song changes while you record. Afterwards you **try** takes (click one: it
plays in place of what's there, without changing anything), crop or split them if you like, and
**use** one: in this box only, everywhere its pattern plays, or as a new pattern.

**Jam.** Return (or the Loop button) works exactly as now: what you just played becomes a loop and
starts playing at once, so you build layers. New: **Merge** combines loops (§6). ● Rec in the Jam view
makes one long take over the region instead of a take per pass; you crop it later in Arrange.

## 2. The loop region

- A region is a stretch of the song from a beat to a beat (`from`, `to` in song ticks, the user's
  answer to §9.2), drawn as the band on the ruler (the band ⟳ Loop it draws today). It isn't tied to sections: it can start part way into one
  section and end part way into another.
- Set by: **dragging on the ruler** (snaps to the timeline's Snap: bars, beats; ⌥ = beats); **clicking a section's name** (that section;
  today's ⟳ Loop it, still ⌥L); **clicking a box** on a track (that box's bars; a cropped box gives
  its cropped span, rounded out to beats); in the Jam view, **clicking a loop chip** (the bars
  its loop covers). Esc or ✕ on the band clears it; with no region the song plays through.
- Kept with the song (saved in the file, so it's there when you come back); setting or clearing it
  is an undo step.
- **As built (step 1):** clicking a section's name still shows its settings and clicking a box still
  opens it in the editor (those clicks already had jobs). A section is looped with ⟳ Loop it, ⌥L or
  its right-click, a box with **Loop this box** on its right-click. The Jam view still repeats the
  section you're in (its Repeat section key) and ignores the region; the region is kept for Arrange.
- **Sections don't change.** They stay the song's structure: names, what each track plays where.
- Engine: `loopSection` (a section index) becomes a range of ticks. Reaching `to`, it goes to `from`;
  starting mid-section it places every track where it would be at that bar (the engine already
  carries patterns on across sections and places cropped boxes, `place()`). Play from here, Render
  "the looped section" and the Jam view's "the section you're in repeats" use the range.

## 3. One recorder

- **● Rec is the one record button; Arm picks the track.** Rec with no track armed arms the
  selected one (shown on its row and said in a toast).
- While Rec is on and the song plays, everything you play on the armed track is recorded **in song
  time** (ticks from the top, as heard: `engine.tickAt(at − output delay)`), with its own timing and
  lengths, from when you press Rec until you stop. You hear yourself as now (the keys play the
  track); the song isn't changed while recording.
- **Arrange** cuts the recording each time the region comes round (a little early, as today's takes
  do, so a note played just before the loop point belongs to the next pass) → one take per pass.
  **Jam** keeps it whole → one long take. With no region, both give one take of everything played.
- Notes held across a cut or a section line keep their length.
- Recent playing (the drawer) keeps capturing everything, always, as the safety net it is now.
- Step entry while stopped (arm a track, click a step, play) is unchanged.

## 4. Takes

- Saved in the song (`takes`, per track, up to 24 a track, oldest unused dropped first), so they
  outlast a reload and are in Versions; left out of share links (they'd make links long).
- A take: `{id, ti, n, from, to, notes: [{t, len, note, vel}], made, pass?}`: `from`/`to` in song
  ticks, `pass` = which time round (Arrange) or none (a long take).
- Shown as lanes under the track on the timeline, at the bars where they were played: passes over
  the same region stacked, a long take as one lane across. Right-click: Try, Use…, Crop, Split here,
  Forget. The armed track always shows its lanes (empty with a one-line hint).
- **Try:** click a lane; while it's lit the song plays the take in place of what's there, from
  Arrange's Play or the Jam view. Nothing is changed; click again (or Esc) to stop trying.
- **Crop and split:** drag a lane's ends (snap = the timeline's Snap), ⌥-click to split one in two.
  A long take from the Jam view is cropped this way.
- Takes never go into the song by themselves.

## 5. Using a take

**Use…** on a take (or a part of it: the boxes it covers, or the ones you've chosen) asks, in a small
menu by the lane:

| Choice | What happens |
|---|---|
| **Replace in these boxes only** | Each box it covers gets a new pattern (A2, B2…, copy-on-write, like "Just this section"), made from the take's notes in that box's bars. Other sections playing the old pattern are untouched. |
| **Replace everywhere it plays** | The take's notes become the pattern itself, so every section playing it changes (the menu says which: "also Verse 2, Chorus"). |
| **Keep as a new pattern** | A new pattern from the take, put in these boxes; the old one stays for the other sections and can be put back with the box's Plays menu. (The same as the first choice, named for when you think of it as a version.) |
| **Add to what's there** | The take's notes are added to the box's pattern (overdub, what ● Rec does today), here only or everywhere, as above. |

A take spanning several sections is cut at the section lines and each piece goes into its own box. A
box whose span is longer than its pattern (the pattern repeats) gets a pattern as long as the box, up
to 16 bars. One undo step per use. **Original** on a lane puts back what that use replaced (today's
Original, which already leaves alone what you changed since).

## 6. Merging loops (Jam view)

The user's meaning (§9.1): after building several layers, combine them so they show as **one**, to cut
the clutter and take a single track over to Arrange.

- **Merge loops:** choose two or more loops on a track (⇧-click) and Merge turns them into one loop with all their notes.
  Its length is the shortest that all of them repeat in (as patterns of loops are made now,
  `stepsFromLoops`, at most 16 bars); each note keeps its timing.
- **Merge tracks:** dropped (30 Nov 2026): "layers" are the loops within one sound, not tracks.
- One undo step each.

## 7. What goes

- Today's session-only takes (Arm with Rec off while playing) and their per-section passes:
  replaced by §3–5.
- ● Rec writing straight into the pattern: becomes "Add to what's there" on a take.
- ⟳ Loop it as a section-only loop: becomes "click a section's name" (⌥L stays).
- PLAN.md phase 6 steps 16 and 18 are replaced by this page.

## 8. Steps

1. ~~**The region**~~ (built 30 Nov 2026; see As built in §2 and docs/notes/song.md): the engine's
   range of ticks, the ruler drag, Loop it and Loop this box, saved with the song, Render. The Jam
   view's chips setting it is left for step 4.
2. ~~**The recorder and takes in the song:**~~ (built 30 Nov 2026; docs/notes/song.md, "Recording
   and takes"): Rec + Arm, cutting per pass or not, lanes across the timeline, Try. As built: until
   step 3, a take's right-click has **Use in <sections>** (replaces what each box it covers plays) and **Save as pattern** (one take, all takes over the same bars, or several chosen with ⇧-click: each a pattern of its own, put nowhere)
   in place of the Use… menu, and ● Rec no longer adds notes straight into the pattern (that comes
   back as "Add to what's there"). Knob turns with Rec on still go into controller lanes.
3. ~~**Using takes:**~~ (built 30 Nov 2026): as built, no separate Use… menu: the take's right-click
   has Use in <sections> (only the bars the take covers change), Use everywhere B plays, Add to
   <sections>, Put back what was there (Original), Save as pattern (the "Keep as a new pattern"
   choice, put nowhere until picked from Plays), Split at bar x, and its ends drag to crop.
4. ~~**Jam view:**~~ (built 30 Nov 2026): Rec makes one long take (Arrange: Make a section from it,
   Cut into passes, crop, split, save); Merge: ⇧-click two or more loops in a track's row and press Merge
   (Merge tracks was dropped: the user means the loops within one sound). Loop chips setting the region (left from step 1) wasn't done: the Jam view still
   repeats the section you're in.
5. ~~Take out what §7 lists; notes and README.~~ (done 30 Nov 2026: the session takes and Rec writing into the pattern went in step 2; ⟳ Loop it stays as a way to loop a section; README, PLAN.md and CLAUDE.md updated.)

Each step is checked in the page with timed keys (as the Jam view was) before the next, and with you
after step 3.

## 9. Questions and the user's answers

1. "Merge layers": combine several layers into one, so there's less on screen and one track to take
   to Arrange (§6).
2. A region may start and end on a beat.
3. While trying a take, the timeline doesn't need to show it in the box: only the lane is lit.
