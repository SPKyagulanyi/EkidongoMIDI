import { describe, expect, it } from 'vitest';
import {
  ArrangerEngine, compileGridStyle, detectOnsets, guessLoopBars, loopPhrase, loopTempo, midiOnly, StylePlayer,
  validateStyle, withAudioLoop, withoutAudioLoop, type AudioPart, type MidiEvent, type Style,
} from '../src/index.ts';

/** 120 BPM 4/4: one bar = 2000 ms. */
const base: Style = compileGridStyle({
  name: 'Loop Test',
  tempo: 120,
  tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
  sections: {
    main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1---------------' },
    fill: { drums: { snare: 'xxxxxxxxxxxxxxxx' } },
  },
});

/** A 1-bar loop recorded at 100 BPM (2.4 s), hits on every beat. */
const loop: AudioPart = { id: 'ngoma', name: 'Ngoma', file: 'loop-ngoma.wav', sourceTempo: 100, slices: [0, 0.6, 1.2, 1.8], volume: 100 };
const withLoop = withAudioLoop(base, loop, 2.4, 1, ['mainA']);
const cues = (evs: MidiEvent[]) => evs.filter((e) => e.audio);

/** Decaying noise bursts at the given times (s), as a drum loop would have. */
function bursts(times: number[], seconds: number, rate = 44100): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const t of times) {
    const start = Math.round(t * rate);
    for (let i = 0; i < rate * 0.15 && start + i < out.length; i++) out[start + i]! += noise() * Math.exp(-i / (rate * 0.03));
  }
  for (let i = 0; i < out.length; i++) out[i]! += noise() * 0.001; // a quiet room
  return out;
}

describe('finding the hits in a loop', () => {
  it('finds each hit within a few milliseconds, starting just before it', () => {
    const hits = [0.25, 0.5, 0.875, 1.0, 1.5];
    const found = detectOnsets(bursts(hits, 2), 44100);
    expect(found[0]).toBe(0);
    expect(found.length).toBe(hits.length + 1);
    found.slice(1).forEach((t, i) => {
      expect(t).toBeLessThanOrEqual(hits[i]!);
      expect(hits[i]! - t).toBeLessThan(0.012);
    });
  });

  it('keeps at most the strongest hits when there are too many', () => {
    const many = Array.from({ length: 40 }, (_, i) => 0.1 + i * 0.1);
    expect(detectOnsets(bursts(many, 4.2), 44100, 16).length).toBe(16);
  });

  it('finds nothing in silence but the start', () => {
    expect(detectOnsets(new Float32Array(44100), 44100)).toEqual([0]);
  });
});

describe('a loop\'s tempo and phrase', () => {
  it('works out the tempo from bars, guessing the bars nearest the style\'s tempo', () => {
    expect(loopTempo(2.4, 1, base)).toBeCloseTo(100);
    expect(guessLoopBars(4.8, base)).toBe(2); // 2 bars at 100 BPM, nearest 120
    expect(guessLoopBars(16, base)).toBe(8); // 8 bars at 120
  });

  it('repeats a short loop through the section and cuts a long one off', () => {
    const p = loopPhrase(loop, 2.4, 1, 2, base);
    expect(p.map((e) => e.n)).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    expect(p[4]!.t).toBe(1920); // bar 2
    expect(p[1]!.d).toBe(480); // a beat
    const long = { ...loop, slices: [0, 0.6, 1.2, 1.8, 2.4, 3.0, 3.6, 4.2] };
    expect(loopPhrase(long, 4.8, 2, 1, base).map((e) => e.n)).toEqual([0, 1, 2, 3]);
  });

  it('is a valid style with the loop, and the loop can be taken out again', () => {
    expect(validateStyle(withLoop).ok).toBe(true);
    const bad = JSON.parse(JSON.stringify(withLoop)) as Style;
    bad.sections.mainA!.phrases.ngoma![0]!.n = 9;
    expect(validateStyle(bad).ok).toBe(false);
    const back = withoutAudioLoop(withLoop, 'ngoma');
    expect(back.audioParts).toBeUndefined();
    expect(back.sections.mainA!.phrases.ngoma).toBeUndefined();
    expect(validateStyle(back).ok).toBe(true);
  });
});

describe('playing a loop with the band', () => {
  it('plays each slice on its beat at the style\'s tempo, never as MIDI', () => {
    const p = new StylePlayer(withLoop);
    p.start(0);
    const evs = p.render(1999);
    const c = cues(evs);
    expect(c.map((e) => e.t)).toEqual([0, 500, 1000, 1500]);
    const first = c[1]!.audio as { from: number; len: number; dur: number; gain: number };
    expect(first).toMatchObject({ from: 0.6, dur: 500 });
    expect(first.len).toBeCloseTo(0.6);
    expect(c.every((e) => e.data.length === 0)).toBe(true);
    expect(midiOnly(evs).some((e) => e.audio)).toBe(false);
  });

  it('follows the tempo', () => {
    const p = new StylePlayer(withLoop);
    p.setTempo(60, 0);
    p.start(0);
    expect(cues(p.render(3999)).map((e) => e.t)).toEqual([0, 1000, 2000, 3000]);
  });

  it('stops its sound when the band stops or the loop is muted', () => {
    const p = new StylePlayer(withLoop);
    p.start(0);
    p.render(500);
    p.setMuted('ngoma', true, 600);
    expect(cues(p.render(2500))).toEqual([{ t: 600, data: [], audio: { part: 'ngoma', stop: true } }]);
    expect(cues(p.stop(2600))).toEqual([{ t: 2600, data: [], audio: { part: 'ngoma', stop: true } }]);
  });

  it('is silent in a section it does not play in (the fill)', () => {
    const p = new StylePlayer(withLoop);
    p.start(0);
    p.render(100);
    p.arrangement.requestFill();
    expect(cues(p.render(3999)).filter((e) => e.t >= 2000)).toEqual([]);
  });

  it('fades with the band', () => {
    const e = new ArrangerEngine(withLoop, { syncStart: false }, 0);
    e.command({ type: 'toggleStart' }, 0);
    e.command({ type: 'fadeOut' }, 10);
    const levels = cues(e.tick(500)).filter((x) => x.audio && 'level' in x.audio);
    expect(levels.length).toBeGreaterThan(0);
  });
});
