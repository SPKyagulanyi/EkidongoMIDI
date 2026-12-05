//! EkidongoMIDI desktop: native MIDI delivery for the TypeScript engine (ADR 0005).
//!
//! - A scheduler thread owns the MIDI output. Events arrive with absolute timestamps on this
//!   process's monotonic clock (`clock_now`, in ms); the thread sleeps until 2 ms before each one,
//!   then spins, and sends it on time (Phase 0: p95 0.09 ms).
//! - The MIDI input callback passes right-hand notes and pedals straight to the output (no JavaScript
//!   in the path) and forwards every message to the window for chord recognition.
//! - On disconnect or exit: all notes off and Local Control back on, so the keyboard plays normally.
//! - Either port may be absent: with the built-in sound there is no MIDI output (the window plays the
//!   right hand into its own synthesizer), and with no keyboard there is no input.

mod scheduler;

use midir::{MidiInput, MidiInputConnection, MidiOutput};
use scheduler::{Ev, Msg};
use serde::{Deserialize, Serialize};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

/// Right-hand pass-through settings, pushed from the engine.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Thru {
    split_point: u8,
    split_enabled: bool,
    right_channel: u8,
    layer_channel: u8,
    layer_on: bool,
    /// Pedals, keys and program changes learned as app controls (12 words: notes, CCs, programs; bit
    /// n of the 384 is kind * 128 + number). They run actions and are never passed to the sound.
    #[serde(default)]
    consumed: [u32; 12],
}

impl Thru {
    fn is_consumed(&self, kind: usize, number: u8) -> bool {
        let bit = kind * 128 + usize::from(number & 0x7F);
        self.consumed[bit >> 5] & (1 << (bit & 31)) != 0
    }
}

impl Default for Thru {
    fn default() -> Self {
        Thru { split_point: 54, split_enabled: true, right_channel: 1, layer_channel: 2, layer_on: false, consumed: [0; 12] }
    }
}

struct Connection {
    /// The scheduler for the MIDI output; None when sound is made in the window.
    tx: Option<mpsc::Sender<Msg>>,
    input: Option<MidiInputConnection<()>>,
    thread: Option<JoinHandle<()>>,
    output_name: String,
    /// With the built-in sound: the keyboard's own output, opened only to turn its local sound off
    /// (and back on when closed), so the player hears the computer alone. Never sent app events.
    keyboard: Option<(mpsc::Sender<Msg>, JoinHandle<()>)>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Some(input) = self.input.take() {
            input.close();
        }
        if let Some(tx) = &self.tx {
            let _ = tx.send(Msg::Close);
        }
        if let Some((tx, thread)) = self.keyboard.take() {
            let _ = tx.send(Msg::Close);
            let _ = thread.join();
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[derive(Default)]
struct AppState {
    conn: Mutex<Option<Connection>>,
    /// An optional second input for footswitches and pads. Its messages only run app controls: they
    /// never reach the engine or the sound, so it is kept apart from the keyboard (and its reconnects).
    controller: Mutex<Option<MidiInputConnection<()>>>,
    thru: Arc<RwLock<Thru>>,
    /** Set to stop a SoundFont download (the part already fetched is kept, to continue later). */
    cancel_download: std::sync::atomic::AtomicBool,
}

#[derive(Serialize)]
struct Ports {
    inputs: Vec<String>,
    outputs: Vec<String>,
}

#[derive(Serialize, Clone)]
struct MidiIn {
    t: f64,
    data: Vec<u8>,
}

#[tauri::command]
fn clock_now() -> f64 {
    scheduler::now_ms()
}

#[tauri::command]
fn list_ports() -> Result<Ports, String> {
    let mi = MidiInput::new("EkidongoMIDI probe").map_err(|e| e.to_string())?;
    let mo = MidiOutput::new("EkidongoMIDI probe").map_err(|e| e.to_string())?;
    let inputs = mi.ports().iter().filter_map(|p| mi.port_name(p).ok()).collect();
    let outputs = mo.ports().iter().filter_map(|p| mo.port_name(p).ok()).collect();
    Ok(Ports { inputs, outputs })
}

/// Local Control on every channel. A keyboard playing two sounds at once (the FP-30X sends its keys
/// on channels 1 and 6) keeps the second one sounding if only channel 1 is told.
fn local_control(tx: &mpsc::Sender<Msg>, on: bool) {
    for ch in 0..16u8 {
        let _ = tx.send(Msg::Now(vec![0xB0 | ch, 122, if on { 127 } else { 0 }]));
    }
}

/// Open a MIDI output with its own scheduler thread.
fn open_output(name: &str) -> Result<(mpsc::Sender<Msg>, JoinHandle<()>), String> {
    let mo = MidiOutput::new("EkidongoMIDI").map_err(|e| e.to_string())?;
    let port = mo
        .ports()
        .into_iter()
        .find(|p| mo.port_name(p).map(|n| n == name).unwrap_or(false))
        .ok_or_else(|| format!("MIDI output \"{name}\" not found"))?;
    let out = mo
        .connect(&port, "ekidongo-out")
        .map_err(|e| format!("Could not open \"{name}\" (is another app using it?): {e}"))?;
    let (tx, rx) = mpsc::channel::<Msg>();
    let thread = std::thread::Builder::new()
        .name("midi-scheduler".into())
        .spawn(move || scheduler::run(out, rx))
        .map_err(|e| e.to_string())?;
    Ok((tx, thread))
}

#[tauri::command]
fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    input: Option<String>,
    output: Option<String>,
    silence: Option<String>,
) -> Result<(), String> {
    let mut guard = state.conn.lock().map_err(|e| e.to_string())?;
    *guard = None; // closes any previous connection first

    // Built-in sound with a keyboard that has its own sound: turn that off (Local Control off).
    let keyboard = match (&output, &silence) {
        (None, Some(name)) => {
            let (tx, thread) = open_output(name)?;
            local_control(&tx, false);
            Some((tx, thread))
        }
        _ => None,
    };

    let (tx, thread) = match &output {
        Some(output) => {
            let (tx, thread) = open_output(output)?;
            // GM System On (unlocks the keyboard's drums and band sounds), then Local Control off:
            // the keys now sound through the app, so the right hand isn't doubled.
            let _ = tx.send(Msg::Now(vec![0xF0, 0x7E, 0x7F, 0x09, 0x01, 0xF7]));
            local_control(&tx, false);
            (Some(tx), Some(thread))
        }
        None => (None, None),
    };

    let input_conn = match &input {
        Some(input) => {
            let (mi, in_port) = find_input(input)?;
            let thru = state.thru.clone();
            let tx_in = tx.clone();
            let app_in = app.clone();
            let mut seen = Duplicates::default();
            Some(
                mi.connect(
                    &in_port,
                    "ekidongo-in",
                    move |_stamp, msg, _| {
                        if !seen.is_copy(msg) {
                            on_input(msg, &thru, tx_in.as_ref(), &app_in);
                        }
                    },
                    (),
                )
                .map_err(|e| format!("Could not open \"{input}\": {e}"))?,
            )
        }
        None => None,
    };

    *guard = Some(Connection { tx, input: input_conn, thread, output_name: output.unwrap_or_default(), keyboard });
    Ok(())
}

fn find_input(name: &str) -> Result<(MidiInput, midir::MidiInputPort), String> {
    let mi = MidiInput::new("EkidongoMIDI").map_err(|e| e.to_string())?;
    let port = mi
        .ports()
        .into_iter()
        .find(|p| mi.port_name(p).map(|n| n == name).unwrap_or(false))
        .ok_or_else(|| format!("MIDI input \"{name}\" not found"))?;
    Ok((mi, port))
}

/// Open (or with None, close) the pedals / controller input. Its messages arrive as "control-in".
#[tauri::command]
fn connect_controller(app: AppHandle, state: State<'_, AppState>, input: Option<String>) -> Result<(), String> {
    let mut guard = state.controller.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        old.close();
    }
    let Some(input) = input else { return Ok(()) };
    let (mi, port) = find_input(&input)?;
    let conn = mi
        .connect(
            &port,
            "ekidongo-controller",
            move |_stamp, msg, _| {
                if msg.first().is_some_and(|&s| s < 0xF0) {
                    let _ = app.emit("control-in", MidiIn { t: scheduler::now_ms(), data: msg.to_vec() });
                }
            },
            (),
        )
        .map_err(|e| format!("Could not open \"{input}\": {e}"))?;
    *guard = Some(conn);
    Ok(())
}

/// Some keyboards send every key twice, on two channels at once (the Roland FP-30X sends channels 1
/// and 6). The copy would play each note twice and double the polyphony, so it is dropped: the same
/// note, on or off, from another channel within a few milliseconds. Nobody plays that on purpose.
struct Duplicates {
    /// Per note-on / note-off and key: when it was last seen, and on which channel.
    last: [(f64, u8); 256],
}

impl Default for Duplicates {
    fn default() -> Self {
        Duplicates { last: [(f64::NEG_INFINITY, 0); 256] }
    }
}

impl Duplicates {
    const WINDOW_MS: f64 = 5.0;

    fn is_copy(&mut self, msg: &[u8]) -> bool {
        let (Some(&status), Some(&note), Some(&vel)) = (msg.first(), msg.get(1), msg.get(2)) else { return false };
        let kind = status & 0xF0;
        if kind != 0x80 && kind != 0x90 {
            return false;
        }
        let on = kind == 0x90 && vel > 0;
        let slot = usize::from(on) * 128 + usize::from(note & 0x7F);
        let (t, ch) = (scheduler::now_ms(), status & 0x0F);
        let (last_t, last_ch) = self.last[slot];
        if ch != last_ch && t - last_t < Self::WINDOW_MS {
            return true;
        }
        self.last[slot] = (t, ch);
        false
    }
}

fn on_input(msg: &[u8], thru: &RwLock<Thru>, tx: Option<&mpsc::Sender<Msg>>, app: &AppHandle) {
    let t = scheduler::now_ms();
    let Some(&status) = msg.first() else { return };
    if status >= 0xF0 {
        return; // clock, active sensing
    }
    // Without a MIDI output the window plays everything (built-in sound): just forward the message.
    let Some(tx) = tx else {
        let _ = app.emit("midi-in", MidiIn { t, data: msg.to_vec() });
        return;
    };
    let cfg = thru.read().map(|g| *g).unwrap_or_default();
    let kind = status & 0xF0;
    let control = match kind {
        0x80 | 0x90 => cfg.is_consumed(0, msg.get(1).copied().unwrap_or(0)),
        0xB0 => cfg.is_consumed(1, msg.get(1).copied().unwrap_or(0)),
        _ => false,
    };
    if control {
        // A learned pedal or key: the window runs its action; the sound never hears it.
    } else if (kind == 0x80 || kind == 0x90) && msg.len() >= 3 {
        let right_zone = !cfg.split_enabled || msg[1] >= cfg.split_point;
        if right_zone {
            let on = kind == 0x90 && msg[2] > 0;
            let (s, v) = if on { (0x90, msg[2]) } else { (0x80, 0) };
            let _ = tx.send(Msg::Now(vec![s | (cfg.right_channel - 1), msg[1], v]));
            if cfg.layer_on || !on {
                let _ = tx.send(Msg::Now(vec![s | (cfg.layer_channel - 1), msg[1], v]));
            }
        }
    } else if kind == 0xB0 && msg.len() >= 3 && msg[1] != 122 {
        let _ = tx.send(Msg::Now(vec![0xB0 | (cfg.right_channel - 1), msg[1], msg[2]]));
        let _ = tx.send(Msg::Now(vec![0xB0 | (cfg.layer_channel - 1), msg[1], msg[2]]));
    }
    let _ = app.emit("midi-in", MidiIn { t, data: msg.to_vec() });
}

#[tauri::command]
fn disconnect(state: State<'_, AppState>) -> Result<(), String> {
    *state.conn.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
fn connected_output(state: State<'_, AppState>) -> Option<String> {
    state.conn.lock().ok()?.as_ref().map(|c| c.output_name.clone())
}

#[tauri::command]
fn schedule(state: State<'_, AppState>, events: Vec<Ev>) -> Result<(), String> {
    if events.is_empty() {
        return Ok(());
    }
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("not connected")?;
    match &conn.tx {
        Some(tx) => tx.send(Msg::Events(events)).map_err(|e| e.to_string()),
        None => Ok(()), // built-in sound: the window plays its own events
    }
}

#[tauri::command]
fn set_thru(state: State<'_, AppState>, thru: Thru) -> Result<(), String> {
    *state.thru.write().map_err(|e| e.to_string())? = thru;
    Ok(())
}

#[tauri::command]
fn panic(state: State<'_, AppState>) -> Result<(), String> {
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    if let Some(tx) = guard.as_ref().and_then(|c| c.tx.as_ref()) {
        tx.send(Msg::Panic).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Largest setup file we read or write (registrations and set lists are small JSON).
const MAX_SETUP_FILE: u64 = 5 * 1024 * 1024;

fn check_setup_path(path: &str) -> Result<std::path::PathBuf, String> {
    let p = std::path::PathBuf::from(path);
    match p.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("json") => Ok(p),
        _ => Err("Setup files must end in .json".into()),
    }
}

/// Write an exported setup file (path chosen by the user in a save dialog).
#[tauri::command]
fn write_setup_file(path: String, contents: String) -> Result<(), String> {
    if contents.len() as u64 > MAX_SETUP_FILE {
        return Err("Setup file too large".into());
    }
    std::fs::write(check_setup_path(&path)?, contents).map_err(|e| e.to_string())
}

/// Read a setup file to import (path chosen by the user in an open dialog).
#[tauri::command]
fn read_setup_file(path: String) -> Result<String, String> {
    let p = check_setup_path(&path)?;
    let size = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    if size > MAX_SETUP_FILE {
        return Err("Setup file too large".into());
    }
    std::fs::read_to_string(p).map_err(|e| e.to_string())
}

/// The player's own styles live in the app's data folder (e.g. %APPDATA%\com.ekidongomidi.desktop\styles).
fn styles_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("styles");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn valid_style_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[tauri::command]
fn list_user_styles(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    // One raw block (no JSON-string encoding of 30+ MB): the files separated by the ASCII record
    // separator, which valid JSON never contains (a JSON text sequence, RFC 7464).
    let mut out: Vec<u8> = Vec::new();
    for entry in std::fs::read_dir(styles_dir(&app)?).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        let small = entry.metadata().map(|m| m.len() <= MAX_SETUP_FILE).unwrap_or(false);
        if small && p.extension().and_then(|e| e.to_str()) == Some("json") {
            if let Ok(bytes) = std::fs::read(&p) {
                out.push(0x1E);
                out.extend_from_slice(&bytes);
            }
        }
    }
    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
fn save_user_style(app: AppHandle, id: String, json: String) -> Result<(), String> {
    if !valid_style_id(&id) {
        return Err("Style id must be lowercase letters, digits and dashes".into());
    }
    if json.len() as u64 > MAX_SETUP_FILE {
        return Err("Style too large".into());
    }
    std::fs::write(styles_dir(&app)?.join(format!("{id}.json")), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_user_style(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_style_id(&id) {
        return Err("Invalid style id".into());
    }
    let p = styles_dir(&app)?.join(format!("{id}.json"));
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Every Yamaha style file in a folder the player chose, subfolders included (for "Import a folder").
#[tauri::command]
fn list_style_files(dir: String) -> Result<Vec<String>, String> {
    const ALLOWED: [&str; 5] = ["sty", "prs", "sst", "bcs", "fps"];
    const MAX_FILES: usize = 5000;
    fn walk(dir: &std::path::Path, depth: usize, out: &mut Vec<String>) {
        if depth > 8 || out.len() >= MAX_FILES {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.path());
        for e in entries {
            let p = e.path();
            if p.is_dir() {
                walk(&p, depth + 1, out);
            } else if p
                .extension()
                .and_then(|x| x.to_str())
                .map(|x| ALLOWED.iter().any(|a| x.eq_ignore_ascii_case(a)))
                .unwrap_or(false)
            {
                out.push(p.to_string_lossy().into_owned());
            }
        }
    }
    let root = std::path::PathBuf::from(dir);
    if !root.is_dir() {
        return Err("That is not a folder.".into());
    }
    let mut out = Vec::new();
    walk(&root, 0, &mut out);
    Ok(out)
}

/// Read a MIDI or Yamaha style file chosen in an open dialog (part import, style import).
#[tauri::command]
fn read_midi_file(path: String) -> Result<Vec<u8>, String> {
    const ALLOWED: [&str; 7] = ["mid", "midi", "sty", "prs", "sst", "bcs", "fps"];
    let p = std::path::PathBuf::from(&path);
    let ok = p.extension().and_then(|e| e.to_str()).map(|e| ALLOWED.iter().any(|a| e.eq_ignore_ascii_case(a))).unwrap_or(false);
    if !ok {
        return Err("Choose a MIDI file (.mid) or a Yamaha style file (.sty, .prs, .sst, .bcs, .fps)".into());
    }
    if std::fs::metadata(&p).map_err(|e| e.to_string())?.len() > 2 * 1024 * 1024 {
        return Err("MIDI file too large".into());
    }
    std::fs::read(p).map_err(|e| e.to_string())
}

// ---------- Built-in sound: the SoundFont ----------

/// MuseScore General 0.2.0 (MIT, from FluidR3), downloaded once on request and checked byte for byte.
const SOUNDFONT_URL: &str = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3";
const SOUNDFONT_SHA256: &str = "5b85b6c2c61d10b2b91cddd41efcce7b25cd31c8271d511c73afafbef20b6fa3";
const SOUNDFONT_FILE: &str = "MuseScore_General.sf3";
/// Largest SoundFont we load (a big piano bank can be several hundred MB).
const MAX_SOUNDFONT: u64 = 2 * 1024 * 1024 * 1024;

fn sounds_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("sounds");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[derive(Serialize)]
struct SoundfontStatus {
    installed: bool,
    /// Bytes of an unfinished download that the next download continues from.
    partial: u64,
}

/// Whether the built-in SoundFont is installed, and how much of an unfinished download is kept.
#[tauri::command]
fn builtin_soundfont_status(app: AppHandle) -> Result<SoundfontStatus, String> {
    let dir = sounds_dir(&app)?;
    let partial = std::fs::metadata(dir.join(format!("{SOUNDFONT_FILE}.part"))).map(|m| m.len()).unwrap_or(0);
    Ok(SoundfontStatus { installed: dir.join(SOUNDFONT_FILE).is_file(), partial })
}

#[tauri::command]
fn cancel_soundfont_download(state: State<'_, AppState>) {
    state.cancel_download.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

/// Download the built-in SoundFont, reporting progress ("soundfont-progress"), and keep it only if
/// its SHA-256 matches; a partial or altered file is never used. An unfinished download (cancelled,
/// or cut off by a slow connection) is continued from where it stopped, not started again.
#[tauri::command]
async fn download_builtin_soundfont(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;
    // The same TLS provider as Tauri's updater. rustls 0.23.48 marks it deprecated for lacking
    // post-quantum key exchange; that does not matter for a public file checked by its SHA-256, and
    // the alternative (aws-lc-rs) needs a C toolchain with CMake and NASM to build on Windows.
    #[allow(deprecated)]
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    state.cancel_download.store(false, Ordering::SeqCst);
    let dir = sounds_dir(&app)?;
    let part = dir.join(format!("{SOUNDFONT_FILE}.part"));

    // What we already have counts towards the checksum.
    let mut hash = Sha256::new();
    let mut have: u64 = 0;
    if let Ok(mut f) = std::fs::File::open(&part) {
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            have += n as u64;
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("EkidongoMIDI")
        .connect_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(SOUNDFONT_URL);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut res = req
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not download the sounds: {e}"))?;
    let resumed = have > 0 && res.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if have > 0 && !resumed {
        // The server sent the whole file again: start over.
        hash = Sha256::new();
        have = 0;
    }
    let total = res.content_length().map(|n| n + have);
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(&part)
        .map_err(|e| e.to_string())?;
    let mut received = have;
    let mut last_report = 0u64;
    let _ = app.emit("soundfont-progress", DownloadProgress { received, total });
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("The download stopped: {e}. Press Download to continue."))? {
        if state.cancel_download.load(Ordering::SeqCst) {
            return Err("Download paused. Press Download to continue where it stopped.".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        hash.update(&chunk);
        received += chunk.len() as u64;
        if received - last_report >= 256 * 1024 || Some(received) == total {
            last_report = received;
            let _ = app.emit("soundfont-progress", DownloadProgress { received, total });
        }
    }
    drop(file);
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if digest != SOUNDFONT_SHA256 {
        let _ = std::fs::remove_file(&part);
        return Err("The downloaded sounds did not match the expected file, so they were not used. Please try again.".into());
    }
    std::fs::rename(&part, dir.join(SOUNDFONT_FILE)).map_err(|e| e.to_string())
}

/// Read a SoundFont as raw bytes (an ArrayBuffer in the window): the built-in one when no path is
/// given, otherwise a .sf2 / .sf3 / .dls file the player chose.
#[tauri::command]
fn read_soundfont(app: AppHandle, path: Option<String>) -> Result<tauri::ipc::Response, String> {
    let p = match path {
        None => sounds_dir(&app)?.join(SOUNDFONT_FILE),
        Some(path) => {
            let p = std::path::PathBuf::from(path);
            let ok = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| ["sf2", "sf3", "dls"].iter().any(|a| e.eq_ignore_ascii_case(a)))
                .unwrap_or(false);
            if !ok {
                return Err("Choose a SoundFont file (.sf2, .sf3 or .dls)".into());
            }
            p
        }
    };
    let len = std::fs::metadata(&p).map_err(|_| "The sounds are not installed yet.".to_string())?.len();
    if len > MAX_SOUNDFONT {
        return Err("That SoundFont is too large (over 2 GB).".into());
    }
    Ok(tauri::ipc::Response::new(std::fs::read(p).map_err(|e| e.to_string())?))
}

// ---------- Built-in sound: which speaker Windows plays it through ----------

/// The name of Windows' default speaker (the built-in sound plays there), e.g.
/// "Line (2- Roland Digital Piano)". None if it can't be read.
#[tauri::command]
fn default_audio_output() -> Option<String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
        use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let speaker = devices.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let props = speaker.OpenPropertyStore(STGM_READ).ok()?;
        let name = props.GetValue(&PKEY_Device_FriendlyName).ok()?.to_string();
        if name.is_empty() { None } else { Some(name) }
    }
    #[cfg(not(windows))]
    None
}

/// Open Windows' sound settings, where the player picks the speaker (for example the piano's).
#[tauri::command]
fn open_sound_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe").arg("ms-settings:sound").spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Crash and error reporting for the Rust side (panics in any thread, including the MIDI
/// scheduler). Off when the build has no DSN. No personal data is sent.
fn init_error_reporting() -> Option<sentry::ClientInitGuard> {
    let dsn = option_env!("EKIDONGO_SENTRY_DSN")?;
    let mut options = sentry::ClientOptions::default();
    options.release = sentry::release_name!();
    options.environment = Some(if cfg!(debug_assertions) { "development" } else { "production" }.into());
    options.send_default_pii = false;
    Some(sentry::init((dsn, options)))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _sentry = init_error_reporting();
    scheduler::raise_timer_resolution();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            clock_now,
            list_ports,
            connect,
            connect_controller,
            disconnect,
            connected_output,
            schedule,
            set_thru,
            panic,
            write_setup_file,
            read_setup_file,
            list_user_styles,
            save_user_style,
            delete_user_style,
            read_midi_file,
            list_style_files,
            builtin_soundfont_status,
            cancel_soundfont_download,
            download_builtin_soundfont,
            read_soundfont,
            default_audio_output,
            open_sound_settings
        ])
        .build(tauri::generate_context!())
        .expect("error while building EkidongoMIDI");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Restore the keyboard (all notes off, Local Control on) before the process ends.
            if let Ok(mut guard) = handle.state::<AppState>().conn.lock() {
                *guard = None;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{Duplicates, Thru};

    #[test]
    fn learned_controls_are_found_by_kind_and_number() {
        let mut t = Thru::default();
        t.consumed[6] = 1 << 3; // CC 67: bit 128 + 67 = 195, word 6, bit 3
        assert!(t.is_consumed(1, 67));
        assert!(!t.is_consumed(0, 67)); // the note with the same number still plays
        assert!(!t.is_consumed(1, 64));
    }

    #[test]
    fn drops_the_same_key_sent_again_on_another_channel() {
        let mut d = Duplicates::default();
        assert!(!d.is_copy(&[0x90, 62, 82])); // channel 1
        assert!(d.is_copy(&[0x95, 62, 82])); // the FP-30X's copy on channel 6
        assert!(!d.is_copy(&[0x80, 62, 64])); // note-off on channel 1
        assert!(d.is_copy(&[0x85, 62, 64])); // and its copy
    }

    #[test]
    fn keeps_real_playing() {
        let mut d = Duplicates::default();
        assert!(!d.is_copy(&[0x90, 60, 90]));
        assert!(!d.is_copy(&[0x90, 64, 90])); // another key at the same moment (a chord)
        assert!(!d.is_copy(&[0x90, 60, 90])); // same channel again: a real repeat
        assert!(!d.is_copy(&[0xB0, 64, 127])); // pedals are never touched
        std::thread::sleep(std::time::Duration::from_millis(8));
        assert!(!d.is_copy(&[0x95, 60, 90])); // another channel, but later: a real note
    }
}
