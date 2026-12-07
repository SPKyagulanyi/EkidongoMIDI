/**
 * The stage view: chord, section and sheet in type readable from a few metres. Draws a snapshot into
 * a container; used by the overlay in the main window and by the second window alike.
 */
import { renderLine } from '../sheet/render.ts';
import { el } from '../ui/dom.ts';
import type { StageSnapshot } from './snapshot.ts';
import './stage.css';

export class StageView {
  private readonly parts;
  private last: StageSnapshot | null = null;
  private sheetKey = '';

  constructor(root: HTMLElement) {
    const t = (cls: string) => el('div', { className: cls });
    this.parts = {
      song: t('stage-song'), songPos: t('stage-pos'), tempo: t('stage-tempo'), beats: t('stage-beats'), nextSong: t('stage-next-song'),
      chord: t('stage-chord'), section: t('stage-section'), queued: t('stage-queued'), heading: t('stage-heading'), sheet: t('stage-sheet-lines'),
    };
    const p = this.parts;
    root.replaceChildren(
      el('div', { className: 'stage-top' },
        el('div', { className: 'stage-song-box' }, p.songPos, p.song),
        el('div', { className: 'stage-tempo-box' }, p.tempo, p.beats),
        el('div', { className: 'stage-next-box' }, p.nextSong)),
      el('div', { className: 'stage-main' }, p.chord, el('div', { className: 'stage-section-box' }, p.section, p.queued)),
      el('div', { className: 'stage-sheet' }, p.heading, p.sheet),
    );
  }

  update(s: StageSnapshot): void {
    const p = this.parts;
    const set = (e: HTMLElement, text: string) => { if (e.textContent !== text) e.textContent = text; };
    set(p.song, s.song);
    set(p.songPos, s.songPos);
    set(p.nextSong, s.nextSong ? `Next song: ${s.nextSong}` : '');
    set(p.tempo, `${s.tempo} BPM`);
    set(p.chord, s.chord);
    set(p.section, s.section);
    set(p.queued, s.queued);
    set(p.heading, s.heading);
    if (p.beats.childElementCount !== s.beatsPerBar) p.beats.innerHTML = '<span></span>'.repeat(s.beatsPerBar);
    [...p.beats.children].forEach((d, i) => (d.className = s.running && s.beat === i ? (i === 0 ? 'on first' : 'on') : ''));
    // The sheet is redrawn only when its lines or the place change.
    const key = JSON.stringify([s.lines, s.current]);
    if (key !== this.sheetKey) {
      this.sheetKey = key;
      p.sheet.replaceChildren(...s.lines.map((l, i) => renderLine(l, i === s.current ? 'is-now' : i < s.current ? 'is-past' : 'is-next')));
    }
    p.sheet.parentElement!.hidden = s.lines.length === 0;
    this.last = s;
  }

  get snapshot(): StageSnapshot | null { return this.last; }
}
