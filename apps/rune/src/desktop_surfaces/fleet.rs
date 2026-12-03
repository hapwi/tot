use super::{DesktopSurfacesState, DesktopSurface, DesktopClient, SettingsTab, hosting};
use super::models::{HostUpdateView, UpdatesSnapshot};
use super::self_update::{self, ClientUpdateOffer, ClientUpdatePhase, ErrorContext};
use rune::Latest;
use serde::Deserialize;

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
        self.request.as_ref().is_some_and(|r| matches!(r.phase.as_str(), "queued" | "downloading" | "installing"))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Target {
    pub peer: Option<String>,
    pub instance: String,
    pub name: String,
    pub version: String,
}

#[derive(Clone, Default, PartialEq)]
pub(super) struct Plan {
    pub desktop: Option<String>,
    pub hosts: Vec<Target>,
}
impl Plan {
    pub fn count(&self) -> usize { self.hosts.len() + usize::from(self.desktop.is_some()) }
}

#[derive(Default)]
pub(super) struct Fleet {
    pub peers: Vec<Peer>,
    // Stay busy until the UI thread has applied each answer. A worker can finish
    // between a frame and a click on the offer drawn in that frame.
    pub(super) checking_host: bool,
    pub(super) checking_desktop: bool,
    pub confirm: Option<Plan>,
    applying: Option<Plan>,
    dispatching: bool,
    pub feedback: Option<String>,
    pub notes_open: bool,
    pub host_read_error: Option<String>,
    pub peers_error: Option<String>,
    peers_read: Latest<Result<Vec<Peer>, String>>,
    status_read: Latest<Result<HostUpdateView, String>>,
    starts: Latest<Vec<(Target, Result<HostUpdateView, String>)>>,
    next: f64,
    discovery: Latest<Discovery>,
    discover_at: Option<f64>,
    offline_long: bool,
    pub disconnected_since: Option<f64>,
}

/// A quiet background read of what can be updated, using the host's cached release check.
struct Discovery {
    updates: Result<UpdatesSnapshot, String>,
    desktop: Option<Result<Option<ClientUpdateOffer>, String>>,
}

/// How often updates are looked for away from Settings › Updates. The host caches its own
/// release check, so this only reads what it already knows.
const DISCOVERY_EVERY: f64 = 30. * 60.;
const DISCOVERY_FIRST: f64 = 8.;

pub(super) const PLAN_CHANGED: &str = "Available updates changed. Check again.";
pub(super) const CHECK_FAILED: &str = "Couldn’t check for desktop updates. Showing the last result.";

pub(crate) fn disconnected(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    ["502", "503", "504", "could not reach", "couldn’t reach", "could not connect"].iter().any(|part| s.contains(part))
}

impl DesktopSurfacesState {
    pub(super) fn set_fleet_waker(&mut self, wake: rune::Waker) {
        self.fleet.peers_read.set_waker(wake.clone());
        self.fleet.status_read.set_waker(wake.clone());
        self.fleet.discovery.set_waker(wake.clone());
        self.fleet.starts.set_waker(wake);
    }

    /// Desktop or authorized host updates are ready to apply. Settings › Updates owns the
    /// details; the sidebar only points there.
    pub(crate) fn update_available(&self) -> bool {
        let desktop = matches!(self.client_update_phase, ClientUpdatePhase::Available { .. } | ClientUpdatePhase::Ready { .. })
            && self.scopes().can_read;
        desktop || !self.update_plan().hosts.is_empty()
    }

    /// Settings › Updates, freshly checked.
    pub(crate) fn open_updates(&mut self) {
        self.settings_tab = SettingsTab::Updates;
        self.open(DesktopSurface::Settings);
    }

    fn discover_updates(&mut self) {
        if self.fleet.discovery.is_pending() || self.update_check_pending() || self.fleet_busy() {
            return;
        }
        let desktop = !matches!(self.client_update_env.platform, self_update::TargetPlatform::Unsupported(_))
            && matches!(self.client_update_phase,
            ClientUpdatePhase::Idle | ClientUpdatePhase::Current { .. } | ClientUpdatePhase::Error { context: ErrorContext::Check, .. });
        let version = desktop.then(|| self.client_update_env.app_version.clone());
        let client = self.client.clone();
        self.fleet.discovery.request((), move |_| Discovery {
            updates: client.fetch_updates(),
            desktop: version.map(|v| self_update::check_client_update(&client, &v, false)),
        });
        self.read_peers();
    }

    fn apply_discovery(&mut self, found: Discovery) {
        if self.update_check_pending() {
            return;
        }
        if let Ok(data) = found.updates {
            self.updates_data = Some(data);
        }
        // Only a settled phase takes a background answer; a check, download or install the
        // user started keeps its own state, and background failures stay quiet.
        let settled = matches!(self.client_update_phase,
            ClientUpdatePhase::Idle | ClientUpdatePhase::Current { .. } | ClientUpdatePhase::Error { context: ErrorContext::Check, .. });
        match found.desktop {
            Some(Ok(Some(offer))) if settled => {
                self.client_update_phase = ClientUpdatePhase::Available { offer, checked_at_ms: self_update::now_ms() };
            }
            Some(Ok(None)) if matches!(self.client_update_phase, ClientUpdatePhase::Idle) => {
                self.client_update_phase = ClientUpdatePhase::Current { checked_at_ms: self_update::now_ms() };
            }
            _ => {}
        }
    }

    pub(super) fn update_plan(&self) -> Plan {
        use ClientUpdatePhase::*;
        let desktop = match &self.client_update_phase {
            Available { offer, .. } | Ready { offer, .. } if self.client_update_env.manual_reason.is_none() && self.scopes().can_read => Some(offer.version.clone()),
            _ => None,
        };
        let mut hosts = Vec::new();
        if self.scopes().can_manage_limits {
            for peer in &self.fleet.peers {
                if let (Some(view), Some(version)) = (&peer.status, &peer.version)
                    && peer.control && peer.error.is_none() && self.fleet.peers_error.is_none()
                    && view.available && !view.updating() && view.backend_version != *version
                {
                    hosts.push(Target { peer: Some(peer.id.clone()), instance: view.instance_id.clone(), name: peer.label.clone(), version: version.clone() });
                }
            }
            if let Some(data) = &self.updates_data && let Some(view) = &data.host_update
                && let Some(version) = data.release_check.as_ref().filter(|r| r.available).and_then(|r| r.version.as_ref())
                && view.available && !view.updating() && self.fleet.host_read_error.is_none()
                && view.backend_version != *version && !(hosting::coordinates_local_host() && desktop.is_some())
            {
                hosts.push(Target { peer: None, instance: view.instance_id.clone(), name: "Hosting computer".into(), version: version.clone() });
            }
        }
        Plan { desktop, hosts }
    }

    pub(super) fn fleet_busy(&self) -> bool { self.fleet.applying.is_some() }

    pub(super) fn confirm_plan(&mut self) {
        if self.update_check_pending() { return; }
        let Some(plan) = self.fleet.confirm.take() else { return };
        let current = self.update_plan();
        if self.fleet_busy() || plan.count() == 0 || !plan.hosts.iter().all(|t| current.hosts.contains(t))
            || (plan.desktop.is_some() && plan.desktop != current.desktop) {
            self.fleet.feedback = Some(PLAN_CHANGED.into());
            return;
        }
        self.fleet.feedback = None;
        let download = plan.desktop.is_some() && matches!(self.client_update_phase, ClientUpdatePhase::Available { .. });
        self.fleet.applying = Some(plan);
        self.client_update_confirm_install = false;
        if download { self.request_client_update_download(); }
    }

    pub(crate) fn host_reconnecting(&self) -> bool {
        self.updates_data.as_ref().and_then(|d| d.host_update.as_ref()).is_some_and(HostUpdateView::updating)
    }

    pub(crate) fn reconnect_message(&self) -> &'static str {
        if self.fleet.offline_long { "Host is offline. Open Tot on the hosting computer to reconnect." }
        else if self.host_reconnecting() { "Host is updating. Reconnecting…" }
        else { "Reconnecting to the hosting computer…" }
    }

    fn read_peers(&mut self) {
        if self.scopes().can_manage_limits && !self.fleet.peers_read.is_pending() {
            let client = self.client.clone();
            self.fleet.peers_read.request((), move |_| client.peer_updates());
        }
    }

    /// A check the user can see is still running: the host read or this desktop's release check.
    pub(crate) fn update_check_pending(&self) -> bool {
        self.fleet.checking_host || self.fleet.checking_desktop
    }

    /// This desktop has a confirmed answer worth keeping on screen while it is checked again.
    pub(super) fn client_update_has_result(&self) -> bool {
        matches!(self.client_update_phase,
            ClientUpdatePhase::Current { .. } | ClientUpdatePhase::Available { .. } | ClientUpdatePhase::Ready { .. }
            | ClientUpdatePhase::Error { retained_offer: Some(_), .. } | ClientUpdatePhase::Error { retained_staged: Some(_), .. })
    }

    /// Settings › Updates › Check for updates. The last confirmed results stay in place until
    /// fresh ones land, so the page, its cards and the sidebar indicator never blink.
    pub(super) fn refresh_update_page(&mut self) {
        if self.update_check_pending() {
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
        if self.fleet.feedback.as_deref().is_some_and(|f| f == CHECK_FAILED || f == PLAN_CHANGED) {
            self.fleet.feedback = None;
        }
    }

    pub(super) fn poll_fleet(&mut self, now: f64) -> bool {
        let mut changed = false;
        if let Some(result) = self.fleet.status_read.take() {
            match result {
                Ok(view) => {
                    self.updates_data.get_or_insert_with(Default::default).host_update = Some(view);
                    self.fleet.disconnected_since = None;
                    self.fleet.host_read_error = None;
                }
                Err(e) => {
                    if disconnected(&e) { self.fleet.disconnected_since.get_or_insert(now); }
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
                            peer.status = self.fleet.peers.iter().find(|old| old.id == peer.id).and_then(|old| old.status.clone());
                        }
                    }
                    self.fleet.peers = peers; self.fleet.peers_error = None;
                }
                Err(e) => self.fleet.peers_error = Some(if e.contains("404") || e.contains("Not found") {
                    "Update the hosting computer to manage linked computers here.".into()
                } else { "Couldn’t check linked computers.".into() }),
            }
            changed = true;
        }

        if let Some(results) = self.fleet.starts.take() {
            let mut failures = vec![];
            for (target, result) in results {
                match result {
                    Ok(view) => if let Some(id) = &target.peer {
                        if let Some(peer) = self.fleet.peers.iter_mut().find(|p| &p.id == id) { peer.status = Some(view); }
                    } else { self.updates_data.get_or_insert_with(Default::default).host_update = Some(view); },
                    Err(error) => failures.push(format!("{}: {}", target.name, if disconnected(&error) { "Connection interrupted. Check its status before retrying." } else { &error })),
                }
            }
            self.fleet.dispatching = false;
            let plan = self.fleet.applying.take();
            if !failures.is_empty() {
                self.fleet.feedback = Some(failures.join("\n"));
            } else if let Some(version) = plan.and_then(|p| p.desktop)
                && matches!(&self.client_update_phase, ClientUpdatePhase::Ready { staged, .. } if staged.version == version) {
                self.confirm_client_update_install();
            }
            self.fleet.next = 0.;
            changed = true;
        }
        if let Some(plan) = self.fleet.applying.as_ref() && !self.fleet.dispatching {
            let staged = match (&plan.desktop, &self.client_update_phase) {
                (None, _) => true,
                (Some(v), ClientUpdatePhase::Ready { staged, .. }) => v == &staged.version,
                _ => false,
            };
            if staged {
                let targets = plan.hosts.clone();
                let client = self.client.clone();
                self.fleet.dispatching = true;
                self.fleet.starts.request((), move |_| targets.into_iter().map(|t| {
                    let result = match &t.peer {
                        Some(id) => client.start_peer_update(id, &t.instance, &t.version),
                        None => client.start_host_update(&t.instance, &t.version),
                    };
                    (t, result)
                }).collect());
                changed = true;
            } else if !matches!(self.client_update_phase, ClientUpdatePhase::Downloading { .. }) {
                self.fleet.applying = None;
                changed = true;
            }
        }
        if let Some(found) = self.fleet.discovery.take() {
            self.apply_discovery(found);
            changed = true;
        }
        if self.scopes().can_read {
            let on_page = self.active == Some(DesktopSurface::Settings) && self.settings_tab == SettingsTab::Updates;
            let due = *self.fleet.discover_at.get_or_insert(now + DISCOVERY_FIRST);
            if on_page {
                self.fleet.discover_at = Some(now + DISCOVERY_EVERY);
            } else if now >= due {
                self.fleet.discover_at = Some(now + DISCOVERY_EVERY);
                self.discover_updates();
            }
        }
        if self.scopes().can_read && now >= self.fleet.next {
            let on_page = self.active == Some(DesktopSurface::Settings) && self.settings_tab == SettingsTab::Updates;
            if !self.updates_load.is_pending() && !self.fleet.status_read.is_pending() && !self.fleet.dispatching {
                let client = self.client.clone();
                self.fleet.status_read.request((), move |_| client.update_status());
            }
            if on_page && !self.fleet.dispatching { self.read_peers(); }
            let active = self.host_reconnecting() || self.fleet.peers.iter().any(|p| p.status.as_ref().is_some_and(HostUpdateView::updating));
            self.fleet.next = now + if active || on_page && self.fleet.host_read_error.is_some() { 4. } else { 30. };
        }
        let offline_long = self.fleet.disconnected_since.is_some_and(|t| now - t >= 90.);
        changed |= self.fleet.offline_long != offline_long;
        self.fleet.offline_long = offline_long;
        changed
    }
}

impl DesktopClient {
    pub(super) fn peer_updates(&self) -> Result<Vec<Peer>, String> { self.get_json("/api/linked-host-updates") }
    pub(super) fn update_status(&self) -> Result<HostUpdateView, String> { self.get_json("/api/host-app-update") }
    fn start_peer_update(&self, id: &str, instance: &str, version: &str) -> Result<HostUpdateView, String> {
        self.post_json("/api/linked-host-updates", &serde_json::json!({"id": id, "instanceId": instance, "version":version}))
    }
}
