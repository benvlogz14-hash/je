//! Slack's text format (mrkdwn) turned into small pieces the screens draw as plain text nodes, and the reverse for
//! what a person writes in Campaign HQ. Nothing here ever makes HTML: a `<script>` in a message stays five words.

use std::collections::HashMap;

use hq_core::prelude::*;

/// The most of one message that is read. Slack allows about 40,000; chat bubbles do not need that.
pub const MAX_TEXT: usize = 8000;

/// One piece of a message.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Part {
    /// text | link | mention | channel | code | pre
    pub k: &'static str,
    pub t: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub b: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub i: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub s: bool,
}

/// Names to show for `<@U..>` and `<#C..>`.
#[derive(Clone, Debug, Default)]
pub struct Names {
    pub users: HashMap<String, String>,
    pub channels: HashMap<String, String>,
}

#[derive(Clone)]
enum Atom {
    Ch(char),
    Entity(Part),
}

/// Slack sends `&`, `<` and `>` as entities.
pub fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// What a person typed, made safe to send: `<!channel>` and friends stay ordinary words.
pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

const EMOJI: &[(&str, &str)] = &[
    ("+1", "👍"), ("thumbsup", "👍"), ("-1", "👎"), ("thumbsdown", "👎"), ("heart", "❤️"), ("tada", "🎉"), ("joy", "😂"),
    ("smile", "😄"), ("smiley", "😃"), ("grinning", "😀"), ("slightly_smiling_face", "🙂"), ("blush", "😊"), ("wink", "😉"),
    ("laughing", "😆"), ("sweat_smile", "😅"), ("thinking_face", "🤔"), ("cry", "😢"), ("sob", "😭"), ("open_mouth", "😮"),
    ("eyes", "👀"), ("fire", "🔥"), ("100", "💯"), ("clap", "👏"), ("raised_hands", "🙌"), ("pray", "🙏"), ("muscle", "💪"),
    ("wave", "👋"), ("ok_hand", "👌"), ("point_up", "☝️"), ("point_down", "👇"), ("point_right", "👉"), ("v", "✌️"),
    ("white_check_mark", "✅"), ("heavy_check_mark", "✔️"), ("x", "❌"), ("warning", "⚠️"), ("exclamation", "❗"),
    ("question", "❓"), ("rocket", "🚀"), ("star", "⭐"), ("sparkles", "✨"), ("zap", "⚡"), ("bulb", "💡"), ("bell", "🔔"),
    ("calendar", "📅"), ("date", "📅"), ("memo", "📝"), ("pushpin", "📌"), ("phone", "📞"), ("telephone_receiver", "📞"),
    ("email", "✉️"), ("envelope", "✉️"), ("mega", "📣"), ("loudspeaker", "📢"), ("moneybag", "💰"), ("dollar", "💵"),
    ("coffee", "☕"), ("pizza", "🍕"), ("sunny", "☀️"), ("rain_cloud", "🌧️"), ("car", "🚗"), ("house", "🏠"),
    ("us", "🇺🇸"), ("ballot_box_with_ballot", "🗳️"), ("camera", "📷"), ("movie_camera", "🎥"), ("microphone", "🎤"),
];

/// The picture for a shortcode name (`+1`, `tada`), skin tones ignored.
pub fn emoji(name: &str) -> Option<&'static str> {
    let base = name.split("::").next().unwrap_or(name);
    EMOJI.iter().find(|(n, _)| *n == base).map(|(_, e)| *e)
}

fn shortcodes(s: &str) -> String {
    if !s.contains(':') {
        return s.to_string();
    }
    let mut out = String::new();
    let mut rest = s;
    while let Some(a) = rest.find(':') {
        let after = &rest[a + 1..];
        let hit = after.find(':').filter(|b| *b > 0 && *b <= 40).and_then(|b| emoji(&after[..b]).map(|e| (b, e)));
        match hit {
            Some((b, e)) => {
                out.push_str(&rest[..a]);
                out.push_str(e);
                rest = &after[b + 1..];
            }
            None => {
                out.push_str(&rest[..a + 1]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn safe_link(url: &str) -> Option<String> {
    let l = url.to_ascii_lowercase();
    let ok = l.starts_with("https://") || l.starts_with("http://") || l.starts_with("mailto:");
    (ok && url.len() <= 2000 && !url.chars().any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '<')).then(|| url.to_string())
}

fn part(k: &'static str, t: impl Into<String>) -> Part {
    Part { k, t: t.into(), ..Default::default() }
}

/// What stands between `<` and `>`.
fn entity(inner: &str, names: &Names) -> Part {
    let (head, label) = match inner.split_once('|') {
        Some((h, l)) => (h, Some(unescape(l))),
        None => (inner, None),
    };
    if let Some(id) = head.strip_prefix('@') {
        let name = names.users.get(id).cloned().or(label).unwrap_or_else(|| "someone".into());
        return part("mention", format!("@{}", name.trim_start_matches('@')));
    }
    if let Some(id) = head.strip_prefix('#') {
        let name = label.filter(|l| !l.is_empty()).or_else(|| names.channels.get(id).cloned()).unwrap_or_else(|| "a channel".into());
        return part("channel", format!("#{name}"));
    }
    if let Some(cmd) = head.strip_prefix('!') {
        return match cmd {
            "here" | "channel" | "everyone" => part("mention", format!("@{cmd}")),
            _ => {
                let word = label.unwrap_or_else(|| "a group".into());
                part(if cmd.starts_with("subteam") { "mention" } else { "text" }, word)
            }
        };
    }
    let url = unescape(head);
    let shown = label.filter(|l| !l.is_empty()).unwrap_or_else(|| url.trim_start_matches("mailto:").to_string());
    match safe_link(&url) {
        Some(href) => Part { href: Some(href), ..part("link", shown) },
        None => part("text", shown),
    }
}

fn atoms(s: &str, names: &Names) -> Vec<Atom> {
    let mut out = Vec::new();
    let mut rest = s;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix('<') {
            if let Some(end) = after.find(['>', '<', '\n']) {
                if after[end..].starts_with('>') && end > 0 {
                    out.push(Atom::Entity(entity(&after[..end], names)));
                    rest = &after[end + 1..];
                    continue;
                }
            }
        }
        let c = rest.chars().next().expect("not empty");
        out.push(Atom::Ch(c));
        rest = &rest[c.len_utf8()..];
    }
    out
}

fn boundary(a: Option<&Atom>) -> bool {
    match a {
        None | Some(Atom::Entity(_)) => true,
        Some(Atom::Ch(c)) => !c.is_alphanumeric(),
    }
}

fn space(a: Option<&Atom>) -> bool {
    matches!(a, Some(Atom::Ch(c)) if c.is_whitespace())
}

fn styled(list: &[Atom], style: (bool, bool, bool), depth: u8, out: &mut Vec<Part>) {
    let mut plain = String::new();
    let flush = |plain: &mut String, out: &mut Vec<Part>| {
        if !plain.is_empty() {
            out.push(Part { b: style.0, i: style.1, s: style.2, ..part("text", shortcodes(&unescape(plain))) });
            plain.clear();
        }
    };
    // Where each mark next closes, found once so a wall of asterisks stays quick.
    let mut i = 0;
    let mut closers: HashMap<char, Vec<usize>> = HashMap::new();
    for (k, a) in list.iter().enumerate().skip(1) {
        if let Atom::Ch(c @ ('*' | '_' | '~')) = a {
            if !space(list.get(k - 1)) && boundary(list.get(k + 1)) {
                closers.entry(*c).or_default().push(k);
            }
        }
    }
    while i < list.len() {
        match &list[i] {
            Atom::Entity(p) => {
                flush(&mut plain, out);
                let mut p = p.clone();
                (p.b, p.i, p.s) = style;
                out.push(p);
                i += 1;
            }
            Atom::Ch(c) => {
                if depth < 3 && matches!(c, '*' | '_' | '~') && boundary(i.checked_sub(1).and_then(|j| list.get(j))) && !space(list.get(i + 1)) {
                    let close = closers.get(c).and_then(|v| v.get(v.partition_point(|k| *k <= i + 1))).copied();
                    let same_line = close.is_some_and(|k| !list[i..k].iter().any(|a| matches!(a, Atom::Ch('\n'))));
                    if let (Some(k), true) = (close, same_line) {
                        flush(&mut plain, out);
                        let next = (style.0 || *c == '*', style.1 || *c == '_', style.2 || *c == '~');
                        styled(&list[i + 1..k], next, depth + 1, out);
                        i = k + 1;
                        continue;
                    }
                }
                plain.push(*c);
                i += 1;
            }
        }
    }
    flush(&mut plain, out);
}

/// A Slack message as pieces to draw.
pub fn parse(text: &str, names: &Names) -> Vec<Part> {
    let text: String = text.chars().take(MAX_TEXT).collect();
    let mut out = Vec::new();
    for (n, block) in text.split("```").enumerate() {
        if n % 2 == 1 {
            out.push(part("pre", unescape(block.trim_matches('\n'))));
            continue;
        }
        // Inline `code` next: nothing inside it is read as a mark.
        let pieces: Vec<&str> = block.split('`').collect();
        let mut plain = String::new();
        let mut j = 0;
        while j < pieces.len() {
            if j % 2 == 1 && j + 1 < pieces.len() && !pieces[j].is_empty() && !pieces[j].contains('\n') {
                styled(&atoms(&plain, names), (false, false, false), 0, &mut out);
                plain.clear();
                out.push(part("code", unescape(pieces[j])));
            } else {
                // Not code after all: the marks go back as written.
                if j % 2 == 1 {
                    plain.push('`');
                }
                plain.push_str(pieces[j]);
                if j % 2 == 1 && j + 1 < pieces.len() {
                    plain.push('`');
                }
            }
            j += 1;
        }
        styled(&atoms(&plain, names), (false, false, false), 0, &mut out);
    }
    out.retain(|p| !p.t.is_empty());
    out
}

/// The same message as one line of plain words (previews, quotes, the bell).
pub fn plain(text: &str, names: &Names) -> String {
    parse(text, names).iter().map(|p| p.t.as_str()).collect()
}

/// The Slack user ids written as `<@U..>`.
pub fn mentioned(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for piece in text.split("<@").skip(1) {
        let id: String = piece.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        let closed = piece[id.len()..].starts_with(['>', '|']);
        if closed && !id.is_empty() && !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// `@Name` in an already escaped message becomes a real Slack mention for the people we can match.
/// `people` is (name as written after the @, Slack id); longer names are tried first.
pub fn link_mentions(escaped: &str, people: &[(String, String)]) -> String {
    let mut list: Vec<&(String, String)> = people.iter().filter(|p| !p.0.is_empty()).collect();
    list.sort_by_key(|p| std::cmp::Reverse(p.0.len()));
    let mut out = String::new();
    let mut rest = escaped;
    while let Some(at) = rest.find('@') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let starts = out.chars().last().is_none_or(|c| !c.is_alphanumeric());
        let hit = list.iter().find(|(name, _)| {
            starts && after.len() >= name.len() && after.is_char_boundary(name.len()) && after[..name.len()].eq_ignore_ascii_case(name)
                && after[name.len()..].chars().next().is_none_or(|c| !c.is_alphanumeric())
        });
        match hit {
            Some((name, id)) => {
                out.push_str(&format!("<@{id}>"));
                rest = &after[name.len()..];
            }
            None => {
                out.push('@');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names() -> Names {
        let mut n = Names::default();
        n.users.insert("U1".into(), "Sam Sample".into());
        n.channels.insert("C1".into(), "press".into());
        n
    }

    fn words(s: &str) -> String {
        plain(s, &names())
    }

    #[test]
    fn slack_marks_become_words() {
        assert_eq!(words("Hi <@U1>, see <#C1> &amp; <https://example.org/a?b=1&amp;c=2|the page> :tada:"), "Hi @Sam Sample, see #press & the page 🎉");
        assert_eq!(words("<!channel> <!here|here> <@U9> <#C9>"), "@channel @here @someone #a channel");
        let p = parse("*bold* and _it_ and ~gone~ and `a*b` and a_b_c 2*3*4", &names());
        assert!(p.iter().any(|x| x.t == "bold" && x.b));
        assert!(p.iter().any(|x| x.t == "it" && x.i));
        assert!(p.iter().any(|x| x.t == "gone" && x.s));
        assert!(p.iter().any(|x| x.k == "code" && x.t == "a*b"));
        assert!(p.iter().any(|x| x.t.contains("a_b_c 2*3*4") && !x.b && !x.i));
        let p = parse("```\n*not bold* <@U1>\n```", &names());
        assert_eq!(p, vec![part("pre", "*not bold* <@U1>")]);
    }

    #[test]
    fn hostile_text_stays_text() {
        let p = parse("&lt;script&gt;alert(1)&lt;/script&gt; <javascript:alert(1)|press me> <data:text/html,x> <https://a.example/\"onx=1|y>", &names());
        assert!(p.iter().all(|x| x.href.is_none()), "{p:?}");
        assert!(words("&lt;img src=x onerror=1&gt;").starts_with("<img"));
        // Unclosed and nonsense marks are left alone and never loop.
        for s in ["<", "<<<>>>", "<@", "*", "**", "``", "`", "```", ":::::", "<|>", "< a >", "&amp;lt;"] {
            let _ = parse(s, &names());
        }
        assert_eq!(words("&amp;lt;"), "&lt;");
        let wall = "*a ".repeat(20_000);
        let started = std::time::Instant::now();
        let _ = parse(&wall, &names());
        assert!(started.elapsed().as_secs() < 5);
    }

    #[test]
    fn what_a_person_types_cannot_ping_everyone() {
        let out = link_mentions(&escape("<!channel> hi @Sam Sample & @nobody a@Sam"), &[("Sam".into(), "U2".into()), ("Sam Sample".into(), "U1".into())]);
        assert_eq!(out, "&lt;!channel&gt; hi <@U1> &amp; @nobody a@Sam");
        assert_eq!(mentioned("<@U1> <@U2|x> <@U1> <@bad"), vec!["U1", "U2"]);
    }
}
