/**
 * The sheet on the playing screen: the line being played, large, and the next one below it, like a
 * prompter. Shown only when the song on stage has a sheet.
 */
import { handleAction } from '../controls/panel.ts';
import { onFrame } from '../perform/view.ts';
import { $ } from '../ui/dom.ts';
import { isShowing } from '../ui/pages.ts';
import { headingOf, isPlayable, renderLine } from './render.ts';
import { currentSheet, stepSheet } from './state.ts';

let drawn: { song: unknown; line: number } = { song: null, line: -2 };

function paint(): void {
  if (!isShowing('perform')) return;
  const view = currentSheet();
  $('sheetStrip').hidden = !view;
  if (!view || (drawn.song === view.song && drawn.line === view.line)) return;
  drawn = { song: view.song, line: view.line };
  const { song, line } = view;
  let next = line + 1;
  while (next < song.lines.length && !isPlayable(song.lines[next])) next++;
  $('sheetHeading').textContent = headingOf(song, line) || song.title;
  const now = song.lines[line];
  const after = song.lines[next];
  $('sheetNow').replaceChildren(...(now ? [renderLine(now, 'is-now')] : []));
  $('sheetNext').replaceChildren(...(after ? [renderLine(after, 'is-next')] : []));
}

export function initSheetStrip(): void {
  $('sheetPrev').addEventListener('click', () => stepSheet(-1));
  $('sheetNextBtn').addEventListener('click', () => stepSheet(1));
  handleAction('sheetNext', () => stepSheet(1));
  handleAction('sheetPrev', () => stepSheet(-1));
  onFrame(paint);
}
