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

pub struct Running {
    origin: String,
}
impl Running {
    pub fn origin(&self) -> &str {
        &self.origin
    }
    /// Stops services this window supervised. A host supervised elsewhere keeps running.
    pub fn finish(self) {
        release_owned();
    }
}

/// The supervisor this process runs, if it supervises the host itself. Rune ends the process
/// without returning from `run` when the window quits, so `release_owned` is registered as its
/// last step (`rune::fast_exit`) as well as called after `run` returns.
static OWNED: std::sync::Mutex<Option<Supervisor>> = std::sync::Mutex::new(None);
fn own(supervisor: Supervisor) {
    let previous = OWNED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace(supervisor);
    if let Some(previous) = previous {
        previous.close(ORDER);
    }
}
/// Stops what this process supervised, server first, as the app does when it quits.
pub fn release_owned() {
    let owned = OWNED.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(supervisor) = owned {
        supervisor.close(ORDER);
    }
}
const ORDER: &[&str] = &["tot-local.service", "tot-chat.service"];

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

/// Starts or reuses the installed host and confirms it is the pinned instance.
pub fn ensure_running(instance: &str) -> Result<Running, String> {
    const CHANGED: &str = "This computer's Tot host was replaced by a different one. Its services and data were preserved. Choose this computer again to use the current host.";
    let receipt = receipt()?
        .ok_or("The Tot host on this computer is no longer installed. Its data was preserved.")?;
    if receipt.instance_id != instance {
        return Err(CHANGED.into());
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    // A host already supervised by a Tot app keeps that owner. Without one, this window supervises
    // the installed spec, which also stops a host a closed or crashed window left behind, exactly as
    // the app does when it starts.
    let directory = receipt.base.join("supervisor");
    let owned = match supervisor::request(&directory, "start", "tot-local.service") {
        Ok(()) => false,
        Err(supervisor::RequestError::Refused(error)) => return Err(error),
        Err(supervisor::RequestError::NotRunning) => {
            if !directory.join("tot-local.service.json").is_file() {
                // A host still on its legacy system service runs without a Tot app.
                return match identity(&client, &receipt.origin, instance) {
                    Identity::Matches => Ok(Running { origin: receipt.origin }),
                    Identity::Other => Err(CHANGED.into()),
                    Identity::Unreachable => Err("This host still runs as a system service and is stopped. Open Tot's host setup once to move it under the app; its data is preserved.".into()),
                };
            }
            let supervisor = Supervisor::listen(directory)?;
            let started = supervisor.start("tot-local.service");
            own(supervisor);
            if let Err(error) = started {
                release_owned();
                return Err(error);
            }
            true
        }
    };
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        match identity(&client, &receipt.origin, instance) {
            Identity::Matches => {
                return Ok(Running {
                    origin: receipt.origin,
                });
            }
            Identity::Other => {
                if owned {
                    release_owned();
                }
                return Err(CHANGED.into());
            }
            Identity::Unreachable if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(250))
            }
            Identity::Unreachable => {
                if owned {
                    release_owned();
                }
                return Err("The Tot host on this computer did not start. See tot-local.service.log in its supervisor folder.".into());
            }
        }
    }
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
    use std::process::{Command, Stdio};
    if !is_host_bundle(bundle) {
        return Err("This copy of Tot has no host program files to set up this computer.".into());
    }
    let directory = host_base()?.join("supervisor");
    if matches!(
        supervisor::request(&directory, "status", "tot-local.service"),
        Err(supervisor::RequestError::NotRunning)
    ) {
        own(Supervisor::listen(directory.clone())?);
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
    let output = Command::new(bundle.join("bin/node"))
        .arg(bundle.join("scripts/host-install.ts"))
        .current_dir(bundle)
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
pub fn install_update(bundle: &Path, version: &str, instance: &str) -> Result<(), String> {
    let current = receipt()?.ok_or("The local host installation was removed.")?;
    if current.instance_id != instance { return Err("The local host identity changed.".into()); }
    let metadata: serde_json::Value = std::fs::read(bundle.join("tot-host-release.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("Missing host release metadata.")?;
    if metadata["version"] != version { return Err("The bundled host version does not match the requested update.".into()); }
    set_up(bundle, &current.base.join("supervisor/host-update.log"))?;
    let installed: serde_json::Value = std::fs::read(current.base.join("installation.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("Could not verify the updated host receipt.")?;
    if installed["version"] != version || installed["instanceId"] != instance || installed["origin"] != current.origin {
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
