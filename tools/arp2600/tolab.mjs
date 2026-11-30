// Builds the ARP 2600 patchbook (ARP Instruments, 100 patches) as Ostinato Synth sounds, from the
// transcription in tools/arp2600/charts.json:
//   node tools/arp2600/tolab.mjs   -> js/lab/arp2600.js (generated; don't hand-edit) and tools/arp2600/report.md
// The patchbook is for personal use, so js/lab/arp2600.js and the report stay out of the public repo
// with it (tools/publish.sh EXCLUDE). Levels come from tools/arp2600/gain.json (dB per patch number,
// set by rendering every sound in the page against the factory sounds of its type).
//
// How it works: the 2600 is a panel of modules joined behind the panel ("normalled"), which a patch
// cord breaks. Each patch is read as the panel: every input jack takes what its cord brings or, with
// no cord (and no dummy plug), its normal, through the slider in front of it. Following the
// connections back from the speakers gives, for each input, a sum of signals in volts, and each kind
// of signal becomes an Ostinato module: a VCO in AUDIO range an Oscillator (a copy for each place it
// is heard, at that place's level, and an unheard copy at level 1 where it moves a setting at audio
// rate), in L F range an LFO (or, heard as sound, a very low oscillator); the noise generator a Noise
// module; the VCF an analog ladder Filter; the ADSR and AR Envelopes; the VCA an Amp; the sample &
// hold, lag and envelope follower the Sample & hold, Slew and Follower modules; the ring modulator one
// input's copy with its level moved by the other (a true four-quadrant product); the voltage
// processors' inverters negative amounts and their +10 V a fixed offset; the electronic switch a
// two-step Global step sequence at the clock; the reverb the Reverb module's spring. Control voltages
// become modulation amounts (1 V/oct on pitch and cutoff: 1200 cents a volt).
//
// The 2600 is one voice that runs all the time; an Ostinato sound plays per note. So the envelopes'
// S/H GATE setting (the internal clock retriggering them, which makes the drum patterns and bird
// calls play by themselves) becomes the arpeggiator: hold a key and each clock tick is a new note, so
// the envelopes restart and the sample & hold (set to "each note") takes a new value, in time with the
// song (the clock's rate becomes the nearest note length at 120 bpm). VCOs used as LFOs run free so a
// pattern made by sampling one carries on across ticks.
//
// Ranges: see the constants below and the report; what no source gives is marked ASSUMED.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { normalizePatch, MODULES } from '../../js/lab/patch.js';

const root = new URL('../../', import.meta.url);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r = (v, d = 3) => +(+v).toFixed(d);
const n = v => (typeof v === 'number' ? v : Array.isArray(v) ? n(v[0]) : 0);

// ---- The 2600's ranges (sources in the report; ASSUMED where none was found) ----
// VCOs: AUDIO 10 Hz-10 kHz, L F 0.03-30 Hz (owner's manual; Korg's spec). The slider law isn't
// given: ASSUMED exponential, the panel's printed decades spread evenly over the track.
const HZ_AUDIO = v => 10 * 1000 ** (n(v) / 10);
const HZ_LF = v => 0.03 * 1000 ** (n(v) / 10);
// Fine tune: "a little less than half an octave" (owner's manual): +/-2.5 semitones about its centre.
const FINE = v => (n(v) - 5) / 5 * 250;
// VCF: 10 Hz-10 kHz by hand (manual, Korg); slider law ASSUMED exponential like the VCOs', fine tune
// ASSUMED like theirs.
const HZ_VCF = v => 10 * 1000 ** (n(v) / 10);
// Keyboard CV, 1 V/oct: 0 V ASSUMED at the lowest key (the patchbook's C1), which fits Korg's
// -3...+7 V for the lower voice (0-4 V over 49 keys, +/-2 V transpose, +/-1 V bend). The patchbook's
// C3 is middle C (MIDI 60), where Ostinato's key tracking is centred: there the CV is 2 V.
const MIDDLE = 60;
// Resonance self-oscillates "beyond about the halfway point" (manual; Korg). The Lab's ladder sings
// from about 19: ASSUMED 0 -> 0, 5 -> 17, 10 -> 19.6, so the top half sits at the edge of ringing.
const RES = v => r(n(v) <= 5 ? n(v) / 5 * 17 : 17 + (n(v) - 5) / 5 * 2.6, 2);
// Envelopes peak at +10 V (manual). Times: no official figure found (one owner measured about 1.5 s
// attack and 11-12 s decay at maximum): ASSUMED exponential sliders, attack 2 ms-2 s, decay 5 ms-10 s,
// release 5 ms-3 s (shorter than the decay so that sounds fall silent within a few seconds of the key).
const T_ATTACK = v => r(clamp(0.002 * 1000 ** (n(v) / 10), 0.001, 10), 4);
const T_FALL = v => r(clamp(0.005 * 2000 ** (n(v) / 10), 0.001, 10), 4);
const T_REL = v => r(clamp(0.005 * 600 ** (n(v) / 10), 0.001, 3), 4);
// S/H internal clock: about 0.2-24 Hz (Korg's 2600 FS manual; the original's text says up to about
// 100 Hz); slider ASSUMED exponential.
const CLOCK = v => 0.2 * 120 ** (n(v) / 10);
// Lag: a 6 dB/oct low-pass from 1.6 kHz down to 1.6 Hz (manual): a time constant of 0.1 ms to 0.1 s,
// slider ASSUMED exponential. The Slew module reaches 95% in Rise, three time constants.
const LAG = v => r(clamp(3 * 0.0001 * 1000 ** (n(v) / 10), 0.001, 10), 4);
// Slider laws: the VCO FM attenuators are "logarithmic" (manual), the law isn't given: ASSUMED a
// 90 dB taper, chosen so that the book's vibrato settings (4-5) give +/-20-40 cents and patch 1's
// "tune for octave roll" (8) about an octave. Every other slider ASSUMED linear.
const TAPER = 4.5;
const LOGT = v => (n(v) <= 0 ? 0 : 10 ** (TAPER * (n(v) / 10 - 1)));
const LIN = v => clamp(n(v) / 10, 0, 1);
// The FM slider setting that gives `cents` from a swing of `volts` (for the patches tuned by ear).
const forCents = (cents, volts) => r(10 * (1 + Math.log10(cents / 1200 / volts) / TAPER), 2);
// Signal levels: VCO outputs about 10 V peak to peak (secondhand), so +/-5 V; noise ASSUMED the
// same. The ring modulator's output is A x B / 5 (manual).
const VOLT = 5;
// The VCA: linear input gain = Vc / 10; exponential input 10 dB a volt, unity at 10 V (manual).
const EXP_GAIN = v => 10 ** ((v - 10) / 2);
// Pulse width 10-90% (manual); PWM 10% of the range per volt (manual): 0.08 a volt.
const PW = v => r(0.1 + 0.08 * n(v), 3);
// Ring modulator AUDIO mode AC-couples its inputs, time constants 235 ms and 90 ms (manual).
const AC_TC = [0.235, 0.09];
// Portamento (Korg's 3620 spec: 0.25 ms/oct to 0.5 s/oct; knob ASSUMED exponential).
const glideOf = frac => r(clamp(1.5 * 0.00025 * 2000 ** frac, 0.005, 2), 3);
// The reverb is "a pair of reverb springs" (manual): the spring Reverb with two springs, decay
// ASSUMED 2.5 s.

// ---- What each input takes with no cord (owner's manual and Korg's 2600 FS manual agree; voltage
// processors from Korg's) and the slider in front of it (none = full) ----
const IN = {
  'vco1.in_kbd_cv': ['kbd.cv_out'], 'vco1.in_sh_out': ['sh.out', 'vco1.fm_sh_out', LOGT], 'vco1.in_adsr': ['adsr.out', 'vco1.fm_adsr', LOGT], 'vco1.in_vco2': ['vco2.sine_out', 'vco1.fm_vco2_sine', LOGT],
  'vco2.in_kbd_cv': ['kbd.cv_out'], 'vco2.in_sh_out': ['sh.out', 'vco2.fm_sh_out', LOGT], 'vco2.in_adsr': ['adsr.out', 'vco2.fm_adsr', LOGT], 'vco2.in_vco1': ['vco1.square_out', 'vco2.fm_vco1_square', LOGT],
  'vco2.in_pwm': ['noise_gen.out', 'vco2.pwm_noise_gen'],
  'vco3.in_kbd_cv': ['kbd.cv_out'], 'vco3.in_noise_gen': ['noise_gen.out', 'vco3.fm_noise_gen', LOGT], 'vco3.in_adsr': ['adsr.out', 'vco3.fm_adsr', LOGT], 'vco3.in_vco2': ['vco2.sine_out', 'vco3.fm_vco2_sine', LOGT],
  'ring_mod.in_vco1': ['vco1.saw_out', 'ring_mod.vco1'], 'ring_mod.in_vco2': ['vco2.sine_out', 'ring_mod.vco2'],
  'vcf.in_ring_mod': ['ring_mod.out', 'vcf.ring_mod'], 'vcf.in_vco1': ['vco1.square_out', 'vcf.vco1_square'], 'vcf.in_vco2': ['vco2.pulse_out', 'vcf.vco2_pulse'],
  'vcf.in_vco3': ['vco3.saw_out', 'vcf.vco3_saw'], 'vcf.in_noise_gen': ['noise_gen.out', 'vcf.noise_gen'],
  'vcf.in_kbd_cv': ['kbd.cv_out'], 'vcf.in_adsr': ['adsr.out', 'vcf.adsr'], 'vcf.in_vco2_sine': ['vco2.sine_out', 'vcf.vco2_sine'],
  'vca.in_vcf': ['vcf.out', 'vca.vcf'], 'vca.in_ring_mod': ['ring_mod.out', 'vca.ring_mod'], 'vca.in_ar': ['ar.out', 'vca.ar_linear'], 'vca.in_adsr': ['adsr.out', 'vca.adsr_expl'],
  'mixer.in_vcf': ['vcf.out', 'mixer.vcf'], 'mixer.in_vca': ['vca.out', 'mixer.vca'],
  'reverb.in': ['mixer.sum'], 'mixer.left_input': [], 'mixer.right_input': [], 'mixer.out': [],
  'sh.in': ['noise_gen.out', 'sample_hold.level'], 'sh.ext_clock_in': ['clock'], 'envelopes.in_sh_gate': ['clock'],
  'env_follower.in': ['preamp.out', 'env_follower.input'], 'preamp.in': [],
  'vp.in1': [], 'vp.in2': ['+10V', 'vp.in2_level'], 'vp.in3': [], 'vp.in4': ['kbd.cv_out', 'vp.in4_level'],
  'vp.in5': [], 'vp.in6': ['+10V', 'vp.in6_level'], 'vp.in7': ['env_follower.out'],
};
const OUT = new Set(['preamp.out', 'env_follower.out', 'ring_mod.out', 'vco1.saw_out', 'vco1.square_out', 'vco2.triangle_out', 'vco2.saw_out', 'vco2.sine_out',
  'vco2.pulse_out', 'vco3.saw_out', 'vco3.pulse_out', 'noise_gen.out', 'vcf.out', 'adsr.out', 'ar.out', 'kbd.gate_out', 'kbd.trig_out', 'kbd.cv_out', 'vca.out',
  'reverb.out', 'vp.mix_inv_out', 'vp.inv_out', 'vp.lag_out', 'sh.out', 'sh.int_clock_out', 'external.signal_source', 'external.mic_in_drum', 'mixer.jack_vcf', 'mixer.jack_vca']);
const SHORT = { saw: 'saw', square: 'sq', triangle: 'tri', sine: 'sin', pulse: 'pul' };
const WAVE_OF = { saw_out: 'saw', square_out: 'square', triangle_out: 'triangle', sine_out: 'sine', pulse_out: 'pulse' };
// As LFOs: the 2600's sawtooth rises (ASSUMED; Lab 'saw' falls, 'rise' rises); square, saw and rise
// LFOs reach +/-0.848, so they get 1/0.848 more.
const LFO_OF = { saw: ['rise', 1 / 0.848], square: ['square', 1 / 0.848], pulse: ['square', 1 / 0.848], triangle: ['triangle', 1], sine: ['sine', 1] };
const ARP_HZ = { '1/4': 2, '1/8.': 8 / 3, '1/8': 4, '1/16.': 16 / 3, '1/8t': 6, '1/16': 8, '1/16t': 12, '1/32': 16 };
const nearestRate = hz => Object.entries(ARP_HZ).reduce((b, e) => (Math.abs(Math.log(e[1] / hz)) < Math.abs(Math.log(b[1] / hz)) ? e : b))[0];
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Patchbook key names: C3 = middle C = MIDI 60.
const midiOf = s => {
  const m = /^([A-G])(♭|♯|#|flat|sharp|b(?=\d))?(\d)/.exec(String(s).replace(/\s/g, ''));
  if (!m) return null;
  const acc = /♭|^b$|flat/.test(m[2] || '') ? -1 : /♯|#|sharp/.test(m[2] || '') ? 1 : 0;
  return 12 * (+m[3] + 2) + NOTE[m[1]] + acc;
};
const split = sem => {
  const whole = Math.round(sem), fine = Math.round((sem - whole) * 100);
  const o = clamp(Math.trunc(whole / 12), -3, 3);
  return { octave: o, semi: clamp(whole - 12 * o, -12, 12), ...(fine ? { fine } : {}) };
};

// The VCO tuning drawing: semitones from middle C for each VCO.
export function arrowsOf(P) {
  const out = {}, t = P.keyboard?.vco_tuning;
  const put = (label, key) => { const m = midiOf(key); if (m == null) return; for (const d of String(label).match(/\d/g) || []) out[+d] = m - MIDDLE; };
  if (Array.isArray(t)) { for (const e of t) if (/^VCO/i.test(e.vco || '')) put(e.vco, e.key || e.keys?.[0]); }
  else if (t) for (const [k, v] of Object.entries(t)) if (/^VCO/i.test(k)) put(k, v);
  return out;
}

// ---- Per patch: the name (never a band, a song, a person or a record), the type, one line on what
// it is and how to play it, and where needed: set = sliders the book leaves to the player ("raise X",
// drawn at 0 with an arrow), the value used here; tune = semitones from the key for VCOs tuned by
// interval; cutoff = the VCF tuned to a pitch (Hz at middle C); glide; external = the sample used for
// an external source; pan. Arrows drawn "from A to B" give B without being listed. ----
export const INFO = {
  1: ['Marimba Roll', 'Pluck', 'A mallet roll: the ring modulator chops VCO 2 at VCO 1\'s slow sawtooth, and VCO 1\'s square throws it an octave, so a held key rolls. Hold notes; VCO 1\'s rate is the roll\'s speed.', { set: { 'vco2.fm_vco1_square': forCents(600, 5) } }],
  2: ['Trumpet & French Horn', 'Brass', 'A plain brass voice: the ADSR opening the filter. Lower Env amount for a French horn, raise it for a trumpet.', { set: { 'vcf.adsr': 7.5 } }],
  3: ['Trucker Bass', 'Bass', 'A round, punchy bass for the bottom two octaves.'],
  4: ['Octabass', 'Bass', 'A pulse bass; the envelope brightens each note. Bottom two octaves.'],
  5: ['Funky Clavinet', 'Keys', 'A bright, snappy clavinet: a narrow pulse through a filter. Play short, percussive chords; Cutoff sets the brightness.'],
  6: ['String Sweetener', 'Strings', 'Two VCOs a few beats apart with VCO 2 as vibrato: a thin, warm string layer. Hold chords.'],
  7: ['Tubular Chimes', 'Bell', 'Ring-modulated VCOs make an inharmonic chime that rings off. Play single notes and let them ring.'],
  8: ['Violin', 'Strings', 'A bowed violin with vibrato from VCO 2. Play legato lines in the middle of the keyboard.'],
  9: ['English Horn/Oboe', 'Lead', 'A nasal double reed with gentle vibrato. Play slow melodies.'],
  10: ['Fanfare Trumpet', 'Brass', 'A brassy trumpet: the ADSR blooms the filter on each note. Play fanfares in short notes.'],
  11: ['Monster Organ', 'Organ', 'Three VCOs stacked over three octaves; the VCA adds brilliance. Hold chords.'],
  12: ['Thereminovox', 'Lead', 'A theremin, gliding between notes with a wide vibrato. Play slow legato lines.'],
  13: ['Cello Section', 'Strings', 'Two VCOs an octave down, each with vibrato, and a little glide: a cello section. Play legato in the low middle.'],
  14: ['Cowboy Harmonica', 'Lead', 'A reedy harmonica with VCO 2 wobbling the filter as tremolo. Play bluesy melodies.'],
  15: ['Classic ARP 2600 Patch', 'Lead', 'The classic three-VCO sound: two at the note and one an octave down into the filter. A fat lead or bass.'],
  16: ['Electric Mouth-harp', 'Bass', 'A twanging jaw harp: VCO 2 shakes a resonant filter over a square an octave below. Bottom two octaves.', { tune: { 1: -12, 2: 0, 3: -12 }, set: { 'vcf.vco3_saw': 0 } }],
  17: ['Licorice Schtück', 'Lead', 'A clarinet: a hollow square, filtered, with vibrato. Play melodies in the middle.'],
  18: ['Big Bass Drum', 'Drums', 'A bass drum from the ringing filter struck by the envelope. Play low keys short.'],
  19: ['Trombone / Tuba', 'Brass', 'Low brass with glide for trombone slides. Play legato in the bottom octaves.'],
  20: ['Flute', 'Lead', 'A breathy flute with a tremolo from VCO 2 on the filter. Top two octaves.', { tune: { 3: 12 } }],
  21: ['Okie Guitar', 'Pluck', 'A twangy country guitar, plucked by the envelope, with tremolo. Play single-note lines.'],
  22: ['Jazz Guitar', 'Pluck', 'A mellow jazz guitar; VCO 1 trills it, as on the panel.'],
  23: ['Ceremonial Gong', 'Bell', 'Ring-modulated VCOs ring like a gong. Play one low note and let it ring.'],
  24: ['Heavy Metal Fuzz Lead', 'Lead', 'A screaming fuzz lead: VCO 2 frequency-modulates VCO 3 at full depth, held to a harsh solid tone by the envelope.'],
  25: ['Sixty-Five Cent Piano', 'Keys', 'A cheap, honky piano: VCOs a few beats apart through a quickly closing filter. Top two octaves.'],
  26: ['Bright Trumpet', 'Brass', 'A high, cutting trumpet whose vibrato and brilliance come in late. Hold notes for the delayed brilliance.'],
  27: ['Stereo Bass & Delayed Violin', 'Strings', 'A bass and a violin at once: the VCF is the bass, the VCA brings the violin in after it, with S/H vibrato. Play slow lines.'],
  28: ['Oriental String Duo', 'Pluck', 'Two plucked strings an octave up, the keyboard voltage lagged so notes slide into place. Play pentatonic melodies.'],
  29: ['Pianoforte', 'Keys', 'A soft piano: two VCOs an octave apart, a fast decay and a dark filter.'],
  30: ['Big Band Brass', 'Brass', 'A brass section in fourths, opened by the ADSR, with tremolo. One key sounds a chord.'],
  31: ['Electronic Piano', 'Keys', 'An electric piano: two square VCOs and a percussive envelope.'],
  32: ['Zombie Organ', 'Organ', 'A hollow organ with the filter ringing a fifth above, like a spooky stop. Hold chords.', { cutoff: 196 }],
  33: ['Glitter Guitar', 'Pluck', 'A sparkling guitar: VCO 3 a tenth above VCO 2, with vibrato, the filter moved by VCO 2.', { tune: { 2: 0, 3: 16 } }],
  34: ['Marimba: Chords & Lead', 'Pluck', 'Ring-modulated VCOs tuned to a chord: minor chords on the bottom keys, a lead on the top ones.', { tune: { 3: 0, 2: 31, 1: 39 } }],
  35: ['Handbells', 'Bell', 'Two VCOs an octave and a fourth apart, struck: handbells. Play short, rapid bursts low on the keyboard.', { tune: { 3: 0, 1: 17 } }],
  36: ['Pennywhistle & Trumpet', 'Lead', 'A pennywhistle two octaves up with vibrato over a straight trumpet. Play melodies.'],
  37: ['Violin with Delayed Vibrato', 'Strings', 'A violin whose vibrato fades in on held notes: hold a note to hear it arrive.'],
  38: ['Swing Traps: Hi-Hat & Bass Drum', 'Drums', 'A swinging hi-hat and bass drum that play by themselves. Hold a key; the tempo follows the song.'],
  39: ['Metallic Thunks', 'Drums', 'Self-playing metallic thunks from ring-modulated VCOs. Hold a key; other keys change the timbre.'],
  40: ['Triple Timings', 'FX', 'Three parts in three timings: the ring modulator, the AR and the VCF each pulse at their own rate. Hold a key.'],
  41: ['Tom & Hi-hat Duet', 'Drums', 'A tom pattern from the S/H stepping the filter, with a hi-hat through the electronic switch. Hold a key.'],
  42: ['Steel Drum Corps', 'Drums', 'Self-playing steel drums: the S/H gate strikes ringing VCOs. Hold a key; play up and down the keyboard for other tunings.'],
  43: ['Advanced Steel Drum Corps', 'Drums', 'Steel drums with a moving pattern. Hold a key; different keys, different timbres.'],
  44: ['Random ARP Drum Solo', 'Drums', 'A random drum solo: the S/H picks a new drum colour on each beat. Hold a key.'],
  45: ['Back-beat: Bass Drum, Hi-hat & Tom', 'Drums', 'A back-beat on bass drum, hi-hat and tom, all from one patch. Hold C1 (low).'],
  46: ['Cookin\' Conga', 'Drums', 'A self-playing conga pattern. Hold C2.'],
  47: ['Conga & Snare Duet', 'Drums', 'Conga and snare taking turns. Hold C1.'],
  48: ['Frog Bog', 'FX', 'A bog of croaking frogs. Hold a key.'],
  49: ['Synthesized Seagull', 'FX', 'Seagulls crying over the sea. Hold any key; the key sets their pitch.'],
  50: ['Primeval Forest', 'FX', 'A primeval forest of strange calls. Move up and down the keyboard; turn the filter knobs.'],
  51: ['Arboretum', 'FX', 'Birds in the trees, singing by themselves. Hold a key.'],
  52: ['Soprano', 'Lead', 'A soprano voice: a pulse through a vocal filter with vibrato. Top two octaves.', { set: { 'vco3.fm_vco2_sine': 4.5 } }],
  53: ['Sporadic Heavy Breathing', 'FX', 'Heavy breathing, now and then. Hold a key.'],
  54: ['Cricket Colony', 'FX', 'A colony of crickets chirping. Hold a high key (around C5).'],
  55: ['Clapping Thunder', 'FX', 'Thunder that claps and rolls. Hold a high key (C5) and let it rumble.'],
  56: ['Small Barking Mutt', 'FX', 'A small dog barking; best around C2.', { set: { 'mixer.vcf': 3 } }],
  57: ['Random Whistler', 'FX', 'Someone whistling random tunes. Hold C2.'],
  58: ['Mother Whistler', 'FX', 'A whistling call that rises and falls. Hold a key.'],
  59: ['ARP Jungle', 'FX', 'A jungle of calls that play by themselves. Hold a key; each key gives other timbres.'],
  60: ['Water Drops', 'FX', 'Water dripping. Hold a key; Cutoff changes the drops.'],
  61: ['Stereo Chickadee Conversation', 'FX', 'Two chickadees chattering. Hold a key.'],
  62: ['Oh Yeah', 'FX', 'A synthesized voice saying "oh yeah": the envelope sweeps a resonant filter. Play low keys.'],
  63: ['Inverted ADSR Harmonic Arpeggio', 'Lead', 'An arpeggio of harmonics: an inverted ADSR sweeps the filter over three VCOs. Hold notes.'],
  64: ['Three-note Tunable Sequence', 'Lead', 'A three-note sequence from one key: two slow pulses step VCO 3 through three pitches. Hold a key.'],
  65: ['Three-note Chord from Two VCOs', 'Keys', 'A three-note chord from two VCOs. Hold keys.', { set: { 'vco2.pwm_noise_gen': 10 } }],
  66: ['Inharmonic Sequencing', 'FX', 'Inharmonic sequences of clangs. Hold a key.'],
  67: ['Random Four-note Arpeggio', 'Lead', 'A random four-note arpeggio: the S/H and the ADSR choose among the root, fifth and octave. Hold a key.', { set: { 'vco1.fm_adsr': forCents(700, 10), 'vco1.fm_sh_out': forCents(1200, 10) } }],
  68: ['Gliding Intervals', 'Lead', 'Intervals that glide into each other. Hold a key.'],
  69: ['Firetruck Siren with Horn Blast', 'FX', 'A firetruck siren with a horn blast. Hold G3.'],
  70: ['Starting Up, Taxiing & Taking Off', 'FX', 'A jet starting up, taxiing and taking off: noise and a ring-modulated whine. Play C1, then glide to C5; sweep Cutoff down and Resonance up.'],
  71: ['Panning Freight Train', 'FX', 'A freight train chugging past. Hold C4.'],
  72: ['Filter Sweep Drum Solo', 'Drums', 'A self-playing drum solo while the filter sweeps from 10 kHz to 100 Hz. Hold a key and turn Cutoff down slowly; jerk Env amount up and down in time.', { cutoff: 1046.5, set: { 'mixer.vca': 8, 'vcf.vco2_sine': 0 } }],
  73: ['Boing!', 'FX', 'A spring going boing. Play short notes.', { set: { 'vca.ar_linear': 5 } }],
  74: ['Wampus Monster', 'FX', 'A monster\'s growl. Hold E flat 3.'],
  75: ['Assorted Splats & Sproings', 'FX', 'Splats and sproings: the S/H throws two VCOs around on each tick. Hold a key.', { set: { 'vco1.fm_sh_out': 10, 'vco2.fm_sh_out': 10, 'vcf.vco2_sine': 5 } }],
  76: ['Prancing Raindrops', 'FX', 'Raindrops prancing in a pattern. Hold a key.'],
  77: ['Pwee', 'FX', 'A "pwee": a high-pass made from the VCA and the ring modulator. Play short notes.'],
  78: ['Explosion', 'FX', 'An explosion: noise through a falling filter. Hit a key and let it boom.'],
  79: ['Ultraglide with Release Memory', 'Lead', 'A lead that glides very slowly between notes. Play slow lines.', { track: { 3: 1.5 } }],
  80: ['Trio: Three Envelopes & Timbres', 'Lead', 'Three timbres with three envelopes from one key: a trio. Hold notes.', { set: { 'mixer.vca': 7, 'mixer.vcf': 7, 'reverb.left': 3, 'reverb.right': 3 } }],
  81: ['Lagged S/H to Filter', 'Lead', 'The S/H moves the filter in smooth random steps. Hold notes.'],
  82: ['Owwa', 'Lead', 'An "owwa": an inverted ADSR closes then opens the filter. Play slow notes; Cutoff sets the vowel.'],
  83: ['Vibrato from the Internal LFO', 'Lead', 'A plain voice with vibrato from the S/H clock. Play melodies.', { set: { 'vco3.fm_vco2_sine': 4 } }],
  84: ['Lagged Keyboard Voltage', 'Lead', 'A lead whose pitch slides between notes: the lag on the keyboard voltage.'],
  85: ['ADSR Pan', 'Lead', 'A voice that the ADSR pans as it plays. Hold notes.'],
  86: ['Auto-pan on S/H', 'FX', 'Notes jumping from side to side on the S/H clock. Hold a key.'],
  87: ['Auto-pan with Reverb', 'Pad', 'A voice that swings between the dry sound and the reverb. Hold notes.', { set: { 'vca.ar_linear': 6 } }],
  88: ['Keyboard-controlled Pan', 'Lead', 'A voice panned by the key you play.'],
  89: ['Release-follow', 'Lead', 'An interval that slides when you let go: the ADSR moves VCO 2. Play staccato.', { set: { 'vco2.fm_adsr': 7.8 } }],
  90: ['Touch-repeat', 'Pluck', 'Notes repeat while you hold them, at the S/H rate.'],
  91: ['S/H Echo', 'FX', 'Echoes made by the S/H gate repeating notes. Hold a key.'],
  92: ['Echoperplex', 'Lead', 'A repeating echo on single notes: the AR repeats as the note fades. Play single notes.'],
  93: ['Random Filter on Each Key', 'Lead', 'Each key takes a new random filter setting from the S/H. Play notes.'],
  94: ['Voltage-controlled Resonance', 'Lead', 'A pitch and a harmonic that fades in and out. Cutoff picks the harmonic.'],
  95: ['Voltage-controlled On-time', 'Pluck', 'The length of each note set by VCO 2\'s pulse width. Play notes.'],
  96: ['Ethereal Phasing on Outside Sound', 'FX', 'An outside sound (here a sung phrase) phase-shifted by VCO 2. Hold a key.', { external: { file: 'factory/Vowel Phrase (C3).wav', root: 48 } }],
  97: ['Modulated External Source', 'FX', 'An outside sound (here a sung phrase) ring-modulated by VCO 2. Hold a key.', { external: { file: 'factory/Vowel Phrase (C3).wav', root: 48 } }],
  98: ['Ow on External Source', 'FX', 'An outside sound (here a drum loop) through an "ow" filter. Hold a key.', { external: { file: 'factory/Drum Loop (100 bpm).wav', root: 60 } }],
  99: ['Drum-controlled ADSR and S/H', 'FX', 'A drum (here a drum loop) triggering the ADSR and the S/H through the envelope follower. Hold a key.', { external: { file: 'factory/Drum Loop (100 bpm).wav', root: 60 } }],
  100: ['Split Keyboard: Bass Ow and Violin', 'Bass', 'A split keyboard: an "ow" bass below C3 and a violin from C sharp 3 up.'],
};

export function toLab(P, gains = {}) {
  const [title, type, line, info = {}] = INFO[P.number];
  const notes = [];
  const set = { ...(info.set || {}) };
  // Arrows from A to B: the setting played is B (where the book leaves the slider at A).
  for (const [k, v] of Object.entries(P.arrows || {})) {
    const m = /from (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/.exec(v);
    if (m && !(k in set) && Math.abs(n(P.controls[k]) - +m[1]) <= 0.6) set[k] = +m[2];
  }
  const ctl = k => {
    if (k in set) return set[k];
    const v = P.controls[k];
    if (Array.isArray(v)) { notes.push(`${k} is drawn at two settings (${v.join(' and ')}); the first is used`); return v[0]; }
    return n(v);
  };
  const sw = k => P.switches?.[k] || '';
  const modules = [], audio = [], mods = [], byId = new Map();
  const add = (type, id, params) => { if (!byId.has(id)) { const m = { id, type, params }; modules.push(m); byId.set(id, m); } return id; };
  const uid = base => { let i = 1; while (byId.has(`${base}${i}`)) i++; return `${base}${i}`; };
  const link = (from, to) => { if (!audio.some(c => c.from === from && c.to === to)) audio.push({ from, to }); };
  // Does `a` hear or follow `b` (through sound or modulation)? Then b following a would be a loop.
  const dependsOn = (a, b) => {
    const seen = new Set([a]), todo = [a];
    while (todo.length) {
      const x = todo.pop();
      if (x === b) return true;
      for (const c of audio) if (c.to === x && !seen.has(c.from)) { seen.add(c.from); todo.push(c.from); }
      for (const c of mods) if (c.to.split('.')[0] === x && !seen.has(c.from)) { seen.add(c.from); todo.push(c.from); }
    }
    return false;
  };
  const modTo = (from, to, amount) => {
    if (!amount || !Number.isFinite(amount)) return;
    if (byId.has(from) && dependsOn(from, to.split('.')[0])) { notes.push(`a feedback loop (${from} back into ${to}) is left out: the Lab can't make it`); return; }
    const [id, key] = to.split('.'), t = byId.get(id)?.type, spec = t && MODULES[t].targets[key];
    let c = mods.find(c => c.from === from && c.to === to);
    if (c) c.amount += amount; else mods.push(c = { from, to, amount });
    if (spec) c.amount = clamp(c.amount, spec.min, spec.max);
  };
  const releases = [];

  // ---- cords: jacks joined by a cord (the MULTIPLE's jacks are one node) ----
  const parent = new Map(), find = x => { while (parent.has(x)) x = parent.get(x); return x; };
  for (const c of P.cords || []) { const [a, b] = c.between.map(find); if (a !== b) parent.set(a, b); }
  const jacks = [...new Set((P.cords || []).flatMap(c => c.between))];
  const corded = new Set(jacks);
  const groupOf = jack => jacks.filter(j => j !== jack && find(j) === find(jack));
  const dummies = new Set((P.dummy_plugs || []).map(d => String(d).split(' ')[0]));
  // What reaches an input: outputs (or electronic-switch sides) in its cord group, else its normal.
  const feeds = jack => {
    if (corded.has(jack)) return groupOf(jack).filter(j => OUT.has(j) || j.startsWith('eswitch.'));
    if (dummies.has(jack)) return [];
    return IN[jack]?.[0] ? [IN[jack][0]] : [];
  };
  const gainOf = jack => { const [, s, law] = IN[jack] || []; return s ? (law || LIN)(ctl(s)) : 1; };

  // ---- clocks ----
  const vcoMode = k => (sw(`vco${k}.range`).startsWith('L F') ? 'lf' : 'audio');
  const vcoHz = k => (vcoMode(k) === 'lf' ? HZ_LF : HZ_AUDIO)(ctl(`vco${k}.frequency`)) * 2 ** (FINE(ctl(`vco${k}.fine_tune`)) / 1200);
  const clockOf = jack => {
    for (const o of feeds(jack)) {
      const m = /^vco(\d)\.(pulse|square)_out$/.exec(o);
      if (m) return { hz: vcoHz(+m[1]), duty: m[2] === 'square' ? 0.5 : PW(ctl(`vco${m[1]}.pulse_width`)), from: `VCO ${m[1]}'s ${m[2]}`, key: o };
      if (o === 'kbd.trig_out' || o === 'kbd.gate_out') return { each: true, from: 'the keyboard', key: o };
      if (o === 'clock' || o === 'sh.int_clock_out') return { hz: CLOCK(ctl('sample_hold.rate')), duty: 0.5, from: 'the S/H clock', key: 'clock' };
      return { hz: CLOCK(ctl('sample_hold.rate')), duty: 0.5, from: o.replace('_out', '').replace('.', ' '), key: o, odd: true };
    }
    return null;
  };
  const trig = sw('envelopes.trigger').startsWith('S/H');
  const shClock = clockOf('sh.ext_clock_in');
  const envClock = trig ? (corded.has('envelopes.in_sh_gate') ? clockOf('envelopes.in_sh_gate') : shClock) : null;
  let arp = null;
  if (envClock && !envClock.each) {
    arp = { mode: 'up', rate: nearestRate(envClock.hz), octaves: 1, gate: r(clamp(envClock.duty, 0.1, 0.9), 2) };
    notes.push(`the envelopes are retriggered by ${envClock.from} at about ${r(envClock.hz, 1)} Hz: here the arpeggiator at ${arp.rate} (about ${r(ARP_HZ[arp.rate], 1)} Hz at 120 bpm), so a held key plays by itself`);
    if (envClock.odd) notes.push('that gate comes from an audio or envelope signal, so its rate is a guess');
  }
  const shEach = !!(arp && shClock && shClock.key === envClock.key) || !!shClock?.each;

  // ---- signals: lists of { k, v } terms, v in volts per unit of the source ----
  // k: 'vco' (n, wave: a VCO's audio), 'noise', 'node' (id: an audio module; Lab amplitude 1 = 10 V),
  // 'mod' (id: a modulator or built-in source; lf: a VCO in L F range), 'c' (a fixed voltage).
  const memo = new Map();
  const sig = out => { if (!memo.has(out)) { memo.set(out, []); memo.set(out, make(out)); } return memo.get(out); };
  const inputSig = jack => { const g = gainOf(jack); return g ? feeds(jack).flatMap(o => sig(o)).map(t => ({ ...t, v: t.v * g })) : []; };
  const scale = (ts, g) => ts.map(t => ({ ...t, v: t.v * g }));
  const isAudio = t => ['vco', 'noise', 'node'].includes(t.k) || (t.k === 'mod' && t.lf && !t.cv && vcoHz(t.lf) >= 16);

  const envs = {};
  const env = which => {
    if (!envs[which]) {
      const p = which === 'adsr'
        ? { attack: T_ATTACK(ctl('adsr.attack')), decay: T_FALL(ctl('adsr.decay')), sustain: r(LIN(ctl('adsr.sustain')), 3), release: T_REL(ctl('adsr.release')), shape: 'analog' }
        : { attack: T_ATTACK(ctl('ar.attack')), decay: 10, sustain: 1, release: T_REL(ctl('ar.release')), shape: 'analog' };
      envs[which] = add('env', which, p);
      releases.push(p.release);
    }
    return envs[which];
  };
  const vcoCopies = { 1: [], 2: [], 3: [] }, vcoLfos = { 1: [], 2: [], 3: [] };
  const arrows = arrowsOf(P);
  // Tuning: from the drawing (the pitch heard when middle C is played), else from the frequency
  // slider (the pitch at middle C, 2 V above the lowest key). Patches drawn without a tuning ("tune
  // as desired") are put on the key: the lowest VCO that follows the keys at the key, the others at
  // the nearest consonant interval to where their sliders sit. A patch tuned far down (as drawn) is
  // brought up by octaves, the filter with it: to three octaves below the key at most for a bass,
  // one octave for anything else.
  const rawOf = k => 12 * Math.log2(HZ_AUDIO(ctl(`vco${k}.frequency`)) * 4 / 261.63) + FINE(ctl(`vco${k}.fine_tune`)) / 100;
  const tracking = [1, 2, 3].filter(k => `vco${k}.frequency` in P.controls && (!Object.keys(arrows).length || arrows[k] != null || info.tune?.[k] != null) && vcoMode(k) === 'audio' && !/OFF/.test(sw(`vco${k}.range`)) && (!corded.has(`vco${k}.in_kbd_cv`) || info.track?.[k] != null || feeds(`vco${k}.in_kbd_cv`).some(o => o === 'kbd.cv_out' || (o === 'vp.lag_out' && feeds('vp.in7').includes('kbd.cv_out')))) && !dummies.has(`vco${k}.in_kbd_cv`));
  const free = !Object.keys(arrows).length && !info.tune && !['FX', 'Drums'].includes(type);
  const base = free && tracking.length ? Math.min(...tracking.map(rawOf)) : 0;
  const snap = i => { const o = Math.floor(i / 12), m = i - 12 * o; const b = [0, 3, 4, 5, 7, 8, 9, 12].reduce((a, x) => (Math.abs(x - m) < Math.abs(a - m) ? x : a)); return 12 * o + b; };
  const tune0 = k => info.tune && k in info.tune ? info.tune[k] : arrows[k] != null ? arrows[k] : free && tracking.includes(k) ? snap(Math.round(rawOf(k) - base)) : Math.round(rawOf(k));
  const lowest = tracking.length ? Math.min(...tracking.map(tune0)) : 0, floor = type === 'Bass' ? -36 : -12;
  const shift = info.shift ?? (lowest < floor && !['FX', 'Drums'].includes(type) ? 12 * Math.ceil((floor - lowest) / 12) : 0);
  if (shift) notes.push(`tuned ${shift / 12} octave${shift > 12 ? 's' : ''} higher than drawn (the drawing puts it ${-lowest} semitones under the key)`);
  if (free && tracking.length) notes.push('the patch is drawn without a tuning: the lowest VCO is put on the key');
  const tuneOf = k => tune0(k) + (tracking.includes(k) ? shift : 0);
  const vcoCopy = (k, wave, level, tag) => {
    const pw = wave === 'pulse' ? { pw: PW(ctl(`vco${k}.pulse_width`)) } : {};
    let sem = vcoMode(k) === 'lf' ? 12 * Math.log2(vcoHz(k) / 261.63) : tuneOf(k), low = 0;
    if (sem < -48) { low = Math.max(-4800, (sem + 48) * 100); sem = -48; }
    const id = add('osc', tag || uid(`v${k}${SHORT[wave]}`), { wave, ...split(clamp(sem, -48, 48)), ...pw, level: r(clamp(level, 0, 1), 4) });
    if (!vcoCopies[k].includes(id)) vcoCopies[k].push(id);
    if (low) { add('env', 'hold', { attack: 0.001, decay: 0.01, sustain: 1, release: 10 }); modTo('hold', `${id}.pitch`, low); notes.push(`VCO ${k} is heard at ${r(vcoHz(k), 2)} Hz`); }
    return id;
  };
  const lfoFor = (k, wave) => {
    const id = `lfo${k}${SHORT[wave]}`;
    if (!byId.has(id)) {
      add('lfo', id, { wave: LFO_OF[wave][0], rate: r(clamp(vcoHz(k), 0.01, 30), 3), depth: 1, restart: 'free' });
      vcoLfos[k].push(id);
      if (vcoHz(k) > 30) notes.push(`VCO ${k} runs at ${r(vcoHz(k), 1)} Hz in L F range as a modulator; here at an LFO's 30 Hz`);
      if (wave === 'pulse') notes.push(`VCO ${k}'s pulse as a modulator is an even square`);
    }
    return id;
  };
  const noiseColour = () => { const c = ctl('noise_gen.colour'); return c >= 7.5 ? 'white' : c >= 2.5 ? 'pink' : 'brown'; };

  function make(out) {
    if (out === '+10V') return [{ k: 'c', v: 10 }];
    if (out === 'kbd.cv_out') return [{ k: 'mod', id: 'key', v: 4 }, { k: 'c', v: 2 }];
    if (out === 'kbd.gate_out') return [{ k: 'mod', id: add('env', 'gate', { attack: 0.001, decay: 0.01, sustain: 1, release: 0.005 }), v: 10 }];
    if (out === 'kbd.trig_out') return [{ k: 'mod', id: add('env', 'trig', { attack: 0.001, decay: 0.006, sustain: 0, release: 0.005 }), v: 10 }];
    if (out === 'adsr.out') return [{ k: 'mod', id: env('adsr'), v: 10 }];
    if (out === 'ar.out') return [{ k: 'mod', id: env('ar'), v: 10 }];
    const vm = /^vco(\d)\.(\w+_out)$/.exec(out);
    if (vm) {
      const k = +vm[1], wave = WAVE_OF[vm[2]];
      if (vcoMode(k) === 'lf') return [{ k: 'mod', id: lfoFor(k, wave), v: VOLT * LFO_OF[wave][1], lf: k, wave }];
      return [{ k: 'vco', n: k, wave, v: VOLT }];
    }
    if (out === 'noise_gen.out') { const lv = LIN(ctl('noise_gen.level')); return lv ? [{ k: 'noise', v: 2 * VOLT * lv }] : []; }
    if (out === 'sh.out') return [{ k: 'mod', id: buildSH(), v: VOLT }];
    if (out === 'clock' || out === 'sh.int_clock_out') {
      const id = add('lfo', 'clock', { wave: 'square', rate: r(clamp(CLOCK(ctl('sample_hold.rate')), 0.01, 30), 3), depth: 1, restart: 'free' });
      return [{ k: 'mod', id, v: 5 / 0.848 }, { k: 'c', v: 5 }];
    }
    if (out === 'ring_mod.out') return ring();
    if (out === 'vcf.out') { const id = buildVCF(); return id ? [{ k: 'node', id, v: 10 }] : []; }
    if (out === 'vca.out') return buildVCA();
    if (out === 'vp.mix_inv_out') return scale(['vp.in1', 'vp.in2', 'vp.in3', 'vp.in4'].flatMap(inputSig), -1);
    if (out === 'vp.inv_out') return scale(['vp.in5', 'vp.in6'].flatMap(inputSig), -1);
    if (out === 'vp.lag_out') return lag(inputSig('vp.in7'));
    if (out === 'env_follower.out') return follower();
    if (out === 'external.signal_source' || out === 'external.mic_in_drum') {
      const ext = info.external || { file: 'factory/Vowel Phrase (C3).wav', root: 48 };
      const id = add('sampler', 'ext', { file: ext.file, mode: 'loop', root: ext.root, loopStart: 0, loopEnd: 1, level: 1 });
      if (!mods.some(c => c.to === 'ext.pitch')) modTo('key', 'ext.pitch', -4800);
      if (!notes.some(s => s.includes('outside sound'))) notes.push(`the outside sound is the factory sample ${ext.file.replace('factory/', '')}, looped at its own pitch`);
      return [{ k: 'node', id, v: 5 }];
    }
    if (out === 'preamp.out') return inputSig('preamp.in');
    if (out === 'mixer.sum') return [...inputSig('mixer.in_vcf'), ...inputSig('mixer.in_vca')];
    if (out === 'mixer.jack_vcf') return inputSig('mixer.in_vcf');
    if (out === 'mixer.jack_vca') return inputSig('mixer.in_vca');
    if (out === 'reverb.out') { notes.push('the reverb\'s output is patched back into the voice; a reverb plays for all notes and can\'t feed a note\'s modules, so that input gets the dry sound and the spring sits at the end'); return inputSig('reverb.in'); }
    if (out.startsWith('eswitch.')) return eswitchOut(out);
    return [];
  }

  // ---- sample & hold ----
  let sh;
  function buildSH() {
    if (sh) return sh;
    const params = shEach ? { clock: 'each note' } : { clock: 'rate', sync: 'off', rate: r(clamp(shClock?.hz || CLOCK(ctl('sample_hold.rate')), 0.1, 200), 3) };
    sh = add('sh', 'sh', { ...params, glide: 0, depth: 1 });
    const ins = inputSig('sh.in');
    // Noise, or (once a note) a VCO at audio rate: as good as random, so the S/H's own noise.
    const random = ins.length && ins.every(t => t.k === 'noise' || (shEach && isAudio(t)));
    if (random) {
      byId.get(sh).params.depth = r(clamp(ins.reduce((a, t) => a + Math.abs(t.v), 0) / 10, 0, 1), 3);
      if (ins.some(t => t.k !== 'noise')) notes.push('the S/H samples an audio signal once a beat, which is as good as random: here its own noise');
    } else for (const t of ins) toTarget(t, `${sh}.input`, 1 / VOLT);
    if (!ins.length) byId.get(sh).params.depth = 0;
    if (shClock && !shClock.each && shClock.key !== 'clock' && !shEach) notes.push(`the S/H is clocked by ${shClock.from} at about ${r(shClock.hz, 1)} Hz`);
    return sh;
  }
  // ---- lag: a smooth Slew; the keyboard through it is glide ----
  let lagGlide = 0;
  function lag(ts) {
    const out = [], t60 = LAG(ctl('vp.lag_time'));
    let id;
    for (const t of ts) {
      if (t.k === 'c') { out.push(t); continue; }
      if (t.k === 'mod' && t.id === 'key') { out.push({ ...t }); lagGlide = Math.max(lagGlide, t60); continue; }
      id = id || add('slew', uid('lag'), { rise: t60, fall: t60, shape: 'smooth', depth: 1 });
      toTarget(t, `${id}.input`, 1 / 10);
    }
    if (id) out.push({ k: 'mod', id, v: 10 });
    return out;
  }
  // ---- envelope follower ----
  function follower() {
    const id = add('follow', 'follow', { output: 'loudness', gain: r(clamp(2 + 6 * LIN(ctl('env_follower.input')), 0.25, 32), 2), attack: 0.005, release: 0.15, depth: 1 });
    for (const t of inputSig('env_follower.in')) audioInto(t, id, 1);
    return [{ k: 'mod', id, v: 10 }];
  }

  // ---- a term as modulation of a setting ("<id>.<key>", amount per volt) ----
  // A VCO copy at level 1 swings +/-1 = +/-5 V, noise at level 1 about the same; an envelope or LFO
  // gives its v volts per unit; a node's amplitude 1 = 10 V.
  const modCopies = {};
  const modSource = t => {
    if (t.k === 'mod' || t.k === 'node') return t.id;
    if (t.k === 'vco') { const key = `${t.n}${t.wave}`; return modCopies[key] || (modCopies[key] = vcoCopy(t.n, t.wave, 1, `m${t.n}${SHORT[t.wave]}`)); }
    if (t.k === 'noise') return modCopies.noise || (modCopies.noise = add('noise', 'nmod', { color: noiseColour(), level: 1 }));
    return null;
  };
  const offsets = {};
  function toTarget(t, target, perVolt) {
    if (t.k === 'c') { offsets[target] = (offsets[target] || 0) + t.v * perVolt; return; }
    const src = modSource(t);
    if (src) modTo(src, target, (t.k === 'vco' ? t.v : t.k === 'noise' ? t.v / 2 : t.v) * perVolt);
  }
  // ---- a term into an audio input at a gain ----
  const nodeUse = {};
  const scaleNode = (id, f) => {
    const m = byId.get(id);
    m.params.level = r(clamp(m.params.level * f, 0, m.type === 'sampler' ? 1.5 : 1), 4);
    for (const c of mods) if (c.to === `${id}.level`) c.amount *= f;
  };
  function audioInto(t, dest, g) {
    if (t.k === 'vco') { link(vcoCopy(t.n, t.wave, g * t.v / 10), dest); return true; }
    if (t.k === 'noise') { link(add('noise', uid('noise'), { color: noiseColour(), level: r(clamp(g * t.v / 20, 0, 1), 4) }), dest); return true; }
    if (t.k === 'mod' && t.lf && !t.cv) {
      // A slow VCO heard as sound: at audio rate an oscillator; below it a square's or a saw's edges
      // click (a very low oscillator), a sine or triangle is inaudible.
      if (vcoHz(t.lf) < 16 && (t.wave === 'sine' || t.wave === 'triangle')) return false;
      link(vcoCopy(t.lf, t.wave, g * Math.abs(t.v) / LFO_OF[t.wave][1] / 10), dest); return true;
    }
    if (t.k === 'node') {
      const f = g * t.v / 10, m = byId.get(t.id), first = !nodeUse[t.id];
      nodeUse[t.id] = (nodeUse[t.id] || 0) + 1;
      if (first && Math.abs(f - 1) < 0.1) { m.scaled = 1; link(t.id, dest); return true; }
      if (first && m && 'level' in m.params && t.id !== 'vca') { scaleNode(t.id, f); m.scaled = f; link(t.id, dest); return true; }
      const rel = f / (m?.scaled || 1);
      if (Math.abs(rel - 1) < 0.1) { link(t.id, dest); return true; }
      // Used again at another level: a fixed gain in between.
      const gid = add('amp', uid('g'), { attack: 0.001, decay: 0.1, sustain: 1, release: 9.99, velocity: 0, level: r(clamp(rel, 0, 1), 4) });
      link(t.id, gid); link(gid, dest); return true;
    }
    return false;
  }

  // ---- ring modulator: one input's copy, its level moved by the other ----
  function ring() {
    const ga = LIN(ctl('ring_mod.vco1')), gb = LIN(ctl('ring_mod.vco2'));
    if (!ga || !gb) return [];
    const A = scale(feeds('ring_mod.in_vco1').flatMap(sig), ga), B = scale(feeds('ring_mod.in_vco2').flatMap(sig), gb);
    const [car, mo, tc] = A.some(isAudio) ? [A, B, AC_TC[1]] : [B, A, AC_TC[0]];
    if (!car.some(isAudio)) { notes.push('the ring modulator multiplies two control voltages, which can\'t be done here: left out'); return []; }
    const ac = sw('ring_mod.mode') !== 'DC';
    // AUDIO mode: AC-coupled, so a slow control (an envelope, a stepping S/H) gives a spike that dies
    // away: the input less its own lag.
    const modTerms = [];
    for (const t of mo) {
      if (t.k === 'c') { if (!ac) modTerms.push(t); continue; }
      modTerms.push(t);
      const ty = t.k === 'mod' && byId.get(t.id)?.type;
      if (ac && (ty === 'env' || ty === 'sh' || t.id === 'key')) {
        const id = add('slew', uid('ac'), { rise: r(3 * tc, 3), fall: r(3 * tc, 3), shape: 'smooth', depth: 1 });
        modTo(t.id, `${id}.input`, 1);
        modTerms.push({ k: 'mod', id, v: -t.v });
      }
    }
    const outs = [];
    for (const c of car.filter(isAudio)) {
      let id, cv;
      if (c.k === 'vco' || c.k === 'mod') { id = vcoCopy(c.n ?? c.lf, c.wave, 0, uid(`r${c.n ?? c.lf}${SHORT[c.wave]}`)); cv = c.k === 'mod' ? c.v / LFO_OF[c.wave][1] : c.v; }
      else if (c.k === 'noise') { id = add('noise', uid('rnoise'), { color: noiseColour(), level: 0 }); cv = c.v / 2; }
      else { id = add('amp', uid('rm'), { attack: 0.001, decay: 0.1, sustain: 1, release: 9.99, velocity: 0, level: 0 }); link(c.id, id); cv = c.v; }
      // Output = A x B / 5 volts; Lab amplitude = volts / 10.
      for (const m of modTerms) {
        if (m.k === 'c') { byId.get(id).params.level = r(clamp(byId.get(id).params.level + cv * m.v / 50, 0, 1), 4); continue; }
        const src = modSource(m);
        if (src) modTo(src, `${id}.level`, cv * (m.k === 'noise' ? m.v / 2 : m.v) / 50);
      }
      outs.push({ k: 'node', id, v: 10 });
    }
    return outs;
  }

  // ---- the VCF ----
  let vcf;
  function buildVCF() {
    if (vcf !== undefined) return vcf;
    vcf = null;
    const tracks = feeds('vcf.in_kbd_cv').includes('kbd.cv_out') && !corded.has('vcf.in_kbd_cv');
    let f0 = HZ_VCF(ctl('vcf.frequency')) * 2 ** (FINE(ctl('vcf.fine_tune')) / 1200) * (tracks ? 4 : 1);
    if (info.cutoff) f0 = info.cutoff;
    if (tracks) f0 *= 2 ** (shift / 12);
    const id = add('filter', 'vcf', { type: 'lowpass', slope: '24', character: 'analog', cutoff: r(clamp(f0, 20, 20000), 1), resonance: RES(ctl('vcf.resonance')), drive: 0.15, keytrack: tracks ? 1 : 0 });
    let sum = 0, heard = 0;
    for (const j of ['vcf.in_ring_mod', 'vcf.in_vco1', 'vcf.in_vco2', 'vcf.in_vco3', 'vcf.in_noise_gen']) {
      const g = gainOf(j);
      if (!g) continue;
      for (const t of feeds(j).flatMap(sig)) if (audioInto(t, id, g)) { heard++; sum += g; }
    }
    byId.get(id).params.drive = r(clamp(0.15 + 0.15 * (sum - 1), 0.1, 0.6), 2);
    if (!heard) {
      if (ctl('vcf.resonance') >= 4) {
        // Struck by the jump of its control voltage at each note: a click into it; past the halfway
        // point it sings on by itself (a little noise starts it).
        // A low filter needs a longer, darker strike to ring as loud.
        const lowF = f0 < 400;
        link(add('noise', 'strike', { color: lowF ? 'brown' : 'white', level: 1 }), add('amp', 'click', { attack: 0.001, decay: r(clamp(0.6 / f0, 0.003, 0.012), 4), sustain: 0, release: 0.003, velocity: 0.5, level: lowF ? 1 : 0.6 }));
        link('click', id);
        if (ctl('vcf.resonance') >= 6) {
          // Past the halfway point it sings by itself: here just over the ladder's edge.
          byId.get(id).params.resonance = Math.max(byId.get(id).params.resonance, 19.3);
          link(add('noise', 'seed', { color: 'white', level: 0.004 }), id);
        }
        notes.push('nothing is fed to the VCF: it rings, struck by a click at each note');
      } else { modules.splice(modules.indexOf(byId.get(id)), 1); byId.delete(id); return null; }
    }
    vcf = id;
    if (!tracks) for (const t of inputSig('vcf.in_kbd_cv')) toTarget(t, `${id}.cutoff`, 1200);
    for (const j of ['vcf.in_adsr', 'vcf.in_vco2_sine']) for (const t of inputSig(j)) toTarget(t, `${id}.cutoff`, 1200);
    return vcf;
  }

  // ---- the VCA: an Amp; controls the AR (linear) and the ADSR (exponential) ----
  let vca;
  function buildVCA() {
    if (vca) return vca;
    vca = [];
    const ins = [...inputSig('vca.in_vcf'), ...inputSig('vca.in_ring_mod')];
    const lin = inputSig('vca.in_ar'), expo = inputSig('vca.in_adsr');
    const init = LIN(ctl('vca.initial_gain'));
    const isEnv = t => t.k === 'mod' && byId.get(t.id)?.type === 'env';
    const ctlTerms = [...lin.map(t => ({ ...t, w: t.v / 10 })), ...expo.map(t => ({ ...t, w: isEnv(t) ? EXP_GAIN(t.v) : t.v / 10, exp: true }))];
    // Control voltages through the VCA (a delayed vibrato): the control scales a modulator's depth.
    const cvs = [], main = ctlTerms.find(t => t.k === 'mod');
    for (const t of ins.filter(t => !isAudio(t))) {
      const m = t.k === 'mod' && byId.get(t.id);
      if (!m || !('depth' in m.params) || !main) { if (t.k !== 'c') notes.push('a control voltage through the VCA can\'t be followed here: left out'); continue; }
      const id = add(m.type, `${t.id}v`, { ...m.params, depth: r(init, 3) });
      if (t.lf) vcoLfos[t.lf].push(id);
      modTo(main.id, `${id}.depth`, main.w);
      cvs.push({ ...t, id, cv: true });
    }
    if (!ins.some(isAudio)) return (vca = cvs);
    const envTerms = ctlTerms.filter(isEnv);
    const single = !init && ctlTerms.length === 1 && envTerms.length === 1;
    let id;
    if (single) {
      // Alone, the envelope's slider is the volume: taken as linear (into the exponential input at
      // 7 V the 2600 is 15 dB down, which its output level makes up).
      id = add('amp', 'vca', { ...byId.get(envTerms[0].id).params, velocity: 0.25, level: r(clamp(envTerms[0].v / 10, 0.05, 1), 3) });
    } else {
      // The controls add up (an AR raised into a VCA already opened by the ADSR makes the note last).
      const rel = Math.max(0.02, ...envTerms.map(t => byId.get(t.id).params.release));
      id = add('amp', 'vca', { attack: 0.002, decay: 0.1, sustain: 1, release: r(Math.min(3.6, rel * 1.2), 3), velocity: 0.25, level: r(init, 3) });
      for (const t of ctlTerms) {
        if (t.k === 'c') { byId.get(id).params.level = r(clamp(byId.get(id).params.level + t.w, 0, 1), 3); continue; }
        const src = modSource(t);
        if (src) modTo(src, `${id}.level`, t.k === 'vco' ? t.v / 10 : t.w);
      }
      if (!ctlTerms.length && !init) notes.push('nothing opens the VCA');
    }
    for (const t of ins.filter(isAudio)) audioInto(t, id, 1);
    vca = [{ k: 'node', id, v: 10 }, ...cvs];
    return vca;
  }

  // ---- the electronic switch: a two-step Global step sequence at the clock ----
  let swSeq;
  const switchSeq = () => {
    if (swSeq) return swSeq;
    const hz = shClock?.hz || CLOCK(ctl('sample_hold.rate'));
    swSeq = add('gseq', 'eswitch', arp ? { sync: arp.rate, length: 2, glide: 0, depth: 1, s1: 12, s2: 0 } : { sync: 'off', rate: r(clamp(hz, 0.1, 40), 3), length: 2, glide: 0, depth: 1, s1: 12, s2: 0 });
    notes.push('the electronic switch alternates at the clock: here a two-step Global step sequence switching the levels it carries');
    return swSeq;
  };
  const switched = (ts, on) => ts.flatMap(t => {
    const s = switchSeq();
    if (t.k === 'c') return on ? [{ k: 'mod', id: s, v: t.v / 12 }] : [t, { k: 'mod', id: s, v: -t.v / 12 }];
    if (isAudio(t)) return [{ ...t, sw: on ? 1 : -1 }];
    const m = t.k === 'mod' && byId.get(t.id);
    if (m && 'depth' in m.params) {
      const id = add(m.type, `${t.id}${on ? 'a' : 'b'}`, { ...m.params, depth: on ? 0 : 1 });
      if (t.lf) vcoLfos[t.lf].push(id);
      modTo(s, `${id}.depth`, (on ? 1 : -1) / 12);
      return [{ ...t, id }];
    }
    notes.push('a signal through the electronic switch goes through on both steps here');
    return [t];
  });
  function eswitchOut(jack) {
    const outsIn = j => groupOf(j).filter(x => OUT.has(x));
    if (jack === 'eswitch.c') return [...switched(outsIn('eswitch.a').flatMap(sig), true), ...switched(outsIn('eswitch.b').flatMap(sig), false)];
    return switched(outsIn('eswitch.c').flatMap(sig), jack === 'eswitch.a');
  }

  // ---- the output: mixer (pan), the left and right inputs, the reverb ----
  const dry = [...inputSig('mixer.in_vcf'), ...inputSig('mixer.in_vca'), ...inputSig('mixer.left_input'), ...inputSig('mixer.right_input'), ...inputSig('mixer.out')];
  const wetLevel = (ctl('reverb.left') + ctl('reverb.right')) / 20;
  const wetIn = corded.has('reverb.in') ? inputSig('reverb.in') : [];
  const heard = new Map();
  for (const t of [...dry, ...scale(wetIn, Math.max(wetLevel, 0.3))]) {
    const key = t.k === 'node' ? `${t.id}${t.sw || ''}` : t.k === 'vco' ? `${t.n}${t.wave}${t.sw || ''}` : t.k + (t.lf || '') + (t.sw || '');
    heard.set(key, heard.has(key) ? { ...heard.get(key), v: heard.get(key).v + t.v } : t);
  }
  const bus = [];
  let gateAmp;
  const longest = () => r(clamp(Math.max(0.05, ...releases) * 1.2, 0.02, 3.6), 3);
  const gate = () => gateAmp || (gateAmp = add('amp', 'bus', { attack: 0.002, decay: 0.1, sustain: 1, release: 0.05, velocity: 0.25, level: 1 }));
  for (const t of heard.values()) {
    if (t.sw) {
      const id = add('amp', uid('sw'), { attack: 0.002, decay: 0.1, sustain: 1, release: 0.3, velocity: 0, level: t.sw > 0 ? 0 : 1 });
      audioInto({ ...t, sw: 0 }, id, 1); modTo(switchSeq(), `${id}.level`, (t.sw > 0 ? 1 : -1) / 12); bus.push(id); continue;
    }
    if (t.k === 'node' && t.id === 'vca') { scaleNode('vca', clamp(t.v / 10, 0, 1)); bus.push('vca'); continue; }
    if (t.k === 'node' && byId.get(t.id)?.type !== 'amp') {
      const id = add('amp', uid('out'), { attack: 0.002, decay: 0.1, sustain: 1, release: 0.05, velocity: 0.25, level: r(clamp(t.v / 10, 0, 1), 3) });
      link(t.id, id); bus.push(id); continue;
    }
    if (t.k === 'node') { scaleNode(t.id, clamp(t.v / 10, 0, 1)); bus.push(t.id); continue; }
    if (isAudio(t) || (t.lf && !t.cv)) audioInto(t, gate(), 1);
  }
  if (gateAmp) bus.push(gateAmp);
  // Sound heard without the VCA lasts as long as the longest envelope's release.
  for (const m of modules) if (m.type === 'amp' && m.id !== 'vca' && (m.params.release === 9.99 || bus.includes(m.id))) m.params.release = longest();
  if (!bus.length) notes.push('nothing reaches the speakers');

  // ---- pitch: every copy of a VCO; for one in L F range its LFOs' rate ----
  const glideFromKbd = [];
  for (const k of [1, 2, 3]) {
    const fm = ['in_sh_out', 'in_adsr', k === 2 ? 'in_vco1' : 'in_vco2', ...(k === 3 ? ['in_noise_gen'] : [])].map(j => `vco${k}.${j}`);
    const lf = vcoMode(k) === 'lf';
    // The keyboard: an AUDIO VCO follows the keys through its KBD CV jack (the Lab's oscillators
    // follow by themselves, so only what differs from the plain keyboard voltage is added).
    let kb = lf ? [] : inputSig(`vco${k}.in_kbd_cv`);
    const forced = info.track?.[k] != null;
    if (forced) kb = [{ k: 'mod', id: 'key', v: 4 }];
    const keyV = kb.filter(t => t.id === 'key').reduce((a, t) => a + t.v, 0);
    const tracks = keyV > 0.5 || forced;
    if (tracks) {
      if (Math.abs(keyV - 4) > 0.05) notes.push(`VCO ${k} follows the keys at ${r(keyV / 4 * 100, 0)}%`);
      let c2 = false;
      kb = kb.filter(t => { if (t.id === 'key') return false; if (!c2 && t.k === 'c' && Math.abs(t.v - 2 * keyV / 4) < 1e-6) { c2 = true; return false; } return true; });
      if (Math.abs(keyV - 4) > 0.05) kb.push({ k: 'mod', id: 'key', v: keyV - 4 });
      if (lagGlide && corded.has(`vco${k}.in_kbd_cv`)) glideFromKbd.push(lagGlide);
    }
    const cvs = [...fm.flatMap(inputSig), ...kb];
    for (const id of vcoCopies[k]) {
      if (!tracks) modTo('key', `${id}.pitch`, -4800);
      for (const t of cvs) { if (t.k === 'vco' && t.n === k) continue; toTarget(t, `${id}.pitch`, 1200); }
      const off = offsets[`${id}.pitch`];
      if (off) { const p = byId.get(id).params, s = (p.octave || 0) * 12 + (p.semi || 0) + (p.fine || 0) / 100 + off / 100; delete p.fine; Object.assign(p, split(clamp(s, -48, 48))); }
      if (byId.get(id).params.wave === 'pulse' && k === 2) for (const t of inputSig('vco2.in_pwm')) toTarget(t, `${id}.pw`, 0.08);
    }
    for (const id of vcoLfos[k]) for (const t of fm.flatMap(inputSig)) toTarget(t, `${id}.rate`, byId.get(id).params.rate * Math.LN2);
  }
  // Fixed voltages on settings.
  for (const [target, v] of Object.entries(offsets)) {
    const [id, key] = target.split('.'), m = byId.get(id);
    if (!m) continue;
    if (key === 'cutoff') m.params.cutoff = r(clamp(m.params.cutoff * 2 ** (v / 1200), 20, 20000), 1);
    else if (key === 'level') m.params.level = r(clamp(m.params.level + v, 0, 1), 3);
    else if (key === 'pw') m.params.pw = r(clamp(m.params.pw + v, 0.05, 0.95), 3);
    else if (key === 'depth') m.params.depth = r(clamp(m.params.depth + v, 0, 1), 3);
  }
  // Copies heard at one pitch beat slowly against each other, as tuned by ear.
  const seen = new Map();
  for (const m of modules.filter(m => m.type === 'osc' && audio.some(c => c.from === m.id))) {
    const k = `${m.params.octave}|${m.params.semi}|${m.params.fine || 0}`;
    const i = seen.get(k) || 0; seen.set(k, i + 1);
    if (i) m.params.fine = (m.params.fine || 0) + [0, 4, -5, 7][i % 4];
  }

  // ---- the speakers: pan, reverb ----
  let last = bus;
  const pan = ctl('mixer.pan'), spkL = n(P.controls['speaker.left'] ?? 10), spkR = n(P.controls['speaker.right'] ?? 10);
  let az = Math.abs(pan - 5) >= 1.5 ? (pan - 5) / 5 * 70 : 0;
  if (spkL < 1 && spkR >= 5) az = 80; else if (spkR < 1 && spkL >= 5) az = -80;
  if (info.pan != null) az = info.pan;
  if (az && last.length) {
    const id = add('space', 'pan', { azimuth: Math.round(az), elevation: 0, distance: 1.5, spread: 0 });
    for (const b of last) link(b, id);
    last = [id];
  }
  if (['mixer.left_input', 'mixer.right_input', 'mixer.jack_vcf', 'mixer.jack_vca'].some(j => corded.has(j))) notes.push('the patch sends parts to the left and right speakers separately; here they are mixed');
  const vol = 0.7 * 10 ** ((gains[P.number] ?? 0) / 20), lift = vol > 1 ? r(20 * Math.log10(vol), 1) : 0;
  const mix = info.reverb ?? r(clamp(dry.length ? 0.1 + 0.45 * wetLevel : 0.6, 0.05, 0.85), 2);
  add('reverb', 'spring', { type: 'spring', springs: '2', size: 2.5, predelay: 0, damping: 0.5, drip: 0.5, drive: 0.1, mix });
  for (const b of last) link(b, 'spring');
  if (lift) { add('compressor', 'lift', { threshold: 0, ratio: 1, gain: lift }); link('spring', 'lift'); link('lift', 'out'); }
  else link('spring', 'out');
  if (Math.abs(ctl('reverb.left') - ctl('reverb.right')) >= 4) notes.push(`the reverb is ${ctl('reverb.left') > ctl('reverb.right') ? 'left' : 'right'}-heavy on the panel; here it is the same on both sides`);

  // ---- prune what nothing hears ----
  const SRC = ['key', 'vel', 'wheel', 'random'];
  for (let changed = true; changed;) {
    changed = false;
    const keep = new Set(['spring', 'lift']);
    for (let grow = true; grow;) {
      grow = false;
      for (const c of audio) if ((c.to === 'out' || keep.has(c.to)) && !keep.has(c.from)) { keep.add(c.from); grow = true; }
      for (const c of mods) if (keep.has(c.to.split('.')[0]) && !keep.has(c.from)) { keep.add(c.from); grow = true; }
    }
    for (const m of [...modules]) if (!keep.has(m.id)) { modules.splice(modules.indexOf(m), 1); byId.delete(m.id); changed = true; }
    for (let i = audio.length; i--;) if (!byId.has(audio[i].from) || (audio[i].to !== 'out' && !byId.has(audio[i].to))) audio.splice(i, 1);
    for (let i = mods.length; i--;) if ((!byId.has(mods[i].from) && !SRC.includes(mods[i].from)) || !byId.has(mods[i].to.split('.')[0]) || Math.abs(mods[i].amount) < 1e-4) mods.splice(i, 1);
  }
  for (const c of mods) c.amount = r(c.amount, 4);
  for (const m of modules) delete m.scaled;

  // ---- the keyboard: glide, voices ----
  const kb = P.keyboard || {};
  let glide = 0;
  const drawn = kb['drawing_portamento (reader b)'];
  const clockPos = /(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)? o'clock/.exec(String(kb.portamento || ''));
  if (typeof drawn === 'number') glide = drawn > 1 ? glideOf(drawn / 10) : 0;
  else if (clockPos) { const h = +clockPos[1] + (+clockPos[2] || 0) / 60; const frac = clamp(((h - 7 + 12) % 12) / 10, 0, 1); glide = frac > 0.12 ? glideOf(frac) : 0; }
  if (glideFromKbd.length) { glide = Math.max(glide, ...glideFromKbd); notes.push('the lag on the keyboard voltage is the glide'); }
  for (const g of Object.values(info.track || {})) { glide = Math.max(glide, g); notes.push('the keyboard voltage reaches the VCO through the filter, used as a slow lag: here a glide'); }
  if (info.glide != null) glide = info.glide;

  // ---- the panel ----
  const has = id => byId.has(id);
  const knob = (label, ...targets) => {
    const ts = targets.filter(t => t && (t.to.includes('>') ? mods.some(c => `${c.from}>${c.to}` === t.to) : has(t.to.split('.')[0])));
    return ts.length ? { label, targets: ts } : null;
  };
  const envAmt = mods.find(c => c.from === 'adsr' && c.to === 'vcf.cutoff');
  const ampEnv = has('vca') && byId.get('vca').params.release !== 10 && !mods.some(c => c.to === 'vca.level') ? 'vca' : has('adsr') ? 'adsr' : null;
  const lfo = modules.find(m => m.type === 'lfo' && m.id !== 'clock');
  const panel = [
    knob('Cutoff', { to: 'vcf.cutoff', lo: 20, hi: 16000 }),
    knob('Resonance', { to: 'vcf.resonance', lo: 0, hi: 19.6 }),
    envAmt ? knob('Env amount', { to: 'adsr>vcf.cutoff', lo: envAmt.amount < 0 ? -9600 : 0, hi: envAmt.amount < 0 ? 0 : 9600 }) : null,
    ampEnv ? knob('Attack', { to: `${ampEnv}.attack`, lo: 0.001, hi: 2 }) : null,
    ampEnv ? knob('Decay', { to: `${ampEnv}.decay`, lo: 0.005, hi: 10 }) : null,
    ampEnv ? knob('Release', { to: `${ampEnv}.release`, lo: 0.005, hi: 10 }) : null,
    has('sh') && byId.get('sh').params.clock === 'rate' ? knob('S/H rate', { to: 'sh.rate', lo: 0.2, hi: 24 })
      : lfo ? knob(/^lfo\d/.test(lfo.id) ? `VCO ${lfo.id[3]} rate` : 'LFO rate', { to: `${lfo.id}.rate`, lo: 0.03, hi: 30 }) : null,
    knob('Reverb', { to: 'spring.mix', lo: 0, hi: 0.9 }),
  ].filter(Boolean).slice(0, 8);

  // One voice is 'mono', never 'legato': the ARP's keyboard sends a new trigger with every key, so
  // the envelopes start again even when keys overlap (legato left filter-swept patches silent on
  // overlapping notes: the user heard notes not sounding, Nov 2026). Glide still slides between keys.
  const poly = !arp && ['Keys', 'Pluck', 'Bell', 'Organ', 'Pad', 'Strings', 'Brass'].includes(type);
  // The about line holds 400 characters: notes that don't fit are left to the report.
  const head = `${line} From the ARP 2600 patchbook (patch ${P.number}).`, said = [...new Set(notes)];
  let about = head;
  for (let k = said.length; k > 0; k--) { const a = `${head} Here ${said.slice(0, k).join('; ')}.`; if (a.length <= 400) { about = a; break; } }
  return {
    patch: {
      name: `2600 ${title}`, type,
      voices: arp ? 4 : poly ? 6 : 1, ...(arp || poly ? {} : { play: 'mono' }), ...(glide ? { glide } : {}),
      ...(arp ? { arp } : {}), volume: r(Math.min(1, vol), 2), drift: 0.35, about, modules, audio, mod: mods, panel,
    },
    notes: [...new Set(notes)],
  };
}

function reportOf(list) {
  const lines = ['# ARP 2600 patchbook as Ostinato Synth sounds', '', 'Generated by `node tools/arp2600/tolab.mjs`. Per patch: what it was built from, what didn\'t carry over and what was assumed. The ranges and slider laws used for every patch are below (from tolab.mjs), marked ASSUMED where no source gives them.', ''];
  // The ranges, from the comments above their constants in this file.
  const src = readFileSync(new URL(import.meta.url), 'utf8'), from = src.indexOf('// ---- The 2600\'s ranges'), to = src.indexOf('// ---- What each input takes');
  lines.push('## Ranges', '', ...src.slice(from, to).split('\n').filter(l => l.startsWith('//') && !l.includes('----')).map(l => l.replace(/^\/\/ ?/, '')), '');
  for (const { P, patch, notes, problems } of list) {
    const count = t => patch.modules.filter(m => m.type === t).length;
    const parts = ['osc', 'noise', 'filter', 'amp', 'env', 'lfo', 'sh', 'slew', 'follow', 'gseq', 'sampler', 'space'].filter(count).map(t => `${count(t)} ${t}`);
    lines.push(`## ${P.number}. ${patch.name} (${patch.type}; the book's "${P.name}")`, '',
      `Built from: ${parts.join(', ')}; ${patch.mod.length} modulation connections${patch.arp ? `; arpeggiator at ${patch.arp.rate}` : ''}${patch.glide ? `; glide ${patch.glide} s` : ''}; ${patch.voices} voice${patch.voices > 1 ? 's' : ''}.`,
      ...(notes.length ? ['', ...notes.map(s => `- ${s[0].toUpperCase()}${s.slice(1)}.`)] : []),
      ...(problems.length ? ['', ...problems.map(s => `- Cleaned on load: ${s}`)] : []), '');
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { patches } = JSON.parse(readFileSync(new URL('tools/arp2600/charts.json', root), 'utf8'));
  const gainFile = new URL('tools/arp2600/gain.json', root);
  const gains = existsSync(gainFile) ? JSON.parse(readFileSync(gainFile, 'utf8')) : {};
  const out = [], report = [];
  for (const P of patches) {
    const { patch, notes } = toLab(P, gains);
    const clean = normalizePatch(JSON.parse(JSON.stringify(patch)), { strict: true });
    const problems = clean.notes || clean.problems || [];
    if (problems.length) console.log(`#${P.number} ${patch.name}:`, problems.join(' | '));
    out.push(patch);
    report.push({ P, patch, notes, problems });
  }
  writeFileSync(new URL('js/lab/arp2600.js', root), '// Generated by tools/arp2600/tolab.mjs from tools/arp2600/charts.json. Don\'t edit by hand.\n'
    + '// The ARP 2600 patchbook as Ostinato Synth sounds. Personal use only, like the patchbook: not published (tools/publish.sh EXCLUDE).\n'
    + `export const ARP2600 = ${JSON.stringify(out).replace(/\},\{"name"/g, '},\n{"name"')};\n`);
  writeFileSync(new URL('tools/arp2600/report.md', root), reportOf(report));
  console.log(`${out.length} sounds -> js/lab/arp2600.js`);
}
