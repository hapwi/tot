//! Receipts for agent-requested navigation belong to the window that sent the message.
use crate::{
    HistoryNotice, Page, State, browser,
    host::work_window::WindowContext,
    work_area::{ChangesScope, ProjectSubView, WorkTabKind},
    work_area_record::{RecordWorker, WorkRecord},
};
use rune::{Latest, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::Cell,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Action {
    pub request_id: String,
    expires_at: u64,
    pub target: Target,
    #[serde(skip)]
    pub record: Option<Result<WorkRecord, String>>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Target {
    Conversation,
    #[serde(rename = "removeProject")]
    RemoveProject { project_id: String },
    Project {
        project_id: String,
        view: String,
        workspace: Workspace,
        scope: String,
    },
    Changelog {
        project_id: String,
        workspace: Workspace,
    },
    File {
        project_id: String,
        path: String,
        workspace: Workspace,
    },
    Worker {
        thread_id: String,
        agent: RecordWorker,
    },
    Device {
        view_id: String,
        host_id: String,
        device_id: String,
    },
    Preview {
        url: String,
    },
    Assignment {
        work_id: String,
    },
    Coordinator {
        work_id: String,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Workspace {
    Checkout,
    Thread { thread_id: String },
}
impl Workspace {
    fn id(&self) -> String {
        match self {
            Self::Checkout => "checkout".into(),
            Self::Thread { thread_id } => format!("thread:{thread_id}"),
        }
    }
}
enum Surface {
    Conversation,
    Worker(Page),
    ProjectRemoval(String),
    Tab(u64),
    Browser(u64, u64),
}
struct Observing {
    token: String,
    action: Action,
    frame: u64,
    surface: Result<Surface, String>,
    deadline: u64,
}
struct Receipt {
    token: String,
    id: String,
    expires: u64,
    outcome: Value,
}

pub(crate) struct WindowActions {
    pub enabled: bool,
    pub visible: bool,
    pub hosting: Option<bool>,
    pub frame: Cell<u64>,
    next: f64,
    read: Latest<Option<(String, Action)>>,
    ack: Latest<bool>,
    observing: Option<Observing>,
    receipt: Option<Receipt>,
}
impl Default for WindowActions {
    fn default() -> Self {
        Self {
            enabled: false,
            visible: true,
            hosting: None,
            frame: Cell::default(),
            next: 0.,
            read: Latest::default(),
            ack: Latest::default(),
            observing: None,
            receipt: None,
        }
    }
}
impl WindowActions {
    pub fn set_waker(&self, w: rune::Waker) {
        self.read.set_waker(w.clone());
        self.ack.set_waker(w);
    }
}
fn millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub(super) fn update_context(s: &State) {
    if !s.window_actions.enabled {
        return;
    }
    let project = if s.work_area {
        s.work_area_state.active_tab().and_then(|t| match &t.kind {
            WorkTabKind::Project(p) | WorkTabKind::File(p) => Some(p.project_id.clone()),
            _ => None,
        })
    } else {
        None
    };
    s.host.set_window_context(WindowContext {
        visible: s.window_actions.visible,
        open: s.work_area,
        project,
        browser_id: s.browser.browser_client_id(),
        native_preview: true,
    });
}

fn open(s: &mut State, a: &mut Action) -> Result<Surface, String> {
    if matches!(a.target, Target::Conversation) {
        s.open(Page::Main);
        return Ok(Surface::Conversation);
    }
    if let Target::RemoveProject { project_id } = &a.target {
        if !s.surfaces.scopes().can_manage_limits { return Err("Full control is required to manage projects.".into()); }
        s.open_surface(crate::desktop_surfaces::DesktopSurface::Settings);
        s.surfaces.request_project_removal(project_id.clone());
        return Ok(Surface::ProjectRemoval(project_id.clone()));
    }
    if let Target::Worker { thread_id, agent } = &a.target {
        if agent.thread_id != *thread_id {
            return Err("The requested worker identity changed.".into());
        }
        return Ok(Surface::Worker(s.open_worker_reference(agent.clone())));
    }
    s.changes_menu.open = false;
    s.terminals_menu.open = false;
    if !s.work_area {
        s.open_work_area();
    }
    let wa = &mut s.work_area_state;
    match &a.target {
        Target::Project {
            project_id,
            workspace,
            ..
        }
        | Target::Changelog {
            project_id,
            workspace,
        }
        | Target::File {
            project_id,
            workspace,
            ..
        } => {
            let title = wa
                .host_projects
                .iter()
                .chain(&wa.catalog_projects)
                .find(|p| &p.id == project_id)
                .map_or(project_id.as_str(), |p| &p.title)
                .to_owned();
            wa.open_project(project_id, &title);
            let id = wa.active_tab().ok_or("The project could not open.")?.id;
            wa.select_target(&workspace.id());
            match &a.target {
                Target::File { path, .. } => wa.open_file_tab(id, path),
                Target::Changelog { .. } => wa.set_project_view(id, ProjectSubView::Changelog),
                Target::Project { view, scope, .. } if view == "changes" => {
                    wa.set_project_view(id, ProjectSubView::Changes);
                    wa.set_changes_scope(
                        id,
                        if scope == "branch" {
                            ChangesScope::Branch
                        } else {
                            ChangesScope::WorkingTree
                        },
                    );
                }
                Target::Project { view, .. } if view == "files" => {
                    wa.set_project_view(id, ProjectSubView::Files);
                    wa.clear_selected_file(id);
                    wa.load_files(id, "");
                }
                _ => return Err("This project view is unavailable.".into()),
            }
        }
        Target::Device { view_id, host_id, device_id } => wa.open_device(view_id, host_id, device_id),
        Target::Preview { url } => {
            if let browser::Capability::Unsupported(reason) = browser::capability() {
                return Err(reason);
            }
            let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid preview URL.")?;
            if !matches!(parsed.scheme(), "http" | "https") {
                return Err("A preview needs a web address.".into());
            }
            wa.show_browser();
            s.browser.new_tab(url);
            let (tabs, active) = s.browser.pages();
            return Ok(Surface::Browser(
                wa.active_tab().unwrap().id,
                tabs[active].id,
            ));
        }
        Target::Assignment { .. } | Target::Coordinator { .. } => {
            let record = a.record.take().ok_or("Work details were unavailable.")??;
            wa.show_record(record);
        }
        _ => return Err("This version cannot open the requested destination.".into()),
    }
    wa.active_tab()
        .map(|t| Surface::Tab(t.id))
        .ok_or("The requested tab could not open.".into())
}

fn observed(s: &State, o: &Observing) -> Result<Option<Value>, String> {
    let moved = || "The user moved away before this view opened.".to_owned();
    let surface = o.surface.as_ref().map_err(Clone::clone)?;
    if !s.window_actions.visible {
        return Err("The window is hidden.".into());
    }
    if s.window_actions.frame.get() == o.frame {
        return Ok(None);
    }
    if let Surface::ProjectRemoval(id) = surface {
        return s.surfaces.observe_project_removal(id);
    }
    if matches!(surface, Surface::Conversation) {
        if s.page != Page::Main || (s.work_area && s.work_area_state.bench.expanded) || s.surfaces.active().is_some() {
            return Err(moved());
        }
        return Ok(Some(
            json!({"status":"accepted","surfaceId":"conversation"}),
        ));
    }
    if let Surface::Worker(page) = surface {
        if &s.page != page || !crate::workspace_view::conversation_shown(s)
            || s.show_team || (s.narrow.get() && s.sidebar) {
            return Err(moved());
        }
        if let Some(HistoryNotice::Failed(error) | HistoryNotice::EarlierFailed(error)) = &s.history_error {
            return Err(error.clone());
        }
        let ready = s.history_loaded && s.history_error.is_none() && !s.worker_history_cached;
        return Ok(ready.then(|| json!({"status":"accepted","surfaceId":"worker"})));
    }
    if !s.work_area
        || s.work_area_state.picker.is_some()
        || s.surfaces.active().is_some()
        || s.changes_menu.open
        || s.terminals_menu.open
    {
        return Err(moved());
    }
    let tab = s.work_area_state.active_tab().ok_or_else(moved)?;
    let id = match surface {
        Surface::Tab(id) | Surface::Browser(id, _) => *id,
        _ => unreachable!(),
    };
    if tab.id != id {
        return Err(moved());
    }
    let (loading, error) = match (&tab.kind, &o.action.target) {
        (
            WorkTabKind::Project(p),
            Target::Project {
                workspace,
                view,
                scope,
                ..
            },
        ) if p.target == workspace.id() => match p.view {
            ProjectSubView::Changes
                if view == "changes" && p.changes_scope.wire_value() == scope =>
            {
                (p.changes_loading, &p.changes_error)
            }
            ProjectSubView::Files if view == "files" && p.path.is_empty() => {
                (p.files_loading, &p.files_error)
            }
            _ => return Err(moved()),
        },
        (WorkTabKind::Project(p), Target::Changelog { workspace, .. })
            if p.view == ProjectSubView::Changelog && p.target == workspace.id() =>
        {
            (
                p.changelogs_loading || p.changelog_loading,
                if p.changelogs_error.is_some() {
                    &p.changelogs_error
                } else {
                    &p.changelog_error
                },
            )
        }
        (
            WorkTabKind::File(p),
            Target::File {
                workspace, path, ..
            },
        ) if p.target == workspace.id() && p.selected_file.as_ref() == Some(path) => {
            (p.file_loading, &p.file_error)
        }
        (WorkTabKind::Simulator(sim), Target::Device { view_id, .. }) => {
            if sim.remote.view_id.as_ref() != Some(view_id) {
                return Err(moved());
            }
            if let Some(error) = &sim.remote.stream_error {
                return Err(error.clone());
            }
            (sim.remote.screen.is_none(), &sim.action_error)
        }
        (WorkTabKind::Record(r), _) => (false, &r.error),
        (WorkTabKind::Browser, Target::Preview { .. }) => {
            let Surface::Browser(_, page) = surface else {
                return Err(moved());
            };
            let (tabs, active) = s.browser.pages();
            if tabs.get(active).is_none_or(|t| t.id != *page) {
                return Err(moved());
            }
            if !s.browser.preview_presented(*page)? {
                return Ok(None);
            }
            return Ok(Some(
                json!({"status":"accepted","surfaceId":format!("browser-{id}"),"tabId":format!("preview-{page}")}),
            ));
        }
        _ => return Err(moved()),
    };
    if let Some(error) = error {
        return Err(error.clone());
    }
    Ok((!loading).then(|| json!({"status":"accepted","surfaceId":format!("tab-{id}")})))
}

pub(super) fn poll(s: &mut State, now: f64, tx: &mut Tx) -> bool {
    if !s.window_actions.enabled {
        return false;
    }
    update_context(s);
    let wall = millis();
    let mut changed = false;
    if let Some(Some((token, mut action))) = s.window_actions.read.take()
        && s.window_actions.visible
        && action.expires_at > wall
    {
        let surface = open(s, &mut action);
        s.window_actions.observing = Some(Observing {
            token,
            deadline: action.expires_at.min(wall + 15000),
            action,
            surface,
            frame: s.window_actions.frame.get(),
        });
        changed = true;
    }
    if let Some(o) = s.window_actions.observing.as_ref() {
        let result = if wall >= o.deadline {
            Err("The requested view did not finish opening in time.".into())
        } else {
            observed(s, o)
        };
        let outcome = match result {
            Ok(x) => x,
            Err(error) => Some(json!({"status":"failed","error":error})),
        };
        if let Some(outcome) = outcome {
            let o = s.window_actions.observing.take().unwrap();
            s.window_actions.receipt = Some(Receipt {
                token: o.token,
                id: o.action.request_id,
                expires: o.action.expires_at,
                outcome,
            });
            s.window_actions.next = now;
        } else {
            tx.wake_after(Duration::from_millis(100));
        }
    }
    let w = &mut s.window_actions;
    if w.ack.take() == Some(true) || w.receipt.as_ref().is_some_and(|r| r.expires <= wall) {
        w.receipt = None;
    }
    if now >= w.next && w.observing.is_none() && !w.read.is_pending() && !w.ack.is_pending() {
        w.next = now + 2.5;
        let host = s.host.clone();
        if let Some(r) = &w.receipt {
            w.ack.request(
                (r.token.clone(), r.id.clone(), r.outcome.clone()),
                move |(token, id, outcome)| {
                    host.acknowledge_window_action(&token, &id, outcome).is_ok()
                },
            );
        } else {
            w.read.request(w.visible, move |visible| {
                let token = host.window_token().ok()??;
                if !visible {
                    return None;
                }
                let action = host.checked_window_action(&token).ok()??;
                Some((token, action))
            });
        }
    }
    tx.wake_after(Duration::from_secs_f64((w.next - now).clamp(0.1, 2.5)));
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work_area_client::WorkAreaClient;
    use rune::{Env, Key, KeyEvent, Runtime};
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
        thread,
        time::Instant,
    };

    #[derive(Default)]
    struct Seen {
        registrations: Vec<Value>,
        message: Value,
        checks: usize,
        receipts: Vec<Value>,
        paths: Vec<String>,
    }

    #[test]
    fn window_actions_bind_a_cold_send_open_exact_file_and_retry_receipt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Seen::default()));
        let log = seen.clone();
        let server = thread::spawn(move || {
            for incoming in listener.incoming() {
                let mut conn = incoming.unwrap();
                let mut input = BufReader::new(conn.try_clone().unwrap());
                let mut first = String::new();
                input.read_line(&mut first).unwrap();
                let path = first.split_whitespace().nth(1).unwrap();
                let mut length = 0;
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    input.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some((key, value)) = line.split_once(':')
                        && key.eq_ignore_ascii_case("content-length")
                    {
                        length = value.trim().parse().unwrap();
                    }
                    headers.push_str(&line.to_ascii_lowercase());
                }
                let mut body = vec![0; length];
                input.read_exact(&mut body).unwrap();
                let body = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let mut h = log.lock().unwrap();
                h.paths.push(path.to_owned());
                let mut status = "200 OK";
                let reply = match path.split('?').next().unwrap() {
                    "/api/workbench/client" => {
                        h.registrations.push(body);
                        json!({"clientToken":"my-window"})
                    }
                    "/api/message" => {
                        h.message = body;
                        json!({"ok":true})
                    }
                    "/api/workbench/actions" => {
                        assert!(headers.contains("x-tot-client: my-window"));
                        json!({"requests":[{"requestId":"file-open","expiresAt":millis()+30000,"target":{
                            "kind":"file","projectId":"demo","path":"src/lib.rs","workspace":{"kind":"thread","threadId":"feature/one"}
                        }}]})
                    }
                    "/api/workbench/action/check" => {
                        assert_eq!(
                            body,
                            json!({"clientToken":"my-window","requestId":"file-open"})
                        );
                        h.checks += 1;
                        json!({"ok":true})
                    }
                    "/api/workbench/file" => {
                        json!({"kind":"text","path":"src/lib.rs","text":"fn example() {}"})
                    }
                    "/api/workbench/action/ack" => {
                        h.receipts.push(body);
                        if h.receipts.len() == 1 {
                            status = "503 Unavailable";
                        }
                        json!({})
                    }
                    _ => json!({}),
                };
                let done = h.receipts.len() == 2;
                drop(h);
                let reply = reply.to_string();
                let _ = write!(
                    conn,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                );
                if done {
                    break;
                }
            }
        });
        let mut s = crate::tests::state(&endpoint, false);
        s.work_area_state
            .set_client(WorkAreaClient::new(&endpoint, "", "", None).unwrap());
        s.window_actions.enabled = true;
        update_context(&s);
        s.host
            .send(None, "Open the project file", "message-identifier-123")
            .unwrap();
        let mut rt = Runtime::new(s, crate::view, (980., 720.), Env::new(true, 1.));
        rt.on_key = Some(|s, _, tx| {
            let changed = s.work_area_state.poll(&s.catalog, s.work_area);
            // Advance the polling interval without sleeping for the production heartbeat.
            poll(s, s.window_actions.next, tx) || changed
        });
        let start = Instant::now();
        while seen.lock().unwrap().receipts.len() < 2 {
            assert!(start.elapsed() < Duration::from_secs(8));
            rt.key(KeyEvent {
                key: Key::Pause,
                mods: Default::default(),
            });
            rt.frame(1. / 60.);
            thread::sleep(Duration::from_millis(5));
        }
        server.join().unwrap();
        let h = seen.lock().unwrap();
        assert_eq!(h.registrations[0]["nativePreview"], true);
        assert_eq!(h.message["clientToken"], "my-window");
        assert!(h.message.get("clientBrowser").is_none());
        assert!(
            h.registrations
                .iter()
                .skip(1)
                .all(|r| r["clientToken"] == "my-window")
        );
        assert_eq!(h.checks, 1);
        assert_eq!(h.receipts[0], h.receipts[1]);
        assert_eq!(h.receipts[0]["status"], "accepted");
        assert_eq!(h.receipts[0]["requestId"], "file-open");
        assert!(h.paths.iter().any(|p| p.starts_with("/api/workbench/file?")
            && p.contains("target=thread%3Afeature%2Fone")));
        assert!(
            matches!(rt.state.work_area_state.active_tab().map(|t|&t.kind),Some(WorkTabKind::File(f))
            if f.selected_file.as_deref()==Some("src/lib.rs") && f.target=="thread:feature/one" && f.file_content.is_some())
        );
    }

    #[test]
    fn worker_reference_opens_the_conversation_and_reads_the_exact_environment() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (requests, received) = std::sync::mpsc::channel();
        let server = thread::spawn(move || {
            for body in [
                r#"{"items":[{"id":"m2","type":"assistant_message","text":"Remote worker result"}],"historyBefore":42}"#,
                r#"{"items":[{"id":"m1","type":"user_message","text":"Original request"}]}"#,
            ] {
                let (mut conn, _) = listener.accept().unwrap();
                let mut input = BufReader::new(conn.try_clone().unwrap());
                let mut line = String::new();
                input.read_line(&mut line).unwrap();
                requests.send(line).unwrap();
                loop {
                    line = String::new();
                    if input.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                        break;
                    }
                }
                write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        let mut s = crate::tests::state(&endpoint, false);
        let mut a: Action = serde_json::from_value(json!({
            "requestId":"remote-worker", "expiresAt":millis()+30000,
            "target":{"kind":"worker","threadId":"child",
                "agent":{"threadId":"child","title":"Remote worker","status":"finished","environmentId":"remote"}}
        })).unwrap();
        let surface = open(&mut s, &mut a);
        assert_eq!(s.page, Page::WorkerReference { thread: "child".into(), environment: Some("remote".into()) });
        assert_eq!(s.worker_title, "Remote worker");
        assert!(!s.deliver("do not send".into()));
        assert!(s.work_area_state.tabs.is_empty());
        let o = Observing { token: "window".into(), action: a, frame: 0, surface, deadline: millis()+15000 };
        s.window_actions.frame.set(1);
        assert_eq!(observed(&s, &o).unwrap(), None);

        let line = received.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(line.contains("threadId=child&environmentId=remote"));
        assert!(line.contains("window=recent"));
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if let Some(result) = s.worker_history.take(|| panic!("history read disconnected")) {
                s.recent_loaded(result.unwrap());
                break;
            }
            assert!(Instant::now() < deadline, "Worker history did not load");
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(s.messages[0].text, "Remote worker result");
        assert_eq!(observed(&s, &o).unwrap().unwrap()["surfaceId"], "worker");

        s.load_earlier();
        let line = received.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(line.contains("threadId=child&environmentId=remote"));
        assert!(line.contains("beforePosition=42"));
        server.join().unwrap();
        assert!(s.back());
        assert_eq!(s.page, Page::Main);
        assert!(observed(&s, &o).is_err());
    }

    #[test]
    fn worker_reference_from_work_record_keeps_the_browser_and_opens_the_team_conversation() {
        let mut s = crate::tests::state("http://127.0.0.1:1", false);
        s.work_area = true;
        s.work_area_state.show_browser();
        s.work_area_state.show_record(WorkRecord {
            key: "assignment:one".into(),
            title: "Assignment".into(),
            workers: vec![RecordWorker {
                title: "Worker result".into(), thread_id: "child".into(), status: "finished".into(),
                ..Default::default()
            }],
            ..Default::default()
        });
        let record_tab = s.work_area_state.active_tab().unwrap().id;
        let mut rt = Runtime::new(s, crate::workspace_view::view, (550., 740.), Env::new(true, 1.));
        rt.frame(0.);
        let button = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("record-worker-0")).unwrap();
        let [x, y, w, h] = button.rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
        let worker = rt.state.work_area_state.take_worker().unwrap();
        rt.state.open_worker_reference(worker);
        rt.invalidate();
        rt.frame(0.);
        assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "child".into() });
        assert!(!rt.state.work_area);
        assert_eq!(rt.state.work_area_state.active_tab().unwrap().id, record_tab);
        assert!(rt.state.work_area_state.browser_slot().is_some());
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("transcript")));
    }

    #[test]
    fn window_actions_require_a_visible_frame_and_the_original_selection() {
        let mut s = crate::tests::state("http://127.0.0.1:1", false);
        let mut a: Action =
            serde_json::from_value(json!({"requestId":"assignment","expiresAt":millis()+30000,
            "target":{"kind":"assignment","workId":"work-one"}}))
            .unwrap();
        a.record = Some(Ok(WorkRecord {
            key: "assignment:work-one".into(),
            title: "Assignment".into(),
            status: "complete".into(),
            rows: vec!["A real result".into()],
            ..Default::default()
        }));
        let surface = open(&mut s, &mut a);
        let o = Observing {
            token: "window".into(),
            action: a,
            frame: 0,
            surface,
            deadline: millis() + 15000,
        };
        assert_eq!(observed(&s, &o).unwrap(), None);
        s.window_actions.frame.set(1);
        assert_eq!(observed(&s, &o).unwrap().unwrap()["status"], "accepted");
        s.window_actions.visible = false;
        assert!(observed(&s, &o).is_err());
        s.window_actions.visible = true;
        s.open(Page::Main);
        assert!(observed(&s, &o).is_err());
    }
}
