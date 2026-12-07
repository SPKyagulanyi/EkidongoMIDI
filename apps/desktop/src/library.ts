/**
 * Registrations (saved setups, one press to recall) and set lists, stored on this computer.
 * Pure logic + storage; the screens live in registrations/ and setlists/. Modelled on Genos Registration Memory + Freeze,
 * and on Pa5X / MainStage set lists (see the benchmark doc).
 */
import { DEFAULT_HARMONY, isHarmonyType } from '@ekidongo/engine';
import type { ChannelMix, ChordMode, EngineCommand, EngineStatus, HarmonySettings, MainId, SectionGroup, VoiceSetting, VoiceSlot } from '@ekidongo/engine';

export interface Registration {
  name: string;
  styleId: string;
  tempo: number;
  main: MainId;
  voices: Record<VoiceSlot, VoiceSetting>;
  layerOn: boolean;
  splitPoint: number;
  chordMode: ChordMode;
  syncStart: boolean;
  syncStop: boolean;
  muted: string[];
  partVolumes: Record<string, number>;
  // Added in 0.2 (optional, so setups saved by older versions still load):
  /** Pan, effect sends, tone and envelope per style part. */
  partMix?: Record<string, ChannelMix>;
  voiceMix?: Record<VoiceSlot, ChannelMix>;
  sectionLevels?: Record<SectionGroup, number>;
  reverbType?: number | null;
  chorusType?: number | null;
  /** ACMP on or off (added later; older registrations leave it as it is). */
  accompaniment?: boolean;
  /** Right-hand harmony (added later; older registrations leave it as it is). */
  harmony?: HarmonySettings;
}

export interface SetlistEntry {
  title: string;
  reg: Registration;
  /** Lyrics and chords in ChordPro (added later; optional, so older setups still load). */
  sheet?: string;
  /** Semitones the sheet's chords are shown moved by (-11 to 11). */
  transpose?: number;
}

/** Longest sheet kept (a long hymn is a few kB). */
export const MAX_SHEET_CHARS = 100_000;

/** A song's sheet fields as they may be stored: anything damaged is dropped, never kept. */
export function cleanSheet(e: SetlistEntry): SetlistEntry {
  const out: SetlistEntry = { title: e.title, reg: e.reg };
  if (typeof e.sheet === 'string' && e.sheet.trim() && e.sheet.length <= MAX_SHEET_CHARS) out.sheet = e.sheet;
  if (Number.isInteger(e.transpose) && e.transpose !== 0 && Math.abs(e.transpose!) <= 11) out.transpose = e.transpose;
  return out;
}

export interface Setlist {
  id: string;
  name: string;
  entries: SetlistEntry[];
}

export interface Library {
  version: 1;
  /** Bank of 8 registration buttons on the performance screen. */
  bank: (Registration | null)[];
  setlists: Setlist[];
  activeSetlist: string | null;
  position: number;
}

export const BANK_SIZE = 8;
const KEY = 'ekidongo.library';

export function emptyLibrary(): Library {
  return { version: 1, bank: Array.from({ length: BANK_SIZE }, () => null), setlists: [], activeSetlist: null, position: 0 };
}

export function loadLibrary(storage: Pick<Storage, 'getItem'> = localStorage): Library {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? 'null') as Partial<Library> | null;
    if (!raw || raw.version !== 1) return emptyLibrary();
    const bank = Array.from({ length: BANK_SIZE }, (_, i) => raw.bank?.[i] ?? null);
    return { version: 1, bank, setlists: raw.setlists ?? [], activeSetlist: raw.activeSetlist ?? null, position: raw.position ?? 0 };
  } catch {
    return emptyLibrary();
  }
}

/** File format for exported setups (registrations + set lists). */
export interface SetupFile {
  format: 'ekidongo-setups';
  version: 1;
  exportedAt: string;
  bank: (Registration | null)[];
  setlists: Setlist[];
}

export function exportSetups(lib: Library, now = new Date()): string {
  const file: SetupFile = { format: 'ekidongo-setups', version: 1, exportedAt: now.toISOString(), bank: lib.bank, setlists: lib.setlists };
  return JSON.stringify(file, null, 2);
}

const isRegistration = (r: unknown): r is Registration =>
  typeof r === 'object' && r !== null && typeof (r as Registration).styleId === 'string' &&
  typeof (r as Registration).tempo === 'number' && typeof (r as Registration).voices === 'object';

/**
 * Import a setup file: registration buttons are replaced, set lists are added (a list with the same
 * id replaces the old one). Throws a readable error for anything that isn't a valid setup file.
 */
export function importSetups(lib: Library, text: string): { buttons: number; lists: number } {
  let data: Partial<SetupFile>;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a setup file (it is not valid JSON).');
  }
  if (data.format !== 'ekidongo-setups' || data.version !== 1) throw new Error('This file is not an EkidongoMIDI setup file.');
  const bank = Array.from({ length: BANK_SIZE }, (_, i) => {
    const r = data.bank?.[i];
    return isRegistration(r) ? r : null;
  });
  const lists = (data.setlists ?? []).filter(
    (l): l is Setlist => typeof l?.id === 'string' && typeof l.name === 'string' && Array.isArray(l.entries) && l.entries.every((e) => isRegistration(e?.reg)),
  );
  lib.bank = bank;
  for (const l of lists) l.entries = l.entries.map(cleanSheet);
  for (const l of lists) {
    const i = lib.setlists.findIndex((x) => x.id === l.id);
    if (i >= 0) lib.setlists[i] = l;
    else lib.setlists.push(l);
  }
  return { buttons: bank.filter(Boolean).length, lists: lists.length };
}

export function saveLibrary(lib: Library, storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(KEY, JSON.stringify(lib));
}

/** Snapshot of everything a registration remembers. */
export function capture(name: string, s: EngineStatus, splitPoint: number): Registration {
  return {
    name,
    styleId: s.styleId,
    tempo: Math.round(s.tempo),
    main: s.lastMain as MainId,
    voices: structuredClone(s.voices),
    layerOn: s.layerOn,
    splitPoint,
    chordMode: s.chordMode,
    syncStart: s.syncStart,
    syncStop: s.syncStop,
    muted: [...s.muted],
    partVolumes: Object.fromEntries(s.parts.map((p) => [p.id, p.volume])),
    partMix: Object.fromEntries(s.parts.map((p) => [p.id, { ...p.mix }])),
    voiceMix: structuredClone(s.voiceMix),
    sectionLevels: { ...s.sectionLevels },
    reverbType: s.master.reverbType,
    chorusType: s.master.chorusType,
    accompaniment: s.accompaniment,
    harmony: { ...s.harmony },
  };
}

export interface RecallPlan {
  /** Style to load first (undefined: keep the current one). */
  styleId?: string;
  /** Commands to send after the style is loaded. */
  commands: EngineCommand[];
}

/**
 * What recalling a registration does. With Freeze on, the accompaniment (style, tempo, section,
 * mixer) is left alone and only voices and playing settings change - so a song can change sounds
 * without disturbing the band.
 */
export function recallPlan(reg: Registration, current: EngineStatus, freeze: boolean): RecallPlan {
  const commands: EngineCommand[] = [];
  for (const slot of ['right', 'layer', 'left'] as const) {
    commands.push({ type: 'voice', slot, program: reg.voices[slot].program, volume: reg.voices[slot].volume, ...(reg.voiceMix && { mix: reg.voiceMix[slot] }) });
  }
  // Sync Start is never recalled: the player turns it on when they want it, so a song never starts the
  // band by surprise (registrations saved while it was on would otherwise switch it back on).
  commands.push({
    type: 'config',
    config: { layerOn: reg.layerOn, splitPoint: reg.splitPoint, chordMode: reg.chordMode, syncStop: reg.syncStop },
  });
  // Harmony belongs with the voices, so Freeze (which keeps the accompaniment) still recalls it.
  if (reg.harmony && isHarmonyType(reg.harmony.type)) {
    const level = Number.isFinite(reg.harmony.level) ? reg.harmony.level : DEFAULT_HARMONY.level;
    commands.push({ type: 'harmony', harmony: { on: reg.harmony.on === true, type: reg.harmony.type, level } });
  }
  if (freeze) return { commands };
  if (reg.accompaniment !== undefined) commands.push({ type: 'config', config: { accompaniment: reg.accompaniment } });

  const styleId = reg.styleId !== current.styleId ? reg.styleId : undefined;
  commands.push({ type: 'tempo', bpm: reg.tempo }, { type: 'main', id: reg.main });
  for (const [part, volume] of Object.entries(reg.partVolumes)) commands.push({ type: 'partVolume', part, volume });
  const partIds = styleId ? Object.keys(reg.partVolumes) : current.parts.map((p) => p.id);
  for (const part of partIds) commands.push({ type: 'mute', part, muted: reg.muted.includes(part) });
  for (const [part, mix] of Object.entries(reg.partMix ?? {})) commands.push({ type: 'partMix', part, mix });
  for (const [group, level] of Object.entries(reg.sectionLevels ?? {})) commands.push({ type: 'sectionLevel', group: group as SectionGroup, level });
  if (reg.reverbType !== undefined || reg.chorusType !== undefined) {
    commands.push({ type: 'master', ...(reg.reverbType !== undefined && { reverbType: reg.reverbType }), ...(reg.chorusType !== undefined && { chorusType: reg.chorusType }) });
  }
  return { styleId, commands };
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function activeSetlist(lib: Library): Setlist | null {
  return lib.setlists.find((s) => s.id === lib.activeSetlist) ?? null;
}

/** Move within the active set list; returns the entry to recall, or null at either end. */
export function step(lib: Library, delta: number): SetlistEntry | null {
  const list = activeSetlist(lib);
  if (!list || list.entries.length === 0) return null;
  const next = lib.position + delta;
  if (next < 0 || next >= list.entries.length) return null;
  lib.position = next;
  return list.entries[next] ?? null;
}

export function moveEntry(list: Setlist, from: number, to: number): void {
  if (to < 0 || to >= list.entries.length) return;
  const [e] = list.entries.splice(from, 1);
  if (e) list.entries.splice(to, 0, e);
}
