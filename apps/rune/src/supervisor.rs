//! Owns the native Tot host and its shutdown lease for the desktop session.
use serde::Deserialize;
use tot_rune::HostUpdateInstallError;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const SOCKET: &str = "supervisor.sock";
const MAX_LOG: u64 = 10 * 1024 * 1024;
const STABLE: Duration = Duration::from_secs(60);
const MAX_RESTART: Duration = Duration::from_secs(10);
const GRACE: Duration = Duration::from_secs(30);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spec {
    args: Vec<String>,
    cwd: String,
    environment: HashMap<String, String>,
    restart: String,
    restart_sec: f64,
}
impl Spec {
    fn native_host(&self, unit: &str) -> bool {
        unit == "tot-local.service"
            && self.args.len() == 1
            && Path::new(&self.args[0]) == Path::new(&self.cwd).join("bin/tot-host")
            && self
                .environment
                .get("TOT_HOST_RELEASE")
                .is_some_and(|v| v == "1")
    }
}

fn spec(directory: &Path, unit: &str) -> Result<Spec, String> {
    let text = crate::local_host::service_for_start(directory, unit)?;
    let spec = parse_spec(&text)?;
    if !spec.native_host(unit) {
        return Err("Tot preserved an older host installation. Use its original app or follow the upgrade instructions.".into());
    }
    Ok(spec)
}

fn parse_spec(text: &str) -> Result<Spec, String> {
    let spec: Spec = serde_json::from_str(text).map_err(|_| "The Tot service spec is invalid.")?;
    if spec.args.first().is_none_or(|arg| !arg.starts_with('/'))
        || !spec.cwd.starts_with('/')
        || !(spec.restart == "on-failure" || spec.restart == "no")
        || !(spec.restart_sec >= 0.)
    {
        return Err("The Tot service spec is invalid.".into());
    }
    Ok(spec)
}
fn valid_unit(unit: &str) -> bool {
    unit == "tot-local.service"
}

const SHUTTING_DOWN: &str = "Tot is shutting down.";
pub const OWNER_STATUS: &str = "host-owner";
pub const UNKNOWN_ACTION: &str = "Unknown supervisor action.";

#[derive(Debug)]
pub enum RequestError {
    /// No Tot app or window supervises this host.
    NotRunning,
    /// A connected app is going away or has stopped answering.
    Unavailable,
    Refused(String),
}
/// Sends one request to whichever supervisor owns `directory`.
pub fn request(directory: &Path, action: &str, unit: &str) -> Result<(), RequestError> {
    request_with_timeout(directory, action, unit, Duration::from_secs(60))
}

pub fn request_with_timeout(
    directory: &Path,
    action: &str,
    unit: &str,
    timeout: Duration,
) -> Result<(), RequestError> {
    service_request(directory, action, unit, timeout).map(drop)
}

pub fn service_request(
    directory: &Path,
    action: &str,
    unit: &str,
    timeout: Duration,
) -> Result<bool, RequestError> {
    let mut stream =
        UnixStream::connect(directory.join(SOCKET)).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused => {
                RequestError::NotRunning
            }
            std::io::ErrorKind::PermissionDenied => {
                RequestError::Refused("Could not access the Tot supervisor socket.".into())
            }
            _ => RequestError::Unavailable,
        })?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    stream
        .write_all(format!("{}\n", json!({ "action": action, "unit": unit })).as_bytes())
        .map_err(|_| RequestError::Unavailable)?;
    let mut line = String::new();
    BufReader::new(stream)
        .read_line(&mut line)
        .map_err(|_| RequestError::Unavailable)?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| RequestError::Unavailable)?;
    match (reply["ok"].as_bool(), reply["error"].as_str()) {
        (Some(true), _) => Ok(reply["status"] == "active"),
        (Some(false), Some(SHUTTING_DOWN)) => Err(RequestError::Unavailable),
        (Some(false), reason) => Err(RequestError::Refused(
            reason
                .unwrap_or("The Tot app refused its service request.")
                .to_owned(),
        )),
        _ => Err(RequestError::Unavailable),
    }
}

#[derive(Debug)]
pub enum ListenError {
    Owned,
    Failed(&'static str),
}
impl std::fmt::Display for ListenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Owned => "Another Tot app already runs this host.",
            Self::Failed(error) => error,
        })
    }
}

struct Entry {
    pid: u32,
    stopping: Option<Instant>,
    started: Instant,
    lease: Option<UnixStream>,
}
#[derive(Default)]
struct State {
    running: HashMap<String, Entry>,
    attempts: HashMap<String, u32>,
    generations: HashMap<String, u64>,
    closed: bool,
    changing: bool,
}
struct Inner {
    directory: PathBuf,
    state: Mutex<State>,
    exited: Condvar,
    retired: AtomicBool,
    attached: Arc<AtomicBool>,
}

pub struct HostChange<'a>(&'a Supervisor);

impl Drop for HostChange<'_> {
    fn drop(&mut self) {
        self.0.inner.state.lock().unwrap().changing = false;
    }
}

pub struct Supervisor {
    inner: Arc<Inner>,
    socket: PathBuf,
    _lock: fs::File,
}

impl Supervisor {
    #[cfg(test)]
    pub fn listen(directory: PathBuf) -> Result<Self, ListenError> {
        Self::listen_owned(directory, Arc::new(AtomicBool::new(true)))
    }

    /// Listens only once per host, keeping the socket until shutdown and accepted work drain.
    pub fn listen_owned(directory: PathBuf, attached: Arc<AtomicBool>) -> Result<Self, ListenError> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
            .create(&directory)
            .map_err(|_| ListenError::Failed("Could not open the Tot supervisor folder."))?;
        // A socket can outlive a crash. Serialize stale-socket recovery so two windows
        // cannot both remove the socket and claim to supervise the same host.
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(directory.join("supervisor.lock"))
            .map_err(|_| ListenError::Failed("Could not open the Tot supervisor lock."))?;
        lock.try_lock().map_err(|error| match error {
            fs::TryLockError::WouldBlock => ListenError::Owned,
            fs::TryLockError::Error(_) => ListenError::Failed("Could not lock the Tot supervisor."),
        })?;
        let socket = directory.join(SOCKET);
        match UnixStream::connect(&socket) {
            Ok(_) => return Err(ListenError::Owned),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::NotFound
                ) => {}
            Err(_) => {
                return Err(ListenError::Failed(
                    "Could not access the Tot supervisor socket.",
                ));
            }
        }
        let _ = fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket)
            .map_err(|_| ListenError::Failed("Could not open the Tot supervisor socket."))?;
        fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))
            .map_err(|_| ListenError::Failed("Could not secure the Tot supervisor socket."))?;
        let inner = Arc::new(Inner {
            directory,
            state: Mutex::default(),
            exited: Condvar::new(),
            retired: AtomicBool::new(false),
            attached,
        });
        let serving = Arc::clone(&inner);
        thread::spawn(move || {
            for connection in listener.incoming() {
                let Ok(connection) = connection else { continue };
                if serving.retired.load(Ordering::Acquire) {
                    break;
                }
                let serving = Arc::clone(&serving);
                thread::spawn(move || serve(&serving, connection));
            }
        });
        Ok(Self {
            inner,
            socket,
            _lock: lock,
        })
    }

    // A controller retries while a provider owns work. Avoid staging the
    // entire package on every retry. The committing check still runs under
    // the lease after staging, in case new work arrived meanwhile.
    pub fn check_update_idle(&self, instance: &str) -> Result<(), HostUpdateInstallError> {
        let mut state = self.inner.state.lock().unwrap();
        if state.closed || state.changing {
            return Err(SHUTTING_DOWN.into());
        }
        if !Self::shutdown_check(&mut state, instance, false, true)? {
            return Err(HostUpdateInstallError::WaitingForWork {
                reason: "Finish active work before updating Tot.".into(),
            });
        }
        Ok(())
    }

    // The owner serializes installs. Fence shared start requests while replacing
    // the process and leave non-resumable work alone.
    pub fn begin_change(&self, instance: Option<&str>) -> Result<HostChange<'_>, HostUpdateInstallError> {
        let mut state = self.inner.state.lock().unwrap();
        if state.closed || state.changing {
            return Err(SHUTTING_DOWN.into());
        }
        let unit = "tot-local.service";
        if let Some(instance) = instance {
            if !Self::shutdown_check(&mut state, instance, true, true)? {
                return Err(HostUpdateInstallError::WaitingForWork {
                    reason: "Finish active work before updating Tot.".into(),
                });
            }
        } else if !state.running.is_empty() {
            return Err("Quit the running Tot host before setup.".into());
        }
        state.changing = true;
        next_generation(&mut state, unit);
        drop(state);
        let guard = HostChange(self);
        if instance.is_some() {
            stop(&self.inner, unit);
            if !self.inner.state.lock().unwrap().running.is_empty() {
                return Err("The host is still shutting down. Try again shortly.".into());
            }
        }
        Ok(guard)
    }

    // Launch the prepared command without publishing a startable unit
    // until its process proves the instance and both environment IDs.
    pub fn start_native_setup(&self, text: &str) -> Result<u64, String> {
        let unit = "tot-local.service";
        let spec = parse_spec(text)?;
        let generation = {
            let mut state = self.inner.state.lock().unwrap();
            if !spec.native_host(unit) || state.closed || !state.running.is_empty() {
                return Err("The supervisor is unavailable for host activation.".into());
            }
            next_generation(&mut state, unit)
        };
        launch(&self.inner, unit, spec, generation)?;
        Ok(generation)
    }

    pub fn stop_native_setup(&self, generation: u64) {
        stop_generation(&self.inner, "tot-local.service", Some(generation));
    }

    #[cfg(test)]
    pub fn start(&self, unit: &str) -> Result<(), String> {
        start(&self.inner, unit)
    }

    // Owner-only operation. Never accept shutdown authorization through
    // the shared supervisor request socket or the loopback HTTP listener.
    pub fn prepare_native_quit(&self, instance: &str) -> Result<(), String> {
        let mut state = self.inner.state.lock().unwrap();
        if !Self::shutdown_check(&mut state, instance, true, false)? {
            return Err("Tot couldn’t confirm the selected host is idle. Finish active work and try again.".into());
        }
        state.closed = true;
        Ok(())
    }

    fn shutdown_check(state: &mut State, instance: &str, commit: bool, update: bool) -> Result<bool, String> {
        let unit = "tot-local.service";
        let socket = state.running.get_mut(unit)
            .and_then(|entry| entry.lease.as_mut())
            .ok_or("The native Tot host is unavailable. Try again when it is ready.")?;
        let mut check = || -> std::io::Result<bool> {
            if instance.is_empty() || instance.len() > 100 || instance.contains(['\r', '\n']) {
                return Ok(false);
            }
            socket.set_read_timeout(Some(Duration::from_secs(10)))?;
            socket.set_write_timeout(Some(Duration::from_secs(1)))?;
            writeln!(socket, "quit {instance}")?;
            let mut reply = [0u8; 1];
            socket.read_exact(&mut reply)?;
            // Idle hosts, including older versions, understand quit. Only an
            // update may ask a busy host to persist continuations.
            if update && reply == *b"N" {
                writeln!(socket, "update {instance}")?;
                socket.read_exact(&mut reply)?;
            }
            if reply != *b"Y" {
                return Ok(false);
            }
            socket.write_all(if commit { b"C" } else { b"X" })?;
            socket.read_exact(&mut reply)?;
            Ok(reply == if commit { *b"D" } else { *b"N" })
        };
        check().map_err(|_| "Tot couldn’t verify native host shutdown.".into())
    }

    /// Stops the listed units in order, then any others, and releases the socket.
    pub fn close(self, order: &[&str]) {
        self.inner.state.lock().unwrap().closed = true;
        for unit in order {
            stop(&self.inner, unit);
        }
        let rest: Vec<String> = self
            .inner
            .state
            .lock()
            .unwrap()
            .running
            .keys()
            .cloned()
            .collect();
        for unit in rest {
            stop(&self.inner, &unit);
        }
        // Keep answering with a shutdown response until the child processes have stopped.
        // Only then release ownership and wake the accept loop so it can exit.
        self.inner.retired.store(true, Ordering::Release);
        let _ = UnixStream::connect(&self.socket);
        let _ = fs::remove_file(&self.socket);
    }
}

fn serve(inner: &Arc<Inner>, connection: UnixStream) {
    let Ok(mut writer) = connection.try_clone() else {
        return;
    };
    for line in BufReader::new(connection).lines() {
        let Ok(line) = line else { return };
        let reply = (|| {
            if inner.state.lock().unwrap().closed {
                return Err(SHUTTING_DOWN.to_owned());
            }
            let request: Value = serde_json::from_str(&line).map_err(|_| UNKNOWN_ACTION.to_owned())?;
            let unit = request["unit"]
                .as_str()
                .filter(|u| valid_unit(u))
                .ok_or("Unknown Tot service.")?;
            match request["action"].as_str() {
                Some("start") => start(inner, unit)?,
                Some("stop") => {
                    if inner.state.lock().unwrap().changing {
                        return Err("Tot is activating a host update.".into());
                    }
                    stop(inner, unit);
                }
                Some("status") => {}
                Some(OWNER_STATUS) if inner.attached.load(Ordering::Acquire) => {}
                Some(OWNER_STATUS) => return Err(SHUTTING_DOWN.to_owned()),
                _ => return Err(UNKNOWN_ACTION.to_owned()),
            }
            let active = inner.state.lock().unwrap().running.contains_key(unit);
            Ok(json!({ "ok": true, "status": if active { "active" } else { "inactive" } }))
        })()
        .unwrap_or_else(|error: String| json!({ "ok": false, "error": error }));
        if writer.write_all(format!("{reply}\n").as_bytes()).is_err() {
            return;
        }
    }
}

fn next_generation(state: &mut State, unit: &str) -> u64 {
    let generation = state.generations.entry(unit.to_owned()).or_default();
    *generation += 1;
    *generation
}

fn start(inner: &Arc<Inner>, unit: &str) -> Result<(), String> {
    let generation = {
        let mut state = inner.state.lock().unwrap();
        if state.closed || state.changing {
            return Err(SHUTTING_DOWN.into());
        }
        if let Some(entry) = state.running.get(unit) {
            return if entry.stopping.is_some() {
                Err(format!("The Tot service {unit} is stopping."))
            } else {
                Ok(())
            };
        }
        // A start of a stopped unit replaces a pending restart, not a live child's watcher.
        next_generation(&mut state, unit)
    };
    let spec = spec(&inner.directory, unit)?;
    // An orphan loses its lease automatically. Only the native state lock can
    // identify the owner of this data directory. Never signal a PID by path.
    launch(inner, unit, spec, generation)
}

fn open_log(directory: &Path, unit: &str) -> Result<fs::File, String> {
    let path = directory.join(format!("{unit}.log"));
    if fs::metadata(&path).is_ok_and(|meta| meta.len() > MAX_LOG) {
        let _ = fs::rename(&path, directory.join(format!("{unit}.log.1")));
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)
        .map_err(|_| "Could not open the Tot service log.".into())
}

fn launch(inner: &Arc<Inner>, unit: &str, spec: Spec, generation: u64) -> Result<(), String> {
    // UMask=0077 as the systemd units had: everything Tot writes stays private to the user.
    // Check the generation under the same lock that registers the child.
    let mut state = inner.state.lock().unwrap();
    if state.closed {
        return Err(SHUTTING_DOWN.into());
    }
    if state.running.contains_key(unit) || state.generations.get(unit) != Some(&generation) {
        return Ok(());
    }
    let log = open_log(&inner.directory, unit)?;
    let errors = log.try_clone().map_err(|e| e.to_string())?;
    let mut command = Command::new("/bin/sh");
    let (lease, child) = UnixStream::pair().map_err(|e| e.to_string())?;
    command.stdin(Stdio::from(OwnedFd::from(child)));
    command
        .arg("-c")
        .arg("umask 077; exec \"$0\" \"$@\"")
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .env_clear()
        .envs(&spec.environment)
        .env("TOT_APP_SERVICE_LEASE", "1")
        .process_group(0)
        .stdout(log)
        .stderr(errors);
    let child = command
        .env("TOT_NATIVE_QUIT", "1")
        .spawn()
        .map_err(|_| format!("Could not start the Tot service {unit}."))?;
    let pid = child.id();
    let _ = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(inner.directory.join(format!("{unit}.pid")))
        .and_then(|mut file| file.write_all(pid.to_string().as_bytes()));
    state.running.insert(
        unit.to_owned(),
        Entry {
            pid,
            stopping: None,
            started: Instant::now(),
            lease: Some(lease),
        },
    );
    drop(state);
    let watching = Arc::clone(inner);
    let unit = unit.to_owned();
    thread::spawn(move || watch(watching, unit, spec, child, generation));
    Ok(())
}

fn watch(inner: Arc<Inner>, unit: String, spec: Spec, mut child: Child, generation: u64) {
    let failed = child.wait().map_or(true, |status| !status.success());
    let delay = {
        let mut state = inner.state.lock().unwrap();
        let Some(entry) = state
            .running
            .get(&unit)
            .filter(|entry| entry.pid == child.id())
        else {
            inner.exited.notify_all();
            return;
        };
        let (stopping, started) = (entry.stopping, entry.started);
        state.running.remove(&unit);
        let _ = fs::remove_file(inner.directory.join(format!("{unit}.pid")));
        inner.exited.notify_all();
        if stopping.is_some() || state.closed || state.changing || !failed || spec.restart == "no" {
            return;
        }
        // Restart=on-failure with backoff; a run that stayed up resets the backoff.
        let attempt = if started.elapsed() > STABLE {
            0
        } else {
            *state.attempts.get(&unit).unwrap_or(&0)
        };
        state.attempts.insert(unit.clone(), attempt + 1);
        Duration::from_secs_f64(spec.restart_sec * 2f64.powi(attempt.min(16) as i32))
            .min(MAX_RESTART)
    };
    thread::sleep(delay);
    let _ = launch(&inner, &unit, spec, generation);
}

fn signal_target(target: String, name: &str) {
    let _ = Command::new("/bin/kill")
        .arg(format!("-{name}"))
        .args(["--", &target])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(test)]
fn signal(pid: u32, name: &str) {
    signal_target(pid.to_string(), name);
}

fn stop(inner: &Arc<Inner>, unit: &str) {
    stop_generation(inner, unit, None);
}

fn stop_generation(inner: &Arc<Inner>, unit: &str, expected: Option<u64>) {
    let mut state = inner.state.lock().unwrap();
    if expected.is_some() && state.generations.get(unit).copied() != expected {
        return;
    }
    next_generation(&mut state, unit);
    state.attempts.remove(unit);
    let Some(entry) = state.running.get_mut(unit) else {
        return;
    };
    let pid = entry.pid;
    let now = Instant::now();
    let first = entry.stopping.is_none();
    let deadline = *entry.stopping.get_or_insert(now + GRACE);
    if first {
        // Blood drains its reactor on EOF. Keep the existing deadline and
        // process-group fallback if a child cannot finish shutdown.
        drop(entry.lease.take());
    }
    let limit = deadline + Duration::from_secs(5);
    while state
        .running
        .get(unit)
        .is_some_and(|entry| entry.pid == pid)
    {
        let now = Instant::now();
        if now >= limit {
            return;
        }
        let wait = if now >= deadline {
            if first {
                // Only a group created for this exact child can receive the fallback kill.
                signal_target(format!("-{pid}"), "KILL");
            }
            limit - now
        } else {
            deadline - now
        };
        state = inner.exited.wait_timeout(state, wait).unwrap().0;
    }
}

pub fn process_command(pid: u32) -> Option<String> {
    if cfg!(target_os = "linux") {
        // An exited process awaiting its parent's reaping reads as an empty command line.
        return fs::read(format!("/proc/{pid}/cmdline"))
            .ok()
            .filter(|bytes| !bytes.is_empty())
            .map(|bytes| String::from_utf8_lossy(&bytes).replace('\0', " "));
    }
    let output = Command::new("/bin/ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && !text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> PathBuf {
        let base = if cfg!(target_os = "macos") {
            PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        };
        let short = &uuid::Uuid::new_v4().simple().to_string()[..12];
        base.join(format!("tot-sup-{short}"))
    }
    fn write_spec(dir: &Path, unit: &str, script: &str, restart: &str) {
        let binary = dir.join("bin/tot-host");
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::write(&binary, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        let spec = json!({
            "args": [binary],
            "cwd": dir,
            "environment": { "PATH": "/usr/bin:/bin", "TOT_HOST_RELEASE": "1" },
            "restart": restart,
            "restartSec": 0.05,
        });
        fs::write(dir.join(format!("{unit}.json")), spec.to_string()).unwrap();
    }

    #[test]
    fn rejects_previous_host_and_separate_execution_service() {
        let dir = directory();
        let owner = Supervisor::listen(dir.clone()).unwrap();
        let old = json!({"args":["/bin/sh", "-c", "exit 0"], "cwd":"/",
            "environment":{}, "restart":"no", "restartSec":1});
        for unit in ["tot-local.service", "tot-chat.service"] {
            let file = dir.join(format!("{unit}.json"));
            fs::write(&file, old.to_string()).unwrap();
            assert!(request(&dir, "start", unit).is_err());
            assert_eq!(fs::read_to_string(file).unwrap(), old.to_string());
            assert!(!dir.join(format!("{unit}.pid")).exists());
        }
        owner.close(&["tot-local.service"]);
        fs::remove_dir_all(dir).unwrap();
    }

    fn native_spec(dir: &Path, bundle: &Path, port: u16) {
        let spec = json!({
            "args": [bundle.join("bin/tot-host")],
            "cwd": bundle,
            "environment": {
                "HOME": dir, "PATH": "/usr/bin:/bin", "TOT_HOST_RELEASE": "1",
                "TOT_PORT": port.to_string(), "TOT_DATA_DIR": dir.join("state"),
                "TOT_BLOOD_CODEX": "/bin/sh",
            },
            "restart": "no",
            "restartSec": 2,
        });
        fs::write(dir.join("tot-local.service.json"), spec.to_string()).unwrap();
    }

    #[test]
    fn native_host_stops_by_eof() {
        let dir = directory();
        let supervisor = Supervisor::listen(dir.clone()).unwrap();
        let binary = dir.join("bin/tot-host");
        fs::create_dir(dir.join("bin")).unwrap();
        fs::write(&binary, "#!/bin/sh\ntrap 'exit 1' TERM\necho ready > ready\nread -r line || echo drained > stopped\n").unwrap();
        fs::set_permissions(binary, fs::Permissions::from_mode(0o700)).unwrap();
        native_spec(&dir, &dir, 12345);
        supervisor.start("tot-local.service").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !dir.join("ready").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        supervisor.close(&["tot-local.service"]);
        assert_eq!(
            fs::read_to_string(dir.join("stopped")).unwrap(),
            "drained\n"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "requires TOT_TEST_BLOOD_BUNDLE pointing to a staged release"]
    fn native_host_reopens_under_rune() {
        use std::io::Read;
        use std::net::{TcpListener, TcpStream};

        let bundle = PathBuf::from(std::env::var_os("TOT_TEST_BLOOD_BUNDLE").unwrap());
        let release: Value =
            serde_json::from_slice(&fs::read(bundle.join("tot-host-release.json")).unwrap())
                .unwrap();
        let dir = directory();
        let supervisor = Supervisor::listen(dir.clone()).unwrap();
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        native_spec(&dir, &bundle, addr.port());
        let unit = "tot-local.service";
        let mut previous = None;
        for _ in 0..2 {
            request(&dir, "start", unit).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut stream = loop {
                if let Ok(stream) = TcpStream::connect(addr) {
                    break stream;
                }
                assert!(Instant::now() < deadline, "Blood host did not start");
                thread::sleep(Duration::from_millis(20));
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            write!(stream, "GET /api/machines?identity=1 HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nConnection: close\r\n\r\n").unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            assert!(response.starts_with("HTTP/1.1 200 "));
            let (_, body) = response.split_once("\r\n\r\n").unwrap();
            let identity: Value = serde_json::from_str(body).unwrap();
            assert_eq!(identity["host"]["sourceCommit"], release["sourceCommit"]);
            assert!(
                identity["instanceId"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty())
            );
            assert!(supervisor.prepare_native_quit("wrong-instance").is_err());
            if let Some(saved) = previous {
                assert_eq!(identity, saved);
                supervisor.prepare_native_quit(identity["instanceId"].as_str().unwrap()).unwrap();
            } else {
                request(&dir, "stop", unit).unwrap();
                assert!(!dir.join("tot-local.service.pid").exists());
            }
            previous = Some(identity);
        }
        supervisor.close(&[unit]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn serves_the_app_supervisor_protocol() {
        let dir = directory();
        let supervisor = Supervisor::listen(dir.clone()).unwrap();
        assert!(
            Supervisor::listen(dir.clone()).is_err(),
            "a live supervisor is never taken over"
        );
        write_spec(
            &dir,
            "tot-local.service",
            "echo started; read -r line || exit 0",
            "on-failure",
        );
        assert!(request(&dir, "start", "tot-local.service").is_ok());
        let pid: u32 = fs::read_to_string(dir.join("tot-local.service.pid"))
            .unwrap()
            .parse()
            .unwrap();
        assert!(process_command(pid).is_some());
        match request(&dir, "start", "../escape.service") {
            Err(RequestError::Refused(_)) => {}
            _ => panic!("invalid unit names are refused"),
        }
        let log = dir.join("tot-local.service.log");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !fs::read_to_string(&log)
            .unwrap_or_default()
            .contains("started")
        {
            assert!(Instant::now() < deadline, "the service writes to its log");
            thread::sleep(Duration::from_millis(20));
        }
        assert!(request(&dir, "stop", "tot-local.service").is_ok());
        assert!(!dir.join("tot-local.service.pid").exists());
        assert!(process_command(pid).is_none());
        supervisor.close(&["tot-local.service"]);
        assert!(matches!(
            request(&dir, "status", "tot-local.service"),
            Err(RequestError::NotRunning)
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn repeated_start_keeps_the_existing_engine_supervised_after_a_crash() {
        let dir = directory();
        let supervisor = Supervisor::listen(dir.clone()).unwrap();
        let unit = "tot-local.service";
        write_spec(&dir, unit, "read -r line || exit 0", "on-failure");
        request(&dir, "start", unit).unwrap();
        let path = dir.join(format!("{unit}.pid"));
        let pid = || fs::read_to_string(&path).ok().and_then(|value| value.parse::<u32>().ok());
        let first = pid().unwrap();
        request(&dir, "start", unit).unwrap();
        assert_eq!(pid(), Some(first), "reusing the engine must not replace it");

        let crashed = Instant::now();
        signal(first, "KILL");
        let restarted = loop {
            if let Some(next) = pid().filter(|&next| next != first) {
                break Some(next);
            }
            if crashed.elapsed() >= Duration::from_secs(2) {
                break None;
            }
            thread::sleep(Duration::from_millis(10));
        };
        let elapsed = crashed.elapsed();
        supervisor.close(&[unit]);
        fs::remove_dir_all(dir).unwrap();
        eprintln!(
            "engine crash to replacement: {elapsed:?}; replacement={}",
            restarted.is_some()
        );
        let restarted = restarted.expect("the app must recover the engine after reusing it");
        assert!(
            process_command(restarted).is_none(),
            "closing the supervisor stops its replacement"
        );
    }

    #[test]
    fn restarts_failed_units_and_stops_on_close() {
        let dir = directory();
        let supervisor = Supervisor::listen(dir.clone()).unwrap();
        write_spec(
            &dir,
            "tot-local.service",
            "echo run; sleep 0.1; exit 3",
            "on-failure",
        );
        supervisor.start("tot-local.service").unwrap();
        thread::sleep(Duration::from_millis(900));
        let runs = fs::read_to_string(dir.join("tot-local.service.log"))
            .unwrap()
            .matches("run")
            .count();
        assert!(
            runs >= 2,
            "expected a restart after failure, saw {runs} runs"
        );
        supervisor.close(&["tot-local.service"]);
        thread::sleep(Duration::from_millis(400));
        let after = fs::read_to_string(dir.join("tot-local.service.log"))
            .unwrap()
            .matches("run")
            .count();
        thread::sleep(Duration::from_millis(400));
        assert_eq!(
            after,
            fs::read_to_string(dir.join("tot-local.service.log"))
                .unwrap()
                .matches("run")
                .count()
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
