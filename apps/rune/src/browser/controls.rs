use super::{Browser, PendingAnnotation, FIELD, GLOBE, HEADING, META, NOTE, Page, ROW, ThemeColors, Tx, HOME, host_of};
use crate::browser_engine::{AnnotationMode, Cmd, SiteData, TabId, next_tab_id};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::browser_engine::PageAppearance;
#[cfg(target_os = "linux")]
use crate::browser_engine::passwords::{PasswordAction, https_origin};
use rune::{Cursor, El, Icon, Key, ScrollSpec, TextEdit, col, el, icon, row, text, text_input};

pub(super) const MORE: Icon = crate::hugeicons::MORE_HORIZONTAL;
const STAR: Icon = crate::hugeicons::STAR;
const STAR_FILLED: Icon = crate::hugeicons::STAR_FILLED;
const CLOSE: Icon = crate::hugeicons::CANCEL;
const CAMERA: Icon = crate::hugeicons::CAMERA;
const EXTERNAL: Icon = crate::hugeicons::EXTERNAL_LINK;

pub(super) const ZOOM: [f64; 11] = [0.5, 0.67, 0.8, 0.9, 1., 1.1, 1.25, 1.5, 1.75, 2., 3.];
pub(super) const DEFAULT_ZOOM: usize = 4;
const ANNOTATION_KEY: &str = "browser-annotation-comment";
const FIND_KEY: &str = "browser-find-field";
const FAVORITE_KEY: &str = "browser-favorite-name";
const WIDTH_KEY: &str = "browser-viewport-width";
const HEIGHT_KEY: &str = "browser-viewport-height";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Panel {
    Menu, Favorite, Find, Viewport, Annotate,
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    Extensions,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Viewport { Fit, Phone, Tablet, Desktop, Custom(u16, u16) }
impl Viewport {
    const ALL: [Self; 4] = [Self::Fit, Self::Phone, Self::Tablet, Self::Desktop];
    fn label(self) -> &'static str {
        match self { Self::Fit => "Fit", Self::Phone => "Phone", Self::Tablet => "Tablet", Self::Desktop => "Desktop", Self::Custom(..) => "Custom" }
    }
    pub fn dimensions(self) -> Option<(f32, f32)> {
        match self {
            Self::Fit => None,
            Self::Phone => Some((390., 844.)),
            Self::Tablet => Some((768., 1024.)),
            Self::Desktop => Some((1280., 800.)),
            Self::Custom(w, h) => Some((f32::from(w), f32::from(h))),
        }
    }
}

fn google_accounts(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("accounts.google.com") && url.port().is_none()
}

impl super::Tab {
    pub(super) fn remember_sign_in_site(&mut self) {
        let page = reqwest::Url::parse(&self.url).ok();
        if page.as_ref().is_some_and(google_accounts) { return; }
        self.last_site_origin = page.filter(|url| self.artifact.is_none() && self.error.is_none()
            && url.scheme() == "https" && url.has_host() && url.username().is_empty() && url.password().is_none())
            .map(|url| url.origin().ascii_serialization());
    }
}

impl Browser {
    fn sign_in_page(&self) -> Option<(TabId, reqwest::Url)> {
        let tab = self.tab()?;
        let url = reqwest::Url::parse(&tab.url).ok()?;
        (tab.artifact.is_none() && tab.committed && !tab.loading && tab.error.is_none()
            && !tab.floating && url.scheme() == "https"
            && url.has_host() && url.username().is_empty() && url.password().is_none())
            .then_some((tab.id, url))
    }
    fn external_sign_in(&self) -> Option<(TabId, String)> {
        let (id, url) = self.sign_in_page()?;
        let origin = if google_accounts(&url) {
            self.tab()?.last_site_origin.clone()?
        } else {
            url.origin().ascii_serialization()
        };
        Some((id, origin))
    }
    fn private_sign_in_target(&self) -> Option<TabId> {
        if !self.tab()?.shareable() { return None; }
        self.sign_in_page().map(|(id, _)| id)
    }
    fn begin_private_sign_in(&mut self) {
        let Some(id) = self.private_sign_in_target() else { return; };
        self.dismiss_panel();
        self.privatize_sign_in(id);
        self.send(Cmd::Focus { id });
    }
    #[cfg(target_os = "linux")]
    fn password_target(&self) -> Option<(TabId, reqwest::Url)> {
        if crate::gtk_host::selected() || super::capability() == super::Capability::NativeWindow {
            return None;
        }
        let tab = self.tab()?;
        let page = reqwest::Url::parse(&tab.url).ok()?;
        https_origin(&page)?;
        (tab.private_sign_in && tab.committed && !tab.loading && tab.error.is_none() &&
            !tab.floating && !tab.bot_controlled()).then_some((tab.id, page))
    }
    #[cfg(target_os = "linux")]
    fn password_action(&mut self, action: PasswordAction) {
        let Some((id, page)) = self.password_target() else { return; };
        self.dismiss_panel();
        self.send(Cmd::Password { id, page, action });
    }
    pub(super) fn current_page(&self) -> Option<Page> {
        let tab = self.tab().filter(|t| t.shareable())?;
        Page::new(&tab.url, &tab.title)
    }
    pub(super) fn save_library(&mut self) {
        if let Err(error) = self.library.save() {
            self.notice = Some(format!("Browser history and favorites couldn’t be saved. {error}"));
        }
    }
    pub(super) fn dismiss_panel(&mut self) {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if self.panel == Some(Panel::Extensions) {
            self.dismiss_extensions();
        }
        if self.panel == Some(Panel::Find) {
            self.on_active(|id| Cmd::Find { id, query: String::new(), backwards: false });
            self.find_query.clear();
            self.find_matches = None;
        }
        if self.panel == Some(Panel::Annotate) {
            if let Some(pending) = &mut self.annotation_pending {
                pending.from_panel = false;
            }
            if let Some((capture, _)) = &mut self.annotation_image {
                capture.from_panel = false;
            }
            self.on_active(|id| Cmd::Annotate { id, mode: AnnotationMode::Off });
        }
        self.menu_rect = None;
        self.panel = None;
    }
    pub(super) fn toggle_menu(&mut self) {
        let open = self.panel != Some(Panel::Menu);
        self.dismiss_panel();
        self.send(Cmd::FocusParent);
        self.panel = open.then_some(Panel::Menu);
    }
    pub(super) fn open_favorite(&mut self, tx: &mut Tx) {
        let Some(page) = self.current_page() else { return };
        let name = self.library.favorites.iter().find(|item| item.url == page.url).map_or(&page.title, |item| &item.title);
        self.favorite_name = TextEdit::new(name);
        self.dismiss_panel();
        self.send(Cmd::FocusParent);
        self.panel = Some(Panel::Favorite);
        tx.focus(FAVORITE_KEY, true);
    }
    fn save_favorite(&mut self) {
        let Some(mut page) = self.current_page() else { return };
        let title = self.favorite_name.text.trim();
        if !title.is_empty() {
            page.title = title.chars().take(160).collect();
        }
        self.library.favorite(page);
        self.save_library();
        self.dismiss_panel();
    }
    fn remove_favorite(&mut self, url: &str) {
        self.library.remove(url);
        self.save_library();
    }
    pub(super) fn open_find(&mut self, tx: &mut Tx) {
        if !self.tab().is_some_and(|t| !t.blank()) { return }
        if !self.user_input(self.active) { return; }
        if self.panel != Some(Panel::Find) { self.dismiss_panel(); }
        self.send(Cmd::FocusParent);
        self.panel = Some(Panel::Find);
        tx.focus_when_shown(FIND_KEY, true);
    }
    fn annotation_address(&self) -> Option<String> {
        let mut url = reqwest::Url::parse(&self.current_page()?.url).ok()?;
        // Include the origin and path, never URL tokens in query parameters or fragments.
        url.set_query(None);
        url.set_fragment(None);
        Some(url.to_string())
    }
    fn begin_annotation(&mut self) {
        if self.current_page().is_none() || self.engine.is_none()
            || self.tab().is_some_and(|tab| tab.private_sign_in) { return; }
        if crate::browser_engine::chromium_requested() && !self.user_input(self.active) { return; }
        self.dismiss_panel();
        self.panel = Some(Panel::Annotate);
        self.annotation_comment = TextEdit::new("");
        self.annotation_tool(AnnotationMode::Element);
    }
    fn annotation_tool(&mut self, mode: AnnotationMode) {
        if mode != AnnotationMode::Clear { self.annotation_mode = mode; }
        self.on_active(|id| Cmd::Annotate { id, mode });
    }
    pub(super) fn attach_annotation(&mut self) {
        if self.annotation_pending.is_some() { return; }
        let (Some(target), Some(tab)) = (self.annotation_target.clone(), self.tab()) else { return; };
        if tab.private_sign_in { return; }
        let (id, url) = (tab.id, tab.url.clone());
        let request = next_tab_id();
        // Keep the composer draft clean like T3 Code: only carry an explicit annotation comment,
        // never prepend boilerplate "Browser annotation from <url>" text into the user's message.
        let context: String = if self.panel == Some(Panel::Annotate) {
            self.annotation_comment.text.trim().chars().take(2000).collect()
        } else {
            String::new()
        };
        self.annotation_pending = Some(PendingAnnotation { request, tab: id, target, context, from_panel: self.panel == Some(Panel::Annotate) });
        self.send(Cmd::AttachAnnotation { id, url, request });
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(super) fn poll_find(&mut self) -> bool {
        if self.panel != Some(Panel::Find) { return false; }
        let next = self.tab().and_then(|t| self.engine.as_ref()?.chromium.as_ref()?.find_matches(t.id, &self.find_query));
        if self.find_matches == next { return false; }
        self.find_matches = next;
        true
    }
    pub(super) fn find(&mut self, backwards: bool) {
        if let Some(id) = self.tab().filter(|t| !t.bot_controlled()).map(|t| t.id) {
            if self.find_query != self.find_text.text { self.find_matches = None; }
            self.find_query = self.find_text.text.clone();
            self.send(Cmd::Find { id, query: self.find_query.clone(), backwards });
        }
    }
    pub(super) fn adjust_zoom(&mut self, delta: isize) {
        if let Some(tab) = self.tab() {
            self.set_zoom(tab.zoom.saturating_add_signed(delta).min(ZOOM.len() - 1));
        }
    }
    pub(super) fn set_zoom(&mut self, zoom: usize) {
        if !self.can_navigate() { return; }
        if let Some(tab) = self.tabs.get_mut(self.active).filter(|tab| !tab.blank()) {
            tab.zoom = zoom;
            let id = tab.id;
            self.send(Cmd::Zoom { id, factor: ZOOM[zoom] });
        }
    }
    fn set_viewport(&mut self, viewport: Viewport) {
        if let Some(tab) = self.tabs.get_mut(self.active) {
            tab.viewport = viewport;
        }
    }
    fn open_custom_viewport(&mut self, tx: &mut Tx) {
        let size = self.tab().and_then(|tab| tab.viewport.dimensions())
            .or_else(|| self.rect.map(|[_, _, w, h]| (w, h))).unwrap_or((1024., 768.));
        self.viewport_width = TextEdit::new(format!("{:.0}", size.0));
        self.viewport_height = TextEdit::new(format!("{:.0}", size.1));
        self.panel = Some(Panel::Viewport);
        tx.focus(WIDTH_KEY, true);
    }
    fn save_custom_viewport(&mut self) {
        let (Ok(w), Ok(h)) = (self.viewport_width.text.trim().parse::<u16>(), self.viewport_height.text.trim().parse::<u16>()) else {
            self.notice = Some("Enter valid width and height in pixels.".into());
            return;
        };
        if !(100..=3840).contains(&w) || !(100..=3840).contains(&h) {
            self.notice = Some("Preview dimensions must be between 100 and 3840 pixels.".into());
            return;
        }
        self.notice = None;
        self.set_viewport(Viewport::Custom(w, h));
        self.dismiss_panel();
    }
    #[cfg(target_os = "macos")]
    fn set_appearance(&mut self, appearance: PageAppearance) {
        if let Some(tab) = self.tabs.get_mut(self.active) {
            tab.appearance = appearance;
            let id = tab.id;
            self.send(Cmd::Appearance { id, appearance });
        }
    }
    #[cfg(target_os = "linux")]
    fn set_appearance(&mut self, appearance: PageAppearance) {
        self.library.appearance = appearance;
        self.save_library();
        self.send(Cmd::Appearance { id: 0, appearance });
    }
    pub(super) fn apply_blocker(&self, reload: Option<TabId>) {
        self.send(Cmd::AdBlocking {
            enabled: !self.library.disable_ad_blocking,
            sites: self.library.allow_ads_on.clone(),
            reload,
        });
    }
    fn toggle_blocker(&mut self) {
        self.library.disable_ad_blocking = !self.library.disable_ad_blocking;
        self.save_library();
        self.apply_blocker(self.tab().filter(|tab| !tab.blank()).map(|tab| tab.id));
        self.dismiss_panel();
    }
    fn toggle_site_blocker(&mut self) {
        let Some(tab) = self.tab() else { return };
        let Some(host) = super::library::site_host(&tab.url) else { return };
        let id = tab.id;
        let list = &mut self.library.allow_ads_on;
        let position = list.binary_search(&host);
        match position {
            Ok(index) => { list.remove(index); }
            Err(index) if list.len() < super::library::SITE_LIMIT => list.insert(index, host),
            Err(_) => {
                self.notice = Some("Remove a site exception before adding another one.".into());
                self.dismiss_panel();
                return;
            }
        }
        self.save_library();
        self.apply_blocker(Some(id));
        self.dismiss_panel();
    }
    fn clear_site(&mut self, kind: SiteData) {
        let Some(tab) = self.tab() else { return };
        let Ok(url) = reqwest::Url::parse(&tab.url) else { return };
        let Some(host) = url.host_str().map(str::to_owned) else { return };
        self.send(Cmd::ClearSiteData { id: tab.id, host, kind });
        self.dismiss_panel();
    }
    pub(super) fn retry(&mut self) {
        if let Some(tab) = self.tabs.get_mut(self.active) {
            tab.error = None;
        }
        self.reload();
    }
}

pub(super) fn button<S: 'static>(key: &str, label: &str, enabled: bool, c: &ThemeColors, action: impl Fn(&mut S, &mut Tx) + 'static) -> El {
    let base = row().key(key).min_h(28.).px(8.).items_center().radius(7.).continuous_corners()
        .role("button").label(label).child(text(label).font(FIELD).color(if enabled { c.text } else { c.muted.alpha(0.5) }).single_line());
    if enabled { base.cursor(Cursor::Pointer).focusable(true).hover_fill(c.well_hover).on_press_tx(action) } else { base }
}

pub(super) fn favorite_button<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let filled = b.tab().is_some_and(|t| b.library.favorites.iter().any(|p| p.url == t.url));
    let (label, glyph) = if filled { ("Edit favorite", &STAR_FILLED) } else { ("Add favorite", &STAR) };
    el().key("browser-favorite-toggle").size(24., 24.).center().radius(7.).child(icon(glyph, 14.).color(c.secondary))
        .role("button").label(label).help(label).cursor(Cursor::Pointer).hover_fill(c.well_hover).focusable(true)
        .on_press_tx(move |s: &mut S, tx| get(s).open_favorite(tx))
}

pub(super) fn compact_toolbar(b: &Browser) -> bool {
    crate::browser_engine::chromium_requested()
        && b.panel_rect.is_some_and(|r| r[2] < if b.device_control_label().is_some() { 520. } else { 420. })
}

pub(super) fn page_actions<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> impl IntoIterator<Item = El> {
    b.current_page().map(|page| {
        let private = b.tab().is_some_and(|tab| tab.private_sign_in);
        let google = reqwest::Url::parse(&page.url).is_ok_and(|url| google_accounts(&url));
        let external = el().key("browser-toolbar-external").size(28., 28.).center().radius(8.).continuous_corners()
            .role("button").label("Open externally").help("Open externally").cursor(Cursor::Pointer).focusable(true)
            .hover_fill(c.well_hover).child(icon(&EXTERNAL, 15.).color(c.secondary))
            .on_press_tx(move |s: &mut S, tx| {
                if get(s).tab().is_some_and(|tab| tab.private_sign_in) { return; }
                if let Err(error) = tx.open_url(&page.url) { get(s).notice = Some(error.to_string()); }
            });
        let ready = !private && b.tab().is_some_and(|tab| tab.error.is_none());
        [super::tool("browser-toolbar-annotate", "Annotate page", &crate::icons::ANNOTATE, ready, c,
             move |s: &mut S| get(s).begin_annotation()),
         super::tool("browser-toolbar-screenshot", "Attach screenshot to draft", &CAMERA,
             ready && b.annotation_target.is_some() && b.annotation_pending.is_none(), c,
             move |s: &mut S| get(s).attach_annotation())].into_iter().chain((!private && !google).then_some(external))
    }).into_iter().flatten()
}

fn page_row<S: 'static>(page: &Page, removable: bool, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let url = page.url.clone();
    let open = url.clone();
    let label = if removable { format!("Remove {} from favorites", page.title) } else { String::new() };
    row().key(&url).w_full().min_h(42.).items_center().gap(4.).pr(4.)
        .child(row().grow(1.).min_w(0.).min_h(40.).gap(10.).px(9.).items_center().radius(8.).continuous_corners()
            .role("button").label(&page.title).help(&url).focusable(true).cursor(Cursor::Pointer).hover_fill(c.well_hover)
            .on_press(move |s: &mut S| get(s).navigate(&open))
            .child(icon(if removable { &STAR_FILLED } else { &GLOBE }, 14.).color(c.muted))
            .child(page_identity(&page.title, &page.url, c)))
        .children(removable.then(|| super::tool("browser-remove-favorite", &label, &CLOSE, true, c, move |s: &mut S| get(s).remove_favorite(&url))))
}

pub(super) fn page_identity(title: &str, url: &str, c: &ThemeColors) -> El {
    col().grow(1.).shrink().min_w(0.)
        .child(text(title).font(ROW).color(c.text).w_full().truncate())
        .child(text(host_of(url)).font(META).color(c.muted).w_full().truncate_middle())
}

fn page_list<S: 'static>(id: &str, title: &str, pages: &[Page], removable: bool, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    col().key(id).w_full().gap(8.)
        .child(text(title).font(HEADING).color(c.secondary).px(4.))
        .child(col().w_full().gap(1.).padding(4.).radius(12.).continuous_corners().fill(c.well)
            .children(pages.iter().map(|page| page_row(page, removable, get, c))))
}

pub(super) fn favorites<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    page_list("browser-favorites", "Favorites", &b.library.favorites, true, get, c)
}

pub(super) fn recent<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    page_list("browser-recent", "Recent pages", &b.library.recent, false, get, c)
}

fn bar(c: &ThemeColors) -> El {
    row().w_full().min_h(34.).px(8.).py(3.).gap(4.).items_center().border_sides([0., 0., 1., 0.], c.edge_soft)
}

/// A tool sheet under the toolbar: rows of inset tracks and lifted controls that wrap when narrow.
fn sheet(key: &str, c: &ThemeColors) -> El {
    col().key(key).w_full().px(8.).pt(6.).pb(8.).gap(6.).border_sides([0., 0., 1., 0.], c.edge_soft)
}

fn sheet_row() -> El {
    row().w_full().gap(6.).items_center().flex_wrap()
}

/// A raised control resting on the toolbar, as the sidebar marks a lifted row.
fn lifted(node: El, enabled: bool, c: &ThemeColors) -> El {
    let shadow = if c.dark { 0.45 } else { 0.08 };
    let node = node.radius(8.).continuous_corners().fill(c.card).border_gradient(1., c.edge_top, c.edge);
    if enabled { node.shadow(1., 2., c.shadow.alpha(shadow)).hover_fill(c.well_hover).focus_fill(c.well_hover) } else { node }
}

pub(super) fn lifted_button<S: 'static>(key: &str, label: &str, enabled: bool, c: &ThemeColors, action: impl Fn(&mut S, &mut Tx) + 'static) -> El {
    let node = row().key(key).h(28.).px(10.).items_center().justify_center().role("button").label(label)
        .child(text(label).font(FIELD).color(if enabled { c.text } else { c.muted.alpha(0.6) }).single_line());
    let node = lifted(node, enabled, c).disabled(!enabled);
    if enabled { node.cursor(Cursor::Pointer).focusable(true).on_press_tx(action) } else { node }
}

fn lifted_icon<S: 'static>(key: &str, label: &str, glyph: &'static Icon, c: &ThemeColors, action: impl Fn(&mut S) + 'static) -> El {
    lifted(el().key(key).size(28., 28.).center().role("button").label(label).help(label)
        .cursor(Cursor::Pointer).focusable(true).on_press(action)
        .child(icon(glyph, 14.).color(c.secondary)), true, c)
}

/// The accent action of a sheet (Attach, Save).
pub(super) fn primary<S: 'static>(key: &str, label: &str, enabled: bool, c: &ThemeColors, action: impl Fn(&mut S, &mut Tx) + 'static) -> El {
    let node = row().key(key).h(28.).px(12.).items_center().justify_center().radius(8.).continuous_corners()
        .role("button").label(label).disabled(!enabled)
        .fill(if enabled { c.action } else { c.pill })
        .border_gradient(1., if enabled { c.action_top } else { c.edge_soft }, if enabled { c.action } else { c.edge })
        .child(text(label).font(ROW).color(if enabled { c.on_action } else { c.muted }).single_line());
    if enabled { node.cursor(Cursor::Pointer).focusable(true).on_press_tx(action) } else { node }
}

/// An inset, editable single-line field.
pub(super) fn inset_field(input: El, c: &ThemeColors) -> El {
    crate::desktop_surfaces::ui::well_box(row().h(30.).px(10.).items_center().grow(1.).shrink().min_w(140.).child(input), c, 8.)
}

/// One recessed track holding mutually exclusive tools; the chosen one is lifted in it.
fn tool_track<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let shadow = if c.dark { 0.45 } else { 0.08 };
    row().key("annotation-tools").role("radiogroup").label("Annotation tool").gap(2.).padding(2.).items_center()
        .radius(10.).continuous_corners().fill(c.well).border_gradient(1., c.well_top, c.well_rim)
        .children([
            (AnnotationMode::Element, "Element", &super::AGENT_POINTER, "Select an element"),
            (AnnotationMode::Region, "Region", &crate::hugeicons::SQUARE, "Outline a region"),
            (AnnotationMode::Draw, "Draw", &crate::icons::ANNOTATE, "Draw freely"),
        ].map(|(mode, label, glyph, hint)| {
            let selected = b.annotation_mode == mode;
            let node = row().key(format!("annotate-{label}")).size(28., 26.).center()
                .radius(7.).continuous_corners().role("radio").label(label).help(hint).checked(selected).focusable(true)
                .child(icon(glyph, 15.).color(if selected { c.text } else { c.secondary }))
                .on_press(move |s: &mut S| get(s).annotation_tool(mode));
            if selected {
                node.fill(c.active).border_gradient(1., c.edge_top, c.edge).shadow(1., 2., c.shadow.alpha(shadow))
            } else {
                node.cursor(Cursor::Pointer).hover_fill(c.well_hover).focus_fill(c.well_hover)
            }
        }))
}

pub(super) fn annotation_toolbar<S: 'static>(toolbar: El, b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let attachable = b.annotation_target.is_some() && b.annotation_pending.is_none();
    let attach_help = b.annotation_address().unwrap_or_default();
    let return_keyboard = move |s: &mut S| {
        #[cfg(target_os = "linux")]
        get(s).return_embedded_keyboard();
        #[cfg(not(target_os = "linux"))]
        let _ = s;
    };
    let comment = text_input(&b.annotation_comment, FIELD).single_line().key(ANNOTATION_KEY)
        .grow(1.).min_w(0.).color(c.text).label("Annotation comment")
        .placeholder("Comment", c.muted)
        .on_edit(move |s: &mut S| &mut get(s).annotation_comment)
        .on_focus_change(move |s: &mut S, focused, _| {
            if focused { return_keyboard(s); }
        })
        .on_any_press(move |s: &mut S, button, p, tx| {
            if button == rune::PointerButton::Primary && tx.focused() == Some(ANNOTATION_KEY)
                && p.x >= 0. && p.y >= 0. && p.x < p.w && p.y < p.h
            {
                return_keyboard(s);
            }
        })
        .on_submit(move |s: &mut S, _| get(s).attach_annotation());
    toolbar
        .child(tool_track(b, get, c))
        .child(super::tool("annotation-clear", "Clear marks", &crate::hugeicons::DELETE, true, c,
            move |s: &mut S| get(s).annotation_tool(AnnotationMode::Clear)))
        .child(inset_field(comment, c).min_w(0.))
        .child(super::tool("annotation-save", "Save image", &crate::hugeicons::DOWNLOAD, true, c,
            move |s: &mut S| get(s).on_active(|id| Cmd::Screenshot { id })))
        .child(primary("annotation-attach", if b.annotation_pending.is_some() { "Saving…" } else { "Attach" },
            attachable, c, move |s: &mut S, _| get(s).attach_annotation()).w(74.).help(format!("Attach to draft · {attach_help}")))
        .child(super::tool("annotation-dismiss", "Done annotating", &CLOSE, true, c, move |s: &mut S| get(s).dismiss_panel()))
}

pub(super) fn inline_panel<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let close = super::tool("browser-panel-close", "Close", &CLOSE, true, c, move |s: &mut S| get(s).dismiss_panel());
    if b.panel == Some(Panel::Favorite) {
        let existing = b.current_page().filter(|page| b.library.favorites.iter().any(|p| p.url == page.url));
        let host = b.current_page().map(|page| host_of(&page.url).to_owned()).unwrap_or_default();
        return sheet("browser-favorite-sheet", c)
            .child(row().w_full().gap(6.).items_center()
                .child(icon(if existing.is_some() { &STAR_FILLED } else { &STAR }, 14.).color(c.secondary))
                .child(text(if existing.is_some() { "Edit favorite" } else { "Add favorite" }).font(ROW).color(c.text).single_line())
                .child(text(&host).font(META).color(c.muted).grow(1.).min_w(0.).single_line())
                .child(lifted_icon("browser-favorite-dismiss", "Cancel", &CLOSE, c, move |s: &mut S| get(s).dismiss_panel())))
            .child(sheet_row()
                .child(inset_field(text_input(&b.favorite_name, FIELD).single_line().key(FAVORITE_KEY).grow(1.).min_w(0.).color(c.text)
                    .label("Favorite name").placeholder("Favorite name", c.muted).on_edit(move |s: &mut S| &mut get(s).favorite_name)
                    .on_submit(move |s: &mut S, _| get(s).save_favorite()), c))
                .children(existing.map(|page| lifted_button("browser-favorite-remove", "Remove", true, c, move |s: &mut S, _| {
                    get(s).remove_favorite(&page.url);
                    get(s).dismiss_panel();
                })))
                .child(primary("browser-favorite-save", "Save", true, c, move |s: &mut S, _| get(s).save_favorite())));
    }
    if b.panel == Some(Panel::Viewport) {
        return bar(c).child(text("Preview size").font(HEADING).color(c.muted))
            .child(text_input(&b.viewport_width, FIELD).single_line().key(WIDTH_KEY).w(60.).min_w(0.).color(c.text)
                .label("Width in pixels").on_edit(move |s: &mut S| &mut get(s).viewport_width)
                .on_submit(move |s: &mut S, _| get(s).save_custom_viewport()))
            .child(text("×").font(META).color(c.muted))
            .child(text_input(&b.viewport_height, FIELD).single_line().key(HEIGHT_KEY).w(60.).min_w(0.).color(c.text)
                .label("Height in pixels").on_edit(move |s: &mut S| &mut get(s).viewport_height)
                .on_submit(move |s: &mut S, _| get(s).save_custom_viewport()))
            .child(button("browser-viewport-apply", "Apply", true, c, move |s: &mut S, _| get(s).save_custom_viewport()))
            .child(el().grow(1.).min_w(0.)).child(close);
    }
    bar(c).child(text_input(&b.find_text, FIELD).single_line().key(FIND_KEY).grow(1.).min_w(0.).color(c.text)
        .label("Find in page").placeholder("Find in page", c.muted).on_edit(move |s: &mut S| &mut get(s).find_text)
        .on_key_preview(move |s: &mut S, ev, tx| {
            match ev.key {
                Key::Enter => get(s).find(ev.mods.shift),
                Key::Escape => {
                    get(s).dismiss_panel();
                    tx.focus("browser-viewport", false);
                }
                _ => return false,
            }
            true
        }))
        .children(b.find_matches.map(|(current, total)| {
            let label = if total == 0 { "No matches".into() } else { format!("{current} of {total}") };
            text(label).key("browser-find-matches").font(META).color(c.secondary).role("status").single_line()
        }))
        .child(button("browser-find-prev", "Previous", !b.find_text.text.is_empty(), c, move |s: &mut S, _| get(s).find(true)))
        .child(button("browser-find-next", "Next", !b.find_text.text.is_empty(), c, move |s: &mut S, _| get(s).find(false)))
        .child(close)
}

fn external_button<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors,
    key: &str, label: &str) -> Option<El> {
    let target = b.external_sign_in()?;
    let hint = format!("Open {} for passkeys or autofill. Your session stays in that browser.", target.1);
    Some(button(key, label, true, c, move |s: &mut S, tx| {
        if get(s).external_sign_in().as_ref() != Some(&target) { return; }
        get(s).dismiss_panel();
        if tx.open_url_then(&target.1, move |s: &mut S, result, _| {
            if result.is_err() { get(s).notice = Some("Couldn’t open your default browser.".into()); }
        }).is_err() {
            get(s).notice = Some("Couldn’t open your default browser.".into());
        }
    }).help(&hint))
}

pub(super) fn google_sign_in_help<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    if !b.tab()?.url.contains("/v3/signin/rejected") { return None; }
    let (_, page) = b.sign_in_page()?;
    if !google_accounts(&page) || page.path().trim_end_matches('/') != "/v3/signin/rejected" { return None; }
    let message = match b.external_sign_in() {
        Some((_, origin)) => format!("Google blocked sign-in here. Open {origin} in your default browser. You’ll stay signed in there only."),
        None => "Google blocked sign-in here. Open the original site in your default browser to use passkeys or autofill.".into(),
    };
    Some(bar(c).child(text(message).font(NOTE).color(c.secondary).grow(1.).min_w(0.).wrap().role("status"))
        .children(external_button(b, get, c, "browser-google-external", "Open site")))
}

pub(super) fn private_sign_in_status<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let parent = b.tab().and_then(|t| t.opener)
        .and_then(|id| b.tabs.iter().find(|t| t.id == id && t.private_sign_in));
    if parent.is_some() || b.tab().is_some_and(|t| t.extension_page) {
        let message = if b.tab().is_some_and(|t| t.url.starts_with("chrome-extension://")) {
            "Extension setup · Agents can’t see this tab."
        } else { "Private sign-in · Agents can’t see this tab." };
        return bar(c).child(text(message)
            .font(NOTE).color(c.secondary).grow(1.).min_w(0.).wrap().role("status"))
            .child(button("browser-return-to-opener", if parent.is_some() { "Close and return" } else { "Close tab" }, true, c,
                move |s: &mut S, _| {
                    let b = get(s);
                    b.close_tab(b.active);
                }));
    }
    let paused = b.tab().is_some_and(|tab| tab.binding.is_some());
    let google = b.sign_in_page().is_some_and(|(_, page)| google_accounts(&page));
    let message = if google { "Private tab. Agents can’t see this page." } else { "Sign in here. Agents can’t see this page." };
    bar(c).child(text(message)
        .font(NOTE).color(c.secondary).grow(1.).min_w(0.).wrap().role("status"))
        .children((!google).then(|| external_button(b, get, c, "browser-private-external", "Open in browser")).flatten())
        .child(button("browser-finish-sign-in", if paused { "Hand back to Tot" } else { "Done" },
            true, c, move |s: &mut S, _| get(s).finish_private_sign_in()))
}

pub(super) fn notice<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    bar(c).child(text(b.notice.as_deref().unwrap_or_default()).font(NOTE).color(c.secondary).grow(1.).min_w(0.).single_line())
        .child(super::tool("browser-notice-close", "Dismiss notice", &CLOSE, true, c, move |s: &mut S| get(s).notice = None))
}

fn resized(size: Viewport, dx: f32, dy: f32) -> Viewport {
    let Some((w, h)) = size.dimensions() else { return size };
    let dimension = |value: f32| value.round().clamp(100., 3840.) as u16;
    let (width, height) = (dimension(w + dx), dimension(h + dy));
    if (width as f32, height as f32) == (w, h) { size } else { Viewport::Custom(width, height) }
}

pub(super) fn device_frame<S: 'static>(
    tab: &super::Tab, page: El, width: f32, height: f32, get: fn(&mut S) -> &mut Browser, c: &ThemeColors,
) -> El {
    let id = tab.id;
    let mut frame = col().aspect_fit(width / height).max_w(width).max_h(height)
        .frame_motion(rune::Anim::INSTANT).child(page);
    if !tab.bot_controlled() {
        for (edge, x, y) in [
            ("left", -1., 0.), ("right", 1., 0.), ("top", 0., -1.), ("bottom", 0., 1.),
            ("top-left", -1., -1.), ("top-right", 1., -1.),
            ("bottom-left", -1., 1.), ("bottom-right", 1., 1.),
        ] {
            let (cursor, w, h) = if x == 0. { (Cursor::ResizeNs, 26., 3.) }
                else if y == 0. { (Cursor::ResizeEw, 3., 26.) }
                else if x == y { (Cursor::ResizeNwse, 5., 5.) }
                else { (Cursor::ResizeNesw, 5., 5.) };
            // Keep the hit area in the gutter, including the corners. Never cover page controls.
            let inset = |axis: f32| if axis > 0. { None } else if axis < 0. { Some(-14.) } else { Some(0.) };
            let mut handle = el().key(format!("browser-resize-{edge}"))
                .pin(inset(x), inset(y), inset(-x), inset(-y));
            if x != 0. { handle = handle.w(14.); }
            if y != 0. { handle = handle.h(14.); }
            frame = frame.child(handle.center().cursor(cursor).focusable(true)
                .role("separator").label(format!("Resize viewport {edge} with arrow keys"))
                .hover_fill(c.well_hover).radius(4.).frame_motion(rune::Anim::INSTANT)
                .child(el().size(w, h).radius(2.).fill(c.muted).inert())
                .on_drag(move |s: &mut S, d, _| {
                    let b = get(s);
                    let Some(tab) = b.tab().filter(|t| t.id == id && !t.bot_controlled()) else { return };
                    if d.phase == rune::Phase::Down {
                        let [_, _, w, h] = b.drawn.get();
                        let scale = (width / w.max(1.)).min(height / h.max(1.));
                        b.viewport_drag = Some((id, tab.viewport, scale));
                        return;
                    }
                    let Some((owner, original, scale)) = b.viewport_drag else { return };
                    if owner != id { return; }
                    if d.phase == rune::Phase::Up { b.viewport_drag = None; }
                    // The page stays centered. Use the initial scale throughout the gesture.
                    b.set_viewport(if d.cancelled() { original } else {
                        resized(original, 2. * scale * x * d.dx, 2. * scale * y * d.dy)
                    });
                })
                .on_key(move |s: &mut S, ev, _| {
                    let by = if ev.mods.shift { 10. } else { 1. };
                    let (dx, dy) = match ev.key {
                        rune::Key::Left if x != 0. => (-by * x, 0.),
                        rune::Key::Right if x != 0. => (by * x, 0.),
                        rune::Key::Up if y != 0. => (0., -by * y),
                        rune::Key::Down if y != 0. => (0., by * y),
                        _ => return false,
                    };
                    let b = get(s);
                    let Some(tab) = b.tab().filter(|t| t.id == id && !t.bot_controlled()) else { return false };
                    b.set_viewport(resized(tab.viewport, dx, dy));
                    true
                }));
        }
    }
    col().w_full().grow(1.).min_h(0.).center().fill(c.well).padding(14.).child(frame)
}

pub(super) fn viewport_bar<S: 'static>(viewport: Viewport, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let (width, height) = viewport.dimensions().unwrap_or_default();
    let suffix = if crate::browser_engine::chromium_requested() { "" } else { " max" };
    bar(c).child(text(format!("{} · {width:.0} × {height:.0}{suffix}", viewport.label())).font(META).color(c.muted).grow(1.).min_w(0.).single_line())
        .child(button("browser-viewport-fit", "Fit work area", true, c, move |s: &mut S, _| get(s).set_viewport(Viewport::Fit)))
}

#[cfg(target_os = "linux")]
fn password_buttons<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    if !b.tab().is_some_and(|tab| tab.private_sign_in) { return None; }
    let ready = b.password_target().is_some();
    Some(col().w_full().children([
        ("browser-password-fill", "Fill saved password", PasswordAction::Fill),
        ("browser-password-save", "Save password from this form", PasswordAction::Save),
        ("browser-password-forget", "Remove saved password", PasswordAction::Forget),
    ].map(|(key, label, action)| button(key, label, ready, c,
        move |s: &mut S, _| get(s).password_action(action)))))
}

fn menu_group(c: &ThemeColors) -> El {
    crate::desktop_surfaces::ui::well_box(col().w_full().padding(3.).gap(2.), c, 10.)
}

fn zoom_control<S: 'static>(zoom: usize, web: bool, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let step = |key: &str, glyph: &str, label: &str, enabled, delta| {
        lifted_button(key, glyph, enabled, c, move |s: &mut S, _| get(s).adjust_zoom(delta))
            .w(32.).px(0.).label(label).help(label)
    };
    let percent = format!("{:.0}%", ZOOM[zoom] * 100.);
    let reset = row().key("browser-zoom-reset").grow(1.).min_w(0.).h(28.).center()
        .radius(7.).continuous_corners().role("button").label(format!("Page zoom {percent}. Reset to 100%"))
        .disabled(!web || zoom == DEFAULT_ZOOM)
        .child(text(percent).font(FIELD).color(if web { c.text } else { c.muted }).single_line());
    let reset = if web && zoom != DEFAULT_ZOOM {
        reset.help("Reset zoom to 100%").focusable(true).cursor(Cursor::Pointer)
            .hover_fill(c.well_hover).on_press(move |s: &mut S| get(s).set_zoom(DEFAULT_ZOOM))
    } else { reset };
    let track = crate::desktop_surfaces::ui::well_box(row().w(126.).padding(3.).gap(3.).items_center()
        .child(step("browser-zoom-out", "−", "Zoom out", web && zoom > 0, -1))
        .child(reset)
        .child(step("browser-zoom-in", "+", "Zoom in", web && zoom + 1 < ZOOM.len(), 1)), c, 10.);
    row().w_full().px(2.).gap(6.).items_center()
        .child(text("Page zoom").font(ROW).color(c.text).grow(1.).min_w(0.).single_line())
        .child(track)
}

pub(super) fn menu<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    use crate::desktop_surfaces::ui::{card_box, lifted as selected_face, SECTION_TITLE};
    let web = b.current_page().is_some();
    let tab = b.tab();
    let zoom = tab.map_or(DEFAULT_ZOOM, |t| t.zoom);
    let viewport = tab.map_or(Viewport::Fit, |t| t.viewport);
    let floating = tab.is_some_and(|tab| tab.floating);
    let private = tab.is_some_and(|tab| tab.private_sign_in);
    let chromium = crate::browser_engine::chromium_requested();
    let site = tab.and_then(|tab| super::library::site_host(&tab.url));
    let bypassed = site.as_ref().is_some_and(|site| b.library.allow_ads_on.binary_search(site).is_ok());
    let header = |title: &str| text(title).font(HEADING).color(c.secondary).px(3.);
    let page_actions = menu_group(c)
        .children((web && compact_toolbar(b)).then(|| sheet_row().children(page_actions(b, get, c).into_iter().skip(1))))
        .children((web && !private).then(|| button("browser-private-sign-in", "Sign in privately",
            b.private_sign_in_target().is_some(), c, move |s: &mut S, _| get(s).begin_private_sign_in())))
        .child(button("browser-annotate", "Annotate page", web && !private && !floating && b.engine.is_some(), c,
            move |s: &mut S, _| get(s).begin_annotation()))
        .child(button("browser-copy-link", "Copy page address", web, c, move |s: &mut S, tx| {
            if let Some(page) = get(s).current_page() { tx.copy(page.url); }
            get(s).dismiss_panel();
        }))
        .child(button("browser-home", "Start page", web || private, c, move |s: &mut S, _| {
            get(s).dismiss_panel();
            get(s).navigate(HOME);
        }))
        .child(button("browser-menu-find", "Find in page", web || private, c,
            move |s: &mut S, tx| get(s).open_find(tx)));
    let preview = menu_group(c)
        .children(Viewport::ALL.into_iter().map(|size| {
            let title = if size == Viewport::Fit { "Fit work area" } else { size.label() };
            let dims = size.dimensions().map(|(w, h)| format!("{w:.0} × {h:.0}"));
            let selected = size == viewport;
            let label = dims.as_ref().map_or_else(|| title.to_owned(), |dims| format!("{title}, {dims}"));
            let node = row().key(format!("browser-viewport-{}", size.label())).min_h(30.).w_full()
                .px(8.).gap(7.).items_center().radius(7.).continuous_corners()
                .role("radio").label(&label).checked(selected).disabled(!web)
                .child(text(title).font(FIELD).color(if web { c.text } else { c.muted }).grow(1.).min_w(0.).truncate())
                .children(dims.map(|dims| text(dims).font(META).color(c.secondary).single_line()));
            let node = if selected { selected_face(node, c) } else { node.hover_fill(c.well_hover) };
            if web {
                node.focusable(true).cursor(Cursor::Pointer).on_press(move |s: &mut S| {
                    let browser = get(s);
                    browser.set_viewport(size);
                    browser.dismiss_panel();
                })
            } else { node }
        }))
        .child(button("browser-edit-custom-viewport", "Custom size…", web, c, move |s: &mut S, tx| get(s).open_custom_viewport(tx)))
        .role("radiogroup").label("Preview size");
    let mut content = col().key("browser-menu-scroll").w_full().grow(1.).min_h(0.).scroll(ScrollSpec::default())
        .child(col().w_full().gap(7.).pt(2.).pb(2.)
            .child(zoom_control(zoom, web, get, c))
            .child(header("Page actions"))
            .child(page_actions)
            .child(header("Preview size"))
            .child(preview));
    {
        let options = menu_group(c)
            .child(button("browser-float", if floating { "Return page to tab" } else { "Float page" },
                web && !private && b.engine.is_some(), c, move |s: &mut S, _| {
                    get(s).on_active(|id| Cmd::Float { id, active: !floating });
                    get(s).dismiss_panel();
                }))
            .child(button("browser-picture-in-picture", "Video picture-in-picture", web && !private && b.engine.is_some(), c, move |s: &mut S, _| {
                get(s).on_active(|id| Cmd::VideoPictureInPicture { id });
                get(s).dismiss_panel();
            }))
            .child(button("browser-float-current-video", "Float current video", web && !private && !floating && b.engine.is_some(), c, move |s: &mut S, _| {
                get(s).on_active(|id| Cmd::PrepareFloatVideo { id });
                get(s).dismiss_panel();
            }));

        let privacy = menu_group(c)
            .child(button("browser-block-ads", if b.library.disable_ad_blocking { "Block ads and trackers" } else { "Allow ads and trackers globally" },
                b.engine.is_some(), c, move |s: &mut S, _| get(s).toggle_blocker()))
            .children(site.as_ref().map(|host| {
                button("browser-site-allow-ads", if bypassed { "Remove this site exception" } else { "Allow ads on this site" },
                    b.engine.is_some() && (!b.library.disable_ad_blocking || bypassed), c,
                    move |s: &mut S, _| get(s).toggle_site_blocker()).help(host)
            }))
            .child(button("browser-clear-cookies", "Clear site cookies", web, c, move |s: &mut S, _| get(s).clear_site(SiteData::Cookies)))
            .child(button("browser-clear-cache", "Clear site cache", web, c, move |s: &mut S, _| get(s).clear_site(SiteData::Cache)));
        content = content.child(col().w_full().gap(7.).pt(7.)
            .child(header("Browser options")).child(options)
            .child(header("Privacy and site data")).child(privacy)
            .child(button("browser-devtools", if chromium { "Copy element selector" } else { "Developer tools" }, web && !private, c, move |s: &mut S, _| {
                get(s).on_active(|id| Cmd::DevTools { id });
                get(s).dismiss_panel();
            })));
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            #[cfg(target_os = "macos")]
            let appearance = tab.map_or(PageAppearance::System, |tab| tab.appearance);
            #[cfg(target_os = "linux")]
            let appearance = b.library.appearance;
            use crate::desktop_surfaces::ui::{segment, segment_track};
            content = content.child(col().w_full().gap(6.).pt(7.).child(header("Appearance"))
                .child(segment_track("browser-appearance", c).children(
                    [(PageAppearance::System, "System"), (PageAppearance::Light, "Light"), (PageAppearance::Dark, "Dark")]
                        .map(|(value, name)| segment(format!("browser-appearance-{name}"), name, value == appearance,
                            !web && !cfg!(target_os = "linux"), c, move |s: &mut S| get(s).set_appearance(value))))));
        }
    }
    let width = b.panel_rect.map_or(284., |r| (r[2] - 16.).clamp(0., 284.));
    let height = b.panel_rect.map_or(456., |r| (r[3] - 16.).clamp(0., 456.));
    let controls = col().key("browser-menu").w(width).h(height).padding(10.).gap(7.)
        .child(row().w_full().items_center().gap(4.)
            .child(text("Browser controls").font(SECTION_TITLE).color(c.text).grow(1.).min_w(0.).single_line())
            .child(super::tool("browser-menu-close", "Close browser controls", &CLOSE, true, c, move |s: &mut S| get(s).dismiss_panel())))
        .children(external_button(b, get, c, "browser-sign-in-external", "Open site in default browser"))
        .children({
            #[cfg(target_os = "linux")]
            { (!chromium).then(|| password_buttons(b, get, c)).flatten().map(|buttons| menu_group(c).child(buttons)) }
            #[cfg(not(target_os = "linux"))]
            { None::<El> }
        })
        .child(content)
        .child(button("browser-hard-reload", "Hard reload", web, c, move |s: &mut S, _| {
            get(s).on_active(|id| Cmd::Reload { id, hard: true });
            get(s).dismiss_panel();
        }));
    card_box(controls, c, 13.).fill(c.card.alpha(1.)).clip_rounded(13.)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_engine::Event;
    use rune::{Cx, Env, Runtime};

    fn surface(browser: &Browser, _: &mut Cx<Browser>) -> El {
        super::super::view(browser, |b| b, &[], &ThemeColors::new(true))
    }

    #[test]
    #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
    fn browser_menu_preserves_the_composited_page_on_every_frame() {
        let mut browser = Browser::new();
        browser.new_tab("https://example.test/");
        let id = browser.tab().unwrap().id;
        browser.apply(Event::Committed { id });
        browser.apply(Event::Loading { id, loading: false });
        let mut rt = Runtime::new(browser, surface, (580., 620.), Env::new(true, 1.));
        rt.frame(0.);
        let page = |rt: &Runtime<Browser>| {
            let mut pages = rt.elements().into_iter().filter(|el| el.key.as_deref() == Some("browser-viewport"));
            let page = pages.next().unwrap();
            assert!(pages.next().is_none() && !page.exiting);
            assert_eq!(page.opacity, 1.);
            (page.path, page.rect)
        };
        let initial = page(&rt);
        let target = rt.state.presentation_target(true).unwrap();
        for key in ["browser-more", "browser-menu-close"] {
            let [x, y, w, h] = rt.elements().iter().find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            for _ in 0..18 {
                rt.frame(1. / 60.);
                assert_eq!(page(&rt), initial);
                assert_eq!(rt.state.presentation_target(true), Some(target));
            }
            assert_eq!(rt.state.panel == Some(Panel::Menu), key == "browser-more");
        }
    }

    #[test]
    fn browser_menu_keeps_zoom_controls_open_and_dismisses_on_outside_click() {
        let mut browser = Browser::new();
        browser.new_tab("https://example.test/".into());
        browser.toggle_menu();
        let mut rt = Runtime::new(browser, surface, (580., 620.), Env::new(true, 1.));
        rt.frame(0.);
        let click = |rt: &mut Runtime<Browser>, key: &str| {
            let [x, y, w, h] = rt.elements().iter()
                .find(|item| item.key.as_deref() == Some(key)).unwrap().rect;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
        };
        for id in ["browser-menu-find", "browser-float", "browser-devtools", "browser-clear-cookies"] {
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some(id)), "{id}");
        }
        click(&mut rt, "browser-zoom-in");
        rt.frame(1. / 60.);
        assert_eq!(rt.state.tab().unwrap().zoom, DEFAULT_ZOOM + 1);
        assert!(rt.state.panel == Some(Panel::Menu));
        click(&mut rt, "browser-zoom-reset");
        rt.frame(2. / 60.);
        assert_eq!(rt.state.tab().unwrap().zoom, DEFAULT_ZOOM);
        rt.pointer_down(24., 240.);
        rt.pointer_up(24., 240.);
        rt.frame(3. / 60.);
        assert!(rt.state.panel.is_none());
        assert!(!rt.elements().iter().any(|item| item.key.as_deref() == Some("browser-menu")));
    }

    #[test]
    fn google_sign_in_uses_only_the_same_tabs_last_secure_site() {
        let mut browser = Browser::new();
        browser.new_tab("https://app.test/path?token=secret");
        let id = browser.tab().unwrap().id;
        browser.apply(Event::Committed { id });
        browser.apply(Event::Loading { id, loading: false });
        for url in ["https://accounts.google.com/o/oauth2/auth", "https://accounts.google.com/v3/signin/rejected"] {
            browser.apply(Event::Url { id, url: url.into() });
            browser.apply(Event::Committed { id });
            assert_eq!(browser.external_sign_in(), Some((id, "https://app.test".into())));
        }
        browser.apply(Event::Url { id, url: "http://unsafe.test/".into() });
        browser.apply(Event::Committed { id });
        browser.apply(Event::Url { id, url: "https://accounts.google.com/v3/signin/rejected".into() });
        browser.apply(Event::Committed { id });
        assert!(browser.external_sign_in().is_none());
    }

    #[test]
    fn google_rejection_offers_only_the_previous_https_origin_on_click() {
        let mut browser = Browser::new();
        browser.new_tab("https://example.test:8443/start?token=private");
        let id = browser.tab().unwrap().id;
        browser.apply(Event::Committed { id });
        browser.apply(Event::Loading { id, loading: false });
        browser.begin_private_sign_in();
        let popup = next_tab_id();
        let rejected = "https://accounts.google.com/v3/signin/rejected?redirect_uri=https://evil.test&state=secret";
        browser.apply(Event::OpenTab { id: popup, opener: id, disposition: crate::browser_engine::Disposition::Active, url: rejected.into() });
        browser.apply(Event::Committed { id: popup });
        browser.apply(Event::Loading { id: popup, loading: false });
        let mut rt = Runtime::new(browser, surface, (430., 600.), Env::new(true, 1.));
        rt.frame(0.);
        assert!(rt.take_url_requests().is_empty());
        let [x, y, w, h] = rt.elements().iter()
            .find(|el| el.key.as_deref() == Some("browser-google-external")).unwrap().rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
        assert_eq!(rt.take_url_requests(), ["https://example.test:8443"]);
        assert!(rt.state.tab().unwrap().private_sign_in);
        rt.state.new_tab(rejected);
        let id = rt.state.tab().unwrap().id;
        rt.state.apply(Event::Committed { id });
        rt.state.apply(Event::Loading { id, loading: false });
        assert!(rt.state.external_sign_in().is_none());
    }

    #[test]
    fn external_sign_in_opens_only_the_site_origin_from_a_human_action() {
        let mut browser = Browser::new();
        let url = "https://signin.example.test:8443/verify/fixture-secret?code=123456#state";
        browser.new_tab(url);
        let id = browser.tab().unwrap().id;
        assert!(browser.sign_in_page().is_none());
        browser.apply(Event::Committed { id });
        browser.apply(Event::Loading { id, loading: false });
        browser.begin_private_sign_in();
        browser.toggle_menu();
        let mut rt = Runtime::new(browser, surface, (430., 600.), Env::new(true, 1.));
        rt.frame(0.);
        assert!(rt.take_url_requests().is_empty(), "showing the menu must not launch a browser");
        assert!(!rt.elements().iter().any(|el| el.key.as_deref() == Some("browser-toolbar-external")));

        let [x, y, w, h] = rt.elements().iter()
            .find(|el| el.key.as_deref() == Some("browser-sign-in-external")).unwrap().rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
        assert_eq!(rt.take_url_requests(), ["https://signin.example.test:8443"]);
        assert_eq!(rt.state.tab().unwrap().url, url);
        assert!(rt.state.tab().unwrap().private_sign_in);

        for blocked in ["http://signin.example.test/", "https://user@signin.example.test/"] {
            rt.state.apply(Event::Url { id, url: blocked.into() });
            assert!(rt.state.sign_in_page().is_none());
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn password_menu_is_available_only_in_a_private_https_tab() {
        let keys = ["browser-password-fill", "browser-password-save", "browser-password-forget"];
        for width in [430., 820.] {
            let mut browser = Browser::new();
            browser.new_tab("https://signin.example.test/");
            let id = browser.tab().unwrap().id;
            browser.apply(Event::Committed { id });
            browser.apply(Event::Loading { id, loading: false });
            browser.toggle_menu();
            let mut rt = Runtime::new(browser, surface, (width, 600.), Env::new(true, 1.));
            rt.frame(0.);
            assert!(!rt.elements().iter().any(|e| e.key.as_deref().is_some_and(|k| keys.contains(&k))));

            rt.state.begin_private_sign_in();
            rt.state.toggle_menu();
            rt.frame(1. / 60.);
            if crate::browser_engine::chromium_requested() {
                // Chromium cannot access the isolated WebKit password world.
                assert!(!rt.elements().iter().any(|e| e.key.as_deref().is_some_and(|k| keys.contains(&k))));
                continue;
            }
            assert_eq!(rt.state.password_target().unwrap().0, id);
            for key in keys {
                let [x, y, w, h] = rt.elements().iter()
                    .find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
                assert!(x >= 0. && y >= 0. && w > 0. && h > 0. && x + w <= width && y + h <= 600.);
            }

            rt.state.apply(Event::Loading { id, loading: true });
            assert!(rt.state.password_target().is_none());
            rt.state.apply(Event::Url { id, url: "http://signin.example.test/".into() });
            rt.state.apply(Event::Loading { id, loading: false });
            assert!(rt.state.password_target().is_none());
        }
    }
}
