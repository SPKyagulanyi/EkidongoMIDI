/** Opening Settings refreshes everything it shows. */
import { refreshPorts } from '../connection/devices.ts';
import { renderControls } from '../controls/panel.ts';
import { refreshPianoPanel } from '../piano/panel.ts';
import { refreshSoundPanel } from '../sound/panel.ts';
import { renderLibrary } from '../styles/library-panel.ts';
import { $ } from '../ui/dom.ts';
import { showPage } from '../ui/pages.ts';
import { syncSettingsForm } from './options.ts';

export function openSettings(): void {
  void refreshPorts();
  void refreshSoundPanel();
  void refreshPianoPanel();
  syncSettingsForm();
  renderLibrary();
  renderControls();
  showPage('settings');
}

export const initSettingsPage = () => $('settingsBtn').addEventListener('click', openSettings);
