/** Tempo: type it, +/-, tap it, or lock it (style and registration changes keep it). */
import { app, command, status } from '../app.ts';
import { rustNow } from '../bridge.ts';
import { storeSettings } from '../settings/options.ts';
import { $ } from '../ui/dom.ts';

export function setTempo(bpm: number): void {
  if (!Number.isFinite(bpm)) return;
  command({ type: 'tempo', bpm: Math.max(20, Math.min(300, Math.round(bpm))) });
}

export const currentTempo = () => status()?.tempo ?? 120;

/**
 * Tap tempo (arranger-keyboard behaviour):
 * - Stopped: tap one bar of beats; the tempo is set from the taps and the band starts on the next
 *   downbeat, exactly where the next tap would fall.
 * - Playing: every tap from the 3rd on adjusts the tempo to the average of the recent taps.
 */
let taps: number[] = [];
export function tap(): void {
  const engine = app.engine;
  if (!engine) return;
  const tapBtn = $('tapBtn');
  const t = rustNow();
  if (taps.length && t - taps[taps.length - 1]! > 2000) taps = [];
  taps = [...taps, t].slice(-8);
  const s = engine.status(t);
  const gaps = taps.slice(1).map((x, i) => x - taps[i]!);
  const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
  const bpm = avg ? (60000 / avg) * s.quartersPerBeat : 0;
  if (s.running) {
    if (taps.length >= 3) setTempo(bpm);
    tapBtn.textContent = 'Tap';
    return;
  }
  tapBtn.textContent = `${taps.length} / ${s.beatsPerBar}`;
  if (taps.length >= s.beatsPerBar) {
    setTempo(bpm);
    command({ type: 'start', at: t + avg });
    taps = [];
    setTimeout(() => (tapBtn.textContent = 'Tap'), 400);
  }
}

export function initTempo(): void {
  const tempoInput = $<HTMLInputElement>('tempoInput');
  tempoInput.addEventListener('change', () => setTempo(Number(tempoInput.value)));
  tempoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { setTempo(Number(tempoInput.value)); tempoInput.blur(); }
    e.stopPropagation(); // typing digits must not trigger shortcuts
  });
  $('tempoDown').addEventListener('click', () => setTempo(currentTempo() - 1));
  $('tempoUp').addEventListener('click', () => setTempo(currentTempo() + 1));
  const tapBtn = $('tapBtn');
  tapBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); tap(); });
  tapBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); tap(); }
  });
  $('tempoLock').addEventListener('click', () => {
    app.tempoLock = !app.tempoLock;
    storeSettings();
  });
}
