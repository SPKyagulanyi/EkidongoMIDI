/**
 * Mixer page: a console of channel strips (style parts, then your own voices), a master section and
 * section levels. Built once per style, then updated every frame from the engine's status, so drags,
 * focus and recalled registrations never fight each other.
 *
 * Every knob, fader and slider is drawn, with a real (visually hidden) range input underneath for
 * keyboard and screen-reader use. Pointer drags are relative (no jumps when grabbed), the wheel nudges,
 * Shift is fine control, and a double-click resets.
 */
import {
  CHORUS_TYPES, DEFAULT_CONFIG, DEFAULT_VOICE_MIX, gmName, NEUTRAL_TONE, REVERB_TYPES, SECTION_GROUPS, sectionGroup, UNITY_LEVEL,
  type ArrangerEngine, type ChannelMix, type EngineStatus, type MasterSettings, type MixControl, type SectionGroup, type Style, type VoiceSlot,
} from '@ekidongo/engine';

export interface MixerContext {
  engine: () => ArrangerEngine | null;
  currentStyle: () => Style | undefined;
  rustNow: () => number;
  back: () => void;
  saveMaster: (m: MasterSettings) => void;
  /** The built-in sound's master EQ, in dB per band; null when the keyboard makes the sound. */
  eq: () => { values: Record<'low' | 'mid' | 'high', number>; set: (band: 'low' | 'mid' | 'high', db: number) => void } | null;
}

const EQ_LABELS = { low: 'Low', mid: 'Mid', high: 'High' } as const;
const EQ_DB = 12;
/** Knob value (0-127, 64 = flat) to dB in half-dB steps, and back. */
const knobToDb = (v: number) => Math.round(((v - 64) / 63.5) * EQ_DB * 2) / 2;
const dbToKnob = (db: number) => clamp(64 + (db / EQ_DB) * 63.5);
/** Short enough to sit inside a knob; the heading says dB. */
const fmtDb = (db: number) => (db === 0 ? '0' : `${db > 0 ? '+' : MINUS}${Math.abs(db)}`);

type Channel =
  | { kind: 'part'; id: string }
  | { kind: 'voice'; id: VoiceSlot };

const PAGES = [
  { id: 'mix', name: 'Mix', controls: ['pan', 'reverb', 'chorus'] },
  { id: 'tone', name: 'Tone', controls: ['brightness', 'resonance'] },
  { id: 'envelope', name: 'Envelope', controls: ['attack', 'decay', 'release'] },
] as const satisfies readonly { id: string; name: string; controls: readonly MixControl[] }[];

const CONTROL: Record<MixControl, { label: string; bipolar: boolean }> = {
  pan: { label: 'Pan', bipolar: true },
  reverb: { label: 'Reverb', bipolar: false },
  chorus: { label: 'Chorus', bipolar: false },
  brightness: { label: 'Brightness', bipolar: true },
  resonance: { label: 'Resonance', bipolar: true },
  attack: { label: 'Attack', bipolar: true },
  decay: { label: 'Decay', bipolar: true },
  release: { label: 'Release', bipolar: true },
};

const VOICE_NAMES: Record<VoiceSlot, string> = { right: 'Right hand', layer: 'Layer', left: 'Left hand' };
const SECTION_LABELS: Record<SectionGroup, string> = { intro: 'Intro', main: 'Main', fill: 'Fill', break: 'Break', ending: 'Ending' };

const MINUS = '−';
const fmtPan = (v: number) => (v === 64 ? 'C' : v < 64 ? `L${64 - v}` : `R${v - 64}`);
const fmtSigned = (v: number) => (v === 64 ? '0' : v < 64 ? `${MINUS}${64 - v}` : `+${v - 64}`);
const fmtPlain = (v: number) => String(v);
const fmtControl = (k: MixControl, v: number) => (k === 'pan' ? fmtPan(v) : CONTROL[k].bipolar ? fmtSigned(v) : fmtPlain(v));
const clamp = (v: number, lo = 0, hi = 127) => Math.max(lo, Math.min(hi, Math.round(v)));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

// ---------- Controls ----------

interface Control {
  el: HTMLElement;
  set(v: number): void;
}

interface ControlOptions {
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

const KNOB_SWEEP = 135; // degrees either side of 12 o'clock
function polar(deg: number, r = 17, c = 24): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [c + r * Math.cos(a), c + r * Math.sin(a)];
}
function arcPath(a0: number, a1: number): string {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
  const [x0, y0] = polar(lo);
  const [x1, y1] = polar(hi);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A 17 17 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const angleOf = (v: number) => -KNOB_SWEEP + (v / 127) * 2 * KNOB_SWEEP;

function control(o: ControlOptions): Control {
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

// ---------- Mixer ----------

export function createMixer(ctx: MixerContext) {
  const $ = (id: string) => document.getElementById(id)!;
  const console_ = $('mixConsole');
  const sectionsBox = $('mixSections');
  const masterBox = $('mixMaster');
  const pagesBox = $('mixPages');
  const soloBar = $('mixSolo');

  let page = 0;
  let selected = 0;
  let builtKey = '';
  let open = false;
  let frame = 0;
  let channels: Channel[] = [];

  interface Strip {
    ch: Channel;
    root: HTMLElement;
    sub: HTMLElement;
    knobs: Partial<Record<MixControl, Control>>;
    fader: Control;
    meter?: HTMLElement;
    level: number;
    mute?: HTMLButtonElement;
    solo?: HTMLButtonElement;
  }
  let strips: Strip[] = [];
  const sectionCtl = new Map<SectionGroup, { root: HTMLElement; ctl: Control }>();
  let masterFader: Control | null = null;
  const eqKnobs = new Map<'low' | 'mid' | 'high', Control>();
  const eqBox = el('div', { className: 'master-eq' });
  const reverbSel = el('select', { id: 'mixReverbType' });
  const chorusSel = el('select', { id: 'mixChorusType' });

  const status = (): EngineStatus | null => ctx.engine()?.status(ctx.rustNow()) ?? null;
  const command = (c: Parameters<ArrangerEngine['command']>[0]) => ctx.engine()?.command(c, ctx.rustNow());

  // ----- reading and writing one channel -----

  function volumeOf(ch: Channel, s: EngineStatus): number {
    return ch.kind === 'part' ? (s.parts.find((p) => p.id === ch.id)?.volume ?? 0) : s.voices[ch.id].volume;
  }
  function mixOf(ch: Channel, s: EngineStatus): ChannelMix {
    return ch.kind === 'part' ? s.parts.find((p) => p.id === ch.id)!.mix : s.voiceMix[ch.id];
  }
  function setVolume(ch: Channel, v: number) {
    if (ch.kind === 'part') command({ type: 'partVolume', part: ch.id, volume: v });
    else command({ type: 'voice', slot: ch.id, volume: v });
  }
  function setMix(ch: Channel, k: MixControl, v: number) {
    if (ch.kind === 'part') command({ type: 'partMix', part: ch.id, mix: { [k]: v } });
    else command({ type: 'voice', slot: ch.id, mix: { [k]: v } });
  }
  /** What a double-click goes back to: the style's own setting for parts, the defaults for voices. */
  function defaultVolume(ch: Channel): number {
    if (ch.kind === 'voice') return DEFAULT_CONFIG.voices[ch.id].volume;
    return ctx.currentStyle()?.parts.find((p) => p.id === ch.id)?.volume ?? 100;
  }
  function defaultMix(ch: Channel, k: MixControl): number {
    if (ch.kind === 'voice') return DEFAULT_VOICE_MIX[k];
    if (k in NEUTRAL_TONE) return 64;
    const p = ctx.currentStyle()?.parts.find((x) => x.id === ch.id);
    return p ? p[k as 'pan' | 'reverb' | 'chorus'] : DEFAULT_VOICE_MIX[k];
  }

  // ----- building -----

  function buildStrip(ch: Channel, s: EngineStatus, index: number): Strip {
    const part = ch.kind === 'part' ? s.parts.find((p) => p.id === ch.id)! : null;
    const raw = part ? part.name : VOICE_NAMES[ch.id as VoiceSlot];
    const name = raw.charAt(0).toUpperCase() + raw.slice(1); // style files often say "bass", "gtr"
    const sub = el('span', { className: 'chan-sub' });
    const head = el('div', { className: 'chan-head' }, el('span', { className: 'chan-name', textContent: name, title: name }), sub);

    const knobs: Strip['knobs'] = {};
    const knobBox = el('div', { className: 'chan-knobs' });
    for (const k of PAGES[page]!.controls) {
      const c = control({
        kind: 'knob', label: CONTROL[k].label, name: `${name} ${CONTROL[k].label.toLowerCase()}`, bipolar: CONTROL[k].bipolar,
        format: (v) => fmtControl(k, v), reset: () => defaultMix(ch, k), onInput: (v) => setMix(ch, k, v),
      });
      knobs[k] = c;
      knobBox.append(c.el);
    }
    for (let i = PAGES[page]!.controls.length; i < 3; i++) knobBox.append(el('div', { className: 'ctl knob placeholder' }));

    const fader = control({
      kind: 'fader', label: 'Volume', name: `${name} volume`, mark: 100,
      format: fmtPlain, reset: () => defaultVolume(ch), onInput: (v) => setVolume(ch, v),
    });
    const faderBox = el('div', { className: 'chan-fader' });
    let meter: HTMLElement | undefined;
    if (ch.kind === 'part') {
      meter = el('div', { className: 'meter-fill' });
      const m = el('div', { className: 'meter', title: 'Activity: how hard this part is playing right now' }, meter);
      m.setAttribute('aria-hidden', 'true');
      faderBox.append(m);
    }
    faderBox.append(fader.el);

    const buttons = el('div', { className: 'chan-buttons' });
    let mute: HTMLButtonElement | undefined;
    let solo: HTMLButtonElement | undefined;
    if (ch.kind === 'part') {
      mute = el('button', { className: 'ms mute', textContent: 'M', title: `Mute ${name} (M)` });
      solo = el('button', { className: 'ms solo', textContent: 'S', title: `Solo ${name}: hear only soloed parts (S)` });
      mute.setAttribute('aria-label', `Mute ${name}`);
      solo.setAttribute('aria-label', `Solo ${name}`);
      mute.addEventListener('click', () => toggleMute(ch));
      solo.addEventListener('click', () => toggleSolo(ch));
      buttons.append(mute, solo);
    } else if (ch.id === 'layer') {
      const b = el('button', { className: 'ms wide layer-on', textContent: 'On' });
      b.addEventListener('click', () => command({ type: 'config', config: { layerOn: !ctx.engine()?.settings.layerOn } }));
      b.setAttribute('aria-label', 'Layer on');
      buttons.append(b);
    }

    const root = el('section', { className: `chan ${ch.kind}` }, head, knobBox, faderBox, buttons);
    root.setAttribute('aria-label', `${name} channel`);
    root.addEventListener('pointerdown', () => select(index, false));
    return { ch, root, sub, knobs, fader, meter, level: 0, mute, solo };
  }

  function build(s: EngineStatus) {
    channels = [...s.parts.map((p): Channel => ({ kind: 'part', id: p.id })), ...(['right', 'layer', 'left'] as const).map((id): Channel => ({ kind: 'voice', id }))];
    selected = Math.min(selected, channels.length - 1);
    strips = channels.map((ch, i) => buildStrip(ch, s, i));
    const band = strips.filter((x) => x.ch.kind === 'part').map((x) => x.root);
    const hands = strips.filter((x) => x.ch.kind === 'voice').map((x) => x.root);
    console_.replaceChildren(
      el('div', { className: 'chan-group' }, el('h2', { className: 'group-label', textContent: 'Band' }), el('div', { className: 'chan-row' }, ...band)),
      el('div', { className: 'chan-group' }, el('h2', { className: 'group-label', textContent: 'Your hands' }), el('div', { className: 'chan-row' }, ...hands)),
    );
    pagesBox.querySelectorAll<HTMLButtonElement>('button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === page)));
  }

  function buildStatic() {
    pagesBox.replaceChildren(...PAGES.map((p, i) => {
      const b = el('button', { textContent: p.name });
      b.setAttribute('aria-pressed', String(i === page));
      b.addEventListener('click', () => setPage(i));
      return b;
    }));

    sectionsBox.replaceChildren(...SECTION_GROUPS.map((g) => {
      const ctl = control({
        kind: 'slider', label: SECTION_LABELS[g], name: `${SECTION_LABELS[g]} level`, mark: UNITY_LEVEL,
        format: (v) => `${v}%`, reset: () => UNITY_LEVEL, onInput: (v) => command({ type: 'sectionLevel', group: g, level: v }),
      });
      sectionCtl.set(g, { root: ctl.el, ctl });
      return ctl.el;
    }));

    masterFader = control({
      kind: 'fader', label: 'Master', name: 'Master volume', mark: 127,
      format: fmtPlain, reset: () => 127, onInput: (v) => { command({ type: 'master', volume: v }); saveMaster(); },
    });
    const keep = "Keyboard's own";
    reverbSel.replaceChildren(new Option(keep, ''), ...REVERB_TYPES.map((t, i) => new Option(t.name, String(i))));
    chorusSel.replaceChildren(new Option(keep, ''), ...CHORUS_TYPES.map((t, i) => new Option(t.name, String(i))));
    reverbSel.addEventListener('change', () => { command({ type: 'master', reverbType: reverbSel.value === '' ? null : Number(reverbSel.value) }); saveMaster(); });
    chorusSel.addEventListener('change', () => { command({ type: 'master', chorusType: chorusSel.value === '' ? null : Number(chorusSel.value) }); saveMaster(); });
    masterBox.replaceChildren(
      el('h2', { className: 'group-label', textContent: 'Master' }),
      el('div', { className: 'master-fader' }, masterFader.el),
      el('label', { className: 'master-field' }, el('span', { textContent: 'Reverb type' }), reverbSel),
      el('label', { className: 'master-field' }, el('span', { textContent: 'Chorus type' }), chorusSel),
      // Measured: the Roland FP-30X ignores both (GM2 and GS); the built-in sound follows them.
      eqBox,
      el('p', { className: 'muted small master-note', textContent: 'Some keyboards keep their own reverb and chorus type. The built-in sound always follows.' }),
    );
    eqBox.replaceChildren(
      el('h3', { className: 'group-label', textContent: 'Built-in sound EQ' }),
      el('div', { className: 'eq-knobs' }, ...(['low', 'mid', 'high'] as const).map((band) => {
        const k = control({
          kind: 'knob', bipolar: true, label: EQ_LABELS[band], name: `${EQ_LABELS[band]} EQ, in dB`,
          format: (v) => fmtDb(knobToDb(v)), reset: () => 64,
          onInput: (v) => ctx.eq()?.set(band, knobToDb(v)),
        });
        eqKnobs.set(band, k);
        return k.el;
      })),
    );

    $('mixClearSolo').addEventListener('click', () => command({ type: 'clearSolo' }));
  }

  function saveMaster() {
    const s = status();
    if (s) ctx.saveMaster(s.master);
  }

  // ----- actions -----

  function toggleMute(ch: Channel) {
    const s = status();
    if (!s || ch.kind !== 'part') return;
    command({ type: 'mute', part: ch.id, muted: !s.muted.includes(ch.id) });
  }
  function toggleSolo(ch: Channel) {
    const s = status();
    if (!s || ch.kind !== 'part') return;
    command({ type: 'solo', part: ch.id, soloed: !s.soloed.includes(ch.id) });
  }
  function setPage(i: number) {
    page = (i + PAGES.length) % PAGES.length;
    builtKey = '';
  }
  function select(i: number, scroll = true) {
    selected = clamp(i, 0, channels.length - 1);
    if (scroll) strips[selected]?.root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ----- every frame while open -----

  function update() {
    if (!open) return;
    frame = requestAnimationFrame(update);
    const s = status();
    if (!s) return;
    const key = `${s.styleId}|${s.parts.map((p) => p.id).join(',')}|${page}`;
    if (key !== builtKey) {
      build(s);
      builtKey = key;
    }
    strips.forEach((st, i) => {
      const vol = volumeOf(st.ch, s);
      st.fader.set(vol);
      const mix = mixOf(st.ch, s);
      for (const [k, c] of Object.entries(st.knobs) as [MixControl, Control][]) c.set(mix[k]);
      st.root.classList.toggle('selected', i === selected);
      if (st.ch.kind === 'part') {
        const p = s.parts.find((x) => x.id === st.ch.id)!;
        st.sub.textContent = `${p.role} · ch ${p.channel}`;
        const silenced = p.muted || (s.soloed.length > 0 && !p.soloed);
        st.root.classList.toggle('silenced', silenced);
        st.mute!.setAttribute('aria-pressed', String(p.muted));
        st.solo!.setAttribute('aria-pressed', String(p.soloed));
        // Activity light: rises instantly, falls smoothly.
        const target = silenced ? 0 : (p.activity / 127) * (vol / 127);
        st.level = Math.max(target, st.level * 0.88);
        st.meter!.style.transform = `scaleY(${st.level.toFixed(3)})`;
      } else {
        const v = s.voices[st.ch.id];
        st.sub.textContent = gmName(v.program);
        st.sub.title = gmName(v.program);
        const off = st.ch.id === 'layer' && !s.layerOn;
        st.root.classList.toggle('silenced', off);
        const b = st.root.querySelector<HTMLButtonElement>('.layer-on');
        if (b) { b.setAttribute('aria-pressed', String(s.layerOn)); b.textContent = s.layerOn ? 'On' : 'Off'; }
      }
    });

    const playingGroup = s.running ? sectionGroup(s.section) : null;
    for (const [g, { root, ctl }] of sectionCtl) {
      ctl.set(s.sectionLevels[g]);
      root.classList.toggle('live', g === playingGroup);
      root.classList.toggle('missing', !s.available.some((id) => sectionGroup(id) === g));
    }
    masterFader?.set(s.master.volume);
    const eq = ctx.eq();
    eqBox.hidden = !eq;
    if (eq) for (const [band, k] of eqKnobs) k.set(dbToKnob(eq.values[band]));
    if (document.activeElement !== reverbSel) reverbSel.value = s.master.reverbType === null ? '' : String(s.master.reverbType);
    if (document.activeElement !== chorusSel) chorusSel.value = s.master.chorusType === null ? '' : String(s.master.chorusType);

    soloBar.hidden = s.soloed.length === 0;
    if (s.soloed.length) {
      $('mixSoloNames').textContent = s.parts.filter((p) => p.soloed).map((p) => p.name).join(', ');
    }
  }

  // ----- keyboard -----

  /** Mixer shortcuts. Returns true when the key was used here. */
  function key(e: KeyboardEvent): boolean {
    const t = e.target;
    const onControl = t instanceof HTMLInputElement && t.type === 'range';
    if (onControl && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) return false;
    if (e.key === 'Escape' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur(); // first Esc leaves the control; with nothing focused, Esc resets sound
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const s = status();
    const ch = channels[selected];
    if (!s || !ch) return false;
    const big = e.shiftKey;
    switch (e.key) {
      case 'ArrowLeft': select(selected - 1); return true;
      case 'ArrowRight': select(selected + 1); return true;
      case 'ArrowUp': setVolume(ch, clamp(volumeOf(ch, s) + (big ? 8 : 1))); return true;
      case 'ArrowDown': setVolume(ch, clamp(volumeOf(ch, s) - (big ? 8 : 1))); return true;
      case ',': case '<': setMix(ch, 'pan', clamp(mixOf(ch, s).pan - (big ? 16 : 4))); return true;
      case '.': case '>': setMix(ch, 'pan', clamp(mixOf(ch, s).pan + (big ? 16 : 4))); return true;
      case '[': setPage(page - 1); return true;
      case ']': setPage(page + 1); return true;
      case '0': command({ type: 'clearSolo' }); return true;
      case 'Backspace': ctx.back(); return true;
    }
    switch (e.key.toLowerCase()) {
      case 'm': toggleMute(ch); return true;
      case 's': toggleSolo(ch); return true;
      case 'x': ctx.back(); return true;
    }
    return false;
  }

  buildStatic();

  return {
    open() {
      if (open) return;
      open = true;
      builtKey = '';
      frame = requestAnimationFrame(update);
    },
    close() {
      open = false;
      cancelAnimationFrame(frame);
    },
    key,
  };
}
