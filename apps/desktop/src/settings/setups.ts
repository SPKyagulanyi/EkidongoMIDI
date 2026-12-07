/** Settings › Export / import setups (registrations and set lists) and the version line. */
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { app, persist } from '../app.ts';
import { readSetupFile, writeSetupFile } from '../bridge.ts';
import { exportSetups, importSetups } from '../library.ts';
import { appVersion, reportError } from '../observability.ts';
import { renderRegs } from '../registrations/panel.ts';
import { $, say } from '../ui/dom.ts';

const FILTER = [{ name: 'EkidongoMIDI setups', extensions: ['json'] }];

async function exportToFile(): Promise<void> {
  const msg = $('setupsMsg');
  try {
    const path = await saveDialog({ defaultPath: 'ekidongo-setups.json', filters: FILTER });
    if (!path) return;
    await writeSetupFile(path, exportSetups(app.lib));
    say(msg, `Saved to ${path}`, true);
  } catch (e) {
    reportError(e, { step: 'export-setups' });
    say(msg, `Could not save: ${String(e)}`);
  }
}

async function importFromFile(): Promise<void> {
  const msg = $('setupsMsg');
  try {
    const path = await openDialog({ multiple: false, directory: false, filters: FILTER });
    if (typeof path !== 'string') return;
    const { buttons, lists } = importSetups(app.lib, await readSetupFile(path));
    persist();
    renderRegs();
    say(msg, `Imported ${buttons} registration${buttons === 1 ? '' : 's'} and ${lists} set list${lists === 1 ? '' : 's'}.`, true);
  } catch (e) {
    say(msg, String(e instanceof Error ? e.message : e));
  }
}

export function initSetups(): void {
  $('appVersion').textContent = `version ${appVersion}`;
  $('exportSetups').addEventListener('click', () => void exportToFile());
  $('importSetups').addEventListener('click', () => void importFromFile());
}
