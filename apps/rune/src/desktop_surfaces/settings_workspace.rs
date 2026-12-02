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

    // Add project card
    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(
                row()
                    .w_full()
                    .items_center()
                    .child(txt("ADD PROJECT", SECTION_TITLE, c.muted))
                    .child(el().grow(1.))
                    .child(secondary_button(
                        "projects-refresh".into(),
                        if busy { "Loading…" } else { "Refresh" },
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).request_projects_load(),
                    )),
            )
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(input_field(
                                "projects-add-root",
                                &s.project_add_root,
                                "Project folder path",
                                "/path/to/repository",
                                c,
                                move |root: &mut S| &mut write(root).project_add_root,
                            ))
                            .child(input_field(
                                "projects-add-title",
                                &s.project_add_title,
                                "Optional title",
                                "Optional display title",
                                c,
                                move |root: &mut S| &mut write(root).project_add_title,
                            ))
                            .child(primary_button(
                                "projects-add-submit",
                                "Add",
                                !can_manage || busy || s.project_add_root.text.trim().is_empty(),
                                c,
                                move |root: &mut S| write(root).submit_add_project(),
                            )),
                    ),
                c,
                10.,
            )),
    );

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
                let pid = project.id.clone();
                let pid_inspect = pid.clone();
                let pid_clean = pid.clone();
                let is_inspecting = s
                    .project_inspection
                    .as_ref()
                    .is_some_and(|insp| insp.project_id == project.id);
                let is_confirming_clean = s.project_confirm_clean_id.as_deref() == Some(pid.as_str());

                let mut card = col()
                    .key(format!("project-row-{}", project.id))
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
                                    .child(txt(&project.title, LABEL, c.text))
                                    .child(txt(&project.workspace_root, META, c.muted)),
                            )
                            .child(secondary_button(
                                format!("project-clean-{}", project.id),
                                "Clean storage",
                                false,
                                !can_manage || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).project_confirm_clean_id = Some(pid_clean.clone());
                                },
                            ))
                            .child(secondary_button(
                                format!("project-inspect-{}", project.id),
                                "Delete…",
                                is_inspecting,
                                !can_manage || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).inspect_project_for_delete(pid_inspect.clone());
                                },
                            )),
                    );

                if is_confirming_clean {
                    let pid_go = project.id.clone();
                    card = card.child(confirm_bar(
                        &format!("project-clean-confirm-{}", project.id),
                        "Clean stale worktrees and managed storage for this project?",
                        "Clean storage",
                        "Cancel",
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).project_confirm_clean_id = None,
                        move |root: &mut S| write(root).run_clean_project_storage(pid_go.clone()),
                    ));
                }

                if let Some(insp) = &s.project_inspection
                    && insp.project_id == project.id
                {
                    let matches_title = s.project_delete_confirm.text.trim() == insp.title.trim();
                    let pid_del = insp.project_id.clone();
                    let summary = format!(
                        "{} threads · {} archived · {} active work. Type \"{}\" to permanently delete from Tot.",
                        insp.threads, insp.archived_threads, insp.active_work, insp.title
                    );
                    card = card.child(well_box(
                        col()
                            .key(format!("project-delete-panel-{}", project.id))
                            .w_full()
                            .padding(10.)
                            .gap(8.)
                            .child(txt(&summary, META, c.text).w_full().wrap())
                            .child(
                                row()
                                    .w_full()
                                    .gap(8.)
                                    .items_center()
                                    .child(input_field(
                                        format!("project-delete-input-{}", project.id),
                                        &s.project_delete_confirm,
                                        "Confirm project title",
                                        &insp.title,
                                        c,
                                        move |root: &mut S| &mut write(root).project_delete_confirm,
                                    ))
                                    .child(secondary_button(
                                        format!("project-delete-cancel-{}", project.id),
                                        "Cancel",
                                        false,
                                        busy,
                                        c,
                                        move |root: &mut S| write(root).cancel_project_delete(),
                                    ))
                                    .child(danger_button(
                                        format!("project-delete-confirm-{}", project.id),
                                        "Delete project",
                                        !can_manage || busy || !matches_title || insp.active_work > 0,
                                        c,
                                        move |root: &mut S| {
                                            write(root).confirm_delete_project(pid_del.clone());
                                        },
                                    )),
                            ),
                        c,
                        8.,
                    ));
                }

                list = list.child(card_box(card, c, 10.));
            }
        }

        body = body.child(
            col()
                .w_full()
                .gap(8.)
                .child(txt("PROJECTS", SECTION_TITLE, c.muted))
                .child(list),
        );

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
                    .child(txt("T3 Code project import", LABEL, c.text).grow(1.))
                    .child(badge_pill(import_state, c.pill, c.secondary)),
            )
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
    } else if busy {
        body = body.child(txt("Loading projects…", BODY, c.secondary));
    }

    body
}

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

pub fn settings_personas_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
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

    // Create / Edit Persona form
    let editing_label = if s.persona_edit_previous_id.is_some() {
        "EDIT PERSONA"
    } else {
        "NEW PERSONA"
    };
    let form = card_box(
        col()
            .w_full()
            .padding(12.)
            .gap(8.)
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .child(input_field(
                        "persona-name-input",
                        &s.persona_name,
                        "Persona name",
                        "Display name (e.g. Inbox triage)",
                        c,
                        move |root: &mut S| &mut write(root).persona_name,
                    ))
                    .child(input_field(
                        "persona-id-input",
                        &s.persona_id,
                        "Slash command",
                        "command-slug",
                        c,
                        move |root: &mut S| &mut write(root).persona_id,
                    )),
            )
            .child(input_field(
                "persona-desc-input",
                &s.persona_description,
                "Short description",
                "What this persona helps with…",
                c,
                move |root: &mut S| &mut write(root).persona_description,
            ))
            .child(
                well_box(
                    text_input(&s.persona_instructions, BODY)
                        .key("persona-instructions-input")
                        .w_full()
                        .min_h(64.)
                        .px(10.)
                        .py(8.)
                        .color(c.text)
                        .label("Persona instructions")
                        .placeholder("Instructions for this persona…", c.muted)
                        .on_edit(move |root: &mut S| &mut write(root).persona_instructions),
                    c,
                    8.,
                )
                .w_full(),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .justify_end()
                    .child(secondary_button(
                        "persona-form-reset".into(),
                        "Clear",
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).reset_persona_form(),
                    ))
                    .child(primary_button(
                        "persona-form-save",
                        if s.persona_edit_previous_id.is_some() {
                            "Update persona"
                        } else {
                            "Save persona"
                        },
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
                    .child(txt(editing_label, SECTION_TITLE, c.muted))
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
                .child(txt("SAVED PERSONAS", SECTION_TITLE, c.muted))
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
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let can_edit = s.client.scopes().can_manage_limits;
    let busy = s.routines_load.is_pending() || s.mutation.is_pending();

    body = body.child(
        row()
            .w_full()
            .items_center()
            .child(txt("SCHEDULED ROUTINES", SECTION_TITLE, c.muted))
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

                let mut card = col()
                    .key(format!("routine-row-{}", routine.id))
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
                                            .child(txt(&routine.title, LABEL, c.text))
                                            .child(badge_pill(&owner_label, c.pill, c.secondary))
                                            .child(badge_pill(
                                                &routine.status,
                                                if is_paused { c.paused_bg } else { c.working_bg },
                                                if is_paused { c.paused } else { c.working },
                                            )),
                                    )
                                    .child(txt(&routine.prompt, META, c.secondary).w_full().wrap()),
                            )
                            .child(secondary_button(
                                format!("routine-toggle-{}", routine.id),
                                if is_paused { "Resume" } else { "Pause" },
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_routine_action(
                                        rid_toggle.clone(),
                                        if is_paused { "resume" } else { "pause" },
                                    );
                                },
                            ))
                            .child(secondary_button(
                                format!("routine-edit-{}", routine.id),
                                "Edit",
                                is_editing,
                                !can_edit || busy,
                                c,
                                move |root: &mut S| write(root).begin_routine_edit(r_edit.clone()),
                            ))
                            .child(secondary_button(
                                format!("routine-delete-{}", routine.id),
                                "Delete",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).routine_confirm_delete_id = Some(rid_del.clone());
                                },
                            )),
                    );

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
