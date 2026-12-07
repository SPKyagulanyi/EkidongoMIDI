/**
 * Full-screen pages: one shows at a time. Features that care about a page change (the mixer opens,
 * the recorder closes, held computer keys are released) register a hook here instead of this module
 * knowing about them.
 */
import { app } from '../app.ts';
import { $ } from './dom.ts';

export type Page = 'settings' | 'perform' | 'mixer' | 'voices' | 'lists' | 'recorder' | 'takes';
const PAGES: Page[] = ['settings', 'perform', 'mixer', 'voices', 'lists', 'recorder', 'takes'];

type Hook = (next: Page, from: Page | null) => void;
const before: Hook[] = [];
const after: Hook[] = [];

/** Runs before the pages switch (the old page is still showing). */
export const beforePageChange = (h: Hook) => void before.push(h);
/** Runs once the new page shows. */
export const afterPageChange = (h: Hook) => void after.push(h);

export const currentPage = (): Page | null => PAGES.find((p) => !$(p).hidden) ?? null;
export const isShowing = (p: Page) => !$(p).hidden;

export function showPage(p: Page): void {
  const from = currentPage();
  for (const h of before) h(p, from);
  for (const id of PAGES) $(id).hidden = id !== p;
  for (const h of after) h(p, from);
}

/** Back from a panel: to the playing screen once connected, else to Settings. */
export const goBack = () => showPage(app.connectedPort ? 'perform' : 'settings');

export function initPages(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-back]').forEach((b) => b.addEventListener('click', goBack));
}
