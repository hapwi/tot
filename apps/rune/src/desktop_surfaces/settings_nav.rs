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
use rune::{Curve, Cursor, Easing, El, Icon, ScrollSpec, Shadow, TextEdit, TextStyle, Transition, col, el, icon, row, text_input};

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

const TITLE: TextStyle = TextStyle::new(20., 600.).lh(26.);
const NAV_WIDTH: f32 = 212.;
const NARROW_SIDE: f32 = 16.;
const NARROW_TOP: f32 = 14.;
const WIDE_SIDE: f32 = 14.;
const WIDE_TOP: f32 = 14.;
const BACK_HEIGHT: f32 = 38.;

const MEMORY: Icon = hugeicons::BRAIN;
const APPEARANCE: Icon = hugeicons::PALETTE;
const PROJECTS: Icon = hugeicons::FOLDER;
const ROUTINES: Icon = hugeicons::CALENDAR_CLOCK;
const PROVIDERS: Icon = hugeicons::CPU;
const APPS: Icon = hugeicons::LAYOUT_GRID;
const DEVICES: Icon = hugeicons::NETWORK;
const UPDATES: Icon = hugeicons::DOWNLOAD;
const BACK: Icon = hugeicons::ARROW_LEFT;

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


fn back_to_app<S: 'static>(write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors) -> El {
    neutral_focus(row(), c).key("settings-close").h(BACK_HEIGHT).px(8.).gap(8.).items_center()
        .radius(8.).hover_fill(c.hover).press_fill(c.active)
        .role("button").label("Back to app").focusable(true).cursor(Cursor::Pointer)
        .child(icon(&BACK, 15.).color(c.secondary))
        .child(txt("Back to app", LABEL, c.secondary))
        .on_press(move |root: &mut S| { write(root).close(); })
}

fn search<S: 'static>(s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors) -> El {
    super::ui::field_box(row().key("settings-search-box").w_full().h(32.).px(9.).gap(7.).items_center(), c, 8.)
        .child(icon(&icons::SEARCH, 15.).color(c.muted))
        .child(
            neutral_focus(text_input(&s.settings_search, BODY).single_line(), c)
                .key("settings-search").grow(1.).min_w(0.).h(30.).py(5.)
                .label("Search settings").placeholder("Search settings", c.muted).color(c.text)
                .on_edit(move |root: &mut S| &mut write(root).settings_search)
                .on_submit(move |root: &mut S, tx| {
                    let state = write(root);
                    let query = state.settings_search.text.trim();
                    if query.is_empty() { return; }
                    let mut matches = SettingsTab::ALL.iter().copied().filter(|tab| tab.matches_query(query));
                    if let Some(tab) = matches.next() && matches.next().is_none() {
                        tx.instant();
                        state.select_settings_tab(tab);
                        tx.scroll_to_y("settings-scroll", 0.);
                    }
                }),
        )
        .children((!s.settings_search.text.is_empty()).then(|| {
            neutral_focus(el(), c).key("settings-search-clear").role("button").label("Clear search")
                .size(20., 20.).radius(5.).center().focusable(true).cursor(Cursor::Pointer)
                .hover_fill(c.hover).child(icon(&icons::CLEAR, 12.).color(c.secondary))
                .on_press_tx(move |root: &mut S, tx| {
                    write(root).settings_search = TextEdit::new("");
                    tx.focus("settings-search", false);
                })
        }))
}

fn directory<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let mut list = col().key("settings-directory").w_full().gap(16.).px(2.).pb(16.);
    let mut any_match = false;
    for group in GROUPS {
        let mut entries = col().w_full().gap(2.).role("tablist").label(group.label);
        let mut visible = false;
        for tab in group.tabs.iter().copied().filter(|tab| tab.matches_query(&s.settings_search.text)) {
            visible = true;
            let active = s.settings_tab == tab;
            let fg = if active { c.text } else { c.secondary };
            let mut item = row().key(tab.key()).w_full().min_h(31.).px(10.).gap(9.).items_center()
                .radius(7.).continuous_corners()
                .role("tab").label(tab.label()).checked(active).focusable(true).cursor(Cursor::Pointer)
                .hover_fill(if active { c.active } else { c.hover })
                .press_fill(c.active).focus_ring(1.5, 1., c.secondary)
                .child(icon(tab_icon(tab), 16.).color(fg))
                .child(txt(tab.label(), if active { super::ui::LABEL_STRONG } else { BODY }, fg).truncate().grow(1.).min_w(0.))
                .on_press_tx(move |root: &mut S, tx| {
                    tx.instant();
                    write(root).select_settings_tab(tab);
                    tx.scroll_to_y("settings-scroll", 0.);
                });
            if active {
                item = super::ui::lifted(item, c);
            }
            entries = entries.child(item);
        }
        if visible {
            any_match = true;
            list = list.child(
                col().w_full().gap(4.)
                    .child(txt(&group.label.to_uppercase(), TextStyle::new(10.5, 600.).lh(15.), c.secondary).px(10.))
                    .child(entries),
            );
        }
    }
    if !any_match {
        list = list.child(txt("No matching settings.", BODY, c.muted).px(9.).py(7.));
    }
    col().key("settings-nav-scroll").w_full().grow(1.).min_h(0.)
        .scroll(ScrollSpec { stick_bottom: false }).child(list)
}

impl DesktopSurfacesState {
    /// Leading edge and centerline of the Settings navigation's Back row.
    pub(crate) fn settings_sidebar_dock(&self, _width: f32, narrow: bool, button_height: f32) -> Option<[f32; 2]> {
        if self.active != Some(super::DesktopSurface::Settings)
            || (self.settings_tab == SettingsTab::Projects && self.project_inspection.is_some())
        {
            return None;
        }
        let [left, top] = if narrow { [NARROW_SIDE, NARROW_TOP] }
            else { [WIDE_SIDE, WIDE_TOP] };
        Some([left, top + (BACK_HEIGHT - button_height) / 2.])
    }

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
        col().gap(8.).child(title).child(settings_updates_actions(s, write, c).w_full().justify_end())
    } else {
        row().gap(10.).items_center().min_h(BACK_HEIGHT)
            .child(title)
            .children((s.settings_tab == SettingsTab::Apps).then(|| badge_pill("Alpha", c.paused_bg, c.paused)))
            .children(updates.then(|| settings_updates_actions(s, write, c)))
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
        .w_full().max_w(748.).grow(1.).min_h(0.).child(heading)
        .child(col().key("settings-scroll").w_full().grow(1.).min_h(0.)
            .scroll(ScrollSpec { stick_bottom: false }).child(content));

    if narrow {
        let show_directory = s.settings_directory_open || !s.settings_search.text.trim().is_empty();
        let label = if show_directory { "Show current page" } else { "All settings" };
        let browse = neutral_focus(row(), c).key("settings-directory-toggle").h(BACK_HEIGHT).px(9.).gap(6.).items_center()
            .role("button").label(label).expanded(show_directory).focusable(true).cursor(Cursor::Pointer)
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
        return col().key("settings-surface").grow(1.).min_w(0.).w_full().h_full().min_h(0.).px(NARROW_SIDE).pt(NARROW_TOP).gap(12.)
            .child(row().key("settings-nav-narrow").w_full().pl(dock_room).items_center().child(back_to_app(write, c)).child(el().grow(1.)).child(browse))
            .child(search(s, write, c))
            .child(if show_directory { directory(s, write, c) } else { page });
    }

    let nav = col().key("settings-nav-sidebar").w(NAV_WIDTH).h_full().min_h(0.)
        .px(WIDE_SIDE).pt(WIDE_TOP).gap(14.).items_start()
        .fill(c.panel.mix(c.chrome, 0.48)).border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(row().pl(dock_room).child(back_to_app(write, c)))
        .child(search(s, write, c))
        .child(directory(s, write, c));
    col().key("settings-surface").grow(1.).min_w(0.).w_full().h_full().min_h(0.).items_center()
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
