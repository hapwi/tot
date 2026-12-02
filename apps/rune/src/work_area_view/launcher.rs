//! The Work area launcher: tool actions and quick projects in recessed wells, centred in the
//! pane below the tab strip and scrolling from the top once the pane is too short or narrow.

use super::{BADGE, ICON_FOLDER, ICON_PHONE, LABEL, META, SECTION, txt};
use crate::{
    appearance::ThemeColors,
    browser, icons,
    work_area::{PickerKind, WorkAreaState},
};
use rune::{Cursor, El, Icon, ScrollSpec, Shadow, col, el, icon, row};

/// Widest the launcher column grows; wider panes centre it with equal side gutters.
pub(super) const COLUMN_W: f32 = 520.;
/// Breathing room around the column, also the least gap kept to the pane edges.
pub(super) const GUTTER: f32 = 24.;
pub(super) const NARROW_GUTTER: f32 = 12.;
/// Quick projects shown before the list hands off to the full project picker.
pub(super) const QUICK_PROJECTS: usize = 6;

const WELL_RADIUS: f32 = 12.;
const WELL_PAD: f32 = 4.;
const ROW_RADIUS: f32 = WELL_RADIUS - WELL_PAD;
const ROW_PAD_X: f32 = 8.;
/// One glyph column, one text column and one trailing column shared by every row, so actions
/// and projects line up as a single list.
const GLYPH_W: f32 = 28.;
const TRAIL_W: f32 = 24.;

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

fn row_base<S: 'static>(key: &str, label: &str, on_press: impl Fn(&mut S) + 'static, c: &ThemeColors) -> El {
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
        .on_press(on_press)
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
    on_press: impl Fn(&mut S) + 'static,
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
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let projects = wa.available_projects();
    let agent_count = wa.catalog_agents.len();
    let project_detail = match projects.len() {
        0 => wa.projects_error.clone().unwrap_or_else(|| "No projects yet".into()),
        1 => format!("Files, changes and changelog for {}", projects[0].title),
        n => format!("Choose from {n} projects"),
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
            move |s: &mut S| {
                let wa = get_mut(s);
                if let Some((id, title)) = &single_project {
                    wa.open_project(id, title);
                } else {
                    wa.open_picker(PickerKind::Project);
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
            move |s: &mut S| get_mut(s).open_browser(),
        ))
        .child(action_row(
            "launcher-agent",
            "Agent tabs",
            &agent_detail,
            "A",
            &icons::IN_FLIGHT,
            narrow,
            c,
            move |s: &mut S| get_mut(s).open_picker(PickerKind::Agent),
        ))
        .child(action_row(
            "launcher-simulator",
            "Simulator",
            "Inspect and control iOS simulators",
            "S",
            &ICON_PHONE,
            narrow,
            c,
            move |s: &mut S| get_mut(s).open_simulator(),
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
        let total = projects.len();
        let mut list = well(col().key("work-area-launcher-projects"), c)
            .w_full()
            .gap(2.)
            .padding(WELL_PAD);
        for p in projects.into_iter().take(QUICK_PROJECTS) {
            let current = wa.context_project_id.as_deref() == Some(p.id.as_str());
            let (pid, title) = (p.id.clone(), p.title.clone());
            let mut item = row_base(
                &format!("launcher-quick-project-{}", p.id),
                &p.title,
                move |s: &mut S| get_mut(s).open_project(&pid, &title),
                c,
            )
            .min_h(36.)
            .py(4.)
            .child(el().w(GLYPH_W).center().child(icon(&ICON_FOLDER, 14.).color(if current { c.text } else { c.secondary })))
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
        if total > QUICK_PROJECTS {
            list = list.child(
                row_base(
                    "launcher-all-projects",
                    "All projects",
                    move |s: &mut S| get_mut(s).open_picker(PickerKind::Project),
                    c,
                )
                .min_h(36.)
                .py(4.)
                .child(el().w(GLYPH_W))
                .child(txt("All projects", LABEL, c.muted).truncate().grow(1.).min_w(0.))
                .child(trailing(icon(&icons::CHEVRON_RIGHT, 12.).color(c.muted))),
            );
        }
        content = content
            .child(el().h(8.))
            .child(section("Projects", Some(total), c))
            .child(list);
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

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
