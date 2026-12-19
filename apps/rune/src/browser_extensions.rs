//! Single-owner Chrome Web Store state. All filesystem and network work runs on the browser worker.
use ::browser_extensions::{
    ExtensionSource, InstallFailure, InstallReview, StoreKind, StoredExtension, crx, integrity,
    is_valid_ext_id,
    manager::{ExtensionManager, StagedInstall},
    review::REVIEW_TTL_MS,
};
use browser_pane::StartupExtensionSpec;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    time::{Duration, Instant},
};

pub(crate) const ONE_PASSWORD: &str = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";

const CHROME_STORE_VERSION: &str = "158.0.0.0";
const MAX_EXTENSIONS: usize = 64;
const MAX_INDEX_BYTES: u64 = 4 * 1024 * 1024;
const INDEX: &str = "installed.json";

#[derive(Debug)]
pub(crate) enum Command {
    Review(String),
    Approve(String),
    Cancel,
    Enable(String, bool),
    Remove(String),
    Pin(String, bool),
}

#[derive(Clone, Default, Debug)]
pub(crate) struct Snapshot {
    pub installed: Vec<StoredExtension>,
    pub pinned: Vec<String>,
    pub review: Option<InstallReview>,
    pub specs: Vec<StartupExtensionSpec>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Index {
    installed: Vec<StoredExtension>,
    pinned: Vec<String>,
}

impl Index {
    fn position(&self, id: &str) -> Result<usize, String> {
        self.installed
            .iter()
            .position(|r| r.id == id)
            .ok_or_else(|| "Extension is not installed.".to_owned())
    }

    fn validate(&self, root: &Path) -> Result<(), String> {
        if self.installed.len() > MAX_EXTENSIONS || self.pinned.len() > self.installed.len() {
            return Err("Too many entries in the extension list.".into());
        }
        for (i, record) in self.installed.iter().enumerate() {
            if !is_valid_ext_id(&record.id)
                || record.source != ExtensionSource::Store
                || record.origin.is_some()
                || record.local_key.is_some()
                || record.grants.is_none()
                || record.version.is_none()
                || !record.digest.as_deref().is_some_and(integrity::is_hex_sha256)
                || Path::new(&record.directory) != root.join(&record.id)
                || self.installed[..i].iter().any(|r| r.id == record.id)
            {
                return Err("Invalid extension record. No extensions were loaded.".into());
            }
        }
        for (i, id) in self.pinned.iter().enumerate() {
            if self.position(id).is_err() || self.pinned[..i].contains(id) {
                return Err("Invalid pinned extension list.".into());
            }
        }
        Ok(())
    }

    fn load(root: &Path) -> Result<Self, String> {
        let path = root.join(INDEX);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(format!("Could not inspect extensions: {e}")),
            Ok(_) => {}
        }
        let bytes = integrity::read_regular_file_bounded(&path, MAX_INDEX_BYTES)
            .ok_or("Could not safely read the extension list.")?;
        let index: Self =
            serde_json::from_slice(&bytes).map_err(|e| format!("Could not read extensions: {e}"))?;
        index.validate(root)?;
        Ok(index)
    }

    fn save(&self, root: &Path) -> Result<(), String> {
        self.validate(root)?;
        integrity::ensure_dir_no_symlink_user_only(root)?;
        let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_INDEX_BYTES {
            return Err("Extension list exceeds the storage limit.".into());
        }
        let temp = root.join(format!(".installed-{}.tmp", uuid::Uuid::new_v4()));
        let mut file = fs::File::create_new(&temp).map_err(|e| format!("Could not save extensions: {e}"))?;
        let result = file
            .write_all(&bytes)
            .and_then(|_| file.sync_all())
            .and_then(|_| fs::rename(&temp, root.join(INDEX)));
        if let Err(e) = result {
            let _ = fs::remove_file(temp);
            return Err(format!("Could not save extensions: {e}"));
        }
        Ok(())
    }
}

/// Only the committed store URL can select a listing. Do not take an ID
/// from the web page, a redirect parameter or a DOM event.
pub(crate) fn listing_id(url: &str) -> Option<String> {
    url.starts_with("https://chromewebstore.google.com/detail/").then(|| chrome_id(url).ok()).flatten()
}

fn chrome_id(input: &str) -> Result<String, String> {
    if input.len() <= 4096
        && let Some(target) = crx::store_target(input)
        && target.store == StoreKind::Chrome
    {
        return Ok(target.id);
    }
    Err("Enter a Chrome Web Store listing URL or extension ID.".into())
}

fn install_error(reason: InstallFailure) -> String {
    match reason {
        InstallFailure::Download => "Could not download or verify this Chrome Web Store extension.",
        InstallFailure::Manifest => "Could not validate the extension package or its manifest.",
        InstallFailure::Load => "This extension is unsupported.",
        InstallFailure::Collision => "Another extension already uses this ID.",
        InstallFailure::Expired => "The package or approval changed. Review the extension again.",
        InstallFailure::Downgrade => "An older version cannot replace this extension.",
    }
    .into()
}

pub(crate) struct Store {
    manager: ExtensionManager,
    index: Index,
    pending: Option<(Instant, StagedInstall)>,
    changed: Vec<String>,
    specs: Vec<StartupExtensionSpec>,
}

impl Store {
    pub(crate) fn open(user_data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(user_data_dir).map_err(|e| format!("Could not create browser profile: {e}"))?;
        let manager = ExtensionManager::in_user_data(user_data_dir)?;
        integrity::ensure_dir_no_symlink_user_only(manager.root())?;
        manager.sweep_staging();
        let mut index = Index::load(manager.root())?;
        let verified = manager.verify_enabled_for_startup(&index.installed);
        for record in &mut index.installed {
            if verified.changed_ids.contains(&record.id) {
                record.enabled = false;
            }
        }
        Ok(Self {
            manager,
            index,
            pending: None,
            changed: verified.changed_ids,
            specs: verified.specs.into_iter().map(Into::into).collect(),
        })
    }

    pub(crate) fn snapshot(&self) -> Snapshot {
        Snapshot {
            installed: self.index.installed.clone(),
            pinned: self.index.pinned.clone(),
            review: self.pending.as_ref().map(|(_, stage)| stage.review.clone()),
            specs: self.specs.clone(),
            warnings: self
                .changed
                .iter()
                .map(|id| format!("Extension {id} was disabled because its files changed or are missing."))
                .collect(),
        }
    }

    pub(crate) fn execute(&mut self, command: Command) -> Result<(), String> {
        match command {
            Command::Review(input) => {
                self.cancel();
                let id = chrome_id(&input)?;
                if self.index.installed.len() >= MAX_EXTENSIONS && self.index.position(&id).is_err() {
                    return Err(format!(
                        "Remove an extension first. The limit is {MAX_EXTENSIONS}."
                    ));
                }
                let stage = self
                    .manager
                    .stage_store_install(&id, CHROME_STORE_VERSION, &self.index.installed)
                    .map_err(|(reason, detail)| detail.unwrap_or_else(|| install_error(reason)))?;
                self.pending = Some((Instant::now(), stage));
            }
            Command::Cancel => self.cancel(),
            Command::Approve(token) => self.approve(&token)?,
            Command::Enable(id, enabled) => {
                let pos = self.index.position(&id)?;
                let mut next = self.index.clone();
                next.installed[pos].enabled = enabled;
                self.commit(next, &id)?;
            }
            Command::Remove(id) => {
                let pos = self.index.position(&id)?;
                let mut next = self.index.clone();
                let record = next.installed.remove(pos);
                next.pinned.retain(|pin| pin != &id);
                self.commit(next, &id)?;
                if self
                    .pending
                    .as_ref()
                    .is_some_and(|(_, stage)| stage.record.id == id)
                {
                    self.cancel();
                }
                self.manager.remove_managed_dir(&record);
            }
            Command::Pin(id, pin) => {
                self.index.position(&id)?;
                let mut next = self.index.clone();
                if pin && !next.pinned.contains(&id) {
                    next.pinned.push(id);
                } else if !pin {
                    next.pinned.retain(|item| item != &id);
                }
                next.save(self.manager.root())?;
                self.index = next;
            }
        }
        Ok(())
    }

    fn cancel(&mut self) {
        if let Some((_, stage)) = self.pending.take() {
            self.manager.remove_staging_dir(&stage.staged_dir);
        }
    }

    fn approve(&mut self, token: &str) -> Result<(), String> {
        let (started, stage) = self
            .pending
            .take()
            .ok_or("Review an extension before installing it.")?;
        if started.elapsed() >= Duration::from_millis(REVIEW_TTL_MS) || stage.review.unsupported {
            self.manager.remove_staging_dir(&stage.staged_dir);
            return Err(if stage.review.unsupported {
                install_error(InstallFailure::Load)
            } else {
                "Approval expired. Review the extension again.".into()
            });
        }
        let swap = self.manager.approve_staged(stage, token).map_err(install_error)?;
        let mut next = self.index.clone();
        let id = &swap.record.id;
        if let Ok(pos) = next.position(id) {
            next.installed[pos] = StoredExtension {
                enabled: next.installed[pos].enabled,
                ..swap.record.clone()
            };
        } else {
            next.installed.push(swap.record.clone());
            next.pinned.insert(0, id.clone());
        }
        // Keep the old files until the verified replacement's index is durable.
        if let Err(error) = self.commit(next, id) {
            self.manager.remove_managed_dir(&swap.record);
            if let Some(backup) = &swap.backup_dir {
                fs::rename(backup, &swap.record.directory)
                    .map_err(|e| format!("{error} Could not restore the previous extension: {e}"))?;
            }
            return Err(error);
        }
        self.manager.finalize_swap(&swap);
        Ok(())
    }

    // Only a verified, enabled record may contribute an engine argument.
    fn commit(&mut self, next: Index, id: &str) -> Result<(), String> {
        let mut specs = self.specs.clone();
        specs.retain(|spec| spec.id != id);
        if let Some(record) = next.installed.iter().find(|r| r.id == id && r.enabled) {
            let verified = self
                .manager
                .verify_enabled_for_startup(std::slice::from_ref(record));
            let spec = verified
                .specs
                .into_iter()
                .next()
                .ok_or("Extension files changed or are missing. Reinstall from the Chrome Web Store.")?;
            specs.push(spec.into());
        }
        next.save(self.manager.root())?;
        self.index = next;
        self.specs = specs;
        self.changed.retain(|changed| changed != id);
        Ok(())
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        self.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Profile(PathBuf);

    impl Profile {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("tot-ext-{}", uuid::Uuid::new_v4())))
        }

        fn open(&self) -> Store {
            Store::open(&self.0).unwrap()
        }

        // Exercise the manager's real manifest review, digest and swap offline. Only the
        // test fixture substitutes a local package for the signed store download.
        fn stage(&self, store: &mut Store) -> InstallReview {
            self.stage_version(store, "1.0", &[]).0
        }

        fn stage_version(
            &self,
            store: &mut Store,
            version: &str,
            previous: &[StoredExtension],
        ) -> (InstallReview, StoredExtension) {
            let fixture = self.0.join("fixture");
            fs::create_dir_all(&fixture).unwrap();
            let manifest = serde_json::json!({
                "manifest_version": 3, "version": version, "name": "Fixture",
                "permissions": ["storage"], "host_permissions": ["https://example.org/*"]
            });
            fs::write(fixture.join("manifest.json"), manifest.to_string()).unwrap();
            let mut stage = store.manager.stage_folder_install(&fixture, previous).unwrap();
            // Reuse the fixture identity when staging a newer version.
            let fixture_record = stage.record.clone();
            stage.record.source = ExtensionSource::Store;
            stage.record.origin = None;
            stage.record.local_key = None;
            stage.review.source = ExtensionSource::Store;
            stage.review.store = Some(StoreKind::Chrome);
            store.pending = Some((Instant::now(), stage));
            (store.snapshot().review.unwrap(), fixture_record)
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn ext_store_target() {
        let id = "abcdefghijklmnopabcdefghijklmnop";
        assert_eq!(chrome_id(id).unwrap(), id);
        assert_eq!(
            chrome_id(&format!(
                "https://chromewebstore.google.com/detail/example/{id}?hl=en"
            ))
            .unwrap(),
            id
        );
        for prefix in [
            "http://chromewebstore.google.com/detail/",
            "https://chromewebstore.google.com.evil.test/detail/",
            "https://user@chromewebstore.google.com/detail/",
            "https://microsoftedge.microsoft.com/addons/detail/",
            "file:///tmp/",
            "/tmp/",
        ] {
            assert!(chrome_id(&format!("{prefix}{id}")).is_err());
        }
        assert!(chrome_id(&"z".repeat(32)).is_err());
        assert!(chrome_id(&format!("{id}{}", " ".repeat(4096))).is_err());
    }

    #[test]
    fn ext_review_required() {
        let profile = Profile::new();
        let mut store = profile.open();
        assert!(store.execute(Command::Approve("missing".into())).is_err());
        let review = profile.stage(&mut store);
        assert!(review.grants.permissions.iter().any(|p| p == "storage"));
        assert!(review.grants.hosts.iter().any(|h| h == "https://example.org/*"));
        assert!(store.snapshot().specs.is_empty());
        let dir = store.pending.as_ref().unwrap().1.staged_dir.clone();
        store.execute(Command::Cancel).unwrap();
        assert!(!dir.exists());
        assert!(store.execute(Command::Approve(review.token)).is_err());
        let review = profile.stage(&mut store);
        assert!(store.execute(Command::Approve("wrong".into())).is_err());
        assert!(store.execute(Command::Approve(review.token)).is_err());
        let review = profile.stage(&mut store);
        store.pending.as_mut().unwrap().0 -= Duration::from_millis(REVIEW_TTL_MS);
        assert!(store.execute(Command::Approve(review.token)).is_err());
        assert!(!store.manager.root().join(INDEX).exists());
        assert!(profile.open().snapshot().installed.is_empty());
    }

    #[test]
    fn ext_persistent_lifecycle() {
        let profile = Profile::new();
        let mut store = profile.open();
        let (review, fixture) = profile.stage_version(&mut store, "1.0", &[]);
        let id = review.id;
        store.execute(Command::Approve(review.token.clone())).unwrap();
        assert!(store.execute(Command::Approve(review.token)).is_err());
        assert_eq!(store.snapshot().specs[0].id, id);
        assert_eq!(store.snapshot().pinned, [id.clone()]);
        store.execute(Command::Pin(id.clone(), false)).unwrap();
        store.execute(Command::Enable(id.clone(), false)).unwrap();
        let (update, _) = profile.stage_version(&mut store, "2.0", &[fixture]);
        assert_eq!(update.id, id);
        assert!(update.replaces.is_some());
        store.execute(Command::Approve(update.token)).unwrap();
        assert!(store.snapshot().specs.is_empty());
        drop(store);
        let mut store = profile.open();
        let snapshot = store.snapshot();
        assert!(snapshot.pinned.is_empty());
        assert_eq!(snapshot.installed[0].version.as_deref(), Some("2.0"));
        assert!(!snapshot.installed[0].enabled);
        assert!(snapshot.specs.is_empty());
        store.execute(Command::Enable(id.clone(), true)).unwrap();
        drop(store);
        let mut store = profile.open();
        assert_eq!(store.snapshot().specs[0].id, id);
        let dir = store.manager.root().join(&id);
        store.execute(Command::Remove(id)).unwrap();
        assert!(!dir.exists());
        let snapshot = profile.open().snapshot();
        assert!(snapshot.installed.is_empty() && snapshot.pinned.is_empty() && snapshot.specs.is_empty());
    }

    #[test]
    fn ext_integrity() {
        let profile = Profile::new();
        let mut store = profile.open();
        let review = profile.stage(&mut store);
        let stage = &store.pending.as_ref().unwrap().1;
        fs::write(stage.staged_dir.join("changed.js"), "changed").unwrap();
        assert!(store.execute(Command::Approve(review.token)).is_err());
        assert!(store.snapshot().installed.is_empty());

        let review = profile.stage(&mut store);
        store.execute(Command::Approve(review.token)).unwrap();
        let dir = store.manager.root().join(&review.id);
        fs::write(dir.join("changed.js"), "changed").unwrap();
        drop(store);
        let mut store = profile.open();
        let snapshot = store.snapshot();
        assert!(!snapshot.installed[0].enabled);
        assert!(!snapshot.warnings.is_empty() && snapshot.specs.is_empty());
        assert!(store.execute(Command::Enable(review.id, true)).is_err());
        store.index.installed[0].directory = profile.0.to_string_lossy().into_owned();
        fs::write(
            store.manager.root().join(INDEX),
            serde_json::to_vec(&store.index).unwrap(),
        )
        .unwrap();
        assert!(Store::open(&profile.0).is_err());
    }
}
