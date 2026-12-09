/** Connect to a keyboard and a sound output (a MIDI port or the built-in sound). */
import { app, BUILTIN, BUILTIN_LABEL, NO_KEYBOARD } from '../app.ts';
import { connectPorts, listPorts, logEvent, syncClock } from '../bridge.ts';
import { startEngine } from '../engine-host.ts';
import { reportError } from '../observability.ts';
import { computerKeys } from '../perform/keys.ts';
import { startSound, stopSound } from '../sound/builtin.ts';
import { refreshSoundPanel } from '../sound/panel.ts';
import { refreshPianoPanel } from '../piano/panel.ts';
import { KEYS, writeJson } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { showPage } from '../ui/pages.ts';
import { hasUpdate } from '../updates.ts';
import { NO_CONTROLLER, useController } from './controller.ts';
import { currentHealth, setConnectionId, setHealth } from './health.ts';

/**
 * Connects run one at a time. Opening and closing a port twice in quick succession can hang Windows'
 * MIDI service (seen 2026-12-07: a second connect 7 ms after a reconnect left it stuck until the
 * service restarted), so a request for the same devices just after a connect is skipped.
 */
let connectQueue: Promise<unknown> = Promise.resolve();
let lastConnect = { input: '', output: '', at: 0 };
const SAME_CONNECT_MS = 3000;

/**
 * `auto`: a reconnect after the keyboard dropped out. The band keeps playing (it never stopped
 * keeping time) and the page stays where the player is. Returns true when connected.
 */
export function connect(input: string, output: string, opts: { auto?: boolean } = {}): Promise<boolean> {
  const run = connectQueue.then(() => {
    const fresh = input === lastConnect.input && output === lastConnect.output && performance.now() - lastConnect.at < SAME_CONNECT_MS;
    if (fresh && app.connectedPort && currentHealth() === 'ok') {
      logEvent('info', 'connect skipped: just connected to the same devices');
      return true;
    }
    return connectNow(input, output, opts);
  });
  connectQueue = run.catch(() => undefined);
  return run;
}

async function connectNow(input: string, output: string, opts: { auto?: boolean }): Promise<boolean> {
  const msg = $('connectMsg');
  say(msg, 'Connecting…');
  try {
    const builtin = output === BUILTIN;
    if (builtin) await startSound();
    else await stopSound();
    app.sound?.resume();
    if (input === app.controllerPort) await useController(NO_CONTROLLER); // one device can't be both
    // Built-in sound with a keyboard that makes its own sound (the same name as an output): turn that
    // sound off, so the player hears the computer alone, not every key twice.
    const keyboardOut = builtin && input !== NO_KEYBOARD && (await listPorts()).outputs.includes(input) ? input : null;
    setConnectionId(await connectPorts(input === NO_KEYBOARD ? null : input, builtin ? null : output, keyboardOut));
    const { rttMs } = await syncClock();
    console.info(`[clock] synced, round trip ${rttMs.toFixed(2)} ms`);
    writeJson(KEYS.ports, { input, output });
    app.connectedPort = builtin ? BUILTIN_LABEL : output;
    app.noKeyboard = input === NO_KEYBOARD;
    say(msg, `Connected to ${app.connectedPort}.`, true);
    await startEngine({ keepPlaying: opts.auto === true });
    computerKeys.setOn(app.noKeyboard); // with no keyboard, the computer keys are the keyboard
    if (!hasUpdate()) $('portName').textContent = app.connectedPort;
    void refreshSoundPanel();
    void refreshPianoPanel(); // the phone remote shows the piano's settings too
    if (!opts.auto) showPage('perform');
    setHealth('ok');
    lastConnect = { input, output, at: performance.now() };
    return true;
  } catch (e) {
    reportError(e, { step: opts.auto ? 'auto-reconnect' : 'connect' });
    msg.textContent = String(e);
    return false;
  }
}

export function initConnect(): void {
  $('connectBtn').addEventListener('click', () => {
    const input = $<HTMLSelectElement>('inPort').value;
    const output = $<HTMLSelectElement>('outPort').value;
    if (!input || !output) return void ($('connectMsg').textContent = 'Choose a keyboard (or "No keyboard") and a sound.');
    void connect(input, output);
  });
}
