/** Settings › Updates: a quiet check after start-up, and Check / Install buttons. */
import { app, status } from '../app.ts';
import { disconnectPorts, rustNow, send } from '../bridge.ts';
import { appVersion, reportError } from '../observability.ts';
import { checkForUpdate, hasUpdate, installUpdate } from '../updates.ts';
import { $, say } from '../ui/dom.ts';

async function lookForUpdate(manual: boolean): Promise<void> {
  const msg = $('updateMsg');
  try {
    if (manual) say(msg, 'Checking…');
    const u = await checkForUpdate();
    $('installUpdate').hidden = !u;
    if (u) {
      const firstLine = u.notes?.split(/\r?\n/)[0] ?? '';
      say(msg, `Version ${u.version} is available.${firstLine ? ` ${firstLine}` : ''}`, true);
      $('portName').textContent = 'Update available';
    } else if (manual) {
      say(msg, `You have the latest version (${appVersion}).`, true);
    }
  } catch (e) {
    if (manual) say(msg, `Could not check for updates: ${String(e)}`);
    console.warn('[updates]', e);
  }
}

async function install(): Promise<void> {
  const msg = $('updateMsg');
  if (!hasUpdate()) return;
  if (status()?.running) return say(msg, 'Stop the band first: the update restarts EkidongoMIDI.');
  try {
    say(msg, 'Downloading…');
    await installUpdate(
      (pct) => (msg.textContent = pct === null ? 'Downloading…' : `Downloading… ${pct}%`),
      async () => { if (app.engine) send(app.engine.panic(rustNow())); await disconnectPorts(); }, // hands the keyboard back first
    );
  } catch (e) {
    reportError(e, { step: 'install-update' });
    msg.textContent = `Update failed: ${String(e)}`;
  }
}

export function initUpdates(): void {
  $('checkUpdate').addEventListener('click', () => void lookForUpdate(true));
  $('installUpdate').addEventListener('click', () => void install());
  // Check quietly a little after start-up (never during the first seconds of playing).
  setTimeout(() => void lookForUpdate(false), 15000);
}
