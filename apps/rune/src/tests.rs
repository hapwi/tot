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
    let client = desktop_surfaces::DesktopClient::new(endpoint, "", "", None, None).unwrap();
    let mut state = State::new(host, client, embedded, true);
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
        assert_eq!(wait(&state.history).unwrap().messages[0].text, body);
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
    assert!(s.send());
    let main_id = s.outbox.entries(&Page::Main)[0].id.clone();
    s.outbox.clear_in_flight(&Page::Main);
    s.editor = TextEdit::new("Main next draft");
    s.open(project.clone());
    s.editor = TextEdit::new("Project draft");
    s.outbox
        .apply_result(&Page::Main, &main_id, Err("Couldn't send".into()), &s.host, None);
    assert!(s.outbox.first_error(&project).is_none());
    s.open(Page::Main);
    assert_eq!(s.editor.text, "Main next draft");
    assert_eq!(s.messages[0].text, "Last main reply");
    assert_eq!(s.outbox.first_error(&Page::Main), Some("Couldn't send"));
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
    let (_, _, _, can_answer, can_chat, can_operate) =
        record("https://client.example:8443", json!(["read"]))
            .host()
            .unwrap();
    assert!(!can_answer && !can_chat && !can_operate);
    let (_, _, _, can_answer, can_chat, can_operate) = record(
        "https://client.example",
        json!(["read", "chat:write", "approvals:answer", "agents:operate"]),
    )
    .host()
    .unwrap();
    assert!(can_answer && can_chat && can_operate);
    let (_, _, _, can_answer, can_chat, can_operate) =
        record("https://client.example", json!(["read", "chat:write"]))
            .host()
            .unwrap();
    assert!(!can_answer && can_chat && !can_operate);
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
    assert!(contains(&rt, "open-channels"));
    assert!(contains(&rt, "message"));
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
        rt.frame(1.);
    };
    tap(&mut rt, "Open channels");
    assert!(contains(&rt, "main"));
    assert!(!contains(&rt, "work-area"));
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
        ("main", "Tot chat"),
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
    assert!(rt.state.outbox.wait_in_flight(&rt.state.page).unwrap().is_ok());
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

fn find(rt: &Runtime<State>, key: &str) -> Option<[f32; 4]> {
    rt.elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some(key))
        .map(|e| e.rect)
}
fn press(rt: &mut Runtime<State>, key: &str) {
    let [x, y, w, h] = find(rt, key).unwrap_or_else(|| panic!("no {key}"));
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(0.);
}
fn settle(rt: &mut Runtime<State>) {
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
}
fn chord(c: char) -> KeyEvent {
    KeyEvent { key: Key::Command(c), mods: rune::Mods { cmd: true, ..Default::default() } }
}

#[test]
fn tot_chat_row_opens_main_and_every_project_uses_its_own_mark() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.project_bots.push(
        serde_json::from_value(json!({"id":"tot","name":"Tot","projectId":"tot-project","selfSource":true}))
            .unwrap(),
    );
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    let row = elements.iter().find(|e| e.key.as_deref() == Some("main")).unwrap();
    assert_eq!((&*row.role, row.label.as_deref()), ("button", Some("Tot chat")));
    assert!(!elements.iter().any(|e| e.text.as_deref() == Some("Main chat")));
    // Tot's own project falls back to its initial, not the Tot chat orb.
    let words: Vec<_> = elements.iter().filter_map(|e| e.text.as_deref()).collect();
    assert!(words.contains(&"T") && words.contains(&"FN"));
    press(&mut rt, "main");
    assert_eq!(rt.state.page, Page::Main);
}

#[test]
fn sidebar_toggles_by_button_and_chord_and_stays_clear_of_the_traffic_lights() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(67.);
    rt.frame(0.);
    let [x, ..] = find(&rt, "sidebar-toggle").unwrap();
    assert!(x >= 67., "toggle at {x} sits under the traffic lights");
    assert!(find(&rt, "channels").is_some());
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(rt.state.rail_hidden && find(&rt, "channels").is_none());
    let [x, ..] = find(&rt, "sidebar-toggle").unwrap();
    assert!(x >= 67.);
    rt.key(chord('b'));
    settle(&mut rt);
    assert!(!rt.state.rail_hidden && find(&rt, "channels").is_some());
    rt.key(chord('b'));
    rt.key(chord('k'));
    rt.frame(0.);
    rt.frame(0.);
    assert!(!rt.state.rail_hidden);
    assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("project-search")));
}

#[test]
fn sidebar_toggle_keeps_exact_position_across_open_closed_work_area_and_platforms() {
    let toggle_nodes = |rt: &Runtime<State>| {
        rt.elements()
            .into_iter()
            .filter(|e| e.key.as_deref() == Some("sidebar-toggle"))
            .collect::<Vec<_>>()
    };

    // Simulated macOS traffic lights (67pt): stable exact x/y across rail open/closed & Work area.
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(67.);
    settle(&mut rt);

    let initial = toggle_nodes(&rt);
    assert_eq!(initial.len(), 1, "desktop must render exactly one sidebar toggle");
    assert_eq!(initial[0].role, "button");
    assert_eq!(initial[0].label.as_deref(), Some("Hide sidebar"));
    let rect = initial[0].rect;
    assert!(rect[0] >= 67. + 8., "toggle at {} must clear macOS traffic lights with native gap", rect[0]);
    assert!(rect[2] >= 32. && rect[3] >= 28., "toggle hit target {:?} should stay comfortable", rect);

    // Close sidebar on chat.
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(rt.state.rail_hidden);
    let closed = toggle_nodes(&rt);
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].label.as_deref(), Some("Show sidebar"));
    assert_eq!(closed[0].rect, rect, "toggle must not shift when sidebar closes");

    // Open Work area with sidebar closed.
    rt.state.open_work_area();
    rt.invalidate();
    settle(&mut rt);
    let work_closed = toggle_nodes(&rt);
    assert_eq!(work_closed.len(), 1);
    assert_eq!(work_closed[0].label.as_deref(), Some("Show sidebar"));
    assert_eq!(work_closed[0].rect, rect, "toggle must not shift when Work area opens");

    // Reopen sidebar while Work area is open.
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(!rt.state.rail_hidden);
    let work_open = toggle_nodes(&rt);
    assert_eq!(work_open.len(), 1);
    assert_eq!(work_open[0].label.as_deref(), Some("Hide sidebar"));
    assert_eq!(work_open[0].rect, rect, "toggle must not shift when sidebar reopens in Work area");

    // Platforms without leading traffic lights (Linux / Windows / macOS full-screen): left-aligned & stable.
    let mut non_mac = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    non_mac.on_key = Some(on_key);
    non_mac.set_titlebar_inset(0.);
    settle(&mut non_mac);
    let open_rect = toggle_nodes(&non_mac)[0].rect;
    assert_eq!(open_rect[0], 10., "without traffic lights, toggle should align with sidebar leading edge");
    press(&mut non_mac, "sidebar-toggle");
    settle(&mut non_mac);
    assert_eq!(toggle_nodes(&non_mac)[0].rect, open_rect, "non-mac toggle must not shift when sidebar closes");

    // Narrow desktop window: single toggle at the exact same x/y across sidebar closed & open.
    let mut narrow_rt = Runtime::new(state("http://127.0.0.1:1", false), view, (495., 760.), Env::new(true, 1.));
    narrow_rt.on_key = Some(on_key);
    narrow_rt.set_titlebar_inset(67.);
    settle(&mut narrow_rt);
    let narrow_closed = toggle_nodes(&narrow_rt);
    assert_eq!(narrow_closed.len(), 1);
    assert_eq!(narrow_closed[0].label.as_deref(), Some("Show sidebar"));
    assert_eq!(narrow_closed[0].rect, rect, "narrow desktop toggle must match wide desktop x/y");
    press(&mut narrow_rt, "sidebar-toggle");
    settle(&mut narrow_rt);
    assert!(narrow_rt.state.sidebar);
    let narrow_open = toggle_nodes(&narrow_rt);
    assert_eq!(narrow_open.len(), 1);
    assert_eq!(narrow_open[0].label.as_deref(), Some("Hide sidebar"));
    assert_eq!(narrow_open[0].rect, rect, "narrow desktop toggle must not shift when sidebar opens");

    // Embedded iPhone layout must not render the desktop sidebar toggle.
    let mut phone = Runtime::new(state("http://127.0.0.1:1", true), view, (390., 844.), Env::new(true, 1.));
    settle(&mut phone);
    assert!(toggle_nodes(&phone).is_empty(), "embedded iPhone layout should not render desktop sidebar-toggle");
}

#[test]
fn sidebar_toggle_hit_edges_repeated_clicks_hover_focus_and_drag_region() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(67.);
    settle(&mut rt);

    let [x, y, w, h] = find(&rt, "sidebar-toggle").unwrap();
    let click_at = |rt: &mut Runtime<State>, px: f32, py: f32| {
        rt.pointer_move(px, py);
        rt.frame(0.);
        rt.pointer_down(px, py);
        rt.frame(0.);
        rt.pointer_up(px, py);
        settle(rt);
    };

    // Hover sets pointer cursor across the inset hit target.
    rt.pointer_move(x + 1., y + 1.);
    rt.frame(0.);
    assert_eq!(rt.cursor(), rune::Cursor::Pointer);

    // Every edge of the hit target toggles reliably and never starts a window drag.
    let edges = [
        (x + 1., y + 1.),
        (x + w - 1., y + 1.),
        (x + 1., y + h - 1.),
        (x + w - 1., y + h - 1.),
    ];
    let mut expected_hidden = false;
    for (px, py) in edges {
        click_at(&mut rt, px, py);
        expected_hidden = !expected_hidden;
        assert_eq!(rt.state.rail_hidden, expected_hidden, "edge click ({px}, {py}) must toggle sidebar");
        assert!(rt.take_titlebar_action().is_none(), "clicking sidebar-toggle must not trigger window drag");
        assert_eq!(find(&rt, "sidebar-toggle").unwrap(), [x, y, w, h]);
    }

    // Repeated close/reopen clicks at the exact same center point work every time.
    for _ in 0..4 {
        click_at(&mut rt, x + w / 2., y + h / 2.);
        expected_hidden = !expected_hidden;
        assert_eq!(rt.state.rail_hidden, expected_hidden);
        assert_eq!(find(&rt, "sidebar-toggle").unwrap(), [x, y, w, h]);
    }

    // Keyboard focus traversal reaches sidebar-toggle and activates it via Space.
    for _ in 0..20 {
        if rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("sidebar-toggle")) {
            break;
        }
        rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
        rt.frame(0.);
    }
    assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("sidebar-toggle")));
    rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Default::default() });
    settle(&mut rt);
    expected_hidden = !expected_hidden;
    assert_eq!(rt.state.rail_hidden, expected_hidden);

    // Drag area outside the toggle does not toggle the sidebar and stays draggable.
    let drag_x = x + w + 24.;
    let drag_y = y + h / 2.;
    rt.pointer_move(drag_x, drag_y);
    rt.frame(0.);
    assert_ne!(rt.cursor(), rune::Cursor::Pointer);
    rt.pointer_down(drag_x, drag_y);
    rt.frame(0.);
    rt.pointer_move(drag_x + 16., drag_y);
    rt.frame(0.);
    let drag_action = rt.take_titlebar_action();
    rt.pointer_up(drag_x + 16., drag_y);
    settle(&mut rt);
    assert_eq!(rt.state.rail_hidden, expected_hidden, "dragging chrome band must not toggle sidebar");
    assert_eq!(drag_action, Some(rune::TitlebarAction::Drag), "area outside sidebar toggle must drag window");
}

#[test]
fn escape_steps_back_from_overlays_and_workers() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.frame(0.);
    let escape = || KeyEvent { key: Key::Escape, mods: Default::default() };
    press(&mut rt, "open-flight");
    rt.key(escape());
    rt.frame(0.);
    assert!(!rt.state.in_flight);
    rt.key(escape());
    rt.frame(0.);
    assert_eq!(rt.state.page, Page::Project("project".into()));
}

#[test]
fn team_control_hovers_and_points_on_the_capsule_it_draws() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (900., 760.), Env::new(true, 1.));
    rt.frame(0.);
    let team = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("open-team")).unwrap();
    assert_eq!(team.label.as_deref(), Some("Show project team"));
    let [x, y, w, h] = team.rect;
    assert!(h <= 30., "hit target {h} is taller than the capsule");
    rt.pointer_move(x + w / 2., y + h / 2.);
    rt.frame(0.);
    assert_eq!(rt.cursor(), rune::Cursor::Pointer);
    rt.pointer_move(x + w / 2., y + h + 6.);
    rt.frame(0.);
    assert_ne!(rt.cursor(), rune::Cursor::Pointer);
}

#[test]
fn sent_message_shows_at_once_retries_under_its_id_and_yields_to_history() {
    let mut s = state("http://127.0.0.1:1", false);
    s.editor = TextEdit::new("Ship it");
    assert!(s.send());
    assert_eq!(s.editor.text, "");
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    assert!(find(&rt, "outgoing").is_some());
    rt.state.outbox.clear_in_flight(&Page::Main);
    rt.state.outbox.apply_result(
        &Page::Main,
        &id,
        Err("Couldn't send".into()),
        &rt.state.host.clone(),
        None,
    );
    rt.invalidate();
    rt.frame(0.);
    assert!(find(&rt, "retry-send").is_some());
    assert!(rt.state.retry());
    assert_eq!(rt.state.outbox.entries(&Page::Main)[0].id, id);
    rt.state.outbox.clear_in_flight(&Page::Main);
    // Polled history without the message keeps it in place; the host's copy replaces it.
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert!(rt.state.outbox.has_entries(&Page::Main));
    rt.state.messages = serde_json::from_value(json!([{"role":"user","text":"Ship it","id":id}])).unwrap();
    rt.state.reconcile();
    assert!(rt.state.outbox.is_empty());
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "outgoing").is_none() && find(&rt, &format!("entry/{id}")).is_some());
}

#[test]
fn jump_to_latest_shows_only_while_scrolled_up() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (0..40)
        .map(|i| serde_json::from_value(json!({"role":"assistant","text":format!("Reply {i}\n\nwith a second paragraph")})).unwrap())
        .collect();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    for _ in 0..3 {
        rt.frame(0.);
    }
    assert!(find(&rt, "jump-latest").is_none());
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..10 {
        rt.wheel(x + w / 2., y + h / 2., 200.);
        rt.frame(1. / 60.);
    }
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(rt.state.away_from_latest && find(&rt, "jump-latest").is_some());
    press(&mut rt, "jump-latest");
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    assert!(!rt.state.away_from_latest && find(&rt, "jump-latest").is_none());
}

fn reply(id: &str) -> Message {
    serde_json::from_value(json!({"role":"assistant","id":id,"text":format!("Reply {id}\n\nwith a second paragraph")})).unwrap()
}

#[test]
fn load_earlier_prepends_in_place_and_live_refresh_keeps_the_pages_joined() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (10..40).map(|i| reply(&format!("m{i}"))).collect();
    s.older = Some(HistoryCursor::Main("cursor".into()));
    let mut rt = Runtime::new(s, view, (1180., 600.), Env::new(true, 1.));
    // A key press hands the test a Tx, as the app's poll gets one.
    rt.on_key = Some(|s, _, tx| poll(s, 0., tx));
    settle(&mut rt);
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..40 {
        rt.wheel(x + w / 2., y + h / 2., 400.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    assert!(find(&rt, "load-earlier").is_some_and(|r| r[1] >= y && r[1] < y + 60.), "not at the top");
    let before = find(&rt, "entry/m10").unwrap()[1];
    rt.state.earlier.request((), |_| {
        Ok(HistoryPage { messages: (0..10).map(|i| reply(&format!("m{i}"))).collect(), older: None })
    });
    let start = Instant::now();
    while rt.state.older_messages.is_empty() {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    assert!(find(&rt, "entry/m0").is_some() && find(&rt, "load-earlier").is_none());
    let after = find(&rt, "entry/m10").unwrap()[1];
    assert!((after - before).abs() <= 2., "first message moved from {before} to {after}");
    // The recent window slides forward; the shown conversation stays continuous.
    rt.state.recent_loaded(HistoryPage { messages: (11..41).map(|i| reply(&format!("m{i}"))).collect(), older: None });
    let ids: Vec<_> = rt.state.older_messages.iter().chain(&rt.state.messages).filter_map(|m| m.id.clone()).collect();
    assert_eq!(ids, (0..41).map(|i| format!("m{i}")).collect::<Vec<_>>());
}

#[test]
fn handoff_disclosure_flips_in_place_and_keeps_its_focus() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.messages = vec![serde_json::from_value(json!({"role":"agent","id":"h1","senderThreadId":"bot-thread",
        "text":"Line\n".repeat(20)})).unwrap()];
    let mut rt = Runtime::new(s, view, (1180., 700.), Env::new(true, 1.));
    settle(&mut rt);
    let more = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("more/h1")).unwrap();
    assert_eq!(more.label.as_deref(), Some("Show full message"));
    let top = find(&rt, "entry/h1").unwrap()[1];
    press(&mut rt, "more/h1");
    settle(&mut rt);
    assert!(rt.state.expanded_messages.contains("h1"));
    let more = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("more/h1")).unwrap();
    assert_eq!(more.label.as_deref(), Some("Show less"));
    assert!(more.focused);
    assert!((find(&rt, "entry/h1").unwrap()[1] - top).abs() <= 1.);
}

fn overlaps(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

#[test]
fn narrow_mac_window_keeps_every_control_clear_of_the_traffic_lights() {
    // Close, minimise and zoom at (7, 6), 14pt on a 23pt pitch.
    let lights = [0., 0., 67. + 4., 6. + 14. + 4.];
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (495., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(67.);
    let check = |rt: &Runtime<State>, scene: &str| {
        for e in rt.elements() {
            if e.role == "button" {
                assert!(!overlaps(e.rect, lights), "{scene}: {:?} {:?} under the lights", e.key, e.rect);
            }
        }
    };
    settle(&mut rt);
    check(&rt, "project");
    press(&mut rt, "open-channels");
    settle(&mut rt);
    assert!(rt.state.sidebar);
    check(&rt, "channels");
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.sidebar);
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    press(&mut rt, "open-flight");
    settle(&mut rt);
    assert!(rt.state.in_flight);
    check(&rt, "in flight");
}

fn timed(mut s: State) -> State {
    s.catalog.server_time_ms = 900_000;
    let worker = &mut s.catalog.project_bots[0].workers[0];
    worker.title = "Act as the implementation sub-agent for this task.\n\nRebuild the native chat header so very long worker titles wrap cleanly".into();
    worker.run.timing = serde_json::from_value(json!({"startMs":1000,"endMs":85000})).unwrap();
    s
}

#[test]
fn worker_header_wraps_its_title_beside_a_reserved_team_control() {
    for width in [390., 480., 720., 1180.] {
        let mut s = timed(state("http://127.0.0.1:1", false));
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.messages = vec![reply("first")];
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let title = find(&rt, "conversation-title").unwrap();
        let heading = find(&rt, "conversation-heading").unwrap();
        if let Some(team) = find(&rt, "open-team") {
            assert!(!overlaps(title, team), "{width}: title runs under Team");
            assert!(team[3] >= 28. && team[0] + team[2] <= heading[0] + heading[2] + 0.5);
        }
        let words: Vec<_> = rt.elements().into_iter().filter_map(|e| e.text).collect();
        // The role chip is the first thing to go when the column is tight.
        assert_eq!(words.iter().any(|w| w == "Implementation sub-agent"), width >= 1180., "{width}: role chip");
        let first = find(&rt, "entry/first").unwrap();
        assert!(heading[1] + heading[3] <= first[1], "{width}: header overlaps the transcript");
    }
}

#[test]
fn in_flight_columns_line_up_with_timers_before_the_state() {
    for width in [390., 480., 720., 1180.] {
        let s = timed(state("http://127.0.0.1:1", false));
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        rt.state.in_flight = true;
        settle(&mut rt);
        let heading = find(&rt, "flight-heading").unwrap();
        let lead = find(&rt, "flight-project/project").unwrap();
        let worker = find(&rt, "worker/child").unwrap();
        let group = find(&rt, "flight-group/project").unwrap();
        assert!((heading[0] + 12. - (lead[0] + 8.)).abs() <= 1., "{width}: heading {heading:?} lead {lead:?}");
        assert!((lead[0] - worker[0]).abs() <= 0.5 && (lead[2] - worker[2]).abs() <= 0.5, "{width}");
        let time = find(&rt, "elapsed/child").unwrap();
        assert!(time[0] + time[2] <= worker[0] + worker[2] - 8., "{width}: timer past the row");
        assert!(group[0] >= 0. && group[0] + group[2] <= width, "{width}: group off screen");
        let row = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("worker/child")).unwrap();
        assert!(row.label.unwrap().contains("1:24"));
    }
}

#[test]
fn needing_a_response_is_an_icon_with_its_name_kept_for_assistive_tech() {
    for page in [Page::Project("project".into()), Page::Worker { project: "project".into(), thread: "child".into() }] {
        let mut s = state("http://127.0.0.1:1", false);
        let run = &mut s.catalog.project_bots[0].workers[0].run;
        run.status = "waiting".into();
        run.attention = Some("question".into());
        s.page = page.clone();
        let mut rt = Runtime::new(s, view, (1280., 760.), Env::new(true, 1.));
        settle(&mut rt);
        for in_flight in [false, true] {
            rt.state.in_flight = in_flight;
            rt.invalidate();
            settle(&mut rt);
            let elements = rt.elements();
            let attention = ["Needs your response", "Approval needed"];
            assert!(
                !elements.iter().any(|e| e.text.as_deref().is_some_and(|t| attention.contains(&t))),
                "{page:?} in_flight={in_flight}: visible attention text"
            );
            let key = if in_flight { "worker/child" } else { "team/child" };
            if let Some(row) = elements.iter().find(|e| e.key.as_deref() == Some(key)) {
                let label = row.label.as_deref().unwrap();
                assert!(attention.iter().any(|a| label.contains(a)), "{label}");
            }
        }
    }
}

#[test]
fn work_area_opens_natively_by_row_and_chord_and_escape_returns() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    settle(&mut rt);
    press(&mut rt, "work-area");
    settle(&mut rt);
    assert!(rt.state.work_area && find(&rt, "work-area-page").is_some() && find(&rt, "browser").is_some());
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.work_area && find(&rt, "message").is_some());
    rt.key(chord('e'));
    settle(&mut rt);
    assert!(rt.state.work_area);
    press(&mut rt, "main");
    assert!(!rt.state.work_area);
}

#[test]
fn enter_and_click_display_and_dispatch_immediately_against_delayed_host_without_losing_bubbles() {
    use std::io::Read;
    use std::sync::{Arc, Mutex, mpsc};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (seen_tx, seen_rx) = mpsc::channel::<(String, String)>();
    let (gate_tx, gate_rx) = mpsc::channel::<()>();
    let gate_rx = Arc::new(Mutex::new(gate_rx));
    let gate_for_server = gate_rx.clone();

    let server = thread::spawn(move || {
        let mut posts = 0usize;
        while posts < 2 {
            let (mut conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut len = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            if first.starts_with("POST /api/message ") {
                let payload: Value = serde_json::from_slice(&body).unwrap();
                seen_tx
                    .send((
                        payload["id"].as_str().unwrap().to_owned(),
                        payload["text"].as_str().unwrap().to_owned(),
                    ))
                    .unwrap();
                // Hold the response until the test releases this delayed host gate.
                gate_for_server.lock().unwrap().recv().unwrap();
                posts += 1;
                let reply = r#"{"ok":true}"#;
                write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            } else {
                // Delayed/stale history returns empty so we also verify no bubbles are dropped.
                let reply = r#"{"messages":[]}"#;
                write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        }
    });

    let s = state(&endpoint, false);
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(|s, ev, tx| {
        if ev.key == Key::Pause {
            return poll(s, 0., tx);
        }
        on_key(s, ev, tx)
    });
    settle(&mut rt);

    // 1. Focus composer, type via real key event, and submit via Enter while host is delayed.
    press(&mut rt, "message");
    assert!(
        rt.elements()
            .iter()
            .any(|e| e.focused && e.key.as_deref() == Some("message")),
        "composer input did not take focus"
    );
    rt.key(KeyEvent { key: Key::Text("First via Enter".into()), mods: Default::default() });
    rt.frame(0.);
    assert_eq!(rt.state.editor.text, "First via Enter");
    rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
    rt.frame(0.);

    // Immediate display AND immediate dispatch before the delayed host replies!
    assert_eq!(rt.state.editor.text, "");
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 1);
    let id1 = rt.state.outbox.entries(&Page::Main)[0].id.clone();
    assert!(find(&rt, &format!("outgoing/{id1}")).is_some());
    let (got_id1, got_text1) = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!((got_id1, got_text1), (id1.clone(), "First via Enter".to_owned()));

    // 2. While first is STILL in flight, send second message via clicking Send button.
    rt.state.editor = TextEdit::new("Second via Click");
    rt.invalidate();
    rt.frame(0.);
    press(&mut rt, "send-button");
    assert_eq!(rt.state.editor.text, "");
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 2);
    let id2 = rt.state.outbox.entries(&Page::Main)[1].id.clone();
    let r1 = find(&rt, &format!("outgoing/{id1}")).unwrap();
    let r2 = find(&rt, &format!("outgoing/{id2}")).unwrap();
    assert!(r1[1] < r2[1], "FIFO visual order broken: {r1:?} vs {r2:?}");

    // 3. Release first delayed response; second dispatches immediately in strict FIFO order.
    gate_tx.send(()).unwrap();
    let start = Instant::now();
    while rt.state.outbox.entries(&Page::Main)[0].is_sending() {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(5));
    }
    let (got_id2, got_text2) = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!((got_id2, got_text2), (id2.clone(), "Second via Click".to_owned()));

    // Delayed/empty history arrives after M1 acked and while M2 is in flight: NO bubble lost!
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 2);

    // Release second delayed response.
    gate_tx.send(()).unwrap();
    let start = Instant::now();
    while rt.state.outbox.is_sending(&Page::Main) {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(5));
    }

    // Even after both are confirmed, empty history keeps both bubbles visible until history has them.
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 2);

    // Once history includes both, bubbles yield cleanly with zero duplicates.
    rt.state.messages = serde_json::from_value(json!([
        {"role":"user","text":"First via Enter","id":id1},
        {"role":"user","text":"Second via Click","id":id2}
    ]))
    .unwrap();
    rt.state.reconcile();
    assert!(rt.state.outbox.is_empty());
    server.join().unwrap();
}

#[test]
fn sidebar_spinners_align_and_pending_paused_stopped_never_show_working() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"run","name":"Running Project","threadId":"t-run","working":true},
            {"id":"pend","name":"Pending Project","threadId":"t-pend","working":false,"queued":true,
                "workers":[{"threadId":"w-pend","title":"Queued work","status":"pending"}]},
            {"id":"pause","name":"Paused Project","threadId":"t-pause","working":false,
                "workers":[{"threadId":"w-pause","title":"Paused work","status":"running","paused":true}]},
            {"id":"stop","name":"Stopped Project","threadId":"t-stop","working":false,
                "workers":[{"threadId":"w-stop","title":"Stopped work","status":"stopped"}]},
            {"id":"idle","name":"Idle Project","threadId":"t-idle","working":false}
        ]
    }))
    .unwrap();
    s.page = Page::Project("run".into());

    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);

    // Every sidebar row has a fixed-width aligned trailing status slot on the exact same x column.
    let slots: Vec<[f32; 4]> = ["run", "pend", "pause", "stop", "idle"]
        .into_iter()
        .map(|id| find(&rt, &format!("sidebar-status/{id}")).unwrap())
        .collect();
    for slot in &slots {
        assert!((slot[0] - slots[0][0]).abs() <= 0.5, "misaligned slot {slot:?} vs {:?}", slots[0]);
        assert!((slot[2] - 16.).abs() <= 0.5, "slot width drift {slot:?}");
    }

    // Active running project thread shows the accessible working shimmer row.
    let indicator = rt
        .elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some("working-indicator"))
        .expect("working-indicator missing on active running thread");
    assert_eq!(indicator.role, "status");
    assert!(indicator.label.as_deref().unwrap_or("").contains("Working"));

    // Pending, paused, stopped, and idle threads NEVER show working-indicator.
    for page in [
        Page::Project("pend".into()),
        Page::Worker { project: "pend".into(), thread: "w-pend".into() },
        Page::Project("pause".into()),
        Page::Worker { project: "pause".into(), thread: "w-pause".into() },
        Page::Project("stop".into()),
        Page::Worker { project: "stop".into(), thread: "w-stop".into() },
        Page::Project("idle".into()),
    ] {
        rt.state.page = page.clone();
        rt.invalidate();
        settle(&mut rt);
        assert!(
            find(&rt, "working-indicator").is_none(),
            "{page:?} must never show working-indicator"
        );
    }

    // Main thread shows working-indicator only when coordinator session is actually running.
    rt.state.page = Page::Main;
    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "paused".into(),
        ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none());

    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "running".into(),
        ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_some());
}

#[test]
fn embedded_iphone_opens_tot_chat_with_history_send_safe_areas_and_theme() {
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", socket.local_addr().unwrap());
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let Ok((mut stream, _)) = socket.accept() else {
                break;
            };
            let mut first = String::new();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            if reader.read_line(&mut first).is_err() {
                break;
            }
            let mut content_length = 0usize;
            for line in std::io::Read::by_ref(&mut reader).lines() {
                let line = line.unwrap_or_default();
                if line.is_empty() {
                    break;
                }
                if let Some(val) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    content_length = val.trim().parse().unwrap_or(0);
                }
            }
            if content_length > 0 {
                let mut buf = vec![0u8; content_length];
                let _ = std::io::Read::read_exact(&mut reader, &mut buf);
            }
            let path = first.split_whitespace().nth(1).unwrap_or("");
            let body = match path {
                "/api/messages?limit=50" => json!({
                    "messages": [{"id":"m1","role":"assistant","text":"Hello from Tot"}],
                    "hasMore": false
                })
                .to_string(),
                "/api/messages" => json!({"ok": true}).to_string(),
                "/api/state?messages=0" => json!({
                    "preferences": {
                        "theme": "dark",
                        "lightPalette": "tot-bot",
                        "darkPalette": "t3-code",
                        "motion": true
                    }
                })
                .to_string(),
                "/api/profile/name" => json!({"name": "Owner"}).to_string(),
                _ => json!({}).to_string(),
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });

    let mut s = state(&endpoint, true);
    assert_eq!(s.page, Page::Main);
    assert!(!s.sidebar, "Embedded iPhone should open directly in Tot chat");
    assert!(s.target() == History::Main, "Embedded Page::Main must load main history");

    s.load();
    s.surfaces.startup_load();
    let mut rt = Runtime::new(s, view, (390., 844.), Env::default());
    rt.poll = Some(poll);
    rt.set_safe_area([59., 0., 34., 0.]);
    let deadline = Instant::now() + Duration::from_secs(3);
    while (rt.state.messages.is_empty()
        || rt.state.surfaces.appearance().host().palettes.dark != "t3-code")
        && Instant::now() < deadline
    {
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(10));
    }
    settle(&mut rt);

    assert_eq!(rt.state.messages.len(), 1);
    assert_eq!(rt.state.messages[0].text, "Hello from Tot");
    assert_eq!(rt.state.surfaces.appearance().host().palettes.dark, "t3-code");

    // Embedded Tot chat exposes Channels navigation, transcript and composer inside iPhone safe areas.
    let [_, channels_y, _, _] = find(&rt, "open-channels").expect("open-channels button");
    assert!(channels_y >= 59., "open-channels must sit below the top safe area (y={channels_y})");
    let [_, composer_y, _, composer_h] = find(&rt, "composer").expect("main chat composer");
    assert!(
        composer_y + composer_h <= 844. - 34.,
        "composer must stay above the bottom home-indicator safe area"
    );
    assert!(find(&rt, "message").is_some());
    assert!(find(&rt, "send-button").is_some());

    // Keyboard inset lifts the composer above the software keyboard.
    rt.set_keyboard_inset(310.);
    rt.invalidate();
    settle(&mut rt);
    let [_, kb_composer_y, _, kb_composer_h] = find(&rt, "composer").expect("composer with keyboard");
    assert!(
        kb_composer_y + kb_composer_h <= 844. - 310.,
        "composer must stay above the keyboard inset"
    );

    // Sending from embedded Page::Main enqueues immediately in the outbox.
    rt.state.editor = TextEdit::new("Hello from iPhone Rune");
    assert!(rt.state.send());
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 1);

    // Opening Channels shows a clickable Tot chat ("main") row clear of the top-right native menu,
    // and tapping it or calling back() returns to Tot chat.
    press(&mut rt, "open-channels");
    settle(&mut rt);
    assert!(rt.state.sidebar);
    assert!(find(&rt, "brand").is_none());
    let [main_x, _, main_w, _] = find(&rt, "main").expect("clickable Tot chat row in embedded sidebar");
    assert!(
        main_x + main_w <= 390. - 56.,
        "Tot chat row should stay clear of the top-right native menu button"
    );
    assert!(rt.state.back());
    assert!(!rt.state.sidebar);
    rt.invalidate();
    settle(&mut rt);

    press(&mut rt, "open-channels");
    settle(&mut rt);
    press(&mut rt, "main");
    settle(&mut rt);
    assert!(!rt.state.sidebar);
    assert_eq!(rt.state.page, Page::Main);

    drop(rt);
    let _ = server.join();
}
