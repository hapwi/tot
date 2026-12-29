//! The Work area launcher: tool actions and every project in recessed wells, centred in the
//! pane below the tab strip and scrolling from the top once the pane is too short or narrow.
//! The project list is searchable in place, most recent first.

use super::{BADGE, BODY, ICON_PHONE, LABEL, SECTION, txt};
use crate::{
    appearance::ThemeColors,
    browser, icons,
    work_area::{LAUNCHER_SEARCH_KEY as SEARCH_KEY, WorkAreaState},
    workspace_view::identity_mark,
};
use rune::{Cursor, El, Icon, Key, KeyEvent, ScrollSpec, Shadow, TextEdit, Tx, col, el, icon, row, text_input};
use std::{collections::HashMap, rc::Rc};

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
        .focus_ring(1., -1., c.secondary)
        .hover_fill(c.well_hover)
        .on_press_tx(on_press)
}

fn action_row<S: 'static>(
    key: &str,
    title: &str,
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
                .child(txt(title, LABEL, c.text).wrap()),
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
    browser: &browser::Browser,
    get_browser_mut: fn(&mut S) -> &mut browser::Browser,
) -> El {
    let projects = wa.project_snapshot();
    let mut actions = well(col().key("work-area-launcher-actions"), c)
        .w_full()
        .gap(2.)
        .padding(WELL_PAD)
        .child(action_row(
            "launcher-browser",
            "New browser tab",
            "B",
            &browser::GLOBE,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_browser(),
        ))
        .child(action_row(
            "launcher-context",
            "Context",
            "C",
            &icons::USAGE,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_context(),
        ))
        .child(action_row(
            "launcher-simulator",
            "iOS Simulator",
            "S",
            &ICON_PHONE,
            narrow,
            c,
            move |s: &mut S, _: &mut Tx| get_mut(s).open_simulator(),
        ));

    if browser.has_closed_page() || wa.last_closed().is_some() {
        let shortcut = if cfg!(target_os = "macos") { "⇧⌘T" } else { "Ctrl+Shift+T" };
        actions = actions.child(row_base("launcher-reopen", "Reopen closed tab", move |s: &mut S, _| {
            let last = get_mut(s).last_closed();
            let page = get_browser_mut(s).reopen_after(last);
            get_mut(s).reopen_closed(page);
        }, c).min_h(52.).py(8.)
            .child(glyph_tile(&crate::hugeicons::REFRESH, c))
            .child(txt("Reopen closed tab", LABEL, c.text).wrap().min_w(0.).grow(1.))
            .children((!narrow).then(|| txt(shortcut, BADGE, c.secondary))));
    }

    let content = col()
        .key("work-area-launcher")
        .w_full()
        .max_w(COLUMN_W + 2. * GUTTER)
        .gap(8.)
        .padding(if narrow { NARROW_GUTTER } else { GUTTER })
        .child(actions)
        .child(el().h(8.))
        .child(section("Projects", Some(projects.len()), c))
        .child(project_list(wa, projects, project_marks, c, narrow, get_mut));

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
    projects: &Rc<[crate::work_area_client::HostProject]>,
    project_marks: &HashMap<String, Option<rune::Image>>,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let has_projects = !projects.is_empty();
    let query = crate::search_text::fold(wa.launcher_filter.text.trim());
    let mut title = String::new();
    let matches: Rc<[_]> = projects
        .iter()
        .enumerate()
        .filter(|(_, p)| query.is_empty() || {
            crate::search_text::fold_into(&p.title, &mut title);
            title.contains(&query)
        })
        .map(|(i, p)| (i, project_marks.get(&p.id).and_then(Clone::clone)))
        .collect();
    let first = matches.first().map(|(i, _)| {
        let p = &projects[*i];
        (p.id.clone(), p.title.clone(), row_key(&p.id))
    });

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
                    tx.scroll_into_view_in(PROJECTS_VIEWPORT, key.clone());
                    tx.focus_when_shown(key.clone(), true);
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
        let empty = if has_projects {
            format!("No projects match “{}”", wa.launcher_filter.text.trim())
        } else {
            wa.projects_error.clone().unwrap_or_else(|| "No projects yet".into())
        };
        list = list.child(
            row()
                .key("launcher-projects-empty")
                .w_full()
                .min_h(44.)
                .px(ROW_PAD_X)
                .gap(12.)
                .items_center()
                .child(el().w(GLYPH_W))
                .child(txt(empty, LABEL, c.muted).wrap().grow(1.).min_w(0.)),
        );
    }
    // Small lists keep ordinary Tab order. Larger catalogs share the ordered
    // snapshot and only build the rows near this six-row viewport.
    if matches.len() <= 32 {
        for (i, image) in matches.iter() {
            let p = &projects[*i];
            let current = wa.context_project_id.as_deref() == Some(p.id.as_str());
            list = list.child(project_row(p, image.as_ref(), current, c, get_mut));
        }
    } else {
        let projects = projects.clone();
        let keys = projects.clone();
        let indices = matches.clone();
        let current = wa.context_project_id.clone();
        let colors = *c;
        let rows = col().w_full().gap(PROJECT_ROW_GAP).growth(rune::GrowthSpec::default())
            .virtual_rows(matches.len(), PROJECT_ROW_H,
                move |_: &S, i| row_key(&keys[indices[i].0].id).into(),
                move |_: &S, i| {
                    let (index, image) = &matches[i];
                    let p = &projects[*index];
                    let chosen = current.as_ref() == Some(&p.id);
                    let key_at = |index: usize| row_key(&projects[matches[index].0].id);
                    let previous = i.checked_sub(1).map(key_at);
                    let next = (i + 1 < matches.len()).then(|| key_at(i + 1));
                    let first = key_at(0);
                    let last = key_at(matches.len() - 1);
                    project_row(p, image.as_ref(), chosen, &colors, get_mut)
                        .on_key_preview(move |_: &mut S, ev: &KeyEvent, tx: &mut Tx| {
                            if ev.mods != Default::default() { return false; }
                            let key = match ev.key {
                                Key::Up => previous.as_ref(),
                                Key::Down => next.as_ref(),
                                Key::Home => Some(&first),
                                Key::End => Some(&last),
                                _ => return false,
                            };
                            let Some(key) = key else { return false };
                            tx.scroll_into_view_in(PROJECTS_VIEWPORT, key.clone());
                            tx.focus_when_shown(key.clone(), true);
                            true
                        })
                });
        list = list.h(PROJECT_LIST_MAX_H).child(rows);
    }
    col().key("work-area-launcher-project-list").w_full().gap(6.)
        .children(has_projects.then_some(search)).child(list)
}

fn row_key(id: &str) -> String {
    format!("launcher-project-{id}")
}

fn project_row<S: 'static>(
    p: &crate::work_area_client::HostProject,
    image: Option<&rune::Image>,
    current: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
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
        &p.title, image, None, 20., c,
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
    item
}

fn open_from_launcher(wa: &mut WorkAreaState, id: &str, title: &str) {
    wa.launcher_filter = TextEdit::new("");
    wa.open_project(id, title);
}

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
