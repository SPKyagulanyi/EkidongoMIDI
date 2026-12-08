/**
 * Performance recording on screen: ● Rec (R, or a learned pedal) records what you play with the band;
 * the Takes page lists the takes to play back, rename, save as MIDI or audio, or delete.
 */
import { save } from '@tauri-apps/plugin-dialog';
import { takeToSmf, type Take } from '@ekidongo/engine';
import { app } from '../app.ts';
import { lightState } from '../controls/lights.ts';
import { handleAction } from '../controls/panel.ts';
import { addShortcut } from '../perform/shortcuts.ts';
import { onFrame } from '../perform/view.ts';
import { songOnStage } from '../sheet/state.ts';
import { $, el, say } from '../ui/dom.ts';
import { afterPageChange, showPage } from '../ui/pages.ts';
import { initCapture, isRecording, recordedMs, startRecording, stopRecording } from './capture.ts';
import { playedMs, playingFile, playingTake, playTake, stopPlayback } from './playback.ts';
import { copyTakeAudio, pianoAudioHint, SILENT_DB, startPianoAudio, stopPianoAudio } from './piano-audio.ts';
import { deleteTake, loadTakes, saveTake, writeExport, type StoredTake } from './store.ts';
import { renderWav } from './wav.ts';
import './recording.css';

let takes: StoredTake[] = [];
let confirmDelete: string | null = null;
let busy: string | null = null; // the take being saved as audio

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'take';

async function toggleRecording(): Promise<void> {
  if (playingTake()) return; // the take playing would be recorded too
  if (!isRecording()) {
    if (startRecording()) paintButton(true);
    return;
  }
  const at = new Date();
  const title = songOnStage()?.title ?? app.engine?.status(0).styleName ?? 'Take';
  const done = await stopRecording(`${title} · ${when(at.toISOString())}`, at);
  paintButton(true);
  if (!done) return flash('Nothing played');
  const { file, take } = done;
  try {
    await saveTake(file, take);
    takes = [{ file, take }, ...takes.filter((t) => t.file !== file)];
    flash(done.silentAudio ? 'Saved (no piano audio)' : 'Saved ✓');
  } catch (e) {
    flash('Not saved');
    console.error('[recording] save failed', e);
  }
}

let flashUntil = 0;
let flashText = '';
function flash(text: string): void {
  flashText = text;
  flashUntil = performance.now() + 2000;
  paintButton(true);
}

let shownText = '';
function paintButton(force = false): void {
  const rec = isRecording();
  const text = rec ? `● ${clock(recordedMs())}` : performance.now() < flashUntil ? flashText : '● Rec';
  if (!force && text === shownText) return;
  shownText = text;
  const b = $('takeRec');
  b.textContent = text;
  b.setAttribute('aria-pressed', String(rec));
  b.classList.toggle('recording', rec);
  b.toggleAttribute('disabled', !!playingTake());
}

async function exportMidi(t: StoredTake): Promise<void> {
  const path = await save({ defaultPath: `${safeName(t.take.name)}.mid`, filters: [{ name: 'MIDI file', extensions: ['mid'] }] });
  if (!path) return;
  await writeExport(path, takeToSmf(t.take));
  say($('takesMsg'), `Saved ${path}`, true);
}

/** Release and reverb tails after the last note, when recording from the piano. */
const TAIL_MS = 2500;

/**
 * Record a take's audio from the piano by playing it back (real time): the piano's own sound, as
 * good as recording it live. The audio is kept with the take, so the next save is instant.
 */
async function recordFromPiano(t: StoredTake): Promise<boolean> {
  const audioFile = t.file.replace(/\.json$/, '.wav');
  if (!(await startPianoAudio(audioFile))) return false;
  say($('takesMsg'), 'Recording from the piano: please keep your hands off the keys until it finishes.', true);
  await new Promise<void>((resolve) => {
    playTake(t.file, t.take, () => setTimeout(resolve, TAIL_MS));
    renderTakes();
  });
  const info = await stopPianoAudio();
  if (!info || info.peakDb <= SILENT_DB) throw new Error("The piano's audio stayed silent: check that the piano is on and its volume is up.");
  t.take = { ...t.take, audio: info.file };
  await saveTake(t.file, t.take);
  return true;
}

async function exportAudio(t: StoredTake): Promise<void> {
  const path = await save({ defaultPath: `${safeName(t.take.name)}.wav`, filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
  if (!path) return;
  busy = t.file;
  renderTakes();
  try {
    // Best: the piano's own sound (recorded with the take, or now by playing it back). Otherwise the built-in sound.
    if (t.take.audio || (pianoAudioHint() && (await recordFromPiano(t)))) {
      await copyTakeAudio(t.take.audio!, path);
    } else {
      const wav = await renderWav(t.take, (f) => say($('takesMsg'), `Making the audio with the built-in sound… ${Math.round(f * 100)}%`, true));
      await writeExport(path, wav);
    }
    say($('takesMsg'), `Saved ${path}`, true);
  } finally {
    busy = null;
    renderTakes();
  }
}

function run(job: () => Promise<void>): void {
  job().catch((e: unknown) => say($('takesMsg'), e instanceof Error ? e.message : String(e), false));
}

function takeRow(t: StoredTake): HTMLElement {
  const playingThis = playingFile() === t.file;
  const name = el('input', { type: 'text', className: 'grow', value: t.take.name });
  name.setAttribute('aria-label', 'Take name');
  name.addEventListener('keydown', (e) => e.stopPropagation());
  name.addEventListener('change', () => run(async () => {
    const renamed: Take = { ...t.take, name: name.value.trim() || t.take.name };
    await saveTake(t.file, renamed);
    t.take = renamed;
  }));
  const button = (label: string, fn: () => void, cls = '') => {
    const b = el('button', { textContent: label, className: cls });
    b.addEventListener('click', fn);
    return b;
  };
  const play = button(playingThis ? '■ Stop' : '▶ Play', () => {
    if (playingThis) stopPlayback();
    else playTake(t.file, t.take, () => { renderTakes(); paintButton(true); });
    renderTakes();
    paintButton(true);
  }, 'primary');
  play.toggleAttribute('disabled', isRecording() || busy !== null);
  const audio = button(busy === t.file ? 'Making audio…' : 'Save audio…', () => run(() => exportAudio(t)));
  audio.title = t.take.audio ? "The piano's own sound, recorded with this take"
    : pianoAudioHint() ? 'Plays the take on the piano and records its sound (takes as long as the take)' : 'Made with the built-in sound';
  audio.toggleAttribute('disabled', busy !== null || isRecording());
  const del = button(confirmDelete === t.file ? 'Tap again to delete' : 'Delete', () => run(async () => {
    if (confirmDelete !== t.file) { confirmDelete = t.file; return renderTakes(); }
    if (playingThis) stopPlayback();
    await deleteTake(t.file);
    takes = takes.filter((x) => x !== t);
    confirmDelete = null;
    renderTakes();
  }), 'secondary');
  const progress = el('span', { className: 'muted small take-time', textContent: playingThis ? `${clock(playedMs())} / ${clock(t.take.durationMs)}` : clock(t.take.durationMs) });
  progress.dataset.file = t.file;
  return el('li', { className: 'take' },
    el('div', { className: 'take-name' }, name,
      el('span', { className: 'muted small', textContent: when(t.take.recordedAt) + (t.take.audio ? ' · piano audio' : '') }), progress),
    el('div', { className: 'take-actions' }, play, button('Save MIDI…', () => run(() => exportMidi(t))), audio, del));
}

function renderTakes(): void {
  const empty = el('li', { className: 'muted', textContent: 'No takes yet. On the playing screen press ● Rec (or R), play, and press it again to stop.' });
  $('takeList').replaceChildren(...(takes.length ? takes.map(takeRow) : [empty]));
}

async function openTakes(): Promise<void> {
  confirmDelete = null;
  showPage('takes');
  try {
    takes = await loadTakes();
  } catch (e) {
    say($('takesMsg'), `Could not read the recordings: ${String(e)}`, false);
  }
  renderTakes();
}

export function initRecording(): void {
  initCapture();
  $('takeRec').addEventListener('click', () => void toggleRecording());
  $('takesBtn').addEventListener('click', () => void openTakes());
  handleAction('record', () => void toggleRecording());
  lightState('record', isRecording);
  addShortcut((k) => (k === 'r' ? (void toggleRecording(), true) : false));
  onFrame(() => paintButton());
  // The playing time on the Takes page.
  setInterval(() => {
    const t = playingTake();
    if (!t) return;
    const row = document.querySelector<HTMLElement>(`.take-time[data-file="${playingFile() ?? ''}"]`);
    if (row) row.textContent = `${clock(playedMs())} / ${clock(t.durationMs)}`;
  }, 250);
  afterPageChange((p) => { if (p !== 'takes') confirmDelete = null; });
}
