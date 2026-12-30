//! Isolated CEF surface for Tot. The child owns Chromium and every tab;
//! Rune draws its frames and exposes only the Browse fork's managed page tools.
use super::{Cmd, DeviceCommandGuard, Event, Outbox, TabId, safe_action::PageAction};
use anyhow::{Result, bail};
use async_trait::async_trait;
use browse_cdp::{Cdp, CdpError, CdpTabDriver, embedded::EmbeddedCdp};
use browse_core::{
    Arg, Browser, Content, HandoffResult, TabDriver, TabInfo, TabOptions, TabState, ToolContext,
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    collections::HashMap,
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};

// Already in the UI process. Preserve Rune's button, click sequence and fractional
// movement all the way to the browser transport, without a JSON round trip.
pub(crate) enum Input {
    Focus,
    Paste(String),
    OfficeSelection,
    Move { x: f32, y: f32, mods: rune::Mods, leave: bool },
    Button { x: f32, y: f32, button: rune::PointerButton, up: bool, clicks: u32, mods: rune::Mods },
    Wheel { x: f32, y: f32, dx: f32, dy: f32, mods: rune::Mods },
}

struct Tab {
    id: TabId,
    cdp: Arc<EmbeddedCdp>,
    driver: Arc<CdpTabDriver>,
    state: Mutex<(Option<uuid::Uuid>, Arc<TabState>)>,
    // The desktop binding guard stays in force on every command, including
    // all the mouse moves a single Browse click generates.
    guard: Arc<Mutex<Option<DeviceCommandGuard>>>,
    action: tokio::sync::Mutex<()>,
    appearance: Mutex<Option<(super::PageAppearance, Arc<std::sync::atomic::AtomicBool>)>>,
    url: Mutex<String>,
    native: u64,
    waking: tokio::sync::watch::Sender<bool>,
}

#[async_trait]
impl Browser for Tab {
    async fn open_tab(&self, _: Option<&str>, _: &TabOptions) -> Result<TabInfo> {
        bail!("Tot owns browser tabs")
    }
    async fn tabs(&self) -> Result<Vec<TabInfo>> {
        Ok(vec![TabInfo::simple(self.id as i64)])
    }
    async fn close_tab(&self, _: i64) -> Result<()> {
        bail!("Tot owns browser tabs")
    }
    async fn tab_driver(&self, tab: i64) -> Result<Arc<dyn TabDriver>> {
        if tab != self.id as i64 {
            bail!("This tab is not owned by the request")
        }
        Ok(self.driver.clone())
    }
    async fn state(&self, tab: i64) -> Result<Arc<TabState>> {
        if tab != self.id as i64 {
            bail!("This tab is not owned by the request")
        }
        Ok(self.state.lock().unwrap().1.clone())
    }
    async fn handoff(&self, _: i64, _: &str) -> Result<HandoffResult> {
        bail!("Use Tot's browser handoff")
    }
    // Keep native input events without synthetic mouse paths and typing pauses.
    async fn human_input(&self, _: i64) -> bool {
        false
    }
    async fn read_only(&self, tab: i64) -> bool {
        tab != self.id as i64 || !super::bot_input(self.id)
    }
    async fn check_input(&self, tab: i64, _: &str) -> std::result::Result<(), String> {
        if self.read_only(tab).await {
            Err("The user controls this tab".into())
        } else {
            Ok(())
        }
    }
}

use base64::{Engine as _, engine::general_purpose::STANDARD};
use browser_pane::{
    BrowserHost, EngineStatus,
    protocol::{ContextKind, PreviewSpec},
};
use std::{
    cell::RefCell,
    sync::mpsc::{self, Receiver, Sender},
    time::Instant,
};

enum Reply {
    Agent(TabId, Value),
    Appearance(TabId, u64, String, super::PageAppearance, DeviceCommandGuard),
    Capture(TabId, String, Option<u64>),
    Video(TabId),
    StoreClick(TabId, String, Instant),
    Control,
    #[cfg(test)]
    Test(mpsc::Sender<Value>),
}
enum Work {
    Agent(TabId, Value),
    AgentActive(TabId, bool),
    Save(u64, u64, Option<String>),
}
#[derive(Default, PartialEq)]
struct Page {
    cursor: rune::Cursor,
    url: String,
    title: String,
    loading: bool,
    back: bool,
    forward: bool,
    error: Option<String>,
    idle_since: Option<Instant>,
    interacted: bool,
    store_action: Option<&'static str>,
}
#[derive(Debug, PartialEq)]
enum IdleAction {
    Freeze,
    Hibernate,
}

fn idle_action(elapsed: Duration, frozen: bool, disposable: bool) -> Option<IdleAction> {
    if frozen && disposable && elapsed >= Duration::from_secs(15 * 60) {
        Some(IdleAction::Hibernate)
    } else if !frozen && elapsed >= Duration::from_secs(2 * 60) {
        Some(IdleAction::Freeze)
    } else {
        None
    }
}

#[path = "chromium/extensions.rs"]
mod extensions;
#[path = "chromium/prompts.rs"]
pub(crate) mod prompts;
#[path = "chromium/actions.rs"]
mod actions;
#[path = "chromium/menus.rs"]
pub(crate) mod menus;

struct State {
    extensions: extensions::Runtime,
    host: BrowserHost,
    tabs: HashMap<TabId, Arc<Tab>>,
    pages: HashMap<TabId, Page>,
    pending: HashMap<u64, (Instant, Reply)>,
    artifacts: HashMap<u64, PrivatePage>,
    rx: Receiver<Work>,
    status: EngineStatus,
    last_idle_check: Instant,
}
pub(crate) struct Engine {
    parent: Option<rune::WindowHandle>,
    out: Outbox,
    tx: Sender<Work>,
    state: RefCell<State>,
    runtime: tokio::runtime::Runtime,
    shown: Cell<Option<TabId>>,
    inline: Cell<Option<TabId>>,
    recording: Cell<Option<TabId>>,
    floating: Cell<Option<TabId>>,
    prompt_deadline: Cell<Option<rune::time::Instant>>,
    frame_wake: std::cell::OnceCell<rune::Waker>,
}
fn browser_dirs() -> Option<rune::dirs::AppDirs> {
    // Never open the previous publisher's encrypted profile with Tot's key,
    // or share a signed build's browser state with a local ad-hoc build.
    #[cfg(target_os = "macos")]
    if let Some(team) = browser_pane::installer::MAC_BROWSER_TEAM {
        let id = format!("com.hapwi.tot.browser.{team}");
        return match crate::development_directory() {
            Some(root) => Some(rune::dirs::AppDirs::rooted(root.join("chromium").join(team), &id)),
            None => rune::dirs::AppDirs::new(&id),
        };
    }
    if let Some(root) = crate::development_directory() {
        Some(rune::dirs::AppDirs::rooted(root.join("chromium"), "tot.dev.browser"))
    } else {
        rune::dirs::AppDirs::new("com.hapwi.tot.browser")
    }
}

pub(crate) fn prefetch() {
    if let Some(dirs) = browser_dirs() {
        prefetch_in(dirs);
    }
}

fn prefetch_in(dirs: rune::dirs::AppDirs) {
    browser_pane::installer::set_home(dirs);
    // The installer owns a single process-wide job. The first real tab joins
    // it at foreground priority without keeping a browser or runtime alive.
    BrowserHost::new().fetch_in_background();
}

impl Engine {
    #[cfg(test)]
    pub(crate) fn test_surface() -> super::Engine {
        let root = crate::development_directory().expect("set TOT_RUNE_DEV_DIR to a new temporary directory");
        let dirs = rune::dirs::AppDirs::rooted(root, "tot.smoke");
        let (send, events) = mpsc::channel();
        let chromium = Self::new(None, Outbox { send, wake: Arc::new(|| {}) }, dirs).unwrap();
        super::Engine { events, imp: None, chromium: Some(chromium) }
    }

    #[cfg(test)]
    pub(crate) fn add_test_extension(&self, spec: browser_pane::StartupExtensionSpec) {
        let mut s = self.state.borrow_mut();
        assert!(s.tabs.is_empty());
        s.extensions.filters.push(spec);
    }

    #[cfg(test)]
    pub(crate) fn evaluate_test(&self, id: u64, script: &str) -> mpsc::Receiver<Value> {
        let (send, results) = mpsc::channel();
        self.script(id, script, Reply::Test(send));
        results
    }

    pub(super) fn start(parent: &rune::WindowHandle, out: Outbox) -> Result<Self, String> {
        Self::new(Some(parent.clone()), out, browser_dirs().ok_or("No browser data directory")?)
    }
    fn new(
        parent: Option<rune::WindowHandle>,
        out: Outbox,
        dirs: rune::dirs::AppDirs,
    ) -> Result<Self, String> {
        let extensions = extensions::Runtime::start(dirs.data().to_path_buf(), out.wake.clone());
        browser_pane::installer::set_home(dirs);
        let mut host = BrowserHost::new();
        host.set_waker(out.wake.clone());
        host.set_message_waker(out.wake.clone());
        let (tx, rx) = mpsc::channel();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            parent,
            out,
            tx,
            runtime,
            shown: Cell::new(None),
            inline: Cell::new(None),
            recording: Cell::new(None),
            floating: Cell::new(None),
            prompt_deadline: Default::default(),
            frame_wake: Default::default(),
            state: RefCell::new(State {
                extensions,
                host,
                rx,
                tabs: Default::default(),
                pages: Default::default(),
                pending: Default::default(),
                artifacts: Default::default(),
                status: EngineStatus::Unchecked,
                last_idle_check: Instant::now(),
            }),
        })
    }
    fn tab(&self, id: TabId) -> Option<Arc<Tab>> {
        self.state.borrow().tabs.get(&id).cloned()
    }
    pub(crate) fn open_child(&self, opener: TabId, url: String, background: bool) {
        if super::bot_input(opener) || !super::allowed(&url) { return; }
        let Some(parent) = self.tab(opener) else { return };
        let Some(private) = self.state.borrow().host.tab(parent.native).map(|p| p.context.is_isolated()) else { return };
        let id = super::next_tab_id();
        let background = background || self.shown.get() != Some(opener);
        self.open(id, url.clone(), private, None);
        if background && let Some(tab) = self.shown.get().and_then(|id| self.tab(id)) {
            self.state.borrow_mut().host.focus_tab(tab.native);
        }
        let disposition = if background { super::Disposition::Background } else { super::Disposition::Active };
        self.out.post(Event::OpenTab { id, opener, url, disposition });
    }

    pub(crate) fn find_matches(&self, id: TabId, query: &str) -> Option<(u32, u32)> {
        let state = self.state.borrow();
        let find = &state.host.tab(state.tabs.get(&id)?.native)?.find;
        (find.query() == query).then(|| find.matches()).flatten()
    }

    pub(super) fn open(&self, id: TabId, url: String, private: bool, html: Option<String>) {
        let mut s = self.state.borrow_mut();
        if s.tabs.contains_key(&id) {
            return;
        }
        let agent = super::bot_input(id);
        let visual = html.is_some();
        let native = if let Some(html) = html {
            let page = match PrivatePage::new(&html) {
                Ok(page) => page,
                Err(_) => {
                    self.out.post(Event::Notice("Couldn’t prepare a private visual.".into()));
                    return;
                }
            };
            let spec = PreviewSpec::Local {
                root: page.0.to_string_lossy().into_owned(),
                document: "index.html".into(),
            };
            let n = s.host.open_preview_tab("index.html", spec, false);
            s.artifacts.insert(n, page);
            n
        } else {
            s.host.open_tab_with_context(
                &url,
                vec![],
                if private {
                    ContextKind::Private
                } else {
                    ContextKind::Default
                },
                !agent,
                agent,
            )
        };
        if (agent || visual)
            && let Some(old) = self
                .shown
                .get()
                .and_then(|id| s.tabs.get(&id))
                .map(|t| t.native)
        {
            s.host.focus_tab(old);
        }
        self.register(&mut s, id, native, url);
    }

    fn register(&self, s: &mut State, id: TabId, native: u64, url: String) {
        let guard: Arc<Mutex<Option<DeviceCommandGuard>>> = Arc::new(Mutex::new(None));
        let command_guard = guard.clone();
        let tx = self.tx.clone();
        let out = self.out.clone();
        let cdp = Arc::new(EmbeddedCdp::new(move |message| {
            if !command_guard
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(DeviceCommandGuard::live)
            {
                return Err(CdpError::TargetClosed);
            }
            #[cfg(test)]
            if std::env::var_os("TOT_BROWSE_BENCH").is_some() {
                eprintln!("CDP {}", message["method"]);
            }
            let pointer = (message["method"] == "Input.dispatchMouseEvent")
                .then(|| {
                    Some([
                        message["params"]["x"].as_f64()? as f32,
                        message["params"]["y"].as_f64()? as f32,
                    ])
                })
                .flatten();
            tx.send(Work::Agent(id, message))
                .map_err(|_| CdpError::Disconnected)?;
            if let Some(point) = pointer {
                out.post(Event::ChromiumPointer {
                    id,
                    point: Some(point),
                });
            } else {
                (out.wake)();
            }
            Ok(())
        }));
        let _enter = self.runtime.enter();
        let driver = CdpTabDriver::managed_document(cdp.clone());
        s.tabs.insert(
            id,
            Arc::new(Tab {
                id,
                native,
                waking: tokio::sync::watch::channel(false).0,
                cdp,
                driver,
                guard,
                url: Mutex::new(url),
                state: Default::default(),
                action: Default::default(),
                appearance: Default::default(),
            }),
        );
    }
    // Page pixels can go directly to the window's redraw path. The control
    // channel still wakes the application for navigation, dialogs and CDP.
    pub(super) fn connect_frames(&self, hz: Option<f64>, wake: impl FnOnce() -> rune::Waker) {
        if let Some(hz) = hz { self.state.borrow().host.set_display_hz(hz); }
        self.frame_wake.get_or_init(|| {
            let wake = wake();
            self.state.borrow_mut().host.set_waker(wake.clone());
            wake
        });
    }
    pub(super) fn surface(&self, id: TabId) -> Option<browser_pane::TabSurface> {
        let s = self.state.borrow();
        Some(s.host.tab(s.tabs.get(&id)?.native)?.surface.clone())
    }
    pub(super) fn key(&self, id: TabId, ev: &rune::KeyEvent, down: bool) -> bool {
        if !self.visible(id) || super::bot_input(id) {
            return false;
        }
        let Some(tab) = self.tab(id) else {
            return false;
        };
        let mut s = self.state.borrow_mut();
        let enter;
        let ev = if matches!(&ev.key, rune::Key::Text(t) if t == "\r" || t == "\n") {
            enter = rune::KeyEvent { key: rune::Key::Enter, mods: ev.mods };
            &enter
        } else {
            ev
        };
        let result = s.host.embed_key(tab.native, ev, down);
        drop(s);
        if !down && (ev.key == rune::Key::Enter || matches!(&ev.key, rune::Key::Text(t) if t == " ")) {
            self.check_store_click(id);
        }
        result == browser_pane::EmbedKeyOutcome::Handled
    }
    pub(super) fn input(&self, id: TabId, input: Input) {
        if !self.visible(id) || super::bot_input(id) {
            return;
        }
        if matches!(input, Input::OfficeSelection) {
            self.script(id, "window.dispatchEvent(new Event('tot-office-selection'))", Reply::Control);
            return;
        }
        let mut state = self.state.borrow_mut();
        let Some(n) = state.tabs.get(&id).map(|t| t.native) else { return };
        let host = &mut state.host;
        match input {
            Input::Move { x, y, mods, leave } => host.embed_mouse_move(n, x, y, mods, leave),
            Input::Button { x, y, button, up, clicks, mods } => {
                host.embed_mouse_button(n, x, y, button, up, clicks, mods);
                if up && button == rune::PointerButton::Primary {
                    drop(state);
                    self.check_store_click(id);
                }
            }
            Input::Wheel { x, y, dx, dy, mods } => host.embed_wheel(n, x, y, dx, dy, mods),
            Input::Focus => host.focus_embed_tab(n),
            Input::Paste(text) => host.paste_host_clipboard(n, &text),
            Input::OfficeSelection => unreachable!(),
        }
    }
    // Only Rune's foreground input path can ask for this one bit. A page
    // cannot choose the extension, open an action or approve a review.
    fn check_store_click(&self, id: TabId) {
        let url = {
            let s = self.state.borrow();
            let Some(page) = s.pages.get(&id) else { return };
            if self.shown.get() != Some(id) || page.loading || page.store_action.is_none() { return; }
            page.url.clone()
        };
        self.request(id, "Runtime.evaluate", json!({
            "expression": "location.origin === 'https://chromewebstore.google.com' && window.__totStore?.takeClick()",
            "awaitPromise": true, "returnByValue": true
        }), Reply::StoreClick(id, url, Instant::now()));
    }
    fn visible(&self, id: TabId) -> bool {
        self.shown.get() == Some(id) || self.floating.get() == Some(id) || self.inline.get() == Some(id)
    }
    // Thaw before publishing visibility. The engine drops the Frozen marker
    // when a tab becomes visible, so reversing this order loses the wake.
    fn awaken(s: &mut State, id: TabId, focused: bool) {
        if let Some(page) = s.pages.get_mut(&id) {
            page.idle_since = None;
        }
        if let Some(t) = s.tabs.get(&id) {
            s.host.freeze_tab(t.native, false);
            if s.host.wake_tab(t.native, focused) {
                t.waking.send_replace(true);
            }
        }
    }

    pub(crate) fn set_recording(&self, id: TabId, active: bool) {
        self.recording.set(active.then_some(id));
        let mut s = self.state.borrow_mut();
        if active { Self::awaken(&mut s, id, false); }
        if let Some(tab) = s.tabs.get(&id).cloned() {
            s.host.set_tab_unthrottled(tab.native, active || tab.action.try_lock().is_err());
        }
    }

    fn trim_hidden(&self, s: &mut State) {
        if s.last_idle_check.elapsed() < Duration::from_secs(10) || !s.host.engine_tab_hibernation() {
            return;
        }
        let now = Instant::now();
        s.last_idle_check = now;
        for (&id, t) in &s.tabs {
            let Some(meta) = s.pages.get_mut(&id) else { continue };
            let n = t.native;
            let Some(page) = s.host.tab(n) else { continue };
            let residency = page.residency();
            if residency.inactive_since().is_none() || self.visible(id) || self.recording.get() == Some(id) || page.loading
                || !page.engine_confirmed() || page.audible || page.inspecting
                || !matches!(page.context, ContextKind::Default) || page.prompts.waiting_on_user()
                || !page.prompts.visit_permissions.is_empty() || page.prompts.agent_auth_required.is_some()
                || page.files.iter().any(|f| matches!(f.state, browser_pane::protocol::DownloadState::Pending))
                || s.host.has_download_save_requests() || s.host.has_extension_popup_for(n)
                || s.host.tab_has_notification_grant(n) || t.action.try_lock().is_err()
            {
                meta.idle_since = None;
                if residency.is_frozen() {
                    s.host.freeze_tab(n, false);
                }
                continue;
            }
            let elapsed = now.duration_since(*meta.idle_since.get_or_insert(now));
            // Full hibernation reloads the URL. Preserve personal tabs, navigation
            // history and any page that might contain edits in the renderer.
            let disposable = super::bot_input(id) && !meta.interacted && !page.prompts.doc.document_input
                && page.prompts.user_takeovers == 0 && !page.can_go_forward
                && (page.url.starts_with("https://") || page.url.starts_with("http://"));
            match idle_action(elapsed, residency.is_frozen(), disposable) {
                Some(IdleAction::Freeze) => { s.host.freeze_tab(n, true); }
                Some(IdleAction::Hibernate) if s.host.hibernate_tab(n) => {
                    *t.state.lock().unwrap() = Default::default();
                }
                _ => {}
            }
        }
    }

    fn visibility(&self, s: &mut State) {
        let mut ids = Vec::new();
        for id in [self.shown.get(), self.floating.get(), self.inline.get()]
            .into_iter()
            .flatten()
        {
            Self::awaken(s, id, true);
            if let Some(t) = s.tabs.get(&id)
                && !ids.contains(&t.native)
            {
                ids.push(t.native);
            }
        }
        s.host.set_visible_tabs(&ids);
    }
    pub(crate) fn tab_scheme(&self, id: TabId) -> super::PageAppearance {
        self.tab(id).and_then(|t| t.appearance.lock().unwrap().as_ref().map(|p| p.0)).unwrap_or_default()
    }

    pub(super) fn scheme(&self, dark: bool) {
        self.state.borrow().host.set_color_scheme(dark);
    }
    // This frame belongs to chat. Showing it must not select or replace the
    // user's active browser tab, including when the work area is open.
    pub(crate) fn inline_size(&self, id: TabId, width: f32, height: f32) {
        let mut s = self.state.borrow_mut();
        let Some(n) = s.tabs.get(&id).map(|tab| tab.native) else { return };
        if !s.artifacts.contains_key(&n) { return; }
        let scale = self.parent.as_ref().and_then(|p| p.scale()).unwrap_or(1.).clamp(1., 2.) as f32;
        s.host.embed_resize(n, width, height, scale);
        if self.inline.replace(Some(id)) != Some(id) { self.visibility(&mut s); }
    }

    pub(super) fn resize_float(&self, id: TabId, (w, h): (f32, f32), scale: f32) {
        if self.floating.get() == Some(id) {
            self.with_tab(id, |host, n| host.embed_resize(n, w, h, scale));
        }
    }
    fn resize(&self, h: &mut BrowserHost, n: u64, w: i32, height: i32) {
        let scale = self
            .parent
            .as_ref()
            .and_then(|p| p.scale())
            .unwrap_or(1.)
            .clamp(1., 3.) as f32;
        h.embed_resize(n, w as f32 / scale, height as f32 / scale, scale);
    }
    pub(super) fn send(&self, cmd: Cmd) {
        match cmd {
            Cmd::Open { id, url } => self.open(id, url, false, None),
            Cmd::OpenArtifact { id, html } => self.open(id, String::new(), true, Some(html)),
            Cmd::Close { id } => {
                let mut s = self.state.borrow_mut();
                if let Some(t) = s.tabs.remove(&id) {
                    t.cdp.close();
                    s.pages.remove(&id);
                    s.artifacts.remove(&t.native);
                    s.host.close_tab(t.native);
                }
                if self.inline.get() == Some(id) { self.inline.set(None); }
                if self.shown.get() == Some(id) {
                    self.shown.set(None);
                }
                if self.floating.get() == Some(id) {
                    self.floating.set(None);
                }
            }
            Cmd::Show {
                id,
                rect: [_, _, w, h],
                viewport,
                ..
            } => {
                let mut s = self.state.borrow_mut();
                let n = id.and_then(|id| s.tabs.get(&id).map(|t| t.native));
                if let Some(n) = n {
                    if let Some((width, height)) = viewport {
                        // Fit the backing bitmap to the display without shrinking the CSS page.
                        let scale = (w as f32 / width).min(h as f32 / height).clamp(1., 3.);
                        s.host.embed_resize(n, width, height, scale);
                    } else {
                        self.resize(&mut s.host, n, w, h);
                    }
                }
                if self.shown.replace(id) != id {
                    s.host.close_extension_popup_without_engine_focus();
                    self.visibility(&mut s);
                    if let Some(n) = n {
                        s.host.rearm_tab_prompts(n);
                        s.host.focus_tab(n);
                    }
                }
            }
            Cmd::ParkSize { id, size: [w, h] } => {
                if !self.visible(id)
                    && let Some(t) = self.tab(id)
                {
                    self.resize(&mut self.state.borrow_mut().host, t.native, w, h);
                }
            }
            Cmd::Focus { id } => self.input(id, Input::Focus),
            Cmd::FocusParent => {}
            Cmd::DeviceNavigate { id, url, guard } => {
                if guard.live() && super::bot_input(id) {
                    self.send(if let Some(url) = url {
                        Cmd::Load { id, url }
                    } else {
                        Cmd::Reload { id, hard: false }
                    });
                }
            }
            Cmd::DeviceAction {
                id,
                request,
                action,
                url,
                guard,
            } => {
                if guard.live() && super::bot_input(id) {
                    if self.prompt(id).is_some() {
                        self.out.post(Event::DeviceAction {
                            request,
                            result: Some(json!({"browserError": "A site request needs a person. Ask the user to take control of this tab, respond and hand it back."})),
                        });
                        return;
                    }
                    let mut s = self.state.borrow_mut();
                    Self::awaken(&mut s, id, false);
                    if !action.is_read() {
                        s.pages.entry(id).or_default().interacted = true;
                    }
                }
                if let Some(scheme) = action.appearance() {
                    if !guard.live() || !super::bot_input(id) || self.tab(id).is_none_or(|t| *t.url.lock().unwrap() != url) {
                        return self.out.post(Event::DeviceAction { request, result: None });
                    }
                    // This is a fixed native page control, like Find. There is
                    // no model-supplied script, CDP method or execution context.
                    self.script(id, &super::safe_action::appearance_script(scheme),
                        Reply::Appearance(id, request, url, scheme, guard));
                    return;
                }
                let (out, tab, tx) = (self.out.clone(), self.tab(id), self.tx.clone());
                self.runtime.spawn(async move {
                    let result = if let Some(tab) = tab {
                        let _lock = tab.action.lock().await;

                        let mut waking = tab.waking.subscribe();
                        let ready = !*waking.borrow() || matches!(
                            tokio::time::timeout(Duration::from_secs(4), waking.wait_for(|v| !*v)).await,
                            Ok(Ok(_))
                        );
                        if ready && guard.live() && *tab.url.lock().unwrap() == url {
                            *tab.guard.lock().unwrap() = Some(guard);
                            // Background Chromium pages suspend layout frames. Keep the
                            // renderer running only for this serialized action, without
                            // selecting the tab or taking keyboard focus from the user.
                            let _ = tx.send(Work::AgentActive(id, true));
                            let result = tokio::time::timeout(
                                Duration::from_millis(action.budget() + 1000),
                                browse(tab.clone(), action, &url),
                            )
                            .await
                            .ok()
                            .and_then(|value| value.ok());
                            let _ = tx.send(Work::AgentActive(id, false));
                            *tab.guard.lock().unwrap() = None;
                            result
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    out.post(Event::DeviceAction { request, result });
                    // Keep the last point visible briefly after the action finishes.
                    tokio::time::sleep(Duration::from_millis(700)).await;
                    out.post(Event::ChromiumPointer { id, point: None });
                });
            }
            Cmd::Shutdown => self.state.borrow_mut().host.shutdown_sidecar(),
            Cmd::AdBlocking {
                enabled,
                sites,
                reload,
            } => self.blocker(enabled, sites, reload),
            Cmd::Appearance { appearance, .. } => {
                self.state.borrow().host.set_color_scheme(match appearance {
                    super::PageAppearance::Dark => true,
                    super::PageAppearance::Light => false,
                    super::PageAppearance::System => return,
                })
            }
            Cmd::Load { id, url } => {
                let mut s = self.state.borrow_mut();
                if let Some(t) = s.tabs.get(&id).cloned() {
                    let n = t.native;
                    if s.host.wake_tab_to_url(n, &url, ContextKind::Default, self.visible(id)) {
                        t.waking.send_replace(true);
                    } else {
                        s.host.freeze_tab(n, false);
                        s.host.navigate(n, &url);
                    }
                }
                if let Some(page) = s.pages.get_mut(&id) {
                    page.idle_since = None;
                }
            }
            Cmd::Back { id } => self.with_tab(id, |h, n| h.back(n)),
            Cmd::Forward { id } => self.with_tab(id, |h, n| h.forward(n)),
            Cmd::Stop { id } => self.with_tab(id, |h, n| h.stop(n)),
            Cmd::Reload { id, hard } => self.with_tab(id, |h, n| {
                if hard {
                    h.reload_ignore_cache(n)
                } else {
                    h.reload(n)
                }
            }),
            Cmd::Zoom { id, factor } => self.with_tab(id, |h, n| h.set_tab_zoom(n, factor)),
            Cmd::Find {
                id,
                query,
                backwards,
            } => self.with_tab(id, |h, n| {
                if query.is_empty() {
                    h.stop_find(n, true)
                } else {
                    // CEF's find_next=false only highlights the set. Request a
                    // selection on the first search as well so Next advances it.
                    h.find(n, &query, !backwards, false, true, true)
                }
            }),
            Cmd::DevTools { id } => self.with_tab(id, |h, n| h.toggle_inspect(n)),
            Cmd::ClearSiteData { id, kind, host } => {
                if let Some(tab) = self.tab(id) {
                    let mut s = self.state.borrow_mut();
                    let n = tab.native;
                    if s.host
                        .tab(n)
                        .and_then(|t| reqwest::Url::parse(&t.url).ok())
                        .is_some_and(|url| url.host_str() == Some(&host))
                    {
                        let result = match kind {
                            super::SiteData::Cache => s.host.clear_site_cache(n),
                            super::SiteData::Cookies => s.host.clear_site(n),
                        };
                        match result {
                            Ok(key) => {
                                s.pending.insert(key, (Instant::now(), Reply::Control));
                            }
                            Err(err) => self.out.post(Event::Notice(err)),
                        }
                    }
                }
            }
            Cmd::Annotate { id, mode } => self.script(id, &mode.script(), Reply::Control),
            Cmd::Screenshot { id } => {
                if let Some(t) = self.tab(id) {
                    let url = t.url.lock().unwrap().clone();
                    self.capture(id, url, None);
                }
            }
            Cmd::AttachAnnotation { id, url, request } => self.capture(id, url, Some(request)),
            Cmd::VideoPictureInPicture { id } => {
                const PIP: &str = "document.pictureInPictureElement ? document.exitPictureInPicture() : Array.from(document.querySelectorAll('video')).find(v=>!v.paused)?.requestPictureInPicture()";
                self.script(id, PIP, Reply::Control);
            }
            Cmd::PrepareFloatVideo { id } => {
                self.script(id, include_str!("float_video.js"), Reply::Video(id))
            }
            Cmd::ClearFloatVideo { id } => {
                self.script(id, "window.__tot_floating_video__?.()", Reply::Control)
            }
            Cmd::Float { id, active } => {
                if active && self.floating.get().is_some_and(|other| other != id) {
                    self.out.post(Event::Notice(
                        "Return the floating page before floating another.".into(),
                    ));
                    self.send(Cmd::ClearFloatVideo { id });
                    return;
                }
                // A floating window does not share the main window's live frame latch.
                if let Some(surface) = self.surface(id) {
                    let wake = if active { &self.out.wake } else { self.frame_wake.get().unwrap_or(&self.out.wake) };
                    surface.set_waker(wake.clone());
                }
                self.floating.set(active.then_some(id));
                self.visibility(&mut self.state.borrow_mut());
                if !active {
                    self.send(Cmd::ClearFloatVideo { id });
                }
                self.out.post(Event::Floated { id, active });
            }
            #[cfg(target_os = "linux")]
            Cmd::Password { .. } => self.out.post(Event::Notice(
                "Saved password access requires the system browser.".into(),
            )),
        }
    }
    fn with_tab(&self, id: u64, f: impl FnOnce(&mut BrowserHost, u64)) {
        if let Some(t) = self.tab(id) {
            let mut s = self.state.borrow_mut();
            Self::awaken(&mut s, id, self.visible(id));
            f(&mut s.host, t.native);
        }
    }

    fn blocker(&self, enabled: bool, sites: Vec<String>, _reload: Option<u64>) {
        let filters = if enabled {
            let Some(root) = browser_pane::installer::try_engines_root() else {
                return;
            };
            match super::chromium_filter::prepare(&root.join("filters"), &sites) {
                Ok(spec) => vec![spec],
                Err(e) => {
                    self.out.post(Event::Notice(format!(
                        "Couldn’t prepare content filters. {e}"
                    )));
                    return;
                }
            }
        } else {
            vec![]
        };
        let mut s = self.state.borrow_mut();
        s.extensions.filters = filters;
        let State { extensions, host, .. } = &mut *s;
        extensions.sync(host);
    }
    fn script(&self, id: u64, expression: &str, reply: Reply) {
        self.request(
            id,
            "Runtime.evaluate",
            json!({"expression":expression,"returnByValue":true}),
            reply,
        );
    }
    fn capture(&self, id: u64, url: String, request: Option<u64>) {
        let reply = Reply::Capture(id, url.clone(), request);
        if self.tab(id).is_none_or(|t| *t.url.lock().unwrap() != url) {
            self.complete(reply, Err("The page changed before capture.".into()));
            return;
        }
        let params = if request.is_some_and(|n| n & super::RECORD_CAPTURE != 0) {
            if self.recording.get() != Some(id) || !super::bot_input(id) || self.human_step(id).is_some() {
                return self.complete(reply, Err("Recording ended".into()));
            }
            json!({"format":"jpeg","quality":78,"captureBeyondViewport":false})
        } else { json!({"format":"png"}) };
        self.request(id, "Page.captureScreenshot", params, reply);
    }
    fn request(&self, id: u64, method: &str, params: Value, reply: Reply) {
        let result = {
            let mut s = self.state.borrow_mut();
            let r = if let Some(n) = s.tabs.get(&id).map(|t| t.native) {
                // The typed DOM interface owns node handles. Browse's page helper objects
                // are ordinary JS objects, scoped to the same top-level page by the
                // engine's page-only interface. Never expose either API to model input.
                if matches!(reply, Reply::Agent(..))
                    && !matches!(method, "Runtime.callFunctionOn" | "Runtime.releaseObject")
                {
                    s.host.send_typed_cdp(n, method, params, None)
                } else {
                    s.host.send_cdp(n, method, params, None)
                }
            } else {
                Err("Tab closed".into())
            };
            match r {
                Ok(key) => {
                    s.pending.insert(key, (Instant::now(), reply));
                    return;
                }
                Err(e) => e,
            }
        };
        self.complete(reply, Err(result));
    }
    fn complete(&self, reply: Reply, result: Result<Value, String>) {
        match reply {
            Reply::Appearance(id, request, url, scheme, guard) => {
                let tab = self.tab(id);
                let response = result.ok().and_then(|v| {
                    let data = PageAction::result(v["result"]["value"].as_str()?)?;
                    let tab = tab.as_ref()?;
                    if data["colorScheme"] != json!(scheme) || *tab.url.lock().unwrap() != url { return None; }
                    if !guard.live() || !super::bot_input(id) {
                        self.script(id, &super::safe_action::appearance_script(super::PageAppearance::System), Reply::Control);
                        return None;
                    }
                    *tab.appearance.lock().unwrap() = (scheme != super::PageAppearance::System).then(|| (scheme, guard.session));
                    Some(json!({"colorScheme":scheme, "partial":data["partial"] == true}))
                });
                self.out.post(Event::DeviceAction { request, result: response });
            }
            Reply::Agent(id, request) => {
                if let Some(tab) = self.tab(id) {
                    tab.cdp.receive(match result {
                        Ok(data) => json!({"id":request,"result":data}),
                        Err(e) => json!({"id":request,"error":{"message":e}}),
                    });
                }
            }
            #[cfg(test)]
            Reply::Test(send) => { let _ = send.send(result.unwrap()["result"]["value"].take()); }
            Reply::Control => {
                if let Err(e) = result {
                    self.out.post(Event::Notice(e))
                }
            }
            Reply::StoreClick(id, url, when) => {
                if when.elapsed() < Duration::from_secs(1) && self.shown.get() == Some(id)
                    && !super::bot_input(id) && result.is_ok_and(|v| v["result"]["value"] == true)
                    && self.tab(id).is_some_and(|t| *t.url.lock().unwrap() == url)
                {
                    self.out.post(Event::StoreClick { id, url });
                }
            }
            Reply::Video(id) => {
                if result.is_ok_and(|v| v["result"]["value"] == "ready") {
                    self.out.post(Event::FloatVideoReady { id })
                } else {
                    self.out
                        .post(Event::Notice("Play a video on this page first.".into()))
                }
            }
            Reply::Capture(id, url, request) => {
                let result = result.and_then(|v| {
                    if self.tab(id).is_none_or(|t| *t.url.lock().unwrap() != url) {
                        return Err("The page changed during capture.".into());
                    }
                    STANDARD
                        .decode(v["data"].as_str().ok_or("Missing screenshot")?)
                        .map_err(|e| e.to_string())
                });
                if let Some(request) = request {
                    self.out.post(Event::AnnotationImage {
                        request,
                        bytes: result,
                    });
                    return;
                }
                let out = self.out.clone();
                self.runtime.spawn(async move {
                    let result = async {
                        let bytes = result.map_err(anyhow::Error::msg)?;
                        let options = rune::FileDialogOptions {
                            title: "Save page screenshot".into(),
                            file_name: Some("Tot screenshot.png".into()),
                            ..Default::default()
                        };
                        let Some(path) = rune::FileDialogs::native().save(options).await? else {
                            return Ok::<_, anyhow::Error>(None);
                        };
                        let destination = tokio::task::spawn_blocking(move || {
                            fs::write(&path, bytes).map(|()| path)
                        })
                        .await??;
                        Ok(Some(destination))
                    }
                    .await;
                    match result {
                        Ok(Some(path)) => out.post(Event::Notice(format!(
                            "Screenshot saved to {}",
                            path.display()
                        ))),
                        Err(error) => {
                            out.post(Event::Notice(format!("Couldn’t save screenshot. {error}")))
                        }
                        Ok(None) => {}
                    }
                });
            }
        }
    }
    pub(super) fn poll(&self) {
        let mut s = self.state.borrow_mut();
        s.host.poll();
        let now = rune::time::Instant::now();
        let (tick, deadline) = s.host.prompt_tick_or_wake(now);
        let deadline = if tick { s.host.tick_prompts(now).1 } else { deadline };
        if self.prompt_deadline.replace(deadline) != deadline && let Some(at) = deadline {
            let wake = self.out.wake.clone();
            let delay = at.saturating_duration_since(now);
            self.runtime.spawn(async move {
                tokio::time::sleep(delay).await;
                wake();
            });
        }
        for result in s.host.drain_copied_images() {
            let image = result.ok().and_then(|png| STANDARD.decode(png).ok()).and_then(rune::ClipboardImage::from_png);
            self.out.post(image.map(Event::CopyImage)
                .unwrap_or_else(|| Event::Notice("Couldn’t copy this image.".into())));
        }
        for text in s.host.drain_copied_texts() {
            self.out.post(Event::CopyText(text));
        }
        for picked in s.host.drain_picked_elements() {
            if !picked.selector.is_empty() {
                self.out.post(Event::CopyText(picked.selector));
                self.out
                    .post(Event::Notice("Copied element selector".into()));
            }
        }
        self.poll_extension_store(&mut s);
        let status = s.host.status();
        if status != s.status {
            match &status {
                EngineStatus::Failed(f) => self.out.post(Event::Stopped(format!(
                    "Chromium could not start. {}",
                    f.fault
                ))),
                EngineStatus::Unsupported => self.out.post(Event::Stopped(
                    "Chromium is unavailable on this platform.".into(),
                )),
                _ => {}
            }
            let progress = |phase: &EngineStatus| match phase {
                EngineStatus::Downloading { downloaded_bytes, total_bytes: Some(total) } if *total > 0 => {
                    let percent = (downloaded_bytes.saturating_mul(100) / total).min(100);
                    Some(format!("Downloading Chromium · {percent}%"))
                }
                EngineStatus::Downloading { downloaded_bytes, .. } =>
                    Some(format!("Downloading Chromium · {} MB", downloaded_bytes / 1_000_000)),
                EngineStatus::Verifying => Some("Verifying Chromium…".into()),
                _ => None,
            };
            let next = progress(&status);
            if next != progress(&s.status) {
                self.out.post(Event::EngineProgress(next));
            }
            s.status = status;
        }
        let mut replies = Vec::new();
        while let Some(e) = s.host.pop_cdp_event() {
            if let Some(t) = s.tabs.values().find(|t| t.native == e.tab_id) {
                t.cdp
                    .receive(json!({"method":e.method,"params":e.params,"sessionId":e.session_id}));
            }
        }
        for key in s.pending.keys().copied().collect::<Vec<_>>() {
            let result = if let Some(r) = s.host.take_cdp_response(key) {
                r.map_err(|e| {
                    e["message"]
                        .as_str()
                        .unwrap_or("Chromium action failed")
                        .to_string()
                })
            } else if s.pending[&key].0.elapsed().as_secs() >= 10 {
                s.host.cancel_cdp(key);
                Err("Chromium timed out".into())
            } else {
                continue;
            };
            if let Some((_, reply)) = s.pending.remove(&key) {
                replies.push((reply, result));
            }
        }
        let State {
            tabs,
            host,
            pages,
            artifacts,
            extensions,
            ..
        } = &mut *s;
        let mut store_pages = Vec::new();
        let mut schemes = Vec::new();
        for (&id, t) in tabs.iter() {
            let n = t.native;
            let Some(page) = host.tab(n) else { continue };
            let agent = super::bot_input(id);
            let page = if page.prompts.agent_driven != agent {
                host.set_agent_driven(n, agent);
                let Some(updated) = host.tab(n) else { continue };
                updated
            } else {
                page
            };
            if !page.engine_confirmed() {
                continue;
            }
            if *t.waking.borrow() {
                // A restored renderer can report its initial blank document as loaded.
                // It is neither the requested page nor an intervening user navigation.
                if matches!(page.url.as_str(), "" | "about:blank")
                    && page.load_error.is_none() && page.refusal.is_none()
                {
                    continue;
                }
                if !page.loading { t.waking.send_replace(false); }
            }
            let old = pages.entry(id).or_insert_with(|| Page {
                loading: true,
                ..Default::default()
            });
            let cursor = page.cursor.to_rune();
            if self.visible(id) && old.cursor != cursor {
                old.cursor = cursor;
                // Already polling on the UI thread. Do not request a second frame.
                let _ = self.out.send.send(Event::ChromiumCursor { id, cursor });
            }
            let changed = old.url != page.url;
            {
                let mut saved = t.appearance.lock().unwrap();
                if let Some((scheme, session)) = saved.as_ref() {
                    if !agent || !session.load(std::sync::atomic::Ordering::Acquire) {
                        schemes.push((id, super::PageAppearance::System));
                        *saved = None;
                    } else if !page.loading && (old.loading || changed) {
                        schemes.push((id, *scheme));
                    }
                }
            }
            if page.url.starts_with("https://chromewebstore.google.com/") && !page.context.is_isolated() {
                let action = crate::browser_extensions::listing_id(&page.url).filter(|_| !agent).map(|ext| {
                    if extensions.installed(&ext) { "Manage extension" } else { "Add to Tot" }
                });
                if changed || old.loading && !page.loading || old.store_action != action {
                    store_pages.push((id, action));
                }
                old.store_action = action;
            } else {
                old.store_action = None;
            }
            // Chromium can report back navigation to its initial blank page.
            // Preserve real navigation history and any past personal ownership.
            if !agent || (changed && !old.loading && !old.url.is_empty() && old.url != "about:blank") {
                old.interacted = true;
            }
            if changed && !artifacts.contains_key(&n) {
                *t.url.lock().unwrap() = page.url.clone();
                self.out.post(Event::Url {
                    id,
                    url: page.url.clone(),
                });
            }
            if old.title != page.title {
                old.title.clone_from(&page.title);
                self.out.post(Event::Title {
                    id,
                    title: page.title.clone(),
                });
            }
            if old.back != page.can_go_back || old.forward != page.can_go_forward {
                self.out.post(Event::History {
                    id,
                    back: page.can_go_back,
                    forward: page.can_go_forward,
                });
            }
            if let Some(e) = page.load_error.as_ref().or(page.refusal.as_ref()) {
                if old.error.as_ref() != Some(e) {
                    old.error = Some(e.clone());
                    self.out.post(Event::Failed {
                        id,
                        error: e.clone(),
                    });
                }
            } else if old.loading != page.loading || changed {
                if !page.loading {
                    self.out.post(Event::Committed { id });
                    self.out.post(Event::Visited { id });
                }
                self.out.post(Event::Loading {
                    id,
                    loading: page.loading,
                });
            }
            if changed {
                old.url.clone_from(&page.url);
            }
            if page.load_error.is_none() && page.refusal.is_none() {
                old.error = None;
            }
            old.back = page.can_go_back;
            old.forward = page.can_go_forward;
            old.loading = page.loading;
        }
        let mut popups = Vec::new();
        for p in host.drain_popup_opens() {
            if let Some(t) = tabs.values().find(|t| t.native == p.opener_tab_id)
                && !super::bot_input(t.id)
                && super::allowed(&p.url)
            {
                popups.push((t.id, p.url, p.background));
            }
        }
        for (n, _) in host.drain_closed_tabs() {
            if let Some(t) = tabs.values().find(|t| t.native == n) {
                self.out.post(Event::CloseTab { id: t.id });
            }
        }
        while let Some(req) = host.pop_download_save_request() {
            if !tabs
                .values()
                .any(|t| t.native == req.tab_id && !super::bot_input(t.id))
            {
                host.answer_download_save(req.tab_id, req.id, None);
                continue;
            }
            let tx = self.tx.clone();
            let wake = self.out.wake.clone();
            self.runtime.spawn(async move {
                let options = rune::FileDialogOptions {
                    title: "Save download".into(),
                    file_name: Some(req.name),
                    ..Default::default()
                };
                let path = rune::FileDialogs::native()
                    .save(options)
                    .await
                    .ok()
                    .flatten();
                let _ = tx.send(Work::Save(
                    req.tab_id,
                    req.id,
                    path.map(|p| p.to_string_lossy().into_owned()),
                ));
                wake();
            });
        }
        self.trim_hidden(&mut s);
        let work = s.rx.try_iter().take(128).collect::<Vec<_>>();
        if work.len() == 128 {
            (self.out.wake)();
        }
        drop(s);
        for (id, scheme) in schemes {
            self.script(id, &super::safe_action::appearance_script(scheme), Reply::Control);
        }
        for (id, action) in store_pages {
            let script = format!("({})({})", include_str!("chromium/store.js"), json!(action));
            self.script(id, &script, Reply::Control);
        }
        for (reply, result) in replies {
            self.complete(reply, result);
        }
        for (opener, url, background) in popups {
            self.open_child(opener, url, background);
        }
        for msg in work {
            match msg {
                Work::AgentActive(id, active) => {
                    if let Some(tab) = self.tab(id) {
                        self.state.borrow_mut().host.set_tab_unthrottled(tab.native, active || self.recording.get() == Some(id));
                    }
                }
                Work::Save(tab, request, path) => self
                    .state
                    .borrow_mut()
                    .host
                    .answer_download_save(tab, request, path),
                Work::Agent(id, mut m) => {
                    let reply = Reply::Agent(id, m["id"].take());
                    if !super::bot_input(id)
                        || !self.tab(id).is_some_and(|t| {
                            t.guard
                                .lock()
                                .unwrap()
                                .as_ref()
                                .is_some_and(DeviceCommandGuard::live)
                        })
                    {
                        self.complete(reply, Err("Browser control ended".into()));
                        continue;
                    }
                    let params = m["params"].take();
                    self.request(id, m["method"].as_str().unwrap_or_default(), params, reply);
                }
            }
        }
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        let state = self.state.get_mut();
        for t in state.tabs.values() {
            t.cdp.close();
        }
        state.host.shutdown_sidecar();
    }
}
async fn browse(tab: Arc<Tab>, action: PageAction, url: &str) -> Result<Value> {
    let started = tokio::time::Instant::now();
    let budget = action.budget();
    let (kind, mut args, scope) = action.browse_input();
    {
        let mut state = tab.state.lock().unwrap();
        if state.0 != scope {
            *state = (scope, Arc::new(TabState::default()));
        }
    }
    let name = if kind == "type" && args["clear"] == true {
        "fill"
    } else {
        kind
    };
    let wants_image = args["includeImage"] == true;
    let options = args.as_object_mut().unwrap();
    actions::normalize(kind, options)?;
    if let Some(locator) = options
        .remove("locator")
        .and_then(|value| value.as_str().map(str::to_owned))
    {
        if let Some(reference) = locator.strip_prefix("aria-ref=") {
            options.insert("ref".into(), json!(reference));
        } else {
            let selector = super::safe_action::named_selector(&locator)
                .unwrap_or_else(|| locator.strip_prefix("css=").unwrap_or(&locator).to_owned());
            options.insert("selector".into(), json!(selector));
        }
    }
    if let Some(selector) = options
        .get("selector")
        .and_then(Value::as_str)
        .and_then(super::safe_action::named_selector)
    {
        options.insert("selector".into(), json!(selector));
    }
    if name == "fill" {
        if let Some(text) = options.remove("text") {
            options.insert("value".into(), text);
        }
        if !options.contains_key("ref") && !options.contains_key("selector") {
            options.insert("selector".into(), json!(":focus"));
        }
    }
    // The desktop polls unmatched conditions. Avoid a full page query while the
    // requested URL is still loading, and recheck it after a DOM wait.
    let includes = options.remove("urlIncludes");
    let needle = includes.as_ref().and_then(Value::as_str);
    if kind == "wait_for" && let Some(part) = needle {
        let matched = url.split(['?', '#']).next().unwrap_or_default().contains(part);
        if !matched || !["selector", "text", "ref"].iter().any(|k| options.contains_key(*k)) {
            return Ok(json!({"matched":matched,"url":url}));
        }
    }
    let timeout = options.remove("timeoutMs").and_then(|v| v.as_u64()).unwrap_or(budget).clamp(1, 30_000);
    for ignored in ["clear", "includeImage", "confirm"] {
        options.remove(ignored);
    }
    if kind == "wait_for" {
        options.insert("exact".into(), json!(true));
    }
    if kind == "snapshot" {
        // Keep early navigation refs as well as a useful amount of page structure.
        options.insert("compact".into(), json!(false));
        options.insert("maxItems".into(), json!(150));
    }
    options.insert("timeout".into(), json!(timeout));
    options.insert("tab".into(), json!(tab.id));
    // Managed tools are stateless. Keep page and ownership state in each call's context.
    static TOOLS: std::sync::LazyLock<HashMap<String, Arc<dyn browse_core::Tool>>> =
        std::sync::LazyLock::new(|| {
            browse_page::managed_tools()
                .into_iter()
                .map(|tool| (tool.spec().name, tool))
                .collect()
        });
    let ctx = ToolContext { browser: tab.clone(), file_roots: vec![] };
    if kind == "upload" { return actions::upload(&tab, url, ctx, args).await; }
    if matches!(kind, "type" | "press") && !actions::can_enter(&ctx, tab.id, &args, url, timeout).await {
        return Ok(json!({"browserError":"Use a visible, non-private field in the current document."}));
    }
    let tool = TOOLS.get(name)
        .ok_or_else(|| anyhow::anyhow!("Unsupported managed browser action"))?;
    if kind == "snapshot" {
        // A slow accessibility walk (or a frame detaching during a redirect) must
        // not consume the budget for independent reads or a requested screenshot.
        let outline = async {
            let result = tool.call(ctx.clone(), args).await.ok()?;
            if result.is_error { return None; }
            result.content.into_iter().find_map(|item| match item {
                Content::Text { text } if !text.trim().is_empty() =>
                    Some(text.chars().take(10000).collect::<String>()),
                _ => None,
            })
        };
        let deadline = started + Duration::from_millis(4800);
        let extra = started + Duration::from_millis(2400);
        let (tree, rendered, tables, metrics) = tokio::join!(
            tokio::time::timeout_at(deadline, outline),
            tokio::time::timeout_at(extra, rendered_text(&ctx, tab.id, url)),
            tokio::time::timeout_at(extra, browse_page::managed_tables(&ctx, tab.id as i64)),
            tokio::time::timeout_at(extra, tab.cdp.send("Page.getLayoutMetrics", json!({}), None)),
        );
        if *tab.url.lock().unwrap() != url {
            bail!("The page navigated during inspection");
        }
        let mut result = json!({"browserEngine":"chromium","automation":"tot-browse"});
        if let Ok(Some(tree)) = tree {
            result["accessibilityTree"] = json!(tree);
        } else {
            // The previous refs must never be used after an incomplete snapshot.
            tab.state.lock().unwrap().1 = Arc::new(TabState::default());
            result["accessibilityTree"] = json!("");
            result["outlineUnavailable"] = json!(true);
            result["inspectionNote"] = json!("No element refs. Use the current text, tables or screenshot. Take a new snapshot before using refs.");
        }
        match rendered {
            Ok(Ok(observation)) if observation.is_object() => {
                result["visibleText"] = observation["text"].clone();
                result["inspectionScope"] = json!(
                    "Rendered text in the current top-level document, including below the fold. Hidden content, editable values and embedded documents are not read."
                );
                result["visibleTextTruncated"] = observation["truncated"].clone();
            }
            _ => {
                result["omitted"] = json!([
                    "Rendered page text was unavailable. The accessibility outline is separate; scroll or inspect the same tab with includeImage=true."
                ])
            }
        }
        if let Ok(Ok(tables)) = tables
            && tables["tables"]
                .as_array()
                .is_some_and(|tables| !tables.is_empty())
        {
            result["renderedTables"] = tables;
        }
        if let Ok(Ok(metrics)) = metrics {
            let viewport = &metrics["cssLayoutViewport"];
            result["layoutViewport"] = json!({"widthCssPx":viewport["clientWidth"],"heightCssPx":viewport["clientHeight"],"scrollXCssPx":viewport["pageX"],"scrollYCssPx":viewport["pageY"]});
        }
        if result["outlineUnavailable"] == true && result["renderedTables"].is_null()
            && result["visibleText"].as_str().is_none_or(|text| text.trim().is_empty())
        {
            if !wants_image { bail!("No page content was available"); }
            result["imageOnly"] = json!(true);
        }
        return Ok(result);
    }
    let result = tool.call(ctx, args).await?;
    if result.is_error {
        let reason = result.content.iter().find_map(|item| match item {
            Content::Text { text } => Some(text.chars().take(360).collect::<String>()),
            _ => None,
        });
        return Ok(
            json!({"browserError":reason.unwrap_or_else(|| "Browse could not complete this action".into())}),
        );
    }
    let mut data = result.structured_content.unwrap_or_else(|| result
        .content
        .into_iter()
        .find_map(|item| match item {
            Content::Text { text } => Some(text),
            _ => None,
        })
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({})));
    if kind == "wait_for" {
        let on_page = needle.is_none_or(|part| tab.url.lock().unwrap()
            .split(['?', '#']).next().unwrap_or_default().contains(part));
        data["matched"] = json!(data["ok"] == true && on_page);
    }
    Ok(data)
}

async fn rendered_text(ctx: &ToolContext, tab: TabId, url: &str) -> Result<Value> {
    let page = browse_page::state::tab(ctx, tab as i64)
        .await?
        .page(ctx)
        .await?;
    page.call_helpers_fn(
        &page.main_frame(),
        include_str!("rendered_text.js"),
        &[Arg::Json(json!(url))],
        false,
        false,
    )
    .await
}

#[cfg(test)]
#[test]
fn idle_browser_keeps_protected_pages_in_memory() {
    use IdleAction::*;
    assert_eq!(idle_action(Duration::from_secs(119), false, true), None);
    assert_eq!(idle_action(Duration::from_secs(120), false, false), Some(Freeze));
    assert_eq!(idle_action(Duration::from_secs(899), true, true), None);
    assert_eq!(idle_action(Duration::from_secs(900), true, true), Some(Hibernate));
    assert_eq!(idle_action(Duration::from_secs(3600), true, false), None);
}

#[cfg(test)]
#[test]
#[ignore = "downloads the verified engine and runs Chromium on a desktop"]
fn cef_managed_smoke() {
    use std::io::{Read, Write};
    use std::sync::atomic::AtomicBool;
    let root = std::env::var_os("TOT_BROWSER_TEST_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("tot-cef-integration"));
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut b = [0; 2048];
            if stream.read(&mut b).is_err() {
                continue;
            }
            let _=stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/html\r\n\r\n<!doctype html><title>Tot fixture</title><button id='inspect' onclick=\"document.title='Inspected';this.textContent='Inspected'\">Box score</button><form onsubmit='event.preventDefault();document.title=String(++window.searches)'><input id='name'></form><script>window.searches=0</script><div style='height:1600px'></div><table><tr><th>Team</th><th>Yards</th></tr><tr><td>Seattle</td><td>234</td></tr></table>");
        }
    });
    let (send, events) = mpsc::channel();
    prefetch_in(rune::dirs::AppDirs::rooted(root.clone(), "tot.smoke"));
    let e = Engine::new(
        None,
        Outbox {
            send,
            wake: Arc::new(|| {}),
        },
        rune::dirs::AppDirs::rooted(root, "tot.smoke"),
    )
    .unwrap();
    let mut rt = rune::Runtime::new((), |_, _| rune::el(), (320., 200.), rune::Env::new(true, 1.));
    rt.frame(0.);
    e.connect_frames(Some(60.), || rt.surface_waker());
    let id = super::next_tab_id();
    super::set_bot_input(id, true);
    e.blocker(true, vec![], None);
    e.open(id, url.clone(), false, None);
    let show = |w| {
        e.send(Cmd::Show {
            id: Some(id),
            rect: [0, 0, w, 600],
            cuts: [None; 4],
            viewport: None,
        })
    };
    show(800);
    let until = |timeout: u64, condition: &dyn Fn() -> bool| {
        let start = Instant::now();
        while !condition() {
            e.poll();
            assert!(
                !matches!(
                    e.state.borrow().status,
                    EngineStatus::Failed(_) | EngineStatus::Unsupported
                ),
                "{:?}",
                e.state.borrow().status
            );
            assert!(
                start.elapsed().as_secs() < timeout,
                "{:?} {:?}",
                e.state.borrow().status,
                e.state
                    .borrow()
                    .host
                    .tabs()
                    .iter()
                    .map(|t| (&t.url, &t.title, &t.load_error, &t.refusal))
                    .collect::<Vec<_>>()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    until(480, &|| {
        e.state
            .borrow()
            .pages
            .get(&id)
            .is_some_and(|p| p.title == "Tot fixture" && !p.loading)
    });
    // Advance only the residency clock. Exercise the real sidecar and keep
    // the mock URL, tab identity and browser profile across a cold wake.
    let hide = || e.send(Cmd::Show { id: None, rect: [0; 4], cuts: [None; 4], viewport: None });
    let advance_idle = |seconds| {
        let mut s = e.state.borrow_mut();
        assert!(s.host.engine_tab_hibernation(), "Engine lacks tab hibernation");
        s.last_idle_check = Instant::now() - Duration::from_secs(11);
        s.pages.get_mut(&id).unwrap().idle_since = Some(Instant::now() - Duration::from_secs(seconds));
        e.trim_hidden(&mut s);
        s.host.tab(s.tabs[&id].native).unwrap().residency()
    };
    hide();
    assert!(advance_idle(125).is_frozen());
    assert!(advance_idle(905).is_hibernated());
    show(800);
    until(10, &|| {
        let state = e.state.borrow();
        let page = state.host.tab(state.tabs[&id].native).unwrap();
        page.engine_confirmed() && !page.loading && !*state.tabs[&id].waking.borrow()
            && page.title == "Tot fixture"
    });
    // A remote read must also wake the page while it stays in the background.
    hide();
    assert!(advance_idle(125).is_frozen());
    assert!(advance_idle(905).is_hibernated());
    e.send(Cmd::DeviceAction {
        id,
        request: 42,
        url: url.clone(),
        action: PageAction::decode("snapshot", &Default::default()).unwrap(),
        guard: DeviceCommandGuard {
            session: Arc::new(AtomicBool::new(true)),
            binding: Arc::new(AtomicBool::new(true)),
        },
    });
    until(12, &|| events.try_iter().any(|event| match event {
        Event::DeviceAction { request: 42, result } => {
            assert!(result.unwrap()["visibleText"].as_str().unwrap().contains("Seattle"));
            true
        }
        _ => false,
    }));
    assert!(!e.visible(id));
    show(800);
    let action = |kind: &str, input: Value| {
        let tab = e.tab(id).unwrap();
        let decoded = PageAction::decode(kind, input.as_object().unwrap()).unwrap();
        *tab.guard.lock().unwrap() = Some(DeviceCommandGuard {
            session: Arc::new(AtomicBool::new(true)),
            binding: Arc::new(AtomicBool::new(true)),
        });
        let start = Instant::now();
        let handle = e.runtime.spawn({
            let url = url.clone();
            async move { browse(tab, decoded, &url).await }
        });
        until(14, &|| handle.is_finished());
        let result = e.runtime.block_on(handle).unwrap().unwrap();
        eprintln!("BROWSE {kind} {:.2} ms", start.elapsed().as_secs_f64() * 1000.);
        eprintln!("{kind}: {:.400}", result.to_string());
        result
    };
    let snap = action("snapshot", json!({}));
    assert_eq!(snap["automation"], "tot-browse");
    let width = snap["layoutViewport"]["widthCssPx"].as_u64().unwrap();
    assert!(snap["visibleText"].as_str().unwrap().contains("Seattle"));
    assert!(snap["accessibilityTree"].as_str().unwrap().contains("Box score"));
    action("click", json!({"selector":"#inspect"}));
    until(5, &|| e.state.borrow().pages[&id].title == "Inspected");
    if std::env::var_os("TOT_BROWSE_BENCH").is_some() {
        e.script(id, r##"
            const t = document.querySelector('table');
            for (let i = 0; i < 240; i++) {
                const r = t.insertRow();
                r.insertCell().textContent = 'Team ' + i;
                r.insertCell().textContent = i;
            }
            const button = document.querySelector('#inspect');
            const other = document.createElement('button');
            other.id = 'other';
            other.textContent = 'Next';
            other.style.marginLeft = '450px';
            button.after(other);
            window.hits = 0;
            button.onclick = other.onclick = () => { document.querySelector("#name").value = ""; document.title = 'Hit ' + (++window.hits) };
            document.title = 'Dense';
        "##, Reply::Control);
        until(5, &|| e.state.borrow().pages[&id].title == "Dense");
        for i in 0..=20 {
            let start = Instant::now();
            let snap = action("snapshot", json!({}));
            assert!(snap["visibleText"].as_str().unwrap().contains("Team 239"));
            assert!(snap["accessibilityTree"].as_str().unwrap().contains("Inspected"));
            assert!(!snap["renderedTables"].is_null());
            let target = if i % 2 == 0 { "#other" } else { "#inspect" };
            let clicked = action("click", json!({"selector":target}));
            assert!(clicked["browserError"].is_null(), "{clicked}");
            until(3, &|| e.state.borrow().pages[&id].title == format!("Hit {}", i + 1));
            let typed = action("type", json!({"selector":"#name","text":format!("search {i:02}")}));
            assert!(typed["browserError"].is_null(), "{typed}");
            eprintln!("CYCLE {i} {:.2}", start.elapsed().as_secs_f64() * 1000.);
        }
        e.script(id, "document.title=document.querySelector('#name').value", Reply::Control);
        until(3, &|| e.state.borrow().pages[&id].title == "search 20");
    }
    action("type", json!({"selector":"#name","text":"Tot"}));
    let filled = action("type", json!({"selector":"#name","text":"search result","clear":true}));
    assert!(filled["browserError"].is_null(), "{filled}");
    e.script(id, "document.title=document.querySelector('#name').value", Reply::Control);
    until(3, &|| e.state.borrow().pages[&id].title == "search result");
    assert_eq!(action("wait_for", json!({"urlIncludes":"127.0.0.1"}))["matched"], true);
    assert_eq!(action("wait_for", json!({"urlIncludes":"wrong/path","text":"Seattle"}))["matched"], false);
    e.script(id, r##"
        const examples = document.createElement("section");
        examples.innerHTML = '<select aria-label="Shade" id="shade"><option>Red</option><option value="b">Blue</option></select>' +
            '<input type="password" id="private"><button draggable="true">Drag item</button>' +
            '<button id="target" style="margin-left:110px">Drop here</button>';
        document.body.prepend(examples);
        const target = document.querySelector("#target");
        target.addEventListener("mouseover", () => document.title = "Hovered", { once: true });
        target.ondblclick = () => document.title = "Double";
        target.ondragover = e => e.preventDefault();
        target.ondrop = e => { e.preventDefault(); document.title = "Dropped"; };
        target.onkeydown = e => { if (e.ctrlKey && e.key === "Enter") document.title = "Pressed" };
        document.title = "Inputs ready";
    "##, Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Inputs ready");
    assert!(action("type", json!({"selector":"#private","text":"blocked"}))["browserError"].is_string());
    let result = action("select", json!({"selector":"#shade","values":["Blue"]}));
    assert_eq!(result["selected"], json!(["b"]));
    let snap = action("snapshot", json!({}));
    let locator = |label: &str| {
        let line = snap["accessibilityTree"].as_str().unwrap().lines()
            .find(|s| s.contains(label) && s.contains("ref=")).unwrap();
        let id = line.split_once("ref=").unwrap().1.split(|c: char| !c.is_alphanumeric()).next().unwrap();
        format!("aria-ref={id}")
    };
    let target = locator("Drop here");
    action("hover", json!({"locator":target}));
    until(5, &|| e.state.borrow().pages[&id].title == "Hovered");
    action("click", json!({"locator":target,"clickCount":2}));
    until(5, &|| e.state.borrow().pages[&id].title == "Double");
    action("press", json!({"key":"Enter","modifiers":["Control"]}));
    until(5, &|| e.state.borrow().pages[&id].title == "Pressed");
    let dragged = action("drag", json!({"source":locator("Drag item"), "target":target}));
    assert!(dragged["browserError"].is_null(), "{dragged}");
    until(5, &|| e.state.borrow().pages[&id].title == "Dropped");
    action("scroll", json!({"deltaY":400}));
    show(680);
    until(5, &|| e.surface(id).unwrap().latest().is_some());
    std::thread::sleep(Duration::from_millis(300));
    let snap = action("snapshot", json!({}));
    assert_eq!(snap["layoutViewport"]["widthCssPx"], width - 120);
    assert!(snap["layoutViewport"]["scrollYCssPx"].as_f64().unwrap() > 0.);
    super::set_bot_input(id, false);
    e.poll();
    e.script(id, "setTimeout(() => document.title = prompt('Local question', 'initial'), 0)", Reply::Control);
    until(5, &|| e.prompt(id).is_some_and(|p| p.armed));
    let question = e.prompt(id).unwrap();
    assert!(matches!(&question.request, prompts::Request::Dialog(d) if d.default_text == "initial"));
    super::set_bot_input(id, true);
    assert!(!e.answer_prompt(&question, true, "agent".into(), None));
    super::set_bot_input(id, false);
    assert!(e.answer_prompt(&question, true, "answered".into(), None));
    assert!(!e.answer_prompt(&question, true, "stale".into(), None));
    until(5, &|| e.state.borrow().pages[&id].title == "answered");
    hide();
    assert!(advance_idle(125).is_frozen());
    assert!(advance_idle(905).is_frozen());
    show(680);
    e.script(id, "document.title=document.querySelector('#name').value+' retained'", Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "search result retained");
    e.input(id, Input::Focus);
    // A narrow work area must leave the requested CSS size intact. Check that real
    // Chromium selection uses the second press, rather than a synthetic dblclick.
    e.send(Cmd::Show {
        id: Some(id), rect: [0, 0, 320, 200], cuts: [None; 4], viewport: Some((1280., 800.)),
    });
    e.script(id, r#"
        const field = document.querySelector('#name');
        field.style = 'position:fixed;top:40px;left:40px;font:20px monospace';
        field.addEventListener('dblclick', () => {
            document.title = field.value.slice(field.selectionStart,field.selectionEnd).trim();
        }, {once:true});
        const ready = () => {
            if (innerWidth === 1280 && innerHeight === 800) document.title = 'Desktop ready';
            else requestAnimationFrame(ready);
        };
        ready();
    "#, Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Desktop ready");
    until(5, &|| e.surface(id).unwrap().latest().is_some_and(|f| f.size == [1280, 800]));
    rt.frame(1.);
    let input_at = Instant::now();
    for clicks in [1, 2] {
        for up in [false, true] {
            e.input(id, Input::Button {
                x: 70., y: 50., button: rune::PointerButton::Primary, up, clicks, mods: Default::default(),
            });
        }
    }
    until(5, &|| e.state.borrow().pages[&id].title == "search" && rt.live_pending());
    eprintln!("Native selection and frame wake in {:?}", input_at.elapsed());
    show(680);
    e.script(id, "document.querySelector('#name').removeAttribute('style')", Reply::Control);
    // Rune requests a reference, the document returns only a single-use selection key.
    e.script(id, "addEventListener('tot-office-selection',()=>history.replaceState(null,'','#ask-fixture'));document.title='Selection ready'", Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Selection ready");
    e.input(id, Input::OfficeSelection);
    until(5, &|| e.state.borrow().pages[&id].url.ends_with("#ask-fixture"));
    e.script(id, "history.replaceState(null,'',location.pathname);document.querySelector('#name').focus();document.title='Ready'", Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Ready");
    let enter = rune::KeyEvent { key: rune::Key::Enter, mods: Default::default() };
    assert!(e.key(id, &enter, true));
    assert!(e.key(id, &enter, false));
    until(5, &|| e.state.borrow().pages[&id].title == "1");
    let carriage_return = rune::KeyEvent { key: rune::Key::Text("\r".into()), mods: Default::default() };
    assert!(e.key(id, &carriage_return, true));
    assert!(e.key(id, &carriage_return, false));
    until(5, &|| e.state.borrow().pages[&id].title == "2");
    e.send(Cmd::Annotate {
        id,
        mode: super::AnnotationMode::Region,
    });
    // Synchronize with the page before sending real CEF pointer events.
    e.script(id, "if (window.__tot_browser_annotation__?.mode === 'region') document.title = 'Marking'", Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Marking");
    for (phase, x, y) in [("down", 50, 60), ("move", 180, 140), ("up", 180, 140)] {
        let (x, y, mods) = (x as f32, y as f32, rune::Mods::default());
        e.input(id, if phase == "move" {
            Input::Move { x, y, mods, leave: false }
        } else {
            Input::Button { x, y, button: rune::PointerButton::Primary, up: phase == "up", clicks: 1, mods }
        });
    }
    e.script(id, r#"
        const marked = () => {
            if (window.__tot_browser_annotation__.marks[0]?.rect[2] === 130) document.title = 'Marked';
            else requestAnimationFrame(marked);
        };
        marked();
    "#, Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Marked");
    e.capture(id, url, Some(99));
    until(10, &|| {
        events.try_iter().any(|ev| match ev {
            Event::AnnotationImage { request: 99, bytes } => {
                let png = png::Decoder::new(std::io::Cursor::new(bytes.unwrap()));
                let mut reader = png.read_info().unwrap();
                let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
                let frame = reader.next_frame(&mut pixels).unwrap();
                let orange = pixels[..frame.buffer_size()].chunks_exact(frame.color_type.samples())
                    .filter(|p| p[0] > 220 && (85..135).contains(&p[1]) && p[2] < 35).count();
                assert!(orange > 100, "The PNG is missing the marked region ({orange} orange pixels)");
                true
            }
            Event::Notice(m) => {
                assert!(!m.contains("verify its content filter"), "{m}");
                eprintln!("{m}");
                false
            }
            _ => false,
        })
    });
    e.send(Cmd::Annotate { id, mode: super::AnnotationMode::Off });
    e.script(id, "if (!window.__tot_browser_annotation__) document.title = 'Unmarked'", Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Unmarked");
    e.send(Cmd::Float { id, active: true });
    e.resize_float(id, (640., 480.), 1.);
    assert_eq!(e.floating.get(), Some(id));
    e.send(Cmd::Float { id, active: false });
    assert_eq!(e.floating.get(), None);
    // Drive the scaled page through the same Rune drag handlers used in the workspace.
    e.script(id, r#"
        const box = document.createElement('input');
        box.value = 'hello browser';
        box.style = 'position:fixed;top:350px;left:900px;font:20px monospace;z-index:100';
        box.ondblclick = () => document.title = 'Selected ' +
            box.value.slice(box.selectionStart, box.selectionEnd).trim();
        document.body.appendChild(box);
        document.title = 'Scaled input';
    "#, Reply::Control);
    until(5, &|| e.state.borrow().pages[&id].title == "Scaled input");
    crate::browser::scaled_page_input(super::Engine { events, imp: None, chromium: Some(e) }, id);
}

#[cfg(test)]
#[test]
#[ignore = "requires the verified desktop Chromium engine"]
fn cef_chat_visual_interaction() {
    let root = std::path::PathBuf::from(std::env::var_os("TOT_BROWSER_TEST_ROOT").unwrap());
    let dirs = || rune::dirs::AppDirs::rooted(root.clone(), "tot.visual");
    prefetch_in(dirs());
    let (send, _events) = mpsc::channel();
    let e = Engine::new(None, Outbox { send, wake: Arc::new(|| {}) }, dirs()).unwrap();
    let mut viewer = rune::Runtime::new((), |_, _| rune::el(), (420., 288.), rune::Env::new(true, 1.));
    viewer.frame(0.);
    e.connect_frames(Some(60.), || viewer.surface_waker());
    let id = super::next_tab_id();
    let artifact = crate::work_area_project::state::ProjectArtifact::new("Private chart".to_owned(),
        r#"<button style="width:100px;height:64px" onclick="parent.postMessage('chosen','*')">Choose</button><script>onload=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>parent.postMessage('ready','*')))</script>"#);
    // Only the test shell receives this event, outside the opaque child.
    let shell = artifact.html.replace("<iframe title=",
        "<script>document.title='Shell';onmessage=e=>{if(e.data==='chosen')document.title='Selected';if(e.data==='ready')document.title='Ready'}</script><iframe title=");
    e.send(Cmd::OpenArtifact { id, html: shell });
    e.inline_size(id, 420., 288.);
    let until = |title: &str| {
        let start = Instant::now();
        loop {
            e.poll();
            let state = e.state.borrow();
            if state.pages.get(&id).is_some_and(|p| p.title == title && !p.loading) { break; }
            assert!(start.elapsed() < Duration::from_secs(7), "waiting for {title}, {:?}, {:?}",
                state.status, state.host.tabs().iter().map(|p| (&p.url, &p.title, &p.load_error, &p.refusal)).collect::<Vec<_>>());
            drop(state);
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    until("Ready");
    let page = e.state.borrow().artifacts.values().next().unwrap().0.clone();
    let start = Instant::now();
    while !e.surface(id).unwrap().latest().is_some_and(|frame| frame.size == [420, 288]) {
        e.poll();
        assert!(start.elapsed() < Duration::from_secs(7), "frame size {:?}", e.surface(id).unwrap().latest().map(|p| p.size));
        std::thread::sleep(Duration::from_millis(10));
    }
    viewer.frame(1.);
    assert_eq!(e.shown.get(), None);
    assert!(e.visible(id) && e.surface(id).is_some());
    e.input(id, Input::Focus);
    e.input(id, Input::Move { x:32., y:28., mods:rune::Mods::default(), leave:false });
    for up in [false, true] {
        e.input(id, Input::Button { x: 32., y: 28., button: rune::PointerButton::Primary, up, clicks: 1,
            mods: rune::Mods::default() });
    }
    until("Selected");
    e.send(Cmd::Close { id });
    assert!(!e.visible(id) && e.surface(id).is_none());
    assert!(e.state.borrow().artifacts.is_empty());
    assert!(!page.exists());
}

// A local preview grant is confined to one owner-only directory with one
// document. Pass a relative name to the engine and keep the root out of
// navigation history, address events and agent tabs.
struct PrivatePage(std::path::PathBuf);

impl PrivatePage {
    fn new(html: &str) -> std::io::Result<Self> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        let dir = std::env::temp_dir().canonicalize()?.join(format!("tot-visual-{}", uuid::Uuid::new_v4()));
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        let page = Self(dir);
        fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
            .open(page.0.join("index.html"))?.write_all(html.as_bytes())?;
        Ok(page)
    }
}

impl Drop for PrivatePage {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("index.html"));
        let _ = fs::remove_dir(&self.0);
    }
}
