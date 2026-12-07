/**
 * The piano's own sound over USB (the FP-30X shows up in Windows as "Line (Roland Digital Piano)"),
 * recorded by Rust (audio_capture.rs) to a WAV beside the take: exactly what the player heard.
 */
import { invoke } from '@tauri-apps/api/core';
import { app } from '../app.ts';

export interface CaptureInfo {
  file: string;
  device: string;
  seconds: number;
  peakDb: number;
}

/** Below this the recording is silence (the piano's audio is not reaching the computer). */
export const SILENT_DB = -70;

/** The piano's audio input is named after its MIDI port; null with the built-in sound or no keyboard. */
export function pianoAudioHint(): string | null {
  return app.sound === null && app.connectedPort ? app.connectedPort : null;
}

/** Start recording the piano's audio as `file` (a .wav name). False when it has no audio input. */
export async function startPianoAudio(file: string): Promise<boolean> {
  const hint = pianoAudioHint();
  if (!hint) return false;
  try {
    await invoke<string>('start_audio_capture', { hint, file });
    return true;
  } catch (e) {
    console.warn('[recording] no piano audio:', e);
    return false;
  }
}

export const stopPianoAudio = () => invoke<CaptureInfo | null>('stop_audio_capture');

/** Copy a take's recorded audio to a path the player chose. */
export const copyTakeAudio = (file: string, path: string) => invoke<void>('copy_take_audio', { file, path });
