/** The playing screen, redrawn every frame from the engine's status. */
import { gmName, noteName, type ChordMode, type EngineStatus } from '@ekidongo/engine';
import { app, status } from '../app.ts';
import { activeSetlist } from '../library.ts';
import { hasUpdate } from '../updates.ts';
import { $ } from '../ui/dom.ts';
import { isShowing } from '../ui/pages.ts';
import { computerKeys } from './keys.ts';
import { sectionName } from './section-names.ts';

const MODE_NAMES: Record<ChordMode, string> = { fingered: 'Fingered', onBass: 'Fingered On Bass', multi: 'Multi Finger', single: 'Single Finger', fullKeyboard: 'Full Keyboard' };
const KEYS_HELP = 'Keys: Space start/stop · A–D main · F fill · E ending · S styles · X mixer · V stage view · H harmony · R record · M computer keys · 1–8 registrations · PgUp/PgDn songs · ↑/↓ tempo · Esc reset';
const KEYS_HELP_PLAYING = "Playing from the computer keys: A–' notes (amber = chords) · Z/X octave · C/V velocity · Shift + A–D main, F fill, E ending, S styles, X mixer · Space start/stop · M keys off · Esc reset";

/** Other views drawn from the same status each frame (the stage view, the sheet). */
type Painter = (s: EngineStatus) => void;
const painters: Painter[] = [];
export const onFrame = (p: Painter) => void painters.push(p);

/**
 * The chord name in its card: long names (F#mMaj7/C#, C#7sus4/G#) shrink to fit instead of spilling
 * out. Measured only when the name or the card's size changes.
 */
let chordFit = { text: '', width: -1, height: -1 };
function fitChord(text: string): void {
  const chordEl = $('chord');
  const width = chordEl.clientWidth;
  const height = chordEl.clientHeight; // changes with the compact layout (computer keys shown)
  if (text === chordFit.text && width === chordFit.width && height === chordFit.height) return;
  chordFit = { text, width, height };
  chordEl.textContent = text;
  chordEl.style.fontSize = '';
  const need = chordEl.scrollWidth;
  if (need > width && width > 0) {
    chordEl.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(chordEl).fontSize) * (width / need) * 0.98)}px`;
  }
}

function sectionIdOf(b: HTMLButtonElement): string {
  const c = b.dataset.cmd;
  if (c === 'main') return b.dataset.id!;
  if (c === 'fill' || c === 'break') return c;
  return `${c}${b.dataset.n ?? ''}`;
}

function renderSections(s: EngineStatus): void {
  const has = new Set(s.available);
  document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => {
    const id = sectionIdOf(b);
    const isFill = id === 'fill';
    const available = isFill ? s.available.some((x) => x.startsWith('fill')) : has.has(id);
    b.disabled = !available;
    b.title = available ? '' : 'This style has no such section';
    const playing = s.running && (isFill ? s.section.startsWith('fill') : s.section === id);
    const queued = isFill ? s.queue.some((q) => q.startsWith('fill')) : s.queue.includes(id);
    b.classList.toggle('active', playing);
    b.classList.toggle('queued', !playing && queued);
    b.classList.toggle('selected', !s.running && b.dataset.id === s.lastMain);
  });
}

function renderSetlistStrip(): void {
  const { lib } = app;
  const list = activeSetlist(lib);
  $('setlistStrip').hidden = !list || list.entries.length === 0;
  if (!list || !list.entries.length) return;
  $('setlistName').textContent = `${list.name} · song ${lib.position + 1} of ${list.entries.length}`;
  $('songTitle').textContent = list.entries[lib.position]?.title ?? '';
  $<HTMLButtonElement>('prevSong').disabled = lib.position <= 0;
  $<HTMLButtonElement>('nextSong').disabled = lib.position >= list.entries.length - 1;
}

function renderPerform(s: EngineStatus): void {
  const engine = app.engine!;
  fitChord(s.chord);
  $('chordPad').hidden = !app.noKeyboard;
  const help = computerKeys.on ? KEYS_HELP_PLAYING : KEYS_HELP;
  if ($('keysHelp').textContent !== help) $('keysHelp').textContent = help;
  if (!hasUpdate()) $('portName').textContent = app.sound && !app.sound.running ? 'Click anywhere for sound' : app.connectedPort;
  $('modeName').textContent = MODE_NAMES[s.chordMode];
  $('splitName').textContent = noteName(engine.settings.splitPoint);
  $('splitInfo').hidden = s.chordMode === 'fullKeyboard';
  $('tempoLock').setAttribute('aria-pressed', String(app.tempoLock));
  const tempoInput = $<HTMLInputElement>('tempoInput');
  if (document.activeElement !== tempoInput) tempoInput.value = String(Math.round(s.tempo));
  const vol = s.styleVolume === 0 ? '0 dB' : `${s.styleVolume > 0 ? '+' : '−'}${Math.abs(s.styleVolume)} dB`;
  if ($('styleVolNum').textContent !== vol) $('styleVolNum').textContent = vol;
  $<HTMLButtonElement>('styleVolDown').disabled = s.styleVolume <= -24;
  $<HTMLButtonElement>('styleVolUp').disabled = s.styleVolume >= 12;
  $('nowLabel').textContent = s.fading ? `Fading ${s.fading}` : s.running ? 'Now playing' : s.syncStart ? 'Waiting for your left hand' : 'Stopped';
  $('section').textContent = sectionName(s.running ? s.section : s.lastMain);
  $('next').textContent = s.queue.length
    ? `Next at the bar line: ${s.queue.map(sectionName).join(' → ')}`
    : s.running ? 'Press Main A–D for a fill and change' : 'Press Start, an Intro, or play a chord';
  const beats = $('beats');
  if (beats.childElementCount !== s.beatsPerBar) beats.innerHTML = '<span></span>'.repeat(s.beatsPerBar);
  [...beats.children].forEach((d, i) => (d.className = s.running && s.beat === i ? (i === 0 ? 'on first' : 'on') : ''));
  renderSections(s);
  $('sync').setAttribute('aria-pressed', String(s.syncStart));
  $('acmp').setAttribute('aria-pressed', String(s.accompaniment));
  $('syncStop').setAttribute('aria-pressed', String(s.syncStop));
  $('fadeBtn').textContent = s.running ? 'Fade Out' : 'Fade In';
  $('fadeBtn').classList.toggle('active', s.fading !== null);
  const ss = $('startStop');
  ss.textContent = s.running ? 'Stop' : 'Start';
  ss.classList.toggle('running', s.running);
  $('rightName').textContent = gmName(s.voices.right.program);
  $('layerName').textContent = gmName(s.voices.layer.program);
  $('layerState').textContent = `Layer · ${s.layerOn ? 'on' : 'off'}`;
  $('layerToggle').setAttribute('aria-pressed', String(s.layerOn));
  renderSetlistStrip();
}

function frame(): void {
  const s = app.engine ? status() : null;
  if (s) {
    if (isShowing('perform')) renderPerform(s);
    for (const p of painters) p(s);
  }
  requestAnimationFrame(frame);
}

export const startRendering = () => requestAnimationFrame(frame);
