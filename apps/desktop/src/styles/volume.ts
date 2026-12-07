/** Style volume: each style louder or quieter, remembered per style. */
import { command, status } from '../app.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $ } from '../ui/dom.ts';

const STEP_DB = 2;

function styleVolumes(): Record<string, number> {
  const v = readJson<unknown>(KEYS.styleVolumes, {});
  return v && typeof v === 'object' ? (v as Record<string, number>) : {};
}

/** Send the style's saved volume (0 dB when never changed). */
export function applyStyleVolume(styleId: string): void {
  const db = styleVolumes()[styleId];
  command({ type: 'styleVolume', db: typeof db === 'number' && Number.isFinite(db) ? db : 0 });
}

function setStyleVolume(db: number): void {
  const s = status();
  if (!s) return;
  command({ type: 'styleVolume', db });
  const saved = styleVolumes();
  const now = status()!.styleVolume;
  if (now === 0) delete saved[s.styleId];
  else saved[s.styleId] = now;
  writeJson(KEYS.styleVolumes, saved);
}

export function initStyleVolume(): void {
  $('styleVolDown').addEventListener('click', () => setStyleVolume((status()?.styleVolume ?? 0) - STEP_DB));
  $('styleVolUp').addEventListener('click', () => setStyleVolume((status()?.styleVolume ?? 0) + STEP_DB));
  $('styleVolValue').addEventListener('click', () => setStyleVolume(0));
}
