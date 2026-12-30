use super::{Browser, Capability, HOME, Tab, Viewport, capability, device_channel::{Channel, Incoming, Session}};
use crate::{browser_engine::{Cmd, DeviceCommandGuard, TabId, next_tab_id, safe_action::PageAction}, host::Host};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};

mod preview;
mod movie;
mod recording;

const TAB_LIMIT: usize = 128;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Key {
    thread_id: String,
    tab_id: String,
}

impl Key {
    fn from_json(value: &Value) -> Option<Self> {
        let key: Self = serde_json::from_value(value.clone()).ok()?;
        (identifier(&key.thread_id) && identifier(&key.tab_id)).then_some(key)
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Control { Idle, Tot, You }
impl Control {
    fn wire(self) -> Value {
        match self { Self::Idle => Value::Null, Self::Tot => json!("tot"), Self::You => json!("you") }
    }
}

pub(super) struct Binding {
    native_id: TabId,
    key: Key,
    control: Control,
    revision: u64,
    returned: bool,
    release: Option<String>,
    active_at: Option<Instant>,
    observation_scope: uuid::Uuid,
    command_epoch: Arc<AtomicBool>,
}

impl Drop for Binding {
    fn drop(&mut self) {
        self.command_epoch.store(false, Ordering::Release);
        crate::browser_engine::set_bot_input(self.native_id, false);
    }
}

impl Binding {
    pub(super) fn invalidate_observation(&mut self) {
        self.observation_scope = uuid::Uuid::new_v4();
        self.command_epoch.store(false, Ordering::Release);
        self.command_epoch = Arc::new(AtomicBool::new(true));
    }

    fn command_guard(&self, session: &Session) -> DeviceCommandGuard {
        DeviceCommandGuard { session: session.guard(), binding: self.command_epoch.clone() }
    }

    fn new(native_id: TabId, key: Key, reserve: bool) -> Self {
        crate::browser_engine::set_bot_input(native_id, reserve);
        Self {
            native_id, key, control: if reserve { Control::Tot } else { Control::Idle },
            revision: 0, returned: false, release: None, active_at: None, observation_scope: uuid::Uuid::new_v4(),
            command_epoch: Arc::new(AtomicBool::new(true)),
        }
    }
    fn report(&self, kind: &str, local_id: uuid::Uuid) -> Value {
        json!({
            "type": kind, "threadId": self.key.thread_id, "tabId": self.key.tab_id,
            "localTabId": local_id.to_string(), "controlledBy": self.control.wire(),
            "controlRevision": self.revision, "returnedToTot": self.returned,
        })
    }
    fn change_control(&mut self, control: Control) {
        if self.control != control {
            self.returned = self.control == Control::You && control == Control::Tot;
            self.revision += 1;
            self.control = control;
            self.invalidate_observation();
            crate::browser_engine::set_bot_input(self.native_id, control == Control::Tot);
        }
    }
}

#[derive(Default)]
pub(super) struct Device {
    channel: Option<Channel>,
    client_id: Option<String>,
    session: Option<Session>,
    reveal: bool,
    request: u64,
    pending: Vec<Pending>,
    recording: Option<recording::Recording>,
}
struct Pending {
    request: u64,
    request_id: String,
    id: TabId,
    key: Key,
    revision: u64,
    session: Session,
    deadline: Instant,
    navigation: Option<bool>,
    wait: Option<preview::Wait>,
    capture: Option<String>,
    observation: Option<(String, Value)>,
}
pub(super) const DEVICE_CAPTURE: u64 = 1 << 63;

fn identifier(value: &str) -> bool { !value.is_empty() && value.len() < 500 }
fn safe_url(url: &str) -> Option<String> {
    if url == HOME { return Some(HOME.into()); }
    if url.len() > 16_384 || url.trim() != url || url.contains(char::is_control) { return None; }
    let parsed = reqwest::Url::parse(url).ok()?;
    (matches!(parsed.scheme(), "http" | "https") && parsed.has_host()
        && parsed.username().is_empty() && parsed.password().is_none()).then(|| parsed.to_string())
}
fn page_url(tab: &Tab) -> String { safe_url(&tab.url).unwrap_or_else(|| HOME.into()) }
fn local_id(value: &Value) -> Option<uuid::Uuid> {
    value.as_str().and_then(|s| uuid::Uuid::parse_str(s).ok())
}
fn reply(session: &Session, id: &str, result: Value) {
    session.send(json!({ "type": "managed-tabs", "requestId": id, "result": result }));
}
fn fail(code: &str) -> Value { json!({ "error": code }) }

impl Device {
    pub(super) fn tab_closed(&mut self, tab: &Tab) {
        if let (Some(session), Some(binding)) = (&self.session, &tab.binding) {
            session.send(binding.report("closed", tab.local_id));
        }
    }
}

impl Browser {
    pub fn start_device_browser(&mut self, host: Host, hosting_here: bool, wake: Option<rune::Waker>) {
        if self.device.channel.is_none()
            && matches!(capability(), Capability::Embedded | Capability::NativeWindow)
            && !rune::is_headless()
        {
            self.device.channel = Channel::start(host, hosting_here, wake);
        }
    }
    pub fn browser_client_id(&self) -> Option<String> { self.device.client_id.clone() }
    pub(super) fn agent_connected(&self) -> bool {
        self.device.session.as_ref().is_some_and(Session::live)
    }
    pub fn take_device_reveal(&mut self) -> bool { std::mem::take(&mut self.device.reveal) }

    pub fn poll_device_browser(&mut self, window_visible: bool) -> bool {
        let mut changed = false;
        let now = Instant::now();
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if self.chromium_pointer.is_some_and(|(id, _, end)| now >= end || self.tab().is_none_or(|t| t.id != id || !t.bot_controlled())) {
            self.chromium_pointer = None;
            changed = true;
        }
        // A Chromium dialog can suspend the renderer before an action replies.
        // Revoke that action immediately so it cannot resume after takeover.
        for i in (0..self.device.pending.len()).rev() {
            let pending = &self.device.pending[i];
            if let Some(index) = self.tabs.iter().position(|t| t.id == pending.id
                && t.binding.as_ref().is_some_and(|b| b.key == pending.key && b.revision == pending.revision))
                && let Some(required) = self.handoff_required(index)
            {
                self.tabs[index].binding.as_mut().unwrap().invalidate_observation();
                let pending = self.device.pending.swap_remove(i);
                reply(&pending.session, &pending.request_id, required);
            }
        }
        self.poll_waits(now);
        // Keep a completed read even when Chromium stalls on the optional PNG.
        while let Some(id) = self.device.pending.iter().find(|pending|
            pending.observation.is_some() && pending.deadline <= now + Duration::from_millis(400)
        ).map(|pending| pending.request) {
            self.finish_device_capture(id, Err("Image capture timed out".into()));
        }
        self.device.pending.retain(|pending| {
            if !pending.session.live() { return false; }
            if now >= pending.deadline {
                reply(&pending.session, &pending.request_id, fail("failed"));
                return false;
            }
            true
        });
        for _ in 0..192 {
            let Some(event) = self.device.channel.as_ref().and_then(|c| c.incoming.try_recv().ok()) else { break; };
            match event {
                Incoming::Registered(id) => {
                    changed |= self.device.client_id.as_ref() != Some(&id);
                    self.device.client_id = Some(id);
                }
                Incoming::Command(session, value) if session.live() => {
                    changed |= !self.agent_connected();
                    self.device.session = Some(session.clone());
                    changed |= self.device_command(&session, &value, window_visible);
                }
                Incoming::Command(..) => {}
                Incoming::Disconnected => {
                    changed |= self.device.session.take().is_some();
                }
            }
        }
        changed |= self.poll_recording(Instant::now());
        changed
    }

    pub(crate) fn device_wake(&self) -> Option<Duration> {
        let now = Instant::now();
        let next = self.device.pending.iter().map(|p| {
            let next = p.wait.as_ref().and_then(|w| w.next).unwrap_or(p.deadline);
            next.min(p.deadline).saturating_duration_since(now)
        }).chain(self.device.recording.as_ref().map(|r| r.wake(now))).min();
        // One deadline for the last visible point. Background actions never
        // start a cursor timer or clear a later action's pointer.
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        let next = next.into_iter().chain(self.chromium_pointer.map(|(_, _, end)| end.saturating_duration_since(now))).min();
        next
    }

    pub(super) fn device_command(&mut self, session: &Session, message: &Value, window_visible: bool) -> bool {
        match message["type"].as_str() {
            Some("cancel-recording") => return self.cancel_recording(message),
            Some("inventory") => {
                for tab in &mut self.tabs {
                    if let Some(binding) = &mut tab.binding {
                        binding.invalidate_observation();
                        session.send(binding.report("attached", tab.local_id));
                    }
                }
                return false;
            }
            Some("manage-tabs") => {
                let Some(request) = message["requestId"].as_str().filter(|s| identifier(s)) else { return false; };
                if message["operation"] == "action" {
                    self.device_action(session, request, message);
                    return true;
                }
                let (status, changed) = self.manage_device_tabs(session, message, window_visible);
                reply(session, request, status);
                return changed;
            }
            Some("open" | "release-control" | "close") => {}
            // This WebKit transport never consumes CDP, injected JS, or Chromium pointer frames.
            _ => return false,
        }
        let Some(key) = Key::from_json(message) else { return false; };
        let bound = self.tabs.iter().position(|tab| tab.binding.as_ref().is_some_and(|b| b.key == key));
        if let Some(index) = bound.filter(|i| self.tabs[*i].private_sign_in) {
            let tab = &mut self.tabs[index];
            let binding = tab.binding.as_mut().unwrap();
            if message["type"] == "open" {
                session.send(binding.report("attached", tab.local_id));
            } else if message["type"] == "release-control" {
                binding.change_control(Control::Idle);
                session.send(binding.report("control-changed", tab.local_id));
                session.send(json!({"type":"control-released", "threadId":key.thread_id, "tabId":key.tab_id, "releaseId":message["releaseId"]}));
            }
            return false;
        }
        if message["type"] == "open" {
            return self.open_device_tab(session, message, key, bound);
        }
        let Some(index) = bound else { return false; };
        let tab = &mut self.tabs[index];
        let binding = tab.binding.as_mut().unwrap();
        if message["type"] == "release-control" {
            let Some(release) = message["releaseId"].as_str().filter(|s| identifier(s)) else { return false; };
            if binding.release.as_deref() != Some(release) {
                binding.release = Some(release.into());
                if binding.control == Control::Tot { binding.change_control(Control::Idle); }
                session.send(binding.report("control-changed", tab.local_id));
            }
            session.send(json!({ "type": "control-released", "threadId": key.thread_id, "tabId": key.tab_id, "releaseId": release }));
            return true;
        }
        if tab.agent_disposable && binding.control != Control::You && !tab.floating && !self.device.pending.iter().any(|p| p.id == tab.id) {
            self.close_tab(index);
            return true;
        }
        false
    }

    fn open_device_tab(&mut self, session: &Session, message: &Value, key: Key, bound: Option<usize>) -> bool {
        let error = |reason| session.send(json!({
            "type": "error", "threadId": key.thread_id, "tabId": key.tab_id, "message": reason,
        }));
        let index = if !message["localTabId"].is_null() {
            let index = local_id(&message["localTabId"]).and_then(|id| self.tabs.iter()
                .position(|tab| tab.local_id == id && tab.shareable()));
            let Some(index) = index else {
                session.send(json!({ "type": "closed", "threadId": key.thread_id, "tabId": key.tab_id }));
                return false;
            };
            if bound.is_some_and(|bound| bound != index) || self.tabs[index].binding.as_ref().is_some_and(|b| b.key != key) {
                error("The browser tab binding changed.");
                return false;
            }
            index
        } else if let Some(index) = bound {
            index
        } else {
            let url = if message["url"].is_null() { Some(HOME.into()) } else { message["url"].as_str().and_then(safe_url) };
            let Some(url) = url else {
                error("This browser can only open HTTP and HTTPS web addresses.");
                return false;
            };
            if self.tabs.len() >= TAB_LIMIT {
                error("Close an unused browser tab before opening a new one.");
                return false;
            }
            let index = self.tabs.len();
            self.add_tab(next_tab_id(), url);
            self.tabs[index].agent_disposable = true;
            index
        };
        let tab = &mut self.tabs[index];
        let binding = tab.binding.get_or_insert_with(|| Binding::new(tab.id, key, message["localTabId"].is_null()));
        session.send(binding.report("attached", tab.local_id));
        true
    }

    fn manage_device_tabs(&mut self, session: &Session, message: &Value, window_visible: bool) -> (Value, bool) {
        let op = message["operation"].as_str().unwrap_or_default();
        if op == "list" {
            if self.tabs.len() > TAB_LIMIT { return (fail("failed"), false); }
            let tabs: Vec<_> = self.tabs.iter().enumerate().filter(|(_, tab)| tab.shareable())
                .map(|(i, tab)| json!({
                    "localTabId": tab.local_id.to_string(), "url": page_url(tab),
                    "selected": window_visible && self.route_visible && self.active == i, "binding": tab.binding.as_ref().map(|b| &b.key),
                })).collect();
            return (json!({ "tabs": tabs, "ownedTabCleanup": true }), false);
        }
        let Some(id) = local_id(&message["localTabId"]) else { return (fail("failed"), false); };
        let Some(index) = self.tabs.iter().position(|tab| tab.local_id == id && tab.shareable()) else {
            return (if op == "close" { json!({ "status": "already-closed" }) } else { fail("changed") }, false);
        };
        let tab = &self.tabs[index];
        let binding = tab.binding.as_ref();
        let pending = self.device.pending.iter().any(|p| p.id == tab.id);
        let busy = pending || tab.floating || binding.is_some_and(|b| b.control == Control::You);
        match op {
            "close" => {
                let expected_owner = &message["expectedOwner"];
                if !expected_owner.is_null() {
                    if binding.is_none_or(|b| Some(&b.key) != Key::from_json(expected_owner).as_ref()) {
                        return (fail("changed"), false);
                    }
                } else if message["expectedUrl"].as_str() != Some(page_url(tab).as_str()) {
                    return (fail("changed"), false);
                }
                if busy || binding.is_none() || !tab.agent_disposable {
                    return (fail("protected"), false);
                }
                self.close_tab(index);
                (json!({ "status": "closed" }), true)
            }
            "sign-in" => {
                if busy || !window_visible || !tab.committed || tab.loading || tab.error.is_some() ||
                    binding.is_none_or(|b| b.control != Control::Tot ||
                        Some(&b.key) != Key::from_json(&message["binding"]).as_ref() ||
                        Some(b.revision) != message["revision"].as_u64()) {
                    return (fail("busy"), false);
                }
                let url = page_url(tab);
                if !url.starts_with("https://") || message["expectedUrl"].as_str() != Some(url.as_str()) {
                    return (fail("changed"), false);
                }
                let id = tab.id;
                self.select(index);
                self.privatize_sign_in(id);
                self.device.reveal = true;
                (json!({ "status": "revealed" }), true)
            }
            "reveal" | "resize" => {
                if binding.is_none_or(|b| Some(&b.key) != Key::from_json(&message["binding"]).as_ref()) {
                    return (fail("changed"), false);
                }
                if op == "reveal" {
                    if !window_visible || binding.is_some_and(|b| b.control == Control::You) {
                        return (fail("busy"), false);
                    }
                    if tab.error.is_some() { return (fail("load-failed"), false); }
                    if !tab.blank() && !tab.committed { return (fail("unavailable"), false); }
                    let id = tab.id;
                    if tab.floating { self.send(Cmd::Float { id, active: false }); }
                    self.select(index);
                    self.device.reveal = true;
                    return (json!({ "status": "revealed" }), true);
                }
                if busy || binding.is_none_or(|b| b.control != Control::Tot) { return (fail("busy"), false); }
                let viewport = &message["viewport"];
                let size = if viewport.is_null() { Some(Viewport::Fit) } else { preview::dimensions(viewport) };
                let Some(viewport) = size else { return (fail("resize-failed"), false); };
                (json!({ "status": "resized", "viewport": self.resize_tab(index, viewport) }), true)
            }
            "claim" => {
                let recent = |at: Instant| at.elapsed() < Duration::from_millis(1500);
                if busy || tab.human_at.is_some_and(recent) || binding.is_some_and(|b| b.active_at.is_some_and(recent)) {
                    return (fail("busy"), false);
                }
                let (Some(previous), Some(target)) = (Key::from_json(&message["previous"]), Key::from_json(&message["target"])) else {
                    return (fail("changed"), false);
                };
                let Some(binding) = binding.filter(|b| b.key == previous) else { return (fail("changed"), false); };
                if message["expectedUrl"].as_str() != Some(page_url(tab).as_str())
                    || self.tabs.iter().enumerate().any(|(i, t)| i != index && t.binding.as_ref().is_some_and(|b| b.key == target)) {
                    return (fail("changed"), false);
                }
                if previous == target {
                    let binding = self.tabs[index].binding.as_mut().unwrap();
                    binding.change_control(Control::Tot);
                    session.send(binding.report("control-changed", id));
                } else {
                    session.send(binding.report("detached", id));
                    self.tabs[index].binding.take();
                    let binding = Binding::new(self.tabs[index].id, target, true);
                    session.send(binding.report("attached", id));
                    self.tabs[index].binding = Some(binding);
                }
                (json!({ "status": "claimed" }), true)
            }
            _ => (fail("failed"), false),
        }
    }

    pub(super) fn device_viewport(&self, index: usize, viewport: Viewport) -> (u16, u16) {
        let fit = self.shown.get().filter(|(id, ..)| *id == self.tabs[index].id)
            .and(self.panel_rect.map(|[_, _, w, h]| (w, h)));
        let size = match (viewport.dimensions(), fit) {
            (Some(size), Some(_)) if crate::browser_engine::chromium_requested() => size,
            (Some((w, h)), Some((fw, fh))) => (w.min(fw - 20.), h.min(fh - 20.)),
            (Some(size), None) | (None, Some(size)) => size,
            (None, None) => (800., 600.),
        };
        (size.0.round().clamp(1., 3840.) as u16, size.1.round().clamp(1., 3840.) as u16)
    }
    pub(super) fn parked_viewport_size(&self, width: u16, height: u16) -> [i32; 2] {
        // GTK's Wayland allocations take logical units. Wry's embedded bounds take pixels.
        let scale = if capability() == Capability::NativeWindow { 1. } else { self.scale };
        [(f32::from(width) * scale).round() as i32, (f32::from(height) * scale).round() as i32]
    }

    fn handoff_required(&self, index: usize) -> Option<Value> {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        {
            let tab = self.tabs.get(index).filter(|t| t.bot_controlled() && t.shareable())?;
            let step = self.engine.as_ref()?.chromium.as_ref()?.human_step(tab.id)?;
            let id = &tab.binding.as_ref()?.key.tab_id;
            let message = format!("{} Pause and ask the user to take control of this tab. Wait for hand back, then take a fresh snapshot.", step.description());
            let mut data = json!({"tabId":id, "browserError":message});
            self.dialog_info(index, &mut data);
            return Some(json!({"status":"acted","data":data}));
        }
        #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
        { let _ = index; None }
    }

    fn device_action(&mut self, session: &Session, request: &str, message: &Value) {
        let Some(index) = local_id(&message["localTabId"]).and_then(|id| self.tabs.iter()
            .position(|t| t.local_id == id)) else {
            return reply(session, request, fail("changed"));
        };
        let tab = &self.tabs[index];
        let Some(binding) = tab.binding.as_ref().filter(|b| Some(&b.key) == Key::from_json(&message["binding"]).as_ref()) else {
            return reply(session, request, fail("changed"));
        };
        if !session.live() || message.get("controlRevision").is_some_and(|v| v.as_u64() != Some(binding.revision)) {
            return reply(session, request, fail("changed"));
        }
        let op = message["action"].as_str().unwrap_or_default();
        if !tab.shareable() {
            if tab.private_sign_in && op == "status" {
                return reply(session, request, json!({"status":"acted","data":{
                    "tabId":binding.key.tab_id,"privateSignIn":true,
                    "controlNote":"Wait for the user to hand back this tab. Do not open another tab."
                }}));
            }
            return reply(session, request, fail("busy"));
        }
        let Some(args) = message["input"].as_object() else { return reply(session, request, fail("failed")); };
        let readonly = matches!(op, "status" | "snapshot" | "wait_for");
        if op != "status" && (binding.control != Control::Tot || tab.floating) {
            return reply(session, request, fail("busy"));
        }
        if op != "status" && reqwest::Url::parse(&page_url(tab)).is_ok_and(|url|
            matches!(url.host_str(), Some("www.google.com" | "google.com")) && url.path().starts_with("/sorry/")) {
            return reply(session, request, fail("verification-required"));
        }
        if op == "status" {
            return reply(session, request, json!({ "status": "acted", "data": self.device_status(index) }));
        }
        if op == "dialog" {
            let result = self.respond_to_dialog(index, &message["input"]);
            return reply(session, request, result);
        }
        if let Some(required) = self.handoff_required(index)
            && (op != "upload" || required["data"]["fileChooser"]["pending"] != true)
        {
            return reply(session, request, required);
        }
        if self.device.pending.iter().any(|p| p.id == tab.id) || self.device.pending.len() >= 16 {
            return reply(session, request, fail("busy"));
        }
        let id = tab.id;
        if matches!(op, "recording_start" | "recording_stop") {
            return self.recording_action(index, session, request, message);
        }
        if op == "resize" {
            let Some(viewport) = preview::viewport(&message["input"]) else { return reply(session, request, fail("resize-failed")); };
            let size = self.resize_tab(index, viewport);
            let mut data = self.device_status(index);
            data["viewport"] = size;
            return reply(session, request, json!({"status":"acted","data":data}));
        }
        if op == "navigate" {
            if args.keys().any(|k| !matches!(k.as_str(), "url" | "reload" | "readiness" | "timeoutMs")) {
                return reply(session, request, fail("unsupported"));
            }
            let guard = binding.command_guard(session);
            match (args.get("url").and_then(Value::as_str).and_then(safe_url), args.get("reload")) {
                (Some(url), None) => {
                    let tab = &mut self.tabs[index];
                    tab.last_site_origin = None;
                    tab.url = url.clone();
                    tab.loading = true;
                    tab.title.clear();
                    tab.error = None;
                    if self.active == index && self.address_edit.is_none() { self.sync_address(); }
                    self.send(Cmd::DeviceNavigate { id, url: Some(url), guard });
                }
                (None, Some(Value::Bool(true))) if !args.contains_key("url") => {
                    if !self.opened.contains(&id) { return reply(session, request, fail("unavailable")); }
                    self.tabs[index].loading = true;
                    self.send(Cmd::DeviceNavigate { id, url: None, guard });
                }
                _ => return reply(session, request, fail("failed")),
            }
            self.tabs[index].binding.as_mut().unwrap().active_at = Some(Instant::now());
            // 'none' reports a dispatched navigation, never a completed load.
            if args.get("readiness").and_then(Value::as_str) == Some("none") {
                return reply(session, request, json!({ "status": "acted", "data": self.device_status(index) }));
            }
            self.queue_device_action(session, request, index, args.get("timeoutMs"), true);
            return;
        }
        let Some(mut action) = PageAction::decode(op, args) else { return reply(session, request, fail("unsupported")); };
        if op == "upload" {
            #[cfg(all(feature = "chromium", any(target_os = "macos", target_os = "linux")))]
            {
                let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) else {
                    return reply(session, request, fail("unsupported"));
                };
                if !engine.consume_blocked_picker(id) && !args.contains_key("locator") {
                    return reply(session, request, fail("changed"));
                }
            }
            #[cfg(not(all(feature = "chromium", any(target_os = "macos", target_os = "linux"))))]
            return reply(session, request, fail("unsupported"));
        }
        if op == "wait_for" {
            let timeout = args.get("timeoutMs").and_then(Value::as_u64).unwrap_or(5000);
            let only_blank = tab.blank() && args.get("urlIncludes").and_then(Value::as_str).is_some_and(|s| HOME.contains(s))
                && !["text","selector","locator"].iter().any(|key| args.contains_key(*key));
            self.queue_device_action(session, request, index, Some(&json!(timeout)), false);
            let pending = self.device.pending.last_mut().unwrap();
            if only_blank {
                let pending = self.device.pending.pop().unwrap();
                self.wait_result(index, &pending, true);
            } else {
                action.probe_timeout(timeout.min(450));
                pending.wait = Some(preview::Wait { action, next: Some(Instant::now()), url: String::new() });
                self.poll_waits(Instant::now());
            }
            return;
        }
        if tab.blank() && readonly {
            let mut status = self.device_status(index);
            status["visibleText"] = json!("");
            status["accessibilityTree"] = json!("");
            status["interactiveElements"] = json!([]);
            if args.get("includeImage") == Some(&Value::Bool(true)) {
                status["omitted"] = json!("Rune cannot capture its blank start page.");
            }
            return reply(session, request, json!({ "status": "acted", "data": status }));
        }
        if !self.opened.contains(&id) || self.engine.is_none() || self.tabs[index].error.is_some() {
            return reply(session, request, fail("unavailable"));
        }
        let url = page_url(tab);
        let action = action.in_scope(binding.observation_scope);
        let guard = binding.command_guard(session);
        let chromium_timeout = json!(if op == "upload" { 125_000 } else {
            args.get("timeoutMs").and_then(Value::as_u64).unwrap_or(15_000) + 2000
        });
        let timeout = if crate::browser_engine::chromium_requested() {
            Some(&chromium_timeout)
        } else {
            args.get("timeoutMs")
        };
        let request = self.queue_device_action(session, request, index, timeout, false);
        if op == "upload" { self.device.pending.last_mut().unwrap().deadline = Instant::now() + Duration::from_secs(125); }
        if op == "snapshot" && args.get("includeImage") == Some(&Value::Bool(true)) {
            let pending = self.device.pending.last_mut().unwrap();
            pending.capture = Some(url.clone());
        }
        if !readonly { self.tabs[index].binding.as_mut().unwrap().active_at = Some(Instant::now()); }
        self.send(Cmd::DeviceAction { id, request, action, url, guard });
    }

    fn queue_device_action(&mut self, session: &Session, request: &str, index: usize, timeout: Option<&Value>, navigation: bool) -> u64 {
        let tab = &self.tabs[index];
        let binding = tab.binding.as_ref().unwrap();
        self.device.request += 1;
        let request_key = self.device.request;
        self.device.pending.push(Pending {
            request: request_key, request_id: request.into(), id: tab.id, key: binding.key.clone(),
            revision: binding.revision, session: session.clone(), deadline: Instant::now()
                + Duration::from_millis(timeout.and_then(Value::as_u64).unwrap_or(if navigation { 15000 } else { 4000 }).clamp(1, 30000)),
            navigation: navigation.then_some(false), wait: None,
            capture: None, observation: None,
        });
        request_key
    }

    pub(super) fn device_navigation_event(&mut self, id: TabId, event: Option<bool>) {
        let Some(pending) = self.device.pending.iter_mut().find(|p| p.id == id && p.navigation.is_some())
            else { return; };
        match event {
            Some(true) => pending.navigation = Some(true),
            Some(false) if pending.navigation != Some(true) => {}
            _ => {
                let request = pending.request;
                self.finish_device_action(request, event.map(|_| json!({})));
            }
        }
    }

    pub(super) fn finish_device_capture(&mut self, request: u64, bytes: Result<Vec<u8>, String>) {
        let Some(pending) = self.device.pending.iter_mut().find(|p| p.request == request) else { return; };
        let Some((url, mut observation)) = pending.observation.take() else { return; };
        let current = self.tabs.iter().find(|t| t.id == pending.id).is_some_and(|t| page_url(t) == url);
        if !current { return self.finish_device_action(request, None); }
        if let Ok(bytes) = bytes && bytes.len() <= 2 * 1024 * 1024 {
            observation["image"] = json!(base64::engine::general_purpose::STANDARD.encode(bytes));
        } else {
            observation["omitted"] = json!("Rune could not capture a current, size-bounded image of this tab.");
        }
        self.finish_device_action(request, Some(observation));
    }

    pub(super) fn finish_device_action(&mut self, request: u64, observation: Option<Value>) {
        let Some(position) = self.device.pending.iter().position(|p| p.request == request) else { return; };
        let mut pending = self.device.pending.swap_remove(position);
        if !pending.session.live() { return; }
        if pending.wait.is_none() && Instant::now() >= pending.deadline {
            return reply(&pending.session, &pending.request_id, fail("failed"));
        }
        let Some(index) = self.tabs.iter().position(|t| t.id == pending.id && t.binding.as_ref()
            .is_some_and(|b| b.key == pending.key && b.revision == pending.revision)) else {
            return reply(&pending.session, &pending.request_id, fail("changed"));
        };
        if let Some(required) = self.handoff_required(index) {
            return reply(&pending.session, &pending.request_id, required);
        }
        if let Some(wait) = &mut pending.wait {
            let now = Instant::now();
            let matched = observation.as_ref().is_some_and(|v| v["matched"] == true)
                && wait.url == page_url(&self.tabs[index]);
            if matched || now >= pending.deadline {
                self.wait_result(index, &pending, matched && now < pending.deadline);
            } else {
                wait.next = Some(now + Duration::from_millis(100));
                self.device.pending.push(pending);
            }
            return;
        }
        let Some(Value::Object(mut observed)) = observation else { return reply(&pending.session, &pending.request_id, fail("failed")); };
        if !observed.contains_key("browserError") && let Some(url) = pending.capture.take() {
            let tab = &self.tabs[index];
            if url != page_url(tab) { return reply(&pending.session, &pending.request_id, fail("changed")); }
            if tab.binding.as_ref().is_some_and(|b| b.control == Control::Tot) && !tab.floating {
                let id = tab.id;
                pending.observation = Some((url.clone(), Value::Object(observed)));
                self.device.pending.push(pending);
                self.send(Cmd::AttachAnnotation { id, url, request: request | DEVICE_CAPTURE });
                return;
            }
            observed.insert("omitted".into(), json!("The tab changed or the user is controlling the page. No image was captured."));
        }
        if observed.get("imageOnly") == Some(&Value::Bool(true)) && !observed.contains_key("image") {
            return reply(&pending.session, &pending.request_id, fail("failed"));
        }
        if observed.contains_key("image") && self.tabs[index].binding.as_ref().is_none_or(|b| b.control != Control::Tot) {
            return reply(&pending.session, &pending.request_id, fail("changed"));
        }
        let Value::Object(mut data) = self.device_status(index) else { unreachable!() };
        data.extend(observed);
        reply(&pending.session, &pending.request_id, json!({ "status": "acted", "data": data }));
    }

    fn device_status(&self, index: usize) -> Value {
        let tab = &self.tabs[index];
        let key = &tab.binding.as_ref().unwrap().key;
        let url = page_url(tab);
        let title = tab.title.chars().take(400).collect::<String>();
        let (width, height) = self.device_viewport(index, tab.viewport);
        let mut data = json!({
            "viewport": {"width":width,"height":height},
            "available": true, "tabId": key.tab_id, "url": url,
            "title": title, "loading": tab.loading,
            "navStatus": { "_tag": if tab.error.is_some() { "LoadFailed" } else if tab.loading { "Loading" } else { "Success" }, "url": url, "title": title },
            "tabs": [{ "tabId": key.tab_id, "url": url, "title": title }],
            "profiles": [],
        });
        self.dialog_info(index, &mut data);
        self.recording_status(index, &mut data);
        #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
        if let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) {
            data["colorScheme"] = json!(engine.tab_scheme(tab.id));
        }
        data
    }

    pub(super) fn privatize_sign_in(&mut self, id: TabId) {
        let Some(tab) = self.tabs.get_mut(self.active).filter(|tab| tab.id == id) else { return; };
        if tab.floating || !tab.shareable() { return; }
        // Keep a paused agent binding so Hand back resumes the exact page. Private
        // pages are omitted from inventory and reject all page reads and actions.
        if let Some(binding) = tab.binding.as_mut().filter(|b| b.control != Control::Idle) {
            binding.change_control(Control::You);
            binding.invalidate_observation();
            if let Some(session) = &self.device.session {
                session.send(binding.report("control-changed", tab.local_id));
            }
        } else {
            self.device.tab_closed(tab);
            tab.binding.take();
        }
        tab.agent_disposable = false;
        tab.private_sign_in = true;
        self.device.pending.retain(|pending| {
            if pending.id != id { return true; }
            reply(&pending.session, &pending.request_id, fail("protected"));
            false
        });
        if self.annotation_pending.as_ref().is_some_and(|pending| pending.tab == id) {
            self.annotation_pending = None;
        }
    }

    pub(super) fn user_input(&mut self, index: usize) -> bool {
        let Some(tab) = self.tabs.get_mut(index) else { return false; };
        if tab.binding.as_ref().is_some_and(|b| b.control == Control::Tot) { return false; }
        tab.human_at = Some(Instant::now());
        tab.agent_disposable = false;
        if let Some(binding) = &mut tab.binding { binding.invalidate_observation(); }
        true
    }
    fn set_device_control(&mut self, index: usize, control: Control) {
        let Some(tab) = self.tabs.get_mut(index) else { return; };
        let Some(binding) = &mut tab.binding else { return; };
        if binding.control == control { return; }
        binding.change_control(control);
        if let Some(session) = &self.device.session {
            session.send(binding.report("control-changed", tab.local_id));
        }
    }
    pub(super) fn device_control_label(&self) -> Option<&'static str> {
        self.tab()?.shareable().then_some(())?;
        self.tab()?.binding.as_ref().and_then(|binding| match binding.control {
            Control::Tot => Some("Take control"),
            Control::You => Some("Hand back"),
            Control::Idle => None,
        })
    }
    pub(super) fn finish_private_sign_in(&mut self) {
        if self.tab().is_some_and(|t| t.extension_page) {
            self.close_tab(self.active);
            return;
        }
        let Some(tab) = self.tabs.get_mut(self.active).filter(|t| t.private_sign_in) else { return; };
        tab.private_sign_in = false;
        tab.human_at = Some(Instant::now());
        if tab.binding.as_ref().is_some_and(|b| b.control == Control::You && b.release.is_none()) {
            self.set_device_control(self.active, Control::Tot);
        }
        self.settle_control_notice();
    }
    pub(super) fn toggle_device_control(&mut self) {
        if self.tab().is_some_and(|t| t.private_sign_in) { return; }
        match self.tab().and_then(|t| t.binding.as_ref()).map(|b| b.control) {
            Some(Control::Tot) => self.set_device_control(self.active, Control::You),
            Some(Control::You) => self.set_device_control(self.active, Control::Tot),
            _ => {}
        }
        self.settle_control_notice();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_navigation_cannot_use_file_javascript_or_url_credentials() {
        for input in ["file:///tmp/private", "javascript:alert(1)", "data:text/html,x",
            "https://username:password@example.com", " https://example.com", "//example.com"] {
            assert!(safe_url(input).is_none(), "{input}");
        }
        assert_eq!(safe_url("https://example.com").as_deref(), Some("https://example.com/"));
        assert_eq!(safe_url(HOME).as_deref(), Some(HOME));
    }

    #[test]
    fn device_tab_commands_preserve_local_identity_focus_and_ownership() {
        let (session, outgoing) = Session::fixture();
        let mut browser = Browser::new();
        browser.new_tab("https://local.example/");
        browser.open_project_artifact("Private brief".into(), "<p>Protected</p>".into());
        browser.select(0);
        let foreground = browser.tabs[0].id;
        let open = json!({"type":"open", "threadId":"thread", "tabId":"agent", "url":"https://page.example/"});
        assert!(browser.device_command(&session, &open, true));
        let first: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(first["type"], "attached");
        assert_eq!(browser.tab().unwrap().id, foreground);
        let id = &first["localTabId"];
        let key = json!({"threadId":"thread", "tabId":"agent"});

        // Reconnecting an existing binding does not reload or duplicate the page.
        assert!(browser.device_command(&session, &open, true));
        let reattached: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(reattached["localTabId"], *id);
        assert_eq!(browser.tabs.len(), 3);
        let (list, _) = browser.manage_device_tabs(&session, &json!({"operation":"list"}), true);
        assert_eq!(list["tabs"].as_array().unwrap().len(), 2);

        let reveal = json!({"operation":"reveal", "localTabId":id, "binding":key});
        assert_eq!(browser.manage_device_tabs(&session, &reveal, false).0["error"], "busy");
        assert_eq!(browser.tab().unwrap().id, foreground);
        let background = browser.tabs.iter_mut().find(|tab| tab.local_id.to_string() == id.as_str().unwrap()).unwrap();
        background.error = Some("Connection refused".into());
        assert_eq!(browser.manage_device_tabs(&session, &reveal, true).0["error"], "load-failed");
        assert!(!browser.take_device_reveal());
        assert_eq!(browser.tab().unwrap().id, foreground);
        let background = browser.tabs.iter_mut().find(|tab| tab.local_id.to_string() == id.as_str().unwrap()).unwrap();
        background.error = None;
        background.committed = true;
        assert_eq!(browser.manage_device_tabs(&session, &reveal, true).0["status"], "revealed");
        assert!(browser.take_device_reveal());
        assert_eq!(browser.tab().unwrap().local_id.to_string(), id.as_str().unwrap());
        let resize = json!({"operation":"resize", "localTabId":id, "binding":key, "viewport":{"width":375,"height":667}});
        assert_eq!(browser.manage_device_tabs(&session, &resize, true).0["viewport"]["width"], 375);
        let queued_before_takeover = browser.tabs[browser.active].binding.as_ref().unwrap().command_guard(&session);
        assert!(queued_before_takeover.live());
        assert!(!browser.user_input(browser.active));
        assert_eq!(browser.device_control_label(), Some("Take control"));
        browser.toggle_device_control();
        assert!(!queued_before_takeover.live());
        assert!(browser.user_input(browser.active));
        assert_eq!(browser.manage_device_tabs(&session, &resize, true).0["error"], "busy");
        assert_eq!(browser.manage_device_tabs(&session, &json!({"operation":"close", "localTabId":id,
            "expectedOwner":{"threadId":"other","tabId":"agent"}, "expectedUrl":"https://page.example/"}), true).0["error"], "changed");
        assert_eq!(browser.manage_device_tabs(&session, &json!({"operation":"close", "localTabId":id,
            "expectedOwner":key, "expectedUrl":"https://page.example/"}), true).0["error"], "protected");
        assert_eq!(browser.tabs.len(), 3);

        browser.toggle_device_control();
        assert!(!queued_before_takeover.live(), "handback must not revive a queued command");
        let queued_before_claim = browser.tabs[browser.active].binding.as_ref().unwrap().command_guard(&session);
        assert!(queued_before_claim.live());
        // Model an idle page after the user's last input, without sleeping the test.
        browser.tabs[browser.active].human_at = None;
        let target = json!({"threadId":"next-thread", "tabId":"claimed"});
        let mut claim = json!({"operation":"claim", "localTabId":id, "previous":key, "target":target,
            "expectedUrl":"https://previous.example/"});
        assert_eq!(browser.manage_device_tabs(&session, &claim, true).0["error"], "changed");
        claim["expectedUrl"] = json!("https://page.example/");
        assert_eq!(browser.manage_device_tabs(&session, &claim, true).0["status"], "claimed");
        assert!(!queued_before_claim.live(), "a new owner must not inherit the previous owner's commands");
        assert_eq!(browser.manage_device_tabs(&session, &reveal, true).0["error"], "changed");
        assert_eq!(browser.manage_device_tabs(&session, &json!({"operation":"close", "localTabId":id,
            "expectedOwner":target, "expectedUrl":"https://page.example/"}), true).0["error"], "protected");
        assert_eq!(browser.tabs.len(), 3, "claiming cannot undo user interaction");
    }

    #[test]
    fn device_cleanup_only_closes_untouched_agent_tabs() {
        let (session, _outgoing) = Session::fixture();
        let mut browser = Browser::new();
        browser.new_tab("https://local.example/");
        let id = browser.tabs[0].local_id;
        let mut open = json!({"type":"open","threadId":"thread","tabId":"user","localTabId":id.to_string()});
        assert!(browser.device_command(&session, &open, true));
        let close = json!({"operation":"close","localTabId":id.to_string(),"expectedUrl":"https://local.example/"});
        assert_eq!(browser.manage_device_tabs(&session, &close, true).0["error"], "protected");
        open["type"] = json!("close");
        assert!(!browser.device_command(&session, &open, true));
        let fresh = json!({"type":"open","threadId":"thread","tabId":"agent","url":"https://agent.example/"});
        assert!(browser.device_command(&session, &fresh, true));
        let cleanup = json!({"operation":"close","localTabId":browser.tabs[1].local_id.to_string(),"expectedOwner":fresh});
        assert_eq!(browser.manage_device_tabs(&session, &cleanup, true).0["status"], "closed");
        assert_eq!(browser.tabs.len(), 1);
        assert_eq!(browser.tabs[0].local_id, id);
    }

    #[test]
    fn private_sign_in_card_returns_the_same_tab_and_revokes_old_reads() {
        let (session, outgoing) = Session::fixture();
        let mut browser = Browser::new();
        browser.device.session = Some(session.clone());
        let url = "https://sign-in.example/";
        let open = json!({"threadId":"worker","tabId":"owned","type":"open","url":url});
        browser.device_command(&session, &open, true);
        let tab = browser.tabs.iter_mut().find(|t| t.binding.is_some()).unwrap();
        tab.committed = true;
        tab.loading = false;
        let binding = tab.binding.as_mut().unwrap();
        binding.change_control(Control::Tot);
        let guard = binding.command_guard(&session);
        let mut request = json!({"operation":"sign-in","localTabId":tab.local_id.to_string(),
            "binding": binding.key, "revision":binding.revision, "expectedUrl":"https://wrong.example/"});
        assert_eq!(browser.manage_device_tabs(&session, &request, true).0, fail("changed"));
        request["expectedUrl"] = json!(url);
        assert!(browser.manage_device_tabs(&session, &request, true).1);
        assert!(!guard.live());
        assert!(!browser.tab().unwrap().shareable());
        while outgoing.try_recv().is_ok() {}
        request["action"] = json!("status");
        browser.device_action(&session, "private-status", &request);
        let status: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(status["result"]["data"]["privateSignIn"], true);
        assert!(!status.to_string().contains("sign-in.example"));
        request["action"] = json!("snapshot");
        browser.device_action(&session, "private-read", &request);
        let blocked: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(blocked["result"], fail("busy"));
        browser.finish_private_sign_in();
        let tab = browser.tab().unwrap();
        assert!(tab.shareable());
        let binding = tab.binding.as_ref().unwrap();
        assert_eq!(binding.key.tab_id, "owned");
        assert!(binding.control == Control::Tot && binding.returned);
    }

    #[test]
    fn private_sign_in_revokes_agent_access_and_protects_sign_in_popups() {
        use crate::browser_engine::Event;

        let (session, outgoing) = Session::fixture();
        let mut browser = Browser::new();
        browser.new_tab("https://sign-in.example/verify");
        let id = browser.tab().unwrap().id;
        let local_id = browser.tab().unwrap().local_id.to_string();
        browser.device.session = Some(session.clone());
        let key = json!({"threadId":"thread", "tabId":"existing"});
        let mut open = key.clone();
        open["type"] = json!("open");
        open["localTabId"] = json!(local_id);
        assert!(browser.device_command(&session, &open, true));
        outgoing.try_recv().unwrap();
        let guard = browser.tab().unwrap().binding.as_ref().unwrap().command_guard(&session);
        let pending = browser.queue_device_action(&session, "pending-snapshot", 0, None, false);
        assert!(guard.live());

        browser.privatize_sign_in(id);
        assert_eq!(browser.tab().unwrap().id, id);
        assert_eq!(browser.tab().unwrap().url, "https://sign-in.example/verify");
        assert!(!guard.live());
        let closed: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(closed["type"], "closed");
        let blocked: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(blocked["result"]["error"], "protected");
        browser.finish_device_action(pending, Some(json!({"visibleText":"credential fixture"})));
        assert!(outgoing.try_recv().is_err());

        assert!(!browser.device_command(&session, &open, true));
        let blocked: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(blocked["type"], "closed");
        browser.new_tab("https://unrelated.example/");
        browser.select(0);
        let popup = next_tab_id();
        browser.apply(Event::OpenTab { id: popup, opener: id, disposition: crate::browser_engine::Disposition::Active, url: "https://provider.example/".into() });
        assert_eq!(browser.tab().unwrap().id, popup);
        assert!(browser.tab().unwrap().private_sign_in);
        let (list, _) = browser.manage_device_tabs(&session, &json!({"operation":"list"}), true);
        let listed = list["tabs"].as_array().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["url"], "https://unrelated.example/");
        let local_id = browser.tab().unwrap().local_id.to_string();
        let (close, _) = browser.manage_device_tabs(&session, &json!({"operation":"close","localTabId":local_id}), true);
        assert_eq!(close["status"], "already-closed");
        assert_eq!(browser.tabs.len(), 3);
        browser.apply(Event::CloseTab { id: popup });
        assert_eq!(browser.tab().unwrap().id, id, "verification must return to its opener");
        assert!(browser.tab().unwrap().private_sign_in);
        browser.close_tab(1);
        browser.close_tab(0);
        assert!(browser.tabs.is_empty());
    }

    #[test]
    fn take_control_notice_clears_when_control_or_the_shown_tab_changes() {
        use crate::browser::TAKE_CONTROL_NOTICE;
        let (session, _outgoing) = Session::fixture();
        let mut browser = Browser::new();
        browser.new_tab("https://local.example/");
        let open = json!({"type":"open", "threadId":"thread", "tabId":"agent", "url":"https://page.example/"});
        assert!(browser.device_command(&session, &open, true));
        let bound = browser.tabs.iter().position(|tab| tab.binding.is_some()).unwrap();
        let other = 1 - bound;
        browser.select(bound);
        let blocked = |browser: &mut Browser| {
            browser.navigate("https://elsewhere.example/");
            browser.notice.clone()
        };
        assert_eq!(blocked(&mut browser).as_deref(), Some(TAKE_CONTROL_NOTICE));

        // Taking control replaces the instruction with "Hand back" at once, and navigation works.
        browser.toggle_device_control();
        assert_eq!(browser.device_control_label(), Some("Hand back"));
        assert_eq!(browser.notice, None);
        browser.navigate("https://elsewhere.example/");
        assert_eq!(browser.tabs[bound].url, "https://elsewhere.example/");
        assert!(browser.tabs[bound].loading);
        assert_eq!(browser.notice, None);

        // Handing back keeps Tot's control; changing tabs drops the notice about the other page.
        browser.toggle_device_control();
        assert_eq!(blocked(&mut browser).as_deref(), Some(TAKE_CONTROL_NOTICE));
        browser.select(other);
        assert_eq!(browser.notice, None);
        browser.select(bound);
        assert_eq!(browser.notice, None);

        // Tot releasing the page drops it on the next frame.
        assert_eq!(blocked(&mut browser).as_deref(), Some(TAKE_CONTROL_NOTICE));
        assert!(!browser.settle_control_notice());
        let release = json!({"type":"release-control", "threadId":"thread", "tabId":"agent", "releaseId":"done"});
        assert!(browser.device_command(&session, &release, true));
        assert_eq!(browser.device_control_label(), None);
        assert!(browser.settle_control_notice());
        assert_eq!(browser.notice, None);

        // Unrelated notices stay through control and tab changes.
        browser.notice = Some("Enter valid width and height in pixels.".into());
        browser.select(other);
        browser.select(bound);
        assert!(!browser.settle_control_notice());
        assert_eq!(browser.notice.as_deref(), Some("Enter valid width and height in pixels."));
    }
}
