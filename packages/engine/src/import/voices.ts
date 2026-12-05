/**
 * Choosing the General MIDI voice for an imported Yamaha part.
 *
 * Yamaha's regular voices (bank MSB 0, LSB 0 or 112-127) number their programs like General MIDI,
 * so the program is kept. Mega Voices (MSB 8) and other Yamaha banks number them differently: a
 * Mega bass on program 17 is not a Percussive Organ. For those, and for parts with no program at
 * all, the voice comes from the part's name ("Bass", "MuteGt", "Strs"), which style authors set; if
 * the name says nothing, from the part's role. A clear name also wins over a program from a
 * different instrument family, even in bank 0.
 */
import type { Part } from '../style/schema.ts';

type Family = 'piano' | 'chromatic' | 'organ' | 'guitar' | 'bass' | 'strings' | 'brass' | 'reed' | 'pipe' | 'pad' | 'choir';

/** GM instrument family of a program number. */
export function familyOf(program: number): Family | 'other' {
  const g = Math.floor(program / 8);
  return (['piano', 'chromatic', 'organ', 'guitar', 'bass', 'strings', 'strings', 'brass', 'reed', 'pipe', 'other', 'pad'] as const)[g] ?? 'other';
}

/** Name patterns, most specific first: [pattern, GM program, family]. Names are lower-cased with spaces removed. */
const NAME_RULES: readonly [RegExp, number, Family][] = [
  [/synbass|synthbass|synbs|sbass|synbas/, 38, 'bass'],
  [/slap/, 36, 'bass'],
  [/fretless|frtls/, 35, 'bass'],
  [/acbass|acousticbass|abass|upright|woodbass|contrabass/, 32, 'bass'],
  [/bass|^bs$/, 33, 'bass'],
  [/clean|^cln/, 27, 'guitar'],
  [/nylon|^ngt|classic|spanish/, 24, 'guitar'],
  [/steel|folkgt|acgt|acougt|acousticg|^agt/, 25, 'guitar'],
  [/jazzgt|jazzgui|jzgt/, 26, 'guitar'],
  [/mute|mtgt|mtgtr|^mgt/, 28, 'guitar'],
  [/overdr|odgt/, 29, 'guitar'],
  [/dist|rockgt|heavy/, 30, 'guitar'],
  [/gt|gtr|guit|gui$/, 27, 'guitar'],
  [/synstr|synthstr|sstr/, 50, 'strings'],
  [/pizz/, 45, 'strings'],
  [/str|violin|viola|cello|orch/, 48, 'strings'],
  [/choir|vox|aah|ooh|voice/, 52, 'choir'],
  [/rockorg|rorg/, 18, 'organ'],
  [/church|pipeorg|pipe/, 19, 'organ'],
  [/percorg|porg/, 17, 'organ'],
  [/org|b3|hammond/, 16, 'organ'],
  [/accord|acdn|acc$|bandoneon/, 21, 'reed'],
  [/harmonica/, 22, 'reed'],
  [/^ep|epiano|elpiano|rhodes|wurli|dx/, 4, 'piano'],
  [/clav/, 7, 'piano'],
  [/pf|piano|pno|grand/, 0, 'piano'],
  [/marimba|mrb/, 12, 'chromatic'],
  [/vib/, 11, 'chromatic'],
  [/xylo/, 13, 'chromatic'],
  [/trumpet|trp|tp$/, 56, 'brass'],
  [/trombone|trb/, 57, 'brass'],
  [/horn|hrn/, 60, 'brass'],
  [/synbrass|synbrs|sbrs/, 62, 'brass'],
  [/brass|brs/, 61, 'brass'],
  [/tenor/, 66, 'reed'],
  [/sax/, 65, 'reed'],
  [/clarinet|clar/, 71, 'reed'],
  [/panflute|panfl/, 75, 'pipe'],
  [/flute|flt/, 73, 'pipe'],
  [/pad/, 89, 'pad'],
];

/** The voice a part's name asks for, if it names an instrument clearly. */
export function voiceFromName(name: string): { program: number; family: Family } | null {
  const n = name.toLowerCase().replace(/[^a-z]/g, '');
  for (const [re, program, family] of NAME_RULES) if (re.test(n)) return { program, family };
  return null;
}

/** Families that fit a name's family: a "Pad" may well be strings or a choir. */
const COMPATIBLE: Partial<Record<Family, readonly (Family | 'other')[]>> = {
  pad: ['pad', 'strings', 'choir', 'organ', 'other'],
  strings: ['strings', 'pad'],
  choir: ['choir', 'strings', 'pad'],
  piano: ['piano', 'chromatic'],
  organ: ['organ', 'reed'],
};

/** Without a usable program or name: what each role usually is on Yamaha styles. */
const ROLE_DEFAULTS: Record<Exclude<Part['role'], 'drums'>, number> = {
  bass: 33, // Fingered Bass
  chord: 27, // Clean Electric Guitar: most Mega Voices are guitars
  pad: 48, // String Ensemble
  phrase: 27,
};

/**
 * The GM program for an imported melodic part.
 * @param program the program change in the style's setup, if any
 * @param bankMsb the bank select MSB in the setup, if any (0 or none = GM numbering)
 */
export function gmVoiceFor(name: string, role: Exclude<Part['role'], 'drums'>, program: number | undefined, bankMsb: number | undefined): number {
  const fromName = voiceFromName(name);
  const gmNumbered = program !== undefined && (bankMsb === undefined || bankMsb === 0);
  if (gmNumbered) {
    if (!fromName) return program;
    const fam = familyOf(program);
    const fits = fam === fromName.family || (COMPATIBLE[fromName.family] ?? []).includes(fam);
    return fits ? program : fromName.program;
  }
  if (fromName) return fromName.program;
  // Unknown numbering and an unhelpful name: keep a program that fits the role, else the role's usual voice.
  if (program !== undefined && role === 'bass' && familyOf(program) === 'bass') return program;
  return ROLE_DEFAULTS[role];
}
