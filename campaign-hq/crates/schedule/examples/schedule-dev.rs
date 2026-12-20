//! `HQ_PORT=4319 HQ_DEMO=1 cargo run -p hq-schedule --example schedule-dev` serves the kernel, this module and web/.

fn main() {
    hq_devkit::serve(vec![hq_schedule::module()]);
}
