/**
 * A chord chart for the song player: the bar lines of a ChordPro sheet ("| G . . . | C . D . |"),
 * with section marks that steer the style, like Band-in-a-Box or vArranger song chords:
 *
 *   {intro} {intro:2}   start with an intro (1 to 3)
 *   {main:B}            Main A to D from this bar
 *   {fill}  {break}     this bar is a fill or a break
 *   {ending} {ending:2} the ending starts at this bar; the song stops when it ends
 *
 * In a bar, each word is a beat when there are as many words as beats; otherwise the words share the
 * bar evenly ("| G | C D |"). "." and "/" hold the chord before, "%" repeats the whole bar before, and
 * "x2" at the end of a line plays that line's bars twice. Lyric lines are only for reading.
 */
import { keyPrefersFlats, parseChordSymbol, transposeChordText } from './chord-symbol.ts';

export type ChartMark =
  | { kind: 'intro' | 'ending'; n: 1 | 2 | 3 }
  | { kind: 'main'; id: 'mainA' | 'mainB' | 'mainC' | 'mainD' }
  | { kind: 'fill' | 'break' };

export interface ChartBar {
  /** The bar's words: chord symbols, or null to hold the chord before. */
  slots: (string | null)[];
  /** A section mark that starts at this bar. */
  mark?: ChartMark;
}

export interface SongChart {
  tempo?: number;
  bars: ChartBar[];
}

const HOLD = /^[./]+$/;

function readMark(name: string, value: string): ChartMark | null {
  const n = Math.min(3, Math.max(1, Number.parseInt(value, 10) || 1)) as 1 | 2 | 3;
  switch (name) {
    case 'intro': return { kind: 'intro', n };
    case 'ending': return { kind: 'ending', n };
    case 'fill': return { kind: 'fill' };
    case 'break': return { kind: 'break' };
    case 'main': {
      const l = value.trim().toUpperCase();
      return ['A', 'B', 'C', 'D'].includes(l) ? { kind: 'main', id: `main${l}` as 'mainA' } : { kind: 'main', id: 'mainA' };
    }
    default: return null;
  }
}

/** The bars of one grid line ("| G . . . | % | C D |  x2"). */
function readBars(line: string, previous: ChartBar | undefined): ChartBar[] {
  const repeat = /\bx\s*([2-9])\s*$/i.exec(line);
  const body = repeat ? line.slice(0, repeat.index) : line;
  const bars: ChartBar[] = [];
  for (const cell of body.split('|').slice(1)) {
    const words = cell.trim().split(/\s+/).filter((w) => w && !/^:+$/.test(w));
    if (!words.length) continue;
    const before = bars[bars.length - 1] ?? previous;
    if (words.length === 1 && words[0] === '%') {
      bars.push({ slots: before ? [...before.slots] : [null] });
      continue;
    }
    bars.push({ slots: words.map((w) => (HOLD.test(w) || !parseChordSymbol(w) ? null : w)) });
  }
  const times = repeat ? Number(repeat[1]) : 1;
  return Array.from({ length: times }, () => bars.map((b) => ({ slots: [...b.slots] }))).flat();
}

/** Read the chart in a ChordPro sheet, moved by `transpose` semitones. No bar lines: no bars. */
export function parseChart(text: string, transpose = 0): SongChart {
  const chart: SongChart = { bars: [] };
  let mark: ChartMark | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const d = /^\{\s*([a-zA-Z_]+)(?:\s*[:\s]\s*(.*?))?\s*\}$/.exec(line);
    if (d) {
      const name = d[1]!.toLowerCase();
      const value = d[2] ?? '';
      if (name === 'tempo') {
        const bpm = Number.parseFloat(value);
        if (bpm >= 20 && bpm <= 400) chart.tempo = bpm;
      } else mark = readMark(name, value) ?? mark;
      continue;
    }
    if (!line.startsWith('|')) continue;
    const bars = readBars(line, chart.bars[chart.bars.length - 1]);
    if (mark && bars[0]) {
      bars[0].mark = mark;
      mark = null;
    }
    chart.bars.push(...bars);
  }
  return transpose ? transposeChart(chart, transpose) : chart;
}

function transposeChart(chart: SongChart, semitones: number): SongChart {
  const steps = ((Math.round(semitones) % 12) + 12) % 12;
  if (!steps) return chart;
  const first = chart.bars.flatMap((b) => b.slots).find((s): s is string => !!s);
  const k = first ? parseChordSymbol(first) : null;
  const flats = k ? keyPrefersFlats(k.root + steps, k.quality.startsWith('m') && !k.quality.startsWith('maj')) : undefined;
  return { ...chart, bars: chart.bars.map((b) => ({ ...b, slots: b.slots.map((s) => (s ? transposeChordText(s, steps, flats) : null)) })) };
}

/** Chord changes in one bar, as beat offsets (fractions allowed when words share the bar). */
export function barChanges(bar: ChartBar, beatsPerBar: number): { beat: number; chord: string }[] {
  const n = bar.slots.length;
  const out: { beat: number; chord: string }[] = [];
  bar.slots.forEach((s, i) => {
    if (s) out.push({ beat: n === beatsPerBar ? i : (i * beatsPerBar) / n, chord: s });
  });
  return out;
}
