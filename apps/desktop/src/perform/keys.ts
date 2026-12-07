/** Play from the computer keyboard or the on-screen piano: the keyboard when there is none. */
import { app } from '../app.ts';
import { rustNow, send } from '../bridge.ts';
import { createComputerKeys } from '../computer-keys.ts';
import { beforePageChange } from '../ui/pages.ts';

export type ComputerKeys = ReturnType<typeof createComputerKeys>;
export let computerKeys!: ComputerKeys;

export function initComputerKeys(): void {
  computerKeys = createComputerKeys({
    // Below the split point a note is a chord note (as from the keyboard's left hand); above, the melody.
    note: (n, v) => {
      const engine = app.engine;
      if (!engine) return;
      const t = rustNow();
      const msg = [v ? 0x90 : 0x80, n, v];
      if (engine.settings.chordMode === 'fullKeyboard') {
        // Every key is melody and chord: the engine reads the chord (and plays the note with the built-in sound).
        send([...engine.input(msg, t), ...(engine.settings.thruInEngine ? [] : engine.rightHand(n, v, t))]);
      } else if (n < engine.settings.splitPoint) send(engine.input(msg, t));
      else send(engine.rightHand(n, v, t));
    },
    splitPoint: () => app.engine?.settings.splitPoint ?? 54,
  });
  document.addEventListener('keyup', (e) => {
    if (computerKeys.key(e, false)) e.preventDefault();
  });
  beforePageChange((p) => { if (p !== 'perform') computerKeys.releaseAll(); });
}
