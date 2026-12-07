/** Settings › Built-in sound: download the SoundFont, choose your own, test, and Windows' speaker. */
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { app } from '../app.ts';
import { builtinSoundfontStatus, cancelSoundfontDownload, defaultAudioOutput, downloadBuiltinSoundfont, openSoundSettings, rustNow, send } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { KEYS } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { isShowing } from '../ui/pages.ts';
import { fileName, reloadSound } from './builtin.ts';

const SOUNDFONT_BYTES = 39_900_972;
const mb = (n: number) => (n / 1e6).toFixed(1);
let downloading = false;

export async function refreshSoundPanel(): Promise<void> {
  const custom = localStorage.getItem(KEYS.soundfont);
  const sound = app.sound;
  let installed = false;
  let partial = 0;
  try { ({ installed, partial } = await builtinSoundfontStatus()); } catch { /* not in the app shell */ }
  const playing = sound ? ` Playing now${sound.running ? `, sound delay about ${sound.latencyMs} ms` : ' (click anywhere to start the audio)'}.` : '';
  $('sfStatus').textContent = custom
    ? `Using your SoundFont: ${fileName(custom)}.${playing}`
    : installed ? `MuseScore General is installed.${playing}`
    : partial ? `Part of the sounds is downloaded (${mb(partial)} of ${mb(SOUNDFONT_BYTES)} MB).` : 'The sounds are not downloaded yet.';
  $('sfDownload').hidden = installed || custom !== null;
  if (!downloading) $('sfDownload').textContent = partial ? 'Continue the download' : 'Download the sounds (40 MB, once)';
  $('sfBuiltin').hidden = custom === null;
  $('sfTest').hidden = sound === null;
  try { $('sfSpeaker').textContent = (await defaultAudioOutput()) ?? "Windows' speaker"; } catch { /* not in the app shell */ }
}

async function download(): Promise<void> {
  const msg = $('sfMsg');
  const bar = $('sfProgressBar');
  const btn = $<HTMLButtonElement>('sfDownload');
  btn.disabled = true;
  downloading = true;
  $('sfPause').hidden = false;
  $('sfProgress').hidden = false;
  say(msg, 'Connecting…');
  const stop = await listen<{ received: number; total: number | null }>('soundfont-progress', (e) => {
    const { received, total } = e.payload;
    bar.style.transform = `scaleX(${total ? received / total : 0})`;
    msg.textContent = total ? `Downloading… ${mb(received)} of ${mb(total)} MB` : `Downloading… ${mb(received)} MB`;
  });
  try {
    await downloadBuiltinSoundfont();
    say(msg, 'Sounds ready. Choose "Built-in sound" above and press Connect.', true);
  } catch (e) {
    reportError(e, { step: 'download-soundfont' });
    say(msg, String(e));
  } finally {
    stop();
    downloading = false;
    btn.disabled = false;
    $('sfPause').hidden = true;
    $('sfProgress').hidden = true;
    void refreshSoundPanel();
  }
}

async function useOwnSoundfont(): Promise<void> {
  const msg = $('sfMsg');
  const path = await openDialog({ multiple: false, directory: false, filters: [{ name: 'SoundFont', extensions: ['sf2', 'sf3', 'dls'] }] });
  if (typeof path !== 'string') return;
  const before = localStorage.getItem(KEYS.soundfont);
  localStorage.setItem(KEYS.soundfont, path);
  try {
    say(msg, app.sound ? 'Loading…' : '');
    await reloadSound();
    say(msg, `Using ${fileName(path)}.`, true);
  } catch (e) {
    if (before) localStorage.setItem(KEYS.soundfont, before);
    else localStorage.removeItem(KEYS.soundfont);
    say(msg, `Could not use that SoundFont: ${String(e instanceof Error ? e.message : e)}`);
  }
  void refreshSoundPanel();
}

async function useBuiltinSoundfont(): Promise<void> {
  localStorage.removeItem(KEYS.soundfont);
  try {
    await reloadSound();
  } catch (e) {
    $('sfMsg').textContent = String(e instanceof Error ? e.message : e);
  }
  void refreshSoundPanel();
}

export function initSoundPanel(): void {
  $('sfSpeakerChange').addEventListener('click', () => void openSoundSettings());
  // Back from Windows' sound settings: show the speaker now chosen.
  window.addEventListener('focus', () => { if (isShowing('settings')) void refreshSoundPanel(); });
  $('sfPause').addEventListener('click', () => void cancelSoundfontDownload());
  $('sfDownload').addEventListener('click', () => void download());
  $('sfOwn').addEventListener('click', () => void useOwnSoundfont());
  $('sfBuiltin').addEventListener('click', () => void useBuiltinSoundfont());
  $('sfTest').addEventListener('click', () => {
    const t = rustNow();
    send([60, 64, 67].flatMap((n) => [{ t, data: [0x90, n, 96] }, { t: t + 1200, data: [0x80, n, 0] }]));
  });
}
