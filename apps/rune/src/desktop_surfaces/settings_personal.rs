//! Personal settings pages: General, Appearance, and Memory.

use super::DesktopSurfacesState;
use super::models::{AppearanceTarget, MemoryViewTab, valid_bot_name, valid_owner_name};
use super::ui::{
    BODY, LABEL, META, SETTINGS_HEADING, badge_pill, danger_button, input_field, settings_group,
    preference_row, primary_button, secondary_button, segment, segment_track, toggle_pill, txt,
    well_box,
};
use crate::appearance::{AppearanceMode, ThemeColors, bundled_themes};
use rune::{El, Key, TextEdit, col, el, row, text_input};

fn section_header(title: &str, description: &str, c: &ThemeColors) -> El {
    col().grow(1.).min_w(0.).gap(3.)
        .child(txt(title, SETTINGS_HEADING, c.text).w_full().wrap())
        .child(txt(description, BODY, c.secondary).w_full().wrap())
}

fn section(title: &str, description: &str, content: El, c: &ThemeColors) -> El {
    col().w_full().gap(10.).child(section_header(title, description, c)).child(content)
}

fn preference_group(items: impl IntoIterator<Item = El>, c: &ThemeColors) -> El {
    let mut grouped = col().w_full();
    for (i, item) in items.into_iter().enumerate() {
        if i != 0 {
            grouped = grouped.child(el().w_full().h(1.).fill(c.edge_soft));
        }
        grouped = grouped.child(col().w_full().px(14.).py(12.).child(item));
    }
    settings_group(grouped, c, 12.)
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "ios"))]
fn font_preview(interface_inter: bool, thread_inter: bool, c: &ThemeColors) -> El {
    let style = |inter| {
        rune::Family::Named(if inter { "Inter" } else { "OpenMono, Inter" })
    };
    let ui = style(interface_inter);
    let thread = style(thread_inter);
    use crate::hugeicons::{ARROW_UP, MESSAGE_SQUARE_TEXT};
    well_box(
        col().key("appearance-font-live-preview").w(242.).min_w(242.).grow(1.).gap(12.).padding(12.)
            .child(row().w_full().items_center().gap(8.)
                .child(rune::icon(&MESSAGE_SQUARE_TEXT, 14.).color(c.secondary))
                .child(txt("Sample conversation", META.family(ui), c.secondary)
                    .key("appearance-font-preview").grow(1.).min_w(0.).wrap()))
            .child(row().w_full().justify_end()
                .child(txt("Is the build ready?", BODY.family(thread), c.text)
                    .wrap().px(10.).py(5.).radius(7.).fill(c.pill)))
            .child(settings_group(
                col().w_full().gap(5.).px(10.).py(9.)
                    .child(txt("Tot", LABEL.family(ui), c.text))
                    .child(txt("The next build is ready to review.", BODY.family(thread), c.text)
                        .key("appearance-thread-font-preview").w_full().wrap()),
                c, 8.,
            ))
            .child(row().w_full().px(10.).py(6.).gap(8.).radius(8.)
                .border(1., c.edge_soft).items_center().justify_between()
                .child(txt("Reply to Tot", BODY.family(thread), c.secondary).grow(1.).min_w(0.).wrap())
                .child(el().size(24., 24.).center().radius(6.).fill(c.action)
                    .child(rune::icon(&ARROW_UP, 13.).color(c.on_action)))),
        c, 12.,
    )
}

#[cfg(not(target_os = "ios"))]
fn typography<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let interface = s.appearance.uses_inter();
    let thread = s.appearance.thread_uses_inter();
    let families = [
        ("appearance-font", "Interface font", "Menus, buttons, and labels around conversations.", interface, false),
        ("appearance-thread-font", "Thread font", "Messages and the reply box.", thread, true),
    ];
    let options = families.into_iter().map(|(key, title, note, inter, is_thread)| {
        let choices = [(false, "OpenMono"), (true, "Inter")].into_iter().fold(
            segment_track(key, c).label(title).w_full(),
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
                ).label(format!("{title}: {name}")).press_on_return().grow(1.).h(32.))
            },
        );
        preference_row(title, note, choices, true, c).key(format!("{key}-row"))
    });
    col().w_full().gap(10.)
        .child(row().w_full().flex_wrap().items_center().gap(8.)
            .child(section_header("Typography", "Set the interface and conversation fonts separately.", c))
            .child(secondary_button(
                "appearance-font-reset".into(), "Reset fonts", false, interface && !thread, c,
                move |root: &mut S| {
                    let state = write(root);
                    state.settings_error = state.appearance.reset_fonts().err();
                },
            ).help("Restore Inter for the interface and OpenMono for threads.")))
        .child(row().w_full().flex_wrap().gap(10.)
            .child(preference_group(options, c).w(242.).min_w(242.).grow(1.))
            .child(font_preview(interface, thread, c)))
        .child(txt("Fonts stay on this device. Code always uses OpenMono.", META, c.secondary).w_full().wrap())
}

fn palette_preview(colors: &crate::appearance::AppThemeColors) -> El {
    row().grow(1.).h(34.).gap(5.).padding(4.)
        .radius(6.).fill(colors.canvas).border(1., colors.border)
        .child(col().w(13.).gap(3.).padding(3.).radius(3.).fill(colors.sidebar)
            .child(el().h(2.).w_full().radius(1.).fill(colors.sidebar_foreground.alpha(0.45)))
            .child(el().h(4.).w_full().radius(1.).fill(colors.sidebar_row_selected)))
        .child(col().grow(1.).gap(4.).padding(4.).radius(3.).fill(colors.surface)
            .child(el().w_full().h(2.).radius(1.).fill(colors.text.alpha(0.44)))
            .child(row().w_full().justify_between().items_center()
                .child(el().w(8.).h(2.).radius(1.).fill(colors.text.alpha(0.24)))
                .child(el().size(6., 6.).radius(2.).fill(colors.message_action))))
}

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
        body = body.child(typography(s, write, c));
    }

    let has_override = s.appearance.has_device_override();
    let device = s.appearance_target == AppearanceTarget::Device || has_override;
    let mut target_row = col().gap(8.).child(
        segment_track("appearance-target", c).label("Theme location").flex_wrap()
            .child(segment(
                "appearance-target-host".into(), "Sync with host", !device, !can_write_host, c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Host),
            ))
            .child(segment(
                "appearance-target-device".into(), "This device only", device, false, c,
                move |root: &mut S| write(root).set_appearance_target(AppearanceTarget::Device),
            )),
    );
    if has_override {
        target_row = target_row.child(secondary_button(
            "appearance-reset-device".into(), "Use host theme", false, false, c,
            move |root: &mut S| write(root).clear_device_override(),
        ));
    }
    let modes = AppearanceMode::ALL.into_iter().fold(
        segment_track("appearance-mode", c).w_full().label("Color mode"),
        |modes, mode| modes.child(segment(
            format!("appearance-mode-{}", mode.as_wire()), mode.label(),
            effective.mode == mode, false, c,
            move |root: &mut S| write(root).apply_appearance_change(Some(mode), None, None),
        ).grow(1.).h(32.).label(format!("{} mode", mode.label()))),
    );
    body = body.child(section(
        "Display",
        "Adjust color mode and choose where theme changes are saved.",
        preference_group([
            preference_row(
                "Theme location", if can_write_host {
                    "Sync theme changes with your host or keep them on this device."
                } else {
                    "This connection can only make theme changes on this device."
                }, target_row, true, c,
            ),
            preference_row(
                "Color mode", "System follows your device’s light or dark setting.", modes, true, c,
            ),
        ], c), c,
    ));

    let mut gallery = row().w_full().flex_wrap().gap(10.);
    for theme in bundled_themes() {
        let light_selected = effective.palettes.light == theme.id;
        let dark_selected = effective.palettes.dark == theme.id;
        let both_selected = light_selected && dark_selected;
        let mut choices = segment_track(format!("theme-palettes-{}", theme.id), c)
            .label(format!("{} palettes", theme.label)).w_full();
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
            ).grow(1.).h(32.));
        }
        let applied = match (light_selected, dark_selected) {
            (true, true) => "Light & dark",
            (true, false) => "Light",
            (false, true) => "Dark",
            (false, false) => "Not applied",
        };
        gallery = gallery.child(settings_group(
            col().key(format!("theme-row-{}", theme.id)).w(208.).min_w(208.).grow(1.).padding(10.).gap(8.)
                .child(row().w_full().gap(6.).child(palette_preview(&theme.light)).child(palette_preview(&theme.dark)))
                .child(row().w_full().items_center().gap(4.).justify_between()
                    .child(txt(&theme.label, LABEL, c.text).key("theme-name").grow(1.).min_w(0.).wrap())
                    .child(txt(applied, META, if light_selected || dark_selected { c.secondary } else { c.muted })))
                .child(choices),
            c, 12.,
        ));
    }
    body = body.child(section("Themes", "Choose a palette for light mode, dark mode, or both.", gallery, c));

    body.child(section(
        "Motion", "Control movement in the workspace.",
        preference_group([preference_row(
            "Animate the Tot orb",
            "Follows your system’s reduced motion setting.",
            toggle_pill(
                "settings-motion-toggle", "Animate the Tot orb", s.host_prefs.motion, !can_write_host, c,
                move |root: &mut S| write(root).toggle_motion(),
            ), false, c,
        )], c), c,
    ))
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
) -> El {
    let (status, detail) = if state.directory.is_none() {
        ("Unavailable".to_owned(), "Tot couldn’t open the local speech model folder.")
    } else if download.active() {
        (format!("Downloading · {}%", download.percent), "You can keep using Tot while the model downloads.")
    } else if state.repair {
        ("Needs repair".to_owned(), "Parakeet couldn’t open. Repair downloads a new 731 MB copy.")
    } else if state.installed {
        ("Ready on this device".to_owned(), "Parakeet Unified English runs on your device.")
    } else if state.legacy {
        ("Whisper is installed".to_owned(), "Download Parakeet for live English dictation (731 MB).")
    } else {
        ("Not installed".to_owned(), "Download Parakeet for live English dictation on your device (731 MB).")
    };
    let mut model = col().gap(8.).w_full()
        .child(row().w_full().flex_wrap().gap(8.).items_center().justify_between()
            .child(txt("Speech model", LABEL, c.text))
            .child(badge_pill(&status, c.pill, if state.repair || state.directory.is_none() { c.error } else { c.secondary })))
        .child(txt(detail, META, c.secondary).w_full().wrap());
    if let Some(error) = &download.error {
        model = model.child(well_box(
            col().w_full().padding(8.).role("status").child(txt(error, META, c.error).w_full().wrap()), c, 8.,
        ));
    }
    if !state.installed || state.repair || download.active() {
        model = model.child(secondary_button(
            "settings-dictation-download".into(),
            if download.active() { "Cancel download" } else if state.repair { "Repair model" } else { "Download model" },
            false, state.directory.is_none(), c, move |root: &mut S| {
                let s = write(root);
                if s.speech_download.active() { s.speech_download.cancel(); }
                else { s.speech_download.start(s.update_check_waker.clone()); }
            },
        ));
    }

    preference_group([
        model,
        preference_row(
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
            false, c,
        ),
        preference_row(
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
            false, c,
        ),
    ], c)
}

fn draft_hint(text: &str, invalid: bool, c: &ThemeColors) -> El {
    txt(text, META, if invalid { c.error } else { c.secondary })
        .role("status").w_full().wrap()
}

fn draft_footer(note: El, cancel: Option<El>, save: El) -> El {
    row().w_full().flex_wrap().gap(8.).items_center().justify_between()
        .child(note)
        .child(row().flex_wrap().gap(8.).items_center().justify_end()
            .children(cancel)
            .child(save))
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

fn identity_row<S: 'static>(
    field: IdentityField, s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState,
    narrow: bool, c: &ThemeColors,
) -> El {
    let (key, save_key, cancel_key, title, desc, edit, saved, limit, valid, busy) = match field {
        IdentityField::Owner => (
            "settings-owner-name", "settings-save-owner-name", "settings-cancel-owner-name", "Your name",
            "What Tot calls you.", &s.owner_name_edit, s.owner_name_saved.as_deref().unwrap_or(""), 80,
            valid_owner_name(&s.owner_name_edit.text), s.owner_save.is_pending(),
        ),
        IdentityField::Assistant => (
            "settings-nickname", "settings-save-nickname", "settings-cancel-nickname", "Assistant name",
            "Shown in the main chat.", &s.nickname_edit, s.host_prefs.nickname.as_str(), 32,
            valid_bot_name(&s.nickname_edit.text), s.prefs_writing,
        ),
    };
    let can_write = s.client.scopes().can_write_settings;
    let dirty = edit.text.trim() != saved.trim();
    let active = can_write && !busy;
    let ready = active && dirty && valid;
    let input = input_field(key, edit, title, title, c, move |root: &mut S| field.edit(write(root)))
        .disabled(!active)
        .on_submit(move |root: &mut S, _| { if ready { field.save(write(root)); } })
        .on_key_preview(move |root: &mut S, ev, _| {
            if active && dirty && ev.key == Key::Escape {
                field.reset(write(root));
                return true;
            }
            false
        });
    let input = if dirty && !valid { input.border(1., c.error.alpha(0.65)) } else { input };
    let mut control = col().gap(6.).w_full();
    if active && dirty {
        let error = format!("Enter 1–{limit} characters on one line.");
        control = control.child(input).child(draft_footer(
            draft_hint(if valid { "Unsaved changes" } else { &error }, !valid, c)
                .w(112.).grow(1.).shrink().min_w(0.),
            Some(secondary_button(
                cancel_key.into(), "Cancel", false, false, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                field.reset(write(root));
                tx.focus(key, tx.by_keys());
            })),
            primary_button(save_key, "Save", !ready, c, move |root: &mut S| field.save(write(root)))
                .label(format!("Save {}", title.to_lowercase())).press_on_return(),
        ));
    } else {
        control = control.child(row().w_full().gap(8.).items_center().child(input).child(
            secondary_button(
                save_key.into(), if busy { "Saving…" } else { "Save" }, false, true, c,
                |_: &mut S| {},
            ).label(if busy { "Save in progress".to_owned() } else { format!("Save {}", title.to_lowercase()) }),
        ));
    }
    preference_row(title, desc, if narrow { control } else { control.w(302.) }, narrow, c)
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

    body = body.child(section(
        "Identity", "Choose the names you and Tot see in conversations.",
        preference_group([
            identity_row(IdentityField::Owner, s, write, narrow, c),
            identity_row(IdentityField::Assistant, s, write, narrow, c),
        ], c), c,
    ));

    let toggle_row = |title: &str, desc: &str, key: &'static str, checked: bool,
                      on_press: fn(&mut DesktopSurfacesState)| {
        preference_row(
            title, desc,
            toggle_pill(key, title, checked, !can_write, c, move |root: &mut S| on_press(write(root))),
            false,
            c,
        )
    };
    body = body.child(section(
        "Conversation", "Set when Tot speaks up and how much detail it shares.",
        preference_group([
        toggle_row(
            "Detailed replies", "Include more background and explain decisions in Tot’s replies.",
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
        ], c), c,
    ));

    #[cfg(not(target_os = "ios"))]
    if let Some(dictation) = &s.dictation_settings {
        body = body.child(section(
            "Dictation", "Manage on-device speech recognition and audio recording.",
            dictation_preference(dictation, &s.speech_download, s.record_audio, write, c), c,
        ));
    }

    let instructions_len = s.instructions_edit.text.chars().count();
    let valid = instructions_len <= 6000;
    let dirty = s.instructions_edit.text != s.host_prefs.custom_instructions;
    let ready = can_write && !s.prefs_writing && dirty && valid;
    let instruction_box = well_box(
        super::ui::neutral_focus(text_input(&s.instructions_edit, BODY), c)
            .key("settings-instructions").w_full().min_h(96.).px(10.).py(8.).color(c.text)
            .label("Custom instructions").disabled(!can_write || s.prefs_writing)
            .placeholder("Example: Lead with the result, then explain the tradeoffs.", c.muted)
            .on_edit(move |root: &mut S| &mut write(root).instructions_edit)
            .on_key_preview(move |root: &mut S, ev, _| {
                if ready && ev.key == Key::Enter && (ev.mods.cmd || ev.mods.ctrl) {
                    write(root).save_instructions_edit();
                    return true;
                }
                false
            }),
        c, 8.,
    );
    let instruction_box = if valid { instruction_box } else { instruction_box.border(1., c.error.alpha(0.65)) };
    let count = match instructions_len {
        0..=6000 => format!("{instructions_len} / 6,000 characters"),
        6001 => "Remove 1 character to save.".into(),
        over => format!("Remove {} characters to save.", over - 6000),
    };
    let status = col().gap(3.).grow(1.).min_w(0.)
        .child(draft_hint(&count, !valid, c))
        .children((dirty && valid).then(|| draft_hint("Unsaved changes", false, c)));
    body.child(section(
        "Custom instructions", "Add standing guidance Tot should follow across conversations.",
        settings_group(
            col().w_full().padding(14.).gap(9.)
                .child(instruction_box)
                .child(draft_footer(
                    status,
                    (can_write && dirty && !s.prefs_writing).then(|| secondary_button(
                        "settings-cancel-instructions".into(), "Cancel", false, false, c, |_: &mut S| {},
                    ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                        let s = write(root);
                        s.instructions_edit = TextEdit::new(&s.host_prefs.custom_instructions);
                        tx.focus("settings-instructions", tx.by_keys());
                    })),
                    primary_button(
                        "settings-save-instructions", if s.prefs_writing { "Saving…" } else { "Save instructions" },
                        !ready, c, move |root: &mut S| write(root).save_instructions_edit(),
                    ).press_on_return(),
                )),
            c, 12.,
        ), c,
    ))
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
        else { ("Edit what Tot remembers. Changes apply to future chats.", false) };
    let submit = entry.clone();
    let shortcut_submit = entry.clone();
    let trigger = format!("memory-edit-{id}");
    let escape_trigger = trigger.clone();
    let input = well_box(
        super::ui::neutral_focus(text_input(&s.memory_edit_draft, BODY), c)
            .key(format!("memory-edit-input-{id}")).label("Memory text")
            .w_full().min_h(80.).px(10.).py(8.).color(c.text)
            .disabled(!writable).placeholder("What should Tot remember?", c.muted)
            .on_edit(move |root: &mut S| &mut write(root).memory_edit_draft)
            .on_key_preview(move |root: &mut S, ev, tx| {
                if !saving && ev.key == Key::Escape {
                    write(root).cancel_memory_edit();
                    tx.focus(escape_trigger.clone(), tx.by_keys());
                    return true;
                }
                if ready && ev.key == Key::Enter && (ev.mods.ctrl || ev.mods.cmd) {
                    write(root).save_memory_edit(shortcut_submit.clone());
                    return true;
                }
                false
            }),
        c, 8.,
    );
    let input = if invalid { input.border(1., c.error.alpha(0.65)) } else { input };
    col().w_full().gap(8.)
        .child(txt("Edit memory", LABEL, c.text))
        .child(input)
        .child(draft_footer(
            draft_hint(note, invalid, c).w(180.).grow(1.),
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
    let escape_trigger = trigger.clone();
    let selected = entry.clone();
    well_box(
        col().key(format!("memory-forget-{id}-box")).w_full().padding(10.).gap(6.)
            .on_key_preview(move |root: &mut S, ev, tx| {
                if ev.key != Key::Escape { return false; }
                write(root).memory_confirm_forget_id = None;
                tx.focus(escape_trigger.clone(), tx.by_keys());
                true
            })
            .child(row().gap(7.).items_center()
                .child(rune::icon(&crate::hugeicons::DELETE, 15.).color(c.error))
                .child(txt("Forget this memory permanently?", LABEL, c.text).w_full().wrap()))
            .child(txt("Tot will stop using it. To set it aside without deleting it, use Archive when available.", META, c.secondary).w_full().wrap())
            .child(row().w_full().flex_wrap().gap(8.).justify_end()
                .child(secondary_button(
                    format!("memory-forget-{id}-cancel"), "Keep memory", false, false, c, |_: &mut S| {},
                ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                    write(root).memory_confirm_forget_id = None;
                    tx.focus(trigger.clone(), tx.by_keys());
                }))
                .child(danger_button(
                    format!("memory-forget-{id}-confirm"), "Forget permanently", disabled, c,
                    move |root: &mut S| write(root).run_memory_mutation(selected.clone(), "forget", None),
                ).press_on_return())),
        c, 8.,
    ).border(1., c.error.alpha(0.40))
}

fn ask_to_forget_memory<S: 'static>(
    id: String, write: fn(&mut S) -> &mut DesktopSurfacesState, disabled: bool, c: &ThemeColors,
) -> El {
    secondary_button(format!("memory-forget-{id}"), "Forget…", false, disabled, c, |_: &mut S| {})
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

    let mut views = segment_track("memory-view", c).label("Memory view").flex_wrap();
    for view_tab in [MemoryViewTab::Current, MemoryViewTab::Review, MemoryViewTab::History] {
        views = views.child(segment(
            format!("memory-view-{}", view_tab.as_wire()), view_tab.label(),
            s.memory_view == view_tab, false, c,
            move |root: &mut S| write(root).set_memory_view(view_tab),
        ).press_on_return());
    }
    let view_row = row().w_full().flex_wrap().gap(8.).items_center().justify_between()
        .child(views)
        .child(super::ui::refresh_button(
            "memory-refresh", "Refresh memory", busy, c,
            move |root: &mut S| write(root).request_memory_load(),
        ));
    let search_dirty = s.memory_search.text.trim() != s.memory_query_applied;
    let can_search = !busy && search_dirty;
    let search_row = row().w_full().gap(8.).items_center()
        .child(input_field(
            "memory-search", &s.memory_search, "Search memories", "Search memories…", c,
            move |root: &mut S| &mut write(root).memory_search,
        ).on_submit(move |root: &mut S, _| {
            if can_search { write(root).apply_memory_search(); }
        }))
        .child(secondary_button(
            "memory-search-go".into(), "Search", false, !can_search, c,
            move |root: &mut S| write(root).apply_memory_search(),
        ).press_on_return());
    let mut filters = col().w_full().padding(12.).gap(10.).child(view_row).child(search_row);
    if !s.memory_query_applied.is_empty() {
        filters = filters.child(row().w_full().flex_wrap().gap(8.).items_center().justify_between()
            .child(txt(&format!("Results for “{}”", s.memory_query_applied), META, c.secondary).grow(1.).min_w(0.).wrap())
            .child(secondary_button(
                "memory-search-clear".into(), "Clear search", false, busy, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                let s = write(root);
                s.memory_search = TextEdit::new("");
                s.apply_memory_search();
                tx.focus("memory-search", tx.by_keys());
            })));
    }
    if let Some(page_data) = &s.memory_data
        && !page_data.scopes.is_empty()
    {
        let mut scopes = row().w_full().flex_wrap().gap(6.).items_center().child(secondary_button(
            "memory-scope-all".into(), "All topics", s.memory_scope.is_empty(), false, c,
            move |root: &mut S| write(root).set_memory_scope(String::new()),
        ));
        for scope in page_data.scopes.iter().take(6) {
            let id = scope.id.clone();
            scopes = scopes.child(secondary_button(
                format!("memory-scope-{}", scope.id), &scope.title, s.memory_scope == scope.id, false, c,
                move |root: &mut S| write(root).set_memory_scope(id.clone()),
            ).max_w(250.));
        }
        filters = filters.child(scopes);
    }
    body = body.child(settings_group(filters, c, 12.));

    if let Some(page_data) = &s.memory_data {
        let (title, detail) = match s.memory_view {
            MemoryViewTab::Current => ("Current memories", "Context Tot can use in later conversations."),
            MemoryViewTab::Review => ("Needs review", "Suggested changes and memories Tot wants you to check."),
            MemoryViewTab::History => ("Memory history", "Past notes and memories you’ve archived."),
        };
        let total = page_data.total;
        let count = if total == 1 { "1 memory".to_owned() } else { format!("{total} memories") };
        body = body.child(row().w_full().flex_wrap().gap(8.).items_center()
            .child(section_header(title, detail, c))
            .child(badge_pill(&count, c.pill, c.secondary)));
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
            body = body.child(settings_group(
                col().w_full().padding(16.).gap(4.).role("status")
                    .child(txt(heading, LABEL, c.text).w_full().wrap())
                    .child(txt(note, BODY, c.secondary).w_full().wrap()),
                c, 12.,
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
                    .padding(14.)
                    .gap(10.);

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
                    list = list.child(settings_group(item.child(memory_editor(entry, &stable_id, s, write, c)), c, 12.)
                        .border(1., c.focus.alpha(0.50)));
                    continue;
                }
                item = item.child(txt(&entry.value, BODY, c.text).w_full().wrap());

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
                if entry.category.is_some() || entry.date.is_some()
                    || (!entry.status.is_empty() && entry.status != "active")
                {
                    item = item.child(meta_row);
                }

                if is_confirming_forget {
                    item = item.child(memory_forget_prompt(entry, &stable_id, write, !can_write || busy, c));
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
                    } else if s.memory_view == MemoryViewTab::History || entry.status == "note" {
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
                            actions = actions.child(ask_to_forget_memory(stable_id.clone(), write, !can_write || busy, c));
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
                        let edit_id = stable_id.clone();
                        let value = entry.value.clone();
                        actions = actions.child(secondary_button(
                            format!("memory-edit-{stable_id}"), "Edit", false, !can_write || busy, c, |_: &mut S| {},
                        ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                            let s = write(root);
                            s.memory_confirm_forget_id = None;
                            s.begin_memory_edit(edit_id.clone(), value.clone());
                            tx.focus(format!("memory-edit-input-{edit_id}"), tx.by_keys());
                        }));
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
                            .child(ask_to_forget_memory(stable_id.clone(), write, !can_write || busy, c));
                    }
                    item = item.child(actions);
                }

                list = list.child(settings_group(item, c, 12.));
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
                        .flex_wrap()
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
