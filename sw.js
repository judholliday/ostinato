// Offline support for the travel version (registered by index.html only away from this Mac's
// server). Network first, so changes arrive whenever you're online; when offline, the copy saved
// on the last visit. Page addresses carry ?v=<time>, so they're matched without the query.
const CACHE = 'mkxl-travel-v22';

// Everything the travel version uses, saved when this is installed so the first visit is enough.
// (tools/selftest.mjs checks this list against the files: add new pages, styles and scripts here.)
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'sequencer.html', 'lab.html', 'library.html', 'recorder.html',
  'style.css', 'sequencer.css', 'jam.css', 'lab.css', 'recorder.css', 'library.css', 'theme.css', 'welcome.css',
  'pianos/steinway-b.json', 'pianos/steinway-b.strikes',
  'samples/Vowel Ah (C4).wav', 'samples/Glass Bell (C5).wav', 'samples/Wind.wav', 'samples/Music Box Phrase (C5).wav',
  'samples/Piano Chord (C4).wav', 'samples/Bowed Note (C3).wav', 'samples/Vowel Phrase (C3).wav', 'samples/Drum Loop (100 bpm).wav', 'samples/Vinyl Crackle.wav',
  'js/core/catalog.js', 'js/core/devices.js', 'js/core/icons.js', 'js/core/kv.js', 'js/core/knobs.js', 'js/core/audiodelay.js', 'js/core/audiosleep.js', 'js/core/audioclock.js', 'js/core/audioout.js', 'js/core/midiports.js', 'js/core/mode.js', 'js/core/history.js', 'js/core/qwerty.js', 'js/core/settings.js', 'js/core/setup.js', 'js/core/welcome.js', 'js/core/soundblocked.js', 'js/core/soundpicker.js', 'js/core/sounding.js', 'js/core/spectral.js', 'js/core/soundprint.js', 'js/core/spectroedit.js', 'js/core/storage.js', 'js/core/tips.js', 'js/core/library.js', 'js/core/editsound.js', 'js/core/picker.js', 'js/core/palette.js', 'js/library/ui.js', 'js/library/preview.js', 'js/core/topbar.js', 'js/core/transfer.js', 'js/core/share.js', 'js/core/sharelink.js',
  'js/jam/model.js', 'js/jam/tosong.js',
  'js/lab/drums.js', 'js/lab/engine.js', 'js/lab/aidesign.js', 'js/lab/askai.js', 'js/lab/breed.js', 'js/lab/breedui.js', 'js/lab/compare.js', 'js/lab/match.js', 'js/lab/matchworker.js', 'js/lab/nudge.js', 'js/lab/toward.js', 'js/lab/offspring.js', 'js/lab/fxworklet.js', 'js/core/loudness.js', 'js/core/masterout.js', 'js/core/m4a.js', 'js/lab/wavetables.js', 'js/lab/keys.js', 'js/lab/prophet5.js', 'js/lab/juno60.js', 'js/lab/polysix.js', 'js/lab/community.js', 'js/lab/patch.js', 'js/lab/racks.js', 'js/lab/patchview.js', 'js/lab/sounds.js', 'js/lab/sound-dates.js', 'js/lab/ui.js',
  'js/rec/audio.js', 'js/rec/bounce.js', 'js/rec/editor.js', 'js/rec/sampleinst.js', 'js/rec/ui.js',
  'js/seq/capture.js', 'js/seq/chords.js', 'js/seq/chordtools.js', 'js/seq/putclip.js', 'js/seq/demo.js', 'js/seq/engine.js', 'js/seq/generate.js', 'js/seq/starter.js', 'js/seq/newsong.js', 'js/seq/newsongui.js', 'js/seq/midifile.js', 'js/seq/mixer.js', 'js/seq/loops.js', 'js/seq/takes.js', 'js/seq/jamview.js', 'js/seq/songrender.js', 'js/seq/balance.js', 'js/seq/perfpad.js', 'js/seq/model.js', 'js/seq/songdiff.js', 'js/seq/versions.js', 'js/seq/versionsui.js',
  'js/seq/bandmate.js', 'js/seq/breed.js', 'js/seq/stock.js', 'js/seq/styles.js', 'js/seq/testsynth.js', 'js/seq/ui.js',
  'js/seq/ui/actions.js', 'js/seq/ui/chords.js', 'js/seq/ui/common.js', 'js/seq/ui/edit.js', 'js/seq/ui/editor.js', 'js/seq/ui/files.js', 'js/seq/ui/ideas.js', 'js/seq/ui/mixer.js', 'js/seq/ui/record.js', 'js/seq/ui/recorder.js', 'js/seq/ui/sounds.js', 'js/seq/ui/start.js', 'js/seq/ui/state.js', 'js/seq/ui/timeline.js', 'js/seq/ui/freeze.js',
  'js/xl/aiparams.js', 'js/xl/device.js', 'js/xl/fxdata.js', 'js/xl/korgfile.js', 'js/xl/params.js', 'js/xl/ports.js',
  'js/xl/sound-types.js', 'js/xl/soundlib.js', 'js/xl/soundtype.js', 'js/xl/sysex.js',
];
const key = url => new URL(url, self.registration.scope).pathname;

self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await Promise.all(ASSETS.map(async a => { const res = await fetch(a, { cache: 'reload' }); if (res.ok) await cache.put(key(a), res); }));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); // older versions
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Asked of the server each time (not the browser's own cache, which GitHub Pages lets keep a
      // file for 10 minutes): after an update, every module is the new one together.
      const res = await (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' }));
      if (res.ok) cache.put(key(req.url), res.clone());
      return res;
    } catch {
      const hit = await cache.match(key(req.url), { ignoreSearch: true });
      if (hit) return hit;
      throw new Error('offline and not saved yet');
    }
  })());
});
