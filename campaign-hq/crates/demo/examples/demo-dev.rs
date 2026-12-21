//! Every module with the sample campaign, for trying the app and for the end-to-end checks:
//!
//! ```text
//! HQ_PORT=4322 HQ_DEMO=1 cargo run -p hq-demo --example demo-dev
//! ```
//!
//! With `HQ_DEMO=1` the dev kit fills the app with sample data and prints sign-in links in the log
//! (`/dev/login?as=owner` and a one-time link for each sample person).

fn main() {
    if std::env::var("HQ_DEMO").is_err() {
        // This example exists to show the sample campaign, so it is on unless switched off with HQ_DEMO=0.
        std::env::set_var("HQ_DEMO", "1");
    }
    hq_devkit::serve(hq_server::modules());
}
