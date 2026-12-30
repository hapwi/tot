//! Work area browser. Desktop builds use Chromium. WebKit compatibility builds use child views.
//!
//! macOS: WKWebView subviews of the Rune window's content view, driven on the main thread.
//! Linux: WebKitGTK in an X11 child window of the Rune window, driven by a dedicated GTK
//! thread, so the Rune UI thread never pumps GTK. On native Wayland, WebKitGTK keeps
//! the same browser tabs in a separate native window because foreign child surfaces cannot be embedded.
//!
//! Web content never receives Tot host credentials. There is no page-world IPC handler,
//! custom protocol or shared storage. Only http(s) and about:blank navigate.

use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[path = "browser_engine/safe_action.rs"]
pub(crate) mod safe_action;
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "browser_engine/filter.rs"]
mod filter;
#[cfg(target_os = "linux")]
#[path = "browser_engine/linux_filter.rs"]
mod linux_filter;
#[cfg(target_os = "linux")]
#[path = "browser_engine/passwords.rs"]
pub(crate) mod passwords;
#[cfg(target_os = "macos")]
#[path = "browser_engine/mac_filter.rs"]
mod mac_filter;
#[cfg(target_os = "macos")]
#[path = "browser_engine/mac_overlay.rs"]
mod mac_overlay;
#[cfg(target_os = "macos")]
#[path = "browser_engine/mac_popup.rs"]
mod mac_popup;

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
impl SiteData {
    fn label(self) -> &'static str {
        match self { Self::Cookies => "cookies", Self::Cache => "cache" }
    }
}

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

/// An annotation capture must come from the site the user marked. macOS reports no load event
/// for in-page (history API) routing, so the tab address can lag; compare origins, not URLs.
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
pub(crate) fn same_capture_origin(current: &str, expected: &str) -> bool {
    current == expected || matches!((reqwest::Url::parse(current), reqwest::Url::parse(expected)),
        (Ok(a), Ok(b)) if a.origin().is_tuple() && a.origin() == b.origin())
}

/// WebKit reports website data grouped by its public-suffix-list site name. Only use that
/// site's record (or an exact hostname record), never a textual suffix without a dot boundary.
fn site_matches(host: &str, record: &str) -> bool {
    let record = record.trim_end_matches('.').to_ascii_lowercase();
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    !record.is_empty() && (host == record || (record.contains('.') && host.strip_suffix(&record).is_some_and(|prefix| prefix.ends_with('.'))))
}

/// Ordered masks for mini chat, browser menu, composer and app chrome popovers.
pub(crate) type ViewportCuts = [Option<[i32; 4]>; 4];
pub(crate) const MINI_CHAT_RADIUS: i32 = 16;
#[cfg(any(target_os = "linux", target_os = "macos"))]
const CUT_RADII: [i32; 4] = [MINI_CHAT_RADIUS, 11, 12, 11];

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
    #[cfg(target_os = "linux")]
    Password { id: TabId, page: reqwest::Url, action: passwords::PasswordAction },
    ClearSiteData { id: TabId, host: String, kind: SiteData },
    Appearance {
        // WebKit on Linux sets appearance per view. Chromium and macOS apply it globally.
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

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn video_pip(view: &wry::WebView, out: &Outbox) {
    let notice = out.clone();
    // Use only platform media presentation APIs. This doesn't copy, expose, or record a feed.
    let script = r#"(() => {
        if (document.pictureInPictureElement && document.exitPictureInPicture) {
            document.exitPictureInPicture().catch(() => {});
            return 'requested';
        }
        const videos = [...document.querySelectorAll('video')];
        const floating = videos.find(v => v.webkitPresentationMode === 'picture-in-picture');
        if (floating) {
            floating.webkitSetPresentationMode('inline');
            return 'requested';
        }
        const v = videos.find(v => !v.paused && !v.ended && v.readyState > 1);
        if (!v) return 'play-video';
        try {
            if (v.webkitSupportsPresentationMode?.('picture-in-picture')) {
                v.webkitSetPresentationMode('picture-in-picture');
                return v.webkitPresentationMode === 'picture-in-picture' ? 'requested' : 'unsupported';
            }
            if (document.pictureInPictureEnabled && v.requestPictureInPicture) {
                if (navigator.userActivation && !navigator.userActivation.isActive) return 'gesture';
                v.requestPictureInPicture().catch(() => {});
                return 'requested';
            }
        } catch {}
        return 'unsupported';
    })()"#;
    if view.evaluate_script_with_callback(script, move |result| {
        let status = serde_json::from_str::<String>(&result).unwrap_or(result);
        let text = match status.as_str() {
            "requested" => return,
            "play-video" => "Play a video in this page before using picture-in-picture.",
            "gesture" => "Use the video player’s picture-in-picture button, or choose Float page.",
            _ => "This WebKit video doesn’t support picture-in-picture. You can still float the whole page.",
        };
        notice.post(Event::Notice(text.into()));
    }).is_err() {
        out.post(Event::Notice("Couldn’t open picture-in-picture for this page.".into()));
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn prepare_float_video(view: &wry::WebView, id: TabId, out: &Outbox) {
    let callback = out.clone();
    if view.evaluate_script_with_callback(include_str!("browser_engine/float_video.js"), move |result| {
        let status = serde_json::from_str::<String>(&result).unwrap_or(result);
        match status.as_str() {
            "ready" => callback.post(Event::FloatVideoReady { id }),
            "play-video" => callback.post(Event::Notice("Play a video on this page first.".into())),
            _ => callback.post(Event::Notice("This player can’t be separated from its page. Try Float page instead.".into())),
        }
    }).is_err() {
        out.post(Event::Notice("Couldn’t float this video.".into()));
    }
}
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn clear_float_video(view: &wry::WebView) {
    let _ = view.evaluate_script("window.__tot_floating_video__?.()");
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

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn human_input(&self, id: TabId) {
        self.post(Event::HumanInput { id, at: std::time::Instant::now() });
    }
}

pub(crate) const EVENT_BATCH: usize = 64;

pub(crate) struct Engine {
    events: Receiver<Event>,
    imp: Option<imp::Engine>,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) chromium: Option<chromium::Engine>,
}
impl Engine {
    pub(crate) fn start(parent: &rune::WindowHandle, wake: rune::Waker) -> Result<Self, String> {
        let (send, events) = channel();
        let out = Outbox { send, wake };
        if chromium_requested() {
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            return Ok(Self { events, imp: None, chromium: Some(chromium::Engine::start(parent, out)?) });
            #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
            return Err("This Tot build does not include Chromium.".into());
        }
        let imp = imp::Engine::start(parent, out)?;
        Ok(Self { events, imp: Some(imp),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            chromium: None })

    }
    pub(crate) fn send(&self, cmd: Cmd) {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(engine) = &self.chromium {
            return engine.send(cmd);
        }
        if let Some(imp) = &self.imp { imp.send(cmd); }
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
    #[cfg(target_os = "macos")]
    pub(crate) fn return_keyboard_to_composer(&self) {
        if let Some(imp) = &self.imp { imp.return_keyboard_to_composer(); }
    }
    /// Leave time for other work in the app event loop, even if a page is busy.
    /// A full batch may have left input events queued ahead of agent commands.
    pub(crate) fn drain(&self) -> (Vec<Event>, bool) {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(engine) = &self.chromium { engine.poll(); }
        let events: Vec<_> = self.events.try_iter().take(EVENT_BATCH).collect();
        let full = events.len() == EVENT_BATCH;
        #[cfg(target_os = "macos")]
        {
            let mut events = events;
            let navigated: std::collections::HashSet<_> = events.iter().filter_map(|event| match event {
                Event::Url { id, .. } | Event::Loading { id, .. } | Event::OpenTab { id, .. } => Some(*id),
                _ => None,
            }).collect();
            if !navigated.is_empty() && let Some(imp) = &self.imp {
                events.extend(imp.history(navigated));
            }
            (events, full)
        }
        #[cfg(not(target_os = "macos"))]
        (events, full)
    }
}

/// Modern desktop Safari User-Agent so sites (like Google, X, and YouTube) serve their full
/// modern web experience instead of falling back to legacy/basic HTML for bare WKWebView/WebKitGTK.
#[cfg(target_os = "macos")]
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15";
#[cfg(target_os = "linux")]
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15";

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn builder<'a>(base: wry::WebViewBuilder<'a>, id: TabId, url: Option<&str>, out: &Outbox,
    popup: impl Fn(String, wry::NewWindowFeatures) -> wry::NewWindowResponse + 'static,
) -> wry::WebViewBuilder<'a> {
    let (load, title) = (out.clone(), out.clone());
    let base = base.with_user_agent(BROWSER_USER_AGENT);
    let base = if let Some(url) = url { base.with_url(url) } else { base };
    #[cfg(target_os = "linux")]
    let base = base.with_download_started_handler(|_, path| linux_actions::download_destination(path));
    #[cfg(target_os = "macos")]
    let base = {
        let downloads = out.clone();
        base.with_download_started_handler(|_, path| mac_actions::download_destination(path))
            .with_download_completed_handler(move |_, _, ok| {
                if ok { downloads.post(Event::Notice("Download complete.".into())); }
            })
    };
    base
        // Linux parks hidden views outside the window instead (see `Cmd::Show`).
        .with_visible(cfg!(target_os = "linux"))
        .with_devtools(false)
        .with_clipboard(true)
        .with_focused(false)
        .with_accept_first_mouse(true)
        .with_bounds(bounds(PARKED))
        // Wry supplies only a URL here, including for page-initiated subframe loads.
        .with_navigation_handler(|url| allowed(&url))
        .with_on_page_load_handler(move |event, url| {
            let loading = matches!(event, wry::PageLoadEvent::Started);
            let has_page = url != "about:blank";
            load.post(Event::Url { id, url });
            // Wry reports Started at the actual WebKit commit on both desktop ports.
            if loading && has_page { load.post(Event::Committed { id }); }
            load.post(Event::Loading { id, loading });
            if !loading {
                load.post(Event::Visited { id });
            }
        })
        .with_document_title_changed_handler(move |text| title.post(Event::Title { id, title: text }))
        .with_new_window_req_handler(move |url, features| {
            if allowed(&url) { popup(url, features) } else { wry::NewWindowResponse::Deny }
        })
}

/// The panel colour behind the browser, as 0xRRGGBB. A new web view paints it until its first
/// page commits, so opening a tab never flashes WebKit's default white over a dark theme.
#[cfg(target_os = "linux")]
static PAGE_BACKDROP: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0xffffff);

#[cfg(target_os = "linux")]
pub(crate) fn set_page_backdrop(rgb: [f32; 3]) {
    let byte = |v: f32| (v.clamp(0., 1.) * 255.).round() as u32;
    let value = (byte(rgb[0]) << 16) | (byte(rgb[1]) << 8) | byte(rgb[2]);
    PAGE_BACKDROP.store(value, std::sync::atomic::Ordering::Relaxed);
}

#[cfg(target_os = "linux")]
fn page_backdrop() -> gtk::gdk::RGBA {
    let v = PAGE_BACKDROP.load(std::sync::atomic::Ordering::Relaxed);
    let channel = |shift: u32| ((v >> shift) & 0xff) as f64 / 255.;
    gtk::gdk::RGBA::new(channel(16), channel(8), channel(0), 1.)
}

/// Outside any window: X11 clips a child there, so it stays mapped and keeps rendering state.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const PARKED: [i32; 4] = [-20000, -20000, 800, 600];

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn artifact_builder(html: String) -> wry::WebViewBuilder<'static> {
    wry::WebViewBuilder::new().with_html(html).with_incognito(true)
        .with_navigation_handler(|url| matches!(url.as_str(), "about:blank" | "about:srcdoc"))
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_bounds(bounds(PARKED)).with_visible(false).with_focused(false)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
const VIEWPORT_RADIUS: i32 = 11; // 12pt panel corner, inside its 1pt border.

#[cfg(target_os = "linux")]
pub(crate) struct ViewportBottom {
    width: i32,
    height: i32,
    radius: i32,
}

#[cfg(target_os = "linux")]
impl ViewportBottom {
    pub(crate) fn new(width: i32, height: i32, scale: i32) -> Self {
        Self { width, height, radius: (VIEWPORT_RADIUS * scale).min(width / 2).min(height / 2) }
    }

    fn row_inset(&self, y: i32) -> i32 {
        let dy = f64::from((y - (self.height - self.radius)).max(0)) + 0.5;
        let radius = f64::from(self.radius);
        (radius - (radius * radius - dy * dy).sqrt()).round() as i32
    }

    pub(crate) fn bands(&self) -> impl Iterator<Item = [i32; 4]> + '_ {
        let top = self.height - self.radius;
        std::iter::once([0, 0, self.width, top]).chain((top..self.height).map(|y| {
            let inset = self.row_inset(y);
            [inset, y, self.width - 2 * inset, 1]
        }))
    }

    pub(crate) fn contains(&self, x: i32, y: i32) -> bool {
        if !(0..self.height).contains(&y) { return false; }
        let inset = if y < self.height - self.radius { 0 } else { self.row_inset(y) };
        (inset..self.width - inset).contains(&x)
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn bounds([x, y, w, h]: [i32; 4]) -> wry::Rect {
    wry::Rect {
        position: wry::dpi::PhysicalPosition::new(x, y).into(),
        size: wry::dpi::PhysicalSize::new(w.max(1) as u32, h.max(1) as u32).into(),
    }
}

#[cfg(target_os = "linux")]
#[path = "browser_engine/linux_actions.rs"]
mod linux_actions;

#[cfg(target_os = "linux")]
mod imp {
    use super::{Cmd, Event, Outbox, PARKED, PageAppearance, Shortcut, TabId, ViewportCuts, bounds, builder, clear_float_video, filter, linux_filter, next_tab_id, prepare_float_video, video_pip};
    use super::linux_actions as actions;
    use gtk::prelude::*;
    use raw_window_handle::{
        HandleError, HasWindowHandle, RawWindowHandle, WindowHandle, XlibWindowHandle,
    };
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
        rc::{Rc, Weak},
        sync::{Mutex, mpsc::{Receiver, Sender, channel}},
    };
    use webkit2gtk::WebViewExt;
    use wry::{WebViewBuilderExtUnix, WebViewExtUnix};

    #[derive(Clone)]
    struct GtkOwner {
        overlay: gtk::Overlay,
        rect: Rc<Cell<Option<crate::gtk_host::WebClip>>>,
        presented: Rc<Cell<Option<crate::gtk_host::WebClip>>>,
        slot: gtk::EventBox,
        stack: gtk::Stack,
        canvas: gtk::DrawingArea,
        drawable: Rc<Cell<bool>>,
    }

    impl GtkOwner {
        fn update_input_shape(&self) {
            let input = match (self.rect.get(), self.presented.get()) {
                (Some(current), Some(presented)) if self.drawable.get() => current.intersection(presented),
                _ => gtk::cairo::Region::create(),
            };
            self.slot.input_shape_combine_region(Some(&input));
        }
    }

    thread_local! { static OWNER: RefCell<Option<GtkOwner>> = const { RefCell::new(None) }; }

    pub(crate) fn gtk_begin(overlay: gtk::Overlay, rect: Rc<Cell<Option<crate::gtk_host::WebClip>>>, presented: Rc<Cell<Option<crate::gtk_host::WebClip>>>, slot: gtk::EventBox, stack: gtk::Stack, canvas: gtk::DrawingArea) {
        let (tx, inbox) = channel();
        let context = Box::leak(Box::new(wry::WebContext::new(Some(data_dir()))));
        GTK.with_borrow_mut(|g| *g = Some(Gtk { inbox, context, current: None }));
        OWNER.with_borrow_mut(|g| *g = Some(GtkOwner { overlay, rect, presented, slot, stack, canvas, drawable: Rc::new(Cell::new(false)) }));
        *SENDER.lock().unwrap() = Some(tx);
    }

    pub(crate) fn gtk_input_shape() {
        if let Some(owner) = OWNER.with_borrow(Clone::clone) {
            owner.update_input_shape();
        }
    }

    pub(crate) fn gtk_drawable(visible: bool) {
        let owner = OWNER.with_borrow(|owner| owner.clone());
        let Some(owner) = owner else { return; };
        if owner.drawable.replace(visible) == visible { return; }
        owner.update_input_shape();
        if visible && owner.rect.get().is_some() {
            owner.overlay.add_overlay(&owner.slot);
            owner.slot.show();
            owner.overlay.queue_resize();
        } else if owner.slot.parent().is_some() {
            owner.canvas.grab_focus();
            owner.slot.hide();
            owner.overlay.remove(&owner.slot);
        }
    }

    pub(crate) fn gtk_end() {
        GTK.with_borrow_mut(|g| { g.take(); });
        OWNER.with_borrow_mut(|g| { g.take(); });
        SENDER.lock().unwrap().take();
    }

    enum Msg {
        Attach(Option<XParent>, Outbox),
        Run(Cmd),
    }

    pub(super) struct Engine {
        gtk: Sender<Msg>,
        out: Outbox,
    }

    #[derive(Clone, Copy)]
    struct XParent(std::ffi::c_ulong);
    impl HasWindowHandle for XParent {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            let raw = RawWindowHandle::Xlib(XlibWindowHandle::new(self.0));
            // SAFETY: the Rune window outlives its web views: `on_window_released` drops the
            // engine, whose Shutdown destroys them, before the window goes.
            Ok(unsafe { WindowHandle::borrow_raw(raw) })
        }
    }

    // Wayland cannot reparent a WebKitGTK surface into Rune's Winit window.
    // Keep the same WebKit session and native tab views in one GTK companion window.
    #[derive(Clone)]
    enum Container {
        Embedded(XParent),
        Native(gtk::Stack),
        Hosted(GtkOwner),
    }
    impl Container {
        fn build(&self, builder: wry::WebViewBuilder<'_>) -> wry::Result<wry::WebView> {
            match self {
                Self::Embedded(parent) => builder.build_as_child(parent),
                Self::Native(stack) => builder.build_gtk(stack),
                Self::Hosted(owner) => builder.build_gtk(&owner.stack),
            }
        }
    }

    struct NativeWindow {
        window: gtk::Window,
        address: gtk::Entry,
        active: Rc<std::cell::Cell<Option<TabId>>>,
    }
    impl NativeWindow {
        fn new(out: Outbox) -> (Self, Container) {
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            window.set_widget_name("tot-native-browser");
            window.set_title("Tot Browser");
            window.set_default_size(980, 700);
            let stack = gtk::Stack::new();
            window.add(&stack);
            stack.show();
            let active = Rc::new(std::cell::Cell::new(None));
            let header = gtk::HeaderBar::new();
            header.set_title(Some("Tot Browser"));
            header.set_show_close_button(true);
            let address = gtk::Entry::new();
            address.set_width_chars(10);
            address.set_max_width_chars(42);
            address.set_placeholder_text(Some("Search or enter a website"));
            let navigate = out.clone();
            let selected = active.clone();
            address.connect_activate(move |address| {
                if let Some(id) = selected.get() {
                    navigate.post(Event::AddressSubmitted { id, input: address.text().to_string() });
                }
            });
            header.set_custom_title(Some(&address));
            for (icon, label, shortcut) in [
                ("go-previous-symbolic", "Back", Shortcut::Back),
                ("go-next-symbolic", "Forward", Shortcut::Forward),
                ("view-refresh-symbolic", "Reload", Shortcut::Reload),
            ] {
                let button = gtk::Button::from_icon_name(Some(icon), gtk::IconSize::Button);
                button.set_tooltip_text(Some(label));
                let clicked = out.clone();
                button.connect_clicked(move |_| clicked.post(Event::Shortcut(shortcut)));
                header.pack_start(&button);
            }
            header.show_all();
            window.set_titlebar(Some(&header));
            let closed = active.clone();
            window.connect_delete_event(move |window, _| {
                window.hide();
                if let Some(id) = closed.take() { out.post(Event::CloseTab { id }); }
                gtk::glib::Propagation::Stop
            });
            (Self { window, address, active }, Container::Native(stack))
        }
    }
    impl Drop for NativeWindow {
        fn drop(&mut self) {
            self.window.hide();
            // The engine releases its web views before the toplevel.
            unsafe { self.window.destroy(); }
        }
    }

    /// Web views of the current Rune window.
    type SharedViews = RefCell<HashMap<TabId, wry::WebView>>;
    struct Thread {
        container: Container,
        native: Option<NativeWindow>,
        out: Outbox,
        views: HashMap<TabId, wry::WebView>,
        popups: Rc<SharedViews>,
        blocking: filter::Preferences<linux_filter::Rule>,
        floating: Option<Floating>,
        parked_sizes: HashMap<TabId, [i32; 2]>,
        shown: Option<TabId>,
        password_epoch: Rc<Cell<u64>>,
        password_busy: Rc<Cell<bool>>,
    }
    struct Floating { id: TabId, window: gtk::Window, home: gtk::Container }
    impl Drop for Thread {
        fn drop(&mut self) {
            self.password_epoch.set(self.password_epoch.get().wrapping_add(1));
            dock(self);
            self.popups.borrow_mut().clear();
            self.views.clear();
        }
    }
    /// GTK-thread state; GTK initializes once per process, so the thread outlives engines.
    struct Gtk {
        inbox: Receiver<Msg>,
        context: &'static mut wry::WebContext,
        current: Option<Thread>,
    }
    thread_local! { static GTK: RefCell<Option<Gtk>> = const { RefCell::new(None) }; }
    static SENDER: Mutex<Option<Sender<Msg>>> = Mutex::new(None);

    /// Web storage of its own, apart from the Tot host's; `TOT_RUNE_BROWSER_DATA` overrides it
    /// so test runs stay out of a live Tot data directory.
    fn data_dir() -> std::path::PathBuf {
        if let Some(dir) = std::env::var_os("TOT_RUNE_BROWSER_DATA") {
            return dir.into();
        }
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| std::path::Path::new(&h).join(".local/share")))
            .unwrap_or_else(std::env::temp_dir)
            .join("tot/rune-browser")
    }

    /// The process's GTK thread, started on first use without blocking the caller.
    fn gtk_thread(x11: bool) -> Result<Sender<Msg>, String> {
        let mut sender = SENDER.lock().map_err(|e| e.to_string())?;
        if let Some(s) = sender.as_ref() {
            return Ok(s.clone());
        }
        let (send, inbox) = channel();
        std::thread::Builder::new()
            .name("tot-browser-gtk".into())
            .spawn(move || {
                gtk::gdk::set_allowed_backends(if x11 { "x11" } else { "wayland" });
                // On failure the inbox drops and the engine reports it on its next send.
                if gtk::init().is_err() {
                    return;
                }
                let context = Box::leak(Box::new(wry::WebContext::new(Some(data_dir()))));
                GTK.with(|g| *g.borrow_mut() = Some(Gtk { inbox, context, current: None }));
                gtk::glib::idle_add_local_once(drain);
                gtk::main();
            })
            .map_err(|e| e.to_string())?;
        *sender = Some(send.clone());
        Ok(send)
    }

    impl Engine {
        pub(super) fn start(parent: &rune::WindowHandle, out: Outbox) -> Result<Self, String> {
            if OWNER.with_borrow(Option::is_some) {
                let engine = Self { gtk: gtk_thread(false)?, out: out.clone() };
                engine.post(Msg::Attach(None, out));
                return Ok(engine);
            }
            let window = parent.with_raw_handle(|raw| match raw.as_raw() {
                RawWindowHandle::Xlib(x) => Ok(Some(XParent(x.window))),
                RawWindowHandle::Xcb(x) => Ok(Some(XParent(x.window.get() as std::ffi::c_ulong))),
                RawWindowHandle::Wayland(_) => Ok(None),
                _ => Err("This window system can’t host an embedded browser.".to_owned()),
            })??;
            let engine = Self { gtk: gtk_thread(window.is_some())?, out: out.clone() };
            engine.post(Msg::Attach(window, out));
            Ok(engine)
        }
        pub(super) fn send(&self, cmd: Cmd) {
            self.post(Msg::Run(cmd));
        }
        /// Messages queue until the GTK thread runs them; `invoke` only wakes it. Should
        /// `invoke` run here instead (GTK doesn't own the context yet), `drain` finds no GTK
        /// state on this thread and leaves the queue for the GTK thread's first idle.
        fn post(&self, msg: Msg) {
            if self.gtk.send(msg).is_ok() {
                if OWNER.with_borrow(Option::is_some) {
                    gtk::glib::idle_add_local_once(drain);
                } else {
                    gtk::glib::MainContext::default().invoke(drain);
                }
            } else {
                self.out.post(Event::Stopped("The native WebKit browser couldn’t start.".into()));
            }
        }
    }
    impl Drop for Engine {
        fn drop(&mut self) {
            self.send(Cmd::Shutdown);
        }
    }

    fn drain() {
        GTK.with(|g| {
            let Ok(mut g) = g.try_borrow_mut() else {
                // A web view call re-entered the loop mid-command: finish later.
                gtk::glib::idle_add_local_once(drain);
                return;
            };
            let Some(g) = g.as_mut() else { return };
            while let Ok(msg) = g.inbox.try_recv() {
                match msg {
                    Msg::Attach(parent, out) => {
                        let (native, container) = if let Some(parent) = parent {
                            (None, Container::Embedded(parent))
                        } else if let Some(owner) = OWNER.with_borrow(Clone::clone) {
                            (None, Container::Hosted(owner))
                        } else {
                            let (window, container) = NativeWindow::new(out.clone());
                            (Some(window), container)
                        };
                        g.current = Some(Thread {
                            native, container, out, views: HashMap::new(), popups: Default::default(),
                            blocking: Default::default(),
                            floating: None,
                            parked_sizes: HashMap::new(), shown: None,
                            password_epoch: Default::default(), password_busy: Default::default(),
                        });
                    }
                    Msg::Run(Cmd::Shutdown) => g.current = None,
                    Msg::Run(cmd) => {
                        if let Some(t) = g.current.as_mut() {
                            apply(t, &mut *g.context, cmd);
                        }
                    }
                }
            }
        });
    }

    fn history(id: TabId, view: &webkit2gtk::WebView, out: &Outbox) {
        out.post(Event::History { id, back: view.can_go_back(), forward: view.can_go_forward() });
    }

    fn shortcut(key: &gtk::gdk::EventKey) -> Option<Shortcut> {
        use gtk::gdk::{ModifierType, keys::constants as k};
        let mods = key.state();
        let ctrl = mods.contains(ModifierType::CONTROL_MASK);
        let shift = mods.contains(ModifierType::SHIFT_MASK);
        let alt = mods.contains(ModifierType::MOD1_MASK);
        let v = key.keyval();
        let primary = ctrl && !alt;
        Some(match () {
            _ if primary && (v == k::l || v == k::L) => Shortcut::Address,
            _ if primary && shift && (v == k::t || v == k::T) => Shortcut::ReopenTab,
            _ if primary && (v == k::t || v == k::T) => Shortcut::NewTab,
            _ if primary && (v == k::w || v == k::W) => Shortcut::CloseTab,
            _ if shift && ((primary && (v == k::r || v == k::R)) || v == k::F5) => Shortcut::HardReload,
            _ if (primary && (v == k::r || v == k::R)) || v == k::F5 => Shortcut::Reload,
            _ if primary && !shift && (v == k::f || v == k::F) => Shortcut::Find,
            _ if primary && !shift && (v == k::d || v == k::D) => Shortcut::Favorite,
            _ if primary && (v == k::equal || v == k::plus || v == k::KP_Add) => Shortcut::ZoomIn,
            _ if primary && (v == k::minus || v == k::KP_Subtract) => Shortcut::ZoomOut,
            _ if primary && (v == k::_0 || v == k::KP_0) => Shortcut::ResetZoom,
            _ if primary && !shift && (v == k::m || v == k::M) => Shortcut::MiniChat,
            _ if primary && !shift && (v == k::k || v == k::K) => Shortcut::ProjectPalette,
            _ if primary && !shift && (v == k::e || v == k::E) => Shortcut::ToggleWorkArea,
            _ if primary && shift && (v == k::b || v == k::B) => Shortcut::ExpandWorkArea,
            _ if primary && shift && (v == k::s || v == k::S) => Shortcut::AttachScreenshot(None),
            _ if primary && (v == k::Tab || v == k::ISO_Left_Tab) && shift => Shortcut::PreviousTab,
            _ if primary && v == k::ISO_Left_Tab => Shortcut::PreviousTab,
            _ if primary && v == k::Tab => Shortcut::NextTab,
            _ if primary && v == k::bracketleft => Shortcut::Back,
            _ if primary && v == k::bracketright => Shortcut::Forward,
            _ => return None,
        })
    }

    // The X11 child paints above Rune. Its bounding and input shapes leave room for Rune.
    fn clip_viewport(view: &webkit2gtk::WebView, rect: [i32; 4], cuts: ViewportCuts) {
        use x11_dl::xfixes;
        let Some(window) = view.toplevel().and_then(|top| top.window()) else { return };
        let Ok(display) = window.display().downcast::<gdkx11::X11Display>() else { return };
        let Ok(window) = window.downcast::<gdkx11::X11Window>() else { return };
        let Ok(fixes) = xfixes::Xlib::open() else { return };
        let width = rect[2].clamp(1, i16::MAX.into());
        let height = rect[3].clamp(1, i16::MAX.into());
        let scale = view.scale_factor();
        let to_xrect = |[x, y, w, h]: [i32; 4]| x11_dl::xlib::XRectangle {
            x: x as i16, y: y as i16, width: w as u16, height: h as u16,
        };
        let bottom = super::ViewportBottom::new(width, height, scale);
        let mut rows = bottom.bands().map(to_xrect).collect::<Vec<_>>();
        // GDK does not apply widget shapes to wry's foreign X window. Set its
        // regions on the owning GTK thread, in X11 physical pixels.
        unsafe {
            let dpy = gdkx11::ffi::gdk_x11_display_get_xdisplay(display.as_ptr().cast()).cast();
            let visual = (fixes.XFixesCreateRegion)(dpy, rows.as_mut_ptr(), rows.len() as i32);
            let input = (fixes.XFixesCreateRegion)(dpy, rows.as_mut_ptr(), rows.len() as i32);
            let subtract = |mask, bands: &mut [x11_dl::xlib::XRectangle]| {
                let cut = (fixes.XFixesCreateRegion)(dpy, bands.as_mut_ptr(), bands.len() as i32);
                (fixes.XFixesSubtractRegion)(dpy, mask, mask, cut);
                (fixes.XFixesDestroyRegion)(dpy, cut);
            };
            for (hole, radius) in cuts.into_iter().zip(super::CUT_RADII) {
                let Some(hole) = hole else { continue };
                subtract(visual, &mut rounded_bands(hole, radius * scale));
                subtract(input, &mut [to_xrect(hole)]);
            }
            (fixes.XFixesSetWindowShapeRegion)(dpy, window.xid(), 2, 0, 0, input); // ShapeInput
            (fixes.XFixesSetWindowShapeRegion)(dpy, window.xid(), 0, 0, 0, visual); // ShapeBounding
            (fixes.XFixesDestroyRegion)(dpy, input);
            (fixes.XFixesDestroyRegion)(dpy, visual);
        }
    }

    fn rounded_bands([x, y, width, height]: [i32; 4], radius: i32) -> Vec<x11_dl::xlib::XRectangle> {
        use x11_dl::xlib::XRectangle;
        let radius = radius.min(width / 2).min(height / 2);
        let mut rows = Vec::with_capacity((2 * radius + 1) as usize);
        let mut band = |inset: i32, row: i32, h: i32| rows.push(XRectangle {
            x: (x + inset) as i16, y: (y + row) as i16, width: (width - 2 * inset) as u16, height: h as u16,
        });
        if height > 2 * radius { band(0, radius, height - 2 * radius); }
        for row in 0..radius {
            let dy = f64::from(radius - row) - 0.5;
            let inset = (f64::from(radius) - (f64::from(radius * radius) - dy * dy).sqrt()).round() as i32;
            band(inset, row, 1);
            band(inset, height - 1 - row, 1);
        }
        rows
    }

    fn popup_handler(opener: TabId, container: Container, out: Outbox, popups: Weak<SharedViews>, blocking: filter::Preferences<linux_filter::Rule>) -> Box<dyn Fn(String, wry::NewWindowFeatures) -> wry::NewWindowResponse> {
        Box::new(move |url, features| {
            let Some(pending) = popups.upgrade() else { return wry::NewWindowResponse::Deny };
            let id = next_tab_id();
            let base = wry::WebViewBuilder::new().with_related_view(features.opener.webview);
            let built = container.build(builder(base, id, None, &out,
                popup_handler(id, container.clone(), out.clone(), popups.clone(), blocking.clone())));
            match built {
                Ok(view) => {
                    let webview = view.webview();
                    bind_view(id, &webview, &out);
                    configure_filter(&blocking, &out, &webview, |_| {});
                    pending.borrow_mut().insert(id, view);
                    out.post(Event::OpenTab { id, opener, url, disposition: crate::browser_engine::Disposition::Active });
                    wry::NewWindowResponse::Create { webview }
                }
                Err(error) => {
                    out.post(Event::Notice(format!("Couldn’t open popup tab. {error}")));
                    wry::NewWindowResponse::Deny
                }
            }
        })
    }

    fn bind_native_address(t: &Thread, id: TabId, view: &webkit2gtk::WebView) {
        let Some(native) = &t.native else { return };
        let selected = native.active.clone();
        let address = native.address.clone();
        view.connect_uri_notify(move |view| {
            if selected.get() == Some(id) && !address.has_focus() {
                address.set_text(view.uri().as_deref().unwrap_or_default());
            }
        });
    }

    fn bind_view(id: TabId, view: &webkit2gtk::WebView, out: &Outbox) {
        use webkit2gtk::{UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime};
        super::passwords::bind_world(view);
        // Keep the isolated world alive between snapshot and click. Without a
        // registered script WebKitGTK discards its element references after evaluation.
        if let Some(manager) = view.user_content_manager() {
            manager.add_script(&UserScript::for_world(
                "void 0", UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::Start,
                "TotWebActions", &[], &[],
            ));
        }
        let observer = out.clone();
        view.connect_uri_notify(move |v| {
            if let Some(uri) = v.uri() {
                observer.post(Event::Url { id, url: uri.to_string() });
            }
            history(id, v, &observer);
        });
        // The theme's panel until the first page commits, then WebKit's own white so pages
        // that rely on the default background still read correctly.
        view.set_background_color(&super::page_backdrop());
        let observer = out.clone();
        view.connect_load_changed(move |v, kind| {
            history(id, v, &observer);
            if kind == webkit2gtk::LoadEvent::Started {
                observer.post(Event::Loading { id, loading: true });
            }
            if kind == webkit2gtk::LoadEvent::Committed && v.uri().is_some_and(|uri| uri != "about:blank") {
                v.set_background_color(&gtk::gdk::RGBA::WHITE);
            }
        });
        let observer = out.clone();
        view.connect_load_failed(move |_, _, _, error| {
            if error.matches(webkit2gtk::NetworkError::Cancelled)
                || error.matches(webkit2gtk::PolicyError::FrameLoadInterruptedByPolicyChange) {
                observer.post(Event::Loading { id, loading: false });
            } else {
                observer.post(Event::Failed { id, error: error.message().to_string() });
            }
            true
        });
        let observer = out.clone();
        view.connect_web_process_terminated(move |_, _| {
            observer.post(Event::Failed {
                id,
                error: "The browser page stopped unexpectedly. Reload to try again.".into(),
            });
        });
        let observer = out.clone();
        view.connect_key_press_event(move |view, key| {
            let Some(shortcut) = shortcut(key) else {
                if super::bot_input(id) { return gtk::glib::Propagation::Stop; }
                observer.human_input(id);
                return gtk::glib::Propagation::Proceed;
            };
            if view.toplevel().is_some_and(|window| window.widget_name() == "tot-floating-browser") {
                // A standalone window must not close or navigate whichever tab happens to
                // be selected in the separate Rune window.
                if shortcut != Shortcut::CloseTab { return gtk::glib::Propagation::Proceed; }
                observer.post(Event::ReturnFloat { id });
            } else {
                let shortcut = if matches!(shortcut, Shortcut::AttachScreenshot(_)) {
                    Shortcut::AttachScreenshot(Some(id))
                } else {
                    shortcut
                };
                observer.post(Event::Shortcut(shortcut));
            }
            gtk::glib::Propagation::Stop
        });
        let observer = out.clone();
        view.connect_button_press_event(move |view, event| {
            if super::bot_input(id) { return gtk::glib::Propagation::Stop; }
            if event.button() == 1 {
                focus_embedded(view, None, event.time());
            }
            observer.human_input(id);
            gtk::glib::Propagation::Proceed
        });
        let observer = out.clone();
        view.connect_scroll_event(move |_, _| {
            if !super::bot_input(id) { observer.human_input(id); }
            gtk::glib::Propagation::Proceed
        });
        let observer = out.clone();
        view.connect_destroy(move |_| observer.post(Event::CloseTab { id }));
    }

    fn configure_filter(blocking: &filter::Preferences<linux_filter::Rule>, out: &Outbox, view: &webkit2gtk::WebView, done: impl FnOnce(&webkit2gtk::WebView) + 'static) {
        let (view, out) = (view.downgrade(), out.clone());
        blocking.resolve(
            |sites, complete| linux_filter::load(&data_dir().join("content-filters"), sites, complete),
            Box::new(move |result| {
                let Some(view) = view.upgrade() else { return };
                match result {
                    Ok(rule) => linux_filter::bind(&view, rule),
                    Err(error) => out.post(Event::Notice(format!("Ad and tracker blocking is unavailable. {error}"))),
                }
                done(&view);
            }),
        );
    }

    fn appearance(mode: PageAppearance) {
        let Some(settings) = gtk::Settings::default() else { return };
        match mode {
            PageAppearance::System => settings.reset_property("gtk-application-prefer-dark-theme"),
            PageAppearance::Light => settings.set_gtk_application_prefer_dark_theme(false),
            PageAppearance::Dark => settings.set_gtk_application_prefer_dark_theme(true),
        }
    }

    fn dock(t: &mut Thread) {
        let Some(Floating {id, window, home}) = t.floating.take() else { return };
        if let Some(view) = t.views.get(&id) {
            clear_float_video(view);
            let _ = view.reparent(&home);
            let _ = view.set_bounds(bounds(PARKED));
        }
        window.hide();
        // The web view has already been reparented out of this top-level window.
        unsafe { window.destroy(); }
        t.out.post(Event::Floated { id, active: false });
    }

    fn float(t: &mut Thread, id: TabId) {
        if t.floating.as_ref().is_some_and(|window| window.id == id) { return; }
        dock(t);
        let Some(view) = t.views.get(&id) else { return };
        let web = view.webview();
        let Some(home) = web.parent().and_then(|widget| widget.downcast::<gtk::Container>().ok()) else {
            t.out.post(Event::Notice("This page couldn’t be moved into a native window.".into()));
            return;
        };
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_widget_name("tot-floating-browser");
        window.set_title(&web.title().unwrap_or_else(|| "Tot browser".into()));
        window.set_default_size(646, 476);
        window.set_keep_above(true);
        let panel = gtk::Box::new(gtk::Orientation::Vertical, 0);
        window.add(&panel);
        if let Err(err) = view.reparent(&panel) {
            clear_float_video(view);
            t.out.post(Event::Notice(format!("Couldn’t float this page. {err}")));
            return;
        }
        let out = t.out.clone();
        window.connect_delete_event(move |_, _| {
            out.post(Event::ReturnFloat { id });
            gtk::glib::Propagation::Stop
        });
        window.show_all();
        window.present();
        web.grab_focus();
        t.floating = Some(Floating { id, window, home });
        t.out.post(Event::Floated { id, active: true });
    }

    fn apply(t: &mut Thread, context: &mut wry::WebContext, cmd: Cmd) {
        for (id, view) in t.popups.borrow_mut().drain().collect::<Vec<_>>() {
            bind_native_address(t, id, &view.webview());
            t.views.insert(id, view);
        }
        let gtk_view = |t: &Thread, id| t.views.get(&id).map(|v| v.webview());
        match cmd {
            Cmd::Open { id, url } => {
                let popup = popup_handler(id, t.container.clone(), t.out.clone(), Rc::downgrade(&t.popups), t.blocking.clone());
                let built = t.container.build(builder(wry::WebViewBuilder::new_with_web_context(context), id, None, &t.out, popup));
                match built {
                    Ok(view) => {
                        let gv = view.webview();
                        bind_view(id, &gv, &t.out);
                        bind_native_address(t, id, &gv);
                        configure_filter(&t.blocking, &t.out, &gv, move |v| v.load_uri(&url));
                        t.views.insert(id, view);
                    }
                    Err(e) => t.out.post(Event::Failed { id, error: e.to_string() }),
                }
            }
            Cmd::Close { id } => {
                if t.shown == Some(id) { t.password_epoch.set(t.password_epoch.get().wrapping_add(1)); }
                if t.floating.as_ref().is_some_and(|float| float.id == id) { dock(t); }
                t.views.remove(&id);
                t.parked_sizes.remove(&id);
            }
            Cmd::OpenArtifact { id, html } => {
                match t.container.build(super::artifact_builder(html).with_visible(true)) {
                    Ok(view) => {
                        bind_view(id, &view.webview(), &t.out);
                        t.views.insert(id, view);
                        t.out.post(Event::Committed { id });
                        t.out.post(Event::Loading { id, loading: false });
                    }
                    Err(e) => t.out.post(Event::Failed { id, error: e.to_string() }),
                }
            }
            Cmd::Load { id, url } => {
                if let Some(v) = gtk_view(t, id) {
                    configure_filter(&t.blocking, &t.out, &v, move |v| v.load_uri(&url));
                }
            }
            Cmd::Back { id } => {
                if let Some(v) = gtk_view(t, id) {
                    v.go_back();
                }
            }
            Cmd::Forward { id } => {
                if let Some(v) = gtk_view(t, id) {
                    v.go_forward();
                }
            }
            Cmd::Reload { id, hard } => {
                if let Some(v) = gtk_view(t, id) {
                    if hard { v.reload_bypass_cache(); } else { v.reload(); }
                }
            }
            Cmd::Stop { id } => {
                if let Some(v) = gtk_view(t, id) {
                    v.stop_loading();
                }
                t.out.post(Event::Loading { id, loading: false });
            }
            Cmd::Zoom { id, factor } => {
                if let Some(v) = t.views.get(&id) { let _ = v.zoom(factor); }
            }
            Cmd::Find { id, query, backwards } => {
                if let Some(v) = gtk_view(t, id) { actions::find(&v, &query, backwards); }
            }
            Cmd::Password { id, page, action } => {
                if crate::development_directory().is_some() {
                    return t.out.post(Event::Notice("System password storage is unavailable in Tot Development.".into()));
                }
                if t.native.is_some() || matches!(t.container, Container::Hosted(_)) {
                    return t.out.post(Event::Notice(
                        "Password autofill isn’t supported on native Wayland yet.".into(),
                    ));
                }
                let Some(view) = gtk_view(t, id).filter(|_| t.shown == Some(id) && t.floating.is_none()) else { return; };
                if t.password_busy.replace(true) {
                    return t.out.post(Event::Notice("Wait for the current password action to finish.".into()));
                }
                let epoch = t.password_epoch.clone();
                let selected = epoch.get();
                let busy = t.password_busy.clone();
                let out = t.out.clone();
                gtk::glib::MainContext::ref_thread_default().spawn_local(async move {
                    let message = super::passwords::operate(&view, action, page,
                        || selected == epoch.get() && !super::bot_input(id)).await;
                    busy.set(false);
                    out.post(Event::Notice(message.into()));
                });
            }
            Cmd::DevTools { id } => {
                if let Some(v) = gtk_view(t, id) { actions::inspector(&v); }
            }
            Cmd::Screenshot { id } => {
                if let Some(v) = gtk_view(t, id) { actions::screenshot(v, &t.out, None); }
            }
            Cmd::Annotate { id, mode } => {
                if let Some(v) = t.views.get(&id) { let _ = v.evaluate_script(&mode.script()); }
            }
            Cmd::AttachAnnotation { id, url, request } => {
                if let Some(v) = gtk_view(t, id) { actions::screenshot(v, &t.out, Some((request, url))); }
                else { t.out.post(Event::AnnotationImage { request, bytes: Err("This page is no longer open.".into()) }); }
            }
            Cmd::VideoPictureInPicture { id } => {
                if let Some(v) = t.views.get(&id) { video_pip(v, &t.out); }
            }
            Cmd::PrepareFloatVideo { id } => {
                if let Some(v) = t.views.get(&id) { prepare_float_video(v, id, &t.out); }
            }
            Cmd::ClearFloatVideo { id } => {
                if let Some(v) = t.views.get(&id) { clear_float_video(v); }
            }
            Cmd::ClearSiteData { id, host, kind } => {
                if let Some(v) = gtk_view(t, id) { actions::clear_site_data(&v, host, kind, &t.out); }
            }
            Cmd::Appearance { appearance: mode, .. } => appearance(mode),
            Cmd::AdBlocking { enabled, sites, reload } => {
                t.blocking.update(enabled, sites);
                for (id, view) in &t.views {
                    let reload = Some(*id) == reload;
                    configure_filter(&t.blocking, &t.out, &view.webview(), move |view| if reload { view.reload(); });
                }
            }
            Cmd::Float { id, active } => {
                if t.native.is_some() {
                    if active { t.out.post(Event::Notice("This page already has a native window.".into())); }
                    return;
                }
                if matches!(t.container, Container::Hosted(_)) {
                    if active { t.out.post(Event::Notice("Floating pages aren’t supported on native Wayland yet.".into())); }
                    return;
                }
                if active { float(t, id); }
                else if t.floating.as_ref().is_some_and(|float| float.id == id) { dock(t); }
            }
            Cmd::Show { id, rect, cuts, .. } => {
                let previous = t.shown;
                t.shown = id;
                if previous != id { t.password_epoch.set(t.password_epoch.get().wrapping_add(1)); }
                if let Container::Hosted(owner) = &t.container {
                    if let Some(view) = id.and_then(|id| gtk_view(t, id)) {
                        let scale = owner.canvas.scale_factor().max(1);
                        let clip = crate::gtk_host::WebClip::new(rect, cuts, scale);
                        owner.rect.set(Some(clip));
                        owner.update_input_shape();
                        owner.stack.set_visible_child(&view);
                        owner.stack.show();
                        if owner.drawable.get() {
                            if owner.slot.parent().is_none() { owner.overlay.add_overlay(&owner.slot); }
                            owner.slot.show();
                            owner.overlay.queue_resize();
                        }
                        owner.canvas.queue_draw();
                    } else {
                        if previous.is_some() { owner.canvas.grab_focus(); }
                        owner.rect.set(None);
                        owner.update_input_shape();
                        owner.slot.hide();
                        if owner.slot.parent().is_some() { owner.overlay.remove(&owner.slot); }
                        owner.canvas.queue_draw();
                    }
                    return;
                }
                if let (Some(native), Container::Native(stack)) = (&t.native, &t.container) {
                    if let Some((id, view)) = id.and_then(|id| t.views.get(&id).map(|view| (id, view))) {
                        let web = view.webview();
                        stack.set_visible_child(&web);
                        if native.active.replace(Some(id)) != Some(id) {
                            native.address.set_text(web.uri().as_deref().unwrap_or_default());
                            web.grab_focus();
                        }
                        if !native.window.is_visible() {
                            native.window.present();
                        }
                    } else {
                        native.active.set(None);
                        native.window.hide();
                    }
                    if previous != id
                        && let Some(previous) = previous
                        && let Some([width, height]) = t.parked_sizes.get(&previous).copied()
                        && let Some(view) = gtk_view(t, previous)
                    {
                        view.size_allocate(&gtk::Allocation::new(0, 0, width, height));
                    }
                    return;
                }
                // WebKitGTK views in X11 children don't reliably repaint after wry's
                // hide/show, so inactive ones stay mapped and move outside the window.
                if previous != id
                    && let Container::Embedded(parent) = t.container
                    && let Some(view) = previous.and_then(|id| gtk_view(t, id))
                {
                    focus_embedded(&view, Some(parent), 0);
                }
                for (tab, v) in &t.views {
                    if t.floating.as_ref().is_some_and(|float| float.id == *tab) ||
                        Some(*tab) != id && Some(*tab) != previous { continue; }
                    let [w, h] = t.parked_sizes.get(tab).copied().unwrap_or([PARKED[2], PARKED[3]]);
                    let place = if Some(*tab) == id { rect } else { [PARKED[0], PARKED[1], w, h] };
                    let _ = v.set_bounds(bounds(place));
                    if Some(*tab) == id {
                        clip_viewport(&v.webview(), rect, cuts);
                    }
                }
            }
            Cmd::ParkSize { id, size: [w, h] } => {
                t.parked_sizes.insert(id, [w, h]);
                if t.shown != Some(id) && !t.floating.as_ref().is_some_and(|window| window.id == id)
                    && let Some(view) = t.views.get(&id)
                {
                    if t.native.is_some() {
                        // An unmapped Wayland window does not negotiate a viewport with the
                        // compositor. Give its background page a layout without showing it.
                        view.webview().size_allocate(&gtk::Allocation::new(0, 0, w, h));
                    } else {
                        let _ = view.set_bounds(bounds([PARKED[0], PARKED[1], w, h]));
                    }
                }
            }
            Cmd::DeviceNavigate { id, url, guard } => {
                if let Some(view) = gtk_view(t, id) {
                    configure_filter(&t.blocking, &t.out, &view, move |v| {
                        if !guard.live() { return; }
                        if let Some(url) = url { v.load_uri(&url); } else { v.reload(); }
                    });
                }
            }
            Cmd::DeviceAction { id, request, action, url, guard } => {
                if !guard.live() { return t.out.post(Event::DeviceAction { request, result: None }); }
                let Some(view) = gtk_view(t, id) else { return t.out.post(Event::DeviceAction { request, result: None }); };
                let out = t.out.clone();
                // Use a separate JavaScript world so page scripts cannot replace DOM helpers
                // or access the action's reference map. Only the fixed result schema returns.
                #[allow(deprecated)]
                view.run_javascript_in_world(&action.script(&url, request), "TotWebActions", None::<&gtk::gio::Cancellable>, move |value| {
                    // The fixed script returns JSON as a string in both WebKit ports.
                    use javascriptcore::ValueExt;
                    let result = value.ok().and_then(|v| v.js_value())
                        .and_then(|value| super::safe_action::PageAction::result(&value.to_str()));
                    out.post(Event::DeviceAction { request, result });
                });
            }
            Cmd::Focus { id } => {
                if let Some(v) = t.views.get(&id) {
                    let _ = v.focus();
                    if t.shown == Some(id) {
                        focus_embedded(&v.webview(), None, 0);
                    }
                }
            }
            Cmd::FocusParent => {
                if let Container::Embedded(parent) = t.container
                    && let Some(view) = t.shown.and_then(|id| gtk_view(t, id))
                {
                    focus_embedded(&view, Some(parent), 0);
                } else if let Container::Hosted(owner) = &t.container {
                    owner.canvas.grab_focus();
                } else if let Some(native) = &t.native {
                    native.address.grab_focus();
                    native.address.select_region(0, -1);
                }
            }
            Cmd::Shutdown => t.views.clear(),
        }
    }

    #[test]
    #[ignore = "requires an isolated Linux display and TOT_RUNE_BROWSER_DATA"]
    fn native_linux_browser_acts_on_a_background_page_and_recovers() {
        use std::{io::{Read, Write}, net::TcpListener, time::{Duration, Instant}};

        assert!(std::env::var_os("TOT_RUNE_BROWSER_DATA").is_some());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/search?q=tot", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().map_while(Result::ok) {
                let mut request = [0; 4096];
                if stream.read(&mut request).is_ok_and(|n| request[..n].starts_with(b"GET /search?")) {
                    let page = r#"<!doctype html><title>Tot browser fixture</title><p id="result">Native WebKit fixture</p>
                        <form id="form"><input id="search" aria-label="Search" required>
                        <button name="which" value="default">Search</button></form>
                        <input id="editor" aria-label="Custom editor">
                        <input id="secret" type="password" aria-label="Private password">
                        <button id="protect" onclick="document.querySelector('#secret').focus()">Focus private field</button>
                        <button id="overlay" onclick="document.querySelector('dialog').showModal()">Open overlay</button>
                        <dialog><p>Blocking overlay</p></dialog>
                        <video controls style="width:120px;height:60px"></video>
                        <script>
                            let submits = 0;
                            form.onsubmit = event => {
                                event.preventDefault();
                                result.textContent = 'Submitted ' + search.value + ' via ' + event.submitter.value + ' (' + (++submits) + ')';
                            };
                            editor.onkeydown = event => {
                                if (event.key === 'Enter') result.textContent = 'Custom Enter: ' + event.isTrusted;
                            };
                        </script>"#;
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len());
                } else {
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                }
            }
        });
        let (send, events) = channel();
        let out = Outbox { send, wake: std::sync::Arc::new(|| {}) };
        let engine = Engine { gtk: gtk_thread(std::env::var_os("WAYLAND_DISPLAY").is_none()).unwrap(), out: out.clone() };
        engine.post(Msg::Attach(None, out));
        let id = next_tab_id();
        engine.send(Cmd::Open { id, url: url.clone() });
        engine.send(Cmd::ParkSize { id, size: [800, 600] });
        let mut committed = false;
        let mut titled = false;
        let deadline = Instant::now() + Duration::from_secs(12);
        while !committed || !titled {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("WebKitGTK did not load the fixture") {
                Event::Committed { id: event_id } if event_id == id => committed = true,
                Event::Title { id: event_id, title } if event_id == id && title == "Tot browser fixture" => titled = true,
                Event::Stopped(error) | Event::Failed { error, .. } => panic!("{error}"),
                _ => {}
            }
        }
        let is_visible = || {
            let (send, receive) = channel();
            gtk::glib::MainContext::default().invoke(move || {
                drain();
                GTK.with(|gtk| {
                    let gtk = gtk.borrow();
                    let native = gtk.as_ref().unwrap().current.as_ref().unwrap().native.as_ref().unwrap();
                    send.send(native.window.is_visible()).unwrap();
                });
            });
            receive.recv_timeout(Duration::from_secs(3)).unwrap()
        };
        assert!(!is_visible(), "preparing a page must not show the native window");
        let scope = uuid::Uuid::new_v4();
        let mut request = 0;
        let binding = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let mut act = |kind, input: serde_json::Value| {
            request += 1;
            engine.send(Cmd::DeviceAction {
                id, request,
                action: super::safe_action::PageAction::decode(kind, input.as_object().unwrap()).unwrap().in_scope(scope),
                url: url.clone(),
                guard: super::DeviceCommandGuard {
                    session: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
                    binding: binding.clone(),
                },
            });
            let deadline = Instant::now() + Duration::from_secs(4);
            loop {
                match events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap_or_else(|_| panic!("WebKit did not finish {kind}")) {
                    Event::DeviceAction { request: completed, result } if completed == request => return result,
                    _ => {}
                }
            }
        };
        use serde_json::json;
        let page = act("snapshot", json!({})).expect("missing background page observation");
        assert!(page["layoutViewport"]["widthCssPx"].as_u64().unwrap_or_default() > 0);
        assert!(page["visibleText"].as_str().unwrap().contains("Native WebKit fixture"));
        assert!(!page["accessibilityTree"].as_str().unwrap().contains("Private password"));
        assert!(page["media"]["h264Aac"].is_boolean());
        assert!(page["media"]["h264AacMse"].is_boolean());
        assert_eq!(page["media"]["videos"], json!([{"paused":true,"currentTime":0,"readyState":0,"error":null}]));
        let row = page["interactiveElements"].as_array().unwrap().iter()
            .find(|row| row["name"] == "Search" && row["role"] == "textbox").unwrap();
        let search = format!("aria-ref={}", row["ref"].as_str().unwrap());
        assert!(act("press", json!({"key":"Enter"})).is_none());
        assert!(act("type", json!({"locator":search,"text":"zebra","clear":true})).is_some());
        assert_eq!(act("press", json!({"key":"Enter"})).unwrap()["pressed"], true);
        let page = act("snapshot", json!({"confirm":["Submitted zebra via default (1)"]})).unwrap();
        assert_eq!(page["confirmations"][0]["visibleText"], "found");
        assert!(act("type", json!({"locator":search,"text":"stale"})).is_none());
        assert!(act("type", json!({"selector":"#editor","text":"draft"})).is_some());
        assert!(act("press", json!({"key":"Enter"})).is_some());
        assert_eq!(act("wait_for", json!({"text":"Custom Enter: false"})).unwrap()["matched"], true);
        binding.store(false, std::sync::atomic::Ordering::Release);
        assert!(act("type", json!({"selector":"#editor","text":"revoked"})).is_none());
        binding.store(true, std::sync::atomic::Ordering::Release);
        assert!(act("click", json!({"selector":"#protect"})).is_some());
        assert!(act("press", json!({"key":"Enter"})).is_none());
        assert!(act("click", json!({"selector":"#overlay"})).is_some());
        assert!(act("type", json!({"selector":"#search","text":"blocked"})).is_none());
        assert!(act("press", json!({"key":"Enter"})).is_none());
        assert!(!is_visible(), "page actions must not reveal the background tab");
        engine.send(Cmd::Show { id: Some(id), rect: [0, 0, 720, 480], cuts: [None; 4], viewport: None });
        assert!(is_visible(), "the committed page must be visible");
        engine.send(Cmd::Show { id: None, rect: [0; 4], cuts: [None; 4], viewport: None });
        assert!(!is_visible(), "closing must park the native window immediately");
        gtk::glib::idle_add_once(move || {
            GTK.with(|gtk| {
                let gtk = gtk.borrow();
                let view = &gtk.as_ref().unwrap().current.as_ref().unwrap().views[&id];
                view.webview().terminate_web_process();
            });
        });
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("a terminated WebKit process must report a page failure") {
                Event::Failed { id: event_id, .. } if event_id == id => break,
                Event::Stopped(error) => panic!("{error}"),
                _ => {}
            }
        }
        engine.send(Cmd::Reload { id, hard: false });
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("the same tab must commit again on reload") {
                Event::Committed { id: event_id } if event_id == id => break,
                Event::Stopped(error) | Event::Failed { error, .. } => panic!("{error}"),
                _ => {}
            }
        }
    }

    /// X can route keys to WebKit under the pointer even after focus returns to its parent.
    /// Select guest key events only while giving the page keyboard ownership.
    fn focus_embedded(view: &webkit2gtk::WebView, return_to: Option<XParent>, time: u32) {
        let Some(top) = view.toplevel() else { return };
        if matches!(top.widget_name().as_str(), "tot-floating-browser" | "tot-native-browser") { return; }
        let Some(window) = view.window() else { return };
        let Ok(x11) = window.display().downcast::<gdkx11::X11Display>() else { return };
        let Ok(window) = window.downcast::<gdkx11::X11Window>() else { return };
        let Ok(xlib) = x11_dl::xlib::Xlib::open() else { return };
        // SAFETY: GDK's own X connection, used on the GTK thread that owns it.
        unsafe {
            let raw = gdkx11::ffi::gdk_x11_display_get_xdisplay(x11.as_ptr().cast()).cast();
            let child = window.xid();
            let target = if let Some(parent) = return_to {
                let (mut current, mut revert) = (0, 0);
                (xlib.XGetInputFocus)(raw, &mut current, &mut revert);
                if current != child && current != parent.0 { return; }
                parent.0
            } else { child };
            let gdk_window = window.upcast_ref::<gtk::gdk::Window>();
            x11.error_trap_push();
            let events = gdk_window.events();
            let keys = gtk::gdk::EventMask::KEY_PRESS_MASK | gtk::gdk::EventMask::KEY_RELEASE_MASK;
            let next = if return_to.is_some() { events - keys } else { events | keys };
            if next != events { gdk_window.set_events(next); }
            // The compositor can unmap Rune while a GTK command is queued.
            (xlib.XSetInputFocus)(raw, target, x11_dl::xlib::RevertToParent, time.into());
            x11.error_trap_pop_ignored();
            (xlib.XFlush)(raw);
        }
    }
}

#[cfg(target_os = "macos")]
#[path = "browser_engine/mac_actions.rs"]
mod mac_actions;

#[cfg(target_os = "macos")]
#[path = "browser_engine/mac_navigation.rs"]
mod mac_navigation;

#[cfg(target_os = "macos")]
mod imp {
    use super::{Cmd, Event, Outbox, Shortcut, TabId, bounds, builder, clear_float_video, filter, mac_actions as actions, mac_filter, mac_navigation, mac_overlay, next_tab_id, prepare_float_video, video_pip};
    use std::{cell::RefCell, collections::HashMap, rc::{Rc, Weak}};
    use wry::{WebViewBuilderExtMacos, WebViewExtMacOS};
    use objc2_foundation::{NSURL, NSURLRequest};

    type SharedViews = RefCell<HashMap<TabId, wry::WebView>>;

    pub(super) struct Engine {
        parent: rune::WindowHandle,
        out: Outbox,
        views: Rc<SharedViews>,
        popups: Rc<SharedViews>,
        blocking: filter::Preferences<mac_filter::Rule>,
        floating: RefCell<Option<actions::Floating>>,
        overlay: RefCell<mac_overlay::Overlay>,
        parked_sizes: RefCell<HashMap<TabId, [i32; 2]>>,
        shown: std::cell::Cell<Option<TabId>>,
        action_world: std::cell::OnceCell<objc2::rc::Retained<objc2_web_kit::WKContentWorld>>,
        _input: InputMonitor,
    }

    struct InputMonitor(Option<objc2::rc::Retained<objc2::runtime::AnyObject>>);
    impl Drop for InputMonitor {
        fn drop(&mut self) {
            if let Some(monitor) = self.0.take() { unsafe { objc2_app_kit::NSEvent::removeMonitor(&monitor); } }
        }
    }
    impl InputMonitor {
        fn new(views: Weak<SharedViews>, out: Outbox) -> Self {
            use objc2_app_kit::{NSEvent, NSEventMask as Mask, NSEventModifierFlags as Mods, NSEventPhase, NSEventType, NSView};
            let callback = block2::RcBlock::new(move |event: std::ptr::NonNull<NSEvent>| {
                let input = unsafe { event.as_ref() };
                if input.r#type() == NSEventType::ScrollWheel && input.momentumPhase() != NSEventPhase::None {
                    return event.as_ptr();
                }
                let Some(mtm) = objc2::MainThreadMarker::new() else { return event.as_ptr(); };
                let (Some(window), Some(views)) = (input.window(mtm), views.upgrade()) else { return event.as_ptr(); };
                let Ok(views) = views.try_borrow() else { return event.as_ptr(); };
                let key = input.r#type() == NSEventType::KeyDown;
                let target = if key {
                    window.firstResponder().and_then(|r| r.downcast::<NSView>().ok())
                } else {
                    window.contentView().and_then(|content| content.hitTest(input.locationInWindow()))
                };
                let Some(target) = target else { return event.as_ptr(); };
                for (&id, view) in views.iter() {
                    let web = view.webview();
                    if !target.isDescendantOf(&web) || web.isHiddenOrHasHiddenAncestor() { continue; }
                    let mods = input.modifierFlags();
                    if key && mods.contains(Mods::Command) && !mods.intersects(Mods::Option | Mods::Control) {
                        let shift = mods.contains(Mods::Shift);
                        if let Some(shortcut) = input.charactersIgnoringModifiers().and_then(|chars| {
                            match (chars.to_string().to_ascii_lowercase().as_str(), shift) {
                                ("t", true) => Some(Shortcut::ReopenTab),
                                ("m", false) => Some(Shortcut::MiniChat),
                                ("k", false) => Some(Shortcut::ProjectPalette),
                                ("s", true) => Some(Shortcut::AttachScreenshot(Some(id))),
                                _ => None,
                            }
                        }) {
                            out.post(Event::Shortcut(shortcut));
                            return std::ptr::null_mut();
                        }
                    }
                    if super::bot_input(id) {
                        let app_shortcut = key && mods.contains(Mods::Command) &&
                            input.charactersIgnoringModifiers().is_some_and(|s| matches!(s.to_string().to_ascii_lowercase().as_str(), "w" | "t" | "l" | "q" | ","));
                        if app_shortcut || input.r#type() == NSEventType::ScrollWheel { return event.as_ptr(); }
                        return std::ptr::null_mut();
                    }
                    out.human_input(id);
                    break;
                }
                event.as_ptr()
            });
            Self(unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                Mask::KeyDown | Mask::LeftMouseDown | Mask::RightMouseDown | Mask::OtherMouseDown | Mask::ScrollWheel,
                &callback,
            ) })
        }
    }

    fn clip_viewport(view: &wry::WebView) {
        let web = view.webview();
        web.setWantsLayer(true);
        if let Some(layer) = web.layer() {
            use objc2_quartz_core::{CACornerMask as Corners, kCACornerCurveContinuous};
            let bottom = if layer.isGeometryFlipped() {
                Corners::LayerMinXMaxYCorner | Corners::LayerMaxXMaxYCorner
            } else {
                Corners::LayerMinXMinYCorner | Corners::LayerMaxXMinYCorner
            };
            layer.setMaskedCorners(bottom);
            layer.setCornerCurve(unsafe { kCACornerCurveContinuous });
            layer.setCornerRadius(f64::from(super::VIEWPORT_RADIUS));
            layer.setMasksToBounds(true);
        }
    }

    fn popup_handler(opener: TabId, parent: rune::WindowHandle, out: Outbox, popups: Weak<SharedViews>, blocking: filter::Preferences<mac_filter::Rule>) -> Box<dyn Fn(String, wry::NewWindowFeatures) -> wry::NewWindowResponse> {
        Box::new(move |url, features| {
            let Some(pending) = popups.upgrade() else { return wry::NewWindowResponse::Deny };
            let id = next_tab_id();
            let base = wry::WebViewBuilder::new().with_webview_configuration(features.opener.target_configuration);
            let popup = popup_handler(id, parent.clone(), out.clone(), popups.clone(), blocking.clone());
            let built = parent.with_raw_handle(|raw| builder(base, id, None, &out, popup).build_as_child(&raw));
            match built {
                Ok(Ok(view)) => {
                    clip_viewport(&view);
                    mac_navigation::observe(&view.webview(), id, &out);
                    let webview = view.webview().into_super();
                    super::mac_popup::observe_close(&webview, id, &out);
                    configure_filter(&blocking, &out, &webview, |_| {});
                    pending.borrow_mut().insert(id, view);
                    out.post(Event::OpenTab { id, opener, url, disposition: crate::browser_engine::Disposition::Active });
                    wry::NewWindowResponse::Create { webview }
                }
                Ok(Err(error)) => {
                    out.post(Event::Notice(format!("Couldn’t open popup tab. {error}")));
                    wry::NewWindowResponse::Deny
                }
                Err(error) => {
                    out.post(Event::Notice(format!("Couldn’t open popup tab. {error}")));
                    wry::NewWindowResponse::Deny
                }
            }
        })
    }
    fn configure_filter(blocking: &filter::Preferences<mac_filter::Rule>, out: &Outbox, view: &objc2_web_kit::WKWebView, done: impl FnOnce(&objc2_web_kit::WKWebView) + 'static) {
        let (view, out) = (objc2::rc::Weak::new(view), out.clone());
        blocking.resolve(mac_filter::load, Box::new(move |result| {
            let Some(view) = view.load() else { return };
            match result {
                Ok(rule) => mac_filter::bind(&view, rule),
                Err(error) => out.post(Event::Notice(format!("Ad and tracker blocking is unavailable. {error}"))),
            }
            done(&view);
        }));
    }
    impl Engine {
        pub(super) fn start(parent: &rune::WindowHandle, out: Outbox) -> Result<Self, String> {
            parent.with_raw_handle(|_| ())?;
            let views = Rc::new(RefCell::new(HashMap::new()));
            let monitor = InputMonitor::new(Rc::downgrade(&views), out.clone());
            Ok(Self {
                parent: parent.clone(), out, views, popups: Default::default(),
                blocking: Default::default(), floating: Default::default(), overlay: Default::default(),
                parked_sizes: Default::default(), shown: Default::default(), action_world: Default::default(), _input: monitor,
            })
        }
        fn dock(&self, views: &HashMap<TabId, wry::WebView>) {
            let Some(floating) = self.floating.borrow_mut().take() else { return };
            let id = floating.id;
            if let Some(view) = views.get(&id) { clear_float_video(view); }
            floating.dock(views.get(&id));
            self.out.post(Event::Floated { id, active: false });
        }
        fn load_page(&self, view: &wry::WebView, url: String) {
            configure_filter(&self.blocking, &self.out, &view.webview(), move |view| {
                if let Some(url) = NSURL::URLWithString(&objc2_foundation::NSString::from_str(&url)) {
                    unsafe { view.loadRequest(&NSURLRequest::requestWithURL(&url)); }
                }
            });
        }
        pub(super) fn history(&self, ids: impl IntoIterator<Item = TabId>) -> Vec<Event> {
            let views = self.views.borrow();
            let popups = self.popups.borrow();
            ids.into_iter().filter_map(|id| {
                let view = views.get(&id).or_else(|| popups.get(&id))?;
                let web = view.webview();
                // These main-thread queries do not mutate the WKWebView or its navigation.
                Some(unsafe { Event::History { id, back: web.canGoBack(), forward: web.canGoForward() } })
            }).collect()
        }
        pub(super) fn return_keyboard_to_composer(&self) {
            use objc2_app_kit::NSView;
            let floating = self.floating.borrow().as_ref().map(|window| window.id);
            let views = self.views.borrow();
            let Some(window) = views.iter().find_map(|(&id, view)| {
                (Some(id) != floating).then(|| view.webview().window()).flatten()
            }) else { return; };
            let Some(responder) = window.firstResponder().and_then(|r| r.downcast::<NSView>().ok())
                else { return; };
            if let Some((_, view)) = views.iter().find(|&(&id, view)| {
                Some(id) != floating && responder.isDescendantOf(&view.webview())
            }) {
                let _ = view.focus_parent();
            }
        }
        pub(super) fn send(&self, cmd: Cmd) {
            let mut views = self.views.borrow_mut();
            views.extend(self.popups.borrow_mut().drain());
            match cmd {
                Cmd::Open { id, url } => {
                    let popup = popup_handler(id, self.parent.clone(), self.out.clone(), Rc::downgrade(&self.popups), self.blocking.clone());
                    let built = self
                        .parent
                        .with_raw_handle(|raw| {
                            let base = wry::WebViewBuilder::new()
                                .with_incognito(crate::development_directory().is_some());
                            builder(base, id, None, &self.out, popup).build_as_child(&raw)
                        });
                    match built {
                        Ok(Ok(view)) => {
                            clip_viewport(&view);
                            mac_navigation::observe(&view.webview(), id, &self.out);
                            self.load_page(&view, url);
                            views.insert(id, view);
                        }
                        Ok(Err(e)) => self.out.post(super::Event::Failed { id, error: e.to_string() }),
                        Err(e) => self.out.post(super::Event::Failed { id, error: e }),
                    }
                }
                Cmd::Close { id } => {
                    if self.floating.borrow().as_ref().is_some_and(|window| window.id == id) { self.dock(&views); }
                    views.remove(&id);
                    self.parked_sizes.borrow_mut().remove(&id);
                }
                Cmd::OpenArtifact { id, html } => {
                    let built = self.parent.with_raw_handle(|raw| super::artifact_builder(html).build_as_child(&raw));
                    match built {
                        Ok(Ok(view)) => {
                            clip_viewport(&view);
                            views.insert(id, view);
                            self.out.post(Event::Committed { id });
                            self.out.post(Event::Loading { id, loading: false });
                        }
                        Ok(Err(e)) => self.out.post(Event::Failed { id, error: e.to_string() }),
                        Err(error) => self.out.post(Event::Failed { id, error }),
                    }
                }
                Cmd::Load { id, url } => {
                    if let Some(v) = views.get(&id) {
                        self.load_page(v, url);
                    }
                }
                Cmd::Back { id } => {
                    if let Some(v) = views.get(&id) {
                        // WKWebView's own history also traverses back to the start page.
                        unsafe { v.webview().goBack(); }
                    }
                }
                Cmd::Forward { id } => {
                    if let Some(v) = views.get(&id) { unsafe { v.webview().goForward(); } }
                }
                Cmd::Reload { id, hard } => {
                    if let Some(v) = views.get(&id) {
                        if hard { unsafe { v.webview().reloadFromOrigin(); } } else { let _ = v.reload(); }
                    }
                }
                Cmd::Stop { id } => {
                    if let Some(v) = views.get(&id) { unsafe { v.webview().stopLoading(); } }
                    self.out.post(Event::Loading { id, loading: false });
                }
                Cmd::Zoom { id, factor } => {
                    if let Some(v) = views.get(&id) { let _ = v.zoom(factor); }
                }
                Cmd::Find { id, query, backwards } => {
                    if let Some(v) = views.get(&id) { actions::find(v, &query, backwards); }
                }
                Cmd::DevTools { id } => {
                    if let Some(v) = views.get(&id) { actions::inspector(v); }
                }
                Cmd::Screenshot { id } => {
                    if let Some(v) = views.get(&id) { actions::screenshot(&v.webview(), &self.out, None); }
                }
                Cmd::Annotate { id, mode } => {
                    if let Some(v) = views.get(&id) { let _ = v.evaluate_script(&mode.script()); }
                }
                Cmd::AttachAnnotation { id, url, request } => {
                    if let Some(v) = views.get(&id) { actions::screenshot(&v.webview(), &self.out, Some((request, url))); }
                    else { self.out.post(Event::AnnotationImage { request, bytes: Err("This page is no longer open.".into()) }); }
                }
                Cmd::VideoPictureInPicture { id } => {
                    if let Some(v) = views.get(&id) { video_pip(v, &self.out); }
                }
                Cmd::PrepareFloatVideo { id } => {
                    if let Some(v) = views.get(&id) { prepare_float_video(v, id, &self.out); }
                }
                Cmd::ClearFloatVideo { id } => {
                    if let Some(v) = views.get(&id) { clear_float_video(v); }
                }
                Cmd::ClearSiteData { id, host, kind } => {
                    if let Some(v) = views.get(&id) { actions::clear_site_data(&v.webview(), host, kind, &self.out); }
                }
                Cmd::Appearance { id, appearance } => {
                    if let Some(v) = views.get(&id) { actions::set_appearance(&v.webview(), appearance); }
                }
                Cmd::AdBlocking { enabled, sites, reload } => {
                    self.blocking.update(enabled, sites);
                    for (id, view) in views.iter() {
                        let reload = Some(*id) == reload;
                        configure_filter(&self.blocking, &self.out, &view.webview(), move |view| {
                            if reload { unsafe { view.reload(); } }
                        });
                    }
                }
                Cmd::Float { id, active } => {
                    let already_floating = self.floating.borrow().as_ref().is_some_and(|window| window.id == id);
                    if !active {
                        if already_floating { self.dock(&views); }
                    } else if !already_floating {
                        self.dock(&views);
                        if let Some(view) = views.get(&id) {
                            self.overlay.borrow_mut().update(view, [0; 4], [None; 4]);
                            match actions::Floating::start(id, view, self.out.clone()) {
                                Ok(window) => {
                                    *self.floating.borrow_mut() = Some(window);
                                    self.out.post(Event::Floated { id, active: true });
                                }
                                Err(error) => {
                                    clear_float_video(view);
                                    self.out.post(Event::Notice(error));
                                },
                            }
                        }
                    }
                }
                Cmd::Show { id, rect, cuts, .. } => {
                    use objc2_quartz_core::CATransaction;
                    let previous = self.shown.replace(id);
                    let floating = self.floating.borrow().as_ref().map(|window| window.id);
                    let mut overlay = self.overlay.borrow_mut();
                    CATransaction::begin();
                    CATransaction::setDisableActions(true);
                    if let Some(previous) = previous.filter(|tab| Some(*tab) != id && Some(*tab) != floating)
                        && let Some(view) = views.get(&previous)
                    {
                        let _ = view.set_visible(false);
                        let [w, h] = self.parked_sizes.borrow().get(&previous).copied().unwrap_or([super::PARKED[2], super::PARKED[3]]);
                        let _ = view.set_bounds(bounds([super::PARKED[0], super::PARKED[1], w, h]));
                    }
                    if let Some(id) = id.filter(|tab| Some(*tab) != floating)
                        && let Some(view) = views.get(&id)
                    {
                        let _ = view.set_bounds(bounds(rect));
                        overlay.update(view, rect, cuts);
                        if previous != Some(id) || view.webview().isHidden() {
                            let _ = view.set_visible(true);
                        }
                    } else {
                        overlay.clear();
                    }
                    CATransaction::commit();
                }
                Cmd::ParkSize { id, size: [w, h] } => {
                    self.parked_sizes.borrow_mut().insert(id, [w, h]);
                    if self.shown.get() != Some(id) && !self.floating.borrow().as_ref().is_some_and(|window| window.id == id)
                        && let Some(view) = views.get(&id) {
                        let _ = view.set_bounds(bounds([super::PARKED[0], super::PARKED[1], w, h]));
                    }
                }
                Cmd::DeviceNavigate { id, url, guard } => {
                    if let Some(view) = views.get(&id) {
                        configure_filter(&self.blocking, &self.out, &view.webview(), move |v| {
                            if !guard.live() { return; }
                            if let Some(url) = url {
                                if let Some(url) = NSURL::URLWithString(&objc2_foundation::NSString::from_str(&url)) {
                                    unsafe { v.loadRequest(&NSURLRequest::requestWithURL(&url)); }
                                }
                            } else { unsafe { v.reload(); } }
                        });
                    }
                }
                Cmd::DeviceAction { id, request, action, url, guard } => {
                    if !guard.live() { return self.out.post(Event::DeviceAction { request, result: None }); }
                    use objc2::runtime::AnyObject;
                    use objc2_foundation::{NSError, NSString};
                    use objc2_web_kit::WKContentWorld;
                    let (Some(view), Some(mtm)) = (views.get(&id), objc2::MainThreadMarker::new()) else {
                        return self.out.post(Event::DeviceAction { request, result: None });
                    };
                    let out = self.out.clone();
                    let callback = block2::RcBlock::new(move |value: *mut AnyObject, _: *mut NSError| {
                        let result = unsafe { value.as_ref() }.and_then(|v| v.downcast_ref::<NSString>())
                            .and_then(|v| super::safe_action::PageAction::result(&v.to_string()));
                        out.post(Event::DeviceAction { request, result });
                    });
                    unsafe {
                        let world = self.action_world.get_or_init(|| WKContentWorld::worldWithName(&NSString::from_str("TotWebActions"), mtm));
                        view.webview().evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                            &NSString::from_str(&action.script(&url, request)), None, world, Some(&callback),
                        );
                    }
                }
                Cmd::Focus { id } => {
                    if let Some(v) = views.get(&id) {
                        let _ = v.focus();
                    }
                }
                Cmd::FocusParent => {
                    if let Some(v) = views.values().next() {
                        let _ = v.focus_parent();
                    }
                }
                Cmd::Shutdown => {
                    self.dock(&views);
                    self.overlay.borrow_mut().clear();
                    views.clear();
                }
            }
        }
    }
    impl Drop for Engine {
        fn drop(&mut self) { self.dock(&self.views.borrow()); }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod imp {
    use super::{Cmd, Outbox};
    pub(super) struct Engine;
    impl Engine {
        pub(super) fn start(_: &rune::WindowHandle, _: Outbox) -> Result<Self, String> {
            Err("The embedded browser isn’t available on this platform.".into())
        }
        pub(super) fn send(&self, _: Cmd) {}
    }
}

#[cfg(target_os = "linux")]
pub(crate) use imp::{gtk_begin, gtk_drawable, gtk_end, gtk_input_shape};
