//! A tiny zip writer (files stored without compression), enough for "export everything as CSV files in a zip".
//! Written here so the workspace needs no new package. Format: PKWARE APPNOTE 6.3, local headers, a central
//! directory and the end record; names are UTF-8 (flag bit 11).

fn crc_table() -> [u32; 256] {
    let mut t = [0u32; 256];
    for (i, slot) in t.iter_mut().enumerate() {
        let mut c = i as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
        *slot = c;
    }
    t
}

/// CRC-32 (the one zip uses).
pub fn crc32(data: &[u8]) -> u32 {
    let t = crc_table();
    let mut c = 0xFFFF_FFFFu32;
    for b in data {
        c = t[((c ^ *b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

/// DOS date and time for the headers.
fn dos_time(dt: chrono::DateTime<chrono::Utc>) -> (u16, u16) {
    use chrono::{Datelike, Timelike};
    let year = (dt.year().clamp(1980, 2107) - 1980) as u16;
    let date = (year << 9) | ((dt.month() as u16) << 5) | dt.day() as u16;
    let time = ((dt.hour() as u16) << 11) | ((dt.minute() as u16) << 5) | (dt.second() as u16 / 2);
    (time, date)
}

pub struct ZipWriter {
    out: Vec<u8>,
    central: Vec<u8>,
    count: u16,
    time: u16,
    date: u16,
}

impl ZipWriter {
    pub fn new(now: chrono::DateTime<chrono::Utc>) -> ZipWriter {
        let (time, date) = dos_time(now);
        ZipWriter {
            out: Vec::new(),
            central: Vec::new(),
            count: 0,
            time,
            date,
        }
    }

    /// Adds one file. Names use forward slashes.
    pub fn add(&mut self, name: &str, data: &[u8]) {
        let crc = crc32(data);
        let size = data.len() as u32;
        let offset = self.out.len() as u32;
        let n = name.as_bytes();
        let le16 = |v: u16| v.to_le_bytes();
        let le32 = |v: u32| v.to_le_bytes();
        // Local file header.
        self.out.extend_from_slice(&le32(0x0403_4b50));
        self.out.extend_from_slice(&le16(20)); // version needed
        self.out.extend_from_slice(&le16(1 << 11)); // UTF-8 names
        self.out.extend_from_slice(&le16(0)); // stored
        self.out.extend_from_slice(&le16(self.time));
        self.out.extend_from_slice(&le16(self.date));
        self.out.extend_from_slice(&le32(crc));
        self.out.extend_from_slice(&le32(size));
        self.out.extend_from_slice(&le32(size));
        self.out.extend_from_slice(&le16(n.len() as u16));
        self.out.extend_from_slice(&le16(0));
        self.out.extend_from_slice(n);
        self.out.extend_from_slice(data);
        // Central directory entry.
        self.central.extend_from_slice(&le32(0x0201_4b50));
        self.central.extend_from_slice(&le16(20)); // made by
        self.central.extend_from_slice(&le16(20)); // needed
        self.central.extend_from_slice(&le16(1 << 11));
        self.central.extend_from_slice(&le16(0));
        self.central.extend_from_slice(&le16(self.time));
        self.central.extend_from_slice(&le16(self.date));
        self.central.extend_from_slice(&le32(crc));
        self.central.extend_from_slice(&le32(size));
        self.central.extend_from_slice(&le32(size));
        self.central.extend_from_slice(&le16(n.len() as u16));
        self.central.extend_from_slice(&le16(0)); // extra
        self.central.extend_from_slice(&le16(0)); // comment
        self.central.extend_from_slice(&le16(0)); // disk
        self.central.extend_from_slice(&le16(0)); // internal attributes
        self.central.extend_from_slice(&le32(0)); // external attributes
        self.central.extend_from_slice(&le32(offset));
        self.central.extend_from_slice(n);
        self.count += 1;
    }

    /// The finished zip.
    pub fn finish(mut self) -> Vec<u8> {
        let cd_offset = self.out.len() as u32;
        let cd_size = self.central.len() as u32;
        self.out.extend_from_slice(&self.central);
        self.out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        self.out.extend_from_slice(&0u16.to_le_bytes());
        self.out.extend_from_slice(&0u16.to_le_bytes());
        self.out.extend_from_slice(&self.count.to_le_bytes());
        self.out.extend_from_slice(&self.count.to_le_bytes());
        self.out.extend_from_slice(&cd_size.to_le_bytes());
        self.out.extend_from_slice(&cd_offset.to_le_bytes());
        self.out.extend_from_slice(&0u16.to_le_bytes());
        self.out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn writes_a_zip() {
        let mut z = ZipWriter::new(chrono::Utc::now());
        z.add("a.csv", b"x,y\n1,2\n");
        z.add("folder/b.txt", "caf\u{e9}".as_bytes());
        let bytes = z.finish();
        assert_eq!(&bytes[0..4], b"PK\x03\x04");
        let end = &bytes[bytes.len() - 22..];
        assert_eq!(&end[0..4], b"PK\x05\x06");
        assert_eq!(u16::from_le_bytes([end[10], end[11]]), 2);
    }
}
