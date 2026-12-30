use super::*;
use crate::tests::{find, press, settle, state};
use rune::{Env, KeyEvent, Mods, Runtime};
use serde_json::json;

fn fixture() -> State {
    let mut state = state("http://127.0.0.1:1", false);
    state.catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"notes-pro","name":"Field Notes Pro","threadId":"notes-pro-chat"},
            {"id":"studio","name":"Juniper Studio","threadId":"studio-chat"},
            {"id":"notes","name":"Field Notes","threadId":"notes-chat","settledWorkers":[
                {"threadId":"settled-layout","title":"Polish the navigation layout"},
                {"threadId":"settled-search","title":"Verify search on narrow screens"}
            ]},
            {"id":"tot","name":"Tot","threadId":"tot-chat"},
            {"id":"trail","name":"Trail Journal","threadId":"trail-chat"},
            {"id":"loom","name":"Loom","threadId":"loom-chat"}
        ]
    })).unwrap();
    state
}

fn runtime(size: (f32, f32)) -> Runtime<State> {
    let mut rt = Runtime::new(fixture(), super::super::view, size, Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    settle(&mut rt);
    rt
}

fn key(rt: &mut Runtime<State>, key: Key) {
    rt.key(KeyEvent { key, mods: Mods::default() });
    rt.frame(0.);
}

fn focused(rt: &Runtime<State>, key: &str) -> bool {
    rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some(key))
}

#[test]
fn palette_matches_typographic_quotes_without_changing_the_original_title() {
    let mut s = fixture();
    let name = "İpek’s “Studio”";
    s.catalog.project_bots[1].name = name.into();
    s.palette.query = TextEdit::new("i\u{307}pek's \"studio\"");
    let rows = results(&s);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].title, name);
    assert_eq!(rows[0].key, "project-palette/studio");
}

#[test]
fn workspace_navigation_keeps_chats_projects_and_personas_available() {
    for width in [1280., 390.] {
        let mut rt = runtime((width, 760.));
        rt.update(|s, _| s.sidebar = true);
        settle(&mut rt);
        assert!(find(&rt, "open-groups").is_some());
        press(&mut rt, "open-personas");
        settle(&mut rt);
        assert!(rt.state.show_personas);
        rt.update(|s, _| s.sidebar = true);
        settle(&mut rt);
        press(&mut rt, "project/notes");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Project("notes".into()));
        assert!(!rt.state.show_personas);
        rt.update(|s, _| s.sidebar = true);
        settle(&mut rt);
        press(&mut rt, "main");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Main);
    }
}

#[test]
fn project_palette_is_centered_and_works_from_a_collapsed_desktop_or_narrow_sidebar() {
    for size @ (w, h) in [(1280., 800.), (390., 720.)] {
        let mut rt = runtime(size);
        rt.update(|s, _| s.rail_hidden = true);
        settle(&mut rt);
        rt.key(KeyEvent {
            key: Key::Command('k'),
            mods: Mods { cmd: true, ctrl: true, ..Mods::default() },
        });
        settle(&mut rt);
        let [x, y, width, height] = find(&rt, DIALOG).unwrap();
        assert!((x + width / 2. - w / 2.).abs() < 2., "{size:?} {x} {width}");
        assert!((y + height / 2. - h / 2.).abs() < 2., "{size:?} {y} {height}");
        assert!(width <= w - 24. && height <= h - 24.);
        assert!(focused(&rt, SEARCH));
        key(&mut rt, Key::Text("FIELD notes".into()));
        assert!(find(&rt, "project-palette/studio").is_none());
        assert!(find(&rt, "project-palette/notes").unwrap()[1] < find(&rt, "project-palette/notes-pro").unwrap()[1]);
        key(&mut rt, Key::Down);
        assert!(focused(&rt, SEARCH));
        key(&mut rt, Key::Enter);
        assert_eq!(rt.state.page, Page::Project("notes-pro".into()));
        assert!(!rt.state.palette.open);
    }
}

#[test]
fn search_dismisses_to_the_trigger_and_add_is_a_keyboard_reachable_view() {
    let mut rt = runtime((1000., 700.));
    press(&mut rt, "project-search");
    settle(&mut rt);
    key(&mut rt, Key::Text("nothing matches".into()));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.page, Page::Main);
    assert!(!rt.state.add_project.open);
    key(&mut rt, Key::Down);
    key(&mut rt, Key::Enter);
    settle(&mut rt);
    assert!(rt.state.add_project.open && focused(&rt, "add-project-path"));
    key(&mut rt, Key::Escape);
    settle(&mut rt);
    assert!(focused(&rt, SEARCH));
    assert_eq!(rt.state.palette.query.text, "nothing matches");
    for _ in 0..10 {
        key(&mut rt, Key::Tab);
        assert!(!focused(&rt, "project-search") && !focused(&rt, "message"));
    }
    key(&mut rt, Key::Escape);
    settle(&mut rt);
    assert!(find(&rt, DIALOG).is_none());
    assert!(focused(&rt, "project-search"));
    press(&mut rt, "project-search");
    settle(&mut rt);
    rt.pointer_down(4., 300.);
    rt.pointer_up(4., 300.);
    settle(&mut rt);
    assert!(!rt.state.palette.open);
    assert_eq!(rt.state.page, Page::Main);
}

#[test]
fn settled_project_worker_opens_the_exact_read_only_thread() {
    for size in [(1280., 800.), (390., 720.)] {
        let mut rt = runtime(size);
        rt.update(|s, _| {
            s.open(Page::Project("notes".into()));
            s.show_team = true;
        });
        settle(&mut rt);
        assert!(find(&rt, "team-settled").is_some());
        press(&mut rt, "team-settled-toggle");
        settle(&mut rt);
        press(&mut rt, "team-settled/settled-layout");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Worker { project: "notes".into(), thread: "settled-layout".into() });
        assert!(matches!(rt.state.target(), crate::History::OwnedWorker { thread, .. } if thread == "settled-layout"));
        assert_eq!(rt.state.worker_title, "Polish the navigation layout");
        assert!(find(&rt, "message").is_none());
        assert!(find(&rt, "worker-header-delete").is_none());
    }
}

#[test]
#[ignore]
fn project_palette_fixture_snapshots() {
    let Ok(dir) = std::env::var("TOT_PALETTE_SNAP_DIR") else { return };
    for (name, size, dims, theme) in [
        ("palette-desktop", "1280x800", (1280., 800.), "dark"),
        ("palette-narrow", "390x720", (390., 720.), "light"),
        ("palette-add", "1280x800", (1280., 800.), "dark"),
        ("palette-add-confirm", "1280x800", (1280., 800.), "dark"),
        ("palette-add-narrow", "390x720", (390., 720.), "dark"),
        ("settled-desktop", "1280x800", (1280., 800.), "dark"),
        ("settled-narrow", "390x720", (390., 720.), "light"),
    ] {
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Project palette fixture", dims, || unreachable!(), super::super::view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || {
            let mut s = fixture();
            s.open(Page::Project("notes".into()));
            if name.starts_with("palette") {
                s.palette.open = true;
                if name.contains("add") {
                    s.add_project.open = true;
                    s.add_project.naming = name.ends_with("confirm");
                    s.add_project.path = TextEdit::new("/home/avery/Projects");
                    s.add_project.listing = Some((add_project::Place::Connected, add_project::ProjectFolders {
                        path: "/home/avery/Projects".into(),
                        parent: Some("/home/avery".into()),
                        machine: "Studio".into(),
                        folders: ["Field Notes", "Juniper Studio", "Loom", "Trail Journal"].into_iter()
                            .map(|name| add_project::Folder {
                                name: name.into(), path: format!("/home/avery/Projects/{name}"), repository: true,
                            }).collect(),
                    }));
                }
            } else {
                s.show_team = true;
            }
            s
        }).args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
            .try_run().unwrap();
    }
}

#[test]
fn search_across_projects_opens_the_exact_settled_thread() {
    let mut rt = runtime((1000., 700.));
    press(&mut rt, "project-search");
    settle(&mut rt);
    press(&mut rt, "palette-filter-Threads");
    settle(&mut rt);
    assert!(focused(&rt, SEARCH));
    assert_eq!(rt.state.palette.query.text, "@");
    key(&mut rt, Key::Text("notes narrow".into()));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.page, Page::Worker { project: "notes".into(), thread: "settled-search".into() });
    assert!(!rt.state.palette.open);
}

#[test]
fn tools_target_the_repository_without_switching_chat() {
    let mut rt = runtime((1000., 700.));
    rt.update(|s, _| s.catalog.project_bots[2].project_id = Some("repository".into()));
    press(&mut rt, "project-search");
    settle(&mut rt);
    key(&mut rt, Key::Text(">notes changes".into()));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.page, Page::Main);
    let tab = rt.state.work_area_state.active_tab().unwrap();
    let crate::work_area::WorkTabKind::Project(project) = &tab.kind else { panic!() };
    assert_eq!(project.project_id, "repository");
    assert_eq!(project.view, ProjectSubView::Changes);
}

#[test]
fn searching_open_tabs_returns_to_the_same_project_file() {
    let mut rt = runtime((1440., 820.));
    rt.update(|s,_| {
        let wa = &mut s.work_area_state;
        wa.open_project("demo","Demo");
        let id = wa.active_tab().unwrap().id;
        wa.open_file_tab(id, "src/lib.rs");
        wa.select_tab(0);
    });
    let file_id = rt.state.work_area_state.tabs.last().unwrap().id;
    press(&mut rt, "project-search");
    settle(&mut rt);
    key(&mut rt, Key::Text(">tab demo lib.rs".into()));
    key(&mut rt, Key::Enter);
    assert!(rt.state.work_area);
    assert_eq!(rt.state.work_area_state.active_tab().unwrap().id, file_id);
    assert_eq!(rt.state.page, Page::Main);
}
