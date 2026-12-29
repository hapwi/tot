//! Launcher geometry: centred in wide panes, scrolling from the top in short or narrow ones,
//! one shared glyph/label/trailing column for actions and projects, and the in-place search.

use super::{COLUMN_W, GUTTER, NARROW_GUTTER};
use crate::{
    appearance::ThemeColors,
    browser::Browser,
    host::{Connection, Host},
    work_area::WorkAreaState,
    work_area_client::{HostProject, WorkAreaClient},
};
use rune::{Cx, El, Env, Runtime, TextEdit, col, runtime::ElementInfo};

pub(crate) struct Fixture {
    pub wa: WorkAreaState,
    pub browser: Browser,
    pub dark: bool,
    pub marks: std::collections::HashMap<String, Option<rune::Image>>,
}

pub(crate) const NARROW_BELOW: f32 = 560.;

pub(crate) fn fixture(projects: usize, dark: bool) -> Fixture {
    let host = Host::new(
        Connection { endpoint: "http://127.0.0.1:1".into(), instance_id: String::new(), access_token: String::new() },
        None,
    )
    .unwrap();
    let mut wa = WorkAreaState::new(WorkAreaClient::unconfigured(), host);
    let names = [
        "agent-skills", "baby", "builtbypete", "Daily Golf", "forever5k", "Hapstack", "Hex Keyboard",
        "imsg-linux", "Mail Bridge", "Matt-0003", "mix-and-mingle", "mods-for-t3-code",
    ];
    wa.catalog_projects = (0..projects)
        .map(|i| HostProject {
            id: format!("p{i}"),
            title: names.get(i).map_or_else(|| format!("project-{i:02}"), |n| n.to_string()),
            workspace_root: None,
        })
        .collect();
    wa.context_project_id = (projects > 1).then(|| "p1".into());
    Fixture { wa, browser: Browser::new(), dark, marks: Default::default() }
}

pub(crate) fn fixture_view(s: &Fixture, cx: &mut Cx<Fixture>) -> El {
    let c = ThemeColors::new(s.dark);
    let narrow = cx.window_size().0 < NARROW_BELOW;
    col().w_full().h_full().fill(c.panel).child(crate::work_area_view::view(
        s,
        &c,
        narrow,
        false,
        &s.marks,
        |s| &s.wa,
        |s| &mut s.wa,
        |s| &s.browser,
        |s| &mut s.browser,
    ))
}

pub(crate) fn runtime(projects: usize, dark: bool, size: (f32, f32)) -> Runtime<Fixture> {
    let mut rt = Runtime::new(fixture(projects, dark), fixture_view, size, Env::new(dark, 1.));
    for _ in 0..3 {
        rt.frame(1. / 60.);
    }
    rt
}

fn rect(els: &[ElementInfo], key: &str) -> [f32; 4] {
    els.iter().find(|e| e.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{key} missing")).rect
}

fn rects(els: &[ElementInfo], prefix: &str) -> Vec<[f32; 4]> {
    els.iter().filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with(prefix))).map(|e| e.rect).collect()
}

#[test]
fn launcher_reopens_a_page_after_the_last_tab_closed() {
    for width in [375., 900.] {
        let mut rt = runtime(0, true, (width, 680.));
        assert!(rt.find("launcher-reopen").is_none());
        rt.state.browser.new_tab("https://docs.example.org/");
        rt.state.browser.close_tab(0);
        rt.invalidate();
        for _ in 0..18 { rt.frame(1. / 60.); }
        let [left, top, w, h] = rect(&rt.elements(), "launcher-reopen");
        let (x, y) = (left + w / 2., top + h / 2.);
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.);
        assert!(rt.state.wa.is_browser_visible(), "width {width} at ({x}, {y})");
        assert_eq!(rt.state.browser.tabs[0].url, "https://docs.example.org/");
    }
}

#[test]
fn launcher_centres_in_wide_panes_with_equal_gutters() {
    for dark in [true, false] {
        for (size, projects) in [((960., 720.), 6), ((1400., 900.), 3), ((960., 720.), 0)] {
            let rt = runtime(projects, dark, size);
            let els = rt.elements();
            let [bx, by, bw, bh] = rect(&els, "work-area-body");
            let [x, y, w, h] = rect(&els, "work-area-launcher");
            let (left, right) = (x - bx, bx + bw - x - w);
            let (top, bottom) = (y - by, by + bh - y - h);
            assert!((w - (COLUMN_W + 2. * GUTTER)).abs() <= 0.5, "{size:?}: column {w}");
            assert!((left - right).abs() <= 1., "{size:?}: gutters {left} / {right}");
            assert!((top - bottom).abs() <= 1. && top > GUTTER, "{size:?} {projects}: top {top} bottom {bottom}");
        }
    }
}

#[test]
fn short_panes_start_at_the_top_and_scroll_to_the_last_project() {
    let mut rt = runtime(27, true, (960., 380.));
    let els = rt.elements();
    let [_, by, _, bh] = rect(&els, "work-area-body");
    let [_, y, _, h] = rect(&els, "work-area-launcher");
    assert!((y - by).abs() <= 0.5 && h > bh, "content {y}+{h} in body {by}+{bh}");
    let all = rect(&els, "launcher-project-p26");
    assert!(all[1] > by + bh, "last row starts below the fold");
    for _ in 0..8 {
        rt.wheel(480., by + bh / 2., -120.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    let well = rect(&rt.elements(), "work-area-launcher-projects");
    for _ in 0..20 {
        rt.wheel(480., well[1] + well[3] / 2., -120.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    let all = rect(&rt.elements(), "launcher-project-p26");
    assert!(all[1] >= by && all[1] + all[3] <= by + bh + 0.5, "last row {all:?} visible in {by}+{bh}");
}

#[test]
fn launcher_keeps_search_in_place_while_scrolling_projects() {
    let mut rt = runtime(27, true, (960., 900.));
    let els = rt.elements();
    let search = rect(&els, "launcher-project-search");
    let well = rect(&els, "work-area-launcher-projects");
    assert!(well[3] <= super::PROJECT_LIST_MAX_H);
    for _ in 0..12 {
        rt.wheel(well[0] + 20., well[1] + well[3] / 2., -120.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    let els = rt.elements();
    let last = rect(&els, "launcher-project-p26");
    assert!(last[1] >= well[1] && last[1] + last[3] <= well[1] + well[3] + 0.5);
    assert_eq!(rect(&els, "launcher-project-search"), search);

    rt.pointer_down(search[0] + 10., search[1] + search[3] / 2.);
    rt.pointer_up(search[0] + 10., search[1] + search[3] / 2.);
    rt.frame(0.);
    rt.key(rune::KeyEvent { key: rune::Key::Text("project".into()), mods: Default::default() });
    settle(&mut rt);
    let els = rt.elements();
    let well = rect(&els, "work-area-launcher-projects");
    let first_result = rect(&els, "launcher-project-p12");
    assert!(first_result[1] >= well[1] && first_result[1] + first_result[3] <= well[1] + well[3]);
}

#[test]
fn launcher_displays_cached_project_artwork() {
    let mut rt = runtime(6, true, (960., 900.));
    let capture = |rt: &mut Runtime<Fixture>| {
        rt.capture_subtree_pixels("launcher-project-p0").unwrap().to_rgba().unwrap().2
    };
    let initials = capture(&mut rt);
    let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
    let image = cache.load(&include_bytes!("../../../../public/favicon.png")[..]);
    image.wait().unwrap();
    rt.state.marks.insert("p0".into(), Some(image));
    settle(&mut rt);
    assert_ne!(capture(&mut rt), initials);
}

#[test]
fn narrow_panes_fill_the_width_without_extra_copy_or_shortcuts() {
    let rt = runtime(4, false, (260., 760.));
    let els = rt.elements();
    let [bx, _, bw, _] = rect(&els, "work-area-body");
    let [x, _, w, _] = rect(&els, "work-area-launcher");
    assert!((x - bx).abs() <= 0.5 && (w - bw).abs() <= 0.5);
    let actions = rect(&els, "work-area-launcher-actions");
    assert!((actions[0] - (bx + NARROW_GUTTER)).abs() <= 0.5 && (actions[2] - (bw - 2. * NARROW_GUTTER)).abs() <= 0.5);
    let sim = rect(&els, "launcher-simulator");
    assert_eq!(sim[3], 52., "one compact Simulator action: {sim:?}");
    assert!(rects(&els, "launcher-keycap-").is_empty());
    for r in rects(&els, "launcher-") {
        assert!(r[0] >= bx && r[0] + r[2] <= bx + bw + 0.5, "{r:?} overflows {bx}+{bw}");
    }
}

#[test]
fn actions_and_projects_share_glyph_and_trailing_columns() {
    let rt = runtime(27, true, (960., 900.));
    let els = rt.elements();
    assert!(!els.iter().any(|e| matches!(e.key.as_deref(), Some("launcher-project" | "launcher-agent" | "launcher-keycap-A"))));
    let rows: Vec<_> = els
        .iter()
        .filter(|e| {
            e.key.as_deref().is_some_and(|k| {
                ["launcher-browser", "launcher-simulator"].contains(&k)
                    || is_project_row(k)
            })
        })
        .collect();
    assert_eq!(rows.len(), 2 + 27, "two tools and every project listed in place");
    let x0 = rows[0].rect[0];
    let w0 = rows[0].rect[2];
    for r in &rows {
        assert!((r.rect[0] - x0).abs() <= 0.5 && (r.rect[2] - w0).abs() <= 0.5, "{:?}", r.key);
        assert!(r.focusable && r.role == "button", "{:?}", r.key);
    }
    let wells = [rect(&els, "work-area-launcher-actions"), rect(&els, "work-area-launcher-projects")];
    assert_eq!((wells[0][0], wells[0][2]), (wells[1][0], wells[1][2]));
}

fn is_project_row(key: &str) -> bool {
    key.strip_prefix("launcher-project-").is_some_and(|id| id.starts_with('p'))
}

fn project_rows(rt: &Runtime<Fixture>) -> Vec<String> {
    let mut rows: Vec<_> = rt
        .elements()
        .into_iter()
        .filter_map(|e| e.key.filter(|k| is_project_row(k)).map(|k| (e.rect[1], k)))
        .collect();
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    rows.into_iter().map(|(_, k)| k).collect()
}

fn settle(rt: &mut Runtime<Fixture>) {
    rt.invalidate();
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
}

#[test]
fn search_filters_the_full_list_in_place_keeping_recent_order() {
    let mut rt = runtime(27, true, (960., 900.));
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("launcher-project-search")));
    let all = project_rows(&rt);
    assert_eq!(all.len(), 27);
    assert_eq!(all[0], "launcher-project-p0", "most recent first");

    rt.state.wa.launcher_filter = TextEdit::new("MA");
    settle(&mut rt);
    // "Mail Bridge" and "Matt-0003", in the catalog order.
    assert_eq!(project_rows(&rt), ["launcher-project-p8", "launcher-project-p9"]);
    assert!(rt.state.wa.picker.is_none(), "no separate picker");

    rt.state.wa.launcher_filter = TextEdit::new("zzz");
    settle(&mut rt);
    assert!(project_rows(&rt).is_empty());
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("launcher-projects-empty")));
}

#[test]
fn large_launcher_mounts_a_window_and_keyboard_reaches_the_last_project() {
    use rune::{Key, KeyEvent};
    let mut rt = runtime(2000, true, (960., 900.));
    let rows = project_rows(&rt);
    assert!(rows.len() < 64, "built {} project rows", rows.len());
    assert_eq!(rows[0], "launcher-project-p0");
    let key = |rt: &mut Runtime<Fixture>, key| {
        rt.key(KeyEvent { key, mods: Default::default() });
        settle(rt);
    };
    let search = rect(&rt.elements(), "launcher-project-search");
    rt.pointer_down(search[0] + 10., search[1] + search[3] / 2.);
    rt.pointer_up(search[0] + 10., search[1] + search[3] / 2.);
    rt.frame(0.);
    key(&mut rt, Key::Down);
    key(&mut rt, Key::End);
    let focused = |rt: &Runtime<Fixture>| rt.elements().into_iter().find(|e| e.focused).and_then(|e| e.key);
    assert_eq!(focused(&rt).as_deref(), Some("launcher-project-p1999"));
    let well = rect(&rt.elements(), super::PROJECTS_VIEWPORT);
    let last = rect(&rt.elements(), "launcher-project-p1999");
    assert!(last[1] >= well[1] && last[1] + last[3] <= well[1] + well[3] + 0.5);
    crate::tests::capture_surface(&mut rt, "launcher-end", 960, 900);
    key(&mut rt, Key::Up);
    assert_eq!(focused(&rt).as_deref(), Some("launcher-project-p1998"));
    key(&mut rt, Key::Home);
    assert_eq!(focused(&rt).as_deref(), Some("launcher-project-p0"));
    let first = rect(&rt.elements(), "launcher-project-p0");
    assert!(first[1] >= well[1] && first[1] + first[3] <= well[1] + well[3] + 0.5);
    rt.state.wa.launcher_filter = TextEdit::new("1999");
    settle(&mut rt);
    assert_eq!(project_rows(&rt), ["launcher-project-p1999"]);
}

#[test]
fn empty_catalog_keeps_its_message_in_the_projects_section() {
    let rt = runtime(0, true, (960., 720.));
    let els = rt.elements();
    let actions = rect(&els, "work-area-launcher-actions");
    let empty = rect(&els, "launcher-projects-empty");
    assert!(empty[1] > actions[1] + actions[3]);
    assert!(!els.iter().any(|e| e.key.as_deref() == Some("launcher-project-search")));
}
