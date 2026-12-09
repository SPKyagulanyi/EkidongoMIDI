/**
 * Settings › Phone remote: turn the local web server on or off, show its address, QR code and PIN,
 * send it the band's state, and run what the phone asks for (like a pedal press).
 * Off by default; left on, it starts again with the app. The PIN stays the same until "New PIN".
 */
import { listen } from '@tauri-apps/api/event';
import { app, status } from '../app.ts';
import { remoteState, startRemote, stopRemote } from '../bridge.ts';
import { runAction } from '../controls/panel.ts';
import { activeSetlist } from '../library.ts';
import { recall } from '../registrations/panel.ts';
import { pianoValues, setPiano } from '../piano/piano.ts';
import { KEYS } from '../storage.ts';
import { $, say } from '../ui/dom.ts';
import { newPin, phoneState, readPhoneRequest } from './state.ts';
import './remote.css';

const PUSH_MS = 150;
let running = false;

function pin(): string {
  let p = localStorage.getItem(KEYS.remotePin);
  if (!p || !/^\d{4,8}$/.test(p)) localStorage.setItem(KEYS.remotePin, (p = newPin()));
  return p;
}

function songInfo() {
  const list = activeSetlist(app.lib);
  if (!list?.entries.length) return null;
  return { title: list.entries[app.lib.position]?.title ?? '', pos: app.lib.position, count: list.entries.length };
}

function push(): void {
  if (!running) return;
  const s = status();
  if (!s) return;
  void remoteState(JSON.stringify(phoneState(s, { regs: app.lib.bank, song: songInfo(), piano: pianoValues() }))).catch(() => {});
}

function onRequest(r: { action: string; n?: number }): void {
  const req = readPhoneRequest(r);
  if (!req || !app.engine) return;
  if (req.kind === 'action') return runAction(req.action);
  if (req.kind === 'piano') return void setPiano(req.setting, req.value).catch(() => {});
  const reg = app.lib.bank[req.index];
  if (reg) recall(reg);
}

function render(info: { url: string; qr: string } | null): void {
  $('remoteInfo').hidden = !info;
  $<HTMLInputElement>('remoteOn').checked = !!info;
  if (!info) return;
  $('remoteUrl').textContent = info.url;
  $('remotePin').textContent = pin();
  // The SVG is made by the app itself (the qrcode crate), never from outside.
  $('remoteQr').innerHTML = info.qr;
}

async function turn(on: boolean): Promise<void> {
  const msg = $('remoteMsg');
  msg.textContent = '';
  try {
    if (on) {
      const info = await startRemote(pin());
      running = true;
      render(info);
      say(msg, 'Phone remote on. Scan the code with the phone (on the same Wi-Fi). Windows may ask to allow EkidongoMIDI on private networks: say yes.', true);
    } else {
      running = false;
      await stopRemote();
      render(null);
    }
    localStorage.setItem(KEYS.remoteOn, on ? 'on' : 'off');
  } catch (e) {
    running = false;
    render(null);
    msg.textContent = String(e);
  }
}

export function initRemote(): void {
  $('remoteOn').addEventListener('change', () => void turn($<HTMLInputElement>('remoteOn').checked));
  $('remoteNewPin').addEventListener('click', () => {
    localStorage.setItem(KEYS.remotePin, newPin());
    if (running) void turn(true); // phones need the new PIN: the code shows it
  });
  void listen<{ action: string; n?: number }>('remote-action', (e) => onRequest(e.payload));
  window.setInterval(push, PUSH_MS);
  if (localStorage.getItem(KEYS.remoteOn) === 'on') void turn(true);
}
