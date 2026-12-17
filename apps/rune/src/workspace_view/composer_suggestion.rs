use super::{Colors, META, composer_commands, label};
use crate::{History, State, activity, host::PromptSuggestion};
use rune::{Cursor, El, Key, KeyEvent, Tx, el};

pub(super) fn current(s: &State) -> Option<PromptSuggestion> {
    #[cfg(not(target_os = "ios"))]
    if s.dictation.phase().is_some() { return None; }
    if !s.surfaces.host_prefs.prompt_suggestions || !s.can_chat || !s.history_loaded
        || s.history_error.is_some() || !s.editor.text.is_empty() || s.editor.preedit().is_some()
        || s.references.get(&s.page).is_some_and(|refs| !refs.is_empty())
        || !s.attachments.entries(&s.page).is_empty() || composer_commands::recipient(s).is_some()
        || s.outbox.has_entries(&s.page) || s.thread_starting() {
        return None;
    }
    let last = s.messages.last()?;
    if last.role != "assistant" || last.streaming { return None; }
    let run = last.run_id.as_deref()?;
    let hint = match s.target() {
        History::Main => {
            let session = s.activity.coordinator_session()?;
            let hint = s.activity.prompt_suggestion.as_ref()?;
            if session.thread_id.as_deref()? != hint.thread_id || activity::coordinator_needs_attention(&s.decisions) {
                return None;
            }
            hint.clone()
        }
        History::Thread(thread) => {
            let (scope, feed) = s.thread_updates.as_ref()?;
            if !matches!(scope, History::Thread(id) if id == &thread)
                || s.decisions.live_attention_for_thread(&thread).is_some() { return None; }
            let hint = feed.suggestion()?;
            if hint.thread_id != thread { return None; }
            hint
        }
        _ => return None,
    };
    if hint.run_id != run || hint.text.trim().is_empty()
        || s.dismissed_suggestions.iter().any(|(id, r)| id == &hint.thread_id && r == run)
        || activity::active_thread_working(&s.page, &s.catalog, &s.decisions, s.activity.coordinator_session()) {
        return None;
    }
    Some(hint)
}

fn consume(s: &mut State, hint: PromptSuggestion, accept: bool, tx: &mut Tx) {
    if s.dismissed_suggestions.len() >= 128 { s.dismissed_suggestions.pop_front(); }
    s.dismissed_suggestions.push_back((hint.thread_id, hint.run_id));
    if accept {
        s.editor.insert(&hint.text);
        tx.focus_when_shown("message", false);
    }
}

pub(super) fn on_key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if !matches!(ev.key, Key::Tab | Key::Escape) || ev.mods.shift || ev.mods.ctrl
        || ev.mods.cmd || ev.mods.alt || ev.mods.logo || tx.key_repeat() {
        return false;
    }
    let Some(hint) = current(s) else { return false };
    consume(s, hint, ev.key == Key::Tab, tx);
    true
}

pub(super) fn badge(hint: &PromptSuggestion, c: &Colors) -> El {
    let expected = hint.clone();
    el().key("composer-suggestion").role("button").label(format!("Use suggestion: {}", hint.text))
        .cursor(Cursor::Pointer).focusable(true).press_on_return()
        .px(6.).py(2.).radius(5.).border(1., c.edge).fill(c.card).hover_fill(c.hover).focus_fill(c.hover)
        .child(label("Tab", META, c.muted))
        .on_press_tx(move |s: &mut State, tx| {
            if let Some(hint) = current(s).filter(|hint| hint == &expected) {
                consume(s, hint, true, tx);
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{host::CoordinatorSession, tests::{find, press, settle, state}};
    use rune::{Env, Mods, Runtime};
    use serde_json::json;

    fn runtime() -> Runtime<State> {
        let mut s = state("http://127.0.0.1:1", false);
        s.history_loaded = true;
        s.messages = serde_json::from_value(json!([
            {"role":"assistant","text":"Ready.","runId":"latest"}
        ])).unwrap();
        s.activity.set_coordinator_session_for_test(Some(CoordinatorSession {
            thread_id: Some("main".into()), ..Default::default()
        }));
        s.activity.prompt_suggestion = Some(PromptSuggestion {
            thread_id: "main".into(), run_id: "latest".into(), text: "Show me the result".into()
        });
        let mut rt = Runtime::new(s, super::super::view, (1220., 850.), Env::new(true, 1.));
        rt.on_key = Some(crate::on_key);
        settle(&mut rt);
        rt
    }

    #[test]
    fn tab_inserts_an_editable_draft_without_sending() {
        let mut rt = runtime();
        let badge = find(&rt, "composer-suggestion").unwrap();
        let hint = rt.elements().into_iter().find(|e| e.text.as_deref() == Some("Show me the result")).unwrap().rect;
        assert!((badge[0] - hint[0] - hint[2] - 7.).abs() < 1.);
        assert!(badge[0] < find(&rt, "message").unwrap()[0] + 200.);
        press(&mut rt, "message");
        rt.key(KeyEvent { key: Key::Tab, mods: Mods::default() });
        rt.frame(0.);
        rt.key(KeyEvent { key: Key::Text(".".into()), mods: Mods::default() });
        rt.frame(0.);
        assert_eq!(rt.state.editor.text, "Show me the result.");
        assert!(rt.state.outbox.is_empty());
        rt.state.editor.replace_text("");
        assert!(current(&rt.state).is_none());
    }

    #[test]
    fn project_and_persona_hints_belong_to_the_visible_thread_only() {
        use crate::{Page, host::chat_updates::ChatUpdates};
        let mut rt = runtime();
        let s = &mut rt.state;
        s.catalog = serde_json::from_value(json!({
            "projectBots": [{"id":"bot","name":"Project","projectId":"repo","threadId":"project"}],
            "personas": [{"id":"editor","name":"Editor","threadId":"persona"}]
        })).unwrap();
        for (page, thread) in [(Page::Project("bot".into()), "project"),
            (Page::Persona { id: "editor".into(), thread: None }, "persona")] {
            s.page = page;
            assert!(current(s).is_none());
            let feed = ChatUpdates::detached_for_test(true);
            feed.set_suggestion_for_test(Some(PromptSuggestion {
                thread_id: thread.into(), run_id: "latest".into(), text: thread.into()
            }));
            s.thread_updates = Some((History::Thread(thread.into()), feed));
            assert_eq!(current(s).unwrap().text, thread);
        }
    }

    #[test]
    fn badge_inserts_and_returns_focus_to_the_editor() {
        let mut rt = runtime();
        press(&mut rt, "composer-suggestion");
        settle(&mut rt);
        assert_eq!(rt.state.editor.text, "Show me the result");
        assert!(rt.state.editor.focused);
        assert!(rt.state.outbox.is_empty());
    }

    #[test]
    fn stale_and_busy_drafts_are_protected_and_escape_dismisses() {
        let mut rt = runtime();
        press(&mut rt, "message");
        rt.key(KeyEvent { key: Key::Tab, mods: Mods { shift: true, ..Default::default() } });
        rt.frame(0.);
        assert!(rt.state.editor.text.is_empty());
        assert!(current(&rt.state).is_some());
        rt.state.messages[0].streaming = true;
        assert!(current(&rt.state).is_none());
        rt.state.messages[0].streaming = false;
        rt.state.editor.replace_text("my draft");
        assert!(current(&rt.state).is_none());
        rt.state.editor.replace_text("");
        rt.state.activity.prompt_suggestion.as_mut().unwrap().run_id = "old".into();
        assert!(current(&rt.state).is_none());
        rt.state.activity.prompt_suggestion.as_mut().unwrap().run_id = "latest".into();
        rt.state.surfaces.host_prefs.prompt_suggestions = false;
        assert!(current(&rt.state).is_none());
        rt.state.surfaces.host_prefs.prompt_suggestions = true;
        press(&mut rt, "message");
        rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
        rt.frame(0.);
        assert!(current(&rt.state).is_none());
        assert!(rt.state.editor.text.is_empty());
    }
}
