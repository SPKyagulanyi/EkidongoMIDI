/**
 * Controller lights, live: about 20 times a second the learned buttons on the pedals / controller
 * device are brought up to date (a timer, not the screen's frames, so they keep going while the
 * window is in the background). On = playing, blink = queued. Can be switched off in Settings.
 */
import type { ControlAction } from '../controls.ts';
import { status } from '../app.ts';
import { controllerSend } from '../bridge.ts';
import { KEYS } from '../storage.ts';
import { $ } from '../ui/dom.ts';
import { learnedControls } from './panel.ts';
import { LightSender, lightsFor } from './lights-model.ts';

const TICK_MS = 50;
/** Blink: lit for one half of this, dark for the other. */
const BLINK_MS = 500;

const sender = new LightSender();
/** The controller's output, open for lights (empty: it has none). */
let lightsPort = '';
const enabled = () => localStorage.getItem(KEYS.controllerLights) !== 'off';

/** On/off states that live outside the band (record, stage view), given by those features. */
const extraStates = new Map<ControlAction, () => boolean>();
export const lightState = (a: ControlAction, isOn: () => boolean) => void extraStates.set(a, isOn);

const send = (msgs: number[][]) => {
  if (msgs.length) void controllerSend(msgs).catch(() => { /* the device left: its lights went with it */ });
};

function tick(): void {
  if (!lightsPort || !enabled()) return;
  const s = status();
  if (!s) return;
  const extra = Object.fromEntries([...extraStates].map(([a, f]) => [a, f()]));
  send(sender.update(learnedControls(), lightsFor(s, extra), performance.now() % BLINK_MS < BLINK_MS / 2));
}

/** Darken the device's lights (before it is closed or switched). */
export function lightsOff(): void {
  if (lightsPort) send(sender.allOff());
}

/** The controller was (re)opened; `output` is its output for lights, if it has one. */
export function setLightsPort(output: string | null): void {
  lightsPort = output ?? '';
  sender.reset();
}

export const hasLights = () => !!lightsPort;

export function initLights(): void {
  const box = $<HTMLInputElement>('ctlLights');
  box.checked = enabled();
  box.addEventListener('change', () => {
    if (!box.checked) lightsOff();
    localStorage.setItem(KEYS.controllerLights, box.checked ? 'on' : 'off');
    sender.reset();
  });
  window.setInterval(tick, TICK_MS);
}
