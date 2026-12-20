//! People: the team list, invites (a one-time link the inviter copies and sends; the app sends no email), roles,
//! disabling, removing, new sign-in links, and each person's own profile.

use hq_core::auth::{self, presence, Role, User};
use hq_core::prelude::*;

use crate::util;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/people", get(list))
        .route("/people/manage", get(manage))
        .route("/people/invite", post(invite))
        .route("/people/invites/{id}", delete(revoke))
        .route("/people/{id}", patch(update).delete(remove))
        .route("/people/{id}/disable", post(disable))
        .route("/people/{id}/enable", post(enable))
        .route("/people/{id}/link", post(new_link))
        .route("/me", get(me).patch(update_me))
}

const ROLE_ORDER: &str = "CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'candidate' THEN 2
                          WHEN 'staff' THEN 3 ELSE 4 END";

/// `GET /api/team/people`: `{ items: [{ id, name, role, title, tone, online, last_seen_at }] }`, active people only.
/// Open to everyone signed in (names and roles of teammates, never emails).
async fn list(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let rows = state
        .db
        .call(|c| {
            db::rows(
                c,
                &format!(
                    "SELECT id, name, role, title, tone, last_seen_at FROM users
                     WHERE disabled_at IS NULL ORDER BY {ROLE_ORDER}, name COLLATE NOCASE"
                ),
                [],
            )
        })
        .await?;
    let online = presence::online(&state);
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let id = r["id"].as_str().unwrap_or_default().to_string();
            json!({
                "id": id,
                "name": r["name"],
                "role": r["role"],
                "title": r["title"],
                "tone": r["tone"],
                "online": online.contains(&id),
                "last_seen_at": r["last_seen_at"],
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

/// `GET /api/team/people/manage` (ManagePeople): everyone including disabled people, with emails, and the invites
/// still waiting.
async fn manage(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let (people, invites) = state
        .db
        .call(|c| {
            let people = db::rows(
                c,
                &format!(
                    "SELECT id, name, email, role, title, tone, last_seen_at, disabled_at, created_at,
                            CASE WHEN password_hash IS NULL THEN 0 ELSE 1 END AS has_password
                     FROM users ORDER BY disabled_at IS NOT NULL, {ROLE_ORDER}, name COLLATE NOCASE"
                ),
                [],
            )?;
            let invites = db::rows(
                c,
                "SELECT i.id, i.email, i.name, i.role, i.created_at, i.expires_at, u.name AS invited_by_name
                 FROM invites i LEFT JOIN users u ON u.id = i.created_by
                 WHERE i.kind = 'invite' AND i.used_at IS NULL AND i.expires_at > ?1
                 ORDER BY i.created_at DESC",
                [time::now()],
            )?;
            Ok((people, invites))
        })
        .await?;
    let online = presence::online(&state);
    let people: Vec<Value> = people
        .into_iter()
        .map(|mut r| {
            let id = r["id"].as_str().unwrap_or_default().to_string();
            r["online"] = Value::Bool(online.contains(&id));
            r["is_me"] = Value::Bool(id == user.id);
            r
        })
        .collect();
    Ok(Json(json!({ "items": people, "invites": invites })))
}

#[derive(Deserialize)]
struct InviteBody {
    #[serde(default)]
    name: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    role: String,
}

/// `POST /api/team/people/invite` with `{ name, email, role }` (ManagePeople). Replies `{ invite, url }`: the url is
/// shown once so the inviter can copy it and send it themselves.
async fn invite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<InviteBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let name = auth::clean_name(&b.name)?;
    let role: Role = if b.role.trim().is_empty() {
        return Err(invalid("Please pick what they can do."));
    } else {
        b.role.parse()?
    };
    let cfg = state.cfg.clone();
    let by = user.id.clone();
    let (email, nm) = (b.email.clone(), name.clone());
    let issued = state
        .db
        .call(move |c| auth::create_invite(c, &cfg, &email, Some(&nm), role, Some(&by)))
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.invited",
        &format!("{} invited {} as {}", user.first_name(), name, role_phrase(role)),
        Some(("invite", &issued.invite.id)),
        json!({ "role": role }),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "invite_id": issued.invite.id }));
    Ok(Json(json!({ "invite": issued.invite, "url": issued.url })))
}

/// `DELETE /api/team/people/invites/{id}` (ManagePeople): the link stops working.
async fn revoke(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let iid = id.clone();
    let name: Option<String> = state
        .db
        .call(move |c| {
            let found: Option<(Option<String>, bool)> = c
                .query_row(
                    "SELECT COALESCE(name, email), used_at IS NULL AND expires_at > ?2
                     FROM invites WHERE id = ?1 AND kind = 'invite'",
                    params![iid, time::now()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((name, waiting)) = found else {
                return Err(not_found("invite"));
            };
            if !waiting || !auth::revoke_invite(c, &iid)? {
                return Err(conflict("That invite was already used or has expired."));
            }
            Ok(name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.invite.cancelled",
        &format!(
            "{} cancelled the invite for {}",
            user.first_name(),
            name.unwrap_or_else(|| "a new teammate".into())
        ),
        Some(("invite", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "invite_id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// What the person being changed looks like right now.
struct Target {
    user: User,
    disabled: bool,
}

fn load_target(c: &Connection, id: &str) -> Result<Target> {
    let disabled: Option<Option<String>> = c
        .query_row("SELECT disabled_at FROM users WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(disabled) = disabled else {
        return Err(not_found("person"));
    };
    let user = auth::get_user(c, id)?.ok_or_else(|| not_found("person"))?;
    Ok(Target {
        user,
        disabled: disabled.is_some(),
    })
}

fn active_owners(c: &Connection) -> Result<i64> {
    db::one(
        c,
        "SELECT COUNT(*) FROM users WHERE role = 'owner' AND disabled_at IS NULL",
        [],
    )
}

/// The rules for changing someone else: never yourself, only owners touch owners, and one owner always stays.
fn check_change(me: &User, t: &Target, what: &str) -> Result<()> {
    if t.user.id == me.id {
        return Err(forbidden(format!(
            "You cannot {what} yourself. Ask another owner or admin."
        )));
    }
    if t.user.role == Role::Owner && me.role != Role::Owner {
        return Err(forbidden("Only an owner can change another owner."));
    }
    Ok(())
}

fn role_phrase(r: Role) -> String {
    match r {
        Role::Owner | Role::Admin => format!("an {}", r.as_str()),
        _ => format!("a {}", r.as_str()),
    }
}

#[derive(Deserialize)]
struct UpdateBody {
    role: Option<String>,
    title: Option<String>,
    name: Option<String>,
}

/// `PATCH /api/team/people/{id}` with any of `{ role, title, name }` (ManagePeople).
async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<UpdateBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let role: Option<Role> = match b.role.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(r) => Some(r.parse()?),
    };
    let title = match b.title.as_deref() {
        None => None,
        Some(t) => Some(util::opt_text(Some(t), 60, "title")?),
    };
    let name = match b.name.as_deref() {
        None => None,
        Some(n) => Some(auth::clean_name(n)?),
    };
    if role.is_none() && title.is_none() && name.is_none() {
        return Err(bad("Nothing to change."));
    }
    let me = user.clone();
    let uid = id.clone();
    let (before, after) = state
        .db
        .tx(move |tx| {
            let t = load_target(tx, &uid)?;
            if let Some(r) = role {
                if r != t.user.role {
                    check_change(&me, &t, "change the role of")?;
                    if r == Role::Owner && me.role != Role::Owner {
                        return Err(forbidden("Only an owner can make someone an owner."));
                    }
                    if t.user.role == Role::Owner && !t.disabled && active_owners(tx)? <= 1 {
                        return Err(conflict(
                            "The campaign needs at least one owner. Make someone else an owner first.",
                        ));
                    }
                    tx.execute(
                        "UPDATE users SET role = ?2 WHERE id = ?1",
                        params![uid, r.as_str()],
                    )?;
                }
            }
            if title.is_some() || name.is_some() {
                if t.user.id != me.id && t.user.role == Role::Owner && me.role != Role::Owner {
                    return Err(forbidden("Only an owner can change another owner."));
                }
                if let Some(title) = &title {
                    tx.execute(
                        "UPDATE users SET title = ?2 WHERE id = ?1",
                        params![uid, title],
                    )?;
                }
                if let Some(name) = &name {
                    tx.execute(
                        "UPDATE users SET name = ?2 WHERE id = ?1",
                        params![uid, name],
                    )?;
                }
            }
            let after = auth::get_user(tx, &uid)?.ok_or_else(|| not_found("person"))?;
            Ok((t.user, after))
        })
        .await?;
    let summary = if before.role != after.role {
        format!(
            "{} made {} {}",
            user.first_name(),
            after.name,
            role_phrase(after.role)
        )
    } else {
        format!("{} updated {}'s details", user.first_name(), after.name)
    };
    audit::log(
        &state,
        Some(&user),
        "team.person.changed",
        &summary,
        Some(("user", &id)),
        json!({ "role": after.role }),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "id": id }));
    Ok(Json(json!({ "person": after })))
}

/// `POST /api/team/people/{id}/disable` (ManagePeople): they are signed out everywhere and cannot sign in.
async fn disable(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let me = user.clone();
    let uid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let t = load_target(tx, &uid)?;
            check_change(&me, &t, "turn off")?;
            if t.disabled {
                return Ok(t.user.name);
            }
            if t.user.role == Role::Owner && active_owners(tx)? <= 1 {
                return Err(conflict("The campaign needs at least one owner."));
            }
            tx.execute(
                "UPDATE users SET disabled_at = ?2 WHERE id = ?1",
                params![uid, time::now()],
            )?;
            auth::delete_sessions_for(tx, &uid)?;
            Ok(t.user.name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.disabled",
        &format!("{} turned off {}'s access", user.first_name(), name),
        Some(("user", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/team/people/{id}/enable` (ManagePeople): gives access back.
async fn enable(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let me = user.clone();
    let uid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let t = load_target(tx, &uid)?;
            check_change(&me, &t, "turn on")?;
            tx.execute(
                "UPDATE users SET disabled_at = NULL WHERE id = ?1",
                params![uid],
            )?;
            Ok(t.user.name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.enabled",
        &format!("{} gave {} access again", user.first_name(), name),
        Some(("user", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/team/people/{id}` (ManagePeople): removes the account. Their chat messages stay (shown as a former
/// teammate's), their tasks become unassigned, the activity feed keeps their name.
async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let me = user.clone();
    let uid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let t = load_target(tx, &uid)?;
            check_change(&me, &t, "remove")?;
            if t.user.role == Role::Owner && !t.disabled && active_owners(tx)? <= 1 {
                return Err(conflict("The campaign needs at least one owner."));
            }
            tx.execute(
                "UPDATE tasks SET assignee_id = NULL WHERE assignee_id = ?1",
                [&uid],
            )?;
            tx.execute("DELETE FROM chat_reads WHERE user_id = ?1", [&uid])?;
            tx.execute("DELETE FROM notifications WHERE user_id = ?1", [&uid])?;
            tx.execute(
                "DELETE FROM settings WHERE key = ?1",
                [format!("appearance.{uid}")],
            )?;
            tx.execute("DELETE FROM users WHERE id = ?1", [&uid])?;
            Ok(t.user.name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.removed",
        &format!("{} removed {} from the team", user.first_name(), name),
        Some(("user", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.people.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/team/people/{id}/link` (ManagePeople): a one-time sign-in link (24 hours) to copy and send. Only an
/// owner can make one for an owner.
async fn new_link(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManagePeople)?;
    let me = user.clone();
    let uid = id.clone();
    let cfg = state.cfg.clone();
    let (name, issued) = state
        .db
        .tx(move |tx| {
            let t = load_target(tx, &uid)?;
            if t.disabled {
                return Err(conflict(
                    "Their access is turned off. Turn it back on first.",
                ));
            }
            if t.user.role == Role::Owner && me.role != Role::Owner {
                return Err(forbidden("Only an owner can make a sign-in link for an owner."));
            }
            let issued = auth::create_login_link(tx, &cfg, &uid, Some(&me.id), None)?;
            Ok((t.user.name, issued))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.link",
        &format!("{} made a sign-in link for {}", user.first_name(), name),
        Some(("user", &id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "url": issued.url, "expires_at": issued.invite.expires_at })))
}

/// `GET /api/team/me`: my own profile.
async fn me(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let uid = user.id.clone();
    let row = state
        .db
        .call(move |c| {
            db::row(
                c,
                "SELECT id, name, email, role, title, tone, simple_view, created_at,
                        CASE WHEN password_hash IS NULL THEN 0 ELSE 1 END AS has_password
                 FROM users WHERE id = ?1",
                [uid],
            )
        })
        .await?
        .ok_or_else(|| not_found("person"))?;
    Ok(Json(row))
}

#[derive(Deserialize)]
struct MeBody {
    name: Option<String>,
    title: Option<String>,
    tone: Option<String>,
    simple_view: Option<bool>,
}

/// `PATCH /api/team/me` with any of `{ name, title, tone, simple_view }`. The password is changed with
/// `POST /api/auth/password`.
async fn update_me(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<MeBody>,
) -> Result<Json<Value>> {
    let name = b.name.as_deref().map(auth::clean_name).transpose()?;
    let title = match b.title.as_deref() {
        None => None,
        Some(t) => Some(util::opt_text(Some(t), 60, "title")?),
    };
    let tone = b.tone.as_deref().map(util::tone).transpose()?;
    let simple = b.simple_view;
    if name.is_none() && title.is_none() && tone.is_none() && simple.is_none() {
        return Err(bad("Nothing to change."));
    }
    let uid = user.id.clone();
    state
        .db
        .tx(move |tx| {
            if let Some(n) = name {
                tx.execute("UPDATE users SET name = ?2 WHERE id = ?1", params![uid, n])?;
            }
            if let Some(t) = title {
                tx.execute("UPDATE users SET title = ?2 WHERE id = ?1", params![uid, t])?;
            }
            if let Some(t) = tone {
                tx.execute("UPDATE users SET tone = ?2 WHERE id = ?1", params![uid, t])?;
            }
            if let Some(s) = simple {
                tx.execute(
                    "UPDATE users SET simple_view = ?2 WHERE id = ?1",
                    params![uid, s as i64],
                )?;
            }
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.profile.changed",
        &format!("{} updated their profile", user.first_name()),
        Some(("user", &user.id)),
        json!({}),
    )
    .await?;
    // The shell refreshes the session on settings.changed; a profile is part of it.
    state
        .bus
        .publish("settings.changed", json!({ "key": "team.profile" }));
    state
        .bus
        .publish("team.people.changed", json!({ "id": user.id }));
    me(State(state), AuthUser(user)).await
}
