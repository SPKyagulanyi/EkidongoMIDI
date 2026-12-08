/**
 * A chord chart played by a style, as a take, without waiting for it in real time: the engine runs on
 * a simulated clock and every event is recorded. Saved with takeToSmf, it is the backing track as a
 * MIDI file (Band-in-a-Box's "save as MIDI").
 */
import { ArrangerEngine, type EngineConfig } from '../play/engine.ts';
import { midiOnly } from '../play/loop-events.ts';
import type { MidiEvent } from '../play/player.ts';
import type { SongChart } from '../song/chart.ts';
import type { Style } from '../style/schema.ts';
import { TakeRecorder, type Take } from './take.ts';

const STEP_MS = 10;
const LEAD_MS = 100;
/** Longest song rendered (a chart with a mistake can't loop for ever). */
const MAX_MS = 60 * 60 * 1000;

export interface SongTakeOptions {
  name: string;
  recordedAt: Date;
  config?: Partial<EngineConfig>;
  /** The live setup (voices, mixer) to start with, instead of the style's own. */
  setup?: readonly MidiEvent[];
}

export function renderSongTake(style: Style, chart: SongChart, o: SongTakeOptions): Take | null {
  const engine = new ArrangerEngine(style, { ...o.config, syncStart: false }, 0);
  engine.tick(0); // the constructor's setup, replaced by the snapshot below
  const rec = new TakeRecorder();
  const channelNames = Object.fromEntries(style.parts.map((p) => [p.channel - 1, p.name]));
  rec.begin({ now: 0, setup: o.setup ?? engine.setupSnapshot(0), bpm: chart.tempo ?? style.tempo, timeSignature: style.timeSignature, channelNames });
  engine.command({ type: 'song', chart, at: LEAD_MS }, 0);
  let t = 0;
  do {
    t += STEP_MS;
    rec.add(midiOnly(engine.tick(t))); // audio loops have no MIDI to write
  } while ((engine.status(t).running || t < LEAD_MS * 2) && t < MAX_MS);
  return rec.finish(t, o.name, o.recordedAt);
}
