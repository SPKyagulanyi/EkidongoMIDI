import { describe, expect, it } from 'vitest';
import { assign, loadAssignments, splitEvents } from '../src/plugins/routing.ts';

const surge = { path: 'C:/CLAP/Surge XT.clap', plugin: 'org.surge-synth-team.surge-xt', name: 'Surge XT' };

describe('sending a part to a plugin', () => {
  it('sends its notes, controllers and bends to the plugin and keeps the rest as MIDI', () => {
    const routes = new Map([[10, 7]]); // channel 11 (bass) → instance 7
    const { midi, plugin } = splitEvents([
      { t: 1, data: [0x9a, 36, 100] },
      { t: 2, data: [0xba, 7, 90] },
      { t: 3, data: [0xea, 0, 64] },
      { t: 4, data: [0x99, 36, 100] }, // drums: stay on the keyboard
      { t: 5, data: [0xf0, 0x7e, 0xf7] },
    ], routes);
    expect(plugin).toEqual([[7, 1, 0x9a, 36, 100], [7, 2, 0xba, 7, 90], [7, 3, 0xea, 0, 64]]);
    expect(midi.map((e) => e.t)).toEqual([4, 5]);
  });

  it('drops the part\'s bank and program changes (the plugin keeps its own sound)', () => {
    const { midi, plugin } = splitEvents([
      { t: 0, data: [0xba, 0, 0] }, { t: 0, data: [0xba, 32, 0] }, { t: 0, data: [0xca, 33] },
    ], new Map([[10, 1]]));
    expect(midi).toEqual([]);
    expect(plugin).toEqual([]);
  });

  it('changes nothing with no part on a plugin', () => {
    const evs = [{ t: 0, data: [0x90, 60, 1] }];
    expect(splitEvents(evs, new Map()).midi).toEqual(evs);
  });
});

describe('saved choices', () => {
  it('keeps one choice per style and part, and forgets a part set back', () => {
    let a = assign({}, 'afric', 'bass', surge);
    a = assign(a, 'afric', 'keys', { ...surge, state: 'AAAA' });
    expect(Object.keys(a.afric!)).toEqual(['bass', 'keys']);
    a = assign(a, 'afric', 'bass', null);
    a = assign(a, 'afric', 'keys', null);
    expect(a).toEqual({});
  });

  it('ignores damaged storage', () => {
    expect(loadAssignments('not json')).toEqual({});
    expect(loadAssignments(JSON.stringify({ afric: { bass: { path: 1 }, keys: surge } }))).toEqual({ afric: { keys: surge } });
  });
});
