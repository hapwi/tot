use super::self_update::{
    AssetNames, MAX_ARCHIVE_BYTES, MAX_METADATA_BYTES, TargetPlatform, appimage_asset_name,
    asset_names, direct_cdn_client, is_sha256_hex, parse_stable_version,
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UpdateChannel {
    #[default]
    Stable,
    Latest,
}

impl UpdateChannel {
    pub fn load(dir: &Path) -> Self {
        match fs::read_to_string(dir.join("channel")).as_deref() {
            Ok("latest") => Self::Latest,
            Ok("stable") => Self::Stable,
            _ if installed_build().channel == "snapshot" => Self::Latest,
            _ => Self::Stable,
        }
    }

    pub fn save(self, dir: &Path) -> Result<(), String> {
        save(
            dir,
            "channel",
            if self == Self::Latest {
                b"latest"
            } else {
                b"stable"
            },
        )
    }
}

fn save(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    super::self_update::create_private_dir(dir)?;
    let path = dir.join(format!(".{name}-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .mode(0o600)
            .write(true)
            .create_new(true)
            .open(&path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&path, dir.join(name))
    })();
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result.map_err(|_| "Could not save desktop update settings.".into())
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledBuild {
    pub channel: String,
    pub source_commit: String,
    pub sequence: Option<u64>,
    pub source_dirty: bool,
}

pub fn installed_build() -> InstalledBuild {
    option_env!("TOT_DESKTOP_BUILD_IDENTITY")
        .and_then(|value| serde_json::from_str(value).ok())
        .unwrap_or_default()
}

pub(super) fn running_snapshot() -> bool {
    let build = installed_build();
    build.channel == "snapshot" && !build.source_dirty && is_commit(&build.source_commit)
}

#[derive(Deserialize, Serialize)]
struct SnapshotLabel {
    issued_at: u64,
    stable_version: Option<String>,
}

pub(super) fn save_label(dir: &Path, snapshot: &Snapshot, stable_version: Option<&str>) {
    let name = format!("snapshot-label-{}", snapshot.source_commit);
    let label = SnapshotLabel { issued_at: snapshot.issued_at, stable_version: stable_version.map(str::to_owned) };
    if let Ok(bytes) = serde_json::to_vec(&label)
        && fs::read(dir.join(&name)).as_deref().ok() != Some(bytes.as_slice())
    {
        let _ = save(dir, &name, &bytes);
    }
}

pub(super) fn load_label(dir: &Path, commit: &str) -> Option<String> {
    if !is_commit(commit) { return None; }
    let label: SnapshotLabel = serde_json::from_slice(&fs::read(dir.join(format!("snapshot-label-{commit}"))).ok()?).ok()?;
    Some(super::update_notes::latest_label(label.stable_version.as_deref(), label.issued_at))
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Snapshot {
    schema_version: u32,
    channel: String,
    source_repository: String,
    source_branch: String,
    pub source_commit: String,
    pub version: String,
    pub sequence: u64,
    target: String,
    pub(super) issued_at: u64,
    pub expires_at: u64,
    pub assets: SnapshotAssets,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SnapshotAssets {
    pub manifest: SnapshotAsset,
    pub archive: SnapshotAsset,
    pub app_image: Option<SnapshotAsset>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct SnapshotAsset {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignedSnapshot {
    payload: String,
    signature: String,
}

pub fn configured() -> bool {
    feed_base().is_ok() && verifier().is_ok()
}

pub(super) fn feed_base() -> Result<Url, String> {
    option_env!("TOT_SNAPSHOT_BASE_URL")
        .and_then(|value| Url::parse(value).ok())
        .filter(|url| {
            url.scheme() == "https"
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path().ends_with('/')
        })
        .ok_or_else(|| "Latest is not configured in this Tot build.".into())
}

pub(super) fn verifier() -> Result<VerifyingKey, String> {
    option_env!("TOT_SNAPSHOT_PUBLIC_KEY")
        .and_then(|value| URL_SAFE_NO_PAD.decode(value).ok())
        .and_then(|bytes| bytes.try_into().ok())
        .and_then(|bytes| VerifyingKey::from_bytes(&bytes).ok())
        .filter(|key| !key.is_weak())
        .ok_or_else(|| "Latest is not configured in this Tot build.".into())
}

pub fn is_commit(value: &str) -> bool {
    value.len() == 40
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Snapshot {
    pub fn url(&self, name: &str) -> Result<Url, String> {
        self.asset_url(&feed_base()?, name)
    }

    pub(super) fn asset_url(&self, base: &Url, name: &str) -> Result<Url, String> {
        base.join(&format!(
            "snapshots/{}-{}/{name}",
            self.sequence, self.source_commit
        ))
        .map_err(|_| "Could not resolve the Latest snapshot asset.".into())
    }

    pub fn asset(&self, name: &str) -> Option<&SnapshotAsset> {
        [&self.assets.manifest, &self.assets.archive]
            .into_iter()
            .chain(self.assets.app_image.iter())
            .find(|asset| asset.name == name)
    }

    pub(super) fn newer_than(&self, installed: &InstalledBuild, version: &str) -> bool {
        let same_commit = !installed.source_dirty && installed.source_commit == self.source_commit;
        !same_commit
            && installed
                .sequence
                .is_none_or(|sequence| self.sequence > sequence)
            && parse_stable_version(&self.version) >= parse_stable_version(version)
    }
}

fn verify(
    envelope: &[u8],
    key: &VerifyingKey,
    platform: TargetPlatform,
    now: u64,
) -> Result<Snapshot, String> {
    let invalid = || "The Latest feed contains an invalid snapshot.".to_owned();
    let envelope: SignedSnapshot = serde_json::from_slice(envelope).map_err(|_| invalid())?;
    let bytes = STANDARD.decode(envelope.payload).map_err(|_| invalid())?;
    let signature = STANDARD
        .decode(envelope.signature)
        .ok()
        .and_then(|bytes| Signature::from_slice(&bytes).ok())
        .ok_or_else(invalid)?;
    key.verify_strict(&bytes, &signature)
        .map_err(|_| "The Latest feed signature could not be verified.".to_owned())?;
    let snapshot: Snapshot = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if snapshot.schema_version != 1
        || snapshot.channel != "snapshot"
        || snapshot.source_repository != "hapwi/tot"
        || snapshot.source_branch != "main"
        || Some(snapshot.target.as_str()) != platform.target_slug()
        || !is_commit(&snapshot.source_commit)
        || parse_stable_version(&snapshot.version).is_none()
        || snapshot.sequence == 0
        || snapshot.sequence > 9_007_199_254_740_991
    {
        return Err(invalid());
    }
    if snapshot.issued_at > now.saturating_add(300)
        || snapshot.expires_at <= now
        || snapshot.expires_at <= snapshot.issued_at
        || snapshot.expires_at - snapshot.issued_at > 7 * 86_400
    {
        return Err("The Latest feed expired or this computer’s clock is out of sync.".into());
    }
    let AssetNames {
        manifest, archive, ..
    } = asset_names(&snapshot.version, platform)?;
    let valid_asset = |asset: &SnapshotAsset, name: &str, limit: u64| {
        asset.name == name && asset.size > 0 && asset.size <= limit && is_sha256_hex(&asset.sha256)
    };
    if !valid_asset(&snapshot.assets.manifest, &manifest, MAX_METADATA_BYTES)
        || !valid_asset(&snapshot.assets.archive, &archive, MAX_ARCHIVE_BYTES)
        || !match (platform, &snapshot.assets.app_image) {
            (TargetPlatform::LinuxX64, Some(asset)) => valid_asset(
                asset,
                &appimage_asset_name(&snapshot.version),
                MAX_ARCHIVE_BYTES,
            ),
            (TargetPlatform::DarwinArm64, None) => true,
            _ => false,
        }
    {
        return Err(invalid());
    }
    Ok(snapshot)
}

#[derive(Deserialize, Serialize)]
struct Floor {
    sequence: u64,
    commit: String,
}

impl Floor {
    fn accepts(&self, snapshot: &Snapshot) -> bool {
        snapshot.sequence > self.sequence
            || (snapshot.sequence == self.sequence && snapshot.source_commit == self.commit)
    }
}

pub(super) fn record_snapshot(dir: &Path, snapshot: &Snapshot) -> Result<(), String> {
    super::self_update::create_private_dir(dir)?;
    // Serialize the floor read and atomic replacement across concurrent local windows.
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("snapshot-floor.lock"))
        .map_err(|_| "Could not open the Latest history lock.")?;
    lock.lock()
        .map_err(|_| "Could not lock the Latest update history.")?;
    match fs::read(dir.join("snapshot-floor")) {
        Ok(bytes) => {
            let floor: Floor = serde_json::from_slice(&bytes)
                .map_err(|_| "Could not read the Latest update history.")?;
            if !floor.accepts(snapshot) {
                return Err(
                    "The Latest feed moved backwards. Tot kept the last verified snapshot.".into(),
                );
            }
            if floor.sequence == snapshot.sequence {
                return Ok(());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Could not read the Latest update history.".into()),
    }
    let floor = Floor {
        sequence: snapshot.sequence,
        commit: snapshot.source_commit.clone(),
    };
    let bytes =
        serde_json::to_vec(&floor).map_err(|_| "Could not record Latest update history.")?;
    save(dir, "snapshot-floor", &bytes)
}

pub(super) fn check(
    platform: TargetPlatform,
    app_image: bool,
    dir: &Path,
    version: &str,
) -> Result<Option<Snapshot>, String> {
    check_feed(
        &feed_base()?,
        &verifier()?,
        platform,
        app_image,
        dir,
        version,
        &installed_build(),
    )
}

fn check_feed(
    base: &Url,
    key: &VerifyingKey,
    platform: TargetPlatform,
    app_image: bool,
    dir: &Path,
    version: &str,
    installed: &InstalledBuild,
) -> Result<Option<Snapshot>, String> {
    let target = platform
        .target_slug()
        .ok_or("Latest is not available on this platform.")?;
    let http = direct_cdn_client()?;
    let response = http
        .get(
            base.join(&format!("latest-{target}.json"))
                .map_err(|_| "Could not resolve the Latest feed URL.")?,
        )
        .timeout(Duration::from_secs(12))
        .header("cache-control", "no-store")
        .send()
        .map_err(|_| "Could not reach the Latest feed.")?;
    if !response.status().is_success() {
        return Err("No verified Latest snapshot is available for this platform.".into());
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_METADATA_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the Latest feed.")?;
    if bytes.len() as u64 > MAX_METADATA_BYTES {
        return Err("The Latest feed exceeds Tot’s size limit.".into());
    }
    let snapshot = verify(&bytes, key, platform, now_seconds())?;
    if !snapshot.newer_than(installed, version) {
        return Ok(None);
    }
    let payload = if app_image {
        snapshot
            .assets
            .app_image
            .as_ref()
            .ok_or("Latest has no AppImage for this computer.")?
    } else {
        &snapshot.assets.archive
    };
    for asset in [&snapshot.assets.manifest, payload] {
        let response = http
            .head(snapshot.asset_url(base, &asset.name)?)
            .timeout(Duration::from_secs(12))
            .header("cache-control", "no-store")
            .send()
            .map_err(|_| "Could not confirm that the Latest package is available.")?;
        if !response.status().is_success()
            || response
                .headers()
                .get("content-length")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok())
                != Some(asset.size)
        {
            return Err("The verified Latest package is not available to download.".into());
        }
    }
    record_snapshot(dir, &snapshot)?;
    Ok(Some(snapshot))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::{Value, json};

    fn payload(now: u64) -> Value {
        let asset = |name: &str| json!({ "name": name, "size": 4, "sha256": "a".repeat(64) });
        json!({
            "schemaVersion": 1, "channel": "snapshot", "sourceRepository": "hapwi/tot",
            "sourceBranch": "main", "sourceCommit": "a".repeat(40), "sequence": 50,
            "version": "1.11.4", "target": "linux-x64",
            "issuedAt": now, "expiresAt": now + 60,
            "assets": {
                "manifest": asset("Tot-1.11.4-linux-x64.manifest.json"),
                "archive": asset("Tot-1.11.4-linux-x64.zip"),
                "appImage": asset("Tot-1.11.4-linux-x64.AppImage")
            }
        })
    }

    fn signed(payload: &Value, key: &SigningKey) -> Vec<u8> {
        let bytes = serde_json::to_vec(payload).unwrap();
        serde_json::to_vec(&json!({
            "payload": STANDARD.encode(&bytes),
            "signature": STANDARD.encode(key.sign(&bytes).to_bytes()),
        }))
        .unwrap()
    }

    #[test]
    fn latest_verifies_signature_target_expiry_and_exact_installable_asset_names() {
        let key = SigningKey::from_bytes(&[23; 32]);
        let platform = TargetPlatform::LinuxX64;
        let verifier = key.verifying_key();
        let data = signed(&payload(1000), &key);
        let snapshot = verify(&data, &verifier, platform, 1020).unwrap();
        assert_eq!(snapshot.source_commit, "a".repeat(40));
        assert!(
            verify(
                &data,
                &SigningKey::from_bytes(&[27; 32]).verifying_key(),
                platform,
                1020
            )
            .is_err()
        );
        assert!(verify(&data, &verifier, TargetPlatform::DarwinArm64, 1020).is_err());
        assert!(verify(&data, &verifier, platform, 1060).is_err());
        let mut invalid = payload(1000);
        invalid["assets"]["appImage"]["name"] = json!("../unrelated.AppImage");
        assert!(verify(&signed(&invalid, &key), &verifier, platform, 1020).is_err());
    }

    #[test]
    fn latest_compares_same_version_commits_and_never_rewinds_the_seen_platform() {
        let key = SigningKey::from_bytes(&[23; 32]);
        let snapshot = verify(
            &signed(&payload(1000), &key),
            &key.verifying_key(),
            TargetPlatform::LinuxX64,
            1020,
        )
        .unwrap();
        let mut installed = InstalledBuild {
            source_commit: "b".repeat(40),
            sequence: Some(49),
            ..Default::default()
        };
        assert!(snapshot.newer_than(&installed, "1.11.4"));
        assert!(!snapshot.newer_than(&installed, "1.11.5"));
        installed.sequence = Some(51);
        assert!(!snapshot.newer_than(&installed, "1.11.4"));
        installed.sequence = None;
        installed.source_commit = snapshot.source_commit.clone();
        assert!(!snapshot.newer_than(&installed, "1.11.4"));

        let dir = std::env::temp_dir().join(format!("tot-latest-floor-{}", uuid::Uuid::new_v4()));
        record_snapshot(&dir, &snapshot).unwrap();
        record_snapshot(&dir, &snapshot).unwrap();
        let mut replay = snapshot;
        replay.sequence -= 1;
        assert!(
            record_snapshot(&dir, &replay)
                .unwrap_err()
                .contains("backwards")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn latest_does_not_offer_a_signed_snapshot_before_the_payload_exists() {
        use super::super::tests::spawn_disposable_http;
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        let published = Arc::new(AtomicBool::new(false));
        let available = Arc::clone(&published);
        let key = SigningKey::from_bytes(&[23; 32]);
        let bytes = String::from_utf8(signed(&payload(now_seconds()), &key)).unwrap();
        let (url, server) = spawn_disposable_http(move |method, path, _| {
            if method == "GET" && path == "/latest-linux-x64.json" {
                (200, bytes.clone())
            } else if method == "HEAD"
                && path.starts_with(&format!(
                    "/snapshots/50-{}/Tot-1.11.4-linux-x64.",
                    "a".repeat(40)
                ))
            {
                if path.ends_with(".manifest.json") || available.load(Ordering::SeqCst) {
                    (200, "size".into())
                } else {
                    (404, String::new())
                }
            } else {
                (404, String::new())
            }
        });
        let dir =
            std::env::temp_dir().join(format!("tot-latest-availability-{}", uuid::Uuid::new_v4()));
        let base = Url::parse(&url).unwrap();
        let check = || {
            check_feed(
                &base,
                &key.verifying_key(),
                TargetPlatform::LinuxX64,
                true,
                &dir,
                "1.11.4",
                &InstalledBuild::default(),
            )
        };
        assert!(check().unwrap_err().contains("not available to download"));
        assert!(!dir.exists());
        published.store(true, Ordering::SeqCst);
        assert_eq!(check().unwrap().unwrap().source_commit, "a".repeat(40));
        direct_cdn_client()
            .unwrap()
            .get(format!("{url}/__shutdown"))
            .send()
            .unwrap();
        server.join().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
}
