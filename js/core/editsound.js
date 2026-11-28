// Edit a sound where it's used: the same from every page (a Sequencer track, a Jam layer, a take in
// Recent playing). An Ostinato Synth sound opens in the Sound Lab linked to where it came from: the
// Lab shows a link bar, and every change it makes is posted as { type: 'instrument', link, name,
// patch }, so the track or layer plays it at once. An XL sound opens in the XL editor (sent to the
// synth); its edits come back as 'program' messages, kept by the page that sent it.
//
//   editSound(channel, { link, from, title, sound })
//     link   an id the page recognises in 'instrument' and 'edit-ended' messages (e.g. 'seq:3')
//     from   the page it came from: 'sequencer', 'jam' or 'capture' (the link bar's way back)
//     title  what's being edited, e.g. the track's name
//     sound  { kind: 'lab', name, patch } or { kind: 'xl', name, data }
export function editSound(channel, { link, from, title, sound }) {
  if (sound?.kind === 'lab') {
    channel?.postMessage({ type: 'edit-sound', link, from, sound, title });
    parent.postMessage({ type: 'switch-view', view: 'lab' }, location.origin);
    return true;
  }
  if (sound?.kind === 'xl' && sound.data) {
    channel?.postMessage({ type: 'open-program', name: sound.name, data: [...sound.data] });
    parent.postMessage({ type: 'switch-view', view: 'instruments' }, location.origin);
    return true;
  }
  return false;
}

export const FROM_LABEL = { sequencer: 'Arrange', jam: 'the Jam view', capture: 'Recent playing' };
