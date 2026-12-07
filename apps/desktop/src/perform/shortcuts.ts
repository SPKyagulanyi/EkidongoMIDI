/** Computer keyboard shortcuts on the playing screen and in the mixer. */
import type { MainId } from '@ekidongo/engine';
import { app, command } from '../app.ts';
import { BANK_SIZE } from '../library.ts';
import { pressReg } from '../registrations/panel.ts';
import { songStep } from '../setlists/page.ts';
import { browserOpen, closeBrowser, openBrowser } from '../styles/browser.ts';
import { isShowing, showPage } from '../ui/pages.ts';
import { mixer } from './mixer-host.ts';
import { computerKeys } from './keys.ts';
import { currentTempo, setTempo } from './tempo.ts';
import { resetSound, startStop } from './transport.ts';

/** Extra keys added by other features (stage view…): return true when handled. */
type KeyHandler = (k: string, e: KeyboardEvent) => boolean;
const extra: KeyHandler[] = [];
export const addShortcut = (h: KeyHandler) => void extra.push(h);

const MAINS: Record<string, MainId> = { a: 'mainA', b: 'mainB', c: 'mainC', d: 'mainD' };

function onKeyDown(e: KeyboardEvent): void {
  // Typing in text, number and list fields never triggers shortcuts (range controls do: see the mixer).
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
  if (browserOpen()) {
    if (e.key === 'Escape') closeBrowser();
    return;
  }
  if (!app.engine) return;
  const onMixer = isShowing('mixer');
  if (!onMixer && !isShowing('perform')) return;
  if (onMixer && mixer.key(e)) return void e.preventDefault();
  if (!onMixer && computerKeys.key(e, true)) return void e.preventDefault();
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (!onMixer && k === 'm') return void (e.preventDefault(), computerKeys.setOn(!computerKeys.on));
  // While the computer keys play notes, a plain letter never changes the band: panel letters need Shift.
  if (!onMixer && computerKeys.on && !e.shiftKey && /^[a-z]$/.test(k)) return void e.preventDefault();
  // Keys that work on the playing screen and in the mixer alike.
  if (k === ' ') startStop();
  else if (k >= '1' && k <= String(BANK_SIZE)) pressReg(Number(k) - 1);
  else if (k === 'pagedown') songStep(1);
  else if (k === 'pageup') songStep(-1);
  else if (k === 'escape') resetSound();
  else if (onMixer) return;
  else if (MAINS[k]) command({ type: 'main', id: MAINS[k] });
  else if (k === 'f') command({ type: 'fill' });
  else if (k === 'e') command({ type: 'ending', n: 1 });
  else if (k === 's') openBrowser();
  else if (k === 'x') showPage('mixer');
  else if (k === 'arrowup') setTempo(currentTempo() + 1);
  else if (k === 'arrowdown') setTempo(currentTempo() - 1);
  else if (!extra.some((h) => h(k, e))) return;
  e.preventDefault();
}

export const initShortcuts = () => document.addEventListener('keydown', onKeyDown);
