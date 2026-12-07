import { describe, expect, it } from 'vitest';
import {
  ChordFollower, chordsInOrder, formatChordSymbol, isChordLine, looksLikeChordPro, makeChord, mergeChordLine, parseChordPro,
  parseChordSymbol, plainToChordPro, transposeChordText, transposeSong, writeChordPro,
} from '../src/index.ts';

describe('parseChordSymbol', () => {
  it.each([
    ['C', 0, '', 0], ['Am', 9, 'm', 9], ['F#m7', 6, 'm7', 6], ['Bb', 10, '', 10], ['Ebmaj7', 3, 'maj7', 3],
    ['G/B', 7, '', 11], ['D/F#', 2, '', 6], ['CM7', 0, 'maj7', 0], ['CΔ7', 0, 'maj7', 0], ['C-7', 0, 'm7', 0],
    ['Bø', 11, 'm7b5', 11], ['C°7', 0, 'dim7', 0], ['Gsus', 7, 'sus4', 7], ['A7sus', 9, '7sus4', 9], ['C+', 0, 'aug', 0],
    ['Cadd2', 0, 'add9', 0], ['Dbm', 1, 'm', 1], ['B♭', 10, '', 10], ['Am(maj7)', 9, 'mMaj7', 9],
  ])('reads %s', (text, root, quality, bass) => {
    expect(parseChordSymbol(text)).toMatchObject({ root, quality, bass });
  });

  it('maps extensions with no voicing to the chord they extend', () => {
    expect(parseChordSymbol('G13')?.quality).toBe('7');
    expect(parseChordSymbol('C7b9')?.quality).toBe('7');
    expect(parseChordSymbol('Dm11')?.quality).toBe('m7');
    expect(parseChordSymbol('Fmaj13')?.quality).toBe('maj7');
    expect(parseChordSymbol('E7#9')?.written).toBe('7#9');
  });

  it.each(['Chorus', 'Am I', 'x2', 'verse', 'Bridge', 'Amazing', 'Cbass', 'N.C.', ''])('rejects %s', (text) => {
    expect(parseChordSymbol(text)).toBeNull();
  });

  it('writes symbols back with the written suffix', () => {
    expect(formatChordSymbol(parseChordSymbol('F#m7b5/C')!)).toBe('F#m7b5/C');
    expect(formatChordSymbol(parseChordSymbol('A#')!, true)).toBe('Bb');
  });

  it('transposes chord text, keeping flats or sharps', () => {
    expect(transposeChordText('G', 2)).toBe('A');
    expect(transposeChordText('Bb', 2)).toBe('C');
    expect(transposeChordText('Eb', 1)).toBe('E');
    expect(transposeChordText('D/F#', -2)).toBe('C/E');
    expect(transposeChordText('Am7', 3, true)).toBe('Cm7');
    expect(transposeChordText('N.C.', 3)).toBe('N.C.');
  });
});

const AMAZING = `{title: Amazing Grace}
{key: G}
{tempo: 72}
{time: 3/4}
# a note for the player, never shown

{start_of_verse}
A[G]mazing [G7]grace, how [C]sweet the [G]sound
That [G]saved a wretch like [D]me
{end_of_verse}

{soc}
[G]Praise [C]Him
{eoc}
{c: Last time slower}
{chorus}`;

describe('parseChordPro', () => {
  const song = parseChordPro(AMAZING);

  it('reads the song details', () => {
    expect(song).toMatchObject({ title: 'Amazing Grace', key: 'G', tempo: 72, time: '3/4' });
  });

  it('splits lyric lines at the chords', () => {
    const verse = song.lines[1]!;
    expect(verse.kind).toBe('lyrics');
    if (verse.kind !== 'lyrics') return;
    expect(verse.segments).toEqual([
      { text: 'A' }, { chord: 'G', text: 'mazing ' }, { chord: 'G7', text: 'grace, how ' }, { chord: 'C', text: 'sweet the ' }, { chord: 'G', text: 'sound' },
    ]);
  });

  it('marks sections and comments, and repeats the chorus where {chorus} is', () => {
    const kinds = song.lines.map((l) => (l.kind === 'section' ? `section:${l.label}` : l.kind));
    expect(kinds).toEqual(['section:Verse', 'lyrics', 'lyrics', 'empty', 'section:Chorus', 'lyrics', 'comment', 'section:Chorus', 'lyrics']);
  });

  it('lists every chord in reading order', () => {
    expect(chordsInOrder(song).map((c) => c.chord)).toEqual(['G', 'G7', 'C', 'G', 'G', 'D', 'G', 'C', 'G', 'C']);
  });

  it('reads grids and chord-only lines as chords', () => {
    const grid = parseChordPro('{start_of_grid}\n| G . . . | C . D . |\n{end_of_grid}\n[Am] [F]');
    expect(grid.lines.filter((l) => l.kind === 'chords').map((l) => (l.kind === 'chords' ? l.chords : []))).toEqual([['G', 'C', 'D'], ['Am', 'F']]);
  });

  it('survives anything', () => {
    expect(() => parseChordPro('{broken\n[unclosed\n}}}\n{start_of_x}')).not.toThrow();
  });

  it('writes back what it read', () => {
    const again = parseChordPro(writeChordPro(song));
    expect(chordsInOrder(again)).toEqual(chordsInOrder(song));
    expect(again.title).toBe(song.title);
  });
});

describe('plain chord sheets', () => {
  it('recognises chord lines', () => {
    expect(isChordLine('G    C   D7  | Em')).toBe(true);
    expect(isChordLine('Amazing grace how sweet')).toBe(false);
    expect(isChordLine('A  E  (x2)')).toBe(true);
  });

  it('puts chords into the lyrics at their columns', () => {
    expect(mergeChordLine('G       C', 'Amazing grace, how sweet')).toBe('[G]Amazing [C]grace, how sweet');
    expect(mergeChordLine('G    D', 'Hi')).toBe('[G]Hi   [D]');
  });

  it('converts a sheet with sections', () => {
    const cp = plainToChordPro('[Verse 1]\nG       C\nAmazing grace\n\nChorus:\nD  G\n', 'Grace');
    expect(cp).toBe('{title: Grace}\n{comment: Verse 1}\n[G]Amazing [C]grace\n\n{comment: Chorus}\n[D] [G]\n');
    expect(looksLikeChordPro(cp)).toBe(true);
    expect(looksLikeChordPro('G  C\nAmazing grace')).toBe(false);
  });
});

describe('transposeSong', () => {
  it('moves the chords and the key, not the words', () => {
    const up = transposeSong(parseChordPro('{key: G}\n[G]Hal[D/F#]le[Em]lu'), 3);
    expect(up.key).toBe('Bb');
    expect(chordsInOrder(up).map((c) => c.chord)).toEqual(['Bb', 'F/A', 'Gm']);
    const line = up.lines[0]!;
    expect(line.kind === 'lyrics' && line.segments.map((s) => s.text).join('')).toBe('Hallelu');
  });
});

describe('ChordFollower', () => {
  const chord = (root: number, q = '') => makeChord(root, q);
  const G = chord(7), C = chord(0), Em = chord(4, 'm');

  it('moves to the next chord played and skips repeats of the held one', () => {
    const f = new ChordFollower(parseChordPro('[G]one [G]two\n[C]three [D]four'));
    expect(f.onChord(G)).toBe(true);
    expect([f.position, f.line]).toEqual([0, 0]);
    expect(f.onChord(G)).toBe(false); // held
    expect(f.onChord(C)).toBe(true); // straight past the second G
    expect([f.position, f.line]).toEqual([2, 1]);
  });

  it('matches by family: a played C follows a written Cmaj7/E', () => {
    const f = new ChordFollower(parseChordPro('[G] [Cmaj7/E]'));
    f.onChord(G);
    expect(f.onChord(C)).toBe(true);
    expect(f.position).toBe(1);
  });

  it('ignores a wrong chord far from the place', () => {
    const f = new ChordFollower(parseChordPro('[G] [C] [D] [G] [C] [D] [Em]'));
    f.onChord(G);
    expect(f.onChord(Em)).toBe(false); // 6 chords ahead: too far
    expect(f.position).toBe(0);
  });

  it('moves by hand, by chord or by line', () => {
    const f = new ChordFollower(parseChordPro('[G] [C]\n[D]\n[Em]'));
    f.stepLine(1);
    expect(f.line).toBe(0);
    f.stepLine(1);
    expect(f.line).toBe(1);
    f.step(1);
    expect(f.line).toBe(2);
    f.step(-10);
    expect(f.position).toBe(-1);
  });
});
