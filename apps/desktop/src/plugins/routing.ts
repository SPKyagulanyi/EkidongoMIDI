/**
 * Plugin instruments: which style parts play through a plugin, and splitting the band's events
 * between the keyboard's sound (MIDI) and the plugin host. Pure, so it is tested directly.
 *
 * A part is chosen per style (the same part id can be a bass in one style and a guitar in another).
 * Its notes, controllers and pitch bend go to the plugin; its bank and program changes are dropped
 * (the plugin keeps the sound chosen in its own window), and nothing of it reaches the keyboard.
 */
import type { MidiEvent } from '@ekidongo/engine';

export interface Assignment {
  /** The .clap file and the plugin's CLAP id in it. */
  path: string;
  plugin: string;
  name: string;
  /** The sound chosen in the plugin's window (its saved state, base64). */
  state?: string;
}

/** Assignments by style id, then part id. */
export type Assignments = Record<string, Record<string, Assignment>>;

/** An event for the plugin host: [instance, time, status, data1, data2]. */
export type PluginEvent = [number, number, number, number, number];

/** Controllers that change the sound bank: never sent to a plugin. */
const BANK = new Set([0, 32]);

/**
 * Split events: those on a routed channel (0-15 → instance id) go to the plugin, the rest stay
 * MIDI. SysEx and messages for other channels are untouched.
 */
export function splitEvents(events: readonly MidiEvent[], routes: ReadonlyMap<number, number>): { midi: MidiEvent[]; plugin: PluginEvent[] } {
  if (!routes.size) return { midi: [...events], plugin: [] };
  const midi: MidiEvent[] = [];
  const plugin: PluginEvent[] = [];
  for (const e of events) {
    const status = e.data[0] ?? 0;
    const id = status < 0xf0 ? routes.get(status & 0x0f) : undefined;
    if (id === undefined) {
      midi.push(e);
      continue;
    }
    const type = status & 0xf0;
    if (type === 0xc0 || (type === 0xb0 && BANK.has(e.data[1] ?? -1))) continue;
    plugin.push([id, e.t, status, e.data[1] ?? 0, e.data[2] ?? 0]);
  }
  return { midi, plugin };
}

/** Stored assignments, with anything malformed left out. */
export function loadAssignments(raw: string | null): Assignments {
  try {
    const v: unknown = JSON.parse(raw ?? '{}');
    if (!v || typeof v !== 'object') return {};
    const out: Assignments = {};
    for (const [style, parts] of Object.entries(v as Record<string, unknown>)) {
      if (!parts || typeof parts !== 'object') continue;
      for (const [part, a] of Object.entries(parts as Record<string, Partial<Assignment>>)) {
        if (typeof a?.path !== 'string' || typeof a.plugin !== 'string' || typeof a.name !== 'string') continue;
        (out[style] ??= {})[part] = { path: a.path, plugin: a.plugin, name: a.name, ...(typeof a.state === 'string' && { state: a.state }) };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** The assignments with one part changed (null: back to the keyboard's sound). */
export function assign(all: Assignments, style: string, part: string, a: Assignment | null): Assignments {
  const parts = { ...all[style] };
  if (a) parts[part] = a;
  else delete parts[part];
  const next = { ...all, [style]: parts };
  if (!Object.keys(parts).length) delete next[style];
  return next;
}
