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
