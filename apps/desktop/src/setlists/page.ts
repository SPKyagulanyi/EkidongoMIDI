/** Set lists: songs in order, each a saved setup; one list is "on stage" at a time. */
import { app, persist } from '../app.ts';
import { moveEntry, newId, step, type Setlist } from '../library.ts';
import { captureNow, recall } from '../registrations/panel.ts';
import { catalog } from '../styles/catalog.ts';
import { $, el } from '../ui/dom.ts';
import { afterPageChange, showPage } from '../ui/pages.ts';

let editing: string | null = null;
let confirmDelete = false;

const editedList = (): Setlist | undefined => app.lib.setlists.find((l) => l.id === editing);

/** Extra controls per song row (the sheet editor adds its button here). */
type RowExtra = (list: Setlist, index: number, rerender: () => void) => HTMLElement[];
const rowExtras: RowExtra[] = [];
export const addSongRowControls = (f: RowExtra) => void rowExtras.push(f);

export function renderLists(): void {
  const { lib } = app;
  const items = lib.setlists.map((l) => {
    const b = el('button', { className: l.id === editing ? 'current' : '' },
      el('span', { textContent: l.name }), el('span', { className: 'muted small', textContent: ` · ${l.entries.length} songs${l.id === lib.activeSetlist ? ' · on stage' : ''}` }));
    b.addEventListener('click', () => { editing = l.id; confirmDelete = false; renderLists(); });
    return el('li', {}, b);
  });
  $('listNames').replaceChildren(...items);
  const list = editedList();
  $('listDetail').hidden = !list;
  if (!list) return;
  $<HTMLInputElement>('listName').value = list.name;
  $('deleteList').textContent = confirmDelete ? 'Tap again to delete' : 'Delete list';
  $('useList').textContent = list.id === lib.activeSetlist ? 'Stop using' : 'Use on stage';
  $('entries').replaceChildren(...list.entries.map((e, i) => {
    const btn = (label: string, aria: string, fn: () => void) => {
      const b = el('button', { textContent: label });
      b.setAttribute('aria-label', aria);
      b.addEventListener('click', () => { fn(); persist(); renderLists(); });
      return b;
    };
    const styleName = catalog.styles.find((s) => s.id === e.reg.styleId)?.name ?? e.reg.styleId;
    return el('li', {},
      el('div', { className: 'etitle' }, el('span', { textContent: e.title }), el('span', { className: 'muted small', textContent: `${styleName} · ${e.reg.tempo} BPM` })),
      ...rowExtras.flatMap((f) => f(list, i, renderLists)),
      btn('↑', `Move ${e.title} up`, () => moveEntry(list, i, i - 1)),
      btn('↓', `Move ${e.title} down`, () => moveEntry(list, i, i + 1)),
      btn('Update', `Replace ${e.title} with the current setup`, () => { const reg = captureNow(e.title); if (reg) e.reg = reg; }),
      btn('✕', `Remove ${e.title}`, () => list.entries.splice(i, 1)));
  }));
}

/** Next or previous song of the list on stage. */
export function songStep(delta: number): void {
  const e = step(app.lib, delta);
  if (e) { recall(e.reg); persist(); }
}

function newList(): void {
  const name = $<HTMLInputElement>('newListName').value.trim() || `Set list ${app.lib.setlists.length + 1}`;
  const list: Setlist = { id: newId(), name, entries: [] };
  app.lib.setlists.push(list);
  editing = list.id;
  $<HTMLInputElement>('newListName').value = '';
  persist();
  renderLists();
}

function addSong(): void {
  const list = editedList();
  if (!list) return;
  const title = $<HTMLInputElement>('entryTitle').value.trim() || `Song ${list.entries.length + 1}`;
  const reg = captureNow(title);
  if (!reg) return;
  list.entries.push({ title, reg });
  $<HTMLInputElement>('entryTitle').value = '';
  persist();
  renderLists();
}

function toggleOnStage(): void {
  const { lib } = app;
  const list = editedList();
  if (!list) return;
  if (lib.activeSetlist === list.id) lib.activeSetlist = null;
  else {
    lib.activeSetlist = list.id;
    lib.position = 0;
    const first = list.entries[0];
    if (first) recall(first.reg);
  }
  persist();
  renderLists();
}

function deleteList(): void {
  if (!confirmDelete) { confirmDelete = true; renderLists(); return; }
  const { lib } = app;
  lib.setlists = lib.setlists.filter((l) => l.id !== editing);
  if (lib.activeSetlist === editing) lib.activeSetlist = null;
  editing = null;
  confirmDelete = false;
  persist();
  renderLists();
}

export function initSetlists(): void {
  $('listsBtn').addEventListener('click', () => showPage('lists'));
  $('newList').addEventListener('click', newList);
  $('listName').addEventListener('change', () => {
    const list = editedList();
    if (list) { list.name = $<HTMLInputElement>('listName').value.trim() || list.name; persist(); renderLists(); }
  });
  $('addEntry').addEventListener('click', addSong);
  $('useList').addEventListener('click', toggleOnStage);
  $('deleteList').addEventListener('click', deleteList);
  $('prevSong').addEventListener('click', () => songStep(-1));
  $('nextSong').addEventListener('click', () => songStep(1));
  afterPageChange((p) => { if (p === 'lists') renderLists(); });
}
