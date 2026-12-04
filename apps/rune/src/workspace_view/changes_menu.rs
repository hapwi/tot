use super::*;
use rune::Latest;
use serde::Deserialize;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    items: Vec<ChangedProject>,
    #[serde(default)]
    unavailable: Vec<SkippedProject>,
    #[serde(default)]
    non_git: Vec<SkippedProject>,
    #[serde(default)]
    truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangedProject {
    project_id: String,
    title: String,
    additions: u64,
    deletions: u64,
    truncated: bool,
}

#[derive(Deserialize)]
struct SkippedProject {
    title: String,
    error: Option<String>,
}

#[derive(Default)]
pub(crate) struct ChangesMenu {
    pub open: bool,
    show_skipped: bool,
    data: Option<Inventory>,
    error: Option<String>,
    read: Latest<Result<Inventory, String>>,
    checked: Option<Instant>,
}

impl ChangesMenu {
    pub fn toggle(&mut self, host: &crate::host::Host, wake: Option<&rune::Waker>) {
        self.open = !self.open;
        self.show_skipped = false;
        if self.open && self.checked.is_none_or(|when| when.elapsed() >= Duration::from_secs(30)) {
            self.refresh(host, wake);
        }
    }

    fn refresh(&mut self, host: &crate::host::Host, wake: Option<&rune::Waker>) {
        if self.read.is_pending() {
            return;
        }
        if let Some(wake) = wake {
            self.read.set_waker(wake.clone());
        }
        self.error = None;
        let host = host.clone();
        self.read.request((), move |_| host.changed_projects());
    }

    pub fn poll(&mut self) -> bool {
        match self.read.take() {
            Some(Ok(data)) => {
                self.data = Some(data);
                self.checked = Some(Instant::now());
            }
            Some(Err(error)) => {
                self.checked = None;
                self.error = Some(error);
            }
            None => return false,
        }
        self.open
    }
}

fn control(title: &str, c: &Colors) -> El {
    row().px(8.).min_h(30.).min_w(0.).gap(8.).items_center()
        .radius(6.).hover_fill(c.hover).focus_fill(c.hover)
        .focus_ring(0., 0., c.hover).role("button").label(title).focusable(true)
        .cursor(Cursor::Pointer)
}

pub(super) fn overlay(s: &State, c: &Colors, width: f32, height: f32, top: f32, anchor_end: f32) -> El {
    let menu = &s.changes_menu;
    let mut list = col().w_full().gap(2.).min_h(0.).shrink().scroll(ScrollSpec { stick_bottom: false });
    if let Some(data) = &menu.data {
        for item in &data.items {
            let id = item.project_id.clone();
            let title = item.title.clone();
            let suffix = if item.truncated { "+" } else { "" };
            list = list.child(control(&title, c)
                .key(format!("changed-project/{id}")).w_full()
                .child(label(&title, NAV_ITEM, c.text).min_w(0.).shrink().grow(1.).max_lines(1))
                .child(label(&format!("+{}{}", item.additions, suffix), META, if item.additions > 0 { c.working } else { c.muted }))
                .child(label(&format!("−{}{}", item.deletions, suffix), META, if item.deletions > 0 { c.error } else { c.muted }))
                .on_press(move |s: &mut State| {
                    s.changes_menu.open = false;
                    s.open_work_area();
                    let wa = &mut s.work_area_state;
                    wa.open_project(&id, &title);
                    if let Some(tab) = wa.active_tab() {
                        wa.set_project_view(tab.id, crate::work_area::ProjectSubView::Changes);
                    }
                }));
        }
        if data.items.is_empty() {
            list = list.child(empty_state(c, &ICON_CHANGES, "No local changes"));
        }
        let skipped = data.unavailable.len() + data.non_git.len();
        if skipped > 0 {
            list = list.child(control("Toggle skipped projects", c)
                .child(label(&format!("Skipped projects ({skipped})"), META, c.secondary))
                .on_press(|s: &mut State| s.changes_menu.show_skipped = !s.changes_menu.show_skipped));
            if menu.show_skipped {
                for item in data.unavailable.iter().chain(&data.non_git) {
                    let reason = item.error.as_deref().unwrap_or("No Git repository");
                    list = list.child(label(&format!("{} · {reason}", item.title), META, c.muted).wrap().px(8.));
                }
            }
        }
        if data.truncated {
            list = list.child(label("Showing the first 100 projects", META, c.muted).px(8.));
        }
    } else if menu.error.is_none() {
        list = list.child(label("Checking projects…", META, c.secondary).padding(8.).role("status"));
    }
    if let Some(error) = &menu.error {
        list = list.child(label(error, META, c.secondary).wrap().padding(8.).role("alert"));
    }
    let header = row().w_full().items_center().gap(8.).pl(8.)
        .child(label("Project changes", LABEL, c.text).grow(1.))
        .child(control("Refresh project changes", c).key("changes-refresh")
            .disabled(menu.read.is_pending()).child(label("Refresh", META, c.secondary))
            .on_press(|s: &mut State| s.changes_menu.refresh(&s.host, s.wake.as_ref())));
    let card_w = (width - 16.).clamp(1., 320.);
    let left = (anchor_end - card_w).clamp(8., (width - card_w - 8.).max(8.));
    let card = floating_surface(col().key("changes-menu")
        // Leave the native page mounted; only mask the part behind this card.
        .on_drawn_layout_tx(|s: &mut State, rect, tx| {
            s.browser.chrome_popup(Some(rect));
            tx.live_only();
        })
        .absolute(left, top)
        .w(card_w).max_h((height - top - 8.).max(1.))
        .padding(6.).gap(4.).child(header).child(list), c, 11.);
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .child(el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .on_background_press(|s: &mut State| s.changes_menu.open = false))
        .child(card)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{find, press, settle, state};
    use crate::work_area::{ProjectSubView, WorkTabKind};
    use rune::{Env, Runtime};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn changes_menu_reads_the_inventory_and_opens_the_chosen_project_diff() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut state = state(&format!("http://{}", listener.local_addr().unwrap()), false);
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&socket).read_line(&mut line).unwrap();
            assert!(line.starts_with("GET /api/workbench/changed-projects "));
            let data = r#"{"items":[{"projectId":"registered-id","title":"Notes","additions":4,"deletions":2,"truncated":false}],"unavailable":[]}"#;
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}", data.len()).unwrap();
        });
        state.open_project_changes();
        let start = Instant::now();
        while !state.changes_menu.poll() {
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(4));
        }
        server.join().unwrap();
        let mut rt = Runtime::new(state, super::super::view, (960., 640.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "changes-menu").is_some());
        press(&mut rt, "changed-project/registered-id");
        let tab = rt.state.work_area_state.active_tab().unwrap();
        let WorkTabKind::Project(project) = &tab.kind else { panic!("expected project changes") };
        assert!(rt.state.work_area && !rt.state.changes_menu.open);
        assert_eq!(project.project_id, "registered-id");
        assert_eq!(project.view, ProjectSubView::Changes);
    }
}
