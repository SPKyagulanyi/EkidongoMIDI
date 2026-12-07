/** The style recorder page, wired to the engine and the style catalogue. */
import { app } from '../app.ts';
import { pushThru, rustNow, send } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { createRecorder } from './recorder/recorder.ts';
import { $ } from '../ui/dom.ts';
import { beforePageChange, showPage } from '../ui/pages.ts';
import { catalog, currentStyle, selectStyleById } from './catalog.ts';

export function initStyleRecorder(): void {
  const recorder = createRecorder({
    engine: () => app.engine,
    currentStyle,
    styles: catalog.styles,
    selectStyleById,
    rustNow,
    send,
    pushThru: async () => { if (app.engine) await pushThru(app.engine.settings); },
    report: reportError,
  });
  $('recordBtn').addEventListener('click', () => {
    if (!app.engine) return;
    showPage('recorder');
    recorder.open();
  });
  beforePageChange((p, from) => { if (from === 'recorder' && p !== 'recorder') recorder.close(); });
}
