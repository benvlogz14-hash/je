//! `HQ_PORT=4321 HQ_DEMO=1 cargo run -p hq-home --example home-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_home::module()]);
}
