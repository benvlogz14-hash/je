//! `HQ_PORT=4318 HQ_DEMO=1 cargo run -p hq-growth --example growth-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_channels::module(), hq_growth::module()]);
}
