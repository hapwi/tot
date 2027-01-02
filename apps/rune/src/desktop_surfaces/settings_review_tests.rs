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

    /// Where the sidebar's rows are, for reviewers who link the pictures together.
    fn note_sidebar(&self, rt: &Runtime<State>, width: u32) {
        let Some((dir, ..)) = &self.0 else { return };
        let rows: Vec<_> = rt.elements().iter().filter(|e| !e.exiting && e.key.as_deref().is_some_and(|key| key.starts_with("settings-tab-")))
            .map(|e| json!({"key": e.key, "label": e.label, "rect": e.rect})).collect();
        std::fs::write(dir.join(format!("{width}-sidebar.json")), serde_json::to_string_pretty(&rows).unwrap()).unwrap();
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
        for (width, height, dark) in [(1360_u32, 860_u32, true), (1100, 1700, false), (900, 700, true), (740, 700, true), (390, 844, false), (320, 640, true)] {
            scope.spawn(move || {
                let mut rt = open((width as f32, height as f32), dark, FULL_CONTROL_SCOPES);
                let mut camera = Camera::new(width, height);
                rt.update(|s, tx| super::settings_nav::focus_search(&mut s.surfaces, tx));
                settle(&mut rt);
                camera.shoot(&mut rt, &format!("{width}-directory"));
                camera.note_sidebar(&rt, width);
                rt.update(|s, tx| {
                    s.surfaces.settings_directory_open = false;
                    if width < 740 { tx.focus_when_shown("settings-directory-toggle", false); }
                });
                for &tab in SettingsTab::ALL {
                    rt.update(|s, tx| {
                        tx.instant();
                        s.surfaces.settings_tab = tab;
                        tx.scroll_to_instant("settings-scroll", 0., 0.);
                    });
                    settle(&mut rt);
                    camera.shoot(&mut rt, &format!("{width}-{tab:?}"));
                    let elements = rt.elements();
                    // What each setting is called, and what its options are, is never cut or squeezed.
                    for label in ["Assistant name", "Color mode", "Theme sync", "Interface font", "Search", "Show", "Topic", "Main conversation",
                        "Workers", "Reasoning", "Provider profile", "Project name", "Private connection", "Update channel"] {
                        for text in elements.iter().filter(|e| !e.exiting && e.role == "text" && e.text.as_deref() == Some(label)) {
                            assert!(!text.text_cut && text.rect[3] < 24., "{width} {tab:?}: {label} is squeezed into {:?}", text.rect);
                        }
                    }
                    let controls: Vec<_> = elements.iter().filter(|e| !e.exiting && !e.inert && e.focusable
                        && e.key.as_deref().is_some_and(|key| !key.starts_with("settings-tab-"))).collect();
                    for (i, a) in controls.iter().enumerate() {
                        for b in &controls[i + 1..] {
                            let (a_rect, b_rect) = (a.rect, b.rect);
                            let within = |a: [f32; 4], b: [f32; 4]| a[0] >= b[0] - 1. && a[1] >= b[1] - 1.
                                && a[0] + a[2] <= b[0] + b[2] + 1. && a[1] + a[3] <= b[1] + b[3] + 1.;
                            let clear = a_rect[0] + a_rect[2] <= b_rect[0] + 0.5 || b_rect[0] + b_rect[2] <= a_rect[0] + 0.5
                                || a_rect[1] + a_rect[3] <= b_rect[1] + 0.5 || b_rect[1] + b_rect[3] <= a_rect[1] + 0.5;
                            assert!(clear || within(a_rect, b_rect) || within(b_rect, a_rect)
                                || a.visible[3] <= 0. || b.visible[3] <= 0. || [a, b].iter().any(|e| e.visible != e.rect),
                                "{width} {tab:?}: {:?} overlaps {:?}", a.key, b.key);
                        }
                    }
                    let frame = elements.iter().find(|e| e.key.as_deref() == Some("settings-workspace")).unwrap().rect;
                    for e in elements.iter().filter(|e| !e.exiting && !e.inert
                        && matches!(e.role, "button" | "switch" | "radio" | "textbox" | "link" | "tab" | "option")) {
                        assert!(e.rect[0] >= frame[0] && e.rect[0] + e.rect[2] <= frame[0] + frame[2] + 1.,
                            "{width} {tab:?}: {:?} leaves the page at {:?}", e.key, e.rect);
                        assert!(e.label.as_deref().is_some_and(|label| !label.trim().is_empty()),
                            "{width} {tab:?}: {:?} has no name", e.key);
                    }
                }
                for shot in ["search", "mcp", "project", "pairing", "edit", "saved", "provider", "persona", "forget", "error"] {
                    rt.update(|s, tx| {
                        tx.instant();
                        let s = &mut s.surfaces;
                        s.settings_notice = None;
                        match shot {
                            "search" => {
                                s.settings_tab = SettingsTab::Providers;
                                s.settings_search = rune::TextEdit::new("model");
                                tx.focus("settings-search", true);
                            }
                            "mcp" => {
                                s.settings_search = rune::TextEdit::new("");
                                tx.focus(if width < 740 { "settings-directory-toggle" } else { "settings-tab-apps" }, false);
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
                                s.pairing_panel_open = false;
                                s.settings_tab = SettingsTab::General;
                                s.owner_name_edit = rune::TextEdit::new("Avery Lee");
                                tx.focus("settings-owner-name", false);
                            }
                            "saved" => {
                                s.owner_name_saved = Some(s.owner_name_edit.text.clone());
                                s.settings_notice = Some("Saved your name.".into());
                            }
                            "provider" => {
                                s.settings_tab = SettingsTab::Providers;
                                s.provider_editing_id = Some("claudeAgent".into());
                                s.provider_edit_name = rune::TextEdit::new("Claude");
                            }
                            "persona" => {
                                s.settings_tab = SettingsTab::Personas;
                                s.persona_form_open = true;
                            }
                            "forget" => {
                                s.settings_tab = SettingsTab::Memory;
                                s.memory_confirm_forget_id = s.memory_data.as_ref().map(|data| data.entries[0].stable_id());
                            }
                            "error" => {
                                s.settings_tab = SettingsTab::Appearance;
                                s.settings_error = Some("The host didn’t accept the change. Check the connection, then try again.".into());
                            }
                            _ => {
                                s.settings_tab = SettingsTab::HostDevices;
                                s.pairing_panel_open = true;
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
                rt.update(|s, _| s.surfaces.hosting_here = true);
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
fn the_sidebar_lists_every_page_and_keeps_the_keyboard_in_sight() {
    use rune::{Key, KeyEvent, Mods};
    for size in [(1360., 860.), (900., 700.), (390., 844.), (320., 560.)] {
        let narrow = size.0 < 700.;
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        let key = |rt: &mut Runtime<State>, key: Key| {
            rt.key(KeyEvent { mods: Mods { cmd: matches!(key, Key::Command(_)), ..Mods::default() }, key });
            settle(rt);
        };
        let rows = |rt: &Runtime<State>| rt.elements().iter()
            .filter(|e| !e.exiting && e.key.as_deref().is_some_and(|key| key.starts_with("settings-tab-"))).count();
        let all = SettingsTab::ALL.len();
        if narrow {
            // One button on the left opens it, with the search field ready.
            assert_eq!((rows(&rt), rt.presented_focus_key()), (0, Some("settings-directory-toggle")), "{size:?}");
            key(&mut rt, Key::Enter);
        } else {
            rt.update(|_, tx| tx.focus("settings-search", true));
            settle(&mut rt);
        }
        assert_eq!((rows(&rt), rt.presented_focus_key()), (all, Some("settings-search")), "{size:?}");

        // Tab goes to the pages first, and in a drawer never to the page behind it.
        let mut reached = Vec::new();
        for _ in 0..all + 7 {
            key(&mut rt, Key::Tab);
            let elements = rt.elements();
            let on = elements.iter().find(|e| e.focused && !e.exiting).unwrap_or_else(|| panic!("{size:?}: focus is lost after {reached:?}"));
            let name = on.key.clone().unwrap_or_default();
            assert!(on.visible[2] >= on.rect[2] - 1. && on.visible[3] >= on.rect[3] - 1., "{size:?}: {name} is out of sight");
            if narrow {
                let drawer = elements.iter().find(|e| e.key.as_deref() == Some("settings-nav-sidebar")).unwrap().rect;
                assert!(on.rect[0] >= drawer[0] && on.rect[0] + on.rect[2] <= drawer[0] + drawer[2] + 0.5, "{size:?}: {name} is behind the drawer");
            }
            reached.push(name);
        }
        let pages: Vec<_> = SettingsTab::ALL.iter().map(|tab| tab.key()).collect();
        assert!(pages.iter().all(|page| reached[..all].iter().any(|key| key == page)), "{size:?}: {reached:?}");

        // Erasing a query puts the pages back.
        key(&mut rt, Key::Command('k'));
        key(&mut rt, Key::Text("f".into()));
        assert_eq!(rows(&rt), 0, "{size:?}: results take the pages' place");
        key(&mut rt, Key::Escape);
        assert_eq!((rows(&rt), rt.presented_focus_key()), (all, Some("settings-search")), "{size:?}: Escape clears the search first");
        if narrow {
            key(&mut rt, Key::Escape);
            assert_eq!((rows(&rt), rt.presented_focus_key()), (0, Some("settings-directory-toggle")), "{size:?}: then the drawer");
            key(&mut rt, Key::Command('k'));
            assert_eq!((rows(&rt), rt.presented_focus_key()), (all, Some("settings-search")), "{size:?}");
        }
        assert!(rt.state.surfaces.is_open());
        rt.update(|_, tx| tx.scroll_into_view_in("settings-nav-scroll", "settings-tab-updates"));
        settle(&mut rt);
        crate::tests::press(&mut rt, "settings-tab-updates");
        settle(&mut rt);
        assert_eq!((rt.state.surfaces.settings_tab, rows(&rt)), (SettingsTab::Updates, if narrow { 0 } else { all }), "{size:?}");
        key(&mut rt, Key::Escape);
        assert!(!rt.state.surfaces.is_open(), "{size:?}");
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
fn page_names_show_whole_in_the_sidebar_and_title() {
    for width in [320., 360., 390., 640., 900., 1360.] {
        let mut rt = open((width, 700.), true, FULL_CONTROL_SCOPES);
        for &tab in SettingsTab::ALL {
            rt.update(|s, _| { s.surfaces.settings_tab = tab; s.surfaces.settings_directory_open = false; });
            settle(&mut rt);
            let title = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("settings-title")).unwrap();
            assert!(title.text.as_deref() == Some(tab.label()) && !title.text_cut, "{width}px: {:?}", title.text);
        }
        rt.update(|s, _| s.surfaces.settings_directory_open = true);
        settle(&mut rt);
        let elements = rt.elements();
        for name in ["Personal", "Agents", "Tools", "Workspace", "System"].into_iter().chain(SettingsTab::ALL.iter().map(|tab| tab.label())) {
            let text: Vec<_> = elements.iter().filter(|e| e.text.as_deref() == Some(name)).collect();
            assert!(!text.is_empty() && text.iter().all(|e| !e.text_cut), "{width}px: {name} is cut");
        }
    }
}

type Places = Vec<(String, [f32; 4])>;

/// Where everything in Settings is: controls and rows by key, words by what they say.
fn places(rt: &Runtime<State>) -> Places {
    rt.elements().into_iter().filter(|e| !e.exiting)
        // A long draft scrolls inside its box; the part that shows is what has a place.
        .map(|e| (if e.key.as_deref() == Some("settings-instructions") { e.visible } else { e.rect }, e))
        .filter_map(|(rect, e)| Some((e.key.or_else(|| e.text.map(|text| format!("“{text}”")))?, rect)))
        .filter(|(key, _)| !key.starts_with("settings-status") && !key.starts_with("settings-alert"))
        .collect()
}

/// Everything in `before` is still there, where it was.
#[track_caller]
fn assert_still(before: &Places, rt: &Runtime<State>, at: &str) {
    let now = places(rt);
    for (key, rect) in before {
        let same: Vec<_> = now.iter().filter(|(name, _)| name == key).map(|(_, place)| place).collect();
        // Words may change where they stand; what follows them is checked by its own place.
        assert!(!same.is_empty() || key.starts_with('“'), "{at}: {key} went away");
        assert!(same.is_empty() || same.iter().any(|place| rect.iter().zip(**place).all(|(a, b)| (a - b).abs() < 0.6)),
            "{at}: {key} moved from {rect:?} to {same:?}");
    }
}

/// What went wrong is on screen in full, and spoken.
#[track_caller]
fn assert_error_reads(rt: &Runtime<State>, message: &str, at: &str) {
    let elements = rt.elements();
    let error = elements.iter().find(|e| !e.exiting && e.key.as_deref() == Some("settings-alert-text")).unwrap_or_else(|| panic!("{at}: no error"));
    assert_eq!((error.role, error.text.as_deref()), ("alert", Some(message)), "{at}");
    assert!(!error.text_cut && !error.inert && error.visible == error.rect, "{at}: {error:?}");
}

const LONG_ERROR: &str = "Couldn’t save to studio. The host closed the connection before it answered. Check that Tot is running there, then try again.";

/// The dialog, the window with a sidebar at its most and least room, and phones' widths.
const SIZES: [(f32, f32); 4] = [(1360., 860.), (900., 700.), (740., 700.), (390., 844.)];

#[test]
fn switching_pages_moves_nothing_around_them() {
    std::thread::scope(|scope| for size in SIZES { scope.spawn(move || {
        let narrow = size.0 < 700.;
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        // The frame every page shares: the title and Close, and the whole sidebar where there is room.
        let frame = |rt: &Runtime<State>| -> std::collections::BTreeMap<String, [f32; 4]> {
            rt.elements().into_iter().filter(|e| !e.exiting).filter_map(|e| {
                let key = e.key?;
                let shared = ["settings-title", "settings-close", "settings-scroll", "settings-nav-sidebar", "settings-search-box",
                    "settings-directory-toggle", "settings-header", "settings-nav-narrow"].contains(&key.as_str());
                // Titles differ in length only.
                let rect = if key == "settings-title" { [e.rect[0], e.rect[1], 0., e.rect[3]] } else { e.rect };
                (shared || key.starts_with("settings-tab-")).then_some((key, rect))
            }).collect()
        };
        let mut start = None;
        for &tab in SettingsTab::ALL.iter().rev() {
            if narrow {
                crate::tests::press(&mut rt, "settings-directory-toggle");
                settle(&mut rt);
            }
            for &page in SettingsTab::ALL {
                let row = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(page.key())).unwrap();
                assert_eq!(row.visible, row.rect, "{size:?}: {page:?} is in reach without scrolling");
            }
            crate::tests::press(&mut rt, tab.key());
            // From the first frame, not only once things settle.
            for step in 0..12 {
                let at = format!("{tab:?} at {size:?}, frame {step}");
                assert!(!rt.elements().iter().any(|e| e.exiting), "{at}: the last page is gone at once");
                let now = frame(&rt);
                assert_eq!(now.keys().filter(|key| key.starts_with("settings-tab-")).count(), if narrow { 0 } else { SettingsTab::ALL.len() }, "{at}");
                let first = start.get_or_insert_with(|| now.clone());
                assert_eq!(first.keys().collect::<Vec<_>>(), now.keys().collect::<Vec<_>>(), "{at}");
                for (key, rect) in first.iter() {
                    assert!(rect.iter().zip(now[key]).all(|(a, b)| (a - b).abs() < 0.1), "{at}: {key} moved from {rect:?} to {:?}", now[key]);
                    if let Some((shown, alpha)) = rt.presented(key) {
                        assert!(alpha == 1. && (shown[0] - rect[0]).abs() < 0.1 && (shown[1] - rect[1]).abs() < 0.1, "{at}: {key} is drawn at {shown:?}");
                    }
                }
                rt.frame(1. / 60.);
            }
            assert_eq!(rt.state.surfaces.settings_tab, tab);
            rt.update(|s, _| finish_loads(&mut s.surfaces));
            settle(&mut rt);
        }
    }); });
}

#[test]
fn names_and_instructions_stay_put_from_the_first_key_to_the_answer() {
    use rune::{Key, KeyEvent, Mods};
    std::thread::scope(|scope| for size in SIZES.into_iter().chain([(800., 700.), (320., 640.)]) { scope.spawn(move || {
        let refuse = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let refusing = refuse.clone();
        // The host answers a save only once the test has seen it under way.
        let (answer, answers) = std::sync::mpsc::channel::<()>();
        let answers = std::sync::Mutex::new(answers);
        let (origin, _) = self_update_tests::spawn_http_server(move |req| {
            let headers = vec![("Content-Type".into(), "application/json".into()), ("x-tot-instance".into(), "studio".into())];
            if req.path == "/api/profile/name" { let _ = answers.lock().unwrap().recv_timeout(std::time::Duration::from_secs(5)); }
            if refusing.load(std::sync::atomic::Ordering::SeqCst) {
                (500, "Error", headers, json!({"error": LONG_ERROR}).to_string().into_bytes())
            } else if req.path == "/api/profile/name" {
                (200, "OK", headers, br#"{"name":"Avery Lee"}"#.to_vec())
            } else {
                (404, "Not Found", headers, b"{}".to_vec())
            }
        });
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| s.surfaces.client = DesktopClient::new(&origin, "studio", "", None, None).unwrap());
        settle(&mut rt);
        let idle = places(&rt);
        assert!(["settings-owner-name", "settings-nickname", "settings-detailed-replies", "settings-instructions",
            "“Assistant name”", "“Replies”", "“Custom instructions”"].iter().all(|key| idle.iter().any(|(name, _)| name == key)), "{size:?}: {idle:?}");
        for words in ["Assistant name", "What you call Tot.", "Your name", "How Tot addresses you."] {
            let label = rt.elements().into_iter().find(|e| e.text.as_deref() == Some(words)).unwrap();
            assert!(!label.text_cut && label.rect[3] < 24., "{size:?}: {words} takes one full line: {:?}", label.rect);
        }
        let text = |rt: &mut Runtime<State>, text: &str| {
            rt.key(KeyEvent { key: Key::Text(text.into()), mods: Mods::default() });
            rt.frame(1. / 60.);
        };
        let wait = |rt: &mut Runtime<State>, at: &str| {
            rt.frame(1. / 60.);
            assert_still(&idle, rt, at);
            answer.send(()).unwrap();
            let start = std::time::Instant::now();
            while rt.state.surfaces.owner_save.is_pending() {
                assert!(start.elapsed().as_secs() < 5, "{at}");
                std::thread::sleep(std::time::Duration::from_millis(5));
                rt.frame(1. / 60.);
                assert_still(&idle, rt, at);
            }
            rt.update(|s, _| { s.surfaces.poll(0.); });
            rt.frame(1. / 60.);
        };

        for (field, save, cancel) in [("settings-owner-name", "settings-save-owner-name", "settings-cancel-owner-name"),
            ("settings-nickname", "settings-save-nickname", "settings-cancel-nickname")] {
            crate::tests::press(&mut rt, field);
            assert_still(&idle, &rt, &format!("{field} focused at {size:?}"));
            rt.update(|s, _| s.surfaces.settings_notice = Some("Saved to host.".into()));
            text(&mut rt, "x");
            assert!(rt.state.surfaces.settings_notice.is_none(), "a fresh edit must not look saved");
            assert!(shown(&rt, save) && shown(&rt, cancel), "{field} at {size:?}");
            assert_still(&idle, &rt, &format!("{field} edited at {size:?}"));
            text(&mut rt, &"y".repeat(81));
            assert_still(&idle, &rt, &format!("{field} too long at {size:?}"));
            let note = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(&format!("{field}-note"))).unwrap();
            assert!(note.text.as_deref().is_some_and(|text| text.starts_with("Enter 1–")) && !note.text_cut, "{field} at {size:?}: {:?}", note.text);
            for words in ["Assistant name", "Your name"] {
                assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(words) && !e.text_cut), "{size:?}: {words} is cut while editing");
            }
            crate::tests::press(&mut rt, cancel);
            settle(&mut rt);
            assert!(!shown(&rt, save));
            assert_still(&idle, &rt, &format!("{field} cancelled at {size:?}"));
        }

        // Saved, then refused: the answer never lands between the rows.
        rt.update(|s, _| s.surfaces.owner_name_edit = rune::TextEdit::new("Avery Lee"));
        settle(&mut rt);
        crate::tests::press(&mut rt, "settings-save-owner-name");
        assert!(rt.state.surfaces.owner_save.is_pending());
        wait(&mut rt, &format!("saving at {size:?}"));
        assert_still(&idle, &rt, &format!("saved at {size:?}"));
        let status = rt.elements().into_iter().find(|e| e.text.as_deref() == Some("Saved your name.")).unwrap_or_else(|| panic!("{size:?}"));
        assert!(status.role == "status" && !status.text_cut && status.visible == status.rect, "{size:?}: {status:?}");

        refuse.store(true, std::sync::atomic::Ordering::SeqCst);
        rt.update(|s, _| s.surfaces.owner_name_edit = rune::TextEdit::new("Avery L"));
        settle(&mut rt);
        crate::tests::press(&mut rt, "settings-save-owner-name");
        wait(&mut rt, &format!("saving again at {size:?}"));
        assert_still(&idle, &rt, &format!("refused at {size:?}"));
        assert_eq!(rt.state.surfaces.owner_name_edit.text, "Avery L", "the draft is kept");
        let error = rt.state.surfaces.settings_error.clone().unwrap();
        assert_error_reads(&rt, &error, &format!("{size:?}"));
        crate::tests::press(&mut rt, "settings-alert-dismiss");
        assert!(rt.state.surfaces.settings_error.is_none() && !shown(&rt, "settings-alert"));
        assert_still(&idle, &rt, &format!("dismissed at {size:?}"));

        // The whole box takes a press, not only its first line.
        let footer = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("settings-cancel-instructions")).unwrap().rect;
        let field = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("settings-instructions")).unwrap().rect;
        if footer[1] < size.1 {
            rt.pointer_down(field[0] + field[2] / 2., footer[1] - 24.);
            rt.pointer_up(field[0] + field[2] / 2., footer[1] - 24.);
            settle(&mut rt);
            assert_eq!(rt.presented_focus_key(), Some("settings-instructions"), "{size:?}");
        }
        for draft in ["Short.".to_owned(), "A line of its own.\n".repeat(40), "x".repeat(6001)] {
            rt.update(|s, _| s.surfaces.instructions_edit = rune::TextEdit::new(&draft));
            settle(&mut rt);
            assert_still(&idle, &rt, &format!("instructions of {} at {size:?}", draft.len()));
        }
    }); });
}

/// Holds every read and change open until the returned senders drop.
fn hold_requests(s: &mut DesktopSurfacesState) -> Vec<std::sync::mpsc::Sender<()>> {
    let mut held = Vec::new();
    macro_rules! hold {
        ($($request:ident),*) => {$({
            let (release, wait) = std::sync::mpsc::channel::<()>();
            s.$request.request((), move |_| { let _ = wait.recv(); Err("Stopped".into()) });
            held.push(release);
        })*};
    }
    hold!(mutation, memory_load, projects_load, personas_load, routines_load, providers_load, lead_model_load, plugins_load, apps_load, host_devices_load);
    held
}

#[test]
fn dismissing_a_notice_only_clears_the_message_on_screen() {
    let mut rt = open((900., 700.), true, FULL_CONTROL_SCOPES);
    let update = "A newer version is available. Review it before installing.";
    rt.update(|s, _| {
        s.surfaces.fleet.feedback = Some(update.into());
        s.surfaces.settings_notice = Some(LONG_ERROR.into());
    });
    settle(&mut rt);
    crate::tests::press(&mut rt, "settings-alert-dismiss");
    assert!(rt.state.surfaces.settings_notice.is_none());
    assert_eq!(rt.state.surfaces.fleet.feedback.as_deref(), Some(update));

    rt.update(|s, _| s.surfaces.settings_tab = SettingsTab::Updates);
    settle(&mut rt);
    assert_error_reads(&rt, update, "Updates");
    crate::tests::press(&mut rt, "settings-alert-dismiss");
    assert!(rt.state.surfaces.fleet.feedback.is_none());
}

#[test]
fn loading_saving_and_answers_leave_every_page_in_place() {
    std::thread::scope(|scope| for size in SIZES {
        scope.spawn(move || for &tab in SettingsTab::ALL {
            let mut rt = open(size, true, FULL_CONTROL_SCOPES);
            rt.update(|s, _| { s.surfaces.settings_tab = tab; finish_loads(&mut s.surfaces); });
            settle(&mut rt);
            let idle = places(&rt);
            let controls: Places = idle.iter().filter(|(key, _)| !key.starts_with('“')).cloned().collect();
            let mut check = |state: &str, change: &dyn Fn(&mut DesktopSurfacesState)| {
                rt.update(|s, _| change(&mut s.surfaces));
                let at = format!("{tab:?} {state} at {size:?}");
                // Controls hold still on every frame; a changed label settles inside its button.
                for _ in 0..3 {
                    rt.frame(1. / 60.);
                    assert_still(&controls, &rt, &at);
                }
                settle(&mut rt);
                assert_still(&idle, &rt, &at);
                if state.contains("error") { assert_error_reads(&rt, LONG_ERROR, &at); }
            };
            let held = std::cell::RefCell::new(Vec::new());
            check("busy", &|s| { *held.borrow_mut() = hold_requests(s); s.settings_notice = Some("Saving…".into()); });
            check("done", &|s| {
                held.borrow_mut().clear();
                s.mutation = Latest::default();
                finish_loads(s);
                s.settings_notice = Some("Saved to host.".into());
            });
            check("a long note", &|s| s.settings_notice = Some(LONG_ERROR.into()));
            check("an error", &|s| { s.settings_notice = None; s.settings_error = Some(LONG_ERROR.into()); });
            check("clear", &|s| s.settings_error = None);
        });
    });
}

#[test]
fn editors_and_questions_open_over_a_page_that_stays_put() {
    use rune::{Key, KeyEvent, Mods};
    type Open = fn(&mut DesktopSurfacesState);
    /// The page, how it opens, and the control the keyboard returns to.
    const SHEETS: &[(SettingsTab, Open, &str)] = &[
        (SettingsTab::Memory, |s| { let entry = s.memory_data.as_ref().unwrap().entries[0].clone(); s.begin_memory_edit(entry.stable_id(), entry.value); }, "memory-edit-m1"),
        (SettingsTab::Memory, |s| s.memory_confirm_forget_id = Some("m1".into()), "memory-forget-m1"),
        (SettingsTab::Providers, |s| { let row = s.providers_data.as_ref().unwrap().providers[1].clone(); s.toggle_provider_edit(row); }, "provider-configure-claudeAgent"),
        (SettingsTab::Personas, |s| s.persona_form_open = true, "persona-new"),
        (SettingsTab::Personas, |s| { let persona = s.personas_data.as_ref().unwrap().personas[0].clone(); s.load_persona_for_edit(persona); }, "persona-edit-triage"),
        (SettingsTab::Personas, |s| s.persona_confirm_delete_id = Some("triage".into()), "persona-delete-triage"),
        (SettingsTab::Routines, |s| { let routine = s.routines_data.as_ref().unwrap().routines[0].clone(); s.begin_routine_edit(routine); }, "routine-edit-r1"),
        (SettingsTab::Routines, |s| s.routine_confirm_delete_id = Some("r2".into()), "routine-delete-r2"),
        (SettingsTab::Projects, |s| s.group_members = Some(Default::default()), "projects-group"),
        (SettingsTab::HostDevices, |s| s.pairing_panel_open = true, "pair-device-toggle"),
        (SettingsTab::HostDevices, |s| s.device_confirm_revoke_id = Some("d2".into()), "device-revoke-d2"),
        (SettingsTab::HostDevices, |s| s.host_link_confirm_remove_id = Some("h2".into()), "host-link-remove-h2"),
    ];
    std::thread::scope(|scope| for size in SIZES {
        scope.spawn(move || for &(tab, reveal, back) in SHEETS {
            let at = format!("{back} at {size:?}");
            let mut rt = open(size, true, FULL_CONTROL_SCOPES);
            rt.update(|s, _| { s.surfaces.settings_tab = tab; finish_loads(&mut s.surfaces); });
            settle(&mut rt);
            rt.update(|_, tx| tx.scroll_center_in_instant("settings-scroll", back));
            settle(&mut rt);
            rt.update(|_, tx| tx.focus(back, true));
            settle(&mut rt);
            assert_eq!(rt.presented_focus_key(), Some(back), "{at}");
            let idle = places(&rt);
            rt.update(|s, _| reveal(&mut s.surfaces));
            for _ in 0..3 {
                rt.frame(1. / 60.);
                assert_still(&idle, &rt, &format!("{at}, open"));
            }
            settle(&mut rt);
            let inside = |rt: &Runtime<State>, what: &str| {
                let elements = rt.elements();
                let rect = |key: &str| elements.iter().find(|e| !e.exiting && e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{at}: no {key}")).rect;
                let (sheet, page) = (rect("settings-sheet"), rect("settings-page"));
                let holds = |outer: [f32; 4], inner: [f32; 4]| inner[0] >= outer[0] - 0.5 && inner[1] >= outer[1] - 0.5
                    && inner[0] + inner[2] <= outer[0] + outer[2] + 0.5 && inner[1] + inner[3] <= outer[1] + outer[3] + 0.5;
                assert!(holds(page, sheet), "{at}: {what} runs out of the page: {sheet:?} in {page:?}");
                let on = elements.iter().find(|e| e.focused && !e.exiting).unwrap_or_else(|| panic!("{at}: {what} has no focus"));
                assert!(holds(sheet, on.rect), "{at}: {what} leaves the keyboard on {:?}", on.key);
            };
            inside(&rt, "the sheet");
            // A refusal shows in the sheet itself, over nothing.
            rt.update(|s, _| s.surfaces.settings_error = Some(LONG_ERROR.into()));
            settle(&mut rt);
            assert_still(&idle, &rt, &format!("{at}, refused"));
            assert_error_reads(&rt, LONG_ERROR, &at);
            inside(&rt, "the refused sheet");
            rt.update(|s, _| s.surfaces.settings_error = None);
            settle(&mut rt);
            rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
            settle(&mut rt);
            assert!(rt.state.surfaces.is_open() && !shown(&rt, "settings-sheet"), "{at}: Escape closes the sheet, not Settings");
            assert_eq!(rt.presented_focus_key(), Some(back), "{at}");
            assert_still(&idle, &rt, &format!("{at}, closed"));
        });
    });
}

#[test]
fn escape_cancels_only_the_focused_name_before_dismissing_settings() {
    use rune::{Key, KeyEvent, Mods};
    for size in [(1360., 860.), (900., 700.), (390., 844.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| s.surfaces.instructions_edit = TextEdit::new("Unrelated draft"));
        settle(&mut rt);
        for key in ["settings-owner-name", "settings-nickname"] {
            crate::tests::press(&mut rt, key);
            rt.key(KeyEvent { key: Key::Text("x".into()), mods: Mods::default() });
            settle(&mut rt);
            let s = &rt.state.surfaces;
            assert!(s.owner_name_edit.text != "Avery" || s.nickname_edit.text != "Tot");
            rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
            settle(&mut rt);
            let s = &rt.state.surfaces;
            assert!(s.is_open(), "Escape closed Settings at {size:?} in {key}");
            assert_eq!(s.owner_name_edit.text, "Avery");
            assert_eq!(s.nickname_edit.text, "Tot");
            assert_eq!(s.instructions_edit.text, "Unrelated draft");
            assert!(!s.owner_save.is_pending() && s.prefs_queue.is_empty());
        }
        rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
        settle(&mut rt);
        assert!(!rt.state.surfaces.is_open(), "Escape on a clean name at {size:?}");
    }
}

#[test]
fn escape_and_search_never_drop_an_unsaved_editor() {
    use rune::{Key, KeyEvent, Mods};
    for size in [(1360., 860.), (390., 844.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| {
            let s = &mut s.surfaces;
            s.settings_tab = SettingsTab::Personas;
            let persona = s.personas_data.as_ref().unwrap().personas[0].clone();
            s.load_persona_for_edit(persona);
            s.persona_instructions = rune::TextEdit::new("Draft");
        });
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Escape, mods: Mods::default() });
        settle(&mut rt);
        assert!(rt.state.surfaces.is_open() && shown(&rt, "settings-sheet"), "{size:?}");
        assert_eq!(rt.state.surfaces.settings_notice.as_deref(), Some("Save or cancel first."));
        assert_eq!(rt.state.surfaces.persona_instructions.text, "Draft");

        // A control the editor covers can't take the keyboard, so the editor keeps it.
        rt.update(|s, _| {
            let s = &mut s.surfaces;
            s.reset_persona_form();
            s.settings_tab = SettingsTab::Providers;
            let row = s.providers_data.as_ref().unwrap().providers[1].clone();
            s.toggle_provider_edit(row);
            s.provider_edit_name = rune::TextEdit::new("Draft");
        });
        settle(&mut rt);
        search_for(&mut rt, "Worker model", "worker-model-picker-toggle", false);
        rt.update(|s, _| finish_loads(&mut s.surfaces));
        settle(&mut rt);
        assert_eq!(rt.presented_focus_key(), Some("provider-edit-name-claudeAgent"), "{size:?}");
        assert_eq!(rt.state.surfaces.provider_edit_name.text, "Draft");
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
                json!({"connections": [{"id": "docs", "name": "Docs search", "status": "connected", "detail": "https://docs.example/mcp",
                    "allowedThreadIds": ["here"], "configurationEnabled": true}],
                    "discovered": [], "sessions": [
                        {"environmentId": "env", "threadId": "here", "providerInstanceId": "codex", "title": "Design", "supported": true},
                        {"environmentId": "env", "threadId": "elsewhere", "providerInstanceId": "codex", "title": "Operations", "supported": true}
                    ]})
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
            assert_eq!(shown(rt, "app-grant-docs-here"), mcp, "{at}: current project");
            assert!(!shown(rt, "app-grant-docs-elsewhere"), "{at}: hidden project");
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

/// Every width Settings lays out differently, down to the narrowest.
const ALL_SIZES: [(f32, f32); 6] = [(1360., 860.), (900., 700.), (800., 700.), (740., 700.), (390., 844.), (320., 640.)];

/// The page's own rows, without what a state adds or takes away on purpose.
fn page_places(rt: &Runtime<State>, except: &[&str]) -> Places {
    places(rt).into_iter().filter(|(key, _)| !except.contains(&key.as_str())).collect()
}

fn element(rt: &Runtime<State>, key: &str) -> rune::ElementInfo {
    rt.elements().into_iter().find(|e| !e.exiting && e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("no {key}"))
}

/// The named controls stay inside the page and off each other.
#[track_caller]
fn assert_apart(rt: &Runtime<State>, at: &str) {
    let page = element(rt, "settings-page").rect;
    let controls: Vec<_> = rt.elements().into_iter().filter(|e| !e.exiting && !e.inert && matches!(e.role, "button" | "textbox" | "radio" | "switch")
        && e.visible[2] > 0. && e.visible[3] > 0. && e.rect[1] >= page[1] && e.rect[0] >= page[0]).collect();
    for (i, a) in controls.iter().enumerate() {
        assert!(a.rect[0] + a.rect[2] <= page[0] + page[2] + 0.5, "{at}: {:?} runs out of the page", a.key);
        for b in &controls[i + 1..] {
            let apart = a.rect[0] + a.rect[2] <= b.rect[0] + 0.5 || b.rect[0] + b.rect[2] <= a.rect[0] + 0.5
                || a.rect[1] + a.rect[3] <= b.rect[1] + 0.5 || b.rect[1] + b.rect[3] <= a.rect[1] + 0.5;
            assert!(apart, "{at}: {:?} {:?} is on {:?} {:?}", a.key, a.rect, b.key, b.rect);
        }
    }
}

fn offer_updates(s: &mut DesktopSurfacesState) {
    let host = |instance: &str| json!({"instanceId": instance, "hostName": instance, "backendVersion": "1.14.0",
        "appVersion": "1.14.0", "available": true, "staging": true});
    s.settings_tab = SettingsTab::Updates;
    // Nothing here reaches a real release feed.
    s.client_update_env.test_cdn_origin = Some("http://127.0.0.1:1".into());
    s.updates_data = Some(UpdatesSnapshot {
        host_update: read(host("studio")),
        release_check: Some(Ok(DesktopReleaseCheck { available: true, version: Some("1.15.0".into()), ..Default::default() })),
    });
    s.fleet.peers = vec![fleet::Peer { id: "h2".into(), label: "Workshop".into(), control: true,
        status: read(host("workshop")), version: Some("1.15.0".into()), error: None }];
    s.update_policy = read(json!({"instanceId": "studio", "enabled": true, "available": true}));
    s.client_update_phase = offered_desktop();
}

fn offered_desktop() -> self_update::ClientUpdatePhase {
    self_update::ClientUpdatePhase::Available {
        offer: self_update::ClientUpdateOffer { version: "1.15.0".into(), release_url: String::new(), history: Default::default(),
            snapshot: None, returning_to_stable: false },
        checked_at_ms: 0,
    }
}

#[test]
fn an_update_run_keeps_controls_stable_until_computers_finish() {
    use fleet::StepStatus::{self, *};
    use rune::{Key, KeyEvent, Mods};
    let running = |detail: &str, progress| Running { detail: detail.into(), progress, request_id: None, ambiguous_start: false };
    std::thread::scope(|scope| for size in ALL_SIZES { scope.spawn(move || {
        let mut camera = Camera::new(size.0 as u32, size.1 as u32);
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| { offer_updates(&mut s.surfaces); finish_loads(&mut s.surfaces); });
        settle(&mut rt);
        // The page's one App action gives way to Check for updates in the same place.
        let except = ["client-updates-download", "“Download update”", "“Update available”", "“Version 1.15.0 is available.”", "“3 computers can update.”"];
        let idle: Places = page_places(&rt, &except).into_iter()
            .filter(|(key, _)| !key.ends_with("-installed-version") && !key.starts_with('“')).collect();
        for key in ["updates-channel-stable", "updates-start-host", "update-peer-h2",
            "updates-all", "updates-recovery-toggle"] {
            assert!(idle.iter().any(|(name, _)| name == key), "{size:?}: no {key}");
        }
        assert_apart(&rt, &format!("offered at {size:?}"));
        camera.shoot(&mut rt, &format!("{}-updates-offered", size.0));

        // Reviewed and started for real, by keyboard.
        rt.update(|_, tx| tx.focus("updates-all", true));
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Mods::default() });
        settle(&mut rt);
        assert_eq!(rt.presented_focus_key(), Some("updates-install-cancel"), "{size:?}");
        rt.update(|_, tx| tx.focus("updates-install-confirm", true));
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
        rt.frame(1. / 60.);
        assert!(rt.state.surfaces.fleet.run.is_some(), "{size:?}");
        settle(&mut rt);
        assert_eq!(rt.presented_focus_key(), Some("updates-activity-title"), "{size:?}: the keyboard goes to the run's heading");
        rt.update(|_, tx| tx.scroll_to_instant("settings-scroll", 0., 0.));
        settle(&mut rt);
        assert_still(&idle, &rt, &format!("started at {size:?}"));

        type Step<'a> = (&'a str, StepStatus, StepStatus, StepStatus, Option<Value>, &'a str);
        let request = |phase: &str, progress: Option<u32>| Some(json!({"id": "r", "version": "1.15.0", "phase": phase, "progress": progress}));
        let steps: [Step; 7] = [
            ("starting", Starting, Waiting, Waiting, None, "0 of 3 updated"),
            ("downloading", running("Downloading", Some(42)), Waiting, Waiting, request("downloading", Some(42)), "0 of 3 updated"),
            ("installing", running("Installing and restarting", None), Waiting, Waiting, request("installing", None), "0 of 3 updated"),
            ("held", running("Installing and restarting", None), Waiting, Waiting, request("installing", None), "0 of 3 updated"),
            ("host-done", Done, running("Downloading", Some(80)), Waiting, None, "1 of 3 updated"),
            ("failed", Done, Failed(LONG_ERROR.into()), Waiting, None, "1 of 3 updated, 1 failed"),
            ("done", Done, Done, Done, None, "3 of 3 updated"),
        ];
        for (name, host, peer, desktop, request, status) in steps {
            let at = format!("{name} at {size:?}");
            rt.update(|s, _| {
                let s = &mut s.surfaces;
                let run = s.fleet.run.as_mut().unwrap();
                let finished = host.is_done();
                run.connected_host.as_mut().unwrap().status = host;
                run.peers[0].status = peer;
                run.desktop.as_mut().unwrap().status = desktop;
                let view = s.updates_data.as_mut().unwrap().host_update.as_mut().unwrap();
                view.request = request.map(|request| from_value(request).unwrap());
                if finished { view.backend_version = "1.15.0".into(); view.app_version = Some("1.15.0".into()); }
                view.blocking_decision = (name == "held").then(|| from_value(json!({"environmentId": "owned", "projectId": "field",
                    "botId": "field-bot", "projectTitle": "Field Notes", "threadId": "t", "threadTitle": "Check the outline",
                    "requestId": "q", "kind": "question"})).unwrap());
                (s.fleet.checking_host, s.fleet.checking_desktop) = (false, false);
                s.client_download_after_check = None;
                s.client_update_phase = offered_desktop();
                // Linked hosts can't be read while this one restarts.
                s.fleet.host_read_error = (name == "installing").then(|| "503".into());
                if name == "done" {
                    let view = s.fleet.peers[0].status.as_mut().unwrap();
                    view.backend_version = "1.15.0".into();
                    view.app_version = Some("1.15.0".into());
                }
            });
            // Controls and rows hold still on every frame; a changed label settles inside its button.
            for _ in 0..3 {
                rt.frame(1. / 60.);
                if !matches!(name, "host-done" | "failed" | "done") { assert_still(&idle, &rt, &at); }
            }
            settle(&mut rt);
            assert_apart(&rt, &at);
            if name == "done" {
                assert!(!shown(&rt, "updates-activity") && !shown(&rt, "updates-start-host"));
                assert!(shown_text(&rt, "Up to date"));
                continue;
            }
            if name == "installing" {
                assert!(shown_text(&rt, "Reconnecting") && !shown_text(&rt, "Needs attention"));
            }
            if name == "downloading" {
                let (bar, card) = (element(&rt, "update-host-progress").rect, element(&rt, "updates-host-card").rect);
                assert!(bar[0] >= card[0] + 15. && bar[0] + bar[2] <= card[0] + card[2] - 15. && bar[1] + bar[3] <= card[1] + card[3],
                    "{at}: progress {bar:?} stays in its row {card:?}");
                assert_eq!(element(&rt, "update-host-progress").role, "progressbar");
            }
            let shown = element(&rt, "updates-activity-status");
            assert_eq!((shown.role, shown.text.as_deref(), shown.text_cut), ("status", Some(status), false), "{at}");
            camera.shoot(&mut rt, &format!("{}-updates-{name}", size.0));

            if name == "held" {
                assert!(shown_text(&rt, "Pending question") && element(&rt, "host-update-review-decision").focusable, "{at}");
                rt.update(|_, tx| tx.focus("host-update-review-decision", true));
                settle(&mut rt);
                rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Mods::default() });
                settle(&mut rt);
                let asked = rt.state.surfaces.review_update_decision.take();
                assert!(asked.is_some_and(|decision| decision.request_id == "q"), "{at}");
            }
            if name == "failed" {
                assert!(rt.elements().iter().any(|e| e.role == "alert" && e.text.as_deref() == Some(LONG_ERROR) && !e.text_cut), "{at}");
                assert!(element(&rt, "updates-fleet-retry").focusable && element(&rt, "updates-fleet-dismiss").focusable);
            }
        }
        assert!(!shown(&rt, "updates-activity-view"));
        let _ = std::fs::remove_dir_all(&rt.state.surfaces.client_update_env.work_dir);
    }); });
}

#[test]
fn host_progress_outside_a_run_moves_nothing() {
    std::thread::scope(|scope| for size in ALL_SIZES { scope.spawn(move || for delegated in [false, true] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| {
            offer_updates(&mut s.surfaces);
            finish_loads(&mut s.surfaces);
            s.surfaces.fleet.delegated_to_local_host_override = Some(delegated);
        });
        settle(&mut rt);
        assert_eq!(shown(&rt, "client-updates-card"), !delegated);
        assert_eq!(element(&rt, "updates-start-host").label.as_deref(), Some("Update"));
        assert!(!shown(&rt, "updates-start-host-prepare"));
        let idle: Places = page_places(&rt, &["updates-start-host", "updates-start-host-installed-version"]).into_iter()
            .filter(|(key, _)| !key.starts_with('“')).collect();
        assert!(["update-peer-h2", "updates-recovery-toggle"].iter().all(|key| idle.iter().any(|(name, _)| name == key)), "{size:?}");
        for (phase, detail, progress) in [("staging", Some("authorizing"), None), ("staging", Some("downloading"), Some(42)), ("prepared", None, None),
            ("queued", None, None), ("downloading", None, Some(42)), ("installing", None, None)] {
            rt.update(|s, _| s.surfaces.updates_data.as_mut().unwrap().host_update.as_mut().unwrap().request = Some(from_value(json!({
                "id": "r", "version": "1.15.0", "phase": phase, "detail": detail, "progress": progress})).unwrap()));
            let at = format!("{phase} {detail:?}, delegated {delegated}, at {size:?}");
            for _ in 0..3 {
                rt.frame(1. / 60.);
                assert_still(&idle, &rt, &at);
            }
            settle(&mut rt);
            assert_still(&idle, &rt, &at);
            assert_apart(&rt, &at);
            if phase == "prepared" {
                assert_eq!(element(&rt, "updates-start-host").label.as_deref(), Some("Install"));
            }
            assert!(!shown(&rt, "updates-activity"), "{at}");
        }

        // A single computer can update without a fleet run. An error belongs to the same
        // progress view, in full, regardless of how narrow its row is.
        for read_error in [false, true] {
            rt.update(|s, _| {
                let s = &mut s.surfaces;
                s.updates_data.as_mut().unwrap().host_update.as_mut().unwrap().request =
                    (!read_error).then(|| from_value(json!({"id":"r", "version":"1.15.0", "phase":"error", "error":LONG_ERROR})).unwrap());
                s.fleet.host_read_error = read_error.then(|| LONG_ERROR.to_owned());
            });
            let at = format!("read error {read_error}, delegated {delegated}, at {size:?}");
            settle(&mut rt);
            assert_still(&idle, &rt, &at);
            assert_apart(&rt, &at);
            assert!(rt.elements().iter().any(|e| e.role == "alert" && e.text.as_deref() == Some(LONG_ERROR)
                && !e.text_cut), "{at}");
            rt.update(|_, tx| tx.scroll_to_instant("settings-scroll", 0., 0.));
            settle(&mut rt);
        }
    }); });
}

#[test]
fn standalone_desktop_progress_and_retry_leave_the_page_in_place() {
    use self_update::{ClientUpdatePhase, DownloadStage, ErrorContext};
    let ClientUpdatePhase::Available { offer, .. } = offered_desktop() else { unreachable!() };
    for size in [(900., 700.), (390., 844.), (320., 640.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| { offer_updates(&mut s.surfaces); finish_loads(&mut s.surfaces); });
        settle(&mut rt);
        let before = ["client-updates-card", "updates-host-card", "update-peer-h2", "updates-recovery-toggle"]
            .map(|key| (key.to_owned(), element(&rt, key).rect)).to_vec();
        for (phase, expected) in [
            (ClientUpdatePhase::Downloading { offer: offer.clone(), progress: 42, stage: DownloadStage::Downloading }, "Update in progress"),
            (ClientUpdatePhase::Error { context: ErrorContext::Download, message: LONG_ERROR.to_owned(),
                retained_offer: Some(offer.clone()), retained_staged: None }, "Update needs attention")
        ] {
            rt.update(|s, _| s.surfaces.client_update_phase = phase);
            settle(&mut rt);
            assert_still(&before, &rt, &format!("{expected} at {size:?}"));
            assert!(!shown(&rt, "updates-activity-view"));
        }
        assert!(element(&rt, "client-updates-retry-download").focusable);
        assert!(rt.elements().iter().any(|e| e.role == "alert" && e.text.as_deref() == Some(LONG_ERROR) && !e.text_cut));
    }
}

#[test]
fn a_separate_host_download_keeps_its_row_during_a_combined_desktop_update() {
    for size in [(900., 700.), (320., 640.)] {
        let mut rt = open(size, true, FULL_CONTROL_SCOPES);
        rt.update(|s, _| {
            let s = &mut s.surfaces;
            offer_updates(s);
            finish_loads(s);
            s.fleet.coordinates_local_host_override = Some(true);
            s.updates_data.as_mut().unwrap().host_update.as_mut().unwrap().request = read(json!({
                "id": "r", "version": "1.15.0", "phase": "prepared"
            }));
        });
        settle(&mut rt);
        let before = ["updates-host-card", "updates-start-host-cancel-prepare", "update-peer-h2", "updates-recovery-toggle"]
            .map(|key| (key.to_owned(), element(&rt, key).rect)).to_vec();
        rt.update(|s, _| {
            s.surfaces.fleet.run = read(json!({
                "id":"combined", "origin":"http://127.0.0.1:1", "instance_id":"studio", "started_at_ms":0,
                "desktop": { "version":"1.15.0", "coordinates_local_host":true, "status":"Starting", "started_at_ms":0 }
            }));
        });
        settle(&mut rt);
        assert!(rt.state.surfaces.fleet.run.is_some());
        assert_still(&before, &rt, &format!("combined update at {size:?}"));
        assert!(!element(&rt, "updates-start-host-cancel-prepare").focusable);
    }
}

fn shown_text(rt: &Runtime<State>, text: &str) -> bool {
    rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some(text))
}

#[test]
fn a_project_identity_conflict_moves_nothing_and_returns_the_keyboard() {
    use rune::{Key, KeyEvent, Mods};
    let long = "packages/apps/field-notes/resources/icons/production/application-icon-1024.png";
    std::thread::scope(|scope| for size in ALL_SIZES { scope.spawn(move || {
        let mut camera = Camera::new(size.0 as u32, size.1 as u32);
        let profile = |title: &str, icon: &str, revision: &str| -> ProjectProfile {
            from_value(json!({"projectId": "field", "title": title, "icon": icon, "revision": revision, "checkout": "inherit",
                "pull": null, "actions": [{"id": "a", "name": "Test", "command": "npm test"}]})).unwrap()
        };
        for (conflict, keep) in [("name", true), ("name", false), ("icon", true), ("both", false)] {
            let at = format!("{conflict}, keep {keep}, at {size:?}");
            let mut rt = open(size, true, FULL_CONTROL_SCOPES);
            rt.update(|s, _| {
                let s = &mut s.surfaces;
                s.settings_tab = SettingsTab::Projects;
                s.project_detail = Some("field".into());
                s.apply_project_profile(profile("Field Notes", "icon.png", "r0"), None);
                finish_loads(s);
            });
            settle(&mut rt);
            // The heading and its initials follow the host's name.
            let idle = page_places(&rt, &["“FN”", "“Field Notes”"]);
            let field = if conflict == "icon" { "project-profile-icon" } else { "project-profile-title" };
            crate::tests::press(&mut rt, field);
            rt.key(KeyEvent { key: Key::Text("x".into()), mods: Mods::default() });
            if conflict == "both" { rt.update(|s, _| s.surfaces.profile_icon = rune::TextEdit::new("mine.png")); }
            settle(&mut rt);
            assert_still(&idle, &rt, &format!("{at}, edited"));
            let draft = (rt.state.surfaces.profile_title.text.clone(), rt.state.surfaces.profile_icon.text.clone());

            rt.update(|s, _| s.surfaces.apply_project_profile(profile(
                if conflict == "icon" { "Field Notes" } else { "Research Field Notes" }, if conflict == "name" { "icon.png" } else { long }, "r1"), None));
            for _ in 0..3 {
                rt.frame(1. / 60.);
                assert_still(&idle, &rt, &format!("{at}, conflict"));
            }
            settle(&mut rt);
            assert_still(&idle, &rt, &format!("{at}, conflict"));
            assert_apart(&rt, &at);
            assert_eq!(rt.presented_focus_key(), Some(field), "{at}: a conflict leaves the keyboard alone");
            let status = element(&rt, "project-identity-conflict");
            assert_eq!((status.role, status.text.as_deref(), status.text_cut), ("status", Some("Changed on the host."), false), "{at}");
            let label = status.label.unwrap();
            assert_eq!((label.contains("Research Field Notes"), label.contains(long)), (conflict != "icon", conflict != "name"), "{at}: {label}");
            if conflict != "icon" {
                assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("On the host: Research Field Notes") && !e.text_cut), "{at}");
            }
            assert!(!element(&rt, "project-profile-save").focusable, "{at}: saving waits for an answer");
            if keep == (conflict == "name") { camera.shoot(&mut rt, &format!("{}-project-conflict-{conflict}", size.0)); }

            // A change under way locks the answers without moving them.
            rt.update(|s, _| s.surfaces.mutation.request((), |_| { std::thread::sleep(std::time::Duration::from_millis(400)); Err("Stopped".into()) }));
            rt.frame(1. / 60.);
            assert_still(&idle, &rt, &format!("{at}, busy"));
            assert!(!element(&rt, "project-profile-keep-draft").focusable && !element(&rt, "project-profile-reset").focusable, "{at}");
            rt.update(|s, _| s.surfaces.mutation = Latest::default());
            settle(&mut rt);

            let answer = if keep { "project-profile-keep-draft" } else { "project-profile-reset" };
            rt.update(|_, tx| tx.focus(answer, true));
            settle(&mut rt);
            rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
            settle(&mut rt);
            let s = &rt.state.surfaces;
            assert_eq!(s.project_identity_conflicts(), (false, false), "{at}");
            assert!(!s.mutation.is_pending(), "{at}: an answer never saves by itself");
            if keep {
                assert_eq!((s.profile_title.text.clone(), s.profile_icon.text.clone()), draft, "{at}");
            } else {
                assert_eq!(s.profile_title.text, "Research Field Notes", "{at}");
            }
            assert_eq!(element(&rt, "project-profile-save").focusable, keep, "{at}");
            assert_eq!(rt.presented_focus_key(), Some(field), "{at}: the keyboard returns to the field");
            assert_still(&idle, &rt, &format!("{at}, answered"));
        }
    }); });
}

#[test]
fn connected_computer_update_states() {
    let mut rt = open((1140., 780.), true, FULL_CONTROL_SCOPES);
    let mut camera = Camera::new(1140, 780);
    rt.update(|s, _| {
        let s = &mut s.surfaces;
        offer_updates(s);
        finish_loads(s);
        s.client_update_env.app_version = "2.30.3".into();
        s.client_update_phase = self_update::ClientUpdatePhase::Current { checked_at_ms: 0 };
        s.fleet.peers.clear();
        s.fleet.coordinates_local_host_override = Some(false);
    });
    for phase in ["available", "downloading", "prepared", "installing", "reconnecting", "completed"] {
        rt.update(|s, _| {
            let s = &mut s.surfaces;
            let done = phase == "completed";
            let mut view = json!({
                "instanceId":"studio", "hostName":"hapomarchy", "backendVersion":"2.30.2", "appVersion":"2.30.2",
                "channel":"latest", "installedChannel":"latest", "available":true, "staging":true, "latestChecked":true,
                "sequence":if done {2280} else {2279}, "sourceCommit": if done {format!("c3eaae9{}", "a".repeat(33))} else {format!("ebd5b11{}", "a".repeat(33))}
            });
            if !done { view["latestOffer"] = json!({"version":"2.30.2", "sourceCommit":format!("c3eaae9{}", "a".repeat(33)), "sequence":2280}); }
            if phase != "available" {
                view["request"] = json!({"id":"r", "version":"2.30.2", "sourceCommit":format!("c3eaae9{}", "a".repeat(33)), "snapshotSequence":2280,
                    "phase": match phase { "downloading" => "staging", "reconnecting" => "installing", other => other }});
                if phase == "downloading" {
                    view["request"]["detail"] = json!("downloading");
                    view["request"]["progress"] = json!(64);
                }
            }
            s.updates_data.as_mut().unwrap().host_update = read(view);
            s.fleet.host_read_error = (phase == "reconnecting").then(|| "503".to_owned());
        });
        settle(&mut rt);
        assert!(!shown(&rt, "updates-activity-view") && !shown(&rt, "updates-activity"));
        assert_apart(&rt, phase);
        camera.shoot(&mut rt, phase);
    }
}
