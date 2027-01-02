//! Native Rune Settings and Usage surfaces, replacing Electron routing for desktop utilities.
//!
//! Honors host-saved preferences, account limits, and full Settings pages with explicit scope
//! checks matching `src/pairing.ts` and `src/server.ts`, while always allowing device-local
//! Appearance overrides.

mod client;
pub(crate) mod fleet;
pub(crate) mod hosting;
mod models;
mod qr;
pub mod self_update;
mod snapshot_updates;
mod update_notes;
#[cfg(test)]
mod self_update_tests;
mod settings_integrations;
mod settings_nav;
pub(crate) use settings_nav::{focus_search as focus_settings_search, settings_view, NAV_WIDTH as SETTINGS_NAV_WIDTH, SETTINGS_FORM_MIN_WIDTH, SETTINGS_WIDE_MIN_WIDTH};
mod settings_personal;
mod settings_system;
mod settings_workspace;
mod routine_webhook;
#[cfg(test)]
mod settings_review_tests;
#[cfg(test)]
mod tests;
pub(crate) mod ui;
mod usage;
pub(crate) use usage::usage_view;

#[derive(Clone, Copy)]
enum UsageRefresh {
    Automatic { manual_queued: bool },
    Manual,
}

pub use client::{AccessScopes, DesktopClient};
pub use models::DesktopSurface;
pub(crate) use models::{LeadModelOption, LeadModelProvider, LeadModelSnapshot};
pub(crate) use models::HostUpdateDecision;
pub(crate) use models::{MemoryEntry, MemoryViewTab};
pub(crate) use models::SettingsTab;

use crate::appearance::{AppearanceMode, AppearanceStore, ThemeColors, normalize_theme_id};
use crate::worker_history::ForegroundRead;
use models::*;
use rune::{El, Latest, TextEdit, el};

pub(crate) struct ProviderUpdateReview {
    pub(crate) instance_id: String,
    pub(crate) version: String,
}

struct DesktopCheck {
    channel: snapshot_updates::UpdateChannel,
    refresh: bool,
}

/// Outcome of a generic settings mutation so `poll()` can refresh the right tab cleanly.
pub(crate) enum MutationOutcome {
    ProjectGroupCreated,
    MemoryEdited(String),
    PersonaSaved { id: String, previous_id: Option<String> },
    RoutineSaved(String),
    Notice {
        message: String,
        reload: ReloadTarget,
    },
    ProjectInspection(ProjectInspection),
    ProjectFolders(ProjectFolders),
    ProjectProfile(ProjectProfile, Option<String>),
    ProjectRemoved(String),
    ProjectStorage(ProjectStorageCleanupResult, bool),
    ProjectImportAuth(Option<String>),
    AppConnectionAdded,
    AppConnectionAuth {
        id: String,
        url: Option<String>,
    },
    ProviderCreated(ProvidersSnapshot, String),
    Providers(ProvidersSnapshot, String),
    LeadModelSelected(String, Option<LeadModelSelection>),
    WorkerModelSelected(Option<crate::host::ProjectModel>),
    ModelPreferencesUpdated,
    PairingCreated(ActivePairingCode),
    PairingCancelled,
    NetworkConfigured(String),
    HostLinks(HostLinksSnapshot, String),
    EnvironmentDiscovery(usize),
    HostUpdatePolicy(HostUpdatePolicy, String),
}

#[derive(Clone, Copy)]
pub(crate) enum ReloadTarget {
    Settings,
    Memory,
    Projects,
    Personas,
    Routines,
    Apps,
    HostDevices,
}

// ---------------------------------------------------------------------------
// State & async coordination
// ---------------------------------------------------------------------------

pub struct DesktopSurfacesState {
    pub(crate) client: DesktopClient,
    pub(crate) appearance: AppearanceStore,
    /// This app runs the Tot host on this computer.
    pub(crate) hosting_here: bool,
    pub(crate) active: Option<DesktopSurface>,
    pub(crate) settings_over_usage: bool,
    pub(crate) settings_tab: SettingsTab,
    pub(crate) settings_search: TextEdit,
    pub(crate) settings_directory_open: bool,
    pub(crate) appearance_target: AppearanceTarget,

    // General / Appearance / Hapstack
    pub(crate) host_prefs: HostPreferences,
    #[cfg(not(target_os = "ios"))]
    dictation_settings: Option<settings_personal::DictationSettings>,
    #[cfg(not(target_os = "ios"))]
    pub(crate) record_audio: bool,
    #[cfg(not(target_os = "ios"))]
    pub(crate) speech_download: crate::dictation::model::Download,
    pub(crate) owner_name_saved: Option<String>,
    pub(crate) host_version: Option<String>,
    pub(crate) hapstack: Option<HapstackInfo>,
    pub(crate) hapstack_kind: HapstackKind,
    pub(crate) hapstack_search: TextEdit,
    pub(crate) owner_name_edit: TextEdit,
    pub(crate) nickname_edit: TextEdit,
    pub(crate) instructions_edit: TextEdit,

    // Usage
    appearance_toast_until: Option<f64>,
    usage_selector_open: bool,
    usage_hidden: std::collections::BTreeSet<String>,
    usage_order: Vec<String>,
    pub(crate) usage_popup: Option<String>,
    usage_pinned: Vec<String>,
    usage_pins_read_at: f64,
    usage_drag: Option<usage::UsageProviderDrag>,
    pub(crate) usage: Option<UsageLimitsSnapshot>,
    usage_read_failed: bool,
    usage_refresh: Option<UsageRefresh>,
    usage_last_refresh: Option<std::time::Instant>,
    pub(crate) pending_credit_redeem: Option<PendingCreditRedeem>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) last_opened_url: Option<String>,

    // Memory
    pub(crate) memory_view: MemoryViewTab,
    pub(crate) memory_scope: String,
    pub(crate) memory_search: TextEdit,
    pub(crate) memory_query_applied: String,
    pub(crate) memory_page: usize,
    pub(crate) memory_data: Option<MemoryPageResponse>,
    memory_scopes: Vec<MemoryScopeOption>,
    pub(crate) memory_editing_id: Option<String>,
    pub(crate) memory_edit_draft: TextEdit,
    pub(crate) memory_confirm_forget_id: Option<String>,

    // Projects
    pub(crate) projects_data: Option<ProjectsSnapshot>,
    pub(crate) group_members: Option<std::collections::BTreeSet<String>>,
    pub(crate) group_name: TextEdit,
    pub(crate) project_add_root: TextEdit,
    pub(crate) project_add_title: TextEdit,
    pub(crate) project_import_endpoint: TextEdit,
    pub(crate) project_import_auth_url: Option<String>,
    pub(crate) project_inspection: Option<ProjectInspection>,
    pub(crate) project_delete_confirm: TextEdit,
    pub(crate) project_detail: Option<String>,
    project_profile: Option<ProjectProfile>,
    project_profiles: std::collections::HashMap<String, (std::time::Instant, ProjectProfile)>,
    project_detail_revalidate: bool,
    project_pending_inspection: Option<String>,
    project_name_copied: bool,
    profile_title: TextEdit, profile_icon: TextEdit,
    profile_title_conflict: bool, profile_icon_conflict: bool,
    action_name: TextEdit, action_command: TextEdit,
    pub(crate) project_folders: Option<ProjectFolders>,
    pub(crate) project_folder_filter: TextEdit,
    pub(crate) storage_report: Option<ProjectStorageCleanupResult>,
    pub(crate) storage_selection: std::collections::BTreeSet<String>,

    // Personas
    pub(crate) personas_data: Option<PersonasSnapshot>,
    pub(crate) persona_edit_previous_id: Option<String>,
    pub(crate) persona_form_open: bool,
    pub(crate) persona_name: TextEdit,
    pub(crate) persona_id: TextEdit,
    pub(crate) persona_description: TextEdit,
    pub(crate) persona_instructions: TextEdit,
    pub(crate) persona_confirm_delete_id: Option<String>,

    // Routines
    pub(crate) routines_data: Option<RoutinesSnapshot>,
    pub(crate) routine_editing_id: Option<String>,
    pub(crate) routine_edit_title: TextEdit,
    pub(crate) routine_edit_prompt: TextEdit,
    pub(crate) routine_confirm_delete_id: Option<String>,
    routine_webhook: routine_webhook::RoutineWebhookPanel,

    // Providers & Lead model
    pub(crate) providers_data: Option<ProvidersSnapshot>,
    pub(crate) lead_model_data: Option<LeadModelSnapshot>,
    pub(crate) lead_model_picker_open: bool,
    pub(crate) worker_model_picker_open: bool,
    // The main conversation composer's picker over the same lead model state.
    pub(crate) composer_model_open: bool,
    pub(crate) composer_model_search: TextEdit,
    pub(crate) composer_model_error: Option<String>,
    pub(crate) composer_model_switching: bool,
    pub(crate) pending_model: Option<(String, String)>,
    favorite_save: Latest<Result<(), String>>,
    pub(crate) saving_favorites: Option<Vec<FavoriteModel>>,
    pub(crate) composer_provider_filter: Option<String>,
    /// A narrow picker shows one pane at a time: models, or the selected model's options.
    pub(crate) composer_model_options_pane: bool,
    pub(crate) provider_editing_id: Option<String>,
    pub(crate) provider_edit_name: TextEdit,
    pub(crate) provider_edit_binary: TextEdit,
    pub(crate) provider_edit_home: TextEdit,
    pub(crate) provider_edit_args: TextEdit,
    pub(crate) provider_add_open: bool,
    pub(crate) provider_add_driver: String,
    pub(crate) provider_add_instance_id: TextEdit,
    pub(crate) provider_add_display_name: TextEdit,
    pub(crate) provider_update_review: Option<ProviderUpdateReview>,
    pub(crate) provider_confirm_remove_id: Option<String>,

    // Apps & connections
    pub(crate) apps_subtab: AppsSubTab,
    pub(crate) apps_provider_id: Option<String>,
    pub(crate) plugins_data: Option<PluginManagerView>,
    pub(crate) app_connections_data: Option<AppConnectionsView>,
    pub(crate) app_conn_local: bool,
    pub(crate) app_conn_name: TextEdit,
    pub(crate) app_conn_url: TextEdit,
    pub(crate) app_conn_signin_url: Option<(String, String)>,
    pub(crate) app_conn_confirm_remove_id: Option<String>,

    // Host & devices
    pub(crate) host_devices_data: Option<HostDevicesSnapshot>,
    pub(crate) device_confirm_revoke_id: Option<String>,
    pub(crate) env_confirm_remove_key: Option<String>,
    pub(crate) host_link_input: TextEdit,
    pub(crate) host_link_confirm_remove_id: Option<String>,
    pub(crate) pairing_panel_open: bool,
    pub(crate) pairing_label: TextEdit,
    pub(crate) pairing_access: PairingAccessLevel,
    pub(crate) pairing_client_origin_open: bool,
    pub(crate) pairing_client_origin: TextEdit,
    pub(crate) active_pairing: Option<ActivePairingCode>,
    pub(crate) paired_device_label: Option<String>,
    pairing_watch: Latest<Result<MachinesSnapshot, String>>,
    next_pairing_check: f64,
    pub(crate) pairing_copied: bool,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) pairing_now_ms_override: Option<u64>,
    pub(crate) network_options_open: bool,
    pub(crate) network_mode_draft: Option<NetworkMode>,
    pub(crate) network_hostname_edit: TextEdit,
    pub(crate) network_hostname_dirty: bool,
    pub(crate) network_port_edit: TextEdit,
    pub(crate) network_port_dirty: bool,

    // Updates (host + local desktop client self-updater)
    fleet: fleet::Fleet,
    pub(crate) updates_data: Option<UpdatesSnapshot>,
    update_policy: Option<HostUpdatePolicy>,
    pub(super) desktop_update_channel: snapshot_updates::UpdateChannel,
    pub(crate) client_update_env: self_update::ClientUpdateEnvironment,
    pub(crate) client_update_phase: self_update::ClientUpdatePhase,
    client_update_install: Latest<Result<(), Box<self_update::ClientUpdatePhase>>>,
    pub(crate) client_update_confirm_install: bool,
    pub(crate) client_update_last_notice: Option<String>,
    pub(crate) client_update_progress: self_update::DownloadProgressTracker,
    pub(crate) pending_quit: bool,

    // Banners
    pub(crate) settings_error: Option<String>,
    settings_read_errors: std::collections::HashMap<SettingsTab, String>,
    pub(crate) settings_notice: Option<String>,
    pub(crate) usage_error: Option<String>,
    pub(crate) usage_notice: Option<String>,

    // Async slots
    pub(crate) settings_load: Latest<Result<HostSettingsSnapshot, String>>,
    prefs_save_error: Option<String>,
    // The front is in flight. A field is busy only while its own patch is in the queue.
    prefs_queue: std::collections::VecDeque<PreferencesPatch>,
    prefs_save: Latest<Result<(), String>>,
    pub(crate) owner_save: Latest<Result<Option<String>, String>>,
    pub(crate) usage_load: ForegroundRead<Result<UsageLimitsSnapshot, String>>,
    pub(crate) usage_action: Latest<Result<String, String>>,
    pub(crate) memory_load: Latest<Result<MemoryPageResponse, String>>,
    pub(crate) projects_load: Latest<Result<ProjectsSnapshot, String>>,
    pub(crate) personas_load: Latest<Result<PersonasSnapshot, String>>,
    pub(crate) routines_load: Latest<Result<RoutinesSnapshot, String>>,
    pub(crate) providers_load: Latest<Result<ProvidersSnapshot, String>>,
    pub(crate) lead_model_load: Latest<Result<LeadModelSnapshot, String>>,
    pub(crate) plugins_load: Latest<Result<PluginManagerView, String>>,
    pub(crate) apps_load: Latest<Result<AppConnectionsView, String>>,
    pub(crate) host_devices_load: Latest<Result<HostDevicesSnapshot, String>>,
    updates_load: ForegroundRead<Result<UpdatesSnapshot, String>>,
    update_policy_load: Latest<Result<HostUpdatePolicy, String>>,
    client_update_check: ForegroundRead<Result<Option<self_update::ClientUpdateOffer>, String>>,
    desktop_check: Option<DesktopCheck>,
    update_check_waker: Option<rune::Waker>,
    host_notes_load: Latest<(String, update_notes::UpdateHistory)>,
    host_notes: Option<(String, update_notes::UpdateHistory)>,
    latest_notes_load: Latest<(snapshot_updates::Snapshot, update_notes::UpdateHistory)>,
    latest_notes: Option<(snapshot_updates::Snapshot, update_notes::UpdateHistory)>,
    installing_offer: Option<self_update::ClientUpdateOffer>,
    client_download_after_check: Option<(self_update::ClientUpdateOffer, bool)>,
    pub(crate) client_update_download: Latest<Result<self_update::StagedUpdate, String>>,
    /// The running download started on its own from a background check, so it stays quiet
    /// until it is ready and falls back to the plain offer if it fails.
    client_update_background: bool,
    pub(crate) review_update_decision: Option<HostUpdateDecision>,
    pub(crate) mutation: Latest<Result<MutationOutcome, String>>,

    next_sync: f64,
}

impl DesktopSurfacesState {
    pub fn new(client: DesktopClient) -> Self {
        Self::with_appearance_store(client, AppearanceStore::load_default())
    }

    pub fn with_appearance_store(client: DesktopClient, appearance: AppearanceStore) -> Self {
        let client_update_env = self_update::ClientUpdateEnvironment::detect();
        Self::with_stores(client, appearance, client_update_env)
    }

    pub fn with_stores(
        client: DesktopClient,
        appearance: AppearanceStore,
        client_update_env: self_update::ClientUpdateEnvironment,
    ) -> Self {
        let appearance_target =
            if appearance.has_device_override() || !client.scopes().can_write_settings {
                AppearanceTarget::Device
            } else {
                AppearanceTarget::Host
            };
        let last_outcome = self_update::consume_last_update_result(&client_update_env.work_dir);
        let (restored_run, restored_notice) = fleet::restore_saved_run(
            &client_update_env.work_dir,
            &client,
            &client_update_env.app_version,
            last_outcome.as_ref(),
        );
        let (client_update_phase, client_update_last_notice) = match last_outcome {
            Some(self_update::LastUpdateOutcome::Succeeded(ver)) => (
                self_update::ClientUpdatePhase::Idle,
                Some(restored_notice.unwrap_or_else(|| format!("Updated to Tot desktop v{ver}."))),
            ),
            Some(self_update::LastUpdateOutcome::Failed(msg)) => (
                self_update::ClientUpdatePhase::Error {
                    context: self_update::ErrorContext::Install,
                    message: msg,
                    retained_offer: None,
                    retained_staged: None,
                },
                None,
            ),
            None => (self_update::ClientUpdatePhase::Idle, restored_notice),
        };
        let fleet = fleet::Fleet::with_restored(restored_run);
        Self {
            client,
            appearance,
            hosting_here: false,
            active: None,
            settings_over_usage: false,
            settings_tab: SettingsTab::General,
            settings_search: TextEdit::new(""),
            settings_directory_open: false,
            appearance_target,
            host_prefs: HostPreferences::default(),
            #[cfg(not(target_os = "ios"))]
            dictation_settings: None,
            #[cfg(not(target_os = "ios"))]
            record_audio: crate::dictation::local::directory().is_ok_and(|dir| crate::dictation::local::record_audio(&dir)),
            #[cfg(not(target_os = "ios"))]
            speech_download: Default::default(),
            owner_name_saved: None,
            host_version: None,
            hapstack: None,
            hapstack_kind: HapstackKind::Skills,
            hapstack_search: TextEdit::new(""),
            owner_name_edit: TextEdit::new(""),
            nickname_edit: TextEdit::new("Tot"),
            instructions_edit: TextEdit::new(""),
            appearance_toast_until: None,
            usage_selector_open: false,
            usage_hidden: usage::load_hidden(),
            usage_order: usage::load_order(),
            usage_popup: None,
            usage_pinned: usage::load_pinned(),
            usage_pins_read_at: f64::NEG_INFINITY,
            usage_drag: None,
            usage_read_failed: false,
            usage_refresh: None,
            usage_last_refresh: None,
            usage: None,
            pending_credit_redeem: None,
            last_opened_url: None,
            memory_view: MemoryViewTab::Current,
            memory_scope: String::new(),
            memory_search: TextEdit::new(""),
            memory_query_applied: String::new(),
            memory_page: 0,
            memory_data: None,
            memory_scopes: Vec::new(),
            memory_editing_id: None,
            memory_edit_draft: TextEdit::new(""),
            memory_confirm_forget_id: None,
            projects_data: None,
            group_members: None,
            group_name: TextEdit::new(""),
            project_add_root: TextEdit::new(""),
            project_add_title: TextEdit::new(""),
            project_import_endpoint: TextEdit::new("http://127.0.0.1:3773/mcp"),
            project_import_auth_url: None,
            project_inspection: None,
            project_delete_confirm: TextEdit::new(""),
            project_detail: None, project_profile: None,
            project_profiles: Default::default(),
            project_detail_revalidate: false,
            project_pending_inspection: None,
            project_name_copied: false,
            profile_title: TextEdit::new(""), profile_icon: TextEdit::new(""),
            profile_title_conflict: false, profile_icon_conflict: false,
            action_name: TextEdit::new(""), action_command: TextEdit::new(""),
            project_folders: None,
            project_folder_filter: TextEdit::new(""),
            storage_report: None,
            storage_selection: Default::default(),
            personas_data: None,
            persona_edit_previous_id: None,
            persona_form_open: false,
            persona_name: TextEdit::new(""),
            persona_id: TextEdit::new(""),
            persona_description: TextEdit::new(""),
            persona_instructions: TextEdit::new(""),
            persona_confirm_delete_id: None,
            routines_data: None,
            routine_editing_id: None,
            routine_edit_title: TextEdit::new(""),
            routine_edit_prompt: TextEdit::new(""),
            routine_confirm_delete_id: None,
            routine_webhook: Default::default(),
            providers_data: None,
            lead_model_data: None,
            lead_model_picker_open: false,
            worker_model_picker_open: false,
            composer_model_open: false,
            composer_model_search: TextEdit::new(""),
            composer_model_error: None,
            composer_model_switching: false,
            pending_model: None,
            favorite_save: Latest::default(),
            saving_favorites: None,
            composer_provider_filter: None,
            composer_model_options_pane: false,
            provider_editing_id: None,
            provider_edit_name: TextEdit::new(""),
            provider_edit_binary: TextEdit::new(""),
            provider_edit_home: TextEdit::new(""),
            provider_edit_args: TextEdit::new(""),
            provider_add_open: false,
            provider_add_driver: String::new(),
            provider_add_instance_id: TextEdit::new(""),
            provider_add_display_name: TextEdit::new(""),
            provider_update_review: None,
            provider_confirm_remove_id: None,
            apps_subtab: AppsSubTab::ProviderApps,
            apps_provider_id: None,
            plugins_data: None,
            app_connections_data: None,
            app_conn_local: false,
            app_conn_name: TextEdit::new(""),
            app_conn_url: TextEdit::new(""),
            app_conn_signin_url: None,
            app_conn_confirm_remove_id: None,
            host_devices_data: None,
            device_confirm_revoke_id: None,
            env_confirm_remove_key: None,
            host_link_input: TextEdit::new(""),
            host_link_confirm_remove_id: None,
            pairing_panel_open: false,
            pairing_label: TextEdit::new("My device"),
            pairing_access: PairingAccessLevel::Control,
            pairing_client_origin_open: false,
            pairing_client_origin: TextEdit::new(""),
            active_pairing: None,
            paired_device_label: None,
            pairing_watch: Latest::default(),
            next_pairing_check: 0.,
            pairing_copied: false,
            pairing_now_ms_override: None,
            network_options_open: false,
            network_mode_draft: None,
            network_hostname_edit: TextEdit::new("tot"),
            network_hostname_dirty: false,
            network_port_edit: TextEdit::new("8443"),
            network_port_dirty: false,
            fleet,
            updates_data: None,
            update_policy: None,
            desktop_update_channel: snapshot_updates::UpdateChannel::load(&client_update_env.channel_state_dir()),
            client_update_env,
            client_update_phase,
            client_update_confirm_install: false,
            client_update_last_notice,
            client_update_progress: self_update::DownloadProgressTracker::default(),
            pending_quit: false,
            settings_error: None,
            settings_read_errors: Default::default(),
            settings_notice: None,
            usage_error: None,
            usage_notice: None,
            settings_load: Latest::default(),
            prefs_save_error: None,
            prefs_queue: Default::default(),
            prefs_save: Latest::default(),
            owner_save: Latest::default(),
            usage_load: ForegroundRead::default(),
            usage_action: Latest::default(),
            memory_load: Latest::default(),
            projects_load: Latest::default(),
            personas_load: Latest::default(),
            routines_load: Latest::default(),
            providers_load: Latest::default(),
            lead_model_load: Latest::default(),
            plugins_load: Latest::default(),
            apps_load: Latest::default(),
            host_devices_load: Latest::default(),
            updates_load: ForegroundRead::default(),
            update_policy_load: Latest::default(),
            client_update_check: ForegroundRead::default(),
            desktop_check: None,
            update_check_waker: None,
            host_notes_load: Latest::default(),
            host_notes: None,
            latest_notes_load: Latest::default(),
            latest_notes: None,
            installing_offer: None,
            client_download_after_check: None,
            client_update_download: Latest::default(),
            client_update_background: false,
            review_update_decision: None,
            client_update_install: Latest::default(),
            mutation: Latest::default(),
            next_sync: 15.0,
        }
    }

    pub fn set_waker(&mut self, waker: rune::Waker) {
        self.set_fleet_waker(waker.clone());
        self.settings_load.set_waker(waker.clone());
        self.prefs_save.set_waker(waker.clone());
        self.owner_save.set_waker(waker.clone());
        self.usage_action.set_waker(waker.clone());
        self.memory_load.set_waker(waker.clone());
        self.projects_load.set_waker(waker.clone());
        self.personas_load.set_waker(waker.clone());
        self.routines_load.set_waker(waker.clone());
        self.routine_webhook.request.set_waker(waker.clone());
        self.providers_load.set_waker(waker.clone());
        self.favorite_save.set_waker(waker.clone());
        self.lead_model_load.set_waker(waker.clone());
        self.plugins_load.set_waker(waker.clone());
        self.apps_load.set_waker(waker.clone());
        self.host_devices_load.set_waker(waker.clone());
        self.pairing_watch.set_waker(waker.clone());
        self.update_check_waker = Some(waker.clone());
        self.update_policy_load.set_waker(waker.clone());
        self.host_notes_load.set_waker(waker.clone());
        self.latest_notes_load.set_waker(waker.clone());
        self.client_update_download.set_waker(waker.clone());
        self.client_update_install.set_waker(waker.clone());
        self.mutation.set_waker(waker);
    }

    pub fn take_pending_quit(&mut self) -> bool {
        std::mem::take(&mut self.pending_quit)
    }

    pub fn is_client_update_downloading(&self) -> bool {
        matches!(
            self.client_update_phase,
            self_update::ClientUpdatePhase::Downloading { .. }
        )
    }

    pub fn startup_load(&mut self) {
        self.request_settings_load();
        // The main composer shows the lead model, so it is read once up front.
        self.request_lead_model_load();
    }

    pub fn scopes(&self) -> AccessScopes {
        self.client.scopes()
    }

    #[cfg(test)]
    pub fn appearance(&self) -> &AppearanceStore {
        &self.appearance
    }

    pub fn motion_enabled(&self) -> bool {
        self.host_prefs.motion
    }

    pub fn colors(&self, system_dark: bool) -> ThemeColors {
        self.appearance.resolve_colors(system_dark)
    }

    pub fn active(&self) -> Option<DesktopSurface> {
        self.active
    }

    pub fn is_open(&self) -> bool {
        self.active.is_some()
    }

    pub fn open(&mut self, surface: DesktopSurface) {
        self.routine_webhook.clear();
        self.close_composer_model_picker();
        self.settings_over_usage = surface == DesktopSurface::Settings
            && (self.settings_over_usage || self.active == Some(DesktopSurface::Usage));
        self.active = Some(surface);
        match surface {
            DesktopSurface::Settings => {
                self.settings_search = TextEdit::new("");
                self.settings_directory_open = false;
                self.settings_error = None;
                self.settings_notice = None;
                self.request_settings_load();
                self.load_active_settings_tab();
            }
            DesktopSurface::Usage => {
                self.usage_error = None;
                self.usage_notice = None;
                self.pending_credit_redeem = None;
                self.request_usage_load();
                self.trigger_usage_refresh(false);
            }
        }
    }

    #[allow(dead_code)]
    pub fn open_settings(&mut self) {
        self.open(DesktopSurface::Settings);
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn open_desktop_updates(&mut self) {
        self.settings_tab = SettingsTab::Updates;
        self.open(DesktopSurface::Settings);
    }

    pub(crate) fn open_persona_creator(&mut self) {
        self.settings_tab = SettingsTab::Personas;
        self.reset_persona_form();
        self.persona_form_open = true;
        self.open(DesktopSurface::Settings);
    }

    #[allow(dead_code)]
    pub fn open_usage(&mut self) {
        self.open(DesktopSurface::Usage);
    }

    pub(crate) fn dismiss_settings(&mut self) {
        let restore_usage = self.settings_over_usage;
        self.close();
        if restore_usage {
            self.active = Some(DesktopSurface::Usage);
        }
    }

    /// Cancel a visible confirmation before dismissing the Settings surface.
    /// This only clears UI intent; it never submits or rolls back a host operation.
    pub(crate) fn cancel_settings_confirmation(&mut self) -> bool {
        match self.settings_tab {
            SettingsTab::Memory => self.memory_confirm_forget_id.take().is_some(),
            SettingsTab::Projects if self.project_inspection.is_some() => {
                self.cancel_project_delete();
                true
            }
            SettingsTab::Personas => self.persona_confirm_delete_id.take().is_some(),
            SettingsTab::Routines => self.routine_confirm_delete_id.take().is_some()
                | self.routine_webhook.clear(),
            SettingsTab::Providers => {
                self.provider_update_review.take().is_some()
                    | self.provider_confirm_remove_id.take().is_some()
            }
            SettingsTab::Apps => self.app_conn_confirm_remove_id.take().is_some(),
            SettingsTab::HostDevices => {
                self.device_confirm_revoke_id.take().is_some()
                    | self.env_confirm_remove_key.take().is_some()
                    | self.host_link_confirm_remove_id.take().is_some()
            }
            SettingsTab::Updates => {
                self.fleet.confirm.take().is_some()
                    | std::mem::take(&mut self.client_update_confirm_install)
            }
            _ => false,
        }
    }

    /// What Escape does before it leaves Settings: closes the question or editor over the page.
    /// One with unsaved text stays, and says so.
    pub(crate) fn escape_settings_sheet(&mut self) -> bool {
        if self.cancel_settings_confirmation() {
            return true;
        }
        if self.mutation.is_pending() {
            return false;
        }
        let blank = |fields: &[&TextEdit]| fields.iter().all(|field| field.text.trim().is_empty());
        let unsaved = match self.settings_tab {
            SettingsTab::Memory => {
                let Some(id) = &self.memory_editing_id else { return false };
                let saved = self.memory_data.as_ref().and_then(|data| data.entries.iter().find(|entry| entry.stable_id() == *id));
                let unsaved = saved.is_some_and(|entry| entry.value.trim() != self.memory_edit_draft.text.trim());
                if !unsaved { self.cancel_memory_edit(); }
                unsaved
            }
            SettingsTab::Projects if self.project_detail.is_some() => {
                if self.storage_report.is_none() { return false; }
                let unsaved = !self.storage_selection.is_empty();
                if !unsaved { self.storage_report = None; }
                unsaved
            }
            SettingsTab::Projects => {
                if self.project_folders.take().is_some() { return true; }
                let Some(members) = &self.group_members else { return false };
                let unsaved = !members.is_empty() || !blank(&[&self.group_name]);
                if !unsaved { self.group_members = None; }
                unsaved
            }
            SettingsTab::Personas => {
                if !self.persona_form_open && self.persona_edit_previous_id.is_none() { return false; }
                let saved = self.persona_edit_previous_id.as_ref().and_then(|id|
                    self.personas_data.as_ref()?.personas.iter().find(|persona| persona.id == *id));
                let unsaved = match saved {
                    Some(saved) => self.persona_name.text != saved.name || self.persona_id.text != saved.id
                        || self.persona_description.text != saved.description || self.persona_instructions.text != saved.instructions,
                    None => !blank(&[&self.persona_name, &self.persona_id, &self.persona_description, &self.persona_instructions]),
                };
                if !unsaved { self.reset_persona_form(); }
                unsaved
            }
            SettingsTab::Routines => {
                let Some(id) = &self.routine_editing_id else { return false };
                let saved = self.routines_data.as_ref().and_then(|data| data.routines.iter().find(|routine| routine.id == *id));
                let unsaved = saved.is_some_and(|routine| routine.title != self.routine_edit_title.text.trim()
                    || routine.prompt != self.routine_edit_prompt.text.trim());
                if !unsaved { self.routine_editing_id = None; }
                unsaved
            }
            SettingsTab::Providers => {
                if let Some(id) = &self.provider_editing_id {
                    let Some(row) = self.providers_data.as_ref().and_then(|data| data.providers.iter().find(|row| row.instance_id == *id))
                        else { return false };
                    let config = row.config.clone().unwrap_or_default();
                    let name = if row.name == row.instance_id { "" } else { row.name.as_str() };
                    let unsaved = [(&self.provider_edit_name, name), (&self.provider_edit_binary, config.binary_path.as_str()),
                        (&self.provider_edit_home, config.home_path.as_str()), (&self.provider_edit_args, config.launch_args.as_str())]
                        .iter().any(|(edit, saved)| edit.text.trim() != saved.trim());
                    if unsaved { self.settings_notice = Some("Save or cancel first.".into()); }
                    else { self.provider_editing_id = None; }
                    return true;
                }
                if !self.provider_add_open { return false; }
                let unsaved = !blank(&[&self.provider_add_display_name, &self.provider_add_instance_id]);
                if !unsaved { self.clear_provider_add(); }
                unsaved
            }
            SettingsTab::HostDevices if self.pairing_panel_open => {
                self.toggle_pairing_panel();
                false
            }
            SettingsTab::HostDevices if self.network_options_open => {
                let unsaved = self.network_hostname_dirty || self.network_port_dirty;
                self.network_options_open = unsaved;
                unsaved
            }
            _ => return false,
        };
        if unsaved {
            self.settings_notice = Some("Save or cancel first.".into());
        }
        true
    }

    pub fn close(&mut self) -> bool {
        self.routine_webhook.clear();
        self.settings_over_usage = false;
        if self.active == Some(DesktopSurface::Settings) {
            self.cancel_settings_confirmation();
            self.project_pending_inspection = None;
        }
        self.close_composer_model_picker();
        self.pending_credit_redeem = None;
        self.active_pairing = None;
        self.paired_device_label = None;
        self.pairing_watch.cancel();
        self.pairing_panel_open = false;
        self.pairing_copied = false;
        self.fleet.confirm = None;
        self.client_update_confirm_install = false;
        self.active.take().is_some()
    }

    pub(crate) fn select_settings_tab(&mut self, tab: SettingsTab) {
        if tab != self.settings_tab {
            self.cancel_settings_confirmation();
            self.project_pending_inspection = None;
        }
        self.close_composer_model_picker();
        self.fleet.confirm = None;
        self.client_update_confirm_install = false;
        self.settings_tab = tab;
        self.settings_search = TextEdit::new("");
        self.settings_directory_open = false;
        self.settings_error = None;
        self.settings_notice = None;
        self.load_active_settings_tab();
    }

    fn load_active_settings_tab(&mut self) {
        #[cfg(not(target_os = "ios"))]
        if self.settings_tab == SettingsTab::General {
            self.dictation_settings = Some(settings_personal::DictationSettings::load());
        }
        match self.settings_tab {
            SettingsTab::General | SettingsTab::Appearance | SettingsTab::Hapstack => {
                self.request_settings_load();
            }
            SettingsTab::Memory => self.request_memory_load(),
            SettingsTab::Projects => self.request_projects_load(),
            SettingsTab::Personas => self.request_personas_load(),
            SettingsTab::Routines => self.request_routines_load(false),
            SettingsTab::Providers => {
                self.request_providers_load();
                if self.usage.is_none() && !self.usage_load.is_pending() {
                    self.request_usage_load();
                }
                self.request_lead_model_load();
            }
            SettingsTab::Apps => self.request_apps_load(),
            SettingsTab::Browser => {}
            SettingsTab::HostDevices => self.request_host_devices_load(),
            SettingsTab::Updates => self.refresh_update_page(),
        }
    }

    fn set_settings_read_error(&mut self, tab: SettingsTab, error: Option<String>) {
        if let Some(error) = error {
            self.settings_read_errors.insert(tab, error);
        } else {
            self.settings_read_errors.remove(&tab);
        }
    }

    pub fn poll(&mut self, now: f64) -> bool {
        let mut changed = false;
        #[cfg(not(target_os = "ios"))]
        if self.speech_download.poll() {
            changed = true;
            if !self.speech_download.active() {
                self.dictation_settings = Some(settings_personal::DictationSettings::load());
            }
        }

        if self.appearance_toast_until.is_some_and(|deadline| now >= deadline) {
            self.appearance_toast_until = None;
            changed = true;
        }
        if let Some(result) = self.settings_load.take() {
            let error = match result {
                Ok(snapshot) => {
                    self.apply_host_snapshot(snapshot);
                    None
                }
                Err(error) => Some(error),
            };
            for tab in [SettingsTab::General, SettingsTab::Appearance, SettingsTab::Hapstack] {
                self.set_settings_read_error(tab, error.clone());
            }
            changed = true;
        }

        if let Some(result) = self.prefs_save.take() && let Some(saved) = self.prefs_queue.pop_front() {
            // Switches preview immediately. Cancel and retry need the last confirmed
            // text until the host accepts that field's own change.
            let synced_appearance = saved.theme.is_some() || saved.motion.is_some();
            let notice = if saved.nickname.is_some() { "Saved assistant name." }
                else if saved.custom_instructions.is_some() { "Saved instructions." }
                else if saved.clean_old_tool_calls_now.is_some() { "Cleanup queued on the host." }
                else if saved.hapstack.is_some() || saved.delete_old_tool_calls.is_some() { "Saved to host." }
                else { "Saved reply settings." };
            if let Err(error) = result {
                self.prefs_save_error.get_or_insert(error);
            } else {
                if let Some(name) = saved.nickname {
                    if self.nickname_edit.text != name && self.nickname_edit.text.trim() == name {
                        self.nickname_edit = TextEdit::new(&name);
                    }
                    self.host_prefs.nickname = name;
                }
                if let Some(text) = saved.custom_instructions { self.host_prefs.custom_instructions = text; }
            }
            self.settings_error = self.prefs_save_error.clone();
            if self.prefs_queue.is_empty() {
                self.settings_notice = None;
                if self.prefs_save_error.is_none() {
                    self.appearance.remember_host(self.host_prefs.appearance.clone());
                    if synced_appearance { self.appearance_toast_until = Some(now + 3.5); }
                    else { self.settings_notice = Some(notice.into()); }
                }
                self.request_settings_load();
            } else {
                self.start_prefs_save();
            }
            changed = true;
        }

        if let Some(result) = self.owner_save.take() {
            match result {
                Ok(name) => {
                    let saved = name.as_deref().unwrap_or("");
                    if self.owner_name_edit.text != saved {
                        self.owner_name_edit = TextEdit::new(saved);
                    }
                    self.owner_name_saved = name;
                    // Discard any refresh started before the host accepted this name.
                    self.settings_load.cancel();
                    self.settings_error = None;
                    self.settings_notice = Some("Saved your name.".into());
                }
                Err(error) => {
                    self.settings_error = Some(error);
                    self.settings_notice = None;
                }
            }
            changed = true;
        }

        if let Some(result) = self.usage_load.take(|| Err("Couldn’t read provider limits.".into())) {
            match result {
                Ok(snapshot) => {
                    // Clear stale pending confirmation if account/creditId changed.
                    if let Some(pending) = &self.pending_credit_redeem {
                        let still_valid = snapshot.accounts.iter().any(|a| {
                            a.id == pending.account_id
                                && a.credit_id.as_deref() == Some(pending.credit_id.as_str())
                                && a.credits.unwrap_or(0) > 0
                        });
                        if !still_valid {
                            self.pending_credit_redeem = None;
                        }
                    }
                    self.usage = Some(snapshot);
                    self.usage_read_failed = false;
                    self.usage_error = None;
                }
                Err(error) => {
                    self.usage_read_failed = true;
                    self.pending_credit_redeem = None;
                    self.usage_error = Some(error);
                }
            }
            changed = true;
        }

        if let Some(result) = self.usage_action.take() {
            let refresh = self.usage_refresh.take();
            match result {
                Ok(message) => {
                    if !matches!(refresh, Some(UsageRefresh::Automatic { .. })) {
                        self.usage_notice = Some(message);
                    }
                    self.usage_error = None;
                    self.pending_credit_redeem = None;
                    self.request_usage_load();
                }
                Err(error) => {
                    self.usage_error = Some(error);
                    self.usage_notice = None;
                }
            }
            if matches!(refresh, Some(UsageRefresh::Automatic { manual_queued: true })) {
                self.trigger_usage_refresh(true);
            }
            changed = true;
        }

        if let Some(result) = self.memory_load.take() {
            match result {
                Ok(mut data) => {
                    self.memory_page = data.page.unwrap_or(self.memory_page);
                    self.memory_scopes = std::mem::take(&mut data.scopes);
                    self.memory_data = Some(data);
                    self.set_settings_read_error(SettingsTab::Memory, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::Memory, Some(error)),
            }
            changed = true;
        }

        if let Some(result) = self.projects_load.take() {
            match result {
                Ok(data) => {
                    if data.error.is_none() {
                        self.project_profiles.retain(|id, (_, profile)| {
                            data.projects.iter().any(|p| &p.id == id && p.title == profile.title)
                        });
                        if self.project_detail.as_ref().is_some_and(|id| {
                            !data.projects.iter().any(|p| &p.id == id)
                        }) {
                            self.close_project_details();
                        }
                    }
                    if data.error.is_none() {
                        self.project_detail_revalidate = self.project_detail.as_deref()
                            .is_some_and(|id| !self.project_profile_is_fresh(id));
                    }
                    self.projects_data = Some(data);
                    self.set_settings_read_error(SettingsTab::Projects, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::Projects, Some(error)),
            }
            changed = true;
        }

        if let Some(result) = self.personas_load.take() {
            match result {
                Ok(data) => {
                    self.personas_data = Some(data);
                    self.set_settings_read_error(SettingsTab::Personas, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::Personas, Some(error)),
            }
            changed = true;
        }

        if let Some(result) = self.routines_load.take() {
            match result {
                Ok(data) => {
                    self.routines_data = Some(data);
                    self.set_settings_read_error(SettingsTab::Routines, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::Routines, Some(error)),
            }
            changed = true;
        }

        changed |= self.poll_routine_webhook();

        if let Some(result) = self.providers_load.take() {
            match result {
                Ok(data) => {
                    if (self.provider_add_driver.is_empty()
                        || !data.drivers.iter().any(|d| d == &self.provider_add_driver))
                        && let Some(first_driver) = data.drivers.first()
                    {
                        self.provider_add_driver = first_driver.clone();
                    }
                    if self.provider_update_review.as_ref().is_some_and(|review| {
                        !data.available || !data.providers.iter().any(|provider| {
                            provider.enabled && provider.instance_id == review.instance_id
                        })
                    }) {
                        self.provider_update_review = None;
                    }
                    self.providers_data = Some(data);
                    if self.reconcile_apps_provider()
                        && self.settings_tab == SettingsTab::Apps
                        && self.apps_subtab == AppsSubTab::ProviderApps
                    {
                        self.request_plugins_load();
                    }
                    self.set_settings_read_error(SettingsTab::Providers, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::Providers, Some(error)),
            }
            changed = true;
        }

        if let Some(result) = self.lead_model_load.take() {
            match result {
                Ok(mut data) => {
                    if self.saving_favorites.is_some() && let Some(local) = &self.lead_model_data {
                        data.favorite_models.clone_from(&local.favorite_models);
                    }
                    self.lead_model_data = Some(data);
                }
                Err(error) => {
                    if self.settings_tab == SettingsTab::Providers && self.providers_data.is_some() {
                        self.settings_error = Some(error);
                    }
                }
            }
            changed = true;
        }

        if let Some(result) = self.favorite_save.take() {
            let submitted = self.saving_favorites.take();
            let desired = self.lead_model_data.as_ref().map(|lm| lm.favorite_models.clone());
            if desired != submitted && let Some(favorites) = desired {
                self.save_favorites(favorites);
            } else {
                if let Err(error) = result {
                    self.composer_model_error = Some(error);
                }
                // Supersede any snapshot started before the last favorite was saved.
                self.request_lead_model_load();
            }
            changed = true;
        }

        if let Some(result) = self.plugins_load.take() {
            let error = match result {
                Ok(data) if Some(data.instance_id.as_str()) == self.apps_provider_id.as_deref() => {
                    self.plugins_data = Some(data);
                    None
                }
                Ok(_) => Some("The host returned extensions for a different provider profile. Try Refresh.".into()),
                Err(error) => Some(error),
            };
            if self.apps_subtab == AppsSubTab::ProviderApps {
                self.set_settings_read_error(SettingsTab::Apps, error);
            }
            changed = true;
        }

        if let Some(result) = self.apps_load.take() {
            let error = match result {
                Ok(data) => { self.app_connections_data = Some(data); None }
                Err(error) => Some(error),
            };
            if self.apps_subtab == AppsSubTab::DirectConnections {
                self.set_settings_read_error(SettingsTab::Apps, error);
            }
            changed = true;
        }

        if let Some(Ok(machines)) = self.pairing_watch.take()
            && self.apply_pairing_receipt(&machines)
        {
            if let Some(data) = &mut self.host_devices_data {
                data.machines = Some(machines);
            }
            changed = true;
        }
        if self.is_waiting_for_pairing() && now >= self.next_pairing_check
            && !self.pairing_watch.is_pending()
        {
            self.next_pairing_check = now + 1.5;
            let client = self.client.clone();
            self.pairing_watch.request((), move |_| client.fetch_machines());
        }

        if let Some(result) = self.host_devices_load.take() {
            match result {
                Ok(data) => {
                    if let Some(machines) = &data.machines {
                        self.apply_pairing_receipt(machines);
                    }
                    self.sync_network_drafts_from(&data);
                    self.host_devices_data = Some(data);
                    self.set_settings_read_error(SettingsTab::HostDevices, None);
                }
                Err(error) => self.set_settings_read_error(SettingsTab::HostDevices, Some(error)),
            }
            changed = true;
        }

        if let Some(result) = self.updates_load.take(|| Err("Could not read host update status.".into())) {
            self.fleet.checking_host = false;
            match result {
                Ok(data) => {
                    self.updates_data = Some(data);
                    self.fleet.disconnected_since = None;
                    self.fleet.host_read_error = None;
                }
                Err(error) => {
                    if fleet::disconnected(&error) { self.fleet.disconnected_since.get_or_insert(now); }
                    self.fleet.host_read_error = Some(error);
                }
            }
            changed = true;
        }

        if let Some(Ok(policy)) = self.update_policy_load.take() {
            self.update_policy = Some(policy);
            changed = true;
        }

        if let self_update::ClientUpdatePhase::Downloading {
            progress, stage, ..
        } = &mut self.client_update_phase
        {
            let (next_pct, next_stage) = self.client_update_progress.snapshot();
            if *progress != next_pct || *stage != next_stage {
                *progress = next_pct;
                *stage = next_stage;
                changed = true;
            }
        }

        if let Some(result) = self.host_notes_load.take() {
            self.host_notes = Some(result);
            changed = true;
        }
        if let Some(result) = self.latest_notes_load.take() {
            self.latest_notes = Some(result);
            self.open_latest_notes();
            changed = true;
        }

        let desktop_check_result = self.client_update_check
            .take(|| Err("Could not check for desktop updates.".into()))
            .and_then(|result| {
                let check = self.desktop_check.take()?;
                changed = true;
                if self.fleet.checking_desktop
                    && (!check.refresh || check.channel != self.desktop_update_channel)
                {
                    // Drain the old read before starting the check for the current selection.
                    self.start_desktop_check(true);
                } else if !check.refresh {
                    self.apply_background_desktop_check(result);
                } else {
                    return Some(result);
                }
                None
            });
        if let Some(result) = desktop_check_result {
            self.fleet.checking_desktop = false;
            if result.is_ok() {
                self.clear_check_feedback();
            }
            let download = self.client_download_after_check.take();
            match result {
                Ok(Some(offer)) if download.is_some() => {
                    let (previous, exact) = download.unwrap();
                    // A newer regular release replaces a stale plan; only snapshots and returns
                    // to stable need the user to review a changed target.
                    let plain = offer.snapshot.is_none() && !offer.returning_to_stable
                        && previous.snapshot.is_none() && !previous.returning_to_stable;
                    if exact && plain && !offer.same_target(&previous)
                        && let Some(desktop) = self.fleet.run.as_mut().and_then(|run| run.desktop.as_mut())
                    {
                        desktop.version = offer.version.clone();
                    }
                    if !plain && (exact || previous.snapshot.is_some() || previous.returning_to_stable) && !offer.same_target(&previous) {
                        self.client_update_phase = self_update::ClientUpdatePhase::Error {
                            context: self_update::ErrorContext::Download,
                            message: format!(
                                "Tot {} is now available. Review the new update before downloading.",
                                offer.display_version(),
                            ),
                            retained_offer: Some(offer),
                            retained_staged: None,
                        };
                    } else {
                        self.begin_client_update_download(offer);
                    }
                }
                Ok(None) if download.as_ref().is_some_and(|(_, exact)| *exact) => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Download,
                        message: "The version in this update plan is no longer offered. Check for updates and review the plan again.".into(),
                        retained_offer: None,
                        retained_staged: None,
                    };
                }
                Err(message) if download.is_some() => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Download,
                        message: format!("Couldn't confirm the latest update. {message}"),
                        retained_offer: download.map(|(offer, _)| offer),
                        retained_staged: None,
                    };
                }
                Ok(Some(offer)) => {
                    let already_ready = matches!(&self.client_update_phase,
                        self_update::ClientUpdatePhase::Ready { offer: staged, .. } if staged.same_target(&offer)
                    );
                    if !already_ready {
                        self.client_update_confirm_install = false;
                        self.client_update_phase = self_update::ClientUpdatePhase::Available {
                            offer,
                            checked_at_ms: self_update::now_ms(),
                        };
                    }
                }
                Ok(None) => {
                    self.client_update_confirm_install = false;
                    self.client_update_phase = self_update::ClientUpdatePhase::Current {
                        checked_at_ms: self_update::now_ms(),
                    };
                }
                Err(message) if self.desktop_update_channel == snapshot_updates::UpdateChannel::Latest => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Check,
                        message,
                        retained_offer: None,
                        retained_staged: None,
                    };
                }
                Err(_) if self.client_update_has_result() => {
                    self.fleet.feedback = Some(fleet::CHECK_FAILED.into());
                }
                Err(message) => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Check,
                        message,
                        retained_offer: None,
                        retained_staged: None,
                    };
                }
            }
            self.open_latest_notes();
        }

        if let Some(result) = self.client_update_install.take() {
            match result {
                Ok(()) => self.pending_quit = true,
                Err(phase) => self.client_update_phase = *phase,
            }
            changed = true;
        }

        if let Some(result) = self.client_update_download.take() {
            let current_offer = match &self.client_update_phase {
                self_update::ClientUpdatePhase::Downloading { offer, .. } => Some(offer.clone()),
                self_update::ClientUpdatePhase::Error { retained_offer, .. } => {
                    retained_offer.clone()
                }
                _ => None,
            };
            match result {
                Ok(staged) => {
                    if let Some(offer) = current_offer {
                        self.client_update_phase =
                            self_update::ClientUpdatePhase::Ready { offer, staged };
                    }
                }
                Err(_) if self.client_update_background && current_offer.is_some() => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Available {
                        offer: current_offer.unwrap(),
                        checked_at_ms: self_update::now_ms(),
                    };
                }
                Err(message) => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Download,
                        message,
                        retained_offer: current_offer,
                        retained_staged: None,
                    };
                }
            }
            self.client_update_background = false;
            changed = true;
        }

        if let Some(result) = self.mutation.take() {
            match result {
                Ok(MutationOutcome::Notice { message, reload }) => {
                    self.settings_notice = Some(message);
                    self.settings_error = None;
                    match reload {
                        ReloadTarget::Settings => self.request_settings_load(),
                        ReloadTarget::Memory => self.request_memory_load(),
                        ReloadTarget::Projects => self.request_projects_load(),
                        ReloadTarget::Personas => self.request_personas_load(),
                        ReloadTarget::Routines => self.request_routines_load(true),
                        ReloadTarget::Apps => self.request_apps_load(),
                        ReloadTarget::HostDevices => self.request_host_devices_load(),
                    }
                }
                Ok(MutationOutcome::PersonaSaved { id, previous_id }) => {
                    if self.persona_id.text.trim() == id && self.persona_edit_previous_id == previous_id {
                        self.reset_persona_form();
                    }
                    self.settings_notice = Some("Persona saved.".into());
                    self.settings_error = None;
                    self.request_personas_load();
                }
                Ok(MutationOutcome::RoutineSaved(id)) => {
                    if self.routine_editing_id.as_deref() == Some(id.as_str()) {
                        self.routine_editing_id = None;
                    }
                    self.settings_notice = Some("Routine updated.".into());
                    self.settings_error = None;
                    self.request_routines_load(true);
                }
                Ok(MutationOutcome::MemoryEdited(id)) => {
                    if self.memory_editing_id.as_deref() == Some(id.as_str()) {
                        self.memory_editing_id = None;
                    }
                    self.settings_error = None;
                    self.settings_notice = Some("Memory saved.".into());
                    self.request_memory_load();
                }
                Ok(MutationOutcome::ProjectGroupCreated) => {
                    self.group_members = None;
                    self.group_name = TextEdit::new("");
                    self.settings_error = None;
                    self.settings_notice = Some("Repository group created.".into());
                    self.request_projects_load();
                }
                Ok(MutationOutcome::ProjectFolders(folders)) => {
                    self.project_folder_filter = TextEdit::new("");
                    self.project_add_root = TextEdit::new(&folders.path);
                    self.project_folders = Some(folders);
                    self.settings_notice = None;
                    self.settings_error = None;
                }
                Ok(MutationOutcome::ProjectStorage(report, preview)) => {
                    self.storage_selection.clear();
                    self.settings_notice = (!preview).then(|| format!("Removed {} worktrees. {} kept, {} failed.", report.removed, report.kept, report.failed));
                    self.settings_error = None;
                    self.storage_report = Some(report);
                }
                Ok(MutationOutcome::ProjectProfile(profile, operation)) => {
                    if self.project_profiles.len() >= 16 && !self.project_profiles.contains_key(&profile.project_id)
                        && let Some(oldest) = self.project_profiles.iter().min_by_key(|(_, (time, _))| *time)
                            .map(|(id, _)| id.clone())
                    {
                        self.project_profiles.remove(&oldest);
                    }
                    self.project_profiles.insert(profile.project_id.clone(), (std::time::Instant::now(), profile.clone()));
                    if self.project_detail.as_ref() == Some(&profile.project_id) {
                        self.apply_project_profile(profile, operation.as_deref());
                        if self.active == Some(DesktopSurface::Settings) && self.settings_tab == SettingsTab::Projects {
                            self.settings_error = None;
                        }
                    }
                    if operation.as_deref() == Some("identity") { self.request_projects_load(); }
                }
                Ok(MutationOutcome::ProjectInspection(insp)) => {
                    let expected = self.project_pending_inspection.take();
                    if expected.as_ref() == Some(&insp.project_id)
                        && self.project_detail.as_ref() == Some(&insp.project_id)
                        && self.active == Some(DesktopSurface::Settings)
                        && self.settings_tab == SettingsTab::Projects
                    {
                        self.project_inspection = Some(insp);
                        self.project_delete_confirm = TextEdit::new("");
                        self.project_name_copied = false;
                        self.settings_error = None;
                        self.settings_notice = None;
                    } else if expected.is_some() {
                        self.settings_notice = None;
                        self.settings_error = Some("The host returned a different project. Open the removal confirmation again.".into());
                    }
                }
                Ok(MutationOutcome::ProjectRemoved(id)) => {
                    self.project_profiles.remove(&id);
                    if self.project_detail.as_ref() == Some(&id) {
                        self.close_project_details();
                    }
                    if let Some(snapshot) = &mut self.projects_data {
                        snapshot.projects.retain(|project| project.id != id);
                    }
                    if self.active == Some(DesktopSurface::Settings) && self.settings_tab == SettingsTab::Projects {
                        self.settings_notice = Some("Project removed from Tot. Your files are unchanged.".into());
                        self.settings_error = None;
                    }
                    self.request_projects_load();
                }
                Ok(MutationOutcome::ProjectImportAuth(url)) => {
                    self.project_import_auth_url = url;
                    self.settings_notice = Some("Approval started. Complete sign-in in your browser.".into());
                    self.settings_error = None;
                    self.request_projects_load();
                }
                Ok(MutationOutcome::AppConnectionAdded) => {
                    self.app_conn_name = TextEdit::new("");
                    self.app_conn_url = TextEdit::new("");
                    self.settings_notice = Some("Server added. Connect it and choose which sessions can use it.".into());
                    self.settings_error = None;
                    self.request_apps_load();
                }
                Ok(MutationOutcome::AppConnectionAuth { id, url }) => {
                    self.app_conn_signin_url = url.map(|u| (id, u));
                    self.settings_notice = Some("Connection check started.".into());
                    self.settings_error = None;
                    self.request_apps_load();
                }
                Ok(MutationOutcome::ProviderCreated(view, instance_id)) => {
                    self.clear_provider_add();
                    let message = match view.providers.iter().find(|row| row.instance_id == instance_id) {
                        Some(row) if !row.installed => "Provider added. Install its CLI on the host, then refresh Providers.",
                        Some(row) if row.auth == "unauthenticated" => "Provider added. Open Configure for sign-in help.",
                        _ => "Provider added.",
                    };
                    self.apply_provider_change(view, message.into());
                }
                Ok(MutationOutcome::Providers(view, msg)) => self.apply_provider_change(view, msg),
                Ok(MutationOutcome::ModelPreferencesUpdated) => {
                    self.composer_model_switching = false;
                    self.composer_model_error = None;
                    self.request_lead_model_load();
                }
                Ok(MutationOutcome::WorkerModelSelected(model)) => {
                    self.settings_error = None;
                    self.settings_notice = None;
                    if let Some(lm) = self.lead_model_data.as_mut() {
                        self.lead_model_load.cancel();
                        lm.worker_model = model;
                        lm.worker_model_automatic = false;
                    } else {
                        self.request_lead_model_load();
                    }
                }
                Ok(MutationOutcome::LeadModelSelected(msg, selection)) => {
                    self.composer_model_switching = false;
                    self.composer_model_error = None;
                    self.settings_notice = Some(msg);
                    self.settings_error = None;
                    self.pending_model = None;
                    if let (Some(selection), Some(lm)) = (selection, self.lead_model_data.as_mut()) {
                        self.lead_model_load.cancel();
                        lm.selection = Some(selection);
                    } else {
                        self.request_lead_model_load();
                    }
                }
                Ok(MutationOutcome::PairingCreated(code)) => {
                    self.active_pairing = Some(code);
                    self.paired_device_label = None;
                    self.next_pairing_check = now;
                    self.pairing_copied = false;
                    self.settings_notice = Some("Pairing code ready. Scan or copy on your other device.".into());
                    self.settings_error = None;
                }
                Ok(MutationOutcome::PairingCancelled) => {
                    self.active_pairing = None;
                    self.pairing_copied = false;
                    self.settings_notice = Some("Pairing code cancelled.".into());
                    self.settings_error = None;
                    self.request_host_devices_load();
                }
                Ok(MutationOutcome::NetworkConfigured(msg)) => {
                    self.active_pairing = None;
                    self.pairing_copied = false;
                    self.network_port_dirty = false;
                    self.network_hostname_dirty = false;
                    self.settings_notice = Some(msg);
                    self.settings_error = None;
                    self.request_host_devices_load();
                }
                Ok(MutationOutcome::EnvironmentDiscovery(failed)) => {
                    self.settings_notice = (failed == 0).then(|| "Project lists refreshed.".into());
                    self.settings_error = match failed {
                        0 => None,
                        1 => Some("One worker couldn’t refresh its project list.".into()),
                        n => Some(format!("{n} workers couldn’t refresh their project lists.")),
                    };
                    self.request_host_devices_load();
                }
                Ok(MutationOutcome::HostLinks(links, msg)) => {
                    if self.host_devices_load.is_pending() {
                        self.request_host_devices_load();
                    }
                    if let Some(data) = &mut self.host_devices_data {
                        data.host_links = Some(links);
                    }
                    self.host_link_input = TextEdit::new("");
                    self.settings_notice = Some(msg);
                    self.settings_error = None;
                }
                Ok(MutationOutcome::HostUpdatePolicy(policy, msg)) => {
                    self.update_policy = Some(policy);
                    self.settings_notice = Some(msg);
                    self.settings_error = None;
                }
                Err(error) => {
                    self.project_pending_inspection = None;
                    if self.settings_tab == SettingsTab::Projects && let Some(id) = &self.project_detail {
                        self.project_profiles.remove(id);
                    }
                    let model_save_failed = self.pending_model.take().is_some();
                    if model_save_failed || self.composer_model_switching || self.worker_model_picker_open {
                        self.composer_model_switching = false;
                        self.composer_model_error = Some(error.clone());
                    }
                    self.settings_error = Some(error);
                    self.settings_notice = None;
                }
            }
            changed = true;
        }

        if self.project_detail_revalidate
            && self.active == Some(DesktopSurface::Settings)
            && self.settings_tab == SettingsTab::Projects
            && !self.mutation.is_pending()
            && self.project_inspection.is_none()
        {
            self.project_detail_revalidate = false;
            if self.scopes().can_manage_limits && let Some(id) = self.project_detail.clone()
                && !self.project_profile_is_fresh(&id)
            {
                self.project_preferences(id, None);
                changed = true;
            }
        }

        if now >= self.next_sync {
            if !self.settings_load.is_pending() && !self.prefs_save.is_pending() {
                self.request_settings_load();
            }
            if self.active == Some(DesktopSurface::Usage)
                && self.client.scopes().can_manage_limits
                && !self.usage_load.is_pending()
            {
                self.request_usage_load();
                self.trigger_usage_refresh(false);
                self.usage_pins_read_at = now;
            } else if !self.usage_pinned.is_empty()
                && self.client.scopes().can_manage_limits
                && !self.usage_load.is_pending()
                && now - self.usage_pins_read_at >= 60.
            {
                // The usage cache can outlive an enabled provider, even before Settings opens.
                if !self.providers_load.is_pending() && self.active != Some(DesktopSurface::Settings) {
                    self.request_providers_load();
                }
                // Pinned meters in the top bar read the host's cached limits each minute and
                // ask for a provider refresh at most every five minutes.
                self.request_usage_load();
                self.trigger_usage_refresh(false);
                self.usage_pins_read_at = now;
            }
            self.next_sync = now + if self.active == Some(DesktopSurface::Settings) { 5.0 } else { 20.0 };
        }

        changed | self.poll_fleet(now)
    }

    fn apply_host_snapshot(&mut self, snapshot: HostSettingsSnapshot) {
        // An unchanged read must keep the selection, undo history and any
        // composition in progress. Only replace a clean field that changed remotely.
        let update_owner = self.owner_name_saved != snapshot.owner_name
            && self.owner_name_edit.text.trim() == self.owner_name_saved.as_deref().unwrap_or("").trim();
        let update_nickname = self.host_prefs.nickname != snapshot.preferences.nickname
            && self.nickname_edit.text.trim() == self.host_prefs.nickname.trim();
        let update_instructions = self.host_prefs.custom_instructions != snapshot.preferences.custom_instructions
            && self.instructions_edit.text == self.host_prefs.custom_instructions;

        self.appearance
            .remember_host(snapshot.preferences.appearance.clone());
        self.host_prefs = snapshot.preferences;
        self.owner_name_saved = snapshot.owner_name;
        self.host_version = snapshot.host_version;
        self.hapstack = snapshot.hapstack;

        if update_owner {
            self.owner_name_edit = TextEdit::new(self.owner_name_saved.as_deref().unwrap_or(""));
        }
        if update_nickname {
            self.nickname_edit = TextEdit::new(&self.host_prefs.nickname);
        }
        if update_instructions {
            self.instructions_edit = TextEdit::new(&self.host_prefs.custom_instructions);
        }
    }

    // -----------------------------------------------------------------------
    // Loaders
    // -----------------------------------------------------------------------

    pub(crate) fn request_settings_load(&mut self) {
        if !self.prefs_queue.is_empty() { return; }
        let client = self.client.clone();
        self.settings_load
            .request((), move |_| client.fetch_settings());
    }

    pub(crate) fn request_usage_load(&mut self) {
        if !self.client.scopes().can_manage_limits {
            self.usage_error = None;
            return;
        }
        let client = self.client.clone();
        self.usage_load
            .request(move || client.fetch_usage_limits(), self.update_check_waker.clone());
    }

    pub(crate) fn request_memory_load(&mut self) {
        let client = self.client.clone();
        let view = self.memory_view;
        let scope = self.memory_scope.clone();
        let query = self.memory_query_applied.clone();
        let page = self.memory_page;
        self.memory_load
            .request((), move |_| client.fetch_memory(view, &scope, &query, page));
    }

    pub(crate) fn request_projects_load(&mut self) {
        let client = self.client.clone();
        self.projects_load
            .request((), move |_| client.fetch_projects());
    }

    pub(crate) fn request_personas_load(&mut self) {
        let client = self.client.clone();
        self.personas_load
            .request((), move |_| client.fetch_personas());
    }

    pub(crate) fn request_routines_load(&mut self, force: bool) {
        let client = self.client.clone();
        self.routines_load
            .request((), move |_| client.fetch_routines(force));
    }

    pub(crate) fn request_providers_load(&mut self) {
        let client = self.client.clone();
        let check = self.providers_data.as_ref().is_none_or(|view| view.update_checks)
            && self.settings_tab == SettingsTab::Providers;
        self.providers_load.request((), move |_| {
            if check { client.automatic_provider_check() } else { client.fetch_providers() }
        });
    }

    pub(crate) fn request_lead_model_load(&mut self) {
        let client = self.client.clone();
        self.lead_model_load
            .request((), move |_| client.fetch_lead_model_state());
    }

    pub(crate) fn request_plugins_load(&mut self) {
        let Some(instance_id) = self.apps_provider_id.clone() else {
            return;
        };
        let client = self.client.clone();
        self.plugins_load
            .request((), move |_| client.fetch_provider_plugins(&instance_id));
    }

    fn reconcile_apps_provider(&mut self) -> bool {
        let Some(data) = &self.providers_data else { return false; };
        let selected = self.apps_provider_id.as_deref();
        if data.providers.iter().any(|row| Some(row.instance_id.as_str()) == selected) {
            return false;
        }
        let next = data.providers.iter().find(|row| row.enabled)
            .or_else(|| data.providers.first()).map(|row| row.instance_id.clone());
        if next == self.apps_provider_id {
            return false;
        }
        self.apps_provider_id = next;
        self.plugins_load.cancel();
        self.plugins_data = None;
        if self.apps_subtab == AppsSubTab::ProviderApps {
            self.set_settings_read_error(SettingsTab::Apps, None);
        }
        true
    }

    pub(crate) fn request_apps_load(&mut self) {
        match self.apps_subtab {
            AppsSubTab::ProviderApps => {
                if self.providers_data.is_none() && !self.providers_load.is_pending() {
                    self.request_providers_load();
                }
                self.reconcile_apps_provider();
                self.request_plugins_load();
            }
            AppsSubTab::DirectConnections => {
                let client = self.client.clone();
                self.apps_load
                    .request((), move |_| client.fetch_app_connections());
            }
        }
    }

    pub(crate) fn request_host_devices_load(&mut self) {
        self.device_confirm_revoke_id = None;
        self.host_link_confirm_remove_id = None;
        self.env_confirm_remove_key = None;
        let client = self.client.clone();
        self.host_devices_load
            .request((), move |_| client.fetch_host_devices());
    }

    fn request_updates_load(&mut self) {
        if self.fleet.checking_host {
            return;
        }
        let client = self.client.clone();
        self.fleet.checking_host = true;
        self.updates_load
            .request(move || client.fetch_updates(), self.update_check_waker.clone());
    }

    fn request_update_policy(&mut self) {
        if self.scopes().can_read && !self.mutation.is_pending() && !self.update_policy_load.is_pending() {
            let client = self.client.clone();
            self.update_policy_load.request((), move |_| client.fetch_host_update_policy());
        }
    }

    // -----------------------------------------------------------------------
    // Appearance & General actions
    // -----------------------------------------------------------------------

    pub(crate) fn set_appearance_target(&mut self, target: AppearanceTarget) {
        if target == AppearanceTarget::Host && !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Host appearance changes require settings:write access.".into());
            return;
        }
        self.settings_error = None;
        self.appearance_target = target;
        if target == AppearanceTarget::Host && self.appearance.has_device_override() {
            if let Err(err) = self.appearance.set_device_override(None) {
                self.settings_error = Some(err);
            } else {
                self.settings_notice = Some("Following host appearance.".into());
            }
        }
    }

    pub(crate) fn clear_device_override(&mut self) {
        match self.appearance.set_device_override(None) {
            Ok(()) => {
                self.settings_error = None;
                self.settings_notice = Some("Reset to host appearance.".into());
                if self.client.scopes().can_write_settings {
                    self.appearance_target = AppearanceTarget::Host;
                }
            }
            Err(err) => self.settings_error = Some(err),
        }
    }

    pub(crate) fn apply_appearance_change(
        &mut self,
        mode: Option<AppearanceMode>,
        light: Option<&str>,
        dark: Option<&str>,
    ) {
        let mut next = self.appearance.effective().clone();
        if let Some(m) = mode {
            next.mode = m;
        }
        if let Some(l) = light {
            next.palettes.light = normalize_theme_id(Some(l)).to_owned();
        }
        if let Some(d) = dark {
            next.palettes.dark = normalize_theme_id(Some(d)).to_owned();
        }

        if self.appearance_target == AppearanceTarget::Device
            || !self.client.scopes().can_write_settings
        {
            match self.appearance.set_device_override(Some(next)) {
                Ok(()) => {
                    self.appearance_target = AppearanceTarget::Device;
                    self.settings_error = None;
                    self.settings_notice = Some("Saved for this device.".into());
                }
                Err(err) => self.settings_error = Some(err),
            }
            return;
        }

        self.host_prefs.appearance = next.clone();
        self.appearance.sync_host(next.clone());
        let patch = PreferencesPatch {
            theme: Some(next.mode.as_wire().to_owned()),
            light_palette: Some(next.palettes.light),
            dark_palette: Some(next.palettes.dark),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn toggle_motion(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.motion = !self.host_prefs.motion;
        let patch = PreferencesPatch {
            motion: Some(self.host_prefs.motion),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn toggle_detailed_replies(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.detailed_replies = !self.host_prefs.detailed_replies;
        let patch = PreferencesPatch {
            detailed_replies: Some(self.host_prefs.detailed_replies),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn toggle_progress_updates(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.progress_updates = !self.host_prefs.progress_updates;
        let patch = PreferencesPatch {
            progress_updates: Some(self.host_prefs.progress_updates),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn toggle_prompt_suggestions(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.prompt_suggestions = !self.host_prefs.prompt_suggestions;
        let patch = PreferencesPatch {
            prompt_suggestions: Some(self.host_prefs.prompt_suggestions),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn toggle_old_tool_cleanup(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.delete_old_tool_calls = !self.host_prefs.delete_old_tool_calls;
        self.dispatch_prefs_save(PreferencesPatch {
            delete_old_tool_calls: Some(self.host_prefs.delete_old_tool_calls),
            ..PreferencesPatch::default()
        });
    }

    pub(crate) fn toggle_hapstack(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        self.host_prefs.hapstack = !self.host_prefs.hapstack;
        let patch = PreferencesPatch {
            hapstack: Some(self.host_prefs.hapstack),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn trigger_hapstack_check(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Checking Hapstack updates requires settings:write access.".into());
            return;
        }
        self.settings_error = None;
        self.settings_notice = Some("Checking for Hapstack updates…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.check_hapstack_update()?;
            Ok(MutationOutcome::Notice {
                message: "Hapstack update check started.".into(),
                reload: ReloadTarget::Settings,
            })
        });
    }

    pub(crate) fn save_owner_name_edit(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing your name requires settings:write access.".into());
            return;
        }
        let next = self.owner_name_edit.text.trim().to_owned();
        if !valid_owner_name(&next) {
            self.settings_error =
                Some("Enter a name of 1 to 80 characters without line breaks.".into());
            return;
        }
        self.settings_error = None;
        self.settings_notice = Some("Saving…".into());
        let client = self.client.clone();
        self.owner_save
            .request((), move |_| client.save_owner_name(&next));
    }

    pub(crate) fn save_nickname_edit(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        let next = self.nickname_edit.text.trim().to_owned();
        if !valid_bot_name(&next) {
            self.settings_error = Some("Choose a name of 1 to 32 characters.".into());
            return;
        }
        let patch = PreferencesPatch {
            nickname: Some(next),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    pub(crate) fn save_instructions_edit(&mut self) {
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing host settings requires settings:write access.".into());
            return;
        }
        let next = self.instructions_edit.text.clone();
        if next.chars().count() > 6000 {
            self.settings_error =
                Some("Custom instructions must be at most 6,000 characters.".into());
            return;
        }
        let patch = PreferencesPatch {
            custom_instructions: Some(next),
            ..PreferencesPatch::default()
        };
        self.dispatch_prefs_save(patch);
    }

    fn dispatch_prefs_save(&mut self, patch: PreferencesPatch) {
        if self.prefs_queue.is_empty() { self.prefs_save_error = None; }
        self.settings_error = self.prefs_save_error.clone();
        let synced_appearance = patch.theme.is_some() || patch.motion.is_some();
        self.appearance_toast_until = None;
        self.settings_notice = (!synced_appearance).then(|| "Saving…".into());
        self.settings_load.cancel();
        self.prefs_queue.push_back(patch);
        if self.prefs_queue.len() == 1 { self.start_prefs_save(); }
    }

    fn start_prefs_save(&mut self) {
        let Some(patch) = self.prefs_queue.front().cloned() else { return };
        let client = self.client.clone();
        self.prefs_save.request((), move |_| client.save_preferences(&patch));
    }

    // -----------------------------------------------------------------------
    // Usage actions (with scoped confirmation before credit redemption!)
    // -----------------------------------------------------------------------

    fn can_queue_usage_refresh(&self) -> bool {
        matches!(self.usage_refresh, Some(UsageRefresh::Automatic { manual_queued: false }))
    }

    fn trigger_usage_refresh(&mut self, fresh: bool) {
        if !self.client.scopes().can_manage_limits {
            return;
        }
        if self.usage_action.is_pending() {
            if fresh && self.can_queue_usage_refresh() {
                self.usage_refresh = Some(UsageRefresh::Automatic { manual_queued: true });
                self.usage_notice = Some("Refreshing provider limits…".into());
            }
            return;
        }
        if !fresh && (self.pending_credit_redeem.is_some() ||
            self.usage_last_refresh.is_some_and(|at| {
                at.elapsed() < std::time::Duration::from_secs(5 * 60)
            }))
        {
            return;
        }
        self.usage_refresh = Some(if fresh {
            UsageRefresh::Manual
        } else {
            UsageRefresh::Automatic { manual_queued: false }
        });
        self.usage_last_refresh = Some(std::time::Instant::now());
        self.pending_credit_redeem = None;
        self.usage_error = None;
        if fresh {
            self.usage_notice = Some("Refreshing provider limits…".into());
        }
        let client = self.client.clone();
        self.usage_action.request((), move |_| {
            client.refresh_usage_limits(fresh)?;
            Ok("Limits refreshed.".into())
        });
    }

    pub(crate) fn begin_redeem_credit(
        &mut self,
        account_id: String,
        account_label: String,
        credit_id: String,
    ) {
        if !self.client.scopes().can_manage_limits {
            self.usage_error =
                Some("Managing account limits requires full control access.".into());
            return;
        }
        self.usage_error = None;
        self.pending_credit_redeem = Some(PendingCreditRedeem {
            account_id,
            account_label,
            credit_id,
        });
    }

    pub(crate) fn cancel_redeem_credit(&mut self) {
        self.pending_credit_redeem = None;
    }

    pub(crate) fn confirm_redeem_credit(&mut self) {
        if !self.client.scopes().can_manage_limits {
            self.pending_credit_redeem = None;
            self.usage_error =
                Some("Managing account limits requires full control access.".into());
            return;
        }
        let Some(pending) = self.pending_credit_redeem.take() else {
            return;
        };
        self.usage_error = None;
        self.usage_notice = Some(format!(
            "Using reset credit for {}…",
            pending.account_label
        ));
        let client = self.client.clone();
        self.usage_action.request((), move |_| {
            client.redeem_reset_credit(&pending.account_id, &pending.credit_id)?;
            Ok(format!("Reset credit applied for {}.", pending.account_label))
        });
    }

    pub(crate) fn record_settings_url_open(&mut self, result: Result<String, String>) {
        match result {
            Ok(url) => {
                self.last_opened_url = Some(url.clone());
                self.settings_error = None;
                self.settings_notice = Some(format!("Opened {url} in your browser."));
            }
            Err(err) => {
                self.settings_error = Some(err);
                self.settings_notice = None;
            }
        }
    }

    // -----------------------------------------------------------------------
    // Memory actions
    // -----------------------------------------------------------------------

    // Keep the topic controls available while a different result set loads. A refresh of
    // the same page keeps its cards and badge together until their replacement arrives.
    fn change_memory_page(&mut self, page: usize) {
        self.memory_page = page;
        self.memory_data = None;
        self.memory_editing_id = None;
        self.memory_confirm_forget_id = None;
    }

    pub(crate) fn set_memory_view(&mut self, view: MemoryViewTab) {
        self.memory_view = view;
        self.change_memory_page(0);
        self.request_memory_load();
    }

    /// Selects Settings › Memory filtered to one project, ready to open.
    pub(crate) fn select_project_memory(&mut self, scope: String) {
        self.memory_scope = scope;
        self.change_memory_page(0);
        self.select_settings_tab(SettingsTab::Memory);
    }

    pub(crate) fn set_memory_scope(&mut self, scope: String) {
        self.memory_scope = scope;
        self.change_memory_page(0);
        self.request_memory_load();
    }

    pub(crate) fn apply_memory_search(&mut self) {
        self.memory_query_applied = self.memory_search.text.trim().to_owned();
        self.change_memory_page(0);
        self.request_memory_load();
    }

    pub(crate) fn step_memory_page(&mut self, delta: isize) {
        self.change_memory_page(self.memory_page.saturating_add_signed(delta));
        self.request_memory_load();
    }

    pub(crate) fn begin_memory_edit(&mut self, id: String, value: String) {
        self.memory_editing_id = Some(id);
        self.memory_edit_draft = TextEdit::new(&value);
    }

    pub(crate) fn cancel_memory_edit(&mut self) {
        self.memory_editing_id = None;
    }

    pub(crate) fn save_memory_edit(&mut self, entry: MemoryEntry) {
        if self.mutation.is_pending()
            || entry.status == "note"
            || self.memory_editing_id.as_deref() != Some(entry.stable_id().as_str())
        {
            return;
        }
        let next_val = self.memory_edit_draft.text.trim().to_owned();
        if !next_val.is_empty() && next_val != entry.value.trim() {
            self.run_memory_mutation(entry, "edit", Some(next_val));
        }
    }

    pub(crate) fn run_memory_mutation(
        &mut self,
        entry: MemoryEntry,
        action: &'static str,
        value: Option<String>,
    ) {
        if !self.client.scopes().can_write_settings {
            self.settings_error = Some("Changing memory requires settings:write access.".into());
            return;
        }
        self.memory_confirm_forget_id = None;
        self.settings_error = None;
        self.settings_notice = Some(if action == "edit" { "Saving memory…" } else { "Updating memory…" }.into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.mutate_memory(&entry, action, value.as_deref())?;
            if action == "edit" {
                return Ok(MutationOutcome::MemoryEdited(entry.stable_id()));
            }
            Ok(MutationOutcome::Notice {
                message: "Memory updated.".into(),
                reload: ReloadTarget::Memory,
            })
        });
    }

    // -----------------------------------------------------------------------
    // Projects actions
    // -----------------------------------------------------------------------

    fn submit_group(&mut self) {
        let Some(selected) = &self.group_members else { return };
        let ids: Vec<_> = selected.iter().cloned().collect();
        let name = self.group_name.text.trim().to_owned();
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.group_projects(&name, &ids)?;
            Ok(MutationOutcome::ProjectGroupCreated)
        });
    }

    pub(crate) fn submit_add_project(&mut self) {
        let root = self.project_add_root.text.trim().to_owned();
        let title = self.project_add_title.text.trim().to_owned();
        let title_opt = (!title.is_empty()).then_some(title);
        if root.is_empty() {
            return;
        }
        self.project_add_root = TextEdit::new("");
        self.project_add_title = TextEdit::new("");
        self.project_folders = None;
        self.settings_error = None;
        self.settings_notice = Some("Adding project…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.add_project(&root, title_opt.as_deref())?;
            Ok(MutationOutcome::Notice {
                message: "Project added.".into(),
                reload: ReloadTarget::Projects,
            })
        });
    }

    fn project_profile_is_fresh(&self, id: &str) -> bool {
        self.project_profiles.get(id)
            .is_some_and(|(time, _)| time.elapsed() < std::time::Duration::from_secs(60))
    }

    fn project_identity_conflicts(&self) -> (bool, bool) {
        let Some(profile) = &self.project_profile else { return (false, false); };
        (
            self.profile_title_conflict && self.profile_title.text != profile.title,
            self.profile_icon_conflict && self.profile_icon.text != profile.icon,
        )
    }

    fn resolve_project_identity(&mut self, id: &str, revision: &str, keep_draft: bool) {
        if self.project_detail.as_deref() != Some(id) || self.mutation.is_pending() || !self.scopes().can_manage_limits {
            return;
        }
        let Some(profile) = self.project_profile.as_ref().filter(|p| p.project_id == id && p.revision == revision) else { return; };
        if !keep_draft {
            let (title_conflict, icon_conflict) = self.project_identity_conflicts();
            let no_conflicts = !title_conflict && !icon_conflict;
            if title_conflict || no_conflicts {
                self.profile_title = TextEdit::new(&profile.title);
            }
            if icon_conflict || no_conflicts {
                self.profile_icon = TextEdit::new(&profile.icon);
            }
        }
        self.profile_title_conflict = false;
        self.profile_icon_conflict = false;
    }

    fn apply_project_profile(&mut self, profile: ProjectProfile, operation: Option<&str>) {
        fn reconcile(edit: &mut TextEdit, conflict: &mut bool, previous: Option<&str>, current: &str, saved: bool) {
            if saved || previous.is_none_or(|p| edit.text == p) {
                if edit.text != current { *edit = TextEdit::new(current); }
                *conflict = false;
            } else if edit.text == current {
                *conflict = false;
            } else if previous.is_some_and(|p| p != current) {
                *conflict = true;
            }
        }
        let identity_saved = operation == Some("identity");
        let previous = self.project_profile.as_ref();
        reconcile(&mut self.profile_title, &mut self.profile_title_conflict,
            previous.map(|p| p.title.as_str()), &profile.title, identity_saved);
        reconcile(&mut self.profile_icon, &mut self.profile_icon_conflict,
            previous.map(|p| p.icon.as_str()), &profile.icon, identity_saved);
        if operation == Some("addAction") {
            self.action_name = TextEdit::new("");
            self.action_command = TextEdit::new("");
        }
        self.project_profile = Some(profile);
    }

    fn prepare_project_details(&mut self, id: &str) {
        if self.project_detail.as_deref() == Some(id) {
            return;
        }
        self.close_project_details();
        self.project_detail = Some(id.to_owned());
        if self.project_profile_is_fresh(id) && let Some((_, profile)) = self.project_profiles.get(id) {
            self.apply_project_profile(profile.clone(), None);
        }
    }

    pub(crate) fn open_project_details(&mut self, id: String) {
        if self.mutation.is_pending() { return; }
        self.prepare_project_details(&id);
        if self.scopes().can_manage_limits && !self.project_profile_is_fresh(&id) {
            self.project_preferences(id, None);
        }
    }

    /// The field or dialog on the open project that closing it would throw away, and what to do.
    fn project_details_unfinished(&self) -> Option<(String, &'static str)> {
        if let Some(removal) = &self.project_inspection {
            return Some((format!("project-delete-input-{}", removal.project_id), "Remove this project or cancel first, then search again."));
        }
        let saved = self.project_profile.as_ref();
        let field = if self.profile_title.text != saved.map_or("", |p| p.title.as_str()) {
            "project-profile-title"
        } else if self.profile_icon.text != saved.map_or("", |p| p.icon.as_str()) {
            "project-profile-icon"
        } else if !self.action_name.text.is_empty() {
            "project-action-name"
        } else if !self.action_command.text.is_empty() {
            "project-action-command"
        } else if !self.storage_selection.is_empty() {
            return Some(("storage-remove-selected".into(), "Remove the selected worktrees or clear the selection, then search again."));
        } else {
            return None;
        };
        Some((field.into(), "This project has unsaved changes. Save or clear them, then search again."))
    }

    fn close_project_details(&mut self) {
        self.cancel_project_delete();
        self.project_detail = None;
        self.project_profile = None;
        self.project_detail_revalidate = false;
        self.profile_title = TextEdit::new("");
        self.profile_icon = TextEdit::new("");
        self.profile_title_conflict = false;
        self.profile_icon_conflict = false;
        self.action_name = TextEdit::new("");
        self.action_command = TextEdit::new("");
        self.storage_report = None;
        self.storage_selection.clear();
        self.settings_error = None;
        self.settings_notice = None;
    }

    fn project_preferences(&mut self, id: String, mut change: Option<serde_json::Value>) {
        if self.project_detail.as_ref() != Some(&id) || self.mutation.is_pending() { return; }
        if let Some(value) = change.as_mut() {
            if !self.scopes().can_manage_limits { return; }
            let Some(profile) = &self.project_profile else { return; };
            if profile.project_id != id { return; }
            let (title_conflict, icon_conflict) = self.project_identity_conflicts();
            if value["kind"].as_str() == Some("identity") && (title_conflict || icon_conflict) { return; }
            value["revision"] = profile.revision.clone().into();
        }
        let client = self.client.clone();
        let operation = change.as_ref().and_then(|v| v["kind"].as_str()).map(str::to_owned);
        self.mutation.request((), move |_| {
            let profile = client.project_profile(&id, change.clone())?;
            if profile.project_id != id { return Err("The host returned preferences for a different project.".into()); }
            Ok(MutationOutcome::ProjectProfile(profile, operation.clone()))
        });
    }

    pub(crate) fn request_project_removal(&mut self, id: String) {
        self.select_settings_tab(SettingsTab::Projects);
        self.prepare_project_details(&id);
        self.cancel_project_delete();
        self.inspect_project_for_delete(id);
    }

    pub(crate) fn observe_project_removal(&self, id: &str) -> Result<Option<serde_json::Value>, String> {
        if self.active() != Some(DesktopSurface::Settings) || self.settings_tab != SettingsTab::Projects {
            return Err("The user left Projects before the dialog opened.".into());
        }
        if self.project_inspection.as_ref().is_some_and(|p| p.project_id == id) {
            return Ok(Some(serde_json::json!({"status":"accepted","surfaceId":"project-removal-confirmation"})));
        }
        if self.project_pending_inspection.as_deref() == Some(id) { return Ok(None); }
        Err(self.settings_error.clone().unwrap_or_else(|| "The confirmation was dismissed.".into()))
    }

    pub(crate) fn inspect_project_for_delete(&mut self, project_id: String) {
        if self.active != Some(DesktopSurface::Settings) || self.settings_tab != SettingsTab::Projects
            || self.project_detail.as_ref() != Some(&project_id) || !self.scopes().can_manage_limits
            || self.mutation.is_pending()
        {
            return;
        }
        self.settings_error = None;
        self.settings_notice = None;
        self.project_pending_inspection = Some(project_id.clone());
        let client = self.client.clone();
        self.mutation.request((), move |_| client.inspect_project(&project_id).map(MutationOutcome::ProjectInspection));
    }

    pub(crate) fn cancel_project_delete(&mut self) {
        self.project_inspection = None;
        self.project_pending_inspection = None;
        self.project_delete_confirm = TextEdit::new("");
        self.project_name_copied = false;
    }

    pub(crate) fn confirm_delete_project(&mut self, project_id: String) {
        let Some(inspection) = &self.project_inspection else { return; };
        if self.active != Some(DesktopSurface::Settings) || self.settings_tab != SettingsTab::Projects
            || self.project_detail.as_ref() != Some(&project_id) || !self.scopes().can_manage_limits
            || self.mutation.is_pending() || inspection.project_id != project_id || inspection.active_work > 0
            || self.project_delete_confirm.text != inspection.title
        {
            return;
        }
        let typed = self.project_delete_confirm.text.clone();
        self.cancel_project_delete();
        self.settings_error = None;
        self.settings_notice = Some("Removing project…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.delete_project(&project_id, &typed)?;
            Ok(MutationOutcome::ProjectRemoved(project_id.clone()))
        });
    }

    pub(crate) fn browse_project_folder(&mut self, path: String) {
        let client = self.client.clone();
        self.mutation.request((), move |_| client.browse_project_folder(&path).map(MutationOutcome::ProjectFolders));
    }

    pub(crate) fn review_project_storage(&mut self, project: String, preview: bool) {
        let paths = self.storage_selection.iter().cloned().collect::<Vec<_>>();
        if !preview && paths.is_empty() { return; }
        let client = self.client.clone();
        self.mutation.request((), move |_| client.review_project_storage(&project, preview, &paths)
            .map(|report| MutationOutcome::ProjectStorage(report, preview)));
    }

    pub(crate) fn connect_project_import(&mut self) {
        let endpoint = self.project_import_endpoint.text.trim().to_owned();
        self.settings_error = None;
        self.settings_notice = Some("Connecting T3 Code source…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let url = client.connect_project_import(&endpoint)?;
            Ok(MutationOutcome::ProjectImportAuth(url))
        });
    }

    pub(crate) fn run_project_import(&mut self) {
        self.settings_error = None;
        self.settings_notice = Some("Importing project folders…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.import_projects()?;
            Ok(MutationOutcome::Notice {
                message: "Project import finished.".into(),
                reload: ReloadTarget::Projects,
            })
        });
    }

    pub(crate) fn disconnect_project_import(&mut self) {
        self.project_import_auth_url = None;
        self.settings_error = None;
        self.settings_notice = Some("Disconnecting T3 Code source…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.disconnect_project_import()?;
            Ok(MutationOutcome::Notice {
                message: "Disconnected T3 Code project source.".into(),
                reload: ReloadTarget::Projects,
            })
        });
    }

    // -----------------------------------------------------------------------
    // Personas actions
    // -----------------------------------------------------------------------

    pub(crate) fn reset_persona_form(&mut self) {
        self.persona_edit_previous_id = None;
        self.persona_form_open = false;
        self.persona_name = TextEdit::new("");
        self.persona_id = TextEdit::new("");
        self.persona_description = TextEdit::new("");
        self.persona_instructions = TextEdit::new("");
    }

    pub(crate) fn load_persona_for_edit(&mut self, persona: PersonaEntry) {
        self.persona_edit_previous_id = Some(persona.id.clone());
        self.persona_form_open = true;
        self.persona_name = TextEdit::new(&persona.name);
        self.persona_id = TextEdit::new(&persona.id);
        self.persona_description = TextEdit::new(&persona.description);
        self.persona_instructions = TextEdit::new(&persona.instructions);
    }

    pub(crate) fn submit_persona_form(&mut self) {
        let prev = self.persona_edit_previous_id.clone();
        let id = self.persona_id.text.trim().to_owned();
        let name = self.persona_name.text.trim().to_owned();
        let desc = self.persona_description.text.trim().to_owned();
        let instr = self.persona_instructions.text.clone();
        self.settings_error = None;
        self.settings_notice = Some("Saving persona…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.save_persona(prev.as_deref(), &id, &name, &desc, &instr)?;
            Ok(MutationOutcome::PersonaSaved { id: id.clone(), previous_id: prev.clone() })
        });
    }

    pub(crate) fn confirm_delete_persona(&mut self, id: String) {
        self.persona_confirm_delete_id = None;
        self.settings_error = None;
        self.settings_notice = Some("Deleting persona…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.delete_persona(&id)?;
            Ok(MutationOutcome::Notice {
                message: "Persona deleted.".into(),
                reload: ReloadTarget::Personas,
            })
        });
    }

    // -----------------------------------------------------------------------
    // Routines actions
    // -----------------------------------------------------------------------

    pub(crate) fn begin_routine_edit(&mut self, routine: RoutineEntry) {
        self.routine_editing_id = Some(routine.id);
        self.routine_edit_title = TextEdit::new(&routine.title);
        self.routine_edit_prompt = TextEdit::new(&routine.prompt);
    }

    pub(crate) fn save_routine_edit(&mut self, id: String) {
        let title = self.routine_edit_title.text.trim().to_owned();
        let prompt = self.routine_edit_prompt.text.trim().to_owned();
        self.settings_error = None;
        self.settings_notice = Some("Updating routine…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.update_routine(&id, &title, &prompt)?;
            Ok(MutationOutcome::RoutineSaved(id.clone()))
        });
    }

    pub(crate) fn run_routine_action(&mut self, id: String, action: &'static str) {
        self.routine_confirm_delete_id = None;
        self.settings_error = None;
        self.settings_notice = Some("Updating routine…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.routine_action(&id, action)?;
            Ok(MutationOutcome::Notice {
                message: format!("Routine {action} completed."),
                reload: ReloadTarget::Routines,
            })
        });
    }

    // -----------------------------------------------------------------------
    // Providers & Apps actions
    // -----------------------------------------------------------------------

    pub(crate) fn setup_antigravity(&mut self, id: String, install: bool) {
        self.settings_error = None;
        self.settings_notice = Some(if install {
            "Downloading and verifying Antigravity…"
        } else {
            "Complete sign-in in the host browser…"
        }.into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.setup_antigravity(&id, install)?;
            let notice = if install { "Antigravity installed." } else { "Signed in to Antigravity." };
            Ok(MutationOutcome::Providers(view, notice.into()))
        });
    }

    pub(crate) fn trigger_check_providers(&mut self) {
        self.settings_error = None;
        self.settings_notice = Some("Checking providers…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.check_providers()?;
            Ok(MutationOutcome::Providers(view, "Provider status updated.".into()))
        });
    }

    pub(crate) fn toggle_provider_update_checks(&mut self, enabled: bool) {
        self.settings_error = None;
        self.settings_notice = Some("Saving provider check preference…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.set_provider_update_checks(enabled)?;
            Ok(MutationOutcome::Providers(view, "Saved.".into()))
        });
    }

    pub(crate) fn set_provider_enabled(&mut self, instance_id: String, enabled: bool) {
        self.settings_error = None;
        self.settings_notice = Some("Updating provider…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.set_provider_enabled(&instance_id, enabled)?;
            Ok(MutationOutcome::Providers(view, "Provider updated.".into()))
        });
    }

    fn provider_update_offer_matches(&self, instance_id: &str, version: &str) -> bool {
        !self.providers_load.is_pending()
            && !self.settings_read_errors.contains_key(&SettingsTab::Providers)
            && self.providers_data.as_ref().is_some_and(|view| {
                view.available && view.providers.iter().any(|provider| {
                    provider.instance_id == instance_id
                        && provider.can_trigger_update()
                        && provider.update_target_version() == Some(version)
                })
            })
    }

    pub(crate) fn review_provider_update(&mut self, instance_id: String, version: String) {
        if !self.scopes().can_t3_connect || self.mutation.is_pending() {
            return;
        }
        if !self.provider_update_offer_matches(&instance_id, &version) {
            self.settings_error = Some("The provider update offer changed. Refresh and review it again.".into());
            self.settings_notice = None;
            return;
        }
        self.provider_update_review = Some(ProviderUpdateReview { instance_id, version });
    }

    pub(crate) fn confirm_update_provider(&mut self, instance_id: String, version: String) {
        if !self.scopes().can_t3_connect || self.mutation.is_pending()
            || self.provider_update_review.as_ref().is_none_or(|review| {
                review.instance_id != instance_id || review.version != version
            })
        {
            return;
        }
        self.provider_update_review = None;
        if !self.provider_update_offer_matches(&instance_id, &version) {
            self.settings_error = Some("The provider update offer changed. Refresh and review it again.".into());
            self.settings_notice = None;
            return;
        }
        self.settings_error = None;
        self.settings_notice = Some(format!("Starting update to {version}…"));
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.update_provider(&instance_id, &version)?;
            let pending = view.providers.iter().any(|p| p.instance_id == instance_id && p.update_active());
            let message = if pending { "Provider update queued." } else { "Provider status refreshed." };
            Ok(MutationOutcome::Providers(view, message.into()))
        });
    }

    pub(crate) fn confirm_remove_provider(&mut self, instance_id: String) {
        self.provider_confirm_remove_id = None;
        if !self.client.scopes().can_host_control {
            self.settings_error = Some("Removing providers requires direct host control.".into());
            return;
        }
        self.settings_error = None;
        self.settings_notice = Some("Removing provider…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.remove_provider(&instance_id)?;
            Ok(MutationOutcome::Providers(view, "Provider removed.".into()))
        });
    }

    pub(crate) fn toggle_provider_edit(&mut self, row: ProviderRow) {
        if self.provider_editing_id.as_deref() == Some(row.instance_id.as_str()) {
            self.provider_editing_id = None;
            return;
        }
        let initial_name = if row.name == row.instance_id {
            String::new()
        } else {
            row.name.clone()
        };
        let cfg = row.config.unwrap_or_default();
        self.provider_editing_id = Some(row.instance_id);
        self.provider_edit_name = TextEdit::new(&initial_name);
        self.provider_edit_binary = TextEdit::new(&cfg.binary_path);
        self.provider_edit_home = TextEdit::new(&cfg.home_path);
        self.provider_edit_args = TextEdit::new(&cfg.launch_args);
        self.settings_error = None;
    }

    pub(crate) fn save_provider_edit(&mut self, row: ProviderRow) {
        let scopes = self.client.scopes();
        if !scopes.can_write_settings {
            self.settings_error =
                Some("Changing provider settings requires settings:write access.".into());
            return;
        }
        let initial_name = if row.name == row.instance_id {
            ""
        } else {
            row.name.as_str()
        };
        let cfg = row.config.as_ref();
        let initial_binary = cfg.map(|c| c.binary_path.as_str()).unwrap_or("");
        let initial_home = cfg.map(|c| c.home_path.as_str()).unwrap_or("");
        let initial_args = cfg.map(|c| c.launch_args.as_str()).unwrap_or("");

        let next_name = (self.provider_edit_name.text != initial_name)
            .then(|| self.provider_edit_name.text.clone());
        let next_binary = (self.provider_edit_binary.text != initial_binary)
            .then(|| self.provider_edit_binary.text.clone());
        let next_home = (self.provider_edit_home.text != initial_home)
            .then(|| self.provider_edit_home.text.clone());
        let next_args = (self.provider_edit_args.text != initial_args)
            .then(|| self.provider_edit_args.text.clone());

        if next_name.is_none()
            && next_binary.is_none()
            && next_home.is_none()
            && next_args.is_none()
        {
            return;
        }
        if (next_binary.is_some() || next_home.is_some() || next_args.is_some())
            && !scopes.can_host_control
        {
            self.settings_error =
                Some("Provider paths change only from Tot on the host computer.".into());
            return;
        }

        let instance_id = row.instance_id;
        self.settings_error = None;
        self.settings_notice = Some("Saving provider settings…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.configure_provider(
                &instance_id,
                next_name.as_deref(),
                next_binary.as_deref(),
                next_home.as_deref(),
                next_args.as_deref(),
            )?;
            Ok(MutationOutcome::Providers(view, "Provider settings saved.".into()))
        });
    }

    fn apply_provider_change(&mut self, view: ProvidersSnapshot, message: String) {
        self.providers_load.cancel();
        if !view.drivers.contains(&self.provider_add_driver) {
            self.provider_add_driver = view.drivers.first().cloned().unwrap_or_default();
        }
        self.providers_data = Some(view);
        self.provider_update_review = None;
        self.reconcile_apps_provider();
        self.provider_editing_id = None;
        self.settings_notice = Some(message);
        self.settings_error = None;
        self.request_lead_model_load();
    }

    fn clear_provider_add(&mut self) {
        self.provider_add_instance_id = TextEdit::new("");
        self.provider_add_display_name = TextEdit::new("");
        self.provider_add_open = false;
    }

    pub(crate) fn toggle_provider_add(&mut self) {
        if self.mutation.is_pending() {
            return;
        }
        if self.provider_add_open {
            self.clear_provider_add();
            return;
        }
        self.provider_add_open = true;
        if let Some(data) = &self.providers_data
            && !data.drivers.contains(&self.provider_add_driver)
        {
            self.provider_add_driver = data.drivers.first().cloned().unwrap_or_default();
        }
    }

    fn provider_add_id(&self) -> Result<String, &'static str> {
        let data = self.providers_data.as_ref().filter(|p| p.available)
            .ok_or("Refresh providers to see available types.")?;
        let driver = &self.provider_add_driver;
        if !data.drivers.contains(driver) {
            return Err("Choose an available provider type.");
        }
        let name = self.provider_add_display_name.text.trim();
        if name.contains(['\0', '\r', '\n']) || name.encode_utf16().count() > 80 {
            return Err("Use a single line of up to 80 characters for the name.");
        }
        let taken = |id: &str| data.providers.iter().any(|row| row.instance_id == id);
        let mut id = self.provider_add_instance_id.text.trim().to_owned();
        if id.is_empty() {
            let slug = name.split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|part| !part.is_empty()).collect::<Vec<_>>().join("_").to_ascii_lowercase();
            let base = format!("{driver}_{}", if slug.is_empty() { "work" } else { &slug });
            if !base.is_ascii() {
                return Err("Enter an instance ID using English letters, numbers, - or _.");
            }
            id = base[..base.len().min(64)].to_owned();
            let mut n = 2;
            while taken(&id) {
                let suffix = format!("_{n}");
                id = format!("{}{suffix}", &base[..base.len().min(64 - suffix.len())]);
                n += 1;
            }
        } else if taken(&id) {
            return Err("This ID is already in use. Choose another or leave it blank.");
        }
        if id.len() > 64 || !id.starts_with(|c: char| c.is_ascii_alphabetic())
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("Start the ID with a letter. Use up to 64 letters, numbers, - or _.");
        }
        Ok(id)
    }

    pub(crate) fn select_provider_add_driver(&mut self, driver: String) {
        self.provider_add_driver = driver;
    }

    pub(crate) fn submit_create_provider(&mut self) {
        if !self.provider_add_open || self.mutation.is_pending() {
            return;
        }
        let scopes = self.client.scopes();
        if !scopes.can_host_control || !scopes.can_write_settings {
            self.settings_error = Some("Adding providers requires direct host control.".into());
            return;
        }
        let instance_id = match self.provider_add_id() {
            Ok(id) => id,
            Err(message) => {
                self.settings_error = Some(message.into());
                return;
            }
        };
        let driver = self.provider_add_driver.clone();
        let display_name = self.provider_add_display_name.text.trim().to_owned();
        let display_opt = (!display_name.is_empty()).then_some(display_name);
        self.settings_error = None;
        self.settings_notice = Some("Adding provider…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.create_provider(&driver, &instance_id, display_opt.as_deref())?;
            Ok(MutationOutcome::ProviderCreated(view, instance_id))
        });
    }

    /// What the lead model reads as wherever it is shown: Settings › Providers and the main
    /// conversation's composer. `None` until the host's state has been read.
    pub(crate) fn lead_model_label(&self) -> Option<String> {
        if let Some((_, label)) = &self.pending_model { return Some(label.clone()); }
        let lm = self.lead_model_data.as_ref()?;
        let ready = lm.ready_providers();
        Some(if lm.is_coordinator_managed() {
            if lm.coordinator_backend.as_deref() == Some("paused") {
                "Coordinator paused".to_owned()
            } else {
                lm.coordinator_selection_label
                    .clone()
                    .unwrap_or_else(|| "Coordinator choice required".into())
            }
        } else if let Some(sel) = &lm.selection {
            let matched = ready
                .iter()
                .find(|p| p.provider_instance_id == sel.provider_id)
                .and_then(|p| p.models.iter().find(|m| m.id == sel.model_id));
            if let Some(m) = matched {
                m.display_label().to_owned()
            } else {
                let title = if sel.model_title.is_empty() { &sel.model_id } else { &sel.model_title };
                format!("{title} (unavailable)")
            }
        } else if !ready.is_empty() {
            "Choose a model".to_owned()
        } else {
            "No ready models in Tot".to_owned()
        })
    }

    /// Why the lead model can't be changed from here right now, if it can't: the coordinator
    /// owns it, work is still running, or this connection lacks settings:write.
    pub(crate) fn lead_model_lock(&self) -> Option<&'static str> {
        let lm = self.lead_model_data.as_ref()?;
        if lm.is_coordinator_managed() {
            Some("Managed by the Tot coordinator in Host & devices.")
        } else if lm.active_work {
            Some("Locked while work is running. Finish or reconcile the current work first.")
        } else if !self.client.scopes().can_write_settings {
            Some("Changing the lead model requires settings:write access.")
        } else {
            None
        }
    }

    /// Show cached choices immediately and refresh the host state in the background.
    pub(crate) fn toggle_composer_model_picker(&mut self) {
        if self.composer_model_open {
            self.close_composer_model_picker();
            return;
        }
        self.composer_model_error = None;
        self.composer_model_open = true;
        if self.composer_provider_filter.is_none() && let Some(lm) = &self.lead_model_data {
            let ready = lm.ready_providers();
            let starred = ready.iter().any(|p| p.models.iter().any(|m| lm.favorite(&p.provider_instance_id, &m.id)));
            self.composer_provider_filter = if starred { Some(String::new()) }
                else { lm.selection.as_ref().map(|sel| sel.provider_id.clone()) };
        }
        self.composer_model_options_pane = false;
        self.composer_model_search = TextEdit::new("");
        self.refresh_model_picker();
    }

    fn refresh_model_picker(&mut self) {
        if self.lead_model_load.is_pending() { return; }
        let refresh_catalog = self.client.scopes().can_write_settings
            && self.lead_model_data.as_ref().is_some_and(|lm| lm.is_tot_t3() && (
                lm.ready_providers().is_empty() || (lm.selection.is_some() && lm.current_model().is_none())
            ));
        let client = self.client.clone();
        self.lead_model_load.request((), move |_| {
            if refresh_catalog {
                let _ = client.refresh_chat_catalog();
            }
            client.fetch_lead_model_state()
        });
    }

    /// Chooses a lead model from the composer, through the same checks and request as Settings.
    pub(crate) fn choose_composer_model(&mut self, provider_id: String, model_id: String, label: String) {
        self.composer_model_error = None;
        if self.mutation.is_pending() || self.composer_model_switching { return; }
        self.choose_lead_model(provider_id, model_id, label);
        if let Some(error) = &self.settings_error {
            self.composer_model_error = Some(error.clone());
        }
    }

    pub(crate) fn choose_composer_option(&mut self, id: &str, value: serde_json::Value) {
        if self.mutation.is_pending() { return; }
        if let Some(reason) = self.lead_model_lock() {
            self.composer_model_error = Some(reason.to_owned());
            return;
        }
        self.write_lead_option(id, value);
    }

    /// Settings › Providers: the reasoning Tot's next main conversation turn uses, written as
    /// the selected model's own advertised option value through the composer's path.
    pub(crate) fn choose_lead_reasoning(&mut self, value: serde_json::Value) {
        if self.mutation.is_pending() || self.composer_model_switching { return; }
        if let Some(reason) = self.lead_model_lock() {
            self.settings_error = Some(reason.to_owned());
            return;
        }
        let Some(id) = self.lead_model_data.as_ref()
            .and_then(|lm| lm.current_reasoning())
            .filter(|(setting, current)| setting.accepts(&value) && current.as_ref() != Some(&value))
            .map(|(setting, _)| setting.id.clone()) else { return };
        self.settings_error = None;
        self.write_lead_option(&id, value);
    }

    fn write_lead_option(&mut self, id: &str, value: serde_json::Value) {
        let Some(snapshot) = &self.lead_model_data else { return };
        let Some((selection, model)) = snapshot.current_model() else { return };
        let Some(setting) = model.options.iter().find(|o| o.id == id && o.accepts(&value)) else { return };
        let mut options: serde_json::Map<_, _> = model.options.iter().filter_map(|o| {
            Some((o.id.clone(), o.value(&selection.options)?))
        }).collect();
        options.insert(id.to_owned(), value);
        let selection = selection.clone();
        let use_tot_t3 = snapshot.is_tot_t3();
        let label = setting.label.clone();
        self.composer_model_switching = true;
        self.composer_model_error = None;
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let updated = client.write_lead_selection(&selection.provider_id, &selection.model_id, use_tot_t3,
                Some(options), selection.runtime_mode.as_deref())?;
            Ok(MutationOutcome::LeadModelSelected(format!("{label} updated."), updated))
        });
    }

    pub(crate) fn favorite_model(&mut self, provider_id: String, model_id: String) {
        if !self.scopes().can_write_settings { return; }
        let Some(lm) = &mut self.lead_model_data else { return };
        let selected = FavoriteModel { provider_id, model_id };
        if lm.favorite_models.contains(&selected) {
            lm.favorite_models.retain(|model| model != &selected);
        } else {
            lm.favorite_models.push(selected);
        }
        if self.saving_favorites.is_none() {
            let favorites = lm.favorite_models.clone();
            self.save_favorites(favorites);
        }
    }

    fn save_favorites(&mut self, favorites: Vec<FavoriteModel>) {
        self.saving_favorites = Some(favorites.clone());
        let client = self.client.clone();
        self.favorite_save.request((), move |_| {
            let _: serde_json::Value = client.post_json("/api/preferences", &serde_json::json!({"favoriteModels": favorites}))?;
            Ok(())
        });
    }

    pub(crate) fn reconcile_model_activity(&mut self) {
        if !self.scopes().can_operate || self.mutation.is_pending() { return; }
        let client = self.client.clone();
        self.composer_model_switching = true;
        self.mutation.request((), move |_| {
            let _: serde_json::Value = client.post_json("/api/reconcile", &serde_json::json!({}))?;
            Ok(MutationOutcome::ModelPreferencesUpdated)
        });
    }

    pub(crate) fn close_composer_model_picker(&mut self) {
        self.composer_model_open = false;
        self.lead_model_picker_open = false;
        self.worker_model_picker_open = false;
        self.composer_model_search = TextEdit::new("");
    }

    pub(crate) fn model_picker_anchor(&self) -> &'static str {
        if self.worker_model_picker_open { "worker-model-picker-toggle" }
        else if self.lead_model_picker_open { "lead-model-picker-toggle" }
        else { "message" }
    }

    pub(crate) fn worker_model_locked(&self) -> bool {
        self.mutation.is_pending() || !self.client.scopes().can_write_settings
    }

    pub(crate) fn toggle_worker_model_picker(&mut self) {
        if self.worker_model_picker_open || self.worker_model_locked() {
            self.close_composer_model_picker();
            return;
        }
        self.close_composer_model_picker();
        self.toggle_composer_model_picker();
        self.worker_model_picker_open = true;
    }

    pub(crate) fn save_worker_model(&mut self, model: Option<crate::host::ProjectModel>) {
        if self.worker_model_locked() || !self.worker_model_picker_open { return; }
        self.composer_model_error = None;
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let reply: serde_json::Value = client.post_json("/api/preferences", &serde_json::json!({"workerModel": model}))?;
            let saved = reply.get("workerModel").ok_or("Update the Tot host to save a worker model.")?;
            Ok(MutationOutcome::WorkerModelSelected(serde_json::from_value(saved.clone()).map_err(|e| e.to_string())?))
        });
    }

    pub(crate) fn save_worker_option(&mut self, key: &str, value: serde_json::Value) {
        if let Some(mut model) = self.lead_model_data.as_ref().and_then(|lm| lm.worker_model.clone()) {
            model.options.insert(key.to_owned(), value);
            self.save_worker_model(Some(model));
        }
    }

    pub(crate) fn toggle_lead_model_picker(&mut self) {
        if self.lead_model_picker_open || self.lead_model_lock().is_some() {
            self.close_composer_model_picker();
            return;
        }
        self.toggle_composer_model_picker();
        self.lead_model_picker_open = self.composer_model_open;
    }

    pub(crate) fn choose_lead_model(&mut self, provider_id: String, model_id: String, label: String) {
        if self.mutation.is_pending() || self.composer_model_switching { return; }
        self.settings_error = None;
        if !self.client.scopes().can_write_settings {
            self.settings_error =
                Some("Changing the lead model requires settings:write access.".into());
            return;
        }
        let Some(lm) = &self.lead_model_data else {
            return;
        };
        if lm.active_work {
            self.settings_error =
                Some("Finish or reconcile the current work before changing the lead model.".into());
            return;
        }
        if lm.is_coordinator_managed() {
            self.settings_error =
                Some("Coordinator model selection is managed in Host & devices.".into());
            return;
        }
        if lm
            .selection
            .as_ref()
            .is_some_and(|s| s.provider_id == provider_id && s.model_id == model_id)
        {
            return;
        }
        let use_tot_t3 = lm.is_tot_t3();
        // Keep the configured reasoning across a switch when the new model offers that exact
        // value; otherwise the host applies the new model's own default.
        let options = lm.selection.as_ref().and_then(|from| {
            let target = lm.providers.iter().find(|p| p.provider_instance_id == provider_id)?
                .models.iter().find(|m| m.id == model_id)?;
            let previous = lm.current_model().map(|(_, m)| m);
            target.options_carrying_reasoning(from, previous)
        });
        self.settings_error = None;
        self.pending_model = Some((provider_id.clone(), label.clone()));
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let selection = client.write_lead_selection(&provider_id, &model_id, use_tot_t3, options, None)?;
            Ok(MutationOutcome::LeadModelSelected(format!("Lead model set to {label}."), selection))
        });
    }

    pub(crate) fn open_apps_for_provider(&mut self, instance_id: String) {
        self.set_apps_provider(instance_id);
        self.apps_subtab = AppsSubTab::ProviderApps;
        self.select_settings_tab(SettingsTab::Apps);
    }

    pub(crate) fn set_apps_subtab(&mut self, subtab: AppsSubTab) {
        self.show_apps_subtab(subtab);
        self.request_apps_load();
    }

    /// Switches the panel only. Opening the page loads it.
    fn show_apps_subtab(&mut self, subtab: AppsSubTab) {
        self.apps_subtab = subtab;
        self.set_settings_read_error(SettingsTab::Apps, None);
    }

    pub(crate) fn select_apps_provider(&mut self, instance_id: String) {
        if self.mutation.is_pending() {
            return;
        }
        self.set_apps_provider(instance_id);
        self.request_plugins_load();
    }

    fn set_apps_provider(&mut self, instance_id: String) {
        if self.apps_provider_id.as_deref() != Some(instance_id.as_str()) {
            self.plugins_load.cancel();
            self.plugins_data = None;
        }
        self.apps_provider_id = Some(instance_id);
        self.set_settings_read_error(SettingsTab::Apps, None);
    }

    pub(crate) fn run_plugin_action(
        &mut self,
        instance_id: String,
        kind: String,
        action: String,
        id: String,
        profile_key: String,
    ) {
        self.settings_error = None;
        self.settings_notice = Some(format!("Running {action}…"));
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.run_provider_plugin_action(&instance_id, &kind, &action, &id, &profile_key)?;
            Ok(MutationOutcome::Notice {
                message: format!("App {action} completed."),
                reload: ReloadTarget::Apps,
            })
        });
    }

    pub(crate) fn submit_create_app_connection(&mut self) {
        let name = self.app_conn_name.text.trim().to_owned();
        let url = self.app_conn_url.text.trim().to_owned();
        let local = self.app_conn_local && self.client.is_loopback();
        self.settings_error = None;
        self.settings_notice = Some("Adding MCP server…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.create_app_connection(&name, &url, local)?;
            Ok(MutationOutcome::AppConnectionAdded)
        });
    }

    pub(crate) fn connect_app_connection(&mut self, id: String) {
        self.settings_error = None;
        self.settings_notice = Some("Connecting service…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let (id, url) = client.connect_app_connection(&id)?;
            Ok(MutationOutcome::AppConnectionAuth { id, url })
        });
    }

    pub(crate) fn disable_app_connection(&mut self, id: String) {
        self.app_conn_signin_url = None;
        self.settings_error = None;
        self.settings_notice = Some("Turning off server…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.disable_app_connection(&id)?;
            Ok(MutationOutcome::Notice {
                message: "Server turned off in Tot. Session grants cleared.".into(),
                reload: ReloadTarget::Apps,
            })
        });
    }

    pub(crate) fn confirm_disconnect_app_connection(&mut self, id: String) {
        self.app_conn_confirm_remove_id = None;
        self.app_conn_signin_url = None;
        self.settings_error = None;
        self.settings_notice = Some("Removing connection…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.disconnect_app_connection(&id)?;
            Ok(MutationOutcome::Notice {
                message: "Connection removed.".into(),
                reload: ReloadTarget::Apps,
            })
        });
    }

    pub(crate) fn toggle_app_connection_grant(
        &mut self,
        id: String,
        session: AppSession,
        allowed: bool,
    ) {
        self.settings_error = None;
        self.settings_notice = Some("Updating session access…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.grant_app_connection(&id, &session, allowed)?;
            Ok(MutationOutcome::Notice {
                message: "Session grant updated.".into(),
                reload: ReloadTarget::Apps,
            })
        });
    }

    // -----------------------------------------------------------------------
    // Host & devices + Updates actions
    // -----------------------------------------------------------------------

    pub(crate) fn is_waiting_for_pairing(&self) -> bool {
        self.active == Some(DesktopSurface::Settings)
            && self.settings_tab == SettingsTab::HostDevices
            && self.pairing_panel_open
            && self.active_pairing.as_ref().is_some_and(|code|
                code.payload.invitation_id.is_some() && !code.is_expired(self.pairing_now_ms()))
    }

    fn apply_pairing_receipt(&mut self, machines: &MachinesSnapshot) -> bool {
        let Some(invitation) = self.active_pairing.as_ref().and_then(|code| code.payload.invitation_id.as_ref())
        else { return false; };
        let Some(device) = machines.devices.iter().find(|device|
            device.revoked_at.is_none() && device.invitation_id.as_ref() == Some(invitation))
        else { return false; };
        let label = if device.label.is_empty() { &device.device_label } else { &device.label };
        self.paired_device_label = Some(if label.is_empty() { "Device".into() } else { label.clone() });
        self.active_pairing = None;
        self.pairing_copied = false;
        self.pairing_panel_open = false;
        self.settings_notice = None;
        self.settings_error = None;
        true
    }

    pub(crate) fn pairing_now_ms(&self) -> u64 {
        self.pairing_now_ms_override.unwrap_or_else(current_epoch_ms)
    }

    pub(crate) fn toggle_pairing_panel(&mut self) {
        if !self.client.scopes().can_manage_limits {
            self.settings_error =
                Some("Pair and manage devices from a Tot client with full control access.".into());
            return;
        }
        self.pairing_panel_open = !self.pairing_panel_open;
        self.paired_device_label = None;
        if !self.pairing_panel_open {
            self.active_pairing = None;
            self.pairing_copied = false;
        }
    }

    pub(crate) fn set_pairing_access(&mut self, access: PairingAccessLevel) {
        self.pairing_access = access;
    }

    pub(crate) fn create_or_replace_pairing_code(&mut self) {
        if !self.client.scopes().can_manage_limits {
            self.settings_error =
                Some("Pair and manage devices from a Tot client with full control access.".into());
            return;
        }
        let host_endpoint = self
            .host_devices_data
            .as_ref()
            .and_then(|d| d.machines.as_ref())
            .and_then(|m| m.host.as_ref())
            .map(|h| h.endpoint.as_str())
            .unwrap_or("");
        if !host_endpoint.starts_with("https:") {
            self.settings_error = Some(
                "Turn on Tailscale HTTPS first before creating a pairing code.".into(),
            );
            return;
        }
        let label = self.pairing_label.text.trim().to_owned();
        if label.is_empty() || label.chars().count() > 64 {
            self.settings_error = Some("Enter a device name of 1 to 64 characters.".into());
            return;
        }
        let origin = if self.pairing_client_origin.text.trim().is_empty() {
            host_endpoint.to_owned()
        } else {
            self.pairing_client_origin.text.trim().to_owned()
        };
        let now_ms = self.pairing_now_ms();
        let prev_code = self
            .active_pairing
            .as_ref()
            .filter(|active| !active.is_expired(now_ms))
            .map(|active| active.payload.code.clone());
        let access = self.pairing_access;

        self.settings_error = None;
        self.settings_notice = Some("Creating pairing code…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let payload =
                client.create_device_pairing(&origin, &label, access, prev_code.as_deref())?;
            let link = build_pairing_link(&payload)?;
            let qr_pixels = qr::encode_qr(&link).ok().map(|m| m.to_pixels(4));
            Ok(MutationOutcome::PairingCreated(ActivePairingCode {
                payload,
                link,
                qr_pixels,
            }))
        });
    }

    pub(crate) fn cancel_active_pairing(&mut self) {
        let Some(active) = self.active_pairing.take() else {
            return;
        };
        self.pairing_copied = false;
        let now_ms = self.pairing_now_ms();
        if active.is_expired(now_ms) {
            self.settings_notice = Some("Cleared expired pairing code.".into());
            return;
        }
        if !self.client.scopes().can_manage_limits {
            return;
        }
        self.settings_error = None;
        self.settings_notice = Some("Cancelling pairing code…".into());
        let client = self.client.clone();
        let code = active.payload.code;
        self.mutation.request((), move |_| {
            client.cancel_invitation(&code)?;
            Ok(MutationOutcome::PairingCancelled)
        });
    }

    pub(crate) fn mark_pairing_copied(&mut self) {
        self.pairing_copied = true;
        self.settings_error = None;
        self.settings_notice = Some("Pairing link copied to clipboard.".into());
    }

    pub(crate) fn effective_network_mode(&self) -> NetworkMode {
        if let Some(draft) = self.network_mode_draft {
            return draft;
        }
        let host = self
            .host_devices_data
            .as_ref()
            .and_then(|d| d.machines.as_ref())
            .and_then(|m| m.host.as_ref());
        NetworkMode::from_wire(host.and_then(|h| h.network.as_ref()).and_then(|n| n.mode.as_deref()))
    }

    pub(crate) fn sync_network_drafts_from(&mut self, data: &HostDevicesSnapshot) {
        let Some(host) = data.machines.as_ref().and_then(|m| m.host.as_ref()) else {
            return;
        };
        if !self.network_hostname_dirty {
            let name = host
                .builtin_network
                .as_ref()
                .and_then(|n| n.hostname.as_deref())
                .filter(|s| !s.is_empty())
                .unwrap_or("tot");
            self.network_hostname_edit = TextEdit::new(name);
        }
        if !self.network_port_dirty {
            let port = match host.network.as_ref() {
                Some(n) if n.mode.as_deref() != Some("embedded") && n.port > 0 => n.port,
                _ => 8443,
            };
            self.network_port_edit = TextEdit::new(port.to_string());
        }
    }

    pub(crate) fn set_network_mode(&mut self, mode: NetworkMode) {
        let already_enabled = self
            .host_devices_data
            .as_ref()
            .and_then(|d| d.machines.as_ref())
            .and_then(|m| m.host.as_ref())
            .and_then(|h| h.network.as_ref())
            .is_some_and(|n| n.enabled);
        if already_enabled {
            self.settings_error = Some(
                "Turn off the current Tot listener before changing its connection mode or port."
                    .into(),
            );
            return;
        }
        self.network_mode_draft = Some(mode);
        self.network_port_dirty = false;
        self.settings_error = None;
    }

    pub(crate) fn toggle_private_network(&mut self, enabled: bool) {
        let scopes = self.client.scopes();
        let host = self
            .host_devices_data
            .as_ref()
            .and_then(|d| d.machines.as_ref())
            .and_then(|m| m.host.as_ref());
        let can_manage_host =
            scopes.can_host_control && host.and_then(|h| h.can_manage_host).unwrap_or(true);
        if !can_manage_host {
            self.settings_error =
                Some("Configure Tailscale from Tot on its host computer.".into());
            return;
        }
        if host.is_some_and(|h| h.network_managed) {
            self.settings_error = Some(
                "This host uses TOT_PUBLIC_ORIGIN. Manage its existing Tailscale listener outside Tot."
                    .into(),
            );
            return;
        }
        let mode = self.effective_network_mode();
        let (port, hostname) = match mode {
            NetworkMode::Embedded => {
                let name = self.network_hostname_edit.text.trim().to_owned();
                if !valid_tailnet_hostname(&name) {
                    self.settings_error = Some(
                        "Use port 443 and a device name with 1–63 lowercase letters, numbers or hyphens."
                            .into(),
                    );
                    return;
                }
                (443u16, Some(name))
            }
            NetworkMode::System => {
                let parsed: u16 = match self.network_port_edit.text.trim().parse::<u16>() {
                    Ok(p) if p >= 1 => p,
                    _ => {
                        self.settings_error =
                            Some("Enter an HTTPS port between 1 and 65535.".into());
                        return;
                    }
                };
                (parsed, None)
            }
        };

        self.settings_error = None;
        self.settings_notice = Some(if enabled {
            "Turning on private connection…".into()
        } else {
            "Turning off private connection…".into()
        });
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.configure_private_network(enabled, mode, port, hostname.as_deref())?;
            Ok(MutationOutcome::NetworkConfigured(if enabled {
                "Private connection enabled.".into()
            } else {
                "Private connection turned off.".into()
            }))
        });
    }

    pub(crate) fn confirm_revoke_device(&mut self, device_id: String) {
        self.device_confirm_revoke_id = None;
        self.settings_error = None;
        self.settings_notice = Some("Revoking device…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.revoke_device(&device_id)?;
            Ok(MutationOutcome::Notice {
                message: "Device revoked.".into(),
                reload: ReloadTarget::HostDevices,
            })
        });
    }

    pub(crate) fn cancel_invitation(&mut self, code: String) {
        self.settings_error = None;
        self.settings_notice = Some("Cancelling pairing code…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.cancel_invitation(&code)?;
            Ok(MutationOutcome::Notice {
                message: "Pairing code cancelled.".into(),
                reload: ReloadTarget::HostDevices,
            })
        });
    }

    pub(crate) fn toggle_local_environment(&mut self, enabled: bool) {
        self.settings_error = None;
        self.settings_notice = Some("Updating local worker…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.set_local_environment(enabled)?;
            Ok(MutationOutcome::Notice {
                message: "Local worker updated.".into(),
                reload: ReloadTarget::HostDevices,
            })
        });
    }

    pub(crate) fn toggle_remote_environment(&mut self, slot: String, enabled: bool) {
        self.settings_error = None;
        self.settings_notice = Some("Updating remote environment…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.set_remote_environment_enabled(&slot, enabled)?;
            Ok(MutationOutcome::Notice {
                message: "Remote environment updated.".into(),
                reload: ReloadTarget::HostDevices,
            })
        });
    }

    pub(crate) fn confirm_remove_environment(&mut self, slot: String) {
        self.env_confirm_remove_key = None;
        self.settings_error = None;
        self.settings_notice = Some("Removing remote environment…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.remove_remote_environment(&slot)?;
            Ok(MutationOutcome::Notice {
                message: "Remote environment removed.".into(),
                reload: ReloadTarget::HostDevices,
            })
        });
    }

    pub(crate) fn trigger_discover_environments(&mut self) {
        self.settings_error = None;
        self.settings_notice = Some("Refreshing project lists…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            client.discover_environments().map(MutationOutcome::EnvironmentDiscovery)
        });
    }

    pub(crate) fn submit_connect_host_link(&mut self) {
        let link = self.host_link_input.text.trim().to_owned();
        self.settings_error = None;
        self.settings_notice = Some("Linking Tot host…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.connect_host_link(&link)?;
            Ok(MutationOutcome::HostLinks(view, "Tot host linked.".into()))
        });
    }

    pub(crate) fn confirm_remove_host_link(&mut self, id: String) {
        self.host_link_confirm_remove_id = None;
        self.settings_error = None;
        self.settings_notice = Some("Removing linked host…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let view = client.remove_host_link(&id)?;
            Ok(MutationOutcome::HostLinks(
                view,
                "Linked Tot host removed.".into(),
            ))
        });
    }

    pub(crate) fn toggle_host_update_policy(&mut self, instance_id: String, enabled: bool) {
        self.update_policy_load.cancel();
        self.settings_error = None;
        self.settings_notice = Some("Updating recovery policy…".into());
        let client = self.client.clone();
        self.mutation.request((), move |_| {
            let policy = client.set_host_update_policy(&instance_id, enabled)?;
            Ok(MutationOutcome::HostUpdatePolicy(
                policy,
                "Update recovery policy saved.".into(),
            ))
        });
    }

    // -----------------------------------------------------------------------
    // Local desktop client self-update actions (explicit user control)
    // -----------------------------------------------------------------------

    fn desktop_update_transfer_active(&self) -> bool {
        self.client_download_after_check.is_some()
            || matches!(self.client_update_phase, self_update::ClientUpdatePhase::Downloading { .. }
                | self_update::ClientUpdatePhase::Installing { .. })
    }

    fn update_controls_locked(&self) -> bool {
        self.desktop_update_transfer_active() || self.fleet_busy()
            || self.fleet.confirm.is_some() || self.client_update_confirm_install
    }

    pub(super) fn change_desktop_update_channel(&mut self, channel: snapshot_updates::UpdateChannel) {
        if self.desktop_update_channel == channel || self.update_controls_locked()
            || (channel == snapshot_updates::UpdateChannel::Latest && !snapshot_updates::configured())
        {
            return;
        }
        if let Err(error) = channel.save(&self.client_update_env.channel_state_dir()) {
            self.fleet.feedback = Some(error);
            return;
        }
        self.cancel_background_update_discovery();
        if let self_update::ClientUpdatePhase::Ready { staged, .. }
            | self_update::ClientUpdatePhase::Error { retained_staged: Some(staged), .. } =
            &self.client_update_phase
        {
            let _ = std::fs::remove_dir_all(&staged.stage_dir);
        }
        self.desktop_update_channel = channel;
        self.latest_notes_load.cancel();
        self.latest_notes = None;
        self.client_update_phase = self_update::ClientUpdatePhase::Idle;
        self.client_update_last_notice = None;
        self.clear_check_feedback();
        self.request_client_update_check();
    }

    pub(crate) fn request_client_update_check(&mut self) {
        if matches!(
            self.client_update_phase,
            self_update::ClientUpdatePhase::Downloading { .. }
                | self_update::ClientUpdatePhase::Installing { .. }
        ) {
            return;
        }
        self.fleet.checking_desktop = true;
        self.start_desktop_check(true);
    }

    fn start_desktop_check(&mut self, refresh: bool) {
        if self.desktop_check.is_some() {
            return;
        }
        let client = self.client.clone();
        let env = self.client_update_env.clone();
        let channel = self.desktop_update_channel;
        self.desktop_check = Some(DesktopCheck { channel, refresh });
        let cached = self.latest_notes.as_ref().map(|(snapshot, _)| snapshot.clone());
        self.client_update_check.request(
            move || {
                let mut result = self_update::check_desktop_channel(&client, &env, channel, refresh)?;
                // Fetch signed notes on the discovery worker before advertising a new build.
                if let Some(offer) = &mut result
                    && let Some(snapshot) = &offer.snapshot
                    && cached.as_ref() != Some(snapshot)
                {
                    offer.history = update_notes::fetch_latest_history(snapshot, env.platform, None);
                }
                Ok(result)
            },
            self.update_check_waker.clone(),
        );
    }

    pub(crate) fn request_client_update_download(&mut self) {
        if !self.update_controls_locked() {
            self.check_before_client_update_download(false);
        }
    }

    fn check_before_client_update_download(&mut self, exact_fleet_version: bool) {
        // Keep the last offer visible while refreshing, but don't authorize any asset yet.
        if self.client_update_env.manual_reason.is_some() || self.update_check_pending() {
            return;
        }
        let offer = match &self.client_update_phase {
            self_update::ClientUpdatePhase::Available { offer, .. } => offer.clone(),
            self_update::ClientUpdatePhase::Error {
                context: self_update::ErrorContext::Download,
                retained_offer: Some(offer),
                ..
            } => offer.clone(),
            _ => return,
        };
        self.cancel_background_update_discovery();
        self.client_download_after_check = Some((offer, exact_fleet_version));
        self.request_client_update_check();
    }

    pub(super) fn desktop_offer_for_notes(&self) -> Option<&self_update::ClientUpdateOffer> {
        match &self.client_update_phase {
            self_update::ClientUpdatePhase::Available { offer, .. }
            | self_update::ClientUpdatePhase::Downloading { offer, .. }
            | self_update::ClientUpdatePhase::Ready { offer, .. }
            | self_update::ClientUpdatePhase::Error { retained_offer: Some(offer), .. } => Some(offer),
            self_update::ClientUpdatePhase::Installing { .. } => self.installing_offer.as_ref(),
            _ => None,
        }
    }

    pub(super) fn open_latest_notes(&mut self) {
        let Some(offer) = self.desktop_offer_for_notes() else { return };
        let Some(snapshot) = offer.snapshot.clone() else { return };
        if self.latest_notes_load.is_pending() || self.latest_notes.as_ref().is_some_and(|(saved, _)| *saved == snapshot) {
            return;
        }
        if !offer.history.sections.is_empty() || offer.history.notice.is_some() {
            self.latest_notes = Some((snapshot, offer.history.clone()));
            return;
        }
        self.retry_latest_notes();
    }

    fn retry_latest_notes(&mut self) {
        let Some(snapshot) = self.desktop_offer_for_notes().and_then(|offer| offer.snapshot.clone()) else {
            return;
        };
        let platform = self.client_update_env.platform;
        self.latest_notes_load.request((), move |_| {
            let history = update_notes::fetch_latest_history(&snapshot, platform, None);
            (snapshot, history)
        });
    }

    pub(super) fn load_earlier_latest_notes(&mut self) {
        let Some((snapshot, mut existing)) = self.latest_notes.clone() else { return };
        if self.latest_notes_load.is_pending()
            || self.desktop_offer_for_notes().and_then(|offer| offer.snapshot.as_ref()) != Some(&snapshot)
        {
            return;
        }
        let Some(cursor) = existing.continuation.take() else { return };
        let platform = self.client_update_env.platform;
        self.latest_notes_load.request((), move |_| {
            let earlier = update_notes::fetch_latest_history(&snapshot, platform, Some(cursor));
            existing.sections.extend(earlier.sections);
            existing.notice = earlier.notice;
            existing.continuation = earlier.continuation;
            (snapshot, existing)
        });
    }

    pub(super) fn toggle_host_update_notes(&mut self, key: String, installed: String, target: String) {
        if self.fleet.host_notes_open.as_deref() == Some(key.as_str()) {
            self.fleet.host_notes_open = None;
            return;
        }
        self.fleet.host_notes_open = Some(key.clone());
        self.load_host_update_notes(key, installed, target);
    }

    /// Reads the published notes for an update the host just finished. The host may be
    /// restarting, so the read gives up quickly and the panel offers a retry; when a newer
    /// release has since been published, the notes stop at the version that was installed.
    pub(super) fn load_host_update_notes(&mut self, key: String, installed: String, target: String) {
        let client = self.client.clone();
        self.host_notes = None;
        self.host_notes_load.request((), move |_| {
            let history = match client.fetch_update_notes_check(&installed) {
                Ok(check) => match update_notes::check_for_target(check, &target) {
                    Some(check) => update_notes::stable_history(&check, &installed, false),
                    None => update_notes::UpdateHistory {
                        notice: Some(format!("Notes for v{target} aren’t published yet.")),
                        ..Default::default()
                    },
                },
                Err(_) => update_notes::UpdateHistory {
                    notice: Some(format!("Couldn’t reach the host to read notes for v{target}. Close and reopen What’s new to try again.")),
                    ..Default::default()
                },
            };
            (key, history)
        });
    }

    fn offer_history<'a>(&'a self, offer: &'a self_update::ClientUpdateOffer) -> Option<&'a update_notes::UpdateHistory> {
        if let Some(snapshot) = &offer.snapshot {
            self.latest_notes.as_ref().filter(|(saved, _)| saved == snapshot).map(|(_, history)| history)
        } else {
            Some(&offer.history)
        }
    }

    fn stable_switch_scope(&self) -> Result<self_update::StableSwitchScope, String> {
        use self_update::StableSwitchScope;
        if self.coordinates_local_host() {
            return Ok(StableSwitchScope::HostingDesktop);
        }
        if self.shares_local_host() || self.client.is_loopback() {
            return Err("Open Tot as the host on this computer to switch it to Stable.".into());
        }
        Ok(StableSwitchScope::PairedDesktop)
    }

    fn begin_client_update_download(&mut self, offer: self_update::ClientUpdateOffer) {
        self.client_update_background = false;
        let stable_scope = if offer.returning_to_stable {
            match self.stable_switch_scope() {
                Ok(scope) => Some(scope),
                Err(message) => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Download,
                        message,
                        retained_offer: Some(offer),
                        retained_staged: None,
                    };
                    return;
                }
            }
        } else {
            None
        };
        self.client_update_confirm_install = false;
        self.client_update_last_notice = None;
        self.client_update_progress
            .set(0, self_update::DownloadStage::Authorizing);
        self.client_update_phase = self_update::ClientUpdatePhase::Downloading {
            offer: offer.clone(),
            progress: 0,
            stage: self_update::DownloadStage::Authorizing,
        };
        let client = self.client.clone();
        let env = self.client_update_env.clone();
        let progress = self.client_update_progress.clone();
        let prepare_host = self.coordinates_local_host();
        self.client_update_download.request((), move |_| {
            self_update::stage_desktop_update(&client, &env, &offer.version, offer.snapshot.as_ref(), stable_scope, prepare_host, &progress)
        });
    }

    fn local_install_offer(&self) -> Option<&self_update::ClientUpdateOffer> {
        match &self.client_update_phase {
            self_update::ClientUpdatePhase::Ready { offer, .. } => Some(offer),
            self_update::ClientUpdatePhase::Error {
                context: self_update::ErrorContext::Install,
                retained_offer: Some(offer),
                retained_staged: Some(_),
                ..
            } => Some(offer),
            _ => None,
        }
    }

    pub(super) fn local_update_action_allowed(&self, offer: &self_update::ClientUpdateOffer) -> bool {
        self.scopes().can_read && self.client_update_env.manual_reason.is_none()
            && !(offer.snapshot.is_some() && self.delegated_to_local_host())
            && (!offer.returning_to_stable || self.stable_switch_scope().is_ok())
    }

    pub(super) fn request_client_update_install(&mut self, reviewed: &self_update::ClientUpdateOffer) {
        if self.update_check_pending() || self.update_controls_locked() || self.mutation.is_pending() {
            return;
        }
        let Some(offer) = self.local_install_offer() else { return; };
        if !offer.same_target(reviewed) {
            self.fleet.feedback = Some("The update changed. Review the new version before installing.".into());
            return;
        }
        if !self.local_update_action_allowed(offer) {
            return;
        }
        if offer.returning_to_stable {
            self.client_update_confirm_install = true;
        } else {
            self.confirm_client_update_install();
        }
    }

    pub(crate) fn confirm_client_update_install(&mut self) {
        if self.update_check_pending() {
            return;
        }
        let (offer, staged) = match &self.client_update_phase {
            self_update::ClientUpdatePhase::Ready { offer, staged } => {
                (offer.clone(), staged.clone())
            }
            self_update::ClientUpdatePhase::Error {
                context: self_update::ErrorContext::Install,
                retained_offer: Some(offer),
                retained_staged: Some(staged),
                ..
            } => (offer.clone(), staged.clone()),
            _ => return,
        };
        if offer.returning_to_stable && !self.client_update_confirm_install {
            return;
        }
        self.client_update_confirm_install = false;
        if !staged.staged_payload.exists() {
            self.client_update_phase = self_update::ClientUpdatePhase::Error {
                context: self_update::ErrorContext::Download,
                message: "The verified update files are no longer available. Download the update again.".into(),
                retained_offer: Some(offer),
                retained_staged: None,
            };
            return;
        }
        self.installing_offer = Some(offer.clone());
        if offer.returning_to_stable {
            let scope = self.stable_switch_scope();
            let channel = self.desktop_update_channel;
            let client = self.client.clone();
            let env = self.client_update_env.clone();
            self.client_update_phase = self_update::ClientUpdatePhase::Installing {
                version: offer.display_version(),
            };
            self.client_update_install.request((), move |_| {
                use self_update::{ClientUpdatePhase, ErrorContext, StableSwitchScope};
                let fail = |message| Box::new(ClientUpdatePhase::Error {
                    context: ErrorContext::Install,
                    message,
                    retained_offer: Some(offer.clone()),
                    retained_staged: Some(staged.clone()),
                });
                let scope = scope.map_err(fail)?;
                if channel != snapshot_updates::UpdateChannel::Stable
                    || !staged.stable_return.as_ref().is_some_and(|target| target.scope == scope)
                {
                    return Err(fail("The host or channel changed. Check for updates and download Stable again.".into()));
                }
                let current = self_update::check_desktop_channel(&client, &env, channel, true).map_err(fail)?;
                if !current.is_some_and(|candidate| candidate.same_target(&offer)) {
                    let _ = std::fs::remove_dir_all(&staged.stage_dir);
                    return Err(Box::new(ClientUpdatePhase::Error {
                        context: ErrorContext::Check,
                        message: "The published Stable offer changed. Check for updates again.".into(),
                        retained_offer: None,
                        retained_staged: None,
                    }));
                }
                (match scope {
                    StableSwitchScope::HostingDesktop => hosting::install_local(staged.clone()),
                    StableSwitchScope::PairedDesktop => self_update::start_update_helper(&env, &staged, std::process::id()),
                }).map_err(fail)
            });
            return;
        }
        if offer.snapshot.is_some() && self.delegated_to_local_host() {
            self.fleet.feedback = Some("Open the desktop that runs this host to update it.".into());
            return;
        }
        self.client_update_phase = self_update::ClientUpdatePhase::Installing {
            version: offer.display_version(),
        };
        if let Some(sequence) = offer.snapshot.as_ref().map(|snapshot| snapshot.sequence) {
            let client = self.client.clone();
            let env = self.client_update_env.clone();
            let local = self.coordinates_local_host();
            self.client_update_install.request((), move |_| {
                use self_update::{ClientUpdatePhase, ErrorContext};
                let result = self_update::check_desktop_channel(
                    &client, &env, snapshot_updates::UpdateChannel::Latest, true,
                );
                let fail = |message| Box::new(ClientUpdatePhase::Error {
                    context: ErrorContext::Install,
                    message,
                    retained_offer: Some(offer.clone()),
                    retained_staged: Some(staged.clone()),
                });
                let current = result.map_err(fail)?;
                if !current.is_some_and(|candidate| candidate.same_target(&offer)) {
                    let _ = std::fs::remove_dir_all(&staged.stage_dir);
                    return Err(Box::new(ClientUpdatePhase::Error {
                        context: ErrorContext::Check,
                        message: "The verified Latest offer changed. Check for updates again.".into(),
                        retained_offer: None,
                        retained_staged: None,
                    }));
                }
                (if local {
                    hosting::install_local_snapshot(staged.clone(), sequence)
                } else {
                    self_update::start_update_helper(&env, &staged, std::process::id())
                }).map_err(fail)
            });
            return;
        }
        if self.coordinates_local_host() {
            #[cfg(test)]
            if let Some(hook) = self.fleet.local_install_override.clone() {
                self.client_update_install.request((), move |_| {
                    hook(&staged).map_err(|message| Box::new(self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Install,
                        message,
                        retained_offer: Some(offer),
                        retained_staged: Some(staged),
                    }))
                });
                return;
            }
            self.client_update_install.request((), move |_| {
                hosting::install_local(staged.clone()).map_err(|message| Box::new(self_update::ClientUpdatePhase::Error {
                    context: self_update::ErrorContext::Install,
                    message,
                    retained_offer: Some(offer),
                    retained_staged: Some(staged),
                }))
            });
            return;
        }
        #[cfg(test)]
        if let Some(hook) = self.fleet.desktop_install_override.clone() {
            match hook(&staged) {
                Ok(()) => {
                    self.pending_quit = true;
                }
                Err(message) => {
                    self.client_update_phase = self_update::ClientUpdatePhase::Error {
                        context: self_update::ErrorContext::Install,
                        message,
                        retained_offer: Some(offer),
                        retained_staged: Some(staged),
                    };
                }
            }
            return;
        }
        match self_update::start_update_helper(
            &self.client_update_env,
            &staged,
            std::process::id(),
        ) {
            Ok(()) => {
                self.pending_quit = true;
            }
            Err(message) => {
                self.client_update_phase = self_update::ClientUpdatePhase::Error {
                    context: self_update::ErrorContext::Install,
                    message,
                    retained_offer: Some(offer),
                    retained_staged: Some(staged),
                };
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Native Rune UI entry point (returns bare pane; caller wraps in `panel_frame`)
// ---------------------------------------------------------------------------

pub fn view<S: 'static>(
    state: &S,
    read: fn(&S) -> &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    dock_room: f32,
) -> El {
    let s = read(state);
    match s.active {
        Some(DesktopSurface::Settings) => settings_view(s, write, c, narrow, narrow, marks, false),
        Some(DesktopSurface::Usage) => usage::usage_view(s, write, c, narrow, dock_room),
        None => el().w_full().grow(1.),
    }
}
