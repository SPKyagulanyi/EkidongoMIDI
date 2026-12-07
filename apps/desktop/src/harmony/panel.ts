/**
 * Right-hand harmony on the playing screen: the Harmony button (H, or a learned pedal) turns it on and
 * off; › opens the type and level picker. The type and level are remembered; harmony itself always
 * starts off, so the piano never plays extra notes by surprise.
 */
import { DEFAULT_HARMONY, HARMONY_TYPES, harmonyInfo, isHarmonyType, type EngineStatus, type HarmonySettings } from '@ekidongo/engine';
import { app, command } from '../app.ts';
import { handleAction } from '../controls/panel.ts';
import { addShortcut } from '../perform/shortcuts.ts';
import { onFrame } from '../perform/view.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $, el } from '../ui/dom.ts';
import './harmony.css';

/** The remembered type and level (damaged or missing values fall back to the defaults). */
export function savedHarmony(): Pick<HarmonySettings, 'type' | 'level'> {
  const v = readJson<Partial<HarmonySettings>>(KEYS.harmony, {});
  return {
    type: isHarmonyType(v.type) ? v.type : DEFAULT_HARMONY.type,
    level: typeof v.level === 'number' && v.level >= 0 && v.level <= 100 ? Math.round(v.level) : DEFAULT_HARMONY.level,
  };
}

export function setHarmony(change: Partial<HarmonySettings>): void {
  command({ type: 'harmony', harmony: change });
  const h = app.engine?.status(0).harmony;
  if (h) writeJson(KEYS.harmony, { type: h.type, level: h.level });
  renderPicker();
}

const toggleHarmony = () => setHarmony({ on: !(app.engine?.status(0).harmony.on ?? false) });

function renderPicker(): void {
  const h = app.engine?.status(0).harmony ?? { ...DEFAULT_HARMONY, ...savedHarmony() };
  const button = (id: HarmonySettings['type']) => {
    const info = harmonyInfo(id);
    const b = el('button', { className: 'harmony-type', title: info.help }, el('b', { textContent: info.name }), el('span', { className: 'muted small', textContent: info.help }));
    b.setAttribute('aria-pressed', String(h.type === id));
    b.addEventListener('click', () => setHarmony({ type: id, on: true }));
    return b;
  };
  const group = (kind: 'chord' | 'rhythm') => HARMONY_TYPES.filter((t) => t.kind === kind).map((t) => button(t.id));
  $('harmonyChord').replaceChildren(...group('chord'));
  $('harmonyRhythm').replaceChildren(...group('rhythm'));
  $<HTMLInputElement>('harmonyLevel').value = String(h.level);
  $('harmonyLevelValue').textContent = `${h.level}%`;
  $('harmonyOn').setAttribute('aria-pressed', String(h.on));
  $('harmonyOn').textContent = h.on ? 'Harmony on' : 'Harmony off';
}

let shown = '';
function paint(s: EngineStatus): void {
  const key = `${s.harmony.on}|${s.harmony.type}`;
  if (key === shown) return;
  shown = key;
  $('harmonyToggle').setAttribute('aria-pressed', String(s.harmony.on));
  $('harmonyState').textContent = `Harmony · ${s.harmony.on ? 'on' : 'off'}`;
  $('harmonyName').textContent = harmonyInfo(s.harmony.type).name;
}

export function initHarmony(): void {
  const dialog = $<HTMLDialogElement>('harmonyDialog');
  $('harmonyToggle').addEventListener('click', toggleHarmony);
  $('harmonyChange').addEventListener('click', () => { renderPicker(); dialog.showModal(); });
  $('harmonyClose').addEventListener('click', () => dialog.close());
  $('harmonyOn').addEventListener('click', toggleHarmony);
  $<HTMLInputElement>('harmonyLevel').addEventListener('input', (e) => setHarmony({ level: Number((e.target as HTMLInputElement).value) }));
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // keys in the picker never trigger shortcuts
  handleAction('harmony', toggleHarmony);
  addShortcut((k) => (k === 'h' ? (toggleHarmony(), true) : false));
  onFrame(paint);
}
