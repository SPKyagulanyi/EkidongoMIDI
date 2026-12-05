import { describe, expect, it } from 'vitest';
import {
  ArrangerEngine, chorusTypeSysex, compileGridStyle, gsDataSet, masterVolumeSysex, reverbTypeSysex, sectionGroup, type MidiEvent,
} from '../src/index.ts';

const style = compileGridStyle({
  name: 'Mixer Test',
  tempo: 120,
  tracks: { bass: { type: 'bass', channel: 2, program: 33 }, keys: { type: 'chord', channel: 3, program: 4 } },
  sections: {
    main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1---------------', keys: 'x---------------' },
  },
});

const cc = (evs: MidiEvent[], num: number) => evs.filter((e) => (e.data[0]! & 0xf0) === 0xb0 && e.data[1] === num);
const ons = (evs: MidiEvent[]) => evs.filter((e) => (e.data[0]! & 0xf0) === 0x90 && e.data[2]! > 0);
const chOf = (e: MidiEvent) => (e.data[0]! & 0x0f) + 1;

function playing() {
  const e = new ArrangerEngine(style, { syncStart: false });
  e.tick(0);
  return e;
}

describe('part mix', () => {
  it('sends pan, effect sends, tone and envelope on the part channel and reports them', () => {
    const e = playing();
    const bass = e.status(0).parts.find((p) => p.id === 'bass')!;
    e.command({ type: 'partMix', part: 'bass', mix: { pan: 20, reverb: 0, brightness: 90, resonance: 70, attack: 50, decay: 60, release: 80 } }, 10);
    const evs = e.tick(20);
    const sent = Object.fromEntries(evs.filter((x) => chOf(x) === bass.channel).map((x) => [x.data[1], x.data[2]]));
    expect(sent).toEqual({ 10: 20, 91: 0, 74: 90, 71: 70, 73: 50, 75: 60, 72: 80 });
    expect(e.status(20).parts.find((p) => p.id === 'bass')!.mix).toMatchObject({ pan: 20, reverb: 0, brightness: 90, chorus: bass.mix.chorus });
  });

  it('clamps values and ignores unknown parts and controls', () => {
    const e = playing();
    e.command({ type: 'partMix', part: 'bass', mix: { pan: 300 } }, 10);
    e.command({ type: 'partMix', part: 'nope', mix: { pan: 1 } }, 10);
    e.command({ type: 'partMix', part: 'bass', mix: { volume: 3 } as never }, 10);
    expect(cc(e.tick(20), 10).map((x) => x.data[2])).toEqual([127]);
  });

  it('starts every part with neutral tone controllers when a style loads', () => {
    const evs = new ArrangerEngine(style).tick(0);
    for (const n of [71, 72, 73, 74, 75]) expect(cc(evs, n).every((x) => x.data[2] === 64)).toBe(true);
    expect(cc(evs, 74).length).toBe(style.parts.length + 3); // style parts, plus right, layer and left voices
  });

  it('forgets part mix changes when another style loads', () => {
    const e = playing();
    e.command({ type: 'partMix', part: 'bass', mix: { brightness: 10 } }, 10);
    e.loadStyle(style, 20);
    expect(e.status(20).parts.find((p) => p.id === 'bass')!.mix.brightness).toBe(64);
  });
});

describe('solo', () => {
  it('silences every other part, and mutes still apply when solo is cleared', () => {
    const e = playing();
    const drums = e.status(0).parts.find((p) => p.id === 'drums')!;
    e.command({ type: 'mute', part: 'keys', muted: true }, 0);
    e.command({ type: 'solo', part: 'drums', soloed: true }, 0);
    e.command({ type: 'start' }, 0);
    const evs = e.tick(1000);
    expect(ons(evs).length).toBeGreaterThan(0);
    expect(ons(evs).every((x) => chOf(x) === drums.channel)).toBe(true);
    const s = e.status(1000);
    expect(s.soloed).toEqual(['drums']);
    expect(s.muted).toEqual(['keys']); // solo never shows up as a mute (it isn't saved in registrations)

    e.command({ type: 'clearSolo' }, 1000);
    expect(e.status(1000).soloed).toEqual([]);
    e.command({ type: 'stop' }, 1000);
    e.command({ type: 'start' }, 2000);
    const chans = new Set(ons(e.tick(2400)).map(chOf));
    expect(chans.has(drums.channel)).toBe(true);
    expect(chans.has(e.status(2400).parts.find((p) => p.id === 'keys')!.channel)).toBe(false);
  });
});

describe('section levels', () => {
  it('scales velocities of the sections in that group only', () => {
    const vel = (level: number) => {
      const e = playing();
      e.command({ type: 'sectionLevel', group: 'main', level }, 0);
      e.command({ type: 'start' }, 0);
      return ons(e.tick(400)).map((x) => x.data[2]!);
    };
    const base = vel(100);
    const half = vel(50);
    expect(half).toEqual(base.map((v) => Math.max(1, Math.round(v * 0.5))));
  });

  it('groups section ids', () => {
    expect(['intro2', 'mainC', 'fillB', 'break', 'ending3'].map(sectionGroup)).toEqual(['intro', 'main', 'fill', 'break', 'ending']);
  });
});

describe('activity', () => {
  it('reports the loudest velocity sounding in each part', () => {
    const e = playing();
    e.command({ type: 'start' }, 0);
    e.tick(100);
    const parts = e.status(50).parts;
    expect(parts.find((p) => p.id === 'bass')!.activity).toBeGreaterThan(0);
    e.command({ type: 'stop' }, 200);
    e.tick(210);
    expect(e.status(210).parts.every((p) => p.activity === 0)).toBe(true);
  });
});

describe('voices', () => {
  it('a volume or mix change sends only those controllers, never the program again', () => {
    const e = playing();
    e.command({ type: 'voice', slot: 'right', volume: 90, mix: { pan: 30, reverb: 10 } }, 10);
    const evs = e.tick(20);
    expect(evs.map((x) => x.data)).toEqual([[0xb0, 7, 90], [0xb0, 10, 30], [0xb0, 91, 10]]);
    expect(e.status(20).voiceMix.right).toMatchObject({ pan: 30, reverb: 10 });
  });
});

describe('master', () => {
  it('builds Universal Master Volume and GS / GM2 effect-type messages', () => {
    expect(masterVolumeSysex(100)).toEqual([0xf0, 0x7f, 0x7f, 0x04, 0x01, 0x00, 100, 0xf7]);
    // Roland's documented example: GS reset 40 00 7F 00 has checksum 41.
    expect(gsDataSet([0x40, 0x00, 0x7f], [0x00])).toEqual([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7]);
    const [gm2, gs] = reverbTypeSysex(5); // Plate: GM2 8, GS 5
    expect(gm2).toEqual([0xf0, 0x7f, 0x7f, 0x04, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 8, 0xf7]);
    expect(gs!.slice(5, 9)).toEqual([0x40, 0x01, 0x30, 5]);
    expect(chorusTypeSysex(1)[0]![9]).toBe(0x02);
    expect(reverbTypeSysex(99)).toEqual([]);
  });

  it('sends only what changed, keeps the keyboard choice for null, and resends on request', () => {
    const e = playing();
    e.command({ type: 'master', volume: 90 }, 10);
    expect(e.tick(20).map((x) => x.data)).toEqual([masterVolumeSysex(90)]);
    e.command({ type: 'master', reverbType: 3, chorusType: null }, 30);
    expect(e.tick(40)).toHaveLength(2);
    expect(e.status(40).master).toEqual({ volume: 90, reverbType: 3, chorusType: null });
    e.resendMaster(50);
    expect(e.tick(60).map((x) => x.data)).toEqual([masterVolumeSysex(90), ...reverbTypeSysex(3)]);
  });
});

describe('resend setup', () => {
  it('sends programs, mixer changes, voices and master again for a sound source that starts empty', () => {
    const e = playing();
    e.command({ type: 'partVolume', part: 'bass', volume: 55 }, 0);
    e.command({ type: 'partMix', part: 'bass', mix: { brightness: 99 } }, 0);
    e.command({ type: 'voice', slot: 'right', program: 65 }, 0);
    e.command({ type: 'master', volume: 80 }, 0);
    e.tick(10);
    e.resendSetup(20);
    const evs = e.tick(30);
    const bass = e.status(30).parts.find((p) => p.id === 'bass')!.channel;
    const onBass = (n: number) => cc(evs, n).filter((x) => chOf(x) === bass).map((x) => x.data[2]);
    expect(onBass(7).at(-1)).toBe(55); // the change comes after the style's own value
    expect(onBass(74).at(-1)).toBe(99);
    expect(evs.some((x) => x.data[0] === 0xc0 && x.data[1] === 65)).toBe(true);
    expect(evs.some((x) => x.data.join() === masterVolumeSysex(80).join())).toBe(true);
  });
});
