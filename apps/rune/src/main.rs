mod connection;
mod display;
mod entry;
mod local_host;
mod onboarding;
#[cfg(unix)]
mod supervisor;

fn main() -> std::process::ExitCode {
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
    // Rune ends the process when its window quits, so services this window supervises stop here.
    rune::fast_exit(local_host::shutdown);
    let args: Vec<String> = std::env::args().skip(1).collect();
    match entry::run(&args) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tot-rune: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
