//! Roland's own SysEx for its digital pianos (address map model 00 00 00 28, as Roland's Piano App
//! uses): read a value (RQ1), write one (DT1), and recognise the piano's answers.
//!
//! Layout: F0 41 <device 10> 00 00 00 28 <11 RQ1 | 12 DT1> <address, 4 bytes> <size (4 bytes) or
//! data> <checksum> F7. The checksum makes address + size/data add up to a multiple of 128.

const MODEL: [u8; 4] = [0x00, 0x00, 0x00, 0x28];
const RQ1: u8 = 0x11;
const DT1: u8 = 0x12;

pub(crate) type Address = [u8; 4];

fn checksum(bytes: &[u8]) -> u8 {
    let sum: u32 = bytes.iter().map(|&b| u32::from(b)).sum();
    ((128 - sum % 128) % 128) as u8
}

fn message(command: u8, address: Address, body: &[u8]) -> Vec<u8> {
    let payload = [address.as_slice(), body].concat();
    [&[0xF0, 0x41, 0x10], MODEL.as_slice(), &[command], &payload, &[checksum(&payload), 0xF7]].concat()
}

/// Ask for `size` bytes at `address`.
pub(crate) fn read(address: Address, size: u8) -> Vec<u8> {
    message(RQ1, address, &[0, 0, 0, size])
}

/// Set the bytes at `address`.
pub(crate) fn write(address: Address, data: &[u8]) -> Vec<u8> {
    message(DT1, address, data)
}

/// The piano's answer (a DT1 with a good checksum): its address and data.
pub(crate) fn answer(msg: &[u8]) -> Option<(Address, &[u8])> {
    let n = msg.len();
    if n < 15 || msg[0] != 0xF0 || msg[1] != 0x41 || msg[3..7] != MODEL || msg[7] != DT1 || msg[n - 1] != 0xF7 {
        return None;
    }
    let payload = &msg[8..n - 2];
    if checksum(payload) != msg[n - 2] {
        return None;
    }
    Some(([payload[0], payload[1], payload[2], payload[3]], &payload[4..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_rolands_read_and_write() {
        // The alive-check read: 01 00 08 01, size 1; sum 0x0B, checksum 0x75.
        assert_eq!(read([1, 0, 8, 1], 1), vec![0xF0, 0x41, 0x10, 0, 0, 0, 0x28, 0x11, 1, 0, 8, 1, 0, 0, 0, 1, 0x75, 0xF7]);
        // Ambience 5: 01 00 02 1A 05; sum 0x22, checksum 0x5E.
        assert_eq!(write([1, 0, 2, 0x1A], &[5]), vec![0xF0, 0x41, 0x10, 0, 0, 0, 0x28, 0x12, 1, 0, 2, 0x1A, 5, 0x5E, 0xF7]);
    }

    #[test]
    fn reads_answers_and_refuses_bad_ones() {
        let ok = write([1, 0, 2, 0x1C], &[66]);
        assert_eq!(answer(&ok), Some(([1, 0, 2, 0x1C], [66u8].as_slice())));
        let mut bad = ok.clone();
        bad[12] = 67; // data changed, checksum not
        assert_eq!(answer(&bad), None);
        assert_eq!(answer(&read([1, 0, 2, 0x1C], 1)), None); // a request, not an answer
        assert_eq!(answer(&[0x90, 60, 100]), None);
    }
}
