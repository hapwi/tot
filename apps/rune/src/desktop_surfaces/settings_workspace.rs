//! Workspace settings pages: Projects, Personas, Routines, and Hapstack.

use super::DesktopSurfacesState;
use super::models::HapstackKind;
use super::ui::{
    BODY, LABEL, META, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar, danger_button,
    external_url_button, input_field, inset_control, neutral_focus, primary_button, secondary_button, segment,
    segment_track, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{Cursor, El, col, el, icon, row, text_input};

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
    let refresh_label = "Refresh projects";

    if !can_manage {
        body = body.child(super::ui::permission_note(
            "Adding, importing, cleaning, or deleting projects requires full control on this host.",
            c,
        ));
    }

    body = body.child(row().w_full().flex_wrap().gap(8.).items_center()
        .child(primary_button("projects-browse", "Choose project folder…", !can_manage || busy, c,
            move |root: &mut S| write(root).browse_project_folder(String::new())))
        .child(secondary_button("projects-group".into(), "Group repositories…", s.group_members.is_some(), !can_manage || busy, c,
            move |root: &mut S| {
                let state = write(root);
                state.group_members = state.group_members.is_none().then(Default::default);
            }))
        .child(inset_control(
            el().key("projects-refresh").size(34., 34.).center().radius(7.).continuous_corners(),
            false, busy, c,
        )
            .role("button").label(refresh_label).help(refresh_label).focusable(true).disabled(busy)
            .cursor(if busy { Cursor::Default } else { Cursor::Pointer })
            .child(icon(&crate::hugeicons::REFRESH, 16.).color(if busy { c.muted } else { c.text }))
            .on_press(move |root: &mut S| write(root).request_projects_load())));
    if let Some(dir) = &s.project_folders {
        let mut picker = col().w_full().padding(12.).gap(8.)
            .child(txt(&format!("Choose a folder on {}", dir.machine), LABEL, c.text))
            .child(row().w_full().items_center().gap(8.)
                .child(input_field("projects-add-root", &s.project_add_root, "Folder location", "Enter a folder path", c,
                    move |root: &mut S| &mut write(root).project_add_root))
                .child(secondary_button("project-folder-go".into(), "Go", false, busy, c, move |root: &mut S| {
                    let state = write(root);
                    state.browse_project_folder(state.project_add_root.text.clone());
                })))
            .child(input_field("projects-folder-search", &s.project_folder_filter, "Filter folders", "Find a folder here…", c,
                move |root: &mut S| &mut write(root).project_folder_filter));
        let filter = s.project_folder_filter.text.trim().to_lowercase();
        let mut folders = col().w_full().max_h(218.).scroll(rune::ScrollSpec { stick_bottom: false });
        if let Some(parent) = dir.parent.clone() {
            folders = folders.child(secondary_button("project-folder-up".into(), "↑ Parent folder", false, busy, c,
                move |root: &mut S| write(root).browse_project_folder(parent.clone())));
        }
        for folder in dir.folders.iter().filter(|f| f.name.to_lowercase().contains(&filter)) {
            let path = folder.path.clone();
            folders = folders.child(row().w_full().min_h(32.).items_center().px(8.).gap(8.)
                .key(format!("project-folder/{path}")).role("button").label(&folder.name).focusable(true)
                .hover_fill(c.well_hover).cursor(rune::Cursor::Pointer).disabled(busy)
                .child(txt(&folder.name, BODY, c.text).grow(1.).min_w(0.).truncate())
                .child(txt(if folder.repository { "Git repository  ›" } else { "›" }, META, c.secondary))
                .on_press(move |root: &mut S| write(root).browse_project_folder(path.clone())));
        }
        let selected = dir.path.clone();
        picker = picker.child(well_box(folders, c, 8.)).child(input_field("projects-add-title", &s.project_add_title,
            "Project name", "Use the folder name", c, move |root: &mut S| &mut write(root).project_add_title))
            .child(row().w_full().gap(8.).justify_end()
                .child(secondary_button("projects-folder-cancel".into(), "Cancel", false, busy, c, move |root: &mut S| write(root).project_folders = None))
                .child(primary_button("projects-add-submit", "Add this folder", busy || !can_manage || s.project_add_root.text != selected, c,
                    move |root: &mut S| write(root).submit_add_project())));
        body = body.child(card_box(picker, c, 10.));
    }
    if let Some(snapshot) = &s.projects_data {
        if let Some(err) = &snapshot.error {
            body = body.child(banner(err, true, c));
        }

        if let Some(selected) = &s.group_members {
            let mut picker = col().w_full().padding(12.).gap(8.)
                .child(input_field("group-name", &s.group_name, "Group name", "e.g. Storefront and API", c,
                    move |root: &mut S| &mut write(root).group_name))
                .child(txt("Repositories for one worker.", META, c.secondary));
            let mut choices = col().w_full().max_h(220.).scroll(rune::ScrollSpec { stick_bottom: false });
            for project in snapshot.projects.iter().filter(|p| !p.id.starts_with("tot-group:")) {
                let id = project.id.clone();
                let checked = selected.contains(&id);
                choices = choices.child(row().w_full().px(8.).py(4.).gap(8.).items_center()
                    .child(crate::workspace_view::identity_mark(&project.title, marks.get(&id).and_then(Option::as_ref), None, 22., c))
                    .child(txt(&project.title, BODY, c.text).grow(1.).min_w(0.).truncate())
                    .child(toggle_pill(format!("group-repo-{id}"), &project.title, checked, !can_manage || busy, c,
                        move |root: &mut S| if let Some(set) = &mut write(root).group_members {
                            if !set.remove(&id) { set.insert(id.clone()); }
                        })));
            }
            picker = picker.child(well_box(choices, c, 8.)).child(primary_button("create-group", "Create group",
                !can_manage || busy || s.group_name.text.trim().is_empty() || !(2..=32).contains(&selected.len()), c,
                move |root: &mut S| write(root).submit_group()));
            body = body.child(card_box(picker, c, 10.));
        }
        // Project list
        let mut list = col().w_full().gap(8.);
        if snapshot.projects.is_empty() {
            list = list.child(card_box(
                col()
                    .w_full()
                    .padding(14.)
                    .child(txt("No projects registered on this host yet.", META, c.secondary)),
                c,
                10.,
            ));
        } else {
            for project in &snapshot.projects {
                let id = project.id.clone();
                let open = s.project_detail.as_ref() == Some(&id);
                let mut item = col().w_full().min_w(0.)
                    .child(super::ui::neutral_focus(row(), c).key(format!("project-row-{id}")).role("button").label(&project.title).expanded(open)
                        .focusable(true).cursor(rune::Cursor::Pointer).hover_fill(c.hover).focus_fill(c.hover)
                        .radius(8.).continuous_corners()
                        .w_full().min_h(48.).px(10.).py(6.).gap(10.).items_center()
                        .child(crate::workspace_view::identity_mark(&project.title, marks.get(&id).and_then(Option::as_ref), None, 24., c))
                        .child(col().grow(1.).min_w(0.).gap(2.)
                            .child(txt(&project.title, LABEL, c.text).truncate())
                            .child(txt(&project.workspace_root, META, c.muted).truncate()))
                        .child(rune::icon(if open { &crate::icons::CHEVRON_DOWN } else { &crate::icons::CHEVRON_RIGHT }, 12.).color(c.muted))
                        .on_press(move |root: &mut S| {
                            let s = write(root);
                            s.project_detail = (!open).then(|| id.clone());
                            s.project_profile = None;
                            if !open { s.project_preferences(id.clone(), None); }
                            s.storage_report = None;
                            s.storage_selection.clear();
                        }));
                if open {
                    if let Some(p) = s.project_profile.as_ref().filter(|p| p.project_id == project.id) {
                        item = item.child(profile_editor(s, p, write, c, busy || !can_manage));
                    }
                    let storage = project.id.clone();
                    let remove = project.id.clone();
                    item = item.child(row().w_full().flex_wrap().px(12.).pb(8.).gap(8.)
                        .child(secondary_button(format!("project-clean-{storage}"), "Review storage…", false, !can_manage || busy, c,
                            move |root: &mut S| write(root).review_project_storage(storage.clone(), true)))
                        .child(secondary_button(format!("project-inspect-{remove}"), "Remove project…", false, !can_manage || busy, c,
                            move |root: &mut S| write(root).inspect_project_for_delete(remove.clone()))));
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
                        item = item.child(well_box(review, c, 8.));
                    }
                }
                // Rows round their hover like the sidebar's, inset from the card's corners;
                // an open project keeps its settings in one quiet rounded group.
                let item = if open { item.radius(9.).continuous_corners().fill(c.well_hover.alpha(0.35)).pb(4.) } else { item };
                list = list.child(item);
            }
            list = card_box(list.gap(2.).padding(4.), c, 12.);
        }

        body = body.child(col().w_full().gap(8.)
            .child(txt("Registered projects", SECTION_TITLE, c.text).role("heading").level(2))
            .child(list));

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
                    .child(txt("Repository source", LABEL, c.text).grow(1.).min_w(0.).wrap())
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
                    ).min_w(170.))
                    .child(row().gap(8.).items_center()
                    .child(secondary_button(
                        "projects-import-connect".into(),
                        if can_import { "Reconnect" } else { "Connect" },
                        false,
                        !can_manage || busy,
                        c,
                        move |root: &mut S| write(root).connect_project_import(),
                    ).min_w(94.))
                    .child(primary_button(
                        "projects-import-run",
                        "Import folders",
                        !can_manage || busy || !can_import,
                        c,
                        move |root: &mut S| write(root).run_project_import(),
                    ))),
            );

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
                    .child(txt("Approve T3 Code access in your browser:", META, c.secondary).grow(1.))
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
                .child(txt("Import from T3 Code", SECTION_TITLE, c.text))
                .child(card_box(import_card, c, 10.)),
        );
    } else if busy {
        body = body.child(txt("Loading projects…", BODY, c.secondary));
    }

    body
}

// ---------------------------------------------------------------------------
fn profile_editor<S: 'static>(s: &DesktopSurfacesState, p: &super::models::ProjectProfile,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, busy: bool) -> El {
    let id = p.project_id.clone();
    let identity = col().w_full().gap(5.)
        .child(txt("Project name", LABEL, c.text))
        .child(input_field("project-profile-title", &s.profile_title, "Project name", "Display name", c, move |root| &mut write(root).profile_title))
        .child(txt("Repository icon", LABEL, c.text))
        .child(input_field("project-profile-icon", &s.profile_icon, "Repository icon", "Automatic, or a path such as public/icon.png", c, move |root| &mut write(root).profile_icon))
        .child(row().justify_end().child(secondary_button("project-profile-save".into(), "Save identity", false,
            busy || s.profile_title.text.trim().is_empty() || (s.profile_title.text == p.title && s.profile_icon.text == p.icon), c, move |root| {
                let s = write(root);
                s.project_preferences(id.clone(), Some(serde_json::json!({"kind":"identity","title":s.profile_title.text,"icon":s.profile_icon.text})));
            })));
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
                .child(txt(&action.command,META,c.secondary).wrap_anywhere()))
            .child(secondary_button(format!("remove-action-{aid}"), "Remove action", false, busy, c,
                move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"removeAction","id":aid}))))));
    }
    let add = p.project_id.clone();
    let inherit = p.project_id.clone();
    actions = actions.child(input_field("project-action-name", &s.action_name, "Action name", "Action name, e.g. Run tests", c, move |root| &mut write(root).action_name))
        .child(input_field("project-action-command", &s.action_command, "Action command", "Command, e.g. npm test", c, move |root| &mut write(root).action_command))
        .child(row().w_full().flex_wrap().gap(6.)
            .child(secondary_button("project-action-add".into(),"Add action",false,busy || s.action_name.text.trim().is_empty() || s.action_command.text.trim().is_empty(),c,
                move |root| { let s = write(root); s.project_preferences(add.clone(), Some(serde_json::json!({"kind":"addAction","name":s.action_name.text,"command":s.action_command.text}))); }))
            .child(secondary_button("project-actions-inherit".into(),"Use host actions",false,busy,c,move |root| write(root).project_preferences(inherit.clone(),Some(serde_json::json!({"kind":"inheritActions"}))))));
    let section = |title: &str, control: El| col().w_full().gap(6.).items_start().child(txt(title, LABEL, c.text)).child(control);
    col().w_full().px(12.).pt(4.).pb(12.).gap(16.).child(identity)
        .child(section("Default checkout", checkout))
        .child(section("Automatically pull the default branch", pull))
        .child(section("Project actions", actions))
}

pub(super) fn remove_dialog<S: 'static>(s: &DesktopSurfacesState, insp: &super::models::ProjectInspection,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors) -> El {
    let id = insp.project_id.clone();
    let busy = s.mutation.is_pending();
    let mut dialog = col().key(format!("project-delete-panel-{id}")).role("dialog")
        .label("Remove project").w_full().max_w(428.).padding(22.).gap(12.)
        .child(txt(&format!("Remove {} from Tot?", insp.title), LABEL, c.text).wrap_anywhere())
        .child(txt(&format!("This removes the registration, {} threads and {} archived threads. Your folder stays on disk.", insp.threads, insp.archived_threads), BODY, c.secondary).wrap())
        .child(txt(&insp.workspace_root, META, c.muted).wrap_anywhere());
    if insp.active_work > 0 {
        dialog = dialog.child(banner("Stop the active work before removing this project.", false, c));
    }
    dialog = dialog.child(txt("Enter the project name to confirm", META, c.secondary))
        .child(input_field(format!("project-delete-input-{id}"), &s.project_delete_confirm, "Confirm project name", &insp.title, c,
            move |root: &mut S| &mut write(root).project_delete_confirm))
        .child(row().w_full().justify_end().gap(8.)
            .child(secondary_button(format!("project-delete-cancel-{id}"), "Cancel", false, busy, c,
                move |root: &mut S| write(root).cancel_project_delete()))
            .child(danger_button(format!("project-delete-confirm-{id}"), "Remove project",
                busy || !s.scopes().can_manage_limits || insp.active_work > 0 || s.project_delete_confirm.text != insp.title,
                c, move |root: &mut S| write(root).confirm_delete_project(id.clone()))));
    col().w_full().h_full().padding(16.).center().fill(c.well).child(card_box(dialog, c, 12.))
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
    // The form shows on request, while editing, or when there is nothing to list yet.
    let form_open = s.persona_form_open || editing.is_some() || custom.is_empty();

    let mut actions = row().gap(8.).items_center().child(secondary_button(
            "personas-refresh".into(),
            if busy { "Refreshing…" } else { "Refresh" },
            false,
            busy,
            c,
            move |root: &mut S| write(root).request_personas_load(),
        ).min_w(96.));
    if !form_open {
        actions = actions.child(primary_button("persona-new", "New persona", !can_write || busy, c,
            move |root: &mut S| {
                let state = write(root);
                state.reset_persona_form();
                state.persona_form_open = true;
            }));
    }
    body = body.child(row().w_full().flex_wrap().gap(8.).items_center().justify_between()
        .child(txt("Saved personas", SECTION_TITLE, c.text).role("heading").level(2))
        .child(actions));

    let form = form_open.then(|| persona_form(s, write, c, narrow, busy, can_write));
    if editing.is_none() && let Some(form) = form.clone() {
        body = body.child(form);
    }

    if s.personas_data.is_some() {
        if !custom.is_empty() {
            let mut list = col().w_full().gap(8.);
            for persona in custom {
                if editing.as_deref() == Some(persona.id.as_str()) {
                    if let Some(form) = form.clone() {
                        list = list.child(form);
                    }
                    continue;
                }
                list = list.child(persona_card(s, write, persona, c, narrow, busy, can_write));
            }
            body = body.child(list);
        }
    } else if busy {
        body = body.child(txt("Loading personas…", BODY, c.secondary));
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
    let labelled = |label: &str, field: El| {
        col().gap(6.).min_w(0.).child(txt(label, LABEL, c.text)).child(field.min_h(34.))
    };
    let name = labelled("Display name", input_field(
        "persona-name-input", &s.persona_name, "Persona name", "Inbox triage", c,
        move |root: &mut S| &mut write(root).persona_name,
    ));
    let command = labelled("Slash command", input_field(
        "persona-id-input", &s.persona_id, "Slash command", "inbox-triage", c,
        move |root: &mut S| &mut write(root).persona_id,
    ));
    let fields = if narrow {
        col().w_full().gap(12.).child(name).child(command)
    } else {
        row().w_full().gap(12.).child(name.grow(1.)).child(command.grow(1.))
    };
    card_box(
        col()
            .key("persona-editor")
            .w_full()
            .padding(16.)
            .gap(14.)
            .child(col().gap(2.)
                .child(txt(if editing { "Edit persona" } else { "New persona" }, LABEL, c.text).key("persona-editor-title"))
                .child(txt("Call it in chat by typing / and its command.", META, c.secondary).w_full().wrap()))
            .child(fields)
            .child(labelled("Description", well_box(text_input(&s.persona_description, BODY)
                .key("persona-desc-input").w_full().min_h(38.).px(10.).py(8.)
                .color(c.text).label("Short description")
                .placeholder("What should people use this persona for?", c.muted)
                .on_edit(move |root: &mut S| &mut write(root).persona_description), c, 8.).w_full()))
            .child(labelled("Instructions", well_box(text_input(&s.persona_instructions, BODY)
                .key("persona-instructions-input").w_full().min_h(120.).px(10.).py(8.)
                .color(c.text).label("Persona instructions")
                .placeholder("Describe its role, goals, and how it should respond…", c.muted)
                .on_edit(move |root: &mut S| &mut write(root).persona_instructions), c, 8.).w_full()))
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .justify_end()
                    .child(secondary_button(
                        "persona-form-reset".into(),
                        "Cancel",
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).reset_persona_form(),
                    ))
                    .child(primary_button(
                        "persona-form-save",
                        if editing { "Save changes" } else { "Create persona" },
                        !can_write
                            || busy
                            || s.persona_name.text.trim().is_empty()
                            || s.persona_id.text.trim().is_empty(),
                        c,
                        move |root: &mut S| write(root).submit_persona_form(),
                    )),
            ),
        c,
        12.,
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
        .child(txt(&format!("/{}", persona.id), META, c.muted).max_lines(1));
    let mut details = col().grow(1.).shrink().min_w(0.).gap(3.).child(title);
    if !persona.description.trim().is_empty() {
        details = details.child(txt(&persona.description, META, c.secondary).w_full().wrap().max_lines(2));
    }
    let actions = row().gap(6.).items_center()
        .child(secondary_button(
            format!("persona-edit-{}", persona.id), "Edit", false, !can_write || busy, c,
            move |root: &mut S| write(root).load_persona_for_edit(p_edit.clone()),
        ))
        .child(secondary_button(
            format!("persona-delete-{}", persona.id), "Delete", confirming, !can_write || busy, c,
            move |root: &mut S| write(root).persona_confirm_delete_id = Some(pid_del.clone()),
        ));
    let head = if narrow {
        col().w_full().gap(10.)
            .child(row().w_full().gap(12.).items_start().child(mark).child(details))
            .child(actions)
    } else {
        row().w_full().gap(12.).items_start().child(mark).child(details).child(actions)
    };
    let mut card = col().key(format!("persona-row-{}", persona.id)).w_full().padding(14.).gap(10.).child(head);
    if confirming {
        let pid_go = persona.id.clone();
        card = card.child(confirm_bar(
            &format!("persona-delete-confirm-{}", persona.id),
            &format!("Delete persona \"{}\"? This cannot be undone.", persona.name),
            "Delete",
            "Cancel",
            true,
            busy,
            c,
            move |root: &mut S| write(root).persona_confirm_delete_id = None,
            move |root: &mut S| write(root).confirm_delete_persona(pid_go.clone()),
        ));
    }
    card_box(card, c, 12.)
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
        "once" => "Once".into(),
        "interval" => {
            let ms = schedule.get("everyMs")?.as_u64()?;
            let mins = ms / 60_000;
            match mins {
                0 => "Every minute".into(),
                m if m % 1_440 == 0 => if m == 1_440 { "Every day".into() } else { format!("Every {} days", m / 1_440) },
                m if m % 60 == 0 => if m == 60 { "Every hour".into() } else { format!("Every {} hours", m / 60) },
                m => format!("Every {m} min"),
            }
        }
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
        "event" => {
            let event = schedule.get("event").and_then(|v| v.as_str()).unwrap_or("event");
            format!("On {}", event.replace(['-', '_'], " "))
        }
        "provider_reset" => "After a usage reset".into(),
        _ => return None,
    })
}

fn run_outcome(status: &str) -> Option<(&'static str, bool)> {
    Some(match status {
        "succeeded" => ("Last run succeeded", false),
        "failed" => ("Last run failed", true),
        "cancelled" => ("Last run cancelled", false),
        "skipped" => ("Last run skipped", false),
        "running" | "pending" => ("Running now", false),
        "unconfirmed" => ("Last run unconfirmed", true),
        _ => return None,
    })
}

fn routine_action_button<S: 'static>(
    key: String,
    label: &str,
    expanded: Option<bool>,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let prominent = expanded.is_none();
    let fg = if disabled {
        c.muted
    } else if prominent || expanded == Some(true) {
        c.text
    } else {
        c.secondary
    };
    let mut button = neutral_focus(row(), c)
        .key(key)
        .role("button")
        .label(label)
        .focusable(true)
        .disabled(disabled)
        .min_w(if prominent { 80. } else { 64. })
        .min_h(40.)
        .px(12.)
        .items_center()
        .justify_center()
        .radius(8.)
        .continuous_corners()
        .child(txt(label, if prominent { LABEL } else { META }, fg));
    if let Some(expanded) = expanded {
        button = button.expanded(expanded);
        if expanded {
            button = button.fill(c.pill);
        }
    } else {
        button = button.fill(if disabled { c.well } else { c.pill })
            .border(1., if disabled { c.edge_soft } else { c.edge_top });
    }
    if disabled {
        button
    } else {
        button.cursor(Cursor::Pointer)
            .hover_fill(if prominent { c.raised } else { c.pill })
            .press_fill(c.well_hover)
            .on_press(on_press)
    }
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
    let busy = s.routines_load.is_pending() || s.mutation.is_pending();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);

    body = body.child(
        row()
            .w_full()
            .items_center()
            .child(txt("Scheduled routines", SECTION_TITLE, c.text))
            .child(el().grow(1.))
            .child(secondary_button(
                "routines-refresh".into(),
                if busy { "Refreshing…" } else { "Refresh" },
                false,
                busy,
                c,
                move |root: &mut S| write(root).request_routines_load(true),
            ).min_w(96.)),
    );

    let Some(snapshot) = &s.routines_data else {
        if busy {
            body = body.child(txt("Loading routines…", BODY, c.secondary));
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
        return body.child(card_box(
            col()
                .w_full()
                .padding(16.)
                .child(txt("No routines yet", LABEL, c.secondary)),
            c,
            12.,
        ));
    }

    let mut list = col().w_full().gap(8.);
    for routine in &snapshot.routines {
        let rid = routine.id.clone();
        let is_paused = routine.enabled == Some(false) || routine.status == "paused";
        let is_editing = s.routine_editing_id.as_deref() == Some(rid.as_str());
        let is_confirming_del = s.routine_confirm_delete_id.as_deref() == Some(rid.as_str());

        let owner = routine
            .act_as
            .as_deref()
            .map(|a| format!("/{a}"))
            .or_else(|| routine.project_id.clone())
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

        // One quiet line of facts: schedule, owner, next run, last outcome.
        let mut facts = row().w_full().flex_wrap().gap(6.).items_center();
        let mut parts: Vec<(String, Option<String>, bool)> = Vec::new();
        if let Some(when) = schedule_summary(routine.schedule.as_ref()) {
            parts.push((when, routine.time_zone.clone(), false));
        }
        parts.push((owner, None, false));
        if !is_paused && let Some(next) = routine.next_run_at.as_deref() {
            if let Some(when) = relative(next, now) {
                parts.push((format!("Next {when}"), Some(next.to_owned()), false));
            }
        } else if !is_paused && routine.next_run_at.is_none() {
            parts.push(("Next run pending".into(), None, false));
        }
        if let Some((outcome, warn)) = routine.last_run_status.as_deref().and_then(run_outcome) {
            let ago = routine.last_run_at.as_deref().and_then(|at| relative(at, now));
            let text = ago.map_or_else(|| outcome.to_owned(), |ago| format!("{outcome} {ago}"));
            parts.push((text, routine.last_run_at.clone(), warn));
        }
        for (i, (part, help, warn)) in parts.into_iter().enumerate() {
            if i > 0 {
                facts = facts.child(txt("·", META, c.muted));
            }
            let mut node = txt(&part, META, if warn { c.waiting } else { c.muted }).max_lines(1);
            if let Some(help) = help {
                node = node.help(help);
            }
            facts = facts.child(node);
        }

        let mut details = col().grow(1.).shrink().min_w(0.).gap(4.).child(title).child(facts);
        if !is_editing && !routine.prompt.trim().is_empty() {
            details = details.child(
                txt(&routine.prompt, META, c.secondary).w_full().wrap().max_lines(2).mt(2.).help(routine.prompt.clone()),
            );
        }

        let actions = row().gap(8.).items_center()
            .child(routine_action_button(
                format!("routine-toggle-{}", routine.id),
                if is_paused { "Resume" } else { "Pause" },
                None, !can_write || busy, c,
                move |root: &mut S| write(root).run_routine_action(
                    rid_toggle.clone(), if is_paused { "resume" } else { "pause" },
                ),
            ))
            .child(routine_action_button(
                format!("routine-edit-{}", routine.id),
                "Edit", Some(is_editing), !can_edit || busy || is_editing, c,
                move |root: &mut S| write(root).begin_routine_edit(r_edit.clone()),
            ))
            .child(routine_action_button(
                format!("routine-delete-{}", routine.id),
                "Delete", Some(is_confirming_del), !can_write || busy, c,
                move |root: &mut S| write(root).routine_confirm_delete_id = Some(rid_del.clone()),
            ));
        let head = if narrow {
            col().w_full().gap(12.).child(details.w_full())
                .child(actions.w_full().flex_wrap().justify_end())
        } else {
            row().w_full().flex_wrap().gap(12.).items_center().justify_end()
                .child(details.w(240.).min_w(240.)).child(actions)
        };
        let mut card = col().key(format!("routine-row-{}", routine.id))
            .w_full().padding(16.).gap(12.).child(head);

        if is_editing {
            let rid_save = routine.id.clone();
            let field = |label: &str, input: El| col().w_full().gap(6.).child(txt(label, LABEL, c.text)).child(input);
            card = card.child(
                col()
                    .w_full()
                    .gap(12.)
                    .pt(12.)
                    .border_sides([1., 0., 0., 0.], c.edge_soft)
                    .child(field("Title", input_field(
                        format!("routine-edit-title-{}", routine.id),
                        &s.routine_edit_title,
                        "Routine title",
                        "Title",
                        c,
                        move |root: &mut S| &mut write(root).routine_edit_title,
                    )))
                    .child(field("Prompt", well_box(text_input(&s.routine_edit_prompt, BODY)
                        .key(format!("routine-edit-prompt-{}", routine.id))
                        .w_full().min_h(120.).px(10.).py(8.)
                        .color(c.text).label("Routine prompt")
                        .placeholder("What should Tot do each time?", c.muted)
                        .on_edit(move |root: &mut S| &mut write(root).routine_edit_prompt), c, 8.).w_full()))
                    .child(txt("Change the schedule by asking Tot in chat.", META, c.muted).wrap())
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
                            .justify_end()
                            .child(secondary_button(
                                format!("routine-edit-cancel-{}", routine.id),
                                "Cancel",
                                false,
                                busy,
                                c,
                                move |root: &mut S| write(root).routine_editing_id = None,
                            ))
                            .child(primary_button(
                                format!("routine-edit-save-{}", routine.id),
                                "Save changes",
                                !can_edit || busy || s.routine_edit_title.text.trim().is_empty()
                                    || s.routine_edit_prompt.text.trim().is_empty(),
                                c,
                                move |root: &mut S| {
                                    write(root).save_routine_edit(rid_save.clone());
                                },
                            )),
                    ),
            );
        }

        if is_confirming_del {
            let rid_go = routine.id.clone();
            card = card.child(confirm_bar(
                &format!("routine-delete-confirm-{}", routine.id),
                &format!("Delete routine \"{}\"? This cannot be undone.", routine.title),
                "Delete",
                "Cancel",
                true,
                busy,
                c,
                move |root: &mut S| write(root).routine_confirm_delete_id = None,
                move |root: &mut S| write(root).run_routine_action(rid_go.clone(), "delete"),
            ));
        }

        list = list.child(card_box(card, c, 12.));
    }
    body.child(list)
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
                            .child(txt("Engineering workflow", LABEL, c.text))
                            .child(badge_pill(
                                s.hapstack
                                    .as_ref()
                                    .and_then(|h| h.version.as_deref())
                                    .map(|v| format!("v{v}"))
                                    .as_deref()
                                    .unwrap_or("Bundled"),
                                c.pill,
                                c.secondary,
                            )),
                    )
                    .child(txt(
                        "Engineering workflows for project workers.",
                        META,
                        c.secondary,
                    ).w_full().wrap()),
            )
            .child(toggle_pill(
                "settings-hapstack-toggle",
                "Enable Hapstack",
                s.host_prefs.hapstack,
                !can_write,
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
            header_card = header_card.child(txt(&line, META, c.muted));
        }
    }

    body = body.child(card_box(header_card, c, 10.));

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
        let filtered: Vec<_> = items
            .iter()
            .filter(|item| {
                q.is_empty()
                    || format!("{} {} {}", item.title, item.name, item.description)
                        .to_ascii_lowercase()
                        .contains(&q)
            })
            .collect();

        let mut list = col().w_full().gap(6.);
        if filtered.is_empty() {
            list = list.child(txt("No matching items in this bundle.", META, c.muted));
        } else {
            for item in filtered.iter().take(40) {
                let heading = if item.title.is_empty() {
                    &item.name
                } else {
                    &item.title
                };
                list = list.child(card_box(
                    col()
                        .w_full()
                        .padding(10.)
                        .gap(2.)
                        .child(txt(heading, LABEL, c.text))
                        .child(txt(&item.description, META, c.secondary).w_full().wrap()),
                    c,
                    8.,
                ));
            }
        }

        body = body.child(
            col()
                .w_full()
                .gap(8.)
                .child(txt("Bundle contents", SECTION_TITLE, c.text))
                .child(kind_row)
                .child(input_field(
                    "hapstack-search",
                    &s.hapstack_search,
                    "Filter bundle contents",
                    "Filter skills, playbooks, principles…",
                    c,
                    move |root: &mut S| &mut write(root).hapstack_search,
                ))
                .child(list),
        );
    }

    body
}
