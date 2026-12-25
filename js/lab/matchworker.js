// Measures a rendered note away from the page's main thread, which every tab shares (a print takes
// up to half a second, and Breed toward a recording makes dozens). Used by match.js.
import { soundPrint, comparePrints } from '../core/soundprint.js';

let target = null;
onmessage = ({ data }) => {
  if (data.target) { target = data.target; return; }
  const { id, chans, sr, opts, pic } = data;
  try {
    const print = soundPrint(chans, sr, opts), result = comparePrints(target, print);
    if (!pic) delete print.pic;
    postMessage({ id, print, result });
  } catch (err) { postMessage({ id, error: err.message }); }
};
