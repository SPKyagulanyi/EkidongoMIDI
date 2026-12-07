import { describe, expect, it } from 'vitest';
import { msToTicks, parseSmf, parseTake, TakeRecorder, takeToSmf, thruEvents, writeSmf, type MidiEvent, type Take } from '../src/index.ts';

const start = { now: 1000, setup: [{ t: 1000, data: [0xc0, 5] }, { t: 1000, data: [0x90, 60, 100] }], bpm: 120, timeSignature: [3, 4] as [number, number], channelNames: { 0: 'Right hand' } };

describe('writeSmf', () => {
  it('writes a type-1 file the reader opens, with notes, programs, tempo and time signature', () => {
    const bytes = writeSmf([
      { name: 'Conductor', events: [{ tick: 0, data: [0xff, 0x51, 0x07, 0xa1, 0x20] }, { tick: 0, data: [0xff, 0x58, 6, 3, 24, 8] }] },
      { name: 'Piano', events: [{ tick: 0, data: [0xc0, 4] }, { tick: 480, data: [0x80, 60, 0] }, { tick: 0, data: [0x90, 60, 90] }, { tick: 200000, data: [0x90, 62, 1] }, { tick: 200100, data: [0x80, 62, 0] }] },
    ]);
    const f = parseSmf(bytes);
    expect(f.format).toBe(1);
    expect(f.ppq).toBe(480);
    expect(f.tempoUsPerQuarter).toBe(500000);
    expect(f.timeSignature).toEqual([6, 8]);
    expect(f.notes).toEqual([
      { tick: 0, duration: 480, channel: 0, note: 60, velocity: 90 },
      { tick: 200000, duration: 100, channel: 0, note: 62, velocity: 1 }, // a long gap: multi-byte delta
    ]);
    expect(f.controls).toContainEqual({ tick: 0, channel: 0, kind: 'program', d1: 4, d2: 0 });
  });
});

describe('TakeRecorder', () => {
  it('starts with the setup (no notes), keeps events in time, ends hanging notes and drops what comes after the stop', () => {
    const r = new TakeRecorder();
    r.begin(start);
    expect(r.recording).toBe(true);
    r.add([{ t: 900, data: [0x80, 50, 0] }]); // the end of a note from before the take: left out
    r.add([{ t: 1500, data: [0x91, 64, 80] }, { t: 1600, data: [0x90, 67, 90] }, { t: 1700, data: [0x80, 67, 0] }]);
    r.add([{ t: 2600, data: [0x90, 72, 90] }]); // queued for after the stop
    r.noteTempo(1800, 90);
    const take = r.finish(2500, 'Take 1', new Date('2026-12-07T20:00:00Z'))!;
    expect(r.recording).toBe(false);
    expect(take.durationMs).toBe(1500);
    expect(take.tempo).toEqual([{ t: 0, bpm: 120 }, { t: 800, bpm: 90 }]);
    expect(take.events).toEqual([
      { t: 0, data: [0xc0, 5] },
      { t: 500, data: [0x91, 64, 80] },
      { t: 600, data: [0x90, 67, 90] },
      { t: 700, data: [0x80, 67, 0] },
      { t: 1500, data: [0x81, 64, 0] }, // still held at the stop
    ]);
  });
  it('gives nothing for a take with no notes', () => {
    const r = new TakeRecorder();
    r.begin(start);
    expect(r.finish(3000, 'Empty', new Date())).toBeNull();
  });
  it('survives storage, and refuses damaged takes', () => {
    const r = new TakeRecorder();
    r.begin(start);
    r.add([{ t: 1100, data: [0x90, 60, 99] }]);
    const take = r.finish(1200, 'T', new Date())!;
    expect(parseTake(JSON.parse(JSON.stringify(take)))).toEqual(take);
    expect(parseTake({ ...take, events: [{ t: 0, data: [300] }] })).toBeNull();
    expect(parseTake({ ...take, tempo: [] })).toBeNull();
    expect(parseTake(null)).toBeNull();
    expect(parseTake({ ...take, audio: 'take-1.wav' })?.audio).toBe('take-1.wav');
    expect(parseTake({ ...take, audio: '../evil.wav' })?.audio).toBeUndefined();
  });
});

describe('takes as MIDI files', () => {
  it('converts milliseconds to ticks through tempo changes', () => {
    const tempo = [{ t: 0, bpm: 120 }, { t: 1000, bpm: 60 }];
    expect(msToTicks(500, tempo)).toBe(480); // half a second at 120 = one beat
    expect(msToTicks(2000, tempo)).toBe(960 + 480); // 2 beats, then 1 beat at 60
  });
  it('makes a conductor track plus one named track per channel', () => {
    const take: Take = {
      name: 'Sunday', recordedAt: '2026-12-07T00:00:00Z', durationMs: 1000, tempo: [{ t: 0, bpm: 120 }], timeSignature: [4, 4],
      channelNames: { 0: 'Right hand', 9: 'Drums' },
      events: [{ t: 0, data: [0x90, 60, 100] }, { t: 500, data: [0x80, 60, 0] }, { t: 250, data: [0x99, 36, 110] }, { t: 300, data: [0x89, 36, 0] }, { t: 0, data: [0xf0, 0x7f, 0x7f, 0x04, 0x01, 0, 100, 0xf7] }],
    };
    const bytes = takeToSmf(take);
    const f = parseSmf(bytes);
    expect(f.notes.map((n) => [n.tick, n.channel, n.note, n.duration])).toEqual([[0, 0, 60, 480], [240, 9, 36, 48]]);
    const text = String.fromCharCode(...bytes);
    expect(text).toContain('Right hand');
    expect(text).toContain('Drums');
    expect(text.split('MTrk').length - 1).toBe(3);
  });
});

describe('thruEvents mirrors the Rust pass-through', () => {
  const cfg = { splitPoint: 54, splitEnabled: true, chordMode: 'fingered' as const, rightChannel: 1, layerChannel: 2, layerOn: false };
  const data = (e: MidiEvent[]) => e.map((x) => x.data);
  it('sends right-hand keys to the right voice, the layer when on, and note-offs to both', () => {
    expect(data(thruEvents([0x95, 60, 90], 0, cfg))).toEqual([[0x90, 60, 90]]);
    expect(data(thruEvents([0x95, 60, 90], 0, { ...cfg, layerOn: true }))).toEqual([[0x90, 60, 90], [0x91, 60, 90]]);
    expect(data(thruEvents([0x85, 60, 0], 0, cfg))).toEqual([[0x80, 60, 0], [0x81, 60, 0]]);
  });
  it('keeps the left hand out, except in Full Keyboard; pedals go to both voices; Local Control never', () => {
    expect(thruEvents([0x90, 40, 90], 0, cfg)).toEqual([]);
    expect(data(thruEvents([0x90, 40, 90], 0, { ...cfg, chordMode: 'fullKeyboard' }))).toEqual([[0x90, 40, 90]]);
    expect(data(thruEvents([0xb0, 64, 127], 0, cfg))).toEqual([[0xb0, 64, 127], [0xb1, 64, 127]]);
    expect(thruEvents([0xb0, 122, 0], 0, cfg)).toEqual([]);
  });
});
