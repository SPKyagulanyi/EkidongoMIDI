//! The PIN gate: wrong PINs are counted per phone (per IP address) and forgotten only with time.
//!
//! A right PIN does not wipe the count. The connected phone sends the right PIN several times a
//! second, so if it did, someone guessing from another device (or a web page on the same phone)
//! could keep guessing just under the limit forever. With `MAX_FAILS` per `WINDOW`, guessing a
//! 4-digit PIN from one address takes days. A locked-out address does not block the other phones.

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::time::{Duration, Instant};

/// Wrong PINs allowed from one address within `WINDOW`; more and that address is refused.
pub(crate) const MAX_FAILS: usize = 5;
/// How long a wrong PIN counts against its address.
pub(crate) const WINDOW: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub(crate) struct Gate {
    /// When each address last gave a wrong PIN (oldest first, at most `MAX_FAILS`).
    fails: HashMap<IpAddr, VecDeque<Instant>>,
}

impl Gate {
    /// Whether this PIN from this address opens the gate now (None: refused for a while).
    pub(crate) fn check(&mut self, from: IpAddr, given: Option<&str>, pin: &str, now: Instant) -> Option<bool> {
        self.fails.retain(|_, times| {
            while times.front().is_some_and(|&t| now.duration_since(t) >= WINDOW) {
                times.pop_front();
            }
            !times.is_empty()
        });
        if self.fails.get(&from).is_some_and(|t| t.len() >= MAX_FAILS) {
            return None;
        }
        // Compare without stopping at the first different digit.
        let ok = given.is_some_and(|g| g.len() == pin.len() && g.bytes().zip(pin.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0);
        if !ok {
            self.fails.entry(from).or_default().push_back(now);
        }
        Some(ok)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PHONE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 168, 1, 20));
    const OTHER: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 168, 1, 66));

    #[test]
    fn too_many_wrong_pins_lock_out_that_address_until_they_age_out() {
        let mut g = Gate::default();
        let now = Instant::now();
        for _ in 0..MAX_FAILS {
            assert_eq!(g.check(OTHER, Some("0000"), "1234", now), Some(false));
        }
        assert_eq!(g.check(OTHER, Some("1234"), "1234", now), None);
        assert_eq!(g.check(OTHER, Some("1234"), "1234", now + WINDOW - Duration::from_secs(1)), None);
        assert_eq!(g.check(OTHER, Some("1234"), "1234", now + WINDOW), Some(true));
    }

    #[test]
    fn the_connected_phone_neither_clears_nor_shares_a_guessers_count() {
        let mut g = Gate::default();
        let mut now = Instant::now();
        // The guesser stays one under the limit between each of the phone's polls.
        for _ in 0..MAX_FAILS - 1 {
            assert_eq!(g.check(OTHER, Some("0000"), "1234", now), Some(false));
        }
        for _ in 0..10 {
            now += Duration::from_millis(350);
            assert_eq!(g.check(PHONE, Some("1234"), "1234", now), Some(true));
        }
        assert_eq!(g.check(OTHER, Some("0001"), "1234", now), Some(false));
        assert_eq!(g.check(OTHER, Some("0002"), "1234", now), None);
        // ... and the phone keeps working while the guesser is locked out.
        assert_eq!(g.check(PHONE, Some("1234"), "1234", now), Some(true));
    }

    #[test]
    fn a_right_pin_does_not_clear_its_own_addresss_count_either() {
        let mut g = Gate::default();
        let now = Instant::now();
        for _ in 0..MAX_FAILS - 1 {
            g.check(PHONE, Some("0000"), "1234", now);
        }
        assert_eq!(g.check(PHONE, Some("1234"), "1234", now), Some(true));
        assert_eq!(g.check(PHONE, Some("0000"), "1234", now), Some(false));
        assert_eq!(g.check(PHONE, Some("1234"), "1234", now), None);
    }
}
