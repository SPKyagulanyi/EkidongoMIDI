//! The piano's own settings, through Roland's SysEx (see `roland.rs`): Ambience, Brilliance and Key
//! Touch. A read sends RQ1 and waits briefly for the piano's DT1; a piano that does not answer (not a
//! Roland, or an older one) gives None, and the window hides these controls. Once told an app is
//! connected, the piano also reports changes made on it (or by Roland's app): those reach the window
//! as "piano-setting" events.

use crate::roland::{self, Address};
use crate::scheduler::Msg;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::mpsc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

/// How long a read waits for the piano.
const ANSWER_WAIT: Duration = Duration::from_millis(500);
/// "An app is connected" (Roland's Piano App sends it on connecting). Until it arrives the FP-30X
/// answers reads but ignores writes. It is never turned off again.
const CONNECTION: Address = [0x01, 0x00, 0x03, 0x06];
/// The app's screen, then on (1): Roland's app sends its home screen, Top (0), after connecting.
/// Only then does the piano report changes made on it.
const APPLICATION_MODE: Address = [0x01, 0x00, 0x03, 0x00];

/// What Roland's app sends on connecting, so the piano takes writes and reports its changes.
fn greeting() -> [Vec<u8>; 2] {
    [roland::write(CONNECTION, &[1]), roland::write(APPLICATION_MODE, &[0, 1])]
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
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

    fn at(address: Address) -> Option<Setting> {
        [Setting::Ambience, Setting::Brilliance, Setting::KeyTouch].into_iter().find(|s| s.address() == address)
    }
}

/// What to do with a setting the piano reports by itself.
type Notify = Box<dyn Fn(Setting, u8) + Send + Sync>;

/// Reads waiting for the piano's answer, by address, and where the piano's own reports go.
pub(crate) struct Answers {
    waiting: Mutex<Vec<(Address, mpsc::Sender<u8>)>>,
    notify: Notify,
    /// The greeting went out on this connection.
    greeted: AtomicBool,
}

impl Answers {
    pub(crate) fn new(notify: impl Fn(Setting, u8) + Send + Sync + 'static) -> Self {
        Answers { waiting: Mutex::new(Vec::new()), notify: Box::new(notify), greeted: AtomicBool::new(false) }
    }

    /// Look at a message from the keyboard: true if it is Roland data for the app (an answer to a
    /// read, or the piano reporting a change), which then never reaches the band.
    pub(crate) fn on_input(&self, msg: &[u8]) -> bool {
        let Some((address, data)) = roland::answer(msg) else { return false };
        let Some(&value) = data.first() else { return true };
        let waiting = self.waiting.lock().ok().and_then(|mut w| {
            let i = w.iter().position(|(a, _)| *a == address)?;
            Some(w.swap_remove(i).1)
        });
        match (waiting, Setting::at(address)) {
            (Some(tx), _) => drop(tx.send(value)),
            (None, Some(setting)) => (self.notify)(setting, value),
            (None, None) => {} // other Roland data (the piano reports more than we show)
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
/// The first use on a connection greets the piano.
fn link(state: &AppState) -> Result<(mpsc::Sender<Msg>, std::sync::Arc<Answers>), String> {
    let guard = state.conn.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("not connected")?;
    let (tx, answers) = conn.piano().ok_or("the keyboard is not connected both ways")?;
    if !answers.greeted.swap(true, Ordering::Relaxed) {
        for msg in greeting() {
            tx.send(Msg::Now(msg)).map_err(|e| e.to_string())?;
        }
    }
    Ok((tx, answers))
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
    tx.send(Msg::Now(roland::write(setting.address(), &[value.min(127)]))).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_greeting_is_what_rolands_app_sends() {
        let [connection, mode] = greeting();
        assert_eq!(connection, vec![0xF0, 0x41, 0x10, 0, 0, 0, 0x28, 0x12, 1, 0, 3, 6, 1, 0x75, 0xF7]);
        assert_eq!(mode, vec![0xF0, 0x41, 0x10, 0, 0, 0, 0x28, 0x12, 1, 0, 3, 0, 0, 1, 0x7B, 0xF7]);
    }

    #[test]
    fn an_answer_reaches_the_read_waiting_for_it_and_only_that_one() {
        let reported = std::sync::Arc::new(Mutex::new(Vec::new()));
        let r = reported.clone();
        let answers = Answers::new(move |s, v| r.lock().unwrap().push((s, v)));
        let ambience = answers.expect(Setting::Ambience.address());
        let touch = answers.expect(Setting::KeyTouch.address());
        assert!(answers.on_input(&roland::write(Setting::Ambience.address(), &[4])));
        assert_eq!(ambience.try_recv(), Ok(4));
        assert!(touch.try_recv().is_err());
        // Nobody waits for ambience now: the same message is the piano reporting a change.
        assert!(answers.on_input(&roland::write(Setting::Ambience.address(), &[5])));
        assert_eq!(*reported.lock().unwrap(), vec![(Setting::Ambience, 5)]);
        // Other Roland data is kept from the band but reported to nobody; a note is never an answer.
        assert!(answers.on_input(&roland::write([1, 0, 1, 0x10], &[1])));
        assert_eq!(reported.lock().unwrap().len(), 1);
        assert!(!answers.on_input(&[0x90, 60, 100]));
    }
}
