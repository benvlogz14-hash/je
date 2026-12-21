//! Tracked short links (`<public_url>/l/<code>`) and gift attribution.
//!
//! A donate link stores the ActBlue form address with `refcode=<refcode>` and `refcode2=hq_<code>`, so when the gift
//! comes back from ActBlue, `attribute` can tie it to the person, the node and the flow or broadcast.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::auth::routes::{plain_response, ClientMeta};
use crate::error::{internal, invalid, Result};
use crate::ids;
use crate::money;
use crate::state::AppState;
use crate::time;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct NewLink {
    /// The destination; for `kind: "donate"` the ActBlue form address (the campaign's default form when empty).
    pub url: String,
    /// `generic` (default) or `donate`.
    pub kind: String,
    pub label: Option<String>,
    pub refcode: Option<String>,
    /// flow | broadcast | sequence | growth | manual | schedule
    pub source_type: Option<String>,
    pub source_id: Option<String>,
    pub node_id: Option<String>,
    /// Set when the link is made for one person.
    pub contact_id: Option<String>,
    pub created_by: Option<String>,
    /// Donate links only: pre-select an amount.
    pub amount_cents: Option<i64>,
    /// Donate links only: pre-tick the monthly option.
    pub recurring: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Link {
    pub id: String,
    pub code: String,
    pub url: String,
    pub kind: String,
    pub label: Option<String>,
    pub refcode: Option<String>,
    pub refcode2: Option<String>,
    pub source_type: Option<String>,
    pub source_id: Option<String>,
    pub node_id: Option<String>,
    pub contact_id: Option<String>,
    pub clicks: i64,
    pub created_at: String,
    /// `<public_url>/l/<code>`
    pub short_url: String,
}

impl Link {
    fn from_row(r: &rusqlite::Row<'_>, cfg: &crate::state::Config) -> rusqlite::Result<Link> {
        let code: String = r.get("code")?;
        Ok(Link {
            id: r.get("id")?,
            short_url: cfg.url(&format!("/l/{code}")),
            code,
            url: r.get("url")?,
            kind: r.get("kind")?,
            label: r.get("label")?,
            refcode: r.get("refcode")?,
            refcode2: r.get("refcode2")?,
            source_type: r.get("source_type")?,
            source_id: r.get("source_id")?,
            node_id: r.get("node_id")?,
            contact_id: r.get("contact_id")?,
            clicks: r.get("clicks")?,
            created_at: r.get("created_at")?,
        })
    }
}

/// Lower-case letters, digits, `_` and `-`, at most 64 characters (safe under any ActBlue rule).
pub fn clean_refcode(s: &str) -> Result<String> {
    let t = s.trim().to_lowercase();
    if t.is_empty()
        || t.len() > 64
        || !t
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err(invalid(
            "Ref codes may use lower-case letters, numbers, dashes and underscores, up to 64 characters.",
        ));
    }
    Ok(t)
}

fn check_web_url(u: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(u.trim())
        .map_err(|_| invalid("Please paste a full web address, starting with https://."))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(invalid(
            "Please paste a full web address, starting with https://.",
        ));
    }
    Ok(parsed)
}

/// The ActBlue form address with our parameters: `refcode`, `refcode2`, `amount` (dollars) and `recurring=1`.
/// Any of those already on the address are replaced; other parameters are kept.
pub fn donate_url(
    form_url: &str,
    refcode: Option<&str>,
    refcode2: Option<&str>,
    amount_cents: Option<i64>,
    recurring: bool,
) -> Result<String> {
    let mut u = check_web_url(form_url)?;
    let ours = ["refcode", "refcode2", "amount", "recurring"];
    let kept: Vec<(String, String)> = u
        .query_pairs()
        .filter(|(k, _)| !ours.contains(&k.as_ref()))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    {
        let mut q = u.query_pairs_mut();
        q.clear();
        for (k, v) in &kept {
            q.append_pair(k, v);
        }
        if let Some(r) = refcode.filter(|s| !s.is_empty()) {
            q.append_pair("refcode", r);
        }
        if let Some(r) = refcode2.filter(|s| !s.is_empty()) {
            q.append_pair("refcode2", r);
        }
        if let Some(a) = amount_cents.filter(|a| *a > 0) {
            q.append_pair("amount", &money::dollars_param(a));
        }
        if recurring {
            q.append_pair("recurring", "1");
        }
    }
    if u.query() == Some("") {
        u.set_query(None);
    }
    Ok(u.to_string())
}

/// Makes a tracked link. For `kind: "donate"` the stored address is built with [`donate_url`] (using the
/// campaign's default form when `url` is empty).
pub async fn create(state: &AppState, l: NewLink) -> Result<Link> {
    let kind = if l.kind.is_empty() {
        "generic".to_string()
    } else {
        l.kind.clone()
    };
    if !matches!(kind.as_str(), "generic" | "donate") {
        return Err(invalid("A link is either a donate link or a plain link."));
    }
    let refcode = match l.refcode.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(r) => Some(clean_refcode(r)?),
        None => None,
    };
    let base = if kind == "donate" && l.url.trim().is_empty() {
        let c = crate::campaign::Campaign::load(state).await?;
        if c.donate_url.is_empty() {
            return Err(invalid(
                "Add the campaign's ActBlue donate page in Settings before making donate links.",
            ));
        }
        c.donate_url
    } else {
        check_web_url(&l.url)?;
        l.url.trim().to_string()
    };
    let cfg = state.cfg.clone();
    state
        .db
        .call(move |c| {
            for _ in 0..8 {
                let code = ids::short_code(7);
                let taken: Option<i64> = c
                    .query_row("SELECT 1 FROM links WHERE code = ?1", [&code], |r| r.get(0))
                    .optional()?;
                if taken.is_some() {
                    continue;
                }
                let refcode2 = (kind == "donate").then(|| format!("hq_{code}"));
                let url = if kind == "donate" {
                    donate_url(&base, refcode.as_deref(), refcode2.as_deref(), l.amount_cents, l.recurring)?
                } else {
                    base.clone()
                };
                let id = ids::new_id("lnk");
                c.execute(
                    "INSERT INTO links (id, code, url, kind, label, refcode, refcode2, source_type, source_id, node_id,
                       contact_id, created_by, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    rusqlite::params![
                        id,
                        code,
                        url,
                        kind,
                        l.label,
                        refcode,
                        refcode2,
                        l.source_type,
                        l.source_id,
                        l.node_id,
                        l.contact_id,
                        l.created_by,
                        time::now()
                    ],
                )?;
                return c
                    .query_row("SELECT * FROM links WHERE id = ?1", [&id], |r| Link::from_row(r, &cfg))
                    .map_err(Into::into);
            }
            Err(internal("could not find a free link code"))
        })
        .await
}

pub fn get_by_code(c: &Connection, cfg: &crate::state::Config, code: &str) -> Result<Option<Link>> {
    Ok(
        c.query_row("SELECT * FROM links WHERE code = ?1", [code], |r| {
            Link::from_row(r, cfg)
        })
        .optional()?,
    )
}

/// What [`attribute`] tied a gift to.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Attribution {
    pub lineitem_id: String,
    pub link_id: Option<String>,
    pub contact_id: Option<String>,
    pub source_type: Option<String>,
    pub source_id: Option<String>,
    pub node_id: Option<String>,
    pub refcode: Option<String>,
    pub amount_cents: i64,
    /// False when this gift was already attributed earlier (nothing was added twice).
    pub new: bool,
}

/// Called by the ActBlue ingest for every new gift. When `refcode2` is `hq_<code>` of one of our links, it writes
/// `attributions`, adds the gift to the person's total, ties the donor to the person and returns what it found.
/// Safe to call twice for the same gift.
pub fn attribute(
    c: &Connection,
    lineitem_id: &str,
    refcode: Option<&str>,
    refcode2: Option<&str>,
    amount_cents: i64,
    paid_at: &str,
) -> Result<Option<Attribution>> {
    let Some(code) = refcode2.and_then(|r| r.trim().strip_prefix("hq_")) else {
        return Ok(None);
    };
    let link: Option<(String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)> = c
        .query_row(
            "SELECT id, contact_id, source_type, source_id, node_id, refcode FROM links WHERE code = ?1",
            [code.to_lowercase()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;
    let Some((link_id, contact_id, source_type, source_id, node_id, link_ref)) = link else {
        return Ok(None);
    };
    let refcode = refcode.map(|s| s.to_string()).or(link_ref);
    let inserted = c.execute(
        "INSERT OR IGNORE INTO attributions (lineitem_id, link_id, contact_id, source_type, source_id, node_id,
           refcode, amount_cents, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            lineitem_id,
            link_id,
            contact_id,
            source_type,
            source_id,
            node_id,
            refcode,
            amount_cents,
            paid_at
        ],
    )? == 1;
    if inserted {
        if let Some(cid) = &contact_id {
            let donor: Option<String> = c
                .query_row(
                    "SELECT donor_id FROM ab_contributions WHERE lineitem_id = ?1",
                    [lineitem_id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            c.execute(
                "UPDATE msg_contacts SET donated_cents = donated_cents + ?2, donor_id = COALESCE(?3, donor_id),
                   updated_at = ?4 WHERE id = ?1",
                rusqlite::params![cid, amount_cents, donor, time::now()],
            )?;
            if let Some(d) = &donor {
                c.execute(
                    "UPDATE ab_donors SET contact_id = COALESCE(contact_id, ?2) WHERE id = ?1",
                    rusqlite::params![d, cid],
                )?;
            }
        }
    }
    let row = c.query_row(
        "SELECT lineitem_id, link_id, contact_id, source_type, source_id, node_id, refcode, amount_cents
         FROM attributions WHERE lineitem_id = ?1",
        [lineitem_id],
        |r| {
            Ok(Attribution {
                lineitem_id: r.get(0)?,
                link_id: r.get(1)?,
                contact_id: r.get(2)?,
                source_type: r.get(3)?,
                source_id: r.get(4)?,
                node_id: r.get(5)?,
                refcode: r.get(6)?,
                amount_cents: r.get(7)?,
                new: inserted,
            })
        },
    )?;
    Ok(Some(row))
}

/// Keeps a flood of hits on a public link (printed on posters, sent in messages) from filling the database or the
/// event stream. In memory only: a restart starts it empty, which is fine for counting.
#[derive(Default)]
struct ClickGuard {
    /// Hits per address in the current minute.
    per_ip: HashMap<String, (Instant, u32)>,
    /// When a link was last counted for an address.
    counted: HashMap<(String, String), Instant>,
    /// When a click event was last sent for a link.
    published: HashMap<String, Instant>,
}

/// Hits per address per minute that are still counted.
const CLICKS_PER_MINUTE: u32 = 30;
/// Hits per address per minute before the address is asked to slow down.
const HITS_PER_MINUTE: u32 = 300;
/// The same address clicking the same link again within this time is not counted again.
const SAME_CLICK: Duration = Duration::from_secs(5 * 60);
/// At most one click event per link this often.
const EVENT_GAP: Duration = Duration::from_secs(5);

enum ClickVerdict {
    /// Count it (and maybe send the event).
    Count { publish: bool },
    /// Send the browser on without counting.
    Skip,
    /// Too many hits from this address.
    Refuse,
}

fn click_guard() -> &'static Mutex<ClickGuard> {
    static G: OnceLock<Mutex<ClickGuard>> = OnceLock::new();
    G.get_or_init(|| Mutex::new(ClickGuard::default()))
}

fn judge_click(ip: &str, code: &str) -> ClickVerdict {
    let now = Instant::now();
    let mut g = click_guard().lock().unwrap();
    if g.per_ip.len() > 50_000 || g.counted.len() > 50_000 || g.published.len() > 50_000 {
        g.per_ip.retain(|_, (t, _)| now.duration_since(*t) < Duration::from_secs(60));
        g.counted.retain(|_, t| now.duration_since(*t) < SAME_CLICK);
        g.published.retain(|_, t| now.duration_since(*t) < EVENT_GAP);
    }
    let hits = {
        let e = g.per_ip.entry(ip.to_string()).or_insert((now, 0));
        if now.duration_since(e.0) >= Duration::from_secs(60) {
            *e = (now, 0);
        }
        e.1 = e.1.saturating_add(1);
        e.1
    };
    if hits > HITS_PER_MINUTE {
        return ClickVerdict::Refuse;
    }
    if hits > CLICKS_PER_MINUTE {
        return ClickVerdict::Skip;
    }
    let key = (code.to_string(), ip.to_string());
    if g.counted.get(&key).is_some_and(|t| now.duration_since(*t) < SAME_CLICK) {
        return ClickVerdict::Skip;
    }
    g.counted.insert(key, now);
    let publish = !g
        .published
        .get(code)
        .is_some_and(|t| now.duration_since(*t) < EVENT_GAP);
    if publish {
        g.published.insert(code.to_string(), now);
    }
    ClickVerdict::Count { publish }
}

/// `GET /l/:code`: records the click and sends the browser on to the stored address.
pub async fn follow(
    State(state): State<AppState>,
    meta: ClientMeta,
    Path(code): Path<String>,
    _headers: HeaderMap,
) -> Result<Response> {
    let code = code.trim().to_lowercase();
    if code.is_empty() || code.len() > 32 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Ok(gone());
    }
    let ip_hash = meta.ip.as_deref().map(|ip| {
        // A daily salt: clicks can be told apart within a day, but the address cannot be recovered.
        let salt = time::today(chrono_tz::UTC);
        ids::sha256_hex(&format!("{salt}:{ip}"))[..16].to_string()
    });
    let ua = meta
        .user_agent
        .map(|s| s.chars().take(160).collect::<String>());
    let verdict = judge_click(meta.ip.as_deref().unwrap_or("unknown"), &code);
    if matches!(verdict, ClickVerdict::Refuse) {
        return Ok(plain_response(
            StatusCode::TOO_MANY_REQUESTS,
            "Please slow down",
            "This link was opened too many times from your connection. Please try again in a minute.",
        ));
    }
    let count = matches!(verdict, ClickVerdict::Count { .. });
    let publish = matches!(verdict, ClickVerdict::Count { publish: true });
    let cfg = state.cfg.clone();
    let found = state
        .db
        .call(move |c| {
            let Some(link) = get_by_code(c, &cfg, &code)? else {
                return Ok(None);
            };
            if count {
                c.execute("UPDATE links SET clicks = clicks + 1 WHERE id = ?1", [&link.id])?;
                c.execute(
                    "INSERT INTO link_clicks (id, link_id, at, contact_id, ua, ip_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![ids::new_id("clk"), link.id, time::now(), link.contact_id, ua, ip_hash],
                )?;
            }
            Ok(Some(link))
        })
        .await?;
    let Some(link) = found else {
        return Ok(gone());
    };
    if publish {
        state.bus.publish(
            "links.link.clicked",
            serde_json::json!({ "id": link.id, "source_type": link.source_type, "source_id": link.source_id }),
        );
    }
    let mut res = StatusCode::FOUND.into_response();
    if let Ok(v) = HeaderValue::from_str(&link.url) {
        res.headers_mut().insert(header::LOCATION, v);
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    Ok(res)
}

fn gone() -> Response {
    plain_response(
        StatusCode::NOT_FOUND,
        "This link does not work",
        "The link may have been typed wrong, or it was removed.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_donate_urls() {
        let u = donate_url(
            "https://secure.actblue.com/donate/jane?refcode=old&utm_source=x",
            Some("ig_dm"),
            Some("hq_abc1234"),
            Some(2500),
            true,
        )
        .unwrap();
        assert_eq!(
            u,
            "https://secure.actblue.com/donate/jane?utm_source=x&refcode=ig_dm&refcode2=hq_abc1234&amount=25&recurring=1"
        );
        let u = donate_url(
            "https://secure.actblue.com/donate/jane",
            None,
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(u, "https://secure.actblue.com/donate/jane");
        assert!(donate_url("javascript:alert(1)", None, None, None, false).is_err());
        assert!(clean_refcode("Bad Code!").is_err());
        assert_eq!(clean_refcode("IG_Post-1").unwrap(), "ig_post-1");
    }
}
