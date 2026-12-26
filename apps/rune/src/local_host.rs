//! The Tot host installed on this computer: its receipt, identity and service lifecycle.
//!
use crate::host_session::{HostSession, Operation, RelaunchTarget};
use crate::supervisor;
#[path = "native_host.rs"]
mod native_host;
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tot_rune::HostUpdateInstallError;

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

enum Ownership {
    Unclaimed,
    Hosting(HostSession),
    Exiting,
}
static OWNED: std::sync::Mutex<Ownership> = std::sync::Mutex::new(Ownership::Unclaimed);

fn stop_owned(exiting: bool) {
    let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
    if exiting || !matches!(*owned, Ownership::Exiting) {
        *owned = if exiting {
            Ownership::Exiting
        } else {
            Ownership::Unclaimed
        };
    }
}

/// Rune may end the process without returning from the UI loop.
pub fn shutdown() {
    stop_owned(true);
}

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

pub fn requires_setup() -> bool {
    host_base().is_ok_and(|base| !base.join("supervisor/tot-local.service.json").is_file())
}

// Older windows may stop accepting requests before they release the socket. A status
// request never waits for a service to start, so keep this probe short.
fn supervisor_status(directory: &Path) -> Result<(), supervisor::RequestError> {
    let query = |action| {
        supervisor::request_with_timeout(directory, action, HOST_UNIT, Duration::from_secs(1))
    };
    match query(supervisor::OWNER_STATUS) {
        Err(supervisor::RequestError::Refused(error)) if error == supervisor::UNKNOWN_ACTION => {
            query("status")
        }
        result => result,
    }
}

struct StartupPoll {
    delay: Duration,
    steady: Duration,
    burst_left: Duration,
}

impl StartupPoll {
    fn new(initial_ms: u64, steady_ms: u64) -> Self {
        let steady = Duration::from_millis(steady_ms);
        Self { delay: Duration::from_millis(initial_ms), steady, burst_left: steady }
    }

    fn next(&mut self, remaining: Duration) -> Duration {
        if self.burst_left.is_zero() { return self.steady.min(remaining); }
        // Add a few early checks without moving the first regular polling boundary.
        let delay = self.delay.min(self.burst_left).min(remaining);
        self.burst_left -= delay;
        self.delay *= 2;
        delay
    }
}

/// Waits through a previous window's shutdown without taking over a live supervisor.
fn start_supervised(directory: &Path, instance: &str, grace: Duration) -> Result<bool, String> {
    use supervisor::{ListenError, RequestError};

    let deadline = Instant::now() + grace;
    let mut poll = StartupPoll::new(15, 150);
    loop {
        {
            let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(*owned, Ownership::Unclaimed)
                && let Some(session) = HostSession::adopt(directory, instance)
            {
                *owned = Ownership::Hosting(session);
                return Ok(true);
            }
        }
        match supervisor_status(directory) {
            Ok(()) => {
                return Ok(matches!(
                    *OWNED.lock().unwrap_or_else(|e| e.into_inner()),
                    Ownership::Hosting(_)
                ));
            }
            Err(RequestError::Refused(error)) => return Err(error),
            Err(RequestError::Unavailable) => {}
            Err(RequestError::NotRunning) => {
                let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(*owned, Ownership::Exiting) {
                    return Err("Tot is shutting down.".into());
                }
                match HostSession::listen(directory) {
                    Ok(session) => {
                        *owned = Ownership::Hosting(session);
                        return supervisor::request(directory, "start", HOST_UNIT).map(|()| true)
                            .map_err(|error| {
                                *owned = Ownership::Unclaimed;
                                match error {
                                    RequestError::Refused(error) => error,
                                    _ => "Tot’s service supervisor didn’t answer. Try starting the host again.".into(),
                                }
                            });
                    }
                    Err(ListenError::Owned) => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
        }
        if Instant::now() >= deadline {
            return Err(
                "Tot’s service supervisor didn’t become ready. Try starting the host again.".into(),
            );
        }
        std::thread::sleep(poll.next(deadline.saturating_duration_since(Instant::now())));
    }
}

/// Starts or reuses the installed host and waits for its exact identity.
pub fn ensure_running(receipt: &Receipt) -> Result<bool, String> {
    let client = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let directory = receipt.base.join("supervisor");
    let mut owned = start_supervised(&directory, &receipt.instance_id, Duration::from_secs(75))?;
    let deadline = Instant::now() + Duration::from_secs(45);
    let mut poll = StartupPoll::new(10, 100);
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
                    // Do not connect to a service whose owner is retiring.
                    owned = start_supervised(
                        &directory,
                        &receipt.instance_id,
                        deadline.saturating_duration_since(Instant::now()),
                    )?;
                    continue;
                }
                Err(_) => break,
            }
        }
        if matches!(identity, Identity::Matches) {
            return Ok(owned);
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(poll.next(deadline.saturating_duration_since(Instant::now())));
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
fn host_installer(root: &Path) -> std::path::PathBuf {
    let compiled = root.join("scripts/host-install.js");
    if compiled.is_file() { compiled } else { root.join("scripts/host-install.ts") }
}

fn is_host_bundle(root: &Path) -> bool {
    root.is_absolute()
        && (native_host::bundled(root)
            || (root.join("bin/node").is_file() && host_installer(root).is_file()))
}

/// Installs or repairs this computer's host from the window's bundled host program files, as
/// the app's Host setup does: the bundled installer runs under a Tot supervisor and reports the
/// installed local address. Its output goes to a private diagnostic file, never the window.
pub fn set_up(bundle: &Path, diagnostic: &Path) -> Result<(), String> {
    set_up_host(bundle, diagnostic, false).map_err(String::from)
}

fn set_up_host(bundle: &Path, diagnostic: &Path, stable_return: bool) -> Result<(), HostUpdateInstallError> {
    if !is_host_bundle(bundle) {
        return Err("This copy of Tot has no host program files to set up this computer.".into());
    }
    let directory = host_base()?.join("supervisor");
    let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(*owned, Ownership::Unclaimed) {
        *owned =
            Ownership::Hosting(HostSession::listen(&directory).map_err(|error| error.to_string())?);
    }
    let Ownership::Hosting(session) = &mut *owned else {
        return Err("Tot is shutting down.".into());
    };
    session.request_outcome(Operation::Install {
        bundle: bundle.into(),
        diagnostic: diagnostic.into(),
        stable_return,
    })
}

pub fn quit_when_idle(instance: &str) -> Result<(), String> {
    let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
    if let Ownership::Hosting(session) = &mut *owned
        && !session.has_exited()
        && !host_base().is_ok_and(|base| matches!(
            supervisor_status(&base.join("supervisor")),
            Err(supervisor::RequestError::NotRunning),
        ))
    {
        session.request(Operation::PrepareQuit {
            bundle: bundled_host(),
            instance: instance.into(),
        })?;
    }
    *owned = Ownership::Exiting;
    Ok(())
}

pub(crate) fn prepare_quit(bundle: &Path, directory: &Path, instance: &str) -> Result<(), String> {
    let output = std::process::Command::new(bundle.join("bin/node"))
        .args([
            host_installer(bundle).as_os_str(),
            "--prepare-quit".as_ref(),
            instance.as_ref(),
        ])
        .current_dir(bundle)
        .env("TOT_SUPERVISOR", directory)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|_| "Tot couldn’t check whether the host is idle.")?;
    if output.status.success() {
        Ok(())
    } else {
        let error = String::from_utf8_lossy(&output.stdout);
        Err(serde_json::from_str::<String>(&error).unwrap_or_else(|_| {
            "Tot couldn’t verify that the host is idle. It is still running.".into()
        }))
    }
}

pub(crate) fn run_installer(
    owner: &supervisor::Supervisor,
    bundle: &Path,
    directory: &Path,
    diagnostic: &Path,
    stable_return: bool,
) -> Result<(), HostUpdateInstallError> {
    use std::process::{Command, Stdio};
    if !is_host_bundle(bundle) {
        return Err("This copy of Tot has no host program files to set up this computer.".into());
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
    if native_host::bundled(bundle) {
        if stable_return || directory != host_base()?.join("supervisor") {
            return Err("Native setup requires a new host owned by this desktop.".into());
        }
        let path = std::env::join_paths(path.into_iter().filter(|p| p.is_absolute()))
            .map_err(|_| "Invalid provider search path.")?;
        return native_host::setup(owner, bundle, directory, &home, &path, 4317)
            .map_err(|error| error.to_string().into());
    }
    let log = open_private(diagnostic)?;
    let mut command = Command::new(bundle.join("bin/node"));
    command.arg(host_installer(bundle));
    if stable_return {
        command.arg("--stable-return");
    }
    let output = command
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
    let reported = result
        .as_ref()
        .and_then(|result| result["origin"].as_str().and_then(loopback_origin));
    if !output.status.success() || reported.is_none() {
        return Err(format!(
            "Tot could not set up this computer's host. Its existing files were preserved. Details are in {}.",
            diagnostic.display()
        ).into());
    }
    if !receipt()?.is_some_and(|receipt| Some(&receipt.origin) == reported.as_ref()) {
        return Err(
            "The host setup finished without a matching install record. Its files were preserved."
                .into(),
        );
    }
    if let Some(deferred) = result.as_ref().and_then(|result| result.get("deferred"))
        && let Some(reason) = deferred["reason"].as_str()
    {
        if deferred["retry"] == "provider-session" {
            return Err(HostUpdateInstallError::WaitingForWork { reason: reason.into() });
        }
        return Err(reason.into());
    }
    Ok(())
}
/// Only an exact on-host coordinated update may activate a different bundled release.
pub fn install_update(
    bundle: &Path,
    version: &str,
    instance: &str,
    stable_return: bool,
    relaunch: Option<&dyn Fn() -> Result<(), String>>,
) -> Result<(), HostUpdateInstallError> {
    let current = receipt()?.ok_or("The local host installation was removed.")?;
    if current.instance_id != instance {
        return Err("The local host identity changed.".into());
    }
    let metadata: serde_json::Value = std::fs::read(bundle.join("tot-host-release.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or("Missing host release metadata.")?;
    if metadata["version"] != version {
        return Err("The bundled host version does not match the requested update.".into());
    }
    set_up_host(
        bundle,
        &current.base.join("supervisor/host-update.log"),
        stable_return,
    )?;
    let installed: serde_json::Value = std::fs::read(current.base.join("installation.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or("Could not verify the updated host receipt.")?;
    if installed["version"] != version
        || installed["instanceId"] != instance
        || installed["origin"] != current.origin
        || installed["sourceCommit"] != metadata["sourceCommit"]
    {
        return Err("The host restarted without the requested version and identity.".into());
    }
    let Some(relaunch) = relaunch else { return Ok(()) };
    if !supports_host_relaunch(&metadata) {
        return relaunch().map_err(Into::into);
    }
    // A systemd service can kill its whole cgroup when this app exits. Keep the
    // existing restart path there, regardless of whether the swap helper is detached.
    #[cfg(target_os = "linux")]
    if !std::fs::read_to_string("/proc/self/cgroup").is_ok_and(|groups| {
        !groups.lines().any(|line| line.rsplit('/').next().is_some_and(|unit| {
            unit.ends_with(".service") && !unit.starts_with("user@")
        }))
    }) {
        return relaunch().map_err(Into::into);
    }
    let target = serde_json::from_value::<RelaunchTarget>(installed)
        .map_err(|_| "Could not verify the updated host receipt.")?;
    let mut owned = OWNED.lock().unwrap_or_else(|e| e.into_inner());
    let Ownership::Hosting(session) = &mut *owned else {
        return Err("Tot is shutting down.".into());
    };
    let prepared = session.prepare_relaunch(target).is_ok();
    let result = relaunch();
    if prepared && result.is_err() {
        session.cancel_relaunch();
    }
    result.map_err(Into::into)
}

fn supports_host_relaunch(metadata: &serde_json::Value) -> bool {
    metadata["runeHostRelaunch"].as_u64() == Some(1)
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
    fn only_a_compatible_replacement_may_hold_host_ownership() {
        use serde_json::json;
        for (capability, supported) in [(json!(null), false), (json!("1"), false), (json!(2), false), (json!(1), true)] {
            assert_eq!(supports_host_relaunch(&json!({ "runeHostRelaunch": capability })), supported);
        }
        assert!(!supports_host_relaunch(&json!({})));
    }

    #[test]
    fn local_host_startup_recovers_after_previous_supervisor_stops_answering() {
        use std::io::{BufRead, BufReader};
        use std::os::unix::net::UnixListener;
        let tmp = if cfg!(target_os = "macos") {
            PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        };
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
            assert!(line.contains(supervisor::OWNER_STATUS));
            // Model an older window with a socket still bound during shutdown.
            std::thread::sleep(Duration::from_millis(1050));
            std::fs::remove_file(socket).unwrap();
        });
        let started = supervisor_status(&dir);
        closing.join().unwrap();
        assert!(matches!(
            started,
            Err(supervisor::RequestError::Unavailable)
        ));
        let next = supervisor::Supervisor::listen(dir.clone()).unwrap();
        assert!(supervisor_status(&dir).is_ok());
        next.close(&[HOST_UNIT]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn local_host_startup_polls_earlier_without_raising_the_steady_rate() {
        for (initial, max, schedule) in [
            (10, 100, [10, 20, 40, 30, 100, 100]),
            (15, 150, [15, 30, 60, 45, 150, 150]),
        ] {
            let mut poll = StartupPoll::new(initial, max);
            for delay in schedule {
                assert_eq!(poll.next(Duration::from_secs(1)), Duration::from_millis(delay));
            }
            assert_eq!(poll.next(Duration::from_millis(3)), Duration::from_millis(3));
            assert_eq!(poll.next(Duration::ZERO), Duration::ZERO);
        }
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
