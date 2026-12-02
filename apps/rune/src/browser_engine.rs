//! System WebKit child views for the Work area browser.
//!
//! macOS: WKWebView subviews of the Rune window's content view, driven on the main thread.
//! Linux: WebKitGTK in an X11 child window of the Rune window, driven by a dedicated GTK
//! thread, so the Rune UI thread never pumps GTK. Embedding needs Rune on X11 (XWayland):
//! Wayland has no foreign child surfaces.
//!
//! Web content never receives Tot host credentials: no IPC handler, initialization script,
//! custom protocol or shared storage; only http(s) and about:blank navigate.

use std::sync::mpsc::{Receiver, Sender, channel};

pub(crate) type TabId = u64;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) enum Cmd {
    Open { id: TabId, url: String },
    Close { id: TabId },
    Load { id: TabId, url: String },
    Back { id: TabId },
    Forward { id: TabId },
    Reload { id: TabId },
    Stop { id: TabId },
    /// Show only `id` at `rect` (`[x, y, w, h]` physical pixels); `None` hides every tab.
    Show { id: Option<TabId>, rect: [i32; 4] },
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
    CloseTab,
    Reload,
    Back,
    Forward,
    NextTab,
    PreviousTab,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) enum Event {
    Url { id: TabId, url: String },
    Title { id: TabId, title: String },
    Loading { id: TabId, loading: bool },
    History { id: TabId, back: bool, forward: bool },
    OpenTab { url: String },
    Shortcut(Shortcut),
    Failed { id: TabId, error: String },
    /// The engine can't run; the browser shows why.
    Stopped(String),
}

pub(crate) fn allowed(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower == "about:blank"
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

pub(crate) struct Engine {
    events: Receiver<Event>,
    imp: imp::Engine,
}
impl Engine {
    pub(crate) fn start(parent: &rune::WindowHandle, wake: rune::Waker) -> Result<Self, String> {
        let (send, events) = channel();
        let imp = imp::Engine::start(parent, Outbox { send, wake })?;
        Ok(Self { events, imp })
    }
    pub(crate) fn send(&self, cmd: Cmd) {
        self.imp.send(cmd);
    }
    pub(crate) fn drain(&self) -> Vec<Event> {
        self.events.try_iter().collect()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn builder<'a>(base: wry::WebViewBuilder<'a>, id: TabId, url: &str, out: &Outbox) -> wry::WebViewBuilder<'a> {
    let (load, title, open, nav) = (out.clone(), out.clone(), out.clone(), out.clone());
    base
        .with_url(url)
        // Linux parks hidden views outside the window instead (see `Cmd::Show`).
        .with_visible(cfg!(target_os = "linux"))
        .with_devtools(false)
        .with_clipboard(true)
        .with_focused(false)
        .with_accept_first_mouse(true)
        .with_bounds(bounds(PARKED))
        .with_navigation_handler(move |url| {
            let ok = allowed(&url);
            if !ok {
                nav.post(Event::Failed { id, error: format!("Blocked navigation to {url}") });
            }
            ok
        })
        .with_on_page_load_handler(move |event, url| {
            let loading = matches!(event, wry::PageLoadEvent::Started);
            load.post(Event::Url { id, url });
            load.post(Event::Loading { id, loading });
        })
        .with_document_title_changed_handler(move |text| title.post(Event::Title { id, title: text }))
        .with_new_window_req_handler(move |url, _| {
            if allowed(&url) {
                open.post(Event::OpenTab { url });
            }
            wry::NewWindowResponse::Deny
        })
}

/// Outside any window: X11 clips a child there, so it stays mapped and keeps rendering state.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const PARKED: [i32; 4] = [-20000, -20000, 800, 600];

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn bounds([x, y, w, h]: [i32; 4]) -> wry::Rect {
    wry::Rect {
        position: wry::dpi::PhysicalPosition::new(x, y).into(),
        size: wry::dpi::PhysicalSize::new(w.max(1) as u32, h.max(1) as u32).into(),
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::{Cmd, Event, Outbox, PARKED, Shortcut, TabId, bounds, builder};
    use gtk::prelude::*;
    use raw_window_handle::{
        HandleError, HasWindowHandle, RawWindowHandle, WindowHandle, XlibWindowHandle,
    };
    use std::{
        cell::RefCell,
        collections::HashMap,
        sync::{Mutex, mpsc::{Receiver, Sender, channel}},
    };
    use webkit2gtk::WebViewExt;
    use wry::WebViewExtUnix;

    enum Msg {
        Attach(std::ffi::c_ulong, Outbox),
        Run(Cmd),
    }

    pub(super) struct Engine {
        gtk: Sender<Msg>,
        out: Outbox,
    }

    struct XParent(std::ffi::c_ulong);
    impl HasWindowHandle for XParent {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            let raw = RawWindowHandle::Xlib(XlibWindowHandle::new(self.0));
            // SAFETY: the Rune window outlives its web views: `on_window_released` drops the
            // engine, whose Shutdown destroys them, before the window goes.
            Ok(unsafe { WindowHandle::borrow_raw(raw) })
        }
    }

    /// Web views of the current Rune window.
    struct Thread {
        parent: XParent,
        out: Outbox,
        views: HashMap<TabId, wry::WebView>,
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
    fn gtk_thread() -> Result<Sender<Msg>, String> {
        let mut sender = SENDER.lock().map_err(|e| e.to_string())?;
        if let Some(s) = sender.as_ref() {
            return Ok(s.clone());
        }
        let (send, inbox) = channel();
        std::thread::Builder::new()
            .name("tot-browser-gtk".into())
            .spawn(move || {
                gtk::gdk::set_allowed_backends("x11");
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
            let window = parent.with_raw_handle(|raw| match raw.as_raw() {
                RawWindowHandle::Xlib(x) => Ok(x.window),
                RawWindowHandle::Xcb(x) => Ok(x.window.get() as std::ffi::c_ulong),
                RawWindowHandle::Wayland(_) => Err(crate::browser::WAYLAND_REASON.to_owned()),
                _ => Err("This window system can’t host an embedded browser.".to_owned()),
            })??;
            let engine = Self { gtk: gtk_thread()?, out: out.clone() };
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
                gtk::glib::MainContext::default().invoke(drain);
            } else {
                self.out.post(Event::Stopped("The browser engine (GTK on X11) couldn’t start.".into()));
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
                    Msg::Attach(window, out) => {
                        g.current = Some(Thread { parent: XParent(window), out, views: HashMap::new() })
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
        Some(match () {
            _ if ctrl && (v == k::l || v == k::L) => Shortcut::Address,
            _ if ctrl && (v == k::t || v == k::T) => Shortcut::NewTab,
            _ if ctrl && (v == k::w || v == k::W) => Shortcut::CloseTab,
            _ if (ctrl && (v == k::r || v == k::R)) || v == k::F5 => Shortcut::Reload,
            _ if ctrl && (v == k::Tab || v == k::ISO_Left_Tab) && shift => Shortcut::PreviousTab,
            _ if ctrl && v == k::ISO_Left_Tab => Shortcut::PreviousTab,
            _ if ctrl && v == k::Tab => Shortcut::NextTab,
            _ if alt && v == k::Left => Shortcut::Back,
            _ if alt && v == k::Right => Shortcut::Forward,
            _ => return None,
        })
    }

    fn apply(t: &mut Thread, context: &mut wry::WebContext, cmd: Cmd) {
        let gtk_view = |t: &Thread, id| t.views.get(&id).map(|v| v.webview());
        match cmd {
            Cmd::Open { id, url } => {
                let built = builder(wry::WebViewBuilder::new_with_web_context(context), id, &url, &t.out)
                    .build_as_child(&t.parent);
                match built {
                    Ok(view) => {
                        let gv = view.webview();
                        let out = t.out.clone();
                        gv.connect_uri_notify(move |v| {
                            if let Some(uri) = v.uri() {
                                out.post(Event::Url { id, url: uri.to_string() });
                            }
                            history(id, v, &out);
                        });
                        let out = t.out.clone();
                        gv.connect_load_changed(move |v, _| history(id, v, &out));
                        let out = t.out.clone();
                        gv.connect_key_press_event(move |_, key| match shortcut(key) {
                            Some(s) => {
                                out.post(Event::Shortcut(s));
                                gtk::glib::Propagation::Stop
                            }
                            None => gtk::glib::Propagation::Proceed,
                        });
                        t.views.insert(id, view);
                    }
                    Err(e) => t.out.post(Event::Failed { id, error: e.to_string() }),
                }
            }
            Cmd::Close { id } => {
                t.views.remove(&id);
            }
            Cmd::Load { id, url } => {
                if let Some(v) = t.views.get(&id) {
                    let _ = v.load_url(&url);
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
            Cmd::Reload { id } => {
                if let Some(v) = gtk_view(t, id) {
                    v.reload();
                }
            }
            Cmd::Stop { id } => {
                if let Some(v) = gtk_view(t, id) {
                    v.stop_loading();
                }
            }
            Cmd::Show { id, rect } => {
                // WebKitGTK views in X11 children don't reliably repaint after wry's
                // hide/show, so inactive ones stay mapped and move outside the window.
                for (tab, v) in &t.views {
                    let place = if Some(*tab) == id { rect } else { PARKED };
                    let _ = v.set_bounds(bounds(place));
                }
            }
            Cmd::Focus { id } => {
                if let Some(v) = t.views.get(&id) {
                    let _ = v.focus();
                }
            }
            Cmd::FocusParent => focus_parent(t.parent.0),
            Cmd::Shutdown => t.views.clear(),
        }
    }

    /// Return X input focus to the Rune toplevel so its text fields receive keys again.
    fn focus_parent(window: std::ffi::c_ulong) {
        let Some(display) = gtk::gdk::Display::default() else { return };
        let Ok(x11) = display.downcast::<gdkx11::X11Display>() else { return };
        let Ok(xlib) = x11_dl::xlib::Xlib::open() else { return };
        // SAFETY: GDK's own X connection, used on the GTK thread that owns it.
        unsafe {
            let raw = gdkx11::ffi::gdk_x11_display_get_xdisplay(x11.as_ptr().cast());
            (xlib.XSetInputFocus)(raw.cast(), window, x11_dl::xlib::RevertToParent, x11_dl::xlib::CurrentTime);
            (xlib.XFlush)(raw.cast());
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{Cmd, Outbox, TabId, bounds, builder};
    use std::{cell::RefCell, collections::HashMap};

    pub(super) struct Engine {
        parent: rune::WindowHandle,
        out: Outbox,
        views: RefCell<HashMap<TabId, wry::WebView>>,
    }
    impl Engine {
        pub(super) fn start(parent: &rune::WindowHandle, out: Outbox) -> Result<Self, String> {
            parent.with_raw_handle(|_| ())?;
            Ok(Self { parent: parent.clone(), out, views: RefCell::default() })
        }
        pub(super) fn send(&self, cmd: Cmd) {
            let mut views = self.views.borrow_mut();
            let script = |id, js: &str| {
                if let Some(v) = views.get(&id) {
                    let _ = v.evaluate_script(js);
                }
            };
            match cmd {
                Cmd::Open { id, url } => {
                    let built = self
                        .parent
                        .with_raw_handle(|raw| builder(wry::WebViewBuilder::new(), id, &url, &self.out).build_as_child(&raw));
                    match built {
                        Ok(Ok(view)) => {
                            views.insert(id, view);
                        }
                        Ok(Err(e)) => self.out.post(super::Event::Failed { id, error: e.to_string() }),
                        Err(e) => self.out.post(super::Event::Failed { id, error: e }),
                    }
                }
                Cmd::Close { id } => {
                    views.remove(&id);
                }
                Cmd::Load { id, url } => {
                    if let Some(v) = views.get(&id) {
                        let _ = v.load_url(&url);
                    }
                }
                Cmd::Back { id } => script(id, "history.back()"),
                Cmd::Forward { id } => script(id, "history.forward()"),
                Cmd::Reload { id } => {
                    if let Some(v) = views.get(&id) {
                        let _ = v.reload();
                    }
                }
                Cmd::Stop { id } => script(id, "window.stop()"),
                Cmd::Show { id, rect } => {
                    for (tab, v) in views.iter() {
                        if Some(*tab) == id {
                            let _ = v.set_bounds(bounds(rect));
                            let _ = v.set_visible(true);
                        } else {
                            let _ = v.set_visible(false);
                        }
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
                Cmd::Shutdown => views.clear(),
            }
        }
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
