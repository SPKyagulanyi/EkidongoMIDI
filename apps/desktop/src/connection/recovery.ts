/**
 * Recovery when the keyboard can't be reached: restart the app (and Windows' MIDI service), and
 * afterwards carry on as the band was.
 */
import { relaunch } from '@tauri-apps/plugin-process';
import { command, status } from '../app.ts';
import { disconnectPorts, logEvent, openLogFolder, panicNow, restartMidiService } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { setTempo } from '../perform/tempo.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { HEALTH_TEXT, setHealth } from './health.ts';

/**
 * What the band was doing, kept for a few seconds across a recovery restart so it carries on (same
 * style, tempo and ACMP). Only a restart the app makes for itself uses it.
 */
interface Resume { at: number; running: boolean; tempo?: number; accompaniment?: boolean }
const RESUME_WITHIN_MS = 60000;

/**
 * Close and reopen the app: it connects to the keyboard again by itself and the band carries on.
 * `withService`: also restart Windows' MIDI service, while the app is closed (Rust hands over to a
 * script that waits for the app to close, restarts the service and opens the app again). Measured on
 * the FP-30X (2026-12-07): with the app still open, the service can fail to start, and the app cannot
 * open the keyboard afterwards anyway.
 */
async function restartApp(withService = false): Promise<void> {
  const s = status();
  try {
    writeJson(KEYS.resume, { at: Date.now(), running: s?.running ?? false, tempo: s?.tempo, accompaniment: s?.accompaniment } satisfies Resume);
  } catch { /* the band just won't carry on */ }
  try { await panicNow(); } catch { /* closing anyway */ }
  if (withService) {
    setHealth('fixing');
    say($('fixMsg'), HEALTH_TEXT.fixing);
    logEvent('info', 'restarting Windows\' MIDI service and the app to recover the keyboard connection');
    try {
      await restartMidiService(); // the app closes here and the script opens it again
    } catch (e) {
      reportError(e, { step: 'restart-midi-service' });
      $('fixMsg').textContent = String(e);
      setHealth('stuck', `${String(e)} Restarting EkidongoMIDI alone may still help.`);
    }
    return;
  }
  logEvent('info', 'restarting the app to recover the keyboard connection');
  try { await disconnectPorts(); } catch { /* restarting anyway */ }
  await relaunch();
}

/** After a recovery restart: carry on as the band was (called once connected). */
export function resumeBand(): void {
  const r = readJson<Resume | null>(KEYS.resume, null);
  localStorage.removeItem(KEYS.resume);
  if (!r || Date.now() - r.at > RESUME_WITHIN_MS) return;
  logEvent('info', `recovered after a restart; band ${r.running ? 'carries on' : 'was stopped'}`);
  if (typeof r.accompaniment === 'boolean') command({ type: 'config', config: { accompaniment: r.accompaniment } });
  if (typeof r.tempo === 'number') setTempo(r.tempo);
  if (r.running) command({ type: 'start' });
  setHealth('ok', 'Keyboard reconnected after restarting EkidongoMIDI.');
}

export function initRecovery(): void {
  $('restartAppBtn').addEventListener('click', () => void restartApp());
  $('fixMidiBtn').addEventListener('click', () => void restartApp(true));
  $('restartAppSettingsBtn').addEventListener('click', () => void restartApp());
  $('fixMidiSettingsBtn').addEventListener('click', () => void restartApp(true));
  $('logFolderBtn').addEventListener('click', () => void openLogFolder().catch((e) => ($('fixMsg').textContent = String(e))));
}
