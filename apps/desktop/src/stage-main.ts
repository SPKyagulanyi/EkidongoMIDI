/** Entry point of the stage window (stage.html): draws what the main window sends. */
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { STAGE_EVENT, STAGE_PING, STAGE_READY } from './stage/second-window.ts';
import type { StageSnapshot } from './stage/snapshot.ts';
import { StageView } from './stage/view.ts';

const root = document.getElementById('stageBody')!;
const view = new StageView(root);
void listen<StageSnapshot>(STAGE_EVENT, (e) => view.update(e.payload)).then(() => emit(STAGE_READY));
// The main window restarted (or reloaded): tell it this window is still here.
void listen(STAGE_PING, () => void emit(STAGE_READY));

// Double-click or F11: full screen on this monitor (or back).
const toggleFullscreen = async () => {
  const w = getCurrentWindow();
  await w.setFullscreen(!(await w.isFullscreen()));
};
document.addEventListener('dblclick', () => void toggleFullscreen());
document.addEventListener('keydown', (e) => {
  if (e.key === 'F11') { e.preventDefault(); void toggleFullscreen(); }
  if (e.key === 'Escape') void getCurrentWindow().setFullscreen(false);
});
