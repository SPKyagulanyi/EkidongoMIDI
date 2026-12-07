/**
 * Plays right-hand harmony: the notes harmony.ts picks, on the right-hand channels, and the repeats of
 * the rhythm types (echo, tremolo, trill). It remembers what it started, so every added note gets its
 * note-off and nothing hangs when the type changes, harmony goes off, or the sound is reset.
 */
import type { Chord } from '../chords.ts';
import { DEFAULT_HARMONY, harmonyInfo, harmonyNotes, RHYTHM_STEP, type HarmonySettings } from './harmony.ts';
import type { MidiEvent } from './player.ts';

/** Echo repeats fade by this much each time, and stop below MIN_VELOCITY. */
const ECHO_DECAY = 0.7;
const MIN_VELOCITY = 8;

interface Added {
  notes: number[];
  channels: number[];
}

interface Repeat {
  next: number;
  count: number;
  /** Time of the last note-on sent, so a release after it still ends the note. */
  lastOn: number;
}

export class HarmonyVoice {
  private settings: HarmonySettings = { ...DEFAULT_HARMONY };
  /** Right-hand keys held, with their velocity, in the order pressed. */
  private readonly held = new Map<number, number>();
  /** Chord types: the notes added to each melody key. */
  private readonly added = new Map<number, Added>();
  /** Rhythm types: the next repeat of each held key (trill: one entry, under the top key). */
  private readonly repeats = new Map<number, Repeat>();
  private trillFlip = false;
  private channels: number[] = [];

  get current(): Readonly<HarmonySettings> {
    return this.settings;
  }

  /** Change the settings. Returns the note-offs for whatever the old settings left sounding. */
  configure(next: Partial<HarmonySettings>, now: number): MidiEvent[] {
    const before = this.settings;
    this.settings = {
      on: next.on ?? before.on,
      type: next.type ?? before.type,
      level: Math.max(0, Math.min(100, Math.round(next.level ?? before.level))),
    };
    return before.on !== this.settings.on || before.type !== this.settings.type ? this.release(now) : [];
  }

  private velocity(v: number, scale = 1): number {
    return Math.max(1, Math.min(127, Math.round((v * this.settings.level * scale) / 100)));
  }

  private send(on: boolean, note: number, vel: number, t: number, channels = this.channels): MidiEvent[] {
    return channels.map((ch) => ({ t, data: [(on ? 0x90 : 0x80) | ch, note, on ? vel : 0] }));
  }

  /** A right-hand key went down. `channels` are the 0-based channels the right hand sounds on. */
  noteOn(note: number, velocity: number, now: number, chord: Chord, channels: number[]): MidiEvent[] {
    this.held.set(note, velocity);
    this.channels = channels;
    if (!this.settings.on) return [];
    const info = harmonyInfo(this.settings.type);
    if (info.kind === 'rhythm') {
      // `next` stays unset (NaN) until tick knows the tempo: the first repeat comes one step after the key.
      if (this.settings.type === 'trill') {
        this.repeats.clear();
        if (this.held.size >= 2) this.repeats.set(this.topTwo()[0], { next: Number.NaN, count: 0, lastOn: now });
      } else {
        this.repeats.set(note, { next: Number.NaN, count: 0, lastOn: now });
      }
      return [];
    }
    // Chord types harmonise the top note only: lower right-hand notes are the player's own chord.
    if (Math.max(...this.held.keys()) !== note) return [];
    const busy = new Set([...this.held.keys(), ...[...this.added.values()].flatMap((a) => a.notes)]);
    const notes = harmonyNotes(note, chord, this.settings.type).filter((n) => !busy.has(n));
    if (!notes.length) return [];
    this.added.set(note, { notes, channels });
    const v = this.velocity(velocity);
    return notes.flatMap((n) => this.send(true, n, v, now, channels));
  }

  /** A right-hand key came up. */
  noteOff(note: number, now: number): MidiEvent[] {
    this.held.delete(note);
    const out: MidiEvent[] = [];
    const a = this.added.get(note);
    if (a) {
      this.added.delete(note);
      // A note the player now holds as a key ends with that key instead.
      for (const n of a.notes) if (!this.held.has(n)) out.push(...this.send(false, n, 0, now, a.channels));
    }
    if (this.settings.type === 'trill') {
      const r = [...this.repeats.values()][0];
      if (r) {
        this.repeats.clear();
        // The trill may have silenced the key still held: sound it again so it carries on.
        const t = Math.max(now, r.lastOn + 1);
        for (const [k, v] of this.held) out.push(...this.send(false, k, 0, t), ...this.send(true, k, v, t + 1));
        if (this.held.size >= 2) this.repeats.set(this.topTwo()[0], { next: t + 2, count: 0, lastOn: t + 1 });
      }
    } else {
      const r = this.repeats.get(note);
      this.repeats.delete(note);
      // A repeat already sent beyond this moment would otherwise hang.
      if (r && r.lastOn >= now) out.push(...this.send(false, note, 0, r.lastOn + 1));
    }
    return out;
  }

  private topTwo(): [number, number] {
    const [a = 0, b = 0] = [...this.held.keys()].sort((x, y) => y - x);
    return [a, b];
  }

  /** The repeats of the rhythm types due up to `horizon`, at the band's tempo. */
  tick(now: number, horizon: number, bpm: number): MidiEvent[] {
    if (!this.settings.on || !this.repeats.size) return [];
    const stepMs = ((RHYTHM_STEP[this.settings.type] ?? 0.25) * 60000) / Math.max(20, bpm);
    const out: MidiEvent[] = [];
    for (const [note, r] of this.repeats) {
      if (Number.isNaN(r.next)) r.next = r.lastOn + stepMs; // first repeat one step after the key
      while (r.next <= horizon) {
        const t = Math.max(r.next, now);
        if (this.settings.type === 'trill') {
          const [hi, lo] = this.topTwo();
          const [play, stop] = this.trillFlip ? [hi, lo] : [lo, hi];
          this.trillFlip = !this.trillFlip;
          out.push(...this.send(false, stop, 0, t), ...this.send(false, play, 0, t), ...this.send(true, play, this.velocity(this.held.get(play) ?? 80), t + 1));
        } else {
          const scale = this.settings.type === 'echo' ? ECHO_DECAY ** (r.count + 1) : 1;
          const v = this.velocity(this.held.get(note) ?? 80, scale);
          if (v < MIN_VELOCITY) { this.repeats.delete(note); break; }
          out.push(...this.send(false, note, 0, t), ...this.send(true, note, v, t + 1));
        }
        r.lastOn = t + 1;
        r.count++;
        r.next += stepMs;
      }
    }
    return out;
  }

  /** Note-offs for every added note (harmony off, a new type, reset sound). Keys stay held. */
  release(now: number): MidiEvent[] {
    const out: MidiEvent[] = [];
    for (const a of this.added.values()) for (const n of a.notes) if (!this.held.has(n)) out.push(...this.send(false, n, 0, now, a.channels));
    this.added.clear();
    this.repeats.clear();
    return out;
  }

  /** Forget everything (after a panic has silenced all channels). */
  reset(): void {
    this.held.clear();
    this.added.clear();
    this.repeats.clear();
  }
}
