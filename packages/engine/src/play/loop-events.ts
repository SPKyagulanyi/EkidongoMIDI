/**
 * Audio loops' events (C2). A loop's phrase notes are slice numbers; the style player turns them
 * into these cues for the platform's loop player. They carry no MIDI (`data` is empty), so they
 * are never sent to a sound module: `midiOnly` takes them out wherever only MIDI is wanted.
 */
import type { AudioPart, NoteEvent } from '../style/schema.ts';
import type { MidiEvent } from './player.ts';

/**
 * What an audio loop does at an event's time: play a slice (`from` and `len` in seconds in the file,
 * for at most `dur` ms, at `gain`), stop everything it plays, or set its level (fades, 0-1).
 */
export type AudioCue =
  | { part: string; file: string; from: number; len: number; dur: number; gain: number }
  | { part: string; stop: true }
  | { part: string; level: number };

/** The MIDI messages among `events` (audio loop events taken out). */
export const midiOnly = (events: readonly MidiEvent[]): MidiEvent[] => events.filter((e) => !e.audio);

export interface LoopWindow {
  /** The bar's tick range in the section. */
  lo: number;
  hi: number;
  /** The time window being rendered, in ms. */
  from: number;
  to: number;
  /** The section group's level (1 = as written). */
  level: number;
  barStart: number;
  /** Ticks to ms at the current tempo. */
  ms: (ticks: number) => number;
  ppq: number;
}

/** A loop's slices in the window: no swing (they keep the recording's own feel). */
export function loopEvents(loop: AudioPart, events: readonly NoteEvent[], w: LoopWindow): MidiEvent[] {
  const sPerTick = 60 / (loop.sourceTempo * w.ppq);
  const out: MidiEvent[] = [];
  for (const e of events) {
    if (e.t < w.lo || e.t >= w.hi) continue;
    const time = w.barStart + w.ms(e.t - w.lo);
    if (time < w.from || time >= w.to) continue;
    const gain = (e.v / 100) * w.level * (loop.volume / 100);
    out.push({ t: time, data: [], audio: { part: loop.id, file: loop.file, from: loop.slices[e.n] ?? 0, len: e.d * sPerTick, dur: w.ms(e.d), gain } });
  }
  return out;
}
