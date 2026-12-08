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
    /// Print the packaged Tot desktop version and exit.
    Version,
    Help,
}

pub const USAGE: &str =
    "Usage: tot-rune [--host | --pair | --forget | --connection-stdin | --version | --help]

  (no option)          Open the saved connection, or the Tot host installed on this computer.
  --host               Use the Tot host installed on this computer.
  --pair               Pair with another computer's Tot host. Paste its pairing link on stdin;
                       links never go on the command line.
  --forget             Forget this window's saved connection. The host keeps its devices and data.
  --connection-stdin   Read one connection record from a launcher's private stdin pipe.
  --version            Print this Tot desktop client's version and exit.";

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
            "--version" | "-V" => Ok(Command::Version),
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
pub(crate) fn stdin_is_launcher_pipe() -> bool {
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
pub(crate) fn stdin_is_launcher_pipe() -> bool {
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
    // Tot's own --help and --version answer before Rune's argument parser, which has its own --help.
    match parse(args) {
        Ok(Command::Help) => {
            println!("{USAGE}");
            return Ok(());
        }
        Ok(Command::Version) => {
            println!("tot-rune {}", tot_rune::APP_VERSION);
            return Ok(());
        }
        _ => {}
    }
    // Rune parses capture and replay flags itself. Use the supplied fixture connection
    // so offscreen previews never start the user's installed host.
    if rune::is_headless() {
        return tot_rune::run_from_reader(std::io::stdin().lock());
    }
    let mut command = parse(args)?;
    wait_for_relaunched_from();
    if command == Command::Open && stdin_is_launcher_pipe() {
        command = Command::ConnectionStdin;
    }
    match command {
        Command::Version => {
            println!("tot-rune {}", tot_rune::APP_VERSION);
            Ok(())
        }
        Command::Help => {
            println!("{USAGE}");
            Ok(())
        }
        Command::ConnectionStdin => {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            let _dev_window = dev_window_lock()?;
            crate::display::require_window()?;
            tot_rune::run_from_reader(std::io::stdin().lock())
        }
        Command::Forget => {
            connection::forget()?;
            eprintln!(
                "This window's saved connection was removed. Revoke the device on its host to end its access."
            );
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
        Command::Open => {
            crate::display::require_window()?;
            let reason = match startup() {
                Ok(()) => return Ok(()),
                Err(reason) => reason,
            };
            // Keep the cause for a terminal launch; it never contains credentials.
            if let Some(reason) = &reason {
                eprintln!("tot-rune: {reason}");
            }
            crate::onboarding::run(reason)
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn dev_window_lock() -> Result<Option<std::fs::File>, String> {
    use std::{fs::{OpenOptions, TryLockError}, os::unix::fs::{DirBuilderExt, OpenOptionsExt}};
    if tot_rune::development_directory().is_none() { return Ok(None); }
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from)
        .ok_or("HOME is not set for Tot Dev.")?;
    #[cfg(target_os = "macos")]
    let directory = home.join("Library/Caches/dev.tot");
    #[cfg(target_os = "linux")]
    let directory = std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".cache")).join("dev.tot");
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&directory)
        .map_err(|error| format!("Could not prepare Tot Dev's window lock: {error}"))?;
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600)
        .open(directory.join("window.lock"))
        .map_err(|error| format!("Could not open Tot Dev's window lock: {error}"))?;
    match lock.try_lock() {
        Ok(()) => Ok(Some(lock)),
        Err(TryLockError::WouldBlock) => Err("Tot Dev is already open. Close its window before opening another build.".into()),
        Err(TryLockError::Error(error)) => Err(format!("Could not lock Tot Dev's window: {error}")),
    }
}

/// After a relaunch (the setup window's, or an update's), the previous process is still ending:
/// its exit stops the services it supervised. Wait for it before reaching for the host, as Rune
/// itself waits only once its event loop starts. Bounded by the supervisor's stop grace.
fn wait_for_relaunched_from() {
    let Some(pid) = std::env::var("RUNE_RELAUNCH_AFTER")
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|pid| *pid != std::process::id() && *pid > 1)
    else {
        return;
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(40);
    while crate::supervisor::process_command(pid).is_some() && std::time::Instant::now() < deadline
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// Opens the workspace for a normal launch. `Err(None)` means first launch: nothing is chosen
/// and this computer has no host. `Err(Some(reason))` is why the saved choice can't open.
fn startup() -> Result<(), Option<String>> {
    let saved = match connection::load() {
        Ok(Some(saved)) => saved,
        Ok(None) => match connection::select_local_host() {
            Ok(saved) => saved,
            Err(connection::NO_LOCAL_HOST) => return Err(None),
            Err(error) => return Err(Some(error.into())),
        },
        Err(error) => return Err(Some(error)),
    };
    open(saved).map_err(Some)
}

fn open(saved: Saved) -> Result<(), String> {
    crate::display::require_window()?;
    match saved {
        Saved::Host { instance_id } => {
            let receipt = crate::local_host::selected_receipt(&instance_id)?;
            if crate::local_host::requires_setup() {
                return Err("This host still uses the old system service. Use Set up this computer to move it under Tot without changing its data or connections.".into());
            }
            #[cfg(target_os = "linux")]
            {
                use sha2::{Digest, Sha256};
                let mut key = Sha256::new();
                key.update(connection::config_dir()?.as_os_str().as_encoded_bytes());
                key.update(b"\0");
                key.update(instance_id.as_bytes());
                let digest = key.finalize();
                let profile = u64::from_be_bytes(digest[..8].try_into().unwrap());
                let id = format!("com.hapwi.tot.host.p{profile:016x}");
                if !rune::single_instance(&id) {
                    return Ok(());
                }
            }
            let record = connection::local_record(&receipt).to_string();
            let quit_instance = instance_id.clone();
            // The workspace window owns the startup and retry state. It only connects after
            // the installed host proves its identity, then opens chat without a relaunch.
            let result = tot_rune::run_desktop_starting_host(record.as_bytes(), move || {
                let current = crate::local_host::selected_receipt(&instance_id)?;
                if current.origin != receipt.origin {
                    return Err("The local Tot host address changed. Reopen Tot to connect.".into());
                }
                let owns_host = crate::local_host::ensure_running(&current)?;
                if owns_host && let Some(bundle) = crate::local_host::bundled_host() {
                    let expected = instance_id.clone();
                    tot_rune::start_host_update_controller(
                        current.origin, instance_id.clone(), bundle,
                        move |bundle, version, stable_return, relaunch| {
                            crate::local_host::install_update(bundle, version, &expected, stable_return, relaunch)
                        },
                    );
                }
                Ok(())
            }, move || crate::local_host::quit_when_idle(&quit_instance));
            crate::local_host::shutdown();
            result
        }
        saved @ Saved::Paired { .. } => {
            let record = connection::paired_record(saved)?.to_string();
            tot_rune::run_desktop(record.as_bytes(), false)
        }
    }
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
        assert_eq!(parse(&args(&["--version"])).unwrap(), Command::Version);
        assert_eq!(parse(&args(&["-V"])).unwrap(), Command::Version);
        assert!(parse(&args(&["--host", "--pair"])).is_err());
        assert!(parse(&args(&["--bogus"])).is_err());
    }

    #[test]
    fn refuses_pairing_links_in_arguments() {
        let error = parse(&args(&["https://h.ts.net/#tot-pair=%7B%7D"])).unwrap_err();
        assert!(error.contains("never go on the command line"));
    }
}
