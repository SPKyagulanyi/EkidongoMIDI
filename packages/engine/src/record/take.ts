/**
 * A take: one performance as it was sent to the sound (band, right hand, harmony, setup changes),
 * with times in milliseconds from the start. TakeRecorder builds one; take-smf.ts turns it into a
 * MIDI file. Like a Genos "Quick Recording" or Korg Pa "Backing Sequence" take, it records the result,
 * so playing it back sounds the same without the style.
 */
import type { MidiEvent } from '../play/player.ts';

export interface TakeEvent {
  /** Milliseconds from the start of the take. */
  t: number;
  data: number[];
}

export interface Take {
  /** Shown in the list; the player can rename it. */
  name: string;
  /** When it was recorded (ISO date). */
  recordedAt: string;
  durationMs: number;
  /** Tempo at the start and every change, for bars and beats in the MIDI file. */
  tempo: { t: number; bpm: number }[];
  timeSignature: [number, number];
  /** Track names per 0-based channel (right hand, style parts...). */
  channelNames: Record<number, string>;
  events: TakeEvent[];
  /** The piano's own audio of this take (a WAV beside it), when it was recorded. */
  audio?: string;
}

export const TAKE_VERSION = 1;

const isNoteOn = (d: readonly number[]) => (d[0]! & 0xf0) === 0x90 && (d[2] ?? 0) > 0;
const isNoteOff = (d: readonly number[]) => (d[0]! & 0xf0) === 0x80 || ((d[0]! & 0xf0) === 0x90 && d[2] === 0);

export interface TakeStart {
  now: number;
  /** The setup in force at the start (voices, mixer), so the take plays back as it sounded. */
  setup: readonly MidiEvent[];
  bpm: number;
  timeSignature: [number, number];
  channelNames: Record<number, string>;
}

export class TakeRecorder {
  private start = 0;
  private events: TakeEvent[] = [];
  private tempo: { t: number; bpm: number }[] = [];
  private info: Omit<TakeStart, 'now' | 'setup' | 'bpm'> | null = null;
  /** Notes sounding now, as channel * 128 + note. */
  private readonly sounding = new Set<number>();

  get recording(): boolean {
    return this.info !== null;
  }

  /** Milliseconds recorded so far. */
  elapsed(now: number): number {
    return this.info ? Math.max(0, now - this.start) : 0;
  }

  begin(s: TakeStart): void {
    this.start = s.now;
    this.info = { timeSignature: s.timeSignature, channelNames: { ...s.channelNames } };
    this.tempo = [{ t: 0, bpm: s.bpm }];
    this.sounding.clear();
    // Setup first, at time 0 (notes from before the start are not part of the take).
    this.events = s.setup.filter((e) => !isNoteOn(e.data) && !isNoteOff(e.data)).map((e) => ({ t: 0, data: [...e.data] }));
  }

  /** Events on their way to the sound. Note-offs without a recorded note-on are left out. */
  add(events: readonly MidiEvent[]): void {
    if (!this.info) return;
    for (const e of events) {
      const t = Math.max(0, e.t - this.start);
      const key = ((e.data[0]! & 0x0f) << 7) | (e.data[1]! & 0x7f);
      if (isNoteOn(e.data)) this.sounding.add(key);
      else if (isNoteOff(e.data) && !this.sounding.delete(key)) continue;
      this.events.push({ t, data: [...e.data] });
    }
  }

  noteTempo(now: number, bpm: number): void {
    if (!this.info) return;
    const last = this.tempo[this.tempo.length - 1]!;
    if (Math.abs(last.bpm - bpm) < 0.01) return;
    this.tempo.push({ t: Math.max(0, now - this.start), bpm });
  }

  /** Name track channels as they appear (a style change brings new parts). */
  nameChannel(ch: number, name: string): void {
    if (this.info && !(ch in this.info.channelNames)) this.info.channelNames[ch] = name;
  }

  /**
   * Finish at `now`: events already queued for later are dropped, and every note still sounding
   * ends at the stop. Returns null for an empty take (nothing played).
   */
  finish(now: number, name: string, recordedAt: Date): Take | null {
    const info = this.info;
    if (!info) return null;
    this.info = null;
    const end = Math.max(0, now - this.start);
    const sounding = new Set<number>();
    const kept: TakeEvent[] = [];
    const sorted = this.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).map((x) => x.e);
    for (const e of sorted) {
      if (e.t > end) continue;
      const key = ((e.data[0]! & 0x0f) << 7) | (e.data[1]! & 0x7f);
      if (isNoteOn(e.data)) sounding.add(key);
      else if (isNoteOff(e.data)) sounding.delete(key);
      kept.push(e);
    }
    if (!kept.some((e) => isNoteOn(e.data))) return null;
    for (const key of sounding) kept.push({ t: end, data: [0x80 | (key >> 7), key & 0x7f, 0] });
    return {
      name, recordedAt: recordedAt.toISOString(), durationMs: end,
      tempo: this.tempo.filter((x) => x.t <= end), timeSignature: info.timeSignature, channelNames: info.channelNames, events: kept,
    };
  }
}

/** A take read back from storage, checked; null when it is damaged. */
export function parseTake(v: unknown): Take | null {
  const t = v as Partial<Take> | null;
  const okEvent = (e: unknown) => {
    const x = e as Partial<TakeEvent> | null;
    return !!x && Number.isFinite(x.t) && Array.isArray(x.data) && x.data.length > 0 && x.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
  };
  if (!t || typeof t.name !== 'string' || typeof t.recordedAt !== 'string' || !Number.isFinite(t.durationMs)) return null;
  if (!Array.isArray(t.events) || !t.events.every(okEvent)) return null;
  if (!Array.isArray(t.tempo) || !t.tempo.length || !t.tempo.every((x) => Number.isFinite(x?.t) && Number.isFinite(x?.bpm) && x.bpm > 0)) return null;
  const ts = Array.isArray(t.timeSignature) && t.timeSignature.length === 2 ? t.timeSignature : [4, 4];
  const audio = typeof t.audio === 'string' && /^[A-Za-z0-9-]+\.wav$/.test(t.audio) ? { audio: t.audio } : {};
  return { name: t.name, recordedAt: t.recordedAt, durationMs: t.durationMs!, tempo: t.tempo, timeSignature: ts as [number, number], channelNames: t.channelNames ?? {}, events: t.events, ...audio };
}
