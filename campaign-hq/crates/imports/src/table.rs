//! Reading an export into a plain table: a header row and the rows under it. CSV and TSV (any common delimiter,
//! a UTF-8 byte order mark, Windows line endings) and, through [`crate::xlsx`], the first sheet of an Excel file.

use serde::{Deserialize, Serialize};

/// The most rows one import takes (a bigger file is refused with a plain message).
pub const MAX_ROWS: usize = 200_000;
/// The most columns we keep.
pub const MAX_COLS: usize = 200;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Table {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

impl Table {
    /// The cell in a row, trimmed ("" when the row is short).
    pub fn cell<'a>(row: &'a [String], col: Option<usize>) -> &'a str {
        col.and_then(|c| row.get(c)).map(|s| s.trim()).unwrap_or("")
    }
}

/// Reads any supported file. `name` is only used to spot Excel files by their extension.
pub fn read(name: &str, bytes: &[u8]) -> Result<Table, String> {
    let lower = name.to_ascii_lowercase();
    if bytes.starts_with(b"PK\x03\x04") || lower.ends_with(".xlsx") {
        let t = crate::xlsx::first_sheet(bytes)?;
        return finish(t);
    }
    if lower.ends_with(".xls") {
        return Err("That is an old Excel file (.xls). Open it in Excel and save it as CSV or .xlsx, then try again.".into());
    }
    finish(read_delimited(bytes)?)
}

fn decode(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    // UTF-16 with a byte order mark (Excel's "Unicode text").
    if b.len() >= 2 && (b[0] == 0xFF && b[1] == 0xFE || b[0] == 0xFE && b[1] == 0xFF) {
        let le = b[0] == 0xFF;
        let units: Vec<u16> = b[2..]
            .chunks_exact(2)
            .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        return String::from_utf16_lossy(&units);
    }
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        // Windows-1252 exports: keep plain ASCII and map the rest one byte at a time.
        Err(_) => b.iter().map(|&c| c as char).collect(),
    }
}

/// The delimiter that splits the column names into the most columns: comma, tab, semicolon or pipe.
fn delimiter(text: &str) -> u8 {
    // A title line or two may sit above the column names, so take the first line that has any delimiter at all.
    let first = text.lines().take(8).find(|l| l.contains([',', '\t', ';', '|'])).unwrap_or("");
    let mut best = (b',', 0usize);
    for d in [b',', b'\t', b';', b'|'] {
        let n = first.matches(d as char).count();
        if n > best.1 {
            best = (d, n);
        }
    }
    best.0
}

fn read_delimited(bytes: &[u8]) -> Result<Table, String> {
    let text = decode(bytes);
    if text.trim().is_empty() {
        return Err("That file is empty.".into());
    }
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delimiter(&text))
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    let mut all: Vec<Vec<String>> = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|_| "We could not read that file as a spreadsheet. Save it as CSV and try again.".to_string())?;
        all.push(rec.iter().map(|s| s.to_string()).collect());
        if all.len() > MAX_ROWS + 1 {
            return Err(format!("That file has more than {MAX_ROWS} rows. Export a shorter date range and import each part."));
        }
    }
    let mut it = all.into_iter().skip_while(|r| r.iter().all(|c| c.trim().is_empty()));
    let headers = it.next().unwrap_or_default();
    Ok(Table { headers, rows: it.collect() })
}

/// Trims headers, names blank ones, drops empty rows and caps the size.
pub fn finish(mut t: Table) -> Result<Table, String> {
    // A title above the column names ("Sign-up sheet") is one lone cell: the names are on the first fuller row below it.
    let filled = |r: &[String]| r.iter().filter(|c| !c.trim().is_empty()).count();
    if filled(&t.headers) == 1 {
        if let Some(i) = t.rows.iter().take(6).position(|r| filled(r) >= 2) {
            let mut rest = t.rows.split_off(i);
            t.headers = rest.remove(0);
            t.rows = rest;
        }
    }
    if t.headers.iter().all(|h| h.trim().is_empty()) {
        return Err("We could not find a header row (the column names) at the top of that file.".into());
    }
    t.headers.truncate(MAX_COLS);
    while t.headers.last().map(|h| h.trim().is_empty()).unwrap_or(false) {
        t.headers.pop();
    }
    for (i, h) in t.headers.iter_mut().enumerate() {
        let clean = h.trim().trim_matches('"').trim().to_string();
        *h = if clean.is_empty() { format!("Column {}", i + 1) } else { clean };
    }
    let n = t.headers.len();
    t.rows.retain(|r| r.iter().any(|c| !c.trim().is_empty()));
    for r in t.rows.iter_mut() {
        r.truncate(n);
    }
    if t.rows.len() > MAX_ROWS {
        return Err(format!("That file has more than {MAX_ROWS} rows. Export a shorter date range and import each part."));
    }
    Ok(t)
}

/// A table as CSV bytes (used to keep what the sign-in connector read as an import file).
pub fn to_csv(t: &Table) -> Vec<u8> {
    let mut w = csv::Writer::from_writer(Vec::new());
    let _ = w.write_record(&t.headers);
    for r in &t.rows {
        let mut row = r.clone();
        row.resize(t.headers.len(), String::new());
        let _ = w.write_record(&row);
    }
    w.into_inner().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_csv_tsv_and_odd_files() {
        let t = read("a.csv", b"\xEF\xBB\xBFVANID,First Name\r\n101,Ana\r\n\r\n102,\"Bo, Jr\"\r\n").unwrap();
        assert_eq!(t.headers, vec!["VANID", "First Name"]);
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.rows[1][1], "Bo, Jr");
        let t = read("b.txt", b"Phone\tMessage\n5551234567\thi there\n").unwrap();
        assert_eq!(t.headers, vec!["Phone", "Message"]);
        assert_eq!(t.rows[0][1], "hi there");
        let t = read("c.csv", b"a;b;c\n1;2;3\n").unwrap();
        assert_eq!(t.headers.len(), 3);
        assert!(read("d.csv", b"   \n").is_err());
        assert!(read("e.xls", b"\xD0\xCF\x11\xE0").is_err());
        let back = read("f.csv", &to_csv(&t)).unwrap();
        assert_eq!(back, t);
    }
}
