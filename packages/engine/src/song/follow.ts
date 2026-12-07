/**
 * Chord follow: the sheet keeps its place by listening to the chords the left hand plays.
 *
 * The follower holds a position in the sheet's chords. When the player changes chord, it looks a few
 * chords ahead for one of the same family (same root, major or minor: a played C matches a written
 * Cmaj7 or C/E) and moves there. Repeats of the chord being held are skipped over, so "G … G … C"
 * moves straight to the C. A wrong chord far from the place is ignored, so a mistake never makes the
 * sheet jump. The player can still move by hand (pedal or buttons).
 */
import { parseChordSymbol, sameChordFamily } from './chord-symbol.ts';
import { chordsInOrder, type Song } from './chordpro.ts';

/** How many chords ahead a played chord may be found. */
export const FOLLOW_LOOKAHEAD = 4;

interface Step { line: number; root: number; quality: string }

export class ChordFollower {
  private readonly steps: Step[];
  /** Index into steps; -1 before the first chord. */
  private pos = -1;
  private held: { root: number; quality: string } | null = null;

  constructor(song: Song) {
    this.steps = chordsInOrder(song).flatMap(({ line, chord }) => {
      const s = parseChordSymbol(chord);
      return s ? [{ line, root: s.root, quality: s.quality }] : [];
    });
  }

  get length(): number { return this.steps.length; }
  get position(): number { return this.pos; }
  /** The sheet line of the current chord (-1 before the first). */
  get line(): number { return this.steps[this.pos]?.line ?? -1; }
  /** The next chord's line, for showing what comes. */
  get nextLine(): number { return this.steps[this.pos + 1]?.line ?? -1; }

  /** A chord was played. Returns true when the place moved. */
  onChord(chord: { root: number; quality: string } | null): boolean {
    if (!chord) return false;
    if (this.held && sameChordFamily(this.held, chord)) return false; // the same chord, held or played again
    this.held = { root: chord.root, quality: chord.quality };
    let seen = 0;
    for (let i = this.pos + 1; i < this.steps.length && seen < FOLLOW_LOOKAHEAD; i++) {
      const step = this.steps[i]!;
      const current = this.steps[this.pos];
      if (current && sameChordFamily(step, current)) continue; // a repeat of the old chord: skip, don't count
      if (sameChordFamily(step, chord)) { this.pos = i; return true; }
      seen++;
    }
    return false;
  }

  /** Move by hand, a chord at a time (negative: back). */
  step(delta: number): void {
    this.pos = Math.max(-1, Math.min(this.steps.length - 1, this.pos + delta));
    this.held = null;
  }

  /** Move by hand to the first chord on or after a sheet line (or back to the start). */
  goToLine(line: number): void {
    const i = this.steps.findIndex((s) => s.line >= line);
    this.pos = i < 0 ? this.steps.length - 1 : i;
    this.held = null;
  }

  /** Move to the first chord of the next (or previous) line that has chords. */
  stepLine(delta: 1 | -1): void {
    const lines = [...new Set(this.steps.map((s) => s.line))];
    const at = lines.indexOf(this.line);
    const target = lines[Math.max(0, Math.min(lines.length - 1, (at < 0 ? (delta > 0 ? -1 : 0) : at) + delta))];
    if (target !== undefined) this.goToLine(target);
  }

  reset(): void {
    this.pos = -1;
    this.held = null;
  }
}
