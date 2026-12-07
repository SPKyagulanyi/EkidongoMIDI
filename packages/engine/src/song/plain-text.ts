/**
 * Plain chord sheets, as found on the web and in notebooks: a line of chords above each line of
 * lyrics, lined up by column. Converted to ChordPro so the rest of the app has one format.
 *
 *     G         C       G
 *     Amazing grace, how sweet the sound   →   [G]Amazing [C]grace, how [G]sweet the sound
 */
import { isChordSymbol } from './chord-symbol.ts';

/** A line made only of chord symbols (and bar marks or repeat signs such as "x2"). */
export function isChordLine(line: string): boolean {
  const tokens = line.trim().split(/\s+/).filter((t) => t && !/^(\||\/|-|x\d+|\(x?\d+\)|%)$/i.test(t));
  return tokens.length > 0 && tokens.every((t) => isChordSymbol(t.replace(/^\(|\)$/g, '')));
}

/** Chords and the column each starts at. */
function chordColumns(line: string): { col: number; chord: string }[] {
  const out: { col: number; chord: string }[] = [];
  const re = /\S+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const chord = m[0].replace(/^\(|\)$/g, '');
    if (isChordSymbol(chord)) out.push({ col: m.index, chord });
  }
  return out;
}

/** Put the chords into the lyric line at their columns (past its end, padded with spaces). */
export function mergeChordLine(chords: string, lyrics: string): string {
  let out = '';
  let at = 0;
  for (const { col, chord } of chordColumns(chords)) {
    const text = lyrics.padEnd(col).slice(at, col);
    out += `${text}[${chord}]`;
    at = Math.max(at, col);
  }
  return out + lyrics.slice(at);
}

/** "[Chorus]", "Verse 2:", "BRIDGE" on a line of their own. */
const SECTION_RE = /^\s*\[?\s*(intro|verse|chorus|refrain|pre-?chorus|bridge|outro|ending|interlude|instrumental|tag)(\s*\d+)?\s*\]?\s*:?\s*$/i;

/** True when the text already uses ChordPro (directives or bracketed chords). */
export const looksLikeChordPro = (text: string) => /^\s*\{[a-z_]+[:\s}]/im.test(text) || /\[[A-H][^\]\s]{0,10}\]\S/.test(text);

/** Convert a plain chords-over-lyrics sheet to ChordPro. The first line becomes the title when it is plain text. */
export function plainToChordPro(text: string, title?: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  if (title) out.push(`{title: ${title}}`);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\s+$/, '');
    const next = lines[i + 1]?.replace(/\s+$/, '') ?? '';
    const section = SECTION_RE.exec(line);
    if (section) {
      out.push(`{comment: ${line.trim().replace(/^\[|\]$/g, '').replace(/:$/, '').trim()}}`);
    } else if (isChordLine(line)) {
      if (next.trim() && !isChordLine(next) && !SECTION_RE.test(next)) {
        out.push(mergeChordLine(line, next));
        i++;
      } else {
        out.push(chordColumns(line).map((c) => `[${c.chord}]`).join(' '));
      }
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}
