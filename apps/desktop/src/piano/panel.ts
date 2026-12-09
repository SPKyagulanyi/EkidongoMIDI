/**
 * Settings › Piano: the piano's own settings (volume, Ambience, Brilliance, Key Touch) and its
 * metronome. Hidden unless the connected piano answers; each control hides when the piano doesn't
 * have that setting. Follows changes made on the piano or from the phone.
 */
import { status } from '../app.ts';
import type { PianoSetting } from '../bridge.ts';
import { $, say } from '../ui/dom.ts';
import { BRILLIANCE_ZERO, METRONOME_BEATS, PIANO_RANGE, shown, signed, type PianoValues } from './model.ts';
import { initHeadphonesNote } from './headphones.ts';
import { initPianoReports, onPianoChange, pianoValues, readPiano, setPiano } from './piano.ts';

/** The row holding a control (its label), hidden when the piano lacks the setting. */
const rowOf = (id: string) => $(id).closest('label') ?? $(id);

function showValue(v: PianoValues, setting: PianoSetting, input: string, show: (n: number) => void): void {
  const value = v[setting];
  rowOf(input).hidden = value === null;
  if (value !== null) show(value);
}

function show(v: PianoValues | null): void {
  $('pianoPanel').hidden = !v;
  if (!v) return;
  const range = (id: string, label: string, text: string, value: number) => {
    $<HTMLInputElement>(id).value = String(value);
    $(label).textContent = text;
  };
  showValue(v, 'masterVolume', 'pianoVolume', (n) => range('pianoVolume', 'pianoVolumeValue', String(n), n));
  showValue(v, 'ambience', 'pianoAmbience', (n) => range('pianoAmbience', 'pianoAmbienceValue', String(n), n));
  showValue(v, 'brilliance', 'pianoBrilliance', (n) => range('pianoBrilliance', 'pianoBrillianceValue', signed(n - BRILLIANCE_ZERO), n - BRILLIANCE_ZERO));
  showValue(v, 'keyTouch', 'pianoKeyTouch', (n) => ($<HTMLSelectElement>('pianoKeyTouch').value = String(n)));
  $('pianoMetronome').hidden = v.metronome === null;
  if (v.metronome === null) return;
  const on = v.metronome === 1;
  const btn = $('pianoMetronomeOn');
  btn.textContent = on ? 'Stop metronome' : 'Start metronome';
  btn.setAttribute('aria-pressed', String(on));
  const tempo = $<HTMLInputElement>('pianoTempo');
  if (v.tempo !== null && document.activeElement !== tempo) tempo.value = String(v.tempo);
  showValue(v, 'metronomeBeat', 'pianoBeat', (n) => ($<HTMLSelectElement>('pianoBeat').value = String(n)));
  showValue(v, 'metronomeVolume', 'pianoMetVolume', (n) => range('pianoMetVolume', 'pianoMetVolumeValue', shown('metronomeVolume', n), n));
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

/** A slider that sends as it moves, showing its value as it goes. */
function slider(id: string, label: string, setting: PianoSetting, toPiano: (n: number) => number, text: (n: number) => string): void {
  const input = $<HTMLInputElement>(id);
  input.addEventListener('input', () => {
    const n = Number(input.value);
    $(label).textContent = text(n);
    void set(setting, toPiano(n));
  });
}

export function initPianoPanel(): void {
  initPianoReports();
  initHeadphonesNote();
  onPianoChange(() => show(pianoValues()));
  $('pianoBeat').replaceChildren(...METRONOME_BEATS.map((b, i) => new Option(i === 0 ? '0/4 (no accent)' : b, String(i))));
  slider('pianoVolume', 'pianoVolumeValue', 'masterVolume', (n) => n, String);
  slider('pianoAmbience', 'pianoAmbienceValue', 'ambience', (n) => n, String);
  slider('pianoBrilliance', 'pianoBrillianceValue', 'brilliance', (n) => BRILLIANCE_ZERO + n, signed);
  slider('pianoMetVolume', 'pianoMetVolumeValue', 'metronomeVolume', (n) => n, (n) => shown('metronomeVolume', n));
  const touch = $<HTMLSelectElement>('pianoKeyTouch');
  touch.addEventListener('change', () => void set('keyTouch', Number(touch.value)));
  const beat = $<HTMLSelectElement>('pianoBeat');
  beat.addEventListener('change', () => void set('metronomeBeat', Number(beat.value)));
  $('pianoMetronomeOn').addEventListener('click', () => void set('metronome', pianoValues()?.metronome === 1 ? 0 : 1));
  const tempo = $<HTMLInputElement>('pianoTempo');
  const [lo, hi] = PIANO_RANGE.tempo;
  tempo.addEventListener('change', () => {
    const bpm = Math.round(Number(tempo.value));
    if (bpm >= lo && bpm <= hi) void set('tempo', bpm);
  });
  $('pianoTempoBand').addEventListener('click', () => {
    const bpm = status()?.tempo;
    if (bpm) void set('tempo', Math.max(lo, Math.min(hi, Math.round(bpm))));
  });
}
