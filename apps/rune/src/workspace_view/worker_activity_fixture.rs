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
                if url.path() != "/api/agent" || query.get("threadId").map(String::as_str) != Some("child") {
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
        let mut rt = Runtime::new(worker(&endpoint, embedded), view, (width, 820.), Env::new(true, 1.));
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
    let stop = find(&rt, "stop-turn").unwrap();
    let team = find(&rt, "open-team").unwrap();
    assert!((stop[1] + stop[3] / 2. - team[1] - team[3] / 2.).abs() < 1.);
    assert!(find(&rt, "entry/ack").unwrap()[1] < find(&rt, GROUP).unwrap()[1]);
    assert!(find(&rt, GROUP).unwrap()[1] < find(&rt, "entry/reply").unwrap()[1]);
    press(&mut rt, GROUP);
    settle(&mut rt);
    assert!(find(&rt, "worker-step/check").is_some());
    press(&mut rt, "worker-step/check");
    settle(&mut rt);
    assert!(find(&rt, "worker-step-detail/check").is_some());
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
#[ignore]
fn worker_inline_activity_native_snapshots() {
    let dir = std::env::var("TOT_WORKER_SNAP_DIR").unwrap();
    let render_item = |item: Value| {
        serde_json::from_value::<crate::transcript::ThreadItem>(item).unwrap().present(false).unwrap()
    };
    for (name, size, embedded) in [("wide", "820x760", false), ("narrow", "360x740", true)] {
        let mut s = worker("http://127.0.0.1:1", embedded);
        s.history_loaded = true;
        s.messages = messages().into_iter().map(render_item).collect();
        let rows = mixed()["items"].as_array().unwrap().iter().cloned().map(render_item).collect();
        s.worker_log.segments.push(crate::worker_history::ActivitySegment {
            rows, older: Some(crate::host::HistoryCursor::Thread(19)),
        });
        s.worker_log.initialized = true;
        s.expanded_messages.insert(GROUP.into());
        let spec = rune::AppSpec {
            fonts: APP_FONTS, families: APP_FAMILIES,
            ..rune::AppSpec::new("Inline activity fixture", (820., 760.), || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &out, "--size", size, "--theme", "dark", "--settle"].map(String::from))
            .try_run().unwrap();
    }
}
