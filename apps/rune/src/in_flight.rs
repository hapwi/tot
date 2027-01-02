use crate::{
    Page, State,
    host::{AttentionError, AttentionReceipt, AttentionSnapshot, Catalog, DismissAttention, RetryAttention, UnfinishedWork, PlanDetail, WorkPlan},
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
    pub step: Option<PlanDetail>,
    pub plan_expanded: bool,
    pub show_saved_plan: bool,
    pub step_action: Option<(&'static str, String, String)>,
}

impl Attention {
    pub fn set_waker(&self, wake: Waker) {
        self.read.set_waker(wake.clone());
        self.write.set_waker(wake);
    }

    pub fn plan(&self, catalog: &Catalog) -> Option<&WorkPlan> {
        let snapshot = self.snapshot.as_ref()?;
        self.scope.as_ref().filter(|scope| scope.matches_catalog(catalog) && scope.matches(snapshot))?;
        snapshot.work_plan.as_ref().filter(|plan| self.show_saved_plan || plan.needs_attention())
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
    s.attention.show_saved_plan = false;
    s.attention.step = None;
    s.attention.step_action = None;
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

/// The host's feed says something changed. The next poll reads it, no sooner than `read_wait`
/// after the last read, so a busy feed can't keep the host summarizing back to back.
pub(crate) fn changed(s: &mut State) {
    s.attention.changed_while_reading = true;
}

/// How long after the last read the next one is worth making; `None` while nothing shows it.
fn read_wait(s: &State) -> Option<f64> {
    if s.attention.reading || !s.window_actions.visible { return None; }
    let active = s.attention.snapshot.as_ref().is_some_and(|snap| !snap.items.is_empty()
        || snap.work_plan.as_ref().is_some_and(WorkPlan::needs_attention));
    if !(s.flight_activity_shown() || (s.page == Page::Main && (active || s.attention.changed_while_reading))) { return None; }
    if s.attention.changed_while_reading {
        return Some(if s.flight_activity_shown() { 1. } else { 5. });
    }
    // With the feed open every change arrives as an event, unfinished work included.
    let live = s.attention.read_error.is_none() && s.attention.snapshot.is_some()
        && s.chat_updates.as_ref().is_some_and(|updates| updates.connected());
    Some(if live { crate::QUIET_FEED_READ_SECONDS } else { 5. })
}

fn refresh_due(s: &State, now: f64) -> bool {
    read_wait(s).is_some_and(|wait| now - s.attention.last_read >= wait)
}

/// When a change the feed already announced should be read.
pub(crate) fn wake(s: &State, now: f64) -> Option<std::time::Duration> {
    s.attention.changed_while_reading.then(|| read_wait(s)).flatten()
        .map(|wait| std::time::Duration::from_secs_f64((s.attention.last_read + wait - now).max(0.)))
}

#[test]
fn a_busy_feed_cannot_keep_the_host_summarizing() {
    use crate::host::chat_updates::ChatUpdates;
    let mut s = crate::tests::state("http://127.0.0.1:9", false);
    s.page = Page::Main;
    s.chat_updates = Some(ChatUpdates::detached_for_test(true));
    s.attention.snapshot = Some(serde_json::from_value(serde_json::json!({
        "environmentId": null, "projectIds": [], "items": [], "workPlan": {"revision":"now","items":[
            {"id":"first","title":"First","state":"review","actions":["plan-accept"],
             "workers":[],"dependencies":[],"waitingFor":[],"attempt":1}]}
    })).unwrap());
    // Unfinished work alone only backs the feed up.
    assert!(!refresh_due(&s, 5.));
    assert!(refresh_due(&s, crate::QUIET_FEED_READ_SECONDS));
    // An event is read promptly, but a run of them stays spaced out.
    changed(&mut s);
    assert!(!refresh_due(&s, 4.));
    assert_eq!(wake(&s, 4.), Some(std::time::Duration::from_secs(1)));
    assert!(refresh_due(&s, 5.));
    // Nobody sees a hidden window, so it reads nothing until it is shown again.
    s.window_actions.visible = false;
    assert!(!refresh_due(&s, 600.));
    assert_eq!(wake(&s, 600.), None);
    s.window_actions.visible = true;
    assert!(refresh_due(&s, 600.));
}

#[test]
fn quiet_hosts_recheck_empty_attention_on_events_and_recover_on_disconnect() {
    use crate::host::chat_updates::ChatUpdates;
    let mut s = crate::tests::state("http://127.0.0.1:9", false);
    s.show_flight_inspector = true;
    s.catalog.project_bots[0].workers.clear();
    s.chat_updates = Some(ChatUpdates::detached_for_test(true));
    s.attention.snapshot = Some(AttentionSnapshot {
        environment_id: None, project_ids: Vec::new(), items: Vec::new(), work_plan: None,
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
    if action.starts_with("plan-") {
        let Some(plan) = s.attention.plan(&s.catalog).filter(|p| p.revision == revision) else { return };
        if !s.flight_activity_shown() || !s.attention.plan_expanded || !s.can_operate || !s.can_chat { return }
        if action == "plan-archive" && id == "plan" {
            if plan.can_archive && s.attention.step_action.as_ref().is_some_and(|(a, i, r)|
                *a == action && i == id && r == revision) {
                s.attention.step_action = None;
                s.attention.step = None;
                start_action(s, action, id, revision, environment);
            }
            return;
        }
        let Some(step) = plan.items.iter().find(|i| i.id == id) else { return };
        if action != "plan-inspect" && (!step.actions.iter().any(|a| a == action) ||
            !s.attention.step.as_ref().is_some_and(|d| d.id == id && d.revision == revision) ||
            !s.attention.step_action.as_ref().is_some_and(|(a, i, r)| *a == action && i == id && r == revision)) { return }
        s.attention.step_action = None;
        s.attention.step = None;
        start_action(s, action, id, revision, environment);
        return;
    }
    let Some(controls) = s.attention.items(&s.catalog).and_then(|items| items.iter()
        .find(|item| item.id == id && item.controls.as_ref().is_some_and(|c| c.revision == revision)))
        .and_then(|item| item.controls.as_ref()) else { return; };
    let permitted = match action {
        "dismiss" => s.can_operate && matches!(controls.dismiss, DismissAttention::Available),
        "prepare-retry" => s.can_chat && matches!(controls.retry, RetryAttention::ProjectChat { .. }),
        _ => false,
    };
    if !permitted { return; }
    start_action(s, action, id, revision, environment);
}

fn start_action(s: &mut State, action: &'static str, id: &str, revision: &str, environment: String) {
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
        s.attention.step = None;
        s.attention.step_action = None;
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
                if s.attention.step.as_ref().is_some_and(|detail|
                    snapshot.work_plan.as_ref().is_none_or(|p| p.revision != detail.revision)) {
                    s.attention.step = None;
                    s.attention.step_action = None;
                }
                s.attention.snapshot = Some(snapshot);
            }
            Ok(_) => {
                s.attention.snapshot = None;
                s.attention.read_error = Some("The workspace changed. Checking its attention items again.".into());
                changed |= s.flight_activity_shown() || s.page == Page::Main;
            }
            Err(error) => {
                let discarded = error.clear_snapshot && s.attention.snapshot.take().is_some();
                if error.clear_snapshot {
                    s.catalog.unfinished_work = None;
                    changed |= s.page == Page::Main;
                }
                changed |= s.flight_activity_shown() && (discarded || s.attention.read_error.as_deref() != Some(&error.message));
                s.attention.read_error = Some(error.message);
            }
        }
    }
    if let Some(result) = s.attention.write.take() {
        let (id, environment) = s.attention.acting.take().unwrap_or_default();
        let result = match result {
            _ if s.catalog.environment_id.as_deref() != Some(environment.as_str()) => Ok(()),
            Ok(AttentionReceipt::PlanDetail(detail)) if detail.id == id => {
                if !s.flight_activity_shown() || !s.attention.plan_expanded || !s.can_operate || !s.can_chat { return true; }
                if s.attention.plan(&s.catalog).is_some_and(|p| p.revision == detail.revision) {
                    s.attention.step = Some(detail);
                    return true;
                }
                Err("The plan changed. Review the current step.".into())
            }
            Ok(AttentionReceipt::PlanUpdated { id: confirmed }) if confirmed == id => {
                if let Some(snapshot) = &mut s.attention.snapshot { snapshot.work_plan = None; }
                Ok(())
            }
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
            Ok(_) => Err("The host did not confirm the requested change.".into()),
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

#[test]
fn historical_plan_does_not_keep_the_composer_active() {
    let mut s = crate::tests::state("http://127.0.0.1:9", false);
    s.page = Page::Main;
    let scope = Scope::of(&s.catalog);
    s.attention.snapshot = Some(serde_json::from_value(serde_json::json!({
        "environmentId": s.catalog.environment_id, "projectIds": scope.projects, "items": [],
        "workPlan": {"revision":"old","items":[
            {"id":"first","title":"First","state":"review","actions":[],
             "workers":[],"dependencies":[],"waitingFor":[],"attempt":1},
            {"id":"next","title":"Next","state":"waiting","actions":["plan-pause","plan-cancel"],
             "workers":[],"dependencies":["first"],"waitingFor":["first"],"attempt":1}
        ]}
    })).unwrap());
    s.attention.scope = Some(scope);
    assert!(s.attention.plan(&s.catalog).is_none());
    assert!(!refresh_due(&s, 5.));
    s.attention.show_saved_plan = true;
    assert!(s.attention.plan(&s.catalog).is_some());
    s.attention.show_saved_plan = false;
    let plan = s.attention.snapshot.as_mut().unwrap().work_plan.as_mut().unwrap();
    plan.items[0].actions.push("plan-accept".into());
    assert!(s.attention.plan(&s.catalog).is_some());
    assert!(refresh_due(&s, 5.));
}

#[test]
fn work_plan_scopes_rendered_steps_and_requires_a_current_confirmation() {
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Runtime};
    for width in [390., 1050.] {
        let mut s = state("http://127.0.0.1:9", false);
        s.can_operate = true;
        s.can_chat = true;
        s.show_flight_inspector = true;
        s.catalog.environment_id = Some("home".into());
        s.catalog.project_bots[0].project_id = Some("repo".into());
        let scope = Scope::of(&s.catalog);
        s.attention.snapshot = Some(serde_json::from_value(serde_json::json!({
            "environmentId": "home", "projectIds": scope.projects,
            "items": [{"id":"ordered:check","title":"Check","status":"On hold","reason":"Pending"}],
            "workPlan": {"revision":"current","canArchive":true,"version":2,"items":[
                {"id":"check","title":"Check","state":"paused","actions":["plan-resume","plan-cancel"],
                 "workers":[{"threadId":"inspect","projectId":"repo","status":"completed","verdict":"verified"}],
                 "dependencies":[],"waitingFor":[],"attempt":2},
                {"id":"test","title":"Test","state":"waiting","actions":[],
                 "workers":[],"dependencies":["check"],"waitingFor":["check"],"attempt":1}
            ]}
        })).unwrap());
        s.attention.scope = Some(scope);
        let mut rt = Runtime::new(s, crate::workspace_view::view, (width, 780.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "work-plan-toggle").is_some());
        assert!(find(&rt, "unfinished/ordered:check").is_none());
        press(&mut rt, "work-plan-toggle");
        assert!(find(&rt, "plan/worker/check/inspect").is_some());
        manage(&mut rt.state, "plan-archive", "plan", "current");
        assert!(rt.state.attention.acting.is_none());
        press(&mut rt, "plan/archive");
        settle(&mut rt);
        assert!(find(&rt, "plan/archive-confirm").is_some());
        manage(&mut rt.state, "plan-archive", "plan", "expired");
        assert!(rt.state.attention.acting.is_none());
        press(&mut rt, "plan/archive-back");
        settle(&mut rt);
        assert!(rt.state.attention.step_action.is_none());
        assert!(find(&rt, "plan/archive-confirm").is_none());
        assert!(find(&rt, "plan/plan-resume/check").is_none());
        let receipt: AttentionReceipt = serde_json::from_str(r#"{"kind":"plan-detail","id":"check",
            "revision":"current","request":"Check this","criteria":"Verify this","projects":["Demo"]}"#).unwrap();
        let AttentionReceipt::PlanDetail(detail) = receipt else { panic!("expected plan detail") };
        rt.state.attention.step = Some(detail);
        rt.invalidate();
        settle(&mut rt);
        manage(&mut rt.state, "plan-resume", "check", "current");
        assert!(rt.state.attention.acting.is_none());
        press(&mut rt, "plan/plan-resume/check");
        assert!(find(&rt, "plan/confirm/check").is_some());
        manage(&mut rt.state, "plan-resume", "check", "expired");
        manage(&mut rt.state, "plan-continue", "check", "current");
        rt.state.can_operate = false;
        manage(&mut rt.state, "plan-resume", "check", "current");
        rt.state.catalog.environment_id = Some("away".into());
        rt.state.can_operate = true;
        manage(&mut rt.state, "plan-resume", "check", "current");
        assert!(rt.state.attention.acting.is_none());
        assert!(rt.state.attention.plan(&rt.state.catalog).is_none());
    }
}
