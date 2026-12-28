use super::*;
use crate::host::{
    Catalog, Connection, CoordinatorPendingRequest, CoordinatorSession, CoordinatorStatus,
    DecisionQuestion, DecisionsSnapshot, Host, PendingInputRequest, QuestionOption,
};
use rune::{Env, Runtime};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
    time::{Duration, Instant},
};

fn test_host(endpoint: &str) -> Host {
    Host::new(
        Connection {
            endpoint: endpoint.to_owned(),
            instance_id: String::new(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap()
}

fn sample_catalog() -> Catalog {
    serde_json::from_value(json!({
        "projectBots": [{
            "id": "bot-tot",
            "name": "Tot",
            "threadId": "bot-thread-1",
            "working": true,
            "attention": "approval",
            "workers": [
                {
                    "threadId": "worker-thr-1",
                    "title": "Implement decision drawer",
                    "status": "running",
                    "activeRunId": "run-1",
                    "attention": "question"
                },
                {
                    "threadId": "worker-thr-stale",
                    "title": "Finished stale worker",
                    "status": "completed",
                    "runId": "run-old",
                    "attention": "approval"
                }
            ]
        }]
    }))
    .unwrap()
}

fn worker_question_request(status: &str, schema_hash: Option<&str>) -> PendingInputRequest {
    PendingInputRequest {
        key: "wk-key-1".into(),
        environment_id: "env-local".into(),
        thread_id: "worker-thr-1".into(),
        request_id: Some("req-worker-1".into()),
        project_id: Some("bot-tot".into()),
        project_title: Some("Tot".into()),
        title: "Choose deployment branch".into(),
        questions: vec![
            DecisionQuestion {
                id: "q-branch".into(),
                header: Some("Target branch".into()),
                question: "Which branch should I push to?".into(),
                options: vec![
                    QuestionOption {
                        label: "Main".into(),
                        description: Some("Default release branch".into()),
                        value: Some("main".into()),
                    },
                    QuestionOption {
                        label: "Staging".into(),
                        description: None,
                        value: Some("staging".into()),
                    },
                ],
                multi_select: Some(false),
                allow_custom_answer: Some(true),
                initial_answer: None,
                required: Some(true),
            },
            DecisionQuestion {
                id: "q-notes".into(),
                header: Some("Notes".into()),
                question: "Optional release note".into(),
                options: vec![],
                multi_select: Some(false),
                allow_custom_answer: Some(true),
                initial_answer: None,
                required: Some(false),
            },
        ],
        schema_hash: schema_hash.map(str::to_owned),
        status: status.into(),
        responding: false,
        blocking: None,
        error: None,
        first_seen_at: Some("2026-12-02T05:00:00Z".into()),
    }
}

fn coordinator_approval_status(status: &str, live: bool) -> CoordinatorStatus {
    CoordinatorStatus {
        worker_permissions: vec![],
        prompt_suggestion: None,
        backend: Some("tot-t3".into()),
        session: Some(CoordinatorSession {
            id: "sess-1".into(),
            epoch: Some("ep-1".into()),
            state: "waiting".into(),
            environment_id: Some("env-local".into()),
            thread_id: Some("coord-thr-1".into()),
            active_work_id: None,
            active_run_id: Some("coord-run-1".into()),
            executing: Some(false),
            step: None,
            step_started_at: None,
        }),
        pending: vec![CoordinatorPendingRequest {
            allowed_decisions: None,
            key: "perm-req-1".into(),
            kind: "permission".into(),
            status: status.into(),
            live,
            blocking: Some(true),
            schema_hash: None,
            session_id: Some("sess-1".into()),
            summary: Some("Run cargo test in apps/rune".into()),
            questions: vec![],
        }],
    }
}

fn poll_until(state: &mut DecisionState, catalog: &Catalog, mut done: impl FnMut(&DecisionState) -> bool) {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        state.poll(catalog);
        if done(state) {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for DecisionState condition");
}

#[test]
fn worker_blocking_controls_attention_without_hiding_answerable_questions() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let scope = DrawerScope::Thread {
        thread_id: "worker-thr-1".into(),
        environment_id: Some("env-local".into()),
    };
    for blocking in [None, Some(false), Some(true)] {
        let mut wire = json!({
            "key": "wk-key-1", "threadId": "worker-thr-1", "environmentId": "env-local",
            "requestId": "req-1", "schemaHash": "hash-1", "status": "pending",
            "questions": [{"id":"branch", "question":"Which branch?", "options":[{"label":"main"}]}]
        });
        if let Some(value) = blocking {
            wire["blocking"] = json!(value);
        }
        state.apply_snapshot(DecisionsSnapshot {
            pending_inputs: Ok(vec![serde_json::from_value(wire).unwrap()]),
            coordinator: Ok(CoordinatorStatus::default()),
        }, &catalog);
        let urgent = blocking.unwrap_or(true);
        assert_eq!(state.live_decision_count(), usize::from(urgent));
        assert_eq!(state.live_attention_for_thread("worker-thr-1").is_some(), urgent);
        assert_eq!(state.live_attention_for_channel(&catalog.project_bots[0]).is_some(), urgent);
        assert_eq!(state.items_for_scope(&scope).len(), 1);
        assert_eq!(state.actionable_count(), 1);
        let id = DecisionId::worker("wk-key-1");
        state.toggle_option(&id, "branch", "main", false);
        assert!(state.can_submit_question(&id));
    }
}

#[test]
fn scopes_gate_decision_submission_without_hiding_read_only_cards() {
    assert!(can_answer_from_scopes(None, false));
    assert!(!can_answer_from_scopes(None, true));
    assert!(!can_answer_from_scopes(
        Some(&["read".into(), "chat:write".into()]),
        true
    ));
    assert!(can_answer_from_scopes(
        Some(&["read".into(), "approvals:answer".into()]),
        true
    ));

    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), false);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(coordinator_approval_status("pending", true)),
        },
        &catalog,
    );

    assert_eq!(state.items.len(), 2);
    assert_eq!(state.live_decision_count(), 2);
    assert_eq!(state.actionable_count(), 0);
    assert!(
        state
            .items
            .iter()
            .all(|card| card.availability == DecisionAvailability::MissingScope)
    );
    assert!(!state.can_submit_question(&DecisionId::worker("wk-key-1")));
}

#[test]
fn phantom_attention_never_inflates_badges_and_emits_honest_notices() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );

    let channel = &catalog.project_bots[0];
    // No live decisions => zero urgent count, reconciled activity drops phantom attention.
    assert_eq!(state.live_decision_count(), 0);
    assert_eq!(state.live_attention_for_channel(channel), None);
    assert_eq!(state.reconcile_channel_activity(channel), Some("Working"));
    assert_eq!(
        state.reconcile_run_activity(&channel.workers[0].thread_id, &channel.workers[0].run),
        Some("Working")
    );
    assert_eq!(
        state.reconcile_run_activity(&channel.workers[1].thread_id, &channel.workers[1].run),
        None
    );

    // Honest notices explain unverified attention without inventing approvals.
    let stale = state.stale_attention_notices(&catalog);
    assert_eq!(stale.len(), 3);
    assert!(stale.iter().any(|n| n.thread_id.as_deref() == Some("worker-thr-stale")
        && n.reported_kind == "approval"));
}

#[test]
fn schema_hash_change_flags_review_and_prunes_removed_questions() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );

    let id = DecisionId::worker("wk-key-1");
    state.toggle_option(&id, "q-branch", "main", false);
    assert!(state.can_submit_question(&id));

    let mut updated = worker_question_request("pending", Some("hash-2"));
    updated.questions.retain(|q| q.id != "q-branch");
    updated.questions.push(DecisionQuestion {
        id: "q-new".into(),
        header: Some("New".into()),
        question: "Confirm target?".into(),
        options: vec![],
        multi_select: Some(false),
        allow_custom_answer: Some(true),
        initial_answer: None,
        required: Some(true),
    });

    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![updated]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );

    assert!(state.items[0].schema_changed);
    assert!(!state.can_submit_question(&id));
    state.custom_input_mut(&id, "q-new").text = "Confirmed".into();
    assert!(!state.items[0].schema_changed);
    assert!(state.can_submit_question(&id));
}

#[test]
fn worker_question_submission_clears_in_flight_and_worker_drawer_together() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let fixture = thread::spawn(move || {
        for (expected_method, expected_path, reply) in [
            (
                "POST",
                "/api/pending-input/answer",
                r#"{"status":"answered","sequence":7}"#,
            ),
            ("GET", "/api/pending-input", r#"{"requests":[]}"#),
            (
                "GET",
                "/api/coordinator/status",
                r#"{"backend":"tot-t3","pending":[]}"#,
            ),
        ] {
            let (mut socket, _) = server.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first, format!("{expected_method} {expected_path} HTTP/1.1\r\n"));
            let mut length = 0usize;
            let mut line = String::new();
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
            }
            if expected_method == "POST" {
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let payload: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(payload["key"], "wk-key-1");
                assert_eq!(payload["schemaHash"], "hash-1");
                assert_eq!(payload["answers"]["q-branch"], "staging");
                assert!(payload["answers"].get("q-notes").is_none());
            }
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        }
    });

    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host(&endpoint), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );

    let worker_scope = DrawerScope::Thread { thread_id: "worker-thr-1".into(), environment_id: Some("env-local".into()) };
    assert_eq!(state.items_for_scope(&worker_scope).len(), 1);
    assert_eq!(
        state.live_attention_for_thread("worker-thr-1"),
        Some("Needs your response")
    );

    let id = DecisionId::worker("wk-key-1");
    state.toggle_option(&id, "q-branch", "staging", false);
    state.submit_question(&id);
    poll_until(&mut state, &catalog, |s| {
        s.items.is_empty() && !s.is_refreshing() && s.notices.len() == 1
    });

    assert_eq!(state.items_for_scope(&worker_scope).len(), 0);
    assert_eq!(state.items_for_scope(&DrawerScope::MainChat).len(), 0);
    assert_eq!(state.live_attention_for_thread("worker-thr-1"), None);
    assert_eq!(state.live_decision_count(), 0);
    assert_eq!(state.notices[0].message, "Answer recorded.");
    fixture.join().unwrap();
}

#[test]
fn ambiguous_approval_requires_explicit_check_status_before_retry() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let fixture = thread::spawn(move || {
        for (expected_method, expected_path, reply) in [
            (
                "POST",
                "/api/coordinator/answer",
                r#"{"state":"unknown-ambiguous"}"#,
            ),
            ("GET", "/api/pending-input", r#"{"requests":[]}"#),
            (
                "GET",
                "/api/coordinator/status",
                r#"{"backend":"tot-t3","session":{"id":"sess-1","state":"waiting","environmentId":"env-local","threadId":"coord-thr-1","activeRunId":"coord-run-1"},"pending":[{"key":"perm-req-1","kind":"permission","status":"pending","live":true,"summary":"Run cargo test in apps/rune"}]}"#,
            ),
            (
                "POST",
                "/api/coordinator/answer",
                r#"{"state":"awaiting-provider-ack"}"#,
            ),
            ("GET", "/api/pending-input", r#"{"requests":[]}"#),
            (
                "GET",
                "/api/coordinator/status",
                r#"{"backend":"tot-t3","pending":[]}"#,
            ),
        ] {
            let (mut socket, _) = server.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first, format!("{expected_method} {expected_path} HTTP/1.1\r\n"));
            let mut length = 0usize;
            let mut line = String::new();
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
            }
            if expected_method == "POST" {
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let payload: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(payload["key"], "perm-req-1");
                assert_eq!(payload["decision"], "accept");
            }
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        }
    });

    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host(&endpoint), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(coordinator_approval_status("pending", true)),
        },
        &catalog,
    );

    let id = DecisionId::coordinator("perm-req-1");
    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    poll_until(&mut state, &catalog, |s| !s.is_submitting(&id));

    // Must be marked Uncertain and refuse blind re-submit.
    assert!(matches!(
        state.items[0].availability,
        DecisionAvailability::Uncertain(_)
    ));
    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    assert!(!state.is_submitting(&id));

    // Explicit Check status verifies it is still live & pending, then allows explicit approval.
    state.check_status(&id);
    poll_until(&mut state, &catalog, |s| {
        !s.is_refreshing() && s.items[0].availability == DecisionAvailability::Actionable
    });

    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    poll_until(&mut state, &catalog, |s| s.items.is_empty() && !s.is_refreshing());
    assert_eq!(state.notices.last().unwrap().message, "Decision recorded.");
    fixture.join().unwrap();
}

#[test]
fn decision_section_and_drawer_render_and_collapse_cleanly_in_rune() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(coordinator_approval_status("pending", true)),
        },
        &catalog,
    );

    let view = |s: &DecisionState, _cx: &mut rune::Cx<DecisionState>| {
        let mut root = col().w(760.).gap(12.);
        if let Some(section) = decision_section(
            s,
            &sample_catalog(),
            true,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        ) {
            root = root.child(section);
        }
        if let Some(drawer) = decision_drawer(
            s,
            DrawerScope::MainChat,
            720.,
            true,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        ) {
            root = root.child(drawer);
        }
        root
    };

    let mut runtime = Runtime::new(state, view, (800., 900.), Env::default());
    let _ = runtime.frame(0.);
    assert!(runtime.elements().iter().any(|el| el.key.as_deref() == Some("decision-drawer")));
    runtime.state.set_drawer_collapsed(true);
    let _ = runtime.frame(0.);
    runtime
        .state
        .select_drawer_relative(&DrawerScope::MainChat, 1);
    assert!(!runtime.state.is_drawer_collapsed());
    let _ = runtime.frame(0.);
}

fn host_responding_stubs(count: usize) -> CoordinatorStatus {
    CoordinatorStatus {
        worker_permissions: vec![],
        prompt_suggestion: None,
        backend: Some("tot-t3".into()),
        session: Some(CoordinatorSession {
            id: "sess-1".into(),
            epoch: Some("ep-1".into()),
            state: "waiting".into(),
            environment_id: Some("env-local".into()),
            thread_id: Some("coord-thr-1".into()),
            active_work_id: None,
            active_run_id: Some("coord-run-1".into()),
            executing: Some(false),
            step: None,
            step_started_at: None,
        }),
        pending: (0..count)
            .map(|idx| CoordinatorPendingRequest {
                allowed_decisions: None,
                key: format!("coord-resp-{idx}"),
                kind: "question".into(),
                status: "responding".into(),
                live: true,
                blocking: Some(false),
                schema_hash: None,
                session_id: Some("sess-1".into()),
                summary: Some("Tot Chat is waiting for your decision".into()),
                questions: vec![],
            })
            .collect(),
    }
}

#[test]
fn host_responding_zero_question_stubs_are_non_actionable_and_stay_quiet_across_502() {
    let empty_catalog = Catalog::default();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(host_responding_stubs(5)),
        },
        &empty_catalog,
    );

    // All five previously-submitted host stubs must be non-actionable with zero urgency.
    assert_eq!(state.live_decision_count(), 0);
    assert_eq!(state.actionable_count(), 0);
    assert_eq!(state.live_attention_for_thread("coord-thr-1"), None);
    assert!(state.items_for_scope(&DrawerScope::MainChat).is_empty());
    assert!(
        state
            .items
            .iter()
            .all(|card| matches!(card.availability, DecisionAvailability::NotActionable(_)))
    );

    // Neither In flight nor the composer drawer should render anything for these stubs.
    let dark = ThemeColors::new(true);
    assert!(
        decision_section_themed(
            &state,
            &empty_catalog,
            &dark,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        )
        .is_none()
    );
    assert!(
        decision_drawer_themed(
            &state,
            DrawerScope::MainChat,
            720.,
            &dark,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        )
        .is_none()
    );

    // After a 502 refresh failure, stubs must NOT turn into repeated "Checking status" cards
    // or show in the drawer; only a single compact offline inset with one Retry button renders.
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Err("The host returned 502 Bad Gateway.".into()),
            coordinator: Err("The host returned 502 Bad Gateway.".into()),
        },
        &empty_catalog,
    );

    assert_eq!(state.live_decision_count(), 0);
    assert!(state.items.is_empty());
    assert!(
        decision_drawer_themed(
            &state,
            DrawerScope::MainChat,
            720.,
            &dark,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        )
        .is_none()
    );

    let view = |s: &DecisionState, _cx: &mut rune::Cx<DecisionState>| {
        let colors = ThemeColors::new(true);
        let mut root = col().w(760.);
        if let Some(sec) = decision_section_themed(
            s,
            &Catalog::default(),
            &colors,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        ) {
            root = root.child(sec);
        }
        root
    };
    let mut rt = Runtime::new(state, view, (800., 600.), Env::default());
    let _ = rt.frame(0.);
    let keys: Vec<String> = rt
        .elements()
        .iter()
        .filter_map(|el| el.key.clone())
        .collect();
    assert_eq!(
        keys.iter().filter(|k| k.as_str() == "decisions-offline").count(),
        1,
        "expected exactly one compact offline inset card"
    );
    assert_eq!(
        keys.iter()
            .filter(|k| k.as_str() == "decisions-offline-retry")
            .count(),
        1,
        "expected exactly one retry button"
    );
    assert!(
        !keys.iter().any(|k| k.starts_with("decision/")),
        "must not render repeated decision cards while offline"
    );
    assert!(
        !keys.iter().any(|k| k == "decisions-refresh"),
        "must not duplicate refresh button when only offline state is shown"
    );
}

#[test]
fn ordinary_running_workers_do_not_turn_a_question_query_failure_into_an_offline_alert() {
    let mut catalog = sample_catalog();
    catalog.project_bots[0].attention = None;
    for worker in &mut catalog.project_bots[0].workers {
        worker.run.attention = None;
    }
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let section = |state: &DecisionState, catalog: &Catalog| decision_section(
        state, catalog, true, false, |st: &mut DecisionState| st,
        None::<fn(&mut DecisionState, &DecisionTarget)>,
    );
    let failed = |coordinator| DecisionsSnapshot {
        pending_inputs: Err("Could not reach the Tot host.".into()),
        coordinator,
    };
    state.apply_snapshot(failed(Ok(CoordinatorStatus::default())), &catalog);
    assert!(section(&state, &catalog).is_none());

    state.apply_snapshot(failed(Err("Could not reach the Tot host.".into())), &catalog);
    assert!(section(&state, &catalog).is_some(), "both failed: show connection recovery");

    state.apply_snapshot(DecisionsSnapshot {
        pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
        coordinator: Ok(CoordinatorStatus::default()),
    }, &catalog);
    assert_eq!(state.live_decision_count(), 1);
    state.apply_snapshot(failed(Ok(CoordinatorStatus::default())), &catalog);
    assert!(section(&state, &catalog).is_some(), "a real cached question needs a recovery affordance");
    assert_eq!(state.live_decision_count(), 0, "do not show stale controls as actionable");
    state.apply_snapshot(DecisionsSnapshot {
        pending_inputs: Ok(vec![]),
        coordinator: Ok(CoordinatorStatus::default()),
    }, &catalog);
    assert!(section(&state, &catalog).is_none(), "a successful empty read clears the warning");
}

#[test]
fn offline_502_preserves_drafts_without_repeating_cards_and_recovers_cleanly() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );

    let id = DecisionId::worker("wk-key-1");
    state.toggle_option(&id, "q-branch", "staging", false);
    assert!(state.is_option_selected(&id, "q-branch", "staging"));
    assert_eq!(state.live_decision_count(), 1);

    // Host goes offline (502): urgent badge drops to 0, drawer hides, In flight shows one offline card.
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Err("The host returned 502 Bad Gateway.".into()),
            coordinator: Err("The host returned 502 Bad Gateway.".into()),
        },
        &catalog,
    );
    assert_eq!(state.live_decision_count(), 0);
    assert_eq!(state.live_attention_for_thread("worker-thr-1"), None);
    assert!(
        state
            .items_for_scope(&DrawerScope::Thread { thread_id: "worker-thr-1".into(), environment_id: Some("env-local".into()) })
            .is_empty()
    );

    // Host comes back: draft selection is preserved and card is actionable again.
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &catalog,
    );
    assert_eq!(state.live_decision_count(), 1);
    assert!(state.is_option_selected(&id, "q-branch", "staging"));
    assert!(state.can_submit_question(&id));
    assert_eq!(
        state
            .items_for_scope(&DrawerScope::Thread { thread_id: "worker-thr-1".into(), environment_id: Some("env-local".into()) })
            .len(),
        1
    );
}

#[test]
fn local_pending_submission_feedback_survives_refresh_until_receipt() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let fixture = thread::spawn(move || {
        // Hold POST response until test verifies mid-flight state across snapshots.
        let (mut socket, _) = server.accept().unwrap();
        let mut reader = BufReader::new(socket.try_clone().unwrap());
        let mut line = String::new();
        let mut length = 0usize;
        loop {
            line.clear();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" {
                break;
            }
            if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = v.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let _ = release_rx.recv_timeout(Duration::from_secs(5));
        let reply = r#"{"state":"awaiting-provider-ack"}"#;
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
            reply.len()
        )
        .unwrap();

        // Drain the follow-up refresh triggered on confirmation.
        for reply in [r#"{"requests":[]}"#, r#"{"backend":"tot-t3","pending":[]}"#] {
            if let Ok((mut s, _)) = server.accept() {
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut l = String::new();
                loop {
                    l.clear();
                    if r.read_line(&mut l).unwrap_or(0) == 0 || l == "\r\n" {
                        break;
                    }
                }
                let _ = write!(
                    s,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                    reply.len()
                );
            }
        }
    });

    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host(&endpoint), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(coordinator_approval_status("pending", true)),
        },
        &catalog,
    );

    let id = DecisionId::coordinator("perm-req-1");
    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    assert!(state.is_submitting(&id));
    assert_eq!(state.items[0].availability, DecisionAvailability::Responding);

    // Even if a refresh reports status="responding" OR fails with 502 while local POST is in flight,
    // the local pending submission feedback must remain `Responding` and visible in the drawer.
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(coordinator_approval_status("responding", true)),
        },
        &catalog,
    );
    assert_eq!(state.items[0].availability, DecisionAvailability::Responding);
    assert_eq!(state.items_for_scope(&DrawerScope::MainChat).len(), 1);

    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Err("The host returned 502 Bad Gateway.".into()),
            coordinator: Err("The host returned 502 Bad Gateway.".into()),
        },
        &catalog,
    );
    assert_eq!(state.items[0].availability, DecisionAvailability::Responding);
    assert_eq!(state.items_for_scope(&DrawerScope::MainChat).len(), 1);

    // Release POST receipt and confirm card clears cleanly.
    release_tx.send(()).unwrap();
    poll_until(&mut state, &catalog, |s| s.items.is_empty() && !s.is_refreshing());
    assert_eq!(state.notices.last().unwrap().message, "Decision recorded.");
    fixture.join().unwrap();
}

#[test]
fn deduplicates_identical_requests_and_collapses_online_unverified_items() {
    let empty_catalog = Catalog::default();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let mut unv1 = worker_question_request("unverified", None);
    unv1.key = "wk-unv-1".into();
    unv1.request_id = Some("req-unv-1".into());
    let mut unv2 = worker_question_request("unverified", None);
    unv2.key = "wk-unv-2".into();
    unv2.request_id = Some("req-unv-2".into());

    // Include a duplicate of the live worker question (same key) to verify dedup.
    let live_a = worker_question_request("pending", Some("hash-1"));
    let live_dup = worker_question_request("pending", Some("hash-1"));

    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![live_a, live_dup, unv1, unv2]),
            coordinator: Ok(coordinator_approval_status("pending", true)),
        },
        &empty_catalog,
    );

    // 2 genuine live decisions (worker question + coordinator approval) + 2 online unverified items.
    assert_eq!(state.live_decision_count(), 2);
    assert_eq!(state.items.len(), 4);

    let view = |s: &DecisionState, _cx: &mut rune::Cx<DecisionState>| {
        let colors = ThemeColors::new(false);
        let mut root = col().w(760.);
        if let Some(sec) = decision_section_themed(
            s,
            &Catalog::default(),
            &colors,
            false,
            |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        ) {
            root = root.child(sec);
        }
        root
    };
    let mut rt = Runtime::new(state, view, (800., 900.), Env::default());
    let _ = rt.frame(0.);
    let keys: Vec<String> = rt
        .elements()
        .iter()
        .filter_map(|el| el.key.clone())
        .collect();
    assert_eq!(
        keys.iter().filter(|k| k.starts_with("decision/")).count(),
        2,
        "only the 2 genuine distinct live decisions should render full cards"
    );
    assert_eq!(
        keys.iter()
            .filter(|k| k.as_str() == "decisions-unverified")
            .count(),
        1,
        "multiple online unverified items must collapse into one compact quiet row"
    );
}

#[test]
fn headless_fixture_layouts_align_cleanly_in_light_dark_desktop_and_narrow() {
    struct Fixture {
        decisions: DecisionState,
        dark: bool,
        narrow: bool,
        width: f32,
    }

    fn render_fixture(f: &Fixture, _cx: &mut rune::Cx<Fixture>) -> El {
        let colors = ThemeColors::new(f.dark);
        let mut root = col().w(f.width).gap(12.);
        if let Some(sec) = decision_section_themed(
            &f.decisions,
            &sample_catalog(),
            &colors,
            f.narrow,
            |st: &mut Fixture| &mut st.decisions,
            None::<fn(&mut Fixture, &DecisionTarget)>,
        ) {
            root = root.child(sec);
        }
        if let Some(drawer) = decision_drawer_themed(
            &f.decisions,
            DrawerScope::Thread { thread_id: "worker-thr-1".into(), environment_id: Some("env-local".into()) },
            f.width,
            &colors,
            f.narrow,
            |st: &mut Fixture| &mut st.decisions,
            None::<fn(&mut Fixture, &DecisionTarget)>,
        ) {
            root = root.child(drawer);
        }
        root
    }

    let catalog = sample_catalog();
    for (dark, narrow, width) in [
        (true, false, 760.0f32),
        (false, false, 760.0f32),
        (true, true, 360.0f32),
    ] {
        let mut decisions = DecisionState::new(test_host("http://127.0.0.1:9"), true);
        decisions.apply_snapshot(
            DecisionsSnapshot {
                pending_inputs: Ok(vec![worker_question_request("pending", Some("hash-1"))]),
                coordinator: Ok(coordinator_approval_status("pending", true)),
            },
            &catalog,
        );
        decisions.toggle_option(&DecisionId::worker("wk-key-1"), "q-branch", "main", false);

        let fixture = Fixture {
            decisions,
            dark,
            narrow,
            width,
        };
        let mut rt = Runtime::new(fixture, render_fixture, (width, 1200.), Env::default());
        let _ = rt.frame(0.);

        // Verify key interactive elements have valid non-zero bounds within viewport width.
        let elements = rt.elements();
        for key in [
            "decisions-section",
            "decision-drawer",
            "decision/worker:wk-key-1",
            "decision/coordinator:perm-req-1",
            "opt/worker:wk-key-1/q-branch/0",
            "decision-submit/worker:wk-key-1",
            "decision-approve/coordinator:perm-req-1/accept",
        ] {
            let found = elements
                .iter()
                .find(|el| el.key.as_deref() == Some(key))
                .unwrap_or_else(|| panic!("missing key {key} (dark={dark}, narrow={narrow})"));
            let [x, _y, w, h] = found.rect;
            assert!(
                w > 0. && h > 0.,
                "zero bounds for {key}: {:?}",
                found.rect
            );
            assert!(
                x >= -0.5 && x + w <= width + 1.0,
                "overflow for {key} at width {width}: {:?}",
                found.rect
            );
        }
    }
}

#[test]
fn main_and_project_share_the_exact_worker_receipt_without_crossing_boundaries() {
    let catalog = sample_catalog();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let mut asking = worker_question_request("pending", Some("hash-1"));
    let mut other_project = asking.clone();
    other_project.key = "other-project-key".into();
    other_project.project_id = Some("different-project".into());
    other_project.thread_id = "elsewhere".into();
    let mut remote = asking.clone();
    remote.key = "remote-key".into();
    remote.environment_id = "different-environment".into();
    let main = DrawerScope::MainChat;
    let project = DrawerScope::Project {
        project_id: "bot-tot".into(),
        environment_id: Some("env-local".into()),
    };
    let snapshot = |requests| DecisionsSnapshot {
        pending_inputs: Ok(requests),
        coordinator: Ok(CoordinatorStatus::default()),
    };
    state.apply_snapshot(snapshot(vec![asking.clone(), other_project.clone(), remote.clone()]), &catalog);
    let id = DecisionId::worker("wk-key-1");
    assert_eq!(state.items_for_scope(&main).len(), 3, "the host owner sees both projects and machines");
    assert_eq!(state.items_for_scope(&project).iter().map(|card| &card.id).collect::<Vec<_>>(), [&id]);
    state.toggle_option(&id, "q-branch", "main", false);
    assert!(state.can_submit_question(&id));
    asking.responding = true;
    state.apply_snapshot(snapshot(vec![asking, other_project.clone(), remote.clone()]), &catalog);
    assert_eq!(state.items_for_scope(&project)[0].availability, DecisionAvailability::Responding);
    assert!(!state.can_submit_question(&id), "the other chat cannot resend while the host is answering");
    state.apply_snapshot(snapshot(vec![other_project, remote]), &catalog);
    assert!(state.items_for_scope(&project).is_empty());
    assert!(state.items_for_scope(&main).iter().all(|card| card.id != id));
}

fn worker_drawer(request: PendingInputRequest, width: f32, height: f32) -> Runtime<DecisionState> {
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![request]),
            coordinator: Ok(CoordinatorStatus::default()),
        },
        &sample_catalog(),
    );

    let view = |s: &DecisionState, cx: &mut rune::Cx<DecisionState>| {
        let width = cx.window_size().0;
        decision_drawer(
            s,
            DrawerScope::MainChat,
            width,
            width >= 500.,
            width < 500.,
            |s: &mut DecisionState| s,
            None::<fn(&mut DecisionState, &DecisionTarget)>,
        ).unwrap()
    };
    Runtime::new(state, view, (width, height), Env::default())
}

#[test]
fn long_worker_prompts_leave_answers_in_reach() {
    for (width, height) in [(720., 600.), (360., 520.)] {
        for options in [true, false] {
            let mut request = worker_question_request("pending", Some("hash-1"));
            request.questions.truncate(1);
            let q = &mut request.questions[0];
            q.question = "The branch has changes waiting for a review. ".repeat(48)
                + "Which branch should I use?";
            if !options {
                q.options.clear();
            }
            let mut rt = worker_drawer(request, width, height);
            rt.frame(0.);
            let rect = |key: &str| rt.elements().into_iter()
                .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            let [_, top, _, h] = rect("decision-body/worker:wk-key-1");
            let answer = if options {
                "opt/worker:wk-key-1/q-branch/1"
            } else {
                "input/worker:wk-key-1/q-branch"
            };
            let [x, y, w, ah] = rect(answer);
            assert!(
                y >= top && y + ah <= top + h + 1.,
                "{answer} at {y}..{} outside {top}..{} on {width}", y + ah, top + h
            );
            // Read to the end and click at the answer's original location.
            let prompt = "question-prompt/worker:wk-key-1/q-branch";
            let [px, py, pw, ph] = rect(prompt);
            assert_eq!(rt.scroll_at_bottom(prompt), Some(false));
            rt.wheel(px + pw / 2., py + ph / 2., -10_000.);
            for _ in 0..60 { rt.frame(1. / 60.); }
            assert_eq!(rt.scroll_at_bottom(prompt), Some(true));
            rt.pointer_down(x + w / 2., y + ah / 2.);
            rt.pointer_up(x + w / 2., y + ah / 2.);
            rt.frame(0.);
            let id = DecisionId::worker("wk-key-1");
            if options {
                assert!(rt.state.is_option_selected(&id, "q-branch", "staging"));
            } else {
                rt.key(rune::KeyEvent { key: rune::Key::Text("Hold".into()), mods: rune::Mods::default() });
                rt.frame(0.);
                assert_eq!(rt.state.custom_input(&id, "q-branch").text, "Hold");
            }
            assert!(!rt.state.is_submitting(&id));
        }
    }
}

#[test]
fn drawer_choice_and_multiline_draft_wait_for_explicit_send() {
    let id = DecisionId::worker("wk-key-1");
    for (width, height) in [(720., 600.), (360., 520.)] {
        let narrow = width < 500.;
        let mut request = worker_question_request("pending", Some("hash-1"));
        request.questions.truncate(1);
        let mut rt = worker_drawer(request, width, height);
        let click = |rt: &mut Runtime<DecisionState>, key: &str| {
            let [x, y, w, h] = rt.elements().into_iter()
                .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            rt.frame(0.);
        };
        let field_key = "input/worker:wk-key-1/q-branch";
        let bounds = |rt: &Runtime<DecisionState>, key: &str| {
            rt.elements().into_iter().find(|el| el.key.as_deref() == Some(key)).unwrap().rect
        };
        rt.frame(0.);
        let single_line_height = bounds(&rt, field_key)[3];
        let radio = rt.elements().into_iter()
            .find(|el| el.key.as_deref() == Some("opt/worker:wk-key-1/q-branch/0")).unwrap();
        assert_eq!(radio.role, "radio", "Rune should expose single choices as radios");
        assert!(!rt.state.can_submit_question(&id));
        click(&mut rt, "opt/worker:wk-key-1/q-branch/0");
        assert!(rt.state.is_option_selected(&id, "q-branch", "main"));
        assert!(rt.state.can_submit_question(&id));
        assert!(!rt.state.is_submitting(&id));

        if narrow {
            click(&mut rt, field_key);
            for key in [rune::Key::Text("Use staging.".into()), rune::Key::Enter, rune::Key::Text("Check the preview first.".into())] {
                rt.key(rune::KeyEvent { key, mods: rune::Mods::default() });
                rt.frame(0.);
            }
            assert_eq!(rt.state.custom_input(&id, "q-branch").text, "Use staging.\nCheck the preview first.");
            assert!(!rt.state.is_submitting(&id));
            assert_eq!(
                rt.state.build_answers_payload(&rt.state.items[0]),
                Some(json!({"q-branch": "Use staging.\nCheck the preview first."})),
            );
        }
        for _ in 0..60 {
            rt.frame(1. / 60.);
        }
        if narrow {
            let [_, field_top, _, field_height] = bounds(&rt, field_key);
            let [_, body_top, _, body_height] = bounds(&rt, "decision-body/worker:wk-key-1");
            let [_, button_top, _, button_height] = bounds(&rt, "decision-submit/worker:wk-key-1");
            assert!(field_height > single_line_height * 1.8, "second answer line must expand the editor");
            assert!(field_top + field_height <= body_top + body_height + 1., "both lines should fit above the footer");
            assert!(button_top >= body_top + body_height && button_top + button_height <= height, "submit stays visible outside the scroller");
        }
        if let Some(dir) = std::env::var_os("TOT_RUNE_QUESTION_EVIDENCE_DIR") {
            let (width_px, height_px, rgba) = rt.capture_subtree_pixels("decision/worker:wk-key-1")
                .unwrap().to_rgba().unwrap();
            let png = rune::FramePixels { width: width_px, height: height_px, scale: 1., rgba: rgba.into() }
                .to_png().unwrap();
            std::fs::write(std::path::PathBuf::from(dir).join(format!("rune-question-{width}.png")), png).unwrap();
        }

        click(&mut rt, "drawer-collapse");
        assert!(rt.state.is_drawer_collapsed());
        click(&mut rt, "drawer-bar/worker:wk-key-1");
        assert!(rt.state.can_submit_question(&id));
        assert!(!rt.state.is_submitting(&id));
        let submit = "decision-submit/worker:wk-key-1";
        let ready = bounds(&rt, submit);
        click(&mut rt, submit);
        assert!(rt.state.is_submitting(&id));
        assert!(!rt.state.can_submit_question(&id));
        let elements = rt.elements();
        assert!(elements.iter().all(|el| el.exiting || el.text.as_deref() != Some("Sending…")));
        let pending = elements.iter().find(|el| el.key.as_deref() == Some(submit)).unwrap();
        assert_eq!(pending.role, "status");
        assert_eq!(pending.label.as_deref(), Some("Answer pending"));
        assert_eq!(pending.rect[2..], ready[2..]);
    }
}

#[test]
fn host_uncertain_unknown_and_rejected_never_render_as_sending_while_genuine_prompts_work() {
    let catalog = Catalog::default();
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    state.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(CoordinatorStatus {
                worker_permissions: vec![],
                prompt_suggestion: None,
                backend: Some("tot-t3".into()),
                session: Some(CoordinatorSession {
                    id: "sess-1".into(),
                    epoch: Some("ep-1".into()),
                    state: "waiting".into(),
                    environment_id: Some("env-local".into()),
                    thread_id: Some("coord-thr-1".into()),
                    active_work_id: None,
                    active_run_id: Some("coord-run-1".into()),
                    executing: Some(false),
                    step: None,
                    step_started_at: None,
                }),
                pending: vec![
                    CoordinatorPendingRequest {
                        allowed_decisions: None,
                        key: "hist-uncertain".into(),
                        kind: "question".into(),
                        status: "uncertain".into(),
                        live: true,
                        blocking: Some(false),
                        schema_hash: None,
                        session_id: Some("sess-1".into()),
                        summary: Some("Tot Chat is waiting for your decision".into()),
                        questions: vec![],
                    },
                    CoordinatorPendingRequest {
                        allowed_decisions: None,
                        key: "hist-unknown".into(),
                        kind: "question".into(),
                        status: "unknown".into(),
                        live: true,
                        blocking: Some(false),
                        schema_hash: None,
                        session_id: Some("sess-1".into()),
                        summary: Some("Tot Chat is waiting for your decision".into()),
                        questions: vec![],
                    },
                    CoordinatorPendingRequest {
                        allowed_decisions: None,
                        key: "hist-rejected".into(),
                        kind: "question".into(),
                        status: "rejected".into(),
                        live: true,
                        blocking: Some(false),
                        schema_hash: None,
                        session_id: Some("sess-1".into()),
                        summary: Some("Tot Chat is waiting for your decision".into()),
                        questions: vec![],
                    },
                    CoordinatorPendingRequest {
                        allowed_decisions: None,
                        key: "live-q-1".into(),
                        kind: "question".into(),
                        status: "pending".into(),
                        live: true,
                        blocking: Some(true),
                        schema_hash: Some("coord-hash-1".into()),
                        session_id: Some("sess-1".into()),
                        summary: Some("Tot Chat is waiting for your decision".into()),
                        questions: vec![DecisionQuestion {
                            id: "q-deploy".into(),
                            header: Some("Deploy target".into()),
                            question: "Which environment should I target?".into(),
                            options: vec![
                                QuestionOption {
                                    label: "Staging".into(),
                                    description: Some("Verify first".into()),
                                    value: Some("staging".into()),
                                },
                                QuestionOption {
                                    label: "Production".into(),
                                    description: None,
                                    value: Some("prod".into()),
                                },
                            ],
                            multi_select: Some(false),
                            allow_custom_answer: Some(true),
                            initial_answer: None,
                            required: Some(true),
                        }],
                    },
                ],
            }),
        },
        &catalog,
    );

    // None of the historic uncertain/unknown/rejected entries may ever be `Responding` ("Response pending").
    assert!(
        !state
            .items
            .iter()
            .any(|c| matches!(c.availability, DecisionAvailability::Responding))
    );
    // Only the genuine live coordinator question counts as live & actionable.
    assert_eq!(state.live_decision_count(), 1);
    assert_eq!(state.actionable_count(), 1);
    assert_eq!(
        state.items_for_scope(&DrawerScope::MainChat).len(),
        1,
        "only the genuine live question should appear in the drawer"
    );
    assert_eq!(
        state.items_for_scope(&DrawerScope::MainChat)[0].id,
        DecisionId::coordinator("live-q-1")
    );

    // Selecting an option enables submission on the genuine coordinator question.
    let live_id = DecisionId::coordinator("live-q-1");
    assert!(!state.can_submit_question(&live_id));
    state.toggle_option(&live_id, "q-deploy", "staging", false);
    assert!(state.can_submit_question(&live_id));
}

fn worker_permission() -> Value {
    json!({
        "key":"perm-req-1", "kind":"permission", "status":"pending", "live":true, "blocking":true,
        "summary":"cargo test --offline\nWorking directory: /project/checkout",
        "environmentId":"env-local", "threadId":"worker-thr-1", "projectId":"bot-tot",
        "runId":"exact-run", "title":"Run targeted tests", "projectTitle":"Tot",
        "allowedDecisions":["accept","cancel"]
    })
}

#[test]
fn worker_permission_shows_the_exact_command_and_only_offered_choices() {
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let catalog = sample_catalog();
    let snapshot = |request| DecisionsSnapshot {
        pending_inputs: Ok(vec![]),
        coordinator: Ok(serde_json::from_value(json!({"workerPermissions":[request]})).unwrap()),
    };
    for key in ["environmentId", "projectId", "threadId", "runId", "key", "summary", "allowedDecisions"] {
        let mut request = worker_permission();
        request.as_object_mut().unwrap().remove(key);
        state.apply_snapshot(snapshot(request), &catalog);
        assert!(state.items.is_empty(), "missing {key}");
    }
    let mut responding = worker_permission();
    responding["status"] = json!("responding");
    state.apply_snapshot(snapshot(responding), &catalog);
    assert_eq!(state.actionable_count(), 0);
    state.apply_snapshot(snapshot(worker_permission()), &catalog);
    assert_eq!(state.live_attention_for_thread("worker-thr-1"), Some("Approval needed"));
    let id = state.items[0].id.clone();
    assert_ne!(id, DecisionId::coordinator("perm-req-1"));
    state.submit_approval(&id, ApprovalChoice::Decline);
    assert!(!state.is_submitting(&id));

    let view = |s: &DecisionState, _cx: &mut rune::Cx<DecisionState>| {
        decision_drawer(s, DrawerScope::MainChat, 720., true, false, |st: &mut DecisionState| st,
            None::<fn(&mut DecisionState, &DecisionTarget)>).unwrap()
    };
    let mut runtime = Runtime::new(state, view, (740., 520.), Env::default());
    let _ = runtime.frame(0.);
    let elements = runtime.elements();
    assert!(elements.iter().any(|el| el.text.as_deref() == worker_permission()["summary"].as_str()));
    assert!(elements.iter().any(|el| el.text.as_deref().is_some_and(|text| text.contains("exact-run"))));
    for choice in APPROVAL_CHOICES {
        let key = format!("decision-approve/{}/{}", id.stable_key(), choice.wire_value());
        assert_eq!(elements.iter().any(|el| el.key.as_deref() == Some(&key)), choice != ApprovalChoice::Decline);
    }
}

#[test]
fn worker_permission_posts_exact_target_separately_from_chat_approval() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let fixture = thread::spawn(move || {
        let (mut socket, _) = server.accept().unwrap();
        let mut reader = BufReader::new(socket.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert_eq!(line, "POST /api/worker-permission/answer HTTP/1.1\r\n");
        let mut length = 0;
        loop {
            line.clear();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" { break; }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), json!({
            "key":"perm-req-1", "decision":"accept", "environmentId":"env-local",
            "projectId":"bot-tot", "threadId":"worker-thr-1", "runId":"exact-run"
        }));
        let reply = r#"{"state":"awaiting-provider-ack"}"#;
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}", reply.len()).unwrap();
    });
    let mut state = DecisionState::new(test_host(&endpoint), true);
    let catalog = sample_catalog();
    let mut status = coordinator_approval_status("pending", true);
    status.worker_permissions = vec![serde_json::from_value(worker_permission()).unwrap()];
    state.apply_snapshot(DecisionsSnapshot { pending_inputs: Ok(vec![]), coordinator: Ok(status) }, &catalog);
    assert_eq!(state.actionable_count(), 2);
    let id = DecisionId { owner: DecisionOwner::WorkerPermission, key: "perm-req-1".into() };
    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    poll_until(&mut state, &catalog, |s| !s.is_submitting(&id));
    assert_eq!(state.notices.last().unwrap().message, "Decision recorded.");
    fixture.join().unwrap();
}

#[test]
fn coordinator_permission_defaults_only_when_choices_are_omitted() {
    let mut state = DecisionState::new(test_host("http://127.0.0.1:9"), true);
    let id = DecisionId::coordinator("perm-req-1");
    for (choices, expected) in [
        (None, APPROVAL_CHOICES.to_vec()),
        (Some(json!(["accept", "cancel"])), vec![ApprovalChoice::Cancel, ApprovalChoice::AcceptOnce]),
        (Some(json!(["always"])), vec![]),
        (Some(json!([])), vec![]),
        (Some(Value::Null), vec![]),
        (Some(json!(["accept", 42])), vec![]),
    ] {
        let mut wire = json!({
            "key":"perm-req-1", "kind":"permission", "live":true, "status":"pending",
            "summary":"Run cargo test in apps/rune"
        });
        if let Some(value) = choices { wire["allowedDecisions"] = value; }
        let mut status = coordinator_approval_status("pending", true);
        status.pending[0] = serde_json::from_value(wire).unwrap();
        state.apply_snapshot(DecisionsSnapshot {
            pending_inputs: Ok(vec![]), coordinator: Ok(status),
        }, &sample_catalog());
        assert_eq!(state.items[0].allowed_decisions, expected);
        assert_eq!(state.actionable_count(), usize::from(!expected.is_empty()));
        if !expected.contains(&ApprovalChoice::Decline) {
            state.submit_approval(&id, ApprovalChoice::Decline);
            assert!(!state.is_submitting(&id));
        }
    }
}
