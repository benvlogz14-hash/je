//! `campaign-hq`: the Campaign HQ server.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut opts = match hq_server::parse_args(&args, |k| std::env::var(k).ok()) {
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
    let filter = || {
        tracing_subscriber::EnvFilter::try_from_default_env()
            .unwrap_or_else(|_| "info,tower_http=info,hyper=warn".into())
    };
    if opts.launch {
        // Double-click mode: a short message in the window, the log in a file in the data folder.
        let asked = (opts.port != 0).then_some(opts.port);
        match hq_server::launch::prepare(&opts.data, asked) {
            Ok(hq_server::launch::Prepared::AlreadyRunning) => {
                std::thread::sleep(std::time::Duration::from_secs(4));
                return;
            }
            Ok(hq_server::launch::Prepared::Start { port }) => opts.port = port,
            Err(msg) => stop(&msg, true),
        }
        let log = opts.data.join("campaign-hq.log");
        if std::fs::metadata(&log).map(|m| m.len() > 5_000_000).unwrap_or(false) {
            let _ = std::fs::rename(&log, opts.data.join("campaign-hq.old.log"));
        }
        match std::fs::OpenOptions::new().create(true).append(true).open(&log) {
            Ok(file) => {
                let _ = tracing_subscriber::fmt()
                    .with_env_filter(filter())
                    .with_ansi(false)
                    .with_writer(std::sync::Mutex::new(file))
                    .try_init();
            }
            Err(_) => {
                let _ = tracing_subscriber::fmt()
                    .with_env_filter(tracing_subscriber::EnvFilter::new("error"))
                    .try_init();
            }
        }
    } else {
        let _ = tracing_subscriber::fmt().with_env_filter(filter()).try_init();
    }
    let launch = opts.launch;
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("could not start the async runtime");
    if let Err(e) = rt.block_on(hq_server::run(opts)) {
        tracing::error!("Campaign HQ stopped: {}", e.reason());
        stop(&format!("Campaign HQ stopped: {}", e.reason()), launch);
    }
}

/// Says why it stopped. In double-click mode the window stays open until Enter, so the message can be read.
fn stop(msg: &str, launch: bool) -> ! {
    eprintln!();
    eprintln!("  {msg}");
    if launch {
        eprintln!();
        eprintln!("  Press Enter to close this window.");
        let mut line = String::new();
        let _ = std::io::stdin().read_line(&mut line);
    }
    std::process::exit(1);
}
