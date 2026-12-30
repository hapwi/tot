use crate::{
    appearance::ThemeColors,
    browser::Browser,
    host::{Catalog, Connection, Host},
    work_area::{
        ChangesScope, PickerKind, ProjectSubView, WorkAreaState, WorkTabKind, view as work_area_view,
    },
    work_area_client::{SimulatorSource, WorkAreaClient},
};
use rune::{Env, Key, KeyEvent, Mods, Runtime, Tx};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// 1x1 valid RGBA PNG for disposable screenshot / image preview fixtures.
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0xF8, 0xCF, 0xC0, 0xF0,
    0x1F, 0x00, 0x05, 0x00, 0x01, 0xFF, 0x89, 0x99, 0x3D, 0x1D, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

struct MockWorkbenchServer {
    endpoint: String,
    context_reads: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockWorkbenchServer {
    fn start(simulator_supported: bool) -> Self {
        Self::start_with_bridge(simulator_supported, false)
    }

    fn start_with_bridge(simulator_supported: bool, native_simulator: bool) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind disposable mock server");
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let context_reads = Arc::new(AtomicUsize::new(0));
        let reads = context_reads.clone();

        let handle = thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }
                        let mut content_length = 0;
                        let mut request_guard = false;
                        loop {
                            let mut line = String::new();
                            if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                                break;
                            }
                            if let Some((header, value)) = line.split_once(':') {
                                if header.eq_ignore_ascii_case("content-length") {
                                    content_length = value.trim().parse::<usize>().unwrap_or(0).min(16384);
                                } else if header.eq_ignore_ascii_case("x-tot-request") {
                                    request_guard = value.trim() == "1";
                                }
                            }
                        }
                        let mut input = vec![0; content_length];
                        if reader.read_exact(&mut input).is_err() { continue; }
                        let input = serde_json::from_slice(&input).unwrap_or_default();
                        let mut parts = request_line.split_whitespace();
                        let method = parts.next().unwrap_or("GET");
                        let target = parts.next().unwrap_or("/");
                        if target.contains("view=context") {
                            reads.fetch_add(1, Ordering::Relaxed);
                        }
                        let (status, content_type, body): (&str, &str, Vec<u8>) =
                            route_mock(method, target, simulator_supported, native_simulator, &input, request_guard);
                        let header = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = stream.write_all(header.as_bytes());
                        let _ = stream.write_all(&body);
                        let _ = stream.flush();
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            endpoint: format!("http://{addr}/"),
            context_reads,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for MockWorkbenchServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn route_mock(method: &str, target: &str, simulator_supported: bool, native_simulator: bool, input: &serde_json::Value, request_guard: bool) -> (&'static str, &'static str, Vec<u8>) {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let json_ok = |val: serde_json::Value| ("200 OK", "application/json", val.to_string().into_bytes());
    match (method, path) {
        ("GET", "/api/messages" | "/api/agent") if query.contains("view=context") =>
            json_ok(json!({"used": if path == "/api/messages" { 70 } else { 34 },
                           "limit":100, "turns":[], "categories":[]})),
        ("GET", "/api/terminals") if query == "threadId=delegated-worker&terminalId=worker-preview" =>
            json_ok(json!({"status":"running","exitCode":null,"output":"Worker server listening"})),
        ("GET", "/api/terminals") if query.is_empty() => json_ok(json!({
            "canStop": true,
            "terminals": [{
                "threadId":"delegated-worker", "terminalId":"worker-preview", "name":"Web preview",
                "owner":"Build demo", "cwd":"/tmp/worktree-demo", "status":"running"
            }]
        })),
        ("GET", "/api/workbench/capabilities") => json_ok(json!({
            "files": "local-read-only",
            "changes": "local-read-only",
            "pullRequests": true,
            "preview": "desktop-only",
            "limits": "Read-only fixture",
            "authorizedProjectIds": ["proj-demo", "proj-second"]
        })),
        ("GET", "/api/projects") => json_ok(json!({
            "ready": true,
            "projects": [
                { "id": "proj-demo", "title": "Demo App", "workspaceRoot": "/tmp/disposable-demo" },
                { "id": "proj-second", "title": "Second Repo", "workspaceRoot": "/tmp/disposable-second" }
            ]
        })),
        ("GET", "/api/workbench/brief") => json_ok(json!({
            "projectId": if query.contains("proj-second") { "proj-second" } else { "proj-demo" },
            "title": "Demo App",
            "direction": [{"key":"release","value":"Keep review local","updatedAt":"2026-12-01T02:00:00Z","fromUser":true}],
            "goals": [{"title":"Improve the header", "stage":"local-review","next":["Review the new header"]}],
            "suggestions": ["Review the new header"]
        })),
        ("GET", "/api/workbench/live-pages") => json_ok(json!([
            {"projectId":"proj-demo","name":"Native dev server","url":"http://localhost:5555/"}
        ])),
        ("GET", "/api/workbench/github/pull-requests") => json_ok(json!({
            "repository": "tot-fixture/demo",
            "pullRequests": if query.contains("state=merged") || query.contains("search=absent") {
                vec![]
            } else {
                vec![fixture_pr("open")]
            },
            "hasMore": false
        })),
        ("GET", "/api/workbench/github/pull-request") if query.contains("number=17") =>
            json_ok(fixture_pr("open")),
        ("GET", "/api/workbench/github/pull-request/diff") if query.contains("number=17") =>
            json_ok(json!({"patch":"diff --git a/src/lib.rs b/src/lib.rs
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -1 +1 @@
-old
+new
"})),
        ("POST", "/api/workbench/github/pull-request/action") if request_guard
            && input["projectId"] == "proj-demo" && input["number"] == 17 =>
        {
            if input["action"] == "comment" && input["body"] == "Verified locally" {
                let mut detail = fixture_pr("open");
                detail["timeline"][0]["body"] = json!("Verified locally");
                json_ok(detail)
            } else if input["action"] == "merge" && input["method"] == "squash"
                && input["headSha"] == FIXTURE_HEAD
            {
                json_ok(fixture_pr("merged"))
            } else {
                ("400 Bad Request", "application/json", br#"{"error":"Unexpected fixture action"}"#.to_vec())
            }
        }
        ("GET", "/api/workbench/targets") => json_ok(json!({
            "targets": [
                { "id": "checkout", "kind": "checkout", "title": "Project checkout", "branch": "main", "baseRef": "origin/main" },
                { "id": "thread:thr-worker-1", "kind": "thread", "title": "Fix header", "branch": "fix/header", "baseRef": "origin/main", "threadId": "thr-worker-1" }
            ],
            "truncated": false
        })),
        ("GET", "/api/workbench/files") => {
            if query.contains("path=src") {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "path": "src",
                    "entries": [
                        { "name": "lib.rs", "path": "src/lib.rs", "kind": "file" }
                    ],
                    "truncated": false
                }))
            } else {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "path": "",
                    "entries": [
                        { "name": "src", "path": "src", "kind": "directory" },
                        { "name": "README.md", "path": "README.md", "kind": "file" },
                        { "name": "CHANGELOG.md", "path": "CHANGELOG.md", "kind": "file" }
                    ],
                    "truncated": false
                }))
            }
        }
        ("GET", "/api/workbench/file") => {
            if query.contains("CHANGELOG.md") {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "path": "CHANGELOG.md",
                    "kind": "text",
                    "sizeBytes": 42,
                    "truncated": false,
                    "text": "# Changelog\n\n## Unreleased\n- Restored native project tools.\n",
                    "lineCount": 4
                }))
            } else {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "path": "src/lib.rs",
                    "kind": "text",
                    "sizeBytes": 36,
                    "truncated": false,
                    "text": "pub fn greet() -> &'static str {\n    \"hello\"\n}\n",
                    "lineCount": 3
                }))
            }
        }
        ("GET", "/api/workbench/changes") => {
            if query.contains("path=src%2Flib.rs") || query.contains("path=src/lib.rs") {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "target": "checkout",
                    "scope": if query.contains("scope=branch") { "branch" } else { "working-tree" },
                    "branch": "fix/header",
                    "baseRef": "origin/main",
                    "files": [
                        { "path": "src/lib.rs", "status": "modified", "additions": 2, "deletions": 1 }
                    ],
                    "truncated": false,
                    "diff": "@@ -1,3 +1,4 @@\n-pub fn greet() -> &'static str {\n+pub fn greet_user() -> &'static str {\n     \"hello\"\n }\n",
                    "binary": false
                }))
            } else {
                json_ok(json!({
                    "projectId": "proj-demo",
                    "target": "checkout",
                    "scope": if query.contains("scope=branch") { "branch" } else { "working-tree" },
                    "branch": "fix/header",
                    "baseRef": "origin/main",
                    "files": [
                        { "path": "src/lib.rs", "status": "modified", "additions": 2, "deletions": 1 }
                    ],
                    "truncated": false
                }))
            }
        }
        ("GET", "/api/workbench/changelogs") => json_ok(json!({
            "projectId": "proj-demo",
            "files": ["CHANGELOG.md"],
            "truncated": false
        })),
        ("GET", "/api/workbench/servers") => json_ok(json!({
            "servers": [
                { "url": "http://127.0.0.1:5173/", "port": 5173, "title": "Web preview :5173" }
            ],
            "incomplete": false
        })),
        ("GET", "/api/workbench/simulator") if native_simulator => json_ok(json!({
            "devices":[{"hostId":"mac-fixture","id":"sim-fixture","platform":"ios","physical":false,
                "name":"iPhone fixture","version":"18.3","booted":true}],
            "hosts":[{"id":"mac-fixture","label":"Fixture Mac"}],
            "hostStatus":"ready", "canControl":true, "agentAccessEnabled":false
        })),
        ("POST", "/api/workbench/simulator") if native_simulator && request_guard
            && input["action"] == "open" && input["hostId"] == "mac-fixture"
            && input["deviceId"] == "sim-fixture" => json_ok(json!({ "sessionId":"fixture-live-session" })),
        ("POST", "/api/workbench/simulator") if native_simulator && request_guard
            && input["sessionId"] == "fixture-live-session" && input["action"] == "input"
            && input["type"] == "home" => json_ok(json!({ "accepted":true })),
        ("POST", "/api/workbench/simulator") if native_simulator && request_guard
            && input["sessionId"] == "fixture-live-session" && input["action"] == "close" =>
                json_ok(json!({ "closed":true })),
        ("GET", "/api/workbench/simulator/media") if native_simulator
            && query.contains("sessionId=fixture-live-session") && query.contains("kind=stream") => {
            let mut multipart = format!("--frame\r\nContent-Type: image/png\r\nContent-Length: {}\r\n\r\n", TINY_PNG.len()).into_bytes();
            multipart.extend_from_slice(TINY_PNG);
            multipart.extend_from_slice(b"\r\n");
            ("200 OK", "multipart/x-mixed-replace; boundary=frame", multipart)
        }
        ("GET", "/api/workbench/simulator/media") if native_simulator
            && query.contains("sessionId=fixture-live-session") && query.contains("kind=screenshot") =>
                ("200 OK", "image/png", TINY_PNG.to_vec()),
        ("GET", "/api/device-hub/api/devices") if simulator_supported => json_ok(json!({
            "devices": [
                {
                    "id": "SIM-IPHONE-16",
                    "hostId": "mac-studio",
                    "name": "iPhone 16 Pro",
                    "platform": "ios",
                    "physical": false,
                    "osVersion": "iOS 18.2",
                    "state": "Booted"
                }
            ]
        })),
        ("POST", "/api/device-hub/vendor/serve-sim/api/screenshot") if simulator_supported => {
            ("200 OK", "image/png", TINY_PNG.to_vec())
        }
        _ => ("404 Not Found", "application/json", json!({ "error": "Not found" }).to_string().into_bytes()),
    }
}

const FIXTURE_HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn fixture_pr(status: &str) -> serde_json::Value {
    json!({
        "number":17,"title":"Improve the header","url":"https://github.com/tot-fixture/demo/pull/17",
        "repository":"tot-fixture/demo","status":status,"body":"Keep the header compact.",
        "updatedAt":"2026-12-17T08:00:00Z",
        "author":{"login":"developer","name":"Developer","bot":false},"headBranch":"fix/header","baseBranch":"main",
        "headSha":FIXTURE_HEAD,"changedFiles":1,"additions":1,"deletions":1,
        "files":[{"path":"src/lib.rs","additions":1,"deletions":1}],
        "checks":{"total":1,"passed":1,"failed":0,"pending":0},
        "checkRuns":[{"name":"Build","status":"success"}],
        "commits":[{"sha":FIXTURE_HEAD,"headline":"Refine header","author":"developer"}],
        "timeline":[{"kind":"comment","id":"review","body":"Looks good","author":{"login":"reviewer"}}],
        "mergeable":"mergeable","canWrite":true,"mergeMethods":["squash","merge"]
    })
}

fn sample_catalog() -> Catalog {
    serde_json::from_value(json!({
        "projectBots": [{
            "id": "bot-demo",
            "name": "Demo App",
            "projectId": "proj-demo",
            "threadId": "bot-thread-1",
            "working": true,
            "workers": [{
                "threadId": "thr-worker-1",
                "title": "Fix the header alignment",
                "status": "running",
                "activeRunId": "run-1"
            }]
        }]
    }))
    .unwrap()
}

fn wait_until(wa: &mut WorkAreaState, catalog: &Catalog, pred: impl Fn(&WorkAreaState) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        wa.poll(catalog, true);
        if pred(wa) {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for WorkAreaState condition");
}

fn make_state(endpoint: &str) -> WorkAreaState {
    let client = WorkAreaClient::new(endpoint, "", "", None).unwrap();
    let host = Host::new(
        Connection {
            endpoint: endpoint.to_owned(),
            instance_id: String::new(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap();
    WorkAreaState::new(client, host)
}

#[test]
fn context_reuses_reports_and_inflight_reads_by_conversation() {
    use crate::History;
    let server = MockWorkbenchServer::start(false);
    let mut wa = make_state(&server.endpoint);
    let read = |wa: &mut WorkAreaState, target: History, last: &str| {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            wa.poll_context(target.clone(), Some(last), false, None);
            let tab = wa.context_mut().unwrap();
            assert!(tab.error.is_none(), "{:?}", tab.error);
            if !tab.loading() && let Some(report) = &tab.report {
                return report.used;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
    };
    wa.open_context();
    wa.poll_context(History::Main, Some("a"), false, Some((70, 100)));
    assert_eq!(wa.context_mut().unwrap().meter, Some((70, 100)));
    wa.close_tab(0);
    wa.open_context();
    assert_eq!(read(&mut wa, History::Main, "a"), Some(70));
    wa.open_context();
    assert!(!wa.poll_context(History::Main, Some("a"), false, None));
    wa.close_tab(0);
    wa.open_context();
    assert_eq!(read(&mut wa, History::Main, "a"), Some(70));
    assert_eq!(server.context_reads.load(Ordering::Relaxed), 1);
    let other = History::Thread("other".into());
    wa.poll_context(other.clone(), Some("a"), false, None);
    assert!(wa.context_mut().unwrap().report.is_none());
    assert_eq!(read(&mut wa, other, "a"), Some(34));
    assert_eq!(read(&mut wa, History::Main, "a"), Some(70));
    assert_eq!(server.context_reads.load(Ordering::Relaxed), 2);
    wa.poll_context(History::Main, Some("b"), true, None);
    assert!(!wa.context_mut().unwrap().loading());
    assert_eq!(read(&mut wa, History::Main, "b"), Some(70));
    wa.context_mut().unwrap().refresh = true;
    assert_eq!(read(&mut wa, History::Main, "b"), Some(70));
    assert_eq!(server.context_reads.load(Ordering::Relaxed), 4);

    // A newer meter reading can arrive without a new message ID.
    wa.poll_context(History::Main, Some("b"), false, Some((81, 100)));
    assert!(wa.context_mut().unwrap().loading());
    assert_eq!(read(&mut wa, History::Main, "b"), Some(70));
    assert_eq!(server.context_reads.load(Ordering::Relaxed), 5);
}

#[test]
fn workbench_project_tools_roundtrip_with_disposable_fixture() {
    let server = MockWorkbenchServer::start(true);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);

    wa.on_open(Some("proj-demo".into()), &catalog);
    wait_until(&mut wa, &catalog, |s| {
        s.capabilities.is_some() && !s.host_projects.is_empty()
    });
    assert_eq!(wa.available_projects().len(), 2);

    // Open project tab -> targets, files, servers load.
    wa.open_project("proj-demo", "Demo App");
    let tab_id = wa.active_tab().unwrap().id;
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if !p.targets.is_empty() && !p.entries.is_empty() && !p.servers.is_empty())
    });

    // Switch branch/worktree target.
    wa.select_target("thread:thr-worker-1");
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.target == "thread:thr-worker-1" && !p.files_loading && !p.entries.is_empty())
    });

    // Open a file.
    wa.open_file(tab_id, "src/lib.rs");
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.file_content.is_some())
    });

    // Switch to Changes and inspect diff + branch scope.
    wa.set_project_view(tab_id, ProjectSubView::Changes);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if !p.changes_files.is_empty())
    });
    wa.select_change(tab_id, "src/lib.rs");
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.change_diff.as_deref().is_some_and(|d| d.contains("greet_user")))
    });
    wa.set_changes_scope(tab_id, ChangesScope::Branch);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.changes_scope == ChangesScope::Branch && !p.changes_loading)
    });

    // Switch to Changelog.
    wa.set_project_view(tab_id, ProjectSubView::Changelog);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.changelog_content.as_ref().and_then(|f| f.text.as_deref()).is_some_and(|t| t.contains("Restored native project tools")))
    });
}

#[test]
fn simulator_supported_and_unsupported_setups() {
    let catalog = sample_catalog();

    // Supported DeviceHub setup: lists devices & captures PNG screenshot.
    let supported = MockWorkbenchServer::start(true);
    let mut wa = make_state(&supported.endpoint);
    wa.open_simulator();
    let tab_id = wa.active_tab().unwrap().id;
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if !sim.loading)
    });
    if let WorkTabKind::Simulator(sim) = &wa.active_tab().unwrap().kind {
        assert_eq!(sim.source, SimulatorSource::DeviceHub);
        assert_eq!(sim.devices.len(), 1);
        assert_eq!(sim.devices[0].name, "iPhone 16 Pro");
    } else {
        panic!("expected simulator tab");
    }
    wa.capture_simulator_screenshot(tab_id);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if sim.screenshot.is_some())
    });

    // Unsupported setup: reports clear unavailable notice without crashing.
    let unsupported = MockWorkbenchServer::start(false);
    let mut wa2 = make_state(&unsupported.endpoint);
    wa2.open_simulator();
    wait_until(&mut wa2, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if !sim.loading)
    });
    if let WorkTabKind::Simulator(sim) = &wa2.active_tab().unwrap().kind {
        assert_eq!(sim.source, SimulatorSource::Unsupported);
        assert!(sim.notice.is_some());
    } else {
        panic!("expected simulator tab");
    }
}

#[test]
fn browser_webview_visibility_and_shortcuts_preserved() {
    let server = MockWorkbenchServer::start(false);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.on_open(Some("proj-demo".into()), &catalog);
    let mut tx = Tx::default();
    let mut browser = Browser::new();

    // Initially on Launcher -> browser webview MUST be hidden.
    assert!(!wa.is_browser_visible());

    let a_key = KeyEvent { key: Key::Text("a".into()), mods: Mods::default() };
    assert!(!wa.on_key(&a_key, &mut tx));
    assert!(wa.picker.is_none() && wa.active_tab().is_none());

    // Launcher shortcut 'b' opens Browser -> browser webview becomes visible.
    let b_key = KeyEvent {
        key: Key::Text("b".into()),
        mods: Mods::default(),
    };
    assert!(wa.on_key(&b_key, &mut tx));
    browser.new_tab("about:blank");
    assert!(wa.is_browser_visible());

    // Opening a picker over Browser MUST hide browser webview so it doesn't overlap Rune UI.
    wa.open_picker(PickerKind::Project);
    assert!(!wa.is_browser_visible());

    // Escape closes picker first and restores Browser visibility.
    assert!(wa.on_escape());
    assert!(wa.is_browser_visible());
    // Second Escape returns false (caller exits Work area).
    assert!(!wa.on_escape());

    // Switching to Project tab hides Browser; switching back restores it.
    wa.open_project("proj-demo", "Demo App");
    assert!(!wa.is_browser_visible());
    wa.select_tab(0);
    assert!(wa.is_browser_visible());

    // Ctrl+Tab from Project restores the Browser via the shared strip.
    let ctrl_tab = KeyEvent {
        key: Key::Tab,
        mods: Mods {
            ctrl: true,
            ..Default::default()
        },
    };
    wa.select_tab(1);
    assert!(crate::work_area::on_key(&mut wa, &mut browser, &ctrl_tab));
    assert!(wa.is_browser_visible());
}

struct Harness {
    wa: WorkAreaState,
    browser: Browser,
    narrow: bool,
}

fn has_key(rt: &Runtime<Harness>, key: &str) -> bool {
    rt.elements().iter().any(|e| e.key.as_deref() == Some(key))
}

#[test]
fn narrow_and_desktop_layouts_render_all_work_area_surfaces() {
    let server = MockWorkbenchServer::start(true);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.on_open(Some("proj-demo".into()), &catalog);
    wait_until(&mut wa, &catalog, |s| !s.host_projects.is_empty());

    let mut rt = Runtime::new(
        Harness {
            wa,
            browser: Browser::new(),
            narrow: true,
        },
        |h: &Harness, _cx| {
            let c = ThemeColors::new(true);
            work_area_view(
                h,
                &c,
                h.narrow,
                false,
                &Default::default(),
                |h| &h.wa,
                |h| &mut h.wa,
                |h| &h.browser,
                |h| &mut h.browser,
            )
        },
        (390., 844.),
        Env::new(true, 1.),
    );

    // 1. Launcher on narrow.
    rt.frame(0.);
    assert!(has_key(&rt, "work-area-launcher"));

    // 2. Project picker on narrow.
    rt.state.wa.open_picker(PickerKind::Project);
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "work-area-picker"));

    // 3. Project Files drill-down on narrow (list -> file viewer with back button).
    rt.state.wa.open_project("proj-demo", "Demo App");
    let tab_id = rt.state.wa.active_tab().unwrap().id;
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if !p.entries.is_empty())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "files-list"));
    assert!(!has_key(&rt, "file-viewer-header"));

    rt.state.wa.open_file(tab_id, "src/lib.rs");
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.file_content.is_some())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "file-back-to-list"));

    // Desktop split pane shows both list and viewer simultaneously.
    let mut desktop_wa = make_state(&server.endpoint);
    desktop_wa.open_project("proj-demo", "Demo App");
    let desktop_tab_id = desktop_wa.active_tab().unwrap().id;
    wait_until(&mut desktop_wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if !p.entries.is_empty())
    });
    desktop_wa.open_file(desktop_tab_id, "src/lib.rs");
    wait_until(&mut desktop_wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.file_content.is_some())
    });
    let mut desktop_rt = Runtime::new(
        Harness {
            wa: desktop_wa,
            browser: Browser::new(),
            narrow: false,
        },
        |h: &Harness, _cx| {
            let c = ThemeColors::new(true);
            work_area_view(
                h,
                &c,
                h.narrow,
                false,
                &Default::default(),
                |h| &h.wa,
                |h| &mut h.wa,
                |h| &h.browser,
                |h| &mut h.browser,
            )
        },
        (960., 680.),
        Env::new(true, 1.),
    );
    desktop_rt.frame(0.);
    assert!(has_key(&desktop_rt, "work-area-files-split"));

    // 4. Changes drill-down on narrow + Changelog + Agent + Simulator.
    rt.state.wa.set_project_view(tab_id, ProjectSubView::Changes);
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if !p.changes_files.is_empty())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "changes-list"));

    rt.state.wa.select_change(tab_id, "src/lib.rs");
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.change_diff.is_some())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "diff-back-to-list"));

    rt.state.wa.set_project_view(tab_id, ProjectSubView::Changelog);
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p)) if p.changelog_content.is_some())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "changelog-body"));

    rt.state.wa.open_simulator();
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if !sim.loading)
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "simulator-surface"));
}

#[test]
fn dev_server_link_routes_to_browser_tab_and_preserves_state() {
    let server = MockWorkbenchServer::start(false);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.on_open(Some("proj-demo".into()), &catalog);
    wa.open_project("proj-demo", "Demo App");
    assert!(!wa.is_browser_visible());

    // Clicking a detected project dev-server preview switches to Browser and queues the URL.
    wa.request_open_url_in_browser("http://127.0.0.1:5173/".into());
    assert!(wa.is_browser_visible());
    assert_eq!(
        wa.take_open_url().as_deref(),
        Some("http://127.0.0.1:5173/")
    );
    assert!(wa.take_open_url().is_none());
}

fn harness_runtime(h: Harness, size: (f32, f32)) -> Runtime<Harness> {
    Runtime::new(
        h,
        |h: &Harness, _cx| {
            let c = ThemeColors::new(true);
            work_area_view(h, &c, h.narrow, false, &Default::default(), |h| &h.wa, |h| &mut h.wa, |h| &h.browser, |h| &mut h.browser)
        },
        size,
        Env::new(true, 1.),
    )
}

/// Present and not animating out.
fn shown(rt: &Runtime<Harness>, key: &str) -> bool {
    rt.elements().iter().any(|e| e.key.as_deref() == Some(key) && !e.exiting)
}

fn click(rt: &mut Runtime<Harness>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("{key} on screen"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.);
}

#[test]
fn workbench_project_brief_and_pulls_use_host_contracts() {
    use crate::work_area_project::{models::{PullRequestAction, PullRequestFilter}, state::PullRequestTab};

    let server = MockWorkbenchServer::start(false);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.on_open(None, &catalog);
    wa.open_project("proj-demo", "Demo App");
    let id = wa.active_tab().unwrap().id;
    let mut ui = harness_runtime(Harness { wa, browser: Browser::new(), narrow: true }, (390., 844.));
    ui.frame(0.);

    click(&mut ui, "subtab-brief");
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.brief.as_ref().is_some_and(|brief| brief.direction[0].value == "Keep review local"))
    });
    ui.invalidate();
    ui.frame(0.);
    click(&mut ui, "brief-ask-0");
    assert_eq!(ui.state.wa.take_reference().as_deref(), Some("In Demo App: Review the new header"));

    // A project switch cannot cancel the outstanding Brief request from another tab.
    ui.state.wa.load_brief(id);
    ui.state.wa.open_project("proj-second", "Second Repo");
    let second = ui.state.wa.active_tab().unwrap().id;
    ui.state.wa.set_project_view(second, ProjectSubView::Brief);
    wait_until(&mut ui.state.wa, &catalog, |s| {
        s.tabs.iter().filter(|t| matches!(&t.kind, WorkTabKind::Project(p)
            if !p.extra.brief_loading && p.extra.brief.is_some())).count() == 2
    });
    ui.state.wa.select_tab(0);
    ui.invalidate();
    ui.frame(0.);
    click(&mut ui, "subtab-pull-requests");
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pulls.shown().is_some_and(|l| l.pull_requests.len() == 1))
    });
    ui.state.wa.set_pull_request_filter(id, PullRequestFilter::Merged);
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pulls.shown().is_some_and(|l| l.pull_requests.is_empty()))
    });
    ui.state.wa.set_pull_request_filter(id, PullRequestFilter::Open);
    ui.state.wa.pull_search_edit(id).insert("absent");
    ui.state.wa.pull_request_search_edited(id);
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pulls.applied_search == "absent" && p.extra.pulls.shown().is_some_and(|l| l.pull_requests.is_empty()))
    });
    ui.state.wa.clear_pull_request_search(id);
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pulls.shown().is_some_and(|l| l.pull_requests.len() == 1))
    });
    ui.invalidate();
    ui.frame(0.);
    click(&mut ui, "pull-17");
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().and_then(|r| r.detail.as_ref()).is_some_and(|pr|
                pr.head_sha == FIXTURE_HEAD && pr.check_runs.len() == 1 && pr.commits.len() == 1))
    });
    ui.state.wa.set_pull_request_tab(id, PullRequestTab::Files);
    ui.state.wa.open_pull_request_file(id, Some("src/lib.rs".into()));
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().and_then(|r| r.patch_for("src/lib.rs")).is_some_and(|patch| patch.contains("+new")))
    });
    ui.state.wa.set_pull_request_tab(id, PullRequestTab::Conversation);
    ui.state.wa.act_on_pull_request(id, PullRequestAction::Comment("Verified locally".into()));
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().and_then(|r| r.notice.as_deref()) == Some("Comment posted."))
    });
    let merge = PullRequestAction::Merge { method: "squash".into(), head_sha: FIXTURE_HEAD.into() };
    ui.state.wa.act_on_pull_request(id, merge.clone());
    assert!(ui.state.wa.project_tab_mut(id).unwrap().extra.pull.as_ref().unwrap().busy.is_none());
    ui.state.wa.confirm_merge(id, true);
    ui.state.wa.act_on_pull_request(id, merge);
    wait_until(&mut ui.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().and_then(|r| r.notice.as_deref()) == Some("Merged."))
    });

}

#[test]
fn workbench_project_file_tabs_preserve_workspace_target_and_back_path() {
    let server = MockWorkbenchServer::start(false);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.open_project("proj-demo", "Demo App");
    let id = wa.active_tab().unwrap().id;
    wa.select_target("thread:thr-worker-1");
    wa.set_project_view(id, ProjectSubView::Changes);
    wa.open_change_file(id, "src/lib.rs");
    wa.open_file_tab(id, "src/lib.rs");
    assert_eq!(wa.active_tab().unwrap().title(), "lib.rs");
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::File(p))
            if p.target == "thread:thr-worker-1" && p.file_content.is_some())
    });
    let file_id = wa.active_tab().unwrap().id;
    wa.select_tab(0);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(p))
            if p.path == "src" && p.file_content.is_some() && p.entries.first().is_some_and(|entry| entry.path == "src/lib.rs"))
    });
    wa.open_file_tab(id, "src/lib.rs");
    assert_eq!(wa.active_tab().unwrap().id, file_id);
    assert_eq!(wa.tabs.len(), 2);
}

#[test]
fn workbench_simulator_disposable_live_session_streams_and_attaches_a_capture() {
    let server = MockWorkbenchServer::start_with_bridge(false, true);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.open_simulator();
    let tab = wa.active_tab().unwrap().id;
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim))
            if sim.remote.host.is_some() && sim.selected_device_id.as_deref() == Some("mac-fixture:sim-fixture"))
    });
    wa.simulator_open_remote(tab);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if sim.remote.screen.is_some())
    });
    wa.simulator_input(tab, json!({"type":"home"}));
    wa.capture_simulator_screenshot(tab);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim))
            if sim.screenshot.is_some() && sim.action_error.is_none())
    });
    wa.attach_simulator_capture(tab);
    assert_eq!(wa.take_simulator_capture().as_deref(), Some(TINY_PNG));
    wa.simulator_close_remote(tab);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Simulator(sim)) if sim.remote.session.is_none())
    });
}

#[test]
fn browser_pages_share_the_single_work_area_strip() {
    let server = MockWorkbenchServer::start(false);
    let catalog = sample_catalog();
    let mut wa = make_state(&server.endpoint);
    wa.open_project("proj-demo", "Demo App");
    let project_key = format!("work-area-tab-{}", wa.tabs[0].id);

    // Launcher "New tab" adds the browser after the project and asks the app for a blank page.
    wa.show_launcher();
    wa.open_browser();
    assert!(wa.is_browser_visible());
    assert_eq!(wa.take_open_url().as_deref(), Some("about:blank"));
    let mut browser = Browser::new();
    browser.new_tab("about:blank");
    browser.new_tab("https://www.google.com/");
    browser.tabs[1].title = "Google".into();
    // A popup or dev-server link opens another page in the same slot.
    browser.new_tab("http://127.0.0.1:5173/");
    browser.select(1);

    for (narrow, size) in [(false, (960., 680.)), (true, (390., 844.))] {
        let mut rt = harness_runtime(Harness { wa: make_state(&server.endpoint), browser: Browser::new(), narrow }, size);
        std::mem::swap(&mut rt.state.wa, &mut wa);
        std::mem::swap(&mut rt.state.browser, &mut browser);
        rt.invalidate();
        rt.frame(0.);

        // One strip: the project and every page in it, no nested browser strip.
        assert!(shown(&rt, "work-area-tabs") && shown(&rt, "work-area-add"));
        assert!(!shown(&rt, "browser-tabs") && !shown(&rt, "work-area-launcher-tab"));
        let tabs: Vec<_> = rt.elements().into_iter().filter(|e| e.role == "tab").filter_map(|e| e.label).collect();
        assert_eq!(tabs, ["Demo App", "New tab", "Google", "127.0.0.1:5173"]);
        assert!(shown(&rt, "browser-toolbar") && shown(&rt, "browser-viewport"));
        assert!(!shown(&rt, "browser-start-page"));

        // Switching to the blank page shows the start page instead of the native view.
        let first = format!("work-area-page-{}", rt.state.browser.tabs[0].id);
        let second = format!("work-area-page-{}", rt.state.browser.tabs[1].id);
        click(&mut rt, &first);
        assert_eq!(rt.state.browser.pages().1, 0);
        assert!(shown(&rt, "browser-start-page") && shown(&rt, "browser-start-field"));
        assert!(!shown(&rt, "browser-viewport"));
        assert_eq!(rt.presented_focus_key(), Some("browser-start-search"));

        // A tool tab hides the browser; a page pill brings it back on that page.
        // Revealing the selected page can leave the first tab partially offscreen.
        if narrow {
            let (x, y) = rt.find("work-area-strip").unwrap();
            rt.wheel_xy(x, y, 160., 0.);
            for _ in 0..20 { rt.frame(1. / 60.); }
        }
        click(&mut rt, &project_key);
        assert!(!rt.state.wa.is_browser_visible());
        // The narrow strip scrolls; Close in the header leaves this pill's leading part on screen.
        let [x, y, _, h] = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(second.as_str())).unwrap().rect;
        rt.pointer_down(x + 12., y + h / 2.);
        rt.pointer_up(x + 12., y + h / 2.);
        rt.frame(0.);
        assert!(rt.state.wa.is_browser_visible());
        assert_eq!(rt.state.browser.pages().1, 1);
        if crate::browser_engine::chromium_requested() {
            assert_eq!(rt.presented_focus_key(), Some("browser-viewport"));
        }

        std::mem::swap(&mut rt.state.wa, &mut wa);
        std::mem::swap(&mut rt.state.browser, &mut browser);
    }

    // Closing pages from the strip keeps the rest live; the last close drops the browser slot.
    let mut rt = harness_runtime(Harness { wa, browser, narrow: false }, (960., 680.));
    rt.frame(0.);
    let ids: Vec<_> = rt.state.browser.tabs.iter().rev().map(|tab| tab.id).collect();
    for id in ids {
        click(&mut rt, &format!("work-area-page-{id}-close"));
    }
    assert!(rt.state.browser.pages().0.is_empty());
    assert!(rt.state.wa.browser_slot().is_none());
    assert!(!rt.state.wa.is_browser_visible());
    assert!(shown(&rt, &project_key));

    assert!(!rt.state.wa.take_close_request());
    rt.state.wa.close_tab(0);
    assert!(rt.state.wa.take_close_request());

    // ⌘W on the last page (browser path) is picked up by the Work area's poll.
    rt.state.wa.open_browser();
    rt.state.browser.new_tab("about:blank");
    rt.state.browser.close_tab(0);
    rt.state.wa.poll(&catalog, true);
    assert!(rt.state.wa.browser_slot().is_none());
    assert!(rt.state.wa.take_close_request());
}

#[test]
fn reopen_interleaved_tabs_reads_the_original_worker_and_resets_on_host_change() {
    let server = MockWorkbenchServer::start(false);
    let mut wa = make_state(&server.endpoint);
    let mut browser = Browser::new();
    let catalog = sample_catalog();
    let key = KeyEvent { key: Key::Command('t'), mods: Mods { cmd: true, shift: true, ..Default::default() } };
    wa.open_project("proj-demo", "Demo App");
    wa.select_target("thread:thr-worker-1");
    let id = wa.active_tab().unwrap().id;
    wa.load_files(id, "src");
    wa.open_file_tab(id, "src/lib.rs");
    let original = wa.active_tab().unwrap().id;
    wa.close_tab(1);
    wa.show_browser();
    browser.new_tab("https://docs.example.org/manual");
    let page = browser.tabs[0].id;
    browser.close_tab(0);
    wa.close_tab(wa.browser_slot().unwrap());
    wa.close_tab(0);
    assert!(crate::work_area::on_key(&mut wa, &mut browser, &key));
    assert!(matches!(&wa.active_tab().unwrap().kind, WorkTabKind::Project(p)
        if p.target=="thread:thr-worker-1" && p.path=="src"));
    assert!(crate::work_area::on_key(&mut wa, &mut browser, &key));
    assert!(wa.is_browser_visible());
    assert_ne!(browser.tabs[0].id, page);
    assert_eq!(browser.tabs[0].url, "https://docs.example.org/manual");
    assert!(crate::work_area::on_key(&mut wa, &mut browser, &key));
    assert_ne!(wa.active_tab().unwrap().id, original);
    wait_until(&mut wa, &catalog, |wa| matches!(&wa.active_tab().unwrap().kind,
        WorkTabKind::File(p) if p.target=="thread:thr-worker-1" && p.file_content.is_some()
            && p.selected_file.as_deref()==Some("src/lib.rs")));
    assert!(wa.last_closed().is_none());
    wa.close_tab(wa.active.unwrap());
    assert!(wa.last_closed().is_some());
    wa.set_client(WorkAreaClient::unconfigured());
    assert!(wa.last_closed().is_none());
}

#[test]
fn project_picker_reuses_the_catalog_and_preserves_authoritative_titles() {
    use crate::work_area_client::HostProject;
    let mut wa = make_state("http://127.0.0.1:1");
    let mut catalog = sample_catalog();
    let project = |id: &str, title: &str| HostProject { id: id.into(), title: title.into(), workspace_root: Some("/repo".into()) };
    wa.host_projects = vec![project("b", "Beta"), project("proj-demo", "Zed"), project("a", "alpha")];
    wa.sync_catalog(&catalog);
    let title = wa.catalog_projects[0].title.as_ptr();
    let list = wa.available_projects().as_ptr();
    assert_eq!(wa.available_projects().iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Zed", "alpha", "Beta"]);
    wa.sync_catalog(&catalog);
    assert_eq!(title, wa.catalog_projects[0].title.as_ptr());
    assert_eq!(list, wa.available_projects().as_ptr());
    catalog.project_bots[0].project_id = Some("new".into());
    wa.sync_catalog(&catalog);
    assert_eq!(wa.available_projects()[0].id, "new");
    assert_eq!(wa.available_projects().len(), 4);
}

#[test]
fn browser_strip_drag_middle_click_and_shortcuts_follow_the_same_order() {
    use crate::work_area::{Stop, on_key, stops};
    let mut wa = make_state("http://127.0.0.1:9");
    let mut browser = Browser::new();
    wa.show_browser();
    browser.new_tab("https://first.example/");
    let first = browser.tabs[0].id;
    wa.open_project("proj-demo", "Demo App");
    wa.show_browser();
    browser.new_tab("https://last.example/");
    let last = browser.tabs[1].id;
    let mut rt = harness_runtime(Harness { wa, browser, narrow: false }, (970., 680.));
    for _ in 0..25 { rt.frame(1. / 60.); }
    let (x, y) = rt.find(&format!("work-area-page-{last}")).unwrap();
    let (target, _) = rt.find(&format!("work-area-page-{first}")).unwrap();
    rt.pointer_move(x, y);
    rt.pointer_down(x, y);
    rt.pointer_move(x - 12., y);
    rt.frame(1. / 60.);
    rt.pointer_move(target - 15., y);
    rt.frame(1. / 60.);
    assert_eq!(rt.state.wa.strip_drop, Some((first, false)));
    rt.pointer_up(target - 15., y);
    rt.frame(0.);
    let Harness { wa, browser, .. } = &mut rt.state;
    assert_eq!(stops(wa, browser), [Stop::Page(0, 0), Stop::Page(0, 1), Stop::Tab(1)]);
    assert_eq!(browser.tabs[browser.active].id, last);
    assert!(on_key(wa, browser, &chord('9', false)));
    assert_eq!(wa.active, Some(1));
    assert!(on_key(wa, browser, &KeyEvent { key: Key::PageUp, mods: Mods { ctrl: true, ..Default::default() } }));
    assert_eq!(browser.tabs[browser.active].id, first);
    assert!(on_key(wa, browser, &chord('1', false)));
    assert_eq!(browser.tabs[browser.active].id, last);
    rt.invalidate();
    for _ in 0..25 { rt.frame(1. / 60.); }
    let (x, y) = rt.find(&format!("work-area-page-{first}")).unwrap();
    rt.button_down(x, y, rune::PointerButton::Middle);
    rt.button_up(x, y, rune::PointerButton::Middle);
    rt.frame(0.);
    assert_eq!(rt.state.browser.tabs.len(), 1);
    assert_eq!(rt.state.browser.tabs[0].id, last);
    assert!(rt.state.wa.is_browser_visible());
}

#[test]
fn browser_strip_reopens_a_search_after_the_work_area_collapses() {
    let mut rt = app(1400.);
    rt.state.browser.new_tab("https://example.test/search?q=widgets&page=3");
    rt.state.browser.close_tab(0);
    assert!(!rt.state.work_area);
    rt.key(chord('t', true));
    settle_app(&mut rt);
    assert!(rt.state.work_area && rt.state.work_area_state.is_browser_visible());
    assert_eq!(rt.state.browser.tabs[0].url, "https://example.test/search?q=widgets&page=3");
}

#[test]
fn newly_added_browser_page_follows_interleaved_tools_and_cycles_in_order() {
    use crate::work_area::{Stop, cycle, stops};
    let server = MockWorkbenchServer::start(false);
    let mut wa = make_state(&server.endpoint);
    let mut browser = Browser::new();
    wa.show_browser();
    browser.new_tab("https://first.example/");
    wa.open_project("proj-demo", "Demo App");
    wa.open_browser();
    let url = wa.take_open_url().unwrap();
    browser.new_tab(&url);
    assert_eq!(browser.tabs[1].label(), "New tab");
    assert_eq!(stops(&wa, &browser), [Stop::Page(0, 0), Stop::Tab(1), Stop::Page(0, 1)]);
    assert!(cycle(&mut wa, &mut browser, false));
    assert_eq!(wa.active, Some(1));
    assert!(cycle(&mut wa, &mut browser, false));
    assert_eq!(browser.active, 0);
}

#[test]
fn mini_chat_frame_and_split_widths_stay_in_bounds() {
    use crate::work_area::{Bench, MiniChat};
    use rune::Phase;
    let area = [900., 640.];
    let mut m = MiniChat::default();
    assert!(!m.open, "mini chat stays closed until opened");
    // Bottom-right by default, 384 × 460, 10pt from the edges.
    assert_eq!(m.frame(area), [506., 170., 384., 460.]);
    // A drag moves it and stays inside, below the tab strip.
    m.drag(area, Phase::Down, 0., 0., false);
    m.drag(area, Phase::Move, -2000., -2000., false);
    m.drag(area, Phase::Up, -2000., -2000., false);
    assert_eq!(m.frame(area), [10., 58., 384., 460.]);
    m.nudge(area, 64., 16.);
    assert_eq!(m.frame(area)[..2], [74., 74.]);
    // A cancelled drag returns it.
    m.drag(area, Phase::Down, 0., 0., false);
    m.drag(area, Phase::Move, 300., 0., false);
    m.drag(area, Phase::Up, 300., 0., true);
    assert_eq!(m.frame(area)[..2], [74., 74.]);
    // A smaller Work area clamps both size and place.
    assert_eq!(m.frame([300., 300.]), [10., 58., 280., 232.]);

    // Web Workbench widths: 70% of the row at most, leaving the conversation 360.
    assert_eq!(Bench::max_width(1400.), 980.);
    assert_eq!(Bench::min_width(1400.), 420.);
    assert_eq!(Bench::max_width(800.), 440.);
    let mut b = Bench::default();
    assert!(!b.expanded && b.shown_width(1400.) == 520.);
    assert_eq!(b.shown_width(800.), 440., "a narrower window clamps without overwriting");
    assert_eq!(b.shown_width(1400.), 520.);
    b.resize(1400., Phase::Down, 0., false);
    b.resize(1400., Phase::Move, -100., false);
    assert_eq!(b.shown_width(1400.), 620.);
    b.resize(1400., Phase::Move, -5000., false);
    assert_eq!(b.shown_width(1400.), 980.);
    b.resize(1400., Phase::Up, 0., true);
    assert_eq!(b.shown_width(1400.), 520., "a cancelled drag restores the saved width");
    b.resize(800., Phase::Down, 0., false);
    b.resize(800., Phase::Up, 0., true);
    assert_eq!(b.shown_width(1400.), 520., "cancelling while clamped does not replace the saved width");
    b.center();
    assert_eq!(b.shown_width(1400.), 700.);
    assert_eq!(b.shown_width(1040.), 520.);
    b.resize(1400., Phase::Down, 0., false);
    b.resize(1400., Phase::Move, 120., false);
    assert_eq!(b.shown_width(1190.), 580.);
    b.resize(1400., Phase::Up, 120., true);
    assert_eq!(b.shown_width(1190.), 595., "cancel restores centering as well as width");
    b.nudge_width(1400., -120.);
    assert_eq!(b.shown_width(1190.), 580., "keyboard resizing switches to a fixed width");
    // Expand needs a wide window.
    assert!(!b.toggle_expanded() && !b.expanded);
    b.wide.set(true);
    assert!(b.split() && b.toggle_expanded() && b.overlay());
}

#[test]
fn ctrl_tab_cycles_the_whole_strip_and_picker_close_ends_the_browser() {
    use crate::work_area::{close_browser, cycle, on_key};
    let server = MockWorkbenchServer::start(false);
    let mut wa = make_state(&server.endpoint);
    let mut browser = Browser::new();
    wa.open_project("proj-demo", "Demo App");
    wa.show_browser();
    browser.new_tab("about:blank");
    browser.new_tab("https://example.com/");
    wa.select_tab(0);

    let mut seen = vec![];
    for _ in 0..4 {
        assert!(cycle(&mut wa, &mut browser, true));
        seen.push((wa.active, wa.is_browser_visible().then(|| browser.pages().1)));
    }
    assert_eq!(seen, [(Some(1), Some(0)), (Some(1), Some(1)), (Some(0), None), (Some(1), Some(0))]);
    assert!(cycle(&mut wa, &mut browser, false));
    assert_eq!((wa.active, wa.is_browser_visible()), (Some(0), false));
    let mut switch = KeyEvent { key: Key::Tab, mods: Mods { ctrl: true, cmd: !cfg!(target_os = "macos"), ..Default::default() } };
    assert!(on_key(&mut wa, &mut browser, &switch) && wa.is_browser_visible());
    switch.mods.shift = true;
    assert!(on_key(&mut wa, &mut browser, &switch) && !wa.is_browser_visible());

    // ⌘W with a picker over the browser closes its pages too, so none come back on reopen.
    wa.select_tab(1);
    wa.open_picker(PickerKind::Project);
    let close = KeyEvent { key: Key::Command('w'), mods: Mods { cmd: true, ctrl: !cfg!(target_os = "macos"), ..Default::default() } };
    assert!(on_key(&mut wa, &mut browser, &close));
    assert!(browser.pages().0.is_empty() && wa.browser_slot().is_none());
    assert!(!crate::browser::take_emptied());
    wa.open_browser();
    assert_eq!(wa.take_open_url().as_deref(), Some("about:blank"));
    assert!(browser.pages().0.is_empty(), "only the requested blank page will open");
    close_browser(&mut wa, &mut browser);
    assert!(wa.browser_slot().is_none());
}

pub(crate) fn app(width: f32) -> Runtime<crate::State> {
    let host = Host::new(
        Connection { endpoint: "http://127.0.0.1:1".into(), instance_id: String::new(), access_token: String::new() },
        None,
    )
    .unwrap();
    let client = crate::desktop_surfaces::DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
    let mut rt = Runtime::new(crate::State::new(host, client, false, true), crate::workspace_view::view, (width, 820.), Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    settle_app(&mut rt);
    rt
}

#[test]
fn agent_terminals_show_running_worker_and_its_output() {
    let server = MockWorkbenchServer::start(false);
    let mut rt = app(1400.);
    rt.state.work_area_state.set_client(
        WorkAreaClient::new(&server.endpoint, "", "", None).unwrap(),
    );
    let visible_text = |rt: &Runtime<crate::State>, text: &str| {
        rt.elements().iter().any(|el| el.text.as_deref() == Some(text) && !el.exiting)
    };
    let wait_for_text = |rt: &mut Runtime<crate::State>, text: &str| {
        let deadline = Instant::now() + Duration::from_secs(3);
        let client = rt.state.work_area_state.client().clone();
        while !visible_text(rt, text) {
            assert!(Instant::now() < deadline, "missing {text}");
            if rt.state.terminals_menu.poll(&client, None, true) {
                rt.invalidate();
            }
            rt.frame(1. / 60.);
            thread::sleep(Duration::from_millis(10));
        }
    };
    click_app(&mut rt, "chrome-agent-terminals");
    wait_for_text(&mut rt, "Web preview");
    assert!(!visible_text(&rt, "worktree-demo · Build demo"));
    assert!(!visible_text(&rt, "Running"));
    click_app(&mut rt, "agent-terminal-output/delegated-worker/worker-preview");
    wait_for_text(&mut rt, "Worker server listening");
    assert!(on(&rt, "agent-terminal-console/delegated-worker/worker-preview"));
    settle_app(&mut rt);
    crate::tests::capture_surface(&mut rt, "terminal-output", 1400, 820);
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    click_app(&mut rt, "terminal-freeze");
    assert!(visible_text(&rt, "Resume"));
    click_app(&mut rt, "terminal-filter");
    rt.key(KeyEvent { key: Key::Text("missing".into()), mods: Mods::default() });
    settle_app(&mut rt);
    assert!(visible_text(&rt, "No matching lines"));
    click_app(&mut rt, "terminal-copy");
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some("Worker server listening"));
    click_app(&mut rt, "terminal-freeze");
    assert!(visible_text(&rt, "Freeze"));
    click_app(&mut rt, "agent-terminal-output/delegated-worker/worker-preview");
    assert!(!on(&rt, "agent-terminal-console/delegated-worker/worker-preview"));
    assert!(on(&rt, "stop-agent-terminal/delegated-worker/worker-preview"));
}

fn settle_app(rt: &mut Runtime<crate::State>) {
    for _ in 0..40 {
        rt.frame(1. / 60.);
    }
}

fn on(rt: &Runtime<crate::State>, key: &str) -> bool {
    rt.elements().iter().any(|e| e.key.as_deref() == Some(key) && !e.exiting)
}

fn chord(c: char, shift: bool) -> KeyEvent {
    KeyEvent { key: Key::Command(c), mods: Mods { cmd: true, shift, ..Default::default() } }
}

#[test]
fn floating_work_area_surfaces_use_the_main_conversation_colour() {
    for dark in [true, false] {
        let mut rt = app(1400.);
        rt.set_system_dark(dark);
        settle_app(&mut rt);
        let element = |rt: &Runtime<crate::State>, key: &str| {
            rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key) && !e.exiting)
                .unwrap_or_else(|| panic!("{key} is missing"))
        };
        let panel = element(&rt, "conversation-pane").fill;
        rt.key(chord('e', false));
        settle_app(&mut rt);
        rt.key(chord('b', true));
        settle_app(&mut rt);
        click_app(&mut rt, "work-area-mini-chat-toggle");
        assert_eq!(element(&rt, "mini-chat").fill, panel);

        rt.state.terminals_menu.open = true;
        rt.invalidate();
        settle_app(&mut rt);
        let terminals = element(&rt, "terminals-menu");
        assert_eq!(terminals.fill, panel);
        assert!(terminals.border_color.is_some(), "terminals keep a rim over native content");

        rt.state.terminals_menu.open = false;
        rt.state.changes_menu.open = true;
        rt.invalidate();
        settle_app(&mut rt);
        let changes = element(&rt, "changes-menu");
        assert_eq!(changes.fill, panel);
        assert!(changes.border_color.is_some(), "project changes keeps a rim over native content");
    }
}

#[test]
fn terminals_and_changes_leave_the_browser_route_visible_during_resize() {
    let mut rt = app(1440.);
    rt.poll = Some(reveal_poll);
    rt.state.browser.new_tab("https://example.com/");
    rt.state.work_area_state.show_browser();
    rt.key(chord('e', false));
    settle_app(&mut rt);
    for (width, changes) in [(1400., false), (1230., true)] {
        rt.state.terminals_menu.open = !changes;
        rt.state.changes_menu.open = changes;
        rt.set_viewport((width, 760.), 1.);
        rt.frame(1. / 60.);
        assert!(rt.state.browser_route_visible());
        let viewport = crate::tests::find(&rt, "browser-viewport").unwrap();
        assert_eq!(rt.state.browser.native_rect(), viewport);
        assert!(viewport[0] + viewport[2] <= width);
    }
}

#[test]
fn chrome_popovers_clear_the_sidebar_toggle() {
    let mut rt = app(360.);
    rt.key(chord('e', false));
    settle_app(&mut rt);
    rt.key(chord('b', true));
    settle_app(&mut rt);
    for changes in [false, true] {
        let key = if changes { "changes-menu" } else { "terminals-menu" };
        rt.state.terminals_menu.open = !changes;
        rt.state.changes_menu.open = changes;
        rt.invalidate();
        settle_app(&mut rt);
        let [mx, my, mw, mh] = crate::tests::find(&rt, key).unwrap();
        let [x, y, w, h] = crate::tests::find(&rt, "sidebar-toggle").unwrap();
        assert!(y + h <= my || x + w <= mx, "{key} should clear the toggle");
        let (x, y) = (mx + mw / 2., my + mh / 2.);
        let sidebar = rt.state.sidebar;
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        settle_app(&mut rt);
        assert_eq!(rt.state.sidebar, sidebar, "a press on {key} reached the sidebar toggle");
    }
}

#[test]
fn switching_chrome_popovers_leaves_no_overlapping_exiting_card() {
    let mut rt = app(1440.);
    settle_app(&mut rt);
    click_app(&mut rt, "chrome-project-changes");
    assert!(on(&rt, "changes-menu"));

    // The outside press dismisses Changes. Reopen Terminals before a default
    // .24 s exit fade would finish, with the same two pointer presses as the workspace.
    crate::tests::press(&mut rt, "chrome-agent-terminals");
    rt.frame(0.);
    crate::tests::press(&mut rt, "chrome-agent-terminals");
    rt.frame(0.05);
    assert!(on(&rt, "terminals-menu"));
    assert!(!rt.elements().iter().any(|node|
        node.key.as_deref() == Some("changes-menu") && node.opacity * node.layer_opacity > 0.01
    ), "the old card must not be painted over the new one");
}

#[test]
fn work_area_double_click_stays_centered_and_dragged_width_stays_fixed() {
    let mut rt = app(1440.);
    rt.key(chord('e', false));
    settle_app(&mut rt);
    let panes = |rt: &Runtime<crate::State>| [
        crate::tests::find(rt, "conversation-pane").unwrap()[2],
        crate::tests::find(rt, "work-area-page").unwrap()[2],
    ];
    let [x, y, w, h] = crate::tests::find(&rt, "work-area-resize").unwrap();
    let (x, y) = (x + w / 2., y + h / 2.);
    for _ in 0..2 {
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1. / 60.);
    }
    settle_app(&mut rt);
    for _ in 0..3 {
        let [left, right] = panes(&rt);
        assert!((left - right).abs() <= 1., "centered panes must match: {left} and {right}");
        click_app(&mut rt, "sidebar-toggle");
    }
    let [x, y, w, h] = crate::tests::find(&rt, "work-area-resize").unwrap();
    let (x, y) = (x + w / 2., y + h / 2.);
    rt.pointer_down(x, y);
    rt.pointer_move(x + 64., y);
    rt.frame(1. / 60.);
    rt.pointer_up(x + 64., y);
    settle_app(&mut rt);
    let [left, fixed] = panes(&rt);
    assert!((left - fixed).abs() > 32.);
    click_app(&mut rt, "sidebar-toggle");
    assert_eq!(panes(&rt)[1], fixed);
}

#[test]
fn work_area_splits_expands_with_mini_chat_and_restores_keeping_the_draft() {
    let mut rt = app(1400.);
    rt.state.editor = rune::TextEdit::new("half-written reply");
    rt.key(chord('e', false));
    settle_app(&mut rt);

    // Wide: beside the conversation, with expand in the strip and no mini chat.
    assert!(rt.state.work_area && on(&rt, "work-area-page") && on(&rt, "conversation-pane"));
    assert!(on(&rt, "message") && on(&rt, "work-area-size-toggle") && on(&rt, "work-area-resize"));
    assert!(!on(&rt, "mini-chat") && !on(&rt, "work-area-mini-chat-toggle"));
    let conversation = crate::tests::find(&rt, "conversation-pane").unwrap();
    let bench = crate::tests::find(&rt, "work-area-page").unwrap();
    assert!(conversation[0] + conversation[2] <= bench[0] && bench[0] + bench[2] <= 1400.,
        "visible side-by-side panes, conversation {conversation:?}, Work area {bench:?}");
    let handle = crate::tests::find(&rt, "work-area-resize").unwrap();
    assert!((handle[0] - conversation[0] - conversation[2]).abs() <= 1.
        && (handle[0] + handle[2] - bench[0]).abs() <= 1.,
        "resizing stays in the gutter: {handle:?} between {conversation:?} and {bench:?}");
    let grip = crate::tests::find(&rt, "work-area-resize-grip").unwrap();
    assert!(grip[0] > handle[0] && grip[0] + grip[2] < handle[0] + handle[2]);
    rt.pointer_move(handle[0] + handle[2] / 2., handle[1] + handle[3] / 2.);
    settle_app(&mut rt);
    assert_eq!(crate::tests::find(&rt, "work-area-resize-grip"), Some(grip));
    assert_eq!(crate::tests::find(&rt, "work-area-resize"), Some(handle));

    // Expanding does not pop open the mini chat. It is available on request.
    rt.key(chord('b', true));
    settle_app(&mut rt);
    assert!(rt.state.work_area_state.bench.expanded && !on(&rt, "mini-chat"));
    assert_eq!(rt.state.browser.occluder(), None);
    click_app(&mut rt, "work-area-mini-chat-toggle");
    assert!(on(&rt, "mini-chat-header") && on(&rt, "transcript") && on(&rt, "message"));
    assert_eq!(rt.state.editor.text, "half-written reply");
    let [x, y, w, h] = rt.state.browser.occluder().expect("the page makes room for the chat");
    assert!(w == 384. && h > 100. && x > 0. && y > 0.);

    let composer_inside = |rt: &Runtime<crate::State>| {
        let [cx, cy, cw, ch] = crate::tests::find(rt, "message").unwrap();
        let [x, y, w, h] = rt.state.browser.occluder().unwrap();
        assert!(cx >= x && cy >= y && cx + cw <= x + w + 1. && cy + ch <= y + h + 1.,
            "composer {cx},{cy},{cw},{ch} outside browser cutout {x},{y},{w},{h}");
    };
    composer_inside(&rt);

    // Compact keeps only the draft; expand brings the history back.
    click_app(&mut rt, "mini-chat-size");
    assert!(on(&rt, "message") && !on(&rt, "transcript"));
    let compact = crate::tests::find(&rt, "mini-chat").unwrap();
    composer_inside(&rt);
    assert!(compact[3] > 92. && compact[3] < h && (compact[1] + compact[3] - y - h).abs() < 1., "compact frame {compact:?}");
    click_app(&mut rt, "mini-chat-size");
    assert!(on(&rt, "transcript"));

    // Hide and ⌘M back, without leaving the Work area.
    click_app(&mut rt, "mini-chat-close");
    assert!(!on(&rt, "mini-chat") && rt.state.work_area);
    assert_eq!(rt.state.browser.occluder(), None);
    rt.key(chord('m', false));
    settle_app(&mut rt);
    assert!(on(&rt, "mini-chat"));

    // Restore returns to the same split with the draft intact.
    click_app(&mut rt, "work-area-size-toggle");
    assert!(!rt.state.work_area_state.bench.expanded && on(&rt, "conversation-pane") && !on(&rt, "mini-chat"));
    assert_eq!(rt.state.editor.text, "half-written reply");
}

#[test]
fn sidebar_switches_mini_chat_without_leaving_the_expanded_work_area() {
    let mut rt = app(1400.);
    rt.state.catalog = sample_catalog();
    rt.state.insights.projects_open = true;
    rt.state.editor = rune::TextEdit::new("main draft");
    rt.state.open_work_area();
    rt.invalidate();
    settle_app(&mut rt);
    click_app(&mut rt, "work-area-size-toggle");

    click_app(&mut rt, "main");
    assert!(rt.state.work_area_state.bench.expanded && on(&rt, "mini-chat"));
    click_app(&mut rt, "project/bot-demo");
    assert_eq!(rt.state.page, crate::Page::Project("bot-demo".into()));
    assert!(rt.state.work_area_state.bench.expanded && on(&rt, "mini-chat"));
    rt.state.editor = rune::TextEdit::new("project draft");
    rt.state.editor.set_selection(2, 7);
    click_app(&mut rt, "mini-chat-close");
    click_app(&mut rt, "main");
    assert_eq!(rt.state.page, crate::Page::Main);
    assert_eq!(rt.state.editor.text, "main draft");
    assert!(rt.state.work_area_state.bench.expanded && on(&rt, "mini-chat"));
    click_app(&mut rt, "mini-chat-size");
    click_app(&mut rt, "project/bot-demo");
    assert_eq!(rt.state.editor.text, "project draft");
    assert_eq!((rt.state.editor.anchor, rt.state.editor.focus), (2, 7));
    assert!(rt.state.work_area_state.bench.expanded && on(&rt, "mini-chat") && on(&rt, "transcript"));
}

#[test]
fn mini_chat_preserves_the_open_project_thread_and_draft() {
    let mut rt = app(1400.);
    rt.state.catalog = sample_catalog();
    let project = crate::Page::Project(rt.state.catalog.project_bots[0].id.clone());
    rt.state.editor = rune::TextEdit::new("main draft");
    rt.state.open(project.clone());
    rt.state.editor = rune::TextEdit::new("project draft");
    rt.state.open_work_area();
    rt.invalidate();
    settle_app(&mut rt);
    assert_eq!(rt.state.page, project);

    click_app(&mut rt, "work-area-size-toggle");
    assert!(!on(&rt, "mini-chat"));
    click_app(&mut rt, "work-area-mini-chat-toggle");
    assert!(on(&rt, "mini-chat"));
    assert_eq!(rt.state.page, project);
    assert_eq!(rt.state.editor.text, "project draft");
    rt.state.editor = rune::TextEdit::new("updated project draft");

    click_app(&mut rt, "work-area-size-toggle");
    assert_eq!(rt.state.page, project);
    assert_eq!(rt.state.editor.text, "updated project draft");
    assert_eq!(rt.state.draft_text(&crate::Page::Main), "main draft");
}

#[test]
fn opening_work_area_preserves_the_personas_directory_and_the_underlying_thread() {
    for width in [1400., 900.] {
        let mut rt = app(width);
        rt.state.catalog = sample_catalog();
        let project = crate::Page::Project(rt.state.catalog.project_bots[0].id.clone());
        rt.state.open(project.clone());
        rt.state.open_personas();
        rt.state.work_area_state.bench.expanded = true;
        rt.invalidate();
        settle_app(&mut rt);
        rt.key(chord('e', false));
        settle_app(&mut rt);
        assert!(rt.state.show_personas);
        assert_eq!(rt.state.page, project);
        if width > 1000. {
            assert!(on(&rt, "work-area-resize"));
            assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Personas") && !e.exiting));
        }
        rt.key(chord('e', false));
        settle_app(&mut rt);
        assert!(rt.state.show_personas);
        assert_eq!(rt.state.page, project);
        assert!(!rt.state.work_area);
    }
}

#[test]
fn work_area_tabs_and_actions_share_the_traffic_lights_centerline() {
    let mut rt = app(1400.);
    rt.set_titlebar_inset(76.);
    rt.state.open_work_area();
    rt.state.work_area_state.open_simulator();
    rt.invalidate();
    settle_app(&mut rt);
    let inspect = |rt: &Runtime<crate::State>| {
        let nodes = rt.elements();
        let strips: Vec<_> = nodes.iter().filter(|e| e.key.as_deref() == Some("work-area-tabs") && !e.exiting).collect();
        assert_eq!(strips.len(), 1);
        assert!(!on(rt, "chrome-usage"));
        let [pane_x, _, _] = track(rt, "work-area-page").unwrap();
        assert!((strips[0].rect[0] - pane_x).abs() <= 1.);
        for key in ["work-area-tabs", "work-area-add", "chrome-agent-terminals", "chrome-project-changes", "work-area"] {
            let [x, y, _, h] = nodes.iter().find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            assert!(x >= 76. && (y + h / 2. - 26.).abs() < 0.5, "{key} is at {x}, {y} with height {h}");
        }
    };
    inspect(&rt);
    click_app(&mut rt, "work-area-size-toggle");
    inspect(&rt);
    click_app(&mut rt, "chrome-project-changes");
    assert!(on(&rt, "changes-menu"));
    click_app(&mut rt, "chrome-project-changes");
    assert!(!on(&rt, "changes-menu") && rt.state.work_area);
}

#[test]
fn work_toggle_stays_fixed_and_chat_actions_follow_split_pane() {
    for width in [360., 900., 1400.] {
        let mut rt = app(width);
        rt.set_titlebar_inset(76.);
        rt.poll = Some(reveal_poll);
        settle_app(&mut rt);
        let toggle = track(&rt, "work-area").unwrap();
        let actions = track(&rt, "chrome-actions").unwrap();
        for (key, frames) in [('e', 8), ('e', 5), ('e', 35), ('b', 8), ('b', 35), ('e', 35)] {
            rt.key(chord(key, false));
            for _ in 0..frames {
                rt.frame(1. / 60.);
                assert_eq!(track(&rt, "work-area").unwrap(), toggle);
                let [x, w, _] = track(&rt, "work-area-chrome-viewport").unwrap();
                assert!(x + w <= toggle[0] - 7.5);
                assert!(track(&rt, "work-area-chrome-lane").unwrap()[0] >= 76.);
            }
            if frames < 35 { continue; }
            let current = track(&rt, "chrome-actions").unwrap();
            if rt.state.work_area && rt.state.work_area_state.bench.split() {
                let pane_x = track(&rt, "work-area-page").unwrap()[0];
                let gap = pane_x - current[0] - current[1];
                assert!((0.0..=12.).contains(&gap), "gap {gap} at {width}");
            } else {
                assert!((current[0] - actions[0]).abs() <= 1.);
            }
        }
    }
}

fn click_app(rt: &mut Runtime<crate::State>, key: &str) {
    let [x, y, w, h] = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("no {key}")).rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    settle_app(rt);
}

#[test]
fn mini_chat_restores_the_same_row_after_hiding_or_minimizing() {
    for windowed in [true, false] {
        let mut rt = app(1440.);
        rt.update(|s, _| {
            s.messages = (0..50).map(|i| serde_json::from_value(json!({
                "role": "assistant", "id": format!("reply-{i}"),
                "text": format!("Reply {i}\n\n{}", "A fixture message with a varying height. ".repeat(3 + i % 4)),
            })).unwrap()).collect();
            s.history_loaded = true;
            s.transcript_windowed = Some(windowed);
        });
        rt.key(chord('e', false));
        settle_app(&mut rt);
        click_app(&mut rt, "work-area-size-toggle");
        click_app(&mut rt, "work-area-mini-chat-toggle");
        let [x, y, w, h] = crate::tests::find(&rt, "transcript").unwrap();
        for _ in 0..8 {
            rt.wheel(x + w / 2., y + h / 2., 140.);
            rt.frame(1. / 60.);
        }
        let (key, y) = rt.state.transcript_row.borrow().clone().unwrap();
        assert!(rt.state.away_from_latest);
        for button in ["work-area-mini-chat-toggle", "mini-chat-size"] {
            click_app(&mut rt, button);
            assert!(!on(&rt, "transcript"));
            click_app(&mut rt, button);
            let (restored, restored_y) = rt.state.transcript_row.borrow().clone().unwrap();
            assert_eq!(restored, key, "{button}, windowed={windowed}");
            assert!((restored_y - y).abs() <= 1., "{button}: {y} → {restored_y}");
        }
    }
}

#[test]
fn narrower_windows_show_one_view_at_a_time() {
    // Below the split width the Work area fills the panel; mini chat remains opt-in.
    let mut rt = app(900.);
    rt.key(chord('e', false));
    settle_app(&mut rt);
    assert!(on(&rt, "work-area-page") && !on(&rt, "mini-chat") && !on(&rt, "work-area-size-toggle"));
    rt.key(chord('b', true));
    assert!(!rt.state.work_area_state.bench.expanded);

    // Phone width: the Work area alone, no mini chat or its toggle.
    let mut rt = app(600.);
    rt.key(chord('e', false));
    settle_app(&mut rt);
    assert!(on(&rt, "work-area-page") && !on(&rt, "mini-chat") && !on(&rt, "conversation-pane"));
    assert!(!on(&rt, "work-area-mini-chat-toggle"));
}

#[test]
fn closing_the_work_area_keeps_its_tabs_and_asks_once() {
    let mut wa = make_state("http://127.0.0.1:9");
    wa.open_browser();
    let tabs = wa.tabs.len();
    assert!(!wa.take_close_request());
    wa.request_close();
    assert!(wa.take_close_request());
    assert!(!wa.take_close_request());
    assert_eq!(wa.tabs.len(), tabs);
}

/// Only the Work area's reveal, so these frames show its motion without host traffic.
fn reveal_poll(s: &mut crate::State, now: f64, tx: &mut Tx) -> bool {
    s.poll_work_area_reveal(now, tx)
}

/// `[x, w, opacity]` of `key` this frame, if mounted.
fn track(rt: &Runtime<crate::State>, key: &str) -> Option<[f32; 3]> {
    rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key))
        .map(|e| [e.rect[0], e.rect[2], e.opacity * e.layer_opacity])
}

fn frames(rt: &mut Runtime<crate::State>, n: usize, label: &str) -> Vec<([f32; 3], Option<[f32; 3]>)> {
    (0..n).map(|i| {
        rt.frame(1. / 60.);
        let panel = track(rt, "work-area-page").expect("the Work area panel stays mounted");
        let chat = track(rt, "conversation-pane");
        eprintln!("{label} #{i:02} panel x={:7.1} w={:6.1} a={:.2} | chat {:?}", panel[0], panel[1], panel[2], chat.map(|[x, w, a]| (x.round(), w.round(), a)));
        (panel, chat)
    }).collect()
}

#[test]
fn work_area_slides_in_from_the_right_edge_and_reverses_on_one_spring() {
    // Split: the panel enters from past the right edge, at full opacity, while the conversation
    // narrows on the same spring.
    let mut rt = app(1400.);
    rt.poll = Some(reveal_poll);
    settle_app(&mut rt);
    let closed = track(&rt, "work-area-page").unwrap();
    assert!(closed[0] >= 1400., "closed panel waits past the right edge: {closed:?}");
    let lane_width = track(&rt, "work-area-chrome-lane").unwrap()[1];
    let full = track(&rt, "conversation-pane").unwrap()[1];
    rt.key(chord('e', false));
    let open = frames(&mut rt, 24, "split open");
    let check_lane = |rt: &Runtime<crate::State>| {
        let [x, w, _] = track(rt, "work-area-chrome-lane").unwrap();
        assert!((w - lane_width).abs() < 1., "tab strip resized during slide: {lane_width} → {w}");
        assert!((x - track(rt, "work-area-page").unwrap()[0]).abs() < 1.);
    };
    check_lane(&rt);
    let xs: Vec<f32> = open.iter().map(|(p, _)| p[0]).collect();
    assert!(xs[1] > xs[23] + 100. && xs.windows(2).all(|w| w[1] <= w[0] + 0.5), "slides left monotonically: {xs:?}");
    assert!(open.iter().all(|(p, _)| p[2] > 0.99), "no fade");
    let widths: Vec<f32> = open.iter().map(|(_, c)| c.unwrap()[1]).collect();
    assert!(widths[1] < full && widths[1] > widths[23] + 20., "conversation resizes with it: {widths:?}");
    settle_app(&mut rt);
    let rest = track(&rt, "work-area-page").unwrap();
    let chat = track(&rt, "conversation-pane").unwrap();
    assert!((chat[0] + chat[1] + 12. - rest[0]).abs() < 13., "the panel meets the conversation: {chat:?} {rest:?}");

    // Rapid reversal: close part way into an open; the panel turns back from where it is.
    rt.key(chord('e', false));
    settle_app(&mut rt);
    rt.key(chord('e', false));
    let first = frames(&mut rt, 6, "reverse open");
    check_lane(&rt);
    rt.key(chord('e', false));
    let back = frames(&mut rt, 24, "reverse close");
    check_lane(&rt);
    let turn = first.last().unwrap().0[0];
    assert!((back[0].0[0] - turn).abs() < 40., "no jump at the reversal: {turn} → {}", back[0].0[0]);
    assert!(back.iter().all(|(p, _)| p[2] > 0.99));
    assert!(back[23].0[0] > turn + 100.);
    settle_app(&mut rt);
    assert!(track(&rt, "work-area-page").unwrap()[0] >= 1400.);
    assert!((track(&rt, "conversation-pane").unwrap()[1] - full).abs() < 1.);

    // Expanded: the panel covers the conversation, which stays under it only while it slides.
    let chat_x = track(&rt, "conversation-pane").unwrap()[0];
    rt.update(|s, _| {
        s.open_work_area();
        s.work_area_state.bench.expanded = true;
    });
    let over = frames(&mut rt, 20, "expanded open");
    assert!(over[1].0[0] > over[19].0[0] + 100. && over.iter().all(|(p, c)| p[2] > 0.99 && c.is_some_and(|c| (c[0] - chat_x).abs() < 1.)),
        "the conversation stays in place under the sliding panel");
    settle_app(&mut rt);
    assert!(!on(&rt, "mini-chat"), "expansion keeps mini chat closed");
    click_app(&mut rt, "work-area-mini-chat-toggle");
    assert!(on(&rt, "mini-chat"), "the conversation moves into mini chat only when opened");
    rt.key(chord('e', false));
    let out = frames(&mut rt, 20, "expanded close");
    assert!(out[19].0[0] > out[1].0[0] + 100. && out.iter().all(|(p, c)| p[2] > 0.99 && c.is_some_and(|c| c[2] > 0.99)),
        "the conversation the panel uncovers is already there");

    // Reduced motion lands at once, without a fade.
    let mut rt = app(1400.);
    rt.poll = Some(reveal_poll);
    rt.set_system_reduced_motion(true);
    settle_app(&mut rt);
    rt.key(chord('e', false));
    let snap = frames(&mut rt, 3, "reduced open");
    assert!((snap[0].0[0] - snap[2].0[0]).abs() < 0.5 && snap[0].0[0] < 1400. && snap[0].0[2] > 0.99, "{snap:?}");

    // Narrow: one view at a time, sliding over the conversation the same way.
    let mut rt = app(600.);
    rt.poll = Some(reveal_poll);
    settle_app(&mut rt);
    rt.key(chord('e', false));
    let narrow = frames(&mut rt, 20, "narrow open");
    assert!(narrow[1].0[0] > narrow[19].0[0] + 100. && narrow.iter().all(|(p, c)| p[2] > 0.99 && c.is_some()));
    settle_app(&mut rt);
    assert!(track(&rt, "conversation-pane").is_none());
}

#[test]
fn reduced_motion_hides_the_conversation_on_the_first_full_width_work_frame() {
    let mut rt = app(600.);
    rt.poll = Some(reveal_poll);
    rt.set_system_reduced_motion(true);
    settle_app(&mut rt);
    assert!(on(&rt, "conversation-pane"));

    for _ in 0..2 {
        rt.key(chord('e', false));
        rt.frame(1. / 60.);
        assert!(rt.state.work_area && on(&rt, "work-area-page"));
        assert!(
            !on(&rt, "conversation-pane"),
            "a panel that is already at its final bounds must not leave a separate conversation mounted behind it"
        );
        rt.key(chord('e', false));
        rt.frame(1. / 60.);
        assert!(!rt.state.work_area && on(&rt, "conversation-pane"));
    }
}

#[test]
fn work_area_divider_follows_the_panel_in_both_directions() {
    let mut rt = app(1400.);
    rt.poll = Some(reveal_poll);
    settle_app(&mut rt);
    let x = |rt: &Runtime<crate::State>| track(rt, "work-area-resize").unwrap()[0];
    let parked = x(&rt);
    assert!(parked >= 1400.);
    rt.key(chord('e', false));
    rt.frame(1. / 60.);
    let opening = x(&rt);
    settle_app(&mut rt);
    let open = x(&rt);
    assert!(open < opening && opening < parked);
    rt.key(chord('e', false));
    rt.frame(1. / 60.);
    let closing = x(&rt);
    assert!(open < closing && closing < parked);
    settle_app(&mut rt);
    // The longer slide should be visually parked by the end of the reveal.
    assert!((x(&rt) - parked).abs() < 0.1);
    settle_app(&mut rt);
    assert_eq!(x(&rt), parked);
}

#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
#[test]
fn browser_slides_with_work_tabs_and_keeps_its_viewport_size() {
    let mut rt = app(1400.);
    rt.poll = Some(reveal_poll);
    rt.state.browser.new_tab("https://example.com/");
    rt.state.work_area_state.show_browser();
    settle_app(&mut rt);
    for opening in [true, false] {
        rt.key(chord('e', false));
        let mut positions = Vec::new();
        for _ in 0..20 {
            rt.frame(1. / 60.);
            let drawn = crate::tests::find(&rt, "browser-viewport").expect("page stays mounted during slide");
            let pane = track(&rt, "work-area-page").unwrap();
            let tabs = track(&rt, "work-area-tabs").unwrap();
            assert_eq!(rt.state.browser.native_rect(), drawn);
            assert!((tabs[0] - pane[0]).abs() <= 1., "tabs {tabs:?}, pane {pane:?}");
            assert!((drawn[0] - pane[0] - 1.).abs() <= 1., "page {drawn:?}, pane {pane:?}");
            positions.push(drawn);
        }
        let travel = positions[0][0] - positions[19][0];
        assert!(if opening { travel > 150. } else { travel < -150. }, "{positions:?}");
        assert!(positions.iter().all(|r| (r[2] - positions[0][2]).abs() < 1.));
        settle_app(&mut rt);
        assert_eq!(on(&rt, "browser-viewport"), opening);
    }
}

#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
#[test]
fn browser_expansion_keeps_one_opaque_page_and_no_fading_conversation() {
    let mut rt = app(1400.);
    rt.poll = Some(reveal_poll);
    rt.state.browser.new_tab("https://example.com/");
    rt.state.work_area_state.show_browser();
    rt.key(chord('e', false));
    settle_app(&mut rt);
    let split = rt.state.browser.native_rect();
    for expand in [true, false] {
        if expand {
            let [x, y, w, h] = crate::tests::find(&rt, "work-area-size-toggle").unwrap();
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
        } else {
            rt.key(chord('b', true));
        }
        for _ in 0..24 {
            rt.frame(1. / 60.);
            let elements = rt.elements();
            let pages: Vec<_> = elements.iter().filter(|e| e.key.as_deref() == Some("browser-viewport")).collect();
            let chat: Vec<_> = elements.iter().filter(|e| e.key.as_deref() == Some("conversation-pane")).collect();
            assert_eq!(pages.len(), 1);
            let page = pages[0];
            assert!(!page.exiting && page.opacity * page.layer_opacity > 0.99);
            assert_eq!(page.rect, rt.state.browser.native_rect());
            assert_eq!(page.rect[2] > split[2] + 100., expand);
            assert_eq!(chat.len(), usize::from(!expand));
            assert!(chat.iter().all(|e| !e.exiting && e.opacity * e.layer_opacity > 0.99));
        }
    }
}

/// A disposable `/api/workbench/live-pages` that counts reads and can answer slowly or fail.
struct LivePagesServer {
    endpoint: String,
    body: Arc<std::sync::Mutex<(&'static str, String)>>,
    reads: Arc<std::sync::atomic::AtomicUsize>,
    delay_ms: Arc<std::sync::atomic::AtomicU64>,
    stop: Arc<AtomicBool>,
}

impl LivePagesServer {
    fn start(body: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let shared = Arc::new(std::sync::Mutex::new(("200 OK", body.to_owned())));
        let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let delay_ms = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (body, count, delay, done) = (shared.clone(), reads.clone(), delay_ms.clone(), stop.clone());
        thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                };
                let _ = stream.set_nonblocking(false);
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|n| n > 0) && line != "\r\n" {
                    line.clear();
                }
                thread::sleep(Duration::from_millis(delay.load(Ordering::Relaxed)));
                count.fetch_add(1, Ordering::SeqCst);
                let (status, body) = body.lock().unwrap().clone();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Self { endpoint, body: shared, reads, delay_ms, stop }
    }
    fn reads(&self) -> usize {
        self.reads.load(Ordering::SeqCst)
    }
    fn answer(&self, status: &'static str, body: &str) {
        *self.body.lock().unwrap() = (status, body.to_owned());
    }
}

impl Drop for LivePagesServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[test]
fn a_new_tab_keeps_discovering_live_pages_without_redrawing_unchanged_lists() {
    use crate::work_area_project::state::{LIVE_PAGES_NEW_TAB, LIVE_PAGES_PROJECT};
    let first = r#"[{"projectId":"nfl","name":"NFL Pick'em","url":"http://host.example.ts.net:3002/"}]"#;
    let server = LivePagesServer::start("[]");
    let catalog = Catalog::default();
    let mut wa = make_state(&server.endpoint);
    let (wake, answers) = std::sync::mpsc::channel();
    wa.project_jobs.set_waker(Arc::new(move || {
        let _ = wake.send(());
    }));
    let land_live_reads = |wa: &mut WorkAreaState, reads| {
        answers.recv_timeout(Duration::from_secs(3)).expect("live pages result did not land");
        assert_eq!(server.reads(), reads);
        wa.poll(&catalog, true)
    };
    let t0 = Instant::now();

    // Nothing on screen lists live pages: nothing is read.
    assert_eq!(wa.refresh_live_pages(false, false, t0), None);
    thread::sleep(Duration::from_millis(30));
    assert_eq!(server.reads(), 0);

    // Showing a New tab reads at once, then waits out the interval.
    assert_eq!(wa.refresh_live_pages(true, false, t0), Some(LIVE_PAGES_NEW_TAB));
    assert!(!land_live_reads(&mut wa, 1), "an unchanged empty list redrew");
    let half = t0 + LIVE_PAGES_NEW_TAB / 2;
    assert_eq!(wa.refresh_live_pages(true, false, half), Some(LIVE_PAGES_NEW_TAB / 2));
    thread::sleep(Duration::from_millis(30));
    assert_eq!(server.reads(), 1);

    // A dev server that starts while the tab is open appears on the next pass.
    server.answer("200 OK", first);
    let t1 = t0 + LIVE_PAGES_NEW_TAB;
    wa.refresh_live_pages(true, false, t1);
    assert!(land_live_reads(&mut wa, 2));
    assert_eq!(wa.project_jobs.live_pages.len(), 1);
    assert_eq!(wa.project_jobs.live_pages[0].url, "http://host.example.ts.net:3002/");

    // The same list again is not a change.
    let t2 = t1 + LIVE_PAGES_NEW_TAB;
    wa.refresh_live_pages(true, false, t2);
    assert!(!land_live_reads(&mut wa, 3));

    // A slow host never gets a second read stacked on the first.
    server.delay_ms.store(300, Ordering::Relaxed);
    let t3 = t2 + LIVE_PAGES_NEW_TAB;
    wa.refresh_live_pages(true, false, t3);
    wa.refresh_live_pages(true, false, t3 + LIVE_PAGES_NEW_TAB);
    wa.refresh_live_pages(true, false, t3 + LIVE_PAGES_NEW_TAB * 2);
    land_live_reads(&mut wa, 4);
    thread::sleep(Duration::from_millis(350));
    assert_eq!(server.reads(), 4);
    server.delay_ms.store(0, Ordering::Relaxed);

    // One failed pass keeps the last verified list on screen.
    server.answer("500 Internal Server Error", r#"{"error":"scan failed"}"#);
    let t4 = t3 + LIVE_PAGES_NEW_TAB * 3;
    wa.refresh_live_pages(true, false, t4);
    assert!(!land_live_reads(&mut wa, 5));
    assert_eq!(wa.project_jobs.live_pages.len(), 1);

    // Leaving stops reads; a project tab reads less often; a New tab again reads at once.
    server.answer("200 OK", first);
    let t5 = t4 + LIVE_PAGES_NEW_TAB;
    assert_eq!(wa.refresh_live_pages(false, false, t5), None);
    assert_eq!(wa.refresh_live_pages(false, false, t5 + LIVE_PAGES_PROJECT), None);
    thread::sleep(Duration::from_millis(30));
    assert_eq!(server.reads(), 5);
    assert_eq!(wa.refresh_live_pages(false, true, t5), Some(LIVE_PAGES_PROJECT));
    land_live_reads(&mut wa, 6);
    let t6 = t5 + Duration::from_secs(1);
    assert_eq!(wa.refresh_live_pages(true, false, t6), Some(LIVE_PAGES_NEW_TAB));
    land_live_reads(&mut wa, 7);
}

#[test]
fn project_chat_pull_requests_keep_the_conversation_and_draft() {
    let server = MockWorkbenchServer::start(false);
    for (width, rail_hidden, embedded) in [
        (1240., false, false), (1240., true, false), (900., true, false),
        (504., false, false), (390., false, false), (390., false, true),
    ] {
        let mut rt = app(width);
        rt.state.catalog = sample_catalog();
        rt.state.work_area_state = make_state(&server.endpoint);
        rt.state.rail_hidden = rail_hidden;
        rt.state.embedded = embedded;
        if embedded {
            rt.set_safe_area([24., 16., 18., 12.]);
        }
        let channel = crate::Page::Project(rt.state.catalog.project_bots[0].id.clone());
        rt.state.open(channel.clone());
        rt.state.editor = rune::TextEdit::new("Unsent project message");
        rt.invalidate();
        settle_app(&mut rt);
        let nodes = rt.elements();
        let rect = |key| nodes.iter().find(|e| e.key.as_deref() == Some(key) && !e.exiting).unwrap().rect;
        let [x, y, w, h] = rect("project-pulls-open");
        assert_eq!(h, if embedded { 44. } else { 28. });
        for control in ["project-context-open", "open-team"] {
            if let Some(node) = nodes.iter().find(|e| e.key.as_deref() == Some(control) && !e.exiting) {
                assert_eq!((node.rect[1], node.rect[3]), (y, h), "{control} at {width}");
            }
        }
        let [left, top, header_width, height] = rect("conversation-header");
        assert!(x >= left && y >= top && x + w <= left + header_width && y + h <= top + height);
        assert!(x > left + header_width / 2.);
        assert!(on(&rt, "transcript"));
        click_app(&mut rt, "project-pulls-open");
        if !embedded {
            wait_until(&mut rt.state.work_area_state, &rt.state.catalog, |wa| {
                matches!(wa.active_tab().map(|tab| &tab.kind), Some(WorkTabKind::Project(p))
                    if p.pulls_only && p.extra.pulls.shown().is_some())
            });
            rt.invalidate();
            settle_app(&mut rt);
            assert!(on(&rt, "pull-17") && rt.state.work_area);
            assert!(!on(&rt, "project-pulls-pane"));
            if width >= crate::work_area::Bench::SPLIT_MIN_WINDOW {
                assert!(rt.state.work_area_state.bench.split() && on(&rt, "transcript"), "{width}");
                if !rail_hidden { crate::tests::capture_surface(&mut rt, "project-prs", width as u32, 820); }
            }
            assert_eq!(rt.state.page, channel);
            rt.state.close_work_area();
            assert_eq!(rt.state.editor.text, "Unsent project message");
            continue;
        }
        rt.state.work_area_state.refresh_visible_pulls(true, false, Instant::now());
        wait_until(&mut rt.state.work_area_state, &rt.state.catalog, |wa| {
            wa.inset_pull_project().is_some_and(|(_, p)| p.extra.pulls.shown().is_some())
        });
        rt.invalidate();
        settle_app(&mut rt);
        assert!(on(&rt, "pull-17"));
        assert!(!on(&rt, "transcript") && !rt.state.work_area);
        assert_eq!(rt.state.page, channel);

        let nodes = rt.elements();
        let node = |key| nodes.iter().find(|e| e.key.as_deref() == Some(key) && !e.exiting).unwrap();
        let back = node("project-pulls-back");
        let [back_x, back_y, back_w, back_h] = back.rect;
        let title = nodes.iter().find(|e| e.text.as_deref() == Some("Pull requests") && !e.exiting).unwrap();
        let [title_x, title_y, title_w, title_h] = title.rect;
        let search_x = node("pulls-search").rect[0];
        let [pane_x, _, pane_w, _] = node("project-pulls-pane").rect;
        let expected_x = search_x;
        assert!((back_x - expected_x).abs() <= 0.5,
            "at {width} pt (rail hidden: {rail_hidden}, embedded: {embedded}), Chat starts at {back_x} pt, expected {expected_x} pt");
        assert!((title_x - back_x - back_w - 10.).abs() <= 0.5);
        assert!((title_y + title_h / 2. - back_y - back_h / 2.).abs() <= 0.5);
        assert!(!title.text_cut && title_x + title_w <= pane_x + pane_w);
        if embedded {
            assert!(pane_x >= 12. && pane_x + pane_w <= width - 16.);
        }
        assert_eq!(back.role, "button");
        assert_eq!(back.label.as_deref(), Some("Back to messages"));
        assert!(back.focusable && back.focused);
        assert_eq!(back_h, if width < 720. { 44. } else { 28. });
        click_app(&mut rt, "project-pulls-back");
        assert!(on(&rt, "transcript") && !on(&rt, "project-pulls-pane"));
        assert_eq!(rt.presented_focus_key(), Some("project-pulls-open"));
        assert_eq!(rt.state.editor.text, "Unsent project message");
    }
}

#[test]
fn linked_pr_opens_only_the_matching_repository_in_the_work_area() {
    let server = MockWorkbenchServer::start(false);
    let mut rt = app(1360.);
    rt.state.catalog = sample_catalog();
    rt.state.work_area_state = make_state(&server.endpoint);
    rt.state.open(crate::Page::Project("bot-demo".into()));
    let link = "https://github.com/tot-fixture/demo/pull/17";
    assert_eq!(rt.state.route_chat_link(link), crate::ChatLink::InApp);
    let wa = &mut rt.state.work_area_state;
    let id = wa.active_tab().unwrap().id;
    wait_until(wa, &rt.state.catalog, |wa| {
        matches!(wa.active_tab().map(|tab| &tab.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().is_some_and(|pull| pull.detail.is_some()))
    });
    assert_eq!(wa.take_open_url(), None);
    rt.invalidate();
    settle_app(&mut rt);
    assert!(on(&rt, "transcript") && on(&rt, "pull-detail-17") && on(&rt, "pull-tab-summary"));
    crate::tests::capture_surface(&mut rt, "linked-pr", 1360, 820);
    rt.state.work_area_state.pull_comment_edit(id).insert("Unsent");
    rt.state.route_chat_link("https://github.com/another/project/pull/17");
    let wa = &mut rt.state.work_area_state;
    assert_ne!(wa.active_tab().unwrap().id, id);
    wait_until(wa, &rt.state.catalog, |wa| {
        matches!(wa.active_tab().map(|tab| &tab.kind), Some(WorkTabKind::Project(p))
            if p.extra.pull.as_ref().is_some_and(|pull| pull.error.is_some() && pull.detail.is_none()))
    });
    rt.state.route_chat_link(link);
    let wa = &mut rt.state.work_area_state;
    assert_eq!(wa.active_tab().unwrap().id, id);
    assert_eq!(wa.pull_comment_edit(id).text, "Unsent");
}

/// Compare the input-to-layout path on the same machine and build profile.
#[test]
#[ignore = "local timing fixture"]
fn developer_typing_latency() {
    for surface in ["chat", "source", "diff", "palette"] {
        let mut rt = app(1440.);
        rt.update(|s, tx| {
            s.history_loaded = true;
            s.transcript_windowed = Some(true);
            s.messages = serde_json::from_value(json!((0..120).map(|i| json!({
                "id": format!("m{i}"), "role": if i % 2 == 0 { "user" } else { "assistant" },
                "text": format!("Investigate changes in `src/module{i}.rs` and check for regressions."),
            })).collect::<Vec<_>>())).unwrap();
            if surface == "palette" {
                s.catalog = serde_json::from_value(json!({"projectBots": (0..30).map(|i| json!({
                    "id":format!("p{i}"), "name":format!("Repository {i}"),
                    "settledWorkers": (0..20).map(|j| json!({"threadId":format!("{i}-{j}"),
                        "title":format!("Investigate changes {j}")})).collect::<Vec<_>>()
                })).collect::<Vec<_>>() })).unwrap();
                crate::workspace_view::project_palette::open(s, tx, None);
                return;
            }
            if surface != "chat" {
                s.open_work_area();
                let wa = &mut s.work_area_state;
                wa.open_project("demo", "Demo");
                let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
                if surface == "source" {
                    p.selected_file = Some("src/lib.rs".into());
                    p.file_content = Some(serde_json::from_value(json!({"kind":"text",
                        "text":"fn sample() -> usize { 42 }\n".repeat(2000)})).unwrap());
                } else {
                    p.view = ProjectSubView::Changes;
                    p.selected_change = Some("src/lib.rs".into());
                    p.change_diff = Some(format!("@@ -1,500 +1,500 @@\n{}", "-fn old() {}\n+fn new() {}\n".repeat(500)));
                }
            }
            tx.focus_when_shown("message", false);
        });
        for _ in 0..4 { rt.frame(0.016); }
        let mut samples = Vec::new();
        let input = if surface == "palette" { "@investigate changes" } else { "investigate changes" };
        for ch in input.chars() {
            let start = Instant::now();
            rt.key(KeyEvent { key: Key::Text(ch.to_string()), mods: Mods::default() });
            rt.frame(0.016);
            samples.push(start.elapsed().as_secs_f64() * 1000.);
        }
        samples.sort_by(f64::total_cmp);
        println!("{surface} median_ms={:.2} p95_ms={:.2} elements={}", samples[samples.len()/2],
            samples[samples.len()*95/100], rt.elements().len());
        if surface == "palette" {
            assert!(on(&rt, "palette-worker/p0/0-0"));
        } else {
            assert_eq!(rt.state.editor.text, input);
            if surface == "source" { assert!(on(&rt, "file-source-lines")); }
            if surface == "diff" { assert!(on(&rt, "change-diff-lines")); }
        }
    }
}

#[test]
fn code_navigation_searches_beyond_the_old_preview_and_references_the_selected_target() {
    let mut rt = app(1440.);
    rt.update(|s, _| {
        s.open_work_area();
        let wa = &mut s.work_area_state;
        wa.open_project("demo", "Demo");
        let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
        p.target = "thread:active".into();
        p.selected_file = Some("src/example.rs".into());
        p.file_content = Some(serde_json::from_value(json!({"kind":"text",
            "text":format!("needle\n{}Needle", "let x = 42;\n".repeat(2600))})).unwrap());
    });
    settle_app(&mut rt);
    click_app(&mut rt, "file-find");
    rt.key(KeyEvent { key: Key::Text("needle".into()), mods: Mods::default() });
    settle_app(&mut rt);
    click_app(&mut rt, "code-next");
    settle_app(&mut rt);
    let y = crate::tests::find(&rt, "file-source-line-2602").unwrap()[1];
    assert!((0. ..820.).contains(&y), "line outside pane at {y}");
    click_app(&mut rt, "code-reference-source-2602");
    assert_eq!(rt.state.work_area_state.take_reference().as_deref(),
        Some("`src/example.rs:2602` in Demo [thread:active]"));
    rt.key(chord('g', false));
    settle_app(&mut rt);
    rt.key(KeyEvent { key: Key::Text("1234".into()), mods: Mods::default() });
    settle_app(&mut rt);
    assert!(on(&rt,"file-source-line-1234"));
    crate::tests::capture_surface(&mut rt, "source-navigation", 1440, 820);
    rt.update(|s,_| {
        let wa = &mut s.work_area_state;
        let id = wa.active_tab().unwrap().id;
        wa.open_file_tab(id, "other.rs");
    });
    settle_app(&mut rt);
    rt.update(|s,_| s.work_area_state.select_tab(0));
    settle_app(&mut rt);
    assert!(on(&rt,"file-source-line-1234"), "return to the same source position");
    rt.key(KeyEvent {key: Key::Escape, mods: Mods::default()});
    settle_app(&mut rt);
    assert!(rt.state.work_area && !on(&rt,"code-find-input"));
}

#[test]
fn changed_file_filter_and_navigation_stay_in_the_filtered_set() {
    let mut rt = app(1440.);
    rt.update(|s,_| {
        s.open_work_area();
        let wa = &mut s.work_area_state;
        wa.open_project("demo", "Demo");
        let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
        p.view = ProjectSubView::Changes;
        p.changes_files = (0..50).map(|i| crate::work_area_client::ChangeFile {
            path: format!("src/{}.rs",i), status:"modified".into(), previous_path:None,
            additions:Some(1),deletions:Some(1)
        }).collect::<Vec<_>>().into();
    });
    settle_app(&mut rt);
    click_app(&mut rt, "changes-filter");
    rt.key(KeyEvent { key: Key::Text("1.rs".into()), mods: Mods::default() });
    settle_app(&mut rt);
    assert!(!on(&rt,"change-entry-src/0.rs"));
    click_app(&mut rt, "change-entry-src/1.rs");
    click_app(&mut rt, "diff-next");
    assert!(matches!(&rt.state.work_area_state.active_tab().unwrap().kind, WorkTabKind::Project(p)
        if p.selected_change.as_deref() == Some("src/11.rs")));
}

#[test]
fn worker_diff_references_return_to_the_project_draft_with_correct_line_numbers() {
    let mut rt = app(1440.);
    let project = crate::Page::Project("demo".into());
    rt.update(|s, _| {
        s.catalog = serde_json::from_value(json!({"projectBots":[{"id":"demo", "name":"Demo",
            "workers":[{"threadId":"worker","title":"Investigate","status":"working"}]}]})).unwrap();
        s.open(project.clone());
        s.editor = rune::TextEdit::new("Please review");
        s.open(crate::Page::Worker { project: "demo".into(), thread: "worker".into() });
        s.open_work_area();
        let wa = &mut s.work_area_state;
        wa.open_project("demo", "Demo");
        let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
        p.view = ProjectSubView::Changes;
        p.target = "thread:worker".into();
        p.selected_change = Some("src/example.rs".into());
        p.change_diff = Some("@@ -40,2 +42,2 @@\n same\n-before\n+after".into());
    });
    settle_app(&mut rt);
    click_app(&mut rt, "code-reference-before-41");
    rt.update(|s, tx| { crate::poll(s, 0., tx); });
    settle_app(&mut rt);
    assert_eq!(rt.state.page, project);
    assert_eq!(rt.state.editor.text, "Please review");
    assert!(rt.state.composed_text().contains("`src/example.rs:41` (before change) in Demo [thread:worker]"));
    click_app(&mut rt, "code-reference-after-43");
    rt.update(|s, tx| { crate::poll(s, 0., tx); });
    assert!(rt.state.composed_text().contains("`src/example.rs:43` (after change) in Demo [thread:worker]"));
}

#[test]
fn geist_project_code_preserves_source_and_patch_text() {
    for diff in [false, true] {
        let mut rt = app(1600.);
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(crate::APP_FAMILIES.0, crate::APP_FAMILIES.1);
        rt.update(|s, _| {
            s.open_work_area();
            let wa = &mut s.work_area_state;
            wa.open_project("demo", "Demo");
            let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
            let path = "src/tasks.ts";
            if diff {
                p.view = ProjectSubView::Changes;
                p.selected_change = Some(path.into());
                p.change_diff = Some("@@ -1,4 +1,5 @@\n export function summarize(tasks: Task[]) {\n-  const count = tasks.length;\n-  return count + \" tasks\";\n+  // Hide completed tasks\n+  const count = tasks.filter(t => !t.done).length;\n+  return count === 1 ? \"1 task\" : count + \" tasks\";\n }".into());
            } else {
                p.selected_file = Some(path.into());
                p.file_content = Some(serde_json::from_value(json!({"kind":"text",
                    "text":"export function summarize(tasks: Task[]) {\n  // Hide completed tasks\n  const count = tasks.filter(t => !t.done).length;\n  return count === 1 ? \"1 task\" : count + \" tasks\";\n}"})).unwrap());
            }
        });
        settle_app(&mut rt);
        crate::tests::capture_surface(&mut rt, if diff { "changes" } else { "source" }, 1600, 820);
        let elements = rt.elements();
        let sample = if diff { "+  // Hide completed tasks" } else { "  // Hide completed tasks" };
        let line = elements.iter().find(|e| e.text.as_deref() == Some(sample)).unwrap();
        if !diff {
            assert_eq!(line.text_style.as_ref().unwrap().family.as_deref(), Some("Geist Mono HighlightDark"));
        }
    }
}

#[test]
fn project_search_navigates_lines_by_keyboard_and_clears_on_workspace_change() {
    let mut rt = app(1440.);
    rt.update(|s, _| {
        s.open_work_area();
        s.work_area_state.open_project("demo", "Demo");
    });
    settle_app(&mut rt);
    assert!(on(&rt, "files-search"));
    rt.key(chord('f', true));
    settle_app(&mut rt);
    assert!(on(&rt, "project-query"));
    rt.update(|s, _| {
        let wa = &mut s.work_area_state;
        let p = wa.project_tab_mut(wa.active_tab().unwrap().id).unwrap();
        p.search.query.text = "needle".into();
        p.search.page = Some(serde_json::from_value(json!({"matches":[
            {"path":"a.rs","line":1,"text":"needle"},
            {"path":"src/b.rs","line":398,"text":"let needle = 2;"}
        ], "total":20,"scanned":12,"skipped":1,"cursor":"next"})).unwrap());
    });
    settle_app(&mut rt);
    assert!(on(&rt, "project-hit-1") && on(&rt,"next-search-page"));
    for key in [Key::Down, Key::Enter] {
        rt.key(KeyEvent {key, mods: Mods::default()});
        settle_app(&mut rt);
    }
    rt.update(|s, _| {
        let wa = &mut s.work_area_state;
        let id = wa.active_tab().unwrap().id;
        let p = wa.project_tab_mut(id).unwrap();
        assert_eq!(p.selected_file.as_deref(), Some("src/b.rs"));
        assert_eq!(p.extra.document.line.map(|line|line.0), Some(398));
        wa.select_target("thread:thr-worker-1");
        let p = wa.project_tab_mut(id).unwrap();
        assert!(!p.search.open && p.search.page.is_none());
    });
}
