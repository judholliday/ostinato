// One way of saving and undoing for every page that edits a document (a song, a jam, a sound).
// No page, no DOM (tools/selftest.mjs).
//
// - The working copy is kept in the browser all the time (each page's 'working' entry), so a reload
//   or a closed window never loses anything.
// - Save names and keeps it. The file bar says "unsaved changes" (it has a saved version) or "not
//   saved yet", and Revert goes back to the saved version.
// - Opening or starting something else never asks and never refuses: if what you had has unsaved
//   changes, it stays one Undo away (with its name and file), and the page says so.
//
// An undo stack holds two kinds of entry: a string (the document before one edit) and a switch,
// { doc, meta } (another document, before you opened this one; meta is the page's own: its file
// name, whether it was saved...). Undoing a switch brings that document back as it was, and the
// edits under it in the stack are its own, so Undo keeps going back through them.
export const UNDO_DEPTH = 200;

export const unsavedText = hasFile => (hasFile ? 'unsaved changes' : 'not saved yet');

// An edit: the document as it was before it.
export function pushEdit(undo, redo, before) {
  undo.push(before);
  if (undo.length > UNDO_DEPTH) undo.shift();
  redo.length = 0;
}

// Before another document replaces this one. With unsaved changes it's kept as a switch and the
// result is true (say so); saved or untouched, it can be opened again, so its own edits are dropped
// (as before) and nothing is kept. Either way redo is cleared.
export function pushSwitch(undo, redo, { doc, meta, unsaved }) {
  redo.length = 0;
  if (!unsaved) {
    let i = undo.length;
    while (i > 0 && typeof undo[i - 1] === 'string') i--;
    undo.length = i;
    return false;
  }
  undo.push({ doc, meta });
  if (undo.length > UNDO_DEPTH) undo.shift();
  return true;
}

// Undo (from = undo, to = redo) or redo (the other way round). current: { doc, meta } of what's open.
// Returns the entry to restore (a string: an edit of this document; an object: a switch), or null.
export function step(from, to, current) {
  if (!from.length) return null;
  const entry = from.pop();
  to.push(typeof entry === 'string' ? current.doc : { doc: current.doc, meta: current.meta });
  return entry;
}
