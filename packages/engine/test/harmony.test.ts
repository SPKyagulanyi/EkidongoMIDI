import { describe, expect, it } from 'vitest';
import { ArrangerEngine, compileGridStyle, harmonyNotes, HARMONY_TYPES, makeChord, type MidiEvent } from '../src/index.ts';
import { HarmonyVoice } from '../src/play/harmony-voice.ts';

const C = makeChord(0, '');
const G7 = makeChord(7, '7');
const Am = makeChord(9, 'm');
const ons = (evs: MidiEvent[]) => evs.filter((e) => (e.data[0]! & 0xf0) === 0x90 && e.data[2]! > 0);
const offs = (evs: MidiEvent[]) => evs.filter((e) => (e.data[0]! & 0xf0) === 0x80 || ((e.data[0]! & 0xf0) === 0x90 && e.data[2] === 0));
const notes = (evs: MidiEvent[]) => evs.map((e) => e.data[1]);

describe('harmony voicings', () => {
  it('duet and trio add chord notes below the melody', () => {
    expect(harmonyNotes(76, C, 'duet')).toEqual([72]); // E5 over C: C5
    expect(harmonyNotes(76, C, 'trio')).toEqual([72, 67]); // C5, G4
    expect(harmonyNotes(77, G7, 'duet')).toEqual([74]); // F5 over G7: D5
  });
  it('4-way close takes three notes below, a triad getting its sixth', () => {
    expect(harmonyNotes(76, C, 'close')).toEqual([72, 69, 67]); // C, A (the sixth), G
    expect(harmonyNotes(72, Am, 'close')).toEqual([69, 66, 64]); // Am6: A, F#, E
  });
  it('block doubles the melody an octave down; open drops the second voice', () => {
    expect(harmonyNotes(76, C, 'block')).toEqual([72, 69, 67, 64]);
    expect(harmonyNotes(76, C, 'open')).toEqual([60, 69, 67]);
  });
  it('country goes above; octave and 1+5 below', () => {
    expect(harmonyNotes(72, C, 'country')).toEqual([76]);
    expect(harmonyNotes(72, C, 'octave')).toEqual([60]);
    expect(harmonyNotes(72, C, 'fifth')).toEqual([67, 60]);
  });
  it('a melody note outside the chord still gets chord notes, and nothing leaves 0-127', () => {
    expect(harmonyNotes(74, C, 'duet')).toEqual([72]); // D over C
    for (const h of HARMONY_TYPES) for (const n of [0, 5, 120, 127]) for (const x of harmonyNotes(n, C, h.id)) expect(x >= 0 && x <= 127).toBe(true);
  });
});

describe('HarmonyVoice', () => {
  it('adds notes only while on, to the top note, at the chosen level, and releases them with the key', () => {
    const v = new HarmonyVoice();
    expect(v.noteOn(76, 100, 0, C, [0])).toEqual([]);
    v.noteOff(76, 1);
    v.configure({ on: true, type: 'duet', level: 50 }, 2);
    const on = v.noteOn(76, 100, 10, C, [0, 1]);
    expect(on.map((e) => e.data)).toEqual([[0x90, 72, 50], [0x91, 72, 50]]);
    expect(v.noteOn(64, 90, 20, C, [0, 1])).toEqual([]); // lower key: the player's own chord
    expect(notes(offs(v.noteOff(76, 30)))).toEqual([72, 72]);
  });
  it('never leaves a note hanging when the type changes or harmony goes off', () => {
    const v = new HarmonyVoice();
    v.configure({ on: true, type: 'trio' }, 0);
    v.noteOn(76, 100, 0, C, [0]);
    expect(notes(offs(v.configure({ type: 'close' }, 5))).sort()).toEqual([67, 72]);
    expect(v.noteOff(76, 6)).toEqual([]);
  });
  it('does not end a harmony note the player now holds as a key', () => {
    const v = new HarmonyVoice();
    v.configure({ on: true, type: 'duet' }, 0);
    v.noteOn(76, 100, 0, C, [0]); // adds C5 (72)
    v.noteOn(72, 100, 5, C, [0]); // the player presses C5 too
    expect(v.noteOff(76, 10)).toEqual([]);
  });
  it('echo repeats at the tempo, fading, and stops with the key', () => {
    const v = new HarmonyVoice();
    v.configure({ on: true, type: 'echo', level: 100 }, 0);
    v.noteOn(72, 100, 0, C, [0]);
    const evs = v.tick(0, 1100, 120); // eighth note at 120 BPM = 250 ms
    const rep = ons(evs);
    expect(rep.map((e) => Math.round(e.t))).toEqual([251, 501, 751, 1001]);
    expect(rep.map((e) => e.data[2])).toEqual([70, 49, 34, 24]);
    // Released at 990, before the repeat already sent for 1001: that repeat is ended too, just after it.
    const end = offs(v.noteOff(72, 990));
    expect(end.map((e) => [e.data[1], e.t])).toEqual([[72, 1002]]);
    expect(v.tick(1100, 3000, 120)).toEqual([]);
  });
  it('trill alternates the two top keys', () => {
    const v = new HarmonyVoice();
    v.configure({ on: true, type: 'trill' }, 0);
    v.noteOn(72, 100, 0, C, [0]);
    v.noteOn(74, 100, 0, C, [0]);
    expect(notes(ons(v.tick(0, 400, 120)))).toEqual([72, 74, 72]); // sixteenths at 125 ms
  });
});

describe('harmony in the engine', () => {
  const style = compileGridStyle({
    name: 'Harmony Test',
    tempo: 120,
    tracks: { bass: { type: 'bass', channel: 9, program: 33 } },
    sections: { main_a: { drums: { kick: 'X...X...X...X...' }, bass: '1---------------' } },
  });
  it('harmonises the right hand from the left-hand chord, even when the platform passes keys through itself', () => {
    const e = new ArrangerEngine(style, { thruInEngine: false, syncStart: false, harmony: { on: true, type: 'duet' } });
    e.tick(0);
    e.input([0x90, 43, 90], 0); e.input([0x90, 47, 90], 0); e.input([0x90, 50, 90], 0); // G B D: G
    e.tick(100);
    const out = e.input([0x90, 79, 100], 200); // G5
    expect(notes(ons(out))).toEqual([74]); // D5 below, on the right channel only
    expect(e.status(200).harmony.on).toBe(true);
    expect(notes(offs(e.input([0x80, 79, 0], 300)))).toEqual([74]);
  });
  it('the harmony command turns it off and ends sounding notes', () => {
    const e = new ArrangerEngine(style, { syncStart: false });
    e.command({ type: 'harmony', harmony: { on: true, type: 'octave' } }, 0);
    expect(notes(ons(e.input([0x90, 72, 100], 10)))).toEqual([72, 60]);
    e.command({ type: 'harmony', harmony: { on: false } }, 20);
    expect(notes(offs(e.tick(30)))).toContain(60);
  });
});
