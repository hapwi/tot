use super::*;
use crate::{
    appearance::ThemeColors,
    browser::Browser,
    host::{Catalog, Connection, Host},
    work_area_client::project_fixture::{Fixture, REVIEW_FIXTURE_PATCH},
    work_area_view::view as work_area_view,
};
use rune::{Env, Key, KeyEvent, Mods, PointerButton, Runtime};
use std::time::Instant;

struct App {
    wa: WorkAreaState,
    browser: Browser,
    dark: bool,
}

fn runtime(fixture: &Fixture) -> (Runtime<App>, u64) {
    runtime_at(fixture, true, 1000.)
}

fn runtime_at(fixture: &Fixture, dark: bool, width: f32) -> (Runtime<App>, u64) {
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
        App { wa, browser, dark },
        |app: &App, _| {
            let colors = ThemeColors::new(app.dark);
            work_area_view(
                app,
                &colors,
                false,
                false,
                &Default::default(),
                |app| &app.wa,
                |app| &mut app.wa,
                |app| &app.browser,
                |app| &mut app.browser,
            ).fill(colors.panel)
        },
        (width, 850.),
        Env::new(dark, 1.),
    );
    rt.frame(0.);
    (rt, id)
}

#[test]
fn project_pr_diff_reviews_code_without_patch_syntax() {
    let fixture = Fixture::start();
    for (dark, width) in [(true, 1000.), (false, 1000.), (true, 360.), (false, 360.)] {
        let (mut rt, id) = runtime_at(&fixture, dark, width);
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(crate::APP_FAMILIES.0, crate::APP_FAMILIES.1);
        rt.state.wa.set_project_view(id, ProjectSubView::PullRequests);
        wait_for(&mut rt, "pull-17");
        click(&mut rt, "pull-17");
        wait_for(&mut rt, "pull-tab-files");
        click(&mut rt, "pull-tab-files");
        click(&mut rt, "pull-file-0");
        wait_for(&mut rt, "pull-file-diff");

        if let Some(dir) = std::env::var_os("TOT_PR_DIFF_EVIDENCE_DIR") {
            for _ in 0..24 {
                rt.frame(1. / 60.);
            }
            let gpu = rune::Gpu::headless();
            let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, width as u32, 850);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            let path = std::path::PathBuf::from(dir).join(format!("rune-pr-{dark}-{width}.png"));
            rune::render::write_png(&path, width as u32, 850, &target.read(&gpu.device)).unwrap();
        }

        let elements = rt.elements();
        let code = elements.iter().find(|el| el.text.as_deref() == Some("    println!(\"Hello\");")).unwrap();
        let family = if dark { "Geist Mono HighlightDark" } else { "Geist Mono Highlight" };
        assert_eq!(code.text_style.as_ref().unwrap().family.as_deref(), Some(family));
        for expected in [
            "    println!(\"Hello\");",
            "    println!(\"Hello, {name}!\");  ",
            "Before 7–9  ·  After 7–9",
            "Before 42–43  ·  After 42–44",
        ] {
            assert!(elements.iter().any(|el| el.text.as_deref() == Some(expected)), "Missing {expected}");
        }
        for label in ["Removed. Before line 8.", "Added. After line 8.", "Unchanged. Before line 7, after line 7."] {
            let entry = elements.iter().find(|el| el.label.as_deref() == Some(label)).unwrap();
            assert!(entry.rect[0] >= 0. && entry.rect[0] + entry.rect[2] <= width);
            assert_eq!(entry.fill.a, if label.starts_with("Unchanged") { 0. } else { 0.12 });
        }
        assert!(!elements.iter().any(|el| el.text.as_deref().is_some_and(|line|
            ["diff --git", "index ", "--- ", "+++ ", "@@", "+    println!", "-    println!"]
                .iter().any(|prefix| line.starts_with(prefix))
        )));

        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        click(&mut rt, "pull-file-mode");
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("diff --git a/src/first.rs b/src/first.rs")));
        click(&mut rt, "pull-file-copy");
        assert_eq!(clipboard.text().as_deref().map(String::as_str), Some(REVIEW_FIXTURE_PATCH));
        click(&mut rt, "pull-file-mode");
        assert!(rt.find("pull-file-diff").is_some());

        click(&mut rt, "pull-file-wrap");
        assert!(rt.elements().iter().any(|el| el.scroll_axes == [true, true]
            && el.key.as_deref().is_some_and(|key| key.starts_with("pull-diff-scroll/"))));
        click(&mut rt, "pull-file-wrap");
        click(&mut rt, "pull-toggle-viewed");
        click(&mut rt, "pull-file-back");
        click(&mut rt, "pull-hide-viewed");
        assert!(rt.find("pull-file-0").is_none());
        click(&mut rt, "pull-file-1");
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Page 1 of 2")));
        click(&mut rt, "pull-diff-next-page");
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("last line")));
        assert!(rt.elements().iter().any(|el| el.label.as_deref() == Some("Added. After line 181.")));
        click(&mut rt, "pull-file-next");
        assert!(rt.find("pull-file-limited").is_some());
        click(&mut rt, "pull-file-mode");
        assert!(rt.elements().iter().any(|el| el.label.as_deref() == Some("Copy raw PR diff")));
        click(&mut rt, "pull-file-previous");
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Page 1 of 2")));
    }
}

#[track_caller]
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
fn large_folder_paging_and_filter_keep_the_next_file_reachable() {
    let fixture = Fixture::start();
    let (mut rt, id) = runtime(&fixture);
    rt.state.wa.load_files(id, "large");
    let show = |rt: &mut Runtime<App>, key| {
        wait_for(rt, key);
        for _ in 0..30 { rt.frame(1. / 60.); }
    };
    show(&mut rt, "files-next");
    let first = rt.state.wa.project_tab_mut(id).unwrap().entries.clone();
    rt.state.wa.load_files(id, "large");
    let until = Instant::now() + Duration::from_secs(4);
    while rt.state.wa.project_tab_mut(id).unwrap().files_loading {
        assert!(Instant::now() < until, "folder refresh did not settle");
        rt.state.wa.poll(&Catalog::default(), true);
        std::thread::sleep(Duration::from_millis(8));
    }
    assert!(std::rc::Rc::ptr_eq(&first, &rt.state.wa.project_tab_mut(id).unwrap().entries));
    let (x, y) = rt.find("files-next").unwrap();
    assert!((0. ..1000.).contains(&x) && (0. ..850.).contains(&y), "Next is offscreen at {x}, {y}");
    click(&mut rt, "files-next");
    assert_eq!(rt.state.wa.project_tab_mut(id).unwrap().folder.offset, 500);
    show(&mut rt, "file-entry-large/zebra.rs");
    click(&mut rt, "files-previous");
    show(&mut rt, "file-entry-large/item0");
    click(&mut rt, "files-filter");
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("files-filter") && e.focused));
    key(&mut rt, Key::Text("zebra".into()));
    let project = rt.state.wa.project_tab_mut(id).unwrap();
    assert_eq!(project.file_filter.text, "zebra");
    assert!(project.files_loading);
    show(&mut rt, "file-entry-large/zebra.rs");
    crate::tests::capture_surface(&mut rt, "folder-filter", 1000, 850);
    assert!(rt.find("files-next").is_none());
    click(&mut rt, "clear-list-filter");
    show(&mut rt, "file-entry-large/item0");
    assert!(rt.find("files-next").is_some());
    click(&mut rt, "files-filter");
    key(&mut rt, Key::Text("zebra".into()));
    key(&mut rt, Key::Enter);
    rt.state.wa.load_files(id, "src");
    show(&mut rt, "file-entry-src/first.rs");
    let project = rt.state.wa.project_tab_mut(id).unwrap();
    assert!(project.file_filter.text.is_empty() && !project.folder.paged);
    assert!(project.selected_file.is_none());
}

#[test]
fn enter_during_a_large_folder_filter_opens_the_matching_result_once() {
    let fixture = Fixture::start();
    let (mut rt, id) = runtime(&fixture);
    rt.state.wa.load_files(id, "large");
    wait_for(&mut rt, "files-next");
    for _ in 0..30 { rt.frame(1. / 60.); }
    crate::tests::capture_surface(&mut rt, "folder-page", 1000, 850);
    click(&mut rt, "files-filter");
    key(&mut rt, Key::Text("zebra".into()));
    assert!(rt.state.wa.project_tab_mut(id).unwrap().files_loading);
    key(&mut rt, Key::Enter);
    wait_for(&mut rt, "file-entry-large/zebra.rs");
    let project = rt.state.wa.project_tab_mut(id).unwrap();
    assert_eq!(project.selected_file.as_deref(), Some("large/zebra.rs"));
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
    click(&mut rt, "pull-tab-summary");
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
fn source_pull_requests_open_read_only_and_pin_the_project_and_revisions() {
    let fixture = Fixture::start();
    let (mut rt, _) = runtime_at(&fixture, true, 620.);
    rt.state.wa.show_pulls("source", "Demo", None);
    let id = rt.state.wa.active_tab().unwrap().id;
    wait_for(&mut rt, "pull-17");
    click(&mut rt, "pull-17");
    wait_for(&mut rt, "pull-tab-files");
    assert!(rt.find("pull-source").is_some());
    assert!(rt.find("pull-comment-input").is_none() && rt.find("pull-github").is_none());
    rt.state.wa.act_on_pull_request(id, PullRequestAction::Comment("blocked".into()));
    assert!(rt.state.wa.extra_mut(id).unwrap().pull.as_ref().unwrap().busy.is_none());
    click(&mut rt, "pull-tab-files");
    click(&mut rt, "pull-file-0");
    wait_for(&mut rt, "pull-file-diff");
    let pull = rt.state.wa.extra_mut(id).unwrap().pull.as_ref().unwrap();
    assert!(pull.patch_for("src/first.rs").is_some());
    rt.state.wa.show_pulls("source", "Demo", Some(("github.com", "example/demo", 17, crate::Page::Main)));
    assert_ne!(rt.state.wa.active_tab().unwrap().id, id);
    rt.state.wa.show_pulls("source", "Demo", Some(("source.tanstack.com", "example/demo", 17, crate::Page::Main)));
    assert_eq!(rt.state.wa.active_tab().unwrap().id, id);
}

#[test]
fn desktop_pull_requests_refresh_only_when_visible_and_keep_the_comment() {
    let fixture = Fixture::start();
    let (mut rt, files) = runtime(&fixture);
    let wa = &mut rt.state.wa;
    wa.show_pulls("demo", "Demo", Some(("github.com", "example/demo", 17, crate::Page::Main)));
    let id = wa.active_tab().unwrap().id;
    assert_ne!(id, files);
    wait_for(&mut rt, "pull-tab-summary");
    let wa = &mut rt.state.wa;
    wa.pull_comment_edit(id).insert("Draft comment");
    fixture.set_pull_revision(1);
    let due = Instant::now() + PULL_REFRESH;
    wa.refresh_visible_pulls(false, false, due);
    assert!(!wa.extra_mut(id).unwrap().pull.as_ref().unwrap().loading);
    wa.refresh_visible_pulls(false, true, due);
    let deadline = Instant::now() + Duration::from_secs(4);
    while wa.extra_mut(id).unwrap().pull.as_ref().unwrap().loading {
        wa.poll_project_views(true);
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(4));
    }
    let pull = wa.extra_mut(id).unwrap().pull.as_ref().unwrap();
    assert_eq!(pull.detail.as_ref().unwrap().summary.status, "merged");
    assert_eq!(pull.comment.text, "Draft comment");
    wa.refresh_visible_pulls(false, true, Instant::now() + PULL_REFRESH);
    assert!(!wa.extra_mut(id).unwrap().pull.as_ref().unwrap().loading);
    click(&mut rt, "pull-back");
    assert_eq!(rt.state.wa.return_to_chat.take(), Some(crate::Page::Main));
    let project = crate::Page::Project("demo-bot".into());
    rt.state.wa.show_pulls("demo", "Demo", Some(("github.com", "example/demo", 17, project.clone())));
    rt.invalidate();
    rt.frame(0.);
    assert_eq!(rt.state.wa.active_tab().unwrap().id, id);
    click(&mut rt, "pull-back");
    assert_eq!(rt.state.wa.return_to_chat.take(), Some(project));
    let wa = &mut rt.state.wa;
    wa.open_project("demo", "Demo");
    assert_eq!(wa.active_tab().unwrap().id, files);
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

#[test]
fn project_pr_diff_viewed_marks_follow_the_revision() {
    let mut pull = PullRequestState::new(17);
    let mut detail = PullRequestDetail { head_sha: "first".into(), ..Default::default() };
    accept_detail(&mut pull, detail.clone());
    pull.viewed.insert("src/lib.rs".into());
    pull.hide_viewed = true;
    assert!(!accept_detail(&mut pull, detail.clone()));
    assert!(pull.viewed.contains("src/lib.rs"));
    detail.base_sha = "revised-base".into();
    assert!(accept_detail(&mut pull, detail.clone()));
    assert!(pull.viewed.is_empty() && !pull.hide_viewed);
    pull.viewed.insert("src/lib.rs".into());
    detail.head_sha = "second".into();
    assert!(accept_detail(&mut pull, detail));
    assert!(pull.viewed.is_empty() && !pull.hide_viewed);
}

#[test]
fn inline_review_pins_both_sides_and_preserves_drafts_on_a_new_revision() {
    let fixture = Fixture::start();
    let (mut rt, _) = runtime_at(&fixture, true, 620.);
    rt.state.wa.show_pulls("source", "Demo", None);
    let id = rt.state.wa.active_tab().unwrap().id;
    wait_for(&mut rt, "pull-17");
    click(&mut rt, "pull-17");
    wait_for(&mut rt, "pull-tab-files");
    click(&mut rt, "pull-tab-files");
    click(&mut rt, "pull-file-0");
    wait_for(&mut rt, "pull-file-diff");
    for (key, message) in [("review-old-8","Before"),("review-new-8","After")] {
        click(&mut rt, key);
        assert!(rt.find("review-note").is_some());
        rt.key(KeyEvent { key: Key::Text(message.into()), mods: Mods::default() });
        rt.frame(1. / 60.);
    }
    click(&mut rt, "review-check");
    assert!(rt.find("review-submit").is_some());
    let pull = rt.state.wa.extra_mut(id).unwrap().pull.as_mut().unwrap();
    let body = pull.review_body("source".into()).unwrap();
    assert_eq!(body["comments"][0]["side"],"old");
    assert_eq!(body["comments"][0]["body"],"Before");
    assert_eq!(body["comments"][1]["side"],"new");
    assert_eq!(body["comments"][1]["body"],"After");
    assert_eq!(body, pull.review_body("source".into()).unwrap());
    let mut changed = pull.detail.clone().unwrap();
    changed.head_sha = "moved".into();
    accept_detail(pull, changed);
    assert!(!pull.review.confirming && !pull.reviewable());
    assert_eq!(pull.review.notes.len(),2);
    assert!(pull.review_body("source".into()).is_none());
}

#[test]
fn large_pull_request_file_lists_build_nearby_rows_and_reach_every_file() {
    const FILES: usize = 240;
    let fixture = Fixture::start();
    let (mut rt, id) = runtime_at(&fixture, true, 620.);
    rt.state.wa.show_pulls("source", "Demo", None);
    let id = rt.state.wa.active_tab().map_or(id, |tab| tab.id);
    wait_for(&mut rt, "pull-17");
    click(&mut rt, "pull-17");
    wait_for(&mut rt, "pull-tab-files");
    let pull = rt.state.wa.extra_mut(id).unwrap().pull.as_mut().unwrap();
    pull.detail.as_mut().unwrap().files = (0..FILES)
        .map(|i| super::super::models::PullRequestFile { path: format!("src/file-{i}.rs"), additions: 2, deletions: 1 })
        .collect();
    pull.viewed.extend((1..FILES).step_by(2).map(|i| format!("src/file-{i}.rs")));
    let settle = |rt: &mut Runtime<App>| for _ in 0..60 { rt.frame(1. / 60.); };
    let top = |rt: &Runtime<App>, row: usize| {
        let key = format!("pull-file-{row}");
        rt.elements().iter().find(|el| el.key.as_deref() == Some(&key)).map(|el| el.rect[1])
    };
    let built = |rt: &Runtime<App>| rt.elements().iter()
        .filter(|el| el.label.as_deref().is_some_and(|label| label.starts_with("Changes to "))).count();
    click(&mut rt, "pull-tab-files");
    settle(&mut rt);
    assert!(built(&rt) < FILES, "every row was built");
    let start = top(&rt, 0).unwrap();

    // Assistive technology hears the full count although only nearby rows exist.
    let tree = rt.accessibility_tree();
    let list = tree.nodes.iter().find(|(_, node)| node.label() == Some("Changed files")).unwrap();
    assert_eq!(list.1.size_of_set(), Some(FILES));

    // Unbuilt rows already take their exact space, so the scrollbar and later positions are right.
    let height = |rt: &Runtime<App>| rt.elements().iter()
        .find(|el| el.key.as_deref() == Some("pull-files-rows")).unwrap().rect[3];
    assert_eq!(height(&rt), 34. * FILES as f32);

    // Tab reaches every file in order, scrolling it into view, and Shift+Tab returns the same way.
    click(&mut rt, "pull-hide-viewed");
    click(&mut rt, "pull-hide-viewed");
    let back = KeyEvent { key: Key::Tab, mods: Mods { shift: true, ..Default::default() } };
    let mut step = |row: usize, event: KeyEvent| {
        rt.key(event);
        rt.frame(1. / 60.);
        assert_eq!(rt.presented_focus_key(), Some(format!("pull-file-{row}").as_str()));
        if row % 40 == 0 || row == FILES - 1 {
            settle(&mut rt);
            let y = top(&rt, row).unwrap();
            assert!((0. ..850.).contains(&y), "row {row} focused offscreen at {y}");
        }
    };
    for row in 0..FILES { step(row, Key::Tab.into()); }
    for row in (0..FILES - 1).rev() { step(row, back.clone()); }
    assert_eq!(height(&rt), 34. * FILES as f32);
    for _ in 0..5 { rt.wheel(300., 600., 120.); rt.frame(1. / 60.); }
    settle(&mut rt);
    assert_eq!(top(&rt, 0), Some(start));

    // Shift+Tab from before everything wraps to the final row, however far down it is.
    while rt.presented_focus_key().is_some_and(|key| key != format!("pull-file-{}", FILES - 1)) {
        key(&mut rt, back.clone());
        assert!(!rt.presented_focus_key().is_some_and(|key| key.starts_with("pull-file-"))
            || rt.presented_focus_key() == Some(format!("pull-file-{}", FILES - 1).as_str()));
    }
    for row in (FILES - 5..FILES - 1).rev() {
        key(&mut rt, back.clone());
        assert_eq!(rt.presented_focus_key(), Some(format!("pull-file-{row}").as_str()));
    }
    settle(&mut rt);

    // A row far down opens its own file.
    let row = (0..FILES).find(|&row| top(&rt, row).is_some_and(|y| y > 400.)).unwrap();
    assert!(row > 60);
    click(&mut rt, &format!("pull-file-{row}"));
    assert_eq!(rt.state.wa.pull_file(id), Some(format!("src/file-{row}.rs")));
    click(&mut rt, "pull-file-back");
    for _ in 0..90 { rt.wheel(300., 600., 120.); rt.frame(1. / 60.); }
    settle(&mut rt);

    // Hiding viewed files drops back to a list short enough to build whole, in source order.
    let pull = rt.state.wa.extra_mut(id).unwrap().pull.as_mut().unwrap();
    pull.viewed.extend((0..60).map(|i| format!("src/file-{i}.rs")));
    click(&mut rt, "pull-hide-viewed");
    settle(&mut rt);
    assert_eq!(built(&rt), 90);
    assert_eq!(top(&rt, 62).unwrap() - top(&rt, 60).unwrap(), 34.);
    assert!(top(&rt, 61).is_none());
}
