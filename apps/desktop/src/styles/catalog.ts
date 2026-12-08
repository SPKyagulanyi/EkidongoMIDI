/**
 * Every style the player can choose: the bundled ones and the player's own (recorded or imported),
 * which load in the background. Choosing a style while the band plays carries straight on.
 */
import { validateStyle, type Style } from '@ekidongo/engine';
import { app, command, status } from '../app.ts';
import { listUserStyles, rustNow } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { KEYS } from '../storage.ts';
import { $ } from '../ui/dom.ts';
import { loadStyles } from './bundled.ts';
import { preloadLoops } from '../loops/host.ts';
import { applyStyleVolume } from './volume.ts';

const { styles, errors } = loadStyles();
if (errors.length) console.warn('[styles] skipped invalid styles', errors);

export const catalog = {
  /** Mutated in place (imports, removals): every screen shares this one array. */
  styles,
  /** Styles that ship with the app (never removable); the rest are the player's own. */
  bundled: new Set(styles.map((s) => s.id)),
  index: Math.max(0, styles.findIndex((s) => s.id === (localStorage.getItem(KEYS.style) ?? 'afrobeat-live'))),
  userStylesLoaded: false,
};

export const currentStyle = (): Style | undefined => catalog.styles[catalog.index];

/** Screens that list styles redraw when the list changes. */
const listeners: (() => void)[] = [];
export const onCatalogChange = (f: () => void) => void listeners.push(f);
export const catalogChanged = () => listeners.forEach((f) => f());

/**
 * Styles are checked in full when first played, not all at startup (hundreds of imported styles
 * took seconds). Saved styles were checked when they were saved, so this rarely finds anything.
 */
const checked = new WeakSet<Style>(styles);
export const markChecked = (s: Style) => void checked.add(s);
export function usable(i: number): Style | null {
  const s = catalog.styles[i];
  if (!s) return null;
  if (checked.has(s)) return s;
  const r = validateStyle(s);
  if (!r.ok) {
    console.warn(`[styles] ${s.id} is damaged and was skipped`, r.errors);
    return null;
  }
  catalog.styles[i] = r.style;
  checked.add(r.style);
  return r.style;
}

/** Real drummer performances (CC BY 4.0, credited) versus the programmed prototypes. */
const hasLiveDrums = (s: Style) => s.credits.some((c) => c.name.startsWith('Groove MIDI Dataset'));
/** "live drums" for styles with real drummer performances, "draft" for the programmed prototypes. */
export function kindOf(s: Style): string {
  if (hasLiveDrums(s)) return 'live drums';
  return s.status === 'prototype' ? 'draft' : s.status;
}
/** Attribution required by the drum licence (CC BY 4.0), shown wherever the style is described. */
export const creditOf = (s: Style): string => (hasLiveDrums(s) ? 'Drums: Groove MIDI Dataset (Google, CC BY 4.0)' : '');

export function showStyle(s: Style): void {
  $('styleName').textContent = s.name;
  $('styleMeta').textContent = [s.category, s.timeSignature.join('/'), kindOf(s)].join(' · ');
  $('styleMeta').title = creditOf(s);
}

export function selectStyle(i: number): void {
  const style = usable(i);
  const engine = app.engine;
  if (!engine || !style) return;
  catalog.index = i;
  const tempo = status()?.tempo;
  // A playing band carries straight on with the new style.
  preloadLoops(style);
  engine.loadStyle(style, rustNow(), { keepPlaying: true });
  if (app.tempoLock && tempo) command({ type: 'tempo', bpm: tempo });
  applyStyleVolume(style.id);
  localStorage.setItem(KEYS.style, style.id);
  showStyle(style);
}

export function selectStyleById(id: string): void {
  const i = catalog.styles.findIndex((s) => s.id === id);
  if (i >= 0) selectStyle(i);
}

/** The style playing was removed: switch to the first built-in one. */
export function fallBackToBundled(): void {
  const i = Math.max(0, catalog.styles.findIndex((s) => catalog.bundled.has(s.id)));
  if (app.engine) selectStyle(i);
  else catalog.index = i;
}

/** Enough of a style to list it in the browser; the full check happens when it is played. */
function looksLikeStyle(x: unknown): x is Style {
  const s = x as Partial<Style> | null;
  return !!s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.category === 'string' &&
    typeof s.tempo === 'number' && Array.isArray(s.timeSignature) && Array.isArray(s.parts) && typeof s.sections === 'object';
}

let userStylesReady: Promise<void> = Promise.resolve();
/** Resolves once the player's own styles have been read. */
export const whenUserStylesLoaded = () => userStylesReady;

/**
 * The player's own styles (recorded or imported), from the app's data folder. Loaded in the
 * background after the screen is up, so a big library never delays starting to play.
 */
export function loadUserStyles(): Promise<void> {
  userStylesReady = readUserStyles();
  return userStylesReady;
}

async function readUserStyles(): Promise<void> {
  try {
    for (const text of await listUserStyles()) {
      let s: unknown;
      try { s = JSON.parse(text); } catch { continue; }
      if (!looksLikeStyle(s)) { console.warn('[styles] skipped a damaged user style'); continue; }
      const i = catalog.styles.findIndex((x) => x.id === s.id);
      if (i >= 0) catalog.styles[i] = s;
      else catalog.styles.push(s);
    }
  } catch (e) {
    reportError(e, { step: 'load-user-styles' });
  }
  catalog.userStylesLoaded = true;
  // Back to the player's last style if it is one of theirs, unless the band has already started.
  const saved = localStorage.getItem(KEYS.style);
  const i = catalog.styles.findIndex((x) => x.id === saved);
  if (i >= 0 && i !== catalog.index) {
    if (!app.engine) catalog.index = i; // not connected yet: the engine will start with it
    else if (!app.engine.status(rustNow()).running) selectStyle(i);
  }
  catalogChanged();
}

/** Forget the player's own styles and read them again from this computer. */
export async function reloadUserStyles(): Promise<void> {
  const currentId = currentStyle()?.id;
  for (let i = catalog.styles.length - 1; i >= 0; i--) if (!catalog.bundled.has(catalog.styles[i]!.id)) catalog.styles.splice(i, 1);
  catalog.userStylesLoaded = false;
  catalogChanged();
  await loadUserStyles();
  const i = catalog.styles.findIndex((s) => s.id === currentId);
  if (i >= 0) catalog.index = i;
  else fallBackToBundled();
}
