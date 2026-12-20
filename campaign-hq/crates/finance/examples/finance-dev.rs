//! `HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_finance::module()]);
}
