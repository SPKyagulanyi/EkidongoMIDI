/**
 * Right-hand harmony: which notes to add to a melody note, given the left-hand chord. Pure functions;
 * HarmonyVoice (harmony-voice.ts) plays them.
 *
 * Modelled on arranger keyboards (Yamaha Genos/PSR "Harmony/Echo", Korg Pa "Ensemble"): chord types
 * add chord tones around the top right-hand note; rhythm types repeat notes in time with the tempo.
 */
import type { Chord } from '../chords.ts';

export type HarmonyType =
  | 'duet' | 'trio' | 'block' | 'close' | 'open' | 'country' | 'octave' | 'fifth'
  | 'echo' | 'tremolo' | 'trill';

export interface HarmonyInfo {
  readonly id: HarmonyType;
  readonly name: string;
  /** chord: notes added from the chord. rhythm: notes repeated in time with the tempo. */
  readonly kind: 'chord' | 'rhythm';
  readonly help: string;
}

export const HARMONY_TYPES: readonly HarmonyInfo[] = [
  { id: 'duet', name: 'Duet', kind: 'chord', help: 'One chord note below the melody' },
  { id: 'trio', name: 'Trio', kind: 'chord', help: 'Two chord notes below the melody' },
  { id: 'block', name: 'Block', kind: 'chord', help: 'Full chord under the melody, with the melody doubled an octave down' },
  { id: 'close', name: '4-way Close', kind: 'chord', help: 'Three close chord notes below the melody' },
  { id: 'open', name: 'Open', kind: 'chord', help: 'Like 4-way Close, spread wider (one note dropped an octave)' },
  { id: 'country', name: 'Country', kind: 'chord', help: 'One chord note above the melody' },
  { id: 'octave', name: 'Octave', kind: 'chord', help: 'The melody an octave lower' },
  { id: 'fifth', name: '1+5', kind: 'chord', help: 'A fifth and an octave below the melody' },
  { id: 'echo', name: 'Echo 1/8', kind: 'rhythm', help: 'Held notes repeat every eighth note, fading' },
  { id: 'tremolo', name: 'Tremolo 1/16', kind: 'rhythm', help: 'Held notes repeat every sixteenth note' },
  { id: 'trill', name: 'Trill 1/16', kind: 'rhythm', help: 'Hold two notes: they alternate every sixteenth note' },
];

export const isHarmonyType = (v: unknown): v is HarmonyType => HARMONY_TYPES.some((h) => h.id === v);
export const harmonyInfo = (t: HarmonyType): HarmonyInfo => HARMONY_TYPES.find((h) => h.id === t)!;

export interface HarmonySettings {
  on: boolean;
  type: HarmonyType;
  /** Loudness of the added notes, as a percentage of the melody's velocity (0-100). */
  level: number;
}

export const DEFAULT_HARMONY: HarmonySettings = { on: false, type: 'duet', level: 80 };

/** Repeat length of a rhythm type, in quarter notes. */
export const RHYTHM_STEP: Partial<Record<HarmonyType, number>> = { echo: 0.5, tremolo: 0.25, trill: 0.25 };

const pcOf = (n: number) => ((n % 12) + 12) % 12;

/** Pitch classes of the chord. A plain triad gets its sixth for four-part voicings, as arrangers do. */
function chordPcs(chord: Chord, fourPart: boolean): Set<number> {
  const pcs = new Set(chord.intervals.map((i) => pcOf(chord.root + i)));
  if (fourPart && pcs.size === 3 && (chord.quality === '' || chord.quality === 'm')) pcs.add(pcOf(chord.root + 9));
  return pcs;
}

/** Walk down (or up) from the melody, taking chord notes of new pitch classes, until `count` are found. */
function walk(melody: number, pcs: Set<number>, count: number, dir: -1 | 1): number[] {
  const out: number[] = [];
  const used = new Set([pcOf(melody)]);
  for (let n = melody + dir; out.length < count && n >= 0 && n <= 127 && Math.abs(n - melody) <= 24; n += dir) {
    const pc = pcOf(n);
    if (pcs.has(pc) && !used.has(pc)) { out.push(n); used.add(pc); }
  }
  return out;
}

/** Notes a chord type adds to a melody note (rhythm types add none). Always within 0-127. */
export function harmonyNotes(melody: number, chord: Chord, type: HarmonyType): number[] {
  const inRange = (ns: number[]) => ns.filter((n) => n >= 0 && n <= 127 && n !== melody);
  switch (type) {
    case 'duet': return walk(melody, chordPcs(chord, false), 1, -1);
    case 'trio': return walk(melody, chordPcs(chord, false), 2, -1);
    case 'close': return walk(melody, chordPcs(chord, true), 3, -1);
    case 'block': return inRange([...walk(melody, chordPcs(chord, true), 3, -1), melody - 12]);
    case 'open': {
      // Drop 2: the second voice from the top goes down an octave.
      const [a, b, c] = walk(melody, chordPcs(chord, true), 3, -1);
      return inRange([a, b, c].filter((n): n is number => n !== undefined).map((n, i) => (i === 0 ? n - 12 : n)));
    }
    case 'country': return walk(melody, chordPcs(chord, false), 1, 1);
    case 'octave': return inRange([melody - 12]);
    case 'fifth': return inRange([melody - 5, melody - 12]);
    default: return [];
  }
}
