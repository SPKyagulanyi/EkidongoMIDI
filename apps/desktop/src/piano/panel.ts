/**
 * Settings › Piano: Ambience, Brilliance and Key Touch on the piano itself (Roland pianos; see the
 * backend's piano.rs). Hidden unless the connected piano answers a read of its settings.
 */
import { pianoGet, pianoSet, type PianoSetting } from '../bridge.ts';
import { $, say } from '../ui/dom.ts';

/** Brilliance is sent as 64 ± the shown value. */
const BRILLIANCE_ZERO = 64;

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function show(ambience: number, brilliance: number, keyTouch: number): void {
  $<HTMLInputElement>('pianoAmbience').value = String(ambience);
  $('pianoAmbienceValue').textContent = String(ambience);
  const b = brilliance - BRILLIANCE_ZERO;
  $<HTMLInputElement>('pianoBrilliance').value = String(b);
  $('pianoBrillianceValue').textContent = signed(b);
  $<HTMLSelectElement>('pianoKeyTouch').value = String(keyTouch);
}

/** Read the piano's settings; hide the panel when it does not answer (or nothing is connected). */
export async function refreshPianoPanel(): Promise<void> {
  const panel = $('pianoPanel');
  try {
    const [a, b, k] = await Promise.all((['ambience', 'brilliance', 'keyTouch'] as const).map(pianoGet));
    panel.hidden = a === null || b === null || k === null;
    if (!panel.hidden) show(a!, b!, k!);
  } catch {
    panel.hidden = true; // not connected, or not in the app shell
  }
}

async function set(setting: PianoSetting, value: number): Promise<void> {
  try {
    await pianoSet(setting, value);
    say($('pianoMsg'), '');
  } catch (e) {
    say($('pianoMsg'), `The piano didn't take it: ${String(e)}`);
  }
}

export function initPianoPanel(): void {
  const ambience = $<HTMLInputElement>('pianoAmbience');
  ambience.addEventListener('input', () => {
    $('pianoAmbienceValue').textContent = ambience.value;
    void set('ambience', Number(ambience.value));
  });
  const brilliance = $<HTMLInputElement>('pianoBrilliance');
  brilliance.addEventListener('input', () => {
    $('pianoBrillianceValue').textContent = signed(Number(brilliance.value));
    void set('brilliance', BRILLIANCE_ZERO + Number(brilliance.value));
  });
  const touch = $<HTMLSelectElement>('pianoKeyTouch');
  touch.addEventListener('change', () => void set('keyTouch', Number(touch.value)));
}
