//! Sending one email over SMTP with the mailbox's own app password. The connection is always encrypted for real
//! servers (TLS from the start on port 465, STARTTLS that must succeed on the others) with the Mozilla roots, and it
//! goes to the address [`imap::check_host`] checked, so a server on this computer or a private network is refused.

use std::net::SocketAddr;
use std::sync::Mutex;

use hq_core::prelude::*;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::imap::{self, Server};
use crate::sync::Account;

/// The ports mail programs send on.
pub const PORTS: &[u16] = &[465, 587, 2525];

static PRACTICE: Mutex<Vec<SocketAddr>> = Mutex::new(Vec::new());

/// Lets the stand-in at this address be used without TLS (tests and the dev-mode practice mailbox).
pub fn allow_practice(addr: SocketAddr) {
    PRACTICE.lock().unwrap().push(addr);
}

pub fn practice() -> Option<SocketAddr> {
    PRACTICE.lock().unwrap().first().copied()
}

fn is_practice(addr: &SocketAddr) -> bool {
    PRACTICE.lock().unwrap().contains(addr)
}

/// The usual name of the sending server that goes with an IMAP server: imap.example.com sends through smtp.example.com.
pub fn guess(imap_host: &str) -> String {
    match imap_host.strip_prefix("imap.") {
        Some(rest) => format!("smtp.{rest}"),
        None => imap_host.to_string(),
    }
}

/// The server that sends for a mailbox. None when it has none (Google sign-in, which only reads).
pub fn server_for(a: &Account) -> Option<Server> {
    if a.kind != "imap" {
        return None;
    }
    let (host, port) = match a.provider.as_str() {
        "practice" => return practice().map(|p| Server { host: p.ip().to_string(), port: p.port(), tls: false }),
        "gmail" => ("smtp.gmail.com".to_string(), 465),
        "outlook" => ("smtp-mail.outlook.com".to_string(), 587),
        "icloud" => ("smtp.mail.me.com".to_string(), 587),
        "yahoo" => ("smtp.mail.yahoo.com".to_string(), 465),
        _ => {
            let host = a.smtp_host.clone().filter(|h| !h.is_empty()).or_else(|| a.host.as_deref().map(guess)).filter(|h| !h.is_empty())?;
            (host, a.smtp_port.and_then(|p| u16::try_from(p).ok()).unwrap_or(465))
        }
    };
    Some(Server { host, port, tls: true })
}

pub async fn send(server: &Server, user: &str, password: &str, message: Message) -> Result<()> {
    let addr = imap::check_host(&server.host, server.port, is_practice).await?;
    let tls = if server.tls {
        let p = TlsParameters::new(server.host.clone()).map_err(|_| invalid("The sending server's name does not look right."))?;
        if server.port == 465 { Tls::Wrapper(p) } else { Tls::Required(p) }
    } else if is_practice(&addr) {
        Tls::None
    } else {
        return Err(invalid("Email has to be sent over a secure connection."));
    };
    let raw = message.formatted();
    // A big attachment over a slow line needs longer: 90 seconds, plus one for every 40 KB.
    let limit = Duration::from_secs(90 + raw.len() as u64 / 40_000);
    let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(addr.ip().to_string())
        .port(addr.port())
        .tls(tls)
        .credentials(Credentials::new(user.to_string(), password.to_string()))
        .authentication(vec![Mechanism::Plain, Mechanism::Login])
        .timeout(Some(Duration::from_secs(30)))
        .build();
    match tokio::time::timeout(limit, transport.send_raw(message.envelope(), &raw)).await {
        Err(_) => Err(slow(&server.host)),
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => {
            // Only the code: the server's own words can name the people the email was for.
            let code = e.status().map(u16::from);
            tracing::info!(code, timeout = e.is_timeout(), tls = e.is_tls(), "an email was not sent");
            Err(match code {
                Some(530 | 534 | 535 | 538) => invalid(
                    "The mail server did not accept the saved password for sending, so nothing was sent. Disconnect this address and connect it again with a new app password.",
                ),
                Some(552) => invalid("The mail server says this email is too big, so nothing was sent. Take a file off and try again."),
                Some(500..=599) => invalid("The mail server refused this email, so nothing was sent. Check the addresses and try again."),
                Some(_) => upstream("The mail server is busy and did not take this email. Nothing was sent. Try again in a few minutes."),
                None if e.is_timeout() => slow(&server.host),
                None if e.is_tls() => invalid(format!("{} did not offer a secure connection we trust, so nothing was sent.", server.host)),
                None => upstream(format!("We could not reach {}. Check the internet connection, and check the Sent folder of your mailbox before you try again.", server.host)),
            })
        }
    }
}

fn slow(host: &str) -> AppError {
    upstream(format!("{host} did not answer in time. Check the Sent folder of your mailbox before you try again."))
}
