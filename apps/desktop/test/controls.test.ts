import { describe, expect, it } from 'vitest';
import { Controls, describeTrigger, loadControls } from '../src/controls.ts';

const cc = (n: number, v: number, ch = 0) => [0xb0 | ch, n, v];
const on = (n: number, v = 90, ch = 0) => [0x90 | ch, n, v];
const off = (n: number, ch = 0) => [0x80 | ch, n, 0];

describe('MIDI learn', () => {
  it('learns a footswitch and fires once per press', () => {
    const c = new Controls();
    c.learn('startStop');
    expect(c.handle(cc(67, 127))).toEqual({ consumed: true, learned: 'startStop' });
    expect(c.assignments.startStop).toEqual({ kind: 'cc', channel: 0, number: 67 });
    expect(c.handle(cc(67, 0))).toEqual({ consumed: true }); // letting go of the teaching press
    expect(c.handle(cc(67, 127)).action).toBe('startStop');
    expect(c.handle(cc(67, 127)).action).toBeUndefined(); // still held
    expect(c.handle(cc(67, 0)).action).toBeUndefined();
    expect(c.handle(cc(67, 127)).action).toBe('startStop');
  });

  it('a continuous pedal fires once per press, with a gap before the next', () => {
    const c = new Controls({ fill: { kind: 'cc', channel: 0, number: 4 } });
    const fired = [10, 40, 70, 100, 127, 90, 50, 40, 80, 20, 5, 70].map((v) => c.handle(cc(4, v)).action);
    // Press at 70; dipping to 40 and back to 80 is not a new press; below 32 then 70 is.
    expect(fired.filter(Boolean)).toHaveLength(2);
    expect(fired[2]).toBe('fill');
    expect(fired[11]).toBe('fill');
  });

  it('does not learn a pedal until it passes the middle', () => {
    const c = new Controls();
    c.learn('fill');
    expect(c.handle(cc(67, 20)).learned).toBeUndefined();
    expect(c.handle(cc(67, 50)).learned).toBeUndefined();
    expect(c.handle(cc(67, 90)).learned).toBe('fill');
  });

  it('learns a reversed pedal from its first 0', () => {
    const c = new Controls();
    c.learn('nextMain');
    expect(c.handle(cc(4, 0)).learned).toBe('nextMain');
    expect(c.assignments.nextMain).toMatchObject({ reversed: true });
    expect(c.handle(cc(4, 127)).action).toBeUndefined(); // let go
    expect(c.handle(cc(4, 0)).action).toBe('nextMain'); // pressed
    expect(describeTrigger(c.assignments.nextMain!)).toBe('Foot controller (reversed), channel 1 (keyboard)');
  });

  it('never takes the damper pedal: it keeps sustaining while learning', () => {
    const c = new Controls();
    c.learn('startStop');
    expect(c.handle(cc(64, 127))).toEqual({ consumed: false, damper: true });
    expect(c.handle(cc(64, 0))).toEqual({ consumed: false });
    expect(c.learningAction).toBe('startStop');
    expect(c.handle(cc(67, 127)).learned).toBe('startStop'); // the soft pedal can be learned
  });

  it('ignores bank select and local control while learning', () => {
    const c = new Controls();
    c.learn('fill');
    expect(c.handle(cc(0, 127)).learned).toBeUndefined();
    expect(c.handle(cc(32, 127)).learned).toBeUndefined();
    expect(c.handle(cc(122, 127)).learned).toBeUndefined();
    expect(c.learningAction).toBe('fill');
  });

  it('never takes a key of the keyboard: keys always play music', () => {
    const c = new Controls();
    c.learn('break');
    expect(c.handle(on(96))).toEqual({ consumed: false, key: true });
    expect(c.handle(off(96))).toEqual({ consumed: false });
    expect(c.learningAction).toBe('break');
  });

  it('learns pads and a damper-numbered footswitch on the controller device', () => {
    const c = new Controls();
    c.learn('break');
    expect(c.handle(on(36, 100, 9), 'controller').learned).toBe('break');
    expect(c.assignments.break).toEqual({ kind: 'note', channel: 9, number: 36, device: 'controller' });
    c.learn('startStop');
    expect(c.handle(cc(64, 127), 'controller').learned).toBe('startStop'); // cheap footswitches send 64
    expect(describeTrigger(c.assignments.startStop!)).toBe('Footswitch, channel 1 (pedals / controller)');
    expect(c.handle(cc(64, 0), 'controller').action).toBeUndefined();
    expect(c.handle(cc(64, 127), 'controller').action).toBe('startStop');
    // The keyboard's own damper, with the same number, still just sustains.
    expect(c.handle(cc(64, 127))).toEqual({ consumed: false });
    expect(c.handle(on(36, 100, 9))).toEqual({ consumed: false });
    expect(c.consumedMask().every((w) => w === 0)).toBe(true); // nothing kept from the keyboard's sound
  });

  it('triggers only on its own channel but keeps every channel from the sound', () => {
    const c = new Controls({ startStop: { kind: 'cc', channel: 0, number: 67 } });
    expect(c.handle(cc(67, 127, 5))).toEqual({ consumed: true }); // the FP-30X's copy on channel 6
    expect(c.handle(cc(67, 127, 0)).action).toBe('startStop');
  });

  it('learns the soft pedal of the keyboard', () => {
    const c = new Controls();
    c.learn('fill');
    expect(c.handle(cc(67, 127)).learned).toBe('fill');
    expect(describeTrigger(c.assignments.fill!)).toBe('Soft pedal, channel 1 (keyboard)');
  });

  it('learns program changes', () => {
    const c = new Controls();
    c.learn('nextSong');
    expect(c.handle([0xc2, 5]).learned).toBe('nextSong');
    expect(c.handle([0xc2, 5]).action).toBe('nextSong');
    expect(c.handle([0xc2, 6])).toEqual({ consumed: false });
  });

  it('moves a control to the action it was learned for last', () => {
    const c = new Controls({ fill: { kind: 'cc', channel: 0, number: 67 } });
    c.learn('break');
    c.handle(cc(67, 127));
    expect(c.assignments.fill).toBeUndefined();
    expect(c.assignments.break).toMatchObject({ number: 67 });
  });

  it('cancelling and clearing', () => {
    const c = new Controls({ fill: { kind: 'cc', channel: 0, number: 67 } });
    c.learn('break');
    c.learn(null);
    expect(c.handle(cc(66, 127))).toEqual({ consumed: false });
    c.clear('fill');
    expect(c.handle(cc(67, 127))).toEqual({ consumed: false });
  });

  it('gives the MIDI thread a mask of learned controls', () => {
    const c = new Controls({
      fill: { kind: 'cc', channel: 0, number: 66 },
      break: { kind: 'note', channel: 0, number: 1 },
      intro: { kind: 'cc', channel: 0, number: 4, device: 'controller' },
      nextSong: { kind: 'pc', channel: 3, number: 127 },
    });
    const m = c.consumedMask();
    expect(m).toHaveLength(12);
    expect(m[0]).toBe(2); // note 1
    expect(m[6]).toBe(4); // CC 66 = bit 128 + 66 = 194 → word 6, bit 2
    expect(m[4]).toBe(0); // the controller device's CC 4 is not the keyboard's
    expect(m[11]).toBe(0x80000000); // program 127 = bit 383 → word 11, bit 31
  });
});

describe('stored controls', () => {
  it('keeps valid entries and drops bad ones', () => {
    const store = {
      getItem: () => JSON.stringify({
        fill: { kind: 'cc', channel: 0, number: 67 },
        startStop: { kind: 'cc', channel: 0, number: 64 },
        break: { kind: 'cc', channel: 16, number: 67 },
        intro: { kind: 'wheel', channel: 0, number: 1 },
        nope: { kind: 'cc', channel: 0, number: 1 },
        ending: { kind: 'note', channel: 2, number: 100, reversed: false },
        mainA: { kind: 'note', channel: 9, number: 36, device: 'controller' },
        mainB: { kind: 'cc', channel: 0, number: 64, device: 'controller' },
      }),
    };
    expect(loadControls(store, 'k')).toEqual({
      fill: { kind: 'cc', channel: 0, number: 67 },
      mainA: { kind: 'note', channel: 9, number: 36, device: 'controller' },
      mainB: { kind: 'cc', channel: 0, number: 64, device: 'controller' },
    });
    expect(loadControls({ getItem: () => 'not json' }, 'k')).toEqual({});
  });
});
