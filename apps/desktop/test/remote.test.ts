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

describe("the piano's settings on the phone", () => {
  const piano = { ambience: 10, brilliance: 61, keyTouch: 0, masterVolume: 98, metronome: 1, metronomeBeat: 3, metronomeVolume: 5, tempo: 108, headphones: 1 };

  it('shows − / + rows only when the piano answers, stopping at the ends of each range', () => {
    const none = phoneState(status(), { regs: [], song: null });
    expect([none.piano, none.metronome]).toEqual([null, null]);
    const p = phoneState(status(), { regs: [], song: null, piano });
    expect(p.metronome).toBe(true);
    expect(p.headphones).toBe(true);
    expect(p.piano).toEqual([
      { setting: 'masterVolume', label: 'Volume', shown: '98', down: 93, up: 100 },
      { setting: 'ambience', label: 'Ambience', shown: '10', down: 9, up: null },
      { setting: 'brilliance', label: 'Brilliance', shown: '-3', down: 60, up: 62 },
      { setting: 'keyTouch', label: 'Key Touch', shown: 'Fix', down: null, up: 1 },
    ]);
  });

  it('leaves out what the piano does not answer', () => {
    const p = phoneState(status(), { regs: [], song: null, piano: { ...piano, masterVolume: null, metronome: null } });
    expect(p.piano!.map((r) => r.setting)).toEqual(['ambience', 'brilliance', 'keyTouch']);
    expect(p.metronome).toBeNull();
  });

  it('takes a setting only with a value the piano accepts', () => {
    expect(readPhoneRequest({ action: 'ambience', n: 4 })).toEqual({ kind: 'piano', setting: 'ambience', value: 4 });
    expect(readPhoneRequest({ action: 'brilliance', n: 74 })).toEqual({ kind: 'piano', setting: 'brilliance', value: 74 });
    expect(readPhoneRequest({ action: 'ambience', n: 11 })).toBeNull();
    expect(readPhoneRequest({ action: 'brilliance', n: 53 })).toBeNull();
    expect(readPhoneRequest({ action: 'keyTouch', n: 2.5 })).toBeNull();
    expect(readPhoneRequest({ action: 'keyTouch' })).toBeNull();
    expect(readPhoneRequest({ action: 'metronome', n: 1 })).toEqual({ kind: 'piano', setting: 'metronome', value: 1 });
    expect(readPhoneRequest({ action: 'masterVolume', n: 101 })).toBeNull();
    expect(readPhoneRequest({ action: 'headphones', n: 0 })).toBeNull(); // the piano only reports it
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
