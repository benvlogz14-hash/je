//! QR codes as SVG and PNG, drawn from the module grid of the `qrcode` crate (a small PNG writer is here, so no
//! image library is needed).

use hq_core::prelude::*;
use qrcode::{EcLevel, QrCode};

fn grid(text: &str) -> Result<(Vec<bool>, usize)> {
    let code = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M)
        .map_err(|_| invalid("That address is too long for a QR code."))?;
    let w = code.width();
    Ok((code.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect(), w))
}

/// A square SVG with a quiet border of four modules; `size` is the drawn width in pixels.
pub fn svg(text: &str, size: u32) -> Result<String> {
    let (bits, w) = grid(text)?;
    let total = w + 8;
    let mut path = String::new();
    for y in 0..w {
        let mut x = 0;
        while x < w {
            if bits[y * w + x] {
                let start = x;
                while x < w && bits[y * w + x] {
                    x += 1;
                }
                path.push_str(&format!("M{} {}h{}v1h-{}z", start + 4, y + 4, x - start, x - start));
            } else {
                x += 1;
            }
        }
    }
    Ok(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{size}\" height=\"{size}\" viewBox=\"0 0 {total} {total}\" shape-rendering=\"crispEdges\"><rect width=\"{total}\" height=\"{total}\" fill=\"#ffffff\"/><path d=\"{path}\" fill=\"#000000\"/></svg>"
    ))
}

/// A black-on-white PNG about `size` pixels wide (each module a whole number of pixels).
pub fn png(text: &str, size: u32) -> Result<Vec<u8>> {
    let (bits, w) = grid(text)?;
    let total = w + 8;
    let scale = ((size as usize) / total).clamp(2, 64);
    let px = total * scale;
    // Raw rows: a filter byte (0) then one byte per pixel (8-bit greyscale).
    let mut raw = Vec::with_capacity(px * (px + 1));
    for y in 0..px {
        raw.push(0u8);
        let my = y / scale;
        for x in 0..px {
            let mx = x / scale;
            let dark = my >= 4 && mx >= 4 && my < w + 4 && mx < w + 4 && bits[(my - 4) * w + (mx - 4)];
            raw.push(if dark { 0 } else { 255 });
        }
    }
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&(px as u32).to_be_bytes());
    ihdr.extend_from_slice(&(px as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 0, 0, 0, 0]); // 8-bit, greyscale, deflate, no filter set, no interlace
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &zlib_stored(&raw));
    chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut c = Vec::with_capacity(4 + data.len());
    c.extend_from_slice(kind);
    c.extend_from_slice(data);
    out.extend_from_slice(&c);
    out.extend_from_slice(&crc32(&c).to_be_bytes());
}

/// A zlib stream made of stored (uncompressed) blocks: larger than compressed, but tiny code and always valid.
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut chunks = data.chunks(65_535).peekable();
    if chunks.peek().is_none() {
        out.extend_from_slice(&[1, 0, 0, 0xFF, 0xFF]);
    }
    while let Some(c) = chunks.next() {
        let last = chunks.peek().is_none();
        out.push(if last { 1 } else { 0 });
        let n = c.len() as u16;
        out.extend_from_slice(&n.to_le_bytes());
        out.extend_from_slice(&(!n).to_le_bytes());
        out.extend_from_slice(c);
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &d in data {
        a = (a + d as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums() {
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
        assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
    }

    #[test]
    fn makes_codes() {
        let s = svg("https://hq.example.org/l/abc1234", 300).unwrap();
        assert!(s.starts_with("<svg") && s.contains("<path d=\"M"));
        let p = png("https://hq.example.org/l/abc1234", 300).unwrap();
        assert_eq!(&p[..8], &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        assert!(p.ends_with(&[0xAE, 0x42, 0x60, 0x82]));
    }
}
