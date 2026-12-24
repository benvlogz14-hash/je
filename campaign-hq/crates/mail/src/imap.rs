//! Talking to a mailbox over IMAP. Reading is read only: folders are opened with EXAMINE (nothing on the server changes)
//! and bodies are fetched with BODY.PEEK (they are not marked read). The few things that do change the mailbox (read or
//! unread, archive, move to Trash and back) are in [`crate::change`]; nothing is ever deleted for good. Everything that
//! goes into a command is a number, a name the server gave, or goes through [`quoted`]. TLS is rustls with the Mozilla roots, so the same
//! code builds for Windows, macOS and Linux.

use std::collections::HashSet;
use std::fmt::Debug;
use std::sync::Arc;

use async_imap::imap_proto::{AttributeValue, Capability, MailboxDatum, NameAttribute, Response, ResponseCode, Status};
use hq_core::prelude::*;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

/// The mail providers people pick from, with the server each one uses.
pub struct Preset {
    pub id: &'static str,
    pub label: &'static str,
    pub host: &'static str,
    pub port: u16,
    pub help: &'static str,
    pub link: &'static str,
}

pub const PRESETS: &[Preset] = &[
    Preset {
        id: "gmail",
        label: "Gmail or Google Workspace",
        host: "imap.gmail.com",
        port: 993,
        help: "Use an app password from your Google account. 2-Step Verification must be on first. On a Google Workspace address, the Workspace admin must allow app passwords.",
        link: "https://myaccount.google.com/apppasswords",
    },
    Preset {
        id: "outlook",
        label: "Outlook or Hotmail",
        host: "outlook.office365.com",
        port: 993,
        help: "Use an app password from your Microsoft account's security page (Advanced security options). Microsoft is moving away from passwords for mail apps, so it may refuse; if it does, Outlook cannot be connected here yet.",
        link: "https://account.live.com/proofs/AppPassword",
    },
    Preset {
        id: "icloud",
        label: "iCloud Mail",
        host: "imap.mail.me.com",
        port: 993,
        help: "Use an app-specific password from your Apple Account (Sign-In and Security, App-Specific Passwords).",
        link: "https://account.apple.com",
    },
    Preset {
        id: "yahoo",
        label: "Yahoo Mail",
        host: "imap.mail.yahoo.com",
        port: 993,
        help: "Use an app password from Yahoo's Account Security page (Generate app password).",
        link: "https://login.yahoo.com/account/security",
    },
];

pub fn preset(id: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.id == id)
}

/// Where to connect. `tls` is false only for the practice mailbox in tests and dev mode.
#[derive(Clone, Debug)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub tls: bool,
}

/// One email as the server gave it.
pub struct Fetched {
    pub uid: u32,
    pub seen: bool,
    pub raw: Vec<u8>,
    /// The server's own arrival time (Unix seconds), when it sent one.
    pub internal: Option<i64>,
}

/// What one folder holds.
#[derive(Default, Debug)]
pub struct Window {
    pub uid_validity: u32,
    /// The UIDs the server says are unread, among those that are kept or wanted here.
    pub unseen: Vec<u32>,
    /// The UIDs wanted here: the last 30 days, or the newest few of a quiet inbox.
    pub present: Vec<u32>,
    /// Every UID still in the folder from the lowest one kept here upwards (so mail deleted on the server can be
    /// dropped here).
    pub still: Vec<u32>,
    /// False when the server's answers do not fit together (it says there are emails, and lists none): nothing is
    /// dropped on the word of such an answer.
    pub sure: bool,
    /// There is more to read than one go takes.
    pub more: bool,
}

pub struct Batch {
    pub inbox: Window,
    /// None when the mailbox has no Sent folder we can find, or it could not be read this time.
    pub sent: Option<Window>,
}

/// Where on the server an email is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Place {
    Inbox,
    Sent,
    /// Gmail's All Mail (search results).
    All,
}

/// A mailbox and how to sign in to it.
#[derive(Clone)]
pub struct Login {
    pub server: Server,
    pub user: String,
    pub password: String,
}

pub(crate) trait Stream: AsyncRead + AsyncWrite + Unpin + Send + Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Debug> Stream for T {}

/// Plain-English reasons for the things that usually go wrong.
pub(crate) fn reach(host: &str) -> AppError {
    invalid(format!("We could not reach {host}. Check the server name and the internet connection, then try again."))
}

static PRACTICE: std::sync::Mutex<Vec<std::net::SocketAddr>> = std::sync::Mutex::new(Vec::new());

/// Lets the stand-in mailbox at this address be reached without TLS (tests and the dev-mode practice mailbox).
pub fn allow_practice(addr: std::net::SocketAddr) {
    PRACTICE.lock().unwrap().push(addr);
}

/// The practice mailbox's address, when dev mode started one.
pub fn practice() -> Option<std::net::SocketAddr> {
    PRACTICE.lock().unwrap().first().copied()
}

fn is_practice(addr: &std::net::SocketAddr) -> bool {
    PRACTICE.lock().unwrap().contains(addr)
}

/// Finds a mail server's address, refusing ones on this computer or a private network (except a stand-in: `practice`
/// says which those are). The connection goes to the address checked here, so a name cannot change in between.
pub(crate) async fn check_host(host: &str, port: u16, practice: fn(&std::net::SocketAddr) -> bool) -> Result<std::net::SocketAddr> {
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host, port)).await.map_err(|_| reach(host))?.collect();
    let first = *addrs.iter().find(|a| practice(a)).or(addrs.first()).ok_or_else(|| reach(host))?;
    if !practice(&first) && addrs.iter().any(|a| http::is_private_ip(a.ip())) {
        return Err(invalid("That mail server is on a private network. Use your provider's public server name."));
    }
    Ok(first)
}

async fn open(server: &Server) -> Result<Box<dyn Stream>> {
    let addr = check_host(&server.host, server.port, is_practice).await?;
    if !server.tls && !is_practice(&addr) {
        return Err(invalid("Email has to use a secure connection (port 993)."));
    }
    let tcp = tokio::time::timeout(Duration::from_secs(20), TcpStream::connect(addr))
        .await
        .map_err(|_| reach(&server.host))?
        .map_err(|_| reach(&server.host))?;
    if !server.tls {
        return Ok(Box::new(tcp));
    }
    let mut roots = tokio_rustls::rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)] // the ring provider (as reqwest here uses); post-quantum key exchange is not needed for reading mail
    let config = tokio_rustls::rustls::ClientConfig::builder_with_provider(Arc::new(tokio_rustls::rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|_| internal("TLS setup"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = tokio_rustls::rustls::pki_types::ServerName::try_from(server.host.clone()).map_err(|_| invalid("That server name does not look right."))?;
    let tls = tokio::time::timeout(Duration::from_secs(20), tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp))
        .await
        .map_err(|_| reach(&server.host))?
        .map_err(|_| invalid(format!("{} did not offer a secure connection we trust.", server.host)))?;
    Ok(Box::new(tls))
}

pub(crate) type Session = async_imap::Session<Box<dyn Stream>>;

/// The words [`login`] uses when the password was refused (a retry soon would not help).
pub const APP_PASSWORDS: &str = "https://myaccount.google.com/apppasswords";

/// Why a sign-in was refused, in plain words. `said` is the server's own answer. Only a refused password is called one:
/// too many connections, a server that is down for a moment and the like say so, and are tried again.
fn refused(host: &str, said: &str) -> AppError {
    let said = said.to_ascii_lowercase();
    let any = |l: &[&str]| l.iter().any(|w| said.contains(w));
    let password = any(&["authenticationfailed", "application-specific", "app password", "web browser", "weblogin", "web login"]);
    if !password && any(&["too many", "simultaneous", "limit", "bandwidth", "throttl", "inuse", "in use"]) {
        return upstream(format!("{host} says it is busy with your email right now (too many connections at once). Your password is fine. Wait a few minutes, then try again."));
    }
    if !password && any(&["unavailable", "temporar", "try again", "serverbug", "server error", "system error", "internal error", "not ready", "timeout", "timed out"]) {
        return upstream(format!("{host} is having trouble right now. Your password is fine. Wait a few minutes, then try again."));
    }
    if !password && !any(&["credential", "password", "authenticat", "login", "user", "disabled", "not enabled", "denied"]) {
        return upstream(format!("{host} did not let us in just now, and did not say the password is wrong. Wait a few minutes, then try again."));
    }
    if host.ends_with("gmail.com") || host.ends_with("googlemail.com") {
        if said.contains("application-specific") || said.contains("app password") {
            return invalid(format!(
                "That is your normal Google password, and Google does not accept it here. Google can make you an app password instead (16 letters): {APP_PASSWORDS}"
            ));
        }
        if said.contains("web browser") || said.contains("weblogin") || said.contains("web login") {
            return invalid(format!("Google wants you to sign in once in your web browser first. Do that, then make a new app password: {APP_PASSWORDS}"));
        }
        if said.contains("disabled") || said.contains("not enabled") {
            return invalid("This Google address does not allow mail apps. If it is a work address, ask the person who manages it to turn on IMAP.");
        }
        return invalid(format!(
            "Gmail did not accept that address and app password. Check the address first. If it is right, make a new app password and paste it again: {APP_PASSWORDS} If that page says app passwords are not available, turn on 2-Step Verification in your Google account first."
        ));
    }
    invalid("The mail server did not accept that address and password. Check the address. Most providers need an app password here, not your normal password.")
}

pub(crate) async fn sign_in(l: &Login) -> Result<Session> {
    login(&l.server, &l.user, &l.password).await
}

async fn login(server: &Server, user: &str, password: &str) -> Result<Session> {
    let stream = open(server).await?;
    let mut client = async_imap::Client::new(stream);
    let greeting = tokio::time::timeout(Duration::from_secs(20), client.read_response())
        .await
        .map_err(|_| reach(&server.host))?
        .map_err(|_| reach(&server.host))?;
    if greeting.is_none() {
        return Err(reach(&server.host));
    }
    match tokio::time::timeout(Duration::from_secs(30), client.login(user, password)).await {
        Err(_) => Err(reach(&server.host)),
        Ok(Ok(s)) => Ok(s),
        Ok(Err((e, _))) => {
            tracing::info!(error = %e, "mail sign-in refused");
            match e {
                async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_) => Err(refused(&server.host, &e.to_string())),
                _ => Err(reach(&server.host)),
            }
        }
    }
}

/// Signs in and out once: the check behind Connect.
pub async fn test(server: &Server, user: &str, password: &str) -> Result<()> {
    let mut s = login(server, user, password).await?;
    open_folder(&mut s, "INBOX", false).await.map_err(|_| upstream("We signed in, but the inbox could not be opened. Wait a minute, then try again."))?;
    let _ = timed(10, s.logout()).await;
    Ok(())
}

fn imap_date(d: chrono::NaiveDate) -> String {
    d.format("%d-%b-%Y").to_string()
}

pub(crate) fn stopped(e: impl std::fmt::Display) -> AppError {
    upstream(format!("The mail server stopped answering ({e})."))
}

/// Every step gets its own limit, so a server that goes quiet cannot hold anything up.
pub(crate) async fn timed<T, E: std::fmt::Display>(secs: u64, f: impl std::future::Future<Output = std::result::Result<T, E>>) -> Result<T> {
    match tokio::time::timeout(Duration::from_secs(secs), f).await {
        Err(_) => Err(upstream("The mail server stopped answering.".to_string())),
        Ok(Err(e)) => Err(stopped(e)),
        Ok(Ok(v)) => Ok(v),
    }
}

/// Text for a command, in quotes. A line break would start a new command, so control characters are refused.
pub fn quoted(s: &str) -> Result<String> {
    if s.chars().any(char::is_control) || s.len() > 500 {
        return Err(invalid("Please type ordinary words on one line."));
    }
    Ok(format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")))
}

/// How the server ended a command.
pub(crate) enum Said {
    Ok,
    /// NO or BAD, with its own words.
    No(String),
}

/// Runs one command, hands every reply to `each`, and only comes back with an answer once the server ended the command
/// itself. The library's own search and fetch end quietly when the server says no or the connection drops, which looks
/// just like an empty mailbox; here a connection that ends first is an error, and a refusal is [`Said::No`].
pub(crate) async fn ask(s: &mut Session, secs: u64, cmd: &str, mut each: impl FnMut(&Response) + Send) -> Result<Said> {
    let run = async {
        let tag = s.run_command(cmd).await.map_err(stopped)?;
        loop {
            let Some(r) = s.read_response().await.map_err(stopped)? else {
                return Err(upstream("The connection to the mail server was cut off."));
            };
            match r.parsed() {
                Response::Done { tag: t, status, outcome } if *t == tag => {
                    return Ok(match status {
                        Status::Ok => Said::Ok,
                        _ => Said::No(format!("{:?} {}", outcome.code, outcome.information.as_deref().unwrap_or(""))),
                    });
                }
                other => each(other),
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(secs), run).await.unwrap_or_else(|_| Err(upstream("The mail server stopped answering.")))
}

/// What to say when the server refuses something it normally does.
fn said_no(what: &str, said: &str) -> AppError {
    tracing::info!(what, said, "the mail server said no");
    let low = said.to_ascii_lowercase();
    if ["limit", "throttl", "bandwidth", "too many", "overquota"].iter().any(|w| low.contains(w)) {
        return upstream("Your email provider asked us to slow down. Wait a few minutes, then try again.");
    }
    upstream(format!("Your email provider would not {what} just now. Wait a few minutes, then try again."))
}

/// The same, where only OK will do.
pub(crate) async fn must(s: &mut Session, secs: u64, what: &str, cmd: &str, each: impl FnMut(&Response) + Send) -> Result<()> {
    match ask(s, secs, cmd, each).await? {
        Said::Ok => Ok(()),
        Said::No(w) => Err(said_no(what, &w)),
    }
}

/// The UIDs a search finds in the open folder, lowest first.
pub(crate) async fn find(s: &mut Session, secs: u64, query: &str) -> Result<Vec<u32>> {
    let mut v = Vec::new();
    must(s, secs, "list your email", &format!("UID SEARCH {query}"), |r| {
        if let Response::MailboxData(MailboxDatum::Search(ids)) = r {
            v.extend_from_slice(ids);
        }
    })
    .await?;
    v.sort_unstable();
    v.dedup();
    Ok(v)
}

/// An open folder: its UIDVALIDITY and how many emails the server says it holds.
pub(crate) struct Opened {
    pub validity: u32,
    pub exists: u32,
}

/// Opens a folder, for reading only unless `change`.
pub(crate) async fn open_folder(s: &mut Session, name: &str, change: bool) -> Result<Opened> {
    let (mut validity, mut exists) = (None, 0);
    let cmd = format!("{} {}", if change { "SELECT" } else { "EXAMINE" }, quoted(name)?);
    must(s, 30, "open that folder", &cmd, |r| match r {
        Response::MailboxData(MailboxDatum::Exists(n)) => exists = *n,
        Response::Data { outcome, .. } => {
            if let Some(ResponseCode::UidValidity(v)) = outcome.code {
                validity = Some(v);
            }
        }
        _ => {}
    })
    .await?;
    Ok(Opened { validity: validity.ok_or_else(|| upstream("The mail server gave an answer we do not understand."))?, exists })
}

/// What the server can do, in capitals.
pub(crate) async fn caps(s: &mut Session) -> Result<HashSet<String>> {
    let mut v = HashSet::new();
    must(s, 30, "answer", "CAPABILITY", |r| {
        if let Response::Capabilities(list) = r {
            v.extend(list.iter().filter_map(|c| match c {
                Capability::Atom(a) => Some(a.to_ascii_uppercase()),
                _ => None,
            }));
        }
    })
    .await?;
    Ok(v)
}

/// The folders we use, by the server's own names for them.
#[derive(Clone, Debug, Default)]
pub struct Folders {
    pub sent: Option<String>,
    pub trash: Option<String>,
    pub all: Option<String>,
    pub archive: Option<String>,
}

/// Finds them by their special use (RFC 6154), else by the usual names.
pub(crate) async fn folders(s: &mut Session) -> Result<Folders> {
    use NameAttribute as A;
    let mut f = Folders::default();
    let mut plain: Vec<String> = Vec::new();
    must(s, 30, "list your folders", "LIST \"\" \"*\"", |r| {
        let Response::MailboxData(MailboxDatum::List(n)) = r else { return };
        let has = |a: &A| n.name_attributes.contains(a);
        if has(&A::NoSelect) {
            return;
        }
        let name = n.name.to_string();
        let slot = if has(&A::Sent) {
            &mut f.sent
        } else if has(&A::Trash) {
            &mut f.trash
        } else if has(&A::All) {
            &mut f.all
        } else if has(&A::Archive) {
            &mut f.archive
        } else {
            plain.push(name);
            return;
        };
        slot.get_or_insert(name);
    })
    .await?;
    let usual = |list: &[&str]| -> Option<String> {
        list.iter().find_map(|w| {
            plain
                .iter()
                .find(|n| n.eq_ignore_ascii_case(w) || n.to_ascii_lowercase().strip_prefix("inbox").is_some_and(|r| r.len() > 1 && r[1..].eq_ignore_ascii_case(w)))
                .cloned()
        })
    };
    f.sent = f.sent.take().or_else(|| usual(&["Sent", "Sent Messages", "Sent Items", "Sent Mail"]));
    f.trash = f.trash.take().or_else(|| usual(&["Trash", "Deleted Messages", "Deleted Items", "Deleted", "Bin"]));
    f.archive = f.archive.take().or_else(|| usual(&["Archive", "Archives"]));
    Ok(f)
}

/// The server's name for a place an email can be in.
pub(crate) fn name_of(f: &Folders, p: Place) -> Option<String> {
    match p {
        Place::Inbox => Some("INBOX".into()),
        Place::Sent => f.sent.clone(),
        Place::All => f.all.clone(),
    }
}

pub(crate) fn set(uids: &[u32]) -> String {
    uids.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",")
}

/// One reply to a FETCH as an email. None when it has no body: servers also send short FETCH lines nobody asked for
/// (a mark that changed), and those are not emails.
fn fetched(attrs: &[AttributeValue]) -> Option<Fetched> {
    let mut f = Fetched { uid: 0, seen: false, raw: Vec::new(), internal: None };
    for a in attrs {
        match a {
            AttributeValue::Uid(u) => f.uid = *u,
            AttributeValue::Flags(l) => f.seen = l.iter().any(|x| x.eq_ignore_ascii_case("\\Seen")),
            AttributeValue::InternalDate(d) => f.internal = chrono::DateTime::parse_from_str(d.trim(), "%d-%b-%Y %H:%M:%S %z").ok().map(|d| d.timestamp()),
            AttributeValue::BodySection { data: Some(b), .. } => f.raw = b.to_vec(),
            _ => {}
        }
    }
    (f.uid > 0 && !f.raw.is_empty()).then_some(f)
}

async fn get(s: &mut Session, secs: u64, uids: &[u32], items: &str) -> Result<std::result::Result<Vec<Fetched>, String>> {
    let mut out: Vec<Fetched> = Vec::new();
    let said = ask(s, secs, &format!("UID FETCH {} {items}", set(uids)), |r| {
        if let Response::Fetch(_, attrs) = r {
            if let Some(f) = fetched(attrs).filter(|f| uids.contains(&f.uid)) {
                if !out.iter().any(|o| o.uid == f.uid) {
                    out.push(f);
                }
            }
        }
    })
    .await?;
    Ok(match said {
        Said::Ok => Ok(out),
        Said::No(w) => Err(w),
    })
}

/// How many emails in a row the server may refuse before it is the server, not the email.
const REFUSALS: usize = 5;

/// The first `max_bytes` of each email (in the folder that is open now), without marking anything read. When the server
/// refuses them together they are asked for one by one, so one bad email never keeps the others away.
async fn read(s: &mut Session, uids: &[u32], max_bytes: usize) -> Result<Vec<Fetched>> {
    let items = format!("(UID FLAGS INTERNALDATE BODY.PEEK[]<0.{max_bytes}>)");
    let first = match get(s, 120, uids, &items).await? {
        Ok(v) => return Ok(v),
        Err(w) => w,
    };
    let (mut out, mut refused) = (Vec::new(), 0);
    for u in uids {
        match get(s, 60, &[*u], &items).await? {
            Ok(v) => {
                refused = 0;
                out.extend(v);
            }
            Err(w) => {
                refused += 1;
                tracing::info!(uid = u, said = %w, "the mail server would not hand over one email");
                if refused >= REFUSALS {
                    return Err(said_no("hand over your email", &first));
                }
            }
        }
    }
    Ok(out)
}

/// What a read hands over as it goes: where the emails are, that folder's UIDVALIDITY, and the emails.
pub type Page = (Place, u32, Vec<Fetched>);

/// How much to read.
#[derive(Clone)]
pub struct Want {
    pub since: chrono::NaiveDate,
    /// What is kept here already and can be opened: folder, UIDVALIDITY, UID. Everything else in the window is read, so
    /// a copy with holes in it (or none at all) mends itself.
    pub have: HashSet<(Place, u32, u32)>,
    /// The most emails read from one folder in one go.
    pub limit: usize,
    /// How many of the newest emails are read when nothing came in since `since`.
    pub quiet: usize,
    /// The most emails of one folder that are kept here at all.
    pub most: usize,
    /// The most bytes of one email.
    pub max_bytes: usize,
}

async fn window(s: &mut Session, place: Place, folder: &str, w: &Want, out: &tokio::sync::mpsc::Sender<Page>) -> Result<Window> {
    let Opened { validity, exists } = open_folder(s, folder, false).await?;
    let mut win = Window { uid_validity: validity, sure: true, ..Default::default() };
    let have: HashSet<u32> = w.have.iter().filter(|(p, v, _)| *p == place && *v == validity).map(|(_, _, u)| *u).collect();
    if exists > 0 {
        win.present = find(s, 60, &format!("SINCE {} UNDELETED", imap_date(w.since))).await?;
        if win.present.is_empty() && place == Place::Inbox {
            // A quiet inbox: the newest few, whatever their age, so the page is never blank.
            win.present = find(s, 60, "UNDELETED").await?;
            win.present.drain(..win.present.len().saturating_sub(w.quiet));
        }
        win.present.drain(..win.present.len().saturating_sub(w.most));
        if let Some(low) = win.present.iter().chain(&have).min() {
            win.still = find(s, 60, &format!("UID {low}:* UNDELETED")).await?;
            win.unseen = find(s, 60, &format!("UID {low}:* UNDELETED UNSEEN")).await?;
        }
        if win.still.is_empty() {
            win.sure = !find(s, 60, "ALL").await?.is_empty();
        }
    }
    let mut want: Vec<u32> = win.present.iter().copied().filter(|u| !have.contains(u)).collect();
    // Newest first, at most `limit`.
    want.sort_unstable_by(|a, b| b.cmp(a));
    win.more = want.len() > w.limit;
    want.truncate(w.limit);
    for chunk in want.chunks(20) {
        let mails = read(s, chunk, w.max_bytes).await?;
        if out.send((place, validity, mails)).await.is_err() {
            return Err(upstream("Reading your email was stopped."));
        }
    }
    Ok(win)
}

/// Reads the inbox, then the Sent folder, over one connection: every email of the window that is not already stored, at
/// most `want.limit` of the newest from each. Emails are handed to `out` twenty at a time, newest first, so a
/// big first read shows up as it goes. Trouble with the Sent folder never stops the inbox.
pub async fn fetch(l: &Login, want: Want, out: tokio::sync::mpsc::Sender<Page>) -> Result<Batch> {
    let mut s = sign_in(l).await?;
    let inbox = window(&mut s, Place::Inbox, "INBOX", &want, &out).await?;
    let sent = async {
        match folders(&mut s).await?.sent {
            Some(f) => window(&mut s, Place::Sent, &f, &want, &out).await.map(Some),
            None => Ok(None),
        }
    }
    .await
    .unwrap_or_else(|e: AppError| {
        tracing::info!(error = %e.reason(), "the Sent folder could not be read this time");
        None
    });
    let _ = timed(10, s.logout()).await;
    Ok(Batch { inbox, sent })
}

/// One whole email, at most `max` bytes, without marking it read. A 404 when it is not there any more.
pub async fn whole(l: &Login, place: Place, validity: u32, uid: u32, max: usize) -> Result<Vec<u8>> {
    let gone = || invalid("That email is not in your mailbox any more.");
    let mut s = sign_in(l).await?;
    let f = if place == Place::Inbox { Folders::default() } else { folders(&mut s).await? };
    let folder = name_of(&f, place).ok_or_else(gone)?;
    if open_folder(&mut s, &folder, false).await?.validity != validity {
        return Err(gone());
    }
    let mut size = None;
    must(&mut s, 30, "open that email", &format!("UID FETCH {uid} (UID RFC822.SIZE)"), |r| {
        if let Response::Fetch(_, attrs) = r {
            if attrs.iter().any(|a| matches!(a, AttributeValue::Uid(u) if *u == uid)) {
                size = attrs.iter().find_map(|a| if let AttributeValue::Rfc822Size(n) = a { Some(*n as usize) } else { None }).or(size);
            }
        }
    })
    .await?;
    let size = size.ok_or_else(gone)?;
    if size > max {
        return Err(invalid(format!("That email is too big to open here ({} MB). Open it on your email provider's own website.", size / 1_000_000)));
    }
    let got = get(&mut s, 240, &[uid], "(UID BODY.PEEK[])").await?.map_err(|w| said_no("open that email", &w))?;
    let raw = got.into_iter().next().ok_or_else(gone)?.raw;
    let _ = timed(10, s.logout()).await;
    Ok(raw)
}

/// Looks through all of the mailbox for these words: Gmail's own search over All Mail where there is one, else the
/// server's text search over the inbox. The newest `limit` are returned.
pub async fn search(l: &Login, words: &str, limit: usize, max_bytes: usize) -> Result<Page> {
    let q = quoted(words)?;
    let mut s = sign_in(l).await?;
    let gmail = caps(&mut s).await?.contains("X-GM-EXT-1");
    let all = if gmail { folders(&mut s).await?.all } else { None };
    let (place, folder, key) = match all {
        Some(a) => (Place::All, a, "X-GM-RAW"),
        None => (Place::Inbox, "INBOX".to_string(), "TEXT"),
    };
    let validity = open_folder(&mut s, &folder, false).await?.validity;
    let charset = if words.is_ascii() { "" } else { "CHARSET UTF-8 " };
    let mut uids = find(&mut s, 90, &format!("{charset}{key} {q}")).await?;
    uids.sort_unstable_by(|a, b| b.cmp(a));
    uids.truncate(limit);
    let mut mails = Vec::new();
    for chunk in uids.chunks(20) {
        mails.extend(read(&mut s, chunk, max_bytes).await?);
    }
    let _ = timed(10, s.logout()).await;
    Ok((place, validity, mails))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_refused_password_is_called_one() {
        let no = |said: &str| refused("imap.gmail.com", said);
        for said in ["code: Alert, info: Too many simultaneous connections. (Failure)", "[UNAVAILABLE] Temporary System Error", "[LIMIT] LOGIN Rate limit hit", "[SERVERBUG] Internal error occurred", "no"] {
            let e = no(said);
            assert!(matches!(e, AppError::Upstream(_)) && !e.to_string().contains("app password"), "{said}: {e}");
        }
        for said in ["[AUTHENTICATIONFAILED] Invalid credentials (Failure)", "[ALERT] Application-specific password required", "LOGIN failed."] {
            assert!(no(said).to_string().contains("app password"), "{said}");
        }
        assert!(no("[ALERT] Please log in via your web browser: https://support.google.com").to_string().contains("web browser"));
    }
}
