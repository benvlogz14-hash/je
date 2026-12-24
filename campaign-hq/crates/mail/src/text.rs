//! Turning a raw email into plain words we can keep and show: who it is from, the subject, and the body as plain
//! text. HTML is never kept or shown: it is turned into text here, in Rust (scripts, styles and every tag removed,
//! links written out as text), and the screens draw the result as text.

use mail_parser::{MessageParser, PartType};
use serde::{Deserialize, Serialize};

/// The most body text kept for one email (the rest is cut, and the email is marked as cut).
pub const BODY_MAX: usize = 60_000;
/// The snippet shown in lists.
pub const SNIPPET_MAX: usize = 180;

/// One email as Campaign HQ keeps it (sealed with the person's own key before it is stored).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Parsed {
    pub from_name: String,
    pub from_addr: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub snippet: String,
    pub body: String,
    pub message_id: String,
    /// The first message of the conversation, from References / In-Reply-To (or this one's own id).
    pub root_id: String,
    /// Unix seconds from the Date header (0 when missing).
    pub date: i64,
    pub truncated: bool,
    pub attachments: usize,
    /// Written and sent from Campaign HQ by the mailbox's owner.
    #[serde(default)]
    pub sent: bool,
    /// Where the sender asked for replies (Reply-To), when that is not the From address.
    #[serde(default)]
    pub reply_to: Vec<String>,
    /// Every To and Cc address (the `to` and `cc` texts are cut for showing), for Reply all.
    #[serde(default)]
    pub to_addrs: Vec<String>,
    #[serde(default)]
    pub cc_addrs: Vec<String>,
    /// The message ids this one answers, oldest first (References).
    #[serde(default)]
    pub refs: Vec<String>,
    /// What is attached. The files themselves are never kept: they are read from the mailbox when asked for.
    #[serde(default)]
    pub files: Vec<File>,
    /// Only the start of a big email was read, so `files` may be missing some.
    #[serde(default)]
    pub cut: bool,
}

/// One attachment, described.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct File {
    /// Which one it is in the email, counted from 0.
    pub index: usize,
    pub name: String,
    pub mime: String,
    pub size: usize,
    /// A little picture that belongs to the email's design (a logo in a signature), not worth listing.
    #[serde(default)]
    pub small: bool,
}

impl Parsed {
    /// Whether `files` is the whole list (an email kept before the list was, or a big one, has to be read again).
    pub fn files_known(&self) -> bool {
        !self.cut && self.files.len() == self.attachments
    }

    pub fn shown_files(&self) -> Vec<&File> {
        self.files.iter().filter(|f| !f.small).collect()
    }
}

/// The most attachments listed for one email.
pub const FILES_MAX: usize = 100;

fn file(index: usize, p: &mail_parser::MessagePart) -> File {
    use mail_parser::MimeHeaders;
    let mime = match p.content_type() {
        Some(c) => format!("{}/{}", c.ctype(), c.subtype().unwrap_or("octet-stream")).to_ascii_lowercase(),
        None if p.is_message() => "message/rfc822".into(),
        None => "application/octet-stream".into(),
    };
    let mime: String = mime.chars().filter(|c| c.is_ascii_graphic()).take(100).collect();
    let given = clean_line(p.attachment_name().unwrap_or(""));
    let name = if !given.is_empty() {
        hq_core::files::clean_name(&given)
    } else if p.is_message() {
        "Forwarded email.eml".into()
    } else if let Some(kind) = mime.strip_prefix("image/") {
        format!("Picture.{}", if kind == "jpeg" { "jpg" } else { kind }.chars().filter(char::is_ascii_alphanumeric).take(8).collect::<String>())
    } else if mime == "text/calendar" {
        "Invitation.ics".into()
    } else {
        "Attachment".into()
    };
    let asked = p.content_disposition().is_some_and(|d| d.is_attachment());
    let size = p.contents().len();
    File { index, name, small: !asked && p.content_id().is_some() && mime.starts_with("image/") && size < 40_000, mime, size }
}

/// The bytes of one attachment out of a whole email.
pub fn attachment(raw: &[u8], index: usize) -> Option<(File, Vec<u8>)> {
    let m = MessageParser::default().parse(raw)?;
    let p = m.attachment(u32::try_from(index).ok()?)?;
    Some((file(index, p), p.contents().to_vec()))
}

/// The most addresses kept from one header, and the most message ids kept from References.
const ADDRS_MAX: usize = 200;
const REFS_MAX: usize = 20;

/// Reads a raw RFC 5322 message. Never fails: a message that cannot be read becomes "(This email could not be read)".
pub fn parse(raw: &[u8]) -> Parsed {
    let Some(m) = MessageParser::default().parse(raw) else {
        return Parsed { subject: "(No subject)".into(), body: "(This email could not be read.)".into(), ..Default::default() };
    };
    let (from_name, from_addr) = m
        .from()
        .and_then(|a| a.first())
        .map(|a| (clean_line(a.name().unwrap_or("")), clean_line(a.address().unwrap_or(""))))
        .unwrap_or_default();
    let list = |a: Option<&mail_parser::Address>| -> String {
        a.map(|a| {
            a.iter()
                .map(|x| match (x.name(), x.address()) {
                    (Some(n), Some(e)) if !n.trim().is_empty() => format!("{} <{}>", clean_line(n), clean_line(e)),
                    (_, Some(e)) => clean_line(e),
                    (Some(n), None) => clean_line(n),
                    _ => String::new(),
                })
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
    };
    let addrs = |a: Option<&mail_parser::Address>| -> Vec<String> {
        a.map(|a| a.iter().filter_map(|x| x.address()).map(clean_line).filter(|s| !s.is_empty()).take(ADDRS_MAX).collect()).unwrap_or_default()
    };
    let (reply_to, to_addrs, cc_addrs) = (addrs(m.reply_to()), addrs(m.to()), addrs(m.cc()));
    let to = cap(&list(m.to()), 500);
    let cc = cap(&list(m.cc()), 500);
    let subject = {
        let s = clean_line(m.subject().unwrap_or(""));
        if s.is_empty() { "(No subject)".to_string() } else { cap(&s, 300) }
    };
    let message_id = clean_line(m.message_id().unwrap_or(""));
    let mut refs: Vec<String> = [m.references(), m.in_reply_to()]
        .into_iter()
        .find_map(|v| v.as_text_list().map(|l| l.iter().map(|s| clean_line(s)).filter(|s| !s.is_empty()).collect::<Vec<_>>()))
        .unwrap_or_default();
    if refs.len() > REFS_MAX {
        // The first one names the conversation; the rest are the newest.
        refs.drain(1..refs.len() - REFS_MAX + 1);
    }
    // The oldest one names the conversation, so a whole back-and-forth stays together.
    let root_id = refs.first().cloned().unwrap_or_else(|| message_id.clone());
    let date = m.date().map(|d| d.to_timestamp()).unwrap_or(0);

    // Prefer the plain-text part; if there is only HTML, turn it into text ourselves.
    let mut body = String::new();
    if let Some(p) = m.text_part(0) {
        match &p.body {
            PartType::Text(t) => body = t.to_string(),
            PartType::Html(h) => body = html_to_text(h),
            _ => {}
        }
    }
    if body.trim().is_empty() {
        if let Some(p) = m.html_part(0) {
            match &p.body {
                PartType::Html(h) => body = html_to_text(h),
                PartType::Text(t) => body = t.to_string(),
                _ => {}
            }
        }
    }
    // A "plain" part that is really HTML (it happens) is stripped too.
    if looks_like_html(&body) {
        body = html_to_text(&body);
    }
    let body = tidy(&body);
    let truncated = body.chars().count() > BODY_MAX;
    let body = if truncated { cap(&body, BODY_MAX) } else { body };
    let snippet = snippet_of(&body);
    Parsed {
        from_name,
        from_addr,
        to,
        cc,
        subject,
        snippet,
        body,
        message_id,
        root_id,
        date,
        truncated,
        attachments: m.attachment_count().min(FILES_MAX),
        sent: false,
        reply_to,
        to_addrs,
        cc_addrs,
        refs,
        files: (0..m.attachment_count().min(FILES_MAX)).filter_map(|i| m.attachment(i as u32).map(|p| file(i, p))).collect(),
        cut: false,
    }
}

fn looks_like_html(s: &str) -> bool {
    let l = s.get(..s.len().min(2000)).unwrap_or(s).to_ascii_lowercase();
    l.contains("<html") || l.contains("<body") || l.contains("<div") || l.contains("<p>") || l.contains("<br") || l.contains("<table")
}

/// The first words of the body on one line.
pub fn snippet_of(body: &str) -> String {
    let one: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let one = one.trim_start_matches(['>', ' ']).to_string();
    if one.chars().count() > SNIPPET_MAX {
        let cut: String = one.chars().take(SNIPPET_MAX).collect();
        let cut = match cut.rfind(' ') {
            Some(i) if i > SNIPPET_MAX / 2 => cut[..i].to_string(),
            _ => cut,
        };
        format!("{cut}...")
    } else {
        one
    }
}

fn cap(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// One line of header text: no control characters, no line breaks, spaces collapsed.
pub fn clean_line(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| !is_invisible(*c))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_invisible(c: char) -> bool {
    // Bidirectional overrides and zero-width marks can disguise text; they are dropped.
    matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}' | '\u{00ad}')
}

/// Body text: line breaks kept, other control characters removed, trailing spaces trimmed, at most one blank line
/// in a row.
pub fn tidy(s: &str) -> String {
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(s.len());
    let mut blank = 0;
    for line in s.split('\n') {
        let line: String = line
            .chars()
            .map(|c| if c == '\t' { ' ' } else { c })
            .filter(|c| !c.is_control() && !is_invisible(*c))
            .collect();
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 || out.is_empty() {
                continue;
            }
            out.push('\n');
        } else {
            blank = 0;
            out.push_str(line);
            out.push('\n');
        }
    }
    out.trim_end().to_string()
}

/// HTML to plain text, written for email: everything inside `<script>`, `<style>`, `<head>`, `<title>`,
/// `<template>`, `<noscript>`, `<svg>` and comments is dropped, every tag is removed, block tags become line breaks,
/// links are written as "words (address)" when the address is a web or mail address and differs from the words, and
/// character references are decoded. The result contains no markup at all.
pub fn html_to_text(html: &str) -> String {
    let b = html.as_bytes();
    let mut out = String::with_capacity(html.len() / 2);
    let mut i = 0;
    let mut href_stack: Vec<Option<(String, usize)>> = Vec::new();
    while i < b.len() {
        if b[i] == b'<' {
            // Comments.
            if html[i..].starts_with("<!--") {
                match html[i + 4..].find("-->") {
                    Some(j) => i = i + 4 + j + 3,
                    None => break,
                }
                continue;
            }
            // Find the end of the tag, minding quotes.
            let start = i;
            let mut j = i + 1;
            let mut quote: Option<u8> = None;
            while j < b.len() {
                let c = b[j];
                match quote {
                    Some(q) if c == q => quote = None,
                    Some(_) => {}
                    None if c == b'"' || c == b'\'' => quote = Some(c),
                    None if c == b'>' => break,
                    None => {}
                }
                j += 1;
            }
            let tag = &html[i + 1..j.min(b.len())];
            i = (j + 1).min(b.len());
            let closing = tag.starts_with('/');
            let name: String = tag
                .trim_start_matches('/')
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase();
            if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
                // "<" that is not a tag (e.g. "a < b"), keep it as text.
                if !tag.starts_with('!') && !tag.starts_with('?') {
                    out.push('<');
                    i = start + 1; // re-read what follows as text
                }
                continue;
            }
            if !closing && matches!(name.as_str(), "script" | "style" | "head" | "title" | "template" | "noscript" | "svg" | "object" | "iframe") {
                // Skip to the matching close tag (case-insensitive).
                let lower = html[i..].to_ascii_lowercase();
                let close = format!("</{name}");
                match lower.find(&close) {
                    Some(k) => {
                        let after = i + k;
                        i = match html[after..].find('>') {
                            Some(e) => after + e + 1,
                            None => b.len(),
                        };
                    }
                    None => i = b.len(),
                }
                continue;
            }
            match name.as_str() {
                "br" => out.push('\n'),
                "p" | "div" | "tr" | "table" | "section" | "article" | "header" | "footer" | "blockquote" | "ul" | "ol" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "hr" | "pre" | "center" => {
                    out.push('\n');
                }
                "li" if !closing => out.push_str("\n- "),
                "td" | "th" if !closing => out.push(' '),
                "img" if !closing => {
                    if let Some(alt) = attr(tag, "alt").map(|a| decode_entities(&a)).filter(|a| !a.trim().is_empty()) {
                        out.push_str(&format!("[{}]", clean_line(&alt)));
                    }
                }
                "a" => {
                    if closing {
                        if let Some(Some((href, start))) = href_stack.pop() {
                            let words = out[start..].trim().to_string();
                            let shown = href.trim_start_matches("mailto:");
                            if !words.is_empty() && !words.contains(shown) && !shown.contains(&words) {
                                out.push_str(&format!(" ({shown})"));
                            } else if words.is_empty() {
                                out.push_str(shown);
                            }
                        }
                    } else {
                        let href = attr(tag, "href").map(|h| decode_entities(&h)).map(|h| h.trim().to_string());
                        let ok = href.filter(|h| {
                            let l = h.to_ascii_lowercase();
                            (l.starts_with("http://") || l.starts_with("https://") || l.starts_with("mailto:")) && h.len() < 2000
                        });
                        href_stack.push(ok.map(|h| (clean_line(&h), out.len())));
                    }
                }
                _ => {}
            }
            continue;
        }
        // Text up to the next tag.
        let next = html[i..].find('<').map(|k| i + k).unwrap_or(b.len());
        out.push_str(&decode_entities(&html[i..next]).replace(['\n', '\r', '\t'], " "));
        i = next;
    }
    // Collapse runs of spaces inside lines.
    let lines: Vec<String> = out.split('\n').map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).collect();
    tidy(&lines.join("\n"))
}

/// The value of one attribute in a tag's text (`a href="x"`), or None.
fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(k) = lower[from..].find(name) {
        let at = from + k;
        let before_ok = at == 0 || lower.as_bytes()[at - 1].is_ascii_whitespace();
        let rest = &tag[at + name.len()..];
        let rest_trim = rest.trim_start();
        if before_ok && rest_trim.starts_with('=') {
            let v = rest_trim[1..].trim_start();
            return Some(match v.chars().next() {
                Some(q @ ('"' | '\'')) => v[1..].split(q).next().unwrap_or("").to_string(),
                _ => v.split(|c: char| c.is_whitespace() || c == '>').next().unwrap_or("").to_string(),
            });
        }
        from = at + name.len();
    }
    None
}

/// `&amp;`, `&lt;`, `&#39;`, `&#x27;`, `&nbsp;` and the other common names.
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(k) = rest.find('&') {
        out.push_str(&rest[..k]);
        let tail = &rest[k..];
        let end = tail[1..].find(|c: char| c == ';' || c == '&' || c.is_whitespace()).map(|e| e + 1);
        match end {
            Some(e) if tail.as_bytes().get(e) == Some(&b';') && e <= 12 => {
                let name = &tail[1..e];
                let ch: Option<String> = if let Some(num) = name.strip_prefix('#') {
                    let n = if let Some(h) = num.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16).ok() } else { num.parse().ok() };
                    n.and_then(char::from_u32).filter(|c| !c.is_control() || *c == '\n').map(|c| c.to_string())
                } else {
                    named(name).map(str::to_string)
                };
                match ch {
                    Some(c) => {
                        out.push_str(&c);
                        rest = &tail[e + 1..];
                    }
                    None => {
                        out.push('&');
                        rest = &tail[1..];
                    }
                }
            }
            _ => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn named(n: &str) -> Option<&'static str> {
    Some(match n {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" | "ensp" | "emsp" | "thinsp" => " ",
        "mdash" | "ndash" => "-",
        "hellip" => "...",
        "rsquo" | "lsquo" => "'",
        "ldquo" | "rdquo" => "\"",
        "copy" => "(c)",
        "reg" => "(R)",
        "trade" => "(TM)",
        "bull" | "middot" => "-",
        "zwnj" | "zwj" | "shy" => "",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_styles_and_tags_never_pass_through() {
        let html = r#"<html><head><title>T</title><style>p{color:red}</style><script>alert('x')</script></head>
            <body><p>Hello <b>Jacque</b>,</p><SCRIPT type="text/javascript">steal()</SCRIPT>
            <div onclick="evil()">Lunch at <a href="https://example.org/menu">the diner</a>?</div>
            <img src="x" onerror="alert(1)" alt="logo"><iframe src="https://evil"></iframe>
            <!-- <script>hidden()</script> -->Thanks &amp; see you&nbsp;soon &lt;3 &#39;ok&#x27;</body></html>"#;
        let t = html_to_text(html);
        assert!(!t.contains('<') || t.contains("<3"), "{t}");
        for bad in ["alert", "steal", "evil", "script", "SCRIPT", "onclick", "onerror", "color:red", "hidden", "iframe"] {
            assert!(!t.contains(bad), "{bad} in {t}");
        }
        assert!(t.contains("Hello Jacque,"), "{t}");
        assert!(t.contains("Lunch at the diner (https://example.org/menu)?"), "{t}");
        assert!(t.contains("[logo]"), "{t}");
        assert!(t.contains("Thanks & see you soon <3 'ok'"), "{t}");
    }

    #[test]
    fn javascript_links_are_not_written_out() {
        let t = html_to_text(r#"<a href="javascript:alert(1)">Click</a> <a href="mailto:a@b.org">a@b.org</a>"#);
        assert_eq!(t, "Click a@b.org");
    }

    #[test]
    fn a_plain_email_is_read_with_its_thread_root() {
        let raw = "From: Sam Ortiz <sam@example.org>\r\nTo: Jacque <j@example.org>\r\nSubject: Re: Parade\r\n\
            Message-ID: <b@x>\r\nReferences: <a@x>\r\nDate: Mon, 21 Dec 2026 09:30:00 -0500\r\n\r\nSee you\r\nthere.\u{202e}\r\n";
        let p = parse(raw.as_bytes());
        assert_eq!(p.from_name, "Sam Ortiz");
        assert_eq!(p.from_addr, "sam@example.org");
        assert_eq!(p.subject, "Re: Parade");
        assert_eq!(p.root_id, "a@x");
        assert_eq!(p.body, "See you\nthere.");
        assert!(p.date > 0);
    }

    #[test]
    fn an_html_only_email_becomes_text() {
        let raw = "From: a@example.org\r\nSubject: Hi\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hi <script>x()</script>there</p>";
        let p = parse(raw.as_bytes());
        assert_eq!(p.body, "Hi there");
        assert!(!p.body.contains("x()"));
    }

    #[test]
    fn long_bodies_are_cut_and_marked() {
        let raw = format!("From: a@example.org\r\nSubject: Long\r\n\r\n{}", "word ".repeat(20_000));
        let p = parse(raw.as_bytes());
        assert!(p.truncated);
        assert!(p.body.chars().count() <= BODY_MAX);
        assert!(p.snippet.ends_with("..."));
    }
}
