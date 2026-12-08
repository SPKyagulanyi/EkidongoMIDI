//! What the app and the plugin host say to each other (one JSON object per line), and the timing
//! sums: which sample of an audio block an event lands on, and the two processes' clocks.

use serde::Deserialize;

/// A command from the app (stdin).
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "cmd", rename_all = "lowercase")]
pub enum Command {
    /// List the instruments in these .clap files.
    Scan { paths: Vec<String> },
    /// Make instance `id` of plugin `plugin` (its CLAP id) from the file `path`.
    Load { id: u32, path: String, plugin: String },
    Unload { id: u32 },
    /// Events: [instance, time on the app's clock (ms), status, data1, data2]; `now` is the app's clock when sent.
    Ev { now: f64, ev: Vec<(u32, f64, u8, u8, u8)> },
    /// Show or close an instance's own window.
    Gui { id: u32, show: bool, title: Option<String> },
    /// Ask for an instance's state (the sound chosen in its window), answered as "state".
    Save { id: u32 },
    Restore { id: u32, data: String },
    /// All notes off in every instance.
    Panic,
    /// The loudest sample since the last meter, and how many events came late, answered as "meter".
    Meter,
}

pub fn parse(line: &str) -> Result<Command, String> {
    serde_json::from_str(line).map_err(|e| e.to_string())
}

/// The app's clock against ours. Each message took zero or more ms to arrive, so the smallest
/// (our time - its time) seen is the closest to the truth.
#[derive(Default)]
pub struct ClockSync {
    offset: Option<f64>,
}

impl ClockSync {
    pub fn note(&mut self, ours: f64, theirs: f64) {
        let d = ours - theirs;
        self.offset = Some(self.offset.map_or(d, |o| o.min(d)));
    }

    /// Their time `t` on our clock.
    pub fn ours(&self, t: f64) -> f64 {
        t + self.offset.unwrap_or(0.0)
    }
}

/// Where in an audio block of `frames` frames an event due at `t` (ms) lands, when the block's
/// first frame is heard at `heard` (ms): Some(frame) inside the block (0 if late), None after it.
pub fn frame_in_block(t: f64, heard: f64, sample_rate: f64, frames: u32) -> Option<u32> {
    let f = ((t - heard) * sample_rate / 1000.0).floor();
    if f >= frames as f64 {
        None
    } else {
        Some(f.max(0.0) as u32)
    }
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let mut acc = 0u32;
    let mut bits = 0;
    for c in text.bytes().filter(|&c| c != b'=') {
        let v = B64.iter().position(|&b| b == c).ok_or("not base64")? as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Ok(out)
}

/// A reply line (stdout).
pub fn reply(value: serde_json::Value) -> String {
    let mut s = value.to_string();
    s.push('\n');
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_commands() {
        assert_eq!(parse(r#"{"cmd":"unload","id":3}"#).unwrap(), Command::Unload { id: 3 });
        assert_eq!(
            parse(r#"{"cmd":"ev","now":10.5,"ev":[[1,50.0,144,60,100]]}"#).unwrap(),
            Command::Ev { now: 10.5, ev: vec![(1, 50.0, 144, 60, 100)] }
        );
        assert_eq!(parse(r#"{"cmd":"panic"}"#).unwrap(), Command::Panic);
        assert!(parse(r#"{"cmd":"format-disk"}"#).is_err());
    }

    #[test]
    fn keeps_the_smallest_clock_difference() {
        let mut c = ClockSync::default();
        c.note(1005.0, 100.0); // took 5 ms to arrive
        c.note(1101.0, 200.0); // took 1 ms
        c.note(1210.0, 300.0);
        assert_eq!(c.ours(400.0), 1301.0);
    }

    #[test]
    fn places_events_on_their_frame() {
        // Block heard from 1000 ms, 480 frames at 48 kHz = 10 ms.
        assert_eq!(frame_in_block(1000.0, 1000.0, 48000.0, 480), Some(0));
        assert_eq!(frame_in_block(1005.0, 1000.0, 48000.0, 480), Some(240));
        assert_eq!(frame_in_block(990.0, 1000.0, 48000.0, 480), Some(0)); // late: at once
        assert_eq!(frame_in_block(1010.0, 1000.0, 48000.0, 480), None); // the next block's
    }

    #[test]
    fn base64_round_trips() {
        for s in [&b""[..], b"a", b"ab", b"abc", b"abcd", &[0, 255, 128, 7, 9]] {
            assert_eq!(base64_decode(&base64_encode(s)).unwrap(), s);
        }
        assert_eq!(base64_encode(b"Man"), "TWFu");
        assert_eq!(base64_encode(b"Ma"), "TWE=");
    }
}
