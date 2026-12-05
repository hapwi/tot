use super::*;
use rune::{HasPopup, TextEdit, Tx};

const DIALOG: &str = "project-palette";
const SEARCH: &str = "project-palette-query";
const RESULTS: &str = "project-palette-results";
const SCROLL: &str = "project-palette-scroll";
const ADD: &str = "project-palette-add";

#[derive(Default)]
pub(crate) struct Palette {
    pub open: bool,
    query: TextEdit,
    selection: Option<String>,
    return_focus: Option<String>,
}

fn project_key(project: &Channel) -> String {
    format!("project-palette/{}", project.id)
}

fn matches<'a>(query: &str, projects: &'a [Channel]) -> Vec<&'a Channel> {
    let query = query.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    if query.is_empty() {
        return projects.iter().collect();
    }
    let mut ranked = projects.iter().filter_map(|project| {
        let name = project.name.to_lowercase();
        if !query.split_whitespace().all(|term| name.contains(term)) {
            return None;
        }
        Some((if name == query { 0 } else if name.starts_with(&query) { 1 } else { 2 }, project))
    }).collect::<Vec<_>>();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.into_iter().map(|(_, project)| project).collect()
}

fn selected(palette: &Palette, projects: &[&Channel]) -> Option<String> {
    if let Some(key) = palette.selection.as_deref()
        && (key == ADD || projects.iter().any(|project| project_key(project) == key))
    {
        return Some(key.to_owned());
    }
    let query = palette.query.text.trim().to_lowercase();
    projects.first().map(|project| project_key(project)).or_else(|| {
        (query.is_empty() || "add project".contains(&query)).then(|| ADD.to_owned())
    })
}

pub(crate) fn open(s: &mut State, tx: &mut Tx, opener: Option<&str>) {
    s.pins.close_menu();
    s.terminals_menu.open = false;
    s.changes_menu.open = false;
    s.stash.open = false;
    s.surfaces.close_composer_model_picker();
    s.surfaces.close_sidebar_update_popover();
    s.palette = Palette {
        open: true,
        return_focus: opener.or_else(|| tx.focused()).map(str::to_owned),
        ..Palette::default()
    };
    tx.focus_when_shown(SEARCH, false);
}

pub(super) fn add(s: &mut State, tx: &mut Tx) {
    let local = add_project::resolve_local(&s.host.project_visit_identity());
    s.add_project.toggle(&s.surfaces.client, local, s.wake.as_ref());
    tx.focus_when_shown("add-project-path", false);
}

pub(super) fn search(s: &mut State, tx: &mut Tx) {
    if !s.add_project.busy() && s.add_project.notice.is_some()
        && s.add_project.place == add_project::Place::Connected
    {
        s.next_read = 0.;
    }
    s.add_project.close();
    tx.focus_when_shown(SEARCH, false);
}

pub(crate) fn close(s: &mut State, tx: &mut Tx) {
    if let Some(key) = s.palette.return_focus.take() {
        tx.focus_when_shown(key, true);
    }
    s.add_project.close();
    s.palette.open = false;
}

fn activate(s: &mut State, tx: &mut Tx, key: &str) {
    if key == ADD {
        add(s, tx);
    } else if let Some(id) = key.strip_prefix("project-palette/") {
        s.palette.open = false;
        s.open(Page::Project(id.to_owned()));
        tx.focus_when_shown(if s.can_chat { "message" } else { "open-team" }, false);
    }
}

fn shortcut() -> &'static str {
    if cfg!(target_os = "macos") { "⌘K" } else { "Ctrl K" }
}

pub(super) fn trigger(c: &Colors, narrow: bool, open_now: bool) -> El {
    let mut trigger = row().key("project-search")
        .role("button").label("Find a project").has_popup(HasPopup::Dialog)
        .expanded(open_now).help(format!("Find a project ({})", shortcut()))
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .on_press_tx(|s: &mut State, tx| open(s, tx, Some("project-search")))
        .w_full().h(if narrow { 42. } else { 30. }).pl(RAIL_ROW_PAD).pr(9.)
        .gap(10.).items_center().radius(8.).continuous_corners()
        .fill(c.search).hover_fill(c.hover).border_gradient(1., c.edge, c.edge_soft)
        .child(rail_mark(glyph(&icons::SEARCH, 13., c.muted)))
        .child(label("Find a project…", NAV_ITEM, c.muted).grow(1.).min_w(0.).max_lines(1));
    if !narrow {
        trigger = trigger.child(keycap(shortcut(), c));
    }
    trigger
}

fn keycap(text: &str, c: &Colors) -> El {
    el().px(5.).py(1.).radius(4.).fill(c.well)
        .border_gradient(1., c.edge, c.edge_soft).child(label(text, META, c.muted))
}

fn search_view(s: &State, c: &Colors, narrow: bool) -> El {
    let projects = matches(&s.palette.query.text, &s.catalog.project_bots);
    let current = selected(&s.palette, &projects);
    let query = text_input(&s.palette.query, TextStyle::new(16., 400.).lh(22.))
        .key(SEARCH).role("combobox").label("Find a project").color(c.text)
        .expanded(true).has_popup(HasPopup::Listbox).controls(RESULTS).active_descendant(current.clone().unwrap_or_default())
        .autofocus().grow(1.).min_w(0.).h(40.).py(9.)
        .placeholder("Find a project…", c.muted)
        .on_edit(|s: &mut State| &mut s.palette.query)
        .on_input_change(|s: &mut State, _| s.palette.selection = None)
        .on_input_key(|s: &mut State, ev, tx| {
            if ev.mods.alt || ev.mods.shift || ev.mods.ctrl || ev.mods.cmd {
                return false;
            }
            let projects = matches(&s.palette.query.text, &s.catalog.project_bots);
            let current = selected(&s.palette, &projects);
            match ev.key {
                Key::Down | Key::Up => {
                    let keys = projects.iter().map(|project| project_key(project))
                        .chain(std::iter::once(ADD.to_owned())).collect::<Vec<_>>();
                    let next = current.as_ref().and_then(|key| keys.iter().position(|k| k == key))
                        .map_or(0, |at| if ev.key == Key::Up {
                            (at + keys.len() - 1) % keys.len()
                        } else {
                            (at + 1) % keys.len()
                        });
                    if keys[next] != ADD {
                        tx.scroll_into_view_in(SCROLL, keys[next].clone());
                    }
                    s.palette.selection = Some(keys[next].clone());
                    true
                }
                Key::Enter => {
                    if !tx.key_repeat() && let Some(key) = current {
                        activate(s, tx, &key);
                    }
                    true
                }
                _ => false,
            }
        });
    let mut list = col().key(SCROLL).w_full().min_h(0.).shrink().max_h(296.)
        .gap(1.).px(7.).scroll(ScrollSpec::default());
    if projects.is_empty() {
        let text = if !s.palette.query.text.trim().is_empty() {
            "No matching projects"
        } else if s.catalog_error.is_some() {
            "Project list is unavailable"
        } else if s.refresh.is_pending() {
            "Loading projects…"
        } else {
            "No projects yet"
        };
        list = list.child(label(text, NAV_ITEM, c.secondary).role("status").padding(13.));
    }
    for project in projects {
        let key = project_key(project);
        let active = current.as_deref() == Some(key.as_str());
        let title = &project.name;
        list = list.child(option(key.clone(), title, active, narrow, c)
            .child(mark(s, Some(project), 22., c))
            .child(label(title, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
            .child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted))
            .on_press_tx(move |s: &mut State, tx| activate(s, tx, &key)));
    }
    let add_row = option(ADD.into(), "Add project", current.as_deref() == Some(ADD), narrow, c)
        .child(el().size(22., 22.).center().child(icon(&work_area_view::ICON_PLUS, 14.).color(c.text)))
        .child(label("Add project", LABEL, c.text).grow(1.))
        .child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted))
        .on_press_tx(add);
    col().w_full().min_h(0.).shrink()
        .child(row().w_full().items_center().gap(10.).px(14.).py(6.)
            .child(glyph(&icons::SEARCH, 17., c.secondary)).child(query)
            .child(el().key("project-palette-close").role("button").label("Close project search")
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .size(if narrow { 42. } else { 30. }, if narrow { 42. } else { 30. })
                .center().radius(7.).hover_fill(c.hover).on_press_tx(close)
                .child(glyph(&icons::CLEAR, 12., c.secondary))))
        .child(col().key(RESULTS).role("listbox").label("Projects and actions")
            .min_h(0.).shrink()
            .child(el().w_full().h(1.).fill(c.edge))
            .child(list.mt(6.).mb(6.))
            .child(col().w_full().px(7.).py(6.).border_sides([1., 0., 0., 0.], c.edge).child(add_row)))
        .children((!narrow).then(|| row().w_full().items_center().gap(7.).px(15.).py(8.)
            .border_sides([1., 0., 0., 0.], c.edge)
            .child(keycap("↑ ↓", c)).child(label("Navigate", META, c.secondary))
            .child(keycap("↵", c)).child(label("Open", META, c.secondary))))
}

fn option(key: String, title: &str, active: bool, narrow: bool, c: &Colors) -> El {
    let selected_fill = if c.dark { c.active } else { c.accent.alpha(0.12) };
    row().key(key).role("option").label(title.to_owned()).focusable(true).press_on_return()
        .focus_selected(active).cursor(Cursor::Pointer)
        .w_full().h(if narrow { 46. } else { 39. }).px(9.).gap(10.)
        .items_center().radius(7.).hover_fill(c.hover).focus_fill(c.hover)
        .fill(if active { selected_fill } else { selected_fill.alpha(0.) })
}

pub(super) fn overlay(s: &State, c: &Colors, size: (f32, f32), safe: [f32; 4], narrow: bool) -> El {
    let [top, right, bottom, left] = safe;
    let adding = s.add_project.open;
    let body = if adding { add_project::pane(s, c, narrow) } else { search_view(s, c, narrow) };
    let dialog = floating_surface(
        col().key(DIALOG).role("dialog").label(if adding { "Add project" } else { "Find a project" })
            .w((size.0 - left - right - 24.).clamp(0., 500.))
            .max_h((size.1 - top - bottom - 24.).max(0.)).min_h(0.)
            .modal_tx(true, close)
            .on_key_preview(|s: &mut State, ev, tx| {
                if ev.is_command('k') && !ev.mods.shift && !ev.mods.alt {
                    if !tx.key_repeat() { close(s, tx); }
                    return true;
                }
                if s.add_project.open && ev.key == Key::Escape &&
                    !ev.mods.shift && !ev.mods.alt && !ev.mods.ctrl && !ev.mods.cmd
                {
                    search(s, tx);
                    return true;
                }
                false
            }).child(body),
        c, 14.);
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.)).fill(Color::BLACK.alpha(if c.dark { 0.45 } else { 0.23 }))
        .child(el().pin(Some(left + 12.), Some(top + 12.), Some(right + 12.), Some(bottom + 12.))
            .center().child(dialog))
}

#[cfg(test)]
#[path = "project_palette_tests.rs"]
mod tests;
