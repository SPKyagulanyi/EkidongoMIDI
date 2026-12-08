//! The optional pedals / controller device: its input only runs app controls, and its output (when
//! it has one) receives the lights for the learned buttons.

use crate::ports::find_input;
use crate::scheduler;
use crate::thru::MidiIn;
use crate::AppState;
use midir::MidiOutput;
use tauri::{AppHandle, Emitter, State};

/// The controller's output among `outputs`: the same name as its input, or the usual Windows
/// pairs ("MIDIIN2 (LPD8)" / "MIDIOUT2 (LPD8)", "Pad In" / "Pad Out").
fn matching_output(input: &str, outputs: &[String]) -> Option<String> {
    let candidates = [
        input.to_string(),
        input.replace("MIDIIN", "MIDIOUT"),
        input.replace(" IN", " OUT"),
        input.replace(" In", " Out"),
        input.replace("Input", "Output"),
    ];
    candidates.iter().find_map(|c| outputs.iter().find(|o| *o == c).cloned())
}

/// Open (or with None, close) the pedals / controller device. Its messages arrive as "control-in".
/// Returns the name of its output, opened for the lights, if it has one.
#[tauri::command]
pub fn connect_controller(app: AppHandle, state: State<'_, AppState>, input: Option<String>) -> Result<Option<String>, String> {
    let mut guard = state.controller.lock().map_err(|e| e.to_string())?;
    let mut out_guard = state.controller_out.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        old.close();
    }
    if let Some(old) = out_guard.take() {
        old.close();
    }
    let Some(input) = input else { return Ok(None) };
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
    // The output is a bonus: a footswitch without one still works.
    let mo = MidiOutput::new("EkidongoMIDI lights").map_err(|e| e.to_string())?;
    let ports = mo.ports();
    let names: Vec<String> = ports.iter().filter_map(|p| mo.port_name(p).ok()).collect();
    let Some(name) = matching_output(&input, &names) else { return Ok(None) };
    let Some(port) = ports.iter().find(|p| mo.port_name(p).is_ok_and(|n| n == name)) else { return Ok(None) };
    match mo.connect(port, "ekidongo-controller-lights") {
        Ok(out) => {
            *out_guard = Some(out);
            Ok(Some(name))
        }
        Err(e) => {
            crate::applog::info(&format!("controller lights: could not open \"{name}\": {e}"));
            Ok(None)
        }
    }
}

/// Send messages (light on/off) to the controller's output; nothing happens without one.
#[tauri::command]
pub fn controller_send(state: State<'_, AppState>, messages: Vec<Vec<u8>>) -> Result<(), String> {
    let mut guard = state.controller_out.lock().map_err(|e| e.to_string())?;
    let Some(out) = guard.as_mut() else { return Ok(()) };
    for m in messages.iter().filter(|m| m.first().is_some_and(|&s| (0x80..0xF0).contains(&s))) {
        out.send(m).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn finds_the_controllers_own_output() {
        let outs = list(&["Microsoft GS Wavetable Synth", "nanoKONTROL2", "MIDIOUT2 (LPD8)", "FS Pad Out"]);
        assert_eq!(matching_output("nanoKONTROL2", &outs).as_deref(), Some("nanoKONTROL2"));
        assert_eq!(matching_output("MIDIIN2 (LPD8)", &outs).as_deref(), Some("MIDIOUT2 (LPD8)"));
        assert_eq!(matching_output("FS Pad In", &outs).as_deref(), Some("FS Pad Out"));
        assert_eq!(matching_output("Footswitch", &outs), None);
    }
}
