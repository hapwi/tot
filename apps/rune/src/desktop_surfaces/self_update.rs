//! Native Rune desktop client self-updater (Linux & macOS, zero Electron).
//!
//! Uses the authenticated Tot host feed (`/api/desktop-updates` and
//! `/api/desktop-updates/v<ver>/direct/<name>`) for release checks and short-lived
//! GitHub CDN download tickets, then downloads directly without credentials or
//! redirects, verifies SHA-256 checksums, release manifest, archive structure, and
//! platform payload (codesign/Info.plist/Mach-O on macOS; ELF header and `--version`
//! on Linux), stages beside the running app on the same filesystem, and swaps
//! atomically with rollback via a detached POSIX `/bin/sh` helper after Rune exits.

mod blocks;
use super::client::DesktopClient;
use super::models::{DesktopReleaseCheck, DownloadTicket};
use super::snapshot_updates::{self, Snapshot, UpdateChannel};
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU8, Ordering},
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const BUNDLE_ID: &str = "com.hapwi.tot";
pub const SOURCE_REPOSITORY: &str = "hapwi/tot";
pub const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB
pub const MAX_METADATA_BYTES: u64 = 64 * 1024; // 64 KiB
pub const MAX_UNPACKED_BYTES: u64 = 3 * 1024 * 1024 * 1024; // 3 GiB
pub const MAX_ARCHIVE_ENTRIES: usize = 50_000;
const STAGE_PREFIX: &str = ".Tot-update-";
const BACKUP_SUFFIX: &str = ".update-backup-";
const NOTE_LIMIT: usize = 40;
const NOTE_LENGTH: usize = 1200;
const NOTE_TOTAL: usize = 12_000;

// ---------------------------------------------------------------------------
// Version parsing & comparison (mirrors src/desktop-support/release-version.ts)
// ---------------------------------------------------------------------------

fn parse_non_neg_segment(seg: &str) -> Option<u64> {
    if seg.is_empty() || (seg.len() > 1 && seg.starts_with('0')) {
        return None;
    }
    if !seg.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    seg.parse::<u64>().ok()
}

fn parse_pos_segment(seg: &str) -> Option<u64> {
    let val = parse_non_neg_segment(seg)?;
    (val >= 1).then_some(val)
}

pub fn parse_stable_version(value: &str) -> Option<[u64; 3]> {
    let mut parts = value.split('.');
    let major = parse_non_neg_segment(parts.next()?)?;
    let minor = parse_non_neg_segment(parts.next()?)?;
    let patch = parse_non_neg_segment(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some([major, minor, patch])
}

pub fn parse_alpha_version(value: &str) -> Option<[u64; 4]> {
    let (base, alpha) = value.split_once("-alpha.")?;
    let [major, minor, patch] = parse_stable_version(base)?;
    let num = parse_pos_segment(alpha)?;
    Some([major, minor, patch, num])
}

pub fn is_release_version(value: &str) -> bool {
    parse_stable_version(value).is_some() || parse_alpha_version(value).is_some()
}

/// Stable releases are always newer than alpha builds; alpha builds are never newer than stable.
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    match (
        parse_stable_version(candidate),
        parse_alpha_version(candidate),
        parse_stable_version(current),
        parse_alpha_version(current),
    ) {
        (Some(a), _, Some(b), _) => a > b,
        (Some(_), _, None, Some(_)) => true,
        (None, Some(_), Some(_), _) => false,
        (None, Some(a), None, Some(b)) => a > b,
        _ => false,
    }
}

fn os_version_at_least(actual: &str, minimum: &str) -> bool {
    let parse_triple = |s: &str| -> [u64; 3] {
        let mut out = [0u64; 3];
        for (i, part) in s.split('.').take(3).enumerate() {
            out[i] = part.parse::<u64>().unwrap_or(0);
        }
        out
    };
    parse_triple(actual) >= parse_triple(minimum)
}

// ---------------------------------------------------------------------------
// Release notes sanitization (mirrors test/fixtures/desktop-contracts/updates.ts)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SanitizedNotes {
    pub items: Vec<String>,
    /// UTF-8 byte lengths of authored bold prefixes in the sanitized items.
    pub bold_prefixes: Vec<usize>,
    pub more: usize,
    pub shortened: bool,
}

fn offered_section<'a>(body: &'a str, version: &str) -> Option<&'a str> {
    let mut sections = body.split("\n## ");
    let first = sections.next()?;
    let rest: Vec<&str> = sections.collect();
    if rest.is_empty() && !first.starts_with("## ") {
        return Some(body);
    }
    let mut all = Vec::with_capacity(rest.len() + 1);
    if let Some(stripped) = first.strip_prefix("## ") {
        all.push(stripped);
    }
    all.extend(rest);
    let mut pending: Option<&str> = None;
    for section in all {
        let (heading, content) = match section.find('\n') {
            Some(idx) => (section[..idx].trim(), &section[idx + 1..]),
            None => (section.trim(), ""),
        };
        if heading.split_whitespace().next() == Some(version) {
            return Some(content);
        }
        if heading == "Unreleased" {
            for line in content.lines() {
                if let Some(cand) = line.strip_prefix("Candidate:")
                    && cand.trim() == version
                {
                    pending = Some(content);
                }
            }
        }
    }
    pending
}

fn strip_html_blocks(input: &str) -> String {
    let mut out = input.to_owned();
    for tag in ["script", "style"] {
        let open_pat = format!("<{tag}");
        let close_pat = format!("</{tag}");
        loop {
            let lower = out.to_ascii_lowercase();
            let Some(start) = lower.find(&open_pat) else {
                break;
            };
            let end = lower[start..]
                .find(&close_pat)
                .and_then(|rel| {
                    let close_start = start + rel;
                    lower[close_start..].find('>').map(|gt| close_start + gt + 1)
                })
                .unwrap_or(out.len());
            out.replace_range(start..end, "");
        }
    }
    out
}

fn strip_markdown_links(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        let is_img = bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[';
        let is_link = bytes[i] == b'[';
        if is_img || is_link {
            let label_start = if is_img { i + 2 } else { i + 1 };
            if let Some(rel_close) = input[label_start..].find("](") {
                let label_end = label_start + rel_close;
                let url_start = label_end + 2;
                if let Some(rel_paren) = input[url_start..].find(')') {
                    out.push_str(&input[label_start..label_end]);
                    i = url_start + rel_paren + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn is_control_or_bidi(ch: char) -> bool {
    let u = ch as u32;
    u <= 0x1F
        || (0x7F..=0x9F).contains(&u)
        || (0x202A..=0x202E).contains(&u)
        || (0x2066..=0x2069).contains(&u)
}

fn clean_note_text(input: &str) -> String {
    let cleaned = strip_html_tags(&strip_markdown_links(&strip_html_blocks(input)))
        .chars()
        .filter(|ch| !matches!(ch, '`' | '*' | '_'))
        .map(|ch| if is_control_or_bidi(ch) { ' ' } else { ch })
        .collect::<String>();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn sanitize_release_notes(raw: Option<&str>, version: Option<&str>) -> Option<SanitizedNotes> {
    let raw = raw?;
    let bounded: String = raw.chars().take(20_000).collect();
    let mut shortened = bounded.len() < raw.len();
    let normalized = bounded.replace("\r\n", "\n").replace('\r', "\n");
    let scoped = match version {
        Some(v) => offered_section(&normalized, v)?,
        None => normalized.as_str(),
    };
    let no_blocks = strip_html_blocks(scoped);
    let mut bold_prefixes = Vec::new();
    let mut items = Vec::new();
    let mut total = 0usize;
    let mut more = 0usize;

    for line in no_blocks.lines() {
        let trimmed = line.trim_start_matches(' ');
        let leading_spaces = line.len() - trimmed.len();
        if leading_spaces > 3 {
            continue;
        }
        let bullet = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .map(str::trim_start);
        let Some(bullet) = bullet else {
            continue;
        };
        let mut text = clean_note_text(bullet);
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > NOTE_LENGTH {
            shortened = true;
            let cut: String = text.chars().take(NOTE_LENGTH - 1).collect();
            let shortened = match cut.rfind(' ') {
                Some(idx) if idx > NOTE_LENGTH / 2 => cut[..idx].trim_end(),
                _ => cut.trim_end(),
            };
            text = format!("{shortened}…");
        }
        if more > 0 || items.len() >= NOTE_LIMIT || total + text.len() > NOTE_TOTAL {
            more += 1;
        } else {
            let prefix = bullet.strip_prefix("**")
                .and_then(|rest| rest.split_once("**"))
                .map(|(lead, _)| clean_note_text(lead))
                .filter(|lead| text.starts_with(lead))
                .map_or(0, |lead| lead.len());
            bold_prefixes.push(prefix);
            total += text.len();
            items.push(text);
        }
    }
    (!items.is_empty()).then_some(SanitizedNotes { items, bold_prefixes, more, shortened })
}

// ---------------------------------------------------------------------------
// Target platform, environment detection & honest reporting
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetPlatform {
    LinuxX64,
    DarwinArm64,
    Unsupported(&'static str),
}

impl TargetPlatform {
    pub fn current() -> Self {
        if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            Self::LinuxX64
        } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            Self::DarwinArm64
        } else if cfg!(target_os = "macos") {
            Self::Unsupported("Tot supports Apple Silicon Macs only.")
        } else {
            Self::Unsupported("In-app desktop updates are not supported on this platform.")
        }
    }

    pub fn platform_str(self) -> Option<&'static str> {
        match self {
            Self::LinuxX64 => Some("linux"),
            Self::DarwinArm64 => Some("darwin"),
            Self::Unsupported(_) => None,
        }
    }

    pub fn arch_str(self) -> Option<&'static str> {
        match self {
            Self::LinuxX64 => Some("x64"),
            Self::DarwinArm64 => Some("arm64"),
            Self::Unsupported(_) => None,
        }
    }

    pub fn target_slug(self) -> Option<&'static str> {
        match self {
            Self::LinuxX64 => Some("linux-x64"),
            Self::DarwinArm64 => Some("darwin-arm64"),
            Self::Unsupported(_) => None,
        }
    }


}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetNames {
    pub archive: String,
    pub manifest: String,
    pub checksums: String,
}

pub fn asset_names(version: &str, platform: TargetPlatform) -> Result<AssetNames, String> {
    let slug = platform
        .target_slug()
        .ok_or_else(|| match platform {
            TargetPlatform::Unsupported(msg) => msg.to_owned(),
            _ => "Unsupported platform.".into(),
        })?;
    let base = format!("Tot-{version}-{slug}");
    Ok(AssetNames {
        archive: format!("{base}.zip"),
        manifest: format!("{base}.manifest.json"),
        checksums: format!("{base}.sha256"),
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InstallTarget {
    /// macOS `Tot.app` bundle directory.
    MacApp {
        app_path: PathBuf,
        developer_id_signed: bool,
    },
    /// Linux standalone executable file (e.g. `~/.local/bin/tot-rune`).
    LinuxBinary { exe_path: PathBuf },
    /// Linux managed bundle directory containing `tot-rune` / `tot` and sibling metadata.
    LinuxBundleDir { app_dir: PathBuf, exe_name: String },
    /// Linux AppImage file (the installed image named by the AppImage runtime's `APPIMAGE`,
    /// never its read-only mount or extracted cache), plus the managed launcher used to start it.
    LinuxAppImage {
        image_path: PathBuf,
        launcher: Option<PathBuf>,
    },
    /// Cannot self-update in place; user must update manually.
    ManualOnly,
}

#[derive(Clone, Debug)]
pub struct ClientUpdateEnvironment {
    pub app_version: String,
    pub platform: TargetPlatform,
    pub target: InstallTarget,
    pub work_dir: PathBuf,
    pub manual_reason: Option<String>,
    pub verification_summary: String,
    /// Optional CDN host allowlist override for isolated tests ONLY.
    /// Production defaults to `None` (strictly `release-assets.githubusercontent.com` and
    /// `objects.githubusercontent.com` over HTTPS only).
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) test_cdn_origin: Option<String>,
    /// Optional relaunch command override for isolated tests.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) test_relaunch_cmd: Option<Vec<String>>,
}

impl ClientUpdateEnvironment {
    pub fn detect() -> Self {
        let app_version = crate::APP_VERSION.to_owned();
        let platform = TargetPlatform::current();
        let work_dir = default_work_dir();

        match platform {
            TargetPlatform::Unsupported(reason) => Self {
                app_version,
                platform,
                target: InstallTarget::ManualOnly,
                work_dir,
                manual_reason: Some(reason.to_owned()),
                verification_summary: "Manual update required on this platform.".into(),
                test_cdn_origin: None,
                test_relaunch_cmd: None,
            },
            TargetPlatform::DarwinArm64 => detect_mac_environment(app_version, work_dir),
            TargetPlatform::LinuxX64 => detect_linux_environment(app_version, work_dir),
        }
    }

    pub fn installed_build_label(&self) -> String {
        self.installed_build_label_for(&snapshot_updates::installed_build())
    }

    #[cfg(test)]
    pub(super) fn installed_build_date_label_for(&self, build: &snapshot_updates::InstalledBuild) -> Option<String> {
        if build.channel != "snapshot" || build.source_dirty {
            return None;
        }
        snapshot_updates::load_issued_at(&self.channel_state_dir(), &build.source_commit)
            .and_then(super::update_notes::build_date_label)
    }

    pub(super) fn installed_build_label_for(&self, build: &snapshot_updates::InstalledBuild) -> String {
        let label = format!("v{}", self.app_version);
        if !snapshot_updates::is_commit(&build.source_commit) {
            return label;
        }
        match build.channel.as_str() {
            "release" => format!("{label} · Stable"),
            "snapshot" if !build.source_dirty => {
                let preview = build.latest_preview.as_ref().and_then(|preview| preview.label_parts(&self.app_version));
                let (version, stamp) = preview.map_or_else(|| {
                    (self.app_version.as_str(), snapshot_updates::load_issued_at(&self.channel_state_dir(), &build.source_commit))
                }, |(version, built_at)| (version, Some(built_at)));
                format!("v{}", super::update_notes::latest_display_label(
                    Some(version), build.sequence, &build.source_commit, stamp,
                ))
            }
            _ if build.source_dirty => format!("{label} · Local changes"),
            _ => format!("{label} · Build"),
        }
    }


}

fn default_work_dir() -> PathBuf {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    if cfg!(target_os = "macos") {
        home.join("Library/Caches/tot-rune/updates")
    } else {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".cache"))
            .join("tot-rune/updates")
    }
}

impl ClientUpdateEnvironment {
    pub(super) fn channel_state_dir(&self) -> PathBuf {
        if cfg!(test) {
            return self.work_dir.clone();
        }
        let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
            return self.work_dir.clone();
        };
        if cfg!(target_os = "macos") {
            home.join("Library/Application Support/tot-rune/updates")
        } else {
            std::env::var_os("XDG_STATE_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(".local/state"))
                .join("tot-rune/updates")
        }
    }
}

fn is_dir_writable(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let probe = dir.join(format!(".tot-write-probe-{}", uuid::Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

pub fn mac_update_support(app_path: &Path) -> Result<(), String> {
    let s = app_path.to_string_lossy();
    if !s.ends_with(".app")
        || s.contains("/AppTranslocation/")
        || s.starts_with("/Volumes/")
    {
        return Err(
            "Tot is running from a temporary or read-only location. Move Tot.app to your Applications folder, reopen it, then update."
                .into(),
        );
    }
    let meta = fs::symlink_metadata(app_path).map_err(|_| {
        "Tot could not inspect its app bundle location. Install the update manually.".to_owned()
    })?;
    if meta.file_type().is_symlink() {
        return Err("Tot cannot update an app that is a symbolic link.".into());
    }
    let parent = app_path.parent().ok_or_else(|| {
        "Tot could not determine the folder containing Tot.app.".to_owned()
    })?;
    if !is_dir_writable(parent) {
        return Err(format!(
            "Tot cannot write to {}. Install the update manually or move Tot.app somewhere you can write.",
            parent.display()
        ));
    }
    Ok(())
}

fn detect_mac_bundle_from_exe(exe: &Path) -> Option<PathBuf> {
    // Expected: <...>/Tot.app/Contents/MacOS/<exe>
    let macos = exe.parent()?;
    if macos.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let app = contents.parent()?;
    if app.extension()?.to_str()? != "app" {
        return None;
    }
    Some(app.to_path_buf())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MacSigningIdentity {
    /// Leaf authority, e.g. `Developer ID Application: Name (TEAMID1234)`.
    pub authority: String,
    pub team_id: String,
}

/// Parses `codesign -dv --verbose=2` output into a Developer ID leaf authority and Team ID.
pub fn parse_mac_signing_identity(codesign_output: &str) -> Option<MacSigningIdentity> {
    let authority = codesign_output
        .lines()
        .find_map(|line| line.strip_prefix("Authority="))
        .filter(|a| a.starts_with("Developer ID Application: "))?
        .trim()
        .to_owned();
    let team_id = codesign_output
        .lines()
        .find_map(|line| line.strip_prefix("TeamIdentifier="))?
        .trim()
        .to_owned();
    let valid_team = team_id.len() == 10
        && team_id
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    (valid_team && authority.ends_with(&format!("({team_id})")))
        .then_some(MacSigningIdentity { authority, team_id })
}

fn mac_signing_identity(app_path: &Path) -> Option<MacSigningIdentity> {
    let out = Command::new("/usr/bin/codesign")
        .args(["-dv", "--verbose=2"])
        .arg(app_path)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let details = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() || !details.lines().any(|line| line.strip_prefix("Identifier=") == Some(BUNDLE_ID)) {
        return None;
    }
    parse_mac_signing_identity(&details)
}

fn check_mac_developer_id_signed(app_path: &Path) -> bool {
    mac_signing_identity(app_path).is_some()
}

/// Release provenance for a Developer ID install: the manifest must name the installed app's own
/// team and record notarization, not merely any Developer ID.
pub fn verify_mac_release_provenance(
    manifest: &ReleaseManifest,
    installed: &MacSigningIdentity,
) -> Result<(), String> {
    let signing = manifest.signing.as_deref().unwrap_or("");
    if !signing.starts_with("Developer ID Application: ")
        || !signing.ends_with(&format!("({})", installed.team_id))
    {
        return Err(
            "This Tot update is not signed by the same Apple developer team as the installed app."
                .into(),
        );
    }
    if manifest.notarization.as_deref() != Some("Notarized and stapled") {
        return Err("This Tot update was not notarized by Apple.".into());
    }
    Ok(())
}

pub fn mac_requirement_argument(team_id: &str) -> String {
    format!(
        "-R=anchor apple generic and identifier \"{BUNDLE_ID}\" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"{team_id}\""
    )
}

fn detect_mac_environment(app_version: String, work_dir: PathBuf) -> ClientUpdateEnvironment {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => {
            return ClientUpdateEnvironment {
                app_version,
                platform: TargetPlatform::DarwinArm64,
                target: InstallTarget::ManualOnly,
                work_dir,
                manual_reason: Some(
                    "Tot could not determine its running executable path. Install updates manually."
                        .into(),
                ),
                verification_summary: "Manual update required.".into(),
                test_cdn_origin: None,
                test_relaunch_cmd: None,
            };
        }
    };
    let Some(app_path) = detect_mac_bundle_from_exe(&exe) else {
        return ClientUpdateEnvironment {
            app_version,
            platform: TargetPlatform::DarwinArm64,
            target: InstallTarget::ManualOnly,
            work_dir,
            manual_reason: Some(
                "This build is not running from a Tot.app bundle. Install a packaged Tot.app to update in-app."
                    .into(),
            ),
            verification_summary: "Unpackaged development binary · Manual updates only.".into(),
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        };
    };
    let dev_id = check_mac_developer_id_signed(&app_path);
    let verification_summary = if dev_id {
        "Developer ID signed app · Code signature, manifest, and SHA-256 verified.".into()
    } else {
        "Ad-hoc signed Mac app (not Developer ID signed) · Bundle seal, manifest, and SHA-256 verified."
            .into()
    };
    match mac_update_support(&app_path) {
        Ok(()) => ClientUpdateEnvironment {
            app_version,
            platform: TargetPlatform::DarwinArm64,
            target: InstallTarget::MacApp {
                app_path,
                developer_id_signed: dev_id,
            },
            work_dir,
            manual_reason: None,
            verification_summary,
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
        Err(reason) => ClientUpdateEnvironment {
            app_version,
            platform: TargetPlatform::DarwinArm64,
            target: InstallTarget::ManualOnly,
            work_dir,
            manual_reason: Some(reason),
            verification_summary,
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
    }
}

fn is_linux_bundle_dir(dir: &Path) -> bool {
    [
        "resources/tot-release.json",
        "resources/tot-source.json",
        "resources/Tot-LICENSE.txt",
        "tot-build.json",
        "tot-source.json",
        "tot-install.json",
        "Tot-LICENSE.txt",
    ]
    .iter()
    .any(|marker| dir.join(marker).is_file())
}

/// AppImage runtime context. The runtime (FUSE or extract-and-run) sets `APPIMAGE` to the real
/// path of the image file and `APPDIR` to its mount or extracted copy.
#[derive(Clone, Debug, Default)]
pub struct AppImageContext {
    pub appimage: Option<PathBuf>,
    pub appdir: Option<PathBuf>,
    pub home: Option<PathBuf>,
}

impl AppImageContext {
    pub fn from_process() -> Self {
        let var = |key: &str| std::env::var_os(key).map(PathBuf::from).filter(|p| !p.as_os_str().is_empty());
        Self {
            appimage: var("APPIMAGE"),
            appdir: var("APPDIR"),
            home: var("HOME"),
        }
    }
}

pub fn appimage_asset_name(version: &str) -> String {
    format!("Tot-{version}-linux-x64.AppImage")
}

fn is_appimage_runtime_component(path: &Path) -> bool {
    path.components().any(|comp| {
        comp.as_os_str()
            .to_str()
            .is_some_and(|name| name.starts_with(".mount_") || name.starts_with("appimage_extracted_"))
    })
}

/// A type 2 AppImage: x86-64 ELF runtime with the `AI\x02` magic at offset 8.
pub fn verify_appimage_file(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "The AppImage is missing.".to_owned())?;
    if !meta.is_file() {
        return Err("The AppImage is not a regular file.".into());
    }
    let mut header = [0u8; 20];
    fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut header))
        .map_err(|_| "The AppImage is truncated or unreadable.".to_owned())?;
    if &header[0..4] != b"\x7fELF"
        || header[4] != 2
        || header[5] != 1
        || &header[8..11] != b"AI\x02"
        || u16::from_le_bytes([header[18], header[19]]) != 0x3E
    {
        return Err("The file is not a Linux x64 type 2 AppImage.".into());
    }
    Ok(())
}

#[cfg(unix)]
fn current_euid() -> u32 {
    unsafe extern "C" {
        fn geteuid() -> u32;
    }
    unsafe { geteuid() }
}

fn validate_installed_appimage(image: &Path, appdir: Option<&Path>) -> Result<(), String> {
    const MOVE: &str = "Reinstall Tot with the Linux installer, then update.";
    if !image.is_absolute() || is_appimage_runtime_component(image) {
        return Err(format!("Tot could not locate its installed AppImage. {MOVE}"));
    }
    if appdir.is_some_and(|dir| image.starts_with(dir)) {
        return Err(format!("Tot could not locate its installed AppImage. {MOVE}"));
    }
    let meta = fs::symlink_metadata(image)
        .map_err(|_| format!("Tot could not find its installed AppImage. {MOVE}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("Tot cannot update an AppImage reached through a symbolic link.".into());
    }
    if fs::canonicalize(image).ok().as_deref() != Some(image) {
        return Err("Tot cannot update an AppImage reached through a symbolic link.".into());
    }
    let named = image
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.len() > 9 && n.to_ascii_lowercase().ends_with(".appimage"));
    if !named {
        return Err(format!("Tot's executable is not a recognised AppImage file. {MOVE}"));
    }
    verify_appimage_file(image)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if meta.permissions().mode() & 0o111 == 0 {
            return Err("The installed AppImage is not executable.".into());
        }
        if meta.uid() != current_euid() {
            return Err(
                "The installed AppImage belongs to another user. Update it with the installer that owns it."
                    .into(),
            );
        }
    }
    let parent = image
        .parent()
        .ok_or_else(|| "Tot could not determine its AppImage folder.".to_owned())?;
    if !is_dir_writable(parent) {
        return Err(format!(
            "Tot cannot write to {}. Install the update manually or use a user-writable install.",
            parent.display()
        ));
    }
    Ok(())
}

pub fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// The installer's managed launcher (`~/.local/bin/tot-desktop`) when it starts exactly this image.
pub fn managed_appimage_launcher(image: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let launcher = home?.join(".local/bin/tot-desktop");
    let meta = fs::symlink_metadata(&launcher).ok()?;
    if !meta.is_file() || meta.len() > MAX_METADATA_BYTES {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    let text = fs::read_to_string(&launcher).ok()?;
    let quoted = shell_single_quote(image.to_str()?);
    (text.starts_with("#!/bin/sh\n# Tot managed desktop launcher\n")
        && text.lines().any(|line| line.trim_end().ends_with(&format!("{quoted} \"$@\""))))
    .then_some(launcher)
}

/// Detects the update target, binding an AppImage install to its image file rather than the
/// read-only mount or the writable extracted cache the process actually runs from.
pub fn detect_linux_target(exe: &Path, ctx: &AppImageContext) -> Result<InstallTarget, String> {
    let exe_real = fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    let appdir = ctx
        .appdir
        .as_deref()
        .filter(|p| p.is_absolute())
        .and_then(|p| fs::canonicalize(p).ok());
    let in_appdir = appdir.as_deref().is_some_and(|dir| exe_real.starts_with(dir));
    if in_appdir || is_appimage_runtime_component(&exe_real) {
        let image = ctx.appimage.as_deref().ok_or_else(|| {
            "Tot is running from an AppImage but could not locate the image file. Reinstall Tot with the Linux installer, then update."
                .to_owned()
        })?;
        validate_installed_appimage(image, appdir.as_deref())?;
        return Ok(InstallTarget::LinuxAppImage {
            image_path: image.to_path_buf(),
            launcher: managed_appimage_launcher(image, ctx.home.as_deref()),
        });
    }
    detect_linux_target_for_exe(exe)
}

pub fn detect_linux_target_for_exe(exe: &Path) -> Result<InstallTarget, String> {
    if is_appimage_runtime_component(exe) {
        return Err(
            "Tot is running from an AppImage but could not locate the image file. Reinstall Tot with the Linux installer, then update."
                .into(),
        );
    }
    let parent = exe
        .parent()
        .ok_or_else(|| "Tot could not determine its install directory.".to_owned())?;
    if is_linux_bundle_dir(parent) {
        let grand_parent = parent
            .parent()
            .ok_or_else(|| "Tot could not determine its parent install folder.".to_owned())?;
        if !is_dir_writable(grand_parent) {
            return Err(format!(
                "Tot cannot write to {}. Install the update manually or use a user-writable install.",
                grand_parent.display()
            ));
        }
        let exe_name = exe
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("tot-rune")
            .to_owned();
        return Ok(InstallTarget::LinuxBundleDir {
            app_dir: parent.to_path_buf(),
            exe_name,
        });
    }
    if !is_dir_writable(parent) {
        return Err(format!(
            "Tot cannot write to {}. Install the update manually or use a user-writable install.",
            parent.display()
        ));
    }
    Ok(InstallTarget::LinuxBinary {
        exe_path: exe.to_path_buf(),
    })
}

pub const APPIMAGE_VERIFICATION_SUMMARY: &str =
    "AppImage SHA-256, release manifest, and packaged executable verified (Linux packages are not code-signed).";

fn detect_linux_environment(app_version: String, work_dir: PathBuf) -> ClientUpdateEnvironment {
    let verification_summary =
        "SHA-256 checksum and release manifest verified (Linux packages are not code-signed)."
            .to_owned();
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => {
            return ClientUpdateEnvironment {
                app_version,
                platform: TargetPlatform::LinuxX64,
                target: InstallTarget::ManualOnly,
                work_dir,
                manual_reason: Some(
                    "Tot could not determine its running executable path. Install updates manually."
                        .into(),
                ),
                verification_summary,
                test_cdn_origin: None,
                test_relaunch_cmd: None,
            };
        }
    };
    match detect_linux_target(&exe, &AppImageContext::from_process()) {
        Ok(target) => ClientUpdateEnvironment {
            app_version,
            platform: TargetPlatform::LinuxX64,
            verification_summary: if matches!(target, InstallTarget::LinuxAppImage { .. }) {
                APPIMAGE_VERIFICATION_SUMMARY.to_owned()
            } else {
                verification_summary
            },
            target,
            work_dir,
            manual_reason: None,
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
        Err(reason) => ClientUpdateEnvironment {
            app_version,
            platform: TargetPlatform::LinuxX64,
            target: InstallTarget::ManualOnly,
            work_dir,
            manual_reason: Some(reason),
            verification_summary,
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
    }
}

// ---------------------------------------------------------------------------
// State machine models
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StableSwitchScope {
    PairedDesktop,
    HostingDesktop,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct StableReturn {
    pub scope: StableSwitchScope,
    pub source_commit: String,
}

pub(super) const STABLE_RECOVERY: &str =
    "Keep using Latest, or back up this host and recover a compatible pre-Latest copy separately. Tot has not changed your installation or data.";

pub(super) fn check_stable_host_source(
    build: &snapshot_updates::InstalledBuild,
    installed_version: &str,
    manifest: &ReleaseManifest,
) -> Result<(), String> {
    let same_source = manifest.source_commit.as_deref() == Some(build.source_commit.as_str())
        && manifest.version == installed_version;
    let forward = manifest.source_commit.as_deref() != Some(build.source_commit.as_str())
        && is_newer_version(&manifest.version, installed_version)
        && matches!((build.sequence, manifest.sequence), (Some(current), Some(target)) if target > current);
    if build.channel == "snapshot" && !build.source_dirty
        && snapshot_updates::is_commit(&build.source_commit) && (same_source || forward)
    {
        return Ok(());
    }
    Err(format!("Stable v{} is not verified to support this host’s saved data. {STABLE_RECOVERY}", manifest.version))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClientUpdateOffer {
    pub version: String,
    pub release_url: String,
    pub(super) history: super::update_notes::UpdateHistory,
    pub(super) snapshot: Option<Snapshot>,
    pub(super) returning_to_stable: bool,
}

impl ClientUpdateOffer {
    pub fn display_version(&self) -> String {
        match &self.snapshot {
            Some(snapshot) => snapshot.display_version(snapshot.issued_at),
            None if self.returning_to_stable => format!("{} · Stable", self.version),
            None => self.version.clone(),
        }
    }

    pub(super) fn same_target(&self, other: &Self) -> bool {
        self.version == other.version && self.returning_to_stable == other.returning_to_stable
            && self.snapshot.as_ref().map(|s| (&s.source_commit, s.sequence, &s.assets))
            == other.snapshot.as_ref().map(|s| (&s.source_commit, s.sequence, &s.assets))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DownloadStage {
    Authorizing,
    Downloading,
    Verifying,
    Unpacking,
    Preparing,
    WaitingForProviderSession,
}

pub(super) const WAITING_FOR_PROVIDER_SESSION: &str =
    "Waiting for active work to save a resumable provider session.";

impl DownloadStage {
    pub fn label(self) -> &'static str {
        match self {
            Self::Authorizing => "authorizing",
            Self::Downloading => "downloading",
            Self::Verifying => "verifying",
            Self::Unpacking => "unpacking",
            Self::Preparing => "preparing",
            Self::WaitingForProviderSession => WAITING_FOR_PROVIDER_SESSION,
        }
    }

    fn to_u8(self) -> u8 {
        match self {
            Self::Authorizing => 0,
            Self::Downloading => 1,
            Self::Verifying => 2,
            Self::Unpacking => 3,
            Self::Preparing => 4,
            Self::WaitingForProviderSession => 5,
        }
    }

    fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Authorizing,
            1 => Self::Downloading,
            2 => Self::Verifying,
            3 => Self::Unpacking,
            5 => Self::WaitingForProviderSession,
            _ => Self::Preparing,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorContext {
    Check,
    Download,
    Install,
}

impl ErrorContext {
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Check => "Check failed",
            Self::Download => "Download failed",
            Self::Install => "Install failed",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StagedUpdate {
    pub version: String,
    pub snapshot_commit: Option<String>,
    pub(super) stable_return: Option<StableReturn>,
    /// Temporary staging directory beside the installed target.
    pub stage_dir: PathBuf,
    /// The staged `.app` bundle, bundle directory, or executable file to swap into place.
    pub staged_payload: PathBuf,
    /// True when swapping a directory (`.app` or Linux bundle dir), false for a single binary.
    pub payload_is_dir: bool,
    /// Honest verification report from staging.
    pub verified_summary: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClientUpdatePhase {
    Idle,
    Current {
        checked_at_ms: u64,
    },
    Available {
        offer: ClientUpdateOffer,
        checked_at_ms: u64,
    },
    Downloading {
        offer: ClientUpdateOffer,
        progress: u8,
        stage: DownloadStage,
    },
    Ready {
        offer: ClientUpdateOffer,
        staged: StagedUpdate,
    },
    Installing {
        version: String,
    },
    Error {
        context: ErrorContext,
        message: String,
        retained_offer: Option<ClientUpdateOffer>,
        retained_staged: Option<StagedUpdate>,
    },
}

#[derive(Clone, Debug)]
pub struct DownloadProgressTracker {
    percent: Arc<AtomicU8>,
    stage: Arc<AtomicU8>,
    last_error: Arc<Mutex<Option<String>>>,
    cancelled: Arc<AtomicBool>,
}

impl Default for DownloadProgressTracker {
    fn default() -> Self {
        Self {
            percent: Arc::new(AtomicU8::new(0)),
            stage: Arc::new(AtomicU8::new(DownloadStage::Authorizing.to_u8())),
            last_error: Arc::new(Mutex::new(None)),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl DownloadProgressTracker {
    pub(super) fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    pub(super) fn check_cancelled(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Acquire) {
            Err("Update preparation was cancelled.".into())
        } else {
            Ok(())
        }
    }

    pub fn set(&self, percent: u8, stage: DownloadStage) {
        self.percent.store(percent.min(100), Ordering::Relaxed);
        self.stage.store(stage.to_u8(), Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> (u8, DownloadStage) {
        (
            self.percent.load(Ordering::Relaxed),
            DownloadStage::from_u8(self.stage.load(Ordering::Relaxed)),
        )
    }

    #[allow(dead_code)]
    pub fn clear(&self) {
        self.cancelled.store(false, Ordering::Release);
        self.set(0, DownloadStage::Authorizing);
        if let Ok(mut guard) = self.last_error.lock() {
            *guard = None;
        }
    }
}

// ---------------------------------------------------------------------------
// Direct download URL validation & unauthenticated CDN fetch
// ---------------------------------------------------------------------------

const ALLOWED_CDN_HOSTS: &[&str] = &[
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];

/// Validates that a direct download ticket URL points ONLY to GitHub's release asset CDN
/// over HTTPS with no embedded credentials or custom port.
pub fn validate_release_download_url(raw: &str, test_cdn_origin: Option<&str>) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "Missing or invalid direct release download URL.")?;
    if let Some(allowed_origin) = test_cdn_origin
        && let Ok(expected) = Url::parse(allowed_origin)
        && url.scheme() == expected.scheme()
        && url.host_str() == expected.host_str()
        && url.port_or_known_default() == expected.port_or_known_default()
        && url.username().is_empty()
        && url.password().is_none()
    {
        return Ok(url);
    }
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !url
            .host_str()
            .is_some_and(|host| ALLOWED_CDN_HOSTS.contains(&host))
    {
        return Err("The release download URL is not a GitHub release asset.".into());
    }
    Ok(url)
}

fn parse_sha256_digest(digest: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = digest else {
        return Ok(None);
    };
    let hex = raw
        .strip_prefix("sha256:")
        .ok_or_else(|| "The direct update digest is not a sha256 checksum.".to_owned())?;
    if hex.len() != 64 || !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err("The direct update digest is not a sha256 checksum.".into());
    }
    Ok(Some(hex.to_owned()))
}

pub(super) fn direct_cdn_client() -> Result<Client, String> {
    // Separate unauthenticated client: Policy::none() ensures zero redirects and
    // zero credential leakage; no cookies or Authorization headers are ever sent.
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(15 * 60))
        .build()
        .map_err(|e| e.to_string())
}

fn sanitize_error_urls(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut rest = msg;
    while let Some(idx) = rest
        .find("https://release-assets.githubusercontent.com/")
        .or_else(|| rest.find("https://objects.githubusercontent.com/"))
    {
        out.push_str(&rest[..idx]);
        out.push_str("[GitHub release asset]");
        let after = &rest[idx..];
        let end = after.find(char::is_whitespace).unwrap_or(after.len());
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

struct AssetTarget<'a> {
    cdn: &'a Client,
    name: &'a str,
    destination: &'a Path,
    max_bytes: u64,
    test_cdn_origin: Option<&'a str>,
}

/// Resolves a direct download ticket via the authenticated host and streams the asset directly
/// from the validated CDN URL without host credentials or redirects, verifying size and SHA-256.
fn download_asset_to_file(
    client: &DesktopClient,
    version: &str,
    snapshot: Option<&Snapshot>,
    AssetTarget { cdn, name, destination, max_bytes, test_cdn_origin }: AssetTarget<'_>,
    progress: &DownloadProgressTracker,
    on_progress: Option<&dyn Fn(u64, u64)>,
    seed: Option<blocks::Seed<'_>>,
) -> Result<(String, u64), String> {
    'download: for attempt in 0..2 {
        progress.check_cancelled()?;
        let ticket: DownloadTicket = if let Some(snapshot) = snapshot {
            let asset = snapshot.asset(name).ok_or("The signed snapshot does not name this asset.")?;
            DownloadTicket {
                name: asset.name.clone(),
                size: asset.size,
                digest: Some(format!("sha256:{}", asset.sha256)),
                url: snapshot.download_url(cdn, name, Duration::from_secs(12))?.into(),
            }
        } else {
            client.resolve_desktop_update_ticket(version, name)?
        };
        if ticket.name != name || ticket.size == 0 || ticket.size > MAX_ARCHIVE_BYTES {
            return Err("The release download ticket does not match this asset.".into());
        }
        if ticket.size > max_bytes {
            return Err(format!("{name} is larger than Tot allows for an update."));
        }
        let url = match snapshot {
            Some(_) => Url::parse(&ticket.url).map_err(|_| "Invalid snapshot asset URL.")?,
            None => validate_release_download_url(&ticket.url, test_cdn_origin)?,
        };
        let ticket_digest = parse_sha256_digest(ticket.digest.as_deref())?;
        progress.check_cancelled()?;

        if attempt == 0 && let Some(seed) = seed.as_ref()
            && ticket_digest.as_deref().is_none_or(|expected| expected == seed.digest)
        {
            let built = blocks::reconstruct(seed, ticket.size, destination, progress, on_progress, |start, end| {
                let response = cdn.get(url.clone()).header("Range", format!("bytes={start}-{end}"))
                    .header("Accept-Encoding", "identity").send().ok()?;
                let expected = format!("bytes {start}-{end}/{}", ticket.size);
                if response.status().as_u16() != 206 ||
                    response.headers().get("content-range")?.to_str().ok()? != expected { return None; }
                Some(Box::new(response))
            });
            if built.is_some() { return Ok((seed.digest.to_owned(), ticket.size)); }
            let _ = fs::remove_file(destination);
            progress.check_cancelled()?;
        }

        let response = match cdn.get(url.clone()).header("cache-control", "no-store")
            .header("Accept-Encoding", "identity").send() {
            Ok(response) => response,
            Err(e) if attempt == 0 && (e.is_connect() || e.is_timeout()) => continue,
            Err(_) => return Err("The update download failed. Check this computer's connection and retry.".into()),
        };

        let status = response.status();
        if attempt == 0 && matches!(status.as_u16(), 502..=504) { continue; }
        if snapshot.is_none() && matches!(status.as_u16(), 401 | 403) && attempt == 0 {
            continue;
        }
        if status.is_redirection() {
            return Err("The direct update download attempted an unexpected redirect.".into());
        }
        if !status.is_success() {
            return Err(if snapshot.is_some() {
                "The verified Latest package could not be downloaded. Check for updates again.".into()
            } else {
                "GitHub could not deliver this update. Retry to obtain a fresh download URL.".into()
            });
        }

        if let Some(content_len) = response.content_length()
            && content_len > max_bytes
        {
            return Err(format!("{name} is larger than Tot allows for an update."));
        }

        let _ = fs::remove_file(destination);
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut file = opts
            .open(destination)
            .map_err(|_| format!("Could not create staging file for {name}."))?;

        let mut reader = response;
        let mut hasher = Sha256::new();
        let mut received: u64 = 0;
        let mut buf = [0u8; 64 * 1024];
        let total = ticket.size;
        let mut resumed = false;
        loop {
            progress.check_cancelled()?;
            let n = match reader.read(&mut buf) {
                Ok(0) if received == total => break,
                Ok(0) | Err(_) if attempt == 0 => {
                    progress.check_cancelled()?;
                    // Keep the verified prefix in the running hash. Only append an
                    // exact range from this ticket, otherwise start over once.
                    if !resumed && received > 0 && received < total && ticket_digest.is_some() {
                        let range = format!("bytes {received}-{}/{total}", total - 1);
                        if let Ok(rest) = cdn.get(url.clone())
                            .header("Range", format!("bytes={received}-"))
                            .header("Accept-Encoding", "identity").send()
                            && rest.status().as_u16() == 206
                            && rest.headers().get("content-range").and_then(|v| v.to_str().ok()) == Some(range.as_str())
                        {
                            reader = rest;
                            resumed = true;
                            continue;
                        }
                    }
                    let _ = fs::remove_file(destination);
                    continue 'download;
                }
                Err(_) => return Err(format!("{name} download was interrupted. Try again.")),
                Ok(0) => break,
                Ok(n) => n,
            };
            received = received.saturating_add(n as u64);
            if received > max_bytes || received > total {
                let _ = fs::remove_file(destination);
                return Err(format!("{name} is larger than Tot allows for an update."));
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n])
                .map_err(|_| format!("Could not write {name} to disk."))?;
            if let Some(cb) = on_progress {
                cb(received, total);
            }
        }
        file.flush()
            .map_err(|_| format!("Could not flush {name} to disk."))?;
        if received != total {
            let _ = fs::remove_file(destination);
            return Err(format!("{name} was cut short. Try again."));
        }
        let actual_sha256 = hex_lower(&hasher.finalize());
        if let Some(expected) = ticket_digest
            && actual_sha256 != expected
        {
            let _ = fs::remove_file(destination);
            return Err("The direct update download failed its integrity check.".into());
        }
        return Ok((actual_sha256, received));
    }
    Err("The direct update download could not be authorized.".into())
}

pub(super) fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

// ---------------------------------------------------------------------------
// Checksum, manifest, archive & payload verification
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedChecksums {
    pub archive: String,
    pub manifest: String,
}

/// The published `.sha256` file must describe exactly the expected archive and manifest.
pub fn parse_checksums(text: &str, names: &AssetNames) -> Result<ParsedChecksums, String> {
    let mut found: HashMap<&str, &str> = HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((digest, filename)) = line.trim_end_matches('\r').split_once("  ") else {
            return Err("The update checksum file is malformed.".into());
        };
        if digest.len() != 64
            || !digest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            || filename.is_empty()
            || filename.chars().any(char::is_whitespace)
            || found.contains_key(filename)
        {
            return Err("The update checksum file is malformed.".into());
        }
        found.insert(filename, digest);
    }
    if found.len() != 2 {
        return Err(
            "The update checksum file does not describe exactly the expected archive and manifest."
                .into(),
        );
    }
    let archive = found
        .get(names.archive.as_str())
        .ok_or_else(|| {
            "The update checksum file does not describe exactly the expected archive and manifest."
                .to_owned()
        })?
        .to_string();
    let manifest = found
        .get(names.manifest.as_str())
        .ok_or_else(|| {
            "The update checksum file does not describe exactly the expected archive and manifest."
                .to_owned()
        })?
        .to_string();
    Ok(ParsedChecksums { archive, manifest })
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    pub schema_version: u64,
    #[serde(default)]
    pub shell: Option<String>,
    pub host_program: Option<String>,
    pub service_mode: Option<String>,
    #[serde(default)]
    pub electron: Option<serde_json::Value>,
    pub product: String,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub archive: String,
    #[serde(default)]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub channel: Option<String>,
    #[serde(default)]
    pub source_repository: Option<String>,
    #[serde(default)]
    pub source_tag: Option<String>,
    #[serde(default)]
    pub source_commit: Option<String>,
    #[serde(default)]
    pub source_branch: Option<String>,
    #[serde(default)]
    pub sequence: Option<u64>,
    pub sha256: String,
    #[serde(default)]
    pub archive_size: Option<u64>,
    #[serde(default)]
    pub signing: Option<String>,
    #[serde(default)]
    pub executable: Option<String>,
    #[serde(default)]
    pub executable_sha256: Option<String>,
    #[serde(default)]
    pub notarization: Option<String>,
    #[serde(default)]
    pub app_image: Option<String>,
    #[serde(default)]
    pub app_image_sha256: Option<String>,
    #[serde(default)]
    pub app_image_size: Option<u64>,
}

pub(super) fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The release manifest binds the AppImage by exact name, SHA-256 and (when recorded) size.
pub fn verify_appimage_manifest(
    manifest: &ReleaseManifest,
    expected_version: &str,
) -> Result<(String, String, Option<u64>), String> {
    let name = appimage_asset_name(expected_version);
    if manifest.app_image.as_deref() != Some(name.as_str()) {
        return Err("The update manifest does not name this release's AppImage.".into());
    }
    let digest = manifest.app_image_sha256.as_deref().unwrap_or("");
    if !is_sha256_hex(digest) {
        return Err("The update manifest is missing a valid appImageSha256 digest.".into());
    }
    if manifest
        .app_image_size
        .is_some_and(|size| size == 0 || size > MAX_ARCHIVE_BYTES)
    {
        return Err("The update manifest records an invalid AppImage size.".into());
    }
    Ok((name, digest.to_owned(), manifest.app_image_size))
}

#[cfg(test)]
pub fn verify_manifest(
    manifest: &ReleaseManifest,
    expected_version: &str,
    platform: TargetPlatform,
    names: &AssetNames,
    expected_archive_sha256: &str,
    require_developer_id: bool,
) -> Result<(), String> {
    verify_package_manifest(manifest, expected_version, platform, names, expected_archive_sha256, require_developer_id, None)
}

pub(super) fn verify_package_manifest(
    manifest: &ReleaseManifest,
    expected_version: &str,
    platform: TargetPlatform,
    names: &AssetNames,
    expected_archive_sha256: &str,
    require_developer_id: bool,
    snapshot: Option<&Snapshot>,
) -> Result<(), String> {
    let want_platform = platform.platform_str().ok_or("Unsupported platform.")?;
    let want_arch = platform.arch_str().ok_or("Unsupported architecture.")?;
    let want_tag = format!("v{expected_version}");

    if manifest.electron.is_some() || manifest.shell.as_deref() != Some("rune-native") {
        return Err("The update manifest is not a native Rune Tot package.".into());
    }
    if manifest.host_program.as_deref() != Some("blood-v1")
        || manifest.service_mode.as_deref() != Some("supervised-native")
    {
        return Err("Choose an update that includes Tot’s supervised Blood host.".into());
    }
    if manifest.schema_version != 1
        || manifest.product != "Tot"
        || manifest.version != expected_version
        || manifest.platform != want_platform
        || manifest.arch != want_arch
        || manifest.archive != names.archive
        || manifest.source_repository.as_deref() != Some(SOURCE_REPOSITORY)
        || !match snapshot {
            Some(snapshot) => manifest.channel.as_deref() == Some("snapshot")
                && manifest.source_tag.is_none()
                && manifest.source_branch.as_deref() == Some("main")
                && manifest.source_commit.as_deref() == Some(snapshot.source_commit.as_str())
                && manifest.sequence == Some(snapshot.sequence),
            None => manifest.channel.as_deref() == Some("release")
                && manifest.source_tag.as_deref() == Some(want_tag.as_str()),
        }
        || manifest.sha256 != expected_archive_sha256
    {
        return Err("The update manifest does not match the selected Tot release.".into());
    }
    let commit = manifest.source_commit.as_deref().unwrap_or("");
    if commit.len() != 40 || !commit.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err("The update manifest does not name an exact source commit.".into());
    }
    let exe_sha = manifest.executable_sha256.as_deref().unwrap_or("");
    if exe_sha.len() != 64 || !exe_sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err("The update manifest is missing a valid executableSha256 digest.".into());
    }
    if platform == TargetPlatform::DarwinArm64 {
        if manifest.bundle_id.as_deref() != Some(BUNDLE_ID) {
            return Err("The update manifest bundle identifier does not match Tot.".into());
        }
        if require_developer_id {
            let signing = manifest.signing.as_deref().unwrap_or("");
            if !signing.starts_with("Developer ID Application") {
                return Err(
                    "This Tot app is Developer ID signed and refuses an unsigned or ad-hoc update."
                        .into(),
                );
            }
        }
    }
    if let Some(exe) = &manifest.executable
        && !is_safe_relative_path(exe)
    {
        return Err("The update manifest specifies an unsafe executable path.".into());
    }
    Ok(())
}

fn is_safe_relative_path(path: &str) -> bool {
    if path.is_empty()
        || path.len() > 1024
        || path.starts_with('/')
        || path.contains('\\')
        || path.bytes().any(|b| b <= 0x1F || b == 0x7F)
    {
        return false;
    }
    !path.split('/').any(|seg| seg == "..")
}

pub fn verify_archive_entries(entries: &[String], platform: TargetPlatform) -> Result<(), String> {
    if entries.is_empty() || entries.len() > MAX_ARCHIVE_ENTRIES {
        return Err("The update archive has an unexpected size.".into());
    }
    for entry in entries {
        if !is_safe_relative_path(entry) {
            return Err("The update archive contains an unexpected path.".into());
        }
        if platform == TargetPlatform::DarwinArm64 && !entry.starts_with("Tot.app/") {
            return Err("The update archive contains an unexpected path outside Tot.app.".into());
        }
    }
    Ok(())
}

pub fn parse_unzip_totals_bytes(output: &str) -> Result<u64, String> {
    // `unzip -Zt` outputs e.g.: `12 files, 45678 bytes uncompressed, 12345 bytes compressed:  73.0%`
    for line in output.lines() {
        if let Some(before) = line.split(" bytes uncompressed").next()
            && let Some(num_str) = before.split_whitespace().last()
            && let Ok(bytes) = num_str.parse::<u64>()
        {
            return Ok(bytes);
        }
    }
    Err("Could not verify the uncompressed size of the update archive.".into())
}

/// Walks an extracted directory tree: only regular files, directories, and relative symlinks
/// that resolve strictly inside `root`; no setuid/setgid bits; bounded entry count.
pub fn verify_extracted_tree(root: &Path) -> Result<usize, String> {
    let canonical_root = fs::canonicalize(root)
        .map_err(|_| "Could not inspect the extracted update directory.".to_owned())?;
    let mut count = 0usize;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|_| "Could not read extracted update files.".to_owned())?;
        for entry in entries {
            let entry = entry.map_err(|_| "Could not read extracted update entry.".to_owned())?;
            count += 1;
            if count > MAX_ARCHIVE_ENTRIES {
                return Err("The update archive has too many files.".into());
            }
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)
                .map_err(|_| "Could not inspect extracted update file.".to_owned())?;
            if meta.file_type().is_symlink() {
                let target = fs::read_link(&path)
                    .map_err(|_| "Could not inspect link inside update archive.".to_owned())?;
                if target.is_absolute() {
                    return Err("The update archive contains a link that leaves the app.".into());
                }
                let parent = path.parent().unwrap_or(root);
                let joined = normalize_lexical(&parent.join(&target));
                let rel_root = normalize_lexical(root);
                let canon_ok = joined.starts_with(&rel_root)
                    || fs::canonicalize(&path)
                        .ok()
                        .is_some_and(|c| c.starts_with(&canonical_root));
                if !canon_ok || !joined.starts_with(&rel_root) {
                    return Err("The update archive contains a link that leaves the app.".into());
                }
            } else if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o6000 != 0 {
                        return Err(
                            "The update archive contains a file with unsafe permissions.".into(),
                        );
                    }
                }
            } else {
                return Err("The update archive contains an unexpected file type.".into());
            }
        }
    }
    Ok(count)
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Verifies a 64-bit ELF binary header for the expected Linux architecture.
pub fn verify_elf_binary(path: &Path, expected_arch: &str) -> Result<(), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|_| "The update's executable is missing.".to_owned())?;
    if !meta.is_file() {
        return Err("The update's executable is not a regular file.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err("The update's executable permissions are missing.".into());
        }
    }
    let mut header = [0u8; 20];
    let mut file = fs::File::open(path)
        .map_err(|_| "Could not open the update's executable for verification.".to_owned())?;
    file.read_exact(&mut header)
        .map_err(|_| "The update's executable is truncated or invalid.".to_owned())?;
    // ELF magic: 0x7f 'E' 'L' 'F', class 2 (64-bit), little-endian (1)
    if &header[0..4] != b"\x7fELF" || header[4] != 2 || header[5] != 1 {
        return Err("The update is not a 64-bit little-endian Linux ELF executable.".into());
    }
    let e_machine = u16::from_le_bytes([header[18], header[19]]);
    let want_machine = match expected_arch {
        "x64" => 0x3Eu16,   // EM_X86_64
        "arm64" => 0xB7u16, // EM_AARCH64
        _ => return Err("Unsupported Linux architecture.".into()),
    };
    if e_machine != want_machine {
        return Err(format!(
            "The update executable architecture does not match Linux {expected_arch}."
        ));
    }
    Ok(())
}

fn verify_linux_executable_version(exe: &Path, expected_version: &str) -> Result<(), String> {
    let output = Command::new(exe)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Could not execute the staged Tot binary to verify its version.".to_owned())?;
    if !output.status.success() {
        return Err("The staged Tot binary failed its --version self-check.".into());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let reported = stdout.trim();
    if !reported
        .split_whitespace()
        .any(|tok| tok == expected_version || tok == format!("v{expected_version}"))
    {
        return Err(format!(
            "The staged Tot binary reported \"{reported}\", expected v{expected_version}."
        ));
    }
    Ok(())
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path)
        .map_err(|_| format!("Could not open {} for integrity verification.", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| format!("Could not read {} for integrity verification.", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_lower(&hasher.finalize()))
}

fn verify_release_metadata_if_present(
    resources_dir: &Path,
    expected_version: &str,
) -> Result<(), String> {
    let release_json = resources_dir.join("tot-release.json");
    if !release_json.is_file() {
        return Ok(());
    }
    let text = fs::read_to_string(&release_json)
        .map_err(|_| "Could not read packaged tot-release.json.".to_owned())?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "Packaged tot-release.json is malformed.".to_owned())?;
    if value.get("version").and_then(|v| v.as_str()) != Some(expected_version) {
        return Err("Packaged tot-release.json version does not match the selected release.".into());
    }
    Ok(())
}

pub(super) fn verify_stable_return_payload(
    resources: &Path,
    manifest: &ReleaseManifest,
    target: &StableReturn,
) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_slice(
        &fs::read(resources.join("tot-release.json")).map_err(|_| "The Stable package has no build identity.")?,
    ).map_err(|_| "The Stable package has an invalid build identity.")?;
    if value["version"] != manifest.version || value["channel"] != "release"
        || value["sourceCommit"] != target.source_commit || value["sourceTag"] != format!("v{}", manifest.version)
        || value["sequence"].as_u64() != manifest.sequence
    {
        return Err("The Stable package does not match its verified release manifest.".into());
    }
    Ok(())
}

/// Only for new package candidates. Old installations can still supply migration data.
pub fn blood_host_release(root: &Path) -> Result<serde_json::Value, String> {
    let invalid = "The package does not contain a compatible Blood host.";
    let dir = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_dir());
    let file = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_file());
    let metadata = root.join("tot-host-release.json");
    if !root.is_absolute()
        || !dir(root)
        || !dir(&root.join("bin"))
        || !file(&root.join("bin/tot-host"))
        || !file(&metadata)
    {
        return Err(invalid.into());
    }
    let launcher = root.join("bin/node");
    let marker = root.join("scripts/host-install.js");
    let bridge = file(&launcher) && dir(&root.join("scripts")) && file(&marker)
        && fs::metadata(&marker).is_ok_and(|m| m.len() == 0)
        && fs::read(&launcher).is_ok_and(|b| b == include_bytes!("../../../../scripts/host-update-bridge.sh"));
    for old in ["bin/node", "runtime", "scripts/host-install.js", "scripts/host-install.ts"] {
        if bridge && matches!(old, "bin/node" | "scripts/host-install.js") {
            continue;
        }
        let entry = root.join(old).symlink_metadata();
        if !matches!(entry, Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            return Err(invalid.into());
        }
    }
    let bytes = fs::read(metadata).map_err(|_| invalid)?;
    let release: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| invalid)?;
    if release["product"] != "Tot" || release["hostProgram"] != "blood-v1" {
        return Err(invalid.into());
    }
    Ok(release)
}

pub(super) fn verify_packaged_identity(
    resources: &Path,
    host: &Path,
    manifest: &ReleaseManifest,
    snapshot: Option<&Snapshot>,
) -> Result<(), String> {
    let host = blood_host_release(host)?;
    if host["version"] != manifest.version
        || host["sourceCommit"].as_str() != manifest.source_commit.as_deref()
    {
        return Err("The Blood host does not match the selected desktop release.".into());
    }
    let Some(snapshot) = snapshot else { return Ok(()) };
    let bytes = fs::read(resources.join("tot-release.json"))
        .map_err(|_| "Snapshot build metadata is missing.")?;
    let app: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|_| "Snapshot build metadata is invalid.")?;
    if app["channel"] != "snapshot" || app["sequence"].as_u64() != Some(snapshot.sequence)
        || [app, host].iter().any(|m| {
            m["version"].as_str() != Some(snapshot.version.as_str())
                || m["sourceCommit"].as_str() != Some(snapshot.source_commit.as_str())
        })
    {
        return Err("The packaged desktop and host do not match the verified Latest commit.".into());
    }
    Ok(())
}

fn locate_linux_staged_payload(
    stage_dir: &Path,
    manifest: &ReleaseManifest,
    want_bundle_dir: bool,
) -> Result<(PathBuf, PathBuf, bool), String> {
    let exe_name = manifest.executable.as_deref().unwrap_or("tot");

    // Primary packaged layout: `Tot-linux-x64/tot` (single top-level bundle directory).
    let top: Vec<PathBuf> = fs::read_dir(stage_dir)
        .map_err(|_| "Could not read staged update directory.".to_owned())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .collect();

    if top.len() == 1 && top[0].is_dir() {
        let bundle_dir = &top[0];
        for name in [exe_name, "tot", "tot-rune"] {
            let candidate = bundle_dir.join(name);
            if candidate.is_file() {
                return if want_bundle_dir {
                    Ok((bundle_dir.clone(), candidate, true))
                } else {
                    Ok((candidate.clone(), candidate, false))
                };
            }
        }
    }

    // Fallback: relative executable path or root binary inside the archive.
    for rel in [exe_name, "tot", "tot-rune"] {
        let candidate = stage_dir.join(rel);
        if candidate.is_file() {
            if want_bundle_dir
                && let Some(parent) = candidate.parent()
                && parent != stage_dir
            {
                return Ok((parent.to_path_buf(), candidate, true));
            }
            return Ok((candidate.clone(), candidate, false));
        }
    }
    Err("The Linux update archive does not contain a Tot executable.".into())
}

fn run_cmd_capture(program: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run {program}: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        return Err(if stderr.is_empty() {
            format!("{program} exited with status {}", out.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(super) fn unpack_update(
    archive_path: &Path,
    stage_dir: &Path,
    platform: TargetPlatform,
    progress: &DownloadProgressTracker,
) -> Result<(), String> {
    let archive_str = archive_path.to_string_lossy().into_owned();
    let entry_list = run_cmd_capture("unzip", &["-Z1", &archive_str])
        .map_err(|_| "Could not inspect the downloaded update archive.".to_owned())?;
    let entries: Vec<String> = entry_list
        .lines()
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect();
    verify_archive_entries(&entries, platform)?;

    let totals = run_cmd_capture("unzip", &["-Zt", &archive_str])
        .map_err(|_| "Could not inspect the update archive uncompressed size.".to_owned())?;
    let unpacked_bytes = parse_unzip_totals_bytes(&totals)?;
    if unpacked_bytes > MAX_UNPACKED_BYTES {
        return Err("The update archive unpacks larger than Tot allows.".into());
    }

    progress.set(100, DownloadStage::Unpacking);
    create_private_dir(stage_dir)?;
    let stage_str = stage_dir.to_string_lossy().into_owned();

    match platform {
        TargetPlatform::DarwinArm64 => {
            run_cmd_capture("/usr/bin/ditto", &["-x", "-k", &archive_str, &stage_str])
                .map_err(|_| "Could not unpack the Mac update archive.".to_owned())?;
        }
        TargetPlatform::LinuxX64 => {
            run_cmd_capture("unzip", &["-q", &archive_str, "-d", &stage_str])
                .map_err(|_| "Could not unpack the Linux update archive.".to_owned())?;
        }
        TargetPlatform::Unsupported(msg) => return Err(msg.to_owned()),
    }

    progress.set(100, DownloadStage::Preparing);
    verify_extracted_tree(stage_dir)?;
    Ok(())
}

pub(super) fn verify_mac_bundle(
    stage_dir: &Path,
    expected_version: &str,
    expected_executable_sha256: &str,
    installed_identity: Option<&MacSigningIdentity>,
) -> Result<(PathBuf, String), String> {
    let top: Vec<String> = fs::read_dir(stage_dir)
        .map_err(|_| "Could not read staged Mac update directory.".to_owned())?
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect();
    if top.len() != 1 || top[0] != "Tot.app" {
        return Err("The update archive contains unexpected files outside Tot.app.".into());
    }
    let app = stage_dir.join("Tot.app");
    let app_str = app.to_string_lossy().into_owned();
    let plist = app.join("Contents/Info.plist");
    let plist_str = plist.to_string_lossy().into_owned();

    let read_plist = |key: &str| -> Result<String, String> {
        run_cmd_capture("/usr/bin/plutil", &["-extract", key, "raw", "-o", "-", &plist_str])
            .map(|s| s.trim().to_owned())
    };
    let bundle_id = read_plist("CFBundleIdentifier")
        .map_err(|_| "The update's app metadata is missing CFBundleIdentifier.".to_owned())?;
    let short_ver = read_plist("CFBundleShortVersionString")
        .map_err(|_| "The update's app metadata is missing CFBundleShortVersionString.".to_owned())?;
    let exec_name = read_plist("CFBundleExecutable")
        .map_err(|_| "The update's app metadata is missing CFBundleExecutable.".to_owned())?;
    if bundle_id != BUNDLE_ID || short_ver != expected_version || exec_name != "tot" {
        return Err("The update's app metadata does not match the selected Tot release.".into());
    }

    let executable = app.join("Contents/MacOS").join(&exec_name);
    let info = fs::symlink_metadata(&executable)
        .map_err(|_| "The update's app executable is missing.".to_owned())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if !info.is_file() || info.permissions().mode() & 0o111 == 0 {
            return Err("The update's app executable permissions are missing.".into());
        }
    }
    if sha256_file(&executable)? != expected_executable_sha256 {
        return Err("The update's Mac executable failed its SHA-256 integrity check.".into());
    }
    verify_release_metadata_if_present(&app.join("Contents/Resources"), expected_version)?;
    let exe_str = executable.to_string_lossy().into_owned();
    let file_desc = run_cmd_capture("/usr/bin/file", &["-b", &exe_str])?;
    if !file_desc.contains("Mach-O 64-bit") || !file_desc.contains("arm64") {
        return Err("The update is not an arm64-only Mac app.".into());
    }
    if let Ok(min_os) = read_plist("LSMinimumSystemVersion")
        && !min_os.is_empty()
    {
        let current_os = run_cmd_capture("/usr/bin/sw_vers", &["-productVersion"])?
            .trim()
            .to_owned();
        if !os_version_at_least(&current_os, &min_os) {
            return Err(format!("This Tot update requires macOS {min_os} or newer."));
        }
    }

    // Verify sealed bundle signature.
    run_cmd_capture("/usr/bin/codesign", &["--verify", "--deep", "--strict", &app_str])
        .map_err(|_| "The downloaded Mac app failed its code signature verification.".to_owned())?;

    let staged_identity = mac_signing_identity(&app);
    if let Some(installed) = installed_identity {
        let Some(staged) = staged_identity.as_ref() else {
            return Err(
                "This Tot app is Developer ID signed and refuses an update without a Developer ID signature."
                    .into(),
            );
        };
        if staged.team_id != installed.team_id {
            return Err(
                "This Tot update is not signed by the same Apple developer team as the installed app."
                    .into(),
            );
        }
        let requirement = mac_requirement_argument(&installed.team_id);
        run_cmd_capture(
            "/usr/bin/codesign",
            &["--verify", "--deep", "--strict", &requirement, &app_str],
        )
        .map_err(|_| "The downloaded Mac app does not satisfy Tot's code signing requirement.".to_owned())?;
        run_cmd_capture("/usr/sbin/spctl", &["--assess", "--type", "execute", &app_str])
            .map_err(|_| "macOS Gatekeeper rejected the downloaded Mac app.".to_owned())?;
        return Ok((
            app,
            format!(
                "Verified Developer ID team {}, notarization, manifest, and SHA-256.",
                installed.team_id
            ),
        ));
    }
    let summary = if staged_identity.is_some() {
        "Verified Developer ID signature, manifest, and SHA-256.".into()
    } else {
        "Verified sealed ad-hoc bundle signature, manifest, and SHA-256.".into()
    };
    Ok((app, summary))
}

// ---------------------------------------------------------------------------
// Host update check + full staging pipeline
// ---------------------------------------------------------------------------

pub fn check_client_update(
    client: &DesktopClient,
    current_version: &str,
    refresh: bool,
) -> Result<Option<ClientUpdateOffer>, String> {
    select_stable_offer(client.fetch_desktop_update_check(current_version, refresh)?, current_version, false)
}

pub(super) fn select_stable_offer(
    check: DesktopReleaseCheck,
    current_version: &str,
    returning_to_stable: bool,
) -> Result<Option<ClientUpdateOffer>, String> {
    if !returning_to_stable && !check.available {
        return Ok(None);
    }
    if returning_to_stable && !check.version.as_deref().is_some_and(|v| parse_stable_version(v).is_some()) {
        return Err("No published Stable release is available. This desktop is still running Latest.".into());
    }
    let version = check
        .version
        .as_ref()
        .filter(|v| is_release_version(v) && (returning_to_stable || is_newer_version(v, current_version)))
        .cloned()
        .ok_or_else(|| "The Tot host returned an invalid release identity.".to_owned())?;
    let public_url = format!("https://github.com/hapwi/tot-releases/releases/tag/v{version}");
    let legacy_url = format!("https://github.com/{SOURCE_REPOSITORY}/releases/tag/v{version}");
    let expected_url = check.release_url.as_deref().unwrap_or_default();
    if expected_url != public_url && expected_url != legacy_url {
        return Err("The Tot host returned an invalid release identity.".into());
    }
    let history = super::update_notes::stable_history(&check, current_version, returning_to_stable);
    Ok(Some(ClientUpdateOffer {
        version,
        release_url: expected_url.to_owned(),
        history,
        snapshot: None,
        returning_to_stable,
    }))
}

pub(super) fn check_desktop_channel(
    client: &DesktopClient,
    env: &ClientUpdateEnvironment,
    channel: UpdateChannel,
    refresh: bool,
) -> Result<Option<ClientUpdateOffer>, String> {
    if channel == UpdateChannel::Stable {
        let returning = snapshot_updates::running_snapshot();
        if returning && let Some(reason) = &env.manual_reason {
            return Err(format!("Tot is still running Latest. {reason}"));
        }
        return select_stable_offer(
            client.fetch_desktop_update_check(&env.app_version, refresh)?,
            &env.app_version,
            returning,
        );
    }
    if let Some(reason) = &env.manual_reason {
        return Err(reason.clone());
    }
    if matches!(env.target, InstallTarget::MacApp { developer_id_signed: false, .. }) {
        return Err("Latest requires a Developer ID-signed installation of Tot on this Mac.".into());
    }
    let snapshot = snapshot_updates::check(
        env.platform, matches!(env.target, InstallTarget::LinuxAppImage { .. }),
        &env.channel_state_dir(), &env.app_version,
    )?;
    if let Some(snapshot) = &snapshot {
        snapshot_updates::save_issued_at(&env.channel_state_dir(), snapshot);
    }
    Ok(snapshot.map(|snapshot| ClientUpdateOffer {
        version: snapshot.version.clone(),
        release_url: String::new(),
        history: Default::default(),
        snapshot: Some(snapshot),
        returning_to_stable: false,
    }))
}

pub(super) fn create_private_dir(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(path)
        .map_err(|_| format!("Could not create private update directory {}.", path.display()))
}

fn target_parent_dir(target: &InstallTarget) -> Result<PathBuf, String> {
    let p = match target {
        InstallTarget::MacApp { app_path, .. } => app_path.parent(),
        InstallTarget::LinuxBinary { exe_path } => exe_path.parent(),
        InstallTarget::LinuxBundleDir { app_dir, .. } => app_dir.parent(),
        InstallTarget::LinuxAppImage { image_path, .. } => image_path.parent(),
        InstallTarget::ManualOnly => None,
    };
    p.map(Path::to_path_buf)
        .ok_or_else(|| "In-app self-update is not available for this installation.".to_owned())
}

pub fn stage_client_update(
    client: &DesktopClient,
    env: &ClientUpdateEnvironment,
    version: &str,
    progress: &DownloadProgressTracker,
) -> Result<StagedUpdate, String> {
    stage_desktop_update(client, env, version, None, None, true, progress)
}

pub(super) fn stage_desktop_update(
    client: &DesktopClient,
    env: &ClientUpdateEnvironment,
    version: &str,
    snapshot: Option<&Snapshot>,
    stable_scope: Option<StableSwitchScope>,
    prepare_host: bool,
    progress: &DownloadProgressTracker,
) -> Result<StagedUpdate, String> {
    if let Some(reason) = &env.manual_reason {
        return Err(reason.clone());
    }
    if stable_scope.is_some() && (snapshot.is_some() || !snapshot_updates::running_snapshot()
        || UpdateChannel::load(&env.channel_state_dir()) != UpdateChannel::Stable
        || parse_stable_version(version).is_none())
    {
        return Err("Choose Stable and check for updates again.".into());
    }
    if let Some(snapshot) = snapshot {
        if snapshot.version != version || snapshot.expires_at <= snapshot_updates::now_seconds()
            || !snapshot.newer_than(&snapshot_updates::installed_build(), &env.app_version)
        {
            return Err("The verified Latest offer changed or expired. Check again.".into());
        }
        snapshot_updates::record_snapshot(&env.channel_state_dir(), snapshot)?;
    } else if stable_scope.is_none() && (!is_release_version(version) || !is_newer_version(version, &env.app_version)) {
        return Err("The selected release is not newer than this Tot version.".into());
    }
    let snapshot_commit = snapshot.map(|s| s.source_commit.clone());
    progress.set(0, DownloadStage::Authorizing);

    let names = asset_names(version, env.platform)?;
    let work = env.work_dir.join(format!("v{version}-{}", uuid::Uuid::new_v4()));
    let _ = fs::remove_dir_all(&work);
    create_private_dir(&work)?;

    let parent_dir = target_parent_dir(&env.target)?;
    // Settings and the host controller can each hold a verified update here.
    // Only the owner of a stage can discard it.
    let stage_dir = parent_dir.join(format!("{STAGE_PREFIX}{}", uuid::Uuid::new_v4()));

    let result = (|| -> Result<StagedUpdate, String> {
        let manifest_path = work.join(&names.manifest);
        let checksums_path = work.join(&names.checksums);
        let archive_path = work.join(&names.archive);

        // Reuse unauthenticated connections across metadata, range requests
        // and payloads. Never pass the credentialed host client to the CDN.
        let cdn = direct_cdn_client()?;
        let manifest_download = || download_asset_to_file(
            client,
            version,
            snapshot,
            AssetTarget {
                    cdn: &cdn,
                    name: &names.manifest,
                    destination: &manifest_path,
                    max_bytes: MAX_METADATA_BYTES,
                    test_cdn_origin: env.test_cdn_origin.as_deref(),
                },
            progress,
            None, None,
        );
        let (manifest_sha256, expected) = if let Some(snapshot) = snapshot {
            (manifest_download()?.0, ParsedChecksums {
                manifest: snapshot.assets.manifest.sha256.clone(),
                archive: snapshot.assets.archive.sha256.clone(),
            })
        } else {
            let manifest = std::thread::scope(|scope| {
                let manifest = scope.spawn(manifest_download);
                let checksums = download_asset_to_file(
                    client, version, None, AssetTarget {
                            cdn: &cdn,
                            name: &names.checksums,
                            destination: &checksums_path,
                            max_bytes: MAX_METADATA_BYTES,
                            test_cdn_origin: env.test_cdn_origin.as_deref(),
                        }, progress, None, None,
                );
                let manifest = manifest.join().map_err(|_| "The update manifest download did not finish.")?;
                checksums?;
                manifest
            })?;
            let checksums_text = fs::read_to_string(&checksums_path)
                .map_err(|_| "Could not read downloaded update checksums.".to_owned())?;
            (manifest.0, parse_checksums(&checksums_text, &names)?)
        };
        if manifest_sha256 != expected.manifest {
            return Err("The downloaded update manifest failed its integrity check.".into());
        }

        let manifest_text = fs::read_to_string(&manifest_path)
            .map_err(|_| "Could not read downloaded update manifest.".to_owned())?;
        let manifest: ReleaseManifest = serde_json::from_str(&manifest_text)
            .map_err(|_| "The downloaded update manifest is malformed.".to_owned())?;
        let installed_mac_identity = match &env.target {
            InstallTarget::MacApp {
                app_path,
                developer_id_signed: true,
            } => Some(mac_signing_identity(app_path).ok_or_else(|| {
                "Tot could not read the installed app's Developer ID team. Install the update manually."
                    .to_owned()
            })?),
            _ => None,
        };
        if (snapshot.is_some() || stable_scope.is_some()) && env.platform == TargetPlatform::DarwinArm64
            && installed_mac_identity.is_none()
        {
            return Err("Switching builds requires a Developer ID-signed installation of Tot.".into());
        }
        verify_package_manifest(
            &manifest,
            version,
            env.platform,
            &names,
            &expected.archive,
            installed_mac_identity.is_some(),
            snapshot,
        )?;
        if let Some(installed) = &installed_mac_identity {
            verify_mac_release_provenance(&manifest, installed)?;
        }

        let stable_return = stable_scope.map(|scope| {
            if scope == StableSwitchScope::HostingDesktop {
                check_stable_host_source(&snapshot_updates::installed_build(), &env.app_version, &manifest)?;
            }
            Ok::<_, String>(StableReturn {
                scope,
                source_commit: manifest.source_commit.clone().ok_or("Missing verified release source.")?,
            })
        }).transpose()?;
        let map = blocks::parse(&manifest_text);
        let archive_cache = env.work_dir.join("verified-archive.zip");
        if matches!(env.target, InstallTarget::LinuxAppImage { .. }) {
            return stage_appimage(client, &cdn, env, version, snapshot, stable_return, &manifest, map.as_ref(), &work, &stage_dir, prepare_host, progress);
        }

        progress.set(0, DownloadStage::Authorizing);
        let (archive_sha256, archive_size) = download_asset_to_file(
            client,
            version,
            snapshot,
            AssetTarget {
                    cdn: &cdn,
                    name: &names.archive,
                    destination: &archive_path,
                    max_bytes: MAX_ARCHIVE_BYTES,
                    test_cdn_origin: env.test_cdn_origin.as_deref(),
                },
            progress,
            Some(&|received, total| {
                let pct = received.saturating_mul(100).checked_div(total).unwrap_or(0).min(100) as u8;
                progress.set(pct, DownloadStage::Downloading);
            }),
            map.as_ref().filter(|_| env.platform == TargetPlatform::DarwinArm64)
                .map(|map| blocks::Seed { path: &archive_cache, map, digest: &expected.archive }),
        )?;

        progress.set(100, DownloadStage::Verifying);
        if archive_sha256 != expected.archive {
            return Err("The downloaded update archive failed its SHA-256 integrity check.".into());
        }
        if let Some(expected_size) = manifest.archive_size
            && archive_size != expected_size
        {
            return Err("The downloaded update archive size does not match its manifest.".into());
        }

        unpack_update(&archive_path, &stage_dir, env.platform, progress)?;

        let expected_exe_sha = manifest
            .executable_sha256
            .as_deref()
            .ok_or_else(|| "The update manifest is missing executableSha256.".to_owned())?;

        match &env.target {
            InstallTarget::MacApp { .. } => {
                let (staged_app, verified_summary) = verify_mac_bundle(
                    &stage_dir,
                    version,
                    expected_exe_sha,
                    installed_mac_identity.as_ref(),
                )?;
                let resources = staged_app.join("Contents/Resources");
                verify_packaged_identity(&resources, &resources.join("app/host"), &manifest, snapshot)?;
                if let Some(target) = &stable_return {
                    verify_stable_return_payload(&staged_app.join("Contents/Resources"), &manifest, target)?;
                }
                // Retain only one fully verified ZIP, outside the installed app.
                let _ = fs::rename(&archive_path, &archive_cache);
                Ok(StagedUpdate {
                    version: version.to_owned(),
                    snapshot_commit: snapshot_commit.clone(),
                    stable_return: stable_return.clone(),
                    stage_dir: stage_dir.clone(),
                    staged_payload: staged_app,
                    payload_is_dir: true,
                    verified_summary,
                })
            }
            InstallTarget::LinuxBinary { .. } | InstallTarget::LinuxBundleDir { .. } => {
                let want_dir = matches!(env.target, InstallTarget::LinuxBundleDir { .. });
                let (staged_payload, staged_exe, payload_is_dir) =
                    locate_linux_staged_payload(&stage_dir, &manifest, want_dir)?;
                verify_elf_binary(&staged_exe, env.platform.arch_str().unwrap_or("x64"))?;
                if sha256_file(&staged_exe)? != expected_exe_sha {
                    return Err(
                        "The update's Linux executable failed its SHA-256 integrity check.".into(),
                    );
                }
                let root = staged_exe.parent().ok_or("Missing Linux package directory.")?;
                verify_release_metadata_if_present(root, version)?;
                verify_packaged_identity(root, &root.join("resources/app/host"), &manifest, snapshot)?;
                if let Some(target) = &stable_return {
                    verify_stable_return_payload(root, &manifest, target)?;
                }
                verify_linux_executable_version(&staged_exe, version)?;
                Ok(StagedUpdate {
                    stable_return: stable_return.clone(),
                    version: version.to_owned(),
                    snapshot_commit: snapshot_commit.clone(),
                    stage_dir: stage_dir.clone(),
                    staged_payload,
                    payload_is_dir,
                    verified_summary:
                        "Verified SHA-256, release manifest, ELF binary, and version.".into(),
                })
            }
            InstallTarget::LinuxAppImage { .. } | InstallTarget::ManualOnly => {
                Err("In-app self-update is not available for this installation.".into())
            }
        }
    })().and_then(|staged| {
        progress.check_cancelled()?;
        Ok(staged)
    });

    let _ = fs::remove_dir_all(&work);
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage_dir);
    }
    result.map_err(|e| sanitize_error_urls(&e))
}

/// Downloads the release AppImage into a private stage folder beside the installed image (same
/// filesystem, so the swap is a rename), then verifies it against the manifest and unpacks a
/// private copy to check the packaged executable, release metadata and `--version`.
#[allow(clippy::too_many_arguments)]
fn stage_appimage(
    client: &DesktopClient,
    cdn: &Client,
    env: &ClientUpdateEnvironment,
    version: &str,
    snapshot: Option<&Snapshot>,
    stable_return: Option<StableReturn>,
    manifest: &ReleaseManifest,
    map: Option<&blocks::Blocks>,
    work: &Path,
    stage_dir: &Path,
    prepare_host: bool,
    progress: &DownloadProgressTracker,
) -> Result<StagedUpdate, String> {
    let (name, expected_sha256, expected_size) = verify_appimage_manifest(manifest, version)?;
    let expected_exe_sha = manifest
        .executable_sha256
        .as_deref()
        .ok_or_else(|| "The update manifest is missing executableSha256.".to_owned())?;

    progress.set(0, DownloadStage::Authorizing);
    create_private_dir(stage_dir)?;
    let staged = stage_dir.join(&name);
    let (actual_sha256, actual_size) = download_asset_to_file(
        client,
        version,
        snapshot,
        AssetTarget {
                cdn,
                name: &name,
                destination: &staged,
                max_bytes: MAX_ARCHIVE_BYTES,
                test_cdn_origin: env.test_cdn_origin.as_deref(),
            },
        progress,
        Some(&|received, total| {
            let pct = received.saturating_mul(100).checked_div(total).unwrap_or(0).min(100) as u8;
            progress.set(pct, DownloadStage::Downloading);
        }),
        match (&env.target, map) {
            (InstallTarget::LinuxAppImage { image_path, .. }, Some(map)) =>
                Some(blocks::Seed { path: image_path, map, digest: &expected_sha256 }),
            _ => None,
        },
    )?;

    progress.set(100, DownloadStage::Verifying);
    if actual_sha256 != expected_sha256 {
        return Err("The downloaded AppImage failed its SHA-256 integrity check.".into());
    }
    if expected_size.is_some_and(|size| size != actual_size) {
        return Err("The downloaded AppImage size does not match its manifest.".into());
    }
    verify_appimage_file(&staged)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o755))
            .map_err(|_| "Could not mark the downloaded AppImage executable.".to_owned())?;
    }

    progress.set(100, DownloadStage::Unpacking);
    // The managed launcher can adopt the verified tree even on a paired
    // desktop. Keep it beside the image so the swap helper can rename it.
    let managed = matches!(env.target, InstallTarget::LinuxAppImage { launcher: Some(_), .. });
    let unpack = if prepare_host || managed { stage_dir.to_path_buf() } else { work.join("appimage-verify") };
    create_private_dir(&unpack)?;
    let status = Command::new(&staged)
        .arg("--appimage-extract")
        .current_dir(&unpack)
        .env_remove("APPIMAGE_EXTRACT_AND_RUN")
        .env_remove("APPIMAGE")
        .env_remove("APPDIR")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "Could not unpack the downloaded AppImage for verification.".to_owned())?;
    let root = unpack.join("squashfs-root");
    if !status.success() || !root.is_dir() {
        return Err("Could not unpack the downloaded AppImage for verification.".into());
    }

    progress.set(100, DownloadStage::Preparing);
    verify_extracted_tree(&root)?;
    let app_run = root.join("AppRun");
    verify_executable_file(&app_run, "The AppImage is missing its AppRun launcher.")?;
    let exe = root.join(manifest.executable.as_deref().unwrap_or("tot"));
    verify_elf_binary(&exe, env.platform.arch_str().unwrap_or("x64"))?;
    if sha256_file(&exe)? != expected_exe_sha {
        return Err("The AppImage's Tot executable failed its SHA-256 integrity check.".into());
    }
    verify_release_metadata_if_present(&root, version)?;
    verify_packaged_identity(&root, &root.join("resources/app/host"), manifest, snapshot)?;
    if let Some(target) = &stable_return {
        verify_stable_return_payload(&root, manifest, target)?;
    }
    verify_linux_executable_version(&exe, version)?;
    Ok(StagedUpdate {
        version: version.to_owned(),
        snapshot_commit: snapshot.map(|s| s.source_commit.clone()),
        stable_return,
        stage_dir: stage_dir.to_path_buf(),
        staged_payload: staged,
        payload_is_dir: false,
        verified_summary:
            "Verified AppImage SHA-256 and size, release manifest, packaged executable, and version."
                .into(),
    })
}

fn verify_executable_file(path: &Path, missing: &str) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|_| missing.to_owned())?;
    if !meta.is_file() {
        return Err(missing.to_owned());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err(missing.to_owned());
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Detached POSIX swap + rollback + relaunch helper (zero Electron)
// ---------------------------------------------------------------------------

/// Arguments: pid target staged stagedir backup result_file mode(dir|file|appimage) version relaunch_cmd...
/// Waits for `pid` to exit, swaps `target` and `staged` atomically on the same filesystem,
/// relaunches via `relaunch_cmd...`, and rolls back to `backup` if any step fails.
///
/// `appimage` mode keeps a hard link of the installed image, renames the verified image over it
/// in one step (the path never goes missing), starts it through the normal launcher, and restores
/// the previous image if the new one exits with an error within the health window.
pub const UPDATE_HELPER_SCRIPT: &str = r#"#!/bin/sh
if [ "${TOT_UPDATE_SCOPE_HANDSHAKE:-}" = 1 ]; then
  printf 'ready\n' || exit 1
  IFS= read -r answer && [ "$answer" = apply ] || exit 1
  unset TOT_UPDATE_SCOPE_HANDSHAKE
  exec </dev/null >/dev/null
fi
pid=$1; target=$2; staged=$3; stagedir=$4; backup=$5; result=$6; mode=$7; version=$8; shift 8
note() { printf '%s\n' "$1" > "$result"; }
clean_stage() { rm -rf -- "$stagedir"; }
waited=0
while kill -0 "$pid" 2>/dev/null; do
  # A launcher can retain its exited child until after we reopen the app.
  case "$(ps -o stat= -p "$pid" 2>/dev/null)" in *Z*) break ;; esac
  if [ "$waited" -ge 600 ]; then
    clean_stage
    note "failed Tot did not quit within a minute, so the update was not applied."
    exit 1
  fi
  sleep 0.1
  waited=$((waited + 1))
done
relaunch() { "$@" </dev/null >/dev/null 2>&1 & }
if [ "$mode" = "appimage" ]; then
  if [ ! -f "$staged" ] || [ -L "$staged" ] || [ ! -f "$target" ] || [ -L "$target" ]; then
    clean_stage
    note "failed The downloaded update or the installed AppImage was missing, so nothing was changed."
    relaunch "$@"
    exit 1
  fi
  if ! ln "$target" "$backup" 2>/dev/null && ! cp -p "$target" "$backup"; then
    rm -f -- "$backup"
    clean_stage
    note "failed Tot could not keep a copy of the installed AppImage, so nothing was changed."
    relaunch "$@"
    exit 1
  fi
  if ! mv -f "$staged" "$target"; then
    rm -f -- "$backup"
    clean_stage
    note "failed Tot could not put the update in place, so nothing was changed."
    relaunch "$@"
    exit 1
  fi
  # Managed updates already unpacked and verified this image. Publish that tree
  # atomically in the managed launcher's cache before it checks for AppRun.
  # MD5 is the AppImage runtime's directory key only. Never copy a partial
  # tree across filesystems or replace an existing launcher's cache.
  case "${APPDIR:-}" in
    "${TMPDIR:-}"/appimage_extracted_*)
      root="$stagedir/squashfs-root"
      if [ -n "${TMPDIR:-}" ] && [ -x "$root/AppRun" ] && [ ! -L "$root" ]; then
        digest=$(md5sum "$target" 2>/dev/null | cut -d' ' -f1)
        # Bookworm's mv has no --no-copy. Only rename within the same
        # device and mount, otherwise leave extraction to the launcher.
        if [ -n "$digest" ] && mount=$(stat -c '%d:%m' -- "$root") &&
            [ "$mount" = "$(stat -c '%d:%m' -- "$TMPDIR")" ]; then
          touch "$root" && mv -Tn -- "$root" "$TMPDIR/appimage_extracted_$digest" 2>/dev/null || :
        fi
      fi ;;
  esac
  note "ok $version"
  "$@" </dev/null >/dev/null 2>&1 &
  child=$!
  ticks=0
  while [ "$ticks" -lt "${TOT_UPDATE_HEALTH_TICKS:-80}" ]; do
    state=$(sed -n 's/^State:[[:space:]]*\([A-Z]\).*/\1/p' "/proc/$child/status" 2>/dev/null)
    if [ -z "$state" ] || [ "$state" = "Z" ]; then break; fi
    sleep 0.1
    ticks=$((ticks + 1))
  done
  if [ "$ticks" -lt "${TOT_UPDATE_HEALTH_TICKS:-80}" ]; then
    wait "$child"
    code=$?
    if [ "$code" -ne 0 ]; then
      if mv -f "$backup" "$target"; then
        clean_stage
        note "failed The updated app could not start. The previous version was restored."
        relaunch "$@"
      else
        note "failed The updated app could not start. The previous AppImage is retained at $backup."
      fi
      exit 1
    fi
  fi
  rm -f -- "$backup"
  rm -rf -- "$stagedir"
  exit 0
fi
if [ "$mode" = "dir" ]; then
  if [ ! -d "$staged" ] || [ -L "$staged" ] || [ ! -d "$target" ] || [ -L "$target" ]; then
    clean_stage
    note "failed The downloaded update or the installed app was missing, so nothing was changed."
    "$@" >/dev/null 2>&1 &
    exit 1
  fi
else
  if [ ! -f "$staged" ] || [ -L "$staged" ] || [ ! -f "$target" ] || [ -L "$target" ]; then
    clean_stage
    note "failed The downloaded update or the installed executable was missing, so nothing was changed."
    "$@" >/dev/null 2>&1 &
    exit 1
  fi
fi
if ! mv "$target" "$backup"; then
  clean_stage
  note "failed Tot could not move the installed app aside, so nothing was changed."
  "$@" >/dev/null 2>&1 &
  exit 1
fi
if ! mv "$staged" "$target"; then
  if mv "$backup" "$target"; then
    clean_stage
    note "failed Tot could not put the update in place. The previous version was restored."
    relaunch "$@"
  else
    note "failed Tot could not put the update in place. The previous version is retained at $backup."
  fi
  exit 1
fi
if [ "$mode" = "dir" ] && [ "$(uname -s)" = "Darwin" ]; then
  if ! "$@"; then
    if mv "$target" "$staged" && mv "$backup" "$target"; then
      clean_stage
      note "failed The updated app could not open. The previous version was restored."
      "$@"
    else
      note "failed The updated app could not open. The previous app is retained at $backup."
    fi
    exit 1
  fi
else
  if ! "$@"; then
    if mv "$target" "$staged" && mv "$backup" "$target"; then
      clean_stage
      note "failed The updated app could not launch. The previous version was restored."
      "$@" >/dev/null 2>&1 &
    else
      note "failed The updated app could not launch. The previous app is retained at $backup."
    fi
    exit 1
  fi
fi
rm -rf -- "$stagedir" "$backup"
note "ok $version"
"#;

pub fn start_update_helper(
    env: &ClientUpdateEnvironment,
    staged: &StagedUpdate,
    pid: u32,
) -> Result<(), String> {
    let (target_path, relaunch_cmd): (PathBuf, Vec<String>) = match &env.target {
        InstallTarget::MacApp { app_path, .. } => (
            app_path.clone(),
            env.test_relaunch_cmd.clone().unwrap_or_else(|| {
                vec![
                    "/usr/bin/open".into(),
                    app_path.to_string_lossy().into_owned(),
                ]
            }),
        ),
        InstallTarget::LinuxBinary { exe_path } => (
            exe_path.clone(),
            env.test_relaunch_cmd.clone().unwrap_or_else(|| {
                // Launch the updated binary detached via sh -c so the helper can verify exec
                // without blocking on the GUI lifetime.
                vec![
                    "/bin/sh".into(),
                    "-c".into(),
                    "\"$1\" >/dev/null 2>&1 &".into(),
                    "tot-relaunch".into(),
                    exe_path.to_string_lossy().into_owned(),
                ]
            }),
        ),
        InstallTarget::LinuxBundleDir { app_dir, exe_name } => {
            let exe = app_dir.join(exe_name);
            (
                app_dir.clone(),
                env.test_relaunch_cmd.clone().unwrap_or_else(|| {
                    vec![
                        "/bin/sh".into(),
                        "-c".into(),
                        "\"$1\" >/dev/null 2>&1 &".into(),
                        "tot-relaunch".into(),
                        exe.to_string_lossy().into_owned(),
                    ]
                }),
            )
        }
        InstallTarget::LinuxAppImage {
            image_path,
            launcher,
        } => (
            image_path.clone(),
            env.test_relaunch_cmd
                .clone()
                .unwrap_or_else(|| appimage_relaunch_command(image_path, launcher.as_deref())),
        ),
        InstallTarget::ManualOnly => {
            return Err("In-app self-update is not available for this installation.".into());
        }
    };

    let payload_meta = fs::symlink_metadata(&staged.staged_payload).map_err(|_| {
        "The downloaded update is no longer available. Download it again.".to_owned()
    })?;
    if staged.payload_is_dir && !payload_meta.is_dir()
        || !staged.payload_is_dir && !payload_meta.is_file()
    {
        return Err("The downloaded update is no longer valid. Download it again.".into());
    }

    create_private_dir(&env.work_dir)?;
    let script_path = env.work_dir.join("apply-update.sh");
    {
        let _ = fs::remove_file(&script_path);
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o700);
        let mut f = opts
            .open(&script_path)
            .map_err(|_| "Could not write the update helper script.".to_owned())?;
        f.write_all(UPDATE_HELPER_SCRIPT.as_bytes())
            .map_err(|_| "Could not write the update helper script.".to_owned())?;
    }

    let parent = target_path
        .parent()
        .ok_or_else(|| "Invalid install target path.".to_owned())?;
    let base_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tot");
    let ts = now_ms();
    let backup_path = parent.join(format!("{base_name}{BACKUP_SUFFIX}{ts}"));
    let result_path = env.work_dir.join("last-update.txt");
    let _ = fs::remove_file(&result_path);

    let mode = if matches!(env.target, InstallTarget::LinuxAppImage { .. }) {
        if staged.payload_is_dir {
            return Err("The downloaded update is no longer valid. Download it again.".into());
        }
        "appimage"
    } else if staged.payload_is_dir {
        "dir"
    } else {
        "file"
    };
    // A new POSIX session still belongs to its parent's systemd service. When
    // MainPID exits, systemd terminates that cgroup, including any swap helper.
    #[cfg(target_os = "linux")]
    let supervised = env.test_relaunch_cmd.is_none() && fs::read_to_string("/proc/self/cgroup")
        .is_ok_and(|groups| groups.lines().any(|line| line.rsplit('/').next().is_some_and(|unit| {
            unit.ends_with(".service") && !unit.starts_with("user@")
        })));
    #[cfg(not(target_os = "linux"))]
    let supervised = false;
    let mut cmd = if supervised {
        let mut c = Command::new("systemd-run");
        c.args(["--user", "--scope", "--quiet", "--", "/bin/sh"])
            .env("TOT_UPDATE_SCOPE_HANDSHAKE", "1");
        c
    } else {
        Command::new("/bin/sh")
    };
    cmd.arg(&script_path)
        .arg(pid.to_string())
        .arg(&target_path)
        .arg(&staged.staged_payload)
        .arg(&staged.stage_dir)
        .arg(&backup_path)
        .arg(&result_path)
        .arg(mode)
        .arg(&staged.version)
        .args(&relaunch_cmd)
        .env("TOT_UPDATE_HEALTH_TICKS", HEALTH_TICKS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Detach into its own session so exiting Tot never terminates the swap helper.
        unsafe {
            cmd.pre_exec(|| {
                if libc_setsid() < 0 {
                    // Non-fatal if already session leader.
                }
                Ok(())
            });
        }
    }

    #[cfg(target_os = "linux")]
    if supervised {
        use std::io::{BufRead, BufReader};
        use std::os::fd::OwnedFd;
        use std::os::unix::net::UnixStream;
        let error = |_| "The Linux session manager could not keep the host running during relaunch. The current app is still open.".to_owned();
        let (mut parent, child) = UnixStream::pair().map_err(error)?;
        parent.set_read_timeout(Some(std::time::Duration::from_secs(10))).map_err(error)?;
        cmd.stdin(Stdio::from(OwnedFd::from(child.try_clone().map_err(error)?)))
            .stdout(Stdio::from(OwnedFd::from(child)));
        let mut helper = cmd.spawn().map_err(error)?;
        drop(cmd);
        let mut reply = String::new();
        BufReader::new(&parent).read_line(&mut reply).map_err(error)?;
        if reply.trim() != "ready" {
            let _ = helper.wait();
            return Err("The Linux session manager could not start the independent updater.".into());
        }
        parent.write_all(b"apply\n").map_err(error)?;
        return Ok(());
    }

    cmd.spawn()
        .map_err(|_| "Could not start the update helper process.".to_owned())?;
    Ok(())
}

/// Tenths of a second the helper watches a relaunched AppImage for an immediate failing exit.
const HEALTH_TICKS: &str = if cfg!(test) { "30" } else { "80" };

/// Starts the updated AppImage the way the user normally does: through the installer's managed
/// launcher when it targets this image, otherwise the image itself with the runtime's own
/// variables cleared so the new runtime sets them afresh.
pub fn appimage_relaunch_command(image: &Path, launcher: Option<&Path>) -> Vec<String> {
    match launcher {
        Some(launcher) => vec![launcher.to_string_lossy().into_owned()],
        None => vec![
            "/usr/bin/env".into(),
            "-u".into(),
            "APPDIR".into(),
            "-u".into(),
            "APPIMAGE".into(),
            "-u".into(),
            "ARGV0".into(),
            "-u".into(),
            "OWD".into(),
            image.to_string_lossy().into_owned(),
        ],
    }
}

#[cfg(unix)]
fn libc_setsid() -> i32 {
    unsafe extern "C" {
        fn setsid() -> i32;
    }
    unsafe { setsid() }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LastUpdateOutcome {
    Succeeded(String),
    Failed(String),
}

pub fn consume_last_update_result(work_dir: &Path) -> Option<LastUpdateOutcome> {
    let path = work_dir.join("last-update.txt");
    let text = fs::read_to_string(&path).ok()?;
    let _ = fs::remove_file(&path);
    let line = text.trim();
    if let Some(msg) = line.strip_prefix("failed ") {
        Some(LastUpdateOutcome::Failed(msg.to_owned()))
    } else if let Some(ver) = line.strip_prefix("ok ") {
        Some(LastUpdateOutcome::Succeeded(ver.to_owned()))
    } else if line == "ok" {
        Some(LastUpdateOutcome::Succeeded(crate::APP_VERSION.to_owned()))
    } else {
        None
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}
