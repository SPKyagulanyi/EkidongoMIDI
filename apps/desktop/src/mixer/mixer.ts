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

import { control, el, type Control } from './control.ts';
import { clamp, CONTROL, dbToKnob, EQ_LABELS, fmtControl, fmtDb, fmtPlain, knobToDb, PAGES, SECTION_LABELS, VOICE_NAMES, type Channel } from './labels.ts';

export interface MixerContext {
  engine: () => ArrangerEngine | null;
  currentStyle: () => Style | undefined;
  rustNow: () => number;
  back: () => void;
  saveMaster: (m: MasterSettings) => void;
  /** The built-in sound's master EQ, in dB per band; null when the keyboard makes the sound. */
  eq: () => { values: Record<'low' | 'mid' | 'high', number>; set: (band: 'low' | 'mid' | 'high', db: number) => void } | null;
}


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
