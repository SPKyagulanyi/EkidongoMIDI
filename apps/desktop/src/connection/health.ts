/**
 * Keyboard connection health: notice a dropout, reconnect, recover.
 *
 * A USB keyboard can drop out mid-song (a loose cable, a charger plugged in). Rust reports it
 * ("midi-health"): the port left Windows' list, sending to it fails, or (Roland pianos) it stops
 * answering the app's "are you still there?" question (src-tauri/src/alive.rs). The app then reconnects by
 * itself as soon as the keyboard is back. If that does not bring the sound back (Windows' MIDI service
 * can keep failing a program after a dropout, until the program or the service restarts), it offers
 * to restart Windows' MIDI service or the app. Everything is written to the log.
 */
import { listPorts, logEvent, onMidiHealth, type MidiHealth } from '../bridge.ts';
import { $ } from '../ui/dom.ts';
import { connect } from './connect.ts';
import { useController, wantedController } from './controller.ts';
import { savedDevicesPresent, savedPorts } from './devices.ts';

export type Health = 'ok' | 'lost' | 'reconnecting' | 'stuck' | 'fixing';
let health: Health = 'ok';
let connectionId = 0;
let reconnecting = false;
let lastAutoReconnect = 0;
/** Ends the reconnect loop's wait early (the keyboard is back). */
let wakeReconnect: (() => void) | null = null;
/** A send failure this soon after reconnecting means reconnecting did not help. */
const RECOVERY_WINDOW_MS = 20000;

export const HEALTH_TEXT: Record<Health, string> = {
  ok: '',
  lost: 'Keyboard connection lost. It reconnects by itself when the keyboard is back.',
  reconnecting: 'Reconnecting to the keyboard…',
  stuck: 'The keyboard is plugged in, but EkidongoMIDI can\'t reach it. Restart EkidongoMIDI: it reconnects and the band carries on.',
  fixing: 'EkidongoMIDI closes, Windows restarts its MIDI service (allow it when Windows asks), then EkidongoMIDI opens again by itself…',
};

export const currentHealth = () => health;
/** The connection Rust's health reports must name (an old connection's are ignored). */
export const setConnectionId = (id: number) => void (connectionId = id);

export function setHealth(h: Health, note = ''): void {
  health = h;
  const banner = $('connBanner');
  banner.hidden = h === 'ok' && !note;
  banner.classList.toggle('good', h === 'ok');
  $('connText').textContent = note || HEALTH_TEXT[h];
  $('connActions').hidden = h !== 'stuck';
  // Off the playing page (e.g. at startup), the same advice shows under the recovery buttons.
  if (h === 'stuck') { $('fixMsg').className = 'msg'; $('fixMsg').textContent = note || HEALTH_TEXT.stuck; }
  $('settingsBtn').classList.toggle('lost', h !== 'ok');
  if (h === 'ok' && note) setTimeout(() => { if (health === 'ok') $('connBanner').hidden = true; }, 5000);
}

/** Reconnect to the saved keyboard as soon as it is in Windows' list (tries for about two minutes). */
async function autoReconnect(): Promise<void> {
  if (reconnecting) return;
  reconnecting = true;
  let failures = 0;
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      const saved = savedPorts();
      if (!saved || health === 'fixing') return;
      const ports = await listPorts().catch(() => null);
      if (ports && savedDevicesPresent(ports, saved)) {
        setHealth('reconnecting');
        logEvent('info', `auto-reconnect attempt ${attempt + 1}`);
        lastAutoReconnect = performance.now();
        if (await connect(saved.input, saved.output, { auto: true })) {
          const ctl = wantedController();
          if (ctl && ports.inputs.includes(ctl)) await useController(ctl);
          setHealth('ok', 'Keyboard reconnected.');
          return;
        }
        if (++failures >= 3) return setHealth('stuck');
      } else if (health !== 'lost') setHealth('lost');
      await new Promise<void>((r) => {
        const t = setTimeout(r, 2000);
        wakeReconnect = () => { clearTimeout(t); r(); };
      });
      wakeReconnect = null;
    }
    setHealth('stuck');
  } finally {
    reconnecting = false;
  }
}

function onHealth(h: MidiHealth): void {
  if (h.connection !== connectionId || health === 'fixing') return; // an old connection, or recovering
  logEvent(h.state === 'lost' ? 'warn' : 'info', `keyboard ${h.state}: ${h.reason}`);
  if (h.state === 'lost') {
    // Sends failing (or the keyboard not answering) again right after a reconnect: opening the port
    // again is not enough.
    const repeat = h.reason.startsWith('sending') || h.reason.startsWith('the keyboard stopped answering');
    if (repeat && performance.now() - lastAutoReconnect < RECOVERY_WINDOW_MS) return setHealth('stuck');
    setHealth('lost');
    // Sends failing with the keyboard still listed: it is opened again at once. Unplugged: the loop
    // waits for it (and polls, in case "back" is missed).
    void autoReconnect();
  } else if (h.state === 'back') {
    if (wakeReconnect) wakeReconnect(); // the loop is waiting: try now
    else void autoReconnect();
  }
}

export function initHealth(): void {
  void onMidiHealth(onHealth).catch(() => { /* not in the app shell */ });
}
