//! Settings shell: one fixed sidebar with search and every page, and the open page beside it.

use super::DesktopSurfacesState;
use super::models::{AppsSubTab, SettingsTab};
use super::settings_integrations::{
    apps_sheet, providers_sheet, settings_apps_body, settings_browser_body, settings_providers_body,
};
use super::settings_personal::{
    memory_sheet, settings_appearance_body, settings_general_body, settings_memory_body,
};
use super::settings_system::{devices_sheet, settings_host_devices_body, settings_updates_body, updates_sheet};
use super::settings_workspace::{
    personas_sheet, projects_sheet, routines_sheet, settings_hapstack_body, settings_personas_body,
    settings_projects_body, settings_routines_body,
};
use super::ui::{BODY, META, SECTION_GAP, Sheet, neutral_focus, txt};
use crate::{appearance::ThemeColors, browser, hugeicons, icons};
use rune::{Curve, Cursor, Easing, El, Icon, Key, ScrollSpec, Shadow, TextEdit, TextStyle, Transition, Tx, col, el, icon, row, text_input};

struct SettingsGroup {
    label: &'static str,
    tabs: &'static [SettingsTab],
}

const GROUPS: &[SettingsGroup] = &[
    SettingsGroup { label: "Personal", tabs: &[SettingsTab::General, SettingsTab::Appearance, SettingsTab::Memory] },
    SettingsGroup { label: "Agents", tabs: &[SettingsTab::Providers, SettingsTab::Personas, SettingsTab::Routines] },
    SettingsGroup { label: "Tools", tabs: &[SettingsTab::Apps, SettingsTab::Hapstack, SettingsTab::Browser] },
    SettingsGroup { label: "Workspace", tabs: &[SettingsTab::Projects] },
    SettingsGroup { label: "System", tabs: &[SettingsTab::HostDevices, SettingsTab::Updates] },
];

const TITLE: TextStyle = TextStyle::new(17., 600.).lh(24.);
/// Below this width the sidebar becomes a drawer over the page, and rows stack.
pub(crate) const SETTINGS_WIDE_MIN_WIDTH: f32 = 740.;
/// Below this width, a name, its field and its buttons no longer share a line beside the sidebar.
pub(crate) const SETTINGS_FORM_MIN_WIDTH: f32 = 900.;
pub(crate) const NAV_WIDTH: f32 = 224.;
const DRAWER_WIDTH: f32 = 272.;
/// The search field, the page title and Close share this band, whatever page is open.
const HEADER_HEIGHT: f32 = 56.;
const PAGE_WIDTH: f32 = 720.;
/// Room under the last row, so it can always scroll clear of an error at the bottom.
const PAGE_END: f32 = 88.;

const MEMORY: Icon = hugeicons::BRAIN;
const APPEARANCE: Icon = hugeicons::PALETTE;
const PROJECTS: Icon = hugeicons::FOLDER;
const ROUTINES: Icon = hugeicons::CALENDAR_CLOCK;
const PROVIDERS: Icon = hugeicons::CPU;
const APPS: Icon = hugeicons::LAYOUT_GRID;
const DEVICES: Icon = hugeicons::NETWORK;
const UPDATES: Icon = hugeicons::DOWNLOAD;

fn tab_icon(tab: SettingsTab) -> &'static Icon {
    match tab {
        SettingsTab::General => &icons::SETTINGS,
        SettingsTab::Memory => &MEMORY,
        SettingsTab::Appearance => &APPEARANCE,
        SettingsTab::Projects => &PROJECTS,
        SettingsTab::Personas => &icons::PERSONAS,
        SettingsTab::Routines => &ROUTINES,
        SettingsTab::Hapstack => &icons::HAPSTACK,
        SettingsTab::Providers => &PROVIDERS,
        SettingsTab::Apps => &APPS,
        SettingsTab::Browser => &browser::GLOBE,
        SettingsTab::HostDevices => &DEVICES,
        SettingsTab::Updates => &UPDATES,
    }
}

fn close_settings_button<S: 'static>(write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool) -> El {
    neutral_focus(row(), c).key("settings-close").size(36., 36.).center()
        .radius(9.).continuous_corners().hover_fill(c.hover).press_fill(c.active)
        .role("button").label("Close settings").help("Close settings (Esc)")
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(el().key("settings-close-face").size(28., 28.).center().radius(7.)
            .continuous_corners().a11y_hidden()
            .child(icon(&icons::CLEAR, 14.).color(c.secondary)))
        .on_press_tx(move |root: &mut S, tx| {
            write(root).dismiss_settings();
            tx.instant();
            tx.focus_when_shown(if narrow { "message" } else { "settings" }, tx.by_keys());
        })
}

fn summary(tab: SettingsTab) -> &'static str {
    match tab {
        SettingsTab::General => "Replies & dictation",
        SettingsTab::Memory => "What Tot remembers",
        SettingsTab::Appearance => "Fonts, themes & motion",
        SettingsTab::Projects => "Folders & repositories",
        SettingsTab::Personas => "Custom agents",
        SettingsTab::Routines => "Scheduled tasks",
        SettingsTab::Hapstack => "Workflow tools",
        SettingsTab::Providers => "Models & providers",
        SettingsTab::Apps => "Plugins & MCP servers",
        SettingsTab::Browser => "Sign-in & tab privacy",
        SettingsTab::HostDevices => "Pairing & workers",
        SettingsTab::Updates => "Versions & release notes",
    }
}

/// One setting search can open directly: its page scrolls to `key` and focuses it.
pub(super) struct Setting {
    pub(super) tab: SettingsTab,
    pub(super) label: &'static str,
    pub(super) key: &'static str,
    /// Other words people use for it.
    words: &'static str,
    needs: Needs,
}

/// The access that makes a setting's control usable. Without it, search still shows the row.
#[derive(Clone, Copy)]
enum Needs {
    Nothing,
    SettingsAccess,
    FullControl,
    /// Listed only in the app that runs the host on this computer.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    HostingHere,
}
use Needs::{FullControl, Nothing, SettingsAccess};

const fn setting(tab: SettingsTab, label: &'static str, key: &'static str, words: &'static str, needs: Needs) -> Setting {
    Setting { tab, label, key, words, needs }
}

pub(super) const SETTINGS: &[Setting] = &[
    setting(SettingsTab::General, "Your name", "settings-owner-name", "my owner name", SettingsAccess),
    setting(SettingsTab::General, "Assistant name", "settings-nickname", "nickname rename tot", SettingsAccess),
    setting(SettingsTab::General, "Detailed replies", "settings-detailed-replies", "verbose explain", SettingsAccess),
    setting(SettingsTab::General, "Progress updates", "settings-progress-updates", "status notifications", SettingsAccess),
    setting(SettingsTab::General, "Suggested replies", "settings-prompt-suggestions", "prompt suggestions tab", SettingsAccess),
    #[cfg(target_os = "linux")]
    setting(SettingsTab::General, "Keep running in the tray", "settings-keep-in-tray", "close window background quit host", Needs::HostingHere),
    setting(SettingsTab::General, "Clean up old tool output", "settings-old-tool-cleanup", "storage database history retention reasoning", SettingsAccess),
    setting(SettingsTab::General, "Custom instructions", "settings-instructions", "rules guidance prompt", SettingsAccess),
    #[cfg(not(target_os = "ios"))]
    setting(SettingsTab::General, "Record audio for models", "settings-record-audio", "microphone voice dictation", Nothing),
    #[cfg(not(target_os = "ios"))]
    setting(SettingsTab::General, "Remove filler words", "settings-dictation-cleanup", "dictation voice um uh", Nothing),
    setting(SettingsTab::Appearance, "Color mode", "appearance-mode-system", "dark mode light mode colour system", Nothing),
    setting(SettingsTab::Appearance, "Theme sync", "appearance-target-device", "save theme changes to location sync device", Nothing),
    setting(SettingsTab::Appearance, "Animate the Tot orb", "settings-motion-toggle", "reduced motion animation", SettingsAccess),
    #[cfg(not(target_os = "ios"))]
    setting(SettingsTab::Appearance, "Interface font", "appearance-font-OpenMono", "ui font fonts typography", Nothing),
    #[cfg(not(target_os = "ios"))]
    setting(SettingsTab::Appearance, "Thread font", "appearance-thread-font-OpenMono", "chat font message font fonts typography", Nothing),
    setting(SettingsTab::Memory, "Search memories", "memory-search", "find remembered", Nothing),
    setting(SettingsTab::Providers, "Main conversation model", "lead-model-picker-toggle", "lead model default", SettingsAccess),
    setting(SettingsTab::Providers, "Worker model", "worker-model-picker-toggle", "default model workers", SettingsAccess),
    setting(SettingsTab::Providers, "Check for provider updates automatically", "providers-update-checks-toggle", "cli version", SettingsAccess),
    setting(SettingsTab::Personas, "New persona", "persona-new", "create add persona agent", SettingsAccess),
    setting(SettingsTab::Apps, "Provider extensions", "apps-subtab-provider", "plugins apps", Nothing),
    setting(SettingsTab::Apps, "MCP servers", "apps-subtab-direct", "connections add server tools", Nothing),
    setting(SettingsTab::Hapstack, "Hapstack skills", "settings-hapstack-toggle", "enable turn off playbooks", SettingsAccess),
    setting(SettingsTab::Projects, "Add project", "projects-browse", "register repository folder", FullControl),
    setting(SettingsTab::Projects, "Group repositories", "projects-group", "repository groups", FullControl),
    setting(SettingsTab::Projects, "Import from T3 Code", "projects-import-endpoint", "t3 endpoint", FullControl),
    setting(SettingsTab::HostDevices, "Private connection", "network-tailscale-toggle", "tailscale https remote access", FullControl),
    setting(SettingsTab::HostDevices, "Pair a device", "pair-device-toggle", "pairing qr code iphone phone", FullControl),
    setting(SettingsTab::HostDevices, "Add a Tot host", "host-link-input", "link host computer", FullControl),
    setting(SettingsTab::Updates, "Update channel", "updates-channel-stable", "stable latest", Nothing),
];

/// A row of the sidebar: a page, or one setting on a page.
#[derive(Clone, Copy)]
enum Found {
    Page(SettingsTab),
    Setting(&'static Setting),
}

impl Found {
    /// Its row's key: a page's own in the sidebar, and a result's while searching.
    fn key(self, searching: bool) -> String {
        match self {
            Self::Page(tab) if !searching => tab.key().into(),
            Self::Page(tab) => format!("settings-result-{}", tab.key()),
            Self::Setting(setting) => format!("settings-result-{}", setting.key),
        }
    }

    fn tab(self) -> SettingsTab {
        match self {
            Self::Page(tab) => tab,
            Self::Setting(setting) => setting.tab,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Page(tab) => tab.label(),
            Self::Setting(setting) => setting.label,
        }
    }

    /// Best match first; `None` when the query isn't about this. Whole words come before parts
    /// of words, and titles before the words behind them.
    fn rank(self, query: &str) -> Option<u8> {
        let label = self.label().to_ascii_lowercase();
        let (about, words) = match self {
            Self::Page(tab) => (summary(tab).to_ascii_lowercase(), tab.keywords().to_ascii_lowercase()),
            Self::Setting(setting) => (String::new(), setting.words.to_owned()),
        };
        let all = format!("{label} {words}");
        let opens = |text: &str, end: &str| text.strip_prefix(query)
            .map(|rest| rest.strip_prefix(end).unwrap_or(rest))
            .is_some_and(|rest| !rest.starts_with(char::is_alphanumeric));
        let whole = |text: &str| query.split_whitespace()
            .all(|term| text.split(|c: char| !c.is_alphanumeric()).any(|word| word == term));
        let part = |text: &str| query.split_whitespace().all(|term| text.contains(term));
        let page = u8::from(matches!(self, Self::Page(_)));
        Some(if opens(&label, "s") {
            0
        } else if opens(&about, "") {
            1
        } else if whole(&label) {
            2
        } else if label.starts_with(query) {
            3
        } else if part(&label) {
            4
        } else if whole(&all) {
            5 + page
        } else if match self { Self::Page(tab) => tab.matches_query(query), Self::Setting(_) => part(&all) } {
            7 + page
        } else {
            return None;
        })
    }
}

/// Every page in order without a query; otherwise the pages and settings it matches, best first.
fn results(query: &str, hosting_here: bool) -> Vec<Found> {
    let query = query.trim().to_ascii_lowercase();
    let pages = SettingsTab::ALL.iter().copied().map(Found::Page);
    if query.is_empty() {
        return pages.collect();
    }
    let mut found: Vec<_> = pages.chain(SETTINGS.iter().filter(|setting| hosting_here || !matches!(setting.needs, Needs::HostingHere)).map(Found::Setting))
        .filter_map(|entry| Some((entry.rank(&query)?, entry))).collect();
    found.sort_by_key(|(rank, _)| *rank);
    found.into_iter().map(|(_, entry)| entry).collect()
}

/// Settings on a view inside their page can't open while that page's own switch is off for a save.
fn can_open(s: &DesktopSurfacesState, found: Found) -> bool {
    let Found::Setting(setting) = found else { return true };
    !s.mutation.is_pending() || !(setting.key.starts_with("apps-subtab-")
        || setting.tab == SettingsTab::Projects && s.project_detail.is_some())
}

/// Shows the view that holds a setting. Returns the control to focus there, and why another
/// one takes its place when unfinished work keeps the current view open.
fn reveal(s: &mut DesktopSurfacesState, setting: &Setting) -> (String, Option<&'static str>) {
    if setting.tab == SettingsTab::Projects && s.project_detail.is_some() {
        if let Some(held) = s.project_details_unfinished() {
            return (held.0, Some(held.1));
        }
        s.close_project_details();
    }
    match setting.key {
        "apps-subtab-provider" => s.show_apps_subtab(AppsSubTab::ProviderApps),
        "apps-subtab-direct" => s.show_apps_subtab(AppsSubTab::DirectConnections),
        // An open form stands in for the button that opens it.
        "persona-new" if s.persona_form_open || s.persona_edit_previous_id.is_some() => return ("persona-name-input".into(), None),
        "projects-group" if s.group_members.is_some() => return ("group-name".into(), None),
        _ => {}
    }
    (setting.key.into(), None)
}

/// Opens a setting as its search result does.
#[cfg(test)]
pub(super) fn open_setting(s: &mut DesktopSurfacesState, key: &str, tx: &mut Tx) {
    let setting = SETTINGS.iter().find(|setting| setting.key == key).unwrap();
    open_found(s, Found::Setting(setting), false, tx);
}

fn open_found(s: &mut DesktopSurfacesState, found: Found, narrow: bool, tx: &mut Tx) {
    if !can_open(s, found) {
        return;
    }
    let tab = found.tab();
    tx.instant();
    let (mut key, mut held) = if let Found::Setting(setting) = found { reveal(s, setting) } else { Default::default() };
    if tab == s.settings_tab && matches!(found, Found::Page(_)) {
        // The page is already here, with any review it has open.
        close_list(s);
    } else {
        s.select_settings_tab(tab);
    }
    // An editor over the page keeps its draft and the keyboard; a question just closes.
    let sheet = |s: &DesktopSurfacesState| open_sheet(s, |s| s, &s.colors(true), narrow, &Default::default());
    if matches!(found, Found::Setting(_)) && held.is_none() && sheet(s).is_some() {
        s.cancel_settings_confirmation();
        if let Some(sheet) = sheet(s) && sheet.focus != key {
            key = sheet.focus;
            held = Some("Finish or close this first, then search again.");
        }
    }
    if let Some(held) = held {
        s.settings_notice = Some(held.into());
    }
    if let Found::Setting(setting) = found {
        tx.scroll_center_in_instant("settings-scroll", key.clone());
        let scopes = s.scopes();
        if match setting.needs {
            Nothing => true,
            SettingsAccess => scopes.can_write_settings,
            FullControl => scopes.can_manage_limits,
            Needs::HostingHere => s.hosting_here,
        } {
            // A field left focused on another page would take focus back as that page returns.
            for field in [&mut s.owner_name_edit, &mut s.nickname_edit, &mut s.instructions_edit,
                &mut s.memory_search, &mut s.project_import_endpoint, &mut s.host_link_input] {
                field.focused = false;
            }
            tx.focus_when_shown(key, true);
            return;
        }
    } else {
        tx.scroll_to_instant("settings-scroll", 0., 0.);
    }
    focus_page(tab, narrow, tx);
}

fn open_page(s: &mut DesktopSurfacesState, tab: SettingsTab, narrow: bool, tx: &mut Tx) {
    tx.instant();
    if s.settings_tab == tab {
        close_list(s);
    } else {
        s.select_settings_tab(tab);
        tx.scroll_to_instant("settings-scroll", 0., 0.);
    }
    focus_page(tab, narrow, tx);
}

/// The open page's row keeps the keyboard. Where the drawer took that row with it, the button
/// that brings it back does.
fn focus_page(tab: SettingsTab, narrow: bool, tx: &mut Tx) {
    tx.focus_when_shown(if narrow { "settings-directory-toggle" } else { tab.key() }, tx.by_keys());
}

/// Move to the search field, opening the drawer that holds it in a narrow window.
pub(crate) fn focus_search(s: &mut DesktopSurfacesState, tx: &mut Tx) {
    s.settings_directory_open = true;
    tx.focus_when_shown("settings-search", true);
    s.settings_search.anchor = 0;
    s.settings_search.focus = s.settings_search.text.len();
}

fn searching(s: &DesktopSurfacesState) -> bool {
    !s.settings_search.text.trim().is_empty()
}

/// Whether a narrow window shows the sidebar over the page, which can't be reached until it closes.
fn drawer_open(s: &DesktopSurfacesState, narrow: bool) -> bool {
    narrow && (s.settings_directory_open || searching(s))
}

fn close_list(s: &mut DesktopSurfacesState) {
    s.settings_directory_open = false;
    s.settings_search = TextEdit::new("");
}

fn clear_search(s: &mut DesktopSurfacesState, tx: &mut Tx) {
    s.settings_search = TextEdit::new("");
    tx.focus("settings-search", tx.by_keys());
    tx.scroll_to_instant("settings-nav-scroll", 0., 0.);
}

fn surface<S: 'static>(write: fn(&mut S) -> &mut DesktopSurfacesState, narrow: bool) -> El {
    col().key("settings-surface").grow(1.).min_w(0.).w_full().h_full().min_h(0.)
        .on_key_preview(move |root: &mut S, ev, tx| {
            if ev.mods.shift || ev.mods.alt { return false; }
            if ev.is_command('f') || ev.is_command('k') {
                focus_search(write(root), tx);
                return true;
            }
            if ev.mods.ctrl || ev.mods.cmd { return false; }
            if ev.key == Key::Escape {
                let state = write(root);
                // An open search or drawer hears Escape itself, wherever focus is.
                if drawer_open(state, narrow) || searching(state) { return false; }
                // Rune previews the parent first. Let an edited name handle its own Cancel.
                if matches!(tx.focused(), Some("settings-owner-name" | "settings-nickname")) { return false; }
                if state.composer_model_open {
                    state.close_composer_model_picker();
                } else if !state.escape_settings_sheet() {
                    state.dismiss_settings();
                    tx.focus_when_shown(if narrow { "message" } else { "settings" }, tx.by_keys());
                }
                tx.instant();
                return true;
            }
            let Some(key) = tx.focused() else { return false; };
            let s = write(root);
            let search = key == "settings-search";
            if !search && !key.starts_with("settings-result-") && !key.starts_with("settings-tab-") {
                return false;
            }
            if !matches!(ev.key, Key::Down | Key::Up | Key::Home | Key::End) { return false; }
            let searching = searching(s);
            let mut found = results(&s.settings_search.text, s.hosting_here);
            found.retain(|entry| can_open(s, *entry));
            let next = if search {
                match ev.key {
                    Key::Down => found.first(),
                    Key::Up => found.last(),
                    _ => return false,
                }
            } else if let Some(i) = found.iter().position(|entry| entry.key(searching) == key) {
                match ev.key {
                    Key::Down => found.get(i + 1),
                    Key::Up => i.checked_sub(1).and_then(|prev| found.get(prev)),
                    Key::Home => found.first(),
                    Key::End => found.last(),
                    _ => return false,
                }
            } else {
                return false;
            };
            if let Some(entry) = next {
                tx.focus(entry.key(searching), true);
                tx.scroll_into_view_in("settings-nav-scroll", entry.key(searching));
            } else {
                tx.focus("settings-search", true);
            }
            true
        })
}

fn search<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool, show_shortcut: bool) -> El {
    let action = if !s.settings_search.text.is_empty() {
        Some(
        neutral_focus(el(), c).key("settings-search-clear").role("button").label("Clear search")
            .size(20., 20.).radius(5.).center().focusable(true).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.hover).child(icon(&icons::CLEAR, 12.).color(c.secondary))
            .on_press_tx(move |root: &mut S, tx| clear_search(write(root), tx)))
    } else {
        show_shortcut.then(|| {
            let shortcut = if cfg!(target_os = "macos") { "⌘K" } else { "Ctrl K" };
            el().key("settings-search-shortcut").px(4.).h(18.).center().radius(4.)
                .border(1., super::ui::hairline(c)).a11y_hidden()
                .child(txt(shortcut, TextStyle::new(10., 500.).lh(14.), c.secondary))
        })
    };
    super::ui::field_box(row().key("settings-search-box").w_full().h(32.).px(9.).gap(7.).items_center(), c, 8.)
        .focus_within_ring(1., -1., c.secondary.alpha(if c.dark { 0.58 } else { 0.72 }))
        .focus_ring_radius(8.)
        .child(icon(&icons::SEARCH, 14.).color(c.secondary))
        .child(
            text_input(&s.settings_search, BODY).single_line().no_focus_ring()
                .key("settings-search").grow(1.).min_w(0.).h(28.).py(4.)
                .label("Search settings").placeholder("Search", c.muted).color(c.text)
                // Spoken only: a tooltip here would cover the first results.
                .description("Use the arrow keys to browse results. Enter opens the highlighted one. Esc clears the search.")
                .on_edit(move |root: &mut S| &mut write(root).settings_search)
                .on_input_change(|_: &mut S, tx| tx.scroll_to_instant("settings-nav-scroll", 0., 0.))
                .on_submit(move |root: &mut S, tx| {
                    let state = write(root);
                    let query = state.settings_search.text.trim();
                    if !query.is_empty() && let Some(found) = results(query, state.hosting_here).into_iter().find(|found| can_open(state, *found)) {
                        open_found(state, found, narrow, tx);
                    }
                }),
        )
        .children(action)
}

/// Every page by group, or what the query matches in the same place.
fn directory<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let searching = searching(s);
    let found = results(&s.settings_search.text, s.hosting_here);
    // What Enter opens from the field.
    let first = (searching && s.settings_search.focused).then(|| found.iter().find(|found| can_open(s, **found)).map(|found| found.key(true))).flatten();
    let item = |found: Found| {
        let tab = found.tab();
        let page = matches!(found, Found::Page(_));
        let context = if page { summary(tab) } else { tab.label() };
        let open = can_open(s, found);
        let active = !searching && s.settings_tab == tab;
        let key = found.key(searching);
        let ready = first.as_ref() == Some(&key);
        let line = row().key(key).w_full().min_h(if searching { 44. } else if narrow { 36. } else { 32. })
            .px(9.).py(4.).gap(9.).items_center().radius(8.).continuous_corners()
            .role(if searching { "option" } else { "tab" })
            .label(if page { found.label().to_owned() } else { format!("{}, {}", found.label(), tab.label()) })
            .description(context).checked(if searching { ready } else { active })
            .focusable(true).press_on_return().cursor(Cursor::Pointer).hover_group()
            .hover_fill(if active { c.active } else { c.hover }).press_fill(c.active).focus_ring(1.5, 0., c.secondary)
            .child(icon(tab_icon(tab), 16.).color(if active { c.text } else { c.secondary }))
            .child(col().min_w(0.).grow(1.)
                .child(txt(found.label(), super::ui::LABEL, if active || searching { c.text } else { c.secondary })
                    .group_color(c.text).w_full().wrap())
                .children(searching.then(|| txt(context, META, c.secondary).w_full().wrap())))
            .disabled(!open).opacity(if open { 1. } else { 0.55 })
            .on_press_tx(move |root: &mut S, tx| match found {
                Found::Page(tab) => open_page(write(root), tab, narrow, tx),
                Found::Setting(_) => open_found(write(root), found, narrow, tx),
            });
        if active { crate::workspace_view::rail_selected(line, c) } else if ready { line.fill(c.hover) } else { line }
    };
    let section = |label: &str, entries: Vec<El>| col().w_full().gap(3.)
        .child(txt(label, META, c.muted).px(9.).pb(1.).role("heading").level(2))
        .child(col().w_full().gap(1.).role(if searching { "listbox" } else { "tablist" }).label(label).children(entries));
    let mut list = col().key("settings-directory").w_full().gap(13.).px(10.).pt(2.).pb(14.);
    if searching {
        list = list.child(match found.len() {
            0 => col().key("settings-empty").role("status").w_full().px(9.).py(8.).gap(3.)
                .child(txt("No settings found", super::ui::LABEL, c.text))
                .child(txt("Try “font” or “dictation”.", META, c.secondary).w_full().wrap()),
            n => {
                let count = if n == 1 { "1 result".to_owned() } else { format!("{n} results") };
                section(&count, found.into_iter().map(item).collect())
            }
        });
    } else {
        for group in GROUPS {
            list = list.child(section(group.label, group.tabs.iter().map(|tab| item(Found::Page(*tab))).collect()));
        }
    }
    col().key("settings-nav-scroll").w_full().grow(1.).min_h(0.)
        .scroll(ScrollSpec { stick_bottom: false }).child(list)
}

/// Search and every page, always on the left: beside the page, or over it in a narrow window.
fn sidebar<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool, dialog: bool) -> El {
    let rail = col().key("settings-nav-sidebar").role("navigation").label("Settings pages")
        .h_full().min_h(0.).fill(c.chrome).border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(row().w_full().h(HEADER_HEIGHT).px(10.).items_center().child(search(s, write, c, narrow, dialog)))
        .child(directory(s, write, c, narrow));
    let rail = if narrow { rail.w(DRAWER_WIDTH) } else { rail.w(NAV_WIDTH) };
    if !searching(s) && !drawer_open(s, narrow) { return rail; }
    rail.on_escape(move |root: &mut S, tx| {
        let s = write(root);
        if s.settings_search.text.is_empty() {
            close_list(s);
            tx.focus_when_shown("settings-directory-toggle", tx.by_keys());
        } else {
            clear_search(s, tx);
        }
        tx.instant();
    })
}

/// How the last change went, when it fits whole beside the title at the least width this layout
/// is used for. Longer notes go under the page.
fn header_status(s: &DesktopSurfacesState, narrow: bool) -> Option<&str> {
    let room = if narrow { 189. } else { 400. };
    let badge = if s.settings_tab == SettingsTab::Apps { 56. } else { 0. };
    let taken = s.settings_tab.label().chars().count() as f32 * 9. + badge;
    s.settings_notice.as_deref().filter(|note| taken + note.chars().count() as f32 * 6.4 <= room)
}

/// The open page's name, what just happened to it, and Close: in one place on every page.
fn header<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool, side: f32) -> El {
    let quiet = super::ui::readable_ink(c.panel, c.muted);
    let title = row().w_full().max_w(PAGE_WIDTH + 2. * side).h_full().px(side).gap(10.).items_center()
        .child(txt(s.settings_tab.label(), TITLE, c.text).key("settings-title").role("heading").level(1).max_lines(1))
        .children((s.settings_tab == SettingsTab::Apps).then(|| super::ui::state_pill("Alpha", c.paused_bg, c.paused)))
        .children(header_status(s, narrow).map(|note| row().key("settings-status").grow(1.).min_w(0.).gap(5.).items_center()
            .children((!note.ends_with('…')).then(|| icon(&icons::CHECK, 12.).color(c.working)))
            .child(txt(note, META, quiet).role("status").shrink().min_w(0.).truncate().help(note))));
    let bar = row().key(if narrow { "settings-nav-narrow" } else { "settings-header" }).w_full().h(HEADER_HEIGHT);
    let bar = if narrow {
        bar.pl(8.).pr(48.).items_center().child(neutral_focus(row(), c).key("settings-directory-toggle").size(36., 36.).center()
            .radius(9.).continuous_corners().hover_fill(c.hover).press_fill(c.active)
            .role("button").label("All settings").help("All settings").expanded(drawer_open(s, narrow))
            .focusable(true).press_on_return().cursor(Cursor::Pointer)
            .child(icon(&hugeicons::PANEL_LEFT, 17.).color(c.secondary))
            // The field Settings opens on is in the drawer here, so its button starts with the keyboard.
            .on_mount(|_: &mut S, tx| if tx.focused().is_none() { tx.focus_when_shown("settings-directory-toggle", tx.by_keys()) })
            .on_press_tx(move |root: &mut S, tx| {
                tx.instant();
                write(root).settings_directory_open = true;
                tx.scroll_to_instant("settings-nav-scroll", 0., 0.);
                tx.focus_when_shown("settings-search", tx.by_keys());
            }))
            .child(title.px(6.).grow(1.).w(0.).min_w(0.))
    } else {
        bar.justify_center().child(title.pr(48.))
    };
    bar.child(close_settings_button(write, c, narrow).pin(None, Some(10.), Some(if narrow { 8. } else { 12. }), None))
}

impl DesktopSurfacesState {
    /// The Appearance sync confirmation as a window overlay: centered on the whole window
    /// (whatever the sidebar, split or narrow layout) just below the chrome band at `top`.
    /// It fades in place. Its lifetime stays the poll deadline in `appearance_toast_until`.
    pub(crate) fn appearance_toast(&self, c: &ThemeColors, top: f32) -> Option<El> {
        if self.settings_tab != SettingsTab::Appearance || self.appearance_toast_until.is_none() {
            return None;
        }
        let toast = row()
            .key("appearance-sync-toast")
            .role("status")
            .label("Appearance saved and synced across devices")
            .max_w(420.)
            .shrink()
            .min_w(0.)
            .h(34.)
            .px(14.)
            .gap(7.)
            .items_center()
            .radius(17.)
            .continuous_corners()
            .fill(c.raised)
            .border_gradient(1., c.shine, c.edge)
            .box_shadow(Shadow { x: 0., y: 6., blur: 18., spread: 0., color: c.shadow, inset: false })
            .transition(Transition::opacity())
            .transition_motion(
                Curve::tween(0.22, Easing::EASE_OUT),
                Curve::tween(0.16, Easing::EASE_IN),
            )
            .child(icon(&icons::STATUS_DONE, 14.).color(c.working))
            .child(txt("Appearance saved and synced across devices", META, c.text).shrink().min_w(0.).max_lines(1));
        Some(
            row()
                .key("appearance-sync-toast-layer")
                .pin(Some(0.), Some(top), Some(0.), None)
                .px(16.)
                .justify_center()
                .child(toast),
        )
    }
}

pub fn settings_view<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    stacked: bool,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    dialog: bool,
) -> El {
    let content = settings_content(s, write, c, narrow, stacked, marks, dialog);
    let inspection = s.project_inspection.as_ref().filter(|_| s.settings_tab == SettingsTab::Projects);
    col().key("settings-project-review").w_full().h_full().min_h(0.)
        .child(if inspection.is_some() { content.inert().a11y_hidden() } else { content })
        .children(inspection.map(|inspection| el().key("project-review-scrim").pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .center().padding(14.).fill(rune::Color::BLACK.alpha(if c.dark { 0.44 } else { 0.24 }))
            .child(super::settings_workspace::remove_dialog(s, inspection, write, c))))
}

/// The editor or decision the open page has over it.
fn open_sheet<S: 'static>(
    s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
) -> Option<Sheet> {
    match s.settings_tab {
        SettingsTab::Memory => memory_sheet(s, write, c),
        SettingsTab::Projects => projects_sheet(s, write, c, marks),
        SettingsTab::Personas => personas_sheet(s, write, c, narrow),
        SettingsTab::Routines => routines_sheet(s, write, c),
        SettingsTab::Providers => providers_sheet(s, write, c),
        SettingsTab::Apps => apps_sheet(s, write, c),
        SettingsTab::HostDevices => devices_sheet(s, write, c),
        SettingsTab::Updates => updates_sheet(s, write, c),
        _ => None,
    }
}

fn settings_content<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    stacked: bool,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    dialog: bool,
) -> El {
    let content = col().w_full().max_w(PAGE_WIDTH).gap(SECTION_GAP).pt(4.).pb(PAGE_END);
    let content = match s.settings_tab {
        SettingsTab::General => settings_general_body(s, write, c, content, narrow, stacked),
        SettingsTab::Memory => settings_memory_body(s, write, c, content),
        SettingsTab::Appearance => settings_appearance_body(s, write, c, content, narrow),
        SettingsTab::Projects => settings_projects_body(s, write, c, content, marks),
        SettingsTab::Personas => settings_personas_body(s, write, c, content, narrow),
        SettingsTab::Routines => settings_routines_body(s, write, c, content, narrow),
        SettingsTab::Hapstack => settings_hapstack_body(s, write, c, content),
        SettingsTab::Providers => settings_providers_body(s, write, c, content),
        SettingsTab::Apps => settings_apps_body(s, write, c, content),
        SettingsTab::Browser => settings_browser_body(s, write, c, content),
        SettingsTab::HostDevices => settings_host_devices_body(s, write, c, content),
        SettingsTab::Updates => settings_updates_body(s, write, c, content),
    };
    let sheet = open_sheet(s, write, c, narrow, marks);

    let side = if narrow { 14. } else { 28. };
    let alert = alert(s, write, c, narrow);
    let scroll = col().key("settings-scroll").w_full().grow(1.).min_h(0.).px(side).items_center()
        .scroll(ScrollSpec { stick_bottom: false }).scroll_edge_fade(16.).child(content);
    let page = col().key("settings-page").role("region").label(s.settings_tab.label()).w_full().grow(1.).min_h(0.);
    let page = if let Some(sheet) = sheet {
        page.child(scroll.inert().a11y_hidden()).child(sheet_layer::<S>(sheet, alert, c, narrow))
    } else {
        page.child(scroll).children(alert.map(|alert| row().key("settings-alert-layer")
            .pin(Some(side), None, Some(side), Some(14.)).justify_center().child(alert.w_full().max_w(PAGE_WIDTH))))
    };
    let main = col().key("settings-main").grow(1.).min_w(0.).h_full().min_h(0.)
        .child(header(s, write, c, narrow, side)).child(page);

    let shell = surface(write, narrow);
    if !narrow {
        return shell.child(row().key("settings-layout").w_full().h_full().min_h(0.)
            .child(sidebar(s, write, c, false, dialog)).child(main));
    }
    if !drawer_open(s, narrow) { return shell.child(main); }
    // The drawer covers the page, which stays where it was; pressing the page puts it away.
    shell.child(main.inert())
        .child(el().key("settings-directory-scrim").pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .fill(rune::Color::BLACK.alpha(if c.dark { 0.4 } else { 0.2 })).transition(Transition::none())
            .on_press(move |root: &mut S| close_list(write(root))))
        .child(sidebar(s, write, c, true, false).pin(Some(0.), Some(0.), None, Some(0.))
            .shadow(8., 28., c.shadow.alpha(if c.dark { 0.5 } else { 0.18 })).transition(Transition::none()))
}

/// What went wrong, or a note too long for the header, over the foot of the page: it takes no
/// room from the rows and stays until it's dismissed or the next change replaces it.
fn alert<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool) -> Option<El> {
    enum Source { Change, Read, Update, Notice }
    let tab = s.settings_tab;
    let error = s.settings_error.as_deref().map(|message| (message, Source::Change))
        .or_else(|| s.settings_read_errors.get(&tab).map(|message| (message.as_str(), Source::Read)))
        .or_else(|| s.fleet.feedback.as_deref().filter(|_| tab == SettingsTab::Updates).map(|message| (message, Source::Update)))
        .filter(|(message, _)| !(tab == SettingsTab::Updates && super::fleet::disconnected(message)));
    let (message, source, tone) = match error {
        Some((error, source)) => (error, source, c.error),
        None => (s.settings_notice.as_deref().filter(|_| header_status(s, narrow).is_none())?, Source::Notice, c.secondary),
    };
    let is_error = !matches!(source, Source::Notice);
    let base = if c.dark { c.raised } else { c.panel };
    Some(row().key("settings-alert").px(12.).py(8.).gap(9.).items_center().radius(10.).continuous_corners()
        .fill(base.mix(tone, 0.06)).border(1., tone.alpha(0.35))
        .shadow(4., 16., c.shadow.alpha(if c.dark { 0.45 } else { 0.14 }))
        .transition(Transition::none())
        .child(icon(if is_error { &icons::STATUS_WAITING } else { &icons::CHECK }, 14.).color(tone))
        .child(txt(message, super::ui::SETTINGS_NOTE, c.text).key("settings-alert-text")
            .role(if is_error { "alert" } else { "status" }).grow(1.).min_w(0.).wrap_anywhere())
        .child(neutral_focus(el(), c).key("settings-alert-dismiss").role("button").label("Dismiss message")
            .size(24., 24.).radius(6.).center().focusable(true).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.hover).child(icon(&icons::CLEAR, 12.).color(c.secondary))
            .on_press(move |root: &mut S| {
                let s = write(root);
                match source {
                    Source::Change => s.settings_error = None,
                    Source::Read => { s.settings_read_errors.remove(&tab); }
                    Source::Update => s.fleet.feedback = None,
                    Source::Notice => s.settings_notice = None,
                }
            })))
}

/// An open editor or decision over its page. It grows downward, so what's in it stays put too.
fn sheet_layer<S: 'static>(sheet: Sheet, alert: Option<El>, c: &ThemeColors, narrow: bool) -> El {
    let focus = sheet.focus.clone();
    let clear = rune::Color::TRANSPARENT;
    col().key(format!("settings-sheet/{}", sheet.focus)).pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .items_center().px(if narrow { 10. } else { 24. }).pt(if narrow { 4. } else { 12. }).pb(14.)
        .fill(c.panel.alpha(0.74)).transition(Transition::none()).instant_changes()
        .on_mount(move |_: &mut S, tx| tx.focus_when_shown(focus.clone(), true))
        .child(col().key("settings-sheet").w_full().max_w(560.).min_h(0.).shrink()
            .fill(if c.dark { c.raised } else { c.panel }).radius(14.).clip_rounded(14.).continuous_corners()
            .border(1., super::ui::hairline(c)).shadow(10., 34., c.shadow.alpha(if c.dark { 0.55 } else { 0.18 }))
            .focus_return(sheet.back)
            .child(col().key("settings-sheet-scroll").w_full().min_h(0.).shrink()
                .scroll(ScrollSpec { stick_bottom: false })
                .child(sheet.body.w_full().fill(clear).border(0., clear).radius(0.)))
            .children(alert.map(|alert| el().w_full().px(12.).pb(12.).child(alert.w_full()))))
}

#[cfg(test)]
mod tests {
    use crate::{State, on_key, tests::{find, press, settle, state}, workspace_view};
    use rune::{Env, Key, KeyEvent, Mods, Runtime};

    #[test]
    fn settings_search_finds_providers_by_every_supported_name() {
        use super::{Found, SettingsTab, results};
        for name in ["codex", "ChatGPT", "chat gpt", "OpenAI", "Claude", "Claude Code", "Anthropic", "OpenCode",
            "open code", "Grok", "xAI", "Pi", "Antigravity", "Gemini", "Google"] {
            assert!(results(name, false).iter().any(|found| matches!(found, Found::Page(SettingsTab::Providers))), "{name}");
        }
    }

    #[test]
    fn settings_search_ranks_whole_words_before_parts_of_words() {
        use super::{Found, results};
        let labels = |query: &str| results(query, false).into_iter().map(Found::label).collect::<Vec<_>>();
        let model = labels("model");
        assert_eq!(model[..2], ["Main conversation model", "Worker model"]);
        for (query, first) in [("models", "Providers"), ("provider", "Providers"), ("update", "Updates"),
            ("mcp", "MCP servers"), ("extensions", "Extensions"), ("Appearance", "Appearance"), ("font", "Interface font"),
            ("audio", "Record audio for models"), ("chatgpt", "Providers"), ("pi", "Providers")] {
            assert_eq!(labels(query)[0], first, "{query}");
        }
    }

    #[test]
    fn settings_search_opens_real_routines_and_personas_across_desktop_widths() {
        for (width, rail_hidden, compact) in [(1360., false, false), (1360., true, false), (940., false, false), (840., false, false), (640., false, true)] {
            let mut state = state("http://127.0.0.1:1", false);
            state.rail_hidden = rail_hidden;
            state.surfaces.routines_data = Some(serde_json::from_value(serde_json::json!({
                "owner": "tot",
                "routines": [{ "id": "morning", "title": "Morning check", "prompt": "Summarize", "status": "active" }]
            })).unwrap());
            let mut rt: Runtime<State> = Runtime::new(state, workspace_view::view, (width, 780.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            if !rail_hidden && width >= 720. {
                press(&mut rt, "settings");
            } else {
                rt.key(KeyEvent { key: Key::Command(','), mods: Mods { cmd: true, ..Mods::default() } });
            }
            settle(&mut rt);
            assert_eq!(find(&rt, "settings-nav-narrow").is_some(), compact);
            assert!(find(&rt, "settings-close").is_some());
            for (query, dest, content) in [
                ("automations", "settings-result-settings-tab-routines", "routine-row-morning"),
                ("create persona", "settings-result-settings-tab-personas", "persona-new"),
            ] {
                press(&mut rt, if compact { "settings-directory-toggle" } else { "settings-search" });
                settle(&mut rt);
                assert_eq!(rt.presented_focus_key(), Some("settings-search"));
                rt.key(KeyEvent { key: Key::Text(query.into()), mods: Mods::default() });
                settle(&mut rt);
                assert!(find(&rt, dest).is_some(), "{query} at width {width}");
                assert!(find(&rt, "settings-result-settings-tab-projects").is_none());
                press(&mut rt, dest);
                assert!(!rt.elements().iter().any(|el| el.exiting), "the old page leaves immediately at {width}");
                settle(&mut rt);
                let rect = find(&rt, content).unwrap_or_else(|| panic!("{content} missing at width {width}"));
                assert!(rect[0] >= 0. && rect[0] + rect[2] <= width && rect[1] + rect[3] <= 780.,
                    "{content} rect {rect:?} outside width {width}");
            }
        }
    }

    #[test]
    fn settings_escape_cancels_confirmation_without_closing_or_submitting() {
        use super::SettingsTab;
        let mut initial = state("http://127.0.0.1:1", false);
        initial.surfaces.settings_tab = SettingsTab::Personas;
        initial.surfaces.open_settings();
        initial.surfaces.persona_confirm_delete_id = Some("demo".into());
        let mut rt: Runtime<State> =
            Runtime::new(initial, workspace_view::view, (1360., 780.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        let escape = KeyEvent { key: Key::Escape, mods: Mods::default() };
        rt.key(escape);
        settle(&mut rt);
        assert!(find(&rt, "settings-page").is_some());
        assert!(rt.state.surfaces.persona_confirm_delete_id.is_none());
        assert!(!rt.state.surfaces.mutation.is_pending());
        rt.state.surfaces.persona_confirm_delete_id = Some("demo".into());
        rt.state.surfaces.select_settings_tab(SettingsTab::Appearance);
        assert!(rt.state.surfaces.persona_confirm_delete_id.is_none());
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
        settle(&mut rt);
        assert!(rt.state.surfaces.active().is_none());
    }

    #[test]
    fn settings_search_keyboard_routes_to_visible_pages_at_both_sizes() {
        use super::SettingsTab;
        for width in [1360., 375.] {
            let mut rt: Runtime<State> = Runtime::new(state("http://127.0.0.1:1", false), workspace_view::view, (width, 660.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            let key = |rt: &mut Runtime<State>, key: Key| {
                let mods = Mods { cmd: matches!(key, Key::Command(_)), ..Mods::default() };
                rt.key(KeyEvent { key, mods });
                settle(rt);
            };
            key(&mut rt, Key::Command(','));
            key(&mut rt, Key::Command('f'));
            assert_eq!(rt.presented_focus_key(), Some("settings-search"));
            key(&mut rt, Key::Text("Apps & connections".into()));
            assert!(find(&rt, "settings-result-settings-tab-apps").is_some());
            key(&mut rt, Key::Down);
            key(&mut rt, Key::Escape);
            assert!(find(&rt, "settings-page").is_some(), "the page stays put under the list");
            key(&mut rt, Key::Text("nothing matches".into()));
            assert!(find(&rt, "settings-empty").is_some());
            key(&mut rt, Key::Escape);
            assert!(rt.state.surfaces.settings_search.text.is_empty());
            assert_eq!(rt.presented_focus_key(), Some("settings-search"));
            key(&mut rt, Key::Text("thread font".into()));
            assert!(find(&rt, "settings-result-appearance-thread-font-OpenMono").is_some());
            key(&mut rt, Key::Enter);
            assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::Appearance);
            assert!(find(&rt, "settings-page").is_some());
            #[cfg(not(target_os = "ios"))]
            assert_eq!(rt.presented_focus_key(), Some("appearance-thread-font-OpenMono"));
            key(&mut rt, Key::Command('f'));
            key(&mut rt, Key::Text("motion".into()));
            key(&mut rt, Key::Enter);
            let toggle = find(&rt, "settings-motion-toggle").expect("animate orb toggle");
            let panel = find(&rt, "settings-scroll").expect("page scroll pane");
            assert!(toggle[1] >= panel[1] && toggle[1] + toggle[3] <= panel[1] + panel[3] + 1.);
            key(&mut rt, Key::Command('f'));
            key(&mut rt, Key::Text("updates".into()));
            key(&mut rt, Key::Down);
            assert_eq!(rt.presented_focus_key(), Some("settings-result-settings-tab-updates"));
            key(&mut rt, Key::Down);
            assert_eq!(rt.presented_focus_key(), Some("settings-result-settings-progress-updates"));
            key(&mut rt, Key::Up);
            key(&mut rt, Key::Enter);
            assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::Updates);
            assert!(find(&rt, "settings-page").is_some());
        }
    }

    #[test]
    fn settings_search_your_name_moves_to_the_editable_owner_field() {
        for width in [1360., 375.] {
            for select_result in [false, true] {
                let mut rt: Runtime<State> = Runtime::new(
                    state("http://127.0.0.1:1", false), workspace_view::view, (width, 660.), Env::new(true, 1.),
                );
                rt.on_key = Some(on_key);
                settle(&mut rt);
                let key = |rt: &mut Runtime<State>, key: Key| {
                    let mods = Mods { cmd: matches!(key, Key::Command(_)), ..Mods::default() };
                    rt.key(KeyEvent { key, mods });
                    settle(rt);
                };
                key(&mut rt, Key::Command(','));
                assert!(rt.state.surfaces.scopes().can_write_settings);
                key(&mut rt, Key::Command('f'));
                key(&mut rt, Key::Text("your name".into()));
                if select_result {
                    key(&mut rt, Key::Down);
                    assert_eq!(rt.presented_focus_key(), Some("settings-result-settings-owner-name"));
                }
                key(&mut rt, Key::Enter);
                assert_eq!(rt.presented_focus_key(), Some("settings-owner-name"), "{width}px; result focused = {select_result}");
                key(&mut rt, Key::Text("Avery".into()));
                assert_eq!(rt.state.surfaces.owner_name_edit.text, "Avery");
                assert!(rt.state.surfaces.settings_search.text.is_empty());
                assert!(!rt.state.surfaces.owner_save.is_pending());
            }
        }
    }

    #[test]
    fn appearance_toast_fades_in_place_centered_below_the_chrome() {
        use super::super::{DesktopSurface, models::SettingsTab};
        for (width, rail_hidden, work_area) in [(1360., false, false), (1360., true, false), (1360., false, true), (640., false, false)] {
            let mut state = state("http://127.0.0.1:1", false);
            state.rail_hidden = rail_hidden;
            state.work_area = work_area;
            let mut rt: Runtime<State> = Runtime::new(state, workspace_view::view, (width, 780.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            rt.key(KeyEvent { key: Key::Command(','), mods: Mods { cmd: true, ..Mods::default() } });
            settle(&mut rt);
            rt.update(|s, _| {
                s.surfaces.select_settings_tab(SettingsTab::Appearance);
                s.surfaces.appearance_toast_until = Some(f64::MAX);
            });
            // It never travels: the first frame already draws it where it stays.
            rt.frame(1. / 60.);
            let (first, _) = rt.presented("appearance-sync-toast").unwrap();
            settle(&mut rt);
            assert_eq!(rt.presented("appearance-sync-toast"), Some((first, 1.)), "at {width}");
            let toast = find(&rt, "appearance-sync-toast").unwrap_or_else(|| panic!("toast at {width}"));
            let center = toast[0] + toast[2] / 2.;
            assert!((center - width / 2.).abs() < 1., "centered on the window at {width}/{rail_hidden}/{work_area}: {toast:?}");
            assert!(toast[1] > 20. && toast[1] < 90., "just below the chrome at {width}: {toast:?}");
            assert!(toast[0] >= 16. && toast[0] + toast[2] <= width - 16., "fits at {width}: {toast:?}");

            // The layer around it does not take presses meant for what lies beneath.
            press(&mut rt, "settings-close");
            settle(&mut rt);
            assert_ne!(rt.state.surfaces.active(), Some(DesktopSurface::Settings), "settings-close passes through at {width}");
            for _ in 0..30 { rt.frame(1. / 60.); }
            assert!(find(&rt, "appearance-sync-toast").is_none());
        }
    }
}
