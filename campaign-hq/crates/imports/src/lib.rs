//! The `imports` module: the connections hub for the campaign's other tools.
//!
//! - **Import files** ([`routes`], [`ingest`]): exports from NGP, VAN, Switchboard, Scale to Win, NGP email or any
//!   list, as CSV, TSV or .xlsx. The columns are guessed from their names ([`detect`]), the person checks and fixes
//!   the guess on a mapping screen (remembered per file layout), sees a preview, then imports. People are matched to
//!   donors and inbox contacts by VAN ID, then email, then phone, then name and ZIP. Importing the same rows again
//!   never doubles them.
//! - **A person's timeline** and **the field numbers** ([`timeline`]): every gift, promise, call, door knock, text,
//!   email, inbox message and note for one person, newest first; doors knocked this week and who gave after a knock.
//! - **Pick up exports automatically** ([`folder`]): a watched folder (desktop and home-PC installs) where exports
//!   whose layout was already mapped are imported once each, by themselves.
//! - **VAN's official API** ([`van`]), optional and read only, behind a settings form.
//! - **Sign-in and sync** ([`signin`]): for tools with no other way in, a browser window with its own saved profile
//!   reads the tables on a page the person opened, and can re-read them every day. Read only, and never pointed at
//!   VAN or NGP (party data rules: those go through file import or the official API).
//!
//! Nothing here sends, posts or changes anything in another tool. NGP keeps compliance filing and mass sending.

use hq_core::prelude::*;

pub mod connector;
pub mod detect;
pub mod folder;
pub mod ingest;
pub mod routes;
pub mod sample;
pub mod signin;
pub mod table;
pub mod text;
pub mod timeline;
pub mod van;
pub mod xlsx;

/// The tables this module owns (core migrations are never edited).
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "imports_001_hub",
    "CREATE TABLE imp_batches (
       id TEXT PRIMARY KEY,
       source TEXT NOT NULL,             -- upload | signin | van_api | folder | sample
       source_ref TEXT,                  -- the sign-in source id or the folder file
       filename TEXT,
       file_id TEXT,                     -- files.id of the table as uploaded or read
       kind TEXT NOT NULL,
       tool TEXT NOT NULL,
       layout_key TEXT NOT NULL,
       headers_json TEXT NOT NULL,
       mapping_json TEXT NOT NULL,
       rows_total INTEGER NOT NULL DEFAULT 0,
       status TEXT NOT NULL DEFAULT 'preview', -- preview | done | failed
       rows_new INTEGER NOT NULL DEFAULT 0, rows_dupe INTEGER NOT NULL DEFAULT 0,
       rows_skipped INTEGER NOT NULL DEFAULT 0,
       people_matched INTEGER NOT NULL DEFAULT 0, people_unmatched INTEGER NOT NULL DEFAULT 0,
       counts_json TEXT NOT NULL DEFAULT '{}',
       skips_json TEXT NOT NULL DEFAULT '[]',
       error TEXT,
       sample INTEGER NOT NULL DEFAULT 0,
       created_by TEXT, created_at TEXT NOT NULL, imported_at TEXT
     );
     CREATE INDEX imp_b_created ON imp_batches(created_at);
     CREATE TABLE imp_layouts (
       key TEXT PRIMARY KEY,
       kind TEXT NOT NULL, tool TEXT NOT NULL,
       mapping_json TEXT NOT NULL,
       headers_json TEXT NOT NULL,
       saved_by TEXT, saved_at TEXT NOT NULL
     );
     CREATE TABLE imp_people (
       id TEXT PRIMARY KEY,
       van_id TEXT, email TEXT COLLATE NOCASE, phone TEXT,
       first_name TEXT, last_name TEXT, zip TEXT,
       donor_id TEXT, contact_id TEXT,
       match_how TEXT,                   -- van_id | email | phone | name_zip
       sample INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     );
     CREATE INDEX imp_p_van ON imp_people(van_id);
     CREATE INDEX imp_p_email ON imp_people(email);
     CREATE INDEX imp_p_phone ON imp_people(phone);
     CREATE INDEX imp_p_donor ON imp_people(donor_id);
     CREATE INDEX imp_p_contact ON imp_people(contact_id);
     CREATE TABLE imp_events (
       id TEXT PRIMARY KEY,
       row_key TEXT NOT NULL UNIQUE,     -- the export's own row id, else a hash of the row: stops doubles
       batch_id TEXT NOT NULL,
       person_id TEXT NOT NULL,
       kind TEXT NOT NULL,               -- door | call | text | email | donation | pledge | list | other
       at TEXT NOT NULL,                 -- UTC
       local_date TEXT NOT NULL,
       result TEXT, direction TEXT, amount_cents INTEGER, by_name TEXT, detail TEXT,
       sample INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL
     );
     CREATE INDEX imp_e_person ON imp_events(person_id, at);
     CREATE INDEX imp_e_kind_date ON imp_events(kind, local_date);
     CREATE TABLE imp_sources (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       start_url TEXT NOT NULL,
       page_url TEXT,
       status TEXT NOT NULL DEFAULT 'needs_signin', -- needs_signin | ready | signed_out | layout_changed | error
       table_headers_json TEXT,
       layout_key TEXT, kind TEXT, tool TEXT,
       sync_on INTEGER NOT NULL DEFAULT 0, sync_time TEXT NOT NULL DEFAULT '07:00',
       last_sync_at TEXT, last_rows INTEGER, last_new INTEGER, last_error TEXT,
       sample INTEGER NOT NULL DEFAULT 0,
       created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     );
     CREATE TABLE imp_captures (
       id TEXT PRIMARY KEY,
       source_id TEXT NOT NULL,
       at TEXT NOT NULL,
       page_url TEXT, page_title TEXT,
       tables_json TEXT NOT NULL
     );
     CREATE INDEX imp_c_source ON imp_captures(source_id, at);
     CREATE TABLE imp_folder_files (
       path TEXT PRIMARY KEY,            -- the file's full path
       size INTEGER NOT NULL,
       modified TEXT,
       sha TEXT,
       status TEXT NOT NULL,             -- waiting | imported | no_layout | failed | duplicate
       batch_id TEXT, note TEXT,
       seen_at TEXT NOT NULL, done_at TEXT
     );
     CREATE INDEX imp_ff_sha ON imp_folder_files(sha);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("imports", routes::routes)
        .migrations(MIGRATIONS)
        .jobs(register_jobs)
        .start(|state| {
            Box::pin(async move {
                connector::register(&state);
                signin::schedule_all(&state).await?;
                folder::schedule_reminder(&state).await?;
                Ok(())
            })
        })
}

fn register_jobs(r: &mut JobRegistry) {
    signin::jobs(r);
    folder::jobs(r);
    van::jobs(r);
}

/// Who may bring files in (the same people who may edit fundraising: owners, admins, staff).
pub fn need_import(user: &User) -> Result<()> {
    if user.can(Perm::EditFundraising) {
        Ok(())
    } else {
        Err(forbidden("Only the campaign's staff and admins can bring in files from other tools."))
    }
}

/// Owners and admins: the connections themselves (VAN key, sign-in sources, the watched folder).
pub fn need_connections(user: &User) -> Result<()> {
    if user.can(Perm::ManageConnections) {
        Ok(())
    } else {
        Err(forbidden("Only an owner or admin can change connections."))
    }
}
