/**
 * Settings › Piano: Ambience, Brilliance and Key Touch on the piano itself. Hidden unless the
 * connected piano answers; follows changes made on the piano or from the phone.
 */
import { $, say } from '../ui/dom.ts';
import { BRILLIANCE_ZERO, signed, type PianoValues } from './model.ts';
import { initPianoReports, onPianoChange, pianoValues, readPiano, setPiano } from './piano.ts';
import type { PianoSetting } from '../bridge.ts';

function show(v: PianoValues | null): void {
  $('pianoPanel').hidden = !v;
  if (!v) return;
  $<HTMLInputElement>('pianoAmbience').value = String(v.ambience);
  $('pianoAmbienceValue').textContent = String(v.ambience);
  const b = v.brilliance - BRILLIANCE_ZERO;
  $<HTMLInputElement>('pianoBrilliance').value = String(b);
  $('pianoBrillianceValue').textContent = signed(b);
  $<HTMLSelectElement>('pianoKeyTouch').value = String(v.keyTouch);
}

/** Read the piano's settings again (opening Settings, connecting). */
export async function refreshPianoPanel(): Promise<void> {
  await readPiano();
}

async function set(setting: PianoSetting, value: number): Promise<void> {
  try {
    await setPiano(setting, value);
    say($('pianoMsg'), '');
  } catch (e) {
    say($('pianoMsg'), `The piano didn't take it: ${String(e)}`);
  }
}

export function initPianoPanel(): void {
  initPianoReports();
  onPianoChange(() => show(pianoValues()));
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
