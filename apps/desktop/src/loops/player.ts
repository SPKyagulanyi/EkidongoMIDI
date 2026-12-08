/**
 * Audio loop player (C2): plays the slices of a style's audio loops through Windows' speaker (the
 * piano's speakers when it is the default device), on its own audio clock.
 *
 * The engine sends each slice about 40 ms ahead, stamped on the Rust clock; it is started the same
 * distance ahead on the audio clock, less the speaker's own delay (which MIDI to the piano does not
 * have), plus the player's fine-tuning. A slice that is due a little in the past still plays whole
 * (a cut-off attack sounds worse than a few ms late); one more than LATE_DROP_S late is dropped.
 * A slice plays at most until the next one is due, with a short fade so it never clicks.
 */
import type { AudioCue, MidiEvent } from '@ekidongo/engine';

/** Fade at the end of each slice and on a stop, in seconds. */
const FADE_S = 0.004;
const STOP_FADE_S = 0.012;
const LATE_DROP_S = 0.1;

interface Voice {
  src: AudioBufferSourceNode;
  env: GainNode;
}

export class LoopPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buffers = new Map<string, Promise<AudioBuffer | null>>();
  private readonly parts = new Map<string, { gain: GainNode; voices: Set<Voice> }>();
  /** The player's fine-tuning, added to every start time, in ms (negative: earlier). */
  offsetMs = 0;

  private readonly fetchLoop: (file: string) => Promise<ArrayBuffer>;
  private readonly clock = new ClockMap();

  constructor(fetchLoop: (file: string) => Promise<ArrayBuffer>) {
    this.fetchLoop = fetchLoop;
  }

  /** The audio context, made on first use; it can only run after the player touches the app. */
  context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.master = new GainNode(this.ctx);
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  resume(): void {
    if (this.ctx?.state === 'suspended') void this.ctx.resume();
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** The output device's own delay, in ms (what the timing setting starts from). */
  get latencyMs(): number {
    const c = this.ctx;
    return c ? Math.round(((c.outputLatency || 0) + c.baseLatency) * 1000) : 0;
  }

  /** Decoded audio for a stored loop (fetched once). */
  load(file: string): Promise<AudioBuffer | null> {
    let p = this.buffers.get(file);
    if (!p) {
      p = this.fetchLoop(file)
        .then((bytes) => this.context().decodeAudioData(bytes))
        .catch((e: unknown) => {
          console.warn(`[loops] ${file}: ${String(e)}`);
          this.buffers.delete(file); // try again next time (the file may come back)
          return null;
        });
      this.buffers.set(file, p);
    }
    return p;
  }

  /** The style volume (dB) applies to loops as to the style's MIDI parts. */
  setStyleDb(db: number): void {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(10 ** (db / 20), this.ctx.currentTime, 0.03);
  }

  private part(id: string) {
    let p = this.parts.get(id);
    if (!p) {
      const ctx = this.context();
      p = { gain: new GainNode(ctx), voices: new Set() };
      p.gain.connect(this.master!);
      this.parts.set(id, p);
    }
    return p;
  }

  /** Play loop events. `now` is the current time on the events' clock (ms). */
  handle(events: readonly MidiEvent[], now: number): void {
    const ctx = this.context();
    if (ctx.state !== 'running') return;
    const base = this.clock.audioAt(now, ctx.currentTime) - (this.latencyMs - this.offsetMs) / 1000;
    for (const e of events) {
      if (!e.audio) continue;
      this.cue(e.audio, base + (e.t - now) / 1000);
    }
  }

  private cue(c: AudioCue, when: number): void {
    const ctx = this.ctx!;
    const p = this.part(c.part);
    if ('stop' in c) {
      const at = Math.max(ctx.currentTime, when);
      for (const v of p.voices) {
        v.env.gain.cancelScheduledValues(at);
        v.env.gain.setTargetAtTime(0, at, STOP_FADE_S / 3);
        v.src.stop(at + STOP_FADE_S);
      }
      p.voices.clear();
      return;
    }
    if ('level' in c) {
      p.gain.gain.setValueAtTime(c.level, Math.max(ctx.currentTime, when));
      return;
    }
    const buffer = this.buffers.get(c.file);
    if (!buffer) return void this.load(c.file); // first time: the next pass plays it
    void buffer.then((b) => {
      if (b) this.slice(b, c, when, p);
    });
  }

  private slice(b: AudioBuffer, c: Extract<AudioCue, { file: string }>, when: number, p: { gain: GainNode; voices: Set<Voice> }): void {
    const ctx = this.ctx!;
    const late = ctx.currentTime - when;
    if (late > LATE_DROP_S) return;
    const length = Math.min(c.len, c.dur / 1000, b.duration - c.from);
    if (length <= FADE_S * 2) return;
    const start = Math.max(when, ctx.currentTime);
    const src = new AudioBufferSourceNode(ctx, { buffer: b });
    const env = new GainNode(ctx, { gain: 0 });
    env.gain.setValueAtTime(c.gain, start);
    env.gain.setValueAtTime(c.gain, start + length - FADE_S);
    env.gain.linearRampToValueAtTime(0, start + length);
    src.connect(env).connect(p.gain);
    const v = { src, env };
    p.voices.add(v);
    src.onended = () => p.voices.delete(v);
    src.start(start, c.from, length);
  }
}

/**
 * The audio clock against the app's clock. The audio clock moves in steps (each block of audio),
 * so a single reading can be several ms behind; the largest gap seen over the last two seconds is
 * the true one. A jump (the audio was stopped and restarted) starts afresh.
 */
export class ClockMap {
  private gaps: { at: number; gap: number }[] = [];

  /** The audio-clock time (s) matching app time `nowMs`, given the audio clock read just now. */
  audioAt(nowMs: number, audioNow: number): number {
    const gap = audioNow - nowMs / 1000;
    const best = this.gaps.reduce((m, g) => Math.max(m, g.gap), -Infinity);
    if (Math.abs(gap - best) > 0.1) this.gaps = [];
    this.gaps.push({ at: nowMs, gap });
    while (this.gaps.length && this.gaps[0]!.at < nowMs - 2000) this.gaps.shift();
    return nowMs / 1000 + this.gaps.reduce((m, g) => Math.max(m, g.gap), -Infinity);
  }
}
