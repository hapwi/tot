use super::{Colors, LABEL, META, State, glyph, icons, label};
use crate::transcript::WorkerActivity;
use rune::{Cursor, El, ScrollSpec, col, el, row};

pub(super) fn log_toggle(s: &State, thread: &str, c: &Colors) -> El {
    let open = s.worker_log.open;
    let thread = thread.to_owned();
    let action = if open { "Hide activity" } else { "Show activity" };
    super::recessed(row().key("worker-log-toggle")
        .min_h(if s.embedded { 44. } else { 28. }).self_center()
        .role("button").label(action).expanded(open).cursor(Cursor::Pointer)
        .focusable(true).press_on_return()
        .on_press(move |s: &mut State| {
            if s.worker_log.open { s.worker_log.close(); }
            else { s.worker_log.load(&s.host, &thread, None, s.wake.clone()); }
        })
        .child(label("Activity", LABEL, c.secondary)), c)
}

pub(super) fn log_panel(s: &State, thread: &str, width: f32, c: &Colors) -> El {
    let log = &s.worker_log;
    let pending = log.pending();
    let page = log.page.as_ref();
    let mut list = col().key("worker-log-list").w_full().grow(1.).shrink().min_h(0.)
        .gap(10.).py(8.).scroll(ScrollSpec { stick_bottom: false });
    let mut actions = row().gap(8.).items_center();
    for (title, key, cursor) in [
        ("Latest activity", "worker-log-latest", log.previous.then_some(None)),
        ("Earlier activity", "worker-log-earlier", page.and_then(|page| page.older.clone()).map(Some)),
    ] {
        if let Some(cursor) = cursor {
            let thread = thread.to_owned();
            actions = actions.child(super::recessed(row().key(key).min_h(28.).role("button").label(title)
                .cursor(Cursor::Pointer).focusable(true).press_on_return()
                .on_press_tx(move |s: &mut State, tx| {
                    s.worker_log.load(&s.host, &thread, cursor.clone(), s.wake.clone());
                    tx.scroll_to_instant("worker-log-list", 0., 0.);
                }).child(label(title, META, c.secondary)), c));
        }
    }
    if let Some(error) = &log.error {
        list = list.child(label(error, META, c.secondary).role("status").wrap());
    } else if pending && page.is_none() {
        list = list.child(label("Loading activity…", META, c.secondary).role("status"));
    }
    if let Some(page) = page {
        let mut has_steps = false;
        for slice in page.messages.chunk_by(|a, b| a.worker_activity.is_some()
            && b.worker_activity.is_some() && a.thread_run().is_some() && a.thread_run() == b.thread_run()) {
            let steps = slice.iter().filter_map(|row| row.worker_activity.as_ref()).collect::<Vec<_>>();
            if let Some(first) = steps.first() {
                has_steps = true;
                list = list.child(group(s, &format!("worker-log/{}", first.id), &steps, width - 24., c));
            }
        }
        if !has_steps {
            list = list.child(label("No activity in this page.", META, c.secondary).role("status"));
        }
    }
    col().key("worker-log-panel").instant_changes().role("region").label("Worker activity")
        .w(width).px(12.).py(12.).gap(8.).radius(12.).fill(c.composer)
        .border_gradient(1., c.edge_top, c.edge).shadow(2., 12., c.shadow)
        .child(label("Work activity", LABEL, c.text)).child(actions).child(list)
}

pub(super) fn group(
    s: &State,
    entry: &str,
    steps: &[&WorkerActivity],
    width: f32,
    c: &Colors,
) -> El {
    let key = format!("worker-details/{entry}");
    let open = s.expanded_messages.contains(&key);
    let active = steps.iter().rev().find(|step| step.active);
    let failed = steps.iter().filter(|step| step.status == "Failed").count();
    let stopped = steps.iter().filter(|step| step.status == "Stopped").count();
    let cancelled = steps.iter().filter(|step| step.status == "Cancelled").count();
    let declined = steps.iter().filter(|step| step.status == "Declined").count();
    let summary = if steps.len() == 1 {
        format!("{} · {}", steps[0].context.preview.as_deref().unwrap_or(steps[0].title), steps[0].status)
    } else {
        let mut summary = format!("{} work steps", steps.len());
        if let Some(step) = active {
            summary.push_str(&format!(" · {} {}", step.title, step.status.to_lowercase()));
        }
        for (count, status) in [(failed, "failed"), (stopped, "stopped"), (cancelled, "cancelled"), (declined, "declined")] {
            if count != 0 { summary.push_str(&format!(" · {count} {status}")); }
        }
        summary
    };
    let action = if open {
        "Hide work details"
    } else {
        "Show work details"
    };
    let dot = if active.is_some() {
        c.accent
    } else if failed > 0 {
        c.waiting
    } else {
        c.muted
    };
    let header = row()
        .key(key.clone())
        .w_full()
        .min_h(if s.embedded { 44. } else { 34. })
        .px(9.)
        .gap(8.)
        .items_center()
        .radius(7.)
        .hover_fill(c.hover)
        .role("button")
        .label(format!("{action}. {summary}"))
        .expanded(open)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .press_on_return()
        .on_press(move |s: &mut State| {
            if !s.expanded_messages.remove(&key) {
                s.expanded_messages.insert(key.clone());
            }
        })
        .child(el().size(6., 6.).radius(3.).fill(dot))
        .child(
            label(&summary, LABEL, c.secondary)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .wrap(),
        )
        .child(glyph(
            if open {
                &icons::CHEVRON_UP
            } else {
                &icons::CHEVRON_DOWN
            },
            13.,
            c.secondary,
        ));
    let mut group = col()
        .key(entry.to_owned())
        .w(width)
        .mt(-6.)
        .gap(3.)
        .child(header);
    if open {
        group = group.child(
            col()
                .ml(11.)
                .pl(11.)
                .gap(6.)
                .py(5.)
                .border_sides([0., 0., 0., 1.], c.edge_top)
                .children(steps.iter().map(|step| step_row(s, step, c))),
        );
    }
    group
}

fn step_row(s: &State, step: &WorkerActivity, c: &Colors) -> El {
    let title = step.context.preview.as_deref().unwrap_or(step.title);
    let summary = match step.exit_code {
        Some(code) if code != 0 && step.status == "Failed" => format!("Failed · Exit code {code}"),
        _ => step.status.to_owned(),
    };
    let mut details = Vec::new();
    if step.context.preview.is_some() {
        details.push(step.title.to_owned());
    }
    if let Some(detail) = &step.context.detail {
        details.push(detail.clone());
    }
    if let Some(code) = step.exit_code {
        details.push(format!("Exit code {code}"));
    }
    if step.context.preview.as_deref().is_some_and(|preview| preview.contains('…')) {
        details.push("Some command text hidden".into());
    }
    let key = format!("worker-step/{}", step.id);
    let open = s.expanded_messages.contains(&key);
    let mut header = row()
        .w_full()
        .gap(8.)
        .min_h(if s.embedded { 44. } else { 27. })
        .items_center()
        .child(label(title, LABEL, c.text).grow(1.).shrink().min_w(0.).wrap())
        .child(label(&summary, META, if step.status == "Failed" { c.waiting } else { c.secondary })
            .shrink().min_w(0.).wrap());
    if !details.is_empty() && !step.id.is_empty() {
        header = header
            .key(key.clone())
            .radius(6.)
            .hover_fill(c.hover)
            .role("button")
            .label(format!("{title}. {summary}"))
            .expanded(open)
            .cursor(Cursor::Pointer)
            .focusable(true)
            .press_on_return()
            .on_press(move |s: &mut State| {
                if !s.expanded_messages.remove(&key) {
                    s.expanded_messages.insert(key.clone());
                }
            })
            .child(glyph(if open { &icons::CHEVRON_UP } else { &icons::CHEVRON_DOWN }, 12., c.secondary));
    }
    let mut entry = col().w_full().child(header);
    if open {
        entry = entry.child(
            label(&details.join(" · "), META, c.secondary)
                .key(format!("worker-step-detail/{}", step.id))
                .w_full()
                .py(5.)
                .wrap(),
        );
    }
    entry
}

pub(super) fn receipt(s: &State, status: &'static str, width: f32, c: &Colors) -> El {
    row()
        .key("worker-response-status")
        .w(width)
        .min_h(if s.embedded { 44. } else { 30. })
        .px(9.)
        .gap(8.)
        .items_center()
        .role("status")
        .label(status)
        .child(el().size(6., 6.).radius(3.).fill(c.accent))
        .child(label(status, LABEL, c.secondary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Page,
        tests::{find, settle, state},
        transcript::ThreadItem,
        view,
    };
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::json;

    const GROUP: &str = "worker-details/entry/command-1";

    fn fixture(embedded: bool) -> State {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.page = Page::Worker {
            project: "project".into(),
            thread: "child".into(),
        };
        s.can_operate = true;
        s.sidebar = false;
        s.catalog.project_bots[0].workers[0].run.active_run_id = Some("run".into());
        s.history_loaded = true;
        s.messages = [
            json!({"type":"user_message", "itemId":"request", "text":"Check the layout."}),
            json!({"type":"assistant_message", "itemId":"ack", "text":"I’ll check the header and transcript at both widths."}),
            json!({"type":"command_execution", "itemId":"command-1", "title":"Command",
                "workerProgress":true, "status":"running", "text":"SECRET_BEARER_TOKEN",
                "runId":"run", "sourceThreadId":"child"}),
            json!({"type":"file_search", "itemId":"search-1", "title":"File search",
                "workerProgress":true, "status":"completed", "runId":"run", "sourceThreadId":"child"}),
            json!({"type":"reasoning", "itemId":"private", "title":"Thinking",
                "workerProgress":true, "text":"SECRET_PRIVATE_REASONING"}),
        ].into_iter().filter_map(|item| serde_json::from_value::<ThreadItem>(item).unwrap().present(false)).collect();
        s
    }

    fn completed_with_one_failed_step(s: &mut State) {
        s.messages[2] = serde_json::from_value::<ThreadItem>(json!({
                "type":"command_execution", "itemId":"command-1", "title":"Run checks", "workerProgress":true,
                "status":"failed", "text":"Exit code 1", "runId":"run", "sourceThreadId":"child"
            })).unwrap().present(false).unwrap();
            s.catalog.project_bots[0].workers[0].run.status = "completed".into();
        for i in 0..15 {
            s.messages.push(serde_json::from_value::<ThreadItem>(json!({
                "type":"command_execution", "itemId":format!("later-{i}"), "title":if i % 3 == 0 { "Git command" } else { "File search" },
                "workerProgress":true, "status":"completed", "text":"Exit code 0",
                "runId":"run", "sourceThreadId":"child"
            })).unwrap().present(false).unwrap());
        }
    }

    fn detailed_history(s: &mut State) {
        s.messages.truncate(2);
        let items = [
            json!({"type":"command_execution", "itemId":"command-1", "title":"Run script",
                "status":"completed", "text":"Exit code 0",
                "workerContext":{"preview":"node --test worker-progress.test.ts"}}),
            json!({"type":"command_execution", "itemId":"search-1", "title":"File search",
                "status":"completed", "text":"Exit code 1",
                "workerContext":{"preview":"rg -n … src","outcome":"no_matches"}}),
            json!({"type":"command_execution", "itemId":"command-2", "title":"Run checks",
                "status":"failed", "text":"Exit code 2",
                "workerContext":{"preview":"cargo test --locked …"}}),
            json!({"type":"command_execution", "itemId":"command-3", "title":"Git command",
                "status":"interrupted", "workerContext":{"preview":"git status --short"}}),
            json!({"type":"error", "itemId":"provider", "title":"Provider retry",
                "status":"completed", "workerContext":{"detail":"Attempt 2 of 5","outcome":"recovered"}}),
            json!({"type":"file_change", "itemId":"edit", "title":"File edit",
                "status":"completed", "workerContext":{"preview":"worker_progress.rs","detail":"+3 / −1 lines"}}),
        ];
        s.messages.extend(items.into_iter().filter_map(|mut item| {
            item["workerProgress"] = json!(true);
            item["sourceThreadId"] = json!("child");
            item["runId"] = json!("run");
            serde_json::from_value::<ThreadItem>(item).unwrap().present(false)
        }));
        s.catalog.project_bots[0].workers[0].run.status = "completed".into();
    }

    fn focus(rt: &mut Runtime<State>, key: &str) {
        for _ in 0..64 {
            if rt
                .elements()
                .iter()
                .any(|e| e.key.as_deref() == Some(key) && e.focused && e.focus_visible)
            {
                return;
            }
            rt.key(KeyEvent {
                key: Key::Tab,
                mods: Default::default(),
            });
            rt.frame(0.);
        }
        panic!("{key} is not keyboard reachable");
    }

    #[test]
    fn worker_progress_and_header_actions_share_a_readable_keyboard_path() {
        for (width, embedded) in [(320., true), (360., true), (390., false), (1270., false), (1420., false)] {
            let mut s = fixture(embedded);
            s.sidebar = width == 1270.;
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            settle(&mut rt);
            let [sx, sy, sw, sh] = find(&rt, "stop-turn").unwrap();
            let [dx, dy, dw, dh] = find(&rt, "worker-header-delete").unwrap();
            assert!((sy - dy).abs() < 1. && (sh - dh).abs() < 1.);
            assert!(sx + sw <= dx && dx + dw < width);
            let [tx, ty, tw, _] = find(&rt, "conversation-title").unwrap();
            let [_, my, _, mh] = find(&rt, "conversation-meta").unwrap();
            let [ax, _, aw, _] = find(&rt, "worker-header-actions").unwrap();
            let [px, _, pw, _] = find(&rt, "conversation-pane").unwrap();
            assert!(ax > px && ax + aw < px + pw, "{width}: actions must be inset");
            for (key, name, help) in [
                ("stop-turn", "Stop current run", "Stop the current run and keep this worker thread"),
                ("worker-header-delete", "Delete worker thread", "Review deletion of this worker thread"),
            ] {
                let element = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
                assert_eq!((element.role, element.label.as_deref(), element.help.as_deref()), ("button", Some(name), Some(help)));
                assert!(element.focusable);
                if embedded {
                    assert!(element.rect[2] >= 44. && element.rect[3] >= 44.);
                }
            }
            if width < 425. {
                assert!(
                    tw >= 110. && sy >= my + mh && (ax - tx).abs() <= 1.,
                    "{width}: compact actions should align under the title, title x {tx}, actions x {ax}"
                );
            } else {
                let center = (ty + my + mh) / 2.;
                assert!(
                    (sy + sh / 2. - center).abs() <= 2.,
                    "{width}: action center {} differs from title and metadata center {center}",
                    sy + sh / 2.
                );
            }
            let [x, y, w, _] = find(&rt, GROUP).unwrap();
            assert!(x >= 0. && x + w <= width);
            assert!(y > find(&rt, "entry/ack").unwrap()[1]);
            assert!(find(&rt, "entry/private").is_none());
            assert!(find(&rt, "worker-response-status").is_none());
            let group = rt
                .elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(GROUP))
                .unwrap();
            assert_eq!((group.role, group.expanded), ("button", Some(false)));
            assert!(group.label.unwrap().contains("Command running"));

            focus(&mut rt, GROUP);
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            let opened = rt
                .elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(GROUP))
                .unwrap();
            assert_eq!(opened.expanded, Some(true));
            let fields = rt.elements();
            assert!(
                fields
                    .iter()
                    .any(|e| e.text.as_deref() == Some("File search"))
            );
            assert!(!fields.iter().any(|e| {
                e.text
                    .as_deref()
                    .is_some_and(|text| text.contains("SECRET"))
            }));

            completed_with_one_failed_step(&mut rt.state);
            rt.invalidate();
            settle(&mut rt);
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.text.as_deref() == Some("Failed · Exit code 1"))
            );
            assert_eq!(
                rt.elements()
                    .iter()
                    .filter(|e| e.key.as_deref() == Some(GROUP))
                    .count(),
                1
            );
            assert!(find(&rt, "stop-turn").is_none());

            let group = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(GROUP)).unwrap();
            assert!(group.label.unwrap().ends_with("17 work steps · 1 failed"));
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("worker-header-status")
                && e.label.as_deref() == Some("Finished")));
            focus(&mut rt, "worker-header-delete");
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            assert_eq!(rt.state.confirm_delete_worker.as_deref(), Some("child"));
            assert!(!rt.state.worker_action.is_pending(), "opening confirmation must not delete");
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.key.as_deref() == Some("worker-header-delete-cancel") && e.focused)
            );
            let confirm = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("worker-header-delete-confirm")).unwrap();
            assert_eq!(confirm.help.as_deref(), Some("Delete this worker thread. Active or pending work blocks deletion."));
            let [x, _, w, _] = find(&rt, "worker-header-delete-cancel").unwrap();
            assert!(x + w < width, "{width}: confirmation must stay inside the header");
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            assert!(rt.state.confirm_delete_worker.is_none());
            assert!(!rt.state.worker_action.is_pending(), "keyboard cancel must not delete");
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.key.as_deref() == Some("worker-header-delete") && e.focused)
            );
            rt.state.can_operate = false;
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, "worker-header-delete").is_none());

            rt.state.page = Page::Project("project".into());
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, GROUP).is_none());
            assert!(find(&rt, "worker-header-actions").is_none());
        }
    }

    #[test]
    fn worker_progress_acknowledges_observed_start_only() {
        let mut s = fixture(false);
        s.messages.truncate(1);
        s.catalog.project_bots[0].workers[0].run.status = "starting".into();
        let mut rt = Runtime::new(s, view, (1050., 720.), Env::new(true, 1.));
        settle(&mut rt);
        let status = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some("worker-response-status"))
            .unwrap();
        assert_eq!(
            (status.role, status.label.as_deref()),
            ("status", Some("Starting"))
        );
        rt.state.history_error = Some(crate::HistoryNotice::Reconnecting);
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "worker-response-status").is_none());
        assert!(find(&rt, "history-reconnecting").is_some());
        rt.state.history_error = None;
        rt.state.catalog.project_bots[0].workers[0].run.status = "completed".into();
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "worker-response-status").is_none());
    }

    #[test]
    fn worker_progress_waits_for_the_unread_opening() {
        let mut s = fixture(false);
        s.transcript_opening = Some(crate::TranscriptOpening {
            expires: std::time::Instant::now() + std::time::Duration::from_secs(5),
            ..crate::TranscriptOpening::new(None, true)
        });
        let mut rt = Runtime::new(s, view, (1050., 720.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "worker-history-loading").is_some());
        assert!(find(&rt, GROUP).is_none());
        assert!(find(&rt, "entry/ack").is_none());
        assert!(find(&rt, "worker-response-status").is_none());

        rt.state.unread_visit = Some(crate::UnreadVisit::Placed {
            before: "ack".into(),
            live: false,
        });
        rt.state.transcript_opening = None;
        rt.invalidate();
        settle(&mut rt);
        let [_, divider, ..] = find(&rt, "unread-divider").unwrap();
        let [_, ack, ..] = find(&rt, "entry/ack").unwrap();
        let [_, work, ..] = find(&rt, GROUP).unwrap();
        assert!(divider < ack && ack < work);
        assert!(find(&rt, "worker-response-status").is_none());
    }

    #[test]
    fn worker_activity_expands_safe_step_details_at_both_widths() {
        for (width, embedded) in [(360., true), (1420., false)] {
            let mut s = fixture(embedded);
            detailed_history(&mut s);
            s.expanded_messages.insert(GROUP.into());
            let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
            settle(&mut rt);
            let group = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(GROUP)).unwrap();
            assert!(group.label.unwrap().ends_with("6 work steps · 1 failed · 1 stopped"));
            for text in ["No matches", "Failed · Exit code 2", "Stopped", "Recovered", "worker_progress.rs"] {
                assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(text)), "{text}");
            }
            let key = "worker-step/search-1";
            let detail = "worker-step-detail/search-1";
            assert!(find(&rt, detail).is_none());
            focus(&mut rt, key);
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            settle(&mut rt);
            let [x, _, w, _] = find(&rt, detail).unwrap();
            assert!(x >= 0. && x + w <= width);
            assert!(rt.elements().iter().any(|e| e.text.as_deref()
                == Some("File search · Exit code 1 · Some command text hidden")));
            for page in [Page::Project("project".into()), Page::Main] {
                rt.state.page = page;
                rt.invalidate();
                settle(&mut rt);
                assert!(find(&rt, GROUP).is_none());
                assert!(find(&rt, key).is_none());
            }
        }
    }

    #[test]
    #[ignore]
    fn worker_progress_snapshots() {
        let Ok(dir) = std::env::var("TOT_WORKER_PROGRESS_SNAP_DIR") else {
            return;
        };
        for (name, size, embedded, open) in [
            ("worker-wide", "1420x800", false, "worker-step/provider"),
            ("worker-narrow", "360x740", true, "worker-step/search-1"),
            ("header-wide", "1270x760", false, ""),
            ("header-narrow", "390x740", false, ""),
            ("header-touch", "360x740", true, ""),
        ] {
            let mut s = fixture(embedded);
            if open.is_empty() {
                s.sidebar = name == "header-wide";
            } else {
                detailed_history(&mut s);
                s.expanded_messages.insert(GROUP.into());
                s.expanded_messages.insert(open.into());
            }
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new(
                    "Worker progress fixture",
                    (1420., 800.),
                    || unreachable!(),
                    view,
                )
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec)
                .init(move || s)
                .args(
                    [
                        "--snap", &out, "--size", size, "--theme", "dark", "--settle",
                    ]
                    .map(String::from),
                )
                .try_run()
                .unwrap();
        }
    }
}
