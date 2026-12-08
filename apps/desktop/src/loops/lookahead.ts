/**
 * The band normally works 40 ms ahead. A loop must start earlier than that (by the speaker's own
 * delay, about 50 ms on the piano) to land with the band, so while a style with a loop is loaded
 * the band looks further ahead: the speaker's delay plus a margin for the 10 ms timer.
 */
const NORMAL_LOOKAHEAD_MS = 40;
const LOOP_MARGIN_MS = 20;

/** The band's lookahead (ms) for the loaded style. */
export function lookaheadFor(hasLoops: boolean, latencyMs: number, offsetMs: number): number {
  return hasLoops ? Math.max(NORMAL_LOOKAHEAD_MS, Math.round(latencyMs - offsetMs + LOOP_MARGIN_MS)) : NORMAL_LOOKAHEAD_MS;
}
