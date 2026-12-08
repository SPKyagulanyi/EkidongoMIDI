/**
 * Controller lights: which learned buttons on the pedals / controller device should be lit, and the
 * messages that light them. On = playing (or switched on), blink = queued for the next bar line.
 *
 * A pad learned from a note is lit with that note (velocity 127 on, 0 off), a button learned from a
 * CC with that CC (127 / 0): the way pad controllers expect it. Program changes have no light, and
 * the keyboard's own controls get none (a CC sent back to the piano could change its sound).
 */
import type { EngineStatus } from '@ekidongo/engine';
import { CONTROL_ACTIONS, type ControlAction, type ControlMap, type Trigger } from '../controls.ts';

export type Light = 'on' | 'off' | 'blink';

export type LightStatus = Pick<EngineStatus, 'running' | 'section' | 'queue' | 'syncStart' | 'accompaniment' | 'fading' | 'song'>
  & { harmony: Pick<EngineStatus['harmony'], 'on'> };

/** Section actions and the section ids they stand for (prefixes: fill, fill2… all count as Fill). */
const SECTIONS: Partial<Record<ControlAction, string>> = {
  mainA: 'mainA', mainB: 'mainB', mainC: 'mainC', mainD: 'mainD',
  fill: 'fill', break: 'break', intro: 'intro', ending: 'ending',
};

const onOff = (b: boolean): Light => (b ? 'on' : 'off');

/** The light for every action, from the band's status and the app's own on/off states (record, stage view). */
export function lightsFor(s: LightStatus, extra: Partial<Record<ControlAction, boolean>> = {}): Record<ControlAction, Light> {
  const lights = Object.fromEntries(CONTROL_ACTIONS.map((a) => [a, onOff(!!extra[a])])) as Record<ControlAction, Light>;
  for (const [a, id] of Object.entries(SECTIONS) as [ControlAction, string][]) {
    const exact = a.startsWith('main');
    const match = (x: string) => (exact ? x === id : x.startsWith(id));
    lights[a] = s.running && match(s.section) ? 'on' : s.queue.some(match) ? 'blink' : 'off';
  }
  lights.startStop = s.running ? 'on' : s.syncStart ? 'blink' : 'off';
  lights.syncStart = onOff(s.syncStart);
  lights.acmp = onOff(s.accompaniment);
  lights.fade = onOff(s.fading !== null);
  lights.harmony = onOff(s.harmony.on);
  lights.chart = onOff(s.song !== null);
  return lights;
}

/** The message that lights (or darkens) a learned control, or null when it cannot have a light. */
export function lightMessage(tr: Trigger, lit: boolean): number[] | null {
  if (tr.device !== 'controller') return null;
  const v = lit ? 127 : 0;
  if (tr.kind === 'note') return [0x90 | tr.channel, tr.number, v];
  if (tr.kind === 'cc') return [0xb0 | tr.channel, tr.number, v];
  return null;
}

const keyOf = (m: number[]) => `${m[0]! & 0xf0}:${m[0]! & 0x0f}:${m[1]}`;

/** Remembers what is lit on the device, so only changes are sent. */
export class LightSender {
  private lit = new Map<string, number[]>();

  /** Messages that bring the device to these lights; `blinkOn` is the blink's current half. */
  update(map: ControlMap, lights: Record<ControlAction, Light>, blinkOn: boolean): number[][] {
    const want = new Map<string, number[]>();
    for (const [a, tr] of Object.entries(map) as [ControlAction, Trigger][]) {
      const light = lights[a];
      const msg = lightMessage(tr, light === 'on' || (light === 'blink' && blinkOn));
      if (!msg) continue;
      const k = keyOf(msg);
      // Two actions never share a control, but keep "lit" if one does.
      if (!want.has(k) || msg[2]) want.set(k, msg);
    }
    const out: number[][] = [];
    for (const [k, msg] of want) {
      const was = this.lit.get(k);
      if (!was || was[2] !== msg[2]) out.push(msg);
    }
    for (const [k, msg] of this.lit) {
      if (!want.has(k) && msg[2]) out.push([msg[0]!, msg[1]!, 0]); // a control that was cleared or relearned
    }
    this.lit = want;
    return out;
  }

  /** Messages that darken everything lit (before closing the device, or turning lights off). */
  allOff(): number[][] {
    const out = [...this.lit.values()].filter((m) => m[2]).map((m) => [m[0]!, m[1]!, 0]);
    this.lit.clear();
    return out;
  }

  /** Forget what was sent (a newly opened device starts dark and gets everything again). */
  reset(): void {
    this.lit.clear();
  }
}
