/**
 * Roland style importer: turns a Roland arranger style the player owns (.STL) into an EkidongoMIDI
 * style for their personal library. Like Yamaha and Korg styles, imported styles are for the owner's
 * own use and never redistributed.
 *
 * Roland's four variations (Basic Original, Basic Variation, Advanced Original, Advanced Variation)
 * become Main A-D with their fills; the Basic and Advanced intros and endings become Intro and Ending
 * 1 and 2. Approximations (reported as warnings): every phrase is the one Roland recorded for a major
 * chord (the engine re-pitches it for minor and 7th chords, where Roland has its own recordings);
 * pitch bends and controller moves inside phrases are left out; the second container's extra intros,
 * fills and endings are left out; Roland sounds become the General MIDI voice with the same number.
 */
import { gmName } from '../../gm.ts';
import { PPQ, STYLE_FORMAT, STYLE_SCHEMA_VERSION, type NoteEvent, type Part, type Section, type SectionId, type Style } from '../../style/schema.ts';
import { isRolandStyle, readStl, STL_PPQ, type StlLevel, type StlSection, type StlTrack } from './stl.ts';

export { isRolandStyle };
export const ROLAND_STYLE_EXTENSIONS = ['stl'] as const;

const SECTIONS: Readonly<Record<StlLevel, Partial<Record<StlSection, SectionId>>>> = {
  basic: { intro: 'intro1', original: 'mainA', variation: 'mainB', fillOriginal: 'fillA', fillVariation: 'fillB', ending: 'ending1' },
  advanced: { intro: 'intro2', original: 'mainC', variation: 'mainD', fillOriginal: 'fillC', fillVariation: 'fillD', ending: 'ending2' },
};
/** Style channels for Acc 1-6 (drums 10 and bass 11 come first). */
const ACC_CHANNELS = [12, 13, 14, 15, 16, 9];
/** Roland (GS) drum kit programs; anything else plays the standard kit. */
const KITS = new Set([0, 8, 16, 24, 25, 32, 40, 48]);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'style';

export interface RolandImport {
  style: Style;
  warnings: string[];
}

/** Our part for a Roland part, set up from one of its tracks (Main A's when it has one). */
function makePart(part: number, t: StlTrack | undefined): Part {
  const program = t?.program ?? 0;
  const cc = (n: number, dflt: number) => t?.start.get(n) ?? dflt;
  const base = { bankMsb: 0, bankLsb: 0, volume: cc(11, cc(7, 100)), pan: cc(10, 64), reverb: cc(91, 40), chorus: cc(93, 0) };
  if (part === 0) return { id: 'drums', name: 'Drums', role: 'drums', channel: 10, program: KITS.has(program) ? program : 0, ...base, ntr: 'root-transpose', ntt: 'bypass' };
  if (part === 1) return { id: 'bass', name: 'Bass', role: 'bass', channel: 11, program, ...base, ntr: 'root-transpose', ntt: 'bass' };
  const role: Part['role'] = program < 32 ? 'chord' : (program >= 40 && program < 56) || (program >= 88 && program < 96) ? 'pad' : 'phrase';
  return { id: `acc-${part - 1}`, name: `Acc ${part - 1}: ${gmName(program)}`, role, channel: ACC_CHANNELS[part - 2]!, program, ...base, ntr: 'root-fixed', ntt: 'melody' };
}

/** A style name from the file name ("002_Frank's Way.STL" -> "Frank's Way"), else the stored one. */
function styleName(fileName: string, stored: string): string {
  const fromFile = fileName.replace(/\.[^.]*$/, '').replace(/^\d+[_ -]+/, '').trim();
  return fromFile || stored;
}

/** Import one Roland style file. `fileName` names it and goes in the style's credits. */
export function importRolandStyle(bytes: Uint8Array, fileName: string): RolandImport {
  const stl = readStl(bytes, fileName);
  const [num, den0] = stl.timeSignature;
  const den = ([2, 4, 8, 16] as const).find((d) => d === den0) ?? 4;
  const stlBar = (STL_PPQ * 4 * num) / den;
  const ourBar = (PPQ * 4 * num) / den;
  const scale = PPQ / STL_PPQ;
  const dropped = new Set<string>();

  const mainA = (p: number) => stl.tracks.find((t) => t.part === p && t.level === 'basic' && t.section === 'original' && t.program !== null);
  const parts = new Map<number, Part>();
  const partFor = (p: number) => {
    let part = parts.get(p);
    if (!part) parts.set(p, (part = makePart(p, mainA(p) ?? stl.tracks.find((t) => t.part === p && t.program !== null))));
    return part;
  };

  const sections: Partial<Record<SectionId, Section>> = {};
  let total = 0;
  for (const level of ['basic', 'advanced'] as const) {
    for (const [section, id] of Object.entries(SECTIONS[level]) as [StlSection, SectionId][]) {
      const tracks = stl.tracks.filter((t) => t.level === level && t.section === section && t.notes.length);
      if (!tracks.length) continue;
      const bars = Math.max(1, Math.min(16, Math.round(Math.max(...tracks.map((t) => t.ticks)) / stlBar)));
      const phrases: Record<string, NoteEvent[]> = {};
      for (const t of tracks) {
        if (t.bends) dropped.add('bends');
        const part = partFor(t.part);
        const list = (phrases[part.id] ??= []);
        for (const n of t.notes) {
          const at = Math.round(n.t * scale);
          if (at >= bars * ourBar) continue;
          list.push({ t: at, n: n.n, v: n.v, d: Math.max(1, Math.round(n.d * scale)) });
        }
        total += t.notes.length;
      }
      for (const list of Object.values(phrases)) list.sort((a, b) => a.t - b.t || a.n - b.n);
      sections[id] = { bars, phrases };
    }
  }
  if (!sections.mainA) {
    const other = (['mainB', 'mainC', 'mainD'] as SectionId[]).find((s) => sections[s]);
    if (!other) throw new Error(`"${stl.name}" has no playable variation.`);
    sections.mainA = sections[other];
  }

  const name = styleName(fileName, stl.name);
  const style: Style = {
    format: STYLE_FORMAT,
    schemaVersion: STYLE_SCHEMA_VERSION,
    id: `${slugify(name)}-roland`.slice(0, 64),
    name,
    category: 'Roland (yours)',
    tempo: stl.tempo,
    timeSignature: [num, den],
    ppq: PPQ,
    swing: 0,
    sourceChord: { root: 0, quality: '' },
    status: 'in-review',
    credits: [{ name: 'Imported Roland style', role: `${fileName} (${total} notes)` }],
    license: 'Imported from a Roland style file you own: for your personal use only, not for sharing or redistribution.',
    parts: [...parts.values()].sort((a, b) => a.channel - b.channel),
    sections,
  };
  const warnings = ['Roland recorded separate minor and 7th versions of each phrase: the major one is used and re-pitched for every chord.'];
  if (dropped.has('bends')) warnings.push('Pitch bends inside phrases were left out.');
  if (stl.second) warnings.push('This style has extra intros, fills and endings (a second set) that were left out.');
  warnings.push('Roland sounds are played with the General MIDI voice of the same number on your keyboard, so some sounds differ from the original.');
  return { style, warnings };
}
