//! `HQ_PORT=4316 HQ_DEMO=1 cargo run -p hq-flows --example flows-dev` serves the kernel, this module and web/.
//!
//! The Channels module is mounted too (as a dev dependency) so the phone simulator is a real Sender: flows can be
//! tested by commenting and messaging as the made-up sample supporters.

fn main() {
    // Home is mounted too: the shell asks for its bell on every page, as in the full app.
    hq_devkit::serve(vec![hq_channels::module(), hq_flows::module(), hq_home::module()]);
}
