//! What kind of export a file is, which tool made it, and which column is which, from the header names.
//!
//! The header names below are our best guesses at what NGP, VAN, Switchboard and Scale to Win exports call their
//! columns (no real export was available when this was written; see docs/INTEGRATION.md). That is why every
//! guess is shown on the mapping screen, where the person can fix it, and the fixed mapping is remembered for that
//! file layout ([`layout_key`]).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// What a file holds.
pub const KINDS: &[(&str, &str)] = &[
    ("contact_history", "Contact history (door knocks, calls, texts)"),
    ("contributions", "Contributions (gifts)"),
    ("pledges", "Call time and pledges"),
    ("messages", "Texts or emails sent and replies"),
    ("list", "A list of people"),
];

/// Which tool made it.
pub const TOOLS: &[(&str, &str)] = &[
    ("van", "VAN"),
    ("ngp", "NGP"),
    ("ngp_email", "NGP email"),
    ("switchboard", "Switchboard"),
    ("scale_to_win", "Scale to Win"),
    ("other", "Another tool"),
];

/// Every field a column can fill: (id, label for people, normalised header names that mean it).
pub const FIELDS: &[(&str, &str, &[&str])] = &[
    ("van_id", "VAN ID", &["vanid", "voterfilevanid", "myvvanid", "mycvanid", "mycampaignid", "mycampaignvanid", "van"]),
    ("first_name", "First name", &["firstname", "first", "fname", "givenname", "contactfirstname", "donorfirstname"]),
    ("last_name", "Last name", &["lastname", "last", "lname", "surname", "familyname", "contactlastname", "donorlastname"]),
    ("full_name", "Full name", &["name", "fullname", "contactname", "donorname", "displayname", "person", "recipientname"]),
    ("email", "Email", &["email", "emailaddress", "preferredemail", "primaryemail", "emailaddr", "recipientemail", "toemail"]),
    ("phone", "Phone", &["phone", "phonenumber", "preferredphone", "cellphone", "mobile", "mobilephone", "cell", "homephone", "contactphone", "to", "tonumber", "recipientphone", "recipient", "contactphonenumber"]),
    ("zip", "ZIP code", &["zip", "zipcode", "zip5", "postalcode", "zippostal", "zippostalcode", "postcode", "mailingzip", "homezip", "voterzip"]),
    ("date", "Date", &["date", "datecanvassed", "contactdate", "datereceived", "contributiondate", "datecontacted", "pledgedate", "sentat", "senddate", "datesent", "timestamp", "createdat", "receivedat", "messagedate", "datecalled", "datetime", "dateofcontact"]),
    ("amount", "Amount", &["amount", "contributionamount", "giftamount", "pledgeamount", "amountpledged", "amountreceived", "total"]),
    ("row_id", "Row ID (stops doubles)", &["contributionid", "pledgeid", "contacthistoryid", "contactscontactid", "canvassresponseid", "messageid", "rowid", "transactionid", "recordid", "id"]),
    ("contact_type", "Contact type", &["contacttype", "contactmethod", "method", "channel", "type"]),
    ("result", "Result", &["result", "resultcode", "canvassresult", "outcome", "disposition", "response", "surveyresponse", "callresult"]),
    ("by_name", "Canvasser or caller", &["canvassedby", "canvasser", "contactedby", "caller", "volunteer", "enteredby", "username", "sender", "sentby", "agent", "texter", "calledby", "solicitor"]),
    ("direction", "Sent or reply", &["direction", "messagedirection", "inout", "inboundoutbound", "isinbound", "inbound"]),
    ("message", "Message", &["message", "messagebody", "body", "text", "messagetext", "content", "replytext", "reply"]),
    ("subject", "Email subject", &["subject", "emailsubject", "subjectline"]),
    ("due_date", "Due date", &["duedate", "pledgeduedate", "due"]),
    ("status", "Status", &["status", "pledgestatus", "deliverystatus", "messagestatus"]),
    ("notes", "Notes", &["notes", "note", "comments", "comment", "memo"]),
];

pub fn field_label(id: &str) -> &'static str {
    FIELDS.iter().find(|f| f.0 == id).map(|f| f.1).unwrap_or("Not used")
}
pub fn kind_label(id: &str) -> &'static str {
    KINDS.iter().find(|k| k.0 == id).map(|k| k.1).unwrap_or("A list of people")
}
pub fn tool_label(id: &str) -> &'static str {
    TOOLS.iter().find(|k| k.0 == id).map(|k| k.1).unwrap_or("Another tool")
}

/// "Date Canvassed" -> "datecanvassed".
pub fn norm(h: &str) -> String {
    h.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

/// One key per file layout: the same set of column names gives the same key, whatever their order.
pub fn layout_key(headers: &[String]) -> String {
    let mut n: Vec<String> = headers.iter().map(|h| norm(h)).filter(|h| !h.is_empty()).collect();
    n.sort();
    n.dedup();
    hq_core::ids::sha256_hex(&n.join("|"))[..16].to_string()
}

/// Which column fills which field: field id -> the column's header name (as written in the file).
pub type Mapping = BTreeMap<String, String>;

/// The column number for a field, by the header name the mapping remembers.
pub fn col(headers: &[String], m: &Mapping, field: &str) -> Option<usize> {
    let want = m.get(field)?;
    headers.iter().position(|h| h == want).or_else(|| {
        let n = norm(want);
        headers.iter().position(|h| norm(h) == n)
    })
}

/// Guesses the mapping from header names. Exact names first; then a column whose name contains a field's word
/// (for example "Date Canvassed (local)" is still a date). Each column is used once.
pub fn guess_mapping(headers: &[String]) -> Mapping {
    let normed: Vec<String> = headers.iter().map(|h| norm(h)).collect();
    let mut used = vec![false; headers.len()];
    let mut m = Mapping::new();
    for (id, _, names) in FIELDS {
        for want in names.iter() {
            if let Some(i) = normed.iter().enumerate().position(|(i, h)| !used[i] && h == want) {
                used[i] = true;
                m.insert(id.to_string(), headers[i].clone());
                break;
            }
        }
    }
    // Looser: the header contains the word.
    let loose: &[(&str, &[&str])] = &[
        ("van_id", &["vanid"]),
        ("email", &["email"]),
        ("phone", &["phone", "cell"]),
        ("zip", &["zip", "postal"]),
        ("date", &["date", "sentat"]),
        ("amount", &["amount"]),
        ("result", &["result"]),
        ("message", &["message"]),
    ];
    for (id, words) in loose {
        if m.contains_key(*id) {
            continue;
        }
        if let Some(i) = normed.iter().enumerate().position(|(i, h)| !used[i] && words.iter().any(|w| h.contains(w))) {
            used[i] = true;
            m.insert(id.to_string(), headers[i].clone());
        }
    }
    m
}

/// What the file holds, from its headers and the guessed mapping.
pub fn guess_kind(headers: &[String], m: &Mapping) -> &'static str {
    let all: Vec<String> = headers.iter().map(|h| norm(h)).collect();
    let has = |w: &str| all.iter().any(|h| h.contains(w));
    let mut scores = [("contact_history", 0), ("contributions", 0), ("pledges", 0), ("messages", 0)];
    if has("pledge") {
        scores[2].1 += 5;
    }
    if m.contains_key("amount") {
        scores[1].1 += 2;
        if has("contribution") || has("gift") || has("datereceived") || has("paymentmethod") || has("donation") {
            scores[1].1 += 2;
        }
    }
    if m.contains_key("result") || has("canvass") {
        scores[0].1 += 3;
    }
    if m.contains_key("contact_type") {
        scores[0].1 += 1;
    }
    if m.contains_key("message") || m.contains_key("subject") {
        scores[3].1 += 3;
        if m.contains_key("direction") || has("sentat") || has("delivery") {
            scores[3].1 += 1;
        }
    }
    let best = scores.iter().max_by_key(|s| s.1).copied().unwrap_or(("list", 0));
    if best.1 == 0 {
        "list"
    } else {
        best.0
    }
}

/// Which tool made it (a guess; the person can change it).
pub fn guess_tool(headers: &[String], kind: &str) -> &'static str {
    let all: Vec<String> = headers.iter().map(|h| norm(h)).collect();
    let has = |w: &str| all.iter().any(|h| h.contains(w));
    match kind {
        "messages" if has("subject") => "ngp_email",
        "messages" if has("messagebody") || has("conversation") => "switchboard",
        "messages" if has("texter") || has("campaignname") || has("initialmessage") => "scale_to_win",
        "messages" => "other",
        "contributions" | "pledges" if has("vanid") || has("contributionid") => "ngp",
        _ if has("vanid") || has("canvass") => "van",
        _ => "other",
    }
}

/// The detection for a header row: kind, tool, mapping.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Detected {
    pub kind: String,
    pub tool: String,
    pub mapping: Mapping,
}

pub fn detect(headers: &[String]) -> Detected {
    let mapping = guess_mapping(headers);
    let kind = guess_kind(headers, &mapping);
    let tool = guess_tool(headers, kind);
    Detected { kind: kind.into(), tool: tool.into(), mapping }
}

/// What kind of timeline line a contact-history row is, from its contact type: door, call, text, email or other.
pub fn contact_kind(contact_type: &str, tool: &str) -> &'static str {
    let t = contact_type.to_lowercase();
    if t.contains("walk") || t.contains("door") || t.contains("canvass") || t.contains("in person") || t.contains("knock") {
        "door"
    } else if t.contains("sms") || t.contains("text") || t.contains("p2p") || t.contains("relational") && t.contains("text") {
        "text"
    } else if t.contains("phone") || t.contains("call") || t.contains("dial") {
        "call"
    } else if t.contains("email") || t.contains("e-mail") {
        "email"
    } else if t.is_empty() && tool == "van" {
        // A VAN contact history file with no type column is most often a canvass (walk) export.
        "door"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn layout_key_ignores_order_and_case() {
        assert_eq!(layout_key(&h(&["VANID", "Result"])), layout_key(&h(&["result", "Van ID"])));
        assert_ne!(layout_key(&h(&["VANID", "Result"])), layout_key(&h(&["VANID", "Amount"])));
    }

    #[test]
    fn contact_kinds() {
        assert_eq!(contact_kind("Walk", "van"), "door");
        assert_eq!(contact_kind("Phone", "van"), "call");
        assert_eq!(contact_kind("SMS Text", "van"), "text");
        assert_eq!(contact_kind("", "van"), "door");
        assert_eq!(contact_kind("Mail", "van"), "other");
    }
}
