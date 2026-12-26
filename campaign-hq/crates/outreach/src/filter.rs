//! One filter for the People page, smart lists, pathways' feeds and who a message goes to.

use hq_core::prelude::*;
use hq_core::rusqlite::types::Value as Sql;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Filter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
    /// person | org
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// donor | dm | import | manual | text
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// text | email: may be reached that way
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can: Option<String>,
    /// any | none | recurring | lapsed (gave before, nothing for 180 days) | new (first gift in the last 30 days)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gave: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_cents: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub city: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// yes | no
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noted: Option<String>,
    /// mobile | landline | voip | unchecked (has a number nobody looked up)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
}

pub const FROM: &str = "ppl_people p LEFT JOIN ab_donors d ON d.id = p.donor_id LEFT JOIN msg_contacts m ON m.id = p.contact_id";
/// Agreed to texts, has a number that isn't a known landline, never said stop.
pub const CAN_TEXT: &str = "(p.phone IS NOT NULL AND p.sms_ok = 1 AND p.no_sms_at IS NULL AND COALESCE(p.line_type, '') NOT IN ('landline', 'tollfree') AND COALESCE(d.do_not_contact, 0) = 0
  AND NOT EXISTS (SELECT 1 FROM out_stops s WHERE s.channel = 'sms' AND s.address = p.phone))";
pub const CAN_EMAIL: &str = "(p.email IS NOT NULL AND p.no_email_at IS NULL AND COALESCE(d.do_not_contact, 0) = 0
  AND NOT EXISTS (SELECT 1 FROM out_stops s WHERE s.channel = 'email' AND s.address = p.email))";

fn like(q: &str) -> String {
    let mut s = String::from("%");
    for ch in q.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            s.push('\\');
        }
        s.push(ch);
    }
    s.push('%');
    s
}

fn set(o: &Option<String>) -> Option<&str> {
    o.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

impl Filter {
    /// `(where, values)` for a query over [`FROM`]. Positional `?`, in order.
    pub fn sql(&self, c: &Connection) -> Result<(String, Vec<Sql>)> {
        let mut w = vec!["p.merged_into IS NULL".to_string()];
        let mut v: Vec<Sql> = Vec::new();
        hq_imports::text::prepare(c)?;
        self.add(c, &mut w, &mut v, 0)?;
        Ok((w.join(" AND "), v))
    }

    fn add(&self, c: &Connection, w: &mut Vec<String>, v: &mut Vec<Sql>, depth: usize) -> Result<()> {
        let text = |s: &str| Sql::Text(s.to_string());
        if let Some(q) = set(&self.q) {
            let digits: String = q.chars().filter(|c| c.is_ascii_digit()).collect();
            // Both sides are folded, so "pena" finds "Peña".
            let mut any = String::from(
                "(fold(p.name) LIKE ? ESCAPE '\\' OR fold(p.email) LIKE ? ESCAPE '\\' OR fold(p.city) LIKE ? ESCAPE '\\' OR fold(m.username) LIKE ? ESCAPE '\\' OR fold(d.employer) LIKE ? ESCAPE '\\'
                 OR EXISTS (SELECT 1 FROM ppl_notes n WHERE n.person_id = p.id AND fold(n.body) LIKE ? ESCAPE '\\')
                 OR EXISTS (SELECT 1 FROM ppl_tags t WHERE t.person_id = p.id AND fold(t.tag) LIKE ? ESCAPE '\\')",
            );
            for _ in 0..7 {
                v.push(text(&like(&hq_imports::text::fold(q))));
            }
            if digits.len() >= 3 {
                any.push_str(" OR p.phone LIKE ? ESCAPE '\\'");
                v.push(text(&like(&digits)));
            }
            any.push(')');
            w.push(any);
        }
        if let Some(k) = set(&self.kind) {
            w.push("p.kind = ?".into());
            v.push(text(k));
        }
        match set(&self.source) {
            Some("donor") => w.push("p.donor_id IS NOT NULL".into()),
            Some("dm") => w.push("p.contact_id IS NOT NULL".into()),
            Some(s) => {
                w.push("p.source = ?".into());
                v.push(text(s));
            }
            None => {}
        }
        if let Some(t) = set(&self.tag) {
            w.push("EXISTS (SELECT 1 FROM ppl_tags t WHERE t.person_id = p.id AND t.tag = ?)".into());
            v.push(text(t));
        }
        match set(&self.can) {
            Some("text") => w.push(CAN_TEXT.into()),
            Some("email") => w.push(CAN_EMAIL.into()),
            Some(_) => return Err(invalid("Please pick text or email.")),
            None => {}
        }
        match set(&self.gave) {
            Some("any") => w.push("COALESCE(d.gift_count, 0) > 0".into()),
            Some("none") => w.push("COALESCE(d.gift_count, 0) = 0".into()),
            Some("recurring") => w.push("COALESCE(d.recurring_active, 0) = 1".into()),
            Some("lapsed") => {
                w.push("d.last_gift_at < ?".into());
                v.push(text(&time::fmt(time::now_utc() - chrono::Duration::days(180))));
            }
            Some("new") => {
                w.push("d.first_gift_at >= ?".into());
                v.push(text(&time::fmt(time::now_utc() - chrono::Duration::days(30))));
            }
            Some(_) => return Err(invalid("Please pick one of the giving choices.")),
            None => {}
        }
        if let Some(n) = self.min_cents.filter(|n| *n > 0) {
            w.push("COALESCE(d.total_cents, 0) >= ?".into());
            v.push(Sql::Integer(n));
        }
        for (val, col) in [(&self.city, "p.city"), (&self.state, "p.state")] {
            if let Some(s) = set(val) {
                w.push(format!("{col} = ? COLLATE NOCASE"));
                v.push(text(s));
            }
        }
        match set(&self.noted) {
            Some("yes") => w.push("EXISTS (SELECT 1 FROM ppl_notes n WHERE n.person_id = p.id)".into()),
            Some("no") => w.push("NOT EXISTS (SELECT 1 FROM ppl_notes n WHERE n.person_id = p.id)".into()),
            _ => {}
        }
        match set(&self.line) {
            Some("unchecked") => w.push("p.phone IS NOT NULL AND p.line_type IS NULL".into()),
            Some(l) => {
                w.push("p.phone IS NOT NULL AND p.line_type = ?".into());
                v.push(text(l));
            }
            None => {}
        }
        if let Some(s) = set(&self.stage) {
            w.push("EXISTS (SELECT 1 FROM ppl_cards k WHERE k.person_id = p.id AND k.stage_id = ?)".into());
            v.push(text(s));
        } else if let Some(s) = set(&self.path) {
            w.push("EXISTS (SELECT 1 FROM ppl_cards k WHERE k.person_id = p.id AND k.path_id = ?)".into());
            v.push(text(s));
        }
        if let Some(l) = set(&self.list) {
            let row: Option<(String, String)> =
                c.query_row("SELECT kind, filter_json FROM ppl_lists WHERE id = ?1", [l], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            match row {
                Some((k, f)) if k == "smart" => {
                    if depth >= 3 {
                        return Err(invalid("These lists point at each other. Please change one of them."));
                    }
                    let inner: Filter = serde_json::from_str(&f).unwrap_or_default();
                    inner.add(c, w, v, depth + 1)?;
                }
                Some(_) => {
                    w.push("EXISTS (SELECT 1 FROM ppl_list_people lp WHERE lp.person_id = p.id AND lp.list_id = ?)".into());
                    v.push(text(l));
                }
                // A deleted list must never turn into "everyone".
                None => w.push("0".into()),
            }
        }
        Ok(())
    }

    pub fn count(&self, c: &Connection) -> Result<i64> {
        let (w, v) = self.sql(c)?;
        Ok(c.query_row(&format!("SELECT COUNT(*) FROM {FROM} WHERE {w}"), hq_core::rusqlite::params_from_iter(v), |r| r.get(0))?)
    }

    pub fn ids(&self, c: &Connection) -> Result<Vec<String>> {
        let (w, v) = self.sql(c)?;
        let mut st = c.prepare(&format!("SELECT p.id FROM {FROM} WHERE {w}"))?;
        let ids = st.query_map(hq_core::rusqlite::params_from_iter(v), |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
        Ok(ids)
    }
}
