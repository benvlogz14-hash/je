//! Accent-blind text for search and sorting, so "Pena" finds "Peña" and "Ángel" sorts with the A names.

use hq_core::rusqlite::functions::FunctionFlags;
use hq_core::rusqlite::{self, Connection};

/// Lower case, without accents, with curly apostrophes made plain.
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        let plain = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'č' => 'c',
            'ď' | 'đ' => 'd',
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
            'ğ' => 'g',
            'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' | 'ı' => 'i',
            'ł' => 'l',
            'ñ' | 'ń' | 'ň' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ő' => 'o',
            'ŕ' | 'ř' => 'r',
            'ś' | 'ş' | 'š' => 's',
            'ţ' | 'ť' => 't',
            'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' | 'ų' => 'u',
            'ý' | 'ÿ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            '\u{2019}' => '\'',
            // Accents typed as separate marks (files made on a Mac).
            '\u{300}'..='\u{36f}' => continue,
            other => other,
        };
        out.push(plain);
    }
    out
}

/// Reads a file that is not UTF-8 the way Windows and Excel wrote it (Windows-1252), so the curly apostrophe in
/// "O\u{2019}Brien" survives.
pub fn windows_1252(b: &[u8]) -> String {
    const HIGH: [char; 32] = [
        '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}', '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}',
        '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}', '\u{2dc}', '\u{2122}', '\u{161}', '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
    ];
    b.iter().map(|&c| if (0x80..0xa0).contains(&c) { HIGH[usize::from(c - 0x80)] } else { char::from(c) }).collect()
}

/// Gives this connection the SQL function `fold(x)` and the sort order `COLLATE FOLD`.
pub fn prepare(c: &Connection) -> rusqlite::Result<()> {
    c.create_scalar_function("fold", 1, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |ctx| {
        Ok(ctx.get_raw(0).as_str_or_null()?.map(fold))
    })?;
    c.create_collation("FOLD", |a, b| fold(a).cmp(&fold(b)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excel_text_keeps_its_apostrophes() {
        assert_eq!(windows_1252(b"O\x92BRIEN, PE\xd1A"), "O\u{2019}BRIEN, PE\u{d1}A");
    }

    #[test]
    fn accents_do_not_hide_people() {
        assert_eq!(fold("PEÑA"), "pena");
        assert_eq!(fold("Zoe\u{308} O\u{2019}Brien"), "zoe o'brien");
        let c = Connection::open_in_memory().unwrap();
        prepare(&c).unwrap();
        let names: String = c
            .query_row("SELECT group_concat(column1) FROM (SELECT * FROM (VALUES ('Zach'), ('Ángel'), ('bob')) ORDER BY column1 COLLATE FOLD)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(names, "Ángel,bob,Zach");
        assert!(c.query_row("SELECT fold('Peña') LIKE '%pena%'", [], |r| r.get::<_, bool>(0)).unwrap());
    }
}
