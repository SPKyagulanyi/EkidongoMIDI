/**
 * A take as a Standard MIDI File: a conductor track (tempo map, time signature) and one track per
 * channel, named after its part, with bars and beats that line up with the band's tempo.
 */
import { tempoMeta, timeSignatureMeta, writeSmf, type SmfEvent, type SmfTrack } from '../midi/smf-write.ts';
import type { Take } from './take.ts';

export const TAKE_PPQ = 480;

/** Milliseconds to ticks through a tempo map (each entry holds until the next one). */
export function msToTicks(ms: number, tempo: readonly { t: number; bpm: number }[], ppq = TAKE_PPQ): number {
  let ticks = 0;
  for (let i = 0; i < tempo.length; i++) {
    const from = tempo[i]!.t;
    if (ms <= from) break;
    const to = Math.min(ms, tempo[i + 1]?.t ?? Infinity);
    ticks += ((to - from) * tempo[i]!.bpm * ppq) / 60000;
  }
  return Math.round(ticks);
}

export function takeToSmf(take: Take): Uint8Array {
  const tick = (ms: number) => msToTicks(ms, take.tempo, TAKE_PPQ);
  const [num, den] = take.timeSignature;
  const conductor: SmfTrack = {
    name: take.name,
    events: [{ tick: 0, data: timeSignatureMeta(num, den) }, ...take.tempo.map((x) => ({ tick: tick(x.t), data: tempoMeta(x.bpm) }))],
  };
  const byChannel = new Map<number, SmfEvent[]>();
  const shared: SmfEvent[] = []; // SysEx (whole-keyboard settings) goes on the conductor track
  for (const e of take.events) {
    if (e.data[0]! >= 0xf0) { shared.push({ tick: tick(e.t), data: e.data }); continue; }
    const ch = e.data[0]! & 0x0f;
    const list = byChannel.get(ch) ?? [];
    list.push({ tick: tick(e.t), data: e.data });
    byChannel.set(ch, list);
  }
  conductor.events = [...conductor.events, ...shared];
  const tracks = [...byChannel.entries()].sort(([a], [b]) => a - b)
    .map(([ch, events]) => ({ name: take.channelNames[ch] ?? `Channel ${ch + 1}`, events }));
  return writeSmf([conductor, ...tracks], TAKE_PPQ);
}
