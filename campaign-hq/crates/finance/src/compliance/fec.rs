//! A draft .fec file (Form 3) for the treasurer to check, validate and file in FECFile. Campaign HQ never files.
//!
//! The layout and the checks come from the FEC's own JSON schemas, vendored unchanged in `fec_schema/` (see its
//! README for where they came from and their licence). Each record is built as a JSON object keyed by the schema's
//! field names, checked against the schema (types, lengths, patterns, `required`, `const`, `enum`, ranges and the
//! `allOf`/`if`/`then` rules), then written in the schema's column order (`fec_spec.COL_SEQ`): fields joined by the
//! ASCII file separator (0x1C), lines ending CRLF, dates as YYYYMMDD and yes/no flags as "X" or empty, as the FEC's
//! FECfile Online serializer writes them.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::{Map, Value};

pub const FS: char = '\u{1c}';
pub const CRLF: &str = "\r\n";
pub const VERSION: &str = "8.3";

const FILES: &[(&str, &str)] = &[
    ("HDR", include_str!("fec_schema/HDR.json")),
    ("F3", include_str!("fec_schema/F3.json")),
    ("SchA", include_str!("fec_schema/SchA.json")),
    ("SchB", include_str!("fec_schema/SchB.json")),
    ("SchC", include_str!("fec_schema/SchC.json")),
    ("SchD", include_str!("fec_schema/SchD.json")),
    ("Text", include_str!("fec_schema/Text.json")),
    ("INDIVIDUAL_RECEIPT", include_str!("fec_schema/INDIVIDUAL_RECEIPT.json")),
    ("PARTY_RECEIPT", include_str!("fec_schema/PARTY_RECEIPT.json")),
    ("PAC_RECEIPT", include_str!("fec_schema/PAC_RECEIPT.json")),
];

fn schemas() -> &'static HashMap<&'static str, Value> {
    static S: OnceLock<HashMap<&'static str, Value>> = OnceLock::new();
    S.get_or_init(|| FILES.iter().map(|(n, t)| (*n, serde_json::from_str(t).expect("vendored FEC schema is JSON"))).collect())
}

pub fn schema(name: &str) -> &'static Value {
    schemas().get(name).unwrap_or_else(|| panic!("no vendored schema {name}"))
}

fn regex(p: &str) -> Option<regex::Regex> {
    static CACHE: OnceLock<std::sync::Mutex<HashMap<String, Option<regex::Regex>>>> = OnceLock::new();
    let m = CACHE.get_or_init(Default::default);
    let mut m = m.lock().unwrap();
    m.entry(p.to_string()).or_insert_with(|| regex::Regex::new(p).ok()).clone()
}

fn type_ok(t: &Value, v: &Value) -> bool {
    let one = |t: &str| match t {
        "string" => v.is_string(),
        "number" => v.is_number(),
        "integer" => v.as_i64().is_some(),
        "boolean" => v.is_boolean(),
        "null" => v.is_null(),
        "object" => v.is_object(),
        "array" => v.is_array(),
        _ => true,
    };
    match t {
        Value::String(s) => one(s),
        Value::Array(a) => a.iter().any(|x| x.as_str().is_some_and(one)),
        _ => true,
    }
}

/// Checks one value against one property's rules. Returns the problems in plain words.
fn check_prop(name: &str, p: &Value, v: &Value, out: &mut Vec<String>) {
    if let Some(t) = p.get("type") {
        if !type_ok(t, v) {
            out.push(format!("{name}: should be {}", t));
            return;
        }
    }
    if let Some(c) = p.get("const") {
        if v != c {
            out.push(format!("{name}: should be {c}"));
        }
    }
    if let Some(Value::Array(e)) = p.get("enum") {
        if !e.contains(v) {
            out.push(format!("{name}: {v} is not one of {}", Value::Array(e.clone())));
        }
    }
    if let Value::String(s) = v {
        let n = s.chars().count() as u64;
        if let Some(min) = p.get("minLength").and_then(Value::as_u64) {
            if n < min {
                out.push(format!("{name}: needs at least {min} characters"));
            }
        }
        if let Some(max) = p.get("maxLength").and_then(Value::as_u64) {
            if n > max {
                out.push(format!("{name}: at most {max} characters"));
            }
        }
        if let Some(pat) = p.get("pattern").and_then(Value::as_str).filter(|x| !x.is_empty()) {
            if let Some(re) = regex(pat) {
                if !re.is_match(s) {
                    out.push(format!("{name}: \"{s}\" doesn't fit the format"));
                }
            }
        }
    }
    if let Some(x) = v.as_f64() {
        if let Some(min) = p.get("minimum").and_then(Value::as_f64) {
            if x < min {
                out.push(format!("{name}: at least {min}"));
            }
        }
        if let Some(max) = p.get("maximum").and_then(Value::as_f64) {
            if x > max {
                out.push(format!("{name}: at most {max}"));
            }
        }
    }
}

/// Whether `obj` meets a sub-schema with only `properties` and `required` (used for `if`).
fn matches(sub: &Value, obj: &Map<String, Value>) -> bool {
    let mut probs = Vec::new();
    if let Some(Value::Array(req)) = sub.get("required") {
        if req.iter().any(|k| k.as_str().is_some_and(|k| !obj.contains_key(k))) {
            return false;
        }
    }
    if let Some(Value::Object(props)) = sub.get("properties") {
        for (k, p) in props {
            if let Some(v) = obj.get(k) {
                check_prop(k, p, v, &mut probs);
            }
        }
    }
    probs.is_empty()
}

fn apply(sub: &Value, obj: &Map<String, Value>, out: &mut Vec<String>, top: bool) {
    if let Some(Value::Array(req)) = sub.get("required") {
        for k in req.iter().filter_map(Value::as_str) {
            match obj.get(k) {
                None => out.push(format!("{k}: missing")),
                // A required field may be null only where its type allows it; the type check says so below.
                Some(_) => {}
            }
        }
    }
    if let Some(Value::Object(props)) = sub.get("properties") {
        for (k, p) in props {
            if let Some(v) = obj.get(k) {
                check_prop(k, p, v, out);
            }
        }
    }
    if top && sub.get("additionalProperties") == Some(&Value::Bool(false)) {
        if let Some(Value::Object(props)) = sub.get("properties") {
            for k in obj.keys() {
                if !props.contains_key(k) {
                    out.push(format!("{k}: not a field of this record"));
                }
            }
        }
    }
    if let Some(Value::Array(all)) = sub.get("allOf") {
        for rule in all {
            match (rule.get("if"), rule.get("then")) {
                (Some(i), Some(t)) => {
                    if matches(i, obj) {
                        apply(t, obj, out, false);
                    }
                }
                _ => apply(rule, obj, out, false),
            }
        }
    }
}

/// A null is an empty cell in the file: checked as a field that isn't there (so `required` catches it).
fn present(obj: &Map<String, Value>) -> Map<String, Value> {
    obj.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// Every problem with a record, checked against the named schema. Empty means it passes.
pub fn validate(name: &str, obj: &Map<String, Value>) -> Vec<String> {
    let mut out = Vec::new();
    apply(schema(name), &present(obj), &mut out, true);
    out
}

/// Only the field rules (types, lengths, patterns), not `required`: for schedules whose transaction-type schema is not
/// vendored (the schedule layout's own `required` list names both person and organization fields).
pub fn validate_fields(name: &str, obj: &Map<String, Value>) -> Vec<String> {
    let obj = &present(obj);
    let mut out = Vec::new();
    if let Some(Value::Object(props)) = schema(name).get("properties") {
        for (k, p) in props {
            if let Some(v) = obj.get(k) {
                check_prop(k, p, v, &mut out);
            }
        }
    }
    out
}

fn is_date_prop(p: &Value) -> bool {
    p.get("pattern").and_then(Value::as_str) == Some("^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
}

/// One line of the file, in the layout schema's column order.
pub fn row(layout: &str, obj: &Map<String, Value>) -> String {
    let props = schema(layout).get("properties").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut cols: HashMap<u64, (&str, &Value)> = HashMap::new();
    for (k, p) in &props {
        if let Some(n) = p.get("fec_spec").and_then(|s| s.get("COL_SEQ")).and_then(Value::as_u64) {
            cols.insert(n, (k.as_str(), p));
        }
    }
    let last = cols.keys().copied().max().unwrap_or(0);
    let mut cells = Vec::with_capacity(last as usize);
    for i in 1..=last {
        let cell = match cols.get(&i) {
            Some((k, p)) => cell(obj.get(*k).unwrap_or(&Value::Null), is_date_prop(p)),
            None => String::new(),
        };
        cells.push(cell);
    }
    cells.join(&FS.to_string())
}

fn cell(v: &Value, date: bool) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "X".into() } else { String::new() },
        Value::Number(n) => {
            // Money goes out with two decimals, like the FEC's own files.
            match n.as_f64() {
                Some(x) if n.as_i64().is_none() || n.to_string().contains('.') => format!("{x:.2}"),
                _ => n.to_string(),
            }
        }
        Value::String(s) => {
            let s = clean_text(s);
            if date { s.replace('-', "") } else { s }
        }
        other => other.to_string(),
    }
}

/// Text the file can carry: printable ASCII only (the FEC's patterns are `[ -~]`), no separators or line breaks.
pub fn clean_text(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ä' | 'ã' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ñ' => 'n',
            'Á' | 'À' | 'Â' | 'Ä' => 'A',
            'É' | 'È' => 'E',
            'Ñ' => 'N',
            '\u{2019}' | '\u{2018}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            '\u{2013}' | '\u{2014}' => '-',
            c if (' '..='~').contains(&c) => c,
            _ => ' ',
        })
        .collect::<String>()
        .trim()
        .to_string()
}

/// Dollars from cents, as a JSON number with two decimals.
pub fn amount(cents: i64) -> Value {
    serde_json::Number::from_f64(cents as f64 / 100.0).map(Value::Number).unwrap_or(Value::Null)
}

/// A string field, or null when empty, cut to the schema's length.
pub fn text(s: &str, max: usize) -> Value {
    let t: String = clean_text(s).chars().take(max).collect();
    if t.is_empty() { Value::Null } else { Value::String(t) }
}

/// One record ready to write, with what the checks found.
#[derive(Clone, Debug)]
pub struct Record {
    pub layout: &'static str,
    pub check: &'static str,
    pub full: bool,
    pub obj: Map<String, Value>,
}

impl Record {
    pub fn problems(&self) -> Vec<String> {
        if self.full { validate(self.check, &self.obj) } else { validate_fields(self.check, &self.obj) }
    }
}

/// Joins the records into the file's text.
pub fn write(records: &[Record]) -> String {
    let mut s = String::new();
    for r in records {
        s.push_str(&row(r.layout, &r.obj));
        s.push_str(CRLF);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn every_vendored_schema_loads_and_has_columns() {
        for (n, _) in FILES {
            let s = schema(n);
            assert!(s["properties"].as_object().unwrap().len() > 3, "{n}");
        }
        // The column order is the schema's: HDR has 8 columns, F3 93.
        assert_eq!(row("HDR", &Map::new()).matches(FS).count(), 7);
        assert_eq!(row("F3", &Map::new()).matches(FS).count(), 92);
        assert_eq!(row("SchA", &Map::new()).matches(FS).count(), 44);
    }

    #[test]
    fn the_validator_follows_the_schemas() {
        let hdr = obj(json!({ "record_type": "HDR", "ef_type": "FEC", "fec_version": "8.3", "soft_name": "Campaign HQ", "soft_ver": "1.0", "rpt_id": null, "rpt_number": null, "hdrcomment": null }));
        assert_eq!(validate("HDR", &hdr), Vec::<String>::new());
        let mut bad = hdr.clone();
        bad.insert("ef_type".into(), json!("XYZ"));
        bad.insert("fec_version".into(), json!("eight"));
        bad.insert("other".into(), json!(1));
        let p = validate("HDR", &bad);
        assert!(p.iter().any(|x| x.starts_with("ef_type")) && p.iter().any(|x| x.starts_with("fec_version")) && p.iter().any(|x| x.starts_with("other")), "{p:?}");
        // INDIVIDUAL_RECEIPT: employer and occupation become required once the aggregate passes $200.01.
        let mut sa = obj(json!({
            "form_type": "SA11AI", "filer_committee_id_number": "C00123456", "transaction_type_identifier": "INDIVIDUAL_RECEIPT",
            "transaction_id": "SA1", "entity_type": "IND", "contributor_last_name": "Lee", "contributor_first_name": "Pat",
            "contributor_street_1": "1 Main St", "contributor_city": "Denver", "contributor_state": "CO", "contributor_zip": "80202",
            "contribution_date": "2026-03-01", "contribution_amount": 150.0, "contribution_aggregate": 150.0, "aggregation_group": "GENERAL",
            "election_code": "P2026", "contributor_employer": null, "contributor_occupation": null
        }));
        assert_eq!(validate("INDIVIDUAL_RECEIPT", &sa), Vec::<String>::new());
        sa.insert("contribution_aggregate".into(), json!(250.0));
        let p = validate("INDIVIDUAL_RECEIPT", &sa);
        assert!(p.iter().any(|x| x.starts_with("contributor_employer")), "{p:?}");
        sa.insert("contributor_employer".into(), json!("School"));
        sa.insert("contributor_occupation".into(), json!("Teacher"));
        assert_eq!(validate("INDIVIDUAL_RECEIPT", &sa), Vec::<String>::new());
        sa.insert("entity_type".into(), json!("ORG"));
        sa.insert("contributor_zip".into(), json!("1234567890"));
        let p = validate("INDIVIDUAL_RECEIPT", &sa);
        assert!(p.iter().any(|x| x.starts_with("entity_type")) && p.iter().any(|x| x.starts_with("contributor_zip")), "{p:?}");
    }

    #[test]
    fn cells_are_written_the_fec_way() {
        assert_eq!(cell(&json!("2026-03-01"), true), "20260301");
        assert_eq!(cell(&json!(true), false), "X");
        assert_eq!(cell(&json!(false), false), "");
        assert_eq!(cell(&json!(150.0), false), "150.00");
        assert_eq!(cell(&amount(12_345), false), "123.45");
        assert_eq!(cell(&json!("Jos\u{e9} N\u{fa}\u{f1}ez\u{1c}\r\n"), false), "Jose Nunez");
        assert_eq!(text("", 5), Value::Null);
        assert_eq!(text("abcdefgh", 5), json!("abcde"));
    }
}
