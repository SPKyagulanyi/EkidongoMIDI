/**
 * The sheet of the set-list song on stage, and where the player is in it. The place follows the
 * chords played (see ChordFollower) and can be moved by hand.
 */
import { ChordFollower, parseChordPro, parseChordSymbol, transposeSong, type EngineStatus, type Song } from '@ekidongo/engine';
import { app } from '../app.ts';
import { activeSetlist, type SetlistEntry } from '../library.ts';
import { onFrame } from '../perform/view.ts';
import { playableFrom } from './render.ts';

export interface SheetView {
  song: Song;
  /** The line being played (before the first chord: the first line). */
  line: number;
  /** Following has found the player's place (a chord matched). */
  following: boolean;
}

let loaded: { entry: SetlistEntry | null; text: string | undefined; transpose: number } = { entry: null, text: undefined, transpose: 0 };
let song: Song | null = null;
let follower: ChordFollower | null = null;
let lastChord = '';

/** The set-list song on stage, if any. */
export function songOnStage(): SetlistEntry | null {
  const list = activeSetlist(app.lib);
  return list?.entries[app.lib.position] ?? null;
}

/** The song after the one on stage (for the stage view). */
export function nextSongTitle(): string {
  const list = activeSetlist(app.lib);
  return list?.entries[app.lib.position + 1]?.title ?? '';
}

/** Read a sheet and move its chords (never throws). */
export function sheetSong(text: string | undefined, transpose = 0): Song | null {
  if (!text?.trim()) return null;
  return transposeSong(parseChordPro(text), transpose);
}

function load(entry: SetlistEntry | null): void {
  loaded = { entry, text: entry?.sheet, transpose: entry?.transpose ?? 0 };
  song = sheetSong(entry?.sheet, entry?.transpose ?? 0);
  follower = song ? new ChordFollower(song) : null;
}

/** Called every frame: notice a new song (or an edited sheet) and follow the chord. */
export function sheetTick(s: EngineStatus): void {
  const entry = songOnStage();
  if (entry !== loaded.entry || entry?.sheet !== loaded.text || (entry?.transpose ?? 0) !== loaded.transpose) load(entry);
  if (s.chord === lastChord) return;
  lastChord = s.chord;
  const chord = parseChordSymbol(s.chord);
  if (chord && follower) follower.onChord(chord);
}

export function currentSheet(): SheetView | null {
  if (!song || !follower) return null;
  const following = follower.line >= 0;
  return { song, line: following ? follower.line : playableFrom(song, 0), following };
}

/** Move by hand to the next or previous line with chords. */
export function stepSheet(delta: 1 | -1): void {
  follower?.stepLine(delta);
}

/** Back to the top of the sheet. */
export function restartSheet(): void {
  follower?.reset();
}

/** Follow the chords every frame (before the views that show the sheet draw). */
export const initSheetState = () => onFrame(sheetTick);
