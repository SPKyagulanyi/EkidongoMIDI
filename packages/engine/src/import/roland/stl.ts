/**
 * Reading a Roland arranger style file (.STL: E-series, BK, G-70, and the styles in Roland's Piano
 * App). Layout as worked out by others (Peter Jazz's "AK47m" notes, std66's RolandStyleReader,
 * imzzdenis's sra), checked here against real files; this is our own code.
 *
 * A file holds one or two containers. Each starts with the signature "G8" or "EV", the style's name,
 * the tempo (500000 / a big-endian 16-bit divisor = quarter notes per minute) and the time signature,
 * then three tables of 384 slots at byte 58: where each track starts (32-bit, little-endian, from the
 * container's start), a length in bars, and its length in bytes. Slot = part * 48 + level * 24 +
 * section * 3 + chord: 8 parts (Drums, Bass, Acc 1-6), Basic or Advanced, 8 sections, and one
 * recording per chord type (major, minor, 7th; all over C). An unused slot points nowhere useful.
 *
 * A track is a run of 6-byte records: [delta, kind, part, a, b, c]. The delta (ticks at 120 per
 * quarter) places the NEXT record. Kind < 128 is a note (a = velocity, c = length; 255 means the
 * next record for that note continues it); E5 program (b), E6 controller (b = c), EB pitch bend,
 * 80 just waits, 8F ends the track.
 */

export const STL_PPQ = 120;
const HEADER = 58;
const SLOTS = 384;
const ADDRESSES = HEADER;
const LENGTHS = HEADER + SLOTS * 6;
const TABLES_END = HEADER + SLOTS * 8;
const END = 0x8f;

export type StlLevel = 'basic' | 'advanced';
/** Roland's sections in slot order (3 and 6 repeat 2 and 5 where present). */
export const STL_SECTIONS = ['intro', 'original', 'variation', 'variation2', 'fillOriginal', 'fillVariation', 'fillVariation2', 'ending'] as const;
export type StlSection = (typeof STL_SECTIONS)[number];

export interface StlNote {
  t: number;
  n: number;
  v: number;
  d: number;
}

export interface StlTrack {
  /** 0 Drums, 1 Bass, 2-7 Acc 1-6. */
  part: number;
  level: StlLevel;
  section: StlSection;
  notes: StlNote[];
  /** Length in ticks (all the deltas, waits included). */
  ticks: number;
  /** The first program change (General MIDI number), if any. */
  program: number | null;
  /** Controllers set at the start (pan 10, expression 11, reverb 91, chorus 93...). */
  start: Map<number, number>;
  bends: boolean;
}

export interface StlStyle {
  name: string;
  tempo: number;
  timeSignature: [number, number];
  /** The major-chord recording of every track in the first container. */
  tracks: StlTrack[];
  /** Whether a second container (more intros, fills and endings) follows. */
  second: boolean;
}

const magicAt = (b: Uint8Array, at: number) => (b[at] === 0x47 && b[at + 1] === 0x38) || (b[at] === 0x45 && b[at + 1] === 0x56); // "G8" or "EV"

/** Whether these bytes look like a Roland style file. */
export function isRolandStyle(b: Uint8Array): boolean {
  // Bytes 22-23 (00 78) and 56-57 (00 03) are the same in every Roland style seen; byte 18 is not.
  return b.length > TABLES_END && magicAt(b, 0) && b[20]! + b[21]! > 0 && b[22] === 0 && b[23] === 0x78 && b[56] === 0 && b[57] === 3;
}

function readTrack(b: Uint8Array, at: number, len: number, part: number, level: StlLevel, section: StlSection): StlTrack {
  const notes: StlNote[] = [];
  const open = new Map<number, StlNote>(); // notes whose length goes on in the next record
  const start = new Map<number, number>();
  let program: number | null = null;
  let bends = false;
  let t = 0;
  for (let o = at; o + 6 <= Math.min(b.length, at + len); o += 6) {
    const [delta, kind, , a, x, c] = b.subarray(o, o + 6) as unknown as number[];
    if (kind === END) break;
    if (kind! < 0x80) {
      const going = open.get(kind!);
      if (going) going.d = t + c! - going.t;
      else notes.push({ t, n: kind!, v: Math.max(1, Math.min(127, a!)), d: c! });
      if (c === 255) open.set(kind!, going ?? notes[notes.length - 1]!);
      else open.delete(kind!);
    } else if (kind === 0xe5) {
      if (program === null && x! < 128) program = x!;
    } else if (kind === 0xe6) {
      if (t === 0 && x! < 128 && !start.has(x!)) start.set(x!, Math.min(127, c!));
    } else if (kind === 0xeb) bends = true;
    t += delta!;
  }
  for (const n of notes) n.d = Math.max(1, n.d);
  return { part, level, section, notes, ticks: t, program, start, bends };
}

/** The tracks in one container: the major-chord recording of each part, level and section. */
function readContainer(b: Uint8Array, base: number): { tracks: StlTrack[]; end: number } {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tracks: StlTrack[] = [];
  let end = base + TABLES_END;
  for (let slot = 0; slot < SLOTS; slot++) {
    const at = base + view.getUint32(base + ADDRESSES + slot * 4, true);
    const len = view.getUint16(base + LENGTHS + slot * 2, true);
    if (at + 6 > b.length || !(b[at + 1]! & 0x80)) continue; // unused: tracks open with a setting, not a note
    end = Math.max(end, at + len);
    const within = slot % 48;
    if (within % 3 !== 0) continue; // minor and 7th recordings: the engine re-pitches the major one
    const level: StlLevel = within >= 24 ? 'advanced' : 'basic';
    tracks.push(readTrack(b, at, len, Math.floor(slot / 48), level, STL_SECTIONS[Math.floor((within % 24) / 3)]!));
  }
  return { tracks, end };
}

/** Read a Roland style file. `fallbackName` is used when the stored name is empty. */
export function readStl(b: Uint8Array, fallbackName = 'Roland style'): StlStyle {
  if (!isRolandStyle(b)) throw new Error('This is not a Roland style file.');
  const name = String.fromCharCode(...b.subarray(2, 18)).replace(/[\0 ]+$/, '').trim() || fallbackName;
  const divisor = (b[20]! << 8) | b[21]!;
  const tempo = Math.max(20, Math.min(400, Math.round(500000 / divisor)));
  const num = Math.max(1, Math.min(16, b[24]!));
  const den = 2 ** Math.min(4, b[25]!);
  const { tracks, end } = readContainer(b, 0);
  return { name, tempo, timeSignature: [num, den], tracks, second: b.length > end + TABLES_END && magicAt(b, end) };
}
