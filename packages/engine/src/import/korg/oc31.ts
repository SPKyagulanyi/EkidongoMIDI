/**
 * OC31: the LZ-style compression Korg Pa keyboards use inside style banks. A block is "OC31", the
 * uncompressed size (32-bit little-endian), then commands: a literal run copies bytes as they are, a
 * back-reference repeats earlier output (and may copy up to 3 literal bytes after it). The stream can
 * end with 01 00 00, then one check byte: the XOR of every output byte.
 *
 * The command layout was worked out and first published by the KORG-Tools project
 * (github.com/aczwink/KORG-Tools, GPL-3.0); this is our own implementation of it.
 */

/** Largest block we accept (a whole Pa bank is a few megabytes). */
const MAX_OUTPUT = 64 * 1024 * 1024;

export function isOc31(b: Uint8Array): boolean {
  return b.length >= 8 && b[0] === 0x4f && b[1] === 0x43 && b[2] === 0x33 && (b[3] === 0x31 || b[3] === 0x32);
}

/** Decompress one OC31 block. Throws on damaged data (a bad reference, short input or a wrong check byte). */
export function decompressOc31(b: Uint8Array): Uint8Array {
  if (!isOc31(b)) throw new Error('not an OC31 block');
  const size = (b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24)) >>> 0;
  if (size > MAX_OUTPUT) throw new Error('OC31 block too large');
  const out = new Uint8Array(size);
  let i = 8;
  let o = 0;
  const byte = () => {
    if (i >= b.length) throw new Error('OC31 data ends early');
    return b[i++]!;
  };
  const word = () => (byte() << 8) | byte();
  const literal = (n: number) => {
    if (i + n > b.length || o + n > size) throw new Error('OC31 literal runs past the end');
    out.set(b.subarray(i, i + n), o);
    i += n;
    o += n;
  };

  while (o < size) {
    const f = byte();
    if (f < 0x10) {
      literal(f === 0 ? byte() + 0x12 : f === 1 ? word() : f + 2);
      continue;
    }
    let length: number;
    let distance: number;
    let extra: number;
    if (f >= 0x40) {
      const p = byte();
      length = (f >> 5) + 1;
      distance = ((f & 0x1f) << 6) | (p >> 2);
      extra = p & 3;
    } else {
      // 0x20-0x3f: near references; 0x10-0x1f: far ones (16 K or 32 K further back).
      const near = f >= 0x20;
      const ind = near ? f & 0x1f : f & 7;
      length = ind === 0 ? byte() + (near ? 0x22 : 0x0a) : ind === 1 ? word() : ind + 2;
      const t = word();
      distance = (t >> 2) + (near ? 0 : 0x4000 + (f & 8 ? 0x4000 : 0));
      extra = t & 3;
    }
    const from = o - distance - 1;
    if (from < 0 || o + length > size) throw new Error('OC31 reference out of range');
    for (let k = 0; k < length; k++) out[o + k] = out[from + k]!;
    o += length;
    if (extra) literal(extra);
  }

  if (b[i] === 1 && b[i + 1] === 0 && b[i + 2] === 0) i += 3;
  if (i < b.length) {
    let check = 0;
    for (const x of out) check ^= x;
    if (b[i] !== check) throw new Error('OC31 check byte does not match: the file is damaged');
  }
  return out;
}
