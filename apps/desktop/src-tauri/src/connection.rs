//! The keyboard connection: a MIDI output with its scheduler thread, the keyboard input, and the
//! commands that schedule, pass through and silence.

use crate::alive::Alive;
use crate::piano::{Answers, Setting};
use crate::ports::find_input;
use crate::scheduler::{self, Ev, Msg};
use crate::thru::{on_input, Duplicates, Thru};
use crate::{applog, AppState};
use midir::{MidiInputConnection, MidiOutput};
use serde::Serialize;
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;
use tauri::{AppHandle, Emitter, State};

/// A setting changed on the piano itself (or by Roland's app), for the window.
#[derive(Serialize, Clone)]
struct PianoReport {
    setting: Setting,
    value: u16,
}

/// A MIDI output and its scheduler thread.
pub(crate) struct Worker {
    tx: mpsc::Sender<Msg>,
    thread: JoinHandle<()>,
    /// Signalled when the thread has finished.
    done: mpsc::Receiver<()>,
}

impl Worker {
    /// Ask the thread to restore the keyboard and finish. Waits a moment, never forever: a call into a
    /// broken MIDI driver can hang, and that must not freeze the app (the thread is then left behind).
    fn close(self) {
        let _ = self.tx.send(Msg::Close);
        if self.done.recv_timeout(std::time::Duration::from_millis(1500)).is_ok() {
            let _ = self.thread.join();
        } else {
            applog::warn("MIDI output did not close in time; left it behind");
        }
    }
}

pub(crate) struct Connection {
    /// Counts connections, so the watcher can tell a new one from the old.
    pub(crate) id: u64,
    /// Asks a Roland keyboard "are you still there?"; dropped first, so it stops asking.
    alive: Option<Arc<Alive>>,
    /// The piano's answers to reads of its settings (`piano.rs`), with an input and an output.
    answers: Option<Arc<Answers>>,
    /// The MIDI output; None when sound is made in the window.
    out: Option<Worker>,
    input: Option<MidiInputConnection<()>>,
    pub(crate) input_name: Option<String>,
    pub(crate) output_name: String,
    /// With the built-in sound: the keyboard's own output, opened only to turn its local sound off
    /// (and back on when closed), so the player hears the computer alone. Never sent app events.
    keyboard: Option<Worker>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.alive = None;
        if let Some(input) = self.input.take() {
            input.close();
        }
        // Both outputs get Close first, so they restore the keyboard at the same time.
        if let Some(w) = &self.out {
            let _ = w.tx.send(Msg::Close);
        }
        if let Some(w) = self.keyboard.take() {
            w.close();
        }
        if let Some(w) = self.out.take() {
            w.close();
        }
        applog::info(&format!("disconnected (connection {})", self.id));
    }
}

/// What the window hears about the keyboard's connection.
#[derive(Serialize, Clone)]
struct Health {
    /// "lost" (unplugged, or sends failing) or "back" (the device is in Windows' list again).
    state: &'static str,
    reason: String,
    connection: u64,
}

pub(crate) fn report(app: &AppHandle, state: &'static str, reason: String, connection: u64) {
    if state == "lost" {
        applog::warn(&format!("connection {connection} lost: {reason}"));
    } else {
        applog::info(&format!("connection {connection} {state}: {reason}"));
    }
    let _ = app.emit("midi-health", Health { state, reason, connection });
}

#[tauri::command]
pub fn clock_now() -> f64 {
    scheduler::now_ms()
}

/// Local Control on every channel. A keyboard playing two sounds at once (the FP-30X sends its keys
/// on channels 1 and 6) keeps the second one sounding if only channel 1 is told.
fn local_control(tx: &mpsc::Sender<Msg>, on: bool) {
    for ch in 0..16u8 {
        let _ = tx.send(Msg::Now(vec![0xB0 | ch, 122, if on { 127 } else { 0 }]));
    }
}

/// Open a MIDI output with its own scheduler thread. `on_fail` hears the first failed send of a run.
fn open_output(name: &str, on_fail: impl Fn(String) + Send + 'static) -> Result<Worker, String> {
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
    let (done_tx, done) = mpsc::channel::<()>();
    let thread = std::thread::Builder::new()
        .name("midi-scheduler".into())
        .spawn(move || {
            scheduler::run(out, rx, on_fail);
            let _ = done_tx.send(());
        })
        .map_err(|e| e.to_string())?;
    Ok(Worker { tx, thread, done })
}

#[tauri::command]
pub async fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    input: Option<String>,
    output: Option<String>,
    silence: Option<String>,
) -> Result<u64, String> {
    let mut guard = state.conn.lock().map_err(|e| e.to_string())?;
    *guard = None; // closes any previous connection first
    let id = state.next_id.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    applog::info(&format!("connecting {id}: keyboard {input:?}, sound {output:?}"));
    let result = open_connection(&app, &state, id, input, output, silence);
    match result {
        Ok(conn) => {
            *guard = Some(conn);
            applog::info(&format!("connected {id}"));
            Ok(id)
        }
        Err(e) => {
            applog::warn(&format!("connect {id} failed: {e}"));
            Err(e)
        }
    }
}

fn open_connection(
    app: &AppHandle,
    state: &AppState,
    id: u64,
    input: Option<String>,
    output: Option<String>,
    silence: Option<String>,
) -> Result<Connection, String> {
    // Built-in sound with a keyboard that has its own sound: turn that off (Local Control off).
    let keyboard = match (&output, &silence) {
        (None, Some(name)) => {
            let w = open_output(name, |e| applog::warn(&format!("keyboard output send failed: {e}")))?;
            local_control(&w.tx, false);
            Some(w)
        }
        _ => None,
    };

    let out = match &output {
        Some(output) => {
            let app_fail = app.clone();
            let w = open_output(output, move |e| report(&app_fail, "lost", format!("sending to the sound failed: {e}"), id))?;
            // GM System On (unlocks the keyboard's drums and band sounds), then Local Control off:
            // the keys now sound through the app, so the right hand isn't doubled.
            let _ = w.tx.send(Msg::Now(vec![0xF0, 0x7E, 0x7F, 0x09, 0x01, 0xF7]));
            local_control(&w.tx, false);
            Some(w)
        }
        None => None,
    };
    let tx = out.as_ref().map(|w| w.tx.clone());
    // The alive check needs both directions: the question goes out, the answer comes back in.
    let alive = match (&tx, &input, &output) {
        (Some(tx), Some(_), Some(name)) => Some(Arc::new(Alive::start(app.clone(), tx.clone(), name.clone(), state.answering.clone(), id))),
        _ => None,
    };
    let answers = (tx.is_some() && input.is_some()).then(|| {
        let app = app.clone();
        Arc::new(Answers::new(move |setting, value| {
            let _ = app.emit("piano-setting", PianoReport { setting, value });
        }))
    });

    let input_conn = match &input {
        Some(input) => {
            let (mi, in_port) = find_input(input)?;
            let thru = state.thru.clone();
            let tx_in = tx.clone();
            let app_in = app.clone();
            let alive_in = alive.clone();
            let answers_in = answers.clone();
            let mut seen = Duplicates::default();
            Some(
                mi.connect(
                    &in_port,
                    "ekidongo-in",
                    move |_stamp, msg, _| {
                        if alive_in.as_ref().is_some_and(|a| a.on_input(msg)) || answers_in.as_ref().is_some_and(|a| a.on_input(msg)) {
                            return; // the keyboard answering "still here", or a read of its settings
                        }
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

    Ok(Connection { id, alive, answers, out, input: input_conn, input_name: input, output_name: output.unwrap_or_default(), keyboard })
}

impl Connection {
    /// The way to the piano's settings: its output and the answers coming back. None without both.
    pub(crate) fn piano(&self) -> Option<(mpsc::Sender<Msg>, Arc<Answers>)> {
        Some((self.out.as_ref()?.tx.clone(), self.answers.clone()?))
    }
}

#[tauri::command]
pub async fn disconnect(state: State<'_, AppState>) -> Result<(), String> {
    *state.conn.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
pub fn connected_output(state: State<'_, AppState>) -> Option<String> {
    state.conn.lock().ok()?.as_ref().map(|c| c.output_name.clone())
}

#[tauri::command]
pub fn schedule(state: State<'_, AppState>, events: Vec<Ev>) -> Result<(), String> {
    if events.is_empty() {
        return Ok(());
    }
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("not connected")?;
    match &conn.out {
        Some(w) => w.tx.send(Msg::Events(events)).map_err(|e| e.to_string()),
        None => Ok(()), // built-in sound: the window plays its own events
    }
}

#[tauri::command]
pub fn set_thru(state: State<'_, AppState>, thru: Thru) -> Result<(), String> {
    *state.thru.write().map_err(|e| e.to_string())? = thru;
    Ok(())
}

#[tauri::command]
pub fn panic(state: State<'_, AppState>) -> Result<(), String> {
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    if let Some(tx) = guard.as_ref().and_then(|c| c.out.as_ref()).map(|w| &w.tx) {
        tx.send(Msg::Panic).map_err(|e| e.to_string())?;
    }
    Ok(())
}
