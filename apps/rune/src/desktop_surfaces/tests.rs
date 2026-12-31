//! Isolated unit, disposable-HTTP-fixture, and headless Rune UI tests for Settings & Usage.

use super::client::FULL_CONTROL_SCOPES;
use super::models::*;
use super::*;
use crate::appearance::{AppearanceMode, AppearanceStore, oklab_l};
use rune::{Env, Runtime};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

fn scopes_vec(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

struct HarnessState {
    surfaces: DesktopSurfacesState,
}

fn click_key(rt: &mut Runtime<HarnessState>, key: &str) {
    let elem = rt
        .elements()
        .into_iter()
        .find(|el| el.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing element {key}"));
    let [x, y, w, h] = elem.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(1. / 60.);
}

#[test]
fn scope_checks_block_unauthorized_settings_and_usage_without_network() {
    let read_only = DesktopClient::new(
        "https://tot.example",
        "inst-1",
        "tok-1",
        None,
        Some(&scopes_vec(&["read", "chat:write"])),
    )
    .unwrap();
    assert!(read_only.scopes().can_read);
    assert!(!read_only.scopes().can_write_settings);
    assert!(!read_only.scopes().can_t3_connect);
    assert!(!read_only.scopes().can_manage_limits);
    assert!(!read_only.scopes().can_host_control);

    assert!(read_only.save_preferences(&PreferencesPatch::default()).is_err());
    assert!(read_only.save_owner_name("Alex").is_err());
    assert!(read_only.fetch_usage_limits().is_err());
    assert!(read_only.refresh_usage_limits(true).is_err());
    assert!(read_only.redeem_reset_credit("acct-1", "cred-1").is_err());
    assert!(read_only.add_project("/tmp/repo", None).is_err());
    assert!(read_only.delete_project("p1", "Demo").is_err());
    assert!(read_only.save_persona(None, "p", "P", "", "").is_err());
    assert!(read_only.routine_action("r1", "pause").is_err());
    assert!(read_only.update_routine("r1", "T", "P").is_err());
    assert!(read_only.update_provider("codex", "1.0.0").is_err());
    assert!(read_only.remove_provider("codex").is_err());
    assert!(read_only.create_provider("codex", "codex_work", None).is_err());
    assert!(
        read_only
            .configure_provider("codex", Some("Work"), None, None, None)
            .is_err()
    );
    assert!(read_only.select_lead_model("codex", "gpt-5", true).is_err());
    assert!(read_only.revoke_device("dev-1").is_err());
    assert!(
        read_only
            .create_device_pairing("https://tot.example", "iPhone", PairingAccessLevel::Control, None)
            .is_err()
    );
    assert!(
        read_only
            .configure_private_network(true, NetworkMode::System, 8443, None)
            .is_err()
    );
    assert!(read_only.start_host_update("inst-1", "0.5.0").is_err());

    // settings:write alone cannot access full-control or t3:connect endpoints.
    let settings_only = DesktopClient::new(
        "https://tot.example",
        "inst-1",
        "tok-1",
        None,
        Some(&scopes_vec(&["read", "settings:write"])),
    )
    .unwrap();
    assert!(settings_only.scopes().can_write_settings);
    assert!(!settings_only.scopes().can_manage_limits);
    assert!(!settings_only.scopes().can_t3_connect);
    assert!(settings_only.fetch_usage_limits().is_err());
    assert!(settings_only.add_project("/tmp/repo", None).is_err());
    assert!(settings_only.update_routine("r1", "T", "P").is_err());
    assert!(settings_only.update_provider("codex", "1.0.0").is_err());
    assert!(settings_only.start_host_update("inst-1", "0.5.0").is_err());

    // An approved device has the same settings controls as the host.
    let full = DesktopClient::new(
        "https://tot.example",
        "inst-1",
        "tok-1",
        None,
        Some(&scopes_vec(FULL_CONTROL_SCOPES)),
    )
    .unwrap();
    assert!(full.scopes().can_write_settings);
    assert!(full.scopes().can_t3_connect);
    assert!(full.scopes().can_manage_limits);
    assert!(full.scopes().can_host_control);
    assert!(!settings_only.scopes().can_host_control);
    assert!(settings_only.create_provider("codex", "codex_work", None).is_err());
    assert!(settings_only.configure_provider("codex", None, Some("/usr/local/bin/codex"), None, None).is_err());
    assert!(settings_only.configure_provider("codex", None, None, Some("/tmp/codex-home"), None).is_err());
    assert!(settings_only.configure_private_network(true, NetworkMode::System, 8443, None).is_err());
    assert!(settings_only.remove_provider("codex").is_err());
}

#[test]
fn external_url_validation_allows_public_http_https_and_rejects_unsafe_urls() {
    assert_eq!(
        valid_external_url("https://platform.openai.com/usage").as_deref(),
        Some("https://platform.openai.com/usage")
    );
    assert_eq!(
        valid_external_url("http://127.0.0.1:4100/portal").as_deref(),
        Some("http://127.0.0.1:4100/portal")
    );
    assert!(valid_external_url("javascript:alert(1)").is_none());
    assert!(valid_external_url("file:///etc/passwd").is_none());
    assert!(valid_external_url("https://user:pass@example.com").is_none());
    assert!(valid_https_url("http://example.com/mcp").is_none());
    assert!(valid_https_url("https://example.com/mcp").is_some());
}

#[test]
fn desktop_client_reads_and_writes_settings_and_usage_endpoints() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let fixture = thread::spawn(move || {
        for (method, path, expected_field, reply) in [
            (
                "GET",
                "/api/state?native=1&messages=1",
                None::<(&str, &str)>,
                r#"{"preferences":{"theme":"dark","lightPalette":"t3-code","darkPalette":"t3-chat","nickname":"Totty","motion":false,"detailedReplies":true,"progressUpdates":true,"promptSuggestions":false,"customInstructions":"Be concise.","hapstack":true},"service":{"version":"0.4.2"},"hapstack":{"version":"1.2.0","source":"bundled"}}"#,
            ),
            (
                "GET",
                "/api/profile/name",
                None,
                r#"{"name":"Taylor"}"#,
            ),
            (
                "POST",
                "/api/preferences",
                Some(("darkPalette", "t3-chat")),
                r#"{"ok":true}"#,
            ),
            (
                "POST",
                "/api/profile/name",
                Some(("name", "Jordan")),
                r#"{"name":"Jordan"}"#,
            ),
            (
                "GET",
                "/api/usage/limits",
                None,
                r#"{"accounts":[{"id":"codex-1","label":"Work Codex","provider":"codex","plan":"Pro","stale":false,"windows":[{"id":"w1","kind":"session","label":"5-hour window","usedPercent":42.5,"resetsAt":"2h 10m"}],"credits":2,"creditId":"cred-99"}],"notices":[{"provider":"codex","message":"Synced"}],"links":[{"label":"OpenAI Billing","url":"https://platform.openai.com"}]}"#,
            ),
            (
                "POST",
                "/api/usage/refresh",
                None,
                r#"{"ok":true}"#,
            ),
            (
                "POST",
                "/api/usage/redeem",
                Some(("creditId", "cred-99")),
                r#"{"ok":true}"#,
            ),
            (
                "GET",
                "/api/memory/facts?view=current&scope=&q=&page=0",
                None,
                r#"{"entries":[{"id":"m1","scope":"global","category":"preference","status":"active","value":"Prefer concise summaries"}],"scopes":[{"id":"global","title":"About you"}],"more":false}"#,
            ),
            (
                "GET",
                "/api/projects",
                None,
                r#"{"ready":true,"error":null,"projects":[{"id":"p1","title":"Tot","workspaceRoot":"/tmp/tot"}],"importSource":{"connected":false,"state":"never"}}"#,
            ),
            (
                "GET",
                "/api/act-as?view=personas",
                None,
                r#"{"personas":[{"id":"triage","name":"Inbox triage","description":"Sorts mail","instructions":"Be crisp."}]}"#,
            ),
            (
                "GET",
                "/api/routines?view=summary",
                None,
                r#"{"owner":"tot","routines":[{"id":"r1","title":"Morning check","prompt":"Summarize","status":"active"}]}"#,
            ),
            (
                "GET",
                "/api/providers",
                None,
                r#"{"available":true,"updateChecks":true,"providers":[{"instanceId":"codex-main","driver":"codex","name":"Codex","enabled":true,"installed":true,"version":"0.4.0","status":"ready","auth":"authenticated"}]}"#,
            ),
            (
                "GET",
                "/api/app-connections",
                None,
                r#"{"connections":[{"id":"c1","name":"Linear","url":"https://mcp.linear.app","status":"connected","detail":"Connected","grants":[]}],"sessions":[]}"#,
            ),
            (
                "GET",
                "/api/host-app-update",
                None,
                r#"{"instanceId":"inst-local","backendVersion":"0.4.2","available":true}"#,
            ),
            (
                "GET",
                "/api/desktop-updates?current=0.4.2",
                None,
                r#"{"available":true,"version":"0.4.3"}"#,
            ),
            (
                "GET",
                "/api/host-app-update-policy",
                None,
                r#"{"instanceId":"inst-local","available":true,"enabled":false}"#,
            ),
        ] {
            let (mut socket, _) = server.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first, format!("{method} {path} HTTP/1.1\r\n"));
            let mut length = 0usize;
            let mut saw_csrf = false;
            let mut line = String::new();
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if line.trim().eq_ignore_ascii_case("x-tot-request: 1") {
                    saw_csrf = true;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
            }
            if method == "POST" {
                assert!(saw_csrf, "POST {path} must send x-tot-request: 1");
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let payload: Value = serde_json::from_slice(&body).unwrap();
                if let Some((k, v)) = expected_field {
                    assert_eq!(payload[k].as_str(), Some(v));
                }
            }
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        }
    });

    let client = DesktopClient::new(&endpoint, "", "", None, None).unwrap();
    let settings = client.fetch_settings().unwrap();
    assert_eq!(settings.preferences.appearance.mode, AppearanceMode::Dark);
    assert_eq!(settings.preferences.appearance.palettes.light, "t3-code");
    assert_eq!(settings.preferences.appearance.palettes.dark, "t3-chat");
    assert_eq!(settings.preferences.nickname, "Totty");
    assert!(!settings.preferences.motion);
    assert_eq!(settings.owner_name.as_deref(), Some("Taylor"));
    assert_eq!(settings.host_version.as_deref(), Some("0.4.2"));
    assert_eq!(
        settings.hapstack.as_ref().and_then(|h| h.version.as_deref()),
        Some("1.2.0")
    );

    client
        .save_preferences(&PreferencesPatch {
            dark_palette: Some("t3-chat".into()),
            ..PreferencesPatch::default()
        })
        .unwrap();
    assert_eq!(
        client.save_owner_name("Jordan").unwrap().as_deref(),
        Some("Jordan")
    );

    let limits = client.fetch_usage_limits().unwrap();
    assert_eq!(limits.accounts.len(), 1);
    assert_eq!(limits.accounts[0].label, "Work Codex");
    assert_eq!(limits.accounts[0].credits, Some(2));
    client.refresh_usage_limits(true).unwrap();
    client.redeem_reset_credit("codex-1", "cred-99").unwrap();

    let mem = client.fetch_memory(MemoryViewTab::Current, "", "", 0).unwrap();
    assert_eq!(mem.entries.len(), 1);
    assert_eq!(mem.total, None);
    let proj = client.fetch_projects().unwrap();
    assert_eq!(proj.projects.len(), 1);
    let personas = client.fetch_personas().unwrap();
    assert_eq!(personas.personas.len(), 1);
    let routines = client.fetch_routines(false).unwrap();
    assert_eq!(routines.routines.len(), 1);
    let providers = client.fetch_providers().unwrap();
    assert_eq!(providers.providers.len(), 1);
    let conns = client.fetch_app_connections().unwrap();
    assert_eq!(conns.connections.len(), 1);
    let updates = client.fetch_updates().unwrap();
    assert_eq!(
        updates.checked_release().and_then(|r| r.version.as_deref()),
        Some("0.4.3")
    );
    assert!(!client.fetch_host_update_policy().unwrap().enabled);
    fixture.join().unwrap();
}

#[test]
fn persona_settings_read_either_host_reply_and_recover_after_a_dropped_response() {
    let rows = r#"[{"id":"triage","name":"Inbox triage","description":"Sorts mail","instructions":"Be crisp.","projectBot":false}]"#;
    let narrow = format!(r#"{{"personas":{rows}}}"#);
    let full = format!(
        r#"{{"environmentId":"env","serverTimeMs":1,"workerRevision":"r1","projectBots":[{{"id":"bot","settledWorkers":[{{"threadId":"t1"}}]}}],"personas":{rows}}}"#
    );
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let fixture = thread::spawn(move || {
        // The second reply ends early. The last is what a host without the view sends.
        for (reply, sent) in [(&narrow, narrow.len()), (&narrow, 20), (&narrow, narrow.len()), (&full, full.len())] {
            let (mut socket, _) = server.accept().unwrap();
            let mut lines = BufReader::new(socket.try_clone().unwrap()).lines().map(Result::unwrap);
            assert_eq!(lines.next().unwrap(), "GET /api/act-as?view=personas HTTP/1.1");
            assert!(lines.any(|line| line.is_empty()));
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                reply.len(), &reply[..sent]
            ).unwrap();
        }
    });
    let mut surfaces = populated_settings();
    surfaces.personas_data = None;
    surfaces.client = DesktopClient::new(&endpoint, "", "", None, None).unwrap();
    for dropped in [false, true, false, false] {
        surfaces.request_personas_load();
        // Wait for the reply to reach the page, not only for the request to end.
        let applied = (0..1000).any(|_| {
            thread::sleep(Duration::from_millis(5));
            surfaces.poll(-1.)
        });
        assert!(applied);
        assert_eq!(surfaces.settings_read_errors.contains_key(&SettingsTab::Personas), dropped);
        // A failed refresh keeps the rows already shown.
        let personas = &surfaces.personas_data.as_ref().unwrap().personas;
        assert_eq!(personas.len(), 1);
        assert_eq!(personas[0].id, "triage");
        assert_eq!(personas[0].name, "Inbox triage");
        assert_eq!(personas[0].description, "Sorts mail");
        assert_eq!(personas[0].instructions, "Be crisp.");
        assert_eq!(personas[0].project_bot, Some(false));
    }
    fixture.join().unwrap();
}

#[test]
fn usage_refreshes_automatically_and_from_the_manual_icon() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    server.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let (requests, observed) = std::sync::mpsc::channel();
    let (stop, stopped) = std::sync::mpsc::channel();
    let unavailable = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let unavailable_on_host = Arc::clone(&unavailable);
    let fixture = thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut reading = None;
        while std::time::Instant::now() < deadline {
            if stopped.try_recv().is_ok() { return; }
            let Ok((mut socket, _)) = server.accept() else {
                thread::sleep(Duration::from_millis(5));
                continue;
            };
            socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut length = 0;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" { break; }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut status = "200 OK";
            let reply = if first.starts_with("POST /api/usage/refresh ") {
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                let fresh = body["fresh"].as_bool().unwrap();
                requests.send(fresh).unwrap();
                reading = Some(if fresh { 100 } else { 42 });
                serde_json::json!({"ok":true})
            } else if first.starts_with("GET /api/usage/limits ")
                && unavailable_on_host.load(Ordering::SeqCst)
            {
                status = "503 Service Unavailable";
                serde_json::json!({"error":"Limit snapshot unavailable."})
            } else if first.starts_with("GET /api/usage/limits ") {
                match reading {
                    Some(used) => serde_json::json!({"accounts":[{"id":"antigravity","label":"Antigravity","provider":"antigravity",
                        "windows":[
                            {"id":"session","label":"Gemini 5-hour","usedPercent":used},
                            {"id":"weekly","label":"Gemini Weekly","usedPercent":75,"resetsAt":"2026-01-01T00:00:00Z"}
                        ]}],"notices":[]}),
                    None => serde_json::json!({"accounts":[],"notices":[
                        {"driver":"antigravity","subject":"Antigravity","message":"Limits not reported yet."}
                    ]}),
                }
            } else {
                status = "404 Not Found";
                serde_json::json!({})
            }.to_string();
            write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}", reply.len()).unwrap();
        }
        panic!("Usage fixture did not receive the manual refresh snapshot read");
    });

    let client = DesktopClient::new(&endpoint, "", "", None, None).unwrap();
    let mut surfaces = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.usage_hidden.clear();
    surfaces.open_usage();
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, false, &Default::default(), 0.)
        },
        (900., 700.),
        Env::new(false, 1.),
    );
    let read = |rt: &mut Runtime<HarnessState>, wanted: &str| {
        for _ in 0..200 {
            rt.update(|s, _| { s.surfaces.poll(1.); });
            rt.frame(1. / 60.);
            if rt.elements().iter().any(|e| e.text.as_deref() == Some(wanted)) { return; }
            thread::sleep(Duration::from_millis(5));
        }
        let text: Vec<_> = rt.elements().into_iter().filter_map(|e| e.text).collect();
        panic!("Usage did not render {wanted}. Visible text: {text:?}");
    };
    assert!(!observed.recv_timeout(Duration::from_secs(2)).unwrap());
    read(&mut rt, "58% left");
    let elements = rt.elements();
    assert!(elements.iter().any(|e| e.focusable && e.label.as_deref() == Some("Refresh provider limits")));
    assert!(elements.iter().any(|e| e.text.as_deref() == Some("Waiting for a post-reset reading")));
    assert!(!elements.iter().any(|e| matches!(e.text.as_deref(), Some("25% left" | "Done" | "Refresh"))));
    click_key(&mut rt, "usage-providers");
    assert!(rt.elements().iter().any(|e| e.label.as_deref() == Some("Show Antigravity")));
    click_key(&mut rt, "usage-refresh");
    assert!(observed.recv_timeout(Duration::from_secs(2)).unwrap());
    read(&mut rt, "0% left");
    unavailable.store(true, Ordering::SeqCst);
    rt.update(|s, _| { s.surfaces.request_usage_load(); });
    read(&mut rt, "Last known");
    stop.send(()).unwrap();
    fixture.join().unwrap();
}

#[test]
fn usage_reset_credit_requires_confirmation_allows_cancel_and_posts_only_after_confirm() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    server.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    let redeem_hits = Arc::new(AtomicUsize::new(0));
    let redeem_hits_srv = Arc::clone(&redeem_hits);

    let srv = thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if let Ok((mut socket, _)) = server.accept() {
                socket.set_nonblocking(false).unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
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
                if first.starts_with("POST /api/usage/redeem ") {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let payload: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(payload["account"].as_str(), Some("acct-1"));
                    assert_eq!(payload["creditId"].as_str(), Some("cred-1"));
                    redeem_hits_srv.fetch_add(1, Ordering::SeqCst);
                    let reply = r#"{"ok":true}"#;
                    write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                        reply.len()
                    )
                    .unwrap();
                    break;
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
    });

    let client = DesktopClient::new(&endpoint, "", "", None, None).unwrap();
    let mut surfaces =
        DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Usage);
    surfaces.usage = Some(UsageLimitsSnapshot {
        accounts: vec![UsageAccount {
            id: "acct-1".into(),
            label: "Claude Pro".into(),
            provider: "claudeAgent".into(),
            plan: Some("Max".into()),
            stale: false,
            checked_at: None,
            windows: vec![UsageWindow {
                id: "w1".into(),
                kind: "session".into(),
                label: "Session".into(),
                used_percent: 64.0,
                resets_at: Some("1h 20m".into()),
                window_duration_mins: Some(300),
            }],
            credits: Some(1),
            credit_id: Some("cred-1".into()),
        }],
        notices: vec![],
    });

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (900., 900.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    // 1. Clicking "Use reset" MUST open confirmation and MUST NOT POST yet.
    click_key(&mut rt, "usage-redeem-acct-1");
    assert!(rt.state.surfaces.pending_credit_redeem.is_some());
    assert!(!rt.state.surfaces.usage_action.is_pending());
    assert_eq!(redeem_hits.load(Ordering::SeqCst), 0);
    assert!(rt
        .elements()
        .iter()
        .any(|el| el.key.as_deref() == Some("usage-redeem-acct-1-box")));

    // 2. Clicking "Cancel" MUST clear confirmation and MUST NOT POST.
    click_key(&mut rt, "usage-redeem-acct-1-cancel");
    assert!(rt.state.surfaces.pending_credit_redeem.is_none());
    assert!(!rt.state.surfaces.usage_action.is_pending());
    assert_eq!(redeem_hits.load(Ordering::SeqCst), 0);

    // 3. Re-opening and clicking "Use credit" MUST send POST /api/usage/redeem.
    click_key(&mut rt, "usage-redeem-acct-1");
    click_key(&mut rt, "usage-redeem-acct-1-confirm");
    assert!(rt.state.surfaces.pending_credit_redeem.is_none());

    // Wait for disposable fixture to receive the POST.
    srv.join().unwrap();
    assert_eq!(redeem_hits.load(Ordering::SeqCst), 1);
}

fn populated_settings() -> DesktopSurfacesState {
    let client = DesktopClient::new(
        "https://127.0.0.1:1", "inst-1", "fixture-token", None, Some(&scopes_vec(&["read"])),
    ).unwrap();
    let mut surfaces = DesktopSurfacesState::with_stores(
        client,
        AppearanceStore::new(None),
        self_update::ClientUpdateEnvironment {
            app_version: "1.11.0".into(),
            platform: self_update::TargetPlatform::LinuxX64,
            target: self_update::InstallTarget::ManualOnly,
            work_dir: std::env::temp_dir().join(format!("tot-settings-{}", uuid::Uuid::new_v4())),
            manual_reason: None,
            verification_summary: String::new(),
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
    );
    surfaces.active = Some(DesktopSurface::Settings);

    // Pre-populate disposable fixtures so every page renders its data-backed body cleanly.
    surfaces.memory_data = Some(MemoryPageResponse {
        entries: vec![MemoryEntry {
            id: Some("m1".into()),
            status: "active".into(),
            value: "Use Rust for Rune.".into(),
            ..MemoryEntry::default()
        }],
        total: Some(1),
        page_size: 24,
        ..Default::default()
    });
    surfaces.memory_scopes = vec![MemoryScopeOption { id: "global".into(), title: "About you".into() }];
    surfaces.projects_data = Some(ProjectsSnapshot {
        error: None,
        projects: vec![ProjectEntry {
            id: "p1".into(),
            title: "Tot".into(),
            workspace_root: "/tmp/tot".into(),
        }],
        import_source: None,
    });
    surfaces.personas_data = Some(PersonasSnapshot {
        personas: vec![PersonaEntry {
            id: "triage".into(),
            name: "Inbox triage".into(),
            description: "Sorts mail".into(),
            ..PersonaEntry::default()
        }],
    });
    surfaces.routines_data = Some(RoutinesSnapshot {
        owner: Some("tot".into()),
        routines: vec![RoutineEntry {
            id: "r1".into(),
            title: "Morning brief".into(),
            prompt: "Summarize".into(),
            status: "active".into(),
            ..RoutineEntry::default()
        }],
    });
    surfaces.hapstack = Some(HapstackInfo {
        version: Some("1.2.0".into()),
        source: Some("bundled".into()),
        ..HapstackInfo::default()
    });
    surfaces.providers_data = Some(ProvidersSnapshot {
        available: true,
        providers: vec![ProviderRow {
            instance_id: "codex-main".into(),
            driver: "codex".into(),
            name: "Codex".into(),
            enabled: true,
            installed: true,
            status: "ready".into(),
            ..ProviderRow::default()
        }],
        ..ProvidersSnapshot::default()
    });
    surfaces.app_connections_data = Some(AppConnectionsView {
        discovered: vec![DiscoveredServer {
            id: "found-example".into(), name: "Local notes".into(), detail: "notes · Local command".into(),
            source: "Codex".into(), available: true, local: true,
        }],
        connections: vec![AppConnectionView {
            id: "c1".into(),
            name: "Linear".into(),
            status: "connected".into(),
            detail: "Connected".into(),
            ..AppConnectionView::default()
        }],
        ..AppConnectionsView::default()
    });
    surfaces.host_devices_data = Some(HostDevicesSnapshot {
        machines: Some(MachinesSnapshot {
            host: Some(HostMachineInfo {
                name: "dev-box".into(),
                platform: "linux".into(),
                endpoint: "https://tot.example".into(),
                ..HostMachineInfo::default()
            }),
            devices: vec![],
            invitations: vec![],
        }),
        environments: Some(EnvironmentsSnapshot::default()),
        host_links: Some(HostLinksSnapshot::default()),
    });
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(HostUpdateView {
            instance_id: "inst-1".into(),
            backend_version: "0.4.2".into(),
            available: true,
            ..HostUpdateView::default()
        }),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.4.3".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });
    surfaces.update_policy = Some(HostUpdatePolicy {
        instance_id: "inst-1".into(),
        available: true,
        enabled: false,
        reason: None,
    });

    surfaces
}

#[test]
fn headless_settings_navigates_all_12_pages_and_respects_device_override() {
    let surfaces = populated_settings();
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    // Default settings entry matches web Settings: opens on General (first Personal page).
    assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::General);
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("settings-owner-name"))
    );
    // Preserves motion_enabled() accessor.
    assert!(rt.state.surfaces.motion_enabled());

    // Device theme override works even on read-only connection.
    click_key(&mut rt, "settings-tab-appearance");
    click_key(&mut rt, "appearance-mode-dark");
    click_key(&mut rt, "theme-dark-t3-code");
    let colors = rt.state.surfaces.colors(false);
    assert!(colors.dark);
    assert!(rt.state.surfaces.appearance().has_device_override());
    assert!(oklab_l(colors.panel) > oklab_l(colors.chrome));

    // Verify every single one of the 12 Settings tabs renders its primary element.
    for (tab_key, expected_el) in [
        ("settings-tab-general", "settings-owner-name"),
        ("settings-tab-memory", "memory-entry-m1"),
        ("settings-tab-appearance", "appearance-mode-dark"),
        ("settings-tab-projects", "project-row-p1"),
        ("settings-tab-personas", "persona-row-triage"),
        ("settings-tab-routines", "routine-row-r1"),
        ("settings-tab-hapstack", "settings-hapstack-toggle"),
        ("settings-tab-providers", "provider-row-codex-main"),
        ("settings-tab-apps", "apps-subtab-direct"),
        ("settings-tab-browser", "settings-surface"),
        ("settings-tab-host-devices", "host-devices-refresh"),
        ("settings-tab-updates", "updates-host-card"),
    ] {
        click_key(&mut rt, tab_key);
        assert!(
            rt.elements()
                .iter()
                .any(|el| el.key.as_deref() == Some(expected_el)),
            "tab {tab_key} missing expected element {expected_el}"
        );
    }

    // Verify sidebar search filter narrows tabs.
    assert!(SettingsTab::Memory.matches_query("remember"));
    assert!(!SettingsTab::Memory.matches_query("tailscale"));
    assert!(SettingsTab::HostDevices.matches_query("tailscale"));
}

#[test]
fn worker_settings_reconcile_host_status_and_actions_after_refresh() {
    let saved = Arc::new(AtomicUsize::new(0));
    let writes = saved.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| {
        match (method, path) {
            ("GET", "/api/environments") => {
                let enabled = saved.load(Ordering::SeqCst) == 0;
                (200, serde_json::json!({
                    "environments": [
                        {"key":"primary", "kind":"remote", "label":"Primary", "connected":true,
                         "enabled":true, "authorized":false},
                        {"key":"env-1234567890", "kind":"remote", "label":"Studio", "connected":true,
                         "enabled":enabled, "authorized":true},
                        {"key":"env-0987654321", "kind":"remote", "label":"Laptop", "workCount":1,
                         "enabled":true, "connected":false, "authorized":false}
                    ]
                }).to_string())
            }
            ("POST", "/api/environments/enable") => {
                assert_eq!(serde_json::from_str::<Value>(body).unwrap(),
                    serde_json::json!({"slot":"env-1234567890", "enabled":false}));
                saved.fetch_add(1, Ordering::SeqCst);
                (200, "{}".into())
            }
            ("POST", "/api/environments/discover") => (200, r#"{"failures":[{"slot":"env-1234567890"}]}"#.into()),
            ("GET", "/api/host-links" | "/__shutdown") => (200, "{}".into()),
            _ => (503, "{}".into()),
        }
    });
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let mut surfaces = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::Browser;
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1120., 1100.),
        Env::new(false, 1.),
    );
    let settle = |rt: &mut Runtime<HarnessState>, done: &dyn Fn(&DesktopSurfacesState) -> bool| {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            assert!(std::time::Instant::now() < deadline, "host state: {:?}", rt.state.surfaces.host_devices_data);
            thread::sleep(Duration::from_millis(5));
            rt.update(|s, _| { s.surfaces.poll(-1.); });
            rt.frame(1. / 60.);
            if done(&rt.state.surfaces) { break; }
        }
    };
    rt.frame(0.);
    click_key(&mut rt, "settings-tab-host-devices");
    settle(&mut rt, &|s| s.host_devices_data.is_some());
    let elements = rt.elements();
    for label in ["Approval expired", "Not connected", "Connected", "Couldn’t load paired devices. Refresh to retry."] {
        assert!(elements.iter().any(|el| el.text.as_deref() == Some(label)), "missing {label}");
    }
    for key in ["env-enable-primary", "env-remove-primary", "env-remove-env-0987654321"] {
        assert!(!elements.iter().any(|el| el.key.as_deref() == Some(key)));
    }
    click_key(&mut rt, "env-remove-env-1234567890");
    assert!(rt.state.surfaces.env_confirm_remove_key.is_some());
    // The page behind the question can't be pressed; a refresh still withdraws it.
    click_key(&mut rt, "host-devices-refresh");
    assert!(rt.state.surfaces.env_confirm_remove_key.is_some() && !rt.state.surfaces.host_devices_load.is_pending());
    rt.update(|s, _| s.surfaces.request_host_devices_load());
    assert!(rt.state.surfaces.env_confirm_remove_key.is_none());
    settle(&mut rt, &|s| !s.host_devices_load.is_pending());
    click_key(&mut rt, "env-enable-env-1234567890");
    settle(&mut rt, &|s| s.host_devices_data.as_ref().and_then(|d| d.environments.as_ref())
        .is_some_and(|envs| !envs.environments[1].enabled));
    assert_eq!(writes.load(Ordering::SeqCst), 1);
    assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Off")));
    click_key(&mut rt, "envs-discover");
    settle(&mut rt, &|s| s.settings_error.is_some() && !s.host_devices_load.is_pending());
    assert_eq!(rt.state.surfaces.settings_error.as_deref(), Some("One worker couldn’t refresh its project list."));
    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
}

#[test]
fn destructive_settings_actions_require_confirmation_before_mutating() {
    let client = DesktopClient::new("http://127.0.0.1:4100", "", "", None, None).unwrap();
    let mut surfaces =
        DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::Projects;
    surfaces.projects_data = Some(ProjectsSnapshot {
        error: None,
        projects: vec![ProjectEntry {
            id: "p1".into(),
            title: "Demo App".into(),
            workspace_root: "/tmp/demo".into(),
        }],
        import_source: None,
    });
    surfaces.project_inspection = Some(ProjectInspection {
        project_id: "p1".into(),
        title: "Demo App".into(),
        workspace_root: "/tmp/demo".into(),
        threads: 2,
        archived_threads: 0,
        active_work: 0,
    });

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 900.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    // Project delete confirmation panel is shown; clicking Delete while typed title does not match does NOT trigger mutation.
    assert!(rt
        .elements()
        .iter()
        .any(|el| el.key.as_deref() == Some("project-delete-panel-p1")));
    click_key(&mut rt, "project-delete-confirm-p1");
    assert!(!rt.state.surfaces.mutation.is_pending());

    // Cancel clears inspection without mutating.
    click_key(&mut rt, "project-delete-cancel-p1");
    assert!(rt.state.surfaces.project_inspection.is_none());
    assert!(!rt.state.surfaces.mutation.is_pending());

    // Host link remove requires Remove/Keep confirmation before mutating.
    rt.state.surfaces.host_devices_data = Some(HostDevicesSnapshot {
        machines: None,
        environments: None,
        host_links: Some(HostLinksSnapshot {
            hosts: vec![TotHostLinkEntry {
                id: "hl-1".into(),
                label: "Mac Studio".into(),
                endpoint: "https://mac.tailnet.ts.net".into(),
                control: true,
                available: true,
            }],
        }),
    });
    click_key(&mut rt, "settings-tab-host-devices");
    click_key(&mut rt, "host-link-remove-hl-1");
    assert_eq!(
        rt.state.surfaces.host_link_confirm_remove_id.as_deref(),
        Some("hl-1")
    );
    assert!(!rt.state.surfaces.mutation.is_pending());
    click_key(&mut rt, "host-link-remove-confirm-hl-1-cancel");
    assert!(rt.state.surfaces.host_link_confirm_remove_id.is_none());
    assert!(!rt.state.surfaces.mutation.is_pending());
}

pub(super) fn spawn_disposable_http(
    handler: impl Fn(&str, &str, &str) -> (u16, String) + Send + Sync + 'static,
) -> (String, thread::JoinHandle<()>) {
    spawn_disposable_http_with_concurrency(false, handler)
}

fn spawn_disposable_http_with_concurrency(
    concurrent: bool,
    handler: impl Fn(&str, &str, &str) -> (u16, String) + Send + Sync + 'static,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(false).unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    let handle = thread::spawn(move || thread::scope(|scope| {
        for stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut req_line = String::new();
            if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                continue;
            }
            let mut parts = req_line.split_whitespace();
            let method = parts.next().unwrap_or("GET").to_owned();
            let path = parts.next().unwrap_or("/").to_owned();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                if let Some((k, v)) = line.split_once(':')
                    && k.eq_ignore_ascii_case("content-length")
                {
                    content_len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body_bytes = vec![0u8; content_len];
            if content_len > 0 {
                let _ = reader.read_exact(&mut body_bytes);
            }
            let body_str = String::from_utf8_lossy(&body_bytes).into_owned();
            let shutdown = path == "/__shutdown";
            let handler = handler.clone();
            let respond = move || {
                let (status, resp_body) = handler(&method, &path, &body_str);
                let mut stream = stream;
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            };
            if concurrent && !shutdown {
                scope.spawn(respond);
            } else {
                respond();
            }
            if shutdown {
                break;
            }
        }
    }));
    (format!("http://{addr}"), handle)
}

#[test]
fn provider_create_path_edit_and_lead_model_use_disposable_http_fixture() {
    let seen_create = Arc::new(AtomicUsize::new(0));
    let seen_settings = Arc::new(AtomicUsize::new(0));
    let seen_selection = Arc::new(AtomicUsize::new(0));
    let sc = seen_create.clone();
    let ss = seen_settings.clone();
    let sm = seen_selection.clone();

    let (origin, handle) = spawn_disposable_http(move |method, path, body| {
        if method == "POST" && path == "/api/providers/create" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["driver"], "codex");
            assert_eq!(v["instanceId"], "codex_work");
            assert_eq!(v["displayName"], "Codex Work");
            sc.fetch_add(1, Ordering::SeqCst);
            return (
                200,
                r#"{"available":true,"drivers":["codex","claudeAgent"],"providers":[{"instanceId":"codex_work","driver":"codex","name":"Codex Work","enabled":true,"installed":true,"status":"ready","config":{"binaryPath":"","homePath":"","launchArgs":"","customModels":0,"environment":[]}}]}"#.into(),
            );
        }
        if method == "POST" && path == "/api/providers/settings" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["instanceId"], "codex_work");
            assert_eq!(v["binaryPath"], "/opt/bin/codex");
            assert_eq!(v["homePath"], "/tmp/codex-work");
            ss.fetch_add(1, Ordering::SeqCst);
            return (
                200,
                r#"{"available":true,"drivers":["codex","claudeAgent"],"providers":[{"instanceId":"codex_work","driver":"codex","name":"Codex Work","enabled":true,"installed":true,"status":"ready","config":{"binaryPath":"/opt/bin/codex","homePath":"/tmp/codex-work","launchArgs":"","customModels":0,"environment":[]}}]}"#.into(),
            );
        }
        if method == "GET" && path.starts_with("/api/state") {
            return (
                200,
                r#"{"coordinator":{"backend":"tot-t3"},"work":[],"selection":{"providerId":"codex","providerTitle":"Codex","modelId":"gpt-5","modelTitle":"GPT-5"},"discovery":{"providers":[{"providerInstanceId":"codex","driverKind":"codex","displayName":"Codex","canRunChildTask":true,"models":[{"id":"gpt-5","label":"GPT-5"},{"id":"gpt-5-mini","label":"GPT-5 Mini"}]}]}}"#.into(),
            );
        }
        if method == "POST" && path == "/api/chat/selection" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["providerId"], "codex");
            assert_eq!(v["modelId"], "gpt-5-mini");
            sm.fetch_add(1, Ordering::SeqCst);
            return (200, r#"{"ok":true}"#.into());
        }
        (200, r#"{"ok":true}"#.into())
    });

    // Local host client has full host control.
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let created = client
        .create_provider("codex", "codex_work", Some("Codex Work"))
        .unwrap();
    assert_eq!(created.providers.len(), 1);
    assert_eq!(seen_create.load(Ordering::SeqCst), 1);

    let edited = client
        .configure_provider(
            "codex_work",
            None,
            Some("/opt/bin/codex"),
            Some("/tmp/codex-work"),
            None,
        )
        .unwrap();
    assert_eq!(
        edited.providers[0].config.as_ref().unwrap().binary_path,
        "/opt/bin/codex"
    );
    assert_eq!(
        edited.providers[0].config.as_ref().unwrap().home_path,
        "/tmp/codex-work"
    );
    assert_eq!(seen_settings.load(Ordering::SeqCst), 1);

    let lm = client.fetch_lead_model_state().unwrap();
    assert!(lm.is_tot_t3());
    assert!(!lm.active_work);
    assert_eq!(lm.ready_providers().len(), 1);
    client.select_lead_model("codex", "gpt-5-mini", true).unwrap();
    assert_eq!(seen_selection.load(Ordering::SeqCst), 1);

    // Headless UI checks: data-backed add provider, path edit inputs on host, and active-work lock on lead model.
    let mut surfaces =
        DesktopSurfacesState::with_appearance_store(client.clone(), AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::Providers;
    surfaces.providers_data = Some(edited);
    surfaces.lead_model_data = Some(LeadModelSnapshot {
        active_work: true,
        ..lm
    });

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    // Lead model picker is locked while work is running.
    click_key(&mut rt, "lead-model-picker-toggle");
    assert!(!rt.state.surfaces.lead_model_picker_open);

    // Unlocking work allows opening the lead model picker and rendering model options.
    rt.state.surfaces.lead_model_data.as_mut().unwrap().active_work = false;
    rt.invalidate();
    rt.frame(1. / 60.);
    click_key(&mut rt, "lead-model-picker-toggle");
    assert!(rt.state.surfaces.lead_model_picker_open);
    // The window root hosts the shared popover, outside this Settings-only harness.
    assert!(rt.state.surfaces.composer_model_open);
    click_key(&mut rt, "lead-model-picker-toggle");

    // Expanding provider Configure shows binary/home path inputs on host-local client.
    click_key(&mut rt, "provider-configure-codex_work");
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-edit-binary-codex_work"))
    );
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-edit-home-codex_work"))
    );

    // Cancel puts the editor away before the next one opens.
    click_key(&mut rt, "provider-edit-cancel-codex_work");
    assert!(rt.state.surfaces.provider_editing_id.is_none());

    // Expanding Add a provider renders driver choices from host data (codex, claudeAgent).
    click_key(&mut rt, "provider-add-toggle");
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-add-driver-codex"))
    );
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-add-driver-claudeAgent"))
    );

    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    let _ = handle.join();
}

#[test]
fn provider_editor_keyboard_does_not_save_invalid_or_cancelled_drafts() {
    let hits = Arc::new(AtomicUsize::new(0));
    let received = hits.clone();
    let catalog = r#"{"available":true,"drivers":["codex"],"providers":[{"instanceId":"fixture","driver":"codex","name":"Local fixture","enabled":true,"installed":true,"status":"ready"}]}"#;
    let (origin, handle) = spawn_disposable_http(move |method, path, body| {
        if method == "POST" && path == "/api/providers/settings" {
            let payload: Value = serde_json::from_str(body).unwrap();
            assert_eq!(payload, serde_json::json!({"instanceId":"fixture", "displayName":"My fixture"}));
            received.fetch_add(1, Ordering::SeqCst);
            return (200, catalog.replace("Local fixture", "My fixture"));
        }
        (200, "{}".into())
    });
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.settings_tab = SettingsTab::Providers;
    s.active = Some(DesktopSurface::Settings);
    s.providers_data = Some(serde_json::from_str(catalog).unwrap());
    let mut rt = Runtime::new(
        HarnessState { surfaces: s },
        |st: &HarnessState, cx| view(st, |st| &st.surfaces, |st| &mut st.surfaces,
            &st.surfaces.colors(cx.system_dark()), true, &Default::default(), 0.),
        (480., 1200.),
        Env::new(false, 1.),
    );
    let press = |rt: &mut Runtime<HarnessState>, key| {
        rt.key(rune::KeyEvent { key, mods: Default::default() });
        rt.frame(1. / 60.);
    };
    rt.frame(0.);
    click_key(&mut rt, "provider-configure-fixture");
    assert_eq!(rt.presented_focus_key(), Some("provider-edit-name-fixture"));
    let paste_name = |rt: &mut Runtime<HarnessState>, text: &str| {
        rt.key(rune::KeyEvent {
            key: rune::Key::Command('a'),
            mods: rune::Mods { cmd: true, ..Default::default() },
        });
        rt.frame(1. / 60.);
        rt.paste(text);
        rt.frame(1. / 60.);
        assert_eq!(rt.state.surfaces.provider_edit_name.text, text);
        assert_eq!(rt.presented_focus_key(), Some("provider-edit-name-fixture"));
    };
    paste_name(&mut rt, &"x".repeat(81));
    assert!(rt.elements().iter().any(|el|
        el.key.as_deref() == Some("provider-edit-invalid-name-fixture") && !el.exiting
    ));
    press(&mut rt, rune::Key::Enter);
    assert!(!rt.state.surfaces.mutation.is_pending());
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    assert_eq!(rt.presented_focus_key(), Some("provider-edit-name-fixture"));

    // Escape never drops what was typed; Cancel does, and Escape closes an untouched editor.
    press(&mut rt, rune::Key::Escape);
    assert_eq!(rt.state.surfaces.provider_editing_id.as_deref(), Some("fixture"));
    assert_eq!(rt.state.surfaces.settings_notice.as_deref(), Some("Save or cancel first."));
    click_key(&mut rt, "provider-edit-cancel-fixture");
    assert!(rt.state.surfaces.provider_editing_id.is_none());
    assert_eq!(rt.presented_focus_key(), Some("provider-configure-fixture"));
    press(&mut rt, rune::Key::Enter);
    assert_eq!(rt.state.surfaces.provider_editing_id.as_deref(), Some("fixture"));
    press(&mut rt, rune::Key::Escape);
    assert!(rt.state.surfaces.provider_editing_id.is_none());
    assert_eq!(rt.presented_focus_key(), Some("provider-configure-fixture"));

    press(&mut rt, rune::Key::Enter);
    assert_eq!(rt.state.surfaces.provider_edit_name.text, "Local fixture");
    assert_eq!(rt.presented_focus_key(), Some("provider-edit-name-fixture"));
    paste_name(&mut rt, "My fixture");
    press(&mut rt, rune::Key::Enter);

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while rt.state.surfaces.mutation.is_pending() {
        assert!(std::time::Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    }
    rt.state.surfaces.poll(-1.);
    assert!(rt.state.surfaces.provider_editing_id.is_none());
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert_eq!(rt.state.surfaces.providers_data.as_ref().unwrap().providers[0].name, "My fixture");

    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    handle.join().unwrap();
}

#[test]
fn lead_settings_picker_preserves_query_and_current_selection_until_success() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    let (origin, handle) = spawn_disposable_http(move |method, path, body| {
        if method == "POST" && path == "/api/chat/selection" {
            let data: Value = serde_json::from_str(body).unwrap();
            assert_eq!(data["providerId"], "codex");
            assert_eq!(data["modelId"], "fixture-next");
            if count.fetch_add(1, Ordering::SeqCst) == 0 {
                return (409, r#"{"error":"Host refused the switch."}"#.into());
            }
            return (200, r#"{"providerId":"codex","modelId":"fixture-next","modelTitle":"Next fixture","providerTitle":"Codex"}"#.into());
        }
        (200, "{}".into())
    });
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.settings_tab = SettingsTab::Providers;
    s.lead_model_data = Some(LeadModelSnapshot {
        coordinator_backend: Some("tot-t3".into()),
        selection: Some(LeadModelSelection {
            provider_id: "codex".into(), model_id: "fixture-current".into(),
            ..Default::default()
        }),
        ..Default::default()
    });
    s.lead_model_picker_open = true;
    s.composer_model_open = true;
    s.composer_model_search = TextEdit::new("fixture");
    let attempt = |s: &mut DesktopSurfacesState| {
        s.choose_composer_model("codex".into(), "fixture-next".into(), "Next fixture".into());
        assert!(s.lead_model_picker_open && s.composer_model_open);
        assert!(!s.composer_model_switching);
        assert_eq!(s.pending_model.as_ref().map(|(_, label)| label.as_str()), Some("Next fixture"));
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while s.mutation.is_pending() {
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        s.poll(-1.);
    };
    attempt(&mut s);
    assert!(s.lead_model_picker_open && s.composer_model_open);
    assert_eq!(s.composer_model_search.text, "fixture");
    assert!(s.composer_model_error.as_deref().unwrap().contains("Host refused"));
    assert_eq!(s.lead_model_data.as_ref().unwrap().selection.as_ref().unwrap().model_id, "fixture-current");
    attempt(&mut s);
    assert!(s.lead_model_picker_open && s.composer_model_open);
    assert_eq!(s.composer_model_search.text, "fixture");
    assert!(s.composer_model_error.is_none());
    assert_eq!(s.lead_model_data.as_ref().unwrap().selection.as_ref().unwrap().model_id, "fixture-next");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    handle.join().unwrap();
}

#[test]
fn provider_editor_links_to_instructions_only_when_sign_in_is_needed() {
    let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.active = Some(DesktopSurface::Settings);
    s.settings_tab = SettingsTab::Providers;
    s.providers_data = Some(serde_json::from_str(
        r#"{"available":true,"drivers":["codex"],"providers":[{"instanceId":"fixture","driver":"codex","name":"Example profile","enabled":true,"installed":true,"auth":"unauthenticated"}]}"#,
    ).unwrap());
    let mut rt = Runtime::new(
        HarnessState { surfaces: s },
        |st: &HarnessState, cx| view(st, |st| &st.surfaces, |st| &mut st.surfaces,
            &st.surfaces.colors(cx.system_dark()), true, &Default::default(), 0.),
        (480., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(0.);
    click_key(&mut rt, "provider-configure-fixture");
    let has_help = |rt: &Runtime<HarnessState>| rt.elements().iter().any(|el|
        !el.exiting && el.key.as_deref() == Some("provider-sign-in-help-fixture"));
    assert!(has_help(&rt));
    click_key(&mut rt, "provider-sign-in-docs-fixture");
    assert_eq!(rt.take_url_requests(), ["https://learn.chatgpt.com/docs/auth"]);
    assert!(!rt.state.surfaces.mutation.is_pending());

    rt.state.surfaces.providers_data.as_mut().unwrap().providers[0].auth = "authenticated".into();
    rt.invalidate();
    rt.frame(1. / 60.);
    assert!(!has_help(&rt));
}

#[test]
fn provider_add_checks_ids_and_preserves_the_draft_until_host_accepts() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    let (origin, handle) = spawn_disposable_http(move |method, path, body| {
        if method == "POST" && path == "/api/providers/create" {
            let data: Value = serde_json::from_str(body).unwrap();
            assert_eq!(data["driver"], "codex");
            assert_eq!(data["instanceId"], "codex_work_2");
            assert_eq!(data["displayName"], "Work");
            if count.fetch_add(1, Ordering::SeqCst) == 0 {
                return (503, r#"{"error":"Try again."}"#.into());
            }
            return (200, r#"{"available":true,"drivers":["codex"],"providers":[{"instanceId":"codex_work_2","enabled":true}]}"#.into());
        }
        (200, "{}".into())
    });
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.providers_data = Some(serde_json::from_str(
        r#"{"available":true,"drivers":["codex"],"providers":[{"instanceId":"codex_work","enabled":false}]}"#,
    ).unwrap());
    s.toggle_provider_add();
    for bad in ["codex_work", "9starts_with_digit", "invalid id", &"x".repeat(65)] {
        s.provider_add_instance_id = TextEdit::new(bad);
        s.submit_create_provider();
        assert!(s.settings_error.is_some());
        assert!(!s.mutation.is_pending());
    }
    s.provider_add_instance_id = TextEdit::new("");
    s.provider_add_display_name = TextEdit::new(&"🌵".repeat(41));
    assert!(s.provider_add_id().is_err());
    s.provider_add_display_name = TextEdit::new(&"a".repeat(80));
    assert_eq!(s.provider_add_id().unwrap().len(), 64);
    s.provider_add_display_name = TextEdit::new("Work");
    assert_eq!(s.provider_add_id().unwrap(), "codex_work_2");
    s.provider_add_instance_id = TextEdit::new("codex_work_2");
    let wait = |state: &mut DesktopSurfacesState| {
        let start = std::time::Instant::now();
        while state.mutation.is_pending() {
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(5));
        }
        state.poll(-1.);
    };
    s.submit_create_provider();
    s.submit_create_provider();
    assert!(s.provider_add_open);
    wait(&mut s);
    assert!(s.settings_error.is_some());
    assert!(s.provider_add_open);
    assert_eq!(s.provider_add_display_name.text, "Work");
    assert_eq!(s.provider_add_instance_id.text, "codex_work_2");
    s.provider_add_instance_id = TextEdit::new("");
    s.submit_create_provider();
    wait(&mut s);
    assert!(!s.provider_add_open);
    assert!(s.provider_add_display_name.text.is_empty());
    assert_eq!(s.providers_data.unwrap().providers[0].instance_id, "codex_work_2");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    handle.join().unwrap();
}

#[test]
fn provider_extensions_never_offer_actions_for_a_previous_profile() {
    let (origin, handle) = spawn_disposable_http(|method, path, _| {
        if method == "GET" && path == "/api/provider-plugins?instanceId=second" {
            return (200, r#"{"instanceId":"second","profileKey":"second-profile","entries":[{"id":"second-extension","kind":"plugin","state":"available","actions":["Add"]}]}"#.into());
        }
        (200, "{}".into())
    });
    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.settings_tab = SettingsTab::Apps;
    s.apps_provider_id = Some("first".into());
    s.providers_data = Some(serde_json::from_str(
        r#"{"available":true,"providers":[{"instanceId":"first","enabled":true},{"instanceId":"second","enabled":true}]}"#,
    ).unwrap());
    s.plugins_data = Some(serde_json::from_str(
        r#"{"instanceId":"first","profileKey":"first-profile","entries":[{"id":"first-extension","kind":"plugin","state":"available","actions":["Add"]}]}"#,
    ).unwrap());
    let mut rt = Runtime::new(
        HarnessState { surfaces: s },
        |st: &HarnessState, cx| {
            let c = st.surfaces.colors(cx.system_dark());
            settings_integrations::settings_apps_body(
                &st.surfaces, |st: &mut HarnessState| &mut st.surfaces, &c, rune::col().gap(12.),
            )
        },
        (375., 720.),
        Env::new(false, 1.),
    );
    let has = |rt: &Runtime<HarnessState>, key: &str| {
        rt.elements().iter().any(|el| !el.exiting && el.key.as_deref() == Some(key))
    };

    rt.frame(0.);
    assert!(has(&rt, "plugin-first-extension-Add"));
    click_key(&mut rt, "apps-provider-second");
    assert_eq!(rt.state.surfaces.apps_provider_id.as_deref(), Some("second"));
    assert!(rt.state.surfaces.plugins_data.is_none());
    assert!(!has(&rt, "plugin-first-extension-Add"));

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while rt.state.surfaces.plugins_load.is_pending() {
        assert!(std::time::Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    }
    rt.state.surfaces.poll(-1.);
    rt.invalidate();
    rt.frame(1. / 60.);
    assert!(has(&rt, "plugin-second-extension-Add"));
    assert!(!has(&rt, "plugin-first-extension-Add"));

    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    handle.join().unwrap();
}

#[test]
fn extensions_show_configured_servers_first_and_respect_read_only_access() {
    for read_only in [false, true] {
        let scopes = scopes_vec(&["read", "chat:write"]);
        let client = if read_only {
            DesktopClient::new("https://tot.example", "inst-fixture", "token", None, Some(&scopes))
        } else {
            DesktopClient::new("http://127.0.0.1:1", "", "", None, None)
        }.unwrap();
        let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        s.settings_tab = SettingsTab::Apps;
        s.apps_subtab = AppsSubTab::DirectConnections;
        s.app_connections_data = Some(serde_json::from_str(
            r#"{
                "connections":[{"id":"fixture","name":"An intentionally long workspace collaboration server name","status":"connected","detail":"Connected over HTTPS"}],
                "sessions":[{"threadId":"fixture-thread","environmentId":"fixture-env","providerInstanceId":"fixture-provider","title":"Workspace helper","supported":true}],
                "discovered":[{"id":"another","name":"Local dev workspace","detail":"User configured","source":"Codex","available":true,"local":true}]
            }"#,
        ).unwrap());
        let mut rt = Runtime::new(
            HarnessState { surfaces: s },
            |st: &HarnessState, cx| {
                let c = st.surfaces.colors(cx.system_dark());
                settings_integrations::settings_apps_body(
                    &st.surfaces, |st: &mut HarnessState| &mut st.surfaces, &c, rune::col().gap(12.),
                )
            },
            (320., 900.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        let find = |key: &str| elements.iter().find(|el| el.key.as_deref() == Some(key));
        assert!(find("app-conn-row-fixture").is_some());
        assert!(find("app-grant-fixture-fixture-thread").is_some());
        if read_only {
            assert!(find("mcp-found-another").is_none());
            assert!(find("app-conn-add").is_none());
        } else {
            assert!(find("app-conn-row-fixture").unwrap().rect[1] < find("mcp-found-another").unwrap().rect[1]);
            assert!(find("mcp-found-another").unwrap().rect[1] < find("app-conn-add").unwrap().rect[1]);
        }
        for el in elements.iter().filter(|el| matches!(el.role, "button" | "switch" | "radio" | "textbox")) {
            assert!(
                el.rect[0] >= 0. && el.rect[0] + el.rect[2] <= 321.,
                "mcp control {:?} overflows: {:?}", el.key, el.rect,
            );
        }
    }
}

#[test]
fn providers_settings_groups_enabled_disabled_and_distinguishes_lead_from_worker() {
    let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
    let mut surfaces =
        DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::Providers;
    surfaces.lead_model_data = Some(LeadModelSnapshot {
        coordinator_backend: Some("tot-t3".into()),
        selection: Some(LeadModelSelection {
            provider_id: "codex".into(),
            provider_title: "Codex".into(),
            model_id: "gpt-5".into(),
            model_title: "GPT-5".into(),
            ..LeadModelSelection::default()
        }),
        providers: vec![LeadModelProvider {
            provider_instance_id: "codex".into(),
            driver_kind: "codex".into(),
            display_name: Some("Codex".into()),
            can_run_child_task: true,
            models: vec![LeadModelOption {
                supports_audio_input: false,
                id: "gpt-5".into(),
                label: Some("GPT-5".into()),
                options: vec![],
            }],
            ..LeadModelProvider::default()
        }],
        ..LeadModelSnapshot::default()
    });
    surfaces.providers_data = Some(ProvidersSnapshot {
        available: true,
        update_checks: true,
        drivers: vec!["codex".into(), "claudeAgent".into()],
        providers: vec![
            // Disabled listed first in host payload to verify grouping separates On/Off sections.
            ProviderRow {
                instance_id: "opencode".into(),
                driver: "opencode".into(),
                name: "OpenCode".into(),
                enabled: false,
                installed: true,
                version: Some("0.9.0".into()),
                status: "disabled".into(),
                ..ProviderRow::default()
            },
            // Enabled but missing install should sit after installed enabled providers.
            ProviderRow {
                instance_id: "gemini".into(),
                driver: "gemini".into(),
                name: "Gemini".into(),
                enabled: true,
                installed: false,
                status: "warning".into(),
                ..ProviderRow::default()
            },
            // Lead model provider (in_use because selected as main conversation lead model).
            ProviderRow {
                instance_id: "codex".into(),
                driver: "codex".into(),
                name: "Codex".into(),
                enabled: true,
                installed: true,
                version: Some("0.4.0".into()),
                status: "ready".into(),
                auth: "authenticated".into(),
                auth_label: Some("ChatGPT Plus".into()),
                in_use: true,
                latest_version: Some("0.5.0".into()),
                behind_latest: true,
                can_update: true,
                ..ProviderRow::default()
            },
            // Non-lead provider with in_use = true (active worker thread depends on it).
            ProviderRow {
                instance_id: "claude".into(),
                driver: "claudeAgent".into(),
                name: "Claude".into(),
                enabled: true,
                installed: true,
                version: Some("2.1.0".into()),
                status: "ready".into(),
                auth: "authenticated".into(),
                in_use: true,
                ..ProviderRow::default()
            },
            // Removable disabled custom instance.
            ProviderRow {
                instance_id: "codex_work".into(),
                driver: "codex".into(),
                name: "Codex Work".into(),
                enabled: false,
                installed: false,
                status: "disabled".into(),
                config: Some(ProviderConfig::default()),
                ..ProviderRow::default()
            },
        ],
        ..ProvidersSnapshot::default()
    });

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1400.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    let elements = rt.elements();
    let find_rect = |key: &str| {
        elements
            .iter()
            .find(|el| el.key.as_deref() == Some(key))
            .map(|el| el.rect)
            .unwrap_or_else(|| panic!("missing element {key}"))
    };
    let texts: Vec<&str> = elements.iter().filter_map(|el| el.text.as_deref()).collect();

    // Claude can be pinned before the first usage snapshot arrives.
    assert!(find_rect("provider-pin-claude")[2] > 0.);
    // Confusing old "In use" badge is gone; the main conversation's and workers' accounts say so.
    assert!(!texts.contains(&"In use"), "old 'In use' badge must not render: {texts:?}");
    let role = |id: &str| {
        let badge = elements.iter().position(|el| el.key.as_deref() == Some(&format!("provider-role-{id}"))).unwrap();
        elements.iter().find(|el| el.parent == Some(badge)).and_then(|el| el.text.as_deref())
    };
    assert_eq!((role("codex"), role("claude")), (Some("Main conversation"), Some("Active worker")));
    assert!(texts.contains(&"Ready"));
    assert!(texts.contains(&"Not installed"));

    // Separate Enabled and Disabled sections, with installed enabled rows above missing installs,
    // and Disabled section strictly below Enabled section.
    let enabled_list = find_rect("providers-enabled-list");
    let disabled_list = find_rect("providers-disabled-list");
    assert!(
        enabled_list[1] + enabled_list[3] < disabled_list[1],
        "disabled list must render below enabled list"
    );

    let codex_row = find_rect("provider-row-codex");
    let claude_row = find_rect("provider-row-claude");
    let gemini_row = find_rect("provider-row-gemini");
    let opencode_row = find_rect("provider-row-opencode");
    assert!(codex_row[1] < gemini_row[1], "installed enabled row sits ahead of missing install");
    assert!(claude_row[1] < gemini_row[1], "installed enabled row sits ahead of missing install");
    assert!(gemini_row[1] < opencode_row[1], "enabled rows sit above disabled rows");

    // Safety: in-use lead & worker toggles remain locked and do not mutate on click.
    click_key(&mut rt, "provider-enable-codex");
    assert!(!rt.state.surfaces.mutation.is_pending());
    click_key(&mut rt, "provider-enable-claude");
    assert!(!rt.state.surfaces.mutation.is_pending());

    // Update still requires two-step confirmation before mutating.
    click_key(&mut rt, "provider-update-codex");
    let review = rt.state.surfaces.provider_update_review.as_ref().unwrap();
    assert_eq!((review.instance_id.as_str(), review.version.as_str()), ("codex", "0.5.0"));
    assert!(!rt.state.surfaces.mutation.is_pending());
    click_key(&mut rt, "provider-update-confirm-codex-cancel");
    assert!(rt.state.surfaces.provider_update_review.is_none());

    // A catalog refresh must not turn the reviewed version into a different update.
    click_key(&mut rt, "provider-update-codex");
    rt.update(|st, _| {
        let codex = st.surfaces.providers_data.as_mut().unwrap().providers.iter_mut()
            .find(|provider| provider.instance_id == "codex").unwrap();
        codex.latest_version = Some("0.6.0".into());
    });
    rt.frame(1. / 60.);
    assert_eq!(rt.state.surfaces.provider_update_review.as_ref().unwrap().version, "0.5.0");
    let elements = rt.elements();
    assert!(!elements.iter().any(|el| !el.exiting && el.key.as_deref() == Some("provider-update-confirm-codex-confirm")));
    assert!(elements.iter().any(|el| el.text.as_deref().is_some_and(|t| t.contains("v0.5.0 is no longer offered"))));
    rt.state.surfaces.confirm_update_provider("codex".into(), "0.6.0".into());
    assert!(!rt.state.surfaces.mutation.is_pending(), "an unreviewed version must not start");
    rt.state.surfaces.confirm_update_provider("codex".into(), "0.5.0".into());
    assert!(!rt.state.surfaces.mutation.is_pending(), "the removed offer must not start");
    assert!(rt.state.surfaces.provider_update_review.is_none());
    assert!(rt.state.surfaces.settings_error.as_deref().is_some_and(|error| error.contains("offer changed")));
    rt.invalidate();
    rt.frame(1. / 60.);

    // Apps action works on enabled installed provider.
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-open-apps-codex"))
    );

    // Disabled custom provider can still open Configure, reach Remove confirmation, and cancel safely.
    click_key(&mut rt, "provider-configure-codex_work");
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("provider-remove-codex_work"))
    );
    click_key(&mut rt, "provider-remove-codex_work");
    assert_eq!(
        rt.state.surfaces.provider_confirm_remove_id.as_deref(),
        Some("codex_work")
    );
    assert!(!rt.state.surfaces.mutation.is_pending());
    rt.update(|_, tx| tx.scroll_into_view_in("settings-scroll", "provider-remove-confirm-codex_work-cancel"));
    for _ in 0..30 { rt.frame(1. / 60.); }
    click_key(&mut rt, "provider-remove-confirm-codex_work-cancel");
    assert!(rt.state.surfaces.provider_confirm_remove_id.is_none());

    // Empty enabled state renders clearly when all providers are turned off.
    for p in &mut rt.state.surfaces.providers_data.as_mut().unwrap().providers {
        p.enabled = false;
    }
    rt.invalidate();
    rt.frame(1. / 60.);
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("providers-enabled-empty"))
    );
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("providers-disabled-list"))
    );
}

#[test]
fn own_device_pairing_qr_expiry_redaction_and_tailscale_network_mode() {
    let secret_code = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345";
    let invite_hits = Arc::new(AtomicUsize::new(0));
    let revoke_hits = Arc::new(AtomicUsize::new(0));
    let network_hits = Arc::new(AtomicUsize::new(0));
    let ih = invite_hits.clone();
    let rh = revoke_hits.clone();
    let nh = network_hits.clone();

    let (origin, handle) = spawn_disposable_http(move |method, path, body| {
        if method == "POST" && path == "/api/machines/invite" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["label"], "My iPhone");
            assert_eq!(v["access"], "control");
            ih.fetch_add(1, Ordering::SeqCst);
            return (
                200,
                format!(
                    r#"{{"protocol":"tot-pairing-v1","endpoint":"https://box.tailnet.ts.net:8443","instanceId":"inst-1","origin":"https://box.tailnet.ts.net:8443","label":"My iPhone","code":"{secret_code}","expiresAt":1700000600000}}"#
                ),
            );
        }
        if method == "POST" && path == "/api/machines/revoke" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["code"], secret_code);
            rh.fetch_add(1, Ordering::SeqCst);
            return (200, r#"{"ok":true}"#.into());
        }
        if method == "POST" && path == "/api/machines/network" {
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["mode"], "embedded");
            assert_eq!(v["port"], 443);
            assert_eq!(v["hostname"], "my-tot");
            nh.fetch_add(1, Ordering::SeqCst);
            return (200, r#"{"ok":true}"#.into());
        }
        (200, r#"{"ok":true}"#.into())
    });

    let client = DesktopClient::new(&origin, "", "", None, None).unwrap();

    // 1. Pairing creation, fragment link format, QR encoding, and credential redaction in Debug logs.
    let payload = client
        .create_device_pairing(
            "https://box.tailnet.ts.net:8443",
            "My iPhone",
            PairingAccessLevel::Control,
            None,
        )
        .unwrap();
    assert_eq!(invite_hits.load(Ordering::SeqCst), 1);

    let link = build_pairing_link(&payload).unwrap();
    assert!(link.starts_with("https://box.tailnet.ts.net:8443/#tot-pair="));
    let qr_matrix = super::qr::encode_qr(&link).unwrap();
    assert!(qr_matrix.size >= 21);
    // Top-left 7x7 finder pattern corners are dark.
    assert!(qr_matrix.get(0, 0));
    assert!(qr_matrix.get(6, 0));
    assert!(qr_matrix.get(0, 6));
    assert!(qr_matrix.get(3, 3));
    let qr_pixels = qr_matrix.to_pixels(4);

    let active = ActivePairingCode {
        payload,
        link: link.clone(),
        qr_pixels: Some(qr_pixels),
    };
    let debug_str = format!("{active:?}");
    assert!(!debug_str.contains(secret_code), "pairing code must be redacted from Debug");
    assert!(!debug_str.contains("tot-pair="), "pairing link must be redacted from Debug");

    // Replacing an active code revokes the previous one first.
    let _ = client
        .create_device_pairing(
            "https://box.tailnet.ts.net:8443",
            "My iPhone",
            PairingAccessLevel::Control,
            Some(secret_code),
        )
        .unwrap();
    assert_eq!(revoke_hits.load(Ordering::SeqCst), 1);
    assert_eq!(invite_hits.load(Ordering::SeqCst), 2);

    // 2. Tailscale / private network mode validation & API contract.
    assert!(
        client
            .configure_private_network(true, NetworkMode::Embedded, 8443, Some("my-tot"))
            .is_err()
    );
    assert!(
        client
            .configure_private_network(true, NetworkMode::Embedded, 443, Some("Invalid_Host"))
            .is_err()
    );
    client
        .configure_private_network(true, NetworkMode::Embedded, 443, Some("my-tot"))
        .unwrap();
    assert_eq!(network_hits.load(Ordering::SeqCst), 1);

    // 3. Headless UI: deliberate pairing display, expiry enforcement, and network mode options.
    let mut surfaces =
        DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::HostDevices;
    surfaces.pairing_now_ms_override = Some(1700000300000);
    surfaces.host_devices_data = Some(HostDevicesSnapshot {
        machines: Some(MachinesSnapshot {
            host: Some(HostMachineInfo {
                name: "dev-box".into(),
                platform: "linux".into(),
                endpoint: "https://box.tailnet.ts.net:8443".into(),
                network_managed: false,
                network: Some(PrivateNetworkStatus {
                    mode: Some("system".into()),
                    available: true,
                    enabled: false,
                    port: 8443,
                    ..PrivateNetworkStatus::default()
                }),
                builtin_network: Some(PrivateNetworkStatus {
                    mode: Some("embedded".into()),
                    hostname: Some("tot".into()),
                    available: true,
                    enabled: false,
                    port: 443,
                    ..PrivateNetworkStatus::default()
                }),
                can_manage_devices: Some(true),
                can_manage_host: Some(true),
                current_device_id: None,
            }),
            devices: vec![],
            invitations: vec![],
        }),
        environments: None,
        host_links: None,
    });

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(0.);

    // Pairing form and QR code are NOT shown until user clicks "Pair device".
    assert!(
        !rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-form-panel"))
    );
    assert!(
        !rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-qr-image"))
    );

    click_key(&mut rt, "pair-device-toggle");
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-create-code"))
    );

    // Inject active pairing code (as returned by Create pairing code) and verify QR + Copy link appear while unexpired.
    rt.state.surfaces.active_pairing = Some(active);
    rt.invalidate();
    rt.frame(1. / 60.);
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-qr-image"))
    );
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-copy-link"))
    );

    // Advance clock past expires_at: QR image and Copy link MUST disappear immediately.
    rt.state.surfaces.pairing_now_ms_override = Some(1700000600001);
    rt.settle_all();
    rt.frame(1. / 60.);
    assert!(
        !rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-qr-image"))
    );
    assert!(
        !rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some("pairing-copy-link"))
    );

    // Only the receipt for the displayed invitation closes the QR, not another device
    // with the same label. A consumed invitation never keeps showing its copy action.
    let mut receipt = MachinesSnapshot::default();
    receipt.devices.push(PairedDeviceEntry {
        label: "My iPhone".into(),
        invitation_id: Some("unrelated".into()),
        ..Default::default()
    });
    let surfaces = &mut rt.state.surfaces;
    let active = surfaces.active_pairing.as_mut().unwrap();
    active.payload.invitation_id = Some("expected".into());
    assert!(!surfaces.apply_pairing_receipt(&receipt));
    receipt.devices[0].invitation_id = Some("expected".into());
    assert!(surfaces.apply_pairing_receipt(&receipt));
    rt.invalidate();
    rt.frame(1. / 60.);
    assert!(rt.find("pairing-connected").is_some());
    assert!(rt.find("pairing-copy-link").is_none());

    // Closing Settings clears active pairing state.
    rt.state.surfaces.close();
    assert!(rt.state.surfaces.active_pairing.is_none());
    assert!(!rt.state.surfaces.pairing_panel_open);

    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    let _ = handle.join();
}

#[test]
fn pending_theme_changes_survive_navigation_and_save_in_order() {
    let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
    let mut s = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
    s.appearance_target = AppearanceTarget::Host;
    // A previous settings read may have finished just before the palette click.
    s.settings_load.request((), |_| Ok(HostSettingsSnapshot::default()));
    s.apply_appearance_change(Some(AppearanceMode::Dark), None, None);
    s.request_settings_load();
    s.apply_appearance_change(Some(AppearanceMode::Light), None, None);
    assert_eq!(s.appearance.effective().mode, AppearanceMode::Light);
    let order: Vec<_> = s.prefs_queue.iter().map(|p| p.theme.as_deref()).collect();
    assert_eq!(order, [Some("dark"), Some("light")]);
    assert!(s.settings_load.take().is_none());
}

#[cfg(not(target_os = "ios"))]
#[test]
fn dictation_settings_report_missing_assets_and_keep_cleanup_device_local() {
    let path = std::env::temp_dir().join(format!("tot-dictation-settings-{}", uuid::Uuid::new_v4()));
    let mut surfaces = populated_settings();
    surfaces.record_audio = false;
    surfaces.dictation_settings = Some(settings_personal::DictationSettings::at(path.clone()));
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            settings_personal::settings_general_body(
                &s.surfaces, |state: &mut HarnessState| &mut state.surfaces,
                &c, rune::col().w_full(), false, false,
            )
        },
        (900., 1000.),
        Env::new(false, 1.),
    );
    rt.frame(0.);
    assert!(rt.elements().iter().any(|el| {
        el.key.as_deref() == Some("settings-dictation-download")
    }));
    click_key(&mut rt, "settings-record-audio");
    assert!(crate::dictation::local::record_audio(&path));
    click_key(&mut rt, "settings-record-audio");
    assert!(!crate::dictation::local::record_audio(&path));
    assert!(!crate::dictation::local::cleanup_enabled(&path));
    click_key(&mut rt, "settings-dictation-cleanup");
    assert!(crate::dictation::local::cleanup_enabled(&path));
    click_key(&mut rt, "settings-dictation-cleanup");
    assert!(!crate::dictation::local::cleanup_enabled(&path));
    for loaded in [true, false, true] {
        crate::dictation::model::fixture_model(&path, loaded);
        rt.update(|s, _| {
            s.surfaces.dictation_settings = Some(settings_personal::DictationSettings::at(path.clone()));
        });
        rt.frame(1.);
        assert_eq!(rt.elements().iter().any(|el| {
            el.key.as_deref() == Some("settings-dictation-download")
        }), !loaded);
    }
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn workspace_edit_actions_validate_keep_rejected_drafts_and_retry() {
    let persona_saves = Arc::new(AtomicUsize::new(0));
    let routine_saves = Arc::new(AtomicUsize::new(0));
    let persona_calls = persona_saves.clone();
    let routine_calls = routine_saves.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| match (method, path) {
        ("POST", "/api/act-as") => {
            let value: Value = serde_json::from_str(body).unwrap();
            assert_eq!(value["action"], "save");
            assert_eq!(value["id"], "release-help");
            assert_eq!(value["name"], "Release help");
            // Leaves the form a moment to show it is saving.
            thread::sleep(Duration::from_millis(100));
            if persona_calls.fetch_add(1, Ordering::SeqCst) == 0 {
                (409, r#"{"error":"Fixture rejected persona"}"#.into())
            } else {
                (200, r#"{"ok":true}"#.into())
            }
        }
        ("POST", "/api/routines") => {
            let value: Value = serde_json::from_str(body).unwrap();
            assert_eq!(value["id"], "r1");
            assert_eq!(value["action"], "update");
            assert_eq!(value["prompt"], "Give me a concise changelog.");
            // Leaves the form a moment to show it is saving.
            thread::sleep(Duration::from_millis(100));
            if routine_calls.fetch_add(1, Ordering::SeqCst) == 0 {
                (409, r#"{"error":"Fixture rejected routine"}"#.into())
            } else {
                (200, r#"{"ok":true}"#.into())
            }
        }
        ("GET", "/api/act-as?view=personas") => (200, r#"{"personas":[{"id":"release-help","name":"Release help"}]}"#.into()),
        ("GET", path) if path.starts_with("/api/routines") => (200, r#"{"owner":"tot","routines":[]}"#.into()),
        _ => (200, r#"{}"#.into()),
    });
    let mut surfaces = populated_settings();
    surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    surfaces.settings_tab = SettingsTab::Personas;
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            rune::col().w_full().h_full().fill(c.panel)
                .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.))
        },
        (1220., 1000.), Env::new(true, 1.),
    );
    let settle = |rt: &mut Runtime<HarnessState>| {
        for _ in 0..24 { rt.frame(1. / 60.); }
    };
    let click = |rt: &mut Runtime<HarnessState>, key| {
        click_key(rt, key);
        settle(rt);
    };
    let enabled = |rt: &Runtime<HarnessState>, key| rt.elements().iter()
        .any(|e| !e.exiting && e.key.as_deref() == Some(key) && e.focusable && e.visible == e.rect);
    let complete = |rt: &mut Runtime<HarnessState>| {
        for _ in 0..240 {
            rt.update(|s, _| { s.surfaces.poll(-1.); });
            if !rt.state.surfaces.mutation.is_pending() {
                settle(rt);
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("mock mutation timed out");
    };

    settle(&mut rt);
    click(&mut rt, "persona-new");
    assert!(!enabled(&rt, "persona-form-save"));
    rt.update(|s, _| {
        s.surfaces.persona_name = rune::TextEdit::new("Release help");
        s.surfaces.persona_id = rune::TextEdit::new("/release-help");
    });
    settle(&mut rt);
    assert!(!enabled(&rt, "persona-form-save"));
    rt.update(|s, _| s.surfaces.persona_id = rune::TextEdit::new("release-help"));
    settle(&mut rt);
    assert!(enabled(&rt, "persona-form-save"));
    click_key(&mut rt, "persona-form-save");
    assert!(rt.state.surfaces.persona_form_open);
    assert!(!enabled(&rt, "persona-form-save"));
    complete(&mut rt);
    assert!(rt.state.surfaces.settings_error.is_some());
    assert_eq!(rt.state.surfaces.persona_id.text, "release-help");
    assert_eq!(rt.state.surfaces.persona_name.text, "Release help");
    click(&mut rt, "persona-form-save");
    complete(&mut rt);
    assert!(!rt.state.surfaces.persona_form_open);
    assert_eq!(persona_saves.load(Ordering::SeqCst), 2);

    rt.update(|s, _| s.surfaces.settings_tab = SettingsTab::Routines);
    settle(&mut rt);
    click(&mut rt, "routine-edit-r1");
    assert!(!enabled(&rt, "routine-edit-save-r1"));
    rt.update(|s, _| s.surfaces.routine_edit_prompt = rune::TextEdit::new("Give me a concise changelog."));
    settle(&mut rt);
    assert!(enabled(&rt, "routine-edit-save-r1"));
    // One frame on, before the host can answer.
    click_key(&mut rt, "routine-edit-save-r1");
    assert_eq!(rt.state.surfaces.routine_editing_id.as_deref(), Some("r1"));
    assert!(!enabled(&rt, "routine-edit-save-r1"));
    complete(&mut rt);
    assert!(rt.state.surfaces.settings_error.is_some());
    assert_eq!(rt.state.surfaces.routine_edit_prompt.text, "Give me a concise changelog.");
    click(&mut rt, "routine-edit-save-r1");
    complete(&mut rt);
    assert!(rt.state.surfaces.routine_editing_id.is_none());
    assert_eq!(routine_saves.load(Ordering::SeqCst), 2);

    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    server.join().unwrap();
}

#[test]
fn workspace_project_picker_profile_removal_and_import_use_only_mock_host() {
    let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = requests.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| {
        let payload: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        if method == "POST" { seen.lock().unwrap().push((path.to_owned(), payload.clone())); }
        match (method, path) {
            ("GET", "/api/projects") => {
                let connected = seen.lock().unwrap().iter().any(|(path, _)| path == "/api/projects/import/connect");
                (200, serde_json::json!({
                    "projects":[{"id":"p1","title":"Tot","workspaceRoot":"/fixture/tot"}],
                    "importSource":{"connected":connected,"state":if connected { "connected" } else { "never" }}
                }).to_string())
            }
            ("POST", "/api/projects/browse") => {
                let folder = payload["path"].as_str().filter(|p| !p.is_empty()).unwrap_or("/fixture");
                (200, serde_json::json!({
                    "path":folder,"machine":"fixture","parent":"/fixture",
                    "folders":[{"name":"tot","path":"/fixture/tot","repository":true}]
                }).to_string())
            }
            ("POST", "/api/projects/preferences") => (200, r#"{"projectId":"p1","title":"Tot","icon":"","checkout":"inherit","pull":null,"actions":[],"revision":"r"}"#.into()),
            ("POST", "/api/projects/inspect") => (200, r#"{"projectId":"p1","title":"Tot","workspaceRoot":"/fixture/tot","threads":2,"archivedThreads":1}"#.into()),
            ("POST", "/api/projects/storage-review") => (200, r#"{"projectId":"p1","entries":[{"path":"/fixture/tot-worktree","reason":"Finished","eligible":true}]}"#.into()),
            _ => (200, r#"{}"#.into()),
        }
    });

    let mut surfaces = populated_settings();
    surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    surfaces.settings_tab = SettingsTab::Projects;
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            rune::col().w_full().h_full().fill(c.panel)
                .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.))
        },
        (1260., 1160.), Env::new(false, 1.),
    );
    let settle = |rt: &mut Runtime<HarnessState>| {
        for _ in 0..24 { rt.frame(1. / 60.); }
    };
    let click = |rt: &mut Runtime<HarnessState>, key| {
        rt.update(|_, tx| tx.scroll_into_view_in("settings-scroll", key));
        settle(rt);
        click_key(rt, key);
        settle(rt);
    };
    let node = |rt: &Runtime<HarnessState>, key| rt.elements().into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("missing {key}"));
    let complete = |rt: &mut Runtime<HarnessState>| {
        for _ in 0..240 {
            rt.update(|s, _| { s.surfaces.poll(-1.); });
            if !rt.state.surfaces.mutation.is_pending() && !rt.state.surfaces.projects_load.is_pending() {
                settle(rt);
                assert!(rt.state.surfaces.settings_error.is_none(), "{:?}", rt.state.surfaces.settings_error);
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("mock project request timed out");
    };

    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    settle(&mut rt);
    click(&mut rt, "projects-browse");
    complete(&mut rt);
    assert_eq!(rt.state.surfaces.project_add_root.text, "/fixture");
    rt.update(|s, _| s.surfaces.project_add_root = rune::TextEdit::new("/fixture/tot"));
    settle(&mut rt);
    assert!(!node(&rt, "projects-add-submit").focusable);
    click(&mut rt, "project-folder-go");
    complete(&mut rt);
    assert_eq!(rt.state.surfaces.project_folders.as_ref().unwrap().path, "/fixture/tot");
    click(&mut rt, "project-folder-up");
    complete(&mut rt);
    click(&mut rt, "project-folder//fixture/tot");
    complete(&mut rt);
    click(&mut rt, "projects-folder-cancel");
    assert!(rt.state.surfaces.project_folders.is_none());

    click(&mut rt, "project-row-p1");
    complete(&mut rt);
    assert!(!node(&rt, "project-profile-save").focusable);
    assert!(rt.elements().iter().all(|el| el.key.as_deref() != Some("project-row-p1") || el.exiting));
    click(&mut rt, "project-detail-back");
    click(&mut rt, "project-row-p1");
    assert!(!rt.state.surfaces.mutation.is_pending(), "reopening a fresh profile must not reload it");
    assert!(rt.elements().iter().any(|el| el.key.as_deref() == Some("project-preferences-editor") && !el.exiting));
    rt.update(|s, _| s.surfaces.profile_title = rune::TextEdit::new("Work in progress"));
    settle(&mut rt);
    assert!(node(&rt, "project-profile-save").focusable);
    click(&mut rt, "project-profile-reset");
    assert_eq!(rt.state.surfaces.profile_title.text, "Tot");
    click(&mut rt, "project-clean-p1");
    complete(&mut rt);
    click(&mut rt, "storage-select-0");
    assert!(rt.state.surfaces.storage_selection.contains("/fixture/tot-worktree"));
    click(&mut rt, "storage-select-all");
    assert!(rt.state.surfaces.storage_selection.is_empty());
    click(&mut rt, "storage-done");
    assert!(rt.state.surfaces.storage_report.is_none());

    click(&mut rt, "project-inspect-p1");
    complete(&mut rt);
    assert!(!node(&rt, "project-delete-confirm-p1").focusable);
    click_key(&mut rt, "project-delete-copy-p1");
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some("Tot"));
    assert!(rt.state.surfaces.project_delete_confirm.text.is_empty(), "copy never fills or submits the confirmation");
    click_key(&mut rt, "project-delete-input-p1");
    rt.paste("Tot");
    settle(&mut rt);
    assert!(node(&rt, "project-delete-confirm-p1").focusable);
    click_key(&mut rt, "project-delete-cancel-p1");
    settle(&mut rt);
    assert!(rt.state.surfaces.project_inspection.is_none());
    click(&mut rt, "project-detail-back");
    click(&mut rt, "projects-import-connect");
    complete(&mut rt);
    click(&mut rt, "projects-import-run");
    complete(&mut rt);

    let writes = requests.lock().unwrap();
    assert!(writes.iter().any(|(path, data)| path == "/api/projects/storage-review" && data["preview"] == true));
    assert!(writes.iter().any(|(path, _)| path == "/api/projects/import"));
    assert_eq!(writes.iter().filter(|(path, _)| path == "/api/projects/preferences").count(), 1);
    assert!(!writes.iter().any(|(path, _)| path == "/api/projects/delete" || path == "/api/projects/add"));
    drop(writes);
    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    server.join().unwrap();
}


#[test]
fn workspace_project_reentry_revalidates_expired_and_missing_profiles_without_losing_drafts() {
    let reads = Arc::new(AtomicUsize::new(0));
    let seen = reads.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| match (method, path) {
        ("GET", "/api/projects") => (200, r#"{"projects":[{"id":"p1","title":"Tot","workspaceRoot":"/fixture/tot"}]}"#.into()),
        ("POST", "/api/projects/preferences") => {
            assert_eq!(serde_json::from_str::<Value>(body).unwrap(), serde_json::json!({"projectId":"p1"}));
            let revision = seen.fetch_add(1, Ordering::SeqCst) + 1;
            (200, serde_json::json!({
                "projectId": "p1", "title": "Tot", "icon": format!("icon-{revision}.png"),
                "checkout": "worktree", "pull": true, "actions": [], "revision": format!("r{revision}"),
            }).to_string())
        }
        _ => (200, "{}".into()),
    });
    let mut surfaces = populated_settings();
    surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    let profile: ProjectProfile = serde_json::from_str(
        r#"{"projectId":"p1","title":"Tot","icon":"old.png","checkout":"inherit","pull":null,"actions":[],"revision":"r0"}"#,
    ).unwrap();
    surfaces.project_detail = Some("p1".into());
    surfaces.apply_project_profile(profile.clone(), None);
    surfaces.profile_title = TextEdit::new("My unsaved name");
    surfaces.action_name = TextEdit::new("Unfinished action");
    surfaces.project_profiles.insert(
        profile.project_id.clone(),
        (std::time::Instant::now() - Duration::from_secs(61), profile),
    );
    let complete = |surfaces: &mut DesktopSurfacesState| {
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            surfaces.poll(-1.);
            assert!(std::time::Instant::now() < deadline, "mock project request timed out");
            // Latest stops being pending as soon as the response lands. Apply it
            // before checking the profile, including any follow-up read it starts.
            if !surfaces.mutation.is_pending() && !surfaces.projects_load.is_pending() && !surfaces.poll(-1.) {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(surfaces.settings_error.is_none(), "{:?}", surfaces.settings_error);
    };

    surfaces.select_settings_tab(SettingsTab::Projects);
    complete(&mut surfaces);
    assert_eq!(surfaces.project_profile.as_ref().unwrap().revision, "r1");
    assert_eq!(surfaces.profile_title.text, "My unsaved name");
    assert_eq!(surfaces.profile_icon.text, "icon-1.png");
    assert_eq!(surfaces.action_name.text, "Unfinished action");

    surfaces.close();
    surfaces.project_profiles.remove("p1");
    surfaces.open(DesktopSurface::Settings);
    complete(&mut surfaces);
    assert_eq!(surfaces.project_profile.as_ref().unwrap().revision, "r2");
    assert_eq!(surfaces.profile_title.text, "My unsaved name");
    assert_eq!(surfaces.profile_icon.text, "icon-2.png");
    assert_eq!(surfaces.action_name.text, "Unfinished action");

    surfaces.select_settings_tab(SettingsTab::Projects);
    complete(&mut surfaces);
    assert_eq!(reads.load(Ordering::SeqCst), 2, "fresh reentry must not start another profile request");
    let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
    server.join().unwrap();
}

#[test]
fn workspace_project_identity_conflict_requires_review_at_the_shown_revision() {
    let mut surfaces = populated_settings();
    surfaces.client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
    surfaces.settings_tab = SettingsTab::Projects;
    surfaces.project_detail = Some("p1".into());
    let make_profile = |title: &str, icon: &str, revision: &str| {
        serde_json::from_value::<ProjectProfile>(serde_json::json!({
            "projectId": "p1", "title": title, "icon": icon, "revision": revision,
            "checkout": "inherit", "pull": null, "actions": [],
        })).unwrap()
    };
    surfaces.apply_project_profile(make_profile("Tot", "old.png", "r0"), None);
    surfaces.profile_title = TextEdit::new("Local name");
    surfaces.profile_icon = TextEdit::new("local.png");
    surfaces.action_name = TextEdit::new("Unfinished action");
    surfaces.apply_project_profile(make_profile("Remote name", "old.png", "r1"), None);
    assert_eq!(surfaces.project_identity_conflicts(), (true, false));
    assert_eq!(surfaces.profile_title.text, "Local name");
    assert_eq!(surfaces.profile_icon.text, "local.png");

    let attempted = serde_json::json!({"kind":"identity","title":"Local name","icon":"local.png"});
    surfaces.project_preferences("p1".into(), Some(attempted.clone()));
    assert!(!surfaces.mutation.is_pending(), "a conflict must not dispatch against the rebased revision");
    surfaces.apply_project_profile(make_profile("Remote name", "old.png", "r2"), None);
    surfaces.resolve_project_identity("p1", "r1", true);
    assert_eq!(surfaces.project_identity_conflicts(), (true, false), "stale review cannot approve a newer revision");
    surfaces.project_preferences("p1".into(), Some(attempted));
    assert!(!surfaces.mutation.is_pending());

    surfaces.resolve_project_identity("p1", "r2", false);
    assert_eq!(surfaces.profile_title.text, "Remote name");
    assert_eq!(surfaces.profile_icon.text, "local.png", "accepting the conflict only resets affected fields");
    assert_eq!(surfaces.action_name.text, "Unfinished action");
    assert_eq!(surfaces.project_identity_conflicts(), (false, false));

    surfaces.apply_project_profile(make_profile("Remote name", "remote.png", "r3"), None);
    assert_eq!(surfaces.project_identity_conflicts(), (false, true));
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            rune::col().w_full().h_full().fill(c.panel)
                .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.))
        },
        (1260., 960.), Env::new(false, 1.),
    );
    for _ in 0..24 { rt.frame(1. / 60.); }
    let save_enabled = |rt: &Runtime<HarnessState>| rt.elements().iter().any(|e|
        !e.exiting && e.key.as_deref() == Some("project-profile-save") && e.focusable);
    assert!(!save_enabled(&rt));
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("project-identity-conflict")));
    click_key(&mut rt, "project-profile-keep-draft");
    assert_eq!(rt.state.surfaces.profile_icon.text, "local.png");
    assert_eq!(rt.state.surfaces.project_identity_conflicts(), (false, false));
    assert!(save_enabled(&rt));
    assert!(!rt.state.surfaces.mutation.is_pending(), "resolving a conflict never sends a write on its own");
}

#[test]
fn workspace_project_remove_review_stays_compact_and_escape_cancels_at_small_viewport() {
    let mut surfaces = populated_settings();
    surfaces.settings_tab = SettingsTab::Projects;
    surfaces.project_detail = Some("p1".into());
    let title = "AnUnusuallyLongProjectName".repeat(6);
    surfaces.project_inspection = Some(ProjectInspection {
        project_id: "p1".into(),
        title,
        workspace_root: format!("/fixture/{}", "long-directory/".repeat(100)),
        threads: 26,
        archived_threads: 6,
        active_work: 1,
    });
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            rune::col().w_full().h_full().fill(c.panel)
                .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, true, &Default::default(), 0.))
        },
        (375., 390.), Env::new(false, 1.),
    );
    for _ in 0..24 {
        rt.frame(1. / 60.);
    }
    let node = |rt: &Runtime<HarnessState>, key| rt.elements().into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("missing {key}"));
    let [x, y, width, height] = node(&rt, "project-delete-panel-p1").rect;
    assert!(x >= 0. && y >= 0. && x + width <= 375. && y + height <= 390.);
    assert!(node(&rt, "project-delete-name-preview").rect[3] <= 44.);
    assert!(node(&rt, "project-delete-path-preview").rect[3] <= 22.);
    let cancel = node(&rt, "project-delete-cancel-p1").rect;
    assert!(cancel[1] + cancel[3] <= y + height);
    assert!(!node(&rt, "project-delete-confirm-p1").focusable);
    rt.key(rune::KeyEvent { key: rune::Key::Escape, mods: Default::default() });
    rt.frame(1. / 60.);
    assert!(rt.state.surfaces.project_inspection.is_none());
    assert_eq!(rt.state.surfaces.active(), Some(DesktopSurface::Settings));
    assert_eq!(rt.state.surfaces.project_detail.as_deref(), Some("p1"));
    assert!(!rt.state.surfaces.mutation.is_pending());
}

#[test]
fn workspace_settings_collection_shows_actions_and_explains_empty_states() {
    let captures = std::env::var_os("TOT_WORKSPACE_SETTINGS_CAPTURES").map(std::path::PathBuf::from);
    for (width, height, dark) in [(1130, 855, true), (375, 820, false)] {
        for (tab, key, empty_label) in [
            (SettingsTab::Projects, "projects-browse", "No projects yet"),
            (SettingsTab::Personas, "persona-new", "No personas yet"),
            (SettingsTab::Routines, "routines-refresh", "No routines yet"),
            (SettingsTab::Hapstack, "settings-hapstack-toggle", "No matches"),
        ] {
            let mut surfaces = populated_settings();
            surfaces.client = DesktopClient::new(
                "https://127.0.0.1:1", "inst-1", "fixture-token", None,
                Some(&scopes_vec(FULL_CONTROL_SCOPES)),
            ).unwrap();
            surfaces.settings_tab = tab;
            let projects = surfaces.projects_data.as_mut().unwrap();
            projects.projects.extend([
                ProjectEntry { id: "p2".into(), title: "Field Notes".into(), workspace_root: "/home/fixture/projects/field-notes".into() },
                ProjectEntry { id: "tot-group:fixture".into(), title: "Storefront and API".into(), workspace_root: String::new() },
            ]);
            surfaces.routines_data.as_mut().unwrap().routines[0].schedule = Some(serde_json::json!({
                "type": "fixed_time", "timeOfDay": "08:30", "weekdays": [1, 2, 3, 4, 5]
            }));
            surfaces.hapstack = Some(serde_json::from_value(serde_json::json!({
                "version":"0.8.0", "source":"app-managed", "update":{"status":"up_to_date"},
                "usage":{"workerCount":4, "lastVersion":"0.6.0"},
                "contents":{"skills":[
                    {"name":"control","title":"Control QA","description":"Test native interface changes with a small, repeatable check."},
                    {"name":"patcher","title":"Patch review","description":"Keep changes focused and check the resulting diff."}
                ],"playbooks":[{"name":"ship","title":"Ship an approved release","description":"Verify exactly what is being shipped and record evidence."}]}
            })).unwrap());

            let mut rt = Runtime::new(
                HarnessState { surfaces },
                |s: &HarnessState, cx| {
                    let c = s.surfaces.colors(cx.system_dark());
                    rune::col().w_full().h_full().fill(c.panel)
                        .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 680., &Default::default(), 0.))
                },
                (width as f32, height as f32), Env::new(dark, 1.),
            );
            for bytes in crate::APP_FONTS { rt.add_font(*bytes); }
            rt.set_font_families("Inter", "OpenMono");
            for _ in 0..24 { rt.frame(1. / 60.); }
            let find = |rt: &Runtime<HarnessState>, key: &str| rt.elements().into_iter()
                .find(|e| !e.exiting && e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{width} {tab:?} missing {key}"));
            let action = find(&rt, key);
            assert!(action.focusable && action.rect == action.visible, "{width} {tab:?} clipped or disabled: {:?}", action.rect);
            if tab == SettingsTab::Hapstack {
                for label in ["Hapstack skills", "v0.8.0", "Last used v0.6.0"] {
                    assert!(rt.elements().iter().any(|e| !e.exiting && !e.text_cut
                        && e.text.as_deref().is_some_and(|text| text == label || text.ends_with(&format!("· {label}")))),
                        "{width}px {tab:?}: missing {label}");
                }
            }

            if let Some(dir) = &captures {
                let gpu = rune::Gpu::headless();
                let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
                let target = rune::render::Offscreen::new(&gpu.device, width, height);
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
                rune::render::write_png(&dir.join(format!("{width}-{tab:?}.png")), width, height, &target.read(&gpu.device)).unwrap();
            }
            if tab == SettingsTab::Projects {
                click_key(&mut rt, "projects-group");
                for _ in 0..24 { rt.frame(1. / 60.); }
                assert!(find(&rt, "group-cancel").focusable);
                assert!(!find(&rt, "create-group").focusable);
                click_key(&mut rt, "group-cancel");
            } else if tab == SettingsTab::Personas {
                click_key(&mut rt, "persona-new");
                for _ in 0..24 { rt.frame(1. / 60.); }
                assert!(find(&rt, "persona-name-input").focusable);
                click_key(&mut rt, "persona-form-reset");
            }

            rt.update(|s, _| {
                match tab {
                    SettingsTab::Projects => s.surfaces.projects_data.as_mut().unwrap().projects.clear(),
                    SettingsTab::Personas => s.surfaces.personas_data.as_mut().unwrap().personas.clear(),
                    SettingsTab::Routines => s.surfaces.routines_data.as_mut().unwrap().routines.clear(),
                    SettingsTab::Hapstack => s.surfaces.hapstack_search.text = "unmatched".into(),
                    _ => unreachable!(),
                }
            });
            for _ in 0..24 { rt.frame(1. / 60.); }
            assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some(empty_label)),
                "{width}px {tab:?}: missing empty state");
        }
    }
}

#[test]
fn routine_settings_actions_fit_and_keep_local_flows() {
    let output = std::env::var_os("TOT_ROUTINE_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    let click = |rt: &mut Runtime<HarnessState>, key| {
        click_key(rt, key);
        for _ in 0..20 {
            rt.frame(1. / 60.);
        }
    };
    let mut small_targets = Vec::new();
    for (width, height, dark, read_only) in [
        (1302, 890, true, false),
        (720, 760, false, false),
        (360, 700, true, false),
        (320, 700, false, true),
    ] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Routines;
        if !read_only {
            surfaces.client = DesktopClient::new(
                "https://127.0.0.1:1", "inst-1", "fixture-token", None,
                Some(&scopes_vec(FULL_CONTROL_SCOPES)),
            ).unwrap();
        }
        surfaces.routines_data = Some(serde_json::from_value(serde_json::json!({
            "owner": "tot",
            "routines": [
                { "id": "r1", "title": "Daily project brief", "status": "active", "actAs": "brief",
                  "prompt": "Review this week's project activity and summarize decisions, open questions, and the next steps for each project." },
                { "id": "r2", "title": "Weekly planning with a longer title", "status": "paused", "enabled": false,
                  "prompt": "Draft a short plan for the coming week." }
            ]
        })).unwrap());
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 680., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(dark, 1.),
        );
        rt.frame(1. / 60.);
        if let (Some(output), Some(gpu)) = (&output, &gpu) {
            let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, width, height);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            rune::render::write_png(
                &output.join(format!("{width}-routines.png")), width, height, &target.read(&gpu.device),
            ).unwrap();
        }
        let elements = rt.elements();
        let find = |key: &str| elements.iter().position(|el| el.key.as_deref() == Some(key)).unwrap();
        for (id, toggle, status) in [("r1", "Pause", "Active"), ("r2", "Resume", "Paused")] {
            let [left, top, card_width, card_height] = elements[find(&format!("routine-row-{id}"))].rect;
            let badge = elements.iter().find(|el| el.text.as_deref() == Some(status)).unwrap();
            assert!(!badge.text_cut, "{width}px {status} badge is truncated");
            let mut previous_right = left;
            for (action, label) in [("toggle", toggle), ("edit", "Edit"), ("delete", "Delete")] {
                let index = find(&format!("routine-{action}-{id}"));
                let button = &elements[index];
                let icon_only = action == "delete";
                if icon_only {
                    assert!(button.label.as_deref().is_some_and(|l| l.starts_with("Delete ")));
                } else {
                    assert_eq!(button.label.as_deref(), Some(label));
                }
                assert_eq!(button.focusable, !read_only);
                let [x, y, w, h] = button.rect;
                assert!(x >= previous_right && x + w <= left + card_width);
                assert!(y >= top + super::ui::ROW_Y && y + h <= top + card_height - super::ui::ROW_Y);
                if width >= 680 {
                    // Beside the details, or on a line of their own under them.
                    assert!(x >= badge.rect[0] + badge.rect[2] + 8. || y >= badge.rect[1] + badge.rect[3] + 8.,
                        "{width}px {label} runs into the details");
                } else {
                    assert!(y >= badge.rect[1] + badge.rect[3] + 8., "{width}px {label} did not move below the details");
                }
                assert_eq!(button.visible, button.rect, "{width}px {label} is clipped");
                assert!(icon_only || elements.iter().any(|el| el.parent == Some(index)
                    && el.text.as_deref() == Some(label) && !el.text_cut));
                if w < 30. || h < 30. {
                    small_targets.push(format!("{width}px {label} is {w}×{h}"));
                }
                previous_right = x + w;
            }
        }
        click(&mut rt, "routine-edit-r1");
        if !read_only {
            assert_eq!(rt.state.surfaces.routine_edit_title.text, "Daily project brief");
            assert_eq!(rt.presented_focus_key(), Some("routine-edit-title-r1"));
            rt.update(|_, tx| tx.scroll_into_view_in("settings-scroll", "routine-edit-cancel-r1"));
            for _ in 0..30 { rt.frame(1. / 60.); }
            click(&mut rt, "routine-edit-cancel-r1");
            assert_eq!(rt.presented_focus_key(), Some("routine-edit-r1"));
        }
        assert!(rt.state.surfaces.routine_editing_id.is_none(), "{width}px could not exit Edit");
        click(&mut rt, "routine-delete-r1");
        if !read_only {
            assert_eq!(rt.state.surfaces.routine_confirm_delete_id.as_deref(), Some("r1"));
            click(&mut rt, "routine-delete-confirm-r1-cancel");
        }
        assert!(rt.state.surfaces.routine_confirm_delete_id.is_none(), "{width}px could not exit Delete confirmation");
        assert!(!rt.state.surfaces.mutation.is_pending());
    }
    assert!(small_targets.is_empty(), "Routine hit targets are too small: {small_targets:?}");
}

#[test]
fn settings_visual_fixture() {
    use self_update::{ClientUpdateOffer, ClientUpdatePhase, DownloadStage, ErrorContext, StagedUpdate};

    let output = std::env::var_os("TOT_SETTINGS_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    for (width, height, dark) in [(1100, 900, true), (480, 800, false), (360, 700, true)] {
        let mut settings = populated_settings();
        if width != 480 {
            settings.client = DesktopClient::new(
                "https://127.0.0.1:1", "inst-1", "fixture-token", None,
                Some(&scopes_vec(FULL_CONTROL_SCOPES)),
            ).unwrap();
            settings.owner_name_edit = rune::TextEdit::new("Alex");
        }
        settings.lead_model_data = Some(LeadModelSnapshot {
            coordinator_backend: Some("tot-t3".into()),
            selection: Some(LeadModelSelection {
                provider_id: "codex-main".into(), provider_title: "Codex".into(),
                model_id: "default".into(), model_title: "Default model".into(),
                ..LeadModelSelection::default()
            }),
            providers: vec![LeadModelProvider {
                provider_instance_id: "codex-main".into(), driver_kind: "codex".into(),
                display_name: Some("Codex".into()), can_run_child_task: true,
                models: vec![LeadModelOption {
                    supports_audio_input: false,
                    id: "default".into(), label: Some("Default model".into()), options: vec![],
                }, LeadModelOption {
                    supports_audio_input: false,
                    id: "extended".into(), label: Some("Extended reasoning model".into()), options: vec![],
                }],
                ..LeadModelProvider::default()
            }],
            ..LeadModelSnapshot::default()
        });
        let mut rt = Runtime::new(
            HarnessState { surfaces: settings },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(dark, 1.),
        );
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        let mut inspect = |rt: &mut Runtime<HarnessState>, label: &str| {
            rt.frame(1. / 60.);
            assert!(rt.elements().iter().any(|el| el.key.as_deref() == Some("settings-scroll")));
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                for _ in 0..20 { rt.frame(1. / 60.); }
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
                rune::render::write_png(
                    &output.join(format!("{width}-{label}.png")),
                    width, height, &target.read(&gpu.device),
                ).unwrap();
            }
        };
        for tab in SettingsTab::ALL {
            rt.update(|s, tx| {
                tx.instant();
                tx.scroll_to_y("settings-scroll", 0.);
                s.surfaces.settings_tab = *tab;
            });
            inspect(&mut rt, tab.key());
            let overflow: Vec<_> = rt.elements().into_iter()
                .filter(|el| !el.exiting && matches!(el.role, "button" | "switch" | "radio" | "textbox" | "link"))
                .filter(|el| el.rect[0] < 0. || el.rect[0] + el.rect[2] > width as f32 + 1.)
                .map(|el| (el.key, el.rect))
                .collect();
            assert!(overflow.is_empty(), "{width} {:?} controls overflow: {overflow:?}", tab);
        }
        rt.update(|s, tx| {
            tx.instant();
            s.surfaces.settings_tab = SettingsTab::Apps;
            s.surfaces.apps_subtab = AppsSubTab::DirectConnections;
            tx.scroll_to_y("settings-scroll", 0.);
        });
        inspect(&mut rt, "direct-connections");
        rt.update(|s, tx| {
            tx.instant();
            s.surfaces.settings_tab = SettingsTab::Providers;
            s.surfaces.toggle_lead_model_picker();
        });
        inspect(&mut rt, "model-picker");
        let model_search = rt.state.surfaces.composer_model_open;
        assert_eq!(model_search, width != 480, "the picker remains locked on read-only connections");
        rt.update(|s, tx| {
            tx.instant();
            s.surfaces.settings_tab = SettingsTab::Personas;
            s.surfaces.persona_form_open = true;
            s.surfaces.settings_error = Some("Couldn’t save the persona. Edit the details and try again.".into());
        });
        inspect(&mut rt, "persona-form-error");
        rt.update(|s, tx| {
            tx.instant();
            s.surfaces.settings_error = None;
            s.surfaces.settings_tab = SettingsTab::Updates;
        });

        let offer = ClientUpdateOffer {
            version: "1.12.0".into(),
            snapshot: None,
            returning_to_stable: false,
            release_url: "https://example.test/release".into(),
            history: super::update_notes::UpdateHistory {
                sections: vec![super::update_notes::NoteSection {
                    title: "v1.12.0".into(),
                    date_label: None,
                    notes: Some(self_update::SanitizedNotes {
                        bold_prefixes: Vec::new(),
                        items: vec!["Settings keep their place during desktop updates.".into()],
                        more: 0, shortened: false,
                    }),
                    shortened: false,
                    full_notes_url: None,
                }],
                notice: None,
                continuation: None,
            },
        };
        let staged = StagedUpdate {
            snapshot_commit: None,
            stable_return: None,
            version: offer.version.clone(),
            stage_dir: "/fixture/stage".into(),
            staged_payload: "/fixture/stage/Tot.AppImage".into(),
            payload_is_dir: false,
            verified_summary: "Fixture verified".into(),
        };
        let mut download_host_top = None;
        let mut card_top = None;
        for (label, phase) in [
            ("idle", ClientUpdatePhase::Idle),
            ("checking", ClientUpdatePhase::Idle),
            ("available", ClientUpdatePhase::Available { offer: offer.clone(), checked_at_ms: 0 }),
            ("download-start", ClientUpdatePhase::Downloading {
                offer: offer.clone(), progress: 0, stage: DownloadStage::Authorizing,
            }),
            ("download", ClientUpdatePhase::Downloading {
                offer: offer.clone(), progress: 51, stage: DownloadStage::Downloading,
            }),
            ("verify", ClientUpdatePhase::Downloading {
                offer: offer.clone(), progress: 85, stage: DownloadStage::Verifying,
            }),
            ("unpack", ClientUpdatePhase::Downloading {
                offer: offer.clone(), progress: 94, stage: DownloadStage::Unpacking,
            }),
            ("prepare", ClientUpdatePhase::Downloading {
                offer: offer.clone(), progress: 99, stage: DownloadStage::Preparing,
            }),
            ("ready", ClientUpdatePhase::Ready { offer: offer.clone(), staged: staged.clone() }),
            ("installing", ClientUpdatePhase::Installing { version: offer.version.clone() }),
            ("error", ClientUpdatePhase::Error {
                context: ErrorContext::Install,
                message: "Tot could not reopen the new app. Your previous version is still installed.".into(),
                retained_offer: Some(offer.clone()),
                retained_staged: Some(staged),
            }),
            ("current", ClientUpdatePhase::Current { checked_at_ms: 0 }),
        ] {
            let progress = match &phase {
                ClientUpdatePhase::Downloading { progress, .. } => Some(*progress),
                _ => None,
            };
            rt.update(|s, tx| {
                if label == "installing" { tx.instant(); }
                s.surfaces.client_update_phase = phase;
                s.surfaces.installing_offer = (label == "installing").then(|| offer.clone());
                s.surfaces.fleet.checking_desktop = label == "checking";
            });
            if output.is_none() {
                for _ in 0..20 { rt.frame(1. / 60.); }
            }
            inspect(&mut rt, label);
            let elements = rt.elements();
            let find = |key| elements.iter().find(|el| !el.exiting && el.key.as_deref() == Some(key));
            if label == "ready" {
                assert!(!elements.iter().any(|el| el.text.as_deref().is_some_and(|text| text.contains("Fixture verified"))));
            }
            let app = find("client-updates-card").expect("app card").rect;
            let host = find("updates-host-card").expect("host card").rect;
            assert!((app[1] - *card_top.get_or_insert(app[1])).abs() <= 1.,
                "the app controls should stay anchored for {label} at {width}");
            assert!(host[1] >= app[1] + app[3], "the host never overlaps the app card");
            if progress.is_some() {
                assert!((host[1] - *download_host_top.get_or_insert(host[1])).abs() <= 1.,
                    "download stages must not move the host row at {width}");
            }
            assert!(find("client-updates-install-confirm-box").is_none());
            if let Some(progress) = progress {
                let track = find("client-updates-progress-track").expect("download has a track");
                let fill = find("update-progress-fill").expect("download has a fill");
                assert_eq!(track.role, "progressbar");
                if output.is_some() {
                    assert!((fill.rect[2] - track.rect[2] * f32::from(progress) / 100.).abs() <= 1.,
                        "visible fill must reach the reported {progress}% at {width}");
                }
            } else {
                assert!(find("client-updates-progress-track").is_none(), "{label} must not expose stale progress");
            }
        }
        if width == 360 {
            let mut latest = offer;
            latest.version = "1.11.0".into();
            let asset = serde_json::json!({"name": "fixture", "size": 1, "sha256": "a".repeat(64)});
            latest.snapshot = Some(serde_json::from_value(serde_json::json!({
                "schemaVersion": 1, "channel": "latest", "sourceRepository": "hapwi/tot",
                "sourceBranch": "main", "sourceCommit": "0123456789abcdef0123456789abcdef01234567",
                "version": latest.version, "sequence": 1, "target": "linux-x64",
                "issuedAt": 1, "expiresAt": 2,
                "assets": { "manifest": asset, "archive": asset }
            })).unwrap());
            rt.update(|s, tx| {
                tx.instant();
                s.surfaces.desktop_update_channel = super::snapshot_updates::UpdateChannel::Latest;
                s.surfaces.client_update_phase = ClientUpdatePhase::Available {
                    offer: latest.clone(), checked_at_ms: 0,
                };
                s.surfaces.updates_data = None;
            });
            inspect(&mut rt, "latest-available");
            assert!(rt.elements().iter().any(|el| el.text.as_deref().is_some_and(|t| t.contains("1.11.0-latest.19700101.000001"))));

            let mut sidebar = Runtime::new(
                rt.state,
                |s: &HarnessState, cx| {
                    let c = s.surfaces.colors(cx.system_dark());
                    fleet::sidebar_update_card(&s.surfaces, |st: &mut HarnessState| &mut st.surfaces, &c, cx.window_size())
                },
                (360., 700.),
                Env::new(true, 1.),
            );
            sidebar.frame(0.);
            assert!(sidebar.elements().iter().any(|el| el.key.as_deref() == Some("sidebar-update-confirm")),
                "an exact same-version Latest build can join a fleet update");
            assert!(sidebar.elements().iter().any(|el| el.text.as_deref().is_some_and(|text| text.starts_with("1.11.0-latest.19700101.000001"))));
            sidebar.update(|s, tx| {
                tx.instant();
                s.surfaces.client_update_phase = ClientUpdatePhase::Downloading {
                    offer: latest, progress: 35, stage: DownloadStage::Downloading,
                };
            });
            sidebar.frame(1. / 60.);
            assert!(sidebar.elements().iter().any(|el| el.role == "progressbar"));
            assert!(!sidebar.elements().iter().any(|el| el.text.as_deref() == Some("No updates available")));
        }
    }
}

#[test]
fn held_update_check_keeps_settings_responsive() {
    use std::sync::atomic::AtomicBool;
    use std::time::Instant;

    let held = Arc::new(AtomicBool::new(true));
    let failing = Arc::new(AtomicBool::new(false));
    let pending = Arc::new(AtomicUsize::new(0));
    let desktop_checks = Arc::new(AtomicUsize::new(0));
    let (origin, fixture) = spawn_disposable_http_with_concurrency(true, {
        let (held, pending, desktop_checks) = (held.clone(), pending.clone(), desktop_checks.clone());
        let failing = failing.clone();
        let recovery = AtomicBool::new(false);
        move |method, path, body| match (method, path) {
            ("GET", "/api/desktop-updates?current=1.11.0&refresh=1" | "/api/desktop-updates?current=1.12.0") => {
                if path.ends_with("refresh=1") {
                    desktop_checks.fetch_add(1, Ordering::SeqCst);
                }
                pending.fetch_add(1, Ordering::SeqCst);
                let deadline = Instant::now() + Duration::from_secs(8);
                while held.load(Ordering::SeqCst) && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(5));
                }
                if path.ends_with("refresh=1") && failing.load(Ordering::SeqCst) {
                    (500, r#"{"error":"Fixture release lookup failed"}"#.into())
                } else {
                    (200, r#"{"available":false}"#.into())
                }
            }
            ("GET", "/api/host-app-update") => (200, r#"{"instanceId":"inst-1","backendVersion":"1.12.0"}"#.into()),
            ("GET", "/api/host-app-update-policy") => (200, serde_json::json!({
                "instanceId": "inst-1", "available": true, "enabled": recovery.load(Ordering::SeqCst),
            }).to_string()),
            ("POST", "/api/host-app-update-policy") => {
                assert_eq!(serde_json::from_str::<Value>(body).unwrap()["enabled"], true);
                recovery.store(true, Ordering::SeqCst);
                (200, r#"{"instanceId":"inst-1","available":true,"enabled":true}"#.into())
            }
            ("GET", "/api/linked-host-updates") => (200, "[]".into()),
            ("GET", "/__shutdown") => (200, "{}".into()),
            _ => (404, "{}".into()),
        }
    });
    let mut surfaces = populated_settings();
    surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(HostUpdateView {
            instance_id: "inst-1".into(),
            backend_version: "1.12.0".into(),
            ..Default::default()
        }),
        release_check: None,
    });
    surfaces.update_policy = None;
    surfaces.settings_tab = SettingsTab::Updates;
    let work_dir = surfaces.client_update_env.work_dir.clone();
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 900.),
        Env::new(true, 1.),
    );
    let pump = |rt: &mut Runtime<HarnessState>, pred: &dyn Fn(&DesktopSurfacesState) -> bool, message: &str| {
        let until = Instant::now() + Duration::from_secs(3);
        loop {
            rt.update(|s, _| { s.surfaces.poll(-1.); });
            rt.frame(1. / 60.);
            if pred(&rt.state.surfaces) { break; }
            assert!(Instant::now() < until, "{message}");
            thread::sleep(Duration::from_millis(5));
        }
    };
    rt.frame(0.);
    click_key(&mut rt, "client-updates-check");
    pump(&mut rt, &|_| pending.load(Ordering::SeqCst) == 2, "both release lookups should be held");
    assert!(matches!(rt.state.surfaces.client_update_phase, self_update::ClientUpdatePhase::Idle));
    assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("No host release result yet.")));
    click_key(&mut rt, "client-updates-check");
    click_key(&mut rt, "settings-tab-appearance");
    assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::Appearance);
    click_key(&mut rt, "settings-tab-updates");
    pump(&mut rt, &|s| s.update_policy.is_some(),
        "recovery policy did not load while both release lookups were held");
    click_key(&mut rt, "updates-recovery-toggle");
    let recovery_enabled = |s: &DesktopSurfacesState| s.update_policy.as_ref().is_some_and(|p| p.enabled);
    pump(&mut rt, &recovery_enabled, "recovery toggle did not save while both release lookups were held");
    assert!(rt.state.surfaces.update_check_pending());
    assert_eq!(desktop_checks.load(Ordering::SeqCst), 1, "duplicate clicks and navigation must not start another desktop check");
    held.store(false, Ordering::SeqCst);
    pump(&mut rt, &|s| !s.update_check_pending(), "the held check did not settle");
    assert!(matches!(rt.state.surfaces.client_update_phase, self_update::ClientUpdatePhase::Current { .. }));
    assert!(recovery_enabled(&rt.state.surfaces), "the release response must not undo a saved recovery toggle");

    use snapshot_updates::UpdateChannel;
    let (finish_latest, latest_result) = std::sync::mpsc::channel();
    rt.update(|s, _| {
        let s = &mut s.surfaces;
        s.desktop_update_channel = UpdateChannel::Latest;
        s.desktop_check = Some(DesktopCheck { channel: UpdateChannel::Latest, refresh: true });
        s.fleet.checking_desktop = true;
        s.client_update_check.request(move || {
            latest_result.recv_timeout(Duration::from_secs(8)).unwrap();
            Err("Stale Latest error".into())
        }, None);
    });
    rt.frame(1. / 60.);
    held.store(true, Ordering::SeqCst);
    failing.store(true, Ordering::SeqCst);
    click_key(&mut rt, "updates-channel-stable");
    assert_eq!(rt.state.surfaces.desktop_update_channel, UpdateChannel::Stable);
    assert_eq!(snapshot_updates::UpdateChannel::load(&work_dir), UpdateChannel::Stable);
    assert_eq!(desktop_checks.load(Ordering::SeqCst), 1, "channel change must not start a competing check");
    finish_latest.send(()).unwrap();
    pump(&mut rt, &|_| desktop_checks.load(Ordering::SeqCst) == 2, "the selected channel was not checked after the old one finished");
    assert!(matches!(rt.state.surfaces.client_update_phase, self_update::ClientUpdatePhase::Idle), "the old channel error must not appear");
    held.store(false, Ordering::SeqCst);
    pump(&mut rt, &|s| !s.update_check_pending(), "the selected channel check did not settle");
    assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Fixture release lookup failed")));
    assert!(!rt.state.surfaces.pending_quit);

    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    fixture.join().unwrap();
    if work_dir.exists() { std::fs::remove_dir_all(work_dir).unwrap(); }
}

#[test]
fn updates_reopen_after_install_and_report_the_latest_check() {
    use self_update::{ClientUpdatePhase, DownloadStage, StagedUpdate};

    let fail_check = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let fail = fail_check.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, _| match (method, path) {
        ("GET", "/api/desktop-updates?current=1.11.0&refresh=1") => (200, r#"{
            "available":true,"version":"1.12.0",
            "releaseUrl":"https://github.com/hapwi/tot/releases/tag/v1.12.0",
            "releases":[{"version":"1.12.0"}]
        }"#.into()),
        ("GET", "/api/desktop-updates?current=1.12.0&refresh=1") if fail.load(Ordering::SeqCst) =>
            (500, r#"{"error":"Fixture release feed is unavailable"}"#.into()),
        ("GET", "/api/desktop-updates?current=1.12.0&refresh=1") => (200, r#"{"available":false}"#.into()),
        ("GET", "/__shutdown") => (200, "{}".into()),
        _ => (404, "{}".into()),
    });
    let output = std::env::var_os("TOT_UPDATE_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    let mut checked_titles = Vec::new();
    let mut empty_gaps = Vec::new();
    for (width, height) in [(1100, 900), (440, 780)] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Updates;
        surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
        surfaces.fleet.coordinates_local_host_override = Some(false);
        let mut env = surfaces.client_update_env.clone();
        if let Some(host) = surfaces.updates_data.as_mut().and_then(|data| data.host_update.as_mut()) {
            host.backend_version = "1.12.0".into();
            host.available = false;
        }
        if let Some(data) = surfaces.updates_data.as_mut() {
            data.release_check = Some(Ok(DesktopReleaseCheck::default()));
        }
        let updates_data = surfaces.updates_data.clone();
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(true, 1.),
        );
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        let mut inspect = |rt: &mut Runtime<HarnessState>, name: &str| {
            for _ in 0..20 { rt.frame(1. / 60.); }
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
                rune::render::write_png(&output.join(format!("{width}-{name}.png")),
                    width, height, &target.read(&gpu.device)).unwrap();
            }
        };
        let title = |rt: &Runtime<HarnessState>| rt.elements().iter()
            .find(|el| !el.exiting && el.role == "status"
                && matches!(el.label.as_deref(), Some("Up to date" | "Desktop update complete")))
            .and_then(|el| el.label.clone()).unwrap_or_default();
        let has_text = |rt: &Runtime<HarnessState>, expected: &str| rt.elements().iter()
            .any(|el| !el.exiting && el.text.as_deref() == Some(expected));
        let check = |rt: &mut Runtime<HarnessState>| {
            rt.state.surfaces.request_client_update_check();
            let end = std::time::Instant::now() + Duration::from_secs(5);
            while rt.state.surfaces.update_check_pending() {
                assert!(std::time::Instant::now() < end, "fixture check did not return");
                rt.state.surfaces.poll(-1.);
                thread::sleep(Duration::from_millis(5));
            }
            rt.invalidate();
        };

        check(&mut rt);
        let ClientUpdatePhase::Available { offer, .. } = &rt.state.surfaces.client_update_phase else {
            panic!("fixture did not offer 1.12.0");
        };
        let offer = offer.clone();
        inspect(&mut rt, "available");
        assert!(has_text(&rt, "Update available"));
        assert!(!rt.elements().iter().any(|el| el.key.as_deref() == Some("client-updates-notes-scroll")),
            "an offer without notes must not render an empty inset");
        rt.update(|s, _| s.surfaces.client_update_phase = ClientUpdatePhase::Downloading {
            offer: offer.clone(), progress: 85, stage: DownloadStage::Verifying,
        });
        inspect(&mut rt, "verifying");
        assert!(has_text(&rt, "Verifying update"));
        std::fs::create_dir_all(env.work_dir.join("stage")).unwrap();
        std::fs::write(env.work_dir.join("stage/Tot.AppImage"), b"fixture").unwrap();
        rt.update(|s, _| {
            s.surfaces.client_update_phase = ClientUpdatePhase::Ready {
                offer,
                staged: StagedUpdate {
                    version: "1.12.0".into(), stage_dir: env.work_dir.join("stage"),
                    staged_payload: env.work_dir.join("stage/Tot.AppImage"), payload_is_dir: false,
                    verified_summary: "Fixture verified".into(), snapshot_commit: None, stable_return: None,
                },
            };
            s.surfaces.fleet.desktop_install_override = Some(Arc::new(|_| Ok(())));
        });
        inspect(&mut rt, "ready");
        click_key(&mut rt, "client-updates-install");
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("client-updates-install-confirm-box") && !e.exiting));
        inspect(&mut rt, "installing");
        assert!(has_text(&rt, "Installing and reopening Tot"));
        assert!(rt.state.surfaces.take_pending_quit());

        std::fs::create_dir_all(&env.work_dir).unwrap();
        let receipt = env.work_dir.join("last-update.txt");
        std::fs::write(&receipt, "ok 1.12.0").unwrap();
        env.app_version = "1.12.0".into();
        let reopen = |rt: &mut Runtime<HarnessState>| {
            rt.update(|s, tx| {
                tx.instant();
                let mut reopened = DesktopSurfacesState::with_stores(
                    s.surfaces.client.clone(), AppearanceStore::new(None), env.clone(),
                );
                reopened.active = Some(DesktopSurface::Settings);
                reopened.settings_tab = SettingsTab::Updates;
                reopened.updates_data = updates_data.clone();
                reopened.fleet.coordinates_local_host_override = Some(false);
                s.surfaces = reopened;
            });
        };
        reopen(&mut rt);
        inspect(&mut rt, "reopened");
        assert!(!receipt.exists());
        assert!(has_text(&rt, "Desktop update complete"));
        assert!(has_text(&rt, "Updated to Tot desktop v1.12.0."));
        check(&mut rt);
        inspect(&mut rt, "current");
        assert!(matches!(rt.state.surfaces.client_update_phase, ClientUpdatePhase::Current { .. }));
        if snapshot_updates::installed_build().channel == "release" {
            assert!(has_text(&rt, "v1.12.0 · Stable"));
        }
        checked_titles.push(title(&rt));
        assert!(!has_text(&rt, "Updated to Tot desktop v1.12.0."));
        let elements = rt.elements();
        let rect = |key| elements.iter().find(|el| !el.exiting && el.key.as_deref() == Some(key)).unwrap().rect;
        let status = rect("client-updates-status");
        let card = rect("client-updates-card");
        let track = rect("desktop-update-channel-row");
        empty_gaps.push(track[1] - (status[1] + status[3]) - 12.);
        assert!(track[1] + track[3] <= card[1] + card[3] + 1.);

        fail_check.store(true, Ordering::SeqCst);
        check(&mut rt);
        inspect(&mut rt, "check-failed");
        assert!(has_text(&rt, fleet::CHECK_FAILED));
        fail_check.store(false, Ordering::SeqCst);
        check(&mut rt);
        inspect(&mut rt, "check-recovered");
        assert!(!has_text(&rt, fleet::CHECK_FAILED));

        reopen(&mut rt);
        inspect(&mut rt, "no-receipt");
        assert!(!has_text(&rt, "Updated to Tot desktop v1.12.0."));
        std::fs::write(&receipt, "failed The previous version was restored.").unwrap();
        reopen(&mut rt);
        inspect(&mut rt, "install-failed");
        assert!(has_text(&rt, "Install failed"));
        assert!(has_text(&rt, "The previous version was restored."));
        std::fs::remove_dir_all(&env.work_dir).unwrap();
    }
    let _ = reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
    assert_eq!(checked_titles, ["Up to date"; 2], "settled desktop status at wide and narrow widths");
    assert!(empty_gaps.iter().all(|gap| *gap <= 12.), "extra height below settled status: {empty_gaps:?}");
}

#[test]
fn stable_return_settings_shows_confirmation_and_recovery_at_desktop_and_narrow_widths() {
    use self_update::{ClientUpdateOffer, ClientUpdatePhase, ErrorContext, StagedUpdate};

    let output = std::env::var_os("TOT_STABLE_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    for (width, height, dark) in [(1120, 900, true), (480, 800, false)] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Updates;
        surfaces.fleet.coordinates_local_host_override = Some(true);
        surfaces.client_update_env.manual_reason = None;
        surfaces.client_update_env.app_version = "1.11.5".into();
        let offer = ClientUpdateOffer {
            version: "1.11.4".into(), release_url: "https://example.test/release".into(),
            history: Default::default(),
            snapshot: None, returning_to_stable: true,
        };
        let staged = StagedUpdate {
            version: offer.version.clone(), snapshot_commit: None,
            stable_return: Some(self_update::StableReturn {
                scope: self_update::StableSwitchScope::HostingDesktop, source_commit: "a".repeat(40),
            }),
            stage_dir: "/fixture/stage".into(), staged_payload: "/fixture/stage/Tot.AppImage".into(),
            payload_is_dir: false, verified_summary: "Fixture verified".into(),
        };
        surfaces.client_update_phase = ClientUpdatePhase::Ready { offer: offer.clone(), staged };
        surfaces.confirm_client_update_install();
        assert!(matches!(surfaces.client_update_phase, ClientUpdatePhase::Ready { .. }));
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(dark, 1.),
        );
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        rt.frame(0.);
        click_key(&mut rt, "client-updates-install");
        assert!(rt.state.surfaces.client_update_confirm_install);
        assert!(matches!(rt.state.surfaces.client_update_phase, ClientUpdatePhase::Ready { .. }));
        for (label, expected, key) in [
            ("confirm-stable", "Install Stable 1.11.4 and restart Tot and its host", "client-updates-install-confirm-box"),
            ("blocked-stable", "Keep using Latest", "client-stable-recovery"),
        ] {
            if label == "blocked-stable" {
                rt.update(|s, _| {
                    s.surfaces.client_update_confirm_install = false;
                    s.surfaces.client_update_phase = ClientUpdatePhase::Error {
                        context: ErrorContext::Download, message: self_update::STABLE_RECOVERY.into(),
                        retained_offer: Some(offer.clone()), retained_staged: None,
                    };
                });
            }
            for _ in 0..20 { rt.frame(1. / 60.); }
            let elements = rt.elements();
            assert!(elements.iter().any(|el| el.text.as_deref().is_some_and(|text| text.contains(expected))), "{label}");
            let action = elements.iter().find(|el| !el.exiting && el.key.as_deref() == Some(key)).expect("visible update action");
            assert!(action.rect[0] >= 0. && action.rect[0] + action.rect[2] <= width as f32 + 1.);
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, &mut rt);
                rune::render::write_png(&output.join(format!("{width}-{label}.png")), width, height, &target.read(&gpu.device)).unwrap();
            }
        }
    }
}

#[test]
fn update_notes_settings_scrolls_both_channels_with_headings_and_bullets() {
    use super::{models::DesktopReleaseCheck, self_update::{ClientUpdateOffer, ClientUpdatePhase}, update_notes};
    let output = std::env::var_os("TOT_NOTES_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    for (width, height, dark) in [(1120, 900, true), (440, 780, false)] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Updates;
        surfaces.client_update_env.manual_reason = None;
        let check: DesktopReleaseCheck = serde_json::from_value(serde_json::json!({
            "available": true, "version": "1.11.4", "releases": [
                {"version": "1.11.4", "notes": "- Worker messages now say when a question needs your answer.\n- Tot shows when unread threads are loading.\n- Linux AppImage checks supported media without starting Tot.\n- Settings keep their place during desktop updates.
- Downloaded packages stay available until the user reviews them.
- Update state explains when the host is still on the previous channel."},
                {"version": "1.11.3", "notes": "- Reopen long conversations without jumping to the bottom.\n- Keep the sidebar steady when a download starts.\n- Show the exact source when an update is ready."},
                {"version": "1.11.2", "notes": "- Earlier release notes remain visible after updating."}
            ]
        })).unwrap();
        let mut offer = ClientUpdateOffer {
            version: "1.11.4".into(), release_url: "https://example.test/release".into(),
            history: update_notes::stable_history(&check, "1.11.1", false),
            snapshot: None, returning_to_stable: false,
        };
        surfaces.client_update_phase = ClientUpdatePhase::Available { offer: offer.clone(), checked_at_ms: 0 };
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(dark, 1.),
        );
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        rt.frame(0.);
        for channel in ["stable", "latest"] {
            if channel == "latest" {
                let snapshot = serde_json::from_value(serde_json::json!({
                    "schemaVersion": 1, "channel": "snapshot", "sourceRepository": "hapwi/tot",
                    "sourceBranch": "main", "sourceCommit": "c".repeat(40), "version": "1.12.0",
                    "sequence": 72, "target": "linux-x64", "issuedAt": 1796409000_u64, "expiresAt": 1796409060_u64,
                    "assets": {
                        "manifest":{"name":"fixture","size":1,"sha256":"a".repeat(64)},
                        "archive":{"name":"fixture","size":1,"sha256":"b".repeat(64)}
                    }
                })).unwrap();
                offer.version = "1.12.0".into();
                offer.snapshot = Some(snapshot);
                let mut history = offer.history.clone();
                for (index, section) in history.sections.iter_mut().enumerate() {
                    section.title = update_notes::latest_label(Some("1.12.0"), Some(72 - index as u64), &"c".repeat(40));
                }
                history.notice = Some("Some earlier Latest notes could not be verified. The history shown is incomplete.".into());
                rt.update(|s, _| {
                    s.surfaces.latest_notes = offer.snapshot.clone().map(|snap| (snap, history));
                    s.surfaces.client_update_phase = ClientUpdatePhase::Ready {
                        offer: offer.clone(),
                        staged: self_update::StagedUpdate {
                            version: offer.version.clone(), snapshot_commit: Some("c".repeat(40)), stable_return: None,
                            stage_dir: "/fixture/staged".into(), staged_payload: "/fixture/staged/Tot.AppImage".into(),
                            payload_is_dir: false, verified_summary: "Fixture verified".into(),
                        },
                    };
                });
            }
            rt.update(|_, tx| tx.scroll_to_y("client-updates-notes-scroll", 0.));
            for _ in 0..20 { rt.frame(1. / 60.); }
            let elements = rt.elements();
            let notes = elements.iter().find(|el| el.key.as_deref() == Some("client-updates-notes-scroll")).unwrap();
            assert_eq!(notes.role, "region");
            assert!(notes.rect[2] <= width as f32 && notes.rect[3] <= 280.5);
            assert!(elements.iter().any(|el| el.role == "heading" && el.text.as_deref() == Some("What’s new")));
            assert!(!elements.iter().any(|el| el.role == "button" && el.label.as_deref() == Some("What’s new")
                && el.key.as_deref() == Some("client-updates-notes")));
            assert!(elements.iter().any(|el| el.role == "listitem" && el.label.as_deref().is_some_and(|label| label.starts_with("Worker messages"))));
            let latest_heading = update_notes::latest_label(Some("1.12.0"), Some(71), &"c".repeat(40));
            let heading = if channel == "stable" { "v1.11.3" } else { &latest_heading };
            let find_top = |rt: &Runtime<HarnessState>| {
                let elements = rt.elements();
                let viewport = elements.iter().find(|el| el.key.as_deref() == Some("client-updates-notes-scroll")).unwrap();
                let heading = elements.iter().find(|el| el.role == "heading" && el.text.as_deref() == Some(heading)).unwrap();
                heading.rect[1] - viewport.rect[1]
            };
            if channel == "latest" {
                assert!(elements.iter().all(|el| [el.text.as_deref(), el.label.as_deref()]
                    .into_iter().flatten().all(|text| !text.contains("cccccccccccc"))));
            }
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, &mut rt);
                rune::render::write_png(&output.join(format!("{width}-{channel}-notes.png")), width, height, &target.read(&gpu.device)).unwrap();
            }
            rt.update(|_, tx| tx.focus("client-updates-notes-scroll", true));
            for _ in 0..20 { rt.frame(1. / 60.); }
            let before = find_top(&rt);
            rt.key(rune::KeyEvent { key: rune::Key::PageDown, mods: Default::default() });
            rt.frame(1. / 60.);
            assert!(find_top(&rt) < before, "Page Down must scroll the {channel} notes at {width}");
            rt.key(rune::KeyEvent { key: rune::Key::Home, mods: Default::default() });
            for _ in 0..20 { rt.frame(1. / 60.); }
            let after_home = find_top(&rt);
            assert!((after_home - before).abs() < 0.5,
                "Home must return to the start of the {channel} notes at {width}: {before} → {after_home}");
        }
    }
}

#[test]
fn a_background_check_downloads_a_regular_release_but_leaves_a_return_to_stable_for_review() {
    use self_update::{ClientUpdateOffer, ClientUpdatePhase};
    let offer = |returning: bool| {
        let mut offer = ClientUpdateOffer {
            version: "1.12.0".into(), snapshot: None, returning_to_stable: false,
            release_url: "https://example.test/release".into(),
            history: Default::default(),
        };
        offer.returning_to_stable = returning;
        offer
    };
    let mut surfaces = populated_settings();
    surfaces.fleet.coordinates_local_host_override = Some(false);
    surfaces.desktop_update_channel = snapshot_updates::UpdateChannel::Stable;
    surfaces.client_update_env.manual_reason = None;
    surfaces.client_update_phase = ClientUpdatePhase::Idle;
    surfaces.apply_background_desktop_check(Ok(Some(offer(false))));
    assert!(matches!(surfaces.client_update_phase, ClientUpdatePhase::Downloading { .. }),
        "a regular release starts downloading so only Restart is left");
    assert!(surfaces.sidebar_update_capsule().is_none(), "the background download stays quiet");

    let mut surfaces = populated_settings();
    surfaces.desktop_update_channel = snapshot_updates::UpdateChannel::Stable;
    surfaces.client_update_env.manual_reason = None;
    surfaces.client_update_phase = ClientUpdatePhase::Idle;
    surfaces.fleet.coordinates_local_host_override = Some(true);
    surfaces.apply_background_desktop_check(Ok(Some(offer(false))));
    assert!(matches!(surfaces.client_update_phase, ClientUpdatePhase::Downloading { .. }));
    assert!(surfaces.client_update_background && surfaces.fleet.run.is_none());
    let mut surfaces = populated_settings();
    surfaces.fleet.coordinates_local_host_override = Some(true);
    surfaces.desktop_update_channel = snapshot_updates::UpdateChannel::Stable;
    surfaces.client_update_env.manual_reason = None;
    surfaces.client_update_phase = ClientUpdatePhase::Idle;
    surfaces.apply_background_desktop_check(Ok(Some(offer(true))));
    assert!(matches!(surfaces.client_update_phase, ClientUpdatePhase::Available { .. }));
}

#[test]
fn a_device_that_fell_behind_replaces_its_stale_offer_with_the_newest_release() {
    use self_update::{ClientUpdateOffer, ClientUpdatePhase};
    let offer = |version: &str| ClientUpdateOffer {
        version: version.into(), snapshot: None, returning_to_stable: false,
        release_url: "https://example.test/release".into(),
        history: Default::default(),
    };
    let mut surfaces = populated_settings();
    surfaces.fleet.coordinates_local_host_override = Some(false);
    surfaces.desktop_update_channel = snapshot_updates::UpdateChannel::Stable;
    surfaces.client_update_env.manual_reason = None;
    surfaces.client_update_phase = ClientUpdatePhase::Available { offer: offer("1.12.0"), checked_at_ms: 0 };
    surfaces.apply_background_desktop_check(Ok(Some(offer("1.13.0"))));
    assert!(matches!(&surfaces.client_update_phase, ClientUpdatePhase::Downloading { offer, .. } if offer.version == "1.13.0"),
        "the newest release replaces the stale offer");
}

#[test]
fn desktop_font_controls_apply_and_reset_without_host_write_access() {
    for narrow in [false, true] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Appearance;
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.)
            },
            (if narrow { 375. } else { 1100. }, 820.),
            Env::new(false, 1.),
        );
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families("Inter", "OpenMono");
        rt.frame(0.);
        let elements = rt.elements();
        let rect = |key| elements.iter().find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
        let [_, row_top, _, row_height] = rect("appearance-thread-font-row");
        let [_, preview_top, _, _] = rect("appearance-font-live-preview");
        assert!(preview_top >= row_top + row_height, "the preview follows the font controls it shows");

        let preview = |rt: &Runtime<HarnessState>, ui, thread| {
            let elements = rt.elements();
            for (key, family) in [
                ("appearance-font-preview", ui),
                ("appearance-thread-font-preview", thread),
            ] {
                let sample = elements.iter().find(|el| el.key.as_deref() == Some(key)).unwrap();
                assert_eq!(sample.text_style.as_ref().and_then(|style| style.family.as_deref()), Some(family), "{key}");
                assert!(!sample.text_cut, "{key} is cut off");
            }
        };
        let click_key = |rt: &mut Runtime<HarnessState>, key: &str| {
            rt.update(|_, tx| tx.scroll_center_in_instant("settings-scroll", key));
            rt.frame(1. / 60.);
            click_key(rt, key);
        };
        let fonts = |rt: &Runtime<HarnessState>| {
            let appearance = rt.state.surfaces.appearance();
            (appearance.uses_inter(), appearance.thread_uses_inter())
        };
        assert_eq!(fonts(&rt), (true, false));
        preview(&rt, "Inter", "OpenMono");
        click_key(&mut rt, "appearance-font-OpenMono");
        assert_eq!(fonts(&rt), (false, false));
        preview(&rt, "OpenMono", "OpenMono");
        click_key(&mut rt, "appearance-thread-font-Inter");
        assert_eq!(fonts(&rt), (false, true));
        preview(&rt, "OpenMono", "Inter");
        click_key(&mut rt, "appearance-font-reset");
        assert_eq!(fonts(&rt), (true, false));
        preview(&rt, "Inter", "OpenMono");
        assert!(!rt.state.surfaces.appearance().has_device_override());
        assert!(rt.state.surfaces.settings_error.is_none());
    }
}

fn personal_dialog_rt(surfaces: DesktopSurfacesState, width: f32) -> Runtime<HarnessState> {
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 700., &Default::default(), 0.)
        },
        (width, 1060.),
        Env::new(false, 1.),
    );
    rt.frame(0.);
    rt
}

fn personal_dialog_click(rt: &mut Runtime<HarnessState>, key: &str) {
    rt.update(|_, tx| tx.scroll_center_in_instant("settings-scroll", key));
    for _ in 0..8 { rt.frame(1. / 60.); }
    click_key(rt, key);
}

#[test]
fn personal_dialog_name_and_instruction_drafts_cancel_at_wide_and_compact_sizes() {
    for width in [375., 1100.] {
        let mut s = populated_settings();
        s.client = DesktopClient::new("http://127.0.0.1:1", "", "", None, Some(&scopes_vec(FULL_CONTROL_SCOPES))).unwrap();
        s.owner_name_saved = Some("Alex".into());
        s.owner_name_edit = TextEdit::new(&"a".repeat(81));
        s.nickname_edit = TextEdit::new("Other name");
        s.instructions_edit = TextEdit::new(&"x".repeat(6001));
        let mut rt = personal_dialog_rt(s, width);
        let enabled = |rt: &Runtime<HarnessState>, key| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some(key)).unwrap().focusable;
        assert!(!enabled(&rt, "settings-save-owner-name"));
        assert!(enabled(&rt, "settings-save-nickname"));
        assert!(!enabled(&rt, "settings-save-instructions"));
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Enter 1–80 characters on one line.")));
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Remove 1 character to save.")));
        personal_dialog_click(&mut rt, "settings-cancel-owner-name");
        personal_dialog_click(&mut rt, "settings-cancel-nickname");
        personal_dialog_click(&mut rt, "settings-cancel-instructions");
        assert_eq!(rt.state.surfaces.owner_name_edit.text, "Alex");
        assert_eq!(rt.state.surfaces.nickname_edit.text, rt.state.surfaces.host_prefs.nickname);
        assert_eq!(rt.state.surfaces.instructions_edit.text, rt.state.surfaces.host_prefs.custom_instructions);
        assert!(!rt.state.surfaces.owner_save.is_pending());
        assert!(rt.state.surfaces.prefs_queue.is_empty());
    }
}

fn personal_dialog_settle(rt: &mut Runtime<HarnessState>, done: impl Fn(&DesktopSurfacesState) -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(4);
        while !done(&rt.state.surfaces) {
            assert!(std::time::Instant::now() < deadline, "memory fixture did not settle");
            thread::sleep(Duration::from_millis(5));
            rt.update(|s, _| { s.surfaces.poll(0.); });
            rt.frame(1. / 60.);
        }
}

#[test]
fn memory_counts_follow_loaded_filters_refresh_and_legacy_pagination() {
    let (origin, server) = spawn_disposable_http(|_, path, _| {
        let scopes = serde_json::json!([{"id":"empty","title":"Empty"}]);
        let entries = serde_json::json!([{"id":"a","value":"First note"},{"id":"b","value":"Second note"}]);
        let data = if path.contains("scope=empty") || path.contains("view=review") {
            serde_json::json!({"entries":[],"scopes":scopes,"total":0,"pageSize":24,"more":false})
        } else if path.contains("view=history") {
            serde_json::json!({"entries":entries,"scopes":scopes,"more":path.contains("page=0")})
        } else {
            serde_json::json!({"entries":entries,"scopes":scopes,"total":2,"pageSize":24,"more":false})
        };
        (200, data.to_string())
    });
    let mut s = populated_settings();
    s.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    s.settings_tab = SettingsTab::Memory;
    let mut rt = personal_dialog_rt(s, 1100.);
    let shows = |rt: &Runtime<HarnessState>, text: &str| rt.elements().iter()
        .any(|e| !e.exiting && e.text.as_deref() == Some(text));
    for (key, count, populated) in [
        ("memory-refresh", "2 memories", true), ("memory-scope-empty", "0 memories", false),
        ("memory-scope-all", "2 memories", true), ("memory-view-review", "0 memories", false),
        ("memory-view-history", "2 shown", true), ("memory-page-next", "2 shown", true),
        ("memory-page-prev", "2 shown", true), ("memory-view-current", "2 memories", true),
    ] {
        personal_dialog_click(&mut rt, key);
        if key != "memory-refresh" { assert!(rt.state.surfaces.memory_data.is_none()); }
        personal_dialog_settle(&mut rt, |s| s.memory_data.as_ref()
            .is_some_and(|data| data.entries.first().is_none_or(|entry| entry.value == "First note")));
        assert!(shows(&rt, count), "{key} missing {count}");
        assert_eq!(shows(&rt, "First note"), populated);
        if key == "memory-page-next" { assert!(shows(&rt, "Page 2")); }
    }
    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
}

#[test]
fn memory_search_ignores_superseded_results_and_keeps_cards_on_failed_refresh() {
    let (started, waiting) = std::sync::mpsc::channel();
    let requests = Arc::new(AtomicUsize::new(0));
    let (origin, server) = spawn_disposable_http_with_concurrency(true, move |_, path, _| {
        if path.contains("q=old") {
            started.send(()).unwrap();
            thread::sleep(Duration::from_millis(100));
            return (200, r#"{"entries":[],"total":0,"pageSize":24}"#.into());
        }
        if path.contains("q=new") && requests.fetch_add(1, Ordering::SeqCst) == 0 {
            return (200, r#"{"entries":[{"id":"n","value":"New note"}],"total":1,"pageSize":24}"#.into());
        }
        (503, "{}".into())
    });
    let mut s = populated_settings();
    s.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    s.settings_tab = SettingsTab::Memory;
    s.memory_search = TextEdit::new("old");
    s.apply_memory_search();
    waiting.recv_timeout(Duration::from_secs(3)).unwrap();
    s.memory_search = TextEdit::new("new");
    s.apply_memory_search();
    let mut rt = personal_dialog_rt(s, 1100.);
    personal_dialog_settle(&mut rt, |s| s.memory_data.is_some());
    personal_dialog_click(&mut rt, "memory-refresh");
    personal_dialog_settle(&mut rt, |s| s.settings_read_errors.contains_key(&SettingsTab::Memory));
    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
    rt.update(|s, _| { s.surfaces.poll(0.); });
    rt.frame(1. / 60.);
    for text in ["New note", "1 memory"] {
        assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some(text)));
    }
}

#[test]
fn personal_dialog_memory_retries_a_rejected_edit_and_protects_forget() {
    let posts = Arc::new(AtomicUsize::new(0));
    let writes = posts.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| {
        match (method, path) {
            ("POST", "/api/memory/fact") => {
                let body: Value = serde_json::from_str(body).unwrap();
                assert_eq!(body["id"], "m1");
                assert_eq!(body["action"], "edit", "cancel and Escape cannot submit permanent deletion");
                assert_eq!(body["value"], "New line one.\nNew line two.");
                if writes.fetch_add(1, Ordering::SeqCst) == 0 {
                    (409, r#"{"error":"Fixture conflict. Retry the edit."}"#.into())
                } else { (200, "{}".into()) }
            }
            ("GET", "/__shutdown") => (200, "{}".into()),
            ("GET", path) if path.starts_with("/api/memory/facts?") => (
                200, r#"{"entries":[{"id":"m1","status":"active","value":"New line one.\nNew line two."}],"total":1,"pageSize":20}"#.into(),
            ),
            _ => (503, "{}".into()),
        }
    });
    let mut s = populated_settings();
    s.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    s.settings_tab = SettingsTab::Memory;
    let mut rt = personal_dialog_rt(s, 375.);
    personal_dialog_click(&mut rt, "memory-forget-m1");
    assert_eq!(rt.presented_focus_key(), Some("memory-forget-m1-cancel"));
    personal_dialog_click(&mut rt, "memory-forget-m1-cancel");
    assert_eq!(rt.state.surfaces.memory_confirm_forget_id, None);
    assert_eq!(posts.load(Ordering::SeqCst), 0);
    personal_dialog_click(&mut rt, "memory-edit-m1");
    assert_eq!(rt.presented_focus_key(), Some("memory-edit-input-m1"));
    rt.update(|s, _| s.surfaces.memory_edit_draft = TextEdit::new("New line one.\nNew line two."));
    rt.frame(1. / 60.);
    personal_dialog_click(&mut rt, "memory-edit-save-m1");
    assert_eq!(rt.state.surfaces.memory_editing_id.as_deref(), Some("m1"));
    personal_dialog_settle(&mut rt, |s| !s.mutation.is_pending() && s.settings_error.is_some());
    assert_eq!(rt.state.surfaces.memory_editing_id.as_deref(), Some("m1"));
    assert_eq!(rt.state.surfaces.memory_edit_draft.text, "New line one.\nNew line two.");
    personal_dialog_click(&mut rt, "memory-edit-save-m1");
    personal_dialog_settle(&mut rt, |s| s.memory_editing_id.is_none()
        && s.memory_data.as_ref().is_some_and(|data| data.entries[0].value == "New line one.\nNew line two."));
    assert_eq!(posts.load(Ordering::SeqCst), 2);
    assert_eq!(rt.state.surfaces.settings_notice.as_deref(), Some("Memory saved."));
    assert_eq!(rt.state.surfaces.memory_data.as_ref().unwrap().entries[0].value, "New line one.\nNew line two.");
    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
}

#[test]
fn settings_refresh_keeps_selections_and_drafts_while_clean_fields_follow_the_host() {
    let mut s = populated_settings();
    let mut snapshot = HostSettingsSnapshot {
        owner_name: Some("Avery".into()),
        preferences: HostPreferences {
            nickname: "Studio".into(), custom_instructions: "Be brief".into(),
            ..HostPreferences::default()
        },
        ..HostSettingsSnapshot::default()
    };
    s.apply_host_snapshot(snapshot.clone());
    for field in [&mut s.owner_name_edit, &mut s.nickname_edit, &mut s.instructions_edit] {
        field.anchor = 1;
        field.focus = 3;
    }
    s.apply_host_snapshot(snapshot.clone());
    for field in [&s.owner_name_edit, &s.nickname_edit, &s.instructions_edit] {
        assert_eq!((field.anchor, field.focus), (1, 3), "a background refresh moved the selection");
    }
    s.instructions_edit = TextEdit::new("Keep this draft");
    snapshot.owner_name = Some("Alex".into());
    snapshot.preferences.nickname = "Tot".into();
    snapshot.preferences.custom_instructions = "Changed elsewhere".into();
    s.apply_host_snapshot(snapshot);
    assert_eq!(s.owner_name_edit.text, "Alex");
    assert_eq!(s.nickname_edit.text, "Tot");
    assert_eq!(s.instructions_edit.text, "Keep this draft");
}

#[test]
fn personal_dialog_profile_and_conversation_buttons_save_through_the_writable_host() {
    let profile = Arc::new(std::sync::Mutex::new("Alex".to_owned()));
    let preferences = Arc::new(std::sync::Mutex::new(serde_json::json!({
        "nickname":"Tot", "theme":"system", "motion":true,
        "detailedReplies":false, "progressUpdates":true, "promptSuggestions":true,
        "customInstructions":""
    })));
    let reject_next = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reject = reject_next.clone();
    let profile_backend = profile.clone();
    let preferences_backend = preferences.clone();
    let (origin, server) = spawn_disposable_http(move |method, path, body| {
        match (method, path) {
            ("POST", "/api/profile/name") => {
                let body: Value = serde_json::from_str(body).unwrap();
                *profile_backend.lock().unwrap() = body["name"].as_str().unwrap().into();
                (200, body.to_string())
            }
            ("GET", "/api/profile/name") => (200, serde_json::json!({"name":*profile_backend.lock().unwrap()}).to_string()),
            ("POST", "/api/preferences") => {
                if reject.swap(false, Ordering::SeqCst) {
                    return (409, r#"{"error":"Retry this change."}"#.into());
                }
                let patch: Value = serde_json::from_str(body).unwrap();
                if patch == serde_json::json!({"cleanOldToolCallsNow":true}) {
                    return (200, r#"{"ok":true,"queued":true}"#.into());
                }
                preferences_backend.lock().unwrap().as_object_mut().unwrap()
                    .extend(patch.as_object().unwrap().clone());
                (200, "{}".into())
            }
            ("GET", p) if p.starts_with("/api/state?") => (
                200, serde_json::json!({"preferences":*preferences_backend.lock().unwrap()}).to_string(),
            ),
            ("GET", "/__shutdown") => (200, "{}".into()),
            _ => (503, "{}".into()),
        }
    });

    let mut s = populated_settings();
    s.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
    s.owner_name_saved = Some("Alex".into());
    s.owner_name_edit = TextEdit::new("Alex Rivera");
    // A refresh already in progress must not put the old name back after Save.
    let (release, waiting) = std::sync::mpsc::channel();
    s.settings_load.request((), move |_| {
        let _ = waiting.recv();
        Ok(HostSettingsSnapshot { owner_name: Some("Alex".into()), ..Default::default() })
    });
    let mut rt = personal_dialog_rt(s, 1100.);
    personal_dialog_click(&mut rt, "settings-save-owner-name");
    personal_dialog_settle(&mut rt, |s| s.owner_name_saved.as_deref() == Some("Alex Rivera"));
    assert_eq!(&*profile.lock().unwrap(), "Alex Rivera");
    let _ = release.send(());
    personal_dialog_settle(&mut rt, |s| !s.settings_load.is_pending());
    rt.update(|s, _| { s.surfaces.poll(0.); });
    assert_eq!(rt.state.surfaces.owner_name_edit.text, "Alex Rivera");

    let retry_text = |rt: &mut Runtime<HarnessState>, key: &str| {
        reject_next.store(true, Ordering::SeqCst);
        personal_dialog_click(rt, key);
        if key == "settings-save-nickname" {
            // A later successful switch must not confirm the rejected name.
            personal_dialog_click(rt, "settings-detailed-replies");
            assert_eq!(rt.state.surfaces.prefs_queue.len(), 2);
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("settings-save-instructions") && e.focusable),
                "saving the name and a switch must leave unrelated draft actions alone");
        }
        personal_dialog_settle(rt, |s| s.prefs_queue.is_empty() && !s.settings_load.is_pending());
        rt.update(|s, _| { s.surfaces.poll(0.); });
        rt.frame(0.);
        assert!(rt.state.surfaces.settings_error.is_some());
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some(key) && e.focusable),
            "a rejected edit must still have a Save action");
        personal_dialog_click(rt, key);
        personal_dialog_settle(rt, |s| s.prefs_queue.is_empty() && !s.settings_load.is_pending());
        assert!(rt.state.surfaces.settings_error.is_none());
    };
    rt.update(|s, _| {
        s.surfaces.nickname_edit = TextEdit::new("Studio Tot");
        s.surfaces.instructions_edit = TextEdit::new("Start with the result.");
    });
    rt.frame(1. / 60.);
    retry_text(&mut rt, "settings-save-nickname");
    assert_eq!(preferences.lock().unwrap()["nickname"], "Studio Tot");
    assert_eq!(preferences.lock().unwrap()["detailedReplies"], true);

    retry_text(&mut rt, "settings-save-instructions");
    assert_eq!(preferences.lock().unwrap()["customInstructions"], "Start with the result.");
    assert!(rt.state.surfaces.host_prefs.delete_old_tool_calls);
    for (key, wire, expected) in [
        ("settings-progress-updates", "progressUpdates", false),
        ("settings-prompt-suggestions", "promptSuggestions", false),
        ("settings-old-tool-cleanup", "deleteOldToolCalls", false),
        ("settings-old-tool-cleanup", "deleteOldToolCalls", true),
    ] {
        personal_dialog_click(&mut rt, key);
        personal_dialog_settle(&mut rt, |s| s.prefs_queue.is_empty() && !s.settings_load.is_pending());
        assert_eq!(preferences.lock().unwrap()[wire], expected);
    }
    personal_dialog_click(&mut rt, "settings-run-tool-cleanup");
    personal_dialog_settle(&mut rt, |s| s.prefs_queue.is_empty() && !s.settings_load.is_pending());
    assert_eq!(rt.state.surfaces.settings_notice.as_deref(), Some("Cleanup queued on the host."));
    reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
    server.join().unwrap();
}

#[test]
fn routine_settings_explain_triggers_eligibility_and_safe_outcomes() {
    use time::{Duration, OffsetDateTime, format_description::well_known::Rfc3339};
    let now = OffsetDateTime::now_utc();
    let past = (now - Duration::minutes(4)).format(&Rfc3339).unwrap();
    let next = (now + Duration::minutes(19)).format(&Rfc3339).unwrap();
    let shortly = (now + Duration::minutes(1)).format(&Rfc3339).unwrap();
    let previous = (now - Duration::minutes(9)).format(&Rfc3339).unwrap();
    let output = std::env::var_os("TOT_ROUTINE_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());

    for (width, height, dark) in [(1320, 940, true), (760, 900, true), (420, 860, false)] {
        let mut surfaces = populated_settings();
        surfaces.settings_tab = SettingsTab::Routines;
        surfaces.routines_data = Some(serde_json::from_value(serde_json::json!({
            "owner": "tot",
            "routines": [
                { "id": "fixed", "title": "Morning project brief", "enabled": true,
                  "schedule": { "type": "fixed_time", "timeOfDay": "09:00" }, "timeZone": "America/Phoenix",
                  "nextRunAt": next, "lastRunAt": past, "lastRunStatus": "succeeded" },
                { "id": "interval", "title": "Check preview build", "enabled": true,
                  "schedule": { "type": "interval", "everyMs": 300_000 },
                  "nextRunAt": shortly, "lastRunAt": past, "lastRunStatus": "succeeded",
                  "continuedFrom": { "id": "private-run-id-fixture", "finishedAt": previous } },
                { "id": "push", "title": "Summarize pushes", "enabled": true,
                  "schedule": { "type": "event", "event": "github-push" },
                  "nextEventAt": next, "lastRunAt": past, "lastRunStatus": "succeeded" },
                { "id": "file", "title": "Watch project files", "enabled": true,
                  "schedule": { "type": "file_watch", "paths": ["private-path-fixture"] },
                  "nextRunAt": next, "lastRunStatus": "never", "watchErrorCode": "watch_unavailable" },
                { "id": "issue", "title": "Triage GitHub issues", "enabled": true,
                  "schedule": { "type": "event", "event": "github-issues" },
                  "lastRunAt": past, "lastRunStatus": "failed",
                  "lastError": "private-provider-error-fixture" },
                { "id": "reset", "title": "Check provider usage", "enabled": true,
                  "schedule": { "type": "provider_reset" }, "lastRunStatus": "failed",
                  "lastRunErrorCode": "reset_usage", "lastRunAt": past },
                { "id": "webhook", "title": "Report incoming events", "enabled": false,
                  "schedule": { "type": "event", "event": "webhook" }, "lastRunStatus": "cancelled" },
            ],
        })).unwrap());
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 680., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(dark, 1.),
        );
        for _ in 0..20 { rt.frame(1. / 60.); }
        let elements = rt.elements();
        for prefix in [
            "Automatic · Daily at 9:00 AM", "Next scheduled run: in ",
            "Automatic · Every 5 min", "Continued from previous run",
            "Automatic · GitHub push", "Daily limit · New events eligible in ",
            "Next file check: in ", "Hasn’t run yet", "Check that the watched project is available.",
            "Automatic · GitHub issue", "On the next matching event", "Last run failed",
            "The host reported an error.", "Waiting for a reset estimate", "Couldn’t verify a new Claude window.",
            "Automatic · Webhook", "Last run cancelled",
        ] {
            assert!(elements.iter().any(|el| el.text.as_deref().is_some_and(|s| s.starts_with(prefix))),
                "{width}px missing {prefix}");
        }
        assert!(elements.iter().all(|el| !el.text.as_deref().unwrap_or("").contains("private-")));
        assert!(elements.iter().all(|el| el.text.as_deref() != Some("Next run pending")));
        if let (Some(output), Some(gpu)) = (&output, &gpu) {
            std::fs::create_dir_all(output).unwrap();
            let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, width, height);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            rune::render::write_png(
                &output.join(format!("{width}-routines-trigger-summary.png")), width, height, &target.read(&gpu.device),
            ).unwrap();
        }
    }
}

#[test]
fn routine_webhook_setup_requires_confirmation_masks_and_forgets_the_key() {
    const SECRET: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    let output = std::env::var_os("TOT_ROUTINE_WEBHOOK_CAPTURES").map(std::path::PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    for (width, height) in [(1280, 860), (420, 860)] {
        let calls = Arc::new(AtomicUsize::new(0));
        let writes = Arc::clone(&calls);
        let (origin, server) = spawn_disposable_http(move |method, path, body| {
            if (method, path) != ("POST", "/api/routines/webhook") { return (404, "{}".into()); }
            assert_eq!(serde_json::from_str::<Value>(body).unwrap(),
                serde_json::json!({"id":"push", "expectedEvent":"github-push"}));
            writes.fetch_add(1, Ordering::SeqCst);
            (200, serde_json::json!({"path":"/hooks/github/routines/push", "secret":SECRET}).to_string())
        });
        let mut surfaces = populated_settings();
        surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap();
        surfaces.settings_tab = SettingsTab::Routines;
        surfaces.routines_data = Some(serde_json::from_value(serde_json::json!({
            "owner": "tot",
            "routines": [
                { "id": "push", "title": "Review main branch pushes", "enabled": true,
                  "schedule": { "type": "event", "event": "github-push" }, "webhookSetup": "github-push"},
                { "id": "issue", "title": "Older host issue entry", "enabled": true,
                  "schedule": { "type": "event", "event": "github-issues" } },
                { "id": "generic", "title": "Triage incoming webhooks", "enabled": true,
                  "schedule": { "type": "event", "event": "webhook" }, "webhookSetup": "webhook" },
            ]
        })).unwrap());
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                rune::col().w_full().h_full().fill(c.panel)
                    .child(view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, cx.window_size().0 < 680., &Default::default(), 0.))
            },
            (width as f32, height as f32),
            Env::new(width > 420, 1.),
        );
        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        let settle = |rt: &mut Runtime<HarnessState>| {
            for _ in 0..20 { rt.frame(1. / 60.); }
        };
        let click = |rt: &mut Runtime<HarnessState>, key| {
            click_key(rt, key);
            settle(rt);
        };
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        let mut capture = |rt: &mut Runtime<HarnessState>, stage| {
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                std::fs::create_dir_all(output).unwrap();
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
                rune::render::write_png(
                    &output.join(format!("{width}-webhook-{stage}.png")), width, height, &target.read(&gpu.device),
                ).unwrap();
            }
        };

        // Older hosts and limited access never expose the mutating control.
        rt.update(|s, _| s.surfaces.client = DesktopClient::new(
            &origin, "", "", None, Some(&scopes_vec(&["read", "settings:write"])),
        ).unwrap());
        settle(&mut rt);
        assert!(rt.elements().iter().all(|el| !el.key.as_deref().unwrap_or("").starts_with("routine-webhook-open")));
        let confirmed = rt.state.surfaces.client.rotate_routine_webhook("push", RoutineWebhookKind::GithubPush);
        assert!(confirmed.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        rt.update(|s, _| s.surfaces.client = DesktopClient::new(&origin, "", "", None, None).unwrap());
        settle(&mut rt);
        assert!(rt.elements().iter().all(|el| el.key.as_deref() != Some("routine-webhook-open-issue")));

        click(&mut rt, "routine-webhook-open-push");
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert!(rt.elements().iter().any(|el| el.text.as_deref().is_some_and(|text| text.contains("stop working immediately"))));
        capture(&mut rt, "confirm");
        click(&mut rt, "routine-webhook-close-push");
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        click(&mut rt, "routine-webhook-open-push");
        click(&mut rt, "routine-webhook-confirm-push");
        for _ in 0..300 {
            rt.update(|s, _| { s.surfaces.poll_routine_webhook(); });
            rt.frame(1. / 60.);
            if rt.elements().iter().any(|el| el.key.as_deref() == Some("routine-webhook-copy-key-push")) { break; }
            thread::sleep(Duration::from_millis(4));
        }
        settle(&mut rt);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Signing secret  ••••••••••••")));
        assert!(rt.elements().iter().all(|el| [el.text.as_deref(), el.label.as_deref()]
            .into_iter().flatten().all(|value| !value.contains(SECRET))));
        assert!(clipboard.text().is_none());
        capture(&mut rt, "masked-result");
        click(&mut rt, "routine-webhook-copy-endpoint-push");
        assert!(clipboard.text().is_some_and(|text| text.as_str() == format!("{origin}/hooks/github/routines/push")));
        click(&mut rt, "routine-webhook-copy-key-push");
        assert!(clipboard.text().is_some_and(|text| text.as_str() == SECRET));

        rt.update(|s, _| {
            assert!(s.surfaces.cancel_settings_confirmation());
            assert!(s.surfaces.begin_webhook_setup("push"));
        });
        settle(&mut rt);
        assert!(rt.elements().iter().all(|el| el.key.as_deref() != Some("routine-webhook-copy-key-push")));
        rt.update(|s, _| { s.surfaces.close(); });
        assert!(!rt.state.surfaces.is_open());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let _ = reqwest::blocking::get(format!("{origin}/__shutdown"));
        server.join().unwrap();
    }
}
