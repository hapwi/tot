//! Workspace settings pages: Projects, Personas, Routines, and Hapstack.

use super::DesktopSurfacesState;
use super::models::HapstackKind;
use super::ui::{
    BODY, LABEL, META, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar, danger_button,
    external_url_button, input_field, primary_button, secondary_button, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{El, col, el, row, text_input};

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
        body = body.child(banner(
            "Adding, importing, cleaning, or deleting projects requires full control access on this Tot host.",
            false,
            c,
        ));
    }

    body = body.child(row().w_full().flex_wrap().gap(8.).items_center()
        .child(primary_button("projects-browse", "Choose project folder…", !can_manage || busy, c,
            move |root: &mut S| write(root).browse_project_folder(String::new())))
        .child(secondary_button("projects-refresh".into(), "Refresh", false, busy, c,
            move |root: &mut S| write(root).request_projects_load())));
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
                    .child(row().key(format!("project-row-{id}")).role("button").label(&project.title).expanded(open)
                        .focusable(true).cursor(rune::Cursor::Pointer).hover_fill(c.hover)
                        .w_full().min_h(48.).px(12.).py(6.).gap(10.).items_center()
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
                list = list.child(item.border_sides([0.,0.,1.,0.], c.edge_soft));
            }
            list = card_box(list.gap(0.), c, 10.);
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

        let mut import_card = col()
            .w_full()
            .padding(12.)
            .gap(8.)
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(txt("Project folders from T3 Code", LABEL, c.text).grow(1.))
                    .child(badge_pill(import_state, c.pill, c.secondary)),
            )
            .child(txt("Import repository names and folders from T3 Code on the hosting computer. Conversations stay in T3 Code.", META, c.secondary).wrap())
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(input_field(
                        "projects-import-endpoint",
                        &s.project_import_endpoint,
                        "T3 Code endpoint",
                        "http://127.0.0.1:3773/mcp",
                        c,
                        move |root: &mut S| &mut write(root).project_import_endpoint,
                    ))
                    .child(secondary_button(
                        "projects-import-connect".into(),
                        if can_import { "Reconnect" } else { "Connect" },
                        false,
                        !can_manage || busy,
                        c,
                        move |root: &mut S| write(root).connect_project_import(),
                    ))
                    .child(primary_button(
                        "projects-import-run",
                        "Import folders",
                        !can_manage || busy || !can_import,
                        c,
                        move |root: &mut S| write(root).run_project_import(),
                    )),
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
                .child(txt("IMPORT FROM T3 CODE", SECTION_TITLE, c.muted))
                .child(card_box(import_card, c, 10.)),
        );
        body = body.child(col().w_full().gap(8.)
            .child(txt("PROJECTS", SECTION_TITLE, c.muted)).child(list));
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
    let mut checkout = row().w_full().flex_wrap().gap(5.).items_center();
    for (key, name) in [("inherit","Inherit"), ("local","Checkout"), ("worktree","Worktree")] {
        let id = p.project_id.clone();
        checkout = checkout.child(secondary_button(format!("project-checkout-{key}"), name, p.checkout == key, busy, c,
            move |root| write(root).project_preferences(id.clone(), Some(serde_json::json!({"kind":"checkout","value":key})))));
    }
    let mut pull = row().w_full().flex_wrap().gap(5.).items_center();
    for (value, name) in [(None,"Inherit"), (Some(true),"On"), (Some(false),"Off")] {
        let id = p.project_id.clone();
        pull = pull.child(secondary_button(format!("project-pull-{name}"), name, p.pull == value, busy, c,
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
    col().w_full().padding(12.).gap(8.).child(identity)
        .child(txt("Default checkout", LABEL,c.text)).child(checkout)
        .child(txt("Automatically pull the default branch",LABEL,c.text)).child(pull)
        .child(txt("Project actions",LABEL,c.text)).child(actions)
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
        body = body.child(banner(
            "Creating, editing, or deleting personas requires settings:write access.",
            false,
            c,
        ));
    }

    let editing = s.persona_edit_previous_id.is_some();
    let editing_label = if editing { "Edit persona" } else { "New persona" };
    let labelled = |label: &str, field: El| {
        col().gap(5.).min_w(0.).child(txt(label, LABEL, c.text)).child(field.min_h(32.))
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
        col().w_full().gap(10.).child(name).child(command)
    } else {
        row().w_full().gap(12.).child(name.grow(1.)).child(command.grow(1.))
    };
    let form = card_box(
        col()
            .key("persona-editor")
            .w_full()
            .padding(14.)
            .gap(10.)
            .child(fields)
            .child(labelled("Description", well_box(text_input(&s.persona_description, BODY)
                .key("persona-desc-input").w_full().min_h(38.).px(10.).py(8.)
                .color(c.text).label("Short description")
                .placeholder("What should people use this persona for?", c.secondary)
                .on_edit(move |root: &mut S| &mut write(root).persona_description), c, 8.).w_full()))
            .child(labelled("Instructions", well_box(text_input(&s.persona_instructions, BODY)
                .key("persona-instructions-input").w_full().min_h(96.).px(10.).py(8.)
                .color(c.text).label("Persona instructions")
                .placeholder("Describe its role, goals, and how it should respond…", c.secondary)
                .on_edit(move |root: &mut S| &mut write(root).persona_instructions), c, 8.).w_full()))
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .justify_end()
                    .child(secondary_button(
                        "persona-form-reset".into(),
                        if editing { "Cancel edit" } else { "Clear" },
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).reset_persona_form(),
                    ))
                    .child(primary_button(
                        "persona-form-save",
                        if editing { "Update persona" } else { "Create persona" },
                        !can_write
                            || busy
                            || s.persona_name.text.trim().is_empty()
                            || s.persona_id.text.trim().is_empty(),
                        c,
                        move |root: &mut S| write(root).submit_persona_form(),
                    )),
            ),
        c,
        10.,
    );

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(
                row()
                    .w_full()
                    .items_center()
                    .child(txt(editing_label, LABEL, c.text).key("persona-editor-title"))
                    .child(el().grow(1.))
                    .child(secondary_button(
                        "personas-refresh".into(),
                        if busy { "Loading…" } else { "Refresh" },
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).request_personas_load(),
                    )),
            )
            .child(txt("Choose a command you can type after / in chat.", META, c.secondary).w_full().wrap())
            .child(form),
    );

    if let Some(snapshot) = &s.personas_data {
        let mut list = col().w_full().gap(8.);
        let custom: Vec<_> = snapshot
            .personas
            .iter()
            .filter(|p| !p.project_bot.unwrap_or(false))
            .collect();
        if custom.is_empty() {
            list = list.child(card_box(
                col()
                    .w_full()
                    .padding(14.)
                    .child(txt("No custom personas saved yet.", META, c.secondary)),
                c,
                10.,
            ));
        } else {
            for persona in custom {
                let pid = persona.id.clone();
                let confirming = s.persona_confirm_delete_id.as_deref() == Some(pid.as_str());
                let p_edit = (*persona).clone();
                let pid_del = pid.clone();
                let mut card = col()
                    .key(format!("persona-row-{}", persona.id))
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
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
                                            .child(txt(&persona.name, LABEL, c.text))
                                            .child(badge_pill(
                                                &format!("/{}", persona.id),
                                                c.pill,
                                                c.secondary,
                                            )),
                                    )
                                    .child(txt(&persona.description, META, c.secondary).w_full().wrap()),
                            )
                            .child(secondary_button(
                                format!("persona-edit-{}", persona.id),
                                "Edit",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| write(root).load_persona_for_edit(p_edit.clone()),
                            ))
                            .child(secondary_button(
                                format!("persona-delete-{}", persona.id),
                                "Delete",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).persona_confirm_delete_id = Some(pid_del.clone());
                                },
                            )),
                    );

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

                list = list.child(card_box(card, c, 10.));
            }
        }
        body = body.child(
            col()
                .w_full()
                .gap(8.)
                .child(txt("Saved personas", SECTION_TITLE, c.text))
                .child(list),
        );
    } else if busy {
        body = body.child(txt("Loading personas…", BODY, c.secondary));
    }

    body
}

// ---------------------------------------------------------------------------
// Routines
// ---------------------------------------------------------------------------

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

    body = body.child(
        row()
            .w_full()
            .items_center()
            .child(txt("Scheduled routines", SECTION_TITLE, c.text))
            .child(el().grow(1.))
            .child(secondary_button(
                "routines-refresh".into(),
                if busy { "Loading…" } else { "Refresh" },
                false,
                busy,
                c,
                move |root: &mut S| write(root).request_routines_load(true),
            )),
    );

    if let Some(snapshot) = &s.routines_data {
        if snapshot.owner.as_deref() != Some("tot") && snapshot.owner.is_some() {
            body = body.child(banner(
                "Update the Tot host to use Tot-owned routines. T3 scheduled tasks are separate.",
                true,
                c,
            ));
        }

        if snapshot.routines.is_empty() {
            body = body.child(card_box(
                col()
                    .w_full()
                    .padding(14.)
                    .gap(4.)
                    .child(txt("No routines yet", LABEL, c.text))
                    .child(txt(
                        "Ask Tot in chat to schedule one-time reminders or recurring briefings.",
                        META,
                        c.secondary,
                    )),
                c,
                10.,
            ));
        } else {
            let mut list = col().w_full().gap(8.);
            for routine in &snapshot.routines {
                let rid = routine.id.clone();
                let is_paused = routine.status == "paused";
                let is_editing = s.routine_editing_id.as_deref() == Some(rid.as_str());
                let is_confirming_del = s.routine_confirm_delete_id.as_deref() == Some(rid.as_str());

                let owner_label = routine
                    .act_as
                    .as_deref()
                    .map(|a| format!("/{a}"))
                    .or_else(|| routine.project_id.clone())
                    .unwrap_or_else(|| "Tot".into());

                let rid_toggle = rid.clone();
                let rid_del = rid.clone();
                let r_edit = routine.clone();

                let details = col().gap(3.).min_w(0.)
                    .child(txt(&routine.title, LABEL, c.text).wrap())
                    .child(row().gap(6.).flex_wrap().items_center()
                        .child(badge_pill(&owner_label, c.pill, c.secondary))
                        .child(badge_pill(
                            &routine.status,
                            if is_paused { c.paused_bg } else { c.working_bg },
                            if is_paused { c.paused } else { c.working },
                        )))
                    .child(txt(&routine.prompt, META, c.secondary).w_full().wrap());
                let actions = row().gap(6.).flex_wrap().items_center()
                    .child(secondary_button(
                        format!("routine-toggle-{}", routine.id),
                        if is_paused { "Resume" } else { "Pause" },
                        false, !can_write || busy, c,
                        move |root: &mut S| write(root).run_routine_action(
                            rid_toggle.clone(), if is_paused { "resume" } else { "pause" },
                        ),
                    ))
                    .child(secondary_button(
                        format!("routine-edit-{}", routine.id),
                        "Edit", is_editing, !can_edit || busy, c,
                        move |root: &mut S| write(root).begin_routine_edit(r_edit.clone()),
                    ))
                    .child(secondary_button(
                        format!("routine-delete-{}", routine.id),
                        "Delete", false, !can_write || busy, c,
                        move |root: &mut S| write(root).routine_confirm_delete_id = Some(rid_del.clone()),
                    ));
                let head = if narrow {
                    col().w_full().gap(10.).child(details.w_full()).child(actions)
                } else {
                    row().w_full().gap(12.).items_center().child(details.grow(1.)).child(actions)
                };
                let mut card = col().key(format!("routine-row-{}", routine.id))
                    .w_full().padding(14.).gap(8.).child(head);

                let mut meta = Vec::new();
                if let Some(last) = &routine.last_run_status {
                    meta.push(format!("Last run: {last}"));
                }
                if let Some(next) = &routine.next_run_at {
                    meta.push(format!("Next: {next}"));
                }
                if !meta.is_empty() {
                    card = card.child(txt(&meta.join(" · "), META, c.muted));
                }

                if is_editing {
                    let rid_save = routine.id.clone();
                    card = card.child(well_box(
                        col()
                            .w_full()
                            .padding(10.)
                            .gap(8.)
                            .child(input_field(
                                format!("routine-edit-title-{}", routine.id),
                                &s.routine_edit_title,
                                "Routine title",
                                "Title",
                                c,
                                move |root: &mut S| &mut write(root).routine_edit_title,
                            ))
                            .child(input_field(
                                format!("routine-edit-prompt-{}", routine.id),
                                &s.routine_edit_prompt,
                                "Routine prompt",
                                "Prompt",
                                c,
                                move |root: &mut S| &mut write(root).routine_edit_prompt,
                            ))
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
                                        "Save",
                                        !can_edit || busy,
                                        c,
                                        move |root: &mut S| {
                                            write(root).save_routine_edit(rid_save.clone());
                                        },
                                    )),
                            ),
                        c,
                        8.,
                    ));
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

                list = list.child(card_box(card, c, 10.));
            }
            body = body.child(list);
        }
    } else if busy {
        body = body.child(txt("Loading routines…", BODY, c.secondary));
    }

    body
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
                            .child(txt("Hapstack", LABEL, c.text))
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
                        "Pinned engineering workflows for project workers. Ordinary chat doesn’t run a workflow.",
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
                .child(txt(status_text, META, c.secondary).grow(1.))
                .child(secondary_button(
                    "hapstack-check-now".into(),
                    if busy { "Checking…" } else { "Check now" },
                    false,
                    !can_write || busy,
                    c,
                    move |root: &mut S| write(root).trigger_hapstack_check(),
                )),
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
        let mut kind_row = row().w_full().gap(6.).items_center();
        for (kind, label, key) in [
            (HapstackKind::Skills, "Skills", "hapstack-kind-skills"),
            (HapstackKind::Playbooks, "Playbooks", "hapstack-kind-playbooks"),
            (HapstackKind::Principles, "Principles", "hapstack-kind-principles"),
        ] {
            kind_row = kind_row.child(secondary_button(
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
                .child(txt("IN THIS BUNDLE", SECTION_TITLE, c.muted))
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
