/** The chord pad: play chords on the screen when there is no keyboard. */
import { makeChord } from '@ekidongo/engine';
import { command } from '../app.ts';
import { $, el } from '../ui/dom.ts';

const CHORD_ROOTS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const CHORD_KINDS: [string, string][] = [['', 'Major'], ['m', 'Minor'], ['7', '7'], ['m7', 'm7'], ['sus4', 'sus4']];
let chordKind = '';
let padRoot: number | null = null;

function renderChordPad(): void {
  $('chordKinds').replaceChildren(...CHORD_KINDS.map(([q, label]) => {
    const b = el('button', { textContent: label });
    b.setAttribute('aria-pressed', String(q === chordKind));
    b.addEventListener('click', () => {
      chordKind = q;
      if (padRoot !== null) command({ type: 'chord', chord: makeChord(padRoot, chordKind) });
      renderChordPad();
    });
    return b;
  }));
  $('chordRoots').replaceChildren(...CHORD_ROOTS.map((name, root) => {
    const b = el('button', { textContent: name, className: root === padRoot ? 'active' : '' });
    b.setAttribute('aria-label', `${name} ${CHORD_KINDS.find(([q]) => q === chordKind)?.[1] ?? ''} chord`);
    b.addEventListener('click', () => {
      padRoot = root;
      command({ type: 'chord', chord: makeChord(root, chordKind) });
      renderChordPad();
    });
    return b;
  }));
}

export const initChordPad = renderChordPad;
