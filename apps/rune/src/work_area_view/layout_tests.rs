//! Slim-pane geometry for project Changes and the tab strip: long paths truncate beside their
//! line counts, the diff path never runs under its actions, and many tabs share the strip.

use crate::{
    appearance::ThemeColors,
    browser::Browser,
    host::{Connection, Host},
    work_area::{ProjectSubView, WorkAreaState, WorkTabKind},
    work_area_client::{ChangeFile, WorkAreaClient},
};
use rune::{Cx, El, Env, Runtime, col, runtime::ElementInfo};

struct Fixture {
    wa: WorkAreaState,
    browser: Browser,
    narrow: bool,
}

const LONG: &str = "apps/rune/src/work_area_project/view/an_exceptionally_long_component_file_name_for_layout.rs";

fn state(tabs: usize) -> WorkAreaState {
    let host = Host::new(
        Connection { endpoint: "http://127.0.0.1:1".into(), instance_id: String::new(), access_token: String::new() },
        None,
    )
    .unwrap();
    let mut wa = WorkAreaState::new(WorkAreaClient::unconfigured(), host);
    for i in 0..tabs {
        wa.open_project(&format!("p{i}"), &format!("A rather long project title number {i}"));
    }
    wa
}

fn with_changes(mut wa: WorkAreaState) -> WorkAreaState {
    let Some(WorkTabKind::Project(p)) = wa.tabs.last_mut().map(|t| &mut t.kind) else { panic!("project tab") };
    p.view = ProjectSubView::Changes;
    p.changes_loading = false;
    p.changes_files = vec![ChangeFile {
        path: LONG.into(),
        status: "modified".into(),
        previous_path: None,
        additions: Some(1234),
        deletions: Some(567),
    }].into();
    p.selected_change = Some(LONG.into());
    p.diff_loading = false;
    p.change_diff = Some("@@ -1 +1 @@\n-old\n+new\n".into());
    wa
}

fn view(s: &Fixture, _: &mut Cx<Fixture>) -> El {
    let c = ThemeColors::new(true);
    col().w_full().h_full().fill(c.panel).child(crate::work_area_view::view(
        s, &c, s.narrow, false, &Default::default(), |s| &s.wa, |s| &mut s.wa, |s| &s.browser, |s| &mut s.browser,
    ))
}

fn runtime(wa: WorkAreaState, narrow: bool, size: (f32, f32)) -> Runtime<Fixture> {
    let mut rt = Runtime::new(Fixture { wa, browser: Browser::new(), narrow }, view, size, Env::new(true, 1.));
    for _ in 0..4 {
        rt.frame(1. / 60.);
    }
    rt
}

fn rect(els: &[ElementInfo], key: &str) -> [f32; 4] {
    els.iter().find(|e| e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{key} missing")).target
}

fn overlaps(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] < b[0] + b[2] - 0.5 && b[0] < a[0] + a[2] - 0.5 && a[1] < b[1] + b[3] - 0.5 && b[1] < a[1] + a[3] - 0.5
}

#[test]
fn diff_path_and_actions_never_overlap_in_slim_panes() {
    for (narrow, width) in [(true, 340.), (true, 420.), (false, 760.), (false, 1100.)] {
        let rt = runtime(with_changes(state(1)), narrow, (width, 720.));
        let els = rt.elements();
        let path = rect(&els, "diff-viewer-path");
        let pane = rect(&els, "diff-viewer-header");
        assert!(path[0] + path[2] <= pane[0] + pane[2] + 0.5, "path inside the header at {width}");
        assert_icon_toolbar(&els, "changes-controls", "changes-refresh",
            &["diff-open-file", "diff-reference", "diff-toggle-wrap", "diff-copy"]);
    }
}

fn assert_icon_toolbar(els: &[ElementInfo], header: &str, refresh: &str, actions: &[&str]) {
    let pane = rect(els, header);
    let refresh = rect(els, refresh);
    let midline = refresh[1] + refresh[3] / 2.;
    assert!(pane[0] + pane[2] - refresh[0] - refresh[2] <= 11.);
    let mut end = pane[0];
    for key in actions {
        let [x, y, w, h] = rect(els, key);
        assert!(x >= end - 0.5 && x + w <= refresh[0] + 0.5, "{key} overlaps a neighbor");
        assert!((y + h / 2. - midline).abs() <= 0.5 && w <= 26., "{key} off toolbar line");
        end = x + w;
    }
}

#[test]
fn file_toolbar_keeps_the_filename_clear_of_all_actions() {
    for (narrow, width) in [(true, 340.), (false, 760.), (false, 1100.)] {
        let mut wa = state(1);
        let Some(WorkTabKind::Project(p)) = wa.tabs.last_mut().map(|t| &mut t.kind) else { panic!("project tab") };
        let path = format!("{LONG}.md");
        p.view = ProjectSubView::Files;
        p.selected_file = Some(path.clone());
        p.render_markdown = false;
        p.file_loading = false;
        p.file_content = Some(crate::work_area_client::FileResponse {
            path, kind: "text".into(), text: Some("# File preview".into()), ..Default::default()
        });
        let rt = runtime(wa, narrow, (width, 720.));
        let els = rt.elements();
        let path = rect(&els, "file-viewer-path");
        let actions = rect(&els, "file-viewer-actions");
        assert!(path[2] >= 30. && !overlaps(path, actions), "{width}: {path:?} {actions:?}");
        assert_icon_toolbar(&els, "file-viewer-header", "file-viewer-refresh",
            &["file-toggle-md", "file-toggle-wrap", "file-open-new-tab", "file-reference", "file-copy"]);
    }
}

#[test]
fn change_rows_keep_counts_clear_of_long_paths() {
    for (narrow, width) in [(true, 340.), (false, 1100.)] {
        let mut wa = with_changes(state(1));
        if let Some(WorkTabKind::Project(p)) = wa.tabs.last_mut().map(|t| &mut t.kind) {
            p.selected_change = None;
        }
        let rt = runtime(wa, narrow, (width, 720.));
        let els = rt.elements();
        let row = rect(&els, &format!("change-entry-{LONG}"));
        let path = rect(&els, &format!("change-path-{LONG}"));
        let counts: Vec<_> = els
            .iter()
            .filter(|e| e.text.as_deref().is_some_and(|t| t == "+1234" || t == "−567"))
            .map(|e| e.target)
            .collect();
        assert_eq!(counts.len(), 2, "both counts shown at {width}");
        assert!(path[0] + path[2] <= row[0] + row[2], "path inside the row at {width}");
        for count in counts {
            assert!(!overlaps(path, count), "path clear of counts at {width}: {path:?} {count:?}");
            assert!(count[0] + count[2] <= row[0] + row[2] + 0.5, "count inside the row at {width}");
        }
    }
}

#[test]
fn many_tabs_share_the_strip_instead_of_running_off_it() {
    let rt = runtime(state(6), false, (900., 600.));
    let els = rt.elements();
    let strip = rect(&els, "work-area-strip");
    let tabs: Vec<_> = els
        .iter()
        .filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("work-area-tab-") && !k.ends_with("-close")))
        .map(|e| e.target)
        .collect();
    assert_eq!(tabs.len(), 6);
    for tab in &tabs {
        assert!(tab[2] >= 84., "each tab keeps room for its title: {tab:?}");
        assert!(tab[0] >= strip[0] - 0.5 && tab[0] + tab[2] <= strip[0] + strip[2] + 0.5, "{tab:?} inside {strip:?}");
    }
}

#[test]
fn add_button_is_one_square_frame_without_tabs_and_evenly_inset_beside_them() {
    let rt = runtime(state(0), false, (900., 600.));
    let els = rt.elements();
    let add = rect(&els, "work-area-add");
    assert!((add[2] - add[3]).abs() < 0.5, "square: {add:?}");
    assert!(els.iter().all(|e| e.key.as_deref() != Some("work-area-strip")), "no empty well around the button");

    let rt = runtime(state(2), false, (900., 600.));
    let els = rt.elements();
    let add = rect(&els, "work-area-add");
    let strip = rect(&els, "work-area-strip");
    assert!((add[2] - add[3]).abs() < 0.5, "square: {add:?}");
    assert!((add[1] - strip[1]).abs() < 0.5 && (add[3] - strip[3]).abs() < 0.5, "same inset as the tabs");
}

fn press_link(rt: &mut Runtime<Fixture>, url: &str) {
    let link = rt.elements().into_iter()
        .find(|e| e.role == "link" && e.key.as_deref() == Some(url))
        .unwrap_or_else(|| panic!("no link for {url}"));
    let [x, y, w, h] = link.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    for _ in 0..4 {
        rt.frame(1. / 60.);
    }
}

#[test]
fn changelog_web_links_open_in_the_work_area_browser() {
    const BODY: &str = "See [the release](https://example.com/releases/1.8.0), [bad](javascript:alert(1)) and https://example.org/notes";
    fn changelog() -> WorkAreaState {
        let mut wa = state(1);
        let Some(WorkTabKind::Project(p)) = wa.tabs.last_mut().map(|t| &mut t.kind) else { panic!("project tab") };
        p.view = ProjectSubView::Changelog;
        (p.changelogs_loading, p.changelog_loading) = (false, false);
        p.changelogs = vec!["CHANGELOG.md".into()];
        p.changelog_content = Some(crate::work_area_client::FileResponse { kind: "text".into(), text: Some(BODY.into()), ..Default::default() });
        wa
    }
    for url in ["https://example.com/releases/1.8.0", "https://example.org/notes"] {
        let mut rt = runtime(changelog(), false, (900., 720.));
        assert!(!rt.state.wa.is_browser_visible());
        press_link(&mut rt, url);
        assert!(rt.state.wa.is_browser_visible(), "{url} must show the browser");
        assert_eq!(rt.state.wa.take_open_url().as_deref(), Some(url));
    }
    let mut rt = runtime(changelog(), false, (900., 720.));
    press_link(&mut rt, "javascript:alert(1)");
    assert!(rt.state.wa.take_open_url().is_none(), "unsafe schemes stay inert");
}

fn capture_context(rt: &mut Runtime<Fixture>, name: &str, width: u32) {
    if let Some(dir) = std::env::var_os("TOT_CONTEXT_CAPTURE") {
        let gpu = rune::Gpu::headless();
        let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        let target = rune::render::Offscreen::new(&gpu.device, width, 820);
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, rt);
        rune::render::write_png(&std::path::Path::new(&dir).join(format!("{name}-{width}.png")),
            width, 820, &target.read(&gpu.device)).unwrap();
    }
}

fn press_context(rt: &mut Runtime<Fixture>, key: &str) {
    let [x, y, w, h] = rect(&rt.elements(), key);
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    for _ in 0..15 { rt.frame(1. / 60.); }
}

#[test]
fn context_tiny_rows_keep_the_provider_total_and_raw_data() {
    use crate::work_area_context::{Category, Report};
    for (width, narrow) in [(620, false), (340, true)] {
        for remainder in [None, Some("Unattributed"), Some("System")] {
            let mut wa = state(0);
            wa.open_context();
            let mut categories = vec![];
            if let Some(label) = remainder {
                categories.push(Category { label: label.into(), tokens: 23_597, estimated: true, details: vec![] });
            }
            categories.push(Category { label: "Messages".into(), tokens: 14, estimated: true, details: vec![] });
            let report = Report { used: Some(23_611), limit: Some(1_048_576), input: None, cached: None, turns: vec![], categories, requests: vec![] };
            let raw = serde_json::to_string_pretty(&report).unwrap();
            wa.context_mut().unwrap().report = Some(report);
            let mut rt = runtime(wa, narrow, (width as f32, 820.));
            let els = rt.elements();
            let text: Vec<_> = els.iter().filter(|e| !e.exiting).filter_map(|e| e.text.as_deref()).collect();
            assert!(text.contains(&"2.3%") && text.contains(&"14") && text.contains(&"<0.1%"));
            assert!(!text.iter().any(|s| s.contains("Unattributed") || s.contains("100%")));
            let rows: Vec<_> = els.iter().filter_map(|e| e.key.as_deref()).filter(|k| k.starts_with("context-row-")).collect();
            if remainder == Some("System") {
                assert!(text.contains(&">99.9%"));
                assert!(rows.contains(&"context-row-System") && rows.contains(&"context-row-Messages"));
            } else {
                assert!(text.iter().any(|s| s.contains("23,597")));
                assert_eq!(rows, ["context-row-Messages"]);
                assert!(!els.iter().any(|e| e.key.as_deref() == Some("context-tiles")));
                let [x, _, w, _] = rect(&els, "context-coverage");
                assert!(x >= 0. && x + w <= width as f32 + 0.5);
            }
            for key in ["context-row-Messages", "context-refresh"] {
                let [x, _, w, _] = rect(&els, key);
                assert!(x >= 0. && x + w <= width as f32 + 0.5, "{key} at {width}");
            }
            if remainder.is_none() { capture_context(&mut rt, "context-sparse", width); }
            press_context(&mut rt, "context-raw");
            assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some(raw.as_str())));
            press_context(&mut rt, "context-raw");
            assert!(rt.elements().iter().any(|e| !e.exiting && e.key.as_deref() == Some("context-row-Messages")));
        }
    }
}

#[test]
fn context_report_fits_the_work_pane() {
    use crate::work_area_context::{Category, Report, Turn};
    for (width, narrow) in [(620, false), (340, true)] {
        let mut wa = state(0);
        wa.open_context();
        wa.open_context();
        assert_eq!(wa.tabs.len(), 1);
        let mut used = 0;
        let turns = [4800, 1100, 1850, 2380, 1180, 2500, 1390, 1840, 2700, 1050, 700, 1500, 2360, 3100, 4100, 750, 820, 880]
            .into_iter().enumerate().map(|(i, added)| {
                used += added;
                Turn { ordinal: i as u64 + 1, used, limit: Some(262144), input: Some(used - 100),
                    cached: Some((used - 100) * 86 / 100), output: Some(100), reasoning: None, updated: String::new() }
            }).collect();
        let categories = [("Shell", 11200), ("Project context", 7700), ("Tools", 5600), ("Messages", 4600),
            ("Unattributed", used - 32100), ("Files", 2200), ("System", 800)]
            .into_iter().map(|(label,tokens)| Category {label: label.into(), tokens, estimated: true,
                details: vec![crate::work_area_context::ContextPart {label: "Commands".into(), tokens, count: 4}]}).collect();
        let requests = serde_json::from_str(r#"[
            {"ordinal":18,"requestedAt":"now","input":348016,"cached":341730,"uncached":6286,"partial":false,"shared":false,
             "roles":[{"role":"main","label":"Main","input":102000,"cached":100344,"uncached":1656,"partial":false},
                      {"role":"lead","label":"Lead","input":160000,"cached":157119,"uncached":2881,"partial":false},
                      {"role":"thread","label":"Thread","input":86016,"cached":84267,"uncached":1749,"partial":false}]},
            {"ordinal":16,"requestedAt":"before","input":111,"cached":null,"uncached":null,"partial":true,"shared":false,
             "roles":[{"role":"main","label":"Main","input":111,"cached":null,"uncached":null,"partial":true}]}
        ]"#).unwrap();
        wa.context_mut().unwrap().report = Some(Report { used: Some(used), limit: Some(262144),
            input: Some(used - 100), cached: Some((used - 100) * 86 / 100), turns, categories, requests });
        let mut rt = runtime(wa, narrow, (width as f32, 820.));
        let els = rt.elements();
        let ledger = rect(&els, "context-requests");
        assert!(ledger[0] >= 0. && ledger[0] + ledger[2] <= width as f32);
        assert!(els.iter().any(|e| e.text.as_deref() == Some("6,286")));
        press_context(&mut rt, "context-older");
        assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some("—")));
        press_context(&mut rt, "context-newer");
        assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some("341,730")));
        let cards:Vec<_>=els.iter().filter(|e|e.key.as_deref().is_some_and(|k|k.starts_with("context-tile-")) && !e.exiting).collect();
        assert_eq!(cards.len(), 4);
        assert!(els.iter().all(|e| e.key.as_deref() != Some("context-row-Unattributed")));
        assert!(els.iter().any(|e| e.key.as_deref() == Some("context-row-System")));
        for (i,card) in cards.iter().enumerate(){
            assert!(cards[..i].iter().all(|other|!overlaps(card.target,other.target)));
            if narrow { assert!(card.target[2] > 140.); }
        }
        let raw = rect(&els, "context-raw");
        let save = rect(&els, "context-export");
        assert!(!overlaps(raw,save) && save[0]+save[2] <= width as f32);
        let tiles = rect(&els, "context-tiles");
        let shell = rect(&els, "context-tile-Shell");
        assert!(shell[2] > 50. && shell[0] >= tiles[0] && shell[0]+shell[2] <= tiles[0]+tiles[2]);
        for (key, visible) in [("context-tile-Shell", true), ("context-tile-Shell", false),
                                ("context-row-Shell", true)] {
            press_context(&mut rt, key);
            let els = rt.elements();
            assert_eq!(els.iter().any(|e| !e.exiting && e.key.as_deref() == Some("context-details-Shell")), visible, "{key} {width}");
            if visible {
                let info = rect(&els, "context-details-Shell");
                assert!(info[0] >= 0. && info[0] + info[2] <= width as f32);
                assert!(els.iter().any(|e| e.text.as_deref() == Some("×4")));
            }
        }
        capture_context(&mut rt, "context", width);
    }
}
