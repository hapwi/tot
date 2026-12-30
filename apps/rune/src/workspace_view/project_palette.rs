use super::*;
use crate::work_area::ProjectSubView;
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
    scrolled: std::rc::Rc<std::cell::Cell<bool>>,
}

fn project_key(project: &Channel) -> String {
    format!("project-palette/{}", project.id)
}

#[derive(Clone)]
enum Destination {
    Chat(Page),
    Tool(String, String, ProjectSubView),
    Settings,
    Review,
    SavedPlan,
    Tab(u64),
    AgentTerminals,
    ProjectChanges,
}

struct ResultRow {
    key: String,
    title: String,
    detail: String,
    project: Option<usize>,
    destination: Destination,
}

fn results(s: &State) -> Vec<ResultRow> {
    let input = s.palette.query.text.trim();
    let threads = input.starts_with('@');
    let tools = input.starts_with('>');
    let query = crate::search_text::fold(&input.trim_start_matches(['@', '>']).split_whitespace()
        .collect::<Vec<_>>().join(" "));
    let terms = query.split_whitespace().collect::<Vec<_>>();
    let mut rows = Vec::new();
    let mut title = String::new();
    let mut detail = String::new();
    let mut push = |row: ResultRow| {
        if terms.is_empty() {
            rows.push((1, row));
            return;
        }
        crate::search_text::fold_into(&row.title, &mut title);
        if matches!(row.destination, Destination::Chat(Page::Project(_))) {
            detail.clear();
        } else {
            crate::search_text::fold_into(&row.detail, &mut detail);
        }
        if terms.iter().all(|term| title.contains(*term) || detail.contains(*term)) {
            let rank = if title == query { 0 } else if title.starts_with(&query) { 1 } else { 2 };
            rows.push((rank, row));
        }
    };
    let projects = &s.catalog.project_bots;
    if !tools && !threads {
        for (i, p) in projects.iter().enumerate() {
            push(ResultRow { key: project_key(p), title: p.name.clone(), detail: "Project".into(),
                project: Some(i), destination: Destination::Chat(Page::Project(p.id.clone())) });
        }
    }
    if !threads && (tools || !input.is_empty()) {
        for (key, title, destination) in [
            ("main", "Main chat", Destination::Chat(Page::Main)),
            ("saved-plan", "Saved work plan", Destination::SavedPlan),
            ("review", "Review queue", Destination::Review),
            ("settings", "Settings", Destination::Settings),
        ] {
            push(ResultRow { key: format!("palette-{key}"), title: title.into(),
                detail: "Workspace".into(), project: None, destination });
        }
        if !s.embedded {
            for (key, title, destination) in [
                ("terminals", "Agent terminals", Destination::AgentTerminals),
                ("changes", "Project changes", Destination::ProjectChanges),
            ] {
                push(ResultRow { key: format!("palette-{key}"), title: title.into(),
                    detail: "Workspace".into(), project: None, destination });
            }
            for stop in crate::work_area::stops(&s.work_area_state, &s.browser) {
                use crate::work_area::{Stop, WorkTabKind};
                let (id, title, detail) = match stop {
                    Stop::Tab(i) => {
                        let tab = &s.work_area_state.tabs[i];
                        let detail = match &tab.kind {
                            WorkTabKind::File(p) => format!("{} · {}", p.project_title, p.selected_file.as_deref().unwrap_or_default()),
                            WorkTabKind::Project(p) => p.view.label().into(),
                            _ => "Work area".into(),
                        };
                        (tab.id, tab.title(), detail)
                    }
                    Stop::Page(_, i) => {
                        let page = &s.browser.pages().0[i];
                        (page.id, page.label(), "Browser".into())
                    }
                };
                push(ResultRow { key: format!("palette-tab/{id}"), title, detail: format!("Tab · {detail}"),
                    project: None, destination: Destination::Tab(id) });
            }
            for (i, p) in projects.iter().enumerate() {
                let Some(id) = &p.project_id else { continue };
                for view in [ProjectSubView::Files, ProjectSubView::Changes, ProjectSubView::PullRequests,
                    ProjectSubView::Changelog, ProjectSubView::Brief] {
                    push(ResultRow { key: format!("palette-tool/{view:?}/{}", p.id),
                        title: view.label().into(), detail: p.name.clone(), project: Some(i),
                        destination: Destination::Tool(id.clone(), p.name.clone(), view) });
                }
            }
        }
    }
    if !tools && !input.is_empty() {
        for settled in [false, true] {
            for (i, p) in projects.iter().enumerate() {
                let mut worker = |thread: &str, title: String, status: &str| {
                    push(ResultRow { key: format!("palette-worker/{}/{}", p.id, thread),
                        title, detail: format!("{} · {status}", p.name), project: Some(i),
                        destination: Destination::Chat(Page::Worker {
                            project: p.id.clone(), thread: thread.into(),
                        }) });
                };
                if settled {
                    for w in p.settled_workers() {
                        worker(&w.thread_id, w.task_title(), w.status_label());
                    }
                } else {
                    for w in &p.workers {
                        worker(&w.thread_id, w.task_title(), s.decisions.reconcile_run_activity(&w.thread_id, &w.run).unwrap_or_else(|| w.run.status_label()));
                    }
                }
            }
        }
    }
    rows.sort_by_key(|(rank, _)| *rank);
    rows.into_iter().map(|(_, row)| row).collect()
}

fn selected(palette: &Palette, rows: &[ResultRow]) -> Option<String> {
    if let Some(key) = palette.selection.as_deref()
        && (key == ADD || rows.iter().any(|row| row.key == key))
    {
        return Some(key.to_owned());
    }
    let query = palette.query.text.trim().to_lowercase();
    rows.first().map(|row| row.key.clone()).or_else(|| {
        "add project".contains(&query).then(|| ADD.to_owned())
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
        tx.focus_when_shown(key, tx.by_keys());
    }
    s.add_project.close();
    s.palette.open = false;
}

fn activate(s: &mut State, tx: &mut Tx, destination: Destination) {
    s.palette.open = false;
    match destination {
        Destination::Chat(page) => {
            s.open(page);
            if s.can_chat && !s.page.is_worker() { tx.focus_when_shown("message", false); }
        }
        Destination::Review => s.open_review(),
        Destination::SavedPlan => {
            s.open(Page::Main);
            s.show_flight_inspector = true;
            crate::in_flight::refresh_on_open(s);
            s.attention.show_saved_plan = true;
            s.attention.plan_expanded = true;
            tx.focus_when_shown("close-flight-inspector", tx.by_keys());
        }
        Destination::AgentTerminals => s.toggle_agent_terminals(),
        Destination::ProjectChanges => s.open_project_changes(),
        Destination::Tab(id) => {
            s.open_work_area();
            if let Some(index) = s.browser.pages().0.iter().position(|page| page.id == id) {
                s.browser.select(index);
                s.work_area_state.show_browser();
            } else if let Some(index) = s.work_area_state.tabs.iter().position(|tab| tab.id == id) {
                s.work_area_state.select_tab(index);
            }
            if let Some(key) = crate::work_area::active_strip_key(&s.work_area_state, &s.browser) {
                tx.scroll_into_view_in("work-area-strip", key);
            }
        }
        Destination::Settings => {
            if let Some(phone) = &s.phone_host {
                (phone.open)(crate::PhoneDestination::Settings);
            } else {
                s.open_surface(DesktopSurface::Settings);
                tx.focus_when_shown("settings-search", tx.by_keys());
            }
        }
        Destination::Tool(id, title, ProjectSubView::PullRequests) => {
            s.show_project_pulls(&id, &title, None);
            tx.focus_when_shown("pulls-search-input", tx.by_keys());
        }
        Destination::Tool(id, title, view) => {
            s.open_work_area();
            let wa = &mut s.work_area_state;
            wa.open_project(&id, &title);
            if let Some(tab) = wa.active_tab() {
                wa.set_project_view(tab.id, view);
            }
        }
    }
}

fn shortcut() -> &'static str {
    if cfg!(target_os = "macos") { "⌘K" } else { "Ctrl K" }
}

pub(super) fn trigger(c: &Colors, open_now: bool) -> El {
    row().key("project-search")
        .role("button").label("Search workspace").has_popup(HasPopup::Dialog)
        .expanded(open_now).help(format!("Search workspace ({})", shortcut()))
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .on_press_tx(|s: &mut State, tx| open(s, tx, Some("project-search")))
        .size(28., 28.).center().radius(7.).hover_fill(c.hover)
        .child(glyph(&icons::SEARCH, 14., c.secondary))
}

pub(super) fn keycap(text: &str, c: &Colors) -> El {
    el().px(5.).py(1.).radius(4.).fill(c.well)
        .border_gradient(1., c.edge, c.edge_soft).child(label(text, META, c.muted))
}

fn filter(prefix: &'static str, title: &'static str, query: &str, c: &Colors) -> El {
    let active = query.trim_start().starts_with(prefix);
    row().key(format!("palette-filter-{title}")).role("button").label(title)
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .gap(6.).items_center().px(6.).h(30.).radius(6.)
        .fill(if active { c.active } else { c.active.alpha(0.) })
        .hover_fill(c.hover).focus_fill(c.hover)
        .child(keycap(prefix, c)).child(label(title, META, if active { c.text } else { c.secondary }))
        .on_press_tx(move |s: &mut State, tx| {
            let query = s.palette.query.text.trim_start();
            let mode = if query.starts_with(prefix) { "" } else { prefix };
            s.palette.query = TextEdit::new(format!("{mode}{}", query.trim_start_matches(['@', '>'])));
            s.palette.selection = None;
            if s.palette.scrolled.get() { tx.scroll_to_instant(SCROLL, 0., 0.); }
            tx.focus_when_shown(SEARCH, false);
        })
}

fn search_view(s: &State, c: &Colors, narrow: bool) -> El {
    let rows = std::rc::Rc::new(results(s));
    let current = selected(&s.palette, &rows);
    let query = text_input(&s.palette.query, TextStyle::new(16., 400.).lh(22.))
        .key(SEARCH).role("combobox").label("Search workspace").color(c.text)
        .expanded(true).has_popup(HasPopup::Listbox).controls(RESULTS).active_descendant(current.clone().unwrap_or_default())
        .autofocus().grow(1.).min_w(0.).h(40.).py(9.)
        .placeholder("Search projects, threads and tools…", c.muted)
        .on_edit(|s: &mut State| &mut s.palette.query)
        .on_input_change(|s: &mut State, tx| {
            s.palette.selection = None;
            if s.palette.scrolled.get() { tx.scroll_to_instant(SCROLL, 0., 0.); }
        })
        .on_input_key({
            let rows = rows.clone();
            move |s: &mut State, ev, tx| {
            if ev.mods.alt || ev.mods.shift || ev.mods.ctrl || ev.mods.cmd {
                return false;
            }
            if !matches!(ev.key, Key::Down | Key::Up | Key::Enter) { return false; }
            let current = selected(&s.palette, &rows);
            match ev.key {
                Key::Down | Key::Up => {
                    let len = rows.len() + 1;
                    let next = current.as_deref().map_or(0, |key| {
                        let at = rows.iter().position(|r| r.key == key).unwrap_or(rows.len());
                        if ev.key == Key::Up { (at + len - 1) % len } else { (at + 1) % len }
                    });
                    let key = rows.get(next).map_or(ADD, |r| &r.key);
                    if key != ADD { tx.scroll_into_view_in(SCROLL, key.to_owned()); }
                    s.palette.selection = Some(key.to_owned());
                    true
                }
                Key::Enter => {
                    if !tx.key_repeat() && let Some(key) = current {
                        if key == ADD {
                            add(s, tx);
                        } else if let Some(row) = rows.iter().find(|row| row.key == key) {
                            activate(s, tx, row.destination.clone());
                        }
                    }
                    true
                }
                _ => false,
            }
        }});
    let scrolled = s.palette.scrolled.clone();
    let mut list = col().key(SCROLL).w_full().min_h(0.).shrink().grow(1.)
        .gap(1.).px(7.).scroll(ScrollSpec::default())
        .on_scroll_offset(move |pos| scrolled.set(pos.offset[1] > 0.));
    if rows.is_empty() {
        let text = if !s.palette.query.text.trim().is_empty() {
            "No matching results"
        } else if s.catalog_error.is_some() {
            "Project list is unavailable"
        } else if s.refresh.is_pending() {
            "Loading projects…"
        } else {
            "No projects yet"
        };
        list = list.child(label(text, NAV_ITEM, c.secondary).role("status").padding(13.));
    }
    if !rows.is_empty() {
        let keys = rows.clone();
        let selected = current.clone();
        let colors = *c;
        let items = col().key("workspace-results").w_full().gap(1.)
            .growth(rune::GrowthSpec::default())
            .virtual_rows(rows.len(), if narrow { 46. } else { 39. },
                move |_: &State, i| keys[i].key.clone().into(),
                move |s: &State, i| {
                    let result = &rows[i];
                    let c = &colors;
                    let active = selected.as_deref() == Some(&result.key);
                    let title = format!("{} · {}", result.title, result.detail);
                    let leading = result.project.and_then(|i| s.catalog.project_bots.get(i)).map_or_else(
                        || el().size(22., 22.).center().child(glyph(&icons::CHEVRON_RIGHT, 14., c.secondary)),
                        |p| mark(s, Some(p), 22., c));
                    let destination = result.destination.clone();
                    option(result.key.clone(), &title, active, narrow, c)
                        .help(title).child(leading)
                        .child(label(&result.title, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
                        .child(label(&result.detail, META, c.secondary).max_w(if narrow { 116. } else { 185. }).max_lines(1))
                        .on_press_tx(move |s: &mut State, tx| activate(s, tx, destination.clone()))
                });
        list = list.child(items);
    }
    let add_row = option(ADD.into(), "Add project", current.as_deref() == Some(ADD), narrow, c)
        .child(el().size(22., 22.).center().child(icon(&work_area_view::ICON_PLUS, 14.).color(c.text)))
        .child(label("Add project", LABEL, c.text).grow(1.))
        .child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted))
        .on_press_tx(add);
    col().key("palette-search-pane").w_full().min_h(0.).shrink().grow(1.)
        .child(row().w_full().items_center().gap(10.).px(14.).py(6.)
            .child(glyph(&icons::SEARCH, 17., c.secondary)).child(query)
            .child(el().key("project-palette-close").role("button").label("Close workspace search")
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .size(if narrow { 42. } else { 30. }, if narrow { 42. } else { 30. })
                .center().radius(7.).hover_fill(c.hover).on_press_tx(close)
                .child(glyph(&icons::CLEAR, 12., c.secondary))))
        .child(col().key(RESULTS).role("listbox").label("Projects and actions")
            .min_h(0.).shrink().grow(1.)
            .child(el().w_full().h(1.).fill(c.edge))
            .child(list.mt(6.).mb(6.))
            .child(col().w_full().px(7.).py(6.).border_sides([1., 0., 0., 0.], c.edge).child(add_row)))
        .child(row().w_full().items_center().gap(6.).px(9.).py(5.)
            .border_sides([1., 0., 0., 0.], c.edge)
            .child(filter("@", "Threads", &s.palette.query.text, c))
            .child(filter(">", "Tools", &s.palette.query.text, c))
            .child(el().grow(1.))
            .children((!narrow).then(|| row().items_center().gap(7.).pr(6.)
                .child(keycap("↑ ↓", c)).child(label("Navigate", META, c.secondary))
                .child(keycap("↵", c)).child(label("Open", META, c.secondary)))))
}

pub(super) fn option(key: String, title: &str, active: bool, narrow: bool, c: &Colors) -> El {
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
    let body = body.instant_changes()
        .transition(rune::Transition::offset(if adding { 10. } else { -10. }, 0.).combined(rune::Transition::opacity()))
        .transition_motion(rune::Curve::tween(0.16, rune::Easing::EASE_OUT), rune::Anim::INSTANT);
    let dialog = floating_surface(
        col().key(DIALOG).role("dialog").label(if adding { "Add project" } else { "Search workspace" })
            .w((size.0 - left - right - 24.).clamp(0., 500.))
            .h((size.1 - top - bottom - 24.).clamp(0., 452.)).min_h(0.).clip_rounded(14.)
            .modal_tx(true, close)
            .on_key_preview(|s: &mut State, ev, tx| {
                if ev.is_command('k') && !ev.mods.shift && !ev.mods.alt {
                    if !tx.key_repeat() { close(s, tx); }
                    return true;
                }
                if s.add_project.open && ev.key == Key::Escape &&
                    !ev.mods.shift && !ev.mods.alt && !ev.mods.ctrl && !ev.mods.cmd
                {
                    add_project::back(s, tx);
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
