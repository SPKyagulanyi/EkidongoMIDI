# Third-party notices

## Groove MIDI Dataset

The drum parts of the "Live Drums" styles in `packages/styles/live/` are derived from the
**Groove MIDI Dataset** by Google LLC (Magenta), licensed under the
[Creative Commons Attribution 4.0 International licence (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

- Source: https://magenta.tensorflow.org/datasets/groove
- Paper: Gillick, Roberts, Engel, Eck, Bamman. "Learning to Groove with Inverse Sequence
  Transformations." ICML 2019.
- Changes made: selected bars and fills were cut from the performances, note timing rescaled to
  480 ticks per quarter note, and Roland TD-11 edge/rim notes mapped to General MIDI drum notes.
  Velocities and the drummers' timing are unchanged.

Each derived style names the dataset, drummer and source performance in its `credits` field.
The dataset itself is not committed; rebuild with `pnpm build:groove` after downloading it to
`third_party/groove/`.

## spessasynth (built-in sound)

The built-in sound uses **spessasynth_lib** and **spessasynth_core** by Spessasus, licensed under the
[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (https://github.com/spessasus/spessasynth_lib).
They are bundled, unmodified, into the desktop app.

## MuseScore General SoundFont (built-in sound)

Not included in this repository or the installer: the app downloads it from its official host
(ftp.osuosl.org) only when the player asks, and checks its SHA-256 before use.

MuseScore_General.sf3 0.2: FluidR3 (original version) by Frank Wen, Copyright (c) 2000-02; mono
conversion (FluidR3Mono) by Michael Cowgill, Copyright (c) 2014-17; adaptation for
MuseScore_General by S. Christian Collins, Copyright (c) 2018-19; Temple Blocks instrument by Ethan
Winer, Copyright (c) 2002; Drumline Cymbals by Michael Schorsch, Copyright (c) 2016. Shared under
the MIT licence, as FluidR3Mono and FluidR3 were before it.
