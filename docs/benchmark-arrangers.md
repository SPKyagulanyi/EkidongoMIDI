# Benchmark: software arrangers (December 2026)

This compares EkidongoMIDI with six software arrangers: Giglad, Stage Arranger, Onyx Arranger, GroovEmu, vArranger
and One Man Band. The goal is to decide what to build next.

**Method and limits.** The facts come from each vendor's website and manual pages (sources at the end), read on
5 Dec 2026. Nothing was installed or played. The screenshots were not viewed, so the UI notes come from how the
vendors describe their screens. "—" means the vendor pages don't mention the feature. It may still exist.

**Updated 7 Dec 2026:** the EkidongoMIDI column now matches the app as built (it wrongly showed Fade In/Out,
Hold, Tempo lock, EQ, Full Keyboard, Manual Bass and voice search as missing, and it predates the B/C/D
roadmap work in `docs/roadmap-b-c-d.md`). Competitor columns are unchanged.

## 1. The field at a glance

| | Giglad 5 | Stage Arranger 1.1 | Onyx Arranger 2.1 | GroovEmu 1.0 | vArranger 1.19 | One Man Band 12 | **EkidongoMIDI** |
|---|---|---|---|---|---|---|---|
| Maker | Deltarray (sold by Dynamix Audio) | Stage Arranger | NTONYX | SlapAsSound | vArranger | JM Software | us |
| Platforms | Win, Mac | Win 10+ (also in Microsoft Store) | Win (no recent updates) | Win, runs inside REAPER | Win | Win, Mac, Linux, Pi, iOS | Win |
| Price | €300 | $99 one-time (list $129), 2 PCs | $59; LE free | Free | €349, then €50/yr for updates | $49.95; iOS free with limits | — |
| Trial | — | 60 min of playing per PC, account needed | Time-limited | n/a | — | Stops after 60 s, can't save | — |
| Type | Live arranger + VST host | Live arranger + sampler | Style sequencer / composer | Arranger built from a REAPER project | Live arranger + VST host | Live arranger + sequencer + style editor | Live arranger with a built-in synth |
| Main audience | Gigging keyboard players | Yamaha-style users on a PC | Home MIDI producers | REAPER users | Pro gigging players, accordion and organ players | Hobbyists and karaoke users | Church and band players in East Africa |

**Three tiers:**
- **Professional live rigs:** vArranger, Giglad. They host VST plugins, read many style formats, and go deep on
  controllers and stage tools.
- **Modern and approachable:** Stage Arranger. It is the closest competitor to us: a single performance screen
  that looks like a Yamaha keyboard, Yamaha styles, a one-time price, and the newest design of the group.
- **Older or niche:** One Man Band (huge feature list, cheap, dated design), Onyx (a 2000s-era composer, not a live
  arranger) and GroovEmu (free but needs REAPER and DAW skills).

## 2. Feature comparison

### 2.1 Styles

| | Giglad | Stage Arr. | Onyx | GroovEmu | vArranger | OMB | **Ekidongo** |
|---|---|---|---|---|---|---|---|
| Yamaha SFF1/SFF2 | ✔ | ✔ (.sty .prs .sst .bcs) | ✘ | ✘ | ✔ | ✔ | ✔ incl. Mega Voices |
| Yamaha SFF3 | ✔ | — | ✘ | ✘ | — | — | ✘ |
| Korg / Roland / Ketron / Technics / Solton | ✘ | ✘ | ✘ | ✘ | **✔ all five** | ✘ | ✘ |
| Comes with styles | ✘ (sold in bundles) | demo styles only | 100 (+ paid sets) | demo project | — | free styles to download | ✔ 12 styles of our own, with African genres |
| Style editor | ✔ | save edits only (SAVE STYLE) | ✔ StyleMaker | ✔ (REAPER timeline) | ✘ (chord songs only) | ✔ Simple and Advanced views, 16 tracks | phrase recorder + MIDI import |
| MIDI file → style | — | ✘ | ✔ (MOM morphing) | ✘ | ✘ | ✔ Style Wizard | ✔ |
| Library management | encrypted bundles | scans a user folder, favourites | style sets | ✘ | — | browser | folder import, duplicates skipped, Remove/Refresh |

### 2.2 Sound

| | Giglad | Stage Arr. | Onyx | GroovEmu | vArranger | OMB | **Ekidongo** |
|---|---|---|---|---|---|---|---|
| Built-in sounds | GM VST3 library (128+) | sampler banks (.acbk) + optional GM | ✘ (MIDI only) | 128-sound module | GM2 synth, 256 voices | ✘ | ✔ spessasynth + MuseScore General SF2 |
| SoundFont | ✔ | SF2/WAV per voice | ✘ | ✘ | SF2 + SFZ, up to 4 GB | Windows tutorials only | ✔ "Use my own SoundFont" (not tested yet) |
| VST/AU hosting | **VST2/3 + AU** | ✘ | ✘ | through REAPER | 16 VSTi + 4 VST FX | VSTi (Windows only) | ✘ |
| Audio loops in styles | **✔ any instrument** | ✘ | ✘ | through REAPER | ✘ | ✘ | ✘ |
| Use the keyboard's own sounds | ✔ MIDI engine | ✔ "No Bank / External MIDI" | ✔ | ✘ | ✔ 3 outputs, GS/XG/Ketron modes | ✔ | **✔ main mode, tested on FP-30X** |
| Change sound per part | — | ✔ sound map (MSB/LSB/PC) | — | — | ✔ | — | ✔ voice browser |
| Microphone input + effects | — | ✔ Hall/Chorus/Delay/Flanger | ✘ | — | ✔ 3 aux + 1 insert VST | ✘ | ✘ |
| Master effects | — | **5-band EQ, compressor, meters** | ✘ | REAPER effects | reverb, chorus, VST master effect | — | Low/Mid/High EQ (built-in sound), soft clipper + compressor |

### 2.3 Chord recognition

| | Giglad | Stage Arr. | Onyx | GroovEmu | vArranger | OMB | **Ekidongo** |
|---|---|---|---|---|---|---|---|
| Modes | — | **5** (Fingered, Fingered On Bass, Single Finger, +2) | key/scale harmonizer (not live) | — | Fingered, Single Finger | **7** (Fingered, Single Yamaha, Single Roland, On Bass, Full Keyboard, Guitar, Free Form) | 5 (Fingered, Fingered On Bass, Single, Multi, Full Keyboard) |
| Fingered on Bass (slash chords) | — | ✔ | — | — | "Bass to lowest" | ✔ | ✔ |
| Full-keyboard detection | — | — | — | — | ✔ split or full keyboard | ✔ | ✔ Full Keyboard mode |
| Manual bass | — | — | — | — | ✔ | bass pedals | ✔ |
| Chord entry from the computer | — | PC CHORDS | ✔ | — | — | "Chords & notes" key | ✔ on-screen piano and computer keys |

### 2.4 Arranger controls

| | Stage Arr. | vArranger | OMB | **Ekidongo** |
|---|---|---|---|---|
| Intros / Mains / Endings | 3 / 4 / 3 | yes / unlimited / yes | iOS: one of each | 2-3 / 4 / 3 |
| Break | ✔ | — | — | ✔ |
| Auto fill | ✔ | ✔ | — | ✔ |
| Sync Start / Stop | ✔ / ✔ | ✔ / ✔ | — | ✔ / ✔ |
| Tap tempo, tempo lock | tap | tap + lock | — | tap + lock |
| Fade in / out | — | ✔ | — | ✔ |
| Hold / Restart | — | ✔ | — | Hold (chord memory) ✔; restart ✘ |
| Queued-section indicator | **NEXT** | — | changes at the bar | ✔ "next" |
| One-touch voice setups (OTS) | Auto Voice ×4 | — | presets | registrations |

Giglad and GroovEmu list fills and section changes but give no details. Onyx is not a live arranger.

### 2.5 Right hand, mixer and stage tools

| | Giglad | Stage Arr. | vArranger | OMB | **Ekidongo** |
|---|---|---|---|---|---|
| Right-hand layers | — | 2 (R1/R2 + balance) | **5 right + 3 left**, velocity/key ranges | — | layer + split |
| Harmony | — | ✘ | ✔ fixed scale or automatic | ✔ Multivoices | ✔ 11 types (duet to trill), follows the chord |
| Mixer | — | 8 parts + R1, R2, MIC; vol, pan, rev, cho, var, EQ, HPF/LPF | drum mixer, ADSR, cutoff | — | **8 parts + pan, reverb, chorus, tone, envelope, solo, section levels** |
| Auto Mix (balances levels) | — | ✔ | — | — | ✘ (style volume per style is remembered) |
| Registrations / setlists | — (bundles) | SAVE CONFIG only | songs + playlists, 20 favourite sounds per song | presets for up to 3600 songs | **✔ registrations + church setlists, export/import** |
| MIDI learn / controllers | **✔ several controllers, LED feedback** | ✘ | **✔ anything to any MIDI/PC key/joystick, LEDs on 12+ controllers** | ✔ keys and MIDI to actions | ✔ MIDI learn for pedals/pads + keyboard shortcuts (no lights yet) |
| Footswitch | via MIDI | Sustain invert | via MIDI learn | chord hold | ✔ via MIDI learn (keys and damper never controls) |
| Lyrics / score / karaoke | — | ✘ | **✔ MIDI/MP3+CDG karaoke, PDF/JPG scores, two screens** | ✔ karaoke, chord-and-lyric songs | ✔ ChordPro words and chords per set-list song, follows the chords played, stage view on a second screen |
| MIDI / audio player | — | ✔ MIDI player, play over the top | ✔ MIDI + WAV/MP3/FLAC | ✔ sequencer | plays back recorded takes only |
| Recording | — | REC MIDI, REC WAV (paid) | WAV/FLAC/MP3 | MIDI | ✔ takes: MIDI + the piano's own audio (WAV); phrase recorder for styles |
| Chords-to-song | — | ✘ | ✔ "Song chords", Band-in-a-Box import, MIDI export | ✔ chords & lyrics window | ✔ chord charts with section marks, any style, MIDI export |
| Touch / remote control | ✔ touch, remote | — | touch-optimised, TouchOSC | Android JmRemote app | on-screen piano |
| Interface languages | — | 7-8 | — | — | English only |

## 3. UI and UX

What the vendors show and say:

- **Stage Arranger has the strongest design.** One screen shows style, sections, voices and mixer together. It
  has bar/beat counters and lamps that pulse with the time signature, a NEXT badge for queued sections, a central
  voice browser with categories, search and favourites, and a HOME button that always goes back to the performance
  screen. Its manual uses keyboard-panel terms (INTRO I/II/III, MAIN A-D, ACMP, LEFT LIMIT), so Yamaha owners feel
  at home right away. Its weak spot, according to its own customers: first-time users don't understand that they
  need a separate sound bank before anything plays.
- **vArranger: "everything to play live in one screen", touch-optimised.** Dense and powerful, made for people
  who already know arrangers. Its strength is the setup around the screen: MIDI learn, controller lights, a second
  screen for scores.
- **Giglad leans on hardware:** controllers, encoders and LED feedback, with touch as a second option. Reviewers
  recommend a touch screen.
- **One Man Band** has a Live window you can enlarge for the stage. Its bottom half draws the controller you
  chose (computer keys, MIDI keyboard or touch). Navigation is spread over a sequencer with 6 views and many
  windows. It looks dated.
- **GroovEmu** is a REAPER project with strict rules ("do not rename master tracks", a HEALTH repair button). It
  is powerful for producers and unusable for a church keyboard player.
- **Onyx** is a classic 2000s Windows sequencer: piano roll, event list and toolbars.

**Patterns all the good ones share** (and how we compare):

| Pattern | Who | Ekidongo |
|---|---|---|
| One performance screen; the rest is one tap away and comes back with HOME | Stage Arr., vArranger | ✔ perform screen + panels |
| Panel words from hardware keyboards (MAIN A, ACMP, OTS) | Stage Arr. | partly |
| Beat lamps, bar counter, queued-section badge | Stage Arr. | ✔ beats + next |
| Voice browser with categories, search, favourites | Stage Arr. | ✔ categories, search, starred favourites |
| Plays sound in the first minute with no extra download | none, completely (Stage Arr. needs a bank, Giglad and OMB need VSTs) | ✔ the SoundFont downloads on its own; can make this a selling point |
| Controller state shown on the hardware (lights) | Giglad, vArranger | ✘ (next: roadmap C6) |
| Second screen / large stage view | vArranger, OMB | ✔ stage view, also in its own window |
| Translated interface | Stage Arr. | ✘ (Luganda/Swahili postponed) |

## 4. Where we lead

1. **Our own African and church styles** (Afrobeat, Kadongo Kamu, Kiganda, Soukous, Highlife, Praise & Worship).
   No competitor ships them. They all expect you to bring Yamaha files.
2. **Your keyboard plays the band.** Our main mode uses the keyboard's own sounds, and we have tested it on a real
   FP-30X: duplicate notes from the second channel are dropped, local control is handled, and late notes are
   skipped. The others treat this as a side mode.
3. **Setlists for church services** with export and import. Only One Man Band presets and vArranger playlists come
   close.
4. **Sound right away.** The built-in synth works with no account, no bank installer and no VST setup. Stage
   Arranger's own customers say this is where people get stuck.
5. **Safety features others don't mention:** an audio watchdog, a soft clipper and compressor, skipping notes that
   arrive after a sleep, and local sound off on all 16 channels.
6. **Free and open source (GPL).** Only GroovEmu (free, needs REAPER) and Onyx LE match on price.

## 5. Gaps, in order of priority

Status on 7 Dec 2026: done: 1, 2, 4, 5, 6, 7, 8, 10. Open: 3 (Auto Mix), 9 (postponed), 11 to 14 (roadmap C2 to
C5). Also built since: switching to a newly plugged-in keyboard.

**A. Musician basics that are cheap to build and that players expect** (every serious competitor has them):
1. **Footswitch and MIDI learn.** Start/stop, next section, fill and break from a pedal or pad. vArranger and
   Giglad treat this as essential, and a church player has both hands busy.
2. **Fingered On Bass** (slash chords: C/E, G/B). Stage Arranger and OMB have it, and gospel and worship songs
   use it a lot.
3. **Auto Mix / even loudness between styles.** Already on our list (Bakisimba is about 10 dB quieter). Stage
   Arranger shows how to do it: a starting balance, cleared by any manual change.
4. **Fade in / fade out, Hold, Tempo lock** (vArranger). *Done.*
5. **Master EQ** on the built-in sound (Stage Arranger has 5 bands). It helps in rooms with poor speakers. *Done (3 bands).*

**B. Things that matter for church use:**
6. **Lyrics and chord sheet in a setlist entry.** Show the words or chords for the current song: a text or PDF
   shown on a second screen. vArranger and OMB both have it, and it fits our setlists.
7. **Harmony for the right hand** (vArranger, OMB Multivoices). It makes a single melody sound fuller for hymns.
8. **Record the performance to WAV/MIDI** (Stage Arranger, vArranger) so rehearsals and services can be listened
   back.
9. **Interface in Luganda and Swahili** (Stage Arranger has 7-8 languages). Possibly French for Soukous and
   Congolese players.

**C. Bigger bets, to decide later:**
10. **Chords → backing track** (vArranger "Song chords", OMB "Chords & Lyrics"): type a chord chart and pick a
    style, and the app plays the song and exports a MIDI file.
11. **VST hosting** (vArranger, Giglad). It is what the pro tier is built on, but it is a big job and not needed
    for the FP-30X setup.
12. **Audio loops in styles** (Giglad). Real recorded Ugandan percussion over the MIDI parts. A strong option for
    authentic Kiganda drums.
13. **Korg/Roland/Ketron style import** (vArranger). It widens the user base, but each format is a separate
    project.
14. **Remote control from a phone** (OMB JmRemote, Giglad "remote"). The leader or a second person changes
    sections from a phone.

**Not worth copying:** GroovEmu's REAPER-based model, Onyx's composing tools, trials that need an account (Stage
Arranger), and encrypted bundles.

## 6. Suggested next steps

The order now lives in `docs/roadmap-b-c-d.md` and `docs/handoff.md`: controller lights (C6), then the phone
remote (C5), style imports (C4, needs sample files), audio loops (C2) and plugin hosting (C3). Auto Mix (A3) is
still open.

## Sources

- Giglad: [Dynamix Audio product page](https://dynamix-audio.com/keyboard/software-arranger/),
  [category page](https://dynamix-audio.com/keyboard-category/giglad-professional-software-arranger/)
- Stage Arranger: [stagearranger.com](https://stagearranger.com/), manual pages
  [styles](https://stagearranger.com/manual/styles/), [sound sources](https://stagearranger.com/manual/sound-sources/),
  [voices](https://stagearranger.com/manual/voices/), [mixer](https://stagearranger.com/manual/mixer-auto-mix/),
  [MIDI](https://stagearranger.com/manual/midi/), [licensing](https://stagearranger.com/manual/account-licensing/)
- Onyx Arranger: [NTONYX product page](http://ntonyx.com/01_oa21_01.html), [LE](https://ntonyx.com/11_oa21le_01.html),
  [JMT feature list](http://www.jasminemusic.com/onyx_features.htm)
- GroovEmu: [slapassound.com/groovemu](https://www.slapassound.com/groovemu),
  [download](https://www.slapassound.com/groovemu-download),
  [Bedroom Producers Blog](https://bedroomproducersblog.com/2026/08/11/groovemu-reaper-arranger/),
  [KVR](https://www.kvraudio.com/product/groovemu-arranger-by-slapassound)
- vArranger: [varranger.com](https://www.varranger.com/), [features](https://www.varranger.com/features/),
  [screenshots](https://www.varranger.com/screenshots/), [KVR](https://www.kvraudio.com/product/varranger-by-varranger/details)
- One Man Band: [1manband.nl](https://www.1manband.nl/), [OMB 12](https://www.1manband.nl/omb/index.htm),
  [what's new](https://www.1manband.nl/omb/helpwinmac/whatsnew.htm),
  [chord recognition](https://www.1manband.nl/omb/helpwinmac/chordrecognition.htm),
  [Live window](https://www.1manband.nl/omb/helpwinmac/live.htm), [buy](https://www.1manband.nl/omb/buywin.htm)
