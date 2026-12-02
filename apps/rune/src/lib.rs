mod activity;
mod appearance;
mod browser;
mod browser_engine;
mod decisions;
mod desktop_surfaces;
mod host;
mod icons;
mod orb;
mod outbox;
mod project_pin;
mod provider_icons;
mod transcript;
mod work_area;
mod work_area_client;
mod work_area_view;
pub use host::Connection;
/// Packaged Tot desktop version (from `TOT_APP_VERSION` or root `package.json`).
pub const APP_VERSION: &str = env!("TOT_APP_VERSION");
/// Linux: run first in `main`, before any thread, so the Work area browser can embed.
pub use browser::{Capability as BrowserCapability, prepare_process};
use host::{Catalog, HistoryCursor, HistoryPage, Host};
mod workspace_view;
use rune::{App, AppSpec, Key, KeyEvent, Latest, TextEdit, Tx};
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

struct State {
    host: Host,
    page: Page,
    catalog: Catalog,
    catalog_loaded: bool,
    catalog_received: std::time::Instant,
    next_timer_tick: f64,
    orb: orb::OrbController,
    activity: activity::ActivityState,
    last_system_dark: std::cell::Cell<bool>,
    antigravity: rune::Pixels,
    marks: HashMap<String, Option<rune::Image>>,
    loading_marks: HashMap<String, Latest<Option<rune::Image>>>,
    messages: Vec<Message>,
    /// Pages loaded with Load earlier, oldest first, shown before `messages`.
    older_messages: Vec<Message>,
    /// Where the next Load earlier starts; None at the start of the conversation.
    older: Option<HistoryCursor>,
    earlier: Latest<Result<HistoryPage, String>>,
    recent: VecDeque<(History, Vec<Message>)>,
    worker_title: String,
    editor: TextEdit,
    drafts: HashMap<Page, String>,
    outbox: outbox::Outbox<Page>,
    sidebar: bool,
    /// Desktop only: the user collapsed the navigation rail.
    rail_hidden: bool,
    /// Whether the last layout was the narrow (phone) one, for keyboard routing.
    narrow: std::cell::Cell<bool>,
    /// The transcript is scrolled away from its latest message.
    away_from_latest: bool,
    show_team: bool,
    can_operate: bool,
    in_flight: bool,
    desktop_navigation: bool,
    project_filter: TextEdit,
    visits: HashMap<String, u64>,
    visit_sender: Option<std::sync::mpsc::Sender<String>>,
    pins: project_pin::ProjectPinState,
    refresh_epoch: u64,
    expanded_messages: HashSet<String>,
    embedded: bool,
    can_chat: bool,
    catalog_error: Option<String>,
    history_error: Option<String>,
    refresh: Latest<Result<Catalog, String>>,
    history: Latest<Result<HistoryPage, String>>,
    wake: Option<rune::Waker>,
    next_read: f64,
    /// Native Settings and Usage, and the appearance the whole view draws with.
    surfaces: desktop_surfaces::DesktopSurfacesState,
    /// Live questions and approvals, shared by the response drawer and In flight.
    decisions: decisions::DecisionState,
    /// The native Work area (project tools, agent tabs, launcher, simulator & browser).
    work_area: bool,
    work_area_state: work_area::WorkAreaState,
    browser: browser::Browser,
}
impl State {
    fn target(&self) -> History {
        let project = |id: &str| self.catalog.project_bots.iter().find(|c| c.id == id);
        match &self.page {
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
                    History::Main => host.history_page(None, false, None),
                    History::Thread(thread, project) => {
                        host.history_page(Some(&thread), project, None)
                    }
                    _ => unreachable!(),
                })
            }
            target => {
                self.history.cancel();
                self.messages.clear();
                self.forget_earlier();
                self.history_error = (target == History::Unavailable)
                    .then(|| "This project channel is unavailable.".into());
            }
        }
    }
    fn forget_earlier(&mut self) {
        self.earlier.cancel();
        self.older_messages.clear();
        self.older = None;
    }
    /// Fetches the page before the oldest message shown.
    fn load_earlier(&mut self) {
        let Some(cursor) = self.older.clone() else {
            return;
        };
        let host = self.host.clone();
        let (thread, project) = match self.target() {
            History::Main => (None, false),
            History::Thread(thread, project) => (Some(thread), project),
            _ => return,
        };
        self.earlier.request(cursor, move |cursor| {
            host.history_page(thread.as_deref(), project, Some(&cursor))
        });
    }
    /// A refreshed recent window. Once earlier pages are shown, rows merge by id, so the
    /// conversation stays continuous while the recent window slides forward.
    fn recent_loaded(&mut self, page: HistoryPage) {
        if self.older_messages.is_empty() {
            self.messages = page.messages;
            self.older = page.older;
            return;
        }
        if page.messages.iter().any(|m| m.id.is_none()) {
            self.messages = page.messages;
            return;
        }
        for message in page.messages {
            match self.messages.iter_mut().find(|m| m.id == message.id) {
                Some(row) => *row = message,
                None => self.messages.push(message),
            }
        }
    }
    /// An earlier page goes above the shown history, keeping the first shown row in place.
    fn earlier_loaded(&mut self, page: HistoryPage, tx: &mut Tx) {
        if let Some(first) = self.older_messages.first().or(self.messages.first()) {
            tx.keep_on_screen(workspace_view::entry_key(first, 0));
        }
        let shown: HashSet<_> = self
            .older_messages
            .iter()
            .chain(&self.messages)
            .filter_map(|m| m.id.clone())
            .collect();
        let mut rows: Vec<_> = page
            .messages
            .into_iter()
            .filter(|m| m.id.as_ref().is_none_or(|id| !shown.contains(id)))
            .collect();
        rows.append(&mut self.older_messages);
        self.older_messages = rows;
        self.older = page.older;
    }
    fn refresh_catalog(&mut self) {
        self.refresh_epoch = self.pins.on_refresh_started();
        let host = self.host.clone();
        self.refresh.request((), move |_| host.catalog());
    }
    fn refreshed(&mut self, result: Result<Catalog, String>) {
        match result {
            Ok(catalog) => {
                let previous = self.target();
                self.catalog = catalog;
                self.catalog_loaded = true;
                self.catalog_received = std::time::Instant::now();
                self.order_visited_projects();
                for channel in &self.catalog.project_bots {
                    if let Some(id) = &channel.project_id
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
                    self.forget_earlier();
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
        self.pins.apply_catalog(
            self.refresh_epoch,
            &mut self.catalog.project_bots,
            &self.visits,
        );
    }
    fn set_project_pinned(&mut self, project_id: &str, pinned: bool) -> bool {
        self.pins.set_pin(
            &self.host,
            self.can_chat,
            &mut self.catalog.project_bots,
            &self.visits,
            project_id,
            pinned,
            self.wake.as_ref(),
        )
    }
    fn retry_project_pin(&mut self) -> bool {
        self.pins.retry(
            &self.host,
            self.can_chat,
            &mut self.catalog.project_bots,
            &self.visits,
            self.wake.as_ref(),
        )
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
        self.pins.close_menu();
        self.sidebar = false;
        self.show_team = false;
        self.in_flight = false;
        self.work_area = false;
        self.surfaces.close();
        if self.page == page {
            return;
        }
        self.away_from_latest = false;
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
        self.forget_earlier();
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
        self.reconcile();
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
    /// Sends the composer's text immediately: clears the draft, displays the bubble at once,
    /// and dispatches in FIFO order per thread. Returns whether a message was enqueued.
    fn send(&mut self) -> bool {
        let text = self.editor.text.trim().to_owned();
        if !self.deliver(text) {
            return false;
        }
        self.editor = TextEdit::new("");
        self.drafts.remove(&self.page);
        self.away_from_latest = false;
        true
    }
    /// Sends the failed message again under its original id.
    #[allow(dead_code)]
    fn retry(&mut self) -> bool {
        self.retry_entry(None)
    }
    fn retry_entry(&mut self, id: Option<&str>) -> bool {
        self.outbox
            .retry(&self.page, id, &self.host, self.wake.as_ref())
    }
    /// Drops a failed message and returns its text to an empty composer.
    #[allow(dead_code)]
    fn discard_failed(&mut self) {
        self.discard_failed_entry(None);
    }
    fn discard_failed_entry(&mut self, id: Option<&str>) {
        if let Some(draft) =
            self.outbox
                .discard_failed(&self.page, id, &self.host, self.wake.as_ref())
            && self.editor.text.trim().is_empty()
        {
            self.editor = TextEdit::new(&draft);
        }
    }
    fn deliver(&mut self, text: String) -> bool {
        let worker = self
            .steer_target()
            .map(|(t, r)| (t.to_owned(), r.to_owned()));
        if (!self.can_chat && worker.is_none()) || text.is_empty() || text.chars().count() > 20000 {
            return false;
        }
        let target = match &self.page {
            Page::Main => outbox::DeliveryTarget::Main,
            Page::Project(id) if self.catalog.project_bots.iter().any(|c| c.id == *id) => {
                outbox::DeliveryTarget::Project(id.clone())
            }
            Page::Worker { .. } => {
                let Some((thread, run)) = worker else {
                    return false;
                };
                outbox::DeliveryTarget::Worker { thread, run }
            }
            _ => return false,
        };
        let baseline = self.matching(&text);
        self.outbox.enqueue(
            self.page.clone(),
            target,
            text,
            baseline,
            &self.host,
            self.wake.as_ref(),
        );
        true
    }
    /// User messages in the loaded history with this text.
    fn matching(&self, text: &str) -> usize {
        self.older_messages
            .iter()
            .chain(&self.messages)
            .filter(|m| m.role == "user" && m.text.trim() == text)
            .count()
    }
    /// Replaces optimistic outbox entries only once the loaded history actually contains them.
    fn reconcile(&mut self) {
        self.outbox
            .reconcile(&self.page, self.older_messages.iter().chain(&self.messages));
    }
    fn has_visible_working_indicator(&self) -> bool {
        let rail_visible = if self.narrow.get() {
            self.sidebar
        } else {
            !self.rail_hidden
        };
        if rail_visible
            && self
                .catalog
                .project_bots
                .iter()
                .any(|c| activity::channel_sidebar_status(c, &self.decisions) == Some("Working"))
        {
            return true;
        }
        if self.work_area || self.surfaces.is_open() {
            return false;
        }
        if self.in_flight {
            return self.catalog.project_bots.iter().any(|c| {
                activity::channel_bot_is_working(c, &self.decisions)
                    || c.workers
                        .iter()
                        .any(|w| activity::run_is_working(&w.thread_id, &w.run, &self.decisions))
            });
        }
        if activity::active_thread_working(
            &self.page,
            &self.catalog,
            &self.decisions,
            self.activity.coordinator_session(),
        ) {
            return true;
        }
        if let Page::Project(id) | Page::Worker { project: id, .. } = &self.page
            && let Some(channel) = self.catalog.project_bots.iter().find(|c| c.id == *id)
        {
            return activity::channel_bot_is_working(channel, &self.decisions)
                || channel
                    .workers
                    .iter()
                    .any(|w| activity::run_is_working(&w.thread_id, &w.run, &self.decisions));
        }
        false
    }
    /// Shows or hides navigation: the rail on desktop, the channel list on a phone.
    fn toggle_sidebar(&mut self) {
        if self.narrow.get() {
            self.sidebar = !self.sidebar;
        } else {
            self.rail_hidden = !self.rail_hidden;
        }
    }
    /// Steps back one level: an open overlay, the filter, then from a worker to its project.
    /// Opens the conversation a decision belongs to: its project bot or worker thread.
    fn open_decision(&mut self, target: &decisions::DecisionTarget) {
        let Some(thread) = target.thread_id.as_deref() else {
            return;
        };
        let page = self.catalog.project_bots.iter().find_map(|c| {
            if c.thread_id.as_deref() == Some(thread) {
                Some(Page::Project(c.id.clone()))
            } else {
                c.workers.iter().any(|w| w.thread_id == thread).then(|| Page::Worker {
                    project: c.id.clone(),
                    thread: thread.to_owned(),
                })
            }
        });
        if let Some(page) = page {
            self.open(page);
        }
    }
    /// Shows Settings or Usage in place of the conversation.
    fn open_surface(&mut self, surface: desktop_surfaces::DesktopSurface) {
        self.work_area = false;
        self.in_flight = false;
        self.show_team = false;
        self.pins.close_menu();
        self.sidebar = false;
        self.surfaces.open(surface);
    }
    /// Shows the Work area in place of the conversation.
    fn open_work_area(&mut self) {
        self.surfaces.close();
        self.in_flight = false;
        self.show_team = false;
        self.pins.close_menu();
        self.sidebar = false;
        let current_project_id = match &self.page {
            Page::Project(id) | Page::Worker { project: id, .. } => self
                .catalog
                .project_bots
                .iter()
                .find(|c| &c.id == id)
                .and_then(|c| c.project_id.clone()),
            Page::Main => None,
        };
        self.work_area_state.on_open(current_project_id, &self.catalog);
        self.work_area = true;
    }
    fn back(&mut self) -> bool {
        if self.pins.close_menu() {
        } else if self.surfaces.close() {
        } else if self.work_area {
            if !self.work_area_state.on_escape() {
                self.work_area = false;
            }
        } else if self.in_flight {
            self.in_flight = false;
        } else if self.show_team {
            self.show_team = false;
        } else if self.narrow.get() && self.sidebar {
            self.pins.close_menu();
            self.sidebar = false;
        } else if !self.project_filter.text.is_empty() {
            self.project_filter = TextEdit::new("");
        } else if let Page::Worker { project, .. } = &self.page {
            let project = Page::Project(project.clone());
            self.open(project);
        } else {
            return false;
        }
        true
    }
}
/// Window shortcuts with the platform's primary modifier (⌘ on macOS, Ctrl elsewhere).
fn on_key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if s.work_area && s.work_area_state.is_browser_visible() && s.browser.on_key(ev, tx) {
        return true;
    }
    if ev.key == Key::Escape && !ev.mods.cmd && !ev.mods.shift {
        return s.back();
    }
    if s.work_area && !s.work_area_state.is_browser_visible() && s.work_area_state.on_key(ev, tx) {
        return true;
    }
    if ev.mods.shift || ev.mods.alt {
        return false;
    }
    if ev.is_command('b') {
        s.toggle_sidebar();
    } else if ev.is_command('k') {
        if s.narrow.get() {
            s.sidebar = true;
        } else {
            s.rail_hidden = false;
        }
        tx.focus_when_shown("project-search", true);
    } else if ev.is_command(',') && !s.embedded {
        s.open_surface(desktop_surfaces::DesktopSurface::Settings);
    } else if ev.is_command('e') && !s.embedded {
        if s.work_area {
            s.work_area = false;
        } else {
            s.open_work_area();
        }
    } else {
        return false;
    }
    true
}
fn poll(s: &mut State, now: f64, tx: &mut Tx) -> bool {
    let mut changed = false;
    if let Some(result) = s.refresh.take() {
        s.refreshed(result);
        changed = true;
    }
    let (pins_changed, pin_needs_refresh) =
        s.pins.poll(&mut s.catalog.project_bots, &s.visits);
    if pins_changed {
        changed = true;
    }
    if pin_needs_refresh {
        s.refresh_catalog();
    }
    if let Some(result) = s.history.take() {
        match result {
            Ok(page) => {
                s.recent_loaded(page);
                s.history_error = None;
                s.reconcile();
            }
            Err(error) => s.history_error = Some(error),
        }
        changed = true;
    }
    if let Some(result) = s.earlier.take() {
        match result {
            Ok(page) => s.earlier_loaded(page, tx),
            Err(error) => s.history_error = Some(format!("Couldn’t load earlier messages. {error}")),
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
    changed |= s.surfaces.poll(now);
    if s.surfaces.take_pending_quit() {
        tx.quit();
        return true;
    }
    changed |= s.decisions.poll(&s.catalog);
    changed |= s.work_area_state.poll(&s.catalog, s.work_area);
    if let Some(url) = s.work_area_state.take_open_url() {
        s.browser.new_tab(&url);
        changed = true;
    }
    if let Some(target) = s.work_area_state.take_open_page() {
        s.open(Page::Worker {
            project: target.project_id,
            thread: target.thread_id,
        });
        changed = true;
    }
    let browser_visible = s.work_area && s.work_area_state.is_browser_visible();
    changed |= s.browser.pump(browser_visible, s.wake.as_ref());
    if browser_visible {
        changed |= s.browser.take_shortcut(tx);
    }
    let outcomes = s.outbox.poll(&s.host, s.wake.as_ref());
    for outcome in outcomes {
        if outcome.ok && outcome.page == s.page {
            s.load();
        }
        changed = true;
    }
    if now >= s.next_read {
        if !s.refresh.is_pending() {
            s.refresh_catalog();
        }
        if !s.history.is_pending() {
            s.load();
        }
        s.decisions.refresh_if_idle();
        s.activity.refresh_coordinator_if_idle(&s.host);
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
    let colors = s.surfaces.colors(s.last_system_dark.get());
    let (activity_changed, activity_wake) = s.activity.poll(
        now,
        s.has_visible_working_indicator(),
        s.surfaces.motion_enabled(),
        &colors,
    );
    changed |= activity_changed;
    let evidence = orb::OrbEvidence::from_workspace(
        &s.catalog,
        &s.decisions,
        s.outbox.any_in_flight(),
        s.catalog_loaded,
    );
    let orb_wake = s
        .orb
        .poll(now, &evidence, s.surfaces.motion_enabled(), tx.scale());
    let mut next_wake = Duration::from_secs(if ticking { 1 } else { 5 });
    if s.surfaces.is_client_update_downloading() {
        next_wake = next_wake.min(Duration::from_millis(150));
    }
    if let Some(d) = orb_wake {
        next_wake = next_wake.min(d);
    }
    if let Some(d) = activity_wake {
        next_wake = next_wake.min(d);
    }
    tx.wake_after(next_wake);
    changed
}
fn workspace(
    host: Host,
    client: desktop_surfaces::DesktopClient,
    work_area_client: work_area_client::WorkAreaClient,
    can_answer: bool,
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
            s.earlier.set_waker(w.clone());
            s.surfaces.set_waker(w.clone());
            s.surfaces.startup_load();
            s.decisions.set_waker(w.clone());
            s.decisions.refresh();
            s.activity.set_waker(w.clone());
            s.activity.refresh_coordinator_if_idle(&s.host);
            s.work_area_state.set_waker(w.clone());
            s.wake = Some(w);
            s.refresh_catalog();
            s.load();
        }),
        poll: Some(poll),
        on_key: Some(on_key),
        ..AppSpec::new("Tot", (960., 680.), || unreachable!(), view)
    };
    App::new(spec).init(move || {
        let mut state = State::new(host, client, embedded, can_chat);
        state.work_area_state.set_client(work_area_client);
        state.decisions.can_answer = can_answer;
        state.can_operate = can_operate;
        state.desktop_navigation = desktop_navigation;
        state
    })
    // The Work area's web views attach to the native window and must leave before it does.
    .on_window(browser::attach_window)
    .on_window_released(browser::detach_window)
    .on_focus(|s, focused, tx| s.orb.set_focused(focused, tx))
    .on_visibility(|s, visible, tx| {
        s.orb.set_visible(visible, tx);
        s.activity.set_visible(visible, tx);
    })
}
impl State {
    fn new(host: Host, client: desktop_surfaces::DesktopClient, embedded: bool, can_chat: bool) -> Self {
        let (mark_width, mark_height, mark_rgba) =
            rune::image::png_rgba_bytes(include_bytes!("provider-antigravity.png"))
                .expect("bundled Antigravity mark");
        let decisions = decisions::DecisionState::new(host.clone(), false);
        let work_area_state =
            work_area::WorkAreaState::new(work_area_client::WorkAreaClient::unconfigured(), host.clone());
        Self {
            orb: orb::OrbController::new(),
            activity: activity::ActivityState::new(),
            last_system_dark: std::cell::Cell::new(true),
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
            catalog_loaded: false,
            catalog_received: std::time::Instant::now(),
            next_timer_tick: 0.,
            messages: vec![],
            older_messages: vec![],
            older: None,
            earlier: Latest::default(),
            recent: VecDeque::new(),
            worker_title: String::new(),
            editor: TextEdit::new(""),
            drafts: HashMap::new(),
            outbox: outbox::Outbox::default(),
            sidebar: false,
            rail_hidden: false,
            narrow: std::cell::Cell::new(embedded),
            away_from_latest: false,
            in_flight: false,
            desktop_navigation: false,
            project_filter: TextEdit::new(""),
            visits: HashMap::new(),
            visit_sender: None,
            pins: project_pin::ProjectPinState::default(),
            refresh_epoch: 0,
            expanded_messages: HashSet::new(),
            catalog_error: None,
            history_error: None,
            refresh: Latest::default(),
            wake: None,
            history: Latest::default(),
            next_read: 5.,
            surfaces: desktop_surfaces::DesktopSurfacesState::new(client),
            decisions,
            work_area: false,
            work_area_state,
            browser: browser::Browser::new(),
        }
    }
}
pub fn run(connection: Connection) -> Result<(), String> {
    let client = desktop_surfaces::DesktopClient::new(
        &connection.endpoint,
        &connection.instance_id,
        &connection.access_token,
        None,
        None,
    )?;
    let work_area_client = work_area_client::WorkAreaClient::new(
        &connection.endpoint,
        &connection.instance_id,
        &connection.access_token,
        None,
    )?;
    let can_answer = decisions::can_answer_from_scopes(None, !connection.access_token.is_empty());
    workspace(Host::new(connection, None)?, client, work_area_client, can_answer, false, true, true, false).run();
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
    fn host(self) -> Result<(Host, desktop_surfaces::DesktopClient, work_area_client::WorkAreaClient, bool, bool, bool), String> {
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
        let client = desktop_surfaces::DesktopClient::new(
            &self.connection.endpoint,
            &self.connection.instance_id,
            &self.connection.access_token,
            self.origin.as_deref(),
            self.scopes.as_deref(),
        )?;
        let work_area_client = work_area_client::WorkAreaClient::new(
            &self.connection.endpoint,
            &self.connection.instance_id,
            &self.connection.access_token,
            self.origin.as_deref(),
        )?;
        let can_answer = decisions::can_answer_from_scopes(
            self.scopes.as_deref(),
            !self.connection.access_token.is_empty(),
        );
        Ok((
            Host::new(self.connection, self.origin.as_deref())?,
            client,
            work_area_client,
            can_answer,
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
    let (host, client, work_area_client, can_answer, can_chat, can_operate) = record.host()?;
    workspace(host, client, work_area_client, can_answer, false, can_chat, can_operate, navigation).run();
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
        .map(|(host, client, work_area_client, can_answer, can_chat, can_operate)| {
            workspace(host, client, work_area_client, can_answer, true, can_chat, can_operate, false)
        })
        .map(rune::ios::view_app)
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod project_pin_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod work_area_tests;
