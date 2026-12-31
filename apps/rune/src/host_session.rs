use crate::{
    local_host,
    supervisor::{ListenError, Supervisor},
};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::fd::OwnedFd;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};
use tot_rune::HostUpdateInstallError;

pub const ARG: &str = "--host-supervisor";
const ORDER: &[&str] = &["tot-local.service"];
const RELAUNCH_SOCKET: &str = "relaunch.sock";
const RELAUNCH_RECEIPT: &str = "relaunch.json";
// A cold Linux launcher may need to unpack the entire AppImage before adoption.
const RELAUNCH_GRACE: Duration = Duration::from_secs(if cfg!(target_os = "linux") { 45 } else { 20 });

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelaunchTarget {
    pub instance_id: String,
    pub version: String,
    pub source_commit: String,
}

impl RelaunchTarget {
    fn installed(directory: &Path) -> Option<Self> {
        let bytes = fs::read(directory.parent()?.join("installation.json")).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct RelaunchOffer {
    target: RelaunchTarget,
    nonce: String,
}

#[derive(Serialize, Deserialize)]
pub enum Change {
    Setup,
    Migrate { instance: String, receipt: String },
    Update { instance: String, receipt: String, stable_return: bool },
}

#[derive(Serialize, Deserialize)]
pub enum Operation {
    Install {
        bundle: PathBuf,
        change: Change,
    },
    PrepareQuit {
        instance: String,
    },
    PrepareRelaunch(RelaunchTarget),
    CancelRelaunch,
}

pub struct HostSession {
    child: Option<Child>,
    connection: BufReader<UnixStream>,
    relaunch: bool,
}

#[cfg(target_os = "linux")]
fn in_desktop_service() -> bool {
    fs::read_to_string("/proc/self/cgroup").map_or(true, |groups| {
        groups.lines().any(|line| line.rsplit('/').next().is_some_and(|unit| {
            unit.ends_with(".service") && !unit.starts_with("user@")
        }))
    })
}

impl HostSession {
    pub fn has_exited(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|child| child.try_wait().is_ok_and(|status| status.is_some()))
    }

    pub fn listen(directory: &Path) -> Result<Self, ListenError> {
        let exe = std::env::current_exe()
            .map_err(|_| ListenError::Failed("Could not locate the Tot app."))?;
        // A service manager kills the entire desktop cgroup when Rune exits.
        // Put the supervisor and its host together in a transient scope. The
        // private owner socket still stops both on quit or failed adoption.
        #[cfg(target_os = "linux")]
        if in_desktop_service() {
            let mut scoped = Command::new("systemd-run");
            scoped.args(["--user", "--scope", "--quiet", "--"]).arg(&exe);
            match Self::spawn(directory, scoped) {
                Err(ListenError::Failed(_)) => {} // No user manager. Use the normal quit path.
                result => return result,
            }
        }
        Self::spawn(directory, Command::new(exe))
    }

    fn spawn(directory: &Path, mut command: Command) -> Result<Self, ListenError> {
        let spawn_error = |_| ListenError::Failed("Could not start the Tot host supervisor.");
        let (owner, helper) = UnixStream::pair().map_err(spawn_error)?;
        let input = helper.try_clone().map_err(spawn_error)?;
        let child = command.arg(ARG)
            .arg(directory)
            .process_group(0)
            .stdin(Stdio::from(OwnedFd::from(input)))
            .stdout(Stdio::from(OwnedFd::from(helper)))
            .spawn()
            .map_err(spawn_error)?;
        drop(command);
        let mut session = Self {
            child: Some(child),
            connection: BufReader::new(owner),
            relaunch: false,
        };
        match session.reply() {
            Ok(Ok(())) => Ok(session),
            Ok(Err(HostUpdateInstallError::Failed(error))) if error == "owned" => Err(ListenError::Owned),
            _ => Err(ListenError::Failed(
                "Could not open the Tot host supervisor.",
            )),
        }
    }

    pub fn adopt(directory: &Path, instance: &str) -> Option<Self> {
        let bytes = fs::read(directory.join(RELAUNCH_RECEIPT)).ok()?;
        let offer = serde_json::from_slice::<RelaunchOffer>(&bytes).ok()?;
        if offer.target.instance_id != instance
            || RelaunchTarget::installed(directory)? != offer.target
        {
            return None;
        }
        let mut stream = UnixStream::connect(directory.join(RELAUNCH_SOCKET)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
        stream.write_all(offer.nonce.as_bytes()).ok()?;
        let mut connection = BufReader::new(stream);
        read_reply(&mut connection).ok()?.ok()?;
        connection.get_ref().set_read_timeout(None).ok()?;
        Some(Self {
            child: None,
            connection,
            relaunch: false,
        })
    }

    pub fn prepare_relaunch(&mut self, target: RelaunchTarget) -> Result<(), String> {
        self.request(Operation::PrepareRelaunch(target))?;
        self.relaunch = true;
        Ok(())
    }

    pub fn cancel_relaunch(&mut self) {
        let _ = self.request(Operation::CancelRelaunch);
        self.relaunch = false;
    }

    pub fn request(&mut self, operation: Operation) -> Result<(), String> {
        self.request_outcome(operation).map_err(String::from)
    }

    pub fn request_outcome(&mut self, operation: Operation) -> Result<(), HostUpdateInstallError> {
        let input = self.connection.get_mut();
        serde_json::to_writer(&mut *input, &operation).map_err(|_| stopped())?;
        input.write_all(b"\n").map_err(|_| stopped())?;
        self.reply()?
    }

    fn reply(&mut self) -> Result<Result<(), HostUpdateInstallError>, String> {
        read_reply(&mut self.connection)
    }
}

impl Drop for HostSession {
    fn drop(&mut self) {
        let _ = self.connection.get_ref().shutdown(Shutdown::Write);
        if self.relaunch {
            return;
        }
        if let Some(child) = &mut self.child {
            let _ = child.wait();
        } else {
            let _ = self.connection.read_line(&mut String::new());
        }
    }
}

fn stopped() -> &'static str {
    "The Tot host supervisor stopped. Reopen Tot to try again."
}

fn read_reply(reader: &mut impl BufRead) -> Result<Result<(), HostUpdateInstallError>, String> {
    let mut line = String::new();
    reader.read_line(&mut line).map_err(|_| stopped())?;
    serde_json::from_str(&line).map_err(|_| stopped().into())
}

fn write_reply(mut out: impl Write, result: Result<(), HostUpdateInstallError>) -> std::io::Result<()> {
    serde_json::to_writer(&mut out, &result)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn owner_requests(
    reader: impl BufRead + Send + 'static,
    attached: &Arc<AtomicBool>,
) -> mpsc::Receiver<String> {
    let (send, requests) = mpsc::sync_channel(1);
    let pipe_attached = Arc::clone(attached);
    std::thread::spawn(move || {
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if send.send(line).is_err() {
                break;
            }
        }
        pipe_attached.store(false, Ordering::Release);
    });
    requests
}

struct Relaunch {
    socket: PathBuf,
    receipt: PathBuf,
    listener: UnixListener,
    offer: RelaunchOffer,
}

impl Relaunch {
    fn prepare(directory: &Path, target: RelaunchTarget) -> Result<Self, String> {
        if RelaunchTarget::installed(directory).as_ref() != Some(&target) {
            return Err("The verified host release changed before desktop relaunch.".into());
        }
        let socket = directory.join(RELAUNCH_SOCKET);
        let receipt = directory.join(RELAUNCH_RECEIPT);
        let _ = fs::remove_file(&socket);
        let _ = fs::remove_file(&receipt);
        let error = |_| "Could not prepare the Tot host relaunch.".to_owned();
        let listener = UnixListener::bind(&socket).map_err(error)?;
        let handoff = Self {
            socket,
            receipt,
            listener,
            offer: RelaunchOffer {
                target,
                nonce: uuid::Uuid::new_v4().to_string(),
            },
        };
        fs::set_permissions(&handoff.socket, fs::Permissions::from_mode(0o600)).map_err(error)?;
        handoff.listener.set_nonblocking(true).map_err(error)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&handoff.receipt)
            .map_err(error)?;
        serde_json::to_writer(&mut file, &handoff.offer)
            .map_err(|_| "Could not write the Tot host relaunch receipt.")?;
        Ok(handoff)
    }

    fn accept(
        &self,
        directory: &Path,
        grace: Duration,
    ) -> Option<(BufReader<UnixStream>, UnixStream)> {
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            let (mut peer, _) = match self.listener.accept() {
                Ok(value) => value,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                    continue;
                }
                Err(_) => return None,
            };
            let authentication = deadline.min(Instant::now() + Duration::from_millis(500));
            if peer.set_nonblocking(false).is_err()
                || peer
                    .set_write_timeout(Some(Duration::from_millis(100)))
                    .is_err()
            {
                continue;
            }
            if !read_nonce(&mut peer, self.offer.nonce.as_bytes(), authentication)
                || RelaunchTarget::installed(directory).as_ref() != Some(&self.offer.target)
            {
                let _ = write_reply(
                    &mut peer,
                    Err("The Tot host relaunch is not authorized.".into()),
                );
                continue;
            }
            let reader = BufReader::new(peer.try_clone().ok()?);
            peer.set_read_timeout(None).ok()?;
            if write_reply(&mut peer, Ok(())).is_ok() {
                peer.set_write_timeout(None).ok()?;
                return Some((reader, peer));
            }
        }
        None
    }
}

fn read_nonce(peer: &mut UnixStream, expected: &[u8], deadline: Instant) -> bool {
    let mut nonce = vec![0; expected.len()];
    let mut remaining = nonce.as_mut_slice();
    while !remaining.is_empty() {
        let timeout = deadline.saturating_duration_since(Instant::now());
        if timeout.is_zero() || peer.set_read_timeout(Some(timeout)).is_err() {
            return false;
        }
        match peer.read(remaining) {
            Ok(count) if count > 0 => remaining = &mut remaining[count..],
            _ => return false,
        }
    }
    nonce == expected
}

impl Drop for Relaunch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.receipt);
        let _ = fs::remove_file(&self.socket);
    }
}

pub fn run(directory: PathBuf) -> Result<(), String> {
    let attached = Arc::new(AtomicBool::new(true));
    let mut requests = owner_requests(BufReader::new(std::io::stdin()), &attached);
    let supervisor = match Supervisor::listen_owned(directory.clone(), Arc::clone(&attached)) {
        Ok(supervisor) => supervisor,
        Err(error) => {
            let _ = write_reply(
                std::io::stdout(),
                Err(match &error {
                    ListenError::Owned => "owned".into(),
                    error => error.to_string().into(),
                }),
            );
            return Err(error.to_string());
        }
    };
    let mut out: Box<dyn Write> = Box::new(std::io::stdout());
    if write_reply(&mut out, Ok(())).is_ok() {
        let mut relaunch = None;
        loop {
            for line in &requests {
                let result = match serde_json::from_str(&line) {
                    Ok(Operation::Install { bundle, change }) => {
                        local_host::run_installer(&supervisor, &bundle, &directory, change)
                    }
                    Ok(Operation::PrepareQuit { instance }) => {
                        supervisor.prepare_native_quit(&instance).map_err(Into::into)
                    }
                    // Check the supervisor's own cgroup in case creating a
                    // scope failed or a new desktop adopted this supervisor.
                    #[cfg(target_os = "linux")]
                    Ok(Operation::PrepareRelaunch(_)) if in_desktop_service() => {
                        Err("This host must restart with its desktop service.".into())
                    }
                    Ok(Operation::PrepareRelaunch(target)) if relaunch.is_none() => {
                        Relaunch::prepare(&directory, target)
                            .map(|prepared| relaunch = Some(prepared))
                            .map_err(Into::into)
                    }
                    Ok(Operation::CancelRelaunch) => {
                        relaunch = None;
                        Ok(())
                    }
                    Err(_) => Err("Unknown Tot host operation.".into()),
                    Ok(_) => Err("A Tot host relaunch is already prepared.".into()),
                };
                if write_reply(&mut out, result).is_err() {
                    break;
                }
            }
            let Some(prepared) = relaunch
                .take()
                .filter(|_| !attached.load(Ordering::Acquire))
            else {
                break;
            };
            let Some((reader, writer)) = prepared.accept(&directory, RELAUNCH_GRACE) else {
                break;
            };
            attached.store(true, Ordering::Release);
            out = Box::new(writer);
            requests = owner_requests(reader, &attached);
        }
    }
    // The only writer is the app. EOF follows explicit quit, lost display, or hard exit.
    // An installer already accepted on that pipe finishes before either service stops.
    supervisor.close(ORDER);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_verified_desktop_can_adopt_the_running_supervisor() {
        let home = std::env::temp_dir().join(format!("tot-{}", uuid::Uuid::new_v4().simple()));
        let directory = home.join("supervisor");
        fs::create_dir_all(&directory).unwrap();
        let target = RelaunchTarget {
            instance_id: "original".into(),
            version: "1.2.3".into(),
            source_commit: "a".repeat(40),
        };
        let record = home.join("installation.json");
        fs::write(&record, serde_json::to_vec(&target).unwrap()).unwrap();
        let offer = Relaunch::prepare(&directory, target).unwrap();
        assert!(HostSession::adopt(&directory, "another").is_none());
        std::thread::scope(|scope| {
            let listener = scope.spawn(|| {
                let (mut reader, mut writer) = offer.accept(&directory, Duration::from_secs(3)).unwrap();
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(matches!(serde_json::from_str(&line), Ok(Operation::CancelRelaunch)));
                write_reply(&mut writer, Ok(())).unwrap();
            });
            let mut owner = HostSession::adopt(&directory, "original").unwrap();
            owner.request(Operation::CancelRelaunch).unwrap();
            listener.join().unwrap();
        });
        drop(offer);
        assert!(!directory.join(RELAUNCH_RECEIPT).exists());
        fs::remove_dir_all(home).unwrap();
    }
}
