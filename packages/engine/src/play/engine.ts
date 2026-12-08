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
import { detectChordWithMode } from '../chordModes.ts';
import type { Chord } from '../chords.ts';
import type { Style } from '../style/schema.ts';
import { DEFAULT_CONFIG, type EngineCommand, type EngineConfig, type EngineStatus, type VoiceSlot } from './engine-types.ts';
import { Fade } from './fade.ts';
import { HarmonyVoice } from './harmony-voice.ts';
import { ManualBass } from './manual-bass.ts';
import { MixState } from './mix-state.ts';
import { changeVoice, silenceAll, voiceSetup } from './voice-setup.ts';
import { SECTION_GROUPS } from './mix.ts';
import { StylePlayer, type MidiEvent } from './player.ts';
import { SongDriver } from './song-driver.ts';
import type { SongChart } from '../song/chart.ts';

export * from './engine-types.ts';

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
  private readonly mix = new MixState();
  private userMuted = new Set<string>();
  private soloed = new Set<string>();
  private readonly fade = new Fade();
  /** Chord memory off and every chord key released: the pitched parts rest. */
  private resting = false;
  private readonly bass = new ManualBass();
  private readonly harmony = new HarmonyVoice();
  /** A chord chart playing (its chords replace the left hand's). */
  private song: SongDriver | null = null;

  constructor(style: Style, config: Partial<EngineConfig> = {}, now = 0) {
    this.config = { ...DEFAULT_CONFIG, ...config, voices: { ...DEFAULT_CONFIG.voices, ...config.voices } };
    this.player = new StylePlayer(style);
    this.pending.push(...this.player.setupEvents(now), ...this.expression(now, 127));
    for (const slot of ['right', 'layer', 'left'] as const) this.pending.push(...this.voiceEvents(slot, now));
    if (this.config.manualBass || !this.config.accompaniment) this.applyMutes(now);
    if (config.harmony) this.harmony.configure(config.harmony, now);
  }

  /** The style loaded now (the recorder's working copy while it is open). */
  get style(): Style {
    return this.player.style;
  }

  get settings(): Readonly<EngineConfig> {
    return this.config;
  }

  private voiceEvents(slot: VoiceSlot, t: number): MidiEvent[] {
    return voiceSetup(this.config, slot, this.mix.voiceMix[slot], t);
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

  /**
   * Send the whole setup again: style sounds and mixer, your voices, master settings. For a sound
   * source that starts empty (the built-in sound after loading a SoundFont, a keyboard switched off).
   */
  resendSetup(now: number): void {
    this.pending.push(...this.setupSnapshot(now));
  }

  /** The whole setup as MIDI, without sending it (a recording starts with it). */
  setupSnapshot(now: number): MidiEvent[] {
    return [
      ...this.player.setupEvents(now), ...this.expression(now, 127),
      ...this.mix.styleVolumeEvents(this.player, now), ...this.mix.partMixEvents(this.player, now),
      ...(['right', 'layer', 'left'] as const).flatMap((slot) => this.voiceEvents(slot, now)),
      ...this.mix.masterEvents(now),
    ];
  }

  /** Send every whole-keyboard setting again (after reconnecting, or a keyboard that was switched off). */
  resendMaster(now: number): void {
    this.pending.push(...this.mix.masterEvents(now));
  }

  /** Expression (CC11) on every style channel: used for fades. */
  private expression(t: number, value: number): MidiEvent[] {
    return [...this.player.style.parts.map((p) => ({ t, data: [0xb0 | (p.channel - 1), 11, value] })), ...this.player.audioLevel(t, value)];
  }

  private stopNow(now: number): void {
    this.pending.push(...this.player.stop(now));
    if (this.fade.clear()) this.pending.push(...this.expression(now + 1, 127));
    this.song?.detach(this.player);
    this.song = null;
  }

  /**
   * Switch style, keeping the current chord. Stops playback, unless `keepPlaying`: then a playing band
   * carries straight on with the new style, at the same point of the bar and on the same Main (an
   * arranger keyboard does this). A fade-out in progress still stops.
   */
  loadStyle(style: Style, now: number, opts: { keepPlaying?: boolean } = {}): void {
    const chord = this.player.currentChord;
    const carryOn = opts.keepPlaying === true && this.player.isRunning && this.fade.dir !== 'out';
    const frac = this.player.barFraction(now);
    const main = this.player.arrangement.snapshot().lastMain;
    this.stopNow(now);
    this.player = new StylePlayer(style);
    this.mix.resetForStyle();
    this.userMuted = new Set();
    this.soloed = new Set();
    this.pending.push(...this.bass.stop(now));
    for (const g of SECTION_GROUPS) this.player.setSectionLevel(g, this.mix.sectionLevels[g]);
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
      if (full || !chordKey) {
        // The platform may pass the key itself through (desktop does, in Rust); harmony is always ours.
        out.push(...(c.thruInEngine ? this.rightHand(d1, on ? d2 : 0, now) : this.harmonize(d1, on ? d2 : 0, now)));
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
    out.push(...this.harmonize(n, v, now));
    return out;
  }

  /** Harmony for one right-hand key (velocity 0 = released), on the right voice and the layer when on. */
  private harmonize(note: number, velocity: number, now: number): MidiEvent[] {
    if (velocity === 0) return this.harmony.noteOff(note, now);
    const c = this.config;
    const channels = c.layerOn ? [c.rightChannel - 1, c.layerChannel - 1] : [c.rightChannel - 1];
    return this.harmony.noteOn(note, velocity, now, this.player.currentChord, channels);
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
        this.fade.begin('in', now, this.config.fadeMs);
        break;
      case 'fadeOut':
        if (p.isRunning) this.fade.begin('out', now, this.config.fadeMs);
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
      case 'partMix': this.pending.push(...this.mix.setPartMix(p, cmd.part, cmd.mix, now)); break;
      case 'sectionLevel': this.mix.setSectionLevel(p, cmd.group, cmd.level); break;
      case 'master': this.pending.push(...this.mix.setMaster(cmd, now)); break;
      case 'partVolume': this.pending.push(...this.mix.setPartVolume(p, cmd.part, cmd.volume, now)); break;
      case 'styleVolume': this.pending.push(...this.mix.setStyleVolume(p, cmd.db, now)); break;
      case 'voice': {
        const r = changeVoice(this.config, this.mix, cmd, now);
        this.config = r.config;
        this.pending.push(...r.events);
        break;
      }
      case 'chord': this.applyChord(cmd.chord, now); break;
      case 'song': this.playSong(cmd.chart, now, Math.max(now, cmd.at ?? now)); break;
      case 'harmony': this.pending.push(...this.harmony.configure(cmd.harmony, now)); break;
      case 'config': {
        const before = this.config;
        this.config = { ...this.config, ...cmd.config };
        if (this.config.chordMemory && this.resting) this.resting = false;
        if (before.manualBass !== this.config.manualBass && !this.config.manualBass) this.pending.push(...this.bass.stop(now));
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
      if (chord && !this.song) this.applyChord(chord, now);
    }
    const horizon = now + this.config.lookaheadMs;
    this.player.skipBefore(now - MAX_LATE_MS);
    this.runFade(now, horizon);
    this.pending.push(...this.harmony.tick(now, horizon, this.player.bpm));
    const out = this.pending.splice(0);
    out.push(...this.player.render(horizon), ...this.pending.splice(0));
    if (this.song && !this.player.isRunning) { // the song reached its end (its last notes are already out)
      this.song.detach(this.player);
      this.song = null;
    }
    return out.sort((a, b) => a.t - b.t);
  }

  private runFade(now: number, horizon: number): void {
    const r = this.fade.run(now, horizon, this.player.isRunning, (t, v) => this.expression(t, v));
    this.pending.push(...r.events);
    if (r.stop) this.stopNow(now);
  }

  /** Manual bass: the lowest held chord key sounds on the style's bass, an octave down. */
  private manualBass(velocity: number, now: number): MidiEvent[] {
    const bass = this.config.manualBass ? this.player.style.parts.find((p) => p.role === 'bass') : undefined;
    return this.bass.follow(this.leftHeld, bass?.channel, velocity, now);
  }

  /** Start a chord chart from its first bar (stopping what plays); null: stop following one. */
  private playSong(chart: SongChart | null, now: number, at: number): void {
    this.stopNow(now);
    if (!chart?.bars.length) return;
    this.song = new SongDriver(chart, (c, t) => this.applyChord(c, t));
    if (chart.tempo) this.player.setTempo(chart.tempo, now);
    this.song.attach(this.player);
    const intro = this.song.intro;
    this.player.start(at, intro ? `intro${intro}` : undefined);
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
    this.fade.clear();
    for (const n of this.leftSounding) out.push({ t: now, data: [0x80 | (this.config.leftChannel - 1), n, 0] });
    this.leftHeld.clear();
    this.leftSounding.clear();
    this.harmony.reset();
    this.chordDueAt = null;
    out.push(...silenceAll(now));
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
      styleVolume: this.mix.styleDb,
      fading: this.fade.dir,
      muted: style.parts.filter((p) => this.userMuted.has(p.id)).map((p) => p.id),
      soloed: style.parts.filter((p) => this.soloed.has(p.id)).map((p) => p.id),
      available: Object.keys(style.sections),
      parts: style.parts.map((p) => ({
        id: p.id, name: p.name, role: p.role, channel: p.channel,
        volume: this.mix.partVolumes.get(p.id) ?? p.volume,
        mix: this.mix.mixOf(this.player, p.id),
        muted: this.userMuted.has(p.id),
        soloed: this.soloed.has(p.id),
        activity: activity.get(p.id) ?? 0,
      })),
      voices: this.config.voices,
      voiceMix: this.mix.voiceMix,
      layerOn: this.config.layerOn,
      sectionLevels: this.mix.sectionLevels,
      master: this.mix.master,
      harmony: { ...this.harmony.current },
      song: this.song?.progress ?? null,
    };
  }
}
