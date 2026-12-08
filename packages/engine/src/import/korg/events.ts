/**
 * Korg style tracks. A track chunk is: length in ticks (32-bit, 384 per quarter note), 2 unknown
 * bytes, the event data's length (16-bit), the events, and for pitched tracks two bytes naming the
 * chord it was recorded over (Korg chord type, root 0-11).
 *
 * Events: optional delta-time bytes (high bit set, 7 bits each), then a type byte and its data with
 * the last data byte's high bit set: 0 note off, 1 note on (note, velocity), 3 controller, 5
 * aftertouch, 6 pitch bend, 12/13 RX noise, 9 meta (type, 16-bit length, data; 0x2f ends the track).
 * In a master track, meta 0x7e commands start (03 entry) and stop (04 entry) its tracks.
 */
import type { NoteEvent } from '../../style/schema.ts';

export const KORG_PPQ = 384;

interface Meta {
  t: number;
  type: number;
  data: Uint8Array;
}

interface Decoded {
  notes: NoteEvent[];
  metas: Meta[];
}

/** Decode the event data `b` (a track of `length` ticks): notes paired into note events, plus metas. */
export function decodeEvents(b: Uint8Array, length: number): Decoded {
  const notes: NoteEvent[] = [];
  const metas: Meta[] = [];
  const open = new Map<number, { t: number; v: number }[]>();
  let i = 0;
  let t = 0;
  const byte = () => {
    if (i >= b.length) throw new Error('A style track ends in the middle of an event.');
    return b[i++]!;
  };
  const end = (n: number, at: number) => {
    const o = open.get(n)?.shift();
    if (o) notes.push({ t: o.t, n, v: o.v, d: Math.max(1, at - o.t) });
  };
  while (i < b.length) {
    let e = byte();
    if (e & 0x80) {
      let d = 0;
      while (e & 0x80) {
        d = d * 128 + (e & 0x7f);
        e = byte();
      }
      t += d;
    }
    if (e & 0x40) {
      e &= ~0x40;
      byte(); // an extra byte of unknown meaning (never seen in Korg's own packs)
    }
    if (e === 9) {
      const type = byte();
      const len = (byte() << 8) | byte();
      if (i + len > b.length) throw new Error('A style track ends in the middle of an event.');
      metas.push({ t, type, data: b.subarray(i, i + len) });
      i += len;
      if (type === 0x2f) break;
    } else if (e === 0 || e === 1 || e === 3 || e === 12 || e === 13 || e === 6) {
      const a = byte();
      const v = byte() & 0x7f;
      if (e === 1 && v > 0) {
        const list = open.get(a) ?? [];
        list.push({ t, v });
        open.set(a, list);
      } else if (e === 0 || e === 1) end(a, t);
    } else if (e === 5) byte();
    else throw new Error(`Unknown event type ${e} in a style track.`);
  }
  for (const n of [...open.keys()]) while (open.get(n)?.length) end(n, Math.max(t, length));
  notes.sort((x, y) => x.t - y.t || x.n - y.n);
  return { notes, metas };
}

const be32 = (b: Uint8Array, p: number) => ((b[p]! << 24) >>> 0) + (b[p + 1]! << 16) + (b[p + 2]! << 8) + b[p + 3]!;

export interface KorgTrack {
  /** Length in Korg ticks. */
  length: number;
  notes: NoteEvent[];
  /** The chord it was recorded over (Korg chord type 0-23, root 0-11); null for drums. */
  chord: { type: number; root: number } | null;
}

/** One MIDI track chunk (drum, bass, accompaniment or guitar). */
export function readTrack(data: Uint8Array): KorgTrack {
  if (data.length < 8) throw new Error('A style track is too short.');
  const length = be32(data, 0);
  const n = (data[6]! << 8) | data[7]!;
  const { notes } = decodeEvents(data.subarray(8, 8 + n), length);
  const tail = data.subarray(8 + n);
  return { length, notes, chord: tail.length >= 2 ? { type: tail[0]!, root: tail[1]! % 12 } : null };
}

export interface MasterTrack {
  length: number;
  /** When each entry starts (`on`) or stops playing. */
  commands: { t: number; on: boolean; entry: number }[];
  /** Per entry: track kind (0 drum/perc, 1 bass, 2 accompaniment, 3 guitar) and style track 0-7. */
  entries: { kind: number; track: number }[];
}

/** A chord variation's master track. */
export function readMaster(data: Uint8Array): MasterTrack {
  if (data.length < 8) throw new Error('A style element is too short.');
  const length = be32(data, 0);
  const n = (data[6]! << 8) | data[7]!;
  const { metas } = decodeEvents(data.subarray(8, 8 + n), length);
  const commands = metas
    .filter((m) => m.type === 0x7e && (m.data[0] === 3 || m.data[0] === 4) && m.data.length >= 2)
    .map((m) => ({ t: m.t, on: m.data[0] === 3, entry: m.data[1]! }));
  const tail = data.subarray(8 + n);
  const count = tail[0] ?? 0;
  const entries: MasterTrack['entries'] = [];
  for (let k = 0; k < count && 2 + 2 * k < tail.length; k++) entries.push({ kind: tail[1 + 2 * k]!, track: tail[2 + 2 * k]! });
  return { length, commands, entries };
}
