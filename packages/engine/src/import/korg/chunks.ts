/**
 * Korg Pa bank files (BANKnn.STY, USERnn.STY): a tree of chunks. Each chunk is a 32-bit id (type,
 * version major, version minor, flags) and a 32-bit size, both big-endian. Flag 0x08 marks a leaf
 * (data only), 0x20 OC31-compressed data, 0x40 encrypted data (paid packs locked to one keyboard,
 * which we cannot read). A bank holds a "KORF" header chunk, a table of contents, then one style
 * chunk (type 6) and its settings chunk (type 9, Korg's Single Touch Settings) per style.
 */
import { decompressOc31 } from './oc31.ts';

export const LEAF = 0x08;
const COMPRESSED = 0x20;
const ENCRYPTED = 0x40;

export interface Chunk {
  id: number;
  type: number;
  version: number; // major << 8 | minor
  flags: number;
  /** The chunk's data, decompressed. Empty for encrypted chunks. */
  data: Uint8Array;
  children: Chunk[];
  encrypted: boolean;
}

const be32 = (b: Uint8Array, p: number) => ((b[p]! << 24) >>> 0) + (b[p + 1]! << 16) + (b[p + 2]! << 8) + b[p + 3]!;

/** Read the chunks in `b` (and the chunks inside them, `depth` levels down). */
export function readChunks(b: Uint8Array, depth = 8): Chunk[] {
  const out: Chunk[] = [];
  let p = 0;
  while (p + 8 <= b.length) {
    const id = be32(b, p);
    const size = be32(b, p + 4);
    if (p + 8 + size > b.length) throw new Error('A chunk runs past the end of the file: it is cut short or damaged.');
    const flags = id & 0xff;
    const type = id >>> 24;
    const encrypted = (flags & ENCRYPTED) !== 0;
    let data = b.subarray(p + 8, p + 8 + size);
    if (encrypted) data = new Uint8Array(0);
    else if (flags & COMPRESSED) data = decompressOc31(data);
    const children = !encrypted && !(flags & LEAF) && type !== 0xfe && depth > 0 ? readChunks(data, depth - 1) : [];
    out.push({ id, type, version: (id >>> 8) & 0xffff, flags, data, children, encrypted });
    p += 8 + size;
  }
  return out;
}

/** True when the bytes look like a Korg Pa bank (a container chunk, then the "KORF" header). */
export function isKorgBank(b: Uint8Array): boolean {
  return b.length >= 28 && b[0] === 0x01 && b[16] === 0x0b && String.fromCharCode(b[23]!, b[24]!, b[25]!, b[26]!) === 'KORF';
}

export interface BankStyle {
  /** The style's chunk tree (inside the type 6 chunk). */
  style: Chunk[];
  /** Its settings chunk tree (type 9), when the bank has one. */
  settings: Chunk[] | null;
}

export interface KorgBank {
  styles: BankStyle[];
  /** Styles that are encrypted (locked to one keyboard) and were left out. */
  encrypted: number;
}

/** Read a bank: each style with its settings. */
export function readKorgBank(b: Uint8Array): KorgBank {
  if (!isKorgBank(b)) throw new Error('This is not a Korg Pa style bank.');
  const top = readChunks(b, 0)[0];
  if (!top) throw new Error('The style bank is empty.');
  const objects = readChunks(top.data, 0);
  const styles: BankStyle[] = [];
  let encrypted = 0;
  let last: BankStyle | null = null; // the style just read, waiting for its settings
  for (const o of objects) {
    if (o.type === 6) {
      last = null;
      if (o.encrypted) encrypted++;
      else styles.push((last = { style: readChunks(o.data), settings: null }));
    } else {
      if (o.type === 9 && !o.encrypted && last) last.settings = readChunks(o.data);
      last = null;
    }
  }
  return { styles, encrypted };
}
