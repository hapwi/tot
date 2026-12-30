use super::*;
use crate::work_area_client::WorkAreaClient;
use rune::Latest;
use serde::Deserialize;
use std::time::{Duration, Instant};

pub(crate) const ICON_TERMINAL: rune::Icon = crate::hugeicons::TERMINAL;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    terminals: Vec<Terminal>,
    can_stop: bool,
    #[serde(default)]
    can_input: bool,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TerminalCount {
    running_count: usize,
}

#[derive(Clone, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TerminalId {
    thread_id: String,
    terminal_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_ref: Option<String>,
}

impl TerminalId {
    fn key(&self) -> String {
        let mut key = format!("{}/{}", self.thread_id, self.terminal_id);
        if let Some(run) = &self.run_ref {
            key.push('/');
            key.push_str(run);
        }
        key
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TerminalOutput {
    status: String,
    exit_code: Option<i32>,
    output: String,
    #[serde(skip)]
    etag: Option<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Terminal {
    #[serde(flatten)]
    id: TerminalId,
    name: String,
    status: String,
    owner: Option<String>,
}

impl Terminal {
    fn is_active(&self) -> bool {
        matches!(self.status.as_str(), "running" | "starting")
    }

    fn matches(&self, id: &TerminalId) -> bool {
        &self.id == id
    }
}

impl Inventory {
    fn running(&self) -> impl Iterator<Item = &Terminal> {
        self.terminals
            .iter()
            .filter(|terminal| terminal.is_active())
    }
}

#[derive(Default)]
pub(crate) struct TerminalsMenu {
    pub open: bool,
    data: Option<Inventory>,
    error: Option<String>,
    busy: Option<TerminalId>,
    checked: Option<Instant>,
    badge: Option<usize>,
    read_badge: Latest<Result<TerminalCount, String>>,
    read: Latest<Result<Inventory, String>>,
    stop: Latest<Result<(), String>>,
    selected: Option<TerminalId>,
    output: Option<Result<TerminalOutput, String>>,
    output_checked: Option<Instant>,
    frozen: bool,
    filter: rune::TextEdit,
    input: rune::TextEdit,
    writing: Latest<(TerminalId, String, Result<(), String>)>,
    read_output: Latest<(TerminalId, Result<Option<TerminalOutput>, String>)>,
}

impl TerminalsMenu {
    pub fn toggle(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>) {
        self.open = !self.open;
        if self.open {
            self.read_badge.cancel();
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
        self.frozen = false;
        self.filter = Default::default();
        self.input = Default::default();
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
        let etag = self.output.as_ref().and_then(|value| value.as_ref().ok()).and_then(|output| output.etag.clone());
        self.read_output.request(id, move |id| {
            let mut query = vec![("threadId", id.thread_id.as_str()), ("terminalId", id.terminal_id.as_str())];
            if let Some(run) = &id.run_ref { query.push(("runRef", run)); }
            let result = client.refresh_json::<TerminalOutput>("/api/terminals", &query, etag.as_deref(), "terminal response")
                .map(|response| response.map(|(mut output, tag)| { output.etag = tag; output }));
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
                data.can_stop && data.running().any(|row| row.matches(&identity))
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
            .request(identity, move |id| {
                client
                    .post_value::<serde_json::Value>(
                        "/api/terminals/stop",
                        &serde_json::json!(id),
                    )
                    .map(|_| ())
            });
    }

    fn can_type(&self) -> bool {
        self.selected.as_ref().is_some_and(|id| {
            id.run_ref.as_ref().is_some_and(|tag| !tag.is_empty())
                && self.data.as_ref().is_some_and(|d| d.can_input && d.can_stop
                    && d.running().any(|row| row.matches(id)))
                && self.output.as_ref().is_some_and(|r| r.as_ref().is_ok_and(|o| o.status == "running"))
                && !self.frozen && self.busy.is_none()
        })
    }

    fn send_input(&mut self, client: &WorkAreaClient, wake: Option<&rune::Waker>, key: Option<&'static str>) {
        if !self.can_type() || self.writing.is_pending() { return; }
        let Some(id) = self.selected.clone() else { return };
        let value = key.unwrap_or(&self.input.text);
        if value.is_empty() { return; }
        if value.len() > 2048 || value.bytes().any(|byte| byte < 32 || byte == 127) {
            self.error = Some("Send one line of up to 2,048 bytes without control characters.".into());
            return;
        }
        let mut body = serde_json::json!(id);
        body["value"] = value.into();
        body["kind"] = if key.is_some() { "key" } else { "line" }.into();
        body["clientRequestId"] = uuid::Uuid::new_v4().to_string().into();
        if let Some(wake) = wake { self.writing.set_waker(wake.clone()); }
        self.error = None;
        let client = client.clone();
        let sent = if key.is_some() { String::new() } else { value.to_owned() };
        self.writing.request((id, sent, body), move |(id, sent, body)| {
            let result = client.post_value::<serde_json::Value>("/api/terminals/input", &body)
                .and_then(|v| if v["sent"] == true { Ok(()) } else { Err("Check terminal output before retrying.".into()) });
            (id, sent, result)
        });
    }

    fn apply_inventory(&mut self, data: Inventory) -> bool {
        if self.data.is_none() { self.error = None; }
        if !data.can_stop || self.selected.as_ref().is_some_and(|id|
            !data.terminals.iter().any(|row| row.matches(id))) {
            self.selected = None;
            self.output = None;
            self.read_output.cancel();
            self.frozen = false;
            self.filter = Default::default();
            self.input = Default::default();
        }
        let changed = self.data.as_ref() != Some(&data);
        self.data = Some(data);
        changed
    }

    pub fn poll(
        &mut self,
        client: &WorkAreaClient,
        wake: Option<&rune::Waker>,
        desktop: bool,
    ) -> bool {
        let mut changed = false;
        if let Some(Ok(summary)) = self.read_badge.take()
            && !self.open && !self.read.is_pending()
        {
            changed = self.count() != summary.running_count;
            self.badge = Some(summary.running_count);
            self.data = None;
        }
        if let Some(result) = self.read.take() {
            self.badge = None;
            match result {
                Ok(data) => changed |= self.apply_inventory(data),
                Err(error) => {
                    changed |= self.data.is_some() || self.error.as_ref() != Some(&error);
                    self.data = None;
                    self.error = Some(error);
                }
            }
        }
        if let Some((id, sent, result)) = self.writing.take()
            && self.selected.as_ref() == Some(&id)
        {
            match result {
                Ok(()) if self.input.text == sent => self.input = Default::default(),
                Err(error) => self.error = Some(error),
                _ => {}
            }
            if !self.frozen { self.refresh_output(client, wake); }
            changed = true;
        }
        if let Some(result) = self.stop.take() {
            let stopped = self.busy.take();
            match result {
                Ok(()) if self.selected == stopped => {
                    self.selected = None;
                    self.output = None;
                }
                Ok(()) => {}
                Err(error) => self.error = Some(error),
            }
            self.refresh(client, wake);
            changed = true;
        }
        if let Some((id, result)) = self.read_output.take()
            && !self.frozen && self.selected.as_ref() == Some(&id)
            && let Some(result) = result.transpose()
        {
            changed |= self.output.as_ref() != Some(&result);
            self.output = Some(result);
        }
        if self.open && !self.frozen
            && self.selected.as_ref().is_some_and(|id| self.data.as_ref().is_some_and(|data|
                data.can_stop && data.terminals.iter().any(|row| row.matches(id))))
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
            if self.open {
                self.refresh(client, wake);
            } else if !self.read_badge.is_pending() && !self.read.is_pending() {
                self.checked = Some(Instant::now());
                if let Some(wake) = wake {
                    self.read_badge.set_waker(wake.clone());
                }
                let client = client.clone();
                self.read_badge.request((), move |()| {
                    client.get_value("/api/terminals", &[("count", "1")])
                });
            }
        }
        changed
    }

    pub fn count(&self) -> usize {
        self.data
            .as_ref()
            .map(|data| data.running().count())
            .or(self.badge)
            .unwrap_or(0)
    }
}

fn button(title: &str, width: f32, c: &Colors) -> El {
    el().w(width)
        .h(26.)
        .radius(6.)
        .center()
        .hover_fill(c.hover)
        .role("button")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .child(label(title, META, c.text))
}

pub(super) fn overlay(s: &State, c: &Colors, size: (f32, f32), top: f32, anchor_end: f32) -> El {
    let menu = &s.terminals_menu;
    let running = menu.count();
    let selected = menu
        .data
        .as_ref()
        .filter(|data| data.can_stop)
        .and_then(|data| {
            menu.selected
                .as_ref()
                .filter(|id| data.terminals.iter().any(|row| row.matches(id)))
        });
    let mut title = row()
        .w_full()
        .gap(6.)
        .items_center()
        .px(8.)
        .child(label("Agent terminals", LABEL, c.text).grow(1.).truncate());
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
        let visible = || {
            data.terminals.iter().filter(|terminal| {
                terminal.is_active() || selected.is_some_and(|id| terminal.matches(id))
            })
        };
        for terminal in visible() {
            let id = terminal.id.clone();
            let showing = selected == Some(&id);
            let mut name = col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .child(label(&terminal.name, LABEL, c.text).w_full().truncate());
            let action_target = if visible()
                .any(|other| other.name == terminal.name && other.id.thread_id != terminal.id.thread_id)
            {
                let owner = terminal.owner.as_deref().unwrap_or(&id.thread_id);
                name = name.child(label(owner, META, c.muted).w_full().truncate());
                format!("{} ({owner})", terminal.name)
            } else {
                terminal.name.clone()
            };
            let mut row = row()
                .key(format!("agent-terminal/{}", id.key()))
                .w_full()
                .px(7.)
                .py(6.)
                .gap(6.)
                .items_center()
                .border_sides([1., 0., 0., 0.], c.edge_soft)
                .child(glyph(&ICON_TERMINAL, 15., c.muted))
                .child(name);
            if data.can_stop {
                let output_id = id.clone();
                row = row.child(
                    button(if showing { "Hide" } else { "Output" }, 58., c)
                        .key(format!("agent-terminal-output/{}", id.key()))
                        .label(format!(
                            "{} output for {action_target}",
                            if showing { "Hide" } else { "Show" }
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
            if data.can_stop && terminal.is_active() {
                let stop_id = id.clone();
                row = row.child(
                    button(
                        if menu.busy.as_ref() == Some(&id) {
                            "Stopping…"
                        } else {
                            "Stop"
                        },
                        68.,
                        c,
                    )
                    .key(format!("stop-agent-terminal/{}", id.key()))
                    .label(format!("Stop {action_target}"))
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
            if showing {
                if let Some(Ok(value)) = menu.output.as_ref() {
                    rows = rows.child(output_controls(menu, value, c));
                }
                rows = rows.child(output(&id, menu.output.as_ref(), &menu.filter.text, c));
                if menu.can_type() { rows = rows.child(input_controls(menu, c)); }
            }
        }
        if running == 0 && selected.is_none() && menu.error.is_none() {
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
    let card_w = (size.0 - 16.).clamp(1., if selected.is_some() { 620. } else { 340. });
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
    el().key("terminals-menu-layer").pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .transition(rune::Transition::opacity())
        .transition_motion(rune::Curve::tween(0.12, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
        .child(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .on_background_press(|s: &mut State| s.terminals_menu.open = false),
        )
        .child(card.instant_entrances())
}

fn input_controls(menu: &TerminalsMenu, c: &Colors) -> El {
    let input = text_input(&menu.input, META).key("terminal-input").label("Send a line to the running terminal")
        .placeholder("Terminal input", c.muted).help("Input may appear in the transcript. Use a private prompt for secrets.")
        .color(c.text).fill(c.search).radius(6.).grow(1.).min_w(72.).h(28.).px(7.).py(5.)
        .on_edit(|s: &mut State| &mut s.terminals_menu.input)
        .on_input_key(|s: &mut State, event, tx| {
            if event.key != rune::Key::Enter { return false; }
            if !tx.key_repeat() { s.terminals_menu.send_input(s.work_area_state.client(), s.wake.as_ref(), None); }
            true
        });
    let mut controls = row().w_full().items_center().flex_wrap().gap(4.).child(input);
    for (key, title, value) in [
        ("send", "Send", None), ("return", "Return", Some("enter")), ("interrupt", "Ctrl+C", Some("interrupt")),
    ] {
        controls = controls.child(button(title, 50., c).key(format!("terminal-{key}"))
            .disabled(menu.writing.is_pending() || (value.is_none() && menu.input.text.is_empty()))
            .press_on_return().on_press(move |s: &mut State| {
                s.terminals_menu.send_input(s.work_area_state.client(), s.wake.as_ref(), value);
            }));
    }
    controls
}

fn output_controls(menu: &TerminalsMenu, value: &TerminalOutput, c: &Colors) -> El {
    let filter = text_input(&menu.filter, META).key("terminal-filter")
        .label("Filter terminal output").placeholder("Filter lines", c.muted)
        .color(c.text).fill(c.search).radius(6.).grow(1.).min_w(60.).h(28.).px(7.).py(5.)
        .on_edit(|s: &mut State| &mut s.terminals_menu.filter);
    let toggle = button(if menu.frozen { "Resume" } else { "Freeze" }, 64., c)
        .key("terminal-freeze").press_on_return()
        .help(if menu.frozen { "Resume live output" } else { "Freeze this view while the process keeps running" })
        .on_press(|s: &mut State| {
            let menu = &mut s.terminals_menu;
            menu.frozen = !menu.frozen;
            if menu.frozen { menu.read_output.cancel(); }
            else { menu.refresh_output(s.work_area_state.client(), s.wake.as_ref()); }
        });
    let copy = button("Copy", 50., c).key("terminal-copy").press_on_return()
        .help("Copy all received output").disabled(value.output.is_empty())
        .on_press_tx(|s: &mut State, tx| {
            if let Some(Ok(value)) = &s.terminals_menu.output {
                tx.copy(value.output.clone());
            }
        });
    row().w_full().items_center().flex_wrap().gap(4.).child(filter).child(toggle).child(copy)
}

fn output(id: &TerminalId, output: Option<&Result<TerminalOutput, String>>, filter: &str, c: &Colors) -> El {
    let view = col()
        .key(format!("agent-terminal-console/{}", id.key()))
        .w_full()
        .min_h(76.)
        .radius(7.)
        .fill(c.well)
        .border(1., c.edge_soft);
    match output {
        Some(Ok(output)) => {
            let mut view = view
                .max_h(256.)
                .scroll(ScrollSpec::stick_bottom())
                .padding(10.)
                .gap(4.);
            let query = filter.trim().to_lowercase();
            let filtered;
            let lines = if query.is_empty() {
                output.output.as_str()
            } else {
                filtered = output.output.lines().filter(|line| line.to_lowercase().contains(&query))
                    .collect::<Vec<_>>().join("\n");
                &filtered
            };
            view = view.child(if output.output.trim().is_empty() {
                label("No output yet", META, c.muted).role("status")
            } else {
                if lines.is_empty() {
                    label("No matching lines", META, c.muted).role("status")
                } else {
                    label(lines, CODE_META, c.text)
                }
                    .w_full()
                    .wrap_anywhere()
                    .selectable(true)
            });
            if let Some(code) = output.exit_code {
                view = view.child(label(&format!("Exit {code}"), CODE_META, c.muted));
            } else if output.status == "error" {
                view = view.child(label("Terminal error", META, c.error).role("alert"));
            }
            view
        }
        Some(Err(error)) => view
            .padding(10.)
            .child(label(error, META, c.error).wrap().role("alert")),
        None => view
            .padding(10.)
            .child(label("Reading output…", META, c.muted).role("status")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_restart_invalidates_a_frozen_view_and_its_stop_action() {
        let row: Terminal = serde_json::from_value(serde_json::json!({
            "threadId":"owner","terminalId":"dev","name":"Build","runRef":"old","status":"running"
        })).unwrap();
        let previous = row.id.clone();
        let mut next = row;
        next.id.run_ref = Some("new".into());
        assert_ne!(previous.key(), next.id.key());
        assert_eq!(serde_json::json!(previous)["runRef"], "old");
        let mut menu = TerminalsMenu {
            selected: Some(previous.clone()), frozen: true,
            output: Some(Ok(TerminalOutput {
                status: "running".into(), exit_code: None, output: "old output".into(), etag: Some("etag".into())
            })),
            ..Default::default()
        };
        menu.input = rune::TextEdit::new("pending");
        assert!(!menu.can_type());
        assert!(menu.apply_inventory(Inventory { terminals: vec![next], can_stop: true, can_input: true }));
        assert!(!menu.can_type() && menu.input.text.is_empty());
        assert!(menu.selected.is_none() && menu.output.is_none() && !menu.frozen);
        menu.request_stop(&WorkAreaClient::unconfigured(), None, previous);
        assert!(menu.busy.is_none());
    }

    #[test]
    fn agent_terminal_actions_fit_with_long_names() {
        use crate::tests::{find, state};
        use rune::{Env, Runtime};

        let name = "Development server with a terminal name too long to fit beside the actions";
        for width in [440., 320., 240.] {
            let mut s = state("http://127.0.0.1:9/", false);
            s.terminals_menu.open = true;
            s.terminals_menu.data = Some(serde_json::from_value(serde_json::json!({
                "canStop": true,
                "terminals": [{"threadId":"owner", "terminalId":"dev", "name":name,
                    "cwd":"/fixture/tot-2cda3205", "owner":"Build Tot marketing page with a very long worker title", "status":"running"}]
            })).unwrap());
            let mut ui = Runtime::new(
                s,
                |s, cx| {
                    let size = cx.window_size();
                    overlay(s, &Colors::new(true), size, 35., size.0 - 14.)
                },
                (width, 400.),
                Env::new(true, 1.),
            );
            ui.frame(0.);
            let [x, _, w, _] = find(&ui, "agent-terminal/owner/dev").unwrap();
            let [output_x, _, output_w, _] = find(&ui, "agent-terminal-output/owner/dev").unwrap();
            let [stop_x, _, stop_w, _] = find(&ui, "stop-agent-terminal/owner/dev").unwrap();
            let elements = ui.elements();
            for element in elements.iter().filter(|element| {
                element
                    .text
                    .as_deref()
                    .is_some_and(|text| text == name || text.contains("tot-2cda3205"))
            }) {
                assert!(
                    element.rect[0] + element.rect[2] <= output_x,
                    "terminal label overlaps Output at {width}px: {:?}, Output at {output_x}",
                    element.rect
                );
            }
            assert!(
                output_x >= x && output_x + output_w < stop_x && stop_x + stop_w <= x + w,
                "terminal actions do not fit at {width}px"
            );
            assert!(
                !elements.iter().any(|element| element
                    .text
                    .as_deref()
                    .is_some_and(|text| text == "Running" || text.contains("tot-2cda3205"))),
                "redundant terminal details still present at {width}px"
            );
        }
    }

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
            TerminalId {thread_id: "owner".into(), terminal_id: "server".into(), run_ref: None},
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
