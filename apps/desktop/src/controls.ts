/**
 * Pedals, pads and buttons that run app actions: MIDI learn.
 *
 * Two devices can send controls:
 * - the keyboard you play: only its extra pedals (soft, middle), buttons and program changes. Its keys
 *   always play music and its damper always sustains, so neither is ever learned;
 * - an optional pedals / controller device (a USB footswitch or pad): anything on it can be learned,
 *   and it never makes sound.
 *
 * - Learning takes the next control the player presses. A CC counts once it goes past the middle (64),
 *   so a half-pedal that is only touched lightly is not learned. A pedal whose first message is 0 is a
 *   reversed one (it sends 0 when pressed, 127 when let go): pedals at rest send nothing.
 * - A CC presses at 64 and up, and must fall below 32 before it presses again, so a continuous pedal
 *   fires once per press.
 * - A learned control triggers only from its own device and channel (the FP-30X sends some messages
 *   on two channels), but on the keyboard its messages on every channel are kept from the sound.
 */

export type ControlDevice = 'keyboard' | 'controller';

export const CONTROL_ACTIONS = [
  'startStop', 'syncStart', 'acmp', 'nextMain', 'prevMain', 'fill', 'break', 'intro', 'ending',
  'mainA', 'mainB', 'mainC', 'mainD', 'tapTempo', 'fade', 'nextSong', 'prevSong', 'reset',
  'sheetNext', 'sheetPrev', 'stageView', 'harmony', 'record', 'chart',
] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export const ACTION_NAMES: Record<ControlAction, string> = {
  startStop: 'Start / Stop',
  syncStart: 'Sync Start on / off',
  acmp: 'ACMP on / off',
  nextMain: 'Next Main',
  prevMain: 'Previous Main',
  fill: 'Fill',
  break: 'Break',
  intro: 'Intro',
  ending: 'Ending',
  mainA: 'Main A',
  mainB: 'Main B',
  mainC: 'Main C',
  mainD: 'Main D',
  tapTempo: 'Tap tempo',
  fade: 'Fade In / Fade Out',
  nextSong: 'Next song',
  prevSong: 'Previous song',
  reset: 'Reset sound',
  sheetNext: 'Sheet: next line',
  sheetPrev: 'Sheet: previous line',
  stageView: 'Stage view on / off',
  harmony: 'Harmony on / off',
  record: 'Record a take: start / stop',
  chart: 'Play the song chart: start / stop',
};

export type ControlKind = 'cc' | 'note' | 'pc';
export interface Trigger {
  kind: ControlKind;
  /** 0-15. */
  channel: number;
  /** Controller, note or program number. */
  number: number;
  /** A CC pedal that sends a low value when pressed. */
  reversed?: boolean;
  /** Where it comes from (absent: the keyboard). */
  device?: 'controller';
}
export type ControlMap = Partial<Record<ControlAction, Trigger>>;

export const DAMPER = 64;
/** Controllers never learned: bank select (sent with every voice change) and channel mode messages. */
const NEVER = new Set([0, 32, 120, 121, 122, 123, 124, 125, 126, 127]);
/** On the keyboard, the damper is never learned either: it must keep sustaining notes. */
const learnable = (device: ControlDevice, cc: number) => !NEVER.has(cc) && !(device === 'keyboard' && cc === DAMPER);
const deviceOf = (t: Trigger): ControlDevice => t.device ?? 'keyboard';
const KIND_INDEX: Record<ControlKind, number> = { note: 0, cc: 1, pc: 2 };

export interface Handled {
  /** Keep this message from the engine and the sound. */
  consumed: boolean;
  action?: ControlAction;
  /** Learning finished with this message. */
  learned?: ControlAction;
  /** While learning, the keyboard's damper pedal was pressed: it stays a sustain pedal. */
  damper?: boolean;
  /** While learning, a key of the keyboard was pressed: keys always play music. */
  key?: boolean;
}

export function describeTrigger(t: Trigger): string {
  const where = t.device === 'controller' ? 'pedals / controller' : 'keyboard';
  const ch = `channel ${t.channel + 1}`;
  if (t.kind === 'note') return `Pad ${noteLabel(t.number)}, ${ch} (${where})`;
  if (t.kind === 'pc') return `Program ${t.number + 1}, ${ch} (${where})`;
  // Footswitches often send the damper's number; only on the keyboard is it really the damper.
  const names: Record<number, string> = t.device === 'controller'
    ? { 64: 'Footswitch' }
    : { 66: 'Middle pedal', 67: 'Soft pedal', 1: 'Mod wheel', 4: 'Foot controller', 11: 'Expression pedal' };
  return `${names[t.number] ?? `Controller ${t.number}`}${t.reversed ? ' (reversed)' : ''}, ${ch} (${where})`;
}

function noteLabel(n: number): string {
  return `${['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][n % 12]}${Math.floor(n / 12) - 1}`;
}

/** The parts of a message that controls care about, or null. */
function parse(data: readonly number[]): { kind: ControlKind; channel: number; number: number; value: number; noteOff: boolean } | null {
  const status = data[0] ?? 0;
  const type = status & 0xf0;
  const channel = status & 0x0f;
  const number = data[1] ?? 0;
  const value = data[2] ?? 0;
  if (type === 0x90 || type === 0x80) return { kind: 'note', channel, number, value, noteOff: type === 0x80 || value === 0 };
  if (type === 0xb0 && data.length >= 3) return { kind: 'cc', channel, number, value, noteOff: false };
  if (type === 0xc0 && data.length >= 2) return { kind: 'pc', channel, number, value: 0, noteOff: false };
  return null;
}

export class Controls {
  private map: ControlMap;
  private learning: ControlAction | null = null;
  /** CCs currently held down, by "device:channel:number". */
  private held = new Set<string>();

  constructor(map: ControlMap = {}) {
    this.map = { ...map };
  }

  get assignments(): Readonly<ControlMap> {
    return this.map;
  }

  get learningAction(): ControlAction | null {
    return this.learning;
  }

  /** Start learning for an action (null cancels). */
  learn(action: ControlAction | null): void {
    this.learning = action;
  }

  clear(action: ControlAction): void {
    delete this.map[action];
  }

  /**
   * Called for every incoming message, with the device it came from. While learning, controls are
   * captured; otherwise a learned control runs its action. `consumed` keeps a keyboard message from the
   * engine and the sound (the controller device never reaches them anyway).
   */
  handle(data: readonly number[], device: ControlDevice = 'keyboard'): Handled {
    const m = parse(data);
    if (!m) return { consumed: false };
    // The keyboard's keys always play music.
    if (device === 'keyboard' && m.kind === 'note') {
      return this.learning && !m.noteOff ? { consumed: false, key: true } : { consumed: false };
    }
    if (this.learning) {
      const learned = this.tryLearn(m, device);
      if (learned) return { consumed: true, learned };
      if (m.kind === 'cc' && !learnable(device, m.number)) {
        return device === 'keyboard' && m.number === DAMPER && m.value >= 64 ? { consumed: false, damper: true } : { consumed: false };
      }
      return { consumed: true }; // a pedal on its way down while it is being learned
    }
    if (device === 'keyboard' && !this.isConsumed(m.kind, m.number)) return { consumed: false };
    const action = this.actionFor(m, device);
    return action ? { consumed: true, action } : { consumed: true };
  }

  /** The keyboard's learned (kind, number), as a bit mask for the MIDI thread: 12 words, notes, CCs, programs. */
  consumedMask(): number[] {
    const mask = new Array<number>(12).fill(0);
    for (const tr of Object.values(this.map)) {
      if (!tr || tr.device) continue;
      const bit = KIND_INDEX[tr.kind] * 128 + tr.number;
      mask[bit >> 5]! |= 1 << (bit & 31);
    }
    return mask.map((w) => w >>> 0);
  }

  private isConsumed(kind: ControlKind, number: number): boolean {
    return Object.values(this.map).some((tr) => tr && !tr.device && tr.kind === kind && tr.number === number);
  }

  private actionFor(m: NonNullable<ReturnType<typeof parse>>, device: ControlDevice): ControlAction | undefined {
    const entry = (Object.entries(this.map) as [ControlAction, Trigger][]).find(
      ([, tr]) => deviceOf(tr) === device && tr.kind === m.kind && tr.number === m.number && tr.channel === m.channel,
    );
    if (!entry) return undefined;
    const [action, tr] = entry;
    if (m.kind === 'pc') return action;
    if (m.kind === 'note') return m.noteOff ? undefined : action;
    const key = `${device}:${m.channel}:${m.number}`;
    const level = tr.reversed ? 127 - m.value : m.value;
    if (this.held.has(key)) {
      if (level < 32) this.held.delete(key);
      return undefined;
    }
    if (level >= 64) {
      this.held.add(key);
      return action;
    }
    return undefined;
  }

  private tryLearn(m: NonNullable<ReturnType<typeof parse>>, device: ControlDevice): ControlAction | null {
    const base = { channel: m.channel, number: m.number, ...(device === 'controller' && { device: 'controller' as const }) };
    if (m.kind === 'note') return m.noteOff ? null : this.assign({ kind: 'note', ...base });
    if (m.kind === 'pc') return this.assign({ kind: 'pc', ...base });
    if (!learnable(device, m.number)) return null;
    if (m.value === 0) return this.assign({ kind: 'cc', ...base, reversed: true });
    if (m.value >= 64) return this.assign({ kind: 'cc', ...base });
    return null; // a pedal on its way down: wait until it passes the middle
  }

  private assign(trigger: Trigger): ControlAction {
    const action = this.learning!;
    // One control runs one action: take it away from any other action first.
    for (const [a, tr] of Object.entries(this.map) as [ControlAction, Trigger][]) {
      if (deviceOf(tr) === deviceOf(trigger) && tr.kind === trigger.kind && tr.number === trigger.number && tr.channel === trigger.channel) delete this.map[a];
    }
    this.map[action] = trigger;
    this.learning = null;
    // The press that taught it is still held: its release must not count as a new press.
    if (trigger.kind === 'cc') this.held.add(`${deviceOf(trigger)}:${trigger.channel}:${trigger.number}`);
    return action;
  }
}

/** Learned controls stored on this computer. Bad or old data is ignored. */
export function loadControls(storage: Pick<Storage, 'getItem'>, key: string): ControlMap {
  try {
    const raw: unknown = JSON.parse(storage.getItem(key) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const map: ControlMap = {};
    for (const a of CONTROL_ACTIONS) {
      const tr = (raw as Record<string, unknown>)[a] as Partial<Trigger> | undefined;
      if (!tr || !['cc', 'note', 'pc'].includes(tr.kind as string)) continue;
      const ok = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
      if (!ok(tr.channel, 15) || !ok(tr.number, 127)) continue;
      const device: ControlDevice = tr.device === 'controller' ? 'controller' : 'keyboard';
      // Earlier versions could learn the keyboard's keys and damper: those always play music now.
      if (device === 'keyboard' && tr.kind === 'note') continue;
      if (tr.kind === 'cc' && !learnable(device, tr.number!)) continue;
      map[a] = {
        kind: tr.kind as ControlKind, channel: tr.channel!, number: tr.number!,
        ...(tr.reversed && { reversed: true }), ...(device === 'controller' && { device: 'controller' as const }),
      };
    }
    return map;
  } catch {
    return {};
  }
}
