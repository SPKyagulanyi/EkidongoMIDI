/**
 * Song sheets in ChordPro, the open chord-sheet format (chordpro.org): lyrics with chords in brackets
 * ("[G]Amazing [C]grace"), and directives in braces ({title: …}, {start_of_chorus}).
 *
 * Supported: title/t, subtitle/st, artist, key, tempo, time, comment/c/ci/cb, the section pairs
 * start_of_X / end_of_X (and the short soc/eoc, sov/eov, sob/eob), {chorus} to repeat the last chorus,
 * and grids (bars of chords: "| G . . . | C . D . |"). Unknown directives are ignored, as the
 * specification asks.
 */

export interface SheetSegment {
  /** Chord written above this piece of text, if any. */
  chord?: string;
  text: string;
}

export type SheetLine =
  | { kind: 'lyrics'; segments: SheetSegment[] }
  /** A line of chords only (a grid bar line, or an instrumental line). */
  | { kind: 'chords'; chords: string[] }
  | { kind: 'comment'; text: string }
  | { kind: 'section'; name: string; label: string }
  | { kind: 'empty' };

export interface Song {
  title: string;
  subtitle?: string;
  artist?: string;
  key?: string;
  tempo?: number;
  time?: string;
  lines: SheetLine[];
}

const SHORT: Record<string, string> = {
  t: 'title', st: 'subtitle', c: 'comment', ci: 'comment', cb: 'comment', comment_italic: 'comment', comment_box: 'comment', highlight: 'comment',
  soc: 'start_of_chorus', eoc: 'end_of_chorus', sov: 'start_of_verse', eov: 'end_of_verse',
  sob: 'start_of_bridge', eob: 'end_of_bridge', sot: 'start_of_tab', eot: 'end_of_tab', sog: 'start_of_grid', eog: 'end_of_grid',
};

const SECTION_LABELS: Record<string, string> = { chorus: 'Chorus', verse: 'Verse', bridge: 'Bridge', tab: 'Tab', grid: 'Chords', intro: 'Intro', outro: 'Outro', instrumental: 'Instrumental' };
const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** "[G]Amazing [C]grace" → segments. Text before the first chord has no chord. */
export function parseLyricLine(line: string): SheetSegment[] {
  const segments: SheetSegment[] = [];
  const re = /\[([^\]]*)\]/g;
  let last = 0;
  let chord: string | undefined;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const text = line.slice(last, m.index);
    if (text || chord !== undefined) segments.push(chord !== undefined ? { chord, text } : { text });
    chord = m[1]!.trim();
    last = m.index + m[0].length;
  }
  const tail = line.slice(last);
  if (tail || chord !== undefined) segments.push(chord !== undefined ? { chord, text: tail } : { text: tail });
  return segments;
}

/** A grid line: bar marks and chords ("| G . . . | C . D . |"); "." and "/" repeat the beat before. */
function gridChords(line: string): string[] {
  return line.split(/[\s|]+/).filter((tok) => tok && !/^[./%x:]+$/.test(tok) && !/^\d+$/.test(tok));
}

/** Read a ChordPro text. Never throws: anything unreadable is kept as a comment or ignored. */
export function parseChordPro(text: string): Song {
  const song: Song = { title: '', lines: [] };
  const choruses: SheetLine[][] = [];
  let current: SheetLine[] | null = null;
  let inGrid = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (line.startsWith('#')) continue; // a ChordPro comment, never shown
    const d = /^\s*\{\s*([a-zA-Z_]+)(?:[\s:]\s*(.*?))?\s*\}\s*$/.exec(line);
    if (d) {
      const name = SHORT[d[1]!.toLowerCase()] ?? d[1]!.toLowerCase();
      const value = (d[2] ?? '').trim();
      if (name === 'title') song.title = value;
      else if (name === 'subtitle') song.subtitle = value;
      else if (name === 'artist') song.artist = value;
      else if (name === 'key') song.key = value;
      else if (name === 'time') song.time = value;
      else if (name === 'tempo') {
        const bpm = Number.parseFloat(value);
        if (Number.isFinite(bpm) && bpm > 0) song.tempo = bpm;
      } else if (name === 'comment') song.lines.push({ kind: 'comment', text: value });
      else if (name.startsWith('start_of_')) {
        const kind = name.slice('start_of_'.length);
        song.lines.push({ kind: 'section', name: kind, label: value || SECTION_LABELS[kind] || titleCase(kind) });
        inGrid = kind === 'grid';
        if (kind === 'chorus') { current = []; choruses.push(current); }
      } else if (name.startsWith('end_of_')) {
        inGrid = false;
        current = null;
      } else if (name === 'chorus') {
        // Repeat the last chorus, so it can be followed like any other part of the song.
        const last = choruses[choruses.length - 1];
        song.lines.push({ kind: 'section', name: 'chorus', label: value || 'Chorus' }, ...(last ? last.map((l) => JSON.parse(JSON.stringify(l)) as SheetLine) : []));
      }
      continue;
    }
    let sheetLine: SheetLine;
    if (!line.trim()) sheetLine = { kind: 'empty' };
    else if (inGrid || /^\s*\|/.test(line)) sheetLine = { kind: 'chords', chords: gridChords(line) };
    else {
      const segments = parseLyricLine(line);
      // Only chords and spaces: an instrumental line.
      sheetLine = segments.every((s) => !s.text.trim()) && segments.some((s) => s.chord)
        ? { kind: 'chords', chords: segments.flatMap((s) => (s.chord ? [s.chord] : [])) }
        : { kind: 'lyrics', segments };
    }
    song.lines.push(sheetLine);
    current?.push(sheetLine);
  }
  // Blank lines at the start and end carry nothing.
  while (song.lines[0]?.kind === 'empty') song.lines.shift();
  while (song.lines[song.lines.length - 1]?.kind === 'empty') song.lines.pop();
  return song;
}

/** Every chord of the sheet, in reading order, with the line it is on. */
export function chordsInOrder(song: Song): { line: number; chord: string }[] {
  const out: { line: number; chord: string }[] = [];
  song.lines.forEach((l, line) => {
    if (l.kind === 'lyrics') for (const s of l.segments) { if (s.chord) out.push({ line, chord: s.chord }); }
    else if (l.kind === 'chords') for (const chord of l.chords) out.push({ line, chord });
  });
  return out;
}

/** Write a song back as ChordPro (after transposing or converting). */
export function writeChordPro(song: Song): string {
  const out: string[] = [];
  if (song.title) out.push(`{title: ${song.title}}`);
  if (song.subtitle) out.push(`{subtitle: ${song.subtitle}}`);
  if (song.artist) out.push(`{artist: ${song.artist}}`);
  if (song.key) out.push(`{key: ${song.key}}`);
  if (song.tempo) out.push(`{tempo: ${song.tempo}}`);
  if (song.time) out.push(`{time: ${song.time}}`);
  let open: string | null = null;
  const close = () => { if (open) out.push(`{end_of_${open}}`); open = null; };
  for (const l of song.lines) {
    if (l.kind === 'section') { close(); open = l.name; out.push(`{start_of_${l.name}${l.label !== (SECTION_LABELS[l.name] ?? titleCase(l.name)) ? `: ${l.label}` : ''}}`); }
    else if (l.kind === 'comment') out.push(`{comment: ${l.text}}`);
    else if (l.kind === 'empty') out.push('');
    else if (l.kind === 'chords') out.push(open === 'grid' ? `| ${l.chords.join(' | ')} |` : l.chords.map((c) => `[${c}]`).join(' '));
    else out.push(l.segments.map((s) => (s.chord !== undefined ? `[${s.chord}]` : '') + s.text).join(''));
  }
  close();
  return out.join('\n');
}
