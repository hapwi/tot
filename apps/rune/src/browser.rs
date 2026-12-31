//! The Work area browser: tabs, history, address entry and shortcuts inside the Rune window
//! (see `browser_engine`).

use crate::appearance::ThemeColors;
use crate::browser_engine::{AnnotationMode, Cmd, Disposition, Engine, Event, Shortcut, TabId, ViewportCuts, allowed, next_tab_id};
#[cfg(target_os = "macos")]
use crate::browser_engine::PageAppearance;
use crate::icons;
use rune::{Cursor, El, Icon, Key, KeyEvent, ScrollSpec, TextEdit, TextStyle, Tx, col, el, icon, row, text, text_input};
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::time::Instant;

mod address;
mod controls;
mod inline_visual;
mod device;
mod device_channel;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
mod extension_runtime;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
mod extensions;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
mod prompts;
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
mod context;
mod library;
#[cfg(all(test, feature = "chromium", any(target_os = "macos", target_os = "linux")))]
mod integration;
use controls::{Panel, Viewport};
use library::{Library, Page};

const NO_DISPLAY: &str = "Open Tot from your Linux desktop to use the native browser.";
pub(crate) const HOME: &str = "about:blank";
const TAKE_CONTROL_NOTICE: &str = "Tot is using this tab. Choose Take control to interact.";
const ADDRESS_PROTOCOL_NOTICE: &str = "Tot didn’t open this address. Enter an HTTP or HTTPS address.";
const ADDRESS_KEY: &str = "browser-address";
const START_KEY: &str = "browser-start-search";
const FIELD: TextStyle = TextStyle::new(13., 400.).lh(18.);
const START_FIELD: TextStyle = TextStyle::new(14., 400.).lh(20.);
const NOTE: TextStyle = TextStyle::new(13., 400.).lh(19.);
const HEADING: TextStyle = TextStyle::new(12., 500.).lh(16.);
const ROW: TextStyle = TextStyle::new(13., 500.).lh(18.);
const META: TextStyle = TextStyle::new(11.5, 400.).lh(16.);

const RELOAD: Icon = crate::hugeicons::REFRESH;
const BACK: Icon = crate::hugeicons::ARROW_LEFT;
const FORWARD: Icon = crate::hugeicons::ARROW_RIGHT;
const STOP: Icon = crate::hugeicons::SQUARE;
const GO: Icon = crate::hugeicons::ARROW_UP_RIGHT;
pub(crate) const GLOBE: Icon = crate::hugeicons::GLOBE;
pub(crate) const AGENT_POINTER: Icon = Icon {
    name: "browser-agent-pointer",
    view: 24.,
    body: r##"<path d="M4 3l15 10-7 .9-3.5 6.1L4 3Z" fill="currentColor" stroke="#102847" stroke-width="1.4" stroke-linejoin="round"/>"##,
};

pub(crate) fn agent_blue(c: &ThemeColors) -> rune::Color {
    rune::color::hex(if c.dark { "#72B5FF" } else { "#216DCF" }).unwrap()
}


/// Whether this process can embed the browser in its window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Capability {
    Embedded,
    NativeWindow,
    Unsupported(String),
}

thread_local! {
    static WINDOW: RefCell<(u64, Option<rune::WindowHandle>)> = const { RefCell::new((0, None)) };
}

/// `App::on_window`: remembers the native window web views attach to.
pub fn attach_window(window: &rune::WindowHandle) {
    WINDOW.with(|w| {
        let mut w = w.borrow_mut();
        *w = (w.0 + 1, Some(window.clone()));
    });
}
/// `App::on_window_released`: web views must leave before the window does.
pub fn detach_window(_: &rune::WindowHandle) {
    WINDOW.with(|w| {
        let mut w = w.borrow_mut();
        *w = (w.0 + 1, None);
    });
    DETACHED.with(|d| d.set(true));
}
thread_local! {
    static DETACHED: Cell<bool> = const { Cell::new(false) };
    /// Set when the last page closes, so the Work area drops its browser slot (see `take_emptied`).
    static EMPTIED: Cell<bool> = const { Cell::new(false) };
}

/// Whether the browser's last page closed since the last call. The Work area reads this from its
/// `poll` to remove the browser from its tab strip, whichever path closed the page (⌘W, tab ×).
pub(crate) fn take_emptied() -> bool {
    EMPTIED.with(|e| e.replace(false))
}

/// Embedding support given how this process was started.
pub fn capability() -> Capability {
    #[cfg(linux_webkit)]
    if crate::gtk_host::selected() {
        return Capability::Embedded;
    }

    if cfg!(target_os = "macos") {
        return Capability::Embedded;
    }
    if cfg!(target_os = "linux") {
        if !cfg!(linux_webkit) && !crate::browser_engine::chromium_requested() {
            return Capability::Unsupported("This build has no embedded browser.".into());
        }
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
        let x11 = std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty());
        return if (wayland || x11) && crate::browser_engine::chromium_requested() {
            Capability::Embedded
        } else if wayland {
            Capability::NativeWindow
        } else if x11 {
            Capability::Embedded
        } else {
            Capability::Unsupported(NO_DISPLAY.into())
        };
    }
    Capability::Unsupported("The embedded browser runs on macOS and Linux.".into())
}

/// Linux: call first in `main`, while the process is single-threaded and before the Rune event
/// loop starts. When both displays exist it makes the Rune window an X11 one (XWayland) so
/// WebKitGTK can embed in it, and turns off WebKit's DMA-BUF renderer, which can't allocate GBM
/// buffers for a child of an XWayland window (pages render black).
pub fn prepare_process() -> Capability {
    #[cfg(linux_webkit)]
    if !crate::browser_engine::chromium_requested() && std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty()) {
        // SAFETY: documented to run first in `main`, while the process is single-threaded.
        unsafe {
            if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                std::env::remove_var("WAYLAND_DISPLAY");
            }
            if !crate::browser_engine::chromium_requested()
                && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
            {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }
    let browser = capability();
    #[cfg(target_os = "linux")]
    if needs_nvidia_implicit_sync(
        &browser,
        std::path::Path::new("/sys/module/nvidia_drm").is_dir(),
        std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_some(),
    ) {
        // GTK3 can commit a shared-memory buffer after NVIDIA EGL enables explicit sync
        // on the same Wayland surface. The compositor disconnects Tot (WebKit bug 324551).
        // SAFETY: prepare_process runs on the main thread before other threads start.
        unsafe { std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1") };
    }
    browser
}

#[cfg(target_os = "linux")]
fn needs_nvidia_implicit_sync(browser: &Capability, nvidia_drm: bool, has_override: bool) -> bool {
    matches!(browser, Capability::NativeWindow) && nvidia_drm && !has_override
}

pub(crate) struct Tab {
    pub id: TabId,
    pub url: String,
    pub title: String,
    pub favicon: Option<rune::Pixels>,
    pub loading: bool,
    committed: bool,
    pub back: bool,
    pub forward: bool,
    floating: bool,
    zoom: usize,
    viewport: Viewport,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    cursor: Cursor,
    artifact: Option<(String, String)>,
    opener: Option<TabId>,
    private_sign_in: bool,
    extension_page: bool,
    // In-memory only. Never reconstruct a destination from an OAuth query or callback.
    last_site_origin: Option<String>,
    local_id: uuid::Uuid,
    binding: Option<device::Binding>,
    human_at: Option<std::time::Instant>,
    // A binding grants control, not ownership. Only a fresh device-created
    // page is disposable, and actual user interaction revokes that permission.
    agent_disposable: bool,
    #[cfg(target_os = "macos")]
    appearance: PageAppearance,
    error: Option<String>,
}

impl Tab {
    /// Whether this page shows Tot's start page instead of a website.
    pub(crate) fn blank(&self) -> bool {
        self.artifact.is_none() && (self.url == HOME || self.url.is_empty())
    }
    fn shareable(&self) -> bool { self.artifact.is_none() && !self.private_sign_in }
    fn personal_history(&self) -> bool {
        self.shareable() && !self.agent_disposable && !self.bot_controlled()
    }
    pub(crate) fn bot_controlled(&self) -> bool { crate::browser_engine::bot_input(self.id) }
    /// The strip label: the page's own title, else its host, else "New tab".
    pub(crate) fn label(&self) -> String {
        let title = self.title.trim();
        if !title.is_empty() {
            return title.to_owned();
        }
        if self.blank() {
            return "New tab".into();
        }
        let host = host_of(&self.url);
        if host.is_empty() { self.url.clone() } else { host.to_owned() }
    }
}

/// `https://www.example.com/a` → `example.com`.
pub(crate) fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.strip_prefix("www.").unwrap_or(host)
}

/// A detected dev server the start page offers as a live page.
pub struct LivePage {
    pub project: Option<String>,
    pub image: Option<rune::Image>,
    pub title: String,
    pub url: String,
}

pub(crate) struct PendingAnnotation {
    request: u64,
    tab: TabId,
    pub(crate) target: crate::Page,
    pub(crate) context: String,
    from_panel: bool,
}

type Presentation = (TabId, [i32; 4], ViewportCuts);

pub struct Browser {
    pub(crate) tabs: Vec<Tab>,
    closed_pages: std::collections::VecDeque<(std::time::Instant, String)>,
    pub(crate) office_tab: Option<TabId>,
    pub(crate) active: usize,
    pub address: TextEdit,
    start_address: TextEdit,
    address_edit: Option<address::Edit>,
    select_address_on_click: bool,
    address_widths: [f32; 2],
    pub error: Option<String>,
    engine: Option<Engine>,
    inline: Option<inline_visual::Active>,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    extension_runtime: extension_runtime::Client,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    extension_ui: extensions::Ui,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    site_prompt: prompts::Ui,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    context_menu: Option<crate::browser_engine::chromium::menus::Menu>,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    copied_image: Option<rune::ClipboardImage>,
    float_window: Option<(TabId, rune::WindowHandle)>,
    copied: Option<String>,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    chromium_pointer: Option<(TabId, [f32; 2], Instant)>,
    generation: u64,
    rect: Option<[f32; 4]>,
    /// Where each frame draws the viewport, through the Work area's slide and resize springs.
    /// The native page follows it, so it moves with Rune's chrome instead of jumping ahead.
    drawn: rune::Live<[f32; 4]>,
    panel_rect: Option<[f32; 4]>,
    scale: f32,
    shown: std::cell::Cell<Option<Presentation>>,
    shown_size: Cell<Option<(f32, f32)>>,
    route_visible: bool,
    opened: HashSet<TabId>,
    pending_shortcuts: std::collections::VecDeque<Shortcut>,
    pending_page_input: Option<Instant>,
    composer_focused_at: Option<Instant>,
    pending_cycle: Option<bool>,
    pending_workspace_shortcut: Option<KeyEvent>,
    library: Library,
    panel: Option<Panel>,
    menu_rect: Option<[f32; 4]>,
    annotation_mode: AnnotationMode,
    annotation_target: Option<crate::Page>,
    annotation_comment: TextEdit,
    annotation_pending: Option<PendingAnnotation>,
    annotation_image: Option<(PendingAnnotation, Vec<u8>)>,
    favorite_name: TextEdit,
    find_text: TextEdit,
    find_query: String,
    find_matches: Option<(u32, u32)>,
    viewport_drag: Option<(TabId, Viewport, f32)>,
    viewport_width: TextEdit,
    viewport_height: TextEdit,
    engine_progress: Option<String>,
    notice: Option<String>,
    /// The page a "Take control" notice is about; the notice goes once that no longer applies.
    control_notice: Option<TabId>,
    /// Window-point rect of Rune UI floating over the page (Mini Chat).
    occluder: Cell<Option<[f32; 4]>>,
    /// Window-point rect of a floating composer popover (model picker or saved prompts).
    popover_rect: Cell<Option<[f32; 4]>>,
    chrome_popup: Option<[f32; 4]>,
    device: device::Device,
}

impl Default for Browser {
    fn default() -> Self {
        Self::new()
    }
}

/// The largest rectangle of `view` that `cover` leaves visible, cutting along one of its edges.
/// Native pages can't sit under Rune UI, so they make room for it instead.
pub(crate) fn uncovered(view: [f32; 4], cover: Option<[f32; 4]>) -> [f32; 4] {
    let Some([cx, cy, cw, ch]) = cover else { return view };
    let [vx, vy, vw, vh] = view;
    let (cr, cb, vr, vb) = (cx + cw, cy + ch, vx + vw, vy + vh);
    if cx >= vr || cr <= vx || cy >= vb || cb <= vy {
        return view;
    }
    [
        [vx, vy, cx - vx, vh],
        [cr, vy, vr - cr, vh],
        [vx, vy, vw, cy - vy],
        [vx, cb, vw, vb - cb],
    ]
    .into_iter()
    .filter(|r| r[2] > 0. && r[3] > 0.)
    .max_by(|a, b| (a[2] * a[3]).total_cmp(&(b[2] * b[3])))
    .unwrap_or([vx, vy, 0., 0.])
}

/// Convert the overlap to coordinates relative to the native child, at matching physical edges.
fn cutout(view: [f32; 4], cover: Option<[f32; 4]>, scale: f32) -> Option<[i32; 4]> {
    let [cx, cy, cw, ch] = cover?;
    let [vx, vy, vw, vh] = view;
    let snap = |value: f32| (value * scale).round() as i32;
    let x = snap(cx.max(vx)) - snap(vx);
    let y = snap(cy.max(vy)) - snap(vy);
    let w = snap((cx + cw).min(vx + vw)) - snap(vx) - x;
    let h = snap((cy + ch).min(vy + vh)) - snap(vy) - y;
    (w > 0 && h > 0).then_some([x, y, w, h])
}

/// Address-bar text to a URL: keeps http(s), adds https to host-like text, searches the rest.
pub(crate) fn resolve(input: &str) -> String {
    let t = input.trim();
    if t.is_empty() {
        return HOME.into();
    }
    if allowed(t) {
        return if t.eq_ignore_ascii_case(HOME) { HOME.into() } else { t.into() };
    }
    let authority = t.split(['/', '?', '#']).next().unwrap_or_default();
    if !t.contains(char::is_whitespace) && !t.contains("://") && !authority.contains('@')
        && (authority.contains(['.', ':']) || authority.eq_ignore_ascii_case("localhost"))
        && let Ok(url) = reqwest::Url::parse(&format!("https://{t}"))
        && let Some(host) = url.host_str()
    {
        let host = host.trim_end_matches('.');
        let local = host == "localhost" || host.ends_with(".localhost") || host == "[::1]"
            || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback());
        return format!("{}://{t}", if local { "http" } else { "https" });
    }
    let q: String = t
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("https://www.google.com/search?q={q}")
}

impl Browser {
    pub fn new() -> Self {
        Self {
            tabs: vec![],
            office_tab: None,
            closed_pages: Default::default(),
            active: 0,
            address: TextEdit::new(""),
            start_address: TextEdit::new(""),
            address_edit: None,
            select_address_on_click: false,
            address_widths: [0.; 2],
            error: None,
            engine: None,
            inline: None,
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            extension_runtime: Default::default(),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            extension_ui: Default::default(),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            site_prompt: Default::default(),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            context_menu: None,
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            copied_image: None,
            float_window: None,
            copied: None,
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            chromium_pointer: None,
            generation: 0,
            rect: None,
            drawn: rune::Live::new([0.; 4]),
            panel_rect: None,
            scale: 1.,
            shown: Default::default(),
            shown_size: Default::default(),
            route_visible: false,
            opened: HashSet::new(),
            pending_shortcuts: Default::default(),
            pending_page_input: None,
            composer_focused_at: None,
            pending_cycle: None,
            pending_workspace_shortcut: None,
            library: Library::load(),
            panel: None,
            menu_rect: None,
            annotation_mode: AnnotationMode::Element,
            annotation_target: None,
            annotation_comment: TextEdit::new(""),
            annotation_pending: None,
            annotation_image: None,
            favorite_name: TextEdit::new(""),
            find_text: TextEdit::new(""),
            find_query: String::new(),
            find_matches: None,
            viewport_drag: None,
            viewport_width: TextEdit::new(""),
            viewport_height: TextEdit::new(""),
            engine_progress: None,
            notice: None,
            control_notice: None,
            occluder: Cell::new(None),
            popover_rect: Cell::new(None),
            chrome_popup: None,
            device: device::Device::default(),
        }
    }
    fn tab(&self) -> Option<&Tab> {
        self.tabs.get(self.active)
    }
    fn send(&self, cmd: Cmd) {
        if let Some(e) = &self.engine {
            e.send(cmd);
        }
    }
    fn sync_address(&mut self) {
        self.address_edit = None;
        if self.notice.as_deref() == Some(ADDRESS_PROTOCOL_NOTICE) {
            self.notice = None;
        }
        let url = self.tab().map(|t| t.url.clone()).unwrap_or_default();
        let value = if url.eq_ignore_ascii_case(HOME) { "" } else { &url };
        // Avoid recreating an editor (and its focus/caret) for duplicate URI notifications.
        if self.address.text != value {
            self.address = TextEdit::new(value);
        }
        if !self.start_address.text.is_empty() {
            self.start_address = TextEdit::new("");
        }
    }

    pub fn new_tab(&mut self, url: &str) {
        self.insert_tab(next_tab_id(), resolve(url));
    }
    fn insert_tab(&mut self, id: TabId, url: String) {
        self.park();
        self.dismiss_panel();
        self.add_tab(id, url);
        self.active = self.tabs.len() - 1;
        self.sync_address();
    }
    fn add_tab(&mut self, id: TabId, url: String) {
        EMPTIED.with(|e| e.set(false));
        self.tabs.push(Tab {
            id, url, title: String::new(), favicon: None, loading: true, committed: false, back: false, forward: false,
            zoom: controls::DEFAULT_ZOOM, viewport: Viewport::Fit, error: None, floating: false,
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            cursor: Cursor::Default,
            artifact: None, opener: None, private_sign_in: false, extension_page: false, last_site_origin: None, local_id: uuid::Uuid::new_v4(), binding: None, human_at: None, agent_disposable: false,
            #[cfg(target_os = "macos")]
            appearance: PageAppearance::System,
        });
    }
    pub fn open_project_artifact(&mut self, title: String, html: String) {
        self.insert_tab(next_tab_id(), HOME.into());
        let tab = &mut self.tabs[self.active];
        tab.title = title.clone();
        tab.artifact = Some((title, html));
    }
    pub fn close_tab(&mut self, index: usize) {
        if index >= self.tabs.len() {
            return;
        }
        let was_active = index == self.active;
        if was_active {
            self.park();
            self.dismiss_panel();
        }
        let tab = self.tabs.remove(index);
        // Never retain a handoff, pop-up, automation binding or callback URL.
        // Reopening creates a fresh page with no opener, grants or stored content.
        if tab.shareable() && !tab.blank() && !tab.extension_page && tab.opener.is_none()
            && tab.binding.is_none() && !tab.agent_disposable && !tab.bot_controlled()
            && self.office_tab != Some(tab.id) && library::revisitable(&tab.url)
        {
            self.closed_pages.retain(|(_, page)| page != &tab.url);
            self.closed_pages.push_front((std::time::Instant::now(), tab.url.clone()));
            self.closed_pages.truncate(20);
        }
        self.device.tab_closed(&tab);
        self.opened.remove(&tab.id);
        self.send(Cmd::Close { id: tab.id });
        let opener = tab.opener.filter(|_| was_active)
            .and_then(|id| self.tabs.iter().position(|tab| tab.id == id));
        if let Some(opener) = opener {
            self.active = opener;
        } else if self.active > index || self.active >= self.tabs.len() {
            self.active = self.active.saturating_sub(1);
        }
        if self.tabs.is_empty() {
            EMPTIED.with(|e| e.set(true));
        }
        if was_active { self.sync_address(); }
    }
    pub(crate) fn has_closed_page(&self) -> bool {
        self.closed_pages.iter().any(|(_, url)| !self.tabs.iter().any(|tab| &tab.url == url))
    }

    pub(crate) fn reopen_after(&mut self, tool: Option<std::time::Instant>) -> bool {
        while self.closed_pages.front().is_some_and(|(at, _)| tool.is_none_or(|time| *at > time)) {
            let (_, url) = self.closed_pages.pop_front().unwrap();
            if self.tabs.iter().any(|tab| tab.url == url) { continue; }
            self.new_tab(&url);
            return true;
        }
        false
    }

    /// The pages in strip order and the active one.
    pub(crate) fn pages(&self) -> (&[Tab], usize) {
        (&self.tabs, self.active)
    }
    /// The start page, with its Live pages, is what the browser shows.
    pub(crate) fn start_page_shown(&self) -> bool {
        self.tab().is_none_or(Tab::blank)
    }
    pub(crate) fn active_blank(&self) -> bool {
        self.tab().is_some_and(Tab::blank)
    }
    pub(crate) fn focus_start(&self, tx: &mut Tx) {
        self.send(Cmd::FocusParent);
        tx.focus_when_shown(START_KEY, true);
    }
    /// Called for a user choosing a tab, never for an agent opening or closing one.
    pub(crate) fn focus_selected_page(&self, tx: &mut Tx) {
        let Some(tab) = self.tab().filter(|t| !t.bot_controlled() && !t.floating) else { return; };
        if tab.blank() {
            self.focus_start(tx);
        } else if crate::browser_engine::chromium_requested() {
            tx.focus_when_shown("browser-viewport", false);
        }
    }
    pub(crate) fn set_annotation_target(&mut self, target: Option<crate::Page>) {
        self.annotation_target = target;
    }
    pub(crate) fn take_annotation_image(&mut self) -> Option<(PendingAnnotation, Vec<u8>)> {
        self.annotation_image.take()
    }

    // Wait for the draft to accept the PNG before removing the page overlay.
    // A later annotation session or a newly edited comment must survive.
    pub(crate) fn finish_annotation(&mut self, capture: &PendingAnnotation) -> bool {
        if !capture.from_panel || self.panel != Some(Panel::Annotate)
            || self.tab().map(|t| t.id) != Some(capture.tab)
            || self.annotation_comment.text.trim() != capture.context {
            return false;
        }
        self.dismiss_panel();
        self.annotation_comment = TextEdit::new("");
        true
    }

    #[cfg(test)]
    pub(crate) fn fixture_annotation(&mut self, bytes: Vec<u8>) {
        self.new_tab("https://example.com");
        self.panel = Some(Panel::Annotate);
        self.annotation_comment = TextEdit::new("Check the heading");
        self.set_annotation_target(Some(crate::Page::Main));
        self.attach_annotation();
        let request = self.annotation_pending.as_ref().unwrap().request;
        self.apply(Event::AnnotationImage { request, bytes: Ok(bytes) });
    }

    pub fn select(&mut self, index: usize) {
        if index < self.tabs.len() && index != self.active {
            self.park();
            self.dismiss_panel();
            self.active = index;
            self.sync_address();
            self.settle_control_notice();
        }
    }
    pub fn navigate(&mut self, input: &str) {
        self.open_address(input, false);
    }
    fn open_address(&mut self, input: &str, new_tab: bool) -> bool {
        if let Some(tab) = self.tab()
            && (tab.artifact.is_some() || (new_tab && tab.private_sign_in) || !self.can_navigate()) { return false; }
        let input = input.trim();
        let unsupported = reqwest::Url::parse(input).is_ok_and(|url| match url.scheme() {
            "http" | "https" => !allowed(input) || !url.username().is_empty() || url.password().is_some(),
            "about" => !allowed(input),
            "blob" | "data" | "file" | "ftp" | "javascript" | "mailto" | "tel" => true,
            scheme => input.get(scheme.len()..).is_some_and(|suffix| suffix.starts_with("://")),
        });
        // A pasted user:password@host without a scheme must not become a search.
        let credentials = input.split(['/', '?', '#']).next().and_then(|s| s.rsplit_once('@'))
            .is_some_and(|(user, _)| user.contains(':') && !user.contains(char::is_whitespace));
        if unsupported || credentials {
            self.notice = Some(ADDRESS_PROTOCOL_NOTICE.into());
            return false;
        }
        let url = resolve(input);
        if self.tabs.is_empty() || new_tab {
            self.insert_tab(next_tab_id(), url);
            return true;
        }
        if self.active_blank() { self.park(); }
        let tab = &mut self.tabs[self.active];
        tab.last_site_origin = None;
        tab.url = url.clone();
        tab.title.clear();
        tab.loading = true;
        tab.error = None;
        let id = tab.id;
        self.send(Cmd::Load { id, url });
        self.sync_address();
        true
    }
    fn on_active(&self, cmd: impl FnOnce(TabId) -> Cmd) {
        if let Some(t) = self.tab() {
            self.send(cmd(t.id));
        }
    }
    pub fn back(&mut self) {
        if !self.can_navigate() { return; }
        self.on_active(|id| Cmd::Back { id });
    }
    pub fn forward(&mut self) {
        if !self.can_navigate() { return; }
        self.on_active(|id| Cmd::Forward { id });
    }
    pub fn reload(&mut self) {
        if !self.can_navigate() { return; }
        self.on_active(|id| Cmd::Reload { id, hard: false });
    }
    fn stop(&mut self) {
        if !self.can_navigate() { return; }
        self.on_active(|id| Cmd::Stop { id });
    }
    fn can_navigate(&mut self) -> bool {
        if let Some(tab) = self.tab().filter(|tab| tab.bot_controlled()) {
            self.control_notice = Some(tab.id);
            self.notice = Some(TAKE_CONTROL_NOTICE.into());
            return false;
        }
        self.user_input(self.active)
    }
    /// Drops the "Take control" notice once its page is no longer shown or Tot no longer
    /// controls it. Other notices stay. True when the notice went away.
    pub(crate) fn settle_control_notice(&mut self) -> bool {
        let Some(id) = self.control_notice else { return false };
        if self.notice.as_deref() != Some(TAKE_CONTROL_NOTICE) {
            self.control_notice = None;
            return false;
        }
        if self.tab().is_some_and(|tab| tab.id == id && tab.bot_controlled()) {
            return false;
        }
        self.control_notice = None;
        self.notice = None;
        true
    }
    /// Rune UI over the page in window points, or `None` when nothing floats over it.
    pub fn occlude(&self, rect: Option<[f32; 4]>) {
        self.occluder.set(rect.filter(|[_, _, w, h]| *w >= 1. && *h >= 1.));
    }
    /// Floating composer popover rect (model picker / saved prompts) in window points.
    pub fn popover(&self, rect: Option<[f32; 4]>) {
        self.popover_rect.set(rect.filter(|[_, _, w, h]| *w >= 1. && *h >= 1.));
    }
    pub(crate) fn chrome_popup(&mut self, rect: Option<[f32; 4]>) {
        if self.chrome_popup != rect {
            self.chrome_popup = rect;
            self.present();
        }
    }
    pub(crate) fn occluder(&self) -> Option<[f32; 4]> {
        self.occluder.get()
    }
    /// A work-area receipt confirms the mounted native page after layout.
    pub(crate) fn preview_presented(&self, id: TabId) -> Result<bool, String> {
        if let Some(reason) = self.error.as_ref().or_else(|| self.tabs.iter()
            .find(|t| t.id == id).and_then(|t| t.error.as_ref())) {
            return Err(reason.clone());
        }
        Ok(self.shown.get().is_some_and(|(shown, _, _)| shown == id))
    }
    /// Ctrl+Tab from inside web content, for the Work area to cycle its whole strip.
    pub fn take_cycle(&mut self) -> Option<bool> {
        self.pending_cycle.take()
    }
    pub fn take_workspace_shortcut(&mut self) -> Option<KeyEvent> {
        self.pending_workspace_shortcut.take()
    }
    /// The rect the native page is placed at next: where the viewport was last drawn.
    #[cfg(test)]
    pub(crate) fn native_rect(&self) -> [f32; 4] {
        self.drawn.get()
    }
    /// Element `[x, y, w, h]` in window points where the active page shows.
    pub fn layout(&mut self, rect: [f32; 4], scale: f32) {
        self.rect = Some(rect);
        self.drawn.set(rect);
        self.scale = scale;
        self.present();
    }

    pub(crate) fn park(&mut self) {
        if let Some(command) = self.presentation_change(None) { self.send(command); }
        self.rect = None;
        self.drawn.set([0.; 4]);
    }

    /// Runs from the app's `poll` on the UI thread. `visible` is whether the Work area route is
    /// on screen. Returns whether browser state changed.
    pub fn pump(&mut self, visible: bool, wake: Option<&rune::Waker>) -> bool {
        let mut changed = self.settle_control_notice();
        self.route_visible = visible;
        let (generation, window) = WINDOW.with(|w| w.borrow().clone());
        if generation != self.generation || DETACHED.with(|d| d.replace(false)) {
            self.generation = generation;
            self.engine_progress = None;
            self.engine = None;
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            {
                self.chromium_pointer = None;
                self.extension_runtime = Default::default();
                self.extension_ui = Default::default();
            }
            self.opened.clear();
            self.shown.set(None);
            self.annotation_pending = None;
            for tab in &mut self.tabs {
                tab.floating = false;
                tab.committed = false;
            }
        }
        if visible && self.tabs.is_empty() && !EMPTIED.with(Cell::get) {
            self.new_tab(HOME);
            changed = true;
        }
        let background = self.tabs.iter().any(|tab| tab.binding.is_some());
        if self.engine.is_none() && (self.inline.is_some() || ((visible || background) && !self.tabs.is_empty())) {
            match (capability(), &window, wake) {
                (Capability::Unsupported(reason), ..) => {
                    changed |= self.error.as_ref() != Some(&reason);
                    self.error = Some(reason);
                }
                (Capability::Embedded | Capability::NativeWindow, Some(window), Some(wake)) => {
                    match Engine::start(window, wake.clone()) {
                        Ok(engine) => {
                            self.engine = Some(engine);
                            self.error = None;
                            self.apply_blocker(None);
                            #[cfg(target_os = "linux")]
                            if !crate::browser_engine::chromium_requested() {
                                self.send(Cmd::Appearance { id: 0, appearance: self.library.appearance });
                            }
                        }
                        Err(e) => self.error = Some(e),
                    }
                    changed = true;
                }
                _ => {}
            }
        }
        if self.engine.is_none() {
            return changed;
        }
        // Verify the profile before opening pages so the first navigation does not run twice.
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if self.engine.as_ref().and_then(|e| e.chromium.as_ref()).is_some_and(|e| e.starting_extensions()) {
            return changed;
        }
        changed |= self.mount_visual();
        for tab in &self.tabs {
            if !tab.blank() && !self.opened.contains(&tab.id) {
                if let Some((_, html)) = &tab.artifact {
                    self.send(Cmd::OpenArtifact { id: tab.id, html: html.clone() });
                } else {
                    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
                    if tab.private_sign_in && crate::browser_engine::chromium_requested() {
                        self.engine.as_ref().unwrap().private_open(tab.id,tab.url.clone());
                        self.opened.insert(tab.id);
                        continue;
                    }
                    self.send(Cmd::Open { id: tab.id, url: tab.url.clone() });
                }
                if tab.binding.is_some() {
                    let (w, h) = tab.viewport.dimensions().unwrap_or((800., 600.));
                    self.send(Cmd::ParkSize { id: tab.id, size: self.parked_viewport_size(w as u16, h as u16) });
                }
                if tab.zoom != controls::DEFAULT_ZOOM {
                    self.send(Cmd::Zoom { id: tab.id, factor: controls::ZOOM[tab.zoom] });
                }
                #[cfg(target_os = "macos")]
                if tab.appearance != PageAppearance::System {
                    self.send(Cmd::Appearance { id: tab.id, appearance: tab.appearance });
                }
                self.opened.insert(tab.id);
            }
        }
        if self.panel == Some(Panel::Find) && self.find_query != self.find_text.text {
            self.find(false);
        }
        self.present();
        changed
    }

    fn present(&self) {
        #[cfg(not(target_os = "macos"))]
        if !crate::browser_engine::chromium_requested() {
            self.present_at_scale(self.scale);
        }
    }

    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(crate) fn connect_frames(&self, hz: Option<f64>, wake: impl FnOnce() -> rune::Waker) {
        if let Some(engine) = &self.engine { engine.connect_frames(hz, wake); }
    }

    #[cfg(any(target_os = "macos", all(target_os = "linux", feature = "chromium")))]
    pub(crate) fn present_drawn_frame(&self, scale: f32) {
        // The drawn rect belongs to this frame. A drawn-layout event is queued
        // for the next frame, which trails the window during a live resize.
        self.present_at_scale(scale);
    }

    fn present_at_scale(&self, scale: f32) {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if self.engine.as_ref().and_then(|e| e.chromium.as_ref()).is_some_and(|e| e.starting_extensions()) {
            return;
        }
        if self.engine.is_some() {
            let target = self.presentation_target_at_scale(self.route_visible, scale);
            if let Some(command) = self.presentation_change(target) {
                self.send(command);
            }
        }
    }

    pub(crate) fn poll_native_events(&mut self, wake: Option<&rune::Waker>) -> (bool, bool) {
        let (events, full) = self.engine.as_ref().map(Engine::drain).unwrap_or_default();
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        let changed = self.poll_extensions() | self.poll_prompt() | self.poll_find() | self.poll_context();
        #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
        let changed = false;
        if full && let Some(wake) = wake {
            wake();
        }
        (changed | self.apply_events(events), full)
    }

    fn apply_events(&mut self, events: impl IntoIterator<Item = Event>) -> bool {
        let mut changed = false;
        for event in events {
            changed |= self.apply(event);
        }
        changed
    }

    #[cfg(test)]
    fn presentation_target(&self, visible: bool) -> Option<Presentation> {
        self.presentation_target_at_scale(visible, self.scale)
    }

    fn presentation_target_at_scale(&self, visible: bool, scale: f32) -> Option<Presentation> {
        let drawn = Some(self.drawn.get()).filter(|[_, _, w, h]| *w >= 1. && *h >= 1.);
        match (visible, drawn, self.tab()) {
            // CEF paints and accepts input before the final load event. Waiting for all
            // subresources parks a visible surface and drops clicks on slow pages.
            (true, Some(rect), Some(t)) if (t.committed || crate::browser_engine::chromium_requested()) && !t.blank() && !t.floating && t.error.is_none() => {
                let s = scale;
                let (rect, cuts) = if cfg!(any(target_os = "linux", target_os = "macos")) {
                    let menu = (self.panel == Some(Panel::Menu)).then_some(self.menu_rect).flatten();
                    (rect, [
                        cutout(rect, self.occluder.get(), s),
                        cutout(rect, menu, s),
                        cutout(rect, self.popover_rect.get(), s),
                        cutout(rect, self.chrome_popup, s),
                    ])
                } else {
                    (uncovered(rect, self.occluder.get()), [None; 4])
                };
                let [x, y, w, h] = rect;
                (w >= 1. && h >= 1.).then(|| {
                    let snap = |v: f32| (v * s).round() as i32;
                    (t.id, [snap(x), snap(y), snap(x + w) - snap(x), snap(y + h) - snap(y)], cuts)
                })
            }
            _ => None,
        }
    }

    /// Preserve the last native presentation across tab changes so selecting a Rune start
    /// page parks the previous webview, even when the new tab has no viewport to lay out.
    fn presentation_change(&self, target: Option<Presentation>) -> Option<Cmd> {
        // Two different device sizes can fit to the same on-screen rectangle.
        let viewport = target.and_then(|_| self.tab()?.viewport.dimensions());
        let size_changed = self.shown_size.replace(viewport) != viewport;
        if target == self.shown.replace(target) && !size_changed { return None; }
        Some(match target {
            Some((id, rect, cuts)) => Cmd::Show { id: Some(id), rect, cuts, viewport },
            None => Cmd::Show { id: None, rect: [0; 4], cuts: [None; 4], viewport: None },
        })
    }

    /// Applies all native events, but only reports changes to rendered browser state.
    fn apply(&mut self, event: Event) -> bool {
        let active = self.tab().map(|t| t.id);
        fn find(tabs: &mut [Tab], id: TabId) -> Option<&mut Tab> {
            tabs.iter_mut().find(|t| t.id == id)
        }
        fn update<T: PartialEq>(slot: &mut T, value: T) -> bool {
            if *slot == value { return false; }
            *slot = value;
            true
        }
        match event {
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::CopyImage(image) => { self.copied_image = Some(image); true }
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::CopyText(text) => { self.copied = Some(text); true }
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::StoreClick { id, url } => self.store_click(id, &url),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::ChromiumCursor { id, cursor } =>
                find(&mut self.tabs, id).is_some_and(|tab| update(&mut tab.cursor, cursor)),
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::ChromiumFavicon { id, icon } => {
                let Some(tab) = find(&mut self.tabs, id) else { return false; };
                tab.favicon = icon.as_deref().and_then(extensions::icon_pixels);
                true
            }
            #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
            Event::ChromiumPointer { id, point } => {
                if active != Some(id) { return false; }
                let expires = Instant::now() + std::time::Duration::from_millis(700);
                self.chromium_pointer.replace((id, point, expires)).is_none_or(|(tab, last, _)| tab != id || last != point)
            }
            Event::Url { id, url } => {
                let Some(t) = find(&mut self.tabs, id) else { return false; };
                if t.artifact.is_some() || url == HOME && !t.committed && !t.blank() {
                    return false;
                }
                let navigated = update(&mut t.url, url);
                if navigated && let Some(binding) = &mut t.binding {
                    binding.invalidate_observation();
                }
                let recovered = self.error.is_some();
                self.error = None;
                if navigated && active == Some(id) {
                    if self.panel == Some(Panel::Annotate) { self.dismiss_panel(); }
                    if self.address_edit.is_none() { self.sync_address(); }
                }
                navigated || recovered
            }
            Event::Title { id, title } => {
                if let Some(t) = find(&mut self.tabs, id) {
                    if t.artifact.is_some() || !update(&mut t.title, title) { return false; }
                    if t.personal_history() && !t.title.trim().is_empty()
                        && let Some(page) = Page::new(&t.url, &t.title)
                        && self.library.update_recent_title(page)
                    {
                        self.save_library();
                    }
                    true
                } else {
                    false
                }
            }
            Event::Committed { id } => find(&mut self.tabs, id).is_some_and(|t| {
                t.remember_sign_in_site();
                update(&mut t.committed, true)
            }),
            Event::Loading { id, loading } => {
                let changed = find(&mut self.tabs, id).is_some_and(|t| {
                    update(&mut t.loading, loading) | (loading && t.error.take().is_some())
                });
                self.device_navigation_event(id, Some(loading));
                changed
            }
            Event::Visited { id } => {
                if let Some(tab) = find(&mut self.tabs, id).filter(|t| t.error.is_none() && t.personal_history())
                    && let Some(page) = Page::new(&tab.url, &tab.title)
                    && self.library.remember(page)
                {
                    self.save_library();
                    true
                } else {
                    false
                }
            }
            Event::History { id, back, forward } => {
                find(&mut self.tabs, id).is_some_and(|t| {
                    let changed = update(&mut t.back, back) | update(&mut t.forward, forward);
                    changed && active == Some(id)
                })
            }
            Event::OpenTab { id, opener, url, disposition } => {
                let parent = self.tabs.iter().find(|tab| tab.id == opener);
                let extension_page = disposition == Disposition::Extension || parent.is_some_and(|t| t.extension_page);
                let private = extension_page || parent.is_none_or(|tab| tab.private_sign_in);
                let site = parent.and_then(|tab| tab.last_site_origin.clone());
                self.opened.insert(id);
                if disposition == Disposition::Background && !self.tabs.is_empty() {
                    self.add_tab(id, url);
                } else {
                    self.insert_tab(id, url);
                }
                let tab = self.tabs.last_mut().unwrap();
                tab.opener = Some(opener);
                tab.last_site_origin = site;
                tab.private_sign_in = private;
                tab.extension_page = extension_page;
                true
            }
            Event::AddressSubmitted { id, input } => {
                if active != Some(id) { return false; }
                self.navigate(&input);
                true
            }
            Event::CloseTab { id } => {
                let Some(index) = self.tabs.iter().position(|tab| tab.id == id) else { return false; };
                self.close_tab(index);
                true
            }
            Event::Floated { id, active } => {
                if find(&mut self.tabs, id).is_some_and(|t| update(&mut t.floating, active)) {
                    self.shown.set(None);
                    true
                } else {
                    false
                }
            }
            Event::ReturnFloat { id } => {
                self.send(Cmd::Float { id, active: false });
                false
            }
            Event::AnnotationImage { request, bytes } => {
                if request & crate::browser_engine::RECORD_CAPTURE != 0 {
                    self.finish_recording_frame(request, bytes);
                    return false;
                }
                if request & device::DEVICE_CAPTURE != 0 {
                    self.finish_device_capture(request & !device::DEVICE_CAPTURE, bytes);
                    return false;
                }
                if self.annotation_pending.as_ref().is_some_and(|pending| pending.request == request) {
                    let pending = self.annotation_pending.take().unwrap();
                    match bytes {
                        Ok(bytes) if bytes.len() <= 20 * 1024 * 1024 => {
                            self.annotation_image = Some((pending, bytes));
                        }
                        Ok(_) => self.notice = Some("The annotated screenshot is too large to attach.".into()),
                        Err(error) => self.notice = Some(format!("Couldn’t attach the annotated screenshot. {error}")),
                    }
                    true
                } else {
                    false
                }
            }
            Event::FloatVideoReady { id } => {
                if active == Some(id) { self.send(Cmd::Float { id, active: true }); }
                else { self.send(Cmd::ClearFloatVideo { id }); }
                false
            }
            Event::Shortcut(s) => {
                self.pending_shortcuts.push_back(s);
                false
            }
            Event::HumanInput { id, at } => {
                if let Some(index) = self.tabs.iter().position(|tab| tab.id == id)
                    && self.user_input(index) && (active == Some(id) || self.tabs[index].floating) {
                        self.pending_page_input = self.pending_page_input.max(Some(at));
                        if self.panel == Some(Panel::Menu) {
                            self.dismiss_panel();
                            return true;
                        }
                    }
                false
            }
            Event::DeviceAction { request, result } => {
                self.finish_device_action(request, result);
                false
            }
            Event::Failed { id, error } => {
                let changed = find(&mut self.tabs, id).is_some_and(|t| {
                    update(&mut t.error, Some(error)) | update(&mut t.loading, false)
                });
                self.device_navigation_event(id, None);
                changed
            }
            Event::EngineProgress(progress) => update(&mut self.engine_progress, progress),
            Event::Notice(message) => update(&mut self.notice, Some(message)),
            Event::Stopped(error) => update(&mut self.error, Some(error)),
        }
    }

    pub(crate) fn composer_focused(&mut self) {
        self.composer_focused_at = Some(Instant::now());
        #[cfg(target_os = "linux")]
        self.return_embedded_keyboard();
        #[cfg(target_os = "macos")]
        if let Some(engine) = &self.engine {
            engine.return_keyboard_to_composer();
        }
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn return_embedded_keyboard(&self) {
        if self.shown.get().is_some() && capability() == Capability::Embedded {
            self.send(Cmd::FocusParent);
        }
    }

    /// Native page input doesn't reach Rune's pointer handler. Release chat focus
    /// without pulling the native window's keyboard focus away from the page.
    pub(crate) fn release_composer_focus(&mut self, tx: &mut Tx) -> bool {
        let Some(at) = self.pending_page_input.take() else { return false; };
        if tx.focused() != Some("message") || self.composer_focused_at.is_some_and(|since| at < since) {
            return false;
        }
        tx.blur();
        true
    }

    /// Applies a shortcut; `tx` focuses the address field.
    pub(crate) fn shortcut(&mut self, s: Shortcut, tx: &mut Tx) {
        if self.tab().is_some_and(|t| t.artifact.is_some())
            && !matches!(s, Shortcut::NewTab | Shortcut::ReopenTab | Shortcut::CloseTab | Shortcut::MiniChat | Shortcut::ProjectPalette | Shortcut::ToggleWorkArea | Shortcut::ExpandWorkArea | Shortcut::NextTab | Shortcut::PreviousTab) {
            return;
        }
        match s {
            Shortcut::Address => {
                self.send(Cmd::FocusParent);
                tx.focus(ADDRESS_KEY, true);
                self.address.set_selection(0, self.address.text.len());
            }
            Shortcut::NewTab => {
                self.new_tab(HOME);
                self.focus_start(tx);
            }
            Shortcut::CloseTab => {
                self.close_tab(self.active);
                self.focus_selected_page(tx);
            }
            Shortcut::Reload => self.reload(),
            Shortcut::HardReload => {
                if !self.can_navigate() { return; }
                self.on_active(|id| Cmd::Reload { id, hard: true });
            }
            Shortcut::ZoomIn => self.adjust_zoom(1),
            Shortcut::ZoomOut => self.adjust_zoom(-1),
            Shortcut::ResetZoom => self.set_zoom(controls::DEFAULT_ZOOM),
            Shortcut::Find => self.open_find(tx),
            Shortcut::Favorite => self.open_favorite(tx),
            Shortcut::AttachScreenshot(source) => {
                if self.tab().is_some_and(|tab| !tab.floating && tab.error.is_none()
                    && source.is_none_or(|id| id == tab.id)) && self.current_page().is_some() {
                    self.attach_annotation();
                }
            }
            Shortcut::ReopenTab | Shortcut::MiniChat | Shortcut::ProjectPalette | Shortcut::ToggleWorkArea | Shortcut::ExpandWorkArea => {
                self.send(Cmd::FocusParent);
                let (key, shift) = match s {
                    Shortcut::ReopenTab => ('t', true),
                    Shortcut::ProjectPalette => ('k', false),
                    Shortcut::ToggleWorkArea => ('e', false),
                    Shortcut::ExpandWorkArea => ('b', true),
                    _ => ('m', false),
                };
                self.pending_workspace_shortcut = Some(KeyEvent {
                    key: Key::Command(key),
                    mods: rune::Mods { cmd: true, ctrl: true, shift, ..Default::default() },
                });
            }
            Shortcut::Back => self.back(),
            Shortcut::Forward => self.forward(),
            Shortcut::NextTab => self.pending_cycle = Some(true),
            Shortcut::PreviousTab => self.pending_cycle = Some(false),
        }
    }

    /// Shortcuts that arrived from inside web content (Linux), applied from `poll` with a `Tx`.
    pub(crate) fn sync_auxiliary(&mut self,tx:&mut Tx) {
        if let Some(text)=self.copied.take(){tx.copy(text);}
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(image) = self.copied_image.take() { tx.copy_rich(rune::ClipboardContent::default().with_image(image)); }
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if crate::browser_engine::chromium_requested() {
            let target=self.tabs.iter().find(|t|t.floating).map(|t|t.id);
            if target==self.float_window.as_ref().map(|t|t.0){return;}
            if let Some((_,win))=self.float_window.take(){win.close();}
            if let Some(id)=target {
                let spec=rune::SharedWindowSpec::new("tot-browser-float","Tot Browser",(840.,560.),floating_view)
                    .on_close_request(|s, _|{
                        if let Some((id,_))=s.browser.float_window.take(){
                            s.browser.send(Cmd::Float{id,active:false});
                        }
                        rune::CloseResponse::Close
                    });
                self.float_window=Some((id,tx.open_shared_window(spec)));
            }
        }
    }

    pub fn take_shortcut(&mut self, tx: &mut Tx) -> bool {
        let changed = !self.pending_shortcuts.is_empty();
        while let Some(s) = self.pending_shortcuts.pop_front() {
            self.shortcut(s, tx);
        }
        changed
    }

    /// App `on_key` while the Work area is shown; true when the key was a browser shortcut.
    pub fn on_key(&mut self, key: &KeyEvent, tx: &mut Tx) -> bool {
        let m = key.mods;
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if key.key == Key::Escape && self.context_menu.is_some() {
            self.cancel_context();
            return true;
        }
        if key.key == Key::Escape && self.panel.is_some() {
            self.dismiss_panel();
            return true;
        }
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if key.key == Key::Escape && self.cancel_site_prompt() { return true; }
        if key.is_command('g') && self.panel == Some(Panel::Find) {
            self.find(m.shift);
            return true;
        }
        if key.key == Key::Escape && matches!(tx.focused(), Some(ADDRESS_KEY | START_KEY)) {
            return self.address_key(tx.focused() == Some(START_KEY), key, tx);
        }
        let page_focus = matches!(tx.focused(), None | Some("browser-viewport"));
        let browser_focus = tx.focused().is_none_or(|key| key.starts_with("browser-"));
        if page_focus && key.key == Key::Escape && m == rune::Mods::default()
            && self.tab().is_some_and(|t| t.loading && !t.blank() && t.artifact.is_none())
        {
            self.stop();
            return true;
        }
        let s = match &key.key {
            Key::BrowserBack if browser_focus => Shortcut::Back,
            Key::BrowserForward if browser_focus => Shortcut::Forward,
            Key::Left if page_focus && !cfg!(target_os = "macos") && m.alt && !m.shift && !m.ctrl && !m.logo => Shortcut::Back,
            Key::Right if page_focus && !cfg!(target_os = "macos") && m.alt && !m.shift && !m.ctrl && !m.logo => Shortcut::Forward,
            Key::Function(5) if browser_focus && !m.alt && !m.logo && (m.ctrl || m.shift) => Shortcut::HardReload,
            Key::Function(5) if browser_focus && m == rune::Mods::default() => Shortcut::Reload,
            Key::Function(6) if browser_focus && m == rune::Mods::default() => Shortcut::Address,
            _ if key.is_command('l') => Shortcut::Address,
            _ if key.is_command('t') && m.shift && !m.alt => Shortcut::ReopenTab,
            _ if key.is_command('t') && !m.shift && !m.alt => Shortcut::NewTab,
            _ if key.is_command('w') => Shortcut::CloseTab,
            _ if key.is_command('r') && m.shift => Shortcut::HardReload,
            _ if key.is_command('r') => Shortcut::Reload,
            _ if key.is_command('f') => Shortcut::Find,
            _ if key.is_command('d') => Shortcut::Favorite,
            _ if key.is_command('s') && m.shift && !m.alt => Shortcut::AttachScreenshot(None),
            _ if key.is_command('=') || key.is_command('+') => Shortcut::ZoomIn,
            _ if key.is_command('-') => Shortcut::ZoomOut,
            _ if key.is_command('0') => Shortcut::ResetZoom,
            _ if key.is_command('[') => Shortcut::Back,
            _ if key.is_command(']') => Shortcut::Forward,
            Key::Tab if m.ctrl && m.shift => Shortcut::PreviousTab,
            Key::Tab if m.ctrl => Shortcut::NextTab,
            _ => return false,
        };
        self.shortcut(s, tx);
        true
    }
}

fn tool<S: 'static>(
    key: &str,
    label: &str,
    glyph: &'static Icon,
    enabled: bool,
    c: &ThemeColors,
    press: impl Fn(&mut S) + 'static,
) -> El {
    tool_tx(key, label, glyph, enabled, c, move |s, _| press(s))
}

fn tool_tx<S: 'static>(
    key: &str, label: &str, glyph: &'static Icon, enabled: bool, c: &ThemeColors,
    press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let b = el()
        .key(key)
        .size(28., 28.)
        .center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(label)
        .help(label)
        .child(icon(glyph, 15.).color(if enabled { c.secondary } else { c.muted.alpha(0.45) }));
    if enabled { b.cursor(Cursor::Pointer).focusable(true).hover_fill(c.well_hover).on_press_tx(press) } else { b }
}

/// The address field. `start` is the large search on the start page.
fn address<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors, start: bool) -> El {
    let editor = if start { &b.start_address } else { &b.address };
    let ready = !editor.text.trim().is_empty();
    let input = text_input(editor, if start { START_FIELD } else { FIELD })
        .single_line()
        .key(if start { START_KEY } else { ADDRESS_KEY })
        .grow(1.)
        .min_w(0.)
        .color(c.text)
        .label(if start { "Search the web or enter an address" } else { "Search or enter address" })
        .placeholder(if start { "Search the web or enter an address" } else { "Search or enter address" }, c.muted)
        .on_edit(move |s: &mut S| {
            let b = get(s);
            if start { &mut b.start_address } else { &mut b.address }
        })
        .on_input_change(move |s: &mut S, _| get(s).edit_address(start))
        .on_input_key(move |s: &mut S, ev, tx| get(s).address_key(start, ev, tx))
        .on_input_selection(move |s: &mut S, _| {
            let b = get(s);
            // Rune places the pointer caret after the focus callback. Only
            // override that first placement, leaving drags and later clicks alone.
            if !start && std::mem::take(&mut b.select_address_on_click) && b.address.selected().is_empty() {
                b.address.set_selection(0, b.address.text.len());
            }
        })
        .on_focus_change(move |s: &mut S, focused, tx| {
            let browser = get(s);
            browser.select_address_on_click = focused && !start && !tx.by_keys() && !tx.mods().shift;
            if !focused {
                browser.address_blur(start);
            } else if !browser.active_blank() {
                browser.send(Cmd::FocusParent);
                if !start { browser.address.set_selection(0, browser.address.text.len()); }
            }
        })
        .on_submit(move |s: &mut S, tx| get(s).go(start, false, tx));
    let input = address::combobox(input, b, start);
    let go = el()
        .key(if start { "browser-start-go" } else { "browser-go" })
        .size(if start { 32. } else { 24. }, if start { 32. } else { 24. })
        .center()
        .radius(if start { 10. } else { 12. })
        .continuous_corners()
        .role("button")
        .label("Go")
        .child(icon(&GO, if start { 15. } else { 13. }).color(if ready { c.text } else { c.muted.alpha(0.45) }));
    let go = if ready {
        go.cursor(Cursor::Pointer).focusable(true).preserve_focus_on_press(true).hover_fill(c.hover)
            .on_press_tx(move |s: &mut S, tx| get(s).go(start, tx.mods().cmd, tx))
    } else {
        go
    };
    let field = row()
        .grow(1.)
        .min_w(0.)
        .on_layout(move |s: &mut S, rect| get(s).address_widths[start as usize] = rect[2])
        .items_center()
        .child(icon(&icons::SEARCH, if start { 16. } else { 14. }).color(c.muted))
        .child(input)
        .children((!start && b.current_page().is_some()).then(|| controls::favorite_button(b, get, c)))
        .child(go);
    if start {
        field
            .key("browser-start-field")
            .w_full()
            .h(48.)
            .pl(16.)
            .pr(8.)
            .gap(10.)
            .radius(16.)
            .continuous_corners()
            .fill(c.card)
            .border(1., c.edge)
    } else {
        field
            .key("browser-address-field")
            .h(32.)
            .pl(11.)
            .pr(4.)
            .gap(8.)
            .radius(16.)
            .continuous_corners()
            .fill(c.well)
            .border(1., c.edge_soft)
    }
}

/// Tot's start page for a blank tab: a large search field and the project's live pages.
fn start_page<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, live: &[LivePage], c: &ThemeColors) -> El {
    let mut content = col()
        .key("browser-start-page")
        .w_full()
        .max_w(560.)
        .px(20.)
        .pt(72.)
        .pb(36.)
        .gap(28.)
        .child(
            col()
                .w_full()
                .gap(18.)
                .items_center()
                .child(
                    el().size(44., 44.)
                        .center()
                        .radius(13.)
                        .continuous_corners()
                        .fill(c.well)
                        .border(1., c.edge_soft)
                        .child(icon(&GLOBE, 20.).color(c.secondary)),
                )
                .child(el().w_full().max_w(480.).child(address(b, get, c, true))),
        );
    if let Some(check) = dev_agent_check(b, get, c) {
        content = content.child(check);
    }
    if !live.is_empty() {
        let mut list = col().w_full().gap(2.).padding(6.).radius(12.).continuous_corners().fill(c.well);
        for page in live {
            let url = page.url.clone();
            list = list.child(
                row()
                    .key(format!("browser-live-{}", page.url))
                    .w_full()
                    .min_h(44.)
                    .px(12.)
                    .gap(12.)
                    .items_center()
                    .radius(8.)
                    .continuous_corners()
                    .role("button")
                    .label(&page.title)
                    .cursor(Cursor::Pointer)
                    .focusable(true)
                    .hover_fill(c.well_hover)
                    .on_press(move |s: &mut S| get(s).navigate(&url))
                    .child(
                        el().size(22., 22.)
                            .center()
                            .child(if page.project.is_some() {
                                crate::workspace_view::identity_mark(&page.title, page.image.as_ref(), None, 21., c)
                            } else { icon(&GLOBE, 14.).color(c.muted) })
                            .child(el().size(7., 7.).radius(4.).fill(c.working).absolute(16., 16.)),
                    )
                    .child(controls::page_identity(&page.title, &page.url, c))
                    .child(icon(&GO, 13.).color(c.muted)),
            );
        }
        content = content.child(
            col()
                .key("browser-live-pages")
                .w_full()
                .gap(8.)
                .child(text("Live pages").font(HEADING).color(c.secondary).px(4.))
                .child(list),
        );
    }
    if !b.library.favorites.is_empty() {
        content = content.child(controls::favorites(b, get, c));
    }
    if !b.library.recent.is_empty() {
        content = content.child(controls::recent(b, get, c));
    }
    if let Some(error) = &b.error {
        content = content.child(text(error).font(NOTE).color(c.muted).wrap());
    }
    col()
        .w_full()
        .grow(1.)
        .min_h(0.)
        .scroll(ScrollSpec::default())
        .items_center()
        .child(content)
}

/// The dev check uses a fresh agent-owned tab. It never asks the agent to take
/// over a personal page, and it goes through the same tools as a normal chat.
fn dev_agent_check<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    crate::development_directory()?;
    let url = std::env::var("TOT_RUNE_DEV_BROWSER_CHECK").ok()?;
    let connected = b.agent_connected();
    let status = if connected { "Connected to Tot Dev" } else { "Waiting for Tot Dev" };
    Some(col().key("dev-browser-agent-check").w_full().gap(8.).padding(12.)
        .radius(12.).continuous_corners().fill(c.well)
        .child(row().items_center().gap(8.).w_full()
            .child(text(if crate::browser_engine::chromium_requested() { "Chromium · Tot Browse" } else { "Agent browser" })
                .font(HEADING).color(c.text).grow(1.))
            .child(el().size(6., 6.).radius(3.).fill(if connected { c.working } else { c.muted }))
            .child(text(status).font(NOTE).color(c.secondary)))
        .child(text("Copy a test prompt and send it in Tot Dev to check that your model can open and click in its own tab.")
            .font(NOTE).color(c.secondary).wrap())
        .child(controls::button("browser-copy-dev-check", "Copy browser test prompt", connected, c, move |s: &mut S, tx| {
            let extra = if crate::browser_engine::chromium_requested() {
                " Then use the browser scroll tool to find “Scroll check”. Open the fixture box score from its link in the same tab and read the completions for both players from a new snapshot."
            } else { "" };
            tx.copy(format!("Use Tot’s browser in this desktop app, not the shell or an external browser. Open a new tab at {url}. Take a snapshot, click “Run browser check”, then take another snapshot and report the result shown on the page.{extra} Leave the test tab open."));
            get(s).notice = Some("Browser test prompt copied. Paste it into Tot Dev chat.".into());
        })))
}

#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
fn floating_view(s:&crate::State,cx:&mut rune::Cx<crate::State>)->El {
    let b=&s.browser;
    let Some((id,window))=&b.float_window else{return el()};
    if let Some(engine)=&b.engine{
        engine.resize_float(*id,cx.window_size(),window.scale().unwrap_or(1.) as f32);
    }
    let c=s.surfaces.colors(s.last_system_dark.get());
    chromium_surface(el().key("browser-viewport").w_full().h_full(),b,*id,|s:&mut crate::State|&mut s.browser,&c)
}

#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
fn chromium_surface<S: 'static>(
    mut view: El, browser: &Browser, id: TabId, get: fn(&mut S) -> &mut Browser, c: &ThemeColors,
) -> El {
    use crate::browser_engine::chromium::Input;
    let tab = browser.tabs.iter().find(|t| t.id == id);
    let fixed = tab.filter(|t| !t.floating).and_then(|t| t.viewport.dimensions());
    if let Some(t) = tab.filter(|t| !t.bot_controlled()) { view = view.cursor(t.cursor); }
    let page_scale = move |b: &Browser| {
        let [_, _, w, h] = b.drawn.get();
        fixed.map_or((1., 1.), |(width, height)| (width / w.max(1.), height / h.max(1.)))
    };
    #[cfg(target_os = "linux")]
    let appearance = browser.library.appearance;
    #[cfg(target_os = "macos")]
    let appearance = browser.tabs.iter().find(|t|t.id==id).map_or(PageAppearance::System,|t|t.appearance);
    let dark = match appearance {
        crate::browser_engine::PageAppearance::System => c.dark,
        crate::browser_engine::PageAppearance::Dark => true,
        crate::browser_engine::PageAppearance::Light => false,
    };
    if let Some(engine) = &browser.engine {
        engine.chromium_scheme(dark);
    }
    if tab.is_some_and(|t| t.error.is_none()) && browser.error.is_none() && let Some(surface) = browser.engine.as_ref().and_then(|engine| engine.chromium_surface(id)) {
        // Rune composites the browser mailbox independently of the rest of the UI.
        view = view.fill(if dark { rune::color::hex("#121212").unwrap() } else { rune::Color::WHITE });
        view = surface.draw(view).surface_unscaled(fixed.is_none() && !surface.is_downscaled()).surface_anchor(rune::Align::Start,rune::Align::Start);
    }
    if let Some((_, [x, y], _)) = browser.chromium_pointer.filter(|(tab, ..)| *tab == id && crate::browser_engine::bot_input(id)) {
        let (sx, sy) = page_scale(browser);
        view = view.child(el().absolute(x / sx - 3., y / sy - 2.).size(21., 21.)
            .child(icon(&AGENT_POINTER, 21.).color(agent_blue(c))).inert().a11y_hidden());
    }
    let send = move |s: &mut S, value| {
        let b = get(s);
        if b.tabs.iter().position(|t|t.id==id).is_some_and(|i|b.user_input(i)) && let Some(engine) = &b.engine { engine.chromium_input(id, value); }
    };
    let zoom = move |s: &mut S, phase, steps| {
        let b = get(s);
        if b.tab().is_some_and(|t| t.id == id)
            && let Some(chromium) = b.engine.as_ref().and_then(|e| e.chromium.as_ref())
            && let Some(delta) = chromium.zoom_step(id, phase, steps)
        {
            b.adjust_zoom(delta);
        }
        true
    };
    view.clip_rounded(0.)
        .frame_motion(rune::Anim::INSTANT)
        .focusable(true)
        .on_focus_change(move |s: &mut S, focused, _| {
            if focused { send(s, Input::Focus); }
        })
        // The focused page owns Return and Tab before Rune tries a default button
        // or moves focus to another desktop control.
        .on_key_preview(move |s: &mut S, ev, tx| {
            let b = get(s);
            if crate::work_area::strip_digit(ev).is_some() || crate::work_area::page_cycle(ev).is_some() {
                b.pending_workspace_shortcut = Some(ev.clone());
                return true;
            }
            if b.tab().is_some_and(|t|t.id==id) && b.on_key(ev, tx) { return true; }
            if b.tabs.iter().find(|t|t.id==id).is_none_or(|tab| tab.bot_controlled()) { return false; }
            if ev.is_command('v') && !ev.mods.alt && !ev.mods.shift {
                tx.read_clipboard(move |s: &mut S, content, tx| {
                    if tx.focused() == Some("browser-viewport") && !content.text().is_empty() {
                        send(s, Input::Paste(content.text().to_owned()));
                    }
                });
                return true;
            }
            if !b.tabs.iter().position(|t|t.id==id).is_some_and(|i|b.user_input(i)) || !b.engine.as_ref().is_some_and(|e|e.chromium_key(id,ev,true)) { return false; }
            tx.live_only();
            true
        })
        .on_key_up(move |s: &mut S, ev, tx| {
            let b = get(s);
            if !b.engine.as_ref().is_some_and(|e| e.chromium_key(id, ev, false)) { return false; }
            tx.live_only();
            true
        })
        .pointer_buttons([rune::PointerButton::Secondary, rune::PointerButton::Middle])
        .on_drag(move |s: &mut S, d, tx| {
            if d.phase == rune::Phase::Down {
                let b = get(s);
                if b.tab().is_none_or(|t| t.id != id) { return; }
                if b.tabs[b.active].bot_controlled() {
                    b.can_navigate();
                    tx.instant();
                    return;
                }
                tx.focus("browser-viewport", false);
            }
            let (sx, sy) = page_scale(get(s));
            let (x, y, mods) = (d.x * sx, d.y * sy, tx.mods());
            send(s, match d.phase {
                rune::Phase::Move => Input::Move { x, y, mods, leave: false },
                _ => Input::Button {
                    x, y, button: tx.button(), up: d.phase == rune::Phase::Up, clicks: d.clicks, mods,
                },
            });
            tx.live_only();
        })
        .drag_threshold(0.)
        .on_hover_change(move |s: &mut S, inside, tx| {
            if !inside && let Some(engine) = &get(s).engine {
                engine.chromium_input(id, Input::Move { x: -1., y: -1., mods: tx.mods(), leave: true });
            }
            tx.live_only();
        })
        .on_pointer_move_local(move |s: &mut S, point, tx| {
            let b = get(s);
            if !point.pressing && let Some(engine) = &b.engine {
                let (sx, sy) = page_scale(b);
                engine.chromium_input(id, Input::Move {
                    x: point.x * sx, y: point.y * sy, mods: tx.mods(), leave: false,
                });
            }
            tx.live_only();
        })
        .on_magnify(move |s: &mut S, m, _| {
            zoom(s, m.phase, (1. + m.delta).max(0.01).ln() / 1.2_f32.ln())
        })
        .on_wheel(move |s: &mut S, wheel, tx| {
            let mods = wheel.mods;
            let zoom_mod = if cfg!(target_os = "macos") { mods.cmd && !mods.ctrl } else { mods.ctrl && !mods.logo };
            if zoom_mod && !mods.alt {
                let steps = if wheel.momentum || wheel.dy == 0. { 0. }
                    else if wheel.notch && !wheel.precise { wheel.dy.signum() }
                    else { wheel.dy / 40. };
                return zoom(s, wheel.phase, steps);
            }
            let (sx, sy) = page_scale(get(s));
            send(s, Input::Wheel {
                x: wheel.x * sx, y: wheel.y * sy,
                dx: wheel.dx * sx, dy: wheel.dy * sy, mods: wheel.mods,
            });
            tx.live_only();
            true
        })
}

/// Navigation, address and the active page (or the start page for a blank tab). Page tabs live
/// in the Work area's single strip; `live` lists detected dev servers for the start page.
pub fn view<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, live: &[LivePage], c: &ThemeColors) -> El {
    #[cfg(linux_webkit)]
    crate::browser_engine::set_page_backdrop([c.panel.r, c.panel.g, c.panel.b]);
    let active = b.tab();
    let artifact = active.and_then(|tab| tab.artifact.as_ref());
    let loading = active.is_some_and(|t| t.loading && !t.blank());
    let has = active.is_some();
    let toolbar = row().key("browser-toolbar").w_full().min_h(44.).px(8.).py(6.)
        .gap(4.).items_center().border_sides([0., 0., 1., 0.], if loading { c.working } else { c.edge_soft }).instant_changes();
    // Switch tools in place. Changing the viewport height reflows responsive
    // pages underneath the marks and forces Chromium to replace its surface.
    let toolbar = if let Some(tab) = active.filter(|tab| b.office_tab == Some(tab.id) && !tab.bot_controlled()) {
        let (name, status) = tab.title.rsplit_once(" · ").unwrap_or(("Document", "Opening…"));
        let working = matches!(status, "Tot is editing" | "Just updated");
        let id = tab.id;
        row().key("office-toolbar").w_full().min_h(44.).px(12.).gap(8.).items_center()
            .border_sides([0., 0., 1., 0.], if working { c.working } else { c.edge_soft })
            .child(text(name).font(ROW).color(c.text).single_line().grow(1.).min_w(0.))
            .children(working.then(|| el().size(6., 6.).radius(3.).fill(c.working)))
            .child(text(status).font(META).color(if working { c.working } else { c.muted }).role("status").single_line())
            .child(controls::button("office-ask", "Ask Tot", matches!(status, "View only" | "Just updated" | "Tot is editing"), c, move |s: &mut S, _| {
                #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
                if let Some(engine) = &get(s).engine {
                    engine.chromium_input(id, crate::browser_engine::chromium::Input::OfficeSelection);
                }
            }).fill(c.pill).help("Add selected text, cells or a slide to your message"))
    } else if b.panel == Some(Panel::Annotate) {
        controls::annotation_toolbar(toolbar, b, get, c)
    } else {
        let navigation = |key: &str, label: &str, glyph, enabled, action: fn(&mut Browser)| {
            tool_tx(key, label, glyph, enabled, c, move |s: &mut S, tx| {
                let b = get(s);
                action(b);
                if b.tab().is_some_and(|tab| !tab.bot_controlled()) { tx.focus("browser-viewport", false); }
            })
        };
        let history = row()
            .key("browser-history")
            .gap(1.)
            .padding(2.)
            .radius(10.)
            .continuous_corners()
            .fill(c.well)
            .child(navigation("browser-back", "Back", &BACK, active.is_some_and(|t| t.back), Browser::back))
            .child(navigation("browser-forward", "Forward", &FORWARD, active.is_some_and(|t| t.forward), Browser::forward));
        let toolbar = toolbar
            .child(history)
            .child(navigation(
                "browser-reload",
                if loading { "Stop loading" } else { "Reload page" },
                if loading { &STOP } else { &RELOAD },
                has && !b.active_blank(),
                if loading { Browser::stop } else { Browser::reload },
            ))
            .child(address(b, get, c, false))
            .children((!controls::compact_toolbar(b)).then(|| controls::page_actions(b, get, c)).into_iter().flatten());
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        let toolbar = extensions::toolbar(toolbar, b, get, c);
        let toolbar = toolbar
            .child(tool("browser-more", "More browser controls", &controls::MORE, has, c, move |s: &mut S| get(s).toggle_menu())
                .has_popup(rune::HasPopup::Dialog).expanded(b.panel == Some(Panel::Menu)).controls("browser-menu"));
        if let Some((title, _)) = artifact {
            row().w_full().min_h(44.).px(12.).items_center().border_sides([0., 0., 1., 0.], c.edge_soft)
                .child(text(title).font(HEADING).color(c.text).single_line())
        } else if let Some(label) = b.device_control_label() {
            let id = active.map(|t| t.id);
            let toolbar = if id.is_some_and(|id| b.recording_tab(id)) {
                toolbar.child(controls::button("browser-stop-recording", "Stop recording", true, c, move |s: &mut S, _| {
                    let b = get(s);
                    if id.is_some_and(|id| b.recording_tab(id)) {
                        b.discard_recording();
                        b.notice = Some("Recording stopped and discarded.".into());
                    }
                }).help("Stop Tot’s recording of this tab and discard the video."))
            } else { toolbar };
            toolbar.child(controls::button("browser-device-control", label, true, c, move |s: &mut S, tx| {
                let b = get(s);
                if b.tab().map(|t| t.id) == id && b.device_control_label() == Some(label) {
                    b.toggle_device_control();
                    if b.tab().is_some_and(|t| !t.bot_controlled() && !t.blank()) {
                        tx.focus("browser-viewport", false);
                    }
                }
            }).fill(c.action.alpha(0.16)).help(if active.is_some_and(|t| t.bot_controlled()) {
                "Tot is using this tab. Pause its input and take control."
            } else {
                "You control this tab. Return control to Tot."
            }))
        } else { toolbar }
    };

    let body = if active.is_none_or(Tab::blank) {
        start_page(b, get, live, c)
    } else if let Some(page) = active.filter(|page| page.floating) {
        let id = page.id;
        el().w_full().grow(1.).min_h(0.).center().padding(20.).child(
            col().items_center().gap(12.).child(text("This page is in a floating window.").font(NOTE).color(c.muted).wrap())
                .child(controls::button("return-browser-page", "Return page to tab", true, c, move |s: &mut S, _| {
                    get(s).send(Cmd::Float { id, active: false });
                })),
        )
    } else {
        let (width, height) = active.unwrap().viewport.dimensions().unzip();
        let mut viewport = el()
            .key("browser-viewport")
            .w_full()
            .grow(1.)
            .min_h(0.)
            .drawn_rect_into(&b.drawn)
            .on_drawn_layout_tx(move |s: &mut S, rect, tx| {
                get(s).layout(rect, tx.scale());
                tx.live_only();
            });
        if let Some(error) = active.and_then(|t| t.error.as_ref()).or(b.error.as_ref()) {
            viewport = viewport.center().padding(24.).child(
                col().gap(12.).items_center().child(text(error).font(NOTE).color(c.muted).wrap())
                    .child(controls::button("browser-retry", "Try again", true, c, move |s: &mut S, _| get(s).retry())),
            );
        } else if active.is_some_and(|t| !t.committed) {
            viewport = viewport.fill(c.panel).role("status").label("Loading page");
        } else if capability() == Capability::NativeWindow {
            viewport = viewport.center().padding(16.).child(
                text("Page open in Tot Browser.")
                    .font(NOTE).color(c.secondary).wrap());
        }
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if crate::browser_engine::chromium_requested() {
            viewport = chromium_surface(viewport, b, active.unwrap().id, get, c);
        }
        let body = match (width, height) {
            (Some(width), Some(height)) if crate::browser_engine::chromium_requested() =>
                controls::device_frame(active.unwrap(), viewport, width, height, get, c),
            (Some(width), Some(height)) => col().w_full().grow(1.).min_h(0.).center().fill(c.well).padding(10.)
                .child(col().w_full().max_w(width).grow(1.).max_h(height).min_h(0.).child(viewport)),
            // Inset 1pt from the panel's left, right, and bottom edges so the native web view sits
            // inside the Work area's rounded 1pt border instead of painting over it.
            _ => col().w_full().grow(1.).min_h(0.).pl(1.).pr(1.).pb(1.).child(viewport),
        };
        col().w_full().grow(1.).min_h(0.).child(body)
    };

    let mut shell = col().key("browser").w_full().h_full().min_h(0.).child(toolbar)
        .on_button(move |s: &mut S, button, tx| {
            let b = get(s);
            match button {
                rune::PointerButton::Back if b.tab().is_some_and(|t| t.back && t.artifact.is_none()) => b.back(),
                rune::PointerButton::Forward if b.tab().is_some_and(|t| t.forward && t.artifact.is_none()) => b.forward(),
                _ => return false,
            }
            if b.tab().is_some_and(|tab| !tab.bot_controlled()) { tx.focus("browser-viewport", false); }
            true
        })
        .children(address::suggestions(b, get, c));
    if crate::browser_engine::chromium_requested() {
        // The local start page and Chromium viewport swap without a fade through the panel.
        shell = shell.instant_entrances();
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    if crate::browser_engine::chromium_requested() {
        shell = shell.children(prompts::bar(b, get, c));
    }
    if matches!(b.panel, Some(Panel::Favorite | Panel::Find | Panel::Viewport)) {
        shell = shell.child(controls::inline_panel(b, get, c));
    }
    if let Some(help) = controls::google_sign_in_help(b, get, c) {
        shell = shell.child(help);
    }
    if active.is_some_and(|tab| tab.private_sign_in) {
        shell = shell.child(controls::private_sign_in_status(b, get, c));
    }
    if let Some(progress) = &b.engine_progress {
        shell = shell.child(text(progress).font(NOTE).color(c.secondary).single_line().px(8.).py(5.));
    } else if b.notice.is_some() {
        shell = shell.child(controls::notice(b, get, c));
    }
    if !b.active_blank() && active.is_some_and(|t| t.viewport != Viewport::Fit) {
        shell = shell.child(controls::viewport_bar(active.unwrap().viewport, get, c));
    }
    // Keep the page at the same tree path when the menu opens and closes.
    let layer = col().key("browser-page-layer").w_full().grow(1.).min_h(0.).instant_changes()
        .on_layout(move |s: &mut S, rect| get(s).panel_rect = Some(rect));
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    match b.panel {
        Some(Panel::Extensions) => return shell.child(layer.child(body).child(extensions::panel(b, get, c))),
        None => return shell.child(layer.child(body).children(extension_runtime::popup(b, get, c)).children(context::menu(b, get, c))),
        _ => {}
    }
    if b.panel == Some(Panel::Menu) {
        // Keep the controls opposite floating Mini Chat when possible.
        let menu_left = b.rect.zip(b.occluder()).is_some_and(|([px, _, pw, _], [mx, _, mw, _])| mx + mw / 2. > px + pw / 2.);
        let menu = controls::menu(b, get, c).role("dialog").label("Browser controls")
            .focus_return("browser-more").modal_tx(true, move |s: &mut S, tx| {
                get(s).dismiss_panel();
                tx.instant();
            });
        if cfg!(any(target_os = "linux", target_os = "macos")) {
            // Only native web views need a cutout. Rune composites Chromium
            // underneath the menu without another Show/resize command.
            let (left, right) = if menu_left { (Some(8.), None) } else { (None, Some(8.)) };
            let mut menu = menu.pin(left, Some(8.), right, None).raise();
            if !crate::browser_engine::chromium_requested() {
                menu = menu.on_layout(move |s: &mut S, rect| get(s).menu_rect = Some(rect));
            }
            shell.child(layer.child(body).child(menu))
        } else {
            let page = el().grow(1.).min_w(0.).h_full().child(body);
            let children = if menu_left { [menu, page] } else { [page, menu] };
            shell.child(row().w_full().grow(1.).min_h(0.).children(children))
        }
    } else {
        shell.child(layer.child(body))
    }
}

#[cfg(test)]
mod tests {
    use super::resolve;

    #[cfg(target_os = "linux")]
    #[test]
    fn nvidia_implicit_sync_defaults_only_for_native_wayland() {
        use super::{Capability, needs_nvidia_implicit_sync};

        assert!(needs_nvidia_implicit_sync(&Capability::NativeWindow, true, false));
        assert!(!needs_nvidia_implicit_sync(&Capability::NativeWindow, false, false));
        assert!(!needs_nvidia_implicit_sync(&Capability::NativeWindow, true, true));
        assert!(!needs_nvidia_implicit_sync(&Capability::Embedded, true, false));
        assert!(!needs_nvidia_implicit_sync(&Capability::Unsupported(String::new()), true, false));
    }
    use crate::browser_engine::allowed;

    #[test]
    fn long_page_names_and_hosts_fit_the_start_page_rows() {
        use super::{Browser, LivePage, library::Page, start_page};
        use crate::appearance::ThemeColors;
        use rune::{Env, Runtime};

        const HOST: &str = "an-extremely-long-project-preview-hostname-with-many-words.example.test";
        const TITLE: &str = "Sleeper - Fantasy Football, Basketball, Esports, and Daily Fantasy Sports";
        fn view(browser: &Browser, _: &mut rune::Cx<Browser>) -> rune::El {
            start_page(browser, |b| b, &[LivePage {
                title: format!("Active {TITLE}"), project: None, image: None,
                url: format!("https://live.{HOST}/"),
            }], &ThemeColors::new(true))
        }

        for width in [330., 510.] {
            let mut browser = Browser::new();
            browser.library.recent = vec![Page::new(&format!("https://recent.{HOST}/"), TITLE).unwrap()];
            browser.library.favorites = vec![Page::new(&format!("https://favorite.{HOST}/"), &format!("Favorite {TITLE}")).unwrap()];
            let mut rt = Runtime::new(browser, view, (width, 850.), Env::new(true, 1.));
            rt.frame(0.);
            let elements = rt.elements();
            for (label, host) in [
                (TITLE.to_owned(), format!("recent.{HOST}")),
                (format!("Favorite {TITLE}"), format!("favorite.{HOST}")),
                (format!("Active {TITLE}"), format!("live.{HOST}")),
            ] {
                let row = elements.iter().find(|e| e.role == "button" && e.label.as_deref() == Some(&label)).unwrap();
                for name in [&label, &host] {
                    let description = elements.iter().find(|e| e.text.as_deref() == Some(name)).unwrap();
                    let [x, _, w, h] = description.rect;
                    let [left, _, available, _] = row.rect;
                    assert!(w > 20. && x >= left && x + w <= left + available - 8.,
                            "{name} at {width}pt: text {x}..{}, row {left}..{}", x + w, left + available);
                    assert!(description.truncate, "{name} must elide rather than paint outside its box");
                    if width == 330. {
                        assert!(description.text_cut, "the long label should elide at a narrow width: {name}");
                    }
                    assert!(h < 24., "{name} should stay on one line");
                }
            }
            let favorite = elements.iter().find(|e| e.key.as_deref() == Some("browser-remove-favorite")).unwrap();
            assert!(favorite.rect[0] + favorite.rect[2] <= width - 20.);
        }
    }

    #[test]
    fn reopening_never_restores_sign_in_documents_popups_or_automation() {
        let mut b = super::Browser::new();
        for url in ["about:blank", "https://example.com/office.html", "https://example.com/oauth/callback",
                    "https://example.com/auth", "https://example.com/?code=abc", "https://example.com/#token"] {
            b.new_tab(url);
            b.close_tab(0);
        }
        for i in 0..4 {
            b.new_tab("https://example.com/");
            let tab = &mut b.tabs[0];
            match i {
                0 => tab.private_sign_in = true,
                1 => tab.opener = Some(tab.id),
                2 => tab.agent_disposable = true,
                _ => tab.extension_page = true,
            }
            b.close_tab(0);
        }
        b.open_project_artifact("Draft".into(), "Private document".into());
        b.close_tab(0);
        assert!(!b.reopen_after(None));
        for i in 0..22 {
            b.new_tab(&format!("https://example.com/{i}"));
            b.close_tab(0);
        }
        assert_eq!(b.closed_pages.len(), 20);
        b.new_tab("https://example.com/21");
        assert!(b.reopen_after(None));
        assert_eq!(b.tab().unwrap().url, "https://example.com/20");
    }

    #[test]
    fn opened_popups_follow_tab_ids_across_closes_and_engine_reset() {
        use super::{Browser, Event, next_tab_id};
        let mut browser = Browser::new();
        browser.new_tab("https://example.com/");
        let opener = browser.tab().unwrap().id;
        let first = next_tab_id();
        let second = next_tab_id();
        for id in [first, second] {
            browser.apply(Event::OpenTab { id, opener, url: "https://example.com/popup".into(), disposition: crate::browser_engine::Disposition::Active });
            assert!(browser.opened.contains(&id));
        }
        browser.apply(Event::CloseTab { id: first });
        assert!(!browser.opened.contains(&first));
        assert!(browser.opened.contains(&second));
        assert_eq!(browser.tab().unwrap().id, second);
        browser.generation = browser.generation.wrapping_add(1);
        browser.pump(false, None);
        assert!(browser.opened.is_empty());
        assert_eq!(browser.tab().unwrap().id, second);
    }

    #[test]
    fn switching_to_a_blank_tab_parks_the_previous_native_page() {
        use super::{Browser, Cmd, HOME};
        let mut browser = Browser::new();
        browser.new_tab(HOME);
        browser.new_tab("https://example.com");
        let web = browser.tab().unwrap().id;
        let visible = Some((web, [2, 8, 640, 480], [None; 4]));
        assert!(matches!(browser.presentation_change(visible), Some(Cmd::Show { id: Some(id), .. }) if id == web));
        browser.select(0);
        assert!(browser.active_blank());
        assert!(browser.shown.get().is_none());
        browser.select(1);
        assert!(matches!(browser.presentation_change(visible), Some(Cmd::Show { id: Some(id), .. }) if id == web));
        browser.new_tab(HOME);
        browser.close_tab(0);
        assert!(browser.active_blank());
        assert!(browser.shown.get().is_none());
    }

    #[test]
    fn chromium_accepts_input_on_a_visible_page_while_resources_are_loading() {
        let mut browser = super::Browser::new();
        browser.new_tab("https://example.com/");
        browser.drawn.set([0., 0., 640., 480.]);
        assert!(browser.tab().unwrap().loading);
        assert_eq!(browser.presentation_target(true).is_some(), crate::browser_engine::chromium_requested());
        assert!(browser.presentation_target(false).is_none());
    }

    #[test]
    fn cold_navigation_needs_both_a_webkit_commit_and_fresh_viewport_geometry() {
        use super::{Browser, Event, HOME};
        let mut browser = Browser::new();
        browser.new_tab(HOME);
        browser.drawn.set([700., 200., 600., 400.]);
        browser.navigate("https://example.com");
        let id = browser.tab().unwrap().id;
        browser.apply(Event::Url { id, url: HOME.into() });
        assert!(!browser.active_blank(), "an initial WebKit blank event cannot replace the destination");
        browser.apply(Event::Committed { id });
        assert!(browser.presentation_target(true).is_none(), "cold navigation must not use the last page’s rect");
        browser.layout([400., 80., 600., 400.], 1.);
        browser.drawn.set([400., 80., 600., 400.]);
        assert_eq!(browser.presentation_target(true).map(|(_, rect, _)| rect), Some([400, 80, 600, 400]));
        browser.park();
        assert!(browser.presentation_target(true).is_none());
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn app_popover_masks_only_overlap_as_the_native_viewport_resizes() {
        use super::{Browser, Cmd, Event};
        let mut browser = Browser::new();
        browser.new_tab("https://example.com");
        let id = browser.tab().unwrap().id;
        browser.apply(Event::Committed { id });
        browser.layout([400., 80., 600., 400.], 2.);
        browser.chrome_popup(Some([120., 45., 280., 200.]));
        let target = browser.presentation_target(true).unwrap();
        assert_eq!(target, (id, [800, 160, 1200, 800], [None; 4]));
        assert!(matches!(browser.presentation_change(Some(target)), Some(Cmd::Show { id: Some(_), .. })));
        browser.layout([380., 80., 650., 420.], 2.);
        let (id, rect, cuts) = browser.presentation_target(true).unwrap();
        assert_eq!(rect, [760, 160, 1300, 840]);
        assert_eq!(cuts[3], Some([0, 0, 40, 330]));
        assert!(matches!(browser.presentation_change(Some((id, rect, cuts))), Some(Cmd::Show { id: Some(_), .. })));
        browser.chrome_popup(None);
        assert_eq!(browser.presentation_target(true), Some((id, rect, [None; 4])));
    }

    #[test]
    fn address_entry_resolves_urls_hosts_and_searches() {
        assert_eq!(resolve("https://example.com/a"), "https://example.com/a");
        assert_eq!(resolve("example.com"), "https://example.com");
        assert_eq!(resolve("localhost:8765/x"), "http://localhost:8765/x");
        assert_eq!(resolve("demo.localhost:3000/path"), "http://demo.localhost:3000/path");
        assert_eq!(resolve("[::1]:8000"), "http://[::1]:8000");
        assert_eq!(resolve("localhost.example.org"), "https://localhost.example.org");
        assert_eq!(resolve("127.example.org"), "https://127.example.org");
        assert_eq!(resolve("127.0.0.1:8765/second.html"), "http://127.0.0.1:8765/second.html");
        assert_eq!(resolve("rust borrow checker"), "https://www.google.com/search?q=rust+borrow+checker");
        assert_eq!(resolve(""), "about:blank");
        assert_eq!(resolve("ABOUT:BLANK"), "about:blank");
        assert!(resolve("javascript:alert(1)").starts_with("https://www.google.com/search?q="));
    }

    #[test]
    fn address_entry_warns_for_explicit_non_web_addresses_without_leaving_the_page() {
        let mut browser = super::Browser::new();
        browser.new_tab("http://preview.example:43129/tot");
        for input in ["file:///tmp/fixture", "mailto:test@example.test", "example-app://settings",
            "user:password@example.test", "https://user:password@example.test/"] {
            browser.navigate(input);
            assert_eq!(browser.tab().unwrap().url, "http://preview.example:43129/tot");
            assert_eq!(browser.notice.as_deref(), Some("Tot didn’t open this address. Enter an HTTP or HTTPS address."));
        }
        browser.navigate("localhost:43129/next");
        assert_eq!(browser.tab().unwrap().url, "http://localhost:43129/next");
        assert!(browser.notice.is_none());
        browser.navigate("about:blank");
        assert!(browser.active_blank());
    }

    #[test]
    fn floating_chat_cutout_is_relative_and_keeps_the_full_viewport() {
        use super::cutout;
        let view = [14.5, 80.5, 700., 500.];
        assert_eq!(cutout(view, None, 2.), None);
        assert_eq!(cutout(view, Some([714.5, 83., 35., 30.]), 2.), None);
        assert_eq!(cutout(view, Some([690., 400., 40., 230.]), 2.), Some([1351, 639, 49, 361]));
    }

    #[test]
    fn floating_ui_cuts_the_page_along_its_cheapest_edge() {
        use super::uncovered;
        let view = [0., 44., 900., 600.];
        assert_eq!(uncovered(view, None), view);
        assert_eq!(uncovered(view, Some([1000., 0., 10., 10.])), view);
        // An expanded chat in the bottom-right corner leaves the page the columns to its left.
        assert_eq!(uncovered(view, Some([506., 174., 384., 460.])), [0., 44., 506., 600.]);
        // A compact chat at the bottom leaves the rows above it.
        assert_eq!(uncovered(view, Some([506., 530., 384., 104.])), [0., 44., 900., 486.]);
        assert_eq!(uncovered(view, Some([-1., 0., 1000., 1000.])), [0., 44., 0., 0.]);
    }

    #[test]
    fn web_content_only_navigates_http_and_blank() {
        assert!(allowed("https://example.com") && allowed("HTTP://x") && allowed("about:blank"));
        for url in ["file:///etc/passwd", "javascript:alert(1)", "tot://host", "data:text/html,x"] {
            assert!(!allowed(url), "{url}");
        }
    }

    #[test]
    fn an_annotation_capture_follows_in_page_routing_but_never_another_site() {
        use crate::browser_engine::same_capture_origin;
        assert!(same_capture_origin("http://localhost:5173/settings?tab=2", "http://localhost:5173/"));
        assert!(same_capture_origin("https://example.com/a#b", "https://example.com/c"));
        assert!(!same_capture_origin("https://example.org/", "https://example.com/"));
        assert!(!same_capture_origin("http://localhost:3000/", "http://localhost:5173/"));
        assert!(!same_capture_origin("http://example.com/", "https://example.com/"));
        assert!(!same_capture_origin("data:text/html,a", "data:text/html,b"));
        assert!(same_capture_origin("about:blank", "about:blank"));
    }

    #[test]
    fn native_browser_interaction_releases_composer_focus_without_changing_the_draft() {
        use super::{Event, Instant};
        use crate::tests::state;
        use rune::{Env, Key, KeyEvent, Mods, Runtime};
        let mut state = state("http://127.0.0.1:1", false);
        state.browser.new_tab("https://example.com");
        let tab = state.browser.tab().unwrap().id;
        state.editor.text = "keep my draft".to_owned();
        state.editor.set_caret(state.editor.text.len());
        let previous_input = Instant::now() - std::time::Duration::from_secs(1);
        let mut rt = Runtime::new(state, crate::view, (1100., 720.), Env::new(true, 1.));
        rt.frame(0.);
        rt.update(|_, tx| tx.focus("message", true));
        rt.frame(0.016);
        assert!(rt.state.editor.focused);
        rt.update(|s, tx| {
            s.browser.apply(Event::Failed { id: tab, error: "Background navigation failed".into() });
            s.browser.apply(Event::HumanInput { id: tab, at: previous_input });
            assert!(!s.browser.release_composer_focus(tx));
        });
        rt.frame(0.016);
        assert!(rt.state.editor.focused);
        rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Mods::default() });
        rt.frame(0.016);
        assert_eq!(rt.state.editor.text, "keep my draft ");
        rt.update(|s, tx| {
            s.browser.apply(Event::HumanInput { id: tab, at: Instant::now() });
            assert!(s.browser.release_composer_focus(tx));
        });
        rt.frame(0.016);
        assert!(!rt.state.editor.focused);
        assert_eq!(rt.state.editor.text, "keep my draft ");
    }

    #[test]
    fn native_browser_bookkeeping_does_not_request_a_chat_refresh() {
        use super::{Browser, Event};
        let mut browser = Browser::new();
        browser.new_tab("https://example.com");
        let id = browser.tab().unwrap().id;
        assert!(!browser.apply_events([
            Event::Url { id, url: "https://example.com".into() },
            Event::Loading { id, loading: true },
            Event::History { id, back: false, forward: false },
            Event::DeviceAction { request: 1, result: None },
        ]));
        assert!(browser.apply_events([
            Event::Title { id, title: "New page title".into() },
            Event::Loading { id, loading: false },
        ]));
        assert_eq!(browser.tab().unwrap().label(), "New page title");
        assert!(!browser.apply_events([
            Event::Title { id, title: "New page title".into() },
            Event::Loading { id, loading: false },
        ]));
    }

    #[test]
    fn private_sign_in_menu_keeps_the_page_and_disables_screenshot_sharing() {
        use super::{Browser, Event, Shortcut, ThemeColors, view};
        use rune::{Cx, El, Env, Runtime, Tx};

        fn surface(browser: &Browser, _: &mut Cx<Browser>) -> El {
            view(browser, |b| b, &[], &ThemeColors::new(true))
        }
        for width in [430., 820.] {
            let mut browser = Browser::new();
            browser.new_tab("https://sign-in.example/verify");
            let id = browser.tab().unwrap().id;
            browser.apply(Event::Committed { id });
            browser.apply(Event::Loading { id, loading: false });
            browser.set_annotation_target(Some(crate::Page::Main));
            let mut rt = Runtime::new(browser, surface, (width, 600.), Env::new(true, 1.));
            rt.frame(0.);
            for key in ["browser-more", "browser-private-sign-in"] {
                let [x, y, w, h] = rt.elements().iter()
                    .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
                rt.pointer_down(x + w / 2., y + h / 2.);
                rt.pointer_up(x + w / 2., y + h / 2.);
                rt.frame(1. / 60.);
            }
            assert_eq!(rt.state.tab().unwrap().id, id);
            assert!(rt.state.tab().unwrap().private_sign_in);
            assert!(rt.elements().iter().any(|el| el.text.as_deref()
                == Some("Sign in here. Agents can’t see this page.")));
            assert!(rt.elements().iter().any(|el| el.key.as_deref() == Some("browser-private-external")));
            assert!(rt.take_url_requests().is_empty());
            rt.state.shortcut(Shortcut::AttachScreenshot(Some(id)), &mut Tx::default());
            assert!(rt.state.annotation_pending.is_none());
            let [x, y, w, h] = rt.elements().iter()
                .find(|el| el.key.as_deref() == Some("browser-finish-sign-in")).unwrap().rect;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            rt.frame(1. / 60.);
            assert_eq!(rt.state.tab().unwrap().id, id);
            assert!(rt.state.tab().unwrap().shareable());
            assert!(!rt.state.tab().unwrap().bot_controlled());
        }
    }

    #[test]
    fn browser_screenshot_shortcut_attaches_to_the_current_chat_draft() {
        use super::{Browser, Event, Shortcut};
        use rune::{Key, KeyEvent, Mods, Tx};
        let mut browser = Browser::new();
        let target = crate::Page::Project("screenshot-project".into());
        browser.new_tab("https://example.com");
        let tab = browser.tab().unwrap().id;
        browser.set_annotation_target(Some(target.clone()));
        let mut tx = Tx::default();

        browser.shortcut(Shortcut::AttachScreenshot(Some(tab + 1)), &mut tx);
        assert!(browser.annotation_pending.is_none());
        let plain = Mods { cmd: true, ctrl: !cfg!(target_os = "macos"), ..Default::default() };
        assert!(!browser.on_key(&KeyEvent { key: Key::Command('s'), mods: plain }, &mut tx));
        let chord = KeyEvent { key: Key::Command('s'), mods: Mods { shift: true, ..plain } };
        assert!(browser.on_key(&chord, &mut tx));
        let request = browser.annotation_pending.as_ref().unwrap().request;
        // A native WebView event uses the same path and won't queue a duplicate in flight.
        browser.shortcut(Shortcut::AttachScreenshot(Some(tab)), &mut tx);
        assert_eq!(browser.annotation_pending.as_ref().unwrap().request, request);
        browser.set_annotation_target(Some(crate::Page::Main));
        browser.apply(Event::AnnotationImage { request, bytes: Ok(vec![1, 2]) });
        let (capture, bytes) = browser.take_annotation_image().unwrap();
        assert!(!browser.finish_annotation(&capture));
        assert_eq!((capture.target, bytes, capture.context), (target, vec![1, 2], String::new()));

        browser.set_annotation_target(None);
        browser.shortcut(Shortcut::AttachScreenshot(Some(tab)), &mut tx);
        assert!(browser.annotation_pending.is_none());
    }

    #[cfg(all(feature = "chromium", any(target_os = "macos", target_os = "linux")))]
    #[test]
    fn device_preview_preserves_page_size_and_drags_in_page_coordinates() {
        use super::{Browser, Cmd, Event, ThemeColors, Viewport, view};
        use rune::{Env, Runtime};

        let mut b = Browser::new();
        b.new_tab("https://example.com");
        let id = b.tab().unwrap().id;
        b.apply(Event::Committed { id });
        b.apply(Event::Loading { id, loading: false });
        let mut rt = Runtime::new(b, |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
            (500., 600.), Env::new(true, 1.));
        let rect = |rt: &Runtime<Browser>, key: &str| rt.elements().iter()
            .find(|el| el.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{key}")).rect;
        for size in [Viewport::Phone, Viewport::Tablet, Viewport::Desktop, Viewport::Custom(1600, 1000)] {
            let (width, height) = size.dimensions().unwrap();
            let active = rt.state.active;
            rt.state.tabs[active].viewport = size;
            rt.invalidate();
            rt.frame(0.);
            rt.frame(0.5);
            let [x, y, w, h] = rect(&rt, "browser-viewport");
            assert!(w > 100. && h > 100. && x >= 13. && y >= 13. && x + w <= 487. && y + h <= 587., "{x} {y} {w} {h}");
            assert!((w - h * width / height).abs() < 2., "{w} × {h}");
            rt.state.layout([x, y, w, h], 1.);
            let target = rt.state.presentation_target(true);
            assert!(matches!(rt.state.presentation_change(target),
                Some(Cmd::Show { viewport, .. }) if viewport == Some((width, height))));
        }
        let [x, y, w, h] = rect(&rt, "browser-resize-right");
        let (x, y) = (x + w / 2., y + h / 2.);
        rt.pointer_down(x, y);
        rt.pointer_move(x - 20., y);
        rt.frame(0.02);
        rt.pointer_up(x - 20., y);
        rt.frame(0.02);
        assert!(matches!(rt.state.tab().unwrap().viewport, Viewport::Custom(1462..=1468, 1000)));
        let [x, y, w, h] = rect(&rt, "browser-viewport-fit");
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(0.02);
        assert!(rt.state.tab().unwrap().viewport == Viewport::Fit);
        assert!(!rt.elements().iter().any(|el| el.key.as_deref() == Some("browser-resize-right")));
    }

    #[test]
    fn an_annotation_keeps_the_viewport_fixed_across_tool_changes_and_dismissal() {
        use super::{Browser, Event, Panel, view, ThemeColors};
        use rune::{Env, Runtime};

        for width in [360., 430., 820.] {
            let mut browser = Browser::new();
            browser.new_tab("https://example.com/article");
            let id = browser.tab().unwrap().id;
            browser.apply(Event::Committed { id });
            browser.apply(Event::Loading { id, loading: false });
            browser.set_annotation_target(Some(crate::Page::Main));
            let mut rt = Runtime::new(browser, |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
                (width, 600.), Env::new(true, 1.));
            let rect = |rt: &Runtime<Browser>, key: &str| rt.elements().iter()
                .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            rt.frame(0.);
            let page = rect(&rt, "browser-viewport");
            rt.state.panel = Some(Panel::Annotate);
            rt.invalidate();
            for key in ["annotate-Region", "annotate-Draw", "annotate-Element", "annotation-clear", "annotation-dismiss"] {
                rt.frame(0.);
                assert_eq!(rect(&rt, "browser-viewport"), page, "{key} at {width}");
                let [x, y, w, h] = rect(&rt, key);
                assert!(x >= 0. && x + w <= width && y + h <= page[1], "{key} at {width}");
                rt.pointer_down(x + w / 2., y + h / 2.);
                rt.pointer_up(x + w / 2., y + h / 2.);
                rt.frame(0.25);
                assert_eq!(rect(&rt, "browser-viewport"), page);
            }
            assert!(rt.state.panel.is_none());
        }
    }

    #[test]
    fn annotation_only_closes_when_the_current_capture_is_accepted() {
        let mut browser = super::Browser::new();
        browser.fixture_annotation(vec![1]);
        let (capture, _) = browser.take_annotation_image().unwrap();
        assert!(browser.panel == Some(super::Panel::Annotate));
        assert!(browser.finish_annotation(&capture));
        assert!(browser.panel.is_none());
        assert!(browser.annotation_comment.text.is_empty());
        assert!(browser.take_annotation_image().is_none());

        browser.fixture_annotation(vec![2]);
        let (capture, _) = browser.take_annotation_image().unwrap();
        browser.annotation_comment = super::TextEdit::new("Another comment");
        assert!(!browser.finish_annotation(&capture));
        assert!(browser.panel == Some(super::Panel::Annotate));
        browser.attach_annotation();
        let request = browser.annotation_pending.as_ref().unwrap().request;
        browser.apply(super::Event::AnnotationImage { request, bytes: Err("failed".into()) });
        assert!(browser.panel == Some(super::Panel::Annotate));
        assert!(browser.take_annotation_image().is_none());
    }

    #[test]
    fn an_annotation_waits_for_its_capture_and_keeps_the_original_draft() {
        use super::{Browser, Event};
        let mut browser = Browser::new();
        let original = crate::Page::Project("project-annotation".into());
        browser.annotation_pending = Some(super::PendingAnnotation { request: 7, tab: 5, from_panel: true, target: original.clone(), context: "Comment".into() });
        browser.set_annotation_target(Some(crate::Page::Main));
        browser.apply(Event::AnnotationImage { request: 8, bytes: Ok(vec![1]) });
        assert!(browser.take_annotation_image().is_none());
        browser.apply(Event::AnnotationImage { request: 7, bytes: Ok(vec![2, 3]) });
        let (capture, bytes) = browser.take_annotation_image().unwrap();
        assert_eq!((capture.target, bytes, capture.context), (original, vec![2, 3], "Comment".into()));
        assert!(browser.take_annotation_image().is_none());
    }
}

#[cfg(all(test, feature = "chromium", any(target_os = "linux", target_os = "macos")))]
pub(crate) fn scaled_page_input(engine: Engine, id: TabId) {
    use rune::{Runtime, Env};
    let mut b = Browser::new();
    b.insert_tab(id, "http://127.0.0.1/".into());
    b.engine = Some(engine);
    b.route_visible = true;
    b.tabs[0].viewport = Viewport::Desktop;
    b.tabs[0].committed = true;
    let mut rt = Runtime::new(b, |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
        (500., 600.), Env::new(true, 1.));
    rt.frame(0.);
    rt.frame(0.5);
    rt.state.present_drawn_frame(1.);
    let [x, y, w, h] = rt.state.native_rect();
    let (x, y) = (x + w * 930. / 1280., y + h * 360. / 800.);
    let start = Instant::now();
    while !rt.state.engine.as_ref().unwrap().chromium_surface(id).unwrap().latest()
        .is_some_and(|f| f.size == [1280,800]) {
        rt.state.poll_native_events(None);
        assert!(start.elapsed().as_secs() < 5, "waiting for {w} x {h}");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    rt.pointer_move(x, y);
    rt.frame(0.02);
    let clicked = Instant::now();
    for _ in 0..2 {
        rt.pointer_down(x, y);
        rt.frame(0.04);
        rt.pointer_up(x, y);
        rt.frame(0.06);
    }
    while rt.state.tabs[0].title != "Selected hello" {
        rt.state.poll_native_events(None);
        assert!(clicked.elapsed().as_secs() < 3, "selection: {}", rt.state.tabs[0].title);
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    eprintln!("Rune scaled selection: {:?}", clicked.elapsed());
    rt.state.close_tab(0);
    assert!(rt.state.engine.as_ref().unwrap().chromium_surface(id).is_none());
}
