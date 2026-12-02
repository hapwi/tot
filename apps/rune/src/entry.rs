//! Command-line entry for the standalone Tot desktop window.
use crate::connection::{self, Saved};
use std::io::{BufRead, IsTerminal, Read};

#[derive(Debug, PartialEq)]
pub enum Command {
    /// Open the saved connection, or this computer's installed host when nothing is saved.
    Open,
    /// Read a pairing link from stdin, pair this device and open it.
    Pair,
    /// Select the host installed on this computer and open it.
    UseHost,
    /// Remove this window's saved connection. Host data and paired devices on the host are unchanged.
    Forget,
    /// The legacy launcher protocol: one connection record on a private stdin pipe.
    ConnectionStdin,
    Help,
}

pub const USAGE: &str = "Usage: tot-rune [--host | --pair | --forget | --connection-stdin | --help]

  (no option)          Open the saved connection, or the Tot host installed on this computer.
  --host               Use the Tot host installed on this computer.
  --pair               Pair with another computer's Tot host. Paste its pairing link on stdin;
                       links never go on the command line.
  --forget             Forget this window's saved connection. The host keeps its devices and data.
  --connection-stdin   Read one connection record from a launcher's private stdin pipe.";

pub fn parse(args: &[String]) -> Result<Command, String> {
    let filtered: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .filter(|arg| !(cfg!(target_os = "macos") && arg.starts_with("-psn_")))
        .collect();
    match filtered.as_slice() {
        [] => Ok(Command::Open),
        [one] => match *one {
            "--host" => Ok(Command::UseHost),
            "--pair" => Ok(Command::Pair),
            "--forget" => Ok(Command::Forget),
            "--connection-stdin" => Ok(Command::ConnectionStdin),
            "--help" | "-h" => Ok(Command::Help),
            other if other.contains("tot-pair=") => Err(
                "Pairing links never go on the command line. Run tot-rune --pair and paste it."
                    .into(),
            ),
            _ => Err(USAGE.into()),
        },
        _ => Err(USAGE.into()),
    }
}

/// Launchers written before the standalone entry pass their record on a pipe without an option.
#[cfg(unix)]
fn stdin_is_launcher_pipe() -> bool {
    use std::os::fd::AsFd;
    use std::os::unix::fs::FileTypeExt;
    std::io::stdin()
        .as_fd()
        .try_clone_to_owned()
        .map(std::fs::File::from)
        .and_then(|file| file.metadata())
        .is_ok_and(|meta| meta.file_type().is_fifo() || meta.file_type().is_socket())
}
#[cfg(not(unix))]
fn stdin_is_launcher_pipe() -> bool {
    false
}

fn read_pairing_link() -> Result<String, String> {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        eprintln!("Paste the pairing link from your Tot host, then press Enter:");
    }
    let mut line = String::new();
    stdin
        .lock()
        .take(8193)
        .read_line(&mut line)
        .map_err(|_| "Could not read the pairing link.")?;
    Ok(line.trim().to_owned())
}

pub fn run(args: &[String]) -> Result<(), String> {
    // Rune parses capture and replay flags itself. Use the supplied fixture connection
    // so offscreen previews never start the user's installed host.
    if rune::is_headless() {
        return tot_rune::run_from_reader(std::io::stdin().lock());
    }
    let mut command = parse(args)?;
    if command == Command::Open && stdin_is_launcher_pipe() {
        command = Command::ConnectionStdin;
    }
    match command {
        Command::Help => {
            println!("{USAGE}");
            Ok(())
        }
        Command::ConnectionStdin => {
            crate::display::require_window()?;
            tot_rune::run_from_reader(std::io::stdin().lock())
        }
        Command::Forget => {
            connection::forget()?;
            eprintln!("This window's saved connection was removed. Revoke the device on its host to end its access.");
            Ok(())
        }
        Command::Pair => {
            let link = read_pairing_link()?;
            let saved = connection::pair(&link)?;
            connection::save(&saved)?;
            open(saved)
        }
        Command::UseHost => {
            let saved = connection::select_local_host()?;
            open(saved)
        }
        Command::Open => match connection::load()? {
            Some(saved) => open(saved),
            None => match connection::select_local_host() {
                Ok(saved) => open(saved),
                Err(connection::NO_LOCAL_HOST) => Err(
                    "No Tot host is set up on this computer. Install Tot's host, or run tot-rune --pair with a link from another computer's host."
                        .into(),
                ),
                Err(error) => Err(error.into()),
            },
        },
    }
}

fn open(saved: Saved) -> Result<(), String> {
    crate::display::require_window()?;
    let mut session = connection::start(saved)?;
    let record = session.record.to_string();
    let result = tot_rune::run_from_reader(record.as_bytes());
    session.finish();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| (*v).to_owned()).collect()
    }

    #[test]
    fn parses_supported_entries() {
        assert_eq!(parse(&[]).unwrap(), Command::Open);
        assert_eq!(parse(&args(&["--host"])).unwrap(), Command::UseHost);
        assert_eq!(parse(&args(&["--pair"])).unwrap(), Command::Pair);
        assert_eq!(parse(&args(&["--forget"])).unwrap(), Command::Forget);
        assert_eq!(
            parse(&args(&["--connection-stdin"])).unwrap(),
            Command::ConnectionStdin
        );
        assert!(parse(&args(&["--host", "--pair"])).is_err());
        assert!(parse(&args(&["--bogus"])).is_err());
    }

    #[test]
    fn refuses_pairing_links_in_arguments() {
        let error = parse(&args(&["https://h.ts.net/#tot-pair=%7B%7D"])).unwrap_err();
        assert!(error.contains("never go on the command line"));
    }
}
