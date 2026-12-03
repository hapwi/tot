use super::{DesktopSurfacesState, DesktopSurface, DesktopClient, SettingsTab, hosting};
use super::models::HostUpdateView;
use super::self_update::ClientUpdatePhase;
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
    offline_long: bool,
    pub disconnected_since: Option<f64>,
}

pub(crate) fn disconnected(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    ["502", "503", "504", "could not reach", "couldn’t reach", "could not connect"].iter().any(|part| s.contains(part))
}

impl DesktopSurfacesState {
    pub(super) fn set_fleet_waker(&mut self, wake: rune::Waker) {
        self.fleet.peers_read.set_waker(wake.clone());
        self.fleet.status_read.set_waker(wake.clone());
        self.fleet.starts.set_waker(wake);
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
        let Some(plan) = self.fleet.confirm.take() else { return };
        let current = self.update_plan();
        if self.fleet_busy() || plan.count() == 0 || !plan.hosts.iter().all(|t| current.hosts.contains(t))
            || (plan.desktop.is_some() && plan.desktop != current.desktop) {
            self.fleet.feedback = Some("Available updates changed. Check again.".into());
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

    pub(super) fn refresh_update_page(&mut self) {
        self.request_updates_load();
        self.request_client_update_check();
        self.read_peers();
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
