//! The sample mailbox and morning brief for a sample campaign about a real candidate: made-up people and groups only,
//! nothing said about the candidate, private to the candidate, and the brief written by the template every time.

use hq_core::prelude::*;
use hq_devkit::test::app;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sample_mail_and_brief_invent_nothing_about_the_candidate() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Jacque Howard").await.expect("candidate");
    hq_server::seed_demo(&t.state).await.expect("seed");
    let cand = t.as_role(Role::Candidate);

    let mut all = String::new();
    let (_, list) = cand.get("/api/mail/threads").await;
    let items = list["items"].as_array().unwrap();
    assert!(items.len() >= 20, "{list}");
    for it in items {
        let (_, th) = cand.get(&format!("/api/mail/threads/{}", it["key"].as_str().unwrap())).await;
        all.push_str(&th.to_string());
    }
    let (_, b) = cand.get("/api/brief").await;
    assert_eq!(b["brief"]["by"], "template", "{b}");
    assert!(b["brief"]["text"].as_str().unwrap().starts_with("Good morning, Jacque. Here is your day."), "{b}");
    all.push_str(&b.to_string());
    all.push_str(&hq_mail::sample::all_text());

    let banned = ["Jane", " Doe", "State Senate", "12th district", "former teacher", "proud to be endorsed", "fight for", "marshes", "Howard"];
    // "Janet" is one of the made-up first names, not Jane.
    let said = all.replace("Janet", "");
    let found: Vec<String> = banned.iter().filter_map(|w| said.find(*w).map(|i| said[i..].chars().take(60).collect())).collect();
    assert!(found.is_empty(), "the sample mail or brief says {found:?}");
    assert!(all.contains("Hi Jacque"), "the sample mail greets the candidate by first name");

    // Staff sees only the two shared threads; the owner has no mailbox and no brief of their own yet.
    let (_, s) = t.as_role(Role::Staff).get("/api/mail/shared").await;
    assert_eq!(s["items"].as_array().unwrap().len(), 2);
    let (_, o) = t.as_role(Role::Owner).get("/api/mail/threads").await;
    assert_eq!(o["items"].as_array().unwrap().len(), 0);
    let (_, ob) = t.as_role(Role::Owner).get("/api/brief").await;
    assert!(ob["brief"].is_null());

    // Seeding again gives the same, never doubles.
    hq_server::seed_demo(&t.state).await.expect("again");
    let (_, list2) = cand.get("/api/mail/threads").await;
    assert_eq!(list2["items"].as_array().unwrap().len(), items.len());
    let (_, b2) = cand.get("/api/brief").await;
    assert_eq!(b2["history"].as_array().unwrap().len(), 1);
}
