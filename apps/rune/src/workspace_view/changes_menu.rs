use super::*;
use rune::Latest;
use serde::Deserialize;
use std::sync::mpsc;

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    next: Option<String>,
    items: Vec<ChangedProject>,
    #[serde(default)]
    unavailable: Vec<SkippedProject>,
    #[serde(default)]
    non_git: Vec<SkippedProject>,
    #[serde(default)]
    truncated: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangedProject {
    project_id: String,
    target: Option<String>,
    branch: Option<String>,
    title: String,
    additions: u64,
    deletions: u64,
    truncated: bool,
}

#[derive(Clone, Deserialize)]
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
    progress: Option<mpsc::Receiver<Inventory>>,
    cache_identity: String,
}

impl ChangesMenu {
    // Once per host session, after the initial chat load. Opening the menu
    // joins this scan if it is still running, otherwise refreshes in place.
    pub fn prewarm(&mut self, host: &crate::host::Host, wake: Option<&rune::Waker>) {
        if self.cache_identity != host.cache_identity {
            self.refresh(host, wake);
        }
    }

    pub fn toggle(&mut self, host: &crate::host::Host, wake: Option<&rune::Waker>) {
        self.open = !self.open;
        self.show_skipped = false;
        if self.open {
            self.refresh(host, wake);
        }
    }

    fn refresh(&mut self, host: &crate::host::Host, wake: Option<&rune::Waker>) {
        if self.cache_identity != host.cache_identity {
            self.read.cancel();
            self.data = None;
            self.cache_identity.clone_from(&host.cache_identity);
        }
        if self.read.is_pending() {
            return;
        }
        if let Some(wake) = wake {
            self.read.set_waker(wake.clone());
        }
        self.error = None;
        let host = host.clone();
        let (tx, rx) = mpsc::channel();
        self.progress = Some(rx);
        let wake = wake.cloned();
        self.read.request((), move |_| {
            let mut result = Inventory::default();
            let mut cursor = "start".to_owned();
            // The host caps the inventory at 200 checkouts. Bound even a broken cursor.
            for _ in 0..200 {
                let mut page = host.changed_projects(&cursor)?;
                let next = page.next.take();
                if next.is_some() {
                    tx.send(page.clone()).map_err(|_| "Scan cancelled".to_owned())?;
                    if let Some(wake) = &wake { wake(); }
                }
                result.items.extend(page.items);
                result.unavailable.extend(page.unavailable);
                result.non_git.extend(page.non_git);
                result.truncated |= page.truncated;
                let Some(next) = next else { return Ok(result) };
                cursor = next;
            }
            Err("Too many pages of project changes.".to_owned())
        });
    }

    pub fn poll(&mut self) -> bool {
        if let Some(result) = self.read.take() {
            self.progress = None;
            match result {
                Ok(data) => self.data = Some(data),
                Err(error) => self.error = Some(error),
            }
            return self.open;
        }
        let Some(rx) = &self.progress else { return false };
        let mut changed = false;
        // Keep cached rows until a complete scan confirms which ones disappeared.
        for page in rx.try_iter() {
            changed = true;
            let data = self.data.get_or_insert_with(Inventory::default);
            for item in page.items {
                if let Some(old) = data.items.iter_mut().find(|old| {
                    old.project_id == item.project_id && old.target == item.target
                }) {
                    *old = item;
                } else {
                    data.items.push(item);
                }
            }
        }
        changed && self.open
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
            let target = item.target.clone().unwrap_or_else(|| "checkout".into());
            let name = item.branch.as_ref().map_or_else(|| title.clone(), |branch| format!("{title} · {branch}"));
            let key = item.target.as_ref().map_or_else(|| format!("changed-project/{id}"), |t| format!("changed-project/{id}/{t}"));
            list = list.child(control(&name, c)
                .key(key).w_full()
                .child(label(&name, NAV_ITEM, c.text).min_w(0.).shrink().grow(1.).max_lines(1))
                .child(label(&format!("+{}{}", item.additions, suffix), META, if item.additions > 0 { c.working } else { c.muted }))
                .child(label(&format!("−{}{}", item.deletions, suffix), META, if item.deletions > 0 { c.error } else { c.muted }))
                .on_press(move |s: &mut State| {
                    s.changes_menu.open = false;
                    s.open_work_area();
                    let wa = &mut s.work_area_state;
                    wa.open_project(&id, &title);
                    wa.select_target(&target);
                    if let Some(tab) = wa.active_tab() {
                        wa.set_project_view(tab.id, crate::work_area::ProjectSubView::Changes);
                    }
                }));
        }
        if data.items.is_empty() && !menu.read.is_pending() && menu.error.is_none() {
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
            list = list.child(label("Project or worktree scan limit reached", META, c.muted).px(8.));
        }
    }
    if menu.read.is_pending() {
        let status = if menu.data.is_some() { "Updating changes…" } else { "Checking projects…" };
        list = list.child(label(status, META, c.secondary).padding(8.).role("status"));
    }
    if let Some(error) = &menu.error {
        list = list.child(label(error, META, c.secondary).wrap().padding(8.).role("alert"));
    }
    let refreshing = menu.read.is_pending();
    let refresh_label = "Refresh project changes";
    let header = row().w_full().items_center().gap(8.).pl(8.)
        .child(label("Project changes", LABEL, c.text).grow(1.))
        .child(control(refresh_label, c).key("changes-refresh")
            .w(32.).justify_center().help(refresh_label).disabled(refreshing)
            .focus_ring(1., 0., c.secondary)
            .cursor(if refreshing { Cursor::Default } else { Cursor::Pointer })
            .child(icon(&crate::hugeicons::REFRESH, 16.)
                .color(if refreshing { c.muted } else { c.secondary }))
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
    el().key("changes-menu-layer").pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .transition(rune::Transition::opacity())
        .transition_motion(rune::Curve::tween(0.12, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
        .child(el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .on_background_press(|s: &mut State| s.changes_menu.open = false))
        .child(card.instant_entrances())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{find, press, settle, state};
    use crate::work_area::{ProjectSubView, WorkTabKind};
    use rune::{Env, Key, KeyEvent, Runtime};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    #[test]
    fn project_refresh_icons_keep_their_tooltips_and_keyboard_actions() {
        use crate::desktop_surfaces::{DesktopSurface, SettingsTab};

        for (width, dark) in [(960., true), (390., false)] {
            for (key, title, surface, path) in [
                ("changes-refresh", "Refresh project changes", "changes-menu", "/api/workbench/changed-projects?cursor=start"),
                ("projects-refresh", "Refresh projects", "settings-scroll", "/api/projects"),
            ] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let host = format!("http://{}", listener.local_addr().unwrap());
                let mut state = state(&host, false);
                if key == "changes-refresh" {
                    state.changes_menu.open = true;
                    state.changes_menu.data = Some(serde_json::from_str(
                        r#"{"items":[{"projectId":"notes","title":"Notes","additions":4,"deletions":2,"truncated":false}]}"#,
                    ).unwrap());
                } else {
                    state.surfaces.active = Some(DesktopSurface::Settings);
                    state.surfaces.settings_tab = SettingsTab::Projects;
                }
                let mut rt = Runtime::new(state, super::super::view, (width, 640.), Env::new(dark, 1.));
                settle(&mut rt);

                let button = rt.elements().into_iter().find(|el| el.key.as_deref() == Some(key)).unwrap();
                assert_eq!((button.role, button.label.as_deref(), button.help.as_deref()), ("button", Some(title), Some(title)));
                assert_eq!(button.rect, button.visible);
                assert!(button.rect[2] >= 30. && button.rect[3] >= 30.);
                assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some("Refresh")));
                let [x, y, w, h] = button.rect;
                rt.pointer_move(x + w / 2., y + h / 2.);
                rt.frame(0.);
                assert_eq!(rt.cursor(), Cursor::Pointer);

                let capture = |rt: &mut Runtime<State>, frame| {
                    if let Some(dir) = std::env::var_os("TOT_RUNE_REFRESH_EVIDENCE_DIR") {
                        let (w, h, rgba) = rt.capture_subtree_pixels(surface).unwrap().to_rgba().unwrap();
                        let png = rune::FramePixels { width: w, height: h, scale: 1., rgba: rgba.into() };
                        std::fs::write(std::path::PathBuf::from(dir).join(format!("{key}-{width}-{frame}.png")), png.to_png().unwrap()).unwrap();
                    }
                };
                capture(&mut rt, "ready");
                let focused = |rt: &Runtime<State>| rt.elements().iter().any(|el| el.focus_visible && el.key.as_deref() == Some(key));
                for _ in 0..64 {
                    if focused(&rt) { break; }
                    rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
                    rt.frame(0.);
                }
                assert!(focused(&rt), "{key} must be reachable by Tab at width {width}");
                capture(&mut rt, "focus");
                rt.key(KeyEvent {
                    key: Key::Text(" ".into()),
                    mods: Default::default(),
                });
                settle(&mut rt);
                assert!(rt.accessibility_tree().nodes.iter().any(|(_, node)| {
                    node.label() == Some(title) && node.is_disabled()
                }), "{key} must be disabled until its request finishes");
                assert_eq!(find(&rt, key).unwrap(), button.rect);
                capture(&mut rt, "pending");

                listener.set_nonblocking(true).unwrap();
                let deadline = Instant::now() + Duration::from_secs(3);
                let mut socket = loop {
                    match listener.accept() {
                        Ok((socket, _)) => break socket,
                        Err(err) if err.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                            std::thread::sleep(Duration::from_millis(4));
                        }
                        Err(err) => panic!("{key} did not send a refresh request: {err}"),
                    }
                };
                socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut line = String::new();
                BufReader::new(&mut socket).read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("GET {path} ")), "{line}");
            }
        }
    }

    #[test]
    fn changes_menu_shows_partial_results_and_refreshes_cached_rows() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut state = state(&format!("http://{}", listener.local_addr().unwrap()), false);
        let (advance, wait) = mpsc::channel();
        let server = std::thread::spawn(move || {
            for (cursor, data) in [
                ("start", r#"{"items":[{"projectId":"a","title":"A","additions":1,"deletions":0,"truncated":false}],"next":"more"}"#),
                ("more", r#"{"items":[{"projectId":"b","title":"B","additions":2,"deletions":0,"truncated":false}]}"#),
                ("start", r#"{"items":[]}"#),
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut line = String::new();
                BufReader::new(&socket).read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("GET /api/workbench/changed-projects?cursor={cursor} ")));
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}", data.len()).unwrap();
            }
        });
        let poll = |menu: &mut ChangesMenu| {
            let start = Instant::now();
            while !menu.poll() {
                assert!(start.elapsed() < Duration::from_secs(5));
                std::thread::sleep(Duration::from_millis(1));
            }
        };
        let menu = &mut state.changes_menu;
        menu.prewarm(&state.host, None);
        assert!(menu.read.is_pending() && !menu.open);
        menu.toggle(&state.host, None);
        advance.send(()).unwrap();
        poll(menu);
        assert_eq!(menu.data.as_ref().unwrap().items.len(), 1);
        assert!(menu.read.is_pending());
        advance.send(()).unwrap();
        poll(menu);
        assert_eq!(menu.data.as_ref().unwrap().items.len(), 2);
        menu.toggle(&state.host, None);
        let start = Instant::now();
        menu.toggle(&state.host, None);
        assert_eq!(menu.data.as_ref().unwrap().items.len(), 2);
        eprintln!("cached inventory available in {:?}", start.elapsed());
        assert!(menu.read.is_pending());
        advance.send(()).unwrap();
        poll(menu);
        assert!(menu.data.as_ref().unwrap().items.is_empty());
        server.join().unwrap();
    }

    #[test]
    fn changes_menu_reads_the_inventory_and_opens_the_chosen_project_diff() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut state = state(&format!("http://{}", listener.local_addr().unwrap()), false);
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&socket).read_line(&mut line).unwrap();
            assert!(line.starts_with("GET /api/workbench/changed-projects?cursor=start "));
            let data = r#"{"items":[{"projectId":"registered-id","title":"Notes","target":"worktree:abc","branch":"feature","additions":4,"deletions":2,"truncated":false}],"unavailable":[]}"#;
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
        press(&mut rt, "changed-project/registered-id/worktree:abc");
        let tab = rt.state.work_area_state.active_tab().unwrap();
        let WorkTabKind::Project(project) = &tab.kind else { panic!("expected project changes") };
        assert!(rt.state.work_area && !rt.state.changes_menu.open);
        assert_eq!(project.project_id, "registered-id");
        assert_eq!(project.target, "worktree:abc");
        assert_eq!(project.view, ProjectSubView::Changes);
    }
}
