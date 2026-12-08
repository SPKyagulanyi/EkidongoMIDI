/**
 * Settings › Plugin instruments: find the CLAP and VST3 instruments on this computer, send any of the
 * loaded style's parts to one, and open its window to choose the sound.
 */
import { app } from '../app.ts';
import { KEYS, readJson, writeJson } from '../storage.ts';
import { $, el, say } from '../ui/dom.ts';
import { pluginFiles, type FoundPlugin } from './client.ts';
import { assignmentsFor, host, initPlugins, onPluginsChanged, openWindow, restartPlugins, setAssignment, slotFor, stoppedMessage } from './host.ts';
import './plugins.css';

/** Instruments found by the last search (kept, so the list is there without searching again). */
let found: FoundPlugin[] = readJson<FoundPlugin[]>(KEYS.pluginList, []).filter((p) => p.id && p.name);
let shownStyle = '';

const instruments = () => found.filter((p) => p.id && !p.error && (p.features ?? []).includes('instrument'));
const valueOf = (p: { path: string; plugin?: string; id?: string }) => `${p.path}|${p.plugin ?? p.id}`;
/** "VST3" or "CLAP", from the file; many plugins come in both, so the list says which. */
const formatOf = (path: string) => (/\.vst3$/i.test(path) ? 'VST3' : 'CLAP');

async function search(): Promise<void> {
  const msg = $('pluginMsg');
  const btn = $<HTMLButtonElement>('pluginFind');
  btn.disabled = true;
  say(msg, 'Looking for plugins…');
  try {
    const files = await pluginFiles();
    if (!files.length) {
      found = [];
      say(msg, 'No plugins found. Instruments install to Program Files › Common Files › CLAP or VST3 (or the same folders under your own Programs › Common).');
    } else {
      found = await host.scan(files);
      const bad = found.filter((p) => p.error);
      say(msg, `Found ${instruments().length} instrument${instruments().length === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'}${bad.length ? `; ${bad.length} could not be read` : ''}.`, true);
    }
    writeJson(KEYS.pluginList, found.filter((p) => !p.error));
  } catch (e) {
    say(msg, `Could not look for plugins: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    btn.disabled = false;
    render();
  }
}

function partRow(styleId: string, part: { id: string; name: string; channel: number }): HTMLElement {
  const a = assignmentsFor(styleId)[part.id];
  const slot = slotFor(styleId, part.id);
  const select = el('select', { title: `What plays ${part.name}` },
    el('option', { value: '', textContent: 'Keyboard sound' }),
    ...instruments().map((p) => el('option', { value: valueOf(p), textContent: `${p.name}${p.vendor ? ` (${p.vendor})` : ''} · ${formatOf(p.path)}` })));
  if (a && !instruments().some((p) => valueOf(p) === valueOf(a))) select.append(el('option', { value: valueOf(a), textContent: `${a.name} · ${formatOf(a.path)}` }));
  select.value = a ? valueOf(a) : '';
  select.addEventListener('change', () => {
    const p = instruments().find((x) => valueOf(x) === select.value);
    setAssignment(styleId, part.id, p ? { path: p.path, plugin: p.id!, name: p.name! } : null);
  });
  const open = el('button', { className: 'secondary', textContent: 'Choose sound…', disabled: slot?.state !== 'ready' });
  open.addEventListener('click', () => {
    if (!slot) return;
    openWindow(slot, `${slot.a.name}: ${part.name}`).catch((e: unknown) => say($('pluginMsg'), e instanceof Error ? e.message : String(e)));
  });
  const state = !slot ? '' : slot.state === 'loading' ? 'Starting…' : slot.state === 'failed' ? `Could not start: ${slot.error ?? ''}` : slot.windowOpen ? 'Window open' : 'Playing';
  return el('div', { className: 'plugin-part' },
    el('span', { className: 'plugin-part-name', textContent: `${part.name} (ch ${part.channel})` }),
    select, open,
    el('span', { className: `plugin-part-state${slot?.state === 'failed' ? ' bad' : ''}`, textContent: state }));
}

function render(): void {
  const list = $('pluginParts');
  const style = app.engine?.style;
  shownStyle = style?.id ?? '';
  list.replaceChildren();
  if (stoppedMessage) {
    const again = el('button', { className: 'secondary', textContent: 'Start plugins again' });
    again.addEventListener('click', restartPlugins);
    list.append(el('p', { className: 'msg', textContent: stoppedMessage }), again);
    return;
  }
  if (!style) return void list.append(el('p', { className: 'muted small', textContent: 'Choose a style first.' }));
  if (!instruments().length && !Object.keys(assignmentsFor(style.id)).length) {
    return void list.append(el('p', { className: 'muted small', textContent: 'Press "Find plugins" to list the instruments on this computer.' }));
  }
  list.append(el('p', { className: 'muted small', textContent: `Parts of ${style.name}:` }));
  for (const p of style.parts) list.append(partRow(style.id, p));
}

export function initPluginPanel(): void {
  initPlugins();
  $('pluginFind').addEventListener('click', () => void search());
  onPluginsChanged(render);
  window.setInterval(() => {
    if ((app.engine?.style.id ?? '') !== shownStyle) render();
  }, 500);
  render();
}
