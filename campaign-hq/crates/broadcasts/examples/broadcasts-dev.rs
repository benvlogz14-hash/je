//! `HQ_PORT=4317 HQ_DEMO=1 cargo run -p hq-broadcasts --example broadcasts-dev` serves the kernel, this module and the
//! neighbours its pages use (channels for the simulator, inbox for tags and people, flows to pick from, growth tools).

fn main() {
    hq_devkit::serve(vec![
        hq_channels::module(),
        hq_inbox::module(),
        hq_flows::module(),
        hq_broadcasts::module(),
        hq_growth::module(),
        hq_home::module(), // the shell asks for its bell on every page, as in the full app
    ]);
}
