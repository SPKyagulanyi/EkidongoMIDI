/**
 * Play from the computer keyboard ("musical typing", as in Ableton Live and Logic Pro).
 *
 *   W E   T Y U   O P        black keys
 *  A S D F G H J K L ; '     white keys: A = C
 *   Z X  octave down / up      C V  velocity down / up
 *
 * Keys are read by position (KeyboardEvent.code), so AZERTY and other layouts play the same notes.
 * Notes below the split point go to chord detection, exactly like the keyboard's left hand; the rest
 * play the right-hand voices. An on-screen piano shows the letters and can be clicked or touched.
 */
import { noteName } from '@ekidongo/engine';

/** Semitones above the octave's C for each physical key. */
export const KEY_OFFSETS: Readonly<Record<string, number>> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17,
};
const LABELS: Record<string, string> = { Semicolon: ';', Quote: "'" };
export const keyLabel = (code: string) => LABELS[code] ?? code.replace('Key', '');

export const OCTAVE_MIN = 24; // C1
export const OCTAVE_MAX = 96; // C7
export const VELOCITIES = [40, 60, 80, 100, 115, 127] as const;

export interface ComputerKeysContext {
  /** Send one note: below the split point it is a chord note, otherwise a right-hand note. Velocity 0 = off. */
  note: (note: number, velocity: number) => void;
  splitPoint: () => number;
  onChange?: () => void;
}

export function createComputerKeys(ctx: ComputerKeysContext) {
  let on = false;
  let base = 60; // C4
  let velIndex = 3; // 100
  /** What each held key (or pointer) is sounding, so an octave change mid-note still ends the right note. */
  const held = new Map<string, number>();
  const pad = document.getElementById('qwertyPiano')!;

  const press = (id: string, note: number) => {
    if (held.has(id)) return;
    held.set(id, note);
    ctx.note(note, VELOCITIES[velIndex]!);
    paint();
  };
  const release = (id: string) => {
    const n = held.get(id);
    if (n === undefined) return;
    held.delete(id);
    ctx.note(n, 0);
    paint();
  };
  const releaseAll = () => [...held.keys()].forEach(release);

  // ----- on-screen piano: one key per mapped letter -----

  const keys = Object.entries(KEY_OFFSETS).map(([code, off]) => {
    const black = [1, 3, 6, 8, 10].includes(off % 12);
    const b = document.createElement('button');
    b.className = `pk ${black ? 'black' : 'white'}`;
    b.dataset.off = String(off);
    b.tabIndex = -1; // played with the letters or the pointer; the toggle is the focus stop
    b.append(Object.assign(document.createElement('span'), { className: 'pk-letter', textContent: keyLabel(code) }));
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      press(`p${e.pointerId}`, base + off);
    });
    const up = (e: PointerEvent) => release(`p${e.pointerId}`);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    return b;
  });
  // Black keys sit between their white neighbours (11 white keys across the strip).
  let whites = 0;
  for (const k of keys) {
    if (k.classList.contains('white')) whites++;
    else k.style.left = `calc(${(whites / 11) * 100}% - var(--black-w) / 2)`;
  }
  pad.replaceChildren(...keys);
  pad.setAttribute('aria-hidden', 'true');

  function paint() {
    const sounding = new Set(held.values());
    const split = ctx.splitPoint();
    for (const k of keys) {
      const n = base + Number(k.dataset.off);
      k.classList.toggle('down', sounding.has(n));
      k.classList.toggle('chord-zone', n < split);
      k.title = `${noteName(n)}${n < split ? ' (chord zone)' : ''}`;
    }
    document.getElementById('qwertyRange')!.textContent = `${noteName(base)}–${noteName(base + 17)}`;
    document.getElementById('qwertyVel')!.textContent = String(VELOCITIES[velIndex]);
    const toggle = document.getElementById('qwertyToggle')!;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.setAttribute('aria-label', on ? 'Computer keys: on' : 'Computer keys: off');
    document.getElementById('qwertyBody')!.hidden = !on;
    ctx.onChange?.();
  }

  function shiftOctave(d: number) {
    releaseAll();
    base = Math.max(OCTAVE_MIN, Math.min(OCTAVE_MAX, base + 12 * d));
    paint();
  }
  function shiftVelocity(d: number) {
    velIndex = Math.max(0, Math.min(VELOCITIES.length - 1, velIndex + d));
    paint();
  }

  document.getElementById('qwertyToggle')!.addEventListener('click', () => api.setOn(!on));
  document.getElementById('octDown')!.addEventListener('click', () => shiftOctave(-1));
  document.getElementById('octUp')!.addEventListener('click', () => shiftOctave(1));
  document.getElementById('velDown')!.addEventListener('click', () => shiftVelocity(-1));
  document.getElementById('velUp')!.addEventListener('click', () => shiftVelocity(1));
  // Letting go of the window (Alt+Tab, a dialog) must not leave notes hanging.
  window.addEventListener('blur', releaseAll);

  const api = {
    get on() {
      return on;
    },
    setOn(v: boolean) {
      if (!v) releaseAll();
      on = v;
      paint();
    },
    /** Handle a key while playing is on. Returns true when the key was a playing key. */
    key(e: KeyboardEvent, down: boolean): boolean {
      if (!on || e.ctrlKey || e.metaKey || e.altKey) return false;
      if (!down) {
        // Always release, even with Shift now held, so no note sticks.
        if (held.has(e.code)) { release(e.code); return true; }
        return false;
      }
      if (e.shiftKey) return false; // Shift + letter = the usual panel keys (sections)
      const off = KEY_OFFSETS[e.code];
      if (off !== undefined) {
        if (!e.repeat) press(e.code, base + off);
        return true;
      }
      if (e.repeat) return false;
      switch (e.code) {
        case 'KeyZ': shiftOctave(-1); return true;
        case 'KeyX': shiftOctave(1); return true;
        case 'KeyC': shiftVelocity(-1); return true;
        case 'KeyV': shiftVelocity(1); return true;
      }
      return false;
    },
    releaseAll,
    refresh: paint,
  };
  paint();
  return api;
}
