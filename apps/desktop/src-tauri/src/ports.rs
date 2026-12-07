//! MIDI ports: Windows' device lists, and a watcher that notices the connected devices leaving
//! the list and coming back, and new devices being plugged in.

use crate::connection::report;
use crate::AppState;
use midir::{MidiInput, MidiOutput};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone, Default, PartialEq, Debug)]
pub struct Ports {
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
}

fn ports() -> Result<Ports, String> {
    let mi = MidiInput::new("EkidongoMIDI probe").map_err(|e| e.to_string())?;
    let mo = MidiOutput::new("EkidongoMIDI probe").map_err(|e| e.to_string())?;
    let inputs = mi.ports().iter().filter_map(|p| mi.port_name(p).ok()).collect();
    let outputs = mo.ports().iter().filter_map(|p| mo.port_name(p).ok()).collect();
    Ok(Ports { inputs, outputs })
}

#[tauri::command]
pub async fn list_ports() -> Result<Ports, String> {
    ports()
}

/// Every second, check that the connected keyboard and sound are still in Windows' list. Reports
/// "lost" when one leaves and "back" when both are there again (the window then reconnects).
/// Names in `now` that were not in `before`.
fn added(before: &[String], now: &[String]) -> Vec<String> {
    now.iter().filter(|n| !before.contains(n)).cloned().collect()
}

/// What was plugged in since the last look (empty lists: nothing new).
fn plugged_in(before: &Ports, now: &Ports) -> Ports {
    Ports { inputs: added(&before.inputs, &now.inputs), outputs: added(&before.outputs, &now.outputs) }
}

pub(crate) fn watch_ports(app: AppHandle) {
    let mut lost_on: Option<u64> = None;
    let mut known: Option<Ports> = None;
    loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        // New devices: the window offers to switch to a newly plugged-in keyboard.
        let Ok(list) = ports() else { continue };
        if let Some(before) = &known {
            let new = plugged_in(before, &list);
            if !new.inputs.is_empty() || !new.outputs.is_empty() {
                let _ = app.emit("midi-ports-added", new);
            }
        }
        known = Some(list.clone());
        let wanted = {
            let state = app.state::<AppState>();
            let Ok(guard) = state.conn.lock() else { continue };
            guard.as_ref().map(|c| (c.id, c.input_name.clone(), (!c.output_name.is_empty()).then(|| c.output_name.clone())))
        };
        let Some((id, input, output)) = wanted else {
            lost_on = None;
            continue;
        };
        if input.is_none() && output.is_none() {
            continue;
        }
        let missing: Vec<&String> = input.iter().filter(|n| !list.inputs.contains(n))
            .chain(output.iter().filter(|n| !list.outputs.contains(n)))
            .collect();
        match (missing.is_empty(), lost_on == Some(id)) {
            (false, false) => {
                lost_on = Some(id);
                let names: Vec<&str> = missing.iter().map(|s| s.as_str()).collect();
                report(&app, "lost", format!("no longer in Windows' device list: {}", names.join(", ")), id);
            }
            (true, true) => {
                lost_on = None;
                report(&app, "back", "in Windows' device list again".into(), id);
            }
            _ => {}
        }
    }
}

pub(crate) fn find_input(name: &str) -> Result<(MidiInput, midir::MidiInputPort), String> {
    let mi = MidiInput::new("EkidongoMIDI").map_err(|e| e.to_string())?;
    let port = mi
        .ports()
        .into_iter()
        .find(|p| mi.port_name(p).map(|n| n == name).unwrap_or(false))
        .ok_or_else(|| format!("MIDI input \"{name}\" not found"))?;
    Ok((mi, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(i: &[&str], o: &[&str]) -> Ports {
        Ports { inputs: i.iter().map(|s| s.to_string()).collect(), outputs: o.iter().map(|s| s.to_string()).collect() }
    }

    #[test]
    fn only_newly_plugged_in_devices_are_reported() {
        let before = p(&["Roland Digital Piano"], &["Roland Digital Piano", "Microsoft GS Wavetable Synth"]);
        assert_eq!(plugged_in(&before, &before), Ports::default());
        let now = p(&["Roland Digital Piano", "Yamaha PSR"], &["Roland Digital Piano", "Microsoft GS Wavetable Synth", "Yamaha PSR"]);
        assert_eq!(plugged_in(&before, &now), p(&["Yamaha PSR"], &["Yamaha PSR"]));
        // Unplugging is not "plugged in".
        assert_eq!(plugged_in(&now, &before), Ports::default());
    }
}
