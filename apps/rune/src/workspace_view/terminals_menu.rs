use super::*;
use crate::work_area_client::WorkAreaClient;
use rune::Latest;
use serde::Deserialize;
use std::time::{Duration, Instant};

pub(crate) const ICON_TERMINAL: rune::Icon = rune::Icon {
    name: "agent-terminals",
    view: 16.0,
    body: r#"<rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m5 6 2 2-2 2m3 0h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    terminals: Vec<Terminal>,
    can_stop: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Terminal {
    thread_id: String,
    terminal_id: String,
    name: String,
    cwd: String,
    status: String,
}

impl Inventory {
    fn running(&self) -> impl Iterator<Item = &Terminal> {
        self.terminals
            .iter()
            .filter(|terminal| matches!(terminal.status.as_str(), "running" | "starting"))
    }
}

#[derive(Default)]
pub(crate) struct TerminalsMenu {
    pub open: bool,
    data: Option<Inventory>,
    error: Option<String>,
    busy: Option<(String, String)>,
    checked: Option<Instant>,
    read: Latest<Result<Inventory, String>>,
    stop: Latest<Result<(), String>>,
}

impl TerminalsMenu {
    pub fn toggle(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>) {
        self.open = !self.open;
        if self.open {
            self.refresh(client, wake);
        }
    }

    fn refresh(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>) {
        if self.read.is_pending() {
            return;
        }
        self.checked = Some(Instant::now());
        if let Some(wake) = wake {
            self.read.set_waker(wake.clone());
        }
        let client = client.clone();
        self.read
            .request((), move |()| client.get_value("/api/terminals", &[]));
    }

    fn request_stop(
        &mut self,
        client: &WorkAreaClient,
        wake: Option<&rune::Waker>,
        identity: (String, String),
    ) {
        if self.busy.is_some()
            || !self.data.as_ref().is_some_and(|data| {
                data.can_stop
                    && data
                        .running()
                        .any(|row| row.thread_id == identity.0 && row.terminal_id == identity.1)
            })
        {
            return;
        }
        self.busy = Some(identity.clone());
        self.error = None;
        if let Some(wake) = wake {
            self.stop.set_waker(wake.clone());
        }
        let client = client.clone();
        self.stop
            .request(identity, move |(thread_id, terminal_id)| {
                client
                    .post_value::<serde_json::Value>(
                        "/api/terminals/stop",
                        &serde_json::json!({
                            "threadId": thread_id, "terminalId": terminal_id
                        }),
                    )
                    .map(|_| ())
            });
    }

    pub fn poll(
        &mut self,
        client: &WorkAreaClient,
        wake: Option<&rune::Waker>,
        desktop: bool,
    ) -> bool {
        let mut changed = false;
        if let Some(result) = self.read.take() {
            match result {
                Ok(data) => {
                    if self.data.is_none() {
                        self.error = None;
                    }
                    self.data = Some(data);
                }
                Err(error) => {
                    self.data = None;
                    self.error = Some(error);
                }
            }
            changed = true;
        }
        if let Some(result) = self.stop.take() {
            self.busy = None;
            if let Err(error) = result {
                self.error = Some(error);
            }
            self.refresh(client, wake);
            changed = true;
        }
        if desktop
            && self
                .checked
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(5))
        {
            self.refresh(client, wake);
        }
        changed
    }

    pub fn count(&self) -> usize {
        self.data
            .as_ref()
            .map(|data| data.running().count())
            .unwrap_or(0)
    }
}

fn button(key: &'static str, title: &str, c: &Colors) -> El {
    el().key(key)
        .px(8.)
        .h(26.)
        .radius(6.)
        .center()
        .hover_fill(c.hover)
        .role("button")
        .label(title)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .child(label(title, META, c.text))
}

pub(super) fn overlay(s: &State, c: &Colors, size: (f32, f32), top: f32, anchor_end: f32) -> El {
    let menu = &s.terminals_menu;
    let running = menu.count();
    let mut title = row()
        .w_full()
        .gap(6.)
        .items_center()
        .px(8.)
        .child(label("Agent terminals", LABEL, c.text).grow(1.));
    if running > 0 { title = title.child(label(&format!("{running} running"), META, c.muted)); }
    let mut rows = col()
        .w_full()
        .gap(4.)
        .min_h(0.)
        .shrink()
        .scroll(ScrollSpec::default());
    if let Some(data) = &menu.data {
        for terminal in data.running() {
            let id = (terminal.thread_id.clone(), terminal.terminal_id.clone());
            let worker = s
                .catalog
                .project_bots
                .iter()
                .flat_map(|bot| &bot.workers)
                .find(|worker| worker.thread_id == terminal.thread_id);
            let location = terminal
                .cwd
                .rsplit(['/', '\\'])
                .find(|part| !part.is_empty())
                .unwrap_or("");
            let mut detail = location.to_owned();
            if let Some(worker) = worker
                && !worker.task_title().is_empty()
                && worker.task_title() != location
            {
                if !detail.is_empty() {
                    detail.push_str(" · ");
                }
                detail.push_str(&worker.task_title());
            }
            let mut row = row()
                .key(format!("agent-terminal/{}/{}", id.0, id.1))
                .w_full()
                .px(7.)
                .py(6.)
                .gap(6.)
                .items_center()
                .border_sides([1., 0., 0., 0.], c.edge_soft)
                .child(glyph(&ICON_TERMINAL, 15., c.muted))
                .child(
                    col()
                        .min_w(0.)
                        .grow(1.)
                        .child(label(&terminal.name, LABEL, c.text).single_line())
                        .child(label(&detail, META, c.muted).single_line())
                        .child(label(
                            if terminal.status == "starting" {
                                "Starting"
                            } else {
                                "Running"
                            },
                            META,
                            c.muted,
                        )),
                );
            if data.can_stop {
                row = row.child(
                    button(
                        "stop-agent-terminal",
                        if menu.busy.as_ref() == Some(&id) {
                            "Stopping…"
                        } else {
                            "Stop"
                        },
                        c,
                    )
                    .key(format!("stop-agent-terminal/{}/{}", id.0, id.1))
                    .label(format!("Stop {}", terminal.name))
                    .disabled(menu.busy.is_some())
                    .on_press(move |s: &mut State| {
                        s.terminals_menu.request_stop(
                            s.work_area_state.client(),
                            s.wake.as_ref(),
                            id.clone(),
                        )
                    }),
                );
            }
            rows = rows.child(row);
        }
        if running == 0 && menu.error.is_none() {
            rows = rows.child(empty_state(c, &ICON_TERMINAL, "No active terminals"));
        }
    } else if menu.error.is_none() {
        rows = rows.child(
            label("Checking terminals…", META, c.muted)
                .padding(10.)
                .role("status"),
        );
    }
    if let Some(error) = &menu.error {
        rows = rows.child(label(error, META, c.error).wrap().padding(8.).role("alert"));
    }
    let card_w = (size.0 - 16.).clamp(1., 340.);
    let left = (anchor_end - card_w).clamp(8., (size.0 - card_w - 8.).max(8.));
    let card = floating_surface(
        col()
            .key("terminals-menu")
            .role("dialog")
            .label("Agent terminals")
            .absolute(left, top)
            .w(card_w)
            .max_h((size.1 - top - 8.).max(1.))
            .padding(6.)
            .gap(6.)
            .child(title)
            .child(rows),
        c,
        11.,
    );
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .child(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .on_background_press(|s: &mut State| s.terminals_menu.open = false),
        )
        .child(card)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_terminals_hide_stop_on_read_only_connections() {
        use crate::tests::state;
        use rune::{Env, Runtime};
        let mut s = state("http://127.0.0.1:9/", false);
        s.terminals_menu.open = true;
        s.terminals_menu.data = Some(serde_json::from_value(serde_json::json!({
            "canStop":false,
            "terminals":[
                {"terminalId":"server","threadId":"owner","name":"Dev server","cwd":"/fixture/demo","status":"running"},
                {"terminalId":"done","threadId":"owner","name":"Build","cwd":"/fixture/demo","status":"stopped"}
            ]
        })).unwrap());
        assert_eq!(s.terminals_menu.count(), 1);
        s.terminals_menu.request_stop(
            s.work_area_state.client(),
            None,
            ("owner".into(), "server".into()),
        );
        assert!(s.terminals_menu.busy.is_none());
        let mut ui = Runtime::new(
            s,
            |s, _| overlay(s, &Colors::new(true), (680., 500.), 35., 10.),
            (680., 500.),
            Env::new(true, 1.),
        );
        ui.frame(0.);
        assert!(ui.find("agent-terminal/owner/server").is_some());
        assert!(ui.find("agent-terminal/owner/done").is_none());
        assert!(ui.find("stop-agent-terminal/owner/server").is_none());
        ui.state.terminals_menu.data.as_mut().unwrap().can_stop = true;
        ui.invalidate();
        ui.frame(0.);
        assert!(ui.find("stop-agent-terminal/owner/server").is_some());
    }
}
