//! Personal settings pages: General, Appearance, and Memory.

use super::DesktopSurfacesState;
use super::models::{AppearanceTarget, MemoryViewTab, valid_bot_name, valid_owner_name};
use super::ui::{
    BODY, LABEL, META, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar, input_field,
    primary_button, secondary_button, toggle_pill, txt, well_box,
};
use crate::appearance::{AppearanceMode, ThemeColors, bundled_themes};
use rune::{Cursor, El, col, el, row, text_input};

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

pub fn settings_appearance_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write_host = s.client.scopes().can_write_settings;
    let effective = s.appearance.effective();

    let mut target_row = row().w_full().gap(8.).items_center();
    target_row = target_row
        .child(secondary_button(
            "appearance-target-host".into(),
            "Host & synced",
            s.appearance_target == AppearanceTarget::Host && !s.appearance.has_device_override(),
            !can_write_host,
            c,
            move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Host),
        ))
        .child(secondary_button(
            "appearance-target-device".into(),
            "This device only",
            s.appearance_target == AppearanceTarget::Device || s.appearance.has_device_override(),
            false,
            c,
            move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Device),
        ));
    if s.appearance.has_device_override() {
        target_row = target_row.child(secondary_button(
            "appearance-reset-device".into(),
            "Use host theme",
            false,
            false,
            c,
            move |root: &mut S| write(root).clear_device_override(),
        ));
    }

    let target_caption = if !can_write_host {
        "Read-only host connection: theme changes save for this device only."
    } else if s.appearance_target == AppearanceTarget::Device || s.appearance.has_device_override()
    {
        "Device override active: changes stay on this device without overwriting your host."
    } else {
        "Changes save to your Tot host and sync across connected clients."
    };

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("SCOPE", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(target_row)
                    .child(txt(target_caption, META, c.secondary).w_full().wrap()),
                c,
                10.,
            )),
    );

    let mut modes = row().w_full().gap(8.);
    for mode in AppearanceMode::ALL {
        let selected = effective.mode == mode;
        modes = modes.child(
            row()
                .key(format!("appearance-mode-{}", mode.as_wire()))
                .grow(1.)
                .h(36.)
                .px(12.)
                .items_center()
                .justify_center()
                .radius(9.)
                .continuous_corners()
                .fill(if selected { c.active } else { c.card })
                .hover_fill(if selected { c.active } else { c.hover })
                .border_gradient(
                    1.,
                    if selected { c.edge_top } else { c.edge_soft },
                    if selected { c.accent } else { c.edge },
                )
                .role("button")
                .label(format!("{} mode", mode.label()))
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child(txt(
                    mode.label(),
                    LABEL,
                    if selected { c.text } else { c.secondary },
                ))
                .on_press(move |root: &mut S| {
                    write(root).apply_appearance_change(Some(mode), None, None);
                }),
        );
    }

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("MODE", SECTION_TITLE, c.muted))
            .child(modes),
    );

    let mut list = col().w_full().gap(8.);
    for theme in bundled_themes() {
        let light_selected = effective.palettes.light == theme.id;
        let dark_selected = effective.palettes.dark == theme.id;
        let both_selected = light_selected && dark_selected;
        let id_both = theme.id.clone();
        let id_light = theme.id.clone();
        let id_dark = theme.id.clone();

        let swatch_pair = |colors: &crate::appearance::AppThemeColors| {
            row()
                .h(20.)
                .px(4.)
                .gap(3.)
                .items_center()
                .radius(6.)
                .continuous_corners()
                .fill(colors.canvas)
                .border(1., colors.border)
                .child(el().size(9., 9.).radius(3.).fill(colors.sidebar))
                .child(el().size(9., 9.).radius(3.).fill(colors.surface))
                .child(el().size(9., 9.).radius(3.).fill(colors.message_action))
        };

        let theme_row = card_box(
            row()
                .key(format!("theme-row-{}", theme.id))
                .w_full()
                .px(12.)
                .py(10.)
                .gap(10.)
                .items_center()
                .child(swatch_pair(&theme.light))
                .child(swatch_pair(&theme.dark))
                .child(
                    txt(
                        &theme.label,
                        LABEL,
                        if light_selected || dark_selected {
                            c.text
                        } else {
                            c.secondary
                        },
                    )
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
                )
                .child(secondary_button(
                    format!("theme-both-{}", theme.id),
                    "Both",
                    both_selected,
                    false,
                    c,
                    move |root: &mut S| {
                        write(root).apply_appearance_change(None, Some(&id_both), Some(&id_both));
                    },
                ))
                .child(secondary_button(
                    format!("theme-light-{}", theme.id),
                    "Light",
                    light_selected,
                    false,
                    c,
                    move |root: &mut S| {
                        write(root).apply_appearance_change(None, Some(&id_light), None);
                    },
                ))
                .child(secondary_button(
                    format!("theme-dark-{}", theme.id),
                    "Dark",
                    dark_selected,
                    false,
                    c,
                    move |root: &mut S| {
                        write(root).apply_appearance_change(None, None, Some(&id_dark));
                    },
                )),
            c,
            10.,
        );
        list = list.child(theme_row);
    }

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("THEMES", SECTION_TITLE, c.muted))
            .child(txt(
                "Choose a theme for both modes, or pick Light and Dark palettes independently.",
                META,
                c.secondary,
            ))
            .child(list),
    );

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("MOTION", SECTION_TITLE, c.muted))
            .child(card_box(
                row()
                    .w_full()
                    .px(12.)
                    .py(10.)
                    .gap(10.)
                    .items_center()
                    .child(
                        col()
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .gap(2.)
                            .child(txt("Animate the marble", LABEL, c.text))
                            .child(txt(
                                "Follows your system’s reduced motion setting.",
                                META,
                                c.secondary,
                            )),
                    )
                    .child(toggle_pill(
                        "settings-motion-toggle",
                        "Animate the marble",
                        s.host_prefs.motion,
                        !can_write_host,
                        c,
                        move |root: &mut S| write(root).toggle_motion(),
                    )),
                c,
                10.,
            )),
    );

    body
}

// ---------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------

pub fn settings_general_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write = s.client.scopes().can_write_settings;

    if !can_write {
        body = body.child(banner(
            "Host settings are read-only on this connection (settings:write scope required). You can still customize Appearance for this device.",
            false,
            c,
        ));
    }

    let owner_row = row()
        .w_full()
        .gap(10.)
        .items_center()
        .child(
            col()
                .w(150.)
                .gap(2.)
                .child(txt("Your name", LABEL, c.text))
                .child(txt("What Tot calls you.", META, c.secondary)),
        )
        .child(input_field(
            "settings-owner-name",
            &s.owner_name_edit,
            "Your name",
            "Your name",
            c,
            move |root: &mut S| &mut write(root).owner_name_edit,
        ))
        .child(primary_button(
            "settings-save-owner-name",
            "Save",
            !can_write || !valid_owner_name(&s.owner_name_edit.text),
            c,
            move |root: &mut S| write(root).save_owner_name_edit(),
        ));

    let nickname_row = row()
        .w_full()
        .gap(10.)
        .items_center()
        .child(
            col()
                .w(150.)
                .gap(2.)
                .child(txt("Assistant name", LABEL, c.text))
                .child(txt("Up to 32 characters.", META, c.secondary)),
        )
        .child(input_field(
            "settings-nickname",
            &s.nickname_edit,
            "Assistant name",
            "Tot",
            c,
            move |root: &mut S| &mut write(root).nickname_edit,
        ))
        .child(primary_button(
            "settings-save-nickname",
            "Save",
            !can_write || !valid_bot_name(&s.nickname_edit.text),
            c,
            move |root: &mut S| write(root).save_nickname_edit(),
        ));

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("IDENTITY", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(12.)
                    .child(owner_row)
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(nickname_row),
                c,
                10.,
            )),
    );

    let toggle_row = |title: &str,
                      desc: &str,
                      key: &'static str,
                      checked: bool,
                      on_press: fn(&mut DesktopSurfacesState)| {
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
                    .child(txt(title, LABEL, c.text))
                    .child(txt(desc, META, c.secondary).w_full().wrap()),
            )
            .child(toggle_pill(
                key,
                title,
                checked,
                !can_write,
                c,
                move |root: &mut S| on_press(write(root)),
            ))
    };

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("CONVERSATION", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(12.)
                    .child(toggle_row(
                        "Detailed replies",
                        "Include extra context and reasoning in Tot’s replies.",
                        "settings-detailed-replies",
                        s.host_prefs.detailed_replies,
                        DesktopSurfacesState::toggle_detailed_replies,
                    ))
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(toggle_row(
                        "Progress updates",
                        "Share intermediate status while background work runs.",
                        "settings-progress-updates",
                        s.host_prefs.progress_updates,
                        DesktopSurfacesState::toggle_progress_updates,
                    ))
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(toggle_row(
                        "Suggest my next message",
                        "Show a likely follow-up prompt in an empty composer.",
                        "settings-prompt-suggestions",
                        s.host_prefs.prompt_suggestions,
                        DesktopSurfacesState::toggle_prompt_suggestions,
                    )),
                c,
                10.,
            )),
    );

    let instructions_len = s.instructions_edit.text.chars().count();
    let instructions_valid = instructions_len <= 6000;
    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("CUSTOM INSTRUCTIONS", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(10.)
                    .child(
                        well_box(
                            text_input(&s.instructions_edit, BODY)
                                .key("settings-instructions")
                                .w_full()
                                .min_h(80.)
                                .px(10.)
                                .py(8.)
                                .color(c.text)
                                .label("Custom instructions")
                                .placeholder(
                                    "Add guidance Tot should remember across chats…",
                                    c.muted,
                                )
                                .on_edit(move |root: &mut S| &mut write(root).instructions_edit),
                            c,
                            8.,
                        )
                        .w_full(),
                    )
                    .child(
                        row()
                            .w_full()
                            .items_center()
                            .child(txt(
                                &format!("{instructions_len} / 6000 characters"),
                                META,
                                if instructions_valid { c.muted } else { c.error },
                            ))
                            .child(el().grow(1.))
                            .child(primary_button(
                                "settings-save-instructions",
                                "Save instructions",
                                !can_write || !instructions_valid,
                                c,
                                move |root: &mut S| write(root).save_instructions_edit(),
                            )),
                    ),
                c,
                10.,
            )),
    );

    body
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

pub fn settings_memory_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.memory_load.is_pending() || s.mutation.is_pending();

    let mut view_row = row().w_full().gap(6.).items_center();
    for view_tab in [
        MemoryViewTab::Current,
        MemoryViewTab::Review,
        MemoryViewTab::History,
    ] {
        view_row = view_row.child(secondary_button(
            format!("memory-view-{}", view_tab.as_wire()),
            view_tab.label(),
            s.memory_view == view_tab,
            false,
            c,
            move |root: &mut S| write(root).set_memory_view(view_tab),
        ));
    }
    view_row = view_row.child(el().grow(1.)).child(secondary_button(
        "memory-refresh".into(),
        if busy { "Loading…" } else { "Refresh" },
        false,
        busy,
        c,
        move |root: &mut S| write(root).request_memory_load(),
    ));

    let search_row = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(input_field(
            "memory-search",
            &s.memory_search,
            "Search memories",
            "Search remembered facts and notes…",
            c,
            move |root: &mut S| &mut write(root).memory_search,
        ))
        .child(secondary_button(
            "memory-search-go".into(),
            "Filter",
            false,
            busy,
            c,
            move |root: &mut S| write(root).apply_memory_search(),
        ));

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(view_row)
            .child(search_row),
    );

    if let Some(page_data) = &s.memory_data {
        if !page_data.scopes.is_empty() {
            let mut scope_row = row().w_full().gap(6.).items_center();
            scope_row = scope_row.child(secondary_button(
                "memory-scope-all".into(),
                "All",
                s.memory_scope.is_empty(),
                false,
                c,
                move |root: &mut S| write(root).set_memory_scope(String::new()),
            ));
            for scope_opt in page_data.scopes.iter().take(6) {
                let id = scope_opt.id.clone();
                let selected = s.memory_scope == scope_opt.id;
                scope_row = scope_row.child(secondary_button(
                    format!("memory-scope-{}", scope_opt.id),
                    &scope_opt.title,
                    selected,
                    false,
                    c,
                    move |root: &mut S| write(root).set_memory_scope(id.clone()),
                ));
            }
            body = body.child(scope_row);
        }

        if page_data.entries.is_empty() {
            let empty_msg = match s.memory_view {
                MemoryViewTab::Current => "No current memories here.",
                MemoryViewTab::Review => {
                    "All caught up. Conflicting facts and project memories older than 90 days appear here."
                }
                MemoryViewTab::History => {
                    "Earlier versions, archived facts and work notes appear here."
                }
            };
            body = body.child(card_box(
                col()
                    .w_full()
                    .padding(14.)
                    .child(txt(empty_msg, META, c.secondary).w_full().wrap()),
                c,
                10.,
            ));
        } else {
            let mut list = col().w_full().gap(8.);
            for entry in &page_data.entries {
                let stable_id = entry.stable_id();
                let is_editing = s.memory_editing_id.as_deref() == Some(stable_id.as_str());
                let is_confirming_forget =
                    s.memory_confirm_forget_id.as_deref() == Some(stable_id.as_str());
                let proposal = entry.status == "proposal";
                let inactive = matches!(
                    entry.status.as_str(),
                    "archived" | "completed" | "cancelled"
                );

                let mut item = col()
                    .key(format!("memory-entry-{stable_id}"))
                    .w_full()
                    .padding(12.)
                    .gap(8.);

                if proposal {
                    if let Some(curr) = &entry.current_value {
                        item = item.child(well_box(
                            col()
                                .w_full()
                                .padding(8.)
                                .gap(4.)
                                .child(txt("Currently remembered", META, c.muted))
                                .child(txt(curr, BODY, c.text).w_full().wrap()),
                            c,
                            8.,
                        ));
                    }
                    item = item.child(txt("Suggested change", META, c.muted));
                }

                if is_editing {
                    let entry_save = entry.clone();
                    item = item.child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(input_field(
                                format!("memory-edit-input-{stable_id}"),
                                &s.memory_edit_draft,
                                "Memory text",
                                "Edit memory…",
                                c,
                                move |root: &mut S| &mut write(root).memory_edit_draft,
                            ))
                            .child(primary_button(
                                format!("memory-edit-save-{stable_id}"),
                                "Save",
                                !can_write || busy || s.memory_edit_draft.text.trim().is_empty(),
                                c,
                                move |root: &mut S| write(root).save_memory_edit(entry_save.clone()),
                            ))
                            .child(secondary_button(
                                format!("memory-edit-cancel-{stable_id}"),
                                "Cancel",
                                false,
                                false,
                                c,
                                move |root: &mut S| write(root).cancel_memory_edit(),
                            )),
                    );
                } else {
                    item = item.child(txt(&entry.value, BODY, c.text).w_full().wrap());
                }

                let mut meta_row = row().w_full().gap(6.).items_center();
                if let Some(cat) = &entry.category {
                    meta_row = meta_row.child(badge_pill(cat, c.pill, c.secondary));
                }
                if !entry.status.is_empty() {
                    meta_row = meta_row.child(badge_pill(&entry.status, c.pill, c.muted));
                }
                if let Some(date) = &entry.date {
                    meta_row = meta_row.child(txt(date, META, c.muted));
                }
                item = item.child(meta_row);

                if is_confirming_forget {
                    let entry_forget = entry.clone();
                    item = item.child(confirm_bar(
                        &format!("memory-forget-{stable_id}"),
                        "Forget this memory permanently? This cannot be undone.",
                        "Forget",
                        "Cancel",
                        true,
                        busy,
                        c,
                        move |root: &mut S| write(root).memory_confirm_forget_id = None,
                        move |root: &mut S| {
                            write(root).run_memory_mutation(entry_forget.clone(), "forget", None);
                        },
                    ));
                } else {
                    let mut actions = row().w_full().gap(6.).items_center();
                    if proposal {
                        let e1 = entry.clone();
                        let e2 = entry.clone();
                        actions = actions
                            .child(secondary_button(
                                format!("memory-accept-{stable_id}"),
                                "Use suggestion",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(e1.clone(), "accept", None);
                                },
                            ))
                            .child(secondary_button(
                                format!("memory-dismiss-{stable_id}"),
                                "Keep current",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(e2.clone(), "dismiss", None);
                                },
                            ));
                    } else if s.memory_view == MemoryViewTab::History {
                        if inactive {
                            let e_restore = entry.clone();
                            actions = actions.child(secondary_button(
                                format!("memory-restore-{stable_id}"),
                                "Restore",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(
                                        e_restore.clone(),
                                        "restore",
                                        None,
                                    );
                                },
                            ));
                        }
                        if inactive || entry.status == "note" {
                            let id_forget = stable_id.clone();
                            actions = actions.child(secondary_button(
                                format!("memory-forget-{stable_id}"),
                                "Forget",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).memory_confirm_forget_id = Some(id_forget.clone());
                                },
                            ));
                        }
                    } else {
                        if s.memory_view == MemoryViewTab::Review {
                            let e_confirm = entry.clone();
                            actions = actions.child(secondary_button(
                                format!("memory-confirm-{stable_id}"),
                                "Still current",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(
                                        e_confirm.clone(),
                                        "confirm",
                                        None,
                                    );
                                },
                            ));
                        }
                        if !is_editing {
                            let id_edit = stable_id.clone();
                            let val_edit = entry.value.clone();
                            actions = actions.child(secondary_button(
                                format!("memory-edit-{stable_id}"),
                                "Edit",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).begin_memory_edit(id_edit.clone(), val_edit.clone());
                                },
                            ));
                        }
                        if entry.category.as_deref() == Some("commitment") && entry.status == "open"
                        {
                            let e_complete = entry.clone();
                            actions = actions.child(secondary_button(
                                format!("memory-complete-{stable_id}"),
                                "Mark complete",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(
                                        e_complete.clone(),
                                        "complete",
                                        None,
                                    );
                                },
                            ));
                        }
                        let e_archive = entry.clone();
                        let id_forget = stable_id.clone();
                        actions = actions
                            .child(secondary_button(
                                format!("memory-archive-{stable_id}"),
                                "Archive",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_memory_mutation(
                                        e_archive.clone(),
                                        "archive",
                                        None,
                                    );
                                },
                            ))
                            .child(secondary_button(
                                format!("memory-forget-{stable_id}"),
                                "Forget",
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).memory_confirm_forget_id = Some(id_forget.clone());
                                },
                            ));
                    }
                    item = item.child(actions);
                }

                list = list.child(card_box(item, c, 10.));
            }
            body = body.child(list);

            // Pagination controls if needed.
            let page_size = page_data.page_size.max(1);
            let total_pages = page_data.total.div_ceil(page_size);
            if total_pages > 1 {
                let page_idx = s.memory_page;
                body = body.child(
                    row()
                        .w_full()
                        .gap(8.)
                        .items_center()
                        .child(txt(
                            &format!("Page {} of {total_pages} ({} total)", page_idx + 1, page_data.total),
                            META,
                            c.muted,
                        ))
                        .child(el().grow(1.))
                        .child(secondary_button(
                            "memory-page-prev".into(),
                            "Previous",
                            false,
                            busy || page_idx == 0,
                            c,
                            move |root: &mut S| write(root).step_memory_page(-1),
                        ))
                        .child(secondary_button(
                            "memory-page-next".into(),
                            "Next",
                            false,
                            busy || page_idx + 1 >= total_pages,
                            c,
                            move |root: &mut S| write(root).step_memory_page(1),
                        )),
                );
            }
        }
    } else if busy {
        body = body.child(txt("Loading memories…", BODY, c.secondary));
    }

    body
}
