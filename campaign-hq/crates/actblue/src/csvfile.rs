//! Reading ActBlue CSVs: the contribution export (dashboard Downloads page and the CSV API's `paid_contributions` /
//! `refunded_contributions`), the cancelled recurring export, and Report Builder custom reports.
//!
//! Columns are read by header name, never by position: ActBlue adds columns over time and repeats `Reserved`
//! (docs/research/actblue-data.md, sections 3.1 to 3.3). Every header name below is from that research.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::model::*;

/// Which kind of ActBlue file this is, worked out from its header row.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    /// The 101-column contribution export (paid or refunded).
    Contributions,
    /// A Report Builder custom report (different column names; `Recurrence Number` counts from zero).
    ReportBuilder,
    /// The cancelled recurring export.
    Cancellations,
}

impl FileKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FileKind::Contributions => "contributions",
            FileKind::ReportBuilder => "report_builder",
            FileKind::Cancellations => "cancellations",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            FileKind::Contributions => "ActBlue contributions file",
            FileKind::ReportBuilder => "ActBlue custom report (Report Builder)",
            FileKind::Cancellations => "ActBlue cancelled monthly gifts file",
        }
    }
}

/// One field we read: our key, the header names it may have (first match wins), and what a person is told it became.
struct Field {
    key: &'static str,
    headers: &'static [&'static str],
    label: &'static str,
}

const fn f(key: &'static str, headers: &'static [&'static str], label: &'static str) -> Field {
    Field {
        key,
        headers,
        label,
    }
}

/// Contribution export and Report Builder fields (research 3.1 and the Report Builder alias table in 3.3).
const GIFT_FIELDS: &[Field] = &[
    f("lineitem", &["Lineitem ID"], "Gift number (ActBlue line item)"),
    f("receipt", &["Receipt ID", "Order Number"], "Receipt number"),
    f("date", &["Date", "Paid At"], "Date and time given"),
    f("payment_date", &["Payment Date"], "Payment time (used when the date is blank)"),
    f("amount", &["Amount"], "Amount"),
    f("fee", &["Fee"], "ActBlue fee"),
    f("recurring_total", &["Recurring Total Months", "Pledged Recurring Duration"], "Months pledged"),
    f("recurrence_number", &["Recurrence Number"], "Which charge of a repeating gift"),
    f("recur_weekly", &["Recur Weekly"], "Repeats weekly"),
    f("monthly_amount", &["Monthly Recurring Amount", "Recurring Amount"], "Monthly amount"),
    f("weekly_amount", &["Weekly Recurring Amount"], "Weekly amount"),
    f("recurring_type", &["Recurring Type"], "Kind of repeating gift"),
    f("is_recurring", &["Is Recurring"], "Repeating gift"),
    f("recipient", &["Recipient Committee"], "Committee that received it"),
    f("recipient_name", &["Recipient"], "Recipient name"),
    f("recipient_id", &["Recipient ID"], "Recipient's ActBlue number"),
    f("election", &["Recipient Election"], "Election"),
    f("form", &["Fundraising Page", "Contribution Form URL"], "Donation form"),
    f("partner", &["Fundraising Partner"], "Fundraising partner"),
    f("refcode", &["Reference Code", "Refcode"], "Ref code"),
    f("refcode2", &["Reference Code 2", "Refcode 2"], "Second ref code"),
    f("first", &["Donor First Name"], "First name"),
    f("last", &["Donor Last Name"], "Last name"),
    f("addr1", &["Donor Addr1", "Donor Address Line 1"], "Street address"),
    f("addr2", &["Donor Addr2"], "Address line 2"),
    f("city", &["Donor City"], "City"),
    f("state", &["Donor State"], "State"),
    f("zip", &["Donor ZIP"], "ZIP code"),
    f("country", &["Donor Country"], "Country"),
    f("occupation", &["Donor Occupation"], "Occupation"),
    f("employer", &["Donor Employer"], "Employer"),
    f("email", &["Donor Email"], "Email"),
    f("phone", &["Donor Phone"], "Phone"),
    f("express_signup", &["New Express Signup"], "Signed up for ActBlue Express"),
    f("express_donor", &["ActBlue Express Donor"], "ActBlue Express donor"),
    f("disbursement_id", &["Disbursement ID"], "Payout number"),
    f("disbursement_date", &["Disbursement Date"], "Paid out on"),
    f("refund_date", &["Refund Date"], "Refunded on"),
    f("refund_id", &["Refund ID"], "Refund number"),
    f("refunded", &["Refunded?"], "Refunded"),
    f("ab_test", &["AB Test Name"], "A/B test"),
    f("ab_variation", &["AB Variation", "AB Test Variation"], "A/B test version"),
    f("card_type", &["Card Type"], "Card type"),
    f("mobile", &["Mobile", "Via Mobile"], "Given on a phone"),
    f("apple_pay", &["Apple Pay"], "Paid with Apple Pay"),
    f("paypal", &["Paypal"], "Paid with PayPal"),
    f("payment_method", &["Payment Method"], "How they paid"),
    f("custom_label", &["Custom Field 1 Label", "Custom Field Label"], "Extra question"),
    f("custom_value", &["Custom Field 1 Value", "Custom Field Value"], "Answer to the extra question"),
    f("text_opt", &["Text Message Opt In"], "Agreed to texts"),
    f("gift_identifier", &["Gift Identifier", "Gift Identifier Shown"], "Thank-you gift"),
    f("gift_declined", &["Gift Declined"], "Said no to the thank-you gift"),
    f("kind", &["Kind"], "Kind of form"),
    f("managed", &["Managed Entity Name"], "Group that manages the form"),
];

/// Cancelled recurring export fields (research 3.2). ActBlue's own spellings: `Cancelation Reason`.
const CANCEL_FIELDS: &[Field] = &[
    f("receipt", &["Receipt ID"], "Receipt number of the monthly gift"),
    f("amount", &["Recurrence Amount", "Recurring Amount"], "Amount each time"),
    f("pledge", &["Initial Pledge Length"], "Charges pledged"),
    f("frequency", &["Recurrence Frequency", "Recurring Period"], "How often"),
    f("initial", &["Initial Contribution Date"], "First gift on"),
    f("cancelled", &["Cancelled On"], "Cancelled on"),
    f("first", &["Donor First Name"], "First name"),
    f("last", &["Donor Last Name"], "Last name"),
    f("email", &["Donor Email"], "Email"),
    f("zip", &["Donor ZIP"], "ZIP code"),
    f("refcode", &["Reference Code"], "Ref code"),
    f("form", &["Contribution Form", "Form Name"], "Donation form"),
    f("completed", &["Recur Completed"], "Charges made before it stopped"),
    f("reason", &["Cancelation Reason"], "Why it stopped"),
];

/// Headers we recognise but do not need as their own column: kept with the gift's original row.
const KEPT: &[&str] = &[
    "Fundraiser ID",
    "Fundraiser Recipient ID",
    "Fundraiser Contact Email",
    "Fundraiser Contact First Name",
    "Fundraiser Contact Last Name",
    "Partner ID",
    "Partner Contact Email",
    "Partner Contact First Name",
    "Partner Contact Last Name",
    "Donor ID",
    "Comments",
    "Check Number",
    "Check Date",
    "Employer Addr1",
    "Employer Addr2",
    "Employer City",
    "Employer State",
    "Employer ZIP",
    "Employer Country",
    "Recipient Gov ID",
    "Payment ID",
    "Recovery ID",
    "Recovery Date",
    "ActBlue Express Lane",
    "Recurring Upsell Shown",
    "Recurring Upsell Succeeded",
    "Double Down",
    "Smart Recurring",
    "Card Replaced by Account Updater",
    "Shipping Addr1",
    "Shipping City",
    "Shipping State",
    "Shipping Zip",
    "Shipping Country",
    "Smart Boost Amount",
    "Smart Boost Shown",
    "Bump Recurring Seen",
    "Bump Recurring Succeeded",
    "Weekly to Monthly Rollover Date",
    "Weekly Recurring Sunset",
    "Recurring Pledged",
    "Managed Entity Committee Name",
    "Payment Created At",
    "Approved",
    "Is Tip",
    "Merchant ID",
    "Payment Processor",
    "Stripe Fee Amount",
    "Form Branding Name",
    "Form Owner Type",
    "Form Owner Email",
    "Employer Address Line 1",
    "Disbursed At",
    "Disbursement Check Number",
    "Cancelled Recurring?",
    "Initial Recurring Contribution Date",
    "ActBlue Express Contribution",
    "Total Amount",
    "Express Donor",
    "Donor Address",
    "Donor City",
    "Donor State",
    "Donor Country",
    "Donor Occupation",
    "Donor Employer",
    "Donor Phone",
    "Credit Card Expiration",
    "Recurring Duration",
    "AB Test Name",
    "Is Paypal",
    "Is Mobile",
    "AB Test Variation",
    "With Express Lane",
    "Express Sign Up",
    "Text Message Option",
    "Gift Declined",
    "Gift Identifier",
    "Is Eligible For Express Lane",
    "Sequence",
    "FEC Id",
    "Committee Name",
    "Form Kind",
    "Managed Entitity Name",
    "Owner Email",
    "Bump Your Recurring Amount",
    "Bump Your Recurring Link",
    "Donor U.S. Passport Verified",
];

/// Never stored anywhere, not even in the original row we keep.
const NEVER_KEEP: &[&str] = &[
    "Donor US Passport Number",
    "Card Last 4",
    "Card AVS",
    "Card Expiration",
    "Credit Card Expiration",
];

fn norm(h: &str) -> String {
    h.trim().trim_start_matches('\u{feff}').to_ascii_lowercase()
}

/// A file's header row, ready to read rows by name.
#[derive(Clone, Debug)]
pub struct Layout {
    pub kind: FileKind,
    pub headers: Vec<String>,
    index: HashMap<String, usize>,
    fields: HashMap<&'static str, usize>,
}

/// What a person sees about one column in the preview.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ColumnInfo {
    pub header: String,
    /// `used`, `kept` (stored with the original row), `ignored` (empty `Reserved` columns) or `never` (not stored).
    pub status: &'static str,
    pub became: String,
}

/// A problem with the whole file, in plain words.
pub type FileError = String;

/// Works out the file kind from its header row (research 3.3: Report Builder first, then cancellations, then the
/// contribution export).
pub fn detect(headers: &[String]) -> Result<FileKind, FileError> {
    let has = |h: &str| headers.iter().any(|x| norm(x) == norm(h));
    if has("Order Number") && !has("Receipt ID") {
        if !has("Lineitem ID") {
            return Err("This looks like an ActBlue custom report, but it has no \"Lineitem ID\" column, so we \
                        cannot tell gifts apart. In Report Builder, add the Lineitem ID column and download it again."
                .into());
        }
        return Ok(FileKind::ReportBuilder);
    }
    if has("Cancelled On") {
        if !has("Receipt ID") {
            return Err(
                "This looks like a cancelled gifts file, but it has no \"Receipt ID\" column. Please download \
                        it again from ActBlue without changing it."
                    .into(),
            );
        }
        return Ok(FileKind::Cancellations);
    }
    if has("Lineitem ID") {
        return Ok(FileKind::Contributions);
    }
    if has("Receipt ID") {
        return Err("This file has receipt numbers but no \"Lineitem ID\" column, so we cannot tell gifts apart. \
                    Please download the contributions file from ActBlue's Downloads page without changing it."
            .into());
    }
    Err("This does not look like a file from ActBlue. Please download \"Contributions over a specified time \
         period\" from the Downloads page of your ActBlue dashboard and upload that file."
        .into())
}

impl Layout {
    pub fn new(headers: Vec<String>) -> Result<Layout, FileError> {
        let kind = detect(&headers)?;
        let mut index = HashMap::new();
        for (i, h) in headers.iter().enumerate() {
            index.entry(norm(h)).or_insert(i);
        }
        let mut fields = HashMap::new();
        for fd in Layout::field_list(kind) {
            if let Some(i) = fd.headers.iter().find_map(|h| index.get(&norm(h)).copied()) {
                fields.insert(fd.key, i);
            }
        }
        Ok(Layout {
            kind,
            headers,
            index,
            fields,
        })
    }

    fn field_list(kind: FileKind) -> &'static [Field] {
        match kind {
            FileKind::Cancellations => CANCEL_FIELDS,
            _ => GIFT_FIELDS,
        }
    }

    /// What each column became, in file order.
    pub fn columns(&self) -> Vec<ColumnInfo> {
        let list = Layout::field_list(self.kind);
        self.headers
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let n = norm(h);
                let used = list
                    .iter()
                    .find(|fd| self.fields.get(fd.key) == Some(&i) && fd.headers.iter().any(|x| norm(x) == n));
                let (status, became) = if let Some(fd) = used {
                    ("used", fd.label.to_string())
                } else if n == "reserved" || n.is_empty() {
                    ("ignored", "Empty column ActBlue keeps for later".to_string())
                } else if NEVER_KEEP.iter().any(|x| norm(x) == n) {
                    ("never", "Not stored, to keep it private".to_string())
                } else if self.index.get(&n) != Some(&i) {
                    ("ignored", "Repeated column (the first one is used)".to_string())
                } else if KEPT.iter().any(|x| norm(x) == n) || list.iter().any(|fd| fd.headers.iter().any(|x| norm(x) == n)) {
                    ("kept", "Kept with the gift's original row".to_string())
                } else {
                    ("kept", "A column we do not use yet: kept with the original row".to_string())
                };
                ColumnInfo {
                    header: h.trim().trim_start_matches('\u{feff}').to_string(),
                    status,
                    became,
                }
            })
            .collect()
    }

    /// Required columns that are missing, in plain words (empty when the file can be imported).
    pub fn missing(&self) -> Vec<String> {
        let need: &[(&str, &str)] = match self.kind {
            FileKind::Cancellations => &[("receipt", "Receipt ID"), ("cancelled", "Cancelled On")],
            _ => &[("lineitem", "Lineitem ID"), ("amount", "Amount")],
        };
        let mut out: Vec<String> = need
            .iter()
            .filter(|(k, _)| !self.fields.contains_key(k))
            .map(|(_, h)| format!("The \"{h}\" column is missing."))
            .collect();
        if self.kind != FileKind::Cancellations
            && !self.fields.contains_key("date")
            && !self.fields.contains_key("payment_date")
        {
            out.push("The \"Date\" column is missing.".into());
        }
        out
    }

    fn get<'a>(&self, row: &'a csv::StringRecord, key: &str) -> &'a str {
        self.fields
            .get(key)
            .and_then(|i| row.get(*i))
            .map(str::trim)
            .unwrap_or("")
    }

    fn opt(&self, row: &csv::StringRecord, key: &str) -> Option<String> {
        text(self.get(row, key))
    }

    /// The row as `{ header: value }` for non-empty cells, without `Reserved` and the fields we never keep.
    pub fn raw(&self, row: &csv::StringRecord) -> Value {
        let mut m = Map::new();
        for (i, h) in self.headers.iter().enumerate() {
            let n = norm(h);
            if n == "reserved" || n.is_empty() || NEVER_KEEP.iter().any(|x| norm(x) == n) {
                continue;
            }
            if self.index.get(&n) != Some(&i) {
                continue;
            }
            if let Some(v) = row.get(i).and_then(text) {
                m.insert(h.trim().trim_start_matches('\u{feff}').to_string(), Value::String(v));
            }
        }
        Value::Object(m)
    }

    /// The ids a skipped row can be found by in ActBlue (no personal details).
    pub fn ids(&self, row: &csv::StringRecord) -> (Option<String>, Option<String>) {
        match self.kind {
            FileKind::Cancellations => (None, self.opt(row, "receipt")),
            _ => (self.opt(row, "lineitem"), self.opt(row, "receipt")),
        }
    }

    /// Reads one row into a record, or says in plain words why it was skipped.
    pub fn record(&self, row: &csv::StringRecord) -> Result<Record, String> {
        if row.iter().all(|c| c.trim().is_empty()) {
            return Err("The row is empty.".into());
        }
        match self.kind {
            FileKind::Cancellations => self.cancel(row).map(|c| Record::Cancel(Box::new(c))),
            _ => self.gift(row).map(|g| Record::Gift(Box::new(g))),
        }
    }

    fn gift(&self, row: &csv::StringRecord) -> Result<Gift, String> {
        let lineitem_id = self
            .opt(row, "lineitem")
            .ok_or("It has no Lineitem ID, so we cannot tell which gift it is.")?;
        let amount_txt = self.get(row, "amount");
        let amount_cents = cents(amount_txt).ok_or_else(|| {
            if amount_txt.is_empty() {
                "It has no amount.".to_string()
            } else {
                format!("The amount \"{}\" is not a number.", short(amount_txt))
            }
        })?;
        if amount_cents <= 0 {
            return Err("The amount is zero or less.".into());
        }
        let date_txt = if self.get(row, "date").is_empty() {
            self.get(row, "payment_date")
        } else {
            self.get(row, "date")
        };
        let paid_at = eastern(date_txt).ok_or_else(|| {
            if date_txt.is_empty() {
                "It has no date.".to_string()
            } else {
                format!("The date \"{}\" is not one we can read.", short(date_txt))
            }
        })?;

        let weekly = self.get(row, "recur_weekly");
        let weekly_amount = cents(self.get(row, "weekly_amount")).filter(|c| *c > 0);
        let monthly_amount = cents(self.get(row, "monthly_amount")).filter(|c| *c > 0);
        let total_months = self.get(row, "recurring_total");
        let mut recurrence_number = int(self.get(row, "recurrence_number"));
        if self.kind == FileKind::ReportBuilder {
            // Report Builder counts from zero ("0" for one-time), the contribution export from one.
            recurrence_number = recurrence_number.map(|n| n + 1);
        }
        let is_weekly = flag(weekly) == Some(true) || weekly_amount.is_some();
        let recurring = is_weekly
            || !total_months.is_empty() && total_months != "1"
            || monthly_amount.is_some()
            || recurrence_number.map(|n| n > 1).unwrap_or(false)
            || flag(self.get(row, "is_recurring")) == Some(true);
        let period = if is_weekly {
            "weekly"
        } else if recurring {
            "monthly"
        } else {
            "once"
        };
        let form_kind = self.opt(row, "kind");
        let payment_method = if let Some(pm) = self.opt(row, "payment_method") {
            Some(payment_word(&pm))
        } else if flag(self.get(row, "apple_pay")) == Some(true) {
            Some("apple_pay".to_string())
        } else if flag(self.get(row, "paypal")) == Some(true) {
            Some("paypal".to_string())
        } else if flag(self.get(row, "apple_pay")) == Some(false)
            && flag(self.get(row, "paypal")) == Some(false)
        {
            Some("card".to_string())
        } else {
            None
        };
        let refund_date = eastern(self.get(row, "refund_date"));
        let refunded = refund_date.is_some()
            || self.opt(row, "refund_id").is_some()
            || flag(self.get(row, "refunded")) == Some(true);
        let custom_fields = match (self.opt(row, "custom_label"), self.opt(row, "custom_value")) {
            (Some(l), v) => vec![(l, v.unwrap_or_default())],
            _ => vec![],
        };
        Ok(Gift {
            lineitem_id,
            receipt_id: self.opt(row, "receipt"),
            paid_at,
            amount_cents,
            fee_cents: cents(self.get(row, "fee")),
            kind: Some(gift_kind(form_kind.as_deref())),
            recurring: Some(recurring),
            recurring_period: Some(period.to_string()),
            recurring_duration: if recurring { duration(total_months) } else { None },
            recurrence_number,
            recurring_amount_cents: if is_weekly {
                weekly_amount.or(monthly_amount)
            } else {
                monthly_amount
            },
            first_name: self.opt(row, "first"),
            last_name: self.opt(row, "last"),
            email: self.opt(row, "email"),
            phone: self.opt(row, "phone"),
            addr1: self.opt(row, "addr1"),
            addr2: self.opt(row, "addr2"),
            city: self.opt(row, "city"),
            state: state_code(self.get(row, "state")),
            zip: self.opt(row, "zip"),
            country: self.opt(row, "country"),
            occupation: self.opt(row, "occupation"),
            employer: self.opt(row, "employer"),
            refcode: self.opt(row, "refcode"),
            refcode2: self.opt(row, "refcode2"),
            refcodes_extra: None,
            form_name: form_slug(self.get(row, "form")),
            form_kind,
            form_owner: self.opt(row, "managed"),
            partner: self.opt(row, "partner"),
            recipient: self.opt(row, "recipient").or_else(|| self.opt(row, "recipient_name")),
            entity_id: self.opt(row, "recipient_id"),
            recipient_election: self.opt(row, "election"),
            ab_test_name: self.opt(row, "ab_test"),
            ab_test_variation: self.opt(row, "ab_variation"),
            is_express: flag(self.get(row, "express_donor")),
            express_signup: flag(self.get(row, "express_signup")),
            is_mobile: flag(self.get(row, "mobile")),
            payment_method,
            card_type: self.opt(row, "card_type"),
            text_opt_in: text_option(self.get(row, "text_opt")),
            gift_declined: flag(self.get(row, "gift_declined")),
            gift_identifier: self.opt(row, "gift_identifier"),
            custom_fields,
            disbursement_id: self.opt(row, "disbursement_id"),
            disbursed_at: eastern(self.get(row, "disbursement_date")),
            refunded_at: refund_date,
            refunded,
            raw: self.raw(row),
        })
    }

    fn cancel(&self, row: &csv::StringRecord) -> Result<Cancel, String> {
        let receipt_id = self
            .opt(row, "receipt")
            .ok_or("It has no Receipt ID, so we cannot tell which monthly gift it is.")?;
        let cancelled_txt = self.get(row, "cancelled");
        let cancelled_at = eastern(cancelled_txt);
        if cancelled_at.is_none() && !cancelled_txt.is_empty() {
            return Err(format!(
                "The cancel date \"{}\" is not one we can read.",
                short(cancelled_txt)
            ));
        }
        let freq = self
            .opt(row, "frequency")
            .map(|f| f.to_ascii_lowercase())
            .filter(|f| f == "weekly" || f == "monthly");
        Ok(Cancel {
            receipt_id,
            cancelled_at,
            reason: self.opt(row, "reason"),
            lapsed: false,
            amount_cents: cents(self.get(row, "amount")).filter(|c| *c > 0),
            period: freq,
            duration: duration(self.get(row, "pledge")),
            started_at: eastern(self.get(row, "initial")),
            charges: int(self.get(row, "completed")),
            form_name: form_slug(self.get(row, "form")),
            refcode: self.opt(row, "refcode"),
            first_name: self.opt(row, "first"),
            last_name: self.opt(row, "last"),
            email: self.opt(row, "email"),
            zip: self.opt(row, "zip"),
        })
    }
}

/// Report Builder's `Payment Method` values ('Apple Pay®', 'Google Pay™', 'Card', 'PayPal™', 'Venmo™').
fn payment_word(s: &str) -> String {
    let l = s.to_ascii_lowercase();
    if l.contains("apple") {
        "apple_pay".into()
    } else if l.contains("paypal") {
        "paypal".into()
    } else if l.contains("venmo") {
        "venmo".into()
    } else if l.contains("card") {
        "card".into()
    } else {
        "other".into()
    }
}

fn short(s: &str) -> String {
    let t: String = s.chars().take(40).collect();
    if s.chars().count() > 40 {
        format!("{t}...")
    } else {
        t
    }
}

/// A whole file, read.
#[derive(Debug)]
pub struct Parsed {
    pub layout: Layout,
    /// `(row number in the file counting the header as 1, ids, the record or why it was skipped)`.
    pub rows: Vec<ParsedRow>,
}

#[derive(Debug)]
pub struct ParsedRow {
    pub line: usize,
    pub lineitem_id: Option<String>,
    pub receipt_id: Option<String>,
    pub result: Result<Record, String>,
}

fn reader(bytes: &[u8]) -> csv::Reader<&[u8]> {
    let b = bytes.strip_prefix(b"\xef\xbb\xbf".as_slice()).unwrap_or(bytes);
    csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .trim(csv::Trim::None)
        .from_reader(b)
}

/// The header row only.
pub fn layout(bytes: &[u8]) -> Result<Layout, FileError> {
    let mut rdr = reader(bytes);
    let headers = rdr
        .headers()
        .map_err(|_| "We could not read this file as a CSV. Please upload the file exactly as ActBlue gave it.".to_string())?
        .iter()
        .map(|h| h.to_string())
        .collect::<Vec<_>>();
    if headers.iter().all(|h| h.trim().is_empty()) {
        return Err("This file is empty.".into());
    }
    let l = Layout::new(headers)?;
    let missing = l.missing();
    if !missing.is_empty() {
        return Err(format!(
            "{} Please download the file from ActBlue again without changing it.",
            missing.join(" ")
        ));
    }
    Ok(l)
}

/// Reads every row. A row that cannot be read at all (broken quoting) is skipped with a reason; the rest go on.
pub fn parse(bytes: &[u8]) -> Result<Parsed, FileError> {
    let layout = layout(bytes)?;
    let mut rdr = reader(bytes);
    let mut rows = Vec::new();
    let mut rec = csv::StringRecord::new();
    let mut line = 1usize;
    loop {
        line += 1;
        match rdr.read_record(&mut rec) {
            Ok(false) => break,
            Ok(true) => {
                if rec.iter().all(|c| c.trim().is_empty()) {
                    continue;
                }
                let (lineitem_id, receipt_id) = layout.ids(&rec);
                rows.push(ParsedRow {
                    line,
                    lineitem_id,
                    receipt_id,
                    result: layout.record(&rec),
                });
            }
            Err(_) => {
                rows.push(ParsedRow {
                    line,
                    lineitem_id: None,
                    receipt_id: None,
                    result: Err("This row is broken (its quotes or commas do not line up).".into()),
                });
                if rows.len() > 2_000_000 {
                    break;
                }
            }
        }
    }
    Ok(Parsed { layout, rows })
}

/// The first rows as a person sees them in the preview (names only when `show_people`).
pub fn sample(parsed: &Parsed, n: usize, show_people: bool) -> Vec<Value> {
    parsed
        .rows
        .iter()
        .take(n)
        .map(|r| match &r.result {
            Ok(Record::Gift(g)) => json!({
                "line": r.line,
                "ok": true,
                "lineitem_id": g.lineitem_id,
                "paid_at": hq_core::time::fmt(g.paid_at),
                "amount_cents": g.amount_cents,
                "name": if show_people { person(g.first_name.as_deref(), g.last_name.as_deref()) } else { None },
                "refcode": g.refcode,
                "form_name": g.form_name,
                "recurring": g.recurring.unwrap_or(false),
                "refunded": g.refunded,
            }),
            Ok(Record::Cancel(c)) => json!({
                "line": r.line,
                "ok": true,
                "receipt_id": c.receipt_id,
                "cancelled_at": c.cancelled_at.map(hq_core::time::fmt),
                "amount_cents": c.amount_cents,
                "name": if show_people { person(c.first_name.as_deref(), c.last_name.as_deref()) } else { None },
                "reason": c.reason,
            }),
            Err(e) => json!({ "line": r.line, "ok": false, "reason": e, "lineitem_id": r.lineitem_id }),
        })
        .collect()
}

fn person(first: Option<&str>, last: Option<&str>) -> Option<String> {
    let s = format!("{} {}", first.unwrap_or(""), last.unwrap_or(""))
        .trim()
        .to_string();
    (!s.is_empty()).then_some(s)
}

/// The exact contribution export header recorded in September 2026 (research 3.1), for fixtures and tests.
pub const CONTRIBUTION_HEADER: &str = "Receipt ID,Date,Amount,Recurring Total Months,Recurrence Number,Recipient,Fundraising Page,Fundraising Partner,Reference Code 2,Reference Code,Donor First Name,Donor Last Name,Donor Addr1,Donor Addr2,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,New Express Signup,Comments,Check Number,Check Date,Employer Addr1,Employer Addr2,Employer City,Employer State,Employer ZIP,Employer Country,Donor ID,Fundraiser ID,Fundraiser Recipient ID,Fundraiser Contact Email,Fundraiser Contact First Name,Fundraiser Contact Last Name,Partner ID,Partner Contact Email,Partner Contact First Name,Partner Contact Last Name,Reserved,Lineitem ID,AB Test Name,AB Variation,Recipient Committee,Recipient ID,Recipient Gov ID,Recipient Election,Reserved,Payment ID,Payment Date,Disbursement ID,Disbursement Date,Recovery ID,Recovery Date,Refund ID,Refund Date,Fee,Recur Weekly,ActBlue Express Lane,Reserved,Card Type,Reserved,Reserved,Reserved,Reserved,Mobile,Recurring Upsell Shown,Recurring Upsell Succeeded,Double Down,Smart Recurring,Monthly Recurring Amount,Apple Pay,Card Replaced by Account Updater,ActBlue Express Donor,Custom Field 1 Label,Custom Field 1 Value,Donor US Passport Number,Text Message Opt In,Gift Identifier,Gift Declined,Shipping Addr1,Shipping City,Shipping State,Shipping Zip,Shipping Country,Weekly Recurring Amount,Smart Boost Amount,Smart Boost Shown,Bump Recurring Seen,Bump Recurring Succeeded,Weekly to Monthly Rollover Date,Weekly Recurring Sunset,Recurring Type,Recurring Pledged,Paypal,Kind,Managed Entity Name,Managed Entity Committee Name";

/// The exact cancelled recurring header recorded in September 2026 (research 3.2).
pub const CANCEL_HEADER: &str = "Receipt ID,Recurrence Amount,Total Amount,Initial Pledge Length,Recurrence Frequency,Initial Contribution Date,Cancelled On,Express Donor,Donor First Name,Donor Last Name,Donor Address,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,Reference Code,Bump Recurring Seen,Bump Recurring Succeeded,Contribution Form,Credit Card Expiration,Recurring Period,Recurring Duration,AB Test Name,Weekly Recurring Sunset,Is Paypal,Is Mobile,AB Test Variation,With Express Lane,Express Sign Up,Text Message Option,Gift Declined,Gift Identifier,Smart Boost Amount,Recur Completed,Cancelation Reason,Is Eligible For Express Lane,Sequence,FEC Id,Committee Name,Recurring Amount,Form Name,Form Kind,Managed Entitity Name,Managed Entity Committee Name,Owner Email";

/// Builds a contribution CSV with the real header from rows of `{ header: value }` (blank for anything not given).
/// Used by tests, the dev server's sample data and the stand-in CSV API.
pub fn build_csv(header: &str, rows: &[Vec<(&str, String)>]) -> String {
    let cols: Vec<&str> = header.split(',').collect();
    let mut w = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(Vec::new());
    let _ = w.write_record(&cols);
    for r in rows {
        let mut used = vec![false; cols.len()];
        let line: Vec<String> = cols
            .iter()
            .enumerate()
            .map(|(i, c)| {
                if let Some((_, v)) = r.iter().find(|(k, _)| k == c) {
                    if !used[i] {
                        used[i] = true;
                        return v.clone();
                    }
                }
                String::new()
            })
            .collect();
        let _ = w.write_record(&line);
    }
    let mut out = String::from("\u{feff}");
    out.push_str(&String::from_utf8(w.into_inner().unwrap_or_default()).unwrap_or_default());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gift_row(extra: &[(&'static str, &str)]) -> Vec<(&'static str, String)> {
        let mut v: Vec<(&str, String)> = vec![
            ("Receipt ID", "AB1001".into()),
            ("Date", "2026-12-01 09:30:00".into()),
            ("Amount", "25.00".into()),
            ("Recurrence Number", "1".into()),
            ("Recipient", "Friends of Jane Doe".into()),
            ("Fundraising Page", "jane-doe-2026".into()),
            ("Reference Code", "ig_bio".into()),
            ("Donor First Name", "Avery".into()),
            ("Donor Last Name", "Sample".into()),
            ("Donor ZIP", "06103".into()),
            ("Donor State", "ct".into()),
            ("Donor Email", "Avery@Example.com".into()),
            ("Lineitem ID", "900001".into()),
            ("Recipient Committee", "Friends of Jane Doe".into()),
            ("Fee", "0.99".into()),
            ("Monthly Recurring Amount", "0.00".into()),
            ("Apple Pay", "f".into()),
            ("Paypal", "f".into()),
            ("Donor US Passport Number", "X1234567".into()),
            ("Kind", "page".into()),
        ];
        for (k, val) in extra {
            v.retain(|(kk, _)| kk != k);
            v.push((k, val.to_string()));
        }
        v
    }

    #[test]
    fn reads_the_real_contribution_header() {
        let csv = build_csv(CONTRIBUTION_HEADER, &[gift_row(&[])]);
        let p = parse(csv.as_bytes()).unwrap();
        assert_eq!(p.layout.kind, FileKind::Contributions);
        assert_eq!(p.layout.headers.len(), 101);
        let Ok(Record::Gift(g)) = &p.rows[0].result else {
            panic!("row did not parse: {:?}", p.rows[0].result)
        };
        assert_eq!(g.lineitem_id, "900001");
        assert_eq!(g.amount_cents, 2500);
        assert_eq!(g.fee_cents, Some(99));
        assert_eq!(hq_core::time::fmt(g.paid_at), "2026-12-01T14:30:00Z");
        assert_eq!(g.state.as_deref(), Some("CT"));
        assert_eq!(g.recurring, Some(false));
        assert_eq!(g.recurring_period.as_deref(), Some("once"));
        assert_eq!(g.payment_method.as_deref(), Some("card"));
        assert_eq!(g.kind.as_deref(), Some("contribution"));
        // The passport number is never kept, not even in the original row.
        assert!(g.raw.get("Donor US Passport Number").is_none());
        assert!(!g.raw.to_string().contains("X1234567"));
        assert!(g.raw.get("Reserved").is_none());
        let cols = p.layout.columns();
        assert_eq!(cols.len(), 101);
        assert!(cols.iter().any(|c| c.header == "Donor US Passport Number" && c.status == "never"));
        assert!(cols.iter().any(|c| c.header == "Lineitem ID" && c.status == "used"));
        assert_eq!(cols.iter().filter(|c| c.header == "Reserved").count(), 7);
    }

    #[test]
    fn recurring_and_refunds() {
        let csv = build_csv(
            CONTRIBUTION_HEADER,
            &[
                gift_row(&[
                    ("Recurring Total Months", "unlimited"),
                    ("Recurrence Number", "3"),
                    ("Monthly Recurring Amount", "10.00"),
                    ("Amount", "10.00"),
                ]),
                gift_row(&[
                    ("Lineitem ID", "900002"),
                    ("Recur Weekly", "t"),
                    ("Weekly Recurring Amount", "5.00"),
                    ("Amount", "5.00"),
                ]),
                gift_row(&[
                    ("Lineitem ID", "900003"),
                    ("Refund ID", "77"),
                    ("Refund Date", "2026-12-03 10:00:00"),
                ]),
                gift_row(&[("Lineitem ID", ""), ("Amount", "10")]),
                gift_row(&[("Lineitem ID", "900005"), ("Amount", "ten dollars")]),
                gift_row(&[("Lineitem ID", "900006"), ("Date", "someday")]),
            ],
        );
        let p = parse(csv.as_bytes()).unwrap();
        let g = |i: usize| match &p.rows[i].result {
            Ok(Record::Gift(g)) => g.clone(),
            other => panic!("row {i}: {other:?}"),
        };
        assert_eq!(g(0).recurring_period.as_deref(), Some("monthly"));
        assert_eq!(g(0).recurring_duration, None);
        assert_eq!(g(0).recurrence_number, Some(3));
        assert_eq!(g(0).recurring_amount_cents, Some(1000));
        assert_eq!(g(1).recurring_period.as_deref(), Some("weekly"));
        assert_eq!(g(1).recurring_amount_cents, Some(500));
        assert!(g(2).refunded);
        assert_eq!(hq_core::time::fmt(g(2).refunded_at.unwrap()), "2026-12-03T15:00:00Z");
        assert!(p.rows[3].result.as_ref().unwrap_err().contains("Lineitem ID"));
        assert!(p.rows[4].result.as_ref().unwrap_err().contains("not a number"));
        assert!(p.rows[5].result.as_ref().unwrap_err().contains("date"));
    }

    #[test]
    fn cancellations_and_report_builder() {
        let csv = build_csv(
            CANCEL_HEADER,
            &[vec![
                ("Receipt ID", "AB2002".to_string()),
                ("Recurrence Amount", "19.69".into()),
                ("Recurrence Frequency", "monthly".into()),
                ("Initial Contribution Date", "2026-04-16 12:10:46".into()),
                ("Cancelled On", "2026-06-01 10:00:00".into()),
                ("Recur Completed", "2".into()),
                ("Cancelation Reason", "I only wanted to donate once.".into()),
                ("Credit Card Expiration", "10/2028".into()),
            ]],
        );
        let p = parse(csv.as_bytes()).unwrap();
        assert_eq!(p.layout.kind, FileKind::Cancellations);
        let Ok(Record::Cancel(c)) = &p.rows[0].result else { panic!() };
        assert_eq!(c.receipt_id, "AB2002");
        assert_eq!(c.amount_cents, Some(1969));
        assert_eq!(c.charges, Some(2));
        assert_eq!(c.reason.as_deref(), Some("I only wanted to donate once."));

        let rb = "Order Number,Paid At,Amount,Lineitem ID,Refcode,Recurrence Number,Contribution Form URL\r\nAB3,2026-12-01 09:30:00,50.00,4001,em_1,0,https://secure.actblue.com/donate/jane-doe-2026\r\n";
        let p = parse(rb.as_bytes()).unwrap();
        assert_eq!(p.layout.kind, FileKind::ReportBuilder);
        let Ok(Record::Gift(g)) = &p.rows[0].result else { panic!() };
        assert_eq!(g.receipt_id.as_deref(), Some("AB3"));
        assert_eq!(g.recurrence_number, Some(1));
        assert_eq!(g.refcode.as_deref(), Some("em_1"));
        assert_eq!(g.form_name.as_deref(), Some("jane-doe-2026"));
    }

    #[test]
    fn refuses_other_files_plainly() {
        assert!(parse(b"name,amount\nA,1\n").unwrap_err().contains("does not look like a file from ActBlue"));
        assert!(parse(b"").is_err());
        assert!(parse(b"Order Number,Amount\nAB1,5\n").unwrap_err().contains("Lineitem ID"));
        assert!(parse(b"Lineitem ID,Date\n1,2026-01-01 00:00:00\n").unwrap_err().contains("Amount"));
    }
}
