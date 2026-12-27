//! Notes: private notes stay private, sharing with chosen people (view or edit) and the whole team, viewers only
//! read, the version check, pins and stickies per person, delete and undo.

use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};

async fn team() -> TestApp {
    app(vec![hq_team::module()]).await
}

async fn new_note(app: &TestApp, role: Role, title: &str) -> Value {
    let (s, n) = app
        .as_role(role)
        .post(
            "/api/team/notes",
            json!({ "title": title, "body": "- [ ] one\n**two**" }),
        )
        .await;
    assert_eq!(s, 200, "{n}");
    n
}

fn ids(list: &Value) -> Vec<String> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn notes_need_sign_in() {
    let app = team().await;
    let anon = app.anonymous();
    assert_eq!(anon.get("/api/team/notes").await.0, 401);
    assert_eq!(
        anon.post("/api/team/notes", json!({ "title": "x" }))
            .await
            .0,
        401
    );
}

#[tokio::test]
async fn private_notes_are_invisible_to_everyone_else() {
    let app = team().await;
    let n = new_note(&app, Role::Staff, "Only mine").await;
    let id = n["id"].as_str().unwrap();
    assert_eq!(n["share"], "private");
    assert_eq!(n["can_edit"], true);
    for role in [Role::Owner, Role::Admin, Role::Candidate, Role::Viewer] {
        let c = app.as_role(role);
        let (_, list) = c.get("/api/team/notes").await;
        assert!(
            !ids(&list).contains(&id.to_string()),
            "{role:?} must not list it"
        );
        let (_, list) = c.get("/api/team/notes?q=Only").await;
        assert!(ids(&list).is_empty(), "{role:?} must not find it");
        assert_eq!(
            c.get(&format!("/api/team/notes/{id}")).await.0,
            404,
            "{role:?}"
        );
        assert_eq!(
            c.patch(
                &format!("/api/team/notes/{id}"),
                json!({ "version": 1, "title": "x" })
            )
            .await
            .0,
            404,
            "{role:?}"
        );
        assert_eq!(
            c.post(
                &format!("/api/team/notes/{id}/prefs"),
                json!({ "pinned": true })
            )
            .await
            .0,
            404,
            "{role:?}"
        );
        assert_eq!(
            c.delete(&format!("/api/team/notes/{id}")).await.0,
            404,
            "{role:?}"
        );
        assert_eq!(
            c.put(
                &format!("/api/team/notes/{id}/share"),
                json!({ "share": "team" })
            )
            .await
            .0,
            404,
            "{role:?}"
        );
    }
}

#[tokio::test]
async fn sharing_with_chosen_people_view_or_edit() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let n = new_note(&app, Role::Owner, "Forum logistics").await;
    let id = n["id"].as_str().unwrap().to_string();
    let (s, shared) = owner
        .put(
            &format!("/api/team/notes/{id}/share"),
            json!({ "share": "people", "people": [
                { "id": app.user(Role::Staff).id, "can_edit": true },
                { "id": app.user(Role::Candidate).id, "can_edit": false },
                { "id": app.user(Role::Viewer).id, "can_edit": true },
            ] }),
        )
        .await;
    assert_eq!(s, 200, "{shared}");
    // The owner sees exactly who; a viewer asked for edit still only reads.
    let with = shared["shared_with"].as_array().unwrap();
    assert_eq!(with.len(), 3);
    let viewer_row = with
        .iter()
        .find(|p| p["id"] == app.user(Role::Viewer).id.as_str())
        .unwrap();
    assert_eq!(viewer_row["can_edit"], 0);

    // Staff can edit; the candidate and the viewer can read only; the admin cannot see it.
    let (_, n) = app
        .as_role(Role::Staff)
        .get(&format!("/api/team/notes/{id}"))
        .await;
    assert_eq!(n["can_edit"], true);
    assert!(n["shared_with"].is_null(), "only the owner sees the list");
    let (s, edited) = app
        .as_role(Role::Staff)
        .patch(
            &format!("/api/team/notes/{id}"),
            json!({ "version": n["version"], "body": "- [x] one" }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(edited["version"], 2);
    for role in [Role::Candidate, Role::Viewer] {
        let c = app.as_role(role);
        let (s, n) = c.get(&format!("/api/team/notes/{id}")).await;
        assert_eq!(s, 200, "{role:?}");
        assert_eq!(n["can_edit"], false);
        assert_eq!(n["body"], "- [x] one");
        let (s, _) = c
            .patch(
                &format!("/api/team/notes/{id}"),
                json!({ "version": 2, "body": "mine now" }),
            )
            .await;
        assert_eq!(s, 403, "{role:?} reads only");
        // Read-only people still keep their own pin and sticky.
        let (s, p) = c
            .post(
                &format!("/api/team/notes/{id}/prefs"),
                json!({ "sticky": true, "x": 0.4, "y": 30 }),
            )
            .await;
        assert_eq!(s, 200);
        assert_eq!(p["sticky"], 1);
        // ...but cannot share or delete.
        assert_eq!(
            c.put(
                &format!("/api/team/notes/{id}/share"),
                json!({ "share": "team" })
            )
            .await
            .0,
            403
        );
        assert_eq!(c.delete(&format!("/api/team/notes/{id}")).await.0, 403);
    }
    assert_eq!(
        app.as_role(Role::Admin)
            .get(&format!("/api/team/notes/{id}"))
            .await
            .0,
        404
    );
    // Pins and stickies are each person's own.
    let (_, mine) = owner.get(&format!("/api/team/notes/{id}")).await;
    assert_eq!(mine["sticky"], 0);
    let (_, st) = app
        .as_role(Role::Candidate)
        .get("/api/team/notes?show=stickies")
        .await;
    assert_eq!(ids(&st), vec![id.clone()]);
    // A share change is in the activity feed, and the new people heard about it under the bell.
    let shared_kind: i64 = app
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM activity WHERE kind = 'team.note.shared'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(shared_kind, 1);
    let bell: i64 = app
        .conn()
        .query_row("SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND title LIKE '%shared a note%'", [app.user(Role::Viewer).id.as_str()], |r| r.get(0))
        .unwrap();
    assert_eq!(bell, 1);

    // Back to private: the others lose it, and their sticky with it.
    let (s, _) = owner
        .put(
            &format!("/api/team/notes/{id}/share"),
            json!({ "share": "private" }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        app.as_role(Role::Candidate)
            .get(&format!("/api/team/notes/{id}"))
            .await
            .0,
        404
    );
    let left: i64 = app
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM note_prefs WHERE note_id = ?1",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn whole_team_and_viewers_read_only() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let n = new_note(&app, Role::Owner, "Office supplies").await;
    let id = n["id"].as_str().unwrap().to_string();
    let (s, _) = owner
        .put(
            &format!("/api/team/notes/{id}/share"),
            json!({ "share": "team", "team_can_edit": true }),
        )
        .await;
    assert_eq!(s, 200);
    let (_, n) = app
        .as_role(Role::Candidate)
        .get(&format!("/api/team/notes/{id}"))
        .await;
    assert_eq!(n["can_edit"], true);
    let (_, n) = app
        .as_role(Role::Viewer)
        .get(&format!("/api/team/notes/{id}"))
        .await;
    assert_eq!(n["can_edit"], false, "viewers never edit");
    assert_eq!(
        app.as_role(Role::Viewer)
            .patch(
                &format!("/api/team/notes/{id}"),
                json!({ "version": 1, "title": "x" })
            )
            .await
            .0,
        403
    );
    // Viewers cannot make notes.
    assert_eq!(
        app.as_role(Role::Viewer)
            .post("/api/team/notes", json!({ "title": "x" }))
            .await
            .0,
        403
    );
    // Team-wide read only.
    owner
        .put(
            &format!("/api/team/notes/{id}/share"),
            json!({ "share": "team" }),
        )
        .await;
    let (_, n) = app
        .as_role(Role::Staff)
        .get(&format!("/api/team/notes/{id}"))
        .await;
    assert_eq!(n["can_edit"], false);
}

#[tokio::test]
async fn a_change_on_an_old_version_is_refused() {
    let app = team().await;
    let n = new_note(&app, Role::Owner, "Plan").await;
    let id = n["id"].as_str().unwrap().to_string();
    app.as_role(Role::Owner)
        .put(
            &format!("/api/team/notes/{id}/share"),
            json!({ "share": "team", "team_can_edit": true }),
        )
        .await;
    // Two people open version 1. Staff saves first.
    let (s, a) = app
        .as_role(Role::Staff)
        .patch(
            &format!("/api/team/notes/{id}"),
            json!({ "version": 1, "body": "staff's words" }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(a["version"], 2);
    let (s, e) = app
        .as_role(Role::Candidate)
        .patch(
            &format!("/api/team/notes/{id}"),
            json!({ "version": 1, "body": "candidate's words" }),
        )
        .await;
    assert_eq!(s, 409);
    assert!(e["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Someone else just changed this note"));
    let (_, now) = app
        .as_role(Role::Owner)
        .get(&format!("/api/team/notes/{id}"))
        .await;
    assert_eq!(now["body"], "staff's words");
    // With the new version the change goes in.
    let (s, b) = app
        .as_role(Role::Candidate)
        .patch(
            &format!("/api/team/notes/{id}"),
            json!({ "version": 2, "body": "candidate's words" }),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(b["version"], 3);
    assert_eq!(b["updated_by"], app.user(Role::Candidate).id.as_str());
    // No version at all is refused too.
    assert_eq!(
        app.as_role(Role::Owner)
            .patch(&format!("/api/team/notes/{id}"), json!({ "body": "x" }))
            .await
            .0,
        422
    );
}

#[tokio::test]
async fn delete_undo_search_pins_and_bad_input() {
    let app = team().await;
    let owner = app.as_role(Role::Owner);
    let a = new_note(&app, Role::Owner, "Alpha list").await;
    let b = new_note(&app, Role::Owner, "Beta list").await;
    let (aid, bid) = (
        a["id"].as_str().unwrap().to_string(),
        b["id"].as_str().unwrap().to_string(),
    );
    // Beta is newer, so it comes first; pinning Alpha puts it on top.
    let (_, list) = owner.get("/api/team/notes").await;
    assert_eq!(ids(&list), vec![bid.clone(), aid.clone()]);
    owner
        .post(
            &format!("/api/team/notes/{aid}/prefs"),
            json!({ "pinned": true }),
        )
        .await;
    let (_, list) = owner.get("/api/team/notes").await;
    assert_eq!(ids(&list), vec![aid.clone(), bid.clone()]);
    // Search and tags.
    let (s, t) = owner
        .patch(
            &format!("/api/team/notes/{bid}"),
            json!({ "version": 1, "tags": ["Events", "events", "#office"] }),
        )
        .await;
    assert_eq!(s, 200, "{t}");
    let (_, list) = owner.get("/api/team/notes?q=alpha").await;
    assert_eq!(ids(&list), vec![aid.clone()]);
    let (_, list) = owner.get("/api/team/notes?tag=office").await;
    assert_eq!(ids(&list), vec![bid.clone()]);
    assert_eq!(list["tags"], json!(["Events", "office"]));
    let (_, list) = owner.get("/api/team/notes?q=%25").await;
    assert!(ids(&list).is_empty(), "a % is a plain character");
    // Delete and undo.
    assert_eq!(owner.delete(&format!("/api/team/notes/{aid}")).await.0, 200);
    let (_, list) = owner.get("/api/team/notes").await;
    assert_eq!(ids(&list), vec![bid.clone()]);
    assert_eq!(owner.get(&format!("/api/team/notes/{aid}")).await.0, 404);
    let (s, back) = owner
        .post(&format!("/api/team/notes/{aid}/restore"), json!({}))
        .await;
    assert_eq!(s, 200);
    assert_eq!(back["title"], "Alpha list");
    // A shared note that is deleted and put back says both in the activity list.
    let share = format!("/api/team/notes/{aid}/share");
    assert_eq!(owner.put(&share, json!({ "share": "team" })).await.0, 200);
    assert_eq!(owner.delete(&format!("/api/team/notes/{aid}")).await.0, 200);
    assert_eq!(owner.post(&format!("/api/team/notes/{aid}/restore"), json!({})).await.0, 200);
    let (_, feed) = owner.get("/api/team/activity").await;
    assert!(feed.to_string().contains("put back the note Alpha list"), "{feed}");
    assert_eq!(owner.put(&share, json!({ "share": "private" })).await.0, 200);
    // Bad input.
    assert_eq!(
        owner
            .post("/api/team/notes", json!({ "title": "x", "color": "neon" }))
            .await
            .0,
        422
    );
    assert_eq!(
        owner
            .post("/api/team/notes", json!({ "body": "x".repeat(20_001) }))
            .await
            .0,
        422
    );
    assert_eq!(
        owner
            .put(
                &format!("/api/team/notes/{aid}/share"),
                json!({ "share": "everyone" })
            )
            .await
            .0,
        422
    );
    assert_eq!(
        owner
            .put(
                &format!("/api/team/notes/{aid}/share"),
                json!({ "share": "people", "people": [] })
            )
            .await
            .0,
        422
    );
    assert_eq!(owner.get("/api/team/notes?show=nope").await.0, 422);
}
