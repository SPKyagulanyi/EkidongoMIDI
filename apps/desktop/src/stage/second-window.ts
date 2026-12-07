/**
 * The stage view in its own window, for a second monitor or a projector. The window shows only what
 * this one sends it (about 20 times a second); it has no engine of its own.
 */
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { StageSnapshot } from './snapshot.ts';

export const STAGE_WINDOW = 'stage';
export const STAGE_EVENT = 'stage-snapshot';
const SEND_EVERY_MS = 50;

let open = false;
let lastSent = 0;
let lastKey = '';

export const isStageWindowOpen = () => open;

/** Open the window (Rust creates it: see stage_window.rs), or bring it to the front. */
export async function openStageWindow(): Promise<void> {
  await invoke('open_stage_window');
  open = true;
  lastKey = ''; // send the first picture at once
}

export const STAGE_READY = 'stage-ready';
/** Sent when the main window (re)starts: an open stage window answers with STAGE_READY. */
export const STAGE_PING = 'stage-ping';

/** The stage window says when it is ready for pictures, and Rust when it has closed. */
export function initStageWindowEvents(): void {
  void listen(STAGE_READY, () => { open = true; lastKey = ''; lastSent = 0; }).catch(() => undefined);
  void listen('stage-window-closed', () => (open = false)).catch(() => undefined);
  void emitTo(STAGE_WINDOW, STAGE_PING).catch(() => undefined);
}

/** Send the latest snapshot (only when it changed, and not more often than needed). */
export function sendToStageWindow(s: StageSnapshot): void {
  const now = performance.now();
  if (now - lastSent < SEND_EVERY_MS) return;
  const key = JSON.stringify(s);
  if (key === lastKey) return;
  lastSent = now;
  lastKey = key;
  void emitTo(STAGE_WINDOW, STAGE_EVENT, s).catch(() => (open = false));
}
