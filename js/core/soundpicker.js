// The sound picker: the picker (core/picker.js) offering sounds. Kept as its own call because many
// places choose a sound; what they get back is the catalog entry they always got (core/catalog.js:
// { key, instrument, name, type, bank, mine, sound }) or one of their own extra items.
//
//   openSoundPicker({ anchor, title, current, isCurrent, extra, instruments, outputs, type, onPick, ... })
//     type: the type to open on (default: the type of the sound in use)
// Anything else is passed on to openPicker (foot, onFoot, onClose, closeOnPick...).
import { openPicker, closePicker, typeIcon } from './picker.js';

export { typeIcon };
export const closeSoundPicker = closePicker;
export function openSoundPicker({ type, onPick, isCurrent, ...opts }) {
  return openPicker({
    ...opts, kinds: ['sound'], side: opts.side || (type ? `type:${type}` : undefined),
    isCurrent: isCurrent && (e => isCurrent(e.item || e)),
    onPick: x => onPick(x.kind ? x.item : x),
  });
}
