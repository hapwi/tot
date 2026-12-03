//! Team opens a dismissible project roster in the conversation's place at every layout,
//! beside the Work area too, without closing the Work area.

use super::super::{Page, on_key, view};
use crate::tests::{find, press, settle, state};
use rune::{Env, Key, KeyEvent, Runtime};

fn escape() -> KeyEvent {
    KeyEvent { key: Key::Escape, mods: Default::default() }
}

fn focused(rt: &Runtime<super::State>) -> Option<String> {
    rt.elements().into_iter().find(|e| e.focused).and_then(|e| e.key)
}

#[test]
fn team_opens_beside_the_split_work_area_and_closes_without_closing_it() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (1400., 860.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.frame(0.);
    rt.state.open_work_area();
    rt.invalidate();
    settle(&mut rt);
    let bench = &rt.state.work_area_state.bench;
    assert!(bench.split(), "Work area sits beside the conversation: wide {} expanded {}", bench.wide.get(), bench.expanded);
    assert!(find(&rt, "work-area-page").is_some() && find(&rt, "project-team").is_none());

    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(find(&rt, "project-team").is_some(), "Team shows beside the Work area");
    assert!(find(&rt, "work-area-page").is_some() && rt.state.work_area);
    assert!(find(&rt, "team/child").is_some(), "workers are listed");
    assert_eq!(focused(&rt).as_deref(), Some("close-team"));

    rt.key(escape());
    settle(&mut rt);
    assert!(!rt.state.show_team && find(&rt, "project-team").is_none());
    assert!(rt.state.work_area, "Escape closes Team before the Work area");
    assert_eq!(rt.state.page, Page::Project("project".into()));

    press(&mut rt, "open-team");
    settle(&mut rt);
    assert!(rt.state.back(), "window Back also dismisses the roster");
    assert!(!rt.state.show_team && rt.state.work_area);
    rt.invalidate();
    settle(&mut rt);

    press(&mut rt, "open-team");
    settle(&mut rt);
    press(&mut rt, "team/child");
    settle(&mut rt);
    assert!(matches!(rt.state.page, Page::Worker { .. }), "selecting a worker opens it");
    assert!(rt.state.work_area && !rt.state.show_team);
}

#[test]
fn team_with_an_empty_roster_shows_an_empty_state_and_closes() {
    for size in [(900., 760.), (390., 844.)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.catalog.project_bots[0].workers.clear();
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.frame(0.);
        press(&mut rt, "open-team");
        settle(&mut rt);
        assert!(find(&rt, "project-team").is_some(), "{size:?}");
        assert!(find(&rt, "team-empty").is_some(), "{size:?}");
        press(&mut rt, "close-team");
        settle(&mut rt);
        assert!(find(&rt, "project-team").is_none() && find(&rt, "open-team").is_some(), "{size:?}");
    }
}
