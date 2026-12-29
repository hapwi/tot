use super::{Channel, Colors, META, State, Worker, label, turn_control, well};
use rune::{Cursor, El, row};

pub(super) fn action(key: &str, accessible: &str, touch: bool, disabled: bool, c: &Colors) -> El {
    row()
        .key(key.to_owned())
        .h(if touch { 44. } else { 26. })
        .min_w(if touch { 44. } else { 0. })
        .px(9.)
        .gap(5.)
        .items_center()
        .justify_center()
        .radius(6.)
        .continuous_corners()
        .hover_fill(c.hover)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .role("button")
        .label(accessible.to_owned())
        .focusable(true)
        .press_on_return()
        .disabled(disabled)
}

pub(super) fn actions(
    s: &State,
    project: Option<&Channel>,
    worker: Option<&Worker>,
    c: &Colors,
) -> Option<El> {
    let touch = s.embedded;
    let stop = turn_control::button(s, touch, c);
    let delete = s.can_operate.then(|| project.zip(worker)).flatten();
    if stop.is_none() && delete.is_none() {
        return None;
    }
    let mut actions = well(row().key("worker-header-actions"), c, 8.)
        .padding(2.)
        .gap(2.)
        .items_center()
        .children(stop);
    if let Some((project, worker)) = delete {
        let busy = s.worker_action.is_pending();
        let tint = if busy { c.muted } else { c.secondary };
        let thread = worker.thread_id.clone();
        if s.confirm_delete_worker.as_deref() == Some(&thread) {
            let project = project.id.clone();
            actions = actions
                .child(
                    action(
                        "worker-header-delete-confirm",
                        "Confirm delete worker thread",
                        touch,
                        busy,
                        c,
                    )
                    .border(1., c.error.alpha(0.5))
                    .help("Delete this worker thread. Active or pending work blocks deletion.")
                    .on_press(move |s: &mut State| {
                        s.dismiss_worker_thread(project.clone(), thread.clone())
                    })
                    .child(
                        label("Confirm delete", META, if busy { c.muted } else { c.error })
                            .a11y_hidden(),
                    ),
                )
                .child(
                    action(
                        "worker-header-delete-cancel",
                        "Cancel deletion",
                        touch,
                        false,
                        c,
                    )
                    .on_press_tx(|s: &mut State, tx: &mut rune::Tx| {
                        s.confirm_delete_worker = None;
                        tx.focus_when_shown("worker-header-delete", false);
                    })
                    .child(label("Cancel", META, c.secondary).a11y_hidden()),
                );
        } else {
            actions = actions.child(
                action(
                    "worker-header-delete",
                    "Delete worker thread",
                    touch,
                    busy,
                    c,
                )
                .help(if busy {
                    "Another worker action is in progress"
                } else {
                    "Review deletion of this worker thread"
                })
                .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
                    s.confirm_delete_worker = Some(thread.clone());
                    tx.focus_when_shown("worker-header-delete-cancel", false);
                })
                .child(
                    label(if busy { "Please wait…" } else { "Delete" }, META, tint).a11y_hidden(),
                ),
            );
        }
    }
    Some(actions)
}

pub(super) fn issue_links(s: &State, project: Option<&Channel>, c: &Colors) -> Option<El> {
    let (channel, thread) = match &s.page {
        super::Page::Project(_) => (project?, project?.thread_id.as_ref()?),
        super::Page::Worker { thread, .. } => (project?, thread),
        super::Page::WorkerReference { thread, environment }
            if environment.is_some() && environment == &s.catalog.environment_id => {
                (s.catalog.project_bots.iter().find(|p| p.issue_links.contains_key(thread))?, thread)
            }
        _ => return None,
    };
    let issues = channel.issue_links.get(thread)?;
    let mut links = row().items_center().gap(4.);
    let mut shown = false;
    for issue in issues {
        let Some(url) = issue.url() else { continue; };
        let accessible = format!("{} #{} · {} · {}", issue.repository, issue.number, issue.title, issue.state);
        let key = format!("thread-issue/{}/{}/{}", issue.host, issue.repository, issue.number);
        links = links.child(action(&key, &accessible, s.embedded, false, c)
            .role("link").help(accessible).max_w(240.).fill(c.action.alpha(0.08))
            .child(label(&format!("Issue #{}", issue.number), META, c.action).max_lines(1))
            .child(label(&issue.title, META, c.secondary).min_w(0.).shrink().max_lines(1))
            .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
                if let crate::ChatLink::System(target) = s.route_chat_link(&url) {
                    let _ = tx.open_url(&target);
                }
            }));
        shown = true;
    }
    shown.then(|| rune::el().w_full().min_w(0.).scroll_x().scroll_edge_fade(10.).child(links))
}
