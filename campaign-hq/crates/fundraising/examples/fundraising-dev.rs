//! `HQ_PORT=4312 HQ_DEMO=1 cargo run -p hq-fundraising --example fundraising-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_fundraising::module()]);
}
