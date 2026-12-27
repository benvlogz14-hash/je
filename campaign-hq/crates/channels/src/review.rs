//! "Getting approved" on the Meta card: the steps to Meta's App Review, each marked done when Campaign HQ can tell
//! (and ticked by hand when it cannot), the exact addresses to paste into Meta's dashboard, and every text from
//! `docs/meta-app-review/submission.md` with this campaign's names and addresses filled in.

use hq_core::prelude::*;

use crate::hooks::SECRET_META;
use crate::store;

/// The submission texts. Each copyable text is a fenced block whose info string is `copy <id>`, labelled by the
/// bold line before it and grouped under the `## ` heading it sits in.
pub const SUBMISSION: &str = include_str!("../../../docs/meta-app-review/submission.md");

const TICKS: &str = "channels.review.ticks";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CopyText {
    pub section: String,
    pub id: String,
    pub label: String,
    pub text: String,
}

/// Reads the copyable blocks out of the submission file.
pub fn parse(md: &str) -> Vec<CopyText> {
    let mut out = Vec::new();
    let (mut section, mut label) = (String::new(), String::new());
    let mut open: Option<(String, Vec<&str>)> = None;
    for line in md.lines() {
        if let Some((id, body)) = open.as_mut() {
            if line.trim_start().starts_with("```") {
                out.push(CopyText { section: section.clone(), id: id.clone(), label: label.clone(), text: body.join("\n").trim().to_string() });
                open = None;
            } else {
                body.push(line);
            }
            continue;
        }
        let t = line.trim();
        if let Some(h) = t.strip_prefix("## ") {
            section = h.trim().to_string();
            label.clear();
        } else if let Some(id) = t.strip_prefix("```copy ") {
            open = Some((id.trim().to_string(), Vec::new()));
        } else if t.starts_with("**") && t.ends_with("**") && t.len() > 4 {
            label = t.trim_matches('*').trim().to_string();
        }
    }
    out
}

/// Replaces `{{name}}` with its value; unknown names are left as they are.
pub fn fill(text: &str, vars: &[(&str, String)]) -> String {
    let mut s = text.to_string();
    for (k, v) in vars {
        s = s.replace(&format!("{{{{{k}}}}}"), v);
    }
    s
}

struct Facts {
    https: bool,
    has_app: bool,
    verified: bool,
    last_webhook: bool,
    connected: bool,
    legal: bool,
    page: Option<String>,
    instagram: Option<String>,
}

async fn facts(state: &AppState) -> Result<(Facts, crate::legal::Legal)> {
    let app_id: Option<String> = state.settings.get("channels.meta.app_id").await?;
    let has_secret = state.secrets.has(SECRET_META).await?;
    let verified: Option<String> = state.settings.get("channels.meta.verified_at").await?;
    let last: Option<String> = state.settings.get("channels.meta.last_webhook_at").await?;
    let https = state.cfg.public_url.as_deref().map(|u| u.starts_with("https://")).unwrap_or(false);
    let chans = state.db.call(|c| store::channels(c)).await?;
    let live: Vec<_> = chans.into_iter().filter(|c| !c.is_simulator() && c.status != "disconnected").collect();
    let page = live.iter().find(|c| c.kind == "messenger").map(|c| c.name.clone());
    let instagram = live
        .iter()
        .find(|c| c.kind == "instagram")
        .map(|c| c.username.clone().filter(|u| !u.is_empty()).map(|u| format!("@{u}")).unwrap_or_else(|| c.name.clone()));
    let legal = crate::legal::load(state).await?;
    Ok((
        Facts {
            https,
            has_app: app_id.map(|a| !a.is_empty()).unwrap_or(false) && has_secret,
            verified: verified.is_some(),
            last_webhook: last.is_some(),
            connected: !live.is_empty(),
            legal: legal.filled(),
            page,
            instagram,
        },
        legal,
    ))
}

/// The steps in the order README.md walks through them. `auto` steps are decided by the app.
fn steps(f: &Facts, ticks: &Value) -> Vec<Value> {
    let tick = |k: &str| ticks.get(k).and_then(|v| v.as_str()).is_some();
    let auto = |key: &str, title: &str, detail: &str, done: bool| json!({ "key": key, "title": title, "detail": detail, "done": done, "auto": true });
    let manual = |key: &str, title: &str, detail: &str| json!({ "key": key, "title": title, "detail": detail, "done": tick(key), "auto": false, "ticked_at": ticks.get(key) });
    vec![
        auto("legal", "Fill in the legal pages", "Add a contact email and mailing address below. Your privacy policy, terms and data deletion pages use them.", f.legal),
        auto("https", "Give Campaign HQ a public https address", "Meta can only reach Campaign HQ at a public address that starts with https. The guide explains how.", f.https),
        auto("app", "Create the Meta app and save its ID and secret", "In Meta: Create app, then copy the App ID and App secret into the app details above.", f.has_app),
        manual("settings", "Fill in App settings, Basic", "Display name, icon (1024 by 1024), privacy policy, terms, data deletion callback, category and contact email. The addresses are below."),
        auto("webhook", "Meta checked your webhook", "Paste the callback URL and verify token into Meta's webhook settings and press Verify and save.", f.verified),
        auto("connect", "Connect your Page and Instagram account", "Press Connect a Facebook Page and its Instagram above and tick the Page and Instagram account.", f.connected),
        auto("message", "A message arrived from Meta", "Send your Page a message from a teammate's account. It shows here once Meta delivers it.", f.last_webhook),
        manual("automation", "Turn on a comment automation for the reviewer", "Automations, Growth tools, New growth tool, Comment to message, with the word VOLUNTEER. The reviewer instructions use it."),
        manual("calls", "Use each permission once, then wait up to 2 days", "Meta keeps the Request button grey until each permission has one successful call. The guide lists what to press for each."),
        manual("verification", "Business verification approved", "Meta asks for it before Advanced Access. Settings, Basic, Verification in the app dashboard."),
        manual("reviewer", "Make a sign-in for the reviewer", "Settings, Team members: invite a reviewer email, accept the invite yourself and set a password to give Meta."),
        manual("screencast", "Record the screencasts", "Run the screencast script for the in-app part, then film the phone part. See screencast.md."),
        manual("submitted", "Submit for review", "App Review, Requests: paste the texts below, attach the screencasts and submit."),
        manual("live", "Approved: switch the app to Live", "Only after Meta approves. The toggle is at the top of the app dashboard."),
    ]
}

async fn view(state: &AppState) -> Result<Value> {
    let (f, legal) = facts(state).await?;
    let ticks: Value = state.settings.get(TICKS).await?.unwrap_or_else(|| json!({}));
    let urls = crate::legal::urls(state);
    let u = |k: &str| urls[k].as_str().unwrap_or_default().to_string();
    let addresses = vec![
        json!({ "id": "privacy", "label": "Privacy policy URL", "value": u("privacy"), "where": "App settings, Basic, Privacy policy URL" }),
        json!({ "id": "terms", "label": "Terms of service URL", "value": u("terms"), "where": "App settings, Basic, Terms of Service URL" }),
        json!({ "id": "deletion_callback", "label": "Data deletion callback URL", "value": state.cfg.url("/hooks/meta/data-deletion"), "where": "App settings, Basic, User data deletion: choose Data deletion callback URL" }),
        json!({ "id": "deletion_page", "label": "Data deletion instructions URL", "value": u("data_deletion"), "where": "Only if Meta asks for instructions instead of a callback" }),
        json!({ "id": "deauthorize", "label": "Deauthorize callback URL", "value": state.cfg.url("/hooks/meta/deauthorize"), "where": "Facebook Login for Business, Settings" }),
        json!({ "id": "webhook", "label": "Webhook callback URL", "value": state.cfg.url("/hooks/meta"), "where": "Messenger, Settings, Webhooks (and Instagram webhooks)" }),
        json!({ "id": "redirect", "label": "Valid OAuth redirect URI", "value": state.cfg.url("/oauth/meta/callback"), "where": "Facebook Login for Business, Settings" }),
    ];
    let site = state.cfg.url("/").trim_end_matches('/').to_string();
    let email = if legal.email.is_empty() { "[your contact email]".to_string() } else { legal.email.clone() };
    let vars: Vec<(&str, String)> = vec![
        ("campaign", legal.who.clone()),
        ("site", site),
        ("privacy_url", u("privacy")),
        ("terms_url", u("terms")),
        ("deletion_url", u("data_deletion")),
        ("deletion_callback", state.cfg.url("/hooks/meta/data-deletion")),
        ("deauthorize", state.cfg.url("/hooks/meta/deauthorize")),
        ("webhook", state.cfg.url("/hooks/meta")),
        ("redirect", state.cfg.url("/oauth/meta/callback")),
        ("email", email),
        ("page", f.page.clone().unwrap_or_else(|| "[your Facebook Page]".into())),
        ("instagram", f.instagram.clone().unwrap_or_else(|| "[your Instagram account]".into())),
    ];
    // The addresses are shown on their own, so their duplicate copy blocks are left out of the texts.
    let mut sections: Vec<Value> = Vec::new();
    for t in parse(SUBMISSION).into_iter().filter(|t| !t.id.starts_with("url.")) {
        let item = json!({ "id": t.id, "label": t.label, "text": fill(&t.text, &vars) });
        match sections.iter_mut().find(|s| s["title"] == t.section.as_str()) {
            Some(s) => s["items"].as_array_mut().expect("items").push(item),
            None => sections.push(json!({ "title": t.section, "items": [item] })),
        }
    }
    let steps = steps(&f, &ticks);
    let done = steps.iter().filter(|s| s["done"] == true).count();
    Ok(json!({
        "steps": steps,
        "done": done,
        "total": steps.len(),
        "addresses": addresses,
        "texts": sections,
        "https": f.https,
        "icon_url": "/icons/meta-app-icon-1024.png",
    }))
}

/// `GET /api/channels/meta/review`
pub async fn get_review(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    Ok(Json(view(&state).await?))
}

#[derive(Deserialize)]
pub struct TickIn {
    key: String,
    done: bool,
}

const MANUAL: &[&str] = &["settings", "automation", "calls", "verification", "reviewer", "screencast", "submitted", "live"];

/// `POST /api/channels/meta/review/tick { key, done }`: ticks a step the app cannot check itself.
pub async fn tick(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<TickIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if !MANUAL.contains(&b.key.as_str()) {
        return Err(invalid("Campaign HQ checks that step by itself."));
    }
    let mut ticks: Value = state.settings.get(TICKS).await?.unwrap_or_else(|| json!({}));
    if !ticks.is_object() {
        ticks = json!({});
    }
    let map = ticks.as_object_mut().expect("object");
    if b.done {
        map.insert(b.key.clone(), json!(time::now()));
    } else {
        map.remove(&b.key);
    }
    state.settings.set(TICKS, &ticks, Some(&user.id)).await?;
    Ok(Json(view(&state).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_submission_file() {
        let all = parse(SUBMISSION);
        let ids: Vec<&str> = all.iter().map(|t| t.id.as_str()).collect();
        for need in [
            "settings.about",
            "pages_messaging.use",
            "pages_show_list.use",
            "pages_manage_metadata.use",
            "business_management.use",
            "pages_read_engagement.use",
            "pages_read_user_content.use",
            "pages_manage_engagement.use",
            "instagram_basic.use",
            "instagram_manage_messages.use",
            "instagram_manage_comments.use",
            "human_agent.use",
            "reviewer.steps",
            "data.deletion",
            "url.privacy",
        ] {
            assert!(ids.contains(&need), "missing {need}");
        }
        let mut seen = std::collections::HashSet::new();
        for t in &all {
            assert!(seen.insert(&t.id), "{} twice", t.id);
            assert!(!t.text.is_empty() && !t.label.is_empty() && !t.section.is_empty(), "{t:?}");
            assert!(!t.text.contains('\u{2014}') && !t.text.contains('\u{2013}'), "{} has a long dash", t.id);
        }
        // Meta asks for a different description per permission.
        let uses: Vec<&CopyText> = all.iter().filter(|t| t.id.ends_with(".use")).collect();
        for (i, a) in uses.iter().enumerate() {
            for b in &uses[i + 1..] {
                assert_ne!(a.text, b.text);
            }
        }
        let pm = all.iter().find(|t| t.id == "pages_messaging.use").unwrap();
        assert_eq!(pm.section, "Permission: pages_messaging");
        assert_eq!(pm.label, "Tell us how your app uses this permission");
    }

    #[test]
    fn fills_placeholders() {
        let s = fill("{{campaign}} at {{site}} and {{unknown}}", &[("campaign", "Jane Doe for State Senate".into()), ("site", "https://hq.example.org".into())]);
        assert_eq!(s, "Jane Doe for State Senate at https://hq.example.org and {{unknown}}");
    }
}
