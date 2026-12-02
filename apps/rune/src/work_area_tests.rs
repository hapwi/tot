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
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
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
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockWorkbenchServer {
    fn start(simulator_supported: bool) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind disposable mock server");
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();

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
                        // Drain headers.
                        loop {
                            let mut line = String::new();
                            if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                                break;
                            }
                        }
                        let mut parts = request_line.split_whitespace();
                        let method = parts.next().unwrap_or("GET");
                        let target = parts.next().unwrap_or("/");
                        let (status, content_type, body): (&str, &str, Vec<u8>) =
                            route_mock(method, target, simulator_supported);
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

fn route_mock(method: &str, target: &str, simulator_supported: bool) -> (&'static str, &'static str, Vec<u8>) {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let json_ok = |val: serde_json::Value| ("200 OK", "application/json", val.to_string().into_bytes());
    match (method, path) {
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
        ("GET", "/api/agent") => json_ok(json!({
            "items": [
                { "id": "m1", "type": "user_message", "text": "Fix the header alignment" },
                { "id": "m2", "type": "assistant_message", "text": "Updated the header spacing and verified." }
            ]
        })),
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

    // Open Agent tab and verify transcript loads + Open in chat target.
    let cand = wa.catalog_agents[0].clone();
    wa.open_agent(&cand);
    wait_until(&mut wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Agent(a)) if a.messages.len() == 2)
    });
    wa.request_open_in_chat(cand.project_bot_id.clone(), cand.thread_id.clone());
    assert_eq!(wa.take_open_page().unwrap().thread_id, "thr-worker-1");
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

    // Initially on Launcher -> browser webview MUST be hidden.
    assert!(!wa.is_browser_visible());

    // Launcher shortcut 'b' opens Browser -> browser webview becomes visible.
    let b_key = KeyEvent {
        key: Key::Text("b".into()),
        mods: Mods::default(),
    };
    assert!(wa.on_key(&b_key, &mut tx));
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

    // Ctrl+Tab cycles to Project tab (hiding Browser).
    let ctrl_tab = KeyEvent {
        key: Key::Tab,
        mods: Mods {
            ctrl: true,
            ..Default::default()
        },
    };
    wa.select_tab(1);
    assert!(wa.on_key(&ctrl_tab, &mut tx));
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

    let cand = rt.state.wa.catalog_agents[0].clone();
    rt.state.wa.open_agent(&cand);
    wait_until(&mut rt.state.wa, &catalog, |s| {
        matches!(s.active_tab().map(|t| &t.kind), Some(WorkTabKind::Agent(a)) if !a.messages.is_empty())
    });
    rt.invalidate();
    rt.frame(0.);
    assert!(has_key(&rt, "agent-tab-transcript"));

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
