//! Blood prepares the release, database and identity. Rune owns the private
//! supervisor, validates the replacement and publishes the installation.
use crate::host_session::Change;
use tot_rune::HostUpdateInstallError;
#[path = "host_installation.rs"]
mod installation;
use super::{Client, Duration, Instant, Policy, supervisor::Supervisor};
pub(crate) use installation::service_for_start;
use installation::{Installed, UNIT};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::TcpListener;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const MANIFEST: &str = "tot-host-release.json";
const BINARY: &str = "bin/tot-host";
const UPDATE_SNAPSHOT: &str = "update-snapshot";
const PRESERVE: &str =
    "Existing Tot host files were preserved. Fresh native setup requires an unused host directory.";

pub(super) fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn write_new(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(mode)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

// Authenticate the executable before delegating any preparation to it.
// The new host checks platform, version policy, release and resource tree.
fn stage_bundle(
    bundle: &Path,
    root: &Path,
    old: Option<&Installed>,
    stable: bool,
) -> io::Result<Value> {
    let release = tot_rune::blood_host_release(bundle).map_err(io::Error::other)?;
    let binary = fs::read(bundle.join(BINARY))?;
    let hash = sha(&binary);
    if release["binarySha256"] != hash {
        return Err(io::Error::other(
            "The native host binary does not match its release.",
        ));
    }
    private_dir(root)?;
    private_dir(&root.join("bin"))?;
    write_new(&root.join(BINARY), &binary, 0o700)?;
    drop(binary);
    let mut copy = Command::new(root.join(BINARY));
    copy.current_dir(bundle)
        .env_clear()
        .env("TOT_HOST_RELEASE", "1")
        .env("TOT_NATIVE_STAGE", root)
        .env("TOT_NATIVE_SHA256", hash)
        .stdin(Stdio::null());
    if let Some(old) = old {
        copy.env("TOT_PREVIOUS_VERSION", string(&old.receipt, "version")?)
            .env("TOT_PREVIOUS_COMMIT", string(&old.receipt, "sourceCommit")?);
    }
    if stable {
        copy.env("TOT_STABLE_RETURN", "1");
    }
    let output = copy.output()?;
    if !output.status.success()
        || fs::read(root.join(MANIFEST))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .as_ref()
            != Some(&release)
    {
        return Err(io::Error::other(
            "Blood could not stage the selected host release. Check the version and package, then retry.",
        ));
    }
    Ok(release)
}

fn private_dir(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}

fn string<'a>(value: &'a Value, key: &str) -> io::Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| io::Error::other("Incomplete Tot host identity."))
}

fn verify(receipt: &Value, origin: &str) -> io::Result<()> {
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(io::Error::other)?;
    // Large imported stores need time for the first Blood startup and reconciliation.
    let deadline = Instant::now() + Duration::from_secs(75);
    loop {
        match client
            .get(format!("{origin}/api/machines?identity=1"))
            .header("Origin", origin)
            .send()
        {
            Err(err) if err.is_connect() && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Ok(response) if response.status().is_success() => {
                let info: Value = response.json().map_err(io::Error::other)?;
                if info["projectExecution"] == "tot"
                    && ["instanceId", "chatEnvironmentId", "workerEnvironmentId"]
                        .iter()
                        .all(|&key| info[key] == receipt[key])
                    && ["version", "sourceCommit"]
                        .iter()
                        .all(|&key| info["host"][key] == receipt[key])
                {
                    return Ok(());
                }
                return Err(io::Error::other(
                    "The supervised Tot host identity changed.",
                ));
            }
            _ => return Err(io::Error::other("The native Tot service did not start.")),
        }
    }
}

// Keep the link path: multi-call launchers dispatch on the name, and versioned
// installs replace the target on update.
fn find_provider_binary(name: &str, home: &Path, path: &OsStr) -> Option<std::path::PathBuf> {
    let is_exec = |p: &std::path::PathBuf| {
        p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    // Check ~/.local/bin first (common for user-installed CLIs)
    let local = home.join(".local/bin").join(name);
    if is_exec(&local) {
        return Some(local);
    }
    // Then search PATH
    std::env::split_paths(path)
        .filter(|p| p.is_absolute())
        .map(|dir| dir.join(name))
        .find(|p| is_exec(p))
        // GUI launches may omit the CLI installers' private bin directories.
        .or_else(|| {
            let dir = match name {
                "grok" => ".grok/bin",
                "opencode" => ".opencode/bin",
                _ => return None,
            };
            let candidate = home.join(dir).join(name);
            is_exec(&candidate).then_some(candidate)
        })
}

fn codex_version(codex: &std::path::Path, home: &Path, path: &OsStr) -> Option<(u32, u32, u32)> {
    let output = Command::new(codex)
        .arg("--version")
        .env_clear()
        .env("HOME", home)
        .env("PATH", path)
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&output.stdout);
    // Accept "0.177.3" or "codex 0.177.3"
    let ver = s.split_whitespace().last()?.to_owned();
    let mut parts = ver.splitn(3, '.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next()?.parse().ok()?;
    let patch: u32 = parts.next()?.trim_end().parse().ok()?;
    Some((major, minor, patch))
}

struct Candidate {
    slot: PathBuf,
    release: Value,
    old: Option<Installed>,
    reservation: Option<TcpListener>,
    port: u16,
    keep: bool,
}

impl Drop for Candidate {
    fn drop(&mut self) {
        if !self.keep {
            // This is a newly created, unpublished slot. It never contains
            // the active host's data, including during a Blood update.
            let _ = fs::remove_dir_all(&self.slot);
        }
    }
}

impl Candidate {
    fn stage(
        bundle: &Path,
        directory: &Path,
        home: &Path,
        port: u16,
        change: &Change,
        stable_return: bool,
    ) -> io::Result<Self> {
        if !home.is_absolute() || !directory.symlink_metadata()?.is_dir() {
            return Err(io::Error::other("Invalid supervisor folder."));
        }
        let base = directory
            .parent()
            .ok_or_else(|| io::Error::other(PRESERVE))?;
        let old = Installed::load(directory, change, home)?;
        let update = old.as_ref().is_some_and(|old| old.native);
        let port = old
            .as_ref()
            .and_then(|s| s.receipt["port"].as_u64())
            .map_or(port, |p| p as u16);
        let reservation = if update {
            None
        } else {
            Some(TcpListener::bind(("127.0.0.1", port)).map_err(|_| {
                io::Error::other(
                    "The Tot host port is in use. Quit the previous host and try again.",
                )
            })?)
        };
        let port = match &reservation {
            Some(listener) => listener.local_addr()?.port(),
            None => port,
        };
        let native = base.join("native");
        let slot = if update {
            if !native.symlink_metadata()?.is_dir() || native.canonicalize()? != native {
                return Err(io::Error::other(PRESERVE));
            }
            native.join(format!("update-{}", uuid::Uuid::new_v4().simple()))
        } else {
            native
        };
        if let Change::Migrate { receipt, .. } = change {
            // A killed copy can leave a private slot behind. Preserve it
            // separately only if it belongs to this exact import attempt.
            if slot.try_exists()? {
                if !slot.symlink_metadata()?.is_dir()
                    || slot.canonicalize()? != slot
                    || fs::read_to_string(slot.join("import.pending"))
                        .as_ref()
                        .ok()
                        != Some(receipt)
                {
                    return Err(io::Error::other(PRESERVE));
                }
                fs::rename(
                    &slot,
                    base.join(format!("unconfirmed-{}", uuid::Uuid::new_v4().simple())),
                )?;
            }
        }
        private_dir(&slot)?;
        let mut candidate = Self {
            slot,
            old,
            reservation,
            port,
            keep: false,
            release: Value::Null,
        };
        if let Change::Migrate { receipt, .. } = change {
            write_new(
                &candidate.slot.join("import.pending"),
                receipt.as_bytes(),
                0o600,
            )?;
        }
        let stable = stable_return || matches!(
            change,
            Change::Update {
                stable_return: true,
                ..
            }
        );
        candidate.release = stage_bundle(
            bundle,
            &candidate.slot.join("host"),
            candidate.old.as_ref(),
            stable,
        )?;
        if let Some(old) = &candidate.old {
            if old.native {
                private_dir(&candidate.slot.join(UPDATE_SNAPSHOT))?;
            }
            let previous = candidate.slot.join("previous");
            private_dir(&previous)?;
            write_new(&previous.join("installation.json"), &old.bytes, 0o600)?;
            write_new(&previous.join(UNIT), old.unit.as_bytes(), 0o600)?;
            if let Some(bytes) = &old.config {
                write_new(&previous.join("host.env"), bytes, 0o600)?;
            }
            old.unchanged(base)?;
        }
        Ok(candidate)
    }

    fn copy_old_data(&self, old: &Installed, home: &Path, path: &OsStr) -> io::Result<()> {
        let data = self.slot.join("state");
        private_dir(&data)?;
        let output = Command::new(self.slot.join("host").join(BINARY))
            .current_dir(&data)
            .env_clear()
            .env("HOME", home)
            .env("PATH", path)
            .env("TOT_UPGRADE_FROM", &old.data)
            .stdin(Stdio::null())
            .output()?;
        if !output.status.success() {
            let message = if String::from_utf8_lossy(&output.stderr).contains("Quit the running") {
                "Quit the previous Tot host and chat service before upgrading."
            } else {
                "Blood could not copy this installation. Check its data and free space. The original host is unchanged."
            };
            return Err(io::Error::other(message));
        }
        let report: Value = serde_json::from_slice(&output.stdout)?;
        if report["instance"] != old.receipt["instanceId"]
            || report["environment"] != old.receipt["chatEnvironmentId"]
        {
            return Err(io::Error::other(
                "The copied stores belong to a different host. The original installation was preserved.",
            ));
        }
        if report["skipped"] != 0 {
            return Err(io::Error::other(
                "Some photos could not be copied. Restore the missing files before upgrading.",
            ));
        }
        write_new(&self.slot.join("upgrade.json"), &output.stdout, 0o600)
    }

    fn prepare(&self, directory: &Path, home: &Path, path: &OsStr) -> io::Result<(String, Value)> {
        let root = self.slot.join("host");
        let data = directory.parent().unwrap().join("native/state");
        let origin = format!("http://127.0.0.1:{}", self.port);
        let mut prepare = Command::new(root.join(BINARY));
        prepare
            .current_dir(&root)
            .env_clear()
            .env("HOME", home)
            .env("PATH", path)
            .env("TOT_NATIVE_PREPARE", "1")
            .env("TOT_HOST_RELEASE", "1")
            .env("TOT_SUPERVISOR", directory)
            .env("TOT_PORT", self.port.to_string())
            .env("TOT_DATA_DIR", &data)
            .stdin(Stdio::null());
        for key in [
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "SHELL",
            "USER",
            "LOGNAME",
            "TOT_WEBHOOK_RELAY_WAKE_FILE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                prepare.env(key, value);
            }
        }
        if let Some(old) = &self.old {
            if old.native {
                prepare.env("TOT_NATIVE_BACKUP", self.slot.join(UPDATE_SNAPSHOT));
                if old.receipt["database"] == "tot.db" {
                    prepare.env("TOT_NATIVE_DATABASE", "tot.db");
                }
            } else {
                self.copy_old_data(old, home, path)?;
                if old.config.is_some() {
                    prepare.env("TOT_NATIVE_CONFIG", self.slot.join("previous/host.env"));
                }
            }
            prepare
                .env("TOT_NATIVE_INSTANCE", string(&old.receipt, "instanceId")?)
                .env(
                    "TOT_NATIVE_ENVIRONMENT",
                    string(&old.receipt, "chatEnvironmentId")?,
                );
            // Never source the old host's env file or run its program.
            let env = &old.spec["environment"];
            for key in [
                "XDG_CONFIG_HOME",
                "XDG_DATA_HOME",
                "CODEX_HOME",
                "TOT_PUBLIC_ORIGIN",
                "TOT_T3_PUBLIC_ENDPOINT",
                "TOT_APNS_TOPIC",
                "TOT_APNS_ENVIRONMENT",
                "TOT_APNS_CREDENTIALS_FILE",
                "TOT_WEBHOOK_RELAY_WAKE_FILE",
            ] {
                if let Some(value) = env[key].as_str() {
                    prepare.env(key, value);
                }
            }
        }
        for (tool, key) in [
            ("codex", "TOT_BLOOD_CODEX"),
            ("claude", "TOT_BLOOD_CLAUDE"),
            ("grok", "TOT_BLOOD_GROK"),
            ("opencode", "TOT_BLOOD_OPENCODE"),
            ("pi", "TOT_BLOOD_PI"),
            ("agy", "TOT_BLOOD_ANTIGRAVITY"),
        ] {
            let saved = self
                .old
                .as_ref()
                .and_then(|s| s.spec["environment"][key].as_str())
                .map(PathBuf::from)
                .filter(|p| p.is_absolute() && p.is_file());
            let Some(bin) = saved.or_else(|| find_provider_binary(tool, home, path)) else {
                if tool == "codex" && self.old.is_none() {
                    return Err(io::Error::other(
                        "Install Codex before setting up this native host.",
                    ));
                }
                continue;
            };
            if tool == "codex"
                && self.old.is_none()
                && codex_version(&bin, home, path).is_some_and(|v| v < (0, 177, 3))
            {
                return Err(io::Error::other(
                    "Install Codex 0.177.3 or later and try again.",
                ));
            }
            prepare.env(key, bin);
        }
        let output = prepare.output()?;
        if !output.status.success() {
            return Err(io::Error::other(if self.old.is_none() {
                "Blood could not initialize the local stores and Codex catalog."
            } else {
                "Blood could not validate and back up this host. The previous release is still selected."
            }));
        }
        let prepared: Value = serde_json::from_slice(&output.stdout)?;
        let mut receipt = prepared["receipt"].clone();
        let unit = string(&prepared, "unit")?;
        if receipt["unitSha256"] != sha(unit.as_bytes())
            || receipt["runtime"] != "blood"
            || receipt["origin"] != origin
            || receipt["version"] != self.release["version"]
            || receipt["sourceCommit"] != self.release["sourceCommit"]
            || receipt["root"] != json!(root)
            || receipt["dataDir"] != json!(data)
            || self.old.as_ref().is_some_and(|old| {
                ["instanceId", "chatEnvironmentId", "workerEnvironmentId"]
                    .iter()
                    .any(|&key| receipt[key] != old.receipt[key])
            })
        {
            return Err(io::Error::other("Invalid native Tot service identity."));
        }
        installation::validate_unit(directory, &receipt, unit, true)?;
        // Publish one record with its exact service. A crash cannot pair an
        // old receipt with a new command or expose a half-written service.
        receipt["nativeService"] = json!(unit);
        write_new(
            &self.slot.join("receipt.json"),
            &serde_json::to_vec_pretty(&receipt)?,
            0o600,
        )?;
        Ok((unit.to_owned(), receipt))
    }

    fn activate(
        &mut self,
        owner: &Supervisor,
        directory: &Path,
        home: &Path,
        path: &OsStr,
    ) -> io::Result<()> {
        let base = directory.parent().unwrap();
        let (unit, receipt) = self.prepare(directory, home, path)?;
        let origin = string(&receipt, "origin")?;
        drop(self.reservation.take());
        let generation = owner.start_native_setup(&unit).map_err(io::Error::other)?;
        // From here on, preserve any data the candidate might have accepted.
        self.keep = true;
        let result = verify(&receipt, origin).and_then(|()| {
            let pending = self.slot.join("receipt.json");
            let published = base.join("installation.json");
            if let Some(old) = &self.old {
                old.unchanged(base)?;
                fs::rename(&pending, &published)?;
                // The old service is inert, with its original bytes saved
                // beside the old receipt for manual recovery.
                if old.receipt.get("nativeService").is_none() {
                    let _ = fs::remove_file(directory.join(UNIT));
                }
                if !old.native {
                    let _ = fs::remove_file(self.slot.join("import.pending"));
                    let _ = fs::rename(
                        directory.join("tot-chat.service.json"),
                        self.slot.join("previous/tot-chat.service.json"),
                    );
                }
            } else {
                fs::hard_link(&pending, &published)?;
                let _ = fs::remove_file(pending);
            }
            // Keep recovery data until the verified host's receipt is durable.
            // Cleanup failures must never roll back a committed switch.
            if fs::File::open(base).and_then(|dir| dir.sync_all()).is_ok()
                && let Some(old) = &self.old
                && old.native
            {
                if receipt["database"] == "tot.db" && old.receipt["database"].is_null() {
                    let _ = archive_originals(&old.data, &self.slot.join("previous"));
                }
                let _ = fs::remove_dir_all(self.slot.join(UPDATE_SNAPSHOT));
            }
            Ok(())
        });
        if result.is_err() {
            owner.stop_native_setup(generation);
            if !self.old.as_ref().is_some_and(|o| o.native) {
                let _ = fs::rename(
                    &self.slot,
                    base.join(format!("unconfirmed-{}", uuid::Uuid::new_v4().simple())),
                );
            }
        }
        result
    }
}

pub(super) fn install(
    owner: &Supervisor,
    bundle: &Path,
    directory: &Path,
    home: &Path,
    path: &OsStr,
    port: u16,
    change: Change,
) -> Result<(), HostUpdateInstallError> {
    let error = |e: io::Error| HostUpdateInstallError::Failed(e.to_string());
    let directory = directory.canonicalize().map_err(error)?;
    if let Change::Update { instance, .. } = &change {
        owner.check_update_idle(instance)?;
    }
    let next = Candidate::stage(bundle, &directory, home, port, &change, false).map_err(error)?;
    replace(owner, &directory, home, path, next)
}

// Preserve the file and its journal together, in a new private directory.
fn move_store(data: &Path, destination: &Path, name: &str) -> io::Result<()> {
    for suffix in ["-journal", "-wal", "-shm", ""] {
        let file = format!("{name}{suffix}");
        let source = data.join(&file);
        match source.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Ok(info) if info.is_file() => fs::rename(source, destination.join(file))?,
            _ => return Err(io::Error::other(PRESERVE)),
        }
    }
    fs::File::open(destination)?.sync_all()
}

fn archive_originals(data: &Path, previous: &Path) -> io::Result<()> {
    let originals = previous.join("originals");
    private_dir(&originals)?;
    for name in [
        "tot-dev.sqlite",
        "tot-dev.execution.sqlite",
        "tot-dev.usage.sqlite",
    ] {
        move_store(data, &originals, name)?;
    }
    fs::remove_dir(data.join("tot.db.partial"))?;
    fs::File::open(data)?.sync_all()
}

// A failed candidate or a crash before publishing the new receipt leaves
// the old pair authoritative. Never reuse a candidate after the old host
// could have written more data. Keep it for recovery instead.
fn preserve_unconfirmed(old: &Installed) -> io::Result<()> {
    let data = &old.data;
    if !old.native || !old.receipt["database"].is_null() || !data.join("tot.db").try_exists()? {
        return Ok(());
    }
    if !data.join("tot.db.partial").symlink_metadata()?.is_dir()
        || !data.join("tot-dev.sqlite").symlink_metadata()?.is_file()
        || !data
            .join("tot-dev.execution.sqlite")
            .symlink_metadata()?
            .is_file()
    {
        return Err(io::Error::other(PRESERVE));
    }
    let destination = data.with_file_name(format!("unconfirmed-{}", uuid::Uuid::new_v4().simple()));
    private_dir(&destination)?;
    move_store(data, &destination, "tot.db")?;
    fs::File::open(data)?.sync_all()
}

fn replace(
    owner: &Supervisor,
    directory: &Path,
    home: &Path,
    path: &OsStr,
    mut next: Candidate,
) -> Result<(), HostUpdateInstallError> {
    let error = |e: io::Error| HostUpdateInstallError::Failed(e.to_string());
    let running = next
        .old
        .as_ref()
        .filter(|old| old.native)
        .and_then(|old| old.receipt["instanceId"].as_str());
    let _guard = owner.begin_change(running)?;
    if let Some(old) = &next.old {
        old.unchanged(directory.parent().unwrap()).map_err(error)?;
        preserve_unconfirmed(old).map_err(error)?;
    }
    if let Err(failure) = next.activate(owner, directory, home, path) {
        if let Some(old) = &next.old
            && old.native
        {
            old.unchanged(directory.parent().unwrap()).map_err(error)?;
            preserve_unconfirmed(old).map_err(error)?;
            let generation = owner.start_native_setup(&old.unit)?;
            if verify(&old.receipt, string(&old.receipt, "origin").map_err(error)?).is_err() {
                owner.stop_native_setup(generation);
                return Err("The replacement and the previous host both failed to start. Reopen Tot to retry with the previous release.".into());
            }
        }
        return Err(error(failure));
    }
    Ok(())
}

#[cfg(test)]
#[path = "native_host_tests.rs"]
mod tests;

// The old desktop holds the real supervisor lock until its update helper
// relaunches Rune. Give the verification process a separate, short-lived
// lease while preparing the permanent service for the real directory.
pub(super) fn bridge(
    bundle: &Path,
    directory: &Path,
    home: &Path,
    path: &OsStr,
    change: Change,
    stable_return: bool,
) -> Result<(), HostUpdateInstallError> {
    use crate::supervisor::{self, OWNER_STATUS};
    use std::sync::{Arc, atomic::AtomicBool};
    let error = |e: io::Error| HostUpdateInstallError::Failed(e.to_string());
    let service = |action, unit| {
        supervisor::service_request(directory, action, unit, Duration::from_secs(60))
            .map_err(|_| "Could not reach the previous Tot supervisor.")
    };
    let Change::Migrate { instance, .. } = &change else {
        return Err("Expected a previous Tot installation.".into());
    };
    let base = directory.parent().ok_or(PRESERVE)?;
    let old = Installed::load(directory, &change, home)
        .map_err(error)?
        .ok_or(PRESERVE)?;
    let root = Path::new(string(&old.receipt, "root").map_err(error)?);
    let installer = root.join("scripts/host-install.js");
    let node = root.join("bin/node");
    if !directory.join(UNIT).is_file()
        || ![&node, &installer]
            .iter()
            .all(|p| p.canonicalize().is_ok_and(|v| v == **p))
        || !fs::read_to_string(&installer).is_ok_and(|s| s.contains("--prepare-quit"))
    {
        return Err("This host needs the manual Upgrade this computer step.".into());
    }
    let owner = Supervisor::listen_owned(base.join("upgrade"), Arc::new(AtomicBool::new(true)))
        .map_err(|e| e.to_string())?;
    let result = (|| {
        if !service(OWNER_STATUS, "tot-local.service")? {
            return Err("The previous Tot host is no longer running.".into());
        }
        let chat_active = service("status", "tot-chat.service")?;
        old.unchanged(base).map_err(error)?;
        // The installed helper checks active turns before and after closing
        // intake. Never run a downloaded Node installer or force a busy quit.
        let quit = Command::new(node)
            .arg(installer)
            .args(["--prepare-quit", instance])
            .current_dir(root)
            .env_clear()
            .env("HOME", home)
            .env("PATH", path)
            .env("TOT_SUPERVISOR", directory)
            .envs(
                ["XDG_DATA_HOME", "XDG_CONFIG_HOME"]
                    .into_iter()
                    .filter_map(|key| {
                        old.spec["environment"][key]
                            .as_str()
                            .map(|value| (key, value))
                    }),
            )
            .stdin(Stdio::null())
            .output()
            .map_err(error)?;
        if !quit.status.success() {
            let reason = serde_json::from_slice::<String>(&quit.stdout)
                .unwrap_or_else(|_| "Could not verify that the previous host is idle.".into());
            if reason.contains("still working or waiting for a decision") {
                return Err(HostUpdateInstallError::WaitingForWork { reason });
            }
            return Err(reason.into());
        }
        let migrate = || {
            service("stop", "tot-chat.service")?;
            old.unchanged(base).map_err(error)?;
            let next = Candidate::stage(bundle, directory, home, 0, &change, stable_return)
                .map_err(error)?;
            service(OWNER_STATUS, "tot-local.service")?;
            replace(&owner, directory, home, path, next)
        };
        let result = migrate();
        if result.is_err() {
            old.unchanged(base).map_err(error)?;
            let chat = chat_active.then(|| service("start", "tot-chat.service"));
            service("start", "tot-local.service")?;
            chat.transpose()?;
        }
        result
    })();
    owner.close(&["tot-local.service"]);
    result
}
