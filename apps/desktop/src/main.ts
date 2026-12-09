/**
 * Composition root: start each feature in order, then reconnect to the last keyboard. Features live in
 * their own modules (see docs/roadmap-b-c-d.md); nothing here but wiring.
 */
import { app, status } from './app.ts';
import { panicNow, rustNow } from './bridge.ts';
import { initConnect } from './connection/connect.ts';
import { initController } from './connection/controller.ts';
import { initHealth } from './connection/health.ts';
import { initNewKeyboard } from './connection/new-keyboard.ts';
import { initRecovery } from './connection/recovery.ts';
import { reconnectAtStartup } from './connection/startup.ts';
import { refreshPorts } from './connection/devices.ts';
import { initLights } from './controls/lights.ts';
import { initPianoPanel } from './piano/panel.ts';
import { initRemote } from './remote/panel.ts';
import { initLoops } from './loops/host.ts';
import { initPluginPanel } from './plugins/panel.ts';
import { initControls } from './controls/panel.ts';
import { initObservability } from './observability.ts';
import { initChordPad } from './perform/chord-pad.ts';
import { computerKeys, initComputerKeys } from './perform/keys.ts';
import { initMixer } from './perform/mixer-host.ts';
import { initShortcuts } from './perform/shortcuts.ts';
import { initTempo } from './perform/tempo.ts';
import { initTransport } from './perform/transport.ts';
import { startRendering } from './perform/view.ts';
import { initRegistrations } from './registrations/panel.ts';
import { initHarmony } from './harmony/panel.ts';
import { initRecording } from './recording/panel.ts';
import { initSetlists } from './setlists/page.ts';
import { initSheetEditor } from './sheet/editor.ts';
import { initSheetState } from './sheet/state.ts';
import { initSheetStrip } from './sheet/strip.ts';
import { initChartPlay } from './song-player/chart-play.ts';
import { initStageView } from './stage/overlay.ts';
import { initOptions } from './settings/options.ts';
import { initSettingsPage } from './settings/page.ts';
import { initSetups } from './settings/setups.ts';
import { initUpdates } from './settings/updates-panel.ts';
import { initBuiltinSound, reloadSound } from './sound/builtin.ts';
import { initSoundPanel, refreshSoundPanel } from './sound/panel.ts';
import { initBrowser } from './styles/browser.ts';
import { loadUserStyles, selectStyleById } from './styles/catalog.ts';
import { importStyleFiles, initStyleImport } from './styles/import.ts';
import { initLibraryPanel, renderLibrary } from './styles/library-panel.ts';
import { initStyleRecorder } from './styles/recorder-host.ts';
import { initStyleVolume } from './styles/volume.ts';
import { showPage, initPages } from './ui/pages.ts';
import { initVoices } from './voices/page.ts';

initObservability();
void loadUserStyles();

initPages();
initControls();
initOptions();
initBuiltinSound();
initSoundPanel();
initController();
initLights();
initRemote();
initPianoPanel();
initLoops();
initPluginPanel();
initConnect();
initHealth();
initRecovery();
initNewKeyboard();
initSettingsPage();
initSetups();
initUpdates();
initStyleImport();
initLibraryPanel();
initBrowser();
initStyleVolume();
initStyleRecorder();
initComputerKeys();
initTransport();
initTempo();
initChordPad();
initVoices();
initMixer();
initRegistrations();
initSetlists();
initShortcuts();
initHarmony();
initRecording();
initSheetState();
initSheetStrip();
initSheetEditor();
initChartPlay();
initStageView();

// Development builds only: a handle for automated checks (DevTools); compiled out of releases.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__ekidongo = {
    engine: () => app.engine, sound: () => app.sound, status, get computerKeys() { return computerKeys; }, reloadSound, now: rustNow, importStyleFiles, selectStyleById, refreshPorts,
  };
}

window.addEventListener('beforeunload', () => void panicNow());
startRendering();
void (async () => {
  if (await reconnectAtStartup()) return;
  void refreshSoundPanel();
  renderLibrary();
  showPage('settings');
})();
