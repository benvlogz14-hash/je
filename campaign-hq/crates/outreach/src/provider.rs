//! The two services that carry messages: Twilio (texts and picture texts) and SendGrid (email). Written from their
//! public documentation, tried only against the stand-in.

use base64::Engine;
use hq_connections::standin::base;
use hq_core::prelude::*;

#[derive(Debug)]
pub enum Fail {
    /// The keys, the sender or the account: every other message would fail the same way, so the send pauses.
    Setup(String),
    /// This one person: a wrong number, a blocked one.
    One(String),
    /// They told Twilio stop before (its own list).
    Stopped,
    /// Nobody knows whether it went: never tried again by itself.
    Unknown(String),
}

impl Fail {
    pub fn text(&self) -> String {
        match self {
            Fail::Setup(s) | Fail::One(s) | Fail::Unknown(s) => s.clone(),
            Fail::Stopped => "They asked for no more texts.".into(),
        }
    }
}

/// The number the way Twilio writes it (+13035550100), however it was typed. A Messaging Service stays as it is.
fn sender(s: &str) -> String {
    let s = s.trim();
    if s.starts_with("MG") {
        return s.to_string();
    }
    let d: String = s.chars().filter(char::is_ascii_digit).collect();
    match d.len() {
        10 => format!("+1{d}"),
        0 => String::new(),
        _ => format!("+{d}"),
    }
}

pub struct Texter {
    pub(crate) sid: String,
    pub(crate) token: String,
    pub(crate) sender: String,
}

async fn plain(state: &AppState, id: &str, field: &str) -> Result<String> {
    let m: Option<Value> = state.settings.get(&format!("connections.{id}")).await?;
    Ok(m.and_then(|m| m["plain"][field].as_str().map(|s| s.trim().to_string())).unwrap_or_default())
}

async fn secret(state: &AppState, id: &str, field: &str) -> Result<String> {
    Ok(state.secrets.get(&format!("connections.{id}.{field}")).await?.unwrap_or_default().trim().to_string())
}

/// While the app shows made-up people nothing may reach the outside.
pub async fn practice(state: &AppState) -> Result<bool> {
    state.settings.get_or("campaign.sample_data", false).await
}

pub(crate) fn client() -> reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        let b = reqwest::Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none());
        // Tests share this client between runtimes: a connection kept from one that has ended fails the next message.
        let b = if hq_connections::standin::active() { b.pool_max_idle_per_host(0) } else { b };
        b.build().unwrap_or_default()
    })
    .clone()
}

impl Texter {
    pub async fn load(state: &AppState) -> Result<Option<Texter>> {
        let t = Texter { sid: secret(state, "twilio", "account_sid").await?, token: secret(state, "twilio", "auth_token").await?, sender: sender(&plain(state, "twilio", "sender").await?) };
        Ok((!t.sid.is_empty() && !t.token.is_empty() && !t.sender.is_empty()).then_some(t))
    }

    /// The account's id and key, with or without a sending number.
    pub async fn keys(state: &AppState) -> Result<Option<(String, String)>> {
        let (a, b) = (secret(state, "twilio", "account_sid").await?, secret(state, "twilio", "auth_token").await?);
        Ok((!a.is_empty() && !b.is_empty()).then_some((a, b)))
    }

    pub async fn token(state: &AppState) -> Result<String> {
        secret(state, "twilio", "auth_token").await
    }

    /// Returns Twilio's id for the message.
    pub async fn send(&self, state: &AppState, to: &str, body: &str, image: Option<&str>) -> std::result::Result<String, Fail> {
        let mut form = vec![("To", to.to_string()), ("Body", body.to_string())];
        form.push((if self.sender.starts_with("MG") { "MessagingServiceSid" } else { "From" }, self.sender.clone()));
        if let Some(i) = image {
            form.push(("MediaUrl", i.to_string()));
        }
        if state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://")) {
            form.push(("StatusCallback", state.cfg.url("/hooks/twilio/status")));
        }
        let url = format!("{}/2010-04-01/Accounts/{}/Messages.json", base("TWILIO_API", "https://api.twilio.com"), urlencoding::encode(&self.sid));
        let body = form.iter().map(|(k, v)| format!("{k}={}", urlencoding::encode(v))).collect::<Vec<_>>().join("&");
        let res = client()
            .post(url)
            .basic_auth(&self.sid, Some(&self.token))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await
            .map_err(|e| if e.is_connect() { Fail::Setup("Campaign HQ could not reach Twilio. Check the internet connection, then press Resume.".into()) } else { Fail::Unknown("Twilio did not answer in time, so this text may or may not have gone.".into()) })?;
        let st = res.status().as_u16();
        let v: Value = res.json().await.unwrap_or(Value::Null);
        if (200..300).contains(&st) {
            return v["sid"].as_str().map(str::to_string).ok_or_else(|| Fail::Unknown("Twilio answered without a receipt, so this text may or may not have gone.".into()));
        }
        Err(match v["code"].as_i64().unwrap_or(0) {
            21610 => Fail::Stopped,
            21211 | 21614 | 21612 | 21408 | 21217 | 21421 => Fail::One("This number can't get texts.".into()),
            _ if st == 401 || st == 403 => Fail::Setup("Twilio did not accept the campaign's keys. Check them in Settings, Connections, then press Resume.".into()),
            21606 | 21603 | 21659 | 21660 | 21701..=21712 => Fail::Setup("Twilio does not accept the campaign's sending number. Check it in Settings, Connections, then press Resume.".into()),
            _ if st == 429 => Fail::Setup("Twilio asked us to slow down. Wait a few minutes, then press Resume.".into()),
            _ if st >= 500 => Fail::Unknown("Twilio had a problem, so this text may or may not have gone.".into()),
            c => Fail::One(code_text(c).unwrap_or_else(|| format!("Twilio refused this text (code {c})."))),
        })
    }
}

/// Twilio's delivery codes, in plain words.
pub fn code_text(code: i64) -> Option<String> {
    Some(
        match code {
            30003 => "Their phone was off or out of reach.",
            30004 | 30005 => "This number can't get texts or is not in use.",
            30006 => "This is a landline, so it can't get texts.",
            30007 => "The phone company marked it as spam.",
            30034 | 30035 | 30023 => "The campaign's number is not registered for mass texting yet (10DLC).",
            30008 => "The phone company did not say why.",
            21610 => "They asked for no more texts.",
            _ => return None,
        }
        .into(),
    )
}

pub struct Mailer {
    pub(crate) key: String,
    pub from: String,
    name: String,
}

pub struct Mail<'a> {
    pub id: &'a str,
    pub to: &'a str,
    pub subject: &'a str,
    pub text: &'a str,
    pub html: &'a str,
    pub unsubscribe: &'a str,
}

impl Mailer {
    pub async fn load(state: &AppState) -> Result<Option<Mailer>> {
        let m = Mailer { key: secret(state, "sendgrid", "api_key").await?, from: plain(state, "sendgrid", "from_email").await?, name: plain(state, "sendgrid", "from_name").await? };
        Ok((!m.key.is_empty() && !m.from.is_empty()).then_some(m))
    }

    pub async fn send(&self, m: Mail<'_>) -> std::result::Result<String, Fail> {
        let body = json!({
            "personalizations": [{ "to": [{ "email": m.to }], "custom_args": { "hq_message": m.id } }],
            "from": { "email": self.from, "name": self.name },
            "subject": m.subject,
            "content": [{ "type": "text/plain", "value": m.text }, { "type": "text/html", "value": m.html }],
            "headers": { "List-Unsubscribe": format!("<{}>", m.unsubscribe), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        });
        let res = client()
            .post(format!("{}/v3/mail/send", base("SENDGRID_API", "https://api.sendgrid.com")))
            .bearer_auth(&self.key)
            .json(&body)
            .send()
            .await
            .map_err(|e| if e.is_connect() { Fail::Setup("Campaign HQ could not reach SendGrid. Check the internet connection, then press Resume.".into()) } else { Fail::Unknown("SendGrid did not answer in time, so this email may or may not have gone.".into()) })?;
        let st = res.status().as_u16();
        let id = res.headers().get("x-message-id").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        match st {
            200..=299 => Ok(id),
            401 => Err(Fail::Setup("SendGrid did not accept the key. Check it in Settings, Connections, then press Resume.".into())),
            403 => Err(Fail::Setup("SendGrid does not allow this sender yet. Verify the From address in SendGrid, then press Resume.".into())),
            429 => Err(Fail::Setup("SendGrid asked us to slow down. Wait a few minutes, then press Resume.".into())),
            400 | 413 => Err(Fail::One("SendGrid refused this email.".into())),
            _ => Err(Fail::Unknown("SendGrid had a problem, so this email may or may not have gone.".into())),
        }
    }
}

/// `X-Twilio-Signature`: base64 of HMAC-SHA1 over the address and the sorted form fields, checked in constant time.
pub fn twilio_ok(token: &str, url: &str, form: &[(String, String)], given: &str) -> bool {
    use hmac::Mac;
    let Ok(sig) = base64::engine::general_purpose::STANDARD.decode(given.trim()) else { return false };
    let Ok(mut mac) = hmac::Hmac::<sha1::Sha1>::new_from_slice(token.as_bytes()) else { return false };
    mac.update(signed(url, form).as_bytes());
    !token.is_empty() && mac.verify_slice(&sig).is_ok()
}

fn signed(url: &str, form: &[(String, String)]) -> String {
    let mut f = form.to_vec();
    f.sort();
    f.iter().fold(url.to_string(), |s, (k, v)| s + k + v)
}

/// For the tests: what Twilio would send.
pub fn twilio_sign(token: &str, url: &str, form: &[(String, String)]) -> String {
    use hmac::Mac;
    let mut mac = hmac::Hmac::<sha1::Sha1>::new_from_slice(token.as_bytes()).expect("any key length works");
    mac.update(signed(url, form).as_bytes());
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

/// How many texts one message counts as (and is paid for): 160 plain letters, or 70 with an emoji or curly quote;
/// longer ones are cut into pieces of 153 or 67.
pub fn segments(body: &str) -> usize {
    const EXTRA: &str = "^{}\\[~]|€";
    const GSM: &str = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
    let plain = body.chars().all(|c| GSM.contains(c) || EXTRA.contains(c));
    let (n, one, many) = if plain { (body.chars().map(|c| if EXTRA.contains(c) { 2 } else { 1 }).sum::<usize>(), 160, 153) } else { (body.encode_utf16().count(), 70, 67) };
    if n <= one { 1 } else { n.div_ceil(many) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_segments() {
        assert_eq!(segments("hi"), 1);
        assert_eq!(segments(&"a".repeat(160)), 1);
        assert_eq!(segments(&"a".repeat(161)), 2);
        assert_eq!(segments(&format!("{}🎉", "a".repeat(69))), 2);
    }

    #[test]
    fn twilio_documented_example() {
        // The worked example in Twilio's "Validating Signatures" page.
        let f: Vec<(String, String)> = [("CallSid", "CA1234567890ABCDE"), ("Caller", "+14158675309"), ("Digits", "1234"), ("From", "+14158675309"), ("To", "+18005551212")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        let url = "https://mycompany.com/myapp.php?foo=1&bar=2";
        assert!(twilio_ok("12345", url, &f, "RSOYDt4T1cUTdK1PDd93/VVr8B8="));
        assert!(!twilio_ok("12346", url, &f, "RSOYDt4T1cUTdK1PDd93/VVr8B8="));
    }
}

#[cfg(test)]
mod number_tests {
    #[test]
    fn a_number_is_read_however_it_is_typed() {
        for t in ["(303) 555-0100", "303.555.0100", "1 303 555 0100", " +13035550100 "] {
            assert_eq!(super::sender(t), "+13035550100");
        }
        assert_eq!(super::sender("MG0123"), "MG0123");
        assert_eq!(super::sender(""), "");
    }
}
