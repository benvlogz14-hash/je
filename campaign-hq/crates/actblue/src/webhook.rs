//! ActBlue webhooks: one JSON POST per line item for donations, refunds and recurring cancellations
//! (docs/research/actblue-data.md, section 4). Field names are ActBlue's own (secure.actblue.com/docs/custom_integrations).
//! Every field except `contribution.orderNumber` and `lineitems[].lineitemId` is optional, numbers may arrive as
//! strings, and unknown keys are kept in the raw payload.

use serde_json::{Map, Value};

use crate::model::*;

/// What a delivery is, from the address it came to or, failing that, from its body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookKind {
    Contribution,
    Refund,
    Cancellation,
    Unknown,
}

impl HookKind {
    pub fn as_str(self) -> &'static str {
        match self {
            HookKind::Contribution => "contribution",
            HookKind::Refund => "refund",
            HookKind::Cancellation => "cancellation",
            HookKind::Unknown => "unknown",
        }
    }
    pub fn from_path(p: &str) -> Option<HookKind> {
        match p {
            "contributions" | "contribution" | "donations" => Some(HookKind::Contribution),
            "refunds" | "refund" => Some(HookKind::Refund),
            "cancellations" | "cancellation" => Some(HookKind::Cancellation),
            _ => None,
        }
    }
}

/// The rule from the research (section 4.5): `contribution.cancelledAt` means a cancellation; otherwise a line item
/// with `refundedAt` means a refund; otherwise a donation.
pub fn kind_of(body: &Value) -> HookKind {
    if !body.is_object() || body.get("lineitems").is_none() && body.get("contribution").is_none() {
        return HookKind::Unknown;
    }
    if non_null(body.pointer("/contribution/cancelledAt")) {
        return HookKind::Cancellation;
    }
    let refunded = body
        .get("lineitems")
        .and_then(Value::as_array)
        .map(|a| a.iter().any(|li| non_null(li.get("refundedAt"))))
        .unwrap_or(false);
    if refunded {
        HookKind::Refund
    } else {
        HookKind::Contribution
    }
}

fn non_null(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.trim().is_empty(),
        _ => true,
    }
}

/// A string or number as trimmed text.
fn s(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(t) => text(t),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn b(v: Option<&Value>) -> Option<bool> {
    match v? {
        Value::Bool(x) => Some(*x),
        Value::String(t) => flag(t),
        Value::Number(n) => n.as_i64().map(|i| i != 0),
        _ => None,
    }
}

fn money_of(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_f64().map(|f| (f * 100.0).round() as i64),
        Value::String(t) => cents(t),
        _ => None,
    }
}

/// One gift per line item, or the cancellation. Each entry is the record or why it was skipped (with the line item id).
pub fn records(body: &Value, kind: HookKind) -> Vec<(Option<String>, Result<Record, String>)> {
    let kind = if kind == HookKind::Unknown {
        kind_of(body)
    } else {
        kind
    };
    if kind == HookKind::Unknown {
        return vec![(
            None,
            Err("This delivery did not look like an ActBlue notification.".into()),
        )];
    }
    let donor = body.get("donor").cloned().unwrap_or(Value::Null);
    let con = body.get("contribution").cloned().unwrap_or(Value::Null);
    let form = body.get("form").cloned().unwrap_or(Value::Null);
    let items: Vec<Value> = body
        .get("lineitems")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    if kind == HookKind::Cancellation {
        return vec![(None, cancel(&donor, &con, &form, &items).map(|c| Record::Cancel(Box::new(c))))];
    }

    let status = s(con.get("status")).map(|x| x.to_ascii_lowercase());
    if items.is_empty() {
        return vec![(None, Err("The notification had no line items.".into()))];
    }
    items
        .iter()
        .map(|li| {
            let id = s(li.get("lineitemId"));
            let r = if kind == HookKind::Contribution && status.as_deref() == Some("declined") {
                Err("ActBlue declined this card, so no money came in.".to_string())
            } else if kind == HookKind::Contribution && status.as_deref() == Some("pending") {
                Err("ActBlue marked this gift pending. It will be added once it goes through (the next sync confirms it).".to_string())
            } else {
                gift(&donor, &con, &form, li, kind == HookKind::Refund, body).map(|g| Record::Gift(Box::new(g)))
            };
            (id, r)
        })
        .collect()
}

fn refcodes(con: &Value) -> (Option<String>, Option<String>, Option<Map<String, Value>>) {
    let obj = con.get("refcodes").and_then(Value::as_object);
    let pick = |k: &str| obj.and_then(|o| s(o.get(k))).or_else(|| s(con.get(k)));
    let extra: Map<String, Value> = obj
        .map(|o| {
            o.iter()
                .filter(|(k, v)| k.as_str() != "refcode" && k.as_str() != "refcode2" && non_null(Some(v)))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        })
        .unwrap_or_default();
    (
        pick("refcode"),
        pick("refcode2"),
        (!extra.is_empty()).then_some(extra),
    )
}

fn gift(donor: &Value, con: &Value, form: &Value, li: &Value, refund: bool, body: &Value) -> Result<Gift, String> {
    let lineitem_id = s(li.get("lineitemId")).ok_or("The line item has no lineitemId.")?;
    let amount_cents = money_of(li.get("amount")).ok_or("The line item has no amount.")?;
    if amount_cents <= 0 {
        return Err("The amount is zero or less.".into());
    }
    let paid_at = s(li.get("paidAt"))
        .and_then(|t| iso(&t))
        .or_else(|| s(con.get("createdAt")).and_then(|t| iso(&t)))
        .ok_or("The line item has no payment time.")?;
    let fee_cents = money_of(li.get("amountLessAbFees")).map(|net| amount_cents - net);
    let mut period = s(con.get("recurringPeriod")).map(|p| p.to_ascii_lowercase());
    if period.is_none() {
        // Deprecated `isRecurring` meant monthly recurring.
        period = b(con.get("isRecurring")).map(|r| if r { "monthly".into() } else { "once".into() });
    }
    let recurring = period.as_deref().map(|p| p != "once");
    let form_kind = s(form.get("kind"));
    let (refcode, refcode2, extra) = refcodes(con);
    let custom_fields = con
        .get("customFields")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| Some((s(c.get("label"))?, s(c.get("answer")).unwrap_or_default())))
                .collect()
        })
        .unwrap_or_default();
    let employer = donor.get("employerData").cloned().unwrap_or(Value::Null);
    let refunded_at = if refund {
        s(li.get("refundedAt")).and_then(|t| iso(&t))
    } else {
        None
    };
    let mut raw = body.clone();
    // Keep only this line item in the stored copy of a multi-recipient payload.
    if let Some(o) = raw.as_object_mut() {
        o.insert("lineitems".into(), Value::Array(vec![li.clone()]));
    }
    Ok(Gift {
        lineitem_id,
        receipt_id: s(con.get("orderNumber")),
        paid_at,
        amount_cents,
        fee_cents,
        kind: Some(gift_kind(form_kind.as_deref())),
        recurring,
        recurring_period: period.clone(),
        recurring_duration: if recurring == Some(true) {
            s(con.get("recurringDuration")).and_then(|d| duration(&d))
        } else {
            None
        },
        recurrence_number: s(li.get("sequence")).and_then(|x| int(&x)).map(|n| n + 1),
        recurring_amount_cents: money_of(li.get("recurringAmount")).filter(|c| *c > 0),
        first_name: s(donor.get("firstname")),
        last_name: s(donor.get("lastname")),
        email: s(donor.get("email")),
        phone: s(donor.get("phone")),
        addr1: s(donor.get("addr1")),
        addr2: None,
        city: s(donor.get("city")),
        state: s(donor.get("state")).and_then(|x| state_code(&x)),
        zip: s(donor.get("zip")),
        country: s(donor.get("country")),
        occupation: s(employer.get("occupation")),
        employer: s(employer.get("employer")),
        refcode,
        refcode2,
        refcodes_extra: extra,
        form_name: s(con.get("contributionForm")).or_else(|| s(form.get("name"))),
        form_kind,
        form_owner: s(form.get("managingEntityName")),
        partner: None,
        recipient: s(li.get("committeeName")),
        entity_id: s(li.get("entityId")),
        recipient_election: None,
        ab_test_name: s(con.get("abTestName")),
        ab_test_variation: s(con.get("abTestVariation")),
        is_express: b(con.get("isExpress")),
        express_signup: b(con.get("expressSignup")),
        is_mobile: b(con.get("isMobile")),
        payment_method: if b(con.get("isPaypal")) == Some(true) {
            Some("paypal".into())
        } else {
            None
        },
        card_type: None,
        text_opt_in: s(con.get("textMessageOption")).and_then(|t| text_option(&t)),
        gift_declined: b(con.get("giftDeclined")),
        gift_identifier: s(con.get("giftIdentifier")),
        custom_fields,
        disbursement_id: None,
        disbursed_at: s(li.get("disbursedAt")).and_then(|t| iso(&t)),
        refunded_at,
        refunded: refund,
        raw,
    })
}

fn cancel(donor: &Value, con: &Value, form: &Value, items: &[Value]) -> Result<Cancel, String> {
    let receipt_id = s(con.get("orderNumber")).ok_or("The cancellation has no orderNumber.")?;
    let li = items.first().cloned().unwrap_or(Value::Null);
    let lapsed = s(con.get("cancellationType"))
        .map(|t| t.eq_ignore_ascii_case("lapsed"))
        .unwrap_or(false);
    Ok(Cancel {
        receipt_id,
        cancelled_at: s(con.get("cancelledAt")).and_then(|t| iso(&t)),
        reason: s(con.get("cancelationReason")),
        lapsed,
        amount_cents: money_of(li.get("recurringAmount"))
            .or_else(|| money_of(li.get("amount")))
            .filter(|c| *c > 0),
        period: s(con.get("recurringPeriod"))
            .map(|p| p.to_ascii_lowercase())
            .filter(|p| p == "weekly" || p == "monthly"),
        duration: s(con.get("recurPledged"))
            .or_else(|| s(con.get("recurringDuration")))
            .and_then(|d| duration(&d)),
        started_at: s(con.get("createdAt")).and_then(|t| iso(&t)),
        charges: s(con.get("recurCompleted")).and_then(|x| int(&x)),
        form_name: s(con.get("contributionForm")).or_else(|| s(form.get("name"))),
        refcode: refcodes(con).0,
        first_name: s(donor.get("firstname")),
        last_name: s(donor.get("lastname")),
        email: s(donor.get("email")),
        zip: s(donor.get("zip")),
    })
}

/// Line item ids and the total amount in a payload (for the delivery list: no personal details).
pub fn summary(body: &Value) -> (Vec<String>, i64) {
    let items = body
        .get("lineitems")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let ids = items.iter().filter_map(|li| s(li.get("lineitemId"))).collect();
    let total = items.iter().filter_map(|li| money_of(li.get("amount"))).sum();
    (ids, total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Keys and value types of the documented donation payload (research 4.5), with made-up values.
    pub fn donation() -> Value {
        json!({
          "donor": { "firstname": "Avery", "lastname": "Sample", "addr1": "1 Elm St", "city": "Hartford", "state": "ct",
                     "zip": "06103", "country": "United States", "isEligibleForExpressLane": false,
                     "employerData": { "employer": "Example Co", "occupation": "Teacher", "employerAddr1": null,
                                       "employerCity": null, "employerState": null, "employerZip": null, "employerCountry": null },
                     "email": "avery@example.com", "phone": "8605550100" },
          "contribution": { "createdAt": "2026-12-01T09:30:00-05:00", "orderNumber": "AB1001", "contributionForm": "jane-doe-2026",
                            "refcodes": { "refcode": "ig_bio", "refcode2": "hq_abc1234", "refcodeCustom": "x" },
                            "refcode": "old", "refcode2": null, "creditCardExpiration": "10/2028", "recurringPeriod": "once",
                            "recurringDuration": 1, "isRecurring": false, "isPaypal": false, "isMobile": true, "isExpress": false,
                            "withExpressLane": false, "expressSignup": false, "uniqueIdentifier": "abc", "textMessageOption": "opt_in",
                            "customFields": [{ "label": "Volunteer?", "answer": "Yes" }], "status": "approved", "thanksUrl": null,
                            "bumpYourRecurring": null, "merchandise": [] },
          "lineitems": [{ "sequence": 0, "entityId": 12345, "fecId": "PENDING,999999999;", "committeeName": "Friends of Jane Doe",
                          "amount": "25.0", "recurringAmount": null, "paidAt": "2026-12-01T09:30:00-05:00", "paymentId": 1,
                          "lineitemId": 900001, "amountLessAbFees": "24.01" }],
          "form": { "name": "jane-doe-2026", "kind": "page", "ownerEmail": null, "managingEntityName": "Friends of Jane Doe",
                    "managingEntityCommitteeName": "Friends of Jane Doe" }
        })
    }

    #[test]
    fn donation_payload() {
        let body = donation();
        assert_eq!(kind_of(&body), HookKind::Contribution);
        let recs = records(&body, HookKind::Unknown);
        assert_eq!(recs.len(), 1);
        let Ok(Record::Gift(g)) = &recs[0].1 else { panic!("{:?}", recs[0].1) };
        assert_eq!(g.lineitem_id, "900001");
        assert_eq!(g.amount_cents, 2500);
        assert_eq!(g.fee_cents, Some(99));
        assert_eq!(g.refcode.as_deref(), Some("ig_bio"));
        assert_eq!(g.refcode2.as_deref(), Some("hq_abc1234"));
        assert_eq!(g.refcodes_extra.as_ref().unwrap()["refcodeCustom"], "x");
        assert_eq!(g.recurrence_number, Some(1));
        assert_eq!(g.recurring, Some(false));
        assert_eq!(g.recurring_duration, None);
        assert_eq!(g.state.as_deref(), Some("CT"));
        assert_eq!(g.text_opt_in, Some(true));
        assert_eq!(g.custom_fields, vec![("Volunteer?".to_string(), "Yes".to_string())]);
        assert_eq!(hq_core::time::fmt(g.paid_at), "2026-12-01T14:30:00Z");
    }

    #[test]
    fn refunds_cancellations_and_declines() {
        let mut body = donation();
        body["lineitems"][0]["refundedAt"] = json!("2026-12-03T10:00:00-05:00");
        body["lineitems"][0]["disbursedAt"] = Value::Null;
        assert_eq!(kind_of(&body), HookKind::Refund);
        let recs = records(&body, HookKind::Unknown);
        let Ok(Record::Gift(g)) = &recs[0].1 else { panic!() };
        assert!(g.refunded);
        assert_eq!(hq_core::time::fmt(g.refunded_at.unwrap()), "2026-12-03T15:00:00Z");

        let mut body = donation();
        body["contribution"]["cancelledAt"] = json!("2026-12-05T10:00:00-05:00");
        body["contribution"]["recurringType"] = json!("initially weekly");
        body["contribution"]["cancelationReason"] = json!("I only wanted to donate once.");
        body["contribution"]["recurCompleted"] = json!(5);
        body["contribution"]["recurPledged"] = json!("3");
        body["contribution"]["cancellationType"] = json!("Lapsed");
        assert_eq!(kind_of(&body), HookKind::Cancellation);
        let recs = records(&body, HookKind::Unknown);
        let Ok(Record::Cancel(c)) = &recs[0].1 else { panic!() };
        assert_eq!(c.receipt_id, "AB1001");
        assert_eq!(c.charges, Some(5));
        assert_eq!(c.duration, Some(3));
        assert!(c.lapsed);

        let mut body = donation();
        body["contribution"]["status"] = json!("declined");
        assert!(records(&body, HookKind::Unknown)[0].1.as_ref().unwrap_err().contains("declined"));
        assert_eq!(kind_of(&json!({"hello": 1})), HookKind::Unknown);
        assert!(records(&json!([1, 2]), HookKind::Unknown)[0].1.is_err());
    }

    #[test]
    fn numbers_as_strings_and_strings_as_numbers() {
        let mut body = donation();
        body["lineitems"][0]["lineitemId"] = json!("900001");
        body["lineitems"][0]["amount"] = json!(25.0);
        body["lineitems"][0]["sequence"] = json!("2");
        body["contribution"]["recurringPeriod"] = Value::Null;
        body["contribution"]["isRecurring"] = json!("true");
        body["contribution"]["recurringDuration"] = json!("infinite");
        let recs = records(&body, HookKind::Contribution);
        let Ok(Record::Gift(g)) = &recs[0].1 else { panic!() };
        assert_eq!(g.lineitem_id, "900001");
        assert_eq!(g.amount_cents, 2500);
        assert_eq!(g.recurrence_number, Some(3));
        assert_eq!(g.recurring_period.as_deref(), Some("monthly"));
        assert_eq!(g.recurring_duration, None);
    }
}
