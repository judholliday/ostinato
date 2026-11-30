// Render song's options (js/seq/songrender.js), the .m4a writer (js/core/m4a.js) and 16-bit WAV:
// node tools/rendertest.mjs (also run by selftest).
import assert from 'node:assert/strict';
import { rangeTicks, sliceNotes, sliceAutos, wrapTail, finish } from '../js/seq/songrender.js';
import { writeM4a, ascFor, AAC_FRAME } from '../js/core/m4a.js';
import { encodeWav } from '../js/rec/audio.js';
import { normalizeSong } from '../js/seq/model.js';

// Sections: 4 bars of 4/4, 2 bars of 3/4 (96 ticks a beat), 4 bars of 4/4.
const song = normalizeSong({ tracks: [{ name: 'A' }], song: [{ bars: 4, play: ['A'] }, { bars: 2, play: ['A'], meter: '3/4' }, { bars: 4, play: ['A'] }] });
assert.deepEqual(rangeTicks(song), { fromTick: 0, toTick: 4 * 384 + 2 * 288 + 4 * 384 });
assert.deepEqual(rangeTicks(song, 1, 2), { fromTick: 1536, toTick: 1536 + 576 });
assert.deepEqual(rangeTicks(song, 2), { fromTick: 2112, toTick: 3648 });

// Notes in the range only, moved to 0.
const notes = [{ tick: 0, note: 60 }, { tick: 1535, note: 61 }, { tick: 1536, note: 62 }, { tick: 2111, note: 63 }, { tick: 2112, note: 64 }];
assert.deepEqual(sliceNotes(notes, 1536, 2112).map(n => [n.tick, n.note]), [[0, 62], [575, 63]]);
// Automation: each lane's last value before the range is in force at 0.
const autos = [{ ti: 0, target: 'level', v: 0.2, tick: 100 }, { ti: 0, target: 'level', v: 0.5, tick: 1400 }, { ti: 0, target: 'filter', v: 0.9, tick: 1536 }, { ti: 0, target: 'level', v: 1, tick: 1700 }, { ti: 0, target: 'level', v: 0, tick: 2200 }];
assert.deepEqual(sliceAutos(autos, 1536, 2112).map(a => [a.target, a.v, a.tick]), [['level', 0.5, 0], ['filter', 0.9, 0], ['level', 1, 164]]);

// Loop ending: the tail after the end is added in at the start.
{
  const d = Float32Array.from([9, 1, 2, 3, 4, 0.5, 0.25]); // lead 1, length 4, tail 0.5, 0.25
  const [w] = wrapTail([d], 1, 4);
  assert.deepEqual([...w], [1.5, 2.25, 3, 4]);
  const [f] = finish([w], 48000, 4, { fade: false, scale: 1 });
  assert.deepEqual([...f], [1.5, 2.25, 3, 4]);
}

// 16-bit WAV: header, and dither that is no more than a step either way.
{
  const n = 4800, x = new Float32Array(n).fill(0.25), w = encodeWav([x, x], 48000, 16), v = new DataView(w.buffer);
  assert.equal(w.length, 44 + n * 4);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getUint16(32, true), 4);
  let lo = Infinity, hi = -Infinity, sum = 0;
  for (let i = 0; i < n * 2; i++) { const s = v.getInt16(44 + i * 2, true); lo = Math.min(lo, s); hi = Math.max(hi, s); sum += s; }
  assert.ok(lo >= 8190 && hi <= 8194 && hi > lo, `dithered 0.25 → ${lo}…${hi}`);
  assert.ok(Math.abs(sum / (n * 2) - 8191.75) < 0.1, 'dither averages to the true value');
  assert.equal(encodeWav([x], 48000).length, 44 + n * 3); // 24-bit as before
}

// .m4a: every box's size adds up, the sample table matches the frames, the chunk offset points at
// the first frame, the edit list skips the priming and ends at the true length.
{
  const frames = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6, 7, 8, 9])];
  const m = writeM4a({ frames, sampleRate: 44100, length: 3 * AAC_FRAME - 2112 + 100, delay: 2112 });
  const v = new DataView(m.buffer), str = o => String.fromCharCode(...m.subarray(o, o + 4));
  const boxes = {};
  const walk = (o, end, path) => {
    while (o < end) {
      const size = v.getUint32(o), type = str(o + 4), p = path ? `${path}.${type}` : type;
      assert.ok(size >= 8 && o + size <= end, `${p} size ${size}`);
      boxes[p] = o;
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf'].includes(type)) walk(o + 8, o + size, p);
      o += size;
    }
    assert.equal(o, end);
  };
  walk(0, m.length, '');
  for (const b of ['ftyp', 'mdat', 'moov.mvhd', 'moov.trak.tkhd', 'moov.trak.edts.elst', 'moov.trak.mdia.mdhd', 'moov.trak.mdia.minf.stbl.stsd', 'moov.trak.mdia.minf.stbl.stsz', 'moov.trak.mdia.minf.stbl.stco']) assert.ok(b in boxes, b);
  const stco = boxes['moov.trak.mdia.minf.stbl.stco'], first = v.getUint32(stco + 16);
  assert.deepEqual([...m.subarray(first, first + 3)], [1, 2, 3]);
  const stsz = boxes['moov.trak.mdia.minf.stbl.stsz'];
  assert.equal(v.getUint32(stsz + 16), 3);
  assert.deepEqual([0, 1, 2].map(i => v.getUint32(stsz + 20 + 4 * i)), [3, 2, 4]);
  const elst = boxes['moov.trak.edts.elst'];
  assert.equal(v.getUint32(elst + 16), 3 * AAC_FRAME - 2112 + 100); // segment = the true length
  assert.equal(v.getUint32(elst + 20), 2112); // media time = after the priming
  assert.equal(v.getUint32(boxes['moov.trak.mdia.mdhd'] + 24), 3 * AAC_FRAME);
  assert.deepEqual([...ascFor(48000, 2)], [0x11, 0x90]); // AAC-LC, 48 kHz, stereo
  assert.deepEqual([...ascFor(44100, 2)], [0x12, 0x10]);
}
console.log('ok — render options, 16-bit WAV, .m4a');
