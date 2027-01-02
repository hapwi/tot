//! Personal settings pages: General, Appearance, and Memory.

use super::DesktopSurfacesState;
use super::models::{AppearanceTarget, MemoryViewTab, valid_bot_name, valid_owner_name};
use super::ui::{
    BUTTON_H, IconState, ROW_X, ROW_Y, SETTINGS_BODY as BODY, SETTINGS_LABEL as LABEL, SETTINGS_NOTE as META, SHEET_PAD, Sheet,
    danger_button, empty_list, icon_button, input_field, list_row, preference_row, primary_button, secondary_button, segment,
    segment_track, settings_group, settings_list, settings_section, state_pill, toggle_pill, txt,
};
use crate::appearance::{AppearanceMode, ThemeColors, bundled_themes};
use rune::{El, Key, TextEdit, col, el, row, text_input};

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "ios"))]
fn font_preview(interface_inter: bool, thread_inter: bool, c: &ThemeColors) -> El {
    let style = |inter| {
        rune::Family::Named(if inter { "Inter" } else { "OpenMono, Inter" })
    };
    super::ui::settings_note(
        col().key("appearance-font-live-preview").w_full().gap(4.).px(12.).py(9.)
            .child(txt("Sample conversation", META.family(style(interface_inter)), c.secondary)
                .key("appearance-font-preview").w_full().wrap())
            .child(txt("The next build is ready to review.", BODY.family(style(thread_inter)), c.text)
                .key("appearance-thread-font-preview").w_full().wrap()),
        c,
    )
}

#[cfg(not(target_os = "ios"))]
fn fonts<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    stacked: bool,
) -> El {
    let interface = s.appearance.uses_inter();
    let thread = s.appearance.thread_uses_inter();
    let families = [
        ("appearance-font", "Interface font", "Menus, buttons and labels.", interface, false),
        ("appearance-thread-font", "Thread font", "Messages and the reply box.", thread, true),
    ];
    let rows = families.map(|(key, title, note, inter, is_thread)| {
        let choices = [(false, "OpenMono"), (true, "Inter")].into_iter().fold(
            segment_track(key, c).label(title),
            |choices, (use_inter, name)| {
                choices.child(segment(
                    format!("{key}-{name}"), name, inter == use_inter, false, c,
                    move |root: &mut S| {
                        let state = write(root);
                        state.settings_error = if is_thread {
                            state.appearance.set_thread_inter(use_inter)
                        } else {
                            state.appearance.set_inter(use_inter)
                        }.err();
                    },
                ).label(format!("{title}: {name}")).press_on_return())
            },
        );
        list_row(preference_row(title, note, choices, stacked, c)).key(format!("{key}-row"))
    });
    let reset = (!interface || thread).then(|| secondary_button(
        "appearance-font-reset".into(), "Reset fonts", false, false, c,
        move |root: &mut S| {
            let state = write(root);
            state.settings_error = state.appearance.reset_fonts().err();
        },
    ).help("Restore Inter for the interface and OpenMono for threads."));
    settings_section("Fonts", Some("Saved on this device. Code always uses OpenMono."), reset,
        settings_list(rows.into_iter().chain([list_row(font_preview(interface, thread, c))]), c), c)
}

/// A theme's light and dark colors, side by side.
fn theme_swatch(theme: &crate::appearance::BundledTheme, c: &ThemeColors) -> El {
    let half = |colors: &crate::appearance::AppThemeColors| row().w(26.).h_full().gap(3.).center().fill(colors.surface)
        .child(el().size(8., 14.).radius(2.5).fill(colors.sidebar_row_selected))
        .child(el().size(8., 14.).radius(2.5).fill(colors.message_action));
    row().size(54., 30.).padding(1.).radius(8.).clip_rounded(8.).continuous_corners().a11y_hidden()
        .border(1., super::ui::hairline(c)).child(half(&theme.light)).child(half(&theme.dark))
}

pub fn settings_appearance_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    narrow: bool,
) -> El {
    let can_write_host = s.client.scopes().can_write_settings;
    let effective = s.appearance.effective();

    let modes = AppearanceMode::ALL.into_iter().fold(
        segment_track("appearance-mode", c).label("Color mode"),
        |modes, mode| modes.child(segment(
            format!("appearance-mode-{}", mode.as_wire()), mode.label(), effective.mode == mode, false, c,
            move |root: &mut S| write(root).apply_appearance_change(Some(mode), None, None),
        ).label(format!("{} mode", mode.label())).press_on_return()),
    );
    let has_override = s.appearance.has_device_override();
    let device = s.appearance_target == AppearanceTarget::Device || has_override;
    let target = row().gap(8.).items_center().flex_wrap()
        .children(has_override.then(|| secondary_button(
            "appearance-reset-device".into(), "Use host theme", false, false, c,
            move |root: &mut S| write(root).clear_device_override(),
        )))
        .child(segment_track("appearance-target", c).label("Theme sync")
            .child(segment(
                "appearance-target-host".into(), "All devices", !device, !can_write_host, c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Host),
            ))
            .child(segment(
                "appearance-target-device".into(), "This device", device, false, c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Device),
            )));
    let motion = toggle_pill(
        "settings-motion-toggle", "Animate the Tot orb", s.host_prefs.motion, !can_write_host, c,
        move |root: &mut S| write(root).toggle_motion(),
    );
    body = body.child(settings_list([
        list_row(preference_row("Color mode", "", modes, narrow, c)),
        list_row(preference_row("Theme sync", if can_write_host {
            "Where theme changes apply."
        } else {
            "This connection can only change the theme on this device."
        }, target, narrow, c)),
        list_row(preference_row("Animate the Tot orb", "Follows your system’s reduced motion setting.", motion, false, c)),
    ], c));

    let themes = bundled_themes().iter().map(|theme| {
        let light_selected = effective.palettes.light == theme.id;
        let dark_selected = effective.palettes.dark == theme.id;
        let both_selected = light_selected && dark_selected;
        let mut choices = segment_track(format!("theme-palettes-{}", theme.id), c)
            .label(format!("Use {} for", theme.label));
        for (wire, label, selected) in [
            ("both", "Both", both_selected),
            ("light", "Light", light_selected && !both_selected),
            ("dark", "Dark", dark_selected && !both_selected),
        ] {
            let id = theme.id.clone();
            choices = choices.child(segment(
                format!("theme-{wire}-{}", theme.id), label, selected, false, c,
                move |root: &mut S| {
                    write(root).apply_appearance_change(
                        None, (wire != "dark").then_some(id.as_str()), (wire != "light").then_some(id.as_str()),
                    );
                },
            ).label(format!("{}: {}", theme.label, match wire {
                "both" => "light and dark mode", "light" => "light mode", _ => "dark mode",
            })).px(9.));
        }
        row().key(format!("theme-row-{}", theme.id)).w_full().px(ROW_X).py(8.).gap(super::ui::TILE_GAP).items_center()
            .child(theme_swatch(theme, c))
            .child(txt(&theme.label, LABEL, c.text).key("theme-name").grow(1.).min_w(0.).wrap())
            .child(choices)
    });
    body = body.child(settings_section("Themes", Some("One theme for both modes, or a different one for each."),
        None, settings_list(themes, c), c));

    #[cfg(not(target_os = "ios"))]
    {
        body = body.child(fonts(s, write, c, narrow));
    }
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
    let (status, detail) = if let Some(error) = download.error.as_deref().filter(|_| !download.active()) {
        ("Download failed".to_owned(), error)
    } else if state.directory.is_none() {
        ("Unavailable".to_owned(), "Tot couldn’t open the local speech model folder.")
    } else if download.active() {
        (format!("Downloading · {}%", download.percent), "You can keep using Tot meanwhile.")
    } else if state.repair {
        ("Needs repair".to_owned(), "Parakeet couldn’t open. Repair downloads a new 731 MB copy.")
    } else if state.installed {
        ("Ready on this device".to_owned(), "Parakeet Unified English.")
    } else if state.legacy {
        ("Whisper is installed".to_owned(), "Parakeet adds live English dictation, 731 MB.")
    } else {
        ("Not installed".to_owned(), "Parakeet for live English dictation, 731 MB.")
    };
    let action = (!state.installed || state.repair || download.active()).then(|| secondary_button(
        "settings-dictation-download".into(),
        if download.active() { "Cancel download" } else if state.repair { "Repair model" } else { "Download model" },
        false, state.directory.is_none(), c, move |root: &mut S| {
            let s = write(root);
            if s.speech_download.active() { s.speech_download.cancel(); }
            else { s.speech_download.start(s.update_check_waker.clone()); }
        },
    ));
    let trailing = row().gap(8.).items_center().flex_wrap()
        .child(state_pill(&status, c.pill, if state.repair || state.directory.is_none() || download.error.is_some() { c.error } else { c.secondary }))
        .children(action);
    let model = preference_row("Speech model", detail, trailing, narrow, c);

    settings_list([
        list_row(model),
        list_row(preference_row(
            "Record audio for models",
            "Attach recordings for models that accept audio.",
            toggle_pill("settings-record-audio", "Record audio for models", record_audio,
                state.directory.is_none(), c, move |root: &mut S| {
                    let s = write(root);
                    if let Some(dir) = s.dictation_settings.as_ref().and_then(|setting| setting.directory.as_ref()) {
                        let result = crate::dictation::local::set_flag(dir, "record-audio", !s.record_audio);
                        if result.is_ok() { s.record_audio = !s.record_audio; }
                        s.settings_error = result.err();
                    }
                }),
            false, c,
        )),
        list_row(preference_row(
            "Remove filler words",
            "Skip “um” and “uh” in English dictation.",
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
            false, c,
        )),
    ], c)
}

fn draft_hint(text: &str, invalid: bool, c: &ThemeColors) -> El {
    txt(text, META, if invalid { c.error } else { c.secondary })
        .role("status").w_full().wrap()
}

/// What a draft still needs, beside Cancel and Save. It is there before there's anything to
/// save, so the first keystroke moves nothing.
fn draft_footer(note: El, cancel: Option<El>, save: El) -> El {
    row().w_full().gap(10.).items_center()
        // Two lines tall, so a longer note doesn't push it down either.
        .child(col().grow(1.).w(0.).min_w(0.).min_h(2. * META.line_px()).justify_center().child(note))
        .children(cancel)
        .child(save)
}

#[derive(Clone, Copy)]
enum IdentityField {
    Owner,
    Assistant,
}

impl IdentityField {
    fn edit(self, s: &mut DesktopSurfacesState) -> &mut TextEdit {
        match self {
            Self::Owner => &mut s.owner_name_edit,
            Self::Assistant => &mut s.nickname_edit,
        }
    }

    fn save(self, s: &mut DesktopSurfacesState) {
        match self {
            Self::Owner => s.save_owner_name_edit(),
            Self::Assistant => s.save_nickname_edit(),
        }
    }

    fn reset(self, s: &mut DesktopSurfacesState) {
        let saved = match self {
            Self::Owner => s.owner_name_saved.as_deref().unwrap_or(""),
            Self::Assistant => s.host_prefs.nickname.as_str(),
        };
        let next = TextEdit::new(saved);
        *self.edit(s) = next;
    }
}

/// Room for Cancel and Save beside a name, kept whether or not there is something to save.
const NAME_ACTIONS: f32 = 128.;

/// A name and its field. Cancel, Save and what's wrong each have a place of their own, so the
/// row and those after it stay where they are while it's edited and saved.
fn identity_row<S: 'static>(
    field: IdentityField, s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors, stacked: bool,
) -> El {
    let (key, save_key, cancel_key, title, about, edit, saved, limit, valid, busy) = match field {
        IdentityField::Owner => (
            "settings-owner-name", "settings-save-owner-name", "settings-cancel-owner-name", "Your name", "How Tot addresses you.",
            &s.owner_name_edit, s.owner_name_saved.as_deref().unwrap_or(""), 80,
            valid_owner_name(&s.owner_name_edit.text), s.owner_save.is_pending(),
        ),
        IdentityField::Assistant => (
            "settings-nickname", "settings-save-nickname", "settings-cancel-nickname", "Assistant name", "What you call Tot.",
            &s.nickname_edit, s.host_prefs.nickname.as_str(), 32,
            valid_bot_name(&s.nickname_edit.text), s.prefs_queue.iter().any(|p| p.nickname.is_some()),
        ),
    };
    let can_write = s.client.scopes().can_write_settings;
    let dirty = edit.text.trim() != saved.trim();
    let active = can_write && !busy;
    let ready = active && dirty && valid;
    let input = input_field(key, edit, title, title, c, move |root: &mut S| field.edit(write(root)))
        .py(7.).min_h(32.).disabled(!active)
        .on_input_change(move |root: &mut S, _| write(root).settings_notice = None)
        .on_submit(move |root: &mut S, _| { if ready { field.save(write(root)); } })
        .on_key_preview(move |root: &mut S, ev, _| {
            if active && dirty && ev.key == Key::Escape {
                field.reset(write(root));
                return true;
            }
            false
        });
    let input = if dirty && !valid { input.border(1., c.error.alpha(0.65)) } else { input };
    let error = format!("Enter 1–{limit} characters on one line.");
    let (note, tone) = if busy && dirty { ("Saving…", c.secondary) }
        else if active && dirty && !valid { (error.as_str(), c.error) }
        else { (about, c.secondary) };
    let note = txt(note, META, tone).key(format!("{key}-note")).role("status").w_full().truncate().help(note);
    let mut actions = row().h(BUTTON_H).gap(6.).items_center().justify_end();
    if active && dirty {
        actions = actions
            .child(secondary_button(cancel_key.into(), "Cancel", false, false, c, |_: &mut S| {})
                .press_on_return().on_press_tx(move |root: &mut S, tx| {
                    field.reset(write(root));
                    tx.focus(key, tx.by_keys());
                }))
            .child(primary_button(save_key, "Save", !ready, c, move |root: &mut S| field.save(write(root)))
                .label(format!("Save {}", title.to_lowercase())).press_on_return());
    }
    let title = txt(title, LABEL, c.text).w_full();
    if stacked {
        col().w_full().gap(5.)
            .child(row().w_full().gap(8.).items_center().child(title.grow(1.).w(0.).min_w(0.)).child(actions.w(NAME_ACTIONS)))
            .child(row().w_full().child(input)).child(note)
    } else {
        row().w_full().gap(12.).items_center()
            .child(col().grow(1.).w(0.).min_w(0.).gap(1.).child(title).child(note))
            .child(actions.w(NAME_ACTIONS)).child(row().w(220.).child(input))
    }
}

pub fn settings_general_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    narrow: bool,
    stacked: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;

    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view host settings, but not change them. You can still change settings that only affect this device.",
            c,
        ));
    }

    body = body.child(settings_section("Names", None, None, settings_list(
        [IdentityField::Assistant, IdentityField::Owner].map(|field| list_row(identity_row(field, s, write, c, stacked))), c), c));

    let toggle_row = |title: &str, desc: &str, key: &'static str, checked: bool,
                      on_press: fn(&mut DesktopSurfacesState)| {
        list_row(preference_row(
            title, desc,
            toggle_pill(key, title, checked, !can_write, c, move |root: &mut S| on_press(write(root))),
            false,
            c,
        ))
    };
    body = body.child(settings_section("Replies", None, None, settings_list([
        toggle_row(
            "Detailed replies", "More background, with decisions explained.",
            "settings-detailed-replies", s.host_prefs.detailed_replies, DesktopSurfacesState::toggle_detailed_replies,
        ),
        toggle_row(
            "Progress updates", "Short updates while Tot works.",
            "settings-progress-updates", s.host_prefs.progress_updates, DesktopSurfacesState::toggle_progress_updates,
        ),
        toggle_row(
            "Suggested replies", "Press Tab to accept or Esc to dismiss.",
            "settings-prompt-suggestions", s.host_prefs.prompt_suggestions, DesktopSurfacesState::toggle_prompt_suggestions,
        ),
    ], c), c));

    #[cfg(target_os = "linux")]
    if s.hosting_here {
        body = body.child(settings_section("This computer", None, None, settings_list([
            list_row(preference_row(
                "Keep running in the tray",
                "Closing the window keeps Tot running for your paired devices. Quits normally if there’s no tray.",
                toggle_pill("settings-keep-in-tray", "Keep running in the tray", s.appearance.keeps_in_tray(), false, c,
                    move |root: &mut S| {
                        let s = write(root);
                        s.settings_error = s.appearance.set_keep_in_tray(!s.appearance.keeps_in_tray()).err();
                    }),
                false,
                c,
            )),
        ], c), c));
    }

    let cleanup = s.host_prefs.delete_old_tool_calls.then(|| secondary_button(
        "settings-run-tool-cleanup".into(), "Clean up now", false, !can_write || !s.prefs_queue.is_empty(), c,
        move |root: &mut S| {
            let state = write(root);
            if state.client.scopes().can_write_settings && state.host_prefs.delete_old_tool_calls {
                state.dispatch_prefs_save(super::models::PreferencesPatch {
                    clean_old_tool_calls_now: Some(true),
                    ..Default::default()
                });
            }
        },
    ).help("Apply the same age limits in the background, even below 1 GiB."));
    body = body.child(settings_section("Storage", None, cleanup, settings_list([
        toggle_row(
            "Clean up old tool output",
            "At 1 GiB, permanently trim tool output and reasoning after 30 idle days, or 2 for workers. Large outputs can expire 2 days after compaction. Messages stay.",
            "settings-old-tool-cleanup", s.host_prefs.delete_old_tool_calls, DesktopSurfacesState::toggle_old_tool_cleanup,
        ),
    ], c), c));

    let instructions_len = s.instructions_edit.text.chars().count();
    let valid = instructions_len <= 6000;
    let dirty = s.instructions_edit.text != s.host_prefs.custom_instructions;
    let saving = s.prefs_queue.iter().any(|p| p.custom_instructions.is_some());
    let editable = can_write && dirty && !saving;
    let ready = editable && valid;
    let field = text_input(&s.instructions_edit, BODY).no_focus_ring()
        .key("settings-instructions").w_full().px(ROW_X).color(c.text)
        .label("Custom instructions").disabled(!can_write || saving)
        .on_input_change(move |root: &mut S, _| write(root).settings_notice = None)
        .placeholder("Lead with the result, then explain the tradeoffs.", c.muted)
        .on_edit(move |root: &mut S| &mut write(root).instructions_edit)
        .on_key_preview(move |root: &mut S, ev, _| {
            if ready && ev.key == Key::Enter && (ev.mods.cmd || ev.mods.ctrl) {
                write(root).save_instructions_edit();
                return true;
            }
            false
        });
    let count = match instructions_len {
        0..=6000 => format!("{instructions_len} / 6,000 characters"),
        6001 => "Remove 1 character to save.".into(),
        over => format!("Remove {} characters to save.", over - 6000),
    };
    let editor = settings_group(col()
        // Keep five complete lines visible as the draft scrolls, with the actions fixed below.
        .child(col().w_full().py(ROW_Y).child(super::ui::text_box(field, BODY, 5, 5)))
        .child(draft_footer(
            draft_hint(if saving { "Saving…" } else { &count }, !valid, c),
            Some(secondary_button(
                "settings-cancel-instructions".into(), "Cancel", false, !editable, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                let s = write(root);
                s.instructions_edit = TextEdit::new(&s.host_prefs.custom_instructions);
                tx.focus("settings-instructions", tx.by_keys());
            })),
            primary_button(
                "settings-save-instructions", "Save", !ready, c, move |root: &mut S| write(root).save_instructions_edit(),
            ).label("Save instructions").press_on_return(),
        ).px(ROW_X).py(8.).border_sides([1., 0., 0., 0.], super::ui::row_line(c))), c)
        .focus_within_ring(1., -1., c.secondary.alpha(0.6)).focus_ring_radius(super::ui::SETTINGS_RADIUS);
    let editor = if valid { editor } else { editor.border(1., c.error.alpha(0.65)) };
    body = body.child(settings_section(
        "Custom instructions", Some("Used in every conversation."), None, editor, c,
    ));

    #[cfg(not(target_os = "ios"))]
    if let Some(dictation) = &s.dictation_settings {
        body = body.child(settings_section("Dictation", None, None,
            dictation_preference(dictation, &s.speech_download, s.record_audio, write, c, narrow), c));
    }
    body
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

fn memory_editor<S: 'static>(
    entry: &super::MemoryEntry, id: &str, s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors,
) -> El {
    let saving = s.mutation.is_pending();
    let writable = s.client.scopes().can_write_settings && !saving;
    let proposed = s.memory_edit_draft.text.trim();
    let changed = proposed != entry.value.trim();
    let ready = writable && changed && !proposed.is_empty();
    let (note, invalid) = if saving { ("Saving to your host…", false) }
        else if proposed.is_empty() { ("Enter a memory before saving.", true) }
        else if changed { ("Unsaved changes", false) }
        else { ("Applies to future chats.", false) };
    let submit = entry.clone();
    let shortcut_submit = entry.clone();
    let trigger = format!("memory-edit-{id}");
    let input = super::ui::field_box(super::ui::text_box(
        super::ui::neutral_focus(text_input(&s.memory_edit_draft, BODY), c)
            .key(format!("memory-edit-input-{id}")).label("Memory text")
            .w_full().px(10.).py(8.).color(c.text)
            .disabled(!writable).placeholder("What should Tot remember?", c.muted)
            .on_edit(move |root: &mut S| &mut write(root).memory_edit_draft)
            .on_key_preview(move |root: &mut S, ev, _| {
                if ready && ev.key == Key::Enter && (ev.mods.ctrl || ev.mods.cmd) {
                    write(root).save_memory_edit(shortcut_submit.clone());
                    return true;
                }
                false
            }), BODY, 5, 9).w_full(),
        c, 8.,
    );
    let input = if invalid { input.border(1., c.error.alpha(0.65)) } else { input };
    col().w_full().padding(SHEET_PAD).gap(12.)
        .child(txt("Edit memory", super::ui::SETTINGS_HEADING, c.text).role("heading").level(2))
        .child(input)
        .child(draft_footer(
            draft_hint(note, invalid, c),
            Some(secondary_button(
                format!("memory-edit-cancel-{id}"), "Cancel", false, saving, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                write(root).cancel_memory_edit();
                tx.focus(trigger.clone(), tx.by_keys());
            })),
            primary_button(
                format!("memory-edit-save-{id}"), if saving { "Saving…" } else { "Save changes" }, !ready, c,
                move |root: &mut S| write(root).save_memory_edit(submit.clone()),
            ).press_on_return(),
        ))
}

fn memory_forget_prompt<S: 'static>(
    entry: &super::MemoryEntry, id: &str, write: fn(&mut S) -> &mut DesktopSurfacesState,
    disabled: bool, c: &ThemeColors,
) -> El {
    let trigger = format!("memory-forget-{id}");
    let selected = entry.clone();
    col().key(format!("memory-forget-{id}-box")).w_full().padding(SHEET_PAD).gap(8.)
            .child(txt("Forget this memory permanently?", super::ui::SETTINGS_HEADING, c.text).w_full().wrap())
            .child(txt(&entry.value, BODY, c.text).w_full().wrap().max_lines(3))
            .child(txt("Tot will stop using it. To set it aside without deleting it, use Archive when available.", META, c.secondary).w_full().wrap())
            .child(row().w_full().flex_wrap().gap(8.).pt(6.).justify_end()
                .child(secondary_button(
                    format!("memory-forget-{id}-cancel"), "Keep memory", false, false, c, |_: &mut S| {},
                ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                    write(root).memory_confirm_forget_id = None;
                    tx.focus(trigger.clone(), tx.by_keys());
                }))
                .child(danger_button(
                    format!("memory-forget-{id}-confirm"), "Forget permanently", disabled, c,
                    move |root: &mut S| write(root).run_memory_mutation(selected.clone(), "forget", None),
                ).press_on_return()))
}

/// The memory being edited, or the one about to be forgotten.
pub(super) fn memory_sheet<S: 'static>(
    s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors,
) -> Option<Sheet> {
    let entries = &s.memory_data.as_ref()?.entries;
    let find = |id: &Option<String>| entries.iter().find(|entry| Some(entry.stable_id()) == *id);
    if let Some(entry) = find(&s.memory_editing_id) {
        let id = entry.stable_id();
        return Some(Sheet::new(memory_editor(entry, &id, s, write, c),
            format!("memory-edit-input-{id}"), format!("memory-edit-{id}")));
    }
    let entry = find(&s.memory_confirm_forget_id)?;
    let id = entry.stable_id();
    let locked = !s.client.scopes().can_write_settings || s.memory_load.is_pending() || s.mutation.is_pending();
    Some(Sheet::new(memory_forget_prompt(entry, &id, write, locked, c),
        format!("memory-forget-{id}-cancel"), format!("memory-forget-{id}")))
}

/// Host words such as `commitment` read as labels.
fn sentence_case(word: &str) -> String {
    let word = word.replace(['_', '-'], " ");
    let mut chars = word.chars();
    chars.next().map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect())
}

fn ask_to_forget_memory<S: 'static>(
    id: String, write: fn(&mut S) -> &mut DesktopSurfacesState, disabled: bool, c: &ThemeColors,
) -> El {
    icon_button(format!("memory-forget-{id}"), &crate::hugeicons::DELETE, "Forget memory…",
        IconState { on: false, danger: true, disabled }, c, |_: &mut S| {})
        .press_on_return().on_press_tx(move |root: &mut S, tx| {
            let s = write(root);
            s.memory_editing_id = None;
            s.memory_confirm_forget_id = Some(id.clone());
            tx.focus(format!("memory-forget-{id}-cancel"), tx.by_keys());
        })
}

pub fn settings_memory_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let busy = s.memory_load.is_pending() || s.mutation.is_pending();

    if !can_write {
        body = body.child(super::ui::permission_note(
            "You can browse memories on this connection. Editing them requires permission to change host settings.",
            c,
        ));
    }

    let mut views = segment_track("memory-view", c).label("Memory view");
    for view_tab in [MemoryViewTab::Current, MemoryViewTab::Review, MemoryViewTab::History] {
        views = views.child(segment(
            format!("memory-view-{}", view_tab.as_wire()), view_tab.label(),
            s.memory_view == view_tab, false, c,
            move |root: &mut S| write(root).set_memory_view(view_tab),
        ).press_on_return());
    }
    let search_dirty = s.memory_search.text.trim() != s.memory_query_applied;
    let can_search = !busy && search_dirty;
    let refresh = super::ui::refresh_button(
        "memory-refresh", "Refresh memory", busy, c,
        move |root: &mut S| write(root).request_memory_load(),
    );
    let search = row().w_full().gap(6.).items_center()
        .child(row().grow(1.).w(0.).min_w(0.).child(input_field(
            "memory-search", &s.memory_search, "Search memories", "Any word", c,
            move |root: &mut S| &mut write(root).memory_search,
        ).py(7.).min_h(32.).on_submit(move |root: &mut S, _| {
            if can_search { write(root).apply_memory_search(); }
        })))
        // Always here, so typing never narrows the field.
        .child(secondary_button(
            "memory-search-go".into(), "Search", false, !can_search, c,
            move |root: &mut S| write(root).apply_memory_search(),
        ).press_on_return());
    let mut filters = vec![
        list_row(super::ui::field_row("Search", "", search, c)),
        list_row(super::ui::choice_row("Show", "", views, c)),
    ];
    if !s.memory_scopes.is_empty() {
        let mut scopes = segment_track("memory-scope", c).label("Topic").flex_wrap().child(segment(
            "memory-scope-all".into(), "All topics", s.memory_scope.is_empty(), false, c,
            move |root: &mut S| write(root).set_memory_scope(String::new()),
        ));
        for scope in s.memory_scopes.iter().take(6) {
            let id = scope.id.clone();
            scopes = scopes.child(segment(
                format!("memory-scope-{}", scope.id), &scope.title, s.memory_scope == scope.id, false, c,
                move |root: &mut S| write(root).set_memory_scope(id.clone()),
            ).max_w(250.));
        }
        filters.push(list_row(super::ui::choice_row("Topic", "", scopes, c)));
    }
    let clear = (!s.memory_query_applied.is_empty()).then(|| secondary_button(
        "memory-search-clear".into(), "Clear search", false, busy, c, |_: &mut S| {},
    ).press_on_return().on_press_tx(move |root: &mut S, tx| {
        let s = write(root);
        s.memory_search = TextEdit::new("");
        s.apply_memory_search();
        tx.focus("memory-search", tx.by_keys());
    }));
    body = body.child(settings_section("Find memories", None, Some(refresh), settings_list(filters, c), c));

    if let Some(page_data) = &s.memory_data {
        let results = format!("Results for “{}”", s.memory_query_applied);
        let detail = match s.memory_view {
            _ if !s.memory_query_applied.is_empty() => &results,
            MemoryViewTab::Current => "Context Tot can use in later conversations.",
            MemoryViewTab::Review => "Suggested changes and memories to check.",
            MemoryViewTab::History => "Past notes and archived memories.",
        };
        let count = match page_data.total {
            Some(1) => "1 memory".to_owned(),
            Some(total) => format!("{total} memories"),
            None => format!("{} shown", page_data.entries.len()),
        };
        let caption = row().w_full().min_h(BUTTON_H).gap(10.).items_center()
            .child(txt(detail, META, c.secondary).grow(1.).min_w(0.).wrap())
            .child(txt(&count, META, c.secondary).role("status"))
            .children(clear);
        if page_data.entries.is_empty() {
            let (heading, note) = if busy {
                ("Loading memories…", "Your results will appear here.")
            } else if !s.memory_query_applied.is_empty() || !s.memory_scope.is_empty() {
                ("No matching memories", "Try a different search or choose All topics.")
            } else {
                match s.memory_view {
                    MemoryViewTab::Current => ("No current memories", "What Tot remembers will appear here."),
                    MemoryViewTab::Review => ("All caught up", "There are no memories waiting for your review."),
                    MemoryViewTab::History => ("No history yet", "Archived memories and past notes will appear here."),
                }
            };
            body = body.child(col().w_full().gap(4.).child(caption).child(empty_list(heading, note, c)));
        } else {
            let locked = !can_write || busy;
            let mut list = Vec::new();
            for entry in &page_data.entries {
                let stable_id = entry.stable_id();
                let proposal = entry.status == "proposal";
                let inactive = matches!(
                    entry.status.as_str(),
                    "archived" | "completed" | "cancelled"
                );

                let mut item = col().key(format!("memory-entry-{stable_id}")).w_full()
                    .px(ROW_X).py(ROW_Y).gap(8.);

                if proposal {
                    if let Some(curr) = &entry.current_value {
                        item = item.child(super::ui::settings_note(
                            col()
                                .w_full()
                                .padding(8.)
                                .gap(4.)
                                .child(txt("Currently remembered", META, c.muted))
                                .child(txt(curr, BODY, c.text).w_full().wrap()),
                            c,
                        ));
                    }
                    item = item.child(txt("Suggested change", META, c.muted));
                }

                let mut facts: Vec<String> = entry.category.iter().map(|word| sentence_case(word)).collect();
                if !entry.status.is_empty() && entry.status != "active" && !proposal {
                    facts.push(sentence_case(&entry.status));
                }
                facts.extend(entry.date.clone());
                let copy = col().grow(1.).shrink().min_w(200.).gap(3.)
                    .child(txt(&entry.value, BODY, c.text).w_full().wrap())
                    .children((!facts.is_empty()).then(|| txt(&facts.join(" · "), META, c.secondary).w_full().wrap()));

                let mutate = |key: &str, name: &str, action: &'static str| {
                    let entry = entry.clone();
                    secondary_button(format!("memory-{key}-{stable_id}"), name, false, locked, c,
                        move |root: &mut S| write(root).run_memory_mutation(entry.clone(), action, None))
                };
                let quick = |key: &str, glyph: &'static rune::Icon, name: &str, action: &'static str| {
                    let entry = entry.clone();
                    icon_button(format!("memory-{key}-{stable_id}"), glyph, name,
                        IconState { on: false, danger: false, disabled: locked }, c,
                        move |root: &mut S| write(root).run_memory_mutation(entry.clone(), action, None))
                };
                let forget = || ask_to_forget_memory(stable_id.clone(), write, locked, c);
                let mut actions = row().flex_wrap().gap(4.).items_center();
                if proposal {
                    actions = actions.gap(6.)
                        .child(mutate("accept", "Use suggestion", "accept"))
                        .child(mutate("dismiss", "Keep current", "dismiss"));
                } else if s.memory_view == MemoryViewTab::History || entry.status == "note" {
                    actions = actions.children(inactive.then(|| mutate("restore", "Restore", "restore")))
                        .children((inactive || entry.status == "note").then(forget));
                } else {
                    if s.memory_view == MemoryViewTab::Review {
                        actions = actions.child(mutate("confirm", "Still current", "confirm"));
                    }
                    if entry.category.as_deref() == Some("commitment") && entry.status == "open" {
                        actions = actions.child(quick("complete", &crate::hugeicons::CHECK, "Mark complete", "complete"));
                    }
                    let edit_id = stable_id.clone();
                    let value = entry.value.clone();
                    actions = actions
                        .child(icon_button(
                            format!("memory-edit-{stable_id}"), &crate::hugeicons::PEN_LINE, "Edit memory",
                            IconState { on: false, danger: false, disabled: locked }, c, |_: &mut S| {},
                        ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                            let s = write(root);
                            s.memory_confirm_forget_id = None;
                            s.begin_memory_edit(edit_id.clone(), value.clone());
                            tx.focus(format!("memory-edit-input-{edit_id}"), tx.by_keys());
                        }))
                        .child(quick("archive", &crate::hugeicons::ARCHIVE, "Archive memory", "archive"))
                        .child(forget());
                }
                item = item.child(row().w_full().flex_wrap().gap(10.).items_center().justify_end()
                    .child(copy).child(actions));
                list.push(item);
            }
            body = body.child(col().w_full().gap(4.).child(caption).child(settings_list(list, c)));
        }
        // Older hosts only supply a continuation flag, including for pages emptied by redaction.
        let page = s.memory_page;
        let pages = page_data.total.filter(|_| page_data.page_size > 0)
            .map(|total| total.div_ceil(page_data.page_size));
        let more = pages.map_or(page_data.more, |pages| page + 1 < pages);
        if page > 0 || more {
            let caption = match pages {
                Some(n) => format!("Page {} of {n}", page + 1),
                None => format!("Page {}", page + 1),
            };
            body = body.child(row().w_full().flex_wrap().gap(8.).items_center()
                .child(txt(&caption, META, c.muted))
                .child(el().grow(1.))
                .child(secondary_button(
                    "memory-page-prev".into(), "Previous", false, busy || page == 0, c,
                    move |root: &mut S| write(root).step_memory_page(-1),
                ))
                .child(secondary_button(
                    "memory-page-next".into(), "Next", false, busy || !more, c,
                    move |root: &mut S| write(root).step_memory_page(1),
                )));
        }
    } else if busy {
        body = body.child(empty_list("Loading memories…", "Your results will appear here.", c));
    }

    body
}
