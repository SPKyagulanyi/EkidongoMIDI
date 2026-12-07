/**
 * Records the performance: everything sent to the sound (band, harmony, voices, mixer), plus the right
 * hand that the desktop's Rust pass-through plays directly (mirrored here, as thru.rs does it), and,
 * when the piano is the sound, the piano's own audio.
 */
import { TakeRecorder, thruEvents, type EngineStatus, type Take } from '@ekidongo/engine';
import { app } from '../app.ts';
import { onSend, rustNow } from '../bridge.ts';
import { onEngineInput } from '../engine-host.ts';
import { onFrame } from '../perform/view.ts';
import { SILENT_DB, startPianoAudio, stopPianoAudio } from './piano-audio.ts';
import { takeFileName } from './store.ts';

const recorder = new TakeRecorder();
/** The take's file, chosen at the start so its audio can be written beside it. */
let file = '';
let withAudio: Promise<boolean> = Promise.resolve(false);

export const isRecording = () => recorder.recording;
export const recordedMs = () => recorder.elapsed(rustNow());

function channelNames(s: EngineStatus): Record<number, string> {
  const c = app.engine!.settings;
  const names: Record<number, string> = {};
  for (const p of s.parts) names[p.channel - 1] = p.name;
  names[c.rightChannel - 1] = 'Right hand';
  names[c.layerChannel - 1] = 'Layer';
  names[c.leftChannel - 1] = 'Left hand';
  return names;
}

export function startRecording(): boolean {
  const e = app.engine;
  if (!e || recorder.recording) return false;
  const now = rustNow();
  const s = e.status(now);
  // Dotted-quarter beats (6/8, 12/8) are three eighths each.
  const timeSignature: [number, number] = s.quartersPerBeat === 1 ? [s.beatsPerBar, 4] : [s.beatsPerBar * 3, 8];
  recorder.begin({ now, setup: e.setupSnapshot(now), bpm: s.tempo, timeSignature, channelNames: channelNames(s) });
  file = takeFileName(new Date());
  withAudio = startPianoAudio(file.replace(/\.json$/, '.wav'));
  return true;
}

export interface Finished {
  file: string;
  take: Take;
  /** Set when the piano's audio was recorded but stayed silent. */
  silentAudio: boolean;
}

/** Stop and return the take (null when nothing was played). */
export async function stopRecording(name: string, at: Date): Promise<Finished | null> {
  const take = recorder.finish(rustNow(), name, at);
  const audio = (await withAudio) ? await stopPianoAudio().catch(() => null) : null;
  if (!take) return null;
  if (audio && audio.peakDb > SILENT_DB) take.audio = audio.file;
  return { file, take, silentAudio: !!audio && audio.peakDb <= SILENT_DB };
}

export function initCapture(): void {
  onSend((events) => recorder.add(events));
  onEngineInput((data, t) => {
    const e = app.engine;
    // With the built-in sound the engine plays the right hand itself, so onSend already has it.
    if (recorder.recording && e && !e.settings.thruInEngine) recorder.add(thruEvents(data, t, e.settings));
  });
  onFrame((s) => {
    if (!recorder.recording) return;
    recorder.noteTempo(rustNow(), s.tempo);
    for (const p of s.parts) recorder.nameChannel(p.channel - 1, p.name);
  });
}
