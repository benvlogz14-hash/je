use axum::http::Method;
use hq_core::prelude::*;

async fn setup() -> hq_devkit::test::TestApp {
    let app = hq_devkit::test::app(vec![hq_growth::module()]).await;
    app.state.settings.set("campaign.donate_url", &"https://secure.actblue.com/donate/janedoe-sample", None).await.unwrap();
    app.state.settings.set("campaign.name", &"Jane Doe for State Senate", None).await.unwrap();
    app.state.settings.set("campaign.paid_for_by", &"Jane Doe for State Senate", None).await.unwrap();
    let c = app.conn();
    c.execute(
        "INSERT INTO msg_channels (id, kind, name, username, status, config_json, created_at)
         VALUES ('chn_ig', 'simulator', '@janedoe.sample', 'janedoe.sample', 'connected', '{\"platform\":\"instagram\"}', ?1),
                ('chn_fb', 'simulator', 'Jane Doe', 'janedoe.sample', 'connected', '{\"platform\":\"messenger\"}', ?1)",
        [time::now()],
    )
    .unwrap();
    app
}

fn n(app: &hq_devkit::test::TestApp, sql: &str) -> i64 {
    app.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn permissions() {
    let app = setup().await;
    let (s, _) = app.anonymous().get("/api/growth/tools").await;
    assert_eq!(s, 401);
    let (s, _) = app.as_role(Role::Viewer).get("/api/growth/tools").await;
    assert_eq!(s, 403, "viewers do not see the inbox side");
    let body = json!({ "kind": "welcome", "name": "Hello", "config": { "message": { "text": "Hi!" } } });
    let (s, _) = app.as_role(Role::Viewer).post("/api/growth/tools", body.clone()).await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Candidate).post("/api/growth/tools", body.clone()).await;
    assert_eq!(s, 403, "the candidate approves but does not build automations");
    let (s, v) = app.as_role(Role::Staff).post("/api/growth/tools", body).await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    let (s, _) = app.as_role(Role::Viewer).get(&format!("/api/growth/tools/{id}/qr.svg")).await;
    assert_eq!(s, 403);
    let (s, _) = app.anonymous().delete(&format!("/api/growth/tools/{id}")).await;
    assert_eq!(s, 401);
    let (s, _) = app.as_role(Role::Viewer).delete(&format!("/api/growth/tools/{id}")).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn comment_to_dm_owns_its_flow_and_trigger() {
    let app = setup().await;
    let owner = app.as_role(Role::Owner);
    let (s, v) = owner
        .post(
            "/api/growth/tools",
            json!({ "kind": "comment_to_dm", "name": "Plan comment", "channel_id": "chn_ig",
                    "config": { "post_external_id": "sim_post_1", "keywords": ["PLAN", "plan"], "public_replies": ["Check your messages!"],
                                "message": { "text": "Here is the plan.", "button": { "kind": "donate", "title": "Chip in" } } } }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["owns_flow"], true);
    assert_eq!(v["config"]["keywords"], json!(["PLAN"]));
    assert!(v["config"].get("_flows").is_none(), "bookkeeping stays inside");
    assert_eq!(v["summary"], "Sends a message to anyone who comments PLAN on the chosen post.");
    let flow_id = v["flow_id"].as_str().unwrap().to_string();
    let (status, trig): (String, String) = app
        .conn()
        .query_row("SELECT f.status, t.config_json FROM flow_flows f JOIN flow_triggers t ON t.flow_id = f.id WHERE f.id = ?1", [&flow_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(status, "live");
    let trig: Value = serde_json::from_str(&trig).unwrap();
    assert_eq!(trig["posts"], json!(["sim_post_1"]));
    assert_eq!(trig["public_replies"], json!(["Check your messages!"]));

    // Off switches the trigger and pauses the flow.
    let (s, v) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "enabled": false })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(n(&app, &format!("SELECT enabled FROM flow_triggers WHERE flow_id = '{flow_id}'")), 0);
    let st: String = app.conn().query_row("SELECT status FROM flow_flows WHERE id = ?1", [&flow_id], |r| r.get(0)).unwrap();
    assert_eq!(st, "paused");

    // An edit updates the same flow and bumps its version.
    let (s, v) = owner
        .patch(&format!("/api/growth/tools/{id}"), json!({ "enabled": true, "config": { "keywords": ["SCHOOLS"], "message": { "text": "New text" } } }))
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["flow_id"], json!(flow_id));
    let (ver, graph): (i64, String) = app.conn().query_row("SELECT version, published_json FROM flow_flows WHERE id = ?1", [&flow_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(ver, 2);
    assert!(graph.contains("New text"));

    // Delete removes the flow it made (nobody ran it).
    let (s, _) = owner.delete(&format!("/api/growth/tools/{id}")).await;
    assert_eq!(s, 200);
    assert_eq!(n(&app, &format!("SELECT COUNT(*) FROM flow_flows WHERE id = '{flow_id}'")), 0);
    assert_eq!(n(&app, "SELECT COUNT(*) FROM gr_tools"), 0);
}

#[tokio::test]
async fn ref_links_and_qr_codes() {
    let app = setup().await;
    let owner = app.as_role(Role::Owner);
    let (s, v) = owner
        .post("/api/growth/tools", json!({ "kind": "qr_code", "name": "Door hangers", "channel_id": "chn_ig", "config": { "ref": "Doors", "message": { "text": "Thanks for scanning!" } } }))
        .await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["target_url"], "https://ig.me/m/janedoe.sample?ref=doors");
    assert!(v["short_url"].as_str().unwrap().contains("/l/"));
    // The same link word on the same account is refused.
    let (s, v2) = owner
        .post("/api/growth/tools", json!({ "kind": "ref_link", "name": "Again", "channel_id": "chn_ig", "config": { "ref": "doors", "message": { "text": "x" } } }))
        .await;
    assert_eq!(s, 409, "{v2}");
    // Messenger gets an m.me link.
    let (s, v3) = owner
        .post("/api/growth/tools", json!({ "kind": "ref_link", "name": "Event", "channel_id": "chn_fb", "config": { "ref": "event", "message": { "text": "See you there" } } }))
        .await;
    assert_eq!(s, 200, "{v3}");
    assert_eq!(v3["target_url"], "https://m.me/janedoe.sample?ref=event");

    let r = owner.send(Method::GET, &format!("/api/growth/tools/{id}/qr.svg?size=300"), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type").as_deref(), Some("image/svg+xml"));
    assert!(r.text().starts_with("<svg"));
    let r = owner.send(Method::GET, &format!("/api/growth/tools/{id}/qr.png?download=1"), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(&r.body[1..4], b"PNG");
    assert!(r.header("content-disposition").unwrap().contains("door-hangers-qr.png"));

    // Editing the message keeps the link (and its QR code); a new link word makes a new one.
    let link_before = v["link_id"].clone();
    let (_, v4) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "config": { "ref": "doors", "message": { "text": "Hi again" } } })).await;
    assert_eq!(v4["link_id"], link_before);
    let (_, v5) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "config": { "ref": "hangers", "message": { "text": "Hi again" } } })).await;
    assert_ne!(v5["link_id"], link_before);
    assert_eq!(v5["target_url"], "https://ig.me/m/janedoe.sample?ref=hangers");
}

#[tokio::test]
async fn bio_page_is_public_and_escaped() {
    let app = setup().await;
    let owner = app.as_role(Role::Owner);
    let (s, v) = owner
        .post(
            "/api/growth/tools",
            json!({ "kind": "bio_page", "name": "Link in bio", "channel_id": "chn_ig",
                    "config": { "slug": "jane", "title": "Jane <b>Doe</b>", "subtitle": "For State Senate",
                                "buttons": [ { "label": "Donate", "kind": "donate" }, { "label": "Message us", "kind": "message" },
                                             { "label": "Events", "kind": "events", "url": "https://janedoe.example/events" } ] } }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["links"].as_array().unwrap().len(), 4, "the page itself plus one per button");
    let r = app.anonymous().send(Method::GET, "/p/jane", None).await;
    assert_eq!(r.status, 200);
    let html = r.text();
    assert!(html.contains("Jane &lt;b&gt;Doe&lt;/b&gt;"));
    assert!(!html.contains("<b>Doe"));
    assert!(html.contains("/l/"), "buttons are tracked links");
    assert!(!html.contains("actblue"), "the donate address is behind the tracked link");
    assert!(html.contains("Paid for by Jane Doe for State Senate"));
    assert!(r.header("content-security-policy").unwrap().contains("default-src 'none'"));
    // Taken addresses and bad photos are refused.
    let (s, _) = owner.post("/api/growth/tools", json!({ "kind": "bio_page", "name": "Two", "config": { "slug": "jane", "buttons": [{ "label": "x", "url": "https://a.example" }] } })).await;
    assert_eq!(s, 409);
    let (s, _) = owner
        .post("/api/growth/tools", json!({ "kind": "bio_page", "name": "Three", "config": { "slug": "jane-2", "photo_url": "javascript:alert(1)", "buttons": [{ "label": "x", "url": "https://a.example" }] } }))
        .await;
    assert_eq!(s, 422);
    // Off means gone.
    let id = v["id"].as_str().unwrap();
    owner.patch(&format!("/api/growth/tools/{id}"), json!({ "enabled": false })).await;
    let r = app.anonymous().send(Method::GET, "/p/jane", None).await;
    assert_eq!(r.status, 404);
    let r = app.anonymous().send(Method::GET, "/p/%3Cscript%3E", None).await;
    assert_eq!(r.status, 404);
}

#[tokio::test]
async fn ice_breakers_and_menu_give_channel_items() {
    let app = setup().await;
    let owner = app.as_role(Role::Owner);
    let (s, v) = owner
        .post(
            "/api/growth/tools",
            json!({ "kind": "ice_breakers", "name": "Starters", "channel_id": "chn_ig",
                    "config": { "questions": [ { "question": "How can I help?", "answer": { "text": "Thank you! Reply VOLUNTEER." } },
                                               { "question": "How do I donate?", "answer": { "text": "Here you go", "button": { "kind": "donate", "title": "Donate" } } } ] } }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["channel_items"], json!([{ "question": "How can I help?", "payload": "ice_breaker:1" }, { "question": "How do I donate?", "payload": "ice_breaker:2" }]));
    assert_eq!(n(&app, "SELECT COUNT(*) FROM flow_triggers WHERE kind = 'ice_breaker'"), 2);
    // Too many or too long is refused.
    let five: Vec<Value> = (0..5).map(|i| json!({ "question": format!("Q{i}"), "answer": { "text": "a" } })).collect();
    let (s, _) = owner.post("/api/growth/tools", json!({ "kind": "ice_breakers", "name": "x", "channel_id": "chn_ig", "config": { "questions": five } })).await;
    assert_eq!(s, 422);
    // Taking a question out removes its flow.
    let id = v["id"].as_str().unwrap();
    let (s, v2) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "config": { "questions": [ { "question": "How can I help?", "answer": { "text": "Thanks" } } ] } })).await;
    assert_eq!(s, 200, "{v2}");
    assert_eq!(n(&app, "SELECT COUNT(*) FROM flow_triggers WHERE kind = 'ice_breaker'"), 1);

    let (s, m) = owner
        .post(
            "/api/growth/tools",
            json!({ "kind": "menu", "name": "Menu", "channel_id": "chn_ig",
                    "config": { "items": [ { "title": "Donate", "url": "https://secure.actblue.com/donate/janedoe-sample" }, { "title": "Talk to the team", "answer": { "text": "Someone will reply soon." } } ] } }),
        )
        .await;
    assert_eq!(s, 200, "{m}");
    assert_eq!(m["channel_items"][0]["url"], "https://secure.actblue.com/donate/janedoe-sample");
    assert_eq!(m["channel_items"][1]["payload"], "menu:2");
    let (s, _) = owner.post("/api/growth/tools", json!({ "kind": "menu", "name": "x", "channel_id": "chn_ig", "config": { "items": [ { "title": "This title is far too long for a menu", "url": "https://a.example" } ] } })).await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn sample_tools_work() {
    let app = hq_devkit::test::app(vec![hq_growth::module()]).await;
    app.seed_demo().await;
    let owner = app.as_role(Role::Owner);
    let (s, v) = owner.get("/api/growth/tools").await;
    assert_eq!(s, 200, "{v}");
    let items = v["items"].as_array().unwrap();
    assert!(items.len() >= 5);
    // Turning a sample tool off switches its trigger off; editing it gives it flows of its own.
    let kw = items.iter().find(|t| t["kind"] == "keyword").unwrap();
    let id = kw["id"].as_str().unwrap();
    let trig = kw["trigger_id"].as_str().unwrap().to_string();
    let (s, _) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "enabled": false })).await;
    assert_eq!(s, 200);
    assert_eq!(n(&app, &format!("SELECT enabled FROM flow_triggers WHERE id = '{trig}'")), 0);
    let (s, v) = owner.patch(&format!("/api/growth/tools/{id}"), json!({ "enabled": true, "config": { "keywords": ["DONATE"], "message": { "text": "Thank you!" } } })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["owns_flow"], true);
    assert_ne!(v["trigger_id"], json!(trig));
    for t in items {
        let (s, d) = owner.get(&format!("/api/growth/tools/{}", t["id"].as_str().unwrap())).await;
        assert_eq!(s, 200, "{d}");
    }
    let qr = items.iter().find(|t| t["kind"] == "qr_code").unwrap();
    let r = owner.send(Method::GET, &format!("/api/growth/tools/{}/qr.svg", qr["id"].as_str().unwrap()), None).await;
    assert_eq!(r.status, 200);
}
