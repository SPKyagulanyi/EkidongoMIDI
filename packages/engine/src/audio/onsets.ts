/**
 * Finding the hits in a percussion loop, so it can be cut into slices that follow any tempo.
 *
 * Method (energy flux): the signal's first difference (which favours the attack of a hit over its
 * body) gives a short-time energy in 256-sample hops, in dB. A hit is where that energy jumps by
 * more than THRESHOLD_DB above the quietest point just before it, at least MIN_GAP_S after the
 * last hit. Each slice starts PRE_ROLL_S before the jump, so no attack is cut.
 */

const HOP = 256;
const THRESHOLD_DB = 9;
const MIN_GAP_S = 0.06;
const PRE_ROLL_S = 0.003;
/** Quieter than this (dB below the loudest frame) is silence, not a hit. */
const FLOOR_DB = 45;
/** How far back to look for the quiet point before a jump. */
const LOOKBACK_S = 0.03;
/** A frame this far above the quiet point holds the start of the attack. */
const RISE_DB = 6;

/** Slice starts in seconds, rising, always beginning with 0 and at most `max` of them. */
export function detectOnsets(samples: Float32Array, sampleRate: number, max = 128): number[] {
  const frames = Math.floor(samples.length / HOP);
  if (frames < 2) return [0];
  const db = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * HOP + 1; i < (f + 1) * HOP; i++) {
      const d = samples[i]! - samples[i - 1]!;
      e += d * d;
    }
    db[f] = 10 * Math.log10(e / HOP + 1e-12);
  }
  const loudest = db.reduce((a, b) => Math.max(a, b), -Infinity);
  const back = Math.max(1, Math.round((LOOKBACK_S * sampleRate) / HOP));
  const gap = (MIN_GAP_S * sampleRate) / HOP;
  const hits: { f: number; jump: number }[] = [];
  for (let f = 1; f < frames; f++) {
    if (db[f]! < loudest - FLOOR_DB) continue;
    // A jump peaks at the frame where the energy stops rising.
    if (f + 1 < frames && db[f + 1]! > db[f]!) continue;
    let low = Infinity;
    for (let k = Math.max(0, f - back); k < f; k++) low = Math.min(low, db[k]!);
    const jump = db[f]! - low;
    if (jump < THRESHOLD_DB) continue;
    // The attack starts in the first frame that rises clearly above the quiet before it.
    // (walking back from the peak while it was still rising, so an earlier hit's tail is never taken).
    let start = f;
    while (start > 0 && f - start < back && db[start - 1]! >= low + RISE_DB && db[start - 1]! <= db[start]!) start--;
    const last = hits[hits.length - 1];
    if (last && start - last.f < gap) {
      if (jump > last.jump) hits[hits.length - 1] = { f: start, jump };
      continue;
    }
    hits.push({ f: start, jump });
  }
  // Too many: keep the strongest.
  const kept = hits.length > max - 1 ? [...hits].sort((a, b) => b.jump - a.jump).slice(0, max - 1).sort((a, b) => a.f - b.f) : hits;
  const out = [0];
  for (const h of kept) {
    const t = Math.max(0, (h.f * HOP) / sampleRate - PRE_ROLL_S);
    if (t - out[out.length - 1]! >= MIN_GAP_S / 2) out.push(Math.round(t * 1e5) / 1e5);
  }
  return out;
}
