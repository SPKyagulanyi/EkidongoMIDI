/**
 * One drawn mixer control (knob, fader or slider) over a visually hidden range input, for keyboard and
 * screen-reader use. Pointer drags are relative (no jumps when grabbed), the wheel nudges, Shift is
 * fine control, and a double-click resets.
 */
import { clamp } from './labels.ts';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}
export const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

// ---------- Controls ----------

export interface Control {
  el: HTMLElement;
  set(v: number): void;
}

export interface ControlOptions {
  kind: 'knob' | 'fader' | 'slider';
  label: string;
  /** Accessible name, e.g. "Bass pan". */
  name: string;
  bipolar?: boolean;
  /** A tick drawn at this value (unity on faders and section levels). */
  mark?: number;
  format: (v: number) => string;
  reset: () => number;
  onInput: (v: number) => void;
  /** Pixels of drag for the whole range (knobs); faders and sliders use their own length. */
  travel?: number;
}

export const KNOB_SWEEP = 135; // degrees either side of 12 o'clock
export function polar(deg: number, r = 17, c = 24): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [c + r * Math.cos(a), c + r * Math.sin(a)];
}
export function arcPath(a0: number, a1: number): string {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
  const [x0, y0] = polar(lo);
  const [x1, y1] = polar(hi);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A 17 17 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
export const angleOf = (v: number) => -KNOB_SWEEP + (v / 127) * 2 * KNOB_SWEEP;

export function control(o: ControlOptions): Control {
  let value = -1;
  const input = el('input', { type: 'range', min: '0', max: '127', step: '1', className: 'ctl-input' });
  input.setAttribute('aria-label', o.name);
  const out = el('output', { className: 'ctl-val' });
  const root = el('div', { className: `ctl ${o.kind}` });
  let face: HTMLElement;
  let paint: (v: number) => void;

  if (o.kind === 'knob') {
    const valArc = svg('path', { class: 'knob-val' });
    const ptr = svg('circle', { class: 'knob-ptr', cx: 24, cy: 7, r: 3 });
    const s = svg('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true' });
    s.append(svg('path', { class: 'knob-trk', d: arcPath(-KNOB_SWEEP, KNOB_SWEEP) }), valArc, svg('circle', { class: 'knob-cap', cx: 24, cy: 24, r: 13 }), ptr);
    face = el('div', { className: 'knob-face' }, s, input);
    paint = (v) => {
      const a = angleOf(v);
      valArc.setAttribute('d', arcPath(o.bipolar ? 0 : -KNOB_SWEEP, a));
      ptr.setAttribute('transform', `rotate(${a.toFixed(1)} 24 24)`);
    };
    root.append(el('span', { className: 'ctl-label', textContent: o.label }), face, out);
  } else {
    const fill = el('div', { className: 'ctl-fill' });
    const cap = el('div', { className: 'ctl-cap' });
    face = el('div', { className: 'ctl-track' }, fill, cap, input);
    if (o.mark !== undefined) {
      const tick = el('div', { className: 'ctl-mark' });
      tick.style.setProperty('--m', String(o.mark / 127));
      face.prepend(tick);
    }
    paint = (v) => face.style.setProperty('--p', String(v / 127));
    if (o.kind === 'fader') root.append(face, out);
    else root.append(el('span', { className: 'ctl-label', textContent: o.label }), face, out);
  }

  const commit = (v: number) => {
    const n = clamp(v);
    if (n === value) return;
    set(n);
    o.onInput(n);
  };
  function set(v: number) {
    if (v === value) return;
    value = v;
    const text = o.format(v);
    if (input.value !== String(v)) input.value = String(v);
    input.setAttribute('aria-valuetext', text);
    out.textContent = text;
    paint(v);
  }

  input.addEventListener('input', () => commit(Number(input.value)));

  // Relative drag: vertical for knobs and faders, horizontal for sliders. Shift = fine.
  face.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    face.setPointerCapture(e.pointerId);
    root.classList.add('dragging');
    const start = { x: e.clientX, y: e.clientY, v: value };
    const rect = face.getBoundingClientRect();
    const travel = o.kind === 'knob' ? (o.travel ?? 180) : o.kind === 'fader' ? rect.height - 24 : rect.width - 16;
    const move = (m: PointerEvent) => {
      const d = o.kind === 'slider' ? m.clientX - start.x : start.y - m.clientY;
      commit(start.v + (d * 127) / Math.max(40, travel) / (m.shiftKey ? 4 : 1));
    };
    const up = () => {
      root.classList.remove('dragging');
      face.removeEventListener('pointermove', move);
      face.removeEventListener('pointerup', up);
      face.removeEventListener('pointercancel', up);
    };
    face.addEventListener('pointermove', move);
    face.addEventListener('pointerup', up);
    face.addEventListener('pointercancel', up);
  });
  face.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dir = (o.kind === 'slider' ? -(e.deltaY || e.deltaX) : -e.deltaY) > 0 ? 1 : -1;
    commit(value + dir * (e.shiftKey ? 8 : 1));
  }, { passive: false });
  face.addEventListener('dblclick', () => commit(o.reset()));
  face.title = 'Drag to change · Shift for fine control · double-click to reset';

  return { el: root, set };
}
