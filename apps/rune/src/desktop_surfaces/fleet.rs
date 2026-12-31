use super::{DesktopClient, DesktopSurface, DesktopSurfacesState, SettingsTab, hosting};
use super::models::{HostSnapshotTarget, HostUpdateRequestState, HostUpdateView, UpdatesSnapshot};
use super::self_update::{self, ClientUpdateOffer, ClientUpdatePhase, ErrorContext, LastUpdateOutcome};
use super::ui::{
    BADGE, META, META_ON, banner, card_box, external_url_button,
    primary_button, secondary_button, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{Cursor, El, Latest, ScrollSpec, col, el, row};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Clone, Debug, Deserialize)]
pub(super) struct Peer {
    pub id: String,
    pub label: String,
    pub control: bool,
    pub status: Option<HostUpdateView>,
    pub version: Option<String>,
    pub error: Option<String>,
}

impl HostUpdateView {
    pub(super) fn updating(&self) -> bool {
        self.request
            .as_ref()
            .is_some_and(|r| matches!(r.phase.as_str(), "queued" | "downloading" | "committing" | "installing"))
    }

    pub(super) fn preparation(&self) -> Option<&super::models::HostUpdateRequestState> {
        self.request.as_ref().filter(|r| matches!(r.phase.as_str(), "preparing" | "staging" | "prepared"))
    }

    pub(super) fn prepared_id(&self, target: &Target) -> Option<String> {
        self.request.as_ref().filter(|r| self.instance_id == target.instance
            && target.matches_request(r) && r.phase == "prepared" && !r.id.is_empty())
            .map(|r| r.id.clone())
    }

    pub(super) fn display_version(&self) -> String {
        let version = self.app_version.as_deref().unwrap_or(&self.backend_version);
        if self.installed_channel.as_deref() == Some("latest") {
            return super::update_notes::latest_label(Some(version), self.sequence, self.source_commit.as_deref().unwrap_or(""));
        }
        version.to_owned()
    }

    pub(super) fn uses_latest(&self) -> bool {
        self.channel.as_deref() == Some("latest") || self.installed_channel.as_deref() == Some("latest")
    }

    fn latest_unavailable(&self) -> Option<String> {
        if !self.uses_latest() { return None; }
        if self.channel.as_deref() == Some("stable") {
            return Some("Open Tot on this computer to return to Stable.".into());
        }
        if !self.available {
            return Some("Open a compatible Tot desktop on this computer to update it remotely.".into());
        }
        self.latest_error.clone().or_else(|| {
            (!self.latest_checked).then(|| "Waiting for this computer to verify its Latest feed.".into())
        })
    }

    fn needs_release(&self, version: &str) -> bool {
        let eligible = |installed: &str| installed == version || self_update::is_newer_version(version, installed);
        eligible(&self.backend_version) && self.app_version.as_deref().is_none_or(eligible)
            && (self.backend_version != version || self.app_version.as_deref().is_some_and(|app| app != version))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Target {
    pub peer: Option<String>,
    pub instance: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub from_version: Option<String>,
    #[serde(default)]
    pub snapshot: Option<HostSnapshotTarget>,
}

impl Target {
    pub(super) fn display_version(&self) -> String {
        self.snapshot.as_ref().map(HostSnapshotTarget::display_version).unwrap_or_else(|| self.version.clone())
    }

    pub(super) fn installed_on(&self, view: &HostUpdateView) -> bool {
        self.instance == view.instance_id && self.installed_parts(view) == (true, true)
    }

    fn installed_parts(&self, view: &HostUpdateView) -> (bool, bool) {
        let backend_matches = view.backend_version == self.version && self.snapshot.as_ref()
            .is_none_or(|snapshot| view.backend_source_commit.as_ref() == Some(&snapshot.source_commit));
        let app_matches = view.app_version.as_deref() == Some(self.version.as_str())
            && match &self.snapshot {
                Some(snapshot) => view.installed_channel.as_deref() == Some("latest")
                    && view.source_commit.as_ref() == Some(&snapshot.source_commit) && view.sequence == Some(snapshot.sequence),
                None => view.installed_channel.as_deref() != Some("latest"),
            };
        (backend_matches, app_matches)
    }

    fn matches_request(&self, request: &HostUpdateRequestState) -> bool {
        if request.version != self.version { return false; }
        match &self.snapshot {
            Some(snapshot) => request.source_commit.as_ref() == Some(&snapshot.source_commit) &&
                request.snapshot_sequence == Some(snapshot.sequence),
            None => request.source_commit.is_none() && request.snapshot_sequence.is_none(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SkippedTarget {
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    pub reason: String,
}

#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub(super) struct Plan {
    pub desktop: Option<String>,
    pub desktop_snapshot: Option<HostSnapshotTarget>,
    pub hosts: Vec<Target>,
    /// Connected host that is already updating (started elsewhere); we wait for its verified
    /// recovery before dispatching linked peers without issuing a duplicate start.
    pub in_progress_host: Option<(Target, Option<String>)>,
    /// When locally hosted and updating this desktop, the connected host updates together via
    /// `hosting::install_local` and is verified after relaunch before dispatching linked peers.
    pub local_host_target: Option<Target>,
    pub skipped: Vec<SkippedTarget>,
}

impl Plan {
    pub fn count(&self) -> usize {
        self.hosts.len() + usize::from(self.desktop.is_some())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum StepStatus {
    Waiting,
    Starting,
    Running {
        detail: String,
        progress: Option<u8>,
        request_id: Option<String>,
        ambiguous_start: bool,
    },
    Done,
    Failed(String),
}

impl StepStatus {
    pub(super) fn is_done(&self) -> bool {
        matches!(self, Self::Done)
    }

    pub(super) fn is_failed(&self) -> bool {
        matches!(self, Self::Failed(_))
    }

    pub(super) fn is_in_flight(&self) -> bool {
        matches!(self, Self::Starting | Self::Running { .. })
    }

    pub(super) fn is_terminal(&self) -> bool {
        matches!(self, Self::Done | Self::Failed(_))
    }

    pub(super) fn error_message(&self) -> Option<&str> {
        match self {
            Self::Failed(msg) => Some(msg.as_str()),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct HostStep {
    pub target: Target,
    pub status: StepStatus,
    pub started_at_ms: u64,
    #[serde(default)]
    pub disconnected_since_ms: Option<u64>,
    #[serde(default)]
    pub dispatched: bool,
    #[serde(default)]
    pub prepared_request: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct DesktopStep {
    pub version: String,
    #[serde(default)]
    pub from_version: Option<String>,
    #[serde(default)]
    pub snapshot: Option<HostSnapshotTarget>,
    pub coordinates_local_host: bool,
    #[serde(default)]
    pub local_host_instance: Option<String>,
    pub status: StepStatus,
    pub started_at_ms: u64,
    #[serde(default)]
    pub install_dispatched: bool,
}

impl DesktopStep {
    pub(super) fn display_version(&self) -> String {
        self.snapshot.as_ref().map(HostSnapshotTarget::display_version).unwrap_or_else(|| self.version.clone())
    }

    fn matches_offer(&self, offer: &ClientUpdateOffer) -> bool {
        self.version == offer.version && !offer.returning_to_stable &&
            self.snapshot == offer.snapshot.as_ref().map(HostSnapshotTarget::from_snapshot)
    }

    fn matches_staged(&self, staged: &self_update::StagedUpdate) -> bool {
        self.version == staged.version && staged.stable_return.is_none() &&
            self.snapshot.as_ref().map(|s| &s.source_commit) == staged.snapshot_commit.as_ref()
    }

    fn matches_running(&self, version: &str) -> bool {
        if self.version != version { return false; }
        if let Some(snapshot) = &self.snapshot {
            let build = super::snapshot_updates::installed_build();
            return build.channel == "snapshot" && !build.source_dirty &&
                build.source_commit == snapshot.source_commit && build.sequence == Some(snapshot.sequence);
        }
        !super::snapshot_updates::running_snapshot()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct FleetRun {
    pub id: String,
    pub origin: String,
    pub instance_id: String,
    pub started_at_ms: u64,
    pub connected_host: Option<HostStep>,
    #[serde(default)]
    pub peers: Vec<HostStep>,
    pub desktop: Option<DesktopStep>,
    #[serde(default)]
    pub skipped: Vec<SkippedTarget>,
}

impl FleetRun {
    fn can_start_linked(&self) -> bool {
        self.connected_host_ready()
            && self.desktop.as_ref().is_none_or(|d| !d.coordinates_local_host || d.status.is_done())
    }

    fn can_install_desktop(&self) -> bool {
        self.connected_host_ready()
            && (self.desktop.as_ref().is_some_and(|d| d.coordinates_local_host) || self.peers_all_done())
    }

    pub(super) fn connected_host_blocked(&self) -> bool {
        self.connected_host.as_ref().is_some_and(|h| h.status.is_failed())
    }

    pub(super) fn connected_host_ready(&self) -> bool {
        self.connected_host.as_ref().is_none_or(|h| h.status.is_done())
    }

    pub(super) fn local_host_install_failed(&self) -> bool {
        self.desktop
            .as_ref()
            .is_some_and(|d| d.coordinates_local_host && d.status.is_failed())
    }

    pub(super) fn peers_all_done(&self) -> bool {
        self.peers.iter().all(|p| p.status.is_done())
    }

    pub(super) fn peers_have_failure(&self) -> bool {
        self.peers.iter().any(|p| p.status.is_failed())
    }

    pub(super) fn has_failures(&self) -> bool {
        self.connected_host_blocked()
            || self.peers_have_failure()
            || self.desktop.as_ref().is_some_and(|d| d.status.is_failed())
    }

    pub(super) fn all_done(&self) -> bool {
        let host_ok = self.connected_host.as_ref().is_none_or(|h| h.status.is_done());
        let peers_ok = self.peers.iter().all(|p| p.status.is_done());
        let desktop_ok = self.desktop.as_ref().is_none_or(|d| d.status.is_done());
        host_ok && peers_ok && desktop_ok
    }

    /// True while any work is running or still scheduled without being blocked by an earlier failure.
    pub(super) fn is_active(&self) -> bool {
        if self.connected_host.as_ref().is_some_and(|h| h.status.is_in_flight())
            || self.peers.iter().any(|p| p.status.is_in_flight())
            || self.desktop.as_ref().is_some_and(|d| d.status.is_in_flight())
        {
            return true;
        }
        if self.has_failures() || self.all_done() {
            return false;
        }
        self.connected_host.as_ref().is_some_and(|h| matches!(h.status, StepStatus::Waiting))
            || self.peers.iter().any(|p| matches!(p.status, StepStatus::Waiting))
            || self.desktop.as_ref().is_some_and(|d| matches!(d.status, StepStatus::Waiting))
    }

    fn total_steps(&self) -> usize {
        // Count locally-hosted desktop + its host recovery verifier as one combined device step so
        // progress counts stay honest ("1 of 2 updated" instead of double-counting the local computer).
        let local_combined = self.desktop.as_ref().is_some_and(|d| d.coordinates_local_host);
        let host = usize::from(self.connected_host.is_some() && !local_combined);
        let desktop = usize::from(self.desktop.is_some());
        host + self.peers.len() + desktop
    }

    fn done_steps(&self) -> usize {
        let local_combined = self.desktop.as_ref().is_some_and(|d| d.coordinates_local_host);
        let host = usize::from(
            !local_combined && self.connected_host.as_ref().is_some_and(|h| h.status.is_done()),
        );
        let peers = self.peers.iter().filter(|p| p.status.is_done()).count();
        let desktop = usize::from(self.desktop.as_ref().is_some_and(|d| {
            d.status.is_done() && (!local_combined || self.connected_host_ready())
        }));
        host + peers + desktop
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SavedFleetRun {
    saved_at_ms: u64,
    run: FleetRun,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SidebarUpdateTone {
    Default,
    Warning,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SidebarUpdateVisual {
    Available,
    Progress(u8),
    Working,
    Warning,
    Error,
    Complete,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SidebarCapsuleAction {
    Retry,
    Dismiss,
    RestartDesktop,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SidebarUpdateCapsule {
    pub tone: SidebarUpdateTone,
    pub label: String,
    pub action: Option<SidebarCapsuleAction>,
}

#[derive(Default)]
pub(super) struct Fleet {
    pub peers: Vec<Peer>,
    // Stay busy until the UI thread has applied each answer. A worker can finish
    // between a frame and a click on the offer drawn in that frame.
    pub(super) checking_host: bool,
    pub(super) checking_desktop: bool,
    pub confirm: Option<Plan>,
    pub(super) run: Option<FleetRun>,
    pub sidebar_open: bool,
    pub update_trigger_hovered: bool,
    pub update_preview_hovered: bool,
    pub feedback: Option<String>,
    pub host_notes_open: Option<String>,
    pub host_read_error: Option<String>,
    pub peers_error: Option<String>,
    peers_read: Latest<Result<Vec<Peer>, String>>,
    status_read: Latest<Result<HostUpdateView, String>>,
    host_start: Latest<(Target, Result<HostUpdateView, String>)>,
    peer_starts: Latest<Vec<(Target, Result<HostUpdateView, String>)>>,
    stage_ops: Latest<Vec<(Target, Result<HostUpdateView, String>)>>,
    next: f64,
    discovery: Latest<Result<UpdatesSnapshot, String>>,
    discover_at: Option<f64>,
    pub(super) offline_long: bool,
    pub disconnected_since: Option<f64>,
    #[cfg(test)]
    pub(super) coordinates_local_host_override: Option<bool>,
    #[cfg(test)]
    pub(super) delegated_to_local_host_override: Option<bool>,
    #[cfg(test)]
    pub(super) local_install_override:
        Option<std::sync::Arc<dyn Fn(&self_update::StagedUpdate) -> Result<(), String> + Send + Sync>>,
    #[cfg(test)]
    pub(super) desktop_install_override:
        Option<std::sync::Arc<dyn Fn(&self_update::StagedUpdate) -> Result<(), String> + Send + Sync>>,
    #[cfg(test)]
    pub(super) recovery_timeout_ms_override: Option<u64>,
}

impl Fleet {
    pub(super) fn with_restored(run: Option<FleetRun>) -> Self {
        Self {
            run,
            ..Default::default()
        }
    }
}

/// How often updates are looked for away from Settings › Updates. The host caches its own
/// release check, so this only reads what it already knows.
const DISCOVERY_EVERY: f64 = 30. * 60.;
const DISCOVERY_FIRST: f64 = 8.;
const ACTIVE_POLL_SECS: f64 = 1.5;
const SAVED_RUN_FILE: &str = "fleet-update-run.json";
const MAX_SAVED_RUN_AGE_MS: u64 = 30 * 60 * 1000;
const HOST_RECOVERY_TIMEOUT_MS: u64 = 15 * 60 * 1000;

fn parallel_targets<T: Send, R: Send>(
    items: Vec<T>, action: impl Fn(T) -> R + Sync,
) -> Vec<R> {
    let mut items = items.into_iter();
    let mut results = Vec::new();
    loop {
        let batch: Vec<_> = items.by_ref().take(4).collect();
        if batch.is_empty() { return results; }
        std::thread::scope(|scope| {
            let action = &action;
            let pending: Vec<_> = batch.into_iter().map(|item| scope.spawn(move || action(item))).collect();
            results.extend(pending.into_iter().map(|task| task.join().expect("update worker panicked")));
        });
    }
}

pub(super) const PLAN_CHANGED: &str = "Available updates changed. Check again.";
pub(super) const CHECK_FAILED: &str = "Couldn’t check for desktop updates. Showing the last result.";
pub(super) const NO_REMOTE_CLIENT_CONTROLLER_NOTE: &str =
    "Other paired clients update separately.";

pub(crate) fn disconnected(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    [
        "502",
        "503",
        "504",
        "could not reach",
        "couldn’t reach",
        "couldn't reach",
        "could not connect",
        "reconnecting",
        "timed out",
    ]
    .iter()
    .any(|part| s.contains(part))
}

fn peer_requires_repair(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("pair this computer again")
        || lower.contains("revoked")
        || lower.contains("401")
        || lower.contains("403")
}

fn saved_run_path(work_dir: &Path) -> std::path::PathBuf {
    work_dir.join(SAVED_RUN_FILE)
}

fn persist_saved_run(work_dir: &Path, run: &FleetRun) -> bool {
    if fs::create_dir_all(work_dir).is_err() {
        return false;
    }
    let path = saved_run_path(work_dir);
    let tmp = work_dir.join(format!("{SAVED_RUN_FILE}.tmp"));
    let payload = SavedFleetRun {
        saved_at_ms: self_update::now_ms(),
        run: run.clone(),
    };
    serde_json::to_vec(&payload).is_ok_and(|bytes|
        fs::write(&tmp, bytes).is_ok() && fs::rename(&tmp, &path).is_ok())
}

fn clear_saved_run(work_dir: &Path) {
    let _ = fs::remove_file(saved_run_path(work_dir));
    let _ = fs::remove_file(work_dir.join(format!("{SAVED_RUN_FILE}.tmp")));
}

pub(super) fn restore_saved_run(
    work_dir: &Path,
    client: &DesktopClient,
    app_version: &str,
    last_outcome: Option<&LastUpdateOutcome>,
) -> (Option<FleetRun>, Option<String>) {
    let path = saved_run_path(work_dir);
    let Ok(text) = fs::read_to_string(&path) else {
        return (None, None);
    };
    let Ok(saved) = serde_json::from_str::<SavedFleetRun>(&text) else {
        clear_saved_run(work_dir);
        return (None, None);
    };
    let now_ms = self_update::now_ms();
    if now_ms.saturating_sub(saved.saved_at_ms) > MAX_SAVED_RUN_AGE_MS {
        clear_saved_run(work_dir);
        return (None, None);
    }
    if saved.run.origin != client.origin_str() {
        return (None, None);
    }
    if !client.instance_id().is_empty()
        && !saved.run.instance_id.is_empty()
        && saved.run.instance_id != client.instance_id()
    {
        return (None, None);
    }

    let mut run = saved.run;
    // This app already runs a version at or past everything the saved run was installing (it
    // was updated some other way), so its old outcome, failed or not, no longer applies.
    if superseded(&run, app_version) {
        clear_saved_run(work_dir);
        return (None, None);
    }
    // Any HTTP dispatch interrupted by app exit must probe first rather than duplicate-POST.
    if let Some(host) = &mut run.connected_host
        && matches!(host.status, StepStatus::Starting)
    {
        host.status = StepStatus::Running {
            detail: "Reconnecting…".into(),
            progress: None,
            request_id: host.prepared_request.clone(),
            ambiguous_start: true,
        };
    }
    for peer in &mut run.peers {
        if matches!(peer.status, StepStatus::Starting) {
            peer.status = StepStatus::Running {
                detail: "Reconnecting…".into(),
                progress: None,
                request_id: peer.prepared_request.clone(),
                ambiguous_start: true,
            };
        }
    }

    if let Some(desktop) = &mut run.desktop
        && desktop.install_dispatched
    {
        match last_outcome {
            Some(LastUpdateOutcome::Failed(msg)) => {
                desktop.status = StepStatus::Failed(msg.clone());
                if desktop.coordinates_local_host {
                    run.connected_host = None;
                }
                clear_saved_run(work_dir);
                return (Some(run), None);
            }
            _ if desktop.matches_running(app_version) => {
                desktop.status = StepStatus::Done;
                let notice = format!("Updated to Tot desktop v{}.", desktop.display_version());
                if run.all_done() {
                    clear_saved_run(work_dir);
                    return (None, Some(notice));
                }
                persist_saved_run(work_dir, &run);
                return (Some(run), Some(notice));
            }
            _ => {
                desktop.status = StepStatus::Failed(format!(
                    "Update to v{} did not apply. Still running v{app_version}.",
                    desktop.display_version()
                ));
                if desktop.coordinates_local_host {
                    run.connected_host = None;
                }
                clear_saved_run(work_dir);
                return (Some(run), None);
            }
        }
    }

    if run.all_done() {
        clear_saved_run(work_dir);
        (None, None)
    } else {
        persist_saved_run(work_dir, &run);
        (Some(run), None)
    }
}

/// Whether the run has nothing left to do and `app_version` has reached every version it was
/// installing. A run with steps still pending keeps going after a relaunch.
fn superseded(run: &FleetRun, app_version: &str) -> bool {
    let finished = run
        .connected_host
        .iter()
        .chain(&run.peers)
        .all(|step| step.status.is_done() || step.status.is_failed())
        && run.desktop.as_ref().is_none_or(|d| d.status.is_done() || d.status.is_failed());
    if !finished || run.desktop.as_ref().is_some_and(|d| d.snapshot.is_some())
        || run.connected_host.iter().chain(&run.peers).any(|step| step.target.snapshot.is_some())
    {
        return false;
    }
    let mut versions = run
        .connected_host
        .iter()
        .chain(&run.peers)
        .map(|step| step.target.version.as_str())
        .chain(run.desktop.iter().map(|desktop| desktop.version.as_str()))
        .peekable();
    versions.peek().is_some()
        && versions.all(|version| !self_update::is_newer_version(version, app_version))
}

enum HostEval {
    Recovered,
    StillRunning {
        detail: String,
        progress: Option<u8>,
        request_id: Option<String>,
        ambiguous_start: bool,
    },
    Failed(String),
}

fn evaluate_host_view(
    view: &HostUpdateView,
    target: &Target,
    expected_req_id: Option<&str>,
    ambiguous_start: bool,
) -> HostEval {
    if !target.instance.is_empty() && view.instance_id != target.instance {
        return HostEval::Failed(format!(
            "{}’s identity changed during the update.",
            target.name
        ));
    }

    let (backend_matches, app_matches) = target.installed_parts(view);

    if let Some(req) = &view.request {
        let same_req = expected_req_id.is_some_and(|id| !id.is_empty() && req.id == id);
        let same_ver = target.matches_request(req);
        let next_req_id = (!req.id.is_empty())
            .then(|| req.id.clone())
            .or_else(|| expected_req_id.map(str::to_owned));

        if req.phase == "error" && same_ver && (expected_req_id.is_none() || same_req) {
            let err = req
                .error
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Update failed. Try again.")
                .to_owned();
            return HostEval::Failed(err);
        }

        if matches!(req.phase.as_str(), "queued" | "downloading" | "committing" | "installing") {
            if !same_ver || (expected_req_id.is_some() && !same_req) {
                return HostEval::Failed(format!(
                    "Another update (v{}) is in progress on {}.",
                    req.version, target.name
                ));
            }
            let progress = req.progress.map(|p| p.round().clamp(0., 100.) as u8);
            let detail = match req.phase.as_str() {
                "queued" => "Queued…".to_owned(),
                "committing" => "Ready files accepted · waiting to install…".to_owned(),
                "installing" | "downloading" if req.detail.as_deref() == Some(self_update::WAITING_FOR_PROVIDER_SESSION) =>
                    "Preparing…".to_owned(),
                "downloading" if req.detail.as_deref().is_some_and(|stage| stage != "downloading") =>
                    format!("{}…", req.detail.as_deref().unwrap_or("Preparing")),
                "downloading" => match progress {
                    Some(pct) => format!("Downloading · {pct}%"),
                    None => "Downloading…".to_owned(),
                },
                _ => {
                    if backend_matches && !app_matches {
                        "Waiting for host app to reopen…".to_owned()
                    } else if app_matches && !backend_matches {
                        "Waiting for host service to restart…".to_owned()
                    } else if backend_matches && app_matches {
                        "Verifying host recovery…".to_owned()
                    } else {
                        "Installing…".to_owned()
                    }
                }
            };
            return HostEval::StillRunning {
                detail,
                progress,
                request_id: next_req_id,
                ambiguous_start: false,
            };
        }

        if req.phase == "completed" && same_ver && (expected_req_id.is_none() || same_req) {
            if backend_matches && app_matches {
                return HostEval::Recovered;
            }
            let detail = if !backend_matches {
                "Waiting for host service to restart…".to_owned()
            } else {
                "Waiting for host app to reconnect…".to_owned()
            };
            return HostEval::StillRunning {
                detail,
                progress: None,
                request_id: next_req_id,
                ambiguous_start: false,
            };
        }
    }

    if expected_req_id.is_none() && backend_matches && app_matches && view.available {
        return HostEval::Recovered;
    }

    if ambiguous_start {
        return HostEval::Failed(
            "Connection interrupted before the update started. Retry when ready.".into(),
        );
    }

    let detail = if !backend_matches {
        "Waiting for host service to restart…".to_owned()
    } else if !app_matches {
        "Waiting for host app to reconnect…".to_owned()
    } else {
        "Waiting for host update controller…".to_owned()
    };
    HostEval::StillRunning {
        detail,
        progress: None,
        request_id: expected_req_id.map(str::to_owned),
        ambiguous_start: false,
    }
}

impl DesktopSurfacesState {
    pub(super) fn coordinates_local_host(&self) -> bool {
        #[cfg(test)]
        if let Some(val) = self.fleet.coordinates_local_host_override {
            return val;
        }
        hosting::coordinates_local_host()
    }

    pub(super) fn delegated_to_local_host(&self) -> bool {
        #[cfg(test)]
        if let Some(val) = self.fleet.delegated_to_local_host_override {
            return val;
        }
        #[cfg(test)]
        if self.fleet.coordinates_local_host_override.is_some() {
            return false;
        }
        hosting::delegated_to_local_host_controller()
    }

    pub(super) fn shares_local_host(&self) -> bool {
        #[cfg(test)]
        if let Some(val) = self.fleet.coordinates_local_host_override {
            return val || self.fleet.delegated_to_local_host_override.unwrap_or(false);
        }
        self.coordinates_local_host() || self.delegated_to_local_host() || hosting::shares_local_host()
    }

    /// Real name of the connected hosting computer when available, falling back to a clear label.
    pub(super) fn host_display_name(&self) -> String {
        let raw = self
            .updates_data
            .as_ref()
            .and_then(|d| d.host_update.as_ref())
            .and_then(|v| v.host_name.as_deref())
            .filter(|n| !n.trim().is_empty())
            .or_else(|| {
                self.host_devices_data
                    .as_ref()
                    .and_then(|d| d.machines.as_ref())
                    .and_then(|m| m.host.as_ref())
                    .map(|h| h.name.as_str())
                    .filter(|n| !n.trim().is_empty())
            });
        match raw {
            Some(name) if self.shares_local_host() => format!("{name} (this computer)"),
            Some(name) => format!("{name} (host)"),
            None if self.delegated_to_local_host() => "This computer (host & desktop)".into(),
            None => "Hosting computer".into(),
        }
    }

    fn recovery_timeout_ms(&self) -> u64 {
        #[cfg(test)]
        if let Some(ms) = self.fleet.recovery_timeout_ms_override {
            return ms;
        }
        HOST_RECOVERY_TIMEOUT_MS
    }

    pub(super) fn set_fleet_waker(&mut self, wake: rune::Waker) {
        self.fleet.peers_read.set_waker(wake.clone());
        self.fleet.status_read.set_waker(wake.clone());
        self.fleet.discovery.set_waker(wake.clone());
        self.fleet.host_start.set_waker(wake.clone());
        self.fleet.peer_starts.set_waker(wake.clone());
        self.fleet.stage_ops.set_waker(wake);
    }

    /// Desktop or authorized host updates are ready to apply.
    pub(crate) fn update_available(&self) -> bool {
        let desktop = matches!(
            self.client_update_phase,
            ClientUpdatePhase::Available { .. } | ClientUpdatePhase::Ready { .. }
        ) && self.scopes().can_read;
        let plan = self.update_plan();
        desktop || !plan.hosts.is_empty()
    }

    /// True whenever the sidebar update control must remain visible, including during active runs,
    /// reconnects, or failures after offers disappear.
    pub(crate) fn sidebar_update_visible(&self) -> bool {
        self.update_available()
            || self.fleet.run.is_some()
            || self.fleet.sidebar_open
            || self.sidebar_update_capsule().is_some()
    }

    /// Opens the sidebar update popover on a sample run, for gallery captures.
    #[cfg(test)]
    pub(crate) fn show_sample_update_run_for_test(&mut self, done: bool) {
        let status = if done {
            StepStatus::Done
        } else {
            StepStatus::Running { detail: "Downloading update".into(), progress: Some(42), request_id: None, ambiguous_start: false }
        };
        self.fleet.run = Some(FleetRun {
            id: "gallery".into(),
            origin: String::new(),
            instance_id: String::new(),
            started_at_ms: 0,
            connected_host: None,
            peers: Vec::new(),
            desktop: Some(DesktopStep {
                version: "2.9.1".into(),
                from_version: Some("2.9.0".into()),
                snapshot: None,
                coordinates_local_host: true,
                local_host_instance: None,
                status,
                started_at_ms: 0,
                install_dispatched: false,
            }),
            skipped: Vec::new(),
        });
        self.fleet.sidebar_open = true;
    }

    pub(crate) fn sidebar_update_open(&self) -> bool {
        self.fleet.sidebar_open
    }

    pub(crate) fn can_preview_update(&self) -> bool {
        self.fleet.run.is_none() && self.update_available()
            && !self.desktop_offer_for_notes().is_some_and(|offer| offer.returning_to_stable)
    }

    pub(crate) fn hover_update_trigger(&mut self, inside: bool) {
        self.fleet.update_trigger_hovered = inside && !self.fleet.sidebar_open;
        if self.fleet.update_trigger_hovered {
            self.open_latest_notes();
        }
    }

    pub(crate) fn hover_update_preview(&mut self, inside: bool) {
        self.fleet.update_preview_hovered = inside && !self.fleet.sidebar_open;
    }

    pub(crate) fn previewing_update(&self) -> bool {
        (self.fleet.update_trigger_hovered || self.fleet.update_preview_hovered)
            && !self.fleet.sidebar_open && self.can_preview_update()
    }

    fn pin_sidebar_update(&mut self) {
        self.fleet.update_trigger_hovered = false;
        self.fleet.update_preview_hovered = false;
        self.fleet.sidebar_open = true;
    }

    pub(crate) fn toggle_sidebar_update_popover(&mut self) {
        if self.fleet.sidebar_open {
            self.close_sidebar_update_popover();
        } else {
            self.pin_sidebar_update();
            self.open_latest_notes();
            if self.fleet.run.is_none() && !self.update_check_pending() {
                // Opening the updates re-checks, so a device that fell behind offers the newest.
                self.discover_updates();
            }
        }
    }

    pub(crate) fn close_sidebar_update_popover(&mut self) -> bool {
        let preview = self.previewing_update();
        self.fleet.update_trigger_hovered = false;
        self.fleet.update_preview_hovered = false;
        if !self.fleet.sidebar_open {
            return preview;
        }
        self.fleet.sidebar_open = false;
        self.client_update_confirm_install = false;
        if self.fleet.run.as_ref().is_some_and(FleetRun::all_done) {
            self.fleet.run = None;
            clear_saved_run(&self.client_update_env.work_dir);
        }
        true
    }

    pub(crate) fn sidebar_ready_version(&self) -> Option<String> {
        if self.fleet.run.is_some() || self.host_reconnecting() || self.delegated_to_local_host() {
            return None;
        }
        match &self.client_update_phase {
            ClientUpdatePhase::Ready { offer, .. } if !offer.returning_to_stable
                && self.local_update_action_allowed(offer) => {
                let plan = self.update_plan();
                (plan.count() == 1 && plan.desktop.as_deref() == Some(offer.version.as_str())
                    && plan.desktop_snapshot == offer.snapshot.as_ref().map(HostSnapshotTarget::from_snapshot))
                    .then(|| offer.display_version())
            },
            _ => None,
        }
    }

    pub(crate) fn sidebar_update_tooltip(&self) -> String {
        if let Some(capsule) = self.sidebar_update_capsule() {
            return capsule.label;
        }
        let plan = self.update_plan();
        let count = plan.count();
        if count > 1 {
            format!("Updates available ({count} devices)")
        } else if count == 1 {
            "Update available".into()
        } else {
            "Updates available".into()
        }
    }

    /// Compact visual indicator state for the sidebar update button beside Settings.
    pub(crate) fn sidebar_update_visual(&self) -> SidebarUpdateVisual {
        if let Some(run) = &self.fleet.run {
            if run.all_done() {
                return SidebarUpdateVisual::Complete;
            }
            if let Some(desktop) = &run.desktop
                && desktop.install_dispatched
                && desktop.status.is_in_flight()
            {
                return SidebarUpdateVisual::Working;
            }
            if let Some(host) = &run.connected_host
                && host.status.is_in_flight()
            {
                let reconnecting = host.disconnected_since_ms.is_some()
                    || self.fleet.host_read_error.as_deref().is_some_and(disconnected);
                let offline_long = self.fleet.offline_long
                    || host
                        .disconnected_since_ms
                        .is_some_and(|t| self_update::now_ms().saturating_sub(t) >= 90_000);
                if offline_long {
                    return SidebarUpdateVisual::Warning;
                }
                if reconnecting {
                    return SidebarUpdateVisual::Working;
                }
                if let StepStatus::Running {
                    progress: Some(pct),
                    ..
                } = &host.status
                {
                    return SidebarUpdateVisual::Progress(*pct);
                }
                return SidebarUpdateVisual::Working;
            }
            if let Some(peer) = run.peers.iter().find(|p| p.status.is_in_flight()) {
                if let StepStatus::Running {
                    progress: Some(pct),
                    ..
                } = &peer.status
                {
                    return SidebarUpdateVisual::Progress(*pct);
                }
                return SidebarUpdateVisual::Working;
            }
            if let Some(desktop) = &run.desktop
                && desktop.status.is_in_flight()
            {
                if let StepStatus::Running {
                    progress: Some(pct),
                    ..
                } = &desktop.status
                {
                    return SidebarUpdateVisual::Progress(*pct);
                }
                return SidebarUpdateVisual::Working;
            }
            if run.has_failures() {
                return SidebarUpdateVisual::Error;
            }
            return SidebarUpdateVisual::Working;
        }

        match &self.client_update_phase {
            ClientUpdatePhase::Downloading { progress, .. } => {
                return SidebarUpdateVisual::Progress(*progress);
            }
            ClientUpdatePhase::Installing { .. } => {
                return SidebarUpdateVisual::Working;
            }
            ClientUpdatePhase::Error {
                context: ErrorContext::Download | ErrorContext::Install,
                ..
            } => {
                return SidebarUpdateVisual::Error;
            }
            _ => {}
        }

        if self.host_reconnecting() {
            return if self.fleet.offline_long {
                SidebarUpdateVisual::Warning
            } else {
                SidebarUpdateVisual::Working
            };
        }

        if self
            .fleet
            .peers
            .iter()
            .any(|p| p.status.as_ref().is_some_and(HostUpdateView::updating))
        {
            return SidebarUpdateVisual::Working;
        }

        SidebarUpdateVisual::Available
    }

    pub(crate) fn sidebar_update_animating(&self) -> bool {
        self.sidebar_update_visible()
            && matches!(self.sidebar_update_visual(), SidebarUpdateVisual::Working)
    }

    pub(crate) fn sidebar_update_capsule(&self) -> Option<SidebarUpdateCapsule> {
        if let Some(run) = &self.fleet.run {
            return Some(self.describe_fleet_run_capsule(run));
        }

        // Surface single-device activity/errors started from Settings › Updates too.
        match &self.client_update_phase {
            ClientUpdatePhase::Downloading { .. } if self.client_update_background => {}
            ClientUpdatePhase::Downloading { progress, .. } => {
                return Some(SidebarUpdateCapsule {
                    tone: SidebarUpdateTone::Default,
                    label: format!("Downloading {progress}%"),
                    action: None,
                });
            }
            ClientUpdatePhase::Installing { .. } => {
                return Some(SidebarUpdateCapsule {
                    tone: SidebarUpdateTone::Default,
                    label: "Restarting…".into(),
                    action: None,
                });
            }
            ClientUpdatePhase::Error {
                context: ErrorContext::Download,
                retained_offer,
                ..
            } => {
                return Some(SidebarUpdateCapsule {
                    tone: SidebarUpdateTone::Error,
                    label: "Desktop download failed".into(),
                    action: Some(if retained_offer.is_some() {
                        SidebarCapsuleAction::Retry
                    } else {
                        SidebarCapsuleAction::Dismiss
                    }),
                });
            }
            ClientUpdatePhase::Error {
                context: ErrorContext::Install,
                retained_staged,
                ..
            } => {
                return Some(SidebarUpdateCapsule {
                    tone: SidebarUpdateTone::Error,
                    label: "Desktop update failed".into(),
                    action: Some(if retained_staged.is_some() {
                        SidebarCapsuleAction::RestartDesktop
                    } else {
                        SidebarCapsuleAction::Dismiss
                    }),
                });
            }
            _ => {}
        }

        if self.host_reconnecting() {
            let label = if self.fleet.offline_long {
                "Host offline · Open Tot there".into()
            } else if self.fleet.host_read_error.as_deref().is_some_and(disconnected) {
                "Host reconnecting…".into()
            } else {
                "Host updating…".into()
            };
            return Some(SidebarUpdateCapsule {
                tone: if self.fleet.offline_long {
                    SidebarUpdateTone::Warning
                } else {
                    SidebarUpdateTone::Default
                },
                label,
                action: None,
            });
        }

        if let Some(peer) = self
            .fleet
            .peers
            .iter()
            .find(|p| p.status.as_ref().is_some_and(HostUpdateView::updating))
        {
            return Some(SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Default,
                label: format!("Updating {}…", peer.label),
                action: None,
            });
        }

        None
    }

    fn describe_fleet_run_capsule(&self, run: &FleetRun) -> SidebarUpdateCapsule {
        if run.all_done() {
            let total = run.total_steps();
            return SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Default,
                label: if total <= 1 {
                    "Update complete".into()
                } else {
                    format!("{total} of {total} updated")
                },
                action: Some(SidebarCapsuleAction::Dismiss),
            };
        }

        // Check active in-flight steps first.
        if let Some(desktop) = &run.desktop
            && desktop.install_dispatched
            && desktop.status.is_in_flight()
        {
            return SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Default,
                label: "Restarting…".into(),
                action: None,
            };
        }

        if let Some(host) = &run.connected_host
            && host.status.is_in_flight()
        {
            let reconnecting = host.disconnected_since_ms.is_some()
                || self.fleet.host_read_error.as_deref().is_some_and(disconnected);
            let offline_long = self.fleet.offline_long
                || host
                    .disconnected_since_ms
                    .is_some_and(|t| self_update::now_ms().saturating_sub(t) >= 90_000);
            let label = if offline_long {
                "Host offline · Open Tot there".into()
            } else if reconnecting {
                "Host reconnecting…".into()
            } else if let StepStatus::Running {
                progress: Some(pct),
                ..
            } = &host.status
            {
                format!("Updating host {pct}%")
            } else {
                "Updating host…".into()
            };
            return SidebarUpdateCapsule {
                tone: if offline_long {
                    SidebarUpdateTone::Warning
                } else {
                    SidebarUpdateTone::Default
                },
                label,
                action: None,
            };
        }

        if run.peers.iter().any(|p| p.status.is_in_flight()) {
            let total = run.total_steps();
            let done = run.done_steps();
            let any_reconnecting = run
                .peers
                .iter()
                .any(|p| p.status.is_in_flight() && p.disconnected_since_ms.is_some());
            let label = if total > 1 {
                format!("{done} of {total} updated")
            } else if any_reconnecting {
                "Peer reconnecting…".into()
            } else {
                format!(
                    "Updating {}…",
                    run.peers
                        .first()
                        .map_or("linked host", |p| p.target.name.as_str())
                )
            };
            return SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Default,
                label,
                action: None,
            };
        }

        if let Some(desktop) = &run.desktop
            && let StepStatus::Running { progress, .. } = &desktop.status
        {
            return SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Default,
                label: match progress {
                    Some(pct) => format!("Downloading {pct}%"),
                    None => "Downloading…".into(),
                },
                action: None,
            };
        }

        if run.has_failures() {
            let mut failed_names: Vec<&str> = Vec::new();
            let local_combined = run.desktop.as_ref().is_some_and(|d| d.coordinates_local_host);
            if !local_combined
                && let Some(host) = &run.connected_host
                && host.status.is_failed()
            {
                failed_names.push(&host.target.name);
            }
            for peer in &run.peers {
                if peer.status.is_failed() {
                    failed_names.push(&peer.target.name);
                }
            }
            if let Some(desktop) = &run.desktop
                && desktop.status.is_failed()
            {
                failed_names.push(if local_combined {
                    "This desktop & host"
                } else {
                    "This desktop"
                });
            }
            let label = if failed_names.len() == 1 {
                format!("{} failed", failed_names[0])
            } else {
                format!("{} updates failed", failed_names.len().max(1))
            };
            let action = if self.can_retry_fleet_run(run) {
                Some(SidebarCapsuleAction::Retry)
            } else {
                Some(SidebarCapsuleAction::Dismiss)
            };
            return SidebarUpdateCapsule {
                tone: SidebarUpdateTone::Error,
                label,
                action,
            };
        }

        let total = run.total_steps();
        let done = run.done_steps();
        SidebarUpdateCapsule {
            tone: SidebarUpdateTone::Default,
            label: if total > 1 {
                format!("{done} of {total} updated")
            } else {
                "Updating…".into()
            },
            action: None,
        }
    }

    fn discover_updates(&mut self) {
        if self.fleet.discovery.is_pending() || self.update_check_pending() || self.fleet_busy() {
            return;
        }
        let desktop = !matches!(
            self.client_update_env.platform,
            self_update::TargetPlatform::Unsupported(_)
        ) && matches!(
            self.client_update_phase,
            ClientUpdatePhase::Idle
                | ClientUpdatePhase::Current { .. }
                | ClientUpdatePhase::Available { .. }
                | ClientUpdatePhase::Ready { .. }
                | ClientUpdatePhase::Error {
                    context: ErrorContext::Check,
                    ..
                }
        );
        if desktop {
            self.start_desktop_check(false);
        }
        let client = self.client.clone();
        self.fleet.discovery.request((), move |_| client.fetch_updates());
        self.request_update_policy();
        self.read_peers();
    }

    pub(super) fn apply_background_desktop_check(&mut self, result: Result<Option<ClientUpdateOffer>, String>) {
        // Only a settled phase takes a background answer; a check, download or install the
        // user started keeps its own state, and background failures stay quiet.
        let settled = matches!(
            self.client_update_phase,
            ClientUpdatePhase::Idle
                | ClientUpdatePhase::Current { .. }
                | ClientUpdatePhase::Error {
                    context: ErrorContext::Check,
                    ..
                }
        );
        // A device that fell behind replaces a stale offer or staged update with the newest one.
        let stale = match (&self.client_update_phase, &result) {
            (ClientUpdatePhase::Available { offer: old, .. }, Ok(Some(offer))) => !old.same_target(offer),
            (ClientUpdatePhase::Ready { offer: old, staged }, Ok(Some(offer)))
                if !old.same_target(offer) && self.fleet.run.is_none() && !self.client_update_confirm_install =>
            {
                let _ = std::fs::remove_dir_all(&staged.stage_dir);
                true
            }
            _ => false,
        };
        let settled = settled || stale;
        match result {
            Ok(Some(offer)) if settled => {
                // A regular release downloads and verifies in the background, so the user only
                // sees Restart to update. The local owner may unpack the bundled
                // host here, but only explicit confirmation starts the handoff.
                let background = offer.snapshot.is_none() && !offer.returning_to_stable
                    && self.client_update_env.manual_reason.is_none()
                    && self.desktop_update_channel != super::snapshot_updates::UpdateChannel::Latest
                    && !self.delegated_to_local_host()
                    && !self.updates_data.as_ref().and_then(|d| d.host_update.as_ref())
                        .is_some_and(|host| host.updating() || host.preparation().is_some())
                    && !self.update_controls_locked();
                if background {
                    self.begin_client_update_download(offer);
                    self.client_update_background = true;
                } else {
                    self.client_update_phase = ClientUpdatePhase::Available {
                        offer,
                        checked_at_ms: self_update::now_ms(),
                    };
                }
                self.open_latest_notes();
            }
            Ok(None) if matches!(self.client_update_phase, ClientUpdatePhase::Idle) => {
                self.client_update_phase = ClientUpdatePhase::Current {
                    checked_at_ms: self_update::now_ms(),
                };
            }
            _ => {}
        }
    }

    pub(super) fn update_plan(&self) -> Plan {
        use ClientUpdatePhase::*;
        let mut skipped = Vec::new();
        let delegated_local = self.delegated_to_local_host()
            && self
                .updates_data
                .as_ref()
                .and_then(|d| d.host_update.as_ref())
                .is_some_and(|v| v.available);
        let mut desktop_snapshot = None;
        let desktop = if delegated_local {
            // A background hosting desktop on this exact computer owns updating both host & app.
            None
        } else {
            match &self.client_update_phase {
                Available { offer, .. } | Downloading { offer, .. } | Ready { offer, .. }
                    if self.scopes().can_read && !offer.returning_to_stable => {
                    if let Some(reason) = &self.client_update_env.manual_reason {
                        skipped.push(SkippedTarget {
                            name: "This desktop".into(),
                            version: Some(offer.version.clone()),
                            reason: reason.clone(),
                        });
                        None
                    } else {
                        desktop_snapshot = offer.snapshot.as_ref().map(HostSnapshotTarget::from_snapshot);
                        Some(offer.version.clone())
                    }
                }
                _ => None,
            }
        };

        let local_hosted = self.coordinates_local_host();
        let host_name = self.host_display_name();
        let mut hosts = Vec::new();
        let mut in_progress_host = None;
        let mut local_host_target = None;

        // A hosting desktop and its bundled host share one install.
        if let Some(data) = &self.updates_data
            && let Some(view) = &data.host_update
        {
            let next_ver = if view.uses_latest() {
                view.latest_offer.as_ref().map(|offer| &offer.version)
            } else {
                data.checked_release().filter(|r| r.available).and_then(|r| r.version.as_ref())
            };

            if local_hosted && let Some(dver) = &desktop {
                // Coordinated local desktop + bundled host update via `install_local`.
                // Never add to `plan.hosts` so we never race `install_local` with POST /api/host-app-update.
                let inst = if !view.instance_id.is_empty() {
                    view.instance_id.clone()
                } else {
                    self.client.instance_id().to_owned()
                };
                local_host_target = Some(Target {
                    peer: None,
                    instance: inst,
                    name: host_name.clone(),
                    version: dver.clone(),
                    snapshot: desktop_snapshot.clone(),
                    from_version: (!view.backend_version.is_empty()).then(|| view.display_version()),
                });
            } else if view.updating() {
                if let Some(req) = &view.request {
                    in_progress_host = Some((
                        Target {
                            peer: None,
                            instance: view.instance_id.clone(),
                            name: host_name.clone(),
                            version: req.version.clone(),
                            snapshot: req.snapshot(),
                            from_version: (!view.backend_version.is_empty()).then(|| view.display_version()),
                        },
                        (!req.id.is_empty()).then(|| req.id.clone()),
                    ));
                }
            } else if let Some(reason) = view.latest_unavailable() {
                skipped.push(SkippedTarget {
                    name: host_name.clone(),
                    version: None,
                    reason,
                });
            } else if let Some(version) = next_ver
                && (view.latest_offer.is_some() || view.needs_release(version))
            {
                if !self.scopes().can_manage_limits {
                    skipped.push(SkippedTarget {
                        name: host_name.clone(),
                        version: Some(version.clone()),
                        reason: "Read-only access. Update from a full-control device or on the hosting computer.".into(),
                    });
                } else if self.fleet.host_read_error.is_some() {
                    skipped.push(SkippedTarget {
                        name: host_name.clone(),
                        version: Some(version.clone()),
                        reason: "Connection interrupted. Wait for it to reconnect.".into(),
                    });
                } else if !view.available {
                    skipped.push(SkippedTarget {
                        name: host_name.clone(),
                        version: Some(version.clone()),
                        reason: "No remote update controller running. Open Tot on the hosting computer to update it.".into(),
                    });
                } else {
                    hosts.push(Target {
                        peer: None,
                        instance: view.instance_id.clone(),
                        name: host_name.clone(),
                        version: version.clone(),
                        snapshot: view.latest_offer.clone(),
                        from_version: (!view.backend_version.is_empty()).then(|| view.display_version()),
                    });
                }
            }
        } else if local_hosted && let Some(dver) = &desktop {
            let inst = self.client.instance_id().to_owned();
            if !inst.is_empty() {
                local_host_target = Some(Target {
                    peer: None,
                    instance: inst,
                    name: host_name.clone(),
                    version: dver.clone(),
                    snapshot: desktop_snapshot.clone(),
                    from_version: None,
                });
            }
        }

        if self.scopes().can_manage_limits {
            if let Some(err) = &self.fleet.peers_error {
                skipped.push(SkippedTarget {
                    name: "Linked computers".into(),
                    version: None,
                    reason: err.clone(),
                });
            } else {
                for peer in &self.fleet.peers {
                    if let Some(err) = &peer.error {
                        skipped.push(SkippedTarget {
                            name: peer.label.clone(),
                            version: peer.version.clone(),
                            reason: err.clone(),
                        });
                        continue;
                    }
                    let Some(view) = &peer.status else { continue };
                    if view.updating() {
                        skipped.push(SkippedTarget {
                            name: peer.label.clone(),
                            version: view.request.as_ref().map(|r| r.version.clone()),
                            reason: "Already updating.".into(),
                        });
                        continue;
                    }
                    if let Some(reason) = view.latest_unavailable() {
                        skipped.push(SkippedTarget { name: peer.label.clone(), version: None, reason });
                        continue;
                    }
                    let version = if view.uses_latest() {
                        view.latest_offer.as_ref().map(|offer| &offer.version)
                    } else { peer.version.as_ref() };
                    let Some(version) = version else { continue };
                    if view.latest_offer.is_none() && !view.needs_release(version) {
                        continue;
                    }
                    if !peer.control {
                        skipped.push(SkippedTarget {
                            name: peer.label.clone(),
                            version: Some(version.clone()),
                            reason: "Read-only link. Pair with full control or update on that computer.".into(),
                        });
                    } else if !view.available {
                        skipped.push(SkippedTarget {
                            name: peer.label.clone(),
                            version: Some(version.clone()),
                            reason: format!(
                                "No remote update controller running. Open Tot on {} to update it.",
                                peer.label
                            ),
                        });
                    } else {
                        hosts.push(Target {
                            peer: Some(peer.id.clone()),
                            instance: view.instance_id.clone(),
                            name: peer.label.clone(),
                            version: version.clone(),
                            snapshot: view.latest_offer.clone(),
                            from_version: (!view.backend_version.is_empty()).then(|| view.display_version()),
                        });
                    }
                }
            }
        }

        Plan {
            desktop,
            desktop_snapshot,
            hosts,
            in_progress_host,
            local_host_target,
            skipped,
        }
    }

    pub(super) fn fleet_busy(&self) -> bool {
        self.fleet.run.as_ref().is_some_and(FleetRun::is_active)
            || self.fleet.host_start.is_pending()
            || self.fleet.peer_starts.is_pending()
            || self.preparation_request_pending()
    }

    pub(super) fn preparation_request_pending(&self) -> bool {
        self.fleet.stage_ops.is_pending()
    }

    fn target_view(&self, target: &Target) -> Option<&HostUpdateView> {
        match &target.peer {
            Some(id) => self.fleet.peers.iter().find(|p| &p.id == id && p.error.is_none())?.status.as_ref(),
            None if self.fleet.host_read_error.is_none() => self.updates_data.as_ref()?.host_update.as_ref(),
            None => None,
        }.filter(|v| v.instance_id == target.instance)
    }

    pub(super) fn can_prepare_target(&self, target: &Target) -> bool {
        self.target_view(target).is_some_and(|v| v.available && v.staging && !v.updating()
            && v.preparation().is_none()
            && if let Some(snapshot) = &target.snapshot {
                v.channel.as_deref() == Some("latest") && v.latest_offer.as_ref() == Some(snapshot)
            } else {
                !v.uses_latest()
                    && v.app_version.as_deref().is_some_and(|app| self_update::is_newer_version(&target.version, app))
                    && (v.backend_version == target.version || self_update::is_newer_version(&target.version, &v.backend_version))
            })
    }

    pub(super) fn can_prepare_fleet(&self, plan: &Plan) -> bool {
        self.can_prepare_desktop(plan) || plan.hosts.iter().any(|t| self.can_prepare_target(t))
    }

    pub(super) fn can_prepare_desktop(&self, plan: &Plan) -> bool {
        plan.desktop.is_some() && matches!(self.client_update_phase, ClientUpdatePhase::Available { .. })
    }

    pub(super) fn waiting_for_preparation(&self, plan: &Plan) -> bool {
        plan.hosts.iter().any(|t| self.target_view(t).and_then(HostUpdateView::preparation)
            .is_some_and(|r| r.phase != "prepared" || !t.matches_request(r)))
    }

    pub(super) fn prepare_fleet(&mut self, selected: Option<Target>) {
        if self.fleet_busy() || self.update_check_pending() || self.fleet.confirm.is_some()
            || self.client_update_confirm_install
        {
            return;
        }
        let plan = self.update_plan();
        let prepare_desktop = selected.is_none() && self.can_prepare_desktop(&plan);
        let requests: Vec<_> = plan.hosts.into_iter()
            .filter(|t| selected.as_ref().is_none_or(|selected| selected == t) && self.can_prepare_target(t))
            .map(|t| (t, "prepare", None))
            .collect();
        self.request_preparations(requests);
        if prepare_desktop {
            self.check_before_client_update_download(true);
        }
    }

    pub(super) fn cancel_host_preparation(&mut self, target: Target, id: String) {
        if self.fleet_busy() || !self.scopes().can_manage_limits {
            return;
        }
        if self.target_view(&target).and_then(HostUpdateView::preparation)
            .is_some_and(|r| r.id == id && target.matches_request(r))
        {
            self.request_preparations(vec![(target, "cancel", Some(id))]);
        }
    }

    fn request_preparations(&mut self, requests: Vec<(Target, &'static str, Option<String>)>) {
        if requests.is_empty() { return; }
        self.fleet.feedback = None;
        let client = self.client.clone();
        self.fleet.stage_ops.request((), move |_| parallel_targets(requests, |(target, action, id)| {
            let result = client.stage_host_update(&target, action, id.as_deref());
            (target, result)
        }));
        self.fleet.next = 0.;
    }

    pub(crate) fn confirm_sidebar_fleet_update(&mut self) {
        if self.update_check_pending() || self.update_controls_locked() {
            return;
        }
        let plan = self.update_plan();
        if plan.count() == 0 || self.waiting_for_preparation(&plan) {
            self.fleet.feedback = Some(PLAN_CHANGED.into());
            return;
        }
        self.start_fleet_run(plan);
    }

    pub(super) fn confirm_plan(&mut self) {
        if self.update_check_pending() {
            return;
        }
        let Some(plan) = self.fleet.confirm.take() else {
            return;
        };
        self.start_checked_plan(plan);
    }

    pub(super) fn install_host_update(&mut self, target: Target, receipt: Option<&str>) {
        if self.update_check_pending() || self.update_controls_locked() { return; }
        // Never turn a stale Install click into a fresh download or commit a replacement.
        if !self.target_view(&target).is_some_and(|view| match receipt {
            Some(id) => view.prepared_id(&target).as_deref() == Some(id),
            None => !view.staging && view.preparation().is_none(),
        }) {
            self.fleet.feedback = Some(PLAN_CHANGED.into());
            return;
        }
        self.start_checked_plan(Plan { hosts: vec![target], ..Default::default() });
    }

    fn start_checked_plan(&mut self, plan: Plan) {
        let current = self.update_plan();
        if self.update_controls_locked()
            || plan.count() == 0
            || self.waiting_for_preparation(&plan)
            || !plan.hosts.iter().all(|t| current.hosts.contains(t))
            || (plan.desktop.is_some() && (plan.desktop != current.desktop || plan.desktop_snapshot != current.desktop_snapshot
                || plan.local_host_target != current.local_host_target))
        {
            self.fleet.feedback = Some(PLAN_CHANGED.into());
            return;
        }
        let merged = Plan {
            desktop: plan.desktop,
            desktop_snapshot: plan.desktop_snapshot,
            hosts: plan.hosts,
            in_progress_host: current.in_progress_host,
            local_host_target: current.local_host_target,
            skipped: current.skipped,
        };
        self.start_fleet_run(merged);
    }

    fn start_fleet_run(&mut self, plan: Plan) {
        if self.update_controls_locked() || plan.count() == 0 {
            return;
        }
        self.fleet.feedback = None;
        self.fleet.confirm = None;
        self.client_update_confirm_install = false;

        let now_ms = self_update::now_ms();
        let local_hosted = self.coordinates_local_host();

        let mut connected_host = plan
            .hosts
            .iter()
            .find(|t| t.peer.is_none())
            .cloned()
            .map(|target| HostStep {
                prepared_request: self.target_view(&target).and_then(|v| v.prepared_id(&target)),
                target,
                status: StepStatus::Waiting,
                started_at_ms: now_ms,
                disconnected_since_ms: None,
                dispatched: false,
            });

        let peers: Vec<HostStep> = plan
            .hosts
            .iter()
            .filter(|t| t.peer.is_some())
            .cloned()
            .map(|target| HostStep {
                prepared_request: self.target_view(&target).and_then(|v| v.prepared_id(&target)),
                target,
                status: StepStatus::Waiting,
                started_at_ms: now_ms,
                disconnected_since_ms: None,
                dispatched: false,
            })
            .collect();

        // If the connected host is ALREADY updating (e.g., started from iPhone) and we are about
        // to update peers or this paired desktop, wait for its verified recovery first without
        // issuing a duplicate start!
        if connected_host.is_none()
            && !(local_hosted && plan.desktop.is_some())
            && let Some((target, req_id)) = plan.in_progress_host
        {
            connected_host = Some(HostStep {
                prepared_request: None,
                target,
                status: StepStatus::Running {
                    detail: "Waiting for host update to finish…".into(),
                    progress: None,
                    request_id: req_id,
                    ambiguous_start: false,
                },
                started_at_ms: now_ms,
                disconnected_since_ms: None,
                dispatched: true,
            });
        }

        let desktop = plan.desktop.map(|version| DesktopStep {
            version,
            snapshot: plan.desktop_snapshot,
            from_version: Some(self.client_update_env.app_version.clone()),
            coordinates_local_host: local_hosted,
            local_host_instance: plan.local_host_target.as_ref().map(|t| t.instance.clone()),
            status: StepStatus::Waiting,
            started_at_ms: now_ms,
            install_dispatched: false,
        });

        let instance_id = if !self.client.instance_id().is_empty() {
            self.client.instance_id().to_owned()
        } else {
            self.updates_data
                .as_ref()
                .and_then(|d| d.host_update.as_ref())
                .map(|v| v.instance_id.clone())
                .unwrap_or_default()
        };

        let run = FleetRun {
            id: uuid::Uuid::new_v4().to_string(),
            origin: self.client.origin_str(),
            instance_id,
            started_at_ms: now_ms,
            connected_host,
            peers,
            desktop,
            skipped: plan.skipped,
        };
        persist_saved_run(&self.client_update_env.work_dir, &run);
        self.fleet.run = Some(run);
        self.fleet.next = 0.;
        self.advance_fleet_run(now_ms);
    }

    pub(super) fn can_retry_fleet_run(&self, run: &FleetRun) -> bool {
        if run.is_active() {
            return false;
        }
        if run.connected_host_blocked() || run.peers_have_failure() {
            return true;
        }
        if let Some(desktop) = &run.desktop
            && desktop.status.is_failed()
        {
            return self.client_update_env.manual_reason.is_none()
                && matches!(
                    &self.client_update_phase,
                    ClientUpdatePhase::Available { offer, .. }
                    | ClientUpdatePhase::Ready { offer, .. }
                        if desktop.matches_offer(offer)
                )
                || matches!(
                    &self.client_update_phase,
                    ClientUpdatePhase::Error {
                        retained_offer: Some(offer),
                        ..
                    } if desktop.matches_offer(offer)
                );
        }
        false
    }

    pub(crate) fn retry_failed_fleet_updates(&mut self) {
        if self.update_check_pending() || self.update_controls_locked() {
            return;
        }
        let now_ms = self_update::now_ms();
        let current_host = self.updates_data.as_ref().and_then(|d| d.host_update.clone());
        let current_peers = self.fleet.peers.clone();
        let app_version = self.client_update_env.app_version.clone();

        let Some(run) = self.fleet.run.as_mut() else {
            return;
        };
        if run.is_active() {
            return;
        }

        let mut retried = false;

        let local_coordinated = run.desktop.as_ref().is_some_and(|d| d.coordinates_local_host);
        if let Some(host) = &mut run.connected_host
            && host.status.is_failed()
        {
            // Never duplicate-start a host that already recovered to the intended version.
            if let Some(view) = &current_host
                && matches!(
                    evaluate_host_view(view, &host.target, None, false),
                    HostEval::Recovered
                )
            {
                host.status = StepStatus::Done;
            } else if local_coordinated {
                // Locally-hosted recovery check: re-poll without sending POST /api/host-app-update.
                host.status = StepStatus::Running {
                    detail: "Checking host recovery…".into(),
                    progress: None,
                    request_id: None,
                    ambiguous_start: false,
                };
                host.dispatched = true;
                host.started_at_ms = now_ms;
                host.disconnected_since_ms = None;
            } else {
                host.prepared_request = current_host.as_ref().and_then(|view| view.prepared_id(&host.target));
                host.status = StepStatus::Waiting;
                host.dispatched = false;
                host.started_at_ms = now_ms;
                host.disconnected_since_ms = None;
            }
            retried = true;
        }

        for peer in &mut run.peers {
            if !peer.status.is_failed() {
                continue;
            }
            let live_view = peer
                .target
                .peer
                .as_ref()
                .and_then(|id| current_peers.iter().find(|p| &p.id == id))
                .and_then(|p| p.status.as_ref());
            if let Some(view) = live_view
                && matches!(
                    evaluate_host_view(view, &peer.target, None, false),
                    HostEval::Recovered
                )
            {
                peer.status = StepStatus::Done;
            } else {
                peer.prepared_request = live_view.and_then(|view| view.prepared_id(&peer.target));
                peer.status = StepStatus::Waiting;
                peer.dispatched = false;
                peer.started_at_ms = now_ms;
                peer.disconnected_since_ms = None;
            }
            retried = true;
        }

        if let Some(desktop) = &mut run.desktop
            && desktop.status.is_failed()
        {
            if desktop.matches_running(&app_version) {
                desktop.status = StepStatus::Done;
                retried = true;
            } else if self.client_update_env.manual_reason.is_none() {
                let can_retry_desktop = matches!(
                    &self.client_update_phase,
                    ClientUpdatePhase::Available { offer, .. }
                    | ClientUpdatePhase::Ready { offer, .. }
                        if desktop.matches_offer(offer)
                ) || matches!(
                    &self.client_update_phase,
                    ClientUpdatePhase::Error {
                        retained_offer: Some(offer),
                        ..
                    } if desktop.matches_offer(offer)
                );
                if can_retry_desktop {
                    desktop.status = StepStatus::Waiting;
                    desktop.install_dispatched = false;
                    desktop.started_at_ms = now_ms;
                    retried = true;
                }
            }
        }

        if retried {
            persist_saved_run(&self.client_update_env.work_dir, run);
            self.fleet.next = 0.;
            self.advance_fleet_run(now_ms);
        }
    }

    pub(crate) fn restart_ready_desktop_from_fleet(&mut self) {
        let Some(desktop) = self
            .fleet
            .run
            .as_ref()
            .filter(|r| r.can_install_desktop())
            .and_then(|r| r.desktop.as_ref())
            .filter(|d| !d.install_dispatched)
        else {
            return;
        };
        let ready = matches!(
            &self.client_update_phase,
            ClientUpdatePhase::Ready { offer, staged } if desktop.matches_offer(offer) && desktop.matches_staged(staged)
        ) || matches!(
            &self.client_update_phase,
            ClientUpdatePhase::Error {
                context: ErrorContext::Install,
                retained_staged: Some(staged),
                retained_offer: Some(offer),
                ..
            } if desktop.matches_offer(offer) && desktop.matches_staged(staged)
        );
        if !ready {
            return;
        }
        self.trigger_fleet_desktop_install();
    }

    pub(crate) fn dismiss_fleet_run(&mut self) {
        if self.fleet_busy() {
            return;
        }
        self.fleet.run = None;
        self.fleet.feedback = None;
        clear_saved_run(&self.client_update_env.work_dir);
    }

    fn trigger_fleet_desktop_install(&mut self) {
        let now_ms = self_update::now_ms();
        let Some(run) = self.fleet.run.as_mut() else {
            return;
        };
        let Some(desktop) = run.desktop.as_mut() else {
            return;
        };
        if desktop.install_dispatched {
            return;
        }
        desktop.install_dispatched = true;
        desktop.started_at_ms = now_ms;
        desktop.status = StepStatus::Running {
            detail: if desktop.coordinates_local_host {
                "Updating host and restarting…".into()
            } else {
                "Restarting…".into()
            },
            progress: None,
            request_id: None,
            ambiguous_start: false,
        };
        // In locally-hosted mode, add a post-restart connected_host recovery verifier (with
        // `dispatched: true`, so it NEVER issues POST /api/host-app-update) before persisting!
        if desktop.coordinates_local_host && run.connected_host.is_none() {
            let instance = desktop
                .local_host_instance
                .clone()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| run.instance_id.clone());
            run.connected_host = Some(HostStep {
                prepared_request: None,
                target: Target {
                    peer: None,
                    instance,
                    name: "Hosting computer".into(),
                    version: desktop.version.clone(),
                    snapshot: desktop.snapshot.clone(),
                    from_version: desktop.from_version.clone(),
                },
                status: StepStatus::Running {
                    detail: "Waiting for host to recover…".into(),
                    progress: None,
                    request_id: None,
                    ambiguous_start: false,
                },
                started_at_ms: now_ms,
                disconnected_since_ms: None,
                dispatched: true,
            });
        }
        if !persist_saved_run(&self.client_update_env.work_dir, run) {
            if let Some(desktop) = &mut run.desktop {
                desktop.status = StepStatus::Failed("Couldn't save update progress before restarting. Try again.".into());
                desktop.install_dispatched = false;
                if desktop.coordinates_local_host {
                    run.connected_host = None;
                }
            }
            return;
        }

        self.confirm_client_update_install();

        // If confirmation failed before restart (for example, the stage was lost),
        // reflect it immediately and remove the saved run file so it won't fire on a future launch.
        if let ClientUpdatePhase::Error {
            context: ErrorContext::Download | ErrorContext::Install,
            message,
            ..
        } = &self.client_update_phase
        {
            let msg = message.clone();
            if let Some(run) = self.fleet.run.as_mut()
                && let Some(desktop) = run.desktop.as_mut() {
                    desktop.status = StepStatus::Failed(msg);
                    desktop.install_dispatched = false;
                    if desktop.coordinates_local_host {
                        run.connected_host = None;
                    }
                }
            clear_saved_run(&self.client_update_env.work_dir);
        }
    }

    fn advance_fleet_run(&mut self, now_ms: u64) -> bool {
        let mut changed = false;
        let can_start_download = !self.update_check_pending();

        // 1. Sync desktop phase changes from `self.client_update_phase` into `run.desktop`.
        let mut desktop_failed_sync = false;
        let mut request_download = false;
        let mut trigger_install = false;
        let mut dispatch_host = None;
        let mut dispatch_peers = Vec::new();
        let mut persist_needed = false;
        let mut clear_saved_needed = false;

        if let Some(run) = self.fleet.run.as_mut() {
            if let Some(desktop) = run.desktop.as_mut()
                && !desktop.status.is_terminal()
            {
                match &self.client_update_phase {
                    ClientUpdatePhase::Downloading {
                        offer,
                        progress,
                        stage,
                    } if desktop.matches_offer(offer) => {
                        let next = StepStatus::Running {
                            detail: match stage {
                                self_update::DownloadStage::WaitingForProviderSession => "Preparing…",
                                _ => stage.label(),
                            }.to_owned(),
                            progress: (*stage != self_update::DownloadStage::WaitingForProviderSession).then_some(*progress),
                            request_id: None,
                            ambiguous_start: false,
                        };
                        if desktop.status != next {
                            desktop.status = next;
                            changed = true;
                        }
                    }
                    ClientUpdatePhase::Error {
                        context: ErrorContext::Download | ErrorContext::Install,
                        message,
                        ..
                    } => {
                        desktop.status = StepStatus::Failed(message.clone());
                        if desktop.install_dispatched {
                            desktop.install_dispatched = false;
                            desktop_failed_sync = true;
                            if desktop.coordinates_local_host {
                                run.connected_host = None;
                            }
                        }
                        changed = true;
                        persist_needed = !desktop_failed_sync;
                        clear_saved_needed = desktop_failed_sync;
                    }
                    ClientUpdatePhase::Ready { offer, staged } if desktop.matches_offer(offer) && desktop.matches_staged(staged)
                        && !desktop.install_dispatched
                            && matches!(desktop.status, StepStatus::Running { .. })
                        => {
                            desktop.status = StepStatus::Waiting;
                            changed = true;
                        }
                    _ => {}
                }
            }

            let desktop_ready = run.desktop.as_ref().is_none_or(|d| d.status.is_done()
                || matches!(&self.client_update_phase,
                    ClientUpdatePhase::Ready { offer, staged } if d.matches_offer(offer) && d.matches_staged(staged)));

            if let Some(desktop) = run.desktop.as_mut()
                && matches!(desktop.status, StepStatus::Waiting)
                && !desktop.install_dispatched
                && can_start_download
                && matches!(&self.client_update_phase,
                    ClientUpdatePhase::Available { offer, .. }
                    | ClientUpdatePhase::Error { context: ErrorContext::Download, retained_offer: Some(offer), .. }
                    if desktop.matches_offer(offer))
            {
                desktop.status = StepStatus::Running {
                    detail: "Preparing download…".into(),
                    progress: None,
                    request_id: None,
                    ambiguous_start: false,
                };
                request_download = true;
                changed = true;
            }

            // A local install persists a host recovery step across relaunch.
            // Both host paths must verify recovery before dispatching linked installs.
            if run.can_start_linked() && !self.fleet.peer_starts.is_pending() {
                for peer in &mut run.peers {
                    if matches!(peer.status, StepStatus::Waiting) && !peer.dispatched {
                        peer.dispatched = true;
                        peer.status = StepStatus::Starting;
                        peer.started_at_ms = now_ms;
                        peer.disconnected_since_ms = None;
                        dispatch_peers.push((peer.target.clone(), peer.prepared_request.clone()));
                    }
                }
                changed |= !dispatch_peers.is_empty();
                persist_needed |= !dispatch_peers.is_empty();
            }

            if desktop_ready {
                if let Some(host) = run.connected_host.as_mut()
                    && matches!(host.status, StepStatus::Waiting)
                    && !host.dispatched
                    && !self.fleet.host_start.is_pending()
                {
                    host.dispatched = true;
                    host.status = StepStatus::Starting;
                    host.started_at_ms = now_ms;
                    host.disconnected_since_ms = None;
                    dispatch_host = Some((host.target.clone(), host.prepared_request.clone()));
                    changed = true;
                    persist_needed = true;
                }

                trigger_install = run.can_install_desktop() && run.desktop.as_ref().is_some_and(|d|
                    !d.install_dispatched && !d.status.is_terminal()
                    && matches!(&self.client_update_phase,
                        ClientUpdatePhase::Ready { offer, staged } if d.matches_offer(offer) && d.matches_staged(staged)));
            }

            if run.all_done() {
                clear_saved_needed = true;
                persist_needed = false;
            }
        }

        if clear_saved_needed {
            clear_saved_run(&self.client_update_env.work_dir);
        } else if persist_needed && let Some(run) = &self.fleet.run {
            persist_saved_run(&self.client_update_env.work_dir, run);
        }

        if let Some((target, prepared)) = dispatch_host {
            let client = self.client.clone();
            self.fleet.host_start.request((), move |_| {
                let result = client.install_fleet_target(&target, prepared.as_deref());
                (target, result)
            });
            self.fleet.next = 0.;
        }

        if !dispatch_peers.is_empty() {
            let client = self.client.clone();
            self.fleet.peer_starts.request((), move |_| parallel_targets(dispatch_peers, |(target, prepared)| {
                let result = client.install_fleet_target(&target, prepared.as_deref());
                (target, result)
            }));
            self.fleet.next = 0.;
        }

        if request_download {
            self.check_before_client_update_download(true);
        }

        if trigger_install {
            self.trigger_fleet_desktop_install();
            changed = true;
        }

        changed
    }

    fn apply_host_view_to_run(&mut self, view: &HostUpdateView, now_ms: u64) -> bool {
        let Some(run) = self.fleet.run.as_mut() else {
            return false;
        };
        let Some(host) = run.connected_host.as_mut() else {
            return false;
        };
        let StepStatus::Running {
            request_id,
            ambiguous_start,
            ..
        } = &host.status
        else {
            return false;
        };
        let req_id = request_id.clone();
        let ambiguous = *ambiguous_start;
        host.disconnected_since_ms = None;

        let next = match evaluate_host_view(view, &host.target, req_id.as_deref(), ambiguous) {
            HostEval::Recovered => StepStatus::Done,
            HostEval::StillRunning {
                detail,
                progress,
                request_id,
                ambiguous_start,
            } => StepStatus::Running {
                detail,
                progress,
                request_id,
                ambiguous_start,
            },
            HostEval::Failed(msg) => StepStatus::Failed(msg),
        };
        if host.status == next {
            return false;
        }
        host.status = next;
        if host.status.is_done() {
            host.started_at_ms = now_ms;
        }
        persist_saved_run(&self.client_update_env.work_dir, run);
        true
    }

    fn apply_host_error_to_run(&mut self, error: &str, now_ms: u64) -> bool {
        let timeout_ms = self.recovery_timeout_ms();
        let Some(run) = self.fleet.run.as_mut() else {
            return false;
        };
        let Some(host) = run.connected_host.as_mut() else {
            return false;
        };
        let StepStatus::Running {
            request_id,
            ambiguous_start,
            ..
        } = &host.status
        else {
            return false;
        };

        if disconnected(error) {
            let since = *host.disconnected_since_ms.get_or_insert(now_ms);
            if now_ms.saturating_sub(since) >= timeout_ms
                || now_ms.saturating_sub(host.started_at_ms) >= timeout_ms
            {
                host.status = StepStatus::Failed(
                    "Timed out waiting for the hosting computer to finish updating.".into(),
                );
                persist_saved_run(&self.client_update_env.work_dir, run);
                return true;
            }
            let detail = if now_ms.saturating_sub(since) >= 90_000 {
                "Host is offline. Open Tot on the hosting computer to reconnect.".to_owned()
            } else {
                "Reconnecting…".to_owned()
            };
            let next = StepStatus::Running {
                detail,
                progress: None,
                request_id: request_id.clone(),
                ambiguous_start: *ambiguous_start,
            };
            if host.status != next {
                host.status = next;
                return true;
            }
            return false;
        }

        // Non-disconnect error (e.g., host identity changed, 403/401) -> fail immediately!
        host.status = StepStatus::Failed(error.to_owned());
        persist_saved_run(&self.client_update_env.work_dir, run);
        true
    }

    fn apply_peers_to_run(&mut self, peers: &[Peer], now_ms: u64) -> bool {
        let timeout_ms = self.recovery_timeout_ms();
        let Some(run) = self.fleet.run.as_mut() else {
            return false;
        };
        let mut changed = false;
        for step in &mut run.peers {
            let StepStatus::Running {
                request_id,
                ambiguous_start,
                ..
            } = &step.status
            else {
                continue;
            };
            let req_id = request_id.clone();
            let ambiguous = *ambiguous_start;
            let Some(peer_id) = step.target.peer.as_deref() else {
                continue;
            };
            let Some(peer) = peers.iter().find(|p| p.id == peer_id) else {
                step.status = StepStatus::Failed("Linked computer was removed.".into());
                changed = true;
                continue;
            };
            if let Some(err) = &peer.error {
                if peer_requires_repair(err) {
                    step.status = StepStatus::Failed(err.clone());
                    changed = true;
                    continue;
                }
                let since = *step.disconnected_since_ms.get_or_insert(now_ms);
                if now_ms.saturating_sub(since) >= timeout_ms
                    || now_ms.saturating_sub(step.started_at_ms) >= timeout_ms
                {
                    step.status = StepStatus::Failed(format!(
                        "Timed out waiting for {} to finish updating.",
                        step.target.name
                    ));
                    changed = true;
                } else {
                    let next = StepStatus::Running {
                        detail: "Reconnecting…".into(),
                        progress: None,
                        request_id: req_id,
                        ambiguous_start: ambiguous,
                    };
                    if step.status != next {
                        step.status = next;
                        changed = true;
                    }
                }
                continue;
            }
            let Some(view) = &peer.status else {
                continue;
            };
            step.disconnected_since_ms = None;
            let next = match evaluate_host_view(view, &step.target, req_id.as_deref(), ambiguous) {
                HostEval::Recovered => StepStatus::Done,
                HostEval::StillRunning {
                    detail,
                    progress,
                    request_id,
                    ambiguous_start,
                } => StepStatus::Running {
                    detail,
                    progress,
                    request_id,
                    ambiguous_start,
                },
                HostEval::Failed(msg) => StepStatus::Failed(msg),
            };
            if step.status != next {
                step.status = next;
                changed = true;
            }
        }
        if changed {
            if run.all_done() {
                clear_saved_run(&self.client_update_env.work_dir);
            } else {
                persist_saved_run(&self.client_update_env.work_dir, run);
            }
        }
        changed
    }

    pub(crate) fn host_reconnecting(&self) -> bool {
        self.updates_data
            .as_ref()
            .and_then(|d| d.host_update.as_ref())
            .is_some_and(HostUpdateView::updating)
            || self.fleet.run.as_ref().is_some_and(|r| {
                r.connected_host
                    .as_ref()
                    .is_some_and(|h| h.status.is_in_flight())
            })
    }

    pub(crate) fn reconnect_message(&self) -> &'static str {
        if self.fleet.offline_long {
            "Host is offline. Open Tot on the hosting computer to reconnect."
        } else if self.host_reconnecting() {
            "Host is updating. Reconnecting…"
        } else {
            "Reconnecting to the hosting computer…"
        }
    }

    fn read_peers(&mut self) {
        if self.scopes().can_manage_limits && !self.fleet.peers_read.is_pending() {
            let client = self.client.clone();
            self.fleet
                .peers_read
                .request((), move |_| client.peer_updates());
        }
    }

    /// A check the user can see is still running: the host read or this desktop's release check.
    pub(crate) fn update_check_pending(&self) -> bool {
        self.fleet.checking_host || self.fleet.checking_desktop
    }

    pub(super) fn cancel_background_update_discovery(&mut self) {
        self.fleet.discovery.cancel();
    }

    /// This desktop has a confirmed answer worth keeping on screen while it is checked again.
    pub(super) fn client_update_has_result(&self) -> bool {
        matches!(
            self.client_update_phase,
            ClientUpdatePhase::Current { .. }
                | ClientUpdatePhase::Available { .. }
                | ClientUpdatePhase::Ready { .. }
                | ClientUpdatePhase::Error {
                    retained_offer: Some(_),
                    ..
                }
                | ClientUpdatePhase::Error {
                    retained_staged: Some(_),
                    ..
                }
        )
    }

    /// Settings › Updates › Check for updates. The last confirmed results stay in place until
    /// fresh ones land, so the page, its cards and the sidebar indicator never blink.
    pub(super) fn refresh_update_page(&mut self) {
        self.open_latest_notes();
        self.request_update_policy();
        if self.update_check_pending() || self.update_controls_locked() || !self.scopes().can_read {
            return;
        }
        // The manual check supersedes a background read, whose older answer must not land after it.
        self.fleet.discovery.cancel();
        self.request_updates_load();
        self.request_client_update_check();
        self.read_peers();
    }

    /// A fresh desktop check answered; a failure note from an earlier attempt no longer applies.
    pub(super) fn clear_check_feedback(&mut self) {
        if self
            .fleet
            .feedback
            .as_deref()
            .is_some_and(|f| f == CHECK_FAILED || f == PLAN_CHANGED)
        {
            self.fleet.feedback = None;
        }
    }

    pub(super) fn poll_fleet(&mut self, now: f64) -> bool {
        let mut changed = false;
        let now_ms = self_update::now_ms();

        if let Some(result) = self.fleet.status_read.take() {
            match result {
                Ok(view) => {
                    if self.fleet.disconnected_since.is_some() {
                        // Refresh linked computers as soon as their host is reachable again.
                        self.fleet.next = now;
                    }
                    self.apply_host_view_to_run(&view, now_ms);
                    self.updates_data
                        .get_or_insert_with(Default::default)
                        .host_update = Some(view);
                    self.fleet.disconnected_since = None;
                    self.fleet.host_read_error = None;
                }
                Err(e) => {
                    if disconnected(&e) && self.fleet.disconnected_since.is_none() {
                        self.fleet.disconnected_since = Some(now);
                        // A restart can race an idle status read. Don't inherit
                        // its 30-second deadline while waiting for the host.
                        self.fleet.next = self.fleet.next.min(now + ACTIVE_POLL_SECS);
                    }
                    self.apply_host_error_to_run(&e, now_ms);
                    self.fleet.host_read_error = Some(e);
                }
            }
            changed = true;
        }

        if let Some(result) = self.fleet.peers_read.take() {
            match result {
                Ok(mut peers) => {
                    for peer in &mut peers {
                        if peer.error.is_some() {
                            peer.status = self
                                .fleet
                                .peers
                                .iter()
                                .find(|old| old.id == peer.id)
                                .and_then(|old| old.status.clone());
                        }
                    }
                    self.apply_peers_to_run(&peers, now_ms);
                    self.fleet.peers = peers;
                    self.fleet.peers_error = None;
                }
                // Linked reads use this same host. Its restart is already reported in the host row.
                Err(e) if disconnected(&e) && self.host_reconnecting() && !self.fleet.offline_long => {}
                Err(e) => {
                    self.fleet.peers_error = Some(
                        if e.contains("404") || e.contains("Not found") {
                            "Update the hosting computer to manage linked computers here.".into()
                        } else {
                            "Couldn’t check linked computers.".into()
                        },
                    );
                }
            }
            changed = true;
        }

        if let Some(results) = self.fleet.stage_ops.take() {
            let mut errors = Vec::new();
            for (target, result) in results {
                match result {
                    Ok(view) if view.instance_id == target.instance => {
                        if let Some(id) = &target.peer {
                            if let Some(peer) = self.fleet.peers.iter_mut().find(|p| &p.id == id) {
                                peer.status = Some(view);
                                peer.error = None;
                            }
                        } else {
                            self.updates_data.get_or_insert_with(Default::default).host_update = Some(view);
                        }
                    }
                    Ok(_) => errors.push(format!("{}: the computer’s identity changed.", target.name)),
                    Err(e) => errors.push(format!("{}: {e}", target.name)),
                }
            }
            self.fleet.feedback = (!errors.is_empty()).then(|| errors.join("\n"));
            self.fleet.next = 0.;
            changed = true;
        }

        if let Some((target, result)) = self.fleet.host_start.take() {
            let prepared_id = self.fleet.run.as_ref().and_then(|r| r.connected_host.as_ref())
                .and_then(|h| h.prepared_request.clone());
            match result {
                Ok(view) => {
                    let next = match evaluate_host_view(&view, &target, prepared_id.as_deref(), false) {
                        HostEval::Recovered => StepStatus::Done,
                        HostEval::StillRunning {
                            detail,
                            progress,
                            request_id,
                            ambiguous_start,
                        } => StepStatus::Running {
                            detail,
                            progress,
                            request_id,
                            ambiguous_start,
                        },
                        HostEval::Failed(msg) => StepStatus::Failed(msg),
                    };
                    self.updates_data
                        .get_or_insert_with(Default::default)
                        .host_update = Some(view);
                    if let Some(run) = self.fleet.run.as_mut()
                        && let Some(host) = run.connected_host.as_mut()
                    {
                        host.status = next;
                        persist_saved_run(&self.client_update_env.work_dir, run);
                    }
                }
                Err(error) => {
                    if let Some(run) = self.fleet.run.as_mut()
                        && let Some(host) = run.connected_host.as_mut()
                    {
                        if disconnected(&error) {
                            host.status = StepStatus::Running {
                                detail: "Reconnecting…".into(),
                                progress: None,
                                request_id: prepared_id,
                                ambiguous_start: true,
                            };
                            host.disconnected_since_ms = Some(now_ms);
                        } else {
                            host.status = StepStatus::Failed(error);
                        }
                        persist_saved_run(&self.client_update_env.work_dir, run);
                    }
                }
            }
            self.fleet.next = 0.;
            changed = true;
        }

        if let Some(results) = self.fleet.peer_starts.take() {
            for (target, result) in results {
                let Some(peer_id) = target.peer.clone() else {
                    continue;
                };
                let prepared_id = self.fleet.run.as_ref().and_then(|r| r.peers.iter()
                    .find(|p| p.target == target)).and_then(|p| p.prepared_request.clone());
                match result {
                    Ok(view) => {
                        let next = match evaluate_host_view(&view, &target, prepared_id.as_deref(), false) {
                            HostEval::Recovered => StepStatus::Done,
                            HostEval::StillRunning {
                                detail,
                                progress,
                                request_id,
                                ambiguous_start,
                            } => StepStatus::Running {
                                detail,
                                progress,
                                request_id,
                                ambiguous_start,
                            },
                            HostEval::Failed(msg) => StepStatus::Failed(msg),
                        };
                        if let Some(peer) = self.fleet.peers.iter_mut().find(|p| p.id == peer_id) {
                            peer.status = Some(view);
                            peer.error = None;
                        }
                        if let Some(run) = self.fleet.run.as_mut()
                            && let Some(step) = run
                                .peers
                                .iter_mut()
                                .find(|p| p.target.peer.as_deref() == Some(peer_id.as_str()))
                        {
                            step.status = next;
                        }
                    }
                    Err(error) => {
                        if let Some(run) = self.fleet.run.as_mut()
                            && let Some(step) = run
                                .peers
                                .iter_mut()
                                .find(|p| p.target.peer.as_deref() == Some(peer_id.as_str()))
                        {
                            if disconnected(&error) {
                                step.status = StepStatus::Running {
                                    detail: "Reconnecting…".into(),
                                    progress: None,
                                    request_id: prepared_id,
                                    ambiguous_start: true,
                                };
                                step.disconnected_since_ms = Some(now_ms);
                            } else {
                                step.status = StepStatus::Failed(error);
                            }
                        }
                    }
                }
            }
            if let Some(run) = &self.fleet.run {
                if run.all_done() {
                    clear_saved_run(&self.client_update_env.work_dir);
                } else {
                    persist_saved_run(&self.client_update_env.work_dir, run);
                }
            }
            self.fleet.next = 0.;
            changed = true;
        }

        if self.fleet.run.is_some() {
            changed |= self.advance_fleet_run(now_ms);
        }

        if let Some(Ok(data)) = self.fleet.discovery.take()
            && !self.fleet.checking_host
        {
            self.updates_data = Some(data);
            changed = true;
        }

        if self.scopes().can_read {
            let on_page = self.active == Some(DesktopSurface::Settings)
                && self.settings_tab == SettingsTab::Updates;
            let due = *self.fleet.discover_at.get_or_insert(now + DISCOVERY_FIRST);
            if on_page {
                self.fleet.discover_at = Some(now + DISCOVERY_EVERY);
            } else if now >= due {
                self.fleet.discover_at = Some(now + DISCOVERY_EVERY);
                self.discover_updates();
            }
        }

        let run_wants_peers = self.fleet.run.as_ref().is_some_and(|r| {
            r.peers
                .iter()
                .any(|p| matches!(p.status, StepStatus::Running { .. }))
        });
        let run_active = self.fleet.run.as_ref().is_some_and(FleetRun::is_active);
        let preparing = |view: &HostUpdateView| view.preparation().is_some_and(|r| r.phase != "prepared");
        let preparing_host = self.updates_data.as_ref().and_then(|data| data.host_update.as_ref()).is_some_and(preparing);
        let preparing_peers = self.fleet.peers.iter().any(|p| p.status.as_ref().is_some_and(preparing));

        if self.scopes().can_read && now >= self.fleet.next {
            let on_page = self.active == Some(DesktopSurface::Settings)
                && self.settings_tab == SettingsTab::Updates;
            let host_dispatching = self.fleet.host_start.is_pending();
            let peer_dispatching = self.fleet.peer_starts.is_pending();
            if !self.updates_load.is_pending()
                && !self.fleet.status_read.is_pending()
                && !host_dispatching
            {
                let client = self.client.clone();
                self.fleet
                    .status_read
                    .request((), move |_| client.update_status());
            }
            let host_updating = self.host_reconnecting();
            let peers_updating = self.fleet.peers.iter().any(|p| p.status.as_ref().is_some_and(HostUpdateView::updating));
            if (on_page || run_wants_peers || preparing_peers || peers_updating || self.fleet.sidebar_open)
                && !peer_dispatching && !(host_updating && self.fleet.disconnected_since.is_some())
            {
                self.read_peers();
            }
            self.fleet.next = now
                + if host_updating || peers_updating || run_wants_peers || preparing_host || preparing_peers
                    || self.fleet.disconnected_since.is_some_and(|since| now - since < 90.)
                    || self.preparation_request_pending()
                {
                    ACTIVE_POLL_SECS
                } else if run_active || (on_page && self.fleet.host_read_error.is_some()) {
                    4.
                } else {
                    30.
                };
        }

        let offline_long = self
            .fleet
            .disconnected_since
            .is_some_and(|t| now - t >= 90.);
        changed |= self.fleet.offline_long != offline_long;
        self.fleet.offline_long = offline_long;
        changed
    }
}

// ---------------------------------------------------------------------------
// In-place sidebar fleet update popover UI
// ---------------------------------------------------------------------------

fn release_subtitle(offer: &ClientUpdateOffer) -> String {
    let version = offer.display_version();
    let Some(snapshot) = offer.snapshot.as_ref().filter(|s| s.issued_at > 0) else { return version };
    let seconds = (self_update::now_ms() / 1000).saturating_sub(snapshot.issued_at);
    let age = match seconds {
        0..60 => "just now".to_owned(),
        60..3600 => format!("{}m ago", seconds / 60),
        3600..86400 => format!("{}h ago", seconds / 3600),
        _ => format!("{}d ago", seconds / 86400),
    };
    format!("{version} · {age}")
}

pub(crate) fn sidebar_update_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    size: (f32, f32),
) -> El {
    let width = (size.0 - 24.).clamp(1., 402.);
    let height = (size.1 - 76.).clamp(80., 480.);
    let close_btn = super::ui::neutral_focus(row(), c)
        .key("sidebar-update-close")
        .size(26., 26.)
        .items_center()
        .justify_center()
        .radius(6.)
        .continuous_corners()
        .hover_fill(c.hover)
        .focus_fill(c.hover)
        .cursor(Cursor::Pointer)
        .role("button")
        .label("Close updates")
        .focusable(true)
        .on_press_tx(move |root: &mut S, tx| {
            write(root).close_sidebar_update_popover();
            tx.focus_when_shown("sidebar-update", tx.by_keys());
        })
        .child(rune::icon(&crate::icons::CLEAR, 12.).color(c.secondary));

    if let Some(run) = &s.fleet.run {
        return sidebar_run_card(s, run, write, c, (width, height), close_btn);
    }

    // The local offer is consumed when installation starts. Replanning here can
    // present its bundled host as a second update while it is restarting.
    if matches!(s.client_update_phase, ClientUpdatePhase::Installing { .. }) {
        return update_popover("Updating Tot", (width, height), close_btn, c)
            .child(update_details().shrink().child(super::settings_system::desktop_update_status(s, c)));
    }
    sidebar_offer_card(s, write, c, (width, height), close_btn)
}


fn sidebar_offer_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    size: (f32, f32),
    close_btn: El,
) -> El {
    let plan = s.update_plan();
    let count = plan.count();
    let checking = s.update_check_pending();
    let local_hosted = s.coordinates_local_host();

    let desktop_offer = s.desktop_offer_for_notes();
    let desktop_only = count == 1 && plan.desktop.is_some() && plan.in_progress_host.is_none();
    let staged_local = s.local_install_offer().filter(|offer| s.local_update_action_allowed(offer));
    let retry_or_switch = staged_local.filter(|_| plan.desktop.is_none());
    let downloadable_local = desktop_offer.filter(|offer| s.local_update_action_allowed(offer)
        && plan.desktop.is_none()
        && (matches!(s.client_update_phase, ClientUpdatePhase::Error {
            context: ErrorContext::Download, retained_offer: Some(_), ..
        }) || offer.returning_to_stable && matches!(s.client_update_phase, ClientUpdatePhase::Available { .. })));
    let ready_desktop = matches!(&s.client_update_phase, ClientUpdatePhase::Ready { offer, .. }
        if plan.desktop.as_deref() == Some(offer.version.as_str())
            && plan.desktop_snapshot == offer.snapshot.as_ref().map(HostSnapshotTarget::from_snapshot));
    let ready_to_install = ready_desktop && count == 1;
    let lifecycle_visible = matches!(&s.client_update_phase,
        ClientUpdatePhase::Downloading { .. }
        | ClientUpdatePhase::Ready { .. } | ClientUpdatePhase::Installing { .. }
        | ClientUpdatePhase::Error { context: ErrorContext::Download | ErrorContext::Install, .. });
    let title = if count > 1 {
        format!("Update {count} devices?")
    } else if desktop_only && ready_to_install {
        "Update ready to install".to_owned()
    } else if desktop_only {
        "Update available".to_owned()
    } else if let Some(target) = plan.hosts.first().filter(|target| count == 1 && target.snapshot.is_some()) {
        target.display_version()
    } else if let Some(host) = plan.hosts.first() {
        format!("Update {}?", host.name)
    } else if desktop_offer.is_some_and(|offer| offer.returning_to_stable) {
        "Switch to Stable".to_owned()
    } else if lifecycle_visible {
        "Desktop update".to_owned()
    } else if checking {
        "Checking for updates…".to_owned()
    } else {
        "Updates".to_owned()
    };

    let card = if desktop_only {
        col().key("sidebar-update-popover").role("dialog").label(&title).instant_changes()
            .w(size.0).max_h(size.1).px(12.).py(8.).gap(2.)
            .child(row().w_full().items_center()
                .child(txt(&title, rune::TextStyle::new(14., 500.).lh(18.), c.text).grow(1.))
                .child(close_btn.size(20., 20.)))
    } else {
        update_popover(&title, size, close_btn, c)
    };
    let mut details = update_details();
    if desktop_only && let Some(offer) = desktop_offer {
        let scope = if local_hosted { "Desktop & host" } else { "This desktop" };
        details = details.min_h(if offer.snapshot.is_some() { 40. } else { 24. }).pb(8.)
            .child(txt(&format!("{} · {scope}", release_subtitle(offer)), META, c.secondary)
                .w_full().wrap_anywhere());
    }
    if let Some(msg) = &s.fleet.feedback {
        details = details.child(banner(msg, true, c));
    }
    if lifecycle_visible && !ready_desktop {
        details = details.child(super::settings_system::desktop_update_status_for(s, !desktop_only, c));
    }
    details = details.children(super::settings_system::host_update_decision(s, write, c));

    let mut rows = col().w_full().gap(12.).padding(12.);
    let mut row_count = 0;
    let has_peers = plan.hosts.iter().any(|target| target.peer.is_some());

    if let Some((host, _)) = &plan.in_progress_host {
        row_count += 1;
        rows = rows.child(plan_row(
            &host.name,
            host.from_version.as_deref(),
            &host.display_version(),
            "Already updating. Tot waits for it to recover.",
            c,
        ));
    }

    for target in plan.hosts.iter().filter(|target| target.peer.is_none()) {
        row_count += 1;
        let note = if has_peers { "Restarts first" } else { "" };
        rows = rows.child(plan_row(&target.name, target.from_version.as_deref(), &target.display_version(), note, c));
    }

    let mut desktop_row = plan.desktop.as_ref().filter(|_| !desktop_only).map(|version| {
        let note = if local_hosted && has_peers { "Restarts first" }
            else if !local_hosted && (row_count > 0 || has_peers) { "Restarts last" } else { "" };
        row_count += 1;
        let next = plan.desktop_snapshot.as_ref().map(HostSnapshotTarget::display_version).unwrap_or_else(|| version.clone());
        let installed = s.client_update_env.installed_build_label();
        plan_row(
            if local_hosted { "This desktop & host" } else { "This desktop" },
            Some(installed.trim_start_matches('v')),
            &next,
            note,
            c,
        )
    });
    if local_hosted { rows = rows.children(desktop_row.take()); }

    for target in plan.hosts.iter().filter(|target| target.peer.is_some()) {
        row_count += 1;
        rows = rows.child(plan_row(&target.name, target.from_version.as_deref(), &target.display_version(), "", c));
    }

    rows = rows.children(desktop_row);
    if row_count > 0 {
        details = details.child(card_box(rows, c, 10.));
    }
    let mut restart_notice = None;
    if count > 0 && (!desktop_only || local_hosted) {
        let resumes_threads = s.update_policy.as_ref().is_some_and(|p| p.enabled);
        let restarts_any_host = !plan.hosts.is_empty() || (local_hosted && plan.desktop.is_some());
        let restart_copy = if desktop_only {
            if resumes_threads {
                "Eligible threads can resume after restart."
            } else {
                "Restarting interrupts active runs."
            }
        } else if restarts_any_host && plan.desktop.is_some() {
            if resumes_threads {
                "Tot reopens after installation. Eligible threads can resume."
            } else {
                "Restarts interrupt active runs. Tot reopens after installation."
            }
        } else if restarts_any_host {
            if resumes_threads {
                "Hosts restart to install. Eligible threads can resume."
            } else {
                "Hosts restart to install, interrupting active runs."
            }
        } else {
            "Tot reopens automatically after installing."
        };
        let notice = txt(restart_copy, META, c.secondary).w_full().wrap();
        if desktop_only {
            restart_notice = Some(notice.py(4.));
        } else {
            details = details.child(notice);
        }
    }

    // Honest skipped machines list.
    if !plan.skipped.is_empty() {
        let mut skipped_box = col().w_full().gap(4.).padding(8.).child(txt(
            "Not updated here",
            META_ON,
            c.secondary,
        ));
        for item in &plan.skipped {
            let label_text = match &item.version {
                Some(v) => format!("{} (v{v}): {}", item.name, item.reason),
                None => format!("{}: {}", item.name, item.reason),
            };
            skipped_box = skipped_box.child(txt(&label_text, META, c.muted).w_full().wrap());
        }
        if let ClientUpdatePhase::Available { offer, .. } = &s.client_update_phase
            && s.client_update_env.manual_reason.is_some()
        {
            skipped_box = skipped_box.child(external_url_button(
                "sidebar-update-open-release".into(),
                "Open release",
                &offer.release_url,
                c,
                move |root: &mut S, res| write(root).record_settings_url_open(res),
            ));
        }
        details = details.child(card_box(skipped_box, c, 8.));
    }

    if row_count == 0 && desktop_offer.is_none() && !checking && !lifecycle_visible
        && plan.skipped.is_empty() && s.fleet.feedback.is_none()
    {
        details = details.child(txt("No updates available", META, c.secondary).wrap());
    }
    if count > 1 || !plan.skipped.is_empty() {
        details = details.child(
            txt(NO_REMOTE_CLIENT_CONTROLLER_NOTE, BADGE, c.muted)
                .w_full().wrap().key("sidebar-update-no-remote-clients-note"),
        );
    }
    let notes = desktop_offer.and_then(|offer| {
        super::settings_system::sidebar_desktop_notes(desktop_only, s, offer, write, c)
    });
    for target in &plan.hosts {
        if target.snapshot.is_none() && let Some(from) = &target.from_version {
            details = details.child(super::settings_system::host_notes_disclosure(
                s, write, c, &format!("sidebar-notes-{}", target.instance), from, &target.version, 175.,
            ));
        }
    }

    let mut footer = row().key("sidebar-update-actions")
        .w_full().flex_wrap().gap(8.).items_center().justify_end().pt(10.)
        .border_sides([1., 0., 0., 0.], c.edge_soft).instant_changes();
    let busy = checking || s.update_controls_locked() || s.mutation.is_pending();

    if s.client_update_confirm_install
        && let Some(offer) = staged_local.filter(|offer| offer.returning_to_stable)
    {
        let summary = if local_hosted {
            format!("Switch to v{} and restart Tot and its host on this computer?", offer.version)
        } else {
            format!("Switch this desktop to v{}? The connected host will not change.", offer.version)
        };
        details = details.child(txt(&summary, META, c.text).w_full().wrap());
        footer = footer
            .child(secondary_button("sidebar-update-cancel-stable".into(), "Cancel", false, false, c,
                move |root: &mut S| write(root).client_update_confirm_install = false))
            .child(primary_button("sidebar-update-switch-stable", "Install Stable & relaunch",
                checking || s.fleet_busy() || s.mutation.is_pending(), c,
                move |root: &mut S| write(root).confirm_client_update_install()));
    } else {
        if let Some(offer) = retry_or_switch {
                let reviewed = offer.clone();
                let label = if offer.returning_to_stable { "Review Stable switch" }
                    else if matches!(s.client_update_phase, ClientUpdatePhase::Error { .. }) { "Retry install" }
                    else { "Install & relaunch" };
                footer = footer.child(secondary_button("sidebar-update-confirm".into(), label, false, busy, c,
                    move |root: &mut S| write(root).request_client_update_install(&reviewed)));
        } else if let Some(offer) = downloadable_local {
            let label = if matches!(s.client_update_phase, ClientUpdatePhase::Error { .. }) { "Retry download" }
                else if offer.returning_to_stable { "Download Stable" } else { "Download update" };
            footer = footer.child(primary_button("sidebar-update-download", label, busy, c,
                move |root: &mut S| write(root).request_client_update_download()));
        }
        if count > 1 && s.can_prepare_fleet(&plan) {
            footer = footer.child(secondary_button("sidebar-update-prepare-all".into(), "Download all",
                false, busy, c, move |root: &mut S| {
                    let state = write(root);
                    state.pin_sidebar_update();
                    state.prepare_fleet(None);
                }));
        }
        if count > 0 {
            let reviewed = plan.clone();
            let key = if retry_or_switch.is_some() { "sidebar-update-review-fleet" } else { "sidebar-update-confirm" };
            let label = if ready_to_install { "Install & relaunch" }
                else if count > 1 { "Update all" } else { "Update & restart" };
            let disabled = busy || s.waiting_for_preparation(&plan);
            let confirm = move |root: &mut S| {
                let state = write(root);
                state.pin_sidebar_update();
                if state.update_plan() != reviewed {
                    state.fleet.feedback = Some(PLAN_CHANGED.into());
                } else {
                    state.confirm_sidebar_fleet_update();
                }
            };
            footer = footer.child(if desktop_only {
                secondary_button(key.into(), label, false, disabled, c, confirm)
            } else {
                primary_button(key, label, disabled, c, confirm)
            });
        }
    }

    let details = fit_update_details(details, size.1, notes.is_some());
    let has_actions = count > 0 || retry_or_switch.is_some() || downloadable_local.is_some();
    card.child(details).children(notes).children(restart_notice).children(has_actions.then_some(footer))
}

fn sidebar_run_card<S: 'static>(
    s: &DesktopSurfacesState,
    run: &FleetRun,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    size: (f32, f32),
    close_btn: El,
) -> El {
    let title = if run.all_done() {
        "Update complete"
    } else if run.is_active() {
        "Updating Tot"
    } else if run.has_failures() {
        "Update failed"
    } else {
        "Updates"
    };

    let card = update_popover(title, size, close_btn, c);
    let mut details = update_details();

    let mut rows = col().w_full().gap(14.).pb(14.).border_sides([0., 0., 1., 0.], c.edge_soft);

    let local_combined = run.desktop.as_ref().is_some_and(|d| d.coordinates_local_host);

    if local_combined && let Some(desktop) = &run.desktop {
        let status_view = if desktop.status.is_done() {
            match &run.connected_host {
                Some(h) => &h.status,
                None => &desktop.status,
            }
        } else {
            &desktop.status
        };
        rows = rows.child(run_step_row(
            "This desktop & host",
            &desktop.display_version(),
            status_view,
            None,
            c,
        ));
    } else if let Some(host) = &run.connected_host {
        rows = rows.child(run_step_row(
            &host.target.name,
            &host.target.display_version(),
            &host.status,
            None,
            c,
        ));
    }

    let host_failed = run.connected_host_blocked() || run.local_host_install_failed();
    for peer in &run.peers {
        let waiting_hint = if host_failed && matches!(peer.status, StepStatus::Waiting) {
            Some("Blocked — hosting computer failed")
        } else if matches!(peer.status, StepStatus::Waiting) {
            Some("Waiting for hosting computer")
        } else {
            None
        };
        rows = rows.child(run_step_row(
            &peer.target.name,
            &peer.target.display_version(),
            &peer.status,
            waiting_hint,
            c,
        ));
    }

    if !local_combined && let Some(desktop) = &run.desktop {
        let waiting_hint = if (host_failed || run.peers_have_failure())
            && matches!(desktop.status, StepStatus::Waiting)
        {
            Some("Paused — another device failed")
        } else if matches!(desktop.status, StepStatus::Waiting) {
            if matches!(
                &s.client_update_phase,
                ClientUpdatePhase::Ready { offer, staged } if desktop.matches_offer(offer) && desktop.matches_staged(staged)
            ) {
                Some("Ready · restarts last")
            } else {
                Some("Waiting · restarts last")
            }
        } else {
            None
        };
        rows = rows.child(run_step_row(
            "This desktop",
            &desktop.display_version(),
            &desktop.status,
            waiting_hint,
            c,
        ));
    }

    details = details.child(rows);
    if run.connected_host.as_ref().is_some_and(|host| host.status.is_failed())
        || run.desktop.as_ref().is_some_and(|desktop|
            desktop.coordinates_local_host && desktop.status.is_failed())
    {
        details = details.children(super::settings_system::host_update_decision(s, write, c));
    }
    let offer = s.desktop_offer_for_notes()
        .filter(|offer| run.desktop.as_ref().is_some_and(|desktop| desktop.matches_offer(offer)));
    let notes = offer.and_then(|offer| {
        super::settings_system::sidebar_desktop_notes(false, s, offer, write, c)
    });
    if offer.is_none() && let Some(desktop) = &run.desktop && desktop.snapshot.is_none()
        && let Some(from) = &desktop.from_version {
        details = details.child(super::settings_system::host_notes_disclosure(
            s, write, c, "sidebar-run-desktop", from, &desktop.version, 175.,
        ));
    } else if offer.is_none() && let Some(host) = &run.connected_host && host.target.snapshot.is_none()
        && let Some(from) = &host.target.from_version {
        details = details.child(super::settings_system::host_notes_disclosure(
            s, write, c, "sidebar-run-host", from, &host.target.version, 175.,
        ));
    }


    if !run.skipped.is_empty() {
        let mut skipped_box = col().w_full().gap(3.).padding(8.).child(txt(
            "Skipped",
            META_ON,
            c.secondary,
        ));
        for item in &run.skipped {
            skipped_box = skipped_box.child(
                txt(&format!("{}: {}", item.name, item.reason), BADGE, c.muted)
                    .w_full()
                    .wrap(),
            );
        }
        details = details.child(card_box(skipped_box, c, 8.));
    }

    let can_manual_restart_desktop = !run.is_active()
        && run.has_failures()
        && run.can_install_desktop()
        && run.desktop.as_ref().is_some_and(|d| {
            !d.install_dispatched
                && !d.status.is_done()
                && matches!(
                    &s.client_update_phase,
                    ClientUpdatePhase::Ready { offer, staged } if d.matches_offer(offer) && d.matches_staged(staged)
                )
        });

    if can_manual_restart_desktop {
        details = details.child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(
                    txt("This desktop update is staged and ready.", META, c.secondary)
                        .grow(1.)
                        .min_w(0.)
                        .wrap(),
                )
                .child(secondary_button(
                    "sidebar-update-restart-desktop".into(),
                    "Restart desktop",
                    false,
                    false,
                    c,
                    move |root: &mut S| write(root).restart_ready_desktop_from_fleet(),
                )),
        );
    }

    let mut footer = row()
        .w_full()
        .gap(6.)
        .items_center()
        .pt(10.)
        .border_sides([1., 0., 0., 0.], c.edge_soft)
        .justify_end();

    if !run.is_active() && run.has_failures() && s.can_retry_fleet_run(run) {
        footer = footer.child(primary_button(
            "sidebar-update-retry",
            "Retry failed",
            false,
            c,
            move |root: &mut S| write(root).retry_failed_fleet_updates(),
        ));
    }

    if !run.is_active() {
        footer = footer.child(secondary_button(
            "sidebar-update-dismiss".into(),
            if run.all_done() { "Done" } else { "Dismiss" },
            false,
            false,
            c,
            move |root: &mut S| write(root).dismiss_fleet_run(),
        ));
    }

    let details = fit_update_details(details, size.1, notes.is_some());
    card.child(details).children(notes).children((!run.is_active()).then_some(footer))
}

fn update_popover(title: &str, size: (f32, f32), close: El, c: &ThemeColors) -> El {
    col().instant_changes().key("sidebar-update-popover").role("dialog").label(title)
        .w(size.0).max_h(size.1).padding(14.).gap(12.)
        .child(row().w_full().gap(8.).items_center()
            .child(txt(title, super::ui::SECTION_TITLE, c.text).grow(1.).min_w(0.).max_lines(2))
            .child(close))
}

fn update_details() -> El {
    col().key("sidebar-update-details").w_full().min_h(0.).gap(10.)
        .scroll(ScrollSpec { stick_bottom: false })
}

fn fit_update_details(details: El, height: f32, has_notes: bool) -> El {
    // Keep ordinary device rows at their natural height. Long fleets scroll
    // independently, leaving space for the title, actions and release notes.
    if has_notes {
        details.max_h((height - 180.).max(48.))
    } else {
        details.shrink()
    }
}

fn plan_row(name: &str, from: Option<&str>, to: &str, note: &str, c: &ThemeColors) -> El {
    let version = match from {
        Some(prev) if !prev.is_empty() && prev != to => format!("v{prev} → v{to}"),
        _ => format!("v{to}"),
    };
    row().w_full().gap(10.).items_start()
        .child(step_glyph(c))
        .child(col().grow(1.).min_w(0.).gap(2.)
            .child(txt(name, super::ui::LABEL_STRONG, c.text).w_full().wrap())
            .child(txt(&version, META, c.secondary).w_full().wrap())
            .children((!note.is_empty()).then(|| txt(note, META, c.muted).w_full().wrap())))
}

pub(super) const PROGRESS_HEIGHT: f32 = 6.;

pub(super) fn update_progress(key: &'static str, percent: u8, c: &ThemeColors) -> El {
    let pct = percent.min(100) as f32;
    well_box(
        row().key(key).role("progressbar").label("Update progress").range_value(f64::from(pct), 0., 100.)
            .w_full().h(PROGRESS_HEIGHT).clip_rounded(PROGRESS_HEIGHT / 2.)
            .child(el().key("update-progress-fill").h(PROGRESS_HEIGHT)
                .w_frac(pct / 100.).radius(PROGRESS_HEIGHT / 2.).fill(c.accent)
                .frame_motion(rune::Curve::tween(0.18, rune::Easing::EASE_OUT))),
        c,
        PROGRESS_HEIGHT / 2.,
    )
}

fn download_fill(pct: u8, c: &ThemeColors) -> El {
    use rune::{Beat, Sequence};

    const RISE: &[Beat] = &[
        Beat::new(0.).opacity(0.),
        Beat::new(0.16).translate(-6., -1.).opacity(0.95),
        Beat::new(1.35).translate(-62., -5.).opacity(0.).scale(0.4).easing(rune::Easing::EASE_OUT),
    ];
    const FALL: &[Beat] = &[
        Beat::new(0.).opacity(0.),
        Beat::new(0.12).translate(-4., 1.).opacity(0.8),
        Beat::new(1.05).translate(-39., 4.).opacity(0.).scale(0.5).easing(rune::Easing::EASE_OUT),
    ];
    let white = rune::Color { r: 1., g: 1., b: 1., a: 1. };
    let accent = c.accent.alpha(if c.dark { 0.82 } else { 0.42 });
    // Opt only the fill out of the dialog's instant layout. A non-bouncing
    // spring carries velocity across successive download reports.
    let motion = rune::Spring::smooth(0.48, 0.);
    let fill = row().key("update-progress-fill").animated_changes().h(20.).w_frac(f32::from(pct) / 100.)
        .justify_end().clip_rounded(5.)
        .linear_gradient(std::f32::consts::FRAC_PI_2, [
            (0., accent.alpha(if c.dark { 0.46 } else { 0.2 })),
            (0.82, accent),
            (1., accent.mix(white, 0.23)),
        ])
        .frame_motion(motion);
    if pct == 0 || pct == 100 {
        return fill;
    }
    // Anchor the trail to the fill edge. Rune holds the transparent first beat
    // under reduced motion, and the track never paints beyond real progress.
    let mut edge = el().w(1.).h_full().frame_motion(motion).a11y_hidden();
    for (i, y) in [8., 3., 15., 10., 5., 12., 14., 2., 10., 6., 7., 13.].into_iter().enumerate() {
        let size = if i % 3 == 0 { 2.5 } else { 1.5 };
        let path = if i % 2 == 0 { RISE } else { FALL };
        edge = edge.child(el().key(format!("update-particle-{i}")).absolute(-size, y).size(size, size).radius(size / 2.)
            .fill(white).sequence(Sequence::new(path).delay(i as f64 * 0.09).repeating()));
    }
    fill.child(edge)
}

pub(super) fn run_step_row(
    name: &str,
    version: &str,
    status: &StepStatus,
    waiting_hint: Option<&str>,
    c: &ThemeColors,
) -> El {
    let (label, progress) = match status {
        StepStatus::Waiting => (waiting_hint.unwrap_or("Waiting"), None),
        StepStatus::Starting => ("Starting…", None),
        StepStatus::Running { detail, progress, .. } => (detail.as_str(), *progress),
        StepStatus::Done => ("Updated", None),
        StepStatus::Failed(_) => ("Failed", None),
    };
    let downloading = progress.is_some() && label.to_ascii_lowercase().starts_with("downloading");
    let mut info = col().grow(1.).min_w(0.).gap(4.)
        .child(row().w_full().gap(8.).items_center()
            .child(txt(name, super::ui::LABEL_STRONG, c.text).grow(1.).min_w(0.).wrap_anywhere())
            .children((!downloading).then(|| {
                let color = if status.is_failed() { c.error } else { c.secondary };
                txt(label, META, color).max_w(136.).min_w(0.).shrink().wrap().role("status")
            })))
        .child(txt(&format!("v{version}"), BADGE, c.muted).w_full().wrap_anywhere());
    if let Some(percent) = progress {
        let pct = percent.min(100);
        info = info.child(well_box(
            row().key("update-step-progress").role("progressbar").label(label)
                .range_value(f64::from(pct), 0., 100.).w_full().h(20.).clip_rounded(6.)
                .child(download_fill(pct, c))
                .child(row().absolute(0., 0.).w_full().h(20.).center().a11y_hidden()
                    .child(txt(&format!("{pct}%"), BADGE, c.text))),
            c, 6.,
        ));
    }
    if let Some(err) = status.error_message() {
        info = info.child(txt(err, META, c.error).w_full().wrap().role("alert"));
    }
    row().w_full().gap(10.).items_start()
        .child(step_glyph(c))
        .child(info)
}

fn step_glyph(c: &ThemeColors) -> El {
    super::ui::field_box(
        row().size(30., 30.).center().child(rune::icon(&crate::hugeicons::LAPTOP, 15.).color(c.secondary)),
        c,
        8.,
    )
}

impl DesktopClient {
    pub(super) fn peer_updates(&self) -> Result<Vec<Peer>, String> {
        self.get_json("/api/linked-host-updates")
    }
    pub(super) fn update_status(&self) -> Result<HostUpdateView, String> {
        let status: HostUpdateView = self.get_json("/api/host-app-update")?;
        if self.scopes().can_manage_limits
            && status.request.as_ref().is_some_and(|r| matches!(r.phase.as_str(), "installing" | "error"))
        {
            return Ok(self.get_json("/api/host-app-update?reviewDecision=1").unwrap_or(status));
        }
        Ok(status)
    }
    fn install_fleet_target(&self, target: &Target, prepared: Option<&str>) -> Result<HostUpdateView, String> {
        if !self.scopes().can_manage_limits {
            return Err("Updating Tot requires full control access.".into());
        }
        if let Some(id) = prepared {
            return self.stage_host_update(target, "commit", Some(id));
        }
        if target.snapshot.is_none() && target.peer.is_none() {
            return self.start_host_update(&target.instance, &target.version);
        }
        let path = if target.peer.is_some() { "/api/linked-host-updates" } else { "/api/host-app-update" };
        let mut body = serde_json::json!({
            "id": target.peer, "instanceId": target.instance, "version": target.version,
        });
        if let Some(snapshot) = &target.snapshot {
            body["snapshot"] = serde_json::json!(snapshot);
        }
        self.post_json(path, &body)
    }
    fn stage_host_update(&self, target: &Target, action: &str, request_id: Option<&str>) -> Result<HostUpdateView, String> {
        if !self.scopes().can_manage_limits {
            return Err("Updating Tot requires full control access.".into());
        }
        let path = if target.peer.is_some() { "/api/linked-host-update-stage" } else { "/api/host-app-update-stage" };
        let mut body = serde_json::json!({
            "id": target.peer, "instanceId": target.instance, "version": target.version,
            "action": action, "requestId": request_id,
        });
        if let Some(snapshot) = &target.snapshot {
            body["snapshot"] = serde_json::json!(snapshot);
        }
        self.post_json(path, &body)
    }
}

#[cfg(test)]
mod latest_fleet_tests {
    use super::*;

    fn snapshot() -> HostSnapshotTarget {
        HostSnapshotTarget {
            version: "2.30.2".into(), source_commit: "a".repeat(40), sequence: 2111,
        }
    }

    #[test]
    fn latest_fleet_same_version_recovers_only_at_the_exact_app_and_host_identity() {
        let snapshot = snapshot();
        let target = Target {
            peer: Some("fixture".into()), instance: "fixture-host".into(), name: "Linux".into(),
            version: snapshot.version.clone(), from_version: Some("2.30.2".into()), snapshot: Some(snapshot.clone()),
        };
        let mut view = HostUpdateView {
            instance_id: target.instance.clone(), backend_version: snapshot.version.clone(),
            app_version: Some(snapshot.version.clone()), available: true, channel: Some("latest".into()),
            installed_channel: Some("latest".into()), source_commit: Some("b".repeat(40)),
            backend_source_commit: Some("b".repeat(40)), sequence: Some(2110),
            ..Default::default()
        };
        let check = |view: &HostUpdateView| evaluate_host_view(view, &target, Some("attempt"), false);
        view.request = Some(HostUpdateRequestState {
            id: "attempt".into(), version: snapshot.version.clone(), phase: "completed".into(),
            source_commit: Some(snapshot.source_commit.clone()), snapshot_sequence: Some(snapshot.sequence),
            ..Default::default()
        });
        assert!(matches!(check(&view), HostEval::StillRunning { .. }));
        view.source_commit = Some(snapshot.source_commit.clone());
        view.sequence = Some(snapshot.sequence);
        assert!(matches!(check(&view), HostEval::StillRunning { .. }));
        view.backend_source_commit = Some(snapshot.source_commit.clone());
        assert!(matches!(check(&view), HostEval::Recovered));
        let stable = Target { snapshot: None, ..target.clone() };
        let mut unrequested = view.clone();
        unrequested.request = None;
        assert!(!matches!(evaluate_host_view(&unrequested, &stable, None, false), HostEval::Recovered));
        unrequested.installed_channel = Some("stable".into());
        assert!(matches!(evaluate_host_view(&unrequested, &stable, None, false), HostEval::Recovered));
        view.installed_channel = Some("stable".into());
        assert!(matches!(check(&view), HostEval::StillRunning { .. }));
        view.instance_id = "replacement".into();
        assert!(matches!(check(&view), HostEval::Failed(_)));
    }

    #[test]
    fn latest_fleet_does_not_adopt_a_preparation_with_the_same_version_and_a_different_commit() {
        let snapshot = snapshot();
        let target = Target {
            peer: Some("fixture".into()), instance: "fixture-host".into(), name: "Mac".into(),
            version: snapshot.version.clone(), from_version: None, snapshot: Some(snapshot.clone()),
        };
        let mut view = HostUpdateView {
            instance_id: target.instance.clone(), request: Some(HostUpdateRequestState {
                id: "receipt".into(), version: snapshot.version.clone(), phase: "prepared".into(),
                source_commit: Some("b".repeat(40)), snapshot_sequence: Some(snapshot.sequence),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(view.prepared_id(&target), None);
        view.request.as_mut().unwrap().source_commit = Some(snapshot.source_commit);
        assert_eq!(view.prepared_id(&target).as_deref(), Some("receipt"));
    }
}
