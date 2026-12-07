import { describe, expect, it } from 'vitest';
import { decidePlugIn, type PlugContext } from '../src/connection/new-keyboard-rule.ts';

const base: PlugContext = {
  added: ['Yamaha PSR'], outputs: ['Roland Digital Piano', 'Yamaha PSR'], input: 'Roland Digital Piano', output: 'Roland Digital Piano',
  controller: '', connected: true, bandRunning: false, mode: 'ask', builtin: '__builtin__',
};

describe('a keyboard plugged in', () => {
  it('is offered by default, and played through its own sound', () => {
    expect(decidePlugIn(base)).toEqual({ action: 'ask', input: 'Yamaha PSR', output: 'Yamaha PSR' });
  });
  it('is taken at once when nothing was connected', () => {
    expect(decidePlugIn({ ...base, connected: false, input: '', output: '' })).toEqual({ action: 'connect', input: 'Yamaha PSR', output: 'Yamaha PSR' });
  });
  it('is switched to by itself in "auto", but never under a playing band', () => {
    expect(decidePlugIn({ ...base, mode: 'auto' }).action).toBe('switch');
    expect(decidePlugIn({ ...base, mode: 'auto', bandRunning: true }).action).toBe('ask');
  });
  it('keeps the current sound when the new keyboard has none', () => {
    expect(decidePlugIn({ ...base, added: ['Arturia KeyStep'] })).toMatchObject({ input: 'Arturia KeyStep', output: 'Roland Digital Piano' });
    expect(decidePlugIn({ ...base, added: ['Arturia KeyStep'], output: '__builtin__' })).toMatchObject({ output: '__builtin__' });
    // The old sound was unplugged too: the built-in sound.
    expect(decidePlugIn({ ...base, added: ['Arturia KeyStep'], outputs: ['Arturia KeyStep'] })).toMatchObject({ output: 'Arturia KeyStep' });
    expect(decidePlugIn({ ...base, added: ['Arturia KeyStep'], outputs: [] })).toMatchObject({ output: '__builtin__' });
  });
  it('ignores the keyboard in use, the pedal controller, loopback ports, and everything when off', () => {
    expect(decidePlugIn({ ...base, added: ['Roland Digital Piano'] }).action).toBe('none');
    expect(decidePlugIn({ ...base, controller: 'Yamaha PSR' }).action).toBe('none');
    expect(decidePlugIn({ ...base, added: ['loopMIDI Port'] }).action).toBe('none');
    expect(decidePlugIn({ ...base, mode: 'off' }).action).toBe('none');
  });
});
