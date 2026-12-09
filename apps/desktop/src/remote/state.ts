/**
 * Phone remote: the band's state as the phone page shows it (sent to Rust as JSON a few times a
 * second), and the actions the phone may ask for. Pure, so it is tested directly.
 */
import type { EngineStatus } from '@ekidongo/engine';
import { CONTROL_ACTIONS, type ControlAction } from '../controls.ts';
import { lightsFor, type Light } from '../controls/lights-model.ts';
import { sectionName } from '../perform/section-names.ts';
import { canSet, pianoRows, PIANO_SETTINGS, type PianoRow, type PianoValues } from '../piano/model.ts';
import type { PianoSetting } from '../bridge.ts';

/** What the phone has buttons for (registrations come as "reg" with a number). */
export const PHONE_ACTIONS: readonly ControlAction[] = [
  'startStop', 'syncStart', 'acmp', 'mainA', 'mainB', 'mainC', 'mainD', 'intro', 'fill', 'break', 'ending',
  'fade', 'tapTempo', 'reset', 'prevSong', 'nextSong',
];

export interface PhoneState {
  ready: true;
  style: string;
  running: boolean;
  section: string;
  next: string;
  chord: string;
  tempo: number;
  beat: number;
  beatsPerBar: number;
  lights: Partial<Record<ControlAction, Light>>;
  /** Section buttons this style has. */
  available: Partial<Record<ControlAction, boolean>>;
  /** The 8 registration names (null: empty). */
  regs: (string | null)[];
  song: { title: string; pos: number; count: number } | null;
  /** The piano's own settings as − / + rows; null when the piano doesn't answer. */
  piano: PianoRow[] | null;
  /** The piano's metronome, on or off; null when the piano doesn't answer. */
  metronome: boolean | null;
  /** Headphones are plugged into the piano (its speakers are off). */
  headphones: boolean;
}

export interface PhoneContext {
  regs: readonly ({ name: string } | null)[];
  song: { title: string; pos: number; count: number } | null;
  piano?: PianoValues | null;
  /** Record and stage view states (the phone shows none yet, but lights stay consistent). */
  extra?: Partial<Record<ControlAction, boolean>>;
}

export function phoneState(s: EngineStatus, ctx: PhoneContext): PhoneState {
  const all = lightsFor(s, ctx.extra);
  const lights = Object.fromEntries(PHONE_ACTIONS.map((a) => [a, all[a]])) as Partial<Record<ControlAction, Light>>;
  const has = (prefix: string) => s.available.some((x) => x.startsWith(prefix));
  return {
    ready: true,
    style: s.styleName,
    running: s.running,
    section: s.fading ? `Fading ${s.fading}` : s.running ? sectionName(s.section) : s.syncStart ? 'Waiting for your left hand' : 'Stopped',
    next: s.queue.length ? `Next: ${s.queue.map(sectionName).join(' → ')}` : '',
    chord: s.chord,
    tempo: s.tempo,
    beat: s.beat,
    beatsPerBar: s.beatsPerBar,
    lights,
    available: {
      mainA: s.available.includes('mainA'), mainB: s.available.includes('mainB'),
      mainC: s.available.includes('mainC'), mainD: s.available.includes('mainD'),
      intro: has('intro'), fill: has('fill'), break: has('break'), ending: has('ending'),
    },
    regs: Array.from({ length: 8 }, (_, i) => ctx.regs[i]?.name ?? null),
    song: ctx.song,
    piano: pianoRows(ctx.piano ?? null),
    metronome: ctx.piano?.metronome == null ? null : ctx.piano.metronome === 1,
    headphones: ctx.piano?.headphones === 1,
  };
}

export type PhoneRequest =
  | { kind: 'action'; action: ControlAction }
  | { kind: 'reg'; index: number }
  | { kind: 'piano'; setting: PianoSetting; value: number };

/** What a phone's request means, or null for anything it may not do. */
export function readPhoneRequest(r: { action: string; n?: number }): PhoneRequest | null {
  if (r.action === 'reg') return Number.isInteger(r.n) && r.n! >= 0 && r.n! < 8 ? { kind: 'reg', index: r.n! } : null;
  const setting = PIANO_SETTINGS.find((s) => s === r.action);
  if (setting) return r.n !== undefined && canSet(setting, r.n) ? { kind: 'piano', setting, value: r.n } : null;
  const a = r.action as ControlAction;
  return CONTROL_ACTIONS.includes(a) && PHONE_ACTIONS.includes(a) ? { kind: 'action', action: a } : null;
}

/** A new random PIN of 4 digits. */
export function newPin(random: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0]!): string {
  return String(random() % 10000).padStart(4, '0');
}
