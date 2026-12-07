/** Registrations: a bank of 8 saved setups, with Save, Clear and Freeze. */
import type { Registration } from '../library.ts';
import { app, command, persist, status } from '../app.ts';
import { pushThru } from '../bridge.ts';
import { capture, recallPlan } from '../library.ts';
import { storeSettings } from '../settings/options.ts';
import { catalog, currentStyle, selectStyle, whenUserStylesLoaded } from '../styles/catalog.ts';
import { $, el } from '../ui/dom.ts';

let freeze = false;
let saving = false;
let clearing = false;

/** Recall a setup (from a button or a set-list song). Freeze keeps the style and tempo. */
export function recall(reg: Registration): void {
  const s = status();
  const engine = app.engine;
  if (!s || !engine) return;
  const plan = recallPlan(reg, s, freeze);
  if (plan.styleId) {
    const i = catalog.styles.findIndex((x) => x.id === plan.styleId);
    // Pressed in the first moments after start-up, before the player's own styles have arrived.
    if (i < 0 && !catalog.userStylesLoaded) return void whenUserStylesLoaded().then(() => recall(reg));
    if (i >= 0) selectStyle(i);
    else console.warn(`[registration] style ${plan.styleId} is no longer installed`);
  }
  for (const c of plan.commands) if (!(app.tempoLock && c.type === 'tempo')) command(c);
  void pushThru(engine.settings);
  storeSettings();
}

/** The current setup as a registration (for a button or a set-list song). */
export function captureNow(name: string): Registration | null {
  const s = status();
  return s && app.engine ? capture(name, s, app.engine.settings.splitPoint) : null;
}

export function renderRegs(): void {
  const buttons = app.lib.bank.map((reg, i) => {
    const mode = saving ? 'saving' : clearing && reg ? 'clearing' : '';
    const b = el('button', { className: [reg ? 'filled' : '', mode].join(' ') },
      el('b', { textContent: String(i + 1) }), el('span', { textContent: reg ? reg.name : 'empty' }));
    b.title = reg ? `${reg.name} · ${reg.tempo} BPM` : 'Empty: press Save, then this button';
    b.addEventListener('click', () => pressReg(i));
    return b;
  });
  $('regButtons').replaceChildren(...buttons);
  $('saveReg').setAttribute('aria-pressed', String(saving));
  $('clearReg').setAttribute('aria-pressed', String(clearing));
  $('freeze').setAttribute('aria-pressed', String(freeze));
}

/** Save mode stores, Clear mode empties, otherwise a filled button recalls (an empty one stores). */
export function pressReg(i: number): void {
  const s = status();
  if (!s || !app.engine) return;
  const reg = app.lib.bank[i];
  if (clearing) {
    app.lib.bank[i] = null;
    clearing = false;
    persist();
  } else if (saving || !reg) {
    app.lib.bank[i] = captureNow(`${currentStyle()?.name.replace(' · Live Drums', '') ?? 'Setup'} ${Math.round(s.tempo)}`);
    saving = false;
    persist();
  } else recall(reg);
  renderRegs();
}

export function initRegistrations(): void {
  $('saveReg').addEventListener('click', () => { saving = !saving; clearing = false; renderRegs(); });
  $('clearReg').addEventListener('click', () => { clearing = !clearing; saving = false; renderRegs(); });
  $('freeze').addEventListener('click', () => { freeze = !freeze; renderRegs(); });
  renderRegs();
}
