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
}

impl Default for Thru {
    fn default() -> Self {
        Thru { split_point: 54, split_enabled: true, right_channel: 1, layer_channel: 2, layer_on: false }
    }
}

struct Connection {
    /// The scheduler for the MIDI output; None when sound is made in the window.
    tx: Option<mpsc::Sender<Msg>>,
    input: Option<MidiInputConnection<()>>,
    thread: Option<JoinHandle<()>>,
    output_name: String,
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Some(input) = self.input.take() {
            input.close();
        }
        if let Some(tx) = &self.tx {
            let _ = tx.send(Msg::Close);
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[derive(Default)]
struct AppState {
    conn: Mutex<Option<Connection>>,
    thru: Arc<RwLock<Thru>>,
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

#[tauri::command]
fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    input: Option<String>,
    output: Option<String>,
) -> Result<(), String> {
    let mut guard = state.conn.lock().map_err(|e| e.to_string())?;
    *guard = None; // closes any previous connection first

    let (tx, thread) = match &output {
        Some(output) => {
            let mo = MidiOutput::new("EkidongoMIDI").map_err(|e| e.to_string())?;
            let out_port = mo
                .ports()
                .into_iter()
                .find(|p| mo.port_name(p).map(|n| &n == output).unwrap_or(false))
                .ok_or_else(|| format!("MIDI output \"{output}\" not found"))?;
            let out = mo
                .connect(&out_port, "ekidongo-out")
                .map_err(|e| format!("Could not open \"{output}\" (is another app using it?): {e}"))?;
            let (tx, rx) = mpsc::channel::<Msg>();
            let thread = std::thread::Builder::new()
                .name("midi-scheduler".into())
                .spawn(move || scheduler::run(out, rx))
                .map_err(|e| e.to_string())?;
            // GM System On (unlocks the keyboard's drums and band sounds), then Local Control off:
            // the keys now sound through the app, so the right hand isn't doubled.
            let thru_now = *state.thru.read().map_err(|e| e.to_string())?;
            let _ = tx.send(Msg::Now(vec![0xF0, 0x7E, 0x7F, 0x09, 0x01, 0xF7]));
            let _ = tx.send(Msg::Now(vec![0xB0 | (thru_now.right_channel - 1), 122, 0]));
            (Some(tx), Some(thread))
        }
        None => (None, None),
    };

    let input_conn = match &input {
        Some(input) => {
            let mi = MidiInput::new("EkidongoMIDI").map_err(|e| e.to_string())?;
            let in_port = mi
                .ports()
                .into_iter()
                .find(|p| mi.port_name(p).map(|n| &n == input).unwrap_or(false))
                .ok_or_else(|| format!("MIDI input \"{input}\" not found"))?;
            let thru = state.thru.clone();
            let tx_in = tx.clone();
            let app_in = app.clone();
            Some(
                mi.connect(
                    &in_port,
                    "ekidongo-in",
                    move |_stamp, msg, _| on_input(msg, &thru, tx_in.as_ref(), &app_in),
                    (),
                )
                .map_err(|e| format!("Could not open \"{input}\": {e}"))?,
            )
        }
        None => None,
    };

    *guard = Some(Connection { tx, input: input_conn, thread, output_name: output.unwrap_or_default() });
    Ok(())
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
    if (kind == 0x80 || kind == 0x90) && msg.len() >= 3 {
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
fn list_user_styles(app: AppHandle) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(styles_dir(&app)?).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        let small = entry.metadata().map(|m| m.len() <= MAX_SETUP_FILE).unwrap_or(false);
        if small && p.extension().and_then(|e| e.to_str()) == Some("json") {
            if let Ok(text) = std::fs::read_to_string(&p) {
                out.push(text);
            }
        }
    }
    Ok(out)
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

/// Whether the built-in SoundFont has been downloaded.
#[tauri::command]
fn builtin_soundfont_installed(app: AppHandle) -> Result<bool, String> {
    Ok(sounds_dir(&app)?.join(SOUNDFONT_FILE).is_file())
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

/// Download the built-in SoundFont, reporting progress ("soundfont-progress"), and keep it only if
/// its SHA-256 matches; a partial or altered file is never used.
#[tauri::command]
async fn download_builtin_soundfont(app: AppHandle) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let dir = sounds_dir(&app)?;
    let part = dir.join(format!("{SOUNDFONT_FILE}.part"));
    let client = reqwest::Client::builder().user_agent("EkidongoMIDI").build().map_err(|e| e.to_string())?;
    let mut res = client
        .get(SOUNDFONT_URL)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not download the sounds: {e}"))?;
    let total = res.content_length();
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut received: u64 = 0;
    let mut last_report = 0u64;
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("The download stopped: {e}"))? {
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
            builtin_soundfont_installed,
            download_builtin_soundfont,
            read_soundfont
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
