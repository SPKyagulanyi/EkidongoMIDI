/**
 * The engine's mixer: part volumes and mixes, the style volume, your voices' mixes, section levels and
 * the whole-keyboard settings. Each change returns the MIDI that makes it heard.
 */
import type { VoiceSlot } from './engine-types.ts';
import {
  chorusTypeSysex, clamp7, DEFAULT_MASTER, DEFAULT_SECTION_LEVELS, DEFAULT_VOICE_MIX, masterVolumeSysex, MIX_CC, NEUTRAL_TONE,
  reverbTypeSysex, type ChannelMix, type MasterSettings, type MixControl, type SectionGroup,
} from './mix.ts';
import type { MidiEvent, StylePlayer } from './player.ts';

/** Only known mix controls, as 0-127 numbers. */
export const cleanMix = (mix: Partial<ChannelMix>): Partial<ChannelMix> =>
  Object.fromEntries(Object.entries(mix).filter(([k, v]) => k in MIX_CC && typeof v === 'number').map(([k, v]) => [k, clamp7(v)]));

export const mixEvents = (ch: number, mix: Partial<ChannelMix>, t: number): MidiEvent[] =>
  (Object.entries(mix) as [MixControl, number][]).map(([k, v]) => ({ t, data: [0xb0 | ch, MIX_CC[k], clamp7(v)] }));

export class MixState {
  partVolumes = new Map<string, number>();
  partMix = new Map<string, Partial<ChannelMix>>();
  voiceMix: Record<VoiceSlot, ChannelMix> = { right: { ...DEFAULT_VOICE_MIX }, layer: { ...DEFAULT_VOICE_MIX }, left: { ...DEFAULT_VOICE_MIX } };
  sectionLevels: Record<SectionGroup, number> = { ...DEFAULT_SECTION_LEVELS };
  master: MasterSettings = { ...DEFAULT_MASTER };
  styleDb = 0;

  /** A new style starts with its own part settings and volume (the app sets the volume again after loading). */
  resetForStyle(): void {
    this.partVolumes = new Map();
    this.partMix = new Map();
    this.styleDb = 0;
  }

  mixOf(player: StylePlayer, partId: string): ChannelMix {
    const p = player.style.parts.find((x) => x.id === partId);
    return { pan: p?.pan ?? 64, reverb: p?.reverb ?? 40, chorus: p?.chorus ?? 0, ...NEUTRAL_TONE, ...this.partMix.get(partId) };
  }

  /**
   * The style volume for one part: its volume (CC7) scaled by the gain, and beyond 127 the rest as a
   * velocity boost. GM keyboards follow dB = 40 log10(value / 127) for both, so the gain splits cleanly.
   */
  private styleGain(base: number): { cc: number; vel: number } {
    const want = base * 10 ** (this.styleDb / 40);
    return want <= 127 ? { cc: clamp7(want), vel: 1 } : { cc: 127, vel: want / 127 };
  }

  /** Every part's volume with the style volume applied (and its velocity boost set in the player). */
  styleVolumeEvents(player: StylePlayer, t: number): MidiEvent[] {
    return player.style.parts.map((p) => {
      const g = this.styleGain(this.partVolumes.get(p.id) ?? p.volume);
      player.setVelocityGain(p.id, g.vel);
      return { t, data: [0xb0 | (p.channel - 1), 7, g.cc] };
    });
  }

  /** The stored part mixes, sent again. */
  partMixEvents(player: StylePlayer, t: number): MidiEvent[] {
    return player.style.parts.flatMap((p) => {
      const mix = this.partMix.get(p.id);
      return mix ? mixEvents(p.channel - 1, mix, t) : [];
    });
  }

  masterEvents(t: number, m: Partial<MasterSettings> = this.master): MidiEvent[] {
    const out: MidiEvent[] = [];
    if (m.volume !== undefined) out.push({ t, data: masterVolumeSysex(m.volume) });
    if (m.reverbType != null) out.push(...reverbTypeSysex(m.reverbType).map((data) => ({ t, data })));
    if (m.chorusType != null) out.push(...chorusTypeSysex(m.chorusType).map((data) => ({ t, data })));
    return out;
  }

  setPartVolume(player: StylePlayer, partId: string, volume: number, t: number): MidiEvent[] {
    const part = player.style.parts.find((x) => x.id === partId);
    if (!part) return [];
    const v = Math.max(0, Math.min(127, Math.round(volume)));
    this.partVolumes.set(part.id, v);
    const g = this.styleGain(v);
    player.setVelocityGain(part.id, g.vel);
    return [{ t, data: [0xb0 | (part.channel - 1), 7, g.cc] }];
  }

  setPartMix(player: StylePlayer, partId: string, mix: Partial<ChannelMix>, t: number): MidiEvent[] {
    const part = player.style.parts.find((x) => x.id === partId);
    if (!part) return [];
    const clean = cleanMix(mix);
    this.partMix.set(part.id, { ...this.partMix.get(part.id), ...clean });
    return mixEvents(part.channel - 1, clean, t);
  }

  setStyleVolume(player: StylePlayer, db: number, t: number): MidiEvent[] {
    const d = Math.max(-24, Math.min(12, Math.round(db * 2) / 2));
    if (d === this.styleDb) return [];
    this.styleDb = d;
    return this.styleVolumeEvents(player, t);
  }

  setSectionLevel(player: StylePlayer, group: SectionGroup, level: number): void {
    this.sectionLevels = { ...this.sectionLevels, [group]: clamp7(level) };
    player.setSectionLevel(group, this.sectionLevels[group]);
  }

  setMaster(cmd: { volume?: number; reverbType?: number | null; chorusType?: number | null }, t: number): MidiEvent[] {
    const change: Partial<MasterSettings> = {};
    if (cmd.volume !== undefined) change.volume = clamp7(cmd.volume);
    if (cmd.reverbType !== undefined) change.reverbType = cmd.reverbType;
    if (cmd.chorusType !== undefined) change.chorusType = cmd.chorusType;
    this.master = { ...this.master, ...change };
    return this.masterEvents(t, change);
  }

  /** Merge into a voice's mix; returns only the cleaned change. */
  setVoiceMix(slot: VoiceSlot, mix: Partial<ChannelMix>): Partial<ChannelMix> {
    const clean = cleanMix(mix);
    this.voiceMix = { ...this.voiceMix, [slot]: { ...this.voiceMix[slot], ...clean } };
    return clean;
  }
}
