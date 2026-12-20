//! One filter language for flow conditions, segments and broadcast audiences.
//!
//! `RuleSet { mode: "all" | "any", rules: [ { field, op, value } ] }`. An empty rule set matches everyone.
//!
//! Fields: `tag`, `channel` (a channel id or kind such as `instagram`), `status`, `opted_out`, `is_follower`,
//! `has_email`, `has_phone`, `is_donor`, `donated_cents`, `last_inbound_days`, `can_message_now`,
//! `first_seen_days`, `source`, `assigned_to`, `zip`, `field.<key>`, and inside a flow `var.<name>`.
//!
//! Ops: `is`, `is_not`, `has`, `has_not`, `contains`, `gt`, `gte`, `lt`, `lte`, `is_set`, `is_not_set`.
//! - Text comparisons ignore case. A list value means "any of" (`is`, `has`, `contains`) or "none of"
//!   (`is_not`, `has_not`).
//! - Yes/no fields (`opted_out`, `is_follower`, `has_email`, `has_phone`, `is_donor`, `can_message_now`) take
//!   `is` with `true` or `false` (a missing value means `true`); an unknown follower status counts as no.
//! - Days fields are measured from now; a person with no such time does not match a number comparison.
//! - `var.<name>` only has values inside a flow (`matches` with vars); `where_sql` treats every var as not set.
//! - An unknown field or op matches nobody (see [`validate`]).
//!
//! `where_sql` (a WHERE fragment over `msg_contacts c`) and `matches` (Rust) always give the same answer.

use chrono::{DateTime, Utc};
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contacts::{self, Contact};
use crate::error::Result;
use crate::money;
use crate::time;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RuleSet {
    #[serde(default = "all")]
    pub mode: String,
    #[serde(default)]
    pub rules: Vec<Rule>,
}

fn all() -> String {
    "all".into()
}

impl Default for RuleSet {
    fn default() -> Self {
        RuleSet {
            mode: all(),
            rules: Vec::new(),
        }
    }
}

impl RuleSet {
    pub fn all(rules: Vec<Rule>) -> RuleSet {
        RuleSet {
            mode: "all".into(),
            rules,
        }
    }
    pub fn any(rules: Vec<Rule>) -> RuleSet {
        RuleSet {
            mode: "any".into(),
            rules,
        }
    }
    fn is_any(&self) -> bool {
        self.mode.eq_ignore_ascii_case("any")
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rule {
    pub field: String,
    pub op: String,
    #[serde(default)]
    pub value: Value,
}

impl Rule {
    pub fn new(field: &str, op: &str, value: Value) -> Rule {
        Rule {
            field: field.into(),
            op: op.into(),
            value,
        }
    }
}

pub const FIELDS: &[&str] = &[
    "tag",
    "channel",
    "status",
    "opted_out",
    "is_follower",
    "has_email",
    "has_phone",
    "is_donor",
    "donated_cents",
    "last_inbound_days",
    "can_message_now",
    "first_seen_days",
    "source",
    "assigned_to",
    "zip",
];
pub const OPS: &[&str] = &[
    "is",
    "is_not",
    "has",
    "has_not",
    "contains",
    "gt",
    "gte",
    "lt",
    "lte",
    "is_set",
    "is_not_set",
];

enum FieldKind {
    Bool(&'static str),
    Tag,
    Text(TextField),
    Num(NumField),
    Var,
    Unknown,
}

#[derive(Clone, Copy, PartialEq)]
enum TextField {
    Channel,
    Status,
    Source,
    AssignedTo,
    Zip,
    Field,
}

#[derive(Clone, Copy)]
enum NumField {
    Donated,
    LastInbound,
    FirstSeen,
}

fn kind_of(field: &str) -> FieldKind {
    match field {
        "opted_out" | "is_follower" | "has_email" | "has_phone" | "is_donor"
        | "can_message_now" => FieldKind::Bool(match field {
            "opted_out" => "opted_out",
            "is_follower" => "is_follower",
            "has_email" => "has_email",
            "has_phone" => "has_phone",
            "is_donor" => "is_donor",
            _ => "can_message_now",
        }),
        "tag" => FieldKind::Tag,
        "channel" => FieldKind::Text(TextField::Channel),
        "status" => FieldKind::Text(TextField::Status),
        "source" => FieldKind::Text(TextField::Source),
        "assigned_to" => FieldKind::Text(TextField::AssignedTo),
        "zip" => FieldKind::Text(TextField::Zip),
        "donated_cents" => FieldKind::Num(NumField::Donated),
        "last_inbound_days" => FieldKind::Num(NumField::LastInbound),
        "first_seen_days" => FieldKind::Num(NumField::FirstSeen),
        f if f
            .strip_prefix("field.")
            .map(contacts::valid_field_key)
            .unwrap_or(false) =>
        {
            FieldKind::Text(TextField::Field)
        }
        f if f
            .strip_prefix("var.")
            .map(|n| !n.is_empty())
            .unwrap_or(false) =>
        {
            FieldKind::Var
        }
        _ => FieldKind::Unknown,
    }
}

/// Problems with a rule set, in plain English (empty when it is fine).
pub fn validate(rules: &RuleSet) -> Vec<String> {
    let mut out = Vec::new();
    if !matches!(rules.mode.to_ascii_lowercase().as_str(), "all" | "any") {
        out.push("Choose whether people must match all of the rules or any of them.".to_string());
    }
    for r in &rules.rules {
        if matches!(kind_of(&r.field), FieldKind::Unknown) {
            out.push(format!(
                "\"{}\" is not something we can filter on.",
                r.field
            ));
        }
        if !OPS.contains(&r.op.as_str()) {
            out.push(format!("\"{}\" is not a comparison we know.", r.op));
        }
    }
    out
}

// ----- value helpers (shared by both sides so they agree) ----------------------------------------------------------

fn text_values(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Number(n) => vec![n.to_string()],
        Value::Bool(b) => vec![b.to_string()],
        Value::Array(a) => a
            .iter()
            .filter_map(|x| match x {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                Value::Bool(b) => Some(b.to_string()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(true),
        Value::String(s) => !matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "false" | "no" | "0" | "off" | ""
        ),
        _ => true,
    }
}

fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

/// How SQLite reads the start of a text as a number (`CAST(x AS REAL)`), for text made of `0-9 . + -`.
fn sqlite_real_prefix(s: &str) -> f64 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut end = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let mut digits = false;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
        digits = true;
        end = i;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digits = true;
            end = i;
        }
        if digits && end < i {
            end = i;
        }
    }
    if !digits {
        return 0.0;
    }
    s[..end].parse::<f64>().unwrap_or(0.0)
}

/// A text value used as a number: only `0-9 . + -` after trimming spaces, as SQLite reads it.
fn text_as_number(s: &str) -> Option<f64> {
    let t = s.trim_matches(' ');
    if t.is_empty()
        || !t
            .bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'+' | b'-'))
    {
        return None;
    }
    Some(sqlite_real_prefix(t))
}

fn lower(s: &str) -> String {
    s.to_ascii_lowercase()
}

fn cmp(op: &str, a: f64, b: f64) -> bool {
    match op {
        "gt" => a > b,
        "gte" => a >= b,
        "lt" => a < b,
        "lte" => a <= b,
        "is" => a == b,
        "is_not" => a != b,
        _ => false,
    }
}

// ----- the SQL side -------------------------------------------------------------------------------------------------

fn pos(cond: &str) -> String {
    format!("COALESCE(({cond}), 0)")
}
fn neg(cond: &str) -> String {
    format!("NOT COALESCE(({cond}), 0)")
}

fn secs_since(col: &str) -> String {
    format!("(CAST(strftime('%s', ?) AS INTEGER) - CAST(strftime('%s', {col}) AS INTEGER))")
}

/// A WHERE fragment over `msg_contacts c` and its parameters, measured from now.
pub fn where_sql(rules: &RuleSet) -> (String, Vec<SqlValue>) {
    where_sql_at(rules, time::now_utc())
}

/// [`where_sql`] measured from a given moment (for tests).
pub fn where_sql_at(rules: &RuleSet, now: DateTime<Utc>) -> (String, Vec<SqlValue>) {
    if rules.rules.is_empty() {
        return ("1".into(), Vec::new());
    }
    let now_s = time::fmt(now);
    let mut parts = Vec::new();
    let mut params = Vec::new();
    for r in &rules.rules {
        let (sql, mut p) = rule_sql(r, &now_s);
        parts.push(format!("({sql})"));
        params.append(&mut p);
    }
    let joiner = if rules.is_any() { " OR " } else { " AND " };
    (format!("({})", parts.join(joiner)), params)
}

fn bool_cond(name: &str, now: &str, p: &mut Vec<SqlValue>) -> String {
    match name {
        "opted_out" => "c.opted_out_at IS NOT NULL".into(),
        "is_follower" => "COALESCE(c.is_follower, 0) = 1".into(),
        "has_email" => "c.email IS NOT NULL AND c.email <> ''".into(),
        "has_phone" => "c.phone IS NOT NULL AND c.phone <> ''".into(),
        "is_donor" => "c.donor_id IS NOT NULL OR c.donated_cents > 0".into(),
        _ => {
            p.push(SqlValue::Text(now.to_string()));
            format!(
                "c.opted_out_at IS NULL AND c.blocked_at IS NULL AND c.last_inbound_at IS NOT NULL AND {} < 86400",
                secs_since("c.last_inbound_at")
            )
        }
    }
}

fn rule_sql(r: &Rule, now: &str) -> (String, Vec<SqlValue>) {
    let mut p: Vec<SqlValue> = Vec::new();
    let op = r.op.as_str();
    let sql = match kind_of(&r.field) {
        FieldKind::Unknown => "0".into(),
        FieldKind::Var => match op {
            "is_not" | "has_not" | "is_not_set" => "1".into(),
            _ => "0".into(),
        },
        FieldKind::Bool(name) => {
            let cond = bool_cond(name, now, &mut p);
            let want = match op {
                "is" | "has" | "is_set" => Some(op == "is_set" || truthy(&r.value)),
                "is_not" | "has_not" | "is_not_set" => {
                    Some(op != "is_not_set" && !truthy(&r.value))
                }
                _ => None,
            };
            match want {
                Some(true) => pos(&cond),
                Some(false) => neg(&cond),
                None => {
                    p.clear();
                    "0".into()
                }
            }
        }
        FieldKind::Tag => {
            let vals = text_values(&r.value);
            let base = "SELECT 1 FROM msg_contact_tags ct JOIN msg_tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id";
            let any_of = |p: &mut Vec<SqlValue>, contains: bool| -> String {
                if vals.is_empty() {
                    return "0".into();
                }
                let ors: Vec<String> = vals
                    .iter()
                    .map(|v| {
                        p.push(SqlValue::Text(v.clone()));
                        if contains {
                            "instr(lower(t.name), lower(?)) > 0".to_string()
                        } else {
                            "lower(t.name) = lower(?)".to_string()
                        }
                    })
                    .collect();
                format!("EXISTS ({base} AND ({}))", ors.join(" OR "))
            };
            match op {
                "is" | "has" => any_of(&mut p, false),
                "contains" => any_of(&mut p, true),
                "is_not" | "has_not" => {
                    let c = any_of(&mut p, false);
                    neg(&c)
                }
                "is_set" => format!("EXISTS ({base})"),
                "is_not_set" => format!("NOT EXISTS ({base})"),
                _ => "0".into(),
            }
        }
        FieldKind::Text(tf) => {
            // The value expression (may need a parameter itself, for field paths).
            let mut col_params: Vec<SqlValue> = Vec::new();
            let col = match tf {
                TextField::Status => "c.status".to_string(),
                TextField::Source => "c.source".to_string(),
                TextField::AssignedTo => "c.assigned_to".to_string(),
                TextField::Zip => "c.zip".to_string(),
                TextField::Channel => "c.channel_id".to_string(),
                TextField::Field => {
                    let key = r.field.trim_start_matches("field.");
                    col_params.push(SqlValue::Text(format!("$.{key}")));
                    "CAST(json_extract(c.fields_json, ?) AS TEXT)".to_string()
                }
            };
            let vals = text_values(&r.value);
            let push_col = |p: &mut Vec<SqlValue>| p.extend(col_params.iter().cloned());
            let eq_any = |p: &mut Vec<SqlValue>| -> String {
                if vals.is_empty() {
                    return "0".into();
                }
                let ors: Vec<String> = vals
                    .iter()
                    .map(|v| {
                        if tf == TextField::Channel {
                            p.push(SqlValue::Text(v.clone()));
                            p.push(SqlValue::Text(v.clone()));
                            "(lower(c.channel_id) = lower(?) OR lower((SELECT ch.kind FROM msg_channels ch WHERE ch.id = c.channel_id)) = lower(?))".to_string()
                        } else {
                            push_col(p);
                            p.push(SqlValue::Text(v.clone()));
                            format!("lower({col}) = lower(?)")
                        }
                    })
                    .collect();
                format!("({})", ors.join(" OR "))
            };
            let contains_any = |p: &mut Vec<SqlValue>| -> String {
                if vals.is_empty() {
                    return "0".into();
                }
                let ors: Vec<String> = vals
                    .iter()
                    .map(|v| {
                        push_col(p);
                        p.push(SqlValue::Text(v.clone()));
                        format!("instr(lower({col}), lower(?)) > 0")
                    })
                    .collect();
                format!("({})", ors.join(" OR "))
            };
            match op {
                "is" => {
                    let c = eq_any(&mut p);
                    pos(&c)
                }
                "is_not" => {
                    let c = eq_any(&mut p);
                    neg(&c)
                }
                "has" | "contains" => {
                    let c = contains_any(&mut p);
                    pos(&c)
                }
                "has_not" => {
                    let c = contains_any(&mut p);
                    neg(&c)
                }
                "is_set" | "is_not_set" => {
                    push_col(&mut p);
                    push_col(&mut p);
                    let c = format!("{col} IS NOT NULL AND {col} <> ''");
                    if op == "is_set" {
                        pos(&c)
                    } else {
                        neg(&c)
                    }
                }
                "gt" | "gte" | "lt" | "lte" => match number(&r.value) {
                    Some(n) => {
                        let sym = match op {
                            "gt" => ">",
                            "gte" => ">=",
                            "lt" => "<",
                            _ => "<=",
                        };
                        let t = format!("trim({col}, ' ')");
                        // trim(...) appears three times.
                        push_col(&mut p);
                        push_col(&mut p);
                        push_col(&mut p);
                        p.push(SqlValue::Real(n));
                        pos(&format!(
                            "{t} <> '' AND {t} NOT GLOB '*[^0-9.+-]*' AND CAST({t} AS REAL) {sym} ?"
                        ))
                    }
                    None => "0".into(),
                },
                _ => "0".into(),
            }
        }
        FieldKind::Num(nf) => {
            let expr = match nf {
                NumField::Donated => "c.donated_cents".to_string(),
                NumField::LastInbound => format!("({} / 86400.0)", secs_since("c.last_inbound_at")),
                NumField::FirstSeen => format!("({} / 86400.0)", secs_since("c.first_seen_at")),
            };
            let needs_now = !matches!(nf, NumField::Donated);
            match op {
                "is_set" | "is_not_set" => {
                    if needs_now {
                        p.push(SqlValue::Text(now.to_string()));
                    }
                    let c = format!("{expr} IS NOT NULL");
                    if op == "is_set" {
                        pos(&c)
                    } else {
                        neg(&c)
                    }
                }
                "gt" | "gte" | "lt" | "lte" | "is" | "is_not" => match number(&r.value) {
                    Some(n) => {
                        let sym = match op {
                            "gt" => ">",
                            "gte" => ">=",
                            "lt" => "<",
                            "lte" => "<=",
                            "is" => "=",
                            _ => "<>",
                        };
                        if needs_now {
                            p.push(SqlValue::Text(now.to_string()));
                        }
                        p.push(SqlValue::Real(n));
                        pos(&format!("{expr} {sym} ?"))
                    }
                    None => "0".into(),
                },
                _ => "0".into(),
            }
        }
    };
    (sql, p)
}

// ----- the Rust side ------------------------------------------------------------------------------------------------

/// Everything `matches` needs about one person.
pub struct Subject<'a> {
    pub contact: &'a Contact,
    pub tags: &'a [String],
    pub channel_kind: Option<&'a str>,
}

/// Does this person match? `vars` is the flow run's variables (an object) or `json!({})`.
pub fn matches(c: &Connection, contact_id: &str, rules: &RuleSet, vars: &Value) -> Result<bool> {
    matches_at(c, contact_id, rules, vars, time::now_utc())
}

/// [`matches`] measured from a given moment (for tests).
pub fn matches_at(
    c: &Connection,
    contact_id: &str,
    rules: &RuleSet,
    vars: &Value,
    now: DateTime<Utc>,
) -> Result<bool> {
    let Some(contact) = contacts::get(c, contact_id)? else {
        return Ok(false);
    };
    let tags = contacts::tags(c, contact_id)?;
    let kind: Option<String> = c
        .query_row(
            "SELECT kind FROM msg_channels WHERE id = ?1",
            [&contact.channel_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(matches_subject(
        &Subject {
            contact: &contact,
            tags: &tags,
            channel_kind: kind.as_deref(),
        },
        rules,
        vars,
        now,
    ))
}

/// The pure check, for callers that already loaded the person.
pub fn matches_subject(s: &Subject<'_>, rules: &RuleSet, vars: &Value, now: DateTime<Utc>) -> bool {
    if rules.rules.is_empty() {
        return true;
    }
    let mut it = rules.rules.iter().map(|r| rule_matches(s, r, vars, now));
    if rules.is_any() {
        it.any(|b| b)
    } else {
        it.all(|b| b)
    }
}

fn days_since(t: Option<&str>, now: DateTime<Utc>) -> Option<f64> {
    t.and_then(time::parse)
        .map(|t| (now - t).num_seconds() as f64 / 86400.0)
}

fn json_text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(if *b { "1".into() } else { "0".into() }),
        other => Some(other.to_string()),
    }
}

fn text_rule(op: &str, value: &Value, actual: Option<&str>, channel_kind: Option<&str>) -> bool {
    let vals = text_values(value);
    let eq_any = || match actual {
        Some(a) => vals.iter().any(|v| {
            lower(a) == lower(v) || channel_kind.map(|k| lower(k) == lower(v)).unwrap_or(false)
        }),
        None => false,
    };
    let contains_any = || match actual {
        Some(a) => vals.iter().any(|v| lower(a).contains(&lower(v))),
        None => false,
    };
    match op {
        "is" => eq_any(),
        "is_not" => !eq_any(),
        "has" | "contains" => contains_any(),
        "has_not" => !contains_any(),
        "is_set" => actual.map(|a| !a.is_empty()).unwrap_or(false),
        "is_not_set" => !actual.map(|a| !a.is_empty()).unwrap_or(false),
        "gt" | "gte" | "lt" | "lte" => match (number(value), actual.and_then(text_as_number)) {
            (Some(n), Some(a)) => cmp(op, a, n),
            _ => false,
        },
        _ => false,
    }
}

fn rule_matches(s: &Subject<'_>, r: &Rule, vars: &Value, now: DateTime<Utc>) -> bool {
    let c = s.contact;
    let op = r.op.as_str();
    match kind_of(&r.field) {
        FieldKind::Unknown => false,
        FieldKind::Var => {
            let name = r.field.trim_start_matches("var.");
            let actual = vars.get(name).and_then(json_text);
            text_rule(op, &r.value, actual.as_deref(), None)
        }
        FieldKind::Bool(name) => {
            let cond = match name {
                "opted_out" => c.opted_out_at.is_some(),
                "is_follower" => c.is_follower == Some(true),
                "has_email" => c.email.as_deref().map(|e| !e.is_empty()).unwrap_or(false),
                "has_phone" => c.phone.as_deref().map(|e| !e.is_empty()).unwrap_or(false),
                "is_donor" => c.donor_id.is_some() || c.donated_cents > 0,
                _ => contacts::window(c, now).open,
            };
            match op {
                "is" | "has" => cond == truthy(&r.value),
                "is_set" => cond,
                "is_not" | "has_not" => cond != truthy(&r.value),
                "is_not_set" => !cond,
                _ => false,
            }
        }
        FieldKind::Tag => {
            let vals = text_values(&r.value);
            let has_any = vals
                .iter()
                .any(|v| s.tags.iter().any(|t| lower(t) == lower(v)));
            match op {
                "is" | "has" => has_any,
                "contains" => vals
                    .iter()
                    .any(|v| s.tags.iter().any(|t| lower(t).contains(&lower(v)))),
                "is_not" | "has_not" => !has_any,
                "is_set" => !s.tags.is_empty(),
                "is_not_set" => s.tags.is_empty(),
                _ => false,
            }
        }
        FieldKind::Text(tf) => {
            let field_val;
            let actual: Option<&str> = match tf {
                TextField::Status => Some(c.status.as_str()),
                TextField::Source => c.source.as_deref(),
                TextField::AssignedTo => c.assigned_to.as_deref(),
                TextField::Zip => c.zip.as_deref(),
                TextField::Channel => Some(c.channel_id.as_str()),
                TextField::Field => {
                    let key = r.field.trim_start_matches("field.");
                    field_val = c.fields.get(key).and_then(json_text);
                    field_val.as_deref()
                }
            };
            let kind = if tf == TextField::Channel {
                s.channel_kind
            } else {
                None
            };
            // Channel kind only counts for equality, as in SQL.
            if tf == TextField::Channel && !matches!(op, "is" | "is_not") {
                return text_rule(op, &r.value, actual, None);
            }
            text_rule(op, &r.value, actual, kind)
        }
        FieldKind::Num(nf) => {
            let actual = match nf {
                NumField::Donated => Some(c.donated_cents as f64),
                NumField::LastInbound => days_since(c.last_inbound_at.as_deref(), now),
                NumField::FirstSeen => days_since(Some(&c.first_seen_at), now),
            };
            match op {
                "is_set" => actual.is_some(),
                "is_not_set" => actual.is_none(),
                "gt" | "gte" | "lt" | "lte" | "is" | "is_not" => match (number(&r.value), actual) {
                    (Some(n), Some(a)) => cmp(op, a, n),
                    _ => false,
                },
                _ => false,
            }
        }
    }
}

/// How many people match.
pub fn count(c: &Connection, rules: &RuleSet) -> Result<i64> {
    let (w, p) = where_sql(rules);
    Ok(c.query_row(
        &format!("SELECT COUNT(*) FROM msg_contacts c WHERE {w}"),
        rusqlite::params_from_iter(p),
        |r| r.get(0),
    )?)
}

// ----- plain English ------------------------------------------------------------------------------------------------

fn list_words(vals: &[String], joiner: &str) -> String {
    match vals.len() {
        0 => "nothing".into(),
        1 => vals[0].clone(),
        _ => format!(
            "{} {joiner} {}",
            vals[..vals.len() - 1].join(", "),
            vals[vals.len() - 1]
        ),
    }
}

fn days_words(n: f64) -> String {
    if n == 1.0 {
        "1 day".into()
    } else {
        format!("{} days", trim_num(n))
    }
}

fn trim_num(n: f64) -> String {
    if n.fract() == 0.0 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn describe_rule(r: &Rule) -> String {
    let op = r.op.as_str();
    let vals = text_values(&r.value);
    let neg_op = matches!(op, "is_not" | "has_not" | "is_not_set");
    let yes = |b: bool| if b { "" } else { "not " };
    match kind_of(&r.field) {
        FieldKind::Bool(name) => {
            let on = match op {
                "is" | "has" => truthy(&r.value),
                "is_not" | "has_not" => !truthy(&r.value),
                "is_set" => true,
                "is_not_set" => false,
                _ => return "matches nobody".into(),
            };
            match name {
                "opted_out" => {
                    if on {
                        "opted out".into()
                    } else {
                        "not opted out".into()
                    }
                }
                "is_follower" => {
                    if on {
                        "follows us".into()
                    } else {
                        "does not follow us".into()
                    }
                }
                "has_email" => {
                    if on {
                        "has an email".into()
                    } else {
                        "has no email".into()
                    }
                }
                "has_phone" => {
                    if on {
                        "has a phone number".into()
                    } else {
                        "has no phone number".into()
                    }
                }
                "is_donor" => {
                    if on {
                        "has given".into()
                    } else {
                        "has not given".into()
                    }
                }
                _ => {
                    if on {
                        "can be messaged now".into()
                    } else {
                        "cannot be messaged now".into()
                    }
                }
            }
        }
        FieldKind::Tag => match op {
            "is" | "has" => format!("tagged {}", list_words(&vals, "or")),
            "is_not" | "has_not" => format!("not tagged {}", list_words(&vals, "or")),
            "contains" => format!("has a tag containing {}", list_words(&vals, "or")),
            "is_set" => "has any tag".into(),
            "is_not_set" => "has no tags".into(),
            _ => "matches nobody".into(),
        },
        FieldKind::Num(nf) => {
            let n = number(&r.value);
            let sym = match op {
                "gt" => "more than",
                "gte" => "at least",
                "lt" => "less than",
                "lte" => "at most",
                "is" => "exactly",
                "is_not" => "other than",
                "is_set" | "is_not_set" => "",
                _ => return "matches nobody".into(),
            };
            match nf {
                NumField::Donated => match (op, n) {
                    ("is_set", _) | ("is_not_set", _) => "gift total known".into(),
                    (_, Some(n)) => format!("has given {sym} {}", money::fmt(n.round() as i64)),
                    _ => "matches nobody".into(),
                },
                NumField::LastInbound => match (op, n) {
                    ("is_set", _) => "has messaged us".into(),
                    ("is_not_set", _) => "has never messaged us".into(),
                    (_, Some(n)) => format!("last wrote {sym} {} ago", days_words(n)),
                    _ => "matches nobody".into(),
                },
                NumField::FirstSeen => match (op, n) {
                    ("is_set", _) | ("is_not_set", _) => "first seen".into(),
                    (_, Some(n)) => format!("first seen {sym} {} ago", days_words(n)),
                    _ => "matches nobody".into(),
                },
            }
        }
        FieldKind::Text(tf) => {
            let label = match tf {
                TextField::Channel => "channel".to_string(),
                TextField::Status => "conversation".to_string(),
                TextField::Source => "came from".to_string(),
                TextField::AssignedTo => "assigned to".to_string(),
                TextField::Zip => "zip code".to_string(),
                TextField::Field => r.field.trim_start_matches("field.").replace('_', " "),
            };
            text_words(&label, op, &vals, neg_op, yes(!neg_op))
        }
        FieldKind::Var => {
            let label = r.field.trim_start_matches("var.").replace('_', " ");
            text_words(&label, op, &vals, neg_op, yes(!neg_op))
        }
        FieldKind::Unknown => "matches nobody".into(),
    }
}

fn text_words(label: &str, op: &str, vals: &[String], _neg: bool, _not: &str) -> String {
    match op {
        "is" => format!("{label} is {}", list_words(vals, "or")),
        "is_not" => format!("{label} is not {}", list_words(vals, "or")),
        "has" | "contains" => format!("{label} contains {}", list_words(vals, "or")),
        "has_not" => format!("{label} does not contain {}", list_words(vals, "or")),
        "is_set" => format!("{label} is filled in"),
        "is_not_set" => format!("{label} is empty"),
        "gt" => format!("{label} is more than {}", list_words(vals, "or")),
        "gte" => format!("{label} is at least {}", list_words(vals, "or")),
        "lt" => format!("{label} is less than {}", list_words(vals, "or")),
        "lte" => format!("{label} is at most {}", list_words(vals, "or")),
        _ => "matches nobody".into(),
    }
}

/// The rules in plain English, e.g. "Tagged volunteer and follows us". An empty rule set is "Everyone".
pub fn describe(rules: &RuleSet) -> String {
    if rules.rules.is_empty() {
        return "Everyone".into();
    }
    let parts: Vec<String> = rules.rules.iter().map(describe_rule).collect();
    let s = parts.join(if rules.is_any() { " or " } else { " and " });
    let mut ch = s.chars();
    match ch.next() {
        Some(f) => f.to_uppercase().collect::<String>() + ch.as_str(),
        None => s,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prefix_numbers_like_sqlite() {
        assert_eq!(sqlite_real_prefix("12.5"), 12.5);
        assert_eq!(sqlite_real_prefix("5-3"), 5.0);
        assert_eq!(sqlite_real_prefix(".5"), 0.5);
        assert_eq!(sqlite_real_prefix("-"), 0.0);
        assert_eq!(text_as_number("06510"), Some(6510.0));
        assert_eq!(text_as_number("abc"), None);
    }

    #[test]
    fn describes() {
        let rs = RuleSet::all(vec![
            Rule::new("tag", "is", json!("volunteer")),
            Rule::new("is_follower", "is", json!(true)),
        ]);
        assert_eq!(describe(&rs), "Tagged volunteer and follows us");
        assert_eq!(describe(&RuleSet::default()), "Everyone");
        let rs = RuleSet::any(vec![Rule::new("donated_cents", "gte", json!(5000))]);
        assert_eq!(describe(&rs), "Has given at least $50.00");
        assert!(validate(&RuleSet::all(vec![Rule::new("shoe_size", "is", json!(9))])).len() == 1);
    }
}
