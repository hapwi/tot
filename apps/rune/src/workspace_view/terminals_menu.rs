use super::*;
use crate::work_area_client::WorkAreaClient;
use rune::Latest;
use serde::Deserialize;
use std::time::{Duration, Instant};

pub(crate) const ICON_TERMINAL: rune::Icon = crate::hugeicons::TERMINAL;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    terminals: Vec<Terminal>,
    can_stop: bool,
}

type TerminalId = (String, String);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutput {
    status: String,
    exit_code: Option<i32>,
    output: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Terminal {
    thread_id: String,
    terminal_id: String,
    name: String,
    cwd: String,
    status: String,
    owner: Option<String>,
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
    busy: Option<TerminalId>,
    checked: Option<Instant>,
    read: Latest<Result<Inventory, String>>,
    stop: Latest<Result<(), String>>,
    selected: Option<TerminalId>,
    output: Option<Result<TerminalOutput, String>>,
    output_checked: Option<Instant>,
    read_output: Latest<(TerminalId, Result<TerminalOutput, String>)>,
}

impl TerminalsMenu {
    pub fn toggle(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>) {
        self.open = !self.open;
        if self.open {
            self.refresh(client, wake);
        }
    }

    fn toggle_output(
        &mut self,
        client: &WorkAreaClient,
        wake: Option<&rune::Waker>,
        id: TerminalId,
    ) {
        self.selected = (self.selected.as_ref() != Some(&id)).then_some(id);
        self.output = None;
        self.refresh_output(client, wake);
    }

    fn refresh_output(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>) {
        let Some(id) = self.selected.clone() else {
            return;
        };
        self.output_checked = Some(Instant::now());
        if let Some(wake) = wake {
            self.read_output.set_waker(wake.clone());
        }
        let client = client.clone();
        self.read_output.request(id, move |id| {
            let result = client.get_value(
                "/api/terminals",
                &[("threadId", &id.0), ("terminalId", &id.1)],
            );
            (id, result)
        });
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
        identity: TerminalId,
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
        if let Some((id, result)) = self.read_output.take()
            && self.selected.as_ref() == Some(&id)
        {
            self.output = Some(result);
            changed = true;
        }
        if self.open
            && self.data.as_ref().is_some_and(|data| data.can_stop)
            && !self.read_output.is_pending()
            && self
                .output_checked
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(5))
        {
            self.refresh_output(client, wake);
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
    if running > 0 {
        title = title.child(label(&format!("{running} running"), META, c.muted));
    }
    let mut rows = col()
        .w_full()
        .gap(4.)
        .min_h(0.)
        .shrink()
        .scroll(ScrollSpec::default());
    if let Some(data) = &menu.data {
        for terminal in data.terminals.iter().filter(|terminal| {
            matches!(terminal.status.as_str(), "running" | "starting")
                || menu.selected.as_ref().is_some_and(|(thread, id)| {
                    *thread == terminal.thread_id && *id == terminal.terminal_id
                })
        }) {
            let id = (terminal.thread_id.clone(), terminal.terminal_id.clone());
            let location = terminal
                .cwd
                .rsplit(['/', '\\'])
                .find(|part| !part.is_empty())
                .unwrap_or("");
            let mut detail = location.to_owned();
            if let Some(owner) = &terminal.owner
                && !owner.is_empty()
                && owner != location
                && owner != &terminal.thread_id
            {
                if !detail.is_empty() {
                    detail.push_str(" · ");
                }
                detail.push_str(owner);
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
                            match terminal.status.as_str() {
                                "starting" => "Starting",
                                "running" => "Running",
                                "exited" => "Exited",
                                _ => "Error",
                            },
                            META,
                            c.muted,
                        )),
                );
            if data.can_stop {
                let showing = menu.selected.as_ref() == Some(&id);
                let output_id = id.clone();
                row = row.child(
                    button(
                        "agent-terminal-output",
                        if showing { "Hide" } else { "Output" },
                        c,
                    )
                    .key(format!("agent-terminal-output/{}/{}", id.0, id.1))
                    .label(format!(
                        "{} output for {}",
                        if showing { "Hide" } else { "Show" },
                        terminal.name
                    ))
                    .on_press(move |s: &mut State| {
                        s.terminals_menu.toggle_output(
                            s.work_area_state.client(),
                            s.wake.as_ref(),
                            output_id.clone(),
                        )
                    }),
                );
            }
            if data.can_stop && matches!(terminal.status.as_str(), "running" | "starting") {
                let stop_id = id.clone();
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
                            stop_id.clone(),
                        )
                    }),
                );
            }
            rows = rows.child(row);
            if data.can_stop && menu.selected.as_ref() == Some(&id) {
                rows = rows.child(output(menu.output.as_ref(), c));
            }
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
            // Leave the native page mounted; only mask the part behind this card.
            .on_drawn_layout_tx(|s: &mut State, rect, tx| {
                s.browser.chrome_popup(Some(rect));
                tx.live_only();
            })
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

fn output(output: Option<&Result<TerminalOutput, String>>, c: &Colors) -> El {
    match output {
        Some(Ok(output)) => {
            let title = match output.exit_code {
                Some(code) => format!("Exit {code}"),
                None if output.status == "error" => "Terminal error".into(),
                None => "Terminal output".into(),
            };
            let text = if output.output.trim().is_empty() {
                "No output yet"
            } else {
                output.output.as_str()
            };
            col()
                .padding(8.)
                .gap(4.)
                .child(label(&title, META, c.muted))
                .child(
                    col()
                        .max_h(180.)
                        .scroll(ScrollSpec::default())
                        .child(label(text, META, c.text).wrap()),
                )
        }
        Some(Err(error)) => label(error, META, c.error).wrap().padding(8.).role("alert"),
        None => label("Reading output…", META, c.muted)
            .padding(8.)
            .role("status"),
    }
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
