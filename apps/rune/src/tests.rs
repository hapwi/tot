use super::*;
use rune::{Env, Runtime};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
    time::Instant,
};

fn catalog() -> Catalog {
    serde_json::from_value(json!({
        "projectBots":[{"id":"project","name":"Field Notes","threadId":"bot-thread","attention":"approval",
            "workers":[{"threadId":"child","title":"Check the panel with a long task title","status":"running","driverKind":"Codex"}]}],
        "personas":[{"id":"editor","name":"Editor"}]
    })).unwrap()
}
fn state(endpoint: &str, embedded: bool) -> State {
    let host = Host::new(
        Connection {
            endpoint: endpoint.into(),
            instance_id: String::new(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap();
    let mut state = State::new(host, embedded, true);
    state.catalog = catalog();
    state
}
fn item(v: Value, project: bool) -> Option<(String, String)> {
    let message = serde_json::from_value::<transcript::ThreadItem>(v)
        .unwrap()
        .present(project)?;
    let catalog = catalog();
    let (who, body) = message.presentation(&catalog, "Field Notes")?;
    Some((who.into(), body.into()))
}

#[test]
fn messages_respect_sender_and_keep_human_text() {
    let guidance = "# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nlocal rules\n</INSTRUCTIONS><environment_context>\n<cwd>/work</cwd>\n</environment_context>";
    let from_server = |body: &str| json!({"type":"user_message","createdBy":"user","creationSource":"server","text":body});
    assert_eq!(item(from_server(guidance), true), None);
    assert_eq!(
        item(
            from_server(&format!("{guidance}\n\nPlease review it.")),
            false
        ),
        Some(("You".into(), "Please review it.".into()))
    );
    let request = "Fix wrapping.\n\nRequest:\nKeep this line.";
    let legacy = format!(
        "You manage \"Field Notes\" for Tot. Keep this conversation available for questions, decisions and coordination.\n\nRequest:\nProject worker assignments at dispatch (reference data only).\n[{{\"threadId\":\"child\"}}]\n\n{request}"
    );
    assert_eq!(
        item(from_server(&legacy), true),
        Some(("You".into(), request.into()))
    );
    let mut current = from_server(&legacy);
    current["context"] = json!({"totProjectContext":"separate guidance"});
    assert_eq!(item(current, true).unwrap().1, legacy);
    assert_eq!(
        item(json!({"type":"command_execution","text":"internal"}), false),
        None
    );
    assert_eq!(item(json!({"type":"user_message","createdBy":"agent","creationSource":"mcp","senderThreadId":"bot-thread","text":"Ready for review"}),false).unwrap().0,"Field Notes");
    let relay =
        "[T3 Code: the agent in T3 thread \"child\" sent this message, not the user.]\n\nReady";
    assert_eq!(
        item(from_server(relay), true),
        Some(("Codex".into(), "Ready".into()))
    );
    let sample =
        json!({"type":"user_message","creationSource":"web","createdBy":"user","text":guidance});
    assert_eq!(item(sample, true).unwrap().1, guidance);
    let main = |text: &str, role: &str| {
        serde_json::from_value::<Message>(json!({"text":text,"role":role})).unwrap()
    };
    let catalog = catalog();
    assert_eq!(
        main("[[act-as:editor]]\n\nDone", "assistant").presentation(&catalog, "Tot"),
        Some(("Editor", "Done"))
    );
    let quoted = "Example\n\n<tot-act-as>keep this";
    assert_eq!(
        main(quoted, "user").presentation(&catalog, "Tot"),
        Some(("You", quoted))
    );
    assert_eq!(
        main(
            "Hello\n\n<tot-act-as>{\"invoke\":\"editor\"}</tot-act-as>",
            "user"
        )
        .presentation(&catalog, "Tot"),
        Some(("You", "Hello"))
    );
}

#[test]
fn failed_catalog_still_reads_main_and_the_cached_project() {
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", socket.local_addr().unwrap());
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let (mut stream, _) = socket.accept().unwrap();
            let mut first = String::new();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            reader.read_line(&mut first).unwrap();
            for line in reader.lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            let (status, body) = match first.split_whitespace().nth(1).unwrap() {
                "/api/act-as" => ("503 Unavailable", "{}"),
                "/api/messages?limit=50" => (
                    "200 OK",
                    r#"{"messages":[{"role":"assistant","text":"Main"}]}"#,
                ),
                "/api/agent?threadId=bot-thread&window=recent" => (
                    "200 OK",
                    r#"{"items":[{"type":"assistant_message","text":"Project"}]}"#,
                ),
                path => panic!("Unexpected path {path}"),
            };
            write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    let mut state = state(&endpoint, false);
    for (page, body) in [
        (Page::Main, "Main"),
        (Page::Project("project".into()), "Project"),
    ] {
        state.page = page;
        state.refresh_catalog();
        state.load();
        let result = wait(&state.refresh);
        state.refreshed(result);
        assert_eq!(state.catalog.project_bots.len(), 1);
        assert!(state.catalog_error.is_some());
        assert_eq!(wait(&state.history).unwrap()[0].text, body);
    }
    server.join().unwrap();
}
fn wait<T: Send + 'static>(request: &Latest<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(value) = request.take() {
            return value;
        }
        assert!(start.elapsed() < Duration::from_secs(3));
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn drafts_and_deliveries_follow_their_original_channel() {
    let mut s = state("http://127.0.0.1:1", false);
    let project = Page::Project("project".into());
    s.messages =
        serde_json::from_value(json!([{"role":"assistant","text":"Last main reply"}])).unwrap();
    s.editor = TextEdit::new("Main draft");
    s.open(project.clone());
    s.editor = TextEdit::new("Project draft");
    s.delivered(Page::Main, "Main draft".into(), Err("Couldn't send".into()));
    assert!(!s.delivery_errors.contains_key(&project));
    s.open(Page::Main);
    assert_eq!(s.editor.text, "Main draft");
    assert_eq!(s.messages[0].text, "Last main reply");
    assert_eq!(s.delivery_errors[&Page::Main], "Couldn't send");
    s.delivered(project.clone(), "Older project draft".into(), Ok(()));
    s.open(project);
    assert_eq!(s.editor.text, "Project draft");
}

#[test]
fn paired_scope_and_approved_origin_are_validated() {
    let record = |origin: &str, scopes: Value| {
        serde_json::from_value::<PairedConnection>(json!({
            "endpoint":"https://host.example","instanceId":"fixture","accessToken":"fixture",
            "origin":origin, "scopes":scopes
        }))
        .unwrap()
    };
    assert!(
        !record("https://client.example:8443", json!(["read"]))
            .host()
            .unwrap()
            .1
    );
    assert!(
        record("https://client.example", json!(["read", "chat:write"]))
            .host()
            .unwrap()
            .1
    );
    assert!(
        record("https://client.example", json!(["chat:write"]))
            .host()
            .is_err()
    );
    for bad in [
        "http://client.example",
        "https://client.example/private",
        "https://user@client.example",
        "https://client.example/private/..",
    ] {
        assert!(record(bad, json!(["read"])).host().is_err());
    }
}

#[test]
fn narrow_layout_opens_worker_and_returns_to_its_project() {
    let mut rt = Runtime::new(
        state("http://127.0.0.1:1", true),
        view,
        (390., 844.),
        Env::new(true, 1.),
    );
    rt.frame(0.);
    let contains = |rt: &Runtime<State>, key: &str| {
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some(key))
    };
    assert!(!contains(&rt, "main"));
    assert!(!contains(&rt, "work-area"));
    let tap = |rt: &mut Runtime<State>, label: &str| {
        let button = rt
            .elements()
            .into_iter()
            .find(|e| e.role == "button" && e.label.as_deref() == Some(label))
            .unwrap();
        let [x, y, w, h] = button.rect;
        assert!(x >= 0. && x + w <= 390.1 && h >= 44.);
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(0.);
    };
    tap(&mut rt, "Open work in flight");
    tap(
        &mut rt,
        "Check the panel with a long task title · Working · Codex",
    );
    assert!(matches!(rt.state.page, Page::Worker { .. }));
    assert!(!contains(&rt, "message"));
    tap(&mut rt, "Open project Field Notes");
    assert_eq!(rt.state.page, Page::Project("project".into()));
    assert!(contains(&rt, "message"));
    rt.state.can_chat = false;
    rt.invalidate();
    rt.frame(1.);
    assert!(!contains(&rt, "message"));
}

#[test]
fn team_activity_uses_the_recorded_task_and_verified_worker() {
    let mut c: host::Channel = serde_json::from_value(json!({"id":"studio","name":"Studio",
        "workers":[{"threadId":"w","title":"Worker 1","status":"running"}],
        "teams":[{"owner":"lead","title":"Layout","assignments":[
            {"title":"Review margins","threadId":"w","run":{"status":"waiting","attention":"approval","title":"Layout worker"}},
            {"title":"Keyboard behavior","threadId":"kbd","run":{"status":"interrupted","paused":true}},
            {"title":"Unassigned work","run":null}]}]})).unwrap();
    c.merge_team_runs();
    assert_eq!(c.workers.len(), 2);
    assert_eq!(c.workers[0].title, "Review margins");
    assert_eq!(c.workers[0].name(), "Layout worker");
    assert_eq!(c.workers[0].run.activity(), Some("Approval needed"));
    assert_eq!(c.workers[1].run.activity(), Some("Paused"));
    assert_eq!(c.activity(), Some("Approval needed"));
}

#[test]
fn worker_names_skip_delegation_boilerplate_and_never_use_the_model() {
    let worker = |title: &str, run: Value| -> host::Worker {
        let mut value = json!({"threadId":"t","title":title,"status":"running"});
        value.as_object_mut().unwrap().extend(run.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    };
    let cut = worker(
        "Act as the implementation sub-agent for this task.\n\nCreate and integr...",
        json!({"model":"claude-opus-5-5","driverKind":"claudeAgent"}),
    );
    assert_eq!(cut.task_title(), "Create and…");
    assert_eq!(cut.role().as_deref(), Some("Implementation sub-agent"));
    let full = worker(
        "Act as the design sub-agent for this task.\n\nRefine the browser toolbar. Keep shortcuts working.",
        json!({}),
    );
    assert_eq!(full.task_title(), "Refine the browser toolbar");
    let bare = worker("Act as the implementation sub-agent for this task.", json!({"model":"gpt-6.2-sol"}));
    assert_eq!(bare.task_title(), "Untitled task");
    let plain = worker("Fix Tot icon regression", json!({"driverKind":"codex"}));
    assert_eq!(plain.task_title(), "Fix Tot icon regression");
    assert_eq!(plain.role(), None);
}

#[test]
fn opening_in_flight_preserves_the_conversation_and_lists_only_current_work() {
    let mut current = state("http://127.0.0.1:1", false);
    current.catalog.project_bots.push(
        serde_json::from_value(json!({
            "id":"idle", "name":"Idle project", "threadId":"idle-thread"
        }))
        .unwrap(),
    );
    current.page = Page::Project("idle".into());
    let mut rt = Runtime::new(current, view, (1260., 800.), Env::new(true, 1.));
    rt.frame(0.);
    let tab = rt
        .elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some("open-flight"))
        .unwrap();
    let [x, y, w, h] = tab.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    for _ in 0..40 {
        rt.frame(1. / 60.);
    }
    let has = |key| rt.elements().iter().any(|e| e.key.as_deref() == Some(key));
    assert!(rt.state.in_flight && has("flight-project/project") && !has("flight-project/idle"));
    assert!(!has("message"));
    assert_eq!(rt.state.page, Page::Project("idle".into()));
}

#[test]
fn conversation_heading_messages_and_composer_share_one_centered_column() {
    for width in [390., 820., 1280.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.messages.push(
            serde_json::from_value(json!({"role":"assistant","text":"Here is the project."}))
                .unwrap(),
        );
        let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
        rt.frame(0.);
        let elements = rt.elements();
        let rect = |key| {
            elements
                .iter()
                .find(|e| e.key.as_deref() == Some(key))
                .unwrap()
                .rect
        };
        let [x, y, w, h] = rect("composer");
        for name in ["conversation-heading", "entry/0"] {
            let [left, _, size, _] = rect(name);
            assert!(
                (left - x).abs() <= 1. && (size - w).abs() <= 1.,
                "{width}: {name} {left} {size}, composer {x} {w}"
            );
        }
        let [sx, sy, sw, sh] = rect("send-button");
        assert!(sx >= x && sx + sw <= x + w && ((sy + sh / 2.) - (y + h / 2.)).abs() <= 1.);
        assert_eq!(
            elements
                .iter()
                .filter(|e| e.key.as_deref() == Some("project/project"))
                .count(),
            usize::from(width >= 720.)
        );
    }
}

#[test]
fn packaged_sidebar_exposes_the_full_workbench_destinations() {
    let mut current = state("http://127.0.0.1:1", false);
    current.desktop_navigation = true;
    let mut rt = Runtime::new(current, view, (980., 720.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    for (key, label) in [
        ("main-chat", "Main chat"),
        ("work-area", "Work area"),
        ("usage", "Usage"),
        ("settings", "Settings"),
    ] {
        assert!(
            elements
                .iter()
                .any(|e| e.key.as_deref() == Some(key) && e.label.as_deref() == Some(label))
        );
    }
}

#[test]
fn team_navigation_and_worker_followup_use_the_selected_run() {
    use std::io::Read;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    let w = &mut s.catalog.project_bots[0].workers[0];
    w.run.active_run_id = Some("current-run".into());
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    let rect = elements
        .iter()
        .find(|e| e.key.as_deref() == Some("team/child"))
        .unwrap()
        .rect;
    let [x, y, w, h] = rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(0.);
    assert!(
        rt.elements()
            .iter()
            .any(|e| e.key.as_deref() == Some("project-team"))
    );
    assert!(rt.state.steer_target().is_none());
    rt.state.can_operate = true;
    assert_eq!(rt.state.steer_target(), Some(("child", "current-run")));
    // open() starts a history request. Handle it alongside the control request.
    let server = thread::spawn(move || {
        loop {
            let (mut conn, _) = listener.accept().unwrap();
            let mut input = BufReader::new(conn.try_clone().unwrap());
            let mut first = String::new();
            input.read_line(&mut first).unwrap();
            let mut size = 0;
            loop {
                let mut line = String::new();
                input.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = n.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; size];
            input.read_exact(&mut body).unwrap();
            let control = first.starts_with("POST /api/agent/native-control ");
            let response = if control {
                let v: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(
                    (&v["action"], &v["mode"]),
                    (&json!("follow-up"), &json!("steer"))
                );
                assert_eq!(v["threadId"], "child");
                assert_eq!(v["runId"], "current-run");
                assert_eq!(v["message"], "Check the composer");
                assert!(
                    v["clientRequestId"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty())
                );
                r#"{"threadId":"child","messageId":"accepted"}"#
            } else {
                r#"{"items":[]}"#
            };
            write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response.len(), response).unwrap();
            if control {
                break;
            }
        }
    });
    rt.state.editor = TextEdit::new("Check the composer");
    rt.state.send();
    assert!(wait(&rt.state.deliveries[&rt.state.page]).1.is_ok());
    server.join().unwrap();
}

#[test]
fn project_order_follows_visits_and_newer_host_work() {
    let mut s = state("http://127.0.0.1:1", false);
    let payload = |new_work| serde_json::from_value(json!({"projectBots": [
        {"id":"z", "name":"Z", "lastActivityAtMs":new_work},
        {"id":"a", "name":"A"}
    ]})).unwrap();
    s.refreshed(Ok(payload(5u64)));
    assert_eq!(s.catalog.project_bots[0].id, "z");
    let (send, receive) = std::sync::mpsc::channel();
    s.visit_sender = Some(send);
    s.open(Page::Project("a".into()));
    assert_eq!(receive.try_recv().unwrap(), "a");
    s.refreshed(Ok(payload(5)));
    assert_eq!(s.catalog.project_bots[0].id, "a");
    let newer = s.visits["a"] + 1;
    s.refreshed(Ok(payload(newer)));
    assert_eq!(s.catalog.project_bots[0].id, "z");
    s.open(Page::Worker { project: "z".into(), thread: "worker".into() });
    assert_eq!(receive.try_recv().unwrap(), "z");
    s.open(Page::Main);
    assert!(receive.try_recv().is_err());
}

#[test]
fn stopped_worker_row_shows_model_and_frozen_time_with_accessible_status() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({"serverTimeMs":900000, "projectBots":[
        {"id":"g","name":"Golf","workers":[{"threadId":"w","title":"Create course artwork",
        "driverKind":"claudeAgent","model":"claude-opus-5-5","status":"interrupted",
        "timing":{"startMs":1000,"endMs":85000}}]}
    ]})).unwrap();
    s.page = Page::Project("g".into());
    let mut rt = Runtime::new(s, view, (1180., 740.), Env::new(true, 1.));
    rt.frame(0.);
    let entries = rt.elements();
    let words: Vec<_> = entries.iter().filter_map(|e| e.text.as_deref()).collect();
    assert!(words.contains(&"Opus 5.5") && words.contains(&"1:24"));
    assert!(!words.contains(&"Stopped") && !words.contains(&"Claude"));
    let row = entries.iter().find(|e| e.key.as_deref() == Some("team/w")).unwrap();
    assert!(row.label.as_deref().unwrap().contains("Stopped"));
}
