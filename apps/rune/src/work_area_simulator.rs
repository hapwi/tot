//! Live viewer for host-owned simulators and emulators. The host remains the authority
//! for every frame and input. This worker never connects directly to a Mac or device helper.

use crate::{
    work_area::WorkAreaState,
    work_area_client::{SimulatorDevice, SimulatorHostState, SimulatorInventory, WorkAreaClient},
};
use rune::{Image, Latest, Phase, TextEdit, Waker};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::{self, BufRead, BufReader, Read},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

const MAX_SCREEN_BYTES: usize = 16 * 1024 * 1024;

pub struct RemoteSimulator {
    pub host: Option<SimulatorHostState>,
    pub session: Option<String>,
    pub view_id: Option<String>,
    pub opened_key: Option<String>,
    pub android: bool,
    pub screen: Option<Image>,
    pub stream_error: Option<String>,
    pub setting_up: bool,
    pub mac_host: TextEdit,
    pub mac_user: TextEdit,
    pub mac_alias: bool,
    pub setup: bool,
    /// Shows the Mac connection form when Macs are already registered.
    pub connect_open: bool,
    /// The host action in flight, so the panel can say what it is waiting for.
    pub pending: Option<&'static str>,
    /// The user closed the last session. The simulator keeps running on its Mac.
    pub released: bool,
    operation: Latest<Result<Reply, String>>,
    stream: Option<FrameStream>,
    input: Option<InputQueue>,
}

impl Default for RemoteSimulator {
    fn default() -> Self {
        Self {
            host: None,
            session: None,
            view_id: None,
            opened_key: None,
            android: false,
            screen: None,
            stream_error: None,
            setting_up: false,
            mac_host: TextEdit::new(""),
            mac_user: TextEdit::new(""),
            mac_alias: false,
            setup: false,
            connect_open: false,
            pending: None,
            released: false,
            operation: Latest::default(),
            stream: None,
            input: None,
        }
    }
}

enum Reply {
    Inventory(SimulatorInventory),
    Opened(OpenReceipt),
    Closed,
}

struct OpenReceipt {
    session: Option<String>,
    inventory: Option<SimulatorInventory>,
    key: Option<String>,
    android: bool,
    client: WorkAreaClient,
}

fn close_session(client: WorkAreaClient, session: String) {
    let _ = std::thread::Builder::new()
        .name("tot-simulator-close".into())
        .spawn(move || {
            let _ = client.simulator_command::<Value>(
                &json!({ "action": "close", "sessionId": session }),
                Duration::from_secs(18),
            );
        });
}

impl Drop for OpenReceipt {
    fn drop(&mut self) {
        if let Some(session) = self.session.take() {
            close_session(self.client.clone(), session);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Open {
    session_id: String,
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    platform: String,
    inventory: Option<Value>,
}

#[derive(Default)]
struct StreamResult {
    image: Option<Image>,
    error: Option<String>,
}

struct FrameStream {
    results: Arc<Mutex<StreamResult>>,
    stop: Arc<AtomicBool>,
}

impl Drop for FrameStream {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn publish(wake: &Option<Waker>) {
    if let Some(wake) = wake {
        wake();
    }
}

impl FrameStream {
    fn start(client: WorkAreaClient, session: String, android: bool, wake: Option<Waker>) -> Self {
        let results = Arc::new(Mutex::new(StreamResult::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let state = results.clone();
        let cancel = stop.clone();
        let _ = std::thread::Builder::new()
            .name("tot-simulator-screen".into())
            .spawn(move || {
                let cache = rune::ImageCache::new(Arc::new(|| {}));
                while !cancel.load(Ordering::Relaxed) {
                    // The emulator exposes PNG captures and a video socket, without MJPEG.
                    // Keep at most one capture in flight, only for the visible viewer.
                    let result = if android {
                        client.simulator_frame(&session).and_then(|bytes| {
                            let image = cache.load(bytes);
                            image.wait().map_err(|_| "Could not decode the emulator screen.".to_owned())?;
                            if !cancel.load(Ordering::Relaxed) {
                                *state.lock().unwrap_or_else(|p| p.into_inner()) =
                                    StreamResult { image: Some(image), error: None };
                                publish(&wake);
                            }
                            Ok(())
                        })
                    } else {
                        client.simulator_media(&session, "stream")
                        .and_then(|response| {
                            if !response
                                .headers()
                                .get("content-type")
                                .and_then(|value| value.to_str().ok())
                                .is_some_and(|value| {
                                    value.starts_with("multipart/x-mixed-replace;")
                                })
                            {
                                return Err("The Mac returned an unsupported screen stream.".into());
                            }
                            let mut reader = BufReader::new(response);
                            let mut previous = None::<Instant>;
                            while !cancel.load(Ordering::Relaxed) {
                                let bytes = next_mjpeg_frame(&mut reader).map_err(|_| {
                                    "The Mac screen stream disconnected.".to_owned()
                                })?;
                                // Bound rendering work. The last complete frame is always available when quiet.
                                let now = Instant::now();
                                if previous.is_some_and(|when| {
                                    now.duration_since(when) < Duration::from_millis(45)
                                }) {
                                    continue;
                                }
                                previous = Some(now);
                                let image = cache.load(bytes);
                                if image.wait().is_ok() {
                                    *state.lock().unwrap_or_else(|poison| poison.into_inner()) =
                                        StreamResult {
                                            image: Some(image),
                                            error: None,
                                        };
                                    publish(&wake);
                                }
                            }
                            Ok(())
                        })
                    };
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Err(error) = result {
                        let mut latest = state.lock().unwrap_or_else(|poison| poison.into_inner());
                        let terminal = lost_access(&error);
                        latest.error = Some(error);
                        drop(latest);
                        publish(&wake);
                        if terminal {
                            break;
                        }
                    }
                    std::thread::sleep(Duration::from_millis(700));
                }
            });
        Self { results, stop }
    }

    fn take(&self) -> StreamResult {
        std::mem::take(
            &mut *self
                .results
                .lock()
                .unwrap_or_else(|poison| poison.into_inner()),
        )
    }
}

fn lost_access(error: &str) -> bool {
    error.contains("no longer open")
        || error.contains("not have access")
        || error.contains("host identity changed")
}

fn next_mjpeg_frame(reader: &mut impl BufRead) -> io::Result<Vec<u8>> {
    let mut header = Vec::new();
    let mut length: Option<usize> = None;
    let mut boundary = false;
    let mut total = 0usize;
    loop {
        header.clear();
        let count = reader.take(8193).read_until(b'\n', &mut header)?;
        total += count;
        if count == 0 || total > 8192 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid frame header",
            ));
        }
        if header.starts_with(b"--") {
            boundary = true;
        } else if header == b"\r\n" || header == b"\n" {
            if boundary {
                break;
            }
        } else if let Ok(line) = std::str::from_utf8(&header)
            && let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("Content-Length")
        {
            length = value.trim().parse().ok();
        }
    }
    let Some(count) = length.filter(|length| *length > 0 && *length <= MAX_SCREEN_BYTES) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid frame length",
        ));
    };
    let mut bytes = vec![0; count];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}

#[derive(Default)]
struct QueueState {
    stopped: bool,
    commands: VecDeque<Value>,
    error: Option<String>,
}

struct InputQueue(Arc<(Mutex<QueueState>, Condvar)>);

impl Drop for InputQueue {
    fn drop(&mut self) {
        let mut queue = self.0.0.lock().unwrap_or_else(|p| p.into_inner());
        queue.stopped = true;
        queue.commands.clear();
        self.0.1.notify_one();
    }
}

impl InputQueue {
    fn start(client: WorkAreaClient, session: String, wake: Option<Waker>) -> Self {
        let shared = Arc::new((Mutex::new(QueueState::default()), Condvar::new()));
        let worker = shared.clone();
        let _ = std::thread::Builder::new()
            .name("tot-simulator-input".into())
            .spawn(move || {
                let (lock, signal) = worker.as_ref();
                loop {
                    let mut queue = lock.lock().unwrap_or_else(|p| p.into_inner());
                    while queue.commands.is_empty() && !queue.stopped {
                        queue = signal.wait(queue).unwrap_or_else(|p| p.into_inner());
                    }
                    if queue.stopped {
                        return;
                    }
                    let Some(mut command) = queue.commands.pop_front() else {
                        continue;
                    };
                    drop(queue);
                    command["sessionId"] = json!(session);
                    command["action"] = json!("input");
                    if let Err(error) =
                        client.simulator_command::<Value>(&command, Duration::from_secs(12))
                    {
                        lock.lock().unwrap_or_else(|p| p.into_inner()).error = Some(error);
                        publish(&wake);
                    }
                }
            });
        Self(shared)
    }

    fn send(&self, command: Value) {
        let mut queue = self.0.0.lock().unwrap_or_else(|p| p.into_inner());
        let moves = |command: &Value| command["type"] == "touch" && command["phase"] == "move";
        if moves(&command) && queue.commands.back().is_some_and(moves) {
            queue.commands.pop_back();
        }
        if queue.commands.len() >= 64 {
            if let Some(index) = queue.commands.iter().position(moves) {
                queue.commands.remove(index);
            } else {
                return;
            }
        }
        queue.commands.push_back(command);
        self.0.1.notify_one();
    }

    fn take_error(&self) -> Option<String> {
        self.0
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .error
            .take()
    }
}

impl RemoteSimulator {
    pub(crate) fn attach(
        &mut self,
        client: WorkAreaClient,
        wake: Option<Waker>,
        view: &str,
        host: &str,
        device: &str,
    ) {
        self.host = Some(SimulatorHostState::default());
        self.request(client, json!({
            "action": "open", "hostId": host, "deviceId": device, "viewId": view,
        }), wake);
    }

    fn request(&mut self, client: WorkAreaClient, body: Value, wake: Option<Waker>) {
        if self.operation.is_pending() {
            return;
        }
        if let Some(wake) = wake {
            self.operation.set_waker(wake);
        }
        let timeout = Duration::from_secs(match body["action"].as_str() {
            Some("open") => 245,
            Some("discover") => 185,
            Some("connect") => 260,
            Some("install") => 605,
            _ => 18,
        });
        if body["action"] == "open" {
            self.view_id = body["viewId"].as_str().map(str::to_owned);
        }
        self.setting_up = true;
        self.pending = match body["action"].as_str() {
            Some("open") => Some("open"),
            Some("close") => Some("close"),
            Some("discover") => Some("discover"),
            Some("connect") => Some("connect"),
            Some("install") => Some("install"),
            Some("configure") => Some("configure"),
            _ => None,
        };
        self.operation
            .request((), move |()| match body["action"].as_str() {
                Some("open") => client
                    .simulator_command::<Open>(&body, timeout)
                    .map(|open| {
                        let inventory = open.inventory.map(SimulatorInventory::from_host);
                        let key = inventory.as_ref().and_then(|inv| {
                            inv.devices.iter().find(|d| d.host_id == body["hostId"] && d.id == open.device_id)
                                .map(crate::work_area::simulator_key)
                        });
                        Reply::Opened(OpenReceipt {
                            session: Some(open.session_id),
                            android: open.platform == "android",
                            inventory,
                            key,
                            client: client.clone(),
                        })
                    }),
                Some("close") => client
                    .simulator_command::<Value>(&body, timeout)
                    .map(|_| Reply::Closed),
                _ => client
                    .simulator_command::<Value>(&body, timeout)
                    .map(|response| Reply::Inventory(SimulatorInventory::from_host(response))),
            });
    }

    pub fn close_background(&mut self, client: WorkAreaClient) {
        // Called only for a user closing the simulator tab. Other Work area tabs and Escape
        // suspend the display without closing the host's simulator session.
        self.stream = None;
        self.input = None;
        if let Some(session) = self.session.take() {
            close_session(client, session);
        }
    }

    pub fn poll(
        &mut self,
        client: &WorkAreaClient,
        wake: Option<Waker>,
        visible: bool,
    ) -> (Option<SimulatorInventory>, Option<String>, bool) {
        let mut changed = false;
        let mut inventory = None;
        let mut error = None;
        if let Some(result) = self.operation.take() {
            self.setting_up = false;
            let connected = self.pending.take() == Some("connect");
            match result {
                Ok(Reply::Opened(mut receipt)) => {
                    self.released = false;
                    self.screen = None;
                    self.stream_error = None;
                    self.session = receipt.session.take();
                    self.android = receipt.android;
                    self.opened_key = receipt.key.take();
                    inventory = receipt.inventory.take();
                    self.setup = false;
                }
                Ok(Reply::Closed) => {
                    self.released = true;
                    self.session = None;
                    self.screen = None;
                    self.stream_error = None;
                    self.stream = None;
                    self.input = None;
                }
                Ok(Reply::Inventory(state)) => {
                    if connected {
                        self.connect_open = false;
                    }
                    inventory = Some(state)
                }
                Err(err) => error = Some(err),
            }
            changed = true;
        }
        if let Some(session) = &self.session
            && visible
            && !self.setup
        {
            if self.stream.is_none() {
                self.stream = Some(FrameStream::start(
                    client.clone(),
                    session.clone(),
                    self.android,
                    wake.clone(),
                ));
            }
            if self.input.is_none() {
                self.input = Some(InputQueue::start(client.clone(), session.clone(), wake));
            }
        } else {
            self.stream = None;
            self.input = None;
        }
        if let Some(stream) = &self.stream {
            let result = stream.take();
            if let Some(image) = result.image {
                self.screen = Some(image);
                self.stream_error = None;
                changed = true;
            }
            if let Some(err) = result.error {
                if lost_access(&err) {
                    self.session = None;
                    self.screen = None;
                    self.stream = None;
                    self.input = None;
                    self.stream_error = None;
                    error = Some(err);
                } else {
                    self.stream_error = Some(err);
                }
                changed = true;
            }
        }
        if let Some(err) = self.input.as_ref().and_then(InputQueue::take_error) {
            error = Some(err);
            changed = true;
        }
        (inventory, error, changed)
    }
}

impl WorkAreaState {
    pub fn simulator_remote_action(&mut self, tab: u64, body: Value) {
        let client = self.client().clone();
        let wake = self.wake().cloned();
        if let Some(sim) = self.find_simulator_mut(tab) {
            if !sim
                .remote
                .host
                .as_ref()
                .is_some_and(|host| host.can_control)
            {
                return;
            }
            sim.action_error = None;
            sim.remote.request(client, body, wake);
        }
    }

    pub fn simulator_use_alias(&mut self, tab: u64, alias: bool) {
        if let Some(sim) = self.find_simulator_mut(tab) {
            sim.remote.mac_alias = alias;
        }
    }

    pub fn simulator_toggle_connect(&mut self, tab: u64) {
        if let Some(sim) = self.find_simulator_mut(tab) {
            sim.remote.connect_open = !sim.remote.connect_open;
        }
    }

    pub fn dismiss_simulator_error(&mut self, tab: u64) {
        if let Some(sim) = self.find_simulator_mut(tab) {
            sim.action_error = None;
        }
    }

    pub fn simulator_mac_input(&mut self, tab: u64, username: bool) -> &mut TextEdit {
        let remote = &mut self
            .find_simulator_mut(tab)
            .expect("active simulator")
            .remote;
        if username {
            &mut remote.mac_user
        } else {
            &mut remote.mac_host
        }
    }

    pub fn simulator_connect_mac(&mut self, tab: u64) {
        let Some(sim) = self.find_simulator_mut(tab) else {
            return;
        };
        let remote = &sim.remote;
        let body = json!({"action":"connect","host":remote.mac_host.text.trim(),
            "user":remote.mac_user.text.trim(),"alias":remote.mac_alias});
        self.simulator_remote_action(tab, body);
    }

    pub fn simulator_open_remote(&mut self, tab: u64) {
        let Some(device) = self.find_simulator_mut(tab).and_then(|sim| sim.selected()) else {
            return;
        };
        let body = json!({ "action": "open", "hostId": device.host_id, "deviceId": device.id });
        self.simulator_remote_action(tab, body);
    }

    pub fn simulator_input(&mut self, tab: u64, command: Value) {
        if let Some(sim) = self.find_simulator_mut(tab)
            && let Some(input) = &sim.remote.input
        {
            input.send(command);
        }
    }

    pub fn simulator_touch(&mut self, tab: u64, drag: &mut rune::Drag, aspect: f32) {
        let width = drag.w.min(drag.h * aspect);
        let height = drag.h.min(drag.w / aspect);
        if width <= 0. || height <= 0. {
            return;
        }
        let x = (drag.x - (drag.w - width) * 0.5) / width;
        let y = (drag.y - (drag.h - height) * 0.5) / height;
        if drag.phase == Phase::Down {
            drag.data = if (0. ..=1.).contains(&x) && (0. ..=1.).contains(&y) {
                1.
            } else {
                0.
            };
        }
        if drag.data == 0. {
            return;
        }
        let phase = match drag.phase {
            Phase::Down => "begin",
            Phase::Move => "move",
            Phase::Up => "end",
        };
        self.simulator_input(
            tab,
            json!({ "type": "touch", "phase": phase,
            "x": x.clamp(0., 1.), "y": y.clamp(0., 1.) }),
        );
    }

    pub fn simulator_setup(&mut self, tab: u64, setup: bool) {
        if let Some(sim) = self.find_simulator_mut(tab) {
            sim.remote.setup = setup;
            sim.action_error = None;
        }
    }

    pub fn simulator_close_remote(&mut self, tab: u64) {
        let Some(session) = self
            .find_simulator_mut(tab)
            .and_then(|sim| sim.remote.session.clone())
        else {
            return;
        };
        self.simulator_remote_action(tab, json!({ "action": "close", "sessionId": session }));
    }
}

/// Where first-time simulator setup stands, derived only from the host's reported state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SetupStage {
    /// Simulators are off on this host. Turning them on is an explicit grant.
    Off,
    /// The device hub is installing or starting on this host or a connected Mac.
    Busy(Option<String>),
    /// The hub failed and no Mac is ready.
    Failed(Option<String>),
    /// No registered machine can run Xcode, with the reported reason when there is one.
    NeedsMac(Option<String>),
    /// A Mac is ready but listed no iOS simulators.
    NoSimulators,
    Ready,
}

/// Same readiness rule as T3's device panel: `hostStatus` only describes this machine. A Linux
/// host never starts its own hub, so a ready connected Mac also makes simulators ready.
pub fn setup_stage(host: &SimulatorHostState, devices: &[SimulatorDevice]) -> SetupStage {
    if host.host_status == "disabled" {
        return SetupStage::Off;
    }
    let statuses = host.host_statuses.values();
    let ready = host.host_status == "ready" || statuses.clone().any(|s| s.status == "ready");
    let detail = || {
        host.host_status_detail.clone().filter(|d| !d.trim().is_empty()).or_else(|| {
            host.host_statuses.values().find_map(|s| s.detail.clone().filter(|d| !d.trim().is_empty()))
        })
    };
    if !ready
        && std::iter::once(host.host_status.as_str())
            .chain(statuses.map(|s| s.status.as_str()))
            .any(|status| status == "installing" || status == "starting")
    {
        return SetupStage::Busy(detail());
    }
    if !devices.is_empty() {
        return SetupStage::Ready;
    }
    // Older hosts omit platform details. Treat their registered Macs as capable.
    let capable = host.hosts.iter().any(|host| {
        host.platforms.is_empty() || host.platforms.iter().any(|p| p.available && matches!(p.platform.as_str(), "ios" | "android"))
    });
    if !capable {
        let reason = host.hosts.iter().filter_map(|mac| mac.ios()?.reason.clone()).next();
        return SetupStage::NeedsMac(reason);
    }
    if !ready && host.host_status == "failed" {
        return SetupStage::Failed(detail());
    }
    SetupStage::NoSimulators
}

/// A next step for common Mac connection and session errors. The host's message stays visible.
pub fn error_hint(error: &str) -> Option<&'static str> {
    let lower = error.to_ascii_lowercase();
    let has = |needle: &str| lower.contains(needle);
    Some(if has("host key verification") || has("known_hosts") {
        "This host does not trust the Mac's SSH host key yet. Connect once from a terminal on the Tot host to confirm it, then try again."
    } else if has("permission denied") || has("publickey") {
        "The Mac did not accept this host's SSH key. Add the Tot host's public key to the Mac, or choose an SSH alias that already signs in."
    } else if has("could not resolve") || has("name or service not known") || has("nodename nor servname") {
        "Check the Mac's Tailscale name, and that the Mac and the Tot host are on the same tailnet."
    } else if has("connection refused") || has("timed out") || has("no route to host") {
        "Turn on Remote Login on the Mac in System Settings > General > Sharing, and keep the Mac awake."
    } else if has("xcode") || has("runtime") {
        "Install Xcode on the Mac and open it once to finish setup. Then check again."
    } else if has("full control") || has("not have access") || has("reconnect to tot") {
        "Use a Tot device paired with full control of this host."
    } else if has("no longer open") {
        "Open the simulator again from the device list."
    } else if has("already open") {
        "Close the simulator in its other Tot viewer, or choose another device."
    } else {
        return None;
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulator_inventory_preserves_emulator_serial_and_filters_physical_devices() {
        let ready = SimulatorInventory::from_host(json!({
            "hostStatus":"ready", "canControl":true,
            "hosts":[{"id":"desktop","kind":"local","label":"Desktop",
                "platforms":[{"platform":"android","available":true}]}],
            "devices":[
                {"platform":"android","hostId":"desktop","physical":false,"id":"emulator-5556","name":"Pixel","version":"15","booted":true},
                {"platform":"android","id":"hardware","physical":true},
                {"platform":"android","id":"unknown"},
                {"platform":"ios","id":"phone","physical":true}
            ]
        }));
        assert_eq!(ready.devices.len(), 1);
        assert_eq!(ready.devices[0].runtime, "Android 15");
        assert_eq!(crate::work_area::simulator_key(&ready.devices[0]), "desktop:emulator-5556");
        let host = ready.native.unwrap();
        assert!(matches!(setup_stage(&host, &ready.devices), SetupStage::Ready));
        assert!(matches!(setup_stage(&host, &[]), SetupStage::NoSimulators));
    }

    #[test]
    fn simulator_mjpeg_reads_complete_frames_and_caps_input() {
        let mut source = BufReader::with_capacity(3, &b"--frame\r\nContent-Length: 4\r\n\r\n\0\n\r\xF0\r\n--frame\r\ncontent-length: 2\r\n\r\nok\r\n"[..]);
        assert_eq!(next_mjpeg_frame(&mut source).unwrap(), b"\0\n\r\xF0");
        assert_eq!(next_mjpeg_frame(&mut source).unwrap(), b"ok");
        assert!(next_mjpeg_frame(&mut source).is_err());
        assert!(
            next_mjpeg_frame(&mut &b"--frame\r\nContent-Length: 999999999\r\n\r\n"[..]).is_err()
        );
    }

    fn host(value: Value) -> SimulatorHostState {
        serde_json::from_value(value).unwrap()
    }

    fn device(booted: bool) -> SimulatorDevice {
        SimulatorDevice { id: "d".into(), host_id: "mac".into(), name: "iPhone".into(),
            runtime: "iOS 18".into(), state: if booted { "Booted" } else { "Shutdown" }.into() }
    }

    #[test]
    fn simulator_setup_counts_connected_macs_and_reports_the_real_blocker() {
        let off = host(json!({"hostStatus":"disabled","hosts":[]}));
        assert_eq!(setup_stage(&off, &[]), SetupStage::Off);
        // A Linux host reports its own platform as unavailable and never starts a hub.
        let linux = host(json!({"hostStatus":"idle","hosts":[{"id":"local","label":"This host","kind":"local",
            "platforms":[{"platform":"ios","available":false,"reason":"Xcode requires macOS."}]}]}));
        assert_eq!(setup_stage(&linux, &[]), SetupStage::NeedsMac(Some("Xcode requires macOS.".into())));
        let starting = host(json!({"hostStatus":"idle","hostStatuses":{"mac":{"status":"starting","detail":"Starting hub"}},
            "hosts":[{"id":"mac","label":"Studio","kind":"ssh","platforms":[{"platform":"ios","available":true}]}]}));
        assert_eq!(setup_stage(&starting, &[]), SetupStage::Busy(Some("Starting hub".into())));
        let mac_ready = host(json!({"hostStatus":"idle","hostStatuses":{"mac":{"status":"ready"}},
            "hosts":[{"id":"mac","label":"Studio","kind":"ssh","platforms":[{"platform":"ios","available":true}]}]}));
        assert_eq!(setup_stage(&mac_ready, &[]), SetupStage::NoSimulators);
        assert_eq!(setup_stage(&mac_ready, &[device(false)]), SetupStage::Ready);
        let failed = host(json!({"hostStatus":"failed","hostStatusDetail":"Hub crashed",
            "hosts":[{"id":"mac","label":"Studio"}]}));
        assert_eq!(setup_stage(&failed, &[]), SetupStage::Failed(Some("Hub crashed".into())));
    }

    #[test]
    fn simulator_errors_get_an_actionable_next_step() {
        assert!(error_hint("ssh: Could not resolve hostname studio: Name or service not known").unwrap().contains("Tailscale"));
        assert!(error_hint("Permission denied (publickey).").unwrap().contains("SSH key"));
        assert!(error_hint("Host key verification failed.").unwrap().contains("host key"));
        assert!(error_hint("Something else").is_none());
    }
}
