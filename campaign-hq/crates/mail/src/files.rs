//! What is attached to an email. The list (name, type, size) is kept, sealed, with the email; the files themselves are
//! not: opening one reads that one email from the mailbox, takes the part out and hands it over. A few whole emails stay
//! in memory for two minutes, so looking at three pictures does not read the email three times. Nothing goes on disk.

use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use hq_core::prelude::*;

use crate::store::{self, Mail};
use crate::sync::{self, Account};
use crate::{gmail, imap, place, sample, text};

/// The biggest email read for its attachments (bytes on the wire).
pub const MAX_RAW: usize = 42_000_000;
const HOLD: Duration = Duration::from_secs(120);
const HOLD_BYTES: usize = 60_000_000;

/// Files that are programs. A candidate has no reason to run one that came by email.
const PROGRAMS: &[&str] = &[
    "exe", "msi", "msix", "appx", "appinstaller", "bat", "cmd", "com", "scr", "pif", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "jar", "lnk", "reg", "cpl", "msc", "dll", "chm", "url",
    "scf", "inf", "iso", "img", "vhd", "vhdx", "dmg", "pkg", "app", "apk", "sh", "one", "xll", "library-ms", "settingcontent-ms",
];

pub fn is_program(name: &str) -> bool {
    name.trim_end_matches(['.', ' ']).rsplit_once('.').is_some_and(|(_, e)| PROGRAMS.contains(&e.trim().to_ascii_lowercase().as_str()))
}

type Held = (Instant, String, Arc<Vec<u8>>);
static HELD: LazyLock<Mutex<Vec<Held>>> = LazyLock::new(Default::default);

fn held(id: &str) -> Option<Arc<Vec<u8>>> {
    let mut h = HELD.lock().unwrap();
    h.retain(|(t, _, _)| t.elapsed() < HOLD);
    h.iter().find(|(_, i, _)| i == id).map(|(_, _, r)| r.clone())
}

/// Forgets every email held in memory from one mailbox (it was disconnected).
pub fn forget() {
    HELD.lock().unwrap().clear();
}

/// Whether the files of this email can be read (one sent from here is in no folder we know yet).
pub fn can_open(m: &Mail) -> bool {
    m.external_id.starts_with("sample:") || place::spot(&m.external_id).is_some() || place::gmail_id(&m.external_id).is_some()
}

/// The whole email as the mail server has it. `m` must already be one of the person's own.
pub async fn raw(state: &AppState, acct: &Account, m: &Mail) -> Result<Arc<Vec<u8>>> {
    if let Some(r) = held(&m.id) {
        return Ok(r);
    }
    // Asked for three pictures of one email at once: read it once.
    let l = crate::actions::line(&format!("raw {}", m.id));
    let _turn = l.lock().await;
    if let Some(r) = held(&m.id) {
        return Ok(r);
    }
    let bytes = if let Some(s) = place::spot(&m.external_id) {
        imap::whole(&sync::login(state, acct).await?, s.place, s.validity, s.uid, MAX_RAW).await?
    } else if let Some(id) = place::gmail_id(&m.external_id) {
        gmail::whole(state, &acct.user_id, id, MAX_RAW).await?
    } else if m.external_id.starts_with("sample:") {
        sample::letter_email()
    } else {
        return Err(invalid("You sent this from here a moment ago. The file is in the Sent folder of your mailbox; it can be opened here in a minute or two."));
    };
    let r = Arc::new(bytes);
    let mut h = HELD.lock().unwrap();
    h.push((Instant::now(), m.id.clone(), r.clone()));
    while h.len() > 1 && (h.len() > 4 || h.iter().map(|(_, _, b)| b.len()).sum::<usize>() > HOLD_BYTES) {
        h.remove(0);
    }
    Ok(r)
}

/// The list of files on an email, read again from the mailbox when only the start of the email is kept.
pub async fn list(state: &AppState, acct: &Account, mut m: Mail) -> Result<Vec<text::File>> {
    if !m.p.files_known() && can_open(&m) {
        let r = raw(state, acct, &m).await?;
        let full = text::parse(&r);
        m.p.attachments = full.attachments;
        m.p.files = full.files;
        m.p.cut = false;
        // A long email that was cut in the middle of its words gets the rest of them too.
        if full.body.len() > m.p.body.len() {
            m.p.body = full.body;
            m.p.truncated = full.truncated;
        }
        store::update(state, &m).await?;
    }
    Ok(m.p.files)
}

pub async fn one(state: &AppState, acct: &Account, m: &Mail, index: usize) -> Result<(text::File, Vec<u8>)> {
    let r = raw(state, acct, m).await?;
    text::attachment(&r, index).ok_or_else(|| not_found("file"))
}

/// Hands a file over. It is always a download that the browser may not guess the type of; only a real picture may be
/// shown (`view`), as the picture type its own bytes say it is.
pub fn answer(f: &text::File, bytes: Vec<u8>, view: bool) -> Result<Response> {
    let picture = hq_core::files::sniff_image(&bytes);
    let (kind, how) = match (view, picture) {
        (true, Some(k)) => (k, "inline"),
        (true, None) => return Err(invalid("Only pictures can be shown here. Download the file to open it.")),
        _ => ("application/octet-stream", "attachment"),
    };
    let plain: String = f.name.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ' | '(' | ')') { c } else { '_' }).collect();
    let disposition = format!("{how}; filename=\"{plain}\"; filename*=UTF-8''{}", urlencoding::encode(&f.name));
    let mut res = bytes.into_response();
    let h = res.headers_mut();
    let set = [
        (header::CONTENT_TYPE, kind),
        (header::CONTENT_DISPOSITION, disposition.as_str()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CACHE_CONTROL, "private, no-store"),
        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
    ];
    for (k, v) in set {
        h.insert(k, HeaderValue::from_str(v).map_err(|_| invalid("That file has a name we cannot use."))?);
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_known_by_their_ending() {
        for n in ["a.exe", "Invoice.pdf.EXE", "x.js", "run.bat ", "x.lnk."] {
            assert!(is_program(n), "{n}");
        }
        for n in ["a.pdf", "exe", "photo.jpg", "notes.docx"] {
            assert!(!is_program(n), "{n}");
        }
    }

    #[test]
    fn a_page_or_a_drawing_is_never_shown() {
        let f = text::File { name: "x\"\r\nSet-Cookie: a=b.svg".into(), ..Default::default() };
        assert!(answer(&f, b"<svg onload=alert(1)>".to_vec(), true).is_err());
        let r = answer(&f, b"<svg onload=alert(1)>".to_vec(), false).unwrap();
        assert_eq!(r.headers()["content-type"], "application/octet-stream");
        assert!(r.headers()["content-disposition"].to_str().unwrap().starts_with("attachment; filename=\"x___Set-Cookie_ a_b.svg\""));
        assert!(!r.headers().contains_key("set-cookie"));
    }
}
