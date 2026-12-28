//! Workspace settings pages: Projects, Personas, Routines, and Hapstack.

use super::DesktopSurfacesState;
use super::models::{HapstackKind, RoutineEntry};
use super::ui::{
    ROW_X, ROW_Y, SETTINGS_BODY as BODY, SETTINGS_HEADING, SETTINGS_LABEL as LABEL, SETTINGS_NOTE as META, SHEET_PAD, Sheet, TILE_GAP,
    banner, confirm_bar, danger_button, empty_list, external_url_button, field_row, icon_button, input_field, list_row, page_toolbar,
    preference_row, primary_button, secondary_button, segment, segment_track, settings_list, settings_section, state_pill,
    toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{El, TextEdit, col, el, row, text_input};

fn editor_heading(title: &str, note: &str, c: &ThemeColors) -> El {
    col().w_full().gap(2.)
        .child(txt(title, SETTINGS_HEADING, c.text).role("heading").level(3).w_full().wrap())
        .child(txt(note, META, c.secondary).w_full().wrap())
}

fn editor_field(title: &str, input: El, c: &ThemeColors) -> El {
    col().min_w(0.).gap(5.)
        .child(txt(title, LABEL, c.text).w_full().wrap())
        .child(input.w_full())
}

fn multiline_field<S: 'static>(
    key: impl Into<String>, value: &TextEdit, title: &str, placeholder: &str, lines: (usize, usize),
    disabled: bool, c: &ThemeColors, edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
) -> El {
    let field = super::ui::neutral_focus(text_input(value, BODY), c)
        .key(key.into()).w_full().wrap_anywhere().px(10.).py(8.)
        .color(c.text).label(title).placeholder(placeholder, c.muted)
        .disabled(disabled).on_edit(edit);
    super::ui::field_box(super::ui::text_box(field, BODY, lines.0, lines.1).w_full(), c, 8.)
}

fn editor_footer(note: &str, actions: El, c: &ThemeColors) -> El {
    row().w_full().pt(10.).gap(8.).items_center().flex_wrap()
        .border_sides([1., 0., 0., 0.], c.edge_soft)
        .child(txt(note, META, c.secondary).grow(1.).min_w(136.).wrap().role("status"))
        .child(actions)
}

fn editor_actions() -> El {
    row().gap(8.).items_center().justify_end().flex_wrap()
}

fn count_note(count: usize, one: &str, many: &str, note: &str) -> String {
    match count {
        0 => note.to_owned(),
        1 => format!("1 {one}. {note}"),
        n => format!("{n} {many}. {note}"),
    }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

pub fn settings_projects_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
) -> El {
    let can_manage = s.client.scopes().can_manage_limits;
    let busy = s.projects_load.is_pending() || s.mutation.is_pending();

    if !can_manage {
        body = body.child(super::ui::permission_note(
            "This connection can view projects. To make changes, connect with full control of this host.",
            c,
        ));
    }

    let projects = s.projects_data.as_ref().map(|snapshot| snapshot.projects.as_slice());
    if let Some(project) = s.project_detail.as_ref().and_then(|id| {
        projects?.iter().find(|project| &project.id == id)
    }) {
        return project_detail_body(s, project, write, c, body, marks, can_manage);
    }
    let can_group = projects.is_some_and(|entries| entries.iter().filter(|p| !p.id.starts_with("tot-group:")).nth(1).is_some());
    let summary = match projects.map_or(0, <[_]>::len) {
        0 => "Folders on this host".to_owned(),
        1 => "1 project on this host".to_owned(),
        count => format!("{count} projects on this host"),
    };
    body = body.child(page_toolbar(
        &summary,
        row().items_center().gap(6.).flex_wrap()
            .child(super::ui::refresh_button("projects-refresh", "Refresh projects", busy, c,
                move |root: &mut S| write(root).request_projects_load()))
            .children(projects.is_some_and(|entries| !entries.is_empty()).then(|| {
                secondary_button("projects-group".into(), "Group repositories…", false, !can_manage || busy || !can_group, c,
                    move |root: &mut S| write(root).group_members = Some(Default::default()))
                    .help(if can_group { "Give one worker access to related repositories." } else { "Register at least two repositories first." })
            }))
            .child(primary_button("projects-browse", "Add project…", !can_manage || busy, c,
                move |root: &mut S| write(root).browse_project_folder(String::new()))),
        c,
    ));

    if let Some(snapshot) = &s.projects_data {
        if let Some(err) = &snapshot.error {
            body = body.child(banner(err, true, c));
        }

        let list = if snapshot.projects.is_empty() {
            empty_list("No projects yet",
                "Add an existing repository folder. Tot will keep your source files where they are.", c)
        } else {
            let blocked = s.mutation.is_pending();
            settings_list(snapshot.projects.iter().map(|project| {
                let id = project.id.clone();
                super::ui::neutral_focus(row(), c)
                    .key(format!("project-row-{id}")).role("button").label(&project.title)
                    .focusable(true).press_on_return().disabled(blocked)
                    .cursor(if blocked { rune::Cursor::Default } else { rune::Cursor::Pointer })
                    .hover_fill(c.hover).press_fill(c.active)
                    .focus_ring(1.5, -2., c.secondary).w_full().px(ROW_X).py(9.).gap(TILE_GAP).items_center()
                    .child(crate::workspace_view::identity_mark(&project.title,
                        marks.get(&id).and_then(Option::as_ref), None, 28., c))
                    .child(col().grow(1.).min_w(0.)
                        .child(txt(&project.title, LABEL, c.text).truncate())
                        .child(if project.id.starts_with("tot-group:") {
                            txt("Repository group", META, c.secondary)
                        } else {
                            txt(&project.workspace_root, META, c.secondary).truncate().help(&project.workspace_root)
                        }))
                    .child(crate::icons::steady(&crate::icons::CHEVRON_RIGHT, 12., c.muted).a11y_hidden())
                    .on_press_tx(move |root: &mut S, tx| {
                        write(root).open_project_details(id.clone());
                        tx.scroll_to_instant("settings-scroll", 0., 0.);
                        tx.focus_when_shown("project-detail-back", tx.by_keys());
                    })
            }), c).clip_rounded(super::ui::SETTINGS_RADIUS)
        };
        body = body.child(list.key("settings-projects-list"));

        // T3 Code import source section
        let import_state = snapshot
            .import_source
            .as_ref()
            .and_then(|src| src.state.as_deref())
            .unwrap_or(if snapshot.import_source.as_ref().is_some_and(|s| s.connected) {
                "connected"
            } else {
                "never"
            });
        let can_import = import_state == "connected";
        let can_disconnect = matches!(import_state, "connected" | "expired" | "pending");

        let (import_label, bg, fg) = match import_state {
            "never" => ("Not connected", c.pill, c.text),
            "connected" => ("Connected", c.working_bg, c.working),
            "pending" => ("Approval pending", c.paused_bg, c.paused),
            "expired" => ("Connection expired", c.waiting_bg, c.waiting),
            other => (other, c.pill, c.text),
        };
        let mut import_card = col().w_full().gap(10.)
            .child(row().w_full().flex_wrap().gap(8.).items_center()
                .child(input_field(
                    "projects-import-endpoint", &s.project_import_endpoint, "T3 Code endpoint",
                    "http://127.0.0.1:3773/mcp", c,
                    move |root: &mut S| &mut write(root).project_import_endpoint,
                ).disabled(!can_manage || busy).min_w(170.))
                .child(row().gap(8.).items_center()
                    .children(can_disconnect.then(|| secondary_button(
                        "projects-import-disconnect".into(), "Disconnect", false, !can_manage || busy, c,
                        move |root: &mut S| write(root).disconnect_project_import(),
                    )))
                    .child(secondary_button(
                        "projects-import-connect".into(), if can_import { "Reconnect" } else { "Connect" }, false,
                        !can_manage || busy || s.project_import_endpoint.text.trim().is_empty(), c,
                        move |root: &mut S| write(root).connect_project_import(),
                    ))
                    .children(can_import.then(|| primary_button(
                        "projects-import-run", "Import folders", !can_manage || busy, c,
                        move |root: &mut S| write(root).run_project_import(),
                    )))));

        if !can_import {
            let note = match import_state {
                "pending" => "Approve the connection in your browser, then refresh Projects.",
                "expired" => "Reconnect before importing more folders.",
                _ => "Connect the T3 Code endpoint before importing folders.",
            };
            import_card = import_card.child(txt(note, META, c.secondary).w_full().wrap().role("status"));
        }
        if let Some(url) = &s.project_import_auth_url {
            import_card = import_card.child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .flex_wrap()
                    .child(txt("Approve access to T3 Code in your browser.", META, c.secondary).grow(1.).min_w(146.).wrap())
                    .child(external_url_button(
                        "projects-import-auth-open".into(),
                        "Open approval URL",
                        url,
                        c,
                        move |root: &mut S, res| write(root).record_settings_url_open(res),
                    )),
            );
        }

        body = body.child(settings_section("Import from T3 Code",
            Some("Adds its repository folders here. Existing threads stay in T3 Code."),
            Some(state_pill(import_label, bg, fg)), settings_list([list_row(import_card)], c), c));
    } else if busy {
        body = body.child(empty_list("Loading projects…", "Reading repository folders from this host.", c));
    } else {
        body = body.child(empty_list("Projects aren’t available",
            "Refresh to try loading repository folders from this host again.", c));
    }

    body
}

/// Adding a project, grouping repositories, or the worktrees a storage review found.
pub(super) fn projects_sheet<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
) -> Option<Sheet> {
    let can_manage = s.client.scopes().can_manage_limits;
    let busy = s.projects_load.is_pending() || s.mutation.is_pending();
    if let Some(id) = &s.project_detail {
        return storage_sheet(s, id, write, c);
    }
    if let Some(dir) = &s.project_folders {
        let blocked = busy || !can_manage;
        let path_edited = s.project_add_root.text != dir.path;
        let mut picker = col().key("projects-add-editor").w_full().padding(SHEET_PAD).gap(12.)
            .child(editor_heading("Add a project",
                &format!("Choose an existing repository folder on {}.", dir.machine), c))
            .child(editor_field("Folder path", row().w_full().items_center().gap(8.)
                .child(input_field("projects-add-root", &s.project_add_root, "Folder location", "Enter a folder path", c,
                    move |root: &mut S| &mut write(root).project_add_root).disabled(blocked))
                .child(secondary_button("project-folder-go".into(), "Open folder", false,
                    blocked || s.project_add_root.text.trim().is_empty(), c, move |root: &mut S| {
                        let state = write(root);
                        state.browse_project_folder(state.project_add_root.text.clone());
                    })), c))
            .child(input_field("projects-folder-search", &s.project_folder_filter, "Filter folders", "Find a folder here…", c,
                move |root: &mut S| &mut write(root).project_folder_filter).disabled(blocked));
        let filter = s.project_folder_filter.text.trim().to_lowercase();
        let mut folders = col().w_full().padding(4.).gap(3.).max_h(192.).scroll(rune::ScrollSpec { stick_bottom: false });
        if let Some(parent) = dir.parent.clone() {
            folders = folders.child(secondary_button("project-folder-up".into(), "↑ Parent folder", false, blocked, c,
                move |root: &mut S| write(root).browse_project_folder(parent.clone())));
        }
        let mut count = 0;
        for folder in dir.folders.iter().filter(|f| f.name.to_lowercase().contains(&filter)) {
            count += 1;
            let path = folder.path.clone();
            folders = folders.child(super::ui::neutral_focus(row(), c).w_full().min_h(34.).items_center().px(8.).gap(8.)
                .key(format!("project-folder/{path}")).role("button").label(&folder.name).focusable(true).press_on_return()
                .radius(6.).continuous_corners().hover_fill(c.well_hover).cursor(rune::Cursor::Pointer).disabled(blocked)
                .child(crate::icons::steady(&crate::hugeicons::FOLDER, 14., c.secondary).a11y_hidden())
                .child(txt(&folder.name, BODY, c.text).grow(1.).min_w(0.).truncate())
                .children(folder.repository.then(|| state_pill("Git", c.pill, c.secondary)))
                .child(crate::icons::steady(&crate::icons::CHEVRON_RIGHT, 11., c.secondary).a11y_hidden())
                .on_press(move |root: &mut S| write(root).browse_project_folder(path.clone())));
        }
        if count == 0 {
            folders = folders.child(txt(if filter.is_empty() { "No subfolders here." } else { "No folders match this filter." },
                META, c.secondary).px(8.).py(8.).w_full().wrap().role("status"));
        }
        picker = picker.child(well_box(folders, c, 8.))
            .child(editor_field("Project name (optional)", input_field("projects-add-title", &s.project_add_title,
                "Project name", "Use the folder name", c, move |root: &mut S| &mut write(root).project_add_title).disabled(blocked), c))
            .child(editor_footer(if busy { "Waiting for the host…" } else if path_edited { "Open the new path before adding it." }
                else { "Your source files stay where they are." }, editor_actions()
                .child(secondary_button("projects-folder-cancel".into(), "Cancel", false, busy, c, move |root: &mut S| write(root).project_folders = None))
                .child(primary_button("projects-add-submit", "Add this folder", blocked || path_edited, c,
                    move |root: &mut S| write(root).submit_add_project())), c));
        return Some(Sheet::new(picker, "projects-add-root", "projects-browse"));
    }
    if let Some(selected) = &s.group_members && let Some(snapshot) = &s.projects_data {
        let mut picker = col().w_full().padding(SHEET_PAD).gap(12.)
            .child(editor_heading("Group repositories",
                "Let one worker coordinate changes across related repositories.", c))
            .child(editor_field("Group name", input_field("group-name", &s.group_name, "Group name", "e.g. Storefront and API", c,
                move |root: &mut S| &mut write(root).group_name).disabled(!can_manage || busy), c));
        let mut choices = col().w_full().max_h(220.).scroll(rune::ScrollSpec { stick_bottom: false });
        for project in snapshot.projects.iter().filter(|p| !p.id.starts_with("tot-group:")) {
            let id = project.id.clone();
            let checked = selected.contains(&id);
            choices = choices.child(row().w_full().px(8.).py(4.).gap(8.).items_center()
                .child(crate::workspace_view::identity_mark(&project.title, marks.get(&id).and_then(Option::as_ref), None, 22., c))
                .child(txt(&project.title, BODY, c.text).grow(1.).min_w(0.).truncate())
                .child(toggle_pill(format!("group-repo-{id}"), &project.title, checked, !can_manage || busy, c,
                    move |root: &mut S| if let Some(set) = &mut write(root).group_members
                        && !set.remove(&id) { set.insert(id.clone()); })));
        }
        let selection = format!("{} selected · choose 2 to 32 repositories", selected.len());
        picker = picker.child(well_box(choices, c, 8.)).child(editor_footer(&selection, editor_actions()
            .child(secondary_button("group-cancel".into(), "Cancel", false, busy, c,
                move |root: &mut S| write(root).group_members = None))
            .child(primary_button("create-group", "Create group",
                !can_manage || busy || s.group_name.text.trim().is_empty() || !(2..=32).contains(&selected.len()), c,
                move |root: &mut S| write(root).submit_group())), c));
        return Some(Sheet::new(picker, "group-name", "projects-group"));
    }
    None
}

fn storage_sheet<S: 'static>(
    s: &DesktopSurfacesState, project_id: &str, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors,
) -> Option<Sheet> {
    let report = s.storage_report.as_ref().filter(|report| report.project_id == project_id)?;
    let busy = s.mutation.is_pending();
    let mut review = col().w_full().gap(10.);
    if report.entries.is_empty() {
        review = review.child(txt("This project has no managed worktrees.", META, c.secondary));
    }
    let eligible: Vec<_> = report.entries.iter().filter(|e| e.eligible).filter_map(|e| e.path.clone()).collect();
    for (i, entry) in report.entries.iter().enumerate() {
        let mut line = row().w_full().gap(8.).items_center().child(col().grow(1.).min_w(0.)
            .child(txt(entry.thread_title.as_deref().unwrap_or("Worktree"), LABEL, c.text).wrap_anywhere())
            .child(txt(entry.path.as_deref().unwrap_or(""), META, c.secondary).wrap_anywhere())
            .child(txt(&entry.reason, META, c.muted).wrap_anywhere()));
        if entry.eligible && let Some(path) = entry.path.clone() {
            line = line.child(toggle_pill(format!("storage-select-{i}"), "Select worktree",
                s.storage_selection.contains(&path), busy, c, move |root: &mut S| {
                    let selected = &mut write(root).storage_selection;
                    if !selected.remove(&path) { selected.insert(path.clone()); }
                }));
        }
        review = review.child(line);
    }
    let mut actions = editor_actions();
    if !eligible.is_empty() {
        let all = eligible.iter().all(|p| s.storage_selection.contains(p));
        let pid = project_id.to_owned();
        actions = actions
            .child(secondary_button("storage-select-all".into(), if all { "Clear selection" } else { "Select all eligible" }, false, busy, c,
                move |root: &mut S| { let sel = &mut write(root).storage_selection; sel.clear(); if !all { sel.extend(eligible.iter().cloned()); } }))
            .child(danger_button("storage-remove-selected", &format!("Remove selected ({})", s.storage_selection.len()),
                busy || s.storage_selection.is_empty(), c, move |root: &mut S| write(root).review_project_storage(pid.clone(), false)));
    }
    let done = secondary_button("storage-done".into(), "Done", false, busy, c, move |root: &mut S| {
        let s = write(root);
        s.storage_report = None;
        s.storage_selection.clear();
    }).press_on_return();
    Some(Sheet::new(
        col().key("storage-review").w_full().padding(SHEET_PAD).gap(12.)
            .child(editor_heading("Managed worktrees", "Only worktrees Tot created and no longer needs can be removed.", c))
            .child(review)
            .child(editor_footer("", actions.child(done), c)),
        "storage-done", format!("project-clean-{project_id}"),
    ))
}

// ---------------------------------------------------------------------------
fn project_detail_body<S: 'static>(
    s: &DesktopSurfacesState,
    project: &super::models::ProjectEntry,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    marks: &std::collections::HashMap<String, Option<rune::Image>>,
    can_manage: bool,
) -> El {
    let busy = s.mutation.is_pending();
    let row_key = format!("project-row-{}", project.id);
    let back = super::ui::neutral_focus(row(), c)
        .key("project-detail-back").role("button").label("All projects")
        .focusable(true).press_on_return().disabled(busy)
        .self_start().items_center().gap(4.).min_h(28.).px(6.).radius(6.)
        .hover_fill(c.well_hover)
        .cursor(if busy { rune::Cursor::Default } else { rune::Cursor::Pointer })
        .child(crate::icons::steady(&crate::icons::CHEVRON_LEFT, 13., c.secondary).a11y_hidden())
        .child(txt("All projects", META, c.secondary))
        .on_press_tx(move |root: &mut S, tx| {
            write(root).close_project_details();
            tx.scroll_into_view_in("settings-scroll", &row_key);
            tx.focus_when_shown(row_key.clone(), tx.by_keys());
        });
    let profile = s.project_profile.as_ref().filter(|p| p.project_id == project.id);
    let title = profile.map_or(project.title.as_str(), |p| p.title.as_str());
    let subtitle = if project.id.starts_with("tot-group:") { "Repository group" } else { &project.workspace_root };
    body = body.child(col().key("project-detail-header").w_full().gap(6.)
        .child(row().w_full().ml(-6.).child(back))
        .child(row().w_full().gap(12.).items_center()
            .child(crate::workspace_view::identity_mark(title,
                marks.get(&project.id).and_then(Option::as_ref), None, 32., c))
            .child(col().grow(1.).min_w(0.)
                .child(txt(title, SETTINGS_HEADING, c.text).role("heading").level(2).w_full().wrap())
                .child(txt(subtitle, META, c.secondary).w_full().truncate().help(subtitle)))));
    if can_manage {
        if let Some(profile) = profile {
            body = body.child(profile_editor(s, profile, write, c, busy || !can_manage));
        } else if busy {
            body = body.child(empty_list("Loading project preferences…", "Reading them from this host.", c).key("project-preferences-loading"));
        } else {
            let id = project.id.clone();
            body = body.child(settings_list([list_row(preference_row("Project preferences aren’t loaded", "",
                secondary_button("project-profile-retry".into(), "Load preferences", false, false, c,
                    move |root: &mut S| write(root).project_preferences(id.clone(), None)), false, c))], c));
        }
    }

    let storage = project.id.clone();
    let review_storage = secondary_button(format!("project-clean-{storage}"), "Review storage…", false, !can_manage || busy, c,
        move |root: &mut S| write(root).review_project_storage(storage.clone(), true));
    let storage = preference_row("Managed worktrees", "Worktrees Tot created for this project.", review_storage, false, c);
    body = body.child(settings_section("Storage", None, None, settings_list([list_row(storage)], c), c));

    let remove = project.id.clone();
    let checking_removal = s.project_pending_inspection.as_deref() == Some(remove.as_str());
    let remove_button = secondary_button(format!("project-inspect-{remove}"),
        if checking_removal { "Checking…" } else { "Remove project…" }, false, !can_manage || busy, c,
        move |root: &mut S| write(root).inspect_project_for_delete(remove.clone()));
    body.child(settings_section("Remove from Tot", None, None, settings_list([list_row(preference_row(
        "Remove this project", "Its threads go too. Your files stay on disk.",
        remove_button, false, c))], c), c))
}

/// A field whose note gives way to the host's value when both changed. Paths keep both ends.
fn identity_row(title: &str, note: &str, on_host: Option<&str>, field: El, c: &ThemeColors) -> El {
    let line = match on_host {
        Some(value) => txt(&format!("On the host: {value}"), META, c.text).help(value),
        None => txt(note, META, c.secondary),
    };
    col().w_full().gap(4.).child(field_row(title, "", field, c)).child(line.w_full().truncate_middle())
}

fn profile_editor<S: 'static>(s: &DesktopSurfacesState, p: &super::models::ProjectProfile,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, busy: bool) -> El {
    let id = p.project_id.clone();
    let changed = s.profile_title.text != p.title || s.profile_icon.text != p.icon;
    let missing_name = s.profile_title.text.trim().is_empty();
    let (title_conflict, icon_conflict) = s.project_identity_conflicts();
    let review_needed = title_conflict || icon_conflict;
    let host_icon = if p.icon.is_empty() { "Automatic" } else { &p.icon };
    let name = identity_row("Project name", "Shown wherever Tot lists this project.", title_conflict.then_some(p.title.as_str()),
        input_field("project-profile-title", &s.profile_title, "Project name",
            "Display name", c, move |root| &mut write(root).profile_title).py(7.).min_h(32.).disabled(busy), c);
    let icon = identity_row("Repository icon", "Optional path in the repository.", icon_conflict.then_some(host_icon),
        input_field("project-profile-icon", &s.profile_icon,
            "Repository icon", "Automatic", c, move |root| &mut write(root).profile_icon).py(7.).min_h(32.).disabled(busy), c);
    // Both answers hand the keyboard back to the field they were about.
    let field = if icon_conflict && !title_conflict { "project-profile-icon" } else { "project-profile-title" };
    let resolve = |keep: bool| {
        let (project, revision) = (id.clone(), p.revision.clone());
        move |root: &mut S, tx: &mut rune::Tx| {
            write(root).resolve_project_identity(&project, &revision, keep);
            tx.focus(field, tx.by_keys());
        }
    };
    let reset = secondary_button("project-profile-reset".into(), if review_needed { "Use host’s" } else { "Reset" },
        false, busy || !changed, c, |_: &mut S| {}).min_w(88.);
    let reset = if review_needed { reset.label("Use the host’s changes") } else { reset };
    let reset = if busy || !changed { reset } else { reset.press_on_return().on_press_tx(resolve(false)) };
    let keep = review_needed.then(|| {
        let keep = secondary_button("project-profile-keep-draft".into(), "Keep mine", false, busy, c, |_: &mut S| {}).label("Keep my edits");
        if busy { keep } else { keep.press_on_return().on_press_tx(resolve(true)) }
    });
    let save = primary_button("project-profile-save", "Save", busy || missing_name || !changed || review_needed, c, {
        let id = id.clone();
        move |root| {
            let s = write(root);
            s.project_preferences(id.clone(), Some(serde_json::json!({"kind":"identity","title":s.profile_title.text,"icon":s.profile_icon.text})));
        }
    }).label("Save identity");
    let status = if review_needed { "Changed on the host." } else if missing_name { "Enter a project name." }
        else if changed { "Unsaved changes" } else { "Applies to this project." };
    let mut note = txt(status, META, c.secondary).grow(1.).min_w(140.).truncate().role("status");
    if review_needed {
        let host: Vec<_> = title_conflict.then(|| format!("Name on host: {}.", p.title)).into_iter()
            .chain(icon_conflict.then(|| format!("Icon on host: {host_icon}."))).collect();
        note = note.key("project-identity-conflict").color(c.text)
            .label(format!("The host changed a field you’re editing. {} Keep your edits or use the host’s.", host.join(" ")));
    }
    // Room for all three answers from the start, so a conflict adds no line.
    let review = row().w_full().gap(8.).items_center().justify_end().flex_wrap().child(note)
        .child(row().min_w(256.).gap(8.).items_center().justify_end().children(keep).child(reset).child(save));
    let mut checkout = segment_track("project-checkout", c).label("Default checkout");
    for (key, name) in [("inherit","Inherit"), ("local","Checkout"), ("worktree","Worktree")] {
        let id = p.project_id.clone();
        checkout = checkout.child(segment(format!("project-checkout-{key}"), name, p.checkout == key, busy, c,
            move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"checkout","value":key})))));
    }
    let mut pull = segment_track("project-pull", c).label("Automatically pull the default branch");
    for (value, name) in [(None,"Inherit"), (Some(true),"On"), (Some(false),"Off")] {
        let id = p.project_id.clone();
        pull = pull.child(segment(format!("project-pull-{name}"), name, p.pull == value, busy, c,
            move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"pull","value":value})))));
    }
    let mut actions = Vec::new();
    for action in &p.actions {
        let id = p.project_id.clone();
        let aid = action.id.clone();
        actions.push(list_row(row().w_full().items_center().gap(8.)
            .child(col().grow(1.).min_w(0.).child(txt(&action.name,LABEL,c.text).wrap_anywhere())
                .child(txt(&action.command,META.mono(),c.secondary).wrap_anywhere()))
            .child(secondary_button(format!("remove-action-{aid}"), "Remove", false, busy, c,
                move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"removeAction","id":aid}))))
                .label(format!("Remove action {}", action.name)))));
    }
    let add = p.project_id.clone();
    let inherit = p.project_id.clone();
    actions.push(list_row(row().w_full().flex_wrap().gap(8.).items_center()
        .child(row().w(150.).grow(1.).min_w(110.).child(input_field("project-action-name", &s.action_name, "Action name",
            "Action name", c, move |root| &mut write(root).action_name).py(7.).min_h(32.).disabled(busy)))
        .child(row().w(190.).grow(2.).min_w(178.).child(input_field("project-action-command", &s.action_command, "Action command",
            "Command, such as npm test", c, move |root| &mut write(root).action_command).py(7.).min_h(32.).disabled(busy)))
        .child(secondary_button("project-action-add".into(),"Add action",false,busy || s.action_name.text.trim().is_empty() || s.action_command.text.trim().is_empty(),c,
            move |root| { let s = write(root); s.project_preferences(add.clone(), Some(serde_json::json!({"kind":"addAction","name":s.action_name.text,"command":s.action_command.text}))); }))));
    let inherit = secondary_button("project-actions-inherit".into(),"Use host actions",false,busy,c,
        move |root| write(root).project_preferences(inherit.clone(),Some(serde_json::json!({"kind":"inheritActions"}))));
    col().key("project-preferences-editor").w_full().gap(super::ui::SECTION_GAP)
        .child(settings_section("Identity", None, None, settings_list([list_row(name), list_row(icon), list_row(review)], c), c))
        .child(settings_section("Worker defaults", None, None, settings_list([
            list_row(row().w_full().flex_wrap().items_center().gap(8.)
                .child(txt("Default checkout", LABEL, c.text).grow(1.).min_w(150.).wrap()).child(checkout)),
            list_row(row().w_full().flex_wrap().items_center().gap(8.)
                .child(txt("Auto-pull default branch", LABEL, c.text).grow(1.).min_w(150.).wrap()).child(pull)),
        ], c), c))
        .child(settings_section("Project actions", None, Some(inherit), settings_list(actions, c), c))
}

pub(super) fn remove_dialog<S: 'static>(s: &DesktopSurfacesState, insp: &super::models::ProjectInspection,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors) -> El {
    let id = insp.project_id.clone();
    let busy = s.mutation.is_pending();
    let blocked = busy || !s.scopes().can_manage_limits || insp.active_work > 0;
    let active = if insp.threads == 1 { "thread" } else { "threads" };
    let archived = if insp.archived_threads == 1 { "archived thread" } else { "archived threads" };
    let impact = if insp.threads == 0 && insp.archived_threads == 0 {
        "This removes the registration. Your files stay on disk.".to_owned()
    } else {
        format!("This removes the registration, {} {active}, and {} {archived}. Your files stay on disk.",
            insp.threads, insp.archived_threads)
    };
    let title = insp.title.clone();
    let copy_label = if s.project_name_copied { "Copied" } else { "Copy name" };
    let copy = super::ui::inset_control(row().key(format!("project-delete-copy-{id}"))
        .radius(6.).h(28.).px(8.).gap(5.).items_center(), false, busy, c)
        .role("button").label("Copy project name").help("Copy the exact project name")
        .focusable(true).press_on_return().disabled(busy)
        .cursor(if busy { rune::Cursor::Default } else { rune::Cursor::Pointer })
        .child(crate::icons::steady(&crate::hugeicons::COPY, 13., c.secondary).a11y_hidden())
        .child(txt(copy_label, META, c.text))
        .on_press_tx(move |root: &mut S, tx| {
            tx.copy(title.clone());
            write(root).project_name_copied = true;
        });
    let confirm_key = format!("project-delete-input-{id}");
    let cancel_key = format!("project-delete-cancel-{id}");
    let mut dialog = col().key(format!("project-delete-panel-{id}")).role("dialog")
        .label("Remove project").w_full().max_w(428.).min_w(0.).padding(18.).gap(10.)
        .focus_return(format!("project-inspect-{id}"))
        .modal_tx(false, move |root: &mut S, _| {
            if !write(root).mutation.is_pending() { write(root).cancel_project_delete(); }
        })
        .child(txt("Remove project?", SETTINGS_HEADING, c.text).role("heading").level(3))
        .child(txt(&impact, BODY, c.secondary).w_full().wrap())
        .child(row().w_full().flex_wrap().gap(6.).items_center()
            .child(txt(&insp.title, LABEL, c.text).key("project-delete-name-preview").grow(1.).min_w(0.)
                .wrap_anywhere().max_lines(2).help(&insp.title))
            .child(copy))
        .children((!insp.workspace_root.is_empty()).then(|| {
            txt(&insp.workspace_root, META.mono(), c.muted).key("project-delete-path-preview")
                .w_full().truncate().help(&insp.workspace_root)
        }));
    if insp.active_work > 0 {
        dialog = dialog.child(banner("Stop the active work before removing this project.", false, c));
    }
    let input = input_field(confirm_key.clone(), &s.project_delete_confirm, "Confirm project name",
        "Type the project name", c, move |root: &mut S| &mut write(root).project_delete_confirm)
        .disabled(blocked);
    dialog = dialog.child(editor_field("Enter the project name to confirm", input, c))
        .child(editor_actions().w_full().pt(8.).border_sides([1., 0., 0., 0.], c.edge_soft)
            .child(secondary_button(cancel_key.clone(), "Cancel", false, busy, c,
                move |root: &mut S| write(root).cancel_project_delete()))
            .child(danger_button(format!("project-delete-confirm-{id}"), "Remove project",
                blocked || s.project_delete_confirm.text != insp.title,
                c, move |root: &mut S| write(root).confirm_delete_project(id.clone()))))
        .on_mount(move |_: &mut S, tx| {
            tx.focus_when_shown(if blocked { cancel_key.clone() } else { confirm_key.clone() }, true);
        });
    super::ui::card_box(dialog, c, 12.)
}

// Personas
// ---------------------------------------------------------------------------

pub fn settings_personas_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    _narrow: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.personas_load.is_pending() || s.mutation.is_pending();

    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view personas. To create, edit, or delete them, use a connection with settings access.",
            c,
        ));
    }

    let custom: Vec<_> = s
        .personas_data
        .iter()
        .flat_map(|snapshot| snapshot.personas.iter())
        .filter(|p| !p.project_bot.unwrap_or(false))
        .collect();
    let count = custom.len();

    let actions = row().gap(8.).items_center()
        .child(super::ui::refresh_button("personas-refresh", "Refresh personas", busy, c,
            move |root: &mut S| write(root).request_personas_load()))
        .child(primary_button("persona-new", "New persona", !can_write || busy, c,
            move |root: &mut S| {
                let state = write(root);
                state.reset_persona_form();
                state.persona_form_open = true;
            }));
    body = body.child(page_toolbar(&count_note(count, "persona", "personas",
        "Call them by name in chat."), actions, c));

    if s.personas_data.is_some() {
        if !custom.is_empty() {
            let list = custom.into_iter().map(|persona| persona_card(s, write, persona, c, busy, can_write));
            body = body.child(settings_list(list, c).key("personas-list"));
        } else {
            body = body.child(empty_list("No personas yet",
                "Create a persona for repeat work like inbox triage or preparing a project brief.", c));
        }
    } else if busy {
        body = body.child(empty_list("Loading personas…", "Reading them from this host.", c));
    } else {
        body = body.child(empty_list("Personas aren’t available",
            "Refresh to check for personas on this host.", c));
    }

    body
}

/// The persona being written, or the one about to be deleted.
pub(super) fn personas_sheet<S: 'static>(
    s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, narrow: bool,
) -> Option<Sheet> {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.personas_load.is_pending() || s.mutation.is_pending();
    let back = s.persona_edit_previous_id.as_ref().map_or("persona-new".into(), |id| format!("persona-edit-{id}"));
    if s.persona_form_open || s.persona_edit_previous_id.is_some() {
        return Some(Sheet::new(persona_form(s, write, c, narrow, busy, can_write), "persona-name-input", back));
    }
    let id = s.persona_confirm_delete_id.as_ref()?;
    let persona = s.personas_data.as_ref()?.personas.iter().find(|persona| &persona.id == id)?;
    let key = format!("persona-delete-confirm-{id}");
    let go = id.clone();
    Some(Sheet::confirm(&key, confirm_bar(
        &key,
        super::ui::ConfirmText {
            prompt: &format!("Delete persona \"{}\"? This cannot be undone.", persona.name),
            confirm_label: "Delete",
            cancel_label: "Cancel",
        },
        true, busy, c,
        move |root: &mut S| write(root).persona_confirm_delete_id = None,
        move |root: &mut S| write(root).confirm_delete_persona(go.clone()),
    ), format!("persona-delete-{id}")))
}

fn persona_form<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    busy: bool,
    can_write: bool,
) -> El {
    let editing = s.persona_edit_previous_id.is_some();
    let blocked = busy || !can_write;
    let slug = s.persona_id.text.trim();
    let valid_slug = !slug.is_empty() && slug.len() <= 40 && slug.as_bytes()[0].is_ascii_alphanumeric()
        && slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    let complete = !s.persona_name.text.trim().is_empty() && valid_slug;
    let slug_note = if slug.is_empty() { "Letters, numbers or dashes, no slash.".to_owned() }
        else if valid_slug { format!("Type /{} in chat to use it.", slug.to_ascii_lowercase()) }
        else { "Up to 40 letters, numbers or dashes.".to_owned() };
    let name = editor_field("Display name", input_field(
        "persona-name-input", &s.persona_name, "Persona name", "Inbox triage", c,
        move |root: &mut S| &mut write(root).persona_name,
    ).disabled(blocked), c);
    let command = editor_field("Slash command", input_field(
        "persona-id-input", &s.persona_id, "Slash command", "inbox-triage", c,
        move |root: &mut S| &mut write(root).persona_id,
    ).disabled(blocked), c).child(txt(&slug_note, META, if !slug.is_empty() && !valid_slug { c.error } else { c.secondary })
        .w_full().truncate().help(slug_note.clone()).role("status"));
    let fields = if narrow {
        col().w_full().gap(10.).child(name).child(command)
    } else {
        row().w_full().flex_wrap().items_start().gap(12.)
            .child(name.min_w(168.).grow(1.)).child(command.min_w(168.).grow(1.))
    };
    let saving = busy && s.settings_notice.as_deref() == Some("Saving persona…");
    col().key("persona-editor").w_full().padding(SHEET_PAD).gap(12.)
            .child(editor_heading(if editing { "Edit persona" } else { "New persona" },
                "How it’s called in chat, and what it does.", c).key("persona-editor-title"))
            .child(fields)
            .child(editor_field("Description (optional)", input_field("persona-desc-input", &s.persona_description,
                "Short description", "What should people use this persona for?", c,
                move |root: &mut S| &mut write(root).persona_description).disabled(blocked), c))
            .child(editor_field("Instructions", multiline_field(
                "persona-instructions-input", &s.persona_instructions, "Persona instructions",
                "Describe its role, goals, and how it should respond…", (6, 9), blocked, c,
                move |root: &mut S| &mut write(root).persona_instructions), c))
            .child(editor_footer(if saving { "Saving to the host…" } else if complete { "Changes apply when you save." }
                else { "A display name and valid slash command are required." }, editor_actions()
                .child(secondary_button("persona-form-reset".into(), "Cancel", false, busy, c,
                    move |root: &mut S| write(root).reset_persona_form()))
                .child(primary_button("persona-form-save",
                    if saving { "Saving…" } else if editing { "Save changes" } else { "Create persona" },
                    blocked || !complete, c, move |root: &mut S| write(root).submit_persona_form())), c))
}

fn persona_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    persona: &super::models::PersonaEntry,
    c: &ThemeColors,
    busy: bool,
    can_write: bool,
) -> El {
    let confirming = s.persona_confirm_delete_id.as_deref() == Some(persona.id.as_str());
    let p_edit = persona.clone();
    let pid_del = persona.id.clone();
    let initial = persona.name.chars().find(|ch| ch.is_alphanumeric()).map_or("?".into(), |ch| ch.to_uppercase().collect::<String>());
    let mark = super::ui::row_tile(txt(&initial, LABEL, c.secondary), c);
    let title = row().gap(8.).items_center().min_w(0.)
        .child(txt(&persona.name, LABEL, c.text).max_lines(1).shrink().min_w(0.))
        .child(txt(&format!("/{}", persona.id), META.mono(), c.secondary).max_lines(1));
    let mut details = col().grow(1.).shrink().min_w(0.).gap(1.).child(title);
    if !persona.description.trim().is_empty() {
        details = details.child(txt(&persona.description, META, c.secondary).w_full().wrap().max_lines(2));
    }
    let actions = row().gap(6.).items_center()
        .child(secondary_button(
            format!("persona-edit-{}", persona.id), "Edit", false, !can_write || busy, c,
            move |root: &mut S| write(root).load_persona_for_edit(p_edit.clone()),
        ))
        .child(icon_button(
            format!("persona-delete-{}", persona.id), &crate::hugeicons::DELETE,
            &format!("Delete {}", persona.name), super::ui::IconState { on: confirming, danger: true, disabled: !can_write || busy }, c,
            move |root: &mut S| write(root).persona_confirm_delete_id = Some(pid_del.clone()),
        ));
    row().key(format!("persona-row-{}", persona.id)).w_full().px(ROW_X).py(ROW_Y).gap(TILE_GAP).items_center()
        .child(mark).child(details).child(actions)
}

// ---------------------------------------------------------------------------
// Routines
// ---------------------------------------------------------------------------

/// Seconds since the Unix epoch for an RFC 3339 UTC timestamp (`2026-12-03T16:00:00.000Z`).
fn utc_seconds(stamp: &str) -> Option<i64> {
    let (date, time) = stamp.trim().split_once('T')?;
    let mut d = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let time = time.strip_suffix('Z').unwrap_or(time);
    let time = time.split(['+']).next()?;
    let mut t = time.split(':');
    let (h, min) = (t.next()?.parse::<i64>().ok()?, t.next()?.parse::<i64>().ok()?);
    let sec = t.next().and_then(|v| v.split('.').next()).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400 + h * 3_600 + min * 60 + sec)
}

/// "in 3 h", "in 2 days", "5 min ago": short and free of time zones.
fn relative(stamp: &str, now: i64) -> Option<String> {
    let delta = utc_seconds(stamp)? - now;
    let ahead = delta >= 0;
    let secs = delta.abs();
    let span = if secs < 60 {
        return Some(if ahead { "in under a minute".into() } else { "just now".into() });
    } else if secs < 3_600 {
        format!("{} min", secs / 60)
    } else if secs < 86_400 * 2 {
        let hours = (secs + 1_800) / 3_600;
        format!("{hours} h")
    } else {
        format!("{} days", (secs + 43_200) / 86_400)
    };
    Some(if ahead { format!("in {span}") } else { format!("{span} ago") })
}

fn clock(time: &str) -> String {
    let Some((h, m)) = time.split_once(':') else { return time.to_owned() };
    let Ok(h) = h.parse::<u32>() else { return time.to_owned() };
    let (h12, suffix) = match h { 0 => (12, "AM"), 1..=11 => (h, "AM"), 12 => (12, "PM"), _ => (h - 12, "PM") };
    format!("{h12}:{m} {suffix}")
}

/// The routine's schedule in words, from the host's structured schedule.
fn schedule_summary(schedule: Option<&serde_json::Value>) -> Option<String> {
    let schedule = schedule?;
    let kind = schedule.get("type")?.as_str()?;
    Some(match kind {
        "once" => "One-time schedule".into(),
        "interval" => {
            let ms = schedule.get("everyMs")?.as_u64()?;
            let mins = ms / 60_000;
            match mins {
                0 => format!("Every {} sec", ms.div_ceil(1_000)),
                m if m % 1_440 == 0 => if m == 1_440 { "Every day".into() } else { format!("Every {} days", m / 1_440) },
                m if m % 60 == 0 => if m == 60 { "Every hour".into() } else { format!("Every {} hours", m / 60) },
                m => format!("Every {m} min"),
            }
        }
        "file_watch" => "When watched files change".into(),
        "fixed_time" => {
            let at = clock(schedule.get("timeOfDay")?.as_str()?);
            let days: Vec<u64> = schedule.get("weekdays").and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(serde_json::Value::as_u64).collect()).unwrap_or_default();
            const NAMES: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
            let when = match days.as_slice() {
                [] => "Daily".to_owned(),
                [1, 2, 3, 4, 5] => "Weekdays".to_owned(),
                [0, 6] => "Weekends".to_owned(),
                d if d.len() == 7 => "Daily".to_owned(),
                [one] => format!("{}s", NAMES.get(*one as usize).copied().unwrap_or("?")),
                d => d.iter().filter_map(|i| NAMES.get(*i as usize).copied()).collect::<Vec<_>>().join(", "),
            };
            format!("{when} at {at}")
        }
        "event" => match schedule.get("event").and_then(|v| v.as_str()) {
            Some("github-push") => "GitHub push",
            Some("github-issues") => "GitHub issue",
            Some("ci-failed") => "CI failure",
            Some("review-changed") => "PR review change",
            Some("conflict") => "PR merge conflict",
            Some("pr-state") => "PR state change",
            Some("webhook") => "Webhook",
            _ => "Event trigger",
        }.into(),
        "provider_reset" => "Provider usage reset".into(),
        _ => return None,
    })
}

fn routine_eligibility(routine: &RoutineEntry, now: i64) -> Option<(String, Option<String>, bool)> {
    let kind = routine.schedule.as_ref()?.get("type")?.as_str()?;
    if kind == "event" {
        if let Some(next) = routine.next_event_at.as_deref()
            && utc_seconds(next).is_some_and(|at| at > now)
            && let Some(when) = relative(next, now)
        {
            return Some((format!("Daily limit · New events eligible {when}"), Some(next.to_owned()), false));
        }
        return Some(("On the next matching event".into(), None, false));
    }

    let (next_label, due, unknown) = match kind {
        "file_watch" => ("Next file check", "File check due", "Next file check not reported"),
        "provider_reset" => ("Estimated run after reset", "Reset check due", "Waiting for a reset estimate"),
        "once" | "fixed_time" | "interval" => ("Next scheduled run", "Scheduled run due", "No upcoming run reported"),
        _ => return None,
    };
    if let Some(next) = routine.next_run_at.as_deref()
        && let Some(at) = utc_seconds(next)
    {
        let label = if at <= now {
            due.to_owned()
        } else {
            format!("{next_label}: {}", relative(next, now)?)
        };
        return Some((label, Some(next.to_owned()), false));
    }
    let label = if kind == "once" && matches!(
        routine.last_run_status.as_deref(),
        Some("succeeded" | "failed" | "cancelled" | "skipped"),
    ) {
        "No further runs scheduled"
    } else {
        unknown
    };
    Some((label.into(), None, false))
}

fn routine_issue(routine: &RoutineEntry) -> Option<(&'static str, bool)> {
    let code = routine.watch_error_code.as_deref().or(routine.last_run_error_code.as_deref());
    Some(match code {
        Some("reset_account") => ("Couldn’t verify the Claude account. Check the signed-in account in Providers.", true),
        Some("reset_provider") => ("Claude was unavailable. Check the account and model in Providers.", true),
        Some("reset_model") => ("The requested Claude model was unavailable. Check available models in Providers.", true),
        Some("reset_timeout") => ("The Claude check timed out after two minutes. Check provider status.", true),
        Some("reset_usage") => ("Couldn’t verify a new Claude window. Refresh Usage to check the reset time.", true),
        Some("missed_schedule") => ("The host missed the scheduled window.", true),
        Some("daily_limit") => ("The daily trigger limit was reached.", false),
        Some("active_run") => ("Another run was already active.", false),
        Some("grouped_event") => ("This event was grouped with a pending run.", false),
        Some("watch_unavailable") => ("Check that the watched project is available.", true),
        Some("watch_read") => ("The host could not read a watched file.", true),
        Some("unconfirmed") => ("The host could not verify this run.", true),
        _ if code.is_some() || routine.legacy_has_error => {
            let reset = routine.schedule.as_ref().and_then(|s| s["type"].as_str()) == Some("provider_reset");
            if reset {
                ("The host reported an error. Check Providers and refresh Usage for a reset estimate.", true)
            } else {
                ("The host reported an error.", true)
            }
        }
        _ => return None,
    })
}

fn run_outcome(status: &str) -> Option<(&'static str, bool)> {
    Some(match status {
        "succeeded" => ("Last run succeeded", false),
        "failed" => ("Last run failed", true),
        "cancelled" => ("Last run cancelled", false),
        "skipped" => ("Last run skipped", false),
        "running" => ("Running now", false),
        "pending" => ("Run pending", false),
        "unconfirmed" => ("Last run unconfirmed", true),
        "never" => ("Hasn’t run yet", false),
        _ => return None,
    })
}

pub fn settings_routines_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    narrow: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let can_edit = s.client.scopes().can_manage_limits;
    let busy = s.routines_load.is_pending() || s.mutation.is_pending() || s.routine_webhook.pending();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);

    body = body.child(page_toolbar(
        &count_note(s.routines_data.as_ref().map_or(0, |data| data.routines.len()), "routine", "routines",
            "To set one up, ask Tot in chat."),
        super::ui::refresh_button("routines-refresh", "Refresh routines", busy, c,
            move |root: &mut S| write(root).request_routines_load(true)), c,
    ));

    let Some(snapshot) = &s.routines_data else {
        if busy {
            body = body.child(empty_list("Loading routines…", "Reading them from this host.", c));
        } else {
            body = body.child(empty_list("Routines aren’t available",
                "Refresh to try loading routines from this host again.", c));
        }
        return body;
    };
    if snapshot.owner.as_deref() != Some("tot") && snapshot.owner.is_some() {
        body = body.child(banner(
            "Update the Tot host to use routines.",
            true,
            c,
        ));
    }
    if snapshot.routines.is_empty() {
        return body.child(empty_list("No routines yet",
            "Try asking Tot: “Give me a project brief every Monday morning.”", c));
    }

    let mut list = Vec::new();
    for routine in &snapshot.routines {
        let rid = routine.id.clone();
        let is_paused = routine.enabled == Some(false) || routine.status == "paused";
        let is_editing = s.routine_editing_id.as_deref() == Some(rid.as_str());
        let is_confirming_del = s.routine_confirm_delete_id.as_deref() == Some(rid.as_str());

        let owner = routine
            .act_as
            .as_deref()
            .map(|a| format!("/{a}"))
            .or_else(|| routine.project_id.as_deref().map(|id| {
                s.projects_data.as_ref()
                    .and_then(|data| data.projects.iter().find(|project| project.id == id))
                    .map(|project| project.title.as_str()).filter(|title| !title.is_empty())
                    .unwrap_or(id).to_owned()
            }))
            .unwrap_or_else(|| "Tot".into());

        let rid_toggle = rid.clone();
        let rid_del = rid.clone();
        let r_edit = routine.clone();

        let status = if is_paused {
            state_pill("Paused", c.paused_bg, c.paused)
        } else {
            state_pill("Active", c.working_bg, c.working)
        };
        let title = row().w_full().gap(10.).items_center()
            .child(txt(&routine.title, LABEL, c.text).max_lines(1).shrink().min_w(0.))
            .child(row().child(status));

        let mut triggers: Vec<(String, Option<String>, bool)> = Vec::new();
        if let Some(trigger) = schedule_summary(routine.schedule.as_ref()) {
            triggers.push((format!("Automatic · {trigger}"), None, false));
            if routine.schedule.as_ref().and_then(|s| s.get("type")?.as_str()) == Some("fixed_time")
                && let Some(zone) = &routine.time_zone
            {
                triggers.push((zone.clone(), None, false));
            }
        } else {
            triggers.push(("Trigger not reported".into(), None, false));
        }
        triggers.push((format!("Runs as {owner}"), None, false));
        let mut parts = Vec::new();
        if !is_paused && let Some(eligibility) = routine_eligibility(routine, now) {
            parts.push(eligibility);
        }
        if let Some((outcome, warn)) = routine.last_run_status.as_deref().and_then(run_outcome) {
            let at = routine.last_run_at.as_deref().filter(|at| utc_seconds(at).is_some_and(|sec| sec <= now));
            let ago = at.and_then(|at| relative(at, now));
            let timed = !matches!(routine.last_run_status.as_deref(), Some("pending" | "running" | "never"));
            let label = match (timed, ago) {
                (true, Some(ago)) => format!("{outcome} {ago}"),
                _ => outcome.to_owned(),
            };
            parts.push((label, at.map(str::to_owned), warn));
        }
        if let Some(prior) = routine.continued_from.as_ref()
            && utc_seconds(&prior.finished_at).is_some_and(|at| at <= now)
        {
            parts.push(("Continued from previous run".into(), Some(prior.finished_at.clone()), false));
        }
        let mut details = col().grow(1.).shrink().min_w(0.).gap(2.).child(title);
        for line in [triggers, parts].into_iter().filter(|line| !line.is_empty()) {
            let mut facts = row().w_full().flex_wrap().gaps(2., 12.).items_center();
            for (part, help, warn) in line {
                let mut node = txt(&part, META, if warn { c.waiting } else { c.secondary }).wrap().min_w(0.);
                if let Some(help) = help {
                    node = node.help(help);
                }
                facts = facts.child(node);
            }
            details = details.child(facts);
        }
        if let Some((issue, warn)) = routine_issue(routine) {
            details = details.child(txt(issue, META, if warn { c.waiting } else { c.secondary }).w_full().wrap());
        }
        if !routine.prompt.trim().is_empty() {
            details = details.child(
                txt(&routine.prompt, META, c.secondary).w_full().wrap().max_lines(2).help(routine.prompt.clone()),
            );
        }

        let webhook_id = rid.clone();
        let webhook_open = s.webhook_setup_open(&rid);
        let actions = row().gap(6.).items_center().flex_wrap()
            .children((can_edit && snapshot.owner.as_deref() == Some("tot") && routine.webhook_setup.is_some())
                .then(|| secondary_button(
                    format!("routine-webhook-open-{rid}"), "Webhook setup", webhook_open, busy || webhook_open, c, |_: &mut S| {},
                ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                    if !busy && !webhook_open && write(root).begin_webhook_setup(&webhook_id) {
                        tx.scroll_into_view_in("settings-scroll", &format!("routine-webhook-panel-{webhook_id}"));
                        tx.focus_when_shown(format!("routine-webhook-close-{webhook_id}"), true);
                    }
                })))
            .child(secondary_button(
                format!("routine-toggle-{}", routine.id),
                if is_paused { "Resume" } else { "Pause" },
                false, !can_write || busy, c,
                move |root: &mut S| write(root).run_routine_action(
                    rid_toggle.clone(), if is_paused { "resume" } else { "pause" },
                ),
            ).min_w(72.))
            .child(secondary_button(
                format!("routine-edit-{}", routine.id),
                "Edit", is_editing, !can_edit || busy || is_editing, c,
                |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                if !can_edit || busy || is_editing { return; }
                let state = write(root);
                if !state.scopes().can_write_settings || state.mutation.is_pending() { return; }
                state.begin_routine_edit(r_edit.clone());
                let field = format!("routine-edit-title-{}", r_edit.id);
                tx.scroll_into_view_in("settings-scroll", &field);
                tx.focus_when_shown(field, true);
            }))
            .child(icon_button(
                format!("routine-delete-{}", routine.id),
                &crate::hugeicons::DELETE, &format!("Delete {}", routine.title),
                super::ui::IconState { on: is_confirming_del, danger: true, disabled: !can_write || busy }, c,
                move |root: &mut S| write(root).routine_confirm_delete_id = Some(rid_del.clone()),
            ));
        let head = if narrow {
            col().w_full().gap(8.).child(details.w_full())
                .child(actions.w_full().flex_wrap().justify_end())
        } else {
            row().w_full().flex_wrap().gap(12.).items_center().justify_end()
                .child(details.w(300.).min_w(300.)).child(actions)
        };
        list.push(col().key(format!("routine-row-{}", routine.id)).w_full().px(ROW_X).py(ROW_Y).child(head));
    }
    body.child(settings_list(list, c).key("routines-list"))
}

/// The routine being edited, set up for a webhook, or about to be deleted.
pub(super) fn routines_sheet<S: 'static>(
    s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors,
) -> Option<Sheet> {
    let can_edit = s.client.scopes().can_manage_limits;
    let busy = s.routines_load.is_pending() || s.mutation.is_pending() || s.routine_webhook.pending();
    for routine in &s.routines_data.as_ref()?.routines {
        if s.routine_editing_id.as_deref() == Some(routine.id.as_str()) {
            let rid_save = routine.id.clone();
            let edit_button = format!("routine-edit-{}", routine.id);
            let blocked = !can_edit || busy;
            let saving = busy && s.settings_notice.as_deref() == Some("Updating routine…");
            let complete = !s.routine_edit_title.text.trim().is_empty() && !s.routine_edit_prompt.text.trim().is_empty();
            let changed = s.routine_edit_title.text.trim() != routine.title || s.routine_edit_prompt.text.trim() != routine.prompt;
            return Some(Sheet::new(
                col().key(format!("routine-editor-{}", routine.id)).w_full().padding(SHEET_PAD).gap(12.)
                    .child(editor_heading("Edit routine",
                        "To change the schedule, ask Tot in chat.", c))
                    .child(editor_field("Title", input_field(
                        format!("routine-edit-title-{}", routine.id), &s.routine_edit_title,
                        "Routine title", "Title", c, move |root: &mut S| &mut write(root).routine_edit_title,
                    ).disabled(blocked), c))
                    .child(editor_field("Prompt", multiline_field(
                        format!("routine-edit-prompt-{}", routine.id), &s.routine_edit_prompt,
                        "Routine prompt", "What should Tot do each time?", (6, 10), blocked, c,
                        move |root: &mut S| &mut write(root).routine_edit_prompt,
                    ), c))
                    .child(editor_footer(if saving { "Saving to the host…" } else if !complete { "A title and prompt are required." }
                        else if changed { "Unsaved changes" } else { "No unsaved changes" },
                        editor_actions()
                            .child(secondary_button(format!("routine-edit-cancel-{}", routine.id), "Cancel", false, busy, c,
                                |_: &mut S| {}).press_on_return().on_press_tx(move |root: &mut S, tx| {
                                let state = write(root);
                                if state.mutation.is_pending() { return; }
                                state.routine_editing_id = None;
                                tx.scroll_into_view_in("settings-scroll", &edit_button);
                                tx.focus_when_shown(edit_button.clone(), true);
                            }))
                            .child(primary_button(format!("routine-edit-save-{}", routine.id), if saving { "Saving…" } else { "Save changes" },
                                blocked || !complete || !changed, c,
                                move |root: &mut S| write(root).save_routine_edit(rid_save.clone())).press_on_return()), c)),
                format!("routine-edit-title-{}", routine.id), format!("routine-edit-{}", routine.id),
            ));
        }

        if let Some(setup) = super::routine_webhook::setup_panel(s, &routine.id, write, c) {
            return Some(Sheet::new(setup.padding(SHEET_PAD), format!("routine-webhook-close-{}", routine.id),
                format!("routine-webhook-open-{}", routine.id)));
        }
        if s.routine_confirm_delete_id.as_deref() == Some(routine.id.as_str()) {
            let rid_go = routine.id.clone();
            let key = format!("routine-delete-confirm-{}", routine.id);
            return Some(Sheet::confirm(&key, confirm_bar(
                &key,
                super::ui::ConfirmText {
                        prompt: &format!("Delete routine \"{}\"? This cannot be undone.", routine.title),
                        confirm_label: "Delete",
                        cancel_label: "Cancel",
                    },
                true,
                busy,
                c,
                move |root: &mut S| write(root).routine_confirm_delete_id = None,
                move |root: &mut S| write(root).run_routine_action(rid_go.clone(), "delete"),
            ), format!("routine-delete-{}", routine.id)));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Hapstack
// ---------------------------------------------------------------------------

pub fn settings_hapstack_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.mutation.is_pending();

    let toggle = toggle_pill(
        "settings-hapstack-toggle", "Enable Hapstack", s.host_prefs.hapstack, !can_write || busy, c,
        move |root: &mut S| write(root).toggle_hapstack(),
    );
    let mut rows = vec![list_row(row().w_full().gap(16.).items_center()
        .child(col().grow(1.).min_w(0.).gap(2.)
            .child(row().gap(8.).items_center()
                .child(txt("Hapstack skills", LABEL, c.text))
                .children(s.hapstack.as_ref().and_then(|h| h.version.as_deref())
                    .map(|v| txt(&format!("v{v}"), META.mono(), c.secondary))))
            .child(txt(if s.host_prefs.hapstack {
                "Tot and project agents use Tot’s own copy."
            } else {
                "Tot and project agents won’t use Hapstack for new requests."
            }, META, c.secondary).w_full().wrap()))
        .child(toggle))];

    if let Some(info) = &s.hapstack {
        let status_text = match info.update.as_ref().and_then(|u| u.status.as_deref()) {
            Some("checking") => "Checking for updates…",
            Some("up_to_date") => "Up to date",
            Some("check_failed") => "Couldn’t check for updates",
            Some("incompatible") => "Newer version requires a newer Tot",
            _ if info.source.as_deref() == Some("app-managed") => "Updated by Tot",
            _ => "Bundled with Tot",
        };
        let check = secondary_button(
            "hapstack-check-now".into(), if busy { "Checking…" } else { "Check now" }, false, !can_write || busy, c,
            move |root: &mut S| write(root).trigger_hapstack_check(),
        ).min_w(98.);
        rows.push(list_row(preference_row("Updates", &format!("{status_text} · Checks every six hours"), check, false, c)));
        if let Some(usage) = &info.usage {
            let line = match usage.worker_count {
                0 => "No project worker has received Hapstack guidance yet.".to_owned(),
                1 => "Supplied to 1 project worker".to_owned(),
                n => format!("Supplied to {n} project workers"),
            };
            let note = usage.last_version.as_deref().map_or(line.clone(), |version| format!("{line} · Last used v{version}"));
            rows.push(list_row(preference_row("Usage", &note, el(), false, c)));
        }
    }
    body = body.child(settings_list(rows, c));

    if let Some(contents) = s.hapstack.as_ref().and_then(|h| h.contents.as_ref()) {
        let mut kind_row = segment_track("hapstack-kind", c).label("In this bundle");
        for (kind, label, key) in [
            (HapstackKind::Skills, "Skills", "hapstack-kind-skills"),
            (HapstackKind::Playbooks, "Playbooks", "hapstack-kind-playbooks"),
            (HapstackKind::Principles, "Principles", "hapstack-kind-principles"),
        ] {
            kind_row = kind_row.child(segment(
                key.into(),
                label,
                s.hapstack_kind == kind,
                false,
                c,
                move |root: &mut S| write(root).hapstack_kind = kind,
            ));
        }

        let items = match s.hapstack_kind {
            HapstackKind::Skills => &contents.skills,
            HapstackKind::Playbooks => &contents.playbooks,
            HapstackKind::Principles => &contents.principles,
        };
        let q = s.hapstack_search.text.trim().to_ascii_lowercase();
        let matches = |item: &&super::models::HapstackItem| q.is_empty()
            || [&item.title, &item.name, &item.description].into_iter().any(|field| field.to_ascii_lowercase().contains(&q));
        let filtered = items.iter().filter(matches);

        let matched = filtered.clone().count();
        let list = if matched == 0 {
            if q.is_empty() {
                empty_list("Nothing in this category", "Select another category to browse the bundle.", c)
            } else {
                empty_list("No matches", "Try a different term or clear the filter.", c)
            }
        } else {
            settings_list(filtered.take(40).map(|item| {
                let heading = if item.title.is_empty() { &item.name } else { &item.title };
                list_row(col().w_full().gap(2.)
                    .child(txt(heading, LABEL, c.text).w_full().wrap())
                    .children((!item.description.is_empty()).then(||
                        txt(&item.description, META, c.secondary).w_full().wrap())))
            }), c)
        };
        // Always a line under the heading, so filtering doesn't move the list.
        let summary = if matched > 40 { format!("Showing 40 of {matched}. Filter to see a specific item.") }
            else if q.is_empty() { format!("{matched} included") }
            else if matched == 1 { "1 match".to_owned() }
            else { format!("{matched} matches") };
        body = body.child(settings_section("In this bundle", Some(&summary), Some(kind_row),
            col().w_full().gap(8.)
                .child(row().w_full().child(input_field("hapstack-search", &s.hapstack_search, "Filter bundle contents",
                    "Filter skills, playbooks, principles…", c,
                    move |root: &mut S| &mut write(root).hapstack_search).py(7.).min_h(32.)))
                .child(list.key("hapstack-list")), c));
    }

    body
}
