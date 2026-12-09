/** A note on the main page while headphones are plugged into the piano (its speakers are then off). */
import { $ } from '../ui/dom.ts';
import { HEADPHONES_NOTE } from './model.ts';
import { onPianoChange, pianoValues } from './piano.ts';

export function initHeadphonesNote(): void {
  const note = $('headphonesNote');
  note.textContent = HEADPHONES_NOTE;
  onPianoChange(() => (note.hidden = pianoValues()?.headphones !== 1));
}
