//! QR codes as SVG and PNG (the PNG is written here: grayscale, zlib-compressed, no image library needed).

use std::io::Write;

use hq_core::prelude::*;
use qrcode::{Color, EcLevel, QrCode};

fn code(text: &str) -> Result<QrCode> {
    if text.is_empty() || text.len() > 1200 {
        return Err(invalid("That address is too long for a QR code."));
    }
    QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M)
        .map_err(|_| invalid("That address is too long for a QR code."))
}

/// An SVG QR code with a white quiet zone, at least `size` pixels wide.
pub fn svg(text: &str, size: u32) -> Result<String> {
    let c = code(text)?;
    Ok(c.render::<qrcode::render::svg::Color>()
        .min_dimensions(size, size)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build())
}

/// A PNG QR code: each module `scale` pixels, four modules of quiet zone.
pub fn png(text: &str, scale: u32) -> Result<Vec<u8>> {
    let c = code(text)?;
    let w = c.width() as u32;
    let colors = c.to_colors();
    let quiet = 4u32;
    let scale = scale.clamp(2, 32);
    let px = (w + quiet * 2) * scale;
    let mut raw = Vec::with_capacity(((px + 1) * px) as usize);
    for y in 0..px {
        raw.push(0u8); // filter: none
        let my = (y / scale) as i64 - quiet as i64;
        for x in 0..px {
            let mx = (x / scale) as i64 - quiet as i64;
            let dark = mx >= 0
                && my >= 0
                && (mx as u32) < w
                && (my as u32) < w
                && colors[(my as u32 * w + mx as u32) as usize] == Color::Dark;
            raw.push(if dark { 0 } else { 255 });
        }
    }
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(&raw).map_err(|e| internal(format!("qr png: {e}")))?;
    let idat = z.finish().map_err(|e| internal(format!("qr png: {e}")))?;
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&px.to_be_bytes());
    ihdr.extend_from_slice(&px.to_be_bytes());
    ihdr.extend_from_slice(&[8, 0, 0, 0, 0]); // 8-bit grayscale, deflate, no filter, no interlace
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &idat);
    chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut c = Crc::new();
    c.update(kind);
    c.update(data);
    out.extend_from_slice(&c.finish().to_be_bytes());
}

struct Crc(u32);

impl Crc {
    fn new() -> Crc {
        Crc(0xFFFF_FFFF)
    }
    fn update(&mut self, data: &[u8]) {
        for &b in data {
            let mut c = (self.0 ^ b as u32) & 0xFF;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            self.0 = (self.0 >> 8) ^ c;
        }
    }
    fn finish(self) -> u32 {
        self.0 ^ 0xFFFF_FFFF
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_the_png_spec() {
        let mut c = Crc::new();
        c.update(b"IEND");
        assert_eq!(c.finish(), 0xAE42_6082);
    }

    #[test]
    fn makes_both_formats() {
        let s = svg("https://secure.actblue.com/donate/jane?refcode=ig", 200).unwrap();
        assert!(s.contains("<svg"));
        let p = png("https://secure.actblue.com/donate/jane?refcode=ig", 6).unwrap();
        assert_eq!(&p[..8], &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        assert!(p.len() > 100);
        assert!(svg("", 200).is_err());
    }
}
