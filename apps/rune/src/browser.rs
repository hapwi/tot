//! The Work area browser: tabs, history, address entry and shortcuts over native WebKit child
//! views placed inside the Rune window (see `browser_engine`).

use crate::browser_engine::{Cmd, Engine, Event, Shortcut, TabId, allowed};
use crate::icons;
use rune::{Color, El, Icon, Key, KeyEvent, TextEdit, TextStyle, Tx, el, icon, row, text, text_input};
use std::cell::RefCell;

pub(crate) const WAYLAND_REASON: &str = "The browser needs Tot to run on X11 (XWayland); Wayland can’t host an embedded web view.";
const HOME: &str = "about:blank";
const ADDRESS_KEY: &str = "browser-address";
const TAB: TextStyle = TextStyle::new(12., 500.).lh(16.);
const FIELD: TextStyle = TextStyle::new(13., 400.).lh(18.);
const NOTE: TextStyle = TextStyle::new(13., 400.).lh(19.);

const RELOAD: Icon = Icon {
    name: "browser-reload",
    view: 16.0,
    body: r#"<path d="M12.6 6.2A5 5 0 1 0 13 9.4M12.8 2.9V6.4H9.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const PLUS: Icon = Icon {
    name: "browser-plus",
    view: 16.0,
    body: r#"<path d="M8 3.5V12.5M3.5 8H12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Whether this process can embed the browser in its window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Capability {
    Embedded,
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
thread_local! { static DETACHED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

/// Embedding support given how this process was started.
pub fn capability() -> Capability {
    if cfg!(target_os = "macos") {
        return Capability::Embedded;
    }
    if cfg!(target_os = "linux") {
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
        let x11 = std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty());
        return if !wayland && x11 {
            Capability::Embedded
        } else {
            Capability::Unsupported(WAYLAND_REASON.into())
        };
    }
    Capability::Unsupported("The embedded browser runs on macOS and Linux.".into())
}

/// Linux: call first in `main`, while the process is single-threaded and before the Rune event
/// loop starts. When both displays exist it makes the Rune window an X11 one (XWayland) so
/// WebKitGTK can embed in it, and turns off WebKit's DMA-BUF renderer, which can't allocate GBM
/// buffers for a child of an XWayland window (pages render black). Returns the result.
pub fn prepare_process() -> Capability {
    #[cfg(target_os = "linux")]
    if std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty()) {
        // SAFETY: documented to run first in `main`, while the process is single-threaded.
        unsafe {
            if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                std::env::remove_var("WAYLAND_DISPLAY");
            }
            if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }
    capability()
}

pub(crate) struct Tab {
    pub id: TabId,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub back: bool,
    pub forward: bool,
}

pub struct Browser {
    pub(crate) tabs: Vec<Tab>,
    pub(crate) active: usize,
    pub address: TextEdit,
    pub error: Option<String>,
    engine: Option<Engine>,
    generation: u64,
    next_id: TabId,
    rect: Option<[f32; 4]>,
    scale: f32,
    shown: Option<(TabId, [i32; 4])>,
    visible: bool,
    opened: Vec<TabId>,
    pending_shortcut: Option<Shortcut>,
}

impl Default for Browser {
    fn default() -> Self {
        Self::new()
    }
}

/// Address-bar text to a URL: keeps http(s), adds https to host-like text, searches the rest.
pub(crate) fn resolve(input: &str) -> String {
    let t = input.trim();
    if t.is_empty() {
        return HOME.into();
    }
    if allowed(t) {
        return t.into();
    }
    let hostish = !t.contains(char::is_whitespace)
        && (t.contains('.') || t.starts_with("localhost") || t.contains(':'))
        && !t.contains("://");
    if hostish {
        let local = t.starts_with("localhost") || t.starts_with("127.") || t.starts_with("[::1]");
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
    format!("https://duckduckgo.com/?q={q}")
}

impl Browser {
    pub fn new() -> Self {
        Self {
            tabs: vec![],
            active: 0,
            address: TextEdit::new(""),
            error: None,
            engine: None,
            generation: 0,
            next_id: 1,
            rect: None,
            scale: 1.,
            shown: None,
            visible: false,
            opened: vec![],
            pending_shortcut: None,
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
        let url = self.tab().map(|t| t.url.clone()).unwrap_or_default();
        self.address = TextEdit::new(if url == HOME { "" } else { &url });
    }

    pub fn new_tab(&mut self, url: &str) {
        let id = self.next_id;
        self.next_id += 1;
        let url = resolve(url);
        self.tabs.push(Tab { id, url, title: String::new(), loading: true, back: false, forward: false });
        self.active = self.tabs.len() - 1;
        self.sync_address();
    }
    pub fn close_tab(&mut self, index: usize) {
        if index >= self.tabs.len() {
            return;
        }
        let tab = self.tabs.remove(index);
        self.opened.retain(|id| *id != tab.id);
        self.send(Cmd::Close { id: tab.id });
        if self.active > index || self.active >= self.tabs.len() {
            self.active = self.active.saturating_sub(1);
        }
        self.shown = None;
        self.sync_address();
    }
    pub fn select(&mut self, index: usize) {
        if index < self.tabs.len() && index != self.active {
            self.active = index;
            self.shown = None;
            self.sync_address();
        }
    }
    pub fn navigate(&mut self, input: &str) {
        let url = resolve(input);
        if self.tabs.is_empty() {
            return self.new_tab(&url);
        }
        let tab = &mut self.tabs[self.active];
        tab.url = url.clone();
        tab.loading = true;
        let id = tab.id;
        self.send(Cmd::Load { id, url });
        self.send(Cmd::Focus { id });
        self.sync_address();
    }
    fn on_active(&self, cmd: fn(TabId) -> Cmd) {
        if let Some(t) = self.tab() {
            self.send(cmd(t.id));
        }
    }
    pub fn back(&self) {
        self.on_active(|id| Cmd::Back { id });
    }
    pub fn forward(&self) {
        self.on_active(|id| Cmd::Forward { id });
    }
    pub fn reload(&self) {
        match self.tab() {
            Some(t) if t.loading => self.send(Cmd::Stop { id: t.id }),
            Some(t) => self.send(Cmd::Reload { id: t.id }),
            None => {}
        }
    }
    /// Element `[x, y, w, h]` in window points where the active page shows.
    pub fn layout(&mut self, rect: [f32; 4], scale: f32) {
        self.rect = Some(rect);
        self.scale = scale;
    }

    /// Runs from the app's `poll` on the UI thread. `visible` is whether the Work area route is
    /// on screen. Returns whether browser state changed.
    pub fn pump(&mut self, visible: bool, wake: Option<&rune::Waker>) -> bool {
        let mut changed = false;
        let (generation, window) = WINDOW.with(|w| w.borrow().clone());
        if generation != self.generation || DETACHED.with(|d| d.replace(false)) {
            self.generation = generation;
            self.engine = None;
            self.opened.clear();
            self.shown = None;
        }
        if visible && self.tabs.is_empty() {
            self.new_tab(HOME);
            changed = true;
        }
        if visible && self.engine.is_none() && !self.tabs.is_empty() {
            match (capability(), &window, wake) {
                (Capability::Unsupported(reason), ..) => {
                    changed |= self.error.as_ref() != Some(&reason);
                    self.error = Some(reason);
                }
                (Capability::Embedded, Some(window), Some(wake)) => {
                    match Engine::start(window, wake.clone()) {
                        Ok(engine) => {
                            self.engine = Some(engine);
                            self.error = None;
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
        for tab in &self.tabs {
            if !self.opened.contains(&tab.id) {
                self.send(Cmd::Open { id: tab.id, url: tab.url.clone() });
                self.opened.push(tab.id);
            }
        }
        let events = self.engine.as_ref().map(Engine::drain).unwrap_or_default();
        for event in events {
            changed = true;
            self.apply(event);
        }
        self.visible = visible;
        let target = match (visible, self.rect, self.tab()) {
            (true, Some([x, y, w, h]), Some(t)) if w >= 1. && h >= 1. => {
                let s = self.scale;
                Some((t.id, [(x * s).round() as i32, (y * s).round() as i32, (w * s).round() as i32, (h * s).round() as i32]))
            }
            _ => None,
        };
        if target != self.shown {
            match target {
                Some((id, rect)) => self.send(Cmd::Show { id: Some(id), rect }),
                None => self.send(Cmd::Show { id: None, rect: [0; 4] }),
            }
            self.shown = target;
        }
        changed
    }

    fn apply(&mut self, event: Event) {
        let active = self.tab().map(|t| t.id);
        fn find(tabs: &mut [Tab], id: TabId) -> Option<&mut Tab> {
            tabs.iter_mut().find(|t| t.id == id)
        }
        match event {
            Event::Url { id, url } => {
                if let Some(t) = find(&mut self.tabs, id) {
                    t.url = url;
                }
                self.error = None;
                if active == Some(id) {
                    self.sync_address();
                }
            }
            Event::Title { id, title } => {
                if let Some(t) = find(&mut self.tabs, id) {
                    t.title = title;
                }
            }
            Event::Loading { id, loading } => {
                if let Some(t) = find(&mut self.tabs, id) {
                    t.loading = loading;
                }
            }
            Event::History { id, back, forward } => {
                if let Some(t) = find(&mut self.tabs, id) {
                    (t.back, t.forward) = (back, forward);
                }
            }
            Event::OpenTab { url } => self.new_tab(&url),
            Event::Shortcut(s) => self.pending_shortcut = Some(s),
            Event::Failed { id, error } if active == Some(id) => self.error = Some(error),
            Event::Failed { .. } => {}
            Event::Stopped(error) => self.error = Some(error),
        }
    }

    /// Applies a shortcut; `tx` focuses the address field.
    pub(crate) fn shortcut(&mut self, s: Shortcut, tx: &mut Tx) {
        match s {
            Shortcut::Address => {
                self.send(Cmd::FocusParent);
                tx.focus(ADDRESS_KEY, true);
            }
            Shortcut::NewTab => {
                self.new_tab(HOME);
                self.send(Cmd::FocusParent);
                tx.focus(ADDRESS_KEY, true);
            }
            Shortcut::CloseTab => self.close_tab(self.active),
            Shortcut::Reload => self.reload(),
            Shortcut::Back => self.back(),
            Shortcut::Forward => self.forward(),
            Shortcut::NextTab if !self.tabs.is_empty() => self.select((self.active + 1) % self.tabs.len()),
            Shortcut::PreviousTab if !self.tabs.is_empty() => {
                self.select((self.active + self.tabs.len() - 1) % self.tabs.len())
            }
            _ => {}
        }
    }

    /// Shortcuts that arrived from inside web content (Linux), applied from `poll` with a `Tx`.
    pub fn take_shortcut(&mut self, tx: &mut Tx) -> bool {
        match self.pending_shortcut.take() {
            Some(s) => {
                self.shortcut(s, tx);
                true
            }
            None => false,
        }
    }

    /// App `on_key` while the Work area is shown; true when the key was a browser shortcut.
    pub fn on_key(&mut self, key: &KeyEvent, tx: &mut Tx) -> bool {
        let m = key.mods;
        let s = match &key.key {
            _ if key.is_command('l') => Shortcut::Address,
            _ if key.is_command('t') => Shortcut::NewTab,
            _ if key.is_command('w') => Shortcut::CloseTab,
            _ if key.is_command('r') => Shortcut::Reload,
            _ if key.is_command('[') => Shortcut::Back,
            _ if key.is_command(']') => Shortcut::Forward,
            Key::Left if m.alt && !m.cmd => Shortcut::Back,
            Key::Right if m.alt && !m.cmd => Shortcut::Forward,
            Key::Tab if m.ctrl && m.shift => Shortcut::PreviousTab,
            Key::Tab if m.ctrl => Shortcut::NextTab,
            _ => return false,
        };
        self.shortcut(s, tx);
        true
    }
}

/// Colors the host view passes in so the browser chrome matches its panel.
pub struct Palette {
    pub text: Color,
    pub muted: Color,
    pub field: Color,
    pub hover: Color,
    pub selected: Color,
    pub edge: Color,
}

fn button<S: 'static>(
    key: &str,
    label: &str,
    glyph: &'static Icon,
    enabled: bool,
    p: &Palette,
    press: impl Fn(&mut S) + 'static,
) -> El {
    let b = el()
        .key(key)
        .size(28., 28.)
        .center()
        .radius(7.)
        .role("button")
        .label(label)
        .help(label)
        .child(icon(glyph, 14.).color(if enabled { p.text } else { p.muted.alpha(0.5) }));
    if enabled { b.focusable(true).hover_fill(p.hover).on_press(press) } else { b }
}

/// Tabs, toolbar and the page viewport. `get` reaches the browser inside the app state.
pub fn view<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, p: &Palette) -> El {
    let mut tabs = row().key("browser-tabs").w_full().gap(4.).px(8.).pt(8.).items_center();
    for (i, t) in b.tabs.iter().enumerate() {
        let title = if !t.title.is_empty() {
            t.title.as_str()
        } else if t.url == HOME {
            "New tab"
        } else {
            t.url.as_str()
        };
        let selected = i == b.active;
        let mut tab = row()
            .key(&format!("browser-tab-{}", t.id))
            .min_w(0.)
            .max_w(220.)
            .shrink()
            .h(30.)
            .pl(10.)
            .pr(4.)
            .gap(6.)
            .items_center()
            .radius(8.)
            .role("tab")
            .label(title)
            .focusable(true)
            .on_press(move |s: &mut S| get(s).select(i))
            .child(text(title).font(TAB).color(if selected { p.text } else { p.muted }).single_line().grow(1.).shrink().min_w(0.))
            .child(
                el().size(20., 20.)
                    .center()
                    .radius(5.)
                    .role("button")
                    .label("Close tab")
                    .hover_fill(p.hover)
                    .on_press(move |s: &mut S| get(s).close_tab(i))
                    .child(icon(&icons::CLEAR, 10.).color(p.muted)),
            );
        tab = if selected { tab.fill(p.selected) } else { tab.hover_fill(p.hover) };
        tabs = tabs.child(tab);
    }
    tabs = tabs.child(button("browser-new-tab", "New tab", &PLUS, true, p, move |s: &mut S| get(s).new_tab(HOME)));

    let active = b.tab();
    let loading = active.is_some_and(|t| t.loading);
    let has = active.is_some();
    let toolbar = row()
        .key("browser-toolbar")
        .w_full()
        .px(8.)
        .py(6.)
        .gap(4.)
        .items_center()
        .child(button("browser-back", "Back", &icons::CHEVRON_LEFT, has && (cfg!(target_os = "macos") || active.is_some_and(|t| t.back)), p, move |s: &mut S| get(s).back()))
        .child(button("browser-forward", "Forward", &icons::CHEVRON_RIGHT, has && (cfg!(target_os = "macos") || active.is_some_and(|t| t.forward)), p, move |s: &mut S| get(s).forward()))
        .child(button("browser-reload", if loading { "Stop" } else { "Reload" }, if loading { &icons::CLEAR } else { &RELOAD }, has, p, move |s: &mut S| get(s).reload()))
        .child(
            row()
                .grow(1.)
                .min_w(0.)
                .h(30.)
                .px(10.)
                .items_center()
                .radius(8.)
                .fill(p.field)
                .border(1., p.edge)
                .child(
                    text_input(&b.address, FIELD)
                        .single_line()
                        .key(ADDRESS_KEY)
                        .grow(1.)
                        .min_w(0.)
                        .color(p.text)
                        .label("Address")
                        .placeholder("Search or enter address", p.muted)
                        .on_edit(move |s: &mut S| &mut get(s).address)
                        .on_focus_change(move |s: &mut S, focused, _| {
                            if focused {
                                get(s).send(Cmd::FocusParent);
                            }
                        })
                        .on_submit(move |s: &mut S, _| {
                            let b = get(s);
                            let input = b.address.text.clone();
                            b.navigate(&input);
                        }),
                ),
        );

    let mut viewport = el()
        .key("browser-viewport")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .border_sides([1., 0., 0., 0.], p.edge)
        .on_layout_tx(move |s: &mut S, rect, tx| {
            get(s).layout(rect, tx.scale());
        });
    if let Some(error) = &b.error {
        viewport = viewport.center().padding(24.).child(text(error).font(NOTE).color(p.muted));
    }

    rune::col()
        .key("browser")
        .w_full()
        .h_full()
        .min_h(0.)
        .child(tabs)
        .child(toolbar)
        .child(viewport)
}

#[cfg(test)]
mod tests {
    use super::resolve;
    use crate::browser_engine::allowed;

    #[test]
    fn address_entry_resolves_urls_hosts_and_searches() {
        assert_eq!(resolve("https://example.com/a"), "https://example.com/a");
        assert_eq!(resolve("example.com"), "https://example.com");
        assert_eq!(resolve("localhost:8765/x"), "http://localhost:8765/x");
        assert_eq!(resolve("127.0.0.1:8765/second.html"), "http://127.0.0.1:8765/second.html");
        assert_eq!(resolve("rust borrow checker"), "https://duckduckgo.com/?q=rust+borrow+checker");
        assert_eq!(resolve(""), "about:blank");
    }

    #[test]
    fn web_content_only_navigates_http_and_blank() {
        assert!(allowed("https://example.com") && allowed("HTTP://x") && allowed("about:blank"));
        for url in ["file:///etc/passwd", "javascript:alert(1)", "tot://host", "data:text/html,x"] {
            assert!(!allowed(url), "{url}");
        }
    }
}
