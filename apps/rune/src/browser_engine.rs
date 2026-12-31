//! Work area browser backed by Chromium.
//!
//! Web content never receives Tot host credentials. There is no page-world IPC handler,
//! custom protocol or shared storage. Only http(s) and about:blank navigate.

use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[path = "browser_engine/safe_action.rs"]
pub(crate) mod safe_action;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
#[path = "browser_engine/chromium_filter.rs"]
mod chromium_filter;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
#[path = "browser_engine/chromium.rs"]
pub(crate) mod chromium;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
pub(crate) use browser_pane::TabSurface;

pub(crate) fn chromium_requested() -> bool {
    cfg!(all(feature="chromium",any(target_os="linux",target_os="macos")))
}

pub(crate) type TabId = u64;
pub(crate) const RECORD_CAPTURE: u64 = 1 << 62;

pub(crate) struct DeviceCommandGuard {
    pub session: Arc<AtomicBool>,
    pub binding: Arc<AtomicBool>,
}

impl DeviceCommandGuard {
    pub(crate) fn live(&self) -> bool {
        self.session.load(Ordering::Acquire) && self.binding.load(Ordering::Acquire)
    }
}

// Native input callbacks run outside the Rune view and must see a handoff immediately.
static BOT_INPUT: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<TabId>>> =
    std::sync::LazyLock::new(Default::default);

pub(super) fn set_bot_input(id: TabId, owned: bool) {
    let mut tabs = BOT_INPUT.lock().unwrap();
    if owned { tabs.insert(id); } else { tabs.remove(&id); }
}

pub(super) fn bot_input(id: TabId) -> bool { BOT_INPUT.lock().unwrap().contains(&id) }

pub(crate) fn next_tab_id() -> TabId {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SiteData { Cookies, Cache }

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PageAppearance { #[default] System, Light, Dark }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AnnotationMode { Element, Region, Draw, Clear, Off }
impl AnnotationMode {
    fn script(self) -> String {
        let mode = match self {
            Self::Element => "element", Self::Region => "region", Self::Draw => "draw", Self::Clear => "clear", Self::Off => "off",
        };
        include_str!("browser_engine/annotation.js").replace("const mode = MODE;", &format!("const mode = '{mode}';"))
    }
}

/// Ordered masks for mini chat, browser menu, composer and app chrome popovers.
pub(crate) type ViewportCuts = [Option<[i32; 4]>; 4];
pub(crate) const MINI_CHAT_RADIUS: i32 = 16;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) enum Cmd {
    Open { id: TabId, url: String },
    OpenArtifact { id: TabId, html: String },
    Close { id: TabId },
    Load { id: TabId, url: String },
    Back { id: TabId },
    Forward { id: TabId },
    Reload { id: TabId, hard: bool },
    Stop { id: TabId },
    Zoom { id: TabId, factor: f64 },
    Find { id: TabId, query: String, backwards: bool },
    DevTools { id: TabId },
    Screenshot { id: TabId },
    Annotate { id: TabId, mode: AnnotationMode },
    AttachAnnotation { id: TabId, url: String, request: u64 },
    ClearSiteData { id: TabId, host: String, kind: SiteData },
    Appearance {
        #[cfg_attr(any(feature = "chromium", not(target_os = "linux")), allow(dead_code))]
        id: TabId,
        appearance: PageAppearance,
    },
    AdBlocking { enabled: bool, sites: Vec<String>, reload: Option<TabId> },
    Float { id: TabId, active: bool },
    VideoPictureInPicture { id: TabId },
    PrepareFloatVideo { id: TabId },
    ClearFloatVideo { id: TabId },
    /// Physical bounds and cutouts for overlapping Rune controls, relative to the child.
    Show { id: Option<TabId>, rect: [i32; 4], cuts: ViewportCuts, viewport: Option<(f32, f32)> },
    ParkSize { id: TabId, size: [i32; 2] },
    DeviceAction { id: TabId, request: u64, action: safe_action::PageAction, url: String, guard: DeviceCommandGuard },
    DeviceNavigate { id: TabId, url: Option<String>, guard: DeviceCommandGuard },
    Focus { id: TabId },
    /// Return keyboard focus from web content to the Rune window.
    FocusParent,
    /// Destroy every web view and stop the engine.
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shortcut {
    Address,
    NewTab,
    ReopenTab,
    CloseTab,
    Reload,
    HardReload,
    ZoomIn,
    ZoomOut,
    ResetZoom,
    Find,
    Favorite,
    AttachScreenshot(Option<TabId>),
    MiniChat,
    ProjectPalette,
    ToggleWorkArea,
    ExpandWorkArea,
    Back,
    Forward,
    NextTab,
    PreviousTab,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Disposition {
    Active,
    Background,
    /// A verified extension's own page. Keep this tab out of agent inventory,
    /// history and screenshots for its entire lifetime, including redirects.
    Extension,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) enum Event {
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    CopyText(String),
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    StoreClick { id: TabId, url: String },
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    CopyImage(rune::ClipboardImage),
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    ChromiumPointer { id: TabId, point: [f32; 2] },
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    ChromiumCursor { id: TabId, cursor: rune::Cursor },
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    ChromiumFavicon { id: TabId, icon: Option<String> },
    Url { id: TabId, url: String },
    Title { id: TabId, title: String },
    Loading { id: TabId, loading: bool },
    Committed { id: TabId },
    Visited { id: TabId },
    History { id: TabId, back: bool, forward: bool },
    OpenTab { id: TabId, opener: TabId, url: String, disposition: Disposition },
    AddressSubmitted { id: TabId, input: String },
    CloseTab { id: TabId },
    Floated { id: TabId, active: bool },
    ReturnFloat { id: TabId },
    AnnotationImage { request: u64, bytes: Result<Vec<u8>, String> },
    FloatVideoReady { id: TabId },
    Shortcut(Shortcut),
    HumanInput { id: TabId, at: std::time::Instant },
    DeviceAction { request: u64, result: Option<serde_json::Value> },
    Failed { id: TabId, error: String },
    EngineProgress(Option<String>),
    Notice(String),
    /// The engine can't run; the browser shows why.
    Stopped(String),
}

pub(crate) fn allowed(url: &str) -> bool {
    let url = url.trim();
    if url.eq_ignore_ascii_case("about:blank") { return true; }
    let Some((scheme, _)) = url.split_once("://") else { return false; };
    (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        && reqwest::Url::parse(url).is_ok_and(|parsed| parsed.has_host())
}

#[derive(Clone)]
struct Outbox {
    send: Sender<Event>,
    wake: rune::Waker,
}
impl Outbox {
    fn post(&self, event: Event) {
        if self.send.send(event).is_ok() {
            (self.wake)();
        }
    }
}

pub(crate) const EVENT_BATCH: usize = 64;

pub(crate) struct Engine {
    events: Receiver<Event>,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) chromium: Option<chromium::Engine>,
}
impl Engine {
    pub(crate) fn start(parent: &rune::WindowHandle, wake: rune::Waker) -> Result<Self, String> {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        {
            let (send, events) = channel();
            let chromium = chromium::Engine::start(parent, Outbox { send, wake })?;
            Ok(Self { events, chromium: Some(chromium) })
        }
        #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
        {
            let _ = (parent, wake);
            Err("This Tot build does not include Chromium.".into())
        }
    }
    pub(crate) fn send(&self, cmd: Cmd) {
        #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
        let _ = cmd;
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(engine) = &self.chromium {
            return engine.send(cmd);
        }
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn connect_frames(&self, hz: Option<f64>, wake: impl FnOnce() -> rune::Waker) {
        if let Some(engine) = &self.chromium { engine.connect_frames(hz, wake); }
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn chromium_scheme(&self,dark:bool) {
        if let Some(engine)=&self.chromium {engine.scheme(dark);}
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn resize_float(&self,id:TabId,size:(f32,f32),scale:f32){
        if let Some(engine)=&self.chromium {engine.resize_float(id,size,scale);}
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn chromium_surface(&self, id: TabId) -> Option<TabSurface> {
        self.chromium.as_ref()?.surface(id)
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn chromium_key(&self,id:TabId, ev:&rune::KeyEvent, down:bool)->bool {
        self.chromium.as_ref().is_some_and(|e|e.key(id,ev,down))
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn private_open(&self,id:TabId,url:String){
        if let Some(engine)=&self.chromium {engine.open(id,url,true,None);}
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn chromium_input(&self, id: TabId, input: chromium::Input) {
        if let Some(engine) = &self.chromium { engine.input(id, input); }
    }
    /// Leave time for other work in the app event loop, even if a page is busy.
    /// A full batch may have left input events queued ahead of agent commands.
    pub(crate) fn drain(&self) -> (Vec<Event>, bool) {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(engine) = &self.chromium { engine.poll(); }
        let events: Vec<_> = self.events.try_iter().take(EVENT_BATCH).collect();
        let full = events.len() == EVENT_BATCH;
        (events, full)
    }
}
