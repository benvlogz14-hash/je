//! `HQ_PORT=4317 HQ_DEMO=1 cargo run -p hq-broadcasts --example broadcasts-dev` serves the kernel, this module, the
//! Channels module (so broadcasts and sequences really send, through the built-in phone simulator) and web/.
//! The sample people and messages come from `hq-demo` (HQ_DEMO=1).

fn main() {
    hq_devkit::serve(vec![hq_channels::module(), hq_broadcasts::module()]);
}
