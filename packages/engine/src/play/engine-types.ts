/** The arranger engine's public shapes: its settings, the commands it takes and what it reports. */
import type { ChordMode } from '../chordModes.ts';
import type { Chord } from '../chords.ts';
import type { MainId } from './arrangement.ts';
import type { HarmonySettings } from './harmony.ts';
import type { ChannelMix, MasterSettings, SectionGroup } from './mix.ts';
import type { SectionId } from '../style/schema.ts';
import type { SongChart } from '../song/chart.ts';
import type { SongProgress } from './song-driver.ts';

export type VoiceSlot = 'right' | 'layer' | 'left';
export interface VoiceSetting {
  program: number; // GM program 0-127
  volume: number; // 0-127
}

export interface EngineConfig {
  /** Keys below this note are the chord (left-hand) zone. */
  splitPoint: number;
  splitEnabled: boolean;
  /** Player channels (1-16). */
  rightChannel: number;
  layerChannel: number;
  leftChannel: number;
  layerOn: boolean;
  leftVoiceOn: boolean;
  voices: Record<VoiceSlot, VoiceSetting>;
  chordMode: ChordMode;
  syncStart: boolean;
  /** Stop the band when every left-hand key is released (and restart on the next chord). */
  syncStop: boolean;
  /**
   * Hold (chord memory): the band keeps playing the last chord after the left hand lets go. Off: bass
   * and chord parts rest until the next chord, while the drums keep going.
   */
  chordMemory: boolean;
  /**
   * ACMP: the full accompaniment. Off: only the drums and bass play (chord, pad and phrase parts
   * rest), as on a Yamaha keyboard with ACMP off.
   */
  accompaniment: boolean;
  /** Manual Bass: the style's bass rests and the lowest left-hand key plays the bass line, on its sound. */
  manualBass: boolean;
  /** Length of Fade In / Fade Out. */
  fadeMs: number;
  /** Set false when the platform passes the right hand through itself (desktop does, in Rust). */
  thruInEngine: boolean;
  lookaheadMs: number;
  /** Wait this long after a left-hand key so a rolled chord is read as one chord. */
  chordGatherMs: number;
  /** Right-hand harmony at start (change it later with the 'harmony' command). */
  harmony?: Partial<HarmonySettings>;
}

export const DEFAULT_CONFIG: EngineConfig = {
  splitPoint: 54,
  splitEnabled: true,
  rightChannel: 1,
  layerChannel: 2,
  leftChannel: 3,
  layerOn: false,
  leftVoiceOn: false,
  voices: {
    right: { program: 0, volume: 110 },
    layer: { program: 48, volume: 80 },
    left: { program: 0, volume: 90 },
  },
  chordMode: 'fingered',
  syncStart: true,
  syncStop: false,
  chordMemory: true,
  accompaniment: true,
  manualBass: false,
  fadeMs: 4000,
  thruInEngine: true,
  lookaheadMs: 40,
  chordGatherMs: 20,
};

export type EngineCommand =
  /** Start now, or at a future time `at` (tap-tempo start lands on the next downbeat). */
  | { type: 'start'; at?: number }
  | { type: 'stop' }
  | { type: 'toggleStart' }
  | { type: 'main'; id: MainId }
  | { type: 'fill' }
  | { type: 'break' }
  | { type: 'intro'; n: 1 | 2 | 3 }
  | { type: 'ending'; n: 1 | 2 | 3 }
  | { type: 'fadeIn' }
  | { type: 'fadeOut' }
  /** Repeat one section from time `at` (recording / auditioning); panel requests are ignored until unloop. */
  | { type: 'loop'; section: SectionId; at?: number }
  | { type: 'unloop' }
  | { type: 'tempo'; bpm: number }
  | { type: 'mute'; part: string; muted: boolean }
  | { type: 'partVolume'; part: string; volume: number }
  /** The whole style louder or quieter, in dB (-24 to +12), on top of the part volumes. */
  | { type: 'styleVolume'; db: number }
  /** Pan, effect sends, tone and envelope for one style part. */
  | { type: 'partMix'; part: string; mix: Partial<ChannelMix> }
  /** Hear only the soloed parts (a temporary listening aid: not saved in registrations). */
  | { type: 'solo'; part: string; soloed: boolean }
  | { type: 'clearSolo' }
  | { type: 'sectionLevel'; group: SectionGroup; level: number }
  /** Whole-keyboard settings; a null effect type leaves the keyboard's own choice alone. */
  | { type: 'master'; volume?: number; reverbType?: number | null; chorusType?: number | null }
  | { type: 'voice'; slot: VoiceSlot; program?: number; volume?: number; mix?: Partial<ChannelMix> }
  /** Set the chord directly (on-screen chord pads, tests); same as playing it with the left hand. */
  | { type: 'chord'; chord: Chord }
  /**
   * Play a chord chart with the loaded style (start at `at`, default now); null stops following it.
   * While a song plays, its chords replace the left hand's.
   */
  | { type: 'song'; chart: SongChart | null; at?: number }
  /** Right-hand harmony on/off, type and level (only the fields given change). */
  | { type: 'harmony'; harmony: Partial<HarmonySettings> }
  | { type: 'config'; config: Partial<Omit<EngineConfig, 'voices'>> };

export interface EngineStatus {
  styleId: string;
  styleName: string;
  running: boolean;
  section: string;
  lastMain: string;
  queue: string[];
  chord: string;
  tempo: number;
  beat: number;
  beatsPerBar: number;
  /** Quarter notes per counted beat: 1 in 4/4 and 3/4, 1.5 in 6/8 and 12/8 (dotted-quarter beats). */
  quartersPerBeat: number;
  syncStart: boolean;
  syncStop: boolean;
  /** ACMP: the full accompaniment (off: drums and bass only). */
  accompaniment: boolean;
  chordMode: ChordMode;
  /** The style volume, in dB (0 = as the style was made). */
  styleVolume: number;
  fading: 'in' | 'out' | null;
  muted: string[];
  soloed: string[];
  /** Sections this style has; the panel dims the others. */
  available: string[];
  /** Style parts with their mixer settings; activity is the loudest velocity sounding now (0 = silent). */
  parts: PartStatus[];
  voices: Record<VoiceSlot, VoiceSetting>;
  voiceMix: Record<VoiceSlot, ChannelMix>;
  layerOn: boolean;
  sectionLevels: Record<SectionGroup, number>;
  master: MasterSettings;
  harmony: HarmonySettings;
  /** The song chart playing, if any. */
  song: SongProgress | null;
}

export interface PartStatus {
  id: string;
  name: string;
  role: string;
  channel: number;
  volume: number;
  mix: ChannelMix;
  muted: boolean;
  soloed: boolean;
  activity: number;
}
