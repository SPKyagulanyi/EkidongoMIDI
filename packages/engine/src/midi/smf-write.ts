/**
 * Standard MIDI File writer (type 1: one track per part, any DAW or keyboard opens it).
 * Events carry raw bytes: channel messages as sent, SysEx starting F0, meta events as [FF, type, ...data].
 */

export interface SmfEvent {
  tick: number;
  data: readonly number[];
}

export interface SmfTrack {
  name: string;
  events: readonly SmfEvent[];
}

function vlq(n: number): number[] {
  let v = Math.max(0, Math.round(n));
  const out = [v & 0x7f];
  while ((v >>= 7) > 0) out.unshift((v & 0x7f) | 0x80);
  return out;
}

const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const ascii = (s: string) => [...s].map((c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 0x3f));

/** A meta event's bytes: [FF, type, ...data]. */
export const meta = (type: number, data: readonly number[]): number[] => [0xff, type, ...data];

/** Tempo meta event (microseconds per quarter note). */
export const tempoMeta = (bpm: number): number[] => {
  const us = Math.round(60_000_000 / bpm);
  return meta(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
};

/** Time signature meta event, e.g. 6/8. */
export const timeSignatureMeta = (num: number, den: number): number[] => meta(0x58, [num, Math.round(Math.log2(den)), 24, 8]);

function eventBytes(data: readonly number[]): number[] {
  const [status = 0] = data;
  if (status === 0xff) {
    const [, type = 0, ...rest] = data;
    return [0xff, type, ...vlq(rest.length), ...rest];
  }
  if (status === 0xf0) return [0xf0, ...vlq(data.length - 1), ...data.slice(1)];
  return [...data];
}

function trackChunk(track: SmfTrack): number[] {
  const body: number[] = [0, ...eventBytes(meta(0x03, ascii(track.name)))];
  // Stable sort: events at the same tick keep their order (a program change before its first note).
  const events = track.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i);
  let last = 0;
  for (const { e } of events) {
    const tick = Math.max(last, Math.round(e.tick));
    body.push(...vlq(tick - last), ...eventBytes(e.data));
    last = tick;
  }
  body.push(0, 0xff, 0x2f, 0); // end of track
  return [...ascii('MTrk'), ...u32(body.length), ...body];
}

export function writeSmf(tracks: readonly SmfTrack[], ppq = 480): Uint8Array {
  const header = [...ascii('MThd'), ...u32(6), 0, 1, (tracks.length >> 8) & 0xff, tracks.length & 0xff, (ppq >> 8) & 0xff, ppq & 0xff];
  return new Uint8Array([...header, ...tracks.flatMap(trackChunk)]);
}
