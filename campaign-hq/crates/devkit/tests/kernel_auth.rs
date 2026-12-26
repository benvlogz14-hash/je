//! The kernel's sign-in, sessions, invites, links, permissions and shared settings, through the real router.

use axum::http::{Method, StatusCode};
use hq_core::auth;
use hq_core::prelude::*;
use hq_devkit::test::{app, app_empty, app_with};

async fn setup_owner(app: &hq_devkit::test::TestApp) -> String {
    let r = app
        .anonymous()
        .send(
            Method::POST,
            "/api/auth/setup",
            Some(json!({
                "name": "Morgan Lee", "email": "Morgan@Example.org", "password": "a long password",
                "setup_code": auth::setup_code(&app.state),
                "campaign": { "name": "Jane Doe for State Senate", "candidate_name": "Jane Doe", "timezone": "America/Chicago" }
            })),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let cookie = r.header("set-cookie").unwrap();
    assert!(
        cookie.contains("HttpOnly")
            && cookie.contains("SameSite=Lax")
            && cookie.contains("Max-Age=7776000")
    );
    assert!(!cookie.contains("Secure"), "no Secure flag over http");
    r.session_cookie().unwrap()
}

#[tokio::test]
async fn sign_in_flow_end_to_end() {
    let app = app_empty(vec![]).await;
    // Nobody has an account: bootstrap says so with a 200.
    let (s, b) = app.anonymous().get("/api/bootstrap").await;
    assert_eq!(s, 200);
    assert_eq!(b["setup_needed"], true);

    let token = setup_owner(&app).await;
    // Setup only works once.
    let (s, b) = app
        .anonymous()
        .post(
            "/api/auth/setup",
            json!({ "name": "Other", "email": "x@example.org", "password": "another password" }),
        )
        .await;
    assert_eq!(s, 409, "{b}");

    // Accounts exist now: a signed-out bootstrap is a 401.
    let (s, b) = app.anonymous().get("/api/bootstrap").await;
    assert_eq!(s, 401);
    assert_eq!(b["error"]["code"], "unauthorized");

    let me = app.anonymous().with_session(&token);
    let (s, b) = me.get("/api/auth/me").await;
    assert_eq!(s, 200);
    assert_eq!(b["user"]["role"], "owner");
    assert_eq!(b["user"]["email"], "Morgan@Example.org");
    assert!(b["perms"]
        .as_array()
        .unwrap()
        .contains(&json!("manage_settings")));

    let (s, b) = me.get("/api/bootstrap").await;
    assert_eq!(s, 200);
    for k in [
        "user",
        "perms",
        "campaign",
        "appearance",
        "sample_data",
        "setup_needed",
        "version",
        "people_online",
    ] {
        assert!(b.get(k).is_some(), "bootstrap is missing {k}: {b}");
    }
    assert_eq!(b["campaign"]["name"], "Jane Doe for State Senate");
    assert_eq!(b["campaign"]["candidate_first_name"], "Jane");
    assert_eq!(b["campaign"]["timezone"], "America/Chicago");
    assert_eq!(b["setup_needed"], false);
    assert_eq!(
        app.state.settings.tz(),
        hq_core::chrono_tz::America::Chicago
    );

    // Sign out: the cookie is cleared and the old session no longer works.
    let r = me
        .send(Method::POST, "/api/auth/logout", Some(json!({})))
        .await;
    assert_eq!(r.status, 200);
    assert!(r.header("set-cookie").unwrap().contains("Max-Age=0"));
    let (s, _) = me.get("/api/auth/me").await;
    assert_eq!(s, 401);

    // Sign in again (the email in any case).
    let r = app
        .anonymous()
        .send(
            Method::POST,
            "/api/auth/login",
            Some(json!({ "email": "morgan@example.ORG", "password": "a long password" })),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let t2 = r.session_cookie().unwrap();
    let (s, _) = app.anonymous().with_session(&t2).get("/api/auth/me").await;
    assert_eq!(s, 200);

    // A wrong password is a 422 with a plain message (not a 401, which would bounce the sign-in page).
    let (s, b) = app
        .anonymous()
        .post(
            "/api/auth/login",
            json!({ "email": "morgan@example.org", "password": "wrong password" }),
        )
        .await;
    assert_eq!(s, 422);
    assert_eq!(
        b["error"]["message"],
        "That email and password do not match. Please try again."
    );
    // An unknown email reads the same.
    let (s, b) = app
        .anonymous()
        .post(
            "/api/auth/login",
            json!({ "email": "nobody@example.org", "password": "wrong password" }),
        )
        .await;
    assert_eq!(s, 422);
    assert_eq!(
        b["error"]["message"],
        "That email and password do not match. Please try again."
    );
}

#[tokio::test]
async fn sign_in_rate_limit() {
    let app = app_empty(vec![]).await;
    setup_owner(&app).await;
    for _ in 0..5 {
        let (s, _) = app
            .anonymous()
            .post(
                "/api/auth/login",
                json!({ "email": "morgan@example.org", "password": "nope nope nope" }),
            )
            .await;
        assert_eq!(s, 422);
    }
    // Even the right password is refused now, with a plain message.
    let (s, b) = app
        .anonymous()
        .post(
            "/api/auth/login",
            json!({ "email": "morgan@example.org", "password": "a long password" }),
        )
        .await;
    assert_eq!(s, 429);
    assert!(b["error"]["message"]
        .as_str()
        .unwrap()
        .contains("wait 15 minutes"));
    // Another email is not affected.
    let (s, _) = app
        .anonymous()
        .post(
            "/api/auth/login",
            json!({ "email": "someone@example.org", "password": "a long password" }),
        )
        .await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn per_address_rate_limit() {
    let app = app_empty(vec![]).await;
    setup_owner(&app).await;
    for i in 0..20 {
        // A browser can put anything first in X-Forwarded-For; only the last entry (added by the proxy) counts.
        let (s, _) = app
            .anonymous()
            .with_header("x-forwarded-for", &format!("198.51.100.{i}, 203.0.113.9"))
            .post(
                "/api/auth/login",
                json!({ "email": format!("guess{i}@example.org"), "password": "nope nope nope" }),
            )
            .await;
        assert_eq!(s, 422);
    }
    let (s, _) = app
        .anonymous()
        .with_header("x-forwarded-for", "203.0.113.9")
        .post(
            "/api/auth/login",
            json!({ "email": "morgan@example.org", "password": "a long password" }),
        )
        .await;
    assert_eq!(s, 429);
}

#[tokio::test]
async fn non_get_api_requests_need_the_header() {
    let app = app_empty(vec![]).await;
    let (s, b) = app
        .anonymous()
        .without_request_header()
        .post("/api/auth/setup", json!({ "name": "Morgan Lee", "email": "m@example.org", "password": "a long password" }))
        .await;
    assert_eq!(s, 403);
    assert_eq!(b["error"]["code"], "forbidden");
    // Nothing was created.
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM users", []).unwrap();
    assert_eq!(n, 0);
    // A wrong value is refused too; GET needs no header.
    let (s, _) = app
        .anonymous()
        .without_request_header()
        .with_header("x-hq-request", "yes")
        .post("/api/auth/login", json!({}))
        .await;
    assert_eq!(s, 403);
    let (s, _) = app
        .anonymous()
        .without_request_header()
        .get("/api/bootstrap")
        .await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn sessions_slide_and_expire() {
    let app = app(vec![]).await;
    let uid = app.user(Role::Staff).id.clone();
    let c = app.conn();
    let token = auth::create_session(&c, &uid, None, None).unwrap();
    let now = time::now_utc();
    // Fresh: not renewed.
    let (_, renewed) = auth::session_user(&c, &token, now).unwrap().unwrap();
    assert!(!renewed);
    // Two hours later: renewed, expiry pushed out 90 days from then.
    let later = now + hq_core::chrono::Duration::hours(2);
    let (_, renewed) = auth::session_user(&c, &token, later).unwrap().unwrap();
    assert!(renewed);
    let exp: String = db::one(&c, "SELECT expires_at FROM sessions", []).unwrap();
    assert_eq!(exp, time::fmt(later + hq_core::chrono::Duration::days(90)));
    // Past expiry: gone.
    let way_later = later + hq_core::chrono::Duration::days(91);
    assert!(auth::session_user(&c, &token, way_later).unwrap().is_none());
    let n: i64 = db::one(
        &c,
        "SELECT COUNT(*) FROM sessions WHERE user_id = ?1",
        [&uid],
    )
    .unwrap();
    assert_eq!(n, 0);

    // A renewed session sends the cookie again through the router.
    let token = auth::create_session(&c, &uid, None, None).unwrap();
    c.execute(
        "UPDATE sessions SET last_used_at = '2020-01-01T00:00:00Z'",
        [],
    )
    .unwrap();
    let r = app
        .anonymous()
        .with_session(&token)
        .send(Method::GET, "/api/auth/me", None)
        .await;
    assert_eq!(r.status, 200);
    assert_eq!(r.session_cookie().as_deref(), Some(token.as_str()));
    // A disabled person is signed out.
    c.execute(
        "UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = ?1",
        [&uid],
    )
    .unwrap();
    let (s, _) = app
        .anonymous()
        .with_session(&token)
        .get("/api/auth/me")
        .await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn secure_cookie_and_hsts_on_https() {
    let app = app_with(vec![], |c| {
        c.public_url = Some("https://hq.example.org".into())
    })
    .await;
    let r = app.anonymous().send(Method::GET, "/healthz", None).await;
    assert!(r.header("strict-transport-security").is_some());
    let r = app
        .anonymous()
        .send(Method::POST, "/api/auth/logout", Some(json!({})))
        .await;
    assert!(r.header("set-cookie").unwrap().contains("Secure"));
}

#[tokio::test]
async fn invites_work_once_and_expire() {
    let app = app(vec![]).await;
    let owner = app.user(Role::Owner).clone();
    let c = app.conn();
    let inv = auth::create_invite(
        &c,
        &app.state.cfg,
        "new.person@example.org",
        Some("Pat"),
        Role::Staff,
        Some(&owner.id),
    )
    .unwrap();
    assert!(inv.url.ends_with(&format!("/invite/{}", inv.token)));
    // The token itself is not stored.
    let stored: i64 = db::one(
        &c,
        "SELECT COUNT(*) FROM invites WHERE token_hash = ?1",
        [&inv.token],
    )
    .unwrap();
    assert_eq!(stored, 0);

    let (s, b) = app
        .anonymous()
        .get(&format!("/api/auth/invite/{}", inv.token))
        .await;
    assert_eq!(s, 200);
    assert_eq!(b["email"], "new.person@example.org");
    assert_eq!(b["role"], "staff");

    let body = json!({ "token": inv.token, "name": "Pat Doe", "password": "a long password" });
    let (s, b) = app
        .anonymous()
        .post("/api/auth/accept-invite", body.clone())
        .await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["user"]["role"], "staff");
    assert_eq!(b["user"]["name"], "Pat Doe");
    // Single use.
    let (s, _) = app.anonymous().post("/api/auth/accept-invite", body).await;
    assert_eq!(s, 404);
    let (s, _) = app
        .anonymous()
        .get(&format!("/api/auth/invite/{}", inv.token))
        .await;
    assert_eq!(s, 404);

    // Expired.
    let inv = auth::create_invite(
        &c,
        &app.state.cfg,
        "late@example.org",
        None,
        Role::Viewer,
        None,
    )
    .unwrap();
    c.execute(
        "UPDATE invites SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?1",
        [&inv.invite.id],
    )
    .unwrap();
    let (s, _) = app
        .anonymous()
        .post(
            "/api/auth/accept-invite",
            json!({ "token": inv.token, "name": "Late", "password": "a long password" }),
        )
        .await;
    assert_eq!(s, 404);
    // Nobody can be invited as an owner, or twice with an existing email.
    assert!(
        auth::create_invite(&c, &app.state.cfg, "x@example.org", None, Role::Owner, None).is_err()
    );
    assert!(auth::create_invite(
        &c,
        &app.state.cfg,
        "STAFF@example.org",
        None,
        Role::Staff,
        None
    )
    .is_err());
}

#[tokio::test]
async fn one_time_sign_in_links() {
    let app = app(vec![]).await;
    let cand = app.user(Role::Candidate).clone();
    let c = app.conn();
    let link = auth::create_login_link(&c, &app.state.cfg, &cand.id, None, None).unwrap();
    let path = format!("/auth/link/{}", link.token);
    // Opening the link (as a link preview would) only shows a button and does not use it up.
    for _ in 0..2 {
        let r = app.anonymous().send(Method::GET, &path, None).await;
        assert_eq!(r.status, StatusCode::OK);
        assert!(r.session_cookie().is_none());
        assert!(r.text().contains("method=\"post\""), "{}", r.text());
        assert!(r.text().contains("Jane Doe"));
    }
    // The button posts back; no X-HQ-Request header is needed (it is not under /api).
    let r = app
        .anonymous()
        .without_request_header()
        .send(Method::POST, &path, None)
        .await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.header("location").as_deref(), Some("/"));
    let token = r.session_cookie().unwrap();
    let (s, b) = app
        .anonymous()
        .with_session(&token)
        .get("/api/auth/me")
        .await;
    assert_eq!(s, 200);
    assert_eq!(b["user"]["role"], "candidate");
    // What a real browser sends when the page's own button is pressed (Chromium, checked with Playwright).
    let link2 = auth::create_login_link(&c, &app.state.cfg, &cand.id, None, None).unwrap();
    let path2 = format!("/auth/link/{}", link2.token);
    let r = app.anonymous().send(Method::GET, &path2, None).await;
    assert_eq!(r.header("referrer-policy").as_deref(), Some("same-origin"));
    let r = app
        .anonymous()
        .without_request_header()
        .with_header("sec-fetch-site", "same-origin")
        .with_header("origin", "null")
        .send(Method::POST, &path2, None)
        .await;
    assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", r.text());
    assert!(r.session_cookie().is_some());
    // A form on another site may not use a link.
    let link3 = auth::create_login_link(&c, &app.state.cfg, &cand.id, None, None).unwrap();
    let path3 = format!("/auth/link/{}", link3.token);
    for (site, origin) in [("cross-site", "https://evil.example"), ("same-site", "https://other.localhost")] {
        let r = app
            .anonymous()
            .without_request_header()
            .with_header("sec-fetch-site", site)
            .with_header("origin", origin)
            .send(Method::POST, &path3, None)
            .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN);
        assert!(r.session_cookie().is_none());
    }
    let r = app
        .anonymous()
        .without_request_header()
        .with_header("host", "localhost:4300")
        .with_header("origin", "https://evil.example")
        .send(Method::POST, &path3, None)
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    // Used once only.
    let r = app.anonymous().send(Method::POST, &path, None).await;
    assert_eq!(r.status, StatusCode::GONE);
    assert!(r.session_cookie().is_none());
    let r = app.anonymous().send(Method::GET, &path, None).await;
    assert_eq!(r.status, StatusCode::GONE);
    // Expired links do nothing.
    let link = auth::create_login_link(
        &c,
        &app.state.cfg,
        &cand.id,
        None,
        Some(hq_core::chrono::Duration::seconds(-1)),
    )
    .unwrap();
    let r = app
        .anonymous()
        .send(Method::GET, &format!("/auth/link/{}", link.token), None)
        .await;
    assert_eq!(r.status, StatusCode::GONE);
    let r = app
        .anonymous()
        .send(Method::GET, "/auth/link/not-a-real-token", None)
        .await;
    assert_eq!(r.status, StatusCode::GONE);
}

#[tokio::test]
async fn change_password_signs_out_other_browsers() {
    let app = app_empty(vec![]).await;
    let a = setup_owner(&app).await;
    let r = app
        .anonymous()
        .send(
            Method::POST,
            "/api/auth/login",
            Some(json!({ "email": "morgan@example.org", "password": "a long password" })),
        )
        .await;
    let b = r.session_cookie().unwrap();
    let (s, _) = app
        .anonymous()
        .with_session(&a)
        .post(
            "/api/auth/password",
            json!({ "current_password": "wrong", "new_password": "brand new password" }),
        )
        .await;
    assert_eq!(s, 422);
    let (s, _) = app
        .anonymous()
        .with_session(&a)
        .post(
            "/api/auth/password",
            json!({ "current_password": "a long password", "new_password": "brand new password" }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        app.anonymous().with_session(&a).get("/api/auth/me").await.0,
        200
    );
    assert_eq!(
        app.anonymous().with_session(&b).get("/api/auth/me").await.0,
        401
    );
    let (s, _) = app
        .anonymous()
        .post(
            "/api/auth/login",
            json!({ "email": "morgan@example.org", "password": "brand new password" }),
        )
        .await;
    assert_eq!(s, 200);
}

/// Every row of the permission table, through the extractor and `need`, plus the API for the one core route
/// that needs a permission.
#[tokio::test]
async fn permission_rows_through_the_api() {
    let app = app(vec![]).await;
    let table: &[(Perm, [bool; 5])] = &[
        (Perm::ViewMoney, [true, true, true, true, true]),
        (Perm::ViewDonors, [true, true, true, true, false]),
        (Perm::ExportData, [true, true, false, false, false]),
        (Perm::EditFundraising, [true, true, true, false, false]),
        (Perm::UseCallTime, [true, true, true, true, false]),
        (Perm::EditFinance, [true, true, true, false, false]),
        (Perm::ViewInbox, [true, true, true, true, false]),
        (Perm::ReplyInbox, [true, true, true, true, false]),
        (Perm::EditAutomations, [true, true, true, false, false]),
        (Perm::SendBroadcasts, [true, true, true, false, false]),
        (Perm::Approve, [true, true, false, true, false]),
        (Perm::EditSchedule, [true, true, true, true, false]),
        (Perm::UseTeam, [true, true, true, true, false]),
        (Perm::UseAi, [true, true, true, true, false]),
        (Perm::ManagePeople, [true, true, false, false, false]),
        (Perm::ManageConnections, [true, true, false, false, false]),
        (Perm::ManageSettings, [true, true, false, false, false]),
    ];
    assert_eq!(table.len(), Perm::ALL.len());
    for (i, role) in Role::ALL.iter().enumerate() {
        let (s, me) = app.as_role(*role).get("/api/auth/me").await;
        assert_eq!(s, 200);
        let perms: Vec<String> = me["perms"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        for (p, row) in table {
            assert_eq!(
                perms.contains(&p.as_str().to_string()),
                row[i],
                "{role} / {p:?}"
            );
            assert_eq!(app.user(*role).need(*p).is_ok(), row[i], "{role} / {p:?}");
            if !row[i] {
                let e = app.user(*role).need(*p).unwrap_err();
                assert_eq!(e.status(), 403);
                assert!(!e.message().contains('\u{2014}'));
            }
        }
        // PATCH /api/settings/campaign needs ManageSettings.
        let (s, _) = app
            .as_role(*role)
            .patch(
                "/api/settings/campaign",
                json!({ "office": "State Senate" }),
            )
            .await;
        assert_eq!(
            s == 200,
            table[16].1[i],
            "{role} patching the campaign gave {s}"
        );
        // Everyone signed in can read it and their own appearance.
        assert_eq!(
            app.as_role(*role).get("/api/settings/campaign").await.0,
            200
        );
        assert_eq!(
            app.as_role(*role).get("/api/settings/appearance").await.0,
            200
        );
    }
    for path in [
        "/api/auth/me",
        "/api/settings/campaign",
        "/api/settings/appearance",
        "/api/events",
        "/api/notifications",
    ] {
        assert_eq!(app.anonymous().get(path).await.0, 401, "{path}");
    }
    let (s, _) = app
        .anonymous()
        .patch("/api/settings/campaign", json!({ "office": "x" }))
        .await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn campaign_and_appearance_settings() {
    let app = app(vec![]).await;
    let (s, b) = app
        .as_role(Role::Viewer)
        .get("/api/settings/campaign")
        .await;
    assert_eq!(s, 200);
    assert_eq!(b["timezone"], "America/New_York");
    assert_eq!(
        b["disclosure_line"],
        "Hi! You are chatting with the campaign's automated assistant. Reply HUMAN anytime to reach a person."
    );
    assert_eq!(b["disclosure_enabled"], true);
    assert_eq!(b["sample_data"], false);

    let (s, b) = app
        .as_role(Role::Admin)
        .patch(
            "/api/settings/campaign",
            json!({ "state": "ct", "goal_cents": 2500000, "timezone": "America/Denver" }),
        )
        .await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["state"], "CT");
    assert_eq!(b["goal_cents"], 2500000);
    assert_eq!(app.state.settings.tz(), hq_core::chrono_tz::America::Denver);
    let (s, b) = app
        .as_role(Role::Admin)
        .patch("/api/settings/campaign", json!({ "timezone": "Moon/Base" }))
        .await;
    assert_eq!(s, 422);
    assert!(b["error"]["message"]
        .as_str()
        .unwrap()
        .contains("time zone"));
    // The change went into the activity feed.
    let n: i64 = db::one(
        &app.conn(),
        "SELECT COUNT(*) FROM activity WHERE kind = 'settings.campaign.changed'",
        [],
    )
    .unwrap();
    assert_eq!(n, 1);

    let (s, b) = app
        .as_role(Role::Candidate)
        .patch(
            "/api/settings/appearance",
            json!({ "theme": "gray", "text_size": "large", "simple_view": false }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(b["theme"], "gray");
    assert_eq!(b["simple_view"], false);
    let (s, _) = app
        .as_role(Role::Candidate)
        .patch("/api/settings/appearance", json!({ "theme": "neon" }))
        .await;
    assert_eq!(s, 422);
    let (_, b) = app
        .as_role(Role::Candidate)
        .patch("/api/settings/appearance", json!({ "theme": "system" }))
        .await;
    assert_eq!(b["theme"], "auto", "system means auto");
    for theme in ["ocean", "sunset", "flag", "light"] {
        let (s, b) = app
            .as_role(Role::Candidate)
            .patch("/api/settings/appearance", json!({ "theme": theme }))
            .await;
        assert_eq!((s.as_u16(), b["theme"].as_str()), (200, Some(theme)));
    }
    // Another person's appearance is untouched.
    let (_, b) = app
        .as_role(Role::Staff)
        .get("/api/settings/appearance")
        .await;
    assert_eq!(b["theme"], "auto");
}

#[tokio::test]
async fn first_owner_needs_the_setup_code() {
    let app = app_empty(vec![]).await;
    let (_, b) = app.anonymous().get("/api/bootstrap").await;
    assert_eq!(b["setup_code_required"], true);
    for code in ["", "WRONGCODE1"] {
        let (s, b) = app
            .anonymous()
            .post(
                "/api/auth/setup",
                json!({ "name": "Stranger", "email": "stranger@example.net", "password": "a long password", "setup_code": code }),
            )
            .await;
        assert_eq!(s, 422, "{b}");
    }
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM users", []).unwrap();
    assert_eq!(n, 0);
    // The code works typed in lower case with a dash.
    let code = auth::setup_code(&app.state).to_lowercase();
    let typed = format!("{}-{}", &code[..5], &code[5..]);
    let (s, b) = app
        .anonymous()
        .post(
            "/api/auth/setup",
            json!({ "name": "Morgan Lee", "email": "m@example.org", "password": "a long password", "setup_code": typed }),
        )
        .await;
    assert_eq!(s, 200, "{b}");
}
