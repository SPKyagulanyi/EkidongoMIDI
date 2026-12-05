import { describe, expect, it } from 'vitest';
import { ArrangerEngine, compileGridStyle, detectChordWithMode, gmName, GM_VOICES, type MidiEvent } from '../src/index.ts';

const style = compileGridStyle({
  name: 'Feature Test',
  tempo: 120,
  tracks: { bass: { type: 'bass', channel: 2, program: 33 }, keys: { type: 'chord', channel: 3, program: 4 } },
  sections: { main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1---------------', keys: 'x---------------' } },
});

const cc = (evs: MidiEvent[], num: number) => evs.filter((e) => (e.data[0]! & 0xf0) === 0xb0 && e.data[1] === num);
const ons = (evs: MidiEvent[]) => evs.filter((e) => (e.data[0]! & 0xf0) === 0x90 && e.data[2]! > 0);

describe('chord modes', () => {
  const name = (notes: number[], mode: Parameters<typeof detectChordWithMode>[1]) => detectChordWithMode(notes, mode)?.name;

  it('single finger: one key major, black key left minor, white key left 7th, both m7', () => {
    expect(name([48], 'single')).toBe('C');
    expect(name([46, 48], 'single')).toBe('Cm'); // Bb (black) to the left of C
    expect(name([47, 48], 'single')).toBe('C7'); // B (white) to the left of C
    expect(name([46, 47, 48], 'single')).toBe('Cm7');
  });

  it('multi finger: full chords read as fingered, one or two keys as single finger', () => {
    expect(name([45, 48, 52], 'multi')).toBe('Am'); // a full A minor chord
    expect(name([48, 52, 55, 58], 'multi')).toBe('C7');
    expect(name([46, 48], 'multi')).toBe('Cm'); // single-finger minor
    expect(name([43], 'multi')).toBe('G');
  });

  it('fingered ignores single-finger meaning', () => {
    expect(name([47, 48], 'fingered')).not.toBe('C7');
  });

  it('fingered plays the root in the bass for any inversion; on bass plays the lowest key', () => {
    expect(name([52, 55, 60], 'fingered')).toBe('C'); // E-G-C: a comfortable C
    expect(name([52, 55, 60], 'onBass')).toBe('C/E');
    expect(name([47, 50, 55], 'onBass')).toBe('G/B');
    expect(name([43, 45, 48, 52], 'onBass')).toBe('Am7/G');
    expect(detectChordWithMode([50, 60, 64, 67], 'onBass')?.bass).toBe(2); // D under C-E-G: bass D
    expect(name([48, 52, 55], 'onBass')).toBe('C'); // root position stays plain
    expect(name([52, 55, 60], 'multi')).toBe('C'); // multi finger, like fingered
  });

  it('the bass part follows the mode', () => {
    const bassNotes = (mode: 'fingered' | 'onBass') => {
      const e = new ArrangerEngine(style, { chordMode: mode });
      // E-G-C below the split point, pressed together.
      const out = [...e.input([0x90, 40, 90], 0), ...e.input([0x90, 43, 90], 0), ...e.input([0x90, 48, 90], 0), ...e.tick(400)];
      // The band starts with the first key; take the lowest pitched note once all three are down.
      const pitched = ons(out).filter((ev) => ev.t >= 400 && (ev.data[0]! & 0x0f) !== 9).map((ev) => ev.data[1]!);
      return Math.min(...pitched) % 12;
    };
    expect(bassNotes('fingered')).toBe(0); // C
    expect(bassNotes('onBass')).toBe(4); // E
  });
});

describe('synchro stop', () => {
  it('stops when every left-hand key is released, and restarts on the next chord', () => {
    const e = new ArrangerEngine(style, { syncStop: true });
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    expect(e.status(30).running).toBe(true);
    e.input([0x80, 48, 0], 500);
    expect(e.status(500).running).toBe(false);
    e.input([0x90, 43, 90], 900);
    e.tick(930);
    expect(e.status(930)).toMatchObject({ running: true, chord: 'G' });
  });

  it('keeps playing when synchro stop is off (chord memory)', () => {
    const e = new ArrangerEngine(style);
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    e.input([0x80, 48, 0], 500);
    expect(e.status(500).running).toBe(true);
  });
});

describe('fade in / fade out', () => {
  it('fade in starts silent and rises to full expression', () => {
    const e = new ArrangerEngine(style, { fadeMs: 1000 });
    e.tick(0);
    e.command({ type: 'fadeIn' }, 100);
    const evs: MidiEvent[] = [];
    for (let t = 110; t <= 1300; t += 10) evs.push(...e.tick(t));
    const expr = cc(evs, 11).filter((x) => (x.data[0]! & 0x0f) === 9).map((x) => x.data[2]!);
    expect(expr[0]).toBe(0);
    expect(expr.at(-1)).toBe(127);
    expect([...expr].sort((a, b) => a - b)).toEqual(expr); // never goes down
    expect(e.status(1300).fading).toBeNull();
  });

  it('fade out lowers expression, then stops and restores full expression', () => {
    const e = new ArrangerEngine(style, { fadeMs: 1000 });
    e.command({ type: 'start' }, 0);
    e.tick(0);
    e.command({ type: 'fadeOut' }, 500);
    const evs: MidiEvent[] = [];
    for (let t = 510; t <= 1700; t += 10) evs.push(...e.tick(t));
    expect(e.status(1700).running).toBe(false);
    const expr = cc(evs, 11).filter((x) => (x.data[0]! & 0x0f) === 9).map((x) => x.data[2]!);
    expect(Math.min(...expr)).toBeLessThanOrEqual(5);
    expect(expr.at(-1)).toBe(127);
  });
});

describe('mixer and voices', () => {
  it('sets a part volume (CC7 on its channel) and reports it', () => {
    const e = new ArrangerEngine(style);
    e.tick(0);
    e.command({ type: 'partVolume', part: 'bass', volume: 64 }, 10);
    const evs = cc(e.tick(20), 7);
    expect(evs).toEqual([{ t: 10, data: [0xb0 | 10, 7, 64] }]); // bass is on channel 11
    expect(e.status(20).parts.find((p) => p.id === 'bass')?.volume).toBe(64);
  });

  it('changes the right-hand voice with a program change on channel 1', () => {
    const e = new ArrangerEngine(style);
    e.tick(0);
    e.command({ type: 'voice', slot: 'right', program: 65 }, 10);
    const evs = e.tick(20);
    expect(evs.some((x) => x.data[0] === 0xc0 && x.data[1] === 65)).toBe(true);
    expect(e.status(20).voices.right.program).toBe(65);
  });

  it('sets every voice up when created', () => {
    const evs = new ArrangerEngine(style).tick(0);
    const programs = evs.filter((x) => (x.data[0]! & 0xf0) === 0xc0).map((x) => [(x.data[0]! & 0x0f) + 1, x.data[1]]);
    expect(programs).toEqual(expect.arrayContaining([[1, 0], [2, 48], [3, 0]]));
    expect(ons(evs)).toEqual([]);
  });

  it('names all 128 GM voices', () => {
    expect(GM_VOICES).toHaveLength(128);
    expect(gmName(0)).toBe('Acoustic Grand Piano');
    expect(gmName(65)).toBe('Alto Sax');
  });
});

describe('right hand from outside the keyboard', () => {
  it('plays the right voice, and the layer when it is on, even with pass-through in Rust', () => {
    const e = new ArrangerEngine(style, { thruInEngine: false });
    expect(e.rightHand(72, 100, 5)).toEqual([{ t: 5, data: [0x90, 72, 100] }]);
    e.command({ type: 'config', config: { layerOn: true } }, 5);
    expect(e.rightHand(72, 100, 6).map((x) => x.data)).toEqual([[0x90, 72, 100], [0x91, 72, 100]]);
    e.command({ type: 'config', config: { layerOn: false } }, 7);
    // The note-off still reaches the layer, so nothing is left hanging.
    expect(e.rightHand(72, 0, 8).map((x) => x.data)).toEqual([[0x80, 72, 0], [0x81, 72, 0]]);
  });
});

describe('style volume', () => {
  const cc7 = (evs: MidiEvent[]) => cc(evs, 7).map((e) => e.data[2]);
  const keysVel = (e: ArrangerEngine, t: number) => {
    e.command({ type: 'chord', chord: { root: 0, bass: 0, quality: '', intervals: [0, 4, 7], name: 'C' } }, t);
    e.command({ type: 'start' }, t);
    return ons(e.tick(t + 100)).filter((ev) => (ev.data[0]! & 0x0f) !== 9).map((ev) => ev.data[2]!);
  };

  it('cuts with the part volumes only', () => {
    const e = new ArrangerEngine(style, { syncStart: false });
    e.tick(0);
    e.command({ type: 'styleVolume', db: -6 }, 0);
    const vols = e.status(1).parts.map((p) => p.volume);
    expect(cc7(e.tick(1))).toEqual(vols.map((v) => Math.round(v * 10 ** (-6 / 40)))); // -6 dB: x 0.708
    expect(e.status(1).styleVolume).toBe(-6);
    expect(e.status(1).parts.map((p) => p.volume)).toEqual(vols); // the mixer still shows the part volumes
  });

  it('boosts past 127 by playing the notes harder', () => {
    const plain = keysVel(new ArrangerEngine(style, { syncStart: false }), 0);
    const e = new ArrangerEngine(style, { syncStart: false });
    e.command({ type: 'styleVolume', db: 8 }, 0);
    expect(cc7(e.tick(0)).slice(-3)).toEqual([127, 127, 127]);
    const louder = keysVel(e, 0);
    // The keys part (volume 90) at +8 dB wants 90 x 1.585 = 142.6: CC7 127, the rest as velocity x 1.123.
    const keysVol = e.status(0).parts.find((p) => p.id === 'keys')!.volume;
    const velGain = (keysVol * 10 ** (8 / 40)) / 127;
    expect(louder[0]).toBe(Math.min(127, Math.round(plain[0]! * velGain)));
    expect(louder[0]).toBeGreaterThan(plain[0]!);
  });

  it('applies to a part volume changed afterwards, and resets with a new style', () => {
    const e = new ArrangerEngine(style, { syncStart: false });
    e.command({ type: 'styleVolume', db: -6 }, 0);
    e.tick(0);
    e.command({ type: 'partVolume', part: 'bass', volume: 120 }, 0);
    expect(cc7(e.tick(1))).toEqual([85]); // 120 * 0.708
    e.loadStyle(style, 2);
    expect(e.status(2).styleVolume).toBe(0);
  });
});

describe('hold (chord memory)', () => {
  const pitchedOns = (evs: MidiEvent[]) => ons(evs).filter((e) => (e.data[0]! & 0x0f) !== 9);
  const drumOns = (evs: MidiEvent[]) => ons(evs).filter((e) => (e.data[0]! & 0x0f) === 9);

  it('on (default): the band keeps the chord after the left hand lets go', () => {
    const e = new ArrangerEngine(style);
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    e.input([0x80, 48, 0], 100);
    expect(pitchedOns(e.tick(2100)).length).toBeGreaterThan(0);
  });

  it('off: bass and chords rest until the next chord, the drums keep going', () => {
    const e = new ArrangerEngine(style, { chordMemory: false });
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    e.input([0x80, 48, 0], 100);
    const resting = e.tick(2100);
    expect(pitchedOns(resting)).toHaveLength(0);
    expect(drumOns(resting).length).toBeGreaterThan(0);
    expect(e.status(2100).running).toBe(true);
    expect(e.status(2100).muted).toEqual([]); // not shown as muted in the mixer
    e.input([0x90, 43, 90], 2100);
    e.tick(2130);
    expect(pitchedOns(e.tick(4100)).length).toBeGreaterThan(0);
  });
});

describe('full keyboard', () => {
  it('plays every key as melody and reads chords from full chords only', () => {
    const e = new ArrangerEngine(style, { chordMode: 'fullKeyboard', syncStart: false });
    const thru = (evs: MidiEvent[]) => evs.filter((x) => (x.data[0]! & 0x0f) === 0).map((x) => x.data[1]);
    expect(thru(e.input([0x90, 40, 90], 0))).toEqual([40]); // a low key still plays (no split)
    e.input([0x90, 45, 90], 0);
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    expect(e.status(30).chord).toBe('Am');
    for (const n of [40, 45, 48]) e.input([0x80, n, 0], 40);
    e.input([0x90, 74, 90], 50); // a melody note alone
    e.tick(80);
    expect(e.status(80).chord).toBe('Am');
    // A chord in the left hand with a melody note above it: the lowest group decides.
    e.input([0x90, 43, 90], 100); e.input([0x90, 47, 90], 100); e.input([0x90, 50, 90], 100);
    e.tick(130);
    expect(e.status(130).chord).toBe('G');
  });
});

describe('manual bass', () => {
  it('silences the style bass and plays the lowest left key an octave down on its sound', () => {
    const e = new ArrangerEngine(style, { manualBass: true, syncStart: false });
    const bassCh = style.parts.find((p) => p.role === 'bass')!.channel - 1;
    const down = e.input([0x90, 48, 90], 0);
    expect(down).toContainEqual({ t: 0, data: [0x90 | bassCh, 36, 90] });
    const lower = e.input([0x90, 43, 80], 10); // a lower key takes over
    expect(lower).toContainEqual({ t: 10, data: [0x80 | bassCh, 36, 0] });
    expect(lower).toContainEqual({ t: 10, data: [0x90 | bassCh, 31, 80] });
    e.input([0x80, 48, 0], 20);
    expect(e.input([0x80, 43, 0], 30)).toContainEqual({ t: 30, data: [0x80 | bassCh, 31, 0] });
    // The style's own bass never plays.
    e.command({ type: 'chord', chord: { root: 0, bass: 0, quality: '', intervals: [0, 4, 7], name: 'C' } }, 40);
    e.command({ type: 'start' }, 40);
    expect(ons(e.tick(2100)).filter((x) => (x.data[0]! & 0x0f) === bassCh)).toHaveLength(0);
  });
});

describe('ACMP', () => {
  it('off: only drums and bass play; on: the full accompaniment', () => {
    const roleOf = new Map(style.parts.map((p) => [p.channel - 1, p.role]));
    const roles = (evs: MidiEvent[]) => new Set(ons(evs).map((x) => roleOf.get(x.data[0]! & 0x0f)));
    const e = new ArrangerEngine(style, { accompaniment: false });
    e.input([0x90, 48, 90], 0);
    e.tick(30);
    const off = roles(e.tick(2100));
    expect([...off].sort()).toEqual(['bass', 'drums']);
    expect(e.status(2100).muted).toEqual([]); // not shown as muted in the mixer
    e.command({ type: 'config', config: { accompaniment: true } }, 2100);
    const on = roles(e.tick(6100));
    expect(on.size).toBeGreaterThan(2);
    expect(e.status(6100).accompaniment).toBe(true);
  });
});

describe('fills start on the next beat', () => {
  const withFills = compileGridStyle({
    name: 'Fill Test',
    tempo: 120,
    tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
    sections: {
      main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1---------------' },
      main_b: { drums: { kick: 'X.X.X.X.X.X.X.X.' }, bass: '1---------------' },
      fill: { drums: { snare: '....x.x.xxxxXXXX' } },
    },
  });
  const setup = () => {
    const e = new ArrangerEngine(withFills, { syncStart: false });
    e.command({ type: 'start' }, 0);
    const s = e.status(0);
    const beatMs = 60000 / s.tempo * s.quartersPerBeat;
    return { e, beatMs, barMs: beatMs * s.beatsPerBar };
  };

  it('a fill pressed mid-bar starts on the next beat and the Main returns at the bar line', () => {
    const { e, beatMs, barMs } = setup();
    e.tick(beatMs * 1.3);
    e.command({ type: 'fill' }, beatMs * 1.3);
    e.tick(beatMs * 1.9);
    expect(e.status(beatMs * 1.9).section).toBe('mainA'); // not yet: still beat 2
    e.tick(beatMs * 2.1);
    expect(e.status(beatMs * 2.1).section).toBe('fillA'); // beat 3, same bar
    e.tick(barMs + 10);
    expect(e.status(barMs + 10).section).toBe('mainA');
  });

  it('pressed in the last beat, the fill waits for the bar line and plays in full', () => {
    const { e, beatMs, barMs } = setup();
    const late = barMs - beatMs * 0.5;
    e.tick(late);
    e.command({ type: 'fill' }, late);
    e.tick(barMs - 60); // the engine renders 40 ms ahead
    expect(e.status(barMs - 60).section).toBe('mainA');
    e.tick(barMs + 10);
    expect(e.status(barMs + 10).section).toBe('fillA');
  });

  it('a Main pressed mid-bar plays its fill from the next beat, then switches at the bar line', () => {
    const { e, beatMs, barMs } = setup();
    e.tick(beatMs * 0.5);
    e.command({ type: 'main', id: 'mainB' }, beatMs * 0.5);
    e.tick(beatMs * 1.1);
    expect(e.status(beatMs * 1.1).section).toMatch(/^fill/);
    e.tick(barMs + 10);
    expect(e.status(barMs + 10).section).toBe('mainB');
  });
});

describe('changing style while playing', () => {
  const other = compileGridStyle({
    name: 'Other',
    tempo: 120,
    tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
    sections: {
      main_a: { drums: { chh: 'xxxxxxxxxxxxxxxx' }, bass: '1---------------' },
      main_b: { drums: { chh: 'x.x.x.x.x.x.x.x.' }, bass: '1---------------' },
    },
  });

  it('the band carries straight on with the new style, on the same Main and the same beat', () => {
    const e = new ArrangerEngine(style, { syncStart: false });
    e.command({ type: 'start' }, 0);
    e.tick(700);
    e.loadStyle(other, 700, { keepPlaying: true });
    expect(e.status(700).running).toBe(true);
    expect(e.status(700).styleId).toBe(other.id);
    // The new style's notes come on the old grid: at 120 BPM a sixteenth is 125 ms, so the next hat is at 750.
    const evs = e.tick(800).filter((x) => (x.data[0]! & 0xf0) === 0x90 && x.data[2]! > 0 && (x.data[0]! & 0x0f) === 9);
    expect(evs[0]?.t).toBeCloseTo(750, 0);
  });

  it('keeps Main B when the new style has one', () => {
    const e = new ArrangerEngine(other, { syncStart: false });
    e.command({ type: 'main', id: 'mainB' }, 0);
    e.command({ type: 'start' }, 0);
    e.tick(300);
    e.loadStyle(other, 300, { keepPlaying: true });
    expect(e.status(300).section).toBe('mainB');
  });

  it('stays stopped when stopped, and stops without keepPlaying', () => {
    const e = new ArrangerEngine(style, { syncStart: false });
    e.loadStyle(other, 0, { keepPlaying: true });
    expect(e.status(0).running).toBe(false);
    e.command({ type: 'start' }, 0);
    e.loadStyle(style, 100);
    expect(e.status(100).running).toBe(false);
  });
});
