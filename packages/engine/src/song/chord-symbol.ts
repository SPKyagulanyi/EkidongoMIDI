/**
 * Chord symbols as written on chord sheets ("F#m7", "Bb/D", "Gsus", "C°7", "Dmaj9"): read them,
 * write them in any key, and map them to the engine's chord qualities.
 *
 * Sheets use many spellings for the same chord (maj7 = M7 = Δ7, m = min = -), and extensions the
 * arranger has no voicing for (13, 7b9). Those map to the nearest quality the engine plays (13 → 7),
 * while the sheet keeps showing what was written.
 */
import { CHORD_QUALITIES, makeChord, type Chord } from '../chords.ts';
import { pc } from '../music.ts';

export interface ChordSymbol {
  /** Root pitch class 0-11. */
  root: number;
  /** One of the engine's qualities (see CHORD_QUALITIES). */
  quality: string;
  /** Bass pitch class (the root unless written as a slash chord). */
  bass: number;
  /** The suffix exactly as written after the root, without the bass ("maj9", "m7b5"). */
  written: string;
}

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Written suffix → engine quality. Checked after normalising (see normalise). */
const ALIASES: Record<string, string> = {
  '': '', maj: '', M: '', major: '',
  m: 'm', min: 'm', '-': 'm', minor: 'm',
  '7': '7', dom7: '7',
  maj7: 'maj7', M7: 'maj7', 'Δ': 'maj7', 'Δ7': 'maj7', ma7: 'maj7', j7: 'maj7',
  m7: 'm7', min7: 'm7', '-7': 'm7',
  '6': '6', m6: 'm6', min6: 'm6', '-6': 'm6',
  dim: 'dim', '°': 'dim', o: 'dim',
  dim7: 'dim7', '°7': 'dim7', o7: 'dim7',
  m7b5: 'm7b5', 'ø': 'm7b5', 'ø7': 'm7b5', 'm7-5': 'm7b5', '-7b5': 'm7b5',
  aug: 'aug', '+': 'aug', '#5': 'aug', 'aug5': 'aug',
  sus4: 'sus4', sus: 'sus4', sus2: 'sus2', '2': 'sus2',
  add9: 'add9', add2: 'add9',
  '7sus4': '7sus4', '7sus': '7sus4',
  '9': '9', m9: 'm9', min9: 'm9', maj9: 'maj9', M9: 'maj9',
  madd9: 'madd9', mMaj7: 'mMaj7', mM7: 'mMaj7', 'm(maj7)': 'mMaj7', minmaj7: 'mMaj7',
  '5': '5',
};

/** Extensions with no voicing of their own: play the chord they extend. */
function nearest(suffix: string): string | null {
  const minor = /^(m|min|-)(?!aj)/.test(suffix);
  if (/sus/.test(suffix)) return /7|9|11|13/.test(suffix) ? '7sus4' : 'sus4';
  if (/dim|°/.test(suffix)) return /7/.test(suffix) ? 'dim7' : 'dim';
  if (/maj|M|Δ/.test(suffix)) return minor ? 'mMaj7' : 'maj7';
  if (/7|9|11|13/.test(suffix)) return minor ? 'm7' : '7';
  if (/6/.test(suffix)) return minor ? 'm6' : '6';
  return minor ? 'm' : '';
}

/** A suffix is a run of these tokens and nothing else. */
const SUFFIX_RE = /^(?:maj|min|dim|aug|sus|add|alt|m|M|Δ|°|ø|o|\+|-|#|b|[0-9]|\(|\))*$/;

const normalise = (s: string) => s.replace(/[()]/g, (c) => (s.startsWith('m(') ? c : '')).replace(/♭/g, 'b').replace(/♯/g, '#');

function readNote(text: string): { pc: number; rest: string } | null {
  const letter = LETTERS[text[0]?.toUpperCase() ?? ''];
  if (letter === undefined || text[0] !== text[0]!.toUpperCase()) return null;
  let i = 1;
  let n = letter;
  while (text[i] === '#' || text[i] === '♯' || text[i] === 'b' || text[i] === '♭') {
    // "b" right after the letter is a flat, unless it is the start of a word ("Bbm" is fine, "Cbass" is not a chord anyway).
    n += text[i] === '#' || text[i] === '♯' ? 1 : -1;
    i++;
  }
  return { pc: pc(n), rest: text.slice(i) };
}

/** Read a chord symbol; null when the text isn't one ("Chorus", "x2"). */
export function parseChordSymbol(text: string): ChordSymbol | null {
  const t = text.trim();
  if (!t || t.length > 16) return null;
  const head = readNote(t);
  if (!head) return null;
  let suffix = head.rest;
  let bass = head.pc;
  const slash = suffix.lastIndexOf('/');
  if (slash >= 0) {
    const b = readNote(suffix.slice(slash + 1));
    if (!b || b.rest !== '') return null;
    bass = b.pc;
    suffix = suffix.slice(0, slash);
  }
  const written = suffix;
  const key = normalise(suffix);
  // Only chord words and signs: keeps words such as "Am I", "Amazing" or "Cbass" from reading as chords.
  if (!SUFFIX_RE.test(key)) return null;
  const quality = ALIASES[key] ?? nearest(key);
  if (quality === null || !CHORD_QUALITIES.has(quality)) return null;
  return { root: head.pc, quality, bass, written };
}

export const isChordSymbol = (text: string) => parseChordSymbol(text) !== null;

/** The engine chord for a symbol (what the band plays). */
export const chordOf = (s: ChordSymbol): Chord => makeChord(s.root, s.quality, s.bass);

/** Write a chord symbol, keeping the written suffix. Flats or sharps as asked. */
export function formatChordSymbol(s: ChordSymbol, flats = false): string {
  const names = flats ? FLAT_NAMES : SHARP_NAMES;
  return `${names[s.root]}${s.written}${s.bass !== s.root ? `/${names[s.bass]}` : ''}`;
}

/** Keys usually written with flats (F, Bb, Eb, Ab, Db, Gb and their relative minors). */
export const keyPrefersFlats = (keyRoot: number, minor = false) => [5, 10, 3, 8, 1, 6].includes(pc(minor ? keyRoot + 3 : keyRoot));

/** The same symbol, moved by `semitones`. Text that isn't a chord comes back unchanged. */
export function transposeChordText(text: string, semitones: number, flats?: boolean): string {
  const s = parseChordSymbol(text);
  if (!s) return text;
  const moved = { ...s, root: pc(s.root + semitones), bass: pc(s.bass + semitones) };
  return formatChordSymbol(moved, flats ?? /b/.test(text.slice(1, 2)));
}

/** Same chord for following purposes: same root and the same major/minor family. */
export function sameChordFamily(a: { root: number; quality: string }, b: { root: number; quality: string }): boolean {
  const minorish = (q: string) => /^m(?!aj)/.test(q) || q.startsWith('dim') || q === 'm7b5';
  return a.root === b.root && minorish(a.quality) === minorish(b.quality);
}
