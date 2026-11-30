// .m4a files (AAC in an MP4 container) from rendered audio, for listening on a phone or sending.
// Chrome's WebCodecs AudioEncoder makes the AAC frames (mp4a.40.2, 1024 samples a frame);
// writeM4a() (no DOM, tested in tools/rendertest.mjs) puts them in the container: ftyp, mdat (the
// frames), moov (one sound track: sample sizes, one chunk, and an edit list that skips the
// encoder's priming samples and ends at the true length, so players start and stop exactly).

export const AAC_FRAME = 1024;

const u32 = v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = v => [(v >>> 8) & 255, v & 255];
const str = s => [...s].map(c => c.charCodeAt(0));
// A box: size, type, then its bytes (arrays of numbers or Uint8Arrays).
function box(type, ...parts) {
  const len = 8 + parts.reduce((n, p) => n + p.length, 0), out = new Uint8Array(len);
  out.set([...u32(len), ...str(type)]);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];
// An MPEG-4 descriptor (tag, one-byte length: ours are short).
const desc = (tag, ...parts) => { const body = parts.flat(); return [tag, body.length, ...body]; };

// The AudioSpecificConfig for AAC-LC when the encoder doesn't give one.
export function ascFor(sampleRate, channels) {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const fi = rates.indexOf(sampleRate);
  return new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (channels << 3)]);
}

// frames: AAC frames (Uint8Array each, AAC_FRAME samples); length: the audio's true length in
// samples; delay: priming samples at the start to skip; asc: the AudioSpecificConfig.
export function writeM4a({ frames, sampleRate, channels = 2, asc = ascFor(sampleRate, channels), length, delay = 0, bitrate = 256000 }) {
  const ftyp = box('ftyp', str('M4A '), u32(0), str('M4A '), str('mp42'), str('isom'));
  const payload = frames.reduce((n, f) => n + f.length, 0);
  const mdatHead = new Uint8Array([...u32(8 + payload), ...str('mdat')]);
  const mediaLen = frames.length * AAC_FRAME;
  const maxSize = frames.reduce((m, f) => Math.max(m, f.length), 0);
  const esds = full('esds', 0, 0, desc(3, u16(1), 0,
    desc(4, 0x40, 0x15, 0, ...u16(maxSize), ...u32(bitrate), ...u32(bitrate), desc(5, ...asc)),
    desc(6, 2)));
  const mp4a = box('mp4a', new Array(6).fill(0), u16(1), new Array(8).fill(0), u16(channels), u16(16), u16(0), u16(0), u32(sampleRate * 65536 >>> 0), esds);
  const sizes = frames.flatMap(f => u32(f.length));
  const stbl = box('stbl',
    full('stsd', 0, 0, u32(1), mp4a),
    full('stts', 0, 0, u32(1), u32(frames.length), u32(AAC_FRAME)),
    full('stsc', 0, 0, u32(1), u32(1), u32(frames.length), u32(1)),
    full('stsz', 0, 0, u32(0), u32(frames.length), sizes),
    full('stco', 0, 0, u32(1), u32(ftyp.length + 8)));
  const minf = box('minf', full('smhd', 0, 0, u16(0), u16(0)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), stbl);
  const mdia = box('mdia',
    full('mdhd', 0, 0, u32(0), u32(0), u32(sampleRate), u32(mediaLen), u16(0x55c4), u16(0)),
    full('hdlr', 0, 0, u32(0), str('soun'), u32(0), u32(0), u32(0), str('SoundHandler\0')),
    minf);
  const edts = box('edts', full('elst', 0, 0, u32(1), u32(length), u32(delay), u16(1), u16(0)));
  const tkhd = full('tkhd', 0, 7, u32(0), u32(0), u32(1), u32(0), u32(length), u32(0), u32(0), u16(0), u16(0), u16(0x100), u16(0), MATRIX, u32(0), u32(0));
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(sampleRate), u32(length), u32(0x10000), u16(0x100), u16(0), u32(0), u32(0), MATRIX, new Array(24).fill(0), u32(2));
  const moov = box('moov', mvhd, box('trak', tkhd, edts, mdia));
  const out = new Uint8Array(ftyp.length + mdatHead.length + payload + moov.length);
  let o = 0;
  for (const p of [ftyp, mdatHead, ...frames, moov]) { out.set(p, o); o += p.length; }
  return out;
}

// Whether this browser can make .m4a files at `sampleRate`.
export async function m4aSupported(sampleRate = 48000) {
  if (typeof AudioEncoder === 'undefined') return false;
  try { return (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2, bitrate: 256000 })).supported; } catch { return false; }
}

// [left, right] → the bytes of an .m4a file (AAC-LC 256 kbit/s).
export async function encodeM4a(chans, sampleRate, { bitrate = 256000 } = {}) {
  const frames = [];
  let config = null, failed = null, first = null;
  const enc = new AudioEncoder({
    output(chunk, meta) {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      if (first === null) first = chunk.timestamp;
      frames.push(b);
      if (meta?.decoderConfig?.description) config = meta.decoderConfig;
    },
    error(e) { failed = e; },
  });
  enc.configure({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2, bitrate });
  const n = chans[0].length, R = chans[1] || chans[0], STEP = 4096;
  for (let i = 0; i < n; i += STEP) {
    const len = Math.min(STEP, n - i), data = new Float32Array(len * 2);
    data.set(chans[0].subarray(i, i + len), 0);
    data.set(R.subarray(i, i + len), len);
    enc.encode(new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round(i / sampleRate * 1e6), data }));
  }
  await enc.flush();
  enc.close();
  if (failed) throw failed;
  // Priming: what the encoder put before the first sample (frames beyond the audio's own length).
  // A negative first timestamp says it exactly; otherwise the usual 2112 samples, or whatever the
  // frames hold beyond the length when that's less.
  const extra = frames.length * AAC_FRAME - n;
  const delay = first < 0 ? Math.round(-first * sampleRate / 1e6) : Math.max(0, Math.min(2112, extra));
  const desc = config?.description;
  const asc = desc ? new Uint8Array(desc instanceof ArrayBuffer ? desc : desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength)) : ascFor(sampleRate, 2);
  return writeM4a({ frames, sampleRate, asc, length: n, delay, bitrate });
}
