/** Manual Bass: the lowest held chord key sounds on the style's bass channel, an octave down. */
import type { MidiEvent } from './player.ts';

export class ManualBass {
  private sounding: { note: number; ch: number } | null = null;

  /**
   * Follow the chord keys: `channel` is the style bass's 1-based channel (undefined: manual bass is off
   * or the style has no bass). A new lowest key replaces the note; velocity 0 only releases.
   */
  follow(held: ReadonlySet<number>, channel: number | undefined, velocity: number, now: number): MidiEvent[] {
    const out: MidiEvent[] = [];
    const lowest = channel !== undefined && held.size ? Math.min(...held) : null;
    const want = lowest === null || channel === undefined ? null : { note: Math.max(0, lowest - 12), ch: channel - 1 };
    const cur = this.sounding;
    if (cur && (!want || cur.note !== want.note || cur.ch !== want.ch)) {
      out.push({ t: now, data: [0x80 | cur.ch, cur.note, 0] });
      this.sounding = null;
    }
    if (want && !this.sounding && velocity > 0) {
      out.push({ t: now, data: [0x90 | want.ch, want.note, velocity] });
      this.sounding = want;
    }
    return out;
  }

  /** End the note now (manual bass turned off, another style loaded). */
  stop(now: number): MidiEvent[] {
    const cur = this.sounding;
    this.sounding = null;
    return cur ? [{ t: now, data: [0x80 | cur.ch, cur.note, 0] }] : [];
  }
}
