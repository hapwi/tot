use super::worker_activity::transcript;
use crate::{
    APP_FAMILIES, APP_FONTS, Page, State, poll,
    tests::{find, press, pump, settle, state},
    view,
};
use rune::{Env, Runtime};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::{Arc, atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst}},
    thread,
    time::Duration,
};

const TAIL: &str = "9007199254740991";
const GROUP: &str = "worker-details/entry/check";

fn message(id: &str, order: u64, text: &str) -> Value {
    json!({"itemId":id, "workerOrder":order, "type":if id == "request" {"user_message"} else {"assistant_message"},
        "runId":"run", "sourceThreadId":"child", "text":text})
}

fn command(id: &str, order: u64) -> Value {
    json!({"itemId":id, "workerOrder":order, "type":"command_execution", "workerProgress":true,
        "title":"Run checks", "status":"failed", "workerContext":{"preview":"cargo test --locked", "detail":"Fixture checks"},
        "runId":"run", "sourceThreadId":"child", "text":"Exit code 2"})
}

fn messages() -> Vec<Value> {
    vec![
        message("request", 10, "Check the worker transcript."),
        message("ack", 20, "I’ll check the layout at both widths."),
        message("reply", 40, "The activity now stays with the messages that surround it."),
    ]
}

fn mixed() -> Value {
    let mut items = messages();
    items.remove(0);
    items.insert(1, command("check", 30));
    json!({"items":items, "historyBefore":19})
}

fn worker(endpoint: &str, embedded: bool) -> State {
    let mut s = state(endpoint, embedded);
    s.page = Page::Worker { project:"project".into(), thread:"child".into() };
    s.catalog.project_bots[0].workers[0].run.active_run_id = Some("run".into());
    s.can_operate = true;
    s.sidebar = false;
    s.catalog_loaded = true;
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    s
}

#[test]
fn worker_inline_activity_after_readable_text_and_at_its_causal_position() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let deferred = Arc::new(AtomicUsize::new(0));
    let allow_messages = Arc::new(AtomicBool::new(false));
    let allow_activity = Arc::new(AtomicBool::new(false));
    let server = {
        let (deferred, allow_messages, allow_activity) =
            (deferred.clone(), allow_messages.clone(), allow_activity.clone());
        thread::spawn(move || {
            let mut reads = 0;
            for socket in listener.incoming() {
                let mut socket = socket.unwrap();
                let mut request = String::new();
                let mut reader = BufReader::new(&socket);
                reader.read_line(&mut request).unwrap();
                let url = reqwest::Url::parse(&format!("http://fixture{}", request.split_whitespace().nth(1).unwrap())).unwrap();
                loop {
                    request.clear();
                    if reader.read_line(&mut request).unwrap() == 0 || request == "\r\n" { break; }
                }
                let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
                if !matches!(url.path(), "/api/agent" | "/api/worker-activity") || query.get("threadId").map(String::as_str) != Some("child") {
                    write!(socket, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                    continue;
                }
                let hold = |gate: &AtomicBool| {
                    for _ in 0..1000 {
                        if gate.load(SeqCst) { return; }
                        thread::sleep(Duration::from_millis(2));
                    }
                    panic!("fixture gate was not released");
                };
                if url.path() == "/api/worker-activity" {
                    assert_eq!(query.get("itemId").map(String::as_str), Some("check"));
                    let body = json!({"detail":{"label":"Output","state":"visible","text":"error: assertion failed in worker fixture"}}).to_string();
                    write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                    continue;
                }
                let (status, body) = match (query.get("detail").map(String::as_str), query.get("beforePosition").map(String::as_str)) {
                    (Some("messages"), None) => {
                        hold(&allow_messages);
                        ("200 OK", json!({"items":messages()}))
                    }
                    (None, Some(TAIL)) if deferred.fetch_add(1, SeqCst) == 0 => {
                        hold(&allow_activity);
                        ("503 Service Unavailable", json!({"error":"Fixture activity unavailable."}))
                    }
                    (None, Some(TAIL)) => ("200 OK", mixed()),
                    (None, Some("19")) => ("200 OK", json!({"items":[command("oldest", 5), messages()[0]]})),
                    other => panic!("unexpected history request {other:?}"),
                };
                let body = body.to_string();
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                reads += 1;
                if reads == 6 { break; }
            }
        })
    };
    let open = |width, embedded| {
        let mut state = worker(&endpoint, embedded);
        state.catalog.project_bots[0].workers[0].run.status = "completed".into();
        let mut rt = Runtime::new(state, view, (width, 820.), Env::new(true, 1.));
        rt.poll = Some(poll);
        rt.state.load();
        rt.frame(0.);
        rt
    };
    let mut rt = open(820., false);
    assert!(find(&rt, "worker-history-loading").is_some());
    assert_eq!(deferred.load(SeqCst), 0);
    allow_messages.store(true, SeqCst);
    pump(&mut rt, "first readable messages", |s| s.history_loaded);
    settle(&mut rt);
    assert!(find(&rt, "entry/reply").is_some());
    assert!(find(&rt, GROUP).is_none());
    assert!(find(&rt, "worker-log-toggle").is_none());
    assert!(find(&rt, "worker-activity-tail").is_some());
    allow_activity.store(true, SeqCst);
    pump(&mut rt, "activity error", |s| s.worker_log.error.is_some());
    assert!(find(&rt, "entry/reply").is_some());
    assert!(rt.state.history_error.is_none());
    press(&mut rt, "worker-activity-tail/action");
    pump(&mut rt, "activity retry", |s| !s.worker_log.segments.is_empty());
    settle(&mut rt);
    assert!(find(&rt, "entry/ack").unwrap()[1] < find(&rt, GROUP).unwrap()[1]);
    assert!(find(&rt, GROUP).unwrap()[1] < find(&rt, "entry/reply").unwrap()[1]);
    press(&mut rt, GROUP);
    settle(&mut rt);
    assert!(find(&rt, "worker-step/check").is_some());
    press(&mut rt, "worker-step/check");
    settle(&mut rt);
    assert!(find(&rt, "worker-step-detail/check").is_some());
    pump(&mut rt, "recorded command output", |s| s.worker_log.detail("check")
        .and_then(|detail| detail.content.as_ref()).is_some());
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("error: assertion failed in worker fixture")));
    press(&mut rt, "worker-activity-before/19/action");
    pump(&mut rt, "oldest activity", |s| !s.worker_log.pending());
    assert!(find(&rt, "worker-activity-before/19/action").is_none());
    assert_eq!(transcript(&rt.state).0.iter().flat_map(|row| row.id.as_deref()).collect::<Vec<_>>(),
        ["oldest", "request", "ack", "check", "reply"]);
    drop(rt);

    let mut reloaded = open(360., true);
    assert!(find(&reloaded, GROUP).is_none());
    pump(&mut reloaded, "activity after reload", |s| !s.worker_log.segments.is_empty());
    settle(&mut reloaded);
    assert!(find(&reloaded, "entry/ack").unwrap()[1] < find(&reloaded, GROUP).unwrap()[1]);
    assert!(find(&reloaded, GROUP).unwrap()[1] < find(&reloaded, "entry/reply").unwrap()[1]);
    assert_eq!(reloaded.state.expanded_messages.len(), 0);
    assert_eq!(deferred.load(SeqCst), 3);
    server.join().unwrap();
}

#[test]
fn worker_running_step_stays_expandable_before_output() {
    let mut s = worker("http://127.0.0.1:1", false);
    s.history_loaded = true;
    let mut steps = messages();
    steps.truncate(2);
    steps.push(json!({
        "itemId":"check", "workerOrder":30, "type":"command_execution",
        "workerProgress":true, "title":"Command", "status":"running",
        "runId":"run", "sourceThreadId":"child"
    }));
    s.messages = steps.into_iter().map(|item|
        serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap()
    ).collect();
    let mut rt = Runtime::new(s, view, (820., 760.), Env::new(true, 1.));
    settle(&mut rt);
    if !rt.state.expanded_messages.contains(GROUP) { press(&mut rt, GROUP); }
    settle(&mut rt);
    assert!(find(&rt, "worker-step/check").is_some(), "a running command without output has no disclosure");
    press(&mut rt, "worker-step/check");
    settle(&mut rt);
    assert!(find(&rt, "worker-step-detail/check").is_some());
}

#[test]
fn worker_activity_live_details_recover_and_settle_without_closing() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let phase = Arc::new(AtomicUsize::new(0));
    let live_row = |stage: usize| {
        let mut item = command("check", 30);
        item["status"] = json!(if stage < 4 { "running" } else { "failed" });
        item["text"] = if stage < 4 { Value::Null } else { json!("Exit code 2") };
        item
    };
    let server = {
        let phase = phase.clone();
        thread::spawn(move || loop {
            let stage = phase.load(SeqCst);
            if stage > 6 { break; }
            let (mut socket, _) = match listener.accept() {
                Ok(socket) => socket,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                }
                Err(error) => panic!("{error}"),
            };
            let mut reader = BufReader::new(&socket);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            let url = reqwest::Url::parse(&format!("http://fixture{}", request.split_whitespace().nth(1).unwrap())).unwrap();
            loop {
                request.clear();
                if reader.read_line(&mut request).unwrap() == 0 || request == "\r\n" { break; }
            }
            let (status, body) = match (url.path(), stage) {
                ("/api/worker-activity", 2) => ("503 Service Unavailable", json!({})),
                ("/api/worker-activity", 6) => ("403 Forbidden", json!({})),
                ("/api/worker-activity", stage) if url.query_pairs().any(|(key, value)| key == "itemId" && value == "reason") => {
                    let text = if stage < 4 { "Checking row order." } else { "Confirmed the item order." };
                    ("200 OK", json!({"detail":{"label":"Provider text","state":"visible","text":text}}))
                }
                ("/api/worker-activity", stage) => {
                    assert!(url.query_pairs().any(|(key, value)| key == "itemId" && value == "check"));
                    let (state, output) = match stage {
                        0 => ("waiting", ""),
                        1 => ("visible", "running 4 checks"),
                        3 => ("visible", "check 3 of 4"),
                        _ => ("visible", "error: expected transcript order"),
                    };
                    ("200 OK", json!({"detail":{"label":"Output","state":state,"text":output,"truncated":stage == 4}}))
                }
                ("/api/agent", stage) => ("200 OK", json!({"items":[messages()[1], live_row(stage), {
                    "itemId":"reason","workerOrder":31,"type":"reasoning","title":"Reasoning summary",
                    "workerProgress":true,"runId":"run","sourceThreadId":"child",
                    "status":if stage < 4 { "running" } else { "completed" },
                    "workerContext":{"thought":"summary", "preview":if stage < 4 { "Checking row order." } else { "Confirmed the item order." }}
                }]})),
                _ => ("404 Not Found", json!({})),
            };
            let body = body.to_string();
            let _ = write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len());
        })
    };
    let mut s = worker(&endpoint, false);
    s.history_loaded = true;
    s.catalog.project_bots[0].workers[0].run.status = "running".into();
    s.messages = messages().into_iter().take(2)
        .map(|item| serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap()).collect();
    let mut rt = Runtime::new(s, view, (820., 780.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "running command", |s| !s.worker_log.segments.is_empty());
    settle(&mut rt);
    press(&mut rt, GROUP);
    press(&mut rt, "worker-step/reason");
    pump(&mut rt, "provider summary while running", |s| s.worker_log.detail("reason")
        .and_then(|detail| detail.content.as_ref())
        .is_some_and(|detail| detail.text.as_deref() == Some("Checking row order.")));
    assert!(find(&rt, "worker-step-detail/reason").is_some());
    press(&mut rt, "worker-step/check");
    assert!(find(&rt, "worker-step-detail/reason").is_some(), "opening a second step must keep the first open");
    for (stage, expected) in [(0, ""), (1, "running 4 checks"), (2, "running 4 checks"),
        (3, "check 3 of 4"), (4, "error: expected transcript order")]
    {
        phase.store(stage, SeqCst);
        pump(&mut rt, &format!("activity stage {stage}"), |s|
            s.worker_log.detail("check").is_some_and(|row| row.failed == (stage == 2) &&
                row.content.as_ref().and_then(|content| content.text.as_deref()) == Some(expected)));
        assert!(find(&rt, "worker-step-detail/check").is_some());
    }
    pump(&mut rt, "settled activity", |s| s.worker_log.detail_is_active("check", &s.messages, &s.older_messages) == Some(false));
    rt.invalidate();
    rt.frame(0.);
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Output · Partial")));
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Failed · Exit code 2")));
    pump(&mut rt, "finished provider summary", |s| s.worker_log.detail("reason")
        .and_then(|detail| detail.content.as_ref())
        .is_some_and(|detail| detail.text.as_deref() == Some("Confirmed the item order.")));
    phase.store(6, SeqCst);
    press(&mut rt, "worker-step/check");
    press(&mut rt, "worker-step/check");
    pump(&mut rt, "worker access revocation", |s| s.history_error.is_some());
    assert!(rt.state.worker_log.details.is_empty());
    phase.store(7, SeqCst);
    server.join().unwrap();
}

#[test]
#[ignore]
fn worker_inline_activity_native_snapshots() {
    let dir = std::env::var("TOT_WORKER_SNAP_DIR").unwrap();
    let render_item = |item: Value| {
        serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap()
    };
    for (name, size, embedded, theme) in [
        ("wide-dark", "820x760", false, "dark"), ("narrow-dark", "360x740", true, "dark"),
        ("wide-light", "820x760", false, "light"), ("narrow-light", "360x740", true, "light"),
    ] {
        let mut s = worker("http://127.0.0.1:1", embedded);
        s.history_loaded = true;
        s.messages = messages().into_iter().take(2).map(render_item).collect();
        let rows = [
            json!({"itemId":"check", "workerOrder":30, "type":"reasoning", "workerProgress":true,
                "title":"Reasoning summary", "status":"completed", "runId":"run", "sourceThreadId":"child",
                "workerContext":{"thought":"summary","preview":"Check the failing assertion before changing the transcript."}}),
            json!({"itemId":"search", "workerOrder":31,"type":"web_search","workerProgress":true,
                "title":"Web search","status":"completed","runId":"run","sourceThreadId":"child",
                "workerContext":{"preview":"https://doc.rust-lang.org","detail":"2 results reported"}}),
            json!({"itemId":"terminal","workerOrder":32,"type":"command_execution","workerProgress":true,
                "title":"Run checks","status":"running","runId":"run","sourceThreadId":"child",
                "workerContext":{"preview":"cargo test --locked","command":true}}),
            json!({"itemId":"error","workerOrder":33,"type":"command_execution","workerProgress":true,
                "title":"Run checks","status":"failed","text":"Exit code 101","runId":"run","sourceThreadId":"child",
                "workerContext":{"preview":"cargo test --locked worker_history","command":true}}),
        ].into_iter().map(render_item).collect();
        s.worker_log.segments.push(crate::worker_history::ActivitySegment {
            rows, older: Some(crate::host::HistoryCursor::Thread(19)),
        });
        s.worker_log.initialized = true;
        s.expanded_messages.insert(GROUP.into());
        s.worker_log.toggle_detail("terminal");
        s.worker_log.detail_mut("terminal").unwrap().content = Some(serde_json::from_value(json!({
            "inputLabel":"Command","input":"cargo test --locked",
            "label":"Output","state":"visible","text":"running 3 tests\ntest worker_activity::open_during_run ... ok\ntest worker_activity::load_earlier ... ok",
        })).unwrap());
        let spec = rune::AppSpec {
            fonts: APP_FONTS, families: APP_FAMILIES,
            ..rune::AppSpec::new("Inline activity fixture", (820., 760.), || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
            .try_run().unwrap();
    }
}
#[test]
fn worker_activity_refresh_keeps_the_open_step_and_reading_position() {
    use std::sync::mpsc;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (send, events) = mpsc::channel::<Value>();
    let phase = Arc::new(AtomicUsize::new(0));
    let row = |mut item: Value, order: u64| {
        item["position"] = json!(order);
        item
    };
    let tail = move |stage: usize| {
        let mut items = vec![row(command("check", 30), 30)];
        for i in 31..80 {
            items.push(row(message(&format!("reply-{i}"), i, &format!("Worker reply {i}")), i));
        }
        for i in 80..80 + stage as u64 {
            items.push(if i % 2 == 0 {
                row(command(&format!("event-{i}"), i), i)
            } else {
                let mut item = row(message(&format!("reply-{i}"), i, &format!("New worker reply {i}")), i);
                if i == 81 { item["type"] = json!("user_message"); }
                item
            });
        }
        json!({"historyBefore":items[stage]["position"], "items":items[stage..]})
    };
    let server = {
        let phase = phase.clone();
        thread::spawn(move || {
            let mut events = Some(events);
            for socket in listener.incoming() {
                let mut socket = socket.unwrap();
                let mut reader = BufReader::new(&socket);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let url = reqwest::Url::parse(&format!("http://fixture{}", request.split_whitespace().nth(1).unwrap())).unwrap();
                loop {
                    request.clear();
                    if reader.read_line(&mut request).unwrap() == 0 || request == "\r\n" { break; }
                }
                let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
                let stage = phase.load(SeqCst);
                if url.path() == "/stop" { break; }
                if query.contains_key("updates") && let Some(events) = events.take() {
                    let mut stream = socket.try_clone().unwrap();
                    thread::spawn(move || {
                        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n").unwrap();
                        for frame in events {
                            if writeln!(stream, "event: thread-history-v1\ndata: {frame}\n").is_err() { break; }
                        }
                    });
                    continue;
                }
                let body = match url.path() {
                    "/api/worker-activity" => json!({"detail":{"label":"Output","state":"visible","text":"Retained command output"}}),
                    "/api/agent" if query.get("beforePosition").map(String::as_str) == Some("30") => {
                        json!({"items":[row(command("old-command", 29), 29)]})
                    }
                    "/api/agent" if query.get("beforePosition").map(String::as_str) == Some(TAIL) => tail(stage),
                    _ => {
                        let _ = write!(socket, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        continue;
                    }
                }.to_string();
                write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        })
    };
    let mut s = worker(&endpoint, false);
    s.history_loaded = true;
    s.catalog.project_bots[0].workers[0].run.status = "running".into();
    s.catalog.ordered_chat_delivery = true;
    s.wake = Some(Arc::new(|| {}));
    let readable = |stage| tail(stage)["items"].as_array().unwrap().iter()
        .filter(|item| item["type"] != "command_execution").cloned().collect::<Vec<_>>();
    s.messages = readable(0).into_iter().map(|item|
        serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap()
    ).collect();
    let mut rt = Runtime::new(s, view, (820., 580.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "the worker’s activity tail", |s| s.worker_log.initialized);
    settle(&mut rt);
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    rt.wheel(x + w / 2., y + h / 2., 10_000.);
    settle(&mut rt);
    press(&mut rt, GROUP);
    press(&mut rt, "worker-step/check");
    pump(&mut rt, "open command output", |s| s.worker_log.detail("check").is_some_and(|d| d.content.is_some()));
    rt.update(|_, tx| tx.scroll_to_instant("transcript", 0., 16.));
    settle(&mut rt);
    let read_position = |rt: &Runtime<State>| {
        let visible = rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some("worker-step-detail/check"))
            .map(|e| e.visible).expect("open command detail disappeared");
        assert!(visible[3] > 0., "command detail left the viewport");
        find(rt, "worker-step/check").unwrap()[1]
    };
    let before = read_position(&rt);
    assert_eq!(rt.scroll_at_bottom("transcript"), Some(false));
    assert!(rt.state.transcript_scroll.get().unwrap().offset > 1.);
    phase.store(1, SeqCst);
    rt.state.worker_log.next_refresh = 0.;
    pump(&mut rt, "incoming activity", |s| transcript(s).0.iter().any(|m| m.id.as_deref() == Some("event-80")));
    settle(&mut rt);
    eprintln!("incoming activity: group open={}, detail shown={}, offset={:?}",
        find(&rt, "worker-step/check").is_some(), find(&rt, "worker-step-detail/check").is_some(),
        rt.state.transcript_scroll.get().map(|p| p.offset));
    assert!((read_position(&rt) - before).abs() <= 1., "new activity moved the reading position");

    press(&mut rt, "worker-activity-before/30/action");
    pump(&mut rt, "earlier activity while the command is open", |s|
        transcript(s).0.iter().any(|m| m.id.as_deref() == Some("old-command")));
    settle(&mut rt);
    let before = read_position(&rt);

    let send_messages = |stage| send.send(json!({"v":1, "sequence":stage,
        "page":{"items":readable(stage), "historyBefore":31 + stage}})).unwrap();
    phase.store(2, SeqCst);
    send_messages(2);
    pump(&mut rt, "incoming message", |s| s.messages.iter().any(|m| m.id.as_deref() == Some("reply-81")));
    settle(&mut rt);
    assert!((read_position(&rt) - before).abs() <= 1., "new message moved the reading position");
    assert_eq!(rt.scroll_at_bottom("transcript"), Some(false));
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Retained command output") && e.visible[3] > 0.));
    eprintln!("incoming message: open command stayed visible at y={}", read_position(&rt));

    press(&mut rt, "jump-latest");
    settle(&mut rt);
    assert_eq!(rt.scroll_at_bottom("transcript"), Some(true));
    rt.update(|s, _| s.unread_visit = None);
    phase.store(3, SeqCst);
    rt.state.worker_log.next_refresh = 0.;
    pump(&mut rt, "activity at the bottom", |s| transcript(s).0.iter().any(|m| m.id.as_deref() == Some("event-82")));
    settle(&mut rt);
    assert_eq!(rt.scroll_at_bottom("transcript"), Some(true));
    phase.store(4, SeqCst);
    send_messages(4);
    pump(&mut rt, "message at the bottom", |s| s.messages.iter().any(|m| m.id.as_deref() == Some("reply-83")));
    settle(&mut rt);
    assert_eq!(rt.scroll_at_bottom("transcript"), Some(true));
    assert!(find(&rt, "unread-divider").is_some());
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("New worker reply 83") && e.visible[3] > 0.));
    eprintln!("follow latest: new activity and reply stayed at the bottom");
    drop(send);
    let _ = reqwest::blocking::get(format!("{endpoint}/stop"));
    server.join().unwrap();
}

#[test]
fn worker_activity_shows_expanded_command_tool_and_thinking_details_together() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for socket in listener.incoming() {
            let mut socket = socket.unwrap();
            let mut reader = BufReader::new(&socket);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            let url = reqwest::Url::parse(&format!("http://fixture{}", request.split_whitespace().nth(1).unwrap())).unwrap();
            loop {
                request.clear();
                if reader.read_line(&mut request).unwrap() == 0 || request == "\r\n" { break; }
            }
            if url.path() == "/stop" { break; }
            let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
            let body = match (url.path(), query.get("itemId").map(String::as_str)) {
                ("/api/agent", _) => json!({"items":[
                    messages()[0],
                    {"itemId":"think-1","workerOrder":15,"type":"reasoning","workerProgress":true,
                     "title":"Thinking","status":"completed","runId":"run","sourceThreadId":"child",
                     "workerContext":{"thought":"thinking","preview":"Compare desktop and iOS activity feeds."}},
                    {"itemId":"tool-1","workerOrder":16,"type":"dynamic_tool","workerProgress":true,
                     "title":"File read","status":"completed","runId":"run","sourceThreadId":"child",
                     "workerContext":{"preview":"apps/rune/src/workspace_view/worker_activity.rs","detail":"Read"}},
                    {"itemId":"cmd-1","workerOrder":17,"type":"command_execution","workerProgress":true,
                     "title":"Git command","status":"completed","text":"Exit code 0","runId":"run","sourceThreadId":"child",
                     "workerContext":{"preview":"git show 40ca853a6 --stat; git status -sb","command":true}},
                    messages()[2],
                ]}),
                ("/api/worker-activity", Some("think-1")) => json!({"detail":{
                    "label":"Thinking","state":"visible",
                    "text":"Compare desktop and iOS activity feeds.\nVerify expanded tool and command content."
                }}),
                ("/api/worker-activity", Some("tool-1")) => json!({"detail":{
                    "inputLabel":"Input","input":"{\n  \"path\": \"apps/rune/src/workspace_view/worker_activity.rs\"\n}",
                    "label":"Output","state":"visible","text":"Showing lines 1-20 of worker_activity.rs"
                }}),
                ("/api/worker-activity", Some("cmd-1")) => json!({"detail":{
                    "inputLabel":"Command","input":"git show 40ca853a6 --stat\ngit status -sb",
                    "label":"Output","state":"visible","text":"commit 40ca853a6\n## main"
                }}),
                _ => json!({}),
            }.to_string();
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
    });

    let mut s = worker(&endpoint, false);
    s.history_loaded = true;
    s.catalog.project_bots[0].workers[0].run.status = "completed".into();
    s.messages = vec![messages()[0].clone(), messages()[2].clone()].into_iter()
        .map(|item| serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap())
        .collect();
    let mut rt = Runtime::new(s, view, (920., 840.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "historical activity", |s| s.worker_log.initialized && !s.worker_log.segments.is_empty());
    settle(&mut rt);

    let group_key = "worker-details/entry/think-1";
    press(&mut rt, group_key);
    settle(&mut rt);
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("File read · Read")));
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("apps/rune/src/workspace_view/worker_activity.rs")));

    for step in ["worker-step/think-1", "worker-step/tool-1", "worker-step/cmd-1"] {
        press(&mut rt, step);
        settle(&mut rt);
    }
    pump(&mut rt, "all three expanded details", |s| {
        ["think-1", "tool-1", "cmd-1"].iter().all(|id| s.worker_log.detail(id).and_then(|d| d.content.as_ref()).is_some())
    });
    settle(&mut rt);

    let [left, _, width, _] = find(&rt, "worker-step-detail/cmd-1").unwrap();
    let line = |value: &str| rt.elements().into_iter().find(|e| e.text.as_deref() == Some(value)).unwrap().rect;
    let [x, y, _, height] = line("git show 40ca853a6 --stat");
    let [next_x, next_y, next_width, _] = line("git status -sb");
    assert_eq!(x, next_x);
    assert!(next_y >= y + height && next_x > left && next_x + next_width < left + width);

    for expected in [
        "Compare desktop and iOS activity feeds.\nVerify expanded tool and command content.",
        "{\n  \"path\": \"apps/rune/src/workspace_view/worker_activity.rs\"\n}",
        "Showing lines 1-20 of worker_activity.rs",
        "commit 40ca853a6\n## main",
    ] {
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(expected)), "missing {expected}");
    }
    assert!(!rt.elements().iter().any(|e| matches!(e.text.as_deref(), Some("Output hidden" | "Tool payload hidden"))));
    assert!(!rt.elements().iter().any(|e| e.text.as_deref().is_some_and(|t| t.contains("Some command text hidden"))));

    rt.update(|s, _| {
        s.worker_log.detail_mut("cmd-1").unwrap().content =
            Some(serde_json::from_value(json!({"label":"Output","state":"expired"})).unwrap());
    });
    settle(&mut rt);
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Output removed by history cleanup")));
    assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("commit 40ca853a6\n## main")));

    let _ = reqwest::blocking::get(format!("{endpoint}/stop"));
    server.join().unwrap();
}
