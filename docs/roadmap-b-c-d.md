# Roadmap: performance features, bigger projects, release (December 2026)

This plans the remaining items after Category A. Each feature is compared with what top-tier arrangers do
(Yamaha Genos2 / PSR-SX, Korg Pa5X, Ketron EVENT, and the software arrangers in
[benchmark-arrangers.md](benchmark-arrangers.md)). It says what we build, how it fits the code, and how we check
it.

## Standing rule: no god-files

Every file has one job. When a file passes about 300–400 lines or picks up a second job, split it before adding
more. New features get their own module (and folder when they have several parts) and are wired in through a thin
composition root. The engine package stays free of DOM and Tauri code, so everything musical is unit-tested.

## Progress (2026-12-08)

- Step 0 done: main.ts and lib.rs split into one-job modules.
- B1 and B5 done: song sheets (ChordPro or plain chords-over-words, transpose, chord follow), the strip, the stage view in the main window and in its own window.
- B2 done: 8 chord harmony types and 3 rhythm types (echo, tremolo, trill), level, H key, pedal action, saved in registrations (Freeze still recalls it). engine.ts split into engine-types, mix-state, manual-bass, harmony and harmony-voice (652 to 421 lines).
- B3 done: ● Rec (R, pedal action) records what is sent to the sound plus the Rust pass-through (mirrored in record/thru-mirror.ts); takes saved in the app data recordings folder; play back, rename, delete; Save MIDI (type 1, tempo map, named tracks) and Save audio (WAV rendered offline with the built-in SoundFont in a worker). The header's style recorder button is now labelled "Record a part".
- B3 audio: ● Rec also records the piano's USB audio (audio_capture.rs, cpal/WASAPI, 16-bit WAV beside the take). Save audio copies it; older takes are played through the piano and recorded; the SoundFont render is only the fallback. Checked on the FP-30X: 44.1 kHz stereo, peak -2.4 dBFS, no clipping.
- Stopping a take's playback now drops queued notes and silences every channel (it rang on before); measured: silent within 0.25 s.
- B4 (Luganda/Swahili) skipped for now, at the player's request.
- C1 done: a sheet's bar lines ("| G . . . | C . D . |", "%", "x2") plus {intro}, {main:B}, {fill}, {break}, {ending} are a chord chart (song/chart.ts). The engine's song player (play/song-driver.ts) hooks the style player's bar line: chord changes are cued at their exact beats, sections requested a bar ahead; the chart's chords replace the left hand's; it stops at the chart's end (a style without an ending plays the chart out). "▶ Play chart" on the sheet strip (and the 'chart' pedal action); "Save backing as MIDI…" in the sheet editor renders it offline (record/song-take.ts). Fades moved to play/fade.ts and voice setup to play/voice-setup.ts to keep engine.ts small. Checked on the FP-30X: chords change on the written beats, stops after the last bar.
- Clean-ups (7 Dec 2026): mixer.ts split into `mixer/` (control widget, labels, mixer); the style recorder moved to `styles/recorder/` with its timed pass in `pass.ts`; engine.ts down to 398 lines (voice changes and Reset sound in `play/voice-setup.ts`). docs/benchmark-arrangers.md brought up to date.
- D3 done: Rust reports newly plugged-in MIDI devices; with nothing connected the app connects; otherwise it asks in a banner (Settings › Devices: Ask / Switch by itself while the band is stopped / Do nothing). Checked with a simulated plug-in, then by the user with the real piano unplugged and plugged back in (8 Dec 2026).
- C6 done (8 Dec 2026): opening the pedals / controller device also opens its own output when it has one (same name, or the MIDIIN/MIDIOUT, In/Out pairs; controller.rs). About 20 times a second the learned pads and buttons are lit: a pad with its note, a button with its CC (127 on, 0 off); on = playing or switched on, blinking = queued for the bar line (Start blinks while Sync Start waits). Only changes are sent; the keyboard's own controls and program changes get no light. Settings › Devices has a checkbox to turn the lights off. Model in `controls/lights-model.ts` (tested), timer in `controls/lights.ts`. Not yet checked with a real pad controller.
- C5 done (8 Dec 2026): Settings › Phone remote (off until turned on; remembered). A small web server in Rust (`src-tauri/src/remote/`, std only, port 8765 or any free one) serves one phone page (`remote/phone.html`, built into the app): now playing, chord, beats, Start/Stop, Sync Start, ACMP, Main A–D, Intro, Fill, Break, Ending, Fade, Tap tempo, Reset sound, the 8 registrations and Previous/Next song, lit like the controller lights. The QR code carries the address and the 4-digit PIN (kept until New PIN); the PIN goes in an X-Pin header, so other websites on the phone cannot send actions, and 5 wrong PINs lock everyone out for 30 s. The window sends the state about 7 times a second (`remote/state.ts`, tested) and runs the phone's actions like pedal presses. Checked over the LAN from this computer (page, wrong PIN refused, Start, Main B queued and blinking, Stop) and the page at 360 px; not yet from a real phone.
- C2 done (8 Dec 2026): audio loops in styles, for percussion (real drums, ngoma, shakers). A style may have `audioParts` (a WAV kept in `styles/audio/`, named by its content); in the phrases their notes are slice numbers, so fills, breaks, sections, mute, tempo and fades work as for MIDI parts (engine `audio/onsets.ts` finds the hits, `audio/loop.ts` builds the phrases, `play/loop-events.ts` makes the cues; events carry no MIDI and `midiOnly` keeps them out of takes and MIDI). Slices instead of a time-stretcher: every hit keeps its attack at any tempo, which suits percussion; tonal loops are not supported. The window's loop player (`desktop/src/loops/`) plays them on its own audio context through Windows' speaker (the piano), starting each one early by the speaker's delay (50 ms here); while a style with a loop is loaded the band works ~70 ms ahead instead of 40 so every slice can start on time (measured: none late, within ±3 ms of the loop's own spacing). Settings › Built-in sound › Audio loop timing fine-tunes it. Added from Record a part › 4. Audio loop (choose a WAV, bars guessed, sections ticked). Not yet heard on the piano by the player: the piano's USB line does not carry what the computer plays, and the laptop microphone gates music, so the acoustic alignment needs a listen.
- C3 built (8 Dec 2026, CLAP; VST3 added the same day, see below): Settings › Plugin instruments. Find plugins scans the CLAP folders (`%COMMONPROGRAMFILES%\CLAP`, `%LOCALAPPDATA%\Programs\Common\CLAP`, `CLAP_PATH`); any part of the loaded style can then play through an instrument instead of the keyboard's sound, chosen per style. Plugins run in a second program, `ekidongo-plugin-host` (`src-tauri/src/bin/ekidongo-plugin-host/`: hand-written CLAP ABI in `clap.rs` with layout tests, `plugin.rs` loading and the plugin's own window, `processor.rs` the audio thread, `audio.rs` the cpal stream on Windows' speaker, `protocol.rs` JSON lines on stdin/stdout), so a crashing plugin stops only that program: the window then puts the parts back on the keyboard and offers Start plugins again. The app side is `src-tauri/src/plugins.rs` (start, send, events stamped with the Rust clock) and `desktop/src/plugins/` (`routing.ts` splits a part's channel off, dropping its bank/program changes, tested; `host.ts` instances; `panel.ts` the settings). Events are placed on their exact sample, allowing for the speaker's delay reported by the stream. Each plugin's sound is kept with the part (CLAP state, saved when its window closes and every 10 s while open). Checked with Surge XT 1.3.4 in the dev app: scan, load (about 5 s), bass of AFRIC played by Surge (peak about -12 dBFS) while the band played, no note late during play, silent after Stop, state saved and restored, host stopped and restarted, choice remembered across an app restart. Not yet checked: clicking inside the plugin's window (synthetic clicks did not reach Surge before the host was made DPI-aware; untested since), listening on the piano, the installer packing the host (`[[bin]]` in Cargo.toml, unverified until a release build), VST3.
- C3 VST3 (8 Dec 2026): the plugin host also plays VST3 instruments (`.vst3` bundles or files in `%COMMONPROGRAMFILES%\VST3` and `%LOCALAPPDATA%\Programs\Common\VST3`). Both formats sit behind one shape (`instrument.rs`: a plugin file, an instance for the main thread, a voice for the audio thread); the VST3 side is `vst3/` using the `vst3` crate's bindings (MIT/Apache): `objects.rs` the host's COM objects (host, edit handler, window frame, byte stream, event and parameter lists, made before playing so the audio thread never allocates for them), `instance.rs` component + controller (connected when separate, window via IPlugView, sound saved as component and controller state together), `voice.rs` MIDI to VST3 (notes as note events; controllers, aftertouch and pitch bend through the plugin's own MIDI mapping; All Notes Off ends the notes it knows are sounding; edits made in the window reach the audio side). The settings list says CLAP or VST3 after each instrument, since many come in both. Checked with Surge XT's VST3: scan, load (0.4 s), notes and All Notes Off, state saved and restored, and AFRIC's bass on it in the app (no note late during play, silent after Stop). For the test, Surge's VST3 bundle is linked (a folder junction) into `%LOCALAPPDATA%\Programs\Common\VST3`. Host messages (8 Dec): the host makes messages and attribute lists when a plugin asks (`vst3/message.rs`), so plugins built on Steinberg's toolkit can talk between their two halves; checked with Steinberg's mda instruments (built from the MIT VST3 SDK, installed in `%LOCALAPPDATA%\Programs\Common\VST3\mda-vst3.vst3`): mda Piano loads, sends its "activated" message (the host's `meter` reply now counts messages made) and plays. Not yet: the plugin window checked by hand. Installer (8 Dec): the release NSIS setup carries `ekidongo-plugin-host.exe`, installs it next to the app (where `plugins.rs` looks for it) and removes it on uninstall; the release host starts and scans.
- C4 Korg (8 Dec 2026): Korg Pa style banks (`USERnn.STY`, `BANKnn.STY`, inside `.SET` folders) import into "Korg (yours)", every style in the bank at once; the existing import buttons tell Yamaha and Korg files apart by their content. Roland publishes no free style files (support pages have only manuals, updates and a converter; STL packs are paid), so Roland waits for files from the user. Reader in `packages/engine/src/import/korg/`: `oc31.ts` Korg's compression (layout first published by KORG-Tools, GPL-3.0; our own code), `chunks.ts` the bank's chunk tree, `events.ts` Korg's track events, `style.ts` elements, chord variations and which tracks each plays when, `convert.ts` our style (Variation 1-4 → Main A-D, Intro 1-3, Fill 1-4, Break, Ending 1-3; tempo from the style settings; sounds by program number; ranges as note ranges; each track brought from its recording chord onto one source chord). Left out, with a warning: chord variations for non-major chord types, Guitar Mode tracks, encrypted styles; Percussion joins the Drum kit. Older banks (Pa800/Pa2X era) import at 120 BPM (their tempo field is not known). Checked with Korg's free Bonusware Styles vol. 41 (14 styles, Pa4X) and vol. 14 (26 styles, Pa800): all valid, about 0.35 s per bank; vol. 41 imported in the app. Not yet: played and judged by ear on the piano.
- C4 Roland (9 Dec 2026): Roland arranger styles (`.STL`) import into "Roland (yours)", one style per file; the import buttons tell them apart by their header. Layout from Peter Jazz's AK47m notes, std66's RolandStyleReader (GPL-3.0) and imzzdenis's sra (AGPL-3.0), checked against real files; our own code in `packages/engine/src/import/roland/`: `stl.ts` the file (header, 384-slot tables, 6-byte records at 120 ticks per quarter, continued notes), `convert.ts` our style (Basic/Advanced x Original/Variation → Main A-D with Fill A-D; Basic and Advanced intros and endings → Intro/Ending 1-2; programs and pan/expression/reverb/chorus from each track's start). Left out, with a warning: the minor and 7th recordings (the major one is re-pitched), pitch bends, the second container's extra intros, fills and endings. Checked with the 21 styles inside Roland's Piano App (from the user's phone): all valid and imported in the app; Bossa Nova played on the FP-30X over C and Am (Am gives A-C-E, checked from the engine's notes). `tools/try-roland-import.ts <folder>` reports a folder of `.STL` files.

## Step 0: split the desktop app (before any new feature)

`apps/desktop/src/main.ts` is 1,739 lines and does about twenty jobs; `src-tauri/src/lib.rs` is 1,046 lines.
New features would make both worse, so they are split first, with no change in behaviour.

**Desktop (TypeScript).** `main.ts` becomes a composition root of under 100 lines. Shared state lives in one small
`app.ts` (engine, styles, library, sound, connection), and each feature is a module with an `init…()` function
that wires its own buttons. No module touches the DOM at import time, so the order is explicit in `main.ts`.

```
src/
  main.ts                 composition root: init in order, start-up
  app.ts                  shared state + status()/command()
  ui/dom.ts               $, el
  ui/pages.ts             page switching
  storage.ts              typed localStorage read/write
  connection/devices.ts   port lists
  connection/connect.ts   connect queue, connectNow
  connection/health.ts    dropout → reconnect → stuck
  connection/recovery.ts  restart app / MIDI service, resume the band
  connection/controller.ts pedals / controller device
  sound/builtin.ts        start/stop/reload, watchdog, EQ storage
  sound/panel.ts          SoundFont download / choose / test
  styles/catalog.ts       styles list, usable(), user styles, selectStyle
  styles/import.ts        Yamaha import
  styles/library-panel.ts Your styles (remove/refresh)
  styles/browser.ts       style browser
  styles/volume.ts        per-style volume
  perform/transport.ts    start/stop, sections, fade, reset
  perform/tempo.ts        tempo field, tap tempo, tempo lock
  perform/chord-pad.ts    chord pad
  perform/view.ts         the per-frame render
  perform/shortcuts.ts    computer keyboard shortcuts
  settings/options.ts     playing options + saved settings
  settings/setups.ts      export/import setups
  settings/updates.ts     update check
  voices/page.ts          voice browser
  registrations/panel.ts  bank of 8
  setlists/page.ts        set-list editor
  controls/panel.ts       MIDI learn panel + action runner
```

**Rust.** `lib.rs` keeps `run()` and the command list; MIDI ports/connection, the controller input, recovery,
files/styles and the SoundFont download move into `midi.rs`, `controller.rs`, `recovery.rs`, `files.rs` and
`soundfont.rs`.

**Check:** typecheck, lint, all tests, and a run of the dev app (connect, play, style change, set list).

## B. Performance features

### B1. Lyrics and chord sheet per set-list song

| | What it does |
|---|---|
| Korg Pa5X | SongBook entry links a TXT file; lyrics and chords on the screen or an HDMI monitor; chords shown above the lyrics |
| Yamaha Genos2 | Lyrics from MIDI files; Text Viewer for TXT files; shown on an external monitor |
| vArranger / OMB | Chord-and-lyric songs, PDF/JPG scores, second screen |

**We build:** a sheet per set-list entry written in **ChordPro** (the open standard: `[G]Amazing [C]grace`,
`{title:}`, `{key:}`, `{tempo:}`, `{start_of_chorus}`, `{comment:}`). Players paste or type it, or load a
`.cho/.pro/.chopro/.txt` file. Plain "chords over lyrics" text (the common web format) is converted to ChordPro
when loaded.

Beyond the hardware: **chord follow.** The sheet highlights the line you are on and moves on when you play the next
chord written in the sheet, so it scrolls by itself without a pedal. A pedal action (Next/Previous sheet line)
and the arrow buttons still move it by hand. Transpose shows the chords in another key.

**Code:** `packages/engine/src/song/chordpro.ts` (parse, convert, transpose; pure and tested),
`packages/engine/src/song/follow.ts` (chord follower; tested), `apps/desktop/src/sheet/` (panel + editor).
`SetlistEntry` gets an optional `sheet` field, so old setups still load.

### B2. Right-hand harmony

| | Types |
|---|---|
| Yamaha (Keyboard Harmony) | Duet, Trio, Full Chord, Block, Country, Octave, 1+5, Strings, Hymn, Echo, Tremolo, Trill |
| Korg Pa (Ensemble) | Duet, Close, Open, Block, Big Block, Octave, Brass, Reed, Echo, Repeat, Trill |
| vArranger / OMB | fixed scale or automatic (follows the chord) |

**We build:** `packages/engine/src/play/harmony.ts`, a pure function: melody note + current chord + type → extra
notes. Types: **Duet, Trio, Block, Close (4-way), Open, Country, Octave, 1+5, Hymn**, plus the timed types
**Echo, Tremolo, Trill** at 1/8 or 1/16 (synced to the tempo). Harmony follows the chord from the left hand;
with no chord it stays silent (as on Yamaha). Note-offs always turn off exactly the notes that were turned on,
even if the chord changed in between. A harmony level (velocity scale) and an on/off button on the perform screen,
saved in registrations.

**Code:** the voicing rules live in `harmony.ts`; the bookkeeping of sounding notes in `play/harmony-voice.ts`;
the engine only calls it from its right-hand path.

### B3. Performance recording

| | |
|---|---|
| Yamaha | Quick MIDI Song Recording (multitrack) + Audio Recorder (WAV) |
| Korg Pa5X | Song recording (MIDI) and MP3 recording |
| Stage Arranger / vArranger | REC MIDI, REC WAV / WAV, FLAC, MP3 |

**We build:** one Record button. Everything that is actually played (band, right hand, harmony) is captured with
its time, then:
- **Play back** inside the app (through the same output: piano or built-in sound);
- **Save as MIDI** (Standard MIDI File type 1, one track per channel, tempo map);
- **Save as WAV**, rendered offline through the built-in SoundFont (as software arrangers do; the piano's
  own speakers can't be recorded by the app).

**Code:** capture sits at one point, `bridge.send` plus the right-hand pass-through events Rust reports, in
`apps/desktop/src/recording/capture.ts`; `packages/engine/src/midi/smf-write.ts` writes type-1 files (tested);
`recording/render-wav.ts` renders offline with spessasynth; `recording/panel.ts` is the UI.

### B4. Luganda and Swahili

**We build:** `apps/desktop/src/i18n/` with a catalogue per language (`en.ts`, `lg.ts`, `sw.ts`), a typed `t()`
(missing keys are a type error), `data-i18n` attributes in `index.html`, and a language choice in Settings. Musical
terms (Main A, Fill, ACMP, BPM) stay as on the keyboards, as Stage Arranger does. **The Luganda and Swahili texts
need checking by a native speaker before release**; the files say so at the top.

### B5. Stage view

| | |
|---|---|
| Korg Pa5X | Lyrics/chords/markers full-screen, also on HDMI |
| MainStage | Perform mode with big chord and patch names |
| vArranger / OMB | second screen, enlarged Live window |

**We build:** a full-screen view (key **V** or button) with the chord in very large type, section and what's
queued, beat lamps, tempo, the current song and the next one, and the current sheet lines. High contrast, readable
from a few metres. It can open in a **second window** for a second monitor or projector.

**Code:** `apps/desktop/src/stage/` reading the same status as the perform view.

## C. Bigger projects

| # | Item | Plan | Size |
|---|---|---|---|
| C1 | Chord chart → backing track | A chart in the same ChordPro format with bars (`| G . . . | C . D . |`) plus section marks (`{intro}`, `{main:B}`, `{fill}`, `{ending}`). A **song player** drives the existing engine bar by bar (chords and sections), so it uses every style. Play it, or export as MIDI (reusing B3). Like Band-in-a-Box / vArranger "Song chords". | medium |
| C2 | Audio loops in styles | A style part of kind `audio`: a WAV loop with its tempo and bars. Played with the Web Audio clock, aligned to the bar, stretched with a pitch-keeping stretcher when the tempo differs. Built-in sound path first (the piano path needs the computer speakers). | large |
| C3 | VST hosting | CLAP first (open licence, fits GPL), VST3 second. A Rust audio engine (cpal) hosting plugins in a separate process so a crashing plugin can't stop the band. Each part can pick a plugin. | very large |
| C4 | Korg / Roland / Ketron / SFF3 import | Each format is its own reader in `packages/engine/src/import/`. Start with Yamaha SFF GE (closest to our SFF2 reader), then Korg Pa `.STY` (the best documented of the three). Needs sample files from the user. | large, per format |
| C5 | Phone remote | A small local web server in Rust (LAN only, off by default, shown with a QR code and a PIN). The phone page has Start/Stop, Mains, Fill, Break, Ending, registrations and songs; it sends the same control actions the pedals use. | medium |
| C6 | Controller lights | Send note/CC back to the pedals/controller device for each learned action (on = playing, blink = queued). | small |

## D. Checking and release

| # | Item | Plan |
|---|---|---|
| D1 | Record and review the 12 starter styles | On the piano, with the recording method in memory; loudness and timing report per style. Needs the piano. |
| D2 | Code-signing certificate | A purchase decision for the user (Azure Trusted Signing is the cheapest current option); then `tauri.conf.json` signing settings and the release workflow. |
| D3 | Switch to a newly plugged-in keyboard | When a new MIDI keyboard appears while playing with "No keyboard" or none connected, offer "Use <name>?" on the perform screen (one tap), or switch by itself if the player turns that on. Built on the existing port watcher. |
| D4 | Untested items | Own SoundFont, CLA process, full installer build, real footswitch: each is a checklist in `docs/releasing.md`. |

## Order

1. Step 0 (split), then B5 + B1 (they share the display), B2, B3, B4 (postponed by the user, 7 Dec 2026), D3.
2. C1 and C6 (they reuse B1/B3 and the controls).
3. C5, then C4 (needs sample files), C2, C3.

Every step: tests for the engine logic, typecheck and lint, then a check on the real piano where sound or timing
changes. Commit only when the user says so.
