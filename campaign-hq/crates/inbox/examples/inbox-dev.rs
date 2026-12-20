//! `HQ_PORT=4315 HQ_DEMO=1 cargo run -p hq-inbox --example inbox-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_inbox::module()]);
}
