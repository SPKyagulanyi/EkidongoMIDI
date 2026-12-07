/**
 * What the desktop's Rust pass-through sends for one keyboard message (keep in step with
 * apps/desktop/src-tauri/src/thru.rs `on_input`). The recorder uses it to capture the right hand,
 * which never goes through the engine on the desktop.
 */
import type { EngineConfig } from '../play/engine-types.ts';
import type { MidiEvent } from '../play/player.ts';

type ThruConfig = Pick<EngineConfig, 'splitPoint' | 'splitEnabled' | 'chordMode' | 'rightChannel' | 'layerChannel' | 'layerOn'>;

export function thruEvents(data: readonly number[], t: number, cfg: ThruConfig): MidiEvent[] {
  const [status = 0, d1 = 0, d2 = 0] = data;
  if (status >= 0xf0 || data.length < 3) return [];
  const kind = status & 0xf0;
  const right = cfg.rightChannel - 1;
  const layer = cfg.layerChannel - 1;
  if (kind === 0x80 || kind === 0x90) {
    const split = cfg.splitEnabled && cfg.chordMode !== 'fullKeyboard';
    if (split && d1 < cfg.splitPoint) return [];
    const on = kind === 0x90 && d2 > 0;
    const s = on ? 0x90 : 0x80;
    const v = on ? d2 : 0;
    const out: MidiEvent[] = [{ t, data: [s | right, d1, v] }];
    if (cfg.layerOn || !on) out.push({ t, data: [s | layer, d1, v] });
    return out;
  }
  if (kind === 0xb0 && d1 !== 122) return [{ t, data: [0xb0 | right, d1, d2] }, { t, data: [0xb0 | layer, d1, d2] }];
  return [];
}
