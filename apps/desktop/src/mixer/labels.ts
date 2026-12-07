/** Mixer labels, value formats and the channel kinds (style parts and your voices). */
import type { MixControl, SectionGroup, VoiceSlot } from '@ekidongo/engine';

export const EQ_LABELS = { low: 'Low', mid: 'Mid', high: 'High' } as const;
export const EQ_DB = 12;
/** Knob value (0-127, 64 = flat) to dB in half-dB steps, and back. */
export const knobToDb = (v: number) => Math.round(((v - 64) / 63.5) * EQ_DB * 2) / 2;
export const dbToKnob = (db: number) => clamp(64 + (db / EQ_DB) * 63.5);
/** Short enough to sit inside a knob; the heading says dB. */
export const fmtDb = (db: number) => (db === 0 ? '0' : `${db > 0 ? '+' : MINUS}${Math.abs(db)}`);

export type Channel =
  | { kind: 'part'; id: string }
  | { kind: 'voice'; id: VoiceSlot };

export const PAGES = [
  { id: 'mix', name: 'Mix', controls: ['pan', 'reverb', 'chorus'] },
  { id: 'tone', name: 'Tone', controls: ['brightness', 'resonance'] },
  { id: 'envelope', name: 'Envelope', controls: ['attack', 'decay', 'release'] },
] as const satisfies readonly { id: string; name: string; controls: readonly MixControl[] }[];

export const CONTROL: Record<MixControl, { label: string; bipolar: boolean }> = {
  pan: { label: 'Pan', bipolar: true },
  reverb: { label: 'Reverb', bipolar: false },
  chorus: { label: 'Chorus', bipolar: false },
  brightness: { label: 'Brightness', bipolar: true },
  resonance: { label: 'Resonance', bipolar: true },
  attack: { label: 'Attack', bipolar: true },
  decay: { label: 'Decay', bipolar: true },
  release: { label: 'Release', bipolar: true },
};

export const VOICE_NAMES: Record<VoiceSlot, string> = { right: 'Right hand', layer: 'Layer', left: 'Left hand' };
export const SECTION_LABELS: Record<SectionGroup, string> = { intro: 'Intro', main: 'Main', fill: 'Fill', break: 'Break', ending: 'Ending' };

export const MINUS = '−';
export const fmtPan = (v: number) => (v === 64 ? 'C' : v < 64 ? `L${64 - v}` : `R${v - 64}`);
export const fmtSigned = (v: number) => (v === 64 ? '0' : v < 64 ? `${MINUS}${64 - v}` : `+${v - 64}`);
export const fmtPlain = (v: number) => String(v);
export const fmtControl = (k: MixControl, v: number) => (k === 'pan' ? fmtPan(v) : CONTROL[k].bipolar ? fmtSigned(v) : fmtPlain(v));
export const clamp = (v: number, lo = 0, hi = 127) => Math.max(lo, Math.min(hi, Math.round(v)));
