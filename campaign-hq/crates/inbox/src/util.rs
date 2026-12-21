//! Small helpers shared by the inbox's routes.

use chrono::{DateTime, Utc};
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;

/// A LIKE pattern that matches `s` anywhere, with `%`, `_` and `\` taken literally (use with `ESCAPE '\'`).
pub fn like(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('%');
    for ch in s.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

/// A paging cursor made of a time and an id: `<at>|<id>`.
pub fn cursor(at: &str, id: &str) -> String {
    format!("{at}|{id}")
}

/// Reads a cursor written by [`cursor`]. Anything else is ignored (first page).
pub fn read_cursor(s: Option<&str>) -> Option<(String, String)> {
    let s = s?.trim();
    let (a, b) = s.split_once('|')?;
    if a.is_empty() || b.is_empty() || a.len() > 40 || b.len() > 60 {
        return None;
    }
    Some((a.to_string(), b.to_string()))
}

/// Keeps a page size between 1 and `max`, `default` when missing.
pub fn limit(v: Option<i64>, default: i64, max: i64) -> i64 {
    v.unwrap_or(default).clamp(1, max)
}

/// Text from a request, trimmed; `None` when empty.
pub fn clean(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The first `n` characters of `s`, with "..." when it was longer.
pub fn short(s: &str, n: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= n {
        t.to_string()
    } else {
        let mut out: String = t.chars().take(n).collect();
        out.push_str("...");
        out
    }
}

/// Is this stored time later than `now`?
pub fn after(s: Option<&str>, now: DateTime<Utc>) -> bool {
    s.and_then(time::parse).map(|t| t > now).unwrap_or(false)
}

/// A person's display name, or a stand-in.
pub fn contact_name(name: Option<&str>, username: Option<&str>) -> String {
    if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
        return n.to_string();
    }
    if let Some(u) = username.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("@{}", u.trim_start_matches('@'));
    }
    "Someone new".to_string()
}

/// Runs a SELECT with boxed parameters and returns rows as JSON objects (the `db::rows` rules).
pub fn rows_sql(c: &Connection, sql: &str, p: &[Sql]) -> Result<Vec<Value>> {
    db::rows(c, sql, rusqlite::params_from_iter(p.iter()))
}

/// A single number from a SELECT with boxed parameters.
pub fn one_i64(c: &Connection, sql: &str, p: &[Sql]) -> Result<i64> {
    Ok(c.query_row(sql, rusqlite::params_from_iter(p.iter()), |r| r.get(0))?)
}

/// `?,?,?` for `n` parameters.
pub fn marks(n: usize) -> String {
    vec!["?"; n].join(",")
}

/// Tags for many people at once: contact id → `[{ name, tone }]`.
pub fn tags_for(c: &Connection, ids: &[String]) -> Result<std::collections::HashMap<String, Vec<Value>>> {
    let mut out: std::collections::HashMap<String, Vec<Value>> = std::collections::HashMap::new();
    for chunk in ids.chunks(400) {
        if chunk.is_empty() {
            continue;
        }
        let sql = format!(
            "SELECT ct.contact_id, t.id, t.name, t.tone FROM msg_contact_tags ct JOIN msg_tags t ON t.id = ct.tag_id
             WHERE ct.contact_id IN ({}) ORDER BY t.name COLLATE NOCASE",
            marks(chunk.len())
        );
        let mut st = c.prepare(&sql)?;
        let mut q = st.query(rusqlite::params_from_iter(chunk.iter()))?;
        while let Some(r) = q.next()? {
            let cid: String = r.get(0)?;
            let id: String = r.get(1)?;
            let name: String = r.get(2)?;
            let tone: Option<String> = r.get(3)?;
            out.entry(cid)
                .or_default()
                .push(json!({ "id": id, "name": name, "tone": tone }));
        }
    }
    Ok(out)
}

/// Is `user_id` someone on the team who can see the inbox?
pub fn inbox_user(c: &Connection, user_id: &str) -> Result<Option<(String, String)>> {
    let row: Option<(String, String)> = c
        .query_row(
            "SELECT name, role FROM users WHERE id = ?1 AND disabled_at IS NULL",
            [user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.filter(|(_, role)| role != "viewer"))
}

/// The tones a tag may have.
pub const TONES: &[&str] = &[
    "mint", "sky", "peach", "lavender", "butter", "rose", "sage", "sand", "slate",
];

/// A tone from a request: one of [`TONES`], else `None`.
pub fn tone(s: Option<&str>) -> Option<String> {
    s.map(str::trim)
        .filter(|t| TONES.contains(t))
        .map(str::to_string)
}

/// Neutralises a CSV cell that a spreadsheet would read as a formula.
pub fn csv_safe(s: &str) -> String {
    match s.chars().next() {
        Some('=') | Some('+') | Some('-') | Some('@') | Some('\t') | Some('\r') => format!("'{s}"),
        _ => s.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_escapes_wildcards() {
        assert_eq!(like("50%_off\\"), "%50\\%\\_off\\\\%");
    }

    #[test]
    fn cursors_round_trip_and_reject_junk() {
        let c = cursor("2026-12-20T08:00:00Z", "con_1");
        assert_eq!(
            read_cursor(Some(&c)),
            Some(("2026-12-20T08:00:00Z".into(), "con_1".into()))
        );
        assert_eq!(read_cursor(Some("nonsense")), None);
        assert_eq!(read_cursor(Some("|x")), None);
        assert_eq!(read_cursor(None), None);
    }

    #[test]
    fn csv_cells_cannot_be_formulas() {
        assert_eq!(csv_safe("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")");
        assert_eq!(csv_safe("Sam"), "Sam");
        assert_eq!(csv_safe("-1"), "'-1");
    }

    #[test]
    fn names_fall_back() {
        assert_eq!(contact_name(Some(" "), Some("sam")), "@sam");
        assert_eq!(contact_name(None, None), "Someone new");
        assert_eq!(short("abcdef", 3), "abc...");
    }
}
