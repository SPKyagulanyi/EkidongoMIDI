/**
 * Stage view in the main window: full screen over the playing screen (V, the Stage button or a
 * learned pedal). The band's keys keep working underneath; Esc or V closes it.
 */
import { lightState } from '../controls/lights.ts';
import { handleAction } from '../controls/panel.ts';
import { addShortcut } from '../perform/shortcuts.ts';
import { onFrame } from '../perform/view.ts';
import { $ } from '../ui/dom.ts';
import { isShowing } from '../ui/pages.ts';
import { buildSnapshot } from './snapshot.ts';
import { StageView } from './view.ts';
import { initStageWindowEvents, isStageWindowOpen, openStageWindow, sendToStageWindow } from './second-window.ts';

let view: StageView | null = null;
const isOpen = () => !$('stage').hidden;

function toggle(on = !isOpen()): void {
  if (on && !isShowing('perform')) return;
  $('stage').hidden = !on;
  if (on) $('stageClose').focus();
  else $('stageBtn').focus();
}

export function initStageView(): void {
  view = new StageView($('stageBody'));
  initStageWindowEvents();
  $('stageBtn').addEventListener('click', () => toggle(true));
  $('stageClose').addEventListener('click', () => toggle(false));
  $('stageWindow').addEventListener('click', () => void openStageWindow().catch((e) => ($('stageWindowMsg').textContent = String(e))));
  handleAction('stageView', () => toggle());
  lightState('stageView', () => isOpen() || isStageWindowOpen());
  addShortcut((k) => (k === 'v' ? (toggle(), true) : false));
  // Esc closes the stage view (as it closes the style browser) instead of resetting the sound.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) { e.stopImmediatePropagation(); e.preventDefault(); toggle(false); }
  }, true);
  onFrame((s) => {
    const showHere = isOpen();
    const showThere = isStageWindowOpen();
    if (!showHere && !showThere) return;
    const snap = buildSnapshot(s);
    if (showHere) view!.update(snap);
    if (showThere) sendToStageWindow(snap);
  });
}
