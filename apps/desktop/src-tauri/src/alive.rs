//! "Are you still there?" for Roland keyboards. Every couple of seconds the app asks the keyboard
//! for its alive-check value (a Roland SysEx read that always answers 0), the way Roland's own
//! Piano App does. A keyboard that stops answering has stopped hearing the app, even when sending
//! still "works" (Windows' MIDI service can swallow messages after a USB dropout), so the app
//! reconnects. A keyboard that never answers (not a Roland piano) is simply not asked again.
//!
//! Message layout: F0 41 10 00 00 00 28, 11 (read) or 12 (data), the address 01 00 08 01, the size or
//! value, the Roland checksum, F7.

use crate::scheduler::{self, Msg};
use crate::{applog, connection};
use std::collections::HashSet;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::AppHandle;

/// Ask this often.
const INTERVAL: Duration = Duration::from_secs(2);
/// No answer for this long, from a keyboard that answers: it has stopped hearing the app.
const LOST_AFTER_MS: f64 = 8000.0;
/// Unanswered requests after which a keyboard that has never answered is left alone.
const GIVE_UP_AFTER: u32 = 3;

const HEADER: [u8; 7] = [0xF0, 0x41, 0x10, 0x00, 0x00, 0x00, 0x28];
const ADDRESS: [u8; 4] = [0x01, 0x00, 0x08, 0x01];

/// The Roland checksum: the bytes after the command, summed, then what makes the total a multiple of 128.
fn checksum(bytes: &[u8]) -> u8 {
    let sum: u32 = bytes.iter().map(|&b| u32::from(b)).sum();
    ((128 - sum % 128) % 128) as u8
}

/// RQ1 for one byte at the alive-check address.
pub(crate) fn request() -> Vec<u8> {
    let body = [ADDRESS.as_slice(), &[0, 0, 0, 1]].concat();
    [HEADER.as_slice(), &[0x11], &body, &[checksum(&body), 0xF7]].concat()
}

/// Whether this message is the keyboard's answer (any device ID).
pub(crate) fn is_answer(msg: &[u8]) -> bool {
    msg.len() >= 14 && msg[..2] == HEADER[..2] && msg[3..7] == HEADER[3..] && msg[7] == 0x12 && msg[8..12] == ADDRESS
}

#[derive(Debug, PartialEq)]
pub(crate) enum Step {
    /// Ask again.
    Ask,
    /// The keyboard has stopped answering.
    Lost,
    /// It never answered: stop asking.
    GiveUp,
}

/// When the keyboard last answered, and what to do next. No clock or MIDI here, so it is tested directly.
pub(crate) struct Watch {
    /// Last answer (or, for a keyboard known to answer, when watching began).
    last: Option<f64>,
    unanswered: u32,
}

impl Watch {
    /// `answers`: this keyboard has answered before (an earlier connection), so silence counts at once.
    pub(crate) fn new(now: f64, answers: bool) -> Self {
        Watch { last: answers.then_some(now), unanswered: 0 }
    }

    pub(crate) fn answered(&mut self, now: f64) {
        self.last = Some(now);
        self.unanswered = 0;
    }

    pub(crate) fn step(&mut self, now: f64) -> Step {
        match self.last {
            Some(t) if now - t >= LOST_AFTER_MS => Step::Lost,
            Some(_) => Step::Ask,
            None if self.unanswered >= GIVE_UP_AFTER => Step::GiveUp,
            None => {
                self.unanswered += 1;
                Step::Ask
            }
        }
    }
}

/// The alive check of one connection. Dropping it stops the asking thread.
pub(crate) struct Alive {
    watch: Arc<Mutex<Watch>>,
    /// Keyboards that have answered (by output name), shared by all connections.
    answering: Arc<Mutex<HashSet<String>>>,
    name: String,
    _stop: mpsc::Sender<()>,
}

impl Alive {
    /// Start asking the keyboard behind `tx` (the output named `name`); a silence is reported as lost.
    pub(crate) fn start(app: AppHandle, tx: mpsc::Sender<Msg>, name: String, answering: Arc<Mutex<HashSet<String>>>, id: u64) -> Self {
        let known = answering.lock().map(|s| s.contains(&name)).unwrap_or(false);
        let watch = Arc::new(Mutex::new(Watch::new(scheduler::now_ms(), known)));
        let (stop, stopped) = mpsc::channel::<()>();
        let w = watch.clone();
        let _ = std::thread::Builder::new().name("keyboard-alive".into()).spawn(move || loop {
            let step = w.lock().map(|mut w| w.step(scheduler::now_ms())).unwrap_or(Step::GiveUp);
            match step {
                Step::Ask => {
                    if tx.send(Msg::Now(request())).is_err() {
                        return;
                    }
                }
                Step::Lost => return connection::report(&app, "lost", "the keyboard stopped answering".into(), id),
                Step::GiveUp => return,
            }
            if !matches!(stopped.recv_timeout(INTERVAL), Err(mpsc::RecvTimeoutError::Timeout)) {
                return; // the connection closed
            }
        });
        Alive { watch, answering, name, _stop: stop }
    }

    /// Look at a message from the keyboard: true if it was the answer (then nothing else needs it).
    pub(crate) fn on_input(&self, msg: &[u8]) -> bool {
        if !is_answer(msg) {
            return false;
        }
        if let Ok(mut w) = self.watch.lock() {
            if w.last.is_none() {
                applog::info(&format!("\"{}\" answers alive checks", self.name));
            }
            w.answered(scheduler::now_ms());
        }
        if let Ok(mut s) = self.answering.lock() {
            s.insert(self.name.clone());
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_is_rolands_read_of_the_alive_check() {
        // Sum of 01 00 08 01 00 00 00 01 is 0x0B, so the checksum is 0x75.
        assert_eq!(request(), vec![0xF0, 0x41, 0x10, 0x00, 0x00, 0x00, 0x28, 0x11, 0x01, 0x00, 0x08, 0x01, 0x00, 0x00, 0x00, 0x01, 0x75, 0xF7]);
    }

    #[test]
    fn only_the_alive_answer_is_recognised() {
        let answer = [0xF0, 0x41, 0x10, 0x00, 0x00, 0x00, 0x28, 0x12, 0x01, 0x00, 0x08, 0x01, 0x00, 0x76, 0xF7];
        assert!(is_answer(&answer));
        let mut other_address = answer;
        other_address[11] = 0x00;
        assert!(!is_answer(&other_address));
        assert!(!is_answer(&request())); // our own read, if it ever came back
        assert!(!is_answer(&[0x90, 60, 100]));
    }

    #[test]
    fn a_keyboard_that_answers_is_lost_after_a_silence() {
        let mut w = Watch::new(0.0, false);
        assert_eq!(w.step(0.0), Step::Ask);
        w.answered(500.0);
        assert_eq!(w.step(2000.0), Step::Ask);
        assert_eq!(w.step(8499.0), Step::Ask);
        assert_eq!(w.step(8500.0), Step::Lost);
    }

    #[test]
    fn a_keyboard_that_never_answers_is_left_alone() {
        let mut w = Watch::new(0.0, false);
        for i in 0..GIVE_UP_AFTER {
            assert_eq!(w.step(f64::from(i) * 2000.0), Step::Ask);
        }
        assert_eq!(w.step(60_000.0), Step::GiveUp);
    }

    #[test]
    fn a_keyboard_known_to_answer_must_answer_a_new_connection_too() {
        let mut w = Watch::new(1000.0, true);
        assert_eq!(w.step(1000.0), Step::Ask);
        assert_eq!(w.step(9000.0), Step::Lost);
    }
}
