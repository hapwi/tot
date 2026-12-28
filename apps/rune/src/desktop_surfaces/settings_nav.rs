//! Settings shell: categories across the top, their pages as titles, search over pages and
//! single settings, and the open page.

use super::DesktopSurfacesState;
use super::models::{AppsSubTab, SettingsTab};
use super::settings_integrations::{
    settings_apps_body, settings_browser_body, settings_providers_body,
};
use super::settings_personal::{
    settings_appearance_body, settings_general_body, settings_memory_body,
};
use super::settings_system::{settings_host_devices_body, settings_updates_body};
use super::settings_workspace::{
    settings_hapstack_body, settings_personas_body, settings_projects_body,
    settings_routines_body,
};
use super::ui::{BODY, META, banner, neutral_focus, readable_accent, txt};
use crate::{appearance::ThemeColors, browser, hugeicons, icons};
use rune::{Curve, Cursor, Easing, El, Icon, Key, PointerButton, ScrollSpec, Shadow, TextEdit, TextStyle, Transition, Tx, col, el, icon, row, text_input};

/// One category of pages, a tab in the toolbar.
struct SettingsGroup {
    key: &'static str,
    label: &'static str,
    icon: &'static Icon,
    tabs: &'static [SettingsTab],
}

const GROUPS: &[SettingsGroup] = &[
    SettingsGroup { key: "settings-group-personal", label: "Personal", icon: &hugeicons::USER,
        tabs: &[SettingsTab::General, SettingsTab::Appearance, SettingsTab::Memory] },
    SettingsGroup { key: "settings-group-agents", label: "Agents", icon: &icons::PERSONAS,
        tabs: &[SettingsTab::Providers, SettingsTab::Personas, SettingsTab::Routines] },
    SettingsGroup { key: "settings-group-tools", label: "Tools", icon: &APPS,
        tabs: &[SettingsTab::Apps, SettingsTab::Hapstack, SettingsTab::Browser] },
    SettingsGroup { key: "settings-group-workspace", label: "Workspace", icon: &PROJECTS,
        tabs: &[SettingsTab::Projects] },
    SettingsGroup { key: "settings-group-system", label: "System", icon: &hugeicons::LAPTOP,
        tabs: &[SettingsTab::HostDevices, SettingsTab::Updates] },
];

fn group_of(tab: SettingsTab) -> &'static SettingsGroup {
    GROUPS.iter().find(|group| group.tabs.contains(&tab)).unwrap_or(&GROUPS[0])
}

/// The category holding a page's tab.
#[cfg(test)]
pub(super) fn category_key(tab_key: &str) -> Option<&'static str> {
    GROUPS.iter().find(|group| group.tabs.iter().any(|tab| tab.key() == tab_key)).map(|group| group.key)
}

const TITLE: TextStyle = TextStyle::new(27., 650.).lh(34.);
const NARROW_TITLE: TextStyle = TextStyle::new(21., 650.).lh(28.);
const CATEGORY: TextStyle = TextStyle::new(12., 500.).lh(15.);
const CATEGORY_ON: TextStyle = TextStyle::new(12., 600.).lh(15.);
/// Below this width the toolbar folds onto two lines and rows stack.
pub(crate) const SETTINGS_WIDE_MIN_WIDTH: f32 = 740.;
const TOOLBAR_HEIGHT: f32 = 78.;
const NARROW_TOOLBAR_HEIGHT: f32 = 112.;
const PAGE_WIDTH: f32 = 700.;
/// The list hangs clear of the categories in the wide toolbar and covers them in the narrow one.
const LIST_TOP: f32 = 70.;
const LIST_TOP_NARROW: f32 = 50.;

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
enum Needs { Nothing, SettingsAccess, FullControl }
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

/// A line of the search list: a page, or one setting on a page.
#[derive(Clone, Copy)]
enum Found {
    Page(SettingsTab),
    Setting(&'static Setting),
}

impl Found {
    fn key(self) -> String {
        match self {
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
fn results(query: &str) -> Vec<Found> {
    let query = query.trim().to_ascii_lowercase();
    let pages = SettingsTab::ALL.iter().copied().map(Found::Page);
    if query.is_empty() {
        return pages.collect();
    }
    let mut found: Vec<_> = pages.chain(SETTINGS.iter().map(Found::Setting))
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
    open_found(s, Found::Setting(setting), tx);
}

fn open_found(s: &mut DesktopSurfacesState, found: Found, tx: &mut Tx) {
    if !can_open(s, found) {
        return;
    }
    let tab = found.tab();
    tx.instant();
    let (key, held) = if let Found::Setting(setting) = found { reveal(s, setting) } else { Default::default() };
    s.select_settings_tab(tab);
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
    tx.focus_when_shown(tab.key(), tx.by_keys());
}

/// Move to the search field and list every page under it, ready to pick or filter.
pub(crate) fn focus_search(s: &mut DesktopSurfacesState, tx: &mut Tx) {
    s.settings_directory_open = true;
    tx.focus_when_shown("settings-search", true);
    s.settings_search.anchor = 0;
    s.settings_search.focus = s.settings_search.text.len();
}

/// Whether the list floats over the page, which can't be reached until it closes.
fn listed(s: &DesktopSurfacesState) -> bool {
    s.settings_directory_open || !s.settings_search.text.trim().is_empty()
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

/// Where an arrow key goes from a category or page tab: along its own row, or between the rows.
fn beside(tab: SettingsTab, key: &str, pressed: &Key) -> Option<&'static str> {
    if !matches!(pressed, Key::Left | Key::Right | Key::Home | Key::End | Key::Up | Key::Down) {
        return None;
    }
    let along = |at: usize, len: usize| match pressed {
        Key::Left => at.checked_sub(1),
        Key::Right => (at + 1 < len).then_some(at + 1),
        Key::Home => Some(0),
        Key::End => Some(len - 1),
        _ => None,
    };
    if let Some(at) = GROUPS.iter().position(|group| group.key == key) {
        return if *pressed == Key::Down { Some(tab.key()) } else { along(at, GROUPS.len()).map(|next| GROUPS[next].key) };
    }
    let group = group_of(tab);
    let at = group.tabs.iter().position(|page| page.key() == key)?;
    if *pressed == Key::Up { Some(group.key) } else { along(at, group.tabs.len()).map(|next| group.tabs[next].key()) }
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
                // The open list hears Escape itself, wherever focus is.
                if listed(state) { return false; }
                if state.composer_model_open {
                    state.close_composer_model_picker();
                } else if !state.cancel_settings_confirmation() {
                    state.dismiss_settings();
                    tx.focus_when_shown(if narrow { "message" } else { "settings" }, tx.by_keys());
                }
                tx.instant();
                return true;
            }
            let Some(key) = tx.focused() else { return false; };
            let s = write(root);
            if let Some(next) = beside(s.settings_tab, key, &ev.key) {
                tx.focus(next, true);
                return true;
            }
            let search = key == "settings-search";
            if !search && key != "settings-search-clear" && !key.starts_with("settings-result-") {
                return false;
            }
            if !matches!(ev.key, Key::Down | Key::Up | Key::Home | Key::End) { return false; }
            let mut found = results(&s.settings_search.text);
            found.retain(|entry| can_open(s, *entry));
            let next = if search {
                match ev.key {
                    Key::Down => found.first(),
                    Key::Up => found.last(),
                    _ => return false,
                }
            } else if let Some(i) = found.iter().position(|entry| entry.key() == key) {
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
                s.settings_directory_open = true;
                tx.focus_when_shown(entry.key(), true);
                tx.scroll_into_view_in("settings-nav-scroll", entry.key());
            } else {
                tx.focus("settings-search", true);
            }
            true
        })
}

fn search<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, show_shortcut: bool) -> El {
    // With the list open, Tab goes from the field to its results before the rest of the toolbar.
    let order = |at: i32| if listed(s) { at } else { 0 };
    let action = if !s.settings_search.text.is_empty() {
        Some(
        neutral_focus(el(), c).key("settings-search-clear").role("button").label("Clear search")
            .size(20., 20.).radius(5.).center().focusable(true).tab_index(order(2)).press_on_return().cursor(Cursor::Pointer)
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
        // Settings opens with this field focused, so a press lists the pages rather than focus.
        .on_any_press(move |root: &mut S, button, at, tx| {
            if button == PointerButton::Primary && (0. ..=at.w).contains(&at.x) && (0. ..=at.h).contains(&at.y) {
                write(root).settings_directory_open = true;
                tx.focus_when_shown("settings-search", false);
            }
        })
        .child(icon(&icons::SEARCH, 14.).color(c.secondary))
        .child(
            text_input(&s.settings_search, BODY).single_line().no_focus_ring()
                .key("settings-search").tab_index(order(1)).grow(1.).min_w(0.).h(28.).py(4.)
                .label("Search settings").placeholder("Search", c.muted).color(c.text)
                // Spoken only: a tooltip here would cover the first results.
                .description("Use the arrow keys to browse results. Enter opens the highlighted one. Esc clears the search, then closes the list.")
                .on_edit(move |root: &mut S| &mut write(root).settings_search)
                .on_input_change(move |root: &mut S, tx| {
                    write(root).settings_directory_open = true;
                    tx.scroll_to_instant("settings-nav-scroll", 0., 0.);
                })
                .on_submit(move |root: &mut S, tx| {
                    let state = write(root);
                    let query = state.settings_search.text.trim();
                    if !query.is_empty() && let Some(found) = results(query).into_iter().find(|found| can_open(state, *found)) {
                        open_found(state, found, tx);
                    }
                }),
        )
        .children(action)
}

/// The list under the search field: every page by category, or what the query matches.
fn directory<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let searching = !s.settings_search.text.trim().is_empty();
    let found = results(&s.settings_search.text);
    // What Enter opens from the field.
    let first = (searching && s.settings_search.focused).then(|| found.iter().find(|found| can_open(s, **found)).map(|found| found.key())).flatten();
    let item = |found: Found| {
        let tab = found.tab();
        let page = matches!(found, Found::Page(_));
        let context = if page { summary(tab) } else { tab.label() };
        let open = can_open(s, found);
        let key = found.key();
        let ready = first.as_ref() == Some(&key);
        let line = row().key(key).w_full().min_h(if searching { 46. } else { 30. })
            .px(10.).py(5.).gap(11.).items_center().radius(8.).continuous_corners()
            .role("option").label(if page { found.label().to_owned() } else { format!("{}, {}", found.label(), tab.label()) })
            .description(context).checked(page && s.settings_tab == tab)
            .focusable(true).tab_index(3).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.hover).press_fill(c.active).focus_fill(c.hover).focus_ring(1.5, 0., c.secondary)
            .child(icon(tab_icon(tab), 16.).color(c.secondary))
            .child(col().min_w(0.).grow(1.).child(txt(found.label(), super::ui::LABEL, c.text).w_full().wrap())
                .children(searching.then(|| txt(context, META, c.secondary).w_full().wrap())))
            .disabled(!open).opacity(if open { 1. } else { 0.55 })
            .on_press_tx(move |root: &mut S, tx| open_found(write(root), found, tx));
        if ready { line.fill(c.hover) } else { line }
    };
    let section = |label: &str, entries: Vec<El>| col().w_full().gap(2.)
        .child(txt(label, META, c.muted).px(10.).pb(2.).role("heading").level(2))
        .child(col().w_full().role("listbox").label(label).children(entries));
    let mut list = col().key("settings-directory").w_full().gap(10.).padding(8.).pt(12.);
    if searching {
        list = list.child(match found.len() {
            0 => col().key("settings-empty").role("status").w_full().px(10.).py(10.).gap(3.)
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
    col().key("settings-nav-scroll").w_full().max_h(600.).min_h(0.).shrink().fill(if c.dark { c.raised } else { c.panel }).radius(12.).clip_rounded(12.).continuous_corners()
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(12., 32., c.shadow.alpha(if c.dark { 0.6 } else { 0.2 }))
        .scroll(ScrollSpec { stick_bottom: false }).child(list)
}

/// The categories, drawn as a toolbar: an icon over its name, tinted while its pages show.
fn categories<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool) -> El {
    let current = group_of(s.settings_tab).key;
    let tint = readable_accent(c);
    GROUPS.iter().fold(row().key("settings-categories").role("tablist").label("Settings categories").gap(if narrow { 0. } else { 2. }), |bar, group| {
        let on = group.key == current;
        let tab = neutral_focus(col(), c).key(group.key).h(56.).gap(4.).center().radius(10.).continuous_corners()
            .role("tab").label(group.label).checked(on).focusable(true).press_on_return()
            .cursor(Cursor::Pointer).hover_group()
            .child(icon(group.icon, 21.).color(if on { tint } else { c.secondary }).group_color(if on { tint } else { c.text }))
            .child(txt(group.label, if on { CATEGORY_ON } else { CATEGORY }, if on { c.text } else { c.secondary }).max_lines(1).group_color(c.text))
            .on_press_tx(move |root: &mut S, tx| {
                let s = write(root);
                if group_of(s.settings_tab).key != group.key {
                    open_page(s, group.tabs[0], tx);
                } else {
                    close_list(s);
                }
            });
        let tab = if narrow { tab.grow(1.) } else { tab.w(78.) };
        bar.child(if on { tab.fill(tint.alpha(if c.dark { 0.14 } else { 0.09 })) } else { tab.hover_fill(c.hover) })
    })
}

fn open_page(s: &mut DesktopSurfacesState, tab: SettingsTab, tx: &mut Tx) {
    if s.settings_tab == tab { return; }
    tx.instant();
    s.select_settings_tab(tab);
    tx.scroll_to_instant("settings-scroll", 0., 0.);
}

/// The open category's pages, set as the page's own title: the current one in full ink.
fn titles<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool) -> El {
    let group = group_of(s.settings_tab);
    let style = if narrow { NARROW_TITLE } else { TITLE };
    let quiet = super::ui::readable_ink(c.panel, c.muted);
    group.tabs.iter().fold(row().key("settings-titles").w_full().role("tablist").label(group.label)
        .flex_wrap().gaps(2., if narrow { 16. } else { 24. }).items_center(), |titles, &tab| {
        let on = tab == s.settings_tab;
        titles.child(neutral_focus(row(), c).key(tab.key()).items_center().radius(6.)
            .role("tab").label(tab.label()).help(summary(tab)).checked(on).focusable(true).press_on_return()
            .cursor(if on { Cursor::Default } else { Cursor::Pointer }).hover_group()
            .child(txt(tab.label(), style, if on { c.text } else { quiet }).max_lines(1).group_color(c.text))
            .children((on && group.tabs.len() > 1).then(|| el()
                .pin(Some(0.), None, Some(0.), Some(-4.)).h(2.5).radius(1.25).fill(readable_accent(c)).a11y_hidden()))
            .on_press_tx(move |root: &mut S, tx| open_page(write(root), tab, tx)))
    })
}

impl DesktopSurfacesState {
    /// The Appearance sync confirmation as a window overlay: centered on the whole window
    /// (whatever the sidebar, split or narrow layout) just below the chrome band at `top`.
    /// It drops in and lifts out; with reduced motion it only fades. Its lifetime stays the
    /// poll deadline in `appearance_toast_until`.
    pub(crate) fn appearance_toast(&self, c: &ThemeColors, top: f32, reduced_motion: bool) -> Option<El> {
        if self.settings_tab != SettingsTab::Appearance || self.appearance_toast_until.is_none() {
            return None;
        }
        let motion = if reduced_motion {
            Transition::opacity()
        } else {
            Transition::offset(0., -12.).combined(Transition::opacity())
        };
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
            .transition(motion)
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
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    orb: Option<El>,
    dialog: bool,
) -> El {
    let content = settings_content(s, write, c, narrow, marks, orb, dialog);
    if s.settings_tab != SettingsTab::Projects {
        return content;
    }
    let inspection = s.project_inspection.as_ref();
    col().key("settings-project-review").w_full().h_full().min_h(0.)
        .child(if inspection.is_some() { content.inert().a11y_hidden() } else { content })
        .children(inspection.map(|inspection| el().key("project-review-scrim").pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .center().padding(14.).fill(rune::Color::BLACK.alpha(if c.dark { 0.44 } else { 0.24 }))
            .child(super::settings_workspace::remove_dialog(s, inspection, write, c))))
}

fn settings_content<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    orb: Option<El>,
    dialog: bool,
) -> El {
    let mut content = col().w_full().max_w(PAGE_WIDTH).gap(if narrow { 32. } else { 40. }).pt(if narrow { 14. } else { 18. }).pb(48.);

    let error = s.settings_error.as_ref().or_else(|| s.settings_read_errors.get(&s.settings_tab));
    if let Some(err) = error && !(s.settings_tab == SettingsTab::Updates && super::fleet::disconnected(err)) {
        content = content.child(banner(err, true, c));
    } else if let Some(note) = &s.settings_notice {
        content = content.child(banner(note, false, c));
    }

    content = match s.settings_tab {
        SettingsTab::General => settings_general_body(s, write, c, content, narrow, orb),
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

    let side = if narrow { 16. } else { 32. };
    let listed = listed(s);
    let toolbar = if narrow {
        col().key("settings-nav-narrow").w_full().h(NARROW_TOOLBAR_HEIGHT).px(12.).pt(8.).gap(8.)
            .child(row().w_full().gap(4.).items_center()
                .child(el().grow(1.).min_w(0.).child(search(s, write, c, false)))
                .child(close_settings_button(write, c, narrow)))
            // The list covers these here; beside it they stay in reach.
            .child(if listed { categories(s, write, c, narrow).w_full().inert() } else { categories(s, write, c, narrow).w_full() })
    } else {
        // Equal sides keep the categories centred on the window.
        row().key("settings-header").w_full().h(TOOLBAR_HEIGHT).px(16.).gap(12.).items_center()
            .child(row().grow(1.).w(0.).min_w(0.).child(el().w_full().max_w(210.).child(search(s, write, c, dialog))))
            .child(categories(s, write, c, narrow))
            .child(row().grow(1.).w(0.).min_w(0.).justify_end().child(close_settings_button(write, c, narrow)))
    }.border_sides([0., 0., 1., 0.], c.edge_soft);
    let page = col().key("settings-page").role("region").label(s.settings_tab.label())
        .w_full().grow(1.).min_h(0.).items_center()
        .child(el().w_full().max_w(PAGE_WIDTH + 2. * side).px(side).pt(if narrow { 18. } else { 30. }).pb(8.)
            .child(titles(s, write, c, narrow)))
        .child(col().key("settings-scroll").w_full().grow(1.).min_h(0.).px(side).items_center()
            .scroll(ScrollSpec { stick_bottom: false }).scroll_edge_fade(20.).child(content));
    let page = if listed { page.inert() } else { page };
    // The list floats over the page, which stays where it was; pressing the page puts it away.
    let scrim = listed.then(|| el().key("settings-directory-scrim")
        .pin(Some(0.), Some(if narrow { LIST_TOP_NARROW } else { TOOLBAR_HEIGHT }), Some(0.), Some(0.))
        .on_press(move |root: &mut S| close_list(write(root))));
    let list = listed.then(|| {
        // Room for the whole list, or as much of it as the window holds.
        let list = col().key("settings-directory-panel").child(directory(s, write, c))
            .on_escape(move |root: &mut S, tx| {
                let s = write(root);
                if s.settings_search.text.is_empty() {
                    close_list(s);
                    tx.focus("settings-search", tx.by_keys());
                } else {
                    clear_search(s, tx);
                }
                tx.instant();
            });
        if narrow { list.pin(Some(12.), Some(LIST_TOP_NARROW), Some(12.), Some(12.)) } else { list.pin(Some(16.), Some(LIST_TOP), None, Some(16.)).w(320.) }
    });
    surface(write, narrow).child(toolbar).child(page).children(scrim).children(list)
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
            assert!(results(name).iter().any(|found| matches!(found, Found::Page(SettingsTab::Providers))), "{name}");
        }
    }

    #[test]
    fn settings_search_ranks_whole_words_before_parts_of_words() {
        use super::{Found, results};
        let labels = |query: &str| results(query).into_iter().map(Found::label).collect::<Vec<_>>();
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
                press(&mut rt, "settings-search");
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
    fn appearance_toast_drops_in_centered_on_the_window_below_the_chrome() {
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
            settle(&mut rt);
            for _ in 0..30 { rt.frame(1. / 60.); }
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
