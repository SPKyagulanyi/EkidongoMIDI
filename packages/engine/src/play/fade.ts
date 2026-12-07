/** Fade In / Fade Out: the style's expression (CC11) ramped over a few seconds, then a stop. */
import type { MidiEvent } from './player.ts';

const FADE_STEP_MS = 50;

export class Fade {
  private f: { dir: 'in' | 'out'; start: number; end: number; emittedUntil: number } | null = null;

  get dir(): 'in' | 'out' | null {
    return this.f?.dir ?? null;
  }

  begin(dir: 'in' | 'out', now: number, ms: number): void {
    this.f = { dir, start: now, end: now + ms, emittedUntil: now };
  }

  /** Forget the fade; true when one was running (the expression then needs resetting). */
  clear(): boolean {
    const was = this.f !== null;
    this.f = null;
    return was;
  }

  /**
   * The ramp up to `horizon`. `stop`: a fade-out reached its end at the real time `now` (not the
   * lookahead horizon, so no queued note is left without its note-off); the caller stops the band.
   */
  run(now: number, horizon: number, running: boolean, expression: (t: number, v: number) => MidiEvent[]): { events: MidiEvent[]; stop: boolean } {
    const f = this.f;
    const events: MidiEvent[] = [];
    if (!f) return { events, stop: false };
    if (!running) {
      this.f = null;
      return { events: expression(now, 127), stop: false };
    }
    const until = Math.min(horizon, f.end);
    // Inclusive of the end time, so a fade reaches exactly 0 (out) or 127 (in).
    while (f.emittedUntil <= until) {
      const t = f.emittedUntil;
      const p = (t - f.start) / (f.end - f.start);
      const v = Math.round(127 * (f.dir === 'in' ? p : 1 - p));
      events.push(...expression(t, Math.max(0, Math.min(127, v))));
      f.emittedUntil += FADE_STEP_MS;
    }
    if (f.dir === 'in' && horizon >= f.end) {
      events.push(...expression(f.end, 127));
      this.f = null;
    }
    return { events, stop: f.dir === 'out' && now >= f.end };
  }
}
