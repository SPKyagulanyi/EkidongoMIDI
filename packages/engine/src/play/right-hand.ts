/**
 * The right hand: keys above the split (or every key in Full Keyboard) play the right voice, the
 * layer when it is on, and the harmony; pedals and controllers follow the right-hand voices.
 */
import type { Chord } from '../chords.ts';
import type { EngineConfig } from './engine-types.ts';
import type { HarmonyVoice } from './harmony-voice.ts';
import type { MidiEvent } from './player.ts';

export class RightHand {
  private readonly harmony: HarmonyVoice;

  constructor(harmony: HarmonyVoice) {
    this.harmony = harmony;
  }

  /**
   * A note on the right voice (and the layer when it is on), plus its harmony. Velocity 0 = off.
   * Note-offs always go to the layer too, so turning the layer off mid-note never leaves it stuck.
   */
  play(note: number, velocity: number, now: number, c: Readonly<EngineConfig>, chord: Chord): MidiEvent[] {
    const on = velocity > 0;
    const n = Math.max(0, Math.min(127, Math.round(note)));
    const v = on ? Math.max(1, Math.min(127, Math.round(velocity))) : 0;
    const out: MidiEvent[] = [{ t: now, data: [(on ? 0x90 : 0x80) | (c.rightChannel - 1), n, v] }];
    if (c.layerOn || !on) out.push({ t: now, data: [(on ? 0x90 : 0x80) | (c.layerChannel - 1), n, v] });
    out.push(...this.harmonize(n, v, now, c, chord));
    return out;
  }

  /** Harmony only, for keys the platform passes through itself (velocity 0 = released). */
  harmonize(note: number, velocity: number, now: number, c: Readonly<EngineConfig>, chord: Chord): MidiEvent[] {
    if (velocity === 0) return this.harmony.noteOff(note, now);
    const channels = c.layerOn ? [c.rightChannel - 1, c.layerChannel - 1] : [c.rightChannel - 1];
    return this.harmony.noteOn(note, velocity, now, chord, channels);
  }

  /** A pedal or controller, on the right voice and the layer. */
  control(controller: number, value: number, now: number, c: Readonly<EngineConfig>): MidiEvent[] {
    return [
      { t: now, data: [0xb0 | (c.rightChannel - 1), controller, value] },
      { t: now, data: [0xb0 | (c.layerChannel - 1), controller, value] },
    ];
  }
}
