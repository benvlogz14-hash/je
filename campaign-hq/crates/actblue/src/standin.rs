//! A stand-in for ActBlue, for tests and the dev server only (the real server never mounts it):
//! - [`FakeGift`] writes the same made-up gift as a contribution CSV row, a refund row, a cancellation row and the
//!   documented webhook payloads, so tests can prove that every path gives the same rows;
//! - [`StandIn`] answers ActBlue's two CSV API endpoints (`POST /api/v1/csvs`, `GET /api/v1/csvs/{id}`) and serves the
//!   presigned download, with the documented status codes (404 for an unknown id, 401 for bad credentials, 429).
//!
//! Every value here is made up. Header names and payload keys are ActBlue's documented ones (see the research file).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use chrono::{NaiveDateTime, TimeZone};
use serde_json::{json, Value};

use crate::csvfile::{build_csv, CANCEL_HEADER, CONTRIBUTION_HEADER};
use crate::model::ACTBLUE_TZ;

/// One made-up gift with everything the three paths need.
#[derive(Clone, Debug, Default)]
pub struct FakeGift {
    pub lineitem: String,
    pub receipt: String,
    /// Eastern wall clock, `2026-12-01 09:30:00`.
    pub date: String,
    pub amount: String,
    pub fee: String,
    pub first: String,
    pub last: String,
    pub email: Option<String>,
    pub phone: String,
    pub addr1: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub occupation: String,
    pub employer: String,
    pub refcode: Option<String>,
    pub refcode2: Option<String>,
    pub form: String,
    pub form_kind: String,
    pub mobile: bool,
    pub express: bool,
    pub text_opt: String,
    /// `(period "monthly"|"weekly", charge number counting from 1, months pledged or None, amount each time)`.
    pub recurring: Option<(String, i64, Option<i64>, String)>,
    /// Eastern wall clock of the refund.
    pub refund_date: Option<String>,
    pub ab: Option<(String, String)>,
}

/// An Eastern wall-clock time as ISO 8601 with its offset, as webhooks write it.
pub fn eastern_iso(s: &str) -> String {
    let n = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").expect("fixture date");
    ACTBLUE_TZ
        .from_local_datetime(&n)
        .earliest()
        .expect("fixture date")
        .to_rfc3339()
}

pub const COMMITTEE: &str = "Friends of Jane Doe";
pub const ENTITY_ID: &str = "123456";

fn tf(b: bool) -> String {
    if b { "t" } else { "f" }.to_string()
}

impl FakeGift {
    /// A one-time gift with sensible made-up details.
    pub fn new(lineitem: &str, receipt: &str, date: &str, amount: &str, first: &str, last: &str) -> FakeGift {
        let cents = crate::model::cents(amount).unwrap_or(0);
        let fee = (cents as f64 * 0.0395).round() as i64;
        FakeGift {
            lineitem: lineitem.into(),
            receipt: receipt.into(),
            date: date.into(),
            amount: amount.into(),
            fee: format!("{}.{:02}", fee / 100, fee % 100),
            first: first.into(),
            last: last.into(),
            email: Some(format!("{}.{}@example.com", first.to_lowercase(), last.to_lowercase())),
            phone: "5555550100".into(),
            addr1: "1 Sample St".into(),
            city: "Hartford".into(),
            state: "CT".into(),
            zip: "06103".into(),
            occupation: "Teacher".into(),
            employer: "Example School".into(),
            refcode: None,
            refcode2: None,
            form: "jane-doe-2026".into(),
            form_kind: "page".into(),
            mobile: true,
            express: false,
            text_opt: "unknown".into(),
            recurring: None,
            refund_date: None,
            ab: None,
        }
    }

    fn amount_less_fees(&self) -> String {
        let a = crate::model::cents(&self.amount).unwrap_or(0);
        let f = crate::model::cents(&self.fee).unwrap_or(0);
        let n = a - f;
        format!("{}.{:02}", n / 100, n % 100)
    }

    /// The row in the contribution export (`paid_contributions`, or `refunded_contributions` when `refunded`).
    pub fn csv_row(&self, refunded: bool) -> Vec<(&'static str, String)> {
        let mut v: Vec<(&'static str, String)> = vec![
            ("Receipt ID", self.receipt.clone()),
            ("Date", self.date.clone()),
            ("Amount", self.amount.clone()),
            ("Recipient", COMMITTEE.into()),
            ("Fundraising Page", self.form.clone()),
            ("Donor First Name", self.first.clone()),
            ("Donor Last Name", self.last.clone()),
            ("Donor Addr1", self.addr1.clone()),
            ("Donor City", self.city.clone()),
            ("Donor State", self.state.clone()),
            ("Donor ZIP", self.zip.clone()),
            ("Donor Country", "United States".into()),
            ("Donor Occupation", self.occupation.clone()),
            ("Donor Employer", self.employer.clone()),
            ("Donor Email", self.email.clone().unwrap_or_default()),
            ("Donor Phone", self.phone.clone()),
            ("New Express Signup", "f".into()),
            ("Donor ID", format!("9{}", self.lineitem)),
            ("Lineitem ID", self.lineitem.clone()),
            ("Recipient Committee", COMMITTEE.into()),
            ("Recipient ID", ENTITY_ID.into()),
            ("Recipient Gov ID", "C00000000".into()),
            ("Payment ID", format!("7{}", self.lineitem)),
            ("Payment Date", self.date.clone()),
            ("Fee", self.fee.clone()),
            ("ActBlue Express Lane", "f".into()),
            ("Mobile", tf(self.mobile)),
            ("Apple Pay", "f".into()),
            ("Paypal", "f".into()),
            ("ActBlue Express Donor", tf(self.express)),
            ("Text Message Opt In", self.text_opt.clone()),
            ("Kind", self.form_kind.clone()),
            ("Managed Entity Name", COMMITTEE.into()),
            ("Managed Entity Committee Name", COMMITTEE.into()),
            ("Monthly Recurring Amount", "0.00".into()),
            ("Recurrence Number", "1".into()),
            ("Recurring Pledged", "1".into()),
        ];
        let mut set = |k: &'static str, val: String| {
            v.retain(|(kk, _)| *kk != k);
            v.push((k, val));
        };
        if let Some(r) = &self.refcode {
            set("Reference Code", r.clone());
        }
        if let Some(r) = &self.refcode2 {
            set("Reference Code 2", r.clone());
        }
        if let Some((name, var)) = &self.ab {
            set("AB Test Name", name.clone());
            set("AB Variation", var.clone());
        }
        if let Some((period, n, months, each)) = &self.recurring {
            set("Recurrence Number", n.to_string());
            set(
                "Recurring Total Months",
                months.map(|m| m.to_string()).unwrap_or_else(|| "unlimited".into()),
            );
            set("Recurring Pledged", months.map(|m| m.to_string()).unwrap_or_else(|| "forever".into()));
            if period == "weekly" {
                set("Recur Weekly", "t".into());
                set("Weekly Recurring Amount", each.clone());
            } else {
                set("Monthly Recurring Amount", each.clone());
            }
            set("Recurring Type", format!("initially {period}"));
        }
        if refunded {
            if let Some(d) = &self.refund_date {
                set("Refund ID", format!("5{}", self.lineitem));
                set("Refund Date", d.clone());
            }
        }
        v
    }

    /// The documented webhook body for this gift (a donation, or the refund notification).
    pub fn webhook(&self, refund: bool) -> Value {
        let (period, seq, duration, each) = match &self.recurring {
            Some((p, n, m, each)) => (
                p.clone(),
                n - 1,
                m.map(|m| json!(m)).unwrap_or(json!("infinite")),
                json!(each),
            ),
            None => ("once".into(), 0, json!(1), Value::Null),
        };
        let mut refcodes = serde_json::Map::new();
        if let Some(r) = &self.refcode {
            refcodes.insert("refcode".into(), json!(r));
        }
        if let Some(r) = &self.refcode2 {
            refcodes.insert("refcode2".into(), json!(r));
        }
        let mut donor = json!({
            "firstname": self.first, "lastname": self.last, "addr1": self.addr1, "city": self.city,
            "state": self.state, "zip": self.zip, "country": "United States", "isEligibleForExpressLane": false,
            "employerData": { "employer": self.employer, "occupation": self.occupation, "employerAddr1": null,
                              "employerCity": null, "employerState": null, "employerZip": null, "employerCountry": null },
            "phone": self.phone,
        });
        if let Some(e) = &self.email {
            donor["email"] = json!(e);
        }
        let mut li = json!({
            "sequence": seq, "entityId": ENTITY_ID.parse::<i64>().unwrap_or(0), "fecId": "C00000000",
            "committeeName": COMMITTEE, "amount": self.amount, "recurringAmount": each,
            "paidAt": eastern_iso(&self.date), "paymentId": 1, "lineitemId": self.lineitem.parse::<i64>().unwrap_or(0),
            "amountLessAbFees": self.amount_less_fees(),
        });
        if refund {
            if let Some(d) = &self.refund_date {
                li["refundedAt"] = json!(eastern_iso(d));
                li["disbursedAt"] = Value::Null;
                li["recoveredAt"] = Value::Null;
            }
        }
        json!({
            "donor": donor,
            "contribution": {
                "createdAt": eastern_iso(&self.date), "orderNumber": self.receipt, "contributionForm": self.form,
                "refcodes": refcodes, "refcode": self.refcode, "refcode2": self.refcode2,
                "creditCardExpiration": "10/2030", "recurringPeriod": period, "recurringDuration": duration,
                "weeklyRecurringSunset": null, "abTestName": self.ab.as_ref().map(|a| a.0.clone()),
                "isRecurring": self.recurring.is_some(), "isPaypal": false, "isMobile": self.mobile,
                "abTestVariation": self.ab.as_ref().map(|a| a.1.clone()), "isExpress": self.express,
                "withExpressLane": false, "expressSignup": false, "uniqueIdentifier": format!("u{}", self.lineitem),
                "textMessageOption": self.text_opt, "giftDeclined": null, "giftIdentifier": null,
                "shippingName": null, "shippingAddr1": null, "shippingCity": null, "shippingState": null,
                "shippingZip": null, "shippingCountry": null, "smartBoostAmount": null, "customFields": [],
                "merchandise": [], "bumpYourRecurring": null, "status": "approved", "thanksUrl": null,
            },
            "lineitems": [li],
            "form": { "name": self.form, "kind": self.form_kind, "ownerEmail": null,
                      "managingEntityName": COMMITTEE, "managingEntityCommitteeName": COMMITTEE },
        })
    }
}

/// A cancelled recurring series, for the cancellation CSV and webhook.
#[derive(Clone, Debug)]
pub struct FakeCancel {
    pub gift: FakeGift,
    /// Eastern wall clock of the cancellation.
    pub cancelled: String,
    pub reason: String,
    pub completed: i64,
}

impl FakeCancel {
    pub fn csv_row(&self) -> Vec<(&'static str, String)> {
        let g = &self.gift;
        let (period, _, months, each) = g.recurring.clone().unwrap_or(("monthly".into(), 1, None, g.amount.clone()));
        vec![
            ("Receipt ID", g.receipt.clone()),
            ("Recurrence Amount", each.clone()),
            ("Total Amount", each.clone()),
            ("Initial Pledge Length", months.map(|m| m.to_string()).unwrap_or_else(|| "unlimited".into())),
            ("Recurrence Frequency", period.clone()),
            ("Initial Contribution Date", g.date.clone()),
            ("Cancelled On", self.cancelled.clone()),
            ("Express Donor", tf(g.express)),
            ("Donor First Name", g.first.clone()),
            ("Donor Last Name", g.last.clone()),
            ("Donor ZIP", g.zip.clone()),
            ("Donor Email", g.email.clone().unwrap_or_default()),
            ("Contribution Form", g.form.clone()),
            ("Credit Card Expiration", "10/2030".into()),
            ("Recurring Period", period),
            ("Recur Completed", self.completed.to_string()),
            ("Cancelation Reason", self.reason.clone()),
            ("Committee Name", COMMITTEE.into()),
            ("Recurring Amount", each),
            ("Form Name", g.form.clone()),
            ("Form Kind", g.form_kind.clone()),
        ]
    }

    pub fn webhook(&self) -> Value {
        let mut body = self.gift.webhook(false);
        body["contribution"]["cancelledAt"] = json!(eastern_iso(&self.cancelled));
        body["contribution"]["cancelationReason"] = json!(self.reason);
        body["contribution"]["recurCompleted"] = json!(self.completed);
        body["contribution"]["cancellationType"] = json!("Active");
        body["contribution"]["recurringType"] = json!("initially monthly");
        body
    }
}

/// The contribution export for these gifts.
pub fn paid_csv(gifts: &[FakeGift]) -> String {
    build_csv(CONTRIBUTION_HEADER, &gifts.iter().map(|g| g.csv_row(false)).collect::<Vec<_>>())
}

/// The refunded contributions export (only gifts with a refund date).
pub fn refunded_csv(gifts: &[FakeGift]) -> String {
    build_csv(
        CONTRIBUTION_HEADER,
        &gifts.iter().filter(|g| g.refund_date.is_some()).map(|g| g.csv_row(true)).collect::<Vec<_>>(),
    )
}

pub fn cancelled_csv(c: &[FakeCancel]) -> String {
    build_csv(CANCEL_HEADER, &c.iter().map(|x| x.csv_row()).collect::<Vec<_>>())
}

// ---------------------------------------------------------------------------------------------------------------
// The CSV API stand-in.

#[derive(Default)]
struct Export {
    csv_type: String,
    from: String,
    to: String,
    polls: u32,
    client: String,
}

/// The data one client id sees.
#[derive(Clone, Default)]
pub struct Dataset {
    pub secret: String,
    pub gifts: Vec<FakeGift>,
    pub cancels: Vec<FakeCancel>,
    /// Answer every create with 429.
    pub slow: bool,
}

#[derive(Clone, Default)]
pub struct StandIn {
    clients: Arc<Mutex<HashMap<String, Dataset>>>,
    exports: Arc<Mutex<HashMap<String, Export>>>,
    /// Every create request: `(client, csv_type, from, to)`.
    pub requests: Arc<Mutex<Vec<(String, String, String, String)>>>,
    /// The base address (set once the server is listening).
    pub base: Arc<Mutex<String>>,
}

impl StandIn {
    pub fn new() -> StandIn {
        StandIn::default()
    }
    pub fn set_client(&self, id: &str, data: Dataset) {
        self.clients.lock().expect("lock").insert(id.to_string(), data);
    }
    pub fn requests_for(&self, client: &str) -> Vec<(String, String, String)> {
        self.requests
            .lock()
            .expect("lock")
            .iter()
            .filter(|r| r.0 == client)
            .map(|r| (r.1.clone(), r.2.clone(), r.3.clone()))
            .collect()
    }

    fn auth(&self, headers: &HeaderMap) -> Option<(String, Dataset)> {
        let v = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
        let raw = base64::engine::general_purpose::STANDARD
            .decode(v.strip_prefix("Basic ")?.trim())
            .ok()?;
        let s = String::from_utf8(raw).ok()?;
        let (u, p) = s.split_once(':')?;
        let c = self.clients.lock().ok()?.get(u).cloned()?;
        (c.secret == p).then(|| (u.to_string(), c))
    }

    /// The routes, to mount at the root of a test server or under a prefix of the dev server.
    /// `prefix` is the path the routes are nested under (empty for a server of their own).
    pub fn router<S: Clone + Send + Sync + 'static>(&self) -> Router<S> {
        Router::new()
            .route("/api/v1/csvs", axum::routing::post(create))
            .route("/api/v1/csvs/{id}", get(status))
            .route("/download/{id}", get(download))
            .with_state(self.clone())
    }

    /// Serves the stand-in on a free port on this computer, on a thread of its own (so it outlives any one test's
    /// runtime), and returns its base address.
    pub fn serve_local(&self) -> String {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        std_listener.set_nonblocking(true).expect("nonblocking");
        let addr = std_listener.local_addr().expect("addr");
        let base = format!("http://{addr}");
        *self.base.lock().expect("lock") = base.clone();
        let r: Router = self.router();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("runtime");
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(std_listener).expect("listener");
                let _ = axum::serve(listener, r).await;
            });
        });
        base
    }
}

fn err(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "errors": [{ "message": msg }] }))).into_response()
}

async fn create(State(s): State<StandIn>, headers: HeaderMap, Json(b): Json<Value>) -> Response {
    let Some((client, data)) = s.auth(&headers) else {
        return err(StatusCode::UNAUTHORIZED, "Unauthorized");
    };
    if data.slow {
        return err(StatusCode::TOO_MANY_REQUESTS, "Too many requests");
    }
    let ty = b["csv_type"].as_str().unwrap_or("").to_string();
    let from = b["date_range_start"].as_str().unwrap_or("").to_string();
    let to = b["date_range_end"].as_str().unwrap_or("").to_string();
    let ok_date = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok();
    if !ok_date(&from) || !ok_date(&to) {
        return err(
            StatusCode::UNPROCESSABLE_ENTITY,
            "date_range_start or date_range_end is invalid, please use a valid date with the format YYYY-MM-DD",
        );
    }
    let id = format!("{:08x}-17a4-11eb-adc1-0242ac120002", rand_u32());
    s.requests
        .lock()
        .expect("lock")
        .push((client.clone(), ty.clone(), from.clone(), to.clone()));
    s.exports.lock().expect("lock").insert(
        id.clone(),
        Export {
            csv_type: ty,
            from,
            to,
            polls: 0,
            client,
        },
    );
    // ActBlue's own example has a stray trailing comma.
    Response::builder()
        .status(StatusCode::ACCEPTED)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(format!("{{ \"id\": \"{id}\", }}")))
        .expect("response")
}

fn rand_u32() -> u32 {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0x1000);
    N.fetch_add(1, Ordering::Relaxed)
}

async fn status(State(s): State<StandIn>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    let Some((client, _)) = s.auth(&headers) else {
        return err(StatusCode::UNAUTHORIZED, "Unauthorized");
    };
    let mut ex = s.exports.lock().expect("lock");
    let Some(e) = ex.get_mut(&id).filter(|e| e.client == client) else {
        return err(StatusCode::NOT_FOUND, "CSV request not found");
    };
    e.polls += 1;
    if e.polls < 2 {
        return Json(json!({ "id": id, "status": "in_progress", "download_url": null })).into_response();
    }
    let base = s.base.lock().expect("lock").clone();
    Json(json!({ "id": id, "status": "complete", "download_url": format!("{base}/download/{id}") })).into_response()
}

async fn download(State(s): State<StandIn>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    // Presigned: no sign-in header expected (and none should be sent).
    if headers.get(header::AUTHORIZATION).is_some() {
        return (StatusCode::BAD_REQUEST, "no auth header on presigned urls").into_response();
    }
    let ex = s.exports.lock().expect("lock");
    let Some(e) = ex.get(&id) else {
        return (StatusCode::FORBIDDEN, "expired").into_response();
    };
    let data = s.clients.lock().expect("lock").get(&e.client).cloned().unwrap_or_default();
    // Dates compare as text (`YYYY-MM-DD HH:MM:SS` against `YYYY-MM-DD`): start inclusive, end exclusive.
    let within = |d: &str| d >= e.from.as_str() && d < e.to.as_str();
    let body = match e.csv_type.as_str() {
        "paid_contributions" => paid_csv(
            &data
                .gifts
                .iter()
                .filter(|g| within(&g.date))
                .cloned()
                .collect::<Vec<_>>(),
        ),
        "refunded_contributions" => refunded_csv(
            &data
                .gifts
                .iter()
                .filter(|g| g.refund_date.as_deref().map(within).unwrap_or(false))
                .cloned()
                .collect::<Vec<_>>(),
        ),
        "cancelled_recurring_contributions" => cancelled_csv(
            &data
                .cancels
                .iter()
                .filter(|c| within(&c.cancelled))
                .cloned()
                .collect::<Vec<_>>(),
        ),
        _ => String::new(),
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv")
        .body(Body::from(body))
        .expect("response")
}
