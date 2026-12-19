//! Local Chromium controls. Only a press in Rune can request or approve a store change.
use super::*;
use crate::browser_extensions::Command;
use crate::desktop_surfaces::ui::{SECTION_TITLE, card_box, toggle_pill};
use ::browser_extensions::{
    CompatibilityLevel, ExtensionAccess, ExtensionFeature, InstallReview, ReviewedGrants, StoreKind, StoredExtension, crx,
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
    input: TextEdit,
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
            input: TextEdit::new(""),
            details: None,
            removing: None,
            icons: Default::default(),
            #[cfg(test)]
            sent: None,
        }
    }
}

fn chrome_id(input: &str) -> Option<String> {
    if input.len() > 4096 {
        return None;
    }
    crx::store_target(input).filter(|t| t.store == StoreKind::Chrome).map(|t| t.id)
}

impl Browser {
    fn listing(&self) -> Option<String> {
        let tab = self.tab()?;
        if !tab.committed || tab.error.is_some() || !tab.shareable() || !tab.url.starts_with("https://") {
            return None;
        }
        chrome_id(&tab.url)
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
        self.extension_ui.manage = true;
        self.extension_ui.removing = None;
        self.dispatch_extension(Command::Review(id));
    }

    fn review_input(&mut self) {
        if let Some(id) = chrome_id(&self.extension_ui.input.text) {
            self.review_extension(id);
        }
    }

    pub(super) fn dismiss_extensions(&mut self) {
        self.extension_ui.manage = false;
        self.extension_ui.details = None;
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
    let open = b.panel == Some(Panel::Extensions);
    let active = b.human_tab();
    let snapshot = &b.extension_runtime.snapshot;
    let width = b.panel_rect.map_or(0., |r| r[2]);
    let reserved = if b.device_control_label().is_some() { 520. } else { 420. };
    let slots = ((width - reserved) / 32.) as usize;
    let pins = snapshot
        .pinned
        .iter()
        .filter_map(|id| snapshot.installed.iter().find(|e| e.enabled && e.id == *id))
        .take(slots.min(6))
        .map(|e| action_button(b, get, e, true, c));
    let listing = b.listing().is_some();
    let label = if !active {
        "Take control of a regular tab to manage extensions"
    } else if listing {
        "Extensions · Review this listing"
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
    if b.extension_runtime.error.is_some() || snapshot.review.is_some() || listing || b.extension_runtime.busy {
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

fn section(c: &ThemeColors) -> El {
    col().w_full().gap(8.).padding(10.).radius(10.).continuous_corners().fill(c.well).border(1., c.edge_soft)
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
    if pinned { button.fill(c.action.alpha(0.22)) } else { button }
}

fn listing_button<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    let id = b.listing()?;
    let installed = b.extension_runtime.snapshot.installed.iter().any(|e| e.id == id);
    let label = if installed { "Review update" } else { "Add to Tot" };
    Some(
        section(c)
            .child(text("Current store listing").font(HEADING).color(c.secondary))
            .child(text(&b.tab()?.label()).font(ROW).color(c.text).truncate())
            .child(
                controls::primary("extension-add-listing", label, b.ready(), c, move |s: &mut S, _| {
                    let b = get(s);
                    if b.listing().as_ref() == Some(&id) {
                        b.review_extension(id.clone());
                    }
                })
                .help("Review permissions before installing"),
            ),
    )
}

fn store_button<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    controls::button("extensions-store", "Chrome Web Store ↗", b.human_tab(), c, move |s: &mut S, _| {
        let b = get(s);
        if b.human_tab() {
            b.new_tab(STORE);
        }
    })
    .help("Browse the Chrome Web Store in a new tab")
}

fn menu<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let installed = &b.extension_runtime.snapshot.installed;
    col()
        .w_full()
        .gap(4.)
        .children(listing_button(b, get, c))
        .children(installed.is_empty().then(|| {
            col()
                .w_full()
                .gap(4.)
                .padding(8.)
                .child(text("No extensions yet").font(ROW).color(c.text))
                .child(note("Find an extension in the store, then open this menu to add it.", c.secondary))
        }))
        .children(installed.iter().map(|ext| {
            row().w_full().gap(4.).items_center().child(action_button(b, get, ext, false, c)).child(pin(b, get, ext, c))
        }))
        .child(el().w_full().h(1.).fill(c.edge_soft))
        .child(
            controls::button("extensions-manage", "Manage extensions", true, c, move |s: &mut S, tx| {
                get(s).extension_ui.manage = true;
                tx.instant();
            })
            .w_full()
            .fill(c.well),
        )
        .child(store_button(b, get, c).w_full())
}

fn access_label(access: &ExtensionAccess) -> &'static str {
    use ExtensionAccess::*;
    match access {
        AllSites => "All sites",
        SomeSites => "Selected sites",
        Cookies => "Cookies",
        Activity => "Browsing activity",
        Clipboard => "Clipboard",
        Proxy => "Proxy settings",
        BlockRequests => "Block network requests",
        ManageExtensions => "Manage extensions",
        ExternalConnect => "External connections",
        WebAccessible => "Resources shared with websites",
    }
}

fn grants(g: &ReviewedGrants, c: &ThemeColors) -> El {
    let mut list = col().w_full().gap(6.);
    if !g.access.is_empty() {
        list = list.child(note(&g.access.iter().map(access_label).collect::<Vec<_>>().join(" · "), c.text));
    }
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

fn installed_card<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, ext: &StoredExtension, c: &ThemeColors) -> El {
    let id = &ext.id;
    let enabled = ext.enabled;
    let current = b.extension_ui.details.as_ref() == Some(id);
    let removing = b.extension_ui.removing.as_ref() == Some(id);
    let locked = !b.ready() || b.extension_ui.removing.is_some();
    let status = if enabled { "Enabled" } else { "Disabled" };
    let subtitle = ext.version.as_ref().map_or(status.to_owned(), |v| format!("{status} · v{v}"));
    let toggle_id = id.clone();
    let mut card = section(c).child(
        row()
            .w_full()
            .items_center()
            .gap(8.)
            .child(mark(b, id, name(ext), b.action(id).and_then(|a| a.icon.as_deref()), 28., c))
            .child(
                col()
                    .grow(1.)
                    .min_w(0.)
                    .child(text(name(ext)).font(ROW).color(c.text).truncate().help(name(ext)))
                    .child(text(&subtitle).font(META).color(c.secondary).truncate()),
            )
            .children((!removing).then(|| pin(b, get, ext, c)))
            .child(toggle_pill(
                format!("extension-toggle-{id}"),
                &format!("Enable {}", name(ext)),
                enabled,
                locked,
                c,
                move |s: &mut S| get(s).dispatch_extension(Command::Enable(toggle_id.clone(), !enabled)),
            )),
    );
    if removing {
        let remove_id = id.clone();
        return card.child(note(&format!("Remove {} from this browser? This reloads open tabs.", name(ext)), c.text)).child(
            actions()
                .child(controls::lifted_button("extension-keep", "Cancel", true, c, move |s: &mut S, _| {
                    get(s).extension_ui.removing = None
                }))
                .child(controls::primary("extension-confirm-remove", "Remove", b.ready(), c, move |s: &mut S, _| {
                    let b = get(s);
                    if b.extension_ui.removing.as_ref() == Some(&remove_id) {
                        b.extension_ui.removing = None;
                        b.dispatch_extension(Command::Remove(remove_id.clone()));
                    }
                })),
        );
    }
    let (details_id, update_id, remove_id) = (id.clone(), id.clone(), id.clone());
    card = card.child(
        actions()
            .child(
                controls::lifted_button(
                    &format!("extension-details-{id}"),
                    if current { "Hide details" } else { "Details" },
                    true,
                    c,
                    move |s: &mut S, _| get(s).extension_ui.details = (!current).then(|| details_id.clone()),
                )
                .expanded(current),
            )
            .child(
                controls::button(&format!("extension-update-{id}"), "Update", !locked, c, move |s: &mut S, _| {
                    get(s).review_extension(update_id.clone())
                })
                .help("Review the latest store version"),
            )
            .child(controls::button(&format!("extension-remove-{id}"), "Remove", !locked, c, move |s: &mut S, _| {
                get(s).extension_ui.removing = Some(remove_id.clone())
            })),
    );
    if current {
        card = card.child(note(id, c.secondary)).children(ext.grants.as_ref().map(|g| grants(g, c)));
    }
    card
}

fn manager<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let installed = &b.extension_runtime.snapshot.installed;
    let input = &b.extension_ui.input;
    let valid = chrome_id(&input.text).is_some();
    let field = text_input(input, FIELD)
        .single_line()
        .max_len(4097)
        .key("extension-input")
        .grow(1.)
        .min_w(0.)
        .color(c.text)
        .label("Chrome Web Store link or extension ID")
        .placeholder("Paste listing link or ID", c.muted)
        .on_edit(move |s: &mut S| &mut get(s).extension_ui.input)
        .on_submit(move |s: &mut S, _| get(s).review_input());
    col()
        .w_full()
        .gap(10.)
        .children(listing_button(b, get, c))
        .child(
            col()
                .w_full()
                .gap(5.)
                .child(actions().child(text("Add from store").font(ROW).color(c.text).grow(1.)).child(store_button(b, get, c)))
                .child(actions().child(controls::inset_field(field, c)).child(controls::primary(
                    "extension-review",
                    "Review",
                    valid && b.ready(),
                    c,
                    move |s: &mut S, _| get(s).review_input(),
                )))
                .children(
                    (!valid && !input.text.trim().is_empty())
                        .then(|| note("Enter a Chrome Web Store listing link or extension ID.", c.error)),
                ),
        )
        .child(text(&format!("Installed · {}", installed.len())).font(ROW).color(c.text))
        .children(installed.is_empty().then(|| note("Extensions you add will appear here.", c.muted)))
        .children(installed.iter().map(|e| installed_card(b, get, e, c)))
}

fn missing_feature(feature: &ExtensionFeature) -> &'static str {
    use ExtensionFeature::*;
    match feature {
        Native => "native messaging",
        PageSync => "page sync",
        Shortcuts => "shortcuts",
        SidePanel => "side panel",
        Devtools => "developer tools",
        Signin => "sign-in",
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
    let compatible = supported(r);
    let verdict = if !compatible {
        "Unsupported in Tot"
    } else if r.compatibility.level == CompatibilityLevel::Partial {
        "Partially supported"
    } else {
        "Supported in Tot"
    };
    let token = r.token.clone();
    let updating = r.replaces.is_some();
    let mut content = col()
        .w_full()
        .gap(10.)
        .child(
            row().w_full().items_center().gap(10.).child(mark(b, &r.id, &r.name, r.icon.as_deref(), 32., c)).child(
                col()
                    .grow(1.)
                    .min_w(0.)
                    .child(text(&r.name).font(ROW).color(c.text).wrap_anywhere())
                    .child(note(&format!("Chrome Web Store · v{}", r.version), c.secondary)),
            ),
        )
        .child(note(&r.id, c.muted))
        .children(r.replaces.as_ref().map(|old| note(&format!("Replaces {old}"), c.secondary)))
        .child(section(c).child(text(verdict).font(ROW).color(if compatible { c.text } else { c.error })).children(
            (!r.compatibility.missing.is_empty()).then(|| {
                let missing = r.compatibility.missing.iter().map(missing_feature).collect::<Vec<_>>().join(", ");
                note(&format!("Unavailable in Tot · {missing}"), c.secondary)
            }),
        ));
    if let Some(added) = &r.added {
        content = content.child(section(c).child(text("New access requested").font(ROW).color(c.text)).child(grants(added, c)));
    }
    content
        .child(section(c).child(text("Requested access").font(ROW).color(c.text)).child(grants(&r.grants, c)))
        .child(note("Save your work first. Approving this installation or update reloads open browser tabs.", c.secondary))
        .child(
            actions()
                .justify_end()
                .child(controls::lifted_button(
                    "extension-cancel",
                    "Cancel",
                    !b.extension_runtime.busy,
                    c,
                    move |s: &mut S, _| get(s).dispatch_extension(Command::Cancel),
                ))
                .child(controls::primary(
                    "extension-approve",
                    if updating { "Update" } else { "Install" },
                    compatible && b.ready(),
                    c,
                    move |s: &mut S, _| {
                        let b = get(s);
                        if b.extension_runtime
                            .snapshot
                            .review
                            .as_ref()
                            .is_some_and(|live| live.token == token && supported(live))
                        {
                            b.dispatch_extension(Command::Approve(token.clone()));
                        }
                    },
                )),
        )
}

pub(super) fn panel<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> El {
    let client = &b.extension_runtime;
    let snapshot = &client.snapshot;
    let pending = snapshot.review.as_ref();
    let manage = b.extension_ui.manage;
    let (title, key, content) = if let Some(r) = pending {
        let title = if r.replaces.is_some() { "Review update" } else { "Review extension" };
        (title, "extension-review-scroll", review(b, get, r, c))
    } else if manage {
        ("Manage extensions", "extension-manager-scroll", manager(b, get, c))
    } else {
        ("Extensions", "extensions-menu-scroll", menu(b, get, c))
    };
    let [_, _, w, h] = b.panel_rect.unwrap_or([0., 0., 340., 520.]);
    let large = manage || pending.is_some();
    let width = (w - 16.).clamp(0., if large { 436. } else { 324. });
    let rows = snapshot.installed.len().max(1) as f32;
    let extra = if b.listing().is_some() { 115. } else { 0. };
    let height = (h - 16.).clamp(
        0.,
        if client.error.is_some() || !snapshot.warnings.is_empty() {
            560.
        } else if pending.is_some() {
            480.
        } else if manage {
            (224. + rows * 112. + if b.extension_ui.details.is_some() { 140. } else { 0. } + extra).min(560.)
        } else {
            (132. + rows * 46. + extra + if snapshot.installed.is_empty() { 14. } else { 0. }).min(480.)
        },
    );
    let header = row()
        .w_full()
        .gap(7.)
        .items_center()
        .child(if manage && pending.is_none() {
            tool("extensions-back", "Back to extensions", &BACK, true, c, move |s: &mut S| {
                let ui = &mut get(s).extension_ui;
                ui.manage = false;
                ui.removing = None;
            })
        } else {
            icon(&PUZZLE, 17.).color(c.secondary)
        })
        .child(text(title).font(SECTION_TITLE).color(c.text).grow(1.).min_w(0.).truncate())
        .child(tool("extensions-close", "Close extensions", &crate::hugeicons::CANCEL, true, c, move |s: &mut S| {
            get(s).dismiss_panel()
        }));
    let warning = || {
        note(
            "Save your work first. Installing, updating, enabling, disabling or removing an extension reloads open browser tabs.",
            c.secondary,
        )
    };
    let warn = manage && pending.is_none();
    let scroll = col().key(key).w_full().grow(1.).min_h(0.).scroll(ScrollSpec::default()).child(
        col()
            .w_full()
            .gap(8.)
            .py(2.)
            .children((warn && height < 280.).then(warning))
            .children(client.error.as_ref().map(|e| note(e, c.error).role("alert")))
            .children(snapshot.warnings.iter().map(|w| note(w, c.error).role("alert")))
            .child(content),
    );
    let panel = col()
        .key("extensions-panel")
        .w(width)
        .h(height)
        .gap(8.)
        .padding(12.)
        .instant_changes()
        .child(header)
        .children((warn && height >= 280.).then(warning))
        .children(client.busy.then(|| note("Working on extensions…", c.working).role("status")))
        .children((!b.human_tab()).then(|| note("Take control of a regular tab to manage extensions.", c.secondary)))
        .child(scroll);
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
    use ::browser_extensions::{ExtensionCompatibility, ExtensionSource};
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
        for key in ["extension-input", "extension-review", &format!("extension-toggle-{ID}"), &format!("extension-remove-{ID}")]
        {
            let [left, _, width, _] = rect(&rt, key);
            assert!(left >= x && left + width <= x + w, "{key} overflows manager");
        }
        click(&mut rt, &format!("extension-details-{ID}"));
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("https://example.org/*")));
        capture(&mut rt, "manager-narrow", 320);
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
        click(&mut rt, "extension-input");
        rt.paste(ID);
        settle(&mut rt);
        click(&mut rt, "extension-review");
        assert!(matches!(&sent(&mut rt)[..], [Command::Review(id)] if id == ID));
    }

    #[test]
    fn ext_listing_install() {
        let listing = || {
            let mut rt = fixture(560, &format!("https://chromewebstore.google.com/detail/page-notes/{ID}?hl=en"), false);
            click(&mut rt, "browser-extensions");
            rt
        };
        // Each offscreen renderer needs its own runtime with a fresh glyph atlas.
        if std::env::var_os("TOT_EXT_CAPTURE").is_some() {
            capture(&mut listing(), "listing", 560);
        }
        let mut rt = listing();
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
                missing: vec![ExtensionFeature::Shortcuts],
            },
            grants: ReviewedGrants {
                permissions: vec!["storage".into()],
                hosts: vec!["https://example.org/*".into()],
                ..Default::default()
            },
        });
        settle(&mut rt);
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
