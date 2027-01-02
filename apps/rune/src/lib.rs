mod activity;
mod attachments;
mod appearance;
pub mod performance;
mod browser;
mod browser_engine;
#[cfg(feature = "chromium")]
pub(crate) mod browser_extensions;
mod decisions;
#[cfg(not(target_os = "ios"))]
mod dictation;
mod desktop_surfaces;
mod host;
mod in_flight;
mod host_quit;
mod hugeicons;
mod icons;
mod local_startup;
mod orb;
mod outbox;
mod project_pin;
mod project_visits;
mod startup_cache;
mod live_replies;
mod stream_reveal;
mod provider_icons;
mod transcript;
mod work_area;
mod work_area_client;
mod work_window;
mod work_area_project;
mod work_area_context;
mod work_area_record;
mod work_area_simulator;
mod work_area_view;
pub use host::Connection;
pub use desktop_surfaces::hosting::{start_host_update_controller, HostUpdateInstallError};
pub use desktop_surfaces::self_update::blood_host_release;
/// Packaged Tot desktop version (from `TOT_APP_VERSION` or root `package.json`).
pub const APP_VERSION: &str = env!("TOT_APP_VERSION");

/// A source-run window never shares the installed client's preferences or browser state.
pub fn development_directory() -> Option<std::path::PathBuf> {
    #[cfg(feature = "bundled-desktop")]
    return None;
    #[cfg(not(feature = "bundled-desktop"))]
    std::env::var_os("TOT_RUNE_DEV_DIR")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
}
pub(crate) fn main_chat_name() -> &'static str {
    if development_directory().is_some() { "Tot Dev" } else { "Tot" }
}

/// Linux: run first in `main`, before any thread, so the Work area browser can embed.
pub use browser::Capability as BrowserCapability;
use host::{Catalog, HistoryCursor, HistoryError, HistoryPage, Host};
use host::chat_updates::{ACTIVITY, MAIN, MAIN_STATUS, PROJECTS, THREADS};
mod worker_history;
mod search_text;
mod workspace_view;
use rune::{App, AppSpec, Key, KeyEvent, Latest, TextEdit, Tx};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use transcript::Message;
use host_quit::view;

const MAIN_CHAT_REFRESH_SECONDS: f64 = 0.10;
/// While live frames carry a streaming reply's text, history only needs reading this often.
const LIVE_MAIN_CHAT_REFRESH_SECONDS: f64 = 1.0;
/// With the host's update feed open and nothing working, changes arrive as push signals, so the
/// full catalog, history and decision reads only back that feed up (as T3 clients resync on
/// reconnect instead of polling). Active work keeps the 5s read for activity the feed omits.
const QUIET_FEED_READ_SECONDS: f64 = 30.;
/// How long Main keeps showing that Tot is on it while the host hasn't started the reply yet,
/// for example while it finishes starting up after an update.
const MAIN_REPLY_WAIT: Duration = Duration::from_secs(120);

fn quiet_with_live_feed(s: &State) -> bool {
    s.chat_updates.as_ref().is_some_and(|updates| updates.connected())
        && s.catalog_error.is_none()
        && s.catalog.activity_workers_current != Some(false)
        && !activity::main_bot_is_working(s)
        && s.send_started.is_empty()
        && !s.catalog.generating_image
        && s.catalog.activity_workers.as_ref().is_none_or(Vec::is_empty)
        && s.catalog.unfinished_work.as_ref().is_none_or(Vec::is_empty)
        && s.catalog.project_bots.iter().all(|channel| {
            !channel.working && !channel.starting && !channel.queued && channel.active_run_id.is_none()
                && channel.workers.is_empty() && channel.image_generations.is_empty()
        })
}
const MAX_INLINE_MESSAGE_UNITS: usize = 20_000;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Default)]
enum Page {
    #[default]
    Main,
    Project(String),
    ProjectThread { project: String, thread: String },
    Persona { id: String, thread: Option<String> },
    Worker {
        project: String,
        thread: String,
    },
    WorkerReference { thread: String, environment: Option<String> },
}

impl Page {
    fn is_worker(&self) -> bool {
        matches!(self, Self::Worker { .. } | Self::WorkerReference { .. })
    }
}

#[derive(Clone, PartialEq, Eq)]
enum History {
    Main,
    Thread(String),
    OwnedWorker { project: String, thread: String },
    WorkerReference(String, Option<String>),
    Empty,
    Unavailable,
}

#[derive(PartialEq, Eq)]
enum HistoryNotice {
    Retrying,
    Reconnecting,
    Failed(String),
    EarlierFailed(String),
}

struct HistoryRetry {
    at: f64,
    delay: f64,
}

impl HistoryRetry {
    fn after_failure(previous: Option<Self>, now: f64) -> Self {
        let delay = previous.map_or(0.5, |retry| (retry.delay * 2.).min(5.));
        Self { at: now + delay, delay }
    }
}

struct CachedHistory {
    target: History,
    messages: Vec<Message>,
    earlier: Vec<Message>,
    earlier_conversation: Option<Message>,
    worker_page_seams: HashSet<String>,
    worker_segments: Vec<worker_history::ActivitySegment>,
    cursor: Option<HistoryCursor>,
    job: Latest<Result<HistoryPage, HistoryError>>,
    foreground: Option<(Instant, worker_history::ForegroundRead<Result<HistoryPage, HistoryError>>)>,
    prefetch_started_at: Option<Arc<OnceLock<Instant>>>,
    loaded: bool,
    position: Option<TranscriptPosition>,
    expanded: HashSet<String>,
}

enum Artwork {
    Project(String),
    Persona(String, Option<String>),
}

struct RecentSend {
    id: String,
    at: std::time::Instant,
    run_seen: bool,
    /// The coordinator named this message as its current work at some point.
    work_seen: bool,
    last_receipt: Option<std::time::Instant>,
    receipt_phase: Option<host::SendPhase>,
    optimistic_until: Option<Instant>,
}

/// The read boundary when a conversation was opened, independent of subsequent read receipts.
enum UnreadVisit {
    Waiting { after: String, lookback: u8, live: bool },
    Placed { before: String, live: bool },
}

#[derive(Clone)]
struct TranscriptPosition {
    offset: f32,
    row: Option<(String, f32)>,
}

struct TranscriptOpening {
    loading_after: Option<std::time::Instant>,
    position: Option<TranscriptPosition>,
    expires: std::time::Instant,
    check_unread: bool,
    cached: bool,
    previewed: bool,
}

impl TranscriptOpening {
    fn new(position: Option<TranscriptPosition>, check_unread: bool) -> Self {
        Self {
            position, check_unread,
            loading_after: Some(std::time::Instant::now() + Duration::from_millis(180)),
            expires: std::time::Instant::now() + Duration::from_secs(8),
            cached: false, previewed: false,
        }
    }
}

#[derive(Clone, Copy)]
struct TranscriptScroll {
    offset: f32,
    end: f32,
    moved_by_hand: bool,
    reached_end_by_hand: bool,
    request_earlier: bool,
}

impl TranscriptScroll {
    fn at_end(self) -> bool { self.offset + 1. >= self.end }
}

fn reply_body_key(row: &str) -> String {
    format!("result/{row}/")
}

struct State {
    local_startup: Option<local_startup::Startup>,
    host_quit: Option<host_quit::HostQuit>,
    #[cfg(target_os = "linux")]
    host_tray: Option<rune::Tray>,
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
    persona_marks: HashMap<String, (Option<String>, Option<rune::Image>)>,
    loading_mark: Latest<(Artwork, Option<rune::Image>)>,
    read_receipts: HashMap<String, String>,
    read_receipt_store: Option<startup_cache::ReadReceiptStore>,
    read_receipts_initialized: bool,
    unread_visit: Option<UnreadVisit>,
    window_focused: bool,
    phone_host: Option<PhoneHost>,
    next_history_read: f64,
    chat_updates: Option<host::chat_updates::ChatUpdates>,
    thread_updates: Option<(History, host::chat_updates::ChatUpdates)>,
    dismissed_suggestions: std::collections::VecDeque<(String, String)>,
    next_chat_update: f64,
    next_main_chat_update: f64,
    reply_changed: bool,
    startup_cache: Option<startup_cache::StartupCache>,
    /// Project icons fetched from the host this session; cached ones still refresh once.
    fresh_marks: HashSet<String>,
    messages: Vec<Message>,
    /// Pages loaded with Load earlier, oldest first, shown before `messages`.
    older_messages: Vec<Message>,
    worker_earlier_conversation: Option<Message>,
    worker_page_seams: HashSet<String>,
    /// Where the next Load earlier starts; None at the start of the conversation.
    older: Option<HistoryCursor>,
    earlier: Latest<Result<HistoryPage, HistoryError>>,
    recent: VecDeque<CachedHistory>,
    history_prefetch_remaining: usize,
    history_loaded: bool,
    transcript_scroll: std::rc::Rc<std::cell::Cell<Option<TranscriptScroll>>>,
    transcript_row: std::rc::Rc<std::cell::RefCell<Option<(String, f32)>>>,
    transcript_opening: Option<TranscriptOpening>,
    transcript_windowed: Option<bool>,
    send_started: HashMap<Page, RecentSend>,
    chat_timing: Option<performance::ChatTiming>,
    worker_title: String,
    editor: TextEdit,
    previous_space: Option<(std::time::Instant, usize)>,
    composer_commands: workspace_view::composer_commands::Commands,
    drafts: HashMap<Page, TextEdit>,
    references: HashMap<Page, Vec<String>>,
    outbox: outbox::Outbox<Page>,
    /// Files attached to each conversation's unsent draft.
    attachments: attachments::Drafts<Page>,
    /// Why some picked or dropped files were left out, shown above the composer.
    attachment_note: Option<(Page, String)>,
    file_hover: Option<(Page, usize)>,
    sidebar: bool,
    /// Desktop only: the user collapsed the navigation rail.
    rail_hidden: bool,
    /// Whether the last layout was the narrow (phone) one, for keyboard routing.
    narrow: std::cell::Cell<bool>,
    /// The transcript is scrolled away from its latest message.
    away_from_latest: bool,
    show_team: bool,
    project_context: workspace_view::project_context::Panel,
    /// Paces streamed reply text on the conversation shown so it flows in steadily.
    stream_reveal: stream_reveal::StreamReveal,
    expanded_snoozed: HashSet<String>,
    expanded_settled: HashSet<String>,
    can_operate: bool,
    insights: workspace_view::insights::Sidebar,
    finished_open: bool,
    feed_update: FeedUpdate,
    feed_scroll: std::rc::Rc<std::cell::Cell<f32>>,
    feed_return: std::rc::Rc<std::cell::Cell<Option<f32>>>,
    activity_order: std::collections::HashMap<String, usize>,
    preview_event: Option<String>,
    feed_menu: Option<(String, rune::PointerPress)>,
    show_flight_inspector: bool,
    show_personas: bool,
    /// The review queue owns the main pane.
    show_review: bool,
    review: workspace_view::review::Panel,
    desktop_navigation: bool,
    palette: workspace_view::project_palette::Palette,
    chat_find: workspace_view::chat_find::Find,
    visits: HashMap<String, u64>,
    visit_storage: Option<project_visits::ProjectVisits>,
    pins: project_pin::ProjectPinState,
    changes_menu: workspace_view::changes_menu::ChangesMenu,
    add_project: workspace_view::add_project::AddProject,
    terminals_menu: workspace_view::terminals_menu::TerminalsMenu,
    stash: workspace_view::composer_stash::Stash,
    recovery: workspace_view::recovery::Recovery,
    turn_control: workspace_view::turn_control::Control,
    worker_action: Latest<Result<(Option<Page>, host::WorkerControl), String>>,
    worker_target: Option<(String, String, String)>,
    checkout_waits: std::collections::VecDeque<(String, String, String)>,
    next_checkout: f64,
    attention: in_flight::Attention,
    project_model_save: Latest<(String, Result<Option<host::ProjectModel>, String>)>,
    confirm_delete_worker: Option<String>,
    worker_notice: Option<WorkerNotice>,
    seen_requests: Vec<decisions::DecisionId>,
    media: workspace_view::chat_media::Media,
    reply_drafts: HashMap<Page, workspace_view::message_actions::Reply>,
    message_actions: Option<(Page,String)>,
    refresh_epoch: u64,
    expanded_messages: HashSet<String>,
    embedded: bool,
    can_chat: bool,
    catalog_error: Option<String>,
    history_error: Option<HistoryNotice>,
    history_retry: Option<HistoryRetry>,
    refresh: worker_history::ForegroundRead<Result<Catalog, String>>,
    history: Latest<Result<HistoryPage, HistoryError>>,
    worker_history: worker_history::ForegroundRead<Result<HistoryPage, HistoryError>>,
    worker_log: worker_history::WorkerLog,
    worker_history_cached: bool,
    wake: Option<rune::Waker>,
    next_read: f64,
    /// Native Settings and Usage, and the appearance the whole view draws with.
    surfaces: desktop_surfaces::DesktopSurfacesState,
    /// Live questions and approvals, shared by the response drawer and In flight.
    decisions: decisions::DecisionState,
    update_decision_focus: Option<desktop_surfaces::HostUpdateDecision>,
    /// The native Work area (project tools, launcher, simulator & browser).
    work_area: bool,
    work_area_state: work_area::WorkAreaState,
    rail_reveal: work_area::Reveal,
    context_meter: work_area_context::Meter,
    browser: browser::Browser,
    window_actions: work_window::WindowActions,
    #[cfg(not(target_os = "ios"))]
    dictation: dictation::Dictation,
}
impl State {
    fn persona(&self, id: &str) -> Option<&host::Persona> {
        self.catalog.personas.iter().find(|p| p.id == id)
    }
    fn project_thread(&self, project: &str, thread: &str) -> Option<&host::PersonaThread> {
        self.catalog.project_bots.iter().find(|p| p.id == project)?
            .threads.iter().find(|t| t.thread_id == thread)
    }
    fn target(&self) -> History {
        let project = |id: &str| self.catalog.project_bots.iter().find(|c| c.id == id);
        match &self.page {
            Page::Main => History::Main,
            Page::Project(id) => match project(id) {
                Some(c) => c
                    .thread_id
                    .as_ref()
                    .map_or(History::Empty, |t| History::Thread(t.clone())),
                None => History::Unavailable,
            },
            Page::ProjectThread { project, thread } => self.project_thread(project, thread)
                .map_or(History::Unavailable, |_| History::Thread(thread.clone())),
            Page::Persona { id, thread } => match self.persona(id) {
                Some(persona) => thread.as_ref().or(persona.thread_id.as_ref())
                    .map_or(History::Empty, |thread| History::Thread(thread.clone())),
                None => History::Unavailable,
            },
            Page::Worker {
                project: id,
                thread,
            } if project(id).is_some() => History::OwnedWorker { project: id.clone(), thread: thread.clone() },
            Page::Worker { .. } => History::Unavailable,
            Page::WorkerReference { thread, environment } => History::WorkerReference(thread.clone(), environment.clone()),
        }
    }
    fn generating_image(&self) -> bool {
        if self.catalog_error.is_some() { return false; }
        let thread_id = match self.target() {
            History::Thread(thread) | History::OwnedWorker { thread, .. } => thread,
            History::Main => return self.catalog.generating_image,
            _ => return false,
        };
        let generations = match &self.page {
            Page::Main => None,
            Page::Project(id) | Page::ProjectThread { project: id, .. } | Page::Worker { project: id, .. } => self.catalog.project_bots.iter()
                .find(|channel| &channel.id == id).map(|channel| &channel.image_generations),
            Page::Persona { id, .. } => self.persona(id).map(|persona| &persona.image_generations),
            Page::WorkerReference { .. } => None,
        };
        generations.is_some_and(|items| items.iter().any(|item| item.thread_id == thread_id && item.status == "running"))
    }
    fn history_pending(&self) -> bool {
        self.history.is_pending() || self.worker_history.is_pending()
    }
    fn scoped_history_live(&self) -> bool {
        self.thread_updates.as_ref().is_some_and(|(scope, feed)| {
            *scope == self.target() && feed.content_live()
        })
    }
    fn project_history_live(&self) -> bool {
        matches!(self.page, Page::Project(_) | Page::ProjectThread { .. }) && self.scoped_history_live()
    }

    fn history_tracking(&self) -> Option<&str> {
        self.send_started.get(&self.page).map(|send| send.id.as_str())
            .or_else(|| {
                if !matches!(self.page, Page::Main | Page::Project(_) | Page::ProjectThread { .. }) { return None; }
                self.outbox.entries(&self.page).iter().find(|entry| entry.is_failed())
                    .map(|entry| entry.id.as_str())
            })
    }

    fn load(&mut self) {
        let tracking = self.history_tracking().map(str::to_owned);
        let host = self.host.clone();
        match self.target() {
            History::Main if self.embedded || self.history_loaded => {
                self.history.request((), move |_| host.history_with_receipt(None, false, None, None, tracking.as_deref()));
            }
            target @ (History::Main | History::Thread(_) | History::OwnedWorker { .. } | History::WorkerReference(..)) => {
                if !self.worker_history.is_pending() {
                    if matches!(target, History::Thread(_)) { self.history.cancel(); }
                    let (thread, project, environment, messages_first) = match target {
                        History::Main => (None, false, None, false),
                        History::Thread(thread) => (Some(thread), true, None, false),
                        History::OwnedWorker { thread, .. } => (Some(thread), false, None, true),
                        History::WorkerReference(thread, environment) => (Some(thread), false, environment, false),
                        _ => unreachable!(),
                    };
                    if let Some(thread) = thread {
                        self.worker_history.request_async(async move {
                            host.read_thread(&thread, project, None, environment.as_deref(), tracking.as_deref(), messages_first).await
                        }, self.wake.clone());
                    } else {
                        self.worker_history.request(move || {
                            host.history_with_receipt(None, false, None, None, tracking.as_deref())
                        }, self.wake.clone());
                    }
                }
            }
            target => {
                self.history.cancel();
                self.worker_history.cancel();
                self.worker_log.close();
                self.messages.clear();
                self.forget_earlier();
                self.history_error = (target == History::Unavailable)
                    .then(|| HistoryNotice::Failed("This project channel is unavailable.".into()));
            }
        }
    }
    fn forget_earlier(&mut self) {
        self.chat_find.stop_search();
        self.earlier.cancel();
        self.older_messages.clear();
        self.worker_earlier_conversation = None;
        self.worker_page_seams.clear();
        self.older = None;
    }
    fn clear_thread_history(&mut self) {
        self.history.cancel();
        self.worker_history.cancel();
        self.worker_log.close();
        self.thread_updates = None;
        self.messages.clear();
        self.recent.clear();
        self.forget_earlier();
        self.history_loaded = false;
        self.worker_history_cached = false;
        self.unread_visit = None;
        self.media = Default::default();
    }
    /// Fetches the page before the oldest message shown.
    fn load_earlier(&mut self) {
        if self.earlier.is_pending() { return; }
        let Some(cursor) = self.older.clone() else {
            return;
        };
        let host = self.host.clone();
        let (thread, project, environment, messages_first) = match self.target() {
            History::Main => (None, false, None, false),
            History::Thread(thread) => (Some(thread), true, None, false),
            History::OwnedWorker { thread, .. } => (Some(thread), false, None, true),
            History::WorkerReference(thread, environment) => (Some(thread), false, environment, false),
            _ => return,
        };
        self.earlier.request_if_changed(&cursor, move |cursor| {
            if messages_first && let Some(thread) = thread.as_deref() {
                return worker_history::history_runtime().ok_or_else(|| "Could not start the history reader.".to_owned())?
                    .block_on(host.read_thread(thread, false, Some(&cursor), None, None, true));
            }
            host.history_with_receipt(thread.as_deref(), project, Some(&cursor), environment.as_deref(), None)
        });
    }
    /// A refreshed recent window. Once earlier pages are shown, rows merge by id, so the
    /// conversation stays continuous while the recent window slides forward.
    fn recent_loaded(&mut self, mut page: HistoryPage) -> bool {
        let mut changed = !self.history_loaded;
        self.history_loaded = true;
        changed |= std::mem::take(&mut self.worker_history_cached);
        if let Some(receipt) = page.tracked_send.as_ref()
            && matches!(self.page, Page::Main | Page::Project(_) | Page::ProjectThread { .. }) {
            if let Some(timer) = &self.chat_timing { timer.acknowledged(&receipt.id); }
            changed |= self.outbox.confirm_receipt(&self.page, &receipt.id);
        }
        if let Some(receipt) = page.tracked_send
            && let Some(send) = self.send_started.get_mut(&self.page)
            && receipt.id == send.id {
            if receipt.working || receipt.phase == Some(host::SendPhase::Unconfirmed) {
                changed |= send.last_receipt.is_none() || send.receipt_phase != receipt.phase;
                send.last_receipt = Some(std::time::Instant::now());
                send.receipt_phase = receipt.phase;
            } else {
                self.send_started.remove(&self.page);
                changed = true;
            }
        }
        if self.page == Page::Main && let Some(updates) = &self.chat_updates {
            updates.overlay(&mut page.messages, true);
        }
        let mut ids = HashSet::with_capacity(page.messages.len());
        page.messages.retain(|message| message.id.as_ref().is_none_or(|id| ids.insert(id.clone())));
        // Keep the top row and the cursor that precedes it while reading or
        // fetching a page. A sliding recent window can otherwise strand a gap.
        let retain = !self.older_messages.is_empty()
            || (!self.messages.is_empty() && (self.away_from_latest || self.earlier.is_pending()));
        if !retain {
            changed |= self.older != page.older || self.messages != page.messages;
            changed |= self.worker_earlier_conversation != page.earlier_conversation;
            self.worker_earlier_conversation = page.earlier_conversation;
            self.messages = page.messages;
            self.older = page.older;
            return changed;
        }
        if self.page.is_worker() {
            // Keep an already-paged prefix only while it joins the fresh window.
            // A rollback/deletion or a burst past the whole window requires a new cursor.
            let first = page.messages.first().and_then(|m| m.id.as_deref());
            if let Some(start) = first.and_then(|id| self.messages.iter()
                .position(|message| message.id.as_deref() == Some(id))) {
                if self.messages[start..] != page.messages {
                    self.messages.splice(start.., page.messages);
                    changed = true;
                }
            } else {
                self.forget_earlier();
                self.worker_earlier_conversation = page.earlier_conversation;
                self.messages = page.messages;
                self.older = page.older;
                changed = true;
            }
            return changed;
        }
        if page.messages.iter().any(|m| m.id.is_none()) {
            changed |= self.messages != page.messages;
            self.messages = page.messages;
            return changed;
        }
        // Streaming updates usually replace exactly the same bounded suffix.
        // Comparing it directly avoids indexing every previously loaded page.
        if !page.messages.is_empty() && self.messages.len() >= page.messages.len() {
            let start = self.messages.len() - page.messages.len();
            let suffix = &mut self.messages[start..];
            if suffix.iter().zip(&page.messages).all(|(a, b)| a.id == b.id) {
                for (old, new) in suffix.iter_mut().zip(page.messages) {
                    if *old != new {
                        *old = new;
                        changed = true;
                    }
                }
                return changed;
            }
        }
        if matches!(self.page, Page::Project(_) | Page::ProjectThread { .. }) {
            let start = self.older_messages.iter().chain(&self.messages)
                .position(|row| row.id.as_ref().is_some_and(|id| ids.contains(id)));
            let Some(start) = start else {
                self.forget_earlier();
                self.messages = page.messages;
                self.older = page.older;
                return true;
            };
            let older_count = self.older_messages.len();
            if start < older_count {
                self.older_messages.truncate(start);
                self.messages = page.messages;
                return true;
            }
            let start = start - older_count;
            if self.messages[start..] != page.messages {
                self.messages.splice(start.., page.messages);
                changed = true;
            }
            return changed;
        }
        // After a burst longer than a window, page back from the fresh edge
        // until the windows join. Retain what the reader already has on screen.
        if self.page == Page::Main && page.older.is_some()
            && let Some(first) = page.messages.first().and_then(Message::chronology)
            && self.messages.last().and_then(Message::chronology).is_some_and(|last| last < first)
            && !self.messages.iter().any(|m| m.id.as_ref().is_some_and(|id| ids.contains(id)))
        {
            self.earlier.cancel();
            self.older_messages.append(&mut self.messages);
            self.messages = page.messages;
            self.older = page.older;
            // Repair up to one page immediately. Long outages must not
            // trigger an unbounded sequence of background reads.
            self.load_earlier();
            return true;
        }
        let mut incoming: std::collections::HashMap<&str, usize> = page.messages.iter().enumerate()
            .filter_map(|(i, m)| Some((m.id.as_deref()?, i))).collect();
        let older_count = if self.page == Page::Main {
            self.older_messages.len()
        } else {
            0
        };
        let mut replacements = Vec::new();
        let mut positions = vec![None; page.messages.len()];
        for (i, message) in self.older_messages.iter().take(older_count)
            .chain(&self.messages).enumerate()
        {
            if let Some(index) = message.id.as_deref().and_then(|id| incoming.remove(id)) {
                positions[index] = Some(i);
                if message != &page.messages[index] {
                    replacements.push((index, i));
                }
            }
        }
        drop(incoming);
        let mut messages: Vec<_> = page.messages.into_iter().map(Some).collect();
        let added = positions.contains(&None);
        changed |= !replacements.is_empty() || added;
        for (from, to) in replacements {
            let message = messages[from].take().expect("replacement is unique");
            if to < older_count {
                self.older_messages[to] = message;
            } else {
                self.messages[to - older_count] = message;
            }
        }
        self.messages.extend(messages.into_iter().zip(positions).filter_map(|(message, retained)|
            if retained.is_some() { None } else { message }));
        if added && self.page == Page::Main && self.older_messages.iter().chain(&self.messages)
            .all(|message| message.chronology().is_some())
        {
            // A reply recovered after a reconnect can belong inside an already visible page.
            self.older_messages.append(&mut self.messages);
            self.older_messages.sort_by(|a, b| a.chronology().cmp(&b.chronology()));
            self.messages = self.older_messages.split_off(older_count);
        }
        changed
    }
    /// An earlier page goes above the shown history without moving the reader's reply.
    fn earlier_loaded(&mut self, page: HistoryPage, tx: &mut Tx) {
        if self.transcript_opening.is_none()
            && self.transcript_scroll.get().is_some_and(|scroll| !scroll.at_end())
            && let Some((row, _)) = self.transcript_row.borrow().as_ref()
        {
            tx.keep_on_screen(row.as_str());
            // Hold the body itself so a regrouped sender heading cannot move the text.
            tx.keep_on_screen(reply_body_key(row));
        }
        if let Some(first) = self.older_messages.first().or(self.messages.first())
            && first.worker_activity.is_some() && let Some(id) = &first.id
        {
            // An earlier group from the same run must not steal the mounted group's key.
            self.worker_page_seams.insert(id.clone());
        }
        let mut shown: HashSet<_> = self
            .older_messages
            .iter()
            .chain(&self.messages)
            .filter_map(|m| m.id.clone())
            .collect();
        let mut rows: Vec<_> = page
            .messages
            .into_iter()
            .filter(|m| m.id.as_ref().is_none_or(|id| shown.insert(id.clone())))
            .collect();
        let bridging = self.page == Page::Main && rows.last().and_then(Message::chronology)
            .zip(self.older_messages.first().and_then(Message::chronology))
            .is_some_and(|(last, first)| first < last);
        rows.append(&mut self.older_messages);
        if bridging {
            rows.sort_by(|a, b| a.chronology().cmp(&b.chronology()));
        }
        self.older_messages = rows;
        self.older = page.older;
        if self.older.is_none() || self.worker_earlier_conversation.as_ref()
            .and_then(|item| item.id.as_ref()).is_some_and(|id| shown.contains(id)) {
            self.worker_earlier_conversation = None;
        }
    }
    // Project timelines contain tool events as well as chat. Fill the first screenful of
    // conversation in the background, without delaying the first response from the host.
    fn prefetch_history(&mut self) {
        if !matches!(self.page, Page::Main | Page::Worker { .. })
            && self.transcript_opening.is_none()
            && !self.chat_find.open
            && self.history_prefetch_remaining > 0
            && self.older.is_some()
            && self.messages.len() + self.older_messages.len() < 14
            && !self.earlier.is_pending()
        {
            self.history_prefetch_remaining -= 1;
            self.load_earlier();
        }
    }
    // Warm only the first few sidebar threads, one request at a time.
    fn warm_recent_project(&mut self) {
        if !self.catalog_loaded || !self.history_loaded || self.history_error.is_some()
            || self.history_pending() || self.earlier.is_pending()
            || self.outbox.any_in_flight() || self.recent.iter().any(|slot| slot.job.is_pending()) || self.recent.len() >= 48 {
            return;
        }
        let current = self.target();
        let next = self.catalog.project_bots.iter().filter_map(|p| p.thread_id.as_ref())
            .take(4).map(|id| History::Thread(id.clone()))
            .find(|target| target != &current && !self.recent.iter().any(|slot| &slot.target == target));
        let Some(History::Thread(thread)) = next else { return };
        let target = History::Thread(thread.clone());
        let job = Latest::default();
        if let Some(wake) = &self.wake { job.set_waker(wake.clone()); }
        let host = self.host.clone();
        let started_at = Arc::new(OnceLock::new());
        let prefetch_started_at = started_at.clone();
        job.request(thread, move |id| {
            let _ = started_at.set(Instant::now());
            host.history_with_receipt(Some(&id), true, None, None, None)
        });
        // Keep prefetched pages behind conversations the reader actually visited.
        self.recent.push_front(CachedHistory {
            target, messages: Vec::new(), earlier: Vec::new(), cursor: None, loaded: false,
            earlier_conversation: None,
            worker_page_seams: HashSet::new(),
            worker_segments: Vec::new(),
            position: None, expanded: HashSet::new(), job, foreground: None,
            prefetch_started_at: Some(prefetch_started_at),
        });
    }

    fn refresh_catalog(&mut self) {
        self.refresh_epoch = self.pins.on_refresh_started();
        let host = self.host.clone();
        let cache = self.startup_cache.clone();
        let settled_project = match &self.page {
            Page::Project(id) | Page::ProjectThread { project: id, .. } | Page::Worker { project: id, .. } => Some(id.clone()),
            _ => None,
        };
        // Ask for one desktop snapshot. Older hosts ignore the header and catch up
        // on the next refresh without delaying the first live catalog.
        let startup = !self.embedded && (!self.catalog_loaded || self.catalog.waiting_for_workers || self.catalog_error.is_some());
        // Older hosts may return just the requested project's finished workers.
        // Only resume a revision if its entire history is still in memory.
        let revision = if self.embedded || startup { None } else {
            self.catalog.resumable_worker_revision().map(str::to_owned)
        };
        let environment = self.catalog.environment_id.clone();
        let history = (!self.embedded && !startup).then(|| {
            self.catalog.project_bots.iter().map(|p| {
                (p.id.clone(), (p.project_id.clone(), p.thread_id.clone(), p.last_activity_at_ms, p.settled_workers.is_some(),
                    p.workers.iter().map(|w| w.thread_id.clone()).collect::<Vec<_>>()))
            }).collect::<std::collections::HashMap<_, _>>()
        });
        self.refresh.request(move || {
            let mut catalog = host.read_catalog(false, settled_project.as_deref(), startup, revision.as_deref())?;
            // The host confirmed that the finished workers in memory are exact, even
            // when a project's activity or current workers changed.
            let exact = revision.is_some() && revision == catalog.worker_history_revision
                && environment == catalog.environment_id;
            if let Some(history) = history && catalog.activity_workers_current == Some(true) {
                for project in &mut catalog.project_bots {
                    if project.settled_workers.is_some() || project.thread_id.is_none() { continue; }
                    if history.get(&project.id).is_some_and(|(repo, root, activity, loaded, ids)| {
                        *loaded && root == &project.thread_id && (exact && repo == &project.project_id
                            || *activity == project.last_activity_at_ms &&
                                ids.iter().all(|id| project.workers.iter().any(|w| &w.thread_id == id)))
                    }) { continue; }
                    if let Ok(snapshot) = host.catalog(false, Some(&project.id))
                        && snapshot.environment_id == catalog.environment_id
                        && let Some(found) = snapshot.project_bots.into_iter().find(|p|
                            p.id == project.id && p.thread_id == project.thread_id && p.project_id == project.project_id)
                    {
                        // A later read may not match the revision this catalog came with.
                        catalog.worker_history_revision = None;
                        project.settled_workers = found.settled_workers;
                    }
                }
            }
            if let Some(cache) = cache
                && let Ok(text) = serde_json::to_string(&catalog)
            {
                cache.write_catalog(&text);
            }
            Ok(catalog)
        }, self.wake.clone());
    }

    /// Paints the last sidebar this host served before it answers again, so a cold
    /// start shows the whole sidebar at once. `catalog_loaded` stays false until the live one.
    fn restore_startup_cache(&mut self, cache: startup_cache::StartupCache) {
        let catalog = cache.read_catalog().and_then(|text| serde_json::from_str::<Catalog>(&text).ok());
        let has_cached_catalog = catalog.is_some();
        if let Some(mut catalog) = catalog {
            catalog.activity_workers_current = Some(false);
            if !self.embedded && let Some(env) = catalog.environment_id.as_deref() {
                self.insights.restore_usage(&cache, env);
            }
            self.catalog = catalog;
            self.order_projects_by_activity();
        }
        let projects: Vec<String> = self.catalog.project_bots.iter()
            .filter_map(|channel| channel.project_id.clone()).collect();
        for id in projects {
            if let Some((data, mime)) = cache.read_icon("project", &id, "") {
                self.marks.insert(id, host::decode_mark(data, &mime));
            }
        }
        let personas: Vec<(String, Option<String>)> = self.catalog.personas.iter()
            .map(|p| (p.id.clone(), p.updated_at.clone())).collect();
        for (id, version) in personas {
            if let Some((data, mime)) = cache.read_icon("persona", &id, version.as_deref().unwrap_or_default()) {
                self.persona_marks.insert(id, (version, host::decode_mark(data, &mime)));
            }
        }
        self.read_receipts = cache.read_receipts();
        self.startup_cache = Some(cache);
        self.restore_read_receipts(has_cached_catalog);
    }

    fn restore_read_receipts(&mut self, has_cached_catalog: bool) {
        if let Some(saved) = self.read_receipt_store.as_ref().and_then(|store| store.load()) {
            self.read_receipts = saved;
            self.read_receipts_initialized = true;
        } else if has_cached_catalog {
            self.initialize_read_receipts();
        }
    }

    fn initialize_read_receipts(&mut self) {
        let Some(store) = &self.read_receipt_store else { return; };
        if self.read_receipts_initialized { return; }
        // Existing receipts still identify genuinely unread replies. For an untracked
        // chat, start at the known catalog head rather than calling its whole past new.
        let mut baseline = self.read_receipts.clone();
        if let Some(reply) = &self.catalog.latest_reply_id {
            baseline.entry("main".into()).or_insert_with(|| reply.clone());
        }
        for (id, reply) in self.catalog.project_bots.iter().map(|p| (&p.id, &p.latest_reply_id))
            .chain(self.catalog.personas.iter().map(|p| (&p.id, &p.latest_reply_id)))
        {
            if let Some(reply) = reply {
                baseline.entry(id.clone()).or_insert_with(|| reply.clone());
            }
        }
        if let Ok(receipts) = store.initialize(&baseline) {
            self.read_receipts = receipts;
            self.read_receipts_initialized = true;
        }
    }

    fn reply_is_unread(&self, key: &str, reply: &str) -> bool {
        // A stale startup snapshot can describe a reply older than a saved receipt.
        // Treat only a live desktop catalog as evidence of new activity.
        (self.read_receipt_store.is_none() || self.catalog_loaded)
            && self.read_receipts.get(key).map(String::as_str) != Some(reply)
    }
    fn sidebar_reply(&self) -> Option<(&str, &str)> {
        match &self.page {
            Page::Main => Some(("main", self.catalog.latest_reply_id.as_deref()?)),
            Page::Project(id) => {
                let channel = self.catalog.project_bots.iter().find(|p| p.id == *id)?;
                Some((id, channel.latest_reply_id.as_deref()?))
            }
            Page::Persona { id, thread: None } => Some((id, self.persona(id)?.latest_reply_id.as_deref()?)),
            Page::ProjectThread { project, thread } => Some((thread, self.project_thread(project, thread)?.latest_reply_id.as_deref()?)),
            Page::Persona { id, thread: Some(thread) } => {
                let state = self.persona(id)?.threads.iter().find(|item| &item.thread_id == thread)?;
                Some((thread, state.latest_reply_id.as_deref()?))
            }
            Page::Worker { .. } | Page::WorkerReference { .. } => None,
        }
    }

    fn worker_receipt_key(&self) -> Option<String> {
        match self.target() {
            History::OwnedWorker { thread, .. } | History::WorkerReference(thread, None) => {
                Some(format!("worker:{thread}"))
            }
            History::WorkerReference(thread, Some(environment)) => {
                Some(format!("external-worker:{}:{environment}:{thread}", environment.len()))
            }
            _ => None,
        }
    }

    fn newest_worker_reply(&self) -> Option<&str> {
        self.messages.iter().rev().find_map(Message::completed_reply_id)
    }

    fn worker_history_boundary(&self) -> Option<&str> {
        self.newest_worker_reply()
            .or_else(|| self.messages.iter().rev().find_map(Message::worker_seed_id))
    }

    fn matches_read_boundary(&self, message: &Message, id: &str) -> bool {
        message.matches_reply(id) || (self.page.is_worker() && message.worker_seed_id() == Some(id))
    }

    fn transcript_reply(&self) -> Option<(std::borrow::Cow<'_, str>, &str)> {
        if let Some(key) = self.worker_receipt_key() {
            if !self.history_loaded || self.worker_history_cached || self.history_error.is_some() { return None; }
            let latest = self.worker_history_boundary()?;
            Some((key.into(), latest))
        } else {
            let (key, reply) = self.sidebar_reply()?;
            Some((key.into(), reply))
        }
    }

    fn cold_channel_receipt_key(&self) -> Option<&str> {
        if self.catalog_loaded || self.read_receipt_store.is_none() || !self.read_receipts_initialized {
            return None;
        }
        match &self.page {
            Page::Main => Some("main"),
            Page::Project(id) | Page::Persona { id, thread: None } => Some(id),
            _ => None,
        }
    }

    fn history_reply_after_receipt(&self, key: &str) -> Option<&str> {
        if !self.history_loaded { return None; }
        let after = self.read_receipts.get(key)?;
        let mut rows = self.older_messages.iter().chain(&self.messages);
        // A live history window can prove order only if it contains the saved boundary.
        rows.find(|message| message.matches_reply(after))?;
        Some(rows.rev().find_map(Message::completed_reply_id).unwrap_or(after))
    }

    fn opening_reply(&self) -> Option<(std::borrow::Cow<'_, str>, &str)> {
        if let Some(key) = self.cold_channel_receipt_key() {
            return Some((key.into(), self.history_reply_after_receipt(key)?));
        }
        let (key, latest) = self.transcript_reply()?;
        if !self.page.is_worker() && self.history_loaded && self.history_error.is_none()
            && self.read_receipts.get(key.as_ref()).is_some_and(|after| after == latest) {
            // History can beat the catalog. Only use it to look ahead of a known receipt.
            let mut rows = self.older_messages.iter().chain(&self.messages);
            if rows.any(|message| message.matches_reply(latest))
                && let Some(newer) = rows.rev().find_map(Message::completed_reply_id) {
                return Some((key, newer));
            }
        }
        Some((key, latest))
    }

    fn capture_unread_visit(&mut self) {
        if self.unread_visit.is_some() { return; }
        let Some((key, latest)) = self.opening_reply() else { return; };
        let Some(after) = self.read_receipts.get(key.as_ref()).filter(|&after| after != latest) else { return; };
        if self.page.is_worker() || self.cold_channel_receipt_key().is_some() || self.reply_is_unread(&key, latest) {
            self.unread_visit = Some(UnreadVisit::Waiting { after: after.clone(), lookback: 2, live: false });
        }
    }

    fn capture_live_unread(&mut self, previous_reply: Option<String>) {
        if self.transcript_opening.is_some() || self.unread_visit.is_some()
            || (self.editor.focused && self.window_focused && !self.away_from_latest)
            || !self.history_loaded {
            return;
        }
        let Some((key, latest)) = self.transcript_reply() else { return; };
        let after = self.read_receipts.get(key.as_ref()).cloned().or(previous_reply);
        if let Some(after) = after.filter(|after| after != latest)
            && (self.page.is_worker() || self.reply_is_unread(&key, latest)) {
            self.unread_visit = Some(UnreadVisit::Waiting { after, lookback: 0, live: true });
        }
    }

    fn clear_live_unread_if_active(&mut self) -> bool {
        if !self.work_area_state.inset_pulls_open && self.editor.focused && self.window_focused
            && !self.away_from_latest
            && matches!(self.unread_visit, Some(UnreadVisit::Waiting { live: true, .. } | UnreadVisit::Placed { live: true, .. })) {
            self.unread_visit = None;
            return true;
        }
        false
    }

    fn place_unread_divider(&mut self) -> bool {
        let Some(UnreadVisit::Waiting { after, lookback, live }) = &self.unread_visit else { return false; };
        if !self.history_loaded { return false; }
        let latest = if *live { self.transcript_reply() } else { self.opening_reply() };
        let Some((_, latest)) = latest else { return false; };
        let rows = || self.older_messages.iter().chain(&self.messages);
        let Some(end) = rows().position(|message| self.matches_read_boundary(message, latest)) else { return false; };
        let start = rows().position(|message| self.matches_read_boundary(message, after)).map(|i| i + 1);
        if start.is_none() && (*lookback > 0 || self.earlier.is_pending()) && self.older.is_some()
            && self.history_error.is_none()
            && self.transcript_opening.as_ref().is_none_or(|opening| opening.expires > std::time::Instant::now()) {
            if self.earlier.is_pending() { return false; }
            if let Some(UnreadVisit::Waiting { lookback, .. }) = &mut self.unread_visit { *lookback -= 1; }
            self.load_earlier();
            return true;
        }
        // An opaque receipt that isn't in these pages could be ahead of this snapshot.
        let before = start.and_then(|start| rows().take(end + 1).skip(start)
            .find_map(Message::completed_reply_id)).map(str::to_owned);
        let live = *live;
        self.unread_visit = before.map(|before| UnreadVisit::Placed { before, live });
        true
    }

    // The update stream outlives many screens. Only its foreground transcript
    // contributes a viewer, including an expanded mini chat in the work area.
    fn viewed_provider_thread<'a>(&'a self, target: &'a History) -> Option<&'a str> {
        if !self.window_focused || !self.window_actions.visible
            || self.phone_host.as_ref().is_some_and(|host| !(host.visible)())
            || !workspace_view::worker_transcript_shown(self) || self.work_area_state.inset_pulls_open
            || (self.narrow.get() && (self.sidebar || self.show_team))
            || self.media.viewer.is_some() || self.show_flight_inspector {
            return None;
        }
        match target {
            History::Main => self.activity.coordinator_session()?.thread_id.as_deref(),
            History::Thread(id) | History::OwnedWorker { thread: id, .. } => Some(id),
            _ => None,
        }
    }

    fn transcript_shown(&self) -> bool {
        workspace_view::conversation_shown(self) && !self.work_area_state.inset_pulls_open
            && !(self.narrow.get() && (self.sidebar || self.show_team))
    }

    fn restore_transcript(&self, position: Option<&TranscriptPosition>, tx: &mut Tx) {
        let Some(position) = position else {
            tx.scroll_to_bottom_instant("transcript");
            return;
        };
        if let Some((key, y)) = &position.row
            && self.older_messages.iter().chain(&self.messages).enumerate()
                .any(|(index, message)| workspace_view::entry_key(message, index) == *key)
        {
            self.transcript_row.replace(Some((key.clone(), *y)));
            tx.scroll_key_to(key, *y);
        } else {
            tx.scroll_to_y("transcript", position.offset);
        }
    }

    fn land_transcript(&mut self, tx: &mut Tx) -> bool {
        let Some(opening) = &self.transcript_opening else { return false; };
        if !self.transcript_shown() { return false; }
        let cached_project = opening.cached && matches!(self.page, Page::Project(_) | Page::ProjectThread { .. });
        if !self.history_loaded && (matches!(self.history_error, Some(HistoryNotice::Reconnecting))
            || self.history_error.is_none() && !matches!(self.target(), History::Empty | History::Unavailable))
        {
            return false;
        }
        let expired = std::time::Instant::now() >= opening.expires;
        if opening.check_unread && !expired && self.history_error.is_none() {
            let needs_live_catalog = self.read_receipt_store.is_some()
                && !self.catalog_loaded && !self.page.is_worker()
                && self.cold_channel_receipt_key().is_none_or(|key| {
                    self.read_receipts.contains_key(key) && self.history_reply_after_receipt(key).is_none()
                });
            let needs_worker_history = self.worker_history_cached && self.worker_receipt_key()
                .and_then(|key| self.read_receipts.get(&key))
                .is_some_and(|after| {
                    !matches!(self.page, Page::Worker { .. }) || !self.catalog_loaded || self.catalog_error.is_some()
                        || self.worker_history_boundary() != Some(after)
                });
            if needs_live_catalog || needs_worker_history
                || matches!(self.unread_visit, Some(UnreadVisit::Waiting { live: false, .. })) {
                let fresh_worker = matches!(self.page, Page::Worker { .. })
                    && self.history_loaded && !self.worker_history_cached;
                if !opening.previewed
                    && let Some(UnreadVisit::Waiting { after, live: false, .. }) = &self.unread_visit
                    && (fresh_worker || cached_project
                        && self.older_messages.iter().chain(&self.messages).any(|m| m.matches_reply(after))) {
                    let opening = self.transcript_opening.as_mut().unwrap();
                    opening.previewed = true;
                    let position = opening.position.clone();
                    self.transcript_windowed.get_or_insert(false);
                    tx.instant();
                    self.restore_transcript(position.as_ref(), tx);
                    return true;
                }
                return false;
            }
        }
        let Some(opening) = self.transcript_opening.take() else { return false; };
        // Pick the layout before the first transcript frame. Changing it later
        // would discard measured row heights and move the reader's scroll anchor.
        self.transcript_windowed.get_or_insert(
            !self.embedded && self.history_loaded && self.history_error.is_none()
                && opening.position.is_none() && self.unread_visit.is_none()
                && (self.older.is_some() || self.older_messages.len() + self.messages.len() >= 32),
        );
        // An opened conversation lands at once, as switching threads in T3 Code does: no row
        // grows in and the view doesn't glide to its place.
        if !opening.previewed { tx.instant(); }
        let reader_moved = opening.previewed && self.away_from_latest
            && self.transcript_scroll.get().is_some_and(|scroll| {
                opening.position.as_ref().is_none_or(|saved| {
                    if saved.row.is_some() { scroll.moved_by_hand }
                    else { (scroll.offset - saved.offset).abs() > 1. }
                })
            });
        if !reader_moved {
            if opening.check_unread && let Some(UnreadVisit::Placed { live: false, .. }) = self.unread_visit {
                let mini = self.work_area && self.work_area_state.bench.overlay() && self.work_area_state.mini_chat.open;
                let inset = if self.page == Page::Main && !mini { workspace_view::MAIN_IDENTITY_HEIGHT } else { 0. };
                tx.scroll_key_to("unread-divider", inset + 16.);
            } else {
                if opening.cached && !opening.previewed && !self.embedded && self.page == Page::Main {
                    tx.instant();
                }
                self.restore_transcript(opening.position.as_ref(), tx);
            }
        }
        if matches!(self.unread_visit, Some(UnreadVisit::Waiting { live: false, .. })) {
            self.unread_visit = None;
        }
        true
    }

    fn post_persona_read(&self, reply: &str) {
        let threads = match &self.page {
            Page::Persona { id, .. } => self.persona(id).map(|p| p.threads.as_slice()),
            Page::Project(id) | Page::ProjectThread { project: id, .. } => self.catalog.project_bots.iter().find(|p| &p.id == id).map(|p| p.threads.as_slice()),
            _ => None,
        };
        let Some(threads) = threads else { return; };
        let Some(thread) = threads.iter().find(|t| t.unread == Some(true) && t.latest_reply_id.as_deref() == Some(reply)) else { return; };
        let Some(environment) = self.catalog.environment_id.clone() else { return; };
        let (host, thread, reply) = (self.host.clone(), thread.thread_id.clone(), reply.to_owned());
        let _ = std::thread::Builder::new().name("tot-reply-read".into()).spawn(move || {
            let _ = host.mark_persona_reply_read(&thread, &environment, &reply);
        });
    }

    /// This conversation is on screen at its newest message in the focused window, so a reply
    /// landing now is read as it arrives; the sidebar must not flash it as unread first.
    fn reading_latest(&self, key: &str) -> bool {
        self.sidebar_reply().is_some_and(|(current, _)| current == key)
            && self.window_focused && self.window_actions.visible
            && self.phone_host.as_ref().is_none_or(|host| (host.visible)())
            && !self.away_from_latest && self.transcript_shown() && self.history_loaded
            && self.transcript_opening.is_none() && self.history_error.is_none()
            && self.transcript_scroll.get().is_some_and(|scroll| scroll.at_end())
    }

    /// The live "New messages" divider sits below the row you're reading.
    fn unread_divider_below(&self) -> bool {
        let Some(UnreadVisit::Placed { before, live: true }) = &self.unread_visit else { return false };
        let rows: Vec<&Message> = self.older_messages.iter().chain(&self.messages).collect();
        let Some(divider) = rows.iter().position(|message| message.matches_reply(before)) else { return false };
        let anchor = self.transcript_row.borrow();
        let Some((key, _)) = anchor.as_ref() else { return true };
        rows.iter().enumerate().position(|(index, message)| workspace_view::entry_key(message, index) == *key)
            .is_none_or(|top| divider > top)
    }

    fn mark_visible_reply_read(&mut self) -> bool {
        if self.phone_host.as_ref().is_some_and(|host| !(host.visible)()) || !self.window_focused || !self.window_actions.visible
            || self.away_from_latest || !self.transcript_shown() || !self.history_loaded
            || self.transcript_opening.is_some() || self.media.viewer.is_some()
            || self.palette.open || self.add_project.open || self.show_flight_inspector
            || self.history_error.is_some() || self.catalog_error.is_some() { return false; }
        if matches!(self.unread_visit, Some(UnreadVisit::Waiting { .. })) { return false; }
        let Some(scroll) = self.transcript_scroll.get() else { return false; };
        if !scroll.at_end() { return false; }
        let Some((key, last)) = self.transcript_reply() else { return false; };
        if self.read_receipts.get(key.as_ref()).is_some_and(|id| id == last)
            || (!self.page.is_worker() && !self.reply_is_unread(&key, last)) { return false; }
        let rows = || self.older_messages.iter().chain(&self.messages);
        let Some(head) = rows().position(|m| self.matches_read_boundary(m, last)
            && (m.completed_reply_id().is_some() || self.page.is_worker() && m.worker_seed_id().is_some())) else { return false; };
        if let Some(previous) = self.read_receipts.get(key.as_ref()) {
            match rows().position(|m| self.matches_read_boundary(m, previous)) {
                Some(index) if index >= head => return false,
                None if !scroll.reached_end_by_hand => return false,
                _ => {}
            }
        }
        let (key, last) = (key.into_owned(), last.to_owned());
        self.post_persona_read(&last);
        self.record_reply_read(key, last)
    }

    fn record_reply_read(&mut self, key: String, last: String) -> bool {
        if let Some(store) = &self.read_receipt_store
            && let Ok(Some(receipts)) = store.record_if_current(&key, self.read_receipts.get(&key).map(String::as_str), &last)
        {
            self.read_receipts = receipts;
            return true;
        }
        self.read_receipts.insert(key, last);
        if let Some(cache) = &self.startup_cache { cache.write_receipts(&self.read_receipts); }
        true
    }

    fn refreshed(&mut self, result: Result<Catalog, String>) -> bool {
        match result {
            Ok(mut catalog) => {
                let same_environment = catalog.environment_id == self.catalog.environment_id;
                catalog.keep_settled_workers(&self.catalog);
                let changed_environment = !same_environment && self.catalog.environment_id.is_some();
                if changed_environment {
                    self.recent.clear();
                    self.changes_menu = Default::default();
                    self.media = Default::default();
                }
                let previous_target = self.target();
                let previous_reply = self.sidebar_reply().map(|(_, reply)| reply.to_owned());
                catalog.waiting_for_workers = !self.embedded && catalog.activity_workers_current == Some(false)
                    && (!self.catalog_loaded || self.catalog.waiting_for_workers);
                if !self.catalog_loaded && self.surfaces.scopes().can_read {
                    self.review.startup_events = std::mem::take(&mut catalog.pull_events);
                }
                if changed_environment && self.catalog_loaded { self.review.startup_events.clear(); }
                let previous = std::mem::replace(&mut self.catalog, catalog);
                let first_load = !std::mem::replace(&mut self.catalog_loaded, true);
                let cleared_error = self.catalog_error.take().is_some();
                self.catalog_received = std::time::Instant::now();
                self.order_projects_by_activity();
                if !self.embedded {
                    if changed_environment { self.insights = Default::default(); }
                    if !same_environment { self.checkout_waits.clear(); self.worker_notice = None; self.seen_requests.clear(); self.activity_order.clear(); self.feed_update = Default::default(); self.preview_event = None; }
                    workspace_view::update_activity_order(self);
                }
                self.initialize_read_receipts();
                if changed_environment || self.target() != previous_target {
                    self.unread_visit = None;
                    self.transcript_scroll = Default::default();
                    self.transcript_row = Default::default();
                    self.transcript_opening = Some(TranscriptOpening::new(None, true));
                    self.transcript_windowed = None;
                    self.chat_find = Default::default();
                    self.history_loaded = false;
                    self.history_error = None;
                    self.history_retry = None;
                    self.worker_history_cached = false;
                    self.worker_history.cancel();
                    self.worker_log.close();
                    self.history.cancel();
                    self.messages.clear();
                    self.media.history_changed();
                    self.forget_earlier();
                    self.load();
                } else if previous_reply.as_deref() != self.sidebar_reply().map(|(_, reply)| reply) {
                    self.reply_changed = true;
                    self.capture_live_unread(previous_reply);
                }
                self.load_next_mark();
                // Refresh the clock anchor for live timers, without invalidating the view
                // only because the host supplied a later clock sample.
                first_load || cleared_error
                    || previous.ordered_chat_delivery != self.catalog.ordered_chat_delivery
                    || previous.ordered_persona_delivery != self.catalog.ordered_persona_delivery
                    || previous.inline_chat_window != self.catalog.inline_chat_window
                    || previous.project_model_picker != self.catalog.project_model_picker
                    || previous.latest_reply_id != self.catalog.latest_reply_id
                    || previous.provider_startup != self.catalog.provider_startup
                    || previous.activity_workers != self.catalog.activity_workers
                    || previous.activity_workers_current != self.catalog.activity_workers_current
                    || previous.unfinished_work != self.catalog.unfinished_work
                    || previous.generating_image != self.catalog.generating_image
                    || previous.project_bots != self.catalog.project_bots
                    || previous.personas != self.catalog.personas
            }
            Err(error) => {
                let error = format!("Couldn’t refresh channels. {error}");
                let changed = self.catalog_error.as_deref() != Some(&error);
                self.catalog_error = Some(error);
                changed
            }
        }
    }
    // Latest shares four workers with foreground history, sends and decisions. Queue only
    // one decorative icon at a time, even when the catalog contains dozens of projects.
    fn load_next_mark(&mut self) {
        if self.loading_mark.is_pending() {
            return;
        }
        if let Some((owner, image)) = self.loading_mark.take() {
            self.cache_mark(owner, image);
        }
        let next = self.catalog.personas.iter()
            .find(|p| !self.embedded && p.icon.as_deref().is_some_and(|icon| icon.starts_with("file:"))
                && !self.persona_marks.get(&p.id).is_some_and(|(version, _)| version == &p.updated_at))
            .map(|p| Artwork::Persona(p.id.clone(), p.updated_at.clone()))
            .or_else(|| self.catalog.project_bots.iter()
            .filter_map(|channel| channel.project_id.as_ref())
            .find(|id| !self.fresh_marks.contains(*id)).map(|id| Artwork::Project(id.clone())));
        if let Some(owner) = next {
            let host = self.host.clone();
            let cache = self.startup_cache.clone();
            self.loading_mark.request(owner, move |owner| {
                let (kind, id, version) = match &owner {
                    Artwork::Project(id) => ("project", id.as_str(), ""),
                    Artwork::Persona(id, version) => ("persona", id.as_str(), version.as_deref().unwrap_or_default()),
                };
                let raw = match host.artwork(matches!(owner, Artwork::Persona(..)), id) {
                    Ok(Some((data, mime))) => {
                        if let Some(cache) = &cache { cache.write_icon(kind, id, version, &data, &mime); }
                        Some((data, mime))
                    }
                    Ok(None) => {
                        if let Some(cache) = &cache { cache.forget_icon(kind, id, version); }
                        None
                    }
                    Err(_) => cache.and_then(|cache| cache.read_icon(kind, id, version)),
                };
                let image = raw.and_then(|(data, mime)| host::decode_mark(data, &mime));
                (owner, image)
            });
        }
    }
    fn cache_mark(&mut self, owner: Artwork, image: Option<rune::Image>) {
        match owner {
            Artwork::Project(id) => { self.fresh_marks.insert(id.clone()); self.marks.insert(id, image); }
            Artwork::Persona(id, version) => { self.persona_marks.insert(id, (version, image)); }
        }
    }
    fn order_projects_by_activity(&mut self) {
        let changed = project_visits::merge(&mut self.visits, self.catalog.project_bots.iter()
            .map(|channel| (channel.id.as_str(), channel.last_activity_at_ms)));
        if changed {
            self.persist_project_order();
        }
        self.pins.apply_catalog(self.refresh_epoch, &mut self.catalog.project_bots, &self.visits);
    }

    fn persist_project_order(&self) {
        if let Some(storage) = &self.visit_storage {
            let _ = storage.save(&self.visits);
        }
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
    fn waiting_for_checkout(&self, thread: &str, run: &str) -> bool {
        self.checkout_waits.iter().any(|(env, id, source)| self.catalog.environment_id.as_ref() == Some(env)
            && id == thread && source == run)
    }
    pub(crate) fn control_worker_thread(
        &mut self, action: &'static str, environment: String, thread_id: String, run_id: String,
    ) {
        if self.worker_action.is_pending() || !self.can_operate { return; }
        if !self.waiting_for_checkout(&thread_id, &run_id) { self.worker_notice = None; }
        self.worker_target = Some((environment.clone(), thread_id.clone(), run_id.clone()));
        self.confirm_delete_worker = None;
        if let Some(wake) = &self.wake {
            self.worker_action.set_waker(wake.clone());
        }
        let host = self.host.clone();
        self.worker_action.request((), move |_| {
            host.control_project_worker(action, &environment, &thread_id, &run_id).map(|result| (None, result))
        });
    }
    pub(crate) fn dismiss_worker_thread(&mut self, project_id: String, thread_id: String) {
        if self.worker_action.is_pending() || !self.can_operate {
            return;
        }
        self.worker_notice = None;
        self.confirm_delete_worker = None;
        self.worker_target = None;
        let navigate_to = match &self.page {
            Page::Worker { thread, .. } if thread == &thread_id => Some(Page::Project(project_id)),
            _ => None,
        };
        if let Some(wake) = &self.wake {
            self.worker_action.set_waker(wake.clone());
        }
        let host = self.host.clone();
        self.worker_action.request((), move |_| {
            host.dismiss_worker(&thread_id)?;
            Ok((navigate_to, host::WorkerControl::Accepted))
        });
    }
    fn open(&mut self, page: Page) {
        self.open_conversation(page, false);
    }
    fn open_conversation(&mut self, page: Page, in_mini_chat: bool) {
        if page == Page::Main && let Some(phone) = &self.phone_host {
            (phone.open)(PhoneDestination::Main);
        }
        let reopens = !self.transcript_shown();
        if reopens { self.unread_visit = None; }
        let mut refresh_project = false;
        if let Page::Project(id) | Page::ProjectThread { project: id, .. } | Page::Worker { project: id, .. } = &page {
            refresh_project = !matches!(&self.page, Page::Project(current) | Page::ProjectThread { project: current, .. } | Page::Worker { project: current, .. } if current == id);
        }
        self.pins.close_menu();
        self.sidebar = false;
        self.show_team = false;
        self.project_context.close();
        self.show_flight_inspector = false;
        self.show_personas = false;
        self.show_review = false;
        if in_mini_chat {
            self.work_area_state.mini_chat.open = true;
            self.work_area_state.mini_chat.minimized = false;
        } else {
            self.show_companion_pane();
        }
        self.changes_menu.open = false;
        self.terminals_menu.open = false;
        self.surfaces.close();
        let changes_thread = self.page != page;
        if (changes_thread || reopens)
            && let Some(receipts) = self.read_receipt_store.as_ref().and_then(|store| store.load()) {
            self.read_receipts = receipts;
        }
        self.switch_conversation(page);
        if refresh_project {
            self.refresh_catalog();
        }
        let already_placed = self.unread_visit.is_some();
        self.capture_unread_visit();
        if self.transcript_opening.is_none() && (reopens || (!already_placed && self.unread_visit.is_some())) {
            self.transcript_opening = Some(TranscriptOpening::new(self.saved_transcript_position(), true));
        }
    }
    fn open_worker_reference(&mut self, worker: work_area_record::RecordWorker) -> Page {
        let project = self.catalog.project_bots.iter().find(|bot| {
            worker.environment_id.is_none()
                && worker.project_id.as_ref().is_none_or(|id| bot.project_id.as_ref() == Some(id))
                && bot.workers.iter().any(|w| w.thread_id == worker.thread_id)
        });
        let page = if let Some(project) = project {
            Page::Worker { project: project.id.clone(), thread: worker.thread_id }
        } else {
            Page::WorkerReference { thread: worker.thread_id, environment: worker.environment_id }
        };
        self.open(page.clone());
        if matches!(page, Page::WorkerReference { .. }) {
            self.worker_title = worker.title;
        }
        page
    }

    fn saved_transcript_position(&self) -> Option<TranscriptPosition> {
        if !self.away_from_latest { return None; }
        self.transcript_scroll.get().map(|scroll| TranscriptPosition {
            offset: scroll.offset,
            row: self.transcript_row.borrow().clone(),
        })
    }

    #[cfg(test)]
    fn jump_to_latest(&mut self, tx: &mut Tx) {
        self.away_from_latest = false;
        if let Some(mut scroll) = self.transcript_scroll.get() {
            scroll.reached_end_by_hand = true;
            self.transcript_scroll.set(Some(scroll));
        }
        tx.scroll_to_bottom_instant("transcript");
    }

    fn close_project_pulls(&mut self) {
        self.work_area_state.inset_pulls_open = false;
        if self.transcript_opening.is_none() {
            self.transcript_opening = Some(TranscriptOpening::new(self.saved_transcript_position(), false));
        }
    }

    fn draft_text(&self, page: &Page) -> &str {
        if &self.page == page { &self.editor.text }
        else { self.drafts.get(page).map_or("", |draft| draft.text.as_str()) }
    }

    fn switch_conversation(&mut self, page: Page) {
        if self.page == page {
            return;
        }
        self.chat_timing = None;
        self.work_area_state.inset_pulls_open = false;
        self.chat_find = Default::default();
        self.unread_visit = None;
        let position = self.saved_transcript_position();
        self.away_from_latest = false;
        #[cfg(not(target_os = "ios"))]
        self.dictation.cancel();
        // Move the editor with its selection and bounded undo stack. Finish
        // the old input session before giving the field to another channel.
        let mut draft = std::mem::take(&mut self.editor);
        draft.finish_composition();
        draft.focused = false;
        draft.break_history_group();
        if !draft.text.is_empty() {
            self.drafts.insert(self.page.clone(), draft);
        }
        self.composer_commands.reset_picker();
        self.surfaces.close_composer_model_picker();
        self.surfaces.composer_model_error = None;
        self.previous_space = None;
        self.editor = self.drafts.remove(&page).unwrap_or_default();
        if let Page::Worker { project, thread } = &page {
            self.worker_title = self
                .catalog
                .project_bots
                .iter()
                .find(|c| &c.id == project)
                .and_then(|c| {
                    c.workers.iter().find(|w| &w.thread_id == thread).map(|w| w.task_title())
                        .or_else(|| c.settled_workers().iter().find(|w| &w.thread_id == thread).map(host::SettledWorker::task_title))
                })
                .unwrap_or_else(|| "Worker".into());
        }
        if matches!(self.target(), History::Main | History::Thread(_) | History::OwnedWorker { .. } | History::WorkerReference(..)) {
            // Keep at most one cold project read across a quick switch. A pending
            // send receipt or a worker read always stays on its original path.
            let foreground = if matches!(self.target(), History::Thread(_)) && !self.history_loaded
                && self.worker_history.is_pending() && self.history_tracking().is_none()
            {
                for slot in &mut self.recent { slot.foreground = None; }
                Some((Instant::now(), std::mem::take(&mut self.worker_history)))
            } else { None };
            self.recent.push_back(CachedHistory {
                foreground,
                target: self.target(),
                messages: std::mem::take(&mut self.messages),
                earlier: std::mem::take(&mut self.older_messages),
                earlier_conversation: self.worker_earlier_conversation.take(),
                worker_page_seams: std::mem::take(&mut self.worker_page_seams),
                worker_segments: std::mem::take(&mut self.worker_log.segments),
                cursor: self.older.take(),
                loaded: self.history_loaded,
                job: std::mem::take(&mut self.history),
                prefetch_started_at: None,
                position,
                expanded: std::mem::take(&mut self.expanded_messages),
            });
            if self.recent.len() > 48 {
                self.recent.pop_front();
            }
        }
        self.message_actions = None;
        self.recovery.open = false;
        self.file_hover = None;
        self.expanded_messages.clear();
        self.forget_earlier();
        self.worker_history.cancel();
        self.worker_log.close();
        self.page = page;
        self.media.history_changed();
        let target = self.target();
        let cached = self
            .recent
            .iter()
            .position(|cached| cached.target == target)
            .and_then(|i| self.recent.remove(i));
        let fresh_prefetch = cached.as_ref().and_then(|slot| slot.prefetch_started_at.as_ref()?.get())
            .is_some_and(|at| at.elapsed() < Duration::from_secs(2))
            && self.history_tracking().is_none();
        self.history_prefetch_remaining = if cached.as_ref().is_some_and(|slot| slot.loaded) { 0 } else { 3 };
        self.history_loaded = false;
        self.transcript_scroll = Default::default();
        self.transcript_row = Default::default();
        self.transcript_opening = Some(TranscriptOpening::new(None, true));
        self.transcript_windowed = None;
        self.history_error = None;
        self.history_retry = None;
        self.worker_history_cached = false;
        if let Some(cached) = cached {
            self.history = cached.job;
            if let Some((left, read)) = cached.foreground
                && left.elapsed() < Duration::from_secs(2) && self.history_tracking().is_none()
            {
                self.worker_history = read;
            }
            self.away_from_latest = cached.position.is_some();
            let mut opening = TranscriptOpening::new(cached.position, true);
            opening.cached = cached.loaded;
            self.transcript_opening = Some(opening);
            self.expanded_messages = cached.expanded;
            self.history_loaded = cached.loaded;
            self.worker_history_cached = cached.loaded && self.page.is_worker();
            self.messages = cached.messages;
            self.older_messages = cached.earlier;
            self.worker_earlier_conversation = cached.earlier_conversation;
            self.worker_page_seams = cached.worker_page_seams;
            self.worker_log.segments = cached.worker_segments;
            self.older = cached.cursor;
        }
        if let Some(wake) = &self.wake { self.history.set_waker(wake.clone()); }
        // A project may have finished loading while another tab was in front.
        // Consume that result before the first frame of this conversation.
        let prefetch_running = fresh_prefetch && self.history.is_pending();
        let resumed = self.worker_history.take(|| Err(HistoryError::Other("The project read stopped.".into())));
        let resumed_ok = matches!(resumed, Some(Ok(_)));
        let prefetched = resumed.or_else(|| self.history.take());
        let awaiting_prefetch = prefetch_running && prefetched.is_none();
        let used_prefetch = if let Some(Ok(page)) = prefetched {
            self.recent_loaded(page);
            self.prefetch_history();
            true
        } else { false };
        self.reconcile();
        if matches!(target, History::Thread(_)) && !awaiting_prefetch {
            self.history.cancel();
        }
        if !awaiting_prefetch && !(used_prefetch && (fresh_prefetch || resumed_ok)) && !self.history_pending() { self.load(); }
    }
    fn composed_text(&self) -> std::borrow::Cow<'_, str> {
        let text = self.editor.text.trim();
        let text = self.attachments.with_comments(&self.page, text.into());
        let Some(references) = self.references.get(&self.page).filter(|refs| !refs.is_empty()) else {
            return text;
        };
        std::iter::once(text.as_ref()).chain(references.iter().map(String::as_str))
            .filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n\n").into()
    }
    /// Sends the composer's text immediately: clears the draft, displays the bubble at once,
    /// and dispatches in FIFO order per thread. Returns whether a message was enqueued.
    fn send(&mut self) -> bool {
        if self.page == Page::Main && self.surfaces.composer_model_switching { return false; }
        let text = self.editor.text.trim().to_owned();
        if self.page == Page::Main && !self.embedded && self.can_chat
            && matches!(text.to_ascii_lowercase().as_str(), "/actas" | "/act-as")
        {
            self.editor.replace_text("");
            self.composer_commands.reset_picker();
            workspace_view::composer_commands::open_creator(self);
            return false;
        }
        let text = self.composed_text().into_owned();
        if !self.deliver(text) {
            return false;
        }
        #[cfg(not(target_os = "ios"))]
        self.dictation.cancel();
        self.editor = TextEdit::new("");
        self.editor.focused = true;
        self.drafts.remove(&self.page);
        self.references.remove(&self.page);
        if self.page == Page::Main {
            self.composer_commands.selected = None;
            self.composer_commands.reset_picker();
        }
        if self.transcript_opening.take().is_some() {
            self.transcript_scroll.set(None);
            self.unread_visit = None;
        }
        self.away_from_latest = false;
        true
    }
    /// Sends the failed message again under its original id.
    #[allow(dead_code)]
    fn retry(&mut self) -> bool {
        self.retry_entry(None)
    }
    /// Whether `page`'s conversation is replying, so a new message should wait for it.
    fn replying(&self, page: &Page) -> bool {
        activity::active_thread_working(page, &self.catalog, &self.decisions, self.activity.coordinator_session())
    }
    /// Sends held follow-ups once their conversation stops replying.
    fn release_held(&mut self) -> bool {
        let mut changed = false;
        for page in self.outbox.held_pages() {
            if self.replying(&page) { continue; }
            changed |= self.release_entries(&page, None);
        }
        changed
    }
    /// Sends held messages now: one when steering with it, or all once the reply finished.
    fn release_entries(&mut self, page: &Page, id: Option<&str>) -> bool {
        self.outbox.ordered_delivery = self.catalog.ordered_chat_delivery;
        self.outbox.ordered_persona_delivery = self.catalog.ordered_persona_delivery;
        let released = self.outbox.release(page, id, &self.host, self.wake.as_ref());
        let direct = *page == Page::Main
            || (self.catalog.ordered_persona_delivery && matches!(page, Page::Persona { .. }));
        if direct && let Some(last) = released.last() && *page == self.page {
            self.track_send(last.clone());
        }
        !released.is_empty()
    }
    /// Steers the current reply with a held follow-up instead of waiting for it to finish.
    fn steer_held(&mut self, id: &str) {
        let page = self.page.clone();
        self.release_entries(&page, Some(id));
    }
    /// Takes a held follow-up back into the composer.
    fn edit_held(&mut self, id: &str) {
        let page = self.page.clone();
        let Some(entry) = self.outbox.take_held(&page, id) else { return };
        self.attachments.restore(page.clone(), entry.attachments);
        if let Some(reply) = entry.reply { self.reply_drafts.entry(page).or_insert(reply); }
        if self.editor.text.trim().is_empty() { self.editor = TextEdit::new(&entry.text); }
    }
    fn retry_entry(&mut self, id: Option<&str>) -> bool {
        if self.page.is_worker() {
            return false;
        }
        let direct = self.outbox.entries(&self.page).iter()
            .find(|entry| entry.is_failed() && id.is_none_or(|wanted| entry.id == wanted))
            .filter(|entry| matches!(entry.target, outbox::DeliveryTarget::Main | outbox::DeliveryTarget::Project(_)))
            .map(|entry| entry.id.clone());
        if !self.outbox.retry(&self.page, id, &self.host, self.wake.as_ref()) { return false; }
        if let Some(id) = direct { self.track_send(id); }
        true
    }
    /// Drops a failed message and returns its text to an empty composer.
    #[allow(dead_code)]
    fn discard_failed(&mut self) {
        self.discard_failed_entry(None);
    }
    fn discard_failed_entry(&mut self, id: Option<&str>) {
        let Some(entry) =
            self.outbox
                .discard_failed_entry(&self.page, id, &self.host, self.wake.as_ref())
        else {
            return;
        };
        self.attachments.restore(self.page.clone(), entry.attachments);
        if let Some(reply) = entry.reply { self.reply_drafts.entry(self.page.clone()).or_insert(reply); }
        if self.editor.text.trim().is_empty() {
            self.editor = TextEdit::new(&entry.text);
            if self.page == Page::Main {
                self.composer_commands.selected = match entry.target {
                    outbox::DeliveryTarget::Addressed(to) => Some(to),
                    _ => None,
                };
                self.composer_commands.reset_picker();
            }
        }
    }
    /// Only conversations the user can write to accept attachments.
    fn accepts_attachments(&self) -> bool {
        self.can_chat
            && match &self.page {
                Page::Main => true,
                Page::Project(id) => self.catalog.project_bots.iter().any(|c| c.id == *id),
                Page::ProjectThread { project, thread } => self.project_thread(project, thread).is_some(),
                Page::Persona { id, .. } => self.persona(id).is_some(),
                Page::Worker { .. } | Page::WorkerReference { .. } => false,
            }
    }
    /// Adds picked or dropped files to `page`'s draft and starts their uploads.
    fn attach(&mut self, page: Page, paths: &[std::path::PathBuf]) {
        if page.is_worker() { return; }
        self.attachment_note = self
            .attachments
            .add(page.clone(), paths, &self.host, self.wake.as_ref())
            .map(|note| (page, note));
    }
    fn deliver(&mut self, mut text: String) -> bool {
        if !self.can_chat { return false; }
        #[cfg(not(target_os = "ios"))]
        if workspace_view::composer_dictation::recording_error(self, Some(&text)).is_some() { return false; }
        let with_files = self.accepts_attachments() && !self.attachments.entries(&self.page).is_empty();
        // A file still uploading or failed holds the whole message, so nothing goes without it.
        if with_files && !self.attachments.all_ready(&self.page) {
            return false;
        }
        if (text.is_empty() && !with_files)
            || text.encode_utf16().count() > MAX_INLINE_MESSAGE_UNITS
        {
            return false;
        }
        let target = match &self.page {
            Page::Main => {
                let (to, body) = workspace_view::composer_commands::delivery_address(self, &text);
                if let Some(body) = body { text = body; }
                if text.is_empty() && !with_files { return false; }
                to.map_or(outbox::DeliveryTarget::Main, outbox::DeliveryTarget::Addressed)
            }
            Page::Project(id) if self.catalog.project_bots.iter().any(|c| c.id == *id) => {
                outbox::DeliveryTarget::Project(id.clone())
            }
            Page::ProjectThread { project, thread } if self.project_thread(project, thread).is_some() =>
                outbox::DeliveryTarget::ProjectThread { id: project.clone(), thread: thread.clone() },
            Page::Persona { id, thread } if self.persona(id).is_some() => outbox::DeliveryTarget::Persona { id: id.clone(), thread: thread.clone() },
            _ => return false,
        };
        let files = if with_files {
            self.attachments.take_ready(&self.page)
        } else {
            Vec::new()
        };
        // A project bot needs words with its files; the iPhone app sends this same line.
        let text = if text.is_empty() && matches!(target, outbox::DeliveryTarget::Project(_) | outbox::DeliveryTarget::Persona { .. } | outbox::DeliveryTarget::Addressed(_)) {
            "Review these attachments.".to_owned()
        } else {
            text
        };
        let baseline = self.matching(&text);
        let direct = matches!(target, outbox::DeliveryTarget::Main | outbox::DeliveryTarget::Project(_))
            || (self.catalog.ordered_persona_delivery && matches!(target, outbox::DeliveryTarget::Persona { .. }));
        self.outbox.ordered_delivery = self.catalog.ordered_chat_delivery;
        self.outbox.ordered_persona_delivery = self.catalog.ordered_persona_delivery;
        let anchor = outbox::TranscriptAnchor {
            confirmed: self.messages.last().or(self.older_messages.last())
                .and_then(workspace_view::message_row_id).map(str::to_owned),
            pending: self.outbox.entries(&self.page).last().map(|entry| entry.id.clone()),
        };
        // A follow-up while the conversation replies goes straight to the host, which steers
        // the running reply and queues it only when that reply can't take it yet.
        let id = self.outbox.enqueue_with(
            self.page.clone(),
            target,
            text,
            files,
            self.reply_drafts.remove(&self.page),
            (self.history_loaded || anchor.confirmed.is_some()).then_some(anchor),
            baseline,
            &self.host,
            self.wake.as_ref(),
        );
        if direct {
            self.track_send(id);
        }
        self.attachment_note = None;
        true
    }
    fn track_send(&mut self, id: String) {
        let at = Instant::now();
        if self.page == Page::Main { self.chat_timing = performance::ChatTiming::start(&id, at); }
        let optimistic_until = (self.page == Page::Main && !self.thread_starting()
            && self.activity.coordinator_session().is_none_or(|session| session.state == "idle"))
            .then(|| at + Duration::from_secs(15));
        self.next_history_read = 0.;
        self.send_started.insert(self.page.clone(), RecentSend {
            id, at, run_seen: false, work_seen: false, last_receipt: None, receipt_phase: None, optimistic_until,
        });
    }
    /// User messages in the loaded history with this text.
    fn matching(&self, text: &str) -> usize {
        self.older_messages
            .iter()
            .chain(&self.messages)
            .filter(|m| m.is_own_message() && m.text.trim() == text)
            .count()
    }
    /// Replaces optimistic outbox entries only once the loaded history actually contains them.
    fn reconcile(&mut self) -> bool {
        let before = self.outbox.entries(&self.page).len();
        if before == 0 { return false; }
        self.outbox
            .reconcile(&self.page, self.older_messages.iter().chain(&self.messages));
        self.outbox.entries(&self.page).len() != before
    }
    fn thread_starting(&self) -> bool {
        let Some(send) = self.send_started.get(&self.page) else { return false };
        if send.receipt_phase == Some(host::SendPhase::Unconfirmed) { return false; }
        let blocked = match &self.page {
            Page::Main => activity::coordinator_needs_attention(&self.decisions),
            Page::Project(id) => self.catalog.project_bots.iter().find(|c| c.id == *id)
                .and_then(|channel| channel.thread_id.as_deref())
                .is_some_and(|thread| self.decisions.live_attention_for_thread(thread).is_some()),
            Page::ProjectThread { thread, .. } => self.decisions.live_attention_for_thread(thread).is_some(),
            Page::Persona { id, thread } => self.persona(id)
                .and_then(|persona| persona.thread_status(thread.as_deref()))
                .is_some_and(|status| status != "Working"),
            Page::Worker { .. } | Page::WorkerReference { .. } => false,
        };
        if blocked { return false; }
        if let Some(entry) = self.outbox.entries(&self.page).iter().find(|entry| entry.id == send.id) {
            if entry.is_failed() || entry.is_queued() { return false; }
            if entry.is_sending() { return true; }
        }
        // History may echo this send before the separate run projection catches up.
        // A receipt for this exact message survives commentary and different native item IDs.
        if self.outbox.sending_message(&self.page, &send.id) { return true; }
        if send.run_seen && send.last_receipt.is_none() { return false; }
        send.last_receipt.unwrap_or(send.at).elapsed() < Duration::from_secs(15)
            || self.main_reply_pending(send)
    }
    /// Main accepted this message and its reply hasn't started: no reply follows the newest
    /// message you sent, and the run for it hasn't come and gone. A slow start (a host still
    /// warming up after an update) keeps the status line up instead of dropping it at 15 s.
    fn main_reply_pending(&self, send: &RecentSend) -> bool {
        if self.page != Page::Main || send.at.elapsed() >= MAIN_REPLY_WAIT
            || send.receipt_phase == Some(host::SendPhase::Unconfirmed)
            || activity::coordinator_needs_attention(&self.decisions)
            || send.run_seen && !activity::coordinator_is_working(self.activity.coordinator_session(), &self.decisions)
            || send.work_seen && self.activity.coordinator_session()
                .is_some_and(|session| session.active_work_id.as_ref() != Some(&send.id)) {
            return false;
        }
        if let Some(entry) = self.outbox.entries(&Page::Main).iter().find(|entry| entry.id == send.id) {
            return !entry.is_failed() && !entry.is_queued();
        }
        let Some(own) = self.messages.iter().rposition(|message| message.is_own_message()) else { return false };
        !self.messages[own + 1..].iter().any(|message| message.role == "assistant"
            && (message.completed_reply_id().is_some() || message.streaming && !message.text.trim().is_empty()))
    }
    fn main_send_phase(&self) -> Option<host::SendPhase> {
        use host::SendPhase;
        use outbox::EntryStatus;

        if self.page != Page::Main || activity::coordinator_needs_attention(&self.decisions) {
            return None;
        }
        let send = self.send_started.get(&Page::Main)?;
        let entry = self.outbox.entries(&Page::Main).iter().find(|entry| entry.id == send.id);
        if let Some(EntryStatus::Failed(_) | EntryStatus::Queued | EntryStatus::Held) = entry.map(|entry| &entry.status) { return None }
        if send.receipt_phase == Some(SendPhase::Unconfirmed) {
            return Some(SendPhase::Unconfirmed);
        }
        if !self.thread_starting() {
            return None;
        }
        if let Some(phase) = send.receipt_phase.filter(|phase| *phase != SendPhase::Unknown) {
            return Some(phase);
        }
        let session = self.activity.coordinator_session();
        if session.is_some_and(|session| session.active_work_id.as_ref() == Some(&send.id))
            && activity::coordinator_is_working(session, &self.decisions)
        {
            return Some(SendPhase::Working);
        }
        if send.last_receipt.is_some() || entry.is_some_and(|entry| entry.status == EntryStatus::Confirmed) {
            Some(SendPhase::Received)
        } else if self.outbox.sending_message(&Page::Main, &send.id) {
            Some(SendPhase::Sending)
        } else if self.main_reply_pending(send) {
            // History already holds the message, so the host has it.
            Some(SendPhase::Received)
        } else {
            None
        }
    }
    fn main_send_optimistically_working(&self) -> bool {
        let Some(send) = self.send_started.get(&Page::Main) else { return false };
        (send.optimistic_until.is_some_and(|until| Instant::now() < until) || self.main_reply_pending(send))
            && self.activity.coordinator_session().is_none_or(|session| {
                session.state == "idle" || (matches!(session.state.as_str(), "sending" | "running")
                    && session.active_work_id.as_ref() == Some(&send.id))
            })
    }
    fn worker_response_status(&self) -> Option<&'static str> {
        let worker = match &self.page {
            Page::Worker { project, thread } => self.catalog.project_bots.iter()
                .find(|channel| &channel.id == project)?
                .workers.iter().find(|worker| &worker.thread_id == thread)?,
            _ => return None,
        };
        self.decisions.reconcile_run_activity(&worker.thread_id, &worker.run)
    }

    fn has_visible_working_indicator(&self) -> bool {
        let rail_visible = if self.narrow.get() {
            self.sidebar
        } else {
            !self.rail_hidden
        };
        let persona_working = self.catalog.personas.iter().any(|p| p.status() == Some("Working"));
        if rail_visible
            && (persona_working || self.surfaces.sidebar_update_animating()
                || self
                    .catalog
                    .project_bots
                    .iter()
                    .any(|c| activity::channel_sidebar_status(c, &self.decisions) == Some("Working")))
        {
            return true;
        }
        if (self.work_area && self.work_area_state.bench.overlay()
            && !work_area_view::mini_chat_shown(&self.work_area_state, self.narrow.get()))
            || self.surfaces.is_open()
        {
            return false;
        }
        if self.show_personas {
            return persona_working;
        }
        if self.show_review {
            return false;
        }
        if self.flight_activity_shown() {
            return activity::main_bot_is_working(self) || persona_working
                || (self.catalog_error.is_none() && self.catalog.activity_workers.as_ref()
                .is_some_and(|workers| !workers.is_empty())) || self.catalog.project_bots.iter().any(|c| {
                activity::channel_bot_is_working(c, &self.decisions)
                    || c.workers
                        .iter()
                        .any(|w| activity::run_is_working(&w.thread_id, &w.run, &self.decisions))
            });
        }
        if self.page.is_worker() && self.worker_response_status() == Some("Working") {
            return true;
        }
        let activity = activity::composer_activity(self);
        activity.spinning()
    }
    /// Shows or hides navigation: the rail on desktop, the channel list on a phone.
    fn toggle_sidebar(&mut self) {
        let closing = if self.narrow.get() {
            self.sidebar = !self.sidebar;
            !self.sidebar
        } else {
            self.rail_hidden = !self.rail_hidden;
            self.rail_hidden
        };
        if closing { self.surfaces.close_sidebar_update_popover(); }
    }
    /// Opens the conversation a decision belongs to: its project bot or worker thread.
    fn open_decision(&mut self, target: &decisions::DecisionTarget) {
        let Some(thread) = target.thread_id.as_deref() else {
            return;
        };
        if target.environment_id.is_some() && target.environment_id != self.catalog.environment_id {
            return;
        }
        let persona = || self.catalog.personas.iter().find_map(|p| {
            let root = p.thread_id.as_deref() == Some(thread);
            (root || p.threads.iter().any(|t| t.thread_id == thread)).then(|| Page::Persona {
                id: p.id.clone(), thread: (!root).then(|| thread.to_owned()),
            })
        });
        let project = || self.catalog.project_bots.iter().find_map(|c| {
            if target.project_id.is_some() && target.project_id != c.project_id {
                return None;
            }
            if c.thread_id.as_deref() == Some(thread) {
                Some(Page::Project(c.id.clone()))
            } else if c.threads.iter().any(|t| t.thread_id == thread) {
                Some(Page::ProjectThread { project: c.id.clone(), thread: thread.to_owned() })
            } else {
                c.workers.iter().any(|w| w.thread_id == thread).then(|| Page::Worker {
                    project: c.id.clone(),
                    thread: thread.to_owned(),
                })
            }
        });
        let page = if target.project_id.is_some() { project() } else { persona().or_else(project) };
        if let Some(page) = page {
            self.open(page);
        }
    }
    fn review_host_update_decision(&mut self, decision: desktop_surfaces::HostUpdateDecision) {
        let project = self.catalog.project_bots.iter().find(|bot|
            self.catalog.environment_id.as_ref() == Some(&decision.environment_id)
            && bot.id == decision.bot_id
            && bot.project_id.as_ref() == Some(&decision.project_id));
        let Some(project) = project else {
            self.refresh_catalog();
            return;
        };
        let page = if project.thread_id.as_ref() == Some(&decision.thread_id) {
            Page::Project(project.id.clone())
        } else if project.threads.iter().any(|t| t.thread_id == decision.thread_id) {
            Page::ProjectThread { project: project.id.clone(), thread: decision.thread_id.clone() }
        } else {
            Page::Worker { project: project.id.clone(), thread: decision.thread_id.clone() }
        };
        self.open(page);
        self.update_decision_focus = Some(decision);
        self.decisions.refresh_if_idle();
    }
    /// Usage occupies a pane. Settings is a separate page in the same window.
    fn open_surface(&mut self, surface: desktop_surfaces::DesktopSurface) {
        self.surfaces.usage_popup = None;
        if surface == desktop_surfaces::DesktopSurface::Settings {
            self.prepare_settings();
        } else {
            self.leave_for_surface();
        }
        self.surfaces.open(surface);
    }
    fn prepare_settings(&mut self) {
        self.changes_menu.open = false;
        self.terminals_menu.open = false;
        self.pins.close_menu();
        self.stash.open = false;
        self.surfaces.close_sidebar_update_popover();
    }
    fn show_companion_pane(&mut self) {
        if self.work_area && self.work_area_state.bench.wide.get() {
            self.work_area_state.bench.expanded = false;
        } else {
            self.close_work_area();
        }
    }

    fn open_personas(&mut self) {
        self.leave_for_surface();
        self.surfaces.close();
        self.show_personas = true;
    }
    fn open_review(&mut self) {
        self.leave_for_surface();
        self.surfaces.close();
        self.show_review = true;
    }
    fn leave_for_surface(&mut self) {
        self.show_companion_pane();
        self.changes_menu.open = false;
        self.terminals_menu.open = false;
        self.show_flight_inspector = false;
        self.show_personas = false;
        self.show_review = false;
        self.show_team = false;
        self.pins.close_menu();
        self.sidebar = false;
    }
    fn open_project_changes(&mut self) {
        self.terminals_menu.open = false;
        self.pins.close_menu();
        self.changes_menu.toggle(&self.host, self.wake.as_ref());
    }
    fn toggle_agent_terminals(&mut self) {
        self.changes_menu.open = false;
        self.pins.close_menu();
        self.terminals_menu.toggle(self.work_area_state.client(), self.wake.as_ref());
    }
    fn poll_work_area_reveal(&mut self, now: f64, tx: &mut rune::Tx) -> bool {
        let open = self.work_area && !self.embedded;
        if self.work_area_state.is_browser_visible() && !browser_engine::chromium_requested() {
            self.work_area_state.reveal.snap(open)
        } else {
            self.work_area_state.reveal.poll(open, now, tx)
        }
    }
    fn toggle_work_area(&mut self) {
        if self.work_area { self.close_work_area(); } else { self.open_work_area(); }
    }
    fn open_work_area(&mut self) {
        // Opening a tool is a layout change, not navigation. Prefer a split wherever it fits.
        self.work_area_state.bench.expanded = false;
        self.pins.close_menu();
        self.sidebar = false;
        let current_project_id = match &self.page {
            Page::Project(id) | Page::ProjectThread { project: id, .. } | Page::Worker { project: id, .. } => self
                .catalog
                .project_bots
                .iter()
                .find(|c| &c.id == id)
                .and_then(|c| c.project_id.clone()),
            Page::Main | Page::Persona { .. } | Page::WorkerReference { .. } => None,
        };
        self.work_area_state.on_open(current_project_id, &self.catalog);
        self.work_area = true;
    }
    fn show_project_pulls(&mut self, project_id: &str, title: &str, link: Option<(&str, &str, u64)>) {
        if !self.work_area { self.open_work_area(); }
        self.work_area_state.bench.expanded = false;
        self.work_area_state.show_pulls(project_id, title, link.map(|(host, repo, number)| (host, repo, number, self.page.clone())));
    }

    /// Routes an ordinary web link from chat. Desktop opens it as a new Work area browser page
    /// beside the current conversation; the phone host keeps its own app-link handoff.
    fn route_chat_link(&mut self, url: &str) -> ChatLink {
        let url = url.trim();
        if !self.embedded && workspace_view::chat_media::open_html_link(self, url) {
            return ChatLink::InApp;
        }
        if url.eq_ignore_ascii_case("about:blank") || !browser_engine::allowed(url) {
            return ChatLink::Blocked;
        }
        if self.embedded { return ChatLink::System(url.to_owned()); }
        if workspace_view::pull_request_links::open(self, url) { return ChatLink::InApp; }
        if !self.work_area { self.open_work_area(); }
        self.work_area_state.request_open_url_in_browser(url.to_owned());
        ChatLink::InApp
    }
    fn browser_route_visible(&self) -> bool {
        self.window_actions.visible
            && !self.palette.open
            && !self.add_project.open
            && !self.show_flight_inspector
            && self.surfaces.active() != Some(desktop_surfaces::DesktopSurface::Settings)
            && (!self.surfaces.is_open() || self.work_area_state.bench.split())
            && !self.surfaces.sidebar_update_open()
            && self.media.viewer.is_none()
            && self.pins.menu.is_none()
            && self.work_area
            && self.work_area_state.is_browser_visible()
    }
    fn close_work_area(&mut self) {
        self.work_area = false;
        self.browser.park();
    }
    /// Steps back one level through the open overlay or conversation.
    fn back(&mut self) -> bool {
        if self.surfaces.usage_popup.take().is_some() { return true; }
        if self.recovery.open {
            self.recovery.open = false;
            self.browser.popover(None);
            return true;
        }
        if self.message_actions.take().is_some() { return true; }
        if self.stash.open { self.stash.open = false; return true; }
        if self.surfaces.composer_model_open { self.surfaces.close_composer_model_picker(); return true; }
        if self.surfaces.close_sidebar_update_popover() { return true; }
        if self.terminals_menu.open {
            self.terminals_menu.open = false;
        } else if self.changes_menu.open {
            self.changes_menu.open = false;
        } else if self.pins.close_menu() || self.surfaces.close() {
            // Escape was consumed by the topmost menu.
        } else if self.narrow.get() && self.sidebar {
            self.sidebar = false;
        } else if self.show_team {
            self.show_team = false;
        } else if self.project_context.is_open() {
            self.project_context.close();
        } else if self.work_area_state.inset_pulls_open && workspace_view::conversation_shown(self) {
            self.close_project_pulls();
        } else if self.work_area {
            if !self.work_area_state.on_escape() {
                self.close_work_area();
            }
        } else if self.show_review && self.review.back(self.narrow.get()) {
        } else if self.show_review {
            self.show_review = false;
        } else if self.show_personas {
            if matches!(self.page, Page::Persona { .. }) {
                self.open(Page::Main);
            } else {
                self.show_personas = false;
            }
        } else if matches!(self.page, Page::Persona { .. }) {
            self.open_personas();
        } else if let Page::Worker { project, .. } | Page::ProjectThread { project, .. } = &self.page {
            let project = Page::Project(project.clone());
            self.open(project);
        } else if matches!(self.page, Page::WorkerReference { .. }) {
            self.open(Page::Main);
        } else {
            return false;
        }
        true
    }
}
/// Window shortcuts with the platform's primary modifier (⌘ on macOS, Ctrl elsewhere).
fn on_key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if ev.key == Key::Escape && s.feed_menu.take().is_some() { return true; }
    if !s.embedded && ev.is_command('q') && !ev.mods.shift && !ev.mods.alt {
        host_quit::request(s, tx);
        return true;
    }
    if s.local_startup.is_some() {
        return false;
    }
    if !s.embedded && s.media.viewer.is_some() {
        return false;
    }
    if s.surfaces.active() == Some(desktop_surfaces::DesktopSurface::Settings) {
        if (ev.is_command('f') || ev.is_command('k')) && !ev.mods.shift && !ev.mods.alt {
            desktop_surfaces::focus_settings_search(&mut s.surfaces, tx);
            return true;
        }
        if ev.key == Key::Escape && !ev.mods.cmd && !ev.mods.ctrl && !ev.mods.shift && !ev.mods.alt {
            if s.surfaces.composer_model_open {
                s.surfaces.close_composer_model_picker();
            } else if !s.surfaces.escape_settings_sheet() {
                s.surfaces.dismiss_settings();
                tx.focus_when_shown(if s.narrow.get() || s.rail_hidden { "message" } else { "settings" }, tx.by_keys());
            }
            tx.instant();
            return true;
        }
        return false;
    }
    if s.show_flight_inspector {
        return false;
    }
    if ev.is_command('k') && !ev.mods.shift && !ev.mods.alt {
        if !tx.key_repeat() {
            if s.palette.open {
                workspace_view::project_palette::close(s, tx);
            } else {
                workspace_view::project_palette::open(s, tx, None);
            }
        }
        return true;
    }
    if s.palette.open || s.add_project.open {
        return false;
    }
    if !s.embedded && s.can_chat && ev.is_command('s') && !ev.mods.shift && !ev.mods.alt
        && s.surfaces.active().is_none() && !s.show_flight_inspector && !s.show_personas && !s.show_review
        && (!s.work_area || s.work_area_state.bench.split() || s.work_area_state.mini_chat.open)
    {
        workspace_view::composer_stash::save(s);
        return true;
    }
    if !s.embedded && ev.is_command(',') && !ev.mods.shift && !ev.mods.alt {
        s.open_surface(desktop_surfaces::DesktopSurface::Settings);
        tx.focus_when_shown("settings-search", true);
        return true;
    }
    if ev.key == Key::Escape && !ev.mods.cmd && !ev.mods.shift && (s.surfaces.usage_popup.is_some() || s.changes_menu.open || s.terminals_menu.open) {
        return s.back();
    }
    if s.changes_menu.open || s.terminals_menu.open {
        return false;
    }
    if s.chat_find.open && ev.key == Key::Escape && tx.focused() == Some("chat-find-query") {
        workspace_view::chat_find::close(s, tx);
        return true;
    }
    if !s.embedded && ev.is_command('f') && !ev.mods.alt && !ev.mods.shift
        && s.transcript_shown() && !s.show_team && !s.project_context.is_open()
        && (!s.work_area || tx.focused() == Some("message") || tx.focused() == Some("chat-find-query"))
    {
        workspace_view::chat_find::open(s, tx);
        return true;
    }
    // Closing the last page collapses the Work area. Reopen still works from chat.
    if !s.embedded && !s.work_area && ev.is_command('t') && ev.mods.shift && !ev.mods.alt
        && (s.browser.has_closed_page() || s.work_area_state.last_closed().is_some())
    {
        s.open_work_area();
    }
    if s.work_area && !(ev.is_command('m') && s.narrow.get())
        && work_area::on_key(&mut s.work_area_state, &mut s.browser, ev)
    {
        if ev.is_command('b') && ev.mods.shift {
            tx.instant();
        } else if ev.is_command('m') {
            tx.focus_when_shown(if s.work_area_state.mini_chat.open { "message" } else { "work-area-mini-chat-toggle" }, false);
        } else if (ev.key == Key::Tab || ev.is_command('t') || work_area::strip_digit(ev).is_some() || work_area::page_cycle(ev).is_some())
            && let Some(key) = work_area::active_strip_key(&s.work_area_state, &s.browser) {
            tx.scroll_into_view_in("work-area-strip", key);
            if s.work_area_state.is_browser_visible() { s.browser.focus_selected_page(tx); }
        }
        return true;
    }
    if s.work_area && s.work_area_state.is_browser_visible() && s.browser.on_key(ev, tx) {
        return true;
    }
    if ev.key == Key::Escape && !ev.mods.cmd && !ev.mods.shift {
        let from_persona_directory = s.show_personas;
        let handled = s.back();
        if handled && !from_persona_directory && s.show_personas
            && let Page::Persona { id, .. } = &s.page {
            tx.focus_when_shown(format!("persona/{id}"), tx.by_keys());
        }
        return handled;
    }
    if s.work_area && !s.work_area_state.is_browser_visible() && s.work_area_state.on_key(ev, tx) {
        return true;
    }
    if ev.mods.shift || ev.mods.alt {
        return false;
    }
    if ev.is_command('b') {
        s.toggle_sidebar();
    } else if ev.is_command('e') && !s.embedded {
        s.toggle_work_area();
    } else {
        return false;
    }
    true
}
struct WorkerNotice {
    text: String,
    expires: f64,
    request: Option<(decisions::DecisionId, Page)>,
}

#[derive(Default)]
struct FeedUpdate {
    run: Option<String>,
    read: worker_history::ForegroundRead<Result<HistoryPage, HistoryError>>,
    key: String,
    text: Option<String>,
    next: f64,
}

impl FeedUpdate {
    fn poll(&mut self, worker: &host::Worker, host: &Host, now: f64, wake: Option<rune::Waker>) -> bool {
        let run = worker.run.exact_run_id();
        if self.key != worker.thread_id || self.run.as_deref() != run {
            self.read.cancel();
            self.key.clone_from(&worker.thread_id);
            self.run = run.map(str::to_owned);
            self.text = None;
            self.next = 0.;
        }
        let mut changed = false;
        if let Some(result) = self.read.take(|| Err(HistoryError::BackendUnavailable)) {
            let text = result.ok().and_then(|page| Self::latest(&page.messages, worker.run.exact_run_id()));
            changed = self.text != text;
            self.text = text;
        }
        if !self.read.is_pending() && now >= self.next {
            let (host, thread) = (host.clone(), worker.thread_id.clone());
            self.read.request_async(async move {
                host.read_thread(&thread, false, None, None, None, true).await
            }, wake);
            self.next = now + 2.;
        }
        changed
    }

    fn latest(rows: &[crate::transcript::Message], run: Option<&str>) -> Option<String> {
        let run = run?;
        let message = rows.iter().rev().find(|m| m.role == "assistant"
            && m.run_id.as_deref() == Some(run) && !m.text.trim().is_empty())?;
        let text = message.text.split_whitespace().collect::<Vec<_>>().join(" ");
        Some(text.chars().take(600).collect())
    }
}

fn poll(s: &mut State, now: f64, tx: &mut Tx) -> bool {
    if s.surfaces.appearance.take_font_change() {
        let (ui, mono) = desktop_families(s.surfaces.appearance.uses_inter());
        tx.set_font_families(ui, mono);
    }
    if let Some(startup) = &mut s.local_startup {
        return match startup.take() {
            Some(Ok(())) => {
                s.local_startup = None;
                if let Some(wake) = s.wake.clone() {
                    setup_workspace(s, wake);
                }
                true
            }
            Some(Err(error)) => {
                startup.failed(error);
                true
            }
            None => false,
        };
    }
    let mut changed = false;
    let mut unread_inputs_changed = false;
    let sends = s.send_started.len();
    let main_pending = s.send_started.get(&Page::Main).is_some_and(|send| s.main_reply_pending(send));
    s.send_started.retain(|page, send| send.last_receipt.unwrap_or(send.at).elapsed() < Duration::from_secs(15)
        || s.outbox.sending_message(page, &send.id) || main_pending && *page == Page::Main);
    changed |= s.send_started.len() != sends;
    if let Some(send) = s.send_started.get_mut(&Page::Main)
        && send.optimistic_until.is_some_and(|until| Instant::now() >= until) {
        send.optimistic_until = None;
        changed |= s.page == Page::Main;
    }
    if s.thread_starting() && s.activity.startup_page() != Some(&s.page) {
        s.activity.watch_startup(s.page.clone(), now);
    }
    if let Some(result) = s.refresh.take(|| Err("The channel read could not start.".into())) {
        changed |= s.refreshed(result);
        // A ready feed can precede the first worker inventory after a restart.
        // Don't inherit a 30-second idle deadline if the ready event raced a read.
        if s.catalog_error.is_some() || s.catalog.activity_workers_current == Some(false) {
            s.next_read = s.next_read.min(now + 5.);
        }
        unread_inputs_changed = true;
    }
    changed |= in_flight::poll(s, now);
    changed |= s.project_context.poll();
    changed |= workspace_view::review::poll(s);
    let (pins_changed, pin_needs_refresh) =
        s.pins.poll(&mut s.catalog.project_bots, &s.visits);
    if pins_changed {
        changed = true;
    }
    if pin_needs_refresh {
        s.refresh_catalog();
    }
    let worker_page = s.worker_history.take(|| Err(HistoryError::Other("The conversation read could not start.".into())));
    let mut fetched = worker_page.or_else(|| s.history.take());
    changed |= s.thread_updates.as_ref().is_some_and(|(_, feed)| feed.take(host::chat_updates::SUGGESTION));
    let (streamed, reset) = s.thread_updates.as_ref()
        .filter(|(scope, _)| *scope == s.target() && workspace_view::conversation_shown(s))
        .map(|(_, feed)| feed.history()).unwrap_or_default();
    let streamed = match (streamed, reset) {
        _ if matches!(fetched, Some(Err(HistoryError::ThreadAccessLost))) => None,
        (page, true) => {
            s.reply_changed |= fetched.take().is_some() || s.history_pending() || page.is_none();
            s.history.cancel();
            s.worker_history.cancel();
            s.worker_log.close();
            let target = s.target();
            s.recent.retain(|slot| slot.target != target);
            s.forget_earlier();
            s.messages.clear();
            s.history_loaded = false;
            changed = true;
            page
        }
        (Some(page), false) if matches!(fetched, Some(Err(HistoryError::BackendUnavailable))) && !s.history_pending() => {
            fetched = None;
            Some(page)
        }
        (Some(page), false) if fetched.is_none() && s.history_pending() && !s.history_loaded && s.history_tracking().is_none() => {
            s.history.cancel();
            s.worker_history.cancel();
            Some(page)
        }
        (Some(page), false) => match &fetched {
            Some(Ok(http_page)) if http_page.messages == page.messages && http_page.older == page.older => None,
            Some(_) => {
                s.reply_changed = true;
                None
            }
            None if s.history_pending() => {
                if page.messages != s.messages || page.older != s.older {
                    s.reply_changed = true;
                }
                None
            }
            None => Some(page),
        },
        (None, false) => None,
    };
    if let Some(result) = fetched.or_else(|| streamed.map(Ok)) {
        match result {
            Ok(page) => {
                if s.history_retry.take().is_some()
                    && s.catalog.activity_workers_current == Some(false)
                    && !s.refresh.is_pending()
                {
                    s.refresh_catalog();
                }
                let previous_worker_reply = (s.page.is_worker() && s.history_loaded && s.transcript_opening.is_none())
                    .then(|| s.worker_history_boundary().map(str::to_owned)).flatten();
                let updated = s.recent_loaded(page);
                if s.page.is_worker() {
                    // The foreground read already satisfied the active worker's poll.
                    s.next_history_read = s.next_history_read.max(now + 2.);
                }
                if updated { s.media.history_changed(); }
                unread_inputs_changed = true;
                let was_pending = s.earlier.is_pending();
                s.prefetch_history();
                let cleared_error = !matches!(s.history_error, Some(HistoryNotice::EarlierFailed(_)))
                    && s.history_error.take().is_some();
                if updated && previous_worker_reply.is_some() {
                    s.capture_live_unread(previous_worker_reply);
                }
                changed |= updated || cleared_error || was_pending != s.earlier.is_pending();
                changed |= s.reconcile();
            }
            Err(error) => {
                let previous_retry = s.history_retry.take();
                if matches!(error, HistoryError::BackendUnavailable) {
                    s.history_retry = Some(HistoryRetry::after_failure(previous_retry, now));
                }
                let notice = match error {
                    HistoryError::BackendUnavailable if s.history_loaded
                        && !s.page.is_worker() && !matches!(
                        s.history_error, Some(HistoryNotice::Retrying | HistoryNotice::Reconnecting)
                    ) => HistoryNotice::Retrying,
                    HistoryError::BackendUnavailable => HistoryNotice::Reconnecting,
                    error @ HistoryError::ThreadAccessLost => {
                        s.clear_thread_history();
                        tx.instant();
                        changed = true;
                        HistoryNotice::Failed(error.message())
                    }
                    HistoryError::Other(error) => HistoryNotice::Failed(error),
                };
                changed |= s.history_error.as_ref() != Some(&notice);
                s.history_error = Some(notice);
            }
        }
    }
    if let Some(mut scroll) = s.transcript_scroll.get() && scroll.request_earlier {
        scroll.request_earlier = false;
        s.transcript_scroll.set(Some(scroll));
        if !scroll.at_end() && s.transcript_opening.is_none() && s.transcript_shown()
            && !s.chat_find.open && s.history_error.is_none() && s.history_loaded
            && s.older.is_some() && !s.earlier.is_pending() {
            s.load_earlier();
            changed = true;
        }
    }
    if let Some(result) = s.earlier.take() {
        match result {
            Ok(page) => {
                if matches!(s.history_error, Some(HistoryNotice::EarlierFailed(_))) { s.history_error = None; }
                s.earlier_loaded(page, tx);
                s.media.history_changed();
                s.reconcile();
                s.prefetch_history();
            }
            Err(error @ HistoryError::ThreadAccessLost) => {
                s.clear_thread_history();
                s.history_error = Some(HistoryNotice::Failed(error.message()));
                tx.instant();
            }
            Err(error) => {
                s.chat_find.stop_search();
                // A retry may ask for the same cursor again.
                s.earlier.cancel();
                if !matches!(s.history_error, Some(HistoryNotice::Retrying | HistoryNotice::Reconnecting)) {
                    s.history_error = Some(HistoryNotice::EarlierFailed(format!("Couldn’t load earlier messages. {}", error.message())));
                }
                if let Some(UnreadVisit::Waiting { lookback, .. }) = &mut s.unread_visit { *lookback = 0; }
            }
        }
        unread_inputs_changed = true;
        changed = true;
    }
    let loading_earlier_activity = s.worker_log.before.is_some();
    let activity_seam = s.worker_log.before.as_ref().and_then(|cursor| s.worker_log.segments.iter()
        .find(|segment| segment.older.as_ref() == Some(cursor))?.rows.first())
        .filter(|row| row.worker_activity.is_some()).and_then(|row| row.id.clone());
    let activity_result = {
        let row = s.transcript_row.borrow();
        let reading = row.as_ref().filter(|_| s.away_from_latest)
            .and_then(|(key, _)| key.strip_prefix("entry/"));
        let expanded = &s.expanded_messages;
        s.worker_log.poll(|message| workspace_view::message_row_id(message).is_some_and(|id|
            reading == Some(id) || expanded.iter().any(|key| key
                .strip_prefix(workspace_view::WORKER_ACTIVITY_DISCLOSURE_PREFIX)
                .and_then(|key| key.strip_prefix("entry/")) == Some(id))))
    };
    if let Some(result) = activity_result {
        if let Some(seam) = activity_seam { s.worker_page_seams.insert(seam); }
        if s.transcript_opening.is_none()
            && (s.away_from_latest || loading_earlier_activity)
            && let Some((row, _)) = s.transcript_row.borrow().as_ref()
        {
            tx.keep_on_screen(row.as_str());
            tx.keep_on_screen(reply_body_key(row));
        }
        if let Err(error @ HistoryError::ThreadAccessLost) = result {
            s.clear_thread_history();
            s.history_error = Some(HistoryNotice::Failed(error.message()));
            tx.instant();
        }
        changed = true;
    }
    if let Some(detail) = s.worker_log.poll_detail() {
        match detail {
            Ok(updated) => {
                if updated && s.away_from_latest && let Some((row, _)) = s.transcript_row.borrow().as_ref() {
                    tx.keep_on_screen(row.as_str());
                }
                changed |= updated;
            }
            Err(error) => {
                s.clear_thread_history();
                s.history_error = Some(HistoryNotice::Failed(error.message()));
                tx.instant();
                changed = true;
            }
        }
    }
    if let Some((owner, mark)) = s.loading_mark.take() {
        s.cache_mark(owner, mark);
        s.load_next_mark();
        changed = true;
    }
    changed |= workspace_view::project_model_poll(s);
    changed |= workspace_view::composer_stash::poll(s);
    changed |= workspace_view::recovery::poll(s);
    changed |= workspace_view::turn_control::poll(s, now);
    if let Some(result) = s.worker_action.take() {
        let target = s.worker_target.as_ref();
        s.checkout_waits.retain(|wait| Some(wait) != target);
        match result {
            Ok((_, host::WorkerControl::Waiting)) => {
                if let Some(target) = target { s.checkout_waits.push_back(target.clone()); }
                s.next_checkout = now + 2.;
            }
            Ok((page, host::WorkerControl::Accepted)) => {
                if let Some(page) = page { s.open(page); }
                s.refresh_catalog();
            }
            Err(err) => {
                let project = target.and_then(|(_, thread, _)| s.catalog.project_bots.iter()
                    .find(|p| p.workers.iter().any(|w| &w.thread_id == thread)));
                let reason = if err.contains("on hold") { "This request is on hold." }
                    else if err.contains("pending decision") { "Answer the pending request first." }
                    else if err.contains("another run") || err.contains("completed") { "The run changed. Refreshing its status." }
                    else if err.contains("unavailable") { "The worker is unavailable. Try again shortly." }
                    else { "Couldn’t update this worker. Check the thread." };
                s.worker_notice = Some(WorkerNotice {
                    text: project.map_or_else(|| reason.to_owned(), |p| format!("{} · {reason}", p.name)),
                    expires: now + 7., request: None,
                });
                s.refresh_catalog();
            }
        }
        changed = true;
    }
    if !s.checkout_waits.is_empty() {
        tx.wake_after(Duration::from_secs(1));
        if now >= s.next_checkout && !s.worker_action.is_pending() && s.catalog_error.is_none()
            && s.catalog.activity_workers_current != Some(false) {
            s.checkout_waits.retain(|(env, thread, run)| s.can_operate
                && s.catalog.environment_id.as_ref() == Some(env)
                && s.catalog.project_bots.iter().flat_map(|p| &p.workers).any(|w|
                    w.thread_id == *thread && w.run.exact_run_id() == Some(run.as_str()) && w.run.paused));
            if let Some((env, thread, run)) = s.checkout_waits.front().cloned() {
                s.control_worker_thread("resume", env, thread, run);
            }
            changed = true;
        }
    }
    if !s.embedded && s.catalog_loaded && s.history_loaded && s.catalog_error.is_none()
        && s.surfaces.scopes().can_read && !s.catalog.project_bots.is_empty()
    {
        s.changes_menu.prewarm(&s.host, s.wake.as_ref());
    }
    changed |= s.changes_menu.poll();
    changed |= s.add_project.poll();
    changed |= s.terminals_menu.poll(s.work_area_state.client(), s.wake.as_ref(), !s.embedded);
    changed |= s.surfaces.poll(now);
    if let Some(decision) = s.surfaces.review_update_decision.take() {
        s.review_host_update_decision(decision);
        changed = true;
    }
    if s.surfaces.take_pending_quit() || desktop_surfaces::hosting::relaunch_requested() {
        tx.quit();
        return true;
    }
    let decisions_changed = s.decisions.poll(&s.catalog);
    changed |= decisions_changed;
    if decisions_changed && !s.embedded {
        let mut pending = Vec::new();
        for p in &s.catalog.project_bots {
            for w in &p.workers {
                let Some(card) = s.decisions.pending_for_thread(&w.thread_id) else { continue };
                pending.push(card.id.clone());
                if !s.seen_requests.contains(&card.id) && s.worker_notice.as_ref().is_none_or(|n| n.request.is_some()) {
                    s.worker_notice = Some(WorkerNotice {
                        text: format!("{} · {}", p.name, card.badge_label()), expires: now + 8.,
                        request: Some((card.id.clone(), Page::Worker { project: p.id.clone(), thread: w.thread_id.clone() })),
                    });
                }
            }
        }
        s.seen_requests = pending;
    }
    if let Some(notice) = &s.worker_notice {
        if now >= notice.expires || notice.request.as_ref().is_some_and(|(id, _)| !s.seen_requests.contains(id)) {
            s.worker_notice = None;
            changed = true;
        } else { tx.wake_after(Duration::from_secs_f64(notice.expires - now)); }
    }
    if let Some(target) = &s.update_decision_focus {
        if !matches!(s.target(), History::Thread(thread) | History::OwnedWorker { thread, .. }
            if thread == target.thread_id)
        {
            s.update_decision_focus = None;
        } else if let Some(card) = s.decisions.items.iter().find(|card|
            card.target.environment_id.as_ref() == Some(&target.environment_id)
            && card.target.thread_id.as_ref() == Some(&target.thread_id)
            && card.target.request_id == target.request_id)
        {
            s.decisions.focus_decision(&card.id.clone());
            s.update_decision_focus = None;
            changed = true;
        }
    }
    changed |= s.work_area_state.poll(&s.catalog, s.work_area);
    if s.can_chat && s.history_loaded && s.catalog_error.is_none() {
        let scope = s.target();
        changed |= s.context_meter.poll(scope, s.messages.last(), &s.host, s.wake.as_ref());
    } else {
        changed |= s.context_meter.clear();
    }
    if s.work_area && matches!(s.work_area_state.active_tab().map(|t| &t.kind), Some(work_area::WorkTabKind::Context(_))) {
        let target = s.target();
        let last = s.messages.last();
        changed |= s.work_area_state.poll_context(
            target, last.and_then(|m| m.id.as_deref()), last.is_some_and(|m| m.streaming),
            s.context_meter.reading,
        );
    }
    if let Some(page) = s.work_area_state.return_to_chat.take() {
        s.open(page);
        s.close_work_area();
        changed = true;
    }
    if s.work_area_state.take_close_request() {
        s.close_work_area();
        changed = true;
    }
    changed |= s.poll_work_area_reveal(now, tx);
    changed |= s.rail_reveal.poll(s.rail_hidden, now, tx);
    if let Some(reference) = s.work_area_state.take_reference() {
        // Workers have no composer. Keep references editable in their owning conversation.
        if let Page::Worker { project, .. } = &s.page {
            s.open(Page::Project(project.clone()));
        } else if matches!(s.page, Page::WorkerReference { .. }) {
            s.open(Page::Main);
        }
        let references = s.references.entry(s.page.clone()).or_default();
        if !references.contains(&reference) { references.push(reference); }
        if s.work_area_state.bench.overlay() && !s.narrow.get() {
            s.work_area_state.mini_chat.open = true;
        } else if s.narrow.get() {
            s.close_work_area();
        }
        tx.focus_when_shown("message", false);
        changed = true;
    }
    if let Some(image) = s.work_area_state.take_simulator_capture() {
        if s.accepts_attachments() {
            let page = s.page.clone();
            s.attachment_note = s.attachments.add_simulator_capture(page.clone(), image, &s.host, s.wake.as_ref())
                .map(|note| (page, note));
            if s.work_area_state.bench.overlay() && !s.narrow.get() {
                s.work_area_state.mini_chat.open = true;
            } else if s.narrow.get() {
                s.close_work_area();
            }
            tx.focus_when_shown("message", false);
        } else if s.can_chat {
            s.open(Page::Main);
            s.attachment_note = s.attachments.add_simulator_capture(Page::Main, image, &s.host, s.wake.as_ref())
                .map(|note| (Page::Main, note));
            tx.focus_when_shown("message", false);
        }
        changed = true;
    }
    if let Some(url) = s.work_area_state.take_open_url() {
        s.browser.new_tab(&url);
        if url == browser::HOME {
            s.browser.focus_start(tx);
        }
        changed = true;
    }
    if let Some(worker) = s.work_area_state.take_worker() {
        s.open_worker_reference(worker);
        changed = true;
    }
    let browser_chrome = s.work_area && s.window_actions.visible;
    let (mut browser_changed, native_backlog) = s.browser.poll_native_events(s.wake.as_ref());
    // Process native takeover and navigation before acting on device requests.
    if !native_backlog {
        browser_changed |= s.browser.poll_device_browser(s.window_actions.visible);
    }
    if s.work_area && s.window_actions.visible && let Some(artifact) = s.work_area_state.take_project_artifact() {
        s.browser.open_project_artifact(artifact.title, artifact.html);
        s.work_area_state.show_browser();
        changed = true;
    }
    if s.window_actions.visible && s.browser.take_device_reveal() {
        if !s.work_area { s.open_work_area(); }
        s.work_area_state.show_browser();
        changed = true;
    }
    changed |= work_window::poll(s, now, tx);
    if !s.stash.open && !s.surfaces.composer_model_open {
        s.browser.popover(None);
    }
    if !s.changes_menu.open && !s.terminals_menu.open {
        s.browser.chrome_popup(None);
    }
    let browser_visible = s.browser_route_visible();
    s.browser.set_annotation_target(s.accepts_attachments().then(|| s.page.clone()));
    browser_changed |= s.browser.retain_visual(&s.page);
    browser_changed |= s.browser.pump(browser_visible, s.wake.as_ref());
    changed |= s.browser.release_composer_focus(tx);
    let address = s.browser.tabs.get(s.browser.active)
        .filter(|_| browser_visible && s.accepts_attachments())
        .map(|tab| tab.url.as_str()).unwrap_or_default();
    s.browser.office_tab = s.browser.tabs.get(s.browser.active)
        .filter(|tab| s.work_area_state.native_document(&tab.url)).map(|tab| tab.id);
    if let Some((page, result)) = s.work_area_state.document_selection(address, &s.page) {
        match result {
            Ok(text) if s.page == page => {
                let prefix = if s.editor.text.trim().is_empty() { "" } else { "\n\n" };
                s.editor.set_caret(s.editor.text.len());
                s.editor.insert(&format!("{prefix}{text}\n"));
                if s.work_area_state.bench.overlay() && !s.narrow.get() {
                    s.work_area_state.mini_chat.open = true;
                } else if s.narrow.get() {
                    s.close_work_area();
                }
                tx.focus_when_shown("message", false);
            }
            Ok(text) => {
                let draft = s.drafts.entry(page).or_default();
                let prefix = if draft.text.trim().is_empty() { "" } else { "\n\n" };
                draft.set_caret(draft.text.len());
                draft.insert(&format!("{prefix}{text}"));
            }
            Err(message) => s.attachment_note = Some((page, message)),
        }
        changed = true;
    }
    if let Some((capture, bytes)) = s.browser.take_annotation_image() {
        let page = capture.target.clone();
        let note = s.attachments.add_annotation(page.clone(), bytes, &capture.context, &s.host, s.wake.as_ref());
        let finished = note.is_none() && s.browser.finish_annotation(&capture);
        s.attachment_note = note.map(|note| (page.clone(), note));
        if s.page == page && (finished || !browser_engine::chromium_requested()) {
            if s.work_area_state.bench.overlay() && !s.narrow.get() {
                s.work_area_state.mini_chat.open = true;
            } else if s.narrow.get() {
                s.close_work_area();
            }
            tx.focus_when_shown("message", false);
        }
        changed = true;
    }
    s.browser.sync_auxiliary(tx);
    if browser_visible {
        changed |= s.browser.take_shortcut(tx);
        if let Some(ev) = s.browser.take_workspace_shortcut() {
            changed |= on_key(s, &ev, tx);
        }
        if let Some(forward) = s.browser.take_cycle()
            && work_area::cycle(&mut s.work_area_state, &mut s.browser, forward) {
                changed = true;
                if let Some(key) = work_area::active_strip_key(&s.work_area_state, &s.browser) {
                    tx.scroll_into_view_in("work-area-strip", key);
                }
                if s.work_area_state.is_browser_visible() { s.browser.focus_selected_page(tx); }
            }
    }
    #[cfg(not(target_os = "ios"))]
    { changed |= workspace_view::composer_dictation::poll(s, tx); }
    changed |= s.attachments.poll(&s.host);
    changed |= workspace_view::chat_media::poll(s);
    changed |= workspace_view::document_preview::poll(s, tx);
    if changed || s.media.check_due() { changed |= workspace_view::chat_media::load_visible(s); }
    changed |= browser_chrome && browser_changed;
    changed |= s.release_held();
    let outcomes = s.outbox.poll(&s.host, s.wake.as_ref());
    for outcome in outcomes {
        if outcome.ok && outcome.page == Page::Main && let Some(timer) = &s.chat_timing {
            timer.acknowledged(&outcome.id);
        }
        if let Some(send) = s.send_started.get_mut(&outcome.page)
            && send.id == outcome.id {
            if outcome.ok {
                send.at = std::time::Instant::now();
            } else if outcome.page != Page::Main && send.last_receipt.is_none() && s.outbox.entries(&outcome.page).iter()
                .any(|entry| entry.id == outcome.id && entry.is_failed()) {
                s.send_started.remove(&outcome.page);
            }
        }
        if outcome.ok {
            // The host has the message: read that page's run state now and briefly often, so
            // Working shows as soon as the run is confirmed rather than on the next 5s read.
            s.activity.watch_startup(outcome.page.clone(), now);
            let project_echo_visible = s.project_history_live()
                && s.older_messages.iter().chain(&s.messages).any(|message| {
                    message.is_own_message() && message.delivery_id.as_ref() == Some(&outcome.id)
                });
            if outcome.page == s.page && !project_echo_visible {
                s.load();
            }
        }
        changed = true;
    }
    let startup_working = s.activity.startup_page().is_some_and(|page| {
        activity::active_thread_working(page, &s.catalog, &s.decisions, s.activity.coordinator_session())
    });
    if startup_working && let Some(page @ Page::Main) = s.activity.startup_page()
        && let Some(send) = s.send_started.get_mut(page)
        && s.activity.coordinator_session().is_some_and(|session| session.active_run_id.is_some() &&
            session.active_work_id.as_ref() == Some(&send.id)) {
        send.run_seen = true;
    }
    if let Some(send) = s.send_started.get_mut(&Page::Main)
        && s.activity.coordinator_session().is_some_and(|session| session.active_work_id.as_ref() == Some(&send.id)) {
        send.work_seen = true;
    }
    if let Some(page) = s.activity.startup_read_due(now, startup_working) {
        match page {
            Page::Main => s.activity.refresh_coordinator_if_idle(&s.host),
            Page::Project(_) | Page::ProjectThread { .. } | Page::Persona { .. } | Page::Worker { .. } | Page::WorkerReference { .. } => {
                if !s.refresh.is_pending() {
                    s.refresh_catalog();
                }
            }
        }
        s.decisions.refresh_if_idle();
    }
    let follow_chat = s.window_actions.visible && s.phone_host.as_ref().is_none_or(|host| (host.visible)())
        && s.catalog.ordered_chat_delivery;
    let main_visible = s.page == Page::Main && workspace_view::conversation_shown(s);
    let target = s.target();
    if follow_chat {
        let viewed = s.viewed_provider_thread(&target);
        if s.chat_updates.as_ref().is_none_or(|updates| updates.live_main != main_visible
            || updates.viewed_thread.as_deref() != viewed)
            && let Some(wake) = &s.wake {
            s.chat_updates = host::chat_updates::ChatUpdates::for_chat(s.host.clone(), wake.clone(), main_visible, viewed);
        }
    } else {
        s.chat_updates = None;
    }
    if !follow_chat || !workspace_view::conversation_shown(s)
        || s.thread_updates.as_ref().is_some_and(|(scope, _)| scope != &target) {
        s.thread_updates = None;
    }
    let worker_first_window_visible = !matches!(target, History::OwnedWorker { .. })
        || (s.history_loaded && !s.worker_history_cached
            && s.transcript_opening.as_ref().is_none_or(|opening| opening.previewed));
    if follow_chat && worker_first_window_visible && s.thread_updates.is_none() && workspace_view::conversation_shown(s)
        && let Some(wake) = &s.wake {
        let scope = match &target {
            History::Thread(thread) => Some((thread, None, true, false)),
            History::OwnedWorker { thread, .. } => Some((thread, None, false, true)),
            History::WorkerReference(thread, environment) => Some((thread, environment.clone(), false, false)),
            _ => None,
        };
        if let Some((thread, environment, project, messages_first)) = scope
            && let Some(updates) = host::chat_updates::ChatUpdates::for_thread(s.host.clone(), wake.clone(), thread.clone(), environment, project, messages_first) {
            s.thread_updates = Some((target, updates));
        }
    }
    let scoped_history_live = s.history_loaded && s.scoped_history_live();
    if let Some(updates) = &s.chat_updates {
        if !main_visible {
            updates.take(MAIN);
        } else if now >= s.next_main_chat_update && !s.history_pending() && updates.take(MAIN) {
            s.next_main_chat_update = now + if updates.flowing() { LIVE_MAIN_CHAT_REFRESH_SECONDS } else { MAIN_CHAT_REFRESH_SECONDS };
            s.load();
        }
    }
    if now >= s.next_chat_update && let Some(updates) = &s.chat_updates {
        let coordinator_idle = !s.activity.coordinator_read_pending();
        let activity_changed = coordinator_idle && updates.take(ACTIVITY);
        let main_status = coordinator_idle && updates.take(MAIN_STATUS);
        if activity_changed || main_status {
            s.activity.refresh_coordinator_if_idle(&s.host);
        }
        if activity_changed {
            s.decisions.refresh_if_idle();
        }
        let threads = if s.history_pending() {
            false
        } else {
            // A sidebar/catalog read must not delay a message in the open thread.
            let scoped = s.thread_updates.as_ref().is_some_and(|(_, feed)| feed.take(THREADS));
            let global_threads = updates.take(THREADS);
            scoped || (global_threads && !scoped_history_live)
        };
        let projects = !s.refresh.is_pending() && updates.take(PROJECTS);
        if activity_changed && (s.flight_activity_shown() || s.page == Page::Main) {
            in_flight::changed(s);
        }
        if main_status || threads || projects {
            if threads && s.page != Page::Main && workspace_view::conversation_shown(s)
                && matches!(s.target(), History::Thread(_) | History::OwnedWorker { .. } | History::WorkerReference(..)) {
                s.load();
            }
            if projects { s.refresh_catalog(); }
            s.next_chat_update = now + 0.25;
        }
    }
    if s.reply_changed && !s.history_pending() {
        s.reply_changed = false;
        s.load();
    }
    let history_retry_at = s.history_retry.as_ref()
        .filter(|_| s.window_actions.visible && workspace_view::conversation_shown(s))
        .map(|retry| retry.at);
    if history_retry_at.is_some_and(|at| now >= at) && !s.history_pending() {
        s.load();
    }
    let activity_ready = matches!(s.page, Page::Worker { .. }) && s.window_actions.visible
        && s.history_loaded && !s.worker_history_cached
        && workspace_view::worker_transcript_shown(s) && s.history_error.is_none();
    if activity_ready && !s.worker_log.initialized && !s.worker_log.pending()
        && let Page::Worker { thread, .. } = &s.page {
        s.worker_log.load(&s.host, thread, None, s.wake.clone());
        s.worker_log.next_refresh = now + 2.;
        changed = true;
    }
    let activity_visible = activity_ready && s.transcript_opening.is_none();
    let mut live_activity = false;
    if activity_visible && let Page::Worker { thread, .. } = &s.page {
        let running = matches!(s.worker_response_status(), Some("Working" | "Starting" | "Waiting"));
        let active_detail = s.worker_log.update_details(&s.host, thread, &s.messages, &s.older_messages, now, s.wake.clone());
        live_activity = running || s.worker_log.running || active_detail;
        if live_activity && s.worker_log.initialized && !s.worker_log.pending()
            && (s.worker_log.before.is_none() || s.worker_log.error.is_none())
            && now >= s.worker_log.next_refresh
        {
            s.worker_log.running = running;
            s.worker_log.next_refresh = now + if s.worker_log.error.is_some() { 5. } else { 2. };
            s.worker_log.load(&s.host, thread, None, s.wake.clone());
        }
    }
    if now >= s.next_read {
        if !s.refresh.is_pending() {
            s.refresh_catalog();
        }
        // The scoped feed checks access on heartbeats and signals gaps. A competing
        // history read can suppress new text until that slower read finishes.
        if !s.history_pending() && !scoped_history_live {
            s.load();
        }
        s.decisions.refresh_if_idle();
        s.activity.refresh_coordinator_if_idle(&s.host);
        s.next_read = now + if quiet_with_live_feed(s) { QUIET_FEED_READ_SECONDS } else { 5.0 };
    }
    let recent = s.send_started.get(&s.page);
    let waiting_for_reply = recent.is_some_and(|send| {
        if send.last_receipt.is_some() {
            return send.at.elapsed() < Duration::from_secs(4);
        }
        s.thread_starting() || (send.run_seen && s.messages.last()
            .is_some_and(|m| m.is_own_message() && m.id.as_ref() == Some(&send.id)))
    });
    let thread_reply_streaming = matches!(s.page, Page::Project(_) | Page::ProjectThread { .. } | Page::Worker { .. })
        && s.messages.iter().rev().find(|message| message.role == "assistant")
            .is_some_and(|message| message.streaming);
    let worker_running = matches!(s.worker_response_status(), Some("Starting" | "Working"));
    let watch_reply = s.window_actions.visible && workspace_view::conversation_shown(s)
        && !scoped_history_live && (waiting_for_reply || thread_reply_streaming || worker_running);
    let reply_interval = if recent.is_some_and(|send| send.at.elapsed().as_secs() < 4) { 0.65 } else { 2.0 };
    if watch_reply && now >= s.next_history_read && !s.history_pending() {
        s.load();
        s.next_history_read = now + reply_interval;
    }
    changed |= s.clear_live_unread_if_active();
    if s.transcript_opening.as_ref().is_some_and(|opening| opening.check_unread) {
        s.capture_unread_visit();
    }
    if unread_inputs_changed || s.transcript_opening.is_some() {
        changed |= s.place_unread_divider();
    }
    let landed = s.land_transcript(tx);
    if let Some(opening) = &mut s.transcript_opening
        && let Some(deadline) = opening.loading_after {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            opening.loading_after = None;
            changed = true;
        } else {
            tx.wake_after(remaining);
        }
    }
    changed |= landed;
    if landed || (unread_inputs_changed && changed) {
        tx.wake_after(Duration::from_millis(16));
    } else if !unread_inputs_changed {
        changed |= s.mark_visible_reply_read();
    }
    if landed {
        s.prefetch_history();
    }
    s.warm_recent_project();
    let expanded_worker = (!s.rail_hidden)
        .then_some(s.preview_event.as_deref()).flatten();
    let selected = expanded_worker.filter(|_| s.window_actions.visible && s.catalog_error.is_none())
        .and_then(|key| s.catalog.project_bots.iter().flat_map(|p| &p.workers)
            .find(|w| w.thread_id == key));
    if let Some(worker) = selected.filter(|_| s.catalog.activity_workers_current != Some(false)) {
        changed |= s.feed_update.poll(worker, &s.host, now, s.wake.clone());
    } else {
        // Stop reading immediately, but retain the visible text during the closing slide.
        s.feed_update.read.cancel();
    }
    let ticking = s.catalog.project_bots.iter().any(|c| {
        let visible = s.flight_activity_shown() || match &s.page {
            Page::Project(id) | Page::ProjectThread { project: id, .. } | Page::Worker { project: id, .. } => id == &c.id,
            Page::Main | Page::Persona { .. } | Page::WorkerReference { .. } => false,
        };
        c.workers.iter().any(|w| {
            w.run.timing.as_ref().is_some_and(host::Timing::is_live)
                && (visible || expanded_worker.is_some_and(|key| key == w.thread_id))
        })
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
    let orb_motion = s.surfaces.motion_enabled();
    #[cfg(feature = "blood-orb")]
    let settled = s.orb.sidebar_settled();
    let orb_wake = s.orb.poll(now, &evidence, orb_motion, tx.scale());
    // Pixel updates normally skip layout. The wet seam changes size once.
    #[cfg(feature = "blood-orb")]
    if settled != s.orb.sidebar_settled() {
        changed = true;
    }
    let mut next_wake = Duration::from_secs(if ticking { 1 } else { 5 });
    if main_visible && let Some(updates) = &s.chat_updates {
        changed |= updates.overlay(&mut s.messages, false);
    }
    let (reveal_changed, reveal_wake) = poll_stream_reveal(s, now);
    changed |= reveal_changed;
    if let Some(d) = reveal_wake {
        next_wake = next_wake.min(d);
    }
    if let Some(opening) = &s.transcript_opening && s.history_loaded && s.transcript_shown() {
        next_wake = next_wake.min(opening.expires.saturating_duration_since(std::time::Instant::now()));
    }
    if main_visible && !s.history_pending() &&
        s.chat_updates.as_ref().is_some_and(|updates| updates.pending(MAIN)) {
        next_wake = next_wake.min(Duration::from_secs_f64((s.next_main_chat_update - now).max(0.)));
    }
    if s.chat_updates.as_ref().is_some_and(|updates| updates.pending(ACTIVITY | MAIN_STATUS | PROJECTS | THREADS))
        || s.thread_updates.as_ref().is_some_and(|(_, updates)| updates.pending(THREADS)) {
        next_wake = next_wake.min(Duration::from_millis(250));
    }
    if let Some(at) = history_retry_at && !s.history_pending() {
        next_wake = next_wake.min(Duration::from_secs_f64((at - now).max(0.)));
    }
    if watch_reply { next_wake = next_wake.min(Duration::from_secs_f64(reply_interval)); }
    if live_activity { next_wake = next_wake.min(Duration::from_secs(1)); }
    if s.surfaces.is_client_update_downloading() {
        next_wake = next_wake.min(Duration::from_millis(150));
    }
    if let Some(d) = orb_wake {
        next_wake = next_wake.min(d);
    }
    if workspace_view::review::tick_badges(s, now) {
        changed = true;
        next_wake = next_wake.min(Duration::from_millis(16));
    }
    if let Some(d) = activity_wake {
        next_wake = next_wake.min(d);
    }
    if let Some(d) = s.activity.startup_wake(now) {
        next_wake = next_wake.min(d);
    }
    if let Some(d) = in_flight::wake(s, now) {
        next_wake = next_wake.min(d);
    }
    let work_area_seen = s.window_actions.visible && s.work_area;
    let new_tab = work_area_seen && s.work_area_state.is_browser_visible() && s.browser.start_page_shown();
    let project = work_area_seen && s.work_area_state.is_project_visible();
    let wall_now = std::time::Instant::now();
    let inset_seen = s.window_actions.visible && workspace_view::conversation_shown(s)
        && s.phone_host.as_ref().is_none_or(|host| (host.visible)())
        && !(s.narrow.get() && (s.sidebar || s.show_team))
        && matches!(&s.page, Page::Project(id) if s.catalog.project_bots.iter().any(|bot|
            &bot.id == id && s.work_area_state.inset_pull_project().is_some_and(|(_, project)|
                bot.project_id.as_deref() == Some(project.project_id.as_str()))));
    if let Some(d) = s.browser.device_wake() {
        next_wake = next_wake.min(d);
    }
    if let Some(d) = s.work_area_state.refresh_visible_pulls(inset_seen, project, wall_now) {
        next_wake = next_wake.min(d);
    }
    if let Some(d) = s.work_area_state.refresh_live_pages(new_tab, project, wall_now) {
        next_wake = next_wake.min(d);
    }
    if s.surfaces.is_waiting_for_pairing() {
        next_wake = next_wake.min(Duration::from_secs(1));
    }
    if !s.embedded && !s.rail_hidden {
        let cache = s.startup_cache.as_ref().zip(s.catalog.environment_id.as_deref());
        changed |= s.insights.poll(&s.host, now, s.wake.clone(), &mut s.surfaces, cache);
        if let Some(delay) = s.insights.refresh_after(now) {
            next_wake = next_wake.min(delay);
        }
    }
    tx.wake_after(next_wake);
    changed
}
/// Advances streamed text on the conversation on screen.
fn poll_stream_reveal(s: &mut State, now: f64) -> (bool, Option<Duration>) {
    use stream_reveal::Part;
    let motion = s.surfaces.motion_enabled() && s.window_actions.visible;
    let scope = workspace_view::conversation_shown(s).then(|| format!("{:?}", s.page));
    // Only the newest replies can still be arriving.
    let tail = s.messages.len().saturating_sub(6);
    let parts = s.messages[tail..].iter()
        .filter(|message| message.role != "user" && !message.is_own_message())
        .filter_map(|message| Some(Part { key: message.id.as_deref()?, text: &message.text, live: message.streaming }));
    s.stream_reveal.poll(scope.as_deref(), parts, motion, now)
}

fn setup_workspace(s: &mut State, w: rune::Waker) {
    s.project_model_save.set_waker(w.clone());
    s.history.set_waker(w.clone());
    s.loading_mark.set_waker(w.clone());
    s.earlier.set_waker(w.clone());
    // A new pairing has no unread boundary to locate. Let Main land on fresh
    // history while the live catalog still seeds the initial receipts.
    let first_paired_open = s.page == Page::Main && s.host.read_receipt_identity.is_some()
        && !s.read_receipts_initialized && s.read_receipts.is_empty()
        && s.read_receipt_store.as_ref().is_some_and(|store| store.is_missing());
    s.transcript_opening = Some(TranscriptOpening::new(None, !first_paired_open));
    s.refresh_catalog();
    s.load();
    s.surfaces.set_waker(w.clone());
    s.surfaces.startup_load();
    s.attention.set_waker(w.clone());
    s.decisions.set_waker(w.clone());
    s.decisions.refresh();
    s.activity.set_waker(w.clone());
    s.activity.refresh_coordinator_if_idle(&s.host);
    s.work_area_state.set_waker(w.clone());
    if s.window_actions.enabled {
        work_window::update_context(s);
        s.window_actions.set_waker(w);
        if let Some(hosting) = s.window_actions.hosting {
            s.browser.start_device_browser(s.host.clone(), hosting, s.wake.clone());
        }
    }
}
#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
struct ChromiumCompositor(std::rc::Rc<std::cell::Cell<Option<f64>>>);

#[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
impl rune::Compositor<State> for ChromiumCompositor {
    fn render(&mut self, frame: &mut rune::Frame<'_, State>) {
        performance::draw(frame.rt.state.browser.pages().0.len());
        frame.rt.state.browser.connect_frames(self.0.get(), || frame.rt.surface_waker());
        frame.rt.state.browser.present_drawn_frame(frame.rt.input_scale());
        frame.draw_ui();
    }

    fn draws_own(&self) -> bool { false }
}

struct WorkspaceAccess {
    can_chat: bool,
    can_operate: bool,
    desktop_navigation: bool,
    hosting_here: bool,
}

fn workspace(
    host: Host,
    client: desktop_surfaces::DesktopClient,
    work_area_client: work_area_client::WorkAreaClient,
    can_answer: bool,
    phone_host: Option<PhoneHost>,
    WorkspaceAccess { can_chat, can_operate, desktop_navigation, hosting_here }: WorkspaceAccess,
    startup: Option<local_startup::Startup>,
) -> App<State> {
    let embedded = phone_host.is_some();
    let spec = AppSpec {
        fonts: APP_FONTS,
        families: if embedded { ("Inter", "OpenMono") } else { device_families() },
        setup: Some(|s: &mut State, wake| {
            s.wake = Some(wake.clone());
            if let Some(startup) = &s.local_startup {
                startup.set_waker(wake);
            } else {
                setup_workspace(s, wake);
            }
        }),
        poll: Some(poll),
        on_key: Some(on_key),
        ..AppSpec::new(
            main_chat_name(),
            (960., 680.),
            || unreachable!(),
            view,
        )
    };
    let app = App::new(spec).init(move || {
        let visit_storage = project_visits::ProjectVisits::for_host(&host.project_visit_identity());
        let cache = startup_cache::StartupCache::for_host(&host.cache_identity);
        let receipts = (!embedded).then(|| startup_cache::ReadReceiptStore::for_host(
            host.read_receipt_identity.as_deref().unwrap_or(&host.cache_identity),
        )).flatten();
        let mut state = State::new(host, client, embedded, can_chat);
        state.read_receipt_store = receipts;
        state.local_startup = startup;
        state.phone_host = phone_host;
        if let Some(storage) = visit_storage {
            state.visits = storage.read();
            state.visit_storage = Some(storage);
        }
        if let Some(cache) = cache {
            state.restore_startup_cache(cache);
        } else {
            state.restore_read_receipts(false);
        }
        state.work_area_state.set_client(work_area_client);
        state.decisions.can_answer = can_answer;
        state.can_operate = can_operate;
        // Paired iPhone sheets enter the requested surface before the first frame.
        match state.phone_host.as_ref().map(|phone| phone.initial_page) {
            Some(2) => state.open_review(),
            Some(page @ 3..=6) => {
                use desktop_surfaces::{DesktopSurface, SettingsTab};
                state.open_surface(DesktopSurface::Settings);
                state.surfaces.select_settings_tab(match page {
                    3 => SettingsTab::Providers,
                    4 => SettingsTab::Apps,
                    5 => SettingsTab::HostDevices,
                    _ => SettingsTab::Projects,
                });
            }
            _ => {}
        }
        state.desktop_navigation = desktop_navigation;
        state.window_actions.enabled = !embedded && can_chat;
        state.surfaces.hosting_here = hosting_here;
        state.window_actions.hosting = state.surfaces.scopes().can_control_browser.then_some(hosting_here);
        state
    })
    // The Work area's web views attach to the native window and must leave before it does.
    .on_window(browser::attach_window)
    .on_window_released(browser::detach_window)
    .on_focus(|s, focused, tx| { s.window_focused = focused; s.orb.set_focused(focused, tx); tx.request_poll(); })
    .on_visibility(|s, visible, tx| {
        s.window_actions.visible = visible;
        if s.local_startup.is_none() {
            work_window::update_context(s);
        }
        s.orb.set_visible(visible, tx);
        s.activity.set_visible(visible, tx);
        if visible { tx.request_poll(); }
    });
    if embedded {
        return app;
    }
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    let app = if browser_engine::chromium_requested() {
        let mut fetch = Some(browser_engine::chromium::prefetch);
        let refresh = std::rc::Rc::new(std::cell::Cell::new(None));
        app.compositor(ChromiumCompositor(refresh.clone()))
        .on_frame_encoded(move |frame| {
            if let Some(hz) = frame.refresh_hz() { refresh.set(Some(hz)); }
        })
        .on_frame_drawn(move |_| {
            if let Some(start) = fetch.take() {
                start();
            }
        })
    } else {
        app
    };
    #[cfg(target_os = "macos")]
    let app = if browser_engine::chromium_requested() {
        app
    } else {
        app.on_frame_drawn(|rt| rt.state.browser.present_drawn_frame(rt.input_scale()))
    };
    #[cfg(target_os = "macos")]
    let app = app
        .menu_item(rune::MenuItem::new("Settings…", |s: &mut State, _| {
            if s.local_startup.is_none() {
                s.open_surface(desktop_surfaces::DesktopSurface::Settings);
            }
        }).id("tot-settings").key_equivalent("cmd+comma".parse().expect("Settings shortcut")))
        .menu_item(rune::MenuItem::new("Check for Updates…", |s: &mut State, _| {
            if s.local_startup.is_none() {
                s.prepare_settings();
                s.surfaces.open_desktop_updates();
            }
        }).id("tot-check-updates").after("tot-settings"));
    app.titlebar(workspace_view::desktop_titlebar())
}
impl State {
    fn new(host: Host, client: desktop_surfaces::DesktopClient, embedded: bool, can_chat: bool) -> Self {
        let (mark_width, mark_height, mark_rgba) =
            rune::image::png_rgba_bytes(include_bytes!("provider-antigravity.png"))
                .expect("bundled Antigravity mark");
        let decisions = decisions::DecisionState::new(host.clone(), false);
        let mut work_area_state =
            work_area::WorkAreaState::new(work_area_client::WorkAreaClient::unconfigured(), host.clone());
        work_area_state.can_stop_work = client.scopes().can_operate;
        work_area_state.can_reconcile_work = client.scopes().can_manage_work;
        Self {
            local_startup: None,
            host_quit: None,
            #[cfg(target_os = "linux")]
            host_tray: None,
            orb: orb::OrbController::new(),
            activity: activity::ActivityState::new(),
            last_system_dark: std::cell::Cell::new(true),
            antigravity: rune::Pixels::from_rgba(mark_width, mark_height, mark_rgba),
            marks: HashMap::new(),
            persona_marks: HashMap::new(),
            loading_mark: Latest::default(),
            read_receipts: HashMap::new(),
            read_receipt_store: None,
            read_receipts_initialized: false,
            unread_visit: None,
            window_focused: true,
            phone_host: None,
            next_history_read: 0.,
            chat_updates: None,
            thread_updates: None,
            dismissed_suggestions: Default::default(),
            next_chat_update: 0.,
            next_main_chat_update: 0.,
            reply_changed: false,
            startup_cache: None,
            fresh_marks: HashSet::new(),
            host,
            embedded,
            can_chat,
            can_operate: false,
            show_team: false,
            project_context: Default::default(),
            stream_reveal: Default::default(),
            expanded_snoozed: HashSet::new(),
            expanded_settled: HashSet::new(),
            page: Page::Main,
            catalog: Catalog::default(),
            catalog_loaded: false,
            catalog_received: std::time::Instant::now(),
            next_timer_tick: 0.,
            messages: vec![],
            older_messages: vec![],
            worker_earlier_conversation: None,
            worker_page_seams: HashSet::new(),
            older: None,
            earlier: Latest::default(),
            recent: VecDeque::new(),
            history_prefetch_remaining: 3,
            history_loaded: false,
            transcript_scroll: Default::default(),
            transcript_row: Default::default(),
            transcript_opening: None,
            transcript_windowed: None,
            chat_find: Default::default(),
            send_started: HashMap::new(),
            chat_timing: None,
            worker_title: String::new(),
            editor: TextEdit::new(""),
            previous_space: None,
            composer_commands: Default::default(),
            drafts: HashMap::new(),
            references: HashMap::new(),
            outbox: outbox::Outbox::default(),
            attachments: attachments::Drafts::default(),
            attachment_note: None,
            file_hover: None,
            sidebar: false,
            rail_hidden: false,
            narrow: std::cell::Cell::new(embedded),
            away_from_latest: false,
            finished_open: false,
            feed_update: Default::default(),
            feed_scroll: Default::default(),
            feed_return: Default::default(),
            activity_order: Default::default(),
            insights: Default::default(),
            preview_event: None,
            feed_menu: None,
            show_flight_inspector: false,
            show_personas: false,
            show_review: false,
            review: Default::default(),
            desktop_navigation: false,
            palette: Default::default(),
            visits: HashMap::new(),
            visit_storage: None,
            pins: project_pin::ProjectPinState::default(),
            changes_menu: Default::default(),
            add_project: Default::default(),
            terminals_menu: Default::default(),
            stash: Default::default(),
            recovery: Default::default(),
            turn_control: Default::default(),
            worker_action: Latest::default(),
            worker_target: None,
            checkout_waits: Default::default(),
            next_checkout: 0.,
            attention: Default::default(),
            project_model_save: Latest::default(),
            confirm_delete_worker: None,
            worker_notice: None,
            seen_requests: Vec::new(),
            media: Default::default(),
            reply_drafts: HashMap::new(),
            message_actions: None,
            refresh_epoch: 0,
            expanded_messages: HashSet::new(),
            catalog_error: None,
            history_error: None,
            history_retry: None,
            refresh: Default::default(),
            wake: None,
            history: Latest::default(),
            worker_history: Default::default(),
            worker_log: Default::default(),
            worker_history_cached: false,
            next_read: 5.,
            surfaces: desktop_surfaces::DesktopSurfacesState::new(client),
            decisions,
            update_decision_focus: None,
            work_area: false,
            work_area_state,
            rail_reveal: Default::default(),
            context_meter: Default::default(),
            browser: browser::Browser::new(),
            window_actions: Default::default(),
            #[cfg(not(target_os = "ios"))]
            dictation: Default::default(),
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
    workspace(Host::new(connection, None)?, client, work_area_client, can_answer, None, WorkspaceAccess {
            can_chat: true,
            can_operate: true,
            desktop_navigation: false,
            hosting_here: false,
        }, None).run();
    Ok(())
}

#[derive(serde::Deserialize)]
struct PairedConnection {
    #[serde(flatten)]
    connection: Connection,
    origin: Option<String>,
    scopes: Option<Vec<String>>,
    #[serde(rename = "localInstanceId")]
    local_instance_id: Option<String>,
    #[serde(rename = "deviceId")]
    device_id: Option<String>,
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
        let is_local = self.connection.access_token.is_empty();
        let read_receipt_identity = self.device_id
            .filter(|id| !is_local && !id.is_empty() && !self.connection.instance_id.is_empty())
            .map(|id| format!("paired:{}\n{id}", self.connection.instance_id));
        let mut host = Host::new(self.connection, self.origin.as_deref())?;
        host.read_receipt_identity = read_receipt_identity;
        if is_local && let Some(instance) = self.local_instance_id {
            host.cache_identity = format!("local:{instance}");
        }
        Ok((
            host,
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
    run_desktop(reader, false)
}

pub fn run_desktop(reader: impl std::io::Read, hosting_here: bool) -> Result<(), String> {
    run_desktop_window(reader, hosting_here, None, None)
}

/// Opens the desktop window immediately and connects only after the local host starts.
pub fn run_desktop_starting_host(
    reader: impl std::io::Read,
    start: impl Fn() -> Result<(), String> + Send + Sync + 'static,
    quit: impl Fn() -> Result<(), String> + Send + Sync + 'static,
) -> Result<(), String> {
    run_desktop_window(
        reader,
        true,
        Some(local_startup::Startup::new(start)),
        Some(std::sync::Arc::new(quit)),
    )
}

fn run_desktop_window(
    reader: impl std::io::Read,
    hosting_here: bool,
    mut startup: Option<local_startup::Startup>,
    quit: Option<std::sync::Arc<dyn Fn() -> Result<(), String> + Send + Sync>>,
) -> Result<(), String> {
    let record: PairedConnection =
        serde_json::from_reader(reader).map_err(|_| "Could not read the Tot host connection.")?;
    let navigation = record.desktop_navigation;
    let (host, client, work_area_client, can_answer, can_chat, can_operate) = record.host()?;
    if let Some(startup) = &mut startup {
        startup.start();
    }
    let app = workspace(host, client, work_area_client, can_answer, None, WorkspaceAccess { can_chat, can_operate, desktop_navigation: navigation, hosting_here }, startup);
    if hosting_here && !rune::is_headless() {
        run_hosting_window(app, quit)
    } else {
        app.try_run()
    }
}

/// On Linux, closing the window quits Tot and its host unless this device chose to keep it in a
/// tray that is really there to reopen it from.
#[cfg(target_os = "linux")]
fn on_host_close(s: &mut State, tx: &mut Tx) -> rune::CloseResponse {
    if s.surfaces.appearance.keeps_in_tray() && s.host_tray.as_ref().is_some_and(rune::Tray::has_host) {
        return rune::CloseResponse::Close;
    }
    host_quit::request(s, tx);
    rune::CloseResponse::Defer
}

// macOS keeps hosting after the window closes, as its apps do. Quit is explicit there.
fn run_hosting_window(
    app: App<State>,
    quit_check: Option<std::sync::Arc<dyn Fn() -> Result<(), String> + Send + Sync>>,
) -> Result<(), String> {
    use rune::{Tray, TrayEvent, TrayIcon, TrayItem, TraySpec};
    let app = if let Some(check) = quit_check {
        let window = app.handle();
        app.handle().update(move |s, _| s.host_quit = Some(host_quit::HostQuit::new(window, check)));
        app.on_quit_request_with_reason(|s, reason, tx| {
            if reason.is_session_end() {
                return rune::QuitResponse::Quit;
            }
            host_quit::request(s, tx);
            rune::QuitResponse::Defer
        })
    } else {
        app
    };
    let quit = app.handle();
    desktop_surfaces::hosting::on_relaunch(move || quit.quit());
    let window = app.handle();
    let (width, height, pixels) = rune::image::png_rgba_bytes(include_bytes!("../../../public/favicon.png"))
        .expect("bundled Tot tray icon");
    let spec = TraySpec::new("com.hapwi.tot", "Tot", TrayIcon::rgba(width, height, pixels))
        .tooltip("Tot is hosting on this computer")
        .menu(vec![TrayItem::action("open", "Open Tot"), TrayItem::Separator, TrayItem::action("quit", "Quit Tot")]);
    let tray = Tray::new(spec, move |event| match event {
        TrayEvent::Activate { token: Some(token) } => window.activate(token),
        TrayEvent::Activate { token: None } => window.open(),
        TrayEvent::Menu(id) if id == "open" => window.open(),
        TrayEvent::Menu(id) if id == "quit" => window.update(host_quit::request),
        _ => {}
    });
    #[cfg(target_os = "linux")]
    {
        app.handle().update(move |s, _| s.host_tray = tray.ok());
        app.keep_running().on_close_request(on_host_close).try_run()
    }
    #[cfg(not(target_os = "linux"))]
    if tray.is_ok() {
        app.keep_running().try_run()
    } else {
        // Keep the app reachable if macOS could not create its tray item.
        app.on_close_request(|_, tx| {
            tx.minimize();
            rune::CloseResponse::Defer
        }).try_run()
    }
}

/// The fonts every Tot window uses, the setup window included.
pub const APP_FONTS: &[&[u8]] = &[
    include_bytes!("../../native/Shared/Resources/Fonts/Inter-Regular.ttf"),
    include_bytes!("../../native/Shared/Resources/Fonts/Inter-Medium.ttf"),
    include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Regular.ttf"),
    include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Medium.ttf"),
    include_bytes!(concat!(env!("OUT_DIR"), "/GeistMonoHighlight.ttf")),
    include_bytes!(concat!(env!("OUT_DIR"), "/GeistMonoHighlightDark.ttf")),
];
pub const APP_FAMILIES: (&str, &str) = ("OpenMono, Inter", "OpenMono");

fn desktop_families(inter: bool) -> (&'static str, &'static str) {
    if inter { ("Inter", "OpenMono") } else { APP_FAMILIES }
}

pub fn device_families() -> (&'static str, &'static str) {
    desktop_families(appearance::default_device_storage_path().as_deref().is_none_or(appearance::read_inter))
}

pub use appearance::ThemeColors;

/// This device's Tot theme colors, as the workspace resolves them before a host answers: the
/// device override or the most recently confirmed host theme.
pub fn device_theme_colors(system_dark: bool) -> ThemeColors {
    static STORE: std::sync::OnceLock<appearance::AppearanceStore> = std::sync::OnceLock::new();
    STORE
        .get_or_init(appearance::AppearanceStore::load_default)
        .resolve_colors(system_dark)
}

/// Tot's canonical animated orb for a window without a workspace (the setup window). It
/// follows the same reduced-motion and active-window rules, and shows work only while the
/// window is doing some.
#[derive(Default)]
pub struct SetupOrb(orb::OrbController);
impl SetupOrb {
    /// Call at the start of the view with Rune's system reduced-motion setting.
    pub fn begin_view(&self, system_reduced_motion: bool) {
        self.0.begin_view(system_reduced_motion);
    }
    /// The orb at `size` points.
    pub fn view(&self, size: f32) -> rune::El {
        self.0.observe_display_pt(size);
        rune::el()
            .size(size, size)
            .pixels_fit(self.0.pixels(), rune::SurfaceFit::Fit)
    }
    pub fn set_focused(&mut self, focused: bool, tx: &mut rune::Tx) {
        self.0.set_focused(focused, tx);
    }
    pub fn set_visible(&mut self, visible: bool, tx: &mut rune::Tx) {
        self.0.set_visible(visible, tx);
    }
    /// Advances the orb; the next wake it needs, or `None` while it rests.
    pub fn poll(&mut self, now: f64, working: bool, scale: f32) -> Option<std::time::Duration> {
        let evidence = orb::OrbEvidence {
            working,
            ..Default::default()
        };
        self.0.poll(now, &evidence, true, scale)
    }
}

#[repr(u8)]
#[derive(Clone, Copy)]
enum PhoneDestination {
    Usage,
    Settings,
    Main,
}

struct PhoneHost {
    visible: Box<dyn Fn() -> bool>,
    open: Box<dyn Fn(PhoneDestination)>,
    initial_page: u8,
}

/// Share Rune's exact palette with the native iPhone activity drawers, without mounting
/// another workspace or subscribing twice. The caller supplies four writable RGB slots.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tot_rune_activity_palette(
    theme: *const u8, len: usize, dark: u8, output: *mut u32,
) {
    if theme.is_null() || output.is_null() || len > 128 { return; }
    let name = std::str::from_utf8(unsafe { std::slice::from_raw_parts(theme, len) })
        .unwrap_or_else(|_| appearance::default_theme_id());
    let colors = appearance::ThemeColors::from_theme(appearance::theme_by_id(name), dark != 0);
    let rgb = |color: rune::Color| {
        let encode = |linear: f32| (rune::color::srgb_encode(linear.clamp(0., 1.)) * 255.).round() as u32;
        (encode(color.r) << 16) | (encode(color.g) << 8) | encode(color.b)
    };
    let roles = [colors.panel, colors.well, colors.active, colors.edge_soft].map(rgb);
    unsafe { std::ptr::copy_nonoverlapping(roles.as_ptr(), output, roles.len()); }
}

/// The UIKit host passes its paired connection over this in-process call on the main thread.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tot_rune_create(data: *const u8, len: usize,
    context: *const std::ffi::c_void, is_visible: extern "C" fn(*const std::ffi::c_void) -> u8,
    open_destination: extern "C" fn(*const std::ffi::c_void, u8),
    initial_page: u8) -> *mut std::ffi::c_void {
    if data.is_null() || len == 0 || len > 65536 {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    serde_json::from_slice::<PairedConnection>(bytes)
        .ok()
        .and_then(|record| record.host().ok())
        .map(|(host, client, work_area_client, can_answer, can_chat, can_operate)| {
            // Swift retains the coordinator until it destroys this view. Rune calls this on the UIKit thread.
            let phone = PhoneHost {
                visible: Box::new(move || is_visible(context) != 0),
                open: Box::new(move |destination| open_destination(context, destination as u8)),
                initial_page,
            };
            workspace(host, client, work_area_client, can_answer, Some(phone), WorkspaceAccess { can_chat, can_operate, desktop_navigation: false, hosting_here: false }, None)
        })
        .map(rune::ios::view_app)
        .unwrap_or(std::ptr::null_mut())
}

#[derive(Debug, PartialEq)]
enum ChatLink { InApp, System(String), Blocked }

#[cfg(test)]
mod project_pin_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod cold_open_tests;
#[cfg(test)]
mod work_area_tests;
