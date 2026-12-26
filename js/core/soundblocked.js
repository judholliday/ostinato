// Chrome keeps a page silent until it has been clicked (or typed in), and a key on a MIDI keyboard
// doesn't count: someone who opens Ostinato and plays hears nothing. Pages call needSound with their
// AudioContext when a MIDI note arrives; if the sound still hasn't started a moment later, the host
// page (core/welcome.js) puts up "Click to turn the sound on".
const WAIT_MS = 400; // longer than a sleeping context takes to start again (core/audiosleep.js)
let checking = false;

export function needSound(ac) {
  if (checking || !ac || ac.state === 'running') return;
  checking = true;
  setTimeout(() => {
    checking = false;
    if (ac.state !== 'running') window.top.postMessage({ type: 'sound-blocked' }, location.origin);
  }, WAIT_MS);
}
