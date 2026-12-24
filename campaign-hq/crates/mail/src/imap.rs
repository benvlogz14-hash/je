//! Reading a mailbox over IMAP, read only: the inbox is opened with EXAMINE (nothing on the server changes) and
//! bodies are fetched with BODY.PEEK (they are not marked read). TLS is rustls with the Mozilla roots, so the same
//! code builds for Windows, macOS and Linux.

use std::fmt::Debug;
use std::sync::Arc;

use futures::TryStreamExt;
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

pub struct Batch {
    pub uid_validity: u32,
    /// Every UID in the window that the server says is unread (for updating what is already stored).
    pub unseen: Vec<u32>,
    /// Every UID still in the window (so mail deleted on the server can be dropped here).
    pub present: Vec<u32>,
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send + Debug {}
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

type Session = async_imap::Session<Box<dyn Stream>>;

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
            Err(invalid(
                "The mail server did not accept that address and password. For Gmail, use an app password (16 letters), not your normal password, and check 2-Step Verification is on.",
            ))
        }
    }
}

/// Signs in and out once: the check behind Connect.
pub async fn test(server: &Server, user: &str, password: &str) -> Result<()> {
    let mut s = login(server, user, password).await?;
    s.examine("INBOX").await.map_err(|_| invalid("We signed in, but could not open the inbox."))?;
    let _ = s.logout().await;
    Ok(())
}

fn imap_date(d: chrono::NaiveDate) -> String {
    d.format("%d-%b-%Y").to_string()
}

/// Asks the server for a plain OK. A connection that drops in the middle of a search or a read looks like a short (or
/// empty) answer, which would be taken for "these emails are gone"; this turns it into an error, so nothing is dropped.
async fn still_there(s: &mut Session) -> Result<()> {
    match tokio::time::timeout(Duration::from_secs(30), s.noop()).await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => Err(upstream(format!("The mail server stopped answering ({e})."))),
        Err(_) => Err(upstream("The mail server stopped answering.".to_string())),
    }
}

/// Reads the inbox: every email since `since` that is not already stored (`known_after` is the highest UID kept
/// when the UIDVALIDITY still matches), at most `limit` of the newest, each capped at `max_bytes`. Emails are handed to
/// `out` (with the UIDVALIDITY) twenty at a time, newest first, so a big first read shows up as it goes.
pub async fn fetch(
    server: &Server,
    user: &str,
    password: &str,
    since: chrono::NaiveDate,
    known: Option<(u32, u32)>,
    limit: usize,
    max_bytes: usize,
    out: tokio::sync::mpsc::Sender<(u32, Vec<Fetched>)>,
) -> Result<Batch> {
    let mut s = login(server, user, password).await?;
    let mb = s.examine("INBOX").await.map_err(|_| invalid("We signed in, but could not open the inbox."))?;
    let validity = mb.uid_validity.unwrap_or(0);
    let q = format!("SINCE {}", imap_date(since));
    let mut present: Vec<u32> = s.uid_search(&q).await.map_err(|e| upstream(format!("The mail server stopped answering ({e}).")))?.into_iter().collect();
    present.sort_unstable();
    let unseen: Vec<u32> = s
        .uid_search(format!("{q} UNSEEN"))
        .await
        .map_err(|e| upstream(format!("The mail server stopped answering ({e}).")))?
        .into_iter()
        .collect();
    still_there(&mut s).await?;
    let mut want: Vec<u32> = match known {
        Some((v, last)) if v == validity => present.iter().copied().filter(|u| *u > last).collect(),
        _ => present.clone(),
    };
    // Newest first, at most `limit`.
    want.sort_unstable_by(|a, b| b.cmp(a));
    want.truncate(limit);
    for chunk in want.chunks(20) {
        let mut mails = Vec::new();
        let set = chunk.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",");
        let stream = s
            .uid_fetch(&set, format!("(UID FLAGS INTERNALDATE BODY.PEEK[]<0.{max_bytes}>)"))
            .await
            .map_err(|e| upstream(format!("The mail server stopped answering ({e}).")))?;
        let got: Vec<async_imap::types::Fetch> = stream.try_collect().await.map_err(|e| upstream(format!("The mail server stopped answering ({e}).")))?;
        for f in got {
            let Some(uid) = f.uid else { continue };
            let seen = f.flags().any(|fl| matches!(fl, async_imap::types::Flag::Seen));
            let raw = f.body().map(|b| b.to_vec()).unwrap_or_default();
            let internal = f.internal_date().map(|d| d.timestamp());
            mails.push(Fetched { uid, seen, raw, internal });
        }
        still_there(&mut s).await?;
        if out.send((validity, mails)).await.is_err() {
            break;
        }
    }
    let _ = s.logout().await;
    Ok(Batch { uid_validity: validity, unseen, present })
}
