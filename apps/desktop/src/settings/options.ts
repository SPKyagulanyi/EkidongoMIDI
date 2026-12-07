/** Settings › Playing options, and the settings saved between sessions. */
import { noteName, type ChordMode, type EngineCommand, type MasterSettings } from '@ekidongo/engine';
import { app, command } from '../app.ts';
import { pushThru, rustNow } from '../bridge.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $ } from '../ui/dom.ts';

export interface SavedSettings {
  chordMode?: ChordMode; splitPoint?: number; fadeMs?: number; syncStop?: boolean; master?: MasterSettings;
  chordMemory?: boolean; manualBass?: boolean; tempoLock?: boolean;
}

export const savedSettings = (): SavedSettings => readJson<SavedSettings>(KEYS.settings, {}) ?? {};

export function storeSettings(): void {
  const engine = app.engine;
  if (!engine) return;
  const c = engine.settings;
  const saved: SavedSettings = {
    chordMode: c.chordMode, splitPoint: c.splitPoint, fadeMs: c.fadeMs, syncStop: c.syncStop, master: engine.status(rustNow()).master,
    chordMemory: c.chordMemory, manualBass: c.manualBass, tempoLock: app.tempoLock,
  };
  writeJson(KEYS.settings, saved);
}

/** Change the engine's settings, tell Rust (split, channels) and save them. */
export function applyConfig(config: EngineCommand & { type: 'config' }): void {
  if (!app.engine) return;
  command(config);
  void pushThru(app.engine.settings);
  storeSettings();
}

export function syncSettingsForm(): void {
  if (!app.engine) return;
  const c = app.engine.settings;
  $<HTMLSelectElement>('chordMode').value = c.chordMode;
  $<HTMLSelectElement>('splitPoint').value = String(c.splitPoint);
  $<HTMLSelectElement>('fadeMs').value = String(c.fadeMs);
  $<HTMLInputElement>('syncStopSetting').checked = c.syncStop;
  $<HTMLInputElement>('chordMemorySetting').checked = c.chordMemory;
  $<HTMLInputElement>('manualBassSetting').checked = c.manualBass;
}

export function initOptions(): void {
  app.tempoLock = savedSettings().tempoLock === true;
  const splitSel = $<HTMLSelectElement>('splitPoint');
  for (let n = 36; n <= 72; n++) splitSel.add(new Option(noteName(n), String(n)));
  const checkbox = (id: string, key: 'syncStop' | 'chordMemory' | 'manualBass') =>
    $(id).addEventListener('change', (e) => applyConfig({ type: 'config', config: { [key]: (e.target as HTMLInputElement).checked } }));
  $('chordMode').addEventListener('change', (e) => applyConfig({ type: 'config', config: { chordMode: (e.target as HTMLSelectElement).value as ChordMode } }));
  splitSel.addEventListener('change', () => applyConfig({ type: 'config', config: { splitPoint: Number(splitSel.value) } }));
  $('fadeMs').addEventListener('change', (e) => applyConfig({ type: 'config', config: { fadeMs: Number((e.target as HTMLSelectElement).value) } }));
  checkbox('syncStopSetting', 'syncStop');
  checkbox('chordMemorySetting', 'chordMemory');
  checkbox('manualBassSetting', 'manualBass');
}
