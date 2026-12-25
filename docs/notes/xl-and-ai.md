# The microKORG XL and the AI providers

Detailed notes, moved out of CLAUDE.md on 2026-11-30 so it stays short. Read the section for the area you're working in; add what you learn here (CLAUDE.md keeps only rules that apply everywhere).

## AI Designer and AI providers

`ai_providers.py` runs every AI request; `serve.py` builds it (instructions file, prompt, answer schema) and saves the result. Settings live in `data/settings.local.json` (gitignored, mode 600; keys never returned to the page). Providers:
- **claude-code**: `claude -p` with `--system-prompt-file`, `--setting-sources ""`, `--json-schema`; sound design gets read-only tools (Read, Grep, Glob, WebSearch, WebFetch) in `ai/`, patterns get `--tools "" --no-session-persistence` in `ai/patterns/`.
- **anthropic**: official SDK, manual tool loop (progress events, `pause_turn`), `output_config.format` json_schema (via `api_schema()`: closed objects, constraints stripped and re-checked by `check()`), adaptive thinking + effort on 4.6+ models, `web_search` server tool, server-side `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) on Opus 5.5 / Opus 5 / Sonnet 5.5 / Fable 5.1, cached system prompt. Default model `claude-opus-5-5`. Only tested up to authentication (no key on this Mac).
- **openai**: official SDK against any OpenAI-compatible base URL (OpenAI, Gemini, OpenRouter, Ollama, LM Studio, custom). Tool calls first, then the answer; `response_format` json_schema → json_object → plain fallback; answers parsed from text (fences, `<think>`) and re-asked up to twice if they don't fit. No web search.
- Sound design for API providers uses our own tools `search_presets` / `get_preset` over `ai/preset-index.md` and `ai/presets.jsonl`, and a list-of-pairs `changes` schema (`API_DESIGN_ITEM`) converted back to `{key: value}`.
- **Ollama facts (this Mac, 16 GB):** the OpenAI-compatible endpoint ignores `num_ctx`, and Ollama loads models with a 4096 context by default, which is too small (design prompt ≈ 9k tokens; thinking models spend 1-2k tokens reasoning). `_ollama_context()` reads `/api/ps` after the first reply and returns an explanation instead of a cut-off answer; `finish_reason == 'length'` is reported too. qwen3.6 (36B, 23 GB) swaps and times out; gemma4:12b fits but takes minutes.

- **Designs are saved in `ai-designs/`** (tracked), one JSON per request: `{time, request, mode, variations, current, session_id, status: running|done|error, error, results: [{base, name, changes, summary, hidden}]}`. The file is written when the request starts and updated with the answer; if the page disconnects, `_stream_claude` keeps reading so the result is still saved. `/api/designs` lists these (one entry per variation, key `"<file>|<index>"`); ✕ sets `hidden` in the file.
- **Old designs** were made before `ai-designs/` existed and only lived in Claude Code's session transcripts (`~/.claude/projects/-Users-jud-projects-microkorgxl-ai/`, cleaned up after ~30 days). `import_session_designs()` copied them in once (marker: `ai-designs/.imported`). Don't rely on session files for anything else.
- **Modifying a sound** resumes its Claude session (`--resume <session_id>`) on Claude Code. Other providers get the conversation's earlier requests as text (`conversation_so_far()`, from ai-designs/ files with the same `session_id`; API conversations get ids `conv-<first file stem>`). The page always sends the current settings too.
- **`--bare` can't be used:** it ignores the user's OAuth login.

## Hardware facts (verified on the user's synth, Oct 2026)

- **Firmware and channel:** firmware 1.04, global MIDI channel **2**.
- **Ports:** Chrome shows four. **KBD/KNOB** (in) and **SOUND** (out) are the synth. **MIDI IN/OUT** are pass-throughs to the 5-pin sockets. `findSynth()` probes every output and listens on every input.
- **Port names vary:** they've shown up short (`KBD/KNOB`) and full (`microKORG XL KBD/KNOB`, the user's Chrome in Oct 2026). Match on the suffix (`portLabel`, `looksLikeSynth*`). The simulator uses short names, so a port name saved while testing `?sim` won't match the real port: the sequencer falls back to a connected one.
- **USB is MIDI only:** no audio over USB. Recording the synth would need its outputs cabled into the user's Focusrite 2i2.
- **Chrome quirk:** with an update pending, Chrome passed notes through but silently dropped incoming SysEx. Relaunching Chrome fixed it. To check what the synth really sends, a CoreMIDI listener (Swift, built with `swiftc`) works alongside Chrome.
- **Confirmed working on hardware:** device inquiry, Korg search device, current-program dump (both requesting one and sending one into the edit buffer).
- **Listening (Oct 2026):** the XL's audio goes into Scarlett 2i2 **input 2**. `uv run tools/listen.py note [--patch '<AI-format JSON>']` sends a patch (init + changes, built by `tools/xlpatch.mjs`), plays a note on the SOUND port, records, and prints level, pitch (±0.01 c on steady tones), attack, release and brightness, plus a .wav and spectrogram .png in `recordings/` (gitignored). Needs the sandbox disabled (uv, MIDI, audio).
- **Calibration:** `caffeinate -i uv run tools/calibrate.py [tests]` measures amp EG times, cutoff in Hz, EG1 Int, OSC2 Tune and pitch-patch cents, and Analog Tune spread (resumable; results in `recordings/calibration.json`, copied to `docs/xl-measurements.json` and summarised in the AI prompt's "Measured units"). Use `caffeinate`: the Mac sleeping mid-run made the XL drop off USB (it needed replugging). The script stops if the synth goes silent.
- **More measured facts:** EG1 Int adds about 2 cutoff steps per unit in the cutoff knob's own units, not octaves (so the same amount opens fewer octaves from a low cutoff). Key Track +1.00 = full tracking centred on C4. Vibrato = mod wheel × LFO2 (100 = ±98 c at full wheel). The filter doesn't self-oscillate without input (and only faintly with a little noise).
- **Measured so far:** the program's Octave setting does not shift notes arriving over MIDI (Transpose does). The synth plays about +0.3 cents sharp. Record with the XL plugged **directly** into the Scarlett: through the user's mixer the level crept up over ~0.3 s after each note, the tone dulled and drifted, and levels were ~20 dB lower. Direct, the init saw at amp level 127 is steady (brightness ±0.1%) with about 63 dB above the noise floor.
- **Not yet confirmed on hardware:**
  - Parameter Change byte order and value encoding. The spec contradicts itself; `calibrate()` infers the encoding from knob messages.
  - Write to slot.

## Quirks found in Korg's data and spec

- **Program size:** the spec says 342 bytes, but its tables add up to 346. The editor sends back whatever length it received.
- **Split point:** byte 14 is undocumented but holds the split key, e.g. SYN DRUM = 61 (C#4). Timbre 1 plays below it, Timbre 2 at and above. It has no Parameter Change ID, so changes always go out as a whole program.
- **Chorus "LFO Spread":** factory presets often store 146, outside the documented 64±18. Values are displayed clamped, and raw bytes are only rewritten when the user or AI changes that setting.
- **Repeated table values:** the Time Ratio table repeats 100% five times, so tests compare meaning, not bytes.
- **Garbled spec tables:** T06-8 and T02-1 are garbled in the spec; the clean versions are in `params.js`.
- **PCM/DWGS wave names** are in the owner's manual, not the MIDI spec. They're shown by number for now.
