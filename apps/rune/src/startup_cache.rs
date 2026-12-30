//! The last catalog, icons and compact usage chart, kept per host so a cold start
//! shows the whole sidebar. Live responses replace them as soon as they arrive.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const CATALOG: &str = "catalog.json";
const ICON_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone)]
pub(crate) struct StartupCache {
    dir: PathBuf,
}

fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl StartupCache {
    pub(crate) fn for_host(identity: &str) -> Option<Self> {
        if let Some(root) = crate::development_directory() {
            return Some(Self::in_root(&root.join("hosts"), identity));
        }
        let home = PathBuf::from(std::env::var_os("HOME")?);
        let root = if cfg!(any(target_os = "macos", target_os = "ios")) {
            home.join("Library/Caches/tot-rune")
        } else {
            std::env::var_os("XDG_CACHE_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(".cache"))
                .join("tot-rune")
        };
        Some(Self::in_root(&root.join("hosts"), identity))
    }

    pub(crate) fn in_root(root: &Path, identity: &str) -> Self {
        Self {
            dir: root.join(digest(identity)),
        }
    }

    pub(crate) fn read_receipts(&self) -> HashMap<String, String> {
        fs::read(self.dir.join(RECEIPTS)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    pub(crate) fn write_receipts(&self, receipts: &HashMap<String, String>) {
        if let Ok(bytes) = serde_json::to_vec(receipts) {
            let _ = write_atomic(&self.dir, RECEIPTS, &bytes);
        }
    }

    pub(crate) fn read_catalog(&self) -> Option<String> {
        fs::read_to_string(self.dir.join(CATALOG)).ok()
    }

    pub(crate) fn write_catalog(&self, text: &str) {
        if self.read_catalog().as_deref() != Some(text) {
            let _ = write_atomic(&self.dir, CATALOG, text.as_bytes());
        }
    }

    pub(crate) fn read_usage(&self, environment: &str) -> Option<Vec<u8>> {
        let path = self.dir.join(format!("usage-{}.json", digest(environment)));
        let age = path.metadata().ok()?.modified().ok()?.elapsed().ok()?;
        (age.as_secs() < 24 * 60 * 60).then(|| fs::read(path).ok())?
    }

    pub(crate) fn write_usage(&self, environment: &str, chart: Option<&[u8]>) {
        let name = format!("usage-{}.json", digest(environment));
        if let Some(bytes) = chart {
            if self.read_usage(environment).as_deref() != Some(bytes) {
                let _ = write_atomic(&self.dir, &name, bytes);
            }
        } else {
            let _ = fs::remove_file(self.dir.join(name));
        }
    }

    /// `kind` separates project icons from persona pictures; `version` invalidates a changed one.
    fn icon_name(kind: &str, id: &str, version: &str) -> String {
        format!("{kind}-{}.icon", digest(&format!("{id}\n{version}")))
    }

    pub(crate) fn read_icon(
        &self,
        kind: &str,
        id: &str,
        version: &str,
    ) -> Option<(Vec<u8>, String)> {
        let bytes = fs::read(
            self.dir
                .join("icons")
                .join(Self::icon_name(kind, id, version)),
        )
        .ok()?;
        let split = bytes.iter().position(|byte| *byte == b'\n')?;
        let mime = std::str::from_utf8(&bytes[..split]).ok()?.to_owned();
        let data = bytes[split + 1..].to_vec();
        (mime.starts_with("image/") && !data.is_empty() && data.len() <= ICON_LIMIT)
            .then_some((data, mime))
    }

    pub(crate) fn write_icon(&self, kind: &str, id: &str, version: &str, data: &[u8], mime: &str) {
        if data.len() > ICON_LIMIT || !mime.starts_with("image/") || mime.contains('\n') {
            return;
        }
        let mut bytes = Vec::with_capacity(mime.len() + 1 + data.len());
        bytes.extend_from_slice(mime.as_bytes());
        bytes.push(b'\n');
        bytes.extend_from_slice(data);
        let _ = write_atomic(
            &self.dir.join("icons"),
            &Self::icon_name(kind, id, version),
            &bytes,
        );
    }

    /// A project the host no longer reports has no icon to show.
    pub(crate) fn forget_icon(&self, kind: &str, id: &str, version: &str) {
        let _ = fs::remove_file(
            self.dir
                .join("icons")
                .join(Self::icon_name(kind, id, version)),
        );
    }
}

/// Read positions are device state, not cached artwork or history. Keep them when the
/// startup cache is cleared, and import the legacy file only the first time.
pub(crate) struct ReadReceiptStore {
    dir: PathBuf,
}

const RECEIPTS: &str = "read-receipts.json";

impl ReadReceiptStore {
    pub(crate) fn for_host(identity: &str) -> Option<Self> {
        if let Some(root) = crate::development_directory() {
            return Some(Self::in_root(&root.join("read-receipts"), identity));
        }
        let home = PathBuf::from(std::env::var_os("HOME")?);
        let root = if cfg!(target_os = "macos") {
            home.join("Library/Application Support/tot-rune")
        } else {
            std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(".config"))
                .join("tot-rune")
        };
        Some(Self::in_root(&root.join("read-receipts"), identity))
    }

    pub(crate) fn in_root(root: &Path, identity: &str) -> Self {
        Self { dir: root.join(digest(identity)) }
    }

    pub(crate) fn is_missing(&self) -> bool {
        matches!(self.dir.join(RECEIPTS).try_exists(), Ok(false))
    }

    pub(crate) fn load(&self) -> Option<HashMap<String, String>> {
        serde_json::from_slice(&fs::read(self.dir.join(RECEIPTS)).ok()?).ok()
    }

    pub(crate) fn initialize(&self, receipts: &HashMap<String, String>) -> io::Result<HashMap<String, String>> {
        let _lock = self.lock()?;
        if let Some(saved) = self.load() { return Ok(saved); }
        write_atomic(&self.dir, RECEIPTS, &serde_json::to_vec(receipts)?)?;
        Ok(receipts.clone())
    }

    pub(crate) fn record_if_current(&self, key: &str, expected: Option<&str>, reply: &str)
        -> io::Result<Option<HashMap<String, String>>> {
        let _lock = self.lock()?;
        let mut saved = self.load().unwrap_or_default();
        if saved.get(key).map(String::as_str) != expected {
            return Ok(Some(saved));
        }
        saved.insert(key.to_owned(), reply.to_owned());
        write_atomic(&self.dir, RECEIPTS, &serde_json::to_vec(&saved)?)?;
        Ok(None)
    }

    #[cfg(test)]
    pub(crate) fn record(&self, key: &str, reply: &str) -> io::Result<()> {
        let _lock = self.lock()?;
        // Update only the viewed chat. Another window may have read a different chat
        // after this window loaded its copy of the receipt map.
        let mut saved = self.load().unwrap_or_default();
        if saved.get(key).is_some_and(|id| id == reply) { return Ok(()); }
        saved.insert(key.to_owned(), reply.to_owned());
        write_atomic(&self.dir, RECEIPTS, &serde_json::to_vec(&saved)?)
    }

    fn lock(&self) -> io::Result<fs::File> {
        private_dir(&self.dir)?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(self.dir.join("receipts.lock"))?;
        file.lock()?;
        Ok(file)
    }
}

fn private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)
}

fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    private_dir(dir)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let tmp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = options
        .open(&tmp)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| fs::rename(&tmp, dir.join(name)));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_catalog_and_versioned_icons_per_host() {
        let root = std::env::temp_dir().join(format!("tot-startup-cache-{}", std::process::id()));
        let a = StartupCache::in_root(&root, "instance:a");
        let b = StartupCache::in_root(&root, "instance:b");
        a.write_catalog(r#"{"projectBots":[]}"#);
        assert_eq!(a.read_catalog().as_deref(), Some(r#"{"projectBots":[]}"#));
        assert!(
            b.read_catalog().is_none(),
            "another host never sees this catalog"
        );
        a.write_icon("project", "p1", "", b"png-bytes", "image/png");
        assert_eq!(
            a.read_icon("project", "p1", ""),
            Some((b"png-bytes".to_vec(), "image/png".into()))
        );
        a.write_icon("persona", "x", "v1", b"pic", "image/jpeg");
        assert!(
            a.read_icon("persona", "x", "v2").is_none(),
            "a changed picture is not reused"
        );
        a.forget_icon("project", "p1", "");
        assert!(a.read_icon("project", "p1", "").is_none());
        let _ = fs::remove_dir_all(&root);
    }
}
