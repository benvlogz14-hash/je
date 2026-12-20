//! Money is integer cents everywhere.

use crate::error::{invalid, Result};

/// `parse("1,234.50")` gives `123450`. Accepts `$`, commas, spaces, a leading minus or (parentheses).
pub fn parse(s: &str) -> Result<i64> {
    let err = || invalid("Please enter an amount like 25 or 25.50.");
    let mut t: String = s
        .trim()
        .chars()
        .filter(|c| !matches!(c, ',' | ' ' | '$' | '\u{a0}'))
        .collect();
    let mut negative = false;
    if t.starts_with('(') && t.ends_with(')') && t.len() > 2 {
        negative = true;
        t = t[1..t.len() - 1].to_string();
    }
    if let Some(rest) = t.strip_prefix('-') {
        negative = !negative;
        t = rest.to_string();
    }
    if t.is_empty() {
        return Err(err());
    }
    let (whole, frac) = match t.split_once('.') {
        Some((w, f)) => (w, f),
        None => (t.as_str(), ""),
    };
    if frac.len() > 2
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !frac.bytes().all(|b| b.is_ascii_digit())
        || (whole.is_empty() && frac.is_empty())
        || whole.len() > 13
    {
        return Err(err());
    }
    let w: i64 = if whole.is_empty() {
        0
    } else {
        whole.parse().map_err(|_| err())?
    };
    let f: i64 = match frac.len() {
        0 => 0,
        1 => frac.parse::<i64>().map_err(|_| err())? * 10,
        _ => frac.parse().map_err(|_| err())?,
    };
    let cents = w * 100 + f;
    Ok(if negative { -cents } else { cents })
}

fn group(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// `fmt(123450)` gives `$1,234.50`; negative amounts are `-$12.00`.
pub fn fmt(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}${}.{:02}", group(abs / 100), abs % 100)
}

/// Whole dollars, rounded: `fmt_whole(123450)` gives `$1,235`.
pub fn fmt_whole(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}${}", group((abs + 50) / 100))
}

/// Dollars for a link parameter: `2500` gives `25`, `2550` gives `25.50`.
pub fn dollars_param(cents: i64) -> String {
    if cents % 100 == 0 {
        (cents / 100).to_string()
    } else {
        format!("{}.{:02}", cents / 100, (cents % 100).abs())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        assert_eq!(parse("1,234.50").unwrap(), 123450);
        assert_eq!(parse("$25").unwrap(), 2500);
        assert_eq!(parse("25.5").unwrap(), 2550);
        assert_eq!(parse(".75").unwrap(), 75);
        assert_eq!(parse("-12").unwrap(), -1200);
        assert_eq!(parse("($40.00)").unwrap(), -4000);
        assert!(parse("12.345").is_err());
        assert!(parse("abc").is_err());
        assert!(parse("").is_err());
    }

    #[test]
    fn formats() {
        assert_eq!(fmt(123450), "$1,234.50");
        assert_eq!(fmt(5), "$0.05");
        assert_eq!(fmt(-1200), "-$12.00");
        assert_eq!(fmt(100_000_000), "$1,000,000.00");
        assert_eq!(fmt_whole(123450), "$1,235");
        assert_eq!(dollars_param(2500), "25");
        assert_eq!(dollars_param(2550), "25.50");
    }
}
