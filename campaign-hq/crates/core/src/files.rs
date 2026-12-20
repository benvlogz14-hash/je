//! Uploaded files: receipts, pictures for flows, avatars, imports and exports.
//!
//! - `POST /api/files` (multipart: a `file` part and an optional `purpose` part) stores the file under
//!   `<data>/files/<id>`, never by the uploaded name. At most 25 MB.
//! - `GET /files/{id}` for signed-in people (a viewer only gets pictures, avatars and their own uploads).
//! - `GET /files/public/{id}/{name}` only for pictures uploaded with purpose `flow_image` (Meta fetches those).

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::http::{header, HeaderValue};
use axum::response::Response;
use axum::{Json, Router};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use sha2::Digest;
use tokio::io::AsyncWriteExt;

use crate::auth::{AuthUser, Perm, Role, User};
use crate::error::{internal, invalid, not_found, AppError, Result};
use crate::ids;
use crate::state::AppState;
use crate::time;

pub const MAX_BYTES: usize = 25 * 1024 * 1024;
pub const PURPOSES: &[&str] = &["receipt", "flow_image", "avatar", "import", "export"];

/// One stored file as the API returns it.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct StoredFile {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub sha256: String,
    pub purpose: Option<String>,
    pub uploaded_by: Option<String>,
    pub at: String,
    /// `/files/<id>` (for signed-in people).
    pub url: String,
    /// The address Meta can fetch, for `flow_image` files only.
    pub public_url: Option<String>,
}

fn from_row(
    r: &rusqlite::Row<'_>,
    cfg: &crate::state::Config,
) -> rusqlite::Result<(StoredFile, String)> {
    let id: String = r.get("id")?;
    let name: String = r.get("name")?;
    let purpose: Option<String> = r.get("purpose")?;
    let public_url = (purpose.as_deref() == Some("flow_image")).then(|| {
        cfg.url(&format!(
            "/files/public/{id}/{}",
            urlencoding::encode(&name)
        ))
    });
    Ok((
        StoredFile {
            url: format!("/files/{id}"),
            public_url,
            id,
            name,
            mime: r.get("mime")?,
            size: r.get("size")?,
            sha256: r.get("sha256")?,
            purpose,
            uploaded_by: r.get("uploaded_by")?,
            at: r.get("at")?,
        },
        r.get("path")?,
    ))
}

/// A file's details (not its bytes).
pub fn get(c: &Connection, cfg: &crate::state::Config, id: &str) -> Result<Option<StoredFile>> {
    Ok(c.query_row("SELECT * FROM files WHERE id = ?1", [id], |r| {
        from_row(r, cfg)
    })
    .optional()?
    .map(|(f, _)| f))
}

/// Keeps the last part of an uploaded name, without control characters, at most 120 characters.
pub fn clean_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '<' | '>' | ':' | '|' | '?' | '*'))
        .take(120)
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned
    }
}

/// Picture types we recognise by their first bytes (a file named .png must really be a PNG).
pub fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Stores bytes as a file (for modules that make files themselves, such as exports).
pub async fn store(
    state: &AppState,
    name: &str,
    mime: Option<&str>,
    bytes: Vec<u8>,
    purpose: Option<&str>,
    uploaded_by: Option<&str>,
) -> Result<StoredFile> {
    if bytes.len() > MAX_BYTES {
        return Err(too_big());
    }
    let id = ids::new_id("fil");
    let dir = state.cfg.files_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let tmp = dir.join(format!("{id}.part"));
    tokio::fs::write(&tmp, &bytes).await?;
    let sha = hex::encode(sha2::Sha256::digest(&bytes));
    finish(
        state,
        &id,
        name,
        mime,
        &bytes[..bytes.len().min(16)],
        bytes.len(),
        sha,
        purpose,
        uploaded_by,
    )
    .await
}

fn too_big() -> AppError {
    AppError::Unprocessable("That file is bigger than 25 MB. Please pick a smaller one.".into())
}

#[allow(clippy::too_many_arguments)]
async fn finish(
    state: &AppState,
    id: &str,
    name: &str,
    mime: Option<&str>,
    head: &[u8],
    size: usize,
    sha: String,
    purpose: Option<&str>,
    uploaded_by: Option<&str>,
) -> Result<StoredFile> {
    let dir = state.cfg.files_dir();
    let tmp = dir.join(format!("{id}.part"));
    let cleanup = |e: AppError| {
        let _ = std::fs::remove_file(&tmp);
        e
    };
    if let Some(p) = purpose {
        if !PURPOSES.contains(&p) {
            return Err(cleanup(invalid("That kind of upload is not one we know.")));
        }
    }
    let name = clean_name(name);
    let sniffed = sniff_image(head);
    let mime = match (sniffed, mime.map(|m| m.trim().to_ascii_lowercase())) {
        (Some(s), _) => s.to_string(),
        (None, Some(m)) if !m.is_empty() && !m.starts_with("image/") && m.len() < 100 => m,
        _ => mime_guess::from_path(&name)
            .first()
            .map(|m| m.essence_str().to_string())
            .filter(|m| !m.starts_with("image/"))
            .unwrap_or_else(|| "application/octet-stream".into()),
    };
    if matches!(purpose, Some("flow_image") | Some("avatar")) && sniffed.is_none() {
        return Err(cleanup(invalid(
            "Please pick a picture: a PNG, JPEG, GIF or WebP file.",
        )));
    }
    if size == 0 {
        return Err(cleanup(invalid("That file is empty.")));
    }
    tokio::fs::rename(&tmp, dir.join(id)).await?;
    let (fid, n, m, p, by) = (
        id.to_string(),
        name.clone(),
        mime.clone(),
        purpose.map(str::to_string),
        uploaded_by.map(str::to_string),
    );
    let cfg = state.cfg.clone();
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO files (id, name, mime, size, sha256, path, purpose, uploaded_by, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?1, ?6, ?7, ?8)",
                rusqlite::params![fid, n, m, size as i64, sha, p, by, time::now()],
            )?;
            get(c, &cfg, &fid)?.ok_or_else(|| internal("file vanished after insert"))
        })
        .await
}

/// `POST /api/files`
pub async fn upload(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    mut mp: Multipart,
) -> Result<Json<Value>> {
    let bad_form = || invalid("We could not read that upload. Please try again.");
    let dir = state.cfg.files_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let id = ids::new_id("fil");
    let tmp = dir.join(format!("{id}.part"));
    let mut purpose: Option<String> = None;
    let mut got: Option<(String, Option<String>, Vec<u8>, usize, String)> = None;
    let result: Result<()> = async {
        while let Some(mut field) = mp.next_field().await.map_err(|_| bad_form())? {
            match field.name().unwrap_or("") {
                "purpose" => {
                    let t = field.text().await.map_err(|_| bad_form())?;
                    let t = t.trim().to_string();
                    purpose = (!t.is_empty()).then_some(t);
                }
                "file" if got.is_none() => {
                    let name = field.file_name().unwrap_or("file").to_string();
                    let mime = field.content_type().map(str::to_string);
                    let mut out = tokio::fs::File::create(&tmp).await?;
                    let mut hasher = sha2::Sha256::new();
                    let mut size = 0usize;
                    let mut head = Vec::with_capacity(16);
                    while let Some(chunk) = field.chunk().await.map_err(|_| too_big_or_bad())? {
                        size += chunk.len();
                        if size > MAX_BYTES {
                            return Err(too_big());
                        }
                        if head.len() < 16 {
                            head.extend_from_slice(&chunk[..chunk.len().min(16 - head.len())]);
                        }
                        hasher.update(&chunk);
                        out.write_all(&chunk).await?;
                    }
                    out.flush().await?;
                    got = Some((name, mime, head, size, hex::encode(hasher.finalize())));
                }
                _ => {}
            }
        }
        Ok(())
    }
    .await;
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    let Some((name, mime, head, size, sha)) = got else {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(invalid("Please choose a file to upload."));
    };
    if user.role == Role::Viewer && purpose.as_deref() != Some("avatar") {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(crate::error::forbidden(
            "Viewers can only upload their own picture.",
        ));
    }
    let f = finish(
        &state,
        &id,
        &name,
        mime.as_deref(),
        &head,
        size,
        sha,
        purpose.as_deref(),
        Some(&user.id),
    )
    .await?;
    Ok(Json(serde_json::to_value(f)?))
}

fn too_big_or_bad() -> AppError {
    AppError::Unprocessable(
        "We could not read the whole file. It may be bigger than 25 MB, or the connection dropped."
            .into(),
    )
}

/// May this person download this file?
pub fn may_read(user: &User, f: &StoredFile) -> bool {
    if user.can(Perm::ViewDonors) || f.uploaded_by.as_deref() == Some(user.id.as_str()) {
        return true;
    }
    matches!(f.purpose.as_deref(), Some("flow_image") | Some("avatar"))
}

const SAFE_INLINE: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "application/pdf",
];

async fn send_file(state: &AppState, f: &StoredFile, path: &str, public: bool) -> Result<Response> {
    if !ids::is_id(path, "fil") {
        return Err(not_found("file"));
    }
    let bytes = tokio::fs::read(state.cfg.files_dir().join(path))
        .await
        .map_err(|_| not_found("file"))?;
    let inline = SAFE_INLINE.contains(&f.mime.as_str());
    let ctype = if inline || f.mime == "text/csv" || f.mime == "text/plain" {
        f.mime.clone()
    } else {
        "application/octet-stream".into()
    };
    let mut res = Response::new(Body::from(bytes));
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&ctype)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    let ascii: String = f
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let disp = format!(
        "{}; filename=\"{ascii}\"; filename*=UTF-8''{}",
        if inline { "inline" } else { "attachment" },
        urlencoding::encode(&f.name)
    );
    if let Ok(v) = HeaderValue::from_str(&disp) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        ),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if public {
            "public, max-age=86400"
        } else {
            "private, max-age=3600"
        }),
    );
    if public {
        h.insert(
            "cross-origin-resource-policy",
            HeaderValue::from_static("cross-origin"),
        );
    }
    Ok(res)
}

async fn load(state: &AppState, id: String) -> Result<(StoredFile, String)> {
    if !ids::is_id(&id, "fil") {
        return Err(not_found("file"));
    }
    let cfg = state.cfg.clone();
    state
        .db
        .call(move |c| {
            Ok(
                c.query_row("SELECT * FROM files WHERE id = ?1", [&id], |r| {
                    from_row(r, &cfg)
                })
                .optional()?,
            )
        })
        .await?
        .ok_or_else(|| not_found("file"))
}

/// `GET /files/{id}`
pub async fn download(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Response> {
    let (f, path) = load(&state, id).await?;
    if !may_read(&user, &f) {
        return Err(not_found("file"));
    }
    send_file(&state, &f, &path, false).await
}

/// `GET /files/public/{id}/{name}`: only pictures made for flows.
pub async fn public(
    State(state): State<AppState>,
    Path((id, _name)): Path<(String, String)>,
) -> Result<Response> {
    let (f, path) = load(&state, id).await?;
    if f.purpose.as_deref() != Some("flow_image") || !f.mime.starts_with("image/") {
        return Err(not_found("file"));
    }
    send_file(&state, &f, &path, true).await
}

/// The file routes (mounted by the kernel).
pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/files",
            axum::routing::post(upload).layer(DefaultBodyLimit::max(MAX_BYTES + 256 * 1024)),
        )
        .route("/files/{id}", axum::routing::get(download))
        .route("/files/public/{id}/{name}", axum::routing::get(public))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_names_and_sniffs() {
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\Users\\a\\photo.png"), "photo.png");
        assert_eq!(clean_name(".htaccess"), "htaccess");
        assert_eq!(clean_name(""), "file");
        assert_eq!(
            sniff_image(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0]),
            Some("image/png")
        );
        assert_eq!(sniff_image(b"<svg"), None);
    }
}
