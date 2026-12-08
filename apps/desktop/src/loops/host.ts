/**
 * Audio loops in the app: the loop player gets the engine's loop events (taken out before MIDI is
 * sent), follows the style volume, loads a style's loops when it is chosen, and has a timing
 * setting (Settings › Built-in sound) to line the loops up with the piano.
 */
import type { Style } from '@ekidongo/engine';
import { app, status } from '../app.ts';
import { readLoopAudio, rustNow, setLoopSink } from '../bridge.ts';
import { KEYS } from '../storage.ts';
import { $ } from '../ui/dom.ts';
import { pluginLatencyMs } from '../plugins/host.ts';
import { lookaheadFor } from './lookahead.ts';
import { LoopPlayer } from './player.ts';

/** Fine-tuning on top of the speaker's own delay (which the loop player already allows for). */
export const DEFAULT_LOOP_OFFSET_MS = 0;

export const loops = new LoopPlayer((file) => readLoopAudio(file));

/** Start loading a style's loops, so the first bar already has them. */
export function preloadLoops(style: Pick<Style, 'audioParts'> | undefined): void {
  for (const a of style?.audioParts ?? []) void loops.load(a.file);
}

function fitLookahead(): void {
  const e = app.engine;
  if (!e) return;
  // Loops and plugin instruments both play through Windows' speaker, so the band works ahead by its delay.
  const loopNeed = e.style.audioParts?.length && loops.running ? loops.latencyMs - loops.offsetMs : 0;
  const pluginNeed = pluginLatencyMs();
  const want = lookaheadFor(loopNeed > 0 || pluginNeed > 0, Math.max(loopNeed, pluginNeed), 0);
  if (e.settings.lookaheadMs !== want) e.command({ type: 'config', config: { lookaheadMs: want } }, rustNow());
}

function savedOffset(): number {
  const v = Number(localStorage.getItem(KEYS.loopOffset));
  return localStorage.getItem(KEYS.loopOffset) !== null && Number.isFinite(v) ? v : DEFAULT_LOOP_OFFSET_MS;
}

export function initLoops(): void {
  loops.offsetMs = savedOffset();
  setLoopSink((events) => loops.handle(events, rustNow()));
  // Audio may only start once the player has touched the app.
  const wake = () => { loops.context(); loops.resume(); };
  window.addEventListener('pointerdown', wake, true);
  window.addEventListener('keydown', wake, true);
  let db = NaN;
  window.setInterval(() => {
    const s = status();
    if (s && s.styleVolume !== db) loops.setStyleDb((db = s.styleVolume));
    fitLookahead();
  }, 250);
  const input = $<HTMLInputElement>('loopOffset');
  input.value = String(loops.offsetMs);
  input.addEventListener('change', () => {
    const v = Math.max(-200, Math.min(200, Math.round(Number(input.value) || 0)));
    input.value = String(v);
    loops.offsetMs = v;
    localStorage.setItem(KEYS.loopOffset, String(v));
  });
}
