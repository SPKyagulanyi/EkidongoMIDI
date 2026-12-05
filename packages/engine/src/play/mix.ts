/**
 * Mixer vocabulary shared by the engine and the screens: per-channel controls (all standard GM2 / GS
 * controllers, so any General MIDI keyboard follows them), section levels, and the whole-keyboard
 * settings (master volume, reverb and chorus type) sent as SysEx.
 */
import type { SectionId } from '../style/schema.ts';

/** Per-channel controls, each 0-127. Tone and envelope controls sound unchanged at 64. */
export interface ChannelMix {
  pan: number;
  reverb: number;
  chorus: number;
  brightness: number;
  resonance: number;
  attack: number;
  decay: number;
  release: number;
}
export type MixControl = keyof ChannelMix;

/** The controller number that carries each control (GM2 sound controllers 71-75, effect sends 91/93). */
export const MIX_CC: Record<MixControl, number> = {
  pan: 10, reverb: 91, chorus: 93, brightness: 74, resonance: 71, attack: 73, decay: 75, release: 72,
};

/** Your own voices start centred, with a little reverb and every tone control at "as the sound is". */
export const DEFAULT_VOICE_MIX: ChannelMix = {
  pan: 64, reverb: 40, chorus: 0, brightness: 64, resonance: 64, attack: 64, decay: 64, release: 64,
};

/** Tone and envelope controls at their neutral value, for a style part's starting point. */
export const NEUTRAL_TONE = { brightness: 64, resonance: 64, attack: 64, decay: 64, release: 64 } as const;

export const clamp7 = (v: number): number => Math.max(0, Math.min(127, Math.round(v)));

/** Section groups that each get one level, as on Yamaha arrangers. */
export type SectionGroup = 'intro' | 'main' | 'fill' | 'break' | 'ending';
export const SECTION_GROUPS: readonly SectionGroup[] = ['intro', 'main', 'fill', 'break', 'ending'];
/** 100 plays phrases as written; the level scales note velocity (0-127, so up to +27%). */
export const UNITY_LEVEL = 100;
export const DEFAULT_SECTION_LEVELS: Record<SectionGroup, number> = { intro: 100, main: 100, fill: 100, break: 100, ending: 100 };

export function sectionGroup(id: SectionId | string): SectionGroup {
  if (id.startsWith('intro')) return 'intro';
  if (id.startsWith('fill')) return 'fill';
  if (id.startsWith('ending')) return 'ending';
  if (id === 'break') return 'break';
  return 'main';
}

/**
 * Reverb types. Each is sent as GM2 (Global Parameter Control) and as Roland GS, so both kinds of
 * keyboard follow; the two numbering schemes agree except for Plate.
 */
export const REVERB_TYPES = [
  { name: 'Small room', gm2: 0, gs: 0 },
  { name: 'Room', gm2: 1, gs: 1 },
  { name: 'Large room', gm2: 2, gs: 2 },
  { name: 'Hall', gm2: 3, gs: 3 },
  { name: 'Large hall', gm2: 4, gs: 4 },
  { name: 'Plate', gm2: 8, gs: 5 },
] as const;

export const CHORUS_TYPES = [
  { name: 'Chorus 1', gm2: 0, gs: 0 },
  { name: 'Chorus 2', gm2: 1, gs: 1 },
  { name: 'Chorus 3', gm2: 2, gs: 2 },
  { name: 'Chorus 4', gm2: 3, gs: 3 },
  { name: 'Feedback chorus', gm2: 4, gs: 4 },
  { name: 'Flanger', gm2: 5, gs: 5 },
] as const;

/** Whole-keyboard settings. A null effect type leaves the keyboard's own choice alone. */
export interface MasterSettings {
  volume: number;
  reverbType: number | null;
  chorusType: number | null;
}
export const DEFAULT_MASTER: MasterSettings = { volume: 127, reverbType: null, chorusType: null };

/** Universal Real Time SysEx Master Volume (GM / GM2). */
export function masterVolumeSysex(volume: number): number[] {
  return [0xf0, 0x7f, 0x7f, 0x04, 0x01, 0x00, clamp7(volume), 0xf7];
}

/** Roland GS data set (DT1) with its checksum. */
export function gsDataSet(address: readonly number[], data: readonly number[]): number[] {
  const sum = [...address, ...data].reduce((a, b) => a + b, 0);
  return [0xf0, 0x41, 0x10, 0x42, 0x12, ...address, ...data, (128 - (sum % 128)) % 128, 0xf7];
}

/**
 * GM2 Global Parameter Control: F0 7F 7F 04 05, slot-path length 1, parameter width 1, value width 1,
 * slot path 01 01 (reverb) or 01 02 (chorus), then parameter 0 (type) and its value.
 */
function gm2Type(slot: 1 | 2, value: number): number[] {
  return [0xf0, 0x7f, 0x7f, 0x04, 0x05, 0x01, 0x01, 0x01, 0x01, slot, 0x00, value, 0xf7];
}

export function reverbTypeSysex(index: number): number[][] {
  const t = REVERB_TYPES[index];
  return t ? [gm2Type(1, t.gm2), gsDataSet([0x40, 0x01, 0x30], [t.gs])] : [];
}

export function chorusTypeSysex(index: number): number[][] {
  const t = CHORUS_TYPES[index];
  return t ? [gm2Type(2, t.gm2), gsDataSet([0x40, 0x01, 0x38], [t.gs])] : [];
}
