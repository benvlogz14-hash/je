//! Keeping each person's copy up to date: the last 30 days of the inbox and the Sent folder the first time, then new
//! mail every minute while they have Campaign HQ open and every few minutes otherwise (the `mail.tick` job queues one
//! `mail.sync` per connected mailbox when it is due, so one that is stuck never holds up another). A password that is
//! refused is written on the account in plain words, the person hears about it once under the bell, and the next try
//! waits 15 minutes. A lost connection is tried again sooner, and only said when it keeps happening.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

use chrono::{Duration as CDuration, TimeZone, Utc};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::imap::Place;
use crate::{gmail, imap, place, store, text};

/// How far back the first read goes.
pub const DAYS: i64 = 30;
/// The most emails read from one folder in one go (the rest follows right after).
pub const LIMIT: usize = 200;
/// The most emails of one folder kept from the last 30 days.
pub const MOST: usize = 3000;
/// How many of the newest are read when nothing came in for 30 days.
pub const QUIET: usize = 50;
/// The most bytes read of one email (attachments past this are not read).
pub const MAX_BYTES: usize = 300_000;
/// How often new mail is read.
pub const EVERY_MIN: i64 = 5;
/// How long after a read the next one is due while the person has Campaign HQ open.
pub const ONLINE_SECS: i64 = 50;
/// How long a refused sign-in waits.
pub const RETRY_MIN: i64 = 15;
/// How long a lost connection waits, and how many in a row before the person is told.
pub const BLIP_MIN: i64 = 2;
pub const BLIPS: i64 = 3;
/// The longest one read may take. What it saved by then stays, and the next one goes on from there.
const RUN_MAX: Duration = Duration::from_secs(480);
/// Emails sent from Campaign HQ are kept under `sent:<id>`; they were never in the server's inbox, so a read leaves them.
pub const SENT: &str = place::SENT_HERE;
/// Emails older than this are let go (unless the thread is shared).
pub const KEEP_DAYS: i64 = 60;
/// Older emails found by a search are let go this many days after.
pub const FOUND_DAYS: i64 = 7;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Account {
    /// The mailbox's id: the person's user id, or `<user id>~<random>` (see [`store::owns`]).
    pub user_id: String,
    pub kind: String,
    pub address: String,
    pub provider: String,
    pub host: Option<String>,
    pub port: Option<i64>,
    pub tls: bool,
    pub status: String,
    pub last_error: Option<String>,
    pub connected_at: String,
    pub last_sync_at: Option<String>,
    pub next_sync_at: Option<String>,
    pub sample: bool,
    /// The server that sends (None: worked out from the provider or the IMAP server, see [`crate::smtp`]).
    pub smtp_host: Option<String>,
    pub smtp_port: Option<i64>,
    /// What the person calls this address ("Campaign", "Home").
    pub label: Option<String>,
    /// Lost connections in a row.
    pub fails: i64,
    /// There is more email to read than the last go took.
    pub more: bool,
    /// Its colour in the list (None: from before there were colours, see [`crate::boxes::color_in`]).
    pub color: Option<String>,
    /// Tells this connection from an earlier one of the same address.
    pub stamp: String,
}

const COLS: &str = "user_id, kind, address, provider, host, port, tls, status, last_error, connected_at,
    last_sync_at, next_sync_at, sample, smtp_host, smtp_port, label, fails, more, color, COALESCE(conn, connected_at)";

fn read_row(r: &rusqlite::Row) -> rusqlite::Result<Account> {
    Ok(Account {
        user_id: r.get(0)?,
        kind: r.get(1)?,
        address: r.get(2)?,
        provider: r.get(3)?,
        host: r.get(4)?,
        port: r.get(5)?,
        tls: r.get::<_, i64>(6)? != 0,
        status: r.get(7)?,
        last_error: r.get(8)?,
        connected_at: r.get(9)?,
        last_sync_at: r.get(10)?,
        next_sync_at: r.get(11)?,
        sample: r.get::<_, i64>(12)? != 0,
        smtp_host: r.get(13)?,
        smtp_port: r.get(14)?,
        label: r.get(15)?,
        fails: r.get(16)?,
        more: r.get::<_, i64>(17)? != 0,
        color: r.get(18)?,
        stamp: r.get(19)?,
    })
}

/// One mailbox by its id.
pub fn account_row(c: &Connection, mailbox: &str) -> Result<Option<Account>> {
    Ok(c.query_row(&format!("SELECT {COLS} FROM mail_accounts WHERE user_id = ?1"), [mailbox], read_row).optional()?)
}

/// A person's mailboxes, the first one (whose id is their user id) first, then in the order they were connected.
pub fn account_rows(c: &Connection, user_id: &str) -> Result<Vec<Account>> {
    let mut st = c.prepare(&format!(
        "SELECT {COLS} FROM mail_accounts WHERE {} = ?1 ORDER BY (user_id = ?1) DESC, connected_at, rowid",
        store::owner_sql("user_id")
    ))?;
    let v = st.query_map([user_id], read_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut v: Vec<Account> = v.into_iter().filter(|a| store::owns(user_id, &a.user_id)).collect();
    crate::boxes::color_in(&mut v);
    Ok(v)
}

pub async fn accounts(state: &AppState, user_id: &str) -> Result<Vec<Account>> {
    let uid = user_id.to_string();
    state.db.call(move |c| account_rows(c, &uid)).await
}

pub async fn account(state: &AppState, user_id: &str) -> Result<Option<Account>> {
    let uid = user_id.to_string();
    state.db.call(move |c| account_row(c, &uid)).await
}

pub fn password_key(uid: &str) -> String {
    format!("mail.{uid}.password")
}

fn when(ts: Option<i64>, fallback: i64) -> String {
    let t = ts.filter(|t| *t > 0).unwrap_or(fallback);
    Utc.timestamp_opt(t, 0).single().map(time::fmt).unwrap_or_else(time::now)
}

/// How to sign in to an IMAP mailbox, with its saved password.
pub async fn login(state: &AppState, acct: &Account) -> Result<imap::Login> {
    let password = store::secret(state, &password_key(&acct.user_id)).await?.ok_or_else(|| invalid("The app password is not saved here any more. Sign in to this address again."))?;
    let server = imap::Server { host: acct.host.clone().unwrap_or_default(), port: acct.port.unwrap_or(993) as u16, tls: acct.tls };
    Ok(imap::Login { server, user: acct.address.clone(), password })
}

/// Emails that were just moved out of the inbox from here. A read that started before the move still has them on its
/// list and must not bring them back.
static GONE: LazyLock<Mutex<HashMap<(String, String), Instant>>> = LazyLock::new(Default::default);

pub fn set_gone(mailbox: &str, external: &str, gone: bool) {
    let mut m = GONE.lock().unwrap();
    m.retain(|_, t| t.elapsed() < RUN_MAX);
    let k = (mailbox.to_string(), external.to_string());
    if gone {
        m.insert(k, Instant::now());
    } else {
        m.remove(&k);
    }
}

fn is_gone(mailbox: &str, external: &str) -> bool {
    GONE.lock().unwrap().contains_key(&(mailbox.to_string(), external.to_string()))
}

/// The `mail.tick` job: queues a read for everyone who is due.
pub async fn tick(state: &AppState) -> Result<usize> {
    forget_removed(state).await?;
    let now = time::now();
    let soon = time::fmt(time::now_utc() - CDuration::seconds(ONLINE_SECS));
    let all: Vec<(String, bool, bool)> = state
        .db
        .call(move |c| {
            // Nobody whose access is turned off has their email read for them.
            let mut st = c.prepare(&format!(
                "SELECT user_id, next_sync_at IS NULL OR next_sync_at <= ?1, status = 'connected' AND fails = 0 AND last_sync_at IS NOT NULL AND last_sync_at <= ?2
                 FROM mail_accounts WHERE sample = 0 AND {} IN (SELECT id FROM users WHERE disabled_at IS NULL)",
                crate::store::owner_sql("mail_accounts.user_id")
            ))?;
            let v = st.query_map([&now, &soon], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .await?;
    let mut n = 0;
    for (uid, due, if_here) in &all {
        if *due || (*if_here && hq_core::auth::presence::is_online(state, store::owner_of(uid))) {
            queue(state, uid).await?;
            n += 1;
        }
    }
    Ok(n)
}

/// A person who was removed from the team leaves no email, password or unsent words behind.
async fn forget_removed(state: &AppState) -> Result<()> {
    let gone: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare(&format!(
                "SELECT user_id FROM mail_accounts WHERE sample = 0 AND {} NOT IN (SELECT id FROM users)",
                crate::store::owner_sql("mail_accounts.user_id")
            ))?;
            let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .await?;
    for id in gone {
        let _ = state.jobs.cancel_key(&format!("mail.sync:{id}")).await;
        crate::store::wipe(state, &id).await?;
    }
    state.db.call(|c| Ok(c.execute("DELETE FROM mail_drafts WHERE user_id NOT IN (SELECT id FROM users)", [])?)).await?;
    Ok(())
}

/// Whether trying again soon could help: the connection, not the password.
fn blip(e: &AppError) -> bool {
    match e {
        AppError::Upstream(_) | AppError::TooMany(_) | AppError::Internal(_) => true,
        AppError::Unprocessable(m) => m.starts_with("We could not reach"),
        _ => false,
    }
}

pub async fn queue(state: &AppState, uid: &str) -> Result<()> {
    state.jobs.enqueue_unique("mail.sync", &format!("mail.sync:{uid}"), json!({ "user_id": uid }), time::now_utc()).await?;
    Ok(())
}

/// Reads a mailbox again when some of its kept emails could not be opened (at most once a minute).
pub(crate) async fn mend(state: &AppState, mailbox: &str) {
    static LAST: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);
    {
        let mut l = LAST.lock().unwrap();
        if l.get(mailbox).is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
            return;
        }
        l.insert(mailbox.to_string(), Instant::now());
    }
    if let Err(e) = queue(state, mailbox).await {
        tracing::warn!(error = %e.reason(), "a mailbox could not be queued");
    }
}

/// How a read went.
#[derive(Clone, Debug, Default)]
pub struct Outcome {
    /// New emails in the inbox.
    pub new: usize,
    /// There is more to read; it goes on by itself.
    pub more: bool,
    /// Why it did not work, in plain words.
    pub error: Option<String>,
}

/// One read at a time for each mailbox.
#[derive(Default)]
struct Turn {
    /// When the last read started, and how it went.
    last: tokio::sync::Mutex<Option<(Instant, Outcome)>>,
    busy: AtomicBool,
}
static TURNS: LazyLock<Mutex<HashMap<String, Arc<Turn>>>> = LazyLock::new(Default::default);

/// Marks a mailbox as being read until it is dropped.
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Turn {
    fn of(mailbox: &str) -> Arc<Turn> {
        let mut m = TURNS.lock().unwrap();
        if m.len() > 500 {
            m.retain(|_, t| Arc::strong_count(t) > 1);
        }
        m.entry(mailbox.to_string()).or_default().clone()
    }

    async fn read(&self, last: &mut Option<(Instant, Outcome)>, state: &AppState, uid: &str) -> Result<Outcome> {
        self.busy.store(true, Ordering::SeqCst);
        let busy = Busy(&self.busy);
        let started = Instant::now();
        let out = once(state, uid, RUN_MAX).await?;
        *last = Some((started, out.clone()));
        drop(busy);
        state.bus.publish("mail.inbox.changed", json!({}));
        Ok(out)
    }
}

/// Whether this mailbox is being read right now.
pub fn checking(mailbox: &str) -> bool {
    TURNS.lock().unwrap().get(mailbox).is_some_and(|t| t.busy.load(Ordering::SeqCst))
}

/// The timer's read of one mailbox (its id). Safe to run twice: emails already kept are skipped, and a mailbox that is
/// being read is left alone.
pub async fn run(state: &AppState, uid: &str) -> Result<usize> {
    let t = Turn::of(uid);
    let Ok(mut last) = t.last.try_lock() else { return Ok(0) };
    Ok(t.read(&mut last, state, uid).await?.new)
}

/// A press on Refresh: a real read, whatever the timer says. Presses that come in while one is waiting share it.
pub async fn check(state: &AppState, uid: &str) -> Result<Outcome> {
    let pressed = Instant::now();
    let t = Turn::of(uid);
    let mut last = t.last.lock().await;
    if let Some((_, out)) = last.as_ref().filter(|(at, _)| *at >= pressed) {
        return Ok(out.clone());
    }
    t.read(&mut last, state, uid).await
}

/// Reads one mailbox once, within `max`, and writes down how it went.
pub async fn once(state: &AppState, uid: &str, max: Duration) -> Result<Outcome> {
    let Some(acct) = account(state, uid).await? else { return Ok(Outcome::default()) };
    if acct.sample {
        return Ok(Outcome::default());
    }
    let read = async {
        let r = store::Reading { mailbox: acct.user_id.clone(), stamp: acct.stamp.clone(), key: store::key(state, uid).await? };
        match acct.kind.as_str() {
            "gmail" => run_gmail(state, &acct, &r).await,
            _ => run_imap(state, &acct, &r).await,
        }
    };
    let slow = || Err(upstream("Your mail server is very slow right now. What came in so far is here, and we go on in a few minutes.".to_string()));
    let result = tokio::time::timeout(max, read).await.unwrap_or_else(|_| slow());
    let (id, stamp) = (uid.to_string(), acct.stamp.clone());
    let now = account(state, uid).await?;
    if now.as_ref().is_none_or(|a| a.stamp != stamp) {
        // Disconnected in the meantime: nothing of this read is kept.
        if now.is_none() {
            state.secrets.delete(&store::key_name(uid)).await?;
        } else {
            again(state, uid).await?;
        }
        return Ok(Outcome::default());
    }
    let out = match result {
        Ok(mut out) => {
            let next = time::fmt(time::now_utc() + CDuration::minutes(EVERY_MIN));
            // Going on makes sense only when this go got somewhere.
            let more = out.more;
            state
                .db
                .call(move |c| {
                    c.execute(
                        &format!("UPDATE mail_accounts SET status = 'connected', last_error = NULL, fails = 0, more = ?4, last_sync_at = ?2, next_sync_at = ?3 WHERE user_id = ?1 AND {} = ?5", store::STAMP),
                        params![id, time::now(), next, more as i64, stamp],
                    )?;
                    Ok(())
                })
                .await?;
            if more {
                again(state, uid).await?;
            }
            out.error = None;
            out
        }
        Err(e) => {
            let msg = match &e {
                AppError::Internal(_) => "Something went wrong while reading your email. We will try again soon.".to_string(),
                other => other.to_string(),
            };
            let was_ok = acct.status != "error";
            let fails = if blip(&e) { acct.fails + 1 } else { 0 };
            let tell = fails == 0 || fails >= BLIPS || !was_ok;
            let next = time::fmt(time::now_utc() + CDuration::minutes(if fails == 0 { RETRY_MIN } else { BLIP_MIN * fails.min(5) }));
            tracing::warn!(fails, error = %msg, reason = %e.reason(), "a mailbox could not be read");
            let m2 = msg.clone();
            state
                .db
                .call(move |c| {
                    c.execute(
                        &format!("UPDATE mail_accounts SET status = CASE WHEN ?5 THEN 'error' ELSE status END, last_error = ?2, next_sync_at = ?3, fails = ?4 WHERE user_id = ?1 AND {} = ?6", store::STAMP),
                        params![id, m2, next, fails, tell, stamp],
                    )?;
                    Ok(())
                })
                .await?;
            if tell && was_ok {
                let mut n = Notice::new(To::User(store::owner_of(uid).to_string()), "mail.error", "Your email stopped updating");
                n.body = Some(format!("{}: {msg}", acct.address));
                n.route = Some("/inbox/email".into());
                n.tone = Some("warn".into());
                notify::send(state, n).await?;
            }
            Outcome { error: Some(msg), ..Default::default() }
        }
    };
    Ok(out)
}

/// Queues one more read right after this one (the running one still holds the usual key).
async fn again(state: &AppState, uid: &str) -> Result<()> {
    state.jobs.enqueue("mail.sync", json!({ "user_id": uid })).await?;
    Ok(())
}

/// The read stopped because the address was disconnected.
fn left() -> AppError {
    conflict("That address was disconnected.")
}

/// Saving is what failed, not the mailbox: said as it is.
fn not_saved(e: AppError) -> AppError {
    tracing::error!(error = %e.reason(), "an email could not be saved");
    conflict("Your email arrived, but this computer could not save it. The disk may be full. Free up some space, then press Refresh.")
}

async fn run_imap(state: &AppState, acct: &Account, r: &store::Reading) -> Result<Outcome> {
    let mb = acct.user_id.as_str();
    let l = login(state, acct).await?;
    let have: HashSet<(Place, u32, u32)> =
        store::kept(state, r).await?.iter().filter(|e| !place::found(e)).filter_map(|e| place::spot(e)).map(|s| (s.place, s.validity, s.uid)).collect();
    let want = imap::Want { since: (time::now_utc() - CDuration::days(DAYS)).date_naive(), have, limit: LIMIT, quiet: QUIET, most: MOST, max_bytes: MAX_BYTES };
    let fallback = time::now_utc().timestamp();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<imap::Page>(2);
    let save = async {
        // (new in the inbox, saved at all)
        let mut n = (0, 0);
        while let Some((at_place, validity, mails)) = rx.recv().await {
            let sent = at_place == Place::Sent;
            let mut answered = Vec::new();
            for f in &mails {
                let ext = place::ext(at_place, validity, f.uid);
                if is_gone(mb, &ext) {
                    continue;
                }
                let mut p = read_mail(&f.raw);
                p.sent = sent;
                let conv = store::conversation_of(&p, &ext);
                let at = when(f.internal.or(Some(p.date)), fallback);
                match store::save_read(state, r, &ext, &conv, &at, !f.seen && !sent, &p).await.map_err(not_saved)? {
                    store::Saved::Gone => return Err(left()),
                    store::Saved::Have => {}
                    store::Saved::New => {
                        n.1 += 1;
                        if sent {
                            answered.push(ext);
                        } else {
                            n.0 += 1;
                        }
                    }
                }
            }
            if sent {
                settle(state, mb, answered).await?;
            }
            state.bus.publish("mail.inbox.changed", json!({}));
        }
        Ok::<_, AppError>(n)
    };
    let (b, (new, saved)) = {
        let read = imap::fetch(&l, want, tx);
        tokio::pin!(read, save);
        // Saving only ends first when it failed: then there is no point in reading on. When reading fails, what was
        // already handed over is still saved, and the next read goes on from there.
        tokio::select! {
            n = &mut save => {
                let n = n?;
                (read.await, n)
            }
            b = &mut read => (b, save.await?),
        }
    };
    let b = b?;
    settle(state, mb, Vec::new()).await?;
    let ids = |at: Place, w: &imap::Window, v: &[u32]| v.iter().map(|u| place::ext(at, w.uid_validity, *u)).collect::<HashSet<String>>();
    let mut keep = ids(Place::Inbox, &b.inbox, &b.inbox.present);
    clean(state, r, Folder { prefix: "imap:", present: ids(Place::Inbox, &b.inbox, &b.inbox.still), unseen: Some(ids(Place::Inbox, &b.inbox, &b.inbox.unseen)), sure: b.inbox.sure }).await?;
    if let Some(w) = &b.sent {
        keep.extend(ids(Place::Sent, w, &w.present));
        clean(state, r, Folder { prefix: "imapsent:", present: ids(Place::Sent, w, &w.still), unseen: None, sure: w.sure }).await?;
    }
    prune(state, mb, keep).await?;
    let more = saved > 0 && (b.inbox.more || b.sent.as_ref().is_some_and(|w| w.more));
    Ok(Outcome { new, more, error: None })
}

/// Reads an email that was fetched up to [`MAX_BYTES`].
pub fn read_mail(raw: &[u8]) -> text::Parsed {
    let mut p = text::parse(raw);
    p.cut = raw.len() >= MAX_BYTES;
    p
}

/// What the server says about one folder.
struct Folder {
    /// The kept rows it is about: those whose id starts with this.
    prefix: &'static str,
    /// The ids still there, as far back as anything kept here goes.
    present: HashSet<String>,
    unseen: Option<HashSet<String>>,
    sure: bool,
}

/// Makes the kept rows of one folder follow the server: unread marks, and mail that is gone from there. Nothing is
/// dropped when the server's answer does not add up.
async fn clean(state: &AppState, r: &store::Reading, f: Folder) -> Result<()> {
    if !f.sure {
        tracing::warn!("the mail server says there are emails and lists none; nothing is dropped");
        return Ok(());
    }
    let r = r.clone();
    state
        .db
        .tx(move |tx| {
            if !store::still(tx, &r)? {
                return Err(left());
            }
            let mut st = tx.prepare("SELECT external_id FROM mail_messages WHERE user_id = ?1")?;
            let all: Vec<String> = st.query_map([&r.mailbox], |x| x.get(0))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            for ext in all.into_iter().filter(|e| e.starts_with(f.prefix)) {
                if is_gone(&r.mailbox, &ext) || !f.present.contains(&ext) {
                    tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![r.mailbox, ext])?;
                } else if let Some(u) = &f.unseen {
                    // Once the server says it is read, its mark is the one that counts again.
                    tx.execute(
                        "UPDATE mail_messages SET unread = ?3, read_here = CASE WHEN ?3 = 0 THEN 0 ELSE read_here END WHERE user_id = ?1 AND external_id = ?2",
                        params![r.mailbox, ext, u.contains(&ext) as i64],
                    )?;
                }
            }
            Ok(())
        })
        .await
}

/// Two copies of one email: the one kept when it was sent from here, and the one in the Sent folder. Some servers give
/// what they send a new Message-ID, so the same words to the same people within ten minutes count too.
fn same(here: &store::Mail, there: &store::Mail) -> bool {
    let words = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    (!here.p.message_id.is_empty() && here.p.message_id == there.p.message_id)
        || ((here.p.date - there.p.date).abs() < 600 && here.p.subject == there.p.subject && here.p.to_addrs == there.p.to_addrs && words(&here.p.body) == words(&there.p.body))
}

/// After reading the Sent folder: drops the copy kept here of an email that is now read from there, and takes "needs a
/// reply" off conversations that were answered (`new`: the emails just read from the Sent folder).
pub(crate) async fn settle(state: &AppState, mailbox: &str, new: Vec<String>) -> Result<()> {
    let mb = mailbox.to_string();
    let here: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM mail_messages WHERE user_id = ?1 AND external_id LIKE 'sent:%'", [&mb], |r| r.get(0))?)).await?;
    let mut pairs: Vec<(String, String, String)> = Vec::new();
    if here > 0 {
        let all = store::mine(state, mailbox, None).await?;
        let mut there: Vec<&store::Mail> = all.iter().filter(|m| m.external_id.starts_with("imapsent:") || m.external_id.starts_with("gmailsent:")).collect();
        for h in all.iter().filter(|m| m.external_id.starts_with(SENT)) {
            if let Some(i) = there.iter().position(|t| same(h, t)) {
                let t = there.remove(i);
                pairs.push((h.external_id.clone(), t.external_id.clone(), h.thread_key.clone()));
            }
        }
    }
    if pairs.is_empty() && new.is_empty() {
        return Ok(());
    }
    let mb = mailbox.to_string();
    state
        .db
        .tx(move |tx| {
            for (h, t, thread) in &pairs {
                tx.execute("UPDATE mail_messages SET thread_key = ?3 WHERE user_id = ?1 AND external_id = ?2", params![mb, t, thread])?;
                tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![mb, h])?;
            }
            for e in &new {
                tx.execute(
                    "UPDATE mail_threads SET needs_reply = 0 WHERE user_id = ?1 AND needs_reply = 1 AND thread_key IN (
                        SELECT s.thread_key FROM mail_messages s WHERE s.user_id = ?1 AND s.external_id = ?2 AND NOT EXISTS (
                            SELECT 1 FROM mail_messages m WHERE m.user_id = ?1 AND m.thread_key = s.thread_key AND m.received_at > s.received_at
                              AND m.external_id NOT LIKE 'imapsent:%' AND m.external_id NOT LIKE 'gmailsent:%' AND m.external_id NOT LIKE 'sent:%'))",
                    params![mb, e],
                )?;
            }
            Ok(())
        })
        .await
}

async fn run_gmail(state: &AppState, acct: &Account, r: &store::Reading) -> Result<Outcome> {
    let mb = acct.user_id.as_str();
    let known = store::kept(state, r).await?;
    let known: HashSet<&str> = known.iter().filter_map(|e| ["gmail:", "gmailsent:"].iter().find_map(|p| e.strip_prefix(p))).collect();
    let b = gmail::listed(state, mb, DAYS, MOST, QUIET).await?;
    let fallback = time::now_utc().timestamp();
    let want: Vec<(&String, bool)> = b.present.iter().map(|i| (i, false)).chain(b.sent.iter().map(|i| (i, true))).filter(|(i, _)| !known.contains(i.as_str())).collect();
    let (mut new, mut saved) = (0, 0);
    let mut answered = Vec::new();
    for (id, sent) in want.iter().take(LIMIT) {
        let f = match gmail::message(state, mb, id, MAX_BYTES).await {
            // Deleted since it was listed.
            Err(AppError::NotFound(_)) => continue,
            f => f?,
        };
        let ext = format!("{}{}", if *sent { "gmailsent:" } else { "gmail:" }, f.id);
        let mut p = read_mail(&f.raw);
        p.sent = *sent;
        let at = when(f.internal.or(Some(p.date)), fallback);
        match store::save_read(state, r, &ext, &format!("gmail-thread:{}", f.thread_id), &at, f.unread && !sent, &p).await.map_err(not_saved)? {
            store::Saved::Gone => return Err(left()),
            store::Saved::Have => {}
            store::Saved::New => {
                saved += 1;
                if *sent {
                    answered.push(ext);
                } else {
                    new += 1;
                }
                if saved % 20 == 0 {
                    state.bus.publish("mail.inbox.changed", json!({}));
                }
            }
        }
    }
    settle(state, mb, answered).await?;
    let ids = |p: &str, v: &[String]| v.iter().map(|i| format!("{p}{i}")).collect::<HashSet<String>>();
    let (inbox, sent) = (ids("gmail:", &b.present), ids("gmailsent:", &b.sent));
    let keep = inbox.union(&sent).cloned().collect();
    // Older emails kept from a quiet inbox go when newer ones take their place.
    clean(state, r, Folder { prefix: "gmail:", present: inbox, unseen: Some(ids("gmail:", &b.unread)), sure: b.sure }).await?;
    clean(state, r, Folder { prefix: "gmailsent:", present: sent, unseen: None, sure: true }).await?;
    prune(state, mb, keep).await?;
    Ok(Outcome { new, more: saved > 0 && want.len() > LIMIT, error: None })
}

/// Looks through all of one mailbox for some words, and keeps what it finds for a few days so it can be opened and
/// answered. Returns the conversations, newest first.
pub async fn search(state: &AppState, acct: &Account, words: &str, limit: usize) -> Result<Vec<String>> {
    if acct.sample {
        return Ok(Vec::new());
    }
    let mb = acct.user_id.as_str();
    // (id in the mailbox, conversation, arrived, email). Old email is never counted as new, read or not.
    let mut got: Vec<(String, Option<String>, Option<i64>, text::Parsed)> = Vec::new();
    if acct.kind == "gmail" {
        for f in gmail::search(state, mb, words, limit, MAX_BYTES).await? {
            let mut p = read_mail(&f.raw);
            p.sent = f.sent;
            got.push((format!("gmailold:{}", f.id), Some(format!("gmail-thread:{}", f.thread_id)), f.internal, p));
        }
    } else {
        let (at_place, validity, mails) = imap::search(&login(state, acct).await?, words, limit, MAX_BYTES).await?;
        for f in mails {
            let ext = place::ext(at_place, validity, f.uid);
            let ext = if at_place == Place::Inbox { ext.replacen("imap:", "imapold:", 1) } else { ext };
            let mut p = read_mail(&f.raw);
            p.sent = p.from_addr.eq_ignore_ascii_case(&acct.address);
            got.push((ext, None, f.internal, p));
        }
    }
    // What is already here is not kept twice.
    let have = store::mine(state, mb, None).await?;
    let by_id: HashMap<&str, &str> = have.iter().filter(|m| !m.p.message_id.is_empty()).map(|m| (m.p.message_id.as_str(), m.thread_key.as_str())).collect();
    let fallback = time::now_utc().timestamp();
    let mut threads: Vec<String> = Vec::new();
    for (ext, conv, at, p) in got {
        let key = match by_id.get(p.message_id.as_str()) {
            Some(k) => k.to_string(),
            None => {
                let conv = conv.unwrap_or_else(|| store::conversation_of(&p, &ext));
                store::save(state, mb, &ext, &conv, &when(at.or(Some(p.date)), fallback), false, &p, false).await?;
                store::thread_key(mb, &conv)
            }
        };
        if !threads.contains(&key) {
            threads.push(key);
        }
    }
    Ok(threads)
}

/// Lets go of email older than [`KEEP_DAYS`], except in threads the person shared and what the last read wants (`keep`).
async fn prune(state: &AppState, uid: &str, keep: HashSet<String>) -> Result<()> {
    let cutoff = time::fmt(time::now_utc() - CDuration::days(KEEP_DAYS));
    let found = time::fmt(time::now_utc() - CDuration::days(FOUND_DAYS));
    let uid = uid.to_string();
    state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare(
                "SELECT id, external_id FROM mail_messages WHERE user_id = ?1
                   AND CASE WHEN external_id LIKE 'imapall:%' OR external_id LIKE 'imapold:%' OR external_id LIKE 'gmailold:%'
                            THEN created_at < ?3 ELSE received_at < ?2 END
                   AND thread_key NOT IN (SELECT thread_key FROM mail_shares WHERE owner_id = ?1)",
            )?;
            let old: Vec<(String, String)> = st.query_map(params![uid, cutoff, found], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            for (id, _) in old.iter().filter(|(_, e)| !keep.contains(e)) {
                tx.execute("DELETE FROM mail_messages WHERE id = ?1", [id])?;
            }
            Ok(())
        })
        .await
}
