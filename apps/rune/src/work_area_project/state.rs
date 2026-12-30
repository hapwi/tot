//! State and host requests for the project views the Work area gained with Tot 0.79: Brief,
//! Pull requests (list, detail, files, checks, commits and the user's pull request actions),
//! and the project's live dev links.

use super::models::{
    Brief, LivePage, PULL_REQUEST_PAGE, PatchResponse, PullRequestAction, PullRequestDetail,
    PullRequestFilter, PullRequestList,
};
use super::patch::PatchSet;
pub(crate) use super::artifact::ProjectArtifact;
use super::avatars::PullAvatars;
use crate::{
    work_area::{ProjectSubView, ProjectTab, WorkAreaState, WorkTab, WorkTabKind},
    work_area_client::{WorkAreaClient, WorkAreaReadError},
};
use rune::{Latest, TextEdit};
use std::time::{Duration, Instant};

/// How often the Live pages list is reread while a New tab's start page is on screen.
pub const LIVE_PAGES_NEW_TAB: Duration = Duration::from_millis(1500);
/// How often it is reread while a project tab, whose header names dev links, is on screen.
pub const LIVE_PAGES_PROJECT: Duration = Duration::from_secs(6);
/// A failed read keeps the last verified list this long; a server is not gone because one
/// discovery pass failed.
const LIVE_PAGES_KEPT: Duration = Duration::from_secs(30);
const PULL_REFRESH: Duration = Duration::from_secs(15);
const PULL_RETRY: Duration = Duration::from_secs(30);

#[cfg(test)]
mod tests;
mod review;

/// The detail view's sections, as GitHub names them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PullRequestTab {
    #[default]
    Conversation,
    Files,
    Checks,
    Commits,
}

impl PullRequestTab {
    pub const ALL: [PullRequestTab; 4] =
        [Self::Conversation, Self::Files, Self::Checks, Self::Commits];
    pub fn label(self) -> &'static str {
        match self {
            Self::Conversation => "Summary",
            Self::Files => "Files",
            Self::Checks => "Checks",
            Self::Commits => "Commits",
        }
    }
}

/// The pull request list: its filter, search and how many rows to ask for.
pub struct PullRequestListState {
    pub filter: PullRequestFilter,
    pub search: TextEdit,
    /// The search the shown list answers; the field may be ahead of it while typing.
    pub applied_search: String,
    pub limit: u32,
    pub list: Option<PullRequestList>,
    /// `filter|search` the shown list answers, so a stale list never reads as current.
    pub list_key: String,
    pub loading: bool,
    pub error: Option<String>,
    next_refresh: Option<Instant>,
}

impl Default for PullRequestListState {
    fn default() -> Self {
        Self {
            filter: PullRequestFilter::Open,
            search: TextEdit::new(""),
            applied_search: String::new(),
            limit: PULL_REQUEST_PAGE,
            list: None,
            list_key: String::new(),
            loading: false,
            error: None,
            next_refresh: None,
        }
    }
}

impl PullRequestListState {
    pub fn key(&self) -> String {
        format!("{}|{}", self.filter.wire(), self.applied_search)
    }
    /// The list to show: the current answer, or the previous one while the same query reloads.
    pub fn shown(&self) -> Option<&PullRequestList> {
        self.list.as_ref().filter(|_| self.list_key == self.key())
    }
}

/// One opened pull request.
pub struct PullRequestState {
    pub(super) origin_chat: Option<crate::Page>,
    pub number: u64,
    pub(super) repository: Option<String>,
    pub(super) source: bool,
    pub detail: Option<PullRequestDetail>,
    pub loading: bool,
    pub error: Option<String>,
    next_refresh: Option<Instant>,
    pub tab: PullRequestTab,
    /// The changed file open full height, or the file list.
    pub file: Option<String>,
    pub(super) viewed: std::collections::HashSet<String>,
    pub(super) hide_viewed: bool,
    /// Per-file patches for the current base and head revisions.
    patches: Option<(String, PatchSet)>,
    pub patch_loading: bool,
    pub patch_error: Option<String>,
    pub wrap_diff: bool,
    pub(super) diff_view: DiffView,
    pub(super) diff_page: usize,
    pub comment: TextEdit,
    pub(crate) review: review::DraftReview,
    /// The action in flight (`comment`, `merge`, …); every action waits for it.
    pub busy: Option<&'static str>,
    pub action_error: Option<String>,
    /// What the last accepted action did, from the refreshed pull request.
    pub notice: Option<String>,
    pub merge_method: String,
    /// The merge waits for a second, explicit confirmation naming its method.
    pub confirming_merge: bool,
    pub choosing_method: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum DiffView {
    #[default]
    Review,
    RawFile,
    RawPr,
}

impl PullRequestState {
    /// Keep navigation only. A closed tab must never retain a response, a
    /// confirmation or an action that could run when the user opens it again.
    pub(crate) fn location(self) -> Self {
        Self {
            source: self.source, repository: self.repository, origin_chat: self.origin_chat,
            tab: self.tab, file: self.file, wrap_diff: self.wrap_diff,
            ..Self::new(self.number)
        }
    }

    pub(crate) fn same_pull(&self, other: &Self) -> bool {
        self.source == other.source && self.number == other.number && self.repository == other.repository
    }

    fn forge(&self) -> &'static str {
        if self.source { "source.tanstack.com" } else { "github.com" }
    }

    fn new(number: u64) -> Self {
        Self {
            number,
            origin_chat: None,
            repository: None,
            source: false,
            detail: None,
            loading: false,
            error: None,
            next_refresh: None,
            tab: PullRequestTab::Conversation,
            file: None,
            viewed: Default::default(),
            hide_viewed: false,
            patches: None,
            patch_loading: false,
            patch_error: None,
            wrap_diff: true,
            diff_view: DiffView::Review,
            diff_page: 0,
            comment: TextEdit::new(""),
            review: Default::default(),
            busy: None,
            action_error: None,
            notice: None,
            merge_method: String::new(),
            confirming_merge: false,
            choosing_method: false,
        }
    }

    pub(super) fn current_patches(&self) -> Option<&PatchSet> {
        let (head, patches) = self.patches.as_ref()?;
        (head == &self.detail.as_ref()?.head_sha).then_some(patches)
    }

    #[cfg(test)]
    pub(crate) fn patch_for(&self, path: &str) -> Option<&str> {
        self.current_patches()?.file(path).map(|patch| patch.raw())
    }
}

/// Per-project state for the views in this module, kept on the project's Work area tab.
#[derive(Default)]
pub struct ProjectExtra {
    pub brief: Option<Brief>,
    pub brief_loading: bool,
    pub brief_error: Option<String>,
    pub artifact_loading: Option<String>,
    pub artifact_error: Option<String>,
    artifact_ready: Option<(WorkAreaClient, ProjectArtifact)>,
    pub pulls: PullRequestListState,
    pub pull: Option<PullRequestState>,
    pub(super) avatars: PullAvatars,
    pub document: super::document::ProjectDocument,
    jobs: DetailJobs,
}

/// Requests belong to their project tab so working in one project cannot cancel another.
struct DetailJobs {
    brief: Latest<Result<Brief, String>>,
    artifact: Latest<(WorkAreaClient, Result<ProjectArtifact, String>)>,
    pulls: Latest<(String, Result<PullRequestList, WorkAreaReadError>)>,
    pulls_search: Latest<(String, Result<PullRequestList, WorkAreaReadError>)>,
    pull: Latest<(u64, Result<PullRequestDetail, WorkAreaReadError>)>,
    patch: Latest<(u64, String, String, Result<PatchSet, String>)>,
    action: Latest<(u64, &'static str, Result<PullRequestDetail, String>)>,
}

impl Default for DetailJobs {
    fn default() -> Self {
        Self {
            brief: Latest::default(),
            artifact: Latest::default(),
            pulls: Latest::default(),
            pulls_search: Latest::default().debounce(Duration::from_millis(350)),
            pull: Latest::default(),
            patch: Latest::default(),
            action: Latest::default(),
        }
    }
}

impl ProjectExtra {
    pub(crate) fn reset_pulls(&mut self, wake: Option<&rune::Waker>) {
        self.jobs.pulls.cancel();
        self.jobs.pulls_search.cancel();
        self.jobs.pull.cancel();
        self.jobs.patch.cancel();
        self.jobs.action.cancel();
        self.pulls = PullRequestListState::default();
        self.pull = None;
        self.avatars = PullAvatars::default();
        if let Some(wake) = wake {
            self.avatars.set_waker(wake);
        }
    }

    pub fn set_waker(&self, wake: &rune::Waker) {
        self.jobs.brief.set_waker(wake.clone());
        self.jobs.artifact.set_waker(wake.clone());
        self.avatars.set_waker(wake);
        self.document.set_waker(wake);
        self.jobs.pulls.set_waker(wake.clone());
        self.jobs.pulls_search.set_waker(wake.clone());
        self.jobs.pull.set_waker(wake.clone());
        self.jobs.patch.set_waker(wake.clone());
        self.jobs.action.set_waker(wake.clone());
    }
}

#[derive(Default)]
pub struct ProjectJobs {
    live_job: Latest<Result<Vec<LivePage>, String>>,
    pub live_pages: Vec<LivePage>,
    live_verified: Option<Instant>,
    live_due: Option<Instant>,
    reference: Option<String>,
}

impl ProjectJobs {
    pub fn set_waker(&self, wake: rune::Waker) {
        self.live_job.set_waker(wake);
    }
}

fn pr_number(number: u64) -> String {
    number.to_string()
}

impl WorkAreaState {
    pub(crate) fn inset_pull_project(&self) -> Option<(u64, &ProjectTab)> {
        let tab = self.inset_pulls.as_ref()?;
        match &tab.kind {
            WorkTabKind::Project(project) if self.inset_pulls_open => Some((tab.id, project)),
            _ => None,
        }
    }

    pub(crate) fn open_inset_pulls(&mut self, project_id: &str, title: &str) {
        if !matches!(&self.inset_pulls, Some(WorkTab { kind: WorkTabKind::Project(project), .. }) if project.project_id == project_id) {
            let mut project = ProjectTab::new(project_id.to_owned(), title.to_owned());
            project.view = ProjectSubView::PullRequests;
            if let Some(wake) = self.waker() {
                project.extra.set_waker(wake);
            }
            self.inset_pulls = Some(WorkTab {
                id: crate::browser_engine::next_tab_id(),
                kind: WorkTabKind::Project(Box::new(project)),
            });
        }
        self.inset_pulls_open = true;
    }

    /// Keep PRs separate from the project's files and from drafts on other PRs.
    pub(crate) fn show_pulls(&mut self, project_id: &str, title: &str, link: Option<(&str, &str, u64, crate::Page)>) {
        let target = link.as_ref().map(|(host, repo, number, _)| (*host == "source.tanstack.com", *repo, *number));
        let existing = self.tabs.iter().position(|tab| {
            let WorkTabKind::Project(p) = &tab.kind else { return false };
            p.pulls_only && p.project_id == project_id && match (&p.extra.pull, target) {
                (None, None) => true,
                (Some(pull), Some((source, repo, number))) => pull.source == source && pull.number == number
                    && pull.repository.as_ref().is_some_and(|r| r.eq_ignore_ascii_case(repo)),
                _ => false,
            }
        });
        let index = existing.unwrap_or_else(|| {
            let mut project = ProjectTab::new(project_id.to_owned(), title.to_owned());
            project.view = ProjectSubView::PullRequests;
            project.pulls_only = true;
            if let Some((source, repo, number)) = target {
                let mut pull = PullRequestState::new(number);
                pull.source = source;
                pull.repository = Some(repo.to_owned());
                project.extra.pull = Some(pull);
            }
            if let Some(wake) = self.waker() {
                project.extra.set_waker(wake);
            }
            self.tabs.push(WorkTab {
                id: crate::browser_engine::next_tab_id(),
                kind: WorkTabKind::Project(Box::new(project)),
            });
            self.tabs.len() - 1
        });
        // A reused detail tab should return to the most recent conversation that opened it.
        if let Some((_, _, _, page)) = link
            && let WorkTabKind::Project(project) = &mut self.tabs[index].kind
            && let Some(pull) = project.extra.pull.as_mut()
        {
            pull.origin_chat = Some(page);
        }
        self.select_tab(index);
        if self.capabilities.as_ref().is_some_and(|caps| !caps.pull_requests) { return; }
        let id = self.tabs[index].id;
        if target.is_some() {
            self.load_pull_request(id);
        } else {
            self.load_pull_requests(id, false);
        }
    }

    pub(crate) fn refresh_visible_pulls(
        &mut self,
        inset_visible: bool,
        work_visible: bool,
        now: Instant,
    ) -> Option<Duration> {
        if self.capabilities.as_ref().is_some_and(|caps| !caps.pull_requests) {
            return None;
        }
        let inset = inset_visible.then(|| self.inset_pull_project().map(|(id, _)| id)).flatten();
        let work = (work_visible && self.picker.is_none()).then(|| self.active_tab()).flatten()
            .and_then(|tab| matches!(&tab.kind, WorkTabKind::Project(project) if project.view == ProjectSubView::PullRequests).then_some(tab.id));
        let mut next = None;
        for id in [inset, work].into_iter().flatten() {
            let Some(extra) = self.extra_mut(id) else { continue };
            let (loading, due, detail) = match &extra.pull {
                Some(pull) if pull.busy.is_some() ||
                    pull.detail.as_ref().is_some_and(|detail| detail.summary.status == "merged") => continue,
                Some(pull) => (pull.loading, pull.next_refresh, true),
                None => (extra.pulls.loading, extra.pulls.next_refresh, false),
            };
            if loading { continue; }
            if let Some(due) = due.filter(|due| *due > now) {
                let wait = due - now;
                next = Some(next.map_or(wait, |current: Duration| current.min(wait)));
            } else if detail {
                self.load_pull_request(id);
            } else {
                self.load_pull_requests(id, false);
            }
        }
        next
    }

    fn extra_mut(&mut self, tab_id: u64) -> Option<&mut ProjectExtra> {
        self.project_tab_mut(tab_id).map(|p| &mut p.extra)
    }

    fn project_id(&mut self, tab_id: u64) -> Option<String> {
        self.project_tab_mut(tab_id).map(|p| p.project_id.clone())
    }

    /// Text for the conversation composer, taken once.
    pub fn take_reference(&mut self) -> Option<String> {
        self.project_jobs.reference.take()
    }

    /// Adds `text` to the conversation's draft, as the web's "Reference in message" does.
    pub fn reference(&mut self, text: String) {
        self.project_jobs.reference = Some(text);
    }

    pub fn pull_search_edit(&mut self, tab_id: u64) -> &mut TextEdit {
        &mut self
            .extra_mut(tab_id)
            .expect("active pull request list")
            .pulls
            .search
    }

    pub fn pull_comment_edit(&mut self, tab_id: u64) -> &mut TextEdit {
        &mut self
            .extra_mut(tab_id)
            .and_then(|e| e.pull.as_mut())
            .expect("active pull request")
            .comment
    }

    pub fn post_pull_comment(&mut self, tab_id: u64) {
        let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_ref()) else {
            return;
        };
        let body = pull.comment.text.trim().to_owned();
        if !body.is_empty() {
            self.act_on_pull_request(tab_id, PullRequestAction::Comment(body));
        }
    }

    pub fn pull_file(&mut self, tab_id: u64) -> Option<String> {
        self.extra_mut(tab_id)?.pull.as_ref()?.file.clone()
    }

    pub(super) fn toggle_viewed_filter(&mut self, tab_id: u64) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_mut()) {
            pull.hide_viewed = !pull.hide_viewed;
        }
    }

    pub(super) fn toggle_file_viewed(&mut self, tab_id: u64) {
        let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_mut()) else { return };
        let Some(path) = &pull.file else { return };
        if pull.viewed.remove(path) { return; }
        let Some(detail) = &pull.detail else { return };
        let Some(index) = detail.files.iter().position(|file| &file.path == path) else { return };
        pull.viewed.insert(path.clone());
        let next = detail.files[index + 1..].iter().chain(&detail.files[..index])
            .find(|file| !pull.viewed.contains(&file.path))
            .map(|file| file.path.clone());
        self.open_pull_request_file(tab_id, next);
    }

    pub fn toggle_pull_diff_wrap(&mut self, tab_id: u64) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_mut()) {
            pull.wrap_diff = !pull.wrap_diff;
        }
    }

    pub(super) fn set_pull_diff_view(&mut self, tab_id: u64, view: DiffView) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_mut()) {
            pull.diff_view = view;
            pull.diff_page = 0;
        }
    }

    pub(super) fn set_pull_diff_page(&mut self, tab_id: u64, page: usize) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|extra| extra.pull.as_mut()) {
            pull.diff_page = page;
        }
    }

    pub fn open_project_artifact(&mut self, tab_id: u64, id: &str) {
        let client = self.client().clone();
        let Some(extra) = self.extra_mut(tab_id) else { return };
        let Some(output) = extra.brief.as_ref().and_then(|brief| {
            brief.outputs.iter().find(|output| output.id == id)
        }) else { return };
        if extra.artifact_loading.as_deref() == Some(id) {
            return;
        }
        extra.artifact_loading = Some(id.to_owned());
        extra.artifact_error = None;
        extra.artifact_ready = None;
        extra.jobs.artifact.request((id.to_owned(), output.title.clone()), move |(id, title)| {
            let result = client.artifact_document(&id)
                .map(|html| ProjectArtifact::new(title, &html));
            (client, result)
        });
    }

    pub(crate) fn take_project_artifact(&mut self) -> Option<ProjectArtifact> {
        let (client, artifact) = match &mut self.active_tab_mut()?.kind {
            WorkTabKind::Project(project) if project.view == ProjectSubView::Brief => {
                project.extra.artifact_ready.take()?
            }
            _ => return None,
        };
        client.same_connection(self.client()).then_some(artifact)
    }

    pub fn load_brief(&mut self, tab_id: u64) {
        let Some(project_id) = self.project_id(tab_id) else {
            return;
        };
        let client = self.client().clone();
        if let Some(extra) = self.extra_mut(tab_id) {
            extra.brief_loading = true;
            extra.brief_error = None;
            extra.jobs.brief.request(project_id, move |pid| {
                client.get_value("/api/workbench/brief", &[("projectId", &pid)])
            });
        }
    }

    /// Loads the list for the current filter and search, immediately or after typing pauses.
    pub fn load_pull_requests(&mut self, tab_id: u64, debounced: bool) {
        let Some(project_id) = self.project_id(tab_id) else {
            return;
        };
        let client = self.client().clone();
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        let pulls = &mut extra.pulls;
        pulls.loading = true;
        let key = pulls.key();
        let (state, search, limit) = (
            pulls.filter.wire(),
            pulls.applied_search.clone(),
            pulls.limit.to_string(),
        );
        let job = if debounced {
            &extra.jobs.pulls_search
        } else {
            &extra.jobs.pulls
        };
        // Only the newest query's answer lands: a superseded filter never overwrites it.
        extra.jobs.pulls.cancel();
        extra.jobs.pulls_search.cancel();
        job.request((key, project_id), move |(key, pid)| {
            let mut query = vec![
                ("projectId", pid.as_str()),
                ("state", state),
                ("limit", &limit),
            ];
            if !search.is_empty() {
                query.push(("search", &search));
            }
            let result = client.read_pull_requests("/api/workbench/github/pull-requests", &query);
            (key, result)
        });
    }

    pub fn set_pull_request_filter(&mut self, tab_id: u64, filter: PullRequestFilter) {
        if let Some(extra) = self.extra_mut(tab_id) {
            if extra.pulls.filter == filter { return; }
            extra.pulls.filter = filter;
            extra.pulls.error = None;
            extra.pulls.limit = PULL_REQUEST_PAGE;
        }
        self.load_pull_requests(tab_id, false);
    }

    /// The search field changed: the list follows after a short pause, as on the web.
    pub fn pull_request_search_edited(&mut self, tab_id: u64) {
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        let search = extra.pulls.search.text.trim().to_owned();
        if search == extra.pulls.applied_search {
            return;
        }
        extra.pulls.applied_search = search;
        extra.pulls.error = None;
        extra.pulls.limit = PULL_REQUEST_PAGE;
        self.load_pull_requests(tab_id, true);
    }

    pub fn clear_pull_request_search(&mut self, tab_id: u64) {
        if let Some(extra) = self.extra_mut(tab_id) {
            extra.pulls.search = TextEdit::new("");
        }
        self.pull_request_search_edited(tab_id);
    }

    pub fn more_pull_requests(&mut self, tab_id: u64) {
        if let Some(extra) = self.extra_mut(tab_id) {
            if extra.pulls.loading || extra.pulls.limit >= 100 { return; }
            extra.pulls.limit = (extra.pulls.limit + PULL_REQUEST_PAGE).min(100);
        }
        self.load_pull_requests(tab_id, false);
    }

    pub fn open_pull_request(&mut self, tab_id: u64, number: u64) {
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        extra.jobs.pull.cancel();
        extra.jobs.patch.cancel();
        let mut pull = PullRequestState::new(number);
        pull.source = extra.pulls.shown().is_some_and(|list| list.source_detail);
        pull.repository = extra.pulls.shown().map(|list| list.repository.clone()).filter(|r| !r.is_empty());
        extra.pull = Some(pull);
        self.load_pull_request(tab_id);
    }

    pub fn close_pull_request(&mut self, tab_id: u64) {
        if let Some(extra) = self.extra_mut(tab_id) {
            if extra.pull.as_ref().is_some_and(|pull| pull.busy.is_some()) {
                return;
            }
            extra.pull = None;
            extra.pulls.next_refresh = None;
            extra.jobs.pull.cancel();
            extra.jobs.patch.cancel();
        }
    }

    pub fn load_pull_request(&mut self, tab_id: u64) {
        let Some(project_id) = self.project_id(tab_id) else {
            return;
        };
        let client = self.client().clone();
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        let Some(pull) = extra.pull.as_mut() else {
            return;
        };
        if pull.busy.is_some() || pull.loading {
            return;
        }
        pull.loading = true;
        let number = pull.number;
        let repository = pull.repository.clone();
        let forge = pull.forge();
        let source = pull.source;
        extra
            .jobs
            .pull
            .request((number, project_id), move |(n, pid)| {
                let result = client.read_pull_requests::<PullRequestDetail>(
                    "/api/workbench/github/pull-request",
                    &[("projectId", &pid), ("number", &pr_number(n)),
                      ("forge", forge), ("repository", repository.as_deref().unwrap_or_default())],
                );
                // The host resolves a project checkout, not the repository in the link.
                let result = result.and_then(|mut detail| {
                    if detail.summary.number != n || repository.as_ref().is_some_and(|repo|
                        !repo.eq_ignore_ascii_case(&detail.repository))
                        || source != crate::workspace_view::pull_request_links::source_link(
                            &detail.summary.url, &detail.repository, n)
                    {
                        return Err(WorkAreaReadError {
                            message: "This pull request doesn’t match the project repository. Check the project or open the original link.".into(),
                            transient: false,
                        });
                    }
                    if source {
                        detail.can_write = false;
                        detail.merge_methods.clear();
                    }
                    Ok(detail)
                });
                (n, result)
            });
    }

    pub fn set_pull_request_tab(&mut self, tab_id: u64, tab: PullRequestTab) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|e| e.pull.as_mut()) {
            pull.tab = tab;
            pull.file = None;
        }
    }

    /// Opens one changed file full height, loading the diff once per revision.
    pub fn open_pull_request_file(&mut self, tab_id: u64, path: Option<String>) {
        let Some(project_id) = self.project_id(tab_id) else {
            return;
        };
        let client = self.client().clone();
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        let Some(pull) = extra.pull.as_mut() else {
            return;
        };
        if pull.file != path {
            pull.diff_view = DiffView::Review;
            pull.diff_page = 0;
            pull.file = path;
        }
        let Some(detail) = pull.detail.as_ref() else { return };
        if pull.file.is_none() || pull.current_patches().is_some() || pull.patch_loading {
            return;
        }
        let head = detail.head_sha.clone();
        let base = detail.base_sha.clone();
        let repository = detail.repository.clone();
        let forge = pull.forge();
        pull.patch_loading = true;
        pull.patch_error = None;
        let number = pull.number;
        extra
            .jobs
            .patch
            .request((number, head, project_id), move |(n, head, pid)| {
                let result = client.get_value::<PatchResponse>(
                    "/api/workbench/github/pull-request/diff",
                    &[
                        ("projectId", &pid),
                        ("number", &pr_number(n)),
                        ("head", &head),
                        ("base", &base),
                        ("repository", &repository),
                        ("forge", forge),
                    ],
                ).map(|response| PatchSet::new(response.patch));
                (n, head, base, result)
            });
    }

    pub fn set_merge_method(&mut self, tab_id: u64, method: &str) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|e| e.pull.as_mut()) {
            pull.merge_method = method.to_owned();
            pull.choosing_method = false;
            pull.confirming_merge = false;
        }
    }

    pub fn toggle_merge_methods(&mut self, tab_id: u64) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|e| e.pull.as_mut()) {
            pull.choosing_method = !pull.choosing_method;
        }
    }

    pub fn confirm_merge(&mut self, tab_id: u64, confirming: bool) {
        if let Some(pull) = self.extra_mut(tab_id).and_then(|e| e.pull.as_mut()) {
            pull.confirming_merge = confirming;
            pull.choosing_method = false;
        }
    }

    /// Sends one of the user's pull request actions. The host applies it with `gh` under the
    /// user's GitHub account and answers with the refreshed pull request.
    pub fn act_on_pull_request(&mut self, tab_id: u64, action: PullRequestAction) {
        let Some(project_id) = self.project_id(tab_id) else {
            return;
        };
        let Some(extra) = self.extra_mut(tab_id) else {
            return;
        };
        let Some(pull) = extra.pull.as_mut() else {
            return;
        };
        if pull.source || pull.busy.is_some() || pull.error.is_some() || !pull.detail.as_ref().is_some_and(|detail| detail.can_write) {
            return;
        }
        if let PullRequestAction::Merge { method, head_sha } = &action
            && (!pull.confirming_merge
                || !pull.detail.as_ref().is_some_and(|detail| {
                    detail.summary.status == "open"
                        && &detail.head_sha == head_sha
                        && detail.merge_methods.contains(method)
                        && !super::models::merge_blocked(detail)
                }))
        {
            return;
        }
        let mut body = match action.body() {
            Ok(body) => body,
            Err(error) => {
                pull.action_error = Some(error);
                return;
            }
        };
        body["projectId"] = project_id.into();
        body["number"] = pull.number.into();
        if let Some(repo) = &pull.repository {
            body["repository"] = repo.as_str().into();
            body["forge"] = pull.forge().into();
        }
        self.send_pull_action(tab_id, action.name(), body);
    }

    fn send_pull_action(&mut self, tab_id: u64, name: &'static str, body: serde_json::Value) {
        let client = self.client().clone();
        let Some(extra) = self.extra_mut(tab_id) else { return };
        let Some(pull) = extra.pull.as_mut() else { return };
        pull.busy = Some(name);
        pull.action_error = None;
        pull.notice = None;
        let number = pull.number;
        extra.jobs.pull.cancel();
        pull.loading = false;
        extra
            .jobs
            .action
            .request((number, name, body), move |(n, name, body)| {
                let result = client.post_value("/api/workbench/github/pull-request/action", &body);
                (n, name, result)
            });
    }

    pub fn load_live_pages(&mut self) {
        if self.project_jobs.live_job.is_pending() {
            return;
        }
        let client = self.client().clone();
        self.project_jobs.live_job.request((), move |()| {
            client.get_value("/api/workbench/live-pages", &[])
        });
    }

    /// Keeps Live pages current while a list of them is on screen: every
    /// [`LIVE_PAGES_NEW_TAB`] for a New tab, every [`LIVE_PAGES_PROJECT`] for a project tab, and
    /// not at all otherwise. A read still in flight is never doubled. Returns when to look again.
    pub fn refresh_live_pages(&mut self, new_tab: bool, project: bool, now: Instant) -> Option<Duration> {
        let every = if new_tab {
            LIVE_PAGES_NEW_TAB
        } else if project {
            LIVE_PAGES_PROJECT
        } else {
            self.project_jobs.live_due = None;
            return None;
        };
        if let Some(due) = self.project_jobs.live_due
            && now < due
            && due - now <= every
        {
            return Some(due - now);
        }
        self.load_live_pages();
        self.project_jobs.live_due = Some(now + every);
        Some(every)
    }

    /// Applies landed answers. True when something on screen changed.
    pub(crate) fn poll_project_views(&mut self, work_open: bool) -> bool {
        let mut changed = false;
        let mut reload_patches = Vec::new();
        let active = self.active_tab().filter(|_| work_open && self.picker.is_none()).map(|tab| tab.id);
        let inset = self.inset_pull_project().map(|(id, _)| id);
        let mut reload_lists = Vec::new();
        for tab in self.tabs.iter_mut().chain(&mut self.inset_pulls) {
            let WorkTabKind::Project(project) = &mut tab.kind else {
                continue;
            };
            let extra = &mut project.extra;
            if let Some((client, result)) = extra.jobs.artifact.take() {
                extra.artifact_loading = None;
                match result {
                    Ok(artifact) if active == Some(tab.id) && project.view == ProjectSubView::Brief => {
                        extra.artifact_ready = Some((client, artifact));
                    }
                    Ok(_) => {}
                    Err(error) => extra.artifact_error = Some(error),
                }
                changed = true;
            }
            if let Some(result) = extra.jobs.brief.take() {
                extra.brief_loading = false;
                match result {
                    Ok(brief) => extra.brief = Some(brief),
                    Err(error) => extra.brief_error = Some(error),
                }
                changed = true;
            }
            for (key, result) in [extra.jobs.pulls.take(), extra.jobs.pulls_search.take()]
                .into_iter()
                .flatten()
            {
                if extra.pulls.key() == key {
                    extra.pulls.loading = false;
                    extra.pulls.next_refresh = Some(Instant::now() + if result.is_ok() { PULL_REFRESH } else { PULL_RETRY });
                    match result {
                        Ok(list) => {
                            extra.pulls.list = Some(list);
                            extra.pulls.list_key = key;
                            extra.pulls.error = None;
                        }
                        Err(error) => {
                            if !error.transient { extra.pulls.list = None; }
                            extra.pulls.error = Some(error.message);
                        }
                    }
                    changed = true;
                }
            }
            let detail = extra.jobs.pull.take();
            let patch = extra.jobs.patch.take();
            let action = extra.jobs.action.take();
            if (active == Some(tab.id) || inset == Some(tab.id)) && project.view == ProjectSubView::PullRequests {
                changed |= extra.avatars.poll(extra.pulls.shown(), extra.pull.as_ref());
            }
            let Some(pull) = &mut extra.pull else { continue };
            let mut refreshed = false;
            if let Some((number, result)) = detail
                && pull.number == number
            {
                pull.loading = false;
                pull.next_refresh = Some(Instant::now() + if result.is_ok() { PULL_REFRESH } else { PULL_RETRY });
                match result {
                    Ok(detail) => {
                        refreshed = accept_detail(pull, detail);
                    }
                    Err(error) => {
                        if !error.transient {
                            pull.detail = None;
                            pull.patches = None;
                        }
                        pull.confirming_merge = false;
                        pull.error = Some(error.message);
                    }
                }
                changed = true;
            }
            if let Some((number, head, base, result)) = patch
                && pull.number == number
            {
                pull.patch_loading = false;
                if pull
                    .detail
                    .as_ref()
                    .is_some_and(|detail| !refreshed && detail.head_sha == head && detail.base_sha == base)
                {
                    match result {
                        Ok(response) => {
                            pull.patches = Some((head, response));
                            pull.patch_error = None;
                        }
                        Err(error) => pull.patch_error = Some(error),
                    }
                } else {
                    refreshed = true;
                }
                changed = true;
            }
            if let Some((number, name, result)) = action
                && pull.number == number
            {
                pull.busy = None;
                pull.confirming_merge = false;
                match result {
                    Ok(detail) => {
                        pull.notice = Some(action_notice(name, &detail));
                        if name == "inline-review" { pull.review = Default::default(); }
                        if matches!(name, "comment" | "approve" | "request-changes") {
                            pull.comment = TextEdit::new("");
                        }
                        refreshed |= accept_detail(pull, detail);
                        pull.next_refresh = Some(Instant::now() + PULL_REFRESH);
                        reload_lists.push(tab.id);
                    }
                    Err(error) => {
                        pull.action_error = Some(error);
                        pull.next_refresh = None;
                    }
                }
                changed = true;
            }
            if refreshed && let Some(file) = pull.file.clone() {
                reload_patches.push((tab.id, file));
            }
        }
        for tab_id in reload_lists {
            self.load_pull_requests(tab_id, false);
        }
        for (tab_id, file) in reload_patches {
            self.open_pull_request_file(tab_id, Some(file));
        }
        if let Some(result) = self.project_jobs.live_job.take() {
            let jobs = &mut self.project_jobs;
            let pages = match result {
                Ok(pages) => {
                    jobs.live_verified = Some(Instant::now());
                    pages
                }
                Err(_) if jobs.live_verified.is_some_and(|at| at.elapsed() < LIVE_PAGES_KEPT) => {
                    jobs.live_pages.clone()
                }
                // Unauthorized or unreachable hosts show no links rather than stale ones.
                Err(_) => Vec::new(),
            };
            if pages != self.project_jobs.live_pages {
                self.project_jobs.live_pages = pages;
                changed = true;
            }
        }
        changed
    }
}

/// Shows a refreshed pull request and keeps choices that still apply to it.
fn accept_detail(pull: &mut PullRequestState, detail: PullRequestDetail) -> bool {
    let head_changed = pull.detail.as_ref().is_none_or(|old| old.head_sha != detail.head_sha);
    let diff_changed = head_changed || pull.detail.as_ref().is_some_and(|old|
        old.base_sha != detail.base_sha || old.summary.base_branch != detail.summary.base_branch || old.files != detail.files);
    if diff_changed || detail.head_sha.is_empty() {
        pull.viewed.clear();
        pull.hide_viewed = false;
    }
    if diff_changed {
        pull.patches = None;
        pull.review.confirming = false;
        pull.patch_loading = false;
        pull.confirming_merge = false;
        pull.patch_error = None;
        pull.diff_view = DiffView::Review;
        pull.diff_page = 0;
    }
    if pull.file.as_ref().is_some_and(|path| !detail.files.iter().any(|file| &file.path == path)) {
        pull.file = None;
    }
    if !detail.merge_methods.contains(&pull.merge_method) {
        pull.merge_method = detail.merge_methods.first().cloned().unwrap_or_default();
    }
    pull.error = None;
    pull.detail = Some(detail);
    diff_changed
}

/// What an accepted action did, read from the pull request the host returned.
fn action_notice(name: &str, detail: &PullRequestDetail) -> String {
    match name {
        "comment" => "Comment posted.".into(),
        "inline-review" => "Line comments posted.".into(),
        "approve" => "Approved these changes.".into(),
        "request-changes" => "Requested changes.".into(),
        "merge" if detail.summary.status == "merged" => "Merged.".into(),
        "merge" => {
            "GitHub accepted the merge. It may finish after checks or the merge queue.".into()
        }
        "ready" => "Marked ready for review.".into(),
        "draft" => "Converted to draft.".into(),
        "close" => "Closed.".into(),
        "reopen" => "Reopened.".into(),
        _ => "Done.".into(),
    }
}
