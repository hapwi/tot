//! Session-only locations. Re-read the registered workspace, never reuse
//! cached file bytes, jobs, access grants, confirmation state or device sessions.

use super::{ChangesScope, ProjectSubView, ProjectTab, WorkAreaState, WorkTab, WorkTabKind};
use crate::work_area_project::state::PullRequestState;
use crate::work_area_record::{Read, WorkRecord};
use std::time::Instant;

pub(super) enum Location {
    Context,
    Simulator,
    Record { key: String, title: String },
    Project(Box<ProjectLocation>),
}

pub(super) struct ProjectLocation {
    project: String,
    title: String,
    target: String,
    view: ProjectSubView,
    folder: String,
    folder_offset: usize,
    paged: bool,
    filter: String,
    selected_change: Option<String>,
    selected_changelog: Option<String>,
    file: Option<String>,
    separate: bool,
    changes: ChangesScope,
    pulls_only: bool,
    pull: Option<PullRequestState>,
}

impl ProjectLocation {
    fn matches(&self, project: &ProjectTab, separate: bool) -> bool {
        if self.separate != separate || self.project != project.project_id || self.pulls_only != project.pulls_only {
            return false;
        }
        if separate { return self.target == project.target && self.file == project.selected_file; }
        if !self.pulls_only { return true; }
        match (&self.pull, &project.extra.pull) {
            (Some(a), Some(b)) => a.same_pull(b),
            (None, None) => true,
            _ => false,
        }
    }
}

impl Location {
    fn matches(&self, kind: &WorkTabKind) -> bool {
        match (self, kind) {
            (Self::Context, WorkTabKind::Context(_)) | (Self::Simulator, WorkTabKind::Simulator(_)) => true,
            (Self::Record { key, .. }, WorkTabKind::Record(r)) => key == &r.data.key,
            (Self::Project(location), WorkTabKind::File(p)) => location.matches(p, true),
            (Self::Project(location), WorkTabKind::Project(p)) => location.matches(p, false),
            _ => false,
        }
    }
}

impl WorkAreaState {
    pub(super) fn remember_closed(&mut self, kind: WorkTabKind) {
        self.closed.retain(|(_, old)| !old.matches(&kind));
        let separate = matches!(kind, WorkTabKind::File(_));
        let location = match kind {
            WorkTabKind::Browser => return,
            WorkTabKind::Context(tab) => {
                self.remember_context(tab);
                Location::Context
            }
            WorkTabKind::Simulator(_) => Location::Simulator,
            WorkTabKind::Record(r) => Location::Record { key: r.data.key, title: r.data.title },
            WorkTabKind::File(p) | WorkTabKind::Project(p) => Location::Project(Box::new(ProjectLocation {
                project: p.project_id, title: p.project_title, target: p.target,
                view: p.view, folder: p.path, file: p.selected_file, separate,
                folder_offset: p.folder.offset, paged: p.folder.paged, filter: p.file_filter.text.clone(),
                selected_change: p.selected_change, selected_changelog: p.selected_changelog,
                changes: p.changes_scope, pulls_only: p.pulls_only,
                pull: p.extra.pull.map(PullRequestState::location),
            })),
        };
        self.closed.push_front((Instant::now(), location));
        self.closed.truncate(20);
    }

    pub(crate) fn last_closed(&self) -> Option<Instant> {
        self.closed.iter().find(|(_, loc)| !self.tabs.iter().any(|tab| loc.matches(&tab.kind))).map(|(at, _)| *at)
    }

    pub(crate) fn reopen_closed(&mut self, page_restored: bool) {
        if page_restored {
            self.show_browser();
            return;
        }
        while let Some((_, loc)) = self.closed.pop_front() {
            if self.tabs.iter().any(|tab| loc.matches(&tab.kind)) { continue; }
            match loc {
                Location::Context => self.open_context(),
                Location::Simulator => self.open_simulator(),
                Location::Record { key, title } => {
                    self.show_record(WorkRecord { key, title, ..Default::default() });
                    if let Some(tab) = self.active_tab() { self.read_record(tab.id, Read::Recent); }
                }
                Location::Project(location) => self.reopen_project(*location),
            }
            break;
        }
    }

    fn reopen_project(&mut self, location: ProjectLocation) {
        let mut project = ProjectTab::new(location.project, location.title);
        project.target = location.target;
        project.path = location.folder;
        project.folder.offset = location.folder_offset;
        project.folder.paged = location.paged;
        project.file_filter = rune::TextEdit::new(&location.filter);
        project.changes_scope = location.changes;
        if location.view == ProjectSubView::Changes {
            project.scope_chosen.insert(project.target.clone());
        }
        project.selected_changelog = location.selected_changelog;
        project.pulls_only = location.pulls_only;
        project.view = location.view;
        let detail = location.pull.is_some();
        project.extra.pull = location.pull;
        if let Some(wake) = &self.wake {
            project.local.set_waker(wake);
            project.extra.set_waker(wake);
        }
        let id = crate::browser_engine::next_tab_id();
        let kind = if location.separate { WorkTabKind::File(Box::new(project)) }
                   else { WorkTabKind::Project(Box::new(project)) };
        self.tabs.push(WorkTab { id, kind });
        self.select_tab(self.tabs.len() - 1);
        if !location.separate && !location.pulls_only {
            self.load_targets(id);
            self.load_servers(id);
        }
        if location.view == ProjectSubView::PullRequests && detail {
            self.load_pull_request(id);
        } else if !location.separate {
            self.set_project_view(id, location.view);
        }
        if location.view == ProjectSubView::Changes && let Some(file) = location.selected_change {
            self.select_change(id, &file);
        }
        if location.view == ProjectSubView::Files && let Some(file) = location.file {
            self.request_file(id, &file, true);
        }
    }
}
