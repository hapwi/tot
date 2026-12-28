use crate::{
    Page, State,
    host::{AttentionError, AttentionReceipt, AttentionSnapshot, Catalog, DismissAttention, RetryAttention, UnfinishedWork},
};
use rune::{Latest, Waker};

#[derive(Clone, PartialEq, Eq)]
struct Scope {
    environment: Option<String>,
    projects: Vec<String>,
}

impl Scope {
    fn of(catalog: &Catalog) -> Self {
        let mut projects: Vec<_> = catalog.project_bots.iter().filter_map(|p| p.project_id.clone()).collect();
        projects.sort();
        projects.dedup();
        Self { environment: catalog.environment_id.clone(), projects }
    }

    fn matches(&self, snapshot: &AttentionSnapshot) -> bool {
        self.environment == snapshot.environment_id && self.projects == snapshot.project_ids
    }

    fn matches_catalog(&self, catalog: &Catalog) -> bool {
        self.environment == catalog.environment_id &&
            self.projects.len() == catalog.project_bots.iter().filter(|p| p.project_id.is_some()).count() &&
            catalog.project_bots.iter().filter_map(|p| p.project_id.as_ref())
                .all(|id| self.projects.binary_search(id).is_ok())
    }
}

#[derive(Default)]
pub(crate) struct Attention {
    scope: Option<Scope>,
    snapshot: Option<AttentionSnapshot>,
    read: Latest<Result<AttentionSnapshot, AttentionError>>,
    reading: bool,
    changed_while_reading: bool,
    write: Latest<Result<AttentionReceipt, String>>,
    last_read: f64,
    pub read_error: Option<String>,
    pub action_error: Option<(String, String)>,
    pub confirm: Option<(String, String)>,
    pub acting: Option<(String, String)>,
}

impl Attention {
    pub fn set_waker(&self, wake: Waker) {
        self.read.set_waker(wake.clone());
        self.write.set_waker(wake);
    }

    pub fn items<'a>(&'a self, catalog: &'a Catalog) -> Option<&'a [UnfinishedWork]> {
        if let Some(snapshot) = &self.snapshot {
            return self.scope.as_ref().filter(|scope| scope.matches_catalog(catalog) && scope.matches(snapshot))
                .map(|_| snapshot.items.as_slice());
        }
        catalog.unfinished_work.as_deref()
    }
}

impl State {
    pub(crate) fn flight_activity_shown(&self) -> bool {
        self.show_flight_inspector
    }
}

pub(crate) fn refresh_on_open(s: &mut State) {
    s.attention.confirm = None;
    s.attention.action_error = None;
    if !s.attention.reading { refresh(s); }
}

pub(crate) fn refresh(s: &mut State) {
    if s.attention.reading {
        s.attention.changed_while_reading = true;
        return;
    }
    s.attention.changed_while_reading = false;
    s.attention.reading = true;
    let host = s.host.clone();
    s.attention.read.request((), move |_| host.attention());
}

fn refresh_due(s: &State, now: f64) -> bool {
    if !s.flight_activity_shown() || s.attention.reading { return false; }
    if s.attention.changed_while_reading { return true; }
    if now - s.attention.last_read < 5. { return false; }
    let quiet = s.attention.read_error.is_none()
        && s.attention.snapshot.as_ref().is_some_and(|snap| snap.items.is_empty())
        && crate::quiet_with_live_feed(s);
    !quiet || now - s.attention.last_read >= crate::QUIET_FEED_READ_SECONDS
}

#[test]
fn quiet_hosts_recheck_empty_attention_on_events_and_recover_on_disconnect() {
    use crate::host::chat_updates::ChatUpdates;
    let mut s = crate::tests::state("http://127.0.0.1:9", false);
    s.show_flight_inspector = true;
    s.catalog.project_bots[0].workers.clear();
    s.chat_updates = Some(ChatUpdates::detached_for_test(true));
    s.attention.snapshot = Some(AttentionSnapshot {
        environment_id: None, project_ids: Vec::new(), items: Vec::new(),
    });
    assert!(!refresh_due(&s, 5.));
    assert!(refresh_due(&s, crate::QUIET_FEED_READ_SECONDS));
    s.attention.reading = true;
    refresh(&mut s);
    assert!(!refresh_due(&s, 1.));
    s.attention.reading = false;
    assert!(refresh_due(&s, 1.));
    s.attention.changed_while_reading = false;
    s.chat_updates = Some(ChatUpdates::detached_for_test(false));
    assert!(refresh_due(&s, 5.));
    s.show_flight_inspector = false;
    assert!(!refresh_due(&s, 60.));
}

pub(crate) fn manage(s: &mut State, action: &'static str, id: &str, revision: &str) {
    if s.attention.acting.is_some() { return; }
    let Some(environment) = s.catalog.environment_id.clone() else { return; };
    let Some(controls) = s.attention.items(&s.catalog).and_then(|items| items.iter()
        .find(|item| item.id == id && item.controls.as_ref().is_some_and(|c| c.revision == revision)))
        .and_then(|item| item.controls.as_ref()) else { return; };
    let permitted = match action {
        "dismiss" => s.can_operate && matches!(controls.dismiss, DismissAttention::Available),
        "prepare-retry" => s.can_chat && matches!(controls.retry, RetryAttention::ProjectChat { .. }),
        _ => false,
    };
    if !permitted { return; }
    let host = s.host.clone();
    s.attention.acting = Some((id.into(), environment.clone()));
    s.attention.confirm = None;
    s.attention.action_error = None;
    s.attention.write.request((id.to_owned(), revision.to_owned(), environment), move |(id, revision, environment)| {
        host.manage_attention(action, &id, &revision, &environment)
    });
}

pub(crate) fn poll(s: &mut State, now: f64) -> bool {
    let mut changed = false;
    if s.catalog_loaded && s.attention.scope.as_ref().is_none_or(|scope| !scope.matches_catalog(&s.catalog)) {
        let scope = Scope::of(&s.catalog);
        let changed_scope = s.attention.scope.is_some();
        s.attention.last_read = now;
        if s.attention.snapshot.as_ref().is_none_or(|snap| !scope.matches(snap)) {
            s.attention.snapshot = None;
            if changed_scope {
                s.attention.read.cancel();
                s.attention.reading = false;
            }
            if !s.attention.reading { refresh(s); }
        }
        s.attention.scope = Some(scope);
        changed |= s.flight_activity_shown();
        s.attention.confirm = None;
        s.attention.action_error = None;
    }
    if let Some(result) = s.attention.read.take() {
        s.attention.reading = false;
        s.attention.last_read = now;
        match result {
            Ok(snapshot) if s.attention.scope.as_ref().is_none_or(|scope| scope.matches(&snapshot)) => {
                let cleared_error = s.attention.read_error.take().is_some();
                changed |= (s.flight_activity_shown() || s.page == Page::Main)
                    && (s.attention.snapshot.as_ref() != Some(&snapshot) || cleared_error);
                s.attention.snapshot = Some(snapshot);
            }
            Ok(_) => {
                s.attention.snapshot = None;
                s.attention.read_error = Some("The workspace changed. Checking its attention items again.".into());
                changed |= s.flight_activity_shown();
            }
            Err(error) => {
                let discarded = error.clear_snapshot && s.attention.snapshot.take().is_some();
                if error.clear_snapshot { s.catalog.unfinished_work = None; }
                changed |= s.flight_activity_shown() && (discarded || s.attention.read_error.as_deref() != Some(&error.message));
                s.attention.read_error = Some(error.message);
            }
        }
    }
    if let Some(result) = s.attention.write.take() {
        let (id, environment) = s.attention.acting.take().unwrap_or_default();
        let result = match result {
            _ if s.catalog.environment_id.as_deref() != Some(environment.as_str()) => Ok(()),
            Ok(AttentionReceipt::Dismissed { id: confirmed }) if confirmed == id => {
                if let Some(snapshot) = &mut s.attention.snapshot {
                    snapshot.items.retain(|item| item.id != id);
                }
                Ok(())
            }
            Ok(AttentionReceipt::ProjectChat { bot_id, thread_id, draft }) => {
                if s.flight_activity_shown() && s.can_chat {
                    if s.catalog.project_bots.iter().any(|bot|
                        bot.id == bot_id && bot.thread_id.as_deref() == Some(&thread_id)) {
                        open_retry_draft(s, bot_id, &draft);
                        Ok(())
                    } else {
                        Err("The project conversation changed. Refresh In flight before trying again.".into())
                    }
                } else { Ok(()) }
            }
            Ok(_) => Err("The host did not confirm which item was dismissed.".into()),
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            s.attention.action_error = Some((id, error));
        }
        s.attention.read.cancel();
        s.attention.reading = false;
        refresh(s);
        changed = true;
    }
    if refresh_due(s, now) { refresh(s); }
    changed
}

fn open_retry_draft(s: &mut State, bot_id: String, draft: &str) {
    s.open(Page::Project(bot_id));
    if s.editor.text.contains(draft) {
        return;
    }
    let prefix = if s.editor.text.trim().is_empty() { "" } else { "\n\n" };
    s.editor.set_caret(s.editor.text.len());
    s.editor.insert(&format!("{prefix}{draft}"));
}
