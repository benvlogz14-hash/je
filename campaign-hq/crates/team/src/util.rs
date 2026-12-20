//! Small helpers shared by the team module's handlers.

use hq_core::prelude::*;

/// The tones a person may pick as their colour (the kit's tone names).
pub const TONES: &[&str] = &[
    "mint", "sky", "peach", "lavender", "butter", "rose", "sage", "sand", "slate",
];

/// Trims text and checks its length. `what` finishes "Please keep the ... under N characters."
pub fn text(s: &str, max: usize, what: &str) -> Result<String> {
    let t = s.trim();
    if t.chars().count() > max {
        return Err(invalid(format!(
            "Please keep the {what} under {max} characters."
        )));
    }
    Ok(t.to_string())
}

/// Like [`text`] but empty text becomes `None`.
pub fn opt_text(s: Option<&str>, max: usize, what: &str) -> Result<Option<String>> {
    match s {
        None => Ok(None),
        Some(s) => {
            let t = text(s, max, what)?;
            Ok((!t.is_empty()).then_some(t))
        }
    }
}

/// The first `n` characters, with "..." when cut (for previews in lists and notices).
pub fn clip(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= n {
        s
    } else {
        let mut out: String = s.chars().take(n.saturating_sub(3)).collect();
        out = out.trim_end().to_string();
        out.push_str("...");
        out
    }
}

/// A tone name, or a plain error.
pub fn tone(s: &str) -> Result<String> {
    let t = s.trim().to_ascii_lowercase();
    if TONES.contains(&t.as_str()) {
        Ok(t)
    } else {
        Err(invalid("Please pick one of the colours shown."))
    }
}

/// Escapes `%`, `_` and `\` for a `LIKE ... ESCAPE '\'` search.
pub fn like(q: &str) -> String {
    let mut out = String::from("%");
    for c in q.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

/// An address inside the app (`/automations/flows/flw_1`), never another site or a script.
pub fn app_href(s: Option<&str>) -> Result<Option<String>> {
    let Some(s) = s.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let ok = s.starts_with('/')
        && !s.starts_with("//")
        && !s.contains('\\')
        && s.len() <= 300
        && !s.chars().any(|c| c.is_control() || c.is_whitespace());
    if ok {
        Ok(Some(s.to_string()))
    } else {
        Err(invalid("That link must be a page inside Campaign HQ."))
    }
}

/// A cursor `"<at>|<id>"` for lists sorted newest first.
pub fn split_cursor(c: Option<&str>) -> Option<(String, String)> {
    let c = c?.trim();
    let (at, id) = c.split_once('|')?;
    if at.len() > 40 || id.len() > 64 || at.is_empty() || id.is_empty() {
        return None;
    }
    Some((at.to_string(), id.to_string()))
}

/// The page size from `?limit=`, between 1 and `max`.
pub fn limit(l: Option<i64>, default: i64, max: i64) -> i64 {
    l.unwrap_or(default).clamp(1, max)
}

/// "Dec 20" style labels are drawn by the browser; this gives "Jane Doe" -> "Jane".
pub fn first_name(name: &str) -> &str {
    name.split_whitespace().next().unwrap_or(name)
}

/// The names of active people by id, for messages and notices.
pub fn user_name(c: &Connection, id: &str) -> Result<Option<String>> {
    Ok(c
        .query_row("SELECT name FROM users WHERE id = ?1", [id], |r| r.get(0))
        .optional()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_and_escapes() {
        assert_eq!(clip("hello   world", 20), "hello world");
        assert_eq!(clip("abcdefghij", 6), "abc...");
        assert_eq!(like("50%_off\\"), "%50\\%\\_off\\\\%");
        assert!(app_href(Some("//evil.example")).is_err());
        assert!(app_href(Some("javascript:alert(1)")).is_err());
        assert!(app_href(Some("https://evil.example")).is_err());
        assert_eq!(
            app_href(Some("/automations/flows/flw_1")).unwrap().as_deref(),
            Some("/automations/flows/flw_1")
        );
        assert_eq!(app_href(Some("  ")).unwrap(), None);
        assert!(tone("mint").is_ok());
        assert!(tone("red; drop").is_err());
        assert_eq!(
            split_cursor(Some("2026-12-20T08:00:00Z|act_1")),
            Some(("2026-12-20T08:00:00Z".into(), "act_1".into()))
        );
        assert_eq!(split_cursor(Some("nothing")), None);
    }
}
