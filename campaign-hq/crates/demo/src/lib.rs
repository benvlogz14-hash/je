//! Sample data for "Jane Doe for State Senate" (a made-up campaign). Only this crate creates sample data, and the
//! app labels it as sample while the setting `campaign.sample_data` is on.
//!
//! For now this is a stub: `seed` only switches the sample label on. Another builder fills it in later.

use hq_core::prelude::*;

/// How many sample records `seed` made, by kind (all zero in the stub).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct SeedReport {
    pub people: usize,
    pub contributions: usize,
    pub donors: usize,
    pub transactions: usize,
    pub contacts: usize,
    pub messages: usize,
    pub flows: usize,
    pub events: usize,
    pub tasks: usize,
}

/// Fills the app with sample data and switches the "Sample data" label on.
pub async fn seed(state: &AppState) -> Result<SeedReport> {
    state
        .settings
        .set("campaign.sample_data", &true, None)
        .await?;
    Ok(SeedReport::default())
}

/// Removes the sample data and switches the label off.
pub async fn clear(state: &AppState) -> Result<()> {
    state
        .settings
        .set("campaign.sample_data", &false, None)
        .await?;
    Ok(())
}
