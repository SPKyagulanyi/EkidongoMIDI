//! EkidongoMIDI desktop: native MIDI delivery for the TypeScript engine (ADR 0005).
//!
//! - A scheduler thread owns the MIDI output. Events arrive with absolute timestamps on this
//!   process's monotonic clock (`clock_now`, in ms); the thread sleeps until 2 ms before each one,
//!   then spins, and sends it on time (Phase 0: p95 0.09 ms).
//! - The MIDI input callback passes right-hand notes and pedals straight to the output (no JavaScript
//!   in the path) and forwards every message to the window for chord recognition.
//! - On disconnect or exit: all notes off and Local Control back on, so the keyboard plays normally.
//! - A lost device is noticed (failed sends, or the port leaving Windows' list) and reported to the
//!   window as "midi-health", which reconnects when it is back; everything is logged (applog.rs).
//! - Either port may be absent: with the built-in sound there is no MIDI output (the window plays the
//!   right hand into its own synthesizer), and with no keyboard there is no input.


mod alive;
mod applog;
mod audio_capture;
mod builtin_sound;
mod connection;
mod controller;
mod files;
mod loops;
mod piano;
mod piano_setting;
mod plugins;
mod ports;
mod recordings;
mod recovery;
mod remote;
mod roland;
mod scheduler;
mod stage_window;
mod thru;

use connection::Connection;
use midir::{MidiInputConnection, MidiOutputConnection};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{Manager, RunEvent};
use thru::Thru;

#[derive(Default)]
pub(crate) struct AppState {
    pub(crate) conn: Mutex<Option<Connection>>,
    pub(crate) next_id: std::sync::atomic::AtomicU64,
    /// An optional second input for footswitches and pads. Its messages only run app controls: they
    /// never reach the engine or the sound, so it is kept apart from the keyboard (and its reconnects).
    pub(crate) controller: Mutex<Option<MidiInputConnection<()>>>,
    /// The controller's own output, when it has one: lights for the learned buttons.
    pub(crate) controller_out: Mutex<Option<MidiOutputConnection>>,
    /// The phone remote's web server, while it is on.
    pub(crate) remote: Mutex<Option<remote::Server>>,
    /// The plugin host program, while plugin instruments are in use.
    pub(crate) plugin_host: Mutex<Option<plugins::HostProc>>,
    pub(crate) thru: Arc<RwLock<Thru>>,
    /// Keyboards (output names) that have answered Roland alive checks; see `alive.rs`.
    pub(crate) answering: Arc<Mutex<std::collections::HashSet<String>>>,
    /** Set to stop a SoundFont download (the part already fetched is kept, to continue later). */
    pub(crate) cancel_download: std::sync::atomic::AtomicBool,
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
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                applog::init(dir);
            }
            applog::info(&format!("EkidongoMIDI {} started", app.package_info().version));
            let recovery = std::env::args().find_map(|a| a.strip_prefix("--midi-recovery=").map(String::from));
            if let Some(code) = &recovery {
                applog::info(&format!("opened by the recovery script (result {code})"));
            }
            let _ = recovery::RECOVERY_RESULT.set(recovery);
            let handle = app.handle().clone();
            std::thread::Builder::new().name("midi-watch".into()).spawn(move || ports::watch_ports(handle))?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            connection::clock_now,
            ports::list_ports,
            connection::connect,
            controller::connect_controller,
            controller::controller_send,
            loops::import_loop_audio,
            plugins::plugin_host_start,
            plugins::plugin_host_send,
            plugins::plugin_host_events,
            plugins::plugin_host_stop,
            plugins::plugin_files,
            loops::read_loop_audio,
            remote::start_remote,
            remote::stop_remote,
            remote::remote_state,
            piano::piano_get,
            piano::piano_set,
            connection::disconnect,
            connection::connected_output,
            connection::schedule,
            connection::set_thru,
            connection::panic,
            applog::log_event,
            applog::open_log_folder,
            recovery::restart_midi_service,
            recovery::recovery_result,
            files::write_setup_file,
            files::read_setup_file,
            files::list_user_styles,
            files::save_user_style,
            files::delete_user_style,
            files::read_midi_file,
            files::list_style_files,
            files::read_sheet_file,
            recordings::list_recordings,
            recordings::save_recording,
            recordings::read_recording,
            recordings::delete_recording,
            recordings::write_export_file,
            recordings::copy_take_audio,
            audio_capture::audio_inputs,
            audio_capture::start_audio_capture,
            audio_capture::stop_audio_capture,
            stage_window::open_stage_window,
            builtin_sound::builtin_soundfont_status,
            builtin_sound::cancel_soundfont_download,
            builtin_sound::download_builtin_soundfont,
            builtin_sound::read_soundfont,
            builtin_sound::default_audio_output,
            builtin_sound::open_sound_settings
        ])
        .build(tauri::generate_context!())
        .expect("error while building EkidongoMIDI");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            applog::info("EkidongoMIDI closing");
            // Restore the keyboard (all notes off, Local Control on) before the process ends.
            if let Ok(mut guard) = handle.state::<AppState>().conn.lock() {
                *guard = None;
            }
        }
    });
}
