import { describe, expect, it } from 'vitest';
import type { EngineStatus } from '@ekidongo/engine';
import { newPin, phoneState, readPhoneRequest } from '../src/remote/state.ts';

const status = (over: Partial<EngineStatus> = {}) => ({
  styleName: '8 Beat', running: true, section: 'mainA', lastMain: 'mainA', queue: ['fillA', 'mainB'], chord: 'G', tempo: 96.4,
  beat: 1, beatsPerBar: 4, syncStart: false, accompaniment: true, fading: null, song: null, harmony: { on: false },
  available: ['intro1', 'mainA', 'mainB', 'fillA', 'fillB', 'ending1'], ...over,
}) as unknown as EngineStatus;

describe('what the phone shows', () => {
  it('names the sections and lights the buttons', () => {
    const p = phoneState(status(), { regs: [{ name: 'Verse' }, null], song: null });
    expect(p.section).toBe('Main A');
    expect(p.next).toBe('Next: Fill → Main B');
    expect(p.lights.mainA).toBe('on');
    expect(p.lights.mainB).toBe('blink');
    expect(p.available).toMatchObject({ mainC: false, intro: true, fill: true, break: false, ending: true });
    expect(p.regs).toEqual(['Verse', null, null, null, null, null, null, null]);
    expect('record' in p.lights).toBe(false); // only buttons the phone has
  });

  it('says when it waits for the left hand', () => {
    expect(phoneState(status({ running: false, syncStart: true, queue: [] }), { regs: [], song: null }).section).toBe('Waiting for your left hand');
  });
});

describe('what the phone may ask for', () => {
  it('takes its buttons and registrations 1-8 only', () => {
    expect(readPhoneRequest({ action: 'mainB' })).toEqual({ kind: 'action', action: 'mainB' });
    expect(readPhoneRequest({ action: 'reg', n: 7 })).toEqual({ kind: 'reg', index: 7 });
    expect(readPhoneRequest({ action: 'reg', n: 8 })).toBeNull();
    expect(readPhoneRequest({ action: 'record' })).toBeNull(); // a pedal action without a phone button
    expect(readPhoneRequest({ action: 'toString' })).toBeNull();
  });

  it('makes 4-digit PINs', () => {
    expect(newPin(() => 40007)).toBe('0007');
    expect(newPin()).toMatch(/^\d{4}$/);
  });
});
