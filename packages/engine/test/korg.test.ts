import { describe, expect, it } from 'vitest';
import { importKorgStyles, isKorgBank, validateStyle } from '../src/index.ts';
import { decompressOc31 } from '../src/import/korg/oc31.ts';

const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const chunk = (id: number, data: number[]) => [...u32(id), ...u32(data.length), ...data];
const xor = (b: number[]) => b.reduce((a, x) => a ^ x, 0);
/** An OC31 block holding `data` as one literal run, with its end marker and check byte. */
const oc31 = (data: number[]) => [...text('OC31'), data.length & 255, (data.length >> 8) & 255, 0, 0, 1, ...u16(data.length), ...data, 1, 0, 0, xor(data)];
/** Korg events: a delta (one byte, < 128 ticks or two bytes) before a type byte. */
const delta = (d: number) => (d < 128 ? [0x80 | d] : [0x80 | (d >> 7), 0x80 | (d & 0x7f)]);
const on = (n: number, v: number) => [1, n, 0x80 | v];
const off = (n: number) => [0, n, 0xc0];
const end = [9, 0x2f, 0, 0];
const track = (len: number, events: number[], trailer: number[] = []) => [...u32(len), 0, 0, ...u16(events.length), ...events, ...trailer];

/** A bank with one style: Variation 1 only, one bar of 4/4, a kick and a bass note recorded over F minor 7. */
function bank(): Uint8Array {
  const bar = 384 * 4;
  const drum = track(bar, [...on(36, 100), ...delta(96), ...off(36), ...delta(bar - 96 - 1), ...delta(1), ...end].flat());
  const bass = track(bar, [...on(41, 90), ...delta(120), ...off(41), ...delta(bar - 120), ...end], [9, 5]); // F m7
  const list = chunk(0x02000000, [
    ...chunk(0x01000008, [...u16(2), ...u16(2), ...u16(1), ...u16(2)]), // entries 0, 1 -> tracks 1, 2
    ...chunk(0x02000008, drum),
    ...chunk(0x03000008, bass),
  ]);
  const name = text('Test Groove');
  const info = chunk(0x01000308, [name.length, ...name, 0x5a, 0x60, 0xf8, ...u16(1), ...new Array(11).fill(0), ...u16(1)]);
  const start = (e: number) => [9, 0x7e, 0, 4, 3, e, 0, 0];
  const master = track(bar, [...start(0), ...start(1), ...delta(bar - 1), ...delta(1), ...end].flat(), [2, 0, 0, 1, 2]);
  const settings = [100, 120, 0, 0, 21, 108, 100, 120, 0, 0, 21, 108, 100, 121, 0, 33, 28, 55, ...new Array(30).fill(0)];
  const element = chunk(0x03000000, [
    ...chunk(0x01010308, [1, 0x22, 24, ...new Array(24).fill(0), 3, ...new Array(16).fill(0)]),
    ...chunk(0x02000008, settings),
    ...chunk(0x03000008, master),
  ]);
  const style = chunk(0x01050000, [...info, ...list, ...element]);
  const sts = chunk(0x00000000, [...chunk(0x01000000, [...chunk(0x04020008, [0, 0, 0, 0, 1, 0, 87, ...new Array(8).fill(0)])])]);
  const objects = [
    ...chunk(0x02000018, [0x0b, 0, 0, 0, 0, 0, 0, ...text('KORF'), 0]),
    ...chunk(0x05010018, []),
    ...chunk(0x06000030, oc31(style)),
    ...chunk(0x09020130, oc31(sts)),
  ];
  return new Uint8Array(chunk(0x01000114, objects));
}

describe('OC31', () => {
  it('copies literals and repeats earlier output', () => {
    // "abcd" literal, then a back-reference: length 4, distance 3 (from 4 back) -> "abcdabcd".
    const data = [...text('abcd')];
    const block = [...text('OC31'), 8, 0, 0, 0, 2, ...data, 0x60, 3 << 2, 1, 0, 0, xor([...data, ...data])];
    expect(String.fromCharCode(...decompressOc31(new Uint8Array(block)))).toBe('abcdabcd');
  });

  it('refuses damaged data', () => {
    const block = oc31(text('hello'));
    block[block.length - 1] = block.at(-1)! ^ 1;
    expect(() => decompressOc31(new Uint8Array(block))).toThrow(/damaged/);
    expect(() => decompressOc31(new Uint8Array([...text('OC31'), 9, 0, 0, 0, 0x60, 40]))).toThrow();
  });
});

describe('Korg Pa style import', () => {
  it('recognises a Korg bank and not a Yamaha file', () => {
    expect(isKorgBank(bank())).toBe(true);
    expect(isKorgBank(new Uint8Array([...text('MThd'), ...new Array(30).fill(0)]))).toBe(false);
  });

  it('imports the style with its tempo, sounds and notes', () => {
    const { styles, warnings } = importKorgStyles(bank(), 'USER01.STY');
    expect(styles).toHaveLength(1);
    const s = styles[0]!;
    expect(validateStyle(s).ok).toBe(true);
    expect(s).toMatchObject({ name: 'Test Groove', tempo: 87, timeSignature: [4, 4], category: 'Korg (yours)', sourceChord: { root: 0, quality: 'm7' } });
    expect(s.parts.map((p) => [p.id, p.channel, p.program])).toEqual([['drums', 10, 0], ['bass', 11, 33]]);
    expect(s.parts[1]!.noteRange).toEqual({ low: 28, high: 55 });
    const main = s.sections.mainA!;
    expect(main.bars).toBe(1);
    // Korg ticks (384 per quarter) become ours (480): 96 -> 120; the F bass moves to C with its chord.
    expect(main.phrases.drums).toEqual([{ t: 0, n: 36, v: 100, d: 120 }]);
    expect(main.phrases.bass).toEqual([{ t: 0, n: 36, v: 90, d: 150 }]);
    expect(warnings.some((w) => /General MIDI/.test(w))).toBe(true);
  });

  it('explains a file that is not a bank', () => {
    expect(() => importKorgStyles(new Uint8Array(40), 'x.sty')).toThrow(/not a Korg/);
  });
});
