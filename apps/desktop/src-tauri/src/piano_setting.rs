//! The piano settings the app reads and writes, with their Roland addresses (address map model
//! 00 00 00 28, as Roland's Piano App uses). Most are one byte at one address; the metronome is read
//! from its status but switched at another address, and the tempo is two bytes (value / 128, value %
//! 128), read and written at different addresses.

use crate::roland::Address;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Setting {
    /// The piano's room sound, 0 (off) up to the model's maximum (10 on the FP-30X).
    Ambience,
    /// Tone colour: 64 is neutral, above is brighter, below is mellower.
    Brilliance,
    /// 0 = fixed (every key at one loudness), else how hard the keys must be played.
    KeyTouch,
    /// The piano's volume, 0-100: its own sound and everything sent to it.
    MasterVolume,
    /// The piano's metronome: 0 off, 1 on.
    Metronome,
    /// The metronome's beat, as an index into the model's list.
    MetronomeBeat,
    /// The metronome's loudness.
    MetronomeVolume,
    /// The tempo of the piano's metronome (and its song player), in beats per minute.
    Tempo,
    /// Headphones plugged into the piano (1), which silences its speakers. Read only.
    Headphones,
}

const ALL: [Setting; 9] = [
    Setting::Ambience,
    Setting::Brilliance,
    Setting::KeyTouch,
    Setting::MasterVolume,
    Setting::Metronome,
    Setting::MetronomeBeat,
    Setting::MetronomeVolume,
    Setting::Tempo,
    Setting::Headphones,
];

impl Setting {
    /// Where the value is read, and where the piano reports changes.
    pub(crate) fn read_address(self) -> Address {
        match self {
            Setting::Ambience => [0x01, 0x00, 0x02, 0x1A],
            Setting::Brilliance => [0x01, 0x00, 0x02, 0x1C],
            Setting::KeyTouch => [0x01, 0x00, 0x02, 0x1D],
            Setting::MasterVolume => [0x01, 0x00, 0x02, 0x13],
            Setting::Metronome => [0x01, 0x00, 0x01, 0x0F],
            Setting::MetronomeBeat => [0x01, 0x00, 0x02, 0x1F],
            Setting::MetronomeVolume => [0x01, 0x00, 0x02, 0x21],
            Setting::Tempo => [0x01, 0x00, 0x01, 0x08],
            Setting::Headphones => [0x01, 0x00, 0x01, 0x10],
        }
    }

    /// Where a new value is written; None for what the app may only read.
    pub(crate) fn write_address(self) -> Option<Address> {
        match self {
            Setting::Metronome => Some([0x01, 0x00, 0x03, 0x1A]),
            Setting::Tempo => Some([0x01, 0x00, 0x03, 0x09]),
            Setting::Headphones => None,
            other => Some(other.read_address()),
        }
    }

    /// How many bytes the value takes.
    pub(crate) fn size(self) -> u8 {
        if self == Setting::Tempo { 2 } else { 1 }
    }

    /// The setting the piano reports at this address.
    pub(crate) fn reported_at(address: Address) -> Option<Setting> {
        ALL.into_iter().find(|s| s.read_address() == address)
    }

    pub(crate) fn encode(self, value: u16) -> Vec<u8> {
        if self.size() == 2 {
            vec![((value / 128) & 0x7F) as u8, (value % 128) as u8]
        } else {
            vec![value.min(127) as u8]
        }
    }

    /// The value in the piano's bytes, or None when there are too few.
    pub(crate) fn decode(self, data: &[u8]) -> Option<u16> {
        match (self.size(), data) {
            (2, [hi, lo, ..]) => Some(u16::from(*hi) * 128 + u16::from(*lo)),
            (1, [v, ..]) => Some(u16::from(*v)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tempo_is_two_seven_bit_bytes() {
        assert_eq!(Setting::Tempo.encode(128), vec![1, 0]);
        assert_eq!(Setting::Tempo.encode(96), vec![0, 96]);
        assert_eq!(Setting::Tempo.decode(&[1, 4]), Some(132));
        assert_eq!(Setting::Tempo.decode(&[1]), None);
        assert_eq!(Setting::Ambience.encode(300), vec![127]);
    }

    #[test]
    fn the_metronome_is_switched_at_one_address_and_read_at_another() {
        assert_eq!(Setting::Metronome.write_address(), Some([1, 0, 3, 0x1A]));
        assert_eq!(Setting::Headphones.write_address(), None);
        assert_eq!(Setting::reported_at([1, 0, 1, 0x10]), Some(Setting::Headphones));
        assert_eq!(Setting::reported_at([1, 0, 1, 0x0F]), Some(Setting::Metronome));
        assert_eq!(Setting::reported_at([1, 0, 3, 0x1A]), None);
        assert_eq!(Setting::reported_at([1, 0, 2, 0x1A]), Some(Setting::Ambience));
    }
}
