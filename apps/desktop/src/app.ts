/**
 * State shared by the screens: the engine, the connection and the built-in sound. Each feature
 * module keeps its own state; only what several of them read lives here.
 */
import type { ArrangerEngine, EngineCommand, EngineStatus } from '@ekidongo/engine';
import { rustNow } from './bridge.ts';
import { loadLibrary, saveLibrary } from './library.ts';
import type { BuiltinSound } from './sound.ts';

/** Choices in the device lists that aren't MIDI ports. */
export const NO_KEYBOARD = '\u0000none';
export const BUILTIN = '\u0000builtin';
export const BUILTIN_LABEL = 'Built-in sound';

export const app = {
  engine: null as ArrangerEngine | null,
  /** The engine loop runs (it starts with the first connection and never stops). */
  engineRunning: false,
  /** Name shown for the sound output; empty while not connected. */
  connectedPort: '',
  /** Playing with no keyboard: the chord pad and the computer keys are the keyboard. */
  noKeyboard: false,
  /** The pedals / controller input, '' for none. */
  controllerPort: '',
  /** The built-in synth, when it is the sound output. */
  sound: null as BuiltinSound | null,
  /** Changing style or registration keeps the tempo. */
  tempoLock: false,
  /** Registrations and set lists. */
  lib: loadLibrary(),
};

export const status = (): EngineStatus | null => (app.engine ? app.engine.status(rustNow()) : null);

export function command(cmd: EngineCommand): void {
  app.engine?.command(cmd, rustNow());
}

/** Save registrations and set lists. */
export function persist(): void {
  saveLibrary(app.lib);
}
