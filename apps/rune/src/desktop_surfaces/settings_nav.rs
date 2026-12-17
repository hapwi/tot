//! Settings shell: grouped navigation (Personal, Workspace, Integrations, System),
//! live search filter, and active page dispatch.

use super::DesktopSurfacesState;
use super::models::SettingsTab;
use super::settings_integrations::{
    settings_apps_body, settings_browser_body, settings_providers_body,
};
use super::settings_personal::{
    settings_appearance_body, settings_general_body, settings_memory_body,
};
use super::settings_system::{settings_host_devices_body, settings_updates_actions, settings_updates_body};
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
        label: "Integrations",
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

const TITLE: TextStyle = TextStyle::new(18., 600.).lh(24.);
const NAV_WIDTH: f32 = 240.;
const NARROW_SIDE: f32 = 16.;
const NARROW_TOP: f32 = 14.;
const WIDE_SIDE: f32 = 12.;
const WIDE_TOP: f32 = 18.;
const HEADER_HEIGHT: f32 = 32.;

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


fn close_button<S: 'static>(write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors) -> El {
    neutral_focus(el(), c).key("settings-close").size(28., 28.).center()
        .radius(7.).hover_fill(c.hover).press_fill(c.active)
        .role("button").label("Close settings").help("Close settings (Esc)")
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(icon(&icons::CLEAR, 15.).color(c.secondary))
        .on_press(move |root: &mut S| { write(root).dismiss_settings(); })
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

fn results(query: &str) -> Vec<SettingsTab> {
    let query = query.trim().to_ascii_lowercase();
    let mut tabs: Vec<_> = SettingsTab::ALL.iter().copied().filter(|tab| tab.matches_query(&query)).collect();
    tabs.sort_by_key(|tab| !tab.label().to_ascii_lowercase().starts_with(&query));
    tabs
}

fn open_page(s: &mut DesktopSurfacesState, tab: SettingsTab, narrow: bool, tx: &mut Tx) {
    tx.instant();
    s.select_settings_tab(tab);
    tx.scroll_to_instant("settings-scroll", 0., 0.);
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

fn surface<S: 'static>(write: fn(&mut S) -> &mut DesktopSurfacesState) -> El {
    col().key("settings-surface").grow(1.).min_w(0.).w_full().h_full().min_h(0.)
        .on_key_preview(move |root: &mut S, ev, tx| {
            if ev.mods.shift || ev.mods.alt { return false; }
            if ev.is_command('f') {
                tx.focus("settings-search", true);
                tx.select_all_text("settings-search");
                return true;
            }
            if ev.mods.ctrl || ev.mods.cmd { return false; }
            let Some(key) = tx.focused() else { return false; };
            let search = key == "settings-search";
            if !search && key != "settings-search-clear" && !key.starts_with("settings-tab-") {
                return false;
            }
            let s = write(root);
            if ev.key == Key::Escape && !s.settings_search.text.is_empty() {
                clear_search(s, tx);
                return true;
            }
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
                s.settings_directory_open = true;
                tx.focus_when_shown(tab.key(), true);
                tx.scroll_into_view_in("settings-nav-scroll", tab.key());
            } else {
                tx.focus("settings-search", true);
            }
            true
        })
}

fn search<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool) -> El {
    let action = if s.settings_search.text.is_empty() {
        let shortcut = if cfg!(target_os = "macos") { "⌘F" } else { "Ctrl F" };
        el().px(4.).py(1.).radius(4.).border(1., c.edge).a11y_hidden()
            .child(txt(shortcut, TextStyle::new(10., 500.).lh(15.), c.secondary))
    } else {
        neutral_focus(el(), c).key("settings-search-clear").role("button").label("Clear search")
            .size(20., 20.).radius(5.).center().focusable(true).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.hover).child(icon(&icons::CLEAR, 12.).color(c.secondary))
            .on_press_tx(move |root: &mut S, tx| clear_search(write(root), tx))
    };
    super::ui::field_box(row().key("settings-search-box").w_full().h(34.).px(9.).gap(7.).items_center(), c, 8.)
        .child(icon(&icons::SEARCH, 15.).color(c.secondary))
        .child(
            neutral_focus(text_input(&s.settings_search, BODY).single_line(), c)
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
        .child(action)
}

fn directory<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let section = |label: &str, tabs: &[SettingsTab], searching: bool| {
        let mut entries = col().w_full().gap(2.).role("tablist").label(label);
        for &tab in tabs {
            let active = s.settings_tab == tab;
            let fg = if active { c.text } else { c.secondary };
            let title = txt(tab.label(), if active { super::ui::LABEL_STRONG } else { BODY }, fg).truncate();
            let mut item = row().key(tab.key()).w_full().min_h(32.).px(10.).py(6.).gap(9.).items_center()
                .radius(8.).continuous_corners()
                .role("tab").label(tab.label()).help(summary(tab)).checked(active)
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .hover_fill(if active { c.active } else { c.hover })
                .press_fill(c.active).focus_ring(1.5, 1., c.secondary)
                .child(icon(tab_icon(tab), 16.).color(fg))
                .child(col().min_w(0.).grow(1.).gap(1.).child(title)
                    .children((searching || narrow).then(|| txt(summary(tab), META, c.secondary).wrap())))
                .on_press_tx(move |root: &mut S, tx| open_page(write(root), tab, narrow, tx));
            if active {
                item = super::ui::lifted(item, c);
            }
            entries = entries.child(item);
        }
        col().w_full().gap(4.)
            .child(txt(label, super::ui::META_ON, c.secondary).px(10.).role("heading").level(2))
            .child(entries)
    };
    let mut list = col().key("settings-directory").w_full().gap(14.).px(2.).pb(12.);
    let query = s.settings_search.text.trim();
    if query.is_empty() {
        for group in GROUPS {
            list = list.child(section(group.label, group.tabs, false));
        }
    } else {
        let tabs = results(query);
        list = list.child(match tabs.len() {
            0 => col().key("settings-empty").role("status").px(10.).py(8.).gap(4.)
                .child(txt("No settings found", super::ui::LABEL_STRONG, c.text))
                .child(txt("Try “font” or “voice”.", META, c.secondary).wrap()),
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
) -> El {
    if s.settings_tab == SettingsTab::Projects && let Some(insp) = &s.project_inspection {
        return super::settings_workspace::remove_dialog(s, insp, write, c);
    }
    let title = txt(s.settings_tab.label(), TITLE, c.text)
        .role("heading").level(1).grow(1.).min_w(0.).wrap();
    let updates = s.settings_tab == SettingsTab::Updates;
    let header = if narrow && updates {
        col().gap(8.).child(title).child(settings_updates_actions(s, write, c).w_full().flex_wrap().justify_end())
    } else {
        row().gap(10.).items_center().min_h(HEADER_HEIGHT)
            .child(title)
            .children((s.settings_tab == SettingsTab::Apps).then(|| badge_pill("Alpha", c.paused_bg, c.paused)))
            .children(updates.then(|| settings_updates_actions(s, write, c)))
            .children((!narrow).then(|| close_button(write, c)))
    };
    let heading = header.key("settings-header").w_full().pb(8.)
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    let mut content = col().w_full().gap(18.).pt(16.).pb(32.).px(2.);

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
        .w_full().max_w(812.).grow(1.).min_h(0.).child(heading)
        .child(col().key("settings-scroll").w_full().grow(1.).min_h(0.)
            .scroll(ScrollSpec { stick_bottom: false }).child(content));

    if narrow {
        let show_directory = s.settings_directory_open || !s.settings_search.text.trim().is_empty();
        let label = if show_directory { "Show current page" } else { "All settings" };
        let browse = neutral_focus(row(), c).key("settings-directory-toggle").h(HEADER_HEIGHT).px(9.).gap(6.).items_center()
            .role("button").label(label).expanded(show_directory).focusable(true).press_on_return().cursor(Cursor::Pointer)
            .radius(8.).fill(if show_directory { c.active } else { c.card })
            .border(1., c.edge).hover_fill(c.hover).press_fill(c.active)
            .child(txt(label, LABEL, c.text))
            .child(icon(if show_directory { &icons::CHEVRON_UP } else { &icons::CHEVRON_DOWN }, 13.).color(c.secondary))
            .on_press_tx(move |root: &mut S, tx| {
                tx.instant();
                let state = write(root);
                state.settings_directory_open = !show_directory;
                if show_directory { state.settings_search = TextEdit::new(""); }
            });
        return surface(write).px(NARROW_SIDE).pt(NARROW_TOP).gap(12.)
            .child(row().key("settings-nav-narrow").w_full().pl(dock_room).items_center().child(browse).child(el().grow(1.)).child(close_button(write, c)))
            .child(search(s, write, c, narrow))
            .child(if show_directory { directory(s, write, c, narrow) } else { page });
    }

    let nav = col().key("settings-nav-sidebar").w(NAV_WIDTH).h_full().min_h(0.)
        .px(WIDE_SIDE).pt(WIDE_TOP).gap(12.).items_start()
        .fill(c.panel.mix(c.chrome, 0.48)).border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(row().px(8.).h(HEADER_HEIGHT).items_center().gap(8.)
            .child(icon(&icons::SETTINGS, 17.).color(c.secondary))
            .child(txt("Settings", TITLE, c.text)))
        .child(search(s, write, c, narrow))
        .child(directory(s, write, c, narrow));
    surface(write).items_center()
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
                ("create persona", "settings-tab-personas", "persona-editor-title"),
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
            assert!(find(&rt, "persona-form-save").is_some());
        }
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
                s.surfaces.settings_tab = SettingsTab::Appearance;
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
