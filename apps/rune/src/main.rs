mod connection;
mod display;
mod entry;
mod local_host;
#[cfg(unix)]
mod supervisor;

fn main() -> std::process::ExitCode {
    // Runs before any thread starts: the display choice edits this process's environment.
    if let Err(error) = display::select() {
        eprintln!("tot-rune: {error}");
        return std::process::ExitCode::FAILURE;
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    match entry::run(&args) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tot-rune: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
