use super::{Colors, META, composer_commands, glyph, label};
use crate::{State, dictation::Phase, icons};
use rune::{Cursor, El, el, row};

fn supports_audio(s: &State, text: Option<&str>) -> bool {
    let Some(catalog) = s.surfaces.lead_model_data.as_ref() else { return false };
    let recipient = (s.page == crate::Page::Main).then(|| match text {
        Some(text) => composer_commands::delivery_address(s, text).0,
        None => composer_commands::delivery_address(s, &s.composed_text()).0,
    }).flatten();
    if s.page == crate::Page::Main && recipient.is_none()
        && catalog.coordinator_backend.as_deref() == Some("tot-provider") {
        return catalog.direct_audio;
    }
    let selected = match &s.page {
        crate::Page::Project(id) => s.catalog.project_bots.iter().find(|p| p.id == *id).and_then(|p| p.model.as_ref()),
        crate::Page::Persona { id, .. } => s.persona(id).and_then(|p| p.model.as_ref()),
        crate::Page::Main => recipient.and_then(|to| if to.project {
            s.catalog.project_bots.iter().find(|p| p.id == to.id).and_then(|p| p.model.as_ref())
        } else {
            s.persona(&to.id).and_then(|p| p.model.as_ref())
        }),
        _ => return false,
    };
    let Some((provider, model)) = selected.map(|m| (&m.provider_id, &m.model_id))
        .or_else(|| catalog.selection.as_ref().map(|m| (&m.provider_id, &m.model_id))) else { return false };
    catalog.providers.iter().any(|p| p.provider_instance_id == *provider && p.is_ready()
        && p.models.iter().any(|m| m.id == *model && m.supports_audio_input))
}

pub(crate) fn recording_error(s: &State, text: Option<&str>) -> Option<&'static str> {
    let bytes: u64 = s.attachments.entries(&s.page).iter().filter_map(|draft| {
        if let crate::attachments::DraftStatus::Ready(a) = &draft.status
            && a.mime_type == "audio/wav" { Some(a.size_bytes) } else { None }
    }).sum();
    if bytes > 50 * 1024 * 1024 {
        Some("Send up to 50 MiB of recordings at a time.")
    } else if bytes > 0 && !supports_audio(s, text) {
        Some("Choose a model that accepts audio or remove the recording.")
    } else { None }
}

pub(crate) fn poll(s: &mut State, tx: &mut rune::Tx) -> bool {
    if s.dictation.phase().is_none() {
        return false;
    }
    let mini_chat = s.work_area
        && !s.narrow.get()
        && s.work_area_state.bench.overlay()
        && s.work_area_state.mini_chat.open
        && super::conversation_shown_under_work_area(s);
    if !s.can_chat || !(super::conversation_shown(s) || mini_chat) {
        s.dictation.cancel();
        return true;
    }
    let recipient = composer_commands::recipient(s).cloned();
    let changed = s.dictation.poll(&mut s.editor, recipient.as_ref());
    if let Some(wav) = s.dictation.audio.take() {
        let page = s.page.clone();
        let entries = s.attachments.entries(&page);
        let name = (1..).map(|n| format!("Voice {n}.wav"))
            .find(|name| entries.iter().all(|a| a.name != *name)).unwrap();
        s.attachment_note = s.attachments.add_bytes(page.clone(), &name, "audio/wav", wav.into(),
            &s.host, s.wake.as_ref()).map(|note| (page, note));
    }
    if s.dictation.phase() == Some(Phase::Recording) {
        tx.wake_after(std::time::Duration::from_millis(40));
    }
    if changed && s.dictation.phase().is_none() && matches!(tx.focused(), Some("dictation-cancel" | "dictation-finish")) {
        tx.focus_when_shown("message", false);
    }
    changed
}

pub(super) fn focus_key(s: &State) -> &'static str {
    if s.dictation.phase().is_some() { "dictation-cancel" } else { "message" }
}

pub(super) fn button(s: &State, c: &Colors) -> Option<El> {
    if s.embedded || s.dictation.phase().is_some() { return None; }
    let enabled = s.voice.is_none();
    let raw = s.surfaces.record_audio && s.accepts_attachments() && supports_audio(s, None);
    let help = if raw && enabled {
        "Record audio. Finish to attach a WAV to this draft on your Tot host."
    } else if enabled {
        "Dictate message. Audio stays on this device."
    } else {
        "End Live Voice to dictate"
    };
    Some(
        el().key("dictation-button")
            .size(44., 44.)
            .center()
            .pl(8.)
            .self_end()
            .role("button")
            .label(if raw { "Record audio" } else { "Dictate message" })
            .help(help)
            .focusable(true)
            .disabled(!enabled)
            .child(
                el().key("dictation-face").size(24., 24.)
                    .center()
                    .radius(12.)
                    .fill(c.pill)
                    .child(if raw {
                        row().items_center().gap(1.5).a11y_hidden().children([5., 10., 14., 8., 4.].into_iter()
                            .map(|height| el().w(1.5).h(height).radius(1.).fill(if enabled { c.accent } else { c.muted })))
                    } else {
                        glyph(&icons::MIC, 13., if enabled { c.text } else { c.muted })
                    }),
            )
            .on_press_tx(move |s: &mut State, tx| {
                if s.can_chat && s.voice.is_none() && s.dictation.phase().is_none() {
                    let recipient = composer_commands::recipient(s).cloned();
                    if raw && s.attachments.entries(&s.page).len() >= crate::attachments::MAX_ATTACHMENTS {
                        s.dictation.notice = Some("Remove an attachment before recording.".into());
                        return;
                    }
                    if !raw && s.surfaces.speech_download.active() {
                        s.dictation.setup = true;
                    } else {
                        s.dictation.start(s.wake.clone(), recipient, raw);
                    }
                    s.browser.composer_focused();
                    tx.focus_when_shown(focus_key(s), false);
                }
            }),
    )
}

fn cancel(s: &mut State, tx: &mut rune::Tx) {
    s.dictation.cancel();
    s.browser.composer_focused();
    tx.focus_when_shown("message", false);
}

fn waveform(s: &State, c: &Colors) -> El {
    let levels = s.dictation.levels();
    let moving = s.activity.motion_allowed(s.surfaces.motion_enabled());
    let bars = levels.iter().enumerate().map(|(i, &value)| {
        let level = f32::from(if moving { value } else { levels.last().copied().unwrap_or(0) }) / 100.;
        let edge = ((i + 1).min(levels.len() - i) as f32 / 6.).min(1.);
        let tint = c.secondary.mix(c.accent, level);
        el().w(0.).grow(1.).max_w(3.).h(3. + 27. * level * edge).radius(1.5)
            .fill(tint.alpha((0.4 + level * 0.6) * edge))
    });
    row().key("dictation-waveform").h(32.).grow(1.).min_w(0.).items_center().justify_between()
        .gap(1.).mx(8.).a11y_hidden().instant_changes().children(bars)
}

pub(super) fn recording_controls(s: &State, c: &Colors) -> Option<El> {
    let phase = s.dictation.phase()?;
    let raw = s.dictation.raw();
    let (status, description) = match phase {
        Phase::Recording if raw => ("", "Recording audio for the draft"),
        Phase::Recorded if raw => ("Mic off", "Five-minute limit reached. Finish to attach audio."),
        Phase::Transcribing if raw => ("Attaching…", "Preparing audio attachment"),
        Phase::Preparing => ("Preparing mic…", "Preparing microphone"),
        Phase::Recording => ("", "Recording. Finish to transcribe on this device."),
        Phase::Recorded => ("Mic off", "Microphone off after five minutes. Finish to transcribe on this device."),
        Phase::Transcribing => ("Transcribing…", "Transcribing dictation"),
    };
    let discarding = phase == Phase::Transcribing;
    let show_status_dot = !status.is_empty() && (!discarding || raw);
    let can_finish = matches!(phase, Phase::Recording | Phase::Recorded);
    let voice_action = |key, accessible, primary| {
        let face = el().size(31., 31.).center().radius(15.5);
        let face = if primary {
            face.gradient(c.action_top, c.action).border_gradient(1., c.shine, c.edge_soft)
                .shadow(1., 3., c.shadow.alpha(0.24)).child(glyph(&icons::CHECK, 16., c.on_action))
        } else {
            super::selected_fill(face, c).child(glyph(&icons::CLEAR, 14., c.text))
        };
        el().key(key).size(44., 44.).center().radius(22.)
            .role("button").label(accessible).help(accessible).focusable(true).press_on_return()
            .focus_border(c.accent).hover_fill(c.hover).cursor(Cursor::Pointer)
            .on_key(|s: &mut State, ev, tx| {
                if ev.key != rune::Key::Escape { return false; }
                cancel(s, tx);
                true
            })
            .child(face.a11y_hidden())
    };
    Some(row().key("composer-voice-row").w_full().h(44.).pl(16.).pr(4.).items_center()
        .transition_motion(rune::Curve::tween(0.12, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
        .child(row().grow(1.).min_w(0.).gap(6.).items_center().role("status").label(description).help(description).instant_changes()
            .children(show_status_dot.then(|| el().size(7., 7.).radius(3.5).fill(c.secondary).a11y_hidden()))
            .children((!status.is_empty()).then(|| label(status, META, c.text).key("dictation-phase-label").min_w(0.).shrink().truncate().a11y_hidden()))
            .children(matches!(phase, Phase::Recording | Phase::Recorded).then(|| waveform(s, c))))
        .child(voice_action("dictation-cancel", if raw { "Discard recording" } else if discarding { "Discard transcript" } else { "Cancel dictation" }, false)
            .on_press_tx(cancel))
        .child(voice_action("dictation-finish", if raw { "Attach recording" } else { "Finish dictation" }, true)
            .help(if raw { "Attach recording to draft" } else { "Finish recording and transcribe on this device" })
            .disabled(!can_finish)
            .layer_opacity(if can_finish { 1. } else { 0.55 })
            .on_press_tx(|s: &mut State, tx| {
                s.dictation.finish();
                tx.focus("dictation-cancel", false);
            })))
}

pub(super) fn status(s: &State, c: &Colors, width: f32) -> Option<El> {
    if s.dictation.setup {
        let download = &s.surfaces.speech_download;
        let ready = !download.active() && download.percent == 100 && download.error.is_none();
        let message = if download.active() {
            format!("Downloading English dictation… {}%", download.percent)
        } else if let Some(error) = &download.error {
            error.clone()
        } else if ready {
            "Dictation is ready. Tap the microphone to start.".into()
        } else {
            "Download English dictation once (731 MB). Audio stays on this device.".into()
        };
        let action = if download.active() { "Cancel" } else if ready { "Done" } else { "Download" };
        return Some(row().key("dictation-setup").w(width).px(10.).py(4.).items_center().gap(8.)
            .child(label(&message, META, if download.error.is_some() { c.error } else { c.secondary })
                .role("status").min_w(0.).grow(1.).wrap_anywhere())
            .child(el().key("dictation-download").role("button").label(action)
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .h(30.).px(10.).radius(7.).center().fill(c.pill).hover_fill(c.hover)
                .child(label(action, META, c.text))
                .on_press(move |s: &mut State| {
                    if s.surfaces.speech_download.active() {
                        s.surfaces.speech_download.cancel();
                        s.dictation.setup = false;
                    } else if ready { s.dictation.setup = false; }
                    else { s.surfaces.speech_download.start(s.wake.clone()); }
                }))
            .children((!ready && !download.active()).then(|| el().key("dictation-dismiss-setup")
                .role("button").label("Dismiss dictation setup").size(28., 30.).center()
                .cursor(Cursor::Pointer).focusable(true).press_on_return().radius(6.).hover_fill(c.hover)
                .child(glyph(&icons::CLEAR, 13., c.secondary))
                .on_press(|s: &mut State| s.dictation.setup = false))));
    }
    if !s.dictation.preview.is_empty() {
        let preview = &s.dictation.preview;
        let index = preview.char_indices().rev().nth(139).map_or(0, |(i, _)| i);
        return Some(label(&preview[index..], META, c.secondary).key("dictation-live")
            .w(width).px(10.).py(4.).wrap_anywhere().max_lines(4));
    }
    let message = s.dictation.notice.as_deref()?;
    let color = c.error;
    Some(row()
        .key("dictation-status")
        .w(width)
        .min_w(0.)
        .px(10.)
        .py(2.)
        .items_center()
        .gap(8.)
        .role("status")
        .label(message)
        .child(
            label(message, META, color)
                .grow(1.)
                .min_w(0.)
                .wrap_anywhere(),
        )
        .child(
            el().key("dictation-dismiss")
                .size(26., 26.)
                .center()
                .radius(6.)
                .hover_fill(c.hover)
                .role("button")
                .label("Dismiss dictation notice")
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child(glyph(&icons::CLEAR, 13., c.secondary))
                .on_press(|s: &mut State| s.dictation.notice = None),
        ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Page,
        host::{ActivityWorker, CoordinatorSession},
        local_startup::view,
        tests::{find, press, settle, state},
    };
    use rune::{Env, Key, KeyEvent, Runtime};

    fn assert_compact_pair(rt: &Runtime<State>) {
        let [x, y, w, h] = find(rt, "dictation-button").unwrap();
        let [action_x, action_y, action_w, action_h] = find(rt, "send-button").unwrap();
        let [face_x, face_y, face_w, face_h] = find(rt, "dictation-face").unwrap();
        assert_eq!((w, h, action_w, action_h), (44., 44., 44., 44.));
        assert_eq!(y, action_y);
        assert_eq!(x + w, action_x, "the hit targets meet without overlapping");
        assert_eq!((face_w, face_h), (24., 24.));
        assert_eq!(face_y + face_h / 2., y + h / 2.);
        assert!(face_x + face_w <= action_x);
        assert!(action_x + 7. - face_x - face_w <= 14., "the face sits close to Send or Stop");
    }

    #[test]
    fn dictation_and_stop_are_separate_while_the_bot_and_workers_are_running() {
        for page in [Page::Main, Page::Project("project".into())] {
            for width in [390., 1280.] {
                let mut s = state("http://127.0.0.1:1", false);
                s.page = page.clone();
                s.can_operate = true;
                s.catalog.activity_workers = Some(
                    (0..4)
                        .map(|n| ActivityWorker {
                            thread_id: format!("worker-{n}"),
                            root_thread_id: "bot-thread".into(),
                            title: format!("Worker {n}"),
                        })
                        .collect(),
                );
                if page == Page::Main {
                    s.activity.set_coordinator_session_for_test(Some(CoordinatorSession {
                        id: "main".into(),
                        epoch: Some("epoch".into()),
                        state: "running".into(),
                        thread_id: Some("main-thread".into()),
                        active_run_id: Some("main-run".into()),
                        ..Default::default()
                    }));
                } else {
                    let project = &mut s.catalog.project_bots[0];
                    project.attention = None;
                    project.working = true;
                    project.active_run_id = Some("project-run".into());
                }
                let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
                rt.frame(0.);
                let assert_controls = |rt: &Runtime<State>| {
                    let elements = rt.elements();
                    let by_key = |key| elements.iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
                    let mic = by_key("dictation-button");
                    let stop = by_key("send-button");
                    assert_eq!((mic.role, mic.label.as_deref()), ("button", Some("Dictate message")));
                    assert_eq!((stop.role, stop.label.as_deref()), ("button", Some("Stop this turn")));
                    assert_compact_pair(rt);
                    assert!(stop.rect[0] + stop.rect[2] <= width);
                    let activity = by_key("composer-activity").label.as_deref().unwrap();
                    assert!(activity.contains("4 workers running"), "{activity}");
                };
                assert_controls(&rt);
                press(&mut rt, "message");
                rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
                rt.frame(0.);
                assert_eq!(rt.presented_focus_key(), Some("dictation-button"));

                let (recording, complete) = crate::dictation::tests::fixture();
                rt.update(|s, tx| {
                    s.dictation = recording;
                    tx.focus_when_shown(focus_key(s), true);
                });
                rt.frame(1. / 60.);
                assert!(find(&rt, "composer-input-row").is_none());
                assert_eq!(rt.presented_focus_key(), Some("dictation-cancel"));
                for key in ["dictation-cancel", "dictation-finish"] {
                    let [x, y, w, h] = find(&rt, key).unwrap();
                    let hit = rt.element_at_with(x + w / 2., y + h / 2., rune::Pick::new().interactive(true));
                    assert_eq!(hit.as_ref().and_then(|element| element.key()), Some(key));
                }
                settle(&mut rt);
                assert!(find(&rt, "message").is_none() && find(&rt, "send-button").is_none());
                assert_eq!(rt.presented_focus_key(), Some("dictation-cancel"));
                if width < 500. {
                    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
                } else {
                    press(&mut rt, "dictation-cancel");
                }
                settle(&mut rt);
                complete(Ok("Discarded.".into()));
                rt.update(|s, tx| assert!(!poll(s, tx)));
                settle(&mut rt);
                assert_controls(&rt);
                assert_eq!(rt.presented_focus_key(), Some("message"));
                assert_eq!(rt.state.editor.text, "");
                assert!(!rt.state.outbox.has_entries(&page));
            }
        }
    }

    #[test]
    fn recording_support_follows_the_exact_model_and_preserves_the_draft() {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Main;
        s.editor.replace_text("Caption");
        let data = serde_json::json!({
            "selection": {"providerId":"codex", "modelId":"audio"},
            "discovery":{"providers":[{"providerInstanceId":"codex","canRunChildTask":true,
                "models":[{"id":"audio"},{"id":"text"}]}]},
            "coordinator":{"composerCatalog":{"providers":[{"providerInstanceId":"codex",
                "models":[{"id":"audio","supportsAudioInput":true},{"id":"text"}]}]}}
        });
        s.surfaces.lead_model_data = Some(crate::desktop_surfaces::LeadModelSnapshot::from_state_json(&data));
        assert!(supports_audio(&s, None));
        let wav = crate::dictation::local::wav(&[123; 16000]);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav.len(), 32044);
        let attachment = serde_json::from_value(serde_json::json!({
            "id":"voice", "name":"Voice 1.wav", "mimeType":"audio/wav", "sizeBytes":wav.len(), "type":"file"
        })).unwrap();
        s.attachments.restore(Page::Main, vec![attachment]);
        assert!(recording_error(&s, None).is_none());
        s.surfaces.lead_model_data.as_mut().unwrap().selection.as_mut().unwrap().model_id = "text".into();
        assert!(recording_error(&s, None).is_some());
        assert!(!s.deliver("Caption".into()));
        assert_eq!(s.attachments.entries(&Page::Main).len(), 1);
        assert_eq!(s.editor.text, "Caption");

        let project = &mut s.catalog.project_bots[0];
        project.model = Some(crate::host::ProjectModel {
            provider_id: "codex".into(), model_id: "audio".into(), options: Default::default(),
        });
        let recipient = project.id.clone();
        s.editor.replace_text("  /field-notes Caption");
        assert!(super::super::composer_files::send_ready(&s));
        assert!(recording_error(&s, None).is_none());
        assert!(!s.deliver("Caption".into()));
        assert_eq!(s.attachments.entries(&Page::Main).len(), 1);

        s.editor.replace_text("Caption");
        s.reply_drafts.insert(Page::Main, crate::workspace_view::message_actions::Reply {
            id: "previous-message".into(), excerpt: "Project reply".into(), recipient: Some(recipient),
        });
        assert!(recording_error(&s, None).is_none());
        assert!(super::super::composer_files::send_ready(&s));
    }

    #[test]
    fn setup_can_be_dismissed_without_recording_or_changing_the_draft() {
        let mut s = state("http://127.0.0.1:1", false);
        s.dictation.setup = true;
        s.editor.replace_text("My draft");
        let mut rt = Runtime::new(s, super::super::view, (390., 850.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "dictation-download").is_some());
        press(&mut rt, "dictation-dismiss-setup");
        assert!(!rt.state.dictation.setup);
        assert!(rt.state.dictation.phase().is_none());
        assert_eq!(rt.state.editor.text, "My draft");
    }

    #[test]
    fn dictation_voice_row_restores_draft_and_appends_only_on_finish() {
        for width in [390., 1280.] {
            let mut s = state("http://127.0.0.1:1", false);
            s.editor = rune::TextEdit::new("Original draft.");
            s.attachments.restore(Page::Main, vec![serde_json::from_value(serde_json::json!({
                "id":"notes","name":"Notes.pdf","mimeType":"application/pdf","sizeBytes":100
            })).unwrap()]);
            let (dictation, complete) = crate::dictation::tests::fixture();
            s.dictation = dictation;
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            settle(&mut rt);
            let voice_row = find(&rt, "composer-voice-row").unwrap();
            let attachments = find(&rt, "attachment-strip").unwrap();
            let hit = |key| {
                let [x, y, w, h] = find(&rt, key).unwrap();
                assert!(w >= 44. && h == 44.);
                assert!(x >= voice_row[0] && x + w <= voice_row[0] + voice_row[2]);
                [x, y, w, h]
            };
            let wave = find(&rt, "dictation-waveform").unwrap();
            assert!((wave[0] - voice_row[0] - 24.).abs() <= 0.5, "waveform starts after only the row and waveform padding");
            let cancel = hit("dictation-cancel");
            let finish = hit("dictation-finish");
            assert!(cancel[0] + cancel[2] <= finish[0]);
            assert!(find(&rt, "message").is_none() && find(&rt, "send-button").is_none());
            let elements = rt.elements();
            let by_key = |key| elements.iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
            assert!(elements.iter().any(|element| {
                element.role == "status"
                    && element.label.as_deref() == Some("Recording. Finish to transcribe on this device.")
            }));
            assert_eq!(
                by_key("dictation-finish").label.as_deref(),
                Some("Finish dictation")
            );
            assert_eq!(
                by_key("dictation-cancel").label.as_deref(),
                Some("Cancel dictation")
            );
            rt.update(|_, tx| tx.focus("dictation-cancel", true));
            rt.frame(0.);
            rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
            rt.frame(0.);
            assert_eq!(rt.presented_focus_key(), Some("dictation-finish"));
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            rt.frame(0.);
            assert_eq!(rt.state.editor.text, "Original draft.");
            assert_eq!(rt.presented_focus_key(), Some("dictation-cancel"));
            assert!(find(&rt, "dictation-waveform").is_none());
            let transcribing = find(&rt, "dictation-phase-label").unwrap();
            assert!((transcribing[0] - voice_row[0] - 16.).abs() <= 0.5,
                "the transcribing label starts at the row padding, without a status dot");
            assert_eq!(find(&rt, "composer-voice-row").unwrap(), voice_row);
            assert_eq!(find(&rt, "attachment-strip").unwrap(), attachments);
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.label.as_deref() == Some("Transcribing dictation"))
            );
            complete(Ok("Dictated words.".into()));
            rt.update(|s, tx| assert!(poll(s, tx)));
            rt.frame(1. / 60.);
            assert!(find(&rt, "composer-voice-row").is_none());
            assert_eq!(rt.presented_focus_key(), Some("message"));
            settle(&mut rt);
            assert_eq!(rt.state.editor.text, "Original draft. Dictated words.");
            assert!(!rt.state.outbox.is_sending(&Page::Main));
            assert!(find(&rt, "dictation-cancel").is_none());
            assert_eq!(rt.presented_focus_key(), Some("message"));
            assert_eq!(find(&rt, "attachment-strip").unwrap(), attachments);
            assert_compact_pair(&rt);

            let (recording, complete) = crate::dictation::tests::fixture();
            rt.update(|s, tx| {
                s.dictation = recording;
                tx.focus_when_shown(focus_key(s), true);
            });
            settle(&mut rt);
            complete(Err("Microphone unavailable.".into()));
            rt.update(|s, tx| assert!(poll(s, tx)));
            settle(&mut rt);
            assert_eq!(rt.state.editor.text, "Original draft. Dictated words.");
            assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 1);
            assert_eq!(rt.presented_focus_key(), Some("message"));
            assert!(rt.elements().iter().any(|e| e.role == "status" && e.label.as_deref() == Some("Microphone unavailable.")));
        }
    }

    #[test]
    #[ignore = "writes native visual evidence to TOT_DICTATION_SNAP_DIR"]
    fn dictation_controls_native_snapshots() {
        let dir = std::env::var("TOT_DICTATION_SNAP_DIR").unwrap();
        for (name, size) in [("narrow", "390x760"), ("wide", "1280x760")] {
            for recording in [false, true] {
                let spec = rune::AppSpec {
                    fonts: crate::APP_FONTS, families: crate::APP_FAMILIES,
                    ..rune::AppSpec::new("Composer actions fixture", (1280., 760.), || unreachable!(), view)
                };
                let mode = if recording { "recording" } else { "idle-stop" };
                let out = format!("{dir}/{name}-{mode}.png");
                rune::App::new(spec).init(move || {
                    let mut s = state("http://127.0.0.1:1", false);
                    s.page = Page::Project("project".into());
                    s.can_operate = true;
                    s.catalog.project_bots[0].working = true;
                    s.catalog.project_bots[0].active_run_id = Some("project-run".into());
                    if recording {
                        s.editor = rune::TextEdit::new("Keep the draft while recording.");
                        s.dictation = crate::dictation::tests::waveform_fixture();
                    }
                    s
                })
                .args(["--snap", &out, "--size", size, "--theme", "dark", "--settle"].map(String::from))
                .try_run().unwrap();
            }
        }
    }

    #[test]
    fn switching_conversations_discards_an_in_flight_transcript() {
        let mut s = state("http://127.0.0.1:1", false);
        let (dictation, complete) = crate::dictation::tests::fixture();
        s.dictation = dictation;
        s.editor = rune::TextEdit::new("Original draft.");
        s.switch_conversation(Page::Project("project".into()));
        complete(Ok("Discarded.".into()));
        assert!(s.dictation.phase().is_none());
        assert_eq!(s.editor.text, "");
        s.switch_conversation(Page::Main);
        assert_eq!(s.editor.text, "Original draft.");
    }
}
