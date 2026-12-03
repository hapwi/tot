use super::*;
use rune::{Env, Key, KeyEvent, Mods, Runtime, TouchPhase};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

fn test_state(endpoint: &str, embedded: bool, can_chat: bool, bots: serde_json::Value) -> State {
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
    let mut state = State::new(host, client, embedded, can_chat);
    state.catalog = serde_json::from_value(json!({
        "projectBots": bots,
        "personas": []
    }))
    .unwrap();
    state.catalog_loaded = true;
    state.order_visited_projects();
    state
}

fn spawn_scripted_server(
    responses: Vec<(&'static str, &'static str, &'static str, String)>,
) -> (
    String,
    Arc<AtomicUsize>,
    thread::JoinHandle<Vec<(String, String, String)>>,
) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_clone = hits.clone();
    let handle = thread::spawn(move || {
        let mut recorded = Vec::new();
        for (expected_method, expected_path, status, body) in responses {
          loop {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            reader.read_line(&mut request_line).unwrap();
            let mut parts = request_line.split_whitespace();
            let method = parts.next().unwrap_or("").to_owned();
            let path = parts.next().unwrap_or("").to_owned();
            let mut content_length = 0usize;
            let mut has_tot_header = false;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if let Some(len) = lower.strip_prefix("content-length:") {
                    content_length = len.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("x-tot-request:") && lower.contains('1') {
                    has_tot_header = true;
                }
            }
            let mut req_body = vec![0u8; content_length];
            if content_length > 0 {
                reader.read_exact(&mut req_body).unwrap();
            }
            let req_body = String::from_utf8(req_body).unwrap_or_default();
            // Background reads this test doesn't script (update checks, artwork) get a 404.
            if method == "GET" && path != expected_path {
                let _ = write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
            hits_clone.fetch_add(1, Ordering::SeqCst);
            assert_eq!(method, expected_method, "unexpected HTTP method for {path}");
            assert_eq!(path, expected_path, "unexpected HTTP path");
            if method == "POST" {
                assert!(has_tot_header, "POST must send x-tot-request: 1");
            }
            recorded.push((method, path, req_body));
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            break;
          }
        }
        recorded
    });
    (endpoint, hits, handle)
}

fn poll_until(rt: &mut Runtime<State>, mut pred: impl FnMut(&State) -> bool) {
    let start = Instant::now();
    loop {
        rt.update(|s, tx| {
            poll(s, 0.0, tx);
        });
        rt.frame(0.0);
        if pred(&rt.state) {
            return;
        }
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "timed out waiting for pin state"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn secondary_click_and_keyboard_open_menu_without_selecting_or_changing_recency() {
    let state = test_state(
        "http://127.0.0.1:9",
        false,
        true,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100},
            {"id":"beta","name":"Beta","lastActivityAtMs":200}
        ]),
    );
    let mut rt = Runtime::new(state, view, (960., 680.), Env::new(true, 1.0));
    rt.frame(0.0);
    let visits = rt.state.visits.clone();

    // Secondary-click Alpha row
    let (x, y) = rt.find("project/alpha").expect("alpha project row");
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(0.0);

    assert!(rt.find("project-context-menu").is_some(), "context menu opens on right-click");
    assert!(rt.find("project-menu-pin").is_some(), "pin action is shown");
    assert_eq!(rt.state.page, Page::Main, "menu open must not select project");
    assert_eq!(rt.state.visits, visits, "menu open must not change project recency");

    // Escape closes the menu without leaving Main
    rt.update(|s, _| {
        assert!(s.back());
    });
    rt.frame(0.0);
    assert!(rt.find("project-context-menu").is_none());

    // Keyboard ContextMenu key on focused row also opens the menu without selecting
    rt.update(|_, tx| tx.focus("project/beta", true));
    rt.frame(0.0);
    rt.key(KeyEvent {
        key: Key::ContextMenu,
        mods: Mods::default(),
    });
    rt.frame(0.0);

    assert!(rt.find("project-context-menu").is_some(), "ContextMenu key opens menu");
    assert_eq!(
        rt.state.pins.menu.as_ref().map(|m| m.project_id.as_str()),
        Some("beta")
    );
    assert_eq!(rt.state.page, Page::Main, "keyboard menu must not select project");
    assert_eq!(rt.state.visits, visits, "keyboard menu must not change recency");
}

#[test]
fn iphone_touch_long_press_opens_menu_without_selecting() {
    let state = test_state(
        "http://127.0.0.1:9",
        true,
        true,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100},
            {"id":"beta","name":"Beta","lastActivityAtMs":200}
        ]),
    );
    let mut rt = Runtime::new(state, view, (390., 844.), Env::new(true, 1.0));
    rt.frame(0.0);
    // A phone-width window opens with the project sidebar closed; open it as the user would.
    rt.state.sidebar = true;
    rt.invalidate();
    rt.frame(0.0);
    let visits = rt.state.visits.clone();

    let (x, y) = rt.find("project/alpha").expect("alpha row on iPhone");
    rt.touch(1, TouchPhase::Started, x, y, 0.0);
    rt.frame(0.6);
    rt.touch(1, TouchPhase::Ended, x, y, 0.65);
    rt.frame(0.65);

    assert!(rt.find("project-context-menu").is_some(), "touch long press opens menu");
    assert!(rt.find("project-menu-pin").is_some());
    assert_eq!(rt.state.page, Page::Main, "long press release must not tap-select");
    assert_eq!(rt.state.visits, visits, "long press must not record a project visit");
}

#[test]
fn pin_sorts_first_preserves_recency_search_and_quiet_icon_with_attention() {
    let (endpoint, _hits, server) = spawn_scripted_server(vec![
        (
            "POST",
            "/api/projects/pin",
            "200 OK",
            r#"{"ok":true,"pinned":true}"#.into(),
        ),
        (
            "GET",
            "/api/act-as",
            "200 OK",
            json!({
                "projectBots": [
                    {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"pinned":true,"attention":"approval"},
                    {"id":"beta","name":"Beta","lastActivityAtMs":300},
                    {"id":"gamma","name":"Gamma","lastActivityAtMs":50,"pinned":true},
                    {"id":"delta","name":"Delta","lastActivityAtMs":200}
                ],
                "personas": []
            })
            .to_string(),
        ),
    ]);

    let state = test_state(
        &endpoint,
        false,
        true,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"attention":"approval"},
            {"id":"beta","name":"Beta","lastActivityAtMs":300},
            {"id":"gamma","name":"Gamma","lastActivityAtMs":50,"pinned":true},
            {"id":"delta","name":"Delta","lastActivityAtMs":200}
        ]),
    );
    let mut rt = Runtime::new(state, view, (960., 680.), Env::new(true, 1.0));
    rt.frame(0.0);
    let visits = rt.state.visits.clone();

    // Initial order: pinned first (gamma), then unpinned by recency (beta, delta, alpha)
    fn ids(s: &State) -> Vec<&str> {
        s.catalog
            .project_bots
            .iter()
            .map(|p| p.id.as_str())
            .collect()
    }
    assert_eq!(ids(&rt.state), vec!["gamma", "beta", "delta", "alpha"]);
    assert!(rt.find("sidebar-pin/gamma").is_some());
    assert!(rt.find("sidebar-pin/alpha").is_none());

    // Right-click Alpha and click "Pin project"
    let (x, y) = rt.find("project/alpha").unwrap();
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(0.0);
    let (mx, my) = rt.find("project-menu-pin").unwrap();
    rt.pointer_down(mx, my);
    rt.pointer_up(mx, my);
    rt.frame(0.0);

    // Optimistically pinned and sorted by recency within pinned group (alpha 100 > gamma 50)
    assert_eq!(ids(&rt.state), vec!["alpha", "gamma", "beta", "delta"]);
    assert_eq!(rt.state.page, Page::Main, "pinning must not select the project");
    assert_eq!(rt.state.visits, visits, "pinning must not record a visit");

    // Quiet pin icon stays visible alongside attention indicator
    assert!(rt.find("sidebar-pin/alpha").is_some(), "pin icon renders on pinned row");
    assert!(rt.find("sidebar-status/alpha").is_some(), "attention slot stays visible");

    // Search filtering still works while preserving pin icon
    rt.update(|s, _| {
        s.project_filter = TextEdit::new("al");
    });
    rt.frame(0.0);
    assert!(rt.find("project/alpha").is_some());
    assert!(rt.find("sidebar-pin/alpha").is_some());
    assert!(rt.find("project/beta").is_none());
    rt.update(|s, _| {
        s.project_filter = TextEdit::new("");
    });

    // Wait for POST + follow-up refresh to settle
    poll_until(&mut rt, |s| {
        !s.pins.is_pending("alpha") && !s.refresh.is_pending()
    });
    assert_eq!(ids(&rt.state), vec!["alpha", "gamma", "beta", "delta"]);

    let recorded = server.join().unwrap();
    let body: serde_json::Value = serde_json::from_str(&recorded[0].2).unwrap();
    assert_eq!(body, json!({"id":"alpha","pinned":true}));
}

#[test]
fn stale_refresh_race_does_not_clobber_pending_or_confirmed_pin() {
    let (endpoint, _hits, server) = spawn_scripted_server(vec![(
        "POST",
        "/api/projects/pin",
        "200 OK",
        r#"{"ok":true,"pinned":true}"#.into(),
    )]);

    let mut s = test_state(
        &endpoint,
        false,
        true,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100},
            {"id":"beta","name":"Beta","lastActivityAtMs":200}
        ]),
    );
    // Simulate a refresh that started BEFORE the pin write (epoch 1)
    s.refresh_epoch = s.pins.on_refresh_started();
    assert!(s.set_project_pinned("alpha", true));
    assert!(s.catalog.project_bots[0].id == "alpha" && s.catalog.project_bots[0].pinned);

    // Stale refresh (epoch 1) arrives while POST is still in flight
    let stale: Catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"pinned":false},
            {"id":"beta","name":"Beta","lastActivityAtMs":200,"pinned":false}
        ],
        "personas": []
    }))
    .unwrap();
    s.refreshed(Ok(stale));
    assert!(
        s.catalog.project_bots[0].id == "alpha" && s.catalog.project_bots[0].pinned,
        "stale refresh during in-flight POST must not clobber optimistic pin"
    );

    // Wait for POST to confirm
    let start = Instant::now();
    loop {
        let (changed, _) = s.pins.poll(&mut s.catalog.project_bots, &s.visits);
        if changed {
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(3));
        thread::sleep(Duration::from_millis(5));
    }

    // Another stale refresh at epoch 1 arrives AFTER POST confirmed
    let stale_after: Catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"pinned":false},
            {"id":"beta","name":"Beta","lastActivityAtMs":200,"pinned":false}
        ],
        "personas": []
    }))
    .unwrap();
    s.refreshed(Ok(stale_after));
    assert!(
        s.catalog.project_bots[0].id == "alpha" && s.catalog.project_bots[0].pinned,
        "stale refresh after POST confirm must not clobber confirmed pin"
    );

    // A newer refresh (epoch 2) settles cleanly
    s.refresh_epoch = s.pins.on_refresh_started();
    let fresh: Catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"pinned":true},
            {"id":"beta","name":"Beta","lastActivityAtMs":200,"pinned":false}
        ],
        "personas": []
    }))
    .unwrap();
    s.refreshed(Ok(fresh));
    assert!(s.catalog.project_bots[0].id == "alpha" && s.catalog.project_bots[0].pinned);
    server.join().unwrap();
}

#[test]
fn network_error_rolls_back_and_retry_succeeds() {
    let (endpoint, _hits, server) = spawn_scripted_server(vec![
        (
            "POST",
            "/api/projects/pin",
            "503 Service Unavailable",
            r#"{"error":"Host busy"}"#.into(),
        ),
        (
            "POST",
            "/api/projects/pin",
            "200 OK",
            r#"{"ok":true,"pinned":true}"#.into(),
        ),
        (
            "GET",
            "/api/act-as",
            "200 OK",
            json!({
                "projectBots": [
                    {"id":"alpha","name":"Alpha","lastActivityAtMs":100,"pinned":true},
                    {"id":"beta","name":"Beta","lastActivityAtMs":200}
                ],
                "personas": []
            })
            .to_string(),
        ),
    ]);

    let state = test_state(
        &endpoint,
        false,
        true,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100},
            {"id":"beta","name":"Beta","lastActivityAtMs":200}
        ]),
    );
    let mut rt = Runtime::new(state, view, (960., 680.), Env::new(true, 1.0));
    rt.frame(0.0);

    // Trigger pin through normal UI menu
    let (x, y) = rt.find("project/alpha").unwrap();
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(0.0);
    let (mx, my) = rt.find("project-menu-pin").unwrap();
    rt.pointer_down(mx, my);
    rt.pointer_up(mx, my);
    rt.frame(0.0);

    // Wait for failure -> rolled back + error banner with Retry
    poll_until(&mut rt, |s| s.pins.error.is_some());
    assert!(
        !rt.state.catalog.project_bots.iter().find(|p| p.id == "alpha").unwrap().pinned,
        "failed pin must roll back"
    );
    assert!(rt.find("pin-error-banner").is_some());
    let (rx, ry) = rt.find("retry-pin").expect("retry button in banner");
    rt.pointer_down(rx, ry);
    rt.pointer_up(rx, ry);
    rt.frame(0.0);

    poll_until(&mut rt, |s| {
        !s.pins.is_pending("alpha") && !s.refresh.is_pending()
    });
    assert!(rt.state.pins.error.is_none());
    assert!(rt.find("pin-error-banner").is_none());
    assert!(rt.state.catalog.project_bots[0].id == "alpha" && rt.state.catalog.project_bots[0].pinned);
    server.join().unwrap();
}

#[test]
fn read_only_connection_never_posts_pin_or_mutates_state() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let state = test_state(
        &endpoint,
        false,
        false,
        json!([
            {"id":"alpha","name":"Alpha","lastActivityAtMs":100},
            {"id":"beta","name":"Beta","lastActivityAtMs":200}
        ]),
    );
    let mut rt = Runtime::new(state, view, (960., 680.), Env::new(true, 1.0));
    rt.frame(0.0);

    let (x, y) = rt.find("project/alpha").unwrap();
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(0.0);
    assert!(rt.find("project-context-menu").is_some());
    let (mx, my) = rt.find("project-menu-pin").unwrap();
    rt.pointer_down(mx, my);
    rt.pointer_up(mx, my);
    rt.frame(0.0);

    assert!(!rt.state.set_project_pinned("alpha", true));
    assert!(!rt.state.catalog.project_bots.iter().find(|p| p.id == "alpha").unwrap().pinned);
}

#[test]
fn host_set_project_pinned_uses_validated_transport_and_checks_receipt() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for (inst_hdr, body) in [
            ("inst-1", r#"{"ok":true,"pinned":true}"#),
            ("inst-1", r#"{"ok":false}"#),
            ("wrong-inst", r#"{"ok":true,"pinned":true}"#),
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first, "POST /api/projects/pin HTTP/1.1\r\n");
            let mut len = 0usize;
            let mut saw_inst = false;
            let mut saw_req = false;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if let Some(v) = lower.strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
                if line.starts_with("x-tot-instance: inst-1") {
                    saw_inst = true;
                }
                if lower.starts_with("x-tot-request:") && lower.contains('1') {
                    saw_req = true;
                }
            }
            let mut buf = vec![0u8; len];
            reader.read_exact(&mut buf).unwrap();
            assert!(saw_inst && saw_req);
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nx-tot-instance: {inst_hdr}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });

    let host = Host::new(
        Connection {
            endpoint,
            instance_id: "inst-1".into(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap();
    assert_eq!(host.set_project_pinned("alpha", true), Ok(true));
    assert!(host.set_project_pinned("alpha", true).is_err());
    assert!(
        host.set_project_pinned("alpha", true)
            .unwrap_err()
            .contains("identity changed")
    );
    server.join().unwrap();
}
