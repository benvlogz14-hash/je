//! `HQ_PORT=4320 HQ_DEMO=1 cargo run -p hq-ai --example ai-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_ai::module()]);
}
