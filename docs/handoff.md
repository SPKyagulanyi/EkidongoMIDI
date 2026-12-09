# Handoff: where the B/C/D roadmap stands (2026-12-08)

Plan and progress: `docs/roadmap-b-c-d.md` (the "Progress" section is kept up to date).
All of this round is committed (see `git log`). Commit or push only when the user asks. Commit or push only when the user asks.

## Done

| Item | What | Where |
|---|---|---|
| Step 0 | main.ts / lib.rs split into one-job modules | `apps/desktop/src/*/`, `src-tauri/src/*.rs` |
| B1 | Lyrics/chord sheets (ChordPro), chord follow, sheet strip | `packages/engine/src/song/`, `apps/desktop/src/sheet/` |
| B5 | Stage view, also in a second window | `apps/desktop/src/stage/`, `stage.html`, `src-tauri/src/stage_window.rs` |
| B2 | Right-hand harmony (11 types, H key, registrations) | `engine/src/play/harmony*.ts`, `desktop/src/harmony/` |
| B3 | Takes: ● Rec, play back, Save MIDI / Save audio | `engine/src/record/`, `desktop/src/recording/`, `src-tauri/src/recordings.rs` |
| B3 audio | Records the piano's own USB audio with the take (cpal 0.17, WASAPI) | `src-tauri/src/audio_capture.rs`, `desktop/src/recording/piano-audio.ts` |
| fix | Stopping take playback flushes the queue and silences (no ringing) | `desktop/src/recording/playback.ts` |
| D3 | Newly plugged-in keyboard: connect / ask in a banner / switch (setting) | `src-tauri/src/ports.rs`, `desktop/src/connection/new-keyboard*.ts` |
| C6 | Controller lights: learned pads/buttons lit (on = playing, blink = queued), off switch in Settings | `desktop/src/controls/lights*.ts`, `src-tauri/src/controller.rs` |
| C5 | Phone remote: LAN page with QR + PIN, sections, registrations, songs | `src-tauri/src/remote/`, `desktop/src/remote/` |
| C2 | Audio loops (percussion WAVs) in styles, sliced so they follow tempo | `engine/src/audio/`, `engine/src/play/loop-events.ts`, `desktop/src/loops/`, `desktop/src/styles/recorder/audio-loop.ts`, `src-tauri/src/loops.rs` |
| C3 | Plugin instruments (CLAP and VST3), in a separate host program; tried with Surge XT | `src-tauri/src/bin/ekidongo-plugin-host/`, `src-tauri/src/plugins.rs`, `desktop/src/plugins/` |
| C1 | Chord chart → backing track, ▶ Play chart, Save backing as MIDI | `engine/src/song/chart.ts`, `engine/src/play/song-driver.ts`, `engine/src/record/song-take.ts`, `desktop/src/song-player/` |

Skipped at the user's request: B4 (Luganda/Swahili interface), for later.

Checks at the end of the session (8 Dec, after C2): 351 TypeScript tests and the Rust tests pass; typecheck, lint and
clippy are clean. Checked on the FP-30X: take audio (44.1 kHz, peak -2.4 dBFS), stop silences within
0.25 s, chart chords land on the written beats. D3 was then checked by the user with the real
piano unplugged and plugged back in (8 Dec).

## Next, in order

1. **Piano controls** (9 Dec): Settings › Piano sets the piano's own Ambience, Brilliance and Key Touch through Roland SysEx (`src-tauri/src/roland.rs` messages, `piano.rs` reads and writes; `src/piano/panel.ts`). The panel shows only when the piano answers. Writes need the "app connected" message first (sent before each write). Checked on the FP-30X: each control reads back, Ambience audibly changes the tail.
1. **C4** style imports: Korg Pa done and played on the piano (8 Dec). Roland (.STL) done (9 Dec): 21 styles from the Roland Piano App on the user's phone, kept in `private-test-styles/roland-piano-app/` (git-ignored), all import; Bossa Nova played on the FP-30X. Yamaha SFF GE and Ketron wait for files from the user: none publish free files the app can fetch (Ketron sells USB packs only; Yamaha's site refuses automated downloads). C3: VST3 host messages built and checked with Steinberg's mda instruments (8 Dec; `mda-vst3.vst3` installed in the user's VST3 folder). (Installer checked 8 Dec: the release setup.exe installs `ekidongo-plugin-host.exe` next to the app and the uninstaller removes it; the release host starts and scans Surge XT.)
2. Checks that need hardware: C6 with a real pad controller, C5 from a real phone (Windows Firewall asks the first time), C2 by ear on the piano (does the loop land with the MIDI drums?).
3. D1, D2, D4 need the user (piano sessions, a signing certificate purchase, real footswitch).

## Clean-ups done (7 Dec 2026)

- `apps/desktop/src/mixer.ts` (526) split into `mixer/control.ts`, `mixer/labels.ts`, `mixer/mixer.ts`.
- `apps/desktop/src/recorder.ts` (402) moved to `styles/recorder/recorder.ts`, with the timed recording
  pass in `styles/recorder/pass.ts`.
- `packages/engine/src/play/engine.ts` down to 398 lines: fades in `fade.ts`, voice setup, voice changes and
  Reset sound in `voice-setup.ts`.
- `docs/benchmark-arrangers.md` updated to match the app; B4 marked postponed in the roadmap.

8 Dec: `player.ts` down to 348 (sounding-note bookkeeping in `play/sounding.ts`) and `engine.ts` to 389
(right hand, layer, pedals and harmony in `play/right-hand.ts`). New engine features should still go in
their own files.

## Working notes

- DevTools `import('/src/…')` can return a second copy of a module: import the `?t=` URL listed in `performance.getEntriesByType('resource')` to reach the app's own (needed for `loops/host.ts`).
- Phone remote by hand: `curl -H "X-Pin: <pin>" http://<lan-ip>:8765/state` shows what the phone sees; POST `/action` with `{"action":"mainB"}` presses a button.
- Run the dev app with DevTools: in `apps/desktop`,
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9240" pnpm tauri dev`.
  In dev builds `window.__ekidongo` gives `engine()`, `status()`, `now()` and more.
- Record the piano's sound for checks: ffmpeg dshow `audio=Line (2- Roland Digital Piano)`, always with
  `-t`, never kill ffmpeg.
- Surge XT 1.3.4 (portable, GPL) is installed in `%LOCALAPPDATA%\Programs\Common\CLAP\Surge Synth Team\` for C3 tests (its VST3 is linked into `%LOCALAPPDATA%\Programs\Common\VST3` by a junction). The host answers `{"cmd":"meter"}` with the peak level and how many events came late: use it to check plugin sound without ears.
- cpal must stay on 0.17 (0.18 clashes with midir's alsa-sys).
- In this Windows shell, backslashes in heredocs and inline Python get mangled: use the Edit tool for
  strings with backslashes.
- The app log is `%LOCALAPPDATA%\com.ekidongomidi.desktop\logs\ekidongo.log`; takes and their WAVs are in
  `%APPDATA%\com.ekidongomidi.desktop\recordings`.
- The user's take "AFRIC" (`take-20261207-231031`) has piano audio; the earlier one does not.
