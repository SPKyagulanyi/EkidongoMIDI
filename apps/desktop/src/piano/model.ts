/**
 * The piano's own settings as the app shows them (Roland pianos; see the backend's piano_setting.rs):
 * their ranges, how they read, and the phone remote's − / + rows. Pure, so it is tested directly.
 * A setting the piano doesn't answer is null, and its control is hidden.
 */
import type { PianoSetting } from '../bridge.ts';

export type PianoValues = Record<PianoSetting, number | null>;

export const PIANO_SETTINGS: readonly PianoSetting[] = [
  'ambience', 'brilliance', 'keyTouch', 'masterVolume', 'metronome', 'metronomeBeat', 'metronomeVolume', 'tempo', 'headphones',
];

/** What the piano only reports (the app never writes it). */
export const READ_ONLY: readonly PianoSetting[] = ['headphones'];

/** The values the piano takes (the FP-30X's). */
export const PIANO_RANGE: Record<PianoSetting, readonly [number, number]> = {
  ambience: [0, 10], brilliance: [54, 74], keyTouch: [0, 5], masterVolume: [0, 100],
  metronome: [0, 1], metronomeBeat: [0, 5], metronomeVolume: [0, 10], tempo: [10, 500], headphones: [0, 1],
};

/** Brilliance is sent as 64 ± the shown value. */
export const BRILLIANCE_ZERO = 64;

export const KEY_TOUCH_NAMES = ['Fix', 'Super Light', 'Light', 'Medium', 'Heavy', 'Super Heavy'] as const;

/** The FP-30X's metronome beats, by index (0/4: no accent). */
export const METRONOME_BEATS = ['0/4', '2/4', '3/4', '4/4', '5/4', '6/4'] as const;

const LABEL: Record<PianoSetting, string> = {
  ambience: 'Ambience', brilliance: 'Brilliance', keyTouch: 'Key Touch', masterVolume: 'Volume',
  metronome: 'Metronome', metronomeBeat: 'Beat', metronomeVolume: 'Metronome volume', tempo: 'Tempo', headphones: 'Headphones',
};

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export function shown(setting: PianoSetting, value: number): string {
  if (setting === 'brilliance') return signed(value - BRILLIANCE_ZERO);
  if (setting === 'keyTouch') return KEY_TOUCH_NAMES[value] ?? String(value);
  if (setting === 'metronomeBeat') return METRONOME_BEATS[value] ?? String(value);
  if (setting === 'metronome') return value ? 'On' : 'Off';
  if (setting === 'metronomeVolume' && value === 0) return 'Off';
  return String(value);
}

export const inRange = (setting: PianoSetting, value: number) =>
  Number.isInteger(value) && value >= PIANO_RANGE[setting][0] && value <= PIANO_RANGE[setting][1];

/** A value the app may send: in range, and not a setting the piano only reports. */
export const canSet = (setting: PianoSetting, value: number) => !READ_ONLY.includes(setting) && inRange(setting, value);

export const HEADPHONES_NOTE = "Headphones are plugged into the piano: its speakers are off, so you and the band are heard in the headphones only.";

/** The settings the phone steps with − / +, and by how much. */
const PHONE_STEPS: readonly (readonly [PianoSetting, number])[] = [
  ['masterVolume', 5], ['ambience', 1], ['brilliance', 1], ['keyTouch', 1],
];

/** One phone row: the value shown, and what − and + would send (null at the end of the range). */
export interface PianoRow { setting: PianoSetting; label: string; shown: string; down: number | null; up: number | null }

export function pianoRows(v: PianoValues | null): PianoRow[] | null {
  if (!v) return null;
  const rows: PianoRow[] = [];
  for (const [setting, step] of PHONE_STEPS) {
    const value = v[setting];
    if (value === null) continue;
    const [min, max] = PIANO_RANGE[setting];
    rows.push({
      setting, label: LABEL[setting], shown: shown(setting, value),
      down: value > min ? Math.max(min, value - step) : null,
      up: value < max ? Math.min(max, value + step) : null,
    });
  }
  return rows.length ? rows : null;
}
