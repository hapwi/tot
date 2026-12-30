//! Native Rune Work area: unified tabs for Project tools (project & branch pickers, Files,
//! Changes, Changelog), Launcher, Simulator actions, and the embedded Browser.

use crate::{
    host::{Catalog, Host},
    work_area_record::RecordWorker,
    work_area_project::state::{ProjectExtra, ProjectJobs},
    work_area_client::{
        ChangeFile, ChangelogsResponse, ChangesResponse, FileEntry, FileResponse, FilesResponse,
        HostProject, LocalPreview, ProjectsResponse, ServersResponse, SimulatorAction,
        SimulatorDevice, SimulatorInventory, SimulatorSource, TargetsResponse, WorkAreaClient,
        WorkbenchCapabilities, WorkspaceTarget,
    },
};
use rune::{Key, KeyEvent, Latest, TextEdit, Tx};

pub use crate::work_area_view::view;

mod reopen;
mod search;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ProjectSubView {
    Brief,
    #[default]
    Files,
    Changes,
    Changelog,
    PullRequests,
}

impl ProjectSubView {
    pub fn label(self) -> &'static str {
        match self {
            Self::Brief => "Brief",
            Self::Files => "Files",
            Self::Changes => "Changes",
            Self::Changelog => "Changelog",
            Self::PullRequests => "Pull requests",
        }
    }
}

type ChangesResult = (u64, String, ChangesScope, Option<String>, Result<ChangesResponse, String>);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ChangesScope {
    #[default]
    WorkingTree,
    Branch,
}

impl ChangesScope {
    pub fn wire_value(self) -> &'static str {
        match self {
            Self::WorkingTree => "working-tree",
            Self::Branch => "branch",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::WorkingTree => "Uncommitted",
            Self::Branch => "Branch",
        }
    }
}

/// The launcher's project search field, focused by the P shortcut.
pub const LAUNCHER_SEARCH_KEY: &str = "launcher-project-search";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PickerKind {
    Project,
    Branch,
}

type FolderResult = (u64, String, String, Result<Option<(FilesResponse, Option<String>)>, String>);

#[derive(Default)]
pub(crate) struct FolderPage {
    pub offset: usize,
    pub next: Option<usize>,
    pub total: Option<usize>,
    pub paged: bool,
    filter: String,
    etag: Option<String>,
    open_on_arrival: bool,
}

#[derive(Default)]
struct ProjectLocalJobs {
    targets_job: Latest<(u64, Result<TargetsResponse, String>)>,
    search_job: Latest<search::SearchResult>,
    files_job: Latest<FolderResult>,
    files_filter_job: Latest<FolderResult>,
    file_job: Latest<(u64, String, String, Result<Option<FileResponse>, String>)>,
    image_job: Latest<(u64, String, String, Result<rune::Image, String>)>,
    changes_job: Latest<ChangesResult>,
    diff_job: Latest<ChangesResult>,
    changelogs_job: Latest<(u64, String, Result<ChangelogsResponse, String>)>,
    changelog_file_job: Latest<(u64, String, String, Result<FileResponse, String>)>,
    servers_job: Latest<(u64, Result<ServersResponse, String>)>,
    last_files_read: Option<std::time::Instant>,
    last_file_read: Option<std::time::Instant>,
}

impl ProjectLocalJobs {
    fn set_waker(&self, wake: &rune::Waker) {
        self.targets_job.set_waker(wake.clone());
        self.search_job.set_waker(wake.clone());
        self.files_job.set_waker(wake.clone());
        self.files_filter_job.set_waker(wake.clone());
        self.file_job.set_waker(wake.clone());
        self.image_job.set_waker(wake.clone());
        self.changes_job.set_waker(wake.clone());
        self.diff_job.set_waker(wake.clone());
        self.changelogs_job.set_waker(wake.clone());
        self.changelog_file_job.set_waker(wake.clone());
        self.servers_job.set_waker(wake.clone());
    }
}

pub struct ProjectTab {
    pub project_id: String,
    pub project_title: String,
    pub extra: ProjectExtra,
    pub pulls_only: bool,
    local: ProjectLocalJobs,
    scope_chosen: std::collections::HashSet<String>,
    pub view: ProjectSubView,
    pub target: String,
    pub targets: Vec<WorkspaceTarget>,
    pub targets_loading: bool,
    pub targets_error: Option<String>,
    pub path: String,
    pub entries: std::rc::Rc<[FileEntry]>,
    pub(crate) search: search::ProjectSearch,
    pub(crate) folder: FolderPage,
    pub(crate) file_filter: TextEdit,
    pub(crate) change_filter: TextEdit,
    pub entries_truncated: bool,
    pub files_loading: bool,
    pub files_error: Option<String>,
    pub selected_file: Option<String>,
    pub file_content: Option<FileResponse>,
    pub(crate) file_find: crate::work_area_project::code::Find,
    pub(crate) diff_find: crate::work_area_project::code::Find,
    pub(crate) file_position: std::rc::Rc<std::cell::Cell<[f32; 2]>>,
    pub(crate) diff_position: std::rc::Rc<std::cell::Cell<[f32; 2]>>,
    pub file_image: Option<rune::Image>,
    pub file_image_error: Option<String>,
    pub file_loading: bool,
    pub file_error: Option<String>,
    pub wrap_lines: bool,
    pub render_markdown: bool,
    pub changes_scope: ChangesScope,
    pub changes_branch: String,
    pub changes_base_ref: Option<String>,
    pub changes_files: std::rc::Rc<[ChangeFile]>,
    pub changes_truncated: bool,
    pub changes_loading: bool,
    pub changes_error: Option<String>,
    pub selected_change: Option<String>,
    pub change_diff: Option<String>,
    pub change_binary: bool,
    pub diff_loading: bool,
    pub diff_error: Option<String>,
    pub changelogs: Vec<String>,
    pub changelogs_loading: bool,
    pub changelogs_error: Option<String>,
    pub selected_changelog: Option<String>,
    pub changelog_content: Option<FileResponse>,
    pub changelog_picker_open: bool,
    pub changelog_loading: bool,
    pub changelog_error: Option<String>,
    pub servers: Vec<LocalPreview>,
}

impl ProjectTab {
    pub(crate) fn new(project_id: String, project_title: String) -> Self {
        Self {
            project_id,
            project_title,
            extra: ProjectExtra::default(),
            pulls_only: false,
            local: ProjectLocalJobs {
                search_job: Latest::default().debounce(std::time::Duration::from_millis(250)),
                files_filter_job: Latest::default().debounce(std::time::Duration::from_millis(180)),
                ..Default::default()
            },
            scope_chosen: std::collections::HashSet::new(),
            view: ProjectSubView::Files,
            target: "checkout".into(),
            targets: vec![],
            targets_loading: false,
            targets_error: None,
            path: String::new(),
            entries: Default::default(),
            search: Default::default(),
            folder: Default::default(),
            file_filter: Default::default(),
            change_filter: Default::default(),
            entries_truncated: false,
            files_loading: false,
            files_error: None,
            selected_file: None,
            file_content: None,
            file_find: Default::default(),
            diff_find: Default::default(),
            file_position: Default::default(),
            diff_position: Default::default(),
            file_image: None,
            file_image_error: None,
            file_loading: false,
            file_error: None,
            wrap_lines: true,
            render_markdown: true,
            changes_scope: ChangesScope::WorkingTree,
            changes_branch: String::new(),
            changes_base_ref: None,
            changes_files: Default::default(),
            changes_truncated: false,
            changes_loading: false,
            changes_error: None,
            selected_change: None,
            change_diff: None,
            change_binary: false,
            diff_loading: false,
            diff_error: None,
            changelogs: vec![],
            changelogs_loading: false,
            changelogs_error: None,
            selected_changelog: None,
            changelog_content: None,
            changelog_picker_open: false,
            changelog_loading: false,
            changelog_error: None,
            servers: vec![],
        }
    }

    pub fn active_target_label(&self) -> String {
        if let Some(t) = self.targets.iter().find(|t| t.id == self.target) {
            if !t.branch.is_empty() {
                if t.kind == "thread" {
                    format!("{} ({})", t.branch, t.title)
                } else {
                    t.branch.clone()
                }
            } else {
                t.title.clone()
            }
        } else if !self.changes_branch.is_empty() {
            self.changes_branch.clone()
        } else {
            "checkout".into()
        }
    }
}

pub struct SimulatorTab {
    pub source: SimulatorSource,
    pub devices: Vec<SimulatorDevice>,
    pub selected_device_id: Option<String>,
    pub loading: bool,
    pub notice: Option<String>,
    pub action_status: Option<String>,
    pub action_error: Option<String>,
    pub action_busy: bool,
    pub screenshot: Option<rune::Pixels>,
    screenshot_png: Option<Vec<u8>>,
    pub screenshot_loading: bool,
    pub remote: crate::work_area_simulator::RemoteSimulator,
}

impl Default for SimulatorTab {
    fn default() -> Self {
        Self {
            source: SimulatorSource::Unsupported,
            devices: vec![],
            selected_device_id: None,
            loading: false,
            notice: None,
            action_status: None,
            action_error: None,
            action_busy: false,
            screenshot: None,
            screenshot_png: None,
            screenshot_loading: false,
            remote: Default::default(),
        }
    }
}

impl SimulatorTab {
    pub fn selected(&self) -> Option<&SimulatorDevice> {
        self.selected_device_id.as_deref()
            .and_then(|id| self.devices.iter().find(|device| simulator_key(device) == id))
            .or_else(|| self.devices.first())
    }

    pub(crate) fn apply_inventory(&mut self, inventory: SimulatorInventory) {
        self.source = inventory.source;
        self.notice = inventory.notice;
        self.remote.host = inventory.native;
        self.devices = inventory.devices;
        if let Some(key) = self.remote.opened_key.take() {
            self.selected_device_id = Some(key);
        }
        // Prefer a running device if there is no saved selection.
        self.devices.sort_by(|a, b| {
            (b.state == "Booted").cmp(&(a.state == "Booted")).then_with(|| a.name.cmp(&b.name))
        });
        if self.selected_device_id.as_deref()
            .is_none_or(|id| !self.devices.iter().any(|device| simulator_key(device) == id))
        {
            self.selected_device_id = self.devices.first().map(simulator_key);
        }
    }
}

pub(crate) fn simulator_key(device: &SimulatorDevice) -> String {
    // Old local-only surfaces used the bare id. A hub can register the same id on two Macs.
    if device.host_id.is_empty() || device.host_id == "local" { device.id.clone() }
    else { format!("{}:{}", device.host_id, device.id) }
}

pub enum WorkTabKind {
    Browser,
    Context(Box<crate::work_area_context::ContextTab>),
    Record(Box<crate::work_area_record::RecordTab>),
    Project(Box<ProjectTab>),
    File(Box<ProjectTab>),
    Simulator(Box<SimulatorTab>),
}

pub struct WorkTab {
    pub id: u64,
    pub kind: WorkTabKind,
}

impl WorkTab {
    pub fn title(&self) -> String {
        match &self.kind {
            WorkTabKind::Browser => "Browser".into(),
            WorkTabKind::Context(_) => "Context".into(),
            WorkTabKind::Record(record) => record.data.title.clone(),
            WorkTabKind::Project(p) if p.pulls_only => match &p.extra.pull {
                Some(pull) => format!("#{} · {}", pull.number, p.project_title),
                None => format!("Pull requests · {}", p.project_title),
            },
            WorkTabKind::Project(p) => p.project_title.clone(),
            WorkTabKind::File(p) => p.selected_file.as_deref()
                .and_then(|path| path.rsplit('/').next())
                .unwrap_or("File").to_owned(),
            WorkTabKind::Simulator(_) => "Simulator".into(),
        }
    }
}

pub struct WorkAreaState {
    pub can_stop_work: bool,
    pub can_reconcile_work: bool,
    client: WorkAreaClient,
    host: Host,
    wake: Option<rune::Waker>,
    pub tabs: Vec<WorkTab>,
    // Only an explicit drag overrides the shared creation order. Browser and
    // tool IDs use the same sequence, and new tabs always append.
    pub(crate) strip_order: std::collections::HashMap<u64, usize>,
    pub(crate) strip_drop: Option<(u64, bool)>,
    closed: std::collections::VecDeque<(std::time::Instant, reopen::Location)>,
    pub(crate) recent_context: std::collections::VecDeque<Box<crate::work_area_context::ContextTab>>,
    pub(crate) inset_pulls: Option<WorkTab>,
    pub(crate) inset_pulls_open: bool,
    /// `None` shows the Launcher.
    pub active: Option<usize>,
    pub picker: Option<PickerKind>,
    pub picker_filter: TextEdit,
    /// The launcher's in-place project search.
    pub launcher_filter: TextEdit,
    pub capabilities: Option<WorkbenchCapabilities>,
    pub capabilities_error: Option<String>,
    pub host_projects: Vec<HostProject>,
    pub projects_error: Option<String>,
    pub catalog_projects: Vec<HostProject>,
    ordered_projects: std::cell::OnceCell<std::rc::Rc<[HostProject]>>,
    pub project_jobs: ProjectJobs,
    pub context_project_id: Option<String>,
    pending_worker: Option<RecordWorker>,
    pending_open_url: Option<String>,
    selection_job: Latest<(crate::Page, Result<String, String>)>,
    last_selection: std::collections::HashSet<String>,
    office_job: Latest<(u64, Result<String, String>)>,
    pending_simulator_capture: Option<Vec<u8>>,
    /// The header's Close action; the app closes the Work area and keeps its tabs as they are.
    close_requested: bool,
    pub(crate) return_to_chat: Option<crate::Page>,
    /// The floating main chat over the Work area.
    pub mini_chat: MiniChat,
    /// Beside the conversation on wide windows; expanded fills the panel with the mini chat over it.
    pub bench: Bench,
    pub reveal: Reveal,

    capabilities_job: Latest<Result<WorkbenchCapabilities, String>>,
    projects_job: Latest<Result<ProjectsResponse, String>>,
    sim_inventory_job: Latest<(u64, SimulatorInventory)>,
    sim_action_job: Latest<(u64, Result<String, String>)>,
    sim_screenshot_job: Latest<(u64, Result<Vec<u8>, String>)>,
}

/// The picture-in-picture chat over the Work area: the conversation the chat pane shows, with
/// its live history and draft, without leaving the Work area.
#[derive(Clone, Debug, PartialEq)]
pub struct MiniChat {
    pub open: bool,
    /// Compact: only the header and composer, anchored at the frame's bottom edge.
    pub minimized: bool,
    /// Top-left of the expanded frame inside the Work area; `None` keeps the bottom-right corner.
    pub position: Option<[f32; 2]>,
    drag_origin: [f32; 2],
}

impl Default for MiniChat {
    fn default() -> Self {
        Self { open: false, minimized: false, position: None, drag_origin: [0.; 2] }
    }
}

/// Opening and closing slide the Work area in from the window's right edge on the sidebar's
/// spring. Rune fades whatever it unmounts, so the panel keeps its content for a moment after
/// each toggle (the slide out, and the conversation under an overlay's slide in), then drops it.
#[derive(Debug, Default)]
pub struct Reveal {
    open: bool,
    /// Frame time of the last toggle while its motion may still be running.
    toggled_at: Option<f64>,
}

impl Reveal {
    /// Seconds; longer than the spring takes to come to rest.
    pub const LINGER: f64 = 0.65;

    /// Within a toggle's motion: both sides of it stay mounted.
    pub fn lingering(&self) -> bool {
        self.toggled_at.is_some()
    }
    /// A native browser surface must land at its final bounds in the same frame.
    pub fn snap(&mut self, open: bool) -> bool {
        let toggled = self.toggled_at.take().is_some();
        let changed = std::mem::replace(&mut self.open, open) != open;
        toggled || changed
    }

    /// Notes a toggle in the frame it happens (the app's poll runs before that commit) and
    /// drops the far side once the motion has ended. True when what the view mounts changed.
    pub fn poll(&mut self, open: bool, now: f64, tx: &mut rune::Tx) -> bool {
        if open != self.open {
            self.open = open;
            self.toggled_at = Some(now);
            tx.wake_after(std::time::Duration::from_secs_f64(Self::LINGER));
            return true;
        }
        let Some(at) = self.toggled_at else { return false };
        if now - at >= Self::LINGER {
            self.toggled_at = None;
            return true;
        }
        tx.wake_after(std::time::Duration::from_secs_f64(Self::LINGER - (now - at)));
        false
    }
}

/// How the Work area shares the window with the conversation (the web Workbench's
/// `maximized` and `width`, from Tot 0.79).
#[derive(Clone, Copy, Debug, PartialEq)]
enum SplitWidth {
    Centered,
    Fixed(f32),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bench {
    /// Filling the panel instead of sitting beside the conversation.
    pub expanded: bool,
    width: SplitWidth,
    /// Whether this window is wide enough to split; set by the view each frame.
    pub wide: std::cell::Cell<bool>,
    pub(crate) dragging: bool,
    width_origin: f32,
    width_before_drag: SplitWidth,
}

impl Default for Bench {
    fn default() -> Self {
        Self {
            expanded: false,
            width: SplitWidth::Fixed(Self::INITIAL),
            wide: std::cell::Cell::new(false),
            dragging: false,
            width_origin: Self::INITIAL,
            width_before_drag: SplitWidth::Fixed(Self::INITIAL),
        }
    }
}

impl Bench {
    /// Windows narrower than this show one view at a time (web `max-width: 1023px`).
    pub const SPLIT_MIN_WINDOW: f32 = 1024.;
    pub const MIN: f32 = 360.;
    pub const INITIAL: f32 = 520.;
    const MAX_FRACTION: f32 = 0.7;
    const CONVERSATION_MIN: f32 = 360.;

    /// Beside the conversation right now.
    pub fn split(&self) -> bool {
        self.wide.get() && !self.expanded
    }
    /// The Work area fills the panel (expanded, or a window too narrow to split).
    pub fn overlay(&self) -> bool {
        !self.split()
    }
    pub fn toggle_expanded(&mut self) -> bool {
        if !self.wide.get() {
            return false;
        }
        self.expanded = !self.expanded;
        true
    }
    /// The widest the Work area may sit beside the conversation in a row this wide.
    pub fn max_width(row: f32) -> f32 {
        Self::MIN.max((row * Self::MAX_FRACTION).floor().min(row.floor() - Self::CONVERSATION_MIN))
    }
    pub fn min_width(row: f32) -> f32 {
        Self::MIN.max(row.floor() - Self::max_width(row))
    }
    /// The width in a row of both panes. Resizing the window or sidebar never overwrites it.
    pub fn shown_width(&self, row: f32) -> f32 {
        let width = match self.width {
            SplitWidth::Centered => (row / 2.).round(),
            SplitWidth::Fixed(width) => width,
        };
        width.clamp(Self::min_width(row), Self::max_width(row))
    }
    pub fn center(&mut self) {
        self.width = SplitWidth::Centered;
    }
    pub fn nudge_width(&mut self, row: f32, by: f32) {
        let current = self.shown_width(row);
        let next = (current + by).clamp(Self::min_width(row), Self::max_width(row)).round();
        if next != current {
            self.width = SplitWidth::Fixed(next);
        }
    }
    /// Resize from the divider on the Work area's leading edge: dragging left widens it.
    pub fn resize(&mut self, row: f32, phase: rune::Phase, dx: f32, cancelled: bool) {
        self.dragging = !cancelled && phase != rune::Phase::Up;
        match phase {
            rune::Phase::Down => {
                self.width_before_drag = self.width;
                self.width_origin = self.shown_width(row);
            }
            _ if cancelled || dx.abs() < 0.5 => self.width = self.width_before_drag,
            _ => self.width = SplitWidth::Fixed((self.width_origin - dx)
                .clamp(Self::min_width(row), Self::max_width(row)).round()),
        }
    }
}

impl MiniChat {
    pub const WIDTH: f32 = 384.;
    pub const HEIGHT: f32 = 460.;
    pub const GAP: f32 = 10.;

    pub fn toggle(&mut self) {
        self.open = !self.open;
    }

    /// The expanded frame `[x, y, w, h]` inside a Work area of `area` (`[w, h]`). Its top stays
    /// below the tab strip so tabs and the chat toggle remain reachable.
    pub fn frame(&self, area: [f32; 2]) -> [f32; 4] {
        let [aw, ah] = area;
        let gap = Self::GAP;
        let top = (ah / 4.).min(58.);
        let w = Self::WIDTH.min(aw - gap * 2.).max(0.);
        let h = Self::HEIGHT.min(ah - top - gap).max(0.);
        let right = (aw - w - gap).max(gap);
        let bottom = (ah - h - gap).max(top);
        let [x, y] = self.position.unwrap_or([right, bottom]);
        [x.clamp(gap, right).round(), y.clamp(top, bottom).round(), w, h]
    }

    /// Moves by a header drag; Up commits, a cancelled drag restores the original place.
    pub fn drag(&mut self, area: [f32; 2], phase: rune::Phase, dx: f32, dy: f32, cancelled: bool) {
        match phase {
            rune::Phase::Down => {
                let [x, y, ..] = self.frame(area);
                self.drag_origin = [x, y];
                self.position = Some([x, y]);
            }
            _ if cancelled => self.position = Some(self.drag_origin),
            _ => {
                let [ox, oy] = self.drag_origin;
                self.position = Some([ox + dx, oy + dy]);
                let [x, y, ..] = self.frame(area);
                if phase == rune::Phase::Up {
                    self.position = Some([x, y]);
                }
            }
        }
    }

    /// Arrow-key move from the focused header (16pt, 64pt with Shift).
    pub fn nudge(&mut self, area: [f32; 2], dx: f32, dy: f32) {
        let [x, y, ..] = self.frame(area);
        self.position = Some([x + dx, y + dy]);
        let [x, y, ..] = self.frame(area);
        self.position = Some([x, y]);
    }
}

/// A stop on the shared strip. The browser slot is private routing state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stop {
    Tab(usize),
    Page(usize, usize),
}

pub(crate) fn stops(wa: &WorkAreaState, browser: &crate::browser::Browser) -> Vec<Stop> {
    let pages = browser.pages().0;
    let mut out = Vec::new();
    for (i, tab) in wa.tabs.iter().enumerate() {
        if matches!(tab.kind, WorkTabKind::Browser) {
            out.extend(pages.iter().enumerate().map(|(p, page)| (page.id, Stop::Page(i, p))));
        } else {
            out.push((tab.id, Stop::Tab(i)));
        }
    }
    out.sort_unstable_by_key(|(id, _)| (wa.strip_order.get(id).copied().unwrap_or(usize::MAX), *id));
    out.into_iter().map(|(_, stop)| stop).collect()
}

/// Ctrl+Tab / Ctrl+Shift+Tab across the whole strip, browser pages and tools alike.
pub fn cycle(wa: &mut WorkAreaState, browser: &mut crate::browser::Browser, forward: bool) -> bool {
    let all = stops(wa, browser);
    if all.is_empty() {
        return false;
    }
    let here = match wa.active {
        Some(i) if matches!(wa.tabs.get(i).map(|t| &t.kind), Some(WorkTabKind::Browser)) => {
            all.iter().position(|s| *s == Stop::Page(i, browser.pages().1))
        }
        Some(i) => all.iter().position(|s| *s == Stop::Tab(i)),
        None => None,
    };
    let next = match (here, forward) {
        (None, true) => 0,
        (None, false) => all.len() - 1,
        (Some(h), true) => (h + 1) % all.len(),
        (Some(h), false) => (h + all.len() - 1) % all.len(),
    };
    select_stop(wa, browser, all[next]);
    true
}

fn select_stop(wa: &mut WorkAreaState, browser: &mut crate::browser::Browser, stop: Stop) {
    match stop {
        Stop::Tab(i) => wa.select_tab(i),
        Stop::Page(i, p) => {
            browser.select(p);
            wa.select_tab(i);
        }
    }
}

pub(crate) fn strip_digit(ev: &KeyEvent) -> Option<usize> {
    match ev.key {
        Key::Command(c @ '1'..='9') if !ev.mods.shift && !ev.mods.alt => Some((c as u8 - b'1') as usize),
        _ => None,
    }
}

pub(crate) fn page_cycle(ev: &KeyEvent) -> Option<bool> {
    if !ev.mods.ctrl || ev.mods.shift || ev.mods.alt || ev.mods.logo { return None; }
    match ev.key {
        Key::PageUp => Some(false),
        Key::PageDown => Some(true),
        _ => None,
    }
}

/// The selected stop's rendered key, used to reveal it in a crowded tab strip.
pub fn active_strip_key(wa: &WorkAreaState, browser: &crate::browser::Browser) -> Option<String> {
    let tab = wa.active_tab()?;
    if matches!(tab.kind, WorkTabKind::Browser) {
        let (pages, active) = browser.pages();
        return pages.get(active).map(|page| format!("work-area-page-{}", page.id));
    }
    Some(format!("work-area-tab-{}", tab.id))
}

/// Work area keys that need the browser too, ahead of the browser's own shortcuts:
/// ⌘M / Ctrl+M toggles the mini chat, ⌘⇧B / Ctrl+Shift+B expands or restores the split,
/// Ctrl+Tab cycles the whole strip, and ⌘W under a picker closes the browser beneath it.
pub fn on_key(wa: &mut WorkAreaState, browser: &mut crate::browser::Browser, ev: &KeyEvent) -> bool {
    if wa.picker.is_none() {
        if let Some(forward) = page_cycle(ev) {
            return cycle(wa, browser, forward);
        }
        if let Some(index) = strip_digit(ev) {
            let all = stops(wa, browser);
            if let Some(&stop) = if index == 8 { all.last() } else { all.get(index) } {
                select_stop(wa, browser, stop);
            }
            return !all.is_empty();
        }
    }
    if ev.is_command('t') && ev.mods.shift && !ev.mods.alt {
        wa.reopen_closed(browser.reopen_after(wa.last_closed()));
        return true;
    }
    if ev.is_command('m') && !ev.mods.shift && !ev.mods.alt && wa.bench.overlay() {
        wa.mini_chat.toggle();
        return true;
    }
    if ev.is_command('b') && ev.mods.shift && !ev.mods.alt {
        return wa.toggle_expanded();
    }
    // Rune also sets `cmd` for the same physical Ctrl key off macOS.
    if ev.key == Key::Tab && ev.mods.ctrl && !ev.mods.alt && !ev.mods.logo
        && (!cfg!(target_os = "macos") || !ev.mods.cmd)
    {
        return cycle(wa, browser, !ev.mods.shift);
    }
    if ev.is_command('w') && !ev.mods.shift && !ev.mods.alt
        && wa.picker.is_some()
        && let Some(slot) = wa.browser_slot()
        && wa.active == Some(slot)
    {
        close_browser(wa, browser);
        return true;
    }
    false
}

/// Closes every browser page and the browser's slot, so nothing comes back on the next open.
pub fn close_browser(wa: &mut WorkAreaState, browser: &mut crate::browser::Browser) {
    while !browser.pages().0.is_empty() {
        browser.close_tab(0);
    }
    crate::browser::take_emptied();
    if let Some(slot) = wa.browser_slot() {
        wa.close_tab(slot);
    }
}

impl WorkAreaState {
    pub fn toggle_expanded(&mut self) -> bool {
        if !self.bench.toggle_expanded() { return false; }
        self.mini_chat.open = false;
        true
    }

    pub fn new(client: WorkAreaClient, host: Host) -> Self {
        Self {
            client,
            host,
            wake: None,
            tabs: vec![],
            strip_order: Default::default(),
            strip_drop: None,
            closed: Default::default(),
            recent_context: Default::default(),
            inset_pulls: None,
            inset_pulls_open: false,
            active: None,
            picker: None,
            picker_filter: TextEdit::new(""),
            launcher_filter: TextEdit::new(""),
            capabilities: None,
            capabilities_error: None,
            host_projects: vec![],
            projects_error: None,
            catalog_projects: vec![],
            ordered_projects: Default::default(),
            project_jobs: ProjectJobs::default(),
            can_stop_work: false,
            can_reconcile_work: false,
            context_project_id: None,
            pending_worker: None,
            pending_open_url: None,
            office_job: Latest::default(),
            selection_job: Latest::default(),
            last_selection: Default::default(),
            pending_simulator_capture: None,
            close_requested: false,
            return_to_chat: None,
            mini_chat: MiniChat::default(),
            bench: Bench::default(),
            reveal: Reveal::default(),
            capabilities_job: Latest::default(),
            projects_job: Latest::default(),
            sim_inventory_job: Latest::default(),
            sim_action_job: Latest::default(),
            sim_screenshot_job: Latest::default(),
        }
    }

    pub(crate) fn record_host(&self) -> &Host { &self.host }
    pub(crate) fn waker(&self) -> Option<&rune::Waker> { self.wake.as_ref() }

    pub fn set_client(&mut self, client: WorkAreaClient) {
        if !self.client.same_connection(&client) {
            self.closed.clear();
            self.ordered_projects.take();
            self.host_projects.clear();
            self.catalog_projects.clear();
            self.recent_context.clear();
            self.projects_job.cancel();
            self.capabilities_job.cancel();
            self.capabilities = None;
            self.capabilities_error = None;
            self.projects_error = None;
            self.inset_pulls = None;
            self.inset_pulls_open = false;
            for tab in &mut self.tabs {
                if let WorkTabKind::Project(project) = &mut tab.kind {
                    project.extra.reset_pulls(self.wake.as_ref());
                }
            }
        }
        self.client = client;
    }

    pub fn set_waker(&mut self, wake: rune::Waker) {
        self.selection_job.set_waker(wake.clone());
        self.office_job.set_waker(wake.clone());
        self.capabilities_job.set_waker(wake.clone());
        self.project_jobs.set_waker(wake.clone());
        for tab in self.tabs.iter().chain(&self.inset_pulls) {
            if let WorkTabKind::Project(p) | WorkTabKind::File(p) = &tab.kind {
                p.extra.set_waker(&wake);
                p.local.set_waker(&wake);
            }
        }
        self.projects_job.set_waker(wake.clone());
        self.sim_inventory_job.set_waker(wake.clone());
        self.sim_action_job.set_waker(wake.clone());
        self.sim_screenshot_job.set_waker(wake.clone());
        self.wake = Some(wake);
    }

    /// True ONLY when the native embedded WebKit browser should be visible inside the window.
    /// Returns false when viewing Launcher, Project tools, Simulator, or any picker.
    pub fn is_browser_visible(&self) -> bool {
        self.picker.is_none()
            && matches!(self.active_tab().map(|t| &t.kind), Some(WorkTabKind::Browser))
    }

    /// A project tab, whose header lists its dev links, is on screen.
    pub fn is_project_visible(&self) -> bool {
        self.picker.is_none()
            && matches!(self.active_tab().map(|t| &t.kind), Some(WorkTabKind::Project(_)))
    }

    pub fn active_tab(&self) -> Option<&WorkTab> {
        self.active.and_then(|i| self.tabs.get(i))
    }

    pub fn active_tab_mut(&mut self) -> Option<&mut WorkTab> {
        self.active.and_then(|i| self.tabs.get_mut(i))
    }

    pub(crate) fn take_worker(&mut self) -> Option<RecordWorker> {
        self.pending_worker.take()
    }

    pub fn take_open_url(&mut self) -> Option<String> {
        self.pending_open_url.take()
    }

    pub(crate) fn record_worker(&mut self, worker: RecordWorker) {
        self.pending_worker = Some(worker);
    }

    /// Opens `url` as a new browser page (dev-server links, popups routed through the app).
    pub fn request_open_url_in_browser(&mut self, url: String) {
        self.show_browser();
        self.pending_open_url = Some(url);
    }

    /// Opens an ordinary web link clicked in Work area Markdown as a new browser page.
    /// Other schemes stay inert.
    pub fn open_web_link(&mut self, href: &str) {
        let url = href.trim();
        if !url.eq_ignore_ascii_case("about:blank") && crate::browser_engine::allowed(url) {
            self.request_open_url_in_browser(url.to_owned());
        }
    }

    pub fn on_open(&mut self, current_project_id: Option<String>, catalog: &Catalog) {
        self.context_project_id = current_project_id;
        self.sync_catalog(catalog);
        self.load_live_pages();
        if self.capabilities.is_none() && !self.capabilities_job.is_pending() {
            self.load_capabilities();
        }
        if self.host_projects.is_empty() && !self.projects_job.is_pending() {
            self.load_projects();
        }
    }

    pub fn sync_catalog(&mut self, catalog: &Catalog) {
        // Polling an open work area must not rebuild every project for each frame.
        let incoming = catalog.project_bots.iter().filter_map(|bot| Some((bot.project_id.as_ref()?, &bot.name)));
        if incoming.clone().eq(self.catalog_projects.iter().map(|p| (&p.id, &p.title))) { return; }
        self.ordered_projects.take();
        self.catalog_projects = incoming.map(|(id, title)| HostProject {
            id: id.clone(), title: title.clone(), workspace_root: None,
        }).collect();
    }

    pub fn available_projects(&self) -> &[HostProject] {
        self.project_snapshot()
    }

    pub(crate) fn project_snapshot(&self) -> &std::rc::Rc<[HostProject]> {
        self.ordered_projects.get_or_init(|| self.order_projects().into())
    }

    fn order_projects(&self) -> Vec<HostProject> {
        // Preserve pin/recency order and prefer the host's authoritative title and root.
        let mut host = std::collections::HashMap::with_capacity(self.host_projects.len());
        for project in &self.host_projects { host.entry(project.id.as_str()).or_insert(project); }
        let mut seen = std::collections::HashSet::with_capacity(self.catalog_projects.len() + host.len());
        let mut result: Vec<_> = self.catalog_projects.iter().filter(|p| seen.insert(p.id.as_str()))
            .map(|p| host.get(p.id.as_str()).copied().unwrap_or(p).clone()).collect();
        let ordered = result.len();
        result.extend(self.host_projects.iter().filter(|p| seen.insert(p.id.as_str())).cloned());
        result[ordered..].sort_by_cached_key(|p| p.title.to_lowercase());
        result
    }

    pub fn load_capabilities(&mut self) {
        let client = self.client.clone();
        self.capabilities_job
            .request((), move |_| client.capabilities());
    }

    pub fn load_projects(&mut self) {
        let client = self.client.clone();
        self.projects_job.request((), move |_| client.projects());
    }

    pub fn show_launcher(&mut self) {
        self.picker = None;
        self.active = None;
    }

    pub fn open_picker(&mut self, kind: PickerKind) {
        if self.picker == Some(kind) {
            self.picker = None;
            return;
        }
        self.picker = Some(kind);
        self.picker_filter = TextEdit::new("");
        if kind == PickerKind::Project && self.host_projects.is_empty() && !self.projects_job.is_pending() {
            self.load_projects();
        }
        if kind == PickerKind::Branch
            && let Some(tab) = self.active_tab()
            && let WorkTabKind::Project(p) = &tab.kind
            && !p.targets_loading
        {
            let id = tab.id;
            self.load_targets(id);
        }
    }

    pub fn close_picker(&mut self) {
        self.picker = None;
    }

    pub fn select_tab(&mut self, index: usize) {
        if index < self.tabs.len() {
            self.picker = None;
            self.active = Some(index);
        }
    }

    pub fn close_tab(&mut self, index: usize) {
        if index >= self.tabs.len() {
            return;
        }
        self.picker = None;
        if let WorkTabKind::Simulator(sim) = &mut self.tabs[index].kind {
            sim.remote.close_background(self.client.clone());
        }
        let tab = self.tabs.remove(index);
        self.remember_closed(tab.kind);
        if self.tabs.is_empty() {
            self.active = None;
            self.request_close();
            return;
        }
        self.active = match self.active {
            None => None,
            Some(cur) if cur == index => Some(index.min(self.tabs.len() - 1)),
            Some(cur) if cur > index => Some(cur - 1),
            Some(cur) => Some(cur),
        };
    }

    /// Route the content pane to the browser, which owns its individual pages.
    pub fn browser_slot(&self) -> Option<usize> {
        self.tabs.iter().position(|t| matches!(t.kind, WorkTabKind::Browser))
    }

    /// Shows the browser's active page, adding its slot to the strip when needed.
    pub fn show_browser(&mut self) {
        self.picker = None;
        // A page opening now supersedes a last-page close the poll hasn't seen yet.
        crate::browser::take_emptied();
        if let Some(i) = self.browser_slot() {
            self.active = Some(i);
            return;
        }
        let id = crate::browser_engine::next_tab_id();
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Browser,
        });
        self.active = Some(self.tabs.len() - 1);
    }

    /// Opens a new blank browser page (launcher "New tab", ⌘T outside the browser).
    pub fn open_browser(&mut self) {
        self.show_browser();
        self.pending_open_url = Some(crate::browser::HOME.into());
    }

    /// Asks the app to close the Work area. Tabs, pages and drafts stay for the next open.
    pub fn request_close(&mut self) {
        self.close_requested = true;
    }
    pub fn take_close_request(&mut self) -> bool {
        std::mem::take(&mut self.close_requested)
    }

    pub fn open_project(&mut self, project_id: &str, project_title: &str) {
        self.picker = None;
        if let Some(i) = self.tabs.iter().position(|t| match &t.kind {
            WorkTabKind::Project(p) => !p.pulls_only && p.project_id == project_id,
            _ => false,
        }) {
            self.active = Some(i);
            return;
        }
        let id = crate::browser_engine::next_tab_id();
        let project = ProjectTab::new(project_id.to_owned(), project_title.to_owned());
        if let Some(wake) = &self.wake {
            project.extra.set_waker(wake);
            project.local.set_waker(wake);
        }
        self.tabs.push(WorkTab { id, kind: WorkTabKind::Project(Box::new(project)) });
        self.active = Some(self.tabs.len() - 1);
        self.load_targets(id);
        self.load_files(id, "");
        self.load_servers(id);
        self.load_live_pages();
    }

    pub(super) fn native_document(&self, address: &str) -> bool {
        address.contains("/office.html?rune") && self.client.is_office_viewer(address)
    }

    pub(super) fn document_selection(&mut self, address: &str, page: &crate::Page) -> Option<(crate::Page, Result<String, String>)> {
        let result = self.selection_job.take();
        if let Some(key) = self.client.selection_key(address)
            && self.last_selection.insert(key.to_owned())
        {
            let client = self.client.clone();
            self.selection_job.request((page.clone(), key.to_owned()), move |(page, key)| {
                (page, client.office_selection(&key))
            });
        }
        result
    }

    fn open_office(&mut self, tab_id: u64, path: &str) -> bool {
        if !crate::work_area_client::office_file(path) { return false; }
        let Some(p) = self.project_tab_mut(tab_id) else { return false; };
        let args = (p.project_id.clone(), path.to_owned(), p.target.clone());
        let client = self.client.clone();
        self.office_job.request(args, move |(project, path, target)| {
            (tab_id, client.office(&project, &path, &target))
        });
        true
    }

    pub fn open_file_tab(&mut self, tab_id: u64, path: &str) {
        if self.open_office(tab_id, path) { return; }
        let Some(project) = self.project_tab_mut(tab_id) else { return };
        let (project_id, project_title, target) = (
            project.project_id.clone(), project.project_title.clone(), project.target.clone()
        );
        if let Some(index) = self.tabs.iter().position(|tab| {
            matches!(&tab.kind, WorkTabKind::File(p)
                if p.project_id == project_id && p.target == target && p.selected_file.as_deref() == Some(path))
        }) {
            self.active = Some(index);
            return;
        }
        let id = crate::browser_engine::next_tab_id();
        let mut file = ProjectTab::new(project_id, project_title);
        file.target = target;
        if let Some(wake) = &self.wake {
            file.local.set_waker(wake);
            file.extra.set_waker(wake);
        }
        self.tabs.push(WorkTab { id, kind: WorkTabKind::File(Box::new(file)) });
        self.active = Some(self.tabs.len() - 1);
        self.open_file(id, path);
    }

    pub fn open_project_file_link(&mut self, tab_id: u64, path: &str, line: Option<usize>) {
        self.open_file_tab(tab_id, path);
        if let Some(tab) = self.active_tab_mut()
            && let WorkTabKind::File(file) = &mut tab.kind
            && file.selected_file.as_deref() == Some(path)
        {
            file.file_find.open = false;
            file.file_position = Default::default();
            file.extra.document.line = line.map(|line| (line, file.extra.document.next_line_request()));
            if line.is_some() {
                file.render_markdown = false;
            }
        }
    }

    pub fn open_simulator(&mut self) {
        self.picker = None;
        if let Some(i) = self
            .tabs
            .iter()
            .position(|t| matches!(t.kind, WorkTabKind::Simulator(_)))
        {
            self.active = Some(i);
            return;
        }
        let id = crate::browser_engine::next_tab_id();
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Simulator(Box::default()),
        });
        self.active = Some(self.tabs.len() - 1);
        self.load_simulator_inventory(id);
    }

    pub(crate) fn open_device(&mut self, view_id: &str, host: &str, device: &str) {
        self.picker = None;
        if let Some(index) = self.tabs.iter().position(|tab| {
            matches!(&tab.kind, WorkTabKind::Simulator(sim)
                if sim.remote.view_id.as_deref() == Some(view_id)
                    && (sim.remote.session.is_some() || sim.remote.pending == Some("open")))
        }) {
            self.active = Some(index);
            return;
        }
        let id = crate::browser_engine::next_tab_id();
        let mut sim = SimulatorTab::default();
        sim.remote.attach(self.client.clone(), self.wake.clone(), view_id, host, device);
        self.tabs.push(WorkTab { id, kind: WorkTabKind::Simulator(Box::new(sim)) });
        self.active = Some(self.tabs.len() - 1);
    }

    pub(crate) fn project_tab_mut(&mut self, tab_id: u64) -> Option<&mut ProjectTab> {
        self.tabs.iter_mut().chain(&mut self.inset_pulls).find_map(|t| {
            if t.id == tab_id
                && let WorkTabKind::Project(p) | WorkTabKind::File(p) = &mut t.kind
            {
                Some(p.as_mut())
            } else {
                None
            }
        })
    }

    pub(crate) fn find_simulator_mut(&mut self, tab_id: u64) -> Option<&mut SimulatorTab> {
        self.tabs.iter_mut().find_map(|t| {
            if t.id == tab_id
                && let WorkTabKind::Simulator(sim) = &mut t.kind
            {
                Some(sim.as_mut())
            } else {
                None
            }
        })
    }

    pub(crate) fn wake(&self) -> Option<&rune::Waker> {
        self.wake.as_ref()
    }

    pub(crate) fn client(&self) -> &WorkAreaClient {
        &self.client
    }

    pub fn load_targets(&mut self, tab_id: u64) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        p.targets_loading = true;
        p.targets_error = None;
        p.local.targets_job
            .request((tab_id, project_id), move |(id, pid)| {
                (id, client.targets(&pid))
            });
    }

    pub fn load_servers(&mut self, tab_id: u64) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        p.local.servers_job
            .request((tab_id, project_id), move |(id, pid)| {
                (id, client.servers(&pid))
            });
    }

    pub fn load_files(&mut self, tab_id: u64, dir_path: &str) {
        let Some(p) = self.project_tab_mut(tab_id) else { return };
        let mut offset = p.folder.offset;
        if p.path != dir_path {
            offset = 0;
            p.folder = Default::default();
            p.file_filter = Default::default();
            p.files_error = None;
            p.path = dir_path.to_owned();
            p.entries = Default::default();
            p.entries_truncated = false;
            self.clear_selected_file(tab_id);
        }
        self.folder_page(tab_id, offset, false);
    }

    pub(crate) fn filter_folder(&mut self, tab_id: u64) {
        // Small folders stay instant and never issue requests as the user types.
        if self.project_tab_mut(tab_id).is_some_and(|p| p.folder.paged) {
            self.folder_page(tab_id, 0, true);
        }
    }

    pub(crate) fn open_folder_match(&mut self, tab_id: u64) {
        let Some(p) = self.project_tab_mut(tab_id) else { return };
        let query = p.file_filter.text.trim().to_lowercase();
        if p.files_loading && p.entries.is_empty() && !query.is_empty() {
            p.folder.open_on_arrival = true;
            return;
        }
        if let Some(entry) = p.entries.iter().find(|e| e.name.to_lowercase().contains(&query)) {
            let path = entry.path.clone();
            if entry.kind == "directory" { self.load_files(tab_id, &path); }
            else { self.open_file(tab_id, &path); }
        }
    }

    pub(crate) fn folder_page(&mut self, tab_id: u64, offset: usize, typing: bool) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else { return };
        let filter = if p.folder.paged { p.file_filter.text.trim().to_owned() } else { String::new() };
        if p.folder.offset != offset || p.folder.filter != filter {
            p.entries = Default::default();
            p.files_error = None;
            p.folder.etag = None;
            p.folder.next = None;
            p.folder.total = None;
        }
        p.folder.open_on_arrival = false;
        p.folder.offset = offset;
        p.folder.filter = filter.clone();
        let etag = p.folder.etag.clone();
        p.files_loading = true;
        p.local.last_files_read = Some(std::time::Instant::now());
        let (job, other) = if typing {
            (&p.local.files_filter_job, &p.local.files_job)
        } else {
            (&p.local.files_job, &p.local.files_filter_job)
        };
        other.cancel();
        job.request(
            (tab_id, p.project_id.clone(), p.target.clone(), p.path.clone()),
            move |(id, pid, tgt, dir)| {
                let res = client.files(&pid, &dir, &tgt, &filter, offset, etag.as_deref());
                (id, tgt, dir, res)
            },
        );
    }

    pub fn open_file(&mut self, tab_id: u64, file_path: &str) {
        if self.open_office(tab_id, file_path) { return; }
        let replace = self.project_tab_mut(tab_id).is_none_or(|p| {
            p.selected_file.as_deref() != Some(file_path) || p.file_content.as_ref().is_none_or(|f| f.kind != "text")
        });
        self.request_file(tab_id, file_path, replace);
    }

    fn request_file(&mut self, tab_id: u64, file_path: &str, replace: bool) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let path = file_path.to_owned();
        p.view = ProjectSubView::Files;
        if p.selected_file.as_deref() != Some(path.as_str()) {
            p.extra.document.clear();
            p.file_find = Default::default();
            p.file_position = Default::default();
        }
        p.selected_file = Some(path.clone());
        if replace {
            p.file_content = None;
            p.file_image = None;
            p.file_image_error = None;
            p.extra.document.clear_images();
        }
        p.file_loading = true;
        p.file_error = None;
        p.local.last_file_read = Some(std::time::Instant::now());
        let etag = p.file_content.as_ref().and_then(|file| file.etag.clone());
        p.local.file_job.request(
            (tab_id, project_id, target, path),
            move |(id, pid, tgt, file)| {
                let res = client.refresh_file(&pid, &file, &tgt, etag.as_deref());
                (id, tgt, file, res)
            },
        );
    }

    pub fn open_change_file(&mut self, tab_id: u64, path: &str) {
        let dir = path.rsplit_once('/').map_or("", |(dir, _)| dir);
        self.load_files(tab_id, dir);
        self.open_file(tab_id, path);
    }

    pub fn clear_selected_file(&mut self, tab_id: u64) {
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.selected_file = None;
            p.file_content = None;
            p.file_image = None;
        p.file_image_error = None;
            p.file_error = None;
            p.file_loading = false;
            p.extra.document.clear();
            p.file_find = Default::default();
            p.file_position = Default::default();
        }
    }

    fn refresh_visible_files(&mut self, id: u64) {
        const REFRESH: std::time::Duration = std::time::Duration::from_secs(5);
        let Some(p) = self.project_tab_mut(id) else { return };
        if p.view != ProjectSubView::Files { return; }
        if let Some(path) = p.selected_file.clone() {
            if !p.file_loading && p.local.last_file_read.is_none_or(|t| t.elapsed() >= REFRESH) {
                self.request_file(id, &path, false);
            }
        } else if !p.search.open && !p.files_loading && p.local.last_files_read.is_none_or(|t| t.elapsed() >= REFRESH) {
            let path = p.path.clone();
            self.load_files(id, &path);
        }
    }

    pub fn toggle_wrap(&mut self, tab_id: u64) {
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.wrap_lines = !p.wrap_lines;
        }
    }

    pub fn toggle_markdown(&mut self, tab_id: u64) {
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.file_find.open = false;
            p.render_markdown = !p.render_markdown;
        }
    }

    pub fn load_changes(&mut self, tab_id: u64) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let scope = p.changes_scope;
        p.changes_loading = true;
        p.changes_error = None;
        p.local.changes_job.request(
            (tab_id, project_id, target, scope, None::<String>),
            move |(id, pid, tgt, sc, path)| {
                let res = client.changes(&pid, &tgt, sc.wire_value(), path.as_deref());
                (id, tgt, sc, path, res)
            },
        );
    }

    pub fn select_change(&mut self, tab_id: u64, file_path: &str) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let scope = p.changes_scope;
        let path = file_path.to_owned();
        if p.selected_change.as_ref() != Some(&path) {
            p.diff_find = Default::default();
            p.diff_position = Default::default();
            p.change_diff = None;
            p.change_binary = false;
        }
        p.selected_change = Some(path.clone());
        p.diff_loading = true;
        p.diff_error = None;
        p.local.diff_job.request(
            (tab_id, project_id, target, scope, Some(path)),
            move |(id, pid, tgt, sc, path)| {
                let res = client.changes(&pid, &tgt, sc.wire_value(), path.as_deref());
                (id, tgt, sc, path, res)
            },
        );
    }

    pub fn refresh_changes(&mut self, tab_id: u64) {
        self.load_changes(tab_id);
        let file = self.project_tab_mut(tab_id).and_then(|p| p.selected_change.clone());
        if let Some(file) = file {
            self.select_change(tab_id, &file);
        }
    }

    pub fn clear_selected_change(&mut self, tab_id: u64) {
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.selected_change = None;
            p.change_diff = None;
            p.diff_error = None;
            p.diff_loading = false;
        }
    }

    pub fn set_changes_scope(&mut self, tab_id: u64, scope: ChangesScope) {
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        p.scope_chosen.insert(p.target.clone());
        if p.changes_scope == scope {
            return;
        }
        p.change_filter = Default::default();
        p.changes_scope = scope;
        p.selected_change = None;
        p.change_diff = None;
        p.diff_error = None;
        self.load_changes(tab_id);
    }

    pub fn load_changelogs(&mut self, tab_id: u64) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        p.changelogs_loading = true;
        p.changelogs_error = None;
        p.local.changelogs_job
            .request((tab_id, project_id, target), move |(id, pid, tgt)| {
                let res = client.changelogs(&pid, &tgt);
                (id, tgt, res)
            });
    }

    pub fn toggle_changelog_picker(&mut self, tab_id: u64) {
        if let Some(p) = self.project_tab_mut(tab_id) {
            p.changelog_picker_open = !p.changelog_picker_open;
        }
    }

    pub fn select_changelog(&mut self, tab_id: u64, path: &str) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let file = path.to_owned();
        p.changelog_picker_open = false;
        p.selected_changelog = Some(file.clone());
        p.changelog_content = None;
        p.changelog_loading = true;
        p.changelog_error = None;
        p.local.changelog_file_job.request(
            (tab_id, project_id, target, file),
            move |(id, pid, tgt, path)| {
                let res = client.file(&pid, &path, &tgt);
                (id, tgt, path, res)
            },
        );
    }

    pub fn set_project_view(&mut self, tab_id: u64, view: ProjectSubView) {
        let needs_load = {
            let Some(p) = self.project_tab_mut(tab_id) else {
                return;
            };
            p.view = view;
            match view {
                ProjectSubView::Brief => !p.extra.brief_loading,
                ProjectSubView::PullRequests => !p.extra.pulls.loading,
                ProjectSubView::Files => p.entries.is_empty() && !p.files_loading,
                ProjectSubView::Changes => !p.changes_loading,
                ProjectSubView::Changelog => p.changelogs.is_empty() && !p.changelogs_loading,
            }
        };
        if needs_load {
            match view {
                ProjectSubView::Brief => self.load_brief(tab_id),
                ProjectSubView::PullRequests => self.load_pull_requests(tab_id, false),
                ProjectSubView::Files => {
                    let path = self
                        .project_tab_mut(tab_id)
                        .map(|p| p.path.clone())
                        .unwrap_or_default();
                    self.load_files(tab_id, &path);
                }
                ProjectSubView::Changes => self.load_changes(tab_id),
                ProjectSubView::Changelog => self.load_changelogs(tab_id),
            }
        }
    }

    pub fn select_target(&mut self, target_id: &str) {
        self.picker = None;
        let Some((tab_id, view)) = self.active_tab_mut().and_then(|t| {
            if let WorkTabKind::Project(p) = &mut t.kind {
                if p.target == target_id {
                    return None;
                }
                p.target = target_id.to_owned();
                p.changes_scope = ChangesScope::WorkingTree;
                p.changes_branch.clear();
                p.changes_base_ref = None;
                p.changes_error = None;
                p.change_binary = false;
                p.changelogs_error = None;
                p.changelog_error = None;
                p.extra.document.clear();
                p.file_find = Default::default();
                p.file_position = Default::default();
                p.diff_find = Default::default();
                p.diff_position = Default::default();
                p.file_filter = Default::default();
                p.folder = Default::default();
                p.files_error = None;
                p.local.search_job.cancel();
                p.search = Default::default();
                p.local.files_job.cancel();
                p.local.files_filter_job.cancel();
                p.change_filter = Default::default();
                p.path.clear();
                p.entries = Default::default();
                p.selected_file = None;
                p.file_content = None;
                p.file_image = None;
        p.file_image_error = None;
                p.file_error = None;
                p.changes_files = Default::default();
                p.selected_change = None;
                p.change_diff = None;
                p.diff_error = None;
                p.entries_truncated = false;
                p.files_loading = false;
                p.file_loading = false;
                p.changes_loading = false;
                p.diff_loading = false;
                p.changelogs_loading = false;
                p.changelog_loading = false;
                p.changelogs.clear();
                p.selected_changelog = None;
                p.changelog_content = None;
                Some((t.id, p.view))
            } else {
                None
            }
        }) else {
            return;
        };
        match view {
            ProjectSubView::Brief | ProjectSubView::PullRequests => {}
            ProjectSubView::Files => self.load_files(tab_id, ""),
            ProjectSubView::Changes => self.load_changes(tab_id),
            ProjectSubView::Changelog => self.load_changelogs(tab_id),
        }
    }

    pub fn load_simulator_inventory(&mut self, tab_id: u64) {
        let Some(sim) = self.find_simulator_mut(tab_id) else {
            return;
        };
        sim.loading = true;
        sim.action_error = None;
        let client = self.client.clone();
        self.sim_inventory_job
            .request(tab_id, move |id| (id, client.simulator_inventory()));
    }

    pub fn select_simulator_device(&mut self, tab_id: u64, device_id: &str) {
        if let Some(sim) = self.find_simulator_mut(tab_id) {
            sim.selected_device_id = Some(device_id.to_owned());
            sim.action_status = None;
            sim.action_error = None;
        }
    }

    pub fn run_simulator_action(&mut self, tab_id: u64, action: SimulatorAction) {
        let Some((source, device_id)) = self.find_simulator_mut(tab_id).map(|sim| {
            let dev_id = sim.selected().map(|dev| dev.id.clone()).unwrap_or_default();
            sim.action_busy = true;
            sim.action_error = None;
            sim.action_status = None;
            (sim.source, dev_id)
        }) else {
            return;
        };
        let client = self.client.clone();
        self.sim_action_job
            .request((tab_id, device_id, action), move |(id, dev, act)| {
                (id, client.simulator_action(source, &dev, act))
            });
    }

    pub fn attach_simulator_capture(&mut self, tab_id: u64) {
        self.pending_simulator_capture = self.find_simulator_mut(tab_id).and_then(|sim| sim.screenshot_png.clone());
    }

    pub fn take_simulator_capture(&mut self) -> Option<Vec<u8>> {
        self.pending_simulator_capture.take()
    }

    pub fn capture_simulator_screenshot(&mut self, tab_id: u64) {
        let Some((source, host_id, device_id, session)) = self.find_simulator_mut(tab_id).and_then(|sim| {
            if sim.remote.host.is_some() && sim.remote.session.is_none() { return None; }
            let dev = sim.selected()?;
            let info = (sim.source, dev.host_id.clone(), dev.id.clone(), sim.remote.session.clone());
            sim.screenshot_loading = true;
            sim.action_error = None;
            Some(info)
        }) else {
            return;
        };
        let client = self.client.clone();
        self.sim_screenshot_job.request(
            (tab_id, host_id, device_id, session),
            move |(id, host, dev, session)| {
                let result = if let Some(session) = session {
                    client.simulator_frame(&session)
                } else {
                    client.simulator_screenshot(source, &host, &dev)
                };
                (id, result)
            },
        );
    }

    pub(crate) fn find_code(&mut self, go_to: bool, tx: &mut Tx) -> bool {
        if self.picker.is_some() { return false; }
        let Some(tab) = self.active_tab_mut() else { return false };
        let (WorkTabKind::Project(p) | WorkTabKind::File(p)) = &mut tab.kind else { return false };
        let find = match p.view {
            ProjectSubView::Files if p.file_content.as_ref().is_some_and(|f| f.text.is_some()) => {
                p.render_markdown = false;
                &mut p.file_find
            }
            ProjectSubView::Changes if !go_to && p.change_diff.is_some() => &mut p.diff_find,
            _ => return false,
        };
        if go_to {
            find.index = 0;
            find.matches.clear();
            find.query = TextEdit::new(":");
        }
        find.open = true;
        tx.focus_when_shown("code-find-input", true);
        if !go_to { tx.select_all_text("code-find-input"); }
        true
    }

    /// Handles Escape inside Work area. Returns true if an overlay picker was closed.
    pub fn on_escape(&mut self) -> bool {
        if self.picker.is_none() && let Some(tab) = self.active_tab_mut()
            && let WorkTabKind::Project(p) | WorkTabKind::File(p) = &mut tab.kind
        {
            let find = match p.view {
                ProjectSubView::Files if p.selected_file.is_some() => Some(&mut p.file_find),
                ProjectSubView::Changes if p.selected_change.is_some() => Some(&mut p.diff_find),
                _ => None,
            };
            if let Some(find) = find && find.open { find.open = false; return true; }
            if p.view == ProjectSubView::Files && p.search.open {
                let id = tab.id;
                self.close_search(id);
                return true;
            }
        }
        if self.picker.is_some() {
            self.picker = None;
            return true;
        }
        false
    }

    /// Handles keyboard shortcuts when Work area is open and the embedded Browser is NOT visible.
    pub fn on_key(&mut self, ev: &KeyEvent, tx: &mut Tx) -> bool {
        if ev.is_command('f') && ev.mods.shift && !ev.mods.alt && self.picker.is_none()
            && let Some(tab) = self.active_tab()
            && matches!(&tab.kind, WorkTabKind::Project(p) if !p.pulls_only)
        {
            self.search_project(tab.id, tx);
            return true;
        }
        if (ev.is_command('f') || ev.is_command('g')) && !ev.mods.shift && !ev.mods.alt {
            return self.find_code(ev.is_command('g'), tx);
        }
        if ev.is_command('t') && !ev.mods.shift && !ev.mods.alt {
            self.open_browser();
            return true;
        }
        if ev.is_command('w') && !ev.mods.shift && !ev.mods.alt && self.active.is_some() {
            if let Some(i) = self.active {
                self.close_tab(i);
            }
            return true;
        }
        // Launcher single-key shortcuts when no modifiers and no picker is open.
        if self.active.is_none()
            && self.picker.is_none()
            && !ev.mods.cmd
            && !ev.mods.ctrl
            && !ev.mods.alt
            && !ev.mods.shift
            && let Key::Text(ref ch) = ev.key {
                match ch.to_ascii_lowercase().as_str() {
                    "p" => {
                        let projects = self.available_projects();
                        if projects.len() == 1 {
                            let project = projects[0].clone();
                            self.open_project(&project.id, &project.title);
                        } else {
                            tx.focus(LAUNCHER_SEARCH_KEY, true);
                        }
                        return true;
                    }
                    "b" => {
                        self.open_browser();
                        return true;
                    }
                    "c" => {
                        self.open_context();
                        return true;
                    }
                    "s" => {
                        self.open_simulator();
                        return true;
                    }
                    _ => {}
                }
            }
        false
    }

    // The poll loop already has the tab index. Reuse that borrow for every
    // job, then start any follow-up requests after updating the tab.
    fn poll_local_project(&mut self, index: usize, visible: bool) -> bool {
        let tab = &mut self.tabs[index];
        let id = tab.id;
        let (WorkTabKind::Project(p) | WorkTabKind::File(p)) = &mut tab.kind else { return false };
        let mut changed = false;
        let (search_changed, hit) = p.poll_search(&self.client, visible && p.view == ProjectSubView::Files);
        changed |= search_changed;
        let mut open_match = false;
        if !visible || p.view != ProjectSubView::Files {
            p.folder.open_on_arrival = false;
        }
        if let Some((tab_id, res)) = p.local.targets_job.take() {
            if tab_id == id {
                p.targets_loading = false;
                match res {
                    Ok(resp) => {
                        p.targets = resp.targets;
                        p.targets_error = None;
                    }
                    Err(err) => p.targets_error = Some(err),
                }
            }
            changed = true;
        }
        if let Some((tab_id, target, dir, res)) = p.local.files_job.take()
            .or_else(|| p.local.files_filter_job.take()) {
            if tab_id == id
                && p.target == target
                && p.path == dir
            {
                p.files_loading = false;
                let open = std::mem::take(&mut p.folder.open_on_arrival);
                match res {
                    Ok(None) => changed |= p.entries.is_empty(),
                    Ok(Some((resp, etag))) => {
                        changed |= p.entries.as_ref() != resp.entries || p.entries_truncated != resp.truncated
                            || p.folder.total != resp.total || p.folder.next != resp.next_offset
                            || p.entries.is_empty() || p.files_error.is_some();
                        p.entries = resp.entries.into();
                        p.entries_truncated = resp.truncated;
                        p.folder.total = resp.total;
                        p.folder.etag = etag;
                        p.folder.next = resp.next_offset;
                        if p.folder.offset == 0 && p.folder.filter.is_empty() {
                            p.folder.paged = resp.next_offset.is_some();
                        }
                        p.files_error = None;
                        open_match = open;
                    }
                    Err(err) => {
                        p.folder.etag = None;
                        p.files_error = Some(err);
                        changed = true;
                    }
                }
            }
        }
        if let Some((tab_id, target, path, res)) = p.local.file_job.take() {
            let mut fetch_image = None;
            let client = self.client.clone();
            if tab_id == id
                && p.target == target
                && p.selected_file.as_deref() == Some(path.as_str())
            {
                p.file_loading = false;
                match res {
                    Ok(None) => {}
                    Ok(Some(file)) => {
                        if p.file_content.as_ref() != Some(&file) || p.file_error.is_some() {
                            changed = true;
                            p.file_find.update(file.text.as_deref().unwrap_or_default(), false);
                            if file.kind == "image" && let Some(mime) = file.mime_type.clone() {
                                fetch_image = Some((p.project_id.clone(), target.clone(), path.clone(), mime));
                            }
                            if crate::work_area_project::document::is_markdown(&path)
                                && let Some(text) = file.text.as_deref()
                            {
                                p.extra.document.load(client, p.project_id.clone(), target.clone(), &path, text);
                            } else {
                                p.extra.document.clear_images();
                            }
                            p.file_content = Some(file);
                            p.file_error = None;
                        }
                    }
                    Err(err) => {
                        p.file_content = None;
                        p.file_find = Default::default();
                        changed |= p.file_error.as_ref() != Some(&err);
                        p.file_error = Some(err);
                    }
                }
            }
            if let Some((pid, tgt, pth, mime)) = fetch_image {
                let client = self.client.clone();
                p.local.image_job.request((tab_id, pid, tgt, pth, mime), move |(id, pid, tgt, pth, mime)| {
                    let res = client.content_bytes(&pid, &pth, &tgt).and_then(|bytes| {
                        let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
                        let image = cache.load_mime(bytes, &mime, 640., 1.);
                        image.wait().map_err(|_| "This image format cannot be previewed.".to_owned())?;
                        Ok(image)
                    });
                    (id, tgt, pth, res)
                });
            }
        }
        if let Some((tab_id, target, path, res)) = p.local.image_job.take() {
            if tab_id == id
                && p.target == target
                && p.selected_file.as_deref() == Some(path.as_str())
            {
                match res {
                    Ok(image) => p.file_image = Some(image),
                    Err(error) => p.file_image_error = Some(error),
                }
            }
            changed = true;
        }
        let mut prefer_branch = false;
        for (tab_id, target, scope, path, res) in [p.local.changes_job.take(), p.local.diff_job.take()].into_iter().flatten() {
            if tab_id == id
                && p.target == target
                && p.changes_scope == scope
            {
                match path {
                    None => {
                        p.changes_loading = false;
                        match res {
                            Ok(resp) => {
                                p.changes_branch = resp.branch;
                                p.changes_base_ref = resp.base_ref;
                                prefer_branch = scope == ChangesScope::WorkingTree
                                    && (target.starts_with("thread:") || target.starts_with("worktree:"))
                                    && resp.files.is_empty()
                                    && !resp.truncated
                                    && p.scope_chosen.insert(target.clone());
                                p.changes_files = resp.files.into();
                                p.changes_truncated = resp.truncated;
                                p.changes_error = None;
                            }
                            Err(err) => p.changes_error = Some(err),
                        }
                    }
                    Some(req_path) if p.selected_change.as_deref() == Some(req_path.as_str()) => {
                        p.diff_loading = false;
                        match res {
                            Ok(resp) => {
                                p.diff_find.update(resp.diff.as_deref().unwrap_or_default(), true);
                                p.change_diff = resp.diff;
                                p.change_binary = resp.binary.unwrap_or(false);
                                p.diff_error = None;
                            }
                            Err(err) => {
                                p.change_diff = None;
                                p.diff_find = Default::default();
                                p.diff_error = Some(err);
                            }
                        }
                    }
                    Some(_) => {}
                }
            }
            changed = true;
        }
        let mut first_changelog = None;
        if let Some((tab_id, target, res)) = p.local.changelogs_job.take() {
            if tab_id == id
                && p.target == target
            {
                p.changelogs_loading = false;
                match res {
                    Ok(resp) => {
                        p.changelogs = resp.files;
                        p.changelogs_error = None;
                        let selected = p.selected_changelog.as_ref().filter(|path| p.changelogs.contains(path));
                        first_changelog = selected.or_else(|| p.changelogs.first()).cloned();
                        if first_changelog.is_none() {
                            p.selected_changelog = None;
                            p.changelog_content = None;
                            p.changelog_error = None;
                        }
                    }
                    Err(err) => p.changelogs_error = Some(err),
                }
            }
            changed = true;
        }
        if let Some((tab_id, target, path, res)) = p.local.changelog_file_job.take() {
            if tab_id == id
                && p.target == target
                && p.selected_changelog.as_deref() == Some(path.as_str())
            {
                p.changelog_loading = false;
                match res {
                    Ok(file) => {
                        p.changelog_content = Some(file);
                        p.changelog_error = None;
                    }
                    Err(err) => p.changelog_error = Some(err),
                }
            }
            changed = true;
        }
        if let Some((tab_id, res)) = p.local.servers_job.take() {
            if tab_id == id
                && let Ok(resp) = res
            {
                p.servers = resp.servers;
            }
            changed = true;
        }
        changed |= p.extra.document.poll();
        if open_match && !p.search.open { self.open_folder_match(id); }
        if let Some(index) = hit { self.open_hit(id, index, false); }
        if prefer_branch { self.set_changes_scope(id, ChangesScope::Branch); }
        if let Some(path) = first_changelog { self.select_changelog(id, &path); }
        changed
    }

    pub fn poll(&mut self, catalog: &Catalog, open: bool) -> bool {
        let mut changed = self.poll_project_views(open);
        if let Some((id, result)) = self.office_job.take() && self.project_tab_mut(id).is_some() {
            match result {
                Ok(url) => self.request_open_url_in_browser(url),
                Err(error) => if let Some(p) = self.project_tab_mut(id) { p.file_error = Some(error); },
            }
            changed = true;
        }
        let active = self.active.filter(|_| open && self.picker.is_none());
        for (idx, tab) in self.tabs.iter_mut().enumerate() {
            if let WorkTabKind::Record(r) = &mut tab.kind { changed |= r.poll(&self.host, active == Some(idx)); }
        }
        if crate::browser::take_emptied()
            && let Some(slot) = self.browser_slot()
        {
            self.close_tab(slot);
            changed = true;
        }
        if open {
            self.sync_catalog(catalog);
        }
        if let Some(res) = self.capabilities_job.take() {
            match res {
                Ok(caps) => {
                    self.capabilities = Some(caps);
                    self.capabilities_error = None;
                }
                Err(err) => self.capabilities_error = Some(err),
            }
            changed = true;
        }
        if let Some(res) = self.projects_job.take() {
            match res {
                Ok(resp) => {
                    if self.host_projects != resp.projects {
                        self.ordered_projects.take();
                        self.host_projects = resp.projects;
                    }
                    self.projects_error = resp.error;
                }
                Err(err) => self.projects_error = Some(err),
            }
            changed = true;
        }
        for index in 0..self.tabs.len() {
            if matches!(self.tabs[index].kind, WorkTabKind::Project(_) | WorkTabKind::File(_)) {
                let id = self.tabs[index].id;
                changed |= self.poll_local_project(index, active == Some(index));
                if active == Some(index) {
                    self.refresh_visible_files(id);
                }
            }
        }
        for (index, tab) in self.tabs.iter_mut().enumerate() {
            if let WorkTabKind::Simulator(sim) = &mut tab.kind {
                let (inventory, error, repaint) = sim.remote.poll(&self.client, self.wake.clone(),
                    open && self.picker.is_none() && self.active == Some(index));
                if let Some(inventory) = inventory { sim.apply_inventory(inventory); }
                if let Some(error) = error { sim.action_error = Some(error); }
                changed |= repaint;
            }
        }
        if let Some((tab_id, inv)) = self.sim_inventory_job.take() {
            if let Some(sim) = self.find_simulator_mut(tab_id) {
                sim.loading = false;
                sim.apply_inventory(inv);
            }
            changed = true;
        }
        if let Some((tab_id, res)) = self.sim_action_job.take() {
            let mut should_refresh = false;
            if let Some(sim) = self.find_simulator_mut(tab_id) {
                sim.action_busy = false;
                match res {
                    Ok(msg) => {
                        sim.action_status = Some(msg);
                        sim.action_error = None;
                        should_refresh = true;
                    }
                    Err(err) => sim.action_error = Some(err),
                }
            }
            if should_refresh {
                self.load_simulator_inventory(tab_id);
            }
            changed = true;
        }
        if let Some((tab_id, res)) = self.sim_screenshot_job.take() {
            if let Some(sim) = self.find_simulator_mut(tab_id) {
                sim.screenshot_loading = false;
                match res {
                    Ok(bytes) => match rune::image::png_rgba_bytes(&bytes) {
                        Some((w, h, rgba)) => {
                            sim.screenshot = Some(rune::Pixels::from_rgba(w, h, rgba));
                            sim.screenshot_png = Some(bytes);
                            sim.action_status = Some("Captured screenshot.".into());
                            sim.action_error = None;
                        }
                        None => {
                            sim.action_error =
                                Some("Simulator returned an unreadable PNG image.".into());
                        }
                    },
                    Err(err) => sim.action_error = Some(err),
                }
            }
            changed = true;
        }
        changed
    }
}
