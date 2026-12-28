//! Renders every Settings page inside the real workspace with one believable host, and checks
//! the layout rules all pages share. Set `TOT_SURFACE_SNAPSHOTS` to a directory for PNGs.

use super::client::FULL_CONTROL_SCOPES;
use super::models::*;
use super::*;
use crate::{State, tests::settle, workspace_view};
use rune::{Env, Runtime};
use serde_json::{Value, from_value, json};

fn read<T: serde::de::DeserializeOwned>(value: Value) -> Option<T> {
    Some(from_value(value).unwrap())
}

/// A paired host with enough saved state for every page to show its real rows.
pub(super) fn furnished(scopes: &[&str]) -> DesktopSurfacesState {
    let scopes: Vec<String> = scopes.iter().map(|scope| (*scope).to_owned()).collect();
    let mut s = DesktopSurfacesState::with_stores(
        DesktopClient::new("https://127.0.0.1:1", "studio", "fixture", None, Some(&scopes)).unwrap(),
        AppearanceStore::new(None),
        self_update::ClientUpdateEnvironment {
            app_version: "1.14.0".into(),
            platform: self_update::TargetPlatform::LinuxX64,
            target: self_update::InstallTarget::ManualOnly,
            work_dir: std::env::temp_dir().join(format!("tot-settings-review-{}", uuid::Uuid::new_v4())),
            manual_reason: None,
            verification_summary: String::new(),
            test_cdn_origin: None,
            test_relaunch_cmd: None,
        },
    );
    s.fleet.coordinates_local_host_override = Some(false);
    s.owner_name_saved = Some("Avery".into());
    s.owner_name_edit = rune::TextEdit::new("Avery");
    s.nickname_edit = rune::TextEdit::new("Tot");
    s.host_prefs.custom_instructions = "Lead with the result. Keep changes local until I’ve tried them.".into();
    s.instructions_edit = rune::TextEdit::new(&s.host_prefs.custom_instructions);
    #[cfg(not(target_os = "ios"))]
    {
        let speech = std::env::temp_dir().join(format!("tot-settings-speech-{}", uuid::Uuid::new_v4()));
        s.dictation_settings = Some(settings_personal::DictationSettings::at(speech));
    }
    s.memory_data = read(json!({"total": 3, "pageSize": 24, "entries": [
        {"id": "m1", "status": "active", "category": "preference", "date": "Dec 12", "value": "Prefers small pull requests with one clear purpose."},
        {"id": "m2", "status": "active", "category": "decision", "date": "Dec 9", "value": "Field Notes link sharing is read-only until accounts ship."},
        {"id": "m3", "status": "open", "category": "commitment", "date": "Dec 4", "value": "Send the Guidebook outline before the planning call."}
    ]}));
    s.memory_scopes = from_value(json!([{"id": "global", "title": "About you"}, {"id": "field", "title": "Field Notes"}])).unwrap();
    s.projects_data = read(json!({"projects": [
        {"id": "field", "title": "Field Notes", "workspaceRoot": "/home/avery/projects/field-notes"},
        {"id": "guide", "title": "Guidebook", "workspaceRoot": "/home/avery/projects/guidebook"},
        {"id": "tot-group:shop", "title": "Storefront and API"}
    ], "importSource": {"connected": false, "state": "never"}}));
    s.personas_data = read(json!({"personas": [
        {"id": "triage", "name": "Inbox triage", "description": "Sorts new mail and drafts replies for anything urgent."},
        {"id": "brief", "name": "Project brief", "description": "Prepares a short status summary for each project."}
    ]}));
    s.routines_data = read(json!({"owner": "tot", "routines": [
        {"id": "r1", "title": "Morning brief", "prompt": "Summarize overnight changes and list open decisions.", "status": "active",
         "actAs": "brief", "timeZone": "America/New_York", "lastRunStatus": "succeeded", "lastRunAt": "2026-01-02T13:30:00Z",
         "schedule": {"type": "fixed_time", "timeOfDay": "08:30", "weekdays": [1, 2, 3, 4, 5]}},
        {"id": "r2", "title": "Dependency check", "prompt": "Look for outdated packages.", "status": "paused", "enabled": false,
         "projectId": "field", "lastRunStatus": "never", "schedule": {"type": "interval", "everyMs": 604800000}}
    ]}));
    s.hapstack = read(json!({"version": "0.12.0", "source": "app-managed", "update": {"status": "up_to_date"},
        "usage": {"workerCount": 4, "lastVersion": "0.12.0"},
        "contents": {"skills": [
            {"name": "ship", "title": "Ship", "description": "Verify exactly what is being shipped and record evidence."},
            {"name": "how", "title": "How", "description": "Explain a subsystem before changing it."}
        ], "playbooks": [{"name": "pr", "title": "Opening a PR"}], "principles": []}}));
    s.providers_data = read(json!({"available": true, "updateChecks": true, "drivers": ["codex", "claudeAgent"], "providers": [
        {"instanceId": "codex", "driver": "codex", "name": "Codex", "enabled": true, "installed": true, "inUse": true,
         "version": "2.4.0", "status": "ready", "auth": "authenticated", "authLabel": "ChatGPT Pro"},
        {"instanceId": "claudeAgent", "driver": "claudeAgent", "name": "Claude", "enabled": true, "installed": true,
         "version": "2.8.1", "targetVersion": "2.8.4", "behindLatest": true, "canUpdate": true, "status": "ready",
         "auth": "authenticated", "authLabel": "Claude Max"},
        {"instanceId": "opencode", "driver": "opencode", "name": "OpenCode", "enabled": false, "installed": false, "status": "disabled"}
    ]}));
    s.lead_model_data = Some(LeadModelSnapshot::from_state_json(&json!({
        "coordinator": {"backend": "tot-t3"},
        "selection": {"providerId": "codex", "providerTitle": "Codex", "modelId": "sol", "modelTitle": "GPT Sol", "options": {"reasoning": "high"}},
        "discovery": {"providers": [{"providerInstanceId": "codex", "driverKind": "codex", "displayName": "Codex", "canRunChildTask": true,
            "models": [{"id": "sol", "label": "GPT Sol", "options": [{"id": "reasoning", "label": "Reasoning", "type": "select",
                "options": [{"id": "low", "label": "Low"}, {"id": "medium", "label": "Medium"}, {"id": "high", "label": "High"}]}]}]}]}
    })));
    s.apps_provider_id = Some("codex".into());
    s.plugins_data = read(json!({"instanceId": "codex", "profileKey": "p", "entries": [
        {"id": "linear", "name": "Linear", "description": "Read and update issues.", "kind": "Plugin", "state": "Installed", "actions": ["Remove"]},
        {"id": "figma", "name": "Figma", "description": "Open design files.", "kind": "App", "state": "Available", "actions": ["Install"]}
    ]}));
    s.app_connections_data = read(json!({
        "connections": [{"id": "docs", "name": "Docs search", "status": "connected", "detail": "https://docs.example/mcp",
            "toolCount": 2, "toolNames": ["search", "read_page"]}],
        "discovered": [{"id": "notes", "name": "Local notes", "detail": "notes · Local command", "source": "Codex", "available": true, "local": true}],
        "sessions": [{"environmentId": "tot", "threadId": "main", "providerInstanceId": "codex", "title": "Main conversation", "supported": true, "reason": "Available to Tot"}]
    }));
    s.host_devices_data = Some(HostDevicesSnapshot {
        machines: read(json!({
            "host": {"name": "studio", "platform": "linux", "endpoint": "https://studio.example.ts.net:8443", "currentDeviceId": "d1",
                "network": {"mode": "system", "enabled": true, "available": true, "port": 8443, "address": "https://studio.example.ts.net:8443"}},
            "devices": [
                {"deviceId": "d1", "deviceLabel": "Avery’s MacBook", "scopes": ["read", "chat:write"]},
                {"deviceId": "d2", "deviceLabel": "Avery’s iPhone", "scopes": ["read", "chat:write"]}
            ]
        })),
        environments: read(json!({"projectExecution": "tot", "local": {"enabled": true, "connected": true}, "environments": []})),
        host_links: read(json!({"hosts": [{"id": "h2", "label": "Workshop", "endpoint": "https://workshop.example.ts.net:8443", "control": true, "available": true}]})),
    });
    s.updates_data = Some(UpdatesSnapshot {
        host_update: read(json!({"instanceId": "studio", "hostName": "studio", "backendVersion": "1.14.0", "available": true})),
        release_check: Some(Ok(DesktopReleaseCheck { version: Some("1.14.0".into()), ..Default::default() })),
    });
    s
}

/// Settles every read a page started; tests keep the fixture's answers.
fn finish_loads(s: &mut DesktopSurfacesState) {
    s.settings_load = Latest::default();
    s.memory_load = Latest::default();
    s.projects_load = Latest::default();
    s.personas_load = Latest::default();
    s.routines_load = Latest::default();
    s.providers_load = Latest::default();
    s.lead_model_load = Latest::default();
    s.plugins_load = Latest::default();
    s.apps_load = Latest::default();
    s.host_devices_load = Latest::default();
}

pub(super) fn open(size: (f32, f32), dark: bool, scopes: &[&str]) -> Runtime<State> {
    let mut state = crate::tests::state("http://127.0.0.1:1", false);
    state.surfaces = furnished(scopes);
    state.surfaces.active = Some(DesktopSurface::Settings);
    let mut rt = Runtime::new(state, workspace_view::view, size, Env::new(dark, 1.));
    rt.on_key = Some(crate::on_key);
    rt.set_titlebar_inset(76.);
    for bytes in crate::APP_FONTS { rt.add_font(*bytes); }
    rt.set_font_families("Inter", "OpenMono");
    settle(&mut rt);
    // The orb paints at the size it is shown, as its poll does in the app.
    rt.update(|s, _| { s.orb.poll(0., &crate::orb::OrbEvidence::default(), false, 1.); });
    settle(&mut rt);
    rt
}

/// One renderer per runtime: glyphs reach the atlas once, so a fresh one per shot would lose them.
struct Camera(Option<(std::path::PathBuf, rune::Gpu, rune::render::Renderer, rune::render::Offscreen)>, u32, u32);

impl Camera {
    fn new(width: u32, height: u32) -> Self {
        Self(std::env::var_os("TOT_SURFACE_SNAPSHOTS").map(|dir| {
            let gpu = rune::Gpu::headless();
            let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, width, height);
            (dir.into(), gpu, renderer, target)
        }), width, height)
    }

    fn shoot(&mut self, rt: &mut Runtime<State>, name: &str) {
        let Some((dir, gpu, renderer, target)) = &mut self.0 else { return };
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
        rune::render::write_png(&dir.join(format!("{name}.png")), self.1, self.2, &target.read(&gpu.device)).unwrap();
        // Matching viewports let reviewers switch color modes without reflow.
        if self.1 == 900 {
            rt.set_system_dark(false);
            settle(rt);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
            rune::render::write_png(&dir.join(format!("{name}-light.png")), self.1, self.2, &target.read(&gpu.device)).unwrap();
            rt.set_system_dark(true);
            settle(rt);
        }
    }
}

#[test]
fn every_settings_page_fits_its_window_with_a_named_control_for_each_action() {
    std::thread::scope(|scope| {
        for (width, height, dark) in [(1360_u32, 860_u32, true), (1100, 1700, false), (900, 700, true), (390, 844, false)] {
            scope.spawn(move || {
                let mut rt = open((width as f32, height as f32), dark, FULL_CONTROL_SCOPES);
                let mut camera = Camera::new(width, height);
                crate::tests::press(&mut rt, "settings-search");
                settle(&mut rt);
                camera.shoot(&mut rt, &format!("{width}-directory"));
                rt.update(|s, _| s.surfaces.settings_directory_open = false);
                for &tab in SettingsTab::ALL {
                    rt.update(|s, tx| {
                        tx.instant();
                        s.surfaces.settings_tab = tab;
                        tx.scroll_to_instant("settings-scroll", 0., 0.);
                    });
                    settle(&mut rt);
                    camera.shoot(&mut rt, &format!("{width}-{tab:?}"));
                    let elements = rt.elements();
                    let frame = elements.iter().find(|e| e.key.as_deref() == Some("settings-workspace")).unwrap().rect;
                    for e in elements.iter().filter(|e| !e.exiting && !e.inert
                        && matches!(e.role, "button" | "switch" | "radio" | "textbox" | "link" | "tab" | "option")) {
                        assert!(e.rect[0] >= frame[0] && e.rect[0] + e.rect[2] <= frame[0] + frame[2] + 1.,
                            "{width} {tab:?}: {:?} leaves the page at {:?}", e.key, e.rect);
                        assert!(e.label.as_deref().is_some_and(|label| !label.trim().is_empty()),
                            "{width} {tab:?}: {:?} has no name", e.key);
                    }
                }
                for shot in ["search", "mcp", "project", "pairing", "edit"] {
                    rt.update(|s, tx| {
                        tx.instant();
                        let s = &mut s.surfaces;
                        match shot {
                            "search" => {
                                s.settings_tab = SettingsTab::Providers;
                                s.settings_search = rune::TextEdit::new("model");
                                tx.focus("settings-search", true);
                            }
                            "mcp" => {
                                s.settings_search = rune::TextEdit::new("");
                                tx.blur();
                                s.settings_tab = SettingsTab::Apps;
                                s.apps_subtab = AppsSubTab::DirectConnections;
                            }
                            "project" => {
                                s.settings_tab = SettingsTab::Projects;
                                s.project_detail = Some("field".into());
                                s.project_profile = read(json!({"projectId": "field", "title": "Field Notes", "icon": "",
                                    "checkout": "worktree", "pull": true, "revision": "1",
                                    "actions": [{"id": "t", "name": "Run tests", "command": "cargo test"}]}));
                                s.profile_title = rune::TextEdit::new("Field Notes");
                            }
                            "edit" => {
                                s.settings_tab = SettingsTab::General;
                                s.owner_name_edit = rune::TextEdit::new("Avery Lee");
                            }
                            _ => {
                                s.settings_tab = SettingsTab::HostDevices;
                                s.pairing_panel_open = true;
                                s.network_options_open = true;
                            }
                        }
                        tx.scroll_to_instant("settings-scroll", 0., 0.);
                    });
                    settle(&mut rt);
                    camera.shoot(&mut rt, &format!("{width}-{shot}"));
                }
            });
        }
    });
}

#[test]
fn search_opens_each_setting_at_its_control_and_never_focuses_one_without_access() {
    use rune::{Key, KeyEvent, Mods};
    std::thread::scope(|scope| {
        for (size, scopes) in [((1360., 860.), FULL_CONTROL_SCOPES), ((390., 844.), FULL_CONTROL_SCOPES), ((1360., 860.), &["read"][..])] {
            scope.spawn(move || {
                let writable = scopes.len() > 1;
                let step = |rt: &mut Runtime<State>| for _ in 0..3 { rt.frame(1. / 30.); };
                let mut rt = open(size, true, scopes);
                for setting in super::settings_nav::SETTINGS {
                    let at = format!("{} at {} (writable: {writable})", setting.label, size.0);
                    rt.update(|s, tx| super::settings_nav::focus_search(&mut s.surfaces, tx));
                    step(&mut rt);
                    rt.key(KeyEvent { key: Key::Text(setting.label.into()), mods: Mods::default() });
                    step(&mut rt);
                    rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
                    step(&mut rt);
                    // The host answers with what the fixture already shows.
                    rt.update(|s, _| finish_loads(&mut s.surfaces));
                    step(&mut rt);
                    assert_eq!(rt.state.surfaces.settings_tab, setting.tab, "{at}");
                    let elements = rt.elements();
                    let Some(control) = elements.iter().find(|e| !e.exiting && e.key.as_deref() == Some(setting.key)) else {
                        assert!(!writable, "{at}: its page has no {}", setting.key);
                        continue;
                    };
                    assert!(control.visible[3] > 0., "{at}: scrolled out of view");
                    if writable {
                        assert_eq!(rt.presented_focus_key(), Some(setting.key), "{at}");
                    } else if !control.focusable {
                        assert_ne!(rt.presented_focus_key(), Some(setting.key), "{at}");
                        assert!(rt.presented_focus_key().is_some(), "{at}: the keyboard keeps its place");
                    }
                }
            });
        }
    });
}

/// Types `label` into settings search and opens its result by keyboard or pointer.
fn search_for(rt: &mut Runtime<State>, label: &str, key: &str, click: bool) {
    use rune::{Key, KeyEvent, Mods};
    rt.key(KeyEvent { key: Key::Command('k'), mods: Mods { cmd: true, ..Mods::default() } });
    settle(rt);
    rt.key(KeyEvent { key: Key::Text(label.into()), mods: Mods::default() });
    settle(rt);
    if click {
        crate::tests::press(rt, &format!("settings-result-{key}"));
    } else {
        rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
    }
    settle(rt);
}

#[test]
fn the_search_list_opens_from_one_press_and_keeps_the_keyboard_in_sight() {
    use rune::{Key, KeyEvent, Mods};
    for size in [(1360., 860.), (900., 700.), (390., 844.), (320., 560.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        let key = |rt: &mut Runtime<State>, key: Key| {
            rt.key(KeyEvent { mods: Mods { cmd: matches!(key, Key::Command(_)), ..Mods::default() }, key });
            settle(rt);
        };
        let unfocus = |rt: &mut Runtime<State>| {
            rt.update(|s, tx| { s.surfaces.settings_search.focused = false; tx.blur(); });
            settle(rt);
        };
        let options = |rt: &Runtime<State>| rt.elements().iter().filter(|e| !e.exiting && e.role == "option").count();
        rt.update(|_, tx| tx.focus("settings-search", true));
        settle(&mut rt);
        assert_eq!(options(&rt), 0, "{size:?}: Settings opens on its page, with the field ready");

        // Pressing the field lists every page, even though it already has focus.
        crate::tests::press(&mut rt, "settings-search");
        settle(&mut rt);
        assert_eq!(options(&rt), SettingsTab::ALL.len(), "{size:?}");
        assert_eq!(rt.presented_focus_key(), Some("settings-search"), "{size:?}");

        // Tab goes to the pages first, and never to a control the list covers.
        let mut reached = Vec::new();
        for _ in 0..SettingsTab::ALL.len() + 7 {
            key(&mut rt, Key::Tab);
            let elements = rt.elements();
            let on = elements.iter().find(|e| e.focused && !e.exiting).unwrap_or_else(|| panic!("{size:?}: focus is lost after {reached:?}"));
            let name = on.key.clone().unwrap_or_default();
            assert!(on.visible[2] >= on.rect[2] - 1. && on.visible[3] >= on.rect[3] - 1., "{size:?}: {name} is out of sight");
            if on.role != "option" {
                let list = elements.iter().find(|e| e.key.as_deref() == Some("settings-nav-scroll")).unwrap().rect;
                let apart = on.rect[0] >= list[0] + list[2] || on.rect[0] + on.rect[2] <= list[0]
                    || on.rect[1] >= list[1] + list[3] || on.rect[1] + on.rect[3] <= list[1];
                assert!(apart, "{size:?}: {name} is behind the list");
            }
            reached.push(name);
        }
        let pages: Vec<_> = SettingsTab::ALL.iter().map(|tab| format!("settings-result-{}", tab.key())).collect();
        assert!(pages.iter().all(|page| reached[..pages.len()].contains(page)), "{size:?}: {reached:?}");

        // Wherever focus lands once the field lets go (a dialog takes it back), Escape puts the
        // list away before Settings, and Cmd/Ctrl+K brings it back.
        unfocus(&mut rt);
        key(&mut rt, Key::Escape);
        assert!(options(&rt) == 0 && rt.state.surfaces.is_open(), "{size:?}");
        unfocus(&mut rt);
        key(&mut rt, Key::Command('k'));
        assert_eq!((options(&rt), rt.presented_focus_key()), (SettingsTab::ALL.len(), Some("settings-search")), "{size:?}");

        // Erasing a query leaves every page listed.
        key(&mut rt, Key::Text("f".into()));
        assert_ne!(options(&rt), SettingsTab::ALL.len());
        key(&mut rt, Key::Backspace);
        assert_eq!(options(&rt), SettingsTab::ALL.len(), "{size:?}");
        rt.update(|_, tx| tx.scroll_into_view_in("settings-nav-scroll", "settings-result-settings-tab-updates"));
        settle(&mut rt);
        crate::tests::press(&mut rt, "settings-result-settings-tab-updates");
        settle(&mut rt);
        assert_eq!((rt.state.surfaces.settings_tab, options(&rt)), (SettingsTab::Updates, 0), "{size:?}");
    }
}

#[test]
fn enter_opens_the_first_available_result() {
    let mut rt = open((1360., 860.), true, FULL_CONTROL_SCOPES);
    let (answer, wait) = std::sync::mpsc::channel::<()>();
    rt.update(|s, _| s.surfaces.mutation.request((), move |_| {
        let _ = wait.recv();
        Err("stopped".into())
    }));
    // "MCP servers" can't open while a save runs, so Enter goes to the next result.
    search_for(&mut rt, "mcp", "", false);
    assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::Apps);
    drop(answer);
}

#[test]
fn categories_and_page_titles_show_their_whole_names() {
    for width in [320., 360., 390., 640., 900., 1360.] {
        let mut rt = open((width, 700.), true, FULL_CONTROL_SCOPES);
        for &tab in SettingsTab::ALL {
            rt.update(|s, _| s.surfaces.settings_tab = tab);
            settle(&mut rt);
            let elements = rt.elements();
            for name in ["Personal", "Agents", "Tools", "Workspace", "System", tab.label()] {
                let text: Vec<_> = elements.iter().filter(|e| e.text.as_deref() == Some(name)).collect();
                assert!(!text.is_empty() && text.iter().all(|e| !e.text_cut), "{width}px {tab:?}: {name} is cut");
            }
            let mut end = 0.;
            for tab in elements.iter().filter(|e| e.key.as_deref().is_some_and(|key| key.starts_with("settings-group-"))) {
                assert!(tab.rect[0] >= end - 0.5 && tab.rect[0] + tab.rect[2] <= width + 0.5, "{width}px: {:?} at {:?}", tab.key, tab.rect);
                end = tab.rect[0] + tab.rect[2];
            }
        }
    }
}

fn shown(rt: &Runtime<State>, key: &str) -> bool {
    rt.elements().iter().any(|e| !e.exiting && e.key.as_deref() == Some(key))
}

#[test]
fn search_opens_the_extensions_panel_it_names_and_loads_it_once() {
    const PROVIDER: (&str, &str) = ("Provider extensions", "apps-subtab-provider");
    const MCP: (&str, &str) = ("MCP servers", "apps-subtab-direct");
    for (size, click) in [((1360., 860.), false), ((1360., 860.), true), ((390., 844.), false), ((390., 844.), true)] {
        let (origin, requests) = self_update_tests::spawn_http_server(|req| {
            let body = if req.path == "/api/app-connections" {
                json!({"connections": [{"id": "docs", "name": "Docs search", "status": "connected", "detail": "https://docs.example/mcp"}],
                    "discovered": [], "sessions": []})
            } else if req.path.starts_with("/api/provider-plugins?") {
                json!({"instanceId": "codex", "profileKey": "p", "entries": [{"id": "linear", "name": "Linear", "description": "Issues.",
                    "kind": "Plugin", "state": "Installed", "actions": ["Remove"]}]})
            } else {
                return (404, "Not Found", vec![], b"{}".to_vec());
            };
            (200, "OK", vec![("Content-Type".into(), "application/json".into()), ("x-tot-instance".into(), "studio".into())],
                body.to_string().into_bytes())
        });
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| {
            s.surfaces.client = DesktopClient::new(&origin, "studio", "", None, None).unwrap();
            s.surfaces.app_connections_data = None;
            s.surfaces.plugins_data = None;
        });
        let loads = || {
            let requests = requests.lock().unwrap();
            let count = |path: &str| requests.iter().filter(|req| req.path.starts_with(path)).count();
            (count("/api/app-connections"), count("/api/provider-plugins"))
        };
        let finish = |rt: &mut Runtime<State>| {
            let start = std::time::Instant::now();
            while rt.state.surfaces.apps_load.is_pending() || rt.state.surfaces.plugins_load.is_pending() {
                assert!(start.elapsed().as_secs() < 5, "the panel never loaded");
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            rt.update(|s, _| { s.surfaces.poll(0.); });
            settle(rt);
        };
        // Which panel the page really shows: its rows and what Refresh reloads.
        let check = |rt: &Runtime<State>, mcp: bool, step: &str| {
            let at = format!("{step} at {} (click: {click})", size.0);
            assert_eq!(rt.state.surfaces.settings_tab, SettingsTab::Apps, "{at}");
            assert_eq!(shown(rt, "app-conn-row-docs"), mcp, "{at}: MCP rows");
            assert_eq!(shown(rt, "plugin-row-linear"), !mcp, "{at}: provider rows");
            let refresh = rt.elements().into_iter().find(|e| !e.exiting && e.key.as_deref() == Some("apps-refresh")).unwrap();
            assert_eq!(refresh.label.as_deref(), Some(if mcp { "Refresh MCP servers" } else { "Refresh provider extensions" }), "{at}");
        };

        search_for(&mut rt, MCP.0, MCP.1, click);
        finish(&mut rt);
        check(&rt, true, "first MCP");
        assert_eq!(rt.presented_focus_key(), Some(MCP.1));
        assert_eq!(loads(), (1, 0));

        search_for(&mut rt, PROVIDER.0, PROVIDER.1, click);
        finish(&mut rt);
        check(&rt, false, "back to providers");
        assert_eq!(rt.presented_focus_key(), Some(PROVIDER.1));
        assert_eq!(loads(), (1, 1));

        search_for(&mut rt, MCP.0, MCP.1, click);
        finish(&mut rt);
        check(&rt, true, "MCP again");
        assert_eq!(loads(), (2, 1));

        // While a save runs the page's own tabs are off, so their results are too.
        let (release, wait) = std::sync::mpsc::channel::<()>();
        rt.update(|s, _| s.surfaces.mutation.request((), move |_| {
            let _ = wait.recv();
            Err("Stopped".into())
        }));
        search_for(&mut rt, PROVIDER.0, PROVIDER.1, click);
        assert!(shown(&rt, "settings-result-apps-subtab-provider"), "the result stays in place");
        assert_eq!(rt.state.surfaces.apps_subtab, AppsSubTab::DirectConnections);
        assert!(rt.state.surfaces.mutation.is_pending());
        assert_eq!(loads(), (2, 1), "nothing loads while a save runs");
        release.send(()).unwrap();
        let start = std::time::Instant::now();
        while rt.state.surfaces.mutation.is_pending() {
            assert!(start.elapsed().as_secs() < 5);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        rt.update(|s, _| { s.surfaces.poll(0.); });
        settle(&mut rt);
        search_for(&mut rt, PROVIDER.0, PROVIDER.1, click);
        finish(&mut rt);
        check(&rt, false, "after the save");
        assert_eq!(loads(), (2, 2));
    }
}

#[test]
fn search_leaves_a_project_page_but_keeps_unfinished_work() {
    // Every project setting from a clean project page, then each kind of unfinished work.
    for size in [(1360., 860.), (390., 844.)] {
        for (label, key) in [("Add project", "projects-browse"), ("Group repositories", "projects-group"),
            ("Import from T3 Code", "projects-import-endpoint")] {
            // One target covers every kind of work; the others share its route.
            let works = if key == "projects-browse" { &["", "title", "icon", "action", "command", "storage", "removal"][..] } else { &["", "title"] };
            for &work in works {
                let at = format!("{label}, {work:?} at {}", size.0);
                let mut rt = open(size, true, FULL_CONTROL_SCOPES);
                rt.update(|s, _| {
                    let s = &mut s.surfaces;
                    s.settings_tab = SettingsTab::Projects;
                    s.project_detail = Some("field".into());
                    s.apply_project_profile(from_value(json!({"projectId": "field", "title": "Field Notes", "icon": "",
                        "checkout": "worktree", "pull": true, "revision": "1", "actions": []})).unwrap(), None);
                    match work {
                        "title" => s.profile_title = rune::TextEdit::new("Draft"),
                        "icon" => s.profile_icon = rune::TextEdit::new("Draft"),
                        "action" => s.action_name = rune::TextEdit::new("Draft"),
                        "command" => s.action_command = rune::TextEdit::new("Draft"),
                        "storage" => {
                            s.storage_report = read(json!({"projectId": "field", "entries": [
                                {"path": "/w/one", "threadTitle": "One", "reason": "Finished", "eligible": true}]}));
                            s.storage_selection.insert("/w/one".into());
                        }
                        "removal" => {
                            s.project_inspection = read(json!({"projectId": "field", "title": "Field Notes", "workspaceRoot": "/home/avery/projects/field-notes", "activeWork": 0}));
                            s.project_delete_confirm = rune::TextEdit::new("Draft");
                        }
                        _ => {}
                    }
                });
                settle(&mut rt);
                assert!(!shown(&rt, key), "{at}");
                // The removal dialog is modal, so its keys never reach search; ask for the result directly.
                if work == "removal" {
                    rt.update(|s, tx| super::settings_nav::open_setting(&mut s.surfaces, key, tx));
                } else {
                    search_for(&mut rt, label, key, false);
                }
                rt.update(|s, _| finish_loads(&mut s.surfaces));
                settle(&mut rt);
                let s = &rt.state.surfaces;
                assert!(!s.mutation.is_pending(), "{at}: nothing is saved or removed");
                if work.is_empty() {
                    assert_eq!(s.project_detail, None, "{at}");
                    assert_eq!(rt.presented_focus_key(), Some(key), "{at}");
                    continue;
                }
                assert_eq!(s.project_detail.as_deref(), Some("field"), "{at}");
                assert!(s.settings_notice.as_deref().is_some_and(|note| note.contains("then search again")), "{at}");
                if work == "storage" {
                    assert_eq!(s.storage_selection.len(), 1, "{at}");
                    assert_eq!(rt.presented_focus_key(), Some("storage-remove-selected"), "{at}");
                    continue;
                }
                let (draft, field) = match work {
                    "title" => (&s.profile_title, "project-profile-title"),
                    "icon" => (&s.profile_icon, "project-profile-icon"),
                    "action" => (&s.action_name, "project-action-name"),
                    "command" => (&s.action_command, "project-action-command"),
                    _ => (&s.project_delete_confirm, "project-delete-input-field"),
                };
                assert_eq!(draft.text, "Draft", "{at}");
                assert_eq!(s.project_inspection.is_some(), work == "removal", "{at}");
                assert!(shown(&rt, field), "{at}: {field}");
                assert_eq!(rt.presented_focus_key(), Some(field), "{at}");
            }
        }
    }
}

#[test]
fn search_keeps_an_open_persona_form() {
    for size in [(1360., 860.), (390., 844.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| {
            s.surfaces.persona_form_open = true;
            s.surfaces.persona_name = rune::TextEdit::new("Draft");
        });
        search_for(&mut rt, "New persona", "persona-new", false);
        rt.update(|s, _| finish_loads(&mut s.surfaces));
        settle(&mut rt);
        assert_eq!(rt.presented_focus_key(), Some("persona-name-input"), "{}", size.0);
        assert_eq!(rt.state.surfaces.persona_name.text, "Draft");
    }
}
