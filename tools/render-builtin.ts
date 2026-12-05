/**
 * Renders styles through the built-in sound engine (spessasynth + a SoundFont) to WAV, offline, with
 * the same ArrangerEngine the app runs: a check of the built-in sound without a keyboard or speakers.
 *
 *   node tools/render-builtin.ts <soundfont.sf2|sf3> <out-dir> [style-id | Yamaha style file ...] [--bars 8]
 *
 * Plays Intro 1, a chord progression over Main A then Main B (with a fill), and Ending 1.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { audioToWav, SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';
import { ArrangerEngine, importYamahaStyle, makeChord, validateStyle, type MidiEvent, type Style } from '../packages/engine/src/index.ts';

const RATE = 44100;
const BLOCK = 128;

function loadStyles(): Style[] {
  const root = resolve(import.meta.dirname, '../packages/styles');
  const out: Style[] = [];
  for (const dir of ['live', 'prototype']) {
    for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith('.json'))) {
      const r = validateStyle(JSON.parse(readFileSync(join(root, dir, f), 'utf8')));
      if (r.ok) out.push(r.style);
    }
  }
  return out;
}

/** The arrangement to play, as [time in ms from start, action]. */
function script(style: Style, bars: number): { at: number; run: (e: ArrangerEngine, t: number) => void }[] {
  const barMs = (60000 / style.tempo) * 4 * (style.timeSignature[0] / style.timeSignature[1]);
  const prog = [[0, ''], [5, ''], [7, ''], [9, 'm']] as const; // C F G Am
  const steps: { at: number; run: (e: ArrangerEngine, t: number) => void }[] = [];
  steps.push({ at: 0, run: (e, t) => { e.command({ type: 'chord', chord: makeChord(0, '') }, t); e.command({ type: 'intro', n: 1 }, t); } });
  for (let b = 0; b < bars; b++) {
    const [root, q] = prog[b % prog.length]!;
    steps.push({ at: (b + 2) * barMs - 30, run: (e, t) => e.command({ type: 'chord', chord: makeChord(root, q) }, t) });
  }
  steps.push({ at: (2 + bars / 2) * barMs - barMs / 2, run: (e, t) => e.command({ type: 'main', id: 'mainB' }, t) });
  steps.push({ at: (2 + bars) * barMs - barMs / 2, run: (e, t) => e.command({ type: 'ending', n: 1 }, t) });
  return steps;
}

async function render(style: Style, bank: ReturnType<typeof SoundBankLoader.fromArrayBuffer>, bars: number): Promise<Float32Array[]> {
  const synth = new SpessaSynthProcessor(RATE);
  await synth.ready; // the Vorbis decoder for SF3 samples
  synth.soundBankManager.addSoundBank(bank, 'main');
  const engine = new ArrangerEngine(style, { syncStart: false }, 0);
  const steps = script(style, bars);
  const barMs = (60000 / style.tempo) * 4 * (style.timeSignature[0] / style.timeSignature[1]);
  const totalMs = (bars + 6) * barMs + 3000;
  const L = new Float32Array(Math.ceil((totalMs / 1000) * RATE));
  const R = new Float32Array(L.length);
  let stepIndex = 0;
  const send = (evs: MidiEvent[]) => {
    for (const ev of evs) synth.processMessage(ev.data, 0, { time: Math.max(0, ev.t / 1000) });
  };
  for (let i = 0; i < L.length; i += BLOCK) {
    const t = (i / RATE) * 1000;
    while (stepIndex < steps.length && steps[stepIndex]!.at <= t) steps[stepIndex++]!.run(engine, t);
    send(engine.tick(t));
    synth.process(L, R, i, Math.min(BLOCK, L.length - i));
  }
  return [L, R];
}

const args = process.argv.slice(2);
const barsAt = args.indexOf('--bars');
const bars = barsAt >= 0 ? Number(args.splice(barsAt, 2)[1]) : 8;
const [sfPath, outDir, ...ids] = args;
if (!sfPath || !outDir) {
  console.error('usage: node tools/render-builtin.ts <soundfont> <out-dir> [style-id ...] [--bars 8]');
  process.exit(1);
}
const buf = readFileSync(sfPath);
const bank = SoundBankLoader.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const files = ids.filter((x) => /\.(sty|prs|sst|bcs|fps)$/i.test(x));
const named = ids.filter((x) => !files.includes(x));
const styles = [
  ...(named.length || !files.length ? loadStyles().filter((s) => named.length === 0 || named.includes(s.id)) : []),
  ...files.map((f) => importYamahaStyle(readFileSync(f), basename(f)).style),
];
mkdirSync(outDir, { recursive: true });
for (const style of styles) {
  const t0 = performance.now();
  const audio = await render(style, bank, bars);
  writeFileSync(join(outDir, `${style.id}.wav`), Buffer.from(audioToWav(audio, RATE)));
  console.log(`${style.id}: ${(audio[0]!.length / RATE).toFixed(1)} s rendered in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
