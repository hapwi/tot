//! Settings shell: grouped navigation (Personal, Workspace, Tools, System),
//! live search filter, and active page dispatch.

use super::DesktopSurfacesState;
use super::models::SettingsTab;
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
use super::ui::{BODY, LABEL, META, badge_pill, banner, neutral_focus, txt};
use crate::{appearance::ThemeColors, browser, hugeicons, icons};
use rune::{Curve, Cursor, Easing, El, Icon, Key, ScrollSpec, Shadow, TextEdit, TextStyle, Transition, Tx, col, el, icon, row, text_input};

struct SettingsGroup {
    label: &'static str,
    tabs: &'static [SettingsTab],
}

const GROUPS: &[SettingsGroup] = &[
    SettingsGroup {
        label: "Personal",
        tabs: &[
            SettingsTab::General,
            SettingsTab::Memory,
            SettingsTab::Appearance,
        ],
    },
    SettingsGroup {
        label: "Workspace",
        tabs: &[
            SettingsTab::Projects,
            SettingsTab::Personas,
            SettingsTab::Routines,
            SettingsTab::Hapstack,
        ],
    },
    SettingsGroup {
        label: "Tools",
        tabs: &[
            SettingsTab::Providers,
            SettingsTab::Apps,
            SettingsTab::Browser,
        ],
    },
    SettingsGroup {
        label: "System",
        tabs: &[SettingsTab::HostDevices, SettingsTab::Updates],
    },
];

const TITLE: TextStyle = TextStyle::new(22., 600.).lh(28.);
const NAV_TITLE: TextStyle = TextStyle::new(16., 600.).lh(22.);
pub(crate) const NAV_WIDTH: f32 = 232.;
pub(crate) const SETTINGS_SIDEBAR_MIN_WIDTH: f32 = 740.;
const NARROW_SIDE: f32 = 14.;
const NARROW_TOP: f32 = 10.;
const WIDE_SIDE: f32 = 12.;
const WIDE_TOP: f32 = 14.;
const HEADER_HEIGHT: f32 = 36.;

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
        .radius(8.).continuous_corners().hover_group()
        .role("button").label("Close settings").help("Close settings (Esc)")
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(el().key("settings-close-face").size(28., 28.).center().radius(7.)
            .continuous_corners().fill(c.card).border(1., super::ui::hairline(c))
            .group_opacity(0.72, 1.).a11y_hidden()
            .child(icon(&icons::CLEAR, 13.).color(c.text)))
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
        SettingsTab::Providers => "Models & live voice",
        SettingsTab::Apps => "Plugins & MCP servers",
        SettingsTab::Browser => "Sign-in & tab privacy",
        SettingsTab::HostDevices => "Pairing & workers",
        SettingsTab::Updates => "Versions & release notes",
    }
}

fn page_description(tab: SettingsTab) -> &'static str {
    match tab {
        SettingsTab::General => "Change how Tot talks with you and works by default.",
        SettingsTab::Memory => "Review what Tot remembers across your conversations.",
        SettingsTab::Appearance => "Make threads, themes and motion feel right for you.",
        SettingsTab::Projects => "Manage the folders and repositories Tot works in.",
        SettingsTab::Personas => "Set up specialist agents you can call into a conversation.",
        SettingsTab::Routines => "Schedule work you want Tot to run later or on a regular basis.",
        SettingsTab::Hapstack => "Configure the reusable tools and workflows available to Tot.",
        SettingsTab::Providers => "Connect providers and choose models for Tot, workers and live voice.",
        SettingsTab::Apps => "Manage provider plugins and connect MCP servers.",
        SettingsTab::Browser => "See which browser features are available on this computer.",
        SettingsTab::HostDevices => "Manage your Tot host, paired devices and worker computers.",
        SettingsTab::Updates => "Check for new versions and see what changed.",
    }
}

struct SettingTarget {
    tab: SettingsTab,
    label: &'static str,
    key: &'static str,
    aliases: &'static [&'static str],
}

const TARGETS: &[SettingTarget] = &[
    #[cfg(not(target_os = "ios"))]
    SettingTarget { tab: SettingsTab::Appearance, label: "Thread font", key: "appearance-thread-font-OpenMono", aliases: &["thread font", "chat font", "message font"] },
    #[cfg(not(target_os = "ios"))]
    SettingTarget { tab: SettingsTab::Appearance, label: "Interface font", key: "appearance-font-OpenMono", aliases: &["interface font", "ui font", "font", "fonts", "typography"] },
    SettingTarget { tab: SettingsTab::Appearance, label: "Color mode", key: "appearance-mode-system", aliases: &["dark mode", "light mode", "color mode", "colour mode"] },
    SettingTarget { tab: SettingsTab::Appearance, label: "Tot orb animation", key: "settings-motion-toggle", aliases: &["reduced motion", "orb", "motion", "animation"] },
    SettingTarget { tab: SettingsTab::General, label: "Your name", key: "settings-owner-name", aliases: &["your name", "my name", "owner name"] },
];

fn target(tab: SettingsTab, query: &str) -> Option<&'static SettingTarget> {
    TARGETS.iter().find(|entry| entry.tab == tab && entry.aliases.contains(&query))
}

fn results(query: &str) -> Vec<SettingsTab> {
    let query = query.trim().to_ascii_lowercase();
    let mut tabs: Vec<_> = SettingsTab::ALL.iter().copied().filter(|tab| tab.matches_query(&query) || target(*tab, &query).is_some()).collect();
    tabs.sort_by_key(|tab| (!tab.label().to_ascii_lowercase().starts_with(&query), target(*tab, &query).is_none()));
    tabs
}

fn open_page(s: &mut DesktopSurfacesState, tab: SettingsTab, narrow: bool, tx: &mut Tx) {
    let target = target(tab, &s.settings_search.text.trim().to_ascii_lowercase());
    tx.instant();
    s.select_settings_tab(tab);
    if let Some(target) = target {
        tx.scroll_center_in_instant("settings-scroll", target.key);
        if target.key != "settings-owner-name" {
            tx.focus_when_shown(target.key, true);
            return;
        }
        if s.scopes().can_write_settings && !s.owner_save.is_pending() {
            s.owner_name_edit.focused = true;
            tx.focus_when_shown(target.key, true);
            return;
        }
    } else {
        tx.scroll_to_instant("settings-scroll", 0., 0.);
    }
    if narrow {
        tx.focus_when_shown("settings-directory-toggle", tx.by_keys());
    } else {
        tx.focus_when_shown(tab.key(), tx.by_keys());
        tx.scroll_into_view_in("settings-nav-scroll", tab.key());
    }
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
                tx.focus("settings-search", true);
                tx.select_all_text("settings-search");
                return true;
            }
            if ev.mods.ctrl || ev.mods.cmd { return false; }
            if ev.key == Key::Escape {
                let state = write(root);
                if !state.settings_search.text.is_empty() {
                    clear_search(state, tx);
                } else if state.composer_model_open {
                    state.close_composer_model_picker();
                } else if !state.cancel_settings_confirmation() {
                    state.dismiss_settings();
                    tx.focus_when_shown(if narrow { "message" } else { "settings" }, tx.by_keys());
                }
                tx.instant();
                return true;
            }
            let Some(key) = tx.focused() else { return false; };
            let search = key == "settings-search";
            if !search && key != "settings-search-clear" && !key.starts_with("settings-tab-") {
                return false;
            }
            let s = write(root);
            if !matches!(ev.key, Key::Down | Key::Up | Key::Home | Key::End) { return false; }
            let tabs = results(&s.settings_search.text);
            let next = if search {
                match ev.key {
                    Key::Down => tabs.first(),
                    Key::Up => tabs.last(),
                    _ => return false,
                }
            } else if let Some(i) = tabs.iter().position(|tab| tab.key() == key) {
                match ev.key {
                    Key::Down => tabs.get(i + 1),
                    Key::Up => i.checked_sub(1).and_then(|prev| tabs.get(prev)),
                    Key::Home => tabs.first(),
                    Key::End => tabs.last(),
                    _ => return false,
                }
            } else {
                return false;
            };
            if let Some(tab) = next {
                if s.settings_search.text.trim().is_empty() {
                    s.settings_directory_open = true;
                }
                tx.focus_when_shown(tab.key(), true);
                tx.scroll_into_view_in("settings-nav-scroll", tab.key());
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
    super::ui::field_box(row().key("settings-search-box").w_full().h(36.).px(9.).gap(7.).items_center(), c, 8.)
        .focus_within_ring(1., -1., c.focus)
        .focus_ring_radius(8.)
        .child(icon(&icons::SEARCH, 15.).color(c.secondary))
        .child(
            text_input(&s.settings_search, BODY).single_line().no_focus_ring()
                .key("settings-search").grow(1.).min_w(0.).h(30.).py(5.)
                .label("Search settings").placeholder("Search settings", c.muted).color(c.text)
                .help("Use the arrow keys to browse results. Enter opens a page. Esc clears the search.")
                .on_edit(move |root: &mut S| &mut write(root).settings_search)
                .on_input_change(|_: &mut S, tx| tx.scroll_to_instant("settings-nav-scroll", 0., 0.))
                .on_submit(move |root: &mut S, tx| {
                    let state = write(root);
                    let query = state.settings_search.text.trim();
                    if !query.is_empty() && let Some(&tab) = results(query).first() {
                        open_page(state, tab, narrow, tx);
                    }
                }),
        )
        .children(action)
}

fn directory<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let query = s.settings_search.text.trim().to_ascii_lowercase();
    let section = |label: &str, tabs: &[SettingsTab], searching: bool| {
        let mut entries = col().w_full().gap(2.).role("tablist").label(label);
        for &tab in tabs {
            let active = s.settings_tab == tab;
            let fg = if active { c.text } else { c.secondary };
            let wash = c.panel.mix(c.accent, if c.dark { 0.12 } else { 0.075 });
            let subtitle = target(tab, &query).map_or(summary(tab), |target| target.label);
            let title = txt(tab.label(), if active { super::ui::LABEL_STRONG } else { BODY }, fg).truncate();
            let mut item = row().key(tab.key()).w_full().min_h(34.).px(10.).py(6.).gap(9.).items_center()
                .radius(8.).continuous_corners()
                .role("tab").label(tab.label()).help(subtitle).checked(active)
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .hover_fill(if active { wash.mix(c.accent, 0.04) } else { c.hover })
                .press_fill(c.active).focus_ring(1.5, 1., c.focus)
                .child(icon(tab_icon(tab), 16.).color(fg))
                .child(col().min_w(0.).grow(1.).gap(2.).child(title)
                    .children((searching || narrow).then(|| txt(subtitle, META, c.secondary).wrap())))
                .on_press_tx(move |root: &mut S, tx| open_page(write(root), tab, narrow, tx));
            if active {
                item = item.fill(wash).border(1., c.accent.alpha(if c.dark { 0.24 } else { 0.20 }))
                    .child(el().size(2., 14.).radius(1.).fill(c.accent).a11y_hidden());
            }
            entries = entries.child(item);
        }
        col().w_full().gap(4.)
            .child(txt(label, super::ui::META_ON, c.secondary).px(10.).role("heading").level(2))
            .child(entries)
    };
    let mut list = col().key("settings-directory").w_full().gap(12.).px(2.).pt(2.).pb(16.);
    if query.is_empty() {
        for group in GROUPS {
            list = list.child(section(group.label, group.tabs, false));
        }
    } else {
        let tabs = results(&query);
        list = list.child(match tabs.len() {
            0 => super::ui::settings_section("No settings found", None,
                txt("Try “font” or “voice”.", META, c.secondary).wrap(), c)
                .key("settings-empty").role("status").px(10.).py(8.),
            1 => section("1 result", &tabs, true),
            n => section(&format!("{n} results"), &tabs, true),
        });
    }
    col().key("settings-nav-scroll").w_full().grow(1.).min_h(0.)
        .scroll(ScrollSpec { stick_bottom: false }).child(list)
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
    dock_room: f32,
    dialog: bool,
) -> El {
    let content = settings_content(s, write, c, narrow, marks, dock_room, dialog);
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
    dock_room: f32,
    dialog: bool,
) -> El {
    let title = row().items_center().gap(8.).flex_wrap().min_w(0.)
        .child(txt(s.settings_tab.label(), TITLE, c.text).role("heading").level(1).wrap().min_w(0.))
        .children((s.settings_tab == SettingsTab::Apps).then(|| badge_pill("Alpha", c.paused_bg, c.paused)));
    let description = txt(page_description(s.settings_tab), BODY, c.secondary).w_full().wrap();
    let heading = col().key("settings-header").w_full().gap(5.).pb(if narrow { 12. } else { 17. })
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(row().w_full().gap(12.).items_center().min_h(HEADER_HEIGHT)
            .child(title.grow(1.))
            .children((!narrow).then(|| close_settings_button(write, c, narrow))))
        .child(description);
    let mut content = col().w_full().gap(22.).pt(20.).pb(32.);

    let error = s.settings_error.as_ref().or_else(|| s.settings_read_errors.get(&s.settings_tab));
    if let Some(err) = error && !(s.settings_tab == SettingsTab::Updates && super::fleet::disconnected(err)) {
        content = content.child(banner(err, true, c));
    } else if let Some(note) = &s.settings_notice {
        content = content.child(banner(note, false, c));
    }

    content = match s.settings_tab {
        SettingsTab::General => settings_general_body(s, write, c, content, narrow),
        SettingsTab::Memory => settings_memory_body(s, write, c, content),
        SettingsTab::Appearance => settings_appearance_body(s, write, c, content),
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

    let page = col().key("settings-page").role("region").label(s.settings_tab.label())
        .w_full().max_w(820.).grow(1.).min_h(0.).child(heading)
        .child(col().key("settings-scroll").w_full().grow(1.).min_h(0.)
            .scroll(ScrollSpec { stick_bottom: false }).child(content));

    if narrow {
        let show_directory = s.settings_directory_open || !s.settings_search.text.trim().is_empty();
        let browse = if show_directory {
            txt("Settings", NAV_TITLE, c.text).role("heading").level(1)
        } else {
            neutral_focus(row(), c).key("settings-directory-toggle").h(HEADER_HEIGHT).px(10.).gap(6.).items_center()
                .role("button").label("Browse settings sections").focusable(true).press_on_return().cursor(Cursor::Pointer)
                .radius(8.).hover_fill(c.hover).press_fill(c.active)
                .child(icon(&hugeicons::PANEL_LEFT, 15.).color(c.secondary))
                .child(txt("Settings", LABEL, c.text))
                .on_press_tx(move |root: &mut S, tx| {
                    tx.instant();
                    write(root).settings_directory_open = true;
                    tx.scroll_to_instant("settings-nav-scroll", 0., 0.);
                    tx.focus_when_shown("settings-search", tx.by_keys());
                })
        };
        return surface(write, narrow).px(NARROW_SIDE).pt(NARROW_TOP).gap(12.)
            .child(row().key("settings-nav-narrow").w_full().pl(dock_room).items_center()
                .child(browse).child(el().grow(1.)).child(close_settings_button(write, c, narrow)))
            .child(search(s, write, c, narrow, false))
            .child(if show_directory { directory(s, write, c, narrow) } else { page });
    }

    let nav = col().key("settings-nav-sidebar").w(NAV_WIDTH).h_full().min_h(0.)
        .px(WIDE_SIDE).pt(WIDE_TOP).gap(12.).items_start()
        .border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(row().px(3.).h(HEADER_HEIGHT).items_center().gap(9.)
            .child(el().size(28., 28.).center().radius(8.).fill(c.card)
                .border(1., super::ui::hairline(c)).child(icon(&icons::SETTINGS, 15.).color(c.text)))
            .child(txt("Settings", NAV_TITLE, c.text)))
        .child(search(s, write, c, narrow, dialog))
        .child(directory(s, write, c, narrow));
    surface(write, narrow).items_center()
        .child(row().key("settings-layout").w_full().h_full().min_h(0.)
            .child(nav)
            .child(col().key("settings-main").grow(1.).min_w(0.).h_full().min_h(0.)
                .px(24.).pt(WIDE_TOP).items_center().child(page)))
}

#[cfg(test)]
mod tests {
    use crate::{State, on_key, tests::{find, press, settle, state}, workspace_view};
    use rune::{Env, Key, KeyEvent, Mods, Runtime};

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
                ("automations", "settings-tab-routines", "routine-row-morning"),
                ("create persona", "settings-tab-personas", "persona-new"),
            ] {
                press(&mut rt, "settings-search");
                rt.key(KeyEvent { key: Key::Text(query.into()), mods: Mods::default() });
                settle(&mut rt);
                assert!(find(&rt, dest).is_some(), "{query} at width {width}");
                assert!(find(&rt, "settings-tab-projects").is_none());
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
            assert!(find(&rt, "settings-tab-apps").is_some());
            key(&mut rt, Key::Down);
            key(&mut rt, Key::Escape);
            assert_eq!(find(&rt, "settings-page").is_some(), width >= 740.);
            key(&mut rt, Key::Text("nothing matches".into()));
            assert!(find(&rt, "settings-empty").is_some());
            key(&mut rt, Key::Escape);
            assert!(rt.state.surfaces.settings_search.text.is_empty());
            assert_eq!(rt.presented_focus_key(), Some("settings-search"));
            key(&mut rt, Key::Text("thread font".into()));
            assert!(find(&rt, "settings-tab-appearance").is_some());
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
            assert_eq!(rt.presented_focus_key(), Some("settings-tab-updates"));
            key(&mut rt, Key::Down);
            assert_eq!(rt.presented_focus_key(), Some("settings-tab-general"));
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
                    assert_eq!(rt.presented_focus_key(), Some("settings-tab-general"));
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
