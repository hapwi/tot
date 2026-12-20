use super::self_update::{
    AssetNames, MAX_ARCHIVE_BYTES, MAX_METADATA_BYTES, TargetPlatform, appimage_asset_name,
    asset_names, direct_cdn_client, hex_lower, is_sha256_hex, parse_stable_version, validate_release_download_url,
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::{StatusCode, Url, blocking::Client, header::LOCATION};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const GITHUB_FEED_BASE: &str = "https://raw.githubusercontent.com/hapwi/tot-releases/latest-feed/";
const GITHUB_ASSETS_BASE: &str = "https://github.com/hapwi/tot-releases/releases/download/";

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
    pub(super) latest_preview: Option<LatestPreview>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct LatestPreview {
    next_stable: String,
    built_at: u64,
}

impl LatestPreview {
    pub(super) fn label_parts(&self, package_version: &str) -> Option<(&str, u64)> {
        let next = parse_stable_version(&self.next_stable)?;
        let package = parse_stable_version(package_version)?;
        (next > package && (1..=253_402_300_799).contains(&self.built_at))
            .then_some((&self.next_stable, self.built_at))
    }
}

pub fn installed_build() -> InstalledBuild {
    let identity = option_env!("TOT_DESKTOP_BUILD_IDENTITY");
    #[cfg(test)]
    let identity = TEST_INSTALLED_BUILD.get().or(identity);
    identity.and_then(|value| serde_json::from_str(value).ok()).unwrap_or_default()
}

#[cfg(test)]
thread_local! {
    static TEST_INSTALLED_BUILD: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
pub(super) fn with_installed_build_for_test<R>(identity: &'static str, action: impl FnOnce() -> R) -> R {
    struct Reset(Option<&'static str>);
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_INSTALLED_BUILD.set(self.0);
        }
    }
    let _reset = Reset(TEST_INSTALLED_BUILD.replace(Some(identity)));
    action()
}

pub(super) fn running_snapshot() -> bool {
    let build = installed_build();
    build.channel == "snapshot" && !build.source_dirty && is_commit(&build.source_commit)
}

#[derive(Deserialize, Serialize)]
struct SnapshotLabel {
    issued_at: u64,
}

pub(super) fn save_issued_at(dir: &Path, snapshot: &Snapshot) {
    let name = format!("snapshot-label-{}", snapshot.source_commit);
    let label = SnapshotLabel { issued_at: snapshot.issued_at };
    if load_issued_at(dir, &snapshot.source_commit).is_none()
        && let Ok(bytes) = serde_json::to_vec(&label)
    {
        let _ = save(dir, &name, &bytes);
    }
}

pub(super) fn load_issued_at(dir: &Path, commit: &str) -> Option<u64> {
    if !is_commit(commit) { return None; }
    let label: SnapshotLabel = serde_json::from_slice(&fs::read(dir.join(format!("snapshot-label-{commit}"))).ok()?).ok()?;
    Some(label.issued_at)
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
    // This hint is read from the authenticated manifest, never the v1 signed pointer.
    #[serde(skip)]
    latest_preview: Option<LatestPreview>,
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

fn safe_asset_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 255 && !name.starts_with('.')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn official_github_asset_url(url: &Url) -> bool {
    let Some(path) = url.as_str().strip_prefix(GITHUB_ASSETS_BASE) else { return false };
    let Some((tag, name)) = path.split_once('/') else { return false };
    let Some((sequence, identity)) = tag.strip_prefix("snapshot-").and_then(|tag| tag.split_once('-')) else {
        return false;
    };
    let Some((commit, target)) = identity.split_once('-') else { return false };
    sequence.parse::<u64>().is_ok_and(|number| number > 0 && number.to_string() == sequence)
        && is_commit(commit)
        && matches!(target, "linux-x64" | "darwin-arm64")
        && safe_asset_name(name)
        && url.query().is_none()
        && url.fragment().is_none()
}

fn github_asset_redirect(base: &Url, from: &Url, location: &str) -> Result<Url, String> {
    if base.as_str() != GITHUB_FEED_BASE || !official_github_asset_url(from) {
        return Err("The Latest package attempted an unexpected redirect.".into());
    }
    let url = validate_release_download_url(location, None)?;
    if url.fragment().is_some() {
        return Err("Invalid GitHub release download URL.".into());
    }
    Ok(url)
}

impl Snapshot {
    pub(super) fn display_version(&self, original_stamp: u64) -> String {
        let (version, stamp) = self.latest_preview.as_ref().and_then(|preview| preview.label_parts(&self.version))
            .unwrap_or((&self.version, original_stamp));
        super::update_notes::latest_display_label(Some(version), Some(self.sequence), &self.source_commit, Some(stamp))
    }

    #[cfg(test)]
    pub(super) fn with_preview_manifest_for_test(mut self, bytes: &[u8]) -> Self {
        self.latest_preview = self.preview_from_manifest(bytes);
        self
    }

    fn preview_from_manifest(&self, bytes: &[u8]) -> Option<LatestPreview> {
        let asset = &self.assets.manifest;
        if bytes.len() as u64 != asset.size || asset.size > MAX_METADATA_BYTES
            || hex_lower(&Sha256::digest(bytes)) != asset.sha256
        {
            return None;
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PreviewManifest<'a> {
            schema_version: u64,
            shell: &'a str,
            channel: &'a str,
            version: &'a str,
            source_repository: &'a str,
            source_branch: &'a str,
            source_commit: &'a str,
            sequence: u64,
            platform: &'a str,
            arch: &'a str,
            latest_preview: Option<LatestPreview>,
        }
        let manifest: PreviewManifest<'_> = serde_json::from_slice(bytes).ok()?;
        let (platform, arch) = self.target.split_once('-')?;
        if manifest.schema_version != 1 || manifest.shell != "rune-native"
            || manifest.channel != self.channel || manifest.version != self.version
            || manifest.source_repository != self.source_repository || manifest.source_branch != self.source_branch
            || manifest.source_commit != self.source_commit || manifest.sequence != self.sequence
            || manifest.platform != platform || manifest.arch != arch
        {
            return None;
        }
        manifest.latest_preview.filter(|preview| {
            preview.label_parts(&self.version).is_some() && preview.built_at <= self.issued_at
        })
    }

    fn asset_url(&self, base: &Url, name: &str) -> Result<Url, String> {
        if !safe_asset_name(name) {
            return Err("Invalid Latest snapshot asset name.".into());
        }
        if base.as_str() == GITHUB_FEED_BASE {
            let url = Url::parse(&format!(
                "{GITHUB_ASSETS_BASE}snapshot-{}-{}-{}/{name}",
                self.sequence, self.source_commit, self.target
            ))
            .map_err(|_| "Could not resolve the GitHub Latest snapshot asset.".to_owned())?;
            return official_github_asset_url(&url)
                .then_some(url)
                .ok_or_else(|| "Invalid GitHub Latest snapshot asset.".into());
        }
        base.join(&format!("snapshots/{}-{}/{name}", self.sequence, self.source_commit))
            .map_err(|_| "Could not resolve the Latest snapshot asset.".into())
    }

    pub(super) fn download_url(
        &self, http: &Client, name: &str, timeout: Duration,
    ) -> Result<Url, String> {
        self.resolve_asset_url(&feed_base()?, http, name, timeout)
    }

    fn resolve_asset_url(
        &self, base: &Url, http: &Client, name: &str, timeout: Duration,
    ) -> Result<Url, String> {
        let url = self.asset_url(base, name)?;
        if base.as_str() != GITHUB_FEED_BASE {
            // The legacy transport still requires every response to come directly from its base.
            return Ok(url);
        }
        let response = http.head(url.clone()).timeout(timeout)
            .header("cache-control", "no-store")
            .header("Accept-Encoding", "identity")
            .send()
            .map_err(|_| "Could not reach the GitHub Latest release.")?;
        match response.status() {
            StatusCode::MOVED_PERMANENTLY | StatusCode::FOUND | StatusCode::SEE_OTHER
            | StatusCode::TEMPORARY_REDIRECT | StatusCode::PERMANENT_REDIRECT => {
                let location = response.headers().get(LOCATION).and_then(|value| value.to_str().ok())
                    .ok_or("GitHub did not return a Latest release download URL.")?;
                github_asset_redirect(base, &url, location)
            }
            status if status.is_success() => Ok(url),
            _ => Err("GitHub does not have this verified Latest package.".into()),
        }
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

// The raw branch URL can serve the previous signed pointer for five minutes,
// even with no-store. Ask GitHub for the branch contents directly instead.
fn github_pointer_request(http: &Client, target: &str) -> reqwest::blocking::RequestBuilder {
    http.get(format!(
        "https://api.github.com/repos/hapwi/tot-releases/contents/latest-{target}.json?ref=latest-feed"
    ))
    .header("User-Agent", "Tot-Desktop")
    .header("Accept", "application/vnd.github.raw+json")
    .header("Cache-Control", "no-cache, no-store")
    .timeout(Duration::from_secs(12))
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
    let fetch_direct = || {
        http.get(
            base.join(&format!("latest-{target}.json"))
                .map_err(|_| "Could not resolve the Latest feed URL.")?,
        )
        .timeout(Duration::from_secs(12))
        .header("cache-control", "no-store")
        .send()
        .map_err(|_| "Could not reach the Latest feed.")
    };
    let response = if base.as_str() == GITHUB_FEED_BASE {
        match github_pointer_request(&http, target).send() {
            Ok(response) if response.status().is_success() => response,
            // Keep updates available when the unauthenticated API is rate limited or down.
            _ => fetch_direct()?,
        }
    } else {
        fetch_direct()?
    };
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
    let mut snapshot = verify(&bytes, key, platform, now_seconds())?;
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
    let mut manifest_url = None;
    for asset in [&snapshot.assets.manifest, payload] {
        let url = snapshot.resolve_asset_url(base, &http, &asset.name, Duration::from_secs(12))?;
        let response = http
            .head(url.clone())
            .timeout(Duration::from_secs(12))
            .header("cache-control", "no-store")
            .header("Accept-Encoding", "identity")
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
        if asset.name == snapshot.assets.manifest.name {
            manifest_url = Some(url);
        }
    }
    // Checking this optional label does not change the old offer/staging boundary. A legacy,
    // unavailable, or unrecognized manifest leaves the exact signed package label in place.
    snapshot.latest_preview = manifest_url.and_then(|url| {
        let response = http.get(url).timeout(Duration::from_secs(3))
            .header("cache-control", "no-store").header("Accept-Encoding", "identity")
            .send().ok()?.error_for_status().ok()?;
        let mut manifest = Vec::new();
        response.take(snapshot.assets.manifest.size + 1).read_to_end(&mut manifest).ok()?;
        snapshot.preview_from_manifest(&manifest)
    });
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
    fn github_latest_derives_immutable_target_asset_urls_from_the_signed_snapshot() {
        let key = SigningKey::from_bytes(&[23; 32]);
        let linux = payload(1_000);
        let mut mac = linux.clone();
        mac["target"] = json!("darwin-arm64");
        mac["assets"]["manifest"]["name"] = json!("Tot-1.11.4-darwin-arm64.manifest.json");
        mac["assets"]["archive"]["name"] = json!("Tot-1.11.4-darwin-arm64.zip");
        mac["assets"].as_object_mut().unwrap().remove("appImage");
        let base = Url::parse(GITHUB_FEED_BASE).unwrap();
        let legacy = Url::parse("https://updates.example.test/").unwrap();
        for (target, platform, value) in [
            ("linux-x64", TargetPlatform::LinuxX64, linux),
            ("darwin-arm64", TargetPlatform::DarwinArm64, mac),
        ] {
            let snapshot = verify(&signed(&value, &key), &key.verifying_key(), platform, 1_020).unwrap();
            let name = &snapshot.assets.archive.name;
            let request = github_pointer_request(&direct_cdn_client().unwrap(), target).build().unwrap();
            assert_eq!(
                request.url().as_str(),
                format!("https://api.github.com/repos/hapwi/tot-releases/contents/latest-{target}.json?ref=latest-feed"),
            );
            assert_eq!(request.headers()["accept"], "application/vnd.github.raw+json");
            assert_eq!(request.headers()["cache-control"], "no-cache, no-store");
            assert_eq!(
                snapshot.asset_url(&base, name).unwrap().as_str(),
                format!("{GITHUB_ASSETS_BASE}snapshot-50-{}-{target}/{name}", "a".repeat(40)),
            );
            assert_eq!(
                snapshot.asset_url(&legacy, name).unwrap().as_str(),
                format!("https://updates.example.test/snapshots/50-{}/{name}", "a".repeat(40)),
            );
            for name in ["../setup", "nested/file.zip", "file.zip?download=1", "file%2F.zip", "file.zip#next"] {
                assert!(snapshot.asset_url(&base, name).is_err());
            }
        }
    }

    #[test]
    fn github_latest_hop_allows_only_exact_repo_assets_and_official_https_cdn() {
        let base = Url::parse(GITHUB_FEED_BASE).unwrap();
        let tag = format!("snapshot-50-{}-linux-x64", "a".repeat(40));
        let src = Url::parse(&format!("{GITHUB_ASSETS_BASE}{tag}/Tot-1.11.4-linux-x64.zip")).unwrap();
        let good = "https://release-assets.githubusercontent.com/assets/tot.zip?se=fixture";
        let delegated = github_asset_redirect(&base, &src, good).unwrap();
        assert_eq!(delegated.as_str(), good);
        assert!(github_asset_redirect(&base, &src, "https://objects.githubusercontent.com/tot.zip").is_ok());

        for target in [
            "/redirect/tot.zip",
            "http://release-assets.githubusercontent.com/asset.zip",
            "https://objects.githubusercontent.com:8042/asset.zip",
            "https://objects.githubusercontent.com.evil.invalid/asset.zip",
            "https://apitoken@release-assets.githubusercontent.com/asset.zip",
            "https://objects.githubusercontent.com/asset.zip#fragment",
            "https://github.com/hapwi/tot-releases/other/path",
            "https://api.github.com/repos/hapwi/tot-releases/releases/assets/123",
        ] {
            assert!(github_asset_redirect(&base, &src, target).is_err(), "accepted {target}");
        }
        for source in [
            format!("{GITHUB_FEED_BASE}latest-linux-x64.json"),
            format!("https://github.com/unrelated/tot-releases/releases/download/{tag}/asset.zip"),
            format!("https://github.com/hapwi/tot-releases/releases/download/{tag}/asset.zip?redirect=1"),
            format!("https://github.com/hapwi/tot-releases/releases/download/other-tag/asset.zip"),
            format!("{GITHUB_ASSETS_BASE}{tag}/nested/file.zip"),
            delegated.into(),
        ] {
            assert!(github_asset_redirect(&base, &Url::parse(&source).unwrap(), good).is_err(), "accepted {source}");
        }
        let legacy = Url::parse("https://updates.example.test/").unwrap();
        assert!(github_asset_redirect(&legacy, &src, good).is_err());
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
    fn latest_preview_is_only_a_verified_manifest_hint_with_a_fixed_build_time() {
        const BUILD: u64 = 1796409000;
        let key = SigningKey::from_bytes(&[23; 32]);
        let mut manifest = json!({
            "schemaVersion": 1, "shell": "rune-native", "channel": "snapshot",
            "version": "1.11.4", "sourceRepository": "hapwi/tot", "sourceBranch": "main",
            "sourceCommit": "a".repeat(40), "sequence": 50, "platform": "linux", "arch": "x64",
            "latestPreview": { "nextStable": "1.11.5", "builtAt": BUILD },
        });
        let mut pointer = payload(BUILD + 15);
        let bind_manifest = |pointer: &mut Value, bytes: &[u8]| {
            pointer["assets"]["manifest"]["size"] = json!(bytes.len());
            pointer["assets"]["manifest"]["sha256"] = json!(hex_lower(&Sha256::digest(bytes)));
        };
        let original = serde_json::to_vec(&manifest).unwrap();
        bind_manifest(&mut pointer, &original);
        let get = |p: &Value| verify(&signed(p, &key), &key.verifying_key(), TargetPlatform::LinuxX64, BUILD + 30).unwrap();
        let mut snapshot = get(&pointer);
        assert_eq!(snapshot.version, "1.11.4");
        assert_eq!(snapshot.display_version(snapshot.issued_at), "1.11.4-latest.20261204.183015");
        assert!(snapshot.preview_from_manifest(b"{}").is_none());
        snapshot.latest_preview = snapshot.preview_from_manifest(&original);
        assert_eq!(snapshot.display_version(BUILD + 40), "1.11.5-latest.20261204.183000");
        assert!(!snapshot.newer_than(&InstalledBuild::default(), "1.11.5"));

        for changed in [
            ("sourceCommit", json!("b".repeat(40))),
            ("sequence", json!(51)),
            ("arch", json!("arm64")),
            ("latestPreview", json!({"nextStable": "1.11.4", "builtAt": BUILD})),
            ("latestPreview", json!({"nextStable": "1.11.5", "builtAt": BUILD + 16})),
        ] {
            let previous = std::mem::replace(&mut manifest[changed.0], changed.1);
            let bytes = serde_json::to_vec(&manifest).unwrap();
            bind_manifest(&mut pointer, &bytes);
            assert!(get(&pointer).preview_from_manifest(&bytes).is_none(), "{}", changed.0);
            manifest[changed.0] = previous;
        }
        // The new client still rejects a v1 pointer with incompatible added fields.
        pointer["latestPreview"] = manifest["latestPreview"].clone();
        assert!(verify(&signed(&pointer, &key), &key.verifying_key(), TargetPlatform::LinuxX64, BUILD + 30).is_err());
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
