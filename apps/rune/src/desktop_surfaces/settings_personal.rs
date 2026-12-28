//! Personal settings pages: General, Appearance, and Memory.

use super::DesktopSurfacesState;
use super::models::{AppearanceTarget, MemoryViewTab, valid_bot_name, valid_owner_name};
use super::ui::{
    SETTINGS_BODY as BODY, SETTINGS_LABEL as LABEL, SETTINGS_NOTE as META, state_pill, list_row, danger_button, empty_list, icon_button, IconState, input_field,
    preference_row, primary_button, secondary_button, segment, segment_track, settings_list,
    settings_section, toggle_pill, txt,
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
    let ui = style(interface_inter);
    let thread = style(thread_inter);
    use crate::hugeicons::{ARROW_UP, MESSAGE_SQUARE_TEXT};
    super::ui::settings_sheet(
        col().key("appearance-font-live-preview").w_full().gap(10.).padding(12.)
            .child(row().w_full().items_center().gap(8.)
                .child(rune::icon(&MESSAGE_SQUARE_TEXT, 14.).color(c.secondary))
                .child(txt("Sample conversation", META.family(ui), c.secondary)
                    .key("appearance-font-preview").grow(1.).min_w(0.).wrap()))
            .child(row().w_full().justify_end()
                .child(txt("Is the build ready?", BODY.family(thread), c.text)
                    .wrap().px(10.).py(5.).radius(7.).fill(c.pill)))
            .child(col().w_full().gap(5.).py(2.)
                    .child(txt("Tot", LABEL.family(ui), c.text))
                    .child(txt("The next build is ready to review.", BODY.family(thread), c.text)
                        .key("appearance-thread-font-preview").w_full().wrap()))
            .child(row().w_full().px(10.).py(6.).gap(8.).radius(8.)
                .border(1., c.edge_soft).items_center().justify_between()
                .child(txt("Reply to Tot", BODY.family(thread), c.secondary).grow(1.).min_w(0.).wrap())
                .child(el().size(24., 24.).center().radius(6.).fill(c.action)
                    .child(rune::icon(&ARROW_UP, 13.).color(c.on_action)))),
        c, 9.,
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
        ("appearance-font", "Interface font", "Menus, buttons, and labels around conversations.", interface, false),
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

/// A small window in a theme's own colors.
fn palette_preview(colors: &crate::appearance::AppThemeColors, h: f32) -> El {
    row().grow(1.).w(0.).min_w(0.).h(h).gap(5.).padding(5.).fill(colors.canvas)
        .child(col().w(h * 0.22).h_full().gap(4.).padding(4.).radius(4.).fill(colors.sidebar)
            .child(el().h(2.).w_full().radius(1.).fill(colors.sidebar_foreground.alpha(0.45)))
            .child(el().h(5.).w_full().radius(2.).fill(colors.sidebar_row_selected)))
        .child(col().grow(1.).h_full().gap(4.).padding(5.).radius(4.).fill(colors.surface).justify_between()
            .child(el().w_frac(0.7).h(2.).radius(1.).fill(colors.text.alpha(0.44)))
            .child(row().w_full().justify_between().items_center()
                .child(el().grow(1.).w(0.).min_w(0.).max_w(h * 0.3).h(2.).radius(1.).fill(colors.text.alpha(0.24)))
                .child(el().size(8., 8.).radius(3.).fill(colors.message_action))))
}

/// The frame around a pictured choice, ringed in the accent once chosen.
fn picture(content: El, selected: bool, c: &ThemeColors) -> El {
    el().w_full().padding(3.).radius(12.).continuous_corners()
        .border(2., if selected { super::ui::readable_accent(c) } else { rune::Color::TRANSPARENT })
        .child(content.w_full().radius(9.).clip_rounded(9.).continuous_corners()
            .child(el().pin(Some(0.), Some(0.), Some(0.), Some(0.)).radius(9.).continuous_corners()
                .border(1., super::ui::hairline(c)).a11y_hidden()))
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

    let light = &crate::appearance::theme_by_id(&effective.palettes.light).light;
    let dark = &crate::appearance::theme_by_id(&effective.palettes.dark).dark;
    let height = if narrow { 60. } else { 92. };
    let modes = AppearanceMode::ALL.into_iter().fold(
        row().key("appearance-mode").w_full().gap(if narrow { 8. } else { 16. }).role("radiogroup").label("Color mode"),
        |modes, mode| {
            let on = effective.mode == mode;
            let window = match mode {
                AppearanceMode::Light => row().child(palette_preview(light, height)),
                AppearanceMode::Dark => row().child(palette_preview(dark, height)),
                AppearanceMode::System => row().child(palette_preview(light, height)).child(palette_preview(dark, height)),
            };
            modes.child(super::ui::neutral_focus(col(), c).key(format!("appearance-mode-{}", mode.as_wire()))
                .grow(1.).w(0.).min_w(0.).gap(6.).items_center().radius(12.)
                .role("radio").label(format!("{} mode", mode.label())).checked(on)
                .focusable(true).press_on_return().cursor(rune::Cursor::Pointer).hover_group()
                .child(picture(window, on, c))
                .child(txt(mode.label(), if on { LABEL } else { BODY }, if on { c.text } else { c.secondary }).group_color(c.text))
                .on_press(move |root: &mut S| write(root).apply_appearance_change(Some(mode), None, None)))
        },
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
    body = body.child(modes).child(settings_list([
        list_row(preference_row("Theme sync", if can_write_host {
            "Choose where to apply the theme and color mode."
        } else {
            "This connection can only change the theme on this device."
        }, target, narrow, c)),
        list_row(preference_row("Animate the Tot orb", "Follows your system’s reduced motion setting.", motion, false, c)),
    ], c));

    let mut gallery = row().w_full().flex_wrap().gaps(24., 16.).pt(10.);
    for theme in bundled_themes() {
        let light_selected = effective.palettes.light == theme.id;
        let dark_selected = effective.palettes.dark == theme.id;
        let both_selected = light_selected && dark_selected;
        let mut choices = segment_track(format!("theme-palettes-{}", theme.id), c)
            .label(format!("Use {} for", theme.label)).w_full();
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
            })).px(6.).grow(1.));
        }
        let used = light_selected || dark_selected;
        gallery = gallery.child(col().key(format!("theme-row-{}", theme.id)).w(196.).min_w(196.).grow(1.).gap(8.)
            .child(picture(row().child(palette_preview(&theme.light, 58.)).child(palette_preview(&theme.dark, 58.)), used, c))
            .child(txt(&theme.label, LABEL, c.text).key("theme-name").w_full().px(4.).wrap())
            .child(choices));
    }
    body = body.child(settings_section("Themes", Some("Choose a theme for each mode or use one for both."),
        None, gallery, c));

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
        .child(state_pill(&status, c.pill, if state.repair || state.directory.is_none() { c.error } else { c.secondary }))
        .children(action);
    let model = col().w_full().gap(8.)
        .child(preference_row("Speech model", detail, trailing, narrow, c))
        .children(download.error.as_ref().map(|error| {
            txt(error, META, c.error).role("status").w_full().wrap()
        }));

    settings_list([
        list_row(model),
        list_row(preference_row(
            "Record audio for models",
            "Upload the recording as a draft attachment for models that accept audio.",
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

fn draft_footer(note: El, cancel: Option<El>, save: El) -> El {
    row().w_full().flex_wrap().gap(8.).items_center().justify_end()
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

/// A name under its label, saved on its own. Save and Cancel appear once there is something to save.
fn identity_field<S: 'static>(
    field: IdentityField, s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState, c: &ThemeColors,
) -> El {
    let (key, save_key, cancel_key, title, edit, saved, limit, valid, busy) = match field {
        IdentityField::Owner => (
            "settings-owner-name", "settings-save-owner-name", "settings-cancel-owner-name", "Your name",
            &s.owner_name_edit, s.owner_name_saved.as_deref().unwrap_or(""), 80,
            valid_owner_name(&s.owner_name_edit.text), s.owner_save.is_pending(),
        ),
        IdentityField::Assistant => (
            "settings-nickname", "settings-save-nickname", "settings-cancel-nickname", "Assistant name",
            &s.nickname_edit, s.host_prefs.nickname.as_str(), 32,
            valid_bot_name(&s.nickname_edit.text), s.prefs_writing,
        ),
    };
    let can_write = s.client.scopes().can_write_settings;
    let dirty = edit.text.trim() != saved.trim();
    let active = can_write && !busy;
    let ready = active && dirty && valid;
    let input = input_field(key, edit, title, title, c, move |root: &mut S| field.edit(write(root)))
        .py(12.).min_h(42.).disabled(!active)
        .on_submit(move |root: &mut S, _| { if ready { field.save(write(root)); } })
        .on_key_preview(move |root: &mut S, ev, _| {
            if active && dirty && ev.key == Key::Escape {
                field.reset(write(root));
                return true;
            }
            false
        });
    let input = if dirty && !valid { input.border(1., c.error.alpha(0.65)) } else { input };
    let control = col().w_full().gap(6.)
        .child(txt(title, META, c.secondary).w_full())
        .child(row().w_full().child(input));
    if busy && dirty {
        control.child(draft_hint("Saving…", false, c))
    } else if active && dirty {
        let error = format!("Enter 1–{limit} characters on one line.");
        control.child(draft_footer(
            draft_hint(if valid { "Not saved" } else { &error }, !valid, c)
                .w(64.).grow(1.).shrink().min_w(64.),
            Some(secondary_button(
                cancel_key.into(), "Cancel", false, false, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                field.reset(write(root));
                tx.focus(key, tx.by_keys());
            })),
            primary_button(save_key, "Save", !ready, c, move |root: &mut S| field.save(write(root)))
                .label(format!("Save {}", title.to_lowercase())).press_on_return(),
        ))
    } else {
        control
    }
}

const ORB_SIZE: f32 = 84.;
/// How far the orb's picture runs past its circle, so the clip draws a clean edge on any display.
const ORB_BLEED: f32 = 4.;
pub(crate) const ORB_PICTURE: f32 = ORB_SIZE + 2. * ORB_BLEED;

/// Who is talking: Tot's own orb beside the two names.
fn identity<S: 'static>(
    s: &DesktopSurfacesState, write: fn(&mut S) -> &mut DesktopSurfacesState,
    orb: Option<El>, narrow: bool, c: &ThemeColors,
) -> El {
    let names = [IdentityField::Assistant, IdentityField::Owner]
        .map(|field| el().grow(1.).w(0.).min_w(0.).child(identity_field(field, s, write, c)));
    let names = if narrow { row().w_full().gap(12.) } else { row().grow(1.).min_w(0.).gap(16.) }
        .items_start().children(names);
    let orb = orb.map(|orb| el().key("settings-orb").role("img").label("Tot")
        .size(ORB_SIZE, ORB_SIZE).radius(ORB_SIZE / 2.).clip_rounded(ORB_SIZE / 2.)
        .child(orb.absolute(-ORB_BLEED, -ORB_BLEED)));
    if narrow {
        col().w_full().gap(20.).items_center().children(orb).child(names)
    } else {
        row().w_full().gap(28.).items_center().children(orb).child(names)
    }.key("settings-identity").role("group").label("Names")
}

pub fn settings_general_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
    narrow: bool,
    orb: Option<El>,
) -> El {
    let can_write = s.client.scopes().can_write_settings;

    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view host settings, but not change them. You can still change settings that only affect this device.",
            c,
        ));
    }

    body = body.child(identity(s, write, orb, narrow, c));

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
            "Detailed replies", "Include more background and explain decisions.",
            "settings-detailed-replies", s.host_prefs.detailed_replies, DesktopSurfacesState::toggle_detailed_replies,
        ),
        toggle_row(
            "Progress updates", "Show updates while Tot works.",
            "settings-progress-updates", s.host_prefs.progress_updates, DesktopSurfacesState::toggle_progress_updates,
        ),
        toggle_row(
            "Suggested replies", "Press Tab to accept or Esc to dismiss.",
            "settings-prompt-suggestions", s.host_prefs.prompt_suggestions, DesktopSurfacesState::toggle_prompt_suggestions,
        ),
    ], c), c));

    let instructions_len = s.instructions_edit.text.chars().count();
    let valid = instructions_len <= 6000;
    let dirty = s.instructions_edit.text != s.host_prefs.custom_instructions;
    let ready = can_write && !s.prefs_writing && dirty && valid;
    let instruction_box = super::ui::field_box(
        super::ui::neutral_focus(text_input(&s.instructions_edit, BODY), c)
            .key("settings-instructions").w_full().min_h(118.).px(14.).py(12.).color(c.text)
            .label("Custom instructions").disabled(!can_write || s.prefs_writing)
            .placeholder("Lead with the result, then explain the tradeoffs.", c.muted)
            .on_edit(move |root: &mut S| &mut write(root).instructions_edit)
            .on_key_preview(move |root: &mut S, ev, _| {
                if ready && ev.key == Key::Enter && (ev.mods.cmd || ev.mods.ctrl) {
                    write(root).save_instructions_edit();
                    return true;
                }
                false
            }),
        c, super::ui::SETTINGS_RADIUS,
    );
    let instruction_box = if valid { instruction_box } else { instruction_box.border(1., c.error.alpha(0.65)) };
    let count = match instructions_len {
        0..=6000 => format!("{instructions_len} / 6,000 characters"),
        6001 => "Remove 1 character to save.".into(),
        over => format!("Remove {} characters to save.", over - 6000),
    };
    let mut editor = col().w_full().gap(10.).pt(8.).child(instruction_box);
    if s.prefs_writing && dirty {
        editor = editor.child(draft_hint("Saving…", false, c));
    } else if can_write && dirty {
        editor = editor.child(draft_footer(
            draft_hint(&count, !valid, c).w(150.).grow(1.).shrink().min_w(0.),
            Some(secondary_button(
                "settings-cancel-instructions".into(), "Cancel", false, false, c, |_: &mut S| {},
            ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                let s = write(root);
                s.instructions_edit = TextEdit::new(&s.host_prefs.custom_instructions);
                tx.focus("settings-instructions", tx.by_keys());
            })),
            primary_button(
                "settings-save-instructions", "Save instructions",
                !ready, c, move |root: &mut S| write(root).save_instructions_edit(),
            ).press_on_return(),
        ));
    }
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
        else { ("Edit what Tot remembers. Changes apply to future chats.", false) };
    let submit = entry.clone();
    let shortcut_submit = entry.clone();
    let trigger = format!("memory-edit-{id}");
    let escape_trigger = trigger.clone();
    let input = super::ui::field_box(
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
    super::ui::settings_sheet(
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
    let mut filters = col().w_full().gap(10.)
        .child(row().w_full().flex_wrap().gap(8.).items_center().justify_between()
            .child(views)
            .child(super::ui::refresh_button(
                "memory-refresh", "Refresh memory", busy, c,
                move |root: &mut S| write(root).request_memory_load(),
            )))
        .child(row().w_full().gap(8.).items_center()
            .child(input_field(
                "memory-search", &s.memory_search, "Search memories", "Search memories", c,
                move |root: &mut S| &mut write(root).memory_search,
            ).on_submit(move |root: &mut S, _| {
                if can_search { write(root).apply_memory_search(); }
            }))
            .children(search_dirty.then(|| secondary_button(
                "memory-search-go".into(), "Search", false, !can_search, c,
                move |root: &mut S| write(root).apply_memory_search(),
            ).press_on_return())));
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
        filters = filters.child(scopes);
    }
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
    body = body.child(filters.mb(super::ui::TOOLBAR_LIFT / 2.));

    if let Some(page_data) = &s.memory_data {
        let detail = match s.memory_view {
            MemoryViewTab::Current => "Context Tot can use in later conversations.",
            MemoryViewTab::Review => "Suggested changes and memories Tot wants you to check.",
            MemoryViewTab::History => "Past notes and memories you’ve archived.",
        };
        let count = match page_data.total {
            Some(1) => "1 memory".to_owned(),
            Some(total) => format!("{total} memories"),
            None => format!("{} shown", page_data.entries.len()),
        };
        let caption = row().w_full().gap(8.).items_center().flex_wrap()
            .child(txt(detail, META, c.secondary).grow(1.).min_w(150.).wrap())
            .child(txt(&count, META, c.secondary).role("status"));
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
            body = body.child(col().w_full().gap(8.).child(caption).child(empty_list(heading, note, c)));
        } else {
            let locked = !can_write || busy;
            let mut list = Vec::new();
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

                let mut item = col().key(format!("memory-entry-{stable_id}")).w_full()
                    .py(super::ui::ROW_Y).gap(8.);

                if proposal {
                    if let Some(curr) = &entry.current_value {
                        item = item.child(super::ui::settings_sheet(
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
                    list.push(item.child(memory_editor(entry, &stable_id, s, write, c)));
                    continue;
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
                if is_confirming_forget {
                    // The confirmation below replaces the row's actions.
                } else if proposal {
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
                if is_confirming_forget {
                    item = item.child(memory_forget_prompt(entry, &stable_id, write, locked, c));
                }
                list.push(item);
            }
            body = body.child(col().w_full().gap(8.).child(caption).child(settings_list(list, c)));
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
        body = body.child(txt("Loading memories…", BODY, c.secondary));
    }

    body
}
