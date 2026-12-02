use super::*;
use crate::work_area_client::WorkAreaClient;
use rune::Latest;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

const HISTORY_PAGE: usize = 8;

#[derive(Default)]
pub struct WorkspaceState {
    data: Option<Inventory>,
    error: Option<String>,
    loading: bool,
    last_read: Option<Instant>,
    job: Latest<Result<Inventory, String>>,
    selected: Option<String>,
    history: bool,
    limit: usize,
    collapsed: HashSet<(String, String)>,
}

#[derive(Deserialize)]
struct Inventory {
    workspaces: Vec<Workspace>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    owner: String,
    title: String,
    #[serde(default)]
    workspace_ref: String,
    #[serde(default)]
    reviewed: bool,
    preview: Option<Preview>,
    #[serde(default)]
    waiting: HashMap<String, Waiting>,
    #[serde(default)]
    assignments: Vec<Handoff>,
    #[serde(default)]
    commands: Vec<Command>,
    #[serde(default)]
    services: Vec<Service>,
    server: Option<Service>,
}

#[derive(Deserialize)]
struct Preview {
    #[serde(default)]
    version: u64,
    pending: Option<serde_json::Value>,
    current: Option<Snapshot>,
}

#[derive(Deserialize)]
struct Snapshot {
    #[serde(default)]
    whole: bool,
    #[serde(default)]
    ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Waiting {
    reason: Option<String>,
    waiting_on: Option<Prerequisite>,
}

#[derive(Deserialize)]
struct Prerequisite {
    title: String,
}

#[derive(Deserialize)]
struct Handoff {
    id: String,
    title: String,
    #[serde(default)]
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct Command {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct Service {
    name: String,
    state: String,
    #[serde(default)]
    command: String,
    #[serde(default)]
    output: String,
    url: Option<String>,
    exit: Option<serde_json::Value>,
}

impl Service {
    fn app_url(&self) -> Option<&str> {
        let url = self.url.as_deref()?;
        (self.state == "running"
            && reqwest::Url::parse(url)
                .ok()
                .is_some_and(|url| matches!(url.scheme(), "http" | "https")))
        .then_some(url)
    }
}

impl Workspace {
    fn preview_current(&self) -> Option<&Snapshot> {
        self.preview.as_ref()?.current.as_ref()
    }

    fn pending(&self) -> bool {
        self.preview
            .as_ref()
            .and_then(|p| p.pending.as_ref())
            .is_some()
    }

    fn app_url(&self) -> Option<&str> {
        self.server
            .iter()
            .chain(&self.services)
            .find_map(Service::app_url)
    }

    fn includes(&self, handoff: &Handoff) -> bool {
        self.preview_current()
            .is_some_and(|p| p.whole || p.ids.contains(&handoff.id))
    }

    fn active(&self) -> bool {
        self.app_url().is_some()
            || self.pending()
            || (!self.reviewed && !self.waiting.is_empty())
            || self
                .services
                .iter()
                .any(|service| service.state == "starting")
    }

    fn status(&self) -> (&'static str, Option<String>) {
        let running = self.app_url().is_some();
        let current = self.preview_current().is_some();
        if self.pending() {
            return (
                "Update interrupted",
                Some("The project bot needs to finish the last preview update.".into()),
            );
        }
        if let Some(reason) = self.waiting.values().find_map(|w| w.reason.as_ref()) {
            return (
                if running {
                    "Running · change not added"
                } else if current {
                    "Last preview available · change not added"
                } else {
                    "Needs attention"
                },
                Some(reason.clone()),
            );
        }
        if let Some(waiting) = self.waiting.values().find_map(|w| w.waiting_on.as_ref()) {
            return (
                if running {
                    "Running · waiting for a change"
                } else {
                    "Waiting for a change"
                },
                Some(format!("Waiting on {}.", waiting.title)),
            );
        }
        if !self.waiting.is_empty() {
            return (
                "Adding handoffs",
                Some("The preview updates automatically.".into()),
            );
        }
        if !current {
            return (
                "No preview yet",
                Some("The project bot has not started a preview for this workspace.".into()),
            );
        }
        let missing: Vec<_> = self
            .assignments
            .iter()
            .filter(|change| !self.includes(change))
            .map(|change| change.title.as_str())
            .collect();
        if running {
            return if missing.is_empty() {
                ("Running", None)
            } else {
                (
                    "Running · changes not included",
                    Some(format!("Not in this preview yet: {}.", missing.join(", "))),
                )
            };
        }
        if let Some(service) = self
            .services
            .iter()
            .find(|service| service.state == "starting")
        {
            return (
                "Starting app",
                last_line(&service.output)
                    .or_else(|| Some("Waiting for the development server.".into())),
            );
        }
        if let Some(service) = self.services.iter().find(|service| {
            service.state == "stopped"
                && service
                    .exit
                    .as_ref()
                    .is_some_and(|exit| exit.as_i64() != Some(0))
        }) {
            return ("App stopped", last_line(&service.output));
        }
        if !missing.is_empty() {
            return (
                "Out of date",
                Some(format!("Not in this preview yet: {}.", missing.join(", "))),
            );
        }
        ("App not running", None)
    }

    fn caption(&self) -> String {
        let mut details = vec![self.status().0.to_owned()];
        if let Some(preview) = &self.preview
            && preview.current.is_some()
            && !self.pending()
        {
            details.push(format!("Preview {}", preview.version));
        }
        if self.reviewed {
            details.push("Finished".into());
        }
        if !self.workspace_ref.is_empty() {
            details.push(self.workspace_ref.clone());
        }
        details.join(" · ")
    }
}

fn last_line(output: &str) -> Option<String> {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

impl WorkspaceState {
    pub fn set_waker(&self, wake: &rune::Waker) {
        self.job.set_waker(wake.clone());
    }

    fn load(&mut self, client: WorkAreaClient, project_id: String) {
        if self.job.is_pending() || self.loading {
            return;
        }
        self.loading = true;
        self.last_read = Some(Instant::now());
        self.job.request(project_id, move |pid| {
            client.post_value(
                "/api/project-work/preview",
                &serde_json::json!({ "projectId": pid, "action": "list" }),
            )
        });
    }

    pub fn poll(&mut self, refresh: Option<(&WorkAreaClient, &str)>) -> bool {
        let result = self.job.take();
        let changed = result.is_some();
        if let Some(result) = result {
            self.loading = false;
            match result {
                Ok(data) => {
                    self.data = Some(data);
                    self.error = None;
                }
                Err(error) => self.error = Some(error),
            }
        }
        if let Some((client, project_id)) = refresh
            && self
                .last_read
                .is_none_or(|checked| checked.elapsed() >= Duration::from_secs(5))
        {
            self.load(client.clone(), project_id.to_owned());
        }
        changed
    }
}

impl WorkAreaState {
    pub fn load_workspace_preview(&mut self, tab_id: u64) {
        let client = self.client().clone();
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.extra.workspace.load(client, p.project_id.clone());
        }
    }

    fn workspace_mut(&mut self, tab_id: u64) -> Option<&mut WorkspaceState> {
        Some(&mut self.project_tab_mut(tab_id)?.extra.workspace)
    }
}

fn choice<S: 'static>(
    tab_id: u64,
    workspace: &Workspace,
    selected: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let owner = workspace.owner.clone();
    row()
        .key(format!("workspace-choice-{owner}"))
        .w_full()
        .items_center()
        .gap(6.)
        .px(10.)
        .py(6.)
        .radius(7.)
        .fill(if selected { c.active } else { c.card })
        .hover_fill(c.hover)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .role("button")
        .label(format!("{} · {}", workspace.title, workspace.caption()))
        .child(
            col()
                .min_w(0.)
                .grow(1.)
                .child(para(&workspace.title, BODY, c.text))
                .child(para(workspace.caption(), META, c.muted)),
        )
        .child(txt("›", LABEL, c.muted))
        .on_press(move |s: &mut S| {
            if let Some(state) = get_mut(s).workspace_mut(tab_id) {
                state.selected = if selected { None } else { Some(owner.clone()) };
            }
        })
}

pub fn workspace_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let state = &p.extra.workspace;
    let Some(data) = &state.data else {
        return if let Some(error) = &state.error {
            error_state("workspace-error", error, c, move |s: &mut S| {
                get_mut(s).load_workspace_preview(tab_id)
            })
        } else {
            state_message("workspace-loading", "Loading workspace…", c.muted)
        };
    };
    let mut body = scroll_body("workspace-preview", 760., narrow).child(
        row()
            .w_full()
            .items_center()
            .child(txt("Workspace", TITLE, c.text).grow(1.))
            .child(refresh(
                "workspace-refresh",
                "Refresh workspace",
                state.loading,
                c,
                move |s: &mut S| get_mut(s).load_workspace_preview(tab_id),
            )),
    );
    if let Some(error) = &state.error {
        body = body.child(
            para(
                format!("{error} Showing the last workspace state."),
                META,
                c.error,
            )
            .role("alert"),
        );
    }
    let items = &data.workspaces;
    let Some(default) = items
        .iter()
        .find(|w| w.app_url().is_some())
        .or_else(|| {
            items
                .iter()
                .find(|w| w.preview_current().is_some() && !w.reviewed)
        })
        .or_else(|| items.iter().find(|w| w.preview_current().is_some()))
        .or_else(|| items.first())
    else {
        return scroll(body.child(
            card(c).padding(12.).gap(4.).child(txt("No workspace yet", LABEL, c.text))
                .child(para("The project bot’s workspace and running app appear here when it starts building.", META, c.muted)),
        ));
    };
    let live = |w: &Workspace| w.owner == default.owner || w.active();
    let selected = state
        .selected
        .as_ref()
        .and_then(|owner| {
            items
                .iter()
                .find(|workspace| workspace.owner == *owner && (state.history || live(workspace)))
        })
        .unwrap_or(default);
    let active: Vec<_> = items.iter().filter(|w| live(w)).collect();
    if active.len() > 1 {
        let mut list = card(c)
            .padding(4.)
            .gap(1.)
            .child(txt("Current workspaces", SECTION, c.muted).padding(6.));
        for workspace in active {
            list = list.child(choice(
                tab_id,
                workspace,
                workspace.owner == selected.owner,
                c,
                get_mut,
            ));
        }
        body = body.child(list);
    }
    let earlier = !live(selected);
    if earlier {
        body = body.child(chip(
            "workspace-back-current",
            "Back to current workspace",
            false,
            c,
            move |s: &mut S| {
                if let Some(state) = get_mut(s).workspace_mut(tab_id) {
                    state.selected = None;
                }
            },
        ));
    }
    let mut summary = card(c)
        .padding(12.)
        .gap(4.)
        .key("workspace-summary")
        .child(para(&selected.title, TITLE, c.text))
        .child(para(selected.caption(), META, c.secondary));
    if let Some(explanation) = selected.status().1 {
        summary = summary.child(para(explanation, BODY, c.muted));
    }
    if let Some(url) = selected.app_url().filter(|_| !earlier).map(str::to_owned) {
        summary = summary.child(button(
            "workspace-open-app",
            "Open running app",
            true,
            true,
            c,
            move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
        ));
    }
    body = body.child(summary).child(handoffs(selected, c));
    if !selected.services.is_empty() {
        body = body.child(terminals(tab_id, selected, state, c, get_mut));
    }
    let previous: Vec<_> = items.iter().filter(|w| !live(w)).collect();
    if !previous.is_empty() {
        let mut history = col().w_full().gap(4.).child(chip(
            "workspace-history",
            &format!("Earlier workspaces ({})", previous.len()),
            state.history,
            c,
            move |s: &mut S| {
                if let Some(state) = get_mut(s).workspace_mut(tab_id) {
                    state.history = !state.history;
                }
            },
        ));
        if state.history {
            let limit = state.limit.max(HISTORY_PAGE);
            for workspace in previous.iter().take(limit) {
                history = history.child(choice(
                    tab_id,
                    workspace,
                    workspace.owner == selected.owner,
                    c,
                    get_mut,
                ));
            }
            if previous.len() > limit {
                history = history.child(chip(
                    "workspace-history-more",
                    "Show more",
                    false,
                    c,
                    move |s: &mut S| {
                        if let Some(state) = get_mut(s).workspace_mut(tab_id) {
                            state.limit = limit + HISTORY_PAGE;
                        }
                    },
                ));
            }
        }
        body = body.child(history);
    }
    scroll(body)
}

fn handoffs(workspace: &Workspace, c: &ThemeColors) -> El {
    let mut list = card(c)
        .key("workspace-handoffs")
        .padding(10.)
        .gap(6.)
        .child(txt("In this preview", SECTION, c.muted));
    if workspace.assignments.is_empty() {
        return list.child(para(
            match (
                workspace.preview_current(),
                workspace.preview_current().is_some_and(|p| p.whole),
            ) {
                (_, true) => "The preview runs the entire reviewed workspace.",
                (Some(_), _) => "The preview runs the workspace source, before any changes.",
                _ => "The project bot has not handed off any changes.",
            },
            BODY,
            c.muted,
        ));
    }
    for handoff in &workspace.assignments {
        let waiting = workspace.waiting.get(&handoff.id);
        let (status, note, tone) = match waiting {
            Some(w) if w.reason.is_some() => ("Not added", w.reason.clone(), c.error),
            Some(w) => match &w.waiting_on {
                Some(prerequisite) => (
                    "Waiting",
                    Some(format!("Waiting on {}", prerequisite.title)),
                    c.waiting,
                ),
                None => ("Adding", None, c.waiting),
            },
            None if workspace.includes(handoff) => ("Included", None, success(c)),
            None => ("Not included", None, c.muted),
        };
        list = list.child(
            row()
                .key(format!("workspace-handoff-{}", handoff.id))
                .w_full()
                .gap(6.)
                .items_start()
                .pt(5.)
                .border_sides([1., 0., 0., 0.], c.edge_soft)
                .child(
                    col()
                        .grow(1.)
                        .min_w(0.)
                        .child(para(&handoff.title, BODY, c.text))
                        .child(para(
                            note.unwrap_or_else(|| format!("{} files", handoff.paths.len())),
                            META,
                            c.muted,
                        )),
                )
                .child(txt(status, META, tone)),
        );
    }
    list
}

fn terminals<S: 'static>(
    tab_id: u64,
    workspace: &Workspace,
    state: &WorkspaceState,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut list =
        col()
            .key("workspace-terminals")
            .w_full()
            .gap(6.)
            .child(txt("Terminals", SECTION, c.muted));
    for service in &workspace.services {
        let id = (workspace.owner.clone(), service.name.clone());
        let name = workspace
            .commands
            .iter()
            .find(|command| command.id == service.name)
            .map_or(service.name.as_str(), |cmd| cmd.name.as_str());
        let expanded = !state.collapsed.contains(&id);
        let label = format!(
            "{} {name} · {}",
            if expanded { "▾" } else { "▸" },
            service.state
        );
        let mut header = row().w_full().gap(6.).items_center().child(chip(
            &format!("workspace-terminal-{}", service.name),
            &label,
            false,
            c,
            move |s: &mut S| {
                if let Some(state) = get_mut(s).workspace_mut(tab_id) {
                    if !state.collapsed.remove(&id) {
                        state.collapsed.insert(id.clone());
                    }
                }
            },
        ));
        if let Some(url) = service.app_url().map(str::to_owned) {
            header = header.child(chip(
                &format!("workspace-service-open-{}", service.name),
                "Open",
                false,
                c,
                move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
            ));
        }
        let mut panel = card(c).padding(6.).gap(5.).child(header);
        if expanded {
            let mut output = col()
                .w_full()
                .max_h(220.)
                .min_h(0.)
                .scroll(ScrollSpec { stick_bottom: true })
                .child(para(format!("$ {}", service.command), CODE, c.muted));
            let lines: Vec<_> = service.output.lines().rev().take(400).collect();
            for line in lines.into_iter().rev() {
                output = output.child(para(line, CODE, c.text));
            }
            if service.output.trim().is_empty() {
                output = output.child(para("No output yet.", CODE, c.muted));
            }
            panel = panel.child(output);
        }
        list = list.child(panel);
    }
    list
}
