/** Draw sheet lines: chords sit above the syllable they belong to. Shared by every view of a sheet. */
import type { SheetLine, Song } from '@ekidongo/engine';
import { el } from '../ui/dom.ts';
// The styles travel with the renderer, so every window that draws a sheet (strip, editor, stage) gets them.
import './sheet.css';

/** One line as an element. Section names and comments are small labels. */
export function renderLine(line: SheetLine, className = ''): HTMLElement {
  const cls = (base: string) => `${base} ${className}`.trim();
  switch (line.kind) {
    case 'section': return el('div', { className: cls('sheet-label'), textContent: line.label });
    case 'comment': return el('div', { className: cls('sheet-label comment'), textContent: line.text });
    case 'empty': return el('div', { className: cls('sheet-gap') });
    case 'chords': return el('div', { className: cls('sheet-line chords-only') }, ...line.chords.map((c) => el('span', { className: 'ch', textContent: c })));
    case 'lyrics': {
      const hasChords = line.segments.some((s) => s.chord);
      return el('div', { className: cls(`sheet-line${hasChords ? ' with-chords' : ''}`) }, ...line.segments.map((s) =>
        el('span', { className: 'seg' },
          el('span', { className: 'ch', textContent: s.chord ?? '' }),
          // A chord over nothing (end of line) still needs room.
          el('span', { className: 'tx', textContent: s.text || (s.chord ? ' ' : '') }))));
    }
  }
}

/** Lines that can be "where you are": words or chords. */
export const isPlayable = (l: SheetLine | undefined) => l?.kind === 'lyrics' || l?.kind === 'chords';

/** The playable line at or after `from` (for showing the start before any chord is played). */
export function playableFrom(song: Song, from: number): number {
  for (let i = Math.max(0, from); i < song.lines.length; i++) if (isPlayable(song.lines[i])) return i;
  return -1;
}

/** The section name or comment that heads line `i` (the nearest one above it). */
export function headingOf(song: Song, i: number): string {
  for (let k = i - 1; k >= 0; k--) {
    const l = song.lines[k]!;
    if (l.kind === 'section') return l.label;
    if (l.kind === 'comment') return l.text;
  }
  return '';
}

/** The whole sheet (editor preview). */
export function renderSong(song: Song): HTMLElement[] {
  const head = [song.title, song.artist, song.key && `Key ${song.key}`, song.tempo && `${song.tempo} BPM`, song.time].filter(Boolean).join(' · ');
  return [...(head ? [el('div', { className: 'sheet-title', textContent: head })] : []), ...song.lines.map((l) => renderLine(l))];
}
