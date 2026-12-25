// The sequencer's clock. It walks a song in ticks (96 per beat) and hands every note to a "sink"
// slightly ahead of time with an exact timestamp, so JavaScript timer jitter doesn't reach the
// music: Web MIDI and Web Audio both play events at the timestamp they're given.
//
// The engine has no DOM or MIDI code. The page supplies:
//   song()      the current song (read live, so edits take effect while playing)
//   now()       the current time in ms (performance.now() in the browser)
//   pool(ti)    the notes a note-pool track should walk through right now
//   sink        { note(ti, note, vel, atMs, durMs, gridMs), cc(ti, controller, value, atMs), clock(atMs), start(atMs), stop(atMs),
//                 step(ti, pos, pattern, atMs, silent, notes), bar(section, barInSection, atMs),
//                 place(songPos, atMs): song mode, at each section entered and each jump }
// and calls pump() every ~25 ms while playing. gridMs is when the note's step falls on the grid
// (before swing, its timing offset and feel), e.g. to leave out notes past the end of a render.
import { chordAt, chordPool, followNotes } from './chords.js';
import { autoValue, clipOf, barTicks, meterAt, CLOCK_TICKS, RATES, SWUNG_RATES, noteSteps, poolOrder, audible, laneValue, velOf, spanOf, stepGroups, feelNote, offOf, earliest } from './model.js';

export const LOOKAHEAD_MS = 120;
const START_DELAY_MS = 40; // so the first notes aren't already late when they're sent

export class Engine {
  constructor({ song, now, pool = () => [], sink = {}, rng = Math.random, lookahead = LOOKAHEAD_MS }) {
    Object.assign(this, { song, now, pool, sink, rng, lookahead });
    this.playing = false;
    this.mode = 'loop'; // 'loop': each track loops its own pattern; 'song': follow the song sections
    this.queued = new Map(); // track index -> pattern to switch to at the next bar (loop mode)
    // Song mode: where playing starts (`from`), a section to go to at the next bar (`jumpTo`), and a
    // section played over and over instead of moving on (`loopSection`).
    this.from = 0;
    this.jumpTo = null;
    this.loopSection = null;
    // A loop region (song mode): { from, to } in song ticks (from the top of the song, any beat),
    // played over and over (setLoop). `startTick`: where Play starts in the song instead of `from`
    // (a region's start). `loopEnd`: the running tick at which the region ends next, or null.
    this.loop = null;
    this.startTick = null;
    this.loopEnd = null;
    // A take being tried (Arrange's take lanes): { ti, from, to, notes: [{ t, len, note, vel }] }. In
    // song mode it plays in place of track ti between from and to (song ticks); `trialNext` = the
    // running tick of its next note, `trialIdx` = that note.
    this.trial = null;
    this.trialNext = null;
    this.trialIdx = 0;
    // Where the song was at running ticks (song mode): [{ tick, pos, pass }], newest last, a mark at
    // every section entered and every jump. `pass` goes up each time the song position jumps (the
    // loop region coming round, the song starting again from its top): recording cuts takes there.
    this.marks = [];
  }

  // Where each section starts in the song (ticks), and the song's length last.
  secOffsets(song) {
    const out = [0];
    song.song.forEach((sec, si) => out.push(out[si] + sec.bars * barTicks(meterAt(song, si))));
    return out;
  }
  // The song position (ticks from the top) of a running tick, in song mode while playing.
  songPos(tick, song = this.song()) {
    return this.secStart === undefined || !song.song[this.section] ? null : this.secOffsets(song)[this.section] + (tick - this.secStart);
  }
  // Sets (or clears, with null) the loop region. While playing, it takes effect at once: playing
  // already past its end carries on until the song comes round to it.
  setLoop(range) {
    const r = range && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from ? { from: Math.round(range.from), to: Math.round(range.to) } : null;
    if (JSON.stringify(r) === JSON.stringify(this.loop)) return;
    this.loop = r;
    if (this.playing) this.loopEnd = this.nextLoopEnd(this.frontier());
  }
  // Notes where the song was at running tick `tick`: a jump (another pass) when it isn't where the
  // last mark carries on to.
  mark(tick, pos) {
    const last = this.marks.at(-1);
    if (last && last.tick === tick) this.marks.pop();
    const prev = this.marks.at(-1);
    const pass = !prev ? 0 : Math.abs(prev.pos + (tick - prev.tick) - pos) > 1 ? prev.pass + 1 : prev.pass;
    this.marks.push({ tick, pos, pass });
    if (this.marks.length > 32) this.marks.shift();
    this.placeTrial(tick, pos);
    this.sink.place?.(pos, this.tickTime(tick)); // the song is at `pos` then (frozen tracks start their audio there)
  }
  // The song position and pass at running tick `tick` (as heard: pass a tick from the past). A tick
  // up to `early` before a jump counts as the start of the next pass (a note played just ahead of
  // the loop's downbeat belongs to it), with a position a little before its start. → { pos, pass } or null.
  heardPos(tick, early = 0) {
    const k = this.marks.findLastIndex(m => m.tick <= tick);
    if (k < 0) { const m = this.marks[0]; return m && m.tick - tick <= early ? { pos: m.pos + tick - m.tick, pass: m.pass } : null; }
    const next = this.marks[k + 1], m = next && next.pass !== this.marks[k].pass && next.tick - tick <= early ? next : this.marks[k];
    return { pos: m.pos + (tick - m.tick), pass: m.pass };
  }
  // Where pass `pass` ended (song ticks), once the next has begun; null before that.
  passEnd(pass) {
    const k = this.marks.findIndex(m => m.pass > pass);
    if (k < 1) return null;
    const m = this.marks[k - 1];
    return m.pos + (this.marks[k].tick - m.tick);
  }
  // Tries a take in place of its track (or stops trying, with null), from the next note due.
  setTrial(trial) {
    this.trial = trial && Array.isArray(trial.notes) && trial.notes.length
      ? { ...trial, notes: [...trial.notes].sort((a, b) => a.t - b.t) } : null;
    this.trialNext = null;
    if (this.trial && this.playing && this.mode === 'song' && this.secStart !== undefined) {
      const tick = Math.ceil(this.frontier()), pos = this.songPos(tick);
      if (pos !== null) this.placeTrial(tick, pos);
    }
  }
  placeTrial(tick, pos) {
    const tr = this.trial;
    this.trialNext = null;
    if (!tr) return;
    const k = tr.notes.findIndex(n => tr.from + Math.max(0, n.t) >= pos);
    if (k < 0 || tr.from + Math.max(0, tr.notes[k].t) >= tr.to) return;
    this.trialIdx = k;
    this.trialNext = tick + (tr.from + Math.max(0, tr.notes[k].t) - pos);
  }
  trialStep(song, tick) {
    const tr = this.trial, at = this.tickTime(tick);
    let n;
    while ((n = tr.notes[this.trialIdx]) && tr.from + Math.max(0, n.t) <= this.songPos(tick)) {
      if (audible(song, tr.ti)) this.sink.note?.(tr.ti, n.note, n.vel, at, Math.max(5, n.len * this.tickMs - 2), at);
      this.trialIdx++;
    }
    const pos = this.songPos(tick);
    n = tr.notes[this.trialIdx];
    this.trialNext = n && tr.from + Math.max(0, n.t) < tr.to ? tick + (tr.from + Math.max(0, n.t) - pos) : null;
    if (this.trialNext !== null && this.trialNext <= tick) this.trialNext = tick + 1;
  }
  inTrial(ti, tick) {
    const tr = this.trial;
    if (!tr || tr.ti !== ti || this.mode !== 'song') return false;
    const pos = this.songPos(tick);
    return pos !== null && pos >= tr.from && pos < tr.to;
  }
  nextLoopEnd(tick) {
    const song = this.song(), pos = this.loop && this.mode === 'song' && !this.enterSong ? this.songPos(tick, song) : null;
    return pos !== null && pos < this.loop.to ? tick + (this.loop.to - pos) : null;
  }

  get tickMs() { return 60000 / (this.anchor.bpm * 96); }
  tickTime(tick) { return this.anchor.ms + (tick - this.anchor.tick) * this.tickMs; }

  // `delay` (ms) holds off the first beat, e.g. for a count-in. Returns when the first beat sounds.
  // `at`: when the first beat is (ms; the Jam view starts the clock on the Loop press), else a moment from now.
  play({ delay = 0, at = null } = {}) {
    const song = this.song();
    const t0 = at ?? this.now() + START_DELAY_MS + delay;
    this.anchor = { tick: 0, ms: t0, bpm: song.bpm };
    this.startMs = t0; // nothing plays before the first beat, however early its timing offset
    this.section = 0;
    this.secBar = -1;
    this.enterSong = this.mode === 'song';
    this.secStart = undefined;
    this.nextBar = 0;
    this.nextClock = 0;
    this.bars = []; // the latest bars' { tick, len, n }: n = bars since the chord track started
    this.autoSent = []; // the last value sent on each automation lane
    this.tracks = song.tracks.map(t => this.trackState(t, 0));
    this.queued.clear();
    this.loopEnd = null;
    this.marks = [];
    this.trialNext = null;
    this.playing = true;
    this.sink.start?.(t0);
    // Starting part way into the song (a loop region's start, which may be mid-section or mid-bar).
    if (this.mode === 'song' && Number.isFinite(this.startTick)) { this.enterSong = false; this.secStart = 0; this.jumpSong(song, this.startTick, 0); }
    this.pump();
    return t0;
  }

  stop() {
    if (!this.playing && !this.halted) return;
    this.playing = false;
    this.halted = false;
    this.queued.clear();
    this.sink.stop?.(this.now());
  }

  // Stops scheduling new notes but leaves sounding ones to finish (e.g. at the end of a
  // recording, so the last notes' release is kept). Call stop() afterwards.
  halt() { if (this.playing) { this.playing = false; this.halted = true; this.queued.clear(); } }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.autoSent = []; // automation is sent afresh in song mode, and undone by the page outside it
    if (mode === 'song') { this.enterSong = true; this.secStart = undefined; } // starts at section 1 on the next bar
    this.loopEnd = null;
  }

  // Loop mode: switch a track's pattern at the next bar while playing.
  queue(ti, pattern) { this.queued.set(ti, pattern); }

  // The song position (in ticks, fractional) at a time in ms, while playing.
  tickAt(ms) { return this.anchor.tick + (ms - this.anchor.ms) / this.tickMs; }

  // Where a track is at a time in ms (e.g. when a key was pressed): its pattern, the step there
  // (fractional, wrapped to the pattern's length) and a step's length in ms. Null if it's silent.
  positionAt(ti, ms) {
    const ts = this.tracks?.[ti], track = this.song().tracks[ti];
    if (!this.playing || !ts || ts.silent || !track) return null;
    const pat = track.patterns[ts.pattern], len = pat.length, rate = spanOf(pat, RATES[track.rate]) / len;
    const step = ts.pos - (ts.next - this.tickAt(ms)) / rate;
    return { pattern: ts.pattern, step: (step % len + len) % len, stepMs: rate * this.tickMs };
  }

  trackState(track, tick) {
    return { pattern: track.pattern, pos: 0, next: tick, silent: false, poolIdx: -1, count: -1 };
  }

  // A track removed from the song while playing: the tracks after it keep their own place.
  removeTrack(ti) {
    if (this.tracks && ti >= 0 && ti < this.tracks.length) this.tracks.splice(ti, 1);
  }

  pump() {
    if (!this.playing) return;
    const song = this.song();
    // Tracks added or removed while playing join at the next bar.
    while (this.tracks.length < song.tracks.length) {
      this.tracks.push({ ...this.trackState(song.tracks[this.tracks.length], this.nextBar) });
    }
    this.tracks.length = song.tracks.length;
    // A state whose pattern this track hasn't (tracks moved by an undo) starts again on the track's
    // own pattern rather than stopping everything.
    this.tracks.forEach((ts, ti) => { if (!song.tracks[ti].patterns[ts.pattern]) Object.assign(ts, this.trackState(song.tracks[ti], ts.next), { silent: ts.silent }); });

    // A tempo change takes effect from the next unscheduled event.
    if (song.bpm !== this.anchor.bpm) {
      const tick = this.frontier();
      this.anchor = { tick, ms: this.tickTime(tick), bpm: song.bpm };
    }

    // Steps played early (negative timing offsets) are scheduled that much further ahead.
    const horizon = this.now() + this.lookahead + this.earlyMs(song);
    for (let guard = 0; guard < 10000; guard++) {
      const tick = this.frontier();
      if (this.tickTime(tick) > horizon) break;
      // The loop region's end comes before anything else at that tick: what's there belongs to the next pass.
      if (tick === this.loopEnd) { this.jumpSong(song, this.loop.from, tick); continue; }
      if (tick === this.nextBar) { this.bar(song, tick); if (this.nextBar === tick) this.nextBar += this.barLength(song); continue; }
      if (tick === this.trialNext) { this.trialStep(song, tick); continue; }
      this.tracks.forEach((ts, ti) => { if (ts.next === tick) this.step(song, ti, ts); });
      if (tick === this.nextClock) {
        this.sink.clock?.(this.tickTime(tick));
        if (tick % 24 === 0) this.automate(song, tick);
        this.nextClock += CLOCK_TICKS;
      }
    }
  }

  // The most any track's patterns play ahead of the grid, in ms.
  earlyMs(song) {
    let e = 0;
    for (const t of song.tracks) for (const pat of Object.values(t.patterns)) {
      const k = pat?.steps?.length ? earliest(pat) : 0;
      if (k) e = Math.max(e, k * spanOf(pat, RATES[t.rate]) / pat.length * this.tickMs);
    }
    return e;
  }

  frontier() { return Math.min(this.nextBar, this.nextClock, this.loopEnd ?? Infinity, this.trialNext ?? Infinity, ...this.tracks.map(t => t.next)); }

  // The bar just started: its meter is the section's in song mode, else the song's.
  barLength(song) { return barTicks(this.mode === 'song' && !this.enterSong ? meterAt(song, this.section) : song.meter); }
  meterNow(song) { return this.mode === 'song' && !this.enterSong ? meterAt(song, this.section) : song.meter || '4/4'; }

  bar(song, tick) {
    this.secBar++;
    let n = (this.bars.at(-1)?.n ?? -1) + 1;
    if (this.mode === 'song') {
      const last = song.song.length - 1, ok = k => (k === null ? null : Math.max(0, Math.min(last, k)));
      if (this.enterSong) { this.enterSong = false; this.enterSection(song, ok(this.jumpTo) ?? ok(this.from) ?? 0, tick); }
      else if (this.jumpTo !== null) this.enterSection(song, ok(this.jumpTo), tick);
      else if (this.secBar >= song.song[this.section].bars) this.enterSection(song, ok(this.loopSection) ?? (this.section + 1) % song.song.length, tick);
      this.jumpTo = null;
      // The chord track counts bars from the top of the song, wherever playing started or jumped to.
      n = song.song.slice(0, this.section).reduce((a, s) => a + s.bars, 0) + this.secBar;
      this.loopEnd = this.nextLoopEnd(tick);
      // Fills: in a section's last bar, tracks with a fill switch to it (from its first step), even
      // ones silent in the section (drums dropping out, then a fill back in).
      const sec = song.song[this.section];
      if (sec.fill && this.secBar === sec.bars - 1) this.tracks.forEach((ts, ti) => {
        const f = sec.fill[ti];
        if (f) Object.assign(ts, { pattern: f, pos: 0, next: tick, silent: false, poolIdx: -1, count: -1, clip: null });
      });
    } else {
      for (const [ti, pattern] of this.queued) {
        const ts = this.tracks[ti];
        if (ts) Object.assign(ts, { pattern, pos: 0, next: tick, silent: false, poolIdx: -1, count: -1 });
      }
      this.queued.clear();
      // Coming back from song mode, un-silence tracks.
      this.tracks.forEach((ts, ti) => { ts.clip = null; if (ts.silent) Object.assign(ts, { silent: false, pattern: song.tracks[ti].pattern, pos: 0, next: tick, count: -1 }); });
    }
    // Kept for a while: the chord track is asked about notes up to a lookahead ahead of now.
    this.bars.push({ tick, len: this.barLength(song), n });
    if (this.bars.length > 4) this.bars.shift();
    this.sink.bar?.(this.section, this.secBar, this.tickTime(tick));
  }

  enterSection(song, index, tick) {
    const other = this.secStart !== undefined && index !== this.section;
    this.section = index;
    this.secBar = 0;
    this.secStart = tick;
    this.mark(tick, this.secOffsets(song)[index]);
    const sec = song.song[index], len = sec.bars * barTicks(meterAt(song, index));
    this.tracks.forEach((ts, ti) => {
      const p = sec.play[ti], clip = p ? clipOf(sec, ti, len) : null;
      ts.clip = clip ? { ...clip, at: tick } : null;
      // A box cropped or moved on the timeline: its pattern's passes start at the box's shift.
      if (clip) { ts.pattern = p; ts.silent = false; this.place(song, ti, ts, tick, tick + clip.shift); return; }
      // A pattern both sections play carries on where it was (a shared groove never jumps); the
      // same section again starts from the top, so a section repeats as it is.
      if (other && p && p === ts.pattern && !ts.silent && ts.pos >= 0) return;
      Object.assign(ts, { silent: p === null, pos: 0, next: tick, poolIdx: -1, count: -1 });
      if (p) ts.pattern = p;
    });
  }

  // Song mode: go to song position `pos` (ticks from the top; any beat, mid-section or mid-bar) at
  // running tick `tick`: the loop region coming round, or Play starting part way in. Every track
  // takes up its box there as if the section had played from its top (cropped boxes and a fill in
  // the last bar too). On a bar line the bar itself is counted by bar() at the same tick; part way
  // through one, the bar is noted here and the sink told (`wrap`: section, bar, ticks into it).
  jumpSong(song, pos, tick) {
    const offs = this.secOffsets(song), total = offs.at(-1);
    pos = Math.max(0, Math.min(total - 1, pos));
    let si = 0;
    while (si < song.song.length - 1 && offs[si + 1] <= pos) si++;
    const sec = song.song[si], bl = barTicks(meterAt(song, si)), o = pos - offs[si];
    const b = Math.min(sec.bars - 1, Math.floor(o / bl)), r = o - b * bl, len = sec.bars * bl;
    this.section = si;
    this.secStart = tick - o;
    this.jumpTo = null;
    this.mark(tick, pos);
    this.tracks.forEach((ts, ti) => {
      const p = sec.play[ti], f = sec.fill?.[ti] && b === sec.bars - 1 && song.tracks[ti]?.patterns[sec.fill[ti]] ? sec.fill[ti] : null;
      if (f) { Object.assign(ts, { pattern: f, silent: false, clip: null }); this.place(song, ti, ts, tick, this.secStart + b * bl); return; }
      if (!p || !song.tracks[ti]?.patterns[p]) { Object.assign(ts, { silent: true, clip: null, pos: 0, next: tick, poolIdx: -1, count: -1 }); return; }
      const clip = clipOf(sec, ti, len);
      Object.assign(ts, { pattern: p, silent: false, clip: clip ? { ...clip, at: this.secStart } : null });
      this.place(song, ti, ts, tick, this.secStart + (clip?.shift ?? 0));
    });
    if (r === 0) { this.secBar = b - 1; this.nextBar = tick; }
    else {
      this.secBar = b;
      this.nextBar = tick + bl - r;
      this.bars.push({ tick: tick - r, len: bl, n: song.song.slice(0, si).reduce((a, x) => a + x.bars, 0) + b });
      if (this.bars.length > 4) this.bars.shift();
      this.sink.wrap?.(si, b, r, this.tickTime(tick));
    }
    this.loopEnd = this.nextLoopEnd(tick);
  }

  // Plays the track's pattern from `tick` as if its passes had started at `base` (before or after).
  place(song, ti, ts, tick, base) {
    const track = song.tracks[ti], pat = track.patterns[ts.pattern];
    const span = spanOf(pat, RATES[track.rate]), stepT = span / pat.length;
    const k = Math.ceil((tick - base) / stepT - 1e-9), wrap = Math.floor(k / pat.length);
    ts.loopStart = base + wrap * span;
    ts.pos = k - wrap * pat.length;
    ts.next = base + Math.round(k * stepT);
    ts.poolIdx = -1;
    ts.count = -1;
  }
  // A track's pattern in the section playing was changed or replaced while playing (the Jam view's
  // Loop and Clear): it plays `name` from now. A copy of what it was playing carries on where that
  // was; a pattern that's new here (the track was silent) joins in step with the section's start,
  // as if it had been playing since then. Null = silent from now.
  follow(ti, name, at) {
    const ts = this.tracks?.[ti], song = this.song(), track = song.tracks[ti];
    if (!ts || !track) return;
    if (!name) { ts.silent = true; return; }
    const pat = track.patterns[name];
    if (!pat) return;
    const fresh = ts.silent || !Number.isFinite(ts.loopStart);
    ts.pattern = name;
    ts.silent = false;
    // Where its pass began: the section's start for a newcomer, else where the old pattern's did (the
    // pattern may have grown, or changed step size).
    // `at`: where the new pattern's pass began instead (a loop longer than the pattern was, made
    // over several of its passes, starts at the first of them).
    const base = at ?? (fresh ? (this.mode === 'song' ? this.secStart : undefined) : ts.loopStart);
    if (base === undefined || ts.next < base) return;
    const span = spanOf(pat, RATES[track.rate]), stepT = span / pat.length;
    const k = Math.ceil((ts.next - base) / stepT - 1e-9);
    ts.loopStart = base + Math.floor(k / pat.length) * span;
    ts.pos = k % pat.length;
    ts.next = Math.max(ts.next, base + Math.round(k * stepT));
    ts.poolIdx = -1;
    ts.count = -1;
  }
  // The section playing counts as having begun at `tick` (whole bars earlier than it did): it grew to
  // hold a loop played over several of its repeats, which starts at the first of them.
  backdate(tick) {
    if (this.mode !== 'song' || this.secStart === undefined || !(tick < this.secStart)) return;
    const song = this.song(), bar = barTicks(meterAt(song, this.section));
    const n = Math.round((this.secStart - tick) / bar);
    if (!n || Math.abs(this.secStart - tick - n * bar) > 1) return;
    const total = this.secBar + n;
    if (total < song.song[this.section].bars) {
      this.secStart -= n * bar;
      this.secBar = total;
      this.sink.relabel?.(this.section, this.secBar);
      return;
    }
    // Its new end has passed already (Loop pressed as a pass ended, and the next bar was already
    // under way): its next pass, or the next section, starts with the bar playing now. Notes already
    // sent stay sent; tracks carry on from there as if they'd started on that bar.
    const at = this.secStart + this.secBar * bar, keep = this.tracks.map(ts => ts.next), last = song.song.length - 1;
    const next = this.loopSection !== null ? Math.max(0, Math.min(last, this.loopSection)) : (this.section + 1) % song.song.length;
    this.enterSection(song, next, at);
    this.tracks.forEach((ts, ti) => {
      if (ts.silent || ts.next !== at || !(keep[ti] > at)) return; // silent, or carried on into the next section
      ts.next = keep[ti];
      this.follow(ti, ts.pattern, at);
    });
    this.sink.relabel?.(this.section, 0);
  }
  // Where the pattern a track is playing began its latest pass (ticks): a loop made now is placed
  // against it. Null when the track isn't playing.
  patternStart(ti) {
    const ts = this.tracks?.[ti];
    return this.playing && ts && !ts.silent && Number.isFinite(ts.loopStart) ? ts.loopStart : null;
  }

  // Automation lanes (song mode only), every sixteenth note: each lane's value at the song's bar,
  // sent when it has changed.
  automate(song, tick) {
    if (this.mode !== 'song' || this.enterSong || !song.auto?.length) return;
    const b = this.bars.findLast(x => x.tick <= tick);
    if (!b) return;
    const at = b.n + (tick - b.tick) / b.len;
    song.auto.forEach((lane, k) => {
      const v = autoValue(lane.points, at);
      if (v === null || Math.abs(v - (this.autoSent[k] ?? -1)) < 0.003) return;
      this.autoSent[k] = v;
      this.sink.auto?.(lane.ti, lane, v, this.tickTime(tick));
    });
  }

  // The chord track at `tick` (in a recent bar): { chord, bar, slot, text } (chord null = no chord
  // there), or null without one. It counts bars from where playback started (loop mode) or from the
  // top of the song (song mode), across sections.
  chordFor(song, tick) {
    const text = song.chords, b = this.bars?.findLast(x => x.tick <= tick);
    if (!text || !b) return null;
    const n = b.n + Math.floor((tick - b.tick) / b.len), frac = ((tick - b.tick) % b.len) / b.len, at = chordAt(text, n, frac);
    // The chord the parts were written over there (song `written`), for 'keep' tracks.
    const from = song.written ? chordAt(song.written, n, frac)?.chord ?? null : null;
    return at && { ...at, text, from };
  }

  step(song, ti, ts) {
    const track = song.tracks[ti];
    const pat = track.patterns[ts.pattern];
    const rate = RATES[track.rate];
    if (ts.pos >= pat.length) ts.pos = 0;
    if (ts.pos === 0) ts.loopStart = ts.next;
    ts.count = (ts.count ?? -1) + 1;
    // Steps are `rate` long, or the pattern's `beats` shared out evenly (rounded to whole ticks
    // from the start of the pass, so a pass always lasts exactly its beats).
    const span = spanOf(pat, rate), stepMs = span / pat.length * this.tickMs;
    const grid = this.tickTime(ts.next);
    let at = grid;
    // Swing delays every second step: 50% is straight, 66% a triplet feel, 75% dotted.
    if (!pat.beats && !pat.loops && SWUNG_RATES.has(track.rate) && Math.floor(ts.next / rate) % 2 === 1) at += (song.swing / 100 - 0.5) * 2 * stepMs;

    // Following the chord track (chords.js): note-pool tracks play the chord, others move or fit to it.
    // A cropped box: heard only inside it (the pattern still runs, so it stays in place), and notes
    // end at its end.
    const c = ts.clip, rel = c ? ts.next - c.at : 0, hush = (!!c && (rel < c.from || rel >= c.to)) || this.inTrial(ti, ts.next);
    const endMs = c ? this.tickTime(c.at + c.to) : Infinity;
    const ch = track.follow && !ts.silent ? this.chordFor(song, ts.next) : null, chord = ch?.chord;
    let played = [];
    for (const g of ts.silent || hush ? [] : stepGroups(pat, ts.pos, ts.count)) {
      const s = g.s;
      // A step with a chance below 100% plays only that often.
      if (s.prob && this.rng() * 100 >= s.prob) continue;
      let notes = g.notes;
      if (track.mode === 'pool') {
        const list = poolOrder(chord ? chordPool(chord, this.pool(ti)) : this.pool(ti), track.pool.order);
        if (!list.length) notes = [];
        else if (track.pool.order === 'random') notes = [list[Math.floor(this.rng() * list.length)]];
        else { ts.poolIdx = (ts.poolIdx + 1) % list.length; notes = [list[ts.poolIdx]]; }
      }
      // Notes keep their own velocity and feel (from the written note) wherever they move to.
      const to = pat.asPlayed ? null : followNotes(song, track, notes, ch);
      played = played.concat(to ? notes.map(n => to.get(n)) : notes);
      if (audible(song, ti)) {
        // End a hair early so a note at 100% gate is off before the next one on the same key.
        const rat = s.rat || 1;
        // The track's feel moves each note a little and varies how hard it's played.
        // Its timing offset (a fraction of a step, per note or for the step) comes on top of swing.
        const feel = track.feel, play = (n, t, dur) => {
          const f = feelNote(feel, n, velOf(s, n), this.rng), off = offOf(s, n);
          if (off) t = Math.max(this.startMs, t + off * stepMs);
          this.sink.note?.(ti, to ? to.get(n) : n, f.vel, t + f.dt, Math.max(5, Math.min(dur, endMs - t - f.dt - 2)), grid);
        };
        if (rat === 1) {
          for (const n of notes) play(n, at, Math.max(5, noteSteps(s, pat.length, n) * stepMs - 2));
        } else {
          // A ratchet repeats the note evenly across its length; gate applies to each repeat.
          const each = Math.max(1, Math.min(s.len, pat.length - s.i)) * stepMs / rat;
          const dur = Math.max(5, each * s.gate / 100 - 2);
          for (let r = 0; r < rat; r++) for (const n of notes) play(n, at + r * each, dur);
        }
      }
    }
    if (pat.cc && !ts.silent && !hush && audible(song, ti)) this.lanes(ti, ts, pat, at, stepMs);
    this.sink.step?.(ti, ts.pos, ts.pattern, at, ts.silent || hush, played);
    const k = ts.pos + 1;
    ts.pos = k % pat.length;
    ts.next = Math.max(ts.next + 1, ts.loopStart + Math.round(k * span / pat.length));
  }

  // Controller lanes: a value at each step that sets one; gliding lanes also send four in-between
  // values per step (only when the value changes).
  lanes(ti, ts, pat, at, stepMs) {
    ts.sent ||= {};
    for (const lane of pat.cc) {
      const subs = lane.glide ? 4 : 1;
      for (let k = 0; k < subs; k++) {
        const v = laneValue(lane, ts.pos + k / subs, pat.length);
        if (v === null || (lane.glide && ts.sent[lane.cc] === v)) continue;
        ts.sent[lane.cc] = v;
        this.sink.cc?.(ti, lane.cc, v, at + k * stepMs / subs);
      }
    }
  }
}
