//! The Tot host installed on this computer: its receipt, identity and service lifecycle.
//!
//! This reuses the installed host's own lifecycle. If a Tot app already supervises the host, the
//! window asks that supervisor to start it. Otherwise the window supervises the same installed
//! service specs for as long as it runs, and stops them, server first, when it closes. It never
//! installs, migrates, updates or selects a host version.
use crate::supervisor::{self, Supervisor};
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub struct Receipt {
    pub origin: String,
    pub instance_id: String,
    base: PathBuf,
}

pub fn host_base() -> Result<PathBuf, &'static str> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or("HOME is not set.")?;
    Ok(if cfg!(target_os = "macos") {
        home.join("Library/Application Support/tot-host")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home.join(".local/share"))
            .join("tot-host")
    })
}

/// The loopback origin a host receipt may name: `http://127.0.0.1:<port>`.
fn loopback_origin(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

pub fn receipt() -> Result<Option<Receipt>, &'static str> {
    let base = host_base()?;
    let text = match std::fs::read_to_string(base.join("installation.json")) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("The local Tot host receipt could not be read. Its files were preserved.");
        }
    };
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        origin: String,
        #[serde(default)]
        instance_id: String,
    }
    let raw: Raw = serde_json::from_str(&text)
        .map_err(|_| "The local Tot host receipt is invalid. Its files were preserved.")?;
    let origin =
        loopback_origin(&raw.origin).ok_or("The local host receipt has an invalid address.")?;
    if raw.instance_id.is_empty() {
        return Err(
            "The local host receipt has no instance. Open Tot's host setup to finish installing it.",
        );
    }
    Ok(Some(Receipt {
        origin,
        instance_id: raw.instance_id,
        base,
    }))
}

/// The supervisor this process runs, if it supervises the host itself. Closing the window
/// can race the background startup, so stop accepting ownership before quitting the app.
struct Ownership {
    supervisor: Option<Supervisor>,
    exiting: bool,
}
static OWNED: std::sync::Mutex<Ownership> = std::sync::Mutex::new(Ownership {
    supervisor: None,
    exiting: false,
});

fn own(supervisor: Supervisor) -> Result<(), String> {
    let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
    if owned.exiting || owned.supervisor.is_some() {
        // No services have been started by this new supervisor.
        supervisor.close(ORDER);
        return Err("Tot is already hosting or shutting down.".into());
    }
    owned.supervisor = Some(supervisor);
    Ok(())
}

fn stop_owned(exiting: bool) {
    let owned = {
        let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
        owned.exiting |= exiting;
        owned.supervisor.take()
    };
    if let Some(supervisor) = owned {
        supervisor.close(ORDER);
    }
}

/// Rune may end the process without returning from the UI loop.
pub fn shutdown() {
    stop_owned(true);
}

const ORDER: &[&str] = &["tot-local.service", "tot-chat.service"];
const HOST_UNIT: &str = "tot-local.service";
const CHANGED: &str = "This computer’s Tot host no longer matches the saved connection. Its data was preserved. Reopen Tot with --host to select the installed host.";

enum Identity {
    Matches,
    Other,
    Unreachable,
}
fn identity(client: &Client, origin: &str, instance: &str) -> Identity {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct View {
        instance_id: String,
    }
    let response = client
        .get(format!("{origin}/api/machines?identity=1"))
        .header("origin", origin)
        .header("accept", "application/json")
        .send();
    match response {
        Ok(response) if response.status().is_success() => match response.json::<View>() {
            Ok(view) if view.instance_id == instance => Identity::Matches,
            _ => Identity::Other,
        },
        Ok(_) => Identity::Other,
        Err(_) => Identity::Unreachable,
    }
}

/// Reads the existing installation without changing the saved host selection.
pub fn selected_receipt(instance: &str) -> Result<Receipt, String> {
    let receipt = receipt()?
        .ok_or("The Tot host on this computer is no longer installed. Its data was preserved.")?;
    if receipt.instance_id != instance {
        return Err(CHANGED.into());
    }
    Ok(receipt)
}

// Older windows may stop accepting requests before they release the socket. A status
// request never waits for a service to start, so keep this probe short.
fn supervisor_status(directory: &Path) -> Result<(), supervisor::RequestError> {
    supervisor::request_with_timeout(directory, "status", HOST_UNIT, Duration::from_secs(1))
}

/// Waits through a previous window's shutdown without taking over a live supervisor.
fn start_supervised(directory: &Path, grace: Duration) -> Result<bool, String> {
    use supervisor::{ListenError, RequestError};

    let deadline = Instant::now() + grace;
    loop {
        let request = supervisor_status(directory)
            .and_then(|()| supervisor::request(directory, "start", HOST_UNIT));
        match request {
            Ok(()) => return Ok(false),
            Err(RequestError::Refused(error)) => return Err(error),
            Err(RequestError::Unavailable) => {}
            Err(RequestError::NotRunning) => match Supervisor::listen(directory.to_owned()) {
                Ok(supervisor) => {
                    own(supervisor)?;
                    return supervisor::request(directory, "start", HOST_UNIT).map(|()| true)
                        .map_err(|error| {
                            stop_owned(false);
                            match error {
                                RequestError::Refused(error) => error,
                                _ => "Tot’s service supervisor didn’t answer. Try starting the host again.".into(),
                            }
                        });
                }
                Err(ListenError::Owned) => {}
                Err(error) => return Err(error.to_string()),
            },
        }
        if Instant::now() >= deadline {
            return Err(
                "Tot’s service supervisor didn’t become ready. Try starting the host again.".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Starts or reuses the installed host and waits for its exact identity.
pub fn ensure_running(receipt: &Receipt) -> Result<(), String> {
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let directory = receipt.base.join("supervisor");
    let mut owned = if directory.join(format!("{HOST_UNIT}.json")).is_file() {
        start_supervised(&directory, Duration::from_secs(65))?
    } else {
        // A host still on its legacy system service runs without a Tot app.
        return match identity(&client, &receipt.origin, &receipt.instance_id) {
            Identity::Matches => Ok(()),
            Identity::Other => Err(CHANGED.into()),
            Identity::Unreachable => Err("This host still runs as a system service and is stopped. Open Tot’s host setup once to move it under the app. Its data is preserved.".into()),
        };
    };
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        let identity = identity(&client, &receipt.origin, &receipt.instance_id);
        if matches!(identity, Identity::Other) {
            if owned {
                stop_owned(false);
            }
            return Err(CHANGED.into());
        }
        if !owned {
            match supervisor_status(&directory) {
                Ok(()) => {}
                Err(supervisor::RequestError::Refused(error)) => return Err(error),
                Err(_) if Instant::now() < deadline => {
                    // The old app accepted "start" but began quitting before the host was
                    // ready. Wait for the same supervisor handoff rather than loading chat
                    // against a service that's about to disappear.
                    owned = start_supervised(
                        &directory, deadline.saturating_duration_since(Instant::now()),
                    )?;
                    continue;
                }
                Err(_) => break,
            }
        }
        if matches!(identity, Identity::Matches) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if owned {
        stop_owned(false);
    }
    Err("The Tot host on this computer did not start. See tot-local.service.log in its supervisor folder.".into())
}

/// The host program files the packaged app carries: `Tot.app/Contents/Resources/app/host` beside
/// `Contents/MacOS/tot` on a Mac, and `resources/app/host` beside `tot` on Linux (the unpacked
/// folder or the AppImage's `$APPDIR`). Debug builds may point at one with `TOT_RUNE_HOST_BUNDLE`
/// for isolated checks.
pub fn bundled_host() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if cfg!(debug_assertions)
        && let Some(path) = std::env::var_os("TOT_RUNE_HOST_BUNDLE").map(PathBuf::from)
    {
        candidates.push(path);
    }
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.canonicalize().ok())
        .and_then(|exe| exe.parent().map(PathBuf::from))
    {
        candidates.push(if cfg!(target_os = "macos") {
            dir.join("../Resources/app/host")
        } else {
            dir.join("resources/app/host")
        });
    }
    candidates.into_iter().find(|root| is_host_bundle(root))
}
fn is_host_bundle(root: &Path) -> bool {
    root.is_absolute()
        && root.join("bin/node").is_file()
        && root.join("scripts/host-install.ts").is_file()
}

/// Installs or repairs this computer's host from the window's bundled host program files, as
/// the app's Host setup does: the bundled installer runs under a Tot supervisor and reports the
/// installed local address. Its output goes to a private diagnostic file, never the window.
pub fn set_up(bundle: &Path, diagnostic: &Path) -> Result<(), String> {
    set_up_host(bundle, diagnostic, false)
}

fn set_up_host(bundle: &Path, diagnostic: &Path, stable_return: bool) -> Result<(), String> {
    use std::process::{Command, Stdio};
    if !is_host_bundle(bundle) {
        return Err("This copy of Tot has no host program files to set up this computer.".into());
    }
    let directory = host_base()?.join("supervisor");
    if matches!(
        supervisor::request(&directory, "status", "tot-local.service"),
        Err(supervisor::RequestError::NotRunning)
    ) {
        own(Supervisor::listen(directory.clone()).map_err(|error| error.to_string())?)?;
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let mut path = vec![
        home.join(".local/bin"),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
    ];
    if let Some(existing) = std::env::var_os("PATH") {
        path.extend(std::env::split_paths(&existing));
    }
    let log = open_private(diagnostic)?;
    let mut command = Command::new(bundle.join("bin/node"));
    command.arg(bundle.join("scripts/host-install.ts"));
    if stable_return {
        command.arg("--stable-return");
    }
    let output = command.current_dir(bundle)
        .env("TOT_SUPERVISOR", &directory)
        .env(
            "PATH",
            std::env::join_paths(path).map_err(|_| "Invalid PATH.")?,
        )
        .stdin(Stdio::null())
        .stderr(log)
        .output()
        .map_err(|_| "Tot could not start its host setup.")?;
    let result = String::from_utf8_lossy(&output.stdout)
        .lines()
        .last()
        .and_then(|line| serde_json::from_str::<serde_json::Value>(line).ok());
    let reported = result.as_ref().and_then(|result| result["origin"].as_str().and_then(loopback_origin));
    if !output.status.success() || reported.is_none() {
        return Err(format!(
            "Tot could not set up this computer's host. Its existing files were preserved. Details are in {}.",
            diagnostic.display()
        ));
    }
    if let Some(reason) = result.as_ref().and_then(|result| result["deferred"]["reason"].as_str()) {
        return Err(reason.into());
    }
    match receipt()? {
        Some(receipt) if Some(&receipt.origin) == reported.as_ref() => Ok(()),
        _ => Err(
            "The host setup finished without a matching install record. Its files were preserved."
                .into(),
        ),
    }
}
/// Only an exact on-host coordinated update may activate a different bundled release.
pub fn install_update(bundle: &Path, version: &str, instance: &str, stable_return: bool) -> Result<(), String> {
    let current = receipt()?.ok_or("The local host installation was removed.")?;
    if current.instance_id != instance { return Err("The local host identity changed.".into()); }
    let metadata: serde_json::Value = std::fs::read(bundle.join("tot-host-release.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("Missing host release metadata.")?;
    if metadata["version"] != version { return Err("The bundled host version does not match the requested update.".into()); }
    set_up_host(bundle, &current.base.join("supervisor/host-update.log"), stable_return)?;
    let installed: serde_json::Value = std::fs::read(current.base.join("installation.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("Could not verify the updated host receipt.")?;
    if installed["version"] != version || installed["instanceId"] != instance
        || installed["origin"] != current.origin || installed["sourceCommit"] != metadata["sourceCommit"]
    {
        return Err("The host restarted without the requested version and identity.".into());
    }
    Ok(())
}
fn open_private(path: &Path) -> Result<std::fs::File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(dir) = path.parent() {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
            .create(dir)
            .map_err(|_| "Could not create Tot's settings folder.")?;
    }
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|_| "Could not write Tot's host setup diagnostic.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_host_startup_recovers_after_previous_supervisor_stops_answering() {
        use std::io::{BufRead, BufReader};
        use std::os::unix::net::UnixListener;
        let tmp = if cfg!(target_os = "macos") { PathBuf::from("/tmp") } else { std::env::temp_dir() };
        let dir = tmp.join(format!(
            "tot-reopen-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(
            dir.join("tot-local.service.json"),
            serde_json::json!({
                "args": ["/bin/sleep", "30"],
                "cwd": "/",
                "environment": {},
                "restart": "no",
                "restartSec": 0
            })
            .to_string(),
        )
        .unwrap();
        let socket = dir.join("supervisor.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let closing = std::thread::spawn(move || {
            let (peer, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&peer).read_line(&mut line).unwrap();
            assert!(line.contains("status"));
            // Model an older window with a socket still bound during shutdown.
            std::thread::sleep(Duration::from_millis(1050));
            std::fs::remove_file(socket).unwrap();
        });
        let started = start_supervised(&dir, Duration::from_secs(4));
        closing.join().unwrap();
        let active = dir.join("tot-local.service.pid").is_file();
        stop_owned(false);
        assert!(started.unwrap(), "the new window should take ownership");
        assert!(active);
        assert!(!dir.join("tot-local.service.pid").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn accepts_only_loopback_receipt_origins() {
        assert_eq!(
            loopback_origin("http://127.0.0.1:4317").as_deref(),
            Some("http://127.0.0.1:4317")
        );
        assert!(loopback_origin("http://127.0.0.1").is_none());
        assert!(loopback_origin("http://localhost:4317").is_none());
        assert!(loopback_origin("https://127.0.0.1:4317").is_none());
        assert!(loopback_origin("http://127.0.0.1:4317/api").is_none());
        assert!(loopback_origin("http://user@127.0.0.1:4317").is_none());
    }
}
