//! Workspace settings pages: Projects, Personas, Routines, and Hapstack.

use super::DesktopSurfacesState;
use super::models::{HapstackKind, RoutineEntry};
use super::ui::{
    BODY, LABEL, META, SETTINGS_HEADING, badge_pill, banner, settings_group, confirm_bar, danger_button,
    external_url_button, icon_button, input_field, primary_button, secondary_button, segment,
    segment_track, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{El, TextEdit, col, el, row, text_input};

fn editor_heading(icon: &'static rune::Icon, title: El, note: &str, c: &ThemeColors) -> El {
    row().w_full().gap(10.).items_start()
        .child(el().size(32., 32.).radius(8.).continuous_corners().fill(c.pill).center()
            .child(crate::icons::steady(icon, 16., c.secondary).a11y_hidden()))
        .child(col().grow(1.).min_w(0.).gap(3.)
            .child(title.role("heading").level(3))
            .child(txt(note, META, c.secondary).w_full().wrap()))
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
    super::ui::field_box(rune::auto_grow(field, lines.0, lines.1).w_full(), c, 8.)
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

fn collection_heading(title: &str, note: &str, count: Option<usize>, c: &ThemeColors) -> El {
    col().grow(1.).min_w(0.).gap(3.)
        .child(row().gap(8.).items_center().flex_wrap()
            .child(txt(title, SETTINGS_HEADING, c.text).role("heading").level(2))
            .children(count.map(|n| badge_pill(&n.to_string(), c.pill, c.secondary))))
        .child(txt(note, META, c.secondary).w_full().wrap())
}

fn empty_collection(icon: &'static rune::Icon, title: &str, note: &str, c: &ThemeColors) -> El {
    settings_group(
        row().w_full().padding(14.).gap(12.).items_center()
            .child(el().size(32., 32.).shrink().radius(8.).continuous_corners().fill(c.pill).center()
                .child(crate::icons::steady(icon, 16., c.secondary).a11y_hidden()))
            .child(col().grow(1.).min_w(0.).gap(3.)
                .child(txt(title, LABEL, c.text).wrap())
                .child(txt(note, META, c.secondary).w_full().wrap())),
        c, 10.,
    )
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
    body = body.child(row().w_full().flex_wrap().gap(12.).items_center()
        .child(collection_heading(
            "Registered projects", "Folders on this host that Tot can work in.",
            projects.map(|entries| entries.len()), c,
        ).min_w(190.))
        .child(row().items_center().gap(6.)
            .child(super::ui::refresh_button("projects-refresh", "Refresh projects", busy, c,
                move |root: &mut S| write(root).request_projects_load()))
            .child(primary_button("projects-browse", "Add project…", !can_manage || busy, c,
                move |root: &mut S| write(root).browse_project_folder(String::new())))));

    if let Some(dir) = &s.project_folders {
        let blocked = busy || !can_manage;
        let path_edited = s.project_add_root.text != dir.path;
        let mut picker = col().key("projects-add-editor").w_full().padding(14.).gap(12.)
            .child(editor_heading(&crate::hugeicons::FOLDER, txt("Add a project", SETTINGS_HEADING, c.text),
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
                .children(folder.repository.then(|| badge_pill("Git", c.pill, c.secondary)))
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
        body = body.child(settings_group(picker, c, 10.));
    }
    if let Some(snapshot) = &s.projects_data {
        if let Some(err) = &snapshot.error {
            body = body.child(banner(err, true, c));
        }

        if let Some(selected) = &s.group_members {
            let mut picker = col().w_full().padding(12.).gap(8.)
                .child(editor_heading(&crate::hugeicons::FOLDER, txt("Group repositories", SETTINGS_HEADING, c.text),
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
            body = body.child(settings_group(picker, c, 10.));
        }
        // Project list
        let mut list = col().key("settings-projects-list").w_full().gap(2.);
        if snapshot.projects.is_empty() {
            list = empty_collection(
                &crate::hugeicons::FOLDER, "No projects yet",
                "Add an existing repository folder. Tot will keep your source files where they are.", c,
            );
        } else {
            for project in &snapshot.projects {
                let id = project.id.clone();
                let blocked = s.mutation.is_pending();
                list = list.child(super::ui::neutral_focus(row(), c)
                    .key(format!("project-row-{id}")).role("button").label(&project.title)
                    .focusable(true).press_on_return().disabled(blocked)
                    .cursor(if blocked { rune::Cursor::Default } else { rune::Cursor::Pointer })
                    .hover_fill(c.well_hover).press_fill(c.active)
                    .radius(7.).continuous_corners()
                    .w_full().min_h(48.).px(10.).py(6.).gap(10.).items_center()
                    .child(crate::workspace_view::identity_mark(&project.title,
                        marks.get(&id).and_then(Option::as_ref), None, 24., c))
                    .child(col().grow(1.).min_w(0.).gap(2.)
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
                    }));
            }
            list = settings_group(list.gap(2.).padding(4.), c, 12.);
        }

        body = body.child(list);
        if !snapshot.projects.is_empty() && s.group_members.is_none() {
            body = body.child(settings_group(
                row().w_full().padding(12.).gap(10.).items_center().flex_wrap()
                    .child(col().grow(1.).min_w(162.).gap(3.)
                        .child(txt("Repository groups", LABEL, c.text))
                        .child(txt("Give one worker access to related repositories.", META, c.secondary).w_full().wrap()))
                    .child(secondary_button("projects-group".into(), "Group repositories…", false, !can_manage || busy || !can_group, c,
                        move |root: &mut S| write(root).group_members = Some(Default::default()))
                        .help(if can_group { "Choose the repositories to group." } else { "Register at least two repositories first." })),
                c, 10.,
            ));
        }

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
        let mut import_card = col()
            .w_full()
            .padding(12.)
            .gap(8.)
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(txt("T3 Code connection", LABEL, c.text).grow(1.).min_w(0.).wrap())
                    .child(badge_pill(import_label, bg, fg)),
            )
            .child(
                row()
                    .w_full()
                    .flex_wrap()
                    .gap(8.)
                    .items_center()
                    .child(input_field(
                        "projects-import-endpoint",
                        &s.project_import_endpoint,
                        "T3 Code endpoint",
                        "http://127.0.0.1:3773/mcp",
                        c,
                        move |root: &mut S| &mut write(root).project_import_endpoint,
                    ).disabled(!can_manage || busy).min_w(170.))
                    .child(row().gap(8.).items_center()
                    .child(secondary_button(
                        "projects-import-connect".into(),
                        if can_import { "Reconnect" } else { "Connect" },
                        false,
                        !can_manage || busy || s.project_import_endpoint.text.trim().is_empty(),
                        c,
                        move |root: &mut S| write(root).connect_project_import(),
                    ).min_w(94.))
                    .children(can_import.then(|| primary_button(
                        "projects-import-run", "Import folders", !can_manage || busy, c,
                        move |root: &mut S| write(root).run_project_import(),
                    )))),
            );

        if !can_import {
            let note = match import_state {
                "pending" => "Approve the connection in your browser, then refresh Projects.",
                "expired" => "Reconnect before importing more folders.",
                _ => "Connect the T3 Code endpoint before importing folders.",
            };
            import_card = import_card.child(txt(note, META, c.secondary).w_full().wrap().role("status"));
        }
        if can_disconnect {
            import_card = import_card.child(
                row().w_full().justify_end().child(secondary_button(
                    "projects-import-disconnect".into(),
                    "Disconnect source",
                    false,
                    !can_manage || busy,
                    c,
                    move |root: &mut S| write(root).disconnect_project_import(),
                )),
            );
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

        body = body.child(
            col()
                .w_full()
                .gap(8.)
                .child(collection_heading("Import from T3 Code", "Register repository folders from T3 Code. Existing threads stay in T3 Code.", None, c))
                .child(settings_group(import_card, c, 10.)),
        );
    } else if busy {
        body = body.child(txt("Loading projects…", BODY, c.secondary).role("status"));
    } else {
        body = body.child(empty_collection(&crate::hugeicons::FOLDER, "Projects aren’t available",
            "Refresh to try loading repository folders from this host again.", c));
    }

    body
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
    body = body.child(col().key("project-detail-header").w_full().gap(8.)
        .child(back)
        .child(row().w_full().gap(10.).items_center()
            .child(crate::workspace_view::identity_mark(title,
                marks.get(&project.id).and_then(Option::as_ref), None, 36., c))
            .child(collection_heading(title, subtitle, None, c))));
    if can_manage {
        if let Some(profile) = profile {
            body = body.child(profile_editor(s, profile, write, c, busy || !can_manage));
        } else if busy {
            body = body.child(txt("Loading project preferences…", BODY, c.secondary)
                .key("project-preferences-loading").role("status").wrap());
        } else {
            let id = project.id.clone();
            body = body.child(settings_group(row().w_full().padding(12.).gap(8.).items_center().flex_wrap()
                .child(txt("Project preferences aren’t loaded.", BODY, c.secondary).grow(1.).wrap())
                .child(secondary_button("project-profile-retry".into(), "Load preferences", false, false, c,
                    move |root: &mut S| write(root).project_preferences(id.clone(), None))), c, 10.));
        }
    }

    let storage = project.id.clone();
    body = body.child(settings_group(row().w_full().padding(12.).gap(10.).items_center().flex_wrap()
        .child(col().grow(1.).min_w(148.).gap(3.)
            .child(txt("Storage", LABEL, c.text).role("heading").level(3))
            .child(txt("Review worktrees that Tot created for this project.", META, c.secondary).w_full().wrap()))
        .child(secondary_button(format!("project-clean-{storage}"), "Review storage…", false, !can_manage || busy, c,
            move |root: &mut S| write(root).review_project_storage(storage.clone(), true))), c, 10.));
    if let Some(report) = &s.storage_report && report.project_id == project.id {
        let mut review = col().w_full().padding(12.).gap(8.)
            .child(txt("Managed worktrees", LABEL, c.text));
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
        if !eligible.is_empty() {
            let all = eligible.iter().all(|p| s.storage_selection.contains(p));
            let pid = project.id.clone();
            review = review.child(row().w_full().flex_wrap().gap(8.).justify_end()
                .child(secondary_button("storage-select-all".into(), if all { "Clear selection" } else { "Select all eligible" }, false, busy, c,
                    move |root: &mut S| { let sel = &mut write(root).storage_selection; sel.clear(); if !all { sel.extend(eligible.iter().cloned()); } }))
                .child(danger_button("storage-remove-selected", &format!("Remove selected ({})", s.storage_selection.len()),
                    busy || s.storage_selection.is_empty(), c, move |root: &mut S| write(root).review_project_storage(pid.clone(), false))));
        }
        body = body.child(settings_group(review, c, 10.));
    }

    let remove = project.id.clone();
    let checking_removal = s.project_pending_inspection.as_deref() == Some(remove.as_str());
    body.child(settings_group(row().w_full().padding(12.).gap(10.).items_center().flex_wrap()
        .child(col().grow(1.).min_w(148.).gap(3.)
            .child(txt("Remove from Tot", LABEL, c.text).role("heading").level(3))
            .child(txt("Removes this registration and its threads. Your files stay on disk.", META, c.secondary).w_full().wrap()))
        .child(secondary_button(format!("project-inspect-{remove}"), if checking_removal { "Checking…" } else { "Remove project…" }, false, !can_manage || busy, c,
            move |root: &mut S| write(root).inspect_project_for_delete(remove.clone()))), c, 10.))
}

fn profile_editor<S: 'static>(s: &DesktopSurfacesState, p: &super::models::ProjectProfile,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, busy: bool) -> El {
    let id = p.project_id.clone();
    let changed = s.profile_title.text != p.title || s.profile_icon.text != p.icon;
    let missing_name = s.profile_title.text.trim().is_empty();
    let (title_conflict, icon_conflict) = s.project_identity_conflicts();
    let review_needed = title_conflict || icon_conflict;
    let identity = col().w_full().gap(10.)
        .child(txt("Identity", LABEL, c.text).role("heading").level(3))
        .child(row().w_full().flex_wrap().items_start().gap(10.)
            .child(editor_field("Project name", input_field("project-profile-title", &s.profile_title, "Project name",
                "Display name", c, move |root| &mut write(root).profile_title).disabled(busy), c).min_w(158.).grow(1.))
            .child(editor_field("Repository icon (optional)", input_field("project-profile-icon", &s.profile_icon, "Repository icon",
                "Automatic, or a path such as public/icon.png", c, move |root| &mut write(root).profile_icon).disabled(busy), c).min_w(158.).grow(1.)))
        .children(review_needed.then(|| {
            let mut review = col().key("project-identity-conflict").w_full().gap(4.).role("status")
                .child(txt("The host changed a field you’re editing.", LABEL, c.text).w_full().wrap());
            if title_conflict {
                review = review.child(txt(&format!("Name on host: {}", p.title), META, c.secondary)
                    .w_full().wrap_anywhere().max_lines(2).help(&p.title));
            }
            if icon_conflict {
                let host_icon = if p.icon.is_empty() { "Automatic" } else { &p.icon };
                review = review.child(txt(&format!("Icon on host: {host_icon}"), META, c.secondary)
                    .w_full().wrap_anywhere().max_lines(2).help(host_icon));
            }
            review
        }))
        .child(editor_footer(if review_needed { "Keep your edits or reset to the host values." }
            else if missing_name { "Enter a project name." } else if changed { "Unsaved identity changes" }
            else { "Changes apply to this project." },
            editor_actions()
                .child(secondary_button("project-profile-reset".into(), if review_needed { "Use host changes" } else { "Reset" },
                    false, busy || !changed, c, {
                        let (project, revision) = (id.clone(), p.revision.clone());
                        move |root: &mut S| write(root).resolve_project_identity(&project, &revision, false)
                    }))
                .children(review_needed.then(|| {
                    let (project, revision) = (id.clone(), p.revision.clone());
                    secondary_button("project-profile-keep-draft".into(), "Keep my edits", false, busy, c,
                        move |root: &mut S| write(root).resolve_project_identity(&project, &revision, true))
                }))
                .child(primary_button("project-profile-save", "Save identity", busy || missing_name || !changed || review_needed, c, move |root| {
                    let s = write(root);
                    s.project_preferences(id.clone(), Some(serde_json::json!({"kind":"identity","title":s.profile_title.text,"icon":s.profile_icon.text})));
                })), c));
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
    let mut actions = col().w_full().gap(6.);
    for action in &p.actions {
        let id = p.project_id.clone();
        let aid = action.id.clone();
        actions = actions.child(row().w_full().items_center().gap(8.)
            .child(col().grow(1.).min_w(0.).child(txt(&action.name,LABEL,c.text).wrap_anywhere())
                .child(txt(&action.command,META.mono(),c.secondary).wrap_anywhere()))
            .child(secondary_button(format!("remove-action-{aid}"), "Remove action", false, busy, c,
                move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"removeAction","id":aid}))))));
    }
    let add = p.project_id.clone();
    let inherit = p.project_id.clone();
    actions = actions.child(editor_field("Action name", input_field("project-action-name", &s.action_name, "Action name",
        "Run tests", c, move |root| &mut write(root).action_name).disabled(busy), c))
        .child(editor_field("Command", input_field("project-action-command", &s.action_command, "Action command",
            "npm test", c, move |root| &mut write(root).action_command).disabled(busy), c))
        .child(row().w_full().flex_wrap().gap(6.)
            .child(secondary_button("project-action-add".into(),"Add action",false,busy || s.action_name.text.trim().is_empty() || s.action_command.text.trim().is_empty(),c,
                move |root| { let s = write(root); s.project_preferences(add.clone(), Some(serde_json::json!({"kind":"addAction","name":s.action_name.text,"command":s.action_command.text}))); }))
            .child(secondary_button("project-actions-inherit".into(),"Use host actions",false,busy,c,move |root| write(root).project_preferences(inherit.clone(),Some(serde_json::json!({"kind":"inheritActions"}))))));
    let section = |title: &str, control: El| col().w_full().gap(6.).items_start()
        .child(txt(title, LABEL, c.text).role("heading").level(3)).child(control);
    col().key("project-preferences-editor").w_full().gap(10.)
        .child(settings_group(identity.padding(12.), c, 10.))
        .child(settings_group(col().w_full().padding(12.).gap(10.)
            .child(txt("Worker defaults", LABEL, c.text).role("heading").level(3))
            .child(row().w_full().flex_wrap().items_start().gap(12.)
                .child(editor_field("Default checkout", checkout, c).min_w(198.).grow(1.).items_start())
                .child(editor_field("Auto-pull default branch", pull, c).min_w(144.).grow(1.).items_start()))
            .child(txt("These choices are saved as you change them.", META, c.secondary).w_full().wrap()), c, 10.))
        .child(settings_group(section("Project actions", actions).padding(12.), c, 10.))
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
    narrow: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.personas_load.is_pending() || s.mutation.is_pending();

    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view personas. To create, edit, or delete them, use a connection with settings access.",
            c,
        ));
    }

    let editing = s.persona_edit_previous_id.clone();
    let custom: Vec<_> = s
        .personas_data
        .iter()
        .flat_map(|snapshot| snapshot.personas.iter())
        .filter(|p| !p.project_bot.unwrap_or(false))
        .collect();
    let form_open = s.persona_form_open || editing.is_some();
    let count = custom.len();

    let mut actions = row().gap(8.).items_center().child(super::ui::refresh_button(
            "personas-refresh", "Refresh personas", busy, c,
            move |root: &mut S| write(root).request_personas_load(),
        ));
    if !form_open {
        actions = actions.child(primary_button("persona-new", "New persona", !can_write || busy, c,
            move |root: &mut S| {
                let state = write(root);
                state.reset_persona_form();
                state.persona_form_open = true;
            }));
    }
    body = body.child(row().w_full().flex_wrap().gap(12.).items_center()
        .child(collection_heading("Saved personas", "Specialized agents you can call by name in chat.",
            s.personas_data.as_ref().map(|_| count), c).min_w(178.))
        .child(actions));

    let form = form_open.then(|| persona_form(s, write, c, narrow, busy, can_write));
    if editing.is_none() && let Some(form) = form.clone() {
        body = body.child(form);
    }

    if s.personas_data.is_some() {
        if !custom.is_empty() {
            let mut list = col().key("personas-list").w_full();
            for (index, persona) in custom.into_iter().enumerate() {
                let item = if editing.as_deref() == Some(persona.id.as_str()) {
                    let Some(form) = form.clone() else { continue };
                    el().w_full().padding(8.).child(form)
                } else {
                    persona_card(s, write, persona, c, narrow, busy, can_write)
                };
                list = list.child(if index > 0 { item.border_sides([1., 0., 0., 0.], c.edge_soft) } else { item });
            }
            body = body.child(settings_group(list, c, 12.));
        } else if !form_open {
            body = body.child(empty_collection(&crate::icons::PERSONAS, "No personas yet",
                "Create a persona for repeat work like inbox triage or preparing a project brief.", c));
        }
    } else if busy {
        body = body.child(txt("Loading personas…", BODY, c.secondary).role("status"));
    } else if !form_open {
        body = body.child(empty_collection(&crate::icons::PERSONAS, "Personas aren’t available",
            "Refresh to check for personas on this host.", c));
    }

    body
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
    let slug_note = if slug.is_empty() { "Use letters, numbers, or dashes. Leave off the slash.".to_owned() }
        else if valid_slug { format!("Type /{} in chat to use it.", slug.to_ascii_lowercase()) }
        else { "Start with a letter or number; use up to 40 letters, numbers, or dashes.".to_owned() };
    let name = editor_field("Display name", input_field(
        "persona-name-input", &s.persona_name, "Persona name", "Inbox triage", c,
        move |root: &mut S| &mut write(root).persona_name,
    ).disabled(blocked), c);
    let command = editor_field("Slash command", input_field(
        "persona-id-input", &s.persona_id, "Slash command", "inbox-triage", c,
        move |root: &mut S| &mut write(root).persona_id,
    ).disabled(blocked), c).child(txt(&slug_note, META, if !slug.is_empty() && !valid_slug { c.error } else { c.secondary })
        .w_full().wrap().role("status"));
    let fields = if narrow {
        col().w_full().gap(10.).child(name).child(command)
    } else {
        row().w_full().flex_wrap().items_start().gap(12.)
            .child(name.min_w(168.).grow(1.)).child(command.min_w(168.).grow(1.))
    };
    let saving = busy && s.settings_notice.as_deref() == Some("Saving persona…");
    settings_group(
        col().key("persona-editor").w_full().padding(14.).gap(12.)
            .child(editor_heading(&crate::icons::PERSONAS,
                txt(if editing { "Edit persona" } else { "New persona" }, SETTINGS_HEADING, c.text).key("persona-editor-title"),
                "Set how this persona is called in chat and what it’s responsible for.", c))
            .child(fields)
            .child(editor_field("Description (optional)", input_field("persona-desc-input", &s.persona_description,
                "Short description", "What should people use this persona for?", c,
                move |root: &mut S| &mut write(root).persona_description).disabled(blocked), c))
            .child(editor_field("Instructions", multiline_field(
                "persona-instructions-input", &s.persona_instructions, "Persona instructions",
                "Describe its role, goals, and how it should respond…", (3, 7), blocked, c,
                move |root: &mut S| &mut write(root).persona_instructions), c))
            .child(editor_footer(if saving { "Saving to the host…" } else if complete { "Changes apply when you save." }
                else { "A display name and valid slash command are required." }, editor_actions()
                .child(secondary_button("persona-form-reset".into(), "Cancel", false, busy, c,
                    move |root: &mut S| write(root).reset_persona_form()))
                .child(primary_button("persona-form-save",
                    if saving { "Saving…" } else if editing { "Save changes" } else { "Create persona" },
                    blocked || !complete, c, move |root: &mut S| write(root).submit_persona_form())), c)),
        c, 12.,
    )
}

fn persona_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    persona: &super::models::PersonaEntry,
    c: &ThemeColors,
    narrow: bool,
    busy: bool,
    can_write: bool,
) -> El {
    let confirming = s.persona_confirm_delete_id.as_deref() == Some(persona.id.as_str());
    let p_edit = persona.clone();
    let pid_del = persona.id.clone();
    let initial = persona.name.chars().find(|ch| ch.is_alphanumeric()).map_or("?".into(), |ch| ch.to_uppercase().collect::<String>());
    let mark = el().size(32., 32.).radius(9.).continuous_corners().fill(c.pill).center()
        .child(txt(&initial, LABEL, c.secondary));
    let title = row().gap(8.).items_center().min_w(0.)
        .child(txt(&persona.name, LABEL, c.text).max_lines(1).shrink().min_w(0.))
        .child(txt(&format!("/{}", persona.id), META.mono(), c.secondary).max_lines(1));
    let mut details = col().grow(1.).shrink().min_w(0.).gap(3.).child(title);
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
    let head = if narrow {
        col().w_full().gap(10.)
            .child(row().w_full().gap(12.).items_start().child(mark).child(details))
            .child(actions)
    } else {
        row().w_full().gap(12.).items_center().child(mark).child(details).child(actions)
    };
    let mut card = col().key(format!("persona-row-{}", persona.id)).w_full().px(16.).py(14.).gap(10.).child(head);
    if confirming {
        let pid_go = persona.id.clone();
        card = card.child(confirm_bar(
            &format!("persona-delete-confirm-{}", persona.id),
            super::ui::ConfirmText {
                    prompt: &format!("Delete persona \"{}\"? This cannot be undone.", persona.name),
                    confirm_label: "Delete",
                    cancel_label: "Cancel",
                },
            true,
            busy,
            c,
            move |root: &mut S| write(root).persona_confirm_delete_id = None,
            move |root: &mut S| write(root).confirm_delete_persona(pid_go.clone()),
        ));
    }
    card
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

    body = body.child(row().w_full().flex_wrap().gap(12.).items_center()
        .child(collection_heading("Run status", "To set up a routine, ask Tot in chat.",
            s.routines_data.as_ref().map(|data| data.routines.len()), c).min_w(172.))
        .child(super::ui::refresh_button(
            "routines-refresh", "Refresh routines", busy, c,
            move |root: &mut S| write(root).request_routines_load(true),
        )));

    let Some(snapshot) = &s.routines_data else {
        if busy {
            body = body.child(txt("Loading routines…", BODY, c.secondary).role("status"));
        } else {
            body = body.child(empty_collection(&crate::hugeicons::CALENDAR_CLOCK, "Routines aren’t available",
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
        return body.child(empty_collection(&crate::hugeicons::CALENDAR_CLOCK, "No routines yet",
            "Try asking Tot: “Give me a project brief every Monday morning.”", c));
    }

    let mut list = col().key("routines-list").w_full();
    for (index, routine) in snapshot.routines.iter().enumerate() {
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
            badge_pill("Paused", c.paused_bg, c.paused)
        } else {
            badge_pill("Active", c.working_bg, c.working)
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
        let mut details = col().grow(1.).shrink().min_w(0.).gap(5.).child(title);
        for line in [triggers, parts].into_iter().filter(|line| !line.is_empty()) {
            let mut facts = row().w_full().flex_wrap().gap(10.).items_center();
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
        if !is_editing && !routine.prompt.trim().is_empty() {
            details = details.child(
                txt(&routine.prompt, META, c.secondary).w_full().wrap().max_lines(2).mt(2.).help(routine.prompt.clone()),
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
            col().w_full().gap(12.).child(details.w_full())
                .child(actions.w_full().flex_wrap().justify_end())
        } else {
            row().w_full().flex_wrap().gap(12.).items_center().justify_end()
                .child(details.w(300.).min_w(300.)).child(actions)
        };
        let mut card = col().key(format!("routine-row-{}", routine.id))
            .w_full().px(16.).py(14.).gap(12.).child(head);
        if index > 0 {
            card = card.border_sides([1., 0., 0., 0.], c.edge_soft);
        }

        if is_editing {
            let rid_save = routine.id.clone();
            let edit_button = format!("routine-edit-{}", routine.id);
            let blocked = !can_edit || busy;
            let saving = busy && s.settings_notice.as_deref() == Some("Updating routine…");
            let complete = !s.routine_edit_title.text.trim().is_empty() && !s.routine_edit_prompt.text.trim().is_empty();
            let changed = s.routine_edit_title.text.trim() != routine.title || s.routine_edit_prompt.text.trim() != routine.prompt;
            card = card.child(well_box(
                col().key(format!("routine-editor-{}", routine.id)).w_full().padding(12.).gap(10.)
                    .child(editor_heading(&crate::hugeicons::CALENDAR_CLOCK, txt("Edit routine", SETTINGS_HEADING, c.text),
                        "Change the prompt or title here. To change the schedule, ask Tot in chat.", c))
                    .child(editor_field("Title", input_field(
                        format!("routine-edit-title-{}", routine.id), &s.routine_edit_title,
                        "Routine title", "Title", c, move |root: &mut S| &mut write(root).routine_edit_title,
                    ).disabled(blocked), c))
                    .child(editor_field("Prompt", multiline_field(
                        format!("routine-edit-prompt-{}", routine.id), &s.routine_edit_prompt,
                        "Routine prompt", "What should Tot do each time?", (3, 7), blocked, c,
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
                c, 9.,
            ));
        }

        if let Some(setup) = super::routine_webhook::setup_panel(s, &routine.id, write, c) {
            card = card.child(setup);
        }
        if is_confirming_del {
            let rid_go = routine.id.clone();
            card = card.child(confirm_bar(
                &format!("routine-delete-confirm-{}", routine.id),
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
            ));
        }

        list = list.child(card);
    }
    body.child(settings_group(list, c, 12.))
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

    let mut header_card = col().w_full().padding(12.).gap(10.).child(
        row()
            .w_full()
            .gap(10.)
            .items_center()
            .child(
                col()
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .gap(2.)
                    .child(
                        row()
                            .gap(6.)
                            .items_center()
                            .flex_wrap()
                            .child(txt("Hapstack skills", LABEL, c.text))
                            .children(
                                s.hapstack
                                    .as_ref()
                                    .and_then(|h| h.version.as_deref())
                                    .map(|v| badge_pill(&format!("v{v}"), c.pill, c.secondary)),
                            ),
                    )
                    .child(txt(
                        if s.host_prefs.hapstack {
                            "Tot and project agents use Tot’s own copy on this host. Tot checks for updates every six hours and leaves global installs alone."
                        } else {
                            "Tot and project agents won’t use Hapstack for new requests."
                        },
                        META,
                        c.secondary,
                    ).w_full().wrap()),
            )
            .child(toggle_pill(
                "settings-hapstack-toggle",
                "Enable Hapstack",
                s.host_prefs.hapstack,
                !can_write || busy,
                c,
                move |root: &mut S| write(root).toggle_hapstack(),
            )),
    );

    if let Some(info) = &s.hapstack {
        let status_text = match info.update.as_ref().and_then(|u| u.status.as_deref()) {
            Some("checking") => "Checking for updates…",
            Some("up_to_date") => "Up to date",
            Some("check_failed") => "Couldn’t check for updates",
            Some("incompatible") => "Newer version requires a newer Tot",
            _ => {
                if info.source.as_deref() == Some("app-managed") {
                    "Updated by Tot"
                } else {
                    "Bundled with Tot"
                }
            }
        };
        header_card = header_card.child(el().w_full().h(1.).fill(c.edge_soft)).child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(txt(status_text, META, c.secondary).grow(1.).min_w(0.).wrap().role("status"))
                .child(secondary_button(
                    "hapstack-check-now".into(),
                    if busy { "Checking…" } else { "Check now" },
                    false,
                    !can_write || busy,
                    c,
                    move |root: &mut S| write(root).trigger_hapstack_check(),
                ).min_w(98.)),
        );
        if let Some(usage) = &info.usage {
            let line = if usage.worker_count > 0 {
                format!(
                    "Supplied to {} project {}",
                    usage.worker_count,
                    if usage.worker_count == 1 { "worker" } else { "workers" }
                )
            } else {
                "No project worker has received Hapstack guidance yet.".into()
            };
            header_card = header_card.child(
                col().w_full().gap(2.)
                    .child(txt(&line, META, c.secondary).w_full().wrap())
                    .children(usage.last_version.as_deref().map(|version| {
                        txt(&format!("Last used by a worker · v{version}"), META, c.secondary).w_full().wrap()
                    })),
            );
        }
    }

    body = body.child(col().w_full().gap(8.)
        .child(collection_heading("Hapstack on this host", "A shared bundle of skills, playbooks, and engineering principles.", None, c))
        .child(settings_group(header_card, c, 10.)));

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
        let mut list = col().key("hapstack-list").w_full();
        if matched == 0 {
            list = list.child(col().w_full().gap(3.).px(14.).py(12.)
                .child(txt(if q.is_empty() { "Nothing in this category" } else { "No matches" }, LABEL, c.text))
                .child(txt(if q.is_empty() { "Select another category to browse the bundle." }
                    else { "Try a different term or clear the filter." }, META, c.secondary).wrap()));
        } else {
            for (index, item) in filtered.take(40).enumerate() {
                let heading = if item.title.is_empty() {
                    &item.name
                } else {
                    &item.title
                };
                let entry = col()
                    .w_full()
                    .px(16.)
                    .py(10.)
                    .gap(2.)
                    .child(txt(heading, LABEL, c.text).w_full().wrap())
                    .children((!item.description.is_empty()).then(||
                        txt(&item.description, META, c.secondary).w_full().wrap()));
                list = list.child(if index > 0 { entry.border_sides([1., 0., 0., 0.], c.edge_soft) } else { entry });
            }
        }
        let list = settings_group(list, c, 12.);

        body = body.child(
            col()
                .w_full()
                .gap(8.)
                .child(collection_heading("Bundle contents", "See the guidance available to workers, even when Hapstack is off.", None, c))
                .child(kind_row)
                .child(input_field(
                    "hapstack-search",
                    &s.hapstack_search,
                    "Filter bundle contents",
                    "Filter skills, playbooks, principles…",
                    c,
                    move |root: &mut S| &mut write(root).hapstack_search,
                ))
                .children((!q.is_empty() || matched > 40).then(|| {
                    let summary = if matched > 40 { format!("Showing 40 of {matched}. Narrow the filter to see a specific item.") }
                        else if matched == 1 { "1 match".to_owned() }
                        else { format!("{matched} matches") };
                    txt(&summary, META, c.secondary).w_full().wrap().role("status")
                }))
                .child(list),
        );
    }

    body
}
