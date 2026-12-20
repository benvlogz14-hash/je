//! `HQ_PORT=4311 HQ_DEMO=1 cargo run -p hq-actblue --example actblue-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_actblue::module()]);
}
