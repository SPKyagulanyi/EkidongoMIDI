/**
 * Audio loops in styles (C2): from a loop's length and slices to its tempo and the phrase notes
 * that play it in a section. See AudioPartSchema in style/schema.ts.
 */
import { barTicks, type AudioPart, type NoteEvent, type Style } from '../style/schema.ts';

/** Quarter notes in one bar. */
const quartersPerBar = (style: Pick<Style, 'timeSignature'>) => (style.timeSignature[0] * 4) / style.timeSignature[1];

/** The loop's tempo when it lasts `bars` bars of this style's metre. */
export function loopTempo(durationS: number, bars: number, style: Pick<Style, 'timeSignature'>): number {
  return (bars * quartersPerBar(style) * 60) / durationS;
}

/** How many bars (1, 2, 4, 8 or 16) the loop most likely lasts: the one whose tempo is nearest the style's. */
export function guessLoopBars(durationS: number, style: Pick<Style, 'timeSignature' | 'tempo'>): number {
  const options = [1, 2, 4, 8, 16].filter((b) => {
    const t = loopTempo(durationS, b, style);
    return t >= 20 && t <= 400;
  });
  if (!options.length) return 1;
  const off = (b: number) => Math.abs(Math.log(loopTempo(durationS, b, style) / style.tempo));
  return options.reduce((a, b) => (off(b) < off(a) ? b : a));
}

/**
 * The phrase that plays the loop through a section of `sectionBars` bars: the loop (of `loopBars`
 * bars) repeats from the section's start, and is cut off where the section ends.
 */
export function loopPhrase(
  part: Pick<AudioPart, 'slices' | 'sourceTempo'>, durationS: number, loopBars: number, sectionBars: number,
  style: Pick<Style, 'ppq' | 'timeSignature'>,
): NoteEvent[] {
  const ticksPerS = (part.sourceTempo * style.ppq) / 60;
  const loopTicks = loopBars * barTicks(style);
  const sectionTicks = sectionBars * barTicks(style);
  const out: NoteEvent[] = [];
  for (let start = 0; start < sectionTicks; start += loopTicks) {
    part.slices.forEach((s, n) => {
      const t = start + Math.round(s * ticksPerS);
      const end = n + 1 < part.slices.length ? part.slices[n + 1]! : durationS;
      const d = Math.max(1, Math.round((end - s) * ticksPerS));
      if (t < sectionTicks && Math.round(s * ticksPerS) < loopTicks) out.push({ t, n, v: 100, d: Math.min(d, sectionTicks - t) });
    });
  }
  return out;
}

/** The style with the audio part added (or replaced) and playing in these sections. */
export function withAudioLoop(
  style: Style, part: AudioPart, durationS: number, loopBars: number, sections: readonly (keyof Style['sections'])[],
): Style {
  const audioParts = [...(style.audioParts ?? []).filter((a) => a.id !== part.id), part];
  const next: Style = { ...style, audioParts, sections: { ...style.sections } };
  for (const id of sections) {
    const sec = next.sections[id];
    if (!sec) continue;
    next.sections[id] = { ...sec, phrases: { ...sec.phrases, [part.id]: loopPhrase(part, durationS, loopBars, sec.bars, style) } };
  }
  return next;
}

/** The style without this audio part (its phrases removed too). */
export function withoutAudioLoop(style: Style, partId: string): Style {
  const sections: Style['sections'] = {};
  for (const [id, sec] of Object.entries(style.sections) as [keyof Style['sections'], NonNullable<Style['sections'][keyof Style['sections']]>][]) {
    const phrases = { ...sec.phrases };
    delete phrases[partId];
    sections[id] = { ...sec, phrases };
  }
  const audioParts = (style.audioParts ?? []).filter((a) => a.id !== partId);
  const next: Style = { ...style, sections };
  if (audioParts.length) next.audioParts = audioParts;
  else delete next.audioParts;
  return next;
}
