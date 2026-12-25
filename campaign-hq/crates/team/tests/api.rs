//! API tests for the team module: every route signed out and as each role, the main actions, and the attacks a
//! reviewer would try (injection through filters and sorting, other people's direct messages, escalation).

use axum::http::Method;
use hq_core::approvals::NewApproval;
use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};

async fn team() -> TestApp {
    app(vec![hq_team::module()]).await
}

fn id_of(app: &TestApp, role: Role) -> String {
    app.user(role).id.clone()
}

#[tokio::test]
async fn every_route_needs_sign_in() {
    let app = team().await;
    let anon = app.anonymous();
    for path in [
        "/api/team/ping",
        "/api/team/people",
        "/api/team/people/manage",
        "/api/team/me",
        "/api/team/chat/rooms",
        "/api/team/chat/unread",
        "/api/team/chat/rooms/general/messages",
        "/api/team/tasks",
        "/api/team/approvals",
        "/api/team/approvals/count",
        "/api/team/activity",
        "/api/team/activity/areas",
        "/api/team/data/summary",
        "/api/team/data/export",
        "/api/team/data/jobs",
        "/api/team/data/sample",
    ] {
        let (status, _) = anon.get(path).await;
        assert_eq!(status, 401, "{path} should need sign-in");
    }
    for (path, body) in [
        ("/api/team/people/invite", json!({ "name": "A", "email": "a@example.org", "role": "staff" })),
        ("/api/team/chat/rooms/general/messages", json!({ "body": "hi" })),
        ("/api/team/tasks", json!({ "title": "x" })),
        ("/api/team/approvals", json!({ "title": "x" })),
        ("/api/team/data/sample", json!({ "on": true })),
    ] {
        let (status, _) = anon.post(path, body).await;
        assert_eq!(status, 401, "POST {path} should need sign-in");
    }
}

#[tokio::test]
async fn viewers_see_the_team_list_but_nothing_else() {
    let app = team().await;
    let viewer = app.as_role(Role::Viewer);
    let (status, body) = viewer.get("/api/team/people").await;
    assert_eq!(status, 200);
    let first = &body["items"][0];
    // Exactly the keys the contract names: never an email.
    let mut keys: Vec<&str> = first.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["id", "last_seen_at", "name", "online", "role", "title", "tone"]);
    assert_eq!(body["items"][0]["role"], "owner");
    for path in [
        "/api/team/people/manage",
        "/api/team/chat/rooms",
        "/api/team/chat/rooms/general/messages",
        "/api/team/tasks",
        "/api/team/approvals",
        "/api/team/activity",
        "/api/team/data/summary",
        "/api/team/data/export",
        "/api/team/data/jobs",
    ] {
        let (status, _) = viewer.get(path).await;
        assert_eq!(status, 403, "a viewer should not reach {path}");
    }
    let (status, _) = viewer
        .post("/api/team/chat/rooms/general/messages", json!({ "body": "hi" }))
        .await;
    assert_eq!(status, 403);
    // A viewer has their own profile.
    let (status, me) = viewer.get("/api/team/me").await;
    assert_eq!(status, 200);
    assert_eq!(me["role"], "viewer");
    assert!(me.get("password_hash").is_none());
}

#[tokio::test]
async fn non_get_requests_need_the_header() {
    let app = team().await;
    let (status, _) = app
        .as_role(Role::Staff)
        .without_request_header()
        .post("/api/team/tasks", json!({ "title": "x" }))
        .await;
    assert!(status == 403 || status == 400, "got {status}");
}

#[tokio::test]
async fn invites_roles_disable_remove_and_links() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let admin = app.as_role(Role::Admin);
    let staff = app.as_role(Role::Staff);

    // Staff cannot manage people.
    let (status, _) = staff
        .post("/api/team/people/invite", json!({ "name": "Pat Lee", "email": "pat@example.org", "role": "staff" }))
        .await;
    assert_eq!(status, 403);

    let (status, body) = admin
        .post("/api/team/people/invite", json!({ "name": "Pat Lee", "email": "pat@example.org", "role": "staff" }))
        .await;
    assert_eq!(status, 200, "{body}");
    let url = body["url"].as_str().unwrap().to_string();
    assert!(url.contains("/invite/"));
    let token = url.rsplit('/').next().unwrap().to_string();
    // The token never shows up in the manage list.
    let (_, list) = admin.get("/api/team/people/manage").await;
    assert_eq!(list["invites"].as_array().unwrap().len(), 1);
    assert!(!list.to_string().contains(&token));
    // Owners cannot be invited, and a bad role is refused.
    let (status, _) = admin
        .post("/api/team/people/invite", json!({ "name": "X", "email": "x@example.org", "role": "owner" }))
        .await;
    assert_eq!(status, 422);
    let (status, _) = admin
        .post("/api/team/people/invite", json!({ "name": "X", "email": "x@example.org", "role": "king" }))
        .await;
    assert_eq!(status, 422);

    // Accepting the invite (core route) makes the account.
    let reply = app
        .anonymous()
        .send(
            Method::POST,
            "/api/auth/accept-invite",
            Some(json!({ "token": token, "name": "Pat Lee", "password": "a long password" })),
        )
        .await;
    assert_eq!(reply.status, 200, "{}", reply.text());
    let (_, people) = owner.get("/api/team/people").await;
    let pat = people["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Pat Lee")
        .unwrap()
        .clone();
    let pat_id = pat["id"].as_str().unwrap().to_string();

    // Admin changes Pat's role and title.
    let (status, body) = admin
        .patch(&format!("/api/team/people/{pat_id}"), json!({ "role": "admin", "title": "Field director" }))
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["person"]["role"], "admin");

    // Nobody changes their own role; admins cannot touch owners or make owners.
    let (status, _) = admin
        .patch(&format!("/api/team/people/{}", id_of(&app, Role::Admin)), json!({ "role": "owner" }))
        .await;
    assert_eq!(status, 403);
    let (status, _) = admin
        .patch(&format!("/api/team/people/{pat_id}"), json!({ "role": "owner" }))
        .await;
    assert_eq!(status, 403);
    let owner_id = id_of(&app, Role::Owner);
    for (m, p) in [
        (Method::POST, format!("/api/team/people/{owner_id}/disable")),
        (Method::POST, format!("/api/team/people/{owner_id}/link")),
        (Method::DELETE, format!("/api/team/people/{owner_id}")),
        (Method::PATCH, format!("/api/team/people/{owner_id}")),
    ] {
        let body = if m == Method::PATCH { Some(json!({ "role": "staff" })) } else { None };
        let reply = admin.send(m.clone(), &p, body).await;
        assert_eq!(reply.status, 403, "{m} {p}: {}", reply.text());
    }
    // The last owner cannot be demoted by another owner either... there is only one owner, and they cannot change
    // themselves.
    let (status, _) = owner
        .patch(&format!("/api/team/people/{owner_id}"), json!({ "role": "admin" }))
        .await;
    assert_eq!(status, 403);
    let (status, _) = owner.post(&format!("/api/team/people/{owner_id}/disable"), json!({})).await;
    assert_eq!(status, 403);

    // A new sign-in link for Pat.
    let (status, body) = admin.post(&format!("/api/team/people/{pat_id}/link"), json!({})).await;
    assert_eq!(status, 200);
    assert!(body["url"].as_str().unwrap().contains("/auth/link/"));

    // Disable signs Pat out; enable gives access back; remove deletes and unassigns tasks.
    let pat_client = app.as_user(&pat_id);
    let (status, _) = pat_client.get("/api/team/me").await;
    assert_eq!(status, 200);
    let (status, _) = admin.post(&format!("/api/team/people/{pat_id}/disable"), json!({})).await;
    assert_eq!(status, 200);
    let (status, _) = pat_client.get("/api/team/me").await;
    assert_eq!(status, 401);
    let (_, people) = owner.get("/api/team/people").await;
    assert!(!people.to_string().contains("Pat Lee"));
    let (status, _) = admin.post(&format!("/api/team/people/{pat_id}/enable"), json!({})).await;
    assert_eq!(status, 200);
    let (_, task) = owner
        .post("/api/team/tasks", json!({ "title": "Knock doors", "assignee_id": pat_id }))
        .await;
    let (status, _) = admin.delete(&format!("/api/team/people/{pat_id}")).await;
    assert_eq!(status, 200);
    let (_, t) = owner.get(&format!("/api/team/tasks/{}", task["id"].as_str().unwrap())).await;
    assert!(t["assignee_id"].is_null());
    let (status, _) = admin.delete(&format!("/api/team/people/{pat_id}")).await;
    assert_eq!(status, 404);

    // Revoking an invite.
    let (_, body) = admin
        .post("/api/team/people/invite", json!({ "name": "Sam", "email": "sam@example.org", "role": "viewer" }))
        .await;
    let inv = body["invite"]["id"].as_str().unwrap().to_string();
    let (status, _) = admin.delete(&format!("/api/team/people/invites/{inv}")).await;
    assert_eq!(status, 200);
    let (status, _) = admin.delete(&format!("/api/team/people/invites/{inv}")).await;
    assert_eq!(status, 409);

    // Activity has plain lines for all of it.
    let (_, feed) = owner.get("/api/team/activity?area=team").await;
    let text = feed.to_string();
    assert!(text.contains("Riley invited Pat Lee as a staff"), "{text}");
    assert!(text.contains("Riley removed Pat Lee from the team"));
}

#[tokio::test]
async fn profile_changes() {
    let app = team().await;
    let staff = app.as_role(Role::Staff);
    let (status, me) = staff
        .patch("/api/team/me", json!({ "name": "Casey B. Brooks", "title": "Digital", "tone": "mint", "simple_view": true }))
        .await;
    assert_eq!(status, 200, "{me}");
    assert_eq!(me["tone"], "mint");
    assert_eq!(me["simple_view"], 1);
    let (status, _) = staff.patch("/api/team/me", json!({ "tone": "red;x" })).await;
    assert_eq!(status, 422);
    let (status, _) = staff.patch("/api/team/me", json!({ "name": "" })).await;
    assert_eq!(status, 422);
    let (status, _) = staff.patch("/api/team/me", json!({})).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn chat_rooms_messages_mentions_and_privacy() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let staff = app.as_role(Role::Staff);
    let cand = app.as_role(Role::Candidate);
    let admin = app.as_role(Role::Admin);
    let cand_id = id_of(&app, Role::Candidate);

    let mut events = app.state.bus.subscribe();
    let (status, msg) = owner
        .post("/api/team/chat/rooms/general/messages", json!({ "body": "Morning all. @Jane the mailer proof is in." }))
        .await;
    assert_eq!(status, 200, "{msg}");
    assert_eq!(msg["mentions"], json!([cand_id]));
    assert_eq!(msg["mine"], true);
    // A bell line for Jane, and team.chat.new with ids only.
    let mut saw_chat = false;
    while let Ok(ev) = events.try_recv() {
        if ev.topic == "team.chat.new" {
            saw_chat = true;
            assert!(!ev.data.to_string().contains("mailer"));
        }
    }
    assert!(saw_chat);
    let (_, notes) = cand.get("/api/notifications").await;
    assert!(notes.to_string().contains("Morgan mentioned you in Everyone"), "{notes}");

    // Unread counts.
    let (_, unread) = staff.get("/api/team/chat/unread").await;
    assert_eq!(unread["rooms"]["general"], 1);
    let (_, rooms) = staff.get("/api/team/chat/rooms").await;
    assert_eq!(rooms["items"][0]["room"], "general");
    assert_eq!(rooms["items"][0]["unread"], 1);
    assert_eq!(rooms["items"][0]["last"]["by"], "Morgan");
    staff.post("/api/team/chat/rooms/general/read", json!({})).await;
    let (_, unread) = staff.get("/api/team/chat/unread").await;
    assert_eq!(unread["total"], 0);

    // Replies must be in the same room; edit and delete only your own.
    let mid = msg["id"].as_str().unwrap().to_string();
    let (status, reply) = staff
        .post("/api/team/chat/rooms/general/messages", json!({ "body": "On it", "reply_to": mid }))
        .await;
    assert_eq!(status, 200);
    assert_eq!(reply["reply"]["user_name"], "Morgan Lee");
    let (status, _) = staff.patch(&format!("/api/team/chat/messages/{mid}"), json!({ "body": "hacked" })).await;
    assert_eq!(status, 403);
    let (status, _) = staff.delete(&format!("/api/team/chat/messages/{mid}")).await;
    assert_eq!(status, 403);
    let (status, edited) = owner.patch(&format!("/api/team/chat/messages/{mid}"), json!({ "body": "Morning all." })).await;
    assert_eq!(status, 200);
    assert!(edited["edited_at"].is_string());
    let rid = reply["id"].as_str().unwrap().to_string();
    let (status, _) = staff.delete(&format!("/api/team/chat/messages/{rid}")).await;
    assert_eq!(status, 200);
    let (_, list) = owner.get("/api/team/chat/rooms/general/messages").await;
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[1]["deleted"], true);
    assert_eq!(items[1]["body"], "");

    // Direct messages: only the two people.
    let a = id_of(&app, Role::Staff);
    let b = id_of(&app, Role::Candidate);
    let room = if a < b { format!("dm:{a}:{b}") } else { format!("dm:{b}:{a}") };
    let (status, _) = staff
        .post(&format!("/api/team/chat/rooms/{room}/messages"), json!({ "body": "Private note for Jane" }))
        .await;
    assert_eq!(status, 200);
    let (status, _) = admin.get(&format!("/api/team/chat/rooms/{room}/messages")).await;
    assert_eq!(status, 404, "a third person cannot read a direct message");
    let (status, _) = admin
        .post(&format!("/api/team/chat/rooms/{room}/messages"), json!({ "body": "sneaky" }))
        .await;
    assert_eq!(status, 404);
    let (status, dm) = cand.get(&format!("/api/team/chat/rooms/{room}/messages")).await;
    assert_eq!(status, 200);
    assert_eq!(dm["title"], "Casey Brooks");
    let (_, notes) = cand.get("/api/notifications").await;
    assert!(notes.to_string().contains("New message from Casey"));
    // The admin's room list never shows someone else's direct message.
    let (_, rooms) = admin.get("/api/team/chat/rooms").await;
    assert!(!rooms.to_string().contains("Private note"));

    // Threads on a thing keep their title and link.
    let (status, t) = staff
        .post(
            "/api/team/chat/rooms/thread:flow:flw_01abc/messages",
            json!({ "body": "Is the match copy approved?", "title": "Year-end match flow", "href": "/automations/flows/flw_01abc" }),
        )
        .await;
    assert_eq!(status, 200, "{t}");
    let (_, thread) = owner.get("/api/team/chat/rooms/thread:flow:flw_01abc/messages").await;
    assert_eq!(thread["title"], "Year-end match flow");
    assert_eq!(thread["href"], "/automations/flows/flw_01abc");
    let (status, _) = staff
        .post("/api/team/chat/rooms/thread:flow:x2/messages", json!({ "body": "x", "href": "https://evil.example" }))
        .await;
    assert_eq!(status, 422);
    // Bad room names and an empty message.
    for room in ["dm:usr_x:usr_y", "thread:flow:x';--", "nope"] {
        let (status, _) = owner.get(&format!("/api/team/chat/rooms/{}/messages", room.replace('\'', "%27").replace(';', "%3B"))).await;
        assert_eq!(status, 422, "{room}");
    }
    let (status, _) = owner.post("/api/team/chat/rooms/general/messages", json!({ "body": "   " })).await;
    assert_eq!(status, 422);
    // A reply to a message from another room is refused.
    let tid = t["id"].as_str().unwrap();
    let (status, _) = owner
        .post("/api/team/chat/rooms/general/messages", json!({ "body": "x", "reply_to": tid }))
        .await;
    assert_eq!(status, 422);
    // Text that looks like HTML is stored as text (the screens escape it).
    let (_, m) = owner
        .post("/api/team/chat/rooms/general/messages", json!({ "body": "<img src=x onerror=alert(1)>" }))
        .await;
    assert_eq!(m["body"], "<img src=x onerror=alert(1)>");
}

#[tokio::test]
async fn chat_paging() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    for i in 0..7 {
        owner
            .post("/api/team/chat/rooms/general/messages", json!({ "body": format!("message {i}") }))
            .await;
    }
    let (_, page) = owner.get("/api/team/chat/rooms/general/messages?limit=5").await;
    assert_eq!(page["items"].as_array().unwrap().len(), 5);
    assert_eq!(page["items"][4]["body"], "message 6");
    let next = page["next"].as_str().unwrap().to_string();
    let (_, older) = owner
        .get(&format!("/api/team/chat/rooms/general/messages?limit=5&before={}", next.replace('|', "%7C")))
        .await;
    let items = older["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["body"], "message 0");
    assert!(older["next"].is_null());
}

#[tokio::test]
async fn tasks_list_board_assign_and_filters() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let staff = app.as_role(Role::Staff);
    let staff_id = id_of(&app, Role::Staff);

    let (status, t) = owner
        .post(
            "/api/team/tasks",
            json!({ "title": "Order yard signs", "assignee_id": staff_id, "due_date": "2026-01-02", "priority": 2,
                    "ref_type": "flow", "ref_id": "flw_01abc" }),
        )
        .await;
    assert_eq!(status, 200, "{t}");
    assert_eq!(t["assignee_name"], "Casey Brooks");
    assert_eq!(t["overdue"], true);
    let (_, notes) = staff.get("/api/notifications").await;
    assert!(notes.to_string().contains("Morgan gave you a task: Order yard signs"));
    let id = t["id"].as_str().unwrap().to_string();

    let (status, _) = owner.post("/api/team/tasks", json!({ "title": "  " })).await;
    assert_eq!(status, 422);
    let (status, _) = owner.post("/api/team/tasks", json!({ "title": "x", "due_date": "tomorrow" })).await;
    assert_eq!(status, 422);
    let (status, _) = owner.post("/api/team/tasks", json!({ "title": "x", "priority": 9 })).await;
    assert_eq!(status, 422);
    let (status, _) = owner.post("/api/team/tasks", json!({ "title": "x", "assignee_id": "usr_nobody" })).await;
    assert_eq!(status, 422);
    owner.post("/api/team/tasks", json!({ "title": "Draft the debate prep memo" })).await;

    let (_, mine) = staff.get("/api/team/tasks?assignee=me").await;
    assert_eq!(mine["items"].as_array().unwrap().len(), 1);
    assert_eq!(mine["counts"]["mine"], 1);
    assert_eq!(mine["counts"]["overdue"], 1);
    let (_, overdue) = staff.get("/api/team/tasks?due=overdue").await;
    assert_eq!(overdue["items"].as_array().unwrap().len(), 1);
    let (_, search) = staff.get("/api/team/tasks?q=debate").await;
    assert_eq!(search["items"][0]["title"], "Draft the debate prep memo");
    // Injection attempts through search and sorting change nothing.
    let (status, s) = staff.get("/api/team/tasks?q=%25'%20OR%201%3D1%20--").await;
    assert_eq!(status, 200);
    assert_eq!(s["items"].as_array().unwrap().len(), 0);
    let (status, _) = staff.get("/api/team/tasks?sort=title;DROP%20TABLE%20tasks").await;
    assert_eq!(status, 422);
    let (status, _) = staff.get("/api/team/tasks?status=x").await;
    assert_eq!(status, 422);

    // Move on the board, then finish it.
    let (status, moved) = staff.patch(&format!("/api/team/tasks/{id}"), json!({ "status": "doing", "sort": -5.0 })).await;
    assert_eq!(status, 200, "{moved}");
    assert_eq!(moved["status"], "doing");
    let (_, done) = staff.patch(&format!("/api/team/tasks/{id}"), json!({ "status": "done" })).await;
    assert!(done["done_at"].is_string());
    assert_eq!(done["overdue"], false);
    let (_, cleared) = staff.patch(&format!("/api/team/tasks/{id}"), json!({ "assignee_id": null, "due_date": null })).await;
    assert!(cleared["assignee_id"].is_null());
    let (_, open) = staff.get("/api/team/tasks").await;
    assert_eq!(open["items"].as_array().unwrap().len(), 1);
    let (_, all) = staff.get("/api/team/tasks?status=all&sort=priority").await;
    assert_eq!(all["items"].as_array().unwrap().len(), 2);

    // Deleting: the candidate did not make it and does not have it.
    let cand = app.as_role(Role::Candidate);
    let (status, _) = cand.delete(&format!("/api/team/tasks/{id}")).await;
    assert_eq!(status, 403);
    let (status, _) = owner.delete(&format!("/api/team/tasks/{id}")).await;
    assert_eq!(status, 200);
    let (status, _) = owner.get(&format!("/api/team/tasks/{id}")).await;
    assert_eq!(status, 404);

    let (_, feed) = owner.get("/api/team/activity?area=team&q=task").await;
    let text = feed.to_string();
    assert!(text.contains("Morgan added a task for Casey: Order yard signs"), "{text}");
    assert!(text.contains("Casey finished the task: Order yard signs"));
}

#[tokio::test]
async fn task_reminders_once_a_day() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let staff_id = id_of(&app, Role::Staff);
    owner
        .post("/api/team/tasks", json!({ "title": "File the report", "assignee_id": staff_id, "due_date": "2026-12-20" }))
        .await;
    // 7 am in New York: too early.
    let early = chrono::DateTime::parse_from_rfc3339("2026-12-20T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
    assert_eq!(hq_team::tasks::send_reminders(&app.state, early).await.unwrap(), 0);
    let later = chrono::DateTime::parse_from_rfc3339("2026-12-20T15:00:00Z").unwrap().with_timezone(&chrono::Utc);
    assert_eq!(hq_team::tasks::send_reminders(&app.state, later).await.unwrap(), 1);
    assert_eq!(hq_team::tasks::send_reminders(&app.state, later).await.unwrap(), 0);
    let (_, notes) = app.as_role(Role::Staff).get("/api/notifications").await;
    assert!(notes.to_string().contains("Due today: File the report"));
}

#[tokio::test]
async fn approvals_decide_and_queue_the_job() {
    let app = team().await;
    let staff_id = id_of(&app, Role::Staff);
    let for_cand = hq_core::approvals::request(
        &app.state,
        NewApproval {
            kind: "broadcast".into(),
            title: "Year-end match broadcast".into(),
            summary: Some("Goes to 1,240 people tomorrow at 10 am".into()),
            preview: json!({ "text": "Hi {{first_name}}, every gift is matched until midnight." }),
            requested_by: Some(staff_id.clone()),
            for_role: Some(Role::Candidate),
            on_approve_job: Some("test.approved".into()),
            job_payload: json!({ "broadcast_id": "brd_1" }),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let staff = app.as_role(Role::Staff);
    let cand = app.as_role(Role::Candidate);
    let admin = app.as_role(Role::Admin);
    let (status, list) = staff.get("/api/team/approvals?status=pending").await;
    assert_eq!(status, 200);
    let a = &list["items"][0];
    for key in ["id", "kind", "title", "summary", "preview", "requested_by_name", "requested_at", "for_role"] {
        assert!(a.get(key).is_some(), "missing {key}");
    }
    assert_eq!(a["requested_by_name"], "Casey Brooks");
    assert_eq!(a["can_decide"], false);
    let (_, list) = cand.get("/api/team/approvals?for=me").await;
    assert_eq!(list["items"][0]["can_decide"], true);
    let (_, c) = cand.get("/api/team/approvals/count").await;
    assert_eq!(c["for_me"], 1);
    let (_, c) = admin.get("/api/team/approvals/count").await;
    assert_eq!(c["for_me"], 0);

    // Staff cannot decide; an admin cannot decide one meant for the candidate.
    let (status, _) = staff
        .post(&format!("/api/team/approvals/{for_cand}/decide"), json!({ "decision": "approve" }))
        .await;
    assert_eq!(status, 403);
    let (status, _) = admin
        .post(&format!("/api/team/approvals/{for_cand}/decide"), json!({ "decision": "approve" }))
        .await;
    assert_eq!(status, 403);
    let (status, _) = cand
        .post(&format!("/api/team/approvals/{for_cand}/decide"), json!({ "decision": "maybe" }))
        .await;
    assert_eq!(status, 422);
    let (status, decided) = cand
        .post(&format!("/api/team/approvals/{for_cand}/decide"), json!({ "decision": "approve", "note": "Looks good" }))
        .await;
    assert_eq!(status, 200, "{decided}");
    assert_eq!(decided["status"], "approved");
    assert_eq!(decided["note"], "Looks good");
    let (status, _) = cand
        .post(&format!("/api/team/approvals/{for_cand}/decide"), json!({ "decision": "decline" }))
        .await;
    assert_eq!(status, 409);
    // The job named on the approval was queued with the payload, the approval id and who decided.
    let job: (String, String) = app
        .conn()
        .query_row("SELECT kind, payload FROM jobs WHERE kind = 'test.approved'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    let payload: Value = serde_json::from_str(&job.1).unwrap();
    assert_eq!(payload["broadcast_id"], "brd_1");
    assert_eq!(payload["approval_id"], for_cand.as_str());
    assert_eq!(payload["decided_by"], id_of(&app, Role::Candidate).as_str());
    // The person who asked is told.
    let (_, notes) = staff.get("/api/notifications").await;
    assert!(notes.to_string().contains("Jane approved year-end match broadcast") || notes.to_string().contains("Jane approved Year-end match broadcast"), "{notes}");
    let (_, decided_list) = staff.get("/api/team/approvals?status=decided").await;
    assert_eq!(decided_list["items"].as_array().unwrap().len(), 1);
    let (status, _) = staff.get("/api/team/approvals?status=everything").await;
    assert_eq!(status, 422);

    // A teammate asks for a yes; they can take it back; someone else cannot.
    let (status, asked) = staff
        .post("/api/team/approvals", json!({ "title": "Statement on the school budget", "text": "We stand with teachers.", "for_role": "candidate" }))
        .await;
    assert_eq!(status, 200, "{asked}");
    assert_eq!(asked["kind"], "custom");
    assert_eq!(asked["preview"]["text"], "We stand with teachers.");
    let aid = asked["id"].as_str().unwrap().to_string();
    let (status, _) = cand.post(&format!("/api/team/approvals/{aid}/cancel"), json!({})).await;
    assert_eq!(status, 403);
    let (status, _) = staff.post(&format!("/api/team/approvals/{aid}/cancel"), json!({})).await;
    assert_eq!(status, 200);
    let (status, _) = staff.post(&format!("/api/team/approvals/{aid}/cancel"), json!({})).await;
    assert_eq!(status, 409);
    let (status, _) = staff.post("/api/team/approvals", json!({ "title": "x", "for_role": "king" })).await;
    assert_eq!(status, 422);
}

#[tokio::test]
async fn activity_filters_and_paging() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let staff = app.as_role(Role::Staff);
    for i in 0..4 {
        staff.post("/api/team/tasks", json!({ "title": format!("Task {i}") })).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    audit::log(&app.state, None, "actblue.sync.done", "ActBlue sent 12 new gifts", None, json!({})).await.unwrap();
    let (_, page) = owner.get("/api/team/activity?limit=3").await;
    assert_eq!(page["items"].as_array().unwrap().len(), 3);
    assert_eq!(page["items"][0]["area_label"], "ActBlue");
    let next = page["next"].as_str().unwrap().replace('|', "%7C");
    let (_, rest) = owner.get(&format!("/api/team/activity?limit=3&cursor={next}")).await;
    assert_eq!(rest["items"].as_array().unwrap().len(), 2);
    let (_, sys) = owner.get("/api/team/activity?actor=system").await;
    assert_eq!(sys["items"].as_array().unwrap().len(), 1);
    let (_, by) = owner.get(&format!("/api/team/activity?actor={}", id_of(&app, Role::Staff))).await;
    assert_eq!(by["items"].as_array().unwrap().len(), 4);
    let (_, areas) = owner.get("/api/team/activity/areas").await;
    assert!(areas.to_string().contains("\"label\":\"Team\""));
    let (status, _) = owner.get("/api/team/activity?area=team'--").await;
    assert_eq!(status, 422);
    let (status, none) = owner.get("/api/team/activity?q=%25%27%20OR%201=1").await;
    assert_eq!(status, 200);
    assert_eq!(none["items"].as_array().unwrap().len(), 0);
    let (status, _) = owner.get("/api/team/activity?from=2026-12-31&to=2026-12-01").await;
    assert_eq!(status, 422);
    let (_, today) = owner.get("/api/team/activity?from=2000-01-01").await;
    assert_eq!(today["items"].as_array().unwrap().len(), 5);
}

#[tokio::test]
async fn data_export_backup_jobs_and_sample() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let staff = app.as_role(Role::Staff);
    app.state.secrets.set("actblue.client_secret", "very-secret-value").await.unwrap();
    owner.post("/api/team/tasks", json!({ "title": "=HYPERLINK(\"http://x\")" })).await;

    let (status, _) = staff.get("/api/team/data/export").await;
    assert_eq!(status, 403);
    let reply = owner.send(Method::GET, "/api/team/data/export", None).await;
    assert_eq!(reply.status, 200);
    assert_eq!(reply.header("content-type").as_deref(), Some("application/zip"));
    assert!(reply.header("content-disposition").unwrap().contains(".zip"));
    let text = String::from_utf8_lossy(&reply.body).to_string();
    assert!(text.contains("campaign-hq-export/tasks.csv"));
    assert!(text.contains("campaign-hq-export/users.csv"));
    assert!(!text.contains("campaign-hq-export/secrets.csv"));
    assert!(!text.contains("campaign-hq-export/sessions.csv"));
    assert!(!text.contains("password_hash"));
    assert!(!text.contains("very-secret-value"));
    assert!(text.contains("'=HYPERLINK"), "formulas are defused");

    let reply = owner.send(Method::GET, "/api/settings/backup", None).await;
    assert_eq!(reply.status, 200);
    assert!(reply.body.starts_with(b"SQLite format 3\0"));
    // The backup opens and has the task.
    let dir = tempfile_dir();
    let path = dir.join("b.sqlite");
    std::fs::write(&path, &reply.body).unwrap();
    let c = rusqlite::Connection::open(&path).unwrap();
    let n: i64 = c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    let _ = std::fs::remove_dir_all(&dir);

    // Jobs: a failed one shows with a plain label and can be retried.
    let jid = app.state.jobs.enqueue("nobody.handles.this", json!({ "token": "abc" })).await.unwrap();
    app.conn()
        .execute("UPDATE jobs SET status = 'failed', last_error = 'ActBlue said no' WHERE id = ?1", [&jid])
        .unwrap();
    let (status, jobs) = owner.get("/api/team/data/jobs?status=failed").await;
    assert_eq!(status, 200);
    assert_eq!(jobs["items"][0]["last_error"], "ActBlue said no");
    assert_eq!(jobs["items"][0]["label"], "Nobody handles this");
    assert!(!jobs.to_string().contains("abc"), "payloads are not sent");
    let (status, _) = staff.get("/api/team/data/jobs").await;
    assert_eq!(status, 403);
    let (status, _) = owner.post(&format!("/api/team/data/jobs/{jid}/retry"), json!({})).await;
    assert_eq!(status, 200);
    let (status, _) = owner.post(&format!("/api/team/data/jobs/{jid}/retry"), json!({})).await;
    assert_eq!(status, 409);
    let (status, _) = owner.post(&format!("/api/team/data/jobs/{jid}/cancel"), json!({})).await;
    assert_eq!(status, 200);
    let (status, _) = owner.post("/api/team/data/jobs/job_nothing/retry", json!({})).await;
    assert_eq!(status, 404);

    // Sample data on and off.
    let (status, s) = owner.post("/api/team/data/sample", json!({ "on": true })).await;
    assert_eq!(status, 200, "{s}");
    let (_, s) = owner.get("/api/team/data/sample").await;
    assert_eq!(s["on"], true);
    let (_, s) = owner.post("/api/team/data/sample", json!({ "on": false })).await;
    assert_eq!(s["on"], false);
    let (status, _) = staff.post("/api/team/data/sample", json!({ "on": true })).await;
    assert_eq!(status, 403);

    let (status, sum) = owner.get("/api/team/data/summary").await;
    assert_eq!(status, 200);
    assert!(sum["db_bytes"].as_i64().unwrap() > 0);
    assert_eq!(sum["groups"][0]["count"], 5);
}

fn tempfile_dir() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("hq-team-test-{}", ids::short_code(10)));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test]
async fn viewers_get_no_todos_or_messages_and_a_read_mention_leaves_the_bell() {
    let app = team().await;
    let (owner, staff) = (app.as_role(Role::Owner), app.as_role(Role::Staff));
    let (boss, viewer) = (id_of(&app, Role::Owner), id_of(&app, Role::Viewer));
    let me = id_of(&app, Role::Staff);
    let (st, v) = staff.post("/api/team/tasks", json!({ "title": "Flyers", "assignee_id": viewer })).await;
    assert_eq!(st, 422, "{v}");
    let (_, rooms) = staff.get("/api/team/chat/rooms").await;
    assert!(!rooms.to_string().contains(&viewer), "{rooms}");
    let mut pair = [me.clone(), viewer.clone()];
    pair.sort();
    let (st, v) = staff.post(&format!("/api/team/chat/rooms/dm:{}:{}/messages", pair[0], pair[1]), json!({ "body": "hi" })).await;
    assert_eq!(st, 422, "{v}");

    let (st, v) = staff.post("/api/team/chat/rooms/general/messages", json!({ "body": "look", "mentions": [boss] })).await;
    assert_eq!(st, 200, "{v}");
    let unread = |id: String| {
        let db = app.state.db.clone();
        async move {
            db.call(move |c| Ok(c.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM notifications n WHERE n.user_id = ?1 AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id)",
                [id], |r| r.get(0))?)).await.unwrap()
        }
    };
    assert_eq!(unread(boss.clone()).await, 1);
    owner.post("/api/team/chat/rooms/general/read", json!({})).await;
    assert_eq!(unread(boss.clone()).await, 0);
}
