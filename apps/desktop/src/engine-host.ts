/** Creates the arranger engine on the first connection and refreshes it on every reconnect. */
import { ArrangerEngine } from '@ekidongo/engine';
import { app, command } from './app.ts';
import { pushThru, runEngine, rustNow, send } from './bridge.ts';
import { onControl } from './controls/panel.ts';
import { savedHarmony } from './harmony/panel.ts';
import { savedSettings } from './settings/options.ts';
import { catalog, showStyle, usable } from './styles/catalog.ts';
import { applyStyleVolume } from './styles/volume.ts';

/** Engine output passes through these before it is sent (performance recording listens here). */
type Tap = (data: number[], t: number) => void;
const inputTaps: Tap[] = [];
export const onEngineInput = (f: Tap) => void inputTaps.push(f);

export async function startEngine(opts: { keepPlaying?: boolean } = {}): Promise<void> {
  const style = usable(catalog.index) ?? usable(0);
  if (!style) throw new Error('No styles available.');
  catalog.index = catalog.styles.indexOf(style);
  if (!app.engine) {
    const s = savedSettings();
    app.engine = new ArrangerEngine(style, {
      // With the built-in sound the engine plays the right hand too; otherwise Rust passes it through.
      thruInEngine: app.sound !== null,
      // Off at start: the player may just want to play the piano; they press Sync Start when they want the band.
      syncStart: false,
      // ACMP off at start, as on a Yamaha keyboard: drums and bass only until the player presses ACMP.
      accompaniment: false,
      ...(s.chordMode && { chordMode: s.chordMode }),
      ...(s.splitPoint && { splitPoint: s.splitPoint }),
      ...(s.fadeMs && { fadeMs: s.fadeMs }),
      ...(s.syncStop !== undefined && { syncStop: s.syncStop }),
      ...(s.chordMemory !== undefined && { chordMemory: s.chordMemory }),
      ...(s.manualBass !== undefined && { manualBass: s.manualBass }),
      // The remembered harmony type and level; harmony itself starts off.
      harmony: { ...savedHarmony(), on: false },
    }, rustNow());
    // Master volume and effect types live in the keyboard, so send the saved ones on every start.
    if (s.master) command({ type: 'master', volume: s.master.volume, reverbType: s.master.reverbType, chorusType: s.master.chorusType });
  } else {
    // Reconnecting: start clean, unless the keyboard dropped out mid-song: then the band carries on.
    if (!opts.keepPlaying) send(app.engine.panic(rustNow()));
    command({ type: 'config', config: { thruInEngine: app.sound !== null } });
    app.engine.resendSetup(rustNow()); // the sound source may be new, or was switched off
  }
  applyStyleVolume(style.id);
  await pushThru(app.engine.settings);
  if (!app.engineRunning) {
    await runEngine(() => app.engine!, (data, t) => {
      if (onControl(data, 'keyboard')) return true;
      for (const f of inputTaps) f(data, t);
      return false;
    });
    app.engineRunning = true;
  }
  showStyle(style);
}
