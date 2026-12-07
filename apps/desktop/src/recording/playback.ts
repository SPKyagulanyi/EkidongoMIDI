/**
 * Plays a take back through the sound, at the times it was recorded. The band stops first (the take
 * already holds it); afterwards the current style's sounds are set up again.
 */
import type { MidiEvent, Take } from '@ekidongo/engine';
import { app, command } from '../app.ts';
import { panicNow, rustNow, send } from '../bridge.ts';

/** How far ahead events are handed to the scheduler, and how often. */
const AHEAD_MS = 250;
const EVERY_MS = 50;

let timer: ReturnType<typeof setInterval> | null = null;
let startAt = 0;
let next = 0;
let playing: Take | null = null;
/** Which take is playing (its file), so a list read again from disk still knows. */
let playingId: string | null = null;
let onEnd: (() => void) | null = null;

export const playingTake = () => playing;
export const playingFile = () => (playing ? playingId : null);
export const playedMs = () => (playing ? Math.min(playing.durationMs, Math.max(0, rustNow() - startAt)) : 0);

function pump(): void {
  const take = playing;
  if (!take) return;
  const now = rustNow();
  const out: MidiEvent[] = [];
  while (next < take.events.length && startAt + take.events[next]!.t <= now + AHEAD_MS) {
    const e = take.events[next++]!;
    out.push({ t: startAt + e.t, data: e.data });
  }
  send(out);
  if (next >= take.events.length && now >= startAt + take.durationMs) stopPlayback();
}

export function playTake(file: string, take: Take, ended: () => void): void {
  stopPlayback();
  if (app.engine?.status(rustNow()).running) command({ type: 'stop' });
  playing = take;
  playingId = file;
  onEnd = ended;
  startAt = rustNow() + 100;
  next = 0;
  pump();
  timer = setInterval(pump, EVERY_MS);
}

/**
 * Stop at once, like Reset sound: notes already handed to the scheduler (up to AHEAD_MS ahead) are
 * dropped, and every channel is silenced, sustain pedal included. Ending only the notes sent so far
 * was not enough: queued notes and pedal presses still played after the stop and rang on.
 * The reset also clears the controllers, so the style's sounds are set up again after it.
 */
export function stopPlayback(): void {
  if (!playing) return;
  if (timer) clearInterval(timer);
  timer = null;
  playing = null;
  app.sound?.panic();
  void panicNow().catch(() => undefined).finally(() => app.engine?.resendSetup(rustNow() + 1));
  const done = onEnd;
  onEnd = null;
  done?.();
}
