/** Settings › Pedals / controller: a footswitch or pad, a second input used only for controls. */
import { listen } from '@tauri-apps/api/event';
import { app } from '../app.ts';
import { connectController } from '../bridge.ts';
import { lightsOff, setLightsPort } from '../controls/lights.ts';
import { onControl, renderControls } from '../controls/panel.ts';
import { KEYS } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { savedPorts } from './devices.ts';

export const NO_CONTROLLER = '';

/** The controller to use: the open one, else the one saved from last time. */
export const wantedController = () => app.controllerPort || localStorage.getItem(KEYS.controller) || NO_CONTROLLER;

export function fillControllerList(inputs: string[]): void {
  const sel = $<HTMLSelectElement>('ctlPort');
  const keyboard = savedPorts()?.input;
  const wanted = wantedController();
  sel.replaceChildren(new Option('None', NO_CONTROLLER), ...inputs.filter((n) => n !== keyboard).map((n) => new Option(n, n)));
  sel.value = [...sel.options].some((o) => o.value === wanted) ? wanted : NO_CONTROLLER;
}

export async function useController(name: string): Promise<void> {
  const msg = $('ctlMsg');
  msg.className = 'msg';
  lightsOff();
  setLightsPort(null);
  try {
    const lights = await connectController(name || null);
    setLightsPort(lights);
    app.controllerPort = name;
    if (name) localStorage.setItem(KEYS.controller, name);
    else localStorage.removeItem(KEYS.controller);
    const lit = lights ? ' Its learned pads and buttons light up: on = playing, blinking = next.' : '';
    say(msg, name ? `Listening to ${name} for pedals and pads.${lit}` : '', !!name);
  } catch (e) {
    app.controllerPort = '';
    msg.textContent = String(e);
  }
  renderControls();
}

export function initController(): void {
  $('ctlPort').addEventListener('change', () => void useController($<HTMLSelectElement>('ctlPort').value));
  void listen<{ t: number; data: number[] }>('control-in', (e) => void onControl(e.payload.data, 'controller'));
}
