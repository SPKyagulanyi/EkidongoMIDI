/** The player's own voices (right, layer, left): their channels, the MIDI that sets them up, and Reset sound. */
import type { EngineCommand, EngineConfig, VoiceSlot } from './engine-types.ts';
import type { ChannelMix } from './mix.ts';
import { mixEvents, type MixState } from './mix-state.ts';
import type { MidiEvent } from './player.ts';

/** 0-based MIDI channel of a voice slot. */
export function voiceChannel(c: EngineConfig, slot: VoiceSlot): number {
  return (slot === 'right' ? c.rightChannel : slot === 'layer' ? c.layerChannel : c.leftChannel) - 1;
}

/** Bank select, program, volume and mix for one voice. */
export function voiceSetup(c: EngineConfig, slot: VoiceSlot, mix: ChannelMix, t: number): MidiEvent[] {
  const ch = voiceChannel(c, slot);
  const v = c.voices[slot];
  return [
    { t, data: [0xb0 | ch, 0, 0] },
    { t, data: [0xb0 | ch, 32, 0] },
    { t, data: [0xc0 | ch, v.program] },
    { t, data: [0xb0 | ch, 7, v.volume] },
    ...mixEvents(ch, mix, t),
  ];
}

type VoiceCommand = Extract<EngineCommand, { type: 'voice' }>;

/**
 * Change one voice (sound, volume, mix). A new sound sends the whole setup; the same sound sends only
 * what changed, so a fader drag never re-sends the program change. Returns the new config and the MIDI.
 */
export function changeVoice(c: EngineConfig, mix: MixState, cmd: VoiceCommand, now: number): { config: EngineConfig; events: MidiEvent[] } {
  const cur = c.voices[cmd.slot];
  const next = {
    program: cmd.program === undefined ? cur.program : Math.max(0, Math.min(127, cmd.program)),
    volume: cmd.volume === undefined ? cur.volume : Math.max(0, Math.min(127, Math.round(cmd.volume))),
  };
  const config = { ...c, voices: { ...c.voices, [cmd.slot]: next } };
  if (cmd.program !== undefined && cmd.program !== cur.program) {
    if (cmd.mix) mix.setVoiceMix(cmd.slot, cmd.mix);
    return { config, events: voiceSetup(config, cmd.slot, mix.voiceMix[cmd.slot], now) };
  }
  const ch = voiceChannel(config, cmd.slot);
  const events: MidiEvent[] = [];
  if (cmd.volume !== undefined) events.push({ t: now, data: [0xb0 | ch, 7, next.volume] });
  if (cmd.mix) events.push(...mixEvents(ch, mix.setVoiceMix(cmd.slot, cmd.mix), now));
  return { config, events };
}

/** Reset sound on all 16 channels: sustain off, All Sound Off, All Notes Off, Reset All Controllers. */
export function silenceAll(now: number): MidiEvent[] {
  const out: MidiEvent[] = [];
  for (let ch = 0; ch < 16; ch++) {
    for (const [cc, v] of [[64, 0], [120, 0], [123, 0], [121, 0]] as const) out.push({ t: now, data: [0xb0 | ch, cc, v] });
  }
  return out;
}
