/**
 * The sheet editor, opened from a song in a set list: type or paste the words and chords (ChordPro or
 * plain chords over lyrics), or load a file; transpose; see it as it will show on stage.
 */
import { looksLikeChordPro, plainToChordPro } from '@ekidongo/engine';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { persist } from '../app.ts';
import { readSheetFile } from '../bridge.ts';
import { cleanSheet, MAX_SHEET_CHARS, type Setlist } from '../library.ts';
import { addSongRowControls } from '../setlists/page.ts';
import { $, el, say } from '../ui/dom.ts';
import { renderSong } from './render.ts';
import { chartOf, saveChartMidi } from '../song-player/chart-play.ts';
import { sheetSong } from './state.ts';

const EXAMPLE = '{title: Amazing Grace}\n{key: G}\n\n{start_of_verse}\nA[G]mazing [G7]grace, how [C]sweet the [G]sound\n{end_of_verse}';

let editing: { list: Setlist; index: number; done: () => void } | null = null;
let transpose = 0;

const text = () => $<HTMLTextAreaElement>('sheetText');

/** The text as it will be kept: plain chords over lyrics become ChordPro. */
function asChordPro(raw: string, title: string): string {
  return raw.trim() && !looksLikeChordPro(raw) ? plainToChordPro(raw, title) : raw;
}

function preview(): void {
  const title = editing?.list.entries[editing.index]?.title ?? '';
  const song = sheetSong(asChordPro(text().value, title), transpose);
  $('sheetPreview').replaceChildren(...(song ? renderSong(song) : [el('p', { className: 'muted small', textContent: 'The sheet shows here as it will on stage.' })]));
  $('sheetTranspose').textContent = transpose === 0 ? '0' : `${transpose > 0 ? '+' : '−'}${Math.abs(transpose)}`;
}

function open(list: Setlist, index: number, done: () => void): void {
  const entry = list.entries[index];
  if (!entry) return;
  editing = { list, index, done };
  transpose = entry.transpose ?? 0;
  $('sheetSongTitle').textContent = entry.title;
  text().value = entry.sheet ?? '';
  text().placeholder = `Paste the words and chords here. Chords in brackets (ChordPro) or on their own line above the words both work.\nTo play it with the style, add bar lines ("| G . . . | C . D . |") and marks: {intro}, {main:B}, {fill}, {ending}.\n\n${EXAMPLE}`;
  say($('sheetMsg'), '');
  preview();
  $<HTMLDialogElement>('sheetDialog').showModal();
  text().focus();
}

function save(): void {
  if (!editing) return;
  const entry = editing.list.entries[editing.index];
  if (!entry) return;
  const raw = text().value;
  if (raw.length > MAX_SHEET_CHARS) return say($('sheetMsg'), 'That sheet is too long to keep.');
  const cleaned = cleanSheet({ ...entry, sheet: asChordPro(raw, entry.title), transpose });
  delete entry.sheet;
  delete entry.transpose;
  Object.assign(entry, cleaned);
  persist();
  editing.done();
  close();
}

/** The chart in the editor, as it is now (not yet saved), played by the loaded style. */
async function saveMidi(): Promise<void> {
  const title = editing?.list.entries[editing.index]?.title ?? 'Song';
  const chart = chartOf(text().value, transpose);
  if (!chart) return say($('sheetMsg'), 'Add bar lines to play a chart, for example: | G . . . | C . D . |');
  try {
    const path = await saveChartMidi(chart, title);
    if (path) say($('sheetMsg'), `Saved ${path}`, true);
  } catch (e) {
    say($('sheetMsg'), String(e));
  }
}

function close(): void {
  editing = null;
  $<HTMLDialogElement>('sheetDialog').close();
}

async function loadFile(): Promise<void> {
  try {
    const path = await openDialog({ multiple: false, directory: false, filters: [{ name: 'Song sheets', extensions: ['cho', 'chopro', 'chordpro', 'crd', 'pro', 'txt'] }] });
    if (typeof path !== 'string') return;
    text().value = await readSheetFile(path);
    preview();
  } catch (e) {
    say($('sheetMsg'), String(e));
  }
}

export function initSheetEditor(): void {
  addSongRowControls((list, index, rerender) => {
    const entry = list.entries[index]!;
    const b = el('button', { className: entry.sheet ? 'has-sheet' : '', textContent: entry.sheet ? 'Sheet ✓' : 'Sheet' });
    b.setAttribute('aria-label', `${entry.sheet ? 'Edit' : 'Add'} the words and chords of ${entry.title}`);
    b.addEventListener('click', () => open(list, index, rerender));
    return [b];
  });
  text().addEventListener('input', preview);
  $('sheetLoad').addEventListener('click', () => void loadFile());
  $('sheetDown').addEventListener('click', () => { transpose = Math.max(-11, transpose - 1); preview(); });
  $('sheetUp').addEventListener('click', () => { transpose = Math.min(11, transpose + 1); preview(); });
  $('sheetSave').addEventListener('click', save);
  $('sheetMidi').addEventListener('click', () => void saveMidi());
  $('sheetCancel').addEventListener('click', close);
  $<HTMLDialogElement>('sheetDialog').addEventListener('close', () => (editing = null));
}
