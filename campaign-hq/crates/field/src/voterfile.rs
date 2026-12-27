//! The voter file and vote history: presets, column guessing, and the streaming import.
//!
//! **The Colorado preset is a guess.** The Secretary of State sells the statewide voter list (EX-003) and the Master
//! Voter History (EX-002) for about $50 each. Their exact column layouts were not available when this was written, so
//! the names below come from public descriptions of the files (full name, residential address in parts, party and
//! affiliation date, phone if given, year of birth, precinct and districts; history by voter ID, election date, type
//! and how they voted) written the way Colorado's exports are usually described (`VOTER_ID`, `RESIDENTIAL_ADDRESS`,
//! `BIRTH_YEAR`, ...). Every guess is shown on the mapping screen, where a person fixes any column that is wrong, and
//! the fixed mapping is remembered for files with the same columns.
//!
//! The import reads the file as a stream (a 4 million row statewide file never sits in memory), writes 5,000 rows per
//! transaction and reports progress through the job. A newer copy of the list updates each voter by voter ID: what
//! changed is kept in `fld_voter_changes`, voters who come back are marked back, and voters in the file's counties
//! (or ZIP codes, when there is no county column) who are no longer in it are marked removed, never deleted.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufReader, Read};
use std::path::{Path as FsPath, PathBuf};

use chrono::Datelike;
use hq_core::prelude::*;
use hq_imports::detect::{self, Mapping};
use hq_imports::ingest::{self, Known, PersonKeys};
use sha2::{Digest, Sha256};

/// What a file holds.
pub const KINDS: &[(&str, &str)] = &[("voters", "Voter list (one row per voter)"), ("history", "Vote history (one row per voter per election)")];

/// The ready-made layouts.
pub const PRESETS: &[(&str, &str, &str)] = &[
    ("co_voters", "voters", "Colorado statewide voter list (EX-003)"),
    ("co_history", "history", "Colorado Master Voter History (EX-002)"),
    ("generic_voters", "voters", "Another state's voter list"),
    ("generic_history", "history", "Another state's vote history"),
];

/// The columns a voter list can fill: (id, label, normalised header names that mean it).
pub const VOTER_FIELDS: &[(&str, &str, &[&str])] = &[
    ("voter_id", "Voter ID", &["voterid", "registrationnumber", "regnum", "voterregistrationnumber", "sosvoterid", "stateid", "voternumber", "voterregnum", "id"]),
    ("first_name", "First name", &["firstname", "first", "fname", "givenname"]),
    ("middle_name", "Middle name", &["middlename", "middle", "mname"]),
    ("last_name", "Last name", &["lastname", "last", "lname", "surname"]),
    ("suffix", "Name suffix", &["namesuffix", "suffix", "suffixname"]),
    ("full_name", "Full name", &["votername", "fullname", "name"]),
    ("house_num", "House number", &["housenum", "housenumber", "streetnumber", "stnum", "addressnumber", "resstreetnumber", "residentialhousenumber"]),
    ("house_suffix", "House number suffix", &["housesuffix", "housenumsuffix", "housenumbersuffix"]),
    ("pre_dir", "Street direction before", &["predir", "predirection", "streetpredirection", "prefixdirection"]),
    ("street_name", "Street name", &["streetname", "street", "resstreetname", "residentialstreetname"]),
    ("street_type", "Street type (St, Ave)", &["streettype", "streetsuffix", "suffixtype"]),
    ("post_dir", "Street direction after", &["postdir", "postdirection", "streetpostdirection", "suffixdirection"]),
    ("unit_type", "Unit type (Apt)", &["unittype", "aptunittype"]),
    ("unit_num", "Unit number", &["unitnum", "unitnumber", "unit", "apt", "aptnum", "apartment", "aptunitnumber"]),
    ("address", "Whole street address", &["residentialaddress", "residenceaddress", "resaddress", "address", "address1", "streetaddress", "residentialaddressline1"]),
    ("city", "City or town", &["residentialcity", "rescity", "city", "residencecity", "town"]),
    ("zip", "ZIP code", &["residentialzipcode", "residentialzip", "reszip", "zip", "zipcode", "zip5", "residencezip"]),
    ("county", "County", &["county", "countyname", "countydesc"]),
    ("precinct", "Precinct", &["precinct", "precinctname", "precinctcode", "pct", "precinctnumber", "precinctid"]),
    ("house_district", "State house district", &["statehouse", "statehousedistrict", "housedistrict", "hd", "staterepdistrict"]),
    ("senate_district", "State senate district", &["statesenate", "statesenatedistrict", "senatedistrict", "sd"]),
    ("congressional", "Congressional district", &["congressional", "congressionaldistrict", "cd", "congress"]),
    ("party", "Party", &["party", "partyaffiliation", "partycode", "politicalparty", "partyname"]),
    ("birth_year", "Year of birth", &["birthyear", "yob", "yearofbirth"]),
    ("birth_date", "Date of birth", &["birthdate", "dob", "dateofbirth"]),
    ("gender", "Gender", &["gender", "sex"]),
    ("phone", "Phone", &["phonenum", "phone", "phonenumber", "telephone"]),
    ("status", "Voter status", &["voterstatus", "status", "statuscode", "registrationstatus"]),
    ("reg_date", "Registration date", &["registrationdate", "regdate", "dateregistered"]),
];

/// The columns a vote history file can fill.
pub const HISTORY_FIELDS: &[(&str, &str, &[&str])] = &[
    ("voter_id", "Voter ID", &["voterid", "registrationnumber", "regnum", "voterregistrationnumber", "sosvoterid", "stateid", "id"]),
    ("election_date", "Election date", &["electiondate", "date", "dateofelection", "electiondt"]),
    ("election_type", "Election type", &["electiontype", "type", "electioncategory"]),
    ("election_desc", "Election name", &["electiondescription", "electionname", "election", "electiondesc"]),
    ("method", "How they voted", &["votingmethod", "votemethod", "method", "ballottype", "howvoted"]),
    ("party", "Ballot party", &["party", "partycode", "ballotparty", "votedparty"]),
];

/// The Colorado list's columns as we expect them (a guess; see the module notes). Used to recognise the file and to
/// say on the mapping screen which preset it looks like.
pub const CO_VOTER_HEADERS: &[&str] = &[
    "VOTER_ID", "COUNTY_CODE", "COUNTY", "LAST_NAME", "FIRST_NAME", "MIDDLE_NAME", "NAME_SUFFIX", "VOTER_NAME", "STATUS_CODE",
    "PRECINCT_NAME", "ADDRESS_LIBRARY_ID", "HOUSE_NUM", "HOUSE_SUFFIX", "PRE_DIR", "STREET_NAME", "STREET_TYPE", "POST_DIR",
    "UNIT_TYPE", "UNIT_NUM", "RESIDENTIAL_ADDRESS", "RESIDENTIAL_CITY", "RESIDENTIAL_STATE", "RESIDENTIAL_ZIP_CODE",
    "RESIDENTIAL_ZIP_PLUS", "EFFECTIVE_DATE", "REGISTRATION_DATE", "STATUS", "STATUS_REASON", "BIRTH_YEAR", "GENDER",
    "PRECINCT", "SPLIT", "VOTER_STATUS_ID", "PARTY", "PARTY_AFFILIATION_DATE", "PHONE_NUM", "MAIL_ADDR1", "MAIL_CITY",
    "MAIL_STATE", "MAIL_ZIP_CODE", "CONGRESSIONAL", "STATE_SENATE", "STATE_HOUSE",
];
pub const CO_HISTORY_HEADERS: &[&str] =
    &["VOTER_ID", "ELECTION_TYPE", "ELECTION_DATE", "ELECTION_DESCRIPTION", "VOTING_METHOD", "PARTY", "COUNTY_NAME"];

pub fn fields_for(kind: &str) -> &'static [(&'static str, &'static str, &'static [&'static str])] {
    if kind == "history" {
        HISTORY_FIELDS
    } else {
        VOTER_FIELDS
    }
}

pub fn preset_label(id: &str) -> &'static str {
    PRESETS.iter().find(|p| p.0 == id).map(|p| p.2).unwrap_or("Another state's voter list")
}

/// Guesses the mapping for a kind: exact header names first, then a header that contains a field's word.
pub fn guess_mapping(kind: &str, headers: &[String]) -> Mapping {
    let normed: Vec<String> = headers.iter().map(|h| detect::norm(h)).collect();
    let mut used = vec![false; headers.len()];
    let mut m = Mapping::new();
    for (id, _, names) in fields_for(kind) {
        for want in names.iter() {
            if let Some(i) = (0..normed.len()).find(|&i| !used[i] && normed[i] == *want) {
                used[i] = true;
                m.insert(id.to_string(), headers[i].clone());
                break;
            }
        }
    }
    let loose: &[(&str, &[&str])] = if kind == "history" {
        &[("voter_id", &["voterid"]), ("election_date", &["electiondate", "date"])]
    } else {
        &[("voter_id", &["voterid", "regnum"]), ("zip", &["zip"]), ("party", &["party"]), ("precinct", &["precinct"]), ("phone", &["phone"])]
    };
    for (id, words) in loose {
        if m.contains_key(*id) {
            continue;
        }
        if let Some(i) = (0..normed.len()).find(|&i| !used[i] && words.iter().any(|w| normed[i].contains(w))) {
            used[i] = true;
            m.insert(id.to_string(), headers[i].clone());
        }
    }
    // A whole address line and its parts both found: the parts win, the line stays as the label.
    m
}

/// What a file looks like: (kind, preset).
pub fn guess_kind(headers: &[String]) -> (&'static str, &'static str) {
    let normed: HashSet<String> = headers.iter().map(|h| detect::norm(h)).collect();
    let has = |n: &str| normed.contains(n);
    let history = (has("electiondate") || has("electiontype") || has("votingmethod")) && !has("lastname") && !has("streetname");
    let co = |list: &[&str]| list.iter().filter(|h| normed.contains(&detect::norm(h))).count() * 2 >= list.len().min(8);
    if history {
        let co_hits = CO_HISTORY_HEADERS.iter().filter(|h| normed.contains(&detect::norm(h))).count();
        ("history", if co_hits >= 4 { "co_history" } else { "generic_history" })
    } else {
        let co_hits = CO_VOTER_HEADERS.iter().filter(|h| normed.contains(&detect::norm(h))).count();
        let _ = co;
        ("voters", if co_hits >= 12 { "co_voters" } else { "generic_voters" })
    }
}

/// Problems that stop an import (plain words).
pub fn problems(kind: &str, m: &Mapping) -> Vec<&'static str> {
    let mut p = Vec::new();
    if !m.contains_key("voter_id") {
        p.push("Pick the column with each voter's ID number. Re-imports use it to update the same voter.");
    }
    if kind == "history" {
        if !m.contains_key("election_date") {
            p.push("Pick the election date column.");
        }
    } else {
        if !(m.contains_key("last_name") || m.contains_key("full_name")) {
            p.push("Pick the last name (or full name) column.");
        }
        if !(m.contains_key("address") || m.contains_key("street_name")) {
            p.push("Pick the street address column (or the street name and house number).");
        }
    }
    p
}

// ------------------------------------------------------------------------------------------------- reading

/// Where uploads are kept.
pub fn uploads_dir(state: &AppState) -> PathBuf {
    state.cfg.data_dir.join("field").join("uploads")
}

/// The delimiter that splits the header line into the most columns.
pub fn delimiter(first_line: &str) -> u8 {
    let mut best = (b',', 0usize);
    for d in [b',', b'\t', b'|', b';'] {
        let n = first_line.matches(d as char).count();
        if n > best.1 {
            best = (d, n);
        }
    }
    best.0
}

fn decode_cell(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) => s.trim().to_string(),
        Err(_) => hq_imports::text::windows_1252(b).trim().to_string(),
    }
}

/// The header row and the first few rows, for the mapping screen.
pub fn sniff(path: &FsPath, rows: usize) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let mut f = std::fs::File::open(path).map_err(|_| "We could not open that file.".to_string())?;
    let mut buf = vec![0u8; 512 * 1024];
    let mut n = 0;
    loop {
        let r = f.read(&mut buf[n..]).map_err(|_| "We could not read that file.".to_string())?;
        if r == 0 {
            break;
        }
        n += r;
        if n == buf.len() {
            break;
        }
    }
    buf.truncate(n);
    if buf.starts_with(b"PK\x03\x04") {
        return Err("That is an Excel file. Voter files are big, so please save it as CSV (or use the text file the state sent) and try again.".into());
    }
    if n == buf.capacity() || n == 512 * 1024 {
        if let Some(cut) = buf.iter().rposition(|&b| b == b'\n') {
            buf.truncate(cut + 1);
        }
    }
    let t = hq_imports::table::read("voters.csv", &buf)?;
    Ok((t.headers, t.rows.into_iter().take(rows).collect()))
}

/// Reads every row after the header, calling `f(row, bytes_read)`. Stops at the first error `f` returns.
pub fn for_each_row(path: &FsPath, mut f: impl FnMut(&[String], u64) -> Result<()>) -> Result<Vec<String>> {
    let file = std::fs::File::open(path).map_err(|_| invalid("We could not open the uploaded file. Please upload it again."))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    // The first line decides the delimiter; a UTF-8 byte order mark is skipped.
    let mut head = Vec::new();
    {
        use std::io::BufRead;
        reader.read_until(b'\n', &mut head)?;
    }
    let head_s = decode_cell(head.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&head));
    let d = delimiter(&head_s);
    let headers: Vec<String> = csv::ReaderBuilder::new()
        .delimiter(d)
        .has_headers(false)
        .from_reader(head_s.as_bytes())
        .byte_records()
        .next()
        .and_then(|r| r.ok())
        .map(|r| r.iter().map(|c| decode_cell(c).trim_matches('"').to_string()).collect())
        .unwrap_or_default();
    let mut rdr = csv::ReaderBuilder::new().delimiter(d).has_headers(false).flexible(true).from_reader(reader);
    let start = head.len() as u64;
    let mut rec = csv::ByteRecord::new();
    let mut row: Vec<String> = Vec::with_capacity(headers.len());
    loop {
        match rdr.read_byte_record(&mut rec) {
            Ok(false) => break,
            Ok(true) => {}
            Err(_) => return Err(invalid("Part of the file could not be read as CSV. Save it again as CSV and try once more.")),
        }
        row.clear();
        row.extend(rec.iter().map(decode_cell));
        if row.iter().all(|c| c.is_empty()) {
            continue;
        }
        f(&row, start + rec.position().map(|p| p.byte()).unwrap_or(0))?;
    }
    Ok(headers)
}

// ------------------------------------------------------------------------------------------------- one voter

/// One voter as the file gives them, cleaned.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct VoterRec {
    pub voter_id: String,
    pub first: Option<String>,
    pub middle: Option<String>,
    pub last: Option<String>,
    pub suffix: Option<String>,
    pub house_num: Option<i64>,
    pub house_text: Option<String>,
    pub street: Option<String>,
    pub unit: Option<String>,
    pub city: Option<String>,
    pub zip: Option<String>,
    pub county: Option<String>,
    pub precinct: Option<String>,
    pub house_district: Option<String>,
    pub senate_district: Option<String>,
    pub congressional: Option<String>,
    pub party: String,
    pub party_raw: Option<String>,
    pub birth_year: Option<i64>,
    pub gender: Option<String>,
    pub phone: Option<String>,
    pub status: Option<String>,
    pub reg_date: Option<String>,
}

fn some(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// "JUNIPER BEND" -> "Juniper Bend"; keeps "NE", "SW" and the like in capitals.
pub fn title_case(s: &str) -> String {
    s.split_whitespace()
        .map(|w| {
            let up = w.to_uppercase();
            if matches!(up.as_str(), "N" | "S" | "E" | "W" | "NE" | "NW" | "SE" | "SW") || w.chars().any(|c| c.is_ascii_digit()) {
                return up;
            }
            // Capital at the start, after a hyphen (Smith-Jones) and after a leading O' or D' (O'Brien).
            let mut out = String::new();
            let mut up_next = true;
            for (i, ch) in w.to_lowercase().chars().enumerate() {
                if up_next {
                    out.extend(ch.to_uppercase());
                } else {
                    out.push(ch);
                }
                up_next = ch == '-' || (i == 1 && matches!(ch, '\'' | '\u{2019}'));
            }
            out
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Party codes: DEM, REP, UAF (unaffiliated), LIB, GRN, OTH.
pub fn party_code(raw: &str) -> &'static str {
    let t = raw.trim().to_uppercase();
    match t.as_str() {
        "DEM" | "D" | "DEMOCRAT" | "DEMOCRATIC" | "DEMOCRATIC PARTY" => "DEM",
        "REP" | "R" | "REPUBLICAN" | "REPUBLICAN PARTY" | "GOP" => "REP",
        "UAF" | "U" | "UNA" | "UNAFFILIATED" | "NPA" | "NO PARTY" | "NONE" | "IND" | "INDEPENDENT" | "NON" | "NP" | "UNAFFILIATED VOTER" => "UAF",
        "LBR" | "LIB" | "L" | "LIBERTARIAN" => "LIB",
        "GRN" | "G" | "GREEN" | "GREEN PARTY" => "GRN",
        "" => "UAF",
        _ => "OTH",
    }
}

pub const PARTIES: &[(&str, &str)] =
    &[("DEM", "Democrat"), ("UAF", "Unaffiliated"), ("REP", "Republican"), ("LIB", "Libertarian"), ("GRN", "Green"), ("OTH", "Another party")];

pub fn party_label(code: &str) -> &'static str {
    PARTIES.iter().find(|p| p.0 == code).map(|p| p.1).unwrap_or("Another party")
}

/// "123 N Main St Apt 4" -> (123, "123", "N Main St", "Apt 4").
pub fn split_address(line: &str) -> (Option<i64>, Option<String>, Option<String>, Option<String>) {
    let line = line.trim();
    if line.is_empty() {
        return (None, None, None, None);
    }
    let mut rest = line.to_string();
    let mut unit = None;
    let upper = rest.to_uppercase();
    for key in [" APT ", " UNIT ", " # ", " STE ", " SUITE ", " LOT ", " TRLR ", " SPC "] {
        if let Some(i) = upper.find(key) {
            unit = some(&title_case(&rest[i + 1..]));
            rest = rest[..i].to_string();
            break;
        }
    }
    if unit.is_none() {
        if let Some(i) = rest.find('#') {
            unit = some(&format!("#{}", rest[i + 1..].trim()));
            rest = rest[..i].to_string();
        }
    }
    let mut parts = rest.split_whitespace();
    let first = parts.next().unwrap_or("");
    let digits: String = first.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return (None, None, some(&title_case(&rest)), unit);
    }
    let street: Vec<&str> = parts.collect();
    (digits.parse().ok(), Some(first.to_uppercase()), some(&title_case(&street.join(" "))), unit)
}

fn year_of(s: &str) -> Option<i64> {
    // The first run of four digits between 1900 and 2100.
    let b = s.as_bytes();
    for i in 0..b.len().saturating_sub(3) {
        if b[i..i + 4].iter().all(|c| c.is_ascii_digit()) {
            let y: i64 = s[i..i + 4].parse().ok()?;
            if (1900..2100).contains(&y) {
                return Some(y);
            }
        }
    }
    None
}

impl VoterRec {
    /// Reads one row. `None` when the row has no voter ID.
    pub fn from_row(headers: &[String], m: &Mapping, cols: &Cols, row: &[String]) -> Option<VoterRec> {
        let _ = (headers, m);
        let get = |f: &str| cols.get(f).and_then(|&i| row.get(i)).and_then(|s| some(s));
        let voter_id = get("voter_id")?;
        let (mut first, mut last) = (get("first_name"), get("last_name"));
        if first.is_none() && last.is_none() {
            if let Some(full) = get("full_name") {
                let (f, l) = ingest::split_name(&full);
                first = f;
                last = l;
            }
        }
        let tc = |o: Option<String>| o.map(|s| title_case(&s));
        // The address: the parts when the file has them, else the whole line split up.
        let (mut house_num, mut house_text, mut street, mut unit) = (None, None, None, None);
        if let Some(name) = get("street_name") {
            let hn = get("house_num").unwrap_or_default();
            let digits: String = hn.chars().take_while(|c| c.is_ascii_digit()).collect();
            house_num = digits.parse().ok();
            let suffix = get("house_suffix").unwrap_or_default();
            house_text = some(&format!("{hn}{}", if suffix.is_empty() { String::new() } else { format!(" {suffix}") }).to_uppercase());
            let joined = [get("pre_dir"), Some(name), get("street_type"), get("post_dir")].into_iter().flatten().collect::<Vec<_>>().join(" ");
            street = some(&title_case(&joined));
            unit = match (get("unit_type"), get("unit_num")) {
                (Some(t), Some(n)) => Some(title_case(&format!("{t} {n}"))),
                (None, Some(n)) => Some(if n.chars().all(|c| c.is_ascii_alphanumeric()) { format!("Unit {}", n.to_uppercase()) } else { n }),
                _ => None,
            };
        }
        if street.is_none() {
            if let Some(line) = get("address") {
                let (n, t, s, u) = split_address(&line);
                house_num = n;
                house_text = t;
                street = s;
                unit = u.or(unit);
            }
        }
        let party_raw = get("party");
        let birth_year = get("birth_year").and_then(|y| year_of(&y)).or_else(|| get("birth_date").and_then(|d| year_of(&d)));
        Some(VoterRec {
            voter_id: voter_id.trim_start_matches('\u{feff}').to_string(),
            first: tc(first),
            middle: tc(get("middle_name")),
            last: tc(last),
            suffix: get("suffix"),
            house_num,
            house_text,
            street,
            unit,
            city: tc(get("city")),
            zip: get("zip").and_then(|z| ingest::zip5(&z)),
            county: tc(get("county")),
            precinct: get("precinct"),
            house_district: get("house_district"),
            senate_district: get("senate_district"),
            congressional: get("congressional"),
            party: party_code(party_raw.as_deref().unwrap_or("")).to_string(),
            party_raw,
            birth_year,
            gender: get("gender").map(|g| g.to_uppercase().chars().take(1).collect()),
            phone: get("phone").and_then(|p| ingest::phone10(&p)),
            status: get("status").map(|s| title_case(&s)),
            reg_date: get("reg_date"),
        })
    }

    pub fn street_key(&self) -> Option<String> {
        self.street.as_ref().map(|s| s.to_lowercase())
    }

    /// One key per door: ZIP, street, house number and unit. Voters with no street address get a key of their own.
    pub fn household_key(&self) -> String {
        match &self.street {
            Some(s) => format!(
                "{}|{}|{}|{}",
                self.zip.clone().unwrap_or_default(),
                s.to_lowercase(),
                self.house_text.clone().unwrap_or_default().to_lowercase(),
                self.unit.clone().unwrap_or_default().to_lowercase()
            ),
            None => format!("none|{}", self.voter_id),
        }
    }

    /// "12 Juniper Bend Rd, Unit 4".
    pub fn address_line(&self) -> Option<String> {
        let street = self.street.as_ref()?;
        let mut s = match &self.house_text {
            Some(h) => format!("{h} {street}"),
            None => street.clone(),
        };
        if let Some(u) = &self.unit {
            s.push_str(", ");
            s.push_str(u);
        }
        Some(s)
    }

    fn values(&self) -> Vec<(&'static str, Option<String>)> {
        vec![
            ("first_name", self.first.clone()),
            ("middle_name", self.middle.clone()),
            ("last_name", self.last.clone()),
            ("suffix", self.suffix.clone()),
            ("address", self.address_line()),
            ("city", self.city.clone()),
            ("zip", self.zip.clone()),
            ("county", self.county.clone()),
            ("precinct", self.precinct.clone()),
            ("house_district", self.house_district.clone()),
            ("senate_district", self.senate_district.clone()),
            ("congressional", self.congressional.clone()),
            ("party", Some(self.party.clone())),
            ("birth_year", self.birth_year.map(|y| y.to_string())),
            ("gender", self.gender.clone()),
            ("phone", self.phone.clone()),
            ("status", self.status.clone()),
            ("reg_date", self.reg_date.clone()),
        ]
    }

    pub fn hash(&self) -> String {
        let mut h = Sha256::new();
        for (_, v) in self.values() {
            h.update(v.unwrap_or_default().as_bytes());
            h.update([0x1f]);
        }
        hex::encode(&h.finalize()[..12])
    }
}

/// Field id -> column number, worked out once per file.
pub type Cols = HashMap<String, usize>;

pub fn cols_for(kind: &str, headers: &[String], m: &Mapping) -> Cols {
    let mut out = Cols::new();
    for (id, _, _) in fields_for(kind) {
        if let Some(i) = detect::col(headers, m, id) {
            out.insert(id.to_string(), i);
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------- the import

/// What one import did.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Counts {
    pub rows: i64,
    pub new: i64,
    pub changed: i64,
    pub same: i64,
    pub back: i64,
    pub removed: i64,
    pub skipped: i64,
    /// Voters tied to a donor or inbox contact by this import.
    pub linked: i64,
    /// History lines added or updated, and elections seen.
    pub votes: i64,
    pub elections: i64,
}

/// Progress: (rows read, bytes read).
pub type Progress<'a> = &'a mut dyn FnMut(i64, u64);

const BATCH: usize = 5_000;

/// Imports a voter list. Runs on a blocking thread (inside `Db::call`); commits every 5,000 rows.
#[allow(clippy::too_many_arguments)]
pub fn import_voters(
    c: &mut Connection,
    import_id: &str,
    path: &FsPath,
    mapping: &Mapping,
    mark_removed: bool,
    sample: bool,
    now: &str,
    progress: Progress,
) -> Result<(Counts, Vec<(i64, String)>)> {
    let had_voters: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters", [])?;
    let mut counts = Counts::default();
    let mut skips: Vec<(i64, String)> = Vec::new();
    let mut scope_counties: HashSet<String> = HashSet::new();
    let mut scope_zips: HashSet<String> = HashSet::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut pending: Vec<VoterRec> = Vec::with_capacity(BATCH);
    let mut cols: Option<Cols> = None;
    let mut headers_seen: Vec<String> = Vec::new();
    let headers = sniff(path, 0).map(|h| h.0).map_err(invalid)?;
    let cols_now = cols_for("voters", &headers, mapping);
    let mut line = 1i64;

    let flush = |c: &mut Connection, pending: &mut Vec<VoterRec>, counts: &mut Counts| -> Result<()> {
        if pending.is_empty() {
            return Ok(());
        }
        // The turn to write is taken at the start: one that reads first fails at once when something else was saved.
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        {
            let mut get = tx.prepare_cached(
                "SELECT id, row_hash, removed_at, first_name, middle_name, last_name, suffix, address, city, zip, county, precinct,
                        house_district, senate_district, congressional, party, birth_year, gender, phone, status, reg_date
                 FROM fld_voters WHERE voter_id = ?1",
            )?;
            let mut ins = tx.prepare_cached(
                "INSERT INTO fld_voters (id, voter_id, first_name, middle_name, last_name, suffix, house_num, house_text, street, street_key, unit,
                   address, city, zip, county, precinct, house_district, senate_district, congressional, party, party_raw, birth_year, gender,
                   phone, status, reg_date, household_key, row_hash, seen_import, sample, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26,
                   ?27, ?28, ?29, ?30, ?31, ?31)",
            )?;
            let mut upd = tx.prepare_cached(
                "UPDATE fld_voters SET first_name = ?2, middle_name = ?3, last_name = ?4, suffix = ?5, house_num = ?6, house_text = ?7, street = ?8,
                   street_key = ?9, unit = ?10, address = ?11, city = ?12, zip = ?13, county = ?14, precinct = ?15, house_district = ?16,
                   senate_district = ?17, congressional = ?18, party = ?19, party_raw = ?20, birth_year = ?21, gender = ?22, phone = ?23,
                   status = ?24, reg_date = ?25, household_key = ?26, row_hash = ?27, seen_import = ?28, removed_at = NULL, updated_at = ?29
                 WHERE id = ?1",
            )?;
            let mut touch = tx.prepare_cached("UPDATE fld_voters SET seen_import = ?2, removed_at = NULL WHERE id = ?1")?;
            let mut change = tx.prepare_cached(
                "INSERT INTO fld_voter_changes (voter_ref, import_id, at, what, before_json, after_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;
            for v in pending.drain(..) {
                let hash = v.hash();
                let found: Option<(String, String, Option<String>, Vec<Option<String>>)> = get
                    .query_row([&v.voter_id], |r| {
                        let mut old = Vec::new();
                        for i in 3..21 {
                            old.push(match r.get_ref(i)? {
                                rusqlite::types::ValueRef::Null => None,
                                rusqlite::types::ValueRef::Integer(n) => Some(n.to_string()),
                                rusqlite::types::ValueRef::Text(t) => Some(String::from_utf8_lossy(t).into_owned()),
                                _ => None,
                            });
                        }
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, old))
                    })
                    .optional()?;
                let street_key = v.street_key();
                let hh = v.household_key();
                let address = v.address_line();
                match found {
                    None => {
                        let id = ids::new_id("vtr");
                        ins.execute(params![
                            id, v.voter_id, v.first, v.middle, v.last, v.suffix, v.house_num, v.house_text, v.street, street_key, v.unit, address,
                            v.city, v.zip, v.county, v.precinct, v.house_district, v.senate_district, v.congressional, v.party, v.party_raw,
                            v.birth_year, v.gender, v.phone, v.status, v.reg_date, hh, hash, import_id, sample as i64, now
                        ])?;
                        counts.new += 1;
                        if had_voters > 0 {
                            change.execute(params![id, import_id, now, "added", Option::<String>::None, Option::<String>::None])?;
                        }
                    }
                    Some((id, old_hash, removed, old)) if old_hash == hash => {
                        touch.execute(params![id, import_id])?;
                        if removed.is_some() {
                            counts.back += 1;
                            change.execute(params![id, import_id, now, "back", Option::<String>::None, Option::<String>::None])?;
                        } else {
                            counts.same += 1;
                        }
                        let _ = old;
                    }
                    Some((id, _, removed, old)) => {
                        upd.execute(params![
                            id, v.first, v.middle, v.last, v.suffix, v.house_num, v.house_text, v.street, street_key, v.unit, address, v.city,
                            v.zip, v.county, v.precinct, v.house_district, v.senate_district, v.congressional, v.party, v.party_raw, v.birth_year,
                            v.gender, v.phone, v.status, v.reg_date, hh, hash, import_id, now
                        ])?;
                        let mut before = serde_json::Map::new();
                        let mut after = serde_json::Map::new();
                        for ((name, new), old) in v.values().into_iter().zip(old.into_iter()) {
                            if new != old {
                                before.insert(name.to_string(), json!(old));
                                after.insert(name.to_string(), json!(new));
                            }
                        }
                        change.execute(params![
                            id,
                            import_id,
                            now,
                            if removed.is_some() { "back" } else { "changed" },
                            Value::Object(before).to_string(),
                            Value::Object(after).to_string()
                        ])?;
                        if removed.is_some() {
                            counts.back += 1;
                        } else {
                            counts.changed += 1;
                        }
                    }
                }
            }
        }
        tx.commit()?;
        Ok(())
    };

    let mut last_bytes = 0u64;
    let mut err: Option<AppError> = None;
    let res = for_each_row(path, |row, bytes| {
        line += 1;
        counts.rows += 1;
        last_bytes = bytes;
        if cols.is_none() {
            cols = Some(cols_now.clone());
            headers_seen = headers.clone();
        }
        let cl = cols.as_ref().expect("cols");
        match VoterRec::from_row(&headers_seen, mapping, cl, row) {
            None => {
                counts.skipped += 1;
                if skips.len() < 50 {
                    skips.push((line, "No voter ID".into()));
                }
            }
            Some(v) => {
                if !seen_ids.insert(v.voter_id.clone()) {
                    counts.skipped += 1;
                    if skips.len() < 50 {
                        skips.push((line, format!("Voter ID {} is in the file twice; the first row was used", v.voter_id)));
                    }
                    return Ok(());
                }
                if let Some(cn) = &v.county {
                    scope_counties.insert(cn.to_lowercase());
                }
                if let Some(z) = &v.zip {
                    scope_zips.insert(z.clone());
                }
                pending.push(v);
                if pending.len() >= BATCH {
                    if let Err(e) = flush(c, &mut pending, &mut counts) {
                        err = Some(e);
                        return Err(invalid("stopped"));
                    }
                    progress(counts.rows, bytes);
                }
            }
        }
        Ok(())
    });
    if let Some(e) = err {
        return Err(e);
    }
    res?;
    flush(c, &mut pending, &mut counts)?;
    progress(counts.rows, last_bytes);

    // Voters in this file's counties (or ZIP codes) who are no longer in it.
    if mark_removed && had_voters > 0 {
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS fld_scope (v TEXT PRIMARY KEY); DELETE FROM fld_scope;")?;
        let by_county = cols_now.contains_key("county") && !scope_counties.is_empty();
        {
            let mut st = tx.prepare("INSERT OR IGNORE INTO fld_scope (v) VALUES (?1)")?;
            for v in if by_county { scope_counties.iter() } else { scope_zips.iter() } {
                st.execute([v])?;
            }
        }
        let cond = if by_county {
            "removed_at IS NULL AND COALESCE(seen_import, '') != ?1 AND LOWER(county) IN (SELECT v FROM fld_scope)"
        } else {
            "removed_at IS NULL AND COALESCE(seen_import, '') != ?1 AND zip IN (SELECT v FROM fld_scope)"
        };
        tx.execute(
            &format!("INSERT INTO fld_voter_changes (voter_ref, import_id, at, what) SELECT id, ?1, ?2, 'removed' FROM fld_voters WHERE {cond}"),
            params![import_id, now],
        )?;
        counts.removed = tx.execute(&format!("UPDATE fld_voters SET removed_at = ?2, updated_at = ?2 WHERE {cond}"), params![import_id, now])? as i64;
        tx.execute_batch("DELETE FROM fld_scope;")?;
        tx.commit()?;
    }
    counts.linked = link_people(c)?;
    Ok((counts, skips))
}

/// Ties voters who are not tied yet to a donor or inbox contact (the imports module's matching: phone, then first
/// name, last name and ZIP). Returns how many were tied.
pub fn link_people(c: &mut Connection) -> Result<i64> {
    let known = Known::load(c)?;
    let mut found: Vec<(String, Option<String>, Option<String>)> = Vec::new();
    {
        let mut st = c.prepare(
            "SELECT id, first_name, last_name, zip, phone FROM fld_voters WHERE donor_id IS NULL AND contact_id IS NULL AND removed_at IS NULL",
        )?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let k = PersonKeys {
                van_id: None,
                email: None,
                phone: r.get(4)?,
                first: r.get(1)?,
                last: r.get(2)?,
                zip: r.get(3)?,
            };
            let (d, ct, _) = known.find(&k);
            if d.is_some() || ct.is_some() {
                found.push((r.get(0)?, d, ct));
            }
        }
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    {
        let mut st = tx.prepare("UPDATE fld_voters SET donor_id = ?2, contact_id = ?3 WHERE id = ?1")?;
        for (id, d, ct) in &found {
            st.execute(params![id, d, ct])?;
        }
    }
    tx.commit()?;
    Ok(found.len() as i64)
}

/// Imports a vote history file. Each voter and election date is one line; importing again updates, never doubles.
pub fn import_history(
    c: &mut Connection,
    path: &FsPath,
    mapping: &Mapping,
    tz: chrono_tz::Tz,
    progress: Progress,
) -> Result<(Counts, Vec<(i64, String)>)> {
    let headers = sniff(path, 0).map(|h| h.0).map_err(invalid)?;
    let cols = cols_for("history", &headers, mapping);
    let mut counts = Counts::default();
    let mut skips: Vec<(i64, String)> = Vec::new();
    let mut elections: BTreeMap<String, (Option<String>, Option<String>)> = BTreeMap::new();
    let mut pending: Vec<(String, String, Option<String>, Option<String>, Option<String>)> = Vec::with_capacity(BATCH);
    let mut line = 1i64;
    let write = |c: &mut Connection, pending: &mut Vec<(String, String, Option<String>, Option<String>, Option<String>)>| -> Result<i64> {
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut n = 0;
        {
            let mut st = tx.prepare_cached(
                "INSERT INTO fld_history (voter_id, election_date, election_type, method, party) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(voter_id, election_date) DO UPDATE SET election_type = excluded.election_type, method = excluded.method, party = excluded.party",
            )?;
            for p in pending.drain(..) {
                n += st.execute(params![p.0, p.1, p.2, p.3, p.4])? as i64;
            }
        }
        tx.commit()?;
        Ok(n)
    };
    let mut err: Option<AppError> = None;
    let mut last = 0u64;
    let res = for_each_row(path, |row, bytes| {
        line += 1;
        counts.rows += 1;
        last = bytes;
        let get = |f: &str| cols.get(f).and_then(|&i| row.get(i)).and_then(|s| some(s));
        let Some(vid) = get("voter_id") else {
            counts.skipped += 1;
            if skips.len() < 50 {
                skips.push((line, "No voter ID".into()));
            }
            return Ok(());
        };
        let Some(date) = get("election_date").and_then(|d| ingest::parse_when(&d, tz)).map(|w| w.1) else {
            counts.skipped += 1;
            if skips.len() < 50 {
                skips.push((line, "We could not read the election date".into()));
            }
            return Ok(());
        };
        let kind = get("election_type").map(|s| title_case(&s));
        let e = elections.entry(date.clone()).or_insert((None, None));
        if e.0.is_none() {
            e.0 = kind.clone();
        }
        if e.1.is_none() {
            e.1 = get("election_desc").map(|s| title_case(&s));
        }
        pending.push((vid, date, kind, get("method").map(|s| title_case(&s)), get("party").map(|p| party_code(&p).to_string())));
        if pending.len() >= BATCH {
            match write(c, &mut pending) {
                Ok(n) => counts.votes += n,
                Err(e) => {
                    err = Some(e);
                    return Err(invalid("stopped"));
                }
            }
            progress(counts.rows, bytes);
        }
        Ok(())
    });
    if let Some(e) = err {
        return Err(e);
    }
    res?;
    counts.votes += write(c, &mut pending)?;
    progress(counts.rows, last);
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    for (date, (kind, desc)) in &elections {
        tx.execute(
            "INSERT INTO fld_elections (date, kind, description) VALUES (?1, ?2, ?3)
             ON CONFLICT(date) DO UPDATE SET kind = COALESCE(excluded.kind, fld_elections.kind), description = COALESCE(excluded.description, fld_elections.description)",
            params![date, kind, desc],
        )?;
    }
    tx.execute("UPDATE fld_elections SET voters = 0", [])?;
    tx.execute(
        "UPDATE fld_elections SET voters = (SELECT n FROM (SELECT election_date AS d, COUNT(*) AS n FROM fld_history GROUP BY election_date) WHERE d = fld_elections.date)",
        [],
    )?;
    tx.commit()?;
    counts.elections = elections.len() as i64;
    Ok((counts, skips))
}

// ------------------------------------------------------------------------------------------------- the job

pub fn jobs(r: &mut JobRegistry) {
    r.on("field.import", |state: AppState, job: Job| async move { run_import_job(&state, &job).await });
}

async fn run_import_job(state: &AppState, job: &Job) -> Result<()> {
    let id = job.payload["import_id"].as_str().unwrap_or("").to_string();
    let i2 = id.clone();
    let Some(row) = state.db.call(move |c| db::row(c, "SELECT * FROM fld_imports WHERE id = ?1", [i2])).await? else {
        return Ok(());
    };
    if row["status"].as_str() == Some("done") {
        return Ok(());
    }
    let kind = row["kind"].as_str().unwrap_or("voters").to_string();
    let mapping: Mapping = serde_json::from_value(row["mapping"].clone()).unwrap_or_default();
    let file = row["path"].as_str().unwrap_or("").to_string();
    if !ids::is_id(&file, "fup") {
        return mark_failed(state, &id, "The uploaded file is missing. Please upload it again.").await;
    }
    let path = uploads_dir(state).join(&file);
    let total_bytes = row["bytes"].as_i64().unwrap_or(0).max(1) as f64;
    let mark_removed = row["mark_removed"].as_i64() != Some(0);
    let sample = row["sample"].as_i64() == Some(1);
    let by = row["created_by"].as_str().map(str::to_string);
    let tz = time::tz(state);
    let (tx_p, mut rx_p) = tokio::sync::mpsc::unbounded_channel::<(i64, u64)>();
    let st2 = state.clone();
    let job2 = job.clone();
    let reporter = tokio::spawn(async move {
        let mut last = std::time::Instant::now() - std::time::Duration::from_secs(5);
        while let Some((rows, bytes)) = rx_p.recv().await {
            if last.elapsed().as_millis() >= 400 {
                last = std::time::Instant::now();
                let f = (bytes as f64 / total_bytes).clamp(0.0, 0.99);
                let _ = job2.progress(&st2, f, &format!("{} rows read", fmt_n(rows))).await;
            }
        }
    });
    let i2 = id.clone();
    let started = std::time::Instant::now();
    let now = time::now();
    let out = state
        .db
        .call(move |c| {
            let mut report = |rows: i64, bytes: u64| {
                let _ = tx_p.send((rows, bytes));
            };
            if kind == "history" {
                import_history(c, &path, &mapping, tz, &mut report)
            } else {
                import_voters(c, &i2, &path, &mapping, mark_removed, sample, &now, &mut report)
            }
        })
        .await;
    let _ = reporter.await;
    let (counts, skips) = match out {
        Ok(v) => v,
        Err(AppError::Unprocessable(m)) | Err(AppError::BadRequest(m)) => return mark_failed(state, &id, &m).await,
        Err(e) => {
            if job.last_attempt() {
                mark_failed(state, &id, "Something went wrong while reading the file.").await?;
            }
            return Err(e);
        }
    };
    let millis = started.elapsed().as_millis() as i64;
    let (i2, cj, sj) = (id.clone(), serde_json::to_string(&counts)?, serde_json::to_string(&skips)?);
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE fld_imports SET status = 'done', counts_json = ?2, skips_json = ?3, done_at = ?4, millis = ?5, error = NULL WHERE id = ?1",
                params![i2, cj, sj, time::now(), millis],
            )?;
            Ok(())
        })
        .await?;
    let what = if row["kind"].as_str() == Some("history") {
        format!("{} votes in {} elections", fmt_n(counts.votes), counts.elections)
    } else {
        let mut s = format!("{} new voters", fmt_n(counts.new));
        if counts.changed > 0 {
            s.push_str(&format!(", {} changed", fmt_n(counts.changed)));
        }
        if counts.removed > 0 {
            s.push_str(&format!(", {} no longer on the list", fmt_n(counts.removed)));
        }
        s
    };
    if !sample {
        let user = match &by {
            Some(u) => {
                let u = u.clone();
                state.db.call(move |c| hq_core::auth::get_user(c, &u)).await.ok().flatten()
            }
            None => None,
        };
        let first = user.as_ref().map(|u| u.name.split_whitespace().next().unwrap_or("Someone").to_string()).unwrap_or_else(|| "Someone".into());
        audit::log(state, user.as_ref(), "field.import.done", &format!("{first} imported the voter file: {what}"), Some(("field_import", &id)), json!({})).await?;
        if let Some(u) = by {
            let mut n = notify::Notice::new(notify::To::User(u), "system", "The voter file is in");
            n.body = Some(format!("{what}."));
            n.route = Some("/field/voters".into());
            n.tone = Some("good".into());
            notify::send(state, n).await?;
        }
    }
    state.bus.publish("field.voters.changed", json!({ "import_id": id }));
    Ok(())
}

async fn mark_failed(state: &AppState, id: &str, why: &str) -> Result<()> {
    let (i2, w) = (id.to_string(), why.to_string());
    state
        .db
        .call(move |c| Ok(c.execute("UPDATE fld_imports SET status = 'failed', error = ?2 WHERE id = ?1", params![i2, w])?))
        .await?;
    state.bus.publish("field.voters.changed", json!({ "import_id": id }));
    Ok(())
}

/// 12345 -> "12,345".
pub fn fmt_n(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if n < 0 {
        format!("-{out}")
    } else {
        out
    }
}

/// This year, for ages.
pub fn this_year() -> i64 {
    time::now_utc().year() as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colorado_headers_are_recognised_and_mapped() {
        let h: Vec<String> = CO_VOTER_HEADERS.iter().map(|s| s.to_string()).collect();
        assert_eq!(guess_kind(&h), ("voters", "co_voters"));
        let m = guess_mapping("voters", &h);
        assert_eq!(m.get("voter_id").map(String::as_str), Some("VOTER_ID"));
        assert_eq!(m.get("street_name").map(String::as_str), Some("STREET_NAME"));
        assert_eq!(m.get("zip").map(String::as_str), Some("RESIDENTIAL_ZIP_CODE"));
        assert_eq!(m.get("birth_year").map(String::as_str), Some("BIRTH_YEAR"));
        assert_eq!(m.get("precinct").map(String::as_str), Some("PRECINCT"));
        assert_eq!(m.get("phone").map(String::as_str), Some("PHONE_NUM"));
        assert!(problems("voters", &m).is_empty());
        let h: Vec<String> = CO_HISTORY_HEADERS.iter().map(|s| s.to_string()).collect();
        assert_eq!(guess_kind(&h), ("history", "co_history"));
        let m = guess_mapping("history", &h);
        assert_eq!(m.get("election_date").map(String::as_str), Some("ELECTION_DATE"));
        assert_eq!(m.get("method").map(String::as_str), Some("VOTING_METHOD"));
    }

    #[test]
    fn addresses_and_parties() {
        assert_eq!(split_address("123 N MAIN ST APT 4"), (Some(123), Some("123".into()), Some("N Main St".into()), Some("Apt 4".into())));
        assert_eq!(split_address("88B Larch Way #2").3, Some("#2".into()));
        assert_eq!(party_code("Unaffiliated"), "UAF");
        assert_eq!(party_code("DEM"), "DEM");
        assert_eq!(party_code("ACN"), "OTH");
        assert_eq!(title_case("JUNIPER BEND RD NE"), "Juniper Bend Rd NE");
        assert_eq!(fmt_n(1234567), "1,234,567");
    }
}
