/**
 * The style player's sounding notes: every note-on it sends is kept here until its note-off goes
 * out, so no note is ever left hanging (the invariant the player's tests check). Two copies of one
 * channel+note never overlap: the earlier is ended first.
 */
import type { Part } from '../style/schema.ts';
import type { MidiEvent } from './player.ts';

export interface Sounding {
  ch: number;
  note: number;
  /** When its note-on is (or was) sent; may be in the lookahead future. */
  onAt: number;
  offAt: number;
  part: Part;
  srcNote: number;
  vel: number;
}

const off = (t: number, ch: number, note: number): MidiEvent => ({ t, data: [0x80 | ch, note, 0] });

export class SoundingNotes {
  list: Sounding[] = [];

  /** Start a note (merging with a twin started at the same moment on the same pitch). */
  start(s: Sounding, out: MidiEvent[]): void {
    // Two source notes can land on one pitch (e.g. a missing 7th doubles the root): merge them.
    const twin = this.list.find((x) => x.ch === s.ch && x.note === s.note && x.onAt === s.onAt);
    if (twin) {
      twin.offAt = Math.max(twin.offAt, s.offAt);
      return;
    }
    this.endSame(s.ch, s.note, s.onAt, out);
    out.push({ t: s.onAt, data: [0x90 | s.ch, s.note, s.vel] });
    this.list.push(s);
  }

  /** End an earlier copy of the same channel+note so it never overlaps (which would leave it stuck). */
  endSame(ch: number, note: number, time: number, out: MidiEvent[], except?: Sounding): void {
    this.list = this.list.filter((s) => {
      if (s === except || s.ch !== ch || s.note !== note) return true;
      // Never before (or at) its own note-on, which may be a retrigger queued slightly ahead.
      out.push(off(Math.max(s.onAt + 0.5, Math.min(s.offAt, time)), ch, note));
      return false;
    });
  }

  /** Move a sounding note to another pitch from time `at`. */
  repitch(s: Sounding, note: number, at: number, out: MidiEvent[]): void {
    out.push(off(at, s.ch, s.note));
    this.endSame(s.ch, note, at, out, s);
    out.push({ t: at, data: [0x90 | s.ch, note, s.vel] });
    s.note = note;
    s.onAt = at;
  }

  /** Note-offs due before `horizon`. */
  flush(horizon: number, out: MidiEvent[]): void {
    this.endWhere((s) => s.offAt < horizon, null, out);
  }

  /** End the notes `which` picks, at `now` (null: at their own end). */
  endWhere(which: (s: Sounding) => boolean, now: number | null, out: MidiEvent[]): void {
    this.list = this.list.filter((s) => {
      if (!which(s)) return true;
      out.push(off(now ?? s.offAt, s.ch, s.note));
      return false;
    });
  }

  /** Loudest velocity sounding at `now` in each part. */
  activity(now: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const s of this.list) {
      if (s.onAt > now || s.offAt <= now) continue;
      out.set(s.part.id, Math.max(out.get(s.part.id) ?? 0, s.vel));
    }
    return out;
  }
}

/** At equal times, note-offs go before note-ons so a repeated note is re-struck, not cut. */
export function offFirst(a: MidiEvent, b: MidiEvent): number {
  const ka = (a.data[0] ?? 0) & 0xf0;
  const kb = (b.data[0] ?? 0) & 0xf0;
  return (ka === 0x80 ? 0 : 1) - (kb === 0x80 ? 0 : 1);
}
