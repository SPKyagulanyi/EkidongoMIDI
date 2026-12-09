/** Settings › Your styles: the player's own styles, with search, Remove and Refresh. */
import { deleteUserStyle } from '../bridge.ts';
import { reportError } from '../observability.ts';
import { $, el, say } from '../ui/dom.ts';
import { isShowing } from '../ui/pages.ts';
import { catalog, currentStyle, fallBackToBundled, onCatalogChange, reloadUserStyles } from './catalog.ts';

let pendingRemove: { id: string; timer: number } | null = null;

export function renderLibrary(): void {
  const own = catalog.styles.filter((s) => !catalog.bundled.has(s.id));
  const q = $<HTMLInputElement>('libSearch').value.trim().toLowerCase();
  const shown = q ? own.filter((s) => `${s.name} ${s.category}`.toLowerCase().includes(q)) : own;
  shown.sort((a, b) => a.name.localeCompare(b.name));
  $('libCount').textContent = !catalog.userStylesLoaded ? 'Loading…' : q ? `${shown.length} of ${own.length}` : `${own.length} style${own.length === 1 ? '' : 's'}`;
  const current = currentStyle()?.id;
  if (!shown.length) {
    $('libList').replaceChildren(el('li', { className: 'lib-empty', textContent: own.length ? 'No styles match your search.' : 'No styles of your own yet. Import a folder of Yamaha, Korg or Roland styles, or record a part to make one.' }));
    return;
  }
  $('libList').replaceChildren(...shown.map((s) => {
    const confirming = pendingRemove?.id === s.id;
    const b = el('button', { className: confirming ? 'confirm' : 'secondary', textContent: confirming ? 'Press again to remove' : 'Remove' });
    b.setAttribute('aria-label', confirming ? `Press again to remove ${s.name}` : `Remove ${s.name}`);
    b.addEventListener('click', () => void pressRemove(s.id));
    return el('li', { className: s.id === current ? 'current' : '' },
      el('div', { className: 'lib-text' },
        el('span', { className: 'name', textContent: s.name, title: s.name }),
        el('span', { className: 'muted small', textContent: `${s.category} · ${s.timeSignature.join('/')} · ${Math.round(s.tempo)} BPM${s.id === current ? ' · playing now' : ''}` })),
      b);
  }));
}

/** First press asks, second press (within 4 s) removes: a slip of the finger never deletes a style. */
async function pressRemove(id: string): Promise<void> {
  if (pendingRemove?.id !== id) {
    if (pendingRemove) clearTimeout(pendingRemove.timer);
    pendingRemove = { id, timer: window.setTimeout(() => { pendingRemove = null; renderLibrary(); }, 4000) };
    renderLibrary();
    return;
  }
  clearTimeout(pendingRemove.timer);
  pendingRemove = null;
  const msg = $('importMsg');
  try {
    await deleteUserStyle(id);
    const currentId = currentStyle()?.id;
    const name = catalog.styles.find((s) => s.id === id)?.name ?? id;
    const i = catalog.styles.findIndex((s) => s.id === id);
    if (i >= 0) catalog.styles.splice(i, 1);
    if (currentId === id) fallBackToBundled();
    else catalog.index = Math.max(0, catalog.styles.findIndex((s) => s.id === currentId));
    say(msg, `Removed "${name}".`, true);
  } catch (e) {
    reportError(e, { step: 'remove-style' });
    say(msg, `Could not remove it: ${String(e)}`);
  }
  renderLibrary();
}

export function initLibraryPanel(): void {
  $('libSearch').addEventListener('input', renderLibrary);
  /** Read the library again from this computer (files added or removed outside the app). */
  $('libRefresh').addEventListener('click', async () => {
    await reloadUserStyles();
    say($('importMsg'), 'Your styles were read again.', true);
    renderLibrary();
  });
  onCatalogChange(() => { if (isShowing('settings')) renderLibrary(); });
}
