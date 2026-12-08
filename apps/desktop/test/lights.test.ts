import { describe, expect, it } from 'vitest';
import type { ControlMap } from '../src/controls.ts';
import { LightSender, lightMessage, lightsFor, type LightStatus } from '../src/controls/lights-model.ts';

const stopped: LightStatus = {
  running: false, section: 'mainA', queue: [], syncStart: false, accompaniment: true, fading: null, song: null, harmony: { on: false },
};
const playing = (over: Partial<LightStatus> = {}): LightStatus => ({ ...stopped, running: true, ...over });

describe('which controls are lit', () => {
  it('lights the playing Main and blinks the queued one', () => {
    const l = lightsFor(playing({ section: 'fill1', queue: ['mainB'] }));
    expect(l.mainA).toBe('off');
    expect(l.mainB).toBe('blink');
    expect(l.fill).toBe('on');
    expect(l.startStop).toBe('on');
  });

  it('shows nothing playing while stopped, and blinks Start while Sync Start waits', () => {
    expect(lightsFor(stopped).mainA).toBe('off');
    expect(lightsFor(stopped).startStop).toBe('off');
    const armed = lightsFor({ ...stopped, syncStart: true });
    expect(armed.startStop).toBe('blink');
    expect(armed.syncStart).toBe('on');
  });

  it('follows on/off states, including the app\'s own', () => {
    const l = lightsFor(playing({ accompaniment: false, fading: 'out', harmony: { on: true } }), { record: true });
    expect(l.acmp).toBe('off');
    expect(l.fade).toBe('on');
    expect(l.harmony).toBe('on');
    expect(l.record).toBe('on');
    expect(l.stageView).toBe('off');
    expect(l.nextMain).toBe('off'); // a one-press action has no state
  });

  it('counts Intro 2 and Ending 3 as Intro and Ending', () => {
    const l = lightsFor(playing({ section: 'intro2', queue: ['ending3'] }));
    expect(l.intro).toBe('on');
    expect(l.ending).toBe('blink');
  });
});

describe('light messages', () => {
  it('lights pads with their note and buttons with their CC, only on the controller device', () => {
    expect(lightMessage({ kind: 'note', channel: 9, number: 36, device: 'controller' }, true)).toEqual([0x99, 36, 127]);
    expect(lightMessage({ kind: 'cc', channel: 0, number: 20, device: 'controller' }, false)).toEqual([0xb0, 20, 0]);
    expect(lightMessage({ kind: 'pc', channel: 0, number: 3, device: 'controller' }, true)).toBeNull();
    expect(lightMessage({ kind: 'cc', channel: 0, number: 67 }, true)).toBeNull(); // the keyboard's soft pedal
  });

  it('sends only changes, blinks, and darkens a cleared control', () => {
    const map: ControlMap = {
      mainA: { kind: 'note', channel: 0, number: 36, device: 'controller' },
      mainB: { kind: 'note', channel: 0, number: 37, device: 'controller' },
    };
    const s = new LightSender();
    const l = lightsFor(playing({ section: 'mainA', queue: ['mainB'] }));
    expect(s.update(map, l, true)).toEqual([[0x90, 36, 127], [0x90, 37, 127]]);
    expect(s.update(map, l, true)).toEqual([]);
    expect(s.update(map, l, false)).toEqual([[0x90, 37, 0]]);
    expect(s.update({ mainB: map.mainB }, l, false)).toEqual([[0x90, 36, 0]]);
    expect(s.update(map, lightsFor(playing({ section: 'mainB' })), true)).toEqual([[0x90, 36, 0], [0x90, 37, 127]]);
    expect(s.allOff()).toEqual([[0x90, 37, 0]]);
  });
});
