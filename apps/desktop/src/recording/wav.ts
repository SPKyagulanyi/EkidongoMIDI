/** Save a take as audio: rendered with the built-in sound (the same SoundFont the app plays). */
import type { Take } from '@ekidongo/engine';
import { builtinSoundfontStatus, readSoundfont } from '../bridge.ts';
import { KEYS } from '../storage.ts';
import type { RenderReply, RenderRequest } from './wav-worker.ts';

export async function renderWav(take: Take, progress: (fraction: number) => void): Promise<ArrayBuffer> {
  const custom = localStorage.getItem(KEYS.soundfont);
  if (!custom && !(await builtinSoundfontStatus()).installed) {
    throw new Error('Saving audio needs the built-in sound: install it in Settings, Sound.');
  }
  const soundfont = await readSoundfont(custom);
  const worker = new Worker(new URL('./wav-worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<RenderReply>) => {
        const r = e.data;
        if ('progress' in r) progress(r.progress);
        else if ('wav' in r) resolve(r.wav);
        else reject(new Error(r.error));
      };
      worker.onerror = (e) => reject(new Error(e.message));
      const req: RenderRequest = { events: take.events, durationMs: take.durationMs, soundfont };
      worker.postMessage(req, [soundfont]);
    });
  } finally {
    worker.terminate();
  }
}
