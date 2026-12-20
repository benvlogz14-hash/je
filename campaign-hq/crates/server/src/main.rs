//! `campaign-hq`: the Campaign HQ server.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let opts = match hq_server::parse_args(&args, |k| std::env::var(k).ok()) {
        Ok(o) => o,
        Err(msg) => {
            let help = args.iter().any(|a| a == "--help" || a == "-h");
            if help {
                println!("{msg}");
                return;
            }
            eprintln!("{msg}");
            std::process::exit(2);
        }
    };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=info,hyper=warn".into()),
        )
        .try_init();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("could not start the async runtime");
    if let Err(e) = rt.block_on(hq_server::run(opts)) {
        tracing::error!("Campaign HQ stopped: {}", e.reason());
        eprintln!("Campaign HQ stopped: {}", e.reason());
        std::process::exit(1);
    }
}
