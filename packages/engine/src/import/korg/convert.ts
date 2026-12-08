/**
 * Korg Pa style importer: turns a style bank the player owns (BANKnn.STY / USERnn.STY from a Pa
 * keyboard or a Korg download, any number of styles) into EkidongoMIDI styles for their personal
 * library. Like Yamaha styles, imported styles are for the owner's own use and never redistributed.
 *
 * Approximations (reported as warnings): each element plays the chord variation Korg uses for a major
 * chord (variations for other chord types are left out); Guitar Mode tracks (strums written as trigger
 * notes) are left out; the Percussion track joins the Drum kit; Korg sounds become the General MIDI
 * voice with the same program number; every track's recording chord is brought onto one source chord.
 */
import { CHORD_QUALITIES, makeChord } from '../../chords.ts';
import { gmName } from '../../gm.ts';
import { repitchNote } from '../../play/repitch.ts';
import { PPQ, STYLE_FORMAT, STYLE_SCHEMA_VERSION, type NoteEvent, type Part, type Section, type SectionId, type Style } from '../../style/schema.ts';
import { isKorgBank, readKorgBank } from './chunks.ts';
import { KORG_PPQ } from './events.ts';
import { playVariation, readKorgStyle, type KorgElement, type KorgStyle, type Played, type TrackSetting } from './style.ts';

export { isKorgBank };

/** Element number -> our section. */
const SECTIONS: readonly SectionId[] = ['mainA', 'mainB', 'mainC', 'mainD', 'intro1', 'intro2', 'fillA', 'fillB', 'ending1', 'ending2', 'break', 'intro3', 'ending3', 'fillC', 'fillD'];

/** Korg chord types (the order of a chord table) -> our nearest chord quality. */
const QUALITIES = ['', '6', 'maj7', 'maj7', 'sus4', 'sus2', 'maj7', 'm', 'm6', 'm7', 'm7b5', 'mMaj7', '7', '7', '7sus4', 'dim', 'dim', 'aug', '7', 'maj7', '5', '5', '', 'dim7'];
const qualityOf = (type: number) => QUALITIES[type] ?? '';

const GM2_KITS = new Set([0, 8, 16, 24, 25, 32, 40, 48]);
const KIND_GUITAR = 3;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'style';

export interface KorgImport {
  styles: Style[];
  warnings: string[];
}

/** The CV an element plays for a major chord (the one we import). */
function mainCv(el: KorgElement) {
  return el.cvs.get(el.chordTable[0] ?? 0) ?? [...el.cvs.values()][0];
}

/** What an element plays: the major chord's variation, with drums from another variation when it has none. */
function playElement(k: KorgStyle, el: KorgElement): Played[] {
  const cv = mainCv(el);
  if (!cv) return [];
  const played = playVariation(k, cv);
  if (!played.some((p) => p.kind === 0)) {
    const withDrums = [...el.cvs.values()].map((c) => playVariation(k, c).filter((p) => p.kind === 0)).find((d) => d.length);
    if (withDrums) played.push(...withDrums);
  }
  return played;
}

/** Our part for style track 0-7 (0 and 1, drum and percussion, share the drum part). */
function makePart(track: number, s: TrackSetting | undefined): Part {
  const program = s?.program ?? 0;
  const base = { bankMsb: 0, bankLsb: 0, volume: s?.expression || 100, pan: 64, reverb: 40, chorus: 0 };
  if (track <= 1) return { id: 'drums', name: 'Drums', role: 'drums', channel: 10, program: GM2_KITS.has(program) ? program : 0, ...base, ntr: 'root-transpose', ntt: 'bypass' };
  const range = s && s.low < s.high && !(s.low === 0 && s.high === 127) ? { noteRange: { low: s.low, high: s.high } } : {};
  if (track === 2) return { id: 'bass', name: 'Bass', role: 'bass', channel: 11, program, ...base, ntr: 'root-transpose', ntt: 'bass', ...range };
  const role: Part['role'] = program < 32 ? 'chord' : (program >= 40 && program < 56) || (program >= 88 && program < 96) ? 'pad' : 'phrase';
  return { id: `acc-${track - 2}`, name: `Acc ${track - 2}: ${gmName(program)}`, role, channel: 9 + track, program, ...base, ntr: 'root-fixed', ntt: 'melody', ...range };
}

/** The source chord quality most of the style's pitched notes were recorded over. */
function sourceQuality(all: Played[]): string {
  const count = new Map<string, number>();
  for (const p of all) {
    if (p.kind === 0 || p.kind === KIND_GUITAR || !p.chord) continue;
    const q = qualityOf(p.chord.type);
    count.set(q, (count.get(q) ?? 0) + p.notes.length);
  }
  const best = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'maj7';
  return CHORD_QUALITIES.has(best) ? best : 'maj7';
}

/** A pitched note moved from its track's recording chord onto the style's source chord (root C). */
function toSource(note: number, chord: Played['chord'], part: Part, target: string): number {
  if (!chord) return note;
  const shift = chord.root > 6 ? 12 - chord.root : -chord.root;
  const n = note + shift;
  const q = qualityOf(chord.type);
  if (q === target || !CHORD_QUALITIES.has(q)) return Math.max(0, Math.min(127, n));
  return repitchNote(n, { ntr: 'root-fixed', ntt: part.ntt }, { root: 0, intervals: CHORD_QUALITIES.get(q)! }, makeChord(0, target));
}

function convertStyle(k: KorgStyle, fileName: string, notes: { dropped: Set<string> }): Style {
  const first = k.elements.find((e) => e.number === 0) ?? k.elements[0];
  if (!first) throw new Error(`"${k.name}" has no elements.`);
  const [num, den0] = first.timeSignature;
  const den = ([2, 4, 8, 16] as const).find((d) => d === den0) ?? 4;
  const korgBar = (KORG_PPQ * 4 * num) / den;
  const ourBar = (PPQ * 4 * num) / den;
  const scale = PPQ / KORG_PPQ;
  const settings = first.settings ?? k.elements.find((e) => e.settings)?.settings ?? undefined;

  const byElement = k.elements.map((el) => ({ el, played: playElement(k, el) }));
  const target = sourceQuality(byElement.flatMap((x) => x.played));
  const parts = new Map<string, Part>();
  const sections: Partial<Record<SectionId, Section>> = {};
  let total = 0;
  for (const { el, played } of byElement) {
    const id = SECTIONS[el.number];
    const cv = mainCv(el);
    if (!id || !cv) continue;
    if (new Set(el.chordTable).size > 1) notes.dropped.add('variations');
    const bars = Math.max(1, Math.min(16, Math.round(cv.master.length / korgBar)));
    const phrases: Record<string, NoteEvent[]> = {};
    for (const p of played) {
      if (p.kind === KIND_GUITAR) {
        notes.dropped.add('guitar');
        continue;
      }
      if (p.styleTrack === 1) notes.dropped.add('perc');
      const slot = p.styleTrack <= 1 ? 0 : Math.min(7, p.styleTrack);
      const part = [...parts.values()].find((x) => x.channel === makePart(slot, undefined).channel) ?? makePart(slot, settings?.[slot]);
      parts.set(part.id, part);
      const list = (phrases[part.id] ??= []);
      for (const n of p.notes) {
        const t = Math.round(n.t * scale);
        if (t >= bars * ourBar) continue;
        if (part.role === 'drums' && (n.n < 27 || n.n > 87)) notes.dropped.add('kit');
        list.push({ t, n: part.role === 'drums' ? n.n : toSource(n.n, p.chord, part, target), v: Math.max(1, Math.min(127, n.v)), d: Math.max(1, Math.round(n.d * scale)) });
      }
      total += p.notes.length;
    }
    for (const list of Object.values(phrases)) list.sort((a, b) => a.t - b.t || a.n - b.n);
    if (Object.values(phrases).some((l) => l.length)) sections[id] = { bars, phrases };
  }
  if (!sections.mainA) {
    const other = (['mainB', 'mainC', 'mainD'] as SectionId[]).find((s) => sections[s]);
    if (!other) throw new Error(`"${k.name}" has no playable Variation.`);
    sections.mainA = sections[other];
  }
  if (k.tempo === null) notes.dropped.add('tempo');
  return {
    format: STYLE_FORMAT,
    schemaVersion: STYLE_SCHEMA_VERSION,
    id: `${slugify(k.name)}-korg`.slice(0, 64),
    name: k.name,
    category: 'Korg (yours)',
    tempo: k.tempo ?? 120,
    timeSignature: [Math.min(16, num), den],
    ppq: PPQ,
    swing: 0,
    sourceChord: { root: 0, quality: target },
    status: 'in-review',
    credits: [{ name: 'Imported Korg style', role: `${fileName} (${total} notes)` }],
    license: 'Imported from a Korg style file you own: for your personal use only, not for sharing or redistribution.',
    parts: [...parts.values()].sort((a, b) => a.channel - b.channel),
    sections,
  };
}

const WARNINGS: Record<string, string> = {
  variations: 'Korg plays other patterns for some chord types (minor, 7th...): the pattern for major chords is used for every chord.',
  guitar: 'Guitar Mode tracks (strums written as trigger notes) were left out.',
  perc: 'The Percussion track was joined to the Drum kit.',
  kit: 'Some drum sounds exist only on Korg kits and may be silent or different on your keyboard.',
  tempo: 'This bank does not store a tempo the app can read: 120 BPM was used.',
};

/** Import every style in a Korg Pa bank. `fileName` names the bank in each style's credits. */
export function importKorgStyles(bytes: Uint8Array, fileName: string): KorgImport {
  const bank = readKorgBank(bytes);
  const notes = { dropped: new Set<string>() };
  const styles: Style[] = [];
  const failed: string[] = [];
  const used = new Set<string>();
  for (const b of bank.styles) {
    try {
      const style = convertStyle(readKorgStyle(b.style, b.settings), fileName, notes);
      for (let i = 2; used.has(style.id); i++) style.id = `${style.id.replace(/-\d+$/, '').slice(0, 60)}-${i}`;
      used.add(style.id);
      styles.push(style);
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  const warnings = [...notes.dropped].map((d) => WARNINGS[d]!).filter(Boolean);
  warnings.push('Korg sounds are played with the General MIDI voice of the same number on your keyboard, so some sounds differ from the original.');
  if (bank.encrypted) warnings.push(`${bank.encrypted} style${bank.encrypted === 1 ? ' is' : 's are'} locked to one Korg keyboard and could not be read.`);
  if (failed.length) warnings.push(`${failed.length} style${failed.length === 1 ? '' : 's'} could not be read: ${failed.slice(0, 2).join('; ')}`);
  if (!styles.length) throw new Error(failed[0] ?? (bank.encrypted ? 'Every style in this bank is locked to one Korg keyboard.' : 'This bank has no styles.'));
  return { styles, warnings };
}
