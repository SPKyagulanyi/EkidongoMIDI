/**
 * Renders a take to a WAV file with the built-in sound (spessasynth), off the main thread so the
 * band keeps playing while it works.
 */
import { audioToWav, SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';

export interface RenderRequest {
  events: { t: number; data: number[] }[];
  durationMs: number;
  soundfont: ArrayBuffer;
}
export type RenderReply = { progress: number } | { wav: ArrayBuffer } | { error: string };

const RATE = 44100;
/** Reverb and release tails after the last note. */
const TAIL_S = 2.5;
const BLOCK = 128;

self.onmessage = async (e: MessageEvent<RenderRequest>) => {
  const reply = (r: RenderReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);
  try {
    const { events, durationMs, soundfont } = e.data;
    const synth = new SpessaSynthProcessor(RATE);
    synth.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(soundfont), 'main');
    await synth.ready;
    const total = Math.ceil((durationMs / 1000 + TAIL_S) * RATE);
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let pos = 0;
    const renderTo = (end: number) => {
      while (pos < end) {
        const n = Math.min(BLOCK, end - pos);
        synth.process(left, right, pos, n);
        pos += n;
      }
    };
    let lastReport = 0;
    for (const ev of events) {
      renderTo(Math.min(total, Math.round((ev.t / 1000) * RATE)));
      synth.processMessage(ev.data);
      if (pos - lastReport > RATE * 5) { lastReport = pos; reply({ progress: pos / total }); }
    }
    renderTo(total);
    const wav = audioToWav([left, right], RATE, { normalizeAudio: true });
    reply({ wav }, [wav]);
  } catch (err) {
    reply({ error: String(err) });
  }
};
