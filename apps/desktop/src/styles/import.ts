/** Import Yamaha style files into the player's own library (never into the bundled styles). */
import { importYamahaStyle, validateStyle, YAMAHA_STYLE_EXTENSIONS } from '@ekidongo/engine';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { listStyleFiles, readMidiFile, saveUserStyle } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { $, say } from '../ui/dom.ts';
import { catalog, catalogChanged, markChecked } from './catalog.ts';

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const folderName = (path: string) => path.split(/[\\/]/).slice(-2, -1)[0] ?? '';
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Import Yamaha style files into the player's library. In one batch, the same file found twice (a
 * copy in another folder) is imported once, and two different files with the same name both stay,
 * the second named after its folder: "HappyReggae.S655 (PIUS)".
 */
export async function importStyleFiles(paths: string[]) {
  const msg = $('importMsg');
  const seen = new Map<string, Uint8Array>();
  let ok = 0;
  let copies = 0;
  const failed: string[] = [];
  for (const [i, path] of paths.entries()) {
    const file = baseName(path);
    say(msg, `Importing ${i + 1} of ${paths.length}: ${file}`);
    try {
      const bytes = await readMidiFile(path);
      const { style } = importYamahaStyle(bytes, file);
      const earlier = seen.get(style.id);
      if (earlier && sameBytes(earlier, bytes)) { copies++; continue; }
      if (earlier) {
        const folder = folderName(path);
        style.id = `${style.id.slice(0, 60 - slug(folder).length)}-${slug(folder) || 'copy'}`.slice(0, 64).replace(/-+$/, '');
        style.name = `${style.name} (${folder || 'copy'})`;
      }
      seen.set(style.id, bytes);
      const r = validateStyle(style);
      if (!r.ok) throw new Error(r.errors[0]);
      await saveUserStyle(r.style.id, JSON.stringify(r.style));
      const at = catalog.styles.findIndex((s) => s.id === r.style.id);
      if (at >= 0) catalog.styles[at] = r.style;
      else catalog.styles.push(r.style);
      markChecked(r.style);
      ok++;
    } catch (e) {
      failed.push(`${file} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  say(msg, `Imported ${ok} style${ok === 1 ? '' : 's'} into "Yamaha (yours)".` +
    (copies ? ` ${copies} duplicate cop${copies === 1 ? 'y was' : 'ies were'} skipped.` : '') +
    (failed.length ? ` Not imported: ${failed.slice(0, 3).join('; ')}${failed.length > 3 ? '…' : ''}` : ''), failed.length === 0);
  catalogChanged();
  return { ok, copies, failed };
}

async function pickFiles(): Promise<void> {
  try {
    const picked = await openDialog({ multiple: true, directory: false, filters: [{ name: 'Yamaha styles', extensions: [...YAMAHA_STYLE_EXTENSIONS] }] });
    const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
    if (paths.length) await importStyleFiles(paths);
  } catch (e) {
    reportError(e, { step: 'import-yamaha' });
    $('importMsg').textContent = `Import failed: ${String(e)}`;
  }
}

async function pickFolder(): Promise<void> {
  const msg = $('importMsg');
  try {
    const dir = await openDialog({ directory: true, multiple: false });
    if (typeof dir !== 'string') return;
    const paths = await listStyleFiles(dir);
    if (!paths.length) return say(msg, 'No Yamaha style files in that folder.');
    await importStyleFiles(paths);
  } catch (e) {
    reportError(e, { step: 'import-yamaha-folder' });
    msg.textContent = `Import failed: ${String(e)}`;
  }
}

export function initStyleImport(): void {
  $('importYamaha').addEventListener('click', () => void pickFiles());
  $('importYamahaFolder').addEventListener('click', () => void pickFolder());
}
