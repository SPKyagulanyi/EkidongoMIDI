import {
  ArrangerEngine, GM_GROUPS, gmName, makeChord, noteName,
  type ChordMode, type EngineCommand, type EngineStatus, type MainId, type MasterSettings, type Style, type VoiceSlot,
} from '@ekidongo/engine';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import {
  builtinSoundfontStatus, cancelSoundfontDownload, defaultAudioOutput, openSoundSettings, connectPorts, deleteUserStyle, listStyleFiles, disconnectPorts, downloadBuiltinSoundfont, listPorts, listUserStyles, panicNow, pushThru,
  readMidiFile, readSetupFile, readSoundfont, runEngine, rustNow, saveUserStyle, send, setConsumed, connectController, setSound, syncClock, writeSetupFile,
  logEvent, onMidiHealth, openLogFolder, recoveryResult, restartMidiService, type MidiHealth,
} from './bridge.ts';
import { relaunch } from '@tauri-apps/plugin-process';
import { BuiltinSound, EQ_BANDS, FLAT_EQ, type EqSettings } from './sound.ts';
import { createComputerKeys } from './computer-keys.ts';
import { createMixer } from './mixer.ts';
import { createRecorder } from './recorder.ts';
import { appVersion, initObservability, reportError } from './observability.ts';
import { checkForUpdate, hasUpdate, installUpdate } from './updates.ts';
import {
  activeSetlist, BANK_SIZE, capture, exportSetups, importSetups, loadLibrary, moveEntry, newId, recallPlan, saveLibrary, step,
  type Registration, type Setlist,
} from './library.ts';
import { loadStyles } from './styles.ts';
import { ACTION_NAMES, CONTROL_ACTIONS, Controls, describeTrigger, loadControls, type ControlAction, type ControlDevice } from './controls.ts';
import { importYamahaStyle, validateStyle, YAMAHA_STYLE_EXTENSIONS } from '@ekidongo/engine';

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};
/** Create an element with properties and children. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

initObservability();

const SAVED_PORTS = 'ekidongo.ports';
const SAVED_STYLE = 'ekidongo.style';
const SAVED_SETTINGS = 'ekidongo.settings';
/** Path of the player's own SoundFont; absent = the built-in MuseScore General. */
const SAVED_SOUNDFONT = 'ekidongo.soundfont';
/** Pedals, pads and keys learned as app controls. */
const SAVED_CONTROLS = 'ekidongo.controls';
/** Choices in the device lists that aren't MIDI ports. */
const NO_KEYBOARD = '\u0000none';
const BUILTIN = '\u0000builtin';
const BUILTIN_LABEL = 'Built-in sound';
const CATEGORY_ORDER = ['My styles', 'Yamaha (yours)', 'African', 'East African', 'Church', 'Caribbean', 'Latin', 'Pop & RnB', 'Ballroom & March'];
const MODE_NAMES: Record<ChordMode, string> = { fingered: 'Fingered', onBass: 'Fingered On Bass', multi: 'Multi Finger', single: 'Single Finger', fullKeyboard: 'Full Keyboard' };

const { styles, errors } = loadStyles();
/** Styles that ship with the app (never removable); the rest are the player's own. */
const BUNDLED = new Set(styles.map((s) => s.id));
if (errors.length) console.warn('[styles] skipped invalid styles', errors);
let styleIndex = Math.max(0, styles.findIndex((s) => s.id === (localStorage.getItem(SAVED_STYLE) ?? 'afrobeat-live')));
let engine: ArrangerEngine | null = null;
let engineRunning = false;
let connectedPort = '';
const lib = loadLibrary();
let freeze = false;
let saving = false;
let clearing = false;

const SECTION_NAMES: Record<string, string> = { fillA: 'Fill', fillB: 'Fill', fillC: 'Fill', fillD: 'Fill', break: 'Break' };
const sectionName = (id: string) =>
  SECTION_NAMES[id] ?? id.replace(/^main/, 'Main ').replace(/^intro/, 'Intro ').replace(/^ending/, 'Ending ');

const status = (): EngineStatus | null => (engine ? engine.status(rustNow()) : null);
function command(cmd: EngineCommand) {
  engine?.command(cmd, rustNow());
}
function persist() {
  saveLibrary(lib);
}

// ---------- Pages ----------

type Page = 'settings' | 'perform' | 'mixer' | 'voices' | 'lists' | 'recorder';
const PAGES: Page[] = ['settings', 'perform', 'mixer', 'voices', 'lists', 'recorder'];
function showPage(p: Page) {
  if (p !== 'settings' && controls.learningAction) { controls.learn(null); renderControls(); }
  if (!$('recorder').hidden && p !== 'recorder') recorder.close();
  if (p !== 'perform') computerKeys.releaseAll();
  for (const id of PAGES) $(id).hidden = id !== p;
  if (p === 'mixer') mixer.open();
  else mixer.close();
  if (p === 'lists') renderLists();
}
const goBack = () => (connectedPort ? showPage('perform') : showPage('settings'));
document.querySelectorAll<HTMLButtonElement>('[data-back]').forEach((b) => b.addEventListener('click', goBack));
$('mixerBtn').addEventListener('click', () => showPage('mixer'));
$('recordBtn').addEventListener('click', () => {
  if (!engine) return;
  showPage('recorder');
  recorder.open();
});
$('listsBtn').addEventListener('click', () => showPage('lists'));
$('settingsBtn').addEventListener('click', () => {
  void refreshPorts();
  void refreshSoundPanel();
  syncSettingsForm();
  renderLibrary();
  renderControls();
  showPage('settings');
});

// ---------- Settings: devices ----------

async function refreshPorts(): Promise<{ inputs: string[]; outputs: string[] }> {
  const msg = $('connectMsg');
  try {
    const ports = await listPorts();
    const saved = savedPorts();
    fill($('inPort'), ports.inputs, saved?.input, [NO_KEYBOARD, 'No keyboard: play chords on the screen'], 'end');
    fill($('outPort'), ports.outputs, saved?.output, [BUILTIN, `${BUILTIN_LABEL} (this computer)`], ports.outputs.length ? 'end' : 'start');
    fillControllerList(ports.inputs);
    msg.className = 'msg';
    msg.textContent = ports.outputs.length || ports.inputs.length
      ? (connectedPort ? `Connected to ${connectedPort}.` : '')
      : 'No MIDI devices found. You can still play: choose "No keyboard" and "Built-in sound", then Connect.';
    if (connectedPort) msg.className = 'msg ok';
    return ports;
  } catch (e) {
    reportError(e, { step: 'list-ports' });
    // Built-in sound and the chord pad still work without any MIDI device.
    const saved = savedPorts();
    fill($('inPort'), [], saved?.input, [NO_KEYBOARD, 'No keyboard: play chords on the screen'], 'end');
    fill($('outPort'), [], saved?.output, [BUILTIN, `${BUILTIN_LABEL} (this computer)`], 'start');
    msg.textContent = `Could not list MIDI devices: ${String(e)}`;
    return { inputs: [], outputs: [] };
  }
}

function savedPorts(): { input: string; output: string } | null {
  try {
    return JSON.parse(localStorage.getItem(SAVED_PORTS) ?? 'null');
  } catch {
    return null;
  }
}

/** Fill a device list; `extra` is the non-port choice, put first when there are no ports. */
function fill(sel: HTMLSelectElement, names: string[], preferred: string | undefined, extra: [string, string], where: 'start' | 'end') {
  sel.innerHTML = '';
  const opts = names.map((n) => new Option(n, n));
  const x = new Option(extra[1], extra[0]);
  for (const o of where === 'start' ? [x, ...opts] : [...opts, x]) sel.add(o);
  // Windows' own "Microsoft GS Wavetable Synth" lags and sounds thin: never the first choice.
  const usable = opts.filter((o) => !/microsoft gs wavetable/i.test(o.value));
  if (where === 'end' && usable.length === 0) sel.prepend(x);
  const pick = [...sel.options].find((o) => o.value === preferred) ?? usable.find((o) => /roland|piano|keyboard/i.test(o.value)) ?? (usable.length ? usable[0] : x);
  if (pick) pick.selected = true;
}

// ---------- Built-in sound ----------

let sound: BuiltinSound | null = null;
let noKeyboard = false;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Start the built-in sound with the chosen SoundFont (throws a readable message if it isn't there). */
async function startSound(): Promise<void> {
  if (sound) return;
  const custom = localStorage.getItem(SAVED_SOUNDFONT);
  if (!custom && !(await builtinSoundfontStatus()).installed) {
    throw new Error('The built-in sounds are not downloaded yet: press "Download the sounds" in Settings, then Connect.');
  }
  const bytes = await readSoundfont(custom);
  sound = await BuiltinSound.create(bytes, custom ? fileName(custom) : 'MuseScore General');
  for (const band of EQ_BANDS) sound.setEq(band, eqValues[band]);
  setSound(sound);
}

/** The built-in sound's master EQ, kept on this computer. */
const SAVED_EQ = 'ekidongo.eq';
function savedEq(): EqSettings {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_EQ) ?? '{}') as Partial<EqSettings>;
    return Object.fromEntries(EQ_BANDS.map((b) => [b, typeof v[b] === 'number' && Number.isFinite(v[b]) ? v[b] : 0])) as EqSettings;
  } catch {
    return { ...FLAT_EQ };
  }
}

let eqValues = savedEq();

async function stopSound(): Promise<void> {
  if (!sound) return;
  const s = sound;
  sound = null;
  setSound(null);
  await s.close();
}

/** Swap SoundFonts while playing: a new synth starts empty, so the whole setup is sent again. */
async function reloadSound(): Promise<void> {
  if (!sound) return;
  await stopSound();
  await startSound();
  engine?.resendSetup(rustNow());
}

/**
 * Watchdog: Chromium can stall an audio context (a device change such as headphones or Bluetooth, or
 * a reload while playing) while it still reports "running", and the band goes silent. If the audio
 * clock stops for two checks in a row, rebuild the built-in sound; the setup is sent again.
 */
let lastClock = -1;
let stalledChecks = 0;
let healing = false;
setInterval(() => {
  if (!sound || healing || !sound.claimsRunning) { stalledChecks = 0; lastClock = -1; return; }
  const c = sound.clock;
  stalledChecks = c === lastClock ? stalledChecks + 1 : 0;
  lastClock = c;
  if (stalledChecks < 2) return;
  healing = true;
  stalledChecks = 0;
  reportError(new Error('built-in sound stalled; restarting it'), { step: 'audio-watchdog' });
  void reloadSound().catch((e) => reportError(e, { step: 'audio-watchdog-restart' })).finally(() => (healing = false));
}, 1000);
window.addEventListener('beforeunload', () => void sound?.close());

// Browsers start audio only after a click or key press; any one will do.
const wake = () => sound?.resume();
document.addEventListener('pointerdown', wake, true);
document.addEventListener('keydown', wake, true);

/**
 * `auto`: a reconnect after the keyboard dropped out. The band keeps playing (it never stopped
 * keeping time) and the page stays where the player is. Returns true when connected.
 */
/**
 * Connects run one at a time. Opening and closing a port twice in quick succession can hang Windows'
 * MIDI service (seen 2026-12-07: a second connect 7 ms after a reconnect left it stuck until the
 * service restarted), so a request for the same devices just after a connect is skipped.
 */
let connectQueue: Promise<unknown> = Promise.resolve();
let lastConnect = { input: '', output: '', at: 0 };
const SAME_CONNECT_MS = 3000;
function connect(input: string, output: string, opts: { auto?: boolean } = {}): Promise<boolean> {
  const run = connectQueue.then(() => {
    const fresh = input === lastConnect.input && output === lastConnect.output && performance.now() - lastConnect.at < SAME_CONNECT_MS;
    if (fresh && connectedPort && health === 'ok') {
      logEvent('info', 'connect skipped: just connected to the same devices');
      return true;
    }
    return connectNow(input, output, opts);
  });
  connectQueue = run.catch(() => undefined);
  return run;
}

async function connectNow(input: string, output: string, opts: { auto?: boolean }): Promise<boolean> {
  const msg = $('connectMsg');
  msg.className = 'msg';
  msg.textContent = 'Connecting…';
  try {
    const builtin = output === BUILTIN;
    if (builtin) await startSound();
    else await stopSound();
    sound?.resume();
    // Built-in sound with a keyboard that makes its own sound (the same name as an output): turn that
    // sound off, so the player hears the computer alone, not every key twice.
    if (input === controllerPort) await useController(NO_CONTROLLER); // one device can't be both
    const keyboardOut = builtin && input !== NO_KEYBOARD && (await listPorts()).outputs.includes(input) ? input : null;
    connectionId = await connectPorts(input === NO_KEYBOARD ? null : input, builtin ? null : output, keyboardOut);
    const { rttMs } = await syncClock();
    console.info(`[clock] synced, round trip ${rttMs.toFixed(2)} ms`);
    localStorage.setItem(SAVED_PORTS, JSON.stringify({ input, output }));
    connectedPort = builtin ? BUILTIN_LABEL : output;
    noKeyboard = input === NO_KEYBOARD;
    msg.className = 'msg ok';
    msg.textContent = `Connected to ${connectedPort}.`;
    await startEngine({ keepPlaying: opts.auto === true });
    computerKeys.setOn(noKeyboard); // with no keyboard, the computer keys are the keyboard
    if (!hasUpdate()) $('portName').textContent = connectedPort;
    void refreshSoundPanel();
    if (!opts.auto) showPage('perform');
    setHealth('ok');
    lastConnect = { input, output, at: performance.now() };
    return true;
  } catch (e) {
    reportError(e, { step: opts.auto ? 'auto-reconnect' : 'connect' });
    msg.textContent = String(e);
    return false;
  }
}

// ---------- Keyboard connection health: notice a dropout, reconnect, recover ----------

/**
 * A USB keyboard can drop out mid-song (a loose cable, a charger plugged in). Rust reports it
 * ("midi-health"): the port left Windows' list, or sending to it fails. The app then reconnects by
 * itself as soon as the keyboard is back. If that does not bring the sound back (Windows' MIDI service
 * can keep failing a program after a dropout, until the program or the service restarts), it offers
 * to restart Windows' MIDI service or the app. Everything is written to the log.
 */
type Health = 'ok' | 'lost' | 'reconnecting' | 'stuck' | 'fixing';
let health: Health = 'ok';
let connectionId = 0;
let reconnecting = false;
let lastAutoReconnect = 0;
/** Ends the reconnect loop's wait early (the keyboard is back). */
let wakeReconnect: (() => void) | null = null;
/** A send failure this soon after reconnecting means reconnecting did not help. */
const RECOVERY_WINDOW_MS = 20000;
const HEALTH_TEXT: Record<Health, string> = {
  ok: '',
  lost: 'Keyboard connection lost. It reconnects by itself when the keyboard is back.',
  reconnecting: 'Reconnecting to the keyboard…',
  stuck: 'The keyboard is plugged in, but EkidongoMIDI can\'t reach it. Restart EkidongoMIDI: it reconnects and the band carries on.',
  fixing: 'EkidongoMIDI closes, Windows restarts its MIDI service (allow it when Windows asks), then EkidongoMIDI opens again by itself…',
};

function setHealth(h: Health, note = ''): void {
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

const savedKeyboardPresent = (ports: { inputs: string[]; outputs: string[] }, saved: { input: string; output: string }) =>
  (saved.input === NO_KEYBOARD || ports.inputs.includes(saved.input)) && (saved.output === BUILTIN || ports.outputs.includes(saved.output));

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
      if (ports && savedKeyboardPresent(ports, saved)) {
        setHealth('reconnecting');
        logEvent('info', `auto-reconnect attempt ${attempt + 1}`);
        lastAutoReconnect = performance.now();
        if (await connect(saved.input, saved.output, { auto: true })) {
          if (controllerPort || localStorage.getItem(SAVED_CONTROLLER)) {
            const ctl = controllerPort || localStorage.getItem(SAVED_CONTROLLER)!;
            if (ports.inputs.includes(ctl)) await useController(ctl);
          }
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
    // Sends failing again right after a reconnect: opening the port again is not enough.
    if (h.reason.startsWith('sending') && performance.now() - lastAutoReconnect < RECOVERY_WINDOW_MS) return setHealth('stuck');
    setHealth('lost');
    // Sends failing with the keyboard still listed: it is opened again at once. Unplugged: the loop
    // waits for it (and polls, in case "back" is missed).
    void autoReconnect();
  } else if (h.state === 'back') {
    if (wakeReconnect) wakeReconnect(); // the loop is waiting: try now
    else void autoReconnect();
  }
}
void onMidiHealth(onHealth).catch(() => { /* not in the app shell */ });

/**
 * What the band was doing, kept for a few seconds across a recovery restart so it carries on (same
 * style, tempo and ACMP). Only a restart the app makes for itself uses it.
 */
const SAVED_RESUME = 'ekidongo.resume';
const RESUME_WITHIN_MS = 60000;

/**
 * Close and reopen the app: it connects to the keyboard again by itself and the band carries on.
 * `withService`: also restart Windows' MIDI service, while the app is closed (Rust hands over to a
 * script that waits for the app to close, restarts the service and opens the app again). Measured on
 * the FP-30X (2026-12-07): with the app still open, the service can fail to start, and the app cannot
 * open the keyboard afterwards anyway.
 */
async function restartApp(withService = false): Promise<void> {
  const s = status();
  try {
    localStorage.setItem(SAVED_RESUME, JSON.stringify({ at: Date.now(), running: s?.running ?? false, tempo: s?.tempo, accompaniment: s?.accompaniment }));
  } catch { /* the band just won't carry on */ }
  try { await panicNow(); } catch { /* closing anyway */ }
  if (withService) {
    setHealth('fixing');
    $('fixMsg').className = 'msg';
    $('fixMsg').textContent = HEALTH_TEXT.fixing;
    logEvent('info', 'restarting Windows\' MIDI service and the app to recover the keyboard connection');
    try {
      await restartMidiService(); // the app closes here and the script opens it again
    } catch (e) {
      reportError(e, { step: 'restart-midi-service' });
      $('fixMsg').textContent = String(e);
      setHealth('stuck', `${String(e)} Restarting EkidongoMIDI alone may still help.`);
    }
    return;
  }
  logEvent('info', 'restarting the app to recover the keyboard connection');
  try { await disconnectPorts(); } catch { /* restarting anyway */ }
  await relaunch();
}

/** After a recovery restart: carry on as the band was (called once connected). */
function resumeBand(): void {
  let r: { at: number; running: boolean; tempo?: number; accompaniment?: boolean } | null = null;
  try {
    r = JSON.parse(localStorage.getItem(SAVED_RESUME) ?? 'null');
    localStorage.removeItem(SAVED_RESUME);
  } catch { /* nothing to resume */ }
  if (!r || Date.now() - r.at > RESUME_WITHIN_MS) return;
  logEvent('info', `recovered after a restart; band ${r.running ? 'carries on' : 'was stopped'}`);
  if (typeof r.accompaniment === 'boolean') command({ type: 'config', config: { accompaniment: r.accompaniment } });
  if (typeof r.tempo === 'number') setTempo(r.tempo);
  if (r.running) command({ type: 'start' });
  setHealth('ok', 'Keyboard reconnected after restarting EkidongoMIDI.');
}

$('restartAppBtn').addEventListener('click', () => void restartApp());
$('fixMidiBtn').addEventListener('click', () => void restartApp(true));
$('restartAppSettingsBtn').addEventListener('click', () => void restartApp());
$('fixMidiSettingsBtn').addEventListener('click', () => void restartApp(true));
$('logFolderBtn').addEventListener('click', () => void openLogFolder().catch((e) => ($('fixMsg').textContent = String(e))));

$('refresh').addEventListener('click', () => void refreshPorts());
$('connectBtn').addEventListener('click', () => {
  const input = $<HTMLSelectElement>('inPort').value;
  const output = $<HTMLSelectElement>('outPort').value;
  if (!input || !output) return void ($('connectMsg').textContent = 'Choose a keyboard (or "No keyboard") and a sound.');
  void connect(input, output);
});

// ---------- Settings: pedals / controller device ----------

/** A footswitch or pad: a second input, used only for controls (see controls.ts). */
const SAVED_CONTROLLER = 'ekidongo.controllerPort';
const NO_CONTROLLER = '';
let controllerPort = '';

function fillControllerList(inputs: string[]) {
  const sel = $<HTMLSelectElement>('ctlPort');
  const keyboard = savedPorts()?.input;
  const wanted = controllerPort || localStorage.getItem(SAVED_CONTROLLER) || NO_CONTROLLER;
  sel.replaceChildren(new Option('None', NO_CONTROLLER), ...inputs.filter((n) => n !== keyboard).map((n) => new Option(n, n)));
  sel.value = [...sel.options].some((o) => o.value === wanted) ? wanted : NO_CONTROLLER;
}

async function useController(name: string) {
  const msg = $('ctlMsg');
  msg.className = 'msg';
  try {
    await connectController(name || null);
    controllerPort = name;
    if (name) localStorage.setItem(SAVED_CONTROLLER, name);
    else localStorage.removeItem(SAVED_CONTROLLER);
    msg.className = name ? 'msg ok' : 'msg';
    msg.textContent = name ? `Listening to ${name} for pedals and pads.` : '';
  } catch (e) {
    controllerPort = '';
    msg.textContent = String(e);
  }
  renderControls();
}
$('ctlPort').addEventListener('change', () => void useController($<HTMLSelectElement>('ctlPort').value));
void listen<{ t: number; data: number[] }>('control-in', (e) => void onControl(e.payload.data, 'controller'));

// ---------- Settings: playing options ----------

interface SavedSettings {
  chordMode?: ChordMode; splitPoint?: number; fadeMs?: number; syncStop?: boolean; master?: MasterSettings;
  chordMemory?: boolean; manualBass?: boolean; tempoLock?: boolean;
}
const savedSettings = (): SavedSettings => {
  try {
    return JSON.parse(localStorage.getItem(SAVED_SETTINGS) ?? '{}');
  } catch {
    return {};
  }
};
function storeSettings() {
  if (!engine) return;
  const c = engine.settings;
  const saved: SavedSettings = {
    chordMode: c.chordMode, splitPoint: c.splitPoint, fadeMs: c.fadeMs, syncStop: c.syncStop, master: engine.status(rustNow()).master,
    chordMemory: c.chordMemory, manualBass: c.manualBass, tempoLock,
  };
  localStorage.setItem(SAVED_SETTINGS, JSON.stringify(saved));
}

const splitSel = $<HTMLSelectElement>('splitPoint');
for (let n = 36; n <= 72; n++) splitSel.add(new Option(noteName(n), String(n)));

function syncSettingsForm() {
  if (!engine) return;
  const c = engine.settings;
  $<HTMLSelectElement>('chordMode').value = c.chordMode;
  splitSel.value = String(c.splitPoint);
  $<HTMLSelectElement>('fadeMs').value = String(c.fadeMs);
  $<HTMLInputElement>('syncStopSetting').checked = c.syncStop;
  $<HTMLInputElement>('chordMemorySetting').checked = c.chordMemory;
  $<HTMLInputElement>('manualBassSetting').checked = c.manualBass;
}

function applyConfig(config: Parameters<ArrangerEngine['command']>[0] & { type: 'config' }) {
  if (!engine) return;
  command(config);
  void pushThru(engine.settings);
  storeSettings();
}
$('chordMode').addEventListener('change', (e) => applyConfig({ type: 'config', config: { chordMode: (e.target as HTMLSelectElement).value as ChordMode } }));
splitSel.addEventListener('change', () => applyConfig({ type: 'config', config: { splitPoint: Number(splitSel.value) } }));
$('fadeMs').addEventListener('change', (e) => applyConfig({ type: 'config', config: { fadeMs: Number((e.target as HTMLSelectElement).value) } }));
$('syncStopSetting').addEventListener('change', (e) => applyConfig({ type: 'config', config: { syncStop: (e.target as HTMLInputElement).checked } }));
$('chordMemorySetting').addEventListener('change', (e) => applyConfig({ type: 'config', config: { chordMemory: (e.target as HTMLInputElement).checked } }));
$('manualBassSetting').addEventListener('change', (e) => applyConfig({ type: 'config', config: { manualBass: (e.target as HTMLInputElement).checked } }));

// ---------- Tempo lock: changing style or registration keeps the tempo ----------

let tempoLock = savedSettings().tempoLock === true;
$('tempoLock').addEventListener('click', () => {
  tempoLock = !tempoLock;
  storeSettings();
});

// ---------- Settings: export / import setups, about ----------

$('appVersion').textContent = `version ${appVersion}`;
const setupsMsg = $('setupsMsg');
$('exportSetups').addEventListener('click', async () => {
  try {
    const path = await saveDialog({ defaultPath: 'ekidongo-setups.json', filters: [{ name: 'EkidongoMIDI setups', extensions: ['json'] }] });
    if (!path) return;
    await writeSetupFile(path, exportSetups(lib));
    setupsMsg.className = 'msg ok';
    setupsMsg.textContent = `Saved to ${path}`;
  } catch (e) {
    reportError(e, { step: 'export-setups' });
    setupsMsg.className = 'msg';
    setupsMsg.textContent = `Could not save: ${String(e)}`;
  }
});
$('importSetups').addEventListener('click', async () => {
  try {
    const path = await openDialog({ multiple: false, directory: false, filters: [{ name: 'EkidongoMIDI setups', extensions: ['json'] }] });
    if (typeof path !== 'string') return;
    const { buttons, lists } = importSetups(lib, await readSetupFile(path));
    persist();
    renderRegs();
    setupsMsg.className = 'msg ok';
    setupsMsg.textContent = `Imported ${buttons} registration${buttons === 1 ? '' : 's'} and ${lists} set list${lists === 1 ? '' : 's'}.`;
  } catch (e) {
    setupsMsg.className = 'msg';
    setupsMsg.textContent = String(e instanceof Error ? e.message : e);
  }
});

// ---------- Import Yamaha styles (personal library only) ----------

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const folderName = (path: string) => path.split(/[\\/]/).slice(-2, -1)[0] ?? '';
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Import Yamaha style files into the player's library. In one batch, the same file found twice (a
 * copy in another folder) is imported once, and two different files with the same name both stay,
 * the second named after its folder: "HappyReggae.S655 (PIUS)".
 */
async function importStyleFiles(paths: string[]) {
  const msg = $('importMsg');
  const seen = new Map<string, Uint8Array>();
  let ok = 0;
  let copies = 0;
  const failed: string[] = [];
  for (const [i, path] of paths.entries()) {
    const file = baseName(path);
    msg.className = 'msg';
    msg.textContent = `Importing ${i + 1} of ${paths.length}: ${file}`;
    try {
      const bytes = await readMidiFile(path);
      const { style } = importYamahaStyle(bytes, file);
      const earlier = seen.get(style.id);
      if (earlier && sameBytes(earlier, bytes)) { copies++; continue; }
      if (earlier) {
        const folder = folderName(path);
        style.id = `${style.id.slice(0, 60 - slug(folder).length)}-${slug(folder) || 'copy'}`.slice(0, 64).replace(/-+$/, '');
        style.name = `${style.name} (${folder || 'copy'})`;
      }
      seen.set(style.id, bytes);
      const r = validateStyle(style);
      if (!r.ok) throw new Error(r.errors[0]);
      await saveUserStyle(r.style.id, JSON.stringify(r.style));
      const at = styles.findIndex((s) => s.id === r.style.id);
      if (at >= 0) styles[at] = r.style;
      else styles.push(r.style);
      checked.add(r.style);
      ok++;
    } catch (e) {
      failed.push(`${file} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  msg.className = failed.length ? 'msg' : 'msg ok';
  msg.textContent = `Imported ${ok} style${ok === 1 ? '' : 's'} into "Yamaha (yours)".` +
    (copies ? ` ${copies} duplicate cop${copies === 1 ? 'y was' : 'ies were'} skipped.` : '') +
    (failed.length ? ` Not imported: ${failed.slice(0, 3).join('; ')}${failed.length > 3 ? '…' : ''}` : '');
  renderLibrary();
  return { ok, copies, failed };
}

$('importYamaha').addEventListener('click', async () => {
  try {
    const picked = await openDialog({ multiple: true, directory: false, filters: [{ name: 'Yamaha styles', extensions: [...YAMAHA_STYLE_EXTENSIONS] }] });
    const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
    if (paths.length) await importStyleFiles(paths);
  } catch (e) {
    reportError(e, { step: 'import-yamaha' });
    $('importMsg').textContent = `Import failed: ${String(e)}`;
  }
});

$('importYamahaFolder').addEventListener('click', async () => {
  const msg = $('importMsg');
  try {
    const dir = await openDialog({ directory: true, multiple: false });
    if (typeof dir !== 'string') return;
    const paths = await listStyleFiles(dir);
    if (!paths.length) { msg.className = 'msg'; msg.textContent = 'No Yamaha style files in that folder.'; return; }
    await importStyleFiles(paths);
  } catch (e) {
    reportError(e, { step: 'import-yamaha-folder' });
    msg.textContent = `Import failed: ${String(e)}`;
  }
});

// ---------- Your styles: the library, with Remove and Refresh ----------

let pendingRemove: { id: string; timer: number } | null = null;

function renderLibrary() {
  const own = styles.filter((s) => !BUNDLED.has(s.id));
  const q = $<HTMLInputElement>('libSearch').value.trim().toLowerCase();
  const shown = q ? own.filter((s) => `${s.name} ${s.category}`.toLowerCase().includes(q)) : own;
  shown.sort((a, b) => a.name.localeCompare(b.name));
  $('libCount').textContent = !userStylesLoaded ? 'Loading…' : q ? `${shown.length} of ${own.length}` : `${own.length} style${own.length === 1 ? '' : 's'}`;
  const current = styles[styleIndex]?.id;
  if (!shown.length) {
    $('libList').replaceChildren(el('li', { className: 'lib-empty', textContent: own.length ? 'No styles match your search.' : 'No styles of your own yet. Import a folder of Yamaha styles, or record a part to make one.' }));
    return;
  }
  $('libList').replaceChildren(...shown.map((s) => {
    const confirming = pendingRemove?.id === s.id;
    const b = el('button', { className: confirming ? 'confirm' : 'secondary', textContent: confirming ? 'Press again to remove' : 'Remove' });
    b.setAttribute('aria-label', confirming ? `Press again to remove ${s.name}` : `Remove ${s.name}`);
    b.addEventListener('click', () => void pressRemove(s.id));
    return el('li', { className: s.id === current ? 'current' : '' },
      el('div', { className: 'lib-text' },
        el('span', { className: 'name', textContent: s.name, title: s.name }),
        el('span', { className: 'muted small', textContent: `${s.category} · ${s.timeSignature.join('/')} · ${Math.round(s.tempo)} BPM${s.id === current ? ' · playing now' : ''}` })),
      b);
  }));
}
$('libSearch').addEventListener('input', renderLibrary);

/** First press asks, second press (within 4 s) removes: a slip of the finger never deletes a style. */
async function pressRemove(id: string) {
  if (pendingRemove?.id !== id) {
    if (pendingRemove) clearTimeout(pendingRemove.timer);
    pendingRemove = { id, timer: window.setTimeout(() => { pendingRemove = null; renderLibrary(); }, 4000) };
    renderLibrary();
    return;
  }
  clearTimeout(pendingRemove.timer);
  pendingRemove = null;
  const msg = $('importMsg');
  try {
    await deleteUserStyle(id);
    const currentId = styles[styleIndex]?.id;
    const name = styles.find((s) => s.id === id)?.name ?? id;
    const i = styles.findIndex((s) => s.id === id);
    if (i >= 0) styles.splice(i, 1);
    if (currentId === id) fallBackToBundled();
    else styleIndex = Math.max(0, styles.findIndex((s) => s.id === currentId));
    msg.className = 'msg ok';
    msg.textContent = `Removed "${name}".`;
  } catch (e) {
    reportError(e, { step: 'remove-style' });
    msg.className = 'msg';
    msg.textContent = `Could not remove it: ${String(e)}`;
  }
  renderLibrary();
}

/** The style playing was removed: switch to the first built-in one. */
function fallBackToBundled() {
  const i = Math.max(0, styles.findIndex((s) => BUNDLED.has(s.id)));
  if (engine) selectStyle(i);
  else styleIndex = i;
}

/** Read the library again from this computer (files added or removed outside the app). */
$('libRefresh').addEventListener('click', async () => {
  const currentId = styles[styleIndex]?.id;
  for (let i = styles.length - 1; i >= 0; i--) if (!BUNDLED.has(styles[i]!.id)) styles.splice(i, 1);
  userStylesLoaded = false;
  renderLibrary();
  await loadUserStyles();
  const i = styles.findIndex((s) => s.id === currentId);
  if (i >= 0) styleIndex = i;
  else fallBackToBundled();
  const msg = $('importMsg');
  msg.className = 'msg ok';
  msg.textContent = 'Your styles were read again.';
  renderLibrary();
});

// ---------- Updates ----------

const updateMsg = $('updateMsg');
async function lookForUpdate(manual: boolean) {
  try {
    if (manual) { updateMsg.className = 'msg'; updateMsg.textContent = 'Checking…'; }
    const u = await checkForUpdate();
    $('installUpdate').hidden = !u;
    if (u) {
      updateMsg.className = 'msg ok';
      const firstLine = u.notes?.split(/\r?\n/)[0] ?? '';
      updateMsg.textContent = `Version ${u.version} is available.${firstLine ? ` ${firstLine}` : ''}`;
      $('portName').textContent = 'Update available';
    } else if (manual) {
      updateMsg.className = 'msg ok';
      updateMsg.textContent = `You have the latest version (${appVersion}).`;
    }
  } catch (e) {
    if (manual) { updateMsg.className = 'msg'; updateMsg.textContent = `Could not check for updates: ${String(e)}`; }
    console.warn('[updates]', e);
  }
}
$('checkUpdate').addEventListener('click', () => void lookForUpdate(true));
$('installUpdate').addEventListener('click', async () => {
  if (!hasUpdate()) return;
  if (status()?.running) {
    updateMsg.className = 'msg';
    updateMsg.textContent = 'Stop the band first: the update restarts EkidongoMIDI.';
    return;
  }
  try {
    updateMsg.className = 'msg';
    updateMsg.textContent = 'Downloading…';
    await installUpdate(
      (pct) => (updateMsg.textContent = pct === null ? 'Downloading…' : `Downloading… ${pct}%`),
      async () => { if (engine) send(engine.panic(rustNow())); await disconnectPorts(); }, // hands the keyboard back first
    );
  } catch (e) {
    reportError(e, { step: 'install-update' });
    updateMsg.textContent = `Update failed: ${String(e)}`;
  }
});
// Check quietly a little after start-up (never during the first seconds of playing).
setTimeout(() => void lookForUpdate(false), 15000);

// ---------- Engine ----------

async function startEngine(opts: { keepPlaying?: boolean } = {}) {
  const style = usable(styleIndex) ?? usable(0);
  if (!style) throw new Error('No styles available.');
  styleIndex = styles.indexOf(style);
  if (!engine) {
    const s = savedSettings();
    engine = new ArrangerEngine(style, {
      // With the built-in sound the engine plays the right hand too; otherwise Rust passes it through.
      thruInEngine: sound !== null,
      // Off at start: the player may just want to play the piano; they press Sync Start when they want the band.
      syncStart: false,
      // ACMP off at start, as on a Yamaha keyboard: drums and bass only until the player presses ACMP.
      accompaniment: false,
      ...(s.chordMode && { chordMode: s.chordMode }),
      ...(s.splitPoint && { splitPoint: s.splitPoint }),
      ...(s.fadeMs && { fadeMs: s.fadeMs }),
      ...(s.syncStop !== undefined && { syncStop: s.syncStop }),
      ...(s.chordMemory !== undefined && { chordMemory: s.chordMemory }),
      ...(s.manualBass !== undefined && { manualBass: s.manualBass }),
    }, rustNow());
    // Master volume and effect types live in the keyboard, so send the saved ones on every start.
    if (s.master) command({ type: 'master', volume: s.master.volume, reverbType: s.master.reverbType, chorusType: s.master.chorusType });
  } else {
    // Reconnecting: start clean, unless the keyboard dropped out mid-song: then the band carries on.
    if (!opts.keepPlaying) send(engine.panic(rustNow()));
    command({ type: 'config', config: { thruInEngine: sound !== null } });
    engine.resendSetup(rustNow()); // the sound source may be new, or was switched off
  }
  applyStyleVolume(style.id);
  await pushThru(engine.settings);
  if (!engineRunning) {
    await runEngine(() => engine!, (data) => onControl(data, 'keyboard'));
    engineRunning = true;
  }
  showStyle(style);
}

/** "live drums" for styles with real drummer performances, "draft" for the programmed prototypes. */
function kindOf(s: Style): string {
  if (s.credits.some((c) => c.name.startsWith('Groove MIDI Dataset'))) return 'live drums';
  return s.status === 'prototype' ? 'draft' : s.status;
}
/** Attribution required by the drum licence (CC BY 4.0), shown wherever the style is described. */
function creditOf(s: Style): string {
  return s.credits.some((c) => c.name.startsWith('Groove MIDI Dataset')) ? 'Drums: Groove MIDI Dataset (Google, CC BY 4.0)' : '';
}

function showStyle(s: Style) {
  $('styleName').textContent = s.name;
  $('styleMeta').textContent = [s.category, s.timeSignature.join('/'), kindOf(s)].join(' · ');
  $('styleMeta').title = creditOf(s);
}

/**
 * Styles are checked in full when first played, not all at startup (hundreds of imported styles
 * took seconds). Saved styles were checked when they were saved, so this rarely finds anything.
 */
const checked = new WeakSet<Style>(styles);
function usable(i: number): Style | null {
  const s = styles[i];
  if (!s) return null;
  if (checked.has(s)) return s;
  const r = validateStyle(s);
  if (!r.ok) {
    console.warn(`[styles] ${s.id} is damaged and was skipped`, r.errors);
    return null;
  }
  styles[i] = r.style;
  checked.add(r.style);
  return r.style;
}

// ---------- Style volume: each style louder or quieter, remembered per style ----------

const SAVED_STYLE_VOLUMES = 'ekidongo.styleVolumes';
const STYLE_VOLUME_STEP = 2;
function styleVolumes(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SAVED_STYLE_VOLUMES) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}
/** Send the style's saved volume (0 dB when never changed). */
function applyStyleVolume(styleId: string) {
  const db = styleVolumes()[styleId];
  command({ type: 'styleVolume', db: typeof db === 'number' && Number.isFinite(db) ? db : 0 });
}
function setStyleVolume(db: number) {
  const s = status();
  if (!s) return;
  command({ type: 'styleVolume', db });
  const saved = styleVolumes();
  const now = status()!.styleVolume;
  if (now === 0) delete saved[s.styleId];
  else saved[s.styleId] = now;
  localStorage.setItem(SAVED_STYLE_VOLUMES, JSON.stringify(saved));
}
$('styleVolDown').addEventListener('click', () => setStyleVolume((status()?.styleVolume ?? 0) - STYLE_VOLUME_STEP));
$('styleVolUp').addEventListener('click', () => setStyleVolume((status()?.styleVolume ?? 0) + STYLE_VOLUME_STEP));
$('styleVolValue').addEventListener('click', () => setStyleVolume(0));

function selectStyle(i: number) {
  const style = usable(i);
  if (!engine || !style) return;
  styleIndex = i;
  const tempo = status()?.tempo;
  // A playing band carries straight on with the new style.
  engine.loadStyle(style, rustNow(), { keepPlaying: true });
  if (tempoLock && tempo) command({ type: 'tempo', bpm: tempo });
  applyStyleVolume(style.id);
  localStorage.setItem(SAVED_STYLE, style.id);
  showStyle(style);
}

function selectStyleById(id: string) {
  const i = styles.findIndex((s) => s.id === id);
  if (i >= 0) selectStyle(i);
}

/** Enough of a style to list it in the browser; the full check happens when it is played. */
function looksLikeStyle(x: unknown): x is Style {
  const s = x as Partial<Style> | null;
  return !!s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.category === 'string' &&
    typeof s.tempo === 'number' && Array.isArray(s.timeSignature) && Array.isArray(s.parts) && typeof s.sections === 'object';
}

let userStylesLoaded = false;
/**
 * The player's own styles (recorded or imported), from the app's data folder. Loaded in the
 * background after the screen is up, so a big library never delays starting to play.
 */
async function loadUserStyles() {
  try {
    for (const text of await listUserStyles()) {
      let s: unknown;
      try { s = JSON.parse(text); } catch { continue; }
      if (!looksLikeStyle(s)) { console.warn('[styles] skipped a damaged user style'); continue; }
      const i = styles.findIndex((x) => x.id === s.id);
      if (i >= 0) styles[i] = s;
      else styles.push(s);
    }
  } catch (e) {
    reportError(e, { step: 'load-user-styles' });
  }
  userStylesLoaded = true;
  // Back to the player's last style if it is one of theirs, unless the band has already started.
  const saved = localStorage.getItem(SAVED_STYLE);
  const i = styles.findIndex((x) => x.id === saved);
  if (i >= 0 && i !== styleIndex) {
    if (!engine) styleIndex = i; // not connected yet: the engine will start with it
    else if (!engine.status(rustNow()).running) selectStyle(i);
  }
  if (!$('browser').hidden) renderBrowser();
  if (!$('settings').hidden) renderLibrary();
}
const userStylesReady = loadUserStyles();

const recorder = createRecorder({
  engine: () => engine,
  currentStyle: () => styles[styleIndex],
  styles,
  selectStyleById,
  rustNow,
  send,
  pushThru: async () => { if (engine) await pushThru(engine.settings); },
  report: reportError,
});

// ---------- Style browser ----------

let category = 'All';
function openBrowser() {
  category = styles[styleIndex]?.category ?? 'All';
  renderBrowser();
  $('browser').hidden = false;
  $('styleList').querySelector<HTMLButtonElement>('.current')?.focus();
}
function closeBrowser() {
  $('browser').hidden = true;
  $('styleBtn').focus();
}
function renderBrowser() {
  const cats = ['All', ...CATEGORY_ORDER.filter((c) => styles.some((s) => s.category === c)),
    ...[...new Set(styles.map((s) => s.category))].filter((c) => !CATEGORY_ORDER.includes(c))];
  $('categories').replaceChildren(...cats.map((c) => {
    const b = el('button', { textContent: c });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(c === category));
    b.addEventListener('click', () => { category = c; renderBrowser(); });
    return b;
  }));
  const items: HTMLElement[] = [];
  styles.forEach((s, i) => {
    if (category !== 'All' && s.category !== category) return;
    const b = el('button', { className: i === styleIndex ? 'current' : '' },
      el('span', { className: 'name', textContent: s.name }),
      el('span', { className: 'muted small', textContent: `${s.timeSignature.join('/')} · ${Math.round(s.tempo)} BPM · ${kindOf(s)}` }));
    const credit = creditOf(s);
    if (credit) b.append(el('span', { className: 'muted small', textContent: credit }));
    b.addEventListener('click', () => { selectStyle(i); closeBrowser(); });
    items.push(el('li', {}, b));
  });
  $('styleList').replaceChildren(...items);
}
$('styleBtn').addEventListener('click', openBrowser);
$('browserClose').addEventListener('click', closeBrowser);

// ---------- Tempo: type it, +/-, or tap ----------

const tempoInput = $<HTMLInputElement>('tempoInput');
function setTempo(bpm: number) {
  if (!Number.isFinite(bpm)) return;
  command({ type: 'tempo', bpm: Math.max(20, Math.min(300, Math.round(bpm))) });
}
tempoInput.addEventListener('change', () => setTempo(Number(tempoInput.value)));
tempoInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { setTempo(Number(tempoInput.value)); tempoInput.blur(); }
  e.stopPropagation(); // typing digits must not trigger shortcuts
});
const currentTempo = () => status()?.tempo ?? 120;
$('tempoDown').addEventListener('click', () => setTempo(currentTempo() - 1));
$('tempoUp').addEventListener('click', () => setTempo(currentTempo() + 1));

/**
 * Tap tempo (arranger-keyboard behaviour):
 * - Stopped: tap one bar of beats; the tempo is set from the taps and the band starts on the next
 *   downbeat, exactly where the next tap would fall.
 * - Playing: every tap from the 3rd on adjusts the tempo to the average of the recent taps.
 */
let taps: number[] = [];
const tapBtn = $('tapBtn');
function tap() {
  if (!engine) return;
  const t = rustNow();
  if (taps.length && t - taps[taps.length - 1]! > 2000) taps = [];
  taps = [...taps, t].slice(-8);
  const s = engine.status(t);
  const gaps = taps.slice(1).map((x, i) => x - taps[i]!);
  const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
  const bpm = avg ? (60000 / avg) * s.quartersPerBeat : 0;
  if (s.running) {
    if (taps.length >= 3) setTempo(bpm);
    tapBtn.textContent = 'Tap';
    return;
  }
  tapBtn.textContent = `${taps.length} / ${s.beatsPerBar}`;
  if (taps.length >= s.beatsPerBar) {
    setTempo(bpm);
    command({ type: 'start', at: t + avg });
    taps = [];
    setTimeout(() => (tapBtn.textContent = 'Tap'), 400);
  }
}
tapBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); tap(); });
tapBtn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); tap(); }
});

// ---------- Sections, transport, reset sound ----------

document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => {
  b.addEventListener('click', () => {
    const c = b.dataset.cmd;
    const n = Number(b.dataset.n) as 1 | 2 | 3;
    if (c === 'main') command({ type: 'main', id: b.dataset.id as MainId });
    else if (c === 'intro') command({ type: 'intro', n });
    else if (c === 'ending') command({ type: 'ending', n });
    else if (c === 'fill') command({ type: 'fill' });
    else if (c === 'break') command({ type: 'break' });
  });
});

let lastStopPress = 0;
function startStop() {
  const s = status();
  if (!s) return;
  const t = performance.now();
  if (!s.running && t - lastStopPress < 600) { // Logic Pro convention: Stop twice resets sound
    resetSound();
    lastStopPress = 0;
    return;
  }
  if (s.running) lastStopPress = t;
  command({ type: 'toggleStart' });
}
$('startStop').addEventListener('click', startStop);
$('acmp').addEventListener('click', () => command({ type: 'config', config: { accompaniment: !engine?.settings.accompaniment } }));
$('sync').addEventListener('click', () => command({ type: 'config', config: { syncStart: !engine?.settings.syncStart } }));
$('syncStop').addEventListener('click', () => applyConfig({ type: 'config', config: { syncStop: !engine?.settings.syncStop } }));
$('fadeBtn').addEventListener('click', () => command({ type: status()?.running ? 'fadeOut' : 'fadeIn' }));
$('resetBtn').addEventListener('click', resetSound);
function resetSound() {
  if (!engine) return;
  computerKeys.releaseAll();
  send(engine.panic(rustNow()));
  sound?.panic();
  void panicNow();
}

// ---------- Computer keys: play from the computer keyboard or the on-screen piano ----------

const computerKeys = createComputerKeys({
  // Below the split point a note is a chord note (as from the keyboard's left hand); above, the melody.
  note: (n, v) => {
    if (!engine) return;
    const t = rustNow();
    const msg = [v ? 0x90 : 0x80, n, v];
    if (engine.settings.chordMode === 'fullKeyboard') {
      // Every key is melody and chord: the engine reads the chord (and plays the note with the built-in sound).
      send([...engine.input(msg, t), ...(engine.settings.thruInEngine ? [] : engine.rightHand(n, v, t))]);
    } else if (n < engine.settings.splitPoint) send(engine.input(msg, t));
    else send(engine.rightHand(n, v, t));
  },
  splitPoint: () => engine?.settings.splitPoint ?? 54,
});
document.addEventListener('keyup', (e) => {
  if (computerKeys.key(e, false)) e.preventDefault();
});

const KEYS_HELP = 'Keys: Space start/stop · A–D main · F fill · E ending · S styles · X mixer · M computer keys · 1–8 registrations · PgUp/PgDn songs · ↑/↓ tempo · Esc reset';
const KEYS_HELP_PLAYING = "Playing from the computer keys: A–' notes (amber = chords) · Z/X octave · C/V velocity · Shift + A–D main, F fill, E ending, S styles, X mixer · Space start/stop · M keys off · Esc reset";

// ---------- Chord pad (no keyboard) ----------

const CHORD_ROOTS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const CHORD_KINDS: [string, string][] = [['', 'Major'], ['m', 'Minor'], ['7', '7'], ['m7', 'm7'], ['sus4', 'sus4']];
let chordKind = '';
let padRoot: number | null = null;
function renderChordPad() {
  $('chordKinds').replaceChildren(...CHORD_KINDS.map(([q, label]) => {
    const b = el('button', { textContent: label });
    b.setAttribute('aria-pressed', String(q === chordKind));
    b.addEventListener('click', () => {
      chordKind = q;
      if (padRoot !== null) command({ type: 'chord', chord: makeChord(padRoot, chordKind) });
      renderChordPad();
    });
    return b;
  }));
  $('chordRoots').replaceChildren(...CHORD_ROOTS.map((name, root) => {
    const b = el('button', { textContent: name, className: root === padRoot ? 'active' : '' });
    b.setAttribute('aria-label', `${name} ${CHORD_KINDS.find(([q]) => q === chordKind)?.[1] ?? ''} chord`);
    b.addEventListener('click', () => {
      padRoot = root;
      command({ type: 'chord', chord: makeChord(root, chordKind) });
      renderChordPad();
    });
    return b;
  }));
}
renderChordPad();

// ---------- Settings: built-in sound panel ----------

const SOUNDFONT_BYTES = 39_900_972;
let downloading = false;
const mb = (n: number) => (n / 1e6).toFixed(1);

async function refreshSoundPanel() {
  const custom = localStorage.getItem(SAVED_SOUNDFONT);
  let installed = false;
  let partial = 0;
  try { ({ installed, partial } = await builtinSoundfontStatus()); } catch { /* not in the app shell */ }
  const playing = sound ? ` Playing now${sound.running ? `, sound delay about ${sound.latencyMs} ms` : ' (click anywhere to start the audio)'}.` : '';
  $('sfStatus').textContent = custom
    ? `Using your SoundFont: ${fileName(custom)}.${playing}`
    : installed ? `MuseScore General is installed.${playing}`
    : partial ? `Part of the sounds is downloaded (${mb(partial)} of ${mb(SOUNDFONT_BYTES)} MB).` : 'The sounds are not downloaded yet.';
  $('sfDownload').hidden = installed || custom !== null;
  if (!downloading) $('sfDownload').textContent = partial ? 'Continue the download' : 'Download the sounds (40 MB, once)';
  $('sfBuiltin').hidden = custom === null;
  $('sfTest').hidden = sound === null;
  try { $('sfSpeaker').textContent = (await defaultAudioOutput()) ?? "Windows' speaker"; } catch { /* not in the app shell */ }
}
$('sfSpeakerChange').addEventListener('click', () => void openSoundSettings());
// Back from Windows' sound settings: show the speaker now chosen.
window.addEventListener('focus', () => { if (!$('settings').hidden) void refreshSoundPanel(); });

$('sfPause').addEventListener('click', () => void cancelSoundfontDownload());
$('sfDownload').addEventListener('click', async () => {
  const msg = $('sfMsg');
  const bar = $('sfProgressBar');
  const btn = $<HTMLButtonElement>('sfDownload');
  btn.disabled = true;
  downloading = true;
  $('sfPause').hidden = false;
  $('sfProgress').hidden = false;
  msg.className = 'msg';
  msg.textContent = 'Connecting…';
  const stop = await listen<{ received: number; total: number | null }>('soundfont-progress', (e) => {
    const { received, total } = e.payload;
    bar.style.transform = `scaleX(${total ? received / total : 0})`;
    msg.textContent = total ? `Downloading… ${mb(received)} of ${mb(total)} MB` : `Downloading… ${mb(received)} MB`;
  });
  try {
    await downloadBuiltinSoundfont();
    msg.className = 'msg ok';
    msg.textContent = 'Sounds ready. Choose "Built-in sound" above and press Connect.';
  } catch (e) {
    reportError(e, { step: 'download-soundfont' });
    msg.className = 'msg';
    msg.textContent = String(e);
  } finally {
    stop();
    downloading = false;
    btn.disabled = false;
    $('sfPause').hidden = true;
    $('sfProgress').hidden = true;
    void refreshSoundPanel();
  }
});

$('sfOwn').addEventListener('click', async () => {
  const msg = $('sfMsg');
  const path = await openDialog({ multiple: false, directory: false, filters: [{ name: 'SoundFont', extensions: ['sf2', 'sf3', 'dls'] }] });
  if (typeof path !== 'string') return;
  const before = localStorage.getItem(SAVED_SOUNDFONT);
  localStorage.setItem(SAVED_SOUNDFONT, path);
  try {
    msg.className = 'msg';
    msg.textContent = sound ? 'Loading…' : '';
    await reloadSound();
    msg.className = 'msg ok';
    msg.textContent = `Using ${fileName(path)}.`;
  } catch (e) {
    if (before) localStorage.setItem(SAVED_SOUNDFONT, before);
    else localStorage.removeItem(SAVED_SOUNDFONT);
    msg.className = 'msg';
    msg.textContent = `Could not use that SoundFont: ${String(e instanceof Error ? e.message : e)}`;
  }
  void refreshSoundPanel();
});

$('sfBuiltin').addEventListener('click', async () => {
  localStorage.removeItem(SAVED_SOUNDFONT);
  try {
    await reloadSound();
  } catch (e) {
    $('sfMsg').textContent = String(e instanceof Error ? e.message : e);
  }
  void refreshSoundPanel();
});

$('sfTest').addEventListener('click', () => {
  const t = rustNow();
  send([60, 64, 67].flatMap((n) => [{ t, data: [0x90, n, 96] }, { t: t + 1200, data: [0x80, n, 0] }]));
});

// ---------- Voices ----------

let voiceSlot: VoiceSlot = 'right';
let voiceGroup = 0;
function openVoices(slot: VoiceSlot) {
  voiceSlot = slot;
  voiceGroup = Math.floor((engine?.settings.voices[slot].program ?? 0) / 8);
  voiceSearch.value = '';
  $('voicesTitle').textContent = slot === 'right' ? 'Right-hand voice' : slot === 'layer' ? 'Layer voice' : 'Left-hand voice';
  renderVoices();
  showPage('voices');
}
/** Voices the player starred, shown first in their own tab. */
const SAVED_FAV_VOICES = 'ekidongo.favoriteVoices';
const FAVORITES = -1;
function favoriteVoices(): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SAVED_FAV_VOICES) ?? '[]');
    return Array.isArray(v) ? v.filter((p): p is number => Number.isInteger(p) && p >= 0 && p <= 127) : [];
  } catch {
    return [];
  }
}
function toggleFavorite(p: number) {
  const fav = favoriteVoices();
  const next = fav.includes(p) ? fav.filter((x) => x !== p) : [...fav, p].sort((a, b) => a - b);
  localStorage.setItem(SAVED_FAV_VOICES, JSON.stringify(next));
}
const voiceSearch = $<HTMLInputElement>('voiceSearch');
voiceSearch.addEventListener('input', () => renderVoices());
voiceSearch.addEventListener('keydown', (e) => e.stopPropagation()); // typing never triggers shortcuts

/**
 * The chord name in its card: long names (F#mMaj7/C#, C#7sus4/G#) shrink to fit instead of spilling
 * out. Measured only when the name or the card's size changes.
 */
const chordEl = $('chord');
let chordFit = { text: '', width: -1, height: -1 };
function fitChord(text: string) {
  const width = chordEl.clientWidth;
  const height = chordEl.clientHeight; // changes with the compact layout (computer keys shown)
  if (text === chordFit.text && width === chordFit.width && height === chordFit.height) return;
  chordFit = { text, width, height };
  chordEl.textContent = text;
  chordEl.style.fontSize = '';
  const need = chordEl.scrollWidth;
  if (need > width && width > 0) {
    chordEl.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(chordEl).fontSize) * (width / need) * 0.98)}px`;
  }
}

function renderVoices() {
  const current = engine?.settings.voices[voiceSlot].program ?? 0;
  const fav = favoriteVoices();
  const query = voiceSearch.value.trim().toLowerCase();
  const tab = (label: string, i: number) => {
    const b = el('button', { textContent: label });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(!query && i === voiceGroup));
    b.addEventListener('click', () => { voiceGroup = i; voiceSearch.value = ''; renderVoices(); });
    return b;
  };
  $('voiceGroups').replaceChildren(tab(`★ Favourites (${fav.length})`, FAVORITES), ...GM_GROUPS.map((g, i) => tab(g, i)));
  // A search looks through every voice; otherwise the chosen tab.
  const programs = query
    ? Array.from({ length: 128 }, (_, p) => p).filter((p) => gmName(p).toLowerCase().includes(query) || GM_GROUPS[Math.floor(p / 8)]!.toLowerCase().includes(query))
    : voiceGroup === FAVORITES ? fav : Array.from({ length: 8 }, (_, k) => voiceGroup * 8 + k);
  const items = programs.map((p) => {
    const b = el('button', { className: p === current ? 'current' : '', textContent: gmName(p) });
    b.addEventListener('click', () => {
      command({ type: 'voice', slot: voiceSlot, program: p });
      if (voiceSlot === 'layer' && !engine?.settings.layerOn) applyConfig({ type: 'config', config: { layerOn: true } });
      renderVoices();
    });
    const starred = fav.includes(p);
    const star = el('button', { className: 'star', textContent: starred ? '★' : '☆' });
    star.setAttribute('aria-label', `${starred ? 'Remove' : 'Add'} ${gmName(p)} ${starred ? 'from' : 'to'} favourites`);
    star.setAttribute('aria-pressed', String(starred));
    star.addEventListener('click', () => { toggleFavorite(p); renderVoices(); });
    return el('li', { className: 'voice-item' }, b, star);
  });
  const empty = query ? `No voice matches "${voiceSearch.value.trim()}".` : 'No favourites yet: tap ☆ next to a voice to add it here.';
  $('voiceList').replaceChildren(...(items.length ? items : [el('li', { className: 'muted small', textContent: empty })]));
}
$('rightVoice').addEventListener('click', () => openVoices('right'));
$('layerChange').addEventListener('click', () => openVoices('layer'));
$('layerToggle').addEventListener('click', () => applyConfig({ type: 'config', config: { layerOn: !engine?.settings.layerOn } }));

// ---------- Mixer ----------

const mixer = createMixer({
  engine: () => engine,
  currentStyle: () => styles[styleIndex],
  rustNow,
  back: goBack,
  saveMaster: () => storeSettings(),
  eq: () => sound && {
    values: eqValues,
    set: (band, db) => {
      sound?.setEq(band, db);
      eqValues = { ...eqValues, [band]: db };
      localStorage.setItem(SAVED_EQ, JSON.stringify(eqValues));
    },
  },
});

// ---------- Registrations (bank of 8, Save, Freeze) ----------

function recall(reg: Registration) {
  const s = status();
  if (!s || !engine) return;
  const plan = recallPlan(reg, s, freeze);
  if (plan.styleId) {
    const i = styles.findIndex((x) => x.id === plan.styleId);
    // Pressed in the first moments after start-up, before the player's own styles have arrived.
    if (i < 0 && !userStylesLoaded) return void userStylesReady.then(() => recall(reg));
    if (i >= 0) selectStyle(i);
    else console.warn(`[registration] style ${plan.styleId} is no longer installed`);
  }
  for (const c of plan.commands) if (!(tempoLock && c.type === 'tempo')) command(c);
  void pushThru(engine.settings);
  storeSettings();
}

function renderRegs() {
  const buttons = lib.bank.map((reg, i) => {
    const mode = saving ? 'saving' : clearing && reg ? 'clearing' : '';
    const b = el('button', { className: [reg ? 'filled' : '', mode].join(' ') },
      el('b', { textContent: String(i + 1) }), el('span', { textContent: reg ? reg.name : 'empty' }));
    b.title = reg ? `${reg.name} · ${reg.tempo} BPM` : 'Empty: press Save, then this button';
    b.addEventListener('click', () => pressReg(i));
    return b;
  });
  $('regButtons').replaceChildren(...buttons);
  $('saveReg').setAttribute('aria-pressed', String(saving));
  $('clearReg').setAttribute('aria-pressed', String(clearing));
  $('freeze').setAttribute('aria-pressed', String(freeze));
}
/** Save mode stores, Clear mode empties, otherwise a filled button recalls (an empty one stores). */
function pressReg(i: number) {
  const s = status();
  if (!s || !engine) return;
  const reg = lib.bank[i];
  if (clearing) {
    lib.bank[i] = null;
    clearing = false;
    persist();
  } else if (saving || !reg) {
    const style = styles[styleIndex];
    lib.bank[i] = capture(`${style?.name.replace(' · Live Drums', '') ?? 'Setup'} ${Math.round(s.tempo)}`, s, engine.settings.splitPoint);
    saving = false;
    persist();
  } else recall(reg);
  renderRegs();
}
$('saveReg').addEventListener('click', () => { saving = !saving; clearing = false; renderRegs(); });
$('clearReg').addEventListener('click', () => { clearing = !clearing; saving = false; renderRegs(); });
$('freeze').addEventListener('click', () => { freeze = !freeze; renderRegs(); });

// ---------- Set lists ----------

let editing: string | null = null;
let confirmDelete = false;
function renderLists() {
  const items = lib.setlists.map((l) => {
    const b = el('button', { className: l.id === editing ? 'current' : '' },
      el('span', { textContent: l.name }), el('span', { className: 'muted small', textContent: ` · ${l.entries.length} songs${l.id === lib.activeSetlist ? ' · on stage' : ''}` }));
    b.addEventListener('click', () => { editing = l.id; confirmDelete = false; renderLists(); });
    return el('li', {}, b);
  });
  $('listNames').replaceChildren(...items);
  const list = lib.setlists.find((l) => l.id === editing);
  $('listDetail').hidden = !list;
  if (!list) return;
  $<HTMLInputElement>('listName').value = list.name;
  $('deleteList').textContent = confirmDelete ? 'Tap again to delete' : 'Delete list';
  $('useList').textContent = list.id === lib.activeSetlist ? 'Stop using' : 'Use on stage';
  $('entries').replaceChildren(...list.entries.map((e, i) => {
    const btn = (label: string, aria: string, fn: () => void) => {
      const b = el('button', { textContent: label });
      b.setAttribute('aria-label', aria);
      b.addEventListener('click', () => { fn(); persist(); renderLists(); });
      return b;
    };
    const styleName = styles.find((s) => s.id === e.reg.styleId)?.name ?? e.reg.styleId;
    return el('li', {},
      el('div', { className: 'etitle' }, el('span', { textContent: e.title }), el('span', { className: 'muted small', textContent: `${styleName} · ${e.reg.tempo} BPM` })),
      btn('↑', `Move ${e.title} up`, () => moveEntry(list, i, i - 1)),
      btn('↓', `Move ${e.title} down`, () => moveEntry(list, i, i + 1)),
      btn('Update', `Replace ${e.title} with the current setup`, () => { const s = status(); if (s && engine) e.reg = capture(e.title, s, engine.settings.splitPoint); }),
      btn('✕', `Remove ${e.title}`, () => list.entries.splice(i, 1)));
  }));
}
$('newList').addEventListener('click', () => {
  const name = $<HTMLInputElement>('newListName').value.trim() || `Set list ${lib.setlists.length + 1}`;
  const list: Setlist = { id: newId(), name, entries: [] };
  lib.setlists.push(list);
  editing = list.id;
  $<HTMLInputElement>('newListName').value = '';
  persist();
  renderLists();
});
$('listName').addEventListener('change', () => {
  const list = lib.setlists.find((l) => l.id === editing);
  if (list) { list.name = $<HTMLInputElement>('listName').value.trim() || list.name; persist(); renderLists(); }
});
$('addEntry').addEventListener('click', () => {
  const list = lib.setlists.find((l) => l.id === editing);
  const s = status();
  if (!list || !s || !engine) return;
  const title = $<HTMLInputElement>('entryTitle').value.trim() || `Song ${list.entries.length + 1}`;
  list.entries.push({ title, reg: capture(title, s, engine.settings.splitPoint) });
  $<HTMLInputElement>('entryTitle').value = '';
  persist();
  renderLists();
});
$('useList').addEventListener('click', () => {
  const list = lib.setlists.find((l) => l.id === editing);
  if (!list) return;
  if (lib.activeSetlist === list.id) lib.activeSetlist = null;
  else {
    lib.activeSetlist = list.id;
    lib.position = 0;
    const first = list.entries[0];
    if (first) recall(first.reg);
  }
  persist();
  renderLists();
});
$('deleteList').addEventListener('click', () => {
  if (!confirmDelete) { confirmDelete = true; renderLists(); return; }
  lib.setlists = lib.setlists.filter((l) => l.id !== editing);
  if (lib.activeSetlist === editing) lib.activeSetlist = null;
  editing = null;
  confirmDelete = false;
  persist();
  renderLists();
});
function songStep(delta: number) {
  const e = step(lib, delta);
  if (e) { recall(e.reg); persist(); }
}
$('prevSong').addEventListener('click', () => songStep(-1));
$('nextSong').addEventListener('click', () => songStep(1));

// ---------- Pedals and controllers (MIDI learn) ----------

const controls = new Controls(loadControls(localStorage, SAVED_CONTROLS));
setConsumed(controls.consumedMask());
let controlsMsg = '';

/** Every incoming MIDI message passes here first; true keeps a keyboard message from the engine. */
function onControl(data: number[], device: ControlDevice = 'keyboard'): boolean {
  const h = controls.handle(data, device);
  if (h.learned) {
    controlsMsg = `${describeTrigger(controls.assignments[h.learned]!)} now runs "${ACTION_NAMES[h.learned]}".`;
    storeControls();
  }
  if (h.damper || h.key) {
    controlsMsg = h.damper
      ? 'The damper pedal stays your sustain pedal. Press a footswitch or pad on your pedals / controller device.'
      : 'Keys always play music. Press a footswitch or pad on your pedals / controller device.';
    renderControls();
  }
  if (h.action) runAction(h.action);
  return h.consumed;
}

function storeControls() {
  localStorage.setItem(SAVED_CONTROLS, JSON.stringify(controls.assignments));
  setConsumed(controls.consumedMask());
  if (engine) void pushThru(engine.settings);
  renderControls();
}

/** The Main to go to from the current (or already queued) one, among the style's Mains, wrapping round. */
function stepMain(delta: 1 | -1) {
  const s = status();
  if (!s) return;
  const mains = (['mainA', 'mainB', 'mainC', 'mainD'] as MainId[]).filter((m) => s.available.includes(m));
  if (!mains.length) return;
  const queued = [...s.queue].reverse().find((q) => q.startsWith('main'));
  const from = (queued ?? (s.running && s.section.startsWith('main') ? s.section : s.lastMain)) as MainId;
  const i = mains.indexOf(from);
  const next = mains[(i < 0 ? 0 : i + delta + mains.length) % mains.length]!;
  command({ type: 'main', id: next });
}

function runAction(a: ControlAction) {
  if (!engine) return;
  switch (a) {
    case 'startStop': return startStop();
    case 'syncStart': return command({ type: 'config', config: { syncStart: !engine.settings.syncStart } });
    case 'acmp': return command({ type: 'config', config: { accompaniment: !engine.settings.accompaniment } });
    case 'nextMain': return stepMain(1);
    case 'prevMain': return stepMain(-1);
    case 'fill': return command({ type: 'fill' });
    case 'break': return command({ type: 'break' });
    case 'intro': return command({ type: 'intro', n: 1 });
    case 'ending': return command({ type: 'ending', n: 1 });
    case 'mainA': case 'mainB': case 'mainC': case 'mainD': return command({ type: 'main', id: a });
    case 'tapTempo': return tap();
    case 'fade': return command({ type: status()?.running ? 'fadeOut' : 'fadeIn' });
    case 'nextSong': return songStep(1);
    case 'prevSong': return songStep(-1);
    case 'reset': return resetSound();
  }
}

function renderControls() {
  const learning = controls.learningAction;
  $('controlsList').replaceChildren(...CONTROL_ACTIONS.map((a) => {
    const tr = controls.assignments[a];
    const isLearning = learning === a;
    const learnBtn = el('button', { className: 'secondary mini', textContent: isLearning ? 'Cancel' : 'Learn' });
    learnBtn.setAttribute('aria-label', isLearning ? `Stop learning ${ACTION_NAMES[a]}` : `Learn a control for ${ACTION_NAMES[a]}`);
    learnBtn.setAttribute('aria-pressed', String(isLearning));
    learnBtn.addEventListener('click', () => {
      controls.learn(isLearning ? null : a);
      controlsMsg = '';
      renderControls();
    });
    const clearBtn = el('button', { className: 'secondary mini', textContent: 'Clear', disabled: !tr });
    clearBtn.setAttribute('aria-label', `Clear the control for ${ACTION_NAMES[a]}`);
    clearBtn.addEventListener('click', () => {
      controls.clear(a);
      controlsMsg = '';
      storeControls();
    });
    const what = isLearning ? 'Press it now…' : tr ? describeTrigger(tr) : 'Not set';
    return el('li', { className: isLearning ? 'learning' : '' },
      el('span', { className: 'cname', textContent: ACTION_NAMES[a] }),
      el('span', { className: tr || isLearning ? 'cwhat' : 'cwhat muted', textContent: what }),
      learnBtn, clearBtn);
  }));
  $('controlsMsg').textContent = learning
    ? controllerPort || (connectedPort && !noKeyboard)
      ? controlsMsg || `Press the footswitch, pad or button for "${ACTION_NAMES[learning]}".`
      : 'Choose your pedals / controller device first (Devices, above).'
    : controlsMsg;
}

// ---------- Keyboard ----------

document.addEventListener('keydown', (e) => {
  // Typing in text, number and list fields never triggers shortcuts (range controls do: see the mixer).
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
  if (!$('browser').hidden) {
    if (e.key === 'Escape') closeBrowser();
    return;
  }
  if (!engine) return;
  const onMixer = !$('mixer').hidden;
  if (!onMixer && $('perform').hidden) return;
  if (onMixer && mixer.key(e)) return void e.preventDefault();
  if (!onMixer && computerKeys.key(e, true)) return void e.preventDefault();
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (!onMixer && k === 'm') return void (e.preventDefault(), computerKeys.setOn(!computerKeys.on));
  // While the computer keys play notes, a plain letter never changes the band: panel letters need Shift.
  if (!onMixer && computerKeys.on && !e.shiftKey && /^[a-z]$/.test(k)) return void e.preventDefault();
  // Keys that work on the playing screen and in the mixer alike.
  if (k === ' ') startStop();
  else if (k >= '1' && k <= String(BANK_SIZE)) pressReg(Number(k) - 1);
  else if (k === 'pagedown') songStep(1);
  else if (k === 'pageup') songStep(-1);
  else if (k === 'escape') resetSound();
  else if (onMixer) return;
  else {
    // Playing screen only.
    const mains: Record<string, MainId> = { a: 'mainA', b: 'mainB', c: 'mainC', d: 'mainD' };
    if (mains[k]) command({ type: 'main', id: mains[k] });
    else if (k === 'f') command({ type: 'fill' });
    else if (k === 'e') command({ type: 'ending', n: 1 });
    else if (k === 's') openBrowser();
    else if (k === 'x') showPage('mixer');
    else if (k === 'arrowup') setTempo(currentTempo() + 1);
    else if (k === 'arrowdown') setTempo(currentTempo() - 1);
    else return;
  }
  e.preventDefault();
});

// ---------- Screen refresh ----------

function sectionIdOf(b: HTMLButtonElement): string {
  const c = b.dataset.cmd;
  if (c === 'main') return b.dataset.id!;
  if (c === 'fill' || c === 'break') return c;
  return `${c}${b.dataset.n ?? ''}`;
}

function render() {
  const s = !$('perform').hidden ? status() : null;
  if (s && engine) {
    fitChord(s.chord);
    $('chordPad').hidden = !noKeyboard;
    const help = computerKeys.on ? KEYS_HELP_PLAYING : KEYS_HELP;
    if ($('keysHelp').textContent !== help) $('keysHelp').textContent = help;
    if (!hasUpdate()) $('portName').textContent = sound && !sound.running ? 'Click anywhere for sound' : connectedPort;
    $('modeName').textContent = MODE_NAMES[s.chordMode];
    $('splitName').textContent = noteName(engine.settings.splitPoint);
    $('splitInfo').hidden = s.chordMode === 'fullKeyboard';
    $('tempoLock').setAttribute('aria-pressed', String(tempoLock));
    if (document.activeElement !== tempoInput) tempoInput.value = String(Math.round(s.tempo));
    const vol = s.styleVolume === 0 ? '0 dB' : `${s.styleVolume > 0 ? '+' : '−'}${Math.abs(s.styleVolume)} dB`;
    if ($('styleVolNum').textContent !== vol) $('styleVolNum').textContent = vol;
    $<HTMLButtonElement>('styleVolDown').disabled = s.styleVolume <= -24;
    $<HTMLButtonElement>('styleVolUp').disabled = s.styleVolume >= 12;
    $('nowLabel').textContent = s.fading ? `Fading ${s.fading}` : s.running ? 'Now playing' : s.syncStart ? 'Waiting for your left hand' : 'Stopped';
    $('section').textContent = sectionName(s.running ? s.section : s.lastMain);
    $('next').textContent = s.queue.length
      ? `Next at the bar line: ${s.queue.map(sectionName).join(' → ')}`
      : s.running ? 'Press Main A–D for a fill and change' : 'Press Start, an Intro, or play a chord';
    const beats = $('beats');
    if (beats.childElementCount !== s.beatsPerBar) beats.innerHTML = '<span></span>'.repeat(s.beatsPerBar);
    [...beats.children].forEach((d, i) => (d.className = s.running && s.beat === i ? (i === 0 ? 'on first' : 'on') : ''));
    const has = new Set(s.available);
    document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => {
      const id = sectionIdOf(b);
      const isFill = id === 'fill';
      const available = isFill ? s.available.some((x) => x.startsWith('fill')) : has.has(id);
      b.disabled = !available;
      b.title = available ? '' : 'This style has no such section';
      const playing = s.running && (isFill ? s.section.startsWith('fill') : s.section === id);
      const queued = isFill ? s.queue.some((q) => q.startsWith('fill')) : s.queue.includes(id);
      b.classList.toggle('active', playing);
      b.classList.toggle('queued', !playing && queued);
      b.classList.toggle('selected', !s.running && b.dataset.id === s.lastMain);
    });
    $('sync').setAttribute('aria-pressed', String(s.syncStart));
    $('acmp').setAttribute('aria-pressed', String(s.accompaniment));
    $('syncStop').setAttribute('aria-pressed', String(s.syncStop));
    $('fadeBtn').textContent = s.running ? 'Fade Out' : 'Fade In';
    $('fadeBtn').classList.toggle('active', s.fading !== null);
    const ss = $('startStop');
    ss.textContent = s.running ? 'Stop' : 'Start';
    ss.classList.toggle('running', s.running);
    $('rightName').textContent = gmName(s.voices.right.program);
    $('layerName').textContent = gmName(s.voices.layer.program);
    $('layerState').textContent = `Layer · ${s.layerOn ? 'on' : 'off'}`;
    $('layerToggle').setAttribute('aria-pressed', String(s.layerOn));
    const list = activeSetlist(lib);
    $('setlistStrip').hidden = !list || list.entries.length === 0;
    if (list && list.entries.length) {
      $('setlistName').textContent = `${list.name} · song ${lib.position + 1} of ${list.entries.length}`;
      $('songTitle').textContent = list.entries[lib.position]?.title ?? '';
      $<HTMLButtonElement>('prevSong').disabled = lib.position <= 0;
      $<HTMLButtonElement>('nextSong').disabled = lib.position >= list.entries.length - 1;
    }
  }
  requestAnimationFrame(render);
}

// Development builds only: a handle for automated checks (DevTools); compiled out of releases.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__ekidongo = { engine: () => engine, sound: () => sound, status, computerKeys, reloadSound, now: rustNow, importStyleFiles, selectStyleById };
}

// ---------- Startup: reconnect to the last keyboard automatically ----------

window.addEventListener('beforeunload', () => void panicNow());
renderRegs();
renderControls();
requestAnimationFrame(render);
void (async () => {
  const ports = await refreshPorts();
  const savedController = localStorage.getItem(SAVED_CONTROLLER);
  if (savedController && ports.inputs.includes(savedController) && savedController !== savedPorts()?.input) await useController(savedController);
  const saved = savedPorts();
  const inputOk = saved && (saved.input === NO_KEYBOARD || ports.inputs.includes(saved.input));
  const outputOk = saved && (saved.output === BUILTIN || ports.outputs.includes(saved.output));
  const recovery = await recoveryResult().catch(() => null);
  const RESTART_PC = 'Windows\' MIDI service is stuck and only restarting the computer clears it. Restart the computer, then open EkidongoMIDI.';
  if (saved && inputOk && outputOk) {
    await connect(saved.input, saved.output);
    if (connectedPort) return resumeBand();
    // Plugged in but it won't open, just after starting: restarting the app won't help.
    const advice = recovery === '1' || recovery === '3' || recovery === '0'
      ? RESTART_PC
      : recovery === '2'
        ? 'Windows was not allowed to restart its MIDI service. Press "Restart Windows\' MIDI service too" and choose Yes.'
        : 'The keyboard is plugged in but won\'t open: Windows\' MIDI service may be stuck. Press "Restart Windows\' MIDI service too" below. If that does not help, restart the computer.';
    logEvent('warn', `startup: keyboard listed but would not open (recovery ${recovery ?? 'none'})`);
    $('fixMsg').className = 'msg';
    $('fixMsg').textContent = advice;
  } else if (saved && (inputOk || outputOk) && saved.input !== NO_KEYBOARD && saved.output !== BUILTIN) {
    // Only half of the keyboard is listed (seen 2026-12-07 after Windows' MIDI service restarted:
    // its MIDI in, but not its MIDI out).
    logEvent('warn', `startup: keyboard only partly listed (in ${inputOk ? 'yes' : 'no'}, out ${outputOk ? 'yes' : 'no'}, recovery ${recovery ?? 'none'})`);
    $('fixMsg').className = 'msg';
    $('fixMsg').textContent = recovery === '1' || recovery === '3'
      ? RESTART_PC
      : 'Windows lists only part of your keyboard. Unplug its USB cable, wait 5 seconds, plug it back in and press Connect. If that does not help, restart the computer.';
  }
  void refreshSoundPanel();
  renderLibrary();
  showPage('settings');
})();

