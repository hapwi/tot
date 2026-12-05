use super::{Channel, Colors, META, State, Worker, glyph, icons, label, turn_control};
use rune::{Cursor, El, row};

pub(super) fn action(key: &str, accessible: &str, compact: bool, disabled: bool, c: &Colors) -> El {
    row()
        .key(key.to_owned())
        .h(if compact { 44. } else { 30. })
        .min_w(if compact { 44. } else { 0. })
        .px(if compact { 6. } else { 9. })
        .gap(5.)
        .items_center()
        .justify_center()
        .radius(7.)
        .border(1., c.edge_soft)
        .hover_fill(c.hover)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .role("button")
        .label(accessible.to_owned())
        .help(accessible.to_owned())
        .focusable(true)
        .press_on_return()
        .disabled(disabled)
}

pub(super) fn actions(
    s: &State,
    project: Option<&Channel>,
    worker: Option<&Worker>,
    compact: bool,
    c: &Colors,
) -> Option<El> {
    let stop = turn_control::button(s, compact, c);
    let delete = s.can_operate.then(|| project.zip(worker)).flatten();
    if stop.is_none() && delete.is_none() {
        return None;
    }
    let mut actions = row()
        .key("worker-header-actions")
        .gap(5.)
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
                        "Confirm delete worker",
                        compact,
                        busy,
                        c,
                    )
                    .border(1., c.error.alpha(0.5))
                    .on_press(move |s: &mut State| {
                        s.dismiss_worker_thread(project.clone(), thread.clone())
                    })
                    .child(label(
                        if busy {
                            "Deleting…"
                        } else {
                            "Confirm delete"
                        },
                        META,
                        if busy { c.muted } else { c.error },
                    )),
                )
                .child(
                    action(
                        "worker-header-delete-cancel",
                        "Cancel deletion",
                        compact,
                        false,
                        c,
                    )
                    .on_press_tx(|s: &mut State, tx: &mut rune::Tx| {
                        s.confirm_delete_worker = None;
                        tx.focus_when_shown("worker-header-delete", false);
                    })
                    .child(glyph(&icons::CLEAR, 12., c.secondary))
                    .child(label("Cancel", META, c.secondary)),
                );
        } else {
            actions = actions.child(action("worker-header-delete", "Delete worker", compact, busy, c)
                .help("Delete this worker, clean up leftovers, and tell the project bot to forget it")
                .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
                    s.confirm_delete_worker = Some(thread.clone());
                    tx.focus_when_shown("worker-header-delete-cancel", false);
                })
                .child(glyph(&icons::CLEAR, 12., tint))
                .child(label(if busy { "Deleting…" } else { "Delete" }, META, tint)));
        }
    }
    Some(actions)
}
