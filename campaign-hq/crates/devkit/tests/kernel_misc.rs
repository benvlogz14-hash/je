//! The audience rules, Meta's window, tracked links, the event stream, files, the dev sign-in, approvals and the bell.

use std::time::Duration as StdDuration;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use futures::StreamExt;
use hq_core::audience::{self, Rule, RuleSet};
use hq_core::chrono::{DateTime, Duration, TimeZone, Utc};
use hq_core::prelude::*;
use hq_core::{approvals, contacts, links, notify};
use hq_devkit::test::{app, app_with};
use tower::ServiceExt;

fn at(now: DateTime<Utc>, secs_ago: i64) -> String {
    time::fmt(now - Duration::seconds(secs_ago))
}

/// Eight made-up people with every kind of value the rules look at.
fn seed_people(c: &Connection, now: DateTime<Utc>) -> Vec<String> {
    let t = time::fmt(now);
    c.execute_batch(&format!(
        "INSERT INTO msg_channels (id, kind, name, created_at) VALUES
           ('chn_ig', 'instagram', '@janedoe', '{t}'), ('chn_fb', 'messenger', 'Jane Doe', '{t}');"
    ))
    .unwrap();
    struct P {
        id: &'static str,
        ch: &'static str,
        email: Option<&'static str>,
        phone: Option<&'static str>,
        zip: Option<&'static str>,
        follower: Option<i64>,
        fields: &'static str,
        source: Option<&'static str>,
        first_seen: i64,
        last_in: Option<i64>,
        status: &'static str,
        assigned: Option<&'static str>,
        opted_out: bool,
        blocked: bool,
        donor: Option<&'static str>,
        donated: i64,
        tags: &'static [&'static str],
    }
    let people = [
        P {
            id: "con_a",
            ch: "chn_ig",
            email: Some("a@example.org"),
            phone: None,
            zip: Some("06510"),
            follower: Some(1),
            fields: r#"{"age":34,"county":"New Haven","volunteer":true,"score":"12.5","nested":{"a":1},"neg":"-3"}"#,
            source: Some("comment:post1"),
            first_seen: 40 * 86400,
            last_in: Some(3600),
            status: "open",
            assigned: Some("usr_x"),
            opted_out: false,
            blocked: false,
            donor: Some("don_1"),
            donated: 5000,
            tags: &["Volunteer", "donor"],
        },
        P {
            id: "con_b",
            ch: "chn_fb",
            email: Some(""),
            phone: Some("+12035550100"),
            zip: Some("6510"),
            follower: Some(0),
            fields: r#"{"age":"19","county":"new haven county","score":"abc"}"#,
            source: Some("keyword:vote"),
            first_seen: 2 * 86400,
            last_in: Some(86400 - 1),
            status: "closed",
            assigned: None,
            opted_out: false,
            blocked: false,
            donor: None,
            donated: 0,
            tags: &["volunteer-lead"],
        },
        P {
            id: "con_c",
            ch: "chn_ig",
            email: None,
            phone: Some(""),
            zip: None,
            follower: None,
            fields: "{}",
            source: None,
            first_seen: 86400,
            last_in: Some(86400),
            status: "snoozed",
            assigned: Some("usr_y"),
            opted_out: false,
            blocked: false,
            donor: None,
            donated: 2500,
            tags: &[],
        },
        P {
            id: "con_d",
            ch: "chn_fb",
            email: Some("d@example.org"),
            phone: None,
            zip: Some(" 12 "),
            follower: Some(1),
            fields: r#"{"age":5000,"score":" 7 ","volunteer":false,"neg":"5-3"}"#,
            source: Some("ref:qr"),
            first_seen: 300,
            last_in: None,
            status: "open",
            assigned: None,
            opted_out: true,
            blocked: false,
            donor: None,
            donated: 0,
            tags: &["Donor"],
        },
        P {
            id: "con_e",
            ch: "chn_ig",
            email: Some("e@example.org"),
            phone: Some("+12035550101"),
            zip: Some("06511"),
            follower: Some(1),
            fields: r#"{"age":0.5,"county":"","score":"1e3"}"#,
            source: Some("dm"),
            first_seen: 100 * 86400,
            last_in: Some(10),
            status: "closed",
            assigned: None,
            opted_out: false,
            blocked: true,
            donor: None,
            donated: 100,
            tags: &["vip", "volunteer"],
        },
        P {
            id: "con_f",
            ch: "chn_fb",
            email: None,
            phone: None,
            zip: Some("abc"),
            follower: None,
            fields: r#"{"age":-5,"score":"+4.","neg":".5"}"#,
            source: Some("import"),
            first_seen: 0,
            last_in: Some(-60),
            status: "open",
            assigned: Some("usr_x"),
            opted_out: false,
            blocked: false,
            donor: None,
            donated: -200,
            tags: &["new"],
        },
        P {
            id: "con_g",
            ch: "chn_ig",
            email: Some("g@example.org"),
            phone: None,
            zip: Some("30"),
            follower: Some(0),
            fields: r#"{"age":30,"county":"Fairfield","score":"30"}"#,
            source: Some("comment:post2"),
            first_seen: 30 * 86400,
            last_in: Some(30 * 86400),
            status: "closed",
            assigned: None,
            opted_out: false,
            blocked: false,
            donor: Some("don_2"),
            donated: 0,
            tags: &["IG"],
        },
        P {
            id: "con_h",
            ch: "chn_fb",
            email: None,
            phone: None,
            zip: None,
            follower: None,
            fields: r#"{"age":null}"#,
            source: None,
            first_seen: 5,
            last_in: Some(5),
            status: "closed",
            assigned: None,
            opted_out: false,
            blocked: false,
            donor: None,
            donated: 0,
            tags: &[],
        },
    ];
    let mut ids = Vec::new();
    for p in &people {
        c.execute(
            "INSERT INTO msg_contacts (id, channel_id, external_id, email, phone, zip, is_follower, fields_json, source,
               first_seen_at, last_inbound_at, status, assigned_to, opted_out_at, blocked_at, donor_id, donated_cents,
               created_at, updated_at)
             VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17)",
            params![
                p.id,
                p.ch,
                p.email,
                p.phone,
                p.zip,
                p.follower,
                p.fields,
                p.source,
                at(now, p.first_seen),
                p.last_in.map(|s| at(now, s)),
                p.status,
                p.assigned,
                p.opted_out.then(|| at(now, 99)),
                p.blocked.then(|| at(now, 99)),
                p.donor,
                p.donated,
                t,
            ],
        )
        .unwrap();
        for tag in p.tags {
            contacts::add_tag(c, p.id, tag, "test").unwrap();
        }
        ids.push(p.id.to_string());
    }
    ids
}

#[tokio::test]
async fn audience_sql_and_rust_always_agree() {
    let app = app(vec![]).await;
    let c = app.conn();
    let now = Utc.with_ymd_and_hms(2026, 12, 20, 15, 0, 0).unwrap();
    let ids = seed_people(&c, now);

    let mut fields: Vec<String> = audience::FIELDS.iter().map(|s| s.to_string()).collect();
    for f in [
        "age",
        "county",
        "volunteer",
        "score",
        "nested",
        "missing",
        "neg",
    ] {
        fields.push(format!("field.{f}"));
    }
    fields.extend([
        "var.step".to_string(),
        "bogus".to_string(),
        "field.Bad-Key".to_string(),
    ]);
    let mut ops: Vec<&str> = audience::OPS.to_vec();
    ops.push("weird");
    let values = [
        json!(null),
        json!(true),
        json!(false),
        json!("volunteer"),
        json!(["volunteer", "donor"]),
        json!("VOL"),
        json!("ig"),
        json!("instagram"),
        json!("chn_fb"),
        json!("open"),
        json!(5000),
        json!("5000"),
        json!(0),
        json!(1),
        json!(0.5),
        json!(30),
        json!("30"),
        json!(-5),
        json!("06510"),
        json!("new haven"),
        json!("abc"),
        json!("12.5"),
        json!("usr_x"),
        json!([]),
        json!({ "a": 1 }),
        json!("comment"),
        json!(""),
    ];
    let mut checked = 0;
    let mut rules_list = Vec::new();
    for f in &fields {
        for op in &ops {
            for v in &values {
                rules_list.push(Rule::new(f, op, v.clone()));
            }
        }
    }
    let check = |rs: &RuleSet| {
        let (w, p) = audience::where_sql_at(rs, now);
        let sql = format!("SELECT id FROM msg_contacts c WHERE {w} ORDER BY id");
        let mut st = c
            .prepare(&sql)
            .unwrap_or_else(|e| panic!("bad SQL for {rs:?}: {e}\n{sql}"));
        let from_sql: Vec<String> = st
            .query_map(hq_core::rusqlite::params_from_iter(p), |r| r.get(0))
            .unwrap()
            .collect::<hq_core::rusqlite::Result<_>>()
            .unwrap();
        let from_rust: Vec<String> = ids
            .iter()
            .filter(|id| audience::matches_at(&c, id, rs, &json!({}), now).unwrap())
            .cloned()
            .collect();
        assert_eq!(from_sql, from_rust, "rules {rs:?}");
    };
    for r in &rules_list {
        check(&RuleSet::all(vec![r.clone()]));
        checked += 1;
    }
    // Pairs, both ways of joining them.
    for (i, a) in rules_list.iter().enumerate().step_by(37) {
        let b = &rules_list[(i * 7 + 11) % rules_list.len()];
        check(&RuleSet::all(vec![a.clone(), b.clone()]));
        check(&RuleSet::any(vec![a.clone(), b.clone()]));
        check(&RuleSet {
            mode: "ANY".into(),
            rules: vec![a.clone(), b.clone()],
        });
        checked += 3;
    }
    check(&RuleSet::default());
    assert!(checked > 8_000, "checked {checked} rule sets");

    // A few answers spelled out, so "agree" also means "right".
    let who = |rs: RuleSet| -> Vec<String> {
        ids.iter()
            .filter(|id| audience::matches_at(&c, id, &rs, &json!({}), now).unwrap())
            .cloned()
            .collect()
    };
    assert_eq!(
        who(RuleSet::all(vec![Rule::new(
            "tag",
            "is",
            json!("volunteer")
        )])),
        ["con_a", "con_e"]
    );
    assert_eq!(
        who(RuleSet::all(vec![Rule::new(
            "channel",
            "is",
            json!("instagram")
        )])),
        ["con_a", "con_c", "con_e", "con_g"]
    );
    assert_eq!(
        who(RuleSet::all(vec![Rule::new(
            "can_message_now",
            "is",
            json!(true)
        )])),
        ["con_a", "con_b", "con_f", "con_h"]
    );
    assert_eq!(
        who(RuleSet::all(vec![Rule::new(
            "donated_cents",
            "gte",
            json!(2500)
        )])),
        ["con_a", "con_c"]
    );
    assert_eq!(
        who(RuleSet::all(vec![Rule::new("field.age", "gt", json!(20))])),
        ["con_a", "con_d", "con_g"]
    );
    assert_eq!(
        audience::count(
            &c,
            &RuleSet::all(vec![Rule::new("is_donor", "is", json!(true))])
        )
        .unwrap(),
        4
    );
    // Inside a flow, variables count.
    let rs = RuleSet::all(vec![Rule::new("var.step", "is", json!("two"))]);
    assert!(audience::matches_at(&c, "con_a", &rs, &json!({ "step": "Two" }), now).unwrap());
    assert!(!audience::matches_at(&c, "con_a", &rs, &json!({}), now).unwrap());
    // Nothing from a rule ever lands in the SQL text itself.
    let evil = RuleSet::all(vec![
        Rule::new("field.x') OR 1=1 --", "is", json!("1")),
        Rule::new("tag", "is", json!("x') OR 1=1 --")),
        Rule::new("zip", "gt OR 1=1", json!(1)),
    ]);
    let (w, _) = audience::where_sql_at(&evil, now);
    assert!(!w.contains("1=1"), "{w}");
    assert!(who(evil).is_empty());
}

#[tokio::test]
async fn the_24_hour_window_edges() {
    let app = app(vec![]).await;
    let c = app.conn();
    let now = Utc.with_ymd_and_hms(2026, 12, 20, 15, 0, 0).unwrap();
    seed_people(&c, now);
    let b = contacts::get(&c, "con_b").unwrap().unwrap(); // wrote 24 hours minus a second ago
    let w = contacts::window(&b, now);
    assert!(w.open, "{w:?}");
    assert_eq!(w.closes_at.as_deref(), Some("2026-12-20T15:00:01Z"));
    let cc = contacts::get(&c, "con_c").unwrap().unwrap(); // wrote exactly 24 hours ago
    let w = contacts::window(&cc, now);
    assert!(!w.open);
    assert!(w.reason.contains("24 hours"), "{}", w.reason);
    assert!(
        contacts::human_window(&cc, now).open,
        "a teammate still has 7 days"
    );
    let d = contacts::get(&c, "con_d").unwrap().unwrap();
    assert_eq!(
        contacts::window(&d, now).reason,
        "They asked us to stop messaging them."
    );
    let e = contacts::get(&c, "con_e").unwrap().unwrap();
    assert!(!contacts::window(&e, now).open, "blocked");
    // No em dashes in anything a person reads.
    for w in [
        contacts::window(&b, now),
        contacts::window(&cc, now),
        contacts::window(&d, now),
    ] {
        assert!(!w.reason.contains('\u{2014}'));
    }
    // Fields: own columns and custom ones.
    contacts::set_field(&c, "con_c", "email", &json!(" c@example.org ")).unwrap();
    contacts::set_field(&c, "con_c", "shirt_size", &json!("M")).unwrap();
    assert!(contacts::set_field(&c, "con_c", "Shirt Size", &json!("M")).is_err());
    let cc = contacts::get(&c, "con_c").unwrap().unwrap();
    assert_eq!(cc.email.as_deref(), Some("c@example.org"));
    assert_eq!(cc.fields["shirt_size"], "M");
    // Tags ignore case and are not doubled.
    assert!(contacts::add_tag(&c, "con_c", "Volunteer", "test").unwrap());
    assert!(!contacts::add_tag(&c, "con_c", "VOLUNTEER", "test").unwrap());
    assert_eq!(contacts::tags(&c, "con_c").unwrap(), ["Volunteer"]);
    assert!(contacts::remove_tag(&c, "con_c", "volunteer").unwrap());
    // upsert_external finds the same person again.
    let (p, new) = contacts::upsert_external(
        &c,
        "chn_ig",
        "999",
        contacts::ContactSeed {
            name: Some("Sam Example".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(new);
    let (p2, new2) = contacts::upsert_external(&c, "chn_ig", "999", Default::default()).unwrap();
    assert!(!new2);
    assert_eq!(p.id, p2.id);
    assert_eq!(p2.name.as_deref(), Some("Sam Example"));
}

#[tokio::test]
async fn tracked_links_clicks_and_attribution() {
    let app = app(vec![]).await;
    let state = app.state.clone();
    // A donate link needs the campaign's form first.
    let err = links::create(
        &state,
        links::NewLink {
            kind: "donate".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(err.status(), 422);
    state
        .settings
        .set(
            "campaign.donate_url",
            &"https://secure.actblue.com/donate/janedoe?express_lane=true",
            None,
        )
        .await
        .unwrap();
    let now = time::now_utc();
    seed_people(&app.conn(), now);
    let link = links::create(
        &state,
        links::NewLink {
            kind: "donate".into(),
            refcode: Some("IG_DM".into()),
            source_type: Some("flow".into()),
            source_id: Some("flw_1".into()),
            node_id: Some("n3".into()),
            contact_id: Some("con_c".into()),
            amount_cents: Some(2550),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(link.refcode.as_deref(), Some("ig_dm"));
    assert_eq!(link.refcode2, Some(format!("hq_{}", link.code)));
    assert_eq!(
        link.url,
        format!(
            "https://secure.actblue.com/donate/janedoe?express_lane=true&refcode=ig_dm&refcode2=hq_{}&amount=25.50",
            link.code
        )
    );
    assert_eq!(
        link.short_url,
        format!("http://localhost:4300/l/{}", link.code)
    );
    // A plain link refuses odd addresses.
    for bad in ["javascript:alert(1)", "not a url", "ftp://example.org/x"] {
        let e = links::create(
            &state,
            links::NewLink {
                url: bad.into(),
                ..Default::default()
            },
        )
        .await;
        assert!(e.is_err(), "{bad}");
    }

    // Clicking.
    let mut rx = state.bus.subscribe();
    let r = app
        .anonymous()
        .with_header("x-forwarded-for", "203.0.113.1")
        .send(Method::GET, &format!("/l/{}", link.code), None)
        .await;
    assert_eq!(r.status, StatusCode::FOUND);
    assert_eq!(r.header("location").as_deref(), Some(link.url.as_str()));
    assert_eq!(r.header("referrer-policy").as_deref(), Some("no-referrer"));
    let r = app
        .anonymous()
        .with_header("x-forwarded-for", "203.0.113.2")
        .send(
            Method::GET,
            &format!("/l/{}", link.code.to_uppercase()),
            None,
        )
        .await;
    assert_eq!(r.status, StatusCode::FOUND, "codes ignore case");
    // The same address clicking again a moment later still goes through, but is not counted twice.
    let r = app
        .anonymous()
        .with_header("x-forwarded-for", "203.0.113.1")
        .send(Method::GET, &format!("/l/{}", link.code), None)
        .await;
    assert_eq!(r.status, StatusCode::FOUND);
    let ev = rx.recv().await.unwrap();
    assert_eq!(ev.topic, "links.link.clicked");
    let c = app.conn();
    let clicks: i64 = db::one(&c, "SELECT clicks FROM links WHERE id = ?1", [&link.id]).unwrap();
    assert_eq!(clicks, 2);
    let logged: i64 = db::one(
        &c,
        "SELECT COUNT(*) FROM link_clicks WHERE contact_id = 'con_c'",
        [],
    )
    .unwrap();
    assert_eq!(logged, 2);
    for bad in ["/l/nope123", "/l/..%2f..%2fsecret", "/l/%3Cscript%3E"] {
        let r = app.anonymous().send(Method::GET, bad, None).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{bad}");
        assert!(r.header("location").is_none());
    }

    // Attribution is safe to run twice.
    let refcode2 = link.refcode2.clone().unwrap();
    let a = links::attribute(
        &c,
        "li_1",
        Some("ig_dm"),
        Some(&refcode2),
        2550,
        "2026-12-20T15:00:00Z",
    )
    .unwrap()
    .unwrap();
    assert!(a.new);
    assert_eq!(a.contact_id.as_deref(), Some("con_c"));
    assert_eq!(a.source_id.as_deref(), Some("flw_1"));
    assert_eq!(a.node_id.as_deref(), Some("n3"));
    let again = links::attribute(
        &c,
        "li_1",
        Some("ig_dm"),
        Some(&refcode2),
        2550,
        "2026-12-20T15:00:00Z",
    )
    .unwrap()
    .unwrap();
    assert!(!again.new);
    let total: i64 = db::one(
        &c,
        "SELECT donated_cents FROM msg_contacts WHERE id = 'con_c'",
        [],
    )
    .unwrap();
    assert_eq!(total, 2500 + 2550, "added once");
    assert!(links::attribute(
        &c,
        "li_2",
        Some("x"),
        Some("not_ours"),
        100,
        "2026-12-20T15:00:00Z"
    )
    .unwrap()
    .is_none());
    assert!(links::attribute(
        &c,
        "li_3",
        None,
        Some("hq_nosuch"),
        100,
        "2026-12-20T15:00:00Z"
    )
    .unwrap()
    .is_none());
    assert!(
        links::attribute(&c, "li_4", None, None, 100, "2026-12-20T15:00:00Z")
            .unwrap()
            .is_none()
    );
}

/// Reads the next server-sent event's data from a stream, skipping keep-alive comments.
async fn next_event(
    body: &mut (impl futures::Stream<Item = Result<axum::body::Bytes, axum::Error>> + Unpin),
    buf: &mut String,
) -> Value {
    loop {
        if let Some(end) = buf.find("\n\n") {
            let frame: String = buf.drain(..end + 2).collect();
            let data: String = frame
                .lines()
                .filter_map(|l| l.strip_prefix("data: ").or_else(|| l.strip_prefix("data:")))
                .collect::<Vec<_>>()
                .join("\n");
            if data.is_empty() {
                continue;
            }
            return serde_json::from_str(&data).unwrap();
        }
        let chunk = tokio::time::timeout(StdDuration::from_secs(5), body.next())
            .await
            .expect("an event within 5 seconds")
            .expect("the stream stayed open")
            .unwrap();
        buf.push_str(&String::from_utf8_lossy(&chunk));
    }
}

#[tokio::test]
async fn the_event_stream_and_presence() {
    let app = app(vec![]).await;
    let state = app.state.clone();
    // Signed-out browsers get nothing.
    let (s, _) = app.anonymous().get("/api/events").await;
    assert_eq!(s, 401);

    let staff = app.user(Role::Staff).clone();
    let client = app.as_role(Role::Staff);
    let mut watch = state.bus.subscribe();
    let req = Request::builder()
        .uri("/api/events")
        .header(
            header::COOKIE,
            format!("hq_session={}", client.session().unwrap()),
        )
        .body(Body::empty())
        .unwrap();
    let res = app.router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(res.headers()[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .starts_with("text/event-stream"));
    let mut body = res.into_body().into_data_stream();
    let mut buf = String::new();
    assert_eq!(next_event(&mut body, &mut buf).await["topic"], "hello");
    // Coming online is announced and stamped.
    let ev = watch.recv().await.unwrap();
    assert_eq!(ev.topic, "presence.changed");
    assert_eq!(
        ev.data,
        json!({ "user_id": staff.id, "online": true, "at": ev.data["at"] })
    );
    assert!(hq_core::auth::presence::is_online(&state, &staff.id));
    let (_, boot) = app.as_role(Role::Owner).get("/api/bootstrap").await;
    assert!(boot["people_online"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["id"] == staff.id.as_str()));

    // An event published anywhere reaches the browser.
    state
        .bus
        .publish("finance.transaction.added", json!({ "id": "txn_1" }));
    let got = next_event(&mut body, &mut buf).await;
    // (presence.changed for this connection may arrive first)
    let got = if got["topic"] == "presence.changed" {
        next_event(&mut body, &mut buf).await
    } else {
        got
    };
    assert_eq!(got["topic"], "finance.transaction.added");
    assert_eq!(got["data"]["id"], "txn_1");
    assert!(got["at"].as_str().unwrap().ends_with('Z'));

    // Closing the stream marks the person as gone.
    drop(body);
    let ev = tokio::time::timeout(StdDuration::from_secs(5), async {
        loop {
            let ev = watch.recv().await.unwrap();
            if ev.topic == "presence.changed" && ev.data["online"] == false {
                return ev;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(ev.data["user_id"], staff.id.as_str());
    assert!(!hq_core::auth::presence::is_online(&state, &staff.id));
    tokio::time::sleep(StdDuration::from_millis(200)).await;
    let seen: Option<String> = db::one(
        &app.conn(),
        "SELECT last_seen_at FROM users WHERE id = ?1",
        [&staff.id],
    )
    .unwrap();
    assert!(seen.is_some());
}

fn png() -> Vec<u8> {
    let mut v = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    v.extend_from_slice(&[0u8; 40]);
    v
}

#[tokio::test]
async fn files_upload_fetch_and_the_public_path() {
    let app = app(vec![]).await;
    let staff = app.as_role(Role::Staff);
    let viewer = app.as_role(Role::Viewer);

    // A picture for a flow, uploaded under a hostile name.
    let r = staff
        .upload(
            "/api/files",
            "../../secret.key.png",
            "image/png",
            &png(),
            Some("flow_image"),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let f = r.json();
    let id = f["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("fil_"));
    assert_eq!(f["name"], "secret.key.png");
    assert_eq!(f["mime"], "image/png");
    assert_eq!(f["size"], 48);
    let public = f["public_url"].as_str().unwrap().to_string();
    assert!(public.starts_with(&format!("http://localhost:4300/files/public/{id}/")));
    assert!(app.state.cfg.files_dir().join(&id).exists(), "stored by id");
    assert!(!app.state.cfg.data_dir.join("secret.key.png").exists());

    // Signed-in people fetch it; anyone may fetch the public address.
    let r = viewer
        .send(Method::GET, &format!("/files/{id}"), None)
        .await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body, png());
    assert_eq!(
        r.header("x-content-type-options").as_deref(),
        Some("nosniff")
    );
    let r = app
        .anonymous()
        .send(Method::GET, &format!("/files/{id}"), None)
        .await;
    assert_eq!(r.status, 401);
    let path = public.trim_start_matches("http://localhost:4300");
    let r = app.anonymous().send(Method::GET, path, None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type").as_deref(), Some("image/png"));

    // A receipt: private, never on the public path, and not for viewers.
    let r = staff
        .upload(
            "/api/files",
            "receipt.html",
            "text/html",
            b"<script>alert(1)</script>",
            Some("receipt"),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let rid = r.json()["id"].as_str().unwrap().to_string();
    let r = staff
        .send(Method::GET, &format!("/files/{rid}"), None)
        .await;
    assert_eq!(r.status, 200);
    assert_eq!(
        r.header("content-type").as_deref(),
        Some("application/octet-stream"),
        "never served as a page"
    );
    assert!(r
        .header("content-disposition")
        .unwrap()
        .starts_with("attachment"));
    let r = viewer
        .send(Method::GET, &format!("/files/{rid}"), None)
        .await;
    assert_eq!(r.status, 404);
    let r = app
        .anonymous()
        .send(
            Method::GET,
            &format!("/files/public/{rid}/receipt.html"),
            None,
        )
        .await;
    assert_eq!(r.status, 404);

    // Pictures must really be pictures; viewers only upload their own picture; empty files are refused.
    let r = staff
        .upload(
            "/api/files",
            "x.png",
            "image/png",
            b"<svg onload=alert(1)>",
            Some("flow_image"),
        )
        .await;
    assert_eq!(r.status, 422);
    let r = viewer
        .upload(
            "/api/files",
            "r.pdf",
            "application/pdf",
            b"%PDF-1.4",
            Some("receipt"),
        )
        .await;
    assert_eq!(r.status, 403);
    let r = viewer
        .upload("/api/files", "me.png", "image/png", &png(), Some("avatar"))
        .await;
    assert_eq!(r.status, 200);
    let r = staff
        .upload("/api/files", "x.txt", "text/plain", b"", None)
        .await;
    assert_eq!(r.status, 422);
    let r = staff
        .upload("/api/files", "x.txt", "text/plain", b"hi", Some("weird"))
        .await;
    assert_eq!(r.status, 422);
    let r = staff
        .clone()
        .without_request_header()
        .upload("/api/files", "x.txt", "text/plain", b"hi", None)
        .await;
    assert_eq!(r.status, 403, "uploads need the request header too");

    // Ways around the id check.
    for bad in [
        "/files/..%2fsecret.key".to_string(),
        "/files/..%2F..%2Fcampaign-hq.db".to_string(),
        "/files/fil_x".to_string(),
        format!("/files/public/{id}%2f..%2f..%2fsecret.key/x"),
        "/files/public/..%2f..%2fsecret.key/x".to_string(),
        "/%2e%2e/%2e%2e/Cargo.toml".to_string(),
        "/js/%2e%2e/%2e%2e/crates/core/Cargo.toml".to_string(),
    ] {
        let r = staff.send(Method::GET, &bad, None).await;
        assert!(r.status == 404 || r.status == 400, "{bad}: {}", r.status);
        assert!(
            !r.text().contains("[package]") && !r.text().contains("SQLite"),
            "{bad}"
        );
    }
    // No leftover partial files.
    let parts = std::fs::read_dir(app.state.cfg.files_dir())
        .unwrap()
        .filter(|e| {
            e.as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".part")
        })
        .count();
    assert_eq!(parts, 0);
}

#[tokio::test]
async fn the_dev_sign_in_only_exists_in_dev_mode() {
    let app = app(vec![]).await;
    for path in ["/dev/login?as=owner", "/dev/login", "/dev"] {
        let r = app.anonymous().send(Method::GET, path, None).await;
        assert_eq!(r.status, 404, "{path}");
        assert!(r.session_cookie().is_none(), "{path}");
    }
    let dev = app_with(vec![], |c| c.dev = true).await;
    let r = dev
        .anonymous()
        .send(Method::GET, "/dev/login?as=viewer&next=/finance", None)
        .await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.header("location").as_deref(), Some("/finance"));
    let token = r.session_cookie().unwrap();
    let (_, me) = dev
        .anonymous()
        .with_session(&token)
        .get("/api/auth/me")
        .await;
    assert_eq!(me["user"]["role"], "viewer");
    // `next` never leaves the app.
    for next in ["//evil.example", "https://evil.example", "/\\evil.example"] {
        let r = dev
            .anonymous()
            .send(
                Method::GET,
                &format!("/dev/login?as=owner&next={}", urlencode(next)),
                None,
            )
            .await;
        assert_eq!(r.header("location").as_deref(), Some("/"), "{next}");
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[tokio::test]
async fn approvals_queue_the_named_job() {
    let app = app(vec![]).await;
    let state = app.state.clone();
    let staff = app.user(Role::Staff).clone();
    let id = approvals::request(
        &state,
        approvals::NewApproval {
            kind: "broadcast".into(),
            title: "Send the Friday update".into(),
            requested_by: Some(staff.id.clone()),
            for_role: Some(Role::Admin),
            on_approve_job: Some("broadcasts.send".into()),
            on_decline_job: Some("broadcasts.declined".into()),
            job_payload: json!({ "broadcast_id": "brd_1" }),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    // The owner and admin were told; the staffer was not.
    let c = app.conn();
    let owner = app.user(Role::Owner).clone();
    assert_eq!(notify::unread_count(&c, &owner).unwrap(), 1);
    assert_eq!(notify::unread_count(&c, &staff).unwrap(), 0);
    let list = notify::list(&c, &owner, 10).unwrap();
    assert_eq!(
        list[0]["title"],
        "Waiting for your yes: Send the Friday update"
    );
    let (_, bell) = app.as_role(Role::Owner).get("/api/notifications").await;
    assert_eq!(bell["unread"], 1);
    let (s, _) = app
        .as_role(Role::Owner)
        .post("/api/notifications/read", json!({}))
        .await;
    assert_eq!(s, 200);
    assert_eq!(notify::unread_count(&c, &owner).unwrap(), 0);

    // Only an owner or admin may decide this one.
    let cand = app.user(Role::Candidate).clone();
    let e = approvals::decide(&state, &id, &cand, "approve", None)
        .await
        .unwrap_err();
    assert_eq!(e.status(), 403);
    let e = approvals::decide(&state, &id, &staff, "approve", None)
        .await
        .unwrap_err();
    assert_eq!(e.status(), 403);
    let e = approvals::decide(&state, &id, &owner, "maybe", None)
        .await
        .unwrap_err();
    assert_eq!(e.status(), 422);
    let a = approvals::decide(&state, &id, &owner, "approve", Some("Looks good".into()))
        .await
        .unwrap();
    assert_eq!(a["status"], "approved");
    assert_eq!(a["decided_by_name"], owner.name.as_str());
    let job = db::row(
        &c,
        "SELECT kind, payload FROM jobs WHERE kind LIKE 'broadcasts.%'",
        [],
    )
    .unwrap()
    .unwrap();
    assert_eq!(job["kind"], "broadcasts.send");
    let payload: Value = serde_json::from_str(job["payload"].as_str().unwrap()).unwrap();
    assert_eq!(
        payload,
        json!({ "broadcast_id": "brd_1", "approval_id": id, "decided_by": owner.id })
    );
    let e = approvals::decide(&state, &id, &owner, "decline", None)
        .await
        .unwrap_err();
    assert_eq!(e.status(), 409);
    let n: i64 = db::one(
        &c,
        "SELECT COUNT(*) FROM jobs WHERE kind LIKE 'broadcasts.%'",
        [],
    )
    .unwrap();
    assert_eq!(n, 1, "deciding twice never queues a second job");
    let feed: String = db::one(
        &c,
        "SELECT summary FROM activity WHERE kind = 'team.approval.approved'",
        [],
    )
    .unwrap();
    assert_eq!(feed, "Morgan approved send the Friday update");

    // A candidate-only approval.
    let id2 = approvals::request(
        &state,
        approvals::NewApproval {
            kind: "custom".into(),
            title: "Quote for the paper".into(),
            for_role: Some(Role::Candidate),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let e = approvals::decide(&state, &id2, &owner, "approve", None)
        .await
        .unwrap_err();
    assert_eq!(e.status(), 403);
    let a = approvals::decide(&state, &id2, &cand, "decline", None)
        .await
        .unwrap();
    assert_eq!(a["status"], "declined");
}

#[tokio::test]
async fn tasks_audit_and_job_details() {
    let app = app(vec![]).await;
    let state = app.state.clone();
    let id = hq_core::tasks::create(
        &state,
        hq_core::tasks::NewTask {
            title: "Call the printer".into(),
            due_date: Some("2026-12-22".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(id.starts_with("tsk_"));
    assert!(hq_core::tasks::create(
        &state,
        hq_core::tasks::NewTask {
            title: " ".into(),
            ..Default::default()
        }
    )
    .await
    .is_err());
    assert!(hq_core::tasks::create(
        &state,
        hq_core::tasks::NewTask {
            title: "x".into(),
            due_date: Some("12/22".into()),
            ..Default::default()
        }
    )
    .await
    .is_err());
    let owner = app.user(Role::Owner).clone();
    let aid = audit::log(
        &state,
        Some(&owner),
        "finance.expense.added",
        "Morgan added a $240 expense",
        Some(("transaction", "txn_1")),
        json!({}),
    )
    .await
    .unwrap();
    let row = db::row(
        &app.conn(),
        "SELECT actor_name, target_id, detail FROM activity WHERE id = ?1",
        [&aid],
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        row,
        json!({ "actor_name": "Morgan Lee", "target_id": "txn_1", "detail": null })
    );

    // Job details: the error text is for owners and admins only.
    let jid = state
        .jobs
        .enqueue("nobody.handles.this", json!({}))
        .await
        .unwrap();
    app.conn()
        .execute("UPDATE jobs SET status = 'failed', last_error = 'Something went wrong on our side: disk full' WHERE id = ?1", [&jid])
        .unwrap();
    let (s, j) = app
        .as_role(Role::Viewer)
        .get(&format!("/api/jobs/{jid}"))
        .await;
    assert_eq!(s, 200);
    assert_eq!(j["status"], "failed");
    assert!(j.get("last_error").is_none());
    let (_, j) = app
        .as_role(Role::Admin)
        .get(&format!("/api/jobs/{jid}"))
        .await;
    assert!(j["last_error"].as_str().unwrap().contains("disk full"));
    let (s, _) = app.anonymous().get(&format!("/api/jobs/{jid}")).await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn event_streams_close_when_the_server_stops() {
    let app = app(vec![]).await;
    let client = app.as_role(Role::Owner);
    let req = Request::builder()
        .uri("/api/events")
        .header(
            header::COOKIE,
            format!("hq_session={}", client.session().unwrap()),
        )
        .body(Body::empty())
        .unwrap();
    let res = app.router.clone().oneshot(req).await.unwrap();
    let mut body = res.into_body().into_data_stream();
    let mut buf = String::new();
    assert_eq!(next_event(&mut body, &mut buf).await["topic"], "hello");
    hq_core::app::stopping(&app.state);
    // Without this the server would wait forever for every open browser when it is asked to stop.
    let end = tokio::time::timeout(StdDuration::from_secs(5), async {
        while let Some(chunk) = body.next().await {
            chunk.unwrap();
        }
    })
    .await;
    assert!(end.is_ok(), "the stream ended");
}

#[tokio::test]
async fn cancelling_or_retrying_a_repeating_job_keeps_it_repeating() {
    let m = ModuleDef::new("tickmod", Router::new).jobs(|r| {
        r.on("test.tick", |_s: AppState, _j| async { Ok(()) });
        r.every("test.tick", StdDuration::from_secs(900));
    });
    let app = app(vec![m]).await;
    app.state.jobs.prepare().await.unwrap();
    let live = || {
        app.state.db.call(|c| {
            db::rows(c, "SELECT id, run_at FROM jobs WHERE key = 'every:test.tick' AND status = 'queued'", [])
        })
    };
    let first = live().await.unwrap();
    assert!(app.state.jobs.cancel(first[0]["id"].as_str().unwrap()).await.unwrap());
    let next = live().await.unwrap();
    assert_eq!(next.len(), 1, "the next run is still scheduled");
    assert_ne!(next[0]["id"], first[0]["id"]);
    assert!(next[0]["run_at"].as_str() > first[0]["run_at"].as_str());

    // A failed run with the next one already waiting: Try again brings that one forward instead of failing.
    let old = first[0]["id"].as_str().unwrap().to_string();
    let o = old.clone();
    app.state.db.call(move |c| Ok(c.execute("UPDATE jobs SET status = 'failed' WHERE id = ?1", [o])?)).await.unwrap();
    assert!(app.state.jobs.retry(&old).await.unwrap());
    let after = live().await.unwrap();
    assert_eq!(after.len(), 1);
    assert!(after[0]["run_at"].as_str() < next[0]["run_at"].as_str());
}
