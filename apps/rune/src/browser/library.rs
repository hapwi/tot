use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Path, PathBuf}};

const RECENT_LIMIT: usize = 8;
const FAVORITE_LIMIT: usize = 64;
pub(super) const SITE_LIMIT: usize = 64;

/// Only offer ordinary web locations for automatic suggestions and reopening.
/// Query names are decoded before checking them. Opaque fragments, redirects
/// and sign-in responses may carry credentials even on otherwise public sites.
pub(super) fn revisitable(input: &str) -> bool {
    if input.len() > 8192 { return false; }
    let Ok(url) = reqwest::Url::parse(input) else { return false; };
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some()
        || url.host_str().is_none_or(|host| host.trim_end_matches('.') == "accounts.google.com")
        || url.path().to_ascii_lowercase().split('/').any(|part| matches!(part,
            "office.html" | "login" | "signin" | "sign-in" | "oauth" | "oauth2" | "authorize" | "callback" | "auth"))
    {
        return false;
    }
    if let Some(fragment) = url.fragment().filter(|s| !s.is_empty()) {
        // Code locations are common in project work. Never remember arbitrary hashes.
        let line = |s: &str| s.strip_prefix('L').is_some_and(|n| n.parse::<u32>().is_ok());
        if !fragment.split_once('-').map_or_else(|| line(fragment), |(a, b)| line(a) && line(b)) {
            return false;
        }
    }
    url.query_pairs().all(|(key, _)| matches!(key.as_ref(),
        "q" | "query" | "search" | "page" | "start" | "offset" | "limit" | "sort" | "order" | "hl" | "lang"))
}

pub(super) fn site_host(input: &str) -> Option<String> {
    let url = reqwest::Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    (!host.is_empty() && host.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_[]:".contains(&byte)))
        .then(|| host.to_owned())
}

pub(super) fn storage_path() -> Option<PathBuf> {
    if let Some(root) = crate::development_directory() {
        return Some(root.join("browser-library.json"));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_absolute())?;
    let config = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".config"))
    };
    Some(config.join("tot-rune/browser-library.json"))
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(super) struct Page {
    pub url: String,
    pub title: String,
}

impl Page {
    pub fn new(url: &str, title: &str) -> Option<Self> {
        let parsed = reqwest::Url::parse(url).ok()?;
        if parsed.path() == "/office.html" { return None; }
        if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() {
            return None;
        }
        let title = title.trim();
        Some(Self {
            url: url.to_owned(),
            title: if title.is_empty() {
                super::host_of(url).to_owned()
            } else {
                title.chars().take(160).collect()
            },
        })
    }
}

#[derive(Default, Debug, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Library {
    pub favorites: Vec<Page>,
    pub recent: Vec<Page>,
    pub disable_ad_blocking: bool,
    pub allow_ads_on: Vec<String>,
    #[cfg(target_os = "linux")]
    pub appearance: crate::browser_engine::PageAppearance,
}

impl Library {
    pub fn load() -> Self {
        storage_path().map(|path| Self::load_from(&path)).unwrap_or_default()
    }

    fn load_from(path: &Path) -> Self {
        let mut saved: Self = fs::read(path).ok().filter(|data| data.len() <= 1024 * 1024)
            .and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default();
        for (list, limit) in [(&mut saved.favorites, FAVORITE_LIMIT), (&mut saved.recent, RECENT_LIMIT)] {
            list.retain(|page| Page::new(&page.url, &page.title).is_some());
            list.truncate(limit);
        }
        saved.allow_ads_on.retain(|host| site_host(&format!("https://{host}/")).as_ref() == Some(host));
        saved.allow_ads_on.sort_unstable();
        saved.allow_ads_on.dedup();
        saved.allow_ads_on.truncate(SITE_LIMIT);
        saved
    }

    pub fn save(&self) -> Result<(), String> {
        self.save_to(&storage_path().ok_or("No local configuration directory is available.")?).map_err(|err| err.to_string())
    }

    fn save_to(&self, path: &Path) -> std::io::Result<()> {
        let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(dir)?;
        let temp = dir.join(format!(".browser-library-{}.tmp", uuid::Uuid::new_v4()));
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let result = (|| {
            let mut file = options.open(&temp)?;
            serde_json::to_writer(&mut file, self)?;
            file.flush()?;
            fs::rename(&temp, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }

    pub fn remember(&mut self, page: Page) -> bool {
        if self.recent.first() == Some(&page) {
            return false;
        }
        self.recent.retain(|item| item.url != page.url);
        self.recent.insert(0, page);
        self.recent.truncate(RECENT_LIMIT);
        true
    }

    pub fn update_recent_title(&mut self, page: Page) -> bool {
        if let Some(existing) = self.recent.iter_mut().find(|item| item.url == page.url)
            && existing.title != page.title {
                existing.title = page.title;
                return true;
            }
        false
    }

    pub fn favorite(&mut self, page: Page) {
        if let Some(existing) = self.favorites.iter_mut().find(|entry| entry.url == page.url) {
            *existing = page;
        } else {
            self.favorites.insert(0, page);
            self.favorites.truncate(FAVORITE_LIMIT);
        }
    }

    pub fn remove(&mut self, url: &str) {
        self.favorites.retain(|page| page.url != url);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ads_exception_uses_an_exact_canonical_host() {
        assert_eq!(site_host("https://PREVIEW.example.test.:431/a?secret=abc"), Some("preview.example.test".into()));
        assert_eq!(site_host("http://[::1]:1234"), Some("[::1]".into()));
        assert_eq!(site_host("https://user:password@preview.example.test"), None);
        assert_eq!(site_host("https://a*b.test"), None);
    }

    #[test]
    fn favorites_and_bounded_recent_pages_survive_restart() {
        let dir = std::env::temp_dir().join(format!("tot-browser-library-{}", uuid::Uuid::new_v4()));
        let path = dir.join("library.json");
        let mut library = Library::default();
        let page = Page::new("https://example.test/first", "First").unwrap();
        let _ = library.remember(page.clone());
        assert!(!library.remember(page.clone()));
        library.favorite(page.clone());
        for i in 0..9 {
            let _ = library.remember(Page::new(&format!("https://example.test/{i}"), "").unwrap());
        }
        library.save_to(&path).unwrap();
        let mut restored = Library::load_from(&path);
        assert_eq!(restored.favorites, [page.clone()]);
        assert_eq!(restored.recent.len(), RECENT_LIMIT);
        assert_eq!(restored.recent[0].url, "https://example.test/8");
        restored.remove(&page.url);
        restored.save_to(&path).unwrap();
        assert!(Library::load_from(&path).favorites.is_empty());
        assert!(Page::new("about:blank", "").is_none());
        assert!(Page::new("https://user:secret@example.test/", "").is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
