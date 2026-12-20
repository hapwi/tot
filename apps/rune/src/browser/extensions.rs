//! Local Chromium controls. Only a press in Rune can request or approve a store change.
use super::*;
use crate::browser_extensions::Command;
use crate::desktop_surfaces::ui::{self, SECTION_TITLE, card_box, toggle_pill};
use crate::hugeicons::{CHEVRON_DOWN, CHEVRON_RIGHT, CHEVRON_UP};
use ::browser_extensions::{
    CompatibilityLevel, ExtensionAccess, ExtensionFeature, InstallReview, ReviewedGrants, StoredExtension,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use browser_pane::ExtensionActionSnapshot;

const STORE: &str = "https://chromewebstore.google.com/category/extensions";
const PUZZLE: Icon = Icon {
    name: "browser-puzzle",
    view: 24.,
    body: r#"<path d="M5 6h3.4a2.7 2.7 0 1 1 5.2 0H17a1.5 1.5 0 0 1 1.5 1.5v3.4a2.7 2.7 0 1 1 0 5.2v3.4A1.5 1.5 0 0 1 17 21h-3.4a2.7 2.7 0 1 0-5.2 0H5a1.5 1.5 0 0 1-1.5-1.5v-3.4a2.7 2.7 0 1 0 0-5.2V7.5A1.5 1.5 0 0 1 5 6Z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>"#,
};

pub(super) struct Ui {
    manage: bool,
    review_details: bool,
    permissions: bool,
    details: Option<String>,
    removing: Option<String>,
    icons: RefCell<std::collections::HashMap<String, (String, rune::Pixels)>>,
    #[cfg(test)]
    sent: Option<Vec<Command>>,
}

impl Default for Ui {
    fn default() -> Self {
        Self {
            manage: false,
            review_details: false,
            permissions: false,
            details: None,
            removing: None,
            icons: Default::default(),
            #[cfg(test)]
            sent: None,
        }
    }
}

impl Browser {
    fn listing(&self) -> Option<String> {
        let tab = self.tab()?;
        if !tab.committed || tab.error.is_some() || !tab.shareable() || !tab.url.starts_with("https://") {
            return None;
        }
        crate::browser_extensions::listing_id(&tab.url)
    }

    pub(super) fn store_click(&mut self, tab: TabId, url: &str) -> bool {
        if self.panel.is_some() || !self.route_visible || !self.ready()
            || self.tab().is_none_or(|t| t.id != tab || t.url != url || t.loading || t.floating)
        {
            return false;
        }
        let Some(id) = self.listing() else { return false };
        if self.extension_runtime.snapshot.installed.iter().any(|ext| ext.id == id) {
            self.send(Cmd::FocusParent);
            self.panel = Some(Panel::Extensions);
            self.extension_ui.manage = true;
            self.extension_ui.details = Some(id);
        } else {
            self.review_extension(id);
        }
        true
    }

    fn human_tab(&self) -> bool {
        self.tab().is_some_and(|t| t.shareable() && !t.bot_controlled())
    }

    fn ready(&self) -> bool {
        self.human_tab() && !self.extension_runtime.busy
    }

    fn dispatch_extension(&mut self, command: Command) {
        if self.extension_runtime.busy {
            return;
        }
        if !matches!(command, Command::Cancel) && (!self.human_tab() || !self.user_input(self.active)) {
            return;
        }
        #[cfg(test)]
        if let Some(sent) = &mut self.extension_ui.sent {
            sent.push(command);
            return;
        }
        self.extension_command(command);
    }

    fn review_extension(&mut self, id: String) {
        if !self.ready() || self.extension_runtime.snapshot.review.is_some() {
            return;
        }
        if self.panel != Some(Panel::Extensions) {
            self.dismiss_panel();
            self.send(Cmd::FocusParent);
            self.panel = Some(Panel::Extensions);
        }
        self.extension_ui.removing = None;
        self.extension_ui.review_details = false;
        self.dispatch_extension(Command::Review(id));
    }

    pub(super) fn dismiss_extensions(&mut self) {
        self.extension_ui.manage = false;
        self.extension_ui.review_details = false;
        self.extension_ui.details = None;
        self.extension_ui.permissions = false;
        self.extension_ui.removing = None;
        if self.extension_runtime.snapshot.review.is_some() {
            self.dispatch_extension(Command::Cancel);
        }
    }

    fn action(&self, id: &str) -> Option<&ExtensionActionSnapshot> {
        self.extension_runtime.actions.iter().find(|a| a.ext_id == id)
    }

    fn action_enabled(&self, ext: &StoredExtension) -> bool {
        ext.enabled
            && self.action(&ext.id).is_some_and(|a| a.enabled)
            && self.ready()
            && self.extension_runtime.snapshot.review.is_none()
            && self.tab().is_some_and(|t| !t.blank() && !t.floating && t.error.is_none())
    }

    fn run_action(&mut self, id: &str) {
        if self.extension_runtime.snapshot.installed.iter().any(|e| e.id == id && self.action_enabled(e)) {
            self.click_extension(id);
        }
    }
}

fn name(ext: &StoredExtension) -> &str {
    ext.name.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&ext.id)
}

// Action icons are local data URLs. Never fetch an image or read an extension path from the UI.
fn pixels(b: &Browser, id: &str, src: &str) -> Option<rune::Pixels> {
    let mut icons = b.extension_ui.icons.borrow_mut();
    if let Some((_, pixels)) = icons.get(id).filter(|(stored, _)| stored == src) {
        return Some(pixels.clone());
    }
    let encoded = src.strip_prefix("data:image/png;base64,")?;
    if encoded.len() > 100_000 {
        return None;
    }
    let bytes = STANDARD.decode(encoded).ok()?;
    let (_, w, h) = ::browser_extensions::icon::inspect_raster_icon(&bytes)?;
    if !(1..=256).contains(&w) || !(1..=256).contains(&h) {
        return None;
    }
    let (w, h, rgba) = rune::image::png_rgba_bytes(&bytes)?;
    let image = rune::Pixels::from_rgba(w, h, rgba);
    if icons.len() >= 64 {
        icons.clear();
    }
    icons.insert(id.to_owned(), (src.to_owned(), image.clone()));
    Some(image)
}

fn mark(b: &Browser, id: &str, label: &str, src: Option<&str>, size: f32, c: &ThemeColors) -> El {
    let face = el().size(size, size);
    if let Some(p) = src.and_then(|src| pixels(b, id, src)) {
        return face.pixels_fit(&p, rune::SurfaceFit::Fit);
    }
    let initial = label.chars().find(char::is_ascii_alphanumeric).map_or('?', |ch| ch.to_ascii_uppercase());
    face.radius(size * 0.3)
        .continuous_corners()
        .center()
        .fill(c.action.alpha(0.16))
        .child(text(&initial.to_string()).font(HEADING).color(c.text))
}

fn action_button<S: 'static>(
    b: &Browser,
    get: fn(&mut S) -> &mut Browser,
    ext: &StoredExtension,
    compact: bool,
    c: &ThemeColors,
) -> El {
    let action = b.action(&ext.id);
    let enabled = b.action_enabled(ext);
    let title = action.map(|a| a.title.as_str()).filter(|s| !s.is_empty()).unwrap_or(name(ext));
    let status = if !ext.enabled {
        "Disabled"
    } else if action.is_none() {
        "No toolbar action"
    } else if !enabled {
        "Unavailable on this tab"
    } else {
        title
    };
    let label = if name(ext) == status { status.to_owned() } else { format!("{} · {status}", name(ext)) };
    let id = ext.id.clone();
    let key = if compact { "extension-pinned" } else { "extension-action" };
    let mut button = row()
        .key(format!("{key}-{id}"))
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(&label)
        .help(&label)
        .disabled(!enabled)
        .child(mark(b, &id, name(ext), action.and_then(|a| a.icon.as_deref()), if compact { 18. } else { 24. }, c));
    if compact {
        button = button.size(28., 28.).justify_center();
    } else {
        button = button.grow(1.).min_w(0.).gap(9.).px(6.).h(42.).child(
            col()
                .grow(1.)
                .min_w(0.)
                .child(text(name(ext)).font(ROW).color(c.text).truncate())
                .children((status != name(ext)).then(|| text(status).font(META).color(c.muted).truncate())),
        );
    }
    if let Some(a) = action.filter(|a| !a.badge_text.is_empty()) {
        let badge = text(&a.badge_text.chars().take(4).collect::<String>())
            .font(TextStyle::new(10., 500.))
            .color(c.on_action)
            .px(3.)
            .radius(5.)
            .fill(c.action)
            .single_line();
        button = button.child(if compact { badge.pin(None, None, Some(0.), Some(0.)) } else { badge });
    }
    if enabled {
        button
            .focusable(true)
            .hover_fill(c.well_hover)
            .cursor(Cursor::Pointer)
            .on_press(move |s: &mut S| get(s).run_action(&id))
    } else {
        button.opacity(0.65)
    }
}

pub(super) fn toolbar<S: 'static>(toolbar: El, b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    if b.tab().is_some_and(|t| t.extension_page) { return toolbar; }
    let open = b.panel == Some(Panel::Extensions);
    let active = b.human_tab();
    let snapshot = &b.extension_runtime.snapshot;
    let width = b.panel_rect.map_or(0., |r| r[2]);
    let reserved = if b.device_control_label().is_some() { 520. } else { 420. };
    let slots = ((width - reserved) / 32.) as usize;
    let pins = snapshot
        .pinned
        .iter()
        .filter_map(|id| snapshot.installed.iter().find(|e| e.enabled && e.id == *id && b.action(id).is_some()))
        .take(slots.min(6))
        .map(|e| action_button(b, get, e, true, c));
    let label = if !active {
        "Take control of a regular tab to manage extensions"
    } else {
        "Extensions"
    };
    let mut trigger = tool("browser-extensions", label, &PUZZLE, active, c, move |s: &mut S| {
        let b = get(s);
        let open = b.panel != Some(Panel::Extensions);
        b.dismiss_panel();
        if open && b.human_tab() {
            b.send(Cmd::FocusParent);
            b.panel = Some(Panel::Extensions);
        }
    })
    .has_popup(rune::HasPopup::Dialog)
    .expanded(open)
    .controls("extensions-panel")
    .disabled(!active);
    if open {
        trigger = trigger.fill(c.well_hover);
    }
    if b.extension_runtime.error.is_some() || snapshot.review.is_some() || b.extension_runtime.busy {
        trigger = trigger.child(
            el().size(7., 7.)
                .radius(4.)
                .border(1., c.panel)
                .fill(if b.extension_runtime.error.is_some() { c.error } else { c.action })
                .pin(None, Some(3.), Some(2.), None),
        );
    }
    toolbar.children(pins).child(trigger)
}

fn divider(c: &ThemeColors) -> El {
    el().w_full().h(1.).fill(ui::hairline(c))
}

fn note(message: &str, color: rune::Color) -> El {
    text(message).font(META).color(color).w_full().wrap_anywhere()
}

fn actions() -> El {
    row().w_full().flex_wrap().gap(5.).items_center()
}

fn pin<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, ext: &StoredExtension, c: &ThemeColors) -> El {
    let id = ext.id.clone();
    let pinned = b.extension_runtime.snapshot.pinned.contains(&id);
    let enabled = b.ready() && (pinned || ext.enabled && b.action(&id).is_some());
    let label = if pinned { format!("Unpin {} from toolbar", name(ext)) } else { format!("Pin {} to toolbar", name(ext)) };
    let button = tool(&format!("extension-pin-{id}"), &label, &crate::hugeicons::PIN, enabled, c, move |s: &mut S| {
        get(s).dispatch_extension(Command::Pin(id.clone(), !pinned))
    })
    .disabled(!enabled);
    if pinned { button.fill(c.action.alpha(0.14)).checked(true) } else { button.checked(false) }
}

fn store_button<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    controls::primary("extensions-store", "Chrome Web Store", b.human_tab(), c, move |s: &mut S, _| {
        let b = get(s);
        if b.human_tab() {
            b.new_tab(STORE);
        }
    })
    .h(32.).gap(6.)
    .child(icon(&crate::hugeicons::ARROW_UP_RIGHT, 14.).color(if b.human_tab() { c.on_action } else { c.muted }))
    .help("Browse the Chrome Web Store in a new tab")
}

fn empty<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let badge = el().size(42., 42.).center().radius(13.).continuous_corners()
        .fill(c.action.alpha(0.12)).border_gradient(1., c.action.alpha(0.32), c.action.alpha(0.1))
        .child(icon(&PUZZLE, 24.).color(c.action));
    let body = col().w_full().items_center().gap(12.).py(20.)
        .child(badge)
        .child(text("No extensions yet").font(SECTION_TITLE).color(c.text))
        .child(store_button(b, get, c));
    ui::well_box(body, c, 11.)
}

fn menu<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let installed = &b.extension_runtime.snapshot.installed;
    // Keep a native fallback in the menu if the store changes its markup.
    let listing = b.listing().filter(|id| !installed.iter().any(|ext| ext.id == *id));
    col().w_full().gap(4.)
        .children(listing.as_ref().map(|id| {
            let id = id.clone();
            controls::primary("extension-add-listing", "Add to Tot", b.ready(), c, move |s: &mut S, _| {
                let b = get(s);
                if b.listing().as_ref() == Some(&id) { b.review_extension(id.clone()); }
            })
        }))
        .children((installed.is_empty() && listing.is_none()).then(|| empty(b, get, c)))
        .children(installed.iter().map(|ext| {
            row().w_full().gap(4.).items_center().child(action_button(b, get, ext, false, c)).child(pin(b, get, ext, c))
        }))
        .children((!installed.is_empty() || listing.is_some()).then(|| divider(c)))
        .child(row().key("extensions-manage").w_full().h(34.).px(8.).items_center().gap(8.)
            .radius(7.).hover_fill(c.well_hover).cursor(Cursor::Pointer).focusable(true)
            .role("button").label("Manage extensions")
            .child(icon(&crate::hugeicons::SETTINGS, 16.).color(c.secondary))
            .child(text("Manage extensions").font(ROW).color(c.text).grow(1.).min_w(0.).truncate())
            .child(icon(&CHEVRON_RIGHT, 14.).color(c.secondary))
            .on_press_tx(move |s: &mut S, tx| {
                get(s).extension_ui.manage = true;
                tx.instant();
            }))
}

fn access_label(access: &ExtensionAccess) -> &'static str {
    use ExtensionAccess::*;
    match access {
        AllSites => "Read and change data on all websites",
        SomeSites => "Read and change data on selected websites",
        Cookies => "Access site cookies",
        Activity => "See your browsing activity",
        Clipboard => "Access your clipboard",
        Proxy => "Change proxy settings",
        BlockRequests => "Inspect or block network requests",
        ManageExtensions => "Manage other extensions",
        ExternalConnect => "Receive messages from websites",
        WebAccessible => "Share extension files with websites",
    }
}

fn grants(g: &ReviewedGrants, c: &ThemeColors) -> El {
    let mut list = col().w_full().gap(6.);
    for (heading, values) in [
        ("Permissions", &g.permissions),
        ("Site access", &g.hosts),
        ("External connections", &g.externally_connectable),
        ("Web-accessible resources", &g.web_accessible_resources),
    ] {
        if values.is_empty() && !matches!(heading, "Permissions" | "Site access") {
            continue;
        }
        let value = if values.is_empty() { "None requested".to_owned() } else { values.join(", ") };
        list = list
            .child(col().w_full().gap(2.).child(text(heading).font(HEADING).color(c.secondary)).child(note(&value, c.text)));
    }
    list
}

fn disclosure<S: 'static>(
    key: &str, label: &str, expanded: bool, c: &ThemeColors, toggle: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let ink = c.action.mix(c.text, if c.dark { 0.48 } else { 0.25 });
    row().key(key).gap(5.).items_center().min_h(26.).radius(6.).hover_fill(c.hover)
        .role("button").label(label).expanded(expanded).focusable(true).cursor(Cursor::Pointer)
        .child(text(label).font(HEADING).color(ink))
        .child(icon(if expanded { &CHEVRON_UP } else { &CHEVRON_DOWN }, 13.).color(ink))
        .on_press_tx(toggle)
}

fn installed_row<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, ext: &StoredExtension, c: &ThemeColors) -> El {
    let id = &ext.id;
    let enabled = ext.enabled;
    let expanded = b.extension_ui.details.as_ref() == Some(id);
    let mut identity = row().grow(1.).min_w(0.).items_center().gap(10.).px(5.).py(6.).radius(7.)
        .child(mark(b, id, name(ext), b.action(id).and_then(|a| a.icon.as_deref()), 30., c))
        .child(col().grow(1.).min_w(0.).gap(1.)
            .child(text(name(ext)).font(ROW).color(c.text).truncate().help(name(ext)))
            .child(text(if !enabled { "Disabled".into() } else {
                ext.version.as_ref().map_or("Enabled".into(), |v| format!("Version {v}"))
            }).font(META).color(c.secondary).truncate()));
    if b.action_enabled(ext) {
        let action_id = id.clone();
        let open = format!("Open {}", name(ext));
        identity = identity.key(format!("extension-open-{id}")).role("button").label(&open).help(&open)
            .cursor(Cursor::Pointer).focusable(true).hover_fill(c.hover)
            .on_press(move |s: &mut S| get(s).run_action(&action_id));
    }
    let (toggle_id, details_id) = (id.clone(), id.clone());
    let controls = row().w_full().items_center().gap(8.).child(identity)
        .child(toggle_pill(
            format!("extension-toggle-{id}"), &format!("Enable {}", name(ext)), enabled, !b.ready(), c,
            move |s: &mut S| get(s).dispatch_extension(Command::Enable(toggle_id.clone(), !enabled)),
        ).help("Turning an extension on or off reloads open tabs"))
        .child(tool(&format!("extension-details-{id}"), &format!("Details for {}", name(ext)),
            if expanded { &CHEVRON_UP } else { &CHEVRON_DOWN }, true, c, move |s: &mut S| {
                let ui = &mut get(s).extension_ui;
                ui.details = (!expanded).then(|| details_id.clone());
                ui.permissions = false;
            }).expanded(expanded));
    let mut item = col().w_full().gap(6.).child(controls);
    if expanded {
        let (update_id, remove_id) = (id.clone(), id.clone());
        item = item.child(actions().child(pin(b, get, ext, c))
            .child(controls::button(&format!("extension-update-{id}"), "Check for update", b.ready(), c, move |s: &mut S, _| {
                get(s).review_extension(update_id.clone())
            }))
            .child(controls::button(&format!("extension-remove-{id}"), "Remove…", b.ready(), c, move |s: &mut S, _| {
                get(s).extension_ui.removing = Some(remove_id.clone())
            })))
            .children(ext.grants.as_ref().map(|g| {
                let open = b.extension_ui.permissions;
                let summary = match g.hosts.as_slice() {
                    [] => "No site access".to_string(),
                    _ if g.access.contains(&ExtensionAccess::AllSites) => "All websites".to_string(),
                    [only] => only.clone(),
                    _ => format!("{} site patterns", g.hosts.len()),
                };
                col().w_full().gap(5.).px(6.)
                    .child(row().w_full().gap(8.).items_center()
                        .child(text("Site access").font(HEADING).color(c.secondary))
                        .child(text(summary).font(HEADING).color(c.text).grow(1.).min_w(0.).truncate()))
                    .child(disclosure("extension-permissions", "All permissions", open, c,
                        move |s: &mut S, tx| {
                            get(s).extension_ui.permissions = !open;
                            tx.instant();
                        }))
                    .children(open.then(|| grants(g, c)))
                    .children(open.then(|| note(&format!("ID  {id}"), c.secondary)))
            }));
    }
    item
}

fn manager<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let installed = &b.extension_runtime.snapshot.installed;
    if installed.is_empty() {
        return empty(b, get, c);
    }
    let mut list = col().w_full().gap(6.);
    for (index, ext) in installed.iter().enumerate() {
        if index > 0 {
            list = list.child(divider(c));
        }
        list = list.child(installed_row(b, get, ext, c));
    }
    list
}

fn removal<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, ext: &StoredExtension, c: &ThemeColors) -> El {
    let id = ext.id.clone();
    col().w_full().gap(14.)
        .child(text("Removing the extension will reload your open tabs.").font(FIELD).color(c.secondary).wrap())
        .child(actions().justify_end()
            .child(controls::button("extension-keep", "Cancel", true, c, move |s: &mut S, _| {
                get(s).extension_ui.removing = None
            }))
            .child(ui::danger_button("extension-confirm-remove", "Remove", !b.ready(), c, move |s: &mut S| {
                let b = get(s);
                if b.extension_ui.removing.as_ref() == Some(&id) {
                    b.extension_ui.removing = None;
                    b.extension_ui.details = None;
                    b.dispatch_extension(Command::Remove(id.clone()));
                }
            })))
}

fn missing_feature(feature: &ExtensionFeature) -> &'static str {
    use ExtensionFeature::*;
    match feature {
        Native => "desktop app connections",
        PageSync => "page sync",
        Shortcuts => "shortcuts",
        SidePanel => "side panel",
        Devtools => "developer tools",
        Signin => "browser account sign-in",
        Network => "network controls",
        BrowserData => "browser data",
        Management => "extension management",
        Settings => "browser settings",
        AddressBar => "address bar",
        NewTab => "new tab overrides",
        Access => "optional permissions",
        UserScripts => "user scripts",
        Other => "other browser APIs",
    }
}

fn supported(r: &InstallReview) -> bool {
    !r.unsupported && r.compatibility.level != CompatibilityLevel::Unsupported
}

fn review<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, r: &InstallReview, c: &ThemeColors) -> El {
    let mut body = col().w_full().gap(10.);
    if !supported(r) {
        body = body.child(note("Tot can’t install this extension because it requires browser features Tot doesn’t support.", c.error).role("alert"));
    }
    if let Some(added) = &r.added {
        body = body.child(text("New access requested").font(ROW).color(c.text)).child(grants(added, c));
    }
    let g = &r.grants;
    let expanded = b.extension_ui.review_details;
    if !g.access.is_empty() {
        let mut list = col().w_full().gap(6.);
        for permission in &g.access {
            list = list.child(row().w_full().gap(9.)
                .child(el().size(12., 18.).center().child(el().size(4., 4.).radius(2.).fill(c.secondary)))
                .child(text(access_label(permission)).font(FIELD).color(c.text).grow(1.).min_w(0.).wrap()));
            if *permission == ExtensionAccess::SomeSites && !g.hosts.is_empty() {
                list = list.child(note(&g.hosts.join(", "), c.secondary));
            }
        }
        body = body.child(text("This extension can").font(ROW).color(c.secondary)).child(list);
    } else {
        body = body.child(grants(g, c));
    }
    let missing = &r.compatibility.missing;
    if missing.contains(&ExtensionFeature::Native) {
        let message = if r.id == crate::browser_extensions::ONE_PASSWORD {
            "Unlock 1Password in Tot separately from the desktop app."
        } else {
            "This extension runs without a connection to its desktop app."
        };
        body = body.child(note(message, c.secondary));
    }
    if !g.access.is_empty() || !missing.is_empty() {
        let label = if missing.is_empty() { "All permissions" } else { "Permissions and compatibility" };
        body = body.child(disclosure("extension-review-details", label, expanded, c, move |s: &mut S, tx| {
            get(s).extension_ui.review_details = !expanded;
            tx.instant();
        }));
    }
    if expanded {
        let limits = missing.iter().map(missing_feature).collect::<Vec<_>>();
        if !limits.is_empty() {
            body = body.child(col().w_full().gap(3.)
                .child(text("Features with limited support").font(HEADING).color(c.secondary))
                .child(note(&limits.join(", "), c.text)));
        }
        if !g.access.is_empty() {
            body = body.child(grants(g, c));
        }
    }
    body
}

fn approval<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, r: &InstallReview, c: &ThemeColors) -> El {
    let token = r.token.clone();
    let updating = r.replaces.is_some();
    let busy = b.extension_runtime.busy;
    let label = match (updating, busy) {
        (false, false) => "Add extension",
        (true, false) => "Update",
        (false, true) => "Adding…",
        (true, true) => "Updating…",
    };
    let mut footer = actions().justify_end();
    if supported(r) {
        footer = footer.child(text("Open tabs will reload.").font(META).color(c.secondary).grow(1.).wrap());
    }
    footer.child(controls::button("extension-cancel", "Cancel", !busy, c, move |s: &mut S, _| {
        get(s).dispatch_extension(Command::Cancel)
    })).child(ui::primary_button("extension-approve", label, !supported(r) || !b.ready(), c, move |s: &mut S| {
        let b = get(s);
        if b.extension_runtime.snapshot.review.as_ref().is_some_and(|live| live.token == token && supported(live)) {
            b.dispatch_extension(Command::Approve(token.clone()));
        }
    }))
}

pub(super) fn panel<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let client = &b.extension_runtime;
    let snapshot = &client.snapshot;
    let pending = snapshot.review.as_ref();
    let manage = b.extension_ui.manage;
    let removing = snapshot.installed.iter().find(|e| b.extension_ui.removing.as_ref() == Some(&e.id));
    let large = manage || pending.is_some();
    let confirming = pending.is_some() || removing.is_some();
    let [_, _, w, h] = b.panel_rect.unwrap_or([0., 0., 340., 520.]);
    let width = (w - 16.).clamp(0., if large { 412. } else { 324. });
    let height = (h - 16.).clamp(0., if large { 560. } else { 480. });
    let (title, key, content) = if let Some(r) = pending {
        let verb = if r.replaces.is_some() { "Update" } else { "Add" };
        (format!("{verb} {}?", r.name), "extension-review-scroll", review(b, get, r, c))
    } else if let Some(ext) = removing {
        (format!("Remove {}?", name(ext)), "extension-remove-scroll", removal(b, get, ext, c))
    } else if client.busy && !manage {
        ("Extensions".into(), "extension-progress", note("Checking extension…", c.secondary).role("status"))
    } else if manage {
        ("Manage extensions".into(), "extension-manager-scroll", manager(b, get, c))
    } else {
        ("Extensions".into(), "extensions-menu-scroll", menu(b, get, c))
    };
    let close = tool("extensions-close", "Close extensions", &crate::hugeicons::CANCEL, true, c, move |s: &mut S| {
        get(s).dismiss_panel()
    });
    let header = if let Some(r) = pending {
        let source = r.replaces.as_ref().map_or_else(
            || format!("Chrome Web Store · Version {}", r.version), |old| format!("Version {old} → {}", r.version));
        row().w_full().gap(10.).items_center()
            .child(mark(b, &r.id, &r.name, r.icon.as_deref(), 36., c))
            .child(col().grow(1.).min_w(0.).gap(3.)
                .child(text(&title).font(ui::PAGE_TITLE).color(c.text).wrap_anywhere())
                .child(note(&source, c.secondary)))
            .child(close)
    } else if let Some(e) = removing {
        row().w_full().gap(10.).items_center()
            .child(mark(b, &e.id, name(e), b.action(&e.id).and_then(|a| a.icon.as_deref()), 30., c))
            .child(text(&title).font(ui::PAGE_TITLE).color(c.text).grow(1.).min_w(0.).wrap_anywhere())
    } else {
        row().w_full().gap(6.).items_center()
            .children(manage.then(|| tool("extensions-back", "Back to extensions", &crate::hugeicons::CHEVRON_LEFT, true, c, move |s: &mut S| {
                let ui = &mut get(s).extension_ui;
                ui.manage = false;
                ui.details = None;
            })))
            .child(text(&title).font(SECTION_TITLE).color(c.text).grow(1.).min_w(0.).truncate())
            .child(close)
    };
    let footer = if let Some(r) = pending {
        Some(approval(b, get, r, c))
    } else if manage && removing.is_none() && !snapshot.installed.is_empty() {
        Some(store_button(b, get, c))
    } else {
        None
    };
    let rows = snapshot.installed.len();
    let compact = pending.is_none() && removing.is_none() && b.extension_ui.details.is_none()
        && client.error.is_none() && snapshot.warnings.is_empty() && !client.busy && b.human_tab()
        && width >= 270. && height >= (if rows == 0 { 276. } else { 136. + rows as f32 * 60. });
    let body = col().w_full().gap(8.)
        .children(client.error.as_ref().map(|e| note(e, c.error).role("alert")))
        .children(snapshot.warnings.iter().map(|w| note(w, c.error).role("alert")))
        .children((client.busy && manage && pending.is_none()).then(|| note("Applying changes…", c.working).role("status")))
        .children((!b.human_tab()).then(|| note("Take control of a regular tab to manage extensions.", c.secondary)))
        .child(content);
    let mut panel = col().key("extensions-panel").w(width).max_h(height)
        .gap(if confirming { 14. } else { 8. })
        .padding(if confirming { 18. } else { 12. }).instant_changes();
    let scroll = |node: El| col().key(key).w_full().shrink().min_h(0.).scroll(ScrollSpec::default()).child(node);
    if height < 260. {
        panel = panel.child(scroll(col().w_full().gap(8.).child(header).child(body).children(footer)));
    } else {
        panel = panel.child(header).child(if compact { body } else { scroll(body) }).children(footer);
    }
    let left = b.panel_rect.zip(b.occluder()).is_some_and(|([px, _, pw, _], [mx, _, mw, _])| mx + mw / 2. > px + pw / 2.);
    card_box(panel, c, 14.)
        .fill(c.card.alpha(1.))
        .clip_rounded(14.)
        .role("dialog")
        .label(title)
        .focus_return("browser-extensions")
        .pin(left.then_some(8.), Some(8.), (!left).then_some(8.), None)
        .raise()
        .modal_tx(true, move |s: &mut S, tx| {
            get(s).dismiss_panel();
            tx.instant();
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::browser_extensions::{ExtensionCompatibility, ExtensionSource, StoreKind};
    use rune::{
        Cx, Env, Runtime,
        render::{OFFSCREEN_FORMAT, Offscreen, Renderer, write_png},
    };

    const ID: &str = "abcdefghijklmnopabcdefghijklmnop";
    const HEIGHT: u32 = 670;

    fn surface(b: &Browser, _: &mut Cx<Browser>) -> El {
        let c = ThemeColors::new(true);
        super::super::view(b, |b| b, &[], &c).fill(c.panel)
    }

    fn fixture(width: u32, url: &str, installed: bool) -> Runtime<Browser> {
        let mut b = Browser::new();
        b.new_tab(url);
        b.tabs[0].committed = true;
        b.tabs[0].loading = false;
        b.tabs[0].title = "Page Notes".into();
        b.extension_ui.sent = Some(vec![]);
        if installed {
            b.extension_runtime.snapshot.installed.push(
                serde_json::from_value(serde_json::json!({
                    "id": ID, "directory": "", "enabled": true, "source": "store", "name": "Page Notes",
                    "version": "1.2.3", "grants": {"permissions":["storage"], "hosts":["https://example.org/*"]}
                }))
                .unwrap(),
            );
            b.extension_runtime.actions.push(
                serde_json::from_value(serde_json::json!({
                    "ext_id": ID, "name": "Page Notes", "version": "1.2.3", "title": "Add a note", "enabled": true
                }))
                .unwrap(),
            );
        }
        let mut rt = Runtime::new(b, surface, (width as f32, HEIGHT as f32), Env::new(true, 1.));
        settle(&mut rt);
        rt
    }

    fn settle(rt: &mut Runtime<Browser>) {
        rt.invalidate();
        for _ in 0..18 {
            rt.frame(1. / 60.);
        }
    }

    fn rect(rt: &Runtime<Browser>, key: &str) -> [f32; 4] {
        rt.elements()
            .into_iter()
            .find(|e| !e.exiting && e.key.as_deref() == Some(key))
            .unwrap_or_else(|| panic!("missing {key}"))
            .rect
    }

    fn click(rt: &mut Runtime<Browser>, key: &str) {
        let [x, y, w, h] = rect(rt, key);
        assert!(w > 0. && h > 0. && y + h <= HEIGHT as f32, "{key} outside viewport");
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        settle(rt);
    }

    fn sent(rt: &mut Runtime<Browser>) -> Vec<Command> {
        std::mem::take(rt.state.extension_ui.sent.as_mut().unwrap())
    }

    fn capture(rt: &mut Runtime<Browser>, name: &str, width: u32) {
        let Some(path) = std::env::var_os("TOT_EXT_CAPTURE") else { return };
        let path = std::path::PathBuf::from(path);
        std::fs::create_dir_all(&path).unwrap();
        rt.pointer_move(4., 400.);
        settle(rt);
        let gpu = rune::Gpu::headless();
        let mut renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
        let target = Offscreen::new(&gpu.device, width, HEIGHT);
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, rt);
        write_png(&path.join(format!("{name}.png")), width, HEIGHT, &target.read(&gpu.device)).unwrap();
    }

    #[test]
    fn ext_empty_menu() {
        let mut rt = fixture(320, "https://example.org/", false);
        click(&mut rt, "browser-extensions");
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("extensions-menu-scroll")));
        capture(&mut rt, "empty", 320);
        click(&mut rt, "extensions-manage");
        click(&mut rt, "extensions-store");
        assert_eq!(rt.state.tab().unwrap().url, STORE);
    }

    #[test]
    fn ext_toolbar_menu() {
        let mut rt = fixture(600, "https://example.org/", true);
        let viewport = rect(&rt, "browser-viewport");
        click(&mut rt, "browser-extensions");
        assert_eq!(rect(&rt, "browser-viewport"), viewport);
        click(&mut rt, &format!("extension-pin-{ID}"));
        assert!(matches!(&sent(&mut rt)[..], [Command::Pin(id, true)] if id == ID));
        rt.state.extension_runtime.snapshot.pinned.push(ID.into());
        settle(&mut rt);
        capture(&mut rt, "menu", 600);
        rt.state.extension_runtime.actions[0].enabled = false;
        settle(&mut rt);
        click(&mut rt, &format!("extension-action-{ID}"));
        assert!(rt.state.panel == Some(Panel::Extensions));
        rt.pointer_down(22., 215.);
        rt.pointer_up(22., 215.);
        settle(&mut rt);
        assert!(rt.state.panel.is_none());
        rt.state.extension_runtime.actions[0].enabled = true;
        settle(&mut rt);
        click(&mut rt, &format!("extension-pinned-{ID}"));
        // The headless fixture has no Chromium engine. Reaching the click handler reports that.
        assert!(rt.state.notice.as_deref().is_some_and(|msg| msg.contains("available")));
    }

    #[test]
    fn ext_manager_controls() {
        let mut rt = fixture(320, "https://example.org/", true);
        click(&mut rt, "browser-extensions");
        click(&mut rt, "extensions-manage");
        let [x, y, w, h] = rect(&rt, "extensions-panel");
        assert!(x >= 0. && x + w <= 320. && y + h <= HEIGHT as f32);
        assert!(h < 220.);
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("extension-manager-scroll")));
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some(&format!("extension-remove-{ID}"))));
        for key in ["extensions-store", &format!("extension-toggle-{ID}"), &format!("extension-details-{ID}")]
        {
            let [left, _, width, _] = rect(&rt, key);
            assert!(left >= x && left + width <= x + w, "{key} overflows manager");
        }
        click(&mut rt, &format!("extension-details-{ID}"));
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("https://example.org/*")));
        capture(&mut rt, "manager-narrow", 320);
        assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("storage")));
        click(&mut rt, "extension-permissions");
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("storage")));
        click(&mut rt, "extension-permissions");
        click(&mut rt, &format!("extension-toggle-{ID}"));
        assert!(matches!(&sent(&mut rt)[..], [Command::Enable(id, false)] if id == ID));
        click(&mut rt, &format!("extension-update-{ID}"));
        assert!(matches!(&sent(&mut rt)[..], [Command::Review(id)] if id == ID));
        click(&mut rt, &format!("extension-remove-{ID}"));
        click(&mut rt, "extension-keep");
        assert!(sent(&mut rt).is_empty());
        click(&mut rt, &format!("extension-remove-{ID}"));
        click(&mut rt, "extension-confirm-remove");
        assert!(matches!(&sent(&mut rt)[..], [Command::Remove(id)] if id == ID));
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("extension-input")));
    }

    #[test]
    fn ext_listing_install() {
        let listing = || fixture(560, &format!("https://chromewebstore.google.com/detail/page-notes/{ID}?hl=en"), false);
        // Each offscreen renderer needs its own runtime with a fresh glyph atlas.
        if std::env::var_os("TOT_EXT_CAPTURE").is_some() {
            capture(&mut listing(), "listing", 560);
        }
        let mut rt = listing();
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("extension-add-listing")));
        let tab = rt.state.tab().unwrap();
        let (id, url) = (tab.id, tab.url.clone());
        rt.state.route_visible = true;
        assert!(!rt.state.store_click(id, "https://example.org"));
        assert!(!rt.state.store_click(id + 1, &url));
        rt.state.tabs[0].private_sign_in = true;
        assert!(!rt.state.store_click(id, &url));
        rt.state.tabs[0].private_sign_in = false;
        click(&mut rt, "browser-extensions");
        click(&mut rt, "extension-add-listing");
        assert!(matches!(&sent(&mut rt)[..], [Command::Review(id)] if id == ID));
        rt.state.extension_runtime.snapshot.review = Some(InstallReview {
            unsupported: true,
            token: "review-token".into(),
            id: ID.into(),
            source: ExtensionSource::Store,
            store: Some(StoreKind::Chrome),
            name: "Page Notes".into(),
            version: "1.2.3".into(),
            icon: None,
            replaces: None,
            added: None,
            sites: vec!["example.org".into()],
            compatibility: ExtensionCompatibility {
                level: CompatibilityLevel::Partial,
                cause: None,
                missing: vec![ExtensionFeature::Native, ExtensionFeature::Shortcuts],
            },
            grants: ReviewedGrants {
                access: vec![ExtensionAccess::SomeSites],
                permissions: vec!["storage".into()],
                hosts: vec!["https://example.org/*".into()],
                ..Default::default()
            },
        });
        settle(&mut rt);
        let contains = |rt: &Runtime<Browser>, part: &str| rt.elements().iter()
            .any(|e| !e.exiting && e.text.as_ref().is_some_and(|t| t.contains(part)));
        assert!(contains(&rt, "desktop app") && contains(&rt, "https://example.org/*"));
        assert!(!contains(&rt, "storage"));
        click(&mut rt, "extension-review-details");
        assert!(contains(&rt, "storage") && contains(&rt, "shortcuts"));
        click(&mut rt, "extension-review-details");
        click(&mut rt, "extension-approve");
        rt.state.extension_runtime.snapshot.review.as_mut().unwrap().unsupported = false;
        rt.state.extension_runtime.busy = true;
        settle(&mut rt);
        click(&mut rt, "extension-approve");
        assert!(sent(&mut rt).is_empty());
        rt.state.extension_runtime.busy = false;
        settle(&mut rt);
        capture(&mut rt, "review", 560);
        click(&mut rt, "extension-approve");
        assert!(matches!(&sent(&mut rt)[..], [Command::Approve(token)] if token == "review-token"));
        rt.state.extension_runtime.snapshot.review = None;
        rt.state.tabs[0].url = format!("https://chromewebstore.google.com.example.org/detail/{ID}");
        settle(&mut rt);
        assert!(!rt.elements().iter().any(|e| !e.exiting && e.key.as_deref() == Some("extension-add-listing")));
        click(&mut rt, "extensions-store");
        assert_eq!(rt.state.tab().unwrap().url, STORE);
        assert!(rt.state.panel.is_none());
    }
}
