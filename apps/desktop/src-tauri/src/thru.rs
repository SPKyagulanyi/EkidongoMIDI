//! Keyboard input routing: the right hand and pedals go straight to the sound (no JavaScript in
//! the path), learned controls never sound, a keyboard's duplicate channel is dropped, and every
//! message is forwarded to the window for chord recognition.

use crate::scheduler::{self, Msg};
use serde::{Deserialize, Serialize};
use std::sync::{mpsc, RwLock};
use tauri::{AppHandle, Emitter};

/// A MIDI message for the window, stamped on the scheduler's clock.
#[derive(Serialize, Clone)]
pub(crate) struct MidiIn {
    pub(crate) t: f64,
    pub(crate) data: Vec<u8>,
}

/// Right-hand pass-through settings, pushed from the engine.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Thru {
    split_point: u8,
    split_enabled: bool,
    right_channel: u8,
    layer_channel: u8,
    layer_on: bool,
    /// Pedals, keys and program changes learned as app controls (12 words: notes, CCs, programs; bit
    /// n of the 384 is kind * 128 + number). They run actions and are never passed to the sound.
    #[serde(default)]
    consumed: [u32; 12],
}

impl Thru {
    fn is_consumed(&self, kind: usize, number: u8) -> bool {
        let bit = kind * 128 + usize::from(number & 0x7F);
        self.consumed[bit >> 5] & (1 << (bit & 31)) != 0
    }
}

impl Default for Thru {
    fn default() -> Self {
        Thru { split_point: 54, split_enabled: true, right_channel: 1, layer_channel: 2, layer_on: false, consumed: [0; 12] }
    }
}

/// Some keyboards send every key twice, on two channels at once (the Roland FP-30X sends channels 1
/// and 6). The copy would play each note twice and double the polyphony, so it is dropped: the same
/// note, on or off, from another channel within a few milliseconds. Nobody plays that on purpose.
pub(crate) struct Duplicates {
    /// Per note-on / note-off and key: when it was last seen, and on which channel.
    last: [(f64, u8); 256],
}

impl Default for Duplicates {
    fn default() -> Self {
        Duplicates { last: [(f64::NEG_INFINITY, 0); 256] }
    }
}

impl Duplicates {
    const WINDOW_MS: f64 = 5.0;

    pub(crate) fn is_copy(&mut self, msg: &[u8]) -> bool {
        let (Some(&status), Some(&note), Some(&vel)) = (msg.first(), msg.get(1), msg.get(2)) else { return false };
        let kind = status & 0xF0;
        if kind != 0x80 && kind != 0x90 {
            return false;
        }
        let on = kind == 0x90 && vel > 0;
        let slot = usize::from(on) * 128 + usize::from(note & 0x7F);
        let (t, ch) = (scheduler::now_ms(), status & 0x0F);
        let (last_t, last_ch) = self.last[slot];
        if ch != last_ch && t - last_t < Self::WINDOW_MS {
            return true;
        }
        self.last[slot] = (t, ch);
        false
    }
}

pub(crate) fn on_input(msg: &[u8], thru: &RwLock<Thru>, tx: Option<&mpsc::Sender<Msg>>, app: &AppHandle) {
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
    let control = match kind {
        0x80 | 0x90 => cfg.is_consumed(0, msg.get(1).copied().unwrap_or(0)),
        0xB0 => cfg.is_consumed(1, msg.get(1).copied().unwrap_or(0)),
        _ => false,
    };
    if control {
        // A learned pedal or key: the window runs its action; the sound never hears it.
    } else if (kind == 0x80 || kind == 0x90) && msg.len() >= 3 {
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

#[cfg(test)]
mod tests {
    use super::{Duplicates, Thru};

    #[test]
    fn learned_controls_are_found_by_kind_and_number() {
        let mut t = Thru::default();
        t.consumed[6] = 1 << 3; // CC 67: bit 128 + 67 = 195, word 6, bit 3
        assert!(t.is_consumed(1, 67));
        assert!(!t.is_consumed(0, 67)); // the note with the same number still plays
        assert!(!t.is_consumed(1, 64));
    }

    #[test]
    fn drops_the_same_key_sent_again_on_another_channel() {
        let mut d = Duplicates::default();
        assert!(!d.is_copy(&[0x90, 62, 82])); // channel 1
        assert!(d.is_copy(&[0x95, 62, 82])); // the FP-30X's copy on channel 6
        assert!(!d.is_copy(&[0x80, 62, 64])); // note-off on channel 1
        assert!(d.is_copy(&[0x85, 62, 64])); // and its copy
    }

    #[test]
    fn keeps_real_playing() {
        let mut d = Duplicates::default();
        assert!(!d.is_copy(&[0x90, 60, 90]));
        assert!(!d.is_copy(&[0x90, 64, 90])); // another key at the same moment (a chord)
        assert!(!d.is_copy(&[0x90, 60, 90])); // same channel again: a real repeat
        assert!(!d.is_copy(&[0xB0, 64, 127])); // pedals are never touched
        std::thread::sleep(std::time::Duration::from_millis(8));
        assert!(!d.is_copy(&[0x95, 60, 90])); // another channel, but later: a real note
    }
}
