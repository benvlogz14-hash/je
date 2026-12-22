//! Home's board: your own to-dos, sending a to-do or an announcement to the candidate, and read receipts.

use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};

async fn home() -> TestApp {
    app(vec![hq_home::module()]).await
}

#[tokio::test]
async fn board_routes_need_sign_in() {
    let app = home().await;
    let anon = app.anonymous();
    for path in [
        "/api/home/todos",
        "/api/home/announcements",
        "/api/home/send/options",
    ] {
        assert_eq!(anon.get(path).await.0, 401, "{path}");
    }
    assert_eq!(
        anon.post("/api/home/todos", json!({ "title": "x" }))
            .await
            .0,
        401
    );
    assert_eq!(
        anon.post("/api/home/announcements", json!({ "headline": "x" }))
            .await
            .0,
        401
    );
}

#[tokio::test]
async fn everyone_keeps_their_own_list_and_only_ticks_their_own() {
    let app = home().await;
    for role in [Role::Owner, Role::Staff, Role::Candidate, Role::Viewer] {
        let c = app.as_role(role);
        let (s, t) = c.post("/api/home/todos", json!({ "title": "Mine", "due_date": "2026-12-24", "due_time": "09:30", "priority": 1 })).await;
        assert_eq!(s, 200, "{role:?}: {t}");
        assert_eq!(t["assignee_id"], app.user(role).id.as_str());
        assert_eq!(t["due_time"], "09:30");
        let (_, list) = c.get("/api/home/todos").await;
        assert_eq!(
            list["items"].as_array().unwrap().len(),
            1,
            "{role:?} sees only their own"
        );
    }
    // Someone else's to-do can't be ticked.
    let (_, list) = app.as_role(Role::Candidate).get("/api/home/todos").await;
    let id = list["items"][0]["id"].as_str().unwrap().to_string();
    let (s, _) = app
        .as_role(Role::Viewer)
        .patch(&format!("/api/home/todos/{id}"), json!({ "done": true }))
        .await;
    assert_eq!(s, 403);
    let (s, t) = app
        .as_role(Role::Candidate)
        .patch(&format!("/api/home/todos/{id}"), json!({ "done": true }))
        .await;
    assert_eq!(s, 200);
    assert_eq!(t["done"], true);
    // A time needs a day, and a time looks like 14:30.
    let c = app.as_role(Role::Staff);
    assert_eq!(
        c.post(
            "/api/home/todos",
            json!({ "title": "x", "due_time": "09:30" })
        )
        .await
        .0,
        422
    );
    assert_eq!(
        c.post(
            "/api/home/todos",
            json!({ "title": "x", "due_date": "2026-12-24", "due_time": "9am" })
        )
        .await
        .0,
        422
    );
    assert_eq!(
        c.post("/api/home/todos", json!({ "title": "   " })).await.0,
        422
    );
}

#[tokio::test]
async fn the_candidate_and_viewers_cannot_send_to_others() {
    let app = home().await;
    for role in [Role::Candidate, Role::Viewer] {
        let c = app.as_role(role);
        assert_eq!(c.get("/api/home/send/options").await.0, 403, "{role:?}");
        assert_eq!(
            c.post("/api/home/send/todo", json!({ "title": "Do this" }))
                .await
                .0,
            403,
            "{role:?}"
        );
        let (s, _) = c
            .post(
                "/api/home/announcements",
                json!({ "headline": "Hi", "audience": "team" }),
            )
            .await;
        assert_eq!(s, 403, "{role:?}");
        let (_, a) = c.get("/api/home/announcements").await;
        assert_eq!(a["can_send"], false);
    }
}

#[tokio::test]
async fn staff_send_the_candidate_a_todo_they_can_tick() {
    let app = home().await;
    let staff = app.as_role(Role::Staff);
    let (s, o) = staff.get("/api/home/send/options").await;
    assert_eq!(s, 200);
    assert_eq!(o["candidate"]["id"], app.user(Role::Candidate).id.as_str());
    assert!(o["candidate"]["first_name"].as_str().unwrap().len() > 0);
    let (s, t) = staff.post("/api/home/send/todo", json!({ "title": "Sign the cards", "notes": "On the desk", "due_date": "2026-12-24", "due_time": "16:00", "priority": 2 })).await;
    assert_eq!(s, 200, "{t}");
    let id = t["id"].as_str().unwrap().to_string();
    let cand = app.as_role(Role::Candidate);
    let (_, list) = cand.get("/api/home/todos").await;
    let mine = &list["items"][0];
    assert_eq!(mine["id"], id.as_str());
    assert_eq!(mine["sent_by_other"], true);
    // The candidate hears about it under the bell; the sender hears when it is done.
    let bell: i64 = app
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND kind = 'team'",
            [app.user(Role::Candidate).id.as_str()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(bell, 1);
    let (s, _) = cand
        .patch(&format!("/api/home/todos/{id}"), json!({ "done": true }))
        .await;
    assert_eq!(s, 200);
    let told: i64 = app
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND title LIKE '%finished%'",
            [app.user(Role::Staff).id.as_str()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(told, 1);
}

#[tokio::test]
async fn big_announcements_wait_for_got_it_and_the_sender_sees_who_read() {
    let app = home().await;
    let owner = app.as_role(Role::Owner);
    let (s, a) = owner
        .post("/api/home/announcements", json!({ "headline": "Call time moved to 2 PM", "body": "Same room.", "importance": "big" }))
        .await;
    assert_eq!(s, 200, "{a}");
    assert_eq!(a["total"], 1);
    assert_eq!(a["read_count"], 0);
    let id = a["id"].as_str().unwrap().to_string();

    // The candidate sees it waiting; staff do not (it was only for the candidate).
    let cand = app.as_role(Role::Candidate);
    let (_, mine) = cand.get("/api/home/announcements").await;
    assert_eq!(mine["big"].as_array().unwrap().len(), 1);
    assert_eq!(mine["big"][0]["headline"], "Call time moved to 2 PM");
    let (_, staff) = app
        .as_role(Role::Staff)
        .get("/api/home/announcements")
        .await;
    assert_eq!(staff["big"].as_array().unwrap().len(), 0);
    assert_eq!(staff["items"].as_array().unwrap().len(), 0);
    // Someone it was not sent to cannot mark it read.
    assert_eq!(
        app.as_role(Role::Staff)
            .post(&format!("/api/home/announcements/{id}/read"), json!({}))
            .await
            .0,
        404
    );

    // Got it.
    let (s, _) = cand
        .post(&format!("/api/home/announcements/{id}/read"), json!({}))
        .await;
    assert_eq!(s, 200);
    let (_, mine) = cand.get("/api/home/announcements").await;
    assert_eq!(mine["big"].as_array().unwrap().len(), 0);
    assert!(mine["items"][0]["read_at"].is_string());

    let (_, sent) = owner.get("/api/home/announcements").await;
    let a = &sent["sent"][0];
    assert_eq!(a["id"], id.as_str());
    assert_eq!(a["read_count"], 1);
    assert!(a["recipients"][0]["read_at"].is_string());
}

#[tokio::test]
async fn announcements_to_the_team_or_chosen_people() {
    let app = home().await;
    let admin = app.as_role(Role::Admin);
    let (s, a) = admin
        .post(
            "/api/home/announcements",
            json!({ "headline": "Office closed Monday", "audience": "team" }),
        )
        .await;
    assert_eq!(s, 200);
    assert!(
        a["total"].as_i64().unwrap() >= 4,
        "everyone but the sender: {a}"
    );
    let viewer = app.user(Role::Viewer).id.clone();
    let (s, a) = admin
        .post(
            "/api/home/announcements",
            json!({ "headline": "For you", "audience": "people", "people": [viewer] }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(a["total"], 1);
    let (_, v) = app
        .as_role(Role::Viewer)
        .get("/api/home/announcements")
        .await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    // Bad input.
    assert_eq!(
        admin
            .post("/api/home/announcements", json!({ "headline": "" }))
            .await
            .0,
        422
    );
    assert_eq!(
        admin
            .post(
                "/api/home/announcements",
                json!({ "headline": "x", "importance": "huge" })
            )
            .await
            .0,
        422
    );
    assert_eq!(
        admin
            .post(
                "/api/home/announcements",
                json!({ "headline": "x", "audience": "people", "people": [] })
            )
            .await
            .0,
        422
    );
    // Staff cannot take back the admin's announcement; the admin can.
    let id = a["id"].as_str().unwrap();
    assert_eq!(
        app.as_role(Role::Staff)
            .delete(&format!("/api/home/announcements/{id}"))
            .await
            .0,
        403
    );
    assert_eq!(
        admin
            .delete(&format!("/api/home/announcements/{id}"))
            .await
            .0,
        200
    );
    let (_, v) = app
        .as_role(Role::Viewer)
        .get("/api/home/announcements")
        .await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
}
