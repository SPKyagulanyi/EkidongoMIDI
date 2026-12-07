/**
 * What the stage view shows, as plain data: built in the main window from the engine and the sheet,
 * and sent as is to a second window (projector or monitor).
 */
import type { EngineStatus, SheetLine } from '@ekidongo/engine';
import { sectionName } from '../perform/section-names.ts';
import { headingOf, isPlayable } from '../sheet/render.ts';
import { currentSheet, nextSongTitle, songOnStage } from '../sheet/state.ts';
import { app } from '../app.ts';
import { activeSetlist } from '../library.ts';

export interface StageSnapshot {
  chord: string;
  section: string;
  /** What is queued, or a state word ("Stopped", "Waiting for your left hand"). */
  queued: string;
  running: boolean;
  beat: number;
  beatsPerBar: number;
  tempo: number;
  song: string;
  /** "Song 2 of 6", empty without a set list. */
  songPos: string;
  nextSong: string;
  /** Sheet lines from the current one on (empty without a sheet). */
  lines: SheetLine[];
  /** Index in `lines` of the line being played. */
  current: number;
  heading: string;
}

/** How many sheet lines the stage view shows. */
const SHEET_LINES = 7;

function sheetWindow(): Pick<StageSnapshot, 'lines' | 'current' | 'heading'> {
  const view = currentSheet();
  if (!view) return { lines: [], current: -1, heading: '' };
  const { song, line } = view;
  // One line of what was just sung, then what comes, skipping blank lines.
  let start = line;
  for (let k = line - 1; k >= 0; k--) if (isPlayable(song.lines[k])) { start = k; break; }
  const lines: SheetLine[] = [];
  let current = 0;
  for (let i = start; i < song.lines.length && lines.length < SHEET_LINES; i++) {
    const l = song.lines[i]!;
    if (l.kind === 'empty' && lines.length === 0) continue;
    if (i === line) current = lines.length;
    lines.push(l);
  }
  return { lines, current, heading: headingOf(song, line) };
}

export function buildSnapshot(s: EngineStatus): StageSnapshot {
  const list = activeSetlist(app.lib);
  const queued = s.queue.length
    ? `Next: ${s.queue.map(sectionName).join(' → ')}`
    : s.fading ? `Fading ${s.fading}` : s.running ? '' : s.syncStart ? 'Waiting for your left hand' : 'Stopped';
  return {
    chord: s.chord,
    section: sectionName(s.running ? s.section : s.lastMain),
    queued,
    running: s.running,
    beat: s.beat,
    beatsPerBar: s.beatsPerBar,
    tempo: Math.round(s.tempo),
    song: songOnStage()?.title ?? '',
    songPos: list && list.entries.length ? `Song ${app.lib.position + 1} of ${list.entries.length}` : '',
    nextSong: nextSongTitle(),
    ...sheetWindow(),
  };
}
