//! What the window paints before the host answers: the last project catalog and the project
//! and persona icons, kept per host so a cold start shows the sidebar whole at once. The live
//! catalog and icons replace them as soon as they arrive. Nothing here is authoritative.

use sha2::{Digest, Sha256};
use std::fs;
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

    fn in_root(root: &Path, identity: &str) -> Self {
        Self {
            dir: root.join(digest(identity)),
        }
    }

    pub(crate) fn read_receipts(&self) -> std::collections::HashMap<String, String> {
        fs::read(self.dir.join("read-receipts.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    pub(crate) fn write_receipts(&self, receipts: &std::collections::HashMap<String, String>) {
        if let Ok(bytes) = serde_json::to_vec(receipts) { write_atomic(&self.dir, "read-receipts.json", &bytes); }
    }

    pub(crate) fn read_catalog(&self) -> Option<String> {
        fs::read_to_string(self.dir.join(CATALOG)).ok()
    }

    pub(crate) fn write_catalog(&self, text: &str) {
        if self.read_catalog().as_deref() != Some(text) {
            write_atomic(&self.dir, CATALOG, text.as_bytes());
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
        write_atomic(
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

fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) {
    use std::io::Write;
    let mut dirs = fs::DirBuilder::new();
    dirs.recursive(true);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        dirs.mode(0o700);
        options.mode(0o600);
    }
    if dirs.create(dir).is_err() {
        return;
    }
    let tmp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = options
        .open(&tmp)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| fs::rename(&tmp, dir.join(name)));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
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
