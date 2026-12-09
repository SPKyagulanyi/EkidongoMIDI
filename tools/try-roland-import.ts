/**
 * Imports every Roland style file (.STL) in a folder and reports what came through.
 * For checking the importer against real files; the files themselves stay private.
 *   node tools/try-roland-import.ts <folder>
 */
import fs from 'node:fs';
import path from 'node:path';
import { importRolandStyle, validateStyle } from '../packages/engine/src/index.ts';

const dir = process.argv[2];
if (!dir) throw new Error('Usage: node tools/try-roland-import.ts <folder>');
for (const f of fs.readdirSync(dir).filter((f) => /\.stl$/i.test(f)).sort()) {
  try {
    const { style, warnings } = importRolandStyle(new Uint8Array(fs.readFileSync(path.join(dir, f))), f);
    const r = validateStyle(style);
    const sections = Object.entries(style.sections).map(([k, s]) => `${k}:${s.bars}`).join(' ');
    const notes = Object.values(style.sections).reduce((n, s) => n + Object.values(s.phrases).reduce((m, p) => m + p.length, 0), 0);
    console.log(`${r.ok ? 'ok ' : 'BAD'} ${style.name.padEnd(20)} ${String(style.tempo).padStart(3)} ${style.timeSignature.join('/')}  programs ${style.parts.map((p) => p.program).join(',')}  ${notes} notes  ${sections}${r.ok ? '' : `  ${r.errors[0]}`}  (${warnings.length} notes)`);
  } catch (e) {
    console.log(`ERR ${f}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
