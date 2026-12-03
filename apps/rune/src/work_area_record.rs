//! Live assignment and coordinator activity tabs, addressed by their host work ID.
use crate::{
    host::Host,
    work_area::{AgentCandidate, ProjectSubView, WorkAreaState, WorkTab, WorkTabKind},
};
use rune::Latest;
use serde::Deserialize;
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecordWorker {
    pub thread_id: String,
    pub title: String,
    pub status: String,
    pub environment_id: Option<String>,
    pub project_id: Option<String>,
    pub project_title: Option<String>,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub item_id: Option<String>,
    pub title: String,
    pub status: Option<String>,
    pub created_at: Option<String>,
}
#[derive(Default)]
pub struct WorkRecord {
    pub key: String,
    pub title: String,
    pub status: String,
    pub rows: Vec<String>,
    pub events: Vec<Event>,
    pub before: Option<u64>,
    pub workers: Vec<RecordWorker>,
    pub project_id: Option<String>,
    pub stop_run: Option<String>,
    pub verify: bool,
}
pub struct RecordTab {
    pub data: WorkRecord,
    pub error: Option<String>,
    job: Latest<Result<(Read, WorkRecord), String>>,
    next: Instant,
    paged: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Read {
    Recent,
    Older,
    Stop,
    Reconcile,
}
impl RecordTab {
    pub fn new(data: WorkRecord, wake: Option<&rune::Waker>) -> Self {
        let job = Latest::default();
        if let Some(w) = wake {
            job.set_waker(w.clone());
        }
        Self {
            data,
            error: None,
            job,
            next: Instant::now() + Duration::from_secs(5),
            paged: false,
        }
    }
    pub fn busy(&self) -> bool {
        self.job.is_pending()
    }
    fn request(&mut self, host: &Host, op: Read) {
        if self.busy() {
            return;
        }
        let Some((kind, id)) = self.data.key.split_once(':') else {
            return;
        };
        let (coordinator, id) = (kind == "coordinator", id.to_owned());
        let before = if op == Read::Older {
            let Some(cursor) = self.data.before else {
                return;
            };
            Some(cursor)
        } else {
            None
        };
        let run = self.data.stop_run.clone();
        if (op == Read::Stop && run.is_none()) || (op == Read::Reconcile && !self.data.verify) {
            return;
        }
        let host = host.clone();
        self.next = Instant::now() + Duration::from_secs(5);
        self.job.request((), move |_| {
            if op == Read::Stop {
                host.stop_assignment(&id, run.as_deref().unwrap())?;
            }
            if op == Read::Reconcile {
                host.reconcile_assignment()?;
            }
            host.work_record(&id, coordinator, before).map(|r| (op, r))
        });
    }
    fn accept(&mut self, op: Read, mut fresh: WorkRecord) {
        self.error = None;
        if op == Read::Older {
            append_events(&mut fresh.events, &mut self.data.events);
            self.paged = true;
        } else if self.paged && fresh.key.starts_with("coordinator:") {
            // The live tail may overlap earlier pages. Keep each item once and prefer its latest status.
            let current: HashSet<_> = fresh
                .events
                .iter()
                .filter_map(|e| e.item_id.as_ref())
                .collect();
            self.data
                .events
                .retain(|e| e.item_id.as_ref().is_none_or(|id| !current.contains(id)));
            self.data.events.append(&mut fresh.events);
            fresh.events = std::mem::take(&mut self.data.events);
            fresh.before = self.data.before;
        }
        self.data = fresh;
    }
    pub fn poll(&mut self, host: &Host, visible: bool) -> bool {
        let mut changed = false;
        if let Some(result) = self.job.take() {
            match result {
                Ok((op, fresh)) => self.accept(op, fresh),
                Err(e) => self.error = Some(e),
            }
            changed = true;
        }
        if visible && Instant::now() >= self.next && !self.busy() {
            self.request(host, Read::Recent);
        }
        changed
    }
}

fn append_events(older: &mut Vec<Event>, newer: &mut Vec<Event>) {
    let newer_ids: HashSet<_> = newer.iter().filter_map(|e| e.item_id.as_ref()).collect();
    older.retain(|e| e.item_id.as_ref().is_none_or(|id| !newer_ids.contains(id)));
    older.append(newer);
}

impl WorkAreaState {
    pub(crate) fn show_record(&mut self, data: WorkRecord) {
        self.picker = None;
        if let Some(i) = self
            .tabs
            .iter()
            .position(|t| matches!(&t.kind,WorkTabKind::Record(r) if r.data.key==data.key))
        {
            if !data.status.is_empty()
                && let WorkTabKind::Record(tab) = &mut self.tabs[i].kind
            {
                tab.accept(Read::Recent, data);
            }
            self.active = Some(i);
            return;
        }
        let record = RecordTab::new(data, self.waker());
        self.tabs.push(WorkTab {
            id: crate::browser_engine::next_tab_id(),
            kind: WorkTabKind::Record(Box::new(record)),
        });
        self.active = Some(self.tabs.len() - 1);
    }
    pub(crate) fn read_record(&mut self, id: u64, read: Read) {
        if (read == Read::Stop && !self.can_stop_work)
            || (read == Read::Reconcile && !self.can_reconcile_work)
        {
            return;
        }
        let host = self.record_host().clone();
        if let Some(WorkTab {
            kind: WorkTabKind::Record(r),
            ..
        }) = self.tabs.iter_mut().find(|t| t.id == id)
        {
            r.request(&host, read);
        }
    }
    pub(crate) fn record_activity(&mut self, work: &str) {
        let data = WorkRecord {
            key: format!("coordinator:{work}"),
            title: "Coordinator activity".into(),
            ..Default::default()
        };
        self.show_record(data);
        if let Some(t) = self.active_tab() {
            self.read_record(t.id, Read::Recent);
        }
    }
    pub(crate) fn record_worker(&mut self, worker: RecordWorker) {
        let known = self
            .catalog_agents
            .iter()
            .find(|a| worker.environment_id.is_none() && a.thread_id == worker.thread_id)
            .cloned();
        let candidate = known.unwrap_or_else(|| AgentCandidate {
            project_bot_id: String::new(),
            project_name: worker
                .project_title
                .or(worker.project_id)
                .unwrap_or_default(),
            thread_id: worker.thread_id,
            title: worker.title,
            role: None,
            status: worker.status,
            attention: None,
        });
        self.open_agent_in_environment(&candidate, worker.environment_id);
    }
    pub(crate) fn record_changes(&mut self, project: &str, worker: Option<&str>) {
        let title = self
            .host_projects
            .iter()
            .chain(&self.catalog_projects)
            .find(|p| p.id == project)
            .map(|p| p.title.clone())
            .unwrap_or_else(|| project.to_owned());
        self.open_project(project, &title);
        self.select_target(&worker.map_or_else(|| "checkout".into(), |id| format!("thread:{id}")));
        if let Some(t) = self.active_tab() {
            self.set_project_view(t.id, ProjectSubView::Changes);
        }
    }
}
