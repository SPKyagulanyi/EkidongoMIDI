/**
 * ArrangerEngine: the whole arranger behind one small API, for every platform.
 *
 *   engine.input(bytes, now)   - MIDI from the keyboard; returns pass-through events (right hand etc.)
 *   engine.command(cmd, now)   - panel buttons
 *   engine.tick(now)           - call every ~10 ms; returns events up to now + lookahead
 *   engine.status(now)         - what the screen shows
 *
 * The platform sends every returned event at its timestamp. Nothing here touches a clock or a port.
 */
import { detectChordWithMode, type ChordMode } from '../chordModes.ts';
import type { Chord } from '../chords.ts';
import type { SectionId, Style } from '../style/schema.ts';
import type { MainId } from './arrangement.ts';
import {
  chorusTypeSysex, clamp7, DEFAULT_MASTER, DEFAULT_SECTION_LEVELS, DEFAULT_VOICE_MIX, masterVolumeSysex, MIX_CC, NEUTRAL_TONE,
  reverbTypeSysex, SECTION_GROUPS, type ChannelMix, type MasterSettings, type MixControl, type SectionGroup,
} from './mix.ts';
import { StylePlayer, type MidiEvent } from './player.ts';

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

interface Fade {
  dir: 'in' | 'out';
  start: number;
  end: number;
  emittedUntil: number;
}

const FADE_STEP_MS = 50;
/**
 * Notes due more than this long ago are skipped, not played late: after the computer sleeps or the
 * window is paused, the band picks up where it should be instead of blasting every missed bar.
 */
export const MAX_LATE_MS = 1000;

export class ArrangerEngine {
  private player: StylePlayer;
  private config: EngineConfig;
  private readonly leftHeld = new Set<number>();
  private readonly leftSounding = new Set<number>();
  private chordDueAt: number | null = null;
  private pending: MidiEvent[] = [];
  private partVolumes = new Map<string, number>();
  private partMix = new Map<string, Partial<ChannelMix>>();
  private userMuted = new Set<string>();
  private soloed = new Set<string>();
  private voiceMix: Record<VoiceSlot, ChannelMix> = { right: { ...DEFAULT_VOICE_MIX }, layer: { ...DEFAULT_VOICE_MIX }, left: { ...DEFAULT_VOICE_MIX } };
  private sectionLevels: Record<SectionGroup, number> = { ...DEFAULT_SECTION_LEVELS };
  private master: MasterSettings = { ...DEFAULT_MASTER };
  private fade: Fade | null = null;
  private styleDb = 0;
  /** Chord memory off and every chord key released: the pitched parts rest. */
  private resting = false;
  /** The key sounding as manual bass, and the channel it sounds on. */
  private manualBassNote: { note: number; ch: number } | null = null;

  constructor(style: Style, config: Partial<EngineConfig> = {}, now = 0) {
    this.config = { ...DEFAULT_CONFIG, ...config, voices: { ...DEFAULT_CONFIG.voices, ...config.voices } };
    this.player = new StylePlayer(style);
    this.pending.push(...this.player.setupEvents(now), ...this.expression(now, 127));
    for (const slot of ['right', 'layer', 'left'] as const) this.pending.push(...this.voiceEvents(slot, now));
    if (this.config.manualBass || !this.config.accompaniment) this.applyMutes(now);
  }

  get settings(): Readonly<EngineConfig> {
    return this.config;
  }

  private channelOf(slot: VoiceSlot): number {
    return (slot === 'right' ? this.config.rightChannel : slot === 'layer' ? this.config.layerChannel : this.config.leftChannel) - 1;
  }

  private voiceEvents(slot: VoiceSlot, t: number): MidiEvent[] {
    const ch = this.channelOf(slot);
    const v = this.config.voices[slot];
    return [
      { t, data: [0xb0 | ch, 0, 0] },
      { t, data: [0xb0 | ch, 32, 0] },
      { t, data: [0xc0 | ch, v.program] },
      { t, data: [0xb0 | ch, 7, v.volume] },
      ...this.mixEvents(ch, this.voiceMix[slot], t),
    ];
  }

  private mixEvents(ch: number, mix: Partial<ChannelMix>, t: number): MidiEvent[] {
    return (Object.entries(mix) as [MixControl, number][]).map(([k, v]) => ({ t, data: [0xb0 | ch, MIX_CC[k], clamp7(v)] }));
  }

  private mixOf(partId: string): ChannelMix {
    const p = this.player.style.parts.find((x) => x.id === partId);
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
  private styleVolumeEvents(t: number): MidiEvent[] {
    return this.player.style.parts.map((p) => {
      const g = this.styleGain(this.partVolumes.get(p.id) ?? p.volume);
      this.player.setVelocityGain(p.id, g.vel);
      return { t, data: [0xb0 | (p.channel - 1), 7, g.cc] };
    });
  }

  /**
   * A part sounds unless muted, or unless something else is soloed; pitched parts also rest while the
   * chord is released (chord memory off), and the bass while you play it yourself (manual bass).
   */
  private applyMutes(now: number): void {
    for (const p of this.player.style.parts) {
      const silent = this.userMuted.has(p.id) || (this.soloed.size > 0 && !this.soloed.has(p.id))
        || (this.resting && p.role !== 'drums') || (this.config.manualBass && p.role === 'bass')
        || (!this.config.accompaniment && p.role !== 'drums' && p.role !== 'bass');
      if (silent !== this.player.isMuted(p.id)) this.player.setMuted(p.id, silent, now);
    }
  }

  private masterEvents(t: number, m: Partial<MasterSettings>): MidiEvent[] {
    const out: MidiEvent[] = [];
    if (m.volume !== undefined) out.push({ t, data: masterVolumeSysex(m.volume) });
    if (m.reverbType != null) out.push(...reverbTypeSysex(m.reverbType).map((data) => ({ t, data })));
    if (m.chorusType != null) out.push(...chorusTypeSysex(m.chorusType).map((data) => ({ t, data })));
    return out;
  }

  /**
   * Send the whole setup again: style sounds and mixer, your voices, master settings. For a sound
   * source that starts empty (the built-in sound after loading a SoundFont, a keyboard switched off).
   */
  resendSetup(now: number): void {
    const parts = this.player.style.parts;
    this.pending.push(...this.player.setupEvents(now), ...this.expression(now, 127));
    this.pending.push(...this.styleVolumeEvents(now));
    for (const p of parts) {
      const mix = this.partMix.get(p.id);
      if (mix) this.pending.push(...this.mixEvents(p.channel - 1, mix, now));
    }
    for (const slot of ['right', 'layer', 'left'] as const) this.pending.push(...this.voiceEvents(slot, now));
    this.pending.push(...this.masterEvents(now, this.master));
  }

  /** Send every whole-keyboard setting again (after reconnecting, or a keyboard that was switched off). */
  resendMaster(now: number): void {
    this.pending.push(...this.masterEvents(now, this.master));
  }

  /** Expression (CC11) on every style channel: used for fades. */
  private expression(t: number, value: number): MidiEvent[] {
    return this.player.style.parts.map((p) => ({ t, data: [0xb0 | (p.channel - 1), 11, value] }));
  }

  private stopNow(now: number): void {
    this.pending.push(...this.player.stop(now));
    if (this.fade) this.pending.push(...this.expression(now + 1, 127));
    this.fade = null;
  }

  /**
   * Switch style, keeping the current chord. Stops playback, unless `keepPlaying`: then a playing band
   * carries straight on with the new style, at the same point of the bar and on the same Main (an
   * arranger keyboard does this). A fade-out in progress still stops.
   */
  loadStyle(style: Style, now: number, opts: { keepPlaying?: boolean } = {}): void {
    const chord = this.player.currentChord;
    const carryOn = opts.keepPlaying === true && this.player.isRunning && this.fade?.dir !== 'out';
    const frac = this.player.barFraction(now);
    const main = this.player.arrangement.snapshot().lastMain;
    this.stopNow(now);
    this.player = new StylePlayer(style);
    this.partVolumes = new Map();
    this.partMix = new Map();
    this.userMuted = new Set();
    this.soloed = new Set();
    this.styleDb = 0; // each style has its own volume: the app sets it again after loading
    if (this.manualBassNote) {
      this.pending.push({ t: now, data: [0x80 | this.manualBassNote.ch, this.manualBassNote.note, 0] });
      this.manualBassNote = null;
    }
    for (const g of SECTION_GROUPS) this.player.setSectionLevel(g, this.sectionLevels[g]);
    this.player.setChord(chord, now);
    this.pending.push(...this.player.setupEvents(now), ...this.expression(now, 127));
    this.applyMutes(now); // manual bass and a resting chord carry over to the new style
    if (carryOn) this.player.continueAt(now, frac, main);
  }

  /** Handle one MIDI message from the keyboard. Returns events to send now (pass-through). */
  input(data: readonly number[], now: number): MidiEvent[] {
    const [status = 0, d1 = 0, d2 = 0] = data;
    const type = status & 0xf0;
    const out: MidiEvent[] = [];
    const c = this.config;
    if (type === 0x90 || type === 0x80) {
      const on = type === 0x90 && d2 > 0;
      // Full Keyboard: no split; every key plays the melody and chords are read from the whole keyboard.
      const full = c.chordMode === 'fullKeyboard';
      const chordKey = full || (c.splitEnabled && d1 < c.splitPoint);
      if (chordKey) {
        if (on) {
          this.leftHeld.add(d1);
          this.chordDueAt = now + c.chordGatherMs;
          if (c.leftVoiceOn && !full) {
            out.push({ t: now, data: [0x90 | (c.leftChannel - 1), d1, d2] });
            this.leftSounding.add(d1);
          }
        } else {
          this.leftHeld.delete(d1);
          if (this.leftSounding.delete(d1)) out.push({ t: now, data: [0x80 | (c.leftChannel - 1), d1, 0] });
          if (this.leftHeld.size === 0) {
            if (c.syncStop && this.player.isRunning) {
              this.chordDueAt = null;
              this.stopNow(now);
            } else if (!c.chordMemory && !this.resting) {
              this.chordDueAt = null;
              this.resting = true;
              this.applyMutes(now);
            }
          }
        }
        if (!full) out.push(...this.manualBass(on ? d2 : 0, now));
      }
      if ((full || !chordKey) && c.thruInEngine) {
        out.push(...this.rightHand(d1, on ? d2 : 0, now));
      }
    } else if (type === 0xb0 && c.thruInEngine && d1 !== 122) {
      // Pedals and controllers follow the right-hand voices.
      out.push({ t: now, data: [0xb0 | (c.rightChannel - 1), d1, d2] });
      out.push({ t: now, data: [0xb0 | (c.layerChannel - 1), d1, d2] });
    }
    return out;
  }

  /**
   * A right-hand note on the right voice (and the layer when it is on), whatever the pass-through
   * setting: for notes that don't come from the keyboard, such as the computer keys. Velocity 0 = off.
   * Note-offs always go to the layer too, so turning the layer off mid-note never leaves it stuck.
   */
  rightHand(note: number, velocity: number, now: number): MidiEvent[] {
    const c = this.config;
    const on = velocity > 0;
    const n = Math.max(0, Math.min(127, Math.round(note)));
    const v = on ? Math.max(1, Math.min(127, Math.round(velocity))) : 0;
    const out: MidiEvent[] = [{ t: now, data: [(on ? 0x90 : 0x80) | (c.rightChannel - 1), n, v] }];
    if (c.layerOn || !on) out.push({ t: now, data: [(on ? 0x90 : 0x80) | (c.layerChannel - 1), n, v] });
    return out;
  }

  command(cmd: EngineCommand, now: number): void {
    const p = this.player;
    const a = p.arrangement;
    switch (cmd.type) {
      case 'start': p.start(Math.max(now, cmd.at ?? now)); break;
      case 'stop': this.stopNow(now); break;
      case 'toggleStart':
        if (p.isRunning) this.stopNow(now);
        else p.start(now);
        break;
      // A fill (also the one before a new Main) or break starts on the next beat, not the next bar.
      case 'main': a.requestMain(cmd.id); p.switchSoon(now); break;
      case 'fill': a.requestFill(); p.switchSoon(now); break;
      case 'break': a.requestBreak(); p.switchSoon(now); break;
      case 'intro':
        if (p.isRunning) a.requestIntro(cmd.n);
        else p.start(now, `intro${cmd.n}`);
        break;
      case 'ending': a.requestEnding(cmd.n); break;
      case 'fadeIn':
        if (p.isRunning) break;
        this.pending.push(...this.expression(now, 0));
        p.start(now);
        this.fade = { dir: 'in', start: now, end: now + this.config.fadeMs, emittedUntil: now };
        break;
      case 'fadeOut':
        if (p.isRunning) this.fade = { dir: 'out', start: now, end: now + this.config.fadeMs, emittedUntil: now };
        break;
      case 'loop':
        if (p.isRunning) this.stopNow(now);
        a.setLoop(cmd.section);
        p.startSection(Math.max(now, cmd.at ?? now), cmd.section);
        break;
      case 'unloop': a.setLoop(null); break;
      case 'tempo': p.setTempo(cmd.bpm, now); break;
      case 'mute':
        if (!p.style.parts.some((x) => x.id === cmd.part)) break;
        if (cmd.muted) this.userMuted.add(cmd.part);
        else this.userMuted.delete(cmd.part);
        this.applyMutes(now);
        break;
      case 'solo':
        if (!p.style.parts.some((x) => x.id === cmd.part)) break;
        if (cmd.soloed) this.soloed.add(cmd.part);
        else this.soloed.delete(cmd.part);
        this.applyMutes(now);
        break;
      case 'clearSolo':
        this.soloed.clear();
        this.applyMutes(now);
        break;
      case 'partMix': {
        const part = p.style.parts.find((x) => x.id === cmd.part);
        if (!part) break;
        const clean = Object.fromEntries(Object.entries(cmd.mix).filter(([k, v]) => k in MIX_CC && typeof v === 'number').map(([k, v]) => [k, clamp7(v)]));
        this.partMix.set(part.id, { ...this.partMix.get(part.id), ...clean });
        this.pending.push(...this.mixEvents(part.channel - 1, clean, now));
        break;
      }
      case 'sectionLevel':
        this.sectionLevels = { ...this.sectionLevels, [cmd.group]: clamp7(cmd.level) };
        p.setSectionLevel(cmd.group, this.sectionLevels[cmd.group]);
        break;
      case 'master': {
        const change: Partial<MasterSettings> = {};
        if (cmd.volume !== undefined) change.volume = clamp7(cmd.volume);
        if (cmd.reverbType !== undefined) change.reverbType = cmd.reverbType;
        if (cmd.chorusType !== undefined) change.chorusType = cmd.chorusType;
        this.master = { ...this.master, ...change };
        this.pending.push(...this.masterEvents(now, change));
        break;
      }
      case 'partVolume': {
        const part = p.style.parts.find((x) => x.id === cmd.part);
        if (!part) break;
        const v = Math.max(0, Math.min(127, Math.round(cmd.volume)));
        this.partVolumes.set(part.id, v);
        const g = this.styleGain(v);
        p.setVelocityGain(part.id, g.vel);
        this.pending.push({ t: now, data: [0xb0 | (part.channel - 1), 7, g.cc] });
        break;
      }
      case 'styleVolume': {
        const db = Math.max(-24, Math.min(12, Math.round(cmd.db * 2) / 2));
        if (db === this.styleDb) break;
        this.styleDb = db;
        this.pending.push(...this.styleVolumeEvents(now));
        break;
      }
      case 'voice': {
        const cur = this.config.voices[cmd.slot];
        const next = {
          program: cmd.program === undefined ? cur.program : Math.max(0, Math.min(127, cmd.program)),
          volume: cmd.volume === undefined ? cur.volume : Math.max(0, Math.min(127, Math.round(cmd.volume))),
        };
        this.config = { ...this.config, voices: { ...this.config.voices, [cmd.slot]: next } };
        const ch = this.channelOf(cmd.slot);
        if (cmd.program !== undefined && cmd.program !== cur.program) {
          if (cmd.mix) this.voiceMix = { ...this.voiceMix, [cmd.slot]: { ...this.voiceMix[cmd.slot], ...cmd.mix } };
          this.pending.push(...this.voiceEvents(cmd.slot, now));
          break;
        }
        // Same sound: send only what changed, so a fader drag never re-sends the program change.
        if (cmd.volume !== undefined) this.pending.push({ t: now, data: [0xb0 | ch, 7, next.volume] });
        if (cmd.mix) {
          const clean = Object.fromEntries(Object.entries(cmd.mix).filter(([k, v]) => k in MIX_CC && typeof v === 'number').map(([k, v]) => [k, clamp7(v)]));
          this.voiceMix = { ...this.voiceMix, [cmd.slot]: { ...this.voiceMix[cmd.slot], ...clean } };
          this.pending.push(...this.mixEvents(ch, clean, now));
        }
        break;
      }
      case 'chord': this.applyChord(cmd.chord, now); break;
      case 'config': {
        const before = this.config;
        this.config = { ...this.config, ...cmd.config };
        if (this.config.chordMemory && this.resting) this.resting = false;
        if (before.manualBass !== this.config.manualBass && !this.config.manualBass && this.manualBassNote) {
          this.pending.push({ t: now, data: [0x80 | this.manualBassNote.ch, this.manualBassNote.note, 0] });
          this.manualBassNote = null;
        }
        if (before.chordMemory !== this.config.chordMemory || before.manualBass !== this.config.manualBass
          || before.accompaniment !== this.config.accompaniment) this.applyMutes(now);
        break;
      }
    }
  }

  /** Call every ~10 ms. Returns every event due up to now + lookahead. */
  tick(now: number): MidiEvent[] {
    if (this.chordDueAt !== null && now >= this.chordDueAt) {
      this.chordDueAt = null;
      const chord = detectChordWithMode(this.leftHeld, this.config.chordMode);
      if (chord) this.applyChord(chord, now);
    }
    const horizon = now + this.config.lookaheadMs;
    this.player.skipBefore(now - MAX_LATE_MS);
    this.runFade(now, horizon);
    const out = this.pending.splice(0);
    out.push(...this.player.render(horizon));
    return out.sort((a, b) => a.t - b.t);
  }

  private runFade(now: number, horizon: number): void {
    const f = this.fade;
    if (!f) return;
    if (!this.player.isRunning) {
      this.pending.push(...this.expression(now, 127));
      this.fade = null;
      return;
    }
    const until = Math.min(horizon, f.end);
    // Inclusive of the end time, so a fade reaches exactly 0 (out) or 127 (in).
    while (f.emittedUntil <= until) {
      const t = f.emittedUntil;
      const p = (t - f.start) / (f.end - f.start);
      const v = Math.round(127 * (f.dir === 'in' ? p : 1 - p));
      this.pending.push(...this.expression(t, Math.max(0, Math.min(127, v))));
      f.emittedUntil += FADE_STEP_MS;
    }
    if (f.dir === 'in' && horizon >= f.end) {
      this.pending.push(...this.expression(f.end, 127));
      this.fade = null;
    } else if (f.dir === 'out' && now >= f.end) {
      // Stop at the real time (not the lookahead horizon) so no queued note is left without its note-off.
      this.stopNow(now);
    }
  }

  /** Manual bass: the lowest held chord key sounds on the style's bass, an octave down. */
  private manualBass(velocity: number, now: number): MidiEvent[] {
    const out: MidiEvent[] = [];
    const bass = this.config.manualBass ? this.player.style.parts.find((p) => p.role === 'bass') : undefined;
    const lowest = bass && this.leftHeld.size ? Math.min(...this.leftHeld) : null;
    const want = lowest === null || !bass ? null : { note: Math.max(0, lowest - 12), ch: bass.channel - 1 };
    const cur = this.manualBassNote;
    if (cur && (!want || cur.note !== want.note || cur.ch !== want.ch)) {
      out.push({ t: now, data: [0x80 | cur.ch, cur.note, 0] });
      this.manualBassNote = null;
    }
    if (want && !this.manualBassNote && velocity > 0) {
      out.push({ t: now, data: [0x90 | want.ch, want.note, velocity] });
      this.manualBassNote = want;
    }
    return out;
  }

  private applyChord(chord: Chord, now: number): void {
    if (this.resting) {
      this.resting = false;
      this.applyMutes(now);
    }
    this.player.setChord(chord, now);
    if (this.config.syncStart && !this.player.isRunning) this.player.start(now);
  }

  /**
   * Reset sound ("panic"): stop the style, then on all 16 channels send sustain off, All Sound Off
   * (cuts even ringing release tails), All Notes Off and Reset All Controllers - the standard set.
   */
  panic(now: number): MidiEvent[] {
    const out = this.pending.splice(0);
    out.push(...this.player.stop(now));
    this.fade = null;
    for (const n of this.leftSounding) out.push({ t: now, data: [0x80 | (this.config.leftChannel - 1), n, 0] });
    this.leftHeld.clear();
    this.leftSounding.clear();
    this.chordDueAt = null;
    for (let ch = 0; ch < 16; ch++) {
      for (const [cc, v] of [[64, 0], [120, 0], [123, 0], [121, 0]] as const) out.push({ t: now, data: [0xb0 | ch, cc, v] });
    }
    return out;
  }

  status(now: number): EngineStatus {
    const { beat, beatsPerBar, snapshot } = this.player.position(now);
    const style = this.player.style;
    const activity = this.player.activity(now);
    return {
      styleId: style.id,
      styleName: style.name,
      running: this.player.isRunning,
      section: snapshot.section,
      lastMain: snapshot.lastMain,
      queue: [...snapshot.queue],
      chord: this.player.currentChord.name,
      tempo: this.player.bpm,
      beat,
      beatsPerBar,
      quartersPerBeat: (4 * style.timeSignature[0]) / style.timeSignature[1] / beatsPerBar,
      syncStart: this.config.syncStart,
      syncStop: this.config.syncStop,
      accompaniment: this.config.accompaniment,
      chordMode: this.config.chordMode,
      styleVolume: this.styleDb,
      fading: this.fade?.dir ?? null,
      muted: style.parts.filter((p) => this.userMuted.has(p.id)).map((p) => p.id),
      soloed: style.parts.filter((p) => this.soloed.has(p.id)).map((p) => p.id),
      available: Object.keys(style.sections),
      parts: style.parts.map((p) => ({
        id: p.id, name: p.name, role: p.role, channel: p.channel,
        volume: this.partVolumes.get(p.id) ?? p.volume,
        mix: this.mixOf(p.id),
        muted: this.userMuted.has(p.id),
        soloed: this.soloed.has(p.id),
        activity: activity.get(p.id) ?? 0,
      })),
      voices: this.config.voices,
      voiceMix: this.voiceMix,
      layerOn: this.config.layerOn,
      sectionLevels: this.sectionLevels,
      master: this.master,
    };
  }
}
