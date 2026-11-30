# The Library tab: review and proposal (29 Nov 2026)

You said the Library "is not very usable". I looked at it with the simulated synth (`?sim`, test data) and the travel version (`?static`), read the code (`library.html`, `js/library/ui.js`, `js/core/library.js`, `js/core/picker.js`), and counted what's in `data/` at home without opening anything.

## What it holds

| | At home (counted) | Test page |
|---|---|---|
| Your things | ~60: 9 songs, ~23 Ostinato Synth sounds, 26 XL sounds, 2 clips, 10 recordings, 3 racks / collections / jams | 9 recordings |
| Factory | ~1,650: 730 Ostinato Synth sounds, 847 XL sounds, 54 patterns, 12 collections, 6 racks, 9 samples, the Demo | the same |

So about 1 row in 30 is yours.

## What's hard

**1. You can't find your own things.**
- It opens on **Everything**, sorted by kind and then type, and shows only the first 400 rows. Those are the Demo and 399 sounds. Patterns, racks, clips, recordings and collections never show up ("1259 more: search, or choose a kind").
- Within a kind, your things are sorted by type, so your 23 sounds are spread among 1,577.
- **Yours** is in two places that do different things: the All / Yours / Factory switch at the top filters every tile, and *From › Yours* filters sounds.
- Bug: picking Yours while a tile it hides is chosen (Favourites, say) leaves the list saying "Nothing here." and nothing on the left lit.

**2. The left side is a long list.** With Sounds chosen it has **57 tiles, 1,826 px tall**: Everything, Favourites, Recent, 9 kinds, 13 sound types, then From (9), Style (12) and Character (12), all at the same size. You can choose only one of them at a time, so you can't ask for "Bass from the Prophet-5" or "Pads, Spacious". **Collections** is also a kind of its own, and its 12 factory entries are the same as the 12 Style tiles.

**3. The rows don't help you choose.**
- You can't hear a sound or a pattern from here. The only way is Open, which leaves the tab. (The picker and the Sound Lab's list both play what you step onto.)
- A single click on a row does nothing. A double-click opens it, or starts renaming if you click the name. ↑ ↓ do nothing.
- The detail column mixes collections, the description and tags. It often just says "Factory" or "microKORG classics" (the bank's name).
- Each row has up to eight parts (tick, ☆, icon, name, what, detail, date, buttons), and the buttons stay faded until you hover.

**4. What a row can do depends on its kind, and you can't tell:**
- Songs, jams, sounds and clips have **Open**. Collections have **Show**, which just filters the list.
- Recordings have ▶ ⬇ Spectrogram but no Open.
- Patterns and racks have **no buttons at all**, not even for your own (Rename and ✕ show only on hover, and only on your own things).
- **→ Song…** is on clips only.
- The tick boxes (for Export ticked) are greyed out on every factory row, so most of the page is disabled controls.

**5. When there's nothing of yours yet** (first run, or the travel version on a new device), Yours shows "Nothing here." It doesn't say what puts things in the Library (saving a song, keeping a take, saving a sound).

## Proposal: fewer places, and your things first

**A. It opens on Yours.** The first tile is **Yours**: everything of yours, newest first, under a heading per kind (Songs, Sounds, Clips, Recordings, Patterns, Racks, Collections), each heading with its count. This replaces the Everything tile and the All / Yours / Factory switch. When you have nothing yet, it says in one line how things get here, with a button to Factory sounds.

**B. The left side gets short:** Yours, Favourites, Recently used, then one tile per kind (Songs, Sounds, Patterns, Clips, Recordings, Effect racks). Inside a kind, yours come first under "Yours" and the factory ones follow under "Factory": the same list with two headings, so no switch is needed. The **Collections** kind goes: factory collections already are Style, and your own collections join Style too. Renaming or removing one of yours moves to that Style menu's ⋯.

**C. Sounds get four menus above the list, not 45 tiles:** **Type**, **From**, **Style**, **Character**. They work together (Bass + Prophet-5), show counts, and have ✕ to clear. The Sound Lab's library already filters this way, so both places will match. The left side drops from 57 tiles to 9.

**D. Rows: click to choose, hear what you choose.**
- A click selects a row and plays it: a sound plays its preview note (on the computer for Ostinato Synth sounds; for XL sounds, only when the XL is connected), a pattern plays on the Demo's sounds, and a recording plays. ↑ ↓ step through and play each one, as in the picker.
- **Enter**, a double-click or the row's one main button opens it. The button says where it goes: *Open in Song*, *Edit sound*, *Open in Recent playing*. Recordings and patterns get **Play** instead.
- Everything else moves into a **⋯** menu on the row, which a right-click also opens: Rename, Remove, Download, Spectrogram, → Song…, Favourite.
- The detail column becomes one plain line: the description, or for a sound where it's from. Bank names and "Factory" go.
- Rows end up with five parts: ☆, icon, name (with the kind and type under it in small text), detail, then the date and buttons.

**E. Choose several the way files do:** ⌘-click and ⇧-click select several rows, and a bar appears with **Export** and **Remove** (Remove asks first; Undo brings it back from deleted/). This replaces the tick column. Factory rows can be selected, but the bar says they're left out of Export.

**F. Keep:**
- Search (it already looks through everything, whatever is chosen).
- Favourites and Recent, shared with the picker.
- Renaming in place.
- The version on a shared song's row (`v3`). That arrives with the sharing branch, which isn't merged into main yet. The change is in the date cell, and I'll keep it when the two meet.

**G. The picker** (`core/picker.js`) keeps its layout for now: it's a small popover that pickers on every tab rely on. Two changes so the two places stay consistent: the same words (Yours first, Factory after), and Collections folded into Style.

**Not in this:** editing tags and collections in the Library (still in PLAN.md). XL sounds when the XL isn't connected play nothing. They still open in the XL editor.

## Questions for you

1. Should the Library open on **Yours** (A)? Or on **Recently used**?
2. Should a **click play** a sound (D), as the picker does? Or should playing need its own ▶?
3. Should the picker also get the four menus (C)? Or should that wait until you've tried them in the Library?

## What was agreed and built (29 Nov 2026)

Your answers: Yours first is fine (you haven't made many of your own yet, and you've used My Sounds mostly as favourites); a click needn't play; collections of your own, for a song or for sounds you like together; the microKORG XL's 847 sounds get in the way most of the time; the picker waits, since a ⌘K palette across the app might replace it (in PLAN.md's More ideas).

Built:
- **Opens on Yours.** Then Favourites, Recently used, one tile per kind, and **Your collections** with **+ New collection**. The left side is 9 tiles plus your collections, down from 57. The All / Yours / Factory switch and the Collections kind are gone.
- **Inside a kind, yours come first**, under a "Yours" heading, then the factory ones.
- **Sounds:** the Type / From / Style / Character menus (they work together, count within each other and hide empty choices, with ✕ Clear), and a **microKORG XL sounds** switch, off unless you turn it on. Your own XL sounds always show. A search that finds only hidden XL sounds says so and offers the switch.
- **Rows:** ☆, name (with type and where it's from under it), description, date, one button that says where it goes, and ⋯ (also a right-click). A click chooses a row; ⌘ and ⇧ choose several, with a bar for Add to collection…, Export and Remove. ↑ ↓ and Enter work too.
- **Your collections:** add from ⋯ or the bar, Take out, Rename, ♪ New song / Empty tracks, Remove collection. Each change has Undo.
- **Remove** now has Undo too: it keeps a copy and saves it back.
- Fixed on the way: renaming one of your sounds failed, because the page looked for the sound in the wrong place.

Still open:
- Hearing a sound or pattern from its row.
- Editing tags here.
- The ⌘K palette.
- Merging with the sharing branch: the `v3` cell is already in place, so it should go in cleanly.

## Later the same day: XL sounds follow the XL

You asked for the microKORG XL's sounds to show up only when the XL is plugged in and found. That now applies to the Library as well as the ⌘K palette, and the switch is gone. The rule covers the factory sounds and your own XL sounds, in every list, Favourites and Recently used included. While the XL isn't found, a line above the list says how many are left out and why: "847 microKORG XL sounds: they show while the XL is connected", or for a search, "112 … match".
