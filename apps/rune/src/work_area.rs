//! Native Rune Work area: unified tabs for Project tools (project & branch pickers, Files,
//! Changes, Changelog), Agent tabs, Launcher, Simulator actions, and the embedded Browser.

use crate::{
    host::{Catalog, HistoryPage, Host, Worker},
    transcript::Message,
    work_area_client::{
        ChangeFile, ChangelogsResponse, ChangesResponse, FileEntry, FileResponse, FilesResponse,
        HostProject, LocalPreview, ProjectsResponse, ServersResponse, SimulatorAction,
        SimulatorDevice, SimulatorInventory, SimulatorSource, TargetsResponse, WorkAreaClient,
        WorkbenchCapabilities, WorkspaceTarget,
    },
};
use rune::{Key, KeyEvent, Latest, TextEdit, Tx};

pub use crate::work_area_view::view;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ProjectSubView {
    #[default]
    Files,
    Changes,
    Changelog,
}

impl ProjectSubView {
    pub fn label(self) -> &'static str {
        match self {
            Self::Files => "Files",
            Self::Changes => "Changes",
            Self::Changelog => "Changelog",
        }
    }
}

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
            Self::WorkingTree => "Working tree",
            Self::Branch => "Branch",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PickerKind {
    Project,
    Branch,
    Agent,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenChatTarget {
    pub project_id: String,
    pub thread_id: String,
}

pub struct ProjectTab {
    pub project_id: String,
    pub project_title: String,
    pub view: ProjectSubView,
    pub target: String,
    pub targets: Vec<WorkspaceTarget>,
    pub targets_loading: bool,
    pub targets_error: Option<String>,
    pub path: String,
    pub entries: Vec<FileEntry>,
    pub entries_truncated: bool,
    pub files_loading: bool,
    pub files_error: Option<String>,
    pub selected_file: Option<String>,
    pub file_content: Option<FileResponse>,
    pub file_image: Option<rune::Pixels>,
    pub file_loading: bool,
    pub file_error: Option<String>,
    pub wrap_lines: bool,
    pub render_markdown: bool,
    pub changes_scope: ChangesScope,
    pub changes_branch: String,
    pub changes_base_ref: Option<String>,
    pub changes_files: Vec<ChangeFile>,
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
    pub changelog_loading: bool,
    pub changelog_error: Option<String>,
    pub servers: Vec<LocalPreview>,
}

impl ProjectTab {
    fn new(project_id: String, project_title: String) -> Self {
        Self {
            project_id,
            project_title,
            view: ProjectSubView::Files,
            target: "checkout".into(),
            targets: vec![],
            targets_loading: false,
            targets_error: None,
            path: String::new(),
            entries: vec![],
            entries_truncated: false,
            files_loading: false,
            files_error: None,
            selected_file: None,
            file_content: None,
            file_image: None,
            file_loading: false,
            file_error: None,
            wrap_lines: true,
            render_markdown: true,
            changes_scope: ChangesScope::WorkingTree,
            changes_branch: String::new(),
            changes_base_ref: None,
            changes_files: vec![],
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

pub struct AgentTab {
    pub project_bot_id: String,
    pub project_name: String,
    pub thread_id: String,
    pub title: String,
    pub role: Option<String>,
    pub status: String,
    pub attention: Option<String>,
    pub messages: Vec<Message>,
    pub loading: bool,
    pub error: Option<String>,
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
    pub screenshot_loading: bool,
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
            screenshot_loading: false,
        }
    }
}

pub enum WorkTabKind {
    Browser,
    Project(Box<ProjectTab>),
    Agent(Box<AgentTab>),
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
            WorkTabKind::Project(p) => p.project_title.clone(),
            WorkTabKind::Agent(a) => a.title.clone(),
            WorkTabKind::Simulator(_) => "Simulator".into(),
        }
    }
}

pub struct WorkAreaState {
    client: WorkAreaClient,
    host: Host,
    wake: Option<rune::Waker>,
    pub tabs: Vec<WorkTab>,
    /// `None` shows the Launcher.
    pub active: Option<usize>,
    next_tab_id: u64,
    pub picker: Option<PickerKind>,
    pub picker_filter: TextEdit,
    pub capabilities: Option<WorkbenchCapabilities>,
    pub capabilities_error: Option<String>,
    pub host_projects: Vec<HostProject>,
    pub projects_error: Option<String>,
    pub catalog_projects: Vec<HostProject>,
    pub catalog_agents: Vec<AgentCandidate>,
    pub context_project_id: Option<String>,
    pending_open_page: Option<OpenChatTarget>,
    pending_open_url: Option<String>,

    capabilities_job: Latest<Result<WorkbenchCapabilities, String>>,
    projects_job: Latest<Result<ProjectsResponse, String>>,
    targets_job: Latest<(u64, Result<TargetsResponse, String>)>,
    files_job: Latest<(u64, String, String, Result<FilesResponse, String>)>,
    file_job: Latest<(u64, String, String, Result<FileResponse, String>)>,
    image_job: Latest<(u64, String, String, Result<Vec<u8>, String>)>,
    changes_job: Latest<(u64, String, ChangesScope, Option<String>, Result<ChangesResponse, String>)>,
    changelogs_job: Latest<(u64, String, Result<ChangelogsResponse, String>)>,
    changelog_file_job: Latest<(u64, String, String, Result<FileResponse, String>)>,
    servers_job: Latest<(u64, Result<ServersResponse, String>)>,
    agent_history_job: Latest<(u64, Result<HistoryPage, String>)>,
    sim_inventory_job: Latest<(u64, SimulatorInventory)>,
    sim_action_job: Latest<(u64, Result<String, String>)>,
    sim_screenshot_job: Latest<(u64, Result<Vec<u8>, String>)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentCandidate {
    pub project_bot_id: String,
    pub project_name: String,
    pub thread_id: String,
    pub title: String,
    pub role: Option<String>,
    pub status: String,
    pub attention: Option<String>,
}

impl WorkAreaState {
    pub fn new(client: WorkAreaClient, host: Host) -> Self {
        Self {
            client,
            host,
            wake: None,
            tabs: vec![],
            active: None,
            next_tab_id: 1,
            picker: None,
            picker_filter: TextEdit::new(""),
            capabilities: None,
            capabilities_error: None,
            host_projects: vec![],
            projects_error: None,
            catalog_projects: vec![],
            catalog_agents: vec![],
            context_project_id: None,
            pending_open_page: None,
            pending_open_url: None,
            capabilities_job: Latest::default(),
            projects_job: Latest::default(),
            targets_job: Latest::default(),
            files_job: Latest::default(),
            file_job: Latest::default(),
            image_job: Latest::default(),
            changes_job: Latest::default(),
            changelogs_job: Latest::default(),
            changelog_file_job: Latest::default(),
            servers_job: Latest::default(),
            agent_history_job: Latest::default(),
            sim_inventory_job: Latest::default(),
            sim_action_job: Latest::default(),
            sim_screenshot_job: Latest::default(),
        }
    }

    pub fn set_client(&mut self, client: WorkAreaClient) {
        self.client = client;
    }

    pub fn set_waker(&mut self, wake: rune::Waker) {
        self.capabilities_job.set_waker(wake.clone());
        self.projects_job.set_waker(wake.clone());
        self.targets_job.set_waker(wake.clone());
        self.files_job.set_waker(wake.clone());
        self.file_job.set_waker(wake.clone());
        self.image_job.set_waker(wake.clone());
        self.changes_job.set_waker(wake.clone());
        self.changelogs_job.set_waker(wake.clone());
        self.changelog_file_job.set_waker(wake.clone());
        self.servers_job.set_waker(wake.clone());
        self.agent_history_job.set_waker(wake.clone());
        self.sim_inventory_job.set_waker(wake.clone());
        self.sim_action_job.set_waker(wake.clone());
        self.sim_screenshot_job.set_waker(wake.clone());
        self.wake = Some(wake);
    }

    /// True ONLY when the native embedded WebKit browser should be visible inside the window.
    /// Returns false when viewing Launcher, Project tools, Agent tabs, Simulator, or any picker.
    pub fn is_browser_visible(&self) -> bool {
        self.picker.is_none()
            && matches!(self.active_tab().map(|t| &t.kind), Some(WorkTabKind::Browser))
    }

    pub fn active_tab(&self) -> Option<&WorkTab> {
        self.active.and_then(|i| self.tabs.get(i))
    }

    pub fn active_tab_mut(&mut self) -> Option<&mut WorkTab> {
        self.active.and_then(|i| self.tabs.get_mut(i))
    }

    pub fn take_open_page(&mut self) -> Option<OpenChatTarget> {
        self.pending_open_page.take()
    }

    pub fn take_open_url(&mut self) -> Option<String> {
        self.pending_open_url.take()
    }

    pub fn request_open_in_chat(&mut self, project_id: String, thread_id: String) {
        self.pending_open_page = Some(OpenChatTarget {
            project_id,
            thread_id,
        });
    }

    pub fn request_open_url_in_browser(&mut self, url: String) {
        self.open_browser();
        self.pending_open_url = Some(url);
    }

    pub fn on_open(&mut self, current_project_id: Option<String>, catalog: &Catalog) {
        self.context_project_id = current_project_id;
        self.sync_catalog(catalog);
        if self.capabilities.is_none() && !self.capabilities_job.is_pending() {
            self.load_capabilities();
        }
        if self.host_projects.is_empty() && !self.projects_job.is_pending() {
            self.load_projects();
        }
    }

    pub fn sync_catalog(&mut self, catalog: &Catalog) {
        let mut projects = Vec::new();
        let mut agents = Vec::new();
        for bot in &catalog.project_bots {
            if let Some(pid) = &bot.project_id {
                projects.push(HostProject {
                    id: pid.clone(),
                    title: bot.name.clone(),
                    workspace_root: None,
                });
            }
            for worker in &bot.workers {
                agents.push(AgentCandidate {
                    project_bot_id: bot.id.clone(),
                    project_name: bot.name.clone(),
                    thread_id: worker.thread_id.clone(),
                    title: worker.task_title(),
                    role: worker.role(),
                    status: worker.run.status.clone(),
                    attention: worker.run.attention.clone(),
                });
            }
        }
        self.catalog_projects = projects;
        self.catalog_agents = agents;

        // Update live status/attention on any open Agent tabs.
        for tab in &mut self.tabs {
            if let WorkTabKind::Agent(agent) = &mut tab.kind
                && let Some(live) = self
                    .catalog_agents
                    .iter()
                    .find(|a| a.thread_id == agent.thread_id)
            {
                agent.status = live.status.clone();
                agent.attention = live.attention.clone();
                agent.title = live.title.clone();
                agent.role = live.role.clone();
            }
        }
    }

    /// Available projects combining `/api/projects` and `Catalog.project_bots`, preferring
    /// authorized projects when capabilities report them.
    pub fn available_projects(&self) -> Vec<HostProject> {
        let mut result: Vec<HostProject> = Vec::new();
        for p in self.host_projects.iter().chain(&self.catalog_projects) {
            if !result.iter().any(|existing| existing.id == p.id) {
                result.push(p.clone());
            }
        }
        if let Some(caps) = &self.capabilities
            && !caps.authorized_project_ids.is_empty()
        {
            result.sort_by_key(|p| {
                let auth = caps.authorized_project_ids.contains(&p.id);
                let current = self.context_project_id.as_deref() == Some(p.id.as_str());
                (!current, !auth, p.title.to_lowercase())
            });
        } else {
            result.sort_by_key(|p| {
                let current = self.context_project_id.as_deref() == Some(p.id.as_str());
                (!current, p.title.to_lowercase())
            });
        }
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
            && p.targets.is_empty()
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
        self.tabs.remove(index);
        self.active = match self.active {
            None => None,
            Some(_) if self.tabs.is_empty() => None,
            Some(cur) if cur == index => Some(index.min(self.tabs.len() - 1)),
            Some(cur) if cur > index => Some(cur - 1),
            Some(cur) => Some(cur),
        };
    }

    pub fn open_browser(&mut self) {
        self.picker = None;
        if let Some(i) = self
            .tabs
            .iter()
            .position(|t| matches!(t.kind, WorkTabKind::Browser))
        {
            self.active = Some(i);
            return;
        }
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Browser,
        });
        self.active = Some(self.tabs.len() - 1);
    }

    pub fn open_project(&mut self, project_id: &str, project_title: &str) {
        self.picker = None;
        if let Some(i) = self.tabs.iter().position(|t| match &t.kind {
            WorkTabKind::Project(p) => p.project_id == project_id,
            _ => false,
        }) {
            self.active = Some(i);
            return;
        }
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Project(Box::new(ProjectTab::new(
                project_id.to_owned(),
                project_title.to_owned(),
            ))),
        });
        self.active = Some(self.tabs.len() - 1);
        self.load_targets(id);
        self.load_files(id, "");
        self.load_servers(id);
    }

    pub fn open_agent(&mut self, candidate: &AgentCandidate) {
        self.picker = None;
        if let Some(i) = self.tabs.iter().position(|t| match &t.kind {
            WorkTabKind::Agent(a) => a.thread_id == candidate.thread_id,
            _ => false,
        }) {
            self.active = Some(i);
            let tab_id = self.tabs[i].id;
            self.load_agent_history(tab_id);
            return;
        }
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Agent(Box::new(AgentTab {
                project_bot_id: candidate.project_bot_id.clone(),
                project_name: candidate.project_name.clone(),
                thread_id: candidate.thread_id.clone(),
                title: candidate.title.clone(),
                role: candidate.role.clone(),
                status: candidate.status.clone(),
                attention: candidate.attention.clone(),
                messages: vec![],
                loading: false,
                error: None,
            })),
        });
        self.active = Some(self.tabs.len() - 1);
        self.load_agent_history(id);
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
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(WorkTab {
            id,
            kind: WorkTabKind::Simulator(Box::new(SimulatorTab::default())),
        });
        self.active = Some(self.tabs.len() - 1);
        self.load_simulator_inventory(id);
    }

    fn find_project_mut(&mut self, tab_id: u64) -> Option<&mut ProjectTab> {
        self.tabs.iter_mut().find_map(|t| {
            if t.id == tab_id
                && let WorkTabKind::Project(p) = &mut t.kind
            {
                Some(p.as_mut())
            } else {
                None
            }
        })
    }

    fn find_agent_mut(&mut self, tab_id: u64) -> Option<&mut AgentTab> {
        self.tabs.iter_mut().find_map(|t| {
            if t.id == tab_id
                && let WorkTabKind::Agent(a) = &mut t.kind
            {
                Some(a.as_mut())
            } else {
                None
            }
        })
    }

    fn find_simulator_mut(&mut self, tab_id: u64) -> Option<&mut SimulatorTab> {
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

    pub fn load_targets(&mut self, tab_id: u64) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        p.targets_loading = true;
        p.targets_error = None;
        let client = self.client.clone();
        self.targets_job
            .request((tab_id, project_id), move |(id, pid)| {
                (id, client.targets(&pid))
            });
    }

    pub fn load_servers(&mut self, tab_id: u64) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let client = self.client.clone();
        self.servers_job
            .request((tab_id, project_id), move |(id, pid)| {
                (id, client.servers(&pid))
            });
    }

    pub fn load_files(&mut self, tab_id: u64, dir_path: &str) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let path = dir_path.to_owned();
        p.path = path.clone();
        p.files_loading = true;
        p.files_error = None;
        let client = self.client.clone();
        self.files_job.request(
            (tab_id, project_id, target, path),
            move |(id, pid, tgt, dir)| {
                let res = client.files(&pid, &dir, &tgt);
                (id, tgt, dir, res)
            },
        );
    }

    pub fn open_file(&mut self, tab_id: u64, file_path: &str) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let path = file_path.to_owned();
        p.view = ProjectSubView::Files;
        p.selected_file = Some(path.clone());
        p.file_content = None;
        p.file_image = None;
        p.file_loading = true;
        p.file_error = None;
        let client = self.client.clone();
        self.file_job.request(
            (tab_id, project_id, target, path),
            move |(id, pid, tgt, file)| {
                let res = client.file(&pid, &file, &tgt);
                (id, tgt, file, res)
            },
        );
    }

    pub fn clear_selected_file(&mut self, tab_id: u64) {
        if let Some(p) = self.find_project_mut(tab_id) {
            p.selected_file = None;
            p.file_content = None;
            p.file_image = None;
            p.file_error = None;
            p.file_loading = false;
        }
    }

    pub fn toggle_wrap(&mut self, tab_id: u64) {
        if let Some(p) = self.find_project_mut(tab_id) {
            p.wrap_lines = !p.wrap_lines;
        }
    }

    pub fn toggle_markdown(&mut self, tab_id: u64) {
        if let Some(p) = self.find_project_mut(tab_id) {
            p.render_markdown = !p.render_markdown;
        }
    }

    pub fn load_changes(&mut self, tab_id: u64) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let scope = p.changes_scope;
        p.changes_loading = true;
        p.changes_error = None;
        let client = self.client.clone();
        self.changes_job.request(
            (tab_id, project_id, target, scope, None::<String>),
            move |(id, pid, tgt, sc, path)| {
                let res = client.changes(&pid, &tgt, sc.wire_value(), path.as_deref());
                (id, tgt, sc, path, res)
            },
        );
    }

    pub fn select_change(&mut self, tab_id: u64, file_path: &str) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let scope = p.changes_scope;
        let path = file_path.to_owned();
        p.selected_change = Some(path.clone());
        p.change_diff = None;
        p.change_binary = false;
        p.diff_loading = true;
        p.diff_error = None;
        let client = self.client.clone();
        self.changes_job.request(
            (tab_id, project_id, target, scope, Some(path)),
            move |(id, pid, tgt, sc, path)| {
                let res = client.changes(&pid, &tgt, sc.wire_value(), path.as_deref());
                (id, tgt, sc, path, res)
            },
        );
    }

    pub fn clear_selected_change(&mut self, tab_id: u64) {
        if let Some(p) = self.find_project_mut(tab_id) {
            p.selected_change = None;
            p.change_diff = None;
            p.diff_error = None;
            p.diff_loading = false;
        }
    }

    pub fn set_changes_scope(&mut self, tab_id: u64, scope: ChangesScope) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        if p.changes_scope == scope {
            return;
        }
        p.changes_scope = scope;
        p.selected_change = None;
        p.change_diff = None;
        p.diff_error = None;
        self.load_changes(tab_id);
    }

    pub fn load_changelogs(&mut self, tab_id: u64) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        p.changelogs_loading = true;
        p.changelogs_error = None;
        let client = self.client.clone();
        self.changelogs_job
            .request((tab_id, project_id, target), move |(id, pid, tgt)| {
                let res = client.changelogs(&pid, &tgt);
                (id, tgt, res)
            });
    }

    pub fn select_changelog(&mut self, tab_id: u64, path: &str) {
        let Some(p) = self.find_project_mut(tab_id) else {
            return;
        };
        let project_id = p.project_id.clone();
        let target = p.target.clone();
        let file = path.to_owned();
        p.selected_changelog = Some(file.clone());
        p.changelog_content = None;
        p.changelog_loading = true;
        p.changelog_error = None;
        let client = self.client.clone();
        self.changelog_file_job.request(
            (tab_id, project_id, target, file),
            move |(id, pid, tgt, path)| {
                let res = client.file(&pid, &path, &tgt);
                (id, tgt, path, res)
            },
        );
    }

    pub fn set_project_view(&mut self, tab_id: u64, view: ProjectSubView) {
        let needs_load = {
            let Some(p) = self.find_project_mut(tab_id) else {
                return;
            };
            p.view = view;
            match view {
                ProjectSubView::Files => p.entries.is_empty() && !p.files_loading,
                ProjectSubView::Changes => !p.changes_loading,
                ProjectSubView::Changelog => p.changelogs.is_empty() && !p.changelogs_loading,
            }
        };
        if needs_load {
            match view {
                ProjectSubView::Files => {
                    let path = self
                        .find_project_mut(tab_id)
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
                p.target = target_id.to_owned();
                p.path.clear();
                p.entries.clear();
                p.selected_file = None;
                p.file_content = None;
                p.file_image = None;
                p.file_error = None;
                p.changes_files.clear();
                p.selected_change = None;
                p.change_diff = None;
                p.diff_error = None;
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
            ProjectSubView::Files => self.load_files(tab_id, ""),
            ProjectSubView::Changes => self.load_changes(tab_id),
            ProjectSubView::Changelog => self.load_changelogs(tab_id),
        }
    }

    pub fn load_agent_history(&mut self, tab_id: u64) {
        let Some(agent) = self.find_agent_mut(tab_id) else {
            return;
        };
        let thread_id = agent.thread_id.clone();
        agent.loading = true;
        agent.error = None;
        let host = self.host.clone();
        self.agent_history_job
            .request((tab_id, thread_id), move |(id, thr)| {
                (id, host.history_page(Some(&thr), false, None))
            });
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
        let Some((source, device_id)) = self.find_simulator_mut(tab_id).and_then(|sim| {
            let dev_id = sim
                .selected_device_id
                .clone()
                .or_else(|| sim.devices.first().map(|d| d.id.clone()))
                .unwrap_or_default();
            sim.action_busy = true;
            sim.action_error = None;
            sim.action_status = None;
            Some((sim.source, dev_id))
        }) else {
            return;
        };
        let client = self.client.clone();
        self.sim_action_job
            .request((tab_id, device_id, action), move |(id, dev, act)| {
                (id, client.simulator_action(source, &dev, act))
            });
    }

    pub fn capture_simulator_screenshot(&mut self, tab_id: u64) {
        let Some((source, host_id, device_id)) = self.find_simulator_mut(tab_id).and_then(|sim| {
            let dev = sim
                .selected_device_id
                .as_deref()
                .and_then(|id| sim.devices.iter().find(|d| d.id == id))
                .or_else(|| sim.devices.first())?;
            let info = (sim.source, dev.host_id.clone(), dev.id.clone());
            sim.screenshot_loading = true;
            sim.action_error = None;
            Some(info)
        }) else {
            return;
        };
        let client = self.client.clone();
        self.sim_screenshot_job.request(
            (tab_id, host_id, device_id),
            move |(id, host, dev)| (id, client.simulator_screenshot(source, &host, &dev)),
        );
    }

    /// Handles Escape inside Work area. Returns true if an overlay picker was closed.
    pub fn on_escape(&mut self) -> bool {
        if self.picker.is_some() {
            self.picker = None;
            return true;
        }
        false
    }

    /// Handles keyboard shortcuts when Work area is open and the embedded Browser is NOT visible.
    pub fn on_key(&mut self, ev: &KeyEvent, _tx: &mut Tx) -> bool {
        if ev.is_command('w') && self.active.is_some() {
            if let Some(i) = self.active {
                self.close_tab(i);
            }
            return true;
        }
        if ev.key == Key::Tab && ev.mods.ctrl && !self.tabs.is_empty() {
            let next = match self.active {
                None => 0,
                Some(i) if ev.mods.shift => (i + self.tabs.len() - 1) % self.tabs.len(),
                Some(i) => (i + 1) % self.tabs.len(),
            };
            self.select_tab(next);
            return true;
        }
        // Launcher single-key shortcuts when no modifiers and no picker is open.
        if self.active.is_none()
            && self.picker.is_none()
            && !ev.mods.cmd
            && !ev.mods.ctrl
            && !ev.mods.alt
            && !ev.mods.shift
        {
            if let Key::Text(ref ch) = ev.key {
                match ch.to_ascii_lowercase().as_str() {
                    "p" => {
                        let projects = self.available_projects();
                        if projects.len() == 1 {
                            self.open_project(&projects[0].id, &projects[0].title);
                        } else {
                            self.open_picker(PickerKind::Project);
                        }
                        return true;
                    }
                    "b" => {
                        self.open_browser();
                        return true;
                    }
                    "s" => {
                        self.open_simulator();
                        return true;
                    }
                    "a" => {
                        self.open_picker(PickerKind::Agent);
                        return true;
                    }
                    _ => {}
                }
            }
        }
        false
    }

    /// Polls all in-flight workbench and simulator requests.
    pub fn poll(&mut self, catalog: &Catalog, open: bool) -> bool {
        let mut changed = false;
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
                    self.host_projects = resp.projects;
                    self.projects_error = resp.error;
                }
                Err(err) => self.projects_error = Some(err),
            }
            changed = true;
        }
        if let Some((tab_id, res)) = self.targets_job.take() {
            if let Some(p) = self.find_project_mut(tab_id) {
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
        if let Some((tab_id, target, dir, res)) = self.files_job.take() {
            if let Some(p) = self.find_project_mut(tab_id)
                && p.target == target
                && p.path == dir
            {
                p.files_loading = false;
                match res {
                    Ok(resp) => {
                        p.entries = resp.entries;
                        p.entries_truncated = resp.truncated;
                        p.files_error = None;
                    }
                    Err(err) => p.files_error = Some(err),
                }
            }
            changed = true;
        }
        if let Some((tab_id, target, path, res)) = self.file_job.take() {
            let mut fetch_image = None;
            if let Some(p) = self.find_project_mut(tab_id)
                && p.target == target
                && p.selected_file.as_deref() == Some(path.as_str())
            {
                p.file_loading = false;
                match res {
                    Ok(file) => {
                        if file.kind == "image"
                            && file.mime_type.as_deref() == Some("image/png")
                        {
                            fetch_image = Some((p.project_id.clone(), target.clone(), path.clone()));
                        }
                        p.file_content = Some(file);
                        p.file_error = None;
                    }
                    Err(err) => p.file_error = Some(err),
                }
            }
            if let Some((pid, tgt, pth)) = fetch_image {
                let client = self.client.clone();
                self.image_job
                    .request((tab_id, pid, tgt, pth), move |(id, pid, tgt, pth)| {
                        let res = client.content_bytes(&pid, &pth, &tgt);
                        (id, tgt, pth, res)
                    });
            }
            changed = true;
        }
        if let Some((tab_id, target, path, res)) = self.image_job.take() {
            if let Some(p) = self.find_project_mut(tab_id)
                && p.target == target
                && p.selected_file.as_deref() == Some(path.as_str())
                && let Ok(bytes) = res
                && let Some((w, h, rgba)) = rune::image::png_rgba_bytes(&bytes)
            {
                p.file_image = Some(rune::Pixels::from_rgba(w, h, rgba));
            }
            changed = true;
        }
        if let Some((tab_id, target, scope, path, res)) = self.changes_job.take() {
            if let Some(p) = self.find_project_mut(tab_id)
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
                                p.changes_files = resp.files;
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
                                p.change_diff = resp.diff;
                                p.change_binary = resp.binary.unwrap_or(false);
                                p.diff_error = None;
                            }
                            Err(err) => p.diff_error = Some(err),
                        }
                    }
                    Some(_) => {}
                }
            }
            changed = true;
        }
        if let Some((tab_id, target, res)) = self.changelogs_job.take() {
            let mut first_changelog = None;
            if let Some(p) = self.find_project_mut(tab_id)
                && p.target == target
            {
                p.changelogs_loading = false;
                match res {
                    Ok(resp) => {
                        p.changelogs = resp.files;
                        p.changelogs_error = None;
                        if p.selected_changelog.is_none()
                            && let Some(first) = p.changelogs.first()
                        {
                            first_changelog = Some(first.clone());
                        }
                    }
                    Err(err) => p.changelogs_error = Some(err),
                }
            }
            if let Some(path) = first_changelog {
                self.select_changelog(tab_id, &path);
            }
            changed = true;
        }
        if let Some((tab_id, target, path, res)) = self.changelog_file_job.take() {
            if let Some(p) = self.find_project_mut(tab_id)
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
        if let Some((tab_id, res)) = self.servers_job.take() {
            if let Some(p) = self.find_project_mut(tab_id)
                && let Ok(resp) = res
            {
                p.servers = resp.servers;
            }
            changed = true;
        }
        if let Some((tab_id, res)) = self.agent_history_job.take() {
            if let Some(agent) = self.find_agent_mut(tab_id) {
                agent.loading = false;
                match res {
                    Ok(page) => {
                        agent.messages = page.messages;
                        agent.error = None;
                    }
                    Err(err) => agent.error = Some(err),
                }
            }
            changed = true;
        }
        if let Some((tab_id, inv)) = self.sim_inventory_job.take() {
            if let Some(sim) = self.find_simulator_mut(tab_id) {
                sim.loading = false;
                sim.source = inv.source;
                sim.notice = inv.notice;
                sim.devices = inv.devices;
                if sim
                    .selected_device_id
                    .as_deref()
                    .is_none_or(|id| !sim.devices.iter().any(|d| d.id == id))
                {
                    sim.selected_device_id = sim.devices.first().map(|d| d.id.clone());
                }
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

/// Helper to build `AgentCandidate` from a `Worker` directly (used by tests and callers).
pub fn candidate_from_worker(
    project_bot_id: &str,
    project_name: &str,
    worker: &Worker,
) -> AgentCandidate {
    AgentCandidate {
        project_bot_id: project_bot_id.to_owned(),
        project_name: project_name.to_owned(),
        thread_id: worker.thread_id.clone(),
        title: worker.task_title(),
        role: worker.role(),
        status: worker.run.status.clone(),
        attention: worker.run.attention.clone(),
    }
}
