/**
 * Built-in sound: a General MIDI / GS synthesizer (spessasynth, in an AudioWorklet) playing a
 * SoundFont through this computer's speakers or headphones, for playing without a sound module.
 *
 * The engine stamps every event in ms on the Rust clock, about 40 ms ahead. Each one is scheduled at
 * the same distance ahead on the audio clock, so the groove keeps its timing exactly; events already
 * due play at once. Gain, a compressor and a soft clipper set a healthy level that never clips.
 */
import { WorkletSynthesizer } from 'spessasynth_lib';
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';
import type { MidiEvent } from '@ekidongo/engine';

/**
 * Output stage, measured through this exact path with MuseScore General: styles span about 12 dB
 * at unity (Afrobeat -23.8 LUFS, a player's Ekitibwa -11.6 LUFS before gain), so a fixed gain alone
 * is either too quiet or clips. Gain lifts quiet styles, a compressor evens out the loud ones, and a
 * soft clipper at the very end guarantees the output never passes full scale.
 */
const OUTPUT_GAIN = 1.6; // +4 dB
/** Master EQ bands, before the gain stage: a low shelf, a broad mid bell and a high shelf. */
export const EQ_BANDS = ['low', 'mid', 'high'] as const;
export type EqBand = (typeof EQ_BANDS)[number];
export type EqSettings = Record<EqBand, number>;
export const FLAT_EQ: EqSettings = { low: 0, mid: 0, high: 0 };
export const EQ_LIMIT_DB = 12;
/** Note-ons this late are not played (see send). */
const STALE_MS = 300;
/** The soft clipper's input range: it handles peaks up to this many times full scale. */
const CLIP_RANGE = 4;

/** Straight line up to 0.8, then a smooth bend that never reaches 1 (inputs up to CLIP_RANGE). */
function softClipCurve(size = 4097): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(size * 4));
  for (let i = 0; i < size; i++) {
    const u = ((i / (size - 1)) * 2 - 1) * CLIP_RANGE;
    const a = Math.abs(u);
    curve[i] = Math.sign(u) * (a < 0.8 ? a : 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18));
  }
  return curve;
}

export class BuiltinSound {
  private readonly ctx: BaseAudioContext;
  private readonly synth: WorkletSynthesizer;
  /** The final output (after the soft clipper), as the speakers get it. */
  private readonly tap: AudioNode;
  private readonly eq: Record<EqBand, BiquadFilterNode>;
  /** Name of the loaded sound bank, for the settings screen. */
  bankName = '';

  private constructor(ctx: BaseAudioContext, synth: WorkletSynthesizer, tap: AudioNode, eq: Record<EqBand, BiquadFilterNode>) {
    this.ctx = ctx;
    this.synth = synth;
    this.tap = tap;
    this.eq = eq;
  }

  /** Set one EQ band, in dB (limited to ±12). Before the compressor and clipper, so boosts never clip. */
  setEq(band: EqBand, db: number): void {
    const v = Math.max(-EQ_LIMIT_DB, Math.min(EQ_LIMIT_DB, db));
    this.eq[band].gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Start the audio engine and load a SoundFont (.sf2, .sf3 or .dls bytes). Tests pass an offline context. */
  static async create(bank: ArrayBuffer, bankName: string, ctx: BaseAudioContext = new AudioContext({ latencyHint: 'interactive' })): Promise<BuiltinSound> {
    await ctx.audioWorklet.addModule(processorUrl);
    const synth = new WorkletSynthesizer(ctx);
    await synth.isReady;
    await synth.soundBankManager.addSoundBank(bank, 'main');
    const gain = new GainNode(ctx, { gain: OUTPUT_GAIN });
    const compressor = new DynamicsCompressorNode(ctx, { threshold: -10, knee: 6, ratio: 6, attack: 0.003, release: 0.2 });
    // The shaper reads -1..1, so scale down into it; its curve scales back up (straight line below 0.8).
    const into = new GainNode(ctx, { gain: 1 / CLIP_RANGE });
    const clipper = new WaveShaperNode(ctx, { curve: softClipCurve(), oversample: '4x' });
    const eq = {
      low: new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 120, gain: 0 }),
      mid: new BiquadFilterNode(ctx, { type: 'peaking', frequency: 1000, Q: 0.7, gain: 0 }),
      high: new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 6000, gain: 0 }),
    };
    synth.connect(eq.low);
    eq.low.connect(eq.mid).connect(eq.high).connect(gain);
    gain.connect(compressor).connect(into).connect(clipper).connect(ctx.destination);
    const s = new BuiltinSound(ctx, synth, clipper, eq);
    s.bankName = bankName;
    return s;
  }

  /** Audio can only start after the player touches the app; call on any click or key. */
  resume(): void {
    if (this.ctx instanceof AudioContext && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get running(): boolean {
    return this.ctx.state === 'running';
  }

  /** The audio clock in seconds; if it stops moving while running, the audio thread has stalled. */
  get clock(): number {
    return this.ctx.currentTime;
  }

  /** True when the context says it is playing (as opposed to waiting for a click, or closed). */
  get claimsRunning(): boolean {
    return this.ctx.state === 'running';
  }

  /** What the player hears behind a key press: the audio device's own delay, in ms. */
  get latencyMs(): number {
    const c = this.ctx;
    return c instanceof AudioContext ? Math.round(((c.outputLatency || 0) + c.baseLatency) * 1000) : 0;
  }

  /** Play engine events. `now` is the current time on the same clock as the events' `t`. */
  send(events: readonly MidiEvent[], now: number): void {
    const base = this.synth.currentTime;
    for (const ev of events) {
      const d = ev.data;
      // A note-on that is long overdue is dropped (a flood of them can stall the audio thread);
      // note-offs and controllers always go through, so nothing sticks.
      if (now - ev.t > STALE_MS && (d[0]! & 0xf0) === 0x90 && d[2]! > 0) continue;
      const time = base + Math.max(0, ev.t - now) / 1000;
      if (d[0] === 0xf0) this.synth.systemExclusive(d.slice(1), 0, { time });
      else this.synth.sendMessage(d, 0, { time });
    }
  }

  /** Development only: record what the speakers get, for automated listening checks. */
  async record(seconds: number): Promise<Blob> {
    if (!(this.ctx instanceof AudioContext)) throw new Error('not live');
    const dest = this.ctx.createMediaStreamDestination();
    this.tap.connect(dest);
    const rec = new MediaRecorder(dest.stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    rec.stop();
    await done;
    this.tap.disconnect(dest);
    return new Blob(chunks, { type: rec.mimeType });
  }

  /** Silence everything at once, release tails included. */
  panic(): void {
    this.synth.stopAll(true);
  }

  async close(): Promise<void> {
    this.synth.stopAll(true);
    this.synth.destroy();
    if (this.ctx instanceof AudioContext) await this.ctx.close();
  }
}
