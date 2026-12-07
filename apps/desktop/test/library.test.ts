import { describe, expect, it } from 'vitest';
import { ArrangerEngine, compileGridStyle } from '@ekidongo/engine';
import { capture, emptyLibrary, exportSetups, importSetups, loadLibrary, moveEntry, recallPlan, saveLibrary, step, type Library, type Registration } from '../src/library.ts';

const style = compileGridStyle({
  name: 'Lib Test',
  tempo: 100,
  tracks: { bass: { type: 'bass', channel: 2, program: 33 } },
  sections: { main_a: { drums: { kick: 'X...............' }, bass: '1---------------' }, main_b: { bass: '1-------5-------' } },
});

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('registrations', () => {
  it('never switches Sync Start on when recalled', () => {
    const e = new ArrangerEngine(style, { syncStart: true });
    const reg = capture('Saved with Sync Start on', e.status(0), 54);
    expect(reg.syncStart).toBe(true);
    const fresh = new ArrangerEngine(style, { syncStart: false });
    for (const c of recallPlan(reg, fresh.status(0), false).commands) fresh.command(c, 0);
    expect(fresh.settings.syncStart).toBe(false);
  });

  it('recalls ACMP, and leaves it alone for registrations saved before ACMP existed', () => {
    const e = new ArrangerEngine(style, { accompaniment: true });
    const reg = capture('Full band', e.status(0), 54);
    const fresh = new ArrangerEngine(style, { accompaniment: false });
    for (const c of recallPlan(reg, fresh.status(0), false).commands) fresh.command(c, 0);
    expect(fresh.settings.accompaniment).toBe(true);
    const old = { ...reg };
    delete old.accompaniment;
    const other = new ArrangerEngine(style, { accompaniment: false });
    for (const c of recallPlan(old, other.status(0), false).commands) other.command(c, 0);
    expect(other.settings.accompaniment).toBe(false);
  });

  it('captures and recalls a full setup', () => {
    const e = new ArrangerEngine(style);
    e.command({ type: 'tempo', bpm: 132 }, 0);
    e.command({ type: 'main', id: 'mainB' }, 0);
    e.command({ type: 'voice', slot: 'right', program: 65 }, 0);
    e.command({ type: 'partVolume', part: 'bass', volume: 70 }, 0);
    e.command({ type: 'mute', part: 'drums', muted: true }, 0);
    const reg = capture('Praise 2', e.status(0), 54);
    expect(reg).toMatchObject({ name: 'Praise 2', tempo: 132, main: 'mainB', partVolumes: { bass: 70 }, muted: ['drums'] });
    expect(reg.voices.right.program).toBe(65);

    const fresh = new ArrangerEngine(style);
    const plan = recallPlan(reg, fresh.status(0), false);
    expect(plan.styleId).toBeUndefined(); // same style: no reload
    for (const c of plan.commands) fresh.command(c, 0);
    expect(capture('Praise 2', fresh.status(0), 54)).toEqual(reg);
  });

  it('with Freeze, changes voices but leaves style, tempo, section and mixer alone', () => {
    const reg = capture('X', new ArrangerEngine(style).status(0), 54);
    const plan = recallPlan({ ...reg, styleId: 'other', tempo: 60 }, new ArrangerEngine(style).status(0), true);
    expect(plan.styleId).toBeUndefined();
    expect(plan.commands.map((c) => c.type)).toEqual(['voice', 'voice', 'voice', 'config', 'harmony']);
  });

  it('asks for a style change when the registration uses another style', () => {
    const reg = capture('X', new ArrangerEngine(style).status(0), 54);
    expect(recallPlan({ ...reg, styleId: 'afrobeat-live' }, new ArrangerEngine(style).status(0), false).styleId).toBe('afrobeat-live');
  });
});

describe('library storage and set lists', () => {
  it('round-trips through storage and survives garbage', () => {
    const s = memoryStorage();
    const lib = emptyLibrary();
    lib.setlists.push({ id: 'a', name: 'Sunday', entries: [] });
    saveLibrary(lib, s);
    expect(loadLibrary(s)).toEqual(lib);
    s.setItem('ekidongo.library', '{not json');
    expect(loadLibrary(s)).toEqual(emptyLibrary());
  });

  it('steps through the active set list and stops at the ends', () => {
    const reg = capture('X', new ArrangerEngine(style).status(0), 54);
    const lib: Library = { ...emptyLibrary(), activeSetlist: 'a', setlists: [{ id: 'a', name: 'Sunday', entries: [{ title: '1', reg }, { title: '2', reg }] }] };
    expect(step(lib, 1)?.title).toBe('2');
    expect(step(lib, 1)).toBeNull();
    expect(step(lib, -1)?.title).toBe('1');
    expect(step(lib, -1)).toBeNull();
  });

  it('exports and imports setups: buttons replaced, lists added or updated', () => {
    const reg = capture('Song', new ArrangerEngine(style).status(0), 54);
    const src = emptyLibrary();
    src.bank[2] = reg;
    src.setlists.push({ id: 'sun', name: 'Sunday', entries: [{ title: 'Song', reg }] });
    const text = exportSetups(src, new Date('2026-11-26T00:00:00Z'));

    const dest = emptyLibrary();
    dest.bank[0] = reg;
    dest.setlists.push({ id: 'old', name: 'Rehearsal', entries: [] }, { id: 'sun', name: 'Sunday (old)', entries: [] });
    expect(importSetups(dest, text)).toEqual({ buttons: 1, lists: 1 });
    expect(dest.bank[0]).toBeNull();
    expect(dest.bank[2]?.name).toBe('Song');
    expect(dest.setlists.map((l) => l.name)).toEqual(['Rehearsal', 'Sunday']);
  });

  it('rejects files that are not setup files, without changing anything', () => {
    const dest = emptyLibrary();
    expect(() => importSetups(dest, '{nope')).toThrow(/not valid JSON/);
    expect(() => importSetups(dest, '{"format":"other"}')).toThrow(/not an EkidongoMIDI setup file/);
    expect(dest).toEqual(emptyLibrary());
  });

  it('reorders entries', () => {
    const reg = capture('X', new ArrangerEngine(style).status(0), 54);
    const list = { id: 'a', name: 'S', entries: ['a', 'b', 'c'].map((title) => ({ title, reg })) };
    moveEntry(list, 2, 0);
    expect(list.entries.map((e) => e.title)).toEqual(['c', 'a', 'b']);
    moveEntry(list, 0, -1);
    expect(list.entries.map((e) => e.title)).toEqual(['c', 'a', 'b']);
  });
});

describe('registrations remember the full mixer', () => {
  it('round-trips pan, effects, tone, voice mix, section levels and effect types', () => {
    const e = new ArrangerEngine(style);
    e.command({ type: 'partMix', part: 'bass', mix: { pan: 20, brightness: 90, release: 30 } }, 0);
    e.command({ type: 'voice', slot: 'layer', mix: { chorus: 70 } }, 0);
    e.command({ type: 'sectionLevel', group: 'fill', level: 115 }, 0);
    e.command({ type: 'master', reverbType: 4, chorusType: 1 }, 0);
    const reg = capture('Full', e.status(0), 54);
    expect(reg.partMix?.bass).toMatchObject({ pan: 20, brightness: 90, release: 30 });
    expect(reg).toMatchObject({ sectionLevels: { fill: 115 }, reverbType: 4, chorusType: 1 });

    const fresh = new ArrangerEngine(style);
    for (const c of recallPlan(reg, fresh.status(0), false).commands) fresh.command(c, 0);
    expect(capture('Full', fresh.status(0), 54)).toEqual(reg);
  });

  it('still recalls registrations saved before the mixer fields existed', () => {
    const old: Registration = capture('Old', new ArrangerEngine(style).status(0), 54);
    for (const k of ['partMix', 'voiceMix', 'sectionLevels', 'reverbType', 'chorusType'] as const) delete old[k];
    const plan = recallPlan(old, new ArrangerEngine(style).status(0), false);
    expect(plan.commands.some((c) => c.type === 'partMix' || c.type === 'sectionLevel' || c.type === 'master')).toBe(false);
  });

  it('with Freeze, keeps voice mix with the voices but leaves effect types and section levels alone', () => {
    const e = new ArrangerEngine(style);
    e.command({ type: 'master', reverbType: 2 }, 0);
    const plan = recallPlan(capture('F', e.status(0), 54), new ArrangerEngine(style).status(0), true);
    expect(plan.commands.map((c) => c.type)).toEqual(['voice', 'voice', 'voice', 'config', 'harmony']);
    expect(plan.commands[0]).toHaveProperty('mix');
  });
});

describe('song sheets in set lists', () => {
  it('keeps a good sheet and drops damaged fields on import', async () => {
    const { cleanSheet } = await import('../src/library.ts');
    const reg = { styleId: 'x', tempo: 90, voices: {} } as unknown as Registration;
    expect(cleanSheet({ title: 'A', reg, sheet: '[G]Hi', transpose: 2 })).toEqual({ title: 'A', reg, sheet: '[G]Hi', transpose: 2 });
    expect(cleanSheet({ title: 'A', reg, sheet: 42 as unknown as string, transpose: 30 })).toEqual({ title: 'A', reg });
    expect(cleanSheet({ title: 'A', reg, sheet: '   ', transpose: 0 })).toEqual({ title: 'A', reg });
  });
});

describe('harmony in registrations', () => {
  it('is captured, and recalled even with Freeze on; older registrations leave it alone', () => {
    const e = new ArrangerEngine(style);
    e.command({ type: 'harmony', harmony: { on: true, type: 'trio', level: 60 } }, 0);
    const reg = capture('H', e.status(0), 54);
    expect(reg.harmony).toEqual({ on: true, type: 'trio', level: 60 });
    const plan = recallPlan(reg, e.status(0), true);
    expect(plan.commands).toContainEqual({ type: 'harmony', harmony: { on: true, type: 'trio', level: 60 } });
    const old: Registration = { ...reg };
    delete old.harmony;
    expect(recallPlan(old, e.status(0), false).commands.some((c) => c.type === 'harmony')).toBe(false);
    expect(recallPlan({ ...reg, harmony: { on: true, type: 'nonsense' as never, level: 60 } }, e.status(0), false).commands.some((c) => c.type === 'harmony')).toBe(false);
  });
});
