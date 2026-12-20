//! `HQ_PORT=4316 HQ_DEMO=1 cargo run -p hq-flows --example flows-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_flows::module()]);
}
