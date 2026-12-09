/**
 * Bridge between the engine (this window) and the Rust MIDI thread.
 *
 * Clock: Rust stamps time in ms since it started. We estimate the offset from performance.now()
 * with a few round trips (keeping the fastest), so every engine event is sent in Rust time.
 * Loop: every 10 ms, ask the engine for events up to now + lookahead and hand them to Rust.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { ArrangerEngine, EngineConfig, MidiEvent } from '@ekidongo/engine';
import type { BuiltinSound } from './sound.ts';

export interface Ports {
  inputs: string[];
  outputs: string[];
}

export const listPorts = () => invoke<Ports>('list_ports');
/**
 * Either may be null: no keyboard, or the built-in sound instead of a MIDI output. With the built-in
 * sound, `silence` names the keyboard's own output so its local sound is turned off (and back on later).
 */
/** Returns the connection's number (health reports name it, so an old connection's are ignored). */
export const connectPorts = (input: string | null, output: string | null, silence: string | null = null) =>
  invoke<number>('connect', { input, output, silence });
export const disconnectPorts = () => invoke<void>('disconnect');
/** The optional pedals / controller input (null closes it). Its messages arrive as "control-in". */
/** Opens the pedals / controller device; resolves to its output (for the lights), if it has one. */
export const connectController = (input: string | null) => invoke<string | null>('connect_controller', { input });
/** Phone remote: start (with its PIN), stop, and the band's state for the phone (JSON). */
export const startRemote = (pin: string) => invoke<{ url: string; qr: string }>('start_remote', { pin });
export const stopRemote = () => invoke<void>('stop_remote');
export const remoteState = (json: string) => invoke<void>('remote_state', { json });
export const controllerSend = (messages: number[][]) => invoke<void>('controller_send', { messages });
/** The piano's own settings (Roland pianos only): null when the piano does not answer. */
export type PianoSetting =
  | 'ambience' | 'brilliance' | 'keyTouch' | 'masterVolume' | 'metronome' | 'metronomeBeat' | 'metronomeVolume' | 'tempo'
  | 'headphones';
export const pianoGet = (setting: PianoSetting) => invoke<number | null>('piano_get', { setting });
export const pianoSet = (setting: PianoSetting, value: number) => invoke<void>('piano_set', { setting, value });
/** Everything that must go quiet on a panic besides the keyboard (the plugin host). */
const panicTaps: (() => void)[] = [];
export const onPanic = (f: () => void) => void panicTaps.push(f);
export const panicNow = () => {
  for (const f of panicTaps) f();
  return invoke<void>('panic');
};
export const writeSetupFile = (path: string, contents: string) => invoke<void>('write_setup_file', { path, contents });
export const readSetupFile = (path: string) => invoke<string>('read_setup_file', { path });
/** The player's saved styles as JSON texts (sent as one raw block: far faster than a list of strings). */
export async function listUserStyles(): Promise<string[]> {
  const raw = await invoke<ArrayBuffer>('list_user_styles');
  return new TextDecoder().decode(raw).split('').filter((t) => t.trim() !== '');
}
/** Audio loops: copy a chosen WAV into the styles' audio folder (returns its stored name), and read one. */
export const importLoopAudio = (path: string) => invoke<string>('import_loop_audio', { path });
export const readLoopAudio = (name: string) => invoke<ArrayBuffer>('read_loop_audio', { name });
export const saveUserStyle = (id: string, json: string) => invoke<void>('save_user_style', { id, json });
export const deleteUserStyle = (id: string) => invoke<void>('delete_user_style', { id });
/** Every style file (Yamaha, Korg, Roland) in a folder, subfolders included. */
export const listStyleFiles = (dir: string) => invoke<string[]>('list_style_files', { dir });
export const readMidiFile = async (path: string) => new Uint8Array(await invoke<number[]>('read_midi_file', { path }));
/** Installed, and bytes of an unfinished download that the next download continues from. */
export const builtinSoundfontStatus = () => invoke<{ installed: boolean; partial: number }>('builtin_soundfont_status');
export const cancelSoundfontDownload = () => invoke<void>('cancel_soundfont_download');
/** Windows' default speaker, where the built-in sound plays (null if unknown). */
export const defaultAudioOutput = () => invoke<string | null>('default_audio_output');
export const openSoundSettings = () => invoke<void>('open_sound_settings');
export const downloadBuiltinSoundfont = () => invoke<void>('download_builtin_soundfont');
/** The built-in SoundFont (no path) or one the player chose; arrives as raw bytes. */
export const readSoundfont = (path: string | null) => invoke<ArrayBuffer>('read_soundfont', { path });

let offset = 0;

/** A line for the log on this computer (see applog.rs). Never throws. */
export function logEvent(level: 'info' | 'warn' | 'error', message: string): void {
  invoke('log_event', { level, message }).catch(() => { /* not in the app shell */ });
}
export const openLogFolder = () => invoke<void>('open_log_folder');
/** Close every port and hand over to a script that restarts Windows' MIDI service, then reopens the app. */
export const restartMidiService = () => invoke<void>('restart_midi_service');
/** If this launch was opened by that script: "0" restarted, "1" would not start, "2" no permission. */
export const recoveryResult = () => invoke<string | null>('recovery_result');

/** The keyboard's connection: "lost" (unplugged or sends failing) or "back" (in Windows' list again). */
export interface MidiHealth {
  state: 'lost' | 'back';
  reason: string;
  connection: number;
}
export const onMidiHealth = (f: (h: MidiHealth) => void) => listen<MidiHealth>('midi-health', (e) => f(e.payload));

/** Estimate Rust-clock minus performance.now(), using the fastest of several round trips. */
export async function syncClock(samples = 8): Promise<{ offset: number; rttMs: number }> {
  let best = { offset: 0, rttMs: Infinity };
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    const rust = await invoke<number>('clock_now');
    const t1 = performance.now();
    if (t1 - t0 < best.rttMs) best = { offset: rust - (t0 + t1) / 2, rttMs: t1 - t0 };
  }
  offset = best.offset;
  return best;
}

/** Current time on the Rust clock. */
export const rustNow = () => performance.now() + offset;

/** Learned pedals and keys (see controls.ts): Rust keeps them from the sound. */
let consumed: number[] = new Array<number>(12).fill(0);
export function setConsumed(mask: number[]): void {
  consumed = mask;
}

export function pushThru(cfg: Readonly<EngineConfig>): Promise<void> {
  return invoke('set_thru', {
    thru: {
      splitPoint: cfg.splitPoint,
      // Full Keyboard has no split: every key passes through as melody.
      splitEnabled: cfg.splitEnabled && cfg.chordMode !== 'fullKeyboard',
      rightChannel: cfg.rightChannel,
      layerChannel: cfg.layerChannel,
      layerOn: cfg.layerOn,
      consumed,
    },
  });
}

/** When set, events play on the built-in sound instead of going to the MIDI output. */
let sound: BuiltinSound | null = null;
export function setSound(s: BuiltinSound | null): void {
  sound = s;
}

/** Bytes Rust accepts: one bad value would make it refuse the whole batch, silencing the band. */
const valid = (e: MidiEvent) => Number.isFinite(e.t) && e.data.length > 0 && e.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
let reportedBad = false;
let reportedFail = 0;

/** Everything on its way to the sound passes these (the performance recorder listens here). */
const sendTaps: ((events: readonly MidiEvent[]) => void)[] = [];
export const onSend = (f: (events: readonly MidiEvent[]) => void) => void sendTaps.push(f);

/** Where audio loop events go (the loop player); they are never sent as MIDI. */
let loopSink: ((events: MidiEvent[]) => void) | null = null;
export const setLoopSink = (f: (events: MidiEvent[]) => void) => void (loopSink = f);

/** Takes the events of parts that play through a plugin and returns the rest (see plugins/host.ts). */
let pluginSplit: ((events: MidiEvent[]) => MidiEvent[]) | null = null;
export const setPluginSplit = (f: (events: MidiEvent[]) => MidiEvent[]) => void (pluginSplit = f);

export function send(events: MidiEvent[]): void {
  if (events.length === 0) return;
  if (events.some((e) => e.audio)) {
    loopSink?.(events.filter((e) => e.audio));
    events = events.filter((e) => !e.audio);
    if (events.length === 0) return;
  }
  if (!events.every(valid)) {
    if (!reportedBad) logEvent('error', `dropped invalid MIDI events, e.g. ${JSON.stringify(events.find((e) => !valid(e)))}`);
    reportedBad = true;
    events = events.filter(valid);
    if (events.length === 0) return;
  }
  for (const f of sendTaps) f(events);
  if (pluginSplit) {
    events = pluginSplit(events);
    if (events.length === 0) return;
  }
  if (sound) return sound.send(events, rustNow());
  invoke('schedule', { events }).catch((e) => {
    console.error('[bridge] schedule failed', e);
    // Log the first failure, then at most once a minute (this runs up to 100 times a second).
    const now = performance.now();
    if (now - reportedFail > 60000) {
      reportedFail = now;
      logEvent('warn', `schedule failed: ${String(e)}`);
    }
  });
}

/**
 * Runs the engine against the Rust clock. Returns a stop function. `filter` sees every incoming
 * message first; when it returns true (a learned pedal or key), the engine never gets the message.
 */
export async function runEngine(getEngine: () => ArrangerEngine, filter: (data: number[], t: number) => boolean = () => false): Promise<() => void> {
  const unlisten: UnlistenFn = await listen<{ t: number; data: number[] }>('midi-in', (e) => {
    if (filter(e.payload.data, e.payload.t)) return;
    send(getEngine().input(e.payload.data, e.payload.t));
  });
  const timer = setInterval(() => send(getEngine().tick(rustNow())), 10);
  // Re-sync the clock now and then (drift between the two clocks is tiny, but free to correct).
  const resync = setInterval(() => void syncClock(4), 30000);
  return () => {
    clearInterval(timer);
    clearInterval(resync);
    unlisten();
  };
}
/** A song sheet file the player chose, as text. */
export const readSheetFile = (path: string) => invoke<string>('read_sheet_file', { path });
