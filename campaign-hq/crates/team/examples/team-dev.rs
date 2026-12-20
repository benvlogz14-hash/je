//! `HQ_PORT=4310 HQ_DEMO=1 cargo run -p hq-team --example team-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_team::module()]);
}
