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
        error: None,
        first_seen_at: Some("2026-12-02T05:00:00Z".into()),
    }
}

fn coordinator_approval_status(status: &str, live: bool) -> CoordinatorStatus {
    CoordinatorStatus {
        backend: Some("tot-t3".into()),
        session: Some(CoordinatorSession {
            id: "sess-1".into(),
            epoch: Some("ep-1".into()),
            state: "waiting".into(),
            environment_id: Some("env-local".into()),
            thread_id: Some("coord-thr-1".into()),
            active_run_id: Some("coord-run-1".into()),
        }),
        pending: vec![CoordinatorPendingRequest {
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

    let worker_scope = DrawerScope::Thread("worker-thr-1".into());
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
    assert_eq!(state.notices[0].message, "Answer sent.");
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
    state.retry_or_check(&id);
    poll_until(&mut state, &catalog, |s| {
        !s.is_refreshing() && s.items[0].availability == DecisionAvailability::Actionable
    });

    state.submit_approval(&id, ApprovalChoice::AcceptOnce);
    poll_until(&mut state, &catalog, |s| s.items.is_empty() && !s.is_refreshing());
    assert_eq!(state.notices.last().unwrap().message, "Decision sent.");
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
