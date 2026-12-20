//! `HQ_PORT=4317 HQ_DEMO=1 cargo run -p hq-broadcasts --example broadcasts-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_broadcasts::module()]);
}
