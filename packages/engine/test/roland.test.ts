import { describe, expect, it } from 'vitest';
import { importRolandStyle, isRolandStyle, validateStyle } from '../src/index.ts';

const SLOTS = 384;
const TABLES_END = 58 + SLOTS * 8;
const slot = (part: number, level: number, section: number, chord: number) => part * 48 + level * 24 + section * 3 + chord;
const rec = (delta: number, kind: number, a = 0, b = 0, c = 0, part = 0) => [delta, kind, part, a, b, c];

/** A Roland style file holding the given tracks (slot -> 6-byte records), in one container. */
function stl(name: string, tracks: Map<number, number[]>, ts: [number, number] = [4, 2]): Uint8Array {
  const head = new Array(58).fill(0);
  [...'G8' + name.padEnd(16)].forEach((c, i) => (head[i] = c.charCodeAt(0)));
  head[18] = 0xc8;
  const divisor = Math.round(500000 / 100); // 100 BPM
  head[20] = divisor >> 8;
  head[21] = divisor & 255;
  head[23] = 0x78;
  for (let i = 0; i < 16; i++) [head[24 + 2 * i], head[25 + 2 * i]] = ts;
  head[57] = 3;
  const tables = new Uint8Array(SLOTS * 8);
  const view = new DataView(tables.buffer);
  for (let s = 0; s < SLOTS; s++) view.setUint32(s * 4, 0x0c8733c0, true); // unused: points far away
  const body: number[] = [];
  for (const [s, records] of tracks) {
    view.setUint32(s * 4, TABLES_END + body.length, true);
    view.setUint16(SLOTS * 6 + s * 2, records.length, true);
    body.push(...records);
  }
  return new Uint8Array([...head, ...tables, ...body]);
}

const setup = (program: number, pan: number, expression: number) => [...rec(0, 0xe6, 255, 10, pan), ...rec(0, 0xe6, 255, 11, expression), ...rec(0, 0xe5, 0, program)];
const end = rec(0, 0x8f);

describe('Roland style import', () => {
  // Basic Original: a kick on every beat of one bar, and a long bass C written as a continued note
  // (255 ticks, then 240 ticks later a record adding 225: 465 in all). Advanced Variation: a C chord.
  const drums = [...setup(0, 64, 100), ...[0, 1, 2, 3].flatMap(() => rec(120, 36, 100, 0, 60)), ...end];
  const bass = [...setup(33, 64, 90), ...rec(240, 24, 80, 0, 255), ...rec(240, 24, 0, 0x80, 225), ...end];
  const chord = [...setup(4, 40, 70), ...rec(0, 60, 70, 0, 200), ...rec(0, 64, 70, 0, 200), ...rec(480, 67, 70, 0, 200), ...end];
  const file = stl('TestGroove', new Map([
    [slot(0, 0, 1, 0), drums],
    [slot(0, 0, 1, 1), drums], // the minor recording: not imported
    [slot(1, 0, 1, 0), bass],
    [slot(2, 1, 2, 0), chord],
  ]));

  it('recognises a Roland style file by its header', () => {
    expect(isRolandStyle(file)).toBe(true);
    expect(isRolandStyle(new Uint8Array(4000))).toBe(false);
  });

  it('reads tempo, meter, parts and sections into a valid style', () => {
    const { style, warnings } = importRolandStyle(file, '007_Test Groove.STL');
    expect(validateStyle(style).ok).toBe(true);
    expect(style).toMatchObject({ name: 'Test Groove', category: 'Roland (yours)', tempo: 100, timeSignature: [4, 4], sourceChord: { root: 0, quality: '' } });
    expect(Object.keys(style.sections).sort()).toEqual(['mainA', 'mainD']);
    expect(style.parts.map((p) => [p.id, p.channel, p.program, p.volume, p.pan])).toEqual([
      ['drums', 10, 0, 100, 64],
      ['bass', 11, 33, 90, 64],
      ['acc-1', 12, 4, 70, 40],
    ]);
    expect(warnings[0]).toMatch(/major one is used/);
  });

  it('places notes at 120 ticks per beat (x4 for ours) and joins continued notes', () => {
    const { style } = importRolandStyle(file, 'x.stl');
    const main = style.sections.mainA!;
    expect(main.bars).toBe(1);
    expect(main.phrases.drums!.map((n) => n.t)).toEqual([0, 480, 960, 1440]);
    expect(main.phrases.bass).toEqual([{ t: 0, n: 24, v: 80, d: 465 * 4 }]);
    expect(style.sections.mainD!.phrases['acc-1']!.map((n) => n.n)).toEqual([60, 64, 67]);
  });
});
