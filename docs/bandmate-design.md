# AI bandmate: suggested parts for a song (design)

Proposed 21 Dec 2026; nothing built. It comes before step 3 of `docs/sound-match-design.md`, which is
paused: the user would use this in every song, and matching a record only now and then.

## 1. The idea

Pick a track and a stretch of the song and press **Suggest**. A minute or less later there are three
parts written for that place. Each is a lane under the track, like a take. Click one to hear it in the
song; use it, change it, or forget it. Nothing in the song changes until you use one.

What it's for: a bassline under chords you have, a counter-melody that leaves room for the lead, drums
that change in the chorus, a fill into the next section. It answers what you made; it doesn't write
the song (New song… already writes first drafts).

## 2. What there is now, and why it isn't this

The pattern menu's **Ask the AI…** writes one pattern (`/api/pattern`, `js/seq/ui/ideas.js`):

| Now | Bandmate |
|---|---|
| Sees the pattern each other track *shows on screen* | Sees what every track *plays in these bars*, and just before and after |
| Told the chord progression as text | Told the chord under each bar, as heard there |
| Fills the pattern, so every section that plays it changes | A part for these bars only |
| The idea goes into the song at once (Original goes back) | Tried in place; the song is unchanged until you use it |
| A–D only, at the pattern's own length | Any stretch up to 16 bars |
| Six settings to fill in | One line of text, optional |
| Ideas are lost on reload | Kept with the song, as takes are |

So the bandmate **replaces** Ask the AI… and its panel; it isn't a second AI button. New idea (no AI),
Variation of this and From the library stay as they are. The panel's Density, Register and Style also
steer New idea: they move into the pattern menu beside it, or go (to settle when building).

## 3. Using it

1. **Where:** right-click a box → **Suggest a part…** (that track, that box's bars). With a loop set
   on the ruler, it's the loop's bars. An empty box works too. The same item replaces Ask the AI… in
   the pattern menu.
2. **What:** a small box by the pointer: one text line (optional, "busier in the second half"), three
   choices, and **Suggest**:
   - **New part** (the default on an empty box)
   - **Variation** of what's there (the default when something is): same identity, some changes
   - **Fill** into the next section: only the last bar or half bar changes
3. **While it writes:** the track's row says "Writing… 12 s" with Cancel. Playing and editing go on.
4. **Listen:** three lanes, marked with the AI icon, each with a sentence on the idea ("Answers the
   lead in the gaps, stays on the root under F"). Click to try, click another to switch, Esc to stop:
   all as takes work now.
5. **Then**, on a lane's right-click: what takes have (Use in <section>, Add, Use everywhere, Save as
   pattern, Crop, Split, Forget, Put back) and one new item, **More like this…**, which opens the same
   box with that suggestion as its start.

Suggestions not used are cleared when you ask again for the same track and bars, unless tried and
kept with **Keep**. They never push out takes you played: a track's 24-take limit drops unused
suggestions first.

## 4. What the AI is given

Built by a pure module (`js/seq/bandmate.js`), so it can be tested without the AI:

- Tempo, swing, meter, key, the section's name and place in the song, and the section after it.
- **The chord under every bar** of the stretch, with its notes spelled out as MIDI pitch classes.
- **Every other track as heard** in those bars (`renderSong`, after chord-following and crops): role,
  sound name, notes. Muted tracks are left out.
- **This track** elsewhere in the song, so a new part for the chorus belongs with the verse's, and
  what it plays here now (for Variation and Fill).
- The gaps: for melodies and basses, which beats the lead or the kick leaves free, worked out in code
  because the AI is unreliable at counting it from lists of notes.

The answer is notes at the pitches to be heard, with a sentence each. It goes through the providers
as now (`ai_providers.py`), and the song's notes are sent to whichever AI provider is set, as Ask the
AI… does today. Only at home: the travel version has no AI.

## 5. Checking before you hear it

Code checks each part, so you don't spend time on ones that are plainly wrong:

- **Dropped:** no notes, outside the bars, or the same as another suggestion or as what's there.
- **Mended:** notes past the end cut; notes far outside the role's range moved an octave; more than
  8 notes at once on an XL track thinned.
- **Measured, not mended:** notes on strong beats outside the chord, clashes a semitone from another
  part, how often it starts with the bass or lead. Unusual notes may be the good idea, so these only
  order the three. They also give the trial in §7 its figures.

## 6. A bug this depends on: takes on tracks that follow the chords

Found while designing this, and it affects takes you play today. A take is tried exactly as played,
but using it makes it a pattern, and a track set to **Moves with the chords** then moves its notes
again. Over Am | F | C | G, a take of 45 41 48 43 plays as 45 38 52 41 once used. "Fits to the chords"
came out right in the same test, since those notes were already in the chords; others would be moved.

Fix: a pattern made from a take or suggestion is marked as holding its real notes (an optional field,
stored only when on, kept by `normalizeSong`), and the engine and `renderSong` play it as written.
When a take replaces only some of a box's bars, the rest is first written out as heard. The pattern
menu shows it ("Plays as recorded; follow the chords instead"), so it isn't a hidden change. A later
change of the song's chords doesn't move such a pattern unless you turn that off.

## 7. Steps

1. ✓ **Fix takes on chord-following tracks** (§6), with tests (23 Dec 2026; `asPlayed`, docs/notes/song.md). Worth doing whatever happens to the rest.
2. **Hear it before building it:** `bandmate.js`, the prompt and the checks, run from a script on
   copies of two or three of your songs: a bassline, a counter-melody and a drum variation each,
   rendered in the song as .m4a, beside what Ask the AI… gives for the same place. If they aren't
   clearly better, change the prompt or stop here, with no screens built.
   *23 Dec 2026: `js/seq/bandmate.js` (context, checks, ordering), `tools/bandmate_prompt.md` and
   `tools/bandmatetrial.mjs` (`ask <folder>`, `render <folder>`) are written and tested with made-up
   answers. The trial is Rainy Window's Hook and Badabada 1's last section, 4 bars each: bass, a
   melody on a new track, drums; rendered in `recordings/bandmate-2026-12-23/`, sent to the user,
   verdict awaited. The bandmate took 28–78 s a request (four at a time), Ask the AI 14–23 s. All 18
   parts passed the checks (one note cut). On paper: the bandmate's parts develop over the 4 bars
   and use the gaps; Ask the AI's are a bar or two repeated, as its pattern length is. To fix before
   step 3: the clash figure says 15–41% for parts that look fine, since it counts a semitone against
   any held seventh or ninth, so it shouldn't order them as it stands; and in a song whose written
   chords aren't what is played (Badabada 1), basslines followed the written ones and melodies the
   notes heard.*
   Correction (23 Dec): Badabada 1 was saved with Bass on solo, so its first melody and drum clips
   played only the bass, all six versions alike. Rendered again with solo let go; the trial now stops
   if the part's track can't be heard and prints each part's level beside the rest. Those written
   chords (the Ideas list's Jazz ii–V–I in C, first in the save of 30 Nov) weren't chosen by the user
   and no track follows them, so all of that song's parts were asked for with the wrong harmony. To
   decide before building: tell the AI the written chords only when a track follows them.
3. **The song page:** Suggest a part…, lanes, Keep, and taking out the Ask the AI… panel. clicktest
   with a made-up AI answer.
4. **More like this…** and **Fill**, if step 3 gets used.

Not planned: suggestions that appear without being asked for, parts for several tracks at once, a
chat, or choosing the sound (New song… and the Sound Lab do that).

## 8. Questions for the user

1. Which parts do you most want help with: bass, melodies, drums, chords? The step 2 trial and the
   prompt's effort go there first.
2. Should it be a safe player or a surprising one? Proposed: of the three, two that fit and one that
   takes a risk, marked as such.
3. Which songs should the trial use? The AI provider sees their notes, and sound and section names.
