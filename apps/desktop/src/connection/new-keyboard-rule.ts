/**
 * What to do when a MIDI device is plugged in (pure, so it is tested on its own). Like MainStage and
 * Cubase, a new keyboard is offered, not taken by surprise: the player decides in Settings whether
 * the app asks, switches by itself, or leaves it.
 */
export type SwitchMode = 'ask' | 'auto' | 'off';
export const SWITCH_MODES: readonly SwitchMode[] = ['ask', 'auto', 'off'];

export interface PlugContext {
  /** Inputs that just appeared. */
  added: readonly string[];
  /** Every output Windows lists now. */
  outputs: readonly string[];
  /** The keyboard and sound in use ('' when nothing is connected). */
  input: string;
  output: string;
  controller: string;
  connected: boolean;
  bandRunning: boolean;
  mode: SwitchMode;
  /** The value that means "use the built-in sound". */
  builtin: string;
}

export type PlugDecision =
  | { action: 'none' }
  | { action: 'connect' | 'switch' | 'ask'; input: string; output: string };

/** Ports that are never a keyboard to play (Windows' own synth, loopback drivers). */
const NOT_A_KEYBOARD = /microsoft gs wavetable|loopmidi|loopbe|midi through|virtual/i;

export function decidePlugIn(c: PlugContext): PlugDecision {
  if (c.mode === 'off') return { action: 'none' };
  const input = c.added.find((n) => n !== c.input && n !== c.controller && !NOT_A_KEYBOARD.test(n));
  if (!input) return { action: 'none' };
  // A keyboard with its own sound (same name as an output, like a digital piano) plays through it;
  // a controller keyboard without sound keeps the current sound.
  const keep = c.output && (c.output === c.builtin || c.outputs.includes(c.output)) ? c.output : c.builtin;
  const output = c.outputs.includes(input) ? input : keep;
  if (!c.connected) return { action: 'connect', input, output };
  // Never switch under a playing band: offer instead.
  return { action: c.mode === 'auto' && !c.bandRunning ? 'switch' : 'ask', input, output };
}
