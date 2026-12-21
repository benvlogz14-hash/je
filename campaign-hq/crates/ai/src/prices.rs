//! What Claude costs, kept in one place.
//!
//! Where the prices come from: the model table in Anthropic's own Claude API reference (the `claude-api` skill's
//! "Current models" table, cached 2026-11-03, and its `shared/models.md`), in US dollars per million tokens:
//!
//! | Model               | Input | Output | Cache read | Notes                                              |
//! | ------------------- | ----- | ------ | ---------- | -------------------------------------------------- |
//! | claude-haiku-5-5    | 0.10  | 0.50   | 0.01 [1]   | 0.50 / 2.50 when the prompt is over 100K tokens    |
//! | claude-sonnet-5-5   | 2.00  | 10.00  | 0.10       |                                                    |
//! | claude-opus-5-5     | 4.00  | 20.00  | 0.20       |                                                    |
//!
//! Writing to the prompt cache (5-minute cache) is charged at 1.25 times the input price, the standard multiplier [1].
//!
//! [1] UNSURE: the reference does not print Haiku 5.5's cache-read price or these models' cache-write price. Haiku's
//! cache read uses the usual 0.1x of input and cache writes the usual 1.25x. Check
//! <https://platform.claude.com/docs/en/about-claude/pricing> before relying on the exact cents; the budget stop only
//! needs them to be close.
//!
//! A model name the table does not know (the names are editable in case Anthropic renames them) is charged at the
//! Opus prices, the highest here, so the budget errs on the safe side.

/// Prices in millionths of a dollar per million tokens (so $0.10 is 100_000).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Price {
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
}

const fn p(input: i64, output: i64, cache_read: i64) -> Price {
    Price { input, output, cache_read, cache_write: input * 5 / 4 }
}

/// `(model, price)`. The first entry whose name the model starts with wins.
pub const TABLE: &[(&str, Price)] = &[
    ("claude-haiku-5-5", p(100_000, 500_000, 10_000)),
    ("claude-sonnet-5-5", p(2_000_000, 10_000_000, 100_000)),
    ("claude-opus-5-5", p(4_000_000, 20_000_000, 200_000)),
];

/// Haiku 5.5's price when the prompt is over 100K tokens.
const HAIKU_LONG: Price = p(500_000, 2_500_000, 50_000);
const LONG_PROMPT_TOKENS: i64 = 100_000;

/// The price used for a model the table does not know.
pub const UNKNOWN: Price = p(4_000_000, 20_000_000, 200_000);

pub fn price_for(model: &str, prompt_tokens: i64) -> (Price, bool) {
    let m = model.trim().to_ascii_lowercase();
    if m.starts_with("claude-haiku-5-5") && prompt_tokens > LONG_PROMPT_TOKENS {
        return (HAIKU_LONG, true);
    }
    for (name, price) in TABLE {
        if m.starts_with(name) {
            return (*price, true);
        }
    }
    (UNKNOWN, false)
}

/// Token counts as the API reports them in `usage`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tokens {
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
}

/// The cost in millionths of a dollar, rounded up so a run of tiny calls is never free.
pub fn cost_micros(model: &str, t: Tokens) -> i64 {
    let prompt = t.input + t.cache_read + t.cache_write;
    let (pr, _) = price_for(model, prompt);
    let total: i128 = t.input as i128 * pr.input as i128
        + t.output as i128 * pr.output as i128
        + t.cache_read as i128 * pr.cache_read as i128
        + t.cache_write as i128 * pr.cache_write as i128;
    ((total + 999_999) / 1_000_000) as i64
}

/// For the Claude card: the table as plain data.
pub fn as_json() -> serde_json::Value {
    serde_json::Value::Array(
        TABLE
            .iter()
            .map(|(name, pr)| {
                serde_json::json!({
                    "model": name,
                    "input_per_million_cents": pr.input / 10_000,
                    "output_per_million_cents": pr.output / 10_000,
                    "input_per_million_micros": pr.input,
                    "output_per_million_micros": pr.output,
                    "cache_read_per_million_micros": pr.cache_read,
                    "cache_write_per_million_micros": pr.cache_write,
                })
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haiku_costs() {
        // 1M input + 1M output on Haiku 5.5 is $0.10 + $0.50.
        let c = cost_micros("claude-haiku-5-5", Tokens { input: 1_000_000, output: 1_000_000, ..Default::default() });
        // Over 100K prompt tokens, so the long-prompt price applies: $0.50 + $2.50.
        assert_eq!(c, 3_000_000);
        let c = cost_micros("claude-haiku-5-5", Tokens { input: 10_000, output: 1_000, ..Default::default() });
        // 10K * 0.10/1M = $0.001 = 1000 micros; 1K * 0.50/1M = 500 micros.
        assert_eq!(c, 1_500);
    }

    #[test]
    fn cache_is_cheaper() {
        let fresh = cost_micros("claude-sonnet-5-5", Tokens { input: 50_000, output: 200, ..Default::default() });
        let cached = cost_micros("claude-sonnet-5-5", Tokens { input: 200, cache_read: 49_800, output: 200, ..Default::default() });
        assert!(cached * 5 < fresh, "{cached} vs {fresh}");
        let write = cost_micros("claude-sonnet-5-5", Tokens { cache_write: 1_000_000, ..Default::default() });
        assert_eq!(write, 2_500_000);
    }

    #[test]
    fn unknown_model_uses_highest_price_and_rounds_up() {
        let (pr, known) = price_for("claude-something-new", 10);
        assert!(!known);
        assert_eq!(pr, UNKNOWN);
        assert_eq!(cost_micros("claude-haiku-5-5", Tokens { input: 1, ..Default::default() }), 1);
        assert_eq!(cost_micros("claude-haiku-5-5", Tokens::default()), 0);
    }
}
