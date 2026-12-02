mod host;
mod icons;
mod provider_icons;
mod transcript;
pub use host::Connection;
use host::{Catalog, Host};
mod workspace_view;
use rune::{App, AppSpec, Latest, TextEdit, Tx};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::Duration,
};
use transcript::Message;
use workspace_view::view;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Default)]
enum Page {
    #[default]
    Main,
    Project(String),
    Worker {
        project: String,
        thread: String,
    },
}
#[derive(PartialEq, Eq)]
enum History {
    Main,
    Thread(String, bool),
    Empty,
    Unavailable,
}

#[derive(Clone)]
struct DeliveryReceipt {
    draft: String,
    id: String,
    worker: Option<(String, String)>,
}

struct State {
    host: Host,
    page: Page,
    catalog: Catalog,
    catalog_received: std::time::Instant,
    next_timer_tick: f64,
    orb: rune::Pixels,
    antigravity: rune::Pixels,
    marks: HashMap<String, Option<rune::Image>>,
    loading_marks: HashMap<String, Latest<Option<rune::Image>>>,
    messages: Vec<Message>,
    recent: VecDeque<(History, Vec<Message>)>,
    worker_title: String,
    editor: TextEdit,
    drafts: HashMap<Page, String>,
    receipts: HashMap<Page, DeliveryReceipt>,
    sidebar: bool,
    show_team: bool,
    can_operate: bool,
    in_flight: bool,
    desktop_navigation: bool,
    project_filter: TextEdit,
    visits: HashMap<String, u64>,
    visit_sender: Option<std::sync::mpsc::Sender<String>>,
    expanded_messages: HashSet<String>,
    embedded: bool,
    can_chat: bool,
    catalog_error: Option<String>,
    history_error: Option<String>,
    delivery_errors: HashMap<Page, String>,
    refresh: Latest<Result<Catalog, String>>,
    history: Latest<Result<Vec<Message>, String>>,
    wake: Option<rune::Waker>,
    next_read: f64,
    deliveries: HashMap<Page, Latest<(String, Result<(), String>)>>,
}
impl State {
    fn target(&self) -> History {
        let project = |id: &str| self.catalog.project_bots.iter().find(|c| c.id == id);
        match &self.page {
            Page::Main if self.embedded => History::Empty,
            Page::Main => History::Main,
            Page::Project(id) => match project(id) {
                Some(c) => c
                    .thread_id
                    .as_ref()
                    .map_or(History::Empty, |t| History::Thread(t.clone(), true)),
                None => History::Unavailable,
            },
            Page::Worker {
                project: id,
                thread,
            } if project(id).is_some() => History::Thread(thread.clone(), false),
            Page::Worker { .. } => History::Unavailable,
        }
    }
    fn load(&mut self) {
        let host = self.host.clone();
        match self.target() {
            target @ (History::Main | History::Thread(..)) => {
                self.history.request(target, move |target| match target {
                    History::Main => host.history(None, false),
                    History::Thread(thread, project) => host.history(Some(&thread), project),
                    _ => unreachable!(),
                })
            }
            target => {
                self.history.cancel();
                self.messages.clear();
                self.history_error = (target == History::Unavailable)
                    .then(|| "This project channel is unavailable.".into());
            }
        }
    }
    fn refresh_catalog(&self) {
        let host = self.host.clone();
        self.refresh.request((), move |_| host.catalog());
    }
    fn refreshed(&mut self, result: Result<Catalog, String>) {
        match result {
            Ok(catalog) => {
                let previous = self.target();
                self.catalog = catalog;
                self.catalog_received = std::time::Instant::now();
                self.order_visited_projects();
                for channel in &self.catalog.project_bots {
                    if let Some(id) = &channel.project_id
                        && !channel.self_source
                        && !self.marks.contains_key(id)
                        && !self.loading_marks.contains_key(id)
                    {
                        let job = Latest::default();
                        if let Some(wake) = &self.wake {
                            job.set_waker(wake.clone());
                        }
                        let host = self.host.clone();
                        job.request(id.clone(), move |id| host.project_mark(&id));
                        self.loading_marks.insert(id.clone(), job);
                    }
                }
                self.catalog_error = None;
                if self.target() != previous {
                    self.messages.clear();
                    self.load();
                }
            }
            Err(error) => self.catalog_error = Some(format!("Couldn’t refresh channels. {error}")),
        }
    }
    fn order_visited_projects(&mut self) {
        // Drop local visits once the host has incorporated them. A read-only device
        // keeps its own visits in this window while still following newer host work.
        self.visits.retain(|id, at| self.catalog.project_bots.iter()
            .any(|c| c.id == *id && c.last_activity_at_ms < *at));
        if !self.visits.is_empty() {
            self.catalog.project_bots.sort_by_key(|c| std::cmp::Reverse(
                c.last_activity_at_ms.max(*self.visits.get(&c.id).unwrap_or(&0))
            ));
        }
    }
    fn open(&mut self, page: Page) {
        if let Page::Project(id) | Page::Worker { project: id, .. } = &page
            && self.catalog.project_bots.iter().any(|c| &c.id == id)
        {
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default().as_millis() as u64;
            self.visits.insert(id.clone(), at);
            self.order_visited_projects();
            if let Some(sender) = &self.visit_sender {
                let _ = sender.send(id.clone());
            }
        }
        self.sidebar = false;
        self.show_team = false;
        self.in_flight = false;
        if self.page == page {
            return;
        }
        self.drafts
            .insert(self.page.clone(), self.editor.text.clone());
        self.editor = TextEdit::new(self.drafts.get(&page).map(String::as_str).unwrap_or(""));
        if let Page::Worker { project, thread } = &page {
            self.worker_title = self
                .catalog
                .project_bots
                .iter()
                .find(|c| &c.id == project)
                .and_then(|c| c.workers.iter().find(|w| &w.thread_id == thread))
                .map(|w| w.task_title().to_owned())
                .unwrap_or_else(|| "Worker".into());
        }
        if !self.messages.is_empty() {
            self.recent
                .push_back((self.target(), std::mem::take(&mut self.messages)));
            if self.recent.len() > 8 {
                self.recent.pop_front();
            }
        }
        self.expanded_messages.clear();
        self.page = page;
        let target = self.target();
        self.messages = self
            .recent
            .iter()
            .position(|(route, _)| *route == target)
            .and_then(|i| self.recent.remove(i))
            .map(|(_, messages)| messages)
            .unwrap_or_default();
        self.history_error = None;
        self.load();
    }
    fn steer_target(&self) -> Option<(&str, &str)> {
        let Page::Worker { project, thread } = &self.page else {
            return None;
        };
        let channel = self
            .catalog
            .project_bots
            .iter()
            .find(|p| p.id == *project)?;
        let worker = channel.workers.iter().find(|w| w.thread_id == *thread)?;
        let run = &worker.run;
        if !self.can_operate
            || run.paused
            || !matches!(run.status.as_str(), "running" | "in_progress")
        {
            return None;
        }
        Some((
            thread,
            run.active_run_id.as_deref().or(run.run_id.as_deref())?,
        ))
    }
    fn send(&mut self) {
        let text = self.editor.text.trim().to_owned();
        let worker = self
            .steer_target()
            .map(|(t, r)| (t.to_owned(), r.to_owned()));
        if (!self.can_chat && worker.is_none())
            || self.deliveries.contains_key(&self.page)
            || text.is_empty()
            || text.chars().count() > 20000
        {
            return;
        }
        let recipient = match &self.page {
            Page::Main => None,
            Page::Project(id) if self.catalog.project_bots.iter().any(|c| c.id == *id) => {
                Some(id.clone())
            }
            Page::Worker { .. } if worker.is_some() => None,
            _ => return,
        };
        let receipt = self
            .receipts
            .get(&self.page)
            .filter(|receipt| receipt.draft == text)
            .cloned()
            .unwrap_or_else(|| DeliveryReceipt {
                draft: text.clone(),
                id: uuid::Uuid::new_v4().to_string(),
                worker,
            });
        self.receipts.insert(self.page.clone(), receipt.clone());
        let host = self.host.clone();
        self.delivery_errors.remove(&self.page);
        let pending = Latest::default();
        if let Some(wake) = &self.wake {
            pending.set_waker(wake.clone());
        }
        pending.request((), move |_| {
            let result = match receipt.worker {
                Some((thread, run)) => host.steer(&thread, &run, &text, &receipt.id),
                None => host.send(recipient.as_deref(), &text, &receipt.id),
            };
            (text, result)
        });
        self.deliveries.insert(self.page.clone(), pending);
    }
    fn delivered(&mut self, page: Page, sent: String, result: Result<(), String>) {
        self.deliveries.remove(&page);
        match result {
            Ok(()) => {
                self.receipts.remove(&page);
                if self.page == page && self.editor.text.trim() == sent {
                    self.editor = TextEdit::new("");
                }
                if self
                    .drafts
                    .get(&page)
                    .is_some_and(|draft| draft.trim() == sent)
                {
                    self.drafts.remove(&page);
                }
                if self.page == page {
                    self.load();
                }
            }
            Err(error) => {
                self.delivery_errors.insert(page, error);
            }
        }
    }
}
fn poll(s: &mut State, now: f64, tx: &mut Tx) -> bool {
    let mut changed = false;
    if let Some(result) = s.refresh.take() {
        s.refreshed(result);
        changed = true;
    }
    if let Some(result) = s.history.take() {
        match result {
            Ok(messages) => {
                s.messages = messages;
                s.history_error = None;
            }
            Err(error) => s.history_error = Some(error),
        }
        changed = true;
    }
    s.loading_marks.retain(|id, job| {
        if let Some(mark) = job.take() {
            s.marks.insert(id.clone(), mark);
            changed = true;
            return false;
        }
        true
    });
    let finished: Vec<_> = s
        .deliveries
        .iter()
        .filter_map(|(page, pending)| pending.take().map(|result| (page.clone(), result)))
        .collect();
    for (page, (sent, result)) in finished {
        s.delivered(page, sent, result);
        changed = true;
    }
    if now >= s.next_read {
        if !s.refresh.is_pending() {
            s.refresh_catalog();
        }
        if !s.history.is_pending() {
            s.load();
        }
        s.next_read = now + 5.0;
    }
    let ticking = s.catalog.project_bots.iter().any(|c| {
        let visible = s.in_flight || match &s.page {
            Page::Project(id) | Page::Worker { project: id, .. } => id == &c.id,
            Page::Main => false,
        };
        visible && c.workers.iter().any(|w| w.run.timing.as_ref().is_some_and(host::Timing::is_live))
    });
    if ticking && now >= s.next_timer_tick {
        s.next_timer_tick = now + 1.;
        changed = true;
    }
    tx.wake_after(Duration::from_secs(if ticking { 1 } else { 5 }));
    changed
}
fn workspace(
    host: Host,
    embedded: bool,
    can_chat: bool,
    can_operate: bool,
    desktop_navigation: bool,
) -> App<State> {
    let spec = AppSpec {
        fonts: &[
            include_bytes!("../../native/Shared/Resources/Fonts/Inter-Regular.ttf"),
            include_bytes!("../../native/Shared/Resources/Fonts/Inter-Medium.ttf"),
            include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Regular.ttf"),
            include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Medium.ttf"),
        ],
        families: ("Inter", "OpenMono"),
        setup: Some(|s: &mut State, w| {
            if s.can_chat {
                let host = s.host.clone();
                let (send, visits) = std::sync::mpsc::channel::<String>();
                s.visit_sender = Some(send);
                std::thread::spawn(move || {
                    for project in visits {
                        let _ = host.project_opened(&project);
                    }
                });
            }
            s.refresh.set_waker(w.clone());
            s.history.set_waker(w.clone());
            s.wake = Some(w);
            s.refresh_catalog();
            s.load();
        }),
        poll: Some(poll),
        ..AppSpec::new("Tot", (960., 680.), || unreachable!(), view)
    };
    App::new(spec).init(move || {
        let mut state = State::new(host, embedded, can_chat);
        state.can_operate = can_operate;
        state.desktop_navigation = desktop_navigation;
        state
    })
}
impl State {
    fn new(host: Host, embedded: bool, can_chat: bool) -> Self {
        let (width, height, rgba) =
            rune::image::png_rgba_bytes(include_bytes!("../../../public/assets/tot-marble.png"))
                .expect("bundled Tot artwork");
        let (mark_width, mark_height, mark_rgba) =
            rune::image::png_rgba_bytes(include_bytes!("provider-antigravity.png"))
                .expect("bundled Antigravity mark");
        Self {
            orb: rune::Pixels::from_rgba(width, height, rgba),
            antigravity: rune::Pixels::from_rgba(mark_width, mark_height, mark_rgba),
            marks: HashMap::new(),
            loading_marks: HashMap::new(),
            host,
            embedded,
            can_chat,
            can_operate: false,
            show_team: false,
            page: Page::Main,
            catalog: Catalog::default(),
            catalog_received: std::time::Instant::now(),
            next_timer_tick: 0.,
            messages: vec![],
            recent: VecDeque::new(),
            worker_title: String::new(),
            editor: TextEdit::new(""),
            drafts: HashMap::new(),
            receipts: HashMap::new(),
            sidebar: embedded,
            in_flight: false,
            desktop_navigation: false,
            project_filter: TextEdit::new(""),
            visits: HashMap::new(),
            visit_sender: None,
            expanded_messages: HashSet::new(),
            catalog_error: None,
            history_error: None,
            delivery_errors: HashMap::new(),
            refresh: Latest::default(),
            wake: None,
            history: Latest::default(),
            next_read: 5.,
            deliveries: HashMap::new(),
        }
    }
}
pub fn run(connection: Connection) -> Result<(), String> {
    workspace(Host::new(connection, None)?, false, true, true, false).run();
    Ok(())
}

#[derive(serde::Deserialize)]
struct PairedConnection {
    #[serde(flatten)]
    connection: Connection,
    origin: Option<String>,
    scopes: Option<Vec<String>>,
    #[serde(default, rename = "desktopNavigation")]
    desktop_navigation: bool,
}
impl PairedConnection {
    fn host(self) -> Result<(Host, bool, bool), String> {
        if self
            .scopes
            .as_ref()
            .is_some_and(|scopes| !scopes.iter().any(|s| s == "read"))
        {
            return Err("Read access is required.".into());
        }
        let can_chat = self
            .scopes
            .as_ref()
            .is_none_or(|scopes| scopes.iter().any(|s| s == "chat:write"));
        let can_operate = self
            .scopes
            .as_ref()
            .map_or(self.connection.access_token.is_empty(), |scopes| {
                scopes.iter().any(|s| s == "agents:operate")
            });
        Ok((
            Host::new(self.connection, self.origin.as_deref())?,
            can_chat,
            can_operate,
        ))
    }
}
/// Starts the desktop workspace using the connection supplied by its launcher.
pub fn run_from_reader(reader: impl std::io::Read) -> Result<(), String> {
    let record: PairedConnection =
        serde_json::from_reader(reader).map_err(|_| "Could not read the Tot host connection.")?;
    let navigation = record.desktop_navigation;
    let (host, can_chat, can_operate) = record.host()?;
    workspace(host, false, can_chat, can_operate, navigation).run();
    Ok(())
}

/// The UIKit host passes its paired connection over this in-process call on the main thread.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tot_rune_create(data: *const u8, len: usize) -> *mut std::ffi::c_void {
    if data.is_null() || len == 0 || len > 65536 {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    serde_json::from_slice::<PairedConnection>(bytes)
        .ok()
        .and_then(|record| record.host().ok())
        .map(|(host, can_chat, can_operate)| workspace(host, true, can_chat, can_operate, false))
        .map(rune::ios::view_app)
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests;
