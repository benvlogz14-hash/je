//! The `field` module: door knocking for campaigns that cannot afford VAN.
//!
//! - **The voter file** ([`voterfile`]): the state's voter list and vote history (a Colorado preset for the
//!   Secretary of State's EX-003 list and EX-002 history, and a plain preset for any state), read as a stream so a
//!   file of hundreds of thousands of rows never sits in memory, written in batches inside transactions, with
//!   progress through the jobs system. A newer copy of the file updates voters by their voter ID, keeps what changed,
//!   and marks voters who are no longer in it. Voters are tied to donors and inbox contacts with the imports module's
//!   matching (phone, then name and ZIP).
//! - **Target lists and walk lists** ([`universe`], [`lists`]): filters in plain words with a live count, then lists
//!   of about 50 doors cut by street, odd side up and even side back, one door per household.
//! - **Canvassing** ([`canvass`]): the volunteer's phone page, results queued on the phone while offline and sent
//!   when the connection is back (each result has its own id, so sending twice saves once); a share link for outside
//!   volunteers that opens only their list. Every knock goes on the person's timeline (the imports module's
//!   `imp_events`), so the donor's page, the Field card and the dashboard all see it.
//! - **The dashboard** ([`dashboard`]): progress per list and volunteer, contact rate, support, doors per day, and a
//!   spreadsheet of results.
//!
//! The voter list may only be used for the campaign's political and election work, never commercially: the import
//! page asks a person to agree to that once, and every export is written to the activity feed.

use hq_core::prelude::*;

pub mod canvass;
pub mod dashboard;
pub mod lists;
pub mod routes;
pub mod sample;
pub mod universe;
pub mod voterfile;

/// The tables this module owns.
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "field_001_voters",
    "CREATE TABLE fld_voters (
       id TEXT PRIMARY KEY,
       voter_id TEXT NOT NULL UNIQUE,     -- the state's own voter ID
       first_name TEXT, middle_name TEXT, last_name TEXT, suffix TEXT,
       house_num INTEGER, house_text TEXT, street TEXT, street_key TEXT, unit TEXT,
       address TEXT, city TEXT, zip TEXT, county TEXT, precinct TEXT,
       house_district TEXT, senate_district TEXT, congressional TEXT,
       party TEXT NOT NULL DEFAULT 'OTH', party_raw TEXT,
       birth_year INTEGER, gender TEXT, phone TEXT, status TEXT, reg_date TEXT,
       household_key TEXT NOT NULL,
       row_hash TEXT NOT NULL,
       donor_id TEXT, contact_id TEXT, person_id TEXT,
       seen_import TEXT, removed_at TEXT,
       sample INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     );
     CREATE INDEX fld_v_street ON fld_voters(street_key, house_num);
     CREATE INDEX fld_v_household ON fld_voters(household_key);
     CREATE INDEX fld_v_precinct ON fld_voters(precinct);
     CREATE INDEX fld_v_city ON fld_voters(city);
     CREATE INDEX fld_v_zip ON fld_voters(zip);
     CREATE INDEX fld_v_name ON fld_voters(last_name, first_name);
     CREATE INDEX fld_v_donor ON fld_voters(donor_id);
     CREATE TABLE fld_voter_changes (
       id INTEGER PRIMARY KEY,
       voter_ref TEXT NOT NULL,           -- fld_voters.id
       import_id TEXT,
       at TEXT NOT NULL,
       what TEXT NOT NULL,                -- added | changed | removed | back
       before_json TEXT, after_json TEXT
     );
     CREATE INDEX fld_vc_voter ON fld_voter_changes(voter_ref, at);
     CREATE TABLE fld_history (
       voter_id TEXT NOT NULL,            -- the state's voter ID (history can arrive before the voter list)
       election_date TEXT NOT NULL,
       election_type TEXT, method TEXT, party TEXT,
       PRIMARY KEY (voter_id, election_date)
     ) WITHOUT ROWID;
     CREATE TABLE fld_elections (
       date TEXT PRIMARY KEY,
       kind TEXT, description TEXT,
       voters INTEGER NOT NULL DEFAULT 0
     );
     CREATE TABLE fld_imports (
       id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,                -- voters | history
       preset TEXT NOT NULL,
       filename TEXT NOT NULL,
       path TEXT NOT NULL,                -- the upload's name inside <data>/field/uploads
       bytes INTEGER NOT NULL DEFAULT 0,
       headers_json TEXT NOT NULL,
       mapping_json TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'preview', -- preview | running | done | failed
       job_id TEXT,
       mark_removed INTEGER NOT NULL DEFAULT 1,
       counts_json TEXT NOT NULL DEFAULT '{}',
       skips_json TEXT NOT NULL DEFAULT '[]',
       error TEXT,
       sample INTEGER NOT NULL DEFAULT 0,
       created_by TEXT, created_at TEXT NOT NULL, done_at TEXT, millis INTEGER
     );
     CREATE TABLE fld_layouts (
       key TEXT PRIMARY KEY,
       kind TEXT NOT NULL, preset TEXT NOT NULL, mapping_json TEXT NOT NULL,
       saved_at TEXT NOT NULL
     );
     CREATE TABLE fld_lists (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       filters_json TEXT NOT NULL DEFAULT '{}',
       described TEXT,
       assignee_id TEXT,
       due_date TEXT,
       status TEXT NOT NULL DEFAULT 'open', -- open | done | archived
       doors INTEGER NOT NULL DEFAULT 0,
       voters INTEGER NOT NULL DEFAULT 0,
       sample INTEGER NOT NULL DEFAULT 0,
       created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     );
     CREATE INDEX fld_l_assignee ON fld_lists(assignee_id, status);
     CREATE TABLE fld_list_doors (
       list_id TEXT NOT NULL,
       seq INTEGER NOT NULL,
       household_key TEXT NOT NULL,
       address TEXT NOT NULL, street TEXT, house_num INTEGER, side TEXT, city TEXT, zip TEXT,
       PRIMARY KEY (list_id, seq)
     );
     CREATE INDEX fld_ld_household ON fld_list_doors(household_key);
     CREATE TABLE fld_list_voters (
       list_id TEXT NOT NULL,
       voter_ref TEXT NOT NULL,
       household_key TEXT NOT NULL,
       PRIMARY KEY (list_id, voter_ref)
     );
     CREATE INDEX fld_lv_household ON fld_list_voters(list_id, household_key);
     CREATE TABLE fld_knocks (
       id TEXT PRIMARY KEY,
       client_id TEXT NOT NULL,           -- made by the phone, so a result sent twice is saved once
       list_id TEXT NOT NULL,
       household_key TEXT NOT NULL,
       voter_ref TEXT NOT NULL,
       result TEXT NOT NULL,              -- not_home | talked | refused | moved | inaccessible | come_back
       support INTEGER, issues_json TEXT NOT NULL DEFAULT '[]', notes TEXT, follow_json TEXT NOT NULL DEFAULT '[]',
       by_user TEXT, by_share TEXT, by_name TEXT,
       at TEXT NOT NULL, local_date TEXT NOT NULL,
       sample INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL,
       UNIQUE (client_id, voter_ref)
     );
     CREATE INDEX fld_k_voter ON fld_knocks(voter_ref, at);
     CREATE INDEX fld_k_list ON fld_knocks(list_id, household_key);
     CREATE INDEX fld_k_date ON fld_knocks(local_date);
     CREATE TABLE fld_shares (
       id TEXT PRIMARY KEY,
       list_id TEXT NOT NULL,
       token_hash TEXT NOT NULL UNIQUE,
       name TEXT NOT NULL,
       expires_at TEXT NOT NULL,
       revoked_at TEXT,
       created_by TEXT, created_at TEXT NOT NULL, last_used_at TEXT
     );
     CREATE INDEX fld_s_list ON fld_shares(list_id);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("field", routes::routes)
        .migrations(MIGRATIONS)
        .public_routes(canvass::public_routes)
        .jobs(voterfile::jobs)
}

/// Owners, admins and staff run the field program: import the voter file, build lists, assign and canvass.
pub fn need_manage(user: &User) -> Result<()> {
    if is_manager(user) {
        Ok(())
    } else {
        Err(forbidden("Only the campaign's staff and admins can change the field program."))
    }
}

pub fn is_manager(user: &User) -> bool {
    matches!(user.role, Role::Owner | Role::Admin | Role::Staff)
}

/// Who may see voters' names and addresses: managers, and anyone looking at a list given to them.
pub fn can_see_voters(user: &User) -> bool {
    is_manager(user) || (user.can(Perm::ViewDonors) && user.role != Role::Viewer)
}
