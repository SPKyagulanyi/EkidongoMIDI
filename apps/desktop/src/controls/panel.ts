/** Pedals and controllers (MIDI learn): the Settings panel, and what each learned control does. */
import { app, command } from '../app.ts';
import { pushThru, setConsumed } from '../bridge.ts';
import { ACTION_NAMES, CONTROL_ACTIONS, Controls, describeTrigger, loadControls, type ControlAction, type ControlDevice } from '../controls.ts';
import { tap } from '../perform/tempo.ts';
import { resetSound, startStop, stepMain, toggleAcmp, toggleFade, toggleSyncStart } from '../perform/transport.ts';
import { songStep } from '../setlists/page.ts';
import { KEYS, writeJson } from '../storage.ts';
import { $, el } from '../ui/dom.ts';
import { beforePageChange } from '../ui/pages.ts';

const controls = new Controls(loadControls(localStorage, KEYS.controls));
let controlsMsg = '';

/** Actions other features add (the sheet's Next line…), run by their learned control. */
const extraActions = new Map<ControlAction, () => void>();
export const handleAction = (a: ControlAction, f: () => void) => void extraActions.set(a, f);

/** Every incoming MIDI message passes here first; true keeps a keyboard message from the engine. */
export function onControl(data: number[], device: ControlDevice = 'keyboard'): boolean {
  const h = controls.handle(data, device);
  if (h.learned) {
    controlsMsg = `${describeTrigger(controls.assignments[h.learned]!)} now runs "${ACTION_NAMES[h.learned]}".`;
    storeControls();
  }
  if (h.damper || h.key) {
    controlsMsg = h.damper
      ? 'The damper pedal stays your sustain pedal. Press a footswitch or pad on your pedals / controller device.'
      : 'Keys always play music. Press a footswitch or pad on your pedals / controller device.';
    renderControls();
  }
  if (h.action) runAction(h.action);
  return h.consumed;
}

function storeControls(): void {
  writeJson(KEYS.controls, controls.assignments);
  setConsumed(controls.consumedMask());
  if (app.engine) void pushThru(app.engine.settings);
  renderControls();
}

export function runAction(a: ControlAction): void {
  if (!app.engine) return;
  const extra = extraActions.get(a);
  if (extra) return extra();
  switch (a) {
    case 'startStop': return startStop();
    case 'syncStart': return toggleSyncStart();
    case 'acmp': return toggleAcmp();
    case 'nextMain': return stepMain(1);
    case 'prevMain': return stepMain(-1);
    case 'fill': return command({ type: 'fill' });
    case 'break': return command({ type: 'break' });
    case 'intro': return command({ type: 'intro', n: 1 });
    case 'ending': return command({ type: 'ending', n: 1 });
    case 'mainA': case 'mainB': case 'mainC': case 'mainD': return command({ type: 'main', id: a });
    case 'tapTempo': return tap();
    case 'fade': return toggleFade();
    case 'nextSong': return songStep(1);
    case 'prevSong': return songStep(-1);
    case 'reset': return resetSound();
  }
}

export function renderControls(): void {
  const learning = controls.learningAction;
  $('controlsList').replaceChildren(...CONTROL_ACTIONS.map((a) => {
    const tr = controls.assignments[a];
    const isLearning = learning === a;
    const learnBtn = el('button', { className: 'secondary mini', textContent: isLearning ? 'Cancel' : 'Learn' });
    learnBtn.setAttribute('aria-label', isLearning ? `Stop learning ${ACTION_NAMES[a]}` : `Learn a control for ${ACTION_NAMES[a]}`);
    learnBtn.setAttribute('aria-pressed', String(isLearning));
    learnBtn.addEventListener('click', () => {
      controls.learn(isLearning ? null : a);
      controlsMsg = '';
      renderControls();
    });
    const clearBtn = el('button', { className: 'secondary mini', textContent: 'Clear', disabled: !tr });
    clearBtn.setAttribute('aria-label', `Clear the control for ${ACTION_NAMES[a]}`);
    clearBtn.addEventListener('click', () => {
      controls.clear(a);
      controlsMsg = '';
      storeControls();
    });
    const what = isLearning ? 'Press it now…' : tr ? describeTrigger(tr) : 'Not set';
    return el('li', { className: isLearning ? 'learning' : '' },
      el('span', { className: 'cname', textContent: ACTION_NAMES[a] }),
      el('span', { className: tr || isLearning ? 'cwhat' : 'cwhat muted', textContent: what }),
      learnBtn, clearBtn);
  }));
  $('controlsMsg').textContent = learning
    ? app.controllerPort || (app.connectedPort && !app.noKeyboard)
      ? controlsMsg || `Press the footswitch, pad or button for "${ACTION_NAMES[learning]}".`
      : 'Choose your pedals / controller device first (Devices, above).'
    : controlsMsg;
}

/** Learned controls and what they run (controller lights read this). */
export const learnedControls = () => controls.assignments;

export function initControls(): void {
  setConsumed(controls.consumedMask());
  beforePageChange((p) => {
    if (p !== 'settings' && controls.learningAction) { controls.learn(null); renderControls(); }
  });
  renderControls();
}
