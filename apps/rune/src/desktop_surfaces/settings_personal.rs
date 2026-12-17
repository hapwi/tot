//! Personal settings pages: General, Appearance, and Memory.

use super::DesktopSurfacesState;
use super::models::{AppearanceTarget, MemoryViewTab, valid_bot_name, valid_owner_name};
use super::ui::{
    BODY, LABEL, META, SETTINGS_HEADING, badge_pill, settings_group, confirm_bar, input_field,
    preference_row, primary_button, secondary_button, segment, segment_track, toggle_pill, txt,
    well_box,
};
use crate::appearance::{AppearanceMode, ThemeColors, bundled_themes};
use rune::{El, col, el, row, text_input};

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

    #[cfg(not(target_os = "ios"))]
    {
        let interface = s.appearance.uses_inter();
        let thread = s.appearance.thread_uses_inter();
        let mut rows = col().w_full();
        for (key, title, preview, inter, is_thread) in [
            ("appearance-font", "Interface font", "Menus, buttons and labels", interface, false),
            ("appearance-thread-font", "Thread font", "Messages and composer", thread, true),
        ] {
            let mut choices = segment_track(key, c).label(title);
            for (use_inter, name) in [(false, "OpenMono"), (true, "Inter")] {
                choices = choices.child(
                    segment(
                        format!("{key}-{name}"), name, inter == use_inter, false, c,
                        move |root: &mut S| {
                            let state = write(root);
                            state.settings_error = if is_thread {
                                state.appearance.set_thread_inter(use_inter)
                            } else {
                                state.appearance.set_inter(use_inter)
                            }.err();
                        },
                    )
                    .label(format!("{title}: {name}"))
                    .press_on_return()
                    .w(88.),
                );
            }
            let family = rune::Family::Named(if inter { "Inter" } else { "OpenMono, Inter" });
            if is_thread {
                rows = rows.child(el().w_full().h(1.).fill(c.edge_soft));
            }
            rows = rows.child(
                row().key(format!("{key}-row")).w_full().flex_wrap()
                    .px(12.).py(10.).gap(10.).items_center()
                    .child(
                        col().grow(1.).min_w(168.).gap(3.)
                            .child(txt(title, LABEL, c.text))
                            .child(txt(preview, BODY.family(family), c.secondary)
                                .key(format!("{key}-preview")).w_full().wrap()),
                    )
                    .child(choices),
            );
        }
        body = body.child(
            col().w_full().gap(8.)
                .child(
                    row().w_full().flex_wrap().items_center().gap(8.)
                        .child(txt("Typography", SETTINGS_HEADING, c.text).grow(1.))
                        .child(secondary_button(
                            "appearance-font-reset".into(), "Reset fonts", false, interface && !thread, c,
                            move |root: &mut S| {
                                let state = write(root);
                                state.settings_error = state.appearance.reset_fonts().err();
                            },
                        ).help("Restore Inter for the interface and OpenMono for threads.")),
                )
                .child(settings_group(rows, c, 10.))
                .child(txt("Saved on this computer. Code always uses OpenMono.", META, c.secondary)
                    .w_full().wrap()),
        );
    }

    let device = s.appearance_target == AppearanceTarget::Device || s.appearance.has_device_override();
    let mut target_row = row().w_full().flex_wrap().gap(8.).items_center().child(
        segment_track("appearance-target", c)
            .child(segment(
                "appearance-target-host".into(),
                "Sync with host",
                !device,
                !can_write_host,
                c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Host),
            ))
            .child(segment(
                "appearance-target-device".into(),
                "This device only",
                device,
                false,
                c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Device),
            )),
    );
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

    body = body.child(col().w_full().gap(8.)
        .child(txt("Theme location", SETTINGS_HEADING, c.text))
        .child(target_row));

    let mut modes = segment_track("appearance-mode", c).w_full();
    for mode in AppearanceMode::ALL {
        modes = modes.child(
            segment(
                format!("appearance-mode-{}", mode.as_wire()),
                mode.label(),
                effective.mode == mode,
                false,
                c,
                move |root: &mut S| write(root).apply_appearance_change(Some(mode), None, None),
            )
            .grow(1.)
            .h(32.)
            .label(format!("{} mode", mode.label())),
        );
    }

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("Color mode", SETTINGS_HEADING, c.text))
            .child(modes),
    );

    let mut list = col().w_full();
    for (index, theme) in bundled_themes().iter().enumerate() {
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

        let name_and_swatches = row().grow(1.).min_w(150.).gap(8.).items_center()
            .child(swatch_pair(&theme.light))
            .child(swatch_pair(&theme.dark))
            .child(txt(
                &theme.label, LABEL,
                if light_selected || dark_selected { c.text } else { c.secondary },
            ).key("theme-name").grow(1.).min_w(0.).wrap());
        let theme_row = row()
                .key(format!("theme-row-{}", theme.id))
                .w_full().flex_wrap()
                .px(12.)
                .py(10.)
                .gap(10.)
                .items_center()
                .child(name_and_swatches)
                .child(
                    segment_track(format!("theme-palettes-{}", theme.id), c)
                        .label(format!("{} palettes", theme.label))
                        .child(segment(
                            format!("theme-both-{}", theme.id),
                            "Both",
                            both_selected,
                            false,
                            c,
                            move |root: &mut S| {
                                write(root).apply_appearance_change(None, Some(&id_both), Some(&id_both));
                            },
                        ))
                        .child(segment(
                            format!("theme-light-{}", theme.id),
                            "Light",
                            light_selected && !both_selected,
                            false,
                            c,
                            move |root: &mut S| {
                                write(root).apply_appearance_change(None, Some(&id_light), None);
                            },
                        ))
                        .child(segment(
                            format!("theme-dark-{}", theme.id),
                            "Dark",
                            dark_selected && !both_selected,
                            false,
                            c,
                            move |root: &mut S| {
                                write(root).apply_appearance_change(None, None, Some(&id_dark));
                            },
                        )),
                );
        if index > 0 {
            list = list.child(el().w_full().h(1.).fill(c.edge_soft));
        }
        list = list.child(theme_row);
    }

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("Themes", SETTINGS_HEADING, c.text))
            .child(settings_group(list, c, 10.)),
    );

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("Motion", SETTINGS_HEADING, c.text))
            .child(settings_group(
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
                            .child(txt("Animate the Tot orb", LABEL, c.text))
                            .child(txt(
                                "Follows your system’s reduced motion setting.",
                                META,
                                c.secondary,
                            ).w_full().wrap()),
                    )
                    .child(toggle_pill(
                        "settings-motion-toggle",
                        "Animate the Tot orb",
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

#[cfg(not(target_os = "ios"))]
pub(super) struct DictationSettings {
    directory: Option<std::path::PathBuf>,
    installed: bool,
    repair: bool,
    legacy: bool,
    cleanup: bool,
}

#[cfg(not(target_os = "ios"))]
impl DictationSettings {
    pub(super) fn load() -> Self {
        match crate::dictation::local::directory() {
            Ok(path) => Self::at(path),
            Err(_) => Self { directory: None, installed: false, repair: false, legacy: false, cleanup: false },
        }
    }

    pub(super) fn at(path: std::path::PathBuf) -> Self {
        Self {
            installed: crate::dictation::model::installed(&path),
            repair: crate::dictation::model::needs_repair(&path),
            legacy: crate::dictation::local::asset_status(&path).is_ok(),
            cleanup: crate::dictation::local::cleanup_enabled(&path),
            directory: Some(path),
        }
    }
}

#[cfg(not(target_os = "ios"))]
fn dictation_preference<S: 'static>(
    state: &DictationSettings,
    download: &crate::dictation::model::Download,
    record_audio: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let status = if download.active() {
        format!("Downloading Parakeet… {}%", download.percent)
    } else if state.repair {
        "Parakeet couldn’t open. Repair downloads a new copy (731 MB).".into()
    } else if state.installed {
        "Parakeet Unified English is ready. Dictation runs on this device.".into()
    } else if state.legacy {
        "Whisper is installed. Download Parakeet for live English dictation (731 MB).".into()
    } else {
        "Download Parakeet for live English dictation (731 MB). Dictation runs on this device.".into()
    };
    let mut content = col().gap(9.).w_full()
        .child(txt(&status, BODY, c.text).wrap());
    if let Some(error) = &download.error {
        content = content.child(txt(error, META, c.error).wrap());
    }
    if !state.installed || state.repair || download.active() {
        let action = secondary_button(
            "settings-dictation-download".into(),
            if download.active() { "Cancel download" } else if state.repair { "Repair model" } else { "Download model" },
            false, state.directory.is_none(), c, move |root: &mut S| {
                let s = write(root);
                if s.speech_download.active() { s.speech_download.cancel(); }
                else { s.speech_download.start(s.update_check_waker.clone()); }
            },
        );
        content = content.child(action);
    }
    content
        .child(preference_row(
            "Record audio for models",
            "On supported models, finishing a recording uploads it to your Tot host as a draft attachment. Send it to share tone and pacing. Other models use local dictation.",
            toggle_pill("settings-record-audio", "Record audio for models", record_audio,
                state.directory.is_none(), c, move |root: &mut S| {
                    let s = write(root);
                    if let Some(dir) = s.dictation_settings.as_ref().and_then(|setting| setting.directory.as_ref()) {
                        let result = crate::dictation::local::set_flag(dir, "record-audio", !s.record_audio);
                        if result.is_ok() { s.record_audio = !s.record_audio; }
                        s.settings_error = result.err();
                    }
                }),
            narrow, c,
        ))
        .child(preference_row(
            "Remove filler words",
            "Remove pauses like “um” and “uh” throughout English dictation when you finish.",
            toggle_pill("settings-dictation-cleanup", "Remove filler words", state.cleanup,
                state.directory.is_none(), c, move |root: &mut S| {
                    let s = write(root);
                    if let Some(setting) = &mut s.dictation_settings
                        && let Some(dir) = &setting.directory
                    {
                        let enabled = !setting.cleanup;
                        let result = crate::dictation::local::set_cleanup(dir, enabled);
                        if result.is_ok() {
                            setting.cleanup = enabled;
                        }
                        s.settings_error = result.err();
                    }
                }),
            narrow, c,
        ))
}

pub fn settings_general_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    narrow: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;

    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view host settings, but not change them. You can still change settings that only affect this device.",
            c,
        ));
    }

    let field_control = |input: El, save: El| {
        let group = row().gap(8.).items_center().child(input).child(save);
        if narrow { group.w_full() } else { group.w(232.) }
    };
    let owner = preference_row(
        "Your name",
        "What Tot calls you.",
        field_control(
            input_field(
                "settings-owner-name", &s.owner_name_edit, "Your name", "Your name", c,
                move |root: &mut S| &mut write(root).owner_name_edit,
            ),
            secondary_button(
                "settings-save-owner-name".into(), "Save", false,
                !can_write || !valid_owner_name(&s.owner_name_edit.text)
                    || s.owner_name_edit.text.trim() == s.owner_name_saved.as_deref().unwrap_or("").trim(),
                c,
                move |root: &mut S| write(root).save_owner_name_edit(),
            ),
        ),
        narrow,
        c,
    );
    let nickname = preference_row(
        "Assistant name",
        "Shown in the main chat.",
        field_control(
            input_field(
                "settings-nickname", &s.nickname_edit, "Assistant name", "Tot", c,
                move |root: &mut S| &mut write(root).nickname_edit,
            ),
            secondary_button(
                "settings-save-nickname".into(), "Save", false,
                !can_write || !valid_bot_name(&s.nickname_edit.text)
                    || s.nickname_edit.text.trim() == s.host_prefs.nickname.trim(),
                c,
                move |root: &mut S| write(root).save_nickname_edit(),
            ),
        ),
        narrow,
        c,
    );
    let separator = || el().w_full().h(1.).fill(c.edge_soft);
    let group = |title: &str, rows: Vec<El>| {
        let mut card = col().w_full().padding(14.).gap(13.);
        for (i, item) in rows.into_iter().enumerate() {
            if i != 0 { card = card.child(separator()); }
            card = card.child(item);
        }
        col().w_full().gap(8.)
            .child(txt(title, SETTINGS_HEADING, c.text))
            .child(settings_group(card, c, 10.))
    };
    body = body.child(group("Identity", vec![owner, nickname]));

    let toggle_row = |title: &str, desc: &str, key: &'static str, checked: bool,
                      on_press: fn(&mut DesktopSurfacesState)| {
        preference_row(
            title, desc,
            toggle_pill(key, title, checked, !can_write, c, move |root: &mut S| on_press(write(root))),
            false,
            c,
        )
    };
    body = body.child(group("Conversation", vec![
        toggle_row(
            "Detailed replies", "Include extra context and reasoning in Tot’s replies.",
            "settings-detailed-replies", s.host_prefs.detailed_replies, DesktopSurfacesState::toggle_detailed_replies,
        ),
        toggle_row(
            "Progress updates", "Share intermediate status while background work runs.",
            "settings-progress-updates", s.host_prefs.progress_updates, DesktopSurfacesState::toggle_progress_updates,
        ),
        toggle_row(
            "Suggested replies", "Press Tab to insert a suggested follow-up in an empty composer. Escape dismisses it.",
            "settings-prompt-suggestions", s.host_prefs.prompt_suggestions, DesktopSurfacesState::toggle_prompt_suggestions,
        ),
    ]));

    #[cfg(not(target_os = "ios"))]
    if let Some(dictation) = &s.dictation_settings {
        body = body.child(group("Dictation", vec![dictation_preference(dictation, &s.speech_download, s.record_audio, write, c, narrow)]));
    }

    let instructions_len = s.instructions_edit.text.chars().count();
    let instructions_valid = instructions_len <= 6000;
    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("Custom instructions", SETTINGS_HEADING, c.text))
            .child(settings_group(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(10.)
                    .child(
                        well_box(
                            super::ui::neutral_focus(text_input(&s.instructions_edit, BODY), c)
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

    let mut views = segment_track("memory-view", c).flex_wrap();
    for view_tab in [
        MemoryViewTab::Current,
        MemoryViewTab::Review,
        MemoryViewTab::History,
    ] {
        views = views.child(segment(
            format!("memory-view-{}", view_tab.as_wire()),
            view_tab.label(),
            s.memory_view == view_tab,
            false,
            c,
            move |root: &mut S| write(root).set_memory_view(view_tab),
        ));
    }
    let view_row = row().w_full().flex_wrap().gap(8.).items_center().justify_between()
        .child(views).child(super::ui::refresh_button(
            "memory-refresh", "Refresh memory", busy, c,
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
            let mut scope_row = row().w_full().flex_wrap().gap(6.).items_center();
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
                MemoryViewTab::Review => "All caught up.",
                MemoryViewTab::History => "No history yet."
            };
            body = body.child(settings_group(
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

                let mut meta_row = row().w_full().flex_wrap().gap(6.).items_center();
                if let Some(cat) = &entry.category {
                    meta_row = meta_row.child(badge_pill(cat, c.pill, c.secondary));
                }
                if !entry.status.is_empty() && entry.status != "active" {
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
                        super::ui::ConfirmText {
                                prompt: "Forget this memory permanently? This cannot be undone.",
                                confirm_label: "Forget",
                                cancel_label: "Cancel",
                            },
                        true,
                        busy,
                        c,
                        move |root: &mut S| write(root).memory_confirm_forget_id = None,
                        move |root: &mut S| {
                            write(root).run_memory_mutation(entry_forget.clone(), "forget", None);
                        },
                    ));
                } else {
                    let mut actions = row().w_full().flex_wrap().gap(6.).items_center();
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

                list = list.child(settings_group(item, c, 10.));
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
