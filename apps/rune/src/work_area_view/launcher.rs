//! The Work area launcher: tool actions and every project in recessed wells, centred in the
//! pane below the tab strip and scrolling from the top once the pane is too short or narrow.
//! The project list is searchable in place, most recent first.

use super::{BADGE, BODY, ICON_FOLDER, ICON_PHONE, LABEL, META, SECTION, txt};
use crate::{
    appearance::ThemeColors,
    browser, icons,
    work_area::{LAUNCHER_SEARCH_KEY as SEARCH_KEY, PickerKind, WorkAreaState},
    workspace_view::identity_mark,
};
use rune::{Cursor, El, Icon, Key, KeyEvent, ScrollSpec, Shadow, TextEdit, Tx, col, el, icon, row, text_input};
use std::collections::HashMap;

/// Widest the launcher column grows; wider panes centre it with equal side gutters.
pub(super) const COLUMN_W: f32 = 520.;
/// Breathing room around the column, also the least gap kept to the pane edges.
pub(super) const GUTTER: f32 = 24.;
pub(super) const NARROW_GUTTER: f32 = 12.;

const WELL_RADIUS: f32 = 12.;
const WELL_PAD: f32 = 4.;
const ROW_RADIUS: f32 = WELL_RADIUS - WELL_PAD;
const ROW_PAD_X: f32 = 8.;
/// One glyph column, one text column and one trailing column shared by every row, so actions
/// and projects line up as a single list.
const GLYPH_W: f32 = 28.;
const TRAIL_W: f32 = 24.;
const PROJECTS_VIEWPORT: &str = "work-area-launcher-projects";
const PROJECT_ROW_H: f32 = 36.;
const PROJECT_ROW_GAP: f32 = 2.;
const PROJECT_LIST_MAX_H: f32 = 6. * PROJECT_ROW_H + 5. * PROJECT_ROW_GAP + 2. * WELL_PAD;

/// A recessed well from the theme's well tokens: shaded upper rim, faint lit lower rim.
fn well(node: El, c: &ThemeColors) -> El {
    node.fill(c.well)
        .radius(WELL_RADIUS)
        .continuous_corners()
        .clip_rounded(WELL_RADIUS)
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow { x: 0., y: 2., blur: 4., spread: 0., color: c.well_shade, inset: true })
        .box_shadow(Shadow { x: 0., y: 0., blur: 2., spread: 0., color: c.well_side, inset: true })
}

/// A small raised surface: lit top edge, soft drop shadow.
fn raised(node: El, c: &ThemeColors) -> El {
    let (top, shadow) = if c.dark { (c.edge_top, 0.35) } else { (c.edge_soft, 0.06) };
    node.fill(c.raised)
        .continuous_corners()
        .border_gradient(1., top, c.edge)
        .shadow(1., 2., c.shadow.alpha(shadow))
}

/// The lifted row used for the current project, as the sidebar marks its selection.
fn lifted(node: El, c: &ThemeColors) -> El {
    let (top, shadow) = if c.dark { (c.edge_top, 0.55) } else { (c.edge_soft, 0.9) };
    node.fill(c.active)
        .border_gradient(1., top, c.edge)
        .shadow(1., 3., c.shadow.alpha(shadow))
}

fn glyph_tile(glyph: &'static Icon, c: &ThemeColors) -> El {
    raised(el().size(GLYPH_W, GLYPH_W).center().radius(8.), c)
        .child(icon(glyph, 14.).color(c.text))
}

fn keycap(key: &str, c: &ThemeColors) -> El {
    el().key(format!("launcher-keycap-{key}")).w(TRAIL_W).center().child(
        raised(el().min_w(20.).h(20.).px(5.).center().radius(5.), c)
            .child(txt(key, BADGE, c.secondary)),
    )
}

fn trailing(child: El) -> El {
    el().w(TRAIL_W).center().child(child)
}

fn row_base<S: 'static>(key: &str, label: &str, on_press: impl Fn(&mut S, &mut Tx) + 'static, c: &ThemeColors) -> El {
    row()
        .key(key)
        .w_full()
        .px(ROW_PAD_X)
        .gap(12.)
        .items_center()
        .radius(ROW_RADIUS)
        .continuous_corners()
        .role("button")
        .label(label)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .hover_fill(c.well_hover)
        .on_press_tx(on_press)
}

#[allow(clippy::too_many_arguments)]
fn action_row<S: 'static>(
    key: &str,
    title: &str,
    detail: &str,
    shortcut: &str,
    glyph: &'static Icon,
    narrow: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let mut r = row_base(key, title, on_press, c)
        .min_h(52.)
        .py(8.)
        .child(glyph_tile(glyph, c))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(1.)
                .child(txt(title, LABEL, c.text).wrap())
                .child(txt(detail, META, c.muted).wrap()),
        );
    if !narrow {
        r = r.child(keycap(shortcut, c));
    }
    r
}

fn section(label: &str, count: Option<usize>, c: &ThemeColors) -> El {
    let mut head = row()
        .w_full()
        .px(ROW_PAD_X + WELL_PAD)
        .gap(6.)
        .items_center()
        .child(txt(label, SECTION, c.muted));
    if let Some(n) = count {
        head = head.child(txt(n.to_string(), SECTION, c.muted.alpha(0.7)));
    }
    head
}

pub(super) fn launcher_view<S: 'static>(
    wa: &WorkAreaState,
    project_marks: &HashMap<String, Option<rune::Image>>,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let projects = wa.available_projects();
    let agent_count = wa.catalog_agents.len();
    let project_detail = match projects.len() {
        0 => wa.projects_error.clone().unwrap_or_else(|| "No projects yet".into()),
        1 => format!("Files, changes and changelog for {}", projects[0].title),
        n => format!("Search {n} projects"),
    };
    let agent_detail = match agent_count {
        0 => "No project workers running".to_string(),
        1 => "1 project worker".to_string(),
        n => format!("{n} project workers"),
    };

    let single_project = (projects.len() == 1).then(|| (projects[0].id.clone(), projects[0].title.clone()));
    let actions = well(col().key("work-area-launcher-actions"), c)
        .w_full()
        .gap(2.)
        .padding(WELL_PAD)
        .child(action_row(
            "launcher-project",
            "Open project",
            &project_detail,
            "P",
            &ICON_FOLDER,
            narrow,
            c,
            move |s: &mut S, tx: &mut Tx| {
                let wa = get_mut(s);
                if let Some((id, title)) = &single_project {
                    wa.open_project(id, title);
                } else {
                    tx.focus(SEARCH_KEY, true);
                }
            },
        ))
        .child(action_row(
            "launcher-browser",
            "New tab",
            "Search or open a website",
            "B",
            &browser::GLOBE,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_browser(),
        ))
        .child(action_row(
            "launcher-agent",
            "Agent tabs",
            &agent_detail,
            "A",
            &icons::IN_FLIGHT,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_picker(PickerKind::Agent),
        ))
        .child(action_row(
            "launcher-simulator",
            "Simulator",
            "Inspect and control iOS simulators",
            "S",
            &ICON_PHONE,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_simulator(),
        ));

    let mut content = col()
        .key("work-area-launcher")
        .w_full()
        .max_w(COLUMN_W + 2. * GUTTER)
        .gap(8.)
        .padding(if narrow { NARROW_GUTTER } else { GUTTER })
        .child(section("Open", None, c))
        .child(actions);

    if !projects.is_empty() {
        content = content
            .child(el().h(8.))
            .child(section("Projects", Some(projects.len()), c))
            .child(project_list(wa, projects, project_marks, c, narrow, get_mut));
    }

    // Equal spacers centre the column while the pane has room; once the column is taller than
    // the pane they collapse and the list scrolls from its top instead of clipping above it.
    col()
        .key("work-area-launcher-scroll")
        .w_full()
        .h_full()
        .min_h(0.)
        .items_center()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(el().key("work-area-launcher-top").grow(1.))
        .child(content)
        .child(el().key("work-area-launcher-bottom").grow(1.))
}

/// Every project in recency order behind one search field, filtered in place. Return opens
/// the first match, Down moves into the list, and Escape clears the search before it leaves.
fn project_list<S: 'static>(
    wa: &WorkAreaState,
    projects: Vec<crate::work_area_client::HostProject>,
    project_marks: &HashMap<String, Option<rune::Image>>,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let query = wa.launcher_filter.text.trim().to_lowercase();
    let matches: Vec<_> = projects
        .into_iter()
        .filter(|p| query.is_empty() || p.title.to_lowercase().contains(&query))
        .collect();
    let row_key = |id: &str| format!("launcher-project-{id}");
    let first = matches.first().map(|p| (p.id.clone(), p.title.clone(), row_key(&p.id)));

    let submit = first.clone();
    let down = first.as_ref().map(|(_, _, key)| key.clone());
    let search = el().key("launcher-project-search-field").w_full().child(
        row()
            .w_full()
            .h(if narrow { 40. } else { 32. })
            .px(10.)
            .gap(8.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(c.search)
            .border(1., c.edge_soft)
            .child(el().w(GLYPH_W - 10.).center().child(icon(&icons::SEARCH, 13.).color(c.muted)))
            .child(
                text_input(&wa.launcher_filter, BODY)
                    .single_line()
                    .key(SEARCH_KEY)
                    .grow(1.)
                    .min_w(0.)
                    .color(c.text)
                    .label("Search projects")
                    .placeholder("Search projects", c.muted)
                    .on_edit(move |s: &mut S| &mut get_mut(s).launcher_filter)
                    .on_input_change(|_: &mut S, tx| tx.scroll_to_y(PROJECTS_VIEWPORT, 0.))
                    .on_submit(move |s: &mut S, _: &mut Tx| {
                        if let Some((id, title, _)) = &submit {
                            open_from_launcher(get_mut(s), id, title);
                        }
                    }),
            ),
    )
    .on_key_preview(move |s: &mut S, ev: &KeyEvent, tx: &mut Tx| {
        if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.shift {
            return false;
        }
        match ev.key {
            Key::Down => match &down {
                Some(key) => {
                    tx.focus(key.clone(), true);
                    true
                }
                None => false,
            },
            Key::Escape => {
                let wa = get_mut(s);
                if wa.launcher_filter.text.is_empty() {
                    return false;
                }
                wa.launcher_filter = TextEdit::new("");
                tx.scroll_to_y(PROJECTS_VIEWPORT, 0.);
                true
            }
            _ => false,
        }
    });

    let mut list = well(col().key(PROJECTS_VIEWPORT), c)
        .w_full()
        .max_h(PROJECT_LIST_MAX_H)
        .scroll(ScrollSpec::default())
        .gap(PROJECT_ROW_GAP)
        .padding(WELL_PAD)
        .role("list")
        .label("Projects")
        .focus_group();
    if matches.is_empty() {
        let query = wa.launcher_filter.text.trim();
        list = list.child(
            row()
                .key("launcher-projects-empty")
                .w_full()
                .min_h(44.)
                .px(ROW_PAD_X)
                .gap(12.)
                .items_center()
                .child(el().w(GLYPH_W))
                .child(txt(format!("No projects match “{query}”"), LABEL, c.muted).wrap().grow(1.).min_w(0.)),
        );
    }
    for p in matches {
        let current = wa.context_project_id.as_deref() == Some(p.id.as_str());
        let (pid, title) = (p.id.clone(), p.title.clone());
        let mut item = row_base(
            &row_key(&p.id),
            &p.title,
            move |s: &mut S, _: &mut Tx| open_from_launcher(get_mut(s), &pid, &title),
            c,
        )
        .min_h(PROJECT_ROW_H)
        .py(4.)
        .child(el().w(GLYPH_W).center().child(identity_mark(
            &p.title, project_marks.get(&p.id).and_then(Option::as_ref), None, 20., c,
        )))
        .child(
            txt(&p.title, LABEL, if current { c.text } else { c.secondary })
                .truncate()
                .grow(1.)
                .min_w(0.),
        )
        .child(trailing(icon(&icons::CHEVRON_RIGHT, 12.).color(c.muted)));
        if current {
            item = lifted(item.hover_fill(c.active), c);
        }
        list = list.child(item);
    }
    col().key("work-area-launcher-project-list").w_full().gap(6.).child(search).child(list)
}

fn open_from_launcher(wa: &mut WorkAreaState, id: &str, title: &str) {
    wa.launcher_filter = TextEdit::new("");
    wa.open_project(id, title);
}

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
