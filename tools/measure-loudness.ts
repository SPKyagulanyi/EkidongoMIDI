/**
 * Renders every style's Main A (8 bars, C F G Am) through the built-in sound to WAV, for measuring how
 * loud styles are against each other (for example with ffmpeg's ebur128 filter). Writes styles.json
 * next to the output folder with each style's parts and Main A, for comparing against the notes.
 *
 *   node tools/measure-loudness.ts <soundfont.sf2|sf3> <out-dir> <folder of saved style JSON>
 *
 * Finding (Dec 2026): through MuseScore General, 191 of 211 styles were within 3 dB; on the FP-30X,
 * percussion-only styles were about 10 dB quieter. Loudness depends on the sound source, so the app
 * has a per-style volume instead of an automatic level.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audioToWav, SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';
import { ArrangerEngine, makeChord, validateStyle, type MidiEvent, type Style } from '../packages/engine/src/index.ts';

const RATE = 44100, BLOCK = 128, BARS = 8;
const [sfPath, outDir, userDir] = process.argv.slice(2);
const styles: Style[] = [];
const repo = join(import.meta.dirname, '../packages/styles');
for (const dir of [join(repo, 'live'), join(repo, 'prototype'), userDir!]) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const r = validateStyle(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    if (r.ok) styles.push(r.style);
  }
}
const buf = readFileSync(sfPath!);
const bank = SoundBankLoader.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const rows: unknown[] = [];
for (const style of styles) {
  const barMs = (60000 / style.tempo) * 4 * (style.timeSignature[0] / style.timeSignature[1]);
  const synth = new SpessaSynthProcessor(RATE);
  await synth.ready;
  synth.soundBankManager.addSoundBank(bank, 'main');
  const engine = new ArrangerEngine(style, { syncStart: false }, 0);
  const prog = [[0, ''], [5, ''], [7, ''], [9, 'm']] as const;
  const totalMs = (BARS + 1) * barMs;
  const L = new Float32Array(Math.ceil((totalMs / 1000) * RATE)), R = new Float32Array(L.length);
  const send = (evs: MidiEvent[]) => { for (const ev of evs) synth.processMessage(ev.data, 0, { time: Math.max(0, ev.t / 1000) }); };
  engine.command({ type: 'chord', chord: makeChord(0, '') }, 0);
  engine.command({ type: 'main', id: 'mainA' }, 0);
  engine.command({ type: 'start' }, 0);
  let bar = 0;
  for (let i = 0; i < L.length; i += BLOCK) {
    const t = (i / RATE) * 1000;
    if (t >= bar * barMs - 30 && bar < BARS) { const [r, q] = prog[bar % 4]!; engine.command({ type: 'chord', chord: makeChord(r, q) }, t); bar++; }
    send(engine.tick(t));
    synth.process(L, R, i, Math.min(BLOCK, L.length - i));
  }
  // Skip the first half bar (start-up) in the measurement file.
  const skip = Math.floor((barMs / 2000) * RATE);
  writeFileSync(join(outDir!, `${style.id}.wav`), Buffer.from(audioToWav([L.subarray(skip), R.subarray(skip)], RATE)));
  rows.push({ id: style.id, name: style.name, parts: style.parts.map((p) => ({ id: p.id, role: p.role, volume: p.volume, program: p.program, bank: p.bankMsb })), tempo: style.tempo, ts: style.timeSignature, mainA: style.sections.mainA });
  process.stdout.write('.');
}
writeFileSync(join(outDir!, '..', 'styles.json'), JSON.stringify(rows));
console.log(`\n${styles.length} styles`);
