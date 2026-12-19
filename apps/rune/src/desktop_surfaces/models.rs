//! Wire models and validation helpers for Rune Settings and Usage surfaces.

use crate::appearance::{AppearanceMode, AppearancePreference, ThemePair};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

// ---------------------------------------------------------------------------
// Core surface & navigation enums
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DesktopSurface {
    Settings,
    Usage,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum SettingsTab {
    General,
    Memory,
    #[default]
    Appearance,
    Projects,
    Personas,
    Routines,
    Hapstack,
    Providers,
    Apps,
    Browser,
    HostDevices,
    Updates,
}

impl SettingsTab {
    pub const ALL: &'static [SettingsTab] = &[
        Self::General,
        Self::Memory,
        Self::Appearance,
        Self::Projects,
        Self::Personas,
        Self::Routines,
        Self::Hapstack,
        Self::Providers,
        Self::Apps,
        Self::Browser,
        Self::HostDevices,
        Self::Updates,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Self::General => "settings-tab-general",
            Self::Memory => "settings-tab-memory",
            Self::Appearance => "settings-tab-appearance",
            Self::Projects => "settings-tab-projects",
            Self::Personas => "settings-tab-personas",
            Self::Routines => "settings-tab-routines",
            Self::Hapstack => "settings-tab-hapstack",
            Self::Providers => "settings-tab-providers",
            Self::Apps => "settings-tab-apps",
            Self::Browser => "settings-tab-browser",
            Self::HostDevices => "settings-tab-host-devices",
            Self::Updates => "settings-tab-updates",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::Memory => "Memory",
            Self::Appearance => "Appearance",
            Self::Projects => "Projects",
            Self::Personas => "Personas",
            Self::Routines => "Routines",
            Self::Hapstack => "Hapstack",
            Self::Providers => "Providers",
            Self::Apps => "Extensions",
            Self::Browser => "Browser",
            Self::HostDevices => "Host & devices",
            Self::Updates => "Updates",
        }
    }

    pub fn keywords(self) -> &'static str {
        match self {
            Self::General => "name nickname conversation detailed replies progress updates notifications instructions custom dictation record microphone mic audio transcription models",
            Self::Memory => "memory learn learned remember preferences decisions facts forget direction",
            Self::Appearance => "motion animation theme themes dark light system mode palette colors colours typography fonts interface thread text openmono open mono inter orb sync device",
            Self::Projects => "repositories repos folders import t3 code connect delete remove storage clean cleanup disk space worktrees",
            Self::Personas => "new create personas profiles bots slash commands act as",
            Self::Routines => "schedule scheduled scheduler automations recurring reminders repeat once one time",
            Self::Hapstack => "workflows engineering bundle skills playbooks principles",
            Self::Providers => "models lead main conversation worker reasoning codex claude gemini update sign in live voice openai api key",
            Self::Apps => "apps & connections plugins tools skills mcp servers integrations connectors oauth",
            Self::Browser => "sign-ins sign in cookies sessions webkit chromium engine tab privacy passkeys passwords security keys",
            Self::HostDevices => "devices pairing pair qr codes tailscale https private connection host phone worker computers environments local remote linked tot hosts",
            Self::Updates => "version release install upgrade recovery release notes stable channel",
        }
    }

    pub fn matches_query(self, query: &str) -> bool {
        let trimmed = query.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            return true;
        }
        let haystack = format!(
            "{} {}",
            self.label().to_ascii_lowercase(),
            self.keywords().to_ascii_lowercase()
        );
        trimmed
            .split_whitespace()
            .all(|term| haystack.contains(term))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AppearanceTarget {
    Host,
    Device,
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

pub fn valid_owner_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= 80
        && !trimmed.contains(['\n', '\r'])
}

pub fn valid_bot_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= 32
        && !trimmed.chars().any(|ch| {
            let code = ch as u32;
            code < 32 || (127..=159).contains(&code) || code == 0x2028 || code == 0x2029
        })
}

/// Validates a public URL before opening it in the system browser.
/// Only `https://` and `http://` without embedded credentials are permitted.
pub fn valid_external_url(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return None;
    }
    if parsed.host().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some(parsed.to_string())
}

pub fn mcp_command(raw: &str) -> Option<Vec<String>> {
    let raw = raw.trim();
    let parts: Vec<String> = if raw.starts_with('[') {
        serde_json::from_str(raw).ok()?
    } else if raw.starts_with('{') {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Command { command: String, #[serde(default)] args: Vec<String> }
        let parsed: Command = serde_json::from_str(raw).ok()?;
        std::iter::once(parsed.command).chain(parsed.args).collect()
    } else if raw.contains(char::is_whitespace) { return None; }
    else { vec![raw.to_owned()] };
    if parts.first()?.trim().is_empty() || parts.len() > 128 || parts.iter().any(|arg| arg.contains('\0') || arg.len() > 4096) { return None; }
    Some(parts)
}

/// Validates an HTTPS URL without embedded credentials (used for OAuth sign-in / MCP / remote envs).
pub fn valid_https_url(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "https"
        || parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return None;
    }
    Some(parsed.to_string())
}

// ---------------------------------------------------------------------------
// General, Appearance & Hapstack (from /api/state + /api/profile/name)
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
pub struct StateEnvelope {
    #[serde(default)]
    pub preferences: RawPreferences,
    #[serde(default)]
    pub service: Option<ServiceInfo>,
    #[serde(default)]
    pub hapstack: Option<HapstackInfo>,
}

#[derive(Deserialize, Default)]
pub struct ServiceInfo {
    pub version: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct ProfileNameEnvelope {
    pub name: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RawPreferences {
    pub theme: Option<String>,
    pub palette: Option<String>,
    pub light_palette: Option<String>,
    pub dark_palette: Option<String>,
    pub nickname: Option<String>,
    pub motion: Option<bool>,
    pub detailed_replies: Option<bool>,
    pub progress_updates: Option<bool>,
    pub prompt_suggestions: Option<bool>,
    pub custom_instructions: Option<String>,
    pub hapstack: Option<bool>,
}

impl RawPreferences {
    pub fn into_host_preferences(self) -> HostPreferences {
        let mode = self
            .theme
            .as_deref()
            .and_then(AppearanceMode::parse)
            .unwrap_or_default();
        let palettes = ThemePair::resolve(
            self.palette.as_deref(),
            self.light_palette.as_deref(),
            self.dark_palette.as_deref(),
        );
        HostPreferences {
            appearance: AppearancePreference { mode, palettes },
            nickname: self
                .nickname
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| "Tot".into()),
            motion: self.motion.unwrap_or(true),
            detailed_replies: self.detailed_replies.unwrap_or(false),
            progress_updates: self.progress_updates.unwrap_or(true),
            prompt_suggestions: self.prompt_suggestions.unwrap_or(true),
            custom_instructions: self.custom_instructions.unwrap_or_default(),
            hapstack: self.hapstack.unwrap_or(true),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostPreferences {
    pub appearance: AppearancePreference,
    pub nickname: String,
    pub motion: bool,
    pub detailed_replies: bool,
    pub progress_updates: bool,
    pub prompt_suggestions: bool,
    pub custom_instructions: String,
    pub hapstack: bool,
}

impl Default for HostPreferences {
    fn default() -> Self {
        Self {
            appearance: AppearancePreference::default(),
            nickname: "Tot".into(),
            motion: true,
            detailed_replies: false,
            progress_updates: true,
            prompt_suggestions: true,
            custom_instructions: String::new(),
            hapstack: true,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light_palette: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dark_palette: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detailed_replies: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress_updates: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_suggestions: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hapstack: Option<bool>,
}

#[derive(Clone, Debug, Default)]
pub struct HostSettingsSnapshot {
    pub preferences: HostPreferences,
    pub owner_name: Option<String>,
    pub host_version: Option<String>,
    pub hapstack: Option<HapstackInfo>,
}

// ---------------------------------------------------------------------------
// Hapstack
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapstackInfo {
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub update: Option<HapstackUpdateInfo>,
    #[serde(default)]
    pub usage: Option<HapstackUsageInfo>,
    #[serde(default)]
    pub contents: Option<HapstackContents>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapstackUpdateInfo {
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapstackUsageInfo {
    #[serde(default)]
    pub worker_count: u64,
    #[serde(default)]
    pub last_version: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapstackContents {
    #[serde(default)]
    pub skills: Vec<HapstackItem>,
    #[serde(default)]
    pub playbooks: Vec<HapstackItem>,
    #[serde(default)]
    pub principles: Vec<HapstackItem>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapstackItem {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum HapstackKind {
    #[default]
    Skills,
    Playbooks,
    Principles,
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimitsSnapshot {
    #[serde(default)]
    pub accounts: Vec<UsageAccount>,
    #[serde(default)]
    pub notices: Vec<UsageNotice>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAccount {
    pub id: String,
    pub label: String,
    pub provider: String,
    #[serde(default)]
    pub plan: Option<String>,
    #[serde(default)]
    pub stale: bool,
    #[serde(default)]
    #[allow(dead_code)]
    pub checked_at: Option<String>,
    #[serde(default)]
    pub windows: Vec<UsageWindow>,
    #[serde(default)]
    pub credits: Option<u32>,
    #[serde(default)]
    pub credit_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    #[serde(default)]
    #[allow(dead_code)]
    pub id: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub kind: String,
    pub label: String,
    pub used_percent: f64,
    #[serde(default)]
    pub resets_at: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub window_duration_mins: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageNotice {
    #[serde(default, alias = "driver")]
    pub provider: Option<String>,
    #[serde(default, alias = "subject")]
    pub label: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

impl UsageNotice {
    pub fn display_text(&self) -> Option<String> {
        let msg = self
            .message
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        match self.label.as_deref().or(self.provider.as_deref()) {
            Some(prefix) if !prefix.trim().is_empty() => Some(format!("{prefix}: {msg}")),
            _ => Some(msg.to_owned()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingCreditRedeem {
    pub account_id: String,
    pub account_label: String,
    pub credit_id: String,
}

// ---------------------------------------------------------------------------
// Memory (/api/memory/facts, /api/memory/fact, /api/memory/journal/forget)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum MemoryViewTab {
    #[default]
    Current,
    Review,
    History,
}

impl MemoryViewTab {
    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Current => "current",
            Self::Review => "review",
            Self::History => "history",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Current => "Current",
            Self::Review => "Needs review",
            Self::History => "History",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryPageResponse {
    #[serde(default)]
    pub entries: Vec<MemoryEntry>,
    #[serde(default)]
    pub scopes: Vec<MemoryScopeOption>,
    #[serde(default)]
    pub total: Option<usize>,
    pub page: Option<usize>,
    #[serde(default)]
    pub page_size: usize,
    #[serde(default)]
    pub more: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryScopeOption {
    pub id: String,
    pub title: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntry {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub current_value: Option<String>,
    #[serde(default)]
    pub date: Option<String>,
}

impl MemoryEntry {
    pub fn stable_id(&self) -> String {
        if let Some(id) = self.id.as_deref().filter(|s| !s.is_empty()) {
            return id.to_owned();
        }
        format!(
            "{}:{}:{}",
            self.scope.as_deref().unwrap_or("global"),
            self.key.as_deref().unwrap_or(""),
            self.date.as_deref().unwrap_or("")
        )
    }
}

// ---------------------------------------------------------------------------
// Projects (/api/projects, /api/projects/*)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsSnapshot {
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub projects: Vec<ProjectEntry>,
    #[serde(default)]
    pub import_source: Option<ProjectImportSource>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub workspace_root: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectProfile {
    pub project_id: String, pub title: String, pub icon: String, pub checkout: String,
    pub pull: Option<bool>, pub actions: Vec<ProjectAction>, pub revision: String,
}
#[derive(Clone, Debug, Deserialize)]
pub struct ProjectAction { pub id: String, pub name: String, pub command: String }

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFolders {
    pub path: String,
    pub parent: Option<String>,
    pub machine: String,
    pub folders: Vec<ProjectFolder>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ProjectFolder { pub name: String, pub path: String, pub repository: bool }

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectImportSource {
    #[serde(default)]
    pub connected: bool,
    #[serde(default)]
    pub state: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInspection {
    pub project_id: String,
    pub title: String,
    pub workspace_root: String,
    #[serde(default)]
    pub threads: usize,
    #[serde(default)]
    pub archived_threads: usize,
    #[serde(default)]
    pub active_work: usize,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectStorageCleanupResult {
    pub project_id: String,
    #[serde(default)]
    pub removed: usize,
    #[serde(default)]
    pub kept: usize,
    #[serde(default)]
    pub failed: usize,
    #[serde(default)]
    pub entries: Vec<StorageItem>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageItem {
    pub thread_title: Option<String>, pub path: Option<String>, pub reason: String,
    #[serde(default)] pub eligible: bool,
}

// ---------------------------------------------------------------------------
// Personas (/api/act-as)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonasSnapshot {
    #[serde(default)]
    pub personas: Vec<PersonaEntry>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaEntry {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub project_bot: Option<bool>,
}

// ---------------------------------------------------------------------------
// Routines (/api/routines)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinesSnapshot {
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub routines: Vec<RoutineEntry>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineContinuation {
    pub finished_at: String,
}

fn routine_has_error<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(Option::<String>::deserialize(d)?.is_some_and(|value| !value.trim().is_empty()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RoutineWebhookKind {
    Webhook,
    GithubPush,
    GithubIssues,
}

impl RoutineWebhookKind {
    pub(super) fn event(self) -> &'static str {
        match self {
            Self::Webhook => "webhook",
            Self::GithubPush => "github-push",
            Self::GithubIssues => "github-issues",
        }
    }

    pub(super) fn prefix(self) -> &'static str {
        match self {
            Self::Webhook => "/hooks/routines/",
            Self::GithubPush | Self::GithubIssues => "/hooks/github/routines/",
        }
    }
}

pub(super) struct RoutineWebhookCredentials {
    pub(super) endpoint: String,
    pub(super) secret: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineEntry {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub last_run_status: Option<String>,
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_run_error_code: Option<String>,
    #[serde(default)]
    pub watch_error_code: Option<String>,
    #[serde(default, rename = "lastError", deserialize_with = "routine_has_error")]
    pub legacy_has_error: bool,
    #[serde(default)]
    pub next_event_at: Option<String>,
    #[serde(default)]
    pub continued_from: Option<RoutineContinuation>,
    #[serde(default)]
    pub webhook_setup: Option<RoutineWebhookKind>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub next_run_at: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub act_as: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub schedule: Option<Value>,
}

// ---------------------------------------------------------------------------
// Providers (/api/providers, /api/state, /api/chat/catalog, /api/chat/selection)
// ---------------------------------------------------------------------------

/// Whether the host has an OpenAI API key for Live Voice. The key itself never leaves the host.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct VoiceKeyStatus {
    pub configured: bool,
    /// `"environment"` or `"settings"`.
    pub source: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    pub selection: Option<String>,
    pub effective_label: String,
    pub models: Vec<VoiceModel>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VoiceModel {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersSnapshot {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub refresh_error: Option<String>,
    #[serde(default)]
    pub update_checks: bool,
    #[serde(default)]
    pub drivers: Vec<String>,
    #[serde(default)]
    pub providers: Vec<ProviderRow>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    #[serde(default)]
    pub binary_path: String,
    #[serde(default)]
    pub home_path: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub custom_models: usize,
    #[serde(default)]
    pub environment: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRow {
    pub instance_id: String,
    #[serde(default)]
    pub driver: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub auth: String,
    #[serde(default)]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub auth_label: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub latest_version: Option<String>,
    #[serde(default)]
    pub target_version: Option<String>,
    #[serde(default)]
    pub behind_latest: bool,
    #[serde(default)]
    pub can_update: bool,
    #[serde(default)]
    pub incompatible: bool,
    #[serde(default)]
    pub version_message: Option<String>,
    #[serde(default)]
    pub installation_method: Option<String>,
    #[serde(default)]
    pub config: Option<ProviderConfig>,
    #[serde(default)]
    pub managed_by: Option<String>,
    #[serde(default)]
    pub in_use: bool,
    #[serde(default)]
    pub update: Option<ProviderUpdateState>,
}

impl ProviderRow {
    pub fn update_target_version(&self) -> Option<&str> {
        self.target_version
            .as_deref()
            .or(self.latest_version.as_deref())
    }

    pub fn update_active(&self) -> bool {
        self.update
            .as_ref()
            .is_some_and(|u| matches!(u.status.as_str(), "queued" | "running"))
    }

    pub fn can_trigger_update(&self) -> bool {
        self.enabled
            && self.installed
            && (self.behind_latest
                || self
                    .target_version
                    .as_deref()
                    .is_some_and(|t| Some(t) != self.version.as_deref()))
            && self.update_target_version().is_some()
            && self.can_update
            && !self.incompatible
            && !self.update_active()
    }

    /// Matches web `removable = local && !row.inUse && row.instanceId !== row.driver && row.config !== null`.
    pub fn is_removable(&self, can_host_control: bool) -> bool {
        can_host_control
            && !self.in_use
            && self.instance_id != self.driver
            && self.config.is_some()
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadModelOption {
    #[serde(default)]
    pub supports_audio_input: bool,
    #[serde(default)]
    pub options: Vec<ModelSetting>,
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSetting {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub options: Vec<ModelSettingChoice>,
    pub current_value: Option<Value>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSettingChoice {
    pub id: String,
    pub label: String,
    pub is_default: Option<bool>,
}

impl ModelSetting {
    /// The provider's reasoning choice, including the ACP thought-level option.
    pub fn is_reasoning(&self) -> bool {
        let name = format!("{} {}", self.id, self.label).to_lowercase().replace(['_', '-'], " ");
        self.kind == "select" && !self.options.is_empty()
            && (name.contains("effort") || name.contains("reason")
                || ["thought level", "thinking level", "thoughtlevel", "thinkinglevel"]
                    .iter().any(|pattern| name.contains(pattern)))
    }

    pub fn choice_label(&self, value: &Value) -> Option<&str> {
        let id = value.as_str()?;
        self.options.iter().find(|c| c.id == id).map(|c| c.label.as_str())
    }

    pub fn accepts(&self, value: &Value) -> bool {
        match self.kind.as_str() {
            "boolean" => value.is_boolean(),
            "select" => self.options.iter().any(|choice| Some(choice.id.as_str()) == value.as_str()),
            _ => false,
        }
    }

    // Same fallback order as the web composer's selectionValues.
    pub fn value(&self, saved: &serde_json::Map<String, Value>) -> Option<Value> {
        if let Some(value) = saved.get(&self.id).filter(|v| self.accepts(v)) {
            return Some(value.clone());
        }
        let name = format!("{} {}", self.id, self.label).to_lowercase();
        if self.kind == "boolean" && name.contains("fast") {
            return Some(Value::Bool(false));
        }
        let preferred: &[&str] = if name.contains("effort") || name.contains("reason") {
            &["high"]
        } else if name.contains("tier") || name.contains("speed") || name.contains("fast") {
            &["standard", "default"]
        } else {
            &[]
        };
        let policy = self.options.iter().find(|c| preferred.iter().any(|id| {
            c.id.eq_ignore_ascii_case(id) || c.label.eq_ignore_ascii_case(id)
        }));
        policy.map(|c| Value::String(c.id.clone()))
            .or_else(|| self.current_value.clone().filter(|v| self.accepts(v)))
            .or_else(|| self.options.iter().find(|c| c.is_default == Some(true))
                .map(|c| Value::String(c.id.clone())))
    }
}

impl LeadModelOption {
    pub fn display_label(&self) -> &str {
        self.label
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&self.id)
    }

    pub fn reasoning(&self) -> Option<&ModelSetting> {
        self.options.iter().find(|o| o.is_reasoning())
    }

    /// Options to send when switching to this model: the reasoning value carried over only when
    /// this exact model advertises it, otherwise the host's own defaults (each option's
    /// advertised current value). `None` when nothing carries, so the host picks as before.
    pub fn options_carrying_reasoning(&self, from: &LeadModelSelection, previous: Option<&LeadModelOption>) -> Option<serde_json::Map<String, Value>> {
        let reasoning = self.reasoning()?;
        let carried = previous
            .and_then(|m| m.reasoning())
            .and_then(|r| r.value(&from.options))
            .filter(|v| reasoning.accepts(v))?;
        let mut options: serde_json::Map<_, _> = self.options.iter()
            .filter_map(|o| Some((o.id.clone(), o.current_value.clone().filter(|v| o.accepts(v))?)))
            .collect();
        options.insert(reasoning.id.clone(), carried);
        Some(options)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadModelProvider {
    #[serde(default)]
    pub runtime_modes: Vec<String>,
    pub provider_instance_id: String,
    #[serde(default)]
    pub driver_kind: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub can_run_child_task: bool,
    #[serde(default)]
    pub models: Vec<LeadModelOption>,
}

impl LeadModelProvider {
    pub fn is_ready(&self) -> bool {
        self.can_run_child_task && !self.models.is_empty()
    }

    pub fn title(&self) -> &str {
        self.display_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&self.provider_instance_id)
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LeadModelSelection {
    #[serde(default)]
    pub options: serde_json::Map<String, Value>,
    pub runtime_mode: Option<String>,
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_title: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub model_title: String,
}

#[derive(Clone, Debug, Default)]
pub struct LeadModelSnapshot {
    pub direct_audio: bool,
    pub worker_model: Option<crate::host::ProjectModel>,
    pub worker_model_automatic: bool,
    pub favorite_models: Vec<FavoriteModel>,
    pub access_ceiling: Option<String>,
    pub coordinator_backend: Option<String>,
    pub coordinator_selection_label: Option<String>,
    pub active_work: bool,
    pub selection: Option<LeadModelSelection>,
    pub providers: Vec<LeadModelProvider>,
}

#[derive(Clone, PartialEq, Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteModel {
    pub provider_id: String,
    pub model_id: String,
}

impl LeadModelSnapshot {
    pub fn favorite(&self, provider: &str, model: &str) -> bool {
        self.favorite_models.iter().any(|m| m.provider_id == provider && m.model_id == model)
    }

    pub fn access_modes(&self) -> Vec<(&'static str, &'static str)> {
        const MODES: [(&str, &str); 4] = [("approval-required","Supervised"),
            ("auto-accept-edits","Auto-accept edits"), ("auto","Auto"), ("full-access","Full access")];
        let Some(sel) = &self.selection else { return vec![] };
        let Some(provider) = self.providers.iter().find(|p| p.provider_instance_id == sel.provider_id) else { return vec![] };
        let ceiling = if self.is_tot_t3() { MODES.len() } else { MODES.iter().position(|(id,_)| Some(*id) == self.access_ceiling.as_deref()).unwrap_or(0) + 1 };
        MODES.into_iter().take(ceiling).filter(|(id,_)| provider.runtime_modes.is_empty() || provider.runtime_modes.iter().any(|m| m == id)).collect()
    }

    pub fn current_model(&self) -> Option<(&LeadModelSelection, &LeadModelOption)> {
        let selection = self.selection.as_ref()?;
        let provider = self.providers.iter()
            .find(|p| p.provider_instance_id == selection.provider_id && p.is_ready())?;
        let model = provider.models.iter().find(|m| m.id == selection.model_id)?;
        Some((selection, model))
    }

    /// The selected model's reasoning setting and the value Tot's next main turn uses.
    pub fn current_reasoning(&self) -> Option<(&ModelSetting, Option<Value>)> {
        let (selection, model) = self.current_model()?;
        let reasoning = model.reasoning()?;
        Some((reasoning, reasoning.value(&selection.options)))
    }

    pub fn is_tot_t3(&self) -> bool {
        self.coordinator_backend.as_deref() == Some("tot-t3")
    }

    pub fn is_coordinator_managed(&self) -> bool {
        matches!(
            self.coordinator_backend.as_deref(),
            Some("tot-provider") | Some("paused")
        )
    }

    pub fn ready_providers(&self) -> Vec<&LeadModelProvider> {
        self.providers.iter().filter(|p| p.is_ready()).collect()
    }

    pub fn from_state_json(value: &Value) -> Self {
        let coordinator_backend = value
            .get("coordinator")
            .and_then(|c| c.get("backend"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);

        let coordinator_selection_label = value
            .get("coordinator")
            .and_then(|c| c.get("selection"))
            .and_then(|sel| {
                let model = sel.get("modelId").and_then(Value::as_str)?;
                let effort = sel.get("effort").and_then(Value::as_str).unwrap_or("");
                if effort.is_empty() {
                    Some(model.to_owned())
                } else {
                    Some(format!("{model} {effort}"))
                }
            });

        let active_work = if coordinator_backend.as_deref() == Some("tot-t3")
            && let Some(session) = value.pointer("/coordinator/session")
        {
            // Match `src/chat/coordinator.ts` `select()`: only an unsettled coordinator session
            // or a live pending decision locks model/settings selection, never historical `work` rows.
            let state = session.get("state").and_then(Value::as_str).unwrap_or("");
            let session_blocks = !state.is_empty() && !matches!(state, "idle" | "running" | "waiting");
            let pending_blocks = value
                .pointer("/coordinator/pending")
                .and_then(Value::as_array)
                .is_some_and(|items| {
                    items.iter().any(|p| {
                        let live = p.get("live").and_then(Value::as_bool).unwrap_or(true);
                        let status = p.get("status").and_then(Value::as_str).unwrap_or("pending");
                        live && matches!(status, "pending" | "waiting" | "")
                    })
                });
            session_blocks || pending_blocks
        } else {
            value
                .get("work")
                .and_then(Value::as_array)
                .is_some_and(|items| {
                    items.iter().any(|w| {
                        let status = w.get("status").and_then(Value::as_str).unwrap_or("");
                        !matches!(
                            status,
                            "done"
                                | "shipped"
                                | "failed"
                                | "cancelled"
                                | "canceled"
                                | "completed"
                                | "interrupted"
                                | "rolled_back"
                                | "blocked"
                                | "stopped"
                                | "awaiting_request_review"
                        )
                    })
                })
        };

        let selection = value
            .get("selection")
            .and_then(|s| serde_json::from_value::<LeadModelSelection>(s.clone()).ok())
            .filter(|s| !s.provider_id.is_empty() && !s.model_id.is_empty());

        let mut providers = value
            .get("discovery")
            .and_then(|d| d.get("providers"))
            .and_then(|p| serde_json::from_value::<Vec<LeadModelProvider>>(p.clone()).ok())
            .unwrap_or_default();
        if let Some(catalog) = value.pointer("/coordinator/composerCatalog/providers").and_then(Value::as_array) {
            for provider in &mut providers {
                let models = catalog.iter().find(|p| p["providerInstanceId"] == provider.provider_instance_id)
                    .and_then(|p| p["models"].as_array());
                for model in &mut provider.models {
                    model.supports_audio_input = models.is_some_and(|items| items.iter()
                        .any(|m| m["id"] == model.id && m["supportsAudioInput"] == true));
                }
            }
        }

        Self {
            direct_audio: value.pointer("/coordinator/acceptsAudio").and_then(Value::as_bool).unwrap_or(false),
            coordinator_backend,
            coordinator_selection_label,
            worker_model_automatic: value.pointer("/preferences/workerModel").is_none(),
            worker_model: value.pointer("/preferences/workerModel").and_then(|v| serde_json::from_value(v.clone()).ok()),
            favorite_models: value.pointer("/preferences/favoriteModels").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default(),
            access_ceiling: value.pointer("/discovery/runtimeMode").and_then(Value::as_str).map(str::to_owned),
            active_work,
            selection,
            providers,
        }
    }
}

pub fn provider_driver_label(driver: &str) -> String {
    match driver {
        "codex" => "Codex".into(),
        "claudeAgent" | "claude" => "Claude".into(),
        "antigravity" => "Antigravity".into(),
        "gemini" => "Gemini".into(),
        "opencode" => "OpenCode".into(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpdateState {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub message: Option<String>,
}

// ---------------------------------------------------------------------------
// Apps & connections (/api/provider-plugins, /api/app-connections)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum AppsSubTab {
    #[default]
    ProviderApps,
    DirectConnections,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManagerView {
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub profile_key: String,
    #[serde(default)]
    pub notice: String,
    #[serde(default)]
    pub entries: Vec<ProviderExtension>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderExtension {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub actions: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConnectionsView {
    #[serde(default)]
    pub discovered: Vec<DiscoveredServer>,
    #[serde(default)]
    pub connections: Vec<AppConnectionView>,
    #[serde(default)]
    pub sessions: Vec<AppSession>,
    #[serde(default)]
    pub session_error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServer {
    pub id: String,
    pub name: String,
    pub source: String,
    pub detail: String,
    pub available: bool,
    pub local: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConnectionView {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub local: bool,
    #[serde(default)]
    pub tool_names: Vec<String>,
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub tool_count: usize,
    #[serde(default)]
    pub grants: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSession {
    pub environment_id: String,
    pub thread_id: String,
    pub provider_instance_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub supported: bool,
    #[serde(default)]
    pub reason: String,
}

impl AppSession {
    pub fn grant_key(&self) -> String {
        serde_json::to_string(&[
            &self.environment_id,
            &self.thread_id,
            &self.provider_instance_id,
        ])
        .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// Host & devices (/api/machines, /api/environments, /api/host-links)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachinesSnapshot {
    #[serde(default)]
    pub host: Option<HostMachineInfo>,
    #[serde(default)]
    pub devices: Vec<PairedDeviceEntry>,
    #[serde(default)]
    pub invitations: Vec<PairingInvitationEntry>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateNetworkStatus {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default)]
    pub auth_url: Option<String>,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMachineInfo {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub network_managed: bool,
    #[serde(default)]
    pub network: Option<PrivateNetworkStatus>,
    #[serde(default)]
    pub builtin_network: Option<PrivateNetworkStatus>,
    #[serde(default)]
    pub can_manage_devices: Option<bool>,
    #[serde(default)]
    pub can_manage_host: Option<bool>,
    #[serde(default)]
    pub current_device_id: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceEntry {
    pub device_id: String,
    #[serde(default)]
    pub invitation_id: Option<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub device_label: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub expires_at: Option<u64>,
    #[serde(default)]
    pub revoked_at: Option<u64>,
    #[serde(default)]
    pub created_at: Option<u64>,
}

/// Wire payload returned by `POST /api/machines/invite` for pairing the user's own Mac/iPhone.
/// Custom `Debug` implementation redacts `code` so credentials never leak into logs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingCodePayload {
    pub protocol: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invitation_id: Option<String>,
    pub endpoint: String,
    pub instance_id: String,
    pub origin: String,
    pub label: String,
    pub code: String,
    pub expires_at: u64,
}

impl std::fmt::Debug for PairingCodePayload {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PairingCodePayload")
            .field("protocol", &self.protocol)
            .field("endpoint", &self.endpoint)
            .field("instance_id", &self.instance_id)
            .field("origin", &self.origin)
            .field("label", &self.label)
            .field("code", &"[REDACTED]")
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

/// Active pairing session displayed only after deliberate user action.
/// Custom `Debug` redacts both the pairing link and code.
#[derive(Clone)]
pub struct ActivePairingCode {
    pub payload: PairingCodePayload,
    pub link: String,
    pub qr_pixels: Option<rune::Pixels>,
}

impl std::fmt::Debug for ActivePairingCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActivePairingCode")
            .field("payload", &self.payload)
            .field("link", &"[REDACTED]")
            .field("has_qr", &self.qr_pixels.is_some())
            .finish()
    }
}

impl ActivePairingCode {
    pub fn is_expired(&self, now_ms: u64) -> bool {
        now_ms >= self.payload.expires_at
    }

    pub fn remaining_minutes(&self, now_ms: u64) -> u64 {
        let rem = self.payload.expires_at.saturating_sub(now_ms);
        rem.div_ceil(60_000).max(1)
    }
}

/// Build the exact `tot-pairing-v1` fragment link matching `src/desktop-support/pairing-link.ts`:
/// `<origin>/#tot-pair=<encodeURIComponent(JSON.stringify(payload))>`.
/// Credentials stay in the URL fragment, which browsers do not send to the host.
pub fn build_pairing_link(payload: &PairingCodePayload) -> Result<String, String> {
    let mut url = reqwest::Url::parse(&payload.origin)
        .map_err(|_| "Invalid pairing origin returned by host.".to_owned())?;
    let json = serde_json::to_string(payload)
        .map_err(|_| "Could not serialize pairing payload.".to_owned())?;
    url.set_fragment(Some(&format!("tot-pair={}", percent_encode_uri_component(&json))));
    Ok(url.to_string())
}

fn percent_encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Validate embedded Tailscale device hostname: 1–63 lowercase letters, numbers, or hyphens,
/// matching `src/server.ts` `/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/`.
pub fn valid_tailnet_hostname(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        return false;
    }
    let valid_edge = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let valid_mid = |b: u8| valid_edge(b) || b == b'-';
    valid_edge(bytes[0]) && valid_edge(bytes[bytes.len() - 1]) && bytes.iter().all(|&b| valid_mid(b))
}

pub fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetworkMode {
    Embedded,
    System,
}

impl NetworkMode {
    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Embedded => "embedded",
            Self::System => "system",
        }
    }

    pub fn from_wire(value: Option<&str>) -> Self {
        match value {
            Some("embedded") => Self::Embedded,
            _ => Self::System,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum PairingAccessLevel {
    #[default]
    Control,
    Read,
}

impl PairingAccessLevel {
    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Control => "control",
            Self::Read => "read",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInvitationEntry {
    pub code: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub expires_at: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentsSnapshot {
    #[serde(default)]
    pub project_execution: Option<String>,
    #[serde(default)]
    pub local: Option<LocalEnvironmentInfo>,
    #[serde(default)]
    pub environments: Vec<EnvironmentEntry>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEnvironmentInfo {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub connected: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentEntry {
    pub key: String,
    #[serde(default)]
    pub authorized: Option<bool>,
    #[serde(default)]
    pub unavailable: Option<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub connected: bool,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub work_count: usize,
    #[serde(default)]
    pub historical: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLinksSnapshot {
    #[serde(default)]
    pub hosts: Vec<TotHostLinkEntry>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TotHostLinkEntry {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub control: bool,
    #[serde(default)]
    pub available: bool,
}

#[derive(Clone, Debug, Default)]
pub struct HostDevicesSnapshot {
    pub machines: Option<MachinesSnapshot>,
    pub environments: Option<EnvironmentsSnapshot>,
    pub host_links: Option<HostLinksSnapshot>,
}

// ---------------------------------------------------------------------------
// Updates (/api/host-app-update, /api/desktop-updates, /api/host-app-update-policy)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostUpdateView {
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub host_name: Option<String>,
    #[serde(default)]
    pub backend_version: String,
    #[serde(default)]
    pub app_version: Option<String>,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub staging: bool,
    pub channel: Option<String>,
    pub installed_channel: Option<String>,
    pub source_commit: Option<String>,
    pub backend_source_commit: Option<String>,
    pub sequence: Option<u64>,
    pub latest_offer: Option<HostSnapshotTarget>,
    pub latest_error: Option<String>,
    #[serde(default)]
    pub latest_checked: bool,
    #[serde(default)]
    pub request: Option<HostUpdateRequestState>,
    #[serde(default)]
    pub(crate) blocking_decision: Option<HostUpdateDecision>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSnapshotTarget {
    pub version: String,
    pub source_commit: String,
    pub sequence: u64,
}

impl HostSnapshotTarget {
    pub(super) fn from_snapshot(snapshot: &super::snapshot_updates::Snapshot) -> Self {
        Self {
            version: snapshot.version.clone(),
            source_commit: snapshot.source_commit.clone(),
            sequence: snapshot.sequence,
        }
    }

    pub(super) fn display_version(&self) -> String {
        super::update_notes::latest_label(Some(&self.version), Some(self.sequence), &self.source_commit)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostUpdateDecision {
    pub environment_id: String,
    pub project_id: String,
    pub project_title: String,
    pub bot_id: String,
    pub thread_id: String,
    pub thread_title: String,
    pub request_id: String,
    pub kind: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostUpdateRequestState {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub source_commit: Option<String>,
    pub snapshot_sequence: Option<u64>,
    #[serde(default)]
    pub return_to_stable: bool,
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

impl HostUpdateRequestState {
    pub(super) fn snapshot(&self) -> Option<HostSnapshotTarget> {
        let commit = self.source_commit.as_ref().filter(|commit| super::snapshot_updates::is_commit(commit))?;
        Some(HostSnapshotTarget { version: self.version.clone(), source_commit: commit.clone(), sequence: self.snapshot_sequence? })
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopReleaseCheck {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub release_url: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub notes_truncated: bool,
    #[serde(default)]
    pub releases: Option<Vec<DesktopReleaseNotes>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopReleaseNotes {
    pub version: String,
    pub notes: Option<String>,
    #[serde(default)]
    pub notes_truncated: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTicket {
    pub name: String,
    pub url: String,
    pub size: u64,
    #[serde(default)]
    pub digest: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostUpdatePolicy {
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct UpdatesSnapshot {
    pub host_update: Option<HostUpdateView>,
    pub release_check: Option<Result<DesktopReleaseCheck, String>>,
}

impl UpdatesSnapshot {
    pub(super) fn checked_release(&self) -> Option<&DesktopReleaseCheck> {
        self.release_check.as_ref()?.as_ref().ok()
    }
}

#[cfg(test)]
mod lead_model_lock_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tot_t3_idle_session_is_unlocked_despite_stale_work_rows() {
        let idle = json!({
            "coordinator": {
                "backend": "tot-t3",
                "session": { "state": "idle", "activeWorkId": null, "activeRunId": null },
                "pending": []
            },
            "work": [
                { "status": "recovering" },
                { "status": "queued" },
                { "status": "waiting" },
                { "status": "awaiting_request_review" }
            ]
        });
        assert!(!LeadModelSnapshot::from_state_json(&idle).active_work);

        let unverified = json!({
            "coordinator": {
                "backend": "tot-t3",
                "session": { "state": "unverified" },
                "pending": []
            },
            "work": []
        });
        assert!(LeadModelSnapshot::from_state_json(&unverified).active_work);

        let pending_decision = json!({
            "coordinator": {
                "backend": "tot-t3",
                "session": { "state": "idle" },
                "pending": [{ "key": "req-1", "status": "pending", "live": true }]
            },
            "work": []
        });
        assert!(LeadModelSnapshot::from_state_json(&pending_decision).active_work);
    }
}

#[test]
fn local_mcp_parses_executable_and_args_without_shell_expansion() {
    let expected = vec!["node".to_owned(), "my file.js".to_owned()];
    assert_eq!(mcp_command(r#"["node","my file.js"]"#).unwrap(), expected);
    assert_eq!(mcp_command(r#"{"command":"node","args":["my file.js"]}"#).unwrap(), expected);
    assert!(mcp_command("node my file.js").is_none());
    assert!(mcp_command(r#"{"command":"server","env":{"TOKEN":"x"}}"#).is_none());
    assert!(mcp_command("[]").is_none());
}
