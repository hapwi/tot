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
use super::settings_system::{settings_host_devices_body, settings_updates_body};
use super::settings_workspace::{
    settings_hapstack_body, settings_personas_body, settings_projects_body,
    settings_routines_body,
};
use super::ui::{
    BADGE, LABEL, META, PAGE_TITLE, SECTION_TITLE, badge_pill, banner, input_field,
    secondary_button, txt,
};
use crate::appearance::ThemeColors;
use rune::{Color, Cursor, El, ScrollSpec, col, el, row};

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

pub fn settings_view<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let margin = if narrow { 14. } else { 24. };

    let mut page_heading = row()
        .gap(8.)
        .items_center()
        .child(txt(s.settings_tab.label(), PAGE_TITLE, c.text));
    if s.settings_tab == SettingsTab::Apps {
        page_heading = page_heading.child(badge_pill("Alpha", c.paused_bg, c.paused));
    }

    let header = row()
        .key("settings-header")
        .w_full()
        .min_h(48.)
        .px(16.)
        .gap(10.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(page_heading)
        .child(el().grow(1.))
        .child(secondary_button(
            "settings-close".into(),
            "Done",
            false,
            false,
            c,
            move |root: &mut S| {
                write(root).close();
            },
        ));

    let mut content = col()
        .w_full()
        .max_w(720.)
        .gap(16.)
        .px(margin)
        .py(18.);

    if let Some(err) = &s.settings_error {
        content = content.child(banner(err, true, c));
    } else if let Some(note) = &s.settings_notice {
        content = content.child(banner(note, false, c));
    }

    content = match s.settings_tab {
        SettingsTab::General => settings_general_body(s, write, c, content),
        SettingsTab::Memory => settings_memory_body(s, write, c, content),
        SettingsTab::Appearance => settings_appearance_body(s, write, c, content),
        SettingsTab::Projects => settings_projects_body(s, write, c, content),
        SettingsTab::Personas => settings_personas_body(s, write, c, content),
        SettingsTab::Routines => settings_routines_body(s, write, c, content),
        SettingsTab::Hapstack => settings_hapstack_body(s, write, c, content),
        SettingsTab::Providers => settings_providers_body(s, write, c, content),
        SettingsTab::Apps => settings_apps_body(s, write, c, content),
        SettingsTab::Browser => settings_browser_body(s, write, c, content),
        SettingsTab::HostDevices => settings_host_devices_body(s, write, c, content),
        SettingsTab::Updates => settings_updates_body(s, write, c, content),
    };

    if let Some(version) = &s.host_version {
        content = content.child(
            row()
                .w_full()
                .pt(4.)
                .child(txt(&format!("Tot host v{version}"), META, c.muted)),
        );
    }

    let scroll_body = col()
        .key("settings-scroll")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .items_center()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(content);

    let main_pane = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .min_h(0.)
        .child(header)
        .child(scroll_body);

    if narrow {
        let mut strip = row()
            .key("settings-nav-narrow")
            .w_full()
            .px(12.)
            .py(8.)
            .gap(6.)
            .border_sides([0., 0., 1., 0.], c.edge_soft);
        for &tab in SettingsTab::ALL {
            if !tab.matches_query(&s.settings_search.text) {
                continue;
            }
            let active = s.settings_tab == tab;
            strip = strip.child(secondary_button(
                tab.key().into(),
                tab.label(),
                active,
                false,
                c,
                move |root: &mut S| write(root).select_settings_tab(tab),
            ));
        }
        return col()
            .key("settings-surface")
            .w_full()
            .grow(1.)
            .min_h(0.)
            .child(strip)
            .child(main_pane);
    }

    // Wide desktop sidebar with search + 4 grouped sections.
    let mut nav_list = col().w_full().gap(12.).px(10.).py(10.);
    let query = &s.settings_search.text;
    let mut any_match = false;
    for group in GROUPS {
        let visible: Vec<SettingsTab> = group
            .tabs
            .iter()
            .copied()
            .filter(|tab| tab.matches_query(query))
            .collect();
        if visible.is_empty() {
            continue;
        }
        any_match = true;
        let mut group_col = col()
            .w_full()
            .gap(2.)
            .child(txt(&group.label.to_uppercase(), BADGE, c.muted).px(8.).py(2.));
        for tab in visible {
            let active = s.settings_tab == tab;
            let mut item = row()
                .key(tab.key())
                .w_full()
                .h(30.)
                .px(10.)
                .gap(6.)
                .items_center()
                .radius(7.)
                .continuous_corners()
                .fill(if active { c.active } else { Color::TRANSPARENT })
                .hover_fill(if active { c.active } else { c.hover })
                .border_gradient(
                    if active { 1. } else { 0. },
                    c.edge_top,
                    c.edge,
                )
                .role("tab")
                .label(tab.label())
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child(
                    txt(tab.label(), LABEL, if active { c.text } else { c.secondary })
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                )
                .on_press(move |root: &mut S| write(root).select_settings_tab(tab));
            if tab == SettingsTab::Apps {
                item = item.child(badge_pill("Alpha", c.paused_bg, c.paused));
            }
            group_col = group_col.child(item);
        }
        nav_list = nav_list.child(group_col);
    }
    if !any_match {
        nav_list = nav_list.child(txt("No matching settings.", META, c.muted).px(8.));
    }

    let sidebar = col()
        .key("settings-nav-sidebar")
        .w(212.)
        .h_full()
        .min_h(0.)
        .border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(
            row()
                .w_full()
                .min_h(48.)
                .px(14.)
                .items_center()
                .child(txt("Settings", SECTION_TITLE, c.text)),
        )
        .child(
            row()
                .w_full()
                .px(10.)
                .pb(8.)
                .child(input_field(
                    "settings-search",
                    &s.settings_search,
                    "Search settings",
                    "Search settings…",
                    c,
                    move |root: &mut S| &mut write(root).settings_search,
                )),
        )
        .child(
            col()
                .w_full()
                .grow(1.)
                .min_h(0.)
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(nav_list),
        );

    row()
        .key("settings-surface")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .child(sidebar)
        .child(main_pane)
}
