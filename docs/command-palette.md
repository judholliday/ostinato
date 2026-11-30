# A ⌘K palette: proposal (29 Nov 2026)

You suggested, while reviewing the new Library, one search box across the whole app instead of reworking the picker. This is a first version to try beside the picker. It replaces nothing yet.

## What it is

**⌘K on any tab** (Song, Sounds, Library, and the Recent playing drawer) opens a search box in the middle of the window. Esc or a click outside closes it. ⌘K again also closes it.

**Empty**, it shows:
1. **Recently used**: the last 8 things you opened or picked anywhere. This is the same list as the Library's and the picker's Recent.
2. **Go to**: one row per kind (Songs, Sounds, Patterns, Clips, Recordings, Your collections). Choosing one narrows the box to that kind and shows a chip in the box (Backspace removes it).
3. **Commands**: a short list (below).

**As you type**, it searches everything the Library has, plus the commands, with the Library's search (`searchLibrary`: every word must match the name, type, tags, collections or description). The results come under headings: Commands, then Songs, Sounds, Patterns, Clips, Recordings, Collections. Within each heading, yours come first, then names that start with what you typed, then the rest. It shows up to 8 rows per heading, and "N more" opens that kind's full list.

**The microKORG XL's factory sounds** (847) are left out, as in the Library. When a search matches some of them, a last row says "12 microKORG XL sounds match: show them". Choosing it adds them for this search only. Your own XL sounds always show.

**Keys:** ↑ ↓ move, Enter opens, Esc closes. Each row is one line: an icon, the name, the type and where it's from in small text, and on the right where Enter takes it ("Song", "Sound Lab", "XL editor", "Recent playing").

## What Enter does

It sends the same messages the Library's Open button sends, so nothing new happens in the pages:

| Row | Enter |
|---|---|
| Song (yours, or the Demo) | `open-song`, then the Song tab |
| Old jam | `open-jam`, then the Song tab (opens in its Jam view) |
| Ostinato Synth sound | `open-instrument`, then the Sound Lab |
| microKORG XL sound | `open-program`, then the XL editor (at home only) |
| Clip | opens the drawer and sends `capture-open-clip` |
| Recording, pattern, rack, collection | the Library tab, with that row chosen (they have no page of their own to open in; this needs one new message, `library-show`) |
| Command | runs it |

Every pick goes into Recently used (`markUsed`). Opening a song or sound never loses work: with unsaved changes, what you had stays one Undo away (core/history.js), and the page's own toast says so.

## Commands (first version)

- Go to **Song: Arrange** / **Song: Jam** / **Sound Lab** / **microKORG XL editor** / **Library**
- **Recent playing** (opens the drawer)
- **New song…** (the New song dialog on the Song tab; this needs one new message, `new-song-dialog`)
- **Play** / **Stop** (the same `transport-cmd` the top bar's keys send)
- **Setup** and **Transfer** (open their dialogs on the tab you're on)
- **Show tips** / **Hide tips**

Each command shows its existing key where it has one, such as ⌥R for Recent playing.

## How it's built

- `js/core/palette.js`: the box. It is loaded from `topbar.js`, so every page has it with no changes to the pages. It draws inside the tab you're on, which fills the window anyway. The drawer has its own.
- It uses `loadLibrary()`, which the picker and Library already cache. The first ⌘K on a tab takes about 150 ms to gather the list at home. After that it's instant.
- The ordering and grouping are a pure function, `paletteResults(entries, commands, query, state)`, tested in selftest.
- Explaining sentences in the box get the `tip` class.
- ⌘K isn't used anywhere in the app yet. The computer keyboard's note keys ignore ⌘, so K still plays its note when ⌘ isn't held.

## What it might replace later

Only once you've used it and like it:
- **The Song tab's Open…** (songs and jams). The palette does the same thing, with songs and the Demo first.
- **Browse…** in the Sound Lab and in the XL editor (the sound picker over every instrument). It does the same: pick a sound, open it in its editor.
- **The Library tab's search box**, partly. The Library would stay as the place to tidy things up (rename, remove, collections, export), and finding would happen in the palette.

What it shouldn't replace: pickers that choose something **for** a place, where you listen before you decide. That includes a track's sound (try each, then Use or Back), the pattern library, a Sound Lab card's sample or impulse response, and the + Add module grid. Those need the place they're for and a preview, which a box in the middle of the window doesn't have.

## Not in this version

- Hearing a sound from its row.
- "Use on the selected track" from the palette (it only opens things).
- Searching inside a song (tracks, sections).
- Searching settings.

## Questions for you

1. **Commands:** is this list right, or would you add or drop some?
2. **Patterns, racks, recordings, collections:** should Enter take you to them in the Library, as proposed? Or should they be left out of the palette for now?
3. **The XL's factory sounds:** is the "N match: show them" row right? Or should they never show? (Answered: only while the XL is connected; see below.)

## What was agreed and built (29 Nov 2026)

Your answer: build it, but the microKORG XL's sounds (factory and yours) should only show while the XL is plugged in and found. So there is no "show them" row. When a search matches XL sounds while the XL isn't connected, one line says how many and that they show while it's connected.

Built as proposed otherwise:
- ⌘K (or Ctrl+K) on every tab and in the Recent playing drawer. ⌘K again, Esc or a click outside closes it.
- Empty: Recently used, Go to (one row per kind with its count), Commands.
- Typed: Commands, then each kind. Within a kind, yours come first, then names with a word starting with what you typed, then sounds whose type starts with it ("bass": Bass sounds before a bass drum), Ostinato's own sounds before the XL's. 8 rows per heading, with "N more…" showing the rest.
- Enter sends the Library's messages. Patterns, racks, recordings and your collections open in the Library with that row chosen (`library-show`). New song… opens the New song dialog (`new-song-dialog`). Song: Arrange is a new host view alias (`arrange`).
- Commands: Song: Arrange, Song: Jam, Sound Lab, microKORG XL editor, Library, Recent playing, New song…, Play, Stop, Setup, Transfer, Find the microKORG XL, Show/Hide tips. The travel version has no XL editor or Find.

"Found" is the XL editor's own state (its `xl-status` 'ok', the same one Setup shows). Two fixes there so that it's true:
- Plugging in or unplugging another device (the MPK) used to reset a found XL to "Ports selected".
- Plugging the XL back in after unplugging it now looks for it again. Before, that happened only once per page load.

Neither fix has been tried with the real XL yet.

Afterwards the Library got the same rule, in place of its microKORG XL sounds switch (see docs/library-review.md).
