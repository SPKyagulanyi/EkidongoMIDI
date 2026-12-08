/**
 * Recorder › 4. Audio loop: choose a WAV, find its hits, say how many bars it lasts and which
 * sections play it, and add it to the style being edited (Undo and Save work as for recorded parts).
 */
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  detectOnsets, guessLoopBars, loopTempo, SECTION_IDS, withAudioLoop, withoutAudioLoop,
  type AudioPart, type SectionId, type Style,
} from '@ekidongo/engine';
import { importLoopAudio } from '../../bridge.ts';
import { loops } from '../../loops/host.ts';
import './audio-loop.css';

export interface LoopPanelContext {
  working(): Style | null;
  change(next: Style): void;
  /** The section chosen in "2. What to record". */
  section(): SectionId;
  sectionLabel(id: SectionId): string;
}

interface Pending {
  file: string;
  name: string;
  duration: number;
  slices: number[];
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const BAR_CHOICES = [1, 2, 4, 8, 16];

/** One channel of samples: the average of the loop's channels. */
function mono(b: AudioBuffer): Float32Array {
  const out = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i]! += d[i]! / b.numberOfChannels;
  }
  return out;
}

const baseName = (path: string) => (path.split(/[\\/]/).pop() ?? 'Loop').replace(/\.[^.]+$/, '').slice(0, 40) || 'Loop';

export function initLoopPanel(ctx: LoopPanelContext) {
  let pending: Pending | null = null;
  const msg = (text: string) => ($('loopMsg').textContent = text);

  function describe(): void {
    const w = ctx.working();
    if (!pending || !w) return;
    const bars = Number($<HTMLSelectElement>('loopBars').value);
    const bpm = loopTempo(pending.duration, bars, w);
    $('loopInfo').textContent = `${pending.name}: ${pending.duration.toFixed(2)} s, ${pending.slices.length} hits found. ` +
      `As ${bars} bar${bars > 1 ? 's' : ''} its tempo is ${Math.round(bpm)} BPM; it will follow the band's tempo (this style: ${Math.round(w.tempo)} BPM).`;
  }

  function showPending(): void {
    const w = ctx.working();
    $('loopNew').hidden = !pending || !w;
    if (!pending || !w) return;
    const guess = guessLoopBars(pending.duration, w);
    $('loopBars').replaceChildren(...BAR_CHOICES.map((b) => new Option(`${b} bar${b > 1 ? 's' : ''}`, String(b), false, b === guess)));
    const chosen = ctx.section();
    $('loopSections').replaceChildren(...SECTION_IDS.filter((id) => w.sections[id]).map((id) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = id;
      box.checked = id === chosen || (id.startsWith('main') && chosen.startsWith('main'));
      const label = document.createElement('label');
      label.className = 'check';
      label.append(box, ` ${ctx.sectionLabel(id)}`);
      return label;
    }));
    describe();
  }

  async function choose(): Promise<void> {
    if (!ctx.working()) return;
    const path = await openDialog({ title: 'Choose a percussion loop', filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
    if (typeof path !== 'string') return;
    msg('Reading the loop…');
    try {
      const file = await importLoopAudio(path);
      loops.context();
      const audio = await loops.load(file);
      if (!audio) throw new Error('This WAV file could not be read.');
      if (audio.duration < 0.5 || audio.duration > 60) throw new Error('A loop should last between half a second and a minute.');
      pending = { file, name: baseName(path), duration: audio.duration, slices: detectOnsets(mono(audio), audio.sampleRate) };
      msg('');
      showPending();
    } catch (e) {
      pending = null;
      showPending();
      msg(String(e instanceof Error ? e.message : e));
    }
  }

  function add(): void {
    const w = ctx.working();
    if (!w || !pending) return;
    const sections = [...document.querySelectorAll<HTMLInputElement>('#loopSections input:checked')].map((b) => b.value as SectionId);
    if (!sections.length) return void msg('Tick at least one section.');
    const bars = Number($<HTMLSelectElement>('loopBars').value);
    const taken = new Set([...w.parts.map((p) => p.id), ...(w.audioParts ?? []).map((a) => a.id)]);
    let n = 1;
    while (taken.has(`loop-${n}`)) n++;
    const part: AudioPart = { id: `loop-${n}`, name: pending.name, file: pending.file, sourceTempo: loopTempo(pending.duration, bars, w), slices: pending.slices, volume: 100 };
    ctx.change(withAudioLoop(w, part, pending.duration, bars, sections));
    msg(`Added "${part.name}" to ${sections.map(ctx.sectionLabel).join(', ')}. Press ▶ Play section to hear it.`);
    pending = null;
    showPending();
  }

  /** The style's loops, with where they play and a Remove button. */
  function render(): void {
    const w = ctx.working();
    const list = w?.audioParts ?? [];
    $('loopList').replaceChildren(...list.map((a) => {
      const where = SECTION_IDS.filter((id) => w!.sections[id]?.phrases[a.id]?.length).map(ctx.sectionLabel).join(', ') || 'no section';
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = `${a.name} · ${a.slices.length} hits · plays in ${where}`;
      const remove = document.createElement('button');
      remove.className = 'secondary mini';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove the audio loop ${a.name}`);
      remove.addEventListener('click', () => {
        const cur = ctx.working();
        if (cur) ctx.change(withoutAudioLoop(cur, a.id));
        msg(`Removed "${a.name}".`);
      });
      li.append(text, remove);
      return li;
    }));
  }

  $('loopChoose').addEventListener('click', () => void choose());
  $('loopBars').addEventListener('change', describe);
  $('loopAdd').addEventListener('click', add);
  $('loopCancel').addEventListener('click', () => { pending = null; showPending(); msg(''); });

  return { render, reset: () => { pending = null; showPending(); msg(''); } };
}
