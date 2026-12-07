/** Settings › Devices: the keyboard and sound lists, and the devices saved from last time. */
import { app, BUILTIN, BUILTIN_LABEL, NO_KEYBOARD } from '../app.ts';
import { listPorts, type Ports } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { KEYS, readJson } from '../storage.ts';
import { $ } from '../ui/dom.ts';
import { fillControllerList } from './controller.ts';

export interface SavedPorts { input: string; output: string }

export const savedPorts = (): SavedPorts | null => readJson<SavedPorts | null>(KEYS.ports, null);

/** Both saved devices are in Windows' list (or need no port). */
export const savedDevicesPresent = (ports: Ports, saved: SavedPorts) =>
  (saved.input === NO_KEYBOARD || ports.inputs.includes(saved.input)) && (saved.output === BUILTIN || ports.outputs.includes(saved.output));

const NO_KEYBOARD_CHOICE: [string, string] = [NO_KEYBOARD, 'No keyboard: play chords on the screen'];
const BUILTIN_CHOICE: [string, string] = [BUILTIN, `${BUILTIN_LABEL} (this computer)`];

/** Fill a device list; `extra` is the non-port choice, put first when there are no ports. */
function fill(sel: HTMLSelectElement, names: string[], preferred: string | undefined, extra: [string, string], where: 'start' | 'end'): void {
  sel.innerHTML = '';
  const opts = names.map((n) => new Option(n, n));
  const x = new Option(extra[1], extra[0]);
  for (const o of where === 'start' ? [x, ...opts] : [...opts, x]) sel.add(o);
  // Windows' own "Microsoft GS Wavetable Synth" lags and sounds thin: never the first choice.
  const usable = opts.filter((o) => !/microsoft gs wavetable/i.test(o.value));
  if (where === 'end' && usable.length === 0) sel.prepend(x);
  const pick = [...sel.options].find((o) => o.value === preferred) ?? usable.find((o) => /roland|piano|keyboard/i.test(o.value)) ?? (usable.length ? usable[0] : x);
  if (pick) pick.selected = true;
}

export async function refreshPorts(): Promise<Ports> {
  const msg = $('connectMsg');
  const saved = savedPorts();
  try {
    const ports = await listPorts();
    fill($('inPort'), ports.inputs, saved?.input, NO_KEYBOARD_CHOICE, 'end');
    fill($('outPort'), ports.outputs, saved?.output, BUILTIN_CHOICE, ports.outputs.length ? 'end' : 'start');
    fillControllerList(ports.inputs);
    msg.className = 'msg';
    msg.textContent = ports.outputs.length || ports.inputs.length
      ? (app.connectedPort ? `Connected to ${app.connectedPort}.` : '')
      : 'No MIDI devices found. You can still play: choose "No keyboard" and "Built-in sound", then Connect.';
    if (app.connectedPort) msg.className = 'msg ok';
    return ports;
  } catch (e) {
    reportError(e, { step: 'list-ports' });
    // Built-in sound and the chord pad still work without any MIDI device.
    fill($('inPort'), [], saved?.input, NO_KEYBOARD_CHOICE, 'end');
    fill($('outPort'), [], saved?.output, BUILTIN_CHOICE, 'start');
    msg.textContent = `Could not list MIDI devices: ${String(e)}`;
    return { inputs: [], outputs: [] };
  }
}
