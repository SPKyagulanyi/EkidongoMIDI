import { describe, expect, it } from 'vitest';
import { ArrangerEngine, barChanges, compileGridStyle, parseChart, renderSongTake, type MidiEvent } from '../src/index.ts';

const style = compileGridStyle({
  name: 'Song Test',
  tempo: 120,
  tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
  sections: {
    main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1...1...1...1...' },
    main_b: { drums: { kick: 'XXXXXXXXXXXXXXXX' }, bass: '1...1...1...1...' },
    fill: { drums: { snare: 'XXXXXXXXXXXXXXXX' }, bass: '1...............' },
    ending: { drums: { kick: 'X...............' }, bass: '1...............' },
  },
});

const bassCh = style.parts.find((p) => p.role === 'bass')!.channel - 1;
const bassOns = (evs: MidiEvent[]) => evs.filter((e) => e.data[0] === (0x90 | bassCh) && e.data[2]! > 0);

function play(text: string): { events: MidiEvent[]; sections: string[]; end: number } {
  const e = new ArrangerEngine(style, { syncStart: false }, 0);
  e.tick(0);
  e.command({ type: 'song', chart: parseChart(text), at: 0 }, 0);
  const events: MidiEvent[] = [];
  const sections: string[] = [];
  let t = 0;
  for (; t < 60000; t += 10) {
    events.push(...e.tick(t));
    const s = e.status(t);
    if (!s.running) break;
    const bar = Math.floor(t / 2000); // 120 BPM 4/4: 2 s a bar
    sections[bar] ??= s.section;
  }
  return { events, sections, end: t };
}

describe('chord charts', () => {
  it('reads bars, holds, shared bars, repeats and marks', () => {
    const c = parseChart('{title: X}\n{tempo: 90}\n{intro}\n| G . . . | C . D . |\n[G]words are ignored\n{main:B}\n| % | Em7 D | x2');
    expect(c.tempo).toBe(90);
    expect(c.bars).toHaveLength(6);
    expect(c.bars[0]).toEqual({ slots: ['G', null, null, null], mark: { kind: 'intro', n: 1 } });
    expect(c.bars[2]!.slots).toEqual(['C', null, 'D', null]); // % repeats the bar before
    expect(c.bars[2]!.mark).toEqual({ kind: 'main', id: 'mainB' });
    expect(barChanges(c.bars[3]!, 4)).toEqual([{ beat: 0, chord: 'Em7' }, { beat: 2, chord: 'D' }]);
    expect(parseChart('| G | C |', 2).bars.map((b) => b.slots[0])).toEqual(['A', 'D']);
  });

  it('changes chord exactly on the written beat', () => {
    const { events } = play('| C . G . | F |');
    const at = (ms: number) => (bassOns(events).find((e) => Math.abs(e.t - ms) < 1)?.data[1] ?? -12) % 12;
    expect(at(0)).toBe(0); // C
    expect(at(1000)).toBe(7); // G on beat 3 of bar 1
    expect(at(2000)).toBe(5); // F in bar 2
  });

  it('follows section marks bar by bar and stops at the end of the chart', () => {
    const { sections, end } = play('| C | C |\n{fill}\n| C |\n{main:B}\n| G | G |');
    expect(sections).toEqual(['mainA', 'mainA', 'fillA', 'mainB', 'mainB']);
    expect(end).toBeGreaterThanOrEqual(9900); // stops at the bar line (seen a lookahead early)
    expect(end).toBeLessThan(10100);
  });

  it('plays the ending where the chart asks and stops after it', () => {
    const { sections } = play('| C | C |\n{ending}\n| C |');
    expect(sections).toEqual(['mainA', 'mainA', 'ending1']);
  });

  it('plays to the end of the chart when the style has no ending', () => {
    const plain = compileGridStyle({ name: 'No Ending', tempo: 120, tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
      sections: { main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1...1...1...1...' } } });
    const e = new ArrangerEngine(plain, { syncStart: false }, 0);
    e.command({ type: 'song', chart: parseChart('| C |\n{ending}\n| G |'), at: 0 }, 0);
    let t = 0;
    for (; t < 10000 && (t < 100 || e.status(t).running); t += 10) e.tick(t);
    expect(t).toBeGreaterThan(3800); // both bars (2 s each), not stopped at the mark
  });

  it('ignores the left hand while a song plays', () => {
    const e = new ArrangerEngine(style, { syncStart: false }, 0);
    e.command({ type: 'song', chart: parseChart('| C | C | C |'), at: 0 }, 0);
    e.tick(0);
    e.input([0x90, 43, 100], 500); // G with the left hand
    e.input([0x90, 47, 100], 500);
    e.input([0x90, 50, 100], 500);
    e.tick(700);
    expect(e.status(700).chord).toBe('C');
    expect(e.status(700).song).toEqual({ bar: 0, bars: 3 });
  });

  it('renders a whole song as a take, without real time', () => {
    const take = renderSongTake(style, parseChart('{tempo: 120}\n| C | G |'), { name: 'Song', recordedAt: new Date(0) });
    expect(take!.durationMs).toBeGreaterThanOrEqual(4000);
    expect(take!.durationMs).toBeLessThan(4300);
    expect(take!.channelNames[bassCh]).toBeTruthy();
  });
});
