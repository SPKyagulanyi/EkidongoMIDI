/** Start/Stop, sections (Intro, Main, Fill, Break, Ending), ACMP, Sync, Fade and Reset. */
import type { MainId } from '@ekidongo/engine';
import { app, command, status } from '../app.ts';
import { panicNow, rustNow, send } from '../bridge.ts';
import { applyConfig } from '../settings/options.ts';
import { $ } from '../ui/dom.ts';
import { computerKeys } from './keys.ts';

export function resetSound(): void {
  const engine = app.engine;
  if (!engine) return;
  computerKeys.releaseAll();
  send(engine.panic(rustNow()));
  app.sound?.panic();
  void panicNow();
}

let lastStopPress = 0;
export function startStop(): void {
  const s = status();
  if (!s) return;
  const t = performance.now();
  if (!s.running && t - lastStopPress < 600) { // Logic Pro convention: Stop twice resets sound
    resetSound();
    lastStopPress = 0;
    return;
  }
  if (s.running) lastStopPress = t;
  command({ type: 'toggleStart' });
}

export const toggleFade = () => command({ type: status()?.running ? 'fadeOut' : 'fadeIn' });
export const toggleAcmp = () => command({ type: 'config', config: { accompaniment: !app.engine?.settings.accompaniment } });
export const toggleSyncStart = () => command({ type: 'config', config: { syncStart: !app.engine?.settings.syncStart } });

/** The Main to go to from the current (or already queued) one, among the style's Mains, wrapping round. */
export function stepMain(delta: 1 | -1): void {
  const s = status();
  if (!s) return;
  const mains = (['mainA', 'mainB', 'mainC', 'mainD'] as MainId[]).filter((m) => s.available.includes(m));
  if (!mains.length) return;
  const queued = [...s.queue].reverse().find((q) => q.startsWith('main'));
  const from = (queued ?? (s.running && s.section.startsWith('main') ? s.section : s.lastMain)) as MainId;
  const i = mains.indexOf(from);
  const next = mains[(i < 0 ? 0 : i + delta + mains.length) % mains.length]!;
  command({ type: 'main', id: next });
}

export function initTransport(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = b.dataset.cmd;
      const n = Number(b.dataset.n) as 1 | 2 | 3;
      if (c === 'main') command({ type: 'main', id: b.dataset.id as MainId });
      else if (c === 'intro') command({ type: 'intro', n });
      else if (c === 'ending') command({ type: 'ending', n });
      else if (c === 'fill') command({ type: 'fill' });
      else if (c === 'break') command({ type: 'break' });
    });
  });
  $('startStop').addEventListener('click', startStop);
  $('acmp').addEventListener('click', toggleAcmp);
  $('sync').addEventListener('click', toggleSyncStart);
  $('syncStop').addEventListener('click', () => applyConfig({ type: 'config', config: { syncStop: !app.engine?.settings.syncStop } }));
  $('fadeBtn').addEventListener('click', toggleFade);
  $('resetBtn').addEventListener('click', resetSound);
}
