/**
 * The song player: drives the style from a chord chart, bar by bar. At each bar line the player asks
 * it for the bar's chord changes (cued at their exact beats, so they land with the notes) and it asks
 * the arrangement for the next bar's section. Like Band-in-a-Box or a Yamaha "song chords" playback,
 * it uses whatever style is loaded.
 */
import { chordOf, parseChordSymbol } from '../song/chord-symbol.ts';
import { barChanges, type ChartMark, type SongChart } from '../song/chart.ts';
import type { Chord } from '../chords.ts';
import type { StylePlayer } from './player.ts';

export interface SongProgress {
  /** The bar playing (0-based) and how many the chart has. */
  bar: number;
  bars: number;
}

export class SongDriver {
  private current = 0;
  readonly chart: SongChart;
  private readonly applyChord: (chord: Chord, at: number) => void;

  constructor(chart: SongChart, applyChord: (chord: Chord, at: number) => void) {
    this.chart = chart;
    this.applyChord = applyChord;
  }

  get progress(): SongProgress {
    return { bar: this.current, bars: this.chart.bars.length };
  }

  /** The intro the song starts with, if its first bar asks for one. */
  get intro(): 1 | 2 | 3 | undefined {
    const m = this.chart.bars[0]?.mark;
    return m?.kind === 'intro' ? m.n : undefined;
  }

  /** Hook into a player (again after a new style is loaded). Start the player after this. */
  attach(player: StylePlayer): void {
    const m = this.chart.bars[0]?.mark;
    if (m?.kind === 'main') player.arrangement.requestMain(m.id);
    player.onBarLine = (bar, barStart, barMs, beatsPerBar) => {
      this.current = bar;
      const here = this.chart.bars[bar];
      if (here) {
        for (const c of barChanges(here, beatsPerBar)) {
          const sym = parseChordSymbol(c.chord);
          const at = barStart + (c.beat * barMs) / beatsPerBar;
          if (sym) player.cue(at, () => this.applyChord(chordOf(sym), at));
        }
      }
      const next = this.chart.bars[bar + 1];
      if (!next) player.arrangement.requestStop(); // an ending already queued plays out first
      else if (next.mark) request(player, next.mark);
    };
  }

  detach(player: StylePlayer): void {
    player.onBarLine = null;
  }
}

function request(player: StylePlayer, m: ChartMark): void {
  const a = player.arrangement;
  switch (m.kind) {
    case 'main': a.requestMainNow(m.id); break;
    case 'fill': a.requestFill(); break;
    case 'break': a.requestBreak(); break;
    case 'intro': a.requestIntro(m.n); break;
    // A style without an ending plays the chart to its last bar, then stops (not at the mark).
    case 'ending': if (Object.keys(player.style.sections).some((k) => k.startsWith('ending'))) a.requestEnding(m.n); break;
  }
}
