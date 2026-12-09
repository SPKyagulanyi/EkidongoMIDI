//! The piano's own settings, through Roland's SysEx (see `roland.rs`): Ambience, Brilliance and Key
//! Touch. A read sends RQ1 and waits briefly for the piano's DT1; a piano that does not answer (not a
//! Roland, or an older one) gives None, and the window hides these controls.

use crate::roland::{self, Address};
use crate::scheduler::Msg;
use crate::AppState;
use serde::Deserialize;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

/// How long a read waits for the piano.
const ANSWER_WAIT: Duration = Duration::from_millis(500);
/// "An app is connected" (Roland's Piano App sends it on connecting). Until it arrives the FP-30X
/// answers reads but ignores writes. It is never turned off again.
const CONNECTION: Address = [0x01, 0x00, 0x03, 0x06];

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Setting {
    /// The piano's room sound, 0 (off) up to the model's maximum (10 on the FP-30X).
    Ambience,
    /// Tone colour: 64 is neutral, above is brighter, below is mellower.
    Brilliance,
    /// 0 = fixed (every key at one loudness), else how hard the keys must be played.
    KeyTouch,
}

impl Setting {
    fn address(self) -> Address {
        match self {
            Setting::Ambience => [0x01, 0x00, 0x02, 0x1A],
            Setting::Brilliance => [0x01, 0x00, 0x02, 0x1C],
            Setting::KeyTouch => [0x01, 0x00, 0x02, 0x1D],
        }
    }
}

/// Reads waiting for the piano's answer, by address.
#[derive(Default)]
pub(crate) struct Answers {
    waiting: Mutex<Vec<(Address, mpsc::Sender<u8>)>>,
}

impl Answers {
    /// Look at a message from the keyboard: true if it answered a read (then nothing else needs it).
    pub(crate) fn on_input(&self, msg: &[u8]) -> bool {
        let Some((address, data)) = roland::answer(msg) else { return false };
        let Ok(mut waiting) = self.waiting.lock() else { return false };
        let Some(i) = waiting.iter().position(|(a, _)| *a == address) else { return false };
        let (_, tx) = waiting.swap_remove(i);
        if let Some(&v) = data.first() {
            let _ = tx.send(v);
        }
        true
    }

    fn expect(&self, address: Address) -> mpsc::Receiver<u8> {
        let (tx, rx) = mpsc::channel();
        if let Ok(mut w) = self.waiting.lock() {
            w.retain(|(a, _)| *a != address); // an older read that never got its answer
            w.push((address, tx));
        }
        rx
    }
}

/// The piano's output and its answers, while connected with a keyboard input and a MIDI output.
fn link(state: &AppState) -> Result<(mpsc::Sender<Msg>, std::sync::Arc<Answers>), String> {
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("not connected")?;
    conn.piano().ok_or_else(|| "the keyboard is not connected both ways".into())
}

/// One of the piano's settings, or None when the piano does not answer.
#[tauri::command]
pub async fn piano_get(state: State<'_, AppState>, setting: Setting) -> Result<Option<u8>, String> {
    let (tx, answers) = link(&state)?;
    let address = setting.address();
    let rx = answers.expect(address);
    tx.send(Msg::Now(roland::read(address, 1))).map_err(|e| e.to_string())?;
    Ok(rx.recv_timeout(ANSWER_WAIT).ok())
}

#[tauri::command]
pub fn piano_set(state: State<'_, AppState>, setting: Setting, value: u8) -> Result<(), String> {
    let (tx, _) = link(&state)?;
    for msg in [roland::write(CONNECTION, &[1]), roland::write(setting.address(), &[value.min(127)])] {
        tx.send(Msg::Now(msg)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_reaches_the_read_waiting_for_it_and_only_that_one() {
        let answers = Answers::default();
        let ambience = answers.expect(Setting::Ambience.address());
        let touch = answers.expect(Setting::KeyTouch.address());
        assert!(answers.on_input(&roland::write(Setting::Ambience.address(), &[4])));
        assert_eq!(ambience.try_recv(), Ok(4));
        assert!(touch.try_recv().is_err());
        // Nobody waits for ambience any more, and a note is never an answer.
        assert!(!answers.on_input(&roland::write(Setting::Ambience.address(), &[5])));
        assert!(!answers.on_input(&[0x90, 60, 100]));
    }
}
