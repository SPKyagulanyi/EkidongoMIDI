/**
 * A keyboard plugged in while the app is open: connect to it when nothing is connected, otherwise
 * offer it in a small banner (or, if the player chose so in Settings, switch to it by itself while
 * the band is stopped). The decision itself is in new-keyboard-rule.ts.
 */
import { listen } from '@tauri-apps/api/event';
import { app, BUILTIN, status } from '../app.ts';
import { listPorts, logEvent } from '../bridge.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $, el } from '../ui/dom.ts';
import { connect } from './connect.ts';
import { savedPorts } from './devices.ts';
import { decidePlugIn, SWITCH_MODES, type SwitchMode } from './new-keyboard-rule.ts';
import './new-keyboard.css';

interface Added { inputs: string[]; outputs: string[] }

const mode = (): SwitchMode => {
  const m = readJson<string>(KEYS.keyboardSwitch, 'ask');
  return (SWITCH_MODES as readonly string[]).includes(m) ? (m as SwitchMode) : 'ask';
};

let banner: HTMLElement | null = null;
function closeBanner(): void {
  banner?.remove();
  banner = null;
}

function offer(input: string, output: string): void {
  closeBanner();
  const use = el('button', { className: 'primary', textContent: 'Use it' });
  const no = el('button', { className: 'secondary', textContent: 'Not now' });
  use.addEventListener('click', () => { closeBanner(); void connect(input, output, { auto: true }); });
  no.addEventListener('click', closeBanner);
  banner = el('div', { className: 'plug-banner', role: 'alert' },
    el('span', { textContent: `New keyboard plugged in: ${input}. Play on it?` }), use, no);
  document.body.append(banner);
  setTimeout(() => { if (banner?.contains(use)) closeBanner(); }, 30000);
}

async function onAdded(added: Added): Promise<void> {
  const saved = savedPorts();
  const outputs = (await listPorts()).outputs;
  const d = decidePlugIn({
    added: added.inputs, outputs,
    input: app.connectedPort ? saved?.input ?? '' : '', output: app.connectedPort ? saved?.output ?? '' : '',
    controller: app.controllerPort, connected: !!app.connectedPort && !app.noKeyboard,
    bandRunning: status()?.running ?? false, mode: mode(), builtin: BUILTIN,
  });
  if (d.action === 'none') return;
  logEvent('info', `keyboard plugged in: ${d.input} (${d.action})`);
  if (d.action === 'ask') offer(d.input, d.output);
  else void connect(d.input, d.output, { auto: true });
}

export function initNewKeyboard(): void {
  const sel = $<HTMLSelectElement>('plugMode');
  sel.value = mode();
  sel.addEventListener('change', () => writeJson(KEYS.keyboardSwitch, sel.value));
  void listen<Added>('midi-ports-added', (e) => void onAdded(e.payload));
}
