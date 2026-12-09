//! The piano's own settings (`piano_setting.rs`), through Roland's SysEx (see `roland.rs`). A read sends RQ1 and waits briefly for the piano's DT1; a piano that does not answer (not a
//! Roland, or an older one) gives None, and the window hides these controls. Once told an app is
//! connected, the piano also reports changes made on it (or by Roland's app): those reach the window
//! as "piano-setting" events.

pub use crate::piano_setting::Setting;
use crate::roland::{self, Address};
use crate::scheduler::Msg;
use crate::AppState;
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

/// What to do with a setting the piano reports by itself.
type Notify = Box<dyn Fn(Setting, u16) + Send + Sync>;

/// Reads waiting for the piano's answer, by address, and where the piano's own reports go.
pub(crate) struct Answers {
    waiting: Mutex<Vec<(Address, mpsc::Sender<Vec<u8>>)>>,
    notify: Notify,
    /// The greeting went out on this connection.
    greeted: AtomicBool,
}

impl Answers {
    pub(crate) fn new(notify: impl Fn(Setting, u16) + Send + Sync + 'static) -> Self {
        Answers { waiting: Mutex::new(Vec::new()), notify: Box::new(notify), greeted: AtomicBool::new(false) }
    }

    /// Look at a message from the keyboard: true if it is Roland data for the app (an answer to a
    /// read, or the piano reporting a change), which then never reaches the band.
    pub(crate) fn on_input(&self, msg: &[u8]) -> bool {
        let Some((address, data)) = roland::answer(msg) else { return false };
        let waiting = self.waiting.lock().ok().and_then(|mut w| {
            let i = w.iter().position(|(a, _)| *a == address)?;
            Some(w.swap_remove(i).1)
        });
        match (waiting, Setting::reported_at(address)) {
            (Some(tx), _) => drop(tx.send(data.to_vec())),
            (None, Some(setting)) => {
                if let Some(value) = setting.decode(data) {
                    (self.notify)(setting, value);
                }
            }
            (None, None) => {} // other Roland data (the piano reports more than we show)
        }
        true
    }

    fn expect(&self, address: Address) -> mpsc::Receiver<Vec<u8>> {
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
pub async fn piano_get(state: State<'_, AppState>, setting: Setting) -> Result<Option<u16>, String> {
    let (tx, answers) = link(&state)?;
    let address = setting.read_address();
    let rx = answers.expect(address);
    tx.send(Msg::Now(roland::read(address, setting.size()))).map_err(|e| e.to_string())?;
    Ok(rx.recv_timeout(ANSWER_WAIT).ok().and_then(|data| setting.decode(&data)))
}

#[tauri::command]
pub fn piano_set(state: State<'_, AppState>, setting: Setting, value: u16) -> Result<(), String> {
    let address = setting.write_address().ok_or("the piano only reports that setting")?;
    let (tx, _) = link(&state)?;
    tx.send(Msg::Now(roland::write(address, &setting.encode(value)))).map_err(|e| e.to_string())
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
        let ambience = answers.expect(Setting::Ambience.read_address());
        let touch = answers.expect(Setting::KeyTouch.read_address());
        assert!(answers.on_input(&roland::write(Setting::Ambience.read_address(), &[4])));
        assert_eq!(ambience.try_recv(), Ok(vec![4]));
        assert!(touch.try_recv().is_err());
        // Nobody waits for ambience now: the same message is the piano reporting a change.
        assert!(answers.on_input(&roland::write(Setting::Ambience.read_address(), &[5])));
        // A two-byte tempo report.
        assert!(answers.on_input(&roland::write(Setting::Tempo.read_address(), &[0, 96])));
        assert_eq!(*reported.lock().unwrap(), vec![(Setting::Ambience, 5), (Setting::Tempo, 96)]);
        // Other Roland data is kept from the band but reported to nobody; a note is never an answer.
        assert!(answers.on_input(&roland::write([1, 0, 1, 0x11], &[1])));
        assert_eq!(reported.lock().unwrap().len(), 2);
        assert!(!answers.on_input(&[0x90, 60, 100]));
    }
}
