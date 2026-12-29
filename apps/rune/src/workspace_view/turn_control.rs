//! Worker controls carry the identity captured from the verified run.
use super::{Colors, META, glyph, icons, label};
use crate::{Page, State, host::Host};
use rune::{Cursor, El, Latest, col, el, row};
use serde::Deserialize;
use serde_json::json;
use std::sync::mpsc::{self, Receiver, TryRecvError};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Submitted { message: String, project: Option<String> },
    Main {
        session: String,
        epoch: String,
        thread: String,
        run: String,
    },
    Project { bot: String, thread: String, run: String },
    Worker {
        thread: String,
        run: String,
    },
    Paused {
        environment: String,
        thread: String,
        run: String,
    },
    RecoverWorktree {
        environment: String,
        thread: String,
        run: String,
        path: String,
    },
    Queued {
        environment: String,
        thread: String,
        run: String,
    },
    SendQueued {
        environment: String,
        thread: String,
        run: String,
        active_run: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkerDetail {
    environment_id: String,
    thread_id: String,
    run_id: String,
    status: String,
    #[serde(default)]
    supports_exact_control: bool,
    #[serde(default)]
    queue: Vec<QueuedRun>,
    missing_worktree: Option<String>,
    steering_notice: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueuedRun {
    run_id: String,
    held: bool,
    ordinal: Option<u64>,
    summary: Option<String>,
    #[serde(default)]
    can_cancel: bool,
    text: Option<String>,
    send_now_target_run_id: Option<String>,
    send_now_reason: Option<String>,
}

impl WorkerDetail {
    fn recover_worktree(&self) -> Option<Target> {
        if self.status != "failed" || !self.queue.is_empty() {
            return None;
        }
        Some(Target::RecoverWorktree {
            environment: self.environment_id.clone(),
            thread: self.thread_id.clone(),
            run: self.run_id.clone(),
            path: self.missing_worktree.clone()?,
        })
    }

    fn send_queued(&self, run_id: &str) -> Option<Target> {
        if !self.supports_exact_control { return None; }
        let item = self.queue.iter().find(|run| run.run_id == run_id)?;
        let active_run = item.send_now_target_run_id.clone()?;
        (self.run_id == active_run && self.status == "running" && !item.held).then(|| Target::SendQueued {
            environment: self.environment_id.clone(),
            thread: self.thread_id.clone(),
            run: run_id.to_owned(),
            active_run,
        })
    }

    fn queued(&self, run_id: &str) -> Option<Target> {
        (self.supports_exact_control
            && self
                .queue
                .iter()
                .any(|run| run.run_id == run_id && run.can_cancel))
        .then(|| Target::Queued {
            environment: self.environment_id.clone(),
            thread: self.thread_id.clone(),
            run: run_id.to_owned(),
        })
    }
}

impl Target {
    fn current(s: &State) -> Option<Self> {
        if !s.can_operate {
            return None;
        }
        match &s.page {
            Page::Main => {
                let session = s.activity.coordinator_session()?;
                if !matches!(session.state.as_str(), "running" | "waiting") {
                    return None;
                }
                Some(Self::Main {
                    session: session.id.clone(),
                    epoch: session.epoch.clone()?,
                    thread: session.thread_id.clone()?,
                    run: session.active_run_id.clone()?,
                })
            }
            Page::Worker { project, thread } => {
                if let Some(detail) = s.turn_control.detail(s)
                    && detail.status == "paused"
                    && detail.supports_exact_control
                {
                    return Some(Self::Paused {
                        environment: detail.environment_id.clone(),
                        thread: thread.clone(),
                        run: detail.run_id.clone(),
                    });
                }
                let channel = s.catalog.project_bots.iter().find(|c| c.id == *project)?;
                let run = &channel.workers.iter().find(|w| w.thread_id == *thread)?.run;
                if run.paused
                    || !matches!(
                        run.status.as_str(),
                        "running" | "in_progress" | "waiting" | "starting"
                    )
                {
                    return None;
                }
                Some(Self::Worker {
                    thread: thread.clone(),
                    run: run.active_run_id.as_ref().or(run.run_id.as_ref())?.clone(),
                })
            }
            Page::Persona { .. } | Page::WorkerReference { .. } => None,
            Page::ProjectThread { project, thread } => Some(Self::Project {
                bot: project.clone(), thread: thread.clone(), run: s.project_thread(project, thread)?.active_run_id.clone()?,
            }),
            Page::Project(id) => {
                let channel = s.catalog.project_bots.iter().find(|c| &c.id == id)?;
                Some(Self::Project { bot: id.clone(), thread: channel.thread_id.clone()?, run: channel.active_run_id.clone()? })
            }
        }
    }
    fn composer(s: &State) -> Option<Self> {
        if !s.can_operate { return None; }
        if let Some(current) = Self::current(s) { return Some(current); }
        if let Some(send) = s.send_started.get(&s.page)
            && s.thread_starting() {
            let project = match &s.page { Page::Main => None, Page::Project(id) | Page::ProjectThread { project: id, .. } => Some(id.clone()), _ => return None };
            return Some(Self::Submitted { message: send.id.clone(), project });
        }
        None
    }
    pub(crate) fn request(&self) -> (&'static str, serde_json::Value) {
        match self {
            Self::Submitted { message, project } => {
                let mut body = json!({"messageId": message});
                if let Some(id) = project { body["projectBotId"] = json!(id); }
                ("/api/chat/interrupt", body)
            }
            Self::Main {
                session,
                epoch,
                thread,
                run,
            } => (
                "/api/chat/interrupt",
                json!({"sessionId":session,"epoch":epoch,"threadId":thread,"runId":run}),
            ),
            Self::Project { bot, thread, run } => (
                "/api/chat/interrupt",
                json!({"projectBotId":bot,"threadId":thread,"runId":run}),
            ),
            Self::Worker { thread, run } => (
                "/api/agent/stop",
                json!({"threadId":thread,"runId":run,"stopMode":"stop"}),
            ),
            Self::RecoverWorktree { environment, thread, run, path } => (
                "/api/agent/native-control",
                json!({
                    "action": "recover-worktree",
                    "environmentId": environment, "threadId": thread, "runId": run,
                    "worktreePath": path,
                }),
            ),
            Self::SendQueued { environment, thread, run, active_run } => (
                "/api/agent/native-control",
                json!({"action":"send-queued-now","environmentId":environment,"threadId":thread,
                    "runId":run,"targetRunId":active_run}),
            ),
            Self::Paused {
                environment,
                thread,
                run,
            }
            | Self::Queued {
                environment,
                thread,
                run,
            } => (
                "/api/agent/native-control",
                json!({
                    "action": if matches!(self, Self::Paused { .. }) { "stop" } else { "cancel-queued" },
                    "environmentId":environment,"threadId":thread,"runId":run,
                }),
            ),
        }
    }
    fn thread(&self) -> Option<&str> {
        match self {
            Self::Main { .. } | Self::Submitted { .. } => None,
            Self::Project { thread, .. } | Self::Worker { thread, .. }
            | Self::Paused { thread, .. }
            | Self::Queued { thread, .. }
            | Self::SendQueued { thread, .. }
            | Self::RecoverWorktree { thread, .. } => Some(thread),
        }
    }
    fn visible_in(&self, page: &Page) -> bool {
        if let Self::Submitted { project, .. } = self {
            return match page { Page::Main => project.is_none(), Page::Project(id) | Page::ProjectThread { project: id, .. } => project.as_ref() == Some(id), _ => false };
        }
        if let Self::Project { bot, thread, .. } = self {
            return matches!(page, Page::Project(id) if id == bot)
                || matches!(page, Page::ProjectThread { project, thread: current } if project == bot && current == thread);
        }
        match page {
            Page::Main => self.thread().is_none(),
            Page::Worker { thread, .. } => self.thread() == Some(thread),
            Page::Persona { .. } | Page::Project(_) | Page::ProjectThread { .. } | Page::WorkerReference { .. } => false,
        }
    }
}

#[derive(Default)]
pub(crate) struct Control {
    sending: Vec<(Target, Receiver<Result<bool, String>>)>,
    cooling: Option<(Target, f64)>,
    force_ready: Option<Target>,
    error: Option<(Target, String)>,
    worker_thread: Option<String>,
    detail: Option<WorkerDetail>,
    read: Latest<(String, Result<WorkerDetail, String>)>,
    next_read: f64,
    expanded_queue_message: Option<String>,
}

impl Control {
    fn detail(&self, s: &State) -> Option<&WorkerDetail> {
        let detail = self.detail.as_ref()?;
        (s.can_operate
            && matches!(&s.page, Page::Worker { thread, .. } if *thread == detail.thread_id))
        .then_some(detail)
    }
    fn busy(&self, target: &Target) -> bool {
        self.pending_on(target)
    }
    fn pending_on(&self, target: &Target) -> bool {
        self.sending.iter().any(|(sent, _)| {
            if sent == target { return true; }
            match (sent, target) {
                (Target::Queued { thread, run, .. }, Target::SendQueued { thread: other, run: queued, .. }) |
                (Target::SendQueued { thread, run, .. }, Target::Queued { thread: other, run: queued, .. }) =>
                    thread == other && run == queued,
                (Target::Submitted { project: None, .. }, Target::Main { .. }) => true,
                (Target::Submitted { project: Some(id), .. }, Target::Project { bot, .. }) => id == bot,
                _ => false,
            }
        })
            || self
                .cooling
                .as_ref()
                .is_some_and(|(sent, _)| sent == target)
    }
    fn can_force(&self, target: &Target) -> bool {
        self.force_ready.as_ref() == Some(target) && !self.pending_on(target)
    }
    fn send(&mut self, target: Target, host: Host, wake: Option<&rune::Waker>) {
        if self.busy(&target) {
            return;
        }
        let (answer, delivery) = mpsc::channel();
        let wake = wake.cloned();
        let requested = target.clone();
        let force = self.can_force(&target);
        let started = std::thread::Builder::new().name("tot-turn-control".into()).spawn(move || {
            let _ = answer.send(host.send_turn_control(&requested, force));
            if let Some(wake) = wake { wake(); }
        });
        match started {
            Ok(_) => {
                self.error = None;
                self.sending.push((target, delivery));
            }
            Err(error) => self.error = Some((target, error.to_string())),
        }
    }
    fn load_detail(&mut self, thread: String, host: Host, wake: Option<&rune::Waker>) {
        if let Some(waker) = wake {
            self.read.set_waker(waker.clone());
        }
        self.read.request((), move |_| {
            let result = host.worker_control_detail(&thread).and_then(|detail| {
                if detail.thread_id == thread
                    && !detail.environment_id.is_empty()
                    && !detail.run_id.is_empty()
                {
                    Ok(detail)
                } else {
                    Err("The host returned a different worker or run.".into())
                }
            });
            (thread, result)
        });
    }
}

pub(crate) fn poll(s: &mut State, now: f64) -> bool {
    let current = match &s.page {
        Page::Worker { thread, .. } if s.can_operate => Some(thread.clone()),
        _ => None,
    };
    let state = &mut s.turn_control;
    let mut changed = state.worker_thread != current;
    if changed {
        state.worker_thread = current.clone();
        state.detail = None;
        state.expanded_queue_message = None;
        state.next_read = now;
        if state
            .error
            .as_ref()
            .is_some_and(|(target, _)| !target.visible_in(&s.page))
        {
            state.error = None;
        }
    }
    if let Some((thread, result)) = state.read.take()
        && current.as_ref() == Some(&thread)
    {
        match result {
            Ok(detail) => state.detail = Some(detail),
            Err(_) => state.detail = None,
        }
        changed = true;
    }
    let completed = state.sending.iter_mut().enumerate().find_map(|(index, (_, delivery))| {
        match delivery.try_recv() {
            Ok(result) => Some((index, result)),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some((index, Err("The worker control request was interrupted.".into()))),
        }
    });
    if let Some((index, result)) = completed {
        let (target, _) = state.sending.swap_remove(index);
        match result {
            Ok(true) => {
                if let Some(detail) = state.detail.as_mut()
                    && target.thread() == Some(&detail.thread_id)
                {
                    match &target {
                        Target::Queued { run, .. } => {
                            detail.queue.retain(|entry| entry.run_id != *run)
                        }
                        Target::Paused { .. } => detail.status = "stopped".into(),
                        Target::RecoverWorktree { run, .. } if run == &detail.run_id => {
                            detail.missing_worktree = None
                        }
                        _ => {}
                    }
                }
                state.cooling = Some((target, now + 6.));
            }
            Ok(false) => {
                state.cooling = Some((target.clone(), now + 6.));
                let message = if matches!(target, Target::Queued { .. }) {
                    "Waiting for the host to confirm cancellation."
                } else if matches!(target, Target::RecoverWorktree { .. }) {
                    "Waiting for the host to confirm the workspace change."
                } else {
                    "Waiting for the host to confirm the stop."
                };
                state.error = Some((target, message.into()));
            }
            Err(message) => state.error = Some((target, message)),
        }
        // Supersede any read begun before this mutation was acknowledged.
        if let Some(thread) = current.clone() {
            state.load_detail(thread, s.host.clone(), s.wake.as_ref());
            state.next_read = now + 8.;
        }
        s.activity.refresh_coordinator_if_idle(&s.host);
        s.refresh_catalog();
        changed = true;
    }
    let state = &mut s.turn_control;
    if state
        .cooling
        .as_ref()
        .is_some_and(|(_, deadline)| now >= *deadline)
    {
        if let Some((target @ (Target::Main { .. } | Target::Project { .. } | Target::Worker { .. }), _)) = state.cooling.take() {
            state.force_ready = Some(target);
        }
        changed = true;
    }
    if let Some(thread) = current
        && now >= state.next_read
        && (changed || !state.read.is_pending())
    {
        state.load_detail(thread, s.host.clone(), s.wake.as_ref());
        state.next_read = now + 8.;
    }
    changed
}

pub(super) fn button(s: &State, touch: bool, c: &Colors) -> Option<El> {
    let target = Target::current(s)?;
    if let Target::Paused { environment, thread, run } = &target {
        let (environment, thread, run) = (environment.clone(), thread.clone(), run.clone());
        if s.waiting_for_checkout(&thread, &run) {
            return Some(super::worker_header::action("cancel-checkout-wait", "Cancel checkout wait", touch, s.worker_action.is_pending(), c)
                .child(label("Cancel wait", META, c.secondary))
                .on_press(move |s: &mut State| s.checkout_waits.retain(|(_, t, r)| t != &thread || r != &run)));
        }
        return Some(super::worker_header::action("resume-worker", "Resume worker", touch, s.worker_action.is_pending(), c)
            .child(glyph(&icons::PLAY, 11., c.secondary).a11y_hidden())
            .child(label("Resume", META, c.secondary).a11y_hidden())
            .on_press(move |s: &mut State| {
                if Target::current(s).as_ref() == Some(&target) {
                    s.control_worker_thread("resume", environment.clone(), thread.clone(), run.clone());
                }
            }));
    }
    let busy = s.turn_control.busy(&target);
    let pending = s.turn_control.pending_on(&target);
    let force = s.turn_control.can_force(&target);
    let (name, help) = if pending {
        ("Stop requested", "A stop was requested for this run")
    } else if force {
        ("Force stop", "End the unresponsive process for this run")
    } else {
        ("Stop current run", "Stop the current run and keep this worker thread")
    };
    let tint = if busy { c.muted } else { c.secondary };
    Some(
        super::worker_header::action("stop-turn", name, touch, busy, c)
            .help(help)
            .child(el().size(8., 8.).radius(2.).fill(tint).a11y_hidden())
            .child(label(if pending { "Stopping…" } else if force { "Force stop" } else { "Stop" }, META, tint).a11y_hidden())
            .on_press(move |s: &mut State| {
                if Target::current(s).as_ref() == Some(&target) {
                    s.turn_control
                        .send(target.clone(), s.host.clone(), s.wake.as_ref());
                }
            }),
    )
}

/// The composer's send button while a turn runs and the draft is empty: the same 44pt slot and
/// 30pt face as Send, so stopping never moves the composer.
pub(super) fn composer_stop(s: &State, c: &Colors) -> Option<El> {
    let target = Target::composer(s)?;
    let busy = s.turn_control.busy(&target);
    let pending = s.turn_control.pending_on(&target);
    let force = s.turn_control.can_force(&target);
    let help = if pending { "Stop requested" } else if force { "Force stop this turn" } else { "Stop this turn" };
    Some(
        el().size(44., 44.)
            .key("send-button")
            .center()
            .role("button")
            .focusable(true)
            .disabled(busy)
            .label(help)
            .help(help)
            .cursor(Cursor::Pointer)
            .child(
                el().size(30., 30.)
                    .center()
                    .radius(15.)
                    .fill(if pending { c.pill } else { c.text })
                    .child(if force { glyph(&icons::CLEAR, 16., c.composer) } else {
                        el().size(10., 10.).radius(2.5).fill(if pending { c.muted } else { c.composer })
                    }),
            )
            .on_press(move |s: &mut State| {
                if Target::composer(s).as_ref() == Some(&target) {
                    s.turn_control.send(target.clone(), s.host.clone(), s.wake.as_ref());
                }
            }),
    )
}

fn queue_action(
    s: &State,
    c: &Colors,
    run: &QueuedRun,
    ordinal: u64,
    target: Option<Target>,
    send_now: bool,
) -> El {
    let verb = if send_now { "Send now" } else { "Cancel" };
    let key = format!("{}/{}", if send_now { "send-queued-now" } else { "cancel-queued" }, run.run_id);
    let accessible = format!("{verb} queued message {ordinal}");
    let pending = target.as_ref().is_some_and(|item| s.turn_control.sending.iter().any(|(sent, _)| sent == item));
    let disabled = target.as_ref().is_none_or(|item| s.turn_control.busy(item));
    let help = if send_now {
        run.send_now_reason.as_deref().unwrap_or(if target.is_some() {
            "Join the current turn without stopping it"
        } else { "The host has not confirmed live steering for this message" })
    } else { "Cancel this queued message" };
    let text = if pending && send_now { "Sending…" } else if pending { "Cancelling…" } else { verb };
    let on_press = move |s: &mut State| {
        let Some(target) = &target else { return };
        let current = s.turn_control.detail(s).and_then(|detail| match target {
            Target::SendQueued { run, .. } => detail.send_queued(run),
            Target::Queued { run, .. } => detail.queued(run),
            _ => None,
        });
        if current.as_ref() == Some(target) {
            s.turn_control.send(target.clone(), s.host.clone(), s.wake.as_ref());
        }
    };
    row()
        .key(key)
        .h(if s.embedded { 44. } else { 28. })
        .min_w(if s.embedded { 44. } else { 0. })
        .px(if s.embedded { 7. } else { 6. })
        .items_center()
        .justify_center()
        .radius(6.)
        .cursor(if disabled { Cursor::Default } else { Cursor::Pointer })
        .role("button")
        .label(accessible)
        .help(help)
        .focusable(true)
        .press_on_return()
        .disabled(disabled)
        .focus_ring(1.5, 1., c.secondary)
        .hover_fill(c.hover)
        .child(label(text, META, if disabled { c.muted } else { c.text })
            .key(format!("{verb}-face/{ordinal}")).a11y_hidden())
        .on_press(on_press)
}

pub(super) fn queue(s: &State, c: &Colors, width: f32) -> Option<El> {
    let detail = s.turn_control.detail(s)?;
    if detail.queue.is_empty() { return None; }

    let mut list = col().w_full();
    if detail.queue.len() > 2 || s.turn_control.expanded_queue_message.is_some() {
        list = list.max_h(if s.embedded { 144. } else { 150. })
            .scroll(rune::ScrollSpec { stick_bottom: false });
    }
    for (index, run) in detail.queue.iter().enumerate() {
        let ordinal = run.ordinal.unwrap_or(index as u64 + 1);
        let status = if run.held { "Held" } else { "Queued" };
        let open = s.turn_control.expanded_queue_message.as_ref() == Some(&run.run_id);
        let run_id = run.run_id.clone();
        let disclosure = row()
            .key(format!("queued-message/{run_id}"))
            .grow(1.).min_w(0.).gap(6.).px(4.)
            .h(if s.embedded { 44. } else { 28. }).items_center()
            .radius(6.).hover_fill(c.hover)
            .role("button").label(format!("{status} message {ordinal}"))
            .expanded(open).focusable(true).press_on_return()
            .focus_ring(1.5, 1., c.secondary)
            .cursor(Cursor::Pointer)
            .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 11., c.secondary).a11y_hidden())
            .child(label(run.summary.as_deref().unwrap_or("Queued message"), META, c.prose)
                .shrink().min_w(0.).max_lines(1))
            .on_press(move |s: &mut State| {
                if s.turn_control.expanded_queue_message.as_ref() == Some(&run_id) {
                    s.turn_control.expanded_queue_message = None;
                } else {
                    s.turn_control.expanded_queue_message = Some(run_id.clone());
                }
            });
        let mut item = col().key(format!("queued-run/{}", run.run_id)).w_full();
        if index > 0 { item = item.border_sides([1., 0., 0., 0.], c.edge_soft); }
        let actions = row().w_full().items_center().gap(3.)
            .child(disclosure)
            .child(queue_action(s, c, run, ordinal, detail.send_queued(&run.run_id), true))
            .children(detail.queued(&run.run_id).map(|target| queue_action(s, c, run, ordinal, Some(target), false)));
        item = item.child(actions);
        if open {
            item = item.child(col().w_full().px(6.).pb(8.).gap(5.)
                .child(label(run.text.as_deref().or(run.summary.as_deref()).unwrap_or("Queued message"), META, c.prose)
                    .w_full().wrap_anywhere())
                .children(run.send_now_reason.as_deref().map(|reason|
                    label(reason, META, c.secondary).w_full().wrap_anywhere())));
        }
        list = list.child(item);
    }
    let heading = row()
        .w_full().px(4.).gap(6.).items_center()
        .child(glyph(&icons::STATUS_QUEUED, 11., c.secondary).a11y_hidden())
        .child(label(&format!("{} queued", detail.queue.len()), META, c.secondary))
        .children(detail.queue.iter().any(|run| run.held).then(|| label("· Held", META, c.paused)));
    Some(col()
        .key("worker-queue")
        .role("region").label("Queued messages")
        .w((width - 16.).max(0.)).mb(10.)
        .px(7.).pt(6.).pb(3.)
        .radius(10.).continuous_corners()
        .border(1., c.edge_soft).fill(c.card)
        .child(heading).child(list))
}

pub(super) fn steering_notice(s: &State) -> Option<&str> {
    s.turn_control.detail(s)?.steering_notice.as_deref()
}

pub(super) fn worktree_recovery(s: &State, c: &Colors, width: f32) -> Option<El> {
    let target = s.turn_control.detail(s)?.recover_worktree()?;
    let pending = s.turn_control.pending_on(&target);
    Some(
        col()
            .key("worker-worktree-recovery")
            .w(width)
            .gap(5.)
            .px(12.)
            .py(8.)
            .radius(8.)
            .fill(c.card)
            .child(label("Worktree unavailable", META, c.text))
            .child(label("Restore the worktree to keep using it, or switch this thread to the project’s shared folder. Switching won’t replay the failed message.", META, c.secondary).w_full())
            .child(
                row()
                    .key("recover-worker-worktree")
                    .min_h(32.)
                    .px(8.)
                    .items_center()
                    .radius(7.)
                    .role("button")
                    .label("Use project folder")
                    .focusable(true)
                    .disabled(pending)
                    .cursor(Cursor::Pointer)
                    .hover_fill(c.hover)
                    .child(label(if pending { "Switching…" } else { "Use project folder" }, META, c.text))
                    .on_press(move |s: &mut State| {
                        if s.turn_control.detail(s).and_then(WorkerDetail::recover_worktree).as_ref() == Some(&target) {
                            s.turn_control.send(target.clone(), s.host.clone(), s.wake.as_ref());
                        }
                    }),
            ),
    )
}

pub(super) fn error(s: &State) -> Option<&str> {
    if s.can_operate && s.turn_control.force_ready.is_some()
        && Target::current(s).is_some_and(|target| s.turn_control.can_force(&target))
        && s.turn_control.error.as_ref().is_none_or(|(_, msg)| msg.starts_with("Waiting for the host"))
    {
        return Some("This turn is still running. Force stop ends its agent process and may interrupt open work.");
    }
    if let Some((target, msg)) = &s.turn_control.error
        && s.can_operate
    {
        let current = match target {
            Target::Queued { environment, .. } => target.visible_in(&s.page) &&
                s.turn_control.detail(s).is_none_or(|detail| detail.environment_id == *environment),
            Target::RecoverWorktree { .. } => {
                s.turn_control.detail(s).and_then(WorkerDetail::recover_worktree).as_ref() == Some(target)
            }
            Target::Submitted { .. } => target.visible_in(&s.page),
            _ => Target::current(s).as_ref() == Some(target),
        };
        if current {
            return Some(msg.as_str());
        }
    }
    let detail = s.turn_control.detail(s)?;
    (!detail.supports_exact_control && (detail.status == "paused" || !detail.queue.is_empty()))
        .then_some("Update the Tot host to stop paused work or cancel queued messages here.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_stop_follows_the_displayed_run_and_pending_requests_stay_local() {
        let mut s = crate::tests::state("http://127.0.0.1:1", false);
        s.can_operate = true;
        s.page = Page::Project("project".into());
        let channel = &mut s.catalog.project_bots[0];
        channel.active_run_id = Some("successor".into());
        s.send_started.insert(s.page.clone(), crate::RecentSend {
            id: "old".into(), at: std::time::Instant::now(), run_seen: false, work_seen: false, last_receipt: None, receipt_phase: None,
            optimistic_until: None,
        });
        let current = Target::composer(&s).unwrap();
        assert_eq!(current.request().1, json!({"projectBotId":"project","threadId":"bot-thread","runId":"successor"}));
        let (_sender, pending) = mpsc::channel();
        s.turn_control.sending.push((Target::Submitted { project: None, message: "main".into() }, pending));
        assert!(!s.turn_control.busy(&current));
        s.turn_control.cooling = Some((current.clone(), 6.));
        poll(&mut s, 5.);
        assert!(!s.turn_control.can_force(&current));
        poll(&mut s, 7.);
        assert!(s.turn_control.can_force(&current));
        s.catalog.project_bots[0].active_run_id = Some("different".into());
        assert!(!s.turn_control.can_force(&Target::current(&s).unwrap()));
    }

    #[test]
    fn missing_worktree_recovery_uses_the_exact_failed_worker_and_path() {
        let detail: WorkerDetail = serde_json::from_value(json!({
            "environmentId":"env", "threadId":"worker", "runId":"failed", "status":"failed",
            "missingWorktree":"/managed/checkout"
        })).unwrap();
        assert_eq!(detail.recover_worktree().unwrap().request(), (
            "/api/agent/native-control",
            json!({"action":"recover-worktree","environmentId":"env","threadId":"worker",
                "runId":"failed","worktreePath":"/managed/checkout"}),
        ));
        let mut stale = detail;
        stale.status = "running".into();
        assert!(stale.recover_worktree().is_none());
    }

    #[test]
    fn missing_worktree_recovery_fits_the_worker_view_and_disappears_when_read_only() {
        use crate::tests::{find, settle, state};
        use rune::{Env, Runtime};

        for (size, embedded) in [((1040., 740.), false), ((390., 844.), true)] {
            let mut s = state("http://127.0.0.1:1", embedded);
            s.page = Page::Worker { project: "project".into(), thread: "child".into() };
            s.rail_hidden = true;
            s.can_operate = true;
            s.turn_control.worker_thread = Some("child".into());
            s.turn_control.detail = Some(serde_json::from_value(json!({
                "environmentId":"env", "threadId":"child", "runId":"run", "status":"failed",
                "missingWorktree":"/managed/project/child",
            })).unwrap());
            let mut rt = Runtime::new(s, super::super::view, size, Env::new(true, 1.));
            settle(&mut rt);
            let card = find(&rt, "worker-worktree-recovery").unwrap();
            let button = rt.elements().into_iter()
                .find(|element| element.key.as_deref() == Some("recover-worker-worktree"))
                .unwrap();
            assert_eq!(button.label.as_deref(), Some("Use project folder"));
            assert!(card[0] >= 0. && card[0] + card[2] <= size.0);
            assert!(button.rect[1] + button.rect[3] <= size.1);
            rt.update(|s, _| s.can_operate = false);
            settle(&mut rt);
            assert!(find(&rt, "recover-worker-worktree").is_none());
        }
    }

    #[test]
    fn turn_control_uses_exact_worker_queue_and_pause_bindings() {
        let mut s = crate::tests::state("http://127.0.0.1:1", false);
        s.can_operate = true;
        s.page = Page::Worker {
            project: "bot".into(),
            thread: "worker".into(),
        };
        let response = json!({
            "environmentId":"env", "threadId":"worker", "runId":"paused", "status":"paused",
            "supportsExactControl":true,
            "queue":[
                {"runId":"ordinal-3","held":true,"ordinal":3,"canCancel":true},
                {"runId":"handoff-4","held":true,"ordinal":4,"canCancel":false}
            ],
        });
        s.turn_control.detail = Some(serde_json::from_value(response.clone()).unwrap());
        assert_eq!(
            Target::current(&s).unwrap().request(),
            (
                "/api/agent/native-control",
                json!({"action":"stop","environmentId":"env","threadId":"worker","runId":"paused"})
            )
        );
        let detail = s.turn_control.detail(&s).unwrap();
        assert_eq!(
            detail.queued("ordinal-3").unwrap().request(),
            (
                "/api/agent/native-control",
                json!({"action":"cancel-queued","environmentId":"env","threadId":"worker","runId":"ordinal-3"})
            )
        );
        assert!(detail.queued("paused").is_none());
        assert!(detail.queued("handoff-4").is_none());
        s.page = Page::Worker {
            project: "bot".into(),
            thread: "another".into(),
        };
        assert!(Target::current(&s).is_none());
        assert!(s.turn_control.detail(&s).is_none());
        s.page = Page::Worker {
            project: "bot".into(),
            thread: "worker".into(),
        };
        let mut old = response.clone();
        old.as_object_mut().unwrap().remove("supportsExactControl");
        s.turn_control.detail = Some(serde_json::from_value(old).unwrap());
        assert!(Target::current(&s).is_none());
        assert!(
            s.turn_control
                .detail(&s)
                .unwrap()
                .queued("ordinal-3")
                .is_none()
        );
        assert!(error(&s).unwrap().contains("Update the Tot host"));
        s.can_operate = false;
        assert!(error(&s).is_none());
        assert!(s.turn_control.detail(&s).is_none());

        s.can_operate = true;
        s.page = Page::Worker {
            project: "project".into(),
            thread: "child".into(),
        };
        s.catalog.project_bots[0].workers[0].run.active_run_id = Some("current".into());
        assert_eq!(
            Target::current(&s).unwrap().request(),
            ("/api/agent/stop", json!({"threadId":"child","runId":"current","stopMode":"stop"})),
        );
        let mut visible = response;
        visible["threadId"] = json!("child");
        s.turn_control.detail = Some(serde_json::from_value(visible).unwrap());
        let mut rt = rune::Runtime::new(s, crate::view, (1180., 760.), rune::Env::new(true, 1.));
        rt.frame(0.);
        let elements = rt.elements();
        for (key, label) in [
            ("worker-queue", "Queued messages"),
            ("cancel-queued/ordinal-3", "Cancel queued message 3"),
            ("resume-worker", "Resume worker"),
        ] {
            assert!(
                elements
                    .iter()
                    .any(|item| item.key.as_deref() == Some(key)
                        && item.label.as_deref() == Some(label)),
                "missing {key}"
            );
        }
        assert!(
            !elements
                .iter()
                .any(|item| item.key.as_deref() == Some("cancel-queued/handoff-4"))
        );
    }

    const HELD_PREVIEW: &str = "Check whether the new settings survive a restart, including the theme and keyboard preferences. Keep the existing defaults and report what changed.";
    const QUEUED_PREVIEW: &str = "Verify the empty state after the settings check.";

    fn queue_fixture(embedded: bool, split: bool) -> State {
        let mut s = crate::tests::state("http://127.0.0.1:1", embedded);
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.rail_hidden = !split;
        s.can_operate = true;
        s.history_loaded = true;
        s.messages = serde_json::from_value(json!([
            {"id":"worker-reply","role":"assistant","text":"The settings fixture is ready for review."}
        ])).unwrap();
        s.turn_control.worker_thread = Some("child".into());
        s.turn_control.detail = Some(serde_json::from_value(json!({
            "environmentId":"env", "threadId":"child", "runId":"active", "status":"running",
            "supportsExactControl":true, "canSend":true, "queue":[
                {"runId":"held","ordinal":2,"held":false,"summary":"Check the saved settings","text":HELD_PREVIEW,
                    "canCancel":true,"sendNowReason":"This message needs its own turn."},
                {"runId":"queued","ordinal":3,"held":false,"summary":QUEUED_PREVIEW,
                    "canCancel":false,"sendNowTargetRunId":"active"}
            ],
        })).unwrap());
        if split {
            s.open_work_area();
            s.work_area_state.reveal.snap(true);
        }
        s
    }

    #[test]
    fn worker_queue_panel_fits_with_readable_previews_and_exact_controls() {
        use crate::tests::{find, settle};
        for (size, embedded, split) in [
            ((1900., 1000.), false, true),
            ((390., 740.), true, false),
            ((320., 660.), true, false),
        ] {
            let mut rt = rune::Runtime::new(queue_fixture(embedded, split), crate::view, size, rune::Env::new(true, 1.));
            settle(&mut rt);
            let panel = find(&rt, "worker-queue").unwrap();
            let pane = find(&rt, "conversation-pane").unwrap();
            let button = find(&rt, "cancel-queued/held").unwrap();
            assert!(pane[1] + pane[3] - (panel[1] + panel[3]) >= 10., "{size:?}: queue is flush with the pane edge");
            assert!(button[0] + button[2] <= panel[0] + panel[2], "{size:?}: Cancel overflows the queue panel");
            let send = find(&rt, "send-queued-now/queued").unwrap();
            let first = find(&rt, "queued-message/held").unwrap();
            let second = find(&rt, "queued-message/queued").unwrap();
            assert!(first[1] < second[1], "{size:?}: host queue order changed");
            assert!(send[0] >= first[0] && send[0] + send[2] <= panel[0] + panel[2]);
            if embedded {
                assert!(button[2] >= 44. && button[3] >= 44. && send[2] >= 44. && send[3] >= 44.);
            } else {
                assert!(panel[3] <= 90. && button[3] <= 28., "{size:?}: oversized queue");
            }
            assert!(rt.elements().iter().any(|item| item.key.as_deref() == Some("send-queued-now/queued")
                && item.label.as_deref() == Some("Send now queued message 3")));
            crate::tests::press(&mut rt, "queued-message/held");
            settle(&mut rt);
            assert!(rt.elements().iter().any(|item| item.text.as_deref() == Some(HELD_PREVIEW)
                && item.rect[3] > 16.), "{size:?}: full text is not available on disclosure");
            crate::tests::press(&mut rt, "queued-message/held");
            settle(&mut rt);
            assert!(find(&rt, "cancel-queued/queued").is_none());
            crate::tests::press(&mut rt, "cancel-queued/held");
            let (target, _) = rt.state.turn_control.sending.first().expect("cancel requested");
            assert_eq!(target.request().1, json!({
                "action":"cancel-queued","environmentId":"env","threadId":"child","runId":"held"
            }));
        }
    }

    #[test]
    fn worker_queue_send_now_targets_the_exact_active_run() {
        use crate::tests::{press, settle};
        let mut rt = rune::Runtime::new(queue_fixture(false, false), crate::view,
            (1000., 800.), rune::Env::new(true, 1.));
        settle(&mut rt);
        press(&mut rt, "send-queued-now/held");
        assert!(rt.state.turn_control.sending.is_empty());
        press(&mut rt, "send-queued-now/queued");
        let (target, _) = rt.state.turn_control.sending.first().expect("promotion requested");
        assert_eq!(target.request().1, json!({
            "action":"send-queued-now","environmentId":"env","threadId":"child",
            "runId":"queued","targetRunId":"active"
        }));
    }

    #[test]
    fn worker_queue_cancel_uses_native_http_and_keeps_rejection_visible_after_refresh() {
        use crate::tests::{find, press, settle};
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        use std::time::{Duration, Instant};

        for confirmed in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let mut state = queue_fixture(false, false);
            state.host = crate::tests::state(&endpoint, false).host;
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert_eq!(line.trim(), "POST /api/agent/native-control HTTP/1.1");
                let mut content_length = 0;
                let mut has_origin = false;
                let mut has_request_marker = false;
                loop {
                    line.clear();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" { break; }
                    let (name, value) = line.split_once(':').unwrap();
                    match name.to_ascii_lowercase().as_str() {
                        "content-length" => content_length = value.trim().parse().unwrap(),
                        "origin" => has_origin = value.trim() == endpoint,
                        "x-tot-request" => has_request_marker = value.trim() == "1",
                        _ => {}
                    }
                }
                assert!(has_origin && has_request_marker);
                let mut body = vec![0; content_length];
                reader.read_exact(&mut body).unwrap();
                assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap(), json!({
                    "action":"cancel-queued","environmentId":"env","threadId":"child","runId":"held"
                }));
                let (status, response) = if confirmed {
                    ("200 OK", json!({"status":"confirmed","environmentId":"env","threadId":"child","runId":"held"}))
                } else {
                    ("400 Bad Request", json!({"error":"That message is no longer queued."}))
                };
                let response = response.to_string();
                write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
            });
            let mut rt = rune::Runtime::new(state, crate::view, (1000., 800.), rune::Env::new(true, 1.));
            settle(&mut rt);
            press(&mut rt, "cancel-queued/held");
            press(&mut rt, "cancel-queued/held");
            assert_eq!(rt.state.turn_control.sending.len(), 1);
            let started = Instant::now();
            while !rt.state.turn_control.sending.is_empty() {
                poll(&mut rt.state, 1.);
                assert!(started.elapsed() < Duration::from_secs(3));
                std::thread::yield_now();
            }
            server.join().unwrap();
            assert_eq!(rt.state.turn_control.detail.as_ref().unwrap().queue.iter()
                .map(|run| run.run_id.as_str()).collect::<Vec<_>>(),
                if confirmed { vec!["queued"] } else { vec!["held", "queued"] });
            if !confirmed {
                rt.state.turn_control.detail.as_mut().unwrap().queue.clear();
                assert_eq!(error(&rt.state), Some("That message is no longer queued."));
                rt.state.turn_control.detail = None;
                assert_eq!(error(&rt.state), Some("That message is no longer queued."));
                rt.invalidate();
                settle(&mut rt);
                assert!(rt.elements().iter().any(|el| !el.exiting &&
                    el.text.as_deref() == Some("That message is no longer queued.")));
                rt.state.page = Page::Main;
                assert_eq!(error(&rt.state), None);
            }
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, "cancel-queued/held").is_none());
        }
    }

    #[test]
    #[ignore]
    fn worker_queue_panel_native_snapshots() {
        let Ok(dir) = std::env::var("TOT_QUEUE_PANEL_SNAP_DIR") else { return; };
        for (name, size, dims, embedded, split, theme) in [
            ("worker-queue-split", "1900x1000", (1900., 1000.), false, true, "dark"),
            ("worker-queue-narrow", "390x740", (390., 740.), true, false, "light"),
        ] {
            let s = queue_fixture(embedded, split);
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Worker queue fixture", dims, || unreachable!(), crate::view)
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec).init(move || s)
                .args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
                .try_run().unwrap();
        }
    }
}
