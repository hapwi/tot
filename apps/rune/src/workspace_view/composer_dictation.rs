use super::{Colors, META, composer_commands, glyph, label};
use crate::{State, dictation::Phase, icons};
use rune::{Cursor, El, el, row};

pub(crate) fn poll(s: &mut State) -> bool {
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
    s.dictation.poll(&mut s.editor, recipient.as_ref())
}

pub(super) fn button(s: &State, c: &Colors) -> Option<El> {
    if s.embedded {
        return None;
    }
    let (name, help, icon, color, enabled) = match s.dictation.phase() {
        None => {
            if s.voice.is_some() {
                (
                    "Dictate message",
                    "End Live Voice to dictate",
                    &icons::MIC,
                    c.muted,
                    false,
                )
            } else {
                (
                    "Dictate message",
                    "Dictate message. OpenAI transcribes your recording through the Tot host.",
                    &icons::MIC,
                    c.text,
                    true,
                )
            }
        }
        Some(Phase::Preparing) => (
            "Preparing dictation",
            "Preparing dictation",
            &icons::SENDING,
            c.muted,
            false,
        ),
        Some(Phase::Recording | Phase::Recorded) => (
            "Finish dictation",
            "Finish recording and transcribe with OpenAI",
            &icons::STATUS_STOPPED,
            c.error,
            true,
        ),
        Some(Phase::Transcribing) => (
            "Transcribing dictation",
            "Transcribing dictation",
            &icons::SENDING,
            c.muted,
            false,
        ),
    };
    Some(
        el().key("dictation-button")
            .size(44., 44.)
            .center()
            .self_end()
            .role("button")
            .label(name)
            .help(help)
            .focusable(true)
            .disabled(!enabled)
            .child(
                el().size(30., 30.)
                    .center()
                    .radius(15.)
                    .fill(c.pill)
                    .child(glyph(icon, 15., color)),
            )
            .on_press_tx(|s: &mut State, tx| {
                match s.dictation.phase() {
                    Some(Phase::Recording | Phase::Recorded) => s.dictation.finish(),
                    None if s.can_chat && s.voice.is_none() => {
                        let recipient = composer_commands::recipient(s).cloned();
                        s.dictation.start(s.host.clone(), s.wake.clone(), recipient);
                    }
                    _ => return,
                }
                s.browser.composer_focused();
                tx.focus_when_shown("message", false);
            }),
    )
}

pub(super) fn cancel_button(s: &State, c: &Colors) -> Option<El> {
    let phase = s.dictation.phase()?;
    let name = if phase == Phase::Transcribing {
        "Discard transcript"
    } else {
        "Cancel dictation"
    };
    Some(
        el().key("dictation-cancel")
            .size(34., 44.)
            .center()
            .self_end()
            .role("button")
            .label(name)
            .help(name)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .child(glyph(&icons::CLEAR, 15., c.secondary))
            .on_press_tx(|s: &mut State, tx| {
                s.dictation.cancel();
                s.browser.composer_focused();
                tx.focus_when_shown("message", false);
            }),
    )
}

pub(super) fn status(s: &State, c: &Colors, width: f32) -> Option<El> {
    let (message, color) = match s.dictation.phase() {
        Some(Phase::Preparing) => ("Preparing microphone…", c.secondary),
        Some(Phase::Recording) => (
            "Recording. Finish to send audio to OpenAI for transcription.",
            c.text,
        ),
        Some(Phase::Recorded) => (
            "Microphone off after five minutes. Finish to transcribe with OpenAI.",
            c.text,
        ),
        Some(Phase::Transcribing) => ("Transcribing dictation…", c.secondary),
        None => (s.dictation.notice.as_deref()?, c.error),
    };
    let mut line = row()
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
        );
    if s.dictation.notice.is_some() {
        line = line.child(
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
        );
    }
    Some(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Page,
        local_startup::view,
        tests::{find, press, settle, state},
    };
    use rune::{Env, Runtime};

    #[test]
    fn dictation_controls_keep_the_draft_editable_at_desktop_and_compact_widths() {
        for width in [390., 1280.] {
            let mut s = state("http://127.0.0.1:1", false);
            s.editor = rune::TextEdit::new("Original draft.");
            let (dictation, complete) = crate::dictation::tests::fixture();
            s.dictation = dictation;
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            rt.frame(0.);
            let elements = rt.elements();
            let by_key = |key| {
                elements
                    .iter()
                    .find(|e| e.key.as_deref() == Some(key))
                    .unwrap()
            };
            assert_eq!(
                by_key("dictation-button").label.as_deref(),
                Some("Finish dictation")
            );
            assert_eq!(
                by_key("dictation-cancel").label.as_deref(),
                Some("Cancel dictation")
            );
            assert_eq!(&*by_key("dictation-status").role, "status");
            let field = by_key("message").rect;
            let mic = by_key("dictation-button").rect;
            let send = by_key("send-button").rect;
            assert!(field[2] > 90. && field[0] + field[2] <= mic[0]);
            assert!(mic[0] + mic[2] <= send[0] && send[0] + send[2] <= width);

            press(&mut rt, "dictation-button");
            rt.frame(0.);
            assert_eq!(rt.state.editor.text, "Original draft.");
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.label.as_deref() == Some("Transcribing dictation"))
            );
            complete(Ok("Dictated words.".into()));
            rt.update(|s, _| assert!(poll(s)));
            settle(&mut rt);
            assert_eq!(rt.state.editor.text, "Original draft. Dictated words.");
            assert!(!rt.state.outbox.is_sending(&Page::Main));
            assert!(find(&rt, "dictation-cancel").is_none());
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
        assert!(!poll(&mut s));
        assert_eq!(s.editor.text, "");
        s.switch_conversation(Page::Main);
        assert_eq!(s.editor.text, "Original draft.");
    }
}
