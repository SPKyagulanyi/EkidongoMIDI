/** Takes on disk (the app's recordings folder, one JSON file each) and exported files. */
import { invoke } from '@tauri-apps/api/core';
import { parseTake, type Take } from '@ekidongo/engine';

export interface StoredTake {
  file: string;
  take: Take;
}

/** File name for a new take, from when it was recorded: take-20261207-201530.json. */
export function takeFileName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `take-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`;
}

/** Every saved take, newest first; damaged files are skipped. */
export async function loadTakes(): Promise<StoredTake[]> {
  const files = await invoke<{ file: string; modified: number }[]>('list_recordings');
  const out: StoredTake[] = [];
  for (const { file } of files) {
    try {
      const take = parseTake(JSON.parse(await invoke<string>('read_recording', { file })));
      if (take) out.push({ file, take });
    } catch { /* a damaged file stays on disk but is not listed */ }
  }
  return out;
}

export const saveTake = (file: string, take: Take) => invoke<void>('save_recording', { file, json: JSON.stringify(take) });
export const deleteTake = (file: string) => invoke<void>('delete_recording', { file });

/** Write an exported file where the player chose (bytes go raw, not as JSON). */
export const writeExport = (path: string, bytes: Uint8Array | ArrayBuffer) =>
  invoke<void>('write_export_file', bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { headers: { path: encodeURIComponent(path) } });
