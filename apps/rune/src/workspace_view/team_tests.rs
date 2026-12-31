//! Project work opens over roomy conversations or replaces compact chats,
//! including beside the Work area without closing it.

use super::super::{Page, on_key, view};
use crate::tests::{find, press, settle, state};
use rune::{Env, Key, KeyEvent, Runtime};

fn escape() -> KeyEvent {
    KeyEvent { key: Key::Escape, mods: Default::default() }
}

fn focused(rt: &Runtime<super::State>) -> Option<String> {
    rt.elements().into_iter().find(|e| e.focused).and_then(|e| e.key)
}

#[test]
fn team_opens_beside_the_split_work_area_and_closes_without_closing_it() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (1400., 860.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.frame(0.);
    rt.state.open_work_area();
    rt.invalidate();
    settle(&mut rt);
    let bench = &rt.state.work_area_state.bench;
    assert!(bench.split(), "Work area sits beside the conversation: wide {} expanded {}", bench.wide.get(), bench.expanded);
    assert!(find(&rt, "work-area-page").is_some() && find(&rt, "project-team").is_none());

    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(find(&rt, "project-team").is_some(), "Team shows beside the Work area");
    assert!(find(&rt, "work-area-page").is_some() && rt.state.work_area);
    assert!(find(&rt, "team/child").is_some(), "workers are listed");
    assert_eq!(focused(&rt).as_deref(), Some("close-team"));

    rt.key(escape());
    settle(&mut rt);
    assert!(!rt.state.show_team && find(&rt, "project-team").is_none());
    assert!(rt.state.work_area, "Escape closes Team before the Work area");
    assert_eq!(rt.state.page, Page::Project("project".into()));

    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(rt.state.back(), "window Back also dismisses the roster");
    assert!(!rt.state.show_team && rt.state.work_area);
    rt.invalidate();
    settle(&mut rt);

    press(&mut rt, "open-team");
    settle(&mut rt);
    press(&mut rt, "team/child");
    settle(&mut rt);
    assert!(matches!(rt.state.page, Page::Worker { .. }), "selecting a worker opens it");
    assert!(rt.state.work_area && !rt.state.show_team);
}

#[test]
fn wide_project_work_does_not_reflow_chat_and_returns_keyboard_focus() {
    for size in [(1000., 480.), (1600., 1000.)] {
        let mut s = team_inset_fixture();
        s.editor = crate::TextEdit::new("An unsent project message");
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        let chat = find(&rt, "conversation-pane").unwrap();
        let composer = find(&rt, "composer").unwrap();
        assert!(find(&rt, "project-team").is_none());
        let trigger = rt.elements().into_iter()
            .find(|el| el.key.as_deref() == Some("open-team")).unwrap();
        assert_eq!(trigger.label.as_deref(), Some("Show project work, 2 running"));
        rt.update(|_, tx| tx.focus("open-team", true));
        rt.frame(0.);
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        settle(&mut rt);
        let [x, y, w, h] = find(&rt, "project-team").unwrap();
        let [cx, cy, cw, ch] = chat;
        assert!(x >= cx && x + w <= cx + cw && y >= cy && y + h <= cy + ch,
            "picker {x} {y} {w} {h} should stay in {chat:?} at {size:?}");
        assert_eq!(find(&rt, "conversation-pane"), Some(chat));
        assert_eq!(find(&rt, "composer"), Some(composer));
        assert_eq!(focused(&rt).as_deref(), Some("close-team"));
        assert!(find(&rt, "team/build").is_some());
        assert!(find(&rt, "team-chat").is_none(), "do not repeat the idle project");
        rt.key(escape());
        settle(&mut rt);
        assert!(find(&rt, "project-team").is_none());
        assert_eq!(focused(&rt).as_deref(), Some("open-team"));
        assert_eq!(rt.state.editor.text, "An unsent project message");

        press(&mut rt, "open-team");
        settle(&mut rt);
        rt.pointer_down(cx + 4., cy + 4.);
        rt.pointer_up(cx + 4., cy + 4.);
        settle(&mut rt);
        assert!(!rt.state.show_team, "outside press dismisses the picker");
        press(&mut rt, "open-team");
        settle(&mut rt);
        press(&mut rt, "team/build");
        settle(&mut rt);
        assert!(matches!(&rt.state.page, Page::Worker { thread, .. } if thread == "build"));
        assert!(find(&rt, "project-team").is_none());
        assert!(find(&rt, "open-project").is_some());
    }
}

#[test]
fn team_with_an_empty_roster_shows_an_empty_state_and_closes() {
    for (size, embedded) in [((900., 760.), false), ((390., 844.), false), ((390., 844.), true)] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.page = Page::Project("project".into());
        s.catalog.project_bots[0].workers.clear();
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.frame(0.);
        let button_size = if embedded { 44. } else { 28. };
        assert_eq!(find(&rt, "open-team").unwrap()[3], button_size);
        press(&mut rt, "open-team");
        settle(&mut rt);
        let close = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("close-team")).unwrap();
        assert_eq!(&close.rect[2..], &[button_size, button_size]);
        assert!(close.focused && !close.focus_visible);
        assert!(find(&rt, "project-team").is_some(), "{size:?}");
        assert!(find(&rt, "team-empty").is_some(), "{size:?}");
        press(&mut rt, "close-team");
        settle(&mut rt);
        assert!(find(&rt, "project-team").is_none() && find(&rt, "open-team").is_some(), "{size:?}");
    }
}

#[test]
fn activity_fade_clears_both_panel_edges_and_covers_the_composer_column() {
    for width in [464., 940., 1480.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.rail_hidden = true;
        s.catalog.project_bots[0].workers = serde_json::from_value(serde_json::json!([
            {"threadId":"w1","title":"Run checks","status":"running"}
        ])).unwrap();
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let [left, _, w, _] = find(&rt, "transcript-stage").unwrap();
        let [x, _, fade, _] = find(&rt, "composer-activity-backdrop").unwrap();
        let [start, _, column, _] = find(&rt, "composer").unwrap();
        assert!(x > left + 1. && x + fade < left + w - 1., "panel rim at {width}");
        assert!(x <= start && x + fade >= start + column, "column at {width}");
    }
}

#[test]
fn project_chat_shows_only_its_executing_workers_above_the_composer() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.rail_hidden = true;
    s.catalog.project_bots[0].working = false;
    s.catalog.project_bots[0].workers = serde_json::from_value(serde_json::json!([
        {"threadId":"w1","title":"Run checks","status":"running"},
        {"threadId":"w2","title":"Review output","status":"in_progress"},
        {"threadId":"queued","title":"Queued","status":"pending"},
        {"threadId":"paused","title":"Paused","status":"running","paused":true},
        {"threadId":"waiting","title":"Waiting","status":"waiting"},
        {"threadId":"finished","title":"Done","status":"completed"}
    ])).unwrap();
    let mut rt = Runtime::new(s, view, (940., 760.), Env::new(true, 1.));
    settle(&mut rt);
    let indicator = |rt: &Runtime<super::State>| rt.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("composer-activity") && !e.exiting);
    let running = indicator(&rt).expect("worker progress is visible without opening Team");
    let transcript = find(&rt, "transcript").unwrap();
    let composer = find(&rt, "composer").unwrap();
    assert_eq!(running.role, "button");
    assert_eq!(running.label.as_deref(), Some("2 workers running. Open project team"));
    let backdrop = find(&rt, "composer-activity-backdrop").unwrap();
    assert!(running.rect[1] >= backdrop[1] && running.rect[1] >= transcript[1]);
    assert!(running.rect[1] + running.rect[3] <= backdrop[1] + backdrop[3] + 0.5);
    assert!(running.rect[1] + running.rect[3] <= composer[1] + 0.5);
    assert!(find(&rt, "working-indicator").is_none(), "the project bot is not replying");
    assert!(rt.state.has_visible_working_indicator(), "existing motion clock drives the cue");

    rt.update(|s, _| s.catalog.project_bots[0].workers[1].run.status = "completed".into());
    settle(&mut rt);
    assert_eq!(indicator(&rt).and_then(|e| e.label).as_deref(), Some("1 worker running. Open project team"));

    rt.update(|s, _| {
        s.page = Page::Project("project".into());
        s.catalog.project_bots[0].workers[0].run.status = "completed".into();
    });
    settle(&mut rt);
    assert!(indicator(&rt).is_none());
    assert!(!rt.state.has_visible_working_indicator());
}

#[test]
fn worker_thread_keeps_status_in_header_without_a_composer_card() {
    use crate::{HistoryNotice, host::DecisionsSnapshot};
    use serde_json::json;

    for (size, embedded) in [((1040., 740.), false), ((390., 844.), true)] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.rail_hidden = true;
        s.catalog.environment_id = Some("env".into());
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        settle(&mut rt);

        assert!(find(&rt, "composer-activity").is_none(), "worker transcript has no composer activity card");
        let status = |rt: &Runtime<super::State>| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("worker-header-status") && !e.exiting).unwrap();
        let running = status(&rt);
        assert_eq!((running.role, running.label.as_deref()), ("status", Some("Working")));
        assert!(running.rect[1] + running.rect[3] <= find(&rt, "transcript").unwrap()[1] + 0.5);
        assert!(rt.state.has_visible_working_indicator(), "the header spinner still animates");
        let transcript = find(&rt, "transcript").unwrap();

        rt.update(|s, _| s.catalog.project_bots[0].workers[0].run.status = "completed".into());
        settle(&mut rt);
        assert_eq!(status(&rt).label.as_deref(), Some("Finished"));
        let finished = find(&rt, "transcript").unwrap();
        assert_eq!(finished[1] + finished[3], transcript[1] + transcript[3], "finishing does not reclaim footer space");

        rt.update(|s, _| {
            s.catalog.project_bots[0].workers[0].run.status = "running".into();
            s.history_error = Some(HistoryNotice::Failed("Worker history is unavailable".into()));
            s.decisions.apply_snapshot(DecisionsSnapshot {
                pending_inputs: Ok(vec![serde_json::from_value(json!({
                    "key": "worker-question", "environmentId": "env", "threadId": "child",
                    "requestId": "request", "status": "pending", "schemaHash": "verified",
                    "questions": [{"id": "choice", "question": "Which layout?"}]
                })).unwrap()]),
                coordinator: Ok(Default::default()),
            }, &s.catalog);
        });
        settle(&mut rt);
        assert_eq!(status(&rt).label.as_deref(), Some("Needs your response"));
        assert!(find(&rt, "decision-drawer").is_some(), "the pending question keeps its dock");
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Worker history is unavailable")));
        assert!(find(&rt, "composer-activity").is_none());
    }
}

#[test]
fn worker_mini_chat_keeps_status_in_its_header() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.work_area = true;
    s.work_area_state.bench.expanded = true;
    s.work_area_state.mini_chat.open = true;
    let mut rt = Runtime::new(s, view, (1040., 740.), Env::new(true, 1.));
    settle(&mut rt);
    let header = find(&rt, "mini-chat-header").unwrap();
    let status = rt.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("worker-header-status") && !e.exiting).unwrap();
    assert_eq!(status.label.as_deref(), Some("Working"));
    assert!(status.rect[1] >= header[1] && status.rect[1] + status.rect[3] <= header[1] + header[3]);
    assert!(find(&rt, "composer-activity").is_none());
}

#[test]
fn composer_activity_tracks_project_receipts_before_the_catalog_catches_up() {
    use crate::host::SendPhase;
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.catalog.project_bots[0].working = false;
    s.track_send("direct".into());
    assert!(crate::activity::composer_activity(&s).reply == Some(SendPhase::Starting));
    for phase in [SendPhase::Queued, SendPhase::Working, SendPhase::Unconfirmed] {
        s.send_started.get_mut(&s.page).unwrap().receipt_phase = Some(phase);
        assert!(crate::activity::composer_activity(&s).reply == Some(phase));
    }
    s.send_started.clear();
    assert!(crate::activity::composer_activity(&s).reply == None);
}

#[test]
fn provider_viewer_tracks_focus_and_only_expanded_chat() {
    let mut s = state("http://127.0.0.1:1", false);
    s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
        thread_id: Some("main".into()), ..Default::default()
    }));
    let viewed = |s: &crate::State| s.viewed_provider_thread(&s.target()).map(str::to_owned);
    assert_eq!(viewed(&s).as_deref(), Some("main"));
    s.window_focused = false;
    assert!(viewed(&s).is_none());
    s.window_focused = true;
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    assert_eq!(viewed(&s).as_deref(), Some("child"));
    s.work_area = true;
    s.work_area_state.bench.expanded = true;
    assert!(viewed(&s).is_none());
    s.work_area_state.mini_chat.open = true;
    assert_eq!(viewed(&s).as_deref(), Some("child"));
    s.work_area_state.mini_chat.minimized = true;
    assert!(viewed(&s).is_none());
}

#[test]
fn provider_startup_follows_the_visible_thread_and_clears_on_turn_start() {
    for embedded in [false, true] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.catalog = serde_json::from_value(serde_json::json!({
            "projectBots": [{"id":"project", "name":"Calendar", "threadId":"lead","starting":true}],
            "providerStartup": {"main":"Starting Codex MCP servers", "lead":"Resuming Claude session"}
        })).unwrap();
        s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
            thread_id: Some("main".into()), state: "sending".into(), ..Default::default()
        }));
        let mut rt = Runtime::new(s, view, (600., 740.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "composer-phrase-Starting Codex MCP servers…").is_some());
        rt.update(|s, _| s.page = Page::Project("project".into()));
        settle(&mut rt);
        assert!(find(&rt, "composer-phrase-Resuming Claude session…").is_some());
        rt.update(|s, _| {
            s.catalog.provider_startup.remove("lead");
            s.catalog.project_bots[0].starting = false;
            s.catalog.project_bots[0].working = true;
        });
        settle(&mut rt);
        assert!(crate::activity::composer_activity(&rt.state).startup.is_none());
        assert!(find(&rt, "working-indicator").is_some());
    }
}

#[test]
fn composer_activity_separates_live_work_and_preserves_layout() {
    use crate::host::{Catalog, CoordinatorSession};

    for size in [(1040., 740.), (430., 840.)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.rail_hidden = true;
        s.catalog = serde_json::from_value::<Catalog>(serde_json::json!({
            "projectBots": [{"id":"project", "name":"Calendar", "threadId":"project-thread",
                "workers":[{"threadId":"w1","title":"Check Calendar","status":"running"}]}],
            "personas": [{"id":"scout", "name":"Scout", "threadId":"scout-thread",
                "threads":[{"threadId":"scout-thread","working":true,"executing":false}]}],
            "activityWorkers": []
        })).unwrap();
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        settle(&mut rt);
        let compose = find(&rt, "composer").unwrap();
        let transcript = find(&rt, "transcript-stage").unwrap();
        assert!(find(&rt, "composer-activity").is_none());
        let workers = || serde_json::from_value(serde_json::json!([
            {"threadId":"w1","rootThreadId":"project-thread"},
            {"threadId":"w2","rootThreadId":"scout-thread"}
        ])).unwrap();
        rt.update(|s, _| {
            s.catalog.activity_workers = workers();
            s.activity.set_coordinator_session_for_test(Some(CoordinatorSession { state: "running".into(), ..Default::default() }));
        });
        settle(&mut rt);
        let indicator = |rt: &Runtime<super::State>| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("composer-activity") && !e.exiting).unwrap();
        assert_eq!(indicator(&rt).label.as_deref(), Some("2 workers running. Inspect work in flight"));
        assert_eq!(indicator(&rt).fill.a, 0., "workers read as a quiet link, not a card");
        let card = find(&rt, "composer-activity").unwrap();
        assert!(card[1] + card[3] <= compose[1]);
        assert!(card[0] + card[2] <= compose[0] + compose[2], "{size:?}: {card:?}");
        assert!(card[2] < compose[2] - 32. && card[3] == 24., "{size:?}: {card:?}");
        let workers_only = find(&rt, "project-workers-indicator").unwrap();

        press(&mut rt, "composer-activity");
        settle(&mut rt);
        let bot = find(&rt, "flight-main-bot").unwrap();
        let first_worker = find(&rt, "flight-worker/w2").unwrap();
        assert!(bot[1] + bot[3] <= first_worker[1]);
        press(&mut rt, "close-flight-inspector");
        settle(&mut rt);

        for running in [false, true, false, true] {
            rt.update(|s, _| s.activity.set_coordinator_session_for_test(running.then(|| CoordinatorSession {
                state: "running".into(), ..Default::default()
            })));
            settle(&mut rt);
            assert_eq!(indicator(&rt).label.as_deref(), Some("2 workers running. Inspect work in flight"));
            let bot = rt.elements().into_iter()
                .find(|e| !e.exiting && e.key.as_deref() == Some("composer-bot-activity"));
            assert_eq!(bot.as_ref().and_then(|e| e.label.as_deref()), running.then_some("Tot is working"));
            if let Some(bot) = bot {
                assert_eq!(bot.fill.a, 0., "the bot's status is a plain line");
                assert!(bot.rect[0] + bot.rect[2] <= card[0], "the bot's status sits left of the workers link");
            }
            assert_eq!(find(&rt, "project-workers-indicator").unwrap(), workers_only);
            assert_eq!(find(&rt, "composer").unwrap(), compose);
            assert_eq!(find(&rt, "transcript-stage").unwrap(), transcript);
        }

        rt.update(|s, _| {
            s.catalog.activity_workers = Some(Vec::new());
            s.catalog.activity_workers_current = Some(false);
        });
        settle(&mut rt);
        assert!(find(&rt, "composer-activity").is_none());
        rt.update(|s, _| {
            s.catalog_loaded = true;
        });
        rt.frame(0.);
        assert_eq!(indicator(&rt).label.as_deref(), Some("Worker status unavailable"));
        assert_eq!(indicator(&rt).role, "status");
        rt.update(|s, _| {
            s.catalog.activity_workers = workers();
            s.catalog.activity_workers_current = Some(true);
            s.page = Page::Project("project".into());
        });
        settle(&mut rt);
        assert_eq!(indicator(&rt).label.as_deref(), Some("1 worker running. Open project team"));
        rt.update(|s, _| {
            s.catalog.project_bots[0].working = true;
            s.catalog.project_bots[0].step = Some("Starting a worker…".into());
            s.catalog.project_bots[0].started_at = Some("2026-01-01T00:00:00Z".into());
        });
        rt.frame(0.);
        assert!(find(&rt, "composer-phrase-Starting a worker…").is_some());
        assert_eq!(indicator(&rt).label.as_deref(), Some("1 worker running. Open project team"));
        assert!(rt.elements().iter().any(|e| e.label.as_deref() == Some("Calendar is working")));
        press(&mut rt, "composer-activity");
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("team-chat")
            && e.label.as_deref() == Some("Calendar, Working. Open project chat")));
        let [_, y, _, h] = find(&rt, "team-chat").unwrap();
        assert!(y + h <= find(&rt, "team/w1").unwrap()[1]);
        rt.update(super::close_team);
        settle(&mut rt);

        rt.update(|s, _| s.catalog_error = Some("Disconnected".into()));
        rt.frame(0.);
        assert_eq!(indicator(&rt).label.as_deref(), Some("Worker status unavailable"));
        assert_eq!(indicator(&rt).role, "status");
        assert!(!rt.elements().iter().any(|e| !e.exiting && e.label.as_deref() == Some("Calendar is working")));
        rt.update(|s, _| {
            s.catalog_error = None;
            s.page = Page::Persona { id: "scout".into(), thread: None };
        });
        settle(&mut rt);
        assert_eq!(indicator(&rt).label.as_deref(), Some("1 worker running"));
        assert_eq!(indicator(&rt).role, "status");
        rt.update(|s, _| s.catalog.activity_workers = Some(Vec::new()));
        settle(&mut rt);
        assert!(find(&rt, "composer-activity").is_none());
    }
}

#[test]
fn team_and_in_flight_cards_show_compact_subagent_counts_only_when_nonzero() {
    use crate::host::{Channel, Worker};
    use serde_json::json;

    // 1. Decoding absent, null, 0, 1, and plural activeSubagentCount + preserving through merge_team_runs.
    let mut channel: Channel = serde_json::from_value(json!({
        "id": "project",
        "name": "Tot",
        "workers": [
            { "threadId": "w-none", "title": "Check lint", "status": "running", "driverKind": "codex", "model": "gpt-5" },
            { "threadId": "w-null", "title": "Check types", "status": "running", "driverKind": "codex", "model": "gpt-5", "activeSubagentCount": null },
            { "threadId": "w-zero", "title": "Run build", "status": "running", "driverKind": "codex", "model": "gpt-5", "activeSubagentCount": 0 },
            { "threadId": "w-one", "title": "Audit providers", "status": "running", "driverKind": "codex", "model": "gpt-5", "activeSubagentCount": 1, "timing": { "startMs": 10_000 } },
            { "threadId": "w-many", "title": "Refactor settings", "status": "running", "driverKind": "claudeAgent", "model": "claude-opus-4-6", "activeSubagentCount": 3, "timing": { "startMs": 10_000 } }
        ],
        "teams": [
            {
                "owner": "w-many",
                "title": "Refactor settings",
                "ownerRun": { "status": "running", "driverKind": "claudeAgent", "model": "claude-opus-4-6", "timing": { "startMs": 10_000 } },
                "assignments": []
            }
        ]
    }))
    .unwrap();
    let count_of = |workers: &[Worker], id: &str| {
        workers
            .iter()
            .find(|w| w.thread_id == id)
            .unwrap()
            .run
            .active_subagent_count()
    };
    assert_eq!(count_of(&channel.workers, "w-none"), 0);
    assert_eq!(count_of(&channel.workers, "w-null"), 0);
    assert_eq!(count_of(&channel.workers, "w-zero"), 0);
    assert_eq!(count_of(&channel.workers, "w-one"), 1);
    assert_eq!(count_of(&channel.workers, "w-many"), 3);
    // Merging team runs that omit activeSubagentCount must preserve the worker's decoded count.
    channel.merge_team_runs();
    assert_eq!(count_of(&channel.workers, "w-many"), 3);

    // 2. Render in both Team and In flight across narrow and wide desktop widths.
    for width in [390., 720., 1180.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.server_time_ms = 94_000;
        s.catalog.project_bots[0].workers = channel.workers.clone();
        s.page = Page::Project("project".into());
        let mut rt = Runtime::new(s, view, (width, 900.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);

        // Open Team (when not already in wide split).
        if find(&rt, "project-team").is_none() {
            press(&mut rt, "open-team");
            settle(&mut rt);
        }
        for (in_flight, prefix) in [(false, "team"), (true, "worker")] {
            rt.state.show_flight_inspector = in_flight;
            rt.invalidate();
            settle(&mut rt);

            let elements = rt.elements();
            let texts: Vec<&str> = elements.iter().filter_map(|e| e.text.as_deref()).collect();
            let row_label = |id: &str| {
                elements
                    .iter()
                    .find(|e| e.key.as_deref() == Some(&format!("{prefix}/{id}")))
                    .and_then(|e| e.label.as_deref())
                    .unwrap_or_else(|| panic!("missing {prefix}/{id} at width {width}"))
            };

            // Zero / absent / null hide the indicator and omit subagent text from labels.
            for hidden in ["w-none", "w-null", "w-zero"] {
                assert!(
                    find(&rt, &format!("subagents/{hidden}")).is_none(),
                    "{prefix}/{hidden} should hide subagent indicator at {width}"
                );
                assert!(
                    !row_label(hidden).contains("subagent"),
                    "{prefix}/{hidden} label should omit subagent text: {}",
                    row_label(hidden)
                );
            }

            // Singular & plural render cleanly and appear in accessible labels.
            assert!(find(&rt, "subagents/w-one").is_some(), "{prefix}/w-one indicator missing at {width}");
            assert!(find(&rt, "subagents/w-many").is_some(), "{prefix}/w-many indicator missing at {width}");
            assert!(texts.contains(&"1 subagent"), "missing singular text at {width}: {texts:?}");
            assert!(texts.contains(&"3 subagents"), "missing plural text at {width}: {texts:?}");
            assert!(row_label("w-one").contains("1 subagent"), "{}", row_label("w-one"));
            assert!(row_label("w-many").contains("3 subagents"), "{}", row_label("w-many"));

            // Timer stays inside the card right edge even with subagent metadata shown.
            for id in ["w-one", "w-many"] {
                let card = find(&rt, &format!("{prefix}/{id}")).unwrap();
                // The same worker may also appear in the team behind this panel.
                let key = format!("elapsed/{id}");
                let time = rt.elements().iter().find(|e| !e.exiting && e.key.as_deref() == Some(&key)
                    && e.rect[1] >= card[1] && e.rect[1] + e.rect[3] <= card[1] + card[3])
                    .expect("timer inside the visible card").rect;
                assert!(
                    time[0] + time[2] <= card[0] + card[2] - 6.,
                    "{prefix}/{id} at {width}: timer {time:?} overflows card {card:?}"
                );
            }
        }
    }
}

#[test]
fn composer_activity_opens_workers_from_the_spinner() {
    for (page, size) in [(Page::Project("project".into()), (940., 760.)), (Page::Main, (430., 760.))] {
        let project = matches!(page, Page::Project(_));
        let destination = if project { "project-team" } else { "flight-inspector" };
        let mut s = state("http://127.0.0.1:1", false);
        s.page = page;
        s.rail_hidden = true;
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        for point in ["padding", "spinner", "text", "chevron"] {
            let [x, y, w, h] = find(&rt, "composer-activity").unwrap();
            let [text_x, _, text_w, _] = find(&rt, "project-workers-indicator").unwrap();
            let hit_x = match point {
                "padding" => x + 4.,
                "spinner" => x + 16.,
                "text" => text_x + text_w / 2.,
                _ => x + w - 14.,
            };
            rt.pointer_down(hit_x, y + h / 2.);
            rt.pointer_up(hit_x, y + h / 2.);
            settle(&mut rt);
            assert!(find(&rt, destination).is_some(), "{point} should open {destination}");
            rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
            settle(&mut rt);
            assert!(find(&rt, destination).is_none());
        }
        let tab = KeyEvent { key: Key::Tab, mods: Default::default() };
        for _ in 0..24 {
            if focused(&rt).as_deref() == Some("composer-activity") { break; }
            rt.key(tab.clone());
            rt.frame(0.);
        }
        assert_eq!(focused(&rt).as_deref(), Some("composer-activity"));
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        settle(&mut rt);
        assert!(find(&rt, destination).is_some(), "Enter should open {destination}");
        rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
        rt.update(|s, _| {
            s.catalog.activity_workers = Some(Vec::new());
            s.catalog.project_bots[0].working = project;
            s.activity.set_coordinator_session_for_test((!project).then(|| crate::host::CoordinatorSession {
                state: "running".into(), ..Default::default()
            }));
        });
        settle(&mut rt);
        let status = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("composer-bot-activity")).unwrap();
        assert_eq!(status.role, "status");
        assert!(status.label.as_deref().unwrap().ends_with("is working"));
        press(&mut rt, "composer-bot-activity");
        assert!(find(&rt, destination).is_none());
        assert_ne!(focused(&rt).as_deref(), Some("composer-activity"));
    }
}

#[test]
#[ignore]
fn composer_activity_fixture_snapshots() {
    let Ok(dir) = std::env::var("TOT_ACTIVITY_SNAP_DIR") else { return };
    for (name, size, dims, main, working, count, theme) in [
        ("project-working", "1040x740", (1040., 740.), false, true, 0, "dark"),
        ("tot-workers", "430x740", (430., 740.), true, false, 3, "dark"),
        ("project-combined", "430x740", (430., 740.), false, true, 3, "light"),
        ("tot-combined", "1040x740", (1040., 740.), true, true, 3, "dark"),
    ] {
        let mut s = state("http://127.0.0.1:1", false);
        s.rail_hidden = true;
        s.page = if main { Page::Main } else { Page::Project("project".into()) };
        s.catalog.project_bots[0].working = working && !main;
        s.catalog.activity_workers = Some((0..count).map(|n| crate::host::ActivityWorker {
            thread_id: format!("worker-{n}"), root_thread_id: "bot-thread".into(), title: "Check output".into(),
        }).collect());
        if working && main {
            s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
                state: "running".into(), ..Default::default()
            }));
        }
        s.messages = [
            ("user", "Please check the changes and let me know what remains."),
            ("assistant", "I’ll check the latest revision and bring back anything that needs your attention."),
        ].into_iter().map(|(role, text)| serde_json::from_value(serde_json::json!({"role":role,"text":text})).unwrap()).collect();
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Composer activity fixture", dims, || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
            .try_run().unwrap();
    }
}

fn unfinished_fixture() -> super::State {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(serde_json::json!({
        "environmentId": "env",
        "projectBots": [{"id":"project","projectId":"repo","name":"Tot","threadId":"bot-thread",
            "workers":[{"threadId":"paused", "title":"Check the settings migration", "status":"interrupted", "paused":true}]}],
        "unfinishedWork": [
            {"id":"held","title":"iPhone install","status":"On hold","reason":"Waiting for you to resume it.",
             "category":"held","controls":{"revision":"held-v1",
                "dismiss":{"kind":"unavailable","reason":"Use the original hold controls."},
                "retry":{"kind":"unavailable","reason":"Use the original hold controls."}}},
            {"id":"blocked","title":"Integrate the fix","status":"Blocked","reason":"The integration branch has conflicts.",
             "projectId":"repo","target":{"kind":"worker","threadId":"child"},"category":"blocked",
             "controls":{"revision":"blocked-v1","dismiss":{"kind":"available"},
                "retry":{"kind":"project-chat","botId":"project","threadId":"bot-thread"}}},
            {"id":"workspace","title":"Find speaker software","status":"Research needs attention",
             "reason":"The speaker model has not been confirmed.","category":"blocked",
             "controls":{"revision":"workspace-v1","dismiss":{"kind":"available"},
                "retry":{"kind":"unavailable","reason":"No project is recorded. Review the request in Tot chat."}}},
            {"id":"review","title":"Keyboard navigation fix","status":"In review","reason":"Waiting for the maintainer to review the pull request.",
             "projectId":"repo","target":{"kind":"pull-request","url":"https://github.com/example/project/pull/17"},
             "category":"review","controls":{"revision":"review-v1",
                "dismiss":{"kind":"unavailable","reason":"Continue the review from its pull request or worker."},
                "retry":{"kind":"unavailable","reason":"Continue the review from its pull request or worker."}}}
        ]
    })).unwrap();
    s.show_flight_inspector = true;
    s.can_operate = true;
    s
}

#[test]
fn in_flight_regular_catalog_keeps_the_settled_scope_without_duplicate_attention() {
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener, time::Duration};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (arrived, request) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut first = String::new();
        BufReader::new(&mut socket).read_line(&mut first).unwrap();
        arrived.send(first).unwrap();
        let body = r#"{"projectBots":[]}"#;
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    });
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.show_flight_inspector = true;
    s.refresh_catalog();
    assert_eq!(request.recv_timeout(Duration::from_secs(3)).unwrap(),
        "GET /api/act-as?settledProject=project HTTP/1.1\r\n");
    server.join().unwrap();
}

#[test]
fn in_flight_does_not_report_empty_while_attention_is_unresolved() {
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener, time::{Duration, Instant}};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (response_sent, served) = std::sync::mpsc::channel();
    let (catalog_started, started) = std::sync::mpsc::channel();
    let (release, pending) = std::sync::mpsc::channel::<()>();
    let server = std::thread::spawn(move || {
        let (mut catalog, _) = listener.accept().unwrap();
        let mut request = String::new();
        BufReader::new(&mut catalog).read_line(&mut request).unwrap();
        assert!(request.starts_with("GET /api/act-as "), "{request}");
        catalog_started.send(()).unwrap();
        let (mut socket, _) = listener.accept().unwrap();
        request.clear();
        BufReader::new(&mut socket).read_line(&mut request).unwrap();
        assert!(request.starts_with("GET /api/in-flight "), "{request}");
        let body = r#"{"environmentId":"env","projectIds":[],"items":[{"id":"proof","title":"Waiting on a fixture","status":"Blocked","reason":"A saved blocker."}]}"#;
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        response_sent.send(Instant::now()).unwrap();
        let _ = pending.recv();
        let body = r#"{"environmentId":"env","projectBots":[]}"#;
        let _ = write!(catalog, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    });
    let mut s = state(&endpoint, false);
    s.catalog = serde_json::from_value(serde_json::json!({
        "environmentId":"env", "projectBots":[]
    })).unwrap();
    s.catalog_loaded = true;
    s.refresh_catalog();
    started.recv_timeout(Duration::from_secs(3)).unwrap();
    let mut rt = Runtime::new(s, view, (1050., 740.), Env::new(true, 1.));
    settle(&mut rt);
    let navigation = Instant::now();
    rt.update(|s, _| {
        s.show_flight_inspector = true;
        crate::in_flight::refresh_on_open(s);
    });
    rt.frame(0.);
    assert!(rt.state.refresh.is_pending());
    assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("No work in flight")));
    let responded = served.recv_timeout(Duration::from_secs(3)).unwrap();
    loop {
        rt.update(|s, _| { crate::in_flight::poll(s, 0.1); });
        rt.frame(0.);
        if find(&rt, "unfinished/proof").is_some() { break; }
        assert!(navigation.elapsed() < Duration::from_secs(3), "ready data did not render: {:?}", rt.state.attention.read_error);
        std::thread::sleep(Duration::from_millis(5));
    }
    eprintln!("Fixture navigation to host response {:?}; response to rendered item {:?}",
        responded.duration_since(navigation), responded.elapsed());
    assert!(rt.state.refresh.is_pending(), "attention rendered before the regular catalog answered");
    rt.update(|s, _| {
        s.show_flight_inspector = false;
        assert!(s.refreshed(Ok(serde_json::from_value(serde_json::json!({
            "environmentId":"env", "projectBots":[]
        })).unwrap())) || s.catalog_loaded);
        s.show_flight_inspector = true;
        crate::in_flight::refresh_on_open(s);
        crate::in_flight::poll(s, 0.2);
    });
    settle(&mut rt);
    assert!(find(&rt, "unfinished/proof").is_some(), "same-scope data renders immediately on reentry");
    rt.update(|s, _| {
        s.catalog.environment_id = Some("another-env".into());
        crate::in_flight::poll(s, 0.3);
    });
    settle(&mut rt);
    assert!(rt.elements().iter().all(|e| e.exiting || e.key.as_deref() != Some("unfinished/proof")));
    assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("No work in flight")));
    drop(release);
    server.join().unwrap();
}

#[test]
fn in_flight_shows_saved_unfinished_work_without_a_running_worker() {
    for width in [390., 1050.] {
        let mut rt = Runtime::new(unfinished_fixture(), view, (width, 740.), Env::new(true, 1.));
        settle(&mut rt);
        let items = rt.elements();
        let blocked = items.iter().find(|item| item.key.as_deref() == Some("unfinished/blocked"));
        assert_eq!(blocked.and_then(|item| item.label.as_deref()),
            Some("Integrate the fix. Tot · Blocked. The integration branch has conflicts."));
        assert!(find(&rt, "unfinished/held").is_some(), "a hold without a worker is still visible");
        assert!(find(&rt, "unfinished/review").is_some(), "the recorded review has a PR to open");
        assert!(find(&rt, "worker/paused").is_some(), "paused worker remains separate from task status");
        assert!(find(&rt, "attention/Blocked/repo").is_some());
        assert!(find(&rt, "attention/Blocked/workspace").is_some());
        assert!(find(&rt, "attention-retry/held").is_none());
        assert!(find(&rt, "attention-retry/workspace").is_none());
        assert!(find(&rt, "attention-dismiss/held").is_none());
        assert!(find(&rt, "attention-dismiss/review").is_none());
        assert!(items.iter().any(|item| item.role == "button" &&
            item.label.as_deref() == Some("Draft retry in project chat for Integrate the fix")));
        let [x, y, w, h] = find(&rt, "unfinished/blocked").unwrap();
        let [retry_x, retry_y, _, _] = find(&rt, "attention-retry/blocked").unwrap();
        if width == 390. {
            assert!(retry_y >= y + h, "actions stack below the copy in a narrow window");
        } else {
            assert!(retry_x >= x + w && retry_y < y + h, "actions sit alongside the copy in a wide window");
        }
        press(&mut rt, "attention-dismiss/blocked");
        settle(&mut rt);
        assert!(find(&rt, "attention-confirm/blocked").is_some());
        assert_eq!(focused(&rt).as_deref(), Some("attention-cancel/blocked"));
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        settle(&mut rt);
        assert!(find(&rt, "attention-confirm/blocked").is_none());
        assert_eq!(focused(&rt).as_deref(), Some("attention-dismiss/blocked"));
        press(&mut rt, "unfinished/blocked");
        assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "child".into() });
    }
}

#[test]
fn in_flight_dismiss_confirmation_follows_the_input_method() {
    for width in [390., 1050.] {
        let mut rt = Runtime::new(unfinished_fixture(), view, (width, 740.), Env::new(true, 1.));
        settle(&mut rt);
        let dismiss = "attention-dismiss/blocked";
        let cancel = "attention-cancel/blocked";
        let confirm = "attention-confirm/blocked";
        let focus_is = |rt: &Runtime<super::State>, key: &str, visible: bool| {
            let element = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
            assert_eq!((element.focused, element.focus_visible), (true, visible), "{width}px: {key}");
        };
        let [x, y, w, h] = find(&rt, dismiss).unwrap();
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.frame(0.);
        assert!(find(&rt, confirm).is_none(), "pressing down must not confirm or replace the button");
        rt.pointer_up(x + w / 2., y + h / 2.);
        settle(&mut rt);
        focus_is(&rt, cancel, false);
        assert!(rt.state.attention.acting.is_none());
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some(confirm) && e.role == "button" &&
            e.label.as_deref() == Some("Confirm dismissal of Integrate the fix")));

        press(&mut rt, cancel);
        settle(&mut rt);
        focus_is(&rt, dismiss, false);
        assert!(find(&rt, confirm).is_none());
        let enter = KeyEvent { key: Key::Enter, mods: Default::default() };
        rt.key(enter.clone());
        settle(&mut rt);
        focus_is(&rt, cancel, true);
        rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
        rt.frame(0.);
        focus_is(&rt, confirm, true);
        rt.key(KeyEvent { key: Key::Tab, mods: rune::Mods { shift: true, ..Default::default() } });
        rt.frame(0.);
        focus_is(&rt, cancel, true);
        rt.key(enter);
        settle(&mut rt);
        focus_is(&rt, dismiss, true);
        assert!(find(&rt, "unfinished/blocked").is_some() && rt.state.attention.acting.is_none());
    }
}

fn attention_post_fixture(expected_action: &'static str, receipt: &'static str) -> (String, std::thread::JoinHandle<()>) {
    use std::{io::{BufRead, BufReader, Read, Write}, net::TcpListener};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&mut socket);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(line.starts_with("POST /api/in-flight "), "{line}");
        let mut length = 0;
        loop {
            line.clear();
            reader.read_line(&mut line).unwrap();
            if line.trim().is_empty() { break; }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap();
            }
        }
        let mut input = vec![0; length];
        reader.read_exact(&mut input).unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&input).unwrap(), serde_json::json!({
            "action":expected_action,"id":"blocked","revision":"blocked-v1","environmentId":"env",
        }));
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{receipt}", receipt.len()).unwrap();
    });
    (endpoint, server)
}

#[test]
fn in_flight_confirm_dismiss_targets_only_the_selected_attention() {
    use std::time::{Duration, Instant};
    let (endpoint, server) = attention_post_fixture("dismiss", r#"{"kind":"dismissed","id":"blocked"}"#);
    let mut s = unfinished_fixture();
    s.host = state(&endpoint, false).host;
    let mut rt = Runtime::new(s, view, (390., 740.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "attention-dismiss/blocked");
    assert!(rt.state.attention.acting.is_none());
    let key = |key| KeyEvent { key, mods: Default::default() };
    rt.key(key(Key::Tab));
    rt.frame(0.);
    assert_eq!(focused(&rt).as_deref(), Some("attention-confirm/blocked"));
    rt.key(key(Key::Enter));
    rt.frame(0.);
    assert_eq!(rt.state.attention.acting, Some(("blocked".into(), "env".into())));
    let started = Instant::now();
    while rt.state.attention.acting.is_some() {
        rt.update(|s, _| { crate::in_flight::poll(s, -1.); });
        assert!(started.elapsed() < Duration::from_secs(3), "dismiss receipt did not arrive");
        std::thread::sleep(Duration::from_millis(5));
    }
    server.join().unwrap();
    settle(&mut rt);
    assert!(rt.state.show_flight_inspector && rt.state.attention.action_error.is_none());
    assert!(find(&rt, "unfinished/held").is_some());
    assert!(find(&rt, "worker/paused").is_some());
}

#[test]
fn in_flight_retry_opens_the_exact_project_draft_without_sending() {
    use std::time::{Duration, Instant};
    let (endpoint, server) = attention_post_fixture("prepare-retry",
        r#"{"kind":"project-chat","botId":"project","threadId":"bot-thread","draft":"Review the saved blocker before retrying."}"#);
    let mut s = unfinished_fixture();
    s.host = state(&endpoint, false).host;
    let project = Page::Project("project".into());
    s.editor = rune::TextEdit::new("Main draft");
    s.drafts.insert(project.clone(), rune::TextEdit::new("Existing project draft"));
    let mut rt = Runtime::new(s, view, (1050., 740.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "attention-retry/blocked");
    let started = Instant::now();
    while rt.state.page != project {
        rt.update(|s, _| { crate::in_flight::poll(s, -1.); });
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", rt.state.attention.action_error);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(rt.state.editor.text, "Existing project draft\n\nReview the saved blocker before retrying.");
    assert_eq!(rt.state.draft_text(&Page::Main), "Main draft");
    assert!(rt.state.outbox.entries(&project).is_empty());
    server.join().unwrap();
}

#[test]
#[ignore]
fn unfinished_work_fixture_snapshots() {
    let Ok(dir) = std::env::var("TOT_FLIGHT_SNAP_DIR") else { return };
    let down = r#"[{"t":0.1,"type":"down","key":"attention-dismiss/blocked"}]"#;
    let tap = r#"[{"t":0.1,"type":"tap","key":"attention-dismiss/blocked"},{"t":0.3,"type":"move","x":325,"y":70}]"#;
    let enter = r#"[{"t":0.1,"focus_key":"attention-dismiss/blocked"},{"t":0.2,"type":"key","name":"Enter"}]"#;
    for (name, size, dims, theme, input) in [
        ("flight-narrow", "390x740", (390., 740.), "light", None),
        ("flight-wide", "1050x740", (1050., 740.), "dark", None),
        ("flight-pointer-pressed", "1050x740", (1050., 740.), "dark", Some((down, "0.25"))),
        ("flight-pointer-confirm", "1050x740", (1050., 740.), "dark", Some((tap, "0.65"))),
        ("flight-keyboard-confirm", "390x740", (390., 740.), "light", Some((enter, "0.65"))),
    ] {
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("In flight fixture", dims, || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        let script = format!("{dir}/{name}.json");
        let mut args = vec!["--snap", &out, "--size", size, "--theme", theme, "--settle"];
        if let Some((events, at)) = input {
            std::fs::write(&script, events).unwrap();
            args.extend(["--script", &script, "--at", at]);
        }
        rune::App::new(spec).init(unfinished_fixture)
            .args(args.into_iter().map(String::from).collect::<Vec<_>>())
            .try_run().unwrap();
    }
}

fn team_inset_fixture() -> super::State {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.can_operate = true;
    s.catalog = serde_json::from_value(serde_json::json!({
        "serverTimeMs": 740000,
        "environmentId": "local",
        "projectBots": [{
            "id":"project", "projectId":"repo", "name":"Tot", "threadId":"bot-thread",
            "workers":[
                {"threadId":"build", "title":"Check desktop update channels", "status":"running", "activeRunId":"run-a", "timing":{"startMs":26000}, "driverKind":"codex", "model":"GPT-6.2 Sol"},
                {"threadId":"review", "title":"Review the merged pull request display", "status":"running", "activeRunId":"run-b", "timing":{"startMs":615000}, "driverKind":"codex", "model":"GPT-6.2 Sol"},
                {"threadId":"paused", "title":"Redesign Rune settings", "status":"interrupted", "paused":true, "runId":"paused-run"},
                {"threadId":"starting", "title":"Make message sending feel immediate", "status":"starting", "activeRunId":"run-c", "driverKind":"codex", "model":"GPT-6.1 Sol"},
                {"threadId":"queued", "title":"Verify the dictation controls", "status":"queued"},
                {"threadId":"done", "title":"Show held work in In flight", "status":"completed"}
            ]
        }],
        "activityWorkersCurrent":true,
        "activityWorkers":[
            {"threadId":"build","rootThreadId":"bot-thread"},
            {"threadId":"review","rootThreadId":"bot-thread"},
            {"threadId":"unrelated","rootThreadId":"another-bot"}
        ]
    })).unwrap();
    s.messages = serde_json::from_value(serde_json::json!([
        {"role":"user", "text":"How’s the desktop work coming along?"},
        {"role":"assistant", "text":"The next update is taking shape. I’m checking the desktop update channels and the pull request display in parallel."}
    ])).unwrap();
    s
}

#[test]
fn team_starting_worker_keeps_identity_without_a_visual_status() {
    for (size, split) in [((1271., 768.), true), ((390., 740.), false)] {
        let mut s = team_inset_fixture();
        s.show_team = true;
        s.work_area = split;
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        settle(&mut rt);
        let card = find(&rt, "team/starting").unwrap();
        let elements = rt.elements();
        let within_card = |text| elements.iter().any(|e| !e.exiting
            && e.rect[1] >= card[1] && e.rect[1] + e.rect[3] <= card[1] + card[3]
            && e.text.as_deref() == Some(text));
        assert!(within_card("Make message sending feel immediate"));
        assert!(within_card("6.1 Sol"));
        assert!(!within_card("Starting"));
        assert!(find(&rt, "team-pause/starting").is_some());
    }
}

#[test]
fn team_pause_and_activity_align_with_single_and_wrapped_titles() {
    for (width, scale) in [(390., 1.), (390., 2.), (900., 1.)] {
        let mut s = team_inset_fixture();
        s.show_team = true;
        let mut rt = Runtime::new(s, view, (width, 740.), Env::new(true, scale));
        settle(&mut rt);
        for id in ["build", "review"] {
            let title = find(&rt, &format!("team-title/{id}")).unwrap();
            let spinner = find(&rt, &format!("team-working/{id}")).unwrap();
            let button = find(&rt, &format!("team-pause/{id}")).unwrap();
            let center = |rect: [f32; 4]| rect[1] + rect[3] / 2.;
            assert_eq!(center(spinner), center(button));
            assert!((center(title) - center(button)).abs() <= 0.5);
            assert!(spinner[0] + spinner[2] <= button[0]);
            assert!(button[2] >= 24. && button[3] >= 24.);
        }
    }
}

#[test]
fn team_inset_counts_only_confirmed_running_roster_workers() {
    let mut rt = Runtime::new(team_inset_fixture(), view, (390., 740.), Env::new(true, 1.));
    settle(&mut rt);
    let team_control = |rt: &Runtime<super::State>| rt.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("open-team") && !e.exiting).unwrap();
    assert_eq!(team_control(&rt).label.as_deref(), Some("Show project work, 2 running"));
    press(&mut rt, "open-team");
    settle(&mut rt);
    let elements = rt.elements();
    let text = |value| elements.iter().any(|e| !e.exiting && e.text.as_deref() == Some(value));
    assert!(!text("2 running"), "the roster heading should not repeat the running count");
    assert!(text("Working") && text("Paused") && text("Queued"));
    assert!(find(&rt, "team-working/build").is_some());
    assert!(find(&rt, "elapsed/build").is_some());
    assert!(elements.iter().any(|e| e.key.as_deref() == Some("team/build")
        && e.label.as_deref().is_some_and(|label| label.contains("Working · Codex · 6.2 Sol"))));
    assert!(find(&rt, "team-pause/build").is_some());
    assert!(find(&rt, "team-resume/paused").is_some());
    assert!(find(&rt, "team-settle/paused").is_some());
    assert!(find(&rt, "team-delete/build").is_none());
    assert!(find(&rt, "team-delete/done").is_some());
    press(&mut rt, "team-delete/done");
    settle(&mut rt);
    assert!(find(&rt, "team-delete-confirm/done").is_some());
    press(&mut rt, "team-delete-cancel/done");
    settle(&mut rt);
    assert!(find(&rt, "team-delete-confirm/done").is_none());
    let position = |key| find(&rt, key).unwrap()[1];
    assert!(position("team/review") < position("team/paused"));
    assert!(position("team/queued") < position("team/done"));

    rt.update(|s, _| s.catalog.activity_workers_current = Some(false));
    settle(&mut rt);
    assert!(find(&rt, "team-running-count").is_none());
    let elements = rt.elements();
    assert!(elements.iter().any(|e| e.text.as_deref() == Some("Worker status unavailable")));
    assert!(!elements.iter().any(|e| e.key.as_deref() == Some("team-working/build")));
    assert!(find(&rt, "team/build").is_some(), "cached worker remains reachable");
    press(&mut rt, "close-team");
    settle(&mut rt);
    assert_eq!(team_control(&rt).label.as_deref(), Some("Show project work"));

    rt.update(|s, _| {
        s.catalog.activity_workers_current = Some(true);
        s.catalog.activity_workers.as_mut().unwrap().retain(|w| w.thread_id == "unrelated");
    });
    settle(&mut rt);
    assert!(find(&rt, "team-trigger-count").is_none(), "the live feed does not confirm a roster run");
    rt.update(|s, _| {
        s.can_operate = false;
        s.catalog.activity_workers = None;
        s.catalog.activity_workers_current = None;
    });
    settle(&mut rt);
    assert_eq!(team_control(&rt).label.as_deref(), Some("Show project work, 2 running"));
    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(find(&rt, "team/build").is_some());
    assert!(find(&rt, "team-stop/build").is_none() && find(&rt, "team-delete/done").is_none());
}

#[test]
fn team_running_cards_keep_neutral_surfaces_and_distinct_interaction_states() {
    for (size, dark) in [((390., 740.), false), ((1400., 860.), true)] {
        let mut s = team_inset_fixture();
        s.show_team = true;
        let colors = s.surfaces.colors(dark);
        let mut rt = Runtime::new(s, view, size, Env::new(dark, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        let card = |rt: &Runtime<super::State>| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("team/build") && !e.exiting).unwrap();
        let idle = card(&rt);
        assert_eq!((idle.fill, idle.border_color), (colors.panel, Some(colors.edge_soft)));
        assert!(!idle.focus_visible);
        let [x, y, _, _] = idle.rect;
        rt.pointer_move(x + 4., y + 12.);
        settle(&mut rt);
        assert!(card(&rt).hover > 0.99);
        rt.pointer_move(0., 0.);
        for _ in 0..64 {
            if card(&rt).focused { break; }
            rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
            rt.frame(0.);
        }
        assert!(card(&rt).focus_visible);
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        rt.frame(0.);
        assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "build".into() });
        settle(&mut rt);
        press(&mut rt, "open-team");
        settle(&mut rt);
        assert_eq!(card(&rt).fill, colors.active);
        assert_ne!(card(&rt).fill, idle.fill);
    }
}

#[test]
fn team_keeps_recent_project_threads_visible_after_they_finish() {
    let mut s = team_inset_fixture();
    let project = &mut s.catalog.project_bots[0];
    project.workers.clear();
    project.settled_workers = Some(serde_json::from_value(serde_json::json!([
        {"threadId":"fix","title":"Repair the import","status":"completed","settled":false,"model":"Codex"},
        {"threadId":"build","title":"Build the project","status":"failed","settled":false,"model":"Codex"},
        {"threadId":"archive","title":"Earlier work","status":"completed","settled":true}
    ])).unwrap());
    let mut rt = Runtime::new(s, view, (940., 880.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(find(&rt, "team-empty").is_none());
    for (id, status) in [("fix","Finished"), ("build","Failed")] {
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some(&format!("team-settled/{id}"))
            && e.label.as_deref().is_some_and(|label| label.ends_with(status))));
    }
    assert!(find(&rt, "team-settled/archive").is_none());
    press(&mut rt, "team-settled-toggle");
    settle(&mut rt);
    assert!(find(&rt, "team-settled/archive").is_some());
    press(&mut rt, "team-settled/fix");
    settle(&mut rt);
    assert!(matches!(&rt.state.page, Page::Worker { thread, .. } if thread == "fix"));
}

#[test]
fn team_settled_rows_collapse_without_affecting_the_project_or_active_workers() {
    for size in [(390., 740.), (1400., 860.)] {
        let mut s = team_inset_fixture();
        s.catalog.project_bots[0].settled_workers = Some(vec![crate::host::SettledWorker {
            thread_id: "saved".into(), title: "Verify earlier layout".into(),
            ..Default::default()
        }].into());
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        settle(&mut rt);
        press(&mut rt, "open-team");
        settle(&mut rt);
        let expanded = |rt: &Runtime<super::State>| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("team-settled-toggle")).unwrap().expanded;
        assert_eq!(expanded(&rt), Some(false));
        assert!(find(&rt, "team-settled/saved").is_none());
        for _ in 0..64 {
            if focused(&rt).as_deref() == Some("team-settled-toggle") { break; }
            rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
            rt.frame(0.);
        }
        assert_eq!(focused(&rt).as_deref(), Some("team-settled-toggle"));
        for show in [true, false] {
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            settle(&mut rt);
            assert_eq!(expanded(&rt), Some(show));
            assert_eq!(find(&rt, "team-settled/saved").is_some(), show);
            assert!(find(&rt, "team-working/build").is_some());
            assert_eq!(focused(&rt).as_deref(), Some("team-settled-toggle"));
        }
    }
}

#[test]
fn snoozed_workers_are_separate_from_active_and_settled_at_both_widths() {
    for (size, dims) in [("390x740", (390., 740.)), ("1050x740", (1050., 740.))] {
        for flight in [false, true] {
            let mut s = team_inset_fixture();
            s.catalog.project_bots[0].workers = serde_json::from_value(serde_json::json!([
                {"threadId":"build","title":"Check desktop update channels","status":"running","activeRunId":"run-a","driverKind":"codex","model":"GPT-6.2 Sol"},
                {"threadId":"pause","title":"Manually paused work","status":"interrupted","paused":true,"driverKind":"codex","model":"GPT-6.2 Sol"},
                {"threadId":"neon","title":"Tune cold thread opening","status":"failed","driverKind":"antigravity","model":"gemini-4-neon","snooze":{"kind":"usage-limit","autoResume":false,"until":"2026-12-06T13:00:00Z"}},
                {"threadId":"reset","title":"Check update downloads","status":"failed","driverKind":"codex","model":"GPT-6.2 Sol","snooze":{"kind":"usage-limit","autoResume":true,"until":"2026-12-06T12:30:00Z","resetAt":"2026-12-06T12:30:00Z"}},
                {"threadId":"checkout","title":"Continue desktop fix","status":"completed","snooze":{"kind":"checkout","autoResume":true}}
            ])).unwrap();
            s.catalog.project_bots[0].settled_workers = Some(vec![crate::host::SettledWorker {
                branch: None, worktree: None,
                timing: None, finished_at_ms: None,
                thread_id: "stopped-neon".into(), title: "Make Tot interactions faster".into(),
                model: Some("gemini-4-neon".into()), driver_kind: Some("antigravity".into()),
                status: Some("interrupted".into()), settled: Some(true), reasoning_label: None,
            }].into());
            s.expanded_settled.insert("project".into());
            s.show_team = !flight;
            s.show_flight_inspector = flight;
            if flight {
                s.page = Page::Main;
                s.catalog.unfinished_work = Some(vec![]);
            }
            let mut rt = Runtime::new(s, view, dims, Env::new(true, 1.));
            settle(&mut rt);
            if !flight {
                let toggle = |rt: &Runtime<super::State>| rt.elements().into_iter()
                    .find(|e| e.key.as_deref() == Some("team-snoozed-toggle")).unwrap();
                let collapsed = toggle(&rt);
                assert_eq!(collapsed.label.as_deref(), Some("Snoozed, 3"));
                assert_eq!(collapsed.expanded, Some(false));
                assert!(find(&rt, "team/neon").is_none());
                let active = find(&rt, "team/build").unwrap();
                for show in [true, false, true] {
                    press(&mut rt, "team-snoozed-toggle");
                    settle(&mut rt);
                    assert_eq!(toggle(&rt).expanded, Some(show));
                    assert_eq!(toggle(&rt).rect, collapsed.rect);
                    assert_eq!(find(&rt, "team/build"), Some(active));
                    assert_eq!(find(&rt, "team/neon").is_some(), show);
                }
            }
            let y = |key| find(&rt, key).unwrap()[1];
            if flight {
                assert!(y("worker/pause") < y("flight-snoozed"));
                assert!(find(&rt, "worker/neon").is_some());
                assert!(find(&rt, "team-settled/stopped-neon").is_none());
            } else {
                assert!(y("team/build") < y("team/neon"));
                assert!(y("team/neon") < y("team-settled-toggle"));
                assert!(rt.elements().iter().any(|e| e.label.as_deref()
                    == Some("Open Make Tot interactions faster · gemini-4-neon · Interrupted")));
            }
            let unknown = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("snooze-detail/neon")).unwrap();
            assert!(unknown.text.as_deref().unwrap().contains("reset unknown"));
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("snooze-detail/checkout")
                && e.text.as_deref().is_some_and(|text| text.contains("Waiting for checkout"))));
            assert!(unknown.rect[0] >= 0. && unknown.rect[0] + unknown.rect[2] <= dims.0);
            if let Ok(dir) = std::env::var("TOT_SNOOZE_SNAP_DIR") {
                let surface = if flight { "flight" } else { "team" };
                let out = format!("{dir}/{surface}-{size}.png");
                let fixture = rt.state;
                let spec = rune::AppSpec {
                    fonts: crate::APP_FONTS, families: crate::APP_FAMILIES,
                    ..rune::AppSpec::new("Snoozed workers fixture", dims, || unreachable!(), view)
                };
                rune::App::new(spec).init(move || fixture)
                    .args(["--snap", &out, "--size", size, "--theme", "dark", "--settle"].map(String::from))
                    .try_run().unwrap();
            } else if !flight {
                press(&mut rt, "team/neon");
                assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "neon".into() });
            }
        }
    }
}

#[test]
fn composer_flight_popover_fits_and_scrolls_to_the_last_snoozed_worker() {
    let output = std::env::var_os("TOT_SNOOZE_SNAP_DIR");
    let mut render = output.as_ref().map(|_| {
        let gpu = rune::Gpu::headless();
        let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        (gpu, renderer)
    });
    for dims in [(390., 460.), (1280., 760.)] {
        let mut s = team_inset_fixture();
        s.page = Page::Main;
        s.catalog.unfinished_work = Some(vec![]);
        s.catalog.activity_workers = Some(serde_json::from_value(serde_json::json!([
            {"threadId":"build","rootThreadId":"bot-thread","title":"Check desktop update channels"}
        ])).unwrap());
        s.catalog.project_bots[0].workers = serde_json::from_value(serde_json::json!([
            {"threadId":"build","title":"Check desktop update channels","status":"running","activeRunId":"run-a","driverKind":"codex","model":"GPT-6.2 Sol"},
            {"threadId":"neon","title":"Tune cold thread opening","status":"failed","driverKind":"antigravity","model":"gemini-4-neon","snooze":{"kind":"usage-limit","autoResume":false}}
        ])).unwrap();
        let last = serde_json::from_value(serde_json::json!({
            "threadId":"last","title":"Verify the last retry","status":"failed","driverKind":"codex","model":"GPT-6.2 Sol",
            "snooze":{"kind":"usage-limit","autoResume":true,"until":"2026-12-06T12:30:00Z","resetAt":"2026-12-06T12:30:00Z"}
        })).unwrap();
        for i in 0..14 {
            s.catalog.project_bots[0].workers.push(serde_json::from_value(serde_json::json!({
                "threadId":format!("queued-{i}"),"title":format!("Queued worker {}", i + 1),"status":"queued"
            })).unwrap());
        }
        s.catalog.project_bots[0].workers.push(last);
        s.catalog.project_bots[0].settled_workers = Some(vec![crate::host::SettledWorker {
            thread_id: "settled".into(), title: "Finished history".into(), ..Default::default()
        }].into());
        let mut rt = Runtime::new(s, view, dims, Env::new(true, 1.));
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(crate::APP_FAMILIES.0, crate::APP_FAMILIES.1);
        let mut snapshot = |rt: &mut Runtime<super::State>, name| {
            if let (Some(dir), Some((gpu, renderer))) = (&output, &mut render) {
                let (w, h) = (dims.0 as u32, dims.1 as u32);
                let target = rune::render::Offscreen::new(&gpu.device, w, h);
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, rt);
                let path = std::path::Path::new(dir).join(format!("popover-{w}-{name}.png"));
                rune::render::write_png(&path, w, h, &target.read(&gpu.device)).unwrap();
            }
        };
        settle(&mut rt);
        press(&mut rt, "composer-activity");
        settle(&mut rt);
        let [x, y, w, h] = find(&rt, "flight-inspector").unwrap();
        assert!(h > 300. && x >= 0. && x + w <= dims.0 && y >= 0. && y + h <= dims.1);
        assert!(find(&rt, "worker/build").is_some());
        let done = find(&rt, "close-flight-inspector");
        let [lx, ly, lw, lh] = find(&rt, "flight-list").unwrap();
        assert_eq!(rt.scroll_at_bottom("flight-list"), Some(false));
        snapshot(&mut rt, "top");
        rt.wheel(lx + lw / 2., ly + lh / 2., -10_000.);
        settle(&mut rt);
        assert_eq!(rt.scroll_at_bottom("flight-list"), Some(true));
        assert_eq!(find(&rt, "close-flight-inspector"), done);
        let [last_x, last_y, last_w, last_h] = find(&rt, "flight-snoozed").unwrap();
        assert!(last_x >= lx && last_x + last_w <= lx + lw);
        assert!(ly + lh - last_y - last_h >= -0.5, "the final card must be fully visible");
        assert!(y + h - last_y - last_h >= 11.5, "the final card needs breathing room");
        assert!(find(&rt, "team-settled/settled").is_none());
        snapshot(&mut rt, "bottom");
        press(&mut rt, "close-flight-inspector");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Main);
        assert!(find(&rt, "flight-inspector").is_none());

        rt.update(|s, _| {
            s.catalog.activity_workers = Some(vec![]);
            s.catalog.project_bots[0].workers.retain(|worker| worker.thread_id == "neon");
        });
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("composer-activity") &&
            e.label.as_deref() == Some("1 worker snoozed. Inspect work in flight")));
        press(&mut rt, "composer-activity");
        settle(&mut rt);
        assert!(find(&rt, "worker/neon").is_some());
    }
}

#[test]
fn team_inset_fades_in_place_and_restores_keyboard_focus() {
    for (size, reduced) in [((390., 740.), false), ((1400., 860.), false), ((390., 740.), true)] {
        let mut s = team_inset_fixture();
        s.work_area = size.0 > 1000.;
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.set_system_reduced_motion(reduced);
        settle(&mut rt);
        let button = find(&rt, "open-team").unwrap();
        let tab = KeyEvent { key: Key::Tab, mods: Default::default() };
        for _ in 0..24 {
            rt.key(tab.clone());
            rt.frame(0.);
            if focused(&rt).as_deref() == Some("open-team") { break; }
        }
        assert_eq!(focused(&rt).as_deref(), Some("open-team"));
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        rt.frame(0.04);
        assert!(rt.matched_handovers().is_empty());
        let team = |rt: &Runtime<super::State>| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("project-team"));
        let open = team(&rt).unwrap();
        assert_eq!(open.rect, open.target);
        assert_eq!(open.scale, 1.);
        assert_eq!(open.opacity < 1., !reduced);
        assert!(find(&rt, "conversation-pane").is_none());
        settle(&mut rt);
        assert_eq!(team(&rt).unwrap().rect, open.rect);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("close-team") && e.focus_visible));
        rt.key(escape());
        rt.frame(0.04);
        assert!(rt.matched_handovers().is_empty());
        assert!(team(&rt).is_none(), "outgoing content must not overlap the returning chat");
        let chat = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("conversation-pane")).unwrap();
        assert_eq!(chat.rect, chat.target);
        assert_eq!(chat.scale, 1.);
        assert_eq!(chat.opacity < 1., !reduced);
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("open-team") && e.focus_visible));
        assert_eq!(find(&rt, "open-team"), Some(button));
    }
}

#[test]
#[ignore]
fn team_inset_native_snapshots() {
    let Ok(dir) = std::env::var("TOT_TEAM_SNAP_DIR") else { return };
    for (layout, dims, size, theme) in [
        ("desktop", (1540., 800.), "1540x800", "dark"),
        ("wide-project", (1600., 1000.), "1600x1000", "dark"),
        ("narrow", (390., 740.), "390x740", "light"),
        ("narrow-dark", (390., 740.), "390x740", "dark"),
    ] {
        for show_team in [false, true] {
            let mut s = team_inset_fixture();
            s.work_area = layout == "desktop";
            s.show_team = show_team;
            s.catalog.project_bots[0].settled_workers = Some(vec![crate::host::SettledWorker {
                thread_id: "saved".into(), title: "Verify earlier layout".into(),
                ..Default::default()
            }].into());
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Project Team fixture", dims, || unreachable!(), view)
            };
            let surface = if show_team { "roster" } else { "chat" };
            let out = format!("{dir}/{layout}-{surface}.png");
            rune::App::new(spec).init(move || s)
                .args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
                .try_run().unwrap();
        }
    }
}

#[test]
#[ignore]
fn team_fade_native_snapshots() {
    let Ok(dir) = std::env::var("TOT_TEAM_SNAP_DIR") else { return };
    let script = format!("{dir}/team-fade.json");
    std::fs::write(&script, r#"[{"t":0.1,"type":"tap","key":"open-team"},{"t":0.5,"type":"tap","key":"close-team"}]"#).unwrap();
    for (name, at) in [("opening", "0.23"), ("opened", "0.46"), ("closing", "0.63"), ("closed", "0.85")] {
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Project Team transition", (430., 740.), || unreachable!(), view)
        };
        let out = format!("{dir}/team-{name}.png");
        rune::App::new(spec).init(team_inset_fixture)
            .args(["--script", &script, "--at", at, "--snap", &out, "--size", "430x740", "--theme", "dark"].map(String::from))
            .try_run().unwrap();
    }
}

#[test]
fn worker_issue_links_follow_the_selected_thread() {
    for (size, embedded) in [((1040., 740.), false), ((390., 844.), true)] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.rail_hidden = true;
        s.catalog.project_bots[0].issue_links = serde_json::from_value(serde_json::json!({
            "child":[{"host":"source.tanstack.com","repository":"org/project","number":18,"state":"open","title":"Keep the last review comment when the owner changes"},
                     {"host":"github.com","repository":"org/other","number":5,"state":"closed","title":"Earlier issue"},
                     {"host":"github.com","repository":"org/../private","number":2,"state":"open","title":"Bad path"}],
            "other":[{"host":"github.com","repository":"org/team","number":1,"title":"Other thread","state":"open"}]
        })).unwrap();
        let issues = &s.catalog.project_bots[0].issue_links["child"];
        assert_eq!(issues[0].url().as_deref(), Some("https://source.tanstack.com/@org/project/issues/18"));
        assert!(issues[2].url().is_none());
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        settle(&mut rt);
        let key = "thread-issue/source.tanstack.com/org/project/18";
        let issue = find(&rt, key).unwrap();
        assert!(issue[2] > 0. && issue[0] + issue[2] <= size.0);
        assert!(issue[1] + issue[3] <= find(&rt, "transcript").unwrap()[1] + 0.5);
        assert!(find(&rt, "thread-issue/github.com/org/team/1").is_none());
        rt.update(|s, _| s.catalog.project_bots[0].issue_links.clear());
        settle(&mut rt);
        assert!(find(&rt, key).is_none());
    }
}

#[test]
fn saved_tasks_do_not_advertise_live_composer_activity() {
    let mut s = unfinished_fixture();
    s.page = Page::Main;
    s.show_flight_inspector = false;
    s.catalog.project_bots[0].workers.clear();
    assert_eq!(super::main_flight_wait_label(&s), None);
    s.catalog.project_bots[0].working = true;
    assert_eq!(super::main_flight_wait_label(&s).as_deref(), Some("Work in flight"));
}
