//! Serving the screen layer (`web/`): static files, the single-page fallback and the security headers.
//!
//! Any GET that is not under `/api`, `/hooks`, `/oauth`, `/l`, `/files`, `/legal`, `/dev` or an existing file returns
//! `web/index.html`, so routes like `/finance/ledger` work on a reload.

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::error::AppError;
use crate::state::AppState;

/// Paths that never fall back to `index.html`.
pub const RESERVED: &[&str] = &[
    "/api", "/hooks", "/oauth", "/l", "/files", "/legal", "/dev", "/auth",
];

/// True when `path` is one of the reserved areas (or inside one).
pub fn is_reserved(path: &str) -> bool {
    RESERVED
        .iter()
        .any(|p| path == *p || path.starts_with(&format!("{p}/")))
}

/// Turns a request path into a safe relative file path (no `..`, no backslashes, no hidden files).
pub fn safe_rel_path(path: &str) -> Option<PathBuf> {
    let decoded = urlencoding::decode(path).ok()?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut out = PathBuf::new();
    for c in Path::new(trimmed).components() {
        match c {
            Component::Normal(s) => {
                let s = s.to_str()?;
                if s.starts_with('.') {
                    return None;
                }
                out.push(s);
            }
            _ => return None,
        }
    }
    Some(out)
}

/// A file's bytes with the right content type and caching (fonts and icons for a day, the rest checked each load).
pub fn file_response(rel: &str, bytes: Vec<u8>, head: bool) -> Response {
    let mime = mime_guess::from_path(rel).first_or_octet_stream();
    let ctype = match mime.essence_str() {
        "application/javascript" | "text/javascript" => {
            "text/javascript; charset=utf-8".to_string()
        }
        m if m.starts_with("text/") => format!("{m}; charset=utf-8"),
        _ if rel.ends_with(".webmanifest") => "application/manifest+json".to_string(),
        m => m.to_string(),
    };
    let long = rel.starts_with("fonts/") || rel.starts_with("icons/");
    let len = bytes.len();
    let mut res = if head {
        Response::new(Body::empty())
    } else {
        Response::new(Body::from(bytes))
    };
    let h = res.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&ctype) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if long {
            "public, max-age=86400"
        } else {
            "no-cache"
        }),
    );
    if rel == "sw.js" {
        h.insert("service-worker-allowed", HeaderValue::from_static("/"));
    }
    res
}

/// Plain not-found answers for the reserved areas: JSON under `/api`, a short page elsewhere.
pub fn not_found_response(path: &str) -> Response {
    if path == "/api" || path.starts_with("/api/") {
        return crate::error::not_found("page").into_response();
    }
    crate::auth::routes::plain_response(
        StatusCode::NOT_FOUND,
        "We could not find that page",
        "The address may have been typed wrong, or the page was moved.",
    )
}

/// Serves `web/` from a folder on disk, with the single-page fallback.
#[derive(Clone)]
pub struct DiskWeb {
    pub dir: PathBuf,
}

impl DiskWeb {
    pub fn new(dir: impl Into<PathBuf>) -> DiskWeb {
        DiskWeb { dir: dir.into() }
    }

    async fn read(&self, rel: &Path) -> Option<Vec<u8>> {
        let full = self.dir.join(rel);
        let meta = tokio::fs::metadata(&full).await.ok()?;
        if !meta.is_file() {
            return None;
        }
        tokio::fs::read(&full).await.ok()
    }

    /// Answers one request that no route matched.
    pub async fn serve(&self, method: &Method, path: &str) -> Response {
        if is_reserved(path) {
            return not_found_response(path);
        }
        let head = method == Method::HEAD;
        if method != Method::GET && !head {
            return AppError::BadRequest("This address only answers page requests.".into())
                .into_response();
        }
        if path != "/" && safe_rel_path(path).is_none() {
            // `..`, backslashes, hidden files: never a page.
            return not_found_response(path);
        }
        if let Some(rel) = safe_rel_path(path) {
            if let Some(bytes) = self.read(&rel).await {
                return file_response(&rel.to_string_lossy().replace('\\', "/"), bytes, head);
            }
            // A missing file with an extension (a script, a style, a picture) is a real 404, not the app shell.
            let last = rel.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if last.contains('.') {
                return not_found_response(path);
            }
        }
        match self.read(Path::new("index.html")).await {
            Some(bytes) => file_response("index.html", bytes, head),
            None => crate::auth::routes::plain_response(
                StatusCode::NOT_FOUND,
                "The screens are missing",
                "Campaign HQ could not find its web folder. Check HQ_WEB_DIR.",
            ),
        }
    }
}

/// The Content-Security-Policy for the app: only our own scripts and styles, pictures from our own address and https.
pub const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data: blob:; \
font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'; \
base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/// Adds the security headers to every answer (a handler may set its own Content-Security-Policy first).
pub async fn security_headers(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    if !h.contains_key(header::CONTENT_SECURITY_POLICY) {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP),
        );
    }
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if !h.contains_key(header::REFERRER_POLICY) {
        h.insert(
            header::REFERRER_POLICY,
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        );
    }
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=()"),
    );
    h.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    if state.cfg.https() {
        h.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserved_and_safe_paths() {
        assert!(is_reserved("/api/x"));
        assert!(is_reserved("/l/abc"));
        assert!(is_reserved("/dev"));
        assert!(!is_reserved("/legalese"));
        assert!(!is_reserved("/finance/ledger"));
        assert_eq!(
            safe_rel_path("/js/main.js"),
            Some(PathBuf::from("js/main.js"))
        );
        assert_eq!(safe_rel_path("/../secret.key"), None);
        assert_eq!(safe_rel_path("/js/%2e%2e/%2e%2e/x"), None);
        assert_eq!(safe_rel_path("/a\\b"), None);
        assert_eq!(safe_rel_path("/.env"), None);
        assert_eq!(safe_rel_path("/"), None);
    }
}
