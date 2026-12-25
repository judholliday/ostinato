// How Ostinato makes its sound on this computer (Setup, Sound): two settings for slow computers,
// for every tab, and how the sound is doing. Every page that plays makes its AudioContext here.
//
//   audioSmooth  a buffer about four times as big (Chrome's 'playback' size): fewer crackles when
//                the computer is busy, and a longer wait from key to sound (measured on the user's
//                Mac, Dec 2026: 23 -> 92 ms)
//   audioLight   Light mode: the sound is made at half the output's own rate (22,050 or 24,000
//                samples a second), so every sound and effect needs about half the work (measured
//                0.43-0.56 of it) and has nothing above about 11 kHz. It has to divide evenly:
//                24,000 on a 44,100 output made Chrome's audio clock drift and jump by 20-40 ms.
//                Rendered songs and frozen tracks are still made at 48,000. (Fewer voices, unison copies and no drift were tried first:
//                most sounds saved under 15%.)
//
// An AudioContext can't change either after it's made, so a change waits for a reload.
import { setting } from './settings.js';

// The rate for Light mode on an output at `native`: an even part of it, near 24,000.
export const lightRate = native => native / Math.max(1, Math.round(native / 24000));
function nativeRate() {
  const probe = new AudioContext(), rate = probe.sampleRate;
  probe.close();
  return rate;
}
export const smoothOn = () => !!setting('audioSmooth');
export const lightOn = () => !!setting('audioLight');
const at = { smooth: smoothOn(), light: lightOn() }; // as this page started: what its sound uses
export const lightNow = () => at.light;
export const smoothNow = () => at.smooth;
export const needsReload = () => at.smooth !== smoothOn() || at.light !== lightOn();

// The contexts of every tab, kept on the host page (all the tabs are pages of the same site), so
// Setup can tell how the sound is doing from any of them.
function all() {
  try { return (window.top.ostinatoAudio ||= new Map()); } catch { return (window.ostinatoAudio ||= new Map()); }
}
export function makeAudio(name) {
  const ac = new AudioContext({ latencyHint: at.smooth ? 'playback' : 'interactive', ...(at.light ? { sampleRate: lightRate(nativeRate()) } : {}) });
  all().set(name, ac);
  return ac;
}

// How the sound is doing: [{ name, running, delay (ms from a note to the output), gaps (times the
// sound broke off since the page opened), gapMs } ]; gaps is null where the browser doesn't count them.
export function audioReport() {
  return [...all()].filter(([, ac]) => ac.state !== 'closed').map(([name, ac]) => {
    const s = ac.playbackStats;
    return { name, running: ac.state === 'running', delay: Math.round(((ac.baseLatency || 0) + (ac.outputLatency || 0)) * 1000),
      gaps: s?.underrunEvents ?? null, gapMs: s ? Math.round((s.underrunDuration || 0) * 1000) : null };
  });
}
