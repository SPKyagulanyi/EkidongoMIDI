/** The style browser: categories and every style, opened from the style card or the S key. */
import { $, el } from '../ui/dom.ts';
import { catalog, creditOf, currentStyle, kindOf, onCatalogChange, selectStyle } from './catalog.ts';

const CATEGORY_ORDER = ['My styles', 'Yamaha (yours)', 'Korg (yours)', 'Roland (yours)', 'African', 'East African', 'Church', 'Caribbean', 'Latin', 'Pop & RnB', 'Ballroom & March'];
let category = 'All';

export const browserOpen = () => !$('browser').hidden;

export function openBrowser(): void {
  category = currentStyle()?.category ?? 'All';
  renderBrowser();
  $('browser').hidden = false;
  $('styleList').querySelector<HTMLButtonElement>('.current')?.focus();
}

export function closeBrowser(): void {
  $('browser').hidden = true;
  $('styleBtn').focus();
}

function renderBrowser(): void {
  const { styles } = catalog;
  const cats = ['All', ...CATEGORY_ORDER.filter((c) => styles.some((s) => s.category === c)),
    ...[...new Set(styles.map((s) => s.category))].filter((c) => !CATEGORY_ORDER.includes(c))];
  $('categories').replaceChildren(...cats.map((c) => {
    const b = el('button', { textContent: c });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(c === category));
    b.addEventListener('click', () => { category = c; renderBrowser(); });
    return b;
  }));
  const items: HTMLElement[] = [];
  styles.forEach((s, i) => {
    if (category !== 'All' && s.category !== category) return;
    const b = el('button', { className: i === catalog.index ? 'current' : '' },
      el('span', { className: 'name', textContent: s.name }),
      el('span', { className: 'muted small', textContent: `${s.timeSignature.join('/')} · ${Math.round(s.tempo)} BPM · ${kindOf(s)}` }));
    const credit = creditOf(s);
    if (credit) b.append(el('span', { className: 'muted small', textContent: credit }));
    b.addEventListener('click', () => { selectStyle(i); closeBrowser(); });
    items.push(el('li', {}, b));
  });
  $('styleList').replaceChildren(...items);
}

export function initBrowser(): void {
  $('styleBtn').addEventListener('click', openBrowser);
  $('browserClose').addEventListener('click', closeBrowser);
  onCatalogChange(() => { if (browserOpen()) renderBrowser(); });
}
