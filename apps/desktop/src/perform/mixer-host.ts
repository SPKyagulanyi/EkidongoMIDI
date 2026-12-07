/** The mixer page, wired to the engine, the saved settings and the built-in sound's EQ. */
import { app } from '../app.ts';
import { rustNow } from '../bridge.ts';
import { createMixer } from '../mixer/mixer.ts';
import { storeSettings } from '../settings/options.ts';
import { eqSettings, setEq } from '../sound/builtin.ts';
import { currentStyle } from '../styles/catalog.ts';
import { $ } from '../ui/dom.ts';
import { afterPageChange, goBack, showPage } from '../ui/pages.ts';

export let mixer!: ReturnType<typeof createMixer>;

export function initMixer(): void {
  mixer = createMixer({
    engine: () => app.engine,
    currentStyle,
    rustNow,
    back: goBack,
    saveMaster: () => storeSettings(),
    eq: () => app.sound && { values: eqSettings(), set: setEq },
  });
  $('mixerBtn').addEventListener('click', () => showPage('mixer'));
  afterPageChange((p) => (p === 'mixer' ? mixer.open() : mixer.close()));
}
