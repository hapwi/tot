mod connection;
mod display;
mod entry;
mod host_session;
mod local_host;
mod onboarding;
#[cfg(unix)]
mod supervisor;

fn main() -> std::process::ExitCode {
    let mut raw = std::env::args_os().skip(1);
    let first = raw.next();
    if first.as_deref() == Some("--upgrade-supervised-host".as_ref()) {
        return exit(local_host::upgrade_supervised(raw.collect()));
    }
    if first.as_deref() == Some(host_session::ARG.as_ref()) {
        let result = match (raw.next(), raw.next()) {
            (Some(directory), None) if entry::stdin_is_launcher_pipe() => {
                host_session::run(directory.into())
            }
            _ => Err("A hosting Tot app must own this session.".into()),
        };
        return exit(result);
    }
    // Runs before any thread starts: the display choice edits this process's environment.
    if let Err(error) = display::select() {
        eprintln!("tot-rune: {error}");
        return std::process::ExitCode::FAILURE;
    }
    #[cfg(target_os = "linux")]
    rune::set_app_id(if cfg!(feature = "bundled-desktop") {
        "tot-desktop"
    } else {
        "tot-rune"
    });
    // Normal quit waits for shutdown. Pipe EOF also reaches the supervisor on a hard exit.
    rune::fast_exit(local_host::shutdown);
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(unix)]
    tot_rune::performance::start();
    exit(entry::run(&args))
}

fn exit(result: Result<(), String>) -> std::process::ExitCode {
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tot-rune: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
