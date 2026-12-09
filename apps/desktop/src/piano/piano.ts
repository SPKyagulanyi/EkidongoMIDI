/**
 * The piano's settings as last known: read from it, written by the app (Settings or the phone), or
 * reported by the piano when they change on it. Null while no piano answers.
 */
import { listen } from '@tauri-apps/api/event';
import { pianoGet, pianoSet, type PianoSetting } from '../bridge.ts';
import { inRange, PIANO_SETTINGS, type PianoValues } from './model.ts';

let values: PianoValues | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

export const pianoValues = (): PianoValues | null => values;

export function onPianoChange(f: () => void): void {
  listeners.add(f);
}

/** Ask the piano for all its settings (after connecting, or opening Settings). */
export async function readPiano(): Promise<PianoValues | null> {
  try {
    const [ambience, brilliance, keyTouch] = await Promise.all([pianoGet('ambience'), pianoGet('brilliance'), pianoGet('keyTouch')]);
    values = ambience === null || brilliance === null || keyTouch === null ? null : { ambience, brilliance, keyTouch };
  } catch {
    values = null; // not connected, or not in the app shell
  }
  changed();
  return values;
}

/** Change one setting on the piano. Throws when the piano can't be reached. */
export async function setPiano(setting: PianoSetting, value: number): Promise<void> {
  if (!inRange(setting, value)) return;
  await pianoSet(setting, value);
  if (values) values = { ...values, [setting]: value };
  changed();
}

/** The piano reports a change made on it (or by Roland's app). */
export function initPianoReports(): void {
  void listen<{ setting: PianoSetting; value: number }>('piano-setting', ({ payload: { setting, value } }) => {
    if (!values || !PIANO_SETTINGS.includes(setting)) return;
    values = { ...values, [setting]: value };
    changed();
  }).catch(() => {});
}
