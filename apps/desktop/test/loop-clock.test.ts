import { describe, expect, it } from 'vitest';
import { ClockMap } from '../src/loops/player.ts';

describe('the loop player\'s clock', () => {
  it('ignores the audio clock\'s steps', () => {
    const c = new ClockMap();
    // True gap 5.000 s; the audio clock is read up to 10 ms behind (it moves in blocks).
    const behind = [0, 0.004, 0.009, 0.002, 0.01, 0.006];
    const out = behind.map((b, i) => c.audioAt(1000 + i * 10, 5 + (1000 + i * 10) / 1000 - b) - (1000 + i * 10) / 1000);
    out.forEach((g) => expect(g).toBeCloseTo(5, 6));
  });

  it('starts afresh after a jump', () => {
    const c = new ClockMap();
    c.audioAt(0, 5);
    expect(c.audioAt(10, 2.01)).toBeCloseTo(2.01, 6);
  });
});

describe('how far ahead the band works', () => {
  it('looks further ahead only while a style with a loop is loaded', async () => {
    const { lookaheadFor } = await import('../src/loops/lookahead.ts');
    expect(lookaheadFor(false, 50, 0)).toBe(40);
    expect(lookaheadFor(true, 50, 0)).toBe(70);
    expect(lookaheadFor(true, 50, -20)).toBe(90); // fine-tuned earlier still
    expect(lookaheadFor(true, 5, 0)).toBe(40);
  });
});
