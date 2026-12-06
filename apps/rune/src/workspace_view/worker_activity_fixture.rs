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
    pump(&mut rt, "recorded command output", |s| s.worker_log.detail.as_ref()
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
    pump(&mut rt, "provider summary while running", |s| s.worker_log.detail.as_ref()
        .and_then(|detail| detail.content.as_ref())
        .is_some_and(|detail| detail.text.as_deref() == Some("Checking row order.")));
    assert!(find(&rt, "worker-step-detail/reason").is_some());
    press(&mut rt, "worker-step/check");
    for (stage, expected) in [(0, ""), (1, "running 4 checks"), (2, "running 4 checks"),
        (3, "check 3 of 4"), (4, "error: expected transcript order")]
    {
        phase.store(stage, SeqCst);
        pump(&mut rt, &format!("activity stage {stage}"), |s|
            s.worker_log.detail.as_ref().is_some_and(|row| row.failed == (stage == 2) &&
                row.content.as_ref().and_then(|content| content.text.as_deref()) == Some(expected)));
        assert!(find(&rt, "worker-step-detail/check").is_some());
    }
    pump(&mut rt, "settled activity", |s| s.worker_log.detail_is_active(&s.messages, &s.older_messages) == Some(false));
    rt.invalidate();
    rt.frame(0.);
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Output · Partial")));
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Failed · Exit code 2")));
    press(&mut rt, "worker-step/reason");
    pump(&mut rt, "finished provider summary", |s| s.worker_log.detail.as_ref()
        .and_then(|detail| detail.content.as_ref())
        .is_some_and(|detail| detail.text.as_deref() == Some("Confirmed the item order.")));
    phase.store(6, SeqCst);
    press(&mut rt, "worker-step/check");
    pump(&mut rt, "worker access revocation", |s| s.history_error.is_some());
    assert!(rt.state.worker_log.detail.is_none());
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
        s.worker_log.detail.as_mut().unwrap().content = Some(serde_json::from_value(json!({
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
