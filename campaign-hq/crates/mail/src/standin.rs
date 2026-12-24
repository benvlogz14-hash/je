//! Stand-ins for tests and the practice mailbox: a tiny IMAP server (plain TCP on 127.0.0.1, enough of IMAP4rev1 for
//! what Campaign HQ asks: LIST with special-use folders, EXAMINE/SELECT, UID SEARCH, FETCH, STORE, COPY, MOVE and
//! EXPUNGE, laid out like Gmail: All Mail holds everything that is not in the Trash), a
//! tiny SMTP server that keeps what it was given and sends nothing on, and a stand-in for Google's sign-in and the
//! Gmail API. None of them is used by the real program unless dev mode and
//! `HQ_MAIL_STANDIN=1` ask for the practice mailbox.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use base64::Engine;
use chrono::{TimeZone, Utc};
use hq_core::prelude::*;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

/// One email in a stand-in folder.
#[derive(Clone, Debug, Default)]
pub struct StandinMail {
    pub uid: u32,
    pub seen: bool,
    pub deleted: bool,
    /// Unix seconds.
    pub at: i64,
    pub raw: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct Folder {
    pub name: String,
    /// Its special use, like `\\Trash` (empty: none).
    pub special: String,
    pub validity: u32,
    pub mails: Vec<StandinMail>,
    next: u32,
}

impl Folder {
    pub fn new(name: &str, special: &str, validity: u32, mails: Vec<StandinMail>) -> Folder {
        let next = mails.iter().map(|m| m.uid).max().unwrap_or(0) + 1;
        Folder { name: name.into(), special: special.into(), validity, mails, next }
    }

    /// Puts an email in, with a number of its own.
    pub fn add(&mut self, m: StandinMail) -> u32 {
        let uid = self.next;
        self.next += 1;
        self.mails.push(StandinMail { uid, deleted: false, ..m });
        uid
    }
}

/// Things a real mail server does at bad moments, one address at a time.
#[derive(Clone, Debug, Default)]
pub struct Trouble {
    /// What a sign-in answers instead of letting anyone in ("NO [UNAVAILABLE] ...").
    pub login: Option<String>,
    /// NO to every search.
    pub refuse_search: bool,
    /// OK to every search, with nothing found.
    pub empty_search: bool,
    /// Hangs up in the middle of handing over emails.
    pub cut_fetch: bool,
    /// Never answers a FETCH.
    pub stall: bool,
    /// Sends FETCH lines nobody asked for (a mark that changed) with every answer.
    pub chatter: bool,
    /// NO to any FETCH with this email in it.
    pub bad_uid: Option<u32>,
}

/// One address on the stand-in server.
#[derive(Clone, Debug)]
pub struct Person {
    pub user: String,
    pub password: String,
    pub folders: Vec<Folder>,
    pub trouble: Trouble,
}

impl Person {
    /// An address laid out like Gmail, with these emails in its inbox (and so in All Mail).
    pub fn gmail(user: &str, password: &str, inbox: Vec<StandinMail>) -> Person {
        let all = inbox.iter().enumerate().map(|(i, m)| StandinMail { uid: 500 + i as u32, ..m.clone() }).collect();
        Person {
            user: user.into(),
            password: password.into(),
            trouble: Trouble::default(),
            folders: vec![
                Folder::new("INBOX", "", 7, inbox),
                Folder::new("[Gmail]/All Mail", "\\All", 8, all),
                Folder::new("[Gmail]/Sent Mail", "\\Sent", 9, Vec::new()),
                Folder::new("[Gmail]/Trash", "\\Trash", 10, Vec::new()),
            ],
        }
    }

    pub fn folder(&mut self, name: &str) -> &mut Folder {
        self.folders.iter_mut().find(|f| f.name.ends_with(name) || f.special.ends_with(name)).expect("a folder")
    }

    /// Puts an email in a folder and, like Gmail, in All Mail.
    pub fn put(&mut self, folder: &str, raw: Vec<u8>, at: i64, seen: bool) -> u32 {
        let m = StandinMail { seen, at, raw, ..Default::default() };
        if let Some(all) = self.folders.iter_mut().find(|f| f.special == "\\All") {
            all.add(m.clone());
        }
        if folder == "All Mail" { 0 } else { self.folder(folder).add(m) }
    }
}

pub struct Mailbox {
    pub people: Vec<Person>,
    /// Every command line received (passwords included: tests only).
    pub log: Vec<String>,
    /// Hang up instead of answering a search (a connection that drops at a bad moment).
    pub drop_on_search: bool,
    /// Every sign-in starts from the same emails, whatever others changed (tests that run side by side).
    pub frozen: bool,
    pub caps: String,
}

impl Default for Mailbox {
    fn default() -> Self {
        Mailbox { people: Vec::new(), log: Vec::new(), drop_on_search: false, frozen: false, caps: "IMAP4rev1 SPECIAL-USE UIDPLUS MOVE X-GM-EXT-1".into() }
    }
}

impl Mailbox {
    pub fn person(&mut self, user: &str) -> &mut Person {
        self.people.iter_mut().find(|p| p.user == user).expect("a person")
    }
}

pub type Shared = Arc<Mutex<Mailbox>>;

/// Writes a plain email.
pub fn email(from: &str, to: &str, subject: &str, body: &str, message_id: &str, refs: Option<&str>, at: i64) -> Vec<u8> {
    let date = Utc.timestamp_opt(at, 0).single().unwrap_or_else(Utc::now).to_rfc2822();
    let mut s = format!("From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nDate: {date}\r\nMessage-ID: <{message_id}>\r\n");
    if let Some(r) = refs {
        s.push_str(&format!("In-Reply-To: <{r}>\r\nReferences: <{r}>\r\n"));
    }
    s.push_str("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n");
    s.push_str(&body.replace('\n', "\r\n"));
    s.push_str("\r\n");
    s.into_bytes()
}

/// An email with files on it: (name, type, bytes).
#[allow(clippy::too_many_arguments)]
pub fn email_with(from: &str, to: &str, subject: &str, body: &str, message_id: &str, refs: Option<&str>, at: i64, files: &[(&str, &str, &[u8])]) -> Vec<u8> {
    let plain = String::from_utf8(email(from, to, subject, body, message_id, refs, at)).unwrap_or_default();
    let (head, text) = plain.split_once("MIME-Version: 1.0\r\n").unwrap_or((&plain, ""));
    let mut s = format!("{head}MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"hq-part\"\r\n\r\n--hq-part\r\n{text}\r\n");
    for (name, kind, bytes) in files {
        s.push_str(&format!("--hq-part\r\nContent-Type: {kind}; name=\"{name}\"\r\nContent-Disposition: attachment; filename=\"{name}\"\r\nContent-Transfer-Encoding: base64\r\n\r\n"));
        let b = base64::engine::general_purpose::STANDARD.encode(bytes);
        for line in b.as_bytes().chunks(76) {
            s.push_str(&String::from_utf8_lossy(line));
            s.push_str("\r\n");
        }
    }
    s.push_str("--hq-part--\r\n");
    s.into_bytes()
}

/// Starts the stand-in IMAP server on 127.0.0.1 (a free port) and returns its address.
pub async fn imap(mailbox: Shared) -> std::io::Result<SocketAddr> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    crate::imap::allow_practice(addr);
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = l.accept().await else { break };
            let mb = mailbox.clone();
            tokio::spawn(async move {
                let _ = serve(sock, mb).await;
            });
        }
    });
    Ok(addr)
}

fn unquote(s: &str) -> (String, &str) {
    let s = s.trim_start();
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::new();
        let mut esc = false;
        for (i, c) in rest.char_indices() {
            if esc {
                out.push(c);
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                return (out, &rest[i + 1..]);
            } else {
                out.push(c);
            }
        }
        (out, "")
    } else {
        let end = s.find(' ').unwrap_or(s.len());
        (s[..end].to_string(), &s[end..])
    }
}

fn uid_set(spec: &str, all: &[u32]) -> Vec<u32> {
    let max = all.iter().copied().max().unwrap_or(0);
    let mut out = Vec::new();
    for part in spec.split(',') {
        if let Some((a, b)) = part.split_once(':') {
            let a: u32 = if a == "*" { max } else { a.parse().unwrap_or(0) };
            let b: u32 = if b == "*" { max } else { b.parse().unwrap_or(0) };
            let (lo, hi) = (a.min(b), a.max(b));
            out.extend(all.iter().copied().filter(|u| *u >= lo && *u <= hi));
        } else if let Ok(u) = part.parse::<u32>() {
            if all.contains(&u) {
                out.push(u);
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

fn imap_date(t: i64) -> String {
    Utc.timestamp_opt(t, 0).single().unwrap_or_else(Utc::now).format("%d-%b-%Y %H:%M:%S +0000").to_string()
}

fn contains(hay: &[u8], needle: &str) -> bool {
    String::from_utf8_lossy(hay).to_lowercase().contains(&needle.to_lowercase())
}

/// The emails a SEARCH asks for. None: something in it is not understood.
fn search(mails: &[StandinMail], rest: &str) -> Option<Vec<u32>> {
    let all: Vec<u32> = mails.iter().map(|m| m.uid).collect();
    let mut hits: Vec<&StandinMail> = mails.iter().collect();
    let mut rest = rest.trim_start();
    while !rest.is_empty() {
        let (word, tail) = unquote(rest);
        let (arg, after) = unquote(tail);
        rest = tail;
        match word.to_ascii_uppercase().as_str() {
            "SINCE" => {
                let day = chrono::NaiveDate::parse_from_str(&arg.to_lowercase(), "%d-%b-%Y").ok()?.and_hms_opt(0, 0, 0)?.and_utc().timestamp();
                hits.retain(|m| m.at >= day);
                rest = after;
            }
            "UNSEEN" => hits.retain(|m| !m.seen),
            "SEEN" => hits.retain(|m| m.seen),
            "DELETED" => hits.retain(|m| m.deleted),
            "UNDELETED" => hits.retain(|m| !m.deleted),
            "UID" => {
                let set = uid_set(&arg, &all);
                hits.retain(|m| set.contains(&m.uid));
                rest = after;
            }
            "CHARSET" => rest = after,
            "TEXT" | "X-GM-RAW" => {
                hits.retain(|m| contains(&m.raw, &arg));
                rest = after;
            }
            "HEADER" => {
                let (value, after) = unquote(after);
                let name = format!("{}:", arg.to_lowercase());
                hits.retain(|m| {
                    let raw = String::from_utf8_lossy(&m.raw).to_string();
                    raw.split("\r\n\r\n").next().unwrap_or("").lines().any(|l| l.to_lowercase().starts_with(&name) && l.contains(&value))
                });
                rest = after;
            }
            _ => return None,
        }
        rest = rest.trim_start();
    }
    let mut v: Vec<u32> = hits.iter().map(|m| m.uid).collect();
    v.sort_unstable();
    Some(v)
}

/// Who is signed in on this connection, and the folder that is open.
struct Here {
    who: usize,
    folder: usize,
    can_change: bool,
}

async fn serve(sock: tokio::net::TcpStream, shared: Shared) -> std::io::Result<()> {
    let (r, mut w) = sock.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"* OK Campaign HQ stand-in ready\r\n").await?;
    let mut here: Option<Here> = None;
    let mut mb = shared.clone();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let line = line.trim_end().to_string();
        shared.lock().unwrap().log.push(line.clone());
        let (out, stop) = {
            let answer = answer(&line, &mut here, &mb);
            if here.is_some() && Arc::ptr_eq(&mb, &shared) && shared.lock().unwrap().frozen {
                let copy = {
                    let m = shared.lock().unwrap();
                    Mailbox { people: m.people.clone(), drop_on_search: m.drop_on_search, caps: m.caps.clone(), ..Default::default() }
                };
                mb = Arc::new(Mutex::new(copy));
            }
            match answer {
                Some(a) => a,
                None => return Ok(()),
            }
        };
        w.write_all(&out).await?;
        if stop {
            return Ok(());
        }
    }
}

/// The answer to one command (and whether to hang up after it); None hangs up without one.
fn answer(line: &str, here: &mut Option<Here>, mb: &Shared) -> Option<(Vec<u8>, bool)> {
    let mut m = mb.lock().unwrap();
    let m = &mut *m;
    let (tag, rest) = line.split_once(' ').unwrap_or((line, ""));
    let (cmd, args) = rest.split_once(' ').unwrap_or((rest, ""));
    let say = |s: String| Some((s.into_bytes(), false));
    let cmd = cmd.to_ascii_uppercase();
    match (cmd.as_str(), here.as_mut()) {
        ("CAPABILITY", _) => say(format!("* CAPABILITY {}\r\n{tag} OK done\r\n", m.caps)),
        ("NOOP", _) => say(format!("{tag} OK done\r\n")),
        ("LOGOUT", _) => Some((format!("* BYE see you\r\n{tag} OK done\r\n").into_bytes(), true)),
        ("LOGIN", _) => {
            let (u, rest) = unquote(args);
            let (p, _) = unquote(rest);
            match m.people.iter().position(|x| x.user == u && x.password == p) {
                Some(who) if m.people[who].trouble.login.is_some() => say(format!("{tag} {}\r\n", m.people[who].trouble.login.as_deref().unwrap_or("NO"))),
                Some(who) => {
                    *here = Some(Here { who, folder: 0, can_change: false });
                    say(format!("{tag} OK signed in\r\n"))
                }
                None => say(format!("{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n")),
            }
        }
        (_, None) => say(format!("{tag} NO sign in first\r\n")),
        ("LIST", Some(h)) => {
            let mut s = String::from("* LIST (\\HasChildren \\Noselect) \"/\" \"[Gmail]\"\r\n");
            for f in &m.people[h.who].folders {
                s.push_str(&format!("* LIST (\\HasNoChildren{}{}) \"/\" \"{}\"\r\n", if f.special.is_empty() { "" } else { " " }, f.special, f.name));
            }
            say(format!("{s}{tag} OK done\r\n"))
        }
        ("EXAMINE" | "SELECT", Some(h)) => {
            let (name, _) = unquote(args);
            let folders = &m.people[h.who].folders;
            let Some(i) = folders.iter().position(|f| f.name == name) else {
                return say(format!("{tag} NO [NONEXISTENT] no such folder\r\n"));
            };
            h.folder = i;
            h.can_change = cmd == "SELECT";
            let f = &folders[i];
            say(format!(
                "* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* {} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY {}] ok\r\n* OK [UIDNEXT {}] ok\r\n{tag} OK [{}] done\r\n",
                f.mails.len(),
                f.validity,
                f.next,
                if h.can_change { "READ-WRITE" } else { "READ-ONLY" }
            ))
        }
        ("EXPUNGE", Some(h)) if h.can_change => {
            m.people[h.who].folders[h.folder].mails.retain(|x| !x.deleted);
            say(format!("{tag} OK done\r\n"))
        }
        ("UID", Some(h)) => uid_command(tag, args, h, m),
        _ => say(format!("{tag} BAD not here\r\n")),
    }
}

fn uid_command(tag: &str, args: &str, h: &Here, m: &mut Mailbox) -> Option<(Vec<u8>, bool)> {
    let (sub, rest) = args.split_once(' ').unwrap_or((args, ""));
    let sub = sub.to_ascii_uppercase();
    let say = |s: String| Some((s.into_bytes(), false));
    let has = |c: &str| m.caps.split(' ').any(|x| x == c);
    let trouble = m.people[h.who].trouble.clone();
    let noise = if trouble.chatter { "* 1 FETCH (UID 1 FLAGS (\\Seen))\r\n* 2 FETCH (UID 9999 FLAGS ())\r\n* 3 FETCH (FLAGS (\\Seen))\r\n" } else { "" };
    if sub == "SEARCH" {
        if m.drop_on_search {
            return None;
        }
        if trouble.refuse_search {
            return say(format!("{tag} NO [SERVERBUG] search is not available\r\n"));
        }
        if trouble.empty_search {
            return say(format!("* SEARCH\r\n{tag} OK done\r\n"));
        }
        if rest.contains("X-GM-RAW") && !has("X-GM-EXT-1") {
            return say(format!("{tag} BAD unknown search\r\n"));
        }
        return match search(&m.people[h.who].folders[h.folder].mails, rest) {
            Some(v) => say(format!("{noise}* SEARCH{}\r\n{tag} OK done\r\n", v.iter().map(|u| format!(" {u}")).collect::<String>())),
            None => say(format!("{tag} BAD unknown search\r\n")),
        };
    }
    if (sub == "MOVE" && !has("MOVE")) || (sub == "EXPUNGE" && !has("UIDPLUS")) {
        return say(format!("{tag} BAD not here\r\n"));
    }
    if sub != "FETCH" && sub != "COPY" && !h.can_change {
        return say(format!("{tag} NO the folder is open for reading only\r\n"));
    }
    let folders = &mut m.people[h.who].folders;
    let (spec, items) = rest.split_once(' ').unwrap_or((rest, ""));
    let mut sorted = folders[h.folder].mails.clone();
    sorted.sort_by_key(|x| x.uid);
    let uids: Vec<u32> = sorted.iter().map(|x| x.uid).collect();
    let chosen = uid_set(spec, &uids);
    match sub.as_str() {
        "FETCH" => {
            if trouble.stall {
                return Some((Vec::new(), false));
            }
            if trouble.bad_uid.is_some_and(|b| chosen.contains(&b)) {
                return say(format!("{tag} NO [SERVERBUG] could not read an email\r\n"));
            }
            let up = items.to_ascii_uppercase();
            let cap: Option<usize> = items.split('<').nth(1).and_then(|s| s.split('>').next()).and_then(|s| s.split('.').nth(1)).and_then(|n| n.parse().ok());
            let mut bytes: Vec<u8> = noise.as_bytes().to_vec();
            for u in chosen {
                let seq = sorted.iter().position(|x| x.uid == u).unwrap_or(0) + 1;
                let x = &sorted[seq - 1];
                let flags = if x.seen { "\\Seen" } else { "" };
                if up.contains("BODY") {
                    let raw = match cap {
                        Some(c) if x.raw.len() > c => &x.raw[..c],
                        _ => &x.raw[..],
                    };
                    let part = if cap.is_some() { "BODY[]<0>" } else { "BODY[]" };
                    bytes.extend_from_slice(format!("* {seq} FETCH (UID {u} FLAGS ({flags}) INTERNALDATE \"{}\" {part} {{{}}}\r\n", imap_date(x.at), raw.len()).as_bytes());
                    bytes.extend_from_slice(raw);
                    bytes.extend_from_slice(b")\r\n");
                } else {
                    bytes.extend_from_slice(format!("* {seq} FETCH (UID {u} FLAGS ({flags}) RFC822.SIZE {})\r\n", x.raw.len()).as_bytes());
                }
            }
            if trouble.cut_fetch {
                // Whole replies got through, the last word did not.
                return Some((bytes, true));
            }
            bytes.extend_from_slice(format!("{tag} OK done\r\n").as_bytes());
            Some((bytes, false))
        }
        "STORE" => {
            let on = items.starts_with('+');
            let mut s = String::new();
            for u in chosen {
                let raw = {
                    let Some(x) = folders[h.folder].mails.iter_mut().find(|x| x.uid == u) else { continue };
                    if items.contains("\\Seen") {
                        x.seen = on;
                    }
                    if items.contains("\\Deleted") {
                        x.deleted = on;
                    }
                    let seq = uids.iter().position(|y| *y == u).unwrap_or(0) + 1;
                    s.push_str(&format!("* {seq} FETCH (UID {u} FLAGS ({}))\r\n", if x.seen { "\\Seen" } else { "" }));
                    x.raw.clone()
                };
                if items.contains("\\Seen") {
                    // One email with labels, like Gmail: the mark shows in every folder.
                    folders.iter_mut().flat_map(|f| &mut f.mails).filter(|x| x.raw == raw).for_each(|x| x.seen = on);
                }
            }
            say(format!("{s}{tag} OK done\r\n"))
        }
        "EXPUNGE" => {
            folders[h.folder].mails.retain(|x| !(x.deleted && chosen.contains(&x.uid)));
            say(format!("{tag} OK done\r\n"))
        }
        "COPY" | "MOVE" => {
            let (name, _) = unquote(items);
            let Some(to) = folders.iter().position(|f| f.name == name) else {
                return say(format!("{tag} NO [TRYCREATE] no such folder\r\n"));
            };
            for u in chosen {
                let Some(x) = sorted.iter().find(|x| x.uid == u).cloned() else { continue };
                if !folders[to].mails.iter().any(|y| y.raw == x.raw) {
                    folders[to].add(x.clone());
                }
                if folders[to].special == "\\Trash" {
                    // What is in Gmail's Trash is nowhere else.
                    for f in folders.iter_mut().filter(|f| f.special == "\\All") {
                        f.mails.retain(|y| y.raw != x.raw);
                    }
                } else if folders[h.folder].special == "\\Trash" {
                    if let Some(all) = folders.iter_mut().find(|f| f.special == "\\All") {
                        if !all.mails.iter().any(|y| y.raw == x.raw) {
                            all.add(x.clone());
                        }
                    }
                }
                if sub == "MOVE" {
                    folders[h.folder].mails.retain(|y| y.uid != u);
                }
            }
            say(format!("{tag} OK done\r\n"))
        }
        _ => say(format!("{tag} BAD not here\r\n")),
    }
}

// ----------------------------------------------------------------------------------- SMTP

/// One email the stand-in SMTP server took.
#[derive(Clone, Debug)]
pub struct Taken {
    pub user: String,
    pub password: String,
    pub from: String,
    pub to: Vec<String>,
    pub data: String,
}

#[derive(Default)]
pub struct Outbox {
    pub taken: Vec<Taken>,
    /// The addresses and passwords it lets in (none listed: any).
    pub accept: Vec<(String, String)>,
    /// Like Gmail: what is sent is also put in the sender's Sent folder on this server.
    pub sent_into: Option<Shared>,
}

pub type SharedOutbox = Arc<Mutex<Outbox>>;

/// Starts the stand-in SMTP server on 127.0.0.1 (a free port) and returns its address. It keeps the last 200 emails in memory and passes nothing on.
pub async fn smtp(out: SharedOutbox) -> std::io::Result<SocketAddr> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    crate::smtp::allow_practice(addr);
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = l.accept().await else { break };
            let out = out.clone();
            tokio::spawn(async move {
                let _ = serve_smtp(sock, out).await;
            });
        }
    });
    Ok(addr)
}

async fn serve_smtp(sock: tokio::net::TcpStream, out: SharedOutbox) -> std::io::Result<()> {
    let (r, mut w) = sock.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"220 Campaign HQ stand-in ready\r\n").await?;
    let (mut user, mut password, mut from, mut to) = (String::new(), String::new(), String::new(), Vec::new());
    let path = |s: &str| s.split('<').nth(1).and_then(|x| x.split('>').next()).unwrap_or("").to_string();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let line = line.trim_end().to_string();
        let up = line.to_ascii_uppercase();
        let say: &str = if up.starts_with("EHLO") || up.starts_with("HELO") {
            "250-standin\r\n250-8BITMIME\r\n250 AUTH PLAIN\r\n"
        } else if up.starts_with("AUTH PLAIN ") {
            let raw = base64::engine::general_purpose::STANDARD.decode(&line[11..]).unwrap_or_default();
            let raw = String::from_utf8_lossy(&raw).to_string();
            let mut parts = raw.split('\0').skip(1);
            user = parts.next().unwrap_or("").to_string();
            password = parts.next().unwrap_or("").to_string();
            let accept = &out.lock().unwrap().accept;
            if !accept.is_empty() && !accept.iter().any(|(u, p)| *u == user && *p == password) {
                user.clear();
                "535 5.7.8 no\r\n"
            } else {
                "235 ok\r\n"
            }
        } else if up.starts_with("QUIT") {
            w.write_all(b"221 bye\r\n").await?;
            return Ok(());
        } else if up.starts_with("NOOP") || up.starts_with("RSET") {
            "250 ok\r\n"
        } else if user.is_empty() {
            "530 sign in first\r\n"
        } else if up.starts_with("MAIL FROM:") {
            from = path(&line);
            to.clear();
            "250 ok\r\n"
        } else if up.starts_with("RCPT TO:") {
            to.push(path(&line));
            "250 ok\r\n"
        } else if up == "DATA" {
            w.write_all(b"354 go on\r\n").await?;
            let mut data = String::new();
            loop {
                let mut l = String::new();
                if r.read_line(&mut l).await? == 0 {
                    return Ok(());
                }
                if l == ".\r\n" {
                    break;
                }
                data.push_str(l.strip_prefix('.').unwrap_or(&l));
            }
            let mut o = out.lock().unwrap();
            if o.taken.len() >= 200 {
                o.taken.remove(0);
            }
            if let Some(mb) = o.sent_into.clone() {
                let mut mb = mb.lock().unwrap();
                if let Some(p) = mb.people.iter_mut().find(|p| p.user == user) {
                    p.put("Sent", data.clone().into_bytes(), Utc::now().timestamp(), true);
                }
            }
            o.taken.push(Taken { user: user.clone(), password: password.clone(), from: from.clone(), to: to.clone(), data });
            "250 taken\r\n"
        } else {
            "502 not here\r\n"
        };
        w.write_all(say.as_bytes()).await?;
    }
}

// ----------------------------------------------------------------------------------- Gmail

/// A stand-in Gmail mailbox: message id -> (thread id, labels, internal ms, raw).
#[derive(Default)]
pub struct Gmail {
    pub address: String,
    pub messages: Vec<(String, String, Vec<String>, i64, Vec<u8>)>,
    pub tokens_issued: usize,
    pub refused_refresh: bool,
}

pub type SharedGmail = Arc<Mutex<Gmail>>;

/// Starts a stand-in for Google's token endpoint and the Gmail API on 127.0.0.1. Point `HQ_URL_GOOGLE_OAUTH` and
/// `HQ_URL_GOOGLE_API` at the address it returns.
pub async fn gmail(g: SharedGmail) -> std::io::Result<SocketAddr> {
    use axum::extract::{Path as P, Query as Q, State as S};
    async fn token(S(g): S<SharedGmail>, body: String) -> axum::response::Response {
        use axum::response::IntoResponse;
        let mut m = g.lock().unwrap();
        if body.contains("grant_type=refresh_token") && m.refused_refresh {
            return (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_grant" }))).into_response();
        }
        m.tokens_issued += 1;
        Json(json!({
            "access_token": format!("standin-access-{}", m.tokens_issued),
            "expires_in": 3600,
            "refresh_token": "standin-refresh",
            "scope": crate::gmail::SCOPE,
            "token_type": "Bearer"
        }))
        .into_response()
    }
    async fn profile(S(g): S<SharedGmail>) -> Json<Value> {
        Json(json!({ "emailAddress": g.lock().unwrap().address }))
    }
    async fn list(S(g): S<SharedGmail>, Q(q): Q<HashMap<String, String>>) -> Json<Value> {
        let m = g.lock().unwrap();
        let unread = q.get("q").is_some_and(|s| s.contains("is:unread"));
        let label = |x: &(String, String, Vec<String>, i64, Vec<u8>), n: &str| x.2.iter().any(|l| l == n);
        let q = q.get("q").cloned().unwrap_or_default();
        // The app asks for the inbox, the Sent mail, or a person's own words.
        let mut items: Vec<&(String, String, Vec<String>, i64, Vec<u8>)> = m
            .messages
            .iter()
            .filter(|x| !unread || label(x, "UNREAD"))
            .filter(|x| if q.contains("in:sent") { label(x, "SENT") } else if q.contains("in:inbox") { !label(x, "SENT") && !label(x, "OLD") } else { contains(&x.4, &q) })
            .collect();
        items.sort_by_key(|x| std::cmp::Reverse(x.3));
        Json(json!({ "messages": items.iter().map(|x| json!({ "id": x.0, "threadId": x.1 })).collect::<Vec<_>>(), "resultSizeEstimate": items.len() }))
    }
    async fn inbox(S(g): S<SharedGmail>) -> Json<Value> {
        Json(json!({ "id": "INBOX", "messagesTotal": g.lock().unwrap().messages.iter().filter(|x| !x.2.iter().any(|l| l == "SENT" || l == "OLD")).count() }))
    }
    async fn one(S(g): S<SharedGmail>, P(id): P<String>) -> axum::response::Response {
        use axum::response::IntoResponse;
        let m = g.lock().unwrap();
        match m.messages.iter().find(|x| x.0 == id) {
            Some(x) => Json(json!({
                "id": x.0, "threadId": x.1, "labelIds": x.2, "internalDate": x.3.to_string(),
                "raw": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&x.4)
            }))
            .into_response(),
            None => (axum::http::StatusCode::NOT_FOUND, Json(json!({ "error": { "message": "Not Found" } }))).into_response(),
        }
    }
    let app = Router::new()
        .route("/token", axum::routing::post(token))
        .route("/revoke", axum::routing::post(|| async { "" }))
        .route("/gmail/v1/users/me/profile", axum::routing::get(profile))
        .route("/gmail/v1/users/me/labels/INBOX", axum::routing::get(inbox))
        .route("/gmail/v1/users/me/messages", axum::routing::get(list))
        .route("/gmail/v1/users/me/messages/{id}", axum::routing::get(one))
        .with_state(g);
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(l, app).await;
    });
    Ok(addr)
}

