# Handoff: where the B/C/D roadmap stands (2026-12-09)

Plan and progress: `docs/roadmap-b-c-d.md` (the "Progress" section is kept up to date).
All of this round is committed and pushed (see `git log`; last: `5eb5fd0`, 9 Dec). Commit or push only when the user asks, and ask again for each commit.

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

### 9 Dec 2026

| What | Where |
|---|---|
| CI: Gitleaks scans the whole git history for secrets (`secrets` job, pinned 8.30.1, checksum checked) | `.github/workflows/ci.yml` |
| Phone remote, from a /security-review: wrong PINs counted per phone (5 in 5 min, then that phone waits; only time clears it) | `src-tauri/src/remote/gate.rs` |
| Phone remote: requests naming the server by a host name are refused (421), against DNS rebinding | `src-tauri/src/remote/http.rs` |
| Phone remote: "Phone can't connect?" tips in Settings (same Wi-Fi, firewall, Chrome's nearby-devices permission) | `index.html`, `desktop/src/remote/remote.css` |
| Phone remote: a restart (New PIN) keeps port 8765; the old listener is joined before the new one binds | `src-tauri/src/remote/mod.rs` |
| Connection: a Roland keyboard is asked "are you still there?" every 2 s (Roland alive check); no answer for 8 s = lost, reconnect; keyboards that never answer are left alone | `src-tauri/src/alive.rs`, `connection.rs`, `desktop/src/connection/health.ts` |
| C4 Roland: `.STL` styles import into "Roland (yours)" (details in the roadmap's Progress) | `engine/src/import/roland/`, `tools/try-roland-import.ts` |
| Settings › Piano: Ambience, Brilliance, Key Touch on the piano itself, via Roland SysEx; shown only when the piano answers | `src-tauri/src/roland.rs`, `piano.rs`, `desktop/src/piano/panel.ts` |
| Piano settings on the phone remote (− / + rows) and kept in step: the app greets the piano once per connection ("app connected" + application mode Top), after which the piano reports changes made on its buttons; Settings and the phone follow them | `piano.rs`, `desktop/src/piano/model.ts`, `piano.ts`, `remote/state.ts`, `remote/phone.html` |
| Piano volume (same as its volume buttons) and its metronome (on/off, tempo with "Band's tempo", beat, volume) in Settings › Piano; volume and metronome on/off on the phone. Settings live in one table with read/write addresses and sizes (tempo is 2 bytes) | `src-tauri/src/piano_setting.rs`, `desktop/src/piano/` |
| Headphones: while headphones are plugged into the piano (its speakers off), a note on the main page and on the phone says so. Read only (01 00 01 10); the backend refuses writes. Checked by the user plugging headphones in and out | `piano_setting.rs`, `desktop/src/piano/headphones.ts` |

Checked on 9 Dec: the remote's lockout and host check from the user's Pixel 7 Pro over Wi-Fi (via adb);
the alive check against the FP-30X (it answers); all 21 Roland styles import, Bossa Nova played on the
FP-30X over C and A minor; each piano setting writes and reads back, and Ambience 10 audibly lengthens a
note's tail. 367 TypeScript tests and 46 Rust tests pass; typecheck, lint, clippy clean; CI green on every push.

Found on the user's phone: Roland's Piano App (`jp.co.roland.RolandPianoApp`) holds the FP-30X SysEx
address map (`assets/html/js/common/services/midiConnector.js`) and the 21 STL styles. The FP-30X
answers reads at once but ignores writes until it gets DT1 01 00 03 06 = 1 ("an app is connected"), and reports its own changes only after application mode DT1 01 00 03 00 = 00 01. Volume 01 00 02 13 (0-100) is the piano's own volume, separate from the GM master volume the mixer sends. Metronome: read 01 00 01 0F, switched at 01 00 03 1A; tempo read 01 00 01 08, written 01 00 03 09 (2 bytes). The metronome is not in the piano's USB audio, so it can't be recorded; the user confirmed by ear (9 Dec) that it sounds and that the beat list (0/4-6/4) is right.
Address map model 00 00 00 28; addresses worth trying later: keyboard mode 01 00 02 00 (leave alone:
the user likes the layered sound), master volume 01 00 02 13, metronome 01 00 02 1F-23.

Skipped at the user's request: B4 (Luganda/Swahili interface), for later.

Checks at the end of the session (8 Dec, after C2): 351 TypeScript tests and the Rust tests pass; typecheck, lint and
clippy are clean. Checked on the FP-30X: take audio (44.1 kHz, peak -2.4 dBFS), stop silences within
0.25 s, chart chords land on the written beats. D3 was then checked by the user with the real
piano unplugged and plugged back in (8 Dec).

## Next, in order

1. **C4** style imports: Korg Pa done and played on the piano (8 Dec). Roland (.STL) done (9 Dec): 21 styles from the Roland Piano App on the user's phone, kept in `private-test-styles/roland-piano-app/` (git-ignored, Roland's copyright: never commit), all import; Bossa Nova played on the FP-30X. Roland left-outs (could come later): the minor/7th recordings, pitch bends, the second container's extras. Yamaha SFF GE and Ketron wait for files from the user: none publish free files the app can fetch (Ketron sells USB packs only; Yamaha's site refuses automated downloads). C3: VST3 host messages built and checked with Steinberg's mda instruments (8 Dec; `mda-vst3.vst3` installed in the user's VST3 folder). (Installer checked 8 Dec: the release setup.exe installs `ekidongo-plugin-host.exe` next to the app and the uninstaller removes it; the release host starts and scans Surge XT.)
2. Checks that need hardware: C6 with a real pad controller, C2 by ear on the piano (does the loop land with the MIDI drums?). C5 from a real phone was done 9 Dec.
3. Offered, not asked for yet: typing your own phone-remote PIN; turning Windows Firewall logging back off (an admin command the user runs).
4. D1, D2, D4 need the user (piano sessions, a signing certificate purchase, real footswitch).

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
- The user's Android phone (Pixel 7 Pro) can be driven with adb for remote checks. If adb traffic leaves
  over mobile data, turn data off (`adb shell svc data disable`, back on afterwards). Chrome on the
  phone needs Settings › Apps › Chrome › Nearby devices allowed to reach the LAN page
  (`ERR_LOCAL_NETWORK_PERMISSION_MISSING` otherwise). The PC firewall rule for port 8765 was added by
  the user in an admin PowerShell.
- Default phone-remote port is 8765; the PIN shows in Settings › Phone remote (New PIN makes another).
- In the dev app, Tauri commands can be called from DevTools: `window.__TAURI_INTERNALS__.invoke('piano_get', {setting: 'ambience'})`;
  `invoke('schedule', {events: [{t: await invoke('clock_now'), data: [...]}]})` sends raw MIDI/SysEx.
- `node tools/try-roland-import.ts <folder>` reports every `.STL` in a folder (tempo, meter, sections, warnings).
- cpal must stay on 0.17 (0.18 clashes with midir's alsa-sys).
- In this Windows shell, backslashes in heredocs and inline Python get mangled: use the Edit tool for
  strings with backslashes.
- The app log is `%LOCALAPPDATA%\com.ekidongomidi.desktop\logs\ekidongo.log`; takes and their WAVs are in
  `%APPDATA%\com.ekidongomidi.desktop\recordings`.
- The user's take "AFRIC" (`take-20261207-231031`) has piano audio; the earlier one does not.
