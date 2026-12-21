//! A small Excel (.xlsx) reader: enough to take the first worksheet's cell text out of an export. An .xlsx file is a
//! zip of XML files; this reads the zip's central directory, inflates the parts it needs (flate2) and pulls the text
//! out of the shared strings and the sheet. Formulas give their saved value; dates stay as Excel's day numbers
//! unless they were saved as text (exports from NGP and VAN are CSV first; this is for files someone opened and saved).

use std::io::Read;

use crate::table::Table;

const LIMIT: usize = 200 * 1024 * 1024;

struct Entry {
    name: String,
    method: u16,
    comp_size: usize,
    offset: usize,
}

fn u16le(b: &[u8], at: usize) -> Option<u16> {
    b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}
fn u32le(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn entries(b: &[u8]) -> Option<Vec<Entry>> {
    // End of central directory: the last "PK\x05\x06" within the final 64 KB.
    let start = b.len().saturating_sub(65_557);
    let eocd = (start..b.len().saturating_sub(21)).rev().find(|&i| &b[i..i + 4] == b"PK\x05\x06")?;
    let count = u16le(b, eocd + 10)? as usize;
    let mut at = u32le(b, eocd + 16)? as usize;
    let mut out = Vec::new();
    for _ in 0..count {
        if b.get(at..at + 4)? != b"PK\x01\x02" {
            return None;
        }
        let method = u16le(b, at + 10)?;
        let comp_size = u32le(b, at + 20)? as usize;
        let name_len = u16le(b, at + 28)? as usize;
        let extra_len = u16le(b, at + 30)? as usize;
        let comment_len = u16le(b, at + 32)? as usize;
        let offset = u32le(b, at + 42)? as usize;
        let name = String::from_utf8_lossy(b.get(at + 46..at + 46 + name_len)?).to_string();
        out.push(Entry { name, method, comp_size, offset });
        at += 46 + name_len + extra_len + comment_len;
    }
    Some(out)
}

fn part(b: &[u8], e: &Entry) -> Option<Vec<u8>> {
    if b.get(e.offset..e.offset + 4)? != b"PK\x03\x04" {
        return None;
    }
    let name_len = u16le(b, e.offset + 26)? as usize;
    let extra_len = u16le(b, e.offset + 28)? as usize;
    let data_at = e.offset + 30 + name_len + extra_len;
    let data = b.get(data_at..data_at + e.comp_size)?;
    match e.method {
        0 => Some(data.to_vec()),
        8 => {
            let mut out = Vec::new();
            flate2::read::DeflateDecoder::new(data).take(LIMIT as u64).read_to_end(&mut out).ok()?;
            Some(out)
        }
        _ => None,
    }
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';') else { break };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Text of every `<t>` inside `s` joined (rich text has several runs).
fn texts(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find("<t") {
        let after = &rest[i + 2..];
        // `<t>` or `<t xml:space="preserve">`, not `<tc...>`.
        if !(after.starts_with('>') || after.starts_with(' ')) {
            rest = after;
            continue;
        }
        let Some(gt) = after.find('>') else { break };
        if after[..gt].ends_with('/') {
            rest = &after[gt + 1..];
            continue;
        }
        let body = &after[gt + 1..];
        let Some(end) = body.find("</t>") else { break };
        out.push_str(&unescape(&body[..end]));
        rest = &body[end + 4..];
    }
    out
}

fn shared_strings(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(i) = rest.find("<si") {
        let body = &rest[i..];
        let end = body.find("</si>").map(|e| e + 5).unwrap_or(body.len());
        out.push(texts(&body[..end]));
        rest = &body[end..];
    }
    out
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let i = tag.find(&key)? + key.len();
    let end = tag[i..].find('"')?;
    Some(&tag[i..i + end])
}

/// "C12" -> 2 (zero-based column).
fn col_of(r: &str) -> Option<usize> {
    let letters: String = r.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() {
        return None;
    }
    let mut n = 0usize;
    for c in letters.chars() {
        n = n * 26 + (c.to_ascii_uppercase() as usize - 'A' as usize + 1);
    }
    Some(n - 1)
}

fn sheet_rows(xml: &str, strings: &[String]) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut rest = xml;
    while let Some(i) = rest.find("<row") {
        let body = &rest[i..];
        let (row_xml, next) = match body.find("</row>") {
            Some(e) => (&body[..e], &body[e + 6..]),
            None => match body.find("/>") {
                Some(e) => (&body[..e], &body[e + 2..]),
                None => break,
            },
        };
        let mut row: Vec<String> = Vec::new();
        let mut cr = row_xml;
        while let Some(ci) = cr.find("<c") {
            let cbody = &cr[ci..];
            let tag_end = cbody.find('>').unwrap_or(cbody.len());
            let tag = &cbody[..tag_end];
            if !(tag.starts_with("<c ") || tag == "<c") {
                cr = &cbody[2..];
                continue;
            }
            let self_closing = tag.ends_with('/');
            let (inner, after) = if self_closing {
                ("", &cbody[tag_end.min(cbody.len())..])
            } else {
                match cbody.find("</c>") {
                    Some(e) => (&cbody[tag_end + 1..e], &cbody[e + 4..]),
                    None => ("", ""),
                }
            };
            let col = attr(tag, "r").and_then(col_of).unwrap_or(row.len());
            let kind = attr(tag, "t").unwrap_or("");
            let v = inner.find("<v>").and_then(|a| inner[a + 3..].find("</v>").map(|b| unescape(&inner[a + 3..a + 3 + b])));
            let text = match kind {
                "s" => v.and_then(|x| x.trim().parse::<usize>().ok()).and_then(|k| strings.get(k).cloned()).unwrap_or_default(),
                "inlineStr" => texts(inner),
                _ => v.unwrap_or_default(),
            };
            if col < crate::table::MAX_COLS {
                if row.len() <= col {
                    row.resize(col + 1, String::new());
                }
                row[col] = text;
            }
            cr = after;
            if self_closing && after.is_empty() {
                break;
            }
        }
        rows.push(row);
        rest = next;
    }
    rows
}

/// The first worksheet of an .xlsx file as a table (first non-empty row = the headers).
pub fn first_sheet(bytes: &[u8]) -> Result<Table, String> {
    let bad = || "We could not read that Excel file. Save it as CSV and try again.".to_string();
    let list = entries(bytes).ok_or_else(bad)?;
    let find = |n: &str| list.iter().find(|e| e.name == n);
    let strings = match find("xl/sharedStrings.xml") {
        Some(e) => shared_strings(&String::from_utf8_lossy(&part(bytes, e).ok_or_else(bad)?)),
        None => Vec::new(),
    };
    // The first sheet in the workbook's order is usually sheet1.xml; otherwise the lowest-numbered sheet.
    let mut sheets: Vec<&Entry> = list.iter().filter(|e| e.name.starts_with("xl/worksheets/sheet") && e.name.ends_with(".xml")).collect();
    sheets.sort_by_key(|e| e.name.trim_start_matches("xl/worksheets/sheet").trim_end_matches(".xml").parse::<u32>().unwrap_or(u32::MAX));
    let sheet = sheets.first().ok_or_else(bad)?;
    let xml = String::from_utf8_lossy(&part(bytes, sheet).ok_or_else(bad)?).to_string();
    let mut rows = sheet_rows(&xml, &strings).into_iter().skip_while(|r| r.iter().all(|c| c.trim().is_empty()));
    let headers = rows.next().ok_or_else(|| "That Excel file's first sheet is empty.".to_string())?;
    Ok(Table { headers, rows: rows.collect() })
}

/// Builds a tiny .xlsx (stored, not compressed) for tests.
#[doc(hidden)]
pub fn build_for_tests(rows: &[Vec<&str>]) -> Vec<u8> {
    let mut strings: Vec<String> = Vec::new();
    let mut sheet = String::from("<?xml version=\"1.0\"?><worksheet><sheetData>");
    for (ri, r) in rows.iter().enumerate() {
        sheet.push_str(&format!("<row r=\"{}\">", ri + 1));
        for (ci, v) in r.iter().enumerate() {
            let col = (b'A' + ci as u8) as char;
            if v.parse::<f64>().is_ok() {
                sheet.push_str(&format!("<c r=\"{col}{}\"><v>{v}</v></c>", ri + 1));
            } else {
                let k = strings.len();
                strings.push(v.replace('&', "&amp;").replace('<', "&lt;"));
                sheet.push_str(&format!("<c r=\"{col}{}\" t=\"s\"><v>{k}</v></c>", ri + 1));
            }
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData></worksheet>");
    let sst = format!(
        "<?xml version=\"1.0\"?><sst>{}</sst>",
        strings.iter().map(|s| format!("<si><t>{s}</t></si>")).collect::<String>()
    );
    let files = vec![("xl/sharedStrings.xml", sst.into_bytes()), ("xl/worksheets/sheet1.xml", sheet.into_bytes())];
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in &files {
        let off = out.len() as u32;
        out.extend_from_slice(b"PK\x03\x04");
        out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);
        central.extend_from_slice(b"PK\x01\x02");
        central.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&off.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let cd_at = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_at.to_le_bytes());
    out.extend_from_slice(&[0, 0]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_small_workbook() {
        let x = build_for_tests(&[vec!["VANID", "Date Canvassed", "Result"], vec!["101", "12/18/2026", "Talked to"], vec!["102", "12/19/2026", "Not Home & left lit"]]);
        let t = crate::table::read("contacts.xlsx", &x).unwrap();
        assert_eq!(t.headers, vec!["VANID", "Date Canvassed", "Result"]);
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.rows[1][2], "Not Home & left lit");
        assert_eq!(col_of("AB12"), Some(27));
        assert_eq!(unescape("a&#38;b&#x41;"), "a&bA");
    }
}
