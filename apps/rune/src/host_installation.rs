//! The service and receipt form one activation record. Read the previous
//! two-file format only after checking the recorded service hash.
use super::{BINARY, MANIFEST, sha};
use crate::host_session::Change;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const CHANGED: &str = "The installed host or its service changed. Your files were preserved.";
const STOP_OLD: &str = "Quit the old Tot app and disable its system service before upgrading. See resources/UPGRADE.md.";
pub(super) const UNIT: &str = "tot-local.service.json";

fn existing(path: &Path) -> bool {
    !matches!(fs::symlink_metadata(path), Err(e) if e.kind()==io::ErrorKind::NotFound)
}

fn read(path: &Path) -> io::Result<Vec<u8>> {
    if !path.symlink_metadata()?.is_file() || path.metadata()?.len() > 1024 * 1024 {
        return Err(io::Error::other(CHANGED));
    }
    fs::read(path)
}

fn config_snapshot(base: &Path) -> io::Result<Option<Vec<u8>>> {
    let path = base.join("host.env");
    existing(&path).then(|| read(&path)).transpose()
}

fn unit_text(directory: &Path, record: &Value) -> io::Result<String> {
    let text = match record.get("nativeService") {
        Some(Value::String(text)) => text.clone(),
        None => {
            let mut path = directory.join(UNIT);
            if record["runtime"] != "blood" && !existing(&path) {
                // A disabled launchd/systemd service can be parked by its owner.
                // Only the original receipt's exact unit is eligible for import.
                path = directory
                    .parent()
                    .ok_or_else(|| io::Error::other(CHANGED))?
                    .join("offline/host-service");
            }
            String::from_utf8(read(&path)?).map_err(|_| io::Error::other(CHANGED))?
        }
        _ => return Err(io::Error::other(CHANGED)),
    };
    if record["unitSha256"] != sha(text.as_bytes()) {
        return Err(io::Error::other(CHANGED));
    }
    Ok(text)
}

pub(crate) fn service_for_start(directory: &Path, unit: &str) -> Result<String, String> {
    if unit != "tot-local.service" {
        return Err("Unknown host service.".into());
    }
    let base = directory.parent().ok_or(CHANGED)?;
    let path = base.join("installation.json");
    // Low-level supervisor fixtures have no desktop installation.
    #[cfg(test)]
    if !directory.ends_with("supervisor") && !existing(&path) {
        return fs::read_to_string(directory.join(UNIT)).map_err(|_| CHANGED.into());
    }
    let bytes = read(&path).map_err(|_| CHANGED)?;
    let record: Value = serde_json::from_slice(&bytes).map_err(|_| CHANGED)?;
    if record["product"] != "Tot" || record["runtime"] != "blood" {
        return Err("Use Upgrade this computer to copy this host into Blood.".into());
    }
    let unit = unit_text(directory, &record).map_err(|_| CHANGED)?;
    validate_unit(directory, &record, &unit, true).map_err(|_| CHANGED)?;
    Ok(unit)
}

pub(super) fn validate_unit(
    directory: &Path,
    record: &Value,
    unit: &str,
    native: bool,
) -> io::Result<Value> {
    let root = Path::new(record["root"].as_str().unwrap_or_default());
    let port = record["port"]
        .as_u64()
        .filter(|n| (1..=65535).contains(n))
        .ok_or_else(|| io::Error::other(CHANGED))?;
    let base = directory
        .parent()
        .ok_or_else(|| io::Error::other(CHANGED))?;
    if !root.is_absolute()
        || root
            .components()
            .any(|p| p == std::path::Component::ParentDir)
        || record["product"] != "Tot"
        || record["origin"] != format!("http://127.0.0.1:{port}")
        || record["chatEnvironmentId"] != record["workerEnvironmentId"]
        || ["instanceId", "chatEnvironmentId"].iter().any(|&k| {
            record[k]
                .as_str()
                .is_none_or(|s| uuid::Uuid::parse_str(s).is_err())
        })
    {
        return Err(io::Error::other(CHANGED));
    }
    if !native && !existing(&directory.join(UNIT)) {
        if !root.starts_with(base.join("releases"))
            || !(unit.starts_with("# Tot released host service v1") || unit.contains("<plist"))
            || !unit.contains("/bin/node")
            || !unit.contains("/src/server.ts")
        {
            return Err(io::Error::other(CHANGED));
        }
        // Never parse or execute a retired service file. Only use the
        // configuration recorded separately by the original installer.
        return Ok(json!({"environment":record["environment"]}));
    }
    let spec: Value = serde_json::from_str(unit)?;
    let env = &spec["environment"];
    if spec["cwd"] != json!(root)
        || env["TOT_DATA_DIR"] != record["dataDir"]
        || env["TOT_PORT"] != port.to_string()
        || env["TOT_HOST_RELEASE"] != "1"
        || env["TOT_SUPERVISOR"] != json!(directory)
    {
        return Err(io::Error::other(CHANGED));
    }
    if native {
        if !root.starts_with(base.join("native"))
            || spec["args"] != json!([root.join(BINARY)])
            || env["TOT_NATIVE_INSTANCE"] != record["instanceId"]
            || env["TOT_NATIVE_ENVIRONMENT"] != record["chatEnvironmentId"]
            || env["TOT_NATIVE_DATABASE"] != record["database"]
            || (!record["database"].is_null() && record["database"] != "tot.db")
            || record["dataDir"] != json!(base.join("native/state"))
        {
            return Err(io::Error::other(CHANGED));
        }
    } else if !root.starts_with(base.join("releases"))
        || !["src/server.ts", "src/server.js"].iter().any(|entry| {
            spec["args"] == json!([
                root.join("bin/node"),
                format!("--env-file-if-exists={}", base.join("host.env").display()),
                root.join(entry)
            ])
        })
    {
        return Err(io::Error::other(CHANGED));
    }
    Ok(spec)
}

pub(super) struct Installed {
    pub bytes: Vec<u8>,
    pub config: Option<Vec<u8>>,
    pub receipt: Value,
    pub unit: String,
    pub spec: Value,
    pub data: PathBuf,
    pub native: bool,
}

impl Installed {
    pub fn load(directory: &Path, change: &Change, home: &Path) -> io::Result<Option<Self>> {
        let base = directory
            .parent()
            .ok_or_else(|| io::Error::other(CHANGED))?;
        let native = matches!(change, Change::Update { .. });
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".config"));
        let system = [
            config.join("systemd/user/tot-local.service"),
            config.join("systemd/user/tot-chat.service"),
            home.join("Library/LaunchAgents/com.hapwi.tot-host.plist"),
            home.join("Library/LaunchAgents/com.hapwi.tot-chat.plist"),
        ];
        if !native && system.iter().any(|file| existing(file)) {
            return Err(io::Error::other(STOP_OLD));
        }
        let path = base.join("installation.json");
        let (expected, digest) = match change {
            Change::Setup => {
                for file in [
                    path,
                    directory.join(UNIT),
                    directory.join("tot-chat.service.json"),
                    directory.join("tot-local.service.pid"),
                    directory.join("tot-chat.service.pid"),
                    base.join("host.env"),
                    base.join("state"),
                    base.join("native"),
                    base.join("releases"),
                    base.with_file_name("tot").join("tot.sqlite"),
                    base.with_file_name("tot").join("tot.sqlite-wal"),
                ] {
                    if existing(&file) {
                        return Err(io::Error::other(super::PRESERVE));
                    }
                }
                return Ok(None);
            }
            Change::Migrate { instance, receipt }
            | Change::Update {
                instance, receipt, ..
            } => (instance, receipt),
        };
        let bytes = read(&path)?;
        let receipt: Value = serde_json::from_slice(&bytes)?;
        if sha(&bytes) != *digest
            || receipt["instanceId"] != *expected
            || (native && receipt["runtime"] != "blood")
            || (!native && !receipt["runtime"].is_null() && receipt["runtime"] != "node")
        {
            return Err(io::Error::other(CHANGED));
        }
        let unit = unit_text(directory, &receipt)?;
        let spec = validate_unit(directory, &receipt, &unit, native)?;
        let data = PathBuf::from(
            receipt["dataDir"]
                .as_str()
                .ok_or_else(|| io::Error::other(CHANGED))?,
        );
        if !data.is_absolute() || data.canonicalize()? != data || !data.symlink_metadata()?.is_dir()
        {
            return Err(io::Error::other(CHANGED));
        }
        if !native && !data.join("tot.sqlite").symlink_metadata()?.is_file() {
            return Err(io::Error::other(super::PRESERVE));
        }
        let root = Path::new(
            receipt["root"]
                .as_str()
                .ok_or_else(|| io::Error::other(CHANGED))?,
        );
        let prior: Value = serde_json::from_slice(&read(&root.join(MANIFEST))?)?;
        if prior["version"] != receipt["version"]
            || prior["sourceCommit"] != receipt["sourceCommit"]
            || root.canonicalize()? != root
            || (existing(&directory.join(UNIT)) || native)
                && spec["environment"]["HOME"] != json!(home)
        {
            return Err(io::Error::other(CHANGED));
        }
        Ok(Some(Self {
            bytes,
            config: if native { None } else { config_snapshot(base)? },
            receipt,
            unit,
            spec,
            data,
            native,
        }))
    }

    pub fn unchanged(&self, base: &Path) -> io::Result<()> {
        if read(&base.join("installation.json"))? != self.bytes
            || (!self.native && config_snapshot(base)? != self.config)
            || unit_text(&base.join("supervisor"), &self.receipt)? != self.unit
        {
            return Err(io::Error::other(CHANGED));
        }
        Ok(())
    }
}
