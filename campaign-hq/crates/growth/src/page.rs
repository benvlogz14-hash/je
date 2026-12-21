//! The public bio link page at `/p/<slug>`: the campaign's photo, name and buttons, each a tracked link.
//!
//! Drawn on the server as plain HTML (no script), every outside word escaped, with its own strict
//! Content-Security-Policy (inline styles only, pictures over https).

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use hq_core::prelude::*;

pub fn routes() -> Router<AppState> {
    Router::new().route("/p/{slug}", get(show))
}

/// Escapes text for HTML (body and quoted attributes).
pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&#39;"),
            _ => o.push(ch),
        }
    }
    o
}

fn safe_url(u: &str) -> Option<String> {
    let t = u.trim();
    if (t.starts_with("https://") || t.starts_with("http://")) && !t.chars().any(|c| c.is_control() || c == ' ') {
        Some(t.to_string())
    } else {
        None
    }
}

const CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src https: 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const STYLE: &str = "*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;\
background:linear-gradient(180deg,#f4f1ff 0%,#fdf6fb 55%,#fff 100%);color:#1d1b26;min-height:100vh}\
main{max-width:440px;margin:0 auto;padding:48px 20px 32px;text-align:center}\
.photo{width:104px;height:104px;border-radius:50%;object-fit:cover;border:4px solid #fff;box-shadow:0 6px 24px rgba(80,60,140,.18)}\
.mono{width:104px;height:104px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:40px;font-weight:700;\
background:#e6defc;color:#4b3a8a;border:4px solid #fff;box-shadow:0 6px 24px rgba(80,60,140,.18)}\
h1{font-size:24px;margin:18px 0 6px;letter-spacing:-.01em}p.sub{margin:0 0 26px;color:#5b5670;font-size:15px;line-height:1.45}\
a.btn{display:block;padding:16px 18px;margin:0 0 12px;border-radius:16px;background:#fff;color:#1d1b26;text-decoration:none;font-weight:600;font-size:16px;\
box-shadow:0 1px 2px rgba(30,20,60,.06),0 4px 14px rgba(30,20,60,.06);border:1px solid #ece8f6}\
a.btn:hover,a.btn:focus{border-color:#b9a8f0;outline:none}a.btn.donate{background:#3b7f5c;color:#fff;border-color:#3b7f5c}\
footer{margin-top:28px;font-size:12px;color:#6f6a80}.paid{display:inline-block;border:1px solid #c9c4d8;padding:6px 10px;border-radius:6px;margin-top:8px}";

fn page(title: &str, body: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<meta name=\"robots\" content=\"noindex\"><title>{}</title><style>{STYLE}</style></head><body><main>{body}</main></body></html>",
        esc(title)
    )
}

fn answer(status: StatusCode, html: String) -> Response {
    let mut res = (status, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response();
    res.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=60"));
    res.headers_mut().insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    res
}

/// What the page needs, read from the tool.
#[derive(Debug, Default)]
pub struct Bio {
    pub title: String,
    pub subtitle: String,
    pub photo: Option<String>,
    pub buttons: Vec<(String, String, bool)>,
}

pub fn bio_of(cfg: &Config, config: &Value, link_codes: &[(String, String)], campaign: &Campaign) -> Bio {
    let title = config["title"].as_str().filter(|s| !s.trim().is_empty()).map(String::from).unwrap_or_else(|| {
        if !campaign.name.is_empty() {
            campaign.name.clone()
        } else {
            campaign.candidate_name.clone()
        }
    });
    let subtitle = config["subtitle"].as_str().unwrap_or("").to_string();
    let photo = config["photo_url"]
        .as_str()
        .filter(|p| p.starts_with("https://") || p.starts_with("/files/public/"))
        .filter(|p| !p.chars().any(|c| c.is_control() || c == ' ' || c == '"'))
        .map(String::from);
    let list = config["buttons"].as_array().or(config["links"].as_array()).cloned().unwrap_or_default();
    let mut buttons = Vec::new();
    for (i, b) in list.iter().enumerate() {
        let label = b["label"].as_str().unwrap_or("").trim().to_string();
        if label.is_empty() {
            continue;
        }
        let key = format!("button:{i}");
        let href = match link_codes.iter().find(|(k, _)| *k == key) {
            Some((_, code)) => Some(cfg.url(&format!("/l/{code}"))),
            None => b["url"].as_str().and_then(safe_url),
        };
        let donate = b["kind"].as_str() == Some("donate") || label.to_lowercase().contains("donate");
        if let Some(h) = href {
            buttons.push((label, h, donate));
        }
    }
    Bio { title, subtitle, photo, buttons }
}

pub fn render(b: &Bio, campaign: &Campaign) -> String {
    let mut body = String::new();
    match &b.photo {
        Some(p) => body.push_str(&format!("<img class=\"photo\" src=\"{}\" alt=\"\">", esc(p))),
        None => {
            let initial: String = b.title.chars().find(|c| c.is_alphanumeric()).map(|c| c.to_uppercase().collect()).unwrap_or_default();
            body.push_str(&format!("<div class=\"mono\" aria-hidden=\"true\">{}</div>", esc(&initial)));
        }
    }
    body.push_str(&format!("<h1>{}</h1>", esc(&b.title)));
    if !b.subtitle.is_empty() {
        body.push_str(&format!("<p class=\"sub\">{}</p>", esc(&b.subtitle)));
    } else {
        body.push_str("<p class=\"sub\"></p>");
    }
    for (label, href, donate) in &b.buttons {
        body.push_str(&format!(
            "<a class=\"btn{}\" href=\"{}\" rel=\"noopener\">{}</a>",
            if *donate { " donate" } else { "" },
            esc(href),
            esc(label)
        ));
    }
    let paid = if campaign.paid_for_by.trim().is_empty() {
        String::new()
    } else {
        format!("<div class=\"paid\">Paid for by {}</div>", esc(campaign.paid_for_by.trim().trim_start_matches("Paid for by ").trim_start_matches("paid for by ")))
    };
    body.push_str(&format!("<footer>{paid}</footer>"));
    page(&b.title, &body)
}

async fn show(State(state): State<AppState>, Path(slug): Path<String>) -> Response {
    let slug = slug.trim().to_lowercase();
    if slug.len() > 40 || !slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return answer(StatusCode::NOT_FOUND, page("Page not found", "<h1>Page not found</h1><p class=\"sub\">This page does not exist.</p>"));
    }
    let s2 = slug.clone();
    let found = state
        .db
        .call(move |c| {
            let row = db::row(
                c,
                "SELECT id, config_json FROM gr_tools WHERE kind = 'bio_page' AND enabled = 1 AND lower(json_extract(config_json, '$.slug')) = ?1 LIMIT 1",
                [&s2],
            )?;
            let Some(row) = row else { return Ok(None) };
            let config = row["config"].clone();
            let codes: Vec<(String, String)> = config["_links"]
                .as_object()
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, v)| {
                            let id = v["id"].as_str()?;
                            let code: Option<String> = c.query_row("SELECT code FROM links WHERE id = ?1", [id], |r| r.get(0)).optional().ok()?;
                            Some((k.clone(), code?))
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(Some((config, codes)))
        })
        .await;
    match found {
        Ok(Some((config, codes))) => {
            let campaign = Campaign::load(&state).await.unwrap_or_default();
            let bio = bio_of(&state.cfg, &config, &codes, &campaign);
            answer(StatusCode::OK, render(&bio, &campaign))
        }
        Ok(None) => answer(StatusCode::NOT_FOUND, page("Page not found", "<h1>Page not found</h1><p class=\"sub\">This page does not exist or was turned off.</p>")),
        Err(e) => {
            tracing::warn!("bio page failed: {}", e.reason());
            answer(StatusCode::INTERNAL_SERVER_ERROR, page("Something went wrong", "<h1>Something went wrong</h1><p class=\"sub\">Please try again in a moment.</p>"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_everything() {
        assert_eq!(esc("<b a=\"x\">&'"), "&lt;b a=&quot;x&quot;&gt;&amp;&#39;");
        let campaign = Campaign { name: "Jane Doe for State Senate".into(), paid_for_by: "Jane Doe for State Senate".into(), ..Default::default() };
        let bio = Bio {
            title: "<script>alert(1)</script>".into(),
            subtitle: String::new(),
            photo: None,
            buttons: vec![("Give \"now\"".into(), "https://a.example/?x=1&y=<2>".into(), true)],
        };
        let html = render(&bio, &campaign);
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("x=1&amp;y=&lt;2&gt;"));
        assert!(html.contains("Paid for by Jane Doe for State Senate"));
        assert_eq!(safe_url("javascript:alert(1)"), None);
    }
}
