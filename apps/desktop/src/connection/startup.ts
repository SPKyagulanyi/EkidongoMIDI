/** At start-up: reconnect to the last keyboard by itself, or explain why it can't. */
import { app, BUILTIN, NO_KEYBOARD } from '../app.ts';
import { logEvent, recoveryResult } from '../bridge.ts';
import { KEYS } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { connect } from './connect.ts';
import { useController } from './controller.ts';
import { refreshPorts, savedPorts } from './devices.ts';
import { resumeBand } from './recovery.ts';

const RESTART_PC = 'Windows\' MIDI service is stuck and only restarting the computer clears it. Restart the computer, then open EkidongoMIDI.';

/** Connects and returns true, or leaves advice under the recovery buttons and returns false. */
export async function reconnectAtStartup(): Promise<boolean> {
  const ports = await refreshPorts();
  const saved = savedPorts();
  const savedController = localStorage.getItem(KEYS.controller);
  if (savedController && ports.inputs.includes(savedController) && savedController !== saved?.input) await useController(savedController);
  const inputOk = saved && (saved.input === NO_KEYBOARD || ports.inputs.includes(saved.input));
  const outputOk = saved && (saved.output === BUILTIN || ports.outputs.includes(saved.output));
  const recovery = await recoveryResult().catch(() => null);
  if (saved && inputOk && outputOk) {
    await connect(saved.input, saved.output);
    if (app.connectedPort) { resumeBand(); return true; }
    // Plugged in but it won't open, just after starting: restarting the app won't help.
    const advice = recovery === '1' || recovery === '3' || recovery === '0'
      ? RESTART_PC
      : recovery === '2'
        ? 'Windows was not allowed to restart its MIDI service. Press "Restart Windows\' MIDI service too" and choose Yes.'
        : 'The keyboard is plugged in but won\'t open: Windows\' MIDI service may be stuck. Press "Restart Windows\' MIDI service too" below. If that does not help, restart the computer.';
    logEvent('warn', `startup: keyboard listed but would not open (recovery ${recovery ?? 'none'})`);
    say($('fixMsg'), advice);
  } else if (saved && (inputOk || outputOk) && saved.input !== NO_KEYBOARD && saved.output !== BUILTIN) {
    // Only half of the keyboard is listed (seen 2026-12-07 after Windows' MIDI service restarted:
    // its MIDI in, but not its MIDI out).
    logEvent('warn', `startup: keyboard only partly listed (in ${inputOk ? 'yes' : 'no'}, out ${outputOk ? 'yes' : 'no'}, recovery ${recovery ?? 'none'})`);
    say($('fixMsg'), recovery === '1' || recovery === '3'
      ? RESTART_PC
      : 'Windows lists only part of your keyboard. Unplug its USB cable, wait 5 seconds, plug it back in and press Connect. If that does not help, restart the computer.');
  }
  return false;
}
