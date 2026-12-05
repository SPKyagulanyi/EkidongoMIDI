/**
 * Built-in sound: a General MIDI / GS synthesizer (spessasynth, in an AudioWorklet) playing a
 * SoundFont through this computer's speakers or headphones, for playing without a sound module.
 *
 * The engine stamps every event in ms on the Rust clock, about 40 ms ahead. Each one is scheduled at
 * the same distance ahead on the audio clock, so the groove keeps its timing exactly; events already
 * due play at once. A gain stage and a limiter set a healthy level without clipping.
 */
import { WorkletSynthesizer } from 'spessasynth_lib';
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';
import type { MidiEvent } from '@ekidongo/engine';

/**
 * Output gain before the limiter. Measured through this exact path (MuseScore General, Afrobeat):
 * -23.8 LUFS with peaks at -8.7 dBTP at unity, too quiet for laptop speakers; +6 dB brings it to
 * about -18 LUFS, and the limiter catches louder SoundFonts.
 */
const OUTPUT_GAIN = 2;

export class BuiltinSound {
  private readonly ctx: BaseAudioContext;
  private readonly synth: WorkletSynthesizer;
  /** Name of the loaded sound bank, for the settings screen. */
  bankName = '';

  private constructor(ctx: BaseAudioContext, synth: WorkletSynthesizer) {
    this.ctx = ctx;
    this.synth = synth;
  }

  /** Start the audio engine and load a SoundFont (.sf2, .sf3 or .dls bytes). Tests pass an offline context. */
  static async create(bank: ArrayBuffer, bankName: string, ctx: BaseAudioContext = new AudioContext({ latencyHint: 'interactive' })): Promise<BuiltinSound> {
    await ctx.audioWorklet.addModule(processorUrl);
    const synth = new WorkletSynthesizer(ctx);
    await synth.isReady;
    await synth.soundBankManager.addSoundBank(bank, 'main');
    const gain = new GainNode(ctx, { gain: OUTPUT_GAIN });
    const limiter = new DynamicsCompressorNode(ctx, { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 });
    synth.connect(gain);
    gain.connect(limiter).connect(ctx.destination);
    const s = new BuiltinSound(ctx, synth);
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

  /** What the player hears behind a key press: the audio device's own delay, in ms. */
  get latencyMs(): number {
    const c = this.ctx;
    return c instanceof AudioContext ? Math.round(((c.outputLatency || 0) + c.baseLatency) * 1000) : 0;
  }

  /** Play engine events. `now` is the current time on the same clock as the events' `t`. */
  send(events: readonly MidiEvent[], now: number): void {
    const base = this.synth.currentTime;
    for (const ev of events) {
      const time = base + Math.max(0, ev.t - now) / 1000;
      const d = ev.data;
      if (d[0] === 0xf0) this.synth.systemExclusive(d.slice(1), 0, { time });
      else this.synth.sendMessage(d, 0, { time });
    }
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
