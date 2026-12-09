/**
 * The piano's own settings as the app shows them (Roland pianos; see the backend's piano.rs): their
 * ranges, how they read, and the phone remote's − / + rows. Pure, so it is tested directly.
 */
import type { PianoSetting } from '../bridge.ts';

export interface PianoValues { ambience: number; brilliance: number; keyTouch: number }

export const PIANO_SETTINGS: readonly PianoSetting[] = ['ambience', 'brilliance', 'keyTouch'];

/** The values the piano takes (the FP-30X's: Ambience 0-10, Brilliance 64 ± 10, Key Touch 0-5). */
export const PIANO_RANGE: Record<PianoSetting, readonly [number, number]> = {
  ambience: [0, 10], brilliance: [54, 74], keyTouch: [0, 5],
};

/** Brilliance is sent as 64 ± the shown value. */
export const BRILLIANCE_ZERO = 64;

export const KEY_TOUCH_NAMES = ['Fix', 'Super Light', 'Light', 'Medium', 'Heavy', 'Super Heavy'] as const;

const LABEL: Record<PianoSetting, string> = { ambience: 'Ambience', brilliance: 'Brilliance', keyTouch: 'Key Touch' };

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export function shown(setting: PianoSetting, value: number): string {
  if (setting === 'brilliance') return signed(value - BRILLIANCE_ZERO);
  if (setting === 'keyTouch') return KEY_TOUCH_NAMES[value] ?? String(value);
  return String(value);
}

export const inRange = (setting: PianoSetting, value: number) =>
  Number.isInteger(value) && value >= PIANO_RANGE[setting][0] && value <= PIANO_RANGE[setting][1];

/** One phone row: the value shown, and what − and + would send (null at the end of the range). */
export interface PianoRow { setting: PianoSetting; label: string; shown: string; down: number | null; up: number | null }

export function pianoRows(v: PianoValues | null): PianoRow[] | null {
  if (!v) return null;
  return PIANO_SETTINGS.map((setting) => {
    const value = v[setting];
    return {
      setting, label: LABEL[setting], shown: shown(setting, value),
      down: inRange(setting, value - 1) ? value - 1 : null,
      up: inRange(setting, value + 1) ? value + 1 : null,
    };
  });
}
