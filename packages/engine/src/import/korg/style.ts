/**
 * The inside of one Korg Pa style. A style has up to 15 elements (Variation 1-4, then Intro 1-2,
 * Fill 1-2, Ending 1-2, Break, Intro 3 / count-in, Ending 3, Fill 3-4). Each element has up to 6
 * chord variations (CV) chosen by the chord type played, plus a sound and range per style track
 * (0 Drum, 1 Percussion, 2 Bass, 3-7 Accompaniment 1-5). A CV's master track starts and stops its
 * entries; one table for the whole style maps every entry, in order, to a shared MIDI track.
 */
import { LEAF, type Chunk } from './chunks.ts';
import { readMaster, readTrack, type KorgTrack, type MasterTrack } from './events.ts';

export interface TrackSetting {
  expression: number;
  bankMsb: number;
  bankLsb: number;
  program: number;
  low: number;
  high: number;
}

export interface KorgElement {
  /** 0-3 Variation 1-4, then Intro 1, Intro 2, Fill 1, Fill 2, Ending 1, Ending 2, Break, Intro 3, Ending 3, Fill 3, Fill 4. */
  number: number;
  timeSignature: [number, number];
  /** Which CV plays for each Korg chord type (0 major, 7 minor, 9 m7, 12 7th, ...). */
  chordTable: number[];
  settings: TrackSetting[] | null;
  /** By CV number: its master track and, per entry, the 0-based MIDI track it plays. */
  cvs: Map<number, { master: MasterTrack; tracks: number[] }>;
}

export interface KorgStyle {
  name: string;
  /** From the style's settings; null when unknown (older banks). */
  tempo: number | null;
  tracks: KorgTrack[];
  elements: KorgElement[];
}

const bits = (mask: number, count: number) => [...Array(count).keys()].filter((i) => mask & (1 << i));
const leaf = (c: Chunk[], type: number) => c.find((x) => x.type === type && x.flags & LEAF);

function readInfo(c: Chunk): { name: string; withData: number } {
  const d = c.data;
  const n = d[0] ?? 0;
  const name = String.fromCharCode(...d.subarray(1, 1 + n)).replace(/\0.*$/, '').trim();
  const p = 1 + n; // then: 2 + 1 unknown bytes, enabled elements (16-bit), 11 unknown bytes
  const enabled = (d[p + 3]! << 8) | d[p + 4]!;
  const withData = (c.version & 0xff) > 2 ? (d[p + 16]! << 8) | d[p + 17]! : enabled;
  return { name: name || 'Korg style', withData };
}

function readElementInfo(c: Chunk): { cvMask: number; timeSignature: [number, number]; chordTable: number[] } {
  const d = c.data;
  let p = 1;
  if (c.version >> 8 === 0) p++; // older elements keep one NTT byte here
  const ts = d[p++] ?? 0x22;
  const n = d[p++] ?? 0;
  return { cvMask: d[0] ?? 1, timeSignature: [Math.max(1, ts >> 3), 1 << (ts & 7)], chordTable: [...d.subarray(p, p + n)] };
}

function readSettings(c: Chunk | undefined): TrackSetting[] | null {
  if (!c || c.data.length < 48) return null;
  const d = c.data;
  return [...Array(8).keys()].map((k) => ({
    expression: d[k * 6]!, bankMsb: d[k * 6 + 1]!, bankLsb: d[k * 6 + 2]!, program: d[k * 6 + 3]!, low: d[k * 6 + 4]!, high: d[k * 6 + 5]!,
  }));
}

/** Style tempo from its settings (the newer format only). */
function readTempo(settings: Chunk[] | null): number | null {
  const find = (cs: Chunk[]): Chunk | undefined => {
    for (const c of cs) {
      if (c.id === 0x04020008) return c;
      const inner = find(c.children);
      if (inner) return inner;
    }
    return undefined;
  };
  const c = settings && find(settings);
  if (!c) return null;
  const d = c.data;
  let p = 4;
  if (d[p] === 0) {
    p += 4;
    for (let s = 0; s < 2; s++) {
      while (p < d.length && d[p] !== 0) p++;
      p++;
    }
    p += 4 + (((d[p]! << 24) >>> 0) + (d[p + 1]! << 16) + (d[p + 2]! << 8) + d[p + 3]!);
  } else p++;
  const tempo = d[p + 1];
  return tempo !== undefined && tempo >= 20 && tempo <= 300 ? tempo : null;
}

/** Read one style from its chunk tree (and its settings, for the tempo). */
export function readKorgStyle(styleChunks: Chunk[], settings: Chunk[] | null): KorgStyle {
  const root = styleChunks[0];
  if (!root || root.type !== 1) throw new Error('The style data is not in a known Korg format.');
  const infoChunk = leaf(root.children, 1);
  if (!infoChunk) throw new Error('The style has no name block.');
  const info = readInfo(infoChunk);

  const list = root.children.find((c) => c.type === 2 && !(c.flags & LEAF));
  if (!list) throw new Error('The style has no MIDI tracks.');
  const mapChunk = leaf(list.children, 1);
  const map: number[] = [];
  if (mapChunk) {
    const d = mapChunk.data;
    const n = (d[2]! << 8) | d[3]!;
    for (let k = 0; k < n; k++) map.push(((d[4 + 2 * k]! << 8) | d[5 + 2 * k]!) - 1);
  }
  const tracks = list.children.filter((c) => c !== mapChunk && c.type >= 2 && c.type <= 5).map((c) => readTrack(c.data));

  const elements: KorgElement[] = [];
  const numbers = bits(info.withData, 15);
  let next = 0; // the next entry in the style-wide table
  root.children.filter((c) => c.type === 3 && !(c.flags & LEAF)).forEach((el, k) => {
    const ei = leaf(el.children, 1);
    if (!ei) return;
    const { cvMask, timeSignature, chordTable } = readElementInfo(ei);
    const masters = el.children.filter((c) => c.type === 3 && c.flags & LEAF);
    const cvs: KorgElement['cvs'] = new Map();
    bits(cvMask, 8).forEach((cv, m) => {
      const chunk = masters[m];
      if (!chunk) return;
      const master = readMaster(chunk.data);
      cvs.set(cv, { master, tracks: master.entries.map(() => map[next++] ?? -1) });
    });
    elements.push({ number: numbers[k] ?? k, timeSignature, chordTable, settings: readSettings(leaf(el.children, 2)), cvs });
  });
  if (map.length && next !== map.length) throw new Error('The style\'s track table does not match its elements: the file may be damaged.');
  return { name: info.name, tempo: readTempo(settings), tracks, elements };
}

/** A track's notes as one entry plays them (in Korg ticks from the element's start), with its recording chord. */
export interface Played {
  styleTrack: number;
  kind: number;
  notes: { t: number; n: number; v: number; d: number }[];
  chord: KorgTrack['chord'];
}

/**
 * What a chord variation plays: each entry's MIDI track from where it starts until it is stopped
 * (or the element ends), repeating when the track is shorter than that.
 */
export function playVariation(style: KorgStyle, cv: { master: MasterTrack; tracks: number[] }): Played[] {
  const { master } = cv;
  const out: Played[] = [];
  master.entries.forEach((entry, e) => {
    const track = style.tracks[cv.tracks[e] ?? -1];
    if (!track || !track.notes.length || track.length <= 0) return;
    const mine = master.commands.filter((c) => c.entry === e).sort((a, b) => a.t - b.t);
    const notes: Played['notes'] = [];
    mine.forEach((c, k) => {
      if (!c.on) return;
      const end = Math.min(master.length, mine.slice(k + 1).find((x) => x.t > c.t)?.t ?? master.length);
      for (let base = c.t; base < end; base += track.length) {
        for (const n of track.notes) {
          const t = base + n.t;
          if (t >= end) break;
          notes.push({ t, n: n.n, v: n.v, d: Math.max(1, Math.min(n.d, end - t)) });
        }
      }
    });
    if (notes.length) out.push({ styleTrack: entry.track, kind: entry.kind, notes, chord: track.chord });
  });
  return out;
}
