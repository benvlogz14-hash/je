//! The default categories and the first account, made once when the module first starts. Both stay editable.

use hq_core::prelude::*;

/// (system_key, name, direction, group, report line, FEC code, voter contact, fundraising cost, starter share in
/// basis points, tone, help). Lines and codes are from the research file (FEC Form 3 schema and the optional expense
/// codes 001 to 012); the starter shares are our own editable defaults, not a benchmark.
#[allow(clippy::type_complexity)]
pub const DEFAULT_CATEGORIES: &[(&str, &str, &str, &str, &str, &str, bool, bool, i64, &str, &str)] = &[
    ("checks", "Checks and cash gifts", "in", "Donations", "11a", "", false, false, 0, "mint", "Donations from people that did not come through ActBlue."),
    ("pac", "From PACs and other committees", "in", "Donations", "11c", "", false, false, 0, "mint", "Checks from political action committees."),
    ("party", "From the party", "in", "Donations", "11b", "", false, false, 0, "mint", "Money from a party committee."),
    ("candidate_gift", "Your own money (gift)", "in", "Candidate", "11d", "", false, false, 0, "sky", "Money the candidate gives the campaign and does not expect back."),
    ("candidate_loan", "Candidate loan", "in", "Loans", "13a", "", false, false, 0, "sky", "Money the candidate lends the campaign. Also add it under Debts and loans."),
    ("other_loan", "Other loans", "in", "Loans", "13b", "", false, false, 0, "sky", "A bank loan or a loan from someone else."),
    ("in_kind", "Gifts of goods or services", "in", "Donations", "11a", "", false, false, 0, "mint", "No cash changes hands, but it is still a donation (and the same amount counts as spending)."),
    ("transfer_in", "From your other committees", "in", "Other", "12", "", false, false, 0, "slate", "Money moved in from the candidate's other committees."),
    ("vendor_refund", "Money back from vendors", "in", "Other", "14", "", false, false, 0, "slate", "Refunds and rebates from people you paid."),
    ("interest", "Interest", "in", "Other", "15", "", false, false, 0, "slate", "Bank interest and any other money that is not a donation."),
    ("public_funds", "Public funds", "in", "Other", "15", "", false, false, 0, "slate", "Grants or matching money from a public financing program."),
    ("staff", "Staff and payroll", "out", "Running the campaign", "17", "001", false, false, 1000, "butter", "Pay, payroll taxes, benefits, stipends."),
    ("consultants", "Consultants", "out", "Running the campaign", "17", "001", false, false, 500, "butter", "General, media, mail, digital, field and compliance consultants."),
    ("digital", "Digital ads", "out", "Reaching voters", "17", "004", true, false, 1500, "lavender", "Online ads, texting, email tools, the website."),
    ("mail", "Printing and mail", "out", "Reaching voters", "17", "006", true, false, 2500, "lavender", "Design, printing, postage and lists."),
    ("paid_media", "Paid media", "out", "Reaching voters", "17", "004", true, false, 1000, "lavender", "TV, radio, streaming, print and outdoor ads."),
    ("field", "Field", "out", "Reaching voters", "17", "006", true, false, 1500, "lavender", "Canvassing, phones, the voter file, literature, signs, election day."),
    ("events", "Events", "out", "Running the campaign", "17", "007", false, false, 200, "rose", "Rallies, town halls, venues, sound, food."),
    ("fundraising", "Fundraising costs", "out", "Raising money", "17", "003", false, true, 800, "mint", "Fundraising events, call-time tools, the donor database."),
    ("polling", "Polling and research", "out", "Running the campaign", "17", "005", false, false, 0, "sky", "Polls, research, focus groups."),
    ("compliance", "Compliance and legal", "out", "Running the campaign", "17", "001", false, false, 300, "slate", "Treasurer, compliance firm, lawyers, filing software."),
    ("office", "Office and rent", "out", "Running the campaign", "17", "001", false, false, 300, "sand", "Rent, utilities, phones, supplies, software, insurance."),
    ("travel", "Travel and mileage", "out", "Running the campaign", "17", "002", false, false, 100, "peach", "Mileage, fares, lodging, meals on the road."),
    ("fees", "Bank and card fees", "out", "Running the campaign", "17", "001", false, false, 100, "sand", "Bank and card fees, filing fees, ballot access, permits."),
    ("gifts", "Gifts to other campaigns and groups", "out", "Other", "21", "011", false, false, 0, "slate", "Other candidates, party dinners, dues, charity."),
    ("repay_candidate", "Paying back the candidate", "out", "Loans", "19a", "009", false, false, 0, "sky", "Repaying a loan from the candidate."),
    ("repay_other", "Paying back other loans", "out", "Loans", "19b", "009", false, false, 0, "sky", "Repaying a bank or other loan."),
    ("refunds", "Donations given back", "out", "Other", "20a", "010", false, false, 0, "rose", "Returning a donation (not through ActBlue)."),
    ("transfer_out", "To your other committees", "out", "Other", "18", "008", false, false, 0, "slate", "Money moved out to the candidate's other committees."),
    ("reserve", "Reserve", "out", "Budget only", "", "", false, false, 200, "sage", "A budget line for money held back. Never use it for an actual payment."),
];

/// Makes the default categories, one account and the settings once. Safe to run on every start.
pub async fn ensure_defaults(state: &AppState) -> Result<()> {
    let done: bool = state.settings.get_or("finance.seeded_v1", false).await?;
    if done {
        return Ok(());
    }
    state
        .db
        .tx(|tx| {
            for (i, (key, name, dir, group, line, fec, vc, fr, share, tone, help)) in DEFAULT_CATEGORIES.iter().enumerate() {
                let exists: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_categories WHERE system_key = ?1", [key])?;
                if exists > 0 {
                    continue;
                }
                tx.execute(
                    "INSERT INTO fin_categories (id, name, direction, group_name, tone, system_key, sort, report_line, fec_code,
                       voter_contact, fundraising, share_bp, help)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        ids::new_id("fcat"),
                        name,
                        dir,
                        group,
                        tone,
                        key,
                        i as i64,
                        (!line.is_empty()).then_some(*line),
                        (!fec.is_empty()).then_some(*fec),
                        *vc as i64,
                        *fr as i64,
                        (*share > 0).then_some(*share),
                        help
                    ],
                )?;
            }
            let accounts: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_accounts", [])?;
            if accounts == 0 {
                tx.execute(
                    "INSERT INTO fin_accounts (id, name, kind, opening_cents, opening_date, sort) VALUES (?1, 'Campaign checking', 'bank', 0, NULL, 0)",
                    params![ids::new_id("facc")],
                )?;
            }
            Ok(())
        })
        .await?;
    state.settings.set("finance.seeded_v1", &true, None).await?;
    Ok(())
}
