/**
 * The built-in sound's life: start it with the chosen SoundFont, stop it, swap SoundFonts while
 * playing, keep its EQ, and rebuild it if the browser stalls its audio.
 */
import { app } from '../app.ts';
import { builtinSoundfontStatus, readSoundfont, rustNow, setSound } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { BuiltinSound, EQ_BANDS, FLAT_EQ, type EqBand, type EqSettings } from '../sound.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

function savedEq(): EqSettings {
  const v = readJson<Partial<EqSettings> | null>(KEYS.eq, {});
  if (!v || typeof v !== 'object') return { ...FLAT_EQ };
  return Object.fromEntries(EQ_BANDS.map((b) => [b, typeof v[b] === 'number' && Number.isFinite(v[b]) ? v[b] : 0])) as EqSettings;
}

let eqValues = savedEq();
export const eqSettings = (): EqSettings => eqValues;
export function setEq(band: EqBand, db: number): void {
  app.sound?.setEq(band, db);
  eqValues = { ...eqValues, [band]: db };
  writeJson(KEYS.eq, eqValues);
}

/** Start the built-in sound with the chosen SoundFont (throws a readable message if it isn't there). */
export async function startSound(): Promise<void> {
  if (app.sound) return;
  const custom = localStorage.getItem(KEYS.soundfont);
  if (!custom && !(await builtinSoundfontStatus()).installed) {
    throw new Error('The built-in sounds are not downloaded yet: press "Download the sounds" in Settings, then Connect.');
  }
  const bytes = await readSoundfont(custom);
  const sound = await BuiltinSound.create(bytes, custom ? fileName(custom) : 'MuseScore General');
  for (const band of EQ_BANDS) sound.setEq(band, eqValues[band]);
  app.sound = sound;
  setSound(sound);
}

export async function stopSound(): Promise<void> {
  if (!app.sound) return;
  const s = app.sound;
  app.sound = null;
  setSound(null);
  await s.close();
}

/** Swap SoundFonts while playing: a new synth starts empty, so the whole setup is sent again. */
export async function reloadSound(): Promise<void> {
  if (!app.sound) return;
  await stopSound();
  await startSound();
  app.engine?.resendSetup(rustNow());
}

/**
 * Watchdog: Chromium can stall an audio context (a device change such as headphones or Bluetooth, or
 * a reload while playing) while it still reports "running", and the band goes silent. If the audio
 * clock stops for two checks in a row, rebuild the built-in sound; the setup is sent again.
 */
function startWatchdog(): void {
  let lastClock = -1;
  let stalledChecks = 0;
  let healing = false;
  setInterval(() => {
    const sound = app.sound;
    if (!sound || healing || !sound.claimsRunning) { stalledChecks = 0; lastClock = -1; return; }
    const c = sound.clock;
    stalledChecks = c === lastClock ? stalledChecks + 1 : 0;
    lastClock = c;
    if (stalledChecks < 2) return;
    healing = true;
    stalledChecks = 0;
    reportError(new Error('built-in sound stalled; restarting it'), { step: 'audio-watchdog' });
    void reloadSound().catch((e) => reportError(e, { step: 'audio-watchdog-restart' })).finally(() => (healing = false));
  }, 1000);
}

export function initBuiltinSound(): void {
  startWatchdog();
  window.addEventListener('beforeunload', () => void app.sound?.close());
  // Browsers start audio only after a click or key press; any one will do.
  const wake = () => app.sound?.resume();
  document.addEventListener('pointerdown', wake, true);
  document.addEventListener('keydown', wake, true);
}
