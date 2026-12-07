/** The voice browser: GM groups, search and favourites, for the right-hand and layer voices. */
import { GM_GROUPS, gmName, type VoiceSlot } from '@ekidongo/engine';
import { app, command } from '../app.ts';
import { applyConfig } from '../settings/options.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $, el } from '../ui/dom.ts';
import { showPage } from '../ui/pages.ts';

const FAVORITES = -1;
let voiceSlot: VoiceSlot = 'right';
let voiceGroup = 0;

/** Voices the player starred, shown first in their own tab. */
function favoriteVoices(): number[] {
  const v = readJson<unknown>(KEYS.favoriteVoices, []);
  return Array.isArray(v) ? v.filter((p): p is number => Number.isInteger(p) && p >= 0 && p <= 127) : [];
}
function toggleFavorite(p: number): void {
  const fav = favoriteVoices();
  writeJson(KEYS.favoriteVoices, fav.includes(p) ? fav.filter((x) => x !== p) : [...fav, p].sort((a, b) => a - b));
}

function openVoices(slot: VoiceSlot): void {
  voiceSlot = slot;
  voiceGroup = Math.floor((app.engine?.settings.voices[slot].program ?? 0) / 8);
  $<HTMLInputElement>('voiceSearch').value = '';
  $('voicesTitle').textContent = slot === 'right' ? 'Right-hand voice' : slot === 'layer' ? 'Layer voice' : 'Left-hand voice';
  renderVoices();
  showPage('voices');
}

function renderVoices(): void {
  const voiceSearch = $<HTMLInputElement>('voiceSearch');
  const current = app.engine?.settings.voices[voiceSlot].program ?? 0;
  const fav = favoriteVoices();
  const query = voiceSearch.value.trim().toLowerCase();
  const tab = (label: string, i: number) => {
    const b = el('button', { textContent: label });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(!query && i === voiceGroup));
    b.addEventListener('click', () => { voiceGroup = i; voiceSearch.value = ''; renderVoices(); });
    return b;
  };
  $('voiceGroups').replaceChildren(tab(`★ Favourites (${fav.length})`, FAVORITES), ...GM_GROUPS.map((g, i) => tab(g, i)));
  // A search looks through every voice; otherwise the chosen tab.
  const programs = query
    ? Array.from({ length: 128 }, (_, p) => p).filter((p) => gmName(p).toLowerCase().includes(query) || GM_GROUPS[Math.floor(p / 8)]!.toLowerCase().includes(query))
    : voiceGroup === FAVORITES ? fav : Array.from({ length: 8 }, (_, k) => voiceGroup * 8 + k);
  const items = programs.map((p) => {
    const b = el('button', { className: p === current ? 'current' : '', textContent: gmName(p) });
    b.addEventListener('click', () => {
      command({ type: 'voice', slot: voiceSlot, program: p });
      if (voiceSlot === 'layer' && !app.engine?.settings.layerOn) applyConfig({ type: 'config', config: { layerOn: true } });
      renderVoices();
    });
    const starred = fav.includes(p);
    const star = el('button', { className: 'star', textContent: starred ? '★' : '☆' });
    star.setAttribute('aria-label', `${starred ? 'Remove' : 'Add'} ${gmName(p)} ${starred ? 'from' : 'to'} favourites`);
    star.setAttribute('aria-pressed', String(starred));
    star.addEventListener('click', () => { toggleFavorite(p); renderVoices(); });
    return el('li', { className: 'voice-item' }, b, star);
  });
  const empty = query ? `No voice matches "${voiceSearch.value.trim()}".` : 'No favourites yet: tap ☆ next to a voice to add it here.';
  $('voiceList').replaceChildren(...(items.length ? items : [el('li', { className: 'muted small', textContent: empty })]));
}

export function initVoices(): void {
  const voiceSearch = $<HTMLInputElement>('voiceSearch');
  voiceSearch.addEventListener('input', () => renderVoices());
  voiceSearch.addEventListener('keydown', (e) => e.stopPropagation()); // typing never triggers shortcuts
  $('rightVoice').addEventListener('click', () => openVoices('right'));
  $('layerChange').addEventListener('click', () => openVoices('layer'));
  $('layerToggle').addEventListener('click', () => applyConfig({ type: 'config', config: { layerOn: !app.engine?.settings.layerOn } }));
}
