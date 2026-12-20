//! `HQ_PORT=4314 HQ_DEMO=1 cargo run -p hq-channels --example channels-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_channels::module()]);
}
