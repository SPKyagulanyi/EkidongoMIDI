/**
 * Plugin instruments in the app: keeps one plugin instance per style part the player sent to a
 * plugin, gives the bridge the split (those parts' events go to the plugin host, not the keyboard),
 * keeps each instance's sound, and puts the parts back on the keyboard if the host stops.
 *
 * Instances stay loaded once made (switching back to a style is instant); a part plays on the
 * keyboard's sound until its plugin is ready.
 */
import type { MidiEvent } from '@ekidongo/engine';
import { app } from '../app.ts';
import { logEvent, onPanic, rustNow, setPluginSplit } from '../bridge.ts';
import { KEYS } from '../storage.ts';
import { PluginHost } from './client.ts';
import { assign, loadAssignments, splitEvents, type Assignment, type Assignments } from './routing.ts';

export interface Slot {
  id: number;
  style: string;
  part: string;
  a: Assignment;
  state: 'loading' | 'ready' | 'failed';
  error?: string;
  windowOpen: boolean;
}

export const host = new PluginHost();
let assignments: Assignments = loadAssignments(localStorage.getItem(KEYS.pluginParts));
const slots = new Map<string, Slot>();
let routes = new Map<number, number>();
let nextId = 1;
const listeners: (() => void)[] = [];
/** Set when the host stopped on its own; cleared when the player starts it again. */
export let stoppedMessage = '';

const keyOf = (style: string, part: string) => `${style}/${part}`;
const changed = () => listeners.forEach((f) => f());
export const onPluginsChanged = (f: () => void) => void listeners.push(f);

export const assignmentsFor = (style: string): Record<string, Assignment> => assignments[style] ?? {};
export const slotFor = (style: string, part: string): Slot | undefined => slots.get(keyOf(style, part));

function save(): void {
  localStorage.setItem(KEYS.pluginParts, JSON.stringify(assignments));
}

/** Send a part to a plugin (or back to the keyboard's sound with null). */
export function setAssignment(style: string, part: string, a: Assignment | null): void {
  assignments = assign(assignments, style, part, a);
  save();
  refresh();
}

async function makeInstance(slot: Slot): Promise<void> {
  try {
    await host.load(slot.id, slot.a.path, slot.a.plugin);
    if (slot.a.state) await host.restore(slot.id, slot.a.state).catch((e: unknown) => logEvent('warn', `plugin sound not restored: ${String(e)}`));
    slot.state = 'ready';
  } catch (e) {
    slot.state = 'failed';
    slot.error = e instanceof Error ? e.message : String(e);
    logEvent('warn', `plugin ${slot.a.name} for ${slot.style}/${slot.part}: ${slot.error}`);
  }
  refresh();
}

/** Make the instances the current style needs and work out which channels go to the host. */
export function refresh(): void {
  const style = app.engine?.style;
  // Instances whose part was set back to the keyboard (or to another plugin) go.
  for (const [k, s] of slots) {
    const a = assignments[s.style]?.[s.part];
    if (!a || a.path !== s.a.path || a.plugin !== s.a.plugin) {
      slots.delete(k);
      void host.unload(s.id).catch(() => undefined);
    }
  }
  const next = new Map<number, number>();
  if (style && !stoppedMessage) {
    for (const p of style.parts) {
      const a = assignments[style.id]?.[p.id];
      if (!a) continue;
      let slot = slots.get(keyOf(style.id, p.id));
      if (!slot) {
        slot = { id: nextId++, style: style.id, part: p.id, a, state: 'loading', windowOpen: false };
        slots.set(keyOf(style.id, p.id), slot);
        void makeInstance(slot);
      }
      if (slot.state === 'ready') next.set(p.channel - 1, slot.id);
    }
  }
  const routesChanged = next.size !== routes.size || [...next].some(([c, id]) => routes.get(c) !== id);
  if (routesChanged) {
    // Parts leaving the plugin (or the keyboard) must not leave notes hanging on the other side.
    if (routes.size) host.panic();
    routes = next;
    app.engine?.resendSetup(rustNow() + 1);
  }
  changed();
}

/** Keep the sound chosen in an instance's window with its part. */
export async function keepSound(slot: Slot): Promise<void> {
  const data = await host.save(slot.id).catch(() => null);
  if (!data || data === slot.a.state) return;
  slot.a = { ...slot.a, state: data };
  assignments = assign(assignments, slot.style, slot.part, slot.a);
  save();
}

export async function openWindow(slot: Slot, title: string): Promise<void> {
  await host.showWindow(slot.id, title);
  slot.windowOpen = true;
  changed();
}

function split(events: MidiEvent[]): MidiEvent[] {
  if (!routes.size) return events;
  const { midi, plugin } = splitEvents(events, routes);
  if (plugin.length) {
    host.events(plugin).catch((e: unknown) => logEvent('warn', `plugin events not sent: ${String(e)}`));
  }
  return midi;
}

/** Start again after the host stopped. */
export function restartPlugins(): void {
  stoppedMessage = '';
  refresh();
}

/** The speaker's delay the plugins need allowed for (0 while none plays). */
export const pluginLatencyMs = (): number => (routes.size ? host.latencyMs : 0);

export function initPlugins(): void {
  setPluginSplit(split);
  onPanic(() => host.panic());
  host.onWindowClosed = (id) => {
    const slot = [...slots.values()].find((s) => s.id === id);
    if (!slot) return;
    slot.windowOpen = false;
    void keepSound(slot).then(changed);
  };
  host.onExit = (lastScan) => {
    const had = slots.size > 0;
    slots.clear();
    routes = new Map();
    app.engine?.resendSetup(rustNow() + 1);
    if (had || lastScan) {
      stoppedMessage = lastScan ? `The plugin host stopped while looking at ${lastScan}.` : 'A plugin stopped working, so its parts are back on the keyboard\'s own sound.';
      logEvent('warn', stoppedMessage);
    }
    changed();
  };
  // Follow the style; keep the sound of open windows every few seconds (it is lost if the app closes).
  let styleId = '';
  window.setInterval(() => {
    const id = app.engine?.style.id ?? '';
    if (id !== styleId) {
      styleId = id;
      refresh();
    }
  }, 250);
  window.setInterval(() => {
    for (const s of slots.values()) if (s.windowOpen) void keepSound(s);
  }, 10000);
}
