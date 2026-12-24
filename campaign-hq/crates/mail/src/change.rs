//! The few things that change the mailbox itself, each only when its owner pressed something: read or unread, archive,
//! move to Trash, and putting back. The folder is opened with SELECT for that one step, the UIDVALIDITY is checked, and
//! only the UIDs asked for are touched. Nothing is deleted for good: Delete moves to the Trash folder.

use std::collections::BTreeMap;

use hq_core::prelude::*;

use crate::imap::{caps, find, folders, must, name_of, open_folder, quoted, set, sign_in, timed, Folders, Login, Place, Session};

/// One email on the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spot {
    pub place: Place,
    pub validity: u32,
    pub uid: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dest {
    Trash,
    Archive,
}

fn moved_on() -> AppError {
    invalid("Your mailbox changed in the meantime. Wait a minute for the list to catch up, then try again.")
}

/// The emails by folder, each folder with one UIDVALIDITY.
fn by_place(spots: &[Spot]) -> BTreeMap<(Place, u32), Vec<u32>> {
    let mut m: BTreeMap<(Place, u32), Vec<u32>> = BTreeMap::new();
    for s in spots {
        m.entry((s.place, s.validity)).or_default().push(s.uid);
    }
    m
}

async fn select(s: &mut Session, folder: &str, validity: Option<u32>) -> Result<()> {
    let now = open_folder(s, folder, true).await?.validity;
    if validity.is_some_and(|v| now != v) {
        return Err(moved_on());
    }
    Ok(())
}

async fn store(s: &mut Session, uids: &[u32], what: &str) -> Result<()> {
    must(s, 60, "take that change", &format!("UID STORE {} {what}", set(uids)), |_| {}).await
}

/// Marks emails read or unread on the server.
pub async fn seen(l: &Login, spots: &[Spot], read: bool) -> Result<()> {
    if spots.is_empty() {
        return Ok(());
    }
    let mut s = sign_in(l).await?;
    let f = if spots.iter().all(|x| x.place == Place::Inbox) { Folders::default() } else { folders(&mut s).await? };
    for ((place, validity), uids) in by_place(spots) {
        let Some(folder) = name_of(&f, place) else { continue };
        select(&mut s, &folder, Some(validity)).await?;
        store(&mut s, &uids, if read { "+FLAGS (\\Seen)" } else { "-FLAGS (\\Seen)" }).await?;
        // Some servers say OK and change nothing, so look.
        let want = find(&mut s, 30, &format!("UID {} {}", set(&uids), if read { "UNSEEN" } else { "SEEN" })).await?;
        if !want.is_empty() {
            return Err(invalid("Your mailbox did not take that change."));
        }
    }
    let _ = timed(10, s.logout()).await;
    Ok(())
}

/// Moves these emails (in the folder that is open now) to another folder.
async fn shift(s: &mut Session, uids: &[u32], to: &str) -> Result<()> {
    let can = caps(s).await?;
    let (ids, to) = (set(uids), quoted(to)?);
    if can.contains("MOVE") {
        return must(s, 60, "move that email", &format!("UID MOVE {ids} {to}"), |_| {}).await;
    }
    // Copy first; only when that worked are the originals taken away, and only these.
    must(s, 60, "move that email", &format!("UID COPY {ids} {to}"), |_| {}).await?;
    store(s, uids, "+FLAGS (\\Deleted)").await?;
    if can.contains("UIDPLUS") {
        must(s, 60, "move that email", &format!("UID EXPUNGE {ids}"), |_| {}).await?;
    } else if find(s, 30, "DELETED").await?.iter().all(|u| uids.contains(u)) {
        // A plain EXPUNGE takes away everything marked deleted, so it is only used when that is exactly these.
        must(s, 60, "move that email", "EXPUNGE", |_| {}).await?;
    }
    Ok(())
}

/// Moves emails to the Trash, or out of the inbox (Gmail's All Mail, else the Archive folder).
pub async fn move_out(l: &Login, spots: &[Spot], dest: Dest) -> Result<()> {
    let mut s = sign_in(l).await?;
    let f = folders(&mut s).await?;
    let to = target(&f, dest)?;
    for ((place, validity), uids) in by_place(spots) {
        let Some(from) = name_of(&f, place) else { continue };
        select(&mut s, &from, Some(validity)).await?;
        shift(&mut s, &uids, &to).await?;
    }
    let _ = timed(10, s.logout()).await;
    Ok(())
}

fn target(f: &Folders, dest: Dest) -> Result<String> {
    match dest {
        Dest::Trash => f.trash.clone().ok_or_else(|| invalid("We could not find the Trash folder in this mailbox, so nothing was deleted.")),
        Dest::Archive => f.all.clone().or(f.archive.clone()).ok_or_else(|| invalid("This mailbox has no Archive folder, so the email stays where it is.")),
    }
}

/// Puts emails back where they were (Undo). They are found again by their Message-ID, because moving gave them new
/// numbers. Returns how many were put back.
pub async fn put_back(l: &Login, dest: Dest, mails: &[(String, Place)]) -> Result<usize> {
    let mut s = sign_in(l).await?;
    let f = folders(&mut s).await?;
    let from = target(&f, dest)?;
    let mut n = 0;
    for (id, place) in mails {
        let Some(back) = name_of(&f, *place) else { continue };
        select(&mut s, &from, None).await?;
        let hits = find(&mut s, 60, &format!("HEADER Message-ID {}", quoted(&format!("<{id}>"))?)).await?;
        let Some(uid) = hits.into_iter().max() else { continue };
        if f.all.as_deref() == Some(&from) {
            // Everything is always in All Mail; copying puts the inbox label back.
            must(&mut s, 60, "move that email", &format!("UID COPY {uid} {}", quoted(&back)?), |_| {}).await?;
        } else {
            shift(&mut s, &[uid], &back).await?;
        }
        n += 1;
    }
    let _ = timed(10, s.logout()).await;
    Ok(n)
}
