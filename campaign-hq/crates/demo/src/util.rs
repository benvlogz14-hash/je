//! Small helpers shared by the seeders: a fixed-seed random generator, sample ids, timestamps and a row writer.

use hq_core::chrono::{DateTime, Duration as CDuration, NaiveDate, NaiveTime, TimeZone, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use hq_core::rusqlite::ToSql;
use hq_core::time;

/// Every id the sample data makes carries this marker right after the ULID's time part, so `clear` can find
/// exactly the sample rows and nothing a person added. The characters are valid lower-case Crockford base 32.
pub const MARK: &str = "5amp1e";

/// A `GLOB` pattern that matches a sample id with any prefix: `<prefix>_<10 time chars>5amp1e<10 chars>`.
pub const ID_GLOB: &str = "*_??????????5amp1e??????????";

const CROCKFORD: &[u8] = b"0123456789abcdefghjkmnpqrstvwxyz";
const CODE_ALPHABET: &[u8] = b"23456789abcdefghjkmnpqrstuvwxyz";

/// SplitMix64: small, fast and the same on every computer, so the sample data is the same every time.
#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// A number in `[0, 1)`.
    pub fn f(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// A whole number in `[lo, hi)` (`lo` when the range is empty).
    pub fn range(&mut self, lo: i64, hi: i64) -> i64 {
        if hi <= lo {
            return lo;
        }
        lo + (self.next_u64() % (hi - lo) as u64) as i64
    }
    pub fn chance(&mut self, p: f64) -> bool {
        self.f() < p
    }
    pub fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[self.range(0, xs.len() as i64) as usize]
    }
    /// An index chosen with the given weights.
    pub fn weighted(&mut self, w: &[f64]) -> usize {
        let total: f64 = w.iter().sum();
        let mut x = self.f() * total;
        for (i, v) in w.iter().enumerate() {
            if x < *v {
                return i;
            }
            x -= v;
        }
        w.len() - 1
    }
    /// A value from `(value, weight)` pairs.
    pub fn pick_w<T: Copy>(&mut self, xs: &[(T, f64)]) -> T {
        let w: Vec<f64> = xs.iter().map(|x| x.1).collect();
        xs[self.weighted(&w)].0
    }
    /// A short link code (7 characters, same alphabet as the kernel's).
    pub fn code(&mut self) -> String {
        (0..7)
            .map(|_| CODE_ALPHABET[self.range(0, CODE_ALPHABET.len() as i64) as usize] as char)
            .collect()
    }
    pub fn shuffle<T>(&mut self, xs: &mut [T]) {
        for i in (1..xs.len()).rev() {
            let j = self.range(0, i as i64 + 1) as usize;
            xs.swap(i, j);
        }
    }
}

/// A sample id: `<prefix>_` + the ULID time part for `at` + the sample marker + 10 random characters.
pub fn sid(rng: &mut Rng, prefix: &str, at: DateTime<Utc>) -> String {
    let ms = at.timestamp_millis().max(0) as u64;
    let mut time = [0u8; 10];
    let mut t = ms;
    for i in (0..10).rev() {
        time[i] = CROCKFORD[(t & 31) as usize];
        t >>= 5;
    }
    let mut out = String::with_capacity(prefix.len() + 27);
    out.push_str(prefix);
    out.push('_');
    out.push_str(std::str::from_utf8(&time).unwrap_or("0000000000"));
    out.push_str(MARK);
    for _ in 0..10 {
        out.push(CROCKFORD[rng.range(0, 32) as usize] as char);
    }
    out
}

/// True when an id was made by the sample data.
pub fn is_sample_id(id: &str) -> bool {
    match id.split_once('_') {
        Some((_, rest)) => rest.len() == 26 && &rest[10..16] == MARK,
        None => false,
    }
}

/// `2026-12-20T08:25:00Z`
pub fn ts(dt: DateTime<Utc>) -> String {
    time::fmt(dt)
}

/// `2026-12-20`
pub fn ds(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// The UTC moment for a local date and time in the campaign zone.
pub fn at_local(d: NaiveDate, h: u32, m: u32, tz: Tz) -> DateTime<Utc> {
    time::local_to_utc(
        d,
        NaiveTime::from_hms_opt(h.min(23), m.min(59), 0).unwrap_or(NaiveTime::MIN),
        tz,
    )
}

/// The campaign-zone date of a UTC moment.
pub fn local_day(dt: DateTime<Utc>, tz: Tz) -> NaiveDate {
    tz.from_utc_datetime(&dt.naive_utc()).date_naive()
}

pub fn days(n: i64) -> CDuration {
    CDuration::days(n)
}
pub fn hours(n: i64) -> CDuration {
    CDuration::hours(n)
}
pub fn mins(n: i64) -> CDuration {
    CDuration::minutes(n)
}
pub fn secs(n: i64) -> CDuration {
    CDuration::seconds(n)
}

/// Writes one row. The statement is cached per column list, so writing thousands of rows stays fast.
pub fn ins(tx: &Transaction, table: &str, cols: &[(&str, &dyn ToSql)]) -> Result<()> {
    let mut sql = String::with_capacity(64 + cols.len() * 12);
    sql.push_str("INSERT INTO ");
    sql.push_str(table);
    sql.push_str(" (");
    for (i, (c, _)) in cols.iter().enumerate() {
        if i > 0 {
            sql.push(',');
        }
        sql.push_str(c);
    }
    sql.push_str(") VALUES (");
    for i in 0..cols.len() {
        if i > 0 {
            sql.push(',');
        }
        sql.push('?');
        sql.push_str(&(i + 1).to_string());
    }
    sql.push(')');
    let mut st = tx.prepare_cached(&sql)?;
    let params: Vec<&dyn ToSql> = cols.iter().map(|c| c.1).collect();
    st.execute(params.as_slice())?;
    Ok(())
}

/// True when a table exists (module tables are only there when that module is part of the program).
pub fn has_table(c: &Connection, name: &str) -> Result<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

/// Whether a table has a column (module migrations add some).
pub fn has_col(c: &Connection, table: &str, col: &str) -> Result<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2",
        [table, col],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

/// JSON text for a `_json` column.
pub fn js(v: &Value) -> String {
    v.to_string()
}

/// `{ "mode": "all", "rules": [ { field, op, value } ] }`
pub fn rules(mode: &str, rs: &[(&str, &str, Value)]) -> Value {
    json!({
        "mode": mode,
        "rules": rs.iter().map(|(f, o, v)| json!({ "field": f, "op": o, "value": v })).collect::<Vec<_>>(),
    })
}

/// The first Tuesday after the first Monday of November, on or after `today`'s year (the next one still ahead).
pub fn election_day(today: NaiveDate) -> NaiveDate {
    use hq_core::chrono::{Datelike, Weekday};
    let for_year = |y: i32| {
        let mut d = NaiveDate::from_ymd_opt(y, 11, 1).unwrap();
        while d.weekday() != Weekday::Mon {
            d = d.succ_opt().unwrap();
        }
        d.succ_opt().unwrap()
    };
    let this = for_year(today.year());
    if this >= today {
        this
    } else {
        for_year(today.year() + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_ids_are_marked_and_valid() {
        let mut r = Rng::new(7);
        let at = Utc.with_ymd_and_hms(2026, 12, 20, 8, 0, 0).unwrap();
        let id = sid(&mut r, "con", at);
        assert!(hq_core::ids::is_id(&id, "con"), "{id}");
        assert!(is_sample_id(&id));
        assert!(!is_sample_id(&hq_core::ids::new_id("con")));
        // Ids sort by time like real ULIDs.
        let later = sid(&mut r, "con", at + days(1));
        assert!(later > id);
        // The GLOB pattern used by `clear` matches it.
        let c = Connection::open_in_memory().unwrap();
        let m: i64 = c
            .query_row("SELECT ?1 GLOB ?2", params![id, ID_GLOB], |r| r.get(0))
            .unwrap();
        assert_eq!(m, 1);
        let m: i64 = c
            .query_row(
                "SELECT ?1 GLOB ?2",
                params![hq_core::ids::new_id("con"), ID_GLOB],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(m, 0);
    }

    #[test]
    fn same_seed_same_numbers() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..100 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
        let x = a.range(3, 9);
        assert!((3..9).contains(&x));
    }

    #[test]
    fn election_day_rule() {
        let d = |y, m, dd| NaiveDate::from_ymd_opt(y, m, dd).unwrap();
        assert_eq!(election_day(d(2026, 12, 21)), d(2027, 11, 2));
        assert_eq!(election_day(d(2026, 1, 5)), d(2026, 11, 3));
        assert_eq!(election_day(d(2028, 11, 7)), d(2028, 11, 7));
        // 2025: November 1 is a Saturday, first Monday the 3rd, election the 4th.
        assert_eq!(election_day(d(2025, 6, 1)), d(2025, 11, 4));
    }
}
