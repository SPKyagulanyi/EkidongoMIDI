/**
 * One recording pass of the style recorder: optional count-in and click, the section looping with the
 * band, the part's own sound on the whole keyboard, and every key captured with its exact time. The
 * engine is put back as it was when the pass ends or is cancelled.
 */
import { listen } from '@tauri-apps/api/event';
import type { ArrangerEngine, MidiEvent, Part, SectionId, TimedMessage } from '@ekidongo/engine';

export interface PassOptions {
  engine: ArrangerEngine;
  rustNow(): number;
  send(evs: MidiEvent[]): void;
  pushThru(): Promise<void>;
  section: SectionId;
  bars: number;
  part: Part;
  /** Silence the part's old phrase while recording over it. */
  replace: boolean;
  barMs: number;
  beatsPerBar: number;
  countIn: boolean;
  metronome: boolean;
  say(text: string): void;
}

export interface Pass {
  /** When bar 1 starts. */
  t0: number;
  /** The keys played, or null when cancelled. */
  finished: Promise<TimedMessage[] | null>;
  cancel(): void;
}

export async function startPass(o: PassOptions): Promise<Pass> {
  const eng = o.engine;
  const beatMs = o.barMs / o.beatsPerBar;
  // Hear the part being recorded on its own channel, from the whole keyboard.
  const prev = { splitEnabled: eng.settings.splitEnabled, rightChannel: eng.settings.rightChannel };
  if (o.replace) eng.command({ type: 'mute', part: o.part.id, muted: true }, o.rustNow());
  eng.command({ type: 'config', config: { splitEnabled: false, rightChannel: o.part.channel } }, o.rustNow());
  await o.pushThru();

  const t0 = o.rustNow() + 200 + (o.countIn ? o.barMs : 0);
  const end = t0 + o.bars * o.barMs;
  const clicks: MidiEvent[] = [];
  const click = (t: number, accent: boolean) => {
    const n = accent ? 76 : 77;
    clicks.push({ t, data: [0x99, n, accent ? 120 : 85] }, { t: t + 40, data: [0x89, n, 0] });
  };
  if (o.countIn) for (let b = 0; b < o.beatsPerBar; b++) click(t0 - o.barMs + b * beatMs, b === 0);
  if (o.metronome) for (let b = 0; b < o.bars * o.beatsPerBar; b++) click(t0 + b * beatMs, b % o.beatsPerBar === 0);
  o.send(clicks);
  eng.command({ type: 'loop', section: o.section, at: t0 }, o.rustNow());

  const messages: TimedMessage[] = [];
  const unlisten = await listen<{ t: number; data: number[] }>('midi-in', (e) => {
    const k = (e.payload.data[0] ?? 0) & 0xf0;
    if (k === 0x80 || k === 0x90) messages.push({ t: e.payload.t, data: e.payload.data });
  });

  let resolve: (m: TimedMessage[] | null) => void = () => undefined;
  const finished = new Promise<TimedMessage[] | null>((r) => (resolve = r));
  let done = false;
  const finish = (cancel: boolean) => {
    if (done) return;
    done = true;
    clearInterval(timer);
    unlisten();
    const now = o.rustNow();
    eng.command({ type: 'stop' }, now);
    eng.command({ type: 'unloop' }, now);
    if (o.replace) eng.command({ type: 'mute', part: o.part.id, muted: false }, now);
    eng.command({ type: 'config', config: prev }, now);
    void o.pushThru();
    resolve(cancel ? null : messages);
  };
  const timer = setInterval(() => {
    const now = o.rustNow();
    if (now < t0) o.say(`Count-in… ${Math.ceil((t0 - now) / beatMs)}`);
    else if (now < end) o.say(`Recording: bar ${Math.floor((now - t0) / o.barMs) + 1} of ${o.bars}`);
    else finish(false);
  }, 40);
  return { t0, finished, cancel: () => finish(true) };
}
