/**
 * Play the set-list song's chord chart with the loaded style (the engine's song player), from the
 * sheet strip or a pedal, and save it as a backing track (a MIDI file).
 */
import { parseChart, renderSongTake, takeToSmf, type SongChart } from '@ekidongo/engine';
import { save } from '@tauri-apps/plugin-dialog';
import { app, command, status } from '../app.ts';
import { rustNow } from '../bridge.ts';
import { handleAction } from '../controls/panel.ts';
import { onFrame } from '../perform/view.ts';
import { writeExport } from '../recording/store.ts';
import { songOnStage } from '../sheet/state.ts';
import { currentStyle } from '../styles/catalog.ts';
import { $ } from '../ui/dom.ts';

/** The chart in a sheet, or null when it has no bar lines ("| G . . . |"). */
export function chartOf(sheet: string | undefined, transpose = 0): SongChart | null {
  if (!sheet) return null;
  const chart = parseChart(sheet, transpose);
  return chart.bars.length ? chart : null;
}

const chartOnStage = (): SongChart | null => {
  const entry = songOnStage();
  return chartOf(entry?.sheet, entry?.transpose ?? 0);
};

/** Start the chart on stage from its first bar, or stop it when it is playing. */
export function toggleChart(): void {
  if (status()?.song) return command({ type: 'stop' });
  const chart = chartOnStage();
  if (chart) command({ type: 'song', chart, at: rustNow() + 50 });
}

let drawn = '';
function paint(): void {
  const btn = $('chartPlay');
  const has = chartOnStage() !== null;
  const song = status()?.song ?? null;
  const label = !has ? '' : song ? `■ Bar ${song.bar + 1}/${song.bars}` : '▶ Play chart';
  if (label === drawn) return;
  drawn = label;
  btn.hidden = !has;
  btn.textContent = label;
  btn.classList.toggle('on', !!song);
  btn.title = song ? 'Stop the chart' : 'Play the chord chart with this style, from the first bar';
}

/** Save a chart played by the loaded style (with your voices and mixer) as a MIDI file. */
export async function saveChartMidi(chart: SongChart, title: string): Promise<string | null> {
  const style = currentStyle();
  if (!style) throw new Error('Choose a style first.');
  const path = await save({ defaultPath: `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Song'} - ${style.name}.mid`, filters: [{ name: 'MIDI file', extensions: ['mid'] }] });
  if (!path) return null;
  const take = renderSongTake(style, chart, {
    name: title, recordedAt: new Date(), config: app.engine?.settings, setup: app.engine?.setupSnapshot(0),
  });
  if (!take) throw new Error('The chart has no chords to play.');
  await writeExport(path, takeToSmf(take));
  return path;
}

export function initChartPlay(): void {
  $('chartPlay').addEventListener('click', toggleChart);
  handleAction('chart', toggleChart);
  onFrame(paint);
}
