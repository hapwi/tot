//! Fresh native setup. Blood owns store initialization, provider discovery,
//! service configuration and identity. Rune owns the private supervisor.
use super::{Client, Duration, Instant, Policy, supervisor::Supervisor};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::TcpListener;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::process::{Command, Stdio};

const MANIFEST: &str = "tot-host-release.json";
const BINARY: &str = "bin/tot-host";
const PRESERVE: &str =
    "Existing Tot host files were preserved. Fresh native setup requires an unused host directory.";

pub(super) fn bundled(root: &Path) -> bool {
    root.is_absolute()
        && [BINARY, MANIFEST].iter().all(|file| {
            root.join(file)
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
        })
}

fn sha(bytes: &[u8]) -> String {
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

fn copy_bundle(bundle: &Path, root: &Path) -> io::Result<Value> {
    fs::DirBuilder::new().mode(0o700).create(root)?;
    fs::DirBuilder::new().mode(0o700).create(root.join("bin"))?;
    let metadata = fs::read(bundle.join(MANIFEST))?;
    let release: Value = serde_json::from_slice(&metadata)?;
    let binary = fs::read(bundle.join(BINARY))?;
    if release["product"] != "Tot" || release["binarySha256"] != sha(&binary) {
        return Err(io::Error::other(
            "The native host binary does not match its release.",
        ));
    }
    write_new(&root.join(BINARY), &binary, 0o700)?;
    for name in ["LICENSE", "backend-LICENSE", "Blood-NOTICES.txt"] {
        write_new(&root.join(name), &fs::read(bundle.join(name))?, 0o600)?;
    }
    write_new(&root.join(MANIFEST), &metadata, 0o600)?;
    Ok(release)
}

fn verify(receipt: &Value, origin: &str) -> io::Result<()> {
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(io::Error::other)?;
    let deadline = Instant::now() + Duration::from_secs(15);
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

pub(super) fn setup(
    owner: &Supervisor,
    bundle: &Path,
    directory: &Path,
    home: &Path,
    path: &OsStr,
    port: u16,
) -> io::Result<()> {
    if !home.is_absolute() || !bundled(bundle) || !directory.symlink_metadata()?.is_dir() {
        return Err(io::Error::other(
            "Invalid native bundle or supervisor directory.",
        ));
    }
    let directory = directory.canonicalize()?;
    let base = directory
        .parent()
        .ok_or_else(|| io::Error::other(PRESERVE))?;
    let receipt_path = base.join("installation.json");
    let unit_path = directory.join("tot-local.service.json");
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".config"));
    let legacy = base.with_file_name("tot");
    for file in [
        receipt_path.clone(),
        unit_path.clone(),
        directory.join("tot-chat.service.json"),
        directory.join("tot-local.service.pid"),
        directory.join("tot-chat.service.pid"),
        base.join("host.env"),
        base.join("state"),
        base.join("releases"),
        config.join("systemd/user/tot-local.service"),
        config.join("systemd/user/tot-chat.service"),
        home.join("Library/LaunchAgents/com.hapwi.tot-host.plist"),
        home.join("Library/LaunchAgents/com.hapwi.tot-chat.plist"),
        legacy.join("tot.sqlite"),
        legacy.join("tot.sqlite-wal"),
    ] {
        match file.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            _ => return Err(io::Error::other(PRESERVE)),
        }
    }
    let codex = std::env::split_paths(path)
        .filter(|p| p.is_absolute())
        .map(|dir| dir.join("codex"))
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .ok_or_else(|| io::Error::other("Install Codex before setting up this native host."))?;
    let reservation = TcpListener::bind(("127.0.0.1", port))?;
    let port = reservation.local_addr()?.port();
    let origin = format!("http://127.0.0.1:{port}");
    let native = base.join("native");
    fs::DirBuilder::new().mode(0o700).create(&native)?;
    let root = native.join("host");
    let data = native.join("state");
    let staged = native.join("service.json");
    let pending = native.join("receipt.json");
    let result = (|| -> io::Result<(String, Value)> {
        let release = copy_bundle(bundle, &root)?;
        let mut prepare = Command::new(root.join(BINARY));
        prepare
            .current_dir(&root)
            .env_clear()
            .env("HOME", home)
            .env("PATH", path)
            .env("TOT_NATIVE_PREPARE", "1")
            .env("TOT_HOST_RELEASE", "1")
            .env("TOT_SUPERVISOR", &directory)
            .env("TOT_PORT", port.to_string())
            .env("TOT_BLOOD_CODEX", codex)
            .env("TOT_DATA_DIR", &data)
            .stdin(Stdio::null());
        for key in ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "SHELL"] {
            if let Some(value) = std::env::var_os(key) {
                prepare.env(key, value);
            }
        }
        let output = prepare.output()?;
        if !output.status.success() {
            return Err(io::Error::other(
                "Blood could not initialize the local stores and Codex catalog.",
            ));
        }
        let prepared: Value = serde_json::from_slice(&output.stdout)?;
        let receipt = &prepared["receipt"];
        let unit = prepared["unit"]
            .as_str()
            .ok_or_else(|| io::Error::other("Missing native service."))?;
        let spec: Value = serde_json::from_str(unit)?;
        if receipt["unitSha256"] != sha(unit.as_bytes())
            || receipt["origin"] != origin
            || receipt["version"] != release["version"]
            || receipt["sourceCommit"] != release["sourceCommit"]
            || receipt["root"] != json!(root)
            || receipt["dataDir"] != json!(data)
            || receipt["chatEnvironmentId"] != receipt["workerEnvironmentId"]
            || spec["cwd"] != json!(root)
            || spec["args"] != json!([root.join(BINARY)])
            || spec["environment"]["TOT_DATA_DIR"] != json!(data)
            || spec["environment"]["TOT_NATIVE_INSTANCE"] != receipt["instanceId"]
            || spec["environment"]["TOT_NATIVE_ENVIRONMENT"] != receipt["chatEnvironmentId"]
            || ["instanceId", "chatEnvironmentId"].iter().any(|&k| {
                receipt[k]
                    .as_str()
                    .is_none_or(|s| uuid::Uuid::parse_str(s).is_err())
            })
        {
            return Err(io::Error::other("Invalid native Tot service identity."));
        }
        write_new(&pending, &serde_json::to_vec_pretty(receipt)?, 0o600)?;
        write_new(&staged, unit.as_bytes(), 0o600)?;
        Ok((unit.to_owned(), receipt.clone()))
    })();
    let (unit, receipt) = result.inspect_err(|_| {
        // No service has seen this freshly reserved directory.
        let _ = fs::remove_dir_all(&native);
    })?;
    drop(reservation);
    let generation = owner.start_native_setup(&unit).map_err(io::Error::other)?;
    // Publish fully written files without replacing existing configuration.
    let result = verify(&receipt, &origin).and_then(|()| {
        fs::hard_link(&staged, &unit_path)?;
        if let Err(error) = fs::hard_link(&pending, &receipt_path) {
            use std::os::unix::fs::MetadataExt;
            if let (Ok(a), Ok(b)) = (staged.symlink_metadata(), unit_path.symlink_metadata()) {
                if (a.dev(), a.ino()) == (b.dev(), b.ino()) {
                    let _ = fs::remove_file(&unit_path);
                }
            }
            return Err(error);
        }
        Ok(())
    });
    if let Err(error) = result {
        // Preserve potentially accepted work for recovery.
        owner.stop_native_setup(generation);
        return Err(error);
    }
    let _ = fs::remove_file(pending);
    let _ = fs::remove_file(staged);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    #[test]
    #[ignore = "requires a staged Blood release and the offline Codex peer"]
    fn native_host_fresh_setup() {
        let bundle = PathBuf::from(std::env::var_os("TOT_TEST_BLOOD_BUNDLE").unwrap());
        let peer = PathBuf::from(std::env::var_os("TOT_TEST_CODEX_PEER").unwrap());
        let home = Path::new("/tmp").join(format!("tot-setup-{}", uuid::Uuid::new_v4().simple()));
        fs::DirBuilder::new().mode(0o700).create(&home).unwrap();
        let base = home.join("tot-host");
        let directory = base.join("supervisor");
        let owner = Supervisor::listen(directory.clone()).unwrap();
        let bin = home.join("bin");
        fs::create_dir(&bin).unwrap();
        symlink("/usr/bin/python3", bin.join("python3")).unwrap();
        symlink("/bin/false", bin.join("codex")).unwrap();
        let install = || setup(&owner, &bundle, &directory, &home, bin.as_os_str(), 0);
        let legacy = home.join("tot");
        fs::create_dir(&legacy).unwrap();
        fs::write(legacy.join("tot.sqlite"), b"preserve").unwrap();
        assert_eq!(install().unwrap_err().to_string(), PRESERVE);
        assert_eq!(fs::read(legacy.join("tot.sqlite")).unwrap(), b"preserve");
        fs::rename(&legacy, home.join("held")).unwrap();
        let corrupt = home.join("corrupt");
        copy_bundle(&bundle, &corrupt).unwrap();
        fs::write(corrupt.join(BINARY), b"invalid").unwrap();
        let error = setup(&owner, &corrupt, &directory, &home, bin.as_os_str(), 0).unwrap_err();
        assert!(error.to_string().contains("does not match"));
        assert!(!base.join("native").exists());
        assert!(install().unwrap_err().to_string().contains("Codex catalog"));
        assert!(!base.join("native").exists());
        assert!(!directory.join("tot-local.service.json").exists());
        assert!(!base.join("installation.json").exists());
        fs::remove_file(bin.join("codex")).unwrap();
        symlink(peer, bin.join("codex")).unwrap();
        install().unwrap();
        let receipt_path = base.join("installation.json");
        let unit = directory.join("tot-local.service.json");
        let receipt: Value = serde_json::from_slice(&fs::read(&receipt_path).unwrap()).unwrap();
        for file in [&receipt_path, &unit] {
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(receipt["unitSha256"], sha(&fs::read(&unit).unwrap()));
        assert_eq!(receipt["runtime"], "blood");
        assert_eq!(install().unwrap_err().to_string(), PRESERVE);
        let instance = receipt["instanceId"].as_str().unwrap();
        owner.prepare_native_quit(instance).unwrap().unwrap();
        owner.close(&["tot-local.service"]);

        // Reopen through the published unit with the original instance.
        let owner = Supervisor::listen(directory.clone()).unwrap();
        owner.start("tot-local.service").unwrap();
        verify(&receipt, receipt["origin"].as_str().unwrap()).unwrap();
        owner.prepare_native_quit(instance).unwrap().unwrap();
        owner.close(&["tot-local.service"]);
        let spec: Value = serde_json::from_slice(&fs::read(&unit).unwrap()).unwrap();
        let data = base.join("native/state");
        let host = data.join("tot-dev.sqlite");
        let run = || {
            Command::new(base.join("native/host/bin/tot-host"))
                .current_dir(base.join("native/host"))
                .env_clear()
                .envs(
                    spec["environment"]
                        .as_object()
                        .unwrap()
                        .iter()
                        .map(|(k, v)| (k, v.as_str().unwrap())),
                )
                .env("TOT_NATIVE_ENVIRONMENT", "different")
                .env("TOT_APP_SERVICE_LEASE", "1")
                .stdin(Stdio::piped())
                .output()
                .unwrap()
        };
        let mismatch = run();
        assert!(!mismatch.status.success() && mismatch.stdout.is_empty());
        fs::rename(&host, data.join("held")).unwrap();
        assert!(!run().status.success());
        assert!(!host.exists());
        fs::remove_dir_all(home).unwrap();
    }
}
