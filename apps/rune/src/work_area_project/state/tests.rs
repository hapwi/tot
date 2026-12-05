use super::*;
use crate::{
    appearance::ThemeColors,
    browser::Browser,
    host::{Catalog, Connection, Host},
    work_area_client::project_fixture::Fixture,
    work_area_view::view as work_area_view,
};
use rune::{Env, Key, KeyEvent, Mods, PointerButton, Runtime};
use std::time::Instant;

struct App {
    wa: WorkAreaState,
    browser: Browser,
}

fn runtime(fixture: &Fixture) -> (Runtime<App>, u64) {
    let host = Host::new(
        Connection {
            endpoint: fixture.endpoint.clone(),
            instance_id: String::new(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap();
    let mut wa = WorkAreaState::new(fixture.client(), host);
    wa.open_project("demo", "Demo");
    let id = wa.active_tab().unwrap().id;
    let browser = Browser::new();
    let mut rt = Runtime::new(
        App { wa, browser },
        |app: &App, _| {
            work_area_view(
                app,
                &ThemeColors::new(true),
                false,
                false,
                &Default::default(),
                |app| &app.wa,
                |app| &mut app.wa,
                |app| &app.browser,
                |app| &mut app.browser,
            )
        },
        (1000., 850.),
        Env::new(true, 1.),
    );
    rt.frame(0.);
    (rt, id)
}

fn wait_for(rt: &mut Runtime<App>, key: &str) {
    let limit = Instant::now() + Duration::from_secs(4);
    loop {
        rt.state.wa.poll(&Catalog::default(), true);
        rt.invalidate();
        rt.frame(0.);
        if rt.find(key).is_some() {
            return;
        }
        assert!(Instant::now() < limit, "did not show {key}");
        std::thread::sleep(Duration::from_millis(8));
    }
}

fn click(rt: &mut Runtime<App>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("did not show {key}"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.);
}

fn key(rt: &mut Runtime<App>, event: impl Into<KeyEvent>) {
    rt.key(event.into());
    rt.frame(0.);
}

#[test]
fn project_parity_file_rows_navigate_and_pin_the_same_target() {
    let fixture = Fixture::start();
    let (mut rt, id) = runtime(&fixture);
    wait_for(&mut rt, "file-entry-src");
    click(&mut rt, "file-entry-src");
    wait_for(&mut rt, "file-entry-src/first.rs");
    click(&mut rt, "file-entry-src/first.rs");
    wait_for(&mut rt, "file-copy");
    assert_eq!(
        rt.state
            .wa
            .project_tab_mut(id)
            .unwrap()
            .selected_file
            .as_deref(),
        Some("src/first.rs")
    );
    key(&mut rt, Key::Down);
    key(
        &mut rt,
        KeyEvent {
            key: Key::Enter,
            mods: Mods {
                cmd: true,
                ..Default::default()
            },
        },
    );
    let WorkTabKind::File(file) = &rt.state.wa.active_tab().unwrap().kind else {
        panic!("expected pinned file")
    };
    assert_eq!(file.selected_file.as_deref(), Some("src/second.rs"));
    assert_eq!(file.target, "checkout");
    assert_eq!(
        rt.state
            .wa
            .project_tab_mut(id)
            .unwrap()
            .selected_file
            .as_deref(),
        Some("src/first.rs")
    );
    rt.state.wa.select_tab(0);
    rt.invalidate();
    rt.frame(0.);
    let (x, y) = rt.find("file-entry-src/first.rs").unwrap();
    rt.button_down(x, y, PointerButton::Middle);
    rt.button_up(x, y, PointerButton::Middle);
    rt.frame(0.);
    let WorkTabKind::File(file) = &rt.state.wa.active_tab().unwrap().kind else {
        panic!("expected pinned file")
    };
    assert_eq!(file.selected_file.as_deref(), Some("src/first.rs"));
    rt.state.wa.select_tab(0);
    rt.invalidate();
    rt.frame(0.);
    click(&mut rt, "file-entry-src/first.rs");
    key(&mut rt, Key::Backspace);
    assert_eq!(rt.state.wa.project_tab_mut(id).unwrap().path, "");
}

#[test]
fn project_parity_pull_comment_shortcut_and_protected_brief_open() {
    let fixture = Fixture::start();
    let (mut rt, id) = runtime(&fixture);
    rt.state
        .wa
        .set_project_view(id, ProjectSubView::PullRequests);
    wait_for(&mut rt, "pull-17");
    click(&mut rt, "pull-17");
    wait_for(&mut rt, "pull-tab-files");
    click(&mut rt, "pull-tab-files");
    click(&mut rt, "pull-file-0");
    wait_for(&mut rt, "pull-file-diff");
    click(&mut rt, "pull-file-wrap");
    assert!(
        !rt.state
            .wa
            .project_tab_mut(id)
            .unwrap()
            .extra
            .pull
            .as_ref()
            .unwrap()
            .wrap_diff
    );
    click(&mut rt, "pull-file-back");
    click(&mut rt, "pull-tab-conversation");
    wait_for(&mut rt, "pull-comment-input");
    click(&mut rt, "pull-comment-input");
    key(&mut rt, Key::Text("Verified".into()));
    key(&mut rt, Key::Enter);
    key(&mut rt, Key::Text("locally".into()));
    assert_eq!(rt.state.wa.pull_comment_edit(id).text, "Verified\nlocally");
    key(
        &mut rt,
        KeyEvent {
            key: Key::Enter,
            mods: Mods {
                ctrl: true,
                ..Default::default()
            },
        },
    );
    wait_for(&mut rt, "pull-notice");
    assert!(rt.state.wa.pull_comment_edit(id).text.is_empty());
    rt.state.wa.set_project_view(id, ProjectSubView::Brief);
    wait_for(&mut rt, "brief-output-visual&id");
    click(&mut rt, "brief-output-visual&id");
    assert!(
        rt.state.wa.take_open_url().is_none(),
        "never navigate with the raw host URL"
    );
    let limit = Instant::now() + Duration::from_secs(4);
    let artifact = loop {
        rt.state.wa.poll(&Catalog::default(), true);
        if let Some(artifact) = rt.state.wa.take_project_artifact() {
            break artifact;
        }
        assert!(Instant::now() < limit, "artifact did not open");
        std::thread::sleep(Duration::from_millis(8));
    };
    assert_eq!(artifact.title, "Demo report");
    assert!(
        artifact
            .html
            .contains("&lt;h1&gt;Private report&lt;/h1&gt;")
    );
    assert!(rt.state.wa.take_project_artifact().is_none());
    assert!(rt.state.wa.take_open_url().is_none());
}

#[test]
fn project_parity_markdown_media_line_anchor_and_active_file_refresh() {
    let fixture = Fixture::start();
    let (mut rt, id) = runtime(&fixture);
    wait_for(&mut rt, "file-entry-src");
    click(&mut rt, "file-entry-src");
    wait_for(&mut rt, "file-entry-src/guide.md");
    click(&mut rt, "file-entry-src/guide.md");
    wait_for(&mut rt, "first.rs#L70");
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        rt.state.wa.poll(&Catalog::default(), true);
        let project = rt.state.wa.project_tab_mut(id).unwrap();
        if project
            .extra
            .document
            .images
            .contains_key("src/diagram.svg")
        {
            break;
        }
        assert!(Instant::now() < deadline, "markdown image did not load");
        std::thread::sleep(Duration::from_millis(8));
    }
    click(&mut rt, "first.rs#L70");
    let active_id = rt.state.wa.active_tab().unwrap().id;
    let WorkTabKind::File(file) = &rt.state.wa.active_tab().unwrap().kind else {
        panic!("expected source tab for line link")
    };
    assert_eq!(file.extra.document.line, Some((70, 1)));
    wait_for(&mut rt, "file-source-anchor-1");
    rt.frame(0.);
    let (_, y) = rt.find("file-source-anchor-1").unwrap();
    assert!(
        (0. ..850.).contains(&y),
        "target line must scroll into the viewport, y={y}"
    );

    fixture.update_file();
    let deadline = Instant::now() + Duration::from_secs(7);
    loop {
        rt.state.wa.poll(&Catalog::default(), true);
        let file = rt.state.wa.project_tab_mut(active_id).unwrap();
        if file
            .file_content
            .as_ref()
            .and_then(|file| file.text.as_deref())
            .is_some_and(|text| text.contains("// live refresh update"))
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "only the active file should auto-refresh"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        rt.state
            .wa
            .project_tab_mut(active_id)
            .unwrap()
            .extra
            .document
            .line,
        Some((70, 1))
    );
}

#[test]
fn inset_pulls_refresh_visible_reads_and_recover_without_manual_refresh() {
    let fixture = Fixture::start();
    let (mut rt, _) = runtime(&fixture);
    let wa = &mut rt.state.wa;
    wa.open_inset_pulls("demo", "Demo");
    let id = wa.inset_pull_project().unwrap().0;
    let settle = |wa: &mut WorkAreaState| {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            wa.poll_project_views(false);
            let extra = wa.extra_mut(id).unwrap();
            if !extra.pulls.loading && extra.pull.as_ref().is_none_or(|pull| !pull.loading) { return; }
            assert!(Instant::now() < deadline, "pull request read did not settle");
            std::thread::sleep(Duration::from_millis(4));
        }
    };
    let refresh = |wa: &mut WorkAreaState, visible| {
        wa.refresh_visible_pulls(visible, false, Instant::now() + Duration::from_secs(31));
    };
    refresh(wa, true);
    settle(wa);
    let first = |wa: &mut WorkAreaState| wa.extra_mut(id).unwrap().pulls.shown()
        .and_then(|list| list.pull_requests.first()).map(|pr| pr.title.clone());
    assert_eq!(first(wa).as_deref(), Some("Local fixture PR"));
    fixture.set_pull_revision(1);
    refresh(wa, false);
    assert!(!wa.extra_mut(id).unwrap().pulls.loading);
    refresh(wa, true);
    settle(wa);
    assert_eq!(first(wa).as_deref(), Some("Updated fixture PR"));
    fixture.set_pull_revision(2);
    refresh(wa, true);
    settle(wa);
    assert!(wa.extra_mut(id).unwrap().pulls.error.is_some());
    assert_eq!(first(wa).as_deref(), Some("Updated fixture PR"));
    fixture.set_pull_revision(3);
    refresh(wa, true);
    settle(wa);
    assert_eq!(first(wa), None);
    assert!(wa.extra_mut(id).unwrap().pulls.error.is_some());
    fixture.set_pull_revision(0);
    refresh(wa, true);
    settle(wa);
    assert_eq!(first(wa).as_deref(), Some("Local fixture PR"));
    assert!(wa.extra_mut(id).unwrap().pulls.error.is_none());

    wa.open_pull_request(id, 17);
    settle(wa);
    let status = |wa: &mut WorkAreaState| wa.extra_mut(id).unwrap().pull.as_ref().unwrap().detail
        .as_ref().map(|detail| detail.summary.status.clone());
    assert_eq!(status(wa).as_deref(), Some("open"));
    wa.extra_mut(id).unwrap().pull.as_mut().unwrap().confirming_merge = true;
    fixture.set_pull_revision(1);
    refresh(wa, true);
    settle(wa);
    assert_eq!(status(wa).as_deref(), Some("merged"));
    assert!(!wa.extra_mut(id).unwrap().pull.as_ref().unwrap().confirming_merge);
}
