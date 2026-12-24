//! Writing an email: a new one, or an answer in a conversation. It only happens when the mailbox's owner presses Send.
//! Everything a person or a received email put in is checked before it goes near a header: addresses are parsed one by
//! one, line breaks are refused, and the message itself is built by `lettre`. What was sent is kept (sealed) in the
//! same conversation. A sample mailbox keeps the message and sends nothing.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use hq_core::prelude::*;
use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::{Address, Message};

use crate::store::{self, Mail};
use crate::sync::{self, Account};
use crate::{smtp, text};

/// The most people one email can go to (writing to many people is a different feature).
pub const MAX_PEOPLE: usize = 50;
pub const MAX_BODY: usize = 50_000;
pub const MAX_SUBJECT: usize = 300;
/// The most that can be attached to one email: Gmail stops at 25 MB, and packing files for email makes them a third bigger.
pub const MAX_FILES: usize = 20;
pub const MAX_FILES_BYTES: usize = 18_500_000;
/// What one person can send from here in an hour.
pub const PER_HOUR: usize = 60;
pub const PEOPLE_PER_HOUR: usize = 300;

/// Whether a mailbox can send, and if not, why (in plain words).
pub fn can_send(a: &Account) -> std::result::Result<(), &'static str> {
    if a.sample {
        return Ok(());
    }
    if a.kind != "imap" {
        return Err("This address is connected with Google sign-in, which only lets Campaign HQ read. Connect it with an app password to reply from here.");
    }
    if smtp::server_for(a).is_none() {
        return Err("This mailbox has no sending server. Disconnect it and connect it again to reply from here.");
    }
    Ok(())
}

/// A mailbox where nothing really goes out.
pub fn is_practice(a: &Account) -> bool {
    a.sample || a.provider == "practice"
}

/// One email address, checked. Nothing that could end a header line or add another recipient gets through.
pub fn address(raw: &str) -> Result<String> {
    let bad = || invalid(format!("\"{}\" does not look like an email address.", text::clean_line(raw).chars().take(80).collect::<String>()));
    if raw.chars().any(char::is_control) {
        return Err(bad());
    }
    let a = raw.trim();
    if a.is_empty() || a.len() > 254 || !a.is_ascii() || a.contains(['"', '<', '>', ',', ';', ' ', '\\']) {
        return Err(bad());
    }
    let parsed: Address = a.parse().map_err(|_| bad())?;
    if !parsed.domain().contains('.') {
        return Err(bad());
    }
    Ok(a.to_string())
}

/// The people typed in a To box: addresses with commas between them, "Name <address>" allowed.
pub fn recipients(raw: &str) -> Result<Vec<String>> {
    if raw.chars().any(char::is_control) {
        return Err(invalid("Type the addresses on one line, with commas between them."));
    }
    let mut out = Vec::new();
    for part in raw.split([',', ';']).map(str::trim).filter(|p| !p.is_empty()) {
        let one = match (part.rfind('<'), part.strip_suffix('>')) {
            (Some(i), Some(p)) => &p[i + 1..],
            _ => part,
        };
        add(&mut out, address(one)?);
        if out.len() > MAX_PEOPLE {
            return Err(too_many());
        }
    }
    if out.is_empty() {
        return Err(invalid("Type at least one email address in To."));
    }
    Ok(out)
}

fn too_many() -> AppError {
    invalid(format!("That is more than {MAX_PEOPLE} people. Send it to fewer people at a time."))
}

fn has(list: &[String], a: &str) -> bool {
    list.iter().any(|x| x.eq_ignore_ascii_case(a))
}

fn add(list: &mut Vec<String>, a: String) {
    if !has(list, &a) {
        list.push(a);
    }
}

fn clean_body(s: &str) -> Result<String> {
    let b: String = s.replace("\r\n", "\n").replace('\r', "\n").chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    if b.trim().is_empty() {
        return Err(invalid("Write a message first."));
    }
    if b.chars().count() > MAX_BODY {
        return Err(invalid("That message is too long to send. Please shorten it."));
    }
    Ok(b.trim_end().to_string())
}

/// A file to send along.
pub struct Attached {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// The type a file is sent as, by its ending; anything else goes as plain bytes, which every mail program can save.
fn type_of(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).as_deref() {
        Some("pdf") => "application/pdf",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("heic") => "image/heic",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("mp4") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("mp3") => "audio/mpeg",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Checks the files together: names, how many, how big.
pub fn check_files(files: &mut [Attached]) -> Result<()> {
    if files.len() > MAX_FILES {
        return Err(invalid(format!("That is more than {MAX_FILES} files. Send them in two emails.")));
    }
    for f in files.iter_mut() {
        f.name = hq_core::files::clean_name(&text::clean_line(&f.name));
        if f.bytes.is_empty() {
            return Err(invalid(format!("\"{}\" is empty, so it was not attached.", f.name)));
        }
        if crate::files::is_program(&f.name) {
            return Err(invalid(format!("\"{}\" is a program. Mail servers refuse those, so take it off.", f.name)));
        }
    }
    let total: usize = files.iter().map(|f| f.bytes.len()).sum();
    if total > MAX_FILES_BYTES {
        return Err(invalid(format!(
            "Those files are {} MB together. Email can carry about 18 MB. Take one off, or share a big file with a link instead.",
            total.div_ceil(1_000_000)
        )));
    }
    Ok(())
}

#[derive(Default)]
pub struct Outgoing {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub body: String,
    /// The message it answers, and the ones before that (message ids without the angle brackets).
    pub in_reply_to: Option<String>,
    pub refs: Vec<String>,
    /// The conversation it belongs to (None starts a new one).
    pub thread: Option<String>,
    /// The email being forwarded, as text under the message.
    pub quoted: String,
    pub files: Vec<Attached>,
}

/// Who an answer goes to, worked out from the newest email someone else wrote.
pub struct Plan {
    pub to: Vec<String>,
    pub all_to: Vec<String>,
    pub all_cc: Vec<String>,
    pub subject: String,
    pub in_reply_to: Option<String>,
    pub refs: Vec<String>,
}

/// A message id that is safe to put in a header again.
pub(crate) fn msg_id(s: &str) -> Option<String> {
    let s = s.trim().trim_start_matches('<').trim_end_matches('>');
    (!s.is_empty() && s.len() <= 300 && s.bytes().all(|b| b.is_ascii_graphic() && b != b'<' && b != b'>')).then(|| s.to_string())
}

/// The addresses in a shown "To" text, for emails kept before the full list was (a text that was cut loses its last).
fn from_text(s: &str) -> Vec<String> {
    let mut v: Vec<String> = s.split([',', ' ', '<', '>', ';']).filter(|t| t.contains('@')).map(str::to_string).collect();
    if s.chars().count() >= 500 {
        v.pop();
    }
    v
}

/// `mails` is the conversation, newest first; `own` are the person's own addresses (never copied to themselves).
pub fn plan(mails: &[Mail], own: &[String]) -> Option<Plan> {
    let last = mails.iter().find(|m| !m.p.sent).or_else(|| mails.first())?;
    let ok = |v: &[String]| -> Vec<String> {
        let mut out = Vec::new();
        for a in v {
            if let Ok(a) = address(a) {
                add(&mut out, a);
            }
        }
        out
    };
    let kept = |list: &[String], shown: &str| ok(&if list.is_empty() { from_text(shown) } else { list.to_vec() });
    let (their_to, their_cc) = (kept(&last.p.to_addrs, &last.p.to), kept(&last.p.cc_addrs, &last.p.cc));
    let to = if last.p.sent {
        their_to.clone()
    } else {
        let asked = ok(&last.p.reply_to);
        if asked.is_empty() { ok(std::slice::from_ref(&last.p.from_addr)) } else { asked }
    };
    let mut all_to = to.clone();
    for a in their_to.into_iter().filter(|a| !has(own, a)) {
        add(&mut all_to, a);
    }
    let mut all_cc = Vec::new();
    for a in their_cc.into_iter().filter(|a| !has(own, a) && !has(&all_to, a)) {
        add(&mut all_cc, a);
    }
    let subject = mails.last().map(|m| m.p.subject.clone()).unwrap_or_default();
    let subject = if subject.to_ascii_lowercase().starts_with("re:") { subject } else { format!("Re: {subject}") };
    let in_reply_to = msg_id(&last.p.message_id);
    let mut refs: Vec<String> = Vec::new();
    for r in std::iter::once(&last.p.root_id).chain(&last.p.refs).filter_map(|r| msg_id(r)).chain(in_reply_to.clone()) {
        if !refs.contains(&r) {
            refs.push(r);
        }
    }
    Some(Plan { to, all_to, all_cc, subject: subject.chars().take(MAX_SUBJECT).collect(), in_reply_to, refs })
}

type Sent = Vec<(Instant, usize)>;
static RECENT: LazyLock<Mutex<HashMap<String, Sent>>> = LazyLock::new(Default::default);

/// Counts this email against the person's hour, before it is sent.
fn reserve(user_id: &str, people: usize) -> Result<()> {
    let mut m = RECENT.lock().unwrap();
    let now = Instant::now();
    m.retain(|_, v| {
        v.retain(|(t, _)| now.duration_since(*t) < Duration::from_secs(3600));
        !v.is_empty()
    });
    let v = m.entry(user_id.to_string()).or_default();
    if v.len() >= PER_HOUR || v.iter().map(|(_, n)| n).sum::<usize>() + people > PEOPLE_PER_HOUR {
        return Err(AppError::TooMany("You have sent a lot of email in the last hour. Please wait a while before sending more.".into()));
    }
    v.push((now, people));
    Ok(())
}

pub struct Done {
    pub thread: String,
    pub practice: bool,
}

fn build(name: &str, from: &Address, message_id: &str, o: &Outgoing) -> Result<Message> {
    let parse = |a: &str| -> Result<Mailbox> { Ok(Mailbox::new(None, a.parse().map_err(|_| invalid("One of the addresses does not look right."))?)) };
    let name = Some(text::clean_line(name)).filter(|n| !n.is_empty());
    let mut b = Message::builder().from(Mailbox::new(name, from.clone())).subject(o.subject.clone()).date_now().message_id(Some(format!("<{message_id}>")));
    for a in &o.to {
        b = b.to(parse(a)?);
    }
    for a in &o.cc {
        b = b.cc(parse(a)?);
    }
    if let Some(r) = o.in_reply_to.as_deref().and_then(msg_id) {
        b = b.in_reply_to(format!("<{r}>"));
    }
    let refs: Vec<String> = o.refs.iter().filter_map(|r| msg_id(r)).map(|r| format!("<{r}>")).collect();
    if !refs.is_empty() {
        b = b.references(refs.join(" "));
    }
    let bad = |_| invalid("That email could not be put together. Check the addresses and try again.");
    if o.files.is_empty() {
        return b.header(ContentType::TEXT_PLAIN).body(o.body.clone()).map_err(bad);
    }
    let mut parts = MultiPart::mixed().singlepart(SinglePart::plain(o.body.clone()));
    for f in &o.files {
        let kind = ContentType::parse(type_of(&f.name)).map_err(|_| internal("a file type"))?;
        parts = parts.singlepart(Attachment::new(f.name.clone()).body(f.bytes.clone(), kind));
    }
    b.multipart(parts).map_err(bad)
}

/// Sends an email from one of `user`'s own mailboxes and keeps it in the conversation.
pub async fn send(state: &AppState, user: &User, acct: &Account, mut o: Outgoing) -> Result<Done> {
    if !store::owns(&user.id, &acct.user_id) {
        return Err(not_found("mailbox"));
    }
    can_send(acct).map_err(invalid)?;
    if o.subject.chars().any(char::is_control) {
        return Err(invalid("The subject has to be on one line."));
    }
    o.subject = o.subject.trim().to_string();
    if o.subject.chars().count() > MAX_SUBJECT {
        return Err(invalid("That subject is too long. Please shorten it."));
    }
    // A forward, or something with a file on it, needs no words of its own.
    if o.body.trim().is_empty() && !(o.quoted.is_empty() && o.files.is_empty()) {
        o.body.clear();
    } else {
        o.body = clean_body(&o.body)?;
    }
    if !o.quoted.is_empty() {
        o.body = format!("{}\n\n{}", o.body, o.quoted).trim_start().to_string();
    }
    check_files(&mut o.files)?;
    for a in o.to.iter().chain(&o.cc) {
        address(a)?;
    }
    let people = o.to.len() + o.cc.len();
    if o.to.is_empty() {
        return Err(invalid("Type at least one email address in To."));
    }
    if people > MAX_PEOPLE {
        return Err(too_many());
    }
    let from: Address = address(&acct.address).and_then(|a| a.parse().map_err(|_| invalid("This mailbox's own address does not look right, so it cannot send.")))?;
    let message_id = format!("{}@{}", ids::new_id("hq"), from.domain());
    let message = build(&user.name, &from, &message_id, &o)?;
    reserve(&user.id, people)?;
    if !acct.sample {
        let server = smtp::server_for(acct).ok_or_else(|| invalid("This mailbox has no sending server."))?;
        let password = state.secrets.get(&sync::password_key(&acct.user_id)).await?.ok_or_else(|| invalid("The app password is missing. Disconnect this address and connect it again."))?;
        smtp::send(&server, &acct.address, &password, message).await?;
    }
    let root = o.refs.first().cloned().unwrap_or_else(|| message_id.clone());
    let p = text::Parsed {
        from_name: user.name.clone(),
        from_addr: acct.address.clone(),
        to: o.to.join(", ").chars().take(500).collect(),
        cc: o.cc.join(", ").chars().take(500).collect(),
        subject: if o.subject.is_empty() { "(No subject)".into() } else { o.subject },
        snippet: text::snippet_of(&o.body),
        body: o.body,
        message_id: message_id.clone(),
        root_id: root.clone(),
        date: time::now_utc().timestamp(),
        sent: true,
        to_addrs: o.to,
        cc_addrs: o.cc,
        refs: o.refs,
        attachments: o.files.len(),
        files: o
            .files
            .iter()
            .enumerate()
            .map(|(index, f)| text::File { index, name: f.name.clone(), mime: type_of(&f.name).into(), size: f.bytes.len(), small: false })
            .collect(),
        ..Default::default()
    };
    // An answer to it comes back naming this message (or the conversation's first one), so it lands in the same thread.
    let thread = o.thread.unwrap_or_else(|| store::thread_key(&acct.user_id, &format!("id:{root}")));
    let kept = keep(state, &acct.user_id, &thread, &message_id, &p, acct.sample).await;
    if let Err(e) = kept {
        // It did go out: saying it failed would make the person send it twice.
        tracing::warn!(error = %e.reason(), "a sent email could not be kept");
    }
    let practice = is_practice(acct);
    let what = if practice { "sent a practice email (nothing really went out)" } else { "sent an email" };
    if let Err(e) = audit::log(state, Some(user), "mail.sent", &format!("{} {what}", user.first_name()), None, json!({})).await {
        tracing::warn!(error = %e.reason(), "a sent email could not be written in the activity");
    }
    state.bus.publish("mail.inbox.changed", json!({}));
    state.bus.publish("mail.shared.changed", json!({}));
    Ok(Done { thread, practice })
}

async fn keep(state: &AppState, mailbox: &str, thread: &str, message_id: &str, p: &text::Parsed, sample: bool) -> Result<()> {
    store::save_in(state, mailbox, &format!("{}{message_id}", sync::SENT), thread, &time::now(), false, p, sample).await?;
    let (mb, t) = (mailbox.to_string(), thread.to_string());
    state
        .db
        .call(move |c| {
            c.execute("UPDATE mail_threads SET needs_reply = 0 WHERE user_id = ?1 AND thread_key = ?2", params![mb, t])?;
            Ok(())
        })
        .await?;
    // The Sent folder may have been read while it was on its way.
    sync::settle(state, mailbox, Vec::new()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_checked_one_by_one() {
        assert_eq!(recipients("Sam <sam@example.org>, pat@example.com; sam@example.org").unwrap(), ["sam@example.org", "pat@example.com"]);
        for bad in [
            "", " , ", "sam", "sam@", "sam@localhost", "a@example.org\r\nBcc: b@example.org", "a@example.org\nb@example.org",
            "a b@example.org", "<a@example.org", "a@example.org> x", "\"a\r\n\"@example.org", "a@exa\u{0}mple.org", "a@example.org\u{85}",
        ] {
            assert!(recipients(bad).is_err(), "{bad:?}");
        }
        let many: Vec<String> = (0..51).map(|i| format!("p{i}@example.org")).collect();
        assert!(recipients(&many.join(",")).is_err());
        assert_eq!(recipients(&many[..50].join(",")).unwrap().len(), 50);
    }

    #[test]
    fn an_hour_has_a_limit() {
        let id = "usr_limit_test";
        for _ in 0..PER_HOUR {
            reserve(id, 1).unwrap();
        }
        assert!(reserve(id, 1).is_err());
        assert!(reserve("usr_other_test", 50).is_ok());
    }

    #[test]
    fn a_received_email_cannot_add_headers_to_the_answer() {
        let raw = b"From: Sam <sam@example.org>\r\nTo: me@example.org, pat@example.com\r\nCc: ME2@example.org, kai@example.com\r\nSubject: =?utf-8?Q?Hi=0D=0ABcc:_evil@example.net?=\r\nMessage-ID: <a1@example.org>\r\nReferences: <r0@example.org> <r1@example.org>\r\n\r\nHello\r\n";
        let m = Mail { external_id: "imap:1:1".into(), id: "1".into(), mailbox: "u".into(), thread_key: "t".into(), received_at: "".into(), unread: false, p: text::parse(raw) };
        let own = vec!["me@example.org".to_string(), "me2@example.org".to_string()];
        let p = plan(&[m], &own).unwrap();
        assert_eq!(p.to, ["sam@example.org"]);
        assert_eq!(p.all_to, ["sam@example.org", "pat@example.com"]);
        assert_eq!(p.all_cc, ["kai@example.com"]);
        assert_eq!(p.refs, ["r0@example.org", "r1@example.org", "a1@example.org"]);
        let o = Outgoing { to: p.to, cc: vec![], subject: p.subject, body: "Yes".into(), in_reply_to: p.in_reply_to, refs: p.refs, ..Default::default() };
        let msg = build("Pat\r\nBcc: evil@example.net", &"me@example.org".parse().unwrap(), "x@example.org", &o).unwrap();
        let s = String::from_utf8(msg.formatted()).unwrap();
        assert!(!s.lines().any(|l| l.to_ascii_lowercase().starts_with("bcc")), "{s}");
        assert!(s.contains("In-Reply-To: <a1@example.org>"), "{s}");
        assert_eq!(msg.envelope().to().len(), 1);
    }
}
