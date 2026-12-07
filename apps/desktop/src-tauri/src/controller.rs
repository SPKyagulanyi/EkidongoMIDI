//! The optional pedals / controller input: its messages only run app controls.

use crate::ports::find_input;
use crate::scheduler;
use crate::thru::MidiIn;
use crate::AppState;
use tauri::{AppHandle, Emitter, State};

/// Open (or with None, close) the pedals / controller input. Its messages arrive as "control-in".
#[tauri::command]
pub fn connect_controller(app: AppHandle, state: State<'_, AppState>, input: Option<String>) -> Result<(), String> {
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
