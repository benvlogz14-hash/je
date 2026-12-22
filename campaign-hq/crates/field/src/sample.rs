//! Made-up field data for the sample campaign: a Colorado-style voter list of about 2,000 voters in four invented
//! towns on invented streets, four elections of vote history, three walk lists and about 150 door knocks over the last
//! two weeks by three sample volunteers. A few voters share a name and phone with sample donors, so their pages show
//! both the gifts and the knocks. Nothing here is a real person, address or fact about any candidate.
//!
//! The list goes through the real importer (the Colorado layout), so the sample shows exactly what an import does.

use chrono::Duration as Days;
use hq_core::prelude::*;

use crate::canvass::{save_results, ResultIn, Sender};
use crate::lists::create_lists;
use crate::universe::Filters;
use crate::voterfile::{self, uploads_dir, CO_HISTORY_HEADERS, CO_VOTER_HEADERS};

#[derive(Debug, Default, Serialize)]
pub struct SampleReport {
    pub voters: i64,
    pub votes: i64,
    pub lists: i64,
    pub knocks: i64,
    pub linked: i64,
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[(self.next() as usize) % xs.len()]
    }
    fn below(&mut self, n: i64) -> i64 {
        (self.next() % n.max(1) as u64) as i64
    }
    fn chance(&mut self, pct: i64) -> bool {
        self.below(100) < pct
    }
}

/// (town, ZIP, precinct prefix, streets)
pub const TOWNS: &[(&str, &str, &str, &[&str])] = &[
    ("Larkfield", "80990", "71", &["Juniper Bend Rd", "Larch Way", "Sagebrush Ct", "Kestrel Ln", "Bramble St", "Pika Pl"]),
    ("Brindle Creek", "80991", "72", &["Tamarack Ave", "Cinder Ridge Rd", "Willet St", "Fennel Ct"]),
    ("Halvorsen", "80992", "73", &["Ochre Mesa Dr", "Dunlin Way", "Marten Ave"]),
    ("Quillmont", "80993", "74", &["Yarrow Ln", "Thimble Rd", "Aspen Hollow Dr"]),
];

const FIRST: &[&str] = &[
    "Avery", "Bruno", "Celia", "Dario", "Elsie", "Felix", "Greta", "Hollis", "Ines", "Joaquin", "Kira", "Leon", "Mireya", "Nils", "Odette",
    "Pavel", "Quinn", "Rhea", "Soren", "Talia", "Ulric", "Vera", "Wes", "Ximena", "Yael", "Zane", "Amara", "Bodhi", "Corin", "Delphine",
    "Emil", "Farah", "Gus", "Hana", "Ivor", "Juno", "Kofi", "Lorna", "Milo", "Nadia", "Orrin", "Petra", "Rafa", "Sabine", "Teo", "Una",
];
const LAST: &[&str] = &[
    "Abernathy", "Bellweather", "Castellan", "Dunmore", "Eckhart", "Fairbanks", "Galloway", "Halloran", "Ingersoll", "Jessup", "Kowalczyk",
    "Lindqvist", "Mendelson", "Northcott", "Okonkwo", "Pemberton", "Quintero", "Radcliffe", "Sorensen", "Thackeray", "Underhill", "Valdivia",
    "Whitcombe", "Yarborough", "Zielinski", "Ashdown", "Brightwater", "Carrow", "Delacroix", "Emberly", "Fitzroy", "Grantham", "Hartigan",
];
const VOLUNTEERS: &[&str] = &["Rosa M.", "Devin P.", "Tomas K."];
const ELECTIONS: &[(&str, &str, &str)] = &[
    ("2020-11-03", "General", "2020 General Election"),
    ("2022-06-28", "Primary", "2022 Primary Election"),
    ("2022-11-08", "General", "2022 General Election"),
    ("2024-11-05", "General", "2024 General Election"),
];

/// Removes the sample's own rows.
pub async fn clear(state: &AppState) -> Result<()> {
    let files: Vec<String> = state
        .db
        .tx(|tx| {
            let files: Vec<String> = {
                let mut st = tx.prepare("SELECT path FROM fld_imports WHERE sample = 1 AND path IS NOT NULL")?;
                let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
                v
            };
            tx.execute("DELETE FROM imp_events WHERE batch_id = 'field' AND sample = 1", [])?;
            tx.execute("DELETE FROM imp_people WHERE sample = 1 AND id NOT IN (SELECT person_id FROM imp_events)", [])?;
            tx.execute("DELETE FROM fld_knocks WHERE sample = 1", [])?;
            tx.execute("DELETE FROM fld_shares WHERE list_id IN (SELECT id FROM fld_lists WHERE sample = 1)", [])?;
            tx.execute("DELETE FROM fld_list_doors WHERE list_id IN (SELECT id FROM fld_lists WHERE sample = 1)", [])?;
            tx.execute("DELETE FROM fld_list_voters WHERE list_id IN (SELECT id FROM fld_lists WHERE sample = 1)", [])?;
            tx.execute("DELETE FROM fld_lists WHERE sample = 1", [])?;
            tx.execute("DELETE FROM fld_voter_changes WHERE voter_ref IN (SELECT id FROM fld_voters WHERE sample = 1)", [])?;
            tx.execute("DELETE FROM fld_history WHERE voter_id IN (SELECT voter_id FROM fld_voters WHERE sample = 1)", [])?;
            tx.execute("DELETE FROM fld_voters WHERE sample = 1", [])?;
            tx.execute("DELETE FROM fld_elections WHERE date NOT IN (SELECT DISTINCT election_date FROM fld_history)", [])?;
            tx.execute("DELETE FROM fld_imports WHERE sample = 1", [])?;
            Ok(files)
        })
        .await?;
    for f in files {
        if ids::is_id(&f, "fup") {
            let _ = tokio::fs::remove_file(uploads_dir(state).join(f)).await;
        }
    }
    Ok(())
}

fn csv_line(cells: &[String]) -> String {
    cells
        .iter()
        .map(|c| if c.contains([',', '"']) { format!("\"{}\"", c.replace('"', "\"\"")) } else { c.clone() })
        .collect::<Vec<_>>()
        .join(",")
}

/// The sample voter list and history as CSV text (Colorado layout). Donors given here share a name and phone.
pub fn files(donors: &[(String, String, Option<String>)], n: usize) -> (String, String, Vec<String>) {
    let mut rng = Rng(80990_2026);
    let mut voters = csv_line(&CO_VOTER_HEADERS.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    voters.push('\n');
    let mut history = csv_line(&CO_HISTORY_HEADERS.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    history.push('\n');
    let col = |name: &str| CO_VOTER_HEADERS.iter().position(|h| *h == name).expect("column");
    let mut donor_vids = Vec::new();
    let mut made = 0usize;
    let mut vid = 6_204_000i64;
    'outer: for (ti, (town, zip, pct, streets)) in TOWNS.iter().enumerate() {
        let share = [0.40, 0.25, 0.20, 0.15][ti];
        let target = ((n as f64) * share) as usize;
        let mut in_town = 0usize;
        let mut si = 0usize;
        while in_town < target {
            let street = streets[si % streets.len()];
            si += 1;
            let houses = 18 + rng.below(30);
            for h in 0..houses {
                let num = 100 + h * 2 + if rng.chance(50) { 1 } else { 0 } + (si as i64 % 3) * 100;
                let apartments = rng.chance(6);
                let units: Vec<Option<String>> = if apartments { (1..=4).map(|u| Some(u.to_string())).collect() } else { vec![None] };
                for unit in units {
                    let family = *rng.pick(LAST);
                    let people = 1 + rng.below(if apartments { 2 } else { 4 });
                    for _ in 0..people {
                        if made >= n {
                            break 'outer;
                        }
                        vid += 7 + rng.below(40);
                        let mut row = vec![String::new(); CO_VOTER_HEADERS.len()];
                        let (first, last, phone) = if made % 79 == 5 && donor_vids.len() < donors.len() {
                            let d = &donors[donor_vids.len()];
                            donor_vids.push(vid.to_string());
                            (d.0.clone(), d.1.clone(), d.2.clone().unwrap_or_default())
                        } else {
                            let phone = if rng.chance(35) { format!("719555{:04}", rng.below(10000)) } else { String::new() };
                            (rng.pick(FIRST).to_string(), family.to_string(), phone)
                        };
                        let party = match rng.below(100) {
                            0..=33 => "DEM",
                            34..=68 => "UAF",
                            69..=93 => "REP",
                            94..=96 => "LBR",
                            _ => "GRN",
                        };
                        let year = 1942 + rng.below(64);
                        row[col("VOTER_ID")] = vid.to_string();
                        row[col("COUNTY_CODE")] = "99".into();
                        row[col("COUNTY")] = "SAMPLE".into();
                        row[col("LAST_NAME")] = last.to_uppercase();
                        row[col("FIRST_NAME")] = first.to_uppercase();
                        row[col("VOTER_NAME")] = format!("{} {}", first, last).to_uppercase();
                        row[col("STATUS_CODE")] = "A".into();
                        row[col("PRECINCT_NAME")] = format!("{pct}{:02}", 1 + (si % 4));
                        row[col("HOUSE_NUM")] = num.to_string();
                        let parts: Vec<&str> = street.split(' ').collect();
                        let (name, kind) = parts.split_at(parts.len() - 1);
                        row[col("STREET_NAME")] = name.join(" ").to_uppercase();
                        row[col("STREET_TYPE")] = kind[0].to_uppercase();
                        if let Some(u) = &unit {
                            row[col("UNIT_TYPE")] = "APT".into();
                            row[col("UNIT_NUM")] = u.clone();
                        }
                        row[col("RESIDENTIAL_ADDRESS")] = format!(
                            "{num} {}{}",
                            street.to_uppercase(),
                            unit.as_ref().map(|u| format!(" APT {u}")).unwrap_or_default()
                        );
                        row[col("RESIDENTIAL_CITY")] = town.to_uppercase();
                        row[col("RESIDENTIAL_STATE")] = "CO".into();
                        row[col("RESIDENTIAL_ZIP_CODE")] = zip.to_string();
                        row[col("REGISTRATION_DATE")] = format!("{:02}/{:02}/{}", 1 + rng.below(12), 1 + rng.below(28), (year + 18).max(1990).min(2024));
                        row[col("STATUS")] = if rng.chance(4) { "Inactive".into() } else { "Active".into() };
                        row[col("BIRTH_YEAR")] = year.to_string();
                        row[col("GENDER")] = rng.pick(&["Female", "Male", "Unknown"]).to_string();
                        row[col("PRECINCT")] = row[col("PRECINCT_NAME")].clone();
                        row[col("PARTY")] = party.into();
                        row[col("PHONE_NUM")] = phone;
                        row[col("CONGRESSIONAL")] = "9".into();
                        row[col("STATE_SENATE")] = "41".into();
                        row[col("STATE_HOUSE")] = format!("{}", 61 + ti);
                        voters.push_str(&csv_line(&row));
                        voters.push('\n');
                        // History: older and party voters vote more often.
                        let base = if year < 1970 { 85 } else if year < 1990 { 65 } else { 40 };
                        for (date, kind, desc) in ELECTIONS {
                            let odds = if *kind == "Primary" { base / 2 } else { base };
                            if year + 18 <= date[..4].parse::<i64>().unwrap_or(0) && rng.chance(odds) {
                                let method = rng.pick(&["Mail Ballot", "Mail Ballot", "Mail Ballot", "In Person"]);
                                let bparty = if *kind == "Primary" { if party == "REP" { "REP" } else { "DEM" } } else { "" };
                                history.push_str(&csv_line(&[
                                    vid.to_string(),
                                    kind.to_uppercase(),
                                    format!("{}/{}/{}", &date[5..7], &date[8..10], &date[..4]),
                                    desc.to_uppercase(),
                                    method.to_uppercase(),
                                    bparty.into(),
                                    "SAMPLE".into(),
                                ]));
                                history.push('\n');
                            }
                        }
                        made += 1;
                        in_town += 1;
                    }
                }
            }
        }
    }
    (voters, history, donor_vids)
}

/// Makes the sample. Safe to call again.
pub async fn seed(state: &AppState) -> Result<SampleReport> {
    clear(state).await?;
    let mut report = SampleReport::default();
    let donors: Vec<(String, String, Option<String>, String)> = state
        .db
        .call(|c| {
            let mut st = c.prepare(
                "SELECT first_name, last_name, phone, id FROM ab_donors WHERE first_name IS NOT NULL AND last_name IS NOT NULL ORDER BY id LIMIT 24",
            )?;
            let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .await?;
    let plain: Vec<(String, String, Option<String>)> = donors.iter().map(|d| (d.0.clone(), d.1.clone(), d.2.clone())).collect();
    let (voters_csv, history_csv, donor_vids) = files(&plain, 2000);
    let dir = uploads_dir(state);
    tokio::fs::create_dir_all(&dir).await?;
    let tz = time::tz(state);
    for (kind, text) in [("voters", voters_csv), ("history", history_csv)] {
        let fid = ids::new_id("fup");
        let path = dir.join(&fid);
        tokio::fs::write(&path, text.as_bytes()).await?;
        let (headers, _) = voterfile::sniff(&path, 0).map_err(invalid)?;
        let mapping = voterfile::guess_mapping(kind, &headers);
        let iid = ids::new_id("fim");
        let (k2, i2, f2, hj, mj, bytes) = (kind.to_string(), iid.clone(), fid.clone(), serde_json::to_string(&headers)?, serde_json::to_string(&mapping)?, text.len() as i64);
        let counts = state
            .db
            .call(move |c| {
                c.execute(
                    "INSERT INTO fld_imports (id, kind, preset, filename, path, bytes, headers_json, mapping_json, status, mark_removed, sample, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'running', 0, 1, ?9)",
                    params![
                        i2,
                        k2,
                        if k2 == "history" { "co_history" } else { "co_voters" },
                        if k2 == "history" { "sample-voter-history.txt" } else { "sample-voter-list.txt" },
                        f2,
                        bytes,
                        hj,
                        mj,
                        time::now()
                    ],
                )?;
                let started = std::time::Instant::now();
                let mut noop = |_: i64, _: u64| {};
                let (counts, skips) = if k2 == "history" {
                    voterfile::import_history(c, &path, &mapping, tz, &mut noop)?
                } else {
                    voterfile::import_voters(c, &i2, &path, &mapping, false, true, &time::now(), &mut noop)?
                };
                c.execute(
                    "UPDATE fld_imports SET status = 'done', counts_json = ?2, skips_json = ?3, done_at = ?4, millis = ?5 WHERE id = ?1",
                    params![i2, serde_json::to_string(&counts)?, serde_json::to_string(&skips)?, time::now(), started.elapsed().as_millis() as i64],
                )?;
                Ok(counts)
            })
            .await?;
        if kind == "history" {
            report.votes = counts.votes;
        } else {
            report.voters = counts.new + counts.changed + counts.same;
            report.linked = counts.linked;
        }
    }
    // Donors without a phone still tie to their voter (same name), as a person would by hand.
    let ties: Vec<(String, String)> = donor_vids.iter().cloned().zip(donors.iter().map(|d| d.3.clone())).collect();
    report.linked += state
        .db
        .call(move |c| {
            let mut n = 0;
            for (vid, did) in ties {
                n += c.execute("UPDATE fld_voters SET donor_id = ?2 WHERE voter_id = ?1 AND donor_id IS NULL AND sample = 1", params![vid, did])? as i64;
            }
            Ok(n)
        })
        .await?;
    // Three walk lists in Larkfield: Democrats and unaffiliated voters who vote now and then.
    let staff: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM users WHERE disabled_at IS NULL AND role IN ('staff', 'admin', 'owner') ORDER BY CASE role WHEN 'staff' THEN 0 ELSE 1 END, created_at LIMIT 3")?;
            let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
            Ok(v)
        })
        .await?;
    // The candidate walks the first list (candidates knock doors too), the staff the others.
    let candidate: Option<String> = state
        .db
        .call(|c| Ok(c.query_row("SELECT id FROM users WHERE disabled_at IS NULL AND role = 'candidate' ORDER BY created_at LIMIT 1", [], |r| r.get(0)).optional()?))
        .await?;
    let walkers: Vec<String> = candidate.into_iter().chain(staff.iter().cloned()).collect();
    let today = time::now_utc().with_timezone(&tz).date_naive();
    let list_ids = state
        .db
        .tx(move |tx| {
            let f = Filters {
                parties: vec!["DEM".into(), "UAF".into()],
                cities: vec!["Larkfield".into()],
                voted_min: 1,
                voted_of: 4,
                ..Filters::default()
            }
            .clean();
            let ids = create_lists(tx, &f, 55, "Larkfield", None, true)?;
            // Keep the three longest lists (a short street at a town edge makes a small one).
            let mut sized: Vec<(i64, usize, String)> = Vec::new();
            for (i, id) in ids.iter().enumerate() {
                let n: i64 = tx.query_row("SELECT COUNT(*) FROM fld_list_doors WHERE list_id = ?1", [id], |r| r.get(0))?;
                sized.push((-n, i, id.clone()));
            }
            sized.sort();
            let mut keep: Vec<(usize, String)> = sized.into_iter().take(3).map(|(_, i, id)| (i, id)).collect();
            keep.sort();
            let keep: Vec<String> = keep.into_iter().map(|(_, id)| id).collect();
            let ids: Vec<String> = ids.into_iter().filter(|id| !keep.contains(id)).collect();
            for extra in ids.iter() {
                tx.execute("DELETE FROM fld_list_doors WHERE list_id = ?1", [extra])?;
                tx.execute("DELETE FROM fld_list_voters WHERE list_id = ?1", [extra])?;
                tx.execute("DELETE FROM fld_lists WHERE id = ?1", [extra])?;
            }
            for (i, id) in keep.iter().enumerate() {
                tx.execute(
                    "UPDATE fld_lists SET assignee_id = ?2, due_date = ?3, name = ?4 || substr(name, instr(name, ':')) WHERE id = ?1",
                    params![
                        id,
                        walkers.get(i % walkers.len().max(1)),
                        (today + Days::days(3 + 4 * i as i64)).to_string(),
                        format!("Larkfield {}", i + 1)
                    ],
                )?;
            }
            Ok(keep)
        })
        .await?;
    report.lists = list_ids.len() as i64;
    // About 150 doors over the last two weeks.
    let now = time::now_utc();
    let mut rng = Rng(150_2026);
    let mut knocks = 0i64;
    for (li, list) in list_ids.iter().enumerate() {
        let l2 = list.clone();
        let doors: Vec<(String, Vec<String>)> = state
            .db
            .call(move |c| {
                let mut st = c.prepare(
                    "SELECT d.household_key, (SELECT json_group_array(voter_ref) FROM fld_list_voters lv WHERE lv.list_id = d.list_id AND lv.household_key = d.household_key)
                     FROM fld_list_doors d WHERE d.list_id = ?1 ORDER BY d.seq",
                )?;
                let v = st
                    .query_map([l2], |r| Ok((r.get::<_, String>(0)?, serde_json::from_str::<Vec<String>>(&r.get::<_, String>(1)?).unwrap_or_default())))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(v)
            })
            .await?;
        let take = [55usize, 50, 45][li % 3].min(doors.len());
        let mut items: Vec<(Sender, ResultIn)> = Vec::new();
        for (di, (door, voters)) in doors.iter().take(take).enumerate() {
            let who = VOLUNTEERS[(li + di / 18) % VOLUNTEERS.len()];
            let day = 13 - ((li * 5 + di / 6) as i64 % 14);
            let at = now - Days::days(day) - Days::minutes(60 + rng.below(240));
            let result = match rng.below(100) {
                0..=41 => "not_home",
                42..=79 => "talked",
                80..=87 => "refused",
                88..=91 => "come_back",
                92..=95 => "moved",
                _ => "inaccessible",
            };
            let talked = result == "talked";
            let one = if talked && voters.len() > 1 && rng.chance(50) { vec![voters[0].clone()] } else { vec![] };
            let issues: Vec<String> = if talked {
                let mut v = vec![rng.pick(crate::canvass::ISSUES).to_string()];
                if rng.chance(30) {
                    v.push(rng.pick(crate::canvass::ISSUES).to_string());
                }
                v.dedup();
                v
            } else {
                vec![]
            };
            let follow: Vec<String> = if talked && rng.chance(12) { vec![rng.pick(&["volunteer", "yard_sign", "donate"]).to_string()] } else { vec![] };
            let notes = if talked && rng.chance(25) {
                Some(rng.pick(&["Asked about early voting dates.", "Has a dog, use the side gate.", "Wants a call back in the evening.", "Undecided, leaning our way."]).to_string())
            } else {
                None
            };
            items.push((
                Sender { user_id: None, share_id: None, name: who.to_string() },
                ResultIn {
                    client_id: format!("sample-{li}-{di}"),
                    door: door.clone(),
                    voter_ids: one,
                    result: result.into(),
                    support: talked.then(|| 1 + rng.below(5)),
                    issues,
                    notes,
                    follow,
                    at: Some(time::fmt(at)),
                },
            ));
        }
        let l2 = list.clone();
        let n = state
            .db
            .tx(move |tx| {
                let mut n = 0;
                for (who, item) in items {
                    n += save_results(tx, &l2, std::slice::from_ref(&item), &who, tz, now, true)?.new;
                }
                Ok(n)
            })
            .await?;
        knocks += n;
    }
    report.knocks = knocks;
    state.bus.publish("field.voters.changed", json!({}));
    Ok(report)
}
