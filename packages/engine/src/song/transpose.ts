/** Move every chord of a song sheet to another key (the lyrics stay as they are). */
import { keyPrefersFlats, parseChordSymbol, transposeChordText } from './chord-symbol.ts';
import type { SheetLine, Song } from './chordpro.ts';

/** Flats or sharps for the new key, from the song's key, else from its first chord. */
function flatsFor(song: Song, semitones: number): boolean | undefined {
  const first = song.key ?? song.lines.flatMap((l) => (l.kind === 'lyrics' ? l.segments.flatMap((s) => (s.chord ? [s.chord] : [])) : l.kind === 'chords' ? l.chords : []))[0];
  const k = first ? parseChordSymbol(first) : null;
  if (!k) return undefined;
  return keyPrefersFlats(k.root + semitones, k.quality.startsWith('m') && !k.quality.startsWith('maj'));
}

export function transposeSong(song: Song, semitones: number): Song {
  const steps = ((Math.round(semitones) % 12) + 12) % 12;
  if (steps === 0) return song;
  const flats = flatsFor(song, steps);
  const move = (c: string) => transposeChordText(c, steps, flats);
  const lines = song.lines.map((l): SheetLine => {
    if (l.kind === 'lyrics') return { kind: 'lyrics', segments: l.segments.map((s) => (s.chord ? { ...s, chord: move(s.chord) } : s)) };
    if (l.kind === 'chords') return { kind: 'chords', chords: l.chords.map(move) };
    return l;
  });
  return { ...song, ...(song.key && { key: move(song.key) }), lines };
}
